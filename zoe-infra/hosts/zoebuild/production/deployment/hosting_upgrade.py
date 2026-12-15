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

def admission_only_snapshot(home,uid,expected_operations=None):
    """Exact first-publication namespace evidence for a controller-only
    replacement. Existing released containers (including retained DB relays
    with immutable /code mounts), grants and pending replacements are outside
    this adapter. This function never creates a missing state directory."""
    home=P(home);need(home.is_absolute() and home.resolve(strict=True)==home and home.is_dir() and home.stat().st_uid==uid and not home.stat().st_mode&0o022,'HOSTING_ADMITTED_HOME_UNSAFE');base=home/'.zoeskoul'/'production-publish-v1';parent=base/'projects'
    def directory(path):
        st=path.lstat();need(stat.S_ISDIR(st.st_mode) and not path.is_symlink() and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700,'HOSTING_ADMITTED_ROOT_UNSAFE')
    def owned(path,limit=65536):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size<=limit,'HOSTING_ADMITTED_FILE_UNSAFE')
            raw=f.read(limit+1);need(len(raw)==st.st_size,'HOSTING_ADMITTED_FILE_DRIFT');return raw
    def unique(pairs):
        v={}
        for k,x in pairs:need(k not in v,'HOSTING_ADMITTED_JSON_DUPLICATE');v[k]=x
        return v
    for path in (home/'.zoeskoul',base,parent):
        if not os.path.lexists(path):
            need(not expected_operations,'HOSTING_ADMITTED_OPERATION_SCOPE');return {}
        directory(path)
    result={}
    fields={'admission.json','activation.lock','fenced-mode-v1','fenced-active-v1.json'}
    for project in sorted(parent.iterdir()):
        need(re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project.name),'HOSTING_ADMITTED_PROJECT_SCOPE');directory(project)
        actual={x.name for x in project.iterdir()}
        need(fields-{'activation.lock'}<=actual<=fields,'HOSTING_ADMITTED_RELEASE_OR_GRANT_PRESENT')
        raw={n:owned(project/n) for n in sorted(actual)}
        need(raw['fenced-mode-v1']==b'fenced-v1\n' and json.loads(raw['fenced-active-v1.json'],object_pairs_hook=unique)=={'version':1,'projectId':project.name,'fence':'0','intent':None,'activation':None},'HOSTING_ADMITTED_NONZERO_FENCE')
        e=json.loads(raw['admission.json'],object_pairs_hook=unique);op=e.get('operation',{})
        need(set(e)=={'host','operation','snapshotSha256','databaseRequired'} and set(op)=={'operationId','projectId','expectedGeneration','action','target'} and op['projectId']==project.name and op['expectedGeneration']=='0' and op['action']=='publish','HOSTING_ADMITTED_OPERATION_SCOPE')
        # Full schema/hostname/image validation is performed by the canonical
        # controller guard during candidate validation, not reimplemented here.
        if expected_operations is not None:need(expected_operations.get(project.name)==op['operationId'],'HOSTING_ADMITTED_REVIEWED_OPERATION_MISMATCH')
        result[project.name]={n:sha(data) for n,data in raw.items()}
    if expected_operations is not None:need(set(result)==set(expected_operations),'HOSTING_ADMITTED_REVIEWED_PROJECT_MISMATCH')
    return result


def assert_admitted_only(c,m,expected):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_ADMITTED_EXECUTOR_OCCUPIED')
    need(admission_only_snapshot(p.pw_dir,p.pw_uid)==expected,'HOSTING_ADMITTED_SNAPSHOT_DRIFT')
    return p,d


def admitted_controller_probe(p,target,policy=None):
    # The immutable candidate's canonical parser and exact pinned runtime
    # validate existing admissions without provisioning or mutating them.
    script="import sys,json;sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as core;c,u=r.guard();p=json.loads(sys.argv[2]);cfg=r.parse_config({**p,'projects':c['projects']}) if p is not None else c;d=r.docker(u.pw_uid);core.verify_image(d,c['image'],c['revision'],production=True);parent=r.Path(u.pw_dir)/'.zoeskoul'/'production-publish-v1'/'projects';r.require_resource_headroom(cfg['resourceBudget'],{k:0 for k in r.APP_RESOURCES},r.host_resources(parent if parent.is_dir() else r.Path(u.pw_dir),d),{k:0 for k in r.APP_RESOURCES})"
    subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',script,str(target),json.dumps(policy,separators=(',',':'))],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)


