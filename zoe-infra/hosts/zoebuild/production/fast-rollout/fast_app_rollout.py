#!/usr/bin/env python3
"""Reusable manual ZoeBuild image rollout, from a verified build receipt.
Uses the containing repository by default (or pass --repo). Default --plan does not replace containers.
Explicit --platform-images includes built Runner, Shared Web and signer images.
Optional accepted renderer pin transition on the ZoeBuild Runner only.
No migrations, backups, hosting transitions or automatic rollback.
Separate Accounts-only mode verifies existing central authority and CI provenance.
After replacement, run canonical rootful image retention (deferred if health or proof is missing).
"""
import argparse
import fcntl
import hashlib
import json
import re
import shlex
import subprocess
import sys
from pathlib import Path

DEPLOYMENT = Path('zoe-infra/hosts/zoebuild/production/deployment')
FAST_ROLLOUT = DEPLOYMENT.parent / 'fast-rollout'
# Exact operator-only files; never exempt the entire infrastructure directory.
OPERATOR_ONLY_PATHS = frozenset(str(FAST_ROLLOUT / name) for name in (
    'fast_app_rollout.py', 'fast_app_rollout_test.py',
    'fast_hosting_upgrade.py', 'fast_hosting_upgrade_test.py', 'README.md',
)) | frozenset('zoe-infra/production/'+name for name in (
    'image_retention.py','housekeeper.py','housekeeper_test.py','housekeeper_recovery.py','HOUSEKEEPER.md',
))


def default_repo():
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / FAST_ROLLOUT / here.name) == here and (parent / DEPLOYMENT).is_dir():
            return parent
    return Path.cwd()


def application_paths(paths):
    return [path for path in paths if path not in OPERATOR_ONLY_PATHS]

SERVICES = ('zoebuild-private-authority', 'zoebuild', 'zoebuild-generation-worker')
SHA = re.compile(r'[0-9a-f]{40}')

