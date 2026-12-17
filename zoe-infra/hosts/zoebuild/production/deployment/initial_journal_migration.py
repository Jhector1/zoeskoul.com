"""Scoped PROD6D migration, reusing the accepted deployment/Prisma authority."""
import pwd, base64, hashlib, importlib.util, json, os, pathlib, re, secrets, shlex, socket, stat, subprocess, time, shutil
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
PLAN='071cdaa5f5167f568ab05b3298e73b699b9c72f3b7f875fae25345b36a5cbf4a'
CONFIG='67849e989aef129ac0d51362b384156645f5662f5e324d56c7cd67d8a1b9c45e'
NAME='20261213130000_zoebuild_initial_verification_journal'
PIN='23362d1c00471bd9a5e3f871e8ab08a30429451642374f1b5c48dd47024fb7c4'
OLD='ab70ac4c35ff5712910650b07993dfca'
FAILED_TOOL='676d7365285beefc20acf8279e960edb0da76f8ea01aad685e4f0a57b192eaf8'
FAILED_CLONE='zb-initial-journal-b6d92bec530a5928'
FAILED_TOKEN='b6d92bec530a59285e505675be0149a8'
FAILED_IMAGE='sha256:837bed18782820fe967067cb5328b02b0d9992c1be9a37ee0c9c492cfc03af3b'
WEB='zoebuild-web-zoebuild-1'; WORKER='zoebuild-web-zoebuild-generation-worker-1'; AUTH='zoebuild-web-zoebuild-private-authority-1'
IDS={WEB:'bd84d8a433d7436ffe9c91c0b9a260e50f6fe1ccc364cfd521bdc6057063c6b3',WORKER:'776fcbb31bd121d06ebf26b1822ae4606d7038092d93beb4b5ec640d59e071cc',AUTH:'28723e77d09b31c77e63872a4dcf94450293f8aeb47fecdb9d27e5870e37cfc4'}
GUARD='''SELECT json_build_object('oid',p.oid,'body',md5(p.prosrc),'owner',pg_get_userbyid(p.proowner),'shape',p.prokind='f' AND p.pronargs=0 AND p.prorettype='pg_catalog.trigger'::regtype AND NOT p.prosecdef AND p.proconfig IS NULL AND p.provolatile='v','acl',p.proacl::text,'triggers',(SELECT COALESCE(json_agg(json_build_object('oid',t.oid,'name',t.tgname,'enabled',t.tgenabled,'type',t.tgtype) ORDER BY t.oid),'[]'::json) FROM pg_trigger t WHERE t.tgfoid=p.oid AND t.tgrelid='public."BuildResource"'::regclass AND NOT t.tgisinternal)) FROM pg_proc p WHERE p.oid=to_regprocedure('public.zoebuild_guard_independent_database_resource()')'''
STOCK='''SELECT json_build_object('resources',(SELECT count(*) FROM public."BuildResource" WHERE "buildProjectId"='cmxlr374k00011apbcrtk9d5c'),'migrations',(SELECT count(*) FROM public."BuildRun" WHERE "buildProjectId"='cmxlr374k00011apbcrtk9d5c' AND operation='migrate'),'checkpoints',(SELECT count(*) FROM public."ZoeBuildAgentCheckpoint" WHERE "buildProjectId"='cmxlr374k00011apbcrtk9d5c' AND "sourceVersion"=0 AND "nextStep"=20 AND phase='working' AND "stagedFileCount"=17 AND "contentSha256"='dfbd678e152ada84d4c3ce34bc80d3c6f057aa111833b5b74e6640bcaec30f06' AND "commitOutcome" IS NULL))'''
def need(ok,msg):
    if not ok: raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def sqlcheck(raw):need(sha(raw)==PIN,'INITIAL_JOURNAL_SQL_PIN');return raw
def newbody(raw):return hashlib.md5(sqlcheck(raw).split(b'AS $$',1)[1].split(b'$$;',1)[0]).hexdigest()
def guard(g,owner,body):
    need(g['body']==body and g['owner']==owner and g['shape'] is True and len(g['triggers'])==1 and g['triggers'][0]['name']=='BuildResource_independent_postgres_guard' and g['triggers'][0]['enabled']=='O' and g['triggers'][0]['type']==31,'INITIAL_JOURNAL_GUARD');return g
