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
          'pruneVolumes': False}
ID = re.compile(r'sha256:[0-9a-f]{64}')
REPO = re.compile(r'[a-z0-9.-]+(?:[:][0-9]+)?(?:/[a-z0-9._-]+)+')
D = ['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock']


def require(ok, code):
    if not ok:
        raise RuntimeError(code)


def repo_of(ref):
    if '@' in ref:
        return ref.split('@', 1)[0]
    return ref.rsplit(':', 1)[0] if ':' in ref.rsplit('/', 1)[-1] else ref


def plan(repo, images, container_ids, current, rollback, protected=(), *, accepted=False):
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
        refs = [r for r in refs if r not in ('<none>:<none>', '<none>@<none>')]
        repos = {repo_of(r) for r in refs}
        if repo in repos:
            family[i] = repos
    require((current | rollback) <= set(family), 'RETENTION_PIN_OUTSIDE_FAMILY')
    if accepted:
        require(len(current) == 1 and len(rollback) == 1, 'RETENTION_ACCEPTED_PAIR_REQUIRED')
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
    containers = output(docker + ['ps', '-aq', '--no-trunc']).splitlines()
    refs = set()
    for offset in range(0, len(containers), 100):
        rows = json.loads(output(docker + ['container', 'inspect'] + containers[offset:offset+100]))
        refs.update(row['Image'] for row in rows)
    return images, refs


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
            require(j['status'] in TERMINAL, 'RETENTION_UNRESOLVED_ROUTINE:'+folder.name)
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