REMOTE = r'''

import copy,fcntl,hashlib,json,os,pwd,re,socket,stat,subprocess,sys,tempfile
from pathlib import Path
host,mode,rev,targets_raw,expected_raw,platform,renderer_raw=sys.argv[1:]
targets=json.loads(targets_raw)
renderer=json.loads(renderer_raw)
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
need(mode in ('inspect','deploy') and os.geteuid()==0 and socket.gethostname()==host,'HOST_IDENTITY')
need(re.fullmatch(r'[0-9a-f]{40}',rev) and platform in ('0','1','accounts') and targets,'CANDIDATE_SCOPE')
accounts=platform=='accounts'
need((not accounts and all(t[0]!='zoeskoul-accounts' for t in targets)) or
     (accounts and len(targets)==1 and targets[0][0]=='zoeskoul-accounts' and targets[0][2]=='accounts'
      and targets[0][4]=='ghcr.io/jhector1/zoeskoul-accounts' and not renderer),'ACCOUNTS_DIRECT_SCOPE')
os.umask(0o077)
base=Path('/var/lib/zoebuild-deploy')
need(base.is_dir() and not base.is_symlink() and base.stat().st_uid==0 and not base.stat().st_mode&0o077,'DEPLOYMENT_DIRECTORY')
lock=os.fdopen(os.open(base/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600),'r+')
ls=os.fstat(lock.fileno());need(stat.S_ISREG(ls.st_mode) and ls.st_uid==0 and not ls.st_mode&0o077,'DEPLOYMENT_LOCK')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
for k in ('DOCKER_HOST','DOCKER_CONTEXT','COMPOSE_FILE','COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES'):os.environ.pop(k,None)
os.environ['COMPOSE_REMOVE_ORPHANS']='false'
def out(cmd,timeout=60,cwd=None):return subprocess.check_output(cmd,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=timeout,text=True,cwd=cwd)
def run(cmd,timeout=300,cwd=None):subprocess.run(cmd,stdin=subprocess.DEVNULL,check=True,timeout=timeout,cwd=cwd)
def inspect(kind,name):return json.loads(out(D+[kind,'inspect',name]))[0]
def config(cmd,svc,wd):
    services=json.loads(out(cmd+['--profile','*','config','--format','json'],cwd=wd))['services']
    need(svc in services,'COMPOSE_SERVICE_MISSING:'+svc)
    return services[svc]
def digest(value):return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
RENDERER_KEY='ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID'
RUNNER_NAME='zoebuild-runner-runner-1'
RENDERER_REPO='ghcr.io/jhector1/zoeskoul-zoebuild-thumbnail-renderer'
def check_pin(row,key,value):
    need([v for v in row['Config']['Env'] if v.startswith(key+'=')]==[key+'='+value],'RENDERER_LIVE_ENV:'+key)
def verify_renderer(row,before):
    need(platform=='1' and len(targets)==1 and targets[0][:3]==[RUNNER_NAME,'zoebuild-runner','runner'],'RENDERER_SCOPE')
    need(set(renderer)=={'image_id','source_sha256','seccomp_sha256'} and re.fullmatch(r'sha256:[0-9a-f]{64}',renderer['image_id']) and all(re.fullmatch(r'[0-9a-f]{64}',renderer[k]) for k in ('source_sha256','seccomp_sha256')),'RENDERER_REQUEST')
    new=renderer['image_id'];directory=base/'renderer-acceptance';path=directory/(new[7:]+'.json')
    st=directory.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'RENDERER_RECEIPT_DIRECTORY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1 and not st.st_mode&0o077 and 0<st.st_size<=8192,'RENDERER_RECEIPT_FILE')
        raw=f.read(8193);end=os.fstat(f.fileno());need(len(raw)==st.st_size and (st.st_size,st.st_mtime_ns,st.st_ctime_ns)==(end.st_size,end.st_mtime_ns,end.st_ctime_ns),'RENDERER_RECEIPT_CHANGED')
    receipt=json.loads(raw);old=receipt['previous_image_id'];ref=RENDERER_REPO+'@'+new
    need(set(receipt)=={'schema','revision','reference','image_id','previous_image_id','runner_container_id','source_sha256','seccomp_sha256','engine_version','uid','fixtures','accepted_at_unix'} and receipt['schema']==1 and receipt['revision']==rev and receipt['reference']==ref and receipt['runner_container_id']==row['Id'] and receipt['uid']==1001 and receipt['engine_version']=='29.5.3' and receipt['fixtures']==['normal','missing-image','wrong-css','script-error'] and type(receipt['accepted_at_unix']) is int and all(receipt[k]==renderer[k] for k in renderer) and re.fullmatch(r'sha256:[0-9a-f]{64}',old) and old!=new,'RENDERER_RECEIPT_BINDING')
    need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy','RENDERER_RUNNER_HEALTH')
    for k,v in ((RENDERER_KEY,old),('RUNNER_EXECUTION_POOL','zoebuild'),('ZOEBUILD_PROJECT_THUMBNAILS_ENABLED','true')):
        check_pin(row,k,v);need(before.get('environment',{}).get(k)==v,'RENDERER_COMPOSE_ENV:'+k)
    user=pwd.getpwnam('zoebuild-exec');need(user.pw_uid==1001,'RENDERER_EXECUTOR_UID')
    rd=['/usr/sbin/runuser','-u',user.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','XDG_RUNTIME_DIR=/run/user/1001','/usr/bin/docker','--host','unix:///run/user/1001/docker.sock']
    sec=json.loads(out(rd+['info','--format','{{json .SecurityOptions}}']));need(any(x.split(',')[0]=='name=rootless' for x in sec),'RENDERER_EXECUTOR_NOT_ROOTLESS')
    engine=json.loads(out(rd+['version','--format','{{json .Server}}']));need(engine['Version']==receipt['engine_version'] and engine['Arch']=='amd64','RENDERER_ENGINE_DRIFT')
    for key,identity in ((old,old),(ref,new),(new,new)):
        im=json.loads(out(rd+['image','inspect',key]))[0];need(im['Id']==identity and im['Os']=='linux' and im['Architecture']=='amd64','RENDERER_IMAGE_IDENTITY')
        if identity==new:
            cfg=im['Config'];labels=cfg.get('Labels') or {}
            need(ref in (im.get('RepoDigests') or []) and labels.get('org.opencontainers.image.revision')==rev and labels.get('com.zoeskoul.thumbnail-renderer.version')=='18' and cfg.get('User')=='1000:1000' and cfg.get('Entrypoint')==['python','-I','-u','/opt/zoe-thumbnail/render.py'] and not cfg.get('Volumes') and not cfg.get('ExposedPorts'),'RENDERER_IMAGE_CONTRACT')
    print('DIRECT_RENDERER_ACCEPTANCE=PASS PREVIOUS='+old+' CANDIDATE='+new,flush=True)
    return {'previous':old,'candidate':new,'receipt_sha256':hashlib.sha256(raw).hexdigest()}
if accounts:
    sys.path.insert(0,'/usr/local/lib/zoe-housekeeper')
    import housekeeper as admission
    role,admission_host,admission_config=admission.admission_context()
    need(role=='web' and admission_host==host,'HOUSEKEEPER_ACCOUNTS_DIRECT_SCOPE')
    # Inspect the actual live central authority even when only planning.
    # A separately staged reservation is not silently converted to a direct one.
    admission.require_no_native_recovery(base,role,host)
    need(not any(admission.engine.repo_of(x['reference'])==targets[0][4]
                 for x in admission.stage_reservations(base,role,host).values()),'ACCOUNTS_STAGED_RECOVERY_REQUIRED')
rows={};baseline={};renderer_evidence=None
for name,project,s,ref,repo in targets:
    need(name not in rows and re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',ref),'TARGET_SCOPE')
    r=inspect('container',name);l=r['Config']['Labels']
    need(r['Name']=='/'+name and l['com.docker.compose.project']==project and l['com.docker.compose.service']==s,'SERVICE_SCOPE:'+name)
    wd=l['com.docker.compose.project.working_dir']
    def paths(k):return [str((Path(wd)/f).resolve()) for f in l.get(k,'').split(',') if f.strip() and f!='<no value>']
    files=paths('com.docker.compose.project.config_files');envfiles=paths('com.docker.compose.project.environment_file')
    need(Path(wd).is_absolute() and Path(wd).is_dir() and files and all(Path(f).is_file() for f in files+envfiles),'COMPOSE_PATH:'+name)
    cmd=D+['compose','--project-name',project,'--project-directory',wd]
    for f in envfiles:cmd+=['--env-file',f]
    for f in files:cmd+=['-f',f]
    im=inspect('image',r['Image']);refs=sorted(set(x for x in (im.get('RepoDigests') or []) if re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',x)))
    live=r['Config']['Image'];same=repo+'@'+r['Image'];oldref=live if live in refs else same if same in refs else refs[0] if len(refs)==1 else None
    need(oldref is not None and inspect('image',oldref)['Id']==r['Image'],'LIVE_IMAGE_IDENTITY:'+name)
    live_rev=(im['Config'].get('Labels') or {}).get('org.opencontainers.image.revision','')
    before=config(cmd,s,wd)
    need(inspect('image',before['image'])['Id']==r['Image'],'COMPOSE_BASELINE_IMAGE:'+name)
    if accounts:
        admission.accounts_direct_health(r,D)
        # Compose itself owns the live config hash. Refuse if files, env or
        # interpolation no longer reproduce the already-running service.
        live_hash=l.get('com.docker.compose.config-hash','')
        rendered_hash=out(cmd+['--profile','*','config','--hash',s],cwd=wd).split()
        need(re.fullmatch(r'[0-9a-f]{64}',live_hash) and rendered_hash==[s,live_hash],
             'ACCOUNTS_COMPOSE_BASELINE_HASH')
        need(all(before.get('environment',{}).get(k)==v for k,v in admission.ACCOUNTS_DIRECT_ENV.items()),
             'ACCOUNTS_RENDERED_AUTHORITY_DRIFT')
        need(before.get('container_name')==name and not before.get('ports')
             and not before.get('build') and not before.get('privileged') and not before.get('network_mode'),
             'ACCOUNTS_COMPOSE_SCOPE')
    if renderer:
        need(name==RUNNER_NAME and live_rev!=rev,'RENDERER_REQUIRES_FORWARD_RUNNER_REPLACEMENT')
        renderer_evidence=verify_renderer(r,before)
    baseline[name]={'container_id':r['Id'],'image':oldref,'revision':live_rev,'image_id':r['Image'],'compose_sha256':digest(before)}
    rows[name]=(s,ref,wd,cmd,before)
if mode=='inspect':
    print('DIRECT_BASELINE_JSON='+json.dumps(baseline,separators=(',',':')),flush=True)
    sys.exit(0)
need(baseline==json.loads(expected_raw),'LIVE_BASELINE_CHANGED_REPLAN')
# The host-local canonical transaction uses the lock already owned above.
# Missing or older admission code fails closed, never silently pulls a third image.
sys.path.insert(0,'/usr/local/lib/zoe-housekeeper')
import housekeeper as admission
role,admission_host,admission_config=admission.admission_context()
need(admission_host==host,'HOUSEKEEPER_ADMISSION_HOST_DRIFT')
reservation,ids=admission.admission_prepare_and_pull(base,role,host,admission_config,rev,targets,baseline,D)
if accounts:
    # Existing canonical schema fingerprint implementation, executed without
    # networking or mounted secrets on the two exact local immutable images.
    sys.path.insert(0,'/usr/local/lib/zoe-housekeeper/deployment')
    from application_update import schema_hash
    from types import SimpleNamespace
    name=targets[0][0];ref=targets[0][3]
    old_hash=schema_hash(SimpleNamespace(D=D),baseline[name]['image'])
    new_hash=schema_hash(SimpleNamespace(D=D),ref)
    need(re.fullmatch(r'[0-9a-f]{64}',old_hash) and old_hash==new_hash,'ACCOUNTS_IMAGE_SCHEMA_CHANGED')
for ref in sorted(ids):print('DIRECT_IMAGE_READY='+ref,flush=True)
folder=base/'direct-rollouts';folder.mkdir(mode=0o700,exist_ok=True)
need(folder.is_dir() and not folder.is_symlink() and folder.stat().st_uid==0 and not folder.stat().st_mode&0o077,'ROLLOUT_DIRECTORY')
work=Path(tempfile.mkdtemp(prefix='fast-'+rev[:9]+'-',dir=folder))
plans={}
for name,(s,ref,wd,cmd,before) in rows.items():
    if baseline[name]['image_id']==ids[ref]:continue
    overlay=work/(name+'.json');overlay.write_text(json.dumps({'services':{s:{'image':ref,'pull_policy':'never'}}}))
    wanted=copy.deepcopy(before);wanted.update(image=ref,pull_policy='never')
    plan_cmd=cmd
    if renderer:
        need(name==RUNNER_NAME and renderer_evidence is not None,'RENDERER_SCOPE')
        pin=work/(name+'-renderer.json');pin.write_text(json.dumps({'services':{s:{'environment':{RENDERER_KEY:renderer['image_id']}}}}))
        wanted['environment'][RENDERER_KEY]=renderer['image_id']
        plan_cmd=cmd+['-f',str(pin)]
        # Keep the canonical image-only overlay and journal contract intact.
        evidence=work/'renderer-transition.json'
        with evidence.open('w') as f:json.dump(renderer_evidence,f,sort_keys=True);f.flush();os.fsync(f.fileno())
    plan_cmd=plan_cmd+['-f',str(overlay)]
    after=config(plan_cmd,s,wd)
    need(after==wanted,'UNEXPECTED_COMPOSE_DELTA:'+name)
    plans[name]=plan_cmd
# Durable image replacement evidence, not a coordinated release activation receipt.
state={'revision':rev,'baseline':baseline,'targets':targets,'events':[]}
def record(event,name=None):
    state['events'].append({'event':event,'service':name})
    temp=work/'journal.tmp'
    with temp.open('w') as f:json.dump(state,f,sort_keys=True);f.flush();os.fsync(f.fileno())
    os.replace(temp,work/'journal.json')
    fd=os.open(work,os.O_RDONLY);os.fsync(fd);os.close(fd)
record('prepared');print('DIRECT_IMAGE_JOURNAL='+str(work/'journal.json'),flush=True)
for name,(s,ref,wd,cmd,before) in rows.items():
    need(inspect('container',name)['Id']==baseline[name]['container_id'],'CONTAINER_CHANGED:'+name)
    need(config(cmd,s,wd)==before,'COMPOSE_BASELINE_CHANGED:'+name)
    if name in plans:
        record('replace-intent',name);print('DIRECT_REPLACE='+name,flush=True)
        flags=['up','-d','--no-deps','--no-build','--pull','never','--force-recreate']
        if accounts:flags+=['--wait','--wait-timeout','240']
        run(plans[name]+flags+[s],cwd=wd)
    else:print('DIRECT_ALREADY_CURRENT='+name,flush=True)
    x=inspect('container',name)
    need(x['Image']==ids[ref],'DIRECT_IMAGE_MISMATCH:'+name)
    if accounts:
        admission.accounts_direct_health(x,D)
        need(config(plans.get(name,cmd),s,wd)==(dict(before,image=ref,pull_policy='never') if name in plans else before),
             'ACCOUNTS_COMPOSE_REPLACEMENT_DRIFT')
    if renderer:
        check_pin(x,RENDERER_KEY,renderer['image_id']);check_pin(x,'RUNNER_EXECUTION_POOL','zoebuild');check_pin(x,'ZOEBUILD_PROJECT_THUMBNAILS_ENABLED','true')
        print('DIRECT_RENDERER_PIN=PASS IMAGE_ID='+renderer['image_id'],flush=True)
    record('image-replaced',name)
# Observe health without blocking subsequent service replacements on application workloads.
for name,(_,ref,_,_,_) in rows.items():
    x=inspect('container',name);need(x['Image']==ids[ref],'FINAL_IMAGE_MISMATCH:'+name)
    if renderer:check_pin(x,RENDERER_KEY,renderer['image_id'])
    state_row=x['State'];print('DIRECT_SERVICE_STATUS='+name+' RUNNING='+str(state_row['Running'])+' HEALTH='+state_row.get('Health',{}).get('Status','none')+' IMAGE='+x['Image'],flush=True)
record('images-replaced')
admission.admission_finish(base,reservation,work/'journal.json',D)
print('DIRECT_HOST_IMAGE_REPLACEMENT=PASS HEALTH_ACCEPTANCE='+('ACCOUNTS_CENTRAL_PROBE_PASS' if accounts else 'NOT_RUN'),flush=True)
'''