def oldunit():return 'zoebuild-initial-journal-'+PLAN[:16]
def retry1unit():return oldunit()+'-retry1'
def unit():return oldunit()+'-retry2'
def context(s,pin):
    need(pin==PLAN and os.geteuid()==0 and socket.gethostname()=='zile-digital','INITIAL_JOURNAL_HOST');os.umask(0o077)
    need(set(s)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and s['schema']==1 and all(re.fullmatch('[a-f0-9]{64}',s[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan')),'INITIAL_JOURNAL_SCOPE')
    d=BASE/'runs'/s['run_id'];p=d/('application-update-tool-'+CONFIG+'.py')
    for q in (BASE,BASE/'runs',d,p):
        x=q.lstat();need(x.st_uid==0 and not x.st_mode&0o077 and (stat.S_ISREG(x.st_mode) if q==p else stat.S_ISDIR(x.st_mode)),'INITIAL_JOURNAL_PATH')
    need(sha(p.read_bytes())==CONFIG,'INITIAL_JOURNAL_CONFIG_PIN');spec=importlib.util.spec_from_file_location('accepted_config',p);cfg=importlib.util.module_from_spec(spec);spec.loader.exec_module(cfg)
    app,co,d,m,current,oldplan,doc,base=cfg.context(s,pin);j=cfg.journal(d);app.safe(j);v=co.read(j)
    need(v['status']=='migration-authority-configured' and v['scope']==s and v['tool_sha256']==CONFIG and v['plan_sha256']==pin and v['candidate_containers']==IDS and not co.unit_active(cfg.unit()),'INITIAL_JOURNAL_CONFIG_STATE')
    for n in (AUTH,WORKER):
        q=d/('migration-key-config-'+pin+'.overlays')/(n+'.json');app.safe(q);current['SERVICES'][n]['compose_config_files']+=','+str(q);current['CONFIGS']['web'][str(q)]=co.c.file_digest(q)
    for n,cid in IDS.items():current['SERVICES'][n]['id']=cid
    return cfg,app,co,d,m,current,oldplan,v

def ledger(co,expected,pending):return co.a.ledger_compare(expected,json.loads(co.admin(co.rehearsal.LEDGER)),[NAME] if pending else [])
def preflight(ctx,s):
    cfg,app,co,d,m,current,oldplan,v=ctx;c=co.c;app.infra(co,s,current);co.engine.health('web');co.shared_health();co.ops.verify_files(c,{'config_sha256':current['CONFIGS']['web']});co.db_identity(current)
    need(app.idle(co.workloads()) and json.loads(co.admin(STOCK))=={'resources':0,'migrations':0,'checkpoints':1},'INITIAL_JOURNAL_WORKLOAD_OR_DRAFT')
    rows={n:c.checked_config(n)[0] for n in IDS};key=cfg.env(rows[AUTH]).get(cfg.KEY);need(cfg.valid(key),'INITIAL_JOURNAL_KEY');cfg.secret_gate(rows,key)
    need(all(rows[n]['Id']==IDS[n] and rows[n]['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0} for n in IDS),'INITIAL_JOURNAL_SERVICE_SCOPE')
    rec=co.old_row(m,co.RECEIVER);need(rec['State']['Running'] and rec['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0},'INITIAL_JOURNAL_RECEIVER_SCOPE')
    old,_=co.rehearsal.candidate_migrations(c,current,oldplan);need(len(old)==159 and NAME>max(old) and NAME not in old,'INITIAL_JOURNAL_ORDER');expected=dict(old,**{NAME:PIN});need(ledger(co,expected,True)['applied']==159,'INITIAL_JOURNAL_LEDGER');guard(json.loads(co.admin(GUARD)),'zoeskoul_owner',OLD);return expected

def clone_args(r,name,token,im,password):
    return ['create','--name',name,'--pull','never','--network','none','--no-healthcheck','--memory','1g','--cpus','1','--pids-limit','256','--security-opt','no-new-privileges','--label','io.zoeskoul.rehearsal.token='+token,'--env','POSTGRES_PASSWORD='+password,'--env','POSTGRES_DB='+r.DB,'--volume','/var/lib/postgresql/data',im]
def clone_restore(c,r,cid):
    return c.D+['exec','-i','-u','postgres',cid,'pg_restore','--exit-on-error','--no-owner','--no-acl','-w','-d',r.DB]
def clone_apply(c,r,cid):
    return c.D+['exec','-i','-u','postgres',cid,'psql','-X','-w','-q','-v','ON_ERROR_STOP=1','-d',r.DB]
def clone_identity(ident,r,m):
    need(ident['db']==r.DB and ident['major']==17 and ident['primary'] and ident['system_id']!=m['PLATFORM_SYSTEM_ID'],'INITIAL_JOURNAL_CLONE_IDENTITY')
def rehearse(ctx,expected,raw,record):
    cfg,app,co,d,m,current,oldplan,v=ctx;c=co.c;r=co.rehearsal;backups=[e['details']['backup'] for e in v['events'] if e['event']=='fresh-backup-verified'];need(len(backups)==1,'INITIAL_JOURNAL_BACKUP_EVIDENCE');backup=P(co.engine.verify_backup('web',backups[0]));before=c.snapshot(c.D)
    im=c.inspect(c.D,'container',co.authority.PG)['Image'];token=secrets.token_hex(16);name='zb-initial-journal-'+token[:16];root=c.out(c.D+['info','--format','{{.DockerRootDir}}']);need(shutil.disk_usage(root).free>=3*int(co.admin('SELECT pg_database_size(current_database())'))+2*1024**3,'INITIAL_JOURNAL_DISK');need(int(next(x.split()[1] for x in P('/proc/meminfo').read_text().splitlines() if x.startswith('MemAvailable:')))>=2*1024**2,'INITIAL_JOURNAL_MEMORY');record('rehearsal-create-intent',{'name':name,'token':token,'pg_image':im})
    try:
        cid=c.out(c.D+clone_args(r,name,token,im,secrets.token_hex(32)));r.prove_clone(c,cid,name,token,im);r.docker_run(c,['start',cid],timeout=60)
        for _ in range(90):
            row=r.prove_clone(c,cid,name,token,im);need(row['State']['Running'],'INITIAL_JOURNAL_CLONE_EXITED')
            if subprocess.run(c.D+['exec',cid,'sh','-c','test "$(cat /proc/1/comm)" = postgres'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0:
                try:
                    ident=json.loads(r.query(c,cid,r.IDENT,5));clone_identity(ident,r,m);record('rehearsal-database-identity-passed',{'database':r.DB,'major':17});break
                except subprocess.SubprocessError:pass
            time.sleep(1)
        else:raise RuntimeError('INITIAL_JOURNAL_CLONE_TIMEOUT')
        with (backup/'platform.dump').open('rb') as f:subprocess.run(clone_restore(c,r,cid),stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=900)
        q=lambda sql:r.query(c,cid,sql,120);need(co.a.ledger_compare(expected,json.loads(q(r.LEDGER)),[NAME])['applied']==159,'INITIAL_JOURNAL_CLONE_LEDGER');g=guard(json.loads(q(GUARD)),'postgres',OLD);fp=q(r.FINGERPRINT);cp=q(app.CHECKPOINT_SQL)
        subprocess.run(clone_apply(c,r,cid),input=raw,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=120)
        need(guard(json.loads(q(GUARD)),'postgres',newbody(raw))==dict(g,body=newbody(raw)) and q(r.FINGERPRINT)==fp and q(app.CHECKPOINT_SQL)==cp,'INITIAL_JOURNAL_CLONE_DRIFT');need(co.a.ledger_compare(expected,json.loads(q(r.LEDGER)),[NAME])['applied']==159,'INITIAL_JOURNAL_CLONE_LEDGER_DRIFT')
    finally:r.remove_own(c,name,token,im)
    need(c.snapshot(c.D)==before,'INITIAL_JOURNAL_CLONE_CONTAINER_DRIFT');record('postgres17-restore-rehearsal-passed',{'name':NAME,'sha256':PIN})

def migration_command(co,current,mount):
    cmd=co.ops.migration_command(co.c,current);i=cmd.index('--workdir');return cmd[:i]+['--mount','type=bind,src='+str(mount)+',dst=/app/packages/db/prisma/migrations/'+NAME+',readonly']+cmd[i:]
def start_same(co,m,n,policy,record):
    row=co.old_row(m,n);need(co.stopped(row) and policy=={'Name':'unless-stopped','MaximumRetryCount':0},'INITIAL_JOURNAL_START_SCOPE');cid=row['Id'];record('start-intent',{'name':n,'id':cid});co.command(co.c.D+['start',cid],60);end=time.monotonic()+180
    while True:
        row=co.old_row(m,n);need(row['State']['Running'],'INITIAL_JOURNAL_SERVICE_EXITED')
        if row['State'].get('Health',{}).get('Status')=='healthy':break
        need(time.monotonic()<end,'INITIAL_JOURNAL_HEALTH_TIMEOUT');time.sleep(2)
    co.command(co.c.D+['update','--restart=unless-stopped',cid],30);need(co.old_row(m,n)['HostConfig']['RestartPolicy']==policy,'INITIAL_JOURNAL_RESTART_POLICY');record('service-healthy',{'name':n,'id':cid})

RECOVERED_TOOL='aa87a60af109f9ed15a7992078fe907baade294139519803767f9066e8d7c510'
RECOVERED_EVENTS=['rehearsal-create-intent','rehearsal-database-identity-passed','postgres17-restore-rehearsal-passed','migration-inventory-160-passed']+['stop-intent','stopped']*4+['checkpoint-before','fresh-backup-verified']
CP={'count':1,'fingerprint':'45708c5c0c6a7de8d3a1934179a43980'}
POLICY={'Name':'unless-stopped','MaximumRetryCount':0}

def recovered_retry(v,s,pin):
    return (v.get('schema')==1 and v.get('scope')==s and v.get('plan_sha256')==pin==PLAN and v.get('tool_sha256')==RECOVERED_TOOL and v.get('status')=='blocked' and v.get('error')=='CUTOVER_FRESH_MIGRATION_AUTHORITY' and [e.get('event') for e in v.get('events',[])]==RECOVERED_EVENTS and v['events'][2]['details']=={'name':NAME,'sha256':PIN} and v['events'][-2]['details']==CP and v['events'][-1]['details']=={'backup':'/var/backups/zoebuild-deploy-web-vlvn_o2i'})

def recovered_evidence(ctx,s,prior):
    cfg,app,co,d,m,current,oldplan,v=ctx;app.safe(prior);old=co.read(prior);need(recovered_retry(old,s,PLAN),'INITIAL_JOURNAL_RECOVERED_ATTEMPT_SCOPE')
    r=d/('initial-journal-'+PLAN+'.service-recovery.json');app.safe(r);r=co.read(r)
    need(r['schema']==1 and r['scope']==s and r['status']=='services-restored' and r['failed_journal_sha256']==sha(prior.read_bytes()),'INITIAL_JOURNAL_SERVICE_RECOVERY_REQUIRED')
    need([e['event'] for e in r['events']]==['start-intent','service-healthy','start-intent','service-healthy','receiver-restart-intent','receiver-restarted','start-intent','service-healthy'],'INITIAL_JOURNAL_RECOVERY_EVENTS')
    prior_tool=d/('application-update-tool-'+RECOVERED_TOOL+'.py');app.safe(prior_tool);need(sha(prior_tool.read_bytes())==RECOVERED_TOOL,'INITIAL_JOURNAL_RECOVERED_TOOL_PIN')
    need(not co.unit_active(oldunit()) and not co.unit_active(retry1unit()),'INITIAL_JOURNAL_PRIOR_UNIT_ACTIVE')
    need(old['events'][0]['details']['name'] not in co.c.out(co.c.D+['ps','-a','--format','{{.Names}}']).splitlines(),'INITIAL_JOURNAL_PRIOR_CLONE_REVIEW')
    co.engine.verify_backup('web',old['events'][-1]['details']['backup'])
    need(app.checkpoint(co)==CP,'INITIAL_JOURNAL_RECOVERED_CHECKPOINT_DRIFT')
    return old

def checked_mount(ctx,raw):
    cfg,app,co,d,*_=ctx;parent=d/('initial-journal-'+PLAN+'.migration');app.safe(parent,True);mount=parent/NAME;sql=mount/'migration.sql'
    for p,mode,kind in ((mount,0o755,stat.S_ISDIR),(sql,0o444,stat.S_ISREG)):
        st=p.lstat();need(st.st_uid==0 and stat.S_IMODE(st.st_mode)==mode and kind(st.st_mode),'INITIAL_JOURNAL_EXISTING_MOUNT_MODE')
    need(set(x.name for x in parent.iterdir())=={NAME} and set(x.name for x in mount.iterdir())=={'migration.sql'} and sql.read_bytes()==sqlcheck(raw),'INITIAL_JOURNAL_EXISTING_MOUNT_PIN');return mount,sql

def target_authority(co,current):
    # Use the live accepted read-only identity/credential probe, with only the
    # target-specific checks changed. Never apply historical Fly preconditions.
    co.db_identity(current);a=co.authority;c=co.c
    network=c.inspect(c.D,'network',a.NET);pg=c.inspect(c.D,'container',a.PG)
    need(network['Internal'] is True and network['Driver']=='bridge' and not any((pg['NetworkSettings'].get('Ports') or {}).values()),'INITIAL_JOURNAL_MIGRATION_NETWORK')
    ip=pg['NetworkSettings']['Networks'][a.NET]['IPAddress'];u=pwd.getpwnam('deploy');secret=P(u.pw_dir)/'.local/share/zoeskoul-db17-hotfix/db5a-stage/migration-url';st=secret.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid in (0,u.pw_uid) and not st.st_mode&0o077 and 0<st.st_size<=16384,'INITIAL_JOURNAL_CREDENTIAL_FILE')
    raw=a.validate_url(secret.read_bytes());ref=current['IMAGES']['app'];need(c.valid_image(c.inspect(c.D,'image',ref),ref),'INITIAL_JOURNAL_PROBE_IMAGE')
    sql=TARGET_SQL
    cmd=c.D+['run','--rm','-i','--pull','never','--network',a.NET,'--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--workdir','/app/packages/db','--entrypoint','node',ref,'-e',a.NODE,sql]
    before=c.snapshot(c.D);result=subprocess.run(cmd,input=raw,capture_output=True,timeout=60);need(result.returncode==0,'INITIAL_JOURNAL_MIGRATION_CONNECTION');v=json.loads(result.stdout);row=v['checks'];identity=a.identity_report(row,ip)
    check_target_result(identity,v);need(c.snapshot(c.D)==before,'INITIAL_JOURNAL_PROBE_CONTAINER_DRIFT');return raw

def check_target_result(identity,v):
    need(len(identity['checks'])==11 and all(x is True for x in identity['checks'].values()) and identity['effective_role_mode']=='documented-owner','INITIAL_JOURNAL_MIGRATION_IDENTITY')
    need(all(v['checks'].get(k) is True for k in TARGET_CHECKS) and v['prisma_cli_present'] is True and v['schema_present'] is True,'INITIAL_JOURNAL_TARGET_AUTHORITY')

TARGET_CHECKS=('schema_access','language_access','target_function_authority','target_function_matches','resource_lock_authority','ledger_access')
TARGET_SQL="""SELECT row_to_json(authority) AS authority FROM (
SELECT current_database() AS db,current_user AS role,session_user AS login_role,
host(inet_server_addr()) AS server_addr,current_setting('server_version_num')::int/10000 AS major,
NOT pg_is_in_recovery() AS primary,current_setting('transaction_read_only')='on' AS read_only,
COALESCE((SELECT datdba=to_regrole('zoeskoul_owner')::oid FROM pg_database WHERE datname=current_database()),false) AS database_owner_matches,
COALESCE(pg_has_role(session_user,to_regrole('zoeskoul_owner')::oid,'SET'),false) AS login_can_set_owner,
COALESCE((SELECT NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=current_user),false) AS effective_role_restricted,
COALESCE((SELECT NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=session_user),false) AS login_role_restricted,
has_schema_privilege(current_user,'public','USAGE') AND has_schema_privilege(current_user,'public','CREATE') AS schema_access,
has_language_privilege(current_user,'plpgsql','USAGE') AS language_access,
COALESCE((SELECT pg_has_role(current_user,p.proowner,'USAGE') FROM pg_proc p WHERE p.oid=to_regprocedure('public.zoebuild_guard_independent_database_resource()')),false) AS target_function_authority,
COALESCE((SELECT md5(p.prosrc)='ab70ac4c35ff5712910650b07993dfca' AND pg_get_userbyid(p.proowner)='zoeskoul_owner' FROM pg_proc p WHERE p.oid=to_regprocedure('public.zoebuild_guard_independent_database_resource()')),false) AS target_function_matches,
(has_table_privilege(current_user,'public."BuildResource"','UPDATE') OR has_table_privilege(current_user,'public."BuildResource"','DELETE') OR has_table_privilege(current_user,'public."BuildResource"','TRUNCATE')) AS resource_lock_authority,
has_table_privilege(current_user,'public._prisma_migrations','SELECT') AND has_table_privilege(current_user,'public._prisma_migrations','INSERT') AND has_table_privilege(current_user,'public._prisma_migrations','UPDATE') AS ledger_access) authority"""

def apply(ctx,s,raw,record,prior):
    cfg,app,co,d,m,current,oldplan,v=ctx;c=co.c;recovered_evidence(ctx,s,prior);expected=preflight(ctx,s);mount,sql=checked_mount(ctx,raw);record('retained-postgres17-rehearsal-verified',{'name':NAME,'sha256':PIN,'prior_journal_sha256':sha(prior.read_bytes())})
    credential=target_authority(co,current);del credential;record('migration-160-authority-preflight-passed')
    # Prove the actual mounted SQL is readable and the image still contains all other expected migrations, without DB access.
    ref=current['IMAGES']['app'];js="const f=require('fs'),h=require('crypto'),d='/app/packages/db/prisma/migrations',o={};for(const n of f.readdirSync(d)){const p=d+'/'+n+'/migration.sql';if(f.existsSync(p))o[n]=h.createHash('sha256').update(f.readFileSync(p)).digest('hex')}console.log(JSON.stringify(o))";mountarg='type=bind,src='+str(mount)+',dst=/app/packages/db/prisma/migrations/'+NAME+',readonly';cmd=c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--mount',mountarg,'--entrypoint','node',ref,'-e',js];need(json.loads(c.out(cmd))==expected,'INITIAL_JOURNAL_MOUNT_INVENTORY');record('migration-inventory-160-passed')
    before=c.snapshot(c.D);receiver=co.old_row(m,co.RECEIVER)['Id'];unchanged={k:v for k,v in before.items() if k not in set(IDS.values())|{receiver}}
    policy={WEB:co.stop_old(current,WEB,record)};end=time.monotonic()+180
    while not app.idle(co.workloads()):need(time.monotonic()<end,'INITIAL_JOURNAL_DRAIN_TIMEOUT');time.sleep(3)
    policy[WORKER]=co.stop_old(current,WORKER,record);policy[co.RECEIVER]=co.stop_old(m,co.RECEIVER,record);policy[AUTH]=co.stop_old(current,AUTH,record)
    def fence():
        app.infra(co,s,current);co.shared_health();need(all(co.stopped(co.old_row(current,n)) for n in IDS) and co.stopped(co.old_row(m,co.RECEIVER)) and app.idle(co.workloads()),'INITIAL_JOURNAL_FENCE');co.ops.verify_files(c,{'config_sha256':current['CONFIGS']['web']});need(c.file_digest(sql)==PIN,'INITIAL_JOURNAL_SQL_DRIFT')
    fence();cp=app.checkpoint(co);need(cp==CP and json.loads(co.admin(STOCK))=={'resources':0,'migrations':0,'checkpoints':1},'INITIAL_JOURNAL_FENCED_CHECKPOINT_DRIFT');fp=co.admin(co.rehearsal.FINGERPRINT);g=guard(json.loads(co.admin(GUARD)),'zoeskoul_owner',OLD);record('checkpoint-before',cp);backup=co.engine.verify_backup('web',c.backup('web'));record('fresh-backup-verified',{'backup':backup});credential=target_authority(co,current);record('migration-160-authority-fenced-passed');fence();need(ledger(co,expected,True)['applied']==159,'INITIAL_JOURNAL_PRE_APPLY_LEDGER');record('prisma-dispatch-intent',{'name':NAME,'sha256':PIN})
    result=subprocess.run(migration_command(co,current,mount),input=credential.strip()+b'\n',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=600);del credential;need(result.returncode==0,'INITIAL_JOURNAL_PRISMA_RECONCILE_NO_RETRY')
    need(ledger(co,expected,False)=={'applied':160,'pending':[]},'INITIAL_JOURNAL_POST_LEDGER');need(guard(json.loads(co.admin(GUARD)),'zoeskoul_owner',newbody(raw))==dict(g,body=newbody(raw)),'INITIAL_JOURNAL_POST_GUARD');need(app.checkpoint(co)==cp and co.admin(co.rehearsal.FINGERPRINT)==fp,'INITIAL_JOURNAL_DATA_DRIFT');record('migration-applied',{'name':NAME,'applied':160,'body':newbody(raw)});record('checkpoint-preserved',cp)
    for n in (AUTH,WORKER):start_same(co,current,n,policy[n],record)
    co.restart_receiver(m,policy[co.RECEIVER],record);need(app.idle(co.workloads()) and app.checkpoint(co)==cp,'INITIAL_JOURNAL_BEFORE_WEB_DRIFT');start_same(co,current,WEB,policy[WEB],record);co.engine.health('web');co.shared_health();app.infra(co,s,current);need({k:v for k,v in c.snapshot(c.D).items() if k not in set(IDS.values())|{receiver}}==unchanged,'INITIAL_JOURNAL_UNRELATED_DRIFT');record('technical-health-passed',{'images_rebuilt':0,'customer_acceptance':False,'cleanup_performed':False})

def restore_pre_dispatch(ctx,s,events,record):
    cfg,app,co,d,m,current,oldplan,v=ctx
    names=[e['event'] for e in events];need('prisma-dispatch-intent' not in names,'INITIAL_JOURNAL_DISPATCH_RECONCILIATION_REQUIRED')
    intents={e['details']['name']:e['details'] for e in events if e['event']=='stop-intent'}
    if not intents:return False
    old,_=co.rehearsal.candidate_migrations(co.c,current,oldplan);expected=dict(old,**{NAME:PIN})
    co.db_identity(current);co.shared_health();app.infra(co,s,current)
    need(len(old)==159 and ledger(co,expected,True)['applied']==159,'INITIAL_JOURNAL_RECOVERY_LEDGER');guard(json.loads(co.admin(GUARD)),'zoeskoul_owner',OLD)
    need(app.checkpoint(co)==CP and app.idle(co.workloads()) and json.loads(co.admin(STOCK))=={'resources':0,'migrations':0,'checkpoints':1},'INITIAL_JOURNAL_RECOVERY_WORKLOAD')
    need(set(intents)<=set(IDS)|{co.RECEIVER},'INITIAL_JOURNAL_RECOVERY_SCOPE')
    for n,detail in intents.items():
        manifest=m if n==co.RECEIVER else current;row=co.old_row(manifest,n);need(row['Id']==detail['id'] and detail['restart_policy']==POLICY and (co.stopped(row) or (row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and row['HostConfig']['RestartPolicy'] in (POLICY,{'Name':'no','MaximumRetryCount':0}))), 'INITIAL_JOURNAL_RECOVERY_CONTAINER_STATE')
    for n in (AUTH,WORKER,co.RECEIVER,WEB):
        if n not in intents:continue
        manifest=m if n==co.RECEIVER else current;row=co.old_row(manifest,n)
        if co.stopped(row):
            if n==co.RECEIVER:co.restart_receiver(m,POLICY,record)
            else:start_same(co,current,n,POLICY,record)
        else:
            co.command(co.c.D+['update','--restart=unless-stopped',row['Id']],30);need(co.old_row(manifest,n)['HostConfig']['RestartPolicy']==POLICY,'INITIAL_JOURNAL_RECOVERY_POLICY')
    co.engine.health('web');co.shared_health();record('pre-dispatch-services-restored');return True

def retryable(v,s,pin):
    return (v.get('schema')==1 and v.get('scope')==s and v.get('plan_sha256')==pin==PLAN and v.get('tool_sha256')==FAILED_TOOL and v.get('status')=='blocked' and v.get('error')=='INITIAL_JOURNAL_CLONE_TIMEOUT' and isinstance(v.get('finished'),str) and len(v.get('events',[]))==1 and v['events'][0].get('event')=='rehearsal-create-intent' and v['events'][0].get('details')=={'name':FAILED_CLONE,'token':FAILED_TOKEN,'pg_image':FAILED_IMAGE})
def entry(scope_json,pin,action,tool,path):
    s=json.loads(scope_json);ctx=context(s,pin);cfg,app,co,d,*_=ctx;p=d/('initial-journal-'+PLAN+'.json');raw=sqlcheck(SQL_BYTES)
    def state():
        if not p.exists():return {'schema':1,'scope':s,'plan_sha256':pin,'tool_sha256':tool,'status':'new','events':[]}
        app.safe(p);v=co.read(p);need(v['scope']==s and (v['tool_sha256']==tool or recovered_retry(v,s,pin)) and v['plan_sha256']==pin,'INITIAL_JOURNAL_STATE_SCOPE');return v
    if action=='status':
        v=state();v['systemd_active']=co.unit_active(retry1unit() if recovered_retry(v,s,pin) else unit());v['status']='interrupted-or-inactive' if v['status'] in ('submitted','running') and not v['systemd_active'] else v['status'];print(json.dumps(v,indent=2,sort_keys=True));return
    if action=='submit':
        fd=co.engine.lock(BASE/'deployment.lock')
        try:
            v=state();need(recovered_retry(v,s,pin) and not co.unit_active(unit()),'INITIAL_JOURNAL_RECOVERED_RETRY_REQUIRED');recovered_evidence(ctx,s,p);preflight(ctx,s);checked_mount(ctx,raw);credential=target_authority(co,ctx[5]);del credential
            archive=d/('initial-journal-'+PLAN+'.failed-'+RECOVERED_TOOL+'.json')
            if archive.exists():app.safe(archive);need(archive.read_bytes()==p.read_bytes(),'INITIAL_JOURNAL_ARCHIVE_DRIFT')
            else:
                os.link(p,archive);afd=os.open(d,os.O_DIRECTORY);os.fsync(afd);os.close(afd)
            v={'schema':1,'scope':s,'plan_sha256':pin,'tool_sha256':tool,'status':'new','events':[],'prior_failed_journal':archive.name,'prior_failed_journal_sha256':sha(archive.read_bytes())}
            v.update(status='submitted',started=co.now());co.save(p,v)
            try:co.command(['systemd-run','--no-block','--collect','--unit='+unit(),'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=3600','/usr/bin/python3','-I','-B','-c',app.LOADER,str(path),tool,scope_json,pin,'run'],20)
            except BaseException:v.update(status='blocked',error='INITIAL_JOURNAL_SUBMISSION_REVIEW');co.save(p,v);raise
            print('DURABLE_INITIAL_JOURNAL_MIGRATION_SUBMITTED='+unit(),flush=True)
        finally:os.close(fd)
        return
    need(action=='run','INITIAL_JOURNAL_ACTION');import fcntl
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
    try:
        v=state();need(v['status']=='submitted','INITIAL_JOURNAL_SUBMISSION_STATE');v['status']='running';co.save(p,v)
        def record(n,details=None):v['events'].append({'time':co.now(),'event':n,'details':details or {}});co.save(p,v);print('INITIAL_JOURNAL_EVENT='+n,flush=True)
        try:
            prior=d/('initial-journal-'+PLAN+'.failed-'+RECOVERED_TOOL+'.json');app.safe(prior);need(v['prior_failed_journal']==prior.name and v['prior_failed_journal_sha256']==sha(prior.read_bytes()),'INITIAL_JOURNAL_PRIOR_JOURNAL_PIN');apply(ctx,s,raw,record,prior);v.update(status='initial-journal-migration-passed',finished=co.now(),customer_acceptance=False,rollback_compatibility_verified=False,cleanup_performed=False);co.save(p,v)
        except BaseException as e:
            error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(e)) else type(e).__name__;v.update(status='blocked',error=error,finished=co.now());co.save(p,v)
            if 'prisma-dispatch-intent' not in [x['event'] for x in v['events']]:
                try:
                    if restore_pre_dispatch(ctx,s,v['events'],record):v['services_restored']=True
                except BaseException:v['services_restored']=False
                co.save(p,v)
            raise RuntimeError(error) from None
    finally:os.close(fd)

def local(engine,m,receipt,web,infra,pin,action):
    import application_update_activation as app,coordinator_peer as peer,migration_key_configuration as cfg
    need(pin==PLAN and sha(P(cfg.__file__).read_bytes())==CONFIG,'INITIAL_JOURNAL_CONFIG_SOURCE');s=peer.scope(receipt['run_id'],receipt['manifest_sha256'],web,infra);app.scope_ok(s);root=P(__file__).resolve().parents[5];raw=sqlcheck((root/'packages/db/prisma/migrations'/NAME/'migration.sql').read_bytes());source=P(__file__).read_bytes()+b'\nSQL_BYTES='+repr(raw).encode()+b'\n';args=(app.canonical(s).decode(),pin,action,sha(source),base64.b64encode(source).decode());engine.ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote(app.UPLOAD)+' '+' '.join(shlex.quote(x) for x in args))

def selftest():
    from types import SimpleNamespace as NS
    g={'body':OLD,'owner':'zoeskoul_owner','shape':True,'triggers':[{'name':'BuildResource_independent_postgres_guard','enabled':'O','type':31}]};assert guard(g,'zoeskoul_owner',OLD)==g
    for f in (lambda:guard(dict(g,owner='postgres'),'zoeskoul_owner',OLD),lambda:guard(dict(g,triggers=[]),'zoeskoul_owner',OLD),lambda:sqlcheck(b'wrong')):
        try:f()
        except RuntimeError:pass
        else:raise AssertionError('EXPECTED_REJECTION')
    co=NS(c=None,ops=NS(migration_command=lambda c,m:['docker','run','--workdir','/app/packages/db','image','-c','prisma migrate deploy']));assert migration_command(co,{},P('/fixture'))==['docker','run','--mount','type=bind,src=/fixture,dst=/app/packages/db/prisma/migrations/'+NAME+',readonly','--workdir','/app/packages/db','image','-c','prisma migrate deploy'];print('INITIAL_JOURNAL_MIGRATION_SELF_TEST=PASS (guard, SQL pin, read-only mount; no host access)')

    # Regression: all four operations must target the actual shared rehearsal DB.
    import rehearsal as r
    from unittest.mock import patch
    c=NS(D=['docker']);cmd=clone_args(r,'fixture','token','image','fixture-only-password');assert 'POSTGRES_DB='+r.DB in cmd and 'POSTGRES_DB=zoeskoul' not in cmd
    assert clone_restore(c,r,'fixture')[-1]==r.DB and clone_apply(c,r,'fixture')[-1]==r.DB
    with patch.object(r.subprocess,'check_output',return_value='{}') as mock:
        r.query(c,'fixture',r.IDENT);q=mock.call_args.args[0];assert q[q.index('-d')+1]==r.DB
    m={'PLATFORM_SYSTEM_ID':'prod'};ident={'db':r.DB,'major':17,'primary':True,'system_id':'isolated'};clone_identity(ident,r,m)
    for bad in (dict(ident,db='zoeskoul'),dict(ident,system_id='prod'),dict(ident,major=18),dict(ident,primary=False)):
        try:clone_identity(bad,r,m)
        except RuntimeError:pass
        else:raise AssertionError('EXPECTED_CLONE_IDENTITY_REJECTION')
    s={'schema':1};v={'schema':1,'scope':s,'plan_sha256':PLAN,'tool_sha256':FAILED_TOOL,'status':'blocked','error':'INITIAL_JOURNAL_CLONE_TIMEOUT','finished':'fixture','events':[{'event':'rehearsal-create-intent','details':{'name':FAILED_CLONE,'token':FAILED_TOKEN,'pg_image':FAILED_IMAGE}}]};assert retryable(v,s,PLAN)
    for bad in (dict(v,error='INITIAL_JOURNAL_PRISMA_RECONCILE_NO_RETRY'),dict(v,status='running'),dict(v,events=v['events']+[{'event':'stop-intent'}]),dict(v,tool_sha256='other'),dict(v,scope={}),dict(v,events=[])):
        assert not retryable(bad,s,PLAN)
    print('INITIAL_JOURNAL_CLONE_DATABASE_PARITY_SELF_TEST=PASS (create, query, restore, apply; four identity negatives)')
    print('INITIAL_JOURNAL_PRE_MIGRATION_RETRY_SELF_TEST=PASS (exact prior timeout; six negative cases; no host access)')

    recovered_selftest()

def recovered_selftest():
    from types import SimpleNamespace as NS
    from unittest.mock import patch, Mock
    import sys, tempfile
    mod=sys.modules[__name__]
    def denied(fn):
        try:fn()
        except RuntimeError:pass
        else:raise AssertionError('EXPECTED_RECOVERED_RETRY_DENIAL')
    s={'schema':1};ev=[{'event':n,'details':{}} for n in RECOVERED_EVENTS];ev[2]['details']={'name':NAME,'sha256':PIN};ev[-2]['details']=CP;ev[-1]['details']={'backup':'/var/backups/zoebuild-deploy-web-vlvn_o2i'}
    v={'schema':1,'scope':s,'plan_sha256':PLAN,'tool_sha256':RECOVERED_TOOL,'status':'blocked','error':'CUTOVER_FRESH_MIGRATION_AUTHORITY','events':ev}
    assert recovered_retry(v,s,PLAN)
    for bad in (dict(v,status='running'),dict(v,error='INITIAL_JOURNAL_PRISMA_RECONCILE_NO_RETRY'),dict(v,events=ev+[{'event':'prisma-dispatch-intent'}]),dict(v,tool_sha256='other'),dict(v,events=ev[:-1]),dict(v,scope={})):
        assert not recovered_retry(bad,s,PLAN)
    ident={'checks':{'fixture'+str(i):True for i in range(11)},'effective_role_mode':'documented-owner'};result={'checks':dict.fromkeys(TARGET_CHECKS,True),'prisma_cli_present':True,'schema_present':True};check_target_result(ident,result)
    for k in TARGET_CHECKS:denied(lambda:check_target_result(ident,dict(result,checks=dict(result['checks'],**{k:False}))))
    denied(lambda:check_target_result(dict(ident,effective_role_mode='other'),result));denied(lambda:check_target_result(ident,dict(result,prisma_cli_present=False)))
    assert 'zoebuild_guard_fly_preview_resource' not in TARGET_SQL and 'zoebuild_fly_retirement_evidence' not in TARGET_SQL and OLD in TARGET_SQL
    with tempfile.TemporaryDirectory() as tmp:
        prior=P(tmp)/'prior';prior.write_text('fixture');co=NS(c=Mock(),stop_old=Mock());ctx=(None,None,co,P(tmp),{}, {},None,None);record=Mock()
        with patch.object(mod,'recovered_evidence'),patch.object(mod,'preflight',return_value={}),patch.object(mod,'checked_mount',return_value=(P(tmp),P(tmp)/'sql')),patch.object(mod,'target_authority',side_effect=RuntimeError('fixture-authority-denial')):
            denied(lambda:apply(ctx,s,b'fixture',record,prior));co.stop_old.assert_not_called()
    denied(lambda:restore_pre_dispatch((None,None,None,None,None,None,None,None),s,[{'event':'prisma-dispatch-intent'}],Mock()))
    assert restore_pre_dispatch((None,None,None,None,None,None,None,None),s,[],Mock()) is False
    print('INITIAL_JOURNAL_RECOVERED_RETRY2_SELF_TEST=PASS (six unsafe retries, eight authority denials, pre-maintenance denial, no recovery after dispatch)')
