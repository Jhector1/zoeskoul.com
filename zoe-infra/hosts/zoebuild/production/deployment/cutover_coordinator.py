"""V1 technical cutover, for the explicitly reviewed empty hosting executor.
Independent systemd jobs on both hosts. No automatic retry of a mutation with
unknown outcome, database restore, cleanup or claim of customer acceptance.
"""
import base64, contextlib, datetime, fcntl, hashlib, io, json, os, pathlib, pwd, re, secrets, shlex, shutil, socket, stat, subprocess, sys, tempfile, time, zipfile
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HERE=P(__file__).resolve().parent
# -I deliberately disables the script directory. Only root-owned installed
# modules are on this path in server mode. Local mode uses the checkout.
sys.path.insert(0,str(HERE))
import activation as a, checks as c, coordinator_peer as peer, cutover_operations as ops, hosting_upgrade as hosting, migration_authority as authority, rehearsal, runner_admission as admission
import deploy as engine

FILES=('cutover_coordinator.py','deploy.py','checks.py','catalog.py','activation.py','coordinator_peer.py','cutover_operations.py','hosting_upgrade.py','migration_authority.py','rehearsal.py','runner_admission.py','pre_migration_recovery.py')
WEB='zoebuild-web-zoebuild-1';WORKER='zoebuild-web-zoebuild-generation-worker-1';AUTH='zoebuild-web-zoebuild-private-authority-1';SIGNER='zoebuild-web-zoebuild-ingress-signer-1';RECEIVER='zoebuild-web-zoebuild-fly-receiver-1';RUNNER=admission.NAME
WEB_ORDER=(WEB,WORKER,RECEIVER,AUTH,SIGNER)
SHARED_REV='01cc60ed6c6fa57208646e95375d8f8e2c801aa6'
SHARED_IMAGE='sha256:7cd242debff4a914adf19e343b74244748eec1450f7d5ac90f04901d53a72787'
# All original services have explicit contracts; only the signer and a
# proven drained Runner permit bounded forced termination.
STOP_GRACE={WEB:'-1',WORKER:'-1',RECEIVER:'-1',AUTH:'-1',SIGNER:'20',RUNNER:'20'}
# Existing authority images can take ten minutes to settle. The observation
# budget is not a Docker kill deadline. Keep the worker and authority protected.
STOP_OBSERVATION_TIMEOUT={name:900 if name==AUTH else 180 for name in STOP_GRACE}
FENCE_RECOVERED_PARENT='f2d01b79c719d26400463d73be368ce8ab1bb88e9cd12b47284c7480cfd8e844'
FENCE_RECOVERY_TOOL='52aea242eca19304b9d8038f477f3cfd68620cfbe9250b0d1aebd1bc4962e601'
NEXT={'fence':('new','fenced'),'activate':('fenced','activated'),'open':('activated','opened')}
HEX=re.compile(r'[a-f0-9]{64}')

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def read(p):return json.loads(p.read_text())
def canonical(v):return a.canonical(v)
def save(p,v):engine.atomic(p,v)
def now():return engine.now()
def safe(p,dir=False):a.safe_root(p,dir)
def command(args,timeout=120):
    subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=timeout)
def hash_id(v):need(isinstance(v,str) and HEX.fullmatch(v),'CUTOVER_HASH');return v

def package():
    b=io.BytesIO()
    with zipfile.ZipFile(b,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for n in FILES:
            info=zipfile.ZipInfo(n,(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,(HERE/n).read_bytes())
    return b.getvalue()

# Root reads a verified archive once, checks its exact flat inventory and only
# then executes the root-owned installed code. No execution from /tmp.
BOOTSTRAP=r'''import hashlib,io,json,os,pathlib,re,socket,stat,sys,tempfile,zipfile
role,rid,mh,wp,ip,digest,archive,inventory,parent,operation=sys.argv[1:]
assert operation in ('install','rehearse') and (operation!='rehearse' or role=='infra')
assert os.geteuid()==0 and role in ('web','infra') and all(re.fullmatch('[a-f0-9]{64}',v) for v in (rid,mh,wp,ip,digest))
os.umask(0o077)
P=pathlib.Path;base=P('/var/lib/zoebuild-deploy');d=base/'runs'/rid
for p in (base,base/'runs',d):
 s=p.lstat();assert stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077
raw=P(archive).read_bytes();assert hashlib.sha256(raw).hexdigest()==digest and len(raw)<2097152
names=json.loads(inventory);target=d/('cutover-code-'+digest)
with zipfile.ZipFile(io.BytesIO(raw)) as z:
 assert sorted(z.namelist())==sorted(names) and all(re.fullmatch(r'[a-z_]+\.py',n) for n in names)
 if not target.exists():
  with tempfile.TemporaryDirectory(prefix='.cutover-install-',dir=d) as temp:
   q=P(temp)/'code';q.mkdir(mode=0o700)
   for n in names:
    with (q/n).open('xb') as f:f.write(z.read(n));f.flush();os.fsync(f.fileno())
   with (q/'package.zip').open('xb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
   fd=os.open(q,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
   os.rename(q,target)
  fd=os.open(d,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
 s=target.lstat();assert stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077
 for n in names+['package.zip']:
  p=target/n;s=p.lstat();assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077
  assert p.read_bytes()==(raw if n=='package.zip' else z.read(n))
os.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(target/'cutover_coordinator.py'),operation,role,rid,mh,wp,ip,digest,parent])'''

def installed(s,digest,role):
    d,m,plan=peer.prepared(s,role);c.configure(m)
    code=d/('cutover-code-'+hash_id(digest));safe(code,True);need(code==HERE,'CUTOVER_INSTALLED_CODE_PATH')
    p=code/'package.zip';safe(p);raw=p.read_bytes();need(sha(raw)==digest,'CUTOVER_CODE_ARCHIVE_PIN')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        need(sorted(z.namelist())==sorted(FILES),'CUTOVER_CODE_INVENTORY')
        for n in FILES:safe(code/n);need((code/n).read_bytes()==z.read(n),'CUTOVER_CODE_DRIFT:'+n)
    peer_dir=d/'coordinator-peer';safe(peer_dir,True);safe(peer_dir/'scope.json');need(read(peer_dir/'scope.json')==s,'CUTOVER_PEER_SCOPE')
    return d,m,plan,code,peer_dir

def approval(s,digest):return {'schema':1,'scope':s,'code_sha256':digest,'maintenance_authorized':True,'customer_acceptance':False,'automatic_rollback':False,'automatic_cleanup':False}

def installed_digest():
    prefix='cutover-code-';need(HERE.name.startswith(prefix),'CUTOVER_INSTALLED_ATTEMPT_PATH')
    return hash_id(HERE.name[len(prefix):])

def attempt_prefix(d,digest=None):
    return d/('technical-cutover-attempt-'+hash_id(digest or installed_digest()))

def approve_path(d,digest):return attempt_prefix(d,digest).with_suffix('.approval.json')
def require_approval(d,s,digest):
    p=approve_path(d,digest);safe(p);need(read(p)==approval(s,digest),'CUTOVER_APPROVAL_SCOPE')

def journal_path(d,role,digest=None):return attempt_prefix(d,digest).with_suffix('.'+role+'.json')
def load_state(d,role,s,digest):
    p=journal_path(d,role,digest)
    if not p.exists():return {'schema':1,'role':role,'scope':s,'code_sha256':digest,'status':'new','events':[]}
    safe(p);v=read(p);need(v['role']==role and v['scope']==s and v['code_sha256']==digest and isinstance(v['events'],list),'CUTOVER_JOURNAL_SCOPE');return v

def recorder(d,role,s,digest,state):
    def record(name,details=None):
        need(isinstance(name,str) and re.fullmatch('[a-z0-9-]+',name),'CUTOVER_EVENT_NAME')
        state['events'].append({'time':now(),'event':name,'details':details or {}});save(journal_path(d,role,digest),state);print('CUTOVER_EVENT='+name,flush=True)
    return record

def set_state(d,role,state,status,**kw):state.update(status=status,**kw);save(journal_path(d,role,state['code_sha256']),state)

def unit(s,role,phase,digest=None):return 'zoebuild-cutover-'+role+'-'+phase+'-'+s['run_id'][:16]+'-'+hash_id(digest or installed_digest())[:16]
def unit_active(n):
    result=subprocess.run(['systemctl','show','-p','ActiveState','--value',n+'.service'],capture_output=True,text=True,timeout=10)
    return result.returncode==0 and result.stdout.strip() in ('active','activating','reloading','deactivating')

def systemd_submit(code,s,digest,role,phase):
    n=unit(s,role,phase,digest);need(not unit_active(n),'CUTOVER_UNIT_ALREADY_ACTIVE')
    argv=['/usr/bin/python3','-I','-B',str(code/'cutover_coordinator.py'),'run',role,s['run_id'],s['manifest_sha256'],s['web_plan'],s['infra_plan'],digest,phase]
    subprocess.run(['systemd-run','--no-block','--collect','--unit='+n,'--property=Type=exec','--property=UMask=0077','--property=WorkingDirectory='+str(code),'--property=RuntimeMaxSec=3600',*argv],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)
    return n

def endpoint_bytes(code,s,digest):
    # This exact forced-command entrypoint remains root-only. The peer cannot
    # select a file, command, scope, host, code version or arguments.
    return ("import hashlib,os,pathlib,sys\n"
        "assert os.geteuid()==0 and sys.argv[1:]==['endpoint']\n"
        f"p=pathlib.Path({str(code/'cutover_coordinator.py')!r})\n"
        f"assert hashlib.sha256(p.read_bytes()).hexdigest()=={sha((code/'cutover_coordinator.py').read_bytes())!r}\n"
        f"os.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),'endpoint','infra',{s['run_id']!r},{s['manifest_sha256']!r},{s['web_plan']!r},{s['infra_plan']!r},{digest!r}])\n").encode()

def cli_preflight():
    help_text=c.out(c.D+['compose','up','--help'])
    need(all(x in help_text for x in ('--no-start','--no-deps','--no-build','--force-recreate','--pull')),'CUTOVER_COMPOSE_CLI_FLAGS')
    need(all(x in c.out(c.D+['stop','--help']) for x in ('--timeout','--signal')),'CUTOVER_DOCKER_STOP_CLI')

def assert_inactive(name):
    result=subprocess.run(['systemctl','show','-p','ActiveState','-p','MainPID',name+'.service'],capture_output=True,text=True,timeout=15)
    need(result.returncode in (0,1,4) and set(result.stdout.splitlines())=={'ActiveState=inactive','MainPID=0'},'CUTOVER_RETRY_UNIT_NOT_INACTIVE:'+name)

def original_code(d,parent,inventory=None):
    code=d/('cutover-code-'+hash_id(parent));safe(code,True);p=code/'package.zip';safe(p)
    raw=p.read_bytes();need(sha(raw)==parent,'CUTOVER_RETRY_ORIGINAL_PACKAGE')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        need(sorted(z.namelist())==sorted(inventory if inventory is not None else set(FILES)-{'pre_migration_recovery.py'}),'CUTOVER_RETRY_ORIGINAL_INVENTORY')
        for n in z.namelist():safe(code/n);need((code/n).read_bytes()==z.read(n),'CUTOVER_RETRY_ORIGINAL_CODE_DRIFT')
    return code

def validate_recovered(original,recovered,s,parent,original_hash,m):
    import pre_migration_recovery as recovery
    need(original['role']=='web' and original['scope']==s and original['code_sha256']==parent,'CUTOVER_RETRY_ORIGINAL_SCOPE')
    policies=recovery.validate_failure(original,m)
    need(recovered['status']=='recovered' and recovered['scope']==s and recovered['code_sha256']==parent and recovered['original_journal_sha256']==original_hash and bool(recovered.get('finished')),'CUTOVER_RETRY_RECOVERY_EVIDENCE')
    events=recovered['events'];names=['preflight-started','preflight-passed','signer-termination-intent','signer-stopped']
    if [x['event'] for x in events[:3]]==['preflight-started','preflight-passed','signer-stopped']:names.remove('signer-termination-intent')
    need([x['event'] for x in events]==names+['start-intent','health-passed','restart-policy-intent','restart-policy-restored']*5+['original-services-restored'],'CUTOVER_RETRY_RECOVERY_EVENTS')
    need(events[1]['details']=={'applied_migrations':158,'infra':'new','original_containers_verified':5},'CUTOVER_RETRY_RECOVERY_PREFLIGHT')
    if 'signer-termination-intent' in names:need(events[2]['details']=={'id':m['SERVICES'][SIGNER]['id']},'CUTOVER_RETRY_SIGNER_SCOPE')
    for i,n in enumerate(recovery.START):
        a,b,c,d=events[len(names)+4*i:len(names)+4*i+4];identity={'id':m['SERVICES'][n]['id'],'name':n}
        need(a['details']==b['details']==identity and c['details']=={'name':n,'policy':recovery.policy_value(policies[n])} and d['details']=={'name':n},'CUTOVER_RETRY_RECOVERY_SERVICE:'+n)
    return policies

def retry_proof(d,m,plan,s,digest,parent,role):
    need(parent!=digest,'CUTOVER_RETRY_CODE_UNCHANGED');old=original_code(d,parent)
    prior=d/'technical-cutover-approval.json';safe(prior);need(read(prior)==approval(s,parent),'CUTOVER_RETRY_ORIGINAL_APPROVAL')
    need(not os.path.lexists(d/'technical-cutover-overlays'),'CUTOVER_RETRY_OLD_OVERLAYS_EXIST')
    for phase in (('deploy',) if role=='web' else ('fence','activate','open')):assert_inactive('zoebuild-cutover-'+role+'-'+phase+'-'+s['run_id'][:16])
    if role=='web':
        assert_inactive('zoebuild-cutover-recover-web-'+s['run_id'][:16])
        j=d/'technical-cutover-web.json';r=d/'pre-migration-recovery.json';safe(j);safe(r)
        evidence=read(r);policies=validate_recovered(read(j),evidence,s,parent,c.file_digest(j),m)
        tool=hash_id(evidence['tool_sha256']);tool_path=d/('pre-migration-recovery-'+tool+'.py');safe(tool_path);need(c.file_digest(tool_path)==tool,'CUTOVER_RETRY_RECOVERY_TOOL_DRIFT')
        for n in WEB_ORDER:
            row=old_row(m,n);need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and row['HostConfig']['RestartPolicy']==policies[n],'CUTOVER_RETRY_SERVICE_NOT_RESTORED:'+n)
        proof={'original_journal_sha256':c.file_digest(j),'recovery_sha256':c.file_digest(r)}
    else:
        need(not os.path.lexists(d/'technical-cutover-infra.json'),'CUTOVER_RETRY_INFRA_ALREADY_STARTED')
        row=old_row(m,RUNNER);need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy','CUTOVER_RETRY_OLD_RUNNER_NOT_HEALTHY')
        proof={'original_infra_journal_absent':True}
    value={'schema':1,'scope':s,'role':role,'parent_code_sha256':parent,'retry_code_sha256':digest,'evidence':proof}
    return old,value

def validate_fence_recovery(st,v,s,parent,role,jhash,m):
    policy={'Name':'unless-stopped','MaximumRetryCount':0}
    need(st.get('scope')==s and st.get('code_sha256')==parent and st.get('role')==role and st.get('status')=='blocked','CUTOVER_FENCE_PARENT_SCOPE')
    need(v.get('schema')==1 and v.get('scope')==s and v.get('role')==role and v.get('code_sha256')==parent and v.get('status')=='recovered' and v.get('original_journal_sha256')==jhash and bool(v.get('finished')),'CUTOVER_FENCE_RECOVERY_EVIDENCE')
    e=st['events'];r=v['events']
    if role=='infra':
        need(st.get('error')=='TimeoutExpired' and st.get('phase')=='fence' and st.get('prior')=='new' and [x['event'] for x in e]==['stop-intent'],'CUTOVER_FENCE_PARENT_INFRA_HISTORY')
        ident={'id':m['SERVICES'][RUNNER]['id'],'name':RUNNER}
        need(e[0]['details']==dict(ident,restart_policy=policy),'CUTOVER_FENCE_PARENT_RUNNER_ID')
        need([x['event'] for x in r]==['runner-restart-policy-intent','runner-restart-policy-restored'] and r[0]['details']=={'id':ident['id'],'policy':policy} and r[1]['details']=={},'CUTOVER_FENCE_RECOVERY_INFRA_HISTORY')
    else:
        need(st.get('error')=='RuntimeError' and st.get('phase')=='deploy' and [x['event'] for x in e]==['maintenance-started']+['stop-intent','stopped']*5+['infra-phase-submit'],'CUTOVER_FENCE_PARENT_WEB_HISTORY')
        need(e[0]['details']=={'shared_web_preserved':True} and e[-1]['details']=={'phase':'fence'},'CUTOVER_FENCE_PARENT_WEB_BOUNDARY')
        for i,n in enumerate(WEB_ORDER):
            ident={'id':m['SERVICES'][n]['id'],'name':n}
            need(e[1+2*i]['details']==dict(ident,restart_policy=policy) and e[2+2*i]['details']==dict(ident,exit_code=(1,0,143,0,137)[i]),'CUTOVER_FENCE_PARENT_WEB_SERVICE:'+n)
        need(v.get('tool_sha256')==FENCE_RECOVERY_TOOL and [x['event'] for x in r]==['preflight-passed']+['start-intent','health-passed','restart-policy-intent','restart-policy-restored']*5+['original-services-restored'],'CUTOVER_FENCE_RECOVERY_WEB_HISTORY')
        need(r[0]['details']=={'applied_migrations':158,'infra':'blocked-fence','original_containers':5} and r[-1]['details']=={},'CUTOVER_FENCE_RECOVERY_WEB_BOUNDARY')
        for i,n in enumerate((AUTH,SIGNER,RECEIVER,WORKER,WEB)):
            ident={'id':m['SERVICES'][n]['id'],'name':n};a0,b0,c0,d0=r[1+4*i:5+4*i]
            need(a0['details']==b0['details']==ident and c0['details']=={'name':n,'policy':policy} and d0['details']=={'name':n},'CUTOVER_FENCE_RECOVERY_WEB_SERVICE:'+n)
    return policy

def fence_retry_proof(d,m,plan,s,digest,parent,role):
    # This is the specifically reviewed second failure, not a generic retry
    # of an unknown or post-migration mutation.
    need(parent==FENCE_RECOVERED_PARENT and parent!=digest,'CUTOVER_FENCE_PARENT_PIN')
    old=original_code(d,parent,FILES);require_approval(d,s,parent)
    for phase in (('deploy',) if role=='web' else ('fence','activate','open')):assert_inactive(unit(s,role,phase,parent))
    if role=='web':assert_inactive('zoebuild-recover-fence-web-'+s['run_id'][:16]+'-'+parent[:16])
    need(not os.path.lexists(attempt_prefix(d,parent).with_suffix('.overlays')) and not os.path.lexists(d/'hosting-upgrade-originals'),'CUTOVER_FENCE_PARENT_ACTIVATION_EVIDENCE')
    j=journal_path(d,role,parent);r=d/('fence-timeout-recovery-'+parent+'.'+role+'.json');safe(j);safe(r)
    policy=validate_fence_recovery(read(j),read(r),s,parent,role,c.file_digest(j),m)
    if role=='web':
        tool=d/('fence-timeout-recovery-tool-'+FENCE_RECOVERY_TOOL+'.py');safe(tool);need(c.file_digest(tool)==FENCE_RECOVERY_TOOL,'CUTOVER_FENCE_RECOVERY_TOOL_DRIFT')
    for n in WEB_ORDER if role=='web' else (RUNNER,):
        row=old_row(m,n);need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and row['HostConfig']['RestartPolicy']==policy,'CUTOVER_FENCE_RECOVERY_SERVICE_DRIFT:'+n)
    return old,{'schema':1,'scope':s,'role':role,'parent_code_sha256':parent,'retry_code_sha256':digest,'evidence':{'original_journal_sha256':c.file_digest(j),'recovery_sha256':c.file_digest(r)}}