def need(ok, message):
    if not ok:
        raise RuntimeError(message)


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root, text=True).strip()


def ancestor(root, before, after):
    need(subprocess.run(['git', 'merge-base', '--is-ancestor', before, after], cwd=root).returncode == 0,
         'NOT_FORWARD_RELEASE:'+before+':'+after)


def build_receipt(state, rev, release, platform=False):
    raw = (state/(rev+'.json')).read_bytes()
    r = json.loads(raw)
    c = json.loads((state/(rev+'.candidate-manifest.json')).read_bytes())
    need(r.get('revision') == rev and r.get('branch') == 'main' and r.get('phase') == 'built'
         and release.RUN.fullmatch(str(r.get('run_id'))) is not None, 'BUILD_RECEIPT_MISMATCH')
    repos = {'app_image': release.IMAGE, 'signer_image': release.SIGNER_IMAGE,
             'web_image': release.WEB_IMAGE, 'runner_image': release.RUNNER_IMAGE,
             'hosted_runtime_image': release.HOSTED_RUNTIME_IMAGE}
    images = {}
    for key, repo in repos.items():
        ref = r.get(key)
        if key != 'app_image':
            enabled = r.get('with_'+key[:-6], False)
            need(type(enabled) is bool and enabled == bool(ref), 'BUILD_COMPONENT_RECEIPT_MISMATCH:'+key)
            need(platform or not enabled, 'NOT_APPLICATION_ONLY:'+key)
            if not enabled:continue
        need(isinstance(ref,str) and re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',ref), 'IMAGE_DIGEST_INVALID:'+key)
        images[key] = ref
    expected = release.candidate_manifest(rev, 'main', r['run_id'], images, hashlib.sha256(raw).hexdigest())
    need(c == expected, 'CANDIDATE_MANIFEST_MISMATCH')
    return images if platform else images['app_image']


def rollout_targets(images, release):
    # Image/service membership is canonical in release_build; host-local Compose names
    # and execution order are explicit here. The occupied runtime is never a target.
    result = {'infra': [], 'web': []}
    def add(role, name, project, svc, key, canonical_svc=None):
        if key not in images:return
        need((canonical_svc or svc) in release.RELEASE_SERVICES[key], 'RELEASE_SERVICE_SCOPE:'+svc)
        ref=images[key];result[role].append([name,project,svc,ref,ref.split('@')[0]])
    add('infra','zoebuild-runner-runner-1','zoebuild-runner','runner','runner_image')
    add('web','zoeskoul-web','web','web','web_image','zoeskoul-web')
    add('web','zoebuild-web-zoebuild-ingress-signer-1','zoebuild-web','zoebuild-ingress-signer','signer_image')
    for svc in SERVICES:
        add('web','zoebuild-web-'+svc+'-1','zoebuild-web',svc,'app_image')
    return {role:targets for role,targets in result.items() if targets}


def parse_baseline(raw, targets):
    lines = [line[len('DIRECT_BASELINE_JSON='):] for line in raw.decode('utf-8').splitlines()
             if line.startswith('DIRECT_BASELINE_JSON=')]
    need(len(lines) == 1, 'LIVE_BASELINE_OUTPUT_INVALID')
    rows = json.loads(lines[0]); repos = {t[0]:t[4] for t in targets}
    need(set(rows) == set(repos), 'LIVE_BASELINE_SERVICE_SCOPE')
    for name,row in rows.items():
        need(set(row) == {'container_id','image','revision','image_id','compose_sha256'}
             and re.fullmatch(r'[0-9a-f]{64}',row['container_id'])
             and re.fullmatch(r'sha256:[0-9a-f]{64}',row['image_id'])
             and re.fullmatch(re.escape(repos[name])+r'@sha256:[0-9a-f]{64}',row['image'])
             and re.fullmatch(r'[0-9a-f]{64}',row['compose_sha256']), 'LIVE_BASELINE_IDENTITY_INVALID')
    return rows


def validate_baseline(root, rows, rev, ref, app):
    need(all(isinstance(row['revision'],str) and SHA.fullmatch(row['revision']) for row in rows.values()), 'LIVE_REVISION_INVALID')
    previous = {(row['revision'], row['image']) for row in rows.values() if row['image'] != ref}
    need(len(previous) <= 1, 'MULTIPLE_PREVIOUS_IMAGES_REQUIRE_REVIEW')
    for row in rows.values():
        need((row['revision'] == rev) == (row['image'] == ref), 'REVISION_DIGEST_CONFLICT')
    if not previous:
        return
    oldrev, _ = next(iter(previous))
    ancestor(root, oldrev, rev)
    paths = git(root,'diff','--name-only','--no-renames','-z',oldrev,rev).split('\0')
    app.validate_source(oldrev,rev,application_paths([path for path in paths if path]))
    before = app.git_migration_inventory(root,oldrev)
    after = app.git_migration_inventory(root,rev)
    need(bool(before) and before == after, 'MIGRATION_INVENTORY_CHANGED')
    need(not git(root,'diff','--name-only',oldrev,rev,'--','packages/db/prisma'), 'PRISMA_SCHEMA_CHANGED')


def post_rollout_retention(deploy, manifest, targets):
    import time
    # Health may still be starting at image replacement. Bound retries and
    # report a deferred cleanup independently of the completed rollout.
    for attempt in range(3):
        try:
            accepted=[];complete=True
            for role in ('web','infra'):
                if role not in targets and not (role=='web' and 'infra' in targets):continue
                request={'kind':'strict-platform-v1','role':role,'plan_sha256':None,'pairs':{}}
                accepted,status=deploy.retention_host(manifest,role,'auto' if role in targets else 'proof',request,accepted)
                complete=complete and status=='PASS'
            if complete:
                print('DIRECT_IMAGE_RETENTION=PASS',flush=True);return
        except (RuntimeError,OSError,ValueError,subprocess.SubprocessError) as exc:
            print('DIRECT_IMAGE_RETENTION_RETRY='+type(exc).__name__,flush=True)
        if attempt<2:time.sleep(10)
    print('DIRECT_IMAGE_RETENTION=DEFERRED DO_NOT_REPLAY_ACTIVATION=YES',flush=True)


def renderer_request(root, rev, image_id):
    need(re.fullmatch(r'sha256:[0-9a-f]{64}',image_id) is not None,'RENDERER_IMAGE_ID_INVALID')
    def source(path):return subprocess.check_output(['git','show',rev+':'+path],cwd=root)
    script=source('apps/runner/thumbnail-renderer/render.py')
    profile=source('apps/runner/src/services/build/thumbnailSeccompProfile.ts').decode('utf-8')
    match=re.search(r'^export const THUMBNAIL_SECCOMP_PROFILE = (".*");$',profile,re.M)
    need(match is not None,'RENDERER_SECCOMP_SOURCE_INVALID')
    return {'image_id':image_id,'source_sha256':hashlib.sha256(script).hexdigest(),
            'seccomp_sha256':hashlib.sha256(json.loads(match.group(1)).encode()).hexdigest()}


def accounts_plan(root,rev,receipt,baseline,app):
    """Conservative independent Accounts source scope; no cross-product changes."""
    name='zoeskoul-accounts';b=baseline[name];ref=receipt['image'];old=b['revision']
    need(SHA.fullmatch(old) and old!=rev and b['image']!=ref,'ACCOUNTS_FORWARD_RELEASE_REQUIRED')
    ancestor(root,old,rev)
    paths=[v for v in git(root,'diff','--name-only','--no-renames','-z',old,rev).split('\0') if v]
    # Shared DB, auth, payment and infrastructure changes need coordinated
    # release qualification, not a direct Accounts-only restart.
    changes=application_paths(paths)
    need(bool(changes) and all(v.startswith('apps/accounts/') for v in changes),
         'ACCOUNTS_INDEPENDENT_SOURCE_SCOPE')
    before=app.git_migration_inventory(root,old);after=app.git_migration_inventory(root,rev)
    need(bool(before) and before==after and not git(root,'diff','--name-only',old,rev,'--','packages/db/prisma'),
         'ACCOUNTS_MIGRATION_INVENTORY_CHANGED')
    return {'schema':1,'kind':'accounts-existing-central-image-only','revision':rev,'build':receipt,
            'baseline':baseline,'source_paths':changes,'migration_inventory_sha256':hashlib.sha256(json.dumps(before,sort_keys=True,separators=(',',':')).encode()).hexdigest()}


def accounts_rollout(root,rev,args,deploy,app,release):
    need(not args.platform_images and not args.renderer_image_id and not git(root,'status','--porcelain'),
         'ACCOUNTS_INDEPENDENT_SCOPE')
    need(release.RUN.fullmatch(args.accounts_run_id),'ACCOUNTS_BUILD_IDENTITY')
    c=release.Commands(root);receipt=release.confirm_accounts_candidate(c,rev,args.accounts_run_id)
    m=deploy.manifest(root/DEPLOYMENT/'release-v1.json');name='zoeskoul-accounts'
    # The operator supplies the existing project identity; the host checks it
    # against the actual running Accounts container, never adopts a guess.
    targets=[[name,args.accounts_project,'accounts',receipt['image'],release.ACCOUNTS_IMAGE]]
    def command(mode,baseline):
        return 'sudo /usr/bin/python3 -I -B -c '+shlex.quote(REMOTE)+' '+ ' '.join(map(shlex.quote,
          [m['HOSTS']['web'][1],mode,rev,json.dumps(targets,separators=(',',':')),
           json.dumps(baseline,separators=(',',':')),'accounts','{}']))
    baseline=parse_baseline(deploy.ssh(m,'web',command('inspect',{}),timeout=120,capture=True),targets)
    plan=dict(accounts_plan(root,rev,receipt,baseline,app),targets=targets)
    approval=hashlib.sha256(json.dumps(plan,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    print('ACCOUNTS_DIRECT_PLAN_SHA='+approval,flush=True)
    print('ACCOUNTS_DIRECT_PLAN='+json.dumps(plan,sort_keys=True,separators=(',',':')),flush=True)
    if not args.deploy:
        print('ACCOUNTS_DIRECT_PLAN=PASS PRODUCTION_MUTATION=NO',flush=True);return
    need(args.approve_accounts_plan==approval,'ACCOUNTS_EXACT_PLAN_APPROVAL_REQUIRED')
    need(release.confirm_accounts_candidate(c,rev,args.accounts_run_id)==receipt and not git(root,'status','--porcelain'),
         'ACCOUNTS_BUILD_EVIDENCE_DRIFT')
    deploy.ssh(m,'web',command('deploy',baseline),timeout=3600)
    print('ACCOUNTS_DIRECT_ROLLOUT=PASS CENTRAL_HEALTH=PASS DATABASE_MIGRATION=NOT_RUN',flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument('--plan', action='store_true', help='Inspect and validate only (default)')
    mode.add_argument('--deploy', action='store_true', help='Pull if missing and replace selected services')
    p.add_argument('--platform-images', action='store_true', help='Replace all built platform images, excluding hosted runtime; no workload gates or backup')
    p.add_argument('--renderer-image-id', help='Accepted rootless renderer local image ID; requires a new Runner image in the platform receipt')
    p.add_argument('--repo', type=Path, default=default_repo(), help='Repository directory (default: containing repository or current directory)')
    p.add_argument('--revision', default='HEAD', help='Built main commit (default: HEAD)')
    p.add_argument('--accounts-run-id',help='Existing-central Accounts only: exact successful main CI run')
    p.add_argument('--accounts-project',help='Existing Accounts Compose project from live inspection')
    p.add_argument('--approve-accounts-plan',help='Exact Accounts plan SHA from read-only review')
    args = p.parse_args()
    need((args.accounts_project is not None)==(args.accounts_run_id is not None)
         and (args.accounts_project is None or re.fullmatch('[a-z0-9][a-z0-9_-]*',args.accounts_project)),
         'ACCOUNTS_DIRECT_PROJECT_REQUIRED')
    need((args.approve_accounts_plan is not None)==(args.accounts_run_id is not None and args.deploy)
         and (args.approve_accounts_plan is None or re.fullmatch('[a-f0-9]{64}',args.approve_accounts_plan)),
         'ACCOUNTS_EXACT_PLAN_APPROVAL_REQUIRED')
    root = Path(git(args.repo.resolve(),'rev-parse','--show-toplevel'))
    d = root/DEPLOYMENT
    need(d.is_dir(), 'ZOEBUILD_DEPLOYMENT_DIRECTORY_MISSING')
    sys.path.insert(0,str(d))
    import deploy
    import application_update as app
    import release_build as release
    need(git(root,'branch','--show-current') == 'main', 'MAIN_BRANCH_REQUIRED')
    rev = git(root,'rev-parse','--verify','--end-of-options',args.revision+'^{commit}')
    need(SHA.fullmatch(rev) is not None,'REVISION_INVALID')
    ancestor(root,rev,'HEAD')
    if args.accounts_run_id is not None:
        return accounts_rollout(root,rev,args,deploy,app,release)
    common = Path(git(root,'rev-parse','--git-common-dir'))
    if not common.is_absolute():common = root/common
    state = common/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink(),'BUILD_RECEIPT_DIRECTORY_MISSING')
    # Same local receipt lock as release_build.py, held through the rollout.
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        receipt = build_receipt(state,rev,release,args.platform_images)
        images = receipt if args.platform_images else {'app_image':receipt}
        targets = rollout_targets(images,release)
        renderer={}
        if args.renderer_image_id:
            need(args.platform_images and 'runner_image' in images,'RENDERER_REQUIRES_RUNNER_BUILD')
            renderer=renderer_request(root,rev,args.renderer_image_id)
        m = deploy.manifest(d/'release-v1.json')
        def command(role, operation, baseline):
            return 'sudo /usr/bin/python3 -I -B -c '+shlex.quote(REMOTE)+' '+ ' '.join(map(shlex.quote,
                [m['HOSTS'][role][1],operation,rev,json.dumps(targets[role],separators=(',',':')),
                 json.dumps(baseline,separators=(',',':')), '1' if args.platform_images else '0',
                 json.dumps(renderer if role=='infra' else {},separators=(',',':'))]))
        print('IMAGE_BUILD_RECEIPT=PASS RELEASE_SHA='+rev,flush=True)
        if 'hosted_runtime_image' in images:print('HOSTED_RUNTIME_CANDIDATE=NOT_ACTIVATED',flush=True)
        baselines={}
        for role,scope in targets.items():
            baselines[role]=parse_baseline(deploy.ssh(m,role,command(role,'inspect',{}),timeout=120,capture=True),scope)
        if not args.platform_images:
            validate_baseline(root,baselines['web'],rev,images['app_image'],app)
            print('SOURCE_SCOPE=APP_ONLY MIGRATION_DELTA=NONE',flush=True)
        if renderer:print('DIRECT_RENDERER_SCOPE='+renderer['image_id'],flush=True)
        print('DIRECT_IMAGE_SCOPE='+json.dumps({role:[t[0] for t in scope] for role,scope in targets.items()}),flush=True)
        print('WORKLOAD_CHECKS=SKIPPED DATABASE_BACKUP=NOT_RUN DATABASE_MIGRATION=NOT_RUN',flush=True)
        if not args.deploy:
            print('DIRECT_IMAGE_PLAN=PASS PRODUCTION_MUTATION=NO',flush=True)
            return
        for role,rows in baselines.items():
            deploy.ssh(m,role,command(role,'deploy',rows),timeout=3600)
        print('DIRECT_IMAGE_ROLLOUT=PASS HOSTING_AND_RENEWAL_NOT_REPLACED=YES HEALTH_ACCEPTANCE=NOT_RUN',flush=True)
        # Separate host-lock acquisition after replacement; never prune while the
        # rollout itself owns deployment.lock. Do not replay successful activation.
        post_rollout_retention(deploy,m,targets)



if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as e:
        print('DIRECT_IMAGE_ROLLOUT=BLOCKED_OR_INCOMPLETE '+str(e),file=sys.stderr)
        print('No automatic rollback or replay. Inspect service health before retrying.',file=sys.stderr)
        sys.exit(1)