def admitted_only_changes(details,policy,unit,auth):
    # Reuse exact immutable controller/unit/SSH substitution checks. Only the
    # optional reviewed resource budget may be added; the current runtime
    # image/revision must remain unchanged for this controller-only operation.
    old=json.loads(policy);candidate=details['candidate_policy'];budget=candidate.get('resourceBudget')
    need(details.get('upgrade_mode')=='admission-only-controller' and details.get('old_runtime')==details.get('new_runtime')==old['image'] and {k:v for k,v in candidate.items() if k!='resourceBudget'}=={k:v for k,v in old.items() if k!='resourceBudget'},'HOSTING_ADMITTED_POLICY_SCOPE')
    need(isinstance(budget,dict) and set(budget)=={'memoryMiB','cpuMillis','pids','reserveMemoryMiB','reserveDiskMiB','reserveInodes'} and all(type(v) is int and 0<v<=2**31-1 for v in budget.values()),'HOSTING_ADMITTED_BUDGET_SHAPE')
    adjusted=changes({**details,'candidate_policy':old},policy,unit,auth)
    adjusted['policy']=(json.dumps(candidate,sort_keys=True,indent=2)+'\n').encode()
    return adjusted


def reviewed_plan(value):
    from application_update import reviewed_hosting_plan
    return reviewed_hosting_plan(value)


def old_controller_pins(path):
    s=path.lstat();need(path.resolve(strict=True)==path and path.parent==P('/opt') and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'HOSTING_ROUTINE_OLD_CONTROLLER')
    pins={}
    for f in sorted(path.iterdir()):
        need(re.fullmatch(r'[A-Za-z0-9_]+\.(?:py|mjs|ts)',f.name),'HOSTING_ROUTINE_OLD_SOURCE');safe_file(f,(0,));pins['controller/'+f.name]=sha(f.read_bytes())
    manifest=''.join(f'{h}  {n}\n' for n,h in sorted(pins.items())).encode()
    need(len(pins)==14 and path.name=='zoebuild-hosting-'+sha(manifest)[:16],'HOSTING_ROUTINE_OLD_SOURCE_PIN')
    return pins


