"""Verify the existing migration credential against the live DB, read-only.
Default is read-only. An explicit repair can reconcile one historical function owner.
Neither mode authorizes migration or activation.
"""
import hashlib, ipaddress, json, os, pathlib, pwd, re, socket, stat, subprocess, sys, urllib.parse
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
NET='zoeskoul_db_private'
PG='zoeskoul-postgres17'
LOGIN_ROLE='zoeskoul_migrate'
OWNER_ROLE='zoeskoul_owner'
GUARD_BODY_SHA256='7924d826cb570d2cecac5ee6e5f9dd56982110e811548a52209365203dbc43ff'
GUARD_NAME='public.zoebuild_guard_fly_preview_resource()'

def need(ok, message):
    if not ok: raise RuntimeError(message)
def sha(b):return hashlib.sha256(b).hexdigest()
def read(p):return json.loads(p.read_text())
def safe(p, directory=False):
    s=p.lstat();need(not p.is_symlink() and s.st_uid==0 and not s.st_mode&0o077 and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)),'AUTHORITY_EVIDENCE_PATH_UNSAFE')
def validate_url(raw):
    try:
        u=urllib.parse.urlsplit(raw.decode('utf-8').strip())
        need((u.scheme,u.hostname,u.port,u.path,u.username)==('postgresql',PG,5432,'/zoeskoul','zoeskoul_migrate') and bool(u.password) and not u.fragment,'MIGRATION_CREDENTIAL_DESCRIPTOR')
    except (UnicodeError,ValueError):raise RuntimeError('MIGRATION_CREDENTIAL_DESCRIPTOR') from None
    return raw

SQL='''SELECT row_to_json(authority) AS authority FROM (SELECT current_database() AS db, current_user AS role, session_user AS login_role,
 host(inet_server_addr()) AS server_addr, current_setting('server_version_num')::int/10000 AS major,
 NOT pg_is_in_recovery() AS primary, current_setting('transaction_read_only')='on' AS read_only,
 COALESCE((SELECT datdba=to_regrole('zoeskoul_owner')::oid FROM pg_database WHERE datname=current_database()),false) AS database_owner_matches,
 COALESCE(pg_has_role(session_user,to_regrole('zoeskoul_owner')::oid,'SET'),false) AS login_can_set_owner,
 COALESCE((SELECT NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=current_user),false) AS effective_role_restricted,
 COALESCE((SELECT NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls) FROM pg_roles WHERE rolname=session_user),false) AS login_role_restricted,
 has_schema_privilege(current_user,'public','USAGE') AND has_schema_privilege(current_user,'public','CREATE') AS schema_access,
 has_language_privilege(current_user,'plpgsql','USAGE') AS language_access,
 COALESCE((SELECT pg_has_role(current_user,p.proowner,'USAGE') FROM pg_proc p WHERE p.oid=to_regprocedure('public.zoebuild_guard_fly_preview_resource()')),false) AS guard_replace_authority,
 COALESCE((SELECT json_build_object(
   'present',true,
   'owner_mode',CASE pg_get_userbyid(p.proowner) WHEN 'postgres' THEN 'postgres' WHEN 'zoeskoul_owner' THEN 'zoeskoul_owner' WHEN 'zoeskoul_migrate' THEN 'zoeskoul_migrate' WHEN 'zoeskoul_app' THEN 'zoeskoul_app' ELSE 'other' END,
   'body_sha256',encode(sha256(convert_to(p.prosrc,'UTF8')),'hex'),
   'owner_usage',pg_has_role(current_user,p.proowner,'USAGE'),
   'shape_matches',p.prokind='f' AND p.pronargs=0 AND p.prorettype='pg_catalog.trigger'::regtype AND NOT p.prosecdef AND p.proconfig IS NULL AND p.provolatile='v' AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql'),
   'default_acl',p.proacl IS NULL,
   'trigger_matches',(SELECT count(*)=1 AND COALESCE(bool_and(t.tgname='BuildResource_fly_preview_retirement_guard' AND t.tgrelid=to_regclass('public."BuildResource"') AND t.tgtype=31 AND t.tgenabled='O' AND NOT t.tgisinternal),false) FROM pg_trigger t WHERE t.tgfoid=p.oid)
 ) FROM pg_proc p WHERE p.oid=to_regprocedure('public.zoebuild_guard_fly_preview_resource()')),json_build_object('present',false)) AS guard_identity,
 (SELECT count(*)::int FROM pg_proc p WHERE p.proname='zoebuild_guard_fly_preview_resource' AND p.pronargs=0) AS guard_name_count,
 to_regprocedure('public.zoebuild_fly_retirement_evidence(jsonb)') IS NULL AS new_function_absent,
 (has_table_privilege(current_user,'public."BuildResource"','UPDATE') OR has_table_privilege(current_user,'public."BuildResource"','DELETE') OR has_table_privilege(current_user,'public."BuildResource"','TRUNCATE')) AS resource_lock_authority,
 has_table_privilege(current_user,'public._prisma_migrations','SELECT') AND has_table_privilege(current_user,'public._prisma_migrations','INSERT') AND has_table_privilege(current_user,'public._prisma_migrations','UPDATE') AS ledger_access) authority'''
