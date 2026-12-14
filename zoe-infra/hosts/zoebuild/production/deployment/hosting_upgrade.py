"""Fenced V1 hosting-controller upgrade. Never called directly by CLI.
The old controller and original config are retained. No customer resources,
application databases, or Docker volumes are modified. A failed or interrupted
switch preserves its journal and requires the coordinator to reconcile it.
"""
import hashlib, json, os, pathlib, pwd, re, shutil, stat, subprocess, tarfile, tempfile, time
import activation
P=pathlib.Path
POLICY=P('/etc/zoebuild-hosting/runtime.json')
UNIT=P('/etc/systemd/system/zoebuild-committed-gateway.service')
SERVICE='zoebuild-committed-gateway.service'

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(x):return hashlib.sha256(x).hexdigest()
def sync_dir(p):
    fd=os.open(p,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def safe_file(p,owners):
    s=p.lstat();need(stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_uid in owners and not s.st_mode&0o022 and s.st_nlink==1,'HOSTING_UPGRADE_FILE_SCOPE:'+p.name);return s

def changes(details,policy,unit,auth):
    """Exact old hashes and exactly the intended text substitutions."""
    need(sha(policy)==details['old_policy_sha256'] and sha(unit)==details['gateway_unit_sha256'] and sha(auth)==details['authorized_keys_sha256'],'HOSTING_UPGRADE_CONFIG_DRIFT')
    old=details['old_controller'];new=details['new_controller']
    need(old!=new and all(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',p) for p in (old,new)),'HOSTING_UPGRADE_CONTROLLER_SCOPE')
    oldp=json.loads(policy);newp=details['candidate_policy'];need(set(oldp)==set(newp) and oldp['image']==details['old_runtime'] and newp['image']==details['new_runtime'] and {k:v for k,v in oldp.items() if k not in ('image','revision')}=={k:v for k,v in newp.items() if k not in ('image','revision')},'HOSTING_UPGRADE_POLICY_SCOPE')
    u=unit.decode('utf-8');w='WorkingDirectory='+old+'\n';x='ExecStart=/usr/bin/python3 -B '+old+'/production_gateway.py\n';need(u.count(w)==1 and u.count(x)==1,'HOSTING_UPGRADE_UNIT_SCOPE')
    u=u.replace(w,'WorkingDirectory='+new+'\n').replace(x,x.replace(old,new)).encode()
    a=auth.decode('utf-8');cmd=f'command="/usr/bin/python3 -B {old}/production_hosted_control.py --ssh"';lines=[v for v in a.splitlines() if v.strip() and not v.lstrip().startswith('#')];need(len(lines)==1 and a.count(cmd)==1 and cmd in lines[0] and bool(re.search(r'(?:^|,)restrict(?:,|\s)',lines[0])),'HOSTING_UPGRADE_SSH_SCOPE')
    a=a.replace(cmd,cmd.replace(old,new)).encode()
    need(sha(u)==details['candidate_gateway_unit_sha256'] and sha(a)==details['candidate_authorized_keys_sha256'],'HOSTING_UPGRADE_CANDIDATE_HASH')
    return {'policy':(json.dumps(newp,sort_keys=True,indent=2)+'\n').encode(),'unit':u,'authorized_keys':a}

def bundle_files(bundle,m,details):
    need(sha(bundle.read_bytes())==m['BUNDLE_SHA'],'HOSTING_UPGRADE_BUNDLE_PIN')
    pins=details['controller_pins'];need(len(pins)==14,'HOSTING_UPGRADE_PIN_COUNT')
    with tarfile.open(bundle,'r:gz') as t:
        items=t.getmembers();need(len(items)==16 and {x.name for x in items}==set(pins)|{'CONTROLLER.sha256','install-hosting.sh'} and all(x.isfile() for x in items),'HOSTING_UPGRADE_BUNDLE_SCOPE')
        manifest=t.extractfile('CONTROLLER.sha256').read();need(details['new_controller']=='/opt/zoebuild-hosting-'+sha(manifest)[:16],'HOSTING_UPGRADE_DIRECTORY_PIN')
        files={}
        for n,h in pins.items():
            need(re.fullmatch(r'controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',n),'HOSTING_UPGRADE_BUNDLE_NAME')
            raw=t.extractfile(n).read();need(sha(raw)==h,'HOSTING_UPGRADE_SOURCE_PIN');files[P(n).name]=raw
        need(manifest==''.join(f'{h}  {n}\n' for n,h in sorted(pins.items())).encode(),'HOSTING_UPGRADE_MANIFEST_PIN')
    return files

def verify_controller(target,files):
    s=target.lstat();need(stat.S_ISDIR(s.st_mode) and not target.is_symlink() and s.st_uid==0 and not s.st_mode&0o022,'HOSTING_UPGRADE_DIRECTORY_UNSAFE')
    need({p.name for p in target.iterdir()}==set(files),'HOSTING_UPGRADE_DIRECTORY_CONTENTS')
    for n,raw in files.items():safe_file(target/n,(0,));need((target/n).read_bytes()==raw,'HOSTING_UPGRADE_CONTROLLER_DRIFT')

def install_controller(target,files):
    if os.path.lexists(target):verify_controller(target,files);return
    need(target.parent==P('/opt') and re.fullmatch(r'zoebuild-hosting-[a-f0-9]{16}',target.name),'HOSTING_UPGRADE_DIRECTORY_SCOPE')
    with tempfile.TemporaryDirectory(prefix='.zb-hosting-stage-',dir='/opt') as tmp:
        q=P(tmp)/'controller';q.mkdir(mode=0o755);os.chmod(q,0o755)
        for n,raw in files.items():
            fd=os.open(q/n,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
            with os.fdopen(fd,'wb') as f:os.fchmod(f.fileno(),0o644);f.write(raw);f.flush();os.fsync(f.fileno())
        sync_dir(q);need(not os.path.lexists(target),'HOSTING_UPGRADE_DIRECTORY_RACE');os.rename(q,target);sync_dir(target.parent)
    verify_controller(target,files)

def replace_exact(p,old,new,owners):
    s=safe_file(p,owners);need(p.read_bytes()==old,'HOSTING_UPGRADE_FILE_DRIFT:'+p.name)
    fd,tmp=tempfile.mkstemp(prefix='.zb-hosting-',dir=p.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchown(f.fileno(),s.st_uid,s.st_gid);os.fchmod(f.fileno(),stat.S_IMODE(s.st_mode));f.write(new);f.flush();os.fsync(f.fileno())
        safe_file(p,owners);need(p.read_bytes()==old,'HOSTING_UPGRADE_FILE_DRIFT:'+p.name);os.replace(tmp,p);sync_dir(p.parent)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    need(p.read_bytes()==new,'HOSTING_UPGRADE_FILE_POSTCONDITION')

def assert_empty(c,m):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_UPGRADE_EXECUTOR_OCCUPIED')
    projects=P(p.pw_dir)/'.zoeskoul/production-publish-v1/projects';need(not projects.is_symlink() and (not projects.exists() or (projects.is_dir() and not any(projects.iterdir()))),'HOSTING_UPGRADE_PROJECTS_OCCUPIED')
    return p,d

def gateway_ready(c,m,details):
    need(c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value'])==details['new_controller'] and c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_UPGRADE_GATEWAY_IDENTITY')
    listeners=c.out(['/usr/bin/ss','-H','-ltn','sport = :33109']).splitlines();need(len(listeners)==1 and len(listeners[0].split())>=5 and listeners[0].split()[3]=='127.0.0.1:33109','HOSTING_UPGRADE_GATEWAY_LISTENER')
    status=c.out(['/usr/bin/curl','-sS','--max-time','5','-o','/dev/null','-w','%{http_code}','-H','Host: not-published.'+m['HOSTING_DOMAIN'],'http://127.0.0.1:33109/']);need(status=='404','HOSTING_UPGRADE_GATEWAY_UNPUBLISHED_DENIAL')

def switch(c,m,plan,run_dir,assert_fenced,record):
    """Actual controller switch. The coordinator must maintain a live fence on
    all callers, hold both deployment locks, and write-ahead journal each event.
    This initial V1 adapter is deliberately restricted to the empty executor.
    Resume after any partial write is review-required, not automatic.
    """
    assert_fenced();need(os.geteuid()==0 and plan['role']=='infra' and plan['release']==m['SHA'] and plan['details']['hosted_executor_empty'] is True,'HOSTING_UPGRADE_SCOPE')
    activation.safe_root(run_dir,True);details=plan['details'];p,d=assert_empty(c,m)
    fresh=activation.hosting_plan(c,m,run_dir);need(fresh==details,'HOSTING_UPGRADE_LIVE_PLAN_DRIFT')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';paths={'policy':POLICY,'unit':UNIT,'authorized_keys':auth};owners={'policy':(0,),'unit':(0,),'authorized_keys':(0,p.pw_uid)}
    old={}
    for k,path in paths.items():safe_file(path,owners[k]);old[k]=path.read_bytes()
    new=changes(details,old['policy'],old['unit'],old['authorized_keys']);files=bundle_files(run_dir/'hosting.tar.gz',m,details)
    target=P(details['new_controller']);work=run_dir/'hosting-upgrade-originals';need(not os.path.lexists(work),'HOSTING_UPGRADE_PRIOR_ATTEMPT_RECONCILE');work.mkdir(mode=0o700);sync_dir(run_dir)
    for k,raw in old.items():
        fd=os.open(work/k,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
    sync_dir(work);record('hosting-originals-retained',{'directory':str(work),'hashes':{k:sha(raw) for k,raw in old.items()}})
    assert_fenced();record('hosting-controller-install-intent',{'target':str(target)});install_controller(target,files);record('hosting-controller-installed',{'target':str(target)})
    # Validate candidate systemd unit without touching the installed unit.
    with tempfile.TemporaryDirectory(prefix='zb-hosting-unit-',dir=run_dir) as tmp:
        q=P(tmp)/SERVICE;q.write_bytes(new['unit']);subprocess.run(['/usr/bin/systemd-analyze','verify',str(q)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
    assert_fenced();assert_empty(c,m);record('hosting-gateway-stop-intent',{'service':SERVICE});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60);need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_UPGRADE_GATEWAY_NOT_STOPPED')
    for k in ('policy','authorized_keys','unit'):
        assert_fenced();record('hosting-file-replace-intent',{'file':k,'old_sha256':sha(old[k]),'new_sha256':sha(new[k])});replace_exact(paths[k],old[k],new[k],owners[k]);record('hosting-file-replaced',{'file':k,'sha256':sha(new[k])})
    assert_fenced();assert_empty(c,m)
    # Same runtime guard as the existing installer, on the new immutable source.
    verify="import sys;sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as p;c,u=r.guard();assert not c['projects'];p.verify_image(r.docker(u.pw_uid),c['image'],c['revision'],production=True)"
    subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-B','-c',verify,str(target)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    assert_fenced();record('hosting-gateway-start-intent',{'service':SERVICE});subprocess.run(['systemctl','daemon-reload'],check=True,timeout=60);subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:gateway_ready(c,m,details);break
        except (RuntimeError,subprocess.SubprocessError,IndexError):
            need(time.monotonic()<deadline,'HOSTING_UPGRADE_GATEWAY_HEALTH_TIMEOUT');time.sleep(2)
    for k,path in paths.items():need(path.read_bytes()==new[k],'HOSTING_UPGRADE_POST_SWITCH_DRIFT')
    assert_empty(c,m);record('hosting-switch-verified',{'controller':str(target),'runtime':details['new_runtime'],'files':{k:sha(raw) for k,raw in new.items()}})
    return str(target)

def selftest():
    old='/opt/zoebuild-hosting-'+'a'*16;new='/opt/zoebuild-hosting-'+'b'*16
    p={'hostname':'infra','image':'old','revision':'old','maxCandidates':3,'publicDomain':'example.site'};po=json.dumps(p).encode();u=(f'WorkingDirectory={old}\nExecStart=/usr/bin/python3 -B {old}/production_gateway.py\n').encode();a=(f'restrict,command="/usr/bin/python3 -B {old}/production_hosted_control.py --ssh" ssh-ed25519 public-key\n').encode()
    detail={'old_controller':old,'new_controller':new,'old_policy_sha256':sha(po),'gateway_unit_sha256':sha(u),'authorized_keys_sha256':sha(a),'old_runtime':'old','new_runtime':'new','candidate_policy':dict(p,image='new',revision='new'),'candidate_gateway_unit_sha256':sha(u.replace(old.encode(),new.encode())),'candidate_authorized_keys_sha256':sha(a.replace(old.encode(),new.encode()))}
    x=changes(detail,po,u,a);assert json.loads(x['policy'])==detail['candidate_policy'] and x['unit']==u.replace(old.encode(),new.encode()) and x['authorized_keys']==a.replace(old.encode(),new.encode())
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('HOSTING_EXPECTED_REJECTION')
    for d in (dict(detail,new_controller='/tmp/evil'),dict(detail,candidate_policy=dict(detail['candidate_policy'],maxCandidates=999)),dict(detail,candidate_authorized_keys_sha256='f'*64),dict(detail,candidate_gateway_unit_sha256='f'*64),dict(detail,old_policy_sha256='f'*64)):reject(lambda:changes(d,po,u,a))
    reject(lambda:changes(detail,po,u,a+b'changed'))
    from unittest.mock import patch
    with patch('subprocess.run') as run:reject(lambda:switch(None,{}, {},P('/unused'),lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
    print('HOSTING_UPGRADE_SELF_TEST=PASS (exact policy/unit/key changes, six negative cases, fence guard; no host access)')
