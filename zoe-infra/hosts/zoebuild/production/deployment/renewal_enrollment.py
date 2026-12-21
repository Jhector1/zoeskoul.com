"""Prepare dedicated Web-host renewal credentials; no owner, service or Infra changes.

Only a candidate image with the reviewed read contract may be used. Existing
credentials are never rotated, and a failed/unknown commit can be reconciled
with the same protected credential. This is NOT transfer authorization.
"""
import argparse,base64,fcntl,hashlib,hmac,json,os,pathlib,pwd,re,secrets,shlex,socket,stat,subprocess,sys,tempfile
P=pathlib.Path
ROLE='zoebuild_hosted_renewal'
STATE=P('/var/lib/zoebuild-deploy')
ROOT=STATE/'hosted-renewal'
LEGACY_ROOT=P('/opt/zoeskoul/secrets/zoebuild-hosted-renewal')
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
PG='zoeskoul-postgres17'
WORKER='zoebuild-web-zoebuild-generation-worker-1'
REF=r'ghcr\.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}'
IDENT=r'[A-Za-z_][A-Za-z0-9_]{0,62}'
HEX=r'[a-f0-9]{64}'
CANDIDATE_ENV=('ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID','ZOEBUILD_APP_DB_SYSTEM_ID','ZOEBUILD_HOSTED_FENCED_PRODUCTION','ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY','ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN','ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN')
CONTRACT="const m=require('./scripts/zoebuild-hosted-renewal-privileges.cjs');console.log(JSON.stringify({columns:m.hostedRenewalColumns(false),sql:m.SQL,flags:m.flags}));"
FLAGS=('default_read_only','transaction_read_only','restricted_role','no_memberships','no_database_ownership','restricted_schemas','required_reads','no_extra_reads','no_object_ownership','no_relation_writes','no_custom_definer_execution','cluster_identity_read')

def need(v,code):
    if not v:raise RuntimeError(code)
def digest(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def safe_directory(path):
    for q in reversed((path,*path.parents)):
        s=q.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'RENEWAL_UNSAFE_DIRECTORY:'+str(q))
def sync(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def read_private(path,uid=0,mode=0o600,limit=8192):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==mode and st.st_nlink==1 and 0<st.st_size<=limit,'RENEWAL_UNSAFE_SECRET_FILE')
        raw=f.read(limit+1);need(len(raw)==st.st_size,'RENEWAL_SECRET_DRIFT');return raw