PRIVILEGES=('schema_access','language_access','guard_replace_authority','new_function_absent','resource_lock_authority','ledger_access')

ROLE_CHECKS=('database_owner_matches','login_can_set_owner','effective_role_restricted','login_role_restricted')

def identity_report(row,expected_ip):
    need(isinstance(row,dict),'MIGRATION_IDENTITY_RESULT_SHAPE')
    try:
        address_matches=ipaddress.ip_address(row.get('server_addr'))==ipaddress.ip_address(expected_ip)
    except (ValueError,TypeError):
        address_matches=False
    checks={
        'database':row.get('db')=='zoeskoul',
        'current_role':row.get('role') in (LOGIN_ROLE,OWNER_ROLE),
        'session_role':row.get('login_role')==LOGIN_ROLE,
        'private_server_address':address_matches,
        'postgres_major':type(row.get('major')) is int and row['major']==17,
        'primary':row.get('primary') is True,
        'transaction_read_only':row.get('read_only') is True,
    }
    checks.update({k:row.get(k) is True for k in ROLE_CHECKS})
    # Only allowlisted role classifications; do not print arbitrary role names.
    mode={LOGIN_ROLE:'migration-login',OWNER_ROLE:'documented-owner'}.get(row.get('role'),'unexpected') if isinstance(row.get('role'),str) else 'unexpected'
    fields=('db','role','login_role','server_addr','major','primary','read_only')+ROLE_CHECKS
    return {'checks':checks,'effective_role_mode':mode,'result_types':{k:type(row.get(k)).__name__ for k in fields}}

def guard_report(row):
    g=row.get('guard_identity'); count=row.get('guard_name_count')
    need(isinstance(g,dict) and type(g.get('present')) is bool and type(count) is int and count>=0,'GUARD_DIAGNOSTIC_RESULT_SHAPE')
    if not g['present']:
        return {'present':False,'same_name_count':count,'source_matches':False,'trigger_matches':False,'shape_matches':False,'diagnosis':'missing-public-function'}
    need(all(type(g.get(k)) is bool for k in ('owner_usage','shape_matches','default_acl','trigger_matches')) and g.get('owner_mode') in ('postgres','zoeskoul_owner','zoeskoul_migrate','zoeskoul_app','other') and isinstance(g.get('body_sha256'),str) and re.fullmatch('[a-f0-9]{64}',g['body_sha256']),'GUARD_DIAGNOSTIC_RESULT_SHAPE')
    exact=g['body_sha256']==GUARD_BODY_SHA256
    clean=exact and g['shape_matches'] and g['trigger_matches'] and count==1
    diagnosis='authority-present' if clean and g['owner_usage'] else 'ownership-or-membership-mismatch' if clean else 'definition-or-trigger-drift'
    return {'present':True,'same_name_count':count,'owner_mode':g['owner_mode'],'owner_usage':g['owner_usage'],'body_sha256':g['body_sha256'],'source_matches':exact,'trigger_matches':g['trigger_matches'],'shape_matches':g['shape_matches'],'default_acl':g['default_acl'],'diagnosis':diagnosis}

def validate_result(row,expected_ip):
    report=identity_report(row,expected_ip)
    failed=[k for k,v in report['checks'].items() if not v]
    need(not failed,'MIGRATION_CONNECTION_IDENTITY:'+','.join(failed))
    need(all(type(row.get(k)) is bool for k in PRIVILEGES),'MIGRATION_PRIVILEGE_RESULT_SHAPE')
    return [k for k in PRIVILEGES if row[k] is not True]