def prepare_admitted_plan(c,m,bundle,settings):
    """Read-only live binding; identical plan required before mutation."""
    reviewed_plan(settings);p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_ADMITTED_EXECUTOR_OCCUPIED')
    snapshot=admission_only_snapshot(p.pw_dir,p.pw_uid,settings.get('pendingPublications'))
    need(not snapshot or settings.get('pendingPublications'),'HOSTING_ADMITTED_PENDING_REVIEW_REQUIRED')
    need(sha(json.dumps(snapshot,sort_keys=True,separators=(',',':')).encode())==settings['admission_snapshot_sha256'],'HOSTING_ROUTINE_SNAPSHOT_PIN')
    safe_file(bundle,(0,));need(bundle.stat().st_size<=2097152 and sha(bundle.read_bytes())==settings['bundle_sha256'],'HOSTING_ROUTINE_BUNDLE_PIN')
    with tarfile.open(bundle,'r:gz') as t:
        member=t.getmember('CONTROLLER.sha256');need(member.isfile() and member.size<4096,'HOSTING_ROUTINE_MANIFEST_SCOPE');manifest=t.extractfile(member).read()
    pins={}
    for line in manifest.decode('ascii').splitlines():
        h,n=line.split('  ');need(re.fullmatch('[a-f0-9]{64}',h) and n not in pins and re.fullmatch(r'controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',n),'HOSTING_ROUTINE_MANIFEST_SCOPE');pins[n]=h
    old=c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']);new='/opt/zoebuild-hosting-'+sha(manifest)[:16]
    need(old!=new and re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',old),'HOSTING_ROUTINE_CONTROLLER_SCOPE')
    old_pins=old_controller_pins(P(old));need(set(old_pins)==set(pins),'HOSTING_ROUTINE_CLOSURE_CHANGED')
    auth=P(p.pw_dir)/'.ssh/authorized_keys'
    for path,owners in ((POLICY,(0,)),(UNIT,(0,)),(auth,(0,p.pw_uid))):safe_file(path,owners)
    policy,unit,keys=POLICY.read_bytes(),UNIT.read_bytes(),auth.read_bytes();original=json.loads(policy)
    need(original['hostname']==m['HOSTS']['infra'][1] and original['publicDomain']==m['HOSTING_DOMAIN'],'HOSTING_ROUTINE_POLICY_IDENTITY')
    details={'upgrade_mode':'admission-only-controller','old_controller':old,'new_controller':new,'old_controller_pins':old_pins,'controller_pins':pins,'old_runtime':original['image'],'new_runtime':original['image'],'candidate_policy':dict(original,resourceBudget=settings['resourceBudget']),'old_policy_sha256':sha(policy),'gateway_unit_sha256':sha(unit),'authorized_keys_sha256':sha(keys),'candidate_gateway_unit_sha256':sha(unit.replace(old.encode(),new.encode())),'candidate_authorized_keys_sha256':sha(keys.replace(old.encode(),new.encode())),'admission_snapshot':snapshot}
    admitted_only_changes(details,policy,unit,keys);bundle_files(bundle,{**m,'BUNDLE_SHA':settings['bundle_sha256']},details)
    gateway_ready(c,m,{**details,'new_controller':old});assert_admitted_only(c,m,snapshot)
    return details


def controller_proof(c,m,details,bundle,settings,selected,check_snapshot=False):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'HOSTING_ROUTINE_UID')
    if check_snapshot:assert_admitted_only(c,m,details['admission_snapshot'])
    auth=P(p.pw_dir)/'.ssh/authorized_keys'
    for path,owners in ((POLICY,(0,)),(UNIT,(0,)),(auth,(0,p.pw_uid))):safe_file(path,owners)
    if selected:
        verify_controller(P(details['new_controller']),bundle_files(bundle,{**m,'BUNDLE_SHA':settings['bundle_sha256']},details))
        need(json.loads(POLICY.read_bytes())==details['candidate_policy'] and sha(UNIT.read_bytes())==details['candidate_gateway_unit_sha256'] and sha(auth.read_bytes())==details['candidate_authorized_keys_sha256'],'HOSTING_ROUTINE_CANDIDATE_DRIFT')
    else:
        need(old_controller_pins(P(details['old_controller']))==details['old_controller_pins'] and sha(POLICY.read_bytes())==details['old_policy_sha256'] and sha(UNIT.read_bytes())==details['gateway_unit_sha256'] and sha(auth.read_bytes())==details['authorized_keys_sha256'],'HOSTING_ROUTINE_ORIGINAL_DRIFT')
    gateway_ready(c,m,{**details,'new_controller':details['new_controller'] if selected else details['old_controller']})


def no_control_inflight(uid):
    for proc in P('/proc').iterdir():
        if not proc.name.isdigit():continue
        try:
            if proc.stat().st_uid==uid:
                args=(proc/'cmdline').read_bytes().split(b'\0')
                need(not any(x.endswith(b'/production_hosted_control.py') for x in args),'HOSTING_ADMITTED_CONTROL_IN_FLIGHT')
        except (FileNotFoundError,ProcessLookupError):pass


def restore_admitted_only(c,m,details,run_dir,bundle,settings,assert_fenced,record):
    # Explicit routine rollback only. A new grant/release or a different
    # admission prevents the old controller from being restored.
    assert_fenced();need(os.geteuid()==0,'HOSTING_ROUTINE_ROLLBACK_ROOT');p,d=assert_admitted_only(c,m,details['admission_snapshot'])
    def closed():assert_fenced();assert_admitted_only(c,m,details['admission_snapshot']);no_control_inflight(p.pw_uid)
    closed();controller_proof(c,m,details,bundle,settings,True,True)
    work=run_dir/'hosting-upgrade-originals';activation.safe_root(work,True)
    paths={'policy':POLICY,'unit':UNIT,'authorized_keys':P(p.pw_dir)/'.ssh/authorized_keys'};owners={'policy':(0,),'unit':(0,),'authorized_keys':(0,p.pw_uid)}
    original={}
    for k in paths:activation.safe_root(work/k);original[k]=(work/k).read_bytes()
    new=admitted_only_changes(details,original['policy'],original['unit'],original['authorized_keys'])
    need(old_controller_pins(P(details['old_controller']))==details['old_controller_pins'] and all(paths[k].read_bytes()==new[k] for k in paths),'HOSTING_ROUTINE_ROLLBACK_DRIFT')
    closed();record('hosting-rollback-stop-intent',{});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60);need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_UPGRADE_GATEWAY_NOT_STOPPED')
    for k in ('policy','authorized_keys','unit'):
        closed();record('hosting-rollback-file-intent',{'file':k,'sha256':sha(original[k])});replace_exact(paths[k],new[k],original[k],owners[k]);record('hosting-rollback-file-restored',{'file':k})
    closed();record('hosting-rollback-start-intent',{});subprocess.run(['systemctl','daemon-reload'],check=True,timeout=60);subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:controller_proof(c,m,details,bundle,settings,False,True);break
        except (RuntimeError,subprocess.SubprocessError,IndexError):need(time.monotonic()<deadline,'HOSTING_ROUTINE_ROLLBACK_HEALTH_TIMEOUT');time.sleep(2)
    closed();record('hosting-rollback-verified',{'controller':details['old_controller']})


