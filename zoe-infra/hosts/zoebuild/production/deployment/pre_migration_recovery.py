"""Explicit restoration of the original V1 Web services after signer stop timeout.
Uses the immutable cutover package and authenticated peer status, never migrates,
recreates containers, restores a DB or resets the original failed journal.
"""
import base64, fcntl, hashlib, json, os, pathlib, re, shlex, stat, subprocess, sys, time
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HEX=re.compile(r'[a-f0-9]{64}')
NAMES=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-fly-receiver-1','zoebuild-web-zoebuild-private-authority-1','zoebuild-web-zoebuild-ingress-signer-1')
WEB,WORKER,RECEIVER,AUTH,SIGNER=NAMES
START=(AUTH,SIGNER,RECEIVER,WORKER,WEB)
def need(v,msg):
    if not v:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def safe(p,directory=False):
    s=p.lstat();need(s.st_uid==0 and not s.st_mode&0o077 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)),'RECOVERY_UNSAFE_PATH:'+p.name)
def policy_value(p):
    need(type(p) is dict and set(p)=={'Name','MaximumRetryCount'} and p['Name'] in ('','no','always','unless-stopped','on-failure') and type(p['MaximumRetryCount']) is int and p['MaximumRetryCount']>=0,'RECOVERY_RESTART_POLICY')
    need(p['Name']=='on-failure' or p['MaximumRetryCount']==0,'RECOVERY_RESTART_POLICY_COUNT')
    return (p['Name'] or 'no')+(':'+str(p['MaximumRetryCount']) if p['Name']=='on-failure' and p['MaximumRetryCount'] else '')
def validate_failure(state,m):
    need(state['status']=='blocked' and state.get('error')=='TimeoutExpired' and state.get('phase')=='deploy','RECOVERY_NOT_SIGNER_TIMEOUT')
    events=state['events'];need([x['event'] for x in events]==['maintenance-started']+['stop-intent','stopped']*4+['stop-intent'],'RECOVERY_UNEXPECTED_EVENT_HISTORY')
    need(events[0]['details']=={'shared_web_preserved':True},'RECOVERY_MAINTENANCE_EVIDENCE')
    policies={}
    for i,n in enumerate(NAMES):
        d=events[1+2*i]['details'];need(d['name']==n and d['id']==m['SERVICES'][n]['id'],'RECOVERY_STOP_IDENTITY');policy_value(d['restart_policy']);policies[n]=d['restart_policy']
        if i<4:
            stopped=events[2+2*i]['details'];need(stopped['name']==n and stopped['id']==d['id'],'RECOVERY_STOP_EVIDENCE')
            if n==WORKER:need(stopped['exit_code']==0,'RECOVERY_WORKER_NOT_DRAINED')
    return policies
def context(rid,mh,wp,ip,digest):
    need(os.geteuid()==0 and all(HEX.fullmatch(v) for v in (rid,mh,wp,ip,digest)),'RECOVERY_ROOT_SCOPE')
    os.umask(0o077);os.environ.pop('DOCKER_HOST',None);os.environ.pop('DOCKER_CONTEXT',None)
    d=BASE/'runs'/rid;code=d/('cutover-code-'+digest)
    for p in (BASE,BASE/'runs',d,code):safe(p,True)
    safe(code/'package.zip');need(sha((code/'package.zip').read_bytes())==digest,'RECOVERY_ORIGINAL_PACKAGE')
    # Import only the original root-owned installed coordinator, not a checkout.
    import io,zipfile
    with zipfile.ZipFile(io.BytesIO((code/'package.zip').read_bytes())) as z:
        for n in z.namelist():
            need(re.fullmatch('[a-z_]+\\.py',n) is not None,'RECOVERY_PACKAGE_ENTRY');safe(code/n);need((code/n).read_bytes()==z.read(n),'RECOVERY_ORIGINAL_CODE_DRIFT')
    sys.path.insert(0,str(code));import cutover_coordinator as co
    s=co.peer.scope(rid,mh,wp,ip);d,m,plan,_,_=co.installed(s,digest,'web');co.require_approval(d,s,digest)
    return co,d,m,plan,s

def unit(rid):return 'zoebuild-cutover-recover-web-'+rid[:16]
def path(d):return d/'pre-migration-recovery.json'
def original_inactive(co,s):
    p=subprocess.run(['systemctl','show','-p','ActiveState','-p','MainPID',co.unit(s,'web','deploy')+'.service'],capture_output=True,text=True,timeout=15)
    need(p.returncode in (0,1,4) and set(p.stdout.splitlines())=={'ActiveState=inactive','MainPID=0'},'RECOVERY_ORIGINAL_UNIT_NOT_INACTIVE')