NODE=r'''
const fs=require('fs');const {Client}=require('pg');
(async()=>{
 const raw=fs.readFileSync(0,'utf8').trim();
 const c=new Client({connectionString:raw,connectionTimeoutMillis:8000,statement_timeout:15000,application_name:'zoebuild-migration-authority-readonly'});
 try{
  await c.connect();await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const result=await c.query(process.argv[1]);if(result.rows.length!==1)throw Error('shape');
  const value=result.rows[0].authority;
  const checks=typeof value==='string'?JSON.parse(value):value;
  if(!checks||typeof checks!=='object'||Array.isArray(checks))throw Error('shape');
  await c.query('ROLLBACK');
  console.log(JSON.stringify({checks,prisma_cli_present:fs.existsSync('/app/packages/db/node_modules/.bin/prisma'),schema_present:fs.existsSync('/app/packages/db/prisma/schema.prisma')}));
 }finally{await c.end();}
})().catch(()=>{console.error('MIGRATION_READ_ONLY_PROBE_FAILED');process.exitCode=1});
'''

def routine_sql(plan,roles):
    import application_update as app
    app.migration_plan(plan,plan['release'])
    need(isinstance(roles,list) and bool(roles) and all(isinstance(x,str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',x) for x in roles),'ROUTINE_RUNTIME_ROLE_FORMAT')
    base=SQL.split(" has_language_privilege",1)[0]
    predicates=["has_schema_privilege(current_user,'public','USAGE')", "has_schema_privilege(current_user,'public','CREATE')"]
    added=app.migration_added_column_names(plan)
    for table,cols in added.items():
        rel='public."'+table+'"'
        predicates.append("COALESCE((SELECT pg_has_role(current_user,relowner,'USAGE') FROM pg_class WHERE oid=to_regclass('"+rel+"') AND relkind='r'),false)")
        for col in cols:
            predicates.append("NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('"+rel+"') AND attname='"+col+"' AND NOT attisdropped)")
    for table in plan.get('altered_tables',[]):
        rel='public."'+table+'"'
        predicates.append("COALESCE((SELECT pg_has_role(current_user,relowner,'USAGE') FROM pg_class WHERE oid=to_regclass('"+rel+"') AND relkind='r'),false)")
    for table in plan['reference_tables']:
        predicates.append("COALESCE(has_table_privilege(current_user,to_regclass('public.\""+table+"\"'),'REFERENCES'),false)")
    for table in plan.get('widened_columns',{}):
        predicates.append("COALESCE((SELECT pg_has_role(current_user,relowner,'USAGE') FROM pg_class WHERE oid=to_regclass('public.\""+table+"\"') AND relkind='r'),false)")
    for table in sorted(set(plan.get('created_triggers',{}))-set(plan['created_tables'])):
        predicates.append("COALESCE(has_table_privilege(current_user,to_regclass('public.\""+table+"\"'),'TRIGGER'),false)")
    if plan.get('policy_transitions'):
        for table,privs in [('PlatformCapabilityPolicyRevision',('SELECT','INSERT')),('PlatformCapabilityPolicyHead',('SELECT','INSERT','UPDATE'))]:
            for priv in privs:predicates.append("COALESCE(has_table_privilege(current_user,to_regclass('public.\""+table+"\"'),'"+priv+"'),false)")
    for table in plan['created_tables']:predicates.append("to_regclass('public.\""+table+"\"') IS NULL")
    # Default table ACLs are a union of global and schema-specific grants.
    # Probe the effective migration owner and existing runtime roles, without
    # broad grants, credential disclosure or test DDL on the live database.
    for role in roles:
        predicates.append("to_regrole('"+role+"') IS NOT NULL")
        for table in sorted(set(added)|({app.MANAGED_BINARY_TABLE} if app.managed_binary_size_plan_matches(plan) else set())):
            for priv in ('SELECT','INSERT','UPDATE','DELETE'):
                predicates.append("COALESCE(has_table_privilege('"+role+"',to_regclass('public.\""+table+"\"'),'"+priv+"'),false)")
        if plan['created_tables']:
            for priv in ('SELECT','INSERT','UPDATE','DELETE'):
                predicates.append("(pg_has_role(to_regrole('"+role+"'),current_user::regrole,'USAGE') OR EXISTS(SELECT 1 FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x WHERE d.defaclrole=current_user::regrole AND d.defaclobjtype='r' AND d.defaclnamespace IN (0,(SELECT oid FROM pg_namespace WHERE nspname='public')) AND x.privilege_type='"+priv+"' AND CASE WHEN x.grantee=0 THEN true ELSE pg_has_role(to_regrole('"+role+"'),x.grantee,'USAGE') END))")
    return base+' ('+' AND '.join(predicates)+") AS ddl_authority, has_table_privilege(current_user,'public._prisma_migrations','SELECT') AND has_table_privilege(current_user,'public._prisma_migrations','INSERT') AND has_table_privilege(current_user,'public._prisma_migrations','UPDATE') AS ledger_access) authority"

def repair_eligible(row,guard,missing,result):
    need(missing==['guard_replace_authority'] and row['role']==OWNER_ROLE and row['login_role']==LOGIN_ROLE and guard['diagnosis']=='ownership-or-membership-mismatch' and guard['owner_mode']=='postgres' and guard['default_acl'] is True and guard['owner_usage'] is False and result['prisma_cli_present'] is True and result['schema_present'] is True,'GUARD_OWNER_REPAIR_NOT_ELIGIBLE')

def repair_sql(system_id,expected):
    # All inputs are immutable candidate migration names/checksums or the
    # pinned platform system identifier, never secret values or arbitrary SQL.
    need(re.fullmatch('[0-9]+',system_id) and len(expected)==159 and all(re.fullmatch('[0-9A-Za-z_]+',k) and re.fullmatch('[a-f0-9]{64}',v) for k,v in expected.items()),'GUARD_REPAIR_SQL_PINS')
    pending='20261213030000_zoebuild_fly_retirement_completion'
    need(expected.get(pending)=='ac751faf5b66ff84b716800c5fd67a37f17ebe00872f1aa62269a5e44f7bc2f5','GUARD_REPAIR_PENDING_PIN')
    applied=dict(expected);del applied[pending]
    need(applied.get('20261212231000_zoebuild_fly_origin_retirement_guard')=='bc3fa5f21e51436a9112ea66bebaa5dc2d4b11ef34ac4a2b1f0374654e942c0e','GUARD_REPAIR_HISTORICAL_PIN')
    pins=json.dumps(applied,sort_keys=True,separators=(',',':'))
    return f"""BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
SET LOCAL search_path=pg_catalog,public;
DO $identity$ BEGIN
 IF current_database()<>'zoeskoul' OR current_user<>'postgres' OR session_user<>'postgres' OR current_setting('server_version_num')::int/10000<>17 OR pg_is_in_recovery() OR (SELECT system_identifier::text FROM pg_control_system())<>'{system_id}' THEN RAISE EXCEPTION 'GUARD_REPAIR_DATABASE_IDENTITY'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=to_regrole('zoeskoul_owner')::oid) OR pg_has_role('zoeskoul_migrate','zoeskoul_owner','SET') IS DISTINCT FROM true OR (SELECT count(*) FROM pg_roles WHERE rolname IN ('zoeskoul_owner','zoeskoul_migrate') AND NOT (rolsuper OR rolcreaterole OR rolreplication OR rolbypassrls))<>2 THEN RAISE EXCEPTION 'GUARD_REPAIR_ROLE_IDENTITY'; END IF;
END $identity$;
LOCK TABLE public._prisma_migrations, public."BuildResource" IN SHARE ROW EXCLUSIVE MODE;
DO $repair$ DECLARE before_oid oid; after_oid oid; g json; BEGIN
 IF (SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)<>158 OR (SELECT jsonb_object_agg(migration_name,checksum) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) IS DISTINCT FROM $pins${pins}$pins$::jsonb OR EXISTS(SELECT 1 FROM public._prisma_migrations WHERE (finished_at IS NULL AND rolled_back_at IS NULL) OR NOT ($pins${pins}$pins$::jsonb ? migration_name)) OR to_regprocedure('public.zoebuild_fly_retirement_evidence(jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'GUARD_REPAIR_LEDGER_DRIFT'; END IF;
 before_oid:=to_regprocedure('{GUARD_NAME}')::oid;
 SELECT q.authority->'guard_identity' INTO g FROM ({SQL}) q;
 IF before_oid IS NULL OR (SELECT count(*) FROM pg_proc WHERE proname='zoebuild_guard_fly_preview_resource' AND pronargs=0)<>1 OR g->>'owner_mode' IS DISTINCT FROM 'postgres' OR g->>'body_sha256' IS DISTINCT FROM '{GUARD_BODY_SHA256}' OR (g->>'shape_matches')::bool IS DISTINCT FROM true OR (g->>'trigger_matches')::bool IS DISTINCT FROM true OR (g->>'default_acl')::bool IS DISTINCT FROM true THEN RAISE EXCEPTION 'GUARD_REPAIR_PRECONDITION'; END IF;
 ALTER FUNCTION {GUARD_NAME} OWNER TO zoeskoul_owner;
 after_oid:=to_regprocedure('{GUARD_NAME}')::oid;
 SELECT q.authority->'guard_identity' INTO g FROM ({SQL}) q;
 IF after_oid IS DISTINCT FROM before_oid OR (SELECT count(*) FROM pg_proc WHERE proname='zoebuild_guard_fly_preview_resource' AND pronargs=0)<>1 OR g->>'owner_mode' IS DISTINCT FROM 'zoeskoul_owner' OR g->>'body_sha256' IS DISTINCT FROM '{GUARD_BODY_SHA256}' OR (g->>'shape_matches')::bool IS DISTINCT FROM true OR (g->>'trigger_matches')::bool IS DISTINCT FROM true OR (g->>'default_acl')::bool IS DISTINCT FROM true THEN RAISE EXCEPTION 'GUARD_REPAIR_POSTCONDITION'; END IF;
END $repair$;
COMMIT;
SELECT 'GUARD_OWNER_REPAIR_COMMITTED';"""

def host(hostname,rid,mhash,planhash,mode='read-only'):
    need(mode in ('read-only','repair-guard-owner'),'MIGRATION_AUTHORITY_MODE')
    need(os.geteuid()==0 and socket.gethostname()==hostname and all(re.fullmatch('[a-f0-9]{64}',x) for x in (rid,mhash,planhash)),'MIGRATION_AUTHORITY_HOST_IDENTITY');os.umask(0o077)
    d=BASE/'runs'/rid
    for p in (BASE,BASE/'runs',d):safe(p,True)
    evidence=d/('migration-rehearsal-'+planhash+'.json');safe(evidence);s=read(evidence)
    need(s.get('status')=='passed' and s.get('run_id')==rid and s.get('plan')==planhash and s.get('production_migration_applied') is False and set(s.get('phases',{}))=={'preflight','candidate-migration-bytes','isolated-postgres','restore-and-ledger','migration-and-retirement-guard'} and all(x.get('status')=='passed' for x in s['phases'].values()),'PASSED_REHEARSAL_REQUIRED')
    th=s['tool_sha256'];need(re.fullmatch('[a-f0-9]{64}',th),'REHEARSAL_TOOL_PIN');tool=d/('migration-rehearsal-tool-'+th+'.py');safe(tool);raw=tool.read_bytes();need(sha(raw)==th,'REHEARSAL_TOOL_DRIFT')
    r={'__name__':'verified_rehearsal','__file__':str(tool)};exec(compile(raw,str(tool),'exec'),r)
    d,e,c,m,plan=r['context'](hostname,rid,mhash,planhash)
    fd=e.lock(BASE/'deployment.lock')
    try:
        e.verify_backup('web',plan['backup']);e.health('web')
        for p,h in plan['config_sha256'].items():need(c.file_digest(P(p))==h,'LIVE_CONFIG_DRIFT')
        for svc in plan['services']:need(c.inspect(c.D,'container',svc['name'])['Id']==svc['old_container_id'],'PREPARED_SERVICE_DRIFT')
        before=c.snapshot(c.D)
        expected,_=r['candidate_migrations'](c,m,plan)
        def admin(sql):return c.out(c.D+['exec','-u','postgres',PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql])
        ident=json.loads(admin(r['IDENT']));need(ident=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'primary':True},'PLATFORM_DB_IDENTITY')
        r['verify_ledger'](expected,json.loads(admin(r['LEDGER'])))
        network=c.inspect(c.D,'network',NET);prod=c.inspect(c.D,'container',PG)
        need(network.get('Internal') is True and network.get('Driver')=='bridge' and not any((prod.get('NetworkSettings',{}).get('Ports') or {}).values()) and NET in prod['NetworkSettings']['Networks'],'PLATFORM_DB_NETWORK_SCOPE')
        ip=prod['NetworkSettings']['Networks'][NET]['IPAddress'];need(ipaddress.ip_address(ip).version==4,'PLATFORM_DB_ADDRESS')
        u=pwd.getpwnam('deploy');secret=P(u.pw_dir)/'.local/share/zoeskoul-db17-hotfix/db5a-stage/migration-url';st=secret.lstat()
        need(stat.S_ISREG(st.st_mode) and not secret.is_symlink() and st.st_uid in (0,u.pw_uid) and not st.st_mode&0o077 and 0<st.st_size<=16384,'MIGRATION_CREDENTIAL_FILE')
        # Secret is only sent through stdin on the host. No environment/argv/log copies.
        credential=validate_url(secret.read_bytes())
        ref=m['IMAGES']['app'];need(c.valid_image(c.inspect(c.D,'image',ref),ref),'CANDIDATE_IMAGE_IDENTITY')
        cmd=c.D+['run','--rm','-i','--pull','never','--network',NET,'--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--workdir','/app/packages/db','--entrypoint','node',ref,'-e',NODE,SQL]
        def probe():
            p=subprocess.run(cmd,input=credential,capture_output=True,timeout=60,check=False)
            need(p.returncode==0,'MIGRATION_CREDENTIAL_CONNECTION_FAILED');return json.loads(p.stdout)
        result=probe()
        row=result['checks']
        print('MIGRATION_CONNECTION_IDENTITY_CHECKS='+json.dumps(identity_report(row,ip),sort_keys=True),flush=True)
        missing=validate_result(row,ip)
        print(json.dumps({'migration_login':LOGIN_ROLE,'effective_role':row['role'],'platform_identity':'PASS','transaction_read_only':True,'privileges':{k:row[k] for k in PRIVILEGES},'prisma_cli_present':result['prisma_cli_present'],'schema_present':result['schema_present']},sort_keys=True),flush=True)
        guard=guard_report(row)
        print('MIGRATION_GUARD_IDENTITY='+json.dumps(guard,sort_keys=True),flush=True)
        need(guard['diagnosis'] in ('authority-present','ownership-or-membership-mismatch'),'MIGRATION_GUARD_DEFINITION_OR_TRIGGER_MISMATCH')
        need(guard['owner_usage']==row['guard_replace_authority'],'MIGRATION_GUARD_AUTHORITY_INCONSISTENT')
        if mode=='repair-guard-owner':
            repair_path=d/('migration-guard-owner-repair-'+planhash+'.json')
            if repair_path.exists():
                safe(repair_path);prior=read(repair_path)
                need(prior.get('run_id')==rid and prior.get('plan')==planhash and prior.get('release')==m['SHA'],'GUARD_REPAIR_JOURNAL_IDENTITY')
            if missing:
                repair_eligible(row,guard,missing,result)
                need(not repair_path.exists() or read(repair_path).get('status')=='started','GUARD_REPAIR_JOURNAL_CONFLICT')
                journal={'schema':1,'run_id':rid,'plan':planhash,'release':m['SHA'],'status':'started','started':e.now(),'before':guard,'operation':'alter-function-owner-only'}
                e.atomic(repair_path,journal)
                # The database transaction rechecks exact cluster, roles, ledger,
                # definition, trigger and ACL, with bounded table lock waits.
                sql=repair_sql(m['PLATFORM_SYSTEM_ID'],expected)
                done=subprocess.run(c.D+['exec','-i','-u','postgres',PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul'],input=sql,text=True,capture_output=True,timeout=60)
                if done.returncode:
                    marker=re.search(r'ERROR:\s+(GUARD_REPAIR_[A-Z_]+)',done.stderr)
                    raise RuntimeError(marker.group(1) if marker else 'GUARD_REPAIR_TRANSACTION_FAILED_OR_LOCK_TIMEOUT')
                need(done.stdout.strip()=='GUARD_OWNER_REPAIR_COMMITTED','GUARD_REPAIR_COMMIT_RESULT')
                journal.update(status='committed',committed_at=e.now());e.atomic(repair_path,journal)
                print('MIGRATION_GUARD_OWNER_REPAIR=COMMITTED',flush=True)
                result=probe();row=result['checks'];missing=validate_result(row,ip);guard=guard_report(row)
            else:
                print('MIGRATION_GUARD_OWNER_REPAIR=ALREADY_CANONICAL',flush=True)
            need(not missing and guard['owner_mode']==OWNER_ROLE and guard['diagnosis']=='authority-present' and guard['default_acl'] is True,'GUARD_REPAIR_POST_COMMIT_VERIFICATION')
            journal=read(repair_path) if repair_path.exists() else {'schema':1,'run_id':rid,'plan':planhash,'release':m['SHA'],'operation':'already-canonical'}
            need(journal['run_id']==rid and journal['plan']==planhash and journal['release']==m['SHA'],'GUARD_REPAIR_JOURNAL_IDENTITY')
            journal.update(status='verified',verified_at=e.now(),after=guard);e.atomic(repair_path,journal)
            print('MIGRATION_GUARD_IDENTITY_AFTER='+json.dumps(guard,sort_keys=True),flush=True)
            print('MIGRATION_GUARD_OWNER_REPAIR=VERIFIED',flush=True)
        del credential
        # No query text, client credentials, or individual connection data.
        sample=json.loads(admin("SELECT COALESCE(json_agg(t),'[]'::json) FROM (SELECT usename AS role, state, count(*) AS connections FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid() GROUP BY usename,state ORDER BY usename,state) t"))
        print('PLATFORM_DB_CONNECTION_SAMPLE='+json.dumps(sample,sort_keys=True),flush=True)
        need(c.snapshot(c.D)==before,'EXISTING_CONTAINER_INVENTORY_CHANGED')
        need(not missing,'MIGRATION_PRIVILEGES_MISSING:'+','.join(missing));need(result['prisma_cli_present'] is True and result['schema_present'] is True,'CANDIDATE_PRISMA_CLI_FILES_MISSING')
        proof={'schema':1,'run_id':rid,'plan':planhash,'release':m['SHA'],'status':'passed','checked_at':e.now(),'rehearsal_state_sha256':c.file_digest(evidence),'checks':{k:row[k] for k in PRIVILEGES},'identity_checks':identity_report(row,ip)['checks'],'guard_identity':guard,'effective_role':row['role'],'migration_login':LOGIN_ROLE,'read_only':True,'cli_files_present':True,'production_migration_applied':False,'rollback_compatibility_verified':False,'admission_barrier_established':False,'owner_repair_requested':mode=='repair-guard-owner'}
        path=d/('migration-authority-'+planhash+'.json')
        if path.exists():safe(path)
        e.atomic(path,proof);print('MIGRATION_AUTHORITY_READ_ONLY=PASS',flush=True);print('PRODUCTION_ACTIVATION=NOT_PERFORMED',flush=True)
    finally:os.close(fd)

def selftest():
    def reject(fn):
        try:fn()
        except (RuntimeError,ValueError):return
        raise AssertionError('EXPECTED_REJECTION')
    row=dict(db='zoeskoul',role='zoeskoul_migrate',login_role='zoeskoul_migrate',server_addr='172.20.0.3',major=17,primary=True,read_only=True,**{k:True for k in PRIVILEGES+ROLE_CHECKS})
    assert validate_result(row,'172.20.0.3')==[]
    owner=dict(row,role=OWNER_ROLE)
    assert validate_result(owner,'172.20.0.3')==[]
    assert identity_report(owner,'172.20.0.3')['effective_role_mode']=='documented-owner'
    assert identity_report(row,'172.20.0.3')['effective_role_mode']=='migration-login'
    for k in ROLE_CHECKS:
        for value in (False,None,'true',1):
            bad=dict(owner,**{k:value});reject(lambda:validate_result(bad,'172.20.0.3'))
            assert identity_report(bad,'172.20.0.3')['checks'][k] is False
        bad=dict(owner);bad.pop(k);reject(lambda:validate_result(bad,'172.20.0.3'))
    for role in ('postgres','unrelated_owner','zoeskoul_runtime'):
        bad=dict(owner,role=role);reject(lambda:validate_result(bad,'172.20.0.3'))
        assert identity_report(bad,'172.20.0.3')['effective_role_mode']=='unexpected'
    reject(lambda:validate_result(dict(owner,login_role=OWNER_ROLE),'172.20.0.3'))
    for k in PRIVILEGES:assert validate_result(dict(owner,**{k:False}),'172.20.0.3')==[k]
    for k,v,label in [('db','other','database'),('role','postgres','current_role'),('login_role','postgres','session_role'),('server_addr','172.20.0.4','private_server_address'),('server_addr',None,'private_server_address'),('major',18,'postgres_major'),('major','17','postgres_major'),('primary',False,'primary'),('primary','true','primary'),('read_only',False,'transaction_read_only'),('read_only','on','transaction_read_only')]:
        bad=dict(row,**{k:v});report=identity_report(bad,'172.20.0.3')
        assert [x for x,y in report['checks'].items() if not y]==[label]
        try:validate_result(bad,'172.20.0.3')
        except RuntimeError as exc:assert str(exc)=='MIGRATION_CONNECTION_IDENTITY:'+label
        else:raise AssertionError('EXPECTED_IDENTITY_REJECTION')
    assert all(identity_report(row,'172.20.0.3')['checks'].values())
    assert '172.20.0.3' not in json.dumps(identity_report(row,'172.20.0.3'))
    assert 'zoeskoul_migrate' not in json.dumps(identity_report(row,'172.20.0.3'))
    assert SQL.startswith('SELECT row_to_json(authority)') and SQL.endswith(') authority')
    print('MIGRATION_IDENTITY_DETAIL_SELF_TEST=PASS (11 negative cases; strict typed checks)')
    print('MIGRATION_OWNER_AUTHORITY_SELF_TEST=PASS (2 allowed modes, 24 negative cases; no host access)')
    good=dict(present=True,owner_mode='zoeskoul_owner',body_sha256=GUARD_BODY_SHA256,owner_usage=True,shape_matches=True,default_acl=True,trigger_matches=True)
    def report(g,count=1):return guard_report({'guard_identity':g,'guard_name_count':count})
    assert report(good)['diagnosis']=='authority-present'
    assert report(dict(good,owner_mode='postgres',owner_usage=False))['diagnosis']=='ownership-or-membership-mismatch'
    assert report({'present':False},0)['diagnosis']=='missing-public-function'
    for g in (dict(good,body_sha256='0'*64),dict(good,shape_matches=False),dict(good,trigger_matches=False)):
        assert report(g)['diagnosis']=='definition-or-trigger-drift'
    assert report(good,2)['diagnosis']=='definition-or-trigger-drift'
    for g in (dict(good,owner_usage='true'),dict(good,owner_mode='unexpected'),dict(good,body_sha256=None)):
        reject(lambda:report(g))
    print('MIGRATION_GUARD_IDENTITY_SELF_TEST=PASS (10 cases; no database access)')
    mismatch=report(dict(good,owner_mode='postgres',owner_usage=False));result={'prisma_cli_present':True,'schema_present':True}
    repair_eligible(owner,mismatch,['guard_replace_authority'],result)
    for bad in (dict(mismatch,owner_mode='other'),dict(mismatch,default_acl=False),dict(mismatch,diagnosis='definition-or-trigger-drift')):
        reject(lambda:repair_eligible(owner,bad,['guard_replace_authority'],result))
    reject(lambda:repair_eligible(owner,mismatch,['guard_replace_authority','ledger_access'],result))
    reject(lambda:repair_eligible(row,mismatch,['guard_replace_authority'],result))
    reject(lambda:repair_eligible(owner,mismatch,['guard_replace_authority'],dict(result,schema_present=False)))
    reject(lambda:repair_sql('not-a-system-id',{}))
    reject(lambda:repair_sql('123',{}))
    print('MIGRATION_GUARD_OWNER_REPAIR_SELF_TEST=PASS (1 positive, 8 negative guards; no database access)')


    validate_url(b'postgresql://zoeskoul_migrate:placeholder@zoeskoul-postgres17:5432/zoeskoul?schema=public')
    for s in (b'postgresql://postgres:p@zoeskoul-postgres17:5432/zoeskoul',b'postgresql://zoeskoul_migrate:p@other:5432/zoeskoul',b'postgresql://zoeskoul_migrate@zoeskoul-postgres17:5432/zoeskoul'):reject(lambda:validate_url(s))
    print('MIGRATION_AUTHORITY_SELF_TEST=PASS (connection identity, privilege, descriptor guards; no host access)')
if __name__=='__main__':
    try:host(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as ex:
        print('MIGRATION_AUTHORITY_BLOCKED='+ (str(ex) if isinstance(ex,RuntimeError) else type(ex).__name__),file=sys.stderr,flush=True);sys.exit(1)
