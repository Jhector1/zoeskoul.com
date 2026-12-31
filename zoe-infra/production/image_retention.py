#!/usr/bin/env python3
"""Shared Docker image retention planning and guarded execution for ZoeInfra.

Executable cleanup requires a durable accepted routine journal, exact live
current/previous pins, pending reference review and the host deployment lock.
"""
import json
import datetime
import fcntl
import hashlib
import shutil
import stat
from pathlib import Path
import os
import pwd
import re
import socket
import subprocess
import sys

POLICY = {'activeVersions': 1, 'rollbackVersions': 1,
          'maximumSteadyStateVersions': 2, 'pruneAfterSuccessfulDeployment': True,
          'protectAllContainerReferences': True, 'forceRemove': False,
          'pruneVolumes': False, 'webBuildCacheKeepStorage': '2GB',
          'webBuildCacheMinimumAge': '24h'}
ID = re.compile(r'sha256:[0-9a-f]{64}')
REPO = re.compile(r'[a-z0-9.-]+(?:[:][0-9]+)?(?:/[a-z0-9._-]+)+')
D = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']
DANGLING_REFS = {'<none>', '<none>:<none>', '<none>@<none>'}


def require(ok, code):
    if not ok:
        raise RuntimeError(code)


def repo_of(ref):
    if '@' in ref:
        return ref.split('@', 1)[0]
    return ref.rsplit(':', 1)[0] if ':' in ref.rsplit('/', 1)[-1] else ref


def plan(repo, images, container_ids, current, rollback, protected=(), *, accepted=False, track_pairs=None):
    """Pure planner. Current/rollback/protected are *local image IDs*, not tags.

    All container references (running AND stopped) and externally supplied
    retained-release or in-flight pins must be included by the caller. No
    guessing from image age or tag names. Unknown or cross-repo aliases are
    not removal candidates. Multiple current IDs are allowed only pre-cutover.
    """
    require(bool(REPO.fullmatch(repo)), 'RETENTION_REPOSITORY_INVALID')
    inventory = {}
    for row in images:
        image_id = row['Id']
        require(bool(ID.fullmatch(image_id)) and image_id not in inventory, 'RETENTION_IMAGE_INVENTORY_INVALID')
        inventory[image_id] = row
    current, rollback, protected, container_ids = map(set, (current, rollback, protected, container_ids))
    required = current | rollback | protected | container_ids
    require(all(ID.fullmatch(i) for i in required) and required <= set(inventory), 'RETENTION_REFERENCED_IMAGE_MISSING')
    family = {}
    for i, row in inventory.items():
        refs = sorted(set((row.get('RepoTags') or []) + (row.get('RepoDigests') or [])))
        refs = [r for r in refs if r not in DANGLING_REFS]
        repos = {repo_of(r) for r in refs}
        if repo in repos:
            family[i] = repos
    require((current | rollback) <= set(family), 'RETENTION_PIN_OUTSIDE_FAMILY')
    if accepted:
        if track_pairs is None:
            require(len(current) == 1 and len(rollback) == 1, 'RETENTION_ACCEPTED_PAIR_REQUIRED')
        else:
            require(bool(track_pairs) and all(len(pair) in (1,2) and len(set(pair))==len(pair) for pair in track_pairs.values())
                    and current=={pair[0] for pair in track_pairs.values()}
                    and rollback=={pair[1] for pair in track_pairs.values() if len(pair)==2}, 'RETENTION_TRACK_PAIRS_REQUIRED')
    rows = []
    for i, repos in sorted(family.items()):
        reasons = []
        if i in current: reasons.append('active')
        if i in rollback: reasons.append('rollback')
        if i in protected: reasons.append('retained-or-in-flight')
        if i in container_ids: reasons.append('container-reference')
        if repos != {repo}: reasons.append('shared-repository-alias')
        if not accepted: reasons.append('activation-not-accepted')
        rows.append({'image_id': i, 'action': 'keep' if reasons else 'eligible-after-revalidation', 'reasons': reasons})
    return {'repository': repo, 'policy': POLICY, 'accepted_activation': accepted,
            'local_family_versions': len(rows), 'images': rows,
            'eligible_count': sum(r['action'] == 'eligible-after-revalidation' for r in rows),
            'deletion_performed': False}


def output(args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL).strip()


def inventory(docker):
    ids = sorted(set(output(docker + ['image', 'ls', '-aq', '--no-trunc']).splitlines()))
    images = []
    for offset in range(0, len(ids), 100):
        images.extend(json.loads(output(docker + ['image', 'inspect'] + ids[offset:offset+100])))
    return images, {row['Image'] for row in container_rows(docker)}


def container_rows(docker=D):
    containers=output(docker+['ps','-aq','--no-trunc']).splitlines()
    rows=[]
    for offset in range(0,len(containers),100):
        rows.extend(json.loads(output(docker+['container','inspect']+containers[offset:offset+100])))
    return rows


def resolve(images, ref):
    # Match only the immutable registry digest, never a mutable tag.
    matches = [r['Id'] for r in images if ref in (r.get('RepoDigests') or [])]
    require(len(matches) == 1, 'RETENTION_IMMUTABLE_IMAGE_NOT_LOCAL')
    return matches[0]


def preview(role, manifest):
    require(os.geteuid() == 0 and socket.gethostname() == manifest['HOSTS'][role][1], 'RETENTION_HOST_IDENTITY')
    if role == 'web':
        groups = [(D, 'app', ['zoebuild-web-zoebuild-1', 'zoebuild-web-zoebuild-generation-worker-1', 'zoebuild-web-zoebuild-private-authority-1']),
                  (D, 'signer', ['zoebuild-web-zoebuild-ingress-signer-1'])]
    else:
        require(role == 'infra', 'RETENTION_HOST_ROLE')
        p = pwd.getpwnam('zoebuild-publish'); uid = manifest['HOSTING_UID']
        require(p.pw_uid == uid, 'RETENTION_ROOTLESS_UID')
        rd = ['/usr/sbin/runuser', '-u', p.pw_name, '--', 'env', '-u', 'DOCKER_HOST', '-u', 'DOCKER_CONTEXT',
              f'XDG_RUNTIME_DIR=/run/user/{uid}', '/usr/bin/docker', '--host', f'unix:///run/user/{uid}/docker.sock']
        require(any(x.split(',')[0] == 'name=rootless' for x in json.loads(output(rd + ['info', '--format', '{{json .SecurityOptions}}']))), 'RETENTION_ROOTLESS_ENGINE')
        groups = [(D, 'runner', ['zoebuild-runner-runner-1']), (rd, 'runtime', [])]
    for docker, key, names in groups:
        images, refs = inventory(docker)
        ref = manifest['IMAGES'][key]
        candidate = resolve(images, ref)
        active = set()
        for name in names:
            row = json.loads(output(docker + ['container', 'inspect', name]))[0]
            require(row['State']['Running'], 'RETENTION_SERVICE_NOT_RUNNING')
            active.add(row['Image'])
        if key == 'runtime':
            with open('/etc/zoebuild-hosting/runtime.json') as f:
                policy = json.load(f)
            active.add(resolve(images, policy['image']))
        result = plan(repo_of(ref), images, refs, active, (), (candidate,), accepted=False)
        print(json.dumps({'component': key, **result}, sort_keys=True), flush=True)
    print('IMAGE_RETENTION_PREVIEW=PASS NO_IMAGE_REMOVAL=YES', flush=True)


# Executable cleanup is intentionally limited to rootful platform services.
# Customer runtime/executor engines have separate retained-release authorities.
BASE = Path('/var/lib/zoebuild-deploy')
EVIDENCE_UID = 0
TERMINAL = {'passed', 'opened', 'rolled-back', 'aborted-before-maintenance', 'drain-aborted'}
HEX = re.compile('[a-f0-9]{64}')


def digest(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def safe_json(path):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == EVIDENCE_UID and not st.st_mode & 0o077
            and st.st_nlink == 1 and path.resolve() == path and st.st_size <= 16*1024**2,
            'RETENTION_UNSAFE_EVIDENCE')
    return json.loads(path.read_bytes())


def safe_dir(path):
    st = path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == EVIDENCE_UID and not st.st_mode & 0o022
            and path.resolve() == path, 'RETENTION_UNSAFE_DIRECTORY')


def service_rows(docker, names):
    rows = {}
    for name in names:
        row = json.loads(output(docker + ['container', 'inspect', name]))[0]
        state = row['State']
        require(row['Name'] == '/'+name and state['Running'] and not state.get('Restarting')
                and not state.get('OOMKilled') and state.get('Health', {}).get('Status') == 'healthy',
                'RETENTION_SERVICE_NOT_HEALTHY:'+name)
        rows[name] = row
    return rows


def plans(doc):
    rows = list(doc['services'])
    shared = doc.get('retained', {}).get('shared_web_candidate')
    if shared is not None:
        rows.append(shared)
    require(len({r['name'] for r in rows}) == len(rows), 'RETENTION_DUPLICATE_SERVICE')
    return rows


def reconciled_routine(base, folder, journal):
    # The canonical deployment transport supplies the existing retained-policy
    # source in an isolated namespace. Never accept a receipt on its own, or
    # synthesize a successful journal from a historical supersession.
    validator = globals().get('_retained_policy')
    if validator is None:
        return False
    return validator.reconciled(base, folder, journal) is not None


def read_routines(base, role, host):
    safe_dir(base); safe_dir(base/'runs'); safe_dir(base/'update-prepared')
    result = []
    for folder in sorted((base/'runs').iterdir()):
        if not HEX.fullmatch(folder.name):
            continue
        safe_dir(folder)
        binding = folder/'routine.json'; journal = folder/'routine-journal.json'
        if not binding.exists() and not journal.exists():
            continue
        b = safe_json(binding)
        scope = b['scope']; pin = b['prepared'][role]; m = b['manifest']
        expected = digest({'kind':'routine-update-v1','manifest_sha256':digest(m),'release':b['release'],
                           'prepared':b['prepared'],'tool_sha256':b['tool_sha256']})
        require(b['schema']==1 and b['role']==role and b['mutation_authorized'] is False
                and scope=={'schema':1,'run_id':folder.name,'manifest_sha256':digest(m),
                            'web_plan':b['prepared']['web'],'infra_plan':b['prepared']['infra']}
                and expected==folder.name and m['HOSTS'][role][1]==host and HEX.fullmatch(pin),
                'RETENTION_ROUTINE_SCOPE')
        doc = safe_json(base/'update-prepared'/(pin+'.json'))
        require(digest(doc)==pin and doc['role']==role and doc['host']==host and doc['release']==b['release']
                and doc['baseline_manifest_sha256']==digest(m) and doc['activation_authorized'] is False
                and doc['kind']=='routine-update-preparation', 'RETENTION_PREPARED_SCOPE')
        j = safe_json(journal) if journal.exists() else None
        if j is not None:
            require(j['schema']==1 and j['role']==role and j['scope']==scope and isinstance(j['events'],list),
                    'RETENTION_JOURNAL_SCOPE')
            require(j['status'] in TERMINAL or reconciled_routine(base,folder,j),
                    'RETENTION_UNRESOLVED_ROUTINE:'+folder.name)
        result.append((folder.name, doc, j))
    return result


def accepted_pair(routines, live, role, images, repo, web_accepted=()):
    current = {row['Image'] for row in live.values()}
    require(len(current)==1, 'RETENTION_MIXED_ACTIVE_IMAGES')
    matches = []
    for rid, doc, j in routines:
        if not j or j['status'] != ('passed' if role=='web' else 'opened'):
            continue
        if role=='web' and (not j['events'] or j['events'][-1]['event']!='technical-health-passed'):
            continue
        if role=='infra' and rid not in web_accepted:
            continue
        selected = {x['name']:x for x in plans(doc) if x['name'] in live}
        if set(selected)!=set(live):
            continue
        if not all(x['candidate_image_id']==live[n]['Image'] and j.get('containers',{}).get(n)==live[n]['Id']
                   for n,x in selected.items()):
            continue
        # A no-op/reused image is not a previous-version proof.
        old = {x['old_image_id'] for x in selected.values()}
        if len(old)!=1 or old==current:
            continue
        for x in selected.values():
            require(doc['baseline'][x['name']]['image_id']==x['old_image_id']
                    and doc['baseline'][x['name']]['id']==x['old_container_id']
                    and repo_of(x['candidate_image'])==repo and repo_of(x['rollback_image'])==repo
                    and resolve(images,x['candidate_image'])==x['candidate_image_id']
                    and resolve(images,x['rollback_image'])==x['old_image_id'], 'RETENTION_ROLLBACK_PROOF')
        matches.append((rid, old))
    require(bool(matches) and len({next(iter(old)) for _,old in matches})==1,
            'RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR')
    return current, matches[0][1], sorted(rid for rid,_ in matches)


def reference_ids(value, images):
    # Preserve immutable references or IDs anywhere in a relevant durable receipt.
    found=set()
    lookup={r['Id']:r['Id'] for r in images}
    for row in images:
        for ref in row.get('RepoDigests') or []: lookup[ref]=row['Id']
    def visit(x):
        if isinstance(x,str) and x in lookup: found.add(lookup[x])
        elif isinstance(x,dict):
            for v in x.values():visit(v)
        elif isinstance(x,list):
            for v in x:visit(v)
    visit(value);return found


STAGE_DIRECTORY = 'release-stage-reservations'
# Existing rootful product service tracks only. Shared repository consumers
# (Stripe relay and ZoeBuild Runner) are not selected by these components.
PRODUCT_STAGE_COMPONENTS = {
    'accounts': ('web','ghcr.io/jhector1/zoeskoul-accounts','zoeskoul-accounts','accounts'),
    'payment': ('web','ghcr.io/jhector1/zoeskoul-payment','zoeskoul-payment','payment'),
    'learning_runner': ('infra','ghcr.io/jhector1/zoeskoul-runner','zoeskoul-learning-runner-1','runner'),
}
STAGE_KEYS = frozenset({'app','signer','runner','shared_web'}) | PRODUCT_STAGE_COMPONENTS.keys()