def install(role,s,digest,parent='-'):
    d,m,plan,code,p=installed(s,digest,role)
    fd=engine.lock(BASE/'deployment.lock')
    try:
        need(load_state(d,role,s,digest)['status']=='new','CUTOVER_PRIOR_ATTEMPT_REVIEW')
        for phase in (('deploy',) if role=='web' else ('fence','activate','open')):assert_inactive(unit(s,role,phase,digest))
        prefixes=[attempt_prefix(d,digest).name+'.']
        fence_retry=parent==FENCE_RECOVERED_PARENT
        if fence_retry:prefixes.append(attempt_prefix(d,parent).name+'.')
        need(all(any(x.name.startswith(prefix) for prefix in prefixes) for x in d.glob('technical-cutover-attempt-*')),'CUTOVER_OTHER_ATTEMPT_PRESENT')
        retry_marker=attempt_prefix(d,digest).with_suffix('.retry-authorization.json') if fence_retry else d/'technical-cutover-retry-authorization.json'
        if fence_retry:
            old,proof=fence_retry_proof(d,m,plan,s,digest,parent,role)
            if role=='infra':require_lifecycle_rehearsal(d,m,plan,s,digest,parent)
        elif parent!='-':old,proof=retry_proof(d,m,plan,s,digest,hash_id(parent),role)
        else:
            need(not any(os.path.lexists(d/n) for n in ('technical-cutover-approval.json','technical-cutover-web.json','technical-cutover-infra.json','pre-migration-recovery.json','technical-cutover-retry-authorization.json')),'CUTOVER_PRIOR_ATTEMPT_REVIEW')
        engine.health(role);engine.verify_backup(role,plan['backup']);ops.verify_files(c,plan);cli_preflight()
        for svc in plan['services']:c.checked_config(svc['name']);ops.exact_service(c,plan,svc,'candidate');ops.exact_service(c,plan,svc,'rollback')
        if role=='web':web_preflight(d,m,plan,s)
        else:infra_preflight(d,m,plan)
        if parent!='-':peer.install_exact(retry_marker,canonical(proof)+b'\n');print('CUTOVER_RECOVERED_RETRY_VERIFIED=PASS ROLE='+role,flush=True)
        peer.install_exact(approve_path(d,digest),canonical(approval(s,digest))+b'\n')
        if role=='infra':
            endpoint=p/'endpoint.py';safe(endpoint);initial=(code/'coordinator_peer.py').read_bytes();new=endpoint_bytes(code,s,digest);prior=endpoint.read_bytes()
            if parent!='-':
                previous=endpoint_bytes(old,s,parent);need(prior in (previous,new),'CUTOVER_RETRY_ENDPOINT_DRIFT');peer.install_exact(p/('endpoint.before-retry-'+parent+'.py'),previous)
            else:
                previous=initial;need(prior in (previous,new),'CUTOVER_ENROLLED_ENDPOINT_DRIFT');peer.install_exact(p/'endpoint.pre-cutover.py',initial)
            if prior==previous:peer.atomic_bytes(endpoint,new,expected=sha(previous))
            print('CUTOVER_PEER_ENDPOINT=AUTHORIZED_SCOPED_PHASES',flush=True)
        print('CUTOVER_CODE_INSTALLED=PASS ROLE='+role,flush=True)
    finally:os.close(fd)

def admin(sql):return c.out(c.D+['exec','-u','postgres',authority.PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql])

def db_identity(m):need(json.loads(admin(rehearsal.IDENT))=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'primary':True},'CUTOVER_DB_IDENTITY')