def put_private(path,raw,uid=0,gid=0):
    fd,tmp=tempfile.mkstemp(prefix='.renewal-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            f.write(raw);f.flush();os.fchown(f.fileno(),uid,gid);os.fchmod(f.fileno(),0o600);os.fsync(f.fileno())
        os.link(tmp,path,follow_symlinks=False)
    finally:os.unlink(tmp)
    sync(path.parent)
def out(args,stdin=None,timeout=45):
    # Neither PostgreSQL failures nor Docker inspect output can echo secrets.
    result=subprocess.run(args,input=stdin,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=timeout)
    need(result.returncode==0,'RENEWAL_COMMAND_FAILED');return result.stdout

def inspect(kind,name,timeout=45):
    rows=json.loads(out(D+[kind,'inspect',name],timeout=timeout));need(isinstance(rows,list) and len(rows)==1,'RENEWAL_INSPECT_IDENTITY');return rows[0]
def psql(sql,timeout=45):return out(D+['exec','-i','-u','postgres',PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul'],sql.encode(),timeout).decode().strip()
PAIRED_PROJECT_COLUMNS=['id','codeProjectId','status','stackId','primaryCustomHostname','redirectCustomDomains']
PAIRED_DOMAIN_COLUMNS=['hostname','buildProjectId','ownerId','removedAt','providerStatus','sslStatus','operationStatus','operationKind']


def contract_check(v,paired=False,domain_redirects=False):
    need(isinstance(v,dict) and set(v)=={'columns','sql','flags'} and v['flags']==list(FLAGS),'RENEWAL_CONTRACT_SHAPE')
    cols=v['columns'];need(type(paired) is bool and isinstance(cols,dict) and 10<=len(cols)<=32,'RENEWAL_CONTRACT_MODE')
    need(type(domain_redirects) is bool and (not domain_redirects or paired),'RENEWAL_CONTRACT_REDIRECT_MODE')
    project_columns=(PAIRED_PROJECT_COLUMNS+['domainRedirects'] if domain_redirects else PAIRED_PROJECT_COLUMNS if paired else PAIRED_PROJECT_COLUMNS[:4])
    need(cols.get('BuildProject')==project_columns and (cols.get('BuildCustomDomain')==PAIRED_DOMAIN_COLUMNS if paired else 'BuildCustomDomain' not in cols),'RENEWAL_CONTRACT_MODE')
    need(all(re.fullmatch(IDENT,t) and isinstance(cs,list) and cs and len(cs)==len(set(cs)) and all(re.fullmatch(IDENT,c) for c in cs) for t,cs in cols.items()),'RENEWAL_CONTRACT_COLUMNS')
    need(isinstance(v['sql'],str) and v['sql'].count('$1')==1 and len(v['sql'])<16000 and v['sql'].startswith('WITH required AS (') and ';' not in v['sql'],'RENEWAL_CONTRACT_QUERY')
    return v

def scram(password,salt=None):
    salt=salt if salt is not None else secrets.token_bytes(16);iterations=4096
    salted=hashlib.pbkdf2_hmac('sha256',password.encode(),salt,iterations)
    client=hmac.new(salted,b'Client Key','sha256').digest();stored=hashlib.sha256(client).digest()
    server=hmac.new(salted,b'Server Key','sha256').digest();b64=lambda x:base64.b64encode(x).decode('ascii')
    return f'SCRAM-SHA-256${iterations}:{b64(salt)}${b64(stored)}:{b64(server)}'
def role_sql(contract,password,cluster):
    v=contract_check(contract);need(re.fullmatch(r'[a-f0-9]{64}',password) and re.fullmatch(r'[1-9][0-9]{0,19}',cluster),'RENEWAL_ROLE_INPUT')
    grants='\n'.join('GRANT SELECT ('+', '.join('"'+c+'"' for c in cols)+') ON TABLE public."'+t+'" TO '+ROLE+';' for t,cols in sorted(v['columns'].items()))
    check=v['sql'].replace('$1',"'"+json.dumps(v['columns'],separators=(',',':'))+"'")
    flags=[k for k in FLAGS if k not in ('default_read_only','transaction_read_only')]
    acl=" AND ".join([f"role='{ROLE}'",*flags])
    # Set role inside the write transaction to prove effective ACLs before
    # commit. Session-role and read-only defaults are independently verified
    # by the real candidate login below. No broad table or role grants.
    return f'''BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s';
DO $$BEGIN IF current_database()<>'zoeskoul' OR current_user<>'postgres' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 170000 AND 179999 OR (SELECT system_identifier::text FROM pg_control_system())<>'{cluster}' OR EXISTS(SELECT FROM pg_roles WHERE rolname='{ROLE}') THEN RAISE EXCEPTION 'renewal identity or role already exists'; END IF; END$$;
CREATE ROLE {ROLE} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '{scram(password)}';
ALTER ROLE {ROLE} SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE zoeskoul TO {ROLE};
GRANT USAGE ON SCHEMA public TO {ROLE};
GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO {ROLE};
{grants}
SET LOCAL ROLE {ROLE};
SELECT ({acl}) IS TRUE AS acl_ok FROM ({check}) reviewed
\\gset
\\if :acl_ok
RESET ROLE;
COMMIT;
\\else
SELECT 1/0;
\\endif
'''

def paired_contract_delta(before,after):
    old=contract_check(before);new=contract_check(after,paired=True)
    need(old['sql']==new['sql'] and old['flags']==new['flags'],'RENEWAL_PAIRED_CONTRACT_QUERY_DRIFT')
    expected={**old['columns'],'BuildProject':PAIRED_PROJECT_COLUMNS,'BuildCustomDomain':PAIRED_DOMAIN_COLUMNS}
    need(new['columns']==expected,'RENEWAL_PAIRED_CONTRACT_DELTA')
    return {'BuildProject':PAIRED_PROJECT_COLUMNS[4:],'BuildCustomDomain':PAIRED_DOMAIN_COLUMNS}


def paired_upgrade_sql(before,after,cluster):
    # The caller must prove exclusive worker ownership, the public fence,
    # exact image/source contracts and prior canonical ACLs before dispatch.
    # No secret rotation or grants outside the reviewed two-table delta.
    delta=paired_contract_delta(before,after)
    need(re.fullmatch(r'[1-9][0-9]{0,19}',cluster),'RENEWAL_ROLE_INPUT')
    grants='\n'.join('GRANT SELECT ('+', '.join('"'+c+'"' for c in cols)+') ON TABLE public."'+t+'" TO '+ROLE+';' for t,cols in sorted(delta.items()))
    flags=[k for k in FLAGS if k not in ('default_read_only','transaction_read_only')]
    acl=' AND '.join([f"role='{ROLE}'",*flags])
    def proof(contract):return contract['sql'].replace('$1',"'"+json.dumps(contract['columns'],separators=(',',':'))+"'")
    return fr'''BEGIN;
SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s';
DO $$BEGIN IF current_database()<>'zoeskoul' OR current_user<>'postgres' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 170000 AND 179999 OR (SELECT system_identifier::text FROM pg_control_system())<>'{cluster}' OR NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{ROLE}') OR NOT EXISTS(SELECT 1 FROM public."_prisma_migrations" WHERE migration_name='20261215150000_zoebuild_custom_domain_pairs' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) THEN RAISE EXCEPTION 'paired renewal database identity'; END IF; END$$;
LOCK TABLE public."BuildCustomDomain" IN SHARE MODE;
DO $$BEGIN IF EXISTS(SELECT FROM public."BuildCustomDomain" WHERE "removedAt" IS NULL OR "operationStatus"='pending') THEN RAISE EXCEPTION 'paired renewal existing domain review required'; END IF; END$$;
SET LOCAL ROLE {ROLE};
SELECT ({acl}) IS TRUE AS old_acl_ok FROM ({proof(before)}) reviewed
\gset
\if :old_acl_ok
RESET ROLE;
{grants}
SET LOCAL ROLE {ROLE};
SELECT ({acl}) IS TRUE AS new_acl_ok FROM ({proof(after)}) reviewed
\gset
\if :new_acl_ok
RESET ROLE;
COMMIT;
\else
SELECT 1/0;
\endif
\else
SELECT 1/0;
\endif
'''



# Exact dependency set of the reviewed Free eligibility and invoker history
# predicate. Never include raw provider events, review evidence or credentials.
BILLING_ACL_DELTA={
    'Subscription':['id','trialEnd','updatedAt'],
    'PlatformProductCheckoutReservation':['userId','product','attemptId','reservedAt'],
    'PlatformSubscriptionHistoryReview':['subscriptionId','ownerId','historicalCustomerId','reviewedCurrentCustomerId','reviewedPriceId','subscriptionUpdatedAt'],
    'StripeEvent':['subscriptionId','objectId','customerId','livemode'],
}
BILLING_MIGRATIONS={
    '20261218110000_reviewed_legacy_subscription_history':'4d5f976af8218ef0132c2a9eea4d191371ec9d775e4483c067dfbe471914d359',
    '20261218233000_product_billing_identity':'13179eae627ccdec3d7814422867f3aeefcc64f48c4baf52b6a7c365022e7180',
}
BILLING_HISTORY_BODY_SHA='8459fe8b5fef1dc761b2e39928f10e0d9ea0cbe256430a79587ab66ef3b30f93'

def billing_contract_delta(before,after):
    old=contract_check(before,paired=True);new=contract_check(after,paired=True)
    need(old['sql']==new['sql'] and old['flags']==new['flags'],'RENEWAL_BILLING_CONTRACT_QUERY_DRIFT')
    expected={k:list(v) for k,v in old['columns'].items()}
    need('Subscription' in expected,'RENEWAL_BILLING_SUBSCRIPTION_SCOPE')
    for table,cols in BILLING_ACL_DELTA.items():
        need((table=='Subscription' or table not in expected) and not set(cols)&set(expected.get(table,[])),'RENEWAL_BILLING_BASELINE_SCOPE')
        expected[table]=expected.get(table,[])+cols
    need(new['columns']==expected,'RENEWAL_BILLING_CONTRACT_DELTA')
    return BILLING_ACL_DELTA

def billing_acl_sql(before,after,cluster,*,commit=False):
    """Read-only preflight or one explicit, fenced, transactional ACL change.
    Preflight proves the old ACL and dependency shape; candidate restricted
    login and exact route coverage are proved after commit, before handoff.
    """
    delta=billing_contract_delta(before,after)
    need(re.fullmatch(r'[1-9][0-9]{0,19}',cluster) and type(commit) is bool,'RENEWAL_BILLING_SQL_INPUT')
    migration_checks=' AND '.join(f"EXISTS(SELECT FROM public.\"_prisma_migrations\" WHERE migration_name='{name}' AND checksum='{checksum}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)" for name,checksum in BILLING_MIGRATIONS.items())
    column_checks=' AND '.join(f"EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid=to_regclass('public.\"{table}\"') AND attname='{col}' AND attnum>0 AND NOT attisdropped)" for table,cols in delta.items() for col in cols)
    flags=[k for k in FLAGS if k not in ('default_read_only','transaction_read_only')]
    acl=' AND '.join([f"role='{ROLE}'",*flags])
    def proof(contract):return contract['sql'].replace('$1',"'"+json.dumps(contract['columns'],separators=(',',':'))+"'")
    before_check=proof(before);after_check=proof(after)
    grants='\n'.join('GRANT SELECT ('+', '.join('"'+col+'"' for col in cols)+') ON TABLE public."'+table+'" TO '+ROLE+';' for table,cols in sorted(delta.items()))
    # No SECURITY DEFINER exception. The historical predicate must match the
    # reviewed invoker body as well as the immutable migration receipts.
    sql=('BEGIN;\n' if commit else 'BEGIN READ ONLY;\n')+fr"""SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s';
DO $$BEGIN IF current_database()<>'zoeskoul' OR current_user<>'postgres' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 170000 AND 179999 OR (SELECT system_identifier::text FROM pg_control_system())<>'{cluster}' OR NOT ({migration_checks}) OR NOT ({column_checks}) OR NOT EXISTS(
 SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid=p.prolang
 WHERE p.oid=to_regprocedure('public.zoebuild_reviewed_legacy_subscription(text)') AND NOT p.prosecdef AND p.provolatile='s' AND l.lanname='sql' AND p.prorettype='boolean'::regtype AND p.proconfig=ARRAY['search_path=pg_catalog, public'] AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='{BILLING_HISTORY_BODY_SHA}'
) THEN RAISE EXCEPTION 'renewal billing dependency identity'; END IF; END$$;
SET LOCAL ROLE {ROLE};
SELECT ({acl} AND has_function_privilege(current_user,'public.zoebuild_reviewed_legacy_subscription(text)','EXECUTE')) IS TRUE AS old_acl_ok FROM ({before_check}) reviewed
\gset
\if :old_acl_ok
RESET ROLE;
"""
    if commit:
        sql+=fr"""{grants}
SET LOCAL ROLE {ROLE};
SELECT ({acl} AND has_function_privilege(current_user,'public.zoebuild_reviewed_legacy_subscription(text)','EXECUTE')) IS TRUE AS new_acl_ok FROM ({after_check}) reviewed
\gset
\if :new_acl_ok
RESET ROLE;
COMMIT;
\else
SELECT 1/0;
\endif
"""
    else:
        sql+='ROLLBACK;\n'
    return sql+"\\else\nSELECT 1/0;\n\\endif\n"

def domain_redirect_contract_delta(before,after):
    old=contract_check(before,paired=True)
    new=contract_check(after,paired=True,domain_redirects=True)
    need(old['sql']==new['sql'] and old['flags']==new['flags'],'RENEWAL_REDIRECT_CONTRACT_QUERY_DRIFT')
    expected={**old['columns'],'BuildProject':PAIRED_PROJECT_COLUMNS+['domainRedirects']}
    need(new['columns']==expected,'RENEWAL_REDIRECT_CONTRACT_DELTA')
    return {'BuildProject':['domainRedirects']}


def domain_redirect_acl_sql(before,after,cluster,*,commit=False):
    """SQL contract for a later fenced post-migration renewal handoff.
    No dispatch occurs here. Old and candidate effective ACLs must match
    exactly, and the verified migration and nullable JSONB column must exist.
    """
    import application_update as app
    domain_redirect_contract_delta(before,after)
    need(re.fullmatch(r'[1-9][0-9]{0,19}',cluster) and type(commit) is bool,'RENEWAL_REDIRECT_SQL_INPUT')
    flags=[k for k in FLAGS if k not in ('default_read_only','transaction_read_only')]
    acl=' AND '.join([f"role='{ROLE}'",*flags])
    def proof(contract):return contract['sql'].replace('$1',"'"+json.dumps(contract['columns'],separators=(',',':'))+"'")
    sql=('BEGIN;\n' if commit else 'BEGIN READ ONLY;\n')+fr"""SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s';
DO $$BEGIN IF current_database()<>'zoeskoul' OR current_user<>'postgres' OR pg_is_in_recovery() OR current_setting('server_version_num')::int NOT BETWEEN 170000 AND 179999 OR (SELECT system_identifier::text FROM pg_control_system())<>'{cluster}' OR NOT EXISTS(
 SELECT FROM public."_prisma_migrations" WHERE migration_name='{app.DOMAIN_REDIRECT_MIGRATION}' AND checksum='{app.DOMAIN_REDIRECT_MIGRATION_SHA}' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
) OR ({app.domain_redirect_column_sql()})<>1 THEN RAISE EXCEPTION 'renewal redirect dependency identity'; END IF; IF EXISTS(SELECT FROM public."BuildProject" WHERE "domainRedirects" IS NOT NULL) THEN RAISE EXCEPTION 'renewal redirect initial state'; END IF; END$$;
SET LOCAL ROLE {ROLE};
SELECT ({acl}) IS TRUE AS old_acl_ok FROM ({proof(before)}) reviewed
\gset
\if :old_acl_ok
RESET ROLE;
"""
    if commit:
        sql+=fr"""GRANT SELECT ("domainRedirects") ON TABLE public."BuildProject" TO {ROLE};
SET LOCAL ROLE {ROLE};
SELECT ({acl}) IS TRUE AS new_acl_ok FROM ({proof(after)}) reviewed
\gset
\if :new_acl_ok
RESET ROLE;
COMMIT;
\else
SELECT 1/0;
\endif
"""
    else:sql+='ROLLBACK;\n'
    return sql+"\\else\nSELECT 1/0;\n\\endif\n"


def install_redirect_acl_environment(before,after,cluster,old_env,ref,revision,count,coverage,prior_container,assert_worker_fenced,record,*,timeout=45):
    """Post-migration coordinator substep, with worker renewing and old
    independent service proved stopped by caller's fence on every boundary.

    Grant only the reviewed nullable column; keep all credentials unchanged.
    Exact old ACL and env are required, so an uncertain commit never replays.
    No new owner, key, container, database or customer grant is created here.
    """
    import coordinator_peer as peer
    import renewal_web_proof as web
    need(re.fullmatch(REF,ref) and re.fullmatch('[a-f0-9]{40}',revision) and
         set(old_env)==set(CANDIDATE_ENV)|{'NODE_ENV','TSX_DISABLE_CACHE','ZOEBUILD_HOSTED_RENEWAL_SERVICE','ZOEBUILD_CUSTOM_DOMAINS_ENABLED'} and
         old_env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1' and 0<timeout<=45 and
         type(count) is int and 1<=count<=16 and isinstance(coverage,str) and re.fullmatch(HEX,coverage),'RENEWAL_REDIRECT_ENV_SCOPE')
    domain_redirect_contract_delta(before,after)
    def guard():
        assert_worker_fenced()
        row=inspect('container',web.SERVICE,timeout=min(5,timeout));state=row['State']
        need(web.identity(row)==prior_container and row['Name']=='/'+web.SERVICE and
             not state['Running'] and state['Status']=='exited' and state['ExitCode']==0 and
             not state.get('OOMKilled') and row['HostConfig']['RestartPolicy']['Name'] in ('','no'),
             'RENEWAL_REDIRECT_PREDECESSOR_NOT_STOPPED')
    path=ROOT/'application.env';safe_directory(ROOT)
    guard()
    raw=read_private(path);password=load_password(raw,old_env)
    new_env={**old_env,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
    new_raw=env_bytes(new_env,password);del password
    psql(domain_redirect_acl_sql(before,after,cluster),timeout=timeout)
    guard()
    need(read_private(path)==raw,'RENEWAL_REDIRECT_ENV_DRIFT')
    pin_before=hashlib.sha256(raw).hexdigest();pin_after=hashlib.sha256(new_raw).hexdigest()
    record('renewal-redirect-acl-intent',{'added_columns':{'BuildProject':['domainRedirects']}})
    guard()
    psql(domain_redirect_acl_sql(before,after,cluster,commit=True),timeout=timeout)
    record('renewal-redirect-acl-committed',{})
    guard()
    need(read_private(path)==raw,'RENEWAL_REDIRECT_ENV_DRIFT')
    record('renewal-redirect-environment-intent',{'redirects_enabled':True})
    peer.atomic_bytes(path,new_raw,mode=0o600,uid=0,gid=0,expected=pin_before)
    need(read_private(path)==new_raw and hashlib.sha256(read_private(path)).hexdigest()==pin_after,'RENEWAL_REDIRECT_ENV_POSTCONDITION')
    del raw,new_raw
    record('renewal-redirect-environment-installed',{})
    guard()
    lines=out(isolated_candidate_command()+['--network','zoeskoul_db_private','--env-file',str(path),ref,
              'scripts/zoebuild-generation-worker.cjs','--hosted-grants-check'],timeout=timeout).decode()
    projection(lines,count,coverage)
    guard()
    need(hashlib.sha256(read_private(path)).hexdigest()==pin_after,'RENEWAL_REDIRECT_ENV_DRIFT')
    record('renewal-redirect-projection-proved',{'routes':count,'coverage_sha256':coverage})
    return new_env


def _env_from_worker(row,cluster,running):
    labels=row['Config']['Labels'];state=row['State']
    need(row['Name']=='/'+WORKER and state['Running'] is running and not state.get('Restarting') and not state.get('Paused') and not state.get('OOMKilled') and labels['com.docker.compose.project']=='zoebuild-web' and labels['com.docker.compose.service']=='zoebuild-generation-worker','RENEWAL_WORKER_SCOPE')
    e={}
    for line in row['Config']['Env']:
        key,sep,value=line.partition('=');need(sep and key not in e,'RENEWAL_WORKER_ENV_DUPLICATE');e[key]=value
    v={k:e.get(k) for k in CANDIDATE_ENV}
    need(v['ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID']==cluster and re.fullmatch(r'[1-9][0-9]{0,19}',v['ZOEBUILD_APP_DB_SYSTEM_ID'] or '') and v['ZOEBUILD_APP_DB_SYSTEM_ID']!=cluster,'RENEWAL_PLATFORM_IDENTITY')
    need(v['ZOEBUILD_HOSTED_FENCED_PRODUCTION']==v['ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY']=='1' and v['ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN']=='https://zoebuild.site' and v['ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN']=='https://build.zoeskoul.com','RENEWAL_HOSTED_ORIGIN')
    domain_mode=e.get('ZOEBUILD_CUSTOM_DOMAINS_ENABLED','0');need(domain_mode in ('0','1'),'RENEWAL_EXISTING_CUSTOM_DOMAIN_MODE')
    need('zoeskoul_db_private' in row['NetworkSettings']['Networks'],'RENEWAL_PLATFORM_NETWORK')
    redirect=e.get('ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED','0')
    need(redirect in ('0','1') and (redirect=='0' or domain_mode=='1'),'RENEWAL_EXISTING_REDIRECT_MODE')
    return {**v,'NODE_ENV':'production','TSX_DISABLE_CACHE':'1','ZOEBUILD_HOSTED_RENEWAL_SERVICE':'1','ZOEBUILD_CUSTOM_DOMAINS_ENABLED':domain_mode,**({'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'} if redirect=='1' else {})}

def env_from_worker(row,cluster):return _env_from_worker(row,cluster,True)

def env_from_retained_worker(row,cluster):
    """Recover the already-reviewed nonsecret renewal environment.

    This accepts only the exact stopped original worker. The caller still
    pins its immutable container identity to the prepared deployment plan.
    """
    return _env_from_worker(row,cluster,False)

def env_bytes(expected,password):
    need(re.fullmatch(r'[a-f0-9]{64}',password),'RENEWAL_PASSWORD_FORMAT')
    values={**expected,'DATABASE_URL':f'postgresql://{ROLE}:{password}@{PG}:5432/zoeskoul?schema=public'}
    return ''.join(f'{k}={v}\n' for k,v in sorted(values.items())).encode()
def load_password(raw,expected):
    match=re.search(rb'^DATABASE_URL=postgresql://zoebuild_hosted_renewal:([a-f0-9]{64})@zoeskoul-postgres17:5432/zoeskoul\?schema=public$',raw,re.M)
    need(match is not None,'RENEWAL_EXISTING_CREDENTIAL_FORMAT');password=match.group(1).decode()
    need(hmac.compare_digest(raw,env_bytes(expected,password)),'RENEWAL_EXISTING_CREDENTIAL_DRIFT');return password

def projection(lines,count,coverage,*,database_count=None,database_coverage=None):
    prefix='HOSTED_RENEWAL_READ_ONLY_PROJECTION='
    values=[json.loads(line[len(prefix):]) for line in lines.splitlines() if line.startswith(prefix)]
    need(type(count) is int and 1<=count<=16 and isinstance(coverage,str) and re.fullmatch(HEX,coverage),'RENEWAL_PROJECTION_SCOPE')
    need((database_count is None and database_coverage is None) or (type(database_count) is int and 1<=database_count<=count and isinstance(database_coverage,str) and re.fullmatch(HEX,database_coverage)),'RENEWAL_PROJECTION_DATABASE_SCOPE')
    expected={'runtimeScopes':database_count or 0,'runtimeProjected':database_count or 0,'routeSelected':count,'routeProjected':count,'routeCoverageSha256':coverage}
    if database_count is not None:expected['databaseCoverageSha256']=database_coverage
    need(len(values)==1 and isinstance(values[0],dict) and all(type(values[0].get(k)) is int for k in ('runtimeScopes','runtimeProjected','routeSelected','routeProjected')) and values[0]==expected,'RENEWAL_PROJECTION_COVERAGE_MISMATCH')
    need('HOSTED_RENEWAL_RESTRICTED_ROLE=PASS' in lines.splitlines() and 'HOSTED_RENEWAL_PROJECTION_CHECK=PASS' in lines.splitlines(),'RENEWAL_CANDIDATE_CHECK_MISSING')
    return values[0]

def isolated_candidate_command():
    return D+['run','--rm','--pull=never','--read-only','--tmpfs','/tmp:rw,noexec,nosuid,size=64m','--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit','128','--memory','512m','--user','node','--workdir','/app/apps/zoebuild','--entrypoint','node']

def image_contract(ref,revision,paired,timeout=20,*,domain_redirects=False):
    need(re.fullmatch(REF,ref) and re.fullmatch('[a-f0-9]{40}',revision) and type(paired) is bool,'RENEWAL_CONTRACT_IMAGE_SCOPE')
    row=inspect('image',ref,timeout=timeout)
    need(ref in row['RepoDigests'] and row['Config']['Labels']['org.opencontainers.image.revision']==revision and row['Architecture']=='amd64' and row['Os']=='linux','RENEWAL_IMAGE_PIN')
    need(type(domain_redirects) is bool and (not domain_redirects or paired),'RENEWAL_CONTRACT_REDIRECT_MODE')
    selector='hostedRenewalColumns(true,false,true)' if domain_redirects else 'hostedRenewalColumns(true)' if paired else 'hostedRenewalColumns(false)'
    code=CONTRACT.replace('hostedRenewalColumns(false)',selector)
    return contract_check(json.loads(out(isolated_candidate_command()+['--network','none',ref,'-e',code],timeout=timeout)),paired,domain_redirects)


def domain_redirect_candidate_contracts(prior_ref,prior_revision,ref,revision):
    before=image_contract(prior_ref,prior_revision,True)
    compatible=image_contract(ref,revision,True)
    need(before==compatible,'RENEWAL_REDIRECT_DISABLED_CONTRACT_DRIFT')
    after=image_contract(ref,revision,True,domain_redirects=True)
    domain_redirect_contract_delta(before,after)
    return before,after


def redirect_contract_review_remote(host,pin,manifest_pin,release_json):
    """Network-isolated image-contract inspection of the prepared Web scope.
    No SQL, credential or service mutation; the exact old renewal stays up.
    """
    need(os.geteuid()==0 and socket.gethostname()==host and re.fullmatch(HEX,pin) and re.fullmatch(HEX,manifest_pin),'RENEWAL_REDIRECT_REVIEW_HOST')
    cfg=json.loads(release_json)
    safe_directory(STATE)
    fd=os.open(STATE/'deployment.lock',os.O_RDONLY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        path=STATE/'update-prepared';safe_directory(path)
        doc=json.loads(read_private(path/(pin+'.json'),limit=2097152))
        need(digest(canonical(doc))==pin and doc['role']=='web' and doc['host']==host and doc['kind']=='routine-update-preparation' and doc['activation_authorized'] is False and
             doc['baseline_manifest_sha256']==manifest_pin and doc['release']==cfg,'RENEWAL_REDIRECT_REVIEW_PREPARATION')
        e=doc['evidence'];prior=e['renewal_retained_web'];proof=e['migration_rehearsal']
        need(prior['domain_mode']=='paired' and proof['preserved'] is True and proof['production_migration_applied'] is False and proof['pending']==cfg['migration_plan']['pending'],'RENEWAL_REDIRECT_REVIEW_REHEARSAL')
        def live():
            row=inspect('container','zoebuild-web-zoebuild-hosted-renewal-1')
            state=row['State']
            identity={'id':row['Id'],'image_id':row['Image'],'started_at':state['StartedAt'],'restart_count':row['RestartCount']}
            need(identity==prior['container'] and row['Config']['Image']==prior['image'] and state['Running'] and not state.get('Restarting') and state.get('Health',{}).get('Status')=='healthy','RENEWAL_REDIRECT_REVIEW_LIVE_DRIFT')
            image=inspect('image',prior['image'])
            need(image['Id']==identity['image_id'],'RENEWAL_REDIRECT_REVIEW_IMAGE_DRIFT')
        live()
        before,after=domain_redirect_candidate_contracts(prior['image'],prior['revision'],cfg['app'],cfg['release'])
        live()
        result={'prepared':pin,'release':cfg['release'],'prior_image':prior['image'],'prior_revision':prior['revision'],'candidate_image':cfg['app'],
                'before_sha256':digest(canonical(before)),'after_sha256':digest(canonical(after)),
                'added_columns':{'BuildProject':['domainRedirects']},'production_mutated':False}
        print('RENEWAL_REDIRECT_CONTRACT_REVIEW='+json.dumps(result,sort_keys=True),flush=True)
    finally:os.close(fd)

def paired_candidate_contracts(prior_ref,prior_revision,ref,revision):
    old=image_contract(prior_ref,prior_revision,False);canonical=image_contract(ref,revision,False);paired=image_contract(ref,revision,True)
    need(old==canonical,'RENEWAL_PAIRED_CANONICAL_CONTRACT_DRIFT');paired_contract_delta(old,paired)
    return old,paired

def remote(host,cluster,revision,ref,baseline,contract_hash,count,coverage):
    need(os.geteuid()==0 and socket.gethostname()==host,'RENEWAL_WEB_HOST_IDENTITY')
    need(re.fullmatch(REF,ref) and all(re.fullmatch('[a-f0-9]{40}',v) for v in (revision,baseline)) and re.fullmatch(HEX,contract_hash) and re.fullmatch(HEX,coverage) and 1<=int(count)<=16,'RENEWAL_ENROLLMENT_INPUT')
    count=int(count);safe_directory(STATE);safe_directory(ROOT.parent)
    fd=os.open(STATE/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        for journal in (STATE/'runs').glob('*/routine-journal.json'):
            # Root-only coordinator journals are the same scope as media provisioning.
            safe_directory(journal.parent);need(json.loads(read_private(journal,limit=2097152))['status'] in ('passed','opened','rolled-back','aborted-before-maintenance','drain-aborted'),'RENEWAL_ACTIVE_DEPLOYMENT')
        old=inspect('container',WORKER);image=inspect('image',ref);old_image=inspect('image',old['Image'])
        need(old_image['Config']['Labels']['org.opencontainers.image.revision']==baseline and ref in image['RepoDigests'] and image['Config']['Labels']['org.opencontainers.image.revision']==revision and image['Architecture']=='amd64' and image['Os']=='linux','RENEWAL_IMAGE_PIN')
        expected=env_from_worker(old,cluster);need(expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_INITIAL_CANONICAL_ONLY')
        base=isolated_candidate_command()
        reviewed=contract_check(json.loads(out(base+['--network','none',ref,'-e',CONTRACT])))
        need(digest(canonical(reviewed))==contract_hash,'RENEWAL_CANDIDATE_CONTRACT_DRIFT')
        identity=psql("SELECT json_build_object('cluster',(SELECT system_identifier::text FROM pg_control_system()),'db',current_database(),'major',current_setting('server_version_num')::int/10000,'primary',NOT pg_is_in_recovery(),'role_exists',EXISTS(SELECT FROM pg_roles WHERE rolname='zoebuild_hosted_renewal'));\n")
        state=json.loads(identity);need(state=={'cluster':cluster,'db':'zoeskoul','major':17,'primary':True,'role_exists':state.get('role_exists')} and type(state['role_exists']) is bool,'RENEWAL_DB_IDENTITY')
        if not os.path.lexists(ROOT):
            need(not os.path.lexists(LEGACY_ROOT),'RENEWAL_LEGACY_CREDENTIAL_REVIEW_REQUIRED')
            ROOT.mkdir(mode=0o700);sync(ROOT.parent)
        safe_directory(ROOT);need(stat.S_IMODE(ROOT.stat().st_mode)==0o700,'RENEWAL_ROOT_MODE')
        env=ROOT/'application.env'
        if os.path.lexists(env):password=load_password(read_private(env),expected)
        else:
            need(not state['role_exists'],'RENEWAL_EXISTING_ROLE_NO_CREDENTIAL');password=secrets.token_hex(32);put_private(env,env_bytes(expected,password))
        if not state['role_exists']:psql(role_sql(reviewed,password,cluster))
        del password
        # The candidate login verifies effective ACLs, actual DB identity and
        # exact current route coverage, not merely successful GRANT statements.
        lines=out(base+['--network','zoeskoul_db_private','--env-file',str(env),ref,'scripts/zoebuild-generation-worker.cjs','--hosted-grants-check'],timeout=90).decode()
        projection(lines,count,coverage)
        # Generate key only after the DB candidate proof. No Infra SSH key
        # enrollment, owner marker, application restart, or service start here.
        key=ROOT/'ssh_key';pub=ROOT/'ssh_key.pub'
        if not os.path.lexists(key):
            need(not os.path.lexists(pub),'RENEWAL_PUBLIC_KEY_WITHOUT_PRIVATE_KEY')
            with tempfile.TemporaryDirectory(prefix='.key-',dir=ROOT) as td:
                p=P(td)/'key';out(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-C','zoebuild-hosted-renewal','-f',str(p)])
                put_private(key,read_private(p),1000,1000)
        read_private(key,1000)
        public=out(['/usr/bin/ssh-keygen','-y','-f',str(key)]).strip().split()
        need(len(public)>=2 and public[0]==b'ssh-ed25519' and re.fullmatch(rb'[A-Za-z0-9+/]+={0,2}',public[1]),'RENEWAL_PUBLIC_KEY_FORMAT')
        raw=b' '.join(public[:2])+b' zoebuild-hosted-renewal\n'
        if os.path.lexists(pub):need(hmac.compare_digest(read_private(pub),raw),'RENEWAL_PUBLIC_KEY_DRIFT')
        else:put_private(pub,raw)
        new=inspect('container',WORKER);need((old['Id'],old['Image'],old['State']['StartedAt'],old['RestartCount'])==(new['Id'],new['Image'],new['State']['StartedAt'],new['RestartCount']) and new['State']['Running'],'RENEWAL_WORKER_DRIFT')
        print('HOSTED_RENEWAL_PUBLIC_KEY='+raw.decode().strip(),flush=True)
        print('HOSTED_RENEWAL_CREDENTIALS=PASS PROJECTION_COVERAGE=PASS OWNER_CHANGED=NO SERVICE_STARTED=NO',flush=True)
    finally:os.close(fd)

def selftest():
    fixture={'columns':{'BuildProject':['id','codeProjectId','status','stackId'],**{f'Fixture{i}':['id'] for i in range(9)}},'sql':'WITH required AS (SELECT $1::jsonb) SELECT 1','flags':list(FLAGS)}
    s=role_sql(fixture,'a'*64,'123');assert 'a'*64 not in s and 'NOINHERIT NOSUPERUSER' in s and 'GRANT SELECT ("id", "codeProjectId", "status", "stackId")' in s and 'SET LOCAL ROLE zoebuild_hosted_renewal' in s and 'GRANT ALL' not in s
    assert scram('a'*64,b'1'*16)==scram('a'*64,b'1'*16) and scram('a'*64,b'1'*16)!=scram('b'*64,b'1'*16)
    e={'NODE_ENV':'production'};raw=env_bytes(e,'a'*64);assert load_password(raw,e)=='a'*64
    expected='b'*64;lines='HOSTED_RENEWAL_READ_ONLY_PROJECTION='+json.dumps({'runtimeScopes':0,'runtimeProjected':0,'routeSelected':1,'routeProjected':1,'routeCoverageSha256':expected})+'\nHOSTED_RENEWAL_RESTRICTED_ROLE=PASS\nHOSTED_RENEWAL_PROJECTION_CHECK=PASS\n'
    assert projection(lines,1,expected)['routeSelected']==1
    for fn in (lambda:load_password(raw+b'OTHER=x\n',e),lambda:role_sql(fixture,'bad','123'),lambda:contract_check({**fixture,'columns':{**fixture['columns'],'Bad;SQL':['id']}}),lambda:projection(lines,2,expected),lambda:projection(lines,1,'a'*64),lambda:projection(lines+lines,1,expected)):
        try:fn()
        except RuntimeError:pass
        else:raise AssertionError('negative accepted')
    from copy import deepcopy
    paired=deepcopy(fixture);paired['columns'].update(BuildProject=PAIRED_PROJECT_COLUMNS,BuildCustomDomain=PAIRED_DOMAIN_COLUMNS)
    assert paired_contract_delta(fixture,paired)=={'BuildProject':PAIRED_PROJECT_COLUMNS[4:],'BuildCustomDomain':PAIRED_DOMAIN_COLUMNS}
    sql=paired_upgrade_sql(fixture,paired,'123');assert sql.count('GRANT SELECT (')==2 and 'GRANT ALL' not in sql and 'ALTER ROLE' not in sql and 'CREATE ROLE' not in sql and sql.index('old_acl_ok')<sql.index('GRANT SELECT (')<sql.index('new_acl_ok')<sql.index('COMMIT;')
    for bad in ({**paired,'sql':paired['sql']+' '},{**paired,'columns':{**paired['columns'],'User':['id','password']}},{**paired,'columns':{**paired['columns'],'BuildCustomDomain':PAIRED_DOMAIN_COLUMNS+['secret']}}):
        try:paired_contract_delta(fixture,bad)
        except RuntimeError:pass
        else:raise AssertionError('unreviewed paired ACL accepted')
    # Match the actual application read contract, including every existing
    # canonical permission. A fixture-only list is not enough for this check.
    app=P(__file__).resolve().parents[5]/'apps/zoebuild'
    script="const m=require('./scripts/zoebuild-hosted-renewal-privileges.cjs');console.log(JSON.stringify([false,true].map(mode=>({columns:m.hostedRenewalColumns(mode),sql:m.SQL,flags:m.flags}))))"
    actual=json.loads(subprocess.check_output(['node','-e',script],cwd=app,timeout=20))
    assert paired_contract_delta(*actual)=={'BuildProject':PAIRED_PROJECT_COLUMNS[4:],'BuildCustomDomain':PAIRED_DOMAIN_COLUMNS}
    generated=paired_upgrade_sql(*actual,'123');assert 'no_extra_reads' in generated and 'no_relation_writes' in generated and generated.count('GRANT SELECT (')==2
    print('HOSTED_RENEWAL_PAIRED_ACL_CONTRACT_SELF_TEST=PASS (actual application contract, exact two-table delta, pre/post ACL guard, existing domain denial; generated SQL only)')
    print('HOSTED_RENEWAL_CREDENTIAL_PREPARATION_SELF_TEST=PASS (SQL scope, SCRAM, exact credential and projection checks; no PostgreSQL, Docker or SSH)')

def local():
    import deploy
    n=argparse.ArgumentParser();n.add_argument('manifest');n.add_argument('--release-sha',required=True);n.add_argument('--app-image',required=True);n.add_argument('--baseline-revision',required=True);n.add_argument('--retained-count',type=int,required=True);n.add_argument('--retained-coverage-sha',required=True);a=n.parse_args()
    m=deploy.manifest(P(a.manifest));app=P(__file__).resolve().parents[5]/'apps/zoebuild'
    # The source and immutable candidate must agree on the exact ACL contract.
    expected=contract_check(json.loads(subprocess.check_output(['node','-e',CONTRACT],cwd=app)))
    source=P(__file__).read_text();loader="import sys\nns={'__name__':'renewal_remote'}\nexec(compile("+repr(source)+",'renewal-enrollment','exec'),ns)\ntry:ns['remote'](*sys.argv[1:])\nexcept Exception as e:\n print('HOSTED_RENEWAL_CREDENTIALS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)"
    args=(m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],a.release_sha,a.app_image,a.baseline_revision,digest(canonical(expected)),str(a.retained_count),a.retained_coverage_sha)
    deploy.ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in args))
if __name__=='__main__':
    if sys.argv[1:]==['self-test']:selftest()
    else:local()