def stage_reservations(base,role,host):
    """Shared durable stage receipt reader for every retention planner.

    The staging controller separately validates the component/service roster.
    This storage contract is deliberately independent of controller imports.
    """
    folder=base/STAGE_DIRECTORY
    if not folder.exists() and not folder.is_symlink():return {}
    safe_dir(folder)
    result={}
    for path in sorted(folder.glob('*.json')):
        key=path.stem;doc=safe_json(path)
        require(key in STAGE_KEYS and isinstance(doc,dict)
                and ((doc.get('schema')==1 and set(doc)=={'schema','role','host','component','reference','baseline','targets','checksum'})
                     or (doc.get('schema')==2 and set(doc)=={'schema','role','host','component','reference','baseline','targets','checksum','config_sha256','family'})) and doc['role']==role and doc['host']==host and doc['component']==key
                and doc['checksum']==digest({k:v for k,v in doc.items() if k!='checksum'}),
                'RETENTION_STAGE_RECEIPT_INVALID')
        ref=doc['reference'];names=doc['targets'];baseline=doc['baseline']
        require(isinstance(ref,str) and re.fullmatch(r'ghcr[.]io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref)
                and isinstance(names,list) and bool(names) and all(isinstance(n,str) and re.fullmatch(r'[A-Za-z0-9_.-]+',n) for n in names)
                and names==sorted(set(names)) and isinstance(baseline,dict) and set(names)<=set(baseline)
                and all(isinstance(n,str) and re.fullmatch(r'[A-Za-z0-9_.-]+',n) and isinstance(b,dict)
                        and set(b)=={'container_id','image_id'} and isinstance(b['container_id'],str) and HEX.fullmatch(b['container_id'])
                        and isinstance(b['image_id'],str) and ID.fullmatch(b['image_id']) for n,b in baseline.items()),
                'RETENTION_STAGE_RECEIPT_SCOPE')
        if key in PRODUCT_STAGE_COMPONENTS:
            expected_role,repo,name,_=PRODUCT_STAGE_COMPONENTS[key]
            require(role==expected_role and repo_of(ref)==repo and names==[name],
                    'RETENTION_PRODUCT_STAGE_SCOPE')
        if doc['schema']==2:
            family=doc['family'];repo=repo_of(ref)
            require(isinstance(doc['config_sha256'],str) and HEX.fullmatch(doc['config_sha256'])
                    and isinstance(family,dict) and set(family)=={'review','projection'},
                    'RETENTION_STAGE_DISPLACEMENT_SCOPE')
            review=family['review'];projection=family['projection']
            require(isinstance(review,dict) and isinstance(projection,dict)
                    and review.get('repository')==repo and projection.get('repository')==repo
                    and projection.get('requested')==dict.fromkeys(names,ref)
                    and release_slot_review(review,projection['requested'])==projection
                    and not projection['blockers'] and len(projection['evict_before_pull'])==1
                    and projection['evict_before_pull'][0]['image_id'] in review['rollback']
                    and review['live_containers']=={n:b['container_id'] for n,b in baseline.items()}
                    and all(review['track_pairs'][n][0]==baseline[n]['image_id'] for n in names),
                    'RETENTION_STAGE_DISPLACEMENT_SCOPE')
        result[key]=doc
    return result


def stage_targets_current(doc,images,rows):
    matches=[im['Id'] for im in images if doc['reference'] in (im.get('RepoDigests') or [])]
    return len(matches)==1 and all(n in rows and rows[n]['Image']==matches[0]
        and rows[n]['State']['Running'] for n in doc['targets'])


def stage_pair_handoff(doc,images,rows,pairs):
    """Image observation alone cannot discharge a staged rollback obligation.

    The canonical planner must independently prove the exact predecessor for
    every changed track. A no-op track retains its already reviewed pair.
    """
    if not stage_targets_current(doc,images,rows):return False
    for name in doc['targets']:
        cur=rows[name]['Image'];old=doc['baseline'][name]['image_id'];pair=pairs.get(name,[])
        if old==cur:
            if not pair or pair[0]!=cur:return False
        elif pair!=[cur,old]:return False
    return True


def stage_discard_intent(base,doc):
    folder=base/STAGE_DIRECTORY/'discard'
    if not folder.exists() and not folder.is_symlink():return None
    safe_dir(folder);path=folder/(doc['checksum']+'.json')
    if not path.exists() and not path.is_symlink():return None
    intent=safe_json(path)
    require(isinstance(intent,dict) and set(intent)=={'schema','reservation','candidate_id','checksum'}
         and intent['schema']==1 and intent['reservation']==doc['checksum']
         and isinstance(intent['candidate_id'],str) and ID.fullmatch(intent['candidate_id'])
         and intent['checksum']==digest({k:v for k,v in intent.items() if k!='checksum'}),
         'HOUSEKEEPER_STAGE_DISCARD_INTENT_INVALID')
    return intent


PEER_RECOVERY_FENCE = 'native-recovery-peer.json'


def native_recovery_peer_fence(base):
    """The peer fence is not a lease: a lost connection never releases it."""
    path=base/PEER_RECOVERY_FENCE
    if not path.exists() and not path.is_symlink():return None
    doc=safe_json(path)
    require(isinstance(doc,dict) and set(doc)=={'schema','scope','host','fence_id','checksum'}
            and doc['schema']==1 and isinstance(doc['host'],str) and bool(doc['host'])
            and isinstance(doc['scope'],dict) and set(doc['scope'])=={'schema','run_id','manifest_sha256','web_plan','infra_plan'}
            and doc['scope']['schema']==1 and all(isinstance(doc['scope'][k],str) and HEX.fullmatch(doc['scope'][k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan'))
            and isinstance(doc['fence_id'],str) and HEX.fullmatch(doc['fence_id'])
            and doc['checksum']==digest({k:v for k,v in doc.items() if k!='checksum'}),
            'RETENTION_NATIVE_PEER_FENCE_INVALID')
    return doc


def require_no_recovery_fences(base):
    # Check existence, not a caller-supplied role or an inferred expiry. A
    # corrupt or dangling marker is also a fence, never permission to write.
    path=base/STAGE_DIRECTORY/'native-recovery'/'active.json'
    require(not path.exists() and not path.is_symlink(),'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_ACTIVE')
    require(native_recovery_peer_fence(base) is None,'HOUSEKEEPER_NATIVE_PEER_FENCE_ACTIVE')


def native_recovery_completion(base,intent):
    folder=base/STAGE_DIRECTORY/'native-recovery'
    path=folder/('completed-'+intent['checksum']+'.json')
    if not path.exists() and not path.is_symlink():return None
    safe_dir(folder);receipt=safe_json(path)
    require(isinstance(receipt,dict) and set(receipt)=={'schema','intent','stage','link','checksum'}
            and receipt['schema']==1 and receipt['intent']==intent
            and receipt['checksum']==digest({k:v for k,v in receipt.items() if k!='checksum'}),
            'RETENTION_NATIVE_RECOVERY_COMPLETION_INVALID')
    stage=receipt['stage'];link=receipt['link'];p=intent['plan']
    require(isinstance(stage,dict) and stage.get('schema')==2 and stage.get('role')==intent['role']
            and stage.get('host')==intent['host'] and stage.get('component')==intent['component']
            and stage.get('checksum')==intent['reservation']==digest({k:v for k,v in stage.items() if k!='checksum'})
            and isinstance(link,dict) and set(link)=={'schema','intent','fence_id','checksum'}
            and link['schema']==1 and link['intent']==intent['checksum'] and isinstance(link['fence_id'],str)
            and HEX.fullmatch(link['fence_id']) and link['checksum']==digest({k:v for k,v in link.items() if k!='checksum'}),
            'RETENTION_NATIVE_RECOVERY_COMPLETION_SCOPE')
    require(set(p['prior_pairs'])==set(p['local']['live_consumers'])==set(stage['family']['review']['track_pairs']),
            'RETENTION_NATIVE_RECOVERY_COMPLETION_SCOPE')
    repo=repo_of(stage['reference'])
    for name,pair in p['prior_pairs'].items():
        prior=stage['family']['review']['track_pairs'][name]
        require(isinstance(pair,dict) and set(pair)=={'current','rollback','container_id','current_image_id','rollback_image_id'}
                and pair['container_id']==p['local']['live_consumers'][name]['container_id']
                and pair['current_image_id']==p['local']['live_consumers'][name]['image_id']==prior[0]
                and pair['rollback_image_id']==(prior[1] if len(prior)==2 else None)
                and isinstance(pair['current'],str) and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',pair['current'])
                and ((pair['rollback'] is None and len(prior)==1) or (len(prior)==2 and isinstance(pair['rollback'],str) and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',pair['rollback']))),
                'RETENTION_NATIVE_RECOVERY_COMPLETION_PAIR')
    return receipt


def recovered_native_pair(base,role,host,repo,name,row,images,routines):
    """A restored pair is usable only for the exact restored live identity.

    Never turn a rolled-back native run into a successful activation. A later
    release with a different container identity does not inherit this proof.
    """
    if role!='web':return None
    folder=base/STAGE_DIRECTORY/'native-recovery'
    if not folder.exists() and not folder.is_symlink():return None
    safe_dir(folder);matches=[]
    for path in sorted(folder.glob('completed-*.json')):
        raw=safe_json(path);intent=raw['intent'];checksum=intent['checksum'];plan=intent['plan']
        require(HEX.fullmatch(checksum) and path.name=='completed-'+checksum+'.json'
                and intent['role']==role and intent['host']==host and intent['schema']==1
                and checksum==digest({k:v for k,v in intent.items() if k!='checksum'})
                and plan['plan_sha256']==digest({k:v for k,v in plan.items() if k!='plan_sha256'}),
                'RETENTION_NATIVE_RECOVERY_COMPLETION_SCOPE')
        receipt=native_recovery_completion(base,intent)
        p=plan['prior_pairs'].get(name)
        if p is None or p['container_id']!=row['Id'] or p['current_image_id']!=row['Image']:continue
        require(repo_of(receipt['stage']['reference'])==repo and resolve(images,p['current'])==row['Image'],
                'RETENTION_NATIVE_RECOVERY_CURRENT_DRIFT')
        local=plan['local'];bound=[(d,j) for rid,d,j in routines if rid==intent['run_id']]
        require(len(bound)==1 and bound[0][1] is not None and bound[0][1]['status']=='rolled-back'
                and digest(bound[0][0])==local['prepared_sha256'] and digest(bound[0][1])==local['journal_sha256'],
                'RETENTION_NATIVE_RECOVERY_JOURNAL_DRIFT')
        if p['rollback'] is not None:require(resolve(images,p['rollback'])==p['rollback_image_id'],'RETENTION_NATIVE_RECOVERY_ROLLBACK_DRIFT')
        matches.append((p['rollback_image_id'],intent['run_id']))
    require(len({p[0] for p in matches})<=1,'RETENTION_NATIVE_RECOVERY_PAIR_CONFLICT')
    return matches[0] if matches else None


def native_recovery_intent(base,role,host,*,receipts=None):
    """One durable Web recovery intent, never an accepted-pair receipt."""
    folder=base/STAGE_DIRECTORY/'native-recovery'
    if not folder.exists() and not folder.is_symlink():return None
    safe_dir(folder);path=folder/'active.json'
    if not path.exists() and not path.is_symlink():return None
    intent=safe_json(path)
    require(isinstance(intent,dict) and set(intent)=={'schema','role','host','component','reservation','run_id','plan','checksum'}
         and intent['schema']==1 and role=='web' and intent['role']==role and intent['host']==host
         and isinstance(intent['component'],str) and intent['component'] in STAGE_KEYS - PRODUCT_STAGE_COMPONENTS.keys()
         and isinstance(intent['reservation'],str) and HEX.fullmatch(intent['reservation'])
         and isinstance(intent['run_id'],str) and HEX.fullmatch(intent['run_id'])
         and intent['checksum']==digest({k:v for k,v in intent.items() if k!='checksum'}),
         'RETENTION_NATIVE_RECOVERY_INTENT_INVALID')
    receipts=stage_reservations(base,role,host) if receipts is None else receipts
    doc=receipts.get(intent['component']);p=intent['plan']
    completion=native_recovery_completion(base,intent)
    if completion is not None:
        require(doc is None or doc==completion['stage'],'RETENTION_NATIVE_RECOVERY_COMPLETION_SCOPE')
        if doc is None:doc=completion['stage']
    require(doc is not None and doc['schema']==2 and doc['checksum']==intent['reservation']
         and isinstance(p,dict) and p.get('schema')==1 and p.get('status')=='CROSS_HOST_RECOVERY_PLAN_REVIEWED'
         and p.get('plan_sha256')==digest({k:v for k,v in p.items() if k!='plan_sha256'})
         and p.get('mutation_authorized') is False and p.get('candidate_discard_authorized') is False and p.get('pair_rebound') is False
         and p['local']['role']==role and p['local']['host']==host and p['local']['reservation']==intent['reservation']
         and p['local']['run_id']==intent['run_id'] and p['peer']['scope']['run_id']==intent['run_id']
         and p['peer']['peer_status']=='new' and p['peer']['peer_active'] is False
         and p['blockers']==['DURABLE_NATIVE_RECOVERY_AND_PAIR_REBINDING_REQUIRED']
         and p['other_stage_reservations']=={} and (set(receipts)=={intent['component']} or (not receipts and completion is not None)),
         'RETENTION_NATIVE_RECOVERY_INTENT_SCOPE')
    require(stage_discard_intent(base,doc) is None,'RETENTION_NATIVE_RECOVERY_DISCARD_CONFLICT')
    return intent


def stage_reservation_pins(base,role,host,images,rows,*,receipts=None,pairs=None):
    receipts=stage_reservations(base,role,host) if receipts is None else receipts
    recovery=native_recovery_intent(base,role,host,receipts=receipts)
    result={}
    for key,doc in receipts.items():
        intent=stage_discard_intent(base,doc)
        if recovery is None and intent is None and stage_pair_handoff(doc,images,rows,pairs or {}):continue
        result[key]=reference_ids([doc['reference'],{n:doc['baseline'][n] for n in doc['targets']},intent],images)
        if recovery is not None:
            # Even the legacy retention caller must preserve all resident
            # images of the affected family while a recovery is reserved.
            repo=repo_of(doc['reference'])
            result[key].update(im['Id'] for im in images if any(repo_of(ref)==repo for ref in (im.get('RepoDigests') or [])+(im.get('RepoTags') or [])))
    return result


def completed_legacy_image_ids(folder,records,role,host,live):
    """Only a fully terminal initial cutover with exact immutable evidence.

    Do not infer terminal status from a filename, image age, or a newer
    release alone. Unknown retry, recovery and app-update histories remain
    protected. Preserve the JSON records even when image pins are obsolete.
    """
    manifest=records.get('release.json',{});state=records.get('state.json',{})
    if (manifest.get('HOSTS',{}).get(role,[None,None])[1]!=host or
            state.get('run_id')!=folder.name or state.get('role')!=role or
            state.get('release')!=manifest.get('SHA') or state.get('status')!='prepared' or
            state.get('current')!='activation-not-authorized' or
            not state.get('phases') or not all(v.get('status')=='passed' for v in state['phases'].values())):
        return set()
    if any(n.startswith(('application-update','pre-migration','technical-cutover-retry')) for n in records):
        return set()
    prefix='technical-cutover-attempt-'
    attempts={}
    for n,v in records.items():
        if not n.startswith('technical-cutover'):continue
        match=re.fullmatch(prefix+r'([a-f0-9]{64})[.](approval|'+role+r')[.]json',n)
        if not match:return set()
        attempts.setdefault(match[1],{})[match[2]]=v
    if not attempts:return set()
    obsolete=set()
    for code,pair in attempts.items():
        if set(pair)!={'approval',role}:return set()
        j=pair[role];approval=pair['approval'];scope=j.get('scope',{})
        if (j.get('schema')!=1 or j.get('role')!=role or j.get('code_sha256')!=code or
                j.get('status')!=('technical-activation-passed' if role=='web' else 'opened') or
                not j.get('finished') or not j.get('events') or
                j['events'][-1].get('event')!=('technical-health-passed' if role=='web' else 'infra-phase-complete') or
                scope.get('run_id')!=folder.name or
                scope.get('manifest_sha256')!=hashlib.sha256((folder/'release.json').read_bytes()).hexdigest() or
                approval.get('scope')!=scope or approval.get('code_sha256')!=code or
                approval.get('maintenance_authorized') is not True):
            return set()
        pin=scope.get(role+'_plan','')
        if not isinstance(pin,str) or not HEX.fullmatch(pin):return set()
        doc=records.get('activation-plan-'+pin+'.json',{})
        if (digest(doc)!=pin or doc.get('prepared_run')!=folder.name or
                doc.get('release')!=manifest.get('SHA') or doc.get('role')!=role or
                doc.get('activation_authorized') is not False or
                doc.get('prepared_state_sha256')!=hashlib.sha256((folder/'state.json').read_bytes()).hexdigest()):
            return set()
        selected=[x for x in doc.get('services',[]) if x.get('name') in live]
        if set(x['name'] for x in selected)!=set(live):return set()
        for row in selected:
            old=row.get('old_image_id');candidate=row.get('candidate_image_id')
            if not all(isinstance(i,str) and ID.fullmatch(i) for i in (old,candidate)) or live[row['name']]['Image'] in (old,candidate):
                return set()
            obsolete.update((old,candidate))
    # Do not supersede unaccounted activation plans in the same run.
    approved_plans={pair[role]['scope'][role+'_plan'] for pair in attempts.values()}
    if {n[len('activation-plan-'):-5] for n in records if n.startswith('activation-plan-')}!=approved_plans:
        return set()
    return obsolete


def pending_pins(base, role, host, images, live, routines, extra, *, provenance=None, accepted_runs=(), retired_owned=()):
    """Retain recoverable operations, not every superseded staging snapshot.

    All actual container refs, the accepted pair and shared consumer pins are
    independently protected by the planner. History is never deleted here.
    Unknown legacy state remains protected until separately reconciled.
    """
    protected=set()
    def pin(value,source):
        ids=reference_ids(value,images)
        protected.update(ids)
        if provenance is not None:
            for i in ids:provenance.setdefault(i,set()).add(source)

    pin(extra,'explicit-release')
    # Images owned by a completed (terminal) routine that a different accepted
    # pair has proved superseded are retired everywhere, not just from that
    # routine's renewal handoff: a matching-baseline staging/prepared receipt
    # must not re-pin a candidate the accepted pair already displaced.
    retired_owned=set(retired_owned)
    # A routine must match every selected service's original container and
    # image. A partial match cannot authorize preparation or activation.
    def matches_baseline(doc):
        relevant=[x for x in plans(doc) if x['name'] in live]
        return bool(relevant) and all(x['old_container_id']==live[x['name']]['Id'] and
                                      x['old_image_id']==live[x['name']]['Image'] for x in relevant)
    def stage_source(path):
        return path.parent.name+'/'+path.name

    for dirname in ('update-staging','update-prepared'):
        folder=base/dirname
        if not folder.exists():continue
        safe_dir(folder)
        for path in sorted(folder.glob('*.json')):
            doc=safe_json(path)
            require(HEX.fullmatch(path.stem) and digest(doc)==path.stem and doc['role']==role
                    and doc['host']==host and doc['activation_authorized'] is False,'RETENTION_RECEIPT_SCOPE')
            if matches_baseline(doc):
                pin(sorted(reference_ids(doc,images)-retired_owned),stage_source(path))

    accepted=set(accepted_runs)
    for rid,doc,j in routines:
        if j is not None:
            if j['status'] not in TERMINAL:
                # A verified supersession is NOT accepted image-pair evidence.
                # Keep all historical operation pins until separately reconciled.
                pin([doc,j],'routine/'+rid+'/reconciled-history')
                continue
            # Historical terminal routine evidence may include images from a
            # previously replaced platform component. Only omit that
            # component's *own* prior image IDs when a different exact
            # accepted pair is proven live. Preserve other renewal references.
            value=[j.get('renewal_handoff',{}),*[e.get('details',{}) for e in j['events'] if e.get('event','').startswith('renewal-')]]
            refs=reference_ids(value,images)
            if accepted and rid not in accepted and j['status']==('passed' if role=='web' else 'opened'):
                selected=[x for x in plans(doc) if x['name'] in live]
                if (set(x['name'] for x in selected)==set(live) and
                        all(j.get('containers',{}).get(x['name']) and
                            j['containers'][x['name']]!=live[x['name']]['Id'] and
                            x['candidate_image_id']!=live[x['name']]['Image'] for x in selected)):
                    superseded={x[k] for x in selected for k in ('old_image_id','candidate_image_id')}
                    refs-=superseded
            # A terminal handoff in an older routine can cite predecessors
            # from *other* completed routines. Those image IDs are history,
            # not a separate rollback contract for this platform family.
            # Only retire independently proved owned IDs; keep currently
            # accepted handoff evidence and unknown/cross-family dependencies.
            if accepted and rid not in accepted and j['status'] in TERMINAL:
                refs-=retired_owned
            pin(sorted(refs),'routine/'+rid+'/renewal')
        if j is None:
            # A bound routine with unknown outcome remains protected even if
            # only one service still has the original identity.
            if any(x['name'] in live and x['old_container_id']==live[x['name']]['Id'] for x in plans(doc)):
                pin(doc,'routine/'+rid+'/bound')

    # The initial/legacy controller has different recovery authorities. A
    # historical receipt is not proof of terminal state. Keep unresolved
    # legacy references and identify their exact source for reconciliation.
    for folder in sorted((base/'runs').iterdir()):
        if not HEX.fullmatch(folder.name) or (folder/'routine.json').exists():continue
        records={}
        for path in sorted(folder.glob('*.json')):
            if path.name=='release.json' or path.name.startswith(('activation-plan','technical-cutover','application-update','state','pre-migration')):
                records[path.name]=safe_json(path)
        obsolete=completed_legacy_image_ids(folder,records,role,host,live) if accepted else set()
        for name,value in records.items():
            # Exclude only the exact obsolete images of those historical
            # services. Unrelated dependencies remain pinned.
            pin(sorted(reference_ids(value,images)-obsolete),'legacy/'+folder.name+'/'+name)
    return protected


def direct_evidence_report(base, role, images):
    """Bounded, read-only diagnostic. Never promote a direct receipt to a pin.

    Old direct app rollouts did not record accepted image pairs. Report exact
    local references from available root-owned evidence without exporting
    raw receipt contents, environment variables or database credentials.
    """
    folder=base/'direct-rollouts'
    if not folder.exists():return []
    safe_dir(folder)
    result=[]
    for work in sorted(folder.iterdir()):
        if not work.is_dir() or work.is_symlink():continue
        safe_dir(work)
        for path in sorted(work.glob('*.json')):
            if path.name!='journal.json' and not path.name.endswith(('-rollback.json','-receipt.json')):continue
            if len(result)>=100:
                return result+[{'truncated':True}]
            try:
                value=safe_json(path)
                require(isinstance(value,dict),'RETENTION_DIRECT_EVIDENCE_FORMAT')
                if value.get('role') not in (None,role):continue
                status=value.get('status',value.get('phase'))
                if not isinstance(status,str) or not re.fullmatch('[a-zA-Z0-9_-]{1,64}',status):status=None
                refs=sorted(reference_ids(value,images))
                result.append({'file':str(path.relative_to(folder)), 'status':status,
                               'local_image_ids':refs[:40], 'reference_count':len(refs)})
            except (RuntimeError,OSError,ValueError,KeyError) as exc:
                result.append({'file':str(path.relative_to(folder)), 'read_error':type(exc).__name__})
    return result



# V15.5 historical manual deployment, independently verified against the
# cross-host plan 074992cce1c3103aceeb84046251ddd583bbea894faca4acb7075cea5fa8f03b.
# This is evidence for a preview only, never a substitute for acceptance.
DIRECT_REVIEWED = {
    'web': ('bb4fd3b43-web-u1v734qb', '0d2211b6d6e22dec7bb58c923c148a39518378cfabbd80f9e098ba68a5dcebe5',
            'zoebuild-web', 'ghcr.io/jhector1/zoeskoul-zoebuild',
            ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority')),
    'infra': ('bb4fd3b43-infra-9lnqqq59', '8c819cb79ba1bc50b357f8b0c4308d4061040ca278fadcb8f9d967b1432c36bb',
              'zoebuild-runner','ghcr.io/jhector1/zoeskoul-runner', ('runner',)),
}


def reviewed_direct_pair(base, role, repo, names, docker=D):
    work_name, baseline_pin, project, expected_repo, services = DIRECT_REVIEWED[role]
    require(repo==expected_repo and set(names)=={project+'-'+s+'-1' for s in services},
            'RETENTION_DIRECT_REVIEW_SCOPE')
    parent=base/'direct-rollouts';work=parent/work_name
    safe_dir(parent);safe_dir(work)
    baseline_file=work/'baseline.json'
    baseline=safe_json(baseline_file)
    require(hashlib.sha256(baseline_file.read_bytes()).hexdigest()==baseline_pin
            and set(baseline)==set(services),'RETENTION_DIRECT_BASELINE_DRIFT')
    images,refs=inventory(docker);live=service_rows(docker,names)
    current=set();rollback=set()
    for svc in services:
        b=baseline[svc];name=project+'-'+svc+'-1';row=live[name]
        old,new=b['image'],b['candidate']
        require(ID.fullmatch(old) and ID.fullmatch(new) and old!=new
                and row['Image']==new and row['Id']!=b['container']
                and row['Config']['Image']==repo+'@'+new,
                'RETENTION_DIRECT_LIVE_DRIFT:'+name)
        for suffix,image_id in (('.json',new),('-rollback.json',old)):
            require(resolve(images,repo+'@'+image_id)==image_id
                    and safe_json(work/(svc+suffix))=={'services':{svc:{'image':repo+'@'+image_id,'pull_policy':'never'}}},
                    'RETENTION_DIRECT_OVERLAY_DRIFT:'+name)
        labels=row['Config'].get('Labels') or {}
        require(labels.get('com.docker.compose.project')==project and labels.get('com.docker.compose.service')==svc
                and str(work/(svc+'.json')) in labels.get('com.docker.compose.project.config_files','').split(','),
                'RETENTION_DIRECT_COMPOSE_DRIFT:'+name)
        current.add(new);rollback.add(old)
    require(len(current)==len(rollback)==1,'RETENTION_DIRECT_MIXED_PAIR')
    return images,refs,live,current,rollback,parent


def reviewed_direct_preview(base, role, host, repo, names, extra, docker=D):
    images,refs,live,current,rollback,parent=reviewed_direct_pair(base,role,repo,names,docker)
    routines=read_routines(base,role,host);sources={}
    # No retirement based on a historical manual image pair. Preserve all
    # pending/legacy pins and every local immutable reference in direct JSON.
    protected=set(pending_pins(base,role,host,images,live,routines,extra,provenance=sources))
    for folder in sorted(parent.iterdir()):
        # Historical V15.4 wrote its database backup beside rollout directories.
        # It is not image evidence: validate metadata only, never read or remove it.
        st=folder.lstat()
        if re.fullmatch(r'platform-before-v154-[a-zA-Z0-9_-]+\.dump',folder.name) and stat.S_ISREG(st.st_mode):
            require(st.st_uid==EVIDENCE_UID and not st.st_mode & 0o077
                    and st.st_nlink==1 and folder.resolve()==folder,
                    'RETENTION_UNSAFE_BACKUP:'+folder.name)
            continue
        safe_dir(folder)
        for root,dirs,files in os.walk(folder,followlinks=False):
            root=Path(root);safe_dir(root)
            for d in dirs:safe_dir(root/d)
            for filename in sorted(files):
                if not filename.endswith('.json'):continue
                path=root/filename
                value=safe_json(path)
                for image_id in reference_ids(value,images):
                    protected.add(image_id)
                    sources.setdefault(image_id,set()).add('direct-rollouts/'+str(path.relative_to(parent)))
    # Report known shared consumers without treating their unreviewed rollback
    # dependencies as dispensable. This is a diagnostic, not deletion authority.
    family={r['Id'] for r in images if any(repo_of(x)==repo for x in (r.get('RepoTags') or [])+(r.get('RepoDigests') or []))}
    shared={}
    for cid in output(docker+['ps','-aq','--no-trunc']).splitlines():
        row=json.loads(output(docker+['container','inspect',cid]))[0]
        if row['Image'] in family and row['Name'].lstrip('/') not in live:
            shared[row['Name'].lstrip('/')]=row['Image']
    result=plan(repo,images,refs,current,rollback,protected,accepted=True)
    for row in result['images']:
        row['pin_sources']=sorted(sources.get(row['image_id'],()))[:12]
        row['pin_source_count']=len(sources.get(row['image_id'],()))
        if row['action']=='eligible-after-revalidation':row['action']='unproven-obsolete-review-required'
    result.update(accepted_activation=False, eligible_count=0,
                  proof_kind='verified-historical-manual-pair-preview-only',
                  current=sorted(current),rollback=sorted(rollback),accepted_runs=[],
                  shared_consumers=shared,shared_rollback_review_required=bool(shared),
                  execution_blocked='RETENTION_DIRECT_ROLLOUT_IMAGE_PROOF_REQUIRED')
    return result


def free_bytes(docker):
    root=output(docker+['info','--format','{{.DockerRootDir}}'])
    require(root.startswith('/'),'RETENTION_DOCKER_ROOT')
    return shutil.disk_usage(root).free


def docker_timestamp(value):
    # Python 3.10's fromisoformat rejects Docker RFC3339Nano fractions.
    # Parse whole seconds and nanoseconds independently for exact ordering.
    match=re.fullmatch(r'(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})',value) if isinstance(value,str) else None
    require(match is not None,'RETENTION_DOCKER_TIMESTAMP_INVALID')
    second,fraction,zone=match.groups()
    try:
        utc=datetime.datetime.fromisoformat(second+zone.replace('Z','+00:00')).astimezone(datetime.timezone.utc)
    except ValueError:
        raise RuntimeError('RETENTION_DOCKER_TIMESTAMP_INVALID') from None
    return utc,int((fraction or '').ljust(9,'0'))


def shared_consumer_pins(registry, host, repo, images, consumers, owned):
    """Root-owned enrollment; frozen consumers retain all possible historical
    rollback images and all images not proved to be deployment candidates."""
    require(registry.get('schema')==1 and registry.get('host')==host
            and isinstance(registry.get('consumers'),dict), 'RETENTION_CONSUMER_REGISTRY_SCOPE')
    pins=set(); evidence={}
    for name,row in sorted(consumers.items()):
        entry=registry['consumers'].get(name)
        require(isinstance(entry,dict) and entry.get('repository')==repo,
                'RETENTION_SHARED_CONSUMER_REVIEW_REQUIRED')
        require(row['State']['Running'] and not row['State'].get('Restarting')
                and not row['State'].get('OOMKilled')
                and row['State'].get('Health',{}).get('Status')=='healthy',
                'RETENTION_SHARED_CONSUMER_UNHEALTHY')
        current=entry.get('current')
        require(isinstance(current,str) and current.startswith(repo+'@sha256:')
                and row['Config']['Image']==current and resolve(images,current)==row['Image'],
                'RETENTION_SHARED_CONSUMER_DRIFT')
        pins.add(row['Image'])
        if entry.get('mode')=='pair':
            rollback=entry.get('rollback')
            require(set(entry)=={'repository','mode','current','rollback'}
                    and isinstance(rollback,str) and rollback.startswith(repo+'@sha256:'),
                    'RETENTION_SHARED_ROLLBACK_REQUIRED')
            previous=resolve(images,rollback)
            require(previous!=row['Image'],'RETENTION_SHARED_ROLLBACK_REQUIRED')
            pins.add(previous)
        elif entry.get('mode')=='frozen':
            require(set(entry)=={'repository','mode','current','container_id','created'}
                    and entry['container_id']==row['Id'] and entry['created']==row['Created'],
                    'RETENTION_SHARED_CONSUMER_DRIFT')
            cutoff=docker_timestamp(row['Created'])
            for image in images:
                # Never guess the previous image by tag or image age. Age is
                # only an additional conservative exclusion for frozen consumers.
                # Docker may expose the immutable identity itself in RepoTags.
                # Only actual tags/other aliases constitute additional protection.
                immutable={ref for ref in (image.get('RepoDigests') or []) if repo_of(ref)==repo}
                extra_aliases=any(ref not in immutable|{'<none>:<none>',repo+'@'+image['Id']}
                                  for ref in (image.get('RepoTags') or []))
                if (image['Id'] not in owned or extra_aliases
                    or docker_timestamp(image['Created'])<=cutoff):
                    pins.add(image['Id'])
        else:
            raise RuntimeError('RETENTION_SHARED_CONSUMER_MODE')
        evidence[name]=entry
    return pins,evidence


def owned_candidates(routines,names,images,repo):
    local={row['Id'] for row in images}; result=set()
    for _,doc,journal in routines:
        if not journal or journal['status'] not in TERMINAL:
            continue
        for row in plans(doc):
            if row['name'] not in names:continue
            for id_key,ref_key in (('candidate_image_id','candidate_image'),('old_image_id','rollback_image')):
                image_id,ref=row[id_key],row[ref_key]
                if image_id in local and repo_of(ref)==repo:
                    require(resolve(images,ref)==image_id,'RETENTION_CANDIDATE_IDENTITY')
                    result.add(image_id)
    return result


def executable_plan(base, role, host, repo, names, extra, web_accepted=(), docker=D):
    images,refs=inventory(docker);live=service_rows(docker,names)
    routines=read_routines(base,role,host)
    shared_pins=set();shared_evidence={}
    if repo.endswith(('/zoeskoul-runner','/zoeskoul-web')):
        family={r['Id'] for r in images if any(repo_of(x)==repo for x in (r.get('RepoTags') or [])+(r.get('RepoDigests') or []))}
        consumers={}
        containers=output(docker+['ps','-aq','--no-trunc']).splitlines()
        for offset in range(0,len(containers),100):
            for row in json.loads(output(docker+['container','inspect']+containers[offset:offset+100])):
                name=row['Name'].lstrip('/')
                if row['Image'] in family and name not in live:
                    consumers[name]=row
        if consumers:
            registry=base/'image-retention-consumers.json'
            require(registry.exists(),'RETENTION_SHARED_CONSUMER_REVIEW_REQUIRED')
            shared_pins,shared_evidence=shared_consumer_pins(
                safe_json(registry),host,repo,images,consumers,
                owned_candidates(routines,names,images,repo))
    current,rollback,proof=accepted_pair(routines,live,role,images,repo,web_accepted)
    sources={}
    # The current/rollback pair and all container refs are separately
    # protected in plan(). Pending staging and explicit release pins remain.
    retired=owned_candidates(routines,names,images,repo)-current-rollback-refs-shared_pins
    protected=pending_pins(base,role,host,images,live,routines,extra,provenance=sources,accepted_runs=proof,retired_owned=retired) | shared_pins
    stage_docs=stage_reservations(base,role,host)
    if stage_docs:
        stage_rows={r['Name'].lstrip('/'):r for r in container_rows(docker)}
        pairs={n:[r['Image'],next(iter(rollback))] for n,r in live.items()}
        for key,ids in stage_reservation_pins(base,role,host,images,stage_rows,receipts=stage_docs,pairs=pairs).items():
            protected.update(ids)
            for i in ids:sources.setdefault(i,set()).add('release-stage/'+key)
    result=plan(repo,images,refs,current,rollback,protected,accepted=True)
    for row in result['images']:
        i=row['image_id']
        labels=sorted(sources.get(i,()))
        if i in shared_pins:labels.append('shared-consumer-policy')
        if labels:
            row['pin_source_count']=len(labels)
            # Bounded diagnostics: never export receipt contents or arbitrary
            # values. Full protection is still recomputed on every removal.
            row['pin_sources']=labels[:12]
    result.update(accepted_runs=proof,current=sorted(current),rollback=sorted(rollback),shared_consumers=shared_evidence,
                  family_image_bytes={r['Id']:r.get('Size') for r in images if r['Id'] in {x['image_id'] for x in result['images']}})
    return result


def execute_plan(review, refresh, remove, audit):
    # Recompute complete authoritative protection before each non-force rm.
    # Docker independently refuses deletion of referenced images. No tag-based
    # deletes, no volume/container pruning, no forced removal, no automatic retry.
    removed=[]
    for row in review['images']:
        if row['action']!='eligible-after-revalidation':continue
        image_id=row['image_id'];fresh=refresh()
        require(all(fresh[k]==review[k] for k in ('repository','current','rollback','accepted_runs')) and all(fresh.get(k)==review.get(k) for k in ('shared_consumers','track_pairs','pair_sources','live_containers')),'RETENTION_ACCEPTED_PAIR_DRIFT')
        match=[x for x in fresh['images'] if x['image_id']==image_id]
        require(len(match)==1 and match[0]['action']=='eligible-after-revalidation'
                and all(match[0].get(k)==row.get(k) for k in ('registry_refs','local_tags')),'RETENTION_IMAGE_PROTECTION_DRIFT')
        audit('remove-intent',image_id)
        try:remove(image_id)
        except subprocess.CalledProcessError:
            audit('remove-refused',image_id);continue
        audit('removed',image_id);removed.append(image_id)
    return removed


HOSTED_POLICY=Path('/etc/zoebuild-hosting/runtime.json')
HOSTED_REPO='ghcr.io/jhector1/zoeskoul-publish-pilot'


def owned_read(path,uid,private=True):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        require(stat.S_ISREG(st.st_mode) and st.st_uid==uid and st.st_nlink==1 and not st.st_mode&(0o077 if private else 0o022) and 0<st.st_size<=16*1024**2,'RETENTION_HOSTED_FILE_SCOPE')
        raw=f.read(st.st_size+1)
        require(len(raw)==st.st_size and os.fstat(f.fileno()).st_mtime_ns==st.st_mtime_ns,'RETENTION_HOSTED_FILE_DRIFT')
        return json.loads(raw)


def owner_dir(path,uid):
    st=path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and not st.st_mode&0o077 and path.resolve()==path,'RETENTION_HOSTED_DIRECTORY_SCOPE')


def hosted_receipt_pins(home,uid,images):
    """Keep every live or reclaimed release receipt, not just containers."""
    parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
    for path in (home/'.zoeskoul',parent.parent,parent):owner_dir(path,uid)
    pins=set()
    for project in sorted(parent.iterdir()):
        owner_dir(project,uid)
        require(re.fullmatch('[A-Za-z0-9_-]{4,128}',project.name),'RETENTION_HOSTED_PROJECT_SCOPE')
        for release in sorted(project.iterdir()):
            if not HEX.fullmatch(release.name):
                require(release.name in ('activation.lock','admission.json','fenced-mode-v1','fenced-active-v1.json','runtime-grants'),'RETENTION_HOSTED_PENDING_OR_UNKNOWN_STATE')
                continue
            owner_dir(release,uid);receipt=owned_read(release/'receipt.json',uid)
            require(receipt.get('projectId')==project.name and receipt.get('objectSha256')==release.name,'RETENTION_HOSTED_RECEIPT_SCOPE')
            ref=receipt.get('image','')
            require(ref.startswith(HOSTED_REPO+'@sha256:') and resolve(images,ref)==receipt.get('imageId'),'RETENTION_HOSTED_RECEIPT_IMAGE')
            pins.add(receipt['imageId'])
    return pins


def hosted_pair(base,routines,policy,images,web_accepted):
    current=resolve(images,policy['image']);matches=[]
    folder=base/'hosted-runtime-staged';require(folder.exists(),'RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR');safe_dir(folder)
    for rid,doc,j in routines:
        if rid not in web_accepted or not j or j['status']!='opened':continue
        selected=j.get('static_runtime_selected')
        if not selected:continue
        for path in folder.glob('*.json'):
            proof=safe_json(path)
            require(HEX.fullmatch(path.stem) and digest(proof)==path.stem,'RETENTION_HOSTED_STAGE_PIN')
            if proof.get('plan_sha256')!=selected.get('plan_sha256') or proof.get('release')!=doc['release']:continue
            plan_value=proof['plan'];require(digest(plan_value)==proof['plan_sha256'],'RETENTION_HOSTED_PLAN_PIN')
            if (plan_value['newConfig']['image'],plan_value['newConfig']['revision'])!=(policy['image'],policy['revision']):continue
            require(plan_value['newImageId']==current and plan_value['oldImageId']!=current and resolve(images,plan_value['oldConfig']['image'])==plan_value['oldImageId'],'RETENTION_HOSTED_ROLLBACK_PROOF')
            matches.append((rid,plan_value['oldImageId']))
    require(matches and len({previous for _,previous in matches})==1,'RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR')
    return {current},{matches[0][1]},sorted({rid for rid,_ in matches})


def hosted_executable_plan(base,host,home,uid,docker,extra,web_accepted):
    policy=owned_read(HOSTED_POLICY,0,False)
    require(policy['hostname']==host and policy['image'].startswith(HOSTED_REPO+'@sha256:'),'RETENTION_HOSTED_POLICY_SCOPE')
    images,refs=inventory(docker);routines=read_routines(base,'infra',host)
    current,rollback,proof=hosted_pair(base,routines,policy,images,web_accepted)
    protected=hosted_receipt_pins(home,uid,images)|reference_ids(extra,images)
    # Preserve any unresolved staged rollout based on the current policy.
    for path in (base/'hosted-runtime-staged').glob('*.json'):
        value=safe_json(path)
        require(HEX.fullmatch(path.stem) and digest(value)==path.stem,'RETENTION_HOSTED_STAGE_PIN')
        old=value['plan']['oldConfig']
        if (old['image'],old['revision'])==(policy['image'],policy['revision']):
            protected.update(reference_ids(value['plan'],images))
    require(owned_read(HOSTED_POLICY,0,False)==policy,'RETENTION_HOSTED_POLICY_DRIFT')
    result=plan(HOSTED_REPO,images,refs,current,rollback,protected,accepted=True)
    result.update(accepted_runs=proof,current=sorted(current),rollback=sorted(rollback),shared_consumers={})
    return result


def rootless_publisher(manifest):
    p=pwd.getpwnam('zoebuild-publish');uid=manifest['HOSTING_UID']
    require(p.pw_uid==uid,'RETENTION_ROOTLESS_UID')
    docker=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',
            f'XDG_RUNTIME_DIR=/run/user/{uid}','/usr/bin/docker','--host',f'unix:///run/user/{uid}/docker.sock']
    require(any(x.split(',')[0]=='name=rootless' for x in json.loads(output(docker+['info','--format','{{json .SecurityOptions}}']))),'RETENTION_ROOTLESS_ENGINE')
    return p,docker


def prune_web_build_cache(role, mode, accepted, docker=D):
    # Only the rootful Web build cache. Docker's unused cache collector
    # does not delete images, containers, networks or volumes. --force
    # here means skip the interactive cache-prune confirmation, not rmi -f.
    if role!='web' or not accepted or mode!='apply':return
    prune_host_build_cache(docker)


def prune_host_build_cache(docker=D, *, pressure=False):
    # Only unused cache, never an image/container/volume/system prune. A disk
    # emergency can waive the minimum age, not the canonical cache budget.
    args=docker+['builder','prune','--all','--force']
    if not pressure:args+=['--filter','until='+POLICY['webBuildCacheMinimumAge']]
    # Use the supported option advertised by the installed Docker client.
    # Older clients expose only --keep-storage; never guess from a version.
    help_text=output(docker+['builder','prune','--help'])
    flag='--reserved-space' if re.search(r'(?m)^\s*--reserved-space(?:\s|=)',help_text) else '--keep-storage'
    require(re.search(r'(?m)^\s*'+re.escape(flag)+r'(?:\s|=)',help_text) is not None,
            'RETENTION_BUILD_CACHE_BUDGET_FLAG_UNAVAILABLE')
    args+=[flag,POLICY['webBuildCacheKeepStorage']]
    subprocess.run(args,check=True,stdin=subprocess.DEVNULL,timeout=600)


# Only these platform families are enrolled by this release. Rootless customer
# runtime, preview and publication images never enter the platform eviction plan.
PLATFORM_GROUPS={
    'web': {'app': ('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-private-authority-1'),
            'signer': ('zoebuild-web-zoebuild-ingress-signer-1',), 'shared-web': ('zoeskoul-web',)},
    'infra': {'runner': ('zoebuild-runner-runner-1',)},
}
PLATFORM_CONSUMERS={'zoebuild-web-zoebuild-hosted-renewal-1','zoeskoul-learning-runner-1','zoeskoul-social-challenge-scheduler','zoebuild-web-zoebuild-fly-receiver-1'}

# Accounts is independently versioned. Do not require a service that has not
# been installed yet, or let a missing/stopped enrolled service authorize cleanup.
ACCOUNTS_CONTAINER='zoeskoul-accounts'
ACCOUNTS_REPOSITORY='ghcr.io/jhector1/zoeskoul-accounts'


def strict_platform_groups(role, overrides, docker=D):
    groups=dict(PLATFORM_GROUPS[role])
    if role=='web':
        names=set(output(docker+['ps','-a','--format','{{.Names}}']).splitlines())
        if ACCOUNTS_CONTAINER in names or ACCOUNTS_CONTAINER in overrides:
            groups['accounts']=(ACCOUNTS_CONTAINER,)
    return groups


def strict_platform_repository(key, manifest):
    if key=='shared-web':return 'ghcr.io/jhector1/zoeskoul-web'
    if key=='accounts':return ACCOUNTS_REPOSITORY
    return repo_of(manifest['IMAGES'][key])



def registry_digest_proof(docker, ref):
    # Same immutable manifest check as release_candidate_review.verify_registry.
    require(re.fullmatch(r'ghcr\.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref), 'RETENTION_REGISTRY_REF')
    raw=subprocess.check_output(docker+['buildx','imagetools','inspect',ref],text=True,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    require(re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$',raw,re.M)==[ref.split('@')[1]], 'RETENTION_REGISTRY_DIGEST')


def completed_fast_pair(base, repo, name, row, images):
    """A completed direct journal bound to the exact live Compose overlay.

    No age-based guesses, no fabricated routine acceptance. No-op replays do
    not replace the prior rollback. Historical failed journals are not pins.
    """
    labels=row['Config'].get('Labels') or {}
    files=labels.get('com.docker.compose.project.config_files','').split(',')
    parent=base/'direct-rollouts'
    for filename in reversed(files):
        overlay=Path(filename)
        if (overlay.parent.parent!=parent or overlay.name!=name+'.json'
                or not re.fullmatch(r'fast-[a-f0-9]{9}-[a-zA-Z0-9_]+',overlay.parent.name)):
            continue
        safe_dir(parent);safe_dir(overlay.parent)
        journal=safe_json(overlay.parent/'journal.json')
        require(set(journal)=={'revision','baseline','targets','events'},'RETENTION_FAST_JOURNAL_SCOPE')
        rev=journal['revision'];targets=journal['targets'];events=journal['events']
        require(isinstance(rev,str) and re.fullmatch('[a-f0-9]{40}',rev)
                and overlay.parent.name.startswith('fast-'+rev[:9]+'-')
                and isinstance(targets,list) and all(isinstance(t,list) and len(t)==5 for t in targets)
                and len({t[0] for t in targets})==len(targets)
                and set(journal['baseline'])=={t[0] for t in targets},'RETENTION_FAST_JOURNAL_SCOPE')
        target=next((t for t in targets if t[0]==name),None)
        require(target is not None,'RETENTION_FAST_SERVICE_SCOPE')
        _,project,svc,ref,target_repo=target
        require(target_repo==repo and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref),'RETENTION_FAST_SERVICE_SCOPE')
        require(safe_json(overlay)=={'services':{svc:{'image':ref,'pull_policy':'never'}}},'RETENTION_FAST_OVERLAY_DRIFT')
        # A later operator/Compose replacement can inherit a previous overlay
        # even after changing its Compose project/service identity. This is
        # not the current release's rollback proof. Ignore ONLY structurally
        # valid, stale scope when the actual image independently resolves to
        # its immutable current reference. Never accept an old pair as new.
        # Malformed overlays and an incomplete *current* journal still fail.
        if (row['Config']['Image']!=ref or labels.get('com.docker.compose.project')!=project
                or labels.get('com.docker.compose.service')!=svc):
            actual=row['Config']['Image']
            require(repo_of(actual)==repo and resolve(images,actual)==row['Image'],
                    'RETENTION_FAST_SERVICE_SCOPE')
            continue
        expected=[{'event':'prepared','service':None}]
        for t in targets:
            if {'event':'replace-intent','service':t[0]} in events:
                expected.append({'event':'replace-intent','service':t[0]})
            expected.append({'event':'image-replaced','service':t[0]})
        expected.append({'event':'images-replaced','service':None})
        require(events==expected,'RETENTION_FAST_JOURNAL_INCOMPLETE')
        b=journal['baseline'][name];old=b['image'];cur=row['Image'];prev=b['image_id']
        if {'event':'replace-intent','service':name} not in events:
            # A complete no-op replay cannot invent a different rollback.
            require(cur==prev and row['Id']==b['container_id'] and repo_of(old)==repo
                    and resolve(images,old)==cur and resolve(images,ref)==cur,
                    'RETENTION_FAST_PAIR_DRIFT')
            continue
        require(ID.fullmatch(cur) and ID.fullmatch(prev) and cur!=prev
                and HEX.fullmatch(b['container_id']) and row['Id']!=b['container_id']
                and repo_of(old)==repo and resolve(images,old)==prev and resolve(images,ref)==cur,
                'RETENTION_FAST_PAIR_DRIFT')
        by_id={im['Id']:im for im in images}
        require((by_id[cur].get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==rev
                and (by_id[prev].get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==b['revision'],
                'RETENTION_FAST_REVISION_DRIFT')
        return prev,'completed-fast-rollout:'+overlay.parent.name
    return None


def platform_family_plan(base,role,host,repo,names,overrides,web_accepted,docker=D, *,
                         enrolled=None, completed_jobs=(), artifact_pair=None, operation_pins=(),
                         inventory_snapshot=None, routines_snapshot=None):
    # Housekeeping enumerates a complete host snapshot once per review (and
    # takes a fresh snapshot before every removal). Deployment callers keep
    # their existing strict live-service inspection path unchanged.
    if inventory_snapshot is None:
        images,refs=inventory(docker);live=service_rows(docker,names)
        all_container_rows=container_rows(docker)
    else:
        require(enrolled is not None and not names,'RETENTION_SNAPSHOT_SCOPE')
        images,rows=inventory_snapshot;all_container_rows=list(rows.values());live={}
        refs={r['Image'] for r in all_container_rows}
        require(len({r['Name'] for r in all_container_rows})==len(rows)
                and all(r['Name']=='/'+n for n,r in rows.items())
                and refs<={r['Id'] for r in images},'RETENTION_SNAPSHOT_SCOPE')
    routines=read_routines(base,role,host) if routines_snapshot is None else routines_snapshot
    # A bound, still-live routine is a real operation, not historical evidence.
    for rid,doc,j in routines:
        if j is None:
            require(not any(x['name'] in live and x['old_container_id']==live[x['name']]['Id'] for x in plans(doc)),
                    'RETENTION_LIVE_BOUND_ROUTINE:'+rid)
    current={row['Image'] for row in live.values()};rollback=set();proof=[]
    # Resolve each logical service independently, including shared repositories.
    # The legacy hard-coded historical review remains diagnostic only.
    family={r['Id']:r for r in images if any(repo_of(x)==repo for x in (r.get('RepoTags') or [])+(r.get('RepoDigests') or []))}
    all_rows={row['Name'].lstrip('/'):row for row in all_container_rows if row['Image'] in family}
    require(set(live)<=set(all_rows) and all(all_rows[n]['Id']==r['Id'] and all_rows[n]['Image']==r['Image'] for n,r in live.items()),'RETENTION_PLATFORM_INVENTORY_DRIFT')
    for rid,doc,j in routines:
        if j is None:
            require(not any(x['name'] in all_rows and x['old_container_id']==all_rows[x['name']]['Id'] for x in plans(doc)),
                    'RETENTION_LIVE_BOUND_ROUTINE:'+rid)
    registry_path=base/'image-retention-consumers.json'
    registry=safe_json(registry_path) if registry_path.exists() else {'schema':1,'host':host,'consumers':{}}
    require(registry.get('schema')==1 and registry.get('host')==host and isinstance(registry.get('consumers'),dict),'RETENTION_CONSUMER_REGISTRY_SCOPE')
    pairs={};missing=[];sources={}
    allowed_consumers=PLATFORM_CONSUMERS if enrolled is None else set(enrolled)
    enrolled=set(enrolled or ());completed_jobs=set(completed_jobs);job_refs=set()
    for name,row in sorted(all_rows.items()):
        if name not in live and name not in allowed_consumers:
            missing.append({'service':name,'reason':'UNENROLLED_CONTAINER_REFERENCE'});continue
        cur=row['Image'];entry=overrides.get(name);source='operator-reviewed-pair'
        state=row['State']
        # Completed, explicitly enrolled one-shot jobs still hold their image.
        # They do not create an invented rollback or authorize container removal.
        if name in completed_jobs and not state['Running'] and state.get('Status')=='exited' and state.get('ExitCode')==0:
            job_refs.add(name);continue
        require(state['Running'] and not state.get('Restarting') and not state.get('OOMKilled'), 'RETENTION_PLATFORM_SERVICE_NOT_RUNNING:'+name)
        require(state.get('Health',{}).get('Status') in (None,'healthy'),'RETENTION_PLATFORM_SERVICE_UNHEALTHY:'+name)
        direct=completed_fast_pair(base,repo,name,row,images)
        previous=None
        if direct:
            previous,source=direct
        else:
            try:
                _,old,accepted=accepted_pair(routines,{name:row},role,images,repo,web_accepted)
                previous=next(iter(old));proof.extend(accepted);source='accepted-routine'
            except RuntimeError as e:
                if str(e)!='RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR':raise
        rebound=recovered_native_pair(base,role,host,repo,name,row,images,routines)
        if rebound is not None:
            rb,run_id=rebound
            require(previous is None or previous==rb,'RETENTION_NATIVE_RECOVERY_PAIR_CONFLICT')
            if entry is not None:
                require(resolve(images,entry['current'])==cur and (resolve(images,entry['rollback']) if entry['rollback'] is not None else rb)==rb,
                        'RETENTION_NATIVE_RECOVERY_PAIR_CONFLICT')
            source='native-rollback-recovery:'+run_id
            if rb is None:
                pairs[name]=[cur];sources[name]=source;continue
            previous=rb
        if entry is not None:
            require(set(entry)=={'current','rollback'} and resolve(images,entry['current'])==cur and repo_of(entry['current'])==repo,'RETENTION_OPERATOR_PAIR_SCOPE:'+name)
            if entry['rollback'] is None and previous is not None:
                # A current-only adoption was a bootstrap, not a permanent
                # exception to a subsequently proved immediate predecessor.
                # Only the already validated deployment journal may upgrade it.
                require(name in enrolled and name not in live,
                        'RETENTION_OPERATOR_PAIR_CONFLICT:'+name)
                pairs[name]=[cur,previous];sources[name]=source if direct else 'accepted-routine';continue
            if entry['rollback'] is None:
                frozen=registry['consumers'].get(name,{})
                if name in enrolled:
                    # Scheduled enrollment explicitly binds a current-only track.
                    # No guessed rollback; the operator must approve this digest.
                    # A tag-configured legacy container may be enrolled by
                    # its exact running image ID and immutable registry ref.
                    # The tag must still be an exact alias on that same image.
                    configured=row['Config']['Image']
                    require(previous is None and name not in live
                            and (configured==entry['current'] or
                                 repo_of(configured)==repo and configured in (family[cur].get('RepoTags') or []))
                            and state.get('Health',{}).get('Status') in (None,'healthy'),
                            'RETENTION_ENROLLED_CURRENT_ONLY_DRIFT:'+name)
                    pairs[name]=[cur];sources[name]='operator-reviewed-enrolled-current-only';continue
                require(previous is None and name not in live and name in PLATFORM_CONSUMERS
                        and row['Config']['Image']==entry['current']
                        and (not frozen or (frozen.get('mode')=='frozen' and frozen.get('repository')==repo
                        and frozen.get('container_id')==row['Id'] and frozen.get('created')==row['Created']
                        and frozen.get('current')==entry['current']==row['Config']['Image']))
                        and row['State'].get('Health',{}).get('Status')=='healthy',
                        'RETENTION_FROZEN_BASELINE_DRIFT:'+name)
                pairs[name]=[cur];sources[name]='operator-reviewed-frozen-current-only';continue
            require(repo_of(entry['rollback'])==repo,'RETENTION_OPERATOR_PAIR_SCOPE:'+name)
            prev=resolve(images,entry['rollback'])
            if previous is not None:require(prev==previous,'RETENTION_OPERATOR_PAIR_CONFLICT:'+name)
            source='operator-reviewed-pair'
        elif previous is not None:
            prev=previous
        else:
            entry=registry['consumers'].get(name,{})
            if entry.get('mode')=='pair':
                require(entry.get('repository')==repo and resolve(images,entry['current'])==cur,'RETENTION_CONSUMER_PAIR_DRIFT:'+name)
                prev=resolve(images,entry['rollback']);source='shared-consumer-registry'
            elif entry.get('mode')=='frozen':
                require(name not in live and entry.get('repository')==repo
                        and entry.get('container_id')==row['Id'] and entry.get('created')==row['Created']
                        and entry.get('current')==row['Config']['Image'] and resolve(images,entry['current'])==cur,
                        'RETENTION_FROZEN_BASELINE_DRIFT:'+name)
                pairs[name]=[cur];sources[name]='operator-reviewed-frozen-current-only';continue
            else:
                missing.append({'service':name,'current':cur,'reason':'LAST_VERIFIED_IMAGE_REQUIRED'});continue
        require(prev!=cur and prev in family,'RETENTION_PLATFORM_ROLLBACK_SCOPE:'+name)
        pairs[name]=[cur,prev];sources[name]=source
    if artifact_pair is not None:
        require(set(all_rows)<=job_refs,'RETENTION_ARTIFACT_HAS_CONTAINER_REFERENCES')
        cur=resolve(images,artifact_pair['current'])
        require(repo_of(artifact_pair['current'])==repo,'RETENTION_ARTIFACT_PAIR_SCOPE')
        pair=[cur]
        if artifact_pair['rollback'] is not None:
            prev=resolve(images,artifact_pair['rollback'])
            require(repo_of(artifact_pair['rollback'])==repo and prev!=cur,'RETENTION_ARTIFACT_PAIR_SCOPE')
            pair.append(prev)
        pairs['artifact:'+repo]=pair;sources['artifact:'+repo]='operator-reviewed-artifact-pair'
    if not pairs and not missing:
        missing.append({'reason':'NO_VERIFIED_RELEASE_TRACK'})
    proof=sorted(set(proof))
    # An unverified shared consumer prevents eviction from the whole repository.
    # A stopped or unrelated container is never removed by image retention.
    if missing:
        return {'repository':repo,'current':sorted(current),'rollback':sorted(rollback),'accepted_runs':proof,
                'missing_pairs':missing,'track_pairs':pairs,'pair_sources':sources,'images':[],
                'eligible_count':0,'local_family_versions':len(family),'deletion_performed':False,
                'available_images':[{'image_id':i,'registry_refs':sorted(r for r in (im.get('RepoDigests') or []) if repo_of(r)==repo),'revision':(im.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')} for i,im in sorted(family.items())]}
    current={p[0] for p in pairs.values()};rollback={p[1] for p in pairs.values() if len(p)==2}
    # Historical journals deliberately do not become local pins. Current
    # deployment lock, actual references, and exact per-consumer pairs govern.
    stage_pins=stage_reservation_pins(base,role,host,images,{r['Name'].lstrip('/'):r for r in all_container_rows},pairs=pairs)
    stage_ids=set().union(*stage_pins.values()) if stage_pins else set()
    result=plan(repo,images,refs,current,rollback,protected=(set(operation_pins)|stage_ids)&set(family),accepted=True,track_pairs=pairs)
    for row in result['images']:
        im=family[row['image_id']];registry_refs=sorted(r for r in (im.get('RepoDigests') or []) if repo_of(r)==repo and ID.fullmatch(r.split('@')[-1]))
        row['registry_refs']=registry_refs
        # A legacy runner rollback tag is only a local alias of the same image.
        # Other repositories or unknown aliases still block eviction.
        legacy_alias='zoebuild-local/runner:prod6b-rollback-'+row['image_id'][7:19]
        aliases={r for r in (im.get('RepoTags') or [])+(im.get('RepoDigests') or []) if r not in DANGLING_REFS and repo_of(r)!=repo}
        row['other_aliases']=sorted(aliases)
        legacy_digest='zoebuild-local/runner@'+row['image_id']
        web_alias='local/zoeskoul-web:db17-verified-'+row['image_id'][7:19]
        web_digest='local/zoeskoul-web@'+row['image_id']
        # The historical local mirror exposes both the tag and a digest alias.
        # Only these exact identities are owned by this release track. Unknown
        # aliases still block removal; current/rollback/container pins remain.
        known_alias=(repo=='ghcr.io/jhector1/zoeskoul-runner' and bool(aliases)
                     and aliases<={legacy_alias,legacy_digest}) or (repo=='ghcr.io/jhector1/zoeskoul-web'
                     and bool(aliases) and aliases<={web_alias,web_digest})
        if known_alias:
            row['reasons'].remove('shared-repository-alias')
            if not row['reasons']:row['action']='eligible-after-revalidation'
        row['local_tags']=sorted({r for r in (im.get('RepoTags') or []) if r not in DANGLING_REFS and repo_of(r)==repo and r not in registry_refs} | (aliases if known_alias else set()))
        if row['action']=='eligible-after-revalidation' and not registry_refs:
            row.update(action='keep',reasons=['immutable-registry-reference-required'])
    result.update(current=sorted(current),rollback=sorted(rollback),accepted_runs=proof,track_pairs=pairs,pair_sources=sources,
                  live_containers={n:r['Id'] for n,r in all_rows.items()},completed_job_references=sorted(job_refs),missing_pairs=[],
                  eligible_count=sum(r['action']=='eligible-after-revalidation' for r in result['images']))
    return result



def release_slot_review(review, candidates):
    """Read-only projection for pre-pull admission, using the canonical review.

    An incoming candidate takes the second slot; its baseline current becomes
    the immediate predecessor. The former rollback is no longer a reservation
    for a changing track, but may still be needed by another track or real pin.
    No-op releases preserve their pair. A remote manifest digest is not a local
    image ID. Unknown candidate IDs stay distinct until resolved after pull.
    This is *not* eviction authorization: a crash-safe admission transaction
    must record and reconcile the old rollback before any pre-pull removal.
    """
    repo=review['repository']
    require(isinstance(candidates,dict) and bool(candidates), 'RETENTION_ADMISSION_TARGETS')
    require(all(isinstance(n,str) and isinstance(ref,str) and
                re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref)
                for n,ref in candidates.items()),'RETENTION_ADMISSION_IMMUTABLE_REF')
    pairs=review.get('track_pairs',{})
    result={'repository':repo,'requested':dict(sorted(candidates.items())),
            'track_slots':{},'evict_before_pull':[],'blockers':[],
            'ready_without_eviction':False,'mutation_authorized':False}
    if review.get('missing_pairs'):
        result['blockers']=[{'reason':'RETENTION_UNVERIFIED_PAIR','details':review['missing_pairs']}]
        return result
    require(bool(pairs) and all(n in pairs for n in candidates), 'RETENTION_ADMISSION_UNKNOWN_TRACK')
    rows={r['image_id']:r for r in review['images']}
    require(len(rows)==len(review['images']) and all(ID.fullmatch(i) for i in rows), 'RETENTION_ADMISSION_INVENTORY')
    keep=set()
    for name,pair in sorted(pairs.items()):
        require(1<=len(set(pair))==len(pair)<=POLICY['maximumSteadyStateVersions'] and set(pair)<=set(rows),
                'RETENTION_ADMISSION_PAIR_SCOPE')
        cur=pair[0]
        if name not in candidates:
            slots=list(pair)
        else:
            ref=candidates[name]
            found=[i for i,r in rows.items() if ref in r.get('registry_refs',[])]
            require(len(found)<=1,'RETENTION_ADMISSION_CANDIDATE_AMBIGUOUS')
            # A missing ref is a future slot, not a guessed Docker image ID.
            if found and found[0]==cur:slots=list(pair)
            else:slots=[found[0] if found else ref,cur]
        result['track_slots'][name]=slots
        keep.update(i for i in slots if i in rows)
    for i,r in sorted(rows.items()):
        if i in keep:continue
        reasons=set(r['reasons'])-{'rollback'}
        if not r.get('registry_refs'):reasons.add('immutable-registry-reference-required')
        # The original canonical review is the sole source of actual pins and
        # alias ownership. Only the old rollback role is released in projection.
        if reasons:
            result['blockers'].append({'image_id':i,'reasons':sorted(reasons)})
        elif r['action']=='eligible-after-revalidation' or r['reasons']==['rollback']:
            result['evict_before_pull'].append({'image_id':i,'registry_refs':r['registry_refs'],'local_tags':r['local_tags']})
        else:
            result['blockers'].append({'image_id':i,'reasons':['RETENTION_ADMISSION_UNKNOWN_PROTECTION']})
    result['ready_without_eviction']=not result['blockers'] and not result['evict_before_pull']
    return result


def record_retention_event(base,role,key,review,event,image_id):
    record={'time':datetime.datetime.now(datetime.timezone.utc).isoformat(),'role':role,'component':key,'event':event,'image_id':image_id,'accepted_runs':review['accepted_runs']}
    if 'track_pairs' in review:
        record['registry_refs']=next((x.get('registry_refs',[]) for x in review['images'] if x['image_id']==image_id),[])
    af=os.open(base/'image-retention-audit.jsonl',os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(af);require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1 and not st.st_mode&0o077,'RETENTION_AUDIT_IDENTITY')
        os.write(af,(json.dumps(record,sort_keys=True)+'\n').encode());os.fsync(af)
    finally:os.close(af)
    print('RETENTION_EVENT='+json.dumps(record,sort_keys=True),flush=True)


def apply_platform_review(base,role,key,review,refresh,docker=D, *, verify=True):
    """Canonical strict eviction path shared by deployment and scheduled maintenance."""
    require(native_recovery_peer_fence(base) is None,'HOUSEKEEPER_NATIVE_PEER_FENCE_ACTIVE')
    require(not review['missing_pairs'],'RETENTION_UNVERIFIED_PAIR')
    if verify:
        for row in review['images']:
            if row['action']=='eligible-after-revalidation':
                for ref in row['registry_refs']:registry_digest_proof(docker,ref)
    def remove(image_id):
        # Non-force deletion; multiple same-repo tags can otherwise block ID removal.
        row=next(x for x in review['images'] if x['image_id']==image_id)
        for tag in row['local_tags']:
            # Removing a tag can also remove its associated digest alias.
            present=[im['Id'] for im in inventory(docker)[0]
                     if tag in (im.get('RepoTags') or [])+(im.get('RepoDigests') or [])]
            if not present:continue
            require(present==[image_id],'RETENTION_TAG_DRIFT')
            actual=json.loads(output(docker+['image','inspect',tag]))[0]
            require(actual['Id']==image_id,'RETENTION_TAG_DRIFT')
            subprocess.run(docker+['image','rm','--no-prune',tag],check=True,stdin=subprocess.DEVNULL,timeout=120)
        if image_id in {r['Id'] for r in inventory(docker)[0]}:
            subprocess.run(docker+['image','rm','--no-prune',image_id],check=True,stdin=subprocess.DEVNULL,timeout=120)
    return execute_plan(review,refresh,remove,lambda event,i:record_retention_event(base,role,key,review,event,i))


def platform_cleanup(base,role,manifest,mode,request,web_accepted,docker=D):
    require(set(request)=={'kind','role','plan_sha256','pairs'} and request['role']==role and request['kind']=='strict-platform-v1','RETENTION_PLATFORM_REQUEST')
    approved=request['plan_sha256'];overrides=request['pairs']
    require(isinstance(overrides,dict),'RETENTION_PLATFORM_PAIR_SCOPE')
    groups=strict_platform_groups(role,overrides,docker)
    require(set(overrides)<=set(PLATFORM_CONSUMERS)|{n for names in groups.values() for n in names},'RETENTION_PLATFORM_PAIR_SCOPE')
    require(all(isinstance(v,dict) and set(v)=={'current','rollback'} and all(isinstance(r,str) and re.fullmatch(r'ghcr\.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',r) for r in (v['current'],) + ((v['rollback'],) if v['rollback'] is not None else ())) for v in overrides.values()),'RETENTION_PLATFORM_PAIR_FORMAT')
    require((mode in ('plan','auto') and approved is None) or (mode=='apply' and isinstance(approved,str) and HEX.fullmatch(approved)),'RETENTION_PLATFORM_APPROVAL_REQUIRED')
    host=manifest['HOSTS'][role][1]
    def refresh(key):
        names=groups[key];repo=strict_platform_repository(key,manifest)
        try:return platform_family_plan(base,role,host,repo,names,overrides,web_accepted,docker)
        except RuntimeError as e:
            reason=str(e)
            # A blocked family contributes no removal authority. Other independently
            # verified families can still be reviewed; unknown errors fail closed.
            if not re.fullmatch(r'RETENTION_[A-Z0-9_]+(?::[A-Za-z0-9_-]+)?',reason):raise
            return {'repository':repo,'current':[],'rollback':[],'accepted_runs':[],
                    'missing_pairs':[{'reason':reason}],'track_pairs':{},'images':[],
                    'eligible_count':0,'local_family_versions':None,'deletion_performed':False}
    reviews={key:refresh(key) for key in groups};pin=digest(reviews)
    for key,review in reviews.items():print('STRICT_PLATFORM_PLAN='+json.dumps({'component':key,**review},sort_keys=True),flush=True)
    print('STRICT_PLATFORM_PLAN_SHA='+pin+' ROLE='+role,flush=True)
    print('STRICT_PLATFORM_SUMMARY='+json.dumps({'role':role,'families':{k:{'versions':v['local_family_versions'],'eligible':v['eligible_count'],'missing_pairs':v['missing_pairs'],'track_pairs':v['track_pairs']} for k,v in reviews.items()}},sort_keys=True),flush=True)
    if mode=='plan':return 'PASS'
    require(mode=='auto' or pin==approved,'RETENTION_PLATFORM_PLAN_DRIFT')
    # Verify every approved eviction is remotely recoverable before any removal.
    for review in reviews.values():
        for row in review['images']:
            if row['action']=='eligible-after-revalidation':
                for ref in row['registry_refs']:registry_digest_proof(docker,ref)
    removed=[];start=free_bytes(docker)
    for key,review in reviews.items():
        if review['missing_pairs']:continue
        removed.extend(apply_platform_review(base,role,key,review,lambda:refresh(key),docker,verify=False))
    final={key:refresh(key) for key in groups}
    complete=all(not r['missing_pairs'] and {x['image_id'] for x in r['images']}==set(r['current'])|set(r['rollback']) for r in final.values())
    # Persist explicitly approved shared-consumer pairs for future fast rollouts.
    # Do not persist primary-track overrides, which must follow newer journals.
    shared_overrides={n:v for n,v in overrides.items() if n in PLATFORM_CONSUMERS}
    if shared_overrides:
        path=base/'image-retention-consumers.json'
        registry=safe_json(path) if path.exists() else {'schema':1,'host':host,'consumers':{}}
        require(registry.get('schema')==1 and registry.get('host')==host and isinstance(registry.get('consumers'),dict),'RETENTION_CONSUMER_REGISTRY_SCOPE')
        changed=False
        for name,entry in shared_overrides.items():
            if not any(not r['missing_pairs'] and name in r['track_pairs'] for r in final.values()):continue
            # Current-only review is already constrained to a healthy live consumer.
            if entry['rollback'] is None:
                row=json.loads(output(docker+['container','inspect',name]))[0]
                require(row['Config']['Image']==entry['current'],'RETENTION_FROZEN_BASELINE_DRIFT:'+name)
                value={'repository':repo_of(entry['current']),'mode':'frozen','current':entry['current'],'container_id':row['Id'],'created':row['Created']}
            else:value={'repository':repo_of(entry['current']),'mode':'pair',**entry}
            if registry['consumers'].get(name)!=value:registry['consumers'][name]=value;changed=True
        if changed:
            import tempfile
            fd,tmp=tempfile.mkstemp(prefix='.retention-consumers-',dir=base)
            try:
                with os.fdopen(fd,'w') as stream:json.dump(registry,stream,sort_keys=True);stream.flush();os.fsync(stream.fileno())
                os.replace(tmp,path)
                dfd=os.open(base,os.O_RDONLY)
                try:os.fsync(dfd)
                finally:os.close(dfd)
            finally:
                if os.path.exists(tmp):os.unlink(tmp)
    print('STRICT_PLATFORM_RESULT='+json.dumps({'role':role,'removed':removed,'reclaimed_bytes':free_bytes(docker)-start,'enrolled_families_complete':complete,'all_host_services_enrolled':False,'remaining':{k:{'versions':v['local_family_versions'],'missing_pairs':v['missing_pairs']} for k,v in final.items()}},sort_keys=True),flush=True)
    return 'PASS' if complete else 'DEFERRED'



def fast_pair_selftest():
    from unittest.mock import patch
    import tempfile
    repo='ghcr.io/jhector1/zoeskoul-runner';name='zoebuild-runner-runner-1'
    project='zoebuild-runner';svc='runner'
    def image(i):
        ident='sha256:'+format(i,'064x');rev=format(i,'040x')
        return {'Id':ident,'RepoDigests':[repo+'@'+ident],'RepoTags':['<none>'],
                'Config':{'Labels':{'org.opencontainers.image.revision':rev}}}
    with tempfile.TemporaryDirectory() as td:
        base=Path(td).resolve();parent=base/'direct-rollouts';parent.mkdir(mode=0o700)
        def write(path,value):path.write_text(json.dumps(value));path.chmod(0o600)
        images=[image(i) for i in range(1,17)]
        for i in range(1,16):
            old,new=images[i-1:i+1];oldref=old['RepoDigests'][0];ref=new['RepoDigests'][0]
            rev=new['Config']['Labels']['org.opencontainers.image.revision']
            work=parent/('fast-'+rev[:9]+'-fixture_'+str(i));work.mkdir(mode=0o700)
            overlay=work/(name+'.json');write(overlay,{'services':{svc:{'image':ref,'pull_policy':'never'}}})
            baseline={'container_id':format(i,'064x'),'image':oldref,'image_id':old['Id'],
                      'revision':old['Config']['Labels']['org.opencontainers.image.revision']}
            events=[{'event':e,'service':n} for e,n in [('prepared',None),('replace-intent',name),('image-replaced',name),('images-replaced',None)]]
            journal={'revision':rev,'baseline':{name:baseline},'targets':[[name,project,svc,ref,repo]],'events':events}
            write(work/'journal.json',journal)
            row={'Name':'/'+name,'Id':format(i+1,'064x'),'Image':new['Id'],'State':{'Running':True,'Health':{'Status':'healthy'}},
                 'Config':{'Image':ref,'Labels':{'com.docker.compose.project':project,'com.docker.compose.service':svc,'com.docker.compose.project.config_files':str(overlay)}}}
        with patch(__name__+'.EVIDENCE_UID',os.getuid()),patch(__name__+'.inventory',return_value=(images,{row['Image']})),patch(__name__+'.service_rows',return_value={name:row}),patch(__name__+'.read_routines',return_value=[]),patch(__name__+'.output',side_effect=lambda args:row['Id'] if 'ps' in args else json.dumps([row])):
            r=platform_family_plan(base,'infra','fixture',repo,[name],{},[])
            assert r['track_pairs']=={name:[images[-1]['Id'],images[-2]['Id']]}
            assert r['eligible_count']==14 and all(not x['local_tags'] for x in r['images'])
            kept={images[-1]['Id'],images[-2]['Id']}
            manifest={'HOSTS':{'infra':['fixture','fixture']},'IMAGES':{'runner':repo+'@'+row['Image']}}
            request={'kind':'strict-platform-v1','role':'infra','plan_sha256':None,'pairs':{}}
            def rm(args,**kw):
                assert args[:len(D)]==D and args[len(D):-1]==['image','rm','--no-prune']
                assert args[-1] not in kept
                images[:]=[im for im in images if im['Id']!=args[-1]]
            import contextlib,io
            with patch(__name__+'.registry_digest_proof') as verify,patch(__name__+'.record_retention_event'),patch(__name__+'.free_bytes',return_value=0),patch(__name__+'.subprocess.run',side_effect=rm),contextlib.redirect_stdout(io.StringIO()):
                assert platform_cleanup(base,'infra',manifest,'auto',request,[])=='PASS'
                assert verify.call_count==14 and {im['Id'] for im in images}==kept
            # A subsequent operator image replacement can inherit an old
            # Compose overlay. Exact immutable current identity allows us to
            # ignore the historical overlay, never invent its rollback.
            newer=image(17);images.append(newer)
            stale=dict(row,Image=newer['Id'],Config=dict(row['Config'],Image=newer['RepoDigests'][0]))
            assert completed_fast_pair(base,repo,name,stale,images) is None
            stale_scope=dict(row,Config=dict(row['Config'],Labels=dict(row['Config']['Labels'],**{'com.docker.compose.project':'replacement-project'})))
            assert completed_fast_pair(base,repo,name,stale_scope,images) is None
            bad=dict(stale,Config=dict(stale['Config'],Image=repo+':mutable'))
            try:completed_fast_pair(base,repo,name,bad,images)
            except RuntimeError:pass
            else:raise AssertionError('mutable stale overlay accepted')
            images.pop()
            # Historical completed journals, stale blocked attempts and no-op replays
            # cannot replace the actual live overlay's predecessor.
            journal['events']=events[:-1];write(work/'journal.json',journal)
            try:platform_family_plan(base,'infra','fixture',repo,[name],{},[])
            except RuntimeError as exc:assert str(exc)=='RETENTION_FAST_JOURNAL_INCOMPLETE'
            else:raise AssertionError('incomplete live journal accepted')
    print('IMAGE_RETENTION_FAST_PAIR_SELF_TEST=PASS (15 replacements, exact live overlay, dangling aliases, incomplete journal refusal)',flush=True)


def strict_platform_selftest():
    from unittest.mock import patch,Mock
    import tempfile,contextlib,io
    repo='ghcr.io/jhector1/zoeskoul-runner';a,b,c,d,e,f,g=['sha256:'+str(i)*64 for i in range(1,8)]
    name='zoebuild-runner-runner-1';shared='zoeskoul-learning-runner-1'
    def image(i):return {'Id':i,'RepoDigests':[repo+'@'+i],'RepoTags':[]}
    images=[image(i) for i in (a,b,c,d,e,f,g)]
    images[-1]['RepoTags']=['other.example/other/service:keep']
    def row(n,i,cid):return {'Name':'/'+n,'Image':i,'Id':cid,'State':{'Running':True,'Health':{'Status':'healthy'}},'Config':{'Image':repo+'@'+i}}
    live={name:row(name,a,'1'*64),shared:row(shared,c,'2'*64)}
    manifest={'HOSTS':{'infra':['host','host']},'IMAGES':{'runner':repo+'@'+a}}
    old={'name':name,'old_image_id':b,'candidate_image_id':a,'old_container_id':'3'*64,'rollback_image':repo+'@'+b,'candidate_image':repo+'@'+a}
    doc={'services':[old],'baseline':{name:{'id':'3'*64,'image_id':b}}};rid='a'*64
    journal={'status':'opened','containers':{name:'1'*64},'events':[],'historical_pin':e}
    request={'kind':'strict-platform-v1','role':'infra','plan_sha256':None,'pairs':{shared:{'current':repo+'@'+c,'rollback':repo+'@'+d}}}
    def out(args):
        if 'ps' in args:return '\n'.join(r['Id'] for r in live.values())
        if 'container' in args:return json.dumps(list(live.values()))
        raise AssertionError(args)
    with tempfile.TemporaryDirectory() as td, patch(__name__+'.EVIDENCE_UID',os.getuid()), patch(__name__+'.inventory',side_effect=lambda _: (images,{r['Image'] for r in live.values()})),patch(__name__+'.service_rows',side_effect=lambda _,names:{n:live[n] for n in names}),patch(__name__+'.read_routines',return_value=[(rid,doc,journal)]),patch(__name__+'.output',side_effect=out),patch(__name__+'.pending_pins',side_effect=AssertionError('historical pins must not be consulted')):
        base=Path(td).resolve()
        def review(pairs):return platform_family_plan(base,'infra','host',repo,[name],pairs,[rid])
        blocked=review({});assert blocked['missing_pairs'][0]['service']==shared and blocked['eligible_count']==0
        frozen_request={shared:{'current':repo+'@'+c,'rollback':None}}
        live[shared]['Created']='2026-11-01T18:56:53.555261331Z'
        frozen={'schema':1,'host':'host','consumers':{shared:{'repository':repo,'mode':'frozen','current':repo+'@'+c,'container_id':live[shared]['Id'],'created':live[shared]['Created']}}}
        path=base/'image-retention-consumers.json';path.write_text(json.dumps(frozen));path.chmod(0o600)
        with patch(__name__+'.safe_json',return_value=frozen):
            fr=review(frozen_request);assert fr['track_pairs']=={name:[a,b],shared:[c]}
            assert fr['eligible_count']==3 and fr['pair_sources'][shared]=='operator-reviewed-frozen-current-only'
            with contextlib.redirect_stdout(io.StringIO()):
                assert platform_cleanup(base,'infra',manifest,'plan',dict(request,pairs=frozen_request),[rid])=='PASS'
            alias='zoebuild-local/runner:prod6b-rollback-'+g[7:19]
            images[-1]['RepoTags']=[alias]
            ar=review(frozen_request);assert ar['eligible_count']==4 and next(x for x in ar['images'] if x['image_id']==g)['local_tags']==[alias]
            legacy_digest='zoebuild-local/runner@'+g
            images[-1]['RepoDigests'].append(legacy_digest)
            ar=review(frozen_request);assert ar['eligible_count']==4 and set(next(x for x in ar['images'] if x['image_id']==g)['local_tags'])=={alias,legacy_digest}
            images[-1]['RepoTags']=[alias,'other.example/other/service:keep'];assert review(frozen_request)['eligible_count']==3
            images[-1]['RepoDigests'].remove(legacy_digest)
            images[-1]['RepoTags']=['other.example/other/service:keep']
            frozen['consumers'][shared]['container_id']='changed'
            try:review(frozen_request)
            except RuntimeError as ex:assert str(ex)=='RETENTION_FROZEN_BASELINE_DRIFT:'+shared
            else:raise AssertionError('changed frozen consumer accepted')
        path.unlink()
        r=review(request['pairs']);assert r['track_pairs']=={name:[a,b],shared:[c,d]}
        assert {x['image_id'] for x in r['images'] if x['action']=='eligible-after-revalidation'}=={e,f}
        assert next(x for x in r['images'] if x['image_id']==g)['reasons']==['shared-repository-alias']
        # A customer or other unknown consumer sharing the platform repo is not evictable.
        live['customer-preview']=row('customer-preview',e,'4'*64)
        assert review(request['pairs'])['missing_pairs'][0]['reason']=='UNENROLLED_CONTAINER_REFERENCE'
        del live['customer-preview']
        approved=digest({'runner':r});request['plan_sha256']=approved
        remove=Mock();audit=Mock()
        with patch(__name__+'.registry_digest_proof',side_effect=RuntimeError('REGISTRY_UNAVAILABLE')),patch(__name__+'.subprocess.run',remove),patch(__name__+'.record_retention_event',audit),contextlib.redirect_stdout(io.StringIO()):
            try:platform_cleanup(base,'infra',manifest,'apply',request,[rid])
            except RuntimeError as ex:assert str(ex)=='REGISTRY_UNAVAILABLE'
            else:raise AssertionError('registry failure authorized removal')
            remove.assert_not_called();audit.assert_not_called()
        request['plan_sha256']='0'*64
        with patch(__name__+'.subprocess.run',remove),contextlib.redirect_stdout(io.StringIO()):
            try:platform_cleanup(base,'infra',manifest,'apply',request,[rid])
            except RuntimeError as ex:assert str(ex)=='RETENTION_PLATFORM_PLAN_DRIFT'
            else:raise AssertionError('stale plan authorized removal')
            remove.assert_not_called()
        request['plan_sha256']=approved
        def rm(args,**kwargs):
            assert args[:len(D)]==D and args[len(D):-1]==['image','rm','--no-prune']
            images[:]=[im for im in images if im['Id']!=args[-1]]
        with patch(__name__+'.registry_digest_proof') as verify,patch(__name__+'.subprocess.run',side_effect=rm),patch(__name__+'.record_retention_event',audit),patch(__name__+'.free_bytes',return_value=0),contextlib.redirect_stdout(io.StringIO()):
            assert platform_cleanup(base,'infra',manifest,'apply',request,[rid])=='DEFERRED' # unrelated alias still present
            assert {im['Id'] for im in images}=={a,b,c,d,g};assert verify.call_count==2
            images[:]=[im for im in images if im['Id']!=g]
            request['plan_sha256']=digest({'runner':review(request['pairs'])})
            assert platform_cleanup(base,'infra',manifest,'apply',request,[rid])=='PASS'
        # Remote ref proof cannot accept mutable tags or a different digest.
        with patch(__name__+'.subprocess.check_output',return_value='Digest: '+e+'\n'):
            registry_digest_proof(D,repo+'@'+e)
            try:registry_digest_proof(D,repo+'@'+f)
            except RuntimeError as ex:assert str(ex)=='RETENTION_REGISTRY_DIGEST'
            else:raise AssertionError('incorrect remote digest accepted')
    print('IMAGE_RETENTION_STRICT_PLATFORM_SELF_TEST=PASS (two per track, shared consumer, historical eviction, registry proof, approval drift, customer exclusion; mocked Docker)',flush=True)

ADMISSION_ACTIVE = 'release-admission-active.json'


def pending_release_admission(base, *, recovery_read=False):
    """Durable reservation survives lock release, reboot and a failed pull.

    The existing installed-host admission call is also the compatibility
    fence for older packaged controllers that use deploy.lock(). Only the
    recovery owner and read-only diagnostics bypass that mutation fence.
    """
    if not recovery_read:require_no_recovery_fences(base)
    path=base/ADMISSION_ACTIVE
    if not path.exists() and not path.is_symlink():return None
    doc=safe_json(path)
    require(isinstance(doc,dict) and set(doc)=={'schema','intent','id','families','checksum'}
            and doc['schema']==1 and isinstance(doc['intent'],dict)
            and isinstance(doc['families'],dict) and doc['id']==digest(doc['intent'])
            and doc['checksum']==digest({k:v for k,v in doc.items() if k!='checksum'}),
            'RETENTION_ADMISSION_RECEIPT_INVALID')
    return doc


def acquire_deployment_lock(base=BASE):
    """Shared exclusive root-owned deployment lock; no second housekeeping lock."""
    safe_dir(base)
    fd=os.open(base/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'RETENTION_LOCK_IDENTITY')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return fd
    except BaseException:
        os.close(fd)
        raise


def cleanup(role, manifest, mode, extra):
    require(os.geteuid()==0 and socket.gethostname()==manifest['HOSTS'][role][1],'RETENTION_HOST_IDENTITY')
    require(mode in ('apply','plan','proof','auto'),'RETENTION_MODE')
    require(role=='web' or mode!='proof','RETENTION_PROOF_ROLE')
    nonce=extra.get('receipt_nonce')
    require(nonce is None or isinstance(nonce,str) and re.fullmatch('[a-f0-9]{32}',nonce),'RETENTION_RECEIPT_NONCE')
    web_accepted=extra.get('web_accepted',[])
    require(isinstance(web_accepted,list) and all(isinstance(i,str) and HEX.fullmatch(i) for i in web_accepted),'RETENTION_WEB_ACCEPTED_SCOPE')
    try:fd=acquire_deployment_lock(BASE)
    except BlockingIOError:
        if nonce is None:raise
        print('RETENTION_HOST_BUSY=YES',flush=True)
        raise SystemExit(75)
    try:
        require(pending_release_admission(BASE,recovery_read=mode in ('plan','proof')) is None,'RETENTION_ADMISSION_RECOVERY_REQUIRED')
        accepted=web_accepted
        def receipt(status):
            if nonce is not None:
                print('RETENTION_RECEIPT_'+nonce+'='+json.dumps({'role':role,'mode':mode,'accepted':accepted,'status':status},sort_keys=True),flush=True)
        runs=read_routines(BASE,role,manifest['HOSTS'][role][1])
        reconciled=sorted(rid for rid,_,j in runs if j and j['status'] not in TERMINAL)
        request=extra.get('release',{})
        if isinstance(request,dict) and request.get('kind')=='strict-platform-v1':
            if role=='web':accepted=sorted(rid for rid,_,j in runs if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed')
            if mode=='proof':
                require(role=='web' and request=={'kind':'strict-platform-v1','role':'web','plan_sha256':None,'pairs':{}},'RETENTION_PLATFORM_PROOF_SCOPE')
                receipt('PASS');return
            require(mode in ('plan','apply','auto'),'RETENTION_PLATFORM_MODE')
            status=platform_cleanup(BASE,role,manifest,mode,request,accepted)
            receipt(status);return
        require(mode!='auto','RETENTION_PLATFORM_MODE')
        if reconciled:
            print('RETENTION_RECONCILED_HISTORY='+json.dumps(reconciled),flush=True)
            # Direct/manual rollout acceptance and rollback evidence is not yet
            # understood by the image planner. Do not enable deletion merely
            # because the historical routine was superseded.
            require(mode=='plan','RETENTION_DIRECT_ROLLOUT_IMAGE_PROOF_REQUIRED')
            print('RETENTION_DIRECT_ROLLOUT_IMAGE_PROOF_REQUIRED=YES NO_IMAGE_REMOVAL=YES',flush=True)
            images,_=inventory(D)
            print('RETENTION_DIRECT_EVIDENCE='+json.dumps(direct_evidence_report(BASE,role,images),sort_keys=True),flush=True)
        if role=='web':
            accepted=sorted(rid for rid,_,j in runs if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed')
            print('RETENTION_WEB_ACCEPTED_RUNS='+json.dumps(accepted),flush=True)
        if mode=='proof':
            receipt('PASS');return
        groups=[('app', ['zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-private-authority-1']),('signer',['zoebuild-web-zoebuild-ingress-signer-1']),('shared-web',['zoeskoul-web'])] if role=='web' else [('runner',['zoebuild-runner-runner-1'])]
        start=free_bytes(D);removed=[];skipped=[];refused=[];overflow=[]
        print('DOCKER_STORAGE_SUMMARY_BEFORE\n'+output(D+['system','df']),flush=True)
        if role=='infra':groups.append(('hosted-runtime',[]))
        for key,names in groups:
            docker=D
            if key=='hosted-runtime':
                p,docker=rootless_publisher(manifest)
                repo=HOSTED_REPO
                def refresh():return hosted_executable_plan(BASE,manifest['HOSTS'][role][1],Path(p.pw_dir),p.pw_uid,docker,extra,web_accepted)
            else:
                repo='ghcr.io/jhector1/zoeskoul-web' if key=='shared-web' else repo_of(manifest['IMAGES'][key])
                def refresh():return executable_plan(BASE,role,manifest['HOSTS'][role][1],repo,names,{'manifest':manifest['IMAGES'],'extra':extra},web_accepted)
            try:
                if reconciled and mode=='plan' and key in ('app','runner'):
                    review=reviewed_direct_preview(BASE,role,manifest['HOSTS'][role][1],repo,names,{'manifest':manifest['IMAGES'],'extra':extra},docker)
                else:review=refresh()
            except RuntimeError as e:
                # During a reconciled-history preview, expose all controlled
                # validation blockers without treating any of them as success.
                known=str(e) in ('RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR','RETENTION_MIXED_ACTIVE_IMAGES','RETENTION_SHARED_CONSUMER_REVIEW_REQUIRED')
                if not known and not (mode=='plan' and reconciled):raise
                reason=str(e) if re.fullmatch(r'[A-Z0-9_a-z:-]{1,160}',str(e)) else type(e).__name__
                skipped.append(key);print('RETENTION_FAMILY_SKIPPED='+key+':'+reason,flush=True);continue
            if reconciled:
                review['execution_blocked']='RETENTION_DIRECT_ROLLOUT_IMAGE_PROOF_REQUIRED'
            print('RETENTION_PLAN='+json.dumps({'component':key,**review},sort_keys=True),flush=True)
            if mode=='plan':
                if sum(x['action']=='keep' for x in review['images'])>POLICY['maximumSteadyStateVersions']:
                    overflow.append(key)
                continue
            def audit(event,image_id):
                record_retention_event(BASE,role,key,review,event,image_id)
                if event=='remove-refused':refused.append(image_id)
            def remove(i):subprocess.run(docker+['image','rm','--no-prune',i],check=True,stdin=subprocess.DEVNULL,timeout=120)
            removed.extend(execute_plan(review,refresh,remove,audit))
            final=refresh()
            if final['local_family_versions']>POLICY['maximumSteadyStateVersions']:
                overflow.append(key)
                print('RETENTION_PROTECTED_OVERFLOW='+json.dumps({'component':key,'versions':final['local_family_versions'],'images':final['images']},sort_keys=True),flush=True)
        cache_status='not-requested'
        if role=='web' and mode=='apply' and accepted:
            try:
                prune_web_build_cache(role,mode,accepted)
                cache_status='completed'
            except (OSError,subprocess.SubprocessError):
                cache_status='deferred'
            print('RETENTION_BUILD_CACHE='+cache_status,flush=True)
        elif role=='web' and mode=='plan' and accepted:
            print('RETENTION_BUILD_CACHE=plan:unused-older-than-24h:keep-2GB',flush=True)
        finish=free_bytes(D)
        print('RETENTION_RESULT='+json.dumps({'role':role,'mode':mode,'removed':removed,'refused':refused,'skipped_families':skipped,'protected_overflow':overflow,'reconciled_history':reconciled,'build_cache':cache_status,'free_before':start,'free_after':finish,'reclaimed_bytes':finish-start},sort_keys=True),flush=True)
        print('DOCKER_STORAGE_SUMMARY_AFTER\n'+output(D+['system','df']),flush=True)
        status='DEFERRED' if reconciled or skipped or refused or overflow or cache_status=='deferred' else 'PASS'
        print('IMAGE_RETENTION_COMPLETE='+status,flush=True)
        receipt(status)
    finally:os.close(fd)


def selftest():
    repo = 'ghcr.io/example/service'
    ids = ['sha256:' + format(n, '064x') for n in range(1, 8)]
    rows = [{'Id': i, 'RepoTags': [repo+':v'+str(n)], 'RepoDigests': []} for n, i in enumerate(ids)]
    rows[4]['RepoTags'].append('ghcr.io/example/other:v1')
    rows[5]['RepoTags'] = ['ghcr.io/example/service-other:v1']
    rows[6]['RepoTags'] = ['<none>:<none>']
    r = plan(repo, rows, [ids[2]], [ids[0]], [ids[1]], (), accepted=True)
    require(r['eligible_count'] == 1 and [x['image_id'] for x in r['images'] if x['action'] != 'keep'] == [ids[3]], 'RETENTION_TEST_ELIGIBLE')
    r = plan(repo, rows, [ids[2]], [ids[0]], [ids[1]], [ids[3]], accepted=True)
    require(r['eligible_count'] == 0, 'RETENTION_TEST_PENDING')
    r = plan(repo, rows, [], [ids[0],ids[1]], [], [ids[2]], accepted=False)
    require(r['eligible_count'] == 0, 'RETENTION_TEST_PRE_ACCEPTANCE')
    for args in [([ids[0]], [], []), ([ids[0]], [ids[5]], []), ([ids[0]], [ids[1]], ['sha256:'+'f'*64])]:
        try: plan(repo, rows, [], *args, accepted=True)
        except RuntimeError: pass
        else: raise RuntimeError('RETENTION_TEST_EXPECTED_REJECTION')
    print('IMAGE_RETENTION_SELF_TEST=PASS (6 cases; no Docker access)', flush=True)


def execution_selftest():
    from unittest.mock import Mock, patch
    import tempfile
    repo='ghcr.io/example/service'
    ids=['sha256:'+format(i,'064x') for i in range(1,9)]
    rows=[{'Id':i,'RepoDigests':[repo+'@'+i],'RepoTags':[], 'Size':1024} for i in ids]
    rows[5]['RepoTags']=['ghcr.io/example/other:v1']
    rows[6]['RepoDigests']=['ghcr.io/example/unrelated@'+ids[6]]
    name='service';rid='a'*64
    svc={'name':name,'old_image_id':ids[1],'old_container_id':'b'*64,'rollback_image':repo+'@'+ids[1],
         'candidate_image':repo+'@'+ids[0],'candidate_image_id':ids[0]}
    doc={'services':[svc],'baseline':{name:{'id':svc['old_container_id'],'image_id':ids[1]}},'retained':{}}
    j={'status':'passed','events':[{'event':'technical-health-passed'}],'containers':{name:'c'*64}}
    live={name:{'Id':'c'*64,'Image':ids[0]}}
    def pair(journal=j,role='web',proof=()):return accepted_pair([(rid,doc,journal)],live,role,rows,repo,proof)
    def reject(fn,code):
        try:fn()
        except RuntimeError as e:require(str(e).startswith(code),'RETENTION_WRONG_REFUSAL:'+str(e))
        else:raise RuntimeError('RETENTION_EXPECTED_REFUSAL:'+code)
    assert pair()==({ids[0]},{ids[1]},[rid])
    assert owned_candidates([(rid,doc,j)],{name},rows,repo)=={ids[0],ids[1]}
    assert owned_candidates([(rid,doc,None)],{name},rows,repo)==set()
    reject(lambda:pair(dict(j,status='blocked')),'RETENTION_NO_UNAMBIGUOUS')
    reject(lambda:pair(dict(j,events=[])),'RETENTION_NO_UNAMBIGUOUS')
    reject(lambda:pair(dict(j,containers={name:'d'*64})),'RETENTION_NO_UNAMBIGUOUS')
    reject(lambda:pair(dict(j,status='opened'),'infra'),'RETENTION_NO_UNAMBIGUOUS')
    assert pair(dict(j,status='opened'),'infra',[rid])==pair()
    with patch(__name__+'.resolve',side_effect=RuntimeError('RETENTION_IMMUTABLE_IMAGE_NOT_LOCAL')):
        reject(pair,'RETENTION_IMMUTABLE_IMAGE_NOT_LOCAL')
    def review(protected=(),containers=(ids[2],)):
        return dict(plan(repo,rows,containers,[ids[0]],[ids[1]],protected,accepted=True),current=[ids[0]],rollback=[ids[1]],accepted_runs=[rid])
    original=review([ids[3],ids[7]]);removed=Mock();audit=Mock()
    assert execute_plan(original,lambda:original,removed,audit)==[ids[4]]
    removed.assert_called_once_with(ids[4]);assert [c.args[0] for c in audit.call_args_list]==['remove-intent','removed']
    removed.reset_mock();audit.reset_mock()
    reject(lambda:execute_plan(original,lambda:review([ids[3],ids[7],ids[4]]),removed,audit),'RETENTION_IMAGE_PROTECTION_DRIFT');removed.assert_not_called();audit.assert_not_called()
    reject(lambda:execute_plan(original,lambda:dict(original,rollback=[ids[2]]),removed,audit),'RETENTION_ACCEPTED_PAIR_DRIFT');removed.assert_not_called()
    removed.side_effect=subprocess.CalledProcessError(1,['docker','image','rm']);assert execute_plan(original,lambda:original,removed,audit)==[]
    assert [c.args[0] for c in audit.call_args_list]==['remove-intent','remove-refused']
    # Simulate the actual content-addressed routine and staged receipt formats.
    with tempfile.TemporaryDirectory() as temp, patch(__name__+'.EVIDENCE_UID',os.getuid()):
        base=Path(temp).resolve();(base/'runs').mkdir(mode=0o700);(base/'update-prepared').mkdir(mode=0o700);(base/'update-staging').mkdir(mode=0o700)
        def put(path,value):path.write_text(json.dumps(value));path.chmod(0o600)
        m={'HOSTS':{'web':['example','host']}};cfg={'release':'d'*40};tool='e'*64
        d=dict(doc,kind='routine-update-preparation',role='web',host='host',release=cfg,baseline_manifest_sha256=digest(m),activation_authorized=False)
        pin=digest(d);pins={'web':pin,'infra':'f'*64};put(base/'update-prepared'/(pin+'.json'),d)
        run=digest({'kind':'routine-update-v1','manifest_sha256':digest(m),'release':cfg,'prepared':pins,'tool_sha256':tool})
        scope={'schema':1,'run_id':run,'manifest_sha256':digest(m),'web_plan':pin,'infra_plan':pins['infra']}
        folder=base/'runs'/run;folder.mkdir(mode=0o700)
        binding={'schema':1,'scope':scope,'manifest':m,'release':cfg,'prepared':pins,'tool_sha256':tool,'role':'web','mutation_authorized':False}
        put(folder/'routine.json',binding);journal=dict(j,schema=1,scope=scope,role='web');put(folder/'routine-journal.json',journal)
        routines=read_routines(base,'web','host');assert accepted_pair(routines,live,'web',rows,repo)[2]==[run]
        pending=dict(svc,old_container_id=live[name]['Id'],old_image_id=ids[0],candidate_image_id=ids[3],candidate_image=repo+'@'+ids[3])
        stage=dict(d,services=[pending]);put(base/'update-staging'/(digest(stage)+'.json'),stage)
        assert ids[3] in pending_pins(base,'web','host',rows,live,routines,{})
        # A matching-baseline staged receipt must not re-pin a candidate image
        # the accepted pair has proved superseded, while its live baseline and
        # rollback images remain protected.
        assert ids[3] not in pending_pins(base,'web','host',rows,live,routines,{},accepted_runs=['e'*64],retired_owned={ids[3]})
        assert ids[0] in pending_pins(base,'web','host',rows,live,routines,{},accepted_runs=['e'*64],retired_owned={ids[3]})
        assert ids[1] in pending_pins(base,'web','host',rows,live,routines,{},accepted_runs=['e'*64],retired_owned={ids[3]})
        assert ids[1] in pending_pins(base,'web','host',rows,live,routines,{'manifest':repo+'@'+ids[1]})
        # A superseded multi-service stage cannot become active again merely
        # because one of its original services still exists.
        second='worker';live2={**live,second:{'Id':'e'*64,'Image':ids[0]}}
        stale=dict(stage,services=[pending,{**pending,'name':second,'old_container_id':'f'*64,'candidate_image_id':ids[4],'candidate_image':repo+'@'+ids[4]}])
        put(base/'update-staging'/(digest(stale)+'.json'),stale)
        provenance={}
        pins=pending_pins(base,'web','host',rows,live2,routines,{},provenance=provenance)
        assert ids[3] in pins and ids[4] not in pins and any(x.startswith('update-staging/') for x in provenance[ids[3]])
        (base/'update-staging'/(digest(stale)+'.json')).unlink()
        past=dict(svc,candidate_image_id=ids[4],old_image_id=ids[5])
        past_j={'status':'passed','events':[{'event':'renewal-proof','details':{'prior':ids[4],'independent':ids[7]}}],'containers':{name:'f'*64}}
        assert ids[4] not in pending_pins(base,'web','host',rows,live,[(rid,dict(doc,services=[past]),past_j)],{},accepted_runs=['e'*64])
        assert ids[7] in pending_pins(base,'web','host',rows,live,[(rid,dict(doc,services=[past]),past_j)],{},accepted_runs=['e'*64])
        assert ids[4] in pending_pins(base,'web','host',rows,live,[(rid,dict(doc,services=[past]),past_j)],{},accepted_runs=[rid])
        # A historical renewal may cite an image owned by another terminal
        # routine. It is retired only when an accepted pair exists and the
        # caller has independently proved ownership and excluded live pins.
        old=[(rid,dict(doc,services=[past]),past_j)]
        assert ids[7] not in pending_pins(base,'web','host',rows,live,old,{},accepted_runs=['e'*64],retired_owned={ids[7]})
        assert ids[7] in pending_pins(base,'web','host',rows,live,old,{},accepted_runs=[rid],retired_owned={ids[7]})
        assert ids[7] in pending_pins(base,'web','host',rows,live,old,{},retired_owned={ids[7]})
        assert ids[7] in pending_pins(base,'web','host',rows,live,old,{'explicit':ids[7]},accepted_runs=['e'*64],retired_owned={ids[7]})
        legacy=base/'runs'/('7'*64);legacy.mkdir(mode=0o700)
        put(legacy/'release.json',{'image':ids[4]})
        provenance={}
        assert ids[4] in pending_pins(base,'web','host',rows,live,routines,{},provenance=provenance,accepted_runs=[rid])
        assert provenance[ids[4]]=={'legacy/'+legacy.name+'/release.json'}
        release={'SHA':'a'*40,'HOSTS':{'web':['example','host']},'IMAGES':{'app':repo+'@'+ids[4]}}
        state={'run_id':legacy.name,'role':'web','release':release['SHA'],'status':'prepared','current':'activation-not-authorized','phases':{'stage-images':{'status':'passed'}}}
        put(legacy/'release.json',release);put(legacy/'state.json',state)
        old_plan={'prepared_run':legacy.name,'release':release['SHA'],'role':'web','activation_authorized':False,
                  'prepared_state_sha256':hashlib.sha256((legacy/'state.json').read_bytes()).hexdigest(),
                  'services':[past]}
        old_pin=digest(old_plan);put(legacy/('activation-plan-'+old_pin+'.json'),old_plan)
        old_scope={'run_id':legacy.name,'manifest_sha256':hashlib.sha256((legacy/'release.json').read_bytes()).hexdigest(),'web_plan':old_pin}
        code='8'*64;prefix='technical-cutover-attempt-'+code
        put(legacy/(prefix+'.approval.json'),{'scope':old_scope,'code_sha256':code,'maintenance_authorized':True})
        old_j={'schema':1,'scope':old_scope,'code_sha256':code,'role':'web','status':'technical-activation-passed','finished':'fixture','events':[{'event':'technical-health-passed'}]}
        put(legacy/(prefix+'.web.json'),old_j)
        assert ids[4] not in pending_pins(base,'web','host',rows,live,routines,{},accepted_runs=[rid])
        put(legacy/(prefix+'.web.json'),dict(old_j,status='blocked'))
        assert ids[4] in pending_pins(base,'web','host',rows,live,routines,{},accepted_runs=[rid])
        blocked=dict(journal,status='blocked')
        put(folder/'routine-journal.json',blocked);reject(lambda:read_routines(base,'web','host'),'RETENTION_UNRESOLVED_ROUTINE')
        before=(folder/'routine-journal.json').read_bytes()
        with patch(__name__+'._retained_policy',create=True) as validator:
            validator.reconciled.return_value=None
            reject(lambda:read_routines(base,'web','host'),'RETENTION_UNRESOLVED_ROUTINE')
            validator.reconciled.return_value=({'activation_authorized':False,'canonical_activation_claimed':False},{},{},b'')
            reconciled=read_routines(base,'web','host')
            validator.reconciled.assert_called_with(base,folder,blocked)
            assert reconciled[0][2]==blocked and (folder/'routine-journal.json').read_bytes()==before
            reject(lambda:accepted_pair(reconciled,live,'web',rows,repo),'RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR')
            assert {ids[0],ids[1]} <= pending_pins(base,'web','host',rows,live,reconciled,{})
            validator.reconciled.side_effect=RuntimeError('RECONCILIATION_JOURNAL_DRIFT')
            reject(lambda:read_routines(base,'web','host'),'RECONCILIATION_JOURNAL_DRIFT')
        direct=base/'direct-rollouts';direct.mkdir(mode=0o700)
        work=direct/'fixture';work.mkdir(mode=0o700)
        put(work/'journal.json',{'role':'web','phase':'passed','old_image':repo+'@'+ids[1], 'secret':'must-not-export'})
        put(work/'unrelated.json',{'image':ids[2]})
        report=direct_evidence_report(base,'web',rows)
        assert report==[{'file':'fixture/journal.json','status':'passed','local_image_ids':[ids[1]],'reference_count':1}]
        assert 'must-not-export' not in json.dumps(report)
        assert direct_evidence_report(base,'infra',rows)==[]
        put(folder/'routine-journal.json',journal);(base/'update-prepared'/(pin+'.json')).chmod(0o644)
        reject(lambda:read_routines(base,'web','host'),'RETENTION_UNSAFE_EVIDENCE')
    print('IMAGE_RETENTION_EXECUTION_SELF_TEST=PASS (accepted journal identity, matching container, cross-host proof, pending candidate, protected refs, drift and non-force refusal; no Docker access)',flush=True)



def direct_preview_selftest():
    import tempfile
    from unittest.mock import patch
    repo='ghcr.io/example/service';old='sha256:'+'1'*64;new='sha256:'+'2'*64;other='sha256:'+'3'*64
    images=[{'Id':i,'RepoDigests':[repo+'@'+i],'RepoTags':[]} for i in (old,new,other)]
    with tempfile.TemporaryDirectory() as td, patch(__name__+'.EVIDENCE_UID',os.getuid()):
        base=Path(td).resolve();parent=base/'direct-rollouts';parent.mkdir(mode=0o700);work=parent/'fixture';work.mkdir(mode=0o700)
        def put(path,value):path.write_text(json.dumps(value));path.chmod(0o600)
        b={'svc':{'image':old,'candidate':new,'container':'a'*64}}
        put(work/'baseline.json',b)
        pin=hashlib.sha256((work/'baseline.json').read_bytes()).hexdigest()
        for suffix,i in (('.json',new),('-rollback.json',old)):
            put(work/('svc'+suffix),{'services':{'svc':{'image':repo+'@'+i,'pull_policy':'never'}}})
        put(work/'journal.json',{'old_image':other})
        name='p-svc-1';live={name:{'Image':new,'Id':'b'*64,'Config':{'Image':repo+'@'+new,'Labels':{'com.docker.compose.project':'p','com.docker.compose.service':'svc','com.docker.compose.project.config_files':str(work/'svc.json')}}}}
        with patch(__name__+'.DIRECT_REVIEWED',{'web':('fixture',pin,'p',repo,('svc',))}), patch(__name__+'.inventory',return_value=(images,{new})), patch(__name__+'.service_rows',return_value=live), patch(__name__+'.read_routines',return_value=[]), patch(__name__+'.pending_pins',return_value=set()), patch(__name__+'.output',return_value=''):
            backup=parent/'platform-before-v154-39hc8hzw.dump'
            backup.write_bytes(b'opaque database backup');backup.chmod(0o600)
            r=reviewed_direct_preview(base,'web','host',repo,[name],{})
            assert backup.read_bytes()==b'opaque database backup'
            def reject_entry(path,expected):
                try:reviewed_direct_preview(base,'web','host',repo,[name],{})
                except RuntimeError as e:assert str(e).startswith(expected),str(e)
                else:raise AssertionError('unsafe entry accepted: '+path.name)
            backup.chmod(0o666)
            reject_entry(backup,'RETENTION_UNSAFE_BACKUP')
            backup.chmod(0o600)
            alias=parent/'platform-before-v154-alias.dump';os.link(backup,alias)
            reject_entry(backup,'RETENTION_UNSAFE_BACKUP');alias.unlink()
            alias.symlink_to(backup)
            reject_entry(alias,'RETENTION_UNSAFE_DIRECTORY');alias.unlink()
            unexpected=parent/'unexpected.json';put(unexpected,{'image':other})
            reject_entry(unexpected,'RETENTION_UNSAFE_DIRECTORY');unexpected.unlink()
            nested=work/'unsafe';nested.mkdir();nested.chmod(0o777)
            reject_entry(nested,'RETENTION_UNSAFE_DIRECTORY');nested.rmdir()
            assert r['current']==[new] and r['rollback']==[old] and not r['accepted_activation'] and r['eligible_count']==0
            assert next(x for x in r['images'] if x['image_id']==other)['action']=='keep'
            (work/'journal.json').unlink()
            r=reviewed_direct_preview(base,'web','host',repo,[name],{})
            assert next(x for x in r['images'] if x['image_id']==other)['action']=='unproven-obsolete-review-required'
            put(work/'baseline.json',dict(b,extra={}))
            try:reviewed_direct_preview(base,'web','host',repo,[name],{})
            except RuntimeError as e:assert str(e)=='RETENTION_DIRECT_BASELINE_DRIFT'
            else:raise AssertionError('drift accepted')
    print('IMAGE_RETENTION_DIRECT_PREVIEW_SELF_TEST=PASS (no Docker access)',flush=True)


def shared_consumer_selftest():
    # Exact failing production timestamp, plus ordering within one microsecond.
    assert docker_timestamp('2026-11-01T18:56:53.555261331Z') < docker_timestamp('2026-11-01T18:56:53.555261332Z')
    assert docker_timestamp('2026-11-01T18:56:53.555261331+00:00') == docker_timestamp('2026-11-01T13:56:53.555261331-05:00')
    assert docker_timestamp('2026-11-01T18:56:53Z') == docker_timestamp('2026-11-01T18:56:53.000000000Z')
    for invalid in ('2026-11-01T18:56:53','2026-11-01T18:56:53.1234567890Z','bad'):
        try:docker_timestamp(invalid)
        except RuntimeError:pass
        else:raise AssertionError('RETENTION_INVALID_TIMESTAMP_ACCEPTED')

    repo='ghcr.io/example/runner'
    ids=['sha256:'+format(i,'064x') for i in range(1,7)]
    before='2026-01-01T00:00:00Z';after='2026-01-03T00:00:00Z'
    rows=[{'Id':i,'RepoDigests':[repo+'@'+i],'RepoTags':[],
           'Created':before if n<2 else after} for n,i in enumerate(ids)]
    # Reproduce the production Docker response: digest-only refs in RepoTags.
    for image in rows:
        image['RepoTags']=[repo+'@'+image['Id']]
    rows[3]['RepoTags'].append(repo+':prod')
    name='learning';current=repo+'@'+ids[0]
    row={'Id':'container','Image':ids[0],'Created':'2026-01-02T00:00:00Z',
         'Config':{'Image':current},'State':{'Running':True,'Health':{'Status':'healthy'}}}
    entry={'repository':repo,'current':current,'mode':'frozen','container_id':'container','created':row['Created']}
    def check(e=entry,r=row):
        return shared_consumer_pins({'schema':1,'host':'infra','consumers':{name:e}},
            'infra',repo,rows,{name:r},{ids[1],ids[2],ids[3],ids[4]})
    assert check()[0]=={ids[0],ids[1],ids[3],ids[5]}
    rows[2]['RepoTags'].append('ghcr.io/example/other@'+ids[2])
    assert ids[2] in check()[0]
    rows[2]['RepoTags'].pop()
    # Registry manifest digest need not equal local Docker image ID.
    alternate=repo+'@sha256:'+'a'*64
    rows[2]['RepoDigests'].append(alternate);rows[2]['RepoTags'].append(alternate)
    assert ids[2] not in check()[0]
    rows[2]['RepoTags'].pop();rows[2]['RepoDigests'].pop()
    rows[2]['RepoTags'].append('<none>:<none>')
    assert ids[2] not in check()[0]
    rows[2]['RepoTags'].pop()

    exact={'repository':repo,'mode':'pair','current':current,'rollback':repo+'@'+ids[1]}
    assert check(exact)[0]=={ids[0],ids[1]}
    for e,r in [(dict(entry,container_id='changed'),row),(dict(entry,current=repo+'@'+ids[1]),row),
                (dict(exact,rollback=current),row),({},row),
                (entry,dict(row,State={'Running':False})),(dict(exact,rollback=repo+':prod'),row)]:
        try:check(e,r)
        except RuntimeError:pass
        else:raise AssertionError('RETENTION_SHARED_NEGATIVE_ACCEPTED')
    print('IMAGE_RETENTION_SHARED_CONSUMER_SELF_TEST=PASS',flush=True)


def hosted_retention_selftest():
    from unittest.mock import patch
    import tempfile
    current,previous,older=['sha256:'+c*64 for c in '123']
    refs=[HOSTED_REPO+'@sha256:'+c*64 for c in 'abc']
    images=[{'Id':i,'RepoDigests':[r],'RepoTags':[]} for i,r in zip((current,previous,older),refs)]
    policy={'image':refs[0],'revision':'a'*40}
    plan_value={'newConfig':policy,'oldConfig':{'image':refs[1],'revision':'b'*40},'newImageId':current,'oldImageId':previous}
    proof={'plan':plan_value,'plan_sha256':digest(plan_value),'release':{'release':'a'*40}}
    doc={'release':proof['release']};journal={'status':'opened','static_runtime_selected':{'plan_sha256':proof['plan_sha256']}}
    rid='a'*64
    with tempfile.TemporaryDirectory() as tmp:
        base=Path(tmp).resolve();folder=base/'hosted-runtime-staged';folder.mkdir(mode=0o700)
        path=folder/(digest(proof)+'.json');path.write_text(json.dumps(proof));path.chmod(0o600)
        with patch(__name__+'.EVIDENCE_UID',os.getuid()):
            assert hosted_pair(base,[(rid,doc,journal)],policy,images,[rid])==({current},{previous},[rid])
            try:hosted_pair(base,[(rid,doc,journal)],policy,images,[])
            except RuntimeError as exc:assert str(exc)=='RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR'
            else:raise AssertionError('unaccepted hosted rollback pair')
        parent=base/'.zoeskoul'/'production-publish-v1'/'projects'
        for folder in (base/'.zoeskoul',parent.parent,parent,parent/'project1',parent/'project1'/('d'*64)):
            folder.mkdir(mode=0o700)
        release=parent/'project1'/('d'*64);f=release/'receipt.json'
        f.write_text(json.dumps({'projectId':'project1','objectSha256':'d'*64,'image':refs[2],'imageId':older}));f.chmod(0o600)
        assert hosted_receipt_pins(base,os.getuid(),images)=={older}
        assert plan(HOSTED_REPO,images,set(),{current},{previous},{older},accepted=True)['eligible_count']==0
        assert plan(HOSTED_REPO,images,set(),{current},{previous},accepted=True)['eligible_count']==1
    print('HOSTED_IMAGE_RETENTION_SELF_TEST=PASS (accepted pair and retained receipt pins; no Docker access)',flush=True)


def retention_receipt_selftest():
    import contextlib
    import io
    from types import SimpleNamespace
    from unittest.mock import patch
    nonce='a'*32;rid='b'*64
    manifest={'HOSTS':{'web':['127.0.0.1','fixture']}}
    extra={'receipt_nonce':nonce}
    output=io.StringIO()
    with contextlib.ExitStack() as stack:
        for name,value in [('os.geteuid',0),('socket.gethostname','fixture'),('safe_dir',None),('os.open',42),('os.fstat',SimpleNamespace(st_mode=stat.S_IFREG|0o600,st_uid=0)),('os.close',None),('read_routines',[(rid,{}, {'status':'passed','events':[{'event':'technical-health-passed'}]})])]:
            stack.enter_context(patch(__name__+'.'+name,return_value=value))
        lock=stack.enter_context(patch(__name__+'.fcntl.flock'))
        stack.enter_context(contextlib.redirect_stdout(output))
        cleanup('web',manifest,'proof',extra)
        lines=output.getvalue().splitlines()
        prefix='RETENTION_RECEIPT_'+nonce+'='
        assert len([line for line in lines if line.startswith(prefix)])==1
        assert json.loads(lines[-1][len(prefix):])=={'role':'web','mode':'proof','accepted':[rid],'status':'PASS'}
        output.seek(0);output.truncate(0)
        lock.side_effect=BlockingIOError
        try:cleanup('web',manifest,'proof',extra)
        except SystemExit as exc:assert exc.code==75
        else:raise AssertionError('busy lock was accepted')
        assert prefix not in output.getvalue()
        lock.side_effect=None
        output.seek(0);output.truncate(0)
        with patch(__name__+'.read_routines',return_value=[(rid,{}, {'status':'blocked','events':[]})]),patch(__name__+'.inventory') as inv,patch(__name__+'.subprocess.run') as mutate,patch(__name__+'.free_bytes') as free:
            for mode in ('apply','proof'):
                try:cleanup('web',manifest,mode,extra)
                except RuntimeError as exc:assert str(exc)=='RETENTION_DIRECT_ROLLOUT_IMAGE_PROOF_REQUIRED'
                else:raise AssertionError('historical supersession accepted as deletion authority')
            assert not inv.called and not mutate.called and not free.called
            assert prefix not in output.getvalue()
    print('IMAGE_RETENTION_RECEIPT_SELF_TEST=PASS (fresh proof and bounded lock recovery; no Docker access)',flush=True)


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        selftest()
        execution_selftest()
        direct_preview_selftest()
        strict_platform_selftest()
        fast_pair_selftest()
        shared_consumer_selftest()
        hosted_retention_selftest()
        retention_receipt_selftest()
        from unittest.mock import patch
        with patch('subprocess.run') as run, patch(__name__+'.output',return_value='  --keep-storage string'):
            prune_web_build_cache('web','plan',['accepted'])
            prune_web_build_cache('web','apply',[])
            prune_web_build_cache('infra','apply',['accepted'])
            assert not run.called
            prune_web_build_cache('web','apply',['accepted'])
            args=run.call_args.args[0]
            assert args==D+['builder','prune','--all','--force','--filter','until=24h','--keep-storage','2GB']
        print('IMAGE_RETENTION_BUILD_CACHE_SELF_TEST=PASS (no Docker access)',flush=True)
    elif len(sys.argv)==5:
        cleanup(sys.argv[1],json.loads(sys.argv[2]),sys.argv[3],json.loads(sys.argv[4]))
    else:
        preview(sys.argv[1], json.loads(sys.argv[2]))