def pending_pins(base, role, host, images, live, routines, extra):
    protected=reference_ids(extra,images)
    # Staged/prepared receipts are reusable only against their original live
    # container identity. A superseded baseline cannot authorize a new update.
    for dirname in ('update-staging','update-prepared'):
        folder=base/dirname
        if not folder.exists():continue
        safe_dir(folder)
        for path in sorted(folder.glob('*.json')):
            doc=safe_json(path)
            require(HEX.fullmatch(path.stem) and digest(doc)==path.stem and doc['role']==role
                    and doc['host']==host and doc['activation_authorized'] is False,'RETENTION_RECEIPT_SCOPE')
            relevant=[x for x in plans(doc) if x['name'] in live]
            if any(x['old_container_id']==live[x['name']]['Id'] and x['old_image_id']==live[x['name']]['Image'] for x in relevant):
                protected.update(reference_ids(doc,images))
    for _,doc,j in routines:
        if j is not None:
            protected.update(reference_ids([j.get('renewal_handoff',{}),*[e.get('details',{}) for e in j['events'] if e.get('event','').startswith('renewal-')]],images))
        if j is None and any(x['name'] in live and x['old_container_id']==live[x['name']]['Id'] for x in plans(doc)):
            protected.update(reference_ids(doc,images))
    # Legacy initial/cutover/application-update packages can still be used for
    # recovery. Conservatively preserve their image refs, not their entire layer store.
    for folder in sorted((base/'runs').iterdir()):
        if not HEX.fullmatch(folder.name) or (folder/'routine.json').exists():continue
        for path in sorted(folder.glob('*.json')):
            if path.name=='release.json' or path.name.startswith(('activation-plan','technical-cutover','application-update','state','pre-migration')):
                protected.update(reference_ids(safe_json(path),images))
    return protected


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
                extra_aliases=any(ref not in ('<none>:<none>',repo+'@'+image['Id'])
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
            if row['name'] in names and row['candidate_image_id'] in local and repo_of(row['candidate_image'])==repo:
                require(resolve(images,row['candidate_image'])==row['candidate_image_id'],
                        'RETENTION_CANDIDATE_IDENTITY')
                result.add(row['candidate_image_id'])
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
    protected=pending_pins(base,role,host,images,live,routines,extra) | shared_pins
    result=plan(repo,images,refs,current,rollback,protected,accepted=True)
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
        require(all(fresh[k]==review[k] for k in ('repository','current','rollback','accepted_runs')) and fresh.get('shared_consumers')==review.get('shared_consumers'),'RETENTION_ACCEPTED_PAIR_DRIFT')
        match=[x for x in fresh['images'] if x['image_id']==image_id]
        require(len(match)==1 and match[0]['action']=='eligible-after-revalidation','RETENTION_IMAGE_PROTECTION_DRIFT')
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


def cleanup(role, manifest, mode, extra):
    require(os.geteuid()==0 and socket.gethostname()==manifest['HOSTS'][role][1],'RETENTION_HOST_IDENTITY')
    require(mode in ('apply','plan','proof'),'RETENTION_MODE')
    require(role=='web' or mode!='proof','RETENTION_PROOF_ROLE')
    web_accepted=extra.get('web_accepted',[])
    require(isinstance(web_accepted,list) and all(isinstance(i,str) and HEX.fullmatch(i) for i in web_accepted),'RETENTION_WEB_ACCEPTED_SCOPE')
    safe_dir(BASE)
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd);require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'RETENTION_LOCK_IDENTITY')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if role=='web':
            runs=read_routines(BASE,role,manifest['HOSTS'][role][1])
            accepted=sorted(rid for rid,_,j in runs if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed')
            print('RETENTION_WEB_ACCEPTED_RUNS='+json.dumps(accepted),flush=True)
        if mode=='proof':return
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
            try:review=refresh()
            except RuntimeError as e:
                if str(e) not in ('RETENTION_NO_UNAMBIGUOUS_ACCEPTED_PAIR','RETENTION_MIXED_ACTIVE_IMAGES','RETENTION_SHARED_CONSUMER_REVIEW_REQUIRED'):
                    raise
                skipped.append(key);print('RETENTION_FAMILY_SKIPPED='+key+':'+str(e),flush=True);continue
            print('RETENTION_PLAN='+json.dumps({'component':key,**review},sort_keys=True),flush=True)
            if mode=='plan':continue
            def audit(event,image_id):
                record={'time':datetime.datetime.now(datetime.timezone.utc).isoformat(),'role':role,'component':key,'event':event,'image_id':image_id,'accepted_runs':review['accepted_runs']}
                path=BASE/'image-retention-audit.jsonl'
                af=os.open(path,os.O_WRONLY|os.O_APPEND|os.O_CREAT|os.O_NOFOLLOW,0o600)
                try:
                    s=os.fstat(af);require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'RETENTION_AUDIT_IDENTITY')
                    os.write(af,(json.dumps(record,sort_keys=True)+'\n').encode());os.fsync(af)
                finally:os.close(af)
                if event=='remove-refused':refused.append(image_id)
                print('RETENTION_EVENT='+json.dumps(record,sort_keys=True),flush=True)
            def remove(i):subprocess.run(docker+['image','rm','--no-prune',i],check=True,stdin=subprocess.DEVNULL,timeout=120)
            removed.extend(execute_plan(review,refresh,remove,audit))
            final=refresh()
            if final['local_family_versions']>POLICY['maximumSteadyStateVersions']:
                overflow.append(key)
                print('RETENTION_PROTECTED_OVERFLOW='+json.dumps({'component':key,'versions':final['local_family_versions'],'images':final['images']},sort_keys=True),flush=True)
        finish=free_bytes(D)
        print('RETENTION_RESULT='+json.dumps({'role':role,'mode':mode,'removed':removed,'refused':refused,'skipped_families':skipped,'protected_overflow':overflow,'free_before':start,'free_after':finish,'reclaimed_bytes':finish-start},sort_keys=True),flush=True)
        print('DOCKER_STORAGE_SUMMARY_AFTER\n'+output(D+['system','df']),flush=True)
        print('IMAGE_RETENTION_COMPLETE='+('DEFERRED' if skipped or refused or overflow else 'PASS'),flush=True)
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
        assert ids[1] in pending_pins(base,'web','host',rows,live,routines,{'manifest':repo+'@'+ids[1]})
        put(folder/'routine-journal.json',dict(journal,status='blocked'));reject(lambda:read_routines(base,'web','host'),'RETENTION_UNRESOLVED_ROUTINE')
        put(folder/'routine-journal.json',journal);(base/'update-prepared'/(pin+'.json')).chmod(0o644)
        reject(lambda:read_routines(base,'web','host'),'RETENTION_UNSAFE_EVIDENCE')
    print('IMAGE_RETENTION_EXECUTION_SELF_TEST=PASS (accepted journal identity, matching container, cross-host proof, pending candidate, protected refs, drift and non-force refusal; no Docker access)',flush=True)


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


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        selftest()
        execution_selftest()
        shared_consumer_selftest()
        hosted_retention_selftest()
    elif len(sys.argv)==5:
        cleanup(sys.argv[1],json.loads(sys.argv[2]),sys.argv[3],json.loads(sys.argv[4]))
    else:
        preview(sys.argv[1], json.loads(sys.argv[2]))