def prove_pre_migration(co,m,plan,s,digest):
    original_inactive(co,s);peer=co.rpc(s,digest,'cutover-status');need(peer['status']=='new' and peer['phase'] is None and peer['systemd_active'] is False,'RECOVERY_INFRA_ALREADY_STARTED')
    co.shared_health();co.db_identity(m);co.ops.verify_files(co.c,plan)
    expected,_=co.rehearsal.candidate_migrations(co.c,m,plan)
    need(co.ops.ledger_state(expected,json.loads(co.admin(co.rehearsal.LEDGER)))=='pending','RECOVERY_MIGRATION_NOT_PENDING')
    need(co.quiet(),'RECOVERY_WORKLOAD_NOT_IDLE')
    return expected

def check_rows(co,m):
    for n in NAMES:
        r=co.old_row(m,n);need(r['HostConfig']['RestartPolicy']['Name'] in ('','no') and not r['State'].get('Restarting',False) and not r['State'].get('Paused',False),'RECOVERY_CONTAINER_RESTART_OR_PAUSE:'+n)
        if n!=SIGNER:need(co.stopped(r),'RECOVERY_ORIGINAL_NOT_STOPPED:'+n)
        if n==WORKER:need(r['State']['ExitCode']==0 and not r['State'].get('OOMKilled',False),'RECOVERY_WORKER_NOT_CLEAN')

def run(rid,mh,wp,ip,digest,tool):
    co,d,m,plan,s=context(rid,mh,wp,ip,digest);safe(P(__file__));need(sha(P(__file__).read_bytes())==tool,'RECOVERY_TOOL_PIN')
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX);p=path(d);state=None
    try:
        need(not os.path.lexists(p),'RECOVERY_PRIOR_ATTEMPT_REVIEW')
        original=co.load_state(d,'web',s,digest);policies=validate_failure(original,m);original_hash=co.c.file_digest(co.journal_path(d,'web'))
        state={'schema':1,'scope':s,'code_sha256':digest,'tool_sha256':tool,'original_journal_sha256':original_hash,'status':'running','events':[],'started':co.now()}
        def record(event,details=None):
            state['events'].append({'event':event,'details':details or {},'time':co.now()});co.save(p,state);print('PRE_MIGRATION_RECOVERY_EVENT='+event,flush=True)
        record('preflight-started')
        expected=prove_pre_migration(co,m,plan,s,digest);check_rows(co,m)
        record('preflight-passed',{'applied_migrations':158,'infra':'new','original_containers_verified':5})
        # A previously issued indefinite Docker stop may still be waiting in the
        # daemon. Terminate only the confirmed stateless original signer before
        # restarting it; never kill the generation worker or Runner.
        r=co.old_row(m,SIGNER)
        if r['State']['Running']:
            record('signer-termination-intent',{'id':r['Id']})
            try:co.command(co.c.D+['kill','--signal','SIGKILL',r['Id']],30)
            except subprocess.CalledProcessError:
                need(co.stopped(co.old_row(m,SIGNER)),'RECOVERY_SIGNER_TERMINATION_FAILED')
        need(co.stopped(co.old_row(m,SIGNER)),'RECOVERY_SIGNER_NOT_STOPPED')
        record('signer-stopped')
        # The daemon's outstanding stop request can now finish. Reconfirm
        # all original containers are stopped before any old writer starts.
        check_rows(co,m);need(co.stopped(co.old_row(m,SIGNER)),'RECOVERY_SIGNER_NOT_FENCED')
        need(co.ops.ledger_state(expected,json.loads(co.admin(co.rehearsal.LEDGER)))=='pending','RECOVERY_LEDGER_CHANGED')
        for n in START:
            r=co.old_row(m,n);need(co.stopped(r),'RECOVERY_START_SCOPE:'+n)
            record('start-intent',{'name':n,'id':r['Id']});co.command(co.c.D+['start',r['Id']],60)
            deadline=time.monotonic()+300
            while True:
                current=co.old_row(m,n);need(current['State']['Running'],'RECOVERY_SERVICE_EXITED:'+n)
                if current['State'].get('Health',{}).get('Status')=='healthy':break
                need(time.monotonic()<deadline,'RECOVERY_HEALTH_TIMEOUT:'+n);time.sleep(2)
            record('health-passed',{'name':n,'id':r['Id']})
            value=policy_value(policies[n]);record('restart-policy-intent',{'name':n,'policy':value});co.command(co.c.D+['update','--restart='+value,r['Id']],30)
            need(co.old_row(m,n)['HostConfig']['RestartPolicy']==policies[n],'RECOVERY_RESTART_POLICY_POSTCONDITION:'+n)
            record('restart-policy-restored',{'name':n})
        co.engine.health('web');co.shared_health();need(co.rpc(s,digest,'cutover-status')['status']=='new','RECOVERY_INFRA_CHANGED');need(co.ops.ledger_state(expected,json.loads(co.admin(co.rehearsal.LEDGER)))=='pending','RECOVERY_LEDGER_CHANGED')
        need(co.c.file_digest(co.journal_path(d,'web'))==original_hash,'RECOVERY_ORIGINAL_JOURNAL_CHANGED')
        state.update(status='recovered',finished=co.now());record('original-services-restored');print('PRE_MIGRATION_RECOVERY=PASS',flush=True)
    except BaseException as e:
        if state is not None:
            state.update(status='blocked',error=str(e) if isinstance(e,RuntimeError) else type(e).__name__,finished=co.now());co.save(p,state)
        raise
    finally:os.close(fd)

