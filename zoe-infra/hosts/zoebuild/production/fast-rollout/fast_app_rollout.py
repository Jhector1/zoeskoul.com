#!/usr/bin/env python3
"""Reusable manual ZoeBuild application-only rollout, from a verified build receipt.
Uses the containing repository by default (or pass --repo). Default --plan does not replace containers.
This is not a coordinated release: no migrations, Runner, signer or hosting updates.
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
import fcntl,json,os,re,shutil,socket,stat,subprocess,sys,tempfile,time
from pathlib import Path
host,mode,rev,ref,repo,expected_raw=sys.argv[1:]
need_mode = mode in ('inspect','deploy')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
need(need_mode and os.geteuid()==0 and socket.gethostname()==host,'HOST_IDENTITY')
need(re.fullmatch(r'[0-9a-f]{40}',rev) and re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',ref),'CANDIDATE_SCOPE')
os.umask(0o077)
base=Path('/var/lib/zoebuild-deploy')
need(base.is_dir() and not base.is_symlink() and base.stat().st_uid==0 and not base.stat().st_mode&0o077,'DEPLOYMENT_DIRECTORY')
lock=os.fdopen(os.open(base/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600),'r+')
ls=os.fstat(lock.fileno());need(stat.S_ISREG(ls.st_mode) and ls.st_uid==0 and not ls.st_mode&0o077,'DEPLOYMENT_LOCK')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
for k in ('DOCKER_HOST','DOCKER_CONTEXT'):os.environ.pop(k,None)
def out(cmd,timeout=60):return subprocess.check_output(cmd,stdin=subprocess.DEVNULL,timeout=timeout,text=True)
def run(cmd,timeout=300):subprocess.run(cmd,stdin=subprocess.DEVNULL,check=True,timeout=timeout)
def inspect(kind,name):return json.loads(out(D+[kind,'inspect',name]))[0]
def image(ref,revision):
    x=inspect('image',ref)
    need(ref in (x.get('RepoDigests') or []) and x['Os']=='linux' and x['Architecture']=='amd64' and (x['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')==revision,'IMAGE_IDENTITY')
    return x['Id']
services=['zoebuild-private-authority','zoebuild','zoebuild-generation-worker']
project='zoebuild-web'
def config(cmd,svc):
    # Match canonical checks.py: inspect all profiles, but activate only the named service.
    services=json.loads(out(cmd+['--profile','*','config','--format','json']))['services']
    need(svc in services,'COMPOSE_SERVICE_MISSING:'+svc)
    return services[svc]
rows={}
baseline={}
for s in services:
    name=project+'-'+s+'-1';r=inspect('container',name);l=r['Config']['Labels']
    need(l['com.docker.compose.project']==project and l['com.docker.compose.service']==s,'SERVICE_SCOPE:'+name)
    need(r['State']['Running'] and r['State'].get('Health',{}).get('Status')=='healthy','SERVICE_NOT_HEALTHY:'+name)
    wd=l['com.docker.compose.project.working_dir'];files=l['com.docker.compose.project.config_files'].split(',')
    need(Path(wd).is_absolute() and Path(wd).is_dir() and all(Path(f).is_absolute() and Path(f).is_file() for f in files),'COMPOSE_PATH:'+name)
    cmd=D+['compose','--project-name',project,'--project-directory',wd]
    for f in files:cmd+=['-f',f]
    live=r['Config']['Image']
    need(isinstance(live,str) and re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',live),'LIVE_IMAGE_NOT_PINNED:'+name)
    im=inspect('image',live)
    live_rev=(im['Config'].get('Labels') or {}).get('org.opencontainers.image.revision','')
    need(isinstance(live_rev,str) and re.fullmatch(r'[0-9a-f]{40}',live_rev),'LIVE_REVISION_INVALID:'+name)
    need(image(live,live_rev)==r['Image'],'LIVE_IMAGE_IDENTITY:'+name)
    baseline[s]={'container_id':r['Id'],'image':live,'revision':live_rev,'image_id':r['Image']}
    need(config(cmd,s)['image']==live,'COMPOSE_BASELINE_IMAGE:'+name)
    rows[s]=(name,r,cmd)
if mode=='inspect':
    print('DIRECT_BASELINE_JSON='+json.dumps(baseline,separators=(',',':')),flush=True)
    sys.exit(0)
need(baseline==json.loads(expected_raw),'LIVE_BASELINE_CHANGED_REPLAN')
try:newid=image(ref,rev)
except subprocess.CalledProcessError:
    need(shutil.disk_usage(out(D+['info','--format','{{.DockerRootDir}}']).strip()).free>=5*1024**3,'INSUFFICIENT_DOCKER_FREE_SPACE')
    run(D+['pull','--platform','linux/amd64',ref],1200);newid=image(ref,rev)
print('APP_IMAGE=PASS '+ref,flush=True)
folder=base/'direct-rollouts';folder.mkdir(mode=0o700,exist_ok=True)
need(folder.is_dir() and not folder.is_symlink() and folder.stat().st_uid==0 and not folder.stat().st_mode&0o077,'ROLLOUT_DIRECTORY')
work=None
plans={}
for s,(name,r,cmd) in rows.items():
    before=config(cmd,s)
    need(before['image']==baseline[s]['image'],'COMPOSE_BASELINE_IMAGE:'+name)
    if r['Image']==newid:continue
    if work is None:work=Path(tempfile.mkdtemp(prefix='app-'+rev[:9]+'-',dir=folder))
    overlay=work/(s+'.json');overlay.write_text(json.dumps({'services':{s:{'image':ref,'pull_policy':'never'}}}))
    after=config(cmd+['-f',str(overlay)],s)
    need(after['image']==ref and after.get('pull_policy')=='never','CANDIDATE_IMAGE:'+name)
    need({k:v for k,v in before.items() if k not in ('image','pull_policy')}=={k:v for k,v in after.items() if k not in ('image','pull_policy')},'UNEXPECTED_COMPOSE_DELTA:'+name)
    plans[s]=cmd+['-f',str(overlay)]
if plans:
    path=work/'platform-before-app.dump'
    with path.open('xb') as f:
        subprocess.run(D+['exec','-u','postgres','zoeskoul-postgres17','pg_dump','-Fc','-d','zoeskoul'],stdout=f,stdin=subprocess.DEVNULL,check=True,timeout=1800);f.flush();os.fsync(f.fileno())
    need(path.stat().st_size>0,'DATABASE_BACKUP_EMPTY')
    with path.open('rb') as f:subprocess.run(D+['exec','-i','-u','postgres','zoeskoul-postgres17','pg_restore','-l'],stdin=f,stdout=subprocess.DEVNULL,check=True,timeout=120)
    print('DATABASE_BACKUP=PASS '+str(path),flush=True)
for s,(name,r,cmd) in rows.items():
    need(inspect('container',name)['Id']==r['Id'],'CONTAINER_CHANGED:'+name)
    if s in plans:need(config(cmd,s)['image']==baseline[s]['image'],'COMPOSE_BASELINE_CHANGED:'+name)
    if s in plans:
        print('DIRECT_REPLACE='+name,flush=True)
        run(plans[s]+['up','-d','--no-deps','--no-build','--pull','never','--force-recreate',s])
    else:print('DIRECT_ALREADY_CURRENT='+name,flush=True)
    for _ in range(90):
        x=inspect('container',name);state=x['State']
        if x['Image']==newid and state['Running'] and state.get('Health',{}).get('Status')=='healthy':break
        time.sleep(2)
    else:raise RuntimeError('DIRECT_SERVICE_UNHEALTHY:'+name)
    print('DIRECT_SERVICE_READY='+name+' HEALTH=healthy IMAGE='+x['Image'],flush=True)
for s,(name,_,_) in rows.items():
    x=inspect('container',name);need(x['Image']==newid and x['State']['Running'] and x['State'].get('Health',{}).get('Status')=='healthy','FINAL_SERVICE_HEALTH:'+name)
print('DIRECT_APP_ROLLOUT=PASS RUNNER_SIGNER_HOSTING_UNCHANGED=YES',flush=True)
'''


def need(ok, message):
    if not ok:
        raise RuntimeError(message)


def git(root, *args):
    return subprocess.check_output(['git', *args], cwd=root, text=True).strip()


def ancestor(root, before, after):
    need(subprocess.run(['git', 'merge-base', '--is-ancestor', before, after], cwd=root).returncode == 0,
         'NOT_FORWARD_RELEASE:'+before+':'+after)


def build_receipt(state, rev, release):
    raw = (state/(rev+'.json')).read_bytes()
    r = json.loads(raw)
    c = json.loads((state/(rev+'.candidate-manifest.json')).read_bytes())
    ref = r.get('app_image')
    need(isinstance(ref, str) and re.fullmatch(re.escape(release.IMAGE)+r'@sha256:[0-9a-f]{64}', ref),
         'APP_IMAGE_DIGEST_INVALID')
    need(r.get('revision') == rev and r.get('branch') == 'main' and r.get('phase') == 'built'
         and release.RUN.fullmatch(str(r.get('run_id'))) is not None, 'BUILD_RECEIPT_MISMATCH')
    for component in ('signer', 'web', 'runner', 'hosted_runtime'):
        need(not r.get('with_'+component) and not r.get(component+'_image'), 'NOT_APPLICATION_ONLY:'+component)
    expected = release.candidate_manifest(rev, 'main', r['run_id'], {'app_image': ref}, hashlib.sha256(raw).hexdigest())
    need(c == expected, 'CANDIDATE_MANIFEST_MISMATCH')
    return ref


def parse_baseline(raw, repo):
    lines = [line[len('DIRECT_BASELINE_JSON='):] for line in raw.decode('utf-8').splitlines()
             if line.startswith('DIRECT_BASELINE_JSON=')]
    need(len(lines) == 1, 'LIVE_BASELINE_OUTPUT_INVALID')
    rows = json.loads(lines[0])
    need(set(rows) == set(SERVICES), 'LIVE_BASELINE_SERVICE_SCOPE')
    for row in rows.values():
        need(set(row) == {'container_id','image','revision','image_id'}
             and SHA.fullmatch(row['revision']) and re.fullmatch(r'[0-9a-f]{64}',row['container_id'])
             and re.fullmatch(r'sha256:[0-9a-f]{64}',row['image_id'])
             and re.fullmatch(re.escape(repo)+r'@sha256:[0-9a-f]{64}',row['image']), 'LIVE_BASELINE_IDENTITY_INVALID')
    return rows


def validate_baseline(root, rows, rev, ref, app):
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


def main():
    p = argparse.ArgumentParser(description=__doc__)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument('--plan', action='store_true', help='Inspect and validate only (default)')
    mode.add_argument('--deploy', action='store_true', help='Pull and replace only the three app services')
    p.add_argument('--repo', type=Path, default=default_repo(), help='Repository directory (default: containing repository or current directory)')
    p.add_argument('--revision', default='HEAD', help='Built main commit (default: HEAD)')
    args = p.parse_args()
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
    common = Path(git(root,'rev-parse','--git-common-dir'))
    if not common.is_absolute():common = root/common
    state = common/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink(),'BUILD_RECEIPT_DIRECTORY_MISSING')
    # Same local receipt lock as release_build.py, held through the rollout.
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        ref = build_receipt(state,rev,release)
        m = deploy.manifest(d/'release-v1.json')
        host = m['HOSTS']['web'][1]
        def command(operation, baseline):
            return 'sudo /usr/bin/python3 -I -B -c '+shlex.quote(REMOTE)+' '+ ' '.join(map(shlex.quote,
                [host,operation,rev,ref,release.IMAGE,json.dumps(baseline,separators=(',',':'))]))
        print('APPLICATION_BUILD_RECEIPT=PASS',flush=True)
        print('RELEASE_SHA='+rev+' APP_IMAGE='+ref,flush=True)
        rows = parse_baseline(deploy.ssh(m,'web',command('inspect',{}),timeout=120,capture=True),release.IMAGE)
        validate_baseline(root,rows,rev,ref,app)
        print('SOURCE_SCOPE=APP_ONLY MIGRATION_DELTA=NONE',flush=True)
        if not args.deploy:
            print('DIRECT_APP_PLAN=PASS PRODUCTION_MUTATION=NO',flush=True)
            return
        # The remote process rechecks the exact container/image snapshot under the deployment lock.
        deploy.ssh(m,'web',command('deploy',rows),timeout=3600)


if __name__ == '__main__':
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as e:
        print('DIRECT_APP_ROLLOUT=BLOCKED_OR_INCOMPLETE '+str(e),file=sys.stderr)
        print('No automatic rollback or replay. Inspect service health before retrying.',file=sys.stderr)
        sys.exit(1)