# The shared Web source is reviewed for this exact running image revision. Its
# billing/auth writers stay online. Never revoke the shared DB login or freeze
# the whole database. Verify the dedicated workload tables after fencing.
WORKLOAD_SQL='''SELECT json_build_object('queued_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='queued'),'running_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='running'),'pending_publications',(SELECT count(*) FROM public."BuildHostedPublicationOperation" o WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL),'active_hosted_selections',(SELECT count(*) FROM public."BuildHostedActivation" WHERE "deploymentId" IS NOT NULL),'checkpoints',(SELECT count(*) FROM public."ZoeBuildAgentCheckpoint"),'inflight_media',(SELECT count(*) FROM public."BuildMediaGenerationJob" WHERE state IN ('dispatching','pending')),'inflight_deployments',(SELECT count(*) FROM public."BuildDeployment" WHERE status IN ('queued','building','deploying')),'inflight_fly',(SELECT count(*) FROM public."BuildResource" WHERE provider='zoebuild-fly-preview-v1' AND status IN ('requested','provisioning','deleting')))'''
def workloads():
    v=json.loads(admin(WORKLOAD_SQL));need(set(v)=={'queued_runs','running_runs','pending_publications','active_hosted_selections','checkpoints','inflight_media','inflight_deployments','inflight_fly'} and all(type(n) is int and n>=0 for n in v.values()),'CUTOVER_WORKLOAD_FORMAT');return v

def quiet():return all(x==0 for x in workloads().values())
def shared_health():
    row=c.inspect(c.D,'container','zoeskoul-web');need(row['Image']==SHARED_IMAGE and row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy','CUTOVER_SHARED_WEB_DRIFT')
    need(c.inspect(c.D,'image',row['Image'])['Config']['Labels']['org.opencontainers.image.revision']==SHARED_REV,'CUTOVER_SHARED_WEB_SOURCE_DRIFT')

def web_preflight(d,m,plan,s):
    shared_health();db_identity(m);need(quiet(),'CUTOVER_WEB_WORKLOAD_NOT_IDLE')
    p=d/('migration-authority-'+s['web_plan']+'.json');safe(p);v=read(p);need(v['status']=='passed' and v['run_id']==s['run_id'] and v['plan']==s['web_plan'] and v['release']==m['SHA'] and v['checks']=={k:True for k in authority.PRIVILEGES} and len(v['identity_checks'])==11 and all(x is True for x in v['identity_checks'].values()),'CUTOVER_AUTHORITY_EVIDENCE')
    q=d/('migration-rehearsal-'+s['web_plan']+'.json');safe(q);need(read(q)['status']=='passed' and c.file_digest(q)==v['rehearsal_state_sha256'],'CUTOVER_REHEARSAL_EVIDENCE')
    expected,_=rehearsal.candidate_migrations(c,m,plan);need(ops.ledger_state(expected,json.loads(admin(rehearsal.LEDGER)))=='pending','CUTOVER_EXPECTED_PENDING_LEDGER')
    for name in WEB_ORDER:c.checked_config(name)
    w=old_row(m,WORKER);need(w['Config'].get('Entrypoint')==['node','scripts/zoebuild-generation-worker.cjs'] and w['Config'].get('Cmd')==['--run'],'CUTOVER_OLD_WORKER_ENTRYPOINT')
    js="const s=require('fs').readFileSync('scripts/zoebuild-generation-worker.cjs','utf8');if(!s.includes('SIGTERM')||!s.includes('ZOEBUILD_GENERATION_WORKER=STOPPED')||!s.includes('await worker.stop()'))process.exit(1)"
    command(c.D+['exec',w['Id'],'node','-e',js],20)
    return v

def infra_idle(m,admitted_snapshot=None):
    p,rd=a.rootless(c,'zoebuild-exec');need(not c.snapshot(rd),'CUTOVER_RUNNER_EXECUTOR_OCCUPIED');infra_hosted_idle(m,admitted_snapshot)

def infra_hosted_idle(m,admitted_snapshot=None):
    if admitted_snapshot is None:hosting.assert_empty(c,m)
    else:hosting.assert_admitted_only(c,m,admitted_snapshot)
    # No active restricted hosted-control process. This is an empty-executor V1
    # adapter; the normal live-project upgrade path must be implemented separately.
    u=pwd.getpwnam('zoebuild-publish')
    for proc in P('/proc').iterdir():
        if not proc.name.isdigit():continue
        try:
            if proc.stat().st_uid==u.pw_uid:
                args=(proc/'cmdline').read_bytes().split(b'\0')
                need(not any(x.endswith(b'/production_hosted_control.py') for x in args),'CUTOVER_HOSTED_CONTROL_IN_FLIGHT')
        except (FileNotFoundError,ProcessLookupError):pass

def infra_preflight(d,m,plan):
    infra_idle(m);need(a.hosting_plan(c,m,d)==plan['details'],'CUTOVER_INFRA_PLAN_DRIFT');row,cmd,service_config=c.checked_config(RUNNER)
    admission.verify_existing_mount(service_config,row)
    need(admission.old_snapshot(c,row,True),'CUTOVER_RUNNER_RUNTIME_NOT_IDLE')
    if os.path.lexists(admission.HOST):admission.check_dir(admission.HOST)
    # Validate the candidate's new read-only mount against the actual Compose
    # resolver before beginning the maintenance window or platform migration.
    svc=service(plan,RUNNER);base=a.compose_json(c,cmd)
    with tempfile.TemporaryDirectory(prefix='zb-admission-overlay-',dir=d) as tmp:
        p=P(tmp)/'runner.json';policy=ops.planned_policy(plan);p.write_bytes(canonical(admission.overlay(svc,policy=policy))+b'\n');admission.check_resolved(base,a.compose_json(c,cmd+['-f',str(p)]),svc,policy=policy)

def original(m,name):return m['SERVICES'][name]
def old_row(m,name):
    row=c.inspect(c.D,'container',name);e=original(m,name)
    need(row['Id']==e['id'] and row['Image']==e['image_id'],'CUTOVER_OLD_CONTAINER_DRIFT:'+name);return row

def stopped(row):return not row['State']['Running'] and not row['State'].get('Restarting',False) and row['HostConfig']['RestartPolicy']['Name'] in ('','no')

def stop_old(m,name,record,drain_guard=None):
    row=old_row(m,name);need(row['State']['Running'],'CUTOVER_EXPECTED_OLD_RUNNING:'+name);policy=row['HostConfig']['RestartPolicy'];need(policy['Name'] in ('no','','always','unless-stopped','on-failure'),'CUTOVER_RESTART_POLICY')
    need(name in STOP_GRACE and (name!=RUNNER or callable(drain_guard)),'CUTOVER_RUNNER_DRAIN_GUARD_REQUIRED')
    if name==RUNNER:drain_guard()
    record('stop-intent',{'name':name,'id':row['Id'],'restart_policy':policy})
    command(c.D+['update','--restart=no',row['Id']],30)
    # Only the stateless signer and a closed, drained Runner may be killed
    # by Docker after the grace period. The worker must exit cleanly.
    if name==RUNNER:drain_guard()
    try:command(c.D+['stop','--signal','SIGTERM','--timeout',STOP_GRACE[name],row['Id']],STOP_OBSERVATION_TIMEOUT[name])
    except subprocess.TimeoutExpired:
        # Killing the docker CLI does not cancel dockerd's stop request.
        # Observe the exact original container once; never resend or kill it.
        after=old_row(m,name)
        if not stopped(after) or after['State'].get('Status')!='exited':raise
    else:after=old_row(m,name)
    need(stopped(after) and after['State'].get('Status','exited')=='exited','CUTOVER_STOP_POSTCONDITION:'+name)
    if name in (WORKER,AUTH):need(after['State']['ExitCode']==0 and not after['State'].get('OOMKilled',False),'CUTOVER_PROTECTED_SERVICE_DRAIN_NOT_CLEAN:'+name)
    if name==RUNNER:need(not after['State'].get('OOMKilled',False) and after['State']['ExitCode'] in (0,137,143),'CUTOVER_RUNNER_STOP_RESULT')
    record('stopped',{'name':name,'id':row['Id'],'exit_code':after['State']['ExitCode']});return policy

def web_fenced(m):
    shared_health();db_identity(m);need(all(stopped(old_row(m,n)) for n in WEB_ORDER),'CUTOVER_WEB_NOT_FENCED');need(quiet(),'CUTOVER_FENCED_WORKLOAD_NOT_IDLE')

def infra_fenced(m):
    r=old_row(m,RUNNER);need(stopped(r),'CUTOVER_RUNNER_NOT_FENCED');need(admission.old_marker(admission.old_path(r)) is None,'CUTOVER_OLD_RUNNER_GATE_REOPENED');infra_idle(m)

def service(plan,name):
    rows=[x for x in plan['services'] if x['name']==name];need(len(rows)==1,'CUTOVER_SERVICE_NOT_PLANNED');return rows[0]
def candidate_row(plan,name):
    svc=service(plan,name);r=c.inspect(c.D,'container',name);need(r['Image']==svc['candidate_image_id'] and ops.service_labels(r,svc),'CUTOVER_CANDIDATE_CONTAINER_DRIFT:'+name);return r

def infra_candidate(m,plan,opened):
    r=candidate_row(plan,RUNNER);need(r['State']['Running'] and r['State'].get('Health',{}).get('Status')=='healthy','CUTOVER_RUNNER_HEALTH');admission.probe(c,service(plan,RUNNER),r['Id'],opened);hosting.gateway_ready(c,m,plan['details'])
    need(a.read(hosting.POLICY)==plan['details']['candidate_policy'],'CUTOVER_HOSTING_POLICY_DRIFT')

def validate_phase(state,phase):
    need(phase in NEXT and state['status']==NEXT[phase][0],'CUTOVER_PHASE_ORDER')

def request(s,digest,operation,phase=None):
    need(operation in ('cutover-status','cutover-submit') and (phase in NEXT if operation=='cutover-submit' else phase is None),'CUTOVER_RPC_OPERATION');return {'operation':operation,'scope':s,'code_sha256':digest,'phase':phase,'nonce':secrets.token_hex(32)}

def validate_request(doc,s,digest):
    need(type(doc) is dict and set(doc)=={'operation','scope','code_sha256','phase','nonce'} and doc['scope']==s and doc['code_sha256']==digest and isinstance(doc['nonce'],str) and HEX.fullmatch(doc['nonce']),'CUTOVER_RPC_SCOPE')
    need((doc['operation']=='cutover-status' and doc['phase'] is None) or (doc['operation']=='cutover-submit' and doc['phase'] in NEXT),'CUTOVER_RPC_OPERATION')

def endpoint(s,digest):
    d,m,plan,code,p=installed(s,digest,'infra');require_approval(d,s,digest)
    raw=sys.stdin.buffer.read(8193);need(len(raw)<=8192,'CUTOVER_RPC_SIZE');doc=json.loads(raw)
    # Do not return the old mutation_authorized=false challenge after the
    # operator has installed a mutating protocol. Status uses the new schema.
    validate_request(doc,s,digest)
    if doc['operation']=='cutover-submit':
        fd=engine.lock(BASE/'deployment.lock')
        try:
            state=load_state(d,'infra',s,digest);validate_phase(state,doc['phase']);prior=state['status'];set_state(d,'infra',state,'submitted',phase=doc['phase'],prior=prior)
            try:systemd_submit(code,s,digest,'infra',doc['phase'])
            except BaseException:set_state(d,'infra',state,'blocked',error='SUBMISSION_OUTCOME_REVIEW');raise
        finally:os.close(fd)
    state=load_state(d,'infra',s,digest);status=state['status'];phase=state.get('phase')
    # Do not trust a stale phase receipt as a live fence. Only verify after the
    # job has journaled a terminal state; running jobs have no usable proof.
    if status=='fenced':infra_fenced(m)
    elif status=='activated':infra_candidate(m,plan,False)
    elif status=='opened':infra_candidate(m,plan,True)
    active=bool(phase and unit_active(unit(s,'infra',phase,digest)))
    if status in ('submitted','running') and not active:status='interrupted-or-inactive'
    print(json.dumps({'scope':s,'code_sha256':digest,'nonce':doc['nonce'],'status':status,'phase':phase,'systemd_active':active},sort_keys=True),flush=True)

def rpc(s,digest,operation,phase=None):
    d,m,plan,code,p=installed(s,digest,'web');require_approval(d,s,digest);safe(p/'identity');safe(p/'known_hosts')
    doc=request(s,digest,operation,phase)
    cmd=['/usr/bin/ssh','-F','/dev/null','-T','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519','-o','UserKnownHostsFile='+str(p/'known_hosts'),'-o','GlobalKnownHostsFile=/dev/null','-o','ConnectTimeout=10','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','IdentityAgent=none','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-i',str(p/'identity'),peer.USER+'@'+m['HOSTS']['infra'][0],'zoebuild-deploy-peer-v1']
    result=subprocess.run(cmd,input=canonical(doc)+b'\n',capture_output=True,timeout=45);need(result.returncode==0 and len(result.stdout)<=8192,'CUTOVER_PEER_RPC_FAILED')
    res=json.loads(result.stdout);need(set(res)=={'scope','code_sha256','nonce','status','phase','systemd_active'} and res['scope']==s and res['code_sha256']==digest and res['nonce']==doc['nonce'],'CUTOVER_RPC_RESPONSE_IDENTITY');return res

def remote_phase(s,digest,phase,record):
    before=rpc(s,digest,'cutover-status');validate_phase(before,phase);record('infra-phase-submit',{'phase':phase});rpc(s,digest,'cutover-submit',phase)
    deadline=time.monotonic()+1500
    while True:
        p=rpc(s,digest,'cutover-status')
        if p['status']==NEXT[phase][1]:record('infra-phase-verified',{'phase':phase,'status':p['status']});return
        need(p['status'] in ('submitted','running') and time.monotonic()<deadline,'CUTOVER_INFRA_PHASE_BLOCKED:'+phase);time.sleep(3)

def migration_authority_probe(m,sql):
    db_identity(m);network=c.inspect(c.D,'network',authority.NET);pg=c.inspect(c.D,'container',authority.PG)
    need(network.get('Internal') is True and network.get('Driver')=='bridge' and not any((pg.get('NetworkSettings',{}).get('Ports') or {}).values()) and authority.NET in pg['NetworkSettings']['Networks'],'CUTOVER_DB_NETWORK_SCOPE')
    ip=pg['NetworkSettings']['Networks'][authority.NET]['IPAddress'];u=pwd.getpwnam('deploy');secret=P(u.pw_dir)/'.local/share/zoeskoul-db17-hotfix/db5a-stage/migration-url';st=secret.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid in (0,u.pw_uid) and not st.st_mode&0o077 and 0<st.st_size<=16384,'CUTOVER_CREDENTIAL_FILE')
    raw=authority.validate_url(secret.read_bytes());ref=m['IMAGES']['app'];need(c.valid_image(c.inspect(c.D,'image',ref),ref),'CUTOVER_DB_PROBE_IMAGE')
    cmd=c.D+['run','--rm','-i','--pull','never','--network',authority.NET,'--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--workdir','/app/packages/db','--entrypoint','node',ref,'-e',authority.NODE,sql]
    p=subprocess.run(cmd,input=raw,capture_output=True,timeout=60);need(p.returncode==0,'CUTOVER_MIGRATION_PROBE_FAILED');v=json.loads(p.stdout);need(v['prisma_cli_present'] is True and v['schema_present'] is True,'CUTOVER_MIGRATION_CLI_REQUIRED');return raw,v['checks'],ip

