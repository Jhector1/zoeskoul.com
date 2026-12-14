"""Durable, network-isolated platform backup restore and migration rehearsal.
No production migration, application activation, or automatic rollback.
"""
import hashlib,json,os,pathlib,re,secrets,shutil,socket,stat,subprocess,sys,time,tempfile
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
DB='zoe_rehearsal'
PG='zoeskoul-postgres17'
MIGRATION='20261213030000_zoebuild_fly_retirement_completion'
PIN='ac751faf5b66ff84b716800c5fd67a37f17ebe00872f1aa62269a5e44f7bc2f5'
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def read(p):return json.loads(p.read_text())
def safe(p,directory=False):
    s=p.lstat();need(not p.is_symlink() and s.st_uid==0 and not s.st_mode&0o077 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)),'REHEARSAL_PATH_UNSAFE')
def context(host,rid,mhash,planhash):
    need(os.geteuid()==0 and socket.gethostname()==host and all(re.fullmatch('[a-f0-9]{64}',s) for s in (rid,mhash,planhash)),'REHEARSAL_HOST_OR_IDENTITY')
    os.umask(0o077);d=BASE/'runs'/rid
    for p in (BASE,BASE/'runs',d):safe(p,True)
    for n in ('state.json','release.json','package.sha256','deploy.py','checks.py','catalog.py','activation-plan-'+planhash+'.json'):safe(d/n)
    need((d/'package.sha256').read_text().strip()==rid and sha((d/'release.json').read_bytes())==mhash,'PREPARED_PACKAGE_IDENTITY')
    sys.path.insert(0,str(d));import deploy as engine;import checks as c
    m=engine.manifest(d/'release.json');c.configure(m)
    plan=read(d/('activation-plan-'+planhash+'.json'));s=read(d/'state.json')
    need(sha(canonical(plan))==planhash and plan['prepared_run']==rid and plan['role']=='web' and plan['release']==m['SHA'] and plan['prepared_state_sha256']==c.file_digest(d/'state.json') and plan['activation_authorized'] is False,'PLAN_IDENTITY')
    need(s['status']=='prepared' and s['current']=='activation-not-authorized' and all(x['status']=='passed' for x in s['phases'].values()) and m['HOSTS']['web'][1]==host,'PREPARED_STATE_REQUIRED')
    need(plan['details']['ledger']['pending']==[{'name':MIGRATION,'sha256':PIN}] and plan['details']['ledger']['applied']==158,'PENDING_MIGRATION_PIN')
    return d,engine,c,m,plan