def submit(rid,mh,wp,ip,digest,raw):
    co,d,m,plan,s=context(rid,mh,wp,ip,digest);fd=co.engine.lock(BASE/'deployment.lock')
    try:
        validate_failure(co.load_state(d,'web',s,digest),m);original_inactive(co,s);need(not os.path.lexists(path(d)) and not co.unit_active(unit(rid)),'RECOVERY_PRIOR_ATTEMPT_REVIEW')
        tool=sha(raw);script=d/('pre-migration-recovery-'+tool+'.py');co.peer.install_exact(script,raw)
        argv=['/usr/bin/python3','-I','-B',str(script),'run',rid,mh,wp,ip,digest,tool]
        subprocess.run(['systemd-run','--no-block','--collect','--unit='+unit(rid),'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=2400',*argv],check=True,timeout=20)
        print('PRE_MIGRATION_RECOVERY_SUBMITTED='+unit(rid),flush=True)
    finally:os.close(fd)

def status(rid,mh,wp,ip,digest):
    co,d,m,plan,s=context(rid,mh,wp,ip,digest);p=path(d)
    if p.exists():safe(p);v=co.read(p);need(v['scope']==s and v['code_sha256']==digest,'RECOVERY_STATUS_SCOPE')
    else:v={'status':'not-started','scope':s}
    v['systemd_active']=co.unit_active(unit(rid))
    if v['status']=='running' and not v['systemd_active']:v['status']='interrupted-or-inactive'
    print(json.dumps(v,indent=2,sort_keys=True))

def local(engine,m,receipt,wp,ip,action):
    import coordinator_peer as peer
    s=peer.scope(receipt['run_id'],receipt['manifest_sha256'],wp,ip);rp=engine.receipt_path(m).with_suffix('.cutover.json');r=engine.read(rp)
    if 'retry_of' in r:
        need(action=='cutover-recovery-status','RECOVERY_RETRY_STARTED_REVIEW_NEW_ATTEMPT');parent=r['retry_of'];need(HEX.fullmatch(parent),'RECOVERY_PARENT_HASH');r=engine.read(rp.with_name(rp.stem+'.recovered-'+parent+'.json'));need(r['code_sha256']==parent,'RECOVERY_PARENT_RECEIPT')
    need(r['scope']==s and HEX.fullmatch(r['code_sha256']),'RECOVERY_RECEIPT_SCOPE')
    raw=(P(__file__)).read_bytes();args=(s['run_id'],s['manifest_sha256'],wp,ip,r['code_sha256'])
    if action=='cutover-recover-pre-migration':
        bootstrap="import base64,hashlib,sys;raw=base64.b64decode(sys.argv[1],validate=True);assert hashlib.sha256(raw).hexdigest()==sys.argv[2];g={'__name__':'recovery_bootstrap'};exec(compile(raw,'pre_migration_recovery.py','exec'),g);g['submit'](*sys.argv[3:],raw)"
        cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(bootstrap)+' '+' '.join(shlex.quote(v) for v in (base64.b64encode(raw).decode(),sha(raw),*args))
    else:
        cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(raw.decode())+' '+' '.join(shlex.quote(v) for v in ('status',*args))
    engine.ssh(m,'web',cmd)

def selftest():
    import copy
    m={'SERVICES':{n:{'id':str(i)} for i,n in enumerate(NAMES)}};events=[{'event':'maintenance-started','details':{'shared_web_preserved':True}}]
    for i,n in enumerate(NAMES):
        events.append({'event':'stop-intent','details':{'name':n,'id':str(i),'restart_policy':{'Name':'unless-stopped','MaximumRetryCount':0}}})
        if i<4:events.append({'event':'stopped','details':{'name':n,'id':str(i),'exit_code':0}})
    st={'status':'blocked','error':'TimeoutExpired','phase':'deploy','events':events};need(len(validate_failure(st,m))==5,'RECOVERY_FIXTURE')
    for change in (lambda x:x.update(status='running'),lambda x:x.update(error='OTHER'),lambda x:x['events'].append({'event':'infra-phase-submit'}),lambda x:x['events'][1]['details'].update(id='wrong'),lambda x:x['events'][4]['details'].update(exit_code=137),lambda x:x['events'][-1]['details']['restart_policy'].update(Name='unknown')):
        v=copy.deepcopy(st);change(v)
        try:validate_failure(v,m)
        except RuntimeError:pass
        else:raise RuntimeError('RECOVERY_NEGATIVE_TEST')
    print('PRE_MIGRATION_RECOVERY_SELF_TEST=PASS (exact timeout journal, six negative cases; no host access)')
if __name__=='__main__':
    try:
        if sys.argv[1]=='run':run(*sys.argv[2:])
        elif sys.argv[1]=='status':status(*sys.argv[2:])
        else:raise RuntimeError('RECOVERY_ACTION')
    except Exception as e:print('PRE_MIGRATION_RECOVERY_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