def fresh_authority(m):
    raw,r,ip=migration_authority_probe(m,authority.SQL);need(not authority.validate_result(r,ip) and authority.guard_report(r)['diagnosis']=='authority-present','CUTOVER_FRESH_MIGRATION_AUTHORITY');return raw

def routine_migration_authority(m,plan,roles):
    raw,row,ip=migration_authority_probe(m,authority.routine_sql(plan,roles));identity=authority.identity_report(row,ip)
    need(all(x is True for x in identity['checks'].values()) and identity['effective_role_mode']=='documented-owner' and row.get('ddl_authority') is True and row.get('ledger_access') is True,'ROUTINE_MIGRATION_AUTHORITY')
    return raw

def restart_receiver(m,policy,record):
    row=old_row(m,RECEIVER);need(stopped(row),'CUTOVER_RECEIVER_NOT_STOPPED');name=policy['Name'] or 'no';value=name+(':'+str(policy['MaximumRetryCount']) if name=='on-failure' and policy['MaximumRetryCount'] else '')
    record('receiver-restart-intent',{'id':row['Id'],'restart':value});command(c.D+['update','--restart='+value,row['Id']],30);command(c.D+['start',row['Id']],60)
    deadline=time.monotonic()+120
    while True:
        r=old_row(m,RECEIVER);need(r['State']['Running'],'CUTOVER_RECEIVER_EXITED')
        if r['State'].get('Health',{}).get('Status')=='healthy':break
        need(time.monotonic()<deadline,'CUTOVER_RECEIVER_HEALTH_TIMEOUT');time.sleep(2)
    record('receiver-restarted',{'id':row['Id']})

def overlay_directory(d,digest=None):
    p=attempt_prefix(d,digest).with_suffix('.overlays')
    if not p.exists():p.mkdir(mode=0o700)
    safe(p,True);return p

def infra_run(d,m,plan,s,digest,phase,state,record):
    need(state['status']=='submitted' and state['phase']==phase and state['prior']==NEXT[phase][0],'CUTOVER_INFRA_SUBMISSION_STATE')
    set_state(d,'infra',state,'running')
    if phase=='fence':
        infra_preflight(d,m,plan);guard=admission.drain_old(c,lambda:old_row(m,RUNNER),lambda:infra_idle(m),record);stop_old(m,RUNNER,record,guard);infra_fenced(m)
    elif phase=='activate':
        fence=lambda:infra_fenced(m);fence();hosting.switch(c,m,plan,d,fence,record)
        svc=service(plan,RUNNER);cid=ops.recreate_stopped(c,plan,svc,overlay_directory(d,digest),'candidate',fence,record)
        # The old container has now been replaced; require the exact stopped
        # candidate + closed admission, not the obsolete container identity.
        def candidate_fence():
            r=candidate_row(plan,RUNNER);need(r['Id']==cid and not r['State']['Running'] and not admission.check_dir(admission.HOST),'CUTOVER_CANDIDATE_RUNNER_NOT_FENCED');infra_idle(m)
        ops.start_prepared(c,plan,svc,cid,'candidate',candidate_fence,record,timeout=900);infra_candidate(m,plan,False)
    elif phase=='open':
        infra_candidate(m,plan,False);r=candidate_row(plan,RUNNER);admission.change_gate(c,service(plan,RUNNER),r['Id'],True,lambda:infra_candidate(m,plan,False),record);infra_candidate(m,plan,True)
    set_state(d,'infra',state,NEXT[phase][1],finished=now());record('infra-phase-complete',{'phase':phase})

def web_run(d,m,plan,s,digest,state,record):
    need(state['status']=='submitted','CUTOVER_WEB_SUBMISSION_STATE');set_state(d,'web',state,'running')
    proof=web_preflight(d,m,plan,s);need(rpc(s,digest,'cutover-status')['status']=='new','CUTOVER_INFRA_NOT_NEW')
    record('maintenance-started',{'shared_web_preserved':True})
    stop_old(m,WEB,record)
    # Allow admitted generation to finish with the old worker and Runner still
    # running. No cancellation, checkpoint deletion, or forced kill.
    deadline=time.monotonic()+180
    while not quiet():need(time.monotonic()<deadline,'CUTOVER_DRAIN_TIMEOUT');time.sleep(3)
    stop_old(m,WORKER,record);receiver_policy=stop_old(m,RECEIVER,record);stop_old(m,AUTH,record);stop_old(m,SIGNER,record)
    web_fenced(m);remote_phase(s,digest,'fence',record)
    def fence():web_fenced(m);need(rpc(s,digest,'cutover-status')['status']=='fenced','CUTOVER_INFRA_FENCE_LOST')
    fence();record('fresh-backup-intent');backup=engine.verify_backup('web',c.backup('web'));record('fresh-backup-verified',{'backup':backup})
    credential=fresh_authority(m);fence();ops.migrate(c,m,plan,proof,backup,fence,record,admin,credential);del credential
    # All old application writers are stopped. Only the reviewed, applied
    # migration may be followed by activating the new infrastructure.
    fence();remote_phase(s,digest,'activate',record)
    # Keep the public Web stopped until new dependencies are healthy.
    def public_fence():
        shared_health();need(not c.inspect(c.D,'container',WEB)['State']['Running'],'CUTOVER_PUBLIC_WEB_NOT_STOPPED');need(rpc(s,digest,'cutover-status')['status']=='activated','CUTOVER_INFRA_NOT_CLOSED_CANDIDATE')
    for name in (AUTH,SIGNER,WORKER,WEB):
        svc=service(plan,name);cid=ops.recreate_stopped(c,plan,svc,overlay_directory(d,digest),'candidate',public_fence,record)
        if name!=WEB:ops.start_prepared(c,plan,svc,cid,'candidate',public_fence,record)
    restart_receiver(m,receiver_policy,record);public_fence()
    # Candidate dependencies are healthy, but no public generation admission
    # exists until the new Web starts. Open Runner, then start Web last.
    remote_phase(s,digest,'open',record)
    def open_fence():shared_health();need(not c.inspect(c.D,'container',WEB)['State']['Running'],'CUTOVER_PUBLIC_WEB_NOT_STOPPED');need(rpc(s,digest,'cutover-status')['status']=='opened','CUTOVER_RUNNER_NOT_OPEN')
    svc=service(plan,WEB);row=candidate_row(plan,WEB);cid=row['Id'];policy=row['HostConfig']['RestartPolicy'];record('candidate-web-restart-policy-intent',{'id':cid,'policy':policy});command(c.D+['update','--restart=no',cid],30)
    ops.start_prepared(c,plan,svc,cid,'candidate',open_fence,record)
    engine.health('web');shared_health();need(rpc(s,digest,'cutover-status')['status']=='opened','CUTOVER_INFRA_FINAL_HEALTH')
    value=policy['Name'] or 'no';value+=(':'+str(policy['MaximumRetryCount']) if value=='on-failure' and policy['MaximumRetryCount'] else '');command(c.D+['update','--restart='+value,cid],30);record('candidate-web-restart-policy-restored',{'id':cid,'policy':policy})
    record('technical-health-passed',{'customer_acceptance':False,'rollback_compatibility':False,'images_removed':False});set_state(d,'web',state,'technical-activation-passed',finished=now(),customer_acceptance=False,rollback_compatibility_verified=False,cleanup_performed=False)
    print('TECHNICAL_ACTIVATION=PASS CUSTOMER_ACCEPTANCE=PENDING',flush=True)

def run(role,s,digest,phase):
    d,m,plan,code,p=installed(s,digest,role);require_approval(d,s,digest)
    # Endpoint may hold this lock briefly while systemd creates the unit.
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
    state=load_state(d,role,s,digest);record=recorder(d,role,s,digest,state)
    try:
        if role=='infra':infra_run(d,m,plan,s,digest,phase,state,record)
        else:need(phase=='deploy','CUTOVER_WEB_PHASE');web_run(d,m,plan,s,digest,state,record)
    except BaseException as exc:
        # No automatic database restore or old-image restart after an uncertain
        # migration/activation. Preserve exact event history for reconciliation.
        error=str(exc) if isinstance(exc,RuntimeError) and re.fullmatch(r'[A-Z0-9_:.-]+',str(exc)) else type(exc).__name__
        set_state(d,role,state,'blocked',error=error,finished=now());raise RuntimeError(error) from None
    finally:os.close(fd)