def unit_name(planhash):return 'zoebuild-db-rehearsal-'+planhash[:24]
def active(unit):return subprocess.run(['systemctl','is-active','--quiet',unit],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
def state_path(d,planhash):return d/('migration-rehearsal-'+planhash+'.json')
def docker_run(c,args,**kw):
    return subprocess.run(c.D+args,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,**kw)
def candidate_migrations(c,m,plan):
    js="const f=require('fs'),p=require('path'),h=require('crypto');const d='/app/packages/db/prisma/migrations';const o={};for(const n of f.readdirSync(d)){const q=p.join(d,n,'migration.sql');if(f.existsSync(q))o[n]=h.createHash('sha256').update(f.readFileSync(q)).digest('hex')}console.log(JSON.stringify(o));"
    base=c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--entrypoint','node',m['IMAGES']['app']]
    need(c.valid_image(c.inspect(c.D,'image',m['IMAGES']['app']),m['IMAGES']['app']),'CANDIDATE_IMAGE_IDENTITY')
    raw=subprocess.check_output(base+['-e',js],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,timeout=60)
    expected=json.loads(raw);spec=plan['activation_spec']
    need(len(expected)==spec['migration_count']==159 and sha(canonical(expected))==spec['migration_manifest_sha256'] and expected[MIGRATION]==PIN,'CANDIDATE_MIGRATION_MANIFEST')
    sql=subprocess.check_output(base+['-e',"process.stdout.write(require('fs').readFileSync('/app/packages/db/prisma/migrations/'+process.argv[1]+'/migration.sql'))",MIGRATION],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,timeout=60)
    need(sha(sql)==PIN,'PENDING_SQL_CHECKSUM');return expected,sql
LEDGER="SELECT COALESCE(json_agg(json_build_object('name',migration_name,'sha',checksum,'state',CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled_back' WHEN finished_at IS NOT NULL THEN 'applied' ELSE 'unfinished' END)),'[]'::json) FROM public._prisma_migrations"
IDENT="SELECT json_build_object('db',current_database(),'major',current_setting('server_version_num')::int/10000,'system_id',(SELECT system_identifier::text FROM pg_control_system()),'primary',NOT pg_is_in_recovery())"
FINGERPRINT='''SELECT json_build_object('resources',(SELECT count(*) FROM public."BuildResource"),'resource_hash',(SELECT md5(COALESCE(string_agg(md5(to_jsonb(x)::text),'' ORDER BY id),'')) FROM public."BuildResource" x),'secrets',(SELECT count(*) FROM public."BuildSecret"),'secret_hash',(SELECT md5(COALESCE(string_agg(md5(to_jsonb(x)::text),'' ORDER BY id),'')) FROM public."BuildSecret" x),'fly_ready',(SELECT count(*) FROM public."BuildResource" WHERE provider='zoebuild-fly-preview-v1' AND status='ready'))'''
GUARD="""BEGIN;
DO $$ DECLARE target text; BEGIN
  SELECT id INTO target FROM public."BuildResource" WHERE provider='zoebuild-fly-preview-v1' AND status='ready' ORDER BY id LIMIT 1;
  IF target IS NOT NULL THEN
    BEGIN
      UPDATE public."BuildResource" SET status='deleting' WHERE id=target;
      RAISE EXCEPTION 'EXPECTED_REJECTION_MISSING';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'FLY_PREVIEW_RESOURCE_JOURNAL_INVALID' THEN RAISE; END IF;
    END;
  END IF;
  IF public.zoebuild_fly_retirement_evidence('{"retirementPhase":"remote-absent","retirementOperationId":"11111111-1111-4111-8111-111111111111","retirementAbsentSince":1000,"retirementObservedAt":30999}'::jsonb) THEN RAISE EXCEPTION 'EARLY_RETIREMENT_ACCEPTED'; END IF;
  IF NOT public.zoebuild_fly_retirement_evidence('{"retirementPhase":"remote-absent","retirementOperationId":"11111111-1111-4111-8111-111111111111","retirementAbsentSince":1000,"retirementObservedAt":31000}'::jsonb) THEN RAISE EXCEPTION 'VALID_RETIREMENT_REJECTED'; END IF;
END $$;
ROLLBACK;"""
def verify_ledger(expected,rows):
    applied={};rolled=set()
    for r in rows:
        n=r['name'];need(n in expected and r['state'] in ('applied','rolled_back'),'BACKUP_LEDGER_UNKNOWN_OR_UNFINISHED')
        if r['state']=='applied':
            need(n not in applied and expected[n]==r['sha'],'BACKUP_LEDGER_CHECKSUM_OR_DUPLICATE');applied[n]=r['sha']
        else:rolled.add(n)
    need(rolled<=set(applied) and set(expected)-set(applied)=={MIGRATION} and len(applied)==158,'BACKUP_LEDGER_PENDING_MISMATCH')
def query(c,cid,sql,timeout=60):
    return subprocess.check_output(c.D+['exec','-u','postgres',cid,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d',DB,'-c',sql],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=timeout).strip()
def prove_clone(c,cid,name,token,im):
    r=c.inspect(c.D,'container',cid);cfg=r['Config'];h=r['HostConfig']
    need(r['Name']=='/'+name and r['Image']==im and (cfg.get('Labels') or {}).get('io.zoeskoul.rehearsal.token')==token and h['NetworkMode']=='none' and not h.get('PortBindings') and not h.get('Privileged') and all(x['Type']=='volume' and x['Destination']=='/var/lib/postgresql/data' for x in r['Mounts']) and len(r['Mounts'])==1 and re.fullmatch('[a-f0-9]{64}',r['Mounts'][0].get('Name','')),'REHEARSAL_CONTAINER_IDENTITY_OR_ISOLATION')
    return r
def remove_own(c,name,token,im):
    try:r=c.inspect(c.D,'container',name)
    except subprocess.CalledProcessError:
        # Distinguish genuine absence from daemon/inspect failure.
        names=c.out(c.D+['ps','-a','--format','{{.Names}}']).splitlines();need(name not in names,'REHEARSAL_CONTAINER_INSPECT_FAILED');return
    prove_clone(c,r['Id'],name,token,im);docker_run(c,['rm','-f','-v',r['Id']],timeout=60)
    need(name not in c.out(c.D+['ps','-a','--format','{{.Names}}']).splitlines(),'REHEARSAL_CLEANUP_FAILED')
def run(host,rid,mhash,planhash):
    d,e,c,m,plan=context(host,rid,mhash,planhash);p=state_path(d,planhash);fd=e.lock(BASE/'deployment.lock');state=None
    try:
        if p.exists():safe(p)
        old=read(p) if p.exists() else {};need(not old or (old['run_id']==rid and old['plan']==planhash),'REHEARSAL_JOURNAL_IDENTITY')
        if old.get('status')=='passed':return
        name='zb-db-rehearsal-'+planhash[:24]
        if old:
            history=d/('migration-rehearsal-'+planhash+'-attempt-%06d.json'%old['attempt']);need(not history.exists(),'REHEARSAL_ATTEMPT_HISTORY_EXISTS');e.atomic(history,old)
        state={'schema':1,'run_id':rid,'plan':planhash,'tool_sha256':sha(P(__file__).read_bytes()),'status':'running','started':e.now(),'current':'preflight','phases':{},'attempt':old.get('attempt',0)+1}
        # Preserve previous cleanup authority until its own container is proven absent.
        for key in ('token','pg_image'):
            if key in old:state[key]=old[key]
        e.atomic(p,state)
        def preflight():
            if state.get('token') and state.get('pg_image'):remove_own(c,name,state['token'],state['pg_image'])
            state.pop('token',None);state.pop('pg_image',None);e.atomic(p,state)
            e.verify_backup('web',plan['backup']);e.health('web')
            before=c.snapshot(c.D);prod=c.inspect(c.D,'container',PG);im=prod['Image'];need(prod['State']['Running'],'PLATFORM_DB_NOT_RUNNING')
            ident=json.loads(c.out(c.D+['exec','-u','postgres',PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',IDENT]));need(ident=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'primary':True},'PRODUCTION_DATABASE_IDENTITY')
            size=int(c.out(c.D+['exec','-u','postgres',PG,'psql','-X','-w','-Atq','-d','zoeskoul','-c','SELECT pg_database_size(current_database())']));root=c.out(c.D+['info','--format','{{.DockerRootDir}}']);need(shutil.disk_usage(root).free>=3*size+2*1024**3,'REHEARSAL_DISK_HEADROOM')
            available=int(next(x.split()[1] for x in P('/proc/meminfo').read_text().splitlines() if x.startswith('MemAvailable:')))*1024;need(available>=2*1024**3,'REHEARSAL_MEMORY_HEADROOM')
            need(name not in c.out(c.D+['ps','-a','--format','{{.Names}}']).splitlines(),'REHEARSAL_NAME_OCCUPIED')
            state.update(token=secrets.token_hex(16),pg_image=im);e.atomic(p,state);return before,im
        before,im=e.phase(state,p,'preflight',preflight)
        try:
            expected,sql=e.phase(state,p,'candidate-migration-bytes',lambda:candidate_migrations(c,m,plan))
            def create():
                # No published ports, network, source mounts, host DB volume, or live DB credentials.
                args=['create','--name',name,'--pull','never','--network','none','--no-healthcheck','--memory','1g','--cpus','1','--pids-limit','256','--security-opt','no-new-privileges','--label','io.zoeskoul.rehearsal.token='+state['token'],'--env','POSTGRES_PASSWORD='+secrets.token_hex(32),'--env','POSTGRES_DB='+DB,'--volume','/var/lib/postgresql/data',im]
                cid=c.out(c.D+args);need(re.fullmatch('[a-f0-9]{64}',cid),'REHEARSAL_CONTAINER_ID');prove_clone(c,cid,name,state['token'],im);state['container_id']=cid;e.atomic(p,state);docker_run(c,['start',cid],timeout=60)
                for _ in range(90):
                    r=prove_clone(c,cid,name,state['token'],im);need(r['State']['Running'],'REHEARSAL_POSTGRES_EXITED')
                    # Wait for the final server, not the entrypoint's init-only temporary server.
                    if subprocess.run(c.D+['exec',cid,'sh','-c','test "$(cat /proc/1/comm)" = postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:
                        try:
                            identity=json.loads(query(c,cid,IDENT,5));need(identity['db']==DB and identity['major']==17 and identity['primary'] and identity['system_id']!=m['PLATFORM_SYSTEM_ID'],'CLONE_DATABASE_IDENTITY');return cid
                        except subprocess.SubprocessError:pass
                    time.sleep(1)
                raise RuntimeError('CLONE_DATABASE_START_TIMEOUT')
            cid=e.phase(state,p,'isolated-postgres',create)
            def restore():
                with (P(plan['backup'])/'platform.dump').open('rb') as f:
                    subprocess.run(c.D+['exec','-i','-u','postgres',cid,'pg_restore','--exit-on-error','--no-owner','--no-acl','-w','-d',DB],stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=900)
                verify_ledger(expected,json.loads(query(c,cid,LEDGER)));print('PLATFORM_BACKUP_RESTORE=PASS',flush=True)
            e.phase(state,p,'restore-and-ledger',restore)
            def apply():
                prior=query(c,cid,FINGERPRINT,120)
                subprocess.run(c.D+['exec','-i','-u','postgres',cid,'psql','-X','-w','-q','-v','ON_ERROR_STOP=1','-d',DB],input=sql,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=120)
                need(query(c,cid,FINGERPRINT,120)==prior,'FLY_RESOURCE_OR_VAULT_CHANGED_BY_MIGRATION');print('CLONE_PENDING_SQL=PASS FLY_RESOURCE_AND_VAULT_PRESERVED=PASS',flush=True)
                query(c,cid,GUARD,60);need(query(c,cid,FINGERPRINT,120)==prior,'GUARD_REHEARSAL_CHANGED_DATA')
                print('CLONE_RETIREMENT_GUARD=PASS',flush=True)
                # Direct SQL rehearsal deliberately does not fabricate a Prisma migration entry.
                verify_ledger(expected,json.loads(query(c,cid,LEDGER)))
            e.phase(state,p,'migration-and-retirement-guard',apply)
        finally:remove_own(c,name,state['token'],im)
        need(c.snapshot(c.D)==before,'EXISTING_CONTAINER_INVENTORY_CHANGED');state.update(status='passed',current='complete',finished=e.now(),production_migration_applied=False,rollback_compatibility_verified=False);e.atomic(p,state);print('MIGRATION_REHEARSAL=PASS',flush=True)
    except BaseException as ex:
        if state is not None:
            state.update(status='blocked',error=str(ex) if isinstance(ex,RuntimeError) and re.fullmatch('[A-Z0-9_.:-]+',str(ex)) else type(ex).__name__,finished=e.now());e.atomic(p,state)
        raise
    finally:os.close(fd)
def host(mode,host,rid,mhash,planhash):
    d,e,c,m,plan=context(host,rid,mhash,planhash);p=state_path(d,planhash);unit=unit_name(planhash)
    if mode=='status':

        if p.exists():safe(p)
        s=read(p) if p.exists() else {'status':'not-started'};s['systemd_active']=active(unit);s['run_id']=rid;s['plan']=planhash
        if s['status']=='running' and not s['systemd_active']:s['status']='interrupted'
        s.pop('token',None);print(json.dumps(s,indent=2));return
    if mode=='run':run(host,rid,mhash,planhash);return
    raise RuntimeError('REHEARSAL_MODE')
def submit(host,rid,mhash,planhash,source):
    d,e,c,m,plan=context(host,rid,mhash,planhash);unit=unit_name(planhash);p=state_path(d,planhash)
    fd=e.lock(BASE/'rehearsal-submission.lock')
    try:
        if active(unit):print('MIGRATION_REHEARSAL_ALREADY_RUNNING='+unit);return
        if p.exists():
            safe(p);old=read(p);need(old['plan']==planhash and old['run_id']==rid,'REHEARSAL_JOURNAL_IDENTITY')
            if old['status']=='passed':print('MIGRATION_REHEARSAL_ALREADY_PASSED');return
        tool=d/('migration-rehearsal-tool-'+sha(source)+'.py')
        if not tool.exists():
            f,temp=tempfile.mkstemp(prefix='.rehearsal-',dir=d)
            try:
                with os.fdopen(f,'wb') as out:out.write(source);out.flush();os.fsync(out.fileno())
                os.replace(temp,tool)
                dirfd=os.open(d,os.O_DIRECTORY);os.fsync(dirfd);os.close(dirfd)
            finally:
                if os.path.exists(temp):os.unlink(temp)
        safe(tool);need(tool.read_bytes()==source,'REHEARSAL_TOOL_DRIFT')
        subprocess.run(['systemd-run','--no-block','--collect','--unit='+unit,'--property=Type=exec','--property=UMask=0077','--property=WorkingDirectory='+str(d),'/usr/bin/python3','-B',str(tool),'run',host,rid,mhash,planhash],check=True)
        print('MIGRATION_REHEARSAL_SUBMITTED='+unit,flush=True)
        print('PRODUCTION_ACTIVATION=NOT_PERFORMED',flush=True)
    finally:os.close(fd)
def selftest():
    from unittest.mock import patch
    import types,copy
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    expected={str(i):'a'*64 for i in range(158)};expected[MIGRATION]=PIN
    rows=[{'name':n,'sha':v,'state':'applied'} for n,v in expected.items() if n!=MIGRATION];verify_ledger(expected,rows)
    for bad in (rows[:-1],rows+rows[:1],rows+[dict(rows[0],state='unfinished')],rows+[{'name':MIGRATION,'sha':PIN,'state':'applied'}]):reject(lambda:verify_ledger(expected,bad))
    clone={'Name':'/test','Image':'im','Config':{'Labels':{'io.zoeskoul.rehearsal.token':'t'}},'HostConfig':{'NetworkMode':'none','PortBindings':{},'Privileged':False},'Mounts':[{'Type':'volume','Name':'a'*64,'Destination':'/var/lib/postgresql/data'}]}
    c=types.SimpleNamespace(D=[],inspect=lambda *args:clone)
    prove_clone(c,'cid','test','t','im')
    for field,value in [('NetworkMode','bridge'),('Privileged',True),('PortBindings',{'5432/tcp':[{}]})]:
        bad=copy.deepcopy(clone);bad['HostConfig'][field]=value
        with patch.object(c,'inspect',return_value=bad):reject(lambda:prove_clone(c,'cid','test','t','im'))
    bad=copy.deepcopy(clone);bad['Mounts'][0]['Type']='bind'
    with patch.object(c,'inspect',return_value=bad):reject(lambda:prove_clone(c,'cid','test','t','im'))
    reject(lambda:prove_clone(c,'cid','test','wrong','im'))
    print('MIGRATION_REHEARSAL_SELF_TEST=PASS (ledger and isolation guards; no Docker access)')
if __name__=='__main__':
    try:host(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as ex:
        print('MIGRATION_REHEARSAL_BLOCKED='+ (str(ex) if isinstance(ex,RuntimeError) else type(ex).__name__),file=sys.stderr,flush=True);sys.exit(1)
