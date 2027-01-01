#!/usr/bin/env python3
"""Host-local scheduling/admission audit for the canonical image retention engine.

No second image-removal implementation. Only explicit first-party release
families are eligible. Unknown, rootless, customer and third-party images are
reported, never inferred to be platform releases. All mutations use the
existing deployment lock and image_retention.apply_platform_review().
"""
import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import zipfile
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
CONFIG = Path('/etc/zoe-housekeeper/config.json')
INSTALLED = Path('/usr/local/lib/zoe-housekeeper')
PREFIX = 'ghcr.io/jhector1/'
MAIL = PREFIX + 'zoeskoul-zoemail'
ZOEAI = PREFIX + 'zoeskoul-zoeai'
STORAGE = PREFIX + 'zoeskoul-zoestorage'
ZOEAI_NAMES = (r'zoeai-(?:zoeai|interactive|generation|media|research)-[1-9][0-9]*',)
# Explicit release ownership, not a wildcard over the entire GHCR account.
# Names not matching this roster are never automatically adopted.
FAMILIES = {
    'web': {
        'zoeskoul-zoehosting': (r'zoehosting-zoehosting(?:-worker)?-1',),
        'zoeskoul-zoestorage': (r'zoestorage-zoestorage-1',),
        'zoeskoul-zoebuild': (r'zoebuild-web-zoebuild(?:-generation-worker|-private-authority|-hosted-renewal)?-1',),
        'zoeskoul-web': (r'zoeskoul-web', r'zoeskoul-social-challenge-scheduler'),
        'zoeskoul-accounts': (r'zoeskoul-accounts',),
        'zoeskoul-zoeai': ZOEAI_NAMES,
        'zoeskoul-payment': (r'zoeskoul-payment', r'zoeskoul-payment-payment-upstash-relay-1', r'zoeskoul-stripe-relay'),
        'zoeskoul-zoemail': (r'zoemail-[a-f0-9]{32}-zoemail(?:-(?:sync|archive|inventory|projection|dns|transactional|marketing))?-1',
                            r'zoemail-public-shell', r'zoemail-release'),
        'zoeskoul-zoebuild-ingress-signer': (r'zoebuild-web-zoebuild-ingress-signer-1',),
        'zilecommerce-admin': (r'zilecommerce-contabo-administrator-1',),
        'zilecommerce-commerce-api': (r'zilecommerce-contabo-commerce-api-1',),
        'zilecommerce-hamoc-store': (r'zilecommerce-contabo-hamoc-1',),
        'zilecommerce-ziledigital': (r'zilecommerce-contabo-ziledigital-1',),
        'zilecommerce-jeanyvesart': (r'zilecommerce-contabo-jeanyvesart-1',),
        'zilecommerce-migrate': (r'zilecommerce-contabo-migrate-1',),
    },
    'infra': {
        'zoeskoul-zoeai': ZOEAI_NAMES,
        'zoeskoul-runner': (r'zoebuild-runner-runner-1', r'zoeskoul-learning-runner-1'),
        'zoeskoul-zoebuild-thumbnail-renderer': (),
    },
}
# Image-only release artifacts require explicit digest-pair adoption. A renderer
# may be used by an executor without an extant container: do not enroll it as
# an image-only artifact until its independent runtime pin contract is integrated.
ARTIFACTS = {'web': {'zilecommerce-migrate', 'zilecommerce-ziledigital', 'zilecommerce-jeanyvesart'}, 'infra': set()}
COMPLETED_JOBS = {'zoemail-release', 'zilecommerce-contabo-migrate-1'}
AUTO_COORDINATED = {
    'web': {PREFIX+r for r in FAMILIES['web'] if r.startswith('zoeskoul-') and PREFIX+r not in (ZOEAI,STORAGE)},
    'infra': {PREFIX+'zoeskoul-runner'},
}

# Receipt-backed retention is not generic activation authority. Storage's
# multi-product writer must be separately integrated with slot admission.
RETENTION_COORDINATED = {role: set(repos) for role,repos in AUTO_COORDINATED.items()}
RETENTION_COORDINATED['web'].update((STORAGE,ZOEAI))
STORAGE_RECEIPT_ONLY = {STORAGE,ZOEAI}

CACHE_PRESSURE_PERCENT = 85
CACHE_MAINTENANCE_INTERVAL_SECONDS = 3600
DISK_WARNING_PERCENT = 75
DEPLOYMENT_DISK_BLOCK_PERCENT = 90


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError('HOUSEKEEPER_MODULE_UNAVAILABLE')
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


engine = load_module('image_retention', HERE / 'image_retention.py')
recovery = load_module('housekeeper_recovery', HERE / 'housekeeper_recovery.py')
retained_path = HERE / 'release_retained_policy.py'
if not retained_path.is_file():
    retained_path = HERE.parent / 'hosts/zoebuild/production/deployment/release_retained_policy.py'
engine._retained_policy = load_module('release_retained_policy', retained_path)
contract = load_module('platform_contract',retained_path.with_name('platform_contract.py'))
need = engine.require
STAGE_KEYS = engine.STAGE_KEYS
STAGE_DIRECTORY = engine.STAGE_DIRECTORY
stage_targets_current = engine.stage_targets_current


def emit(name, value):
    print(name + '=' + json.dumps(value, sort_keys=True, separators=(',', ':')), flush=True)


def manifest_path():
    return (HERE / 'release-v1.json' if HERE == INSTALLED else
            HERE.parent / 'hosts/zoebuild/production/deployment/release-v1.json')


def managed_repos(role):
    return {PREFIX + r for r in FAMILIES[role]}


def belongs(role, repo, name):
    return any(re.fullmatch(p, name) for p in FAMILIES[role].get(repo.removeprefix(PREFIX), ())) and repo.startswith(PREFIX)


def image_repos(row):
    return {engine.repo_of(ref) for ref in (row.get('RepoTags') or []) + (row.get('RepoDigests') or [])
            if ref not in engine.DANGLING_REFS}


def registry_refs(row, repo):
    return sorted(ref for ref in row.get('RepoDigests') or []
                  if re.fullmatch(re.escape(repo) + r'@sha256:[a-f0-9]{64}', ref))


def pair_valid(value, repo):
    return (isinstance(value, dict) and set(value) == {'current', 'rollback'}
            and isinstance(value['current'], str)
            and re.fullmatch(re.escape(repo) + r'@sha256:[a-f0-9]{64}', value['current'])
            and (value['rollback'] is None or isinstance(value['rollback'], str)
                 and re.fullmatch(re.escape(repo) + r'@sha256:[a-f0-9]{64}', value['rollback']))
            and value['rollback'] != value['current'])


def validate_config(config, manifest):
    need(isinstance(config, dict) and set(config) == {'schema','role','host','mode','enabled','pairs','artifacts','cache'}, 'HOUSEKEEPER_CONFIG_SCHEMA')
    role = config['role']
    need(config['schema'] == 1 and role in FAMILIES and config['host'] == manifest['HOSTS'][role][1], 'HOUSEKEEPER_HOST_SCOPE')
    need(config['mode'] in ('audit','enforce') and type(config['cache']) is bool, 'HOUSEKEEPER_CONFIG_MODE')
    need(isinstance(config['enabled'], list) and all(isinstance(r,str) for r in config['enabled'])
         and len(set(config['enabled'])) == len(config['enabled']) and set(config['enabled']) <= RETENTION_COORDINATED[role], 'HOUSEKEEPER_ENABLED_SCOPE')
    need(isinstance(config['pairs'], dict) and isinstance(config['artifacts'], dict), 'HOUSEKEEPER_PAIR_SCOPE')
    for name, pair in config['pairs'].items():
        repos = [r for r in managed_repos(role) if belongs(role, r, name)]
        need(len(repos) == 1 and pair_valid(pair, repos[0]), 'HOUSEKEEPER_PAIR_SCOPE:' + name)
    for repo, pair in config['artifacts'].items():
        need(repo in {PREFIX + r for r in ARTIFACTS[role]} and pair_valid(pair, repo), 'HOUSEKEEPER_ARTIFACT_SCOPE:' + repo)
    return role


def new_config(role, manifest):
    return {'schema':1,'role':role,'host':manifest['HOSTS'][role][1], 'mode':'audit',
            'enabled':[],'pairs':{},'artifacts':{},'cache':False}