def submit_web(s,digest):
    d,m,plan,code,p=installed(s,digest,'web');require_approval(d,s,digest);fd=engine.lock(BASE/'deployment.lock')
    try:
        state=load_state(d,'web',s,digest);need(state['status']=='new','CUTOVER_PRIOR_ATTEMPT_REVIEW');need(rpc(s,digest,'cutover-status')['status']=='new','CUTOVER_INFRA_NOT_NEW')
        set_state(d,'web',state,'submitted',phase='deploy',started=now())
        try:n=systemd_submit(code,s,digest,'web','deploy')
        except BaseException:set_state(d,'web',state,'blocked',error='SUBMISSION_OUTCOME_REVIEW');raise
        print('DURABLE_TECHNICAL_CUTOVER_SUBMITTED='+n,flush=True)
    finally:os.close(fd)

def status(role,s,digest):
    d,m,plan,code,p=installed(s,digest,role);state=load_state(d,role,s,digest);phase=state.get('phase');active=bool(phase and unit_active(unit(s,role,phase,digest)))
    if state['status'] in ('submitted','running') and not active:state['status']='interrupted-or-inactive'
    state['systemd_active']=active;print(json.dumps(state,indent=2,sort_keys=True),flush=True)

# A failed installer can leave an immutable code package on one host but no
# approval or submitted job. Never replace a receipt after authorization or
# mutation. Probe both hosts under their existing deployment locks; leave all
# installed code, original preparation evidence and peer credentials intact.
RECOVERY_PROBE=r'''import base64,hashlib,json,os,pathlib,subprocess,sys,fcntl
role,scope_json,old,encoded,pin=sys.argv[1:]
raw=base64.b64decode(encoded,validate=True)
assert hashlib.sha256(raw).hexdigest()==pin
g={'__name__':'peer_recovery_probe'};exec(compile(raw,'peer.py','exec'),g)
s=json.loads(scope_json);assert s==g['scope'](s['run_id'],s['manifest_sha256'],s['web_plan'],s['infra_plan'])
d,m,plan=g['prepared'](s,role);P=pathlib.Path
lock=P('/var/lib/zoebuild-deploy/deployment.lock');g['check_path'](lock)
fd=os.open(lock,os.O_RDWR|os.O_NOFOLLOW)
try:
 fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
 d,m,plan=g['prepared'](s,role)
 for n in ('technical-cutover-approval.json','technical-cutover-web.json','technical-cutover-infra.json','technical-cutover-overlays','technical-cutover-retry-authorization.json','pre-migration-recovery.json'):
  assert not os.path.lexists(d/n),'CUTOVER_ALREADY_AUTHORIZED_OR_MUTATED:'+n
 assert not list(d.glob('technical-cutover-attempt-*')),'CUTOVER_ATTEMPT_ALREADY_AUTHORIZED_OR_MUTATED'
 p=d/'coordinator-peer';g['check_path'](p,True);g['check_path'](p/'scope.json');assert g['read'](p/'scope.json')==s
 if role=='infra':
  g['check_path'](p/'endpoint.py');assert (p/'endpoint.py').read_bytes()==raw and not os.path.lexists(p/'endpoint.pre-cutover.py'),'CUTOVER_ENDPOINT_ALREADY_AUTHORIZED'
 code=d/('cutover-code-'+old)
 if os.path.lexists(code):
  g['check_path'](code,True);g['check_path'](code/'package.zip');assert hashlib.sha256((code/'package.zip').read_bytes()).hexdigest()==old,'CUTOVER_OLD_CODE_DRIFT'
 for phase in (('deploy',) if role=='web' else ('fence','activate','open')):
  unit='zoebuild-cutover-'+role+'-'+phase+'-'+s['run_id'][:16]+'.service'
  for candidate in (unit,unit.removesuffix('.service')+'-'+old[:16]+'.service'):
   out=subprocess.run(['systemctl','show','-p','LoadState','-p','ActiveState',candidate],capture_output=True,text=True,timeout=15)
   assert out.returncode in (0,1,4) and set(out.stdout.splitlines())=={'LoadState=not-found','ActiveState=inactive'},'CUTOVER_UNIT_EXISTS_OR_UNKNOWN'
 for name in (m['WEB_NAMES'] if role=='web' else m['INFRA_NAMES']):
  row=json.loads(subprocess.check_output(['/usr/bin/docker','--host','unix:///var/run/docker.sock','container','inspect',name],stderr=subprocess.DEVNULL,timeout=15))[0]
  assert row['State']['Running'],'CUTOVER_ORIGINAL_SERVICE_STOPPED:'+name
  if name in m['SERVICES']:
   oldrow=m['SERVICES'][name];assert row['Id']==oldrow['id'] and row['Image']==oldrow['image_id'],'CUTOVER_ORIGINAL_SERVICE_DRIFT:'+name
 print('CUTOVER_UNSUBMITTED_VERIFIED=PASS ROLE='+role,flush=True)
finally:os.close(fd)
'''