def switch_admitted_only(c,m,details,run_dir,assert_fenced,record):
    """Reusable switch primitive for the routine coordinator. The
    external coordinator MUST hold both deployment locks and keep all Web
    publication callers fenced throughout. This is deliberately not a public
    CLI or a replacement for the existing durable transaction coordinator.
    On uncertainty keep original evidence and require reconciliation."""
    assert_fenced();need(os.geteuid()==0 and details.get('upgrade_mode')=='admission-only-controller','HOSTING_ADMITTED_UPGRADE_SCOPE')
    activation.safe_root(run_dir,True)
    expected=details['admission_snapshot'];p,d=assert_admitted_only(c,m,expected)
    # In addition to the caller fence, deny already-running forced commands.
    def quiescent():
        assert_fenced();assert_admitted_only(c,m,expected)
        no_control_inflight(p.pw_uid)
    quiescent()
    return switch_controller(c,m,details,run_dir,p,quiescent,record,
        admitted_only_changes,lambda target:admitted_controller_probe(p,target,details['candidate_policy']),
        lambda target:admitted_controller_probe(p,target),{'admission_snapshot':expected})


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
    def quiescent():assert_fenced();assert_empty(c,m)
    def probe(target):
        verify="import sys;sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as p;c,u=r.guard();assert not c['projects'];p.verify_image(r.docker(u.pw_uid),c['image'],c['revision'],production=True)"
        subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-B','-c',verify,str(target)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    return switch_controller(c,m,details,run_dir,p,quiescent,record,changes,lambda target:None,probe,{})