def atomic_config(path, value):
    engine.safe_dir(path.parent)
    if path.exists(): engine.safe_json(path)
    fd, name = tempfile.mkstemp(prefix='.housekeeper-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, sort_keys=True, indent=2)
            stream.write('\n'); stream.flush(); os.fsync(stream.fileno())
        os.replace(name, path)
        parent = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
        try: os.fsync(parent)
        finally: os.close(parent)
    finally:
        if os.path.exists(name): os.unlink(name)


def snapshot(docker=engine.D):
    images, refs = engine.inventory(docker)
    rows = engine.container_rows(docker)
    need({r['Image'] for r in rows} == refs, 'HOUSEKEEPER_INVENTORY_DRIFT')
    byid = {r['Id']:r for r in images}
    need(len(byid)==len(images) and all(engine.ID.fullmatch(i) for i in byid)
         and refs <= set(byid), 'HOUSEKEEPER_INVENTORY_INVALID')
    names = {r['Name'].lstrip('/'):r for r in rows}
    need(len(names)==len(rows), 'HOUSEKEEPER_CONTAINER_IDENTITY')
    return images, names


def mail_history_pair(base, name, row, images):
    """Reuse the Mail controller's completed retained receipt, including first release.

    A first release has no predecessor. The separate recovery candidate checked
    by Mail provisioning is not evidence that it ever served this tenant.
    """
    match = re.fullmatch(r'zoemail-([a-f0-9]{32})-(zoemail(?:-[a-z]+)?)-1', name)
    if not match: return None
    folder = base / 'mail' / match[1]
    state, retained = folder/'state.json', folder/'retained.json'
    if not state.exists() or not retained.exists(): return None
    engine.safe_dir(folder)
    s, r = engine.safe_json(state), engine.safe_json(retained)
    if (s.get('status') != 'complete' or s.get('route') != match[1]
            or s.get('action') not in ('first','activate','rollback','suspend')
            or not isinstance(s.get('services'),list) or match[2] not in s['services']
            or not isinstance(s.get('phases'),dict) or not s['phases']
            or not all(isinstance(v,dict) and v.get('status')=='passed' for v in s['phases'].values())): return None
    required = {'workspace','verify-workspace','public-ingress'} if s['action']=='first' else {'backup','preflight','drain','web'}
    if not required<=set(s['phases']) or (s['action']=='first' and s.get('enabled') is not True): return None
    need(set(r)=={'current','previous'}, 'HOUSEKEEPER_MAIL_HISTORY_SCOPE')
    pair = {'rollback':None}
    for key, history_key in (('current','current'),('rollback','previous')):
        item = r[history_key]
        if key=='rollback' and item is None:
            if s['action']=='rollback': return None
            continue
        need(isinstance(item,dict) and set(item)=={'source','digest'} and re.fullmatch('[a-f0-9]{40}',item['source'])
             and engine.HEX.fullmatch(item['digest']), 'HOUSEKEEPER_MAIL_HISTORY_SCOPE')
        ref = MAIL+'@sha256:'+item['digest']
        im = next((im for im in images if ref in (im.get('RepoDigests') or [])), None)
        # An off-host rollback that is not local does not authorize arbitrary eviction.
        if im is None: return None
        need((im.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision') == item['source'], 'HOUSEKEEPER_MAIL_REVISION_DRIFT')
        pair[key]=ref
    if (engine.resolve(images,pair['current']) != row['Image'] or row['Config']['Image'] != pair['current']
            or s.get('image') != pair['current']): return None
    need(pair_valid(pair, MAIL), 'HOUSEKEEPER_MAIL_PAIR')
    revision=r['previous']['source'] if s['action']=='rollback' else r['current']['source']
    need(s.get('revision')==revision,'HOUSEKEEPER_MAIL_RECEIPT_REVISION')
    return pair


def canonical_coordinated_closure(folder):
    """Read-only reuse of the existing corrective controller's closure proof.

    It checks the original journal and independent closure evidence byte-for-
    byte, under our already-held deployment lock. Never call its CLI/main.
    """
    deployment = HERE/'deployment' if HERE == INSTALLED else HERE.parent/'hosts/zoebuild/production/deployment'
    if HERE == INSTALLED: engine.safe_dir(deployment)
    sys.path.insert(0,str(deployment))
    try:
        import corrective_release
        corrective_release.prior(folder)
        newer=corrective_release.Journal(folder,tuple(corrective_release.CHECKS),'corrective-v20e22c.json')
        if newer.doc is not None:
            return newer.status()['state']=='complete'
        return True
    except (RuntimeError,OSError,KeyError,ValueError,subprocess.SubprocessError):
        return False
    finally:sys.path.remove(str(deployment))


def storage_state(base,role,host):
    path=base/'storage-transition.json'
    if role!='web' or not (path.exists() or path.is_symlink()):
        return None
    engine.safe_dir(base)
    state=engine.safe_json(path)
    seal=state.pop('seal',None)
    need(state.get('schema')==2 and state['host']==host and engine.digest(state)==seal
         and state['phase'] in ('remote','local','reserved','stopping','drained','applying'),
         'HOUSEKEEPER_STORAGE_JOURNAL')
    need((state['pending'] is None)==(state['phase'] in ('remote','local')),
         'HOUSEKEEPER_STORAGE_PENDING')
    if state['pending'] is None:
        mode=state['phase']
        need(state['current']['mode']==mode,'HOUSEKEEPER_STORAGE_MODE')
        config=state['current']['config']
        groups=list(config[mode])
        if mode=='remote':
            groups.append(config['gateway'])
        expected={g['spec']['name']+'-'+n+'-1':(g['ref'],g['revision']) for g in groups for n in g['names']}
        need(expected and expected=={n:(t['current'],t['revision']) for n,t in state['tracks'].items()}
             and set(expected)<=set(state['instances']),'HOUSEKEEPER_STORAGE_BINDINGS')
    return dict(state,seal=seal)


def platform_head(base,role):
    if role!='web':return None
    folder=base/('platform-'+contract.RELEASE)
    path=folder/'journal.json'
    if not os.path.lexists(path):return None
    engine.safe_dir(folder)
    doc=engine.safe_json(path)
    seal=doc.pop('checksum')
    phases=list(contract.PHASES)
    done=doc['done']
    need(engine.digest(doc)==seal and doc['schema']==1 and doc['phases']==phases and
         doc['plan_hash']==engine.digest(doc['plan']) and
         [r['phase'] for r in done]==phases[:len(done)] and
         all(engine.digest(r['evidence'])==r['proof'] for r in done) and
         (doc['pending'] is None or (len(done)<len(phases) and doc['pending']['phase']==phases[len(done)])),
         'HOUSEKEEPER_PLATFORM_JOURNAL')
    return doc


def platform_pairs(base,role,repo,images,rows):
    doc=platform_head(base,role)
    if not doc or len(doc['done'])!=len(contract.PHASES):return {}
    completed={r['phase']:r['evidence'] for r in doc['done']}
    plan=doc['plan']
    pairs={}
    for name,p in plan['peers']['services'].items():
        if engine.repo_of(p['candidate'])!=repo:continue
        r=rows.get(name)
        proof=completed['peers'][name]
        # A later independent deployment owns its own live container.
        if not r or r['Id']!=proof['id']:continue
        labels=r['Config']['Labels']
        old=p['baseline']
        need(r['Config']['Image']==p['candidate'] and r['Image']==proof['image']
             and labels.get('com.docker.compose.config-hash')==p['candidate_hash']
             and labels.get('com.docker.compose.project.config_files','').split(',')[-1]==p['overlay']
             and engine.resolve(images,p['candidate'])==proof['image']
             and engine.resolve(images,old['image'])==old['image_id'],
             'HOUSEKEEPER_PLATFORM_PEER_DRIFT')
        pairs[name]=dict(current=p['candidate'],rollback=old['image'])
    return pairs


def storage_pairs(base,role,host,repo,images,rows):
    state=storage_state(base,role,host)
    if not state or state['pending'] is not None:
        return {}
    proofs={}
    tracks=dict(state['tracks'])
    for name,track in state.get('companionTracks',{}).items():
        peer=state['current']['config']['companions'].get(name)
        need(peer and name not in tracks and peer['ref']==track['current']
             and peer['revision']==track['revision'],'HOUSEKEEPER_COMPANION_TRACK')
        tracks[name]=track
    for name,track in tracks.items():
        if engine.repo_of(track['current'])!=repo:
            continue
        row=rows.get(name)
        # After explicit local reversal ordinary product controllers can
        # supersede their own lanes. Never override a later local release.
        if state['phase']=='local' and (not row or row['Id']!=state['instances'][name]):
            continue
        pair={k:track[k] for k in ('current','rollback')}
        need(belongs(role,repo,name) and pair_valid(pair,repo) and row and
             row['Id']==state['instances'][name] and row['Config']['Image']==pair['current'],
             'HOUSEKEEPER_STORAGE_LIVE_DRIFT')
        for key,revision in [('current','revision'),('rollback','rollbackRevision')]:
            if pair[key] is None:
                continue
            identity=engine.resolve(images,pair[key])
            image=next(i for i in images if i['Id']==identity)
            need((key!='current' or identity==row['Image']) and re.fullmatch('[0-9a-f]{40}',track[revision])
                 and image['Config']['Labels']['org.opencontainers.image.revision']==track[revision],
                 'HOUSEKEEPER_STORAGE_REVISION')
        proofs[name]=pair
    return proofs


def operation_protection(base, role, host, images, rows, routines, *, retry_unverified=False, docker=engine.D):
    """Identify actual outstanding operations; don't pin completed journal history.

    A genuinely unresolved operation is a visible blocker, not a retention
    exemption. The existing deployment controller must reconcile it. Never
    rewrite a release or recovery journal here.
    """
    pins = set(); reasons = []
    def pin(value, reason):
        found = engine.reference_ids(value, images)
        if found:
            pins.update(found); reasons.append({'reason':reason,'images':sorted(found)})
    # The pull can complete before a native stage/preparation journal exists.
    # Preserve the exact staged image through that crash window, including
    # retries after the process and deployment flock have exited.
    # Validate the component roster even when a family has no local images.
    # The shared engine independently includes stage pins in every review;
    # it releases them only on an exact current/predecessor pair handoff.
    stage_reservations(base,role,host)
    storage=storage_state(base,role,host)
    head=platform_head(base,role)
    if head and len(head['done'])<len(contract.PHASES):
        # The obsolete rollback is deliberately absent from these live pins.
        # The approved review still records its original digest and aliases.
        pin([f['projection']['track_slots'] for f in head['plan']['slots'].values()],
            'PLATFORM_RESERVED_TRACKS')
    if storage and storage['pending'] is not None:
        held=engine.reference_ids([storage['tracks'],storage['pending']],images)
        pins.update(held)
        reasons.append(dict(reason='STORAGE_TRANSITION_PENDING',images=sorted(held)))
    completed = {engine.digest(doc) for _,doc,j in routines if j is not None}
    for rid,doc,j in routines:
        if j is not None and j['status'] not in engine.TERMINAL:
            pin([doc,j],'routine/'+rid+'/recovery-history')
    # Read and validate only staging/preparation records bound to an actual
    # live baseline, not every historical journal or arbitrary JSON on disk.
    for dirname in ('update-staging','update-prepared'):
        folder = base/dirname
        if not folder.exists(): continue
        engine.safe_dir(folder)
        for path in sorted(folder.glob('*.json')):
            doc = engine.safe_json(path)
            need(engine.HEX.fullmatch(path.stem) and engine.digest(doc)==path.stem
                 and doc['role']==role and doc['host']==host and doc['activation_authorized'] is False,
                 'HOUSEKEEPER_PREPARED_SCOPE')
            if path.stem in completed: continue
            relevant=[p for p in engine.plans(doc) if p['name'] in rows]
            if relevant and all(p['old_container_id']==rows[p['name']]['Id'] and p['old_image_id']==rows[p['name']]['Image'] for p in relevant):
                pin(doc,dirname+'/'+path.stem)
    # An incomplete direct replacement may hold a candidate even after SSH
    # exits. Once its exact original/target containers are superseded, the
    # journal is history, not a permanent local-image pin.
    folder=base/'direct-rollouts'
    if folder.exists():
        engine.safe_dir(folder)
        for work in sorted(folder.glob('fast-*')):
            if not re.fullmatch(r'fast-[a-f0-9]{9}-[A-Za-z0-9_]+',work.name): continue
            engine.safe_dir(work)
            path=work/'journal.json'
            if not path.exists(): continue
            doc=engine.safe_json(path)
            need(set(doc)=={'revision','baseline','targets','events'} and isinstance(doc['targets'],list)
                 and isinstance(doc['events'],list) and isinstance(doc['baseline'],dict), 'HOUSEKEEPER_DIRECT_JOURNAL_SCOPE')
            if doc['events'] and doc['events'][-1]=={'event':'images-replaced','service':None}: continue
            for target in doc['targets']:
                need(isinstance(target,list) and len(target)==5, 'HOUSEKEEPER_DIRECT_TARGET_SCOPE')
                name,_,_,ref,_=target
                row=rows.get(name)
                if row and (doc['baseline'].get(name,{}).get('container_id')==row['Id'] or row['Config']['Image']==ref):
                    pin([doc['baseline'].get(name),ref], 'direct-rollouts/'+work.name)
    # Coordinated controller's durable journal has its own exact checksum.
    # Do not mistake a completed prefix for a completed migration.
    coordinated = base/'accounts-payment-v20e21'/'journal.json'
    if coordinated.exists():
        engine.safe_dir(coordinated.parent)
        doc=engine.safe_json(coordinated)
        checksum=doc.pop('checksum',None)
        need(checksum==engine.digest(doc) and doc.get('schema')==1 and doc.get('plan_hash')==engine.digest(doc['plan'])
             and isinstance(doc['phases'],list) and isinstance(doc['done'],list)
             and [r['phase'] for r in doc['done']]==doc['phases'][:len(doc['done'])], 'HOUSEKEEPER_COORDINATED_JOURNAL_SCOPE')
        if ((len(doc['done'])!=len(doc['phases']) or doc['pending'] is not None
             or (coordinated.parent/'corrective-v20e22c.json').exists())
                and not canonical_coordinated_closure(coordinated.parent)):
            retired=recovery.retired_ids(base,role,host,images,managed_repos(role),retry_unverified=retry_unverified,docker=docker)
            if retired is None:
                pin(doc['plan'],'accounts-payment-v20e21/forward-recovery')
                # No local match does not certify an operation as closed.
                reasons.append({'reason':'COORDINATED_RECOVERY_REVIEW_REQUIRED','images':[]})
            else:
                # This receipt abandons historical resume for local storage
                # only. Any unproved or non-platform historical pin remains.
                remaining=engine.reference_ids(doc['plan'],images)-retired
                pin(sorted(remaining),'accounts-payment-v20e21/unretired-image-pins')
                reasons.append({'reason':'COORDINATED_HISTORICAL_LOCAL_RESIDENCY_RETIRED',
                                'images':sorted(retired),'canonical_release_complete':False})
    if role=='web' and (base/'mail').exists():
        engine.safe_dir(base/'mail')
        for folder in sorted((base/'mail').iterdir()):
            if not re.fullmatch('[a-f0-9]{32}',folder.name): continue
            engine.safe_dir(folder)
            if not (folder/'state.json').exists(): continue
            state=engine.safe_json(folder/'state.json')
            if state.get('status') != 'complete':
                # Unknown candidate pins during tenant provisioning cannot be
                # reconstructed safely from the rendered Compose secrets.
                pins.update(im['Id'] for im in images if MAIL in image_repos(im))
                reasons.append({'reason':'MAIL_RECOVERY_REVIEW_REQUIRED:'+folder.name,'images':[]})
    return pins, reasons


def family_summary(repo, images, rows):
    family = {r['Id']:r for r in images if repo in image_repos(r)}
    consumers = {n:r for n,r in rows.items() if r['Image'] in family}
    return {'repository':repo,'versions':len(family),'consumers':[
        {'name':n,'container_id':r['Id'],'image_id':r['Image'],'running':bool(r['State']['Running']),
         'health':r['State'].get('Health',{}).get('Status'),'registry_refs':registry_refs(family[r['Image']],repo)}
        for n,r in sorted(consumers.items())],
        'available_images':[{'image_id':i,'registry_refs':registry_refs(im,repo),
            'revision':(im.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision'),
            'created':im.get('Created')} for i,im in sorted(family.items())]}


def review_family(base, role, host, repo, config, images, rows, pins, web_accepted, docker=engine.D, *, routines=None):
    summary=family_summary(repo,images,rows)
    names=[r['name'] for r in summary['consumers'] if belongs(role,repo,r['name'])]
    storage=storage_pairs(base,role,host,repo,images,rows)
    if repo in STORAGE_RECEIPT_ONLY:
        expected=({'zoestorage-zoestorage-1'} if repo==STORAGE else
                  {'zoeai-'+n+'-1' for n in ('zoeai','interactive','generation','media','research')})
        # Only a complete Web storage release receipt qualifies these tracks.
        # An operator-adopted pair or partial worker roster is not enough.
        if role!='web' or set(storage)!=expected or set(names)!=expected:
            reason='ZOEAI_RELEASE_WRITER_NOT_QUALIFIED' if repo==ZOEAI else 'HOUSEKEEPER_STORAGE_RELEASE_NOT_QUALIFIED'
            return dict(summary,missing_pairs=[{'reason':reason}],eligible_count=0,images=[])
    platform=platform_pairs(base,role,repo,images,rows)
    need(not set(platform).intersection(storage),'HOUSEKEEPER_PLATFORM_PAIR_CONFLICT')
    overrides={**storage,**platform};mail_proofs={}
    for name in names:
        configured=config['pairs'].get(name)
        if name in platform:
            if configured and configured['current']==platform[name]['current'] and configured['rollback'] is not None:
                need(configured==platform[name],'HOUSEKEEPER_PLATFORM_PAIR_CONFLICT')
            continue
        if name in storage:
            if configured and configured['current']==storage[name]['current'] and configured['rollback'] is not None:
                need(configured==storage[name],'HOUSEKEEPER_STORAGE_PAIR_CONFLICT')
            continue
        # An obsolete adoption record may not override a new live release.
        if configured and configured['current'] in registry_refs(next(im for im in images if im['Id']==rows[name]['Image']),repo):
            overrides[name]=configured
        if repo==MAIL:
            try:pair=mail_history_pair(base,name,rows[name],images)
            except (RuntimeError,OSError,KeyError,ValueError):
                return dict(summary,missing_pairs=[{'service':name,'reason':'MAIL_RETAINED_EVIDENCE_REVIEW_REQUIRED'}],eligible_count=0,images=[])
            if pair:
                old=overrides.get(name)
                if old and old['rollback'] is not None and old!=pair:
                    return dict(summary,missing_pairs=[{'service':name,'reason':'MAIL_RETAINED_PAIR_CONFLICT'}],eligible_count=0,images=[])
                overrides[name]=pair;mail_proofs[name]=pair
    artifact=config['artifacts'].get(repo)
    if repo==PREFIX+'zoeskoul-zoebuild-thumbnail-renderer':
        return dict(summary, missing_pairs=[{'reason':'INDEPENDENT_RENDERER_RUNTIME_PIN_REQUIRED'}], eligible_count=0, images=[])
    try:
        review=engine.platform_family_plan(base,role,host,repo,(),overrides,web_accepted,docker,
                    enrolled=names,completed_jobs=COMPLETED_JOBS.intersection(names),artifact_pair=artifact,operation_pins=pins,
                    inventory_snapshot=(images,rows),routines_snapshot=routines)
    except (RuntimeError, FileNotFoundError, subprocess.SubprocessError) as exc:
        reason=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch(r'(?:RETENTION|HOUSEKEEPER)_[A-Za-z0-9_:-]+',str(exc)) else type(exc).__name__
        review={'repository':repo,'missing_pairs':[{'reason':reason}], 'eligible_count':0,'images':[]}
    # The retention engine has already checked live identities, references,
    # operator-pair consistency and independent journal evidence. Only mark
    # receipt provenance when that exact pair survived its review.
    for name,pair in platform.items():
        if review.get('track_pairs',{}).get(name)==[engine.resolve(images,pair[k]) for k in ('current','rollback')]:
            review['pair_sources'][name]='completed-platform-release'
    for name,pair in storage.items():
        ids=[engine.resolve(images,pair[k]) for k in ('current','rollback') if pair[k] is not None]
        if review.get('track_pairs',{}).get(name)==ids:
            review['pair_sources'][name]='completed-storage-release'
    for name,pair in mail_proofs.items():
        ids=[engine.resolve(images,pair[k]) for k in ('current','rollback') if pair[k] is not None]
        if review.get('track_pairs',{}).get(name)==ids:
            review['pair_sources'][name]='completed-mail-release:'+name.split('-')[1]
    return dict(summary,**{k:v for k,v in review.items() if k!='available_images'})


def exact_current_ref(image, row, repo):
    refs=registry_refs(image,repo)
    configured=row['Config']['Image']
    if configured in refs:
        return configured
    if (len(refs)==1 and engine.repo_of(configured)==repo
            and configured in (image.get('RepoTags') or [])):
        return refs[0]
    return None


def commerce_migration_proposal(images, rows):
    """Match the active commerce release's exact source tag, not image age.

    This is an operator-reviewed release artifact, not proof a migration job
    succeeded. External commerce deployments are still one-shot cleanup only.
    """
    repo=PREFIX+'zilecommerce-migrate'
    tracks={'zilecommerce-contabo-administrator-1':PREFIX+'zilecommerce-admin',
            'zilecommerce-contabo-commerce-api-1':PREFIX+'zilecommerce-commerce-api',
            'zilecommerce-contabo-hamoc-1':PREFIX+'zilecommerce-hamoc-store'}
    tags=set()
    for name,source_repo in tracks.items():
        row=rows.get(name)
        if not row or not row['State']['Running'] or row['State'].get('Health',{}).get('Status') not in (None,'healthy'):
            return None
        ref=row['Config']['Image']
        m=re.fullmatch(re.escape(source_repo)+r':(sha-[a-f0-9]{40})',ref)
        image=next((im for im in images if im['Id']==row['Image']),None)
        if not m or not image or ref not in (image.get('RepoTags') or []):return None
        tags.add(m[1])
    if len(tags)!=1:return None
    tag=repo+':'+next(iter(tags))
    candidates=[im for im in images if tag in (im.get('RepoTags') or [])]
    if len(candidates)!=1:return None
    refs=registry_refs(candidates[0],repo)
    if len(refs)!=1:return None
    return {'current':refs[0],'rollback':None}


def enrollment_proposal(base,role,host,config,docker=engine.D):
    """One-time explicit adoption where no verified previous release exists.

    The plan names every proposed current-only track. Never select a rollback
    by creation date, tag ordering or a guessed revision. Existing verified
    pairs and completed jobs are not changed.
    """
    images,rows=snapshot(docker)
    routines=engine.read_routines(base,role,host)
    web_accepted=sorted(rid for rid,_,j in routines if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed') if role=='web' else []
    pins,reasons=operation_protection(base,role,host,images,rows,routines,
                                        retry_unverified=config['mode']=='enforce',docker=docker)
    need(not any(r['reason'] in ('COORDINATED_RECOVERY_REVIEW_REQUIRED','STORAGE_TRANSITION_PENDING') for r in reasons),'HOUSEKEEPER_OPERATION_BLOCKED')
    byid={im['Id']:im for im in images}
    proposals={};artifacts={};observed={};unresolved={}
    for repo in sorted(managed_repos(role)):
        if not any(repo in image_repos(im) for im in images):continue
        review=review_family(base,role,host,repo,config,images,rows,pins,web_accepted,docker,routines=routines)
        missing=review['missing_pairs']
        for m in missing:
            name=m.get('service')
            if m['reason']=='LAST_VERIFIED_IMAGE_REQUIRED' and name in rows and belongs(role,repo,name):
                row=rows[name];state=row['State']
                if not state['Running'] or state.get('Restarting') or state.get('OOMKilled') or state.get('Health',{}).get('Status') not in (None,'healthy'):
                    continue
                ref=exact_current_ref(byid[row['Image']],row,repo)
                if ref:
                    proposals[name]={'current':ref,'rollback':None}
                    observed[name]={'container_id':row['Id'],'image_id':row['Image']}
        if role=='web' and repo==PREFIX+'zilecommerce-migrate' and any(m['reason']=='NO_VERIFIED_RELEASE_TRACK' for m in missing):
            pair=commerce_migration_proposal(images,rows)
            if pair:artifacts[repo]=pair
        if missing:unresolved[repo]=missing
    return {'schema':1,'role':role,'host':host,'config_sha256':engine.digest(config),
            'current_only_pairs':proposals,'current_only_artifacts':artifacts,
            'observed_live_identities':observed,'original_missing_pairs':unresolved,
            'no_verified_local_rollback_for_proposed_tracks':True}


def adopt_enrollment(base,role,host,config,review,approved,manifest,docker=engine.D):
    need(engine.digest(review)==approved,'HOUSEKEEPER_ENROLLMENT_PLAN_DRIFT')
    pairs=review['current_only_pairs'];artifacts=review['current_only_artifacts']
    need(bool(pairs or artifacts),'HOUSEKEEPER_NO_NEW_ENROLLMENT')
    for ref in sorted({p['current'] for p in (*pairs.values(),*artifacts.values())}):
        engine.registry_digest_proof(docker,ref)
    need(enrollment_proposal(base,role,host,config,docker)==review,'HOUSEKEEPER_ENROLLMENT_PLAN_DRIFT')
    new=dict(config,pairs=dict(config['pairs'],**pairs),artifacts=dict(config['artifacts'],**artifacts))
    validate_config(new,manifest)
    atomic_config(CONFIG,new)
    return new


def unmanaged_inventory(role, images):
    byrepo={}; dangling=[]
    for im in images:
        repos=image_repos(im)
        if not repos: dangling.append(im['Id'])
        for repo in repos-managed_repos(role): byrepo.setdefault(repo,set()).add(im['Id'])
    return {'repositories':{k:len(v) for k,v in sorted(byrepo.items())},'unattributed_images':sorted(dangling)}


def disk_status(docker=engine.D):
    root=engine.output(docker+['info','--format','{{.DockerRootDir}}'])
    need(root.startswith('/'),'HOUSEKEEPER_DOCKER_ROOT')
    usage=shutil.disk_usage(root)
    used_pct=100*usage.used/max(1,usage.used+usage.free)
    return {'used_percent':round(used_pct,1),'free_bytes':usage.free,
            'warning':used_pct>=DISK_WARNING_PERCENT,'admission_block_recommended':used_pct>=DEPLOYMENT_DISK_BLOCK_PERCENT}


def maintain_cache(base,role,host,used_percent,docker=engine.D, *, explicit=False):
    """Use the existing cache engine, hourly on healthy hosts or immediately under pressure."""
    path=base/'housekeeper-cache-last-success.json'
    pressure=used_percent>=CACHE_PRESSURE_PERCENT
    now=int(time.time())
    if path.exists() or path.is_symlink():
        last=engine.safe_json(path)
        need(set(last)=={'schema','role','host','finished_unix'} and last['schema']==1
             and last['role']==role and last['host']==host and type(last['finished_unix']) is int
             and last['finished_unix']>=0,'HOUSEKEEPER_CACHE_RECEIPT_SCOPE')
        if not explicit and not pressure and 0<=now-last['finished_unix']<CACHE_MAINTENANCE_INTERVAL_SECONDS:
            emit('HOUSEKEEPER_CACHE_STATUS','INTERVAL_NOT_DUE');return False
    engine.prune_host_build_cache(docker=docker,pressure=pressure)
    atomic_config(path,{'schema':1,'role':role,'host':host,'finished_unix':int(time.time())})
    emit('HOUSEKEEPER_CACHE_STATUS','PRESSURE_COMPLETE' if pressure else 'MAINTENANCE_COMPLETE')
    return True


def collect(base,role,host,config,docker=engine.D, *, reservation=None):
    images,rows=snapshot(docker)
    repos=sorted(r for r in managed_repos(role) if any(r in image_repos(im) for im in images))
    try:
        active=engine.pending_release_admission(base,recovery_read=True)
        need(active is None or active==reservation,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
        routines=engine.read_routines(base,role,host)
        web_accepted=sorted(rid for rid,_,j in routines if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed') if role=='web' else []
        pins,reasons=operation_protection(base,role,host,images,rows,routines,
                                        retry_unverified=config['mode']=='enforce',docker=docker)
        reviews={repo:review_family(base,role,host,repo,config,images,rows,pins,web_accepted,docker,routines=routines) for repo in repos}
        stage_docs=stage_reservations(base,role,host)
        for key,doc in stage_docs.items():
            pairs=reviews.get(engine.repo_of(doc['reference']),{}).get('track_pairs',{})
            pending=engine.stage_reservation_pins(base,role,host,images,rows,receipts={key:doc},pairs=pairs)
            if key in pending:reasons.append({'reason':'STAGE_RESERVATION_PENDING:'+key,'images':sorted(pending[key])})
        # A coordinated recovery still in progress is not authority to evict
        # images from its shared infrastructure; avoid automating through it.
        blocked=any(r['reason'] in ('COORDINATED_RECOVERY_REVIEW_REQUIRED','STORAGE_TRANSITION_PENDING') for r in reasons)
    except (RuntimeError, OSError, KeyError, ValueError, subprocess.SubprocessError) as exc:
        reason=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch(r'(?:RETENTION|HOUSEKEEPER)_[A-Za-z0-9_:-]+',str(exc)) else type(exc).__name__
        reasons=[{'reason':reason,'images':[]}];blocked=True
        reviews={repo:dict(family_summary(repo,images,rows),missing_pairs=[{'reason':'DEPLOYMENT_EVIDENCE_REVIEW_REQUIRED'}],eligible_count=0,images=[]) for repo in repos}
    return {'schema':1,'role':role,'host':host,'families':reviews,'operation_protection':reasons,
            'execution_blocked':blocked,'unmanaged':unmanaged_inventory(role,images)}



def admission_plan(base,role,host,config,targets,docker=engine.D):
    """Existing reviewed service tracks only; no registry writes or deletion."""
    need(isinstance(targets,dict) and bool(targets),'HOUSEKEEPER_ADMISSION_TARGETS')
    grouped={}
    for name,ref in targets.items():
        need(isinstance(name,str) and isinstance(ref,str) and '@' in ref,'HOUSEKEEPER_ADMISSION_TARGETS')
        repo=engine.repo_of(ref)
        need(repo in AUTO_COORDINATED[role] and belongs(role,repo,name),'HOUSEKEEPER_ADMISSION_SCOPE')
        need(re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref),'HOUSEKEEPER_ADMISSION_IMMUTABLE_REF')
        grouped.setdefault(repo,{})[name]=ref
    # Audit mode here disables the recovery registry retry/persistence path;
    # do not mutate retirement receipts as a side effect of an admission plan.
    report=collect(base,role,host,dict(config,mode='audit'),docker)
    families={}
    for repo,candidates in sorted(grouped.items()):
        need(repo in report['families'],'HOUSEKEEPER_ADMISSION_FAMILY_MISSING')
        families[repo]=engine.release_slot_review(report['families'][repo],candidates)
    return {'schema':1,'role':role,'host':host,'families':families,
            'baseline_track_pairs':{repo:report['families'][repo].get('track_pairs',{}) for repo in families},
            'execution_blocked':report['execution_blocked'],
            'ready_without_eviction':not report['execution_blocked'] and all(r['ready_without_eviction'] for r in families.values()),
            'mutation_authorized':False,'enforcement_implemented':False}


def routine_stage_targets(key):
    if key in engine.PRODUCT_STAGE_COMPONENTS:return (engine.PRODUCT_STAGE_COMPONENTS[key][2],)
    # Reuse the activation controller's authoritative component/service map.
    # Do not sweep unrelated consumers of the same repository (hosted renewal,
    # the learning runner or the shared Web scheduler).
    folder=HERE/'deployment' if HERE==INSTALLED else HERE.parent/'hosts/zoebuild/production/deployment'
    if HERE==INSTALLED:engine.safe_dir(folder)
    contract=load_module('_housekeeper_activation_contract',folder/'activation.py')
    names=(contract.SHARED_WEB_NAME,) if key=='shared_web' else tuple(n for n,k in contract.COMPONENTS.items() if k==key)
    need(bool(names),'HOUSEKEEPER_STAGE_COMPONENT_SCOPE')
    return names


def stage_reservations(base,role,host):
    """Add the canonical deployment component roster to storage validation."""
    result=engine.stage_reservations(base,role,host)
    for key,doc in result.items():
        repo=engine.repo_of(doc['reference']);names=doc['targets']
        need(repo in AUTO_COORDINATED[role] and names==sorted(routine_stage_targets(key))
             and all(belongs(role,repo,n) for n in names),'HOUSEKEEPER_STAGE_RECEIPT_SCOPE')
    return result


def stage_consumers(images,rows,repo):
    ids={im['Id'] for im in images if repo in image_repos(im)}
    return {n:{'container_id':r['Id'],'image_id':r['Image']} for n,r in sorted(rows.items()) if r['Image'] in ids}



def archive_stage(base,doc,outcome):
    require_no_native_recovery(base,doc['role'],doc['host'])
    folder=base/STAGE_DIRECTORY;engine.safe_dir(folder)
    path=folder/(doc['component']+'.json')
    need(engine.safe_json(path)==doc,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
    history=folder/'history'
    if not history.exists():history.mkdir(mode=0o700)
    engine.safe_dir(history)
    receipt={'reservation':doc,'outcome':outcome}
    intent=engine.stage_discard_intent(base,doc)
    if intent is not None:
        need(outcome=='restored-after-candidate-discard','HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
        receipt['discard']=intent
    destination=history/(engine.digest(receipt)+'.json')
    if destination.exists():need(engine.safe_json(destination)==receipt,'HOUSEKEEPER_STAGE_ARCHIVE_DRIFT')
    else:atomic_config(destination,receipt)
    path.unlink()
    fd=os.open(folder,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


stage_discard_intent = engine.stage_discard_intent


def require_storage_unowned(base,role,host):
    head=platform_head(base,role)
    need(not head or len(head['done'])==len(contract.PHASES),'HOUSEKEEPER_PLATFORM_IN_PROGRESS')
    state=storage_state(base,role,host)
    need(state is None or state['phase']=='local','HOUSEKEEPER_STORAGE_CONTROLLED')

def require_admission_owner(base,role,host,owner,targets):
    if not isinstance(owner,dict) or owner.get('kind')!='hosting-companions':
        state=storage_state(base,role,host)
        if state is None or state['phase']=='local':return require_storage_unowned(base,role,host)
        # Existing independent controllers retain their normal source, health,
        # schema and financial checks. No Storage consumer can take this path.
        doc=platform_head(base,role)
        need(state['phase']=='remote' and doc and len(doc['done'])==len(contract.PHASES)
             and not state['current']['config'].get('qualification') and len(targets)==1,
             'HOUSEKEEPER_STORAGE_CONTROLLED')
        name,project,service,ref,repo=targets[0]
        allowed={'zoeskoul-accounts':('zoeskoul-accounts','accounts','zoeskoul-accounts',None),
                 'zoeskoul-payment':('zoeskoul-payment','payment','zoeskoul-payment','payment-release'),
                 'zoeskoul-web':('web','web','zoeskoul-web',None)}
        kind=owner.get('kind') if isinstance(owner,dict) else None
        need(name in allowed and allowed[name]==(project,service,repo.removeprefix(PREFIX),kind)
             and name not in state['tracks'] and name not in state.get('companionTracks',{})
             and name in doc['plan']['peers']['services'],'HOUSEKEEPER_STORAGE_CONTROLLED')
        return
    state=storage_state(base,role,host)
    need(role=='web' and state and state['phase']=='remote' and state['seal']==owner['storage_seal']
         and not state['current']['config'].get('qualification'),'HOUSEKEEPER_COMPANION_HEAD')
    head=platform_head(base,role)
    if head and len(head['done'])<len(contract.PHASES):
        need((head.get('pending') or {}).get('phase')=='signer'
             and [r['proof']['approval'] for r in head.get('events',[]) if r['event']=='platform-signer-intent']
                 ==[owner['plan_sha256']],'HOUSEKEEPER_PLATFORM_IN_PROGRESS')
    peers=state['current']['config']['companions']
    for name,_,_,ref,repo in targets:
        need(name in peers and peers[name]['ref'].split('@')[0]==repo
             and peers[name]['ref']!=ref,'HOUSEKEEPER_COMPANION_BINDING')


def require_no_native_recovery(base,role,host):
    need(engine.native_recovery_intent(base,role,host) is None,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_ACTIVE')
    need(engine.native_recovery_peer_fence(base) is None,'HOUSEKEEPER_NATIVE_PEER_FENCE_ACTIVE')

def abandon_stage(base,role,host,key,checksum,docker=engine.D, *, config=None):
    """Release only this extra staging pin, not native controller evidence.

    No image deletion or activation. A displacement receipt restores the
    exact prior image set only before a new candidate occupies the slot.
    A partially replaced baseline requires owning-controller recovery.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    doc=stage_reservations(base,role,host).get(key)
    need(doc is not None and doc['checksum']==checksum,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
    need(stage_discard_intent(base,doc) is None,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
    images,rows=snapshot(docker)
    need(stage_consumers(images,rows,engine.repo_of(doc['reference']))==doc['baseline'],
         'HOUSEKEEPER_STAGE_BASELINE_DRIFT')
    if doc['schema']==2:
        need(config is not None,'HOUSEKEEPER_STAGE_CONFIG_REQUIRED')
        restore_stage(base,doc,config,docker)
    else:
        # Even without displacement, an unresolved native transaction owns
        # the staged candidate. Never discharge its pin between phases.
        engine.read_routines(base,role,host)
        archive_stage(base,doc,'abandoned-before-replacement')
    emit('HOUSEKEEPER_STAGE_ABANDONED',checksum)


def write_stage(base,doc):
    folder=base/STAGE_DIRECTORY
    if not folder.exists():
        folder.mkdir(mode=0o700)
        fd=os.open(base,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
    engine.safe_dir(folder)
    path=folder/(doc['component']+'.json')
    # A completed discard intent is historical, not a permanent release pin.
    # Clear an identical orphan only before a NEW receipt, after proving the
    # original archive. Never clear an intent while its reservation is active.
    if stage_discard_intent(base,doc) is not None:
        need(not path.exists(),'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
        history=folder/'history';engine.safe_dir(history)
        receipt={'reservation':doc,'outcome':'restored-after-candidate-discard','discard':stage_discard_intent(base,doc)}
        need(engine.safe_json(history/(engine.digest(receipt)+'.json'))==receipt,
             'HOUSEKEEPER_STAGE_DISCARD_ARCHIVE_REQUIRED')
        marker=folder/'discard';(marker/(doc['checksum']+'.json')).unlink()
        fd=os.open(marker,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
    atomic_config(path,doc)


def stage_displacement_inventory(doc,images,rows, *, pulled=False,restore=False):
    repo=engine.repo_of(doc['reference']);family=doc['family']
    need(stage_consumers(images,rows,repo)==doc['baseline'],'HOUSEKEEPER_STAGE_BASELINE_DRIFT')
    # Reject a partially untagged rollback still present by ID outside the
    # repository. Do not mistake a tag removal for a completed image eviction.
    item=family['projection']['evict_before_pull'][0];retire=item['image_id']
    matching=[im for im in images if im['Id']==retire]
    need(not matching or (len(matching)==1 and repo in image_repos(matching[0])),
         'HOUSEKEEPER_STAGE_DISPLACED_ALIAS_DRIFT')
    admission_inventory({'families':{repo:family}},images,pulled=pulled,restore=restore)


def stage_displacement_context(base,doc,config,docker):
    role,host,key=doc['role'],doc['host'],doc['component']
    need(config['mode']=='enforce' and engine.digest(config)==doc['config_sha256'],
         'HOUSEKEEPER_STAGE_CONFIG_DRIFT')
    need(stage_reservations(base,role,host).get(key)==doc,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
    need(engine.pending_release_admission(base,recovery_read=True) is None,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
    need(not collect(base,role,host,dict(config,mode='audit'),docker)['execution_blocked'],
         'HOUSEKEEPER_OPERATION_BLOCKED')
    return snapshot(docker)


def resume_stage_displacement(base,doc,config,docker):
    """Replay the existing receipt; never infer a new pair after eviction."""
    role,host=doc['role'],doc['host'];repo=engine.repo_of(doc['reference'])
    family=doc['family'];projection=family['projection'];item=projection['evict_before_pull'][0]
    images,rows=stage_displacement_context(base,doc,config,docker)
    stage_displacement_inventory(doc,images,rows)
    engine.registry_digest_proof(docker,doc['reference'])
    if item['image_id'] in {im['Id'] for im in images}:
        def refresh():
            images,rows=stage_displacement_context(base,doc,config,docker)
            stage_displacement_inventory(doc,images,rows)
            report=collect(base,role,host,dict(config,mode='audit'),docker)
            need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
            p,r=admission_projected_review(report['families'][repo],projection['requested'])
            need(p==projection,'HOUSEKEEPER_ADMISSION_PLAN_DRIFT')
            return r
        original,review=admission_projected_review(family['review'],projection['requested'])
        need(original==projection,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
        # Shared engine verifies registry refs again, refreshes the live plan,
        # and uses non-force removal only. Any refusal keeps the receipt.
        need(engine.apply_platform_review(base,role,repo,review,refresh,docker)==[item['image_id']],
             'HOUSEKEEPER_ADMISSION_EVICTION_REFUSED')
    images,rows=stage_displacement_context(base,doc,config,docker)
    stage_displacement_inventory(doc,images,rows)
    need(item['image_id'] not in {im['Id'] for im in images},'HOUSEKEEPER_ADMISSION_SLOT_NOT_FREE')
    if not any(doc['reference'] in (im.get('RepoDigests') or []) for im in images):
        need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
    plan={'families':{repo:projection},'stage_baseline':doc['baseline'],
          'stage_reservation':{'base':str(base),'receipt':doc},'ready_without_eviction':False}
    emit('HOUSEKEEPER_STAGE_SLOT_READY',{'component':doc['component'],'reference':doc['reference']})
    return plan


def restore_stage(base,doc,config,docker, *, discard=None):
    """Restore only with a free slot, optionally after exact discard proof."""
    need(stage_discard_intent(base,doc)==discard,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
    repo=engine.repo_of(doc['reference']);family=doc['family'];item=family['projection']['evict_before_pull'][0]
    images,rows=stage_displacement_context(base,doc,config,docker)
    stage_displacement_inventory(doc,images,rows,restore=True)
    ref=item['registry_refs'][0];engine.registry_digest_proof(docker,ref)
    if not any(im['Id']==item['image_id'] and ref in (im.get('RepoDigests') or []) for im in images):
        need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
        subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
    images,rows=stage_displacement_context(base,doc,config,docker)
    stage_displacement_inventory(doc,images,rows,restore=True)
    need(engine.resolve(images,ref)==item['image_id'],'HOUSEKEEPER_ADMISSION_RESTORE_IDENTITY')
    need({r['image_id'] for r in family['review']['images']}=={im['Id'] for im in images if repo in image_repos(im)},
         'HOUSEKEEPER_ADMISSION_RESTORE_INCOMPLETE')
    need(stage_discard_intent(base,doc)==discard,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
    if discard is not None:
        need(not any(im['Id']==discard['candidate_id'] for im in images),'HOUSEKEEPER_STAGE_DISCARD_CANDIDATE_PRESENT')
    archive_stage(base,doc,'restored-after-candidate-discard' if discard is not None else 'restored-before-candidate')
    emit('HOUSEKEEPER_STAGE_RESTORED',doc['checksum'])


def discard_native_evidence(base,doc,images,rows,candidate,docker):
    """Conservative pre-native boundary. No native journal is rewritten."""
    role,host=doc['role'],doc['host']
    routines=engine.read_routines(base,role,host)
    def mentions(value):
        if isinstance(value,str):return value in (candidate,doc['reference'])
        if isinstance(value,dict):return any(mentions(v) for v in value.values())
        if isinstance(value,list):return any(mentions(v) for v in value)
        return False
    # Even terminal native records are left to the owning controller. A
    # matching prepared/staged document can still authorize native execution.
    need(not any(mentions(p) or mentions(j) for _,p,j in routines),
         'HOUSEKEEPER_STAGE_DISCARD_NATIVE_EVIDENCE')
    for dirname in ('update-staging','update-prepared'):
        folder=base/dirname
        if not folder.exists() and not folder.is_symlink():continue
        engine.safe_dir(folder)
        for path in sorted(folder.glob('*.json')):
            p=engine.safe_json(path)
            need(engine.HEX.fullmatch(path.stem) and engine.digest(p)==path.stem
                 and p['role']==role and p['host']==host and p['activation_authorized'] is False,
                 'HOUSEKEEPER_PREPARED_SCOPE')
            need(not mentions(p),'HOUSEKEEPER_STAGE_DISCARD_NATIVE_EVIDENCE')
    pins,_=operation_protection(base,role,host,images,rows,routines,docker=docker)
    need(candidate not in pins,'HOUSEKEEPER_STAGE_DISCARD_OTHER_PIN')
    for key,other in stage_reservations(base,role,host).items():
        if key==doc['component']:continue
        need(not mentions(other) and candidate not in engine.reference_ids(other,images),
             'HOUSEKEEPER_STAGE_DISCARD_OTHER_PIN')
    need(all(r['Image']!=candidate for r in rows.values()),'HOUSEKEEPER_STAGE_DISCARD_CONTAINER_REFERENCE')
    for name in doc['targets']:
        state=rows[name]['State']
        need(state['Running'] and not state.get('Restarting') and not state.get('OOMKilled')
             and state.get('Health',{}).get('Status') in (None,'healthy'),
             'HOUSEKEEPER_STAGE_DISCARD_BASELINE_HEALTH')
    return pins


def discard_stage_candidate(base,role,host,key,checksum,config,docker=engine.D):
    """Explicit pre-native discard of a resident displaced-stage candidate.

    Caller owns deployment.lock. Persist exact candidate ID before non-force
    removal, then restore the original rollback using the existing adapter.
    A crash leaves the original reservation and discard intent intact.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    doc=stage_reservations(base,role,host).get(key)
    need(doc is not None and doc['checksum']==checksum and doc['schema']==2,
         'HOUSEKEEPER_STAGE_DISCARD_RECEIPT_REQUIRED')
    repo=engine.repo_of(doc['reference']);family=doc['family']
    original=family['review'];retire=family['projection']['evict_before_pull'][0]
    intent=stage_discard_intent(base,doc)
    images,rows=stage_displacement_context(base,doc,config,docker)
    if intent is None:
        candidate=engine.resolve(images,doc['reference'])
        need(candidate not in {r['image_id'] for r in original['images']},
             'HOUSEKEEPER_STAGE_DISCARD_NOT_NEW')
    else:candidate=intent['candidate_id']
    need(candidate not in {r['image_id'] for r in original['images']},
         'HOUSEKEEPER_STAGE_DISCARD_NOT_NEW')

    def review():
        images,rows=stage_displacement_context(base,doc,config,docker)
        stage_displacement_inventory(doc,images,rows,pulled=True)
        matching=[im for im in images if im['Id']==candidate]
        need(len(matching)==1 and engine.resolve(images,doc['reference'])==candidate,
             'HOUSEKEEPER_STAGE_DISCARD_CANDIDATE_DRIFT')
        im=matching[0]
        # Digest-only pulled image; never remove an alias or partially
        # untagged candidate by guesswork. Other tags need operator review.
        need(set(im.get('RepoDigests') or [])=={doc['reference']}
             and not (set(im.get('RepoTags') or [])-engine.DANGLING_REFS),
             'HOUSEKEEPER_STAGE_DISCARD_ALIAS_DRIFT')
        pins=discard_native_evidence(base,doc,images,rows,candidate,docker)
        pairs={n:[i for i in pair if i!=retire['image_id']] for n,pair in original['track_pairs'].items()}
        current={pair[0] for pair in pairs.values()};rollback={pair[1] for pair in pairs.values() if len(pair)==2}
        result=engine.plan(repo,images,{r['Image'] for r in rows.values()},current,rollback,
                           protected=pins|({r['image_id'] for r in original['images']}-{retire['image_id']}),
                           accepted=True,track_pairs=pairs)
        result.update(current=sorted(current),rollback=sorted(rollback),accepted_runs=original['accepted_runs'],
                      missing_pairs=[],track_pairs=pairs,pair_sources=original['pair_sources'],
                      live_containers={n:b['container_id'] for n,b in doc['baseline'].items()})
        for r in result['images']:
            source=next(i for i in images if i['Id']==r['image_id'])
            r.update(registry_refs=registry_refs(source,repo),local_tags=[])
        need([r['image_id'] for r in result['images'] if r['action']=='eligible-after-revalidation']==[candidate],
             'HOUSEKEEPER_STAGE_DISCARD_PROTECTION')
        return result

    if any(im['Id']==candidate for im in images):
        approved=review()
        engine.registry_digest_proof(docker,retire['registry_refs'][0])
        engine.registry_digest_proof(docker,doc['reference'])
        need(review()==approved,'HOUSEKEEPER_STAGE_DISCARD_PLAN_DRIFT')
        if intent is None:
            folder=base/STAGE_DIRECTORY/'discard'
            if not folder.exists():
                folder.mkdir(mode=0o700)
                fd=os.open(folder.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
                try:os.fsync(fd)
                finally:os.close(fd)
            engine.safe_dir(folder)
            intent={'schema':1,'reservation':checksum,'candidate_id':candidate}
            intent['checksum']=engine.digest(intent)
            atomic_config(folder/(checksum+'.json'),intent)
        def refresh():
            need(stage_discard_intent(base,doc)==intent,'HOUSEKEEPER_STAGE_DISCARD_INTENT_INVALID')
            return review()
        need(engine.apply_platform_review(base,role,repo,approved,refresh,docker)==[candidate],
             'HOUSEKEEPER_STAGE_DISCARD_EVICTION_REFUSED')
    else:need(intent is not None,'HOUSEKEEPER_STAGE_DISCARD_INTENT_REQUIRED')
    images,rows=stage_displacement_context(base,doc,config,docker)
    need(stage_discard_intent(base,doc)==intent and not any(im['Id']==candidate for im in images),
         'HOUSEKEEPER_STAGE_DISCARD_CANDIDATE_PRESENT')
    discard_native_evidence(base,doc,images,rows,candidate,docker)
    stage_displacement_inventory(doc,images,rows,restore=True)
    restore_stage(base,doc,config,docker,discard=intent)
    emit('HOUSEKEEPER_STAGE_DISCARD_RESTORED',checksum)


def native_rollback_review(base,role,host,key,checksum,run_id,config,docker=engine.D, *, expected=None, archived=None):
    """Read-only local Web terminal evidence; never release a reservation.

    A native rollback may recreate original-image containers. The old accepted
    pair can therefore cease to bind their IDs. Do not rewrite a baseline or
    infer permission to remove a candidate from this diagnostic.
    """
    need(role=='web' and config['role']==role and config['host']==host
         and key not in engine.PRODUCT_STAGE_COMPONENTS,
         'HOUSEKEEPER_NATIVE_ROLLBACK_WEB_ONLY')
    doc=stage_reservations(base,role,host).get(key)
    if archived is not None:
        need(expected is not None and (doc is None or doc==archived),'HOUSEKEEPER_NATIVE_ROLLBACK_RECEIPT')
        doc=archived
    need(doc is not None and doc['checksum']==checksum and doc['schema']==2,
         'HOUSEKEEPER_NATIVE_ROLLBACK_RECEIPT')
    need(stage_discard_intent(base,doc) is None,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
    need(engine.HEX.fullmatch(run_id) is not None,'HOUSEKEEPER_NATIVE_ROLLBACK_RUN')
    if archived is None:images,rows=stage_displacement_context(base,doc,config,docker)
    else:
        need(config['mode']=='enforce' and engine.digest(config)==doc['config_sha256'] and engine.pending_release_admission(base,recovery_read=True) is None,
             'HOUSEKEEPER_STAGE_CONFIG_DRIFT')
        need(not collect(base,role,host,dict(config,mode='audit'),docker)['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
        images,rows=snapshot(docker)
    routines=engine.read_routines(base,role,host)
    matches=[(p,j) for rid,p,j in routines if rid==run_id]
    need(len(matches)==1,'HOUSEKEEPER_NATIVE_ROLLBACK_RUN')
    prepared,journal=matches[0]
    need(journal is not None and journal['status']=='rolled-back' and journal.get('finished')
         and journal['scope']['run_id']==run_id and journal['events']
         and journal['events'][-1]['event']=='rollback-health-passed'
         and journal['events'][-1]['details']=={'migrations_applied':0,'images_removed':False,'customer_acceptance':False},
         'HOUSEKEEPER_NATIVE_ROLLBACK_TERMINAL')
    events=[e['event'] for e in journal['events']]
    need(events.count('rollback-health-passed')==1 and not any(
         e in ('platform-migration-intent','platform-migrations-applied','renewal-paired-acl-intent')
         or e.startswith(('renewal-refresh-','renewal-redirect-','occupied-redirect-protocol-')) for e in events),
         'HOUSEKEEPER_NATIVE_ROLLBACK_FORWARD_REVIEW')
    repo=engine.repo_of(doc['reference']);candidate=engine.resolve(images,doc['reference']) if expected is None else expected['candidate_id']
    targets=set(doc['targets']);plans={p['name']:p for p in engine.plans(prepared) if p['name'] in targets}
    need(prepared['component_selected'] is True and set(plans)==targets,
         'HOUSEKEEPER_NATIVE_ROLLBACK_TARGETS')
    original=doc['family']['review'];retire=doc['family']['projection']['evict_before_pull'][0]
    need(candidate not in {r['image_id'] for r in original['images']},'HOUSEKEEPER_STAGE_DISCARD_NOT_NEW')
    if any(im['Id']==candidate for im in images):
        need(engine.resolve(images,doc['reference'])==candidate,'HOUSEKEEPER_NATIVE_ROLLBACK_INVENTORY')
        admission_inventory({'families':{repo:doc['family']}},images,pulled=True)
        need(not any(im['Id']==retire['image_id'] for im in images),'HOUSEKEEPER_NATIVE_ROLLBACK_INVENTORY')
    else:
        need(expected is not None and not any(doc['reference'] in (im.get('RepoDigests') or []) for im in images),'HOUSEKEEPER_NATIVE_ROLLBACK_INVENTORY')
        admission_inventory({'families':{repo:doc['family']}},images,restore=True)
        if any(im['Id']==retire['image_id'] for im in images):
            need(engine.resolve(images,retire['registry_refs'][0])==retire['image_id'],'HOUSEKEEPER_NATIVE_ROLLBACK_INVENTORY')
    need(all(r['Image']!=candidate for r in rows.values()),'HOUSEKEEPER_STAGE_DISCARD_CONTAINER_REFERENCE')
    live=stage_consumers(images,rows,repo)
    need(set(live)==set(doc['baseline']),'HOUSEKEEPER_NATIVE_ROLLBACK_CONSUMERS')
    restored=journal.get('restored',[])
    need(isinstance(restored,list) and len(restored)==len(set(restored)), 'HOUSEKEEPER_NATIVE_ROLLBACK_RESTORED')
    for name,b in doc['baseline'].items():
        r=rows[name]
        if name not in targets:
            need(live[name]==b,'HOUSEKEEPER_NATIVE_ROLLBACK_SHARED_DRIFT')
            continue
        p=plans[name];pb=prepared['baseline'][name];state=r['State']
        need(p['candidate_image']==doc['reference'] and p['candidate_image_id']==candidate
             and p['old_container_id']==pb['id']==b['container_id']
             and p['old_image_id']==pb['image_id']==b['image_id']==r['Image']
             and engine.repo_of(p['rollback_image'])==repo and engine.resolve(images,p['rollback_image'])==r['Image'],
             'HOUSEKEEPER_NATIVE_ROLLBACK_BINDING')
        need(state['Running'] and not state.get('Restarting') and not state.get('OOMKilled')
             and state.get('Health',{}).get('Status')=='healthy'
             and r['HostConfig']['RestartPolicy']==pb['restart_policy'],'HOUSEKEEPER_NATIVE_ROLLBACK_HEALTH')
        if name not in restored:
            need(r['Id']==b['container_id'] and name not in journal.get('containers',{}),
                 'HOUSEKEEPER_NATIVE_ROLLBACK_ORIGINAL_IDENTITY')
            continue
        need(r['Id']!=b['container_id'] and r['Id']==journal.get('containers',{}).get(name),
             'HOUSEKEEPER_NATIVE_ROLLBACK_REPLACEMENT_IDENTITY')
        folder=base/'runs'/run_id/'routine-overlays';engine.safe_dir(folder)
        overlay=folder/(name+'-rollback.json')
        need(journal.get('overlays',{}).get(name)==str(overlay),'HOUSEKEEPER_NATIVE_ROLLBACK_OVERLAY')
        need(engine.safe_json(overlay)==p['overlays']['rollback']
             and hashlib.sha256(overlay.read_bytes()).hexdigest()==journal.get('overlay_hashes',{}).get(name),
             'HOUSEKEEPER_NATIVE_ROLLBACK_OVERLAY')
        labels=r['Config'].get('Labels') or {}
        need(labels.get('com.docker.compose.project')==p['project']
             and labels.get('com.docker.compose.service')==p['service']
             and labels.get('com.docker.compose.project.working_dir')==p['working_directory']
             and labels.get('com.docker.compose.project.config_files','').split(',')==p['compose_files']+[str(overlay)],
             'HOUSEKEEPER_NATIVE_ROLLBACK_COMPOSE')
    # Registry availability is observation, never permission to delete. Other
    # recovery pins and the old pair's container identity still need review.
    for ref in sorted({doc['reference'],*retire['registry_refs']}):engine.registry_digest_proof(docker,ref)
    need(snapshot(docker)==(images,rows) and engine.read_routines(base,role,host)==routines
         and (stage_reservations(base,role,host).get(key)==doc or (archived is not None and stage_reservations(base,role,host)=={}))
         and stage_discard_intent(base,doc) is None, 'HOUSEKEEPER_NATIVE_ROLLBACK_REVIEW_DRIFT')
    result={'schema':1,'role':role,'host':host,'reservation':checksum,'run_id':run_id,
            'prepared_sha256':engine.digest(prepared),'journal_sha256':engine.digest(journal),
            'candidate_id':candidate,'displaced_rollback_id':retire['image_id'],
            'live_consumers':live,'recreated_targets':sorted(targets.intersection(restored)),
            'status':'LOCAL_WEB_TERMINAL_EVIDENCE_VERIFIED',
            'mutation_authorized':False,'pair_rebinding_required':True,'peer_revalidation_required':True}
    need(expected is None or expected==result,'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT')
    return result


def native_peer_observation(base,run_id, *, action=None, fence_id=None):
    """Invoke only the exact bound native package's read-only proof action.

    The native entry revalidates its whole package and context before using
    the existing authenticated peer transport. Older packages without this
    action fail closed. No new SSH authority is enrolled here.
    """
    need(isinstance(run_id,str) and engine.HEX.fullmatch(run_id),'HOUSEKEEPER_NATIVE_ROLLBACK_RUN')
    folder=base/'runs'/run_id;engine.safe_dir(folder)
    binding=engine.safe_json(folder/'routine.json');tool=binding['tool_sha256']
    need(isinstance(tool,str) and engine.HEX.fullmatch(tool) and binding['scope']['run_id']==run_id
         and binding['role']=='web','HOUSEKEEPER_NATIVE_PEER_PACKAGE_SCOPE')
    code=folder/('routine-code-'+tool);engine.safe_dir(code)
    def read_private(path,limit):
        st=path.lstat()
        need(stat.S_ISREG(st.st_mode) and st.st_uid==engine.EVIDENCE_UID and not st.st_mode&0o077
             and st.st_nlink==1 and path.resolve()==path and 0<st.st_size<=limit,
             'HOUSEKEEPER_NATIVE_PEER_PACKAGE_SCOPE')
        return path.read_bytes()
    archive=read_private(code/'package.zip',2097152)
    need(hashlib.sha256(archive).hexdigest()==tool,'HOUSEKEEPER_NATIVE_PEER_PACKAGE_DIGEST')
    entry=code/'application_update_activation.py'
    with zipfile.ZipFile(io.BytesIO(archive)) as z:
        members=z.infolist();names=[m.filename for m in members]
        need(len(names)==len(set(names)) and entry.name in names
             and all(re.fullmatch(r'[A-Za-z0-9_.-]+',n) and n not in ('.','..','package.zip') for n in names)
             and sum(m.file_size for m in members)<=64*1024**2
             and set(p.name for p in code.iterdir())==set(names)|{'package.zip'},'HOUSEKEEPER_NATIVE_PEER_PACKAGE_SCOPE')
        for member in members:
            need(read_private(code/member.filename,64*1024**2)==z.read(member),'HOUSEKEEPER_NATIVE_PEER_PACKAGE_DIGEST')
    need((action is None and fence_id is None) or (action in ('fence','release') and isinstance(fence_id,str) and engine.HEX.fullmatch(fence_id)),
         'HOUSEKEEPER_NATIVE_PEER_ACTION')
    command=['transaction-recovery-peer-proof'] if action is None else ['transaction-recovery-peer-'+action,fence_id]
    result=subprocess.run(['/usr/bin/python3','-I','-B',str(entry),*command],
                          stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                          timeout=240,check=True,env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','HOME':'/root','LC_ALL':'C'})
    need(len(result.stdout)<=16384,'HOUSEKEEPER_NATIVE_PEER_RESPONSE')
    return json.loads(result.stdout)


def native_recovery_plan(base,role,host,key,checksum,run_id,config,docker=engine.D):
    """Read-only cross-host qualification and exact prior-pair proposal.

    Do not use this as an accepted pair or removal receipt. A subsequent
    recovery transaction must revalidate peer, pin and native ownership
    evidence under the relevant locks and persist its own durable intent.
    """
    local=native_rollback_review(base,role,host,key,checksum,run_id,config,docker)
    doc=stage_reservations(base,role,host)[key]
    binding=engine.safe_json(base/'runs'/run_id/'routine.json')
    observed=native_peer_observation(base,run_id)
    need(isinstance(observed,dict) and set(observed)=={'schema','scope','peer_host','prepared_sha256','journal_sha256',
         'peer_status','peer_phase_ready','peer_active','mutation_authorized'} and observed['schema']==1
         and observed['scope']==binding['scope'] and observed['peer_host']==binding['manifest']['HOSTS']['infra'][1]
         and observed['prepared_sha256']==local['prepared_sha256'] and observed['journal_sha256']==local['journal_sha256']
         and observed['peer_active'] is False and observed['mutation_authorized'] is False
         and ((observed['peer_status']=='new' and observed['peer_phase_ready'] is True)
              or (observed['peer_status']=='rolled-back' and observed['peer_phase_ready'] is False)),
         'HOUSEKEEPER_NATIVE_PEER_RESPONSE')
    images,rows=snapshot(docker);repo=engine.repo_of(doc['reference']);original=doc['family']['review']
    old_rows={r['image_id']:r for r in original['images']}
    pairs={};refs=set()
    for name,pair in sorted(original['track_pairs'].items()):
        need(name in local['live_consumers'] and 1<=len(pair)<=2 and pair[0]==local['live_consumers'][name]['image_id'],
             'HOUSEKEEPER_NATIVE_PAIR_SCOPE')
        def exact_ref(i):
            choices=old_rows[i]['registry_refs']
            need(isinstance(choices,list) and len(choices)==1 and isinstance(choices[0],str)
                 and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',choices[0]),
                 'HOUSEKEEPER_NATIVE_PAIR_DIGEST_AMBIGUOUS')
            refs.add(choices[0]);return choices[0]
        current=exact_ref(pair[0]);rollback=exact_ref(pair[1]) if len(pair)==2 else None
        need(engine.resolve(images,current)==pair[0],'HOUSEKEEPER_NATIVE_PAIR_CURRENT_DRIFT')
        pairs[name]={'current':current,'rollback':rollback,'container_id':local['live_consumers'][name]['container_id'],
                     'current_image_id':pair[0],'rollback_image_id':pair[1] if len(pair)==2 else None}
    need(set(pairs)==set(local['live_consumers']),'HOUSEKEEPER_NATIVE_PAIR_SCOPE')
    for ref in sorted(refs):engine.registry_digest_proof(docker,ref)
    routines=engine.read_routines(base,role,host)
    pins,_=operation_protection(base,role,host,images,rows,routines,docker=docker)
    candidate=local['candidate_id']
    # Report independent pins, not a permission to ignore them. Other stages
    # and cross-host reservations remain under their original authorities.
    other_stages={k:d['checksum'] for k,d in stage_reservations(base,role,host).items() if k!=key}
    blockers=['DURABLE_NATIVE_RECOVERY_AND_PAIR_REBINDING_REQUIRED']
    if candidate in pins:blockers.append('INDEPENDENT_CANDIDATE_PIN')
    if other_stages:blockers.append('OTHER_STAGE_RESERVATIONS_REQUIRE_REVIEW')
    if observed['peer_status']=='rolled-back':blockers.append('PEER_RELEASE_PAIR_RECONCILIATION_REQUIRED')
    need(native_rollback_review(base,role,host,key,checksum,run_id,config,docker)==local
         and snapshot(docker)==(images,rows) and engine.read_routines(base,role,host)==routines
         and stage_reservations(base,role,host)[key]==doc
         and engine.safe_json(base/'runs'/run_id/'routine.json')==binding,
         'HOUSEKEEPER_NATIVE_RECOVERY_PLAN_DRIFT')
    result={'schema':1,'status':'CROSS_HOST_RECOVERY_PLAN_REVIEWED','local':local,'peer':observed,
            'prior_pairs':pairs,'other_stage_reservations':other_stages,'blockers':blockers,
            'mutation_authorized':False,'candidate_discard_authorized':False,'pair_rebound':False}
    result['plan_sha256']=engine.digest(result);return result


def reserve_native_recovery(base,role,host,key,checksum,run_id,approved,config,docker=engine.D):
    """Persist explicit local recovery approval; exact retry only.

    The peer observation is not a peer lock. This transaction deliberately
    stops before image removal, pair rebinding or release of either pin.
    Caller holds deployment.lock; no native history is modified.
    """
    active=engine.native_recovery_intent(base,role,host)
    if active is not None:
        need((active['component'],active['reservation'],active['run_id'],active['plan']['plan_sha256'])==
             (key,checksum,run_id,approved),'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_CONFLICT')
    plan=native_recovery_plan(base,role,host,key,checksum,run_id,config,docker)
    need(plan['plan_sha256']==approved,'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT')
    need(plan['blockers']==['DURABLE_NATIVE_RECOVERY_AND_PAIR_REBINDING_REQUIRED']
         and plan['peer']['peer_status']=='new' and plan['other_stage_reservations']=={},
         'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER')
    intent={'schema':1,'role':role,'host':host,'component':key,'reservation':checksum,'run_id':run_id,'plan':plan}
    intent['checksum']=engine.digest(intent)
    if active is not None:
        need(active==intent,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
    else:
        folder=base/STAGE_DIRECTORY/'native-recovery'
        if not folder.exists():
            folder.mkdir(mode=0o700)
            fd=os.open(folder.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
        engine.safe_dir(folder)
        atomic_config(folder/'active.json',intent)
        need(engine.native_recovery_intent(base,role,host)==intent,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
    emit('HOUSEKEEPER_NATIVE_RECOVERY_RESERVED',intent['checksum'])
    emit('HOUSEKEEPER_NATIVE_RECOVERY_STATUS','LOCAL_INTENT_RESERVED_PEER_LOCK_REQUIRED')
    return intent


def native_peer_link(base,intent):
    path=base/STAGE_DIRECTORY/'native-recovery'/'peer-link.json'
    if not path.exists() and not path.is_symlink():return None
    link=engine.safe_json(path)
    need(isinstance(link,dict) and set(link)=={'schema','intent','fence_id','checksum'}
         and link['schema']==1 and link['intent']==intent['checksum']
         and isinstance(link['fence_id'],str) and engine.HEX.fullmatch(link['fence_id'])
         and link['checksum']==engine.digest({k:v for k,v in link.items() if k!='checksum'}),
         'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
    return link


def native_peer_fence_transition(base,intent,action):
    """Persist the local link before contacting Infra; uncertain RPC stays fenced."""
    need(action in ('fence','release'),'HOUSEKEEPER_NATIVE_PEER_ACTION')
    folder=base/STAGE_DIRECTORY/'native-recovery'
    link=native_peer_link(base,intent)
    if link is None:
        need(action=='fence','HOUSEKEEPER_NATIVE_PEER_LINK_REQUIRED')
        import secrets
        link={'schema':1,'intent':intent['checksum'],'fence_id':engine.digest([intent['checksum'],secrets.token_hex(32)])}
        link['checksum']=engine.digest(link);atomic_config(folder/'peer-link.json',link)
    result=native_peer_observation(base,intent['run_id'],action=action,fence_id=link['fence_id'])
    peer=intent['plan']['peer']
    need(result=={'schema':1,'scope':peer['scope'],'peer_host':peer['peer_host'],'fence_id':link['fence_id'],
                  'state':'fenced' if action=='fence' else 'released','mutation_authorized':False},
         'HOUSEKEEPER_NATIVE_PEER_FENCE_RESPONSE')
    need(native_peer_link(base,intent)==link,'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
    return link


def bind_native_recovery_peer(base,role,host,checksum,config,docker=engine.D):
    intent=engine.native_recovery_intent(base,role,host)
    need(intent is not None and intent['checksum']==checksum,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
    need(native_recovery_plan(base,role,host,intent['component'],intent['reservation'],intent['run_id'],config,docker)==intent['plan'],
         'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT')
    link=native_peer_fence_transition(base,intent,'fence')
    emit('HOUSEKEEPER_NATIVE_RECOVERY_PEER_FENCED',link['fence_id'])
    return link


def peer_fence_transition(base,host,scope,fence_id,action,verify):
    """Infra endpoint, called with canonical deployment.lock held.

    No expiry; a release tombstone prevents a delayed/replayed reserve from
    reestablishing a cancelled fence. verify() is the owning native proof.
    """
    need(action in ('fence','release') and isinstance(fence_id,str) and engine.HEX.fullmatch(fence_id),
         'HOUSEKEEPER_NATIVE_PEER_ACTION')
    need(isinstance(scope,dict) and set(scope)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'}
         and scope['schema']==1 and all(isinstance(scope[k],str) and engine.HEX.fullmatch(scope[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan')),
         'HOUSEKEEPER_NATIVE_PEER_SCOPE')
    active=engine.native_recovery_peer_fence(base)
    expected={'schema':1,'scope':scope,'host':host,'fence_id':fence_id}
    expected['checksum']=engine.digest(expected)
    need(active is None or active==expected,'HOUSEKEEPER_NATIVE_PEER_FENCE_CONFLICT')
    history=base/'native-recovery-peer-history'
    if not history.exists() and not history.is_symlink():
        history.mkdir(mode=0o700)
        fd=os.open(base,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
    engine.safe_dir(history);released=history/(fence_id+'.json')
    if released.exists() or released.is_symlink():
        need(engine.safe_json(released)==expected,'HOUSEKEEPER_NATIVE_PEER_ARCHIVE_DRIFT')
        need(action=='release','HOUSEKEEPER_NATIVE_PEER_FENCE_ALREADY_RELEASED')
    path=base/engine.PEER_RECOVERY_FENCE
    if action=='fence':
        need(engine.pending_release_admission(base,recovery_read=True) is None and not stage_reservations(base,'infra',host),
             'HOUSEKEEPER_NATIVE_PEER_INDEPENDENT_OPERATION')
        verify()
        if active is None:atomic_config(path,expected)
        need(engine.native_recovery_peer_fence(base)==expected,'HOUSEKEEPER_NATIVE_PEER_FENCE_DRIFT')
    else:
        # Release is cancellation only here; never mutates images or services.
        # Record the tombstone before removing the active fence.
        if not released.exists():atomic_config(released,expected)
        if active is not None:
            path.unlink()
            fd=os.open(base,os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
        need(engine.native_recovery_peer_fence(base) is None,'HOUSEKEEPER_NATIVE_PEER_FENCE_DRIFT')
    return {'schema':1,'scope':scope,'peer_host':host,'fence_id':fence_id,
            'state':'fenced' if action=='fence' else 'released','mutation_authorized':False}


def cancel_native_recovery(base,role,host,checksum):
    """Cancel only local intent; original stage/native pins remain untouched."""
    intent=engine.native_recovery_intent(base,role,host)
    need(intent is not None and intent['checksum']==checksum,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
    folder=base/STAGE_DIRECTORY/'native-recovery'
    need(not (folder/'execution.json').exists() and not (folder/'execution.json').is_symlink()
         and engine.native_recovery_completion(base,intent) is None,'HOUSEKEEPER_NATIVE_RECOVERY_EXECUTION_STARTED')
    link=native_peer_link(base,intent)
    if link is not None:
        native_peer_fence_transition(base,intent,'release')
        archived=folder/('peer-released-'+link['fence_id']+'.json')
        if archived.exists() or archived.is_symlink():need(engine.safe_json(archived)==link,'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
        else:atomic_config(archived,link)
        (folder/'peer-link.json').unlink()
        fd=os.open(folder,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
    history=folder/('cancelled-'+checksum+'.json')
    if history.exists() or history.is_symlink():need(engine.safe_json(history)==intent,'HOUSEKEEPER_NATIVE_RECOVERY_ARCHIVE_DRIFT')
    # One atomic rename: there is no gap between recording cancellation and
    # removing the active fence. Repeated identical approved intents have
    # identical evidence; never overwrite a differing history record.
    os.replace(folder/'active.json',history)
    fd=os.open(folder,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
    emit('HOUSEKEEPER_NATIVE_RECOVERY_CANCELLED',checksum)


def recovery_execution_marker(base,intent,link):
    folder=base/STAGE_DIRECTORY/'native-recovery';path=folder/'execution.json'
    marker={'schema':1,'intent':intent['checksum'],'link':link['checksum']}
    marker['checksum']=engine.digest(marker)
    if path.exists() or path.is_symlink():
        need(engine.safe_json(path)==marker,'HOUSEKEEPER_NATIVE_RECOVERY_EXECUTION_DRIFT')
    else:atomic_config(path,marker)
    return marker


def native_recovery_discard_review(base,intent,doc,config,docker):
    require_storage_unowned(base,doc['role'],doc['host'])
    role,host,key=doc['role'],doc['host'],doc['component'];local=intent['plan']['local'];repo=engine.repo_of(doc['reference'])
    candidate=local['candidate_id'];retire=local['displaced_rollback_id'];original=doc['family']['review']
    native_rollback_review(base,role,host,key,doc['checksum'],intent['run_id'],config,docker,expected=local)
    images,rows=snapshot(docker);live=stage_consumers(images,rows,repo)
    need(live==local['live_consumers'],'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT')
    matching=[im for im in images if im['Id']==candidate]
    need(len(matching)==1 and set(matching[0].get('RepoDigests') or [])=={doc['reference']}
         and not (set(matching[0].get('RepoTags') or [])-engine.DANGLING_REFS),
         'HOUSEKEEPER_STAGE_DISCARD_ALIAS_DRIFT')
    routines=engine.read_routines(base,role,host)
    pins,reasons=operation_protection(base,role,host,images,rows,routines,docker=docker)
    # Legacy recovery records can also own a pin. Only the exact terminal
    # native preparation is excluded; every other provenance stays protected.
    sources={}
    legacy=engine.pending_pins(base,role,host,images,rows,routines,{},provenance=sources,
                               accepted_runs=original['accepted_runs'])
    allowed={'update-prepared/'+local['prepared_sha256']+'.json'}
    registry=base/'image-retention-consumers.json'
    if registry.exists() or registry.is_symlink():
        enrolled=engine.safe_json(registry)
        need(enrolled.get('schema')==1 and enrolled.get('host')==host and isinstance(enrolled.get('consumers'),dict),
             'RETENTION_CONSUMER_REGISTRY_SCOPE')
        need(candidate not in engine.reference_ids(enrolled,images),'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER')
    need(candidate not in pins and (candidate not in legacy or (sources.get(candidate,set()) and sources[candidate]<=allowed))
         and not any(r['reason'] in ('COORDINATED_RECOVERY_REVIEW_REQUIRED','STORAGE_TRANSITION_PENDING') for r in reasons),
         'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER')
    pairs={n:[i for i in pair if i!=retire] for n,pair in original['track_pairs'].items()}
    current={p[0] for p in pairs.values()};rollback={p[1] for p in pairs.values() if len(p)==2}
    protected=pins|(legacy-{candidate})|({r['image_id'] for r in original['images']}-{retire})
    result=engine.plan(repo,images,{r['Image'] for r in rows.values()},current,rollback,
                       protected=protected,accepted=True,track_pairs=pairs)
    result.update(current=sorted(current),rollback=sorted(rollback),accepted_runs=original['accepted_runs'],
                  missing_pairs=[],track_pairs=pairs,pair_sources=original['pair_sources'],
                  live_containers={n:b['container_id'] for n,b in live.items()})
    for r in result['images']:
        source=next(i for i in images if i['Id']==r['image_id'])
        r.update(registry_refs=registry_refs(source,repo),local_tags=[])
    need([r['image_id'] for r in result['images'] if r['action']=='eligible-after-revalidation']==[candidate],
         'HOUSEKEEPER_NATIVE_RECOVERY_DISCARD_PROTECTION')
    return result


def finish_native_recovery(base,intent,completion,config,docker):
    """The completed local pair is immutable before the peer fence is released.

    Archive each active file idempotently, with active.json LAST. An interrupted
    finalization never permits an ordinary deployment through the local fence.
    """
    role,host,key=intent['role'],intent['host'],intent['component'];doc=completion['stage'];link=completion['link']
    folder=base/STAGE_DIRECTORY/'native-recovery';stage=base/STAGE_DIRECTORY/(key+'.json')
    local=intent['plan']['local']
    native_rollback_review(base,role,host,key,doc['checksum'],intent['run_id'],config,docker,expected=local,archived=doc)
    images,rows=snapshot(docker);repo=engine.repo_of(doc['reference'])
    routines=engine.read_routines(base,role,host)
    need(stage_consumers(images,rows,repo)==local['live_consumers'] and not any(im['Id']==local['candidate_id'] for im in images),
         'HOUSEKEEPER_NATIVE_RECOVERY_COMPLETION_DRIFT')
    need({r['image_id'] for r in doc['family']['review']['images']}=={im['Id'] for im in images if repo in image_repos(im)},
         'HOUSEKEEPER_NATIVE_RECOVERY_COMPLETION_DRIFT')
    for name,pair in intent['plan']['prior_pairs'].items():
        rebound=engine.recovered_native_pair(base,role,host,repo,name,rows[name],images,routines)
        need(rebound is not None and rebound[0]==pair['rollback_image_id'],'HOUSEKEEPER_NATIVE_RECOVERY_PAIR_REBINDING')
        state=rows[name]['State'];need(state['Running'] and not state.get('Restarting') and not state.get('OOMKilled') and state.get('Health',{}).get('Status') in (None,'healthy'),'HOUSEKEEPER_NATIVE_RECOVERY_COMPLETION_HEALTH')
    def archive(path,destination,expected):
        if destination.exists() or destination.is_symlink():need(engine.safe_json(destination)==expected,'HOUSEKEEPER_NATIVE_RECOVERY_ARCHIVE_DRIFT')
        else:atomic_config(destination,expected)
        if path.exists() or path.is_symlink():
            need(engine.safe_json(path)==expected,'HOUSEKEEPER_NATIVE_RECOVERY_ARCHIVE_DRIFT');path.unlink()
            fd=os.open(path.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
    # The link may have already been archived after a successful release.
    if native_peer_link(base,intent) is not None:
        need(native_peer_link(base,intent)==link,'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
        native_peer_fence_transition(base,intent,'release')
    else:need(engine.safe_json(folder/('peer-released-'+link['fence_id']+'.json'))==link,'HOUSEKEEPER_NATIVE_PEER_LINK_REQUIRED')
    archive(stage,folder/('stage-restored-'+intent['checksum']+'.json'),doc)
    archive(folder/'peer-link.json',folder/('peer-released-'+link['fence_id']+'.json'),link)
    marker={'schema':1,'intent':intent['checksum'],'link':link['checksum']};marker['checksum']=engine.digest(marker)
    archive(folder/'execution.json',folder/('executed-'+intent['checksum']+'.json'),marker)
    archive(folder/'active.json',folder/('finished-'+intent['checksum']+'.json'),intent)
    emit('HOUSEKEEPER_NATIVE_RECOVERY_COMPLETE',intent['checksum'])
    return completion


def execute_native_recovery(base,role,host,checksum,config,docker=engine.D):
    """Resume a single displaced Web stage with an untouched fenced Infra.

    Caller holds Web deployment.lock. No native journal edits, no container
    operations and no customer data changes. Peer release follows local
    pair verification and durable completion, not a best-effort finally.
    """
    intent=engine.native_recovery_intent(base,role,host)
    if intent is None:
        need(isinstance(checksum,str) and engine.HEX.fullmatch(checksum),'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
        history=base/STAGE_DIRECTORY/'native-recovery'/('finished-'+checksum+'.json')
        need(history.exists(),'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
        intent=engine.safe_json(history)
        need(intent['checksum']==checksum==engine.digest({k:v for k,v in intent.items() if k!='checksum'})
             and intent['role']==role and intent['host']==host,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
        completion=engine.native_recovery_completion(base,intent);need(completion is not None,'HOUSEKEEPER_NATIVE_RECOVERY_COMPLETION_DRIFT')
        emit('HOUSEKEEPER_NATIVE_RECOVERY_HISTORICAL_COMPLETE',checksum);return completion
    need(intent['checksum']==checksum,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT')
    completion=engine.native_recovery_completion(base,intent)
    if completion is not None:return finish_native_recovery(base,intent,completion,config,docker)
    doc=stage_reservations(base,role,host)[intent['component']];local=intent['plan']['local']
    folder=base/STAGE_DIRECTORY/'native-recovery';path=folder/'execution.json'
    if not path.exists() and not path.is_symlink():
        # No deletion is authorized until the original, resident candidate
        # has been requalified and the exact remote fence is acknowledged.
        native_recovery_discard_review(base,intent,doc,config,docker)
        link=bind_native_recovery_peer(base,role,host,checksum,config,docker)
    else:
        link=native_peer_link(base,intent);need(link is not None,'HOUSEKEEPER_NATIVE_PEER_LINK_REQUIRED')
        need(native_peer_fence_transition(base,intent,'fence')==link,'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
    marker=recovery_execution_marker(base,intent,link)
    def verify():
        need(engine.native_recovery_intent(base,role,host)==intent and native_peer_link(base,intent)==link
             and engine.safe_json(path)==marker,'HOUSEKEEPER_NATIVE_RECOVERY_EXECUTION_DRIFT')
        native_rollback_review(base,role,host,doc['component'],doc['checksum'],intent['run_id'],config,docker,expected=local)
        need(native_peer_fence_transition(base,intent,'fence')==link,'HOUSEKEEPER_NATIVE_PEER_LINK_DRIFT')
    verify();images,rows=snapshot(docker);candidate=local['candidate_id'];repo=engine.repo_of(doc['reference'])
    if any(im['Id']==candidate for im in images):
        approved=native_recovery_discard_review(base,intent,doc,config,docker)
        def refresh():
            verify();return native_recovery_discard_review(base,intent,doc,config,docker)
        need(engine.apply_platform_review(base,role,repo,approved,refresh,docker)==[candidate],
             'HOUSEKEEPER_NATIVE_RECOVERY_DISCARD_REFUSED')
    verify();images,rows=snapshot(docker)
    need(not any(im['Id']==candidate for im in images),'HOUSEKEEPER_NATIVE_RECOVERY_CANDIDATE_PRESENT')
    item=doc['family']['projection']['evict_before_pull'][0];ref=item['registry_refs'][0]
    if not any(im['Id']==item['image_id'] for im in images):
        need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
        engine.registry_digest_proof(docker,ref)
        subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
    verify();images,rows=snapshot(docker)
    need(engine.resolve(images,ref)==item['image_id'] and {r['image_id'] for r in doc['family']['review']['images']}=={im['Id'] for im in images if repo in image_repos(im)},
         'HOUSEKEEPER_NATIVE_RECOVERY_RESTORE_INCOMPLETE')
    for pair in intent['plan']['prior_pairs'].values():
        need(engine.resolve(images,pair['current'])==pair['current_image_id'] and (pair['rollback'] is None or engine.resolve(images,pair['rollback'])==pair['rollback_image_id']),
             'HOUSEKEEPER_NATIVE_RECOVERY_PAIR_REBINDING')
    completion={'schema':1,'intent':intent,'stage':doc,'link':link};completion['checksum']=engine.digest(completion)
    atomic_config(folder/('completed-'+checksum+'.json'),completion)
    need(engine.native_recovery_completion(base,intent)==completion,'HOUSEKEEPER_NATIVE_RECOVERY_COMPLETION_DRIFT')
    return finish_native_recovery(base,intent,completion,config,docker)


def stage_pull_guard(base,role,host,config,key,ref,docker=engine.D, *, expected_projection=None):
    """Reserve the exact routine slots under deployment.lock before mutation.

    A displaced rollback has a durable original plan and immutable digest.
    Only the native activation controller may replace baseline workloads.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    need(config['mode']=='enforce' and config['role']==role and config['host']==host,
         'HOUSEKEEPER_ADMISSION_ENFORCE_REQUIRED')
    need(key in STAGE_KEYS,'HOUSEKEEPER_STAGE_COMPONENT_SCOPE')
    names=sorted(routine_stage_targets(key));repo=engine.repo_of(ref)
    if key in engine.PRODUCT_STAGE_COMPONENTS:
        expected_role,expected_repo,_,_=engine.PRODUCT_STAGE_COMPONENTS[key]
        need((role,repo)==(expected_role,expected_repo),'HOUSEKEEPER_PRODUCT_STAGE_SCOPE')
    need(repo in config['enabled'],'HOUSEKEEPER_STAGE_ENROLLMENT_REQUIRED')
    images,rows=snapshot(docker)
    baseline=stage_consumers(images,rows,repo)
    need(set(names)<=set(baseline),'HOUSEKEEPER_STAGE_BASELINE_DRIFT')
    existing=stage_reservations(base,role,host).get(key)
    report=collect(base,role,host,dict(config,mode='audit'),docker)
    need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    review=report['families'].get(repo,{})
    for other,d in stage_reservations(base,role,host).items():
        if engine.repo_of(d['reference'])!=repo:continue
        need(stage_discard_intent(base,d) is None,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
        handoff=engine.stage_pair_handoff(d,images,rows,review.get('track_pairs',{}))
        if handoff:
            archive_stage(base,d,'canonical-pair-handoff')
            if other==key:existing=None
        else:need(other==key,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
    if existing:
        need(existing['reference']==ref and existing['baseline']==baseline,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
        if existing['schema']==2:
            need(expected_projection is None or existing['family']['projection']==expected_projection,
                 'HOUSEKEEPER_PRODUCT_STAGE_PROJECTION_DRIFT')
            return resume_stage_displacement(base,existing,config,docker)
    plan=admission_plan(base,role,host,config,{name:ref for name in names},docker)
    need(not plan['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    need(expected_projection is None or plan['families'][repo]==expected_projection,
         'HOUSEKEEPER_PRODUCT_STAGE_PROJECTION_DRIFT')
    if not plan['ready_without_eviction']:
        need(existing is None,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
        projection,_=admission_projected_review(review,{name:ref for name in names})
        need(projection==plan['families'][repo] and len(projection['evict_before_pull'])==1,
             'HOUSEKEEPER_STAGE_DURABLE_ADAPTER_REQUIRED')
        doc={'schema':2,'role':role,'host':host,'component':key,'reference':ref,'baseline':baseline,'targets':names,
             'config_sha256':engine.digest(config),'family':{'review':review,'projection':projection}}
        doc['checksum']=engine.digest(doc)
        stage_displacement_inventory(doc,images,rows)
        for r in sorted({ref}|set(projection['evict_before_pull'][0]['registry_refs'])):engine.registry_digest_proof(docker,r)
        need(collect(base,role,host,dict(config,mode='audit'),docker)==report,'HOUSEKEEPER_ADMISSION_PLAN_DRIFT')
        images,rows=snapshot(docker);stage_displacement_inventory(doc,images,rows)
        write_stage(base,doc)
        emit('HOUSEKEEPER_STAGE_RESERVED',doc['checksum'])
        return resume_stage_displacement(base,doc,config,docker)
    # Only require free disk for a real pull, not an already-local retry.
    if not any(ref in (im.get('RepoDigests') or []) for im in images):
        need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
    engine.registry_digest_proof(docker,ref)
    need(admission_plan(base,role,host,config,{name:ref for name in names},docker)==plan,
         'HOUSEKEEPER_ADMISSION_PLAN_DRIFT')
    fresh_images,fresh_rows=snapshot(docker)
    need(stage_consumers(fresh_images,fresh_rows,repo)==baseline,'HOUSEKEEPER_STAGE_BASELINE_DRIFT')
    doc={'schema':1,'role':role,'host':host,'component':key,'reference':ref,'baseline':baseline,'targets':names}
    doc['checksum']=engine.digest(doc)
    if not stage_targets_current(doc,fresh_images,fresh_rows):
        if existing:need(existing==doc,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
        else:write_stage(base,doc)
        plan['stage_reservation']={'base':str(base),'receipt':doc}
        emit('HOUSEKEEPER_STAGE_RESERVED',doc['checksum'])
    plan['stage_baseline']=baseline
    emit('HOUSEKEEPER_STAGE_SLOT_READY',{'component':key,'reference':ref})
    return plan


def stage_pull_verify(plan,docker=engine.D):
    """Verify the projected local slots and unchanged shared consumers."""
    images,rows=snapshot(docker)
    if 'stage_reservation' in plan:
        reservation=plan['stage_reservation'];doc=reservation['receipt']
        need(stage_reservations(Path(reservation['base']),doc['role'],doc['host']).get(doc['component'])==doc,
             'HOUSEKEEPER_STAGE_RECEIPT_DRIFT')
        require_no_native_recovery(Path(reservation['base']),doc['role'],doc['host'])
        if doc['schema']==2:stage_displacement_inventory(doc,images,rows,pulled=True)
    for repo,p in plan['families'].items():
        need(stage_consumers(images,rows,repo)==plan['stage_baseline'],'HOUSEKEEPER_STAGE_BASELINE_DRIFT')
        slots=[[engine.resolve(images,i) if '@' in i else i for i in pair] for pair in p['track_slots'].values()]
        need(all(1<=len(set(pair))==len(pair)<=engine.POLICY['maximumSteadyStateVersions'] for pair in slots),
             'HOUSEKEEPER_STAGE_SLOT_DRIFT')
        expected={i for pair in slots for i in pair}
        local={i['Id'] for i in images if repo in image_repos(i)}
        need(local==expected,'HOUSEKEEPER_STAGE_SLOT_DRIFT')
    emit('HOUSEKEEPER_STAGE_SLOT_VERIFIED',True)


def product_stage_scope(base,role,host,config,key,ref,revision,docker=engine.D):
    """Stable operator approval of one existing product track, not activation.

    Bind the requested immutable image, exact existing container, all shared
    repository consumers and host policy. The canonical slot planner separately
    revalidates inventory and removal evidence immediately before mutation.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    need(engine.pending_release_admission(base) is None,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
    need(key in engine.PRODUCT_STAGE_COMPONENTS,'HOUSEKEEPER_PRODUCT_STAGE_SCOPE')
    expected_role,repo,name,service=engine.PRODUCT_STAGE_COMPONENTS[key]
    need(role==expected_role and config['mode']=='enforce' and config['role']==role and config['host']==host
         and repo in config['enabled'] and isinstance(ref,str) and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref)
         and isinstance(revision,str) and re.fullmatch(r'[a-f0-9]{40}',revision),
         'HOUSEKEEPER_PRODUCT_STAGE_SCOPE')
    images,rows=snapshot(docker)
    baseline=stage_consumers(images,rows,repo)
    need(name in baseline,'HOUSEKEEPER_PRODUCT_STAGE_EXISTING_SERVICE_REQUIRED')
    r=rows[name];state=r['State'];labels=r['Config'].get('Labels') or {}
    project=labels.get('com.docker.compose.project');compose_hash=labels.get('com.docker.compose.config-hash')
    need(state['Running'] and state.get('Health',{}).get('Status')=='healthy'
         and not state.get('Restarting') and not state.get('OOMKilled')
         and isinstance(project,str) and re.fullmatch(r'[a-z0-9][a-z0-9_-]*',project)
         and labels.get('com.docker.compose.service')==service
         and (key!='learning_runner' or project=='zoeskoul-learning')
         and isinstance(compose_hash,str) and engine.HEX.fullmatch(compose_hash),
         'HOUSEKEEPER_PRODUCT_STAGE_SERVICE_IDENTITY')
    old=[im for im in images if im['Id']==r['Image']]
    need(len(old)==1,'HOUSEKEEPER_PRODUCT_STAGE_BASELINE_IMAGE')
    pins=[v for v in old[0].get('RepoDigests') or [] if re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',v)]
    need(len(pins)==1,'HOUSEKEEPER_PRODUCT_STAGE_BASELINE_IMAGE')
    controller_candidate_ids(images,{ref},revision)
    return {'schema':1,'role':role,'host':host,'component':key,'reference':ref,'revision':revision,
            'config_sha256':engine.digest(config),'baseline':baseline,'current_reference':pins[0],
            'compose_project':project,'compose_service':service,'compose_sha256':compose_hash}


def product_stage_plan(base,role,host,config,key,ref,revision,docker=engine.D):
    scope=product_stage_scope(base,role,host,config,key,ref,revision,docker)
    repo=engine.repo_of(ref);name=engine.PRODUCT_STAGE_COMPONENTS[key][2]
    docs=stage_reservations(base,role,host);existing=docs.get(key)
    for other,d in docs.items():
        if engine.repo_of(d['reference'])==repo:
            need(other==key and d['reference']==ref and d['baseline']==scope['baseline']
                 and stage_discard_intent(base,d) is None,'HOUSEKEEPER_PRODUCT_STAGE_RESERVATION_CONFLICT')
    report=collect(base,role,host,dict(config,mode='audit'),docker)
    need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    if existing and existing['schema']==2:
        need(existing['config_sha256']==scope['config_sha256'],'HOUSEKEEPER_STAGE_CONFIG_DRIFT')
        images,rows=snapshot(docker);stage_displacement_inventory(existing,images,rows)
        projection=existing['family']['projection']
    else:
        projection=engine.release_slot_review(report['families'][repo],{name:ref})
    need(not projection['blockers'] and len(projection['evict_before_pull'])<=1,
         'HOUSEKEEPER_PRODUCT_STAGE_RECONCILE_FIRST')
    need(product_stage_scope(base,role,host,config,key,ref,revision,docker)==scope,
         'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT')
    prior_pairs=(existing['family']['review'] if existing and existing['schema']==2 else report['families'][repo])['track_pairs']
    # The prior accepted release pair is stable across a displacement or pull.
    # A different reviewed predecessor requires new operator approval.
    approval={'scope':scope,'prior_pairs':prior_pairs,'evict_before_pull':projection['evict_before_pull']}
    return {'scope':scope,'prior_pairs':prior_pairs,'scope_sha256':engine.digest(approval),'projection':projection,
            'existing_reservation':existing['checksum'] if existing else None,
            'activation_authorized':False,'mutation_authorized':False}


def product_stage_pull(base,role,host,config,key,ref,revision,approved,docker=engine.D):
    """Caller owns deployment.lock. No service restart or Compose mutation."""
    review=product_stage_plan(base,role,host,config,key,ref,revision,docker)
    scope=review['scope']
    need(review['scope_sha256']==approved,'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT')
    # Reuse the durable routine-stage transaction, including displacement,
    # shared consumers, non-force eviction and exact registry verification.
    plan=stage_pull_guard(base,role,host,config,key,ref,docker,expected_projection=review['projection'])
    need(product_stage_scope(base,role,host,config,key,ref,revision,docker)==scope,
         'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT')
    images,_=snapshot(docker)
    if ref not in controller_candidate_ids(images,{ref},revision):
        need('stage_reservation' in plan,'HOUSEKEEPER_PRODUCT_STAGE_RESERVATION_REQUIRED')
        engine.registry_digest_proof(docker,ref)
        need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
        subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
    need(product_stage_scope(base,role,host,config,key,ref,revision,docker)==scope,
         'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT')
    stage_pull_verify(plan,docker)
    images,_=snapshot(docker)
    candidate=controller_candidate_ids(images,{ref},revision,complete=True)[ref]
    return {'scope_sha256':approved,'reference':ref,'image_id':candidate,
            'reservation':plan.get('stage_reservation',{}).get('receipt',{}).get('checksum'),
            'activation_authorized':False,'status':'STAGED_NOT_ACTIVATED'}


def verify_routine_stage_admission(base,role,host,config,prepared,docker=engine.D):
    """Read-only native pre-maintenance fence; not a rollback/recovery gate.

    Validate the owning controller's exact prepared service plans against the
    durable reservation and live image inventory. A configuration-only no-op
    needs no new image reservation. Never create, evict, pull or archive here.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    need(config['mode']=='enforce' and config['role']==role and config['host']==host
         and prepared['role']==role and prepared['host']==host,
         'HOUSEKEEPER_STAGE_ACTIVATION_SCOPE')
    need(engine.pending_release_admission(base) is None,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
    receipts=stage_reservations(base,role,host)
    plans=engine.plans(prepared)
    if not prepared['component_selected']:
        need(all(p['candidate_image_id']==p['old_image_id'] for p in plans),
             'HOUSEKEEPER_STAGE_UNSELECTED_REPLACEMENT')
        return
    images,rows=snapshot(docker)
    names={p['name']:p for p in plans};matched=set()
    for key in (('app','signer','shared_web') if role=='web' else ('runner',)):
        targets=set(routine_stage_targets(key));selected=targets&set(names)
        if not selected:continue
        need(selected==targets,'HOUSEKEEPER_STAGE_ACTIVATION_TARGETS')
        matched.update(targets)
        refs={names[n]['candidate_image'] for n in targets}
        need(len(refs)==1,'HOUSEKEEPER_STAGE_ACTIVATION_REFERENCE')
        ref=next(iter(refs));repo=engine.repo_of(ref)
        need(repo in config['enabled'] and all(belongs(role,repo,n) for n in targets),
             'HOUSEKEEPER_STAGE_ENROLLMENT_REQUIRED')
        candidate=engine.resolve(images,ref);baseline=stage_consumers(images,rows,repo)
        for n in targets:
            p=names[n];old=p['old_image_id']
            need(n in rows and rows[n]['State']['Running'] and baseline.get(n)=={'container_id':p['old_container_id'],'image_id':old}
                 and candidate==p['candidate_image_id'] and engine.repo_of(p['rollback_image'])==repo
                 and engine.resolve(images,p['rollback_image'])==old,'HOUSEKEEPER_STAGE_ACTIVATION_IDENTITY')
        doc=receipts.get(key)
        changed=any(names[n]['old_image_id']!=candidate for n in targets)
        if not changed:
            need(doc is None,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
            continue
        need(doc is not None and doc['reference']==ref and set(doc['targets'])==targets
             and doc['baseline']==baseline,'HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION')
        need(not any(other!=key and engine.repo_of(d['reference'])==repo for other,d in receipts.items()),
             'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
        need(stage_discard_intent(base,doc) is None,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
        if doc['schema']==2:
            need(engine.digest(config)==doc['config_sha256'],'HOUSEKEEPER_STAGE_CONFIG_DRIFT')
            stage_displacement_inventory(doc,images,rows,pulled=True)
    need(matched==set(names),'HOUSEKEEPER_STAGE_ACTIVATION_TARGETS')


def admission_context():
    manifest=engine.safe_json(manifest_path());config=engine.safe_json(CONFIG)
    role=validate_config(config,manifest);host=config['host']
    need(os.geteuid()==0 and socket.gethostname()==host,'HOUSEKEEPER_HOST_SCOPE')
    need(config['mode']=='enforce','HOUSEKEEPER_ADMISSION_ENFORCE_REQUIRED')
    return role,host,config


def admission_intent(role,host,config,revision,targets,baseline, *, owner=None):
    need(config['mode']=='enforce' and config['role']==role and config['host']==host,'HOUSEKEEPER_ADMISSION_ENFORCE_REQUIRED')
    need(isinstance(revision,str) and re.fullmatch('[a-f0-9]{40}',revision),'HOUSEKEEPER_ADMISSION_REVISION')
    need(isinstance(targets,list) and targets and all(isinstance(t,list) and len(t)==5 and all(isinstance(v,str) for v in t) for t in targets),'HOUSEKEEPER_ADMISSION_TARGETS')
    names={t[0] for t in targets}
    need(len(names)==len(targets) and isinstance(baseline,dict) and set(baseline)==names,'HOUSEKEEPER_ADMISSION_BASELINE')
    for name,project,svc,ref,repo in targets:
        b=baseline[name]
        need(repo in AUTO_COORDINATED[role] and repo in config['enabled'] and belongs(role,repo,name)
             and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref)
             and set(b)=={'container_id','image','revision','image_id','compose_sha256'}
             and engine.HEX.fullmatch(b['container_id']) and engine.ID.fullmatch(b['image_id'])
             and engine.HEX.fullmatch(b['compose_sha256']) and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',b['image']),
             'HOUSEKEEPER_ADMISSION_BASELINE')
    intent={'role':role,'host':host,'revision':revision,'targets':targets,'baseline':baseline,'config_sha256':engine.digest(config)}
    if any(t[:3]==['zoeskoul-payment','zoeskoul-payment','payment'] for t in targets):
        need(isinstance(owner,dict) and owner.get('kind')=='payment-release','HOUSEKEEPER_PAYMENT_ADMISSION_OWNER_REQUIRED')
    if 'zoeskoul-learning-runner-1' in names:
        need(isinstance(owner,dict) and owner.get('kind')=='learning-release','HOUSEKEEPER_LEARNING_ADMISSION_OWNER_REQUIRED')
    if isinstance(owner,dict) and owner.get('kind')=='learning-release':
        need(role=='infra' and set(owner)=={'kind','plan_sha256'} and engine.HEX.fullmatch(owner['plan_sha256'])
             and len(targets)==1 and targets[0][:3]==['zoeskoul-learning-runner-1','zoeskoul-learning','runner']
             and targets[0][4]==PREFIX+'zoeskoul-runner','HOUSEKEEPER_LEARNING_ADMISSION_OWNER')
        intent['owner']=owner
    elif isinstance(owner,dict) and owner.get('kind')=='hosting-companions':
        roster={'zoebuild-ingress-signer':PREFIX+'zoeskoul-zoebuild-ingress-signer',
                'zoebuild-hosted-renewal':PREFIX+'zoeskoul-zoebuild'}
        need(role=='web' and set(owner)=={'kind','storage_seal','plan_sha256'}
             and all(engine.HEX.fullmatch(owner[k]) for k in ('storage_seal','plan_sha256'))
             and all(project=='zoebuild-web' and name==project+'-'+svc+'-1' and roster.get(svc)==repo
                     for name,project,svc,ref,repo in targets),'HOUSEKEEPER_COMPANION_SCOPE')
        intent['owner']=owner
    elif isinstance(owner,dict) and owner.get('kind')=='payment-release':
        need(role=='web' and set(owner)=={'kind','plan_sha256','system_id','platform_generation','merchant_generation'}
             and engine.HEX.fullmatch(owner['plan_sha256']) and re.fullmatch('[1-9][0-9]{8,19}',owner['system_id'])
             and all(type(owner[k]) is int and owner[k]>0 for k in ('platform_generation','merchant_generation'))
             and len(targets)==1 and targets[0][:3]==['zoeskoul-payment','zoeskoul-payment','payment']
             and targets[0][4]==PREFIX+'zoeskoul-payment','HOUSEKEEPER_PAYMENT_ADMISSION_OWNER')
        intent['owner']=owner
    elif owner is not None:
        need(role=='web' and isinstance(owner,dict) and set(owner)=={'kind','route','manifest_sha256','plan_sha256','services','prior_state_sha256','prior_history_sha256'}
             and owner['kind']=='mail-activate' and re.fullmatch('[a-f0-9]{32}',owner['route'])
             and all(engine.HEX.fullmatch(owner[k]) for k in ('manifest_sha256','plan_sha256','prior_state_sha256','prior_history_sha256'))
             and isinstance(owner['services'],list) and owner['services']==sorted(set(owner['services']))
             and 'zoemail' in owner['services'] and set(owner['services'])<={'zoemail','zoemail-sync','zoemail-archive','zoemail-projection','zoemail-dns','zoemail-transactional','zoemail-marketing','clamd','listmonk'},
             'HOUSEKEEPER_MAIL_ADMISSION_OWNER')
        project='zoemail-'+owner['route']
        wanted={project+'-'+svc+'-1' for svc in owner['services'] if svc.startswith('zoemail')}
        need(names==wanted and all(t[1]==project and t[0]==project+'-'+t[2]+'-1' and t[4]==MAIL for t in targets)
             and len({t[3] for t in targets})==1,'HOUSEKEEPER_MAIL_ADMISSION_SCOPE')
        intent['owner']=owner
    return intent


def admission_baseline_check(doc,images,rows):
    for name,b in doc['intent']['baseline'].items():
        row=rows.get(name)
        need(row is not None and row['Id']==b['container_id'] and row['Image']==b['image_id']
             and row['State']['Running'] and engine.resolve(images,b['image'])==b['image_id'],
             'HOUSEKEEPER_ADMISSION_BASELINE_DRIFT')
    for repo,f in doc['families'].items():
        actual={n:r['Id'] for n,r in rows.items() if r['Image'] in {i['Id'] for i in images if repo in image_repos(i)}}
        need(actual==f['review']['live_containers'],'HOUSEKEEPER_ADMISSION_CONSUMER_DRIFT')


def admission_inventory(doc,images, *, pulled=False, restore=False):
    """Check the exact allowed image set, never count tags or remote digests as IDs."""
    for repo,f in doc['families'].items():
        original={r['image_id'] for r in f['review']['images']}
        retire={r['image_id'] for r in f['projection']['evict_before_pull']}
        local={i['Id'] for i in images if repo in image_repos(i)}
        refs=set(f['projection']['requested'].values())
        candidates={i['Id'] for i in images if refs.intersection(i.get('RepoDigests') or [])}
        if restore:
            need(candidates<=original and original-retire<=local<=original,'HOUSEKEEPER_ADMISSION_RESTORE_CANDIDATE_PRESENT')
        elif pulled:
            slots_by_track=[[engine.resolve(images,i) if '@' in i else i for i in slots] for slots in f['projection']['track_slots'].values()]
            need(all(len(set(slots))==len(slots) for slots in slots_by_track),'HOUSEKEEPER_ADMISSION_CANDIDATE_ALIASES_CURRENT')
            expected={i for slots in slots_by_track for i in slots}
            need(local==expected and not local.intersection(retire),'HOUSEKEEPER_ADMISSION_SLOT_DRIFT')
        else:
            need(original-retire<=local<=original|candidates and not (local&retire and candidates-original),
                 'HOUSEKEEPER_ADMISSION_INVENTORY_DRIFT')


def admission_projected_review(review,targets):
    projection=engine.release_slot_review(review,targets)
    need(not projection['blockers'],'HOUSEKEEPER_ADMISSION_SLOT_BLOCKED')
    ids={r['image_id'] for r in projection['evict_before_pull']}
    # Admission starts from a reconciled family. At most one previous rollback
    # per repository is displaced per transaction; multi-track bulk retirement
    # needs a separate evidence transition, never speculative deletion.
    need(family_complete(review) and len(ids)<=1 and ids<=set(review['rollback']),
         'HOUSEKEEPER_ADMISSION_RECONCILE_FIRST')
    projected=dict(review,images=[dict(r,action='eligible-after-revalidation',reasons=[]) if r['image_id'] in ids else r for r in review['images']],eligible_count=len(ids))
    return projection,projected


def admission_prepare(base,role,host,config,revision,targets,baseline,docker=engine.D, *, owner=None):
    """Caller owns deployment.lock through pull, replacement and finish.

    Persist the exact intent and displaced digest BEFORE mutation. An exact
    retry is possible only while all baseline containers remain unchanged.
    """
    require_no_native_recovery(base,role,host)
    require_admission_owner(base,role,host,owner,targets)
    intent=admission_intent(role,host,config,revision,targets,baseline,owner=owner)
    staged=stage_reservations(base,role,host)
    relevant={k:d for k,d in staged.items() if engine.repo_of(d['reference']) in {t[4] for t in targets}}
    if relevant:
        images,rows=snapshot(docker)
        report=collect(base,role,host,dict(config,mode='audit'),docker)
        need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
        for d in relevant.values():
            need(stage_discard_intent(base,d) is None,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED')
            pairs=report['families'].get(engine.repo_of(d['reference']),{}).get('track_pairs',{})
            need(engine.stage_pair_handoff(d,images,rows,pairs),'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
        for d in relevant.values():archive_stage(base,d,'canonical-pair-handoff')
    active=engine.pending_release_admission(base)
    if active is None:
        report=collect(base,role,host,dict(config,mode='audit'),docker)
        need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
        families={}
        for repo in sorted({t[4] for t in targets}):
            need(repo in report['families'],'HOUSEKEEPER_ADMISSION_FAMILY_MISSING')
            review=report['families'][repo];requested={t[0]:t[3] for t in targets if t[4]==repo}
            projection,_=admission_projected_review(review,requested)
            families[repo]={'review':review,'projection':projection}
        active={'schema':1,'intent':intent,'id':engine.digest(intent),'families':families}
        active['checksum']=engine.digest(active)
        images,rows=snapshot(docker);admission_baseline_check(active,images,rows);admission_inventory(active,images)
        # Verify all remote candidates and every displaced rollback before any mutation.
        refs={t[3] for t in targets}|{ref for f in families.values() for r in f['projection']['evict_before_pull'] for ref in r['registry_refs']}
        for ref in sorted(refs):engine.registry_digest_proof(docker,ref)
        need(collect(base,role,host,dict(config,mode='audit'),docker)==report,'HOUSEKEEPER_ADMISSION_PLAN_DRIFT')
        atomic_config(base/engine.ADMISSION_ACTIVE,active)
    else:
        need(active['intent']==intent,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
        for ref in sorted({t[3] for t in targets}):engine.registry_digest_proof(docker,ref)
    images,rows=snapshot(docker);admission_baseline_check(active,images,rows);admission_inventory(active,images)
    # A retry cannot ignore a newly introduced global recovery blocker.
    need(not collect(base,role,host,dict(config,mode='audit'),docker,reservation=active)['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    for repo,f in active['families'].items():
        retire=f['projection']['evict_before_pull']
        if not retire:continue
        item=retire[0];i=item['image_id']
        if i not in {r['Id'] for r in snapshot(docker)[0]}:continue
        def refresh():
            report=collect(base,role,host,dict(config,mode='audit'),docker,reservation=active)
            need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
            projection,review=admission_projected_review(report['families'][repo],f['projection']['requested'])
            need(projection==f['projection'],'HOUSEKEEPER_ADMISSION_PLAN_DRIFT')
            return review
        original,review=admission_projected_review(f['review'],f['projection']['requested'])
        need(original==f['projection'],'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
        need(engine.apply_platform_review(base,role,repo,review,refresh,docker)==[i],'HOUSEKEEPER_ADMISSION_EVICTION_REFUSED')
    images,rows=snapshot(docker);admission_baseline_check(active,images,rows);admission_inventory(active,images)
    need(not any(r['image_id'] in {im['Id'] for im in images} for f in active['families'].values() for r in f['projection']['evict_before_pull']),'HOUSEKEEPER_ADMISSION_SLOT_NOT_FREE')
    # Recheck capacity after eviction, before candidate pull.
    need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
    emit('HOUSEKEEPER_ADMISSION_RESERVED',active['id'])
    return active


def admission_archive(base,doc,state,journal=None):
    need(engine.pending_release_admission(base)==doc,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
    receipt={'reservation':doc,'outcome':state,'journal':journal}
    path=base/('release-admission-'+doc['id']+'-'+state+'-'+engine.digest(receipt)[:16]+'.json')
    if path.exists():need(engine.safe_json(path)==receipt,'HOUSEKEEPER_ADMISSION_ARCHIVE_DRIFT')
    else:atomic_config(path,receipt)
    (base/engine.ADMISSION_ACTIVE).unlink()
    fd=os.open(base,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
    emit('HOUSEKEEPER_ADMISSION_OUTCOME',state)


def admission_verify_pulled(base,doc,docker=engine.D):
    need(engine.pending_release_admission(base)==doc,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
    images,rows=snapshot(docker);admission_baseline_check(doc,images,rows);admission_inventory(doc,images,pulled=True)


def controller_candidate_ids(images, refs, revision, *, complete=False):
    """Resolve exact local candidate metadata, without guessing manifest IDs."""
    result={}
    for ref in sorted(refs):
        matches=[im for im in images if ref in (im.get('RepoDigests') or [])]
        need(len(matches)<=1,'HOUSEKEEPER_CONTROLLER_CANDIDATE_AMBIGUOUS')
        if not matches:
            need(not complete,'HOUSEKEEPER_CONTROLLER_CANDIDATE_MISSING')
            continue
        im=matches[0]
        need(im.get('Os')=='linux' and im.get('Architecture')=='amd64'
             and (im.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==revision,
             'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY')
        result[ref]=im['Id']
    return result


def admission_prepare_and_pull(base,role,host,config,revision,targets,baseline,docker=engine.D, *, owner=None):
    """Common rootful release adapter for an already-qualified controller.

    Caller holds the canonical deployment lock throughout admission, pull,
    its own activation/recovery and handoff. Caller supplies an independently
    reviewed immutable build and rendered Compose baseline. This function
    does not start containers, approve a release, enroll a first deployment,
    or certify a product's health, schema compatibility or drain protocol.
    A failure leaves the existing durable reservation for exact recovery.
    """
    intent=admission_intent(role,host,config,revision,targets,baseline,owner=owner)
    require_no_native_recovery(base,role,host)
    require_admission_owner(base,role,host,owner,targets)
    refs={t[3] for t in intent['targets']}

    def inspect_baseline(images,rows):
        for name,project,svc,ref,repo in targets:
            b=baseline[name];row=rows.get(name)
            need(row is not None and row['Id']==b['container_id'] and row['Image']==b['image_id']
                 and row['State']['Running'] and engine.resolve(images,b['image'])==b['image_id'],
                 'HOUSEKEEPER_CONTROLLER_BASELINE_DRIFT')
            labels=row['Config'].get('Labels') or {}
            im=next(im for im in images if im['Id']==b['image_id'])
            need(bool(project) and bool(svc) and labels.get('com.docker.compose.project')==project
                 and labels.get('com.docker.compose.service')==svc
                 and (im.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision','')==b['revision'],
                 'HOUSEKEEPER_CONTROLLER_SERVICE_IDENTITY')
            if owner is not None:
                need(labels.get('com.docker.compose.config-hash')==b['compose_sha256'],
                     'HOUSEKEEPER_CONTROLLER_COMPOSE_DRIFT')

    images,rows=snapshot(docker);inspect_baseline(images,rows)
    # Reject an already-local wrong-architecture/revision candidate before
    # displacing the original rollback. Remote metadata is checked after pull.
    controller_candidate_ids(images,refs,revision)
    doc=admission_prepare(base,role,host,config,revision,targets,baseline,docker,owner=owner)
    for ref in sorted(refs):
        need(engine.pending_release_admission(base)==doc,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
        images,rows=snapshot(docker);inspect_baseline(images,rows)
        admission_baseline_check(doc,images,rows);admission_inventory(doc,images)
        local=controller_candidate_ids(images,refs,revision)
        if ref not in local:
            # The reservation must exist before a pull, even on exact retry.
            engine.registry_digest_proof(docker,ref)
            need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
            subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
            images,rows=snapshot(docker);inspect_baseline(images,rows)
            admission_baseline_check(doc,images,rows);admission_inventory(doc,images)
            controller_candidate_ids(images,{ref},revision,complete=True)
        emit('HOUSEKEEPER_CONTROLLER_IMAGE_READY',ref)
    admission_verify_pulled(base,doc,docker)
    images,rows=snapshot(docker);inspect_baseline(images,rows)
    admission_baseline_check(doc,images,rows);admission_inventory(doc,images,pulled=True)
    return doc,controller_candidate_ids(images,refs,revision,complete=True)


# First install is a separate ownership case, not a synthetic running pair.
# The Storage journal already fences all other release writers and pins its
# pending references. Reuse it rather than inventing another reservation.
def storage_first_admission(base,role,host,config,plan,docker=engine.D):
    """Stage the genuinely new service families under a reserved Storage plan.

    Caller owns deployment.lock and has revalidated the existing local
    baseline. No starts, evictions, generic enrollment or qualification.
    A failed pull leaves the same sealed plan pending for exact retry.
    """
    need(role=='web' and config['role']==role and config['host']==host
         and config['mode']=='enforce','HOUSEKEEPER_FIRST_ENROLLMENT_SCOPE')
    state=storage_state(base,role,host)
    need(state and state['phase']=='reserved' and state['current']['mode']=='local'
         and plan['intent']=='activate' and state['intent']=='activate'
         and engine.digest(plan)==state['plan'] and plan['target']==state['pending'],
         'HOUSEKEEPER_FIRST_ENROLLMENT_RESERVATION')
    target=state['pending']['config']
    need(target==state['current']['config'] and target.get('firstAIEnrollment') is True
         and state['pending']['mode']=='remote','HOUSEKEEPER_FIRST_ENROLLMENT_SCOPE')
    roster={'zoestorage':{'zoestorage'},'zoeai':{'zoeai','interactive','generation','media','research'}}
    if 'hostingCandidate' in target:
        roster['zoehosting']={'zoehosting','zoehosting-worker'}
    local={g['spec']['name'] for g in target['local']}
    need(not local.intersection(roster),'HOUSEKEEPER_FIRST_ENROLLMENT_BASELINE')
    groups=[g for g in [target['gateway'],*target['remote']] if g['spec']['name'] in roster]
    need(len(groups)==len(roster) and {g['spec']['name'] for g in groups}==set(roster),
         'HOUSEKEEPER_FIRST_ENROLLMENT_ROSTER')
    wanted={}
    for g in groups:
        project=g['spec']['name'];repo=PREFIX+'zoeskoul-'+project;ref=g['ref']
        names=roster[project]
        need(set(g['names'])==names and len(g['names'])==len(names)
             and set(g['spec']['services'])==names
             and all(g['spec']['services'][n]['image']==ref and belongs(role,repo,project+'-'+n+'-1') for n in names)
             and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',ref)
             and re.fullmatch('[a-f0-9]{40}',g['revision']), 'HOUSEKEEPER_FIRST_ENROLLMENT_ROSTER')
        wanted[repo]=g
    need(not any(engine.repo_of(t['current']) in wanted for t in state['tracks'].values()),
         'HOUSEKEEPER_FIRST_ENROLLMENT_BASELINE')

    def inspect():
        need(storage_state(base,role,host)==state,'HOUSEKEEPER_FIRST_ENROLLMENT_DRIFT')
        require_no_native_recovery(base,role,host)
        need(engine.pending_release_admission(base) is None and not stage_reservations(base,role,host),
             'HOUSEKEEPER_FIRST_ENROLLMENT_OTHER_ADMISSION')
        # The sole global blocker permitted here is this exact Storage intent.
        # In particular, a corrupted evidence or coordinated recovery blocker
        # cannot be interpreted as first-enrollment ownership.
        report=collect(base,role,host,dict(config,mode='audit'),docker)
        reasons={r['reason'] for r in report['operation_protection']}
        need('STORAGE_TRANSITION_PENDING' in reasons and 'COORDINATED_RECOVERY_REVIEW_REQUIRED' not in reasons
             and report['execution_blocked'],'HOUSEKEEPER_FIRST_ENROLLMENT_OTHER_OPERATION')
        images,rows=snapshot(docker);result={}
        for repo,g in wanted.items():
            project=g['spec']['name'];ref=g['ref']
            family=[im for im in images if repo in image_repos(im)]
            ids={im['Id'] for im in family}
            need(not any(n==project or n.startswith(project+'-') or r['Image'] in ids
                         or (r['Config'].get('Labels') or {}).get('com.docker.compose.project')==project
                         or engine.repo_of(r['Config']['Image'])==repo for n,r in rows.items()),
                 'HOUSEKEEPER_FIRST_ENROLLMENT_CONSUMER')
            # First-install scope has no old rollback to displace. An unrelated
            # local version, cross-repository alias, or wrong metadata blocks.
            need(len(family)<=1 and all(image_repos(im)=={repo} and ref in (im.get('RepoDigests') or [])
                                        for im in family),'HOUSEKEEPER_FIRST_ENROLLMENT_SLOT')
            result.update(controller_candidate_ids(family,{ref},g['revision']))
            if family and project!='zoeai':
                proof=target['candidate' if project=='zoestorage' else 'hostingCandidate']
                labels=family[0]['Config']['Labels']
                need(proof['ref']==ref and proof['revision']==g['revision'] and family[0]['Config'].get('User')=='node'
                     and labels.get('org.zoeskoul.'+project.removeprefix('zoe')+'.protocol')=='1'
                     and labels.get('org.zoeskoul.node-base')==proof['base'],
                     'HOUSEKEEPER_FIRST_ENROLLMENT_PROTOCOL')
        return result

    inspect()
    # All manifests must resolve before any pull. Check again immediately
    # before each missing candidate, preserving the existing admission policy.
    for ref in sorted(g['ref'] for g in groups):engine.registry_digest_proof(docker,ref)
    for ref in sorted(g['ref'] for g in groups):
        if ref not in inspect():
            engine.registry_digest_proof(docker,ref)
            need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
            need(ref not in inspect(),'HOUSEKEEPER_FIRST_ENROLLMENT_DRIFT')
            subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
            need(ref in inspect(),'HOUSEKEEPER_FIRST_ENROLLMENT_PULL_RESULT')
    result=inspect()
    need(set(result)=={g['ref'] for g in groups},'HOUSEKEEPER_FIRST_ENROLLMENT_INCOMPLETE')
    return result


ACCOUNTS_DIRECT_NETWORKS = frozenset({'zoeskoul-accounts-ingress-private','zoeskoul-accounts-egress',
                                     'zoeskoul_db_private','zoeskoul-build-handoff-private'})
ACCOUNTS_DIRECT_ENV = {'NODE_ENV':'production','ZOESKOUL_ACCOUNTS_ENTRY_ENABLED':'true',
                       'ZOESKOUL_ACCOUNTS_CENTRAL_PROD':'true','ZOESKOUL_ACCOUNTS_CENTRAL_DEV':'false',
                       'ZOESKOUL_ACCOUNTS_CENTRAL_STAGING':'false','ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY':'reauthenticate',
                       'ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN':'https://zoeskoul.com',
                       'ZOESKOUL_ACCOUNTS_ORIGIN':'https://accounts.zoeskoul.com',
                       'AUTH_URL':'https://accounts.zoeskoul.com','NEXTAUTH_URL':'https://accounts.zoeskoul.com'}


def platform_projection(review,requested):
    """The approved plan binds every track, including unchanged dependencies."""
    projection,_=admission_projected_review(review,requested)
    pairs=review['track_pairs']
    need(all(len(projection['track_slots'][n])==2 and
             projection['track_slots'][n][-1]==pairs[n][0] for n in requested),
         'HOUSEKEEPER_PLATFORM_FORWARD_REQUIRED')
    return dict(review=review,projection=projection)


def platform_slot_inventory(families,images,rows,*,pulled=False,free=False):
    """Reconcile a torn remove/pull using the original sealed track assignments."""
    admission_inventory({'families':families},images,pulled=pulled)
    for repo,f in families.items():
        review=f['review'];projection=f['projection']
        need(review['repository']==repo and platform_projection(review,projection['requested'])==f,
             'HOUSEKEEPER_PLATFORM_PROJECTION_DRIFT')
        local={im['Id']:im for im in images if repo in image_repos(im)}
        actual={n:r['Id'] for n,r in rows.items() if r['Image'] in local}
        need(actual==review['live_containers'] and all(
             n in rows and rows[n]['Image']==pair[0] for n,pair in review['track_pairs'].items()),
             'HOUSEKEEPER_PLATFORM_CONSUMER_DRIFT')
        displaced={r['image_id'] for r in projection['evict_before_pull']}
        need(not free or not displaced.intersection(local),'HOUSEKEEPER_PLATFORM_SLOT_OCCUPIED')
        for r in review['images']:
            i=r['image_id']
            if i in displaced and i not in local:continue
            need(i in local and set(r['registry_refs'])==set(registry_refs(local[i],repo)),
                 'HOUSEKEEPER_PLATFORM_REFERENCE_DRIFT')
        for ref in set(projection['requested'].values()):
            found=[im for im in images if ref in (im.get('RepoDigests') or [])]
            need(len(found)<=1 and all(image_repos(im)=={repo} and im['Id'] not in review['current']
                                       for im in found),'HOUSEKEEPER_PLATFORM_ALIAS')


def platform_release_slots(base,role,host,config,revision,approval,families,storage_plan,docker=engine.D):
    """Only the pending combined admission may displace a reviewed rollback.

    The existing durable Web journal owns the exact before and after sets.
    Storage's pending seal holds the global lock across interrupted attempts.
    """
    need(role=='web' and config['mode']=='enforce' and config['role']==role and config['host']==host
         and re.fullmatch('[0-9a-f]{40}',revision) and engine.HEX.fullmatch(approval)
         and families and set(families)<=set(config['enabled']),'HOUSEKEEPER_PLATFORM_SCOPE')
    folder=base/('platform-'+revision)
    def inspect():
        engine.safe_dir(folder)
        doc=platform_head(base,role)
        need(revision==contract.RELEASE and doc and approval==doc['plan_hash']
             and doc['pending']['phase']=='admission' and not doc['done']
             and doc['plan']['slots']==families and doc['plan']['binding']['config']==engine.digest(config)
             and doc['plan']['binding']['storage']==storage_plan,'HOUSEKEEPER_PLATFORM_APPROVAL')
        state=storage_state(base,role,host)
        need(state and state['phase']=='reserved' and state['plan']==storage_plan and state['firstAdmission']
             and state['intent']=='activate' and state['current']['mode']=='local'
             and state['pending']['mode']=='remote','HOUSEKEEPER_PLATFORM_STORAGE_OWNER')
        require_no_native_recovery(base,role,host)
        need(engine.pending_release_admission(base) is None and not stage_reservations(base,role,host),
             'HOUSEKEEPER_PLATFORM_OTHER_ADMISSION')
        report=collect(base,role,host,dict(config,mode='audit'),docker)
        reasons={r['reason'] for r in report['operation_protection']}
        need(report['execution_blocked'] and 'STORAGE_TRANSITION_PENDING' in reasons
             and 'COORDINATED_RECOVERY_REVIEW_REQUIRED' not in reasons,'HOUSEKEEPER_PLATFORM_OPERATION')
        images,rows=snapshot(docker)
        platform_slot_inventory(families,images,rows)
        return report,{im['Id'] for im in images}
    inspect()
    refs=set()
    for repo,f in families.items():
        targets=f['projection']['requested']
        need(all(belongs(role,repo,n) for n in targets),'HOUSEKEEPER_PLATFORM_TARGET')
        refs.update(targets.values())
        for item in f['projection']['evict_before_pull']:refs.update(item['registry_refs'])
    for ref in sorted(refs):engine.registry_digest_proof(docker,ref)
    for repo,f in families.items():
        for item in f['projection']['evict_before_pull']:
            i=item['image_id']
            if i not in inspect()[1]:continue
            def refresh():
                review=inspect()[0]['families'][repo]
                projection,projected=admission_projected_review(review,f['projection']['requested'])
                need(projection==f['projection'],'HOUSEKEEPER_PLATFORM_SLOT_DRIFT')
                return projected
            _,original=admission_projected_review(f['review'],f['projection']['requested'])
            need(engine.apply_platform_review(base,role,repo,original,refresh,docker)==[i],
                 'HOUSEKEEPER_PLATFORM_REMOVAL_REFUSED')
    inspect()
    platform_slot_inventory(families,*snapshot(docker),free=True)


def storage_consumer_admission(base,role,host,config,plan,docker=engine.D,*,platform_slots=None):
    """Free-slot staging of existing Build/Mail consumers under Storage ownership.

    No eviction: a projection requiring displacement must be reconciled by a
    separate qualified transaction. Each inspection rechecks live identities,
    the sealed reservation and all shared repository tracks. The pending Storage
    journal pins the candidate even if a pull succeeds but its reply is lost.
    """
    need(role=='web' and config['role']==role and config['host']==host
         and config['mode']=='enforce','HOUSEKEEPER_STORAGE_CONSUMER_SCOPE')
    state=storage_state(base,role,host)
    need(state and state['phase']=='reserved' and state['current']['mode']=='local'
         and state['intent']=='activate' and plan['intent']=='activate'
         and engine.digest(plan)==state['plan'] and plan['target']==state['pending']
         and state['pending']['mode']=='remote','HOUSEKEEPER_STORAGE_CONSUMER_RESERVATION')
    target=state['pending']['config']
    need(target==state['current']['config'] and target.get('firstAIEnrollment') is True
         and state.get('firstAdmission'),'HOUSEKEEPER_STORAGE_CONSUMER_FIRST_REQUIRED')
    def roster(groups):
        result={}
        for g in groups:
            project=g['spec']['name']
            if project=='zoebuild-web':repo=PREFIX+'zoeskoul-zoebuild'
            elif re.fullmatch('zoemail-[a-f0-9]{32}',project):repo=MAIL
            else:continue
            need(repo in config['enabled'] and re.fullmatch(re.escape(repo)+r'@sha256:[a-f0-9]{64}',g['ref'])
                 and re.fullmatch('[a-f0-9]{40}',g['revision']),'HOUSEKEEPER_STORAGE_CONSUMER_SCOPE')
            for svc in g['names']:
                name=project+'-'+svc+'-1'
                need(name not in result and belongs(role,repo,name)
                     and g['spec']['services'][svc]['image']==g['ref'],'HOUSEKEEPER_STORAGE_CONSUMER_ROSTER')
                result[name]=(project,svc,repo,g['ref'],g['revision'])
        return result
    current=roster(target['local']);wanted=roster(target['remote'])
    need(current and set(current)==set(wanted)==set(state['tracks'])
         and {'zoebuild-web-'+n+'-1' for n in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority')}<=set(current),
         'HOUSEKEEPER_STORAGE_CONSUMER_ROSTER')
    refs={v[3]:v[4] for v in wanted.values()}
    need(all(refs[v[3]]==v[4] for v in wanted.values()),'HOUSEKEEPER_STORAGE_CONSUMER_REVISION')
    def inspect():
        need(storage_state(base,role,host)==state,'HOUSEKEEPER_STORAGE_CONSUMER_DRIFT')
        require_no_native_recovery(base,role,host)
        need(engine.pending_release_admission(base) is None and not stage_reservations(base,role,host),
             'HOUSEKEEPER_STORAGE_CONSUMER_OTHER_ADMISSION')
        report=collect(base,role,host,dict(config,mode='audit'),docker)
        reasons={r['reason'] for r in report['operation_protection']}
        need(report['execution_blocked'] and 'STORAGE_TRANSITION_PENDING' in reasons
             and 'COORDINATED_RECOVERY_REVIEW_REQUIRED' not in reasons,'HOUSEKEEPER_STORAGE_CONSUMER_OTHER_OPERATION')
        images,rows=snapshot(docker);byid={im['Id']:im for im in images}
        first=[g for g in [target['gateway'],*target['remote']] if g['spec']['name'] not in {v[0] for v in current.values()}]
        first_ids={}
        for g in first:
            first_ids.update(controller_candidate_ids(images,{g['ref']},g['revision'],complete=True))
        need(first_ids==state['firstAdmission'] and not any(r['Image'] in first_ids.values() for r in rows.values()),
             'HOUSEKEEPER_STORAGE_CONSUMER_FIRST_DRIFT')
        for name,(project,svc,repo,ref,rev) in current.items():
            r=rows.get(name);track=state['tracks'][name]
            need(r and r['Id']==state['instances'].get(name) and r['State']['Running']
                 and r['State'].get('Health',{}).get('Status') in (None,'healthy')
                 and r['Config']['Image']==ref and track['current']==ref and track['revision']==rev
                 and engine.resolve(images,ref)==r['Image']
                 and (byid[r['Image']]['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')==rev,
                 'HOUSEKEEPER_STORAGE_CONSUMER_BASELINE')
            labels=r['Config'].get('Labels') or {}
            need(labels.get('com.docker.compose.project')==project and labels.get('com.docker.compose.service')==svc,
                 'HOUSEKEEPER_STORAGE_CONSUMER_IDENTITY')
        result={}
        for ref,rev in refs.items():
            local=controller_candidate_ids(images,{ref},rev)
            if local:
                need(image_repos(byid[local[ref]])=={engine.repo_of(ref)},'HOUSEKEEPER_STORAGE_CONSUMER_ALIAS')
            result.update(local)
        for repo in sorted({v[2] for v in wanted.values()}):
            review=report['families'][repo]
            requested={n:v[3] for n,v in wanted.items() if v[2]==repo}
            if platform_slots is not None:
                head=platform_head(base,role)
                need(head and (head.get('pending') or {}).get('phase')=='admission'
                     and head['plan']['slots']==platform_slots and head['plan']['binding']['storage']==state['plan']
                     and head['plan']['binding']['config']==engine.digest(config),
                     'HOUSEKEEPER_STORAGE_PLATFORM_APPROVAL')
                family=platform_slots[repo]
                need(all(family['projection']['requested'].get(n)==ref for n,ref in requested.items()),
                     'HOUSEKEEPER_STORAGE_PLATFORM_TARGETS')
                platform_slot_inventory({repo:family},images,rows,free=True)
                continue
            need(not review['missing_pairs'],'HOUSEKEEPER_STORAGE_CONSUMER_PAIR')
            pairs=review['track_pairs']
            for n in requested:
                track=state['tracks'][n]
                expected=[engine.resolve(images,track[k]) for k in ('current','rollback') if track[k] is not None]
                need(pairs.get(n)==expected,'HOUSEKEEPER_STORAGE_CONSUMER_PAIR_DRIFT')
            projection=engine.release_slot_review(review,requested)
            need(projection['ready_without_eviction'],'HOUSEKEEPER_STORAGE_CONSUMER_SLOT_RECONCILIATION_REQUIRED')
            # Reject unassigned images even on retry, except this exact incoming candidate.
            allowed={i for pair in pairs.values() for i in pair}|{i for ref,i in result.items() if engine.repo_of(ref)==repo}
            need({im['Id'] for im in images if repo in image_repos(im)}==allowed,
                 'HOUSEKEEPER_STORAGE_CONSUMER_UNASSIGNED_IMAGE')
        return result
    inspect()
    for ref in sorted(refs):engine.registry_digest_proof(docker,ref)
    for ref in sorted(refs):
        if ref not in inspect():
            engine.registry_digest_proof(docker,ref)
            need(not disk_status(docker)['admission_block_recommended'],'HOUSEKEEPER_ADMISSION_DISK_PRESSURE')
            need(ref not in inspect(),'HOUSEKEEPER_STORAGE_CONSUMER_DRIFT')
            subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
            need(ref in inspect(),'HOUSEKEEPER_STORAGE_CONSUMER_PULL_RESULT')
    result=inspect()
    need(set(result)==set(refs),'HOUSEKEEPER_STORAGE_CONSUMER_INCOMPLETE')
    return result


def accounts_direct_health(row,docker=engine.D):
    """Existing central authority only. Never enable authority or change routes."""
    state=row['State'];cfg=row['Config'];labels=cfg.get('Labels') or {};hostcfg=row['HostConfig']
    need(row['Name']=='/zoeskoul-accounts' and labels.get('com.docker.compose.service')=='accounts'
         and state['Running'] and state.get('Health',{}).get('Status')=='healthy'
         and not state.get('Restarting') and not state.get('OOMKilled')
         and not hostcfg.get('Privileged') and not hostcfg.get('PortBindings')
         and hostcfg.get('RestartPolicy',{}).get('Name')=='unless-stopped'
         and set(row['NetworkSettings']['Networks'])==ACCOUNTS_DIRECT_NETWORKS
         and not any((row['NetworkSettings'].get('Ports') or {}).values()),'HOUSEKEEPER_ACCOUNTS_CENTRAL_HEALTH')
    env=cfg.get('Env') or []
    need(all([x for x in env if x.startswith(k+'=')]==[k+'='+v] for k,v in ACCOUNTS_DIRECT_ENV.items()),
         'HOUSEKEEPER_ACCOUNTS_AUTHORITY_DRIFT')
    # Probe the actual running process rather than trusting a generic Docker
    # healthcheck or a candidate that was tested with OAuth disabled.
    js="fetch('http://127.0.0.1:3005/api/health',{signal:AbortSignal.timeout(5000)}).then(async r=>{const j=await r.json();if(!r.ok||j.ok!==true||j.service!=='accounts'||j.oauthAuthority!==true||j.mode!=='central-authority-configured')process.exit(1)}).catch(()=>process.exit(1))"
    subprocess.run(docker+['exec',row['Id'],'node','-e',js],stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15,check=True)


def verify_direct_admission(base,doc,journal,docker=engine.D, *, payment=False, learning=False):
    """Verify exact replacement evidence without releasing any reservation."""
    need(engine.pending_release_admission(base)==doc,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
    intent=doc['intent'];folder=journal.parent
    need(payment or not any(t[:3]==['zoeskoul-payment','zoeskoul-payment','payment'] for t in intent['targets']),
         'HOUSEKEEPER_PAYMENT_ADMISSION_OWNER_REQUIRED')
    need(not (payment and learning) and ((payment and intent.get('owner',{}).get('kind')=='payment-release') or
         (learning and intent.get('owner',{}).get('kind')=='learning-release') or
         (not payment and not learning and 'owner' not in intent)), 'HOUSEKEEPER_ADMISSION_WRONG_CONTROLLER')
    need(learning or not any(t[0]=='zoeskoul-learning-runner-1' for t in intent['targets']),
         'HOUSEKEEPER_LEARNING_ADMISSION_OWNER_REQUIRED')
    need(folder.parent==base/'direct-rollouts' and re.fullmatch(r'fast-[a-f0-9]{9}-[a-zA-Z0-9_]+',folder.name)
         and folder.name.startswith('fast-'+intent['revision'][:9]+'-') and journal.name=='journal.json','HOUSEKEEPER_ADMISSION_JOURNAL_SCOPE')
    engine.safe_dir(folder.parent);engine.safe_dir(folder);j=engine.safe_json(journal)
    need(set(j)=={'revision','baseline','targets','events'} and all(j[k]==intent[k] for k in ('revision','baseline','targets')),'HOUSEKEEPER_ADMISSION_JOURNAL_DRIFT')
    images,rows=snapshot(docker);admission_inventory(doc,images,pulled=True)
    expected=[{'event':'prepared','service':None}]
    for name,project,svc,ref,repo in intent['targets']:
        b=intent['baseline'][name];row=rows.get(name);candidate=engine.resolve(images,ref)
        need(row is not None and row['State']['Running'] and row['Image']==candidate,'HOUSEKEEPER_ADMISSION_ACTIVATION_DRIFT')
        if candidate!=b['image_id']:
            labels=row['Config'].get('Labels') or {}
            image=next(im for im in images if im['Id']==candidate)
            need(row['Id']!=b['container_id'] and row['Config']['Image']==ref
                 and labels.get('com.docker.compose.project')==project and labels.get('com.docker.compose.service')==svc
                 and str(folder/(name+'.json')) in labels.get('com.docker.compose.project.config_files','').split(',')
                 and (image.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==intent['revision'],
                 'HOUSEKEEPER_ADMISSION_ACTIVATION_DRIFT')
            expected.append({'event':'replace-intent','service':name})
            need(engine.safe_json(folder/(name+'.json'))=={'services':{svc:{'image':ref,'pull_policy':'never'}}},'HOUSEKEEPER_ADMISSION_OVERLAY_DRIFT')
        else:need(row['Id']==b['container_id'],'HOUSEKEEPER_ADMISSION_ACTIVATION_DRIFT')
        expected.append({'event':'image-replaced','service':name})
    expected.append({'event':'images-replaced','service':None})
    need(j['events']==expected,'HOUSEKEEPER_ADMISSION_JOURNAL_INCOMPLETE')
    # Accounts must not release its reservation on image identity alone,
    # including when an operator retries final archival after a lost reply.
    if any(t[0]=='zoeskoul-accounts' for t in intent['targets']):
        need(len(intent['targets'])==1 and intent['role']=='web'
             and intent['targets'][0][2]=='accounts','HOUSEKEEPER_ACCOUNTS_DIRECT_SCOPE')
        accounts_direct_health(rows['zoeskoul-accounts'],docker)
    # Unchanged shared consumers must still retain their exact container identities.
    for repo,f in doc['families'].items():
        actual={n for n,r in rows.items() if r['Image'] in {im['Id'] for im in images if repo in image_repos(im)}}
        need(actual==set(f['review']['live_containers']),'HOUSEKEEPER_ADMISSION_CONSUMER_DRIFT')
        for name,cid in f['review']['live_containers'].items():
            if name not in intent['baseline']:need(name in rows and rows[name]['Id']==cid,'HOUSEKEEPER_ADMISSION_CONSUMER_DRIFT')
    return rows


def admission_finish(base,doc,journal,docker=engine.D):
    verify_direct_admission(base,doc,journal,docker)
    admission_archive(base,doc,'replaced',str(journal))


def mail_admission_finish(base,role,host,config,doc,docker=engine.D, *, historical=False):
    """Accept only the Mail controller's exact terminal receipt and live pair.

    Caller owns the same deployment lock. No journal rewrite or image removal.
    A failed/partial native rollout remains fenced for owning-controller review.
    """
    require_no_native_recovery(base,role,host)
    require_storage_unowned(base,role,host)
    active=engine.pending_release_admission(base)
    need((active is None if historical else active==doc),'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
    intent=doc['intent'];owner=intent.get('owner')
    need(owner is not None and intent==admission_intent(role,host,config,intent['revision'],intent['targets'],intent['baseline'],owner=owner),
         'HOUSEKEEPER_MAIL_ADMISSION_OWNER')
    folder=base/'mail'/owner['route'];engine.safe_dir(folder.parent);engine.safe_dir(folder)
    prior=engine.safe_json(folder/('admission-baseline-'+doc['id']+'.json'))
    need(set(prior)=={'schema','reservation','state','retained'} and prior['schema']==1 and prior['reservation']==doc['id']
         and engine.digest(prior['state'])==owner['prior_state_sha256'] and engine.digest(prior['retained'])==owner['prior_history_sha256'],
         'HOUSEKEEPER_MAIL_ADMISSION_BASELINE_ARCHIVE_DRIFT')
    journal=folder/'state.json';state=engine.safe_json(journal)
    plan=folder/(owner['manifest_sha256']+'.json');spec=engine.safe_json(plan)
    need(engine.digest(spec)==owner['plan_sha256'],'HOUSEKEEPER_MAIL_ADMISSION_PLAN_DRIFT')
    phases={'backup','preflight','entitlements','drain','tenant','web'}
    if 'clamd' in owner['services']:phases.add('scanner')
    if set(owner['services'])-{'zoemail','clamd'}:phases.add('workers')
    need(state.get('status')=='complete' and state.get('action')=='activate'
         and state.get('admission')==doc['id'] and state.get('route')==owner['route']
         and state.get('plan')==owner['manifest_sha256'] and state.get('revision')==intent['revision']
         and sorted(state.get('services',[]))==owner['services'] and set(state.get('phases',{}))==phases
         and all(isinstance(v,dict) and v.get('status')=='passed' for v in state['phases'].values()),
         'HOUSEKEEPER_MAIL_ADMISSION_NATIVE_INCOMPLETE')
    images,rows=snapshot(docker);admission_inventory(doc,images,pulled=True)
    targets=intent['targets'];ref=targets[0][3]
    candidate=controller_candidate_ids(images,{ref},intent['revision'],complete=True)[ref]
    need(state.get('image')==ref,'HOUSEKEEPER_MAIL_ADMISSION_NATIVE_INCOMPLETE')
    project='zoemail-'+owner['route']
    actual={n for n,r in rows.items() if (r['Config'].get('Labels') or {}).get('com.docker.compose.project')==project}
    need(actual=={project+'-'+svc+'-1' for svc in owner['services']},'HOUSEKEEPER_MAIL_ADMISSION_SCOPE')
    for svc in owner['services']:
        name=project+'-'+svc+'-1';r=rows[name];labels=r['Config'].get('Labels') or {};st=r['State']
        expected=spec['services'][svc]['image']
        need(labels.get('com.docker.compose.service')==svc
             and st['Running'] and not st.get('Restarting') and not st.get('OOMKilled')
             and st.get('Health',{}).get('Status') in ((None,'healthy') if svc=='listmonk' else ('healthy',)) and r['Config']['Image']==expected
             and engine.resolve(images,expected)==r['Image'],'HOUSEKEEPER_MAIL_ADMISSION_LIVE_DRIFT')
        if name in intent['baseline']:
            b=intent['baseline'][name]
            need(expected==ref and r['Image']==candidate and r['Id']!=b['container_id']
                 and labels.get('com.docker.compose.project.config_files')==str(plan)
                 and mail_history_pair(base,name,r,images)=={'current':ref,'rollback':b['image']},
                 'HOUSEKEEPER_MAIL_ADMISSION_PAIR_DRIFT')
    family=doc['families'][MAIL];old=family['review']['live_containers']
    actual_mail={n:r['Id'] for n,r in rows.items() if r['Image'] in {im['Id'] for im in images if MAIL in image_repos(im)}}
    need(set(actual_mail)==set(old) and all(actual_mail[n]==cid for n,cid in old.items() if n not in intent['baseline']),
         'HOUSEKEEPER_ADMISSION_CONSUMER_DRIFT')
    report=collect(base,role,host,dict(config,mode='audit'),docker,reservation=doc)
    review=report['families'][MAIL]
    expected={n:[engine.resolve(images,i) if '@' in i else i for i in pair] for n,pair in family['projection']['track_slots'].items()}
    need(not report['execution_blocked'] and family_complete(review) and review['track_pairs']==expected,
         'HOUSEKEEPER_MAIL_ADMISSION_PAIR_DRIFT')
    receipt=folder/('admission-accepted-'+doc['id']+'.json')
    evidence={'schema':1,'reservation':doc['id'],'native_state':state,
              'retained':engine.safe_json(folder/'retained.json'),'plan_sha256':owner['plan_sha256'],
              'containers':{n:{'id':rows[n]['Id'],'image':rows[n]['Image']} for n in sorted(actual)}}
    if historical:
        need(engine.safe_json(receipt)==evidence,'HOUSEKEEPER_MAIL_ADMISSION_ARCHIVE_DRIFT')
        return
    if receipt.exists() or receipt.is_symlink():need(engine.safe_json(receipt)==evidence,'HOUSEKEEPER_MAIL_ADMISSION_ARCHIVE_DRIFT')
    else:atomic_config(receipt,evidence)
    admission_archive(base,doc,'mail-accepted',str(receipt))


def mail_admission_historical(base,role,host,config,key,digest,state,docker=engine.D):
    # Verify an exact completed replay; never authorize a second activation.
    ident=state.get('admission')
    need(isinstance(ident,str) and engine.HEX.fullmatch(ident),'HOUSEKEEPER_MAIL_ADMISSION_ARCHIVE_DRIFT')
    paths=list(base.glob('release-admission-'+ident+'-mail-accepted-*.json'))
    need(len(paths)==1,'HOUSEKEEPER_MAIL_ADMISSION_ARCHIVE_DRIFT')
    receipt=engine.safe_json(paths[0]);doc=receipt['reservation'];owner=doc['intent'].get('owner',{})
    need(set(receipt)=={'reservation','outcome','journal'} and receipt['outcome']=='mail-accepted'
         and paths[0].name=='release-admission-'+ident+'-mail-accepted-'+engine.digest(receipt)[:16]+'.json'
         and doc['id']==ident==engine.digest(doc['intent']) and doc['checksum']==engine.digest({k:v for k,v in doc.items() if k!='checksum'})
         and owner.get('route')==key and owner.get('manifest_sha256')==digest
         and receipt['journal']==str(base/'mail'/key/('admission-accepted-'+ident+'.json')),
         'HOUSEKEEPER_MAIL_ADMISSION_ARCHIVE_DRIFT')
    mail_admission_finish(base,role,host,config,doc,docker,historical=True)
    emit('HOUSEKEEPER_MAIL_HISTORICAL_ACCEPTED',ident)


def admission_restore(base,doc,config,docker=engine.D):
    """Explicit abandonment before candidate residency; never delete a candidate.

    If a candidate was pulled, exact retry is required (or independently
    reviewed forward recovery). Do not restore a third local release.
    """
    need(engine.pending_release_admission(base)==doc,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
    need('owner' not in doc['intent'],'HOUSEKEEPER_ADMISSION_WRONG_CONTROLLER')
    need(doc['intent']['config_sha256']==engine.digest(config),'HOUSEKEEPER_ADMISSION_CONFIG_DRIFT')
    images,rows=snapshot(docker);admission_baseline_check(doc,images,rows);admission_inventory(doc,images,restore=True)
    for f in doc['families'].values():
        for r in f['projection']['evict_before_pull']:
            ref=r['registry_refs'][0];engine.registry_digest_proof(docker,ref)
            if not any(im['Id']==r['image_id'] and ref in (im.get('RepoDigests') or []) for im in images):
                subprocess.run(docker+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
                images,rows=snapshot(docker);need(engine.resolve(images,ref)==r['image_id'],'HOUSEKEEPER_ADMISSION_RESTORE_IDENTITY')
                admission_baseline_check(doc,images,rows);admission_inventory(doc,images,restore=True)
    for f in doc['families'].values():
        need({r['image_id'] for r in f['review']['images']}<={im['Id'] for im in images},'HOUSEKEEPER_ADMISSION_RESTORE_INCOMPLETE')
    admission_archive(base,doc,'restored')


def verified_auto_enrollment(role,config,report):
    """The operator's enforce mode covers declared coordinated families only.

    A newly present family can join without a separate enrollment review only
    when every track has live, validated deployment-controller evidence. A
    completed Mail first-release receipt can prove a one-slot track. No
    mutable tag, current-only guess, external writer, or artifact qualifies.
    The declared scope is an explicit source policy, not a GHCR-name wildcard.
    """
    if config['mode']!='enforce' or not config['enabled'] or report['execution_blocked']:
        return set()
    eligible=set()
    for repo,r in report['families'].items():
        if repo not in RETENTION_COORDINATED[role] or repo in config['enabled'] or r['missing_pairs']:
            continue
        pairs=r.get('track_pairs',{});sources=r.get('pair_sources',{})
        if not pairs or set(pairs)!=set(sources):continue
        if repo in STORAGE_RECEIPT_ONLY and set(sources.values())!={'completed-storage-release'}:continue
        if all(belongs(role,repo,name) and
               ((len(pair) in (1,2) and sources[name]=='completed-storage-release')
                or (len(pair)==2 and (sources[name]=='accepted-routine' or sources[name].startswith('completed-fast-rollout:')))
                or (repo==MAIL and len(pair) in (1,2) and re.fullmatch(r'completed-mail-release:[a-f0-9]{32}',sources[name])))
               for name,pair in pairs.items()):
            # Additional real pins or registry-unavailable images still block
            # eviction in the ordinary canonical planner; never hide them.
            eligible.add(repo)
    return eligible


def family_complete(review):
    # The cap is per logical track, not the union of independent consumers of
    # one repository. Never report a leftover unassigned local image as PASS.
    pairs=review.get('track_pairs',{})
    return (not review['missing_pairs'] and bool(pairs)
            and all(1<=len(set(p))==len(p)<=engine.POLICY['maximumSteadyStateVersions'] for p in pairs.values())
            and {x['image_id'] for x in review['images']}=={i for p in pairs.values() for i in p})



def scoped_result(report, selected, removed, deferred):
    """Report the selected enforcement scope without hiding other families."""
    families=report['families']
    selected=set(selected)
    incomplete=sorted(repo for repo in selected
                      if repo not in families or not family_complete(families[repo]))
    outside=sorted(set(families)-selected)
    complete=bool(selected) and not incomplete and not deferred and not report['execution_blocked']
    return {'status':'ENROLLED_FAMILIES_COMPLETE' if complete else 'DEFERRED',
            'removed':removed,'deferred':deferred,'all_host_services_enrolled':False,
            'selected':sorted(selected),'incomplete_selected':incomplete,
            'outside_scope':outside,
            'incomplete_outside_scope':[repo for repo in outside if not family_complete(families[repo])]}

def safe_summary(report):
    return {'role':report['role'],'execution_blocked':report['execution_blocked'],
            'families':{repo:{'versions':r['versions'],'eligible':r['eligible_count'],
            'complete':family_complete(r),'missing_pairs':r['missing_pairs'],
            'retention_blockers':[{'image_id':x['image_id'],'reasons':x['reasons']} for x in r['images']
               if x['action']=='keep' and not set(x['reasons']) <= {'active','rollback','container-reference'}]}
            for repo,r in report['families'].items()},'operation_protection':report['operation_protection'],
            'unmanaged':report['unmanaged'],'automatic_scope':sorted(RETENTION_COORDINATED[report['role']]),'all_host_services_enrolled':False}


def apply_report(base,role,host,config,report,selected,docker=engine.D):
    require_no_native_recovery(base,role,host)
    need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    removed=[]; deferred=[]
    for repo,review in report['families'].items():
        if repo not in selected or review['missing_pairs']: continue
        if not review['eligible_count']: continue
        def refresh():
            images,rows=snapshot(docker)
            routines=engine.read_routines(base,role,host)
            accepted=sorted(rid for rid,_,j in routines if j and j['status']=='passed' and j['events'] and j['events'][-1]['event']=='technical-health-passed') if role=='web' else []
            pins,reasons=operation_protection(base,role,host,images,rows,routines,
                                        retry_unverified=config['mode']=='enforce',docker=docker)
            need(not any(r['reason'] in ('COORDINATED_RECOVERY_REVIEW_REQUIRED','STORAGE_TRANSITION_PENDING') for r in reasons),'HOUSEKEEPER_OPERATION_BLOCKED')
            need(any(repo in image_repos(im) for im in images),'HOUSEKEEPER_FAMILY_DRIFT')
            fresh=review_family(base,role,host,repo,config,images,rows,pins,accepted,docker,routines=routines)
            need(not fresh['missing_pairs'],'HOUSEKEEPER_PAIR_DRIFT')
            return fresh
        for item in review['images']:
            if item['action']!='eligible-after-revalidation':continue
            # Independent exact images can be reclaimed even if a different
            # historical manifest has disappeared from the registry. Reuse
            # the canonical removal path and complete pre-removal revalidation.
            one=dict(review,images=[item],eligible_count=1)
            try:
                result=engine.apply_platform_review(base,role,repo,one,refresh,docker)
                removed.extend(result)
                if item['image_id'] not in result:
                    deferred.append({'repository':repo,'image_id':item['image_id'],'reason':'RETENTION_NONFORCE_REMOVAL_REFUSED'})
            except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
                reason=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch(r'(?:RETENTION|HOUSEKEEPER)_[A-Za-z0-9_:-]+',str(exc)) else type(exc).__name__
                deferred.append({'repository':repo,'image_id':item['image_id'],'reason':reason})
    return removed,deferred


def approve_phrase(prompt, phrase):
    print(prompt,flush=True)
    try:answer=input('Type '+phrase+' to approve, or press Enter to stop: ')
    except EOFError:answer=''
    need(answer.strip()==phrase,'HOUSEKEEPER_OPERATOR_DECLINED')


def reconcile(base,role,host,config,manifest,docker=engine.D):
    """One operator session for legacy adoption and permanent enforcement.

    Called under the same exclusive deployment lock as all other actions.
    Every mutation is bound to the immediately reviewed, fresh exact plan.
    """
    need(sys.stdin.isatty(),'HOUSEKEEPER_INTERACTIVE_TTY_REQUIRED')
    report=collect(base,role,host,config,docker)
    if report['execution_blocked']:
        reasons={r['reason'] for r in report['operation_protection']}
        need(role=='web' and 'COORDINATED_RECOVERY_REVIEW_REQUIRED' in reasons,
             'HOUSEKEEPER_OPERATION_BLOCKED')
        def fresh_retirement():
            images,rows=snapshot(docker)
            return recovery.proposal(base,role,host,images,rows,managed_repos(role))
        plan=fresh_retirement();sha=engine.digest(plan)
        emit('HOUSEKEEPER_RETIREMENT_PLAN',plan);print('HOUSEKEEPER_RETIREMENT_PLAN_SHA='+sha,flush=True)
        approve_phrase('The original V20E21 journal will remain incomplete. This abandons its historical resume path; older proved images may be recovered by their recorded immutable registry digests, not assumed local. It does not certify browser, financial, backup or webhook acceptance.',
                       'RETIRE-V20E21-LOCAL-RESIDENCY')
        emit('HOUSEKEEPER_RETIREMENT_PROOF',recovery.prove_and_record(base,plan,sha,managed_repos(role),atomic_config,fresh_retirement,docker))
        emit('HOUSEKEEPER_STATUS','HISTORICAL_LOCAL_RESIDENCY_RETIRED_NOT_CANONICAL_CLOSURE')
    enrollment=enrollment_proposal(base,role,host,config,docker)
    if enrollment['current_only_pairs'] or enrollment['current_only_artifacts']:
        sha=engine.digest(enrollment)
        emit('HOUSEKEEPER_ENROLLMENT_PLAN',enrollment);print('HOUSEKEEPER_ENROLLMENT_PLAN_SHA='+sha,flush=True)
        approve_phrase('Only the listed tracks without a proved previous release will be adopted as current-only. No rollback is guessed by age. Registry-recoverable older images may be evicted after the next exact review. Already verified pairs are preserved.',
                       'ADOPT-CURRENT-ONLY')
        config=adopt_enrollment(base,role,host,config,enrollment,sha,manifest,docker)
    report=collect(base,role,host,config,docker)
    need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
    selected={repo for repo,r in report['families'].items() if not r['missing_pairs']}
    sha=engine.digest({'report':report,'config':config})
    emit('HOUSEKEEPER_SUMMARY',safe_summary(report));print('HOUSEKEEPER_PLAN_SHA='+sha,flush=True)
    # Exact planned IDs and refs, plus actual retained identities. No secret
    # configuration is printed, and no force removal is permitted.
    emit('HOUSEKEEPER_EVICTION_REVIEW', {repo:{'tracks':r.get('track_pairs',{}),'retained':
         [i for i in r['images'] if i['action']=='keep'], 'evict_after_registry_proof':
         [i for i in r['images'] if i['action']=='eligible-after-revalidation']}
         for repo,r in report['families'].items() if repo in selected})
    external=selected-RETENTION_COORDINATED[role]
    phrase='EVICT-AND-ENABLE' if not external else 'NO-EXTERNAL-DEPLOYMENT-EVICT-AND-ENABLE'
    approve_phrase('Approve the exact listed non-force image evictions and permanent five-minute enforcement for the full listed coordinated scope (unproved pairs continue to defer). External families are one-shot only; if any are listed, confirm that no external ZileCommerce deployment is running. No container, volume, customer artifact, or journal will be deleted.',phrase)
    need(collect(base,role,host,config,docker)==report and engine.safe_json(CONFIG)==config,'HOUSEKEEPER_PLAN_DRIFT')
    removed,deferred=apply_report(base,role,host,config,report,selected,docker)
    # Enroll the reviewed canonical *scope*, not only its currently proved
    # pairs. Future accepted deployments become enforceable automatically;
    # missing pairs still fail closed per family on every scheduled run.
    enabled=sorted(AUTO_COORDINATED[role] | verified_auto_enrollment(role,dict(config,mode='enforce',enabled=sorted(AUTO_COORDINATED[role])),report))
    config.update(mode='enforce',enabled=enabled,cache=True)
    atomic_config(CONFIG,config)
    emit('HOUSEKEEPER_ENABLED',{'repositories':enabled,'cache':True})
    final=collect(base,role,host,config,docker)
    emit('HOUSEKEEPER_SUMMARY_AFTER',safe_summary(final));emit('HOUSEKEEPER_DISK_AFTER',disk_status(docker))
    result=scoped_result(final,selected,removed,deferred)
    emit('HOUSEKEEPER_RESULT',result)
    return 0 if result['status']=='ENROLLED_FAMILIES_COMPLETE' else 1


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=('plan','run','apply','enable','disable','cache','enable-cache','init-config',
                                          'retirement-plan','retire-local','enrollment-plan','adopt-current','reconcile','admission-plan','admission-status','admission-restore','admission-finish','stage-status','stage-abandon','stage-discard-candidate','stage-native-rollback-review','stage-native-recovery-plan','stage-native-recovery-reserve','stage-native-recovery-cancel','stage-native-recovery-fence','stage-native-recovery-execute','product-stage-plan','product-stage-pull'))
    parser.add_argument('--role',choices=tuple(FAMILIES))
    parser.add_argument('--plan-sha')
    parser.add_argument('--reservation-id')
    parser.add_argument('--direct-journal')
    parser.add_argument('--stage-component',choices=sorted(STAGE_KEYS))
    parser.add_argument('--stage-checksum')
    parser.add_argument('--native-run-id')
    parser.add_argument('--native-recovery-plan-sha')
    parser.add_argument('--native-recovery-intent-sha')
    parser.add_argument('--targets-json',help='Admission-plan service to immutable registry reference map')
    parser.add_argument('--product-component',choices=sorted(engine.PRODUCT_STAGE_COMPONENTS))
    parser.add_argument('--candidate-reference')
    parser.add_argument('--candidate-revision')
    parser.add_argument('--product-scope-sha')
    parser.add_argument('--cache-enabled',action='store_true')
    parser.add_argument('--abandon-historical-resume',action='store_true')
    parser.add_argument('--accept-no-verified-local-rollback',action='store_true')
    args=parser.parse_args(argv)
    product_action=args.action in ('product-stage-plan','product-stage-pull')
    need(product_action==(args.product_component is not None)==(args.candidate_reference is not None)==(args.candidate_revision is not None)
         and (args.action=='product-stage-pull')==(args.product_scope_sha is not None)
         and (args.product_scope_sha is None or bool(engine.HEX.fullmatch(args.product_scope_sha))),
         'HOUSEKEEPER_PRODUCT_STAGE_OPTION_SCOPE')
    need((args.action=='admission-plan')==(args.targets_json is not None),'HOUSEKEEPER_ADMISSION_OPTION_SCOPE')
    need((args.action in ('admission-restore','admission-finish'))==(isinstance(args.reservation_id,str) and bool(engine.HEX.fullmatch(args.reservation_id))) and (args.action=='admission-finish')==(args.direct_journal is not None),'HOUSEKEEPER_ADMISSION_RECOVERY_OPTION_SCOPE')
    need((args.action in ('stage-abandon','stage-discard-candidate','stage-native-rollback-review','stage-native-recovery-plan','stage-native-recovery-reserve'))==(args.stage_component is not None)==(args.stage_checksum is not None)
         and (args.stage_checksum is None or bool(engine.HEX.fullmatch(args.stage_checksum))),
         'HOUSEKEEPER_STAGE_OPTION_SCOPE')
    need((args.action in ('stage-native-rollback-review','stage-native-recovery-plan','stage-native-recovery-reserve'))==(args.native_run_id is not None)
         and (args.native_run_id is None or bool(engine.HEX.fullmatch(args.native_run_id))),
         'HOUSEKEEPER_NATIVE_ROLLBACK_OPTION_SCOPE')
    need((args.action=='stage-native-recovery-reserve')==(isinstance(args.native_recovery_plan_sha,str) and bool(engine.HEX.fullmatch(args.native_recovery_plan_sha)))
         and (args.action in ('stage-native-recovery-cancel','stage-native-recovery-fence','stage-native-recovery-execute'))==(isinstance(args.native_recovery_intent_sha,str) and bool(engine.HEX.fullmatch(args.native_recovery_intent_sha)))
         and (args.native_recovery_plan_sha is None or bool(engine.HEX.fullmatch(args.native_recovery_plan_sha)))
         and (args.native_recovery_intent_sha is None or bool(engine.HEX.fullmatch(args.native_recovery_intent_sha))),
         'HOUSEKEEPER_NATIVE_RECOVERY_OPTION_SCOPE')
    need(os.geteuid()==0,'HOUSEKEEPER_ROOT_REQUIRED')
    os.umask(0o077)
    # Never inherit a caller's Docker endpoint or mutable Compose routing.
    for key in ('DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH','COMPOSE_FILE','COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES'):
        os.environ.pop(key,None)
    os.environ['HOME']='/root'
    manifest=engine.safe_json(manifest_path())
    if args.action=='init-config':
        need(args.role is not None and not CONFIG.exists(),'HOUSEKEEPER_INIT_SCOPE')
        config=new_config(args.role,manifest)
        need(socket.gethostname()==config['host'],'HOUSEKEEPER_HOST_SCOPE')
        atomic_config(CONFIG,config);emit('HOUSEKEEPER_CONFIG_INITIALIZED',config);return 0
    need(args.role is None,'HOUSEKEEPER_ROLE_CONFIGURED')
    config=engine.safe_json(CONFIG)
    role=validate_config(config,manifest);host=config['host']
    need(socket.gethostname()==host,'HOUSEKEEPER_HOST_SCOPE')
    need((args.action in ('apply','enable','retire-local','adopt-current')) == (isinstance(args.plan_sha,str) and bool(engine.HEX.fullmatch(args.plan_sha))), 'HOUSEKEEPER_EXACT_PLAN_APPROVAL_REQUIRED')
    need(not args.cache_enabled or args.action=='enable','HOUSEKEEPER_CACHE_OPTION_SCOPE')
    need(args.abandon_historical_resume==(args.action=='retire-local'),'HOUSEKEEPER_EXPLICIT_HISTORICAL_RESUME_ABANDONMENT_REQUIRED')
    need(args.accept_no_verified_local_rollback==(args.action=='adopt-current'),'HOUSEKEEPER_EXPLICIT_CURRENT_ONLY_APPROVAL_REQUIRED')
    # Scheduled runs remain nonblocking. An interactive operator can wait
    # briefly for a scheduled audit without touching the lock file or owner.
    deadline=time.monotonic()+(180 if args.action=='reconcile' else 0)
    while True:
        try:fd=engine.acquire_deployment_lock(engine.BASE);break
        except BlockingIOError:
            if time.monotonic()>=deadline:
                emit('HOUSEKEEPER_STATUS','BUSY_DEFERRED');return 75
            time.sleep(2)
    try:
        config=engine.safe_json(CONFIG)
        need(validate_config(config,manifest)==role and config['host']==host,'HOUSEKEEPER_CONFIG_DRIFT')
        active_native=engine.native_recovery_intent(engine.BASE,role,host)
        peer_fence=engine.native_recovery_peer_fence(engine.BASE)
        if peer_fence is not None and args.action not in ('plan','stage-status','admission-status'):
            emit('HOUSEKEEPER_STATUS','NATIVE_PEER_FENCE_ACTIVE');return 75
        if active_native is not None and args.action not in ('plan','stage-status','stage-native-rollback-review','stage-native-recovery-plan','stage-native-recovery-reserve','stage-native-recovery-cancel','stage-native-recovery-fence','stage-native-recovery-execute','admission-status'):
            emit('HOUSEKEEPER_STATUS','NATIVE_RECOVERY_INTENT_ACTIVE');return 75
        before=disk_status();emit('HOUSEKEEPER_DISK_BEFORE',before)
        if args.action not in ('run','plan','admission-status','admission-restore','admission-finish','stage-status'):
            need(engine.pending_release_admission(engine.BASE,recovery_read=active_native is not None) is None,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
        if product_action:
            if args.action=='product-stage-plan':
                review=product_stage_plan(engine.BASE,role,host,config,args.product_component,args.candidate_reference,args.candidate_revision)
                emit('HOUSEKEEPER_PRODUCT_STAGE_PLAN',review)
                print('HOUSEKEEPER_PRODUCT_STAGE_SCOPE_SHA='+review['scope_sha256'],flush=True)
            else:
                result=product_stage_pull(engine.BASE,role,host,config,args.product_component,args.candidate_reference,args.candidate_revision,args.product_scope_sha)
                emit('HOUSEKEEPER_PRODUCT_STAGE_RESULT',result)
            return 0
        if args.action=='stage-status':
            docs=stage_reservations(engine.BASE,role,host)
            emit('HOUSEKEEPER_STAGE_RESERVATIONS',docs)
            emit('HOUSEKEEPER_NATIVE_RECOVERY_INTENT',active_native)
            emit('HOUSEKEEPER_NATIVE_RECOVERY_PEER_FENCE',peer_fence)
            emit('HOUSEKEEPER_NATIVE_RECOVERY_PEER_LINK',native_peer_link(engine.BASE,active_native) if active_native else None)
            emit('HOUSEKEEPER_STAGE_DISCARD_INTENTS',{key:i for key,doc in docs.items() if (i:=stage_discard_intent(engine.BASE,doc)) is not None});return 0
        if args.action=='stage-native-recovery-reserve':
            reserve_native_recovery(engine.BASE,role,host,args.stage_component,args.stage_checksum,args.native_run_id,args.native_recovery_plan_sha,config);return 0
        if args.action=='stage-native-recovery-execute':
            execute_native_recovery(engine.BASE,role,host,args.native_recovery_intent_sha,config);return 0
        if args.action=='stage-native-recovery-fence':
            bind_native_recovery_peer(engine.BASE,role,host,args.native_recovery_intent_sha,config);return 0
        if args.action=='stage-native-recovery-cancel':
            cancel_native_recovery(engine.BASE,role,host,args.native_recovery_intent_sha);return 0
        if args.action=='stage-native-recovery-plan':
            plan=native_recovery_plan(engine.BASE,role,host,args.stage_component,args.stage_checksum,args.native_run_id,config)
            emit('HOUSEKEEPER_NATIVE_RECOVERY_PLAN',plan);return 0
        if args.action=='stage-native-rollback-review':
            review=native_rollback_review(engine.BASE,role,host,args.stage_component,args.stage_checksum,args.native_run_id,config)
            emit('HOUSEKEEPER_NATIVE_ROLLBACK_REVIEW',review);return 0
        if args.action=='stage-discard-candidate':
            discard_stage_candidate(engine.BASE,role,host,args.stage_component,args.stage_checksum,config);return 0
        if args.action=='stage-abandon':
            abandon_stage(engine.BASE,role,host,args.stage_component,args.stage_checksum,config=config);return 0
        if args.action=='reconcile':return reconcile(engine.BASE,role,host,config,manifest)
        if args.action in ('admission-status','admission-restore','admission-finish'):
            doc=engine.pending_release_admission(engine.BASE,recovery_read=args.action=='admission-status')
            if args.action=='admission-status':
                emit('HOUSEKEEPER_ADMISSION_ACTIVE',doc);return 0
            need(doc is not None and doc['id']==args.reservation_id and doc['intent']['host']==host and doc['intent']['role']==role,'HOUSEKEEPER_ADMISSION_RECEIPT_DRIFT')
            if args.action=='admission-restore':admission_restore(engine.BASE,doc,config)
            else:admission_finish(engine.BASE,doc,Path(args.direct_journal))
            return 0
        if args.action=='admission-plan':
            review=admission_plan(engine.BASE,role,host,config,json.loads(args.targets_json))
            emit('HOUSEKEEPER_ADMISSION_PLAN',review);print('HOUSEKEEPER_ADMISSION_PLAN_SHA='+engine.digest(review),flush=True)
            emit('HOUSEKEEPER_STATUS','ADMISSION_REVIEW_ONLY');return 0
        if args.action=='disable':
            config.update(mode='audit',enabled=[],cache=False);atomic_config(CONFIG,config)
            emit('HOUSEKEEPER_STATUS','AUDIT_ONLY');return 0
        if args.action=='enable-cache':
            config['cache']=True;atomic_config(CONFIG,config)
            emit('HOUSEKEEPER_STATUS','AUTOMATIC_CACHE_ENABLED');return 0
        if args.action=='cache':
            maintain_cache(engine.BASE,role,host,before['used_percent'],explicit=True)
            emit('HOUSEKEEPER_DISK_AFTER',disk_status());emit('HOUSEKEEPER_STATUS','CACHE_ONLY_COMPLETE');return 0
        if args.action in ('retirement-plan','retire-local'):
            def fresh():
                images,rows=snapshot()
                return recovery.proposal(engine.BASE,role,host,images,rows,managed_repos(role))
            review=fresh();sha=engine.digest(review)
            emit('HOUSEKEEPER_RETIREMENT_PLAN',review);print('HOUSEKEEPER_RETIREMENT_PLAN_SHA='+sha,flush=True)
            if args.action=='retire-local':
                emit('HOUSEKEEPER_RETIREMENT_PROOF',recovery.prove_and_record(engine.BASE,review,args.plan_sha,managed_repos(role),atomic_config,fresh))
                emit('HOUSEKEEPER_STATUS','HISTORICAL_LOCAL_RESIDENCY_RETIRED_NOT_CANONICAL_CLOSURE')
            else:emit('HOUSEKEEPER_STATUS','RETIREMENT_REVIEW_ONLY')
            return 0
        if args.action in ('enrollment-plan','adopt-current'):
            review=enrollment_proposal(engine.BASE,role,host,config)
            emit('HOUSEKEEPER_ENROLLMENT_PLAN',review);print('HOUSEKEEPER_ENROLLMENT_PLAN_SHA='+engine.digest(review),flush=True)
            if args.action=='adopt-current':
                adopt_enrollment(engine.BASE,role,host,config,review,args.plan_sha,manifest)
                emit('HOUSEKEEPER_STATUS','CURRENT_ONLY_ADOPTION_COMPLETE_NO_IMAGE_DELETION')
            else:emit('HOUSEKEEPER_STATUS','ENROLLMENT_REVIEW_ONLY')
            return 0
        report=collect(engine.BASE,role,host,config)
        plan_sha=engine.digest({'report':report,'config':config})
        if args.action=='plan':emit('HOUSEKEEPER_PLAN',report)
        emit('HOUSEKEEPER_SUMMARY',safe_summary(report));print('HOUSEKEEPER_PLAN_SHA='+plan_sha,flush=True)
        if args.action=='plan' or args.action=='run' and config['mode']=='audit':
            # Cache-only scheduling is independent of image/recovery approval.
            if args.action=='run' and config['cache'] and engine.pending_release_admission(engine.BASE) is None:
                maintain_cache(engine.BASE,role,host,before['used_percent'])
                emit('HOUSEKEEPER_DISK_AFTER',disk_status())
                emit('HOUSEKEEPER_STATUS','AUDIT_ONLY_CACHE_COMPLETE');return 0
            emit('HOUSEKEEPER_STATUS','AUDIT_ONLY');return 0
        if args.action in ('apply','enable'):
            need(args.plan_sha==plan_sha,'HOUSEKEEPER_PLAN_DRIFT')
            need(not report['execution_blocked'],'HOUSEKEEPER_OPERATION_BLOCKED')
        if args.action=='run' and not report['execution_blocked']:
            docs=stage_reservations(engine.BASE,role,host)
            if docs:
                images,rows=snapshot()
                for doc in docs.values():
                    pairs=report['families'].get(engine.repo_of(doc['reference']),{}).get('track_pairs',{})
                    if stage_discard_intent(engine.BASE,doc) is None and engine.stage_pair_handoff(doc,images,rows,pairs):
                        archive_stage(engine.BASE,doc,'canonical-pair-handoff')
                        emit('HOUSEKEEPER_STAGE_HANDOFF',doc['checksum'])
        if args.action=='run':
            displacement_pending=any(d['schema']==2 for d in stage_reservations(engine.BASE,role,host).values())
            added=set() if displacement_pending else verified_auto_enrollment(role,config,report)
            if added:
                config['enabled']=sorted(set(config['enabled'])|added)
                validate_config(config,manifest);atomic_config(CONFIG,config)
                emit('HOUSEKEEPER_AUTO_ENROLLED',sorted(added))
        selected={repo for repo,r in report['families'].items() if not r['missing_pairs']} if args.action in ('apply','enable') else set(config['enabled'])
        if args.action=='enable':
            selected &= RETENTION_COORDINATED[role]
            need(bool(selected) or args.cache_enabled,'HOUSEKEEPER_NO_ENFORCEABLE_FAMILIES')
            config.update(mode='enforce',enabled=sorted(selected),cache=args.cache_enabled or config['cache'])
            atomic_config(CONFIG,config);emit('HOUSEKEEPER_ENABLED',{'repositories':sorted(selected),'cache':args.cache_enabled})
            # Configuration changes are explicit; actual mutations occur on the
            # next scheduled or manually requested `run`, under a fresh plan.
            return 0
        if report['execution_blocked']:
            removed=[];deferred=[{'reason':'HOUSEKEEPER_OPERATION_BLOCKED'}]
        else:
            removed,deferred=apply_report(engine.BASE,role,host,config,report,selected)
        if args.action=='run' and config['cache'] and engine.pending_release_admission(engine.BASE) is None:
            try:maintain_cache(engine.BASE,role,host,before['used_percent'])
            except (RuntimeError,OSError,subprocess.SubprocessError) as exc:deferred.append({'reason':'BUILD_CACHE_'+type(exc).__name__})
        final=collect(engine.BASE,role,host,config)
        emit('HOUSEKEEPER_SUMMARY_AFTER',safe_summary(final))
        emit('HOUSEKEEPER_DISK_AFTER',disk_status())
        result=scoped_result(final,selected,removed,deferred)
        emit('HOUSEKEEPER_RESULT',result)
        return 0 if result['status']=='ENROLLED_FAMILIES_COMPLETE' else 1
    finally:os.close(fd)


if __name__=='__main__':
    try:raise SystemExit(main())
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        # Do not print arbitrary exception strings (Docker/Compose output can
        # contain environment or credential values).
        reason=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch(r'(?:RETENTION|HOUSEKEEPER)_[A-Za-z0-9_:-]+',str(exc)) else type(exc).__name__
        emit('HOUSEKEEPER_ERROR',reason);raise SystemExit(1)