def recover_unsubmitted(m,s,r,digest):
    need(r.is_file() and not r.is_symlink(),'CUTOVER_LOCAL_RECEIPT_MISSING')
    original=r.read_bytes();prior=json.loads(original)
    need(prior['schema']==1 and prior['scope']==s and 'retry_of' not in prior,'CUTOVER_LOCAL_RECEIPT_SCOPE')
    old=hash_id(prior['code_sha256']);need(old!=digest,'CUTOVER_CODE_UNCHANGED_USE_ORIGINAL')
    src=(HERE/'coordinator_peer.py').read_bytes()
    for role in ('web','infra'):
        args=(role,json.dumps(s,sort_keys=True),old,base64.b64encode(src).decode(),sha(src))
        engine.ssh(m,role,'sudo /usr/bin/python3 -I -B -c '+shlex.quote(RECOVERY_PROBE)+' '+' '.join(shlex.quote(x) for x in args))
    need(r.read_bytes()==original,'CUTOVER_LOCAL_RECEIPT_CHANGED')
    archived=r.with_name(r.stem+'.unsubmitted-'+old+'.json')
    if os.path.lexists(archived):need(archived.is_file() and not archived.is_symlink() and archived.read_bytes()==original,'CUTOVER_ARCHIVE_CONFLICT')
    else:os.link(r,archived)
    r.unlink();fd=os.open(r.parent,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
    print('CUTOVER_UNSUBMITTED_RECEIPT_ARCHIVED='+str(archived),flush=True)
    print('PRODUCTION_ACTIVATION=NOT_PERFORMED',flush=True)

def lifecycle_rehearsal_path(d,digest):return attempt_prefix(d,digest).with_suffix('.lifecycle-rehearsal.json')

def lifecycle_rehearsal_evidence(s,digest,parent,svc):
    return {'schema':1,'scope':s,'code_sha256':digest,'parent_code_sha256':parent,'status':'passed','images':[svc['old_image_id'],svc['candidate_image_id']],'fixture_only':True}

def require_lifecycle_rehearsal(d,m,plan,s,digest,parent):
    p=lifecycle_rehearsal_path(d,digest);safe(p);need(read(p)==lifecycle_rehearsal_evidence(s,digest,parent,service(plan,RUNNER)),'CUTOVER_LIFECYCLE_REHEARSAL_REQUIRED')

def fixture_gate_js(opened):
    # Check the exported class rather than a separately spelled error name.
    return ("import('./dist/services/build/zoebuildPreviewAdmission.js').then(m=>{"
            "if(typeof m.assertZoebuildPreviewAdmissionOpen!=='function'||typeof m.ZoebuildPreviewMaintenanceError!=='function')process.exit(23);"
            "let open=false;try{m.assertZoebuildPreviewAdmissionOpen();open=true}"
            "catch(e){if(!(e instanceof m.ZoebuildPreviewMaintenanceError))process.exit(21)}"
            "if(open!=="+str(opened).lower()+")process.exit(22)}).catch(()=>process.exit(24))")

def fixture_gate(cid,opened):
    try:command(c.D+['exec',cid,'node','-e',fixture_gate_js(opened)],20)
    except subprocess.CalledProcessError as e:
        reason={21:'UNEXPECTED_ERROR',22:'STATE_MISMATCH',23:'EXPORT_CONTRACT',24:'IMPORT_OR_PROBE_ERROR'}.get(e.returncode,'EXEC_FAILED')
        raise RuntimeError('CUTOVER_LIFECYCLE_FIXTURE_GATE_'+('OPEN' if opened else 'CLOSED')+'_'+reason) from None
    except subprocess.SubprocessError:raise RuntimeError('CUTOVER_LIFECYCLE_FIXTURE_GATE_'+('OPEN' if opened else 'CLOSED')+'_EXEC_FAILED') from None

def rehearse_image(d,svc,mode):
    expected,ref=svc['old_image_id' if mode=='rollback' else 'candidate_image_id'],svc['rollback_image' if mode=='rollback' else 'candidate_image']
    label=secrets.token_hex(16);name='zb-lifecycle-fixture-'+label
    with tempfile.TemporaryDirectory(prefix='lifecycle-fixture-',dir=d) as tmp:
        path=P(tmp);os.chmod(path,0o755);(path/'open').touch(mode=0o644);os.chmod(path/'open',0o644)
        args=c.D+['run','--detach','--name',name,'--label','org.zoebuild.lifecycle-fixture='+label,'--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','128m','--no-healthcheck','--workdir','/app/apps/runner','--mount','type=bind,src='+str(path)+',dst='+admission.TARGET+',readonly','--entrypoint','node',ref,'-e','setInterval(()=>{},1000)']
        cid=None
        try:
            # Never run the production server or connect a fixture to a real
            # executor, credential, ingress, database or admission directory.
            raw=subprocess.check_output(args,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60).strip();cid=hash_id(raw)
            r=c.inspect(c.D,'container',cid);need(r['Id']==cid and r['Image']==expected and r['Config']['Labels']['org.zoebuild.lifecycle-fixture']==label and r['HostConfig']['NetworkMode']=='none' and r['HostConfig']['ReadonlyRootfs'] is True and r['HostConfig']['Privileged'] is False and r['State']['Running'],'CUTOVER_LIFECYCLE_FIXTURE_IDENTITY')
            need(len(r['Mounts'])==1 and r['Mounts'][0]['Source']==str(path) and r['Mounts'][0]['Destination']==admission.TARGET and r['Mounts'][0]['RW'] is False,'CUTOVER_LIFECYCLE_FIXTURE_MOUNT')
            fixture_gate(cid,True);(path/'open').unlink();fixture_gate(cid,False)
            command(c.D+['stop','--signal','SIGTERM','--timeout','20',cid],90)
            r=c.inspect(c.D,'container',cid);need(not r['State']['Running'] and not r['State'].get('OOMKilled') and r['State']['ExitCode'] in (0,137,143),'CUTOVER_LIFECYCLE_FIXTURE_STOP')
            print('LIFECYCLE_IMAGE_FIXTURE=PASS MODE='+mode+' EXIT='+str(r['State']['ExitCode']),flush=True)
        finally:
            # Reconcile only the uniquely named, labelled disposable fixture,
            # including a docker run whose client outcome was uncertain.
            ids=c.out(c.D+['ps','-aq','--no-trunc','--filter','label=org.zoebuild.lifecycle-fixture='+label]).splitlines()
            need(len(ids)<=1,'CUTOVER_LIFECYCLE_FIXTURE_AMBIGUOUS')
            if ids:
                r=c.inspect(c.D,'container',ids[0]);need(r['Name']=='/'+name and r['Image']==expected and r['Config']['Labels']['org.zoebuild.lifecycle-fixture']==label and (cid is None or cid==r['Id']),'CUTOVER_LIFECYCLE_FIXTURE_CLEANUP_SCOPE')
                command(c.D+['rm','-f',r['Id']],30)

def lifecycle_rehearse(role,s,digest,parent):
    need(role=='infra' and parent==FENCE_RECOVERED_PARENT,'CUTOVER_LIFECYCLE_REHEARSAL_SCOPE')
    d,m,plan,code,p=installed(s,digest,role);fd=engine.lock(BASE/'deployment.lock')
    try:
        need(load_state(d,role,s,digest)['status']=='new' and not os.path.lexists(approve_path(d,digest)),'CUTOVER_LIFECYCLE_REHEARSAL_ALREADY_AUTHORIZED')
        old,_=fence_retry_proof(d,m,plan,s,digest,parent,role);safe(p/'endpoint.py');need((p/'endpoint.py').read_bytes()==endpoint_bytes(old,s,parent),'CUTOVER_LIFECYCLE_PEER_DRIFT');ops.verify_files(c,plan);engine.health(role);infra_preflight(d,m,plan)
        svc=service(plan,RUNNER);before=c.snapshot(c.D);gate=admission.old_path(old_row(m,RUNNER));marker=admission.old_marker(gate)
        need(marker is not None,'CUTOVER_LIFECYCLE_OLD_GATE_CLOSED')
        for mode in ('rollback','candidate'):
            ops.exact_service(c,plan,svc,mode);rehearse_image(d,svc,mode)
        need(c.snapshot(c.D)==before and admission.old_marker(gate)==marker,'CUTOVER_LIFECYCLE_PRODUCTION_DRIFT')
        infra_preflight(d,m,plan);engine.health(role)
        peer.install_exact(lifecycle_rehearsal_path(d,digest),canonical(lifecycle_rehearsal_evidence(s,digest,parent,svc))+b'\n')
        print('CANONICAL_RUNNER_LIFECYCLE_REHEARSAL=PASS',flush=True);print('NO_PRODUCTION_ADMISSION_OR_SHUTDOWN_CHANGE=YES',flush=True)
    finally:os.close(fd)


def local_lifecycle_receipt(r,digest):return r.with_name(r.stem+'.lifecycle-rehearsal-'+digest+'.json')

def local_lifecycle_value(s,digest,parent):return {'schema':1,'scope':s,'code_sha256':digest,'parent_code_sha256':parent,'status':'passed'}

def check_local_lifecycle(r,s,digest,parent):
    p=local_lifecycle_receipt(r,digest);need(p.is_file() and not p.is_symlink() and read(p)==local_lifecycle_value(s,digest,parent),'CUTOVER_RUN_LIFECYCLE_REHEARSAL_FIRST')

def local(m,receipt,web,infra,action):
    s=peer.scope(receipt['run_id'],receipt['manifest_sha256'],web,infra);raw=package();digest=sha(raw)
    r=engine.receipt_path(m).with_suffix('.cutover.json')
    if action=='cutover-recover-unsubmitted':
        recover_unsubmitted(m,s,r,digest);return
    parent='-'
    if action in ('cutover-retry','cutover-lifecycle-rehearsal'):
        need(r.is_file() and not r.is_symlink(),'CUTOVER_LOCAL_RECEIPT_MISSING')
        prior=read(r);need(prior['schema']==1 and prior['scope']==s,'CUTOVER_LOCAL_RECEIPT_SCOPE')
        if action=='cutover-lifecycle-rehearsal':
            parent=hash_id(prior['code_sha256']);need(parent==FENCE_RECOVERED_PARENT and parent!=digest,'CUTOVER_LIFECYCLE_REHEARSAL_PARENT')
        elif prior['code_sha256']==digest and 'retry_of' in prior:
            parent=hash_id(prior['retry_of']);archive=r.with_name(r.stem+'.recovered-'+parent+'.json')
            need(archive.is_file() and not archive.is_symlink(),'CUTOVER_RETRY_RECEIPT_ARCHIVE')
            v=read(archive);need(v['schema']==1 and v['scope']==s and v['code_sha256']==parent,'CUTOVER_RETRY_RECEIPT_ARCHIVE')
            if parent==FENCE_RECOVERED_PARENT:check_local_lifecycle(r,s,digest,parent)
        else:
            parent=hash_id(prior['code_sha256']);need(parent!=digest and ('retry_of' not in prior or parent==FENCE_RECOVERED_PARENT),'CUTOVER_RETRY_CODE_CHANGED_RECONCILE')
            if parent==FENCE_RECOVERED_PARENT:check_local_lifecycle(r,s,digest,parent)
            archive=r.with_name(r.stem+'.recovered-'+parent+'.json');old=r.read_bytes()
            if os.path.lexists(archive):need(archive.is_file() and not archive.is_symlink() and archive.read_bytes()==old,'CUTOVER_RETRY_RECEIPT_ARCHIVE')
            else:os.link(r,archive)
            need(r.read_bytes()==old,'CUTOVER_LOCAL_RECEIPT_CHANGED');save(r,{'schema':1,'scope':s,'code_sha256':digest,'retry_of':parent})
            print('CUTOVER_PRIOR_RECEIPT_ARCHIVED='+str(archive),flush=True)
    if r.exists():
        prior=read(r);need(prior['scope']==s,'CUTOVER_LOCAL_RECEIPT_SCOPE');hash_id(prior['code_sha256'])
        need(action!='deploy' or 'retry_of' not in prior,'CUTOVER_USE_RETRY_COMMAND')
        if action=='cutover-status':digest=prior['code_sha256']
        elif action!='cutover-lifecycle-rehearsal':need(prior['code_sha256']==digest,'CUTOVER_LOCAL_CODE_CHANGED_RECONCILE')
    elif action=='deploy':
        # Authenticate the original enrolled, proof-only endpoint exactly once.
        # A pre-submission interruption can reinstall the same package; the
        # new scoped RPC proves peer identity again before Web submission.
        peer.local(engine,m,receipt,web,infra,'coordinator-peer-status')
        save(r,{'schema':1,'scope':s,'code_sha256':digest})
    else:raise RuntimeError('CUTOVER_LOCAL_RECEIPT_MISSING')
    args=(s['run_id'],s['manifest_sha256'],web,infra,digest)
    def installed_cmd(role,mode):
        q=shlex.quote;path=BASE/'runs'/s['run_id']/('cutover-code-'+digest)/'cutover_coordinator.py';return 'sudo /usr/bin/python3 -I -B '+q(str(path))+' '+ ' '.join(q(x) for x in (mode,role,*args))
    if action=='cutover-status':
        probe="import json,os,pathlib,sys;p=pathlib.Path(sys.argv[1]);role=sys.argv[2];args=sys.argv[3:];assert os.geteuid()==0;print(json.dumps({'role':role,'status':'code-not-installed'}),flush=True) if not p.exists() else os.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),'status',role,*args])"
        for role in ('web','infra'):
            path=BASE/'runs'/s['run_id']/('cutover-code-'+digest)/'cutover_coordinator.py'
            engine.ssh(m,role,'sudo /usr/bin/python3 -I -B -c '+shlex.quote(probe)+' '+' '.join(shlex.quote(x) for x in (str(path),role,*args)))
        return
    # Both hosts verify the existing enrollment, and submission authenticates
    # the new endpoint before starting the detached Web job.
    with tempfile.TemporaryDirectory(prefix='zb-cutover-package-') as work:
        p=P(work)/'cutover.zip';p.write_bytes(raw)
        for role in (('infra',) if action=='cutover-lifecycle-rehearsal' else ('web','infra') if action=='cutover-retry' else ('infra','web')):
            remote=engine.ssh(m,role,'umask 077; mktemp -d /tmp/zb-cutover.XXXXXXXX',False);need(re.fullmatch(r'/tmp/zb-cutover\.[a-zA-Z0-9]{8}',remote),'CUTOVER_REMOTE_STAGING')
            try:
                from deploy import SSH_OPTIONS
                subprocess.run(['scp',*SSH_OPTIONS,str(p),'deploy@'+m['HOSTS'][role][0]+':'+remote+'/'],check=True,stdin=subprocess.DEVNULL,timeout=300)
                cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(BOOTSTRAP)+' '+' '.join(shlex.quote(x) for x in (role,*args,remote+'/cutover.zip',json.dumps(FILES),parent,'rehearse' if action=='cutover-lifecycle-rehearsal' else 'install'))
                engine.ssh(m,role,cmd)
            finally:
                with contextlib.suppress(Exception):engine.ssh(m,role,'rm -rf -- '+shlex.quote(remote),False)
    if action=='cutover-lifecycle-rehearsal':
        save(local_lifecycle_receipt(r,digest),local_lifecycle_value(s,digest,parent));print('LOCAL_LIFECYCLE_REHEARSAL_RECEIPT=PASS',flush=True);return
    engine.ssh(m,'web',installed_cmd('web','submit'))
    print('TECHNICAL_CUTOVER_CODE_SHA256='+digest,flush=True)

def selftest():
    from unittest.mock import patch
    s=peer.scope('a'*64,'b'*64,'c'*64,'d'*64);digest='e'*64
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('CUTOVER_EXPECTED_REJECTION')
    for phase,(start,end) in NEXT.items():
        validate_phase({'status':start},phase);reject(lambda:validate_phase({'status':end},phase))
        d=request(s,digest,'cutover-submit',phase);validate_request(d,s,digest)
        for bad in (dict(d,phase='shell'),dict(d,code_sha256='f'*64),dict(d,scope=dict(s,run_id='f'*64)),dict(d,operation='exec'),dict(d,argv=['id'])):reject(lambda:validate_request(bad,s,digest))
    need(approval(s,digest)['automatic_rollback'] is False and approval(s,digest)['automatic_cleanup'] is False,'CUTOVER_APPROVAL_TEST')
    compile(BOOTSTRAP,'bootstrap','exec');need(package()==package(),'CUTOVER_DETERMINISTIC_PACKAGE')
    need(stopped({'State':{'Running':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}),'CUTOVER_STOP_TEST')
    need(not stopped({'State':{'Running':False},'HostConfig':{'RestartPolicy':{'Name':'always'}}}),'CUTOVER_RESTART_TEST')
    with tempfile.TemporaryDirectory() as t:
        p=P(t);state=load_state(p,'web',s,digest);set_state(p,'web',state,'submitted',phase='deploy');record=recorder(p,'web',s,digest,state);record('stop-intent',{'name':WEB});need(read(journal_path(p,'web',digest))['events'][0]['event']=='stop-intent','CUTOVER_JOURNAL_TEST');reject(lambda:validate_phase(state,'activate'))
    # Production directories must remain root-owned, even when the local
    # operator runs tests without sudo. Exercise the actual guard separately.
    with tempfile.TemporaryDirectory() as t:
        p=P(t);q=attempt_prefix(p,digest).with_suffix('.overlays')
        q.mkdir(mode=0o700)
        if os.geteuid()==0:
            need(overlay_directory(p,digest)==q,'CUTOVER_ROOT_OVERLAY_TEST')
        else:
            reject(lambda:overlay_directory(p,digest))
        q.chmod(0o755);reject(lambda:overlay_directory(p,digest));q.chmod(0o700)
        q.rmdir();q.symlink_to(p,target_is_directory=True);reject(lambda:overlay_directory(p,digest))
    # Ordered peer submissions and failure on an interrupted remote phase.
    with patch(__name__+'.rpc',side_effect=[{'status':'new'},{'status':'submitted'},{'status':'fenced'}]) as call:
        remote_phase(s,digest,'fence',lambda *_:None);need(call.call_count==3,'CUTOVER_RPC_SEQUENCE')
    with patch(__name__+'.rpc',side_effect=[{'status':'new'},{'status':'submitted'},{'status':'blocked'}]):reject(lambda:remote_phase(s,digest,'fence',lambda *_:None))
    # Exercise the actual web orchestration with mutation adapters replaced by
    # stateful fixtures. Every callback must observe a closed Web boundary.
    from contextlib import ExitStack
    for fail_migration in (False,True):
        events=[];remote={'status':'new'};running={n:True for n in WEB_ORDER};images={n:'old' for n in WEB_ORDER};policy={'Name':'unless-stopped','MaximumRetryCount':0}
        plan={'services':[{'name':n} for n in (AUTH,SIGNER,WORKER,WEB)]}
        def stop(m,n,record):
            need(running[n],'SIM_STOP');running[n]=False;events.append('stop:'+n);return policy
        def phase(s,digest,n,record):
            validate_phase(remote,n);need(not running[WEB],'SIM_PUBLIC_FENCE');remote['status']=NEXT[n][1];events.append('infra:'+n)
        def fence(m):need(not any(running.values()),'SIM_OLD_WRITERS_STOPPED')
        def migrate(*args):
            args[5]();events.append('migration')
            if fail_migration:raise RuntimeError('SIM_MIGRATION_FAILED')
        def recreate(c,plan,svc,d,mode,check,record):
            check();n=svc['name'];need(not running[n],'SIM_RECREATE');images[n]='candidate';events.append('create:'+n);return n
        def start(c,plan,svc,cid,mode,check,record):
            check();n=svc['name'];need(images[n]=='candidate','SIM_CANDIDATE');running[n]=True;events.append('start:'+n)
        def receiver(m,policy,record):running[RECEIVER]=True;events.append('receiver')
        def inspect(*args):return {'State':{'Running':running[args[-1]]}}
        with tempfile.TemporaryDirectory() as t, ExitStack() as stack:
            p=P(t);state=load_state(p,'web',s,digest);set_state(p,'web',state,'submitted')
            # The Compose adapter is simulated, so its scratch directory must
            # also be a fixture. Never replace the production root guard.
            def fixture_overlay(d,digest):
                need(d==p,'SIM_OVERLAY_SCOPE');q=d/'simulated-overlays';q.mkdir(mode=0o700,exist_ok=True)
                st=q.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==os.geteuid() and not st.st_mode&0o077,'SIM_OVERLAY_PATH');return q
            fixtures={'overlay_directory':fixture_overlay,'web_preflight':lambda *_:{},'rpc':lambda *_:dict(remote),'stop_old':stop,'quiet':lambda:True,'web_fenced':fence,'remote_phase':phase,'fresh_authority':lambda *_:b'fixture','shared_health':lambda:None,'restart_receiver':receiver,'candidate_row':lambda plan,n:{'Id':n,'HostConfig':{'RestartPolicy':policy}},'command':lambda *_:None}
            for name,fn in fixtures.items():stack.enter_context(patch(__name__+'.'+name,side_effect=fn))
            for target,name,fn in ((c,'backup',lambda *_:'/fresh'),(c,'inspect',inspect),(engine,'verify_backup',lambda *args:'/fresh'),(engine,'health',lambda *_:None),(ops,'migrate',migrate),(ops,'recreate_stopped',recreate),(ops,'start_prepared',start)):
                stack.enter_context(patch.object(target,name,side_effect=fn))
            if fail_migration:
                reject(lambda:web_run(p,{},plan,s,digest,state,lambda *_:None));need(remote['status']=='fenced' and not any(running.values()) and 'infra:activate' not in events,'SIM_MIGRATION_FAILURE_FENCED')
            else:
                with contextlib.redirect_stdout(io.StringIO()):web_run(p,{},plan,s,digest,state,lambda *_:None)
                need(state['status']=='technical-activation-passed' and all(running.values()) and events.index('migration')<events.index('infra:activate')<events.index('infra:open')<events.index('start:'+WEB),'SIM_COMPLETE_ORDER')
    compile(RECOVERY_PROBE,'recovery','exec')
    with tempfile.TemporaryDirectory() as t:
        r=P(t)/'cutover.json';prior={'schema':1,'scope':s,'code_sha256':'f'*64};save(r,prior)
        # If either host refuses recovery, the original receipt stays intact.
        with patch.object(engine,'ssh',side_effect=[None,RuntimeError('REMOTE_REFUSED')]):reject(lambda:recover_unsubmitted({},s,r,digest))
        need(read(r)==prior,'CUTOVER_RECOVERY_PRESERVE_RECEIPT')
        with patch.object(engine,'ssh') as ssh,contextlib.redirect_stdout(io.StringIO()):
            recover_unsubmitted({},s,r,digest);need(ssh.call_count==2,'CUTOVER_RECOVERY_BOTH_HOSTS')
        need(not r.exists() and read(r.with_name(r.stem+'.unsubmitted-'+'f'*64+'.json'))==prior,'CUTOVER_RECOVERY_ARCHIVE')
    # Exercise real shutdown adapter with mocked Docker calls; the worker must
    # not inherit the bounded signer termination policy.
    for name,grace in STOP_GRACE.items():
        before={'Id':'fixture','State':{'Running':True},'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}}}
        after={'Id':'fixture','State':{'Running':False,'ExitCode':0},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        with patch(__name__+'.old_row',side_effect=[before,after]),patch(__name__+'.command') as cmd:
            if name==RUNNER:
                reject(lambda:stop_old({},name,lambda *_:None));need(not cmd.called,'CUTOVER_RUNNER_UNGUARDED_STOP')
                # Restore fixture sequence after the rejected call.
            else:
                stop_old({},name,lambda *_:None)
            if name!=RUNNER:need(cmd.call_args_list[1].args==(c.D+['stop','--signal','SIGTERM','--timeout',grace,'fixture'],STOP_OBSERVATION_TIMEOUT[name]),'CUTOVER_SHUTDOWN_POLICY')
    with patch(__name__+'.old_row',side_effect=[before,after]),patch(__name__+'.command') as cmd:
        calls=[];stop_old({},RUNNER,lambda *_:None,lambda:calls.append('guard'));need(len(calls)==2 and cmd.call_args_list[1].args==(c.D+['stop','--signal','SIGTERM','--timeout','20','fixture'],180),'CUTOVER_RUNNER_GUARDED_STOP')
    # Actual timeout branch: the final exact observation may prove a clean
    # exit, but a still-running service is never stopped or killed again.
    running={'Id':'fixture','State':{'Running':True,'Status':'running'},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
    settled={'Id':'fixture','State':{'Running':False,'Status':'exited','ExitCode':0},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
    for state in (running,settled):
        events=[]
        with patch(__name__+'.old_row',side_effect=[before,state]),patch(__name__+'.command',side_effect=[None,subprocess.TimeoutExpired('docker',900)]) as cmd:
            try:stop_old({},AUTH,lambda n,d:events.append(n))
            except subprocess.TimeoutExpired:need(state is running,'CUTOVER_SETTLED_TIMEOUT_REJECTED')
            else:need(state is settled,'CUTOVER_RUNNING_TIMEOUT_ACCEPTED')
            need(cmd.call_count==2 and cmd.call_args.args[0][-3:]==['--timeout','-1','fixture'] and events==(['stop-intent','stopped'] if state is settled else ['stop-intent']),'CUTOVER_TIMEOUT_REDISPATCH')
    print('CUTOVER_SERVICE_SHUTDOWN_POLICY_SELF_TEST=PASS (signer and drained Runner bounded; worker protected; no Docker access)')
    import copy, pre_migration_recovery as recovery
    m={'SERVICES':{n:{'id':str(i)} for i,n in enumerate(WEB_ORDER)}}
    original={'role':'web','scope':s,'code_sha256':'f'*64,'status':'blocked','phase':'deploy','error':'TimeoutExpired','events':[{'event':'maintenance-started','details':{'shared_web_preserved':True}}]}
    for n in WEB_ORDER:
        identity={'name':n,'id':m['SERVICES'][n]['id']}
        original['events'].append({'event':'stop-intent','details':dict(identity,restart_policy={'Name':'unless-stopped','MaximumRetryCount':0})})
        if n!=SIGNER:original['events'].append({'event':'stopped','details':dict(identity,exit_code=0)})
    evidence={'status':'recovered','scope':s,'code_sha256':'f'*64,'original_journal_sha256':'1'*64,'finished':'test','events':[{'event':'preflight-started','details':{}},{'event':'preflight-passed','details':{'applied_migrations':158,'infra':'new','original_containers_verified':5}},{'event':'signer-termination-intent','details':{'id':m['SERVICES'][SIGNER]['id']}},{'event':'signer-stopped','details':{}}]}
    for n in recovery.START:
        identity={'name':n,'id':m['SERVICES'][n]['id']}
        evidence['events'] += [{'event':'start-intent','details':identity},{'event':'health-passed','details':identity},{'event':'restart-policy-intent','details':{'name':n,'policy':'unless-stopped'}},{'event':'restart-policy-restored','details':{'name':n}}]
    evidence['events'].append({'event':'original-services-restored','details':{}})
    need(len(validate_recovered(original,evidence,s,'f'*64,'1'*64,m))==5,'CUTOVER_RETRY_EVIDENCE_TEST')
    for edit in (lambda x:x.update(status='running'),lambda x:x.update(original_journal_sha256='2'*64),lambda x:x['events'][1]['details'].update(applied_migrations=159),lambda x:x['events'][4]['details'].update(id='wrong'),lambda x:x['events'].pop(),lambda x:x['events'][6]['details'].update(policy='no')):
        bad=copy.deepcopy(evidence);edit(bad);reject(lambda:validate_recovered(original,bad,s,'f'*64,'1'*64,m))
    with tempfile.TemporaryDirectory() as t:
        d=P(t);old=d/'technical-cutover-web.json';old.write_text('original journal');st=load_state(d,'web',s,digest);set_state(d,'web',st,'submitted');need(old.read_text()=='original journal' and journal_path(d,'web',digest)!=old and journal_path(d,'web',digest)!=journal_path(d,'web','f'*64),'CUTOVER_RETRY_JOURNAL_ISOLATION')
        need(unit(s,'web','deploy',digest)!=unit(s,'web','deploy','f'*64),'CUTOVER_RETRY_UNIT_ISOLATION')
    # Exercise operator retry submission with mocked SSH/SCP (including a
    # rejected infra install), and verify the prior receipt survives both paths.
    with tempfile.TemporaryDirectory() as t:
        root=P(t);receipt=root/'release.json';r=receipt.with_suffix('.cutover.json');prior={'schema':1,'scope':s,'code_sha256':'f'*64};save(r,prior);raw=b'new-code';new=sha(raw)
        mm={'HOSTS':{'web':['web.invalid','web'],'infra':['infra.invalid','infra']}};calls=[]
        def fake_ssh(m,role,cmd,tty=True):
            calls.append((role,cmd))
            if 'mktemp' in cmd:return '/tmp/zb-cutover.ABCDEFGH'
            if role=='infra' and 'sudo' in cmd:raise RuntimeError('SIM_INFRA_INSTALL_REFUSAL')
        with patch.object(engine,'receipt_path',return_value=receipt),patch(__name__+'.package',return_value=raw),patch.object(engine,'ssh',side_effect=fake_ssh),patch.object(subprocess,'run'),contextlib.redirect_stdout(io.StringIO()):
            reject(lambda:local(mm,s,s['web_plan'],s['infra_plan'],'cutover-retry'))
        archived=r.with_name(r.stem+'.recovered-'+'f'*64+'.json')
        need(read(archived)==prior and read(r)=={'schema':1,'scope':s,'code_sha256':new,'retry_of':'f'*64},'CUTOVER_RETRY_LOCAL_RECEIPT')
        need([role for role,cmd in calls if 'sudo' in cmd]==['web','infra'],'CUTOVER_RETRY_NO_SUBMIT_AFTER_REFUSAL')
        calls.clear()
        def ok_ssh(m,role,cmd,tty=True):
            calls.append((role,cmd))
            if 'mktemp' in cmd:return '/tmp/zb-cutover.ABCDEFGH'
        with patch.object(engine,'receipt_path',return_value=receipt),patch(__name__+'.package',return_value=raw),patch.object(engine,'ssh',side_effect=ok_ssh),patch.object(subprocess,'run'),contextlib.redirect_stdout(io.StringIO()):
            local(mm,s,s['web_plan'],s['infra_plan'],'cutover-retry')
        need([role for role,cmd in calls if 'sudo' in cmd]==['web','infra','web'] and calls[-1][1].endswith(new),'CUTOVER_RETRY_SUBMISSION_ORDER')
        need(read(archived)==prior,'CUTOVER_RETRY_ARCHIVE_PRESERVED')
    # Exact second failure and recovery event shapes from both host journals.
    policy={'Name':'unless-stopped','MaximumRetryCount':0};mm={'SERVICES':{n:{'id':str(i)} for i,n in enumerate((*WEB_ORDER,RUNNER))}}
    for role in ('web','infra'):
        parent=FENCE_RECOVERED_PARENT;jh='1'*64;st={'scope':s,'code_sha256':parent,'role':role,'status':'blocked','events':[]};v={'schema':1,'scope':s,'code_sha256':parent,'role':role,'status':'recovered','original_journal_sha256':jh,'finished':'test','events':[]}
        def event(k,details):return {'event':k,'details':details}
        if role=='infra':
            st.update(error='TimeoutExpired',phase='fence',prior='new',events=[event('stop-intent',{'id':mm['SERVICES'][RUNNER]['id'],'name':RUNNER,'restart_policy':policy})]);v['events']=[event('runner-restart-policy-intent',{'id':mm['SERVICES'][RUNNER]['id'],'policy':policy}),event('runner-restart-policy-restored',{})]
        else:
            st.update(error='RuntimeError',phase='deploy',events=[event('maintenance-started',{'shared_web_preserved':True})]);v.update(tool_sha256=FENCE_RECOVERY_TOOL,events=[event('preflight-passed',{'applied_migrations':158,'infra':'blocked-fence','original_containers':5})])
            for n,ex in zip(WEB_ORDER,(1,0,143,0,137)):
                identity={'id':mm['SERVICES'][n]['id'],'name':n};st['events'] += [event('stop-intent',dict(identity,restart_policy=policy)),event('stopped',dict(identity,exit_code=ex))]
            st['events'].append(event('infra-phase-submit',{'phase':'fence'}))
            for n in (AUTH,SIGNER,RECEIVER,WORKER,WEB):
                identity={'id':mm['SERVICES'][n]['id'],'name':n};v['events'] += [event('start-intent',identity),event('health-passed',identity),event('restart-policy-intent',{'name':n,'policy':policy}),event('restart-policy-restored',{'name':n})]
            v['events'].append(event('original-services-restored',{}))
        need(validate_fence_recovery(st,v,s,parent,role,jh,mm)==policy,'CUTOVER_FENCE_RECOVERY_TEST')
        for change in (lambda x:x.update(status='running'),lambda x:x.update(original_journal_sha256='2'*64),lambda x:x['events'].pop(),lambda x:x['events'][0]['details'].update(extra=True)):
            bad=copy.deepcopy(v);change(bad);reject(lambda:validate_fence_recovery(st,bad,s,parent,role,jh,mm))
        bad=copy.deepcopy(st);bad['events'].append(event('migration-started',{}));reject(lambda:validate_fence_recovery(bad,v,s,parent,role,jh,mm))
    with tempfile.TemporaryDirectory() as t:
        root=P(t);receipt=root/'release.json';r=receipt.with_suffix('.cutover.json');prior={'schema':1,'scope':s,'code_sha256':FENCE_RECOVERED_PARENT,'retry_of':'f'*64};save(r,prior);raw=b'lifecycle-code';new=sha(raw);mm={'HOSTS':{'web':['web.invalid','web'],'infra':['infra.invalid','infra']}};calls=[]
        def ssh_rehearse(m,role,cmd,tty=True):
            calls.append((role,cmd))
            if 'mktemp' in cmd:return '/tmp/zb-cutover.ABCDEFGH'
        with patch.object(engine,'receipt_path',return_value=receipt),patch(__name__+'.package',return_value=raw),patch.object(engine,'ssh',side_effect=ssh_rehearse),patch.object(subprocess,'run'),contextlib.redirect_stdout(io.StringIO()):
            reject(lambda:local(mm,s,s['web_plan'],s['infra_plan'],'cutover-retry'));need(not calls and read(r)==prior,'CUTOVER_LIFECYCLE_EARLY_RETRY')
            local(mm,s,s['web_plan'],s['infra_plan'],'cutover-lifecycle-rehearsal')
            need(read(r)==prior and [role for role,cmd in calls if 'sudo' in cmd]==['infra'],'CUTOVER_LIFECYCLE_REHEARSAL_NO_SUBMISSION')
            need(read(local_lifecycle_receipt(r,new))==local_lifecycle_value(s,new,FENCE_RECOVERED_PARENT),'CUTOVER_LIFECYCLE_LOCAL_RECEIPT')
            calls.clear();local(mm,s,s['web_plan'],s['infra_plan'],'cutover-retry')
        need([role for role,cmd in calls if 'sudo' in cmd]==['web','infra','web'] and read(r.with_name(r.stem+'.recovered-'+FENCE_RECOVERED_PARENT+'.json'))==prior,'CUTOVER_FENCE_RETRY_ORDER_AND_ARCHIVE')
    # Exercise the real fixture adapter with mocked Docker; verify that only
    # the disposable container can be removed, including on a failed probe.
    svc={'old_image_id':'old-id','candidate_image_id':'candidate-id','rollback_image':'old-ref','candidate_image':'candidate-ref'}
    with tempfile.TemporaryDirectory() as t:
        for fail in (False,True):
            label='fixture-label';cid='a'*64;fixture={};calls=[]
            def create(args,**kw):
                need(args[:len(c.D)]==c.D and '--network' in args and args[args.index('--network')+1]=='none' and '--read-only' in args and '--no-healthcheck' in args and '--entrypoint' in args and args[args.index('--entrypoint')+1]=='node','CUTOVER_LIFECYCLE_TEST_SANDBOX')
                mount_arg=args[args.index('--mount')+1];path=P(mount_arg.split(',')[1].removeprefix('src='));fixture.update(path=path,row={'Id':cid,'Image':'old-id','Name':'/zb-lifecycle-fixture-'+label,'Config':{'Labels':{'org.zoebuild.lifecycle-fixture':label}},'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False},'State':{'Running':True,'OOMKilled':False,'ExitCode':0},'Mounts':[{'Source':str(path),'Destination':admission.TARGET,'RW':False}]});return cid
            def gate(cid0,opened):
                need(cid0==cid and (fixture['path']/'open').exists() is opened,'CUTOVER_LIFECYCLE_TEST_MARKER');calls.append('open' if opened else 'closed')
                if fail:raise RuntimeError('FIXTURE_TEST_FAILURE')
            def execute(args,timeout):
                need(args[-1]==cid,'CUTOVER_LIFECYCLE_TEST_CONTAINER_SCOPE');calls.append(args[len(c.D)])
                if args[len(c.D)]=='stop':fixture['row']['State'].update(Running=False,ExitCode=137)
            with patch.object(secrets,'token_hex',return_value=label),patch.object(subprocess,'check_output',side_effect=create),patch.object(c,'inspect',side_effect=lambda *_:fixture['row']),patch.object(c,'out',return_value=cid),patch(__name__+'.fixture_gate',side_effect=gate),patch(__name__+'.command',side_effect=execute),contextlib.redirect_stdout(io.StringIO()):
                if fail:reject(lambda:rehearse_image(P(t),svc,'rollback'))
                else:rehearse_image(P(t),svc,'rollback')
            need(calls==(['open','rm'] if fail else ['open','closed','stop','rm']),'CUTOVER_LIFECYCLE_FIXTURE_ORDER')
    # Run the same JavaScript probe under Node, independently of mocked Docker.
    node=shutil.which('node')
    if node:
        with tempfile.TemporaryDirectory() as t:
            root=P(t);mod=root/'dist/services/build/zoebuildPreviewAdmission.js';mod.parent.mkdir(parents=True)
            (root/'package.json').write_text('{"type":"module"}')
            definition="export class ZoebuildPreviewMaintenanceError extends Error { constructor(){super('closed');this.name='ZoebuildPreviewMaintenanceError'} }\n"
            mod.write_text(definition+"import {existsSync} from 'node:fs'; export function assertZoebuildPreviewAdmissionOpen(){if(!existsSync('open'))throw new ZoebuildPreviewMaintenanceError()}\n")
            def probe(opened):return subprocess.run([node,'-e',fixture_gate_js(opened)],cwd=root,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20).returncode
            marker=root/'open';marker.touch();need(probe(True)==0 and probe(False)==22,'CUTOVER_FIXTURE_JS_OPEN')
            marker.unlink();need(probe(False)==0 and probe(True)==22,'CUTOVER_FIXTURE_JS_CLOSED')
            mod.write_text(definition+"export function assertZoebuildPreviewAdmissionOpen(){throw Object.assign(new Error('unexpected'),{name:'ZoebuildPreviewMaintenanceError'})}")
            need(probe(False)==21,'CUTOVER_FIXTURE_JS_UNEXPECTED_ERROR')
            mod.write_text("export function assertZoebuildPreviewAdmissionOpen(){}")
            need(probe(True)==23,'CUTOVER_FIXTURE_JS_MISSING_EXPORT')
            mod.unlink();need(probe(False)==24,'CUTOVER_FIXTURE_JS_IMPORT_FAILURE')
        print('CUTOVER_LIFECYCLE_FIXTURE_JS_SELF_TEST=PASS (real Node probe, open/closed, five negative cases; no Docker access)')
    else:
        print('CUTOVER_LIFECYCLE_FIXTURE_JS_SELF_TEST=SKIPPED (Node unavailable; live fixture rehearsal still required)')
    print('CUTOVER_LIFECYCLE_FIXTURE_ADAPTER_SELF_TEST=PASS (isolated command scope, gate transition, exact cleanup on success/failure; mocked Docker)')
    print('CUTOVER_FENCE_RECOVERY_EVIDENCE_SELF_TEST=PASS (both journals, ten negative tests, separate retry archive)')
    print('CUTOVER_LIFECYCLE_REHEARSAL_SCOPE_SELF_TEST=PASS (no approval/submission, local receipt, early retry rejection; no Docker access)')
    print('CUTOVER_RETRY_SUBMISSION_SELF_TEST=PASS (mocked web/infra installation, refusal, preserved receipt and ordered resubmission)')
    print('CUTOVER_RECOVERED_RETRY_SELF_TEST=PASS (recovered evidence, six negative cases, attempt journal and unit isolation; no host access)')
    print('CUTOVER_UNSUBMITTED_RECOVERY_SELF_TEST=PASS (both host probes, archive, refusal preserves receipt; no host access)')
    print('CUTOVER_LOCAL_OVERLAY_FIXTURE_SELF_TEST=PASS (root guard, permissions, symlink; uid='+str(os.geteuid())+')')
    print('TECHNICAL_CUTOVER_COORDINATOR_SELF_TEST=PASS (scope, phase ordering, deterministic bundle, journal, simulated full sequence and failed migration; no host access)')

if __name__=='__main__':
    try:
        mode,role,rid,mh,wp,ip,digest,*extra=sys.argv[1:];s=peer.scope(rid,mh,wp,ip);hash_id(digest);need(os.geteuid()==0 and role in ('web','infra'),'CUTOVER_ROOT_ROLE');os.umask(0o077)
        if mode=='install' and len(extra)==1:install(role,s,digest,extra[0])
        elif mode=='rehearse' and len(extra)==1:lifecycle_rehearse(role,s,digest,extra[0])
        elif mode=='endpoint' and role=='infra' and not extra:endpoint(s,digest)
        elif mode=='submit' and role=='web' and not extra:submit_web(s,digest)
        elif mode=='run' and len(extra)==1:run(role,s,digest,extra[0])
        elif mode=='status' and not extra:status(role,s,digest)
        else:raise RuntimeError('CUTOVER_MODE')
    except (RuntimeError,ValueError,OSError,KeyError,TypeError,subprocess.SubprocessError) as exc:
        print('TECHNICAL_CUTOVER_BLOCKED='+ (str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr,flush=True);sys.exit(1)