def switch_controller(c,m,details,run_dir,p,quiescent,record,policy_changes,candidate_probe,installed_probe,evidence):
    # Shared immutable installation, original retention and exact config switch.
    # Caller owns authorization, both deployment locks, and live fencing.
    auth=P(p.pw_dir)/'.ssh/authorized_keys';paths={'policy':POLICY,'unit':UNIT,'authorized_keys':auth};owners={'policy':(0,),'unit':(0,),'authorized_keys':(0,p.pw_uid)}
    need(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value'])==details['old_controller'] and c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_UPGRADE_GATEWAY_DRIFT')
    old={}
    for k,path in paths.items():safe_file(path,owners[k]);old[k]=path.read_bytes()
    new=policy_changes(details,old['policy'],old['unit'],old['authorized_keys']);files=bundle_files(run_dir/'hosting.tar.gz',m,details)
    target=P(details['new_controller']);work=run_dir/'hosting-upgrade-originals';need(not os.path.lexists(work),'HOSTING_UPGRADE_PRIOR_ATTEMPT_RECONCILE');work.mkdir(mode=0o700);sync_dir(run_dir)
    for k,raw in old.items():
        fd=os.open(work/k,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
    sync_dir(work);record('hosting-originals-retained',{'directory':str(work),'hashes':{k:sha(raw) for k,raw in old.items()},**evidence})
    quiescent();record('hosting-controller-install-intent',{'target':str(target)});install_controller(target,files);record('hosting-controller-installed',{'target':str(target)})
    candidate_probe(target);quiescent()
    # Validate candidate systemd unit without touching the installed unit.
    with tempfile.TemporaryDirectory(prefix='zb-hosting-unit-',dir=run_dir) as tmp:
        q=P(tmp)/SERVICE;q.write_bytes(new['unit']);subprocess.run(['/usr/bin/systemd-analyze','verify',str(q)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
    quiescent();record('hosting-gateway-stop-intent',{'service':SERVICE});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60);need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_UPGRADE_GATEWAY_NOT_STOPPED')
    for k in ('policy','authorized_keys','unit'):
        quiescent();record('hosting-file-replace-intent',{'file':k,'old_sha256':sha(old[k]),'new_sha256':sha(new[k])});replace_exact(paths[k],old[k],new[k],owners[k]);record('hosting-file-replaced',{'file':k,'sha256':sha(new[k])})
    quiescent();installed_probe(target)
    quiescent();record('hosting-gateway-start-intent',{'service':SERVICE});subprocess.run(['systemctl','daemon-reload'],check=True,timeout=60);subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:gateway_ready(c,m,details);break
        except (RuntimeError,subprocess.SubprocessError,IndexError):
            need(time.monotonic()<deadline,'HOSTING_UPGRADE_GATEWAY_HEALTH_TIMEOUT');time.sleep(2)
    for k,path in paths.items():need(path.read_bytes()==new[k],'HOSTING_UPGRADE_POST_SWITCH_DRIFT')
    quiescent();record('hosting-switch-verified',{'controller':str(target),'runtime':details['new_runtime'],'files':{k:sha(raw) for k,raw in new.items()},**evidence})
    return str(target)

def resource_preflight_local(budget_file=None):
    """Read-only host sample through the same strict deployment SSH transport.
    Candidate source is executed as the restricted hosting identity, importing
    only the installed root-owned controller closure. No config is installed."""
    import inspect,shlex,sys,deploy as engine
    m=engine.manifest(engine.HERE/'release-v1.json')
    budget=json.loads(P(budget_file).read_text()) if budget_file else None
    candidate=(P(__file__).resolve().parents[2]/'publish-control'/'production_runtime.py').read_text()
    worker=r"""import sys,json,os,pathlib
sys.path.insert(0,sys.argv[1]);ns={'__name__':'reviewed_resource_candidate'};exec(compile(sys.argv[2],'production_runtime.py','exec'),ns)
cfg,p=ns['guard']();d=ns['docker'](p.pw_uid);home=pathlib.Path(p.pw_dir);parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
if parent.is_dir():count,candidates=ns['capacity_inventory'](cfg,parent,d)
else:
 assert not ns['runtime_core'].command(d+['container','ls','-a','--format','{{.Names}}']).stdout.strip();count,candidates=0,{}
used=ns['resource_usage'](d,candidates);host=ns['host_resources'](parent if parent.is_dir() else home,d)
row={'projects':len(cfg['projects']),'retainedReleases':count,'allocatedContainers':len(candidates),'reserved':used,'host':host,'policyMode':'resource-budget' if 'resourceBudget' in cfg else 'legacy-count','currentResourceBudget':cfg.get('resourceBudget')}
budget=json.loads(sys.argv[3]);row['reviewedBudget']=budget;row['reviewedBudgetHeadroom']=None
if budget is not None:
 ns['validate_budget'](budget)
 try:ns['require_resource_headroom'](budget,used,host,{k:0 for k in used});row['reviewedBudgetHeadroom']=True
 except RuntimeError:row['reviewedBudgetHeadroom']=False
print('HOSTING_RESOURCE_PREFLIGHT='+json.dumps(row,sort_keys=True),flush=True)
"""
    # Ship the exact snapshot helper rather than maintaining a second parser.
    loader='import hashlib,json,os,pathlib,pwd,re,socket,stat,subprocess,sys\nP=pathlib.Path\n'+inspect.getsource(need)+'\n'+inspect.getsource(sha)+'\n'+inspect.getsource(admission_only_snapshot)+r"""
try:
 need(os.geteuid()==0 and socket.gethostname()==sys.argv[1],'HOSTING_PREFLIGHT_IDENTITY')
 p=pwd.getpwnam('zoebuild-publish');need(p.pw_uid==int(sys.argv[2]),'HOSTING_PREFLIGHT_UID')
 def out(a):return subprocess.check_output(a,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30).strip()
 service='zoebuild-committed-gateway.service';code=P(out(['systemctl','show',service,'-p','WorkingDirectory','--value']))
 need(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',str(code)) is not None and code.resolve(strict=True)==code and code.is_dir() and code.stat().st_uid==0 and not code.stat().st_mode&0o022 and out(['systemctl','is-active',service])=='active','HOSTING_PREFLIGHT_CONTROLLER')
 for f in code.iterdir():
  st=f.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022 and not f.is_symlink(),'HOSTING_PREFLIGHT_CONTROLLER_FILE')
 try:
  snap=admission_only_snapshot(p.pw_dir,p.pw_uid);print('HOSTING_ADMISSION_ONLY_SNAPSHOT='+json.dumps({'projectCount':len(snap),'sha256':sha(json.dumps(snap,sort_keys=True,separators=(',',':')).encode())}),flush=True)
 except (RuntimeError,ValueError,OSError):print('HOSTING_ADMISSION_ONLY_SNAPSHOT=BLOCKED',flush=True)
 subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',sys.argv[3],str(code),sys.argv[4],sys.argv[5]],check=True,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=120)
 print('HOSTING_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)
except Exception as e:
 print('HOSTING_RESOURCE_PREFLIGHT_BLOCKED='+type(e).__name__,file=sys.stderr,flush=True);sys.exit(1)
"""
    args=[m['HOSTS']['infra'][1],str(m['HOSTING_UID']),worker,candidate,json.dumps(budget,separators=(',',':'))]
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in args)
    need(len(cmd.encode())<120000,'HOSTING_PREFLIGHT_COMMAND_SIZE');engine.ssh(m,'infra',cmd)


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
    budget={'memoryMiB':4096,'cpuMillis':6000,'pids':1000,'reserveMemoryMiB':1024,'reserveDiskMiB':5120,'reserveInodes':1024}
    admitted=dict(detail,upgrade_mode='admission-only-controller',new_runtime='old',candidate_policy=dict(p,resourceBudget=budget))
    assert json.loads(admitted_only_changes(admitted,po,u,a)['policy'])==admitted['candidate_policy']
    reject(lambda:admitted_only_changes(dict(admitted,candidate_policy=dict(admitted['candidate_policy'],revision='new')),po,u,a))
    reject(lambda:admitted_only_changes(dict(admitted,candidate_policy=dict(admitted['candidate_policy'],resourceBudget=dict(budget,pids=True))),po,u,a))
    with tempfile.TemporaryDirectory() as tmp:
        home=P(tmp).resolve();parent=home/'.zoeskoul'/'production-publish-v1'/'projects';project=parent/'project-fixture'
        assert admission_only_snapshot(home,os.getuid())=={}
        for d in (home/'.zoeskoul',parent.parent,parent,project):d.mkdir(mode=0o700)
        e={'host':'project.sites.zoebuild.test','operation':{'operationId':'operation-fixture','projectId':project.name,'expectedGeneration':'0','action':'publish','target':{}},'snapshotSha256':'a'*64,'databaseRequired':True}
        state={'version':1,'projectId':project.name,'fence':'0','intent':None,'activation':None}
        for name,raw in [('admission.json',json.dumps(e).encode()),('fenced-mode-v1',b'fenced-v1\n'),('fenced-active-v1.json',json.dumps(state).encode()),('activation.lock',b'')]:
            q=project/name;q.write_bytes(raw);q.chmod(0o600)
        snapshot=admission_only_snapshot(home,os.getuid());assert set(snapshot)=={project.name} and snapshot[project.name]['admission.json']==sha((project/'admission.json').read_bytes())
        assert admission_only_snapshot(home,os.getuid(),{project.name:'operation-fixture'})==snapshot
        for bad in ({},{project.name:'different'},{project.name:'operation-fixture','another-project':'other-operation'}):reject(lambda:admission_only_snapshot(home,os.getuid(),bad))
        for name in ('pending-admission.json','runtime-grants','a'*64):
            q=project/name;q.mkdir();reject(lambda:admission_only_snapshot(home,os.getuid()));q.rmdir()
        q=project/'fenced-active-v1.json';q.write_text(json.dumps(dict(state,fence='1')));reject(lambda:admission_only_snapshot(home,os.getuid()));q.write_text(json.dumps(state))
        q=project/'admission.json';q.chmod(0o644);reject(lambda:admission_only_snapshot(home,os.getuid()));q.chmod(0o600)
        with patch('subprocess.run') as run:reject(lambda:switch_admitted_only(None,{}, {},home,lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
    # Verify the exact same shared switch is used for admitted-only state, and
    # that its precondition probe precedes every live gateway mutation.
    from types import SimpleNamespace
    from unittest.mock import Mock
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp).resolve();home=root/'publisher';home.mkdir();(home/'.ssh').mkdir()
        policy=root/'policy';unit=root/'unit';auth=home/'.ssh/authorized_keys'
        for path,raw in ((policy,po),(unit,u),(auth,a)):path.write_bytes(raw)
        c=Mock();c.out.side_effect=lambda args: str(unit) if 'FragmentPath' in args else old if 'WorkingDirectory' in args else 'inactive' if 'ActiveState' in args else 'active'
        events=[];probe=Mock(side_effect=lambda *_:events.append('candidate-probe'));installed=Mock(side_effect=lambda *_:events.append('installed-probe'))
        def replace(path,before,after,_owners):assert path.read_bytes()==before;path.write_bytes(after);events.append('file:'+path.name)
        with patch(__name__+'.POLICY',policy),patch(__name__+'.UNIT',unit),patch(__name__+'.safe_file'),patch(__name__+'.bundle_files',return_value={'controller.py':b'reviewed'}),patch(__name__+'.install_controller'),patch(__name__+'.replace_exact',side_effect=replace),patch(__name__+'.gateway_ready'),patch('subprocess.run',side_effect=lambda args,**kw:events.append('command:'+args[0]+':'+args[1])):
            result=switch_controller(c,{},admitted,root,SimpleNamespace(pw_dir=str(home),pw_uid=os.getuid()),lambda:None,lambda name,_:events.append(name),admitted_only_changes,probe,installed,{'admission_snapshot':snapshot})
        assert result==new and json.loads(policy.read_bytes())==admitted['candidate_policy'] and auth.read_bytes()==a.replace(old.encode(),new.encode())
        assert events.index('candidate-probe')<events.index('hosting-gateway-stop-intent')<events.index('file:policy')<events.index('installed-probe')<events.index('hosting-gateway-start-intent')<events.index('hosting-switch-verified')
        assert (root/'hosting-upgrade-originals'/'policy').read_bytes()==po
        restored=[];settings={'bundle_sha256':'a'*64};publisher=SimpleNamespace(pw_dir=str(home),pw_uid=os.getuid())
        detail_for_restore={**admitted,'old_controller_pins':{'fixture':'pin'},'admission_snapshot':snapshot}
        with patch(__name__+'.POLICY',policy),patch(__name__+'.UNIT',unit),patch.object(os,'geteuid',return_value=0),patch(__name__+'.assert_admitted_only',return_value=(publisher,[])),patch(__name__+'.no_control_inflight'),patch(__name__+'.controller_proof'),patch(__name__+'.old_controller_pins',return_value={'fixture':'pin'}),patch.object(activation,'safe_root'),patch(__name__+'.replace_exact',side_effect=replace),patch('subprocess.run') as run:
            reject(lambda:restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
            with patch(__name__+'.assert_admitted_only',side_effect=RuntimeError('SNAPSHOT_CHANGED')):
                reject(lambda:restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:None,lambda *_:None));assert not run.called
            restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:None,lambda name,_:restored.append(name))
        assert policy.read_bytes()==po and unit.read_bytes()==u and auth.read_bytes()==a and restored[-1]=='hosting-rollback-verified'
    print('HOSTING_ADMITTED_ROLLBACK_SELF_TEST=PASS (exact original files, prior fence, snapshot drift refusal; mocked host operations)')
    # Compile both exact payloads of the read-only command, without SSH.
    import deploy as engine,shlex
    with patch.object(engine,'ssh') as ssh:
        resource_preflight_local();ssh.assert_called_once();_,role,cmd=ssh.call_args.args;assert role=='infra'
        parts=shlex.split(cmd);assert parts[:5]==['sudo','/usr/bin/python3','-I','-B','-c'];compile(parts[5],'resource_preflight_loader','exec');compile(parts[8],'resource_preflight_worker','exec');compile(parts[9],'resource_preflight_candidate','exec');assert parts[10]=='null'
    print('HOSTING_ADMITTED_SWITCH_SEQUENCE_SELF_TEST=PASS (mocked shared switch, original retention, preflight payload syntax; no host access)')
    print('HOSTING_ADMITTED_ONLY_SELF_TEST=PASS (exact fence-zero state, resource policy delta, retained release and grant denials, external fence required; no host access)')
    print('HOSTING_UPGRADE_SELF_TEST=PASS (exact policy/unit/key changes, six negative cases, fence guard; no host access)')


if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description='Read-only hosted resource and admission evidence')
    parser.add_argument('action',choices=('resource-preflight','self-test'))
    parser.add_argument('--budget-file')
    args=parser.parse_args()
    if args.action=='self-test':selftest()
    else:resource_preflight_local(args.budget_file)
