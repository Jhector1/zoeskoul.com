"""Prepare an application-only update against the accepted deployed V1 baseline.
Ordinary staging/preparation never stops services or mutates admission.
The explicitly approved historical transport retirement only replaces the signer.
The historical coordinator package and its receipts are not rewritten.
"""
import base64, copy, hashlib, json, os, pathlib, shlex, subprocess, sys, tempfile
P=pathlib.Path
HERE=P(__file__).resolve().parent
# Release identities are arguments, not source constants. The original
# cutover receipt is still the authority for this historical baseline adapter.
import re
HEX=re.compile(r'[a-f0-9]{64}')
REV=re.compile(r'[a-f0-9]{40}')
APP_REF=re.compile(r'ghcr\.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}')
RUNNER_REF=re.compile(r'ghcr\.io/jhector1/zoeskoul-runner@sha256:[a-f0-9]{64}')

def need(ok,msg):
    if not ok:raise RuntimeError(msg)

def sha(b):return hashlib.sha256(b).hexdigest()

def validate_release(parent,revision,reference,baseline_code):
    need(all(isinstance(x,str) for x in (parent,revision,reference,baseline_code)) and REV.fullmatch(parent) and REV.fullmatch(revision) and parent!=revision and APP_REF.fullmatch(reference) and HEX.fullmatch(baseline_code),'APP_UPDATE_RELEASE_ARGUMENTS')
    return {'baseline_revision':parent,'release':revision,'candidate_image':reference,'baseline_code':baseline_code}

def validate_source(parent,revision,paths):
    need(REV.fullmatch(parent) and REV.fullmatch(revision) and parent!=revision and bool(paths) and len(paths)==len(set(paths)) and all(n.startswith('apps/zoebuild/') or n=='.github/workflows/build-zoebuild-image.yml' for n in paths),'APP_UPDATE_SOURCE_SCOPE')

def source_checkout(cfg):
    root=HERE.parents[4]
    def git(*args):return subprocess.check_output(['git',*args],cwd=root,text=True).strip()
    parent,revision=cfg['baseline_revision'],cfg['release']
    subprocess.run(['git','merge-base','--is-ancestor',parent,revision],cwd=root,check=True)
    subprocess.run(['git','merge-base','--is-ancestor',revision,'HEAD'],cwd=root,check=True)
    validate_source(parent,revision,git('diff','--name-only','--no-renames',parent,revision).splitlines())
    need(git('diff','--name-only',revision,'--','apps','packages','.github')=='' and git('ls-files','--others','--exclude-standard','--','apps','packages','.github')=='','APP_UPDATE_APPLICATION_WORKTREE_DIRTY')

def validate_terminal(state,s,role,baseline_code):
    need(state.get('scope')==s and state.get('code_sha256')==baseline_code and state.get('role')==role and state.get('status')==('technical-activation-passed' if role=='web' else 'opened') and bool(state.get('finished')),'APP_UPDATE_BASELINE_NOT_ACCEPTED')

def event_id(state,name):
    ids=[e['details']['id'] for e in state['events'] if e['event']=='docker-health-passed' and e['details'].get('service')==name and e['details'].get('mode')=='candidate']
    need(len(ids)==1 and len(ids[0])==64 and all(c in '0123456789abcdef' for c in ids[0]),'APP_UPDATE_BASELINE_CONTAINER_EVIDENCE:'+name)
    return ids[0]

# Verify the historical package in full before importing it as root. Execute
# only this separately pinned prepare adapter; no historical receipt changes.
BOOTSTRAP=r'''import base64,hashlib,io,json,os,pathlib,re,stat,sys,zipfile
role,scope_json,digest,encoded,pin,release_json=sys.argv[1:]
assert os.geteuid()==0 and role in ('web','infra') and re.fullmatch('[a-f0-9]{64}',digest)
os.umask(0o077)
s=json.loads(scope_json)
assert set(s)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and s['schema']==1 and all(re.fullmatch('[a-f0-9]{64}',s[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan'))
p=pathlib.Path('/var/lib/zoebuild-deploy');d=p/'runs'/s['run_id'];code=d/('cutover-code-'+digest)
for q in (p,p/'runs',d,code):
 st=q.lstat();assert stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077
q=code/'package.zip';st=q.lstat();assert stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077
raw=q.read_bytes();assert hashlib.sha256(raw).hexdigest()==digest
with zipfile.ZipFile(io.BytesIO(raw)) as z:
 names=z.namelist();assert len(names)==len(set(names)) and 'cutover_coordinator.py' in names and all(re.fullmatch('[a-z_]+[.]py',n) for n in names)
 for n in names:
  q=code/n;st=q.lstat();assert stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077 and q.read_bytes()==z.read(n)
 assert set(q.name for q in code.iterdir())==set(names)|{'package.zip'}
source=base64.b64decode(encoded,validate=True);assert hashlib.sha256(source).hexdigest()==pin
sys.path.insert(0,str(code));g={'__name__':'application_update_prepare','__file__':str(code/'application_update.py'),'PREPARE_TOOL_SHA256':pin};exec(compile(source,'application_update.py','exec'),g);cfg=json.loads(release_json);assert cfg['baseline_code']==digest;g['host'](role,s,cfg)
'''

def schema_hash(c,ref):
    js="""const f=require('fs'),p=require('path'),h=require('crypto').createHash('sha256');
const base='/app/packages/db/prisma';
function add(q){const s=f.lstatSync(q);if(s.isDirectory()){for(const n of f.readdirSync(q).sort())add(p.join(q,n));}else if(s.isFile()){const b=f.readFileSync(q);h.update(JSON.stringify([p.relative(base,q),b.length]));h.update(b);}else{throw Error('UNEXPECTED_PRISMA_ENTRY');}}
add(p.join(base,'schema.prisma'));add(p.join(base,'migrations'));console.log(h.digest('hex'));"""
    args=c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--entrypoint','node',ref,'-e',js]
    return subprocess.check_output(args,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60).strip()

def host(role,s,cfg):
    need(cfg==validate_release(cfg['baseline_revision'],cfg['release'],cfg['candidate_image'],cfg['baseline_code']),'APP_UPDATE_RELEASE_FORMAT')
    baseline_code=cfg['baseline_code'];revision=cfg['release'];reference=cfg['candidate_image'];parent=cfg['baseline_revision']
    import cutover_coordinator as co
    c,a,engine=co.c,co.a,co.engine
    d,m,plan,code,_=co.installed(s,baseline_code,role)
    need(m['SHA']==parent,'APP_UPDATE_BASELINE_REVISION')
    fd=engine.lock(co.BASE/'deployment.lock')
    try:
        co.require_approval(d,s,baseline_code)
        state=co.load_state(d,role,s,baseline_code);validate_terminal(state,s,role,baseline_code)
        for phase in (('deploy',) if role=='web' else ('fence','activate','open')):
            need(not co.unit_active(co.unit(s,role,phase,baseline_code)),'APP_UPDATE_BASELINE_ACTIVE')
        engine.health(role);co.ops.verify_files(c,plan)
        if role=='infra':
            co.infra_candidate(m,plan,True)
            need(co.candidate_row(plan,co.RUNNER)['Id']==event_id(state,co.RUNNER),'APP_UPDATE_RUNNER_DRIFT')
            print('APPLICATION_UPDATE_INFRA_BASELINE=PASS',flush=True);return
        co.shared_health();co.db_identity(m)
        remote=co.rpc(s,baseline_code,'cutover-status');need(remote['status']=='opened' and remote['systemd_active'] is False,'APP_UPDATE_INFRA_NOT_OPEN')
        before=c.snapshot(c.D);new=copy.deepcopy(m);new['SHA']=revision;new['IMAGES']['app']=reference
        # Construct the new baseline from accepted journal IDs, not mutable tags
        # or the pre-migration container IDs in the original release manifest.
        for name in (co.WEB,co.WORKER,co.AUTH,co.SIGNER):
            svc=co.service(plan,name);row=co.candidate_row(plan,name)
            need(row['Id']==event_id(state,name) and row['State']['Running'],'APP_UPDATE_CONTAINER_DRIFT:'+name)
            p=co.attempt_prefix(d,baseline_code).with_suffix('.overlays')/(name+'-candidate.json')
            co.safe(p);need(p.read_bytes()==a.canonical(svc['overlays']['candidate'])+b'\n','APP_UPDATE_BASELINE_OVERLAY_DRIFT')
            paths=svc['compose_files']+[str(p)];labels=row['Config']['Labels'];need(labels.get('com.docker.compose.project.config_files')==','.join(paths),'APP_UPDATE_BASELINE_LAYERS')
            new['SERVICES'][name].update(id=row['Id'],image_id=row['Image'],compose_config_files=','.join(paths))
            new['CONFIGS']['web'][str(p)]=c.file_digest(p)
        receiver=co.old_row(m,co.RECEIVER);need(receiver['State']['Running'],'APP_UPDATE_RECEIVER_NOT_RUNNING')
        c.configure(new)
        configs={name:c.checked_config(name) for name in (co.WEB,co.WORKER,co.AUTH,co.SIGNER,co.RECEIVER)}
        c.stage(c.D,'app')
        expected,_=co.rehearsal.candidate_migrations(c,new,plan)
        ledger=a.ledger_compare(expected,json.loads(co.admin(co.rehearsal.LEDGER)),[]);need(ledger=={'applied':len(expected),'pending':[]},'APP_UPDATE_LEDGER')
        old_schema=schema_hash(c,m['IMAGES']['app']);new_schema=schema_hash(c,reference)
        need(len(old_schema)==64 and all(x in '0123456789abcdef' for x in old_schema) and old_schema==new_schema,'APP_UPDATE_SCHEMA_CHANGED')
        print('APPLICATION_UPDATE_SCHEMA_AND_MIGRATIONS=PASS COUNT='+str(len(expected)),flush=True)
        with tempfile.TemporaryDirectory(prefix='zb-app-plan-',dir=d) as temp:
            services=[a.service_plan(c,new,n,P(temp)) for n in (co.AUTH,co.WORKER,co.WEB)]
        need(all(x['rollback_image']==m['IMAGES']['app'] for x in services),'APP_UPDATE_ROLLBACK_BASELINE')
        rows=engine.catalog.inventory(m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'])
        commercial=engine.catalog.release_check_environment(configs[co.WEB],configs[co.WORKER],rows,m['LIVE_CATALOG_REVISION'])
        c.worker_check(*configs[co.WORKER],commercial_env=commercial);del commercial
        need(c.snapshot(c.D)==before,'APP_UPDATE_EXISTING_CONTAINER_INVENTORY_CHANGED')
        counts=co.workloads();print('APPLICATION_UPDATE_WORKLOAD_SAMPLE='+json.dumps(counts,sort_keys=True),flush=True)
        # A paused checkpoint is deliberately not treated as an active run.
        doc={'schema':1,'scope':s,'baseline_code':baseline_code,'prepare_tool_sha256':PREPARE_TOOL_SHA256,'baseline_journal_sha256':c.file_digest(co.journal_path(d,'web',baseline_code)),'baseline_revision':parent,'release':revision,'candidate_image':reference,'rollback_image':m['IMAGES']['app'],'services':services,'config_sha256':new['CONFIGS']['web'],'ledger':ledger,'prisma_schema_sha256':new_schema,'worker_release_check':'passed','activation_authorized':False,'workloads_sample':counts}
        digest=sha(a.canonical(doc));p=d/('application-update-plan-'+digest+'.json')
        if p.exists():co.safe(p);need(co.read(p)==doc,'APP_UPDATE_PLAN_DRIFT')
        else:engine.atomic(p,doc)
        print('APPLICATION_UPDATE_PLAN_SHA256='+digest,flush=True)
        print('APPLICATION_UPDATE_PREPARED=PASS',flush=True)
        print('NO_PRODUCTION_SERVICE_OR_DATABASE_CHANGE=YES',flush=True)
    finally:os.close(fd)

def release_context(engine,m,receipt,web,infra,revision,reference):
    import coordinator_peer as peer
    s=peer.scope(receipt['run_id'],receipt['manifest_sha256'],web,infra)
    r=engine.receipt_path(m).with_suffix('.cutover.json');need(r.is_file() and not r.is_symlink(),'APP_UPDATE_BASELINE_RECEIPT')
    prior=engine.read(r);need(prior['scope']==s,'APP_UPDATE_BASELINE_RECEIPT_SCOPE')
    cfg=validate_release(m['SHA'],revision,reference,prior['code_sha256'])
    return s,cfg

def prepare_remote(engine,m,s,cfg,role):
    source=P(__file__).read_bytes()
    args=(role,json.dumps(s,sort_keys=True,separators=(',',':')),cfg['baseline_code'],base64.b64encode(source).decode(),sha(source),json.dumps(cfg,sort_keys=True,separators=(',',':')))
    engine.ssh(m,role,'sudo /usr/bin/python3 -I -B -c '+shlex.quote(BOOTSTRAP)+' '+' '.join(shlex.quote(x) for x in args))

def local(engine,m,receipt,web,infra,revision,reference):
    s,cfg=release_context(engine,m,receipt,web,infra,revision,reference)
    source_checkout(cfg)
    for role in ('infra','web'):prepare_remote(engine,m,s,cfg,role)

# Routine staging uses the same engine, checks and overlay planner. It is
# deliberately separate from activation authorization, not a second deployer.
STAGE_MODULES=('application_update.py','deploy.py','checks.py','catalog.py','activation.py','runner_admission.py','platform_contract.py','platform_peer_schema_contract.py')
PREPARE_MODULES=STAGE_MODULES+('cutover_coordinator.py','coordinator_peer.py','cutover_operations.py','hosting_upgrade.py','hosting_static_rollout.py','migration_authority.py','rehearsal.py','pre_migration_recovery.py','application_update_activation.py','renewal_enrollment.py','renewal_control_transition.py','renewal_owner_transition.py','renewal_web_proof.py','renewal_coordinator.py','renewal_gateway_transition.py','release_retained_policy.py')
STAGE_BOOTSTRAP=r'''import base64,hashlib,io,json,os,pathlib,pwd,re,stat,sys,tempfile,zipfile
role,encoded,pin,manifest_json,release_json,operation,stage_json=sys.argv[1:]
assert os.geteuid()==0 and role in ('web','infra');os.umask(0o077)
if operation in ('stage','prepare','bind','retire-ingress','stage-hosted-runtime'):
 assert re.fullmatch(r'/tmp/zb-update\.[A-Za-z0-9]{8}/package[.]zip',encoded)
 q=pathlib.Path(encoded);u=pwd.getpwnam('deploy').pw_uid;d=q.parent.lstat()
 assert stat.S_ISDIR(d.st_mode) and d.st_uid==u and not d.st_mode&0o077
 fd=os.open(q,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
 with os.fdopen(fd,'rb') as f:
  st=os.fstat(f.fileno());assert stat.S_ISREG(st.st_mode) and st.st_uid==u and 0<st.st_size<=2097152
  raw=f.read(2097153)
 assert len(raw)<=2097152
else:raise AssertionError('UPDATE_OPERATION_SCOPE')
assert hashlib.sha256(raw).hexdigest()==pin
names={'application_update.py','deploy.py','checks.py','catalog.py','activation.py','runner_admission.py','platform_contract.py','platform_peer_schema_contract.py'}
assert operation in ('stage','prepare','bind','retire-ingress','stage-hosted-runtime')
cfg=json.loads(release_json);renewal=cfg.get('runtime_policy',{}).get('hosted_renewal')
if (operation in ('prepare','bind') or operation=='stage-hosted-runtime' and (cfg.get('runtime_policy') or {}).get('redirect_transition')) and (cfg.get('hosting_plan') or renewal):names.add('hosting.tar.gz')
if (operation in ('prepare','bind') or operation=='stage-hosted-runtime' and (cfg.get('runtime_policy') or {}).get('redirect_transition')) and renewal:names.add('renewal-compose.yml')
if operation in ('prepare','bind','stage-hosted-runtime') and (cfg.get('runtime_policy') or {}).get('redirect_transition'):names.add('redirect-hosting.tar.gz')
if operation in ('prepare','bind','stage-hosted-runtime') and (cfg.get('runtime_policy') or {}).get('v154_controller_transition'):names.add('v154-hosting.tar.gz')
if operation in ('prepare','bind','retire-ingress','stage-hosted-runtime'):names.update(('cutover_coordinator.py','coordinator_peer.py','cutover_operations.py','hosting_upgrade.py','hosting_static_rollout.py','migration_authority.py','rehearsal.py','pre_migration_recovery.py','application_update_activation.py','renewal_enrollment.py','renewal_control_transition.py','renewal_owner_transition.py','renewal_web_proof.py','renewal_coordinator.py','renewal_gateway_transition.py','release_retained_policy.py'))
with tempfile.TemporaryDirectory(prefix='zb-update-stage-') as temp:
 d=pathlib.Path(temp)
 with zipfile.ZipFile(io.BytesIO(raw)) as z:
  if operation=='bind' and 'hosted-stage-binding.json' in z.namelist():names.add('hosted-stage-binding.json')
  if operation=='bind' and 'schema-preparation-binding.json' in z.namelist():names.add('schema-preparation-binding.json')
  assert len(z.namelist())==len(names) and set(z.namelist())==names
  for n in names:(d/n).write_bytes(z.read(n))
 sys.path.insert(0,temp)
 import application_update as app
 if operation=='stage':app.stage_host(role,json.loads(manifest_json),json.loads(release_json),pin)
 elif operation=='prepare':app.prepare_host(role,json.loads(manifest_json),json.loads(release_json),pin,json.loads(stage_json))
 elif operation=='stage-hosted-runtime':
  import hosting_upgrade as hosting
  hosting.stage_static_runtime_host(role,json.loads(manifest_json),cfg,pin,json.loads(stage_json))
 elif operation=='retire-ingress':app.retire_ingress_host(role,json.loads(manifest_json),json.loads(release_json),pin,json.loads(stage_json))
 else:
  import application_update_activation as act
  act.routine_bind_host(role,json.loads(manifest_json),json.loads(release_json),pin,json.loads(stage_json),raw)
'''

def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()


def migration_plan(value,revision):
    keys={'schema','baseline_revision','release','baseline_inventory_sha256','candidate_inventory_sha256','pending','added_columns','created_tables','reference_tables'}
    need(isinstance(value,dict) and type(value.get('schema')) is int and value['schema'] in (1,2,3) and set(value)==(keys if value['schema']==1 else keys|{'widened_columns','created_triggers','policy_transitions','preserve_tables'}|({'defaulted_boolean_columns','altered_tables'} if value['schema']==3 else set())) and value['release']==revision and isinstance(value['baseline_revision'],str) and REV.fullmatch(value['baseline_revision']) and value['baseline_revision']!=revision,'UPDATE_MIGRATION_PLAN_SCOPE')
    need(all(isinstance(value[k],str) and HEX.fullmatch(value[k]) for k in ('baseline_inventory_sha256','candidate_inventory_sha256')) and value['baseline_inventory_sha256']!=value['candidate_inventory_sha256'],'UPDATE_MIGRATION_INVENTORY_PINS')
    pending=value['pending'];need(isinstance(pending,list) and 0<len(pending)<=32 and all(isinstance(x,dict) and set(x)=={'name','sha256'} and isinstance(x['name'],str) and re.fullmatch(r'[0-9]{14}_[A-Za-z0-9_]+',x['name']) and isinstance(x['sha256'],str) and HEX.fullmatch(x['sha256']) for x in pending),'UPDATE_MIGRATION_PENDING_FORMAT')
    names=[x['name'] for x in pending];need(names==sorted(set(names)),'UPDATE_MIGRATION_PENDING_ORDER')
    def identifiers(xs):return isinstance(xs,list) and len(xs)<=64 and all(isinstance(x,str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',x) for x in xs) and xs==sorted(set(xs))
    cols=value['added_columns'];need(isinstance(cols,dict) and identifiers(sorted(cols)) and all(identifiers(xs) and xs for xs in cols.values()),'UPDATE_MIGRATION_COLUMN_SCOPE')
    need(identifiers(value['created_tables']) and identifiers(value['reference_tables']) and not set(value['created_tables'])&(set(cols)|set(value['reference_tables'])) and bool(cols or value['created_tables'] or value.get('defaulted_boolean_columns') or value.get('altered_tables')),'UPDATE_MIGRATION_TABLE_SCOPE')
    if value['schema']==3:
        defaults=value['defaulted_boolean_columns']
        need(isinstance(defaults,dict) and identifiers(sorted(defaults)) and all(isinstance(v,dict) and v and identifiers(sorted(v)) and all(type(x) is bool for x in v.values()) for v in defaults.values()),'UPDATE_MIGRATION_BOOLEAN_DEFAULT_SCOPE')
        need(identifiers(value['altered_tables']) and not set(value['altered_tables'])&set(value['created_tables']),'UPDATE_MIGRATION_ALTERED_TABLE_SCOPE')
        need(not set(defaults)&set(value['created_tables']) and all(not set(v)&set(cols.get(t,[])) for t,v in defaults.items()),'UPDATE_MIGRATION_BOOLEAN_DEFAULT_OVERLAP')
    if value['schema'] in (2,3):
        widened=value['widened_columns'];triggers=value['created_triggers'];transitions=value['policy_transitions'];preserve=value['preserve_tables']
        need(identifiers(preserve) and not set(preserve)&set(value['created_tables']),'UPDATE_MIGRATION_PRESERVE_SCOPE')
        need(isinstance(widened,dict) and identifiers(sorted(widened)) and all(isinstance(v,list) and identifiers(v) and v for v in widened.values()),'UPDATE_MIGRATION_WIDENED_SCOPE')
        need(not set(widened)&set(value['created_tables']) and all(not set(v)&(set(cols.get(t,[]))|set(value.get('defaulted_boolean_columns',{}).get(t,{}))) for t,v in widened.items()),'UPDATE_MIGRATION_WIDENED_OVERLAP')
        need(isinstance(triggers,dict) and identifiers(sorted(triggers)) and all(isinstance(v,dict) and identifiers(sorted(v)) and v and all(isinstance(fn,str) and identifiers([fn]) for fn in v.values()) for v in triggers.values()),'UPDATE_MIGRATION_TRIGGER_SCOPE')
        need(isinstance(transitions,list) and len(transitions)<=16,'UPDATE_MIGRATION_POLICY_SCOPE')
        if transitions:need(not {'PlatformCapabilityPolicyRevision','PlatformCapabilityPolicyHead'}&(set(preserve)|set(cols)|set(value.get('defaulted_boolean_columns',{}))|set(value.get('altered_tables',[]))|set(value['reference_tables'])|set(widened)|set(triggers)|set(value['created_tables'])),'UPDATE_MIGRATION_POLICY_PRESERVATION_OVERLAP')
        seen=set();products=set()
        for row in transitions:
            need(isinstance(row,dict) and set(row) in ({'product','id','published_by','patch'},{'product','id','published_by','configuration'}),'UPDATE_MIGRATION_POLICY_FIELDS')
            need(all(isinstance(row[k],str) and re.fullmatch(r'[A-Za-z0-9_:-]{1,'+str(n)+r'}',row[k]) for k,n in [('product',32),('id',64),('published_by',160)]),'UPDATE_MIGRATION_POLICY_IDENTITY')
            need(row['id'] not in seen,'UPDATE_MIGRATION_POLICY_DUPLICATE');seen.add(row['id'])
            if 'configuration' in row:
                need(row['product'] not in products and isinstance(row['configuration'],dict) and 0<len(canonical(row['configuration']))<=8192,'UPDATE_MIGRATION_POLICY_INITIAL')
            else:
                patch=row['patch'];need(isinstance(patch,list) and 0<len(patch)<=32 and all(isinstance(v,dict) and set(v)=={'path','value'} and isinstance(v['path'],list) and 0<len(v['path'])<=8 and all(isinstance(k,str) and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',k) for k in v['path']) and type(v['value']) is bool for v in patch),'UPDATE_MIGRATION_POLICY_PATCH')
            products.add(row['product'])
    if ACCOUNT_STORAGE_MIGRATION in names:
        need(account_storage_plan_matches(value),'ACCOUNT_STORAGE_MIGRATION_PLAN_SCOPE')
    if HOSTED_BUNDLE_IDENTITY_MIGRATION in names:
        need(hosted_bundle_identity_plan_matches(value),'HOSTED_BUNDLE_IDENTITY_MIGRATION_PLAN_SCOPE')
    if MANAGED_BINARY_SIZE_MIGRATION in names:
        need(managed_binary_size_plan_matches(value),'MANAGED_BINARY_SIZE_MIGRATION_PLAN_SCOPE')
    return value


def migration_added_column_names(plan):
    # Both nullable and reviewed NOT NULL boolean defaults are new fields,
    # excluded from the existing-row fingerprint and checked independently.
    result={t:list(cols) for t,cols in plan['added_columns'].items()}
    for table,cols in plan.get('defaulted_boolean_columns',{}).items():
        result[table]=sorted(set(result.get(table,[]))|set(cols))
    return result


def validate_migration_inventories(plan,old,new):
    pending={x['name']:x['sha256'] for x in plan['pending']}
    need(bool(old) and sha(canonical(old))==plan['baseline_inventory_sha256'] and sha(canonical(new))==plan['candidate_inventory_sha256'],'UPDATE_MIGRATION_INVENTORY_PIN_MISMATCH')
    need(not (set(old)&set(pending)) and max(old)<min(pending) and new==dict(old,**pending),'UPDATE_MIGRATION_NOT_APPEND_ONLY')
    return plan['pending']


DOMAIN_REDIRECT_MIGRATION='20261220130000_zoebuild_domain_redirects'
DOMAIN_REDIRECT_MIGRATION_SHA='a80e09f93e339d3d876b874f3070e9300f97c652886cb6816faa42d14195c7d5'

# Routine additive migration: only creates brand-new tables; it never alters an
# existing table, adds a column, or requires reader-compatibility review. The
# created-table names are reviewed and pinned here, exactly like the domain
# redirect's added column. No SQL parsing or unreviewed inference is performed.
SUPPORT_SESSIONS_MIGRATION='20261221133000_zoebuild_admin_support_sessions'
SUPPORT_SESSIONS_MIGRATION_SHA='28fe24855bef534231eb3424addb6daa29bf4f3a4245ff456fb11b2d9acf1957'
SUPPORT_SESSIONS_CREATED_TABLES=['ZoeBuildSupportAudit','ZoeBuildSupportSession']

# Exact reviewed CHECK widening. The schema-3 altered_tables inventory
# preserves every existing row and verifies the old/new constraint separately.
MANAGED_BINARY_SIZE_MIGRATION='20261222120000_align_managed_binary_size_policy'
MANAGED_BINARY_SIZE_MIGRATION_SHA='93e972f5579e52f86a713244f442cd6da2531c387f06e406cf86fafb823c11e5'


def domain_redirect_column_sql():
    return """SELECT count(*) FROM pg_catalog.pg_attribute
WHERE attrelid=to_regclass('public."BuildProject"') AND attname='domainRedirects'
AND attnum>0 AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef AND atttypid='jsonb'::regtype"""


ACCOUNT_STORAGE_MIGRATION='20261226140000_zoebuild_account_storage_measurements'
ACCOUNT_STORAGE_SHA='dd32ee654f2cd92807366c4bd1f6e4d8d7441b17d1fea3221bef9119697fbe1e'


def account_storage_fields():
    return {'schema':1,'pending':[{'name':ACCOUNT_STORAGE_MIGRATION,'sha256':ACCOUNT_STORAGE_SHA}],
            'added_columns':{'PlatformResourceAccount':['applicationDatabaseBytes','applicationObservedAt',
                'previewBytes','previewObservedAt','previewPendingBytes']},
            'created_tables':[],'reference_tables':['PlatformResourceReservation']}


def account_storage_plan_matches(plan):
    return all(plan.get(k)==v for k,v in account_storage_fields().items())


def requires_redirect_transition(plan):
    # Preserve the restrictive default for all other column changes.
    return bool(plan.get('added_columns')) and not account_storage_plan_matches(plan)


def account_storage_migration_plan(before,candidate,old,new):
    need(isinstance(old,dict) and isinstance(new,dict) and old and max(old)<ACCOUNT_STORAGE_MIGRATION and
         new=={**old,ACCOUNT_STORAGE_MIGRATION:ACCOUNT_STORAGE_SHA},'ACCOUNT_STORAGE_MIGRATION_INVENTORY_SCOPE')
    plan=migration_plan({**account_storage_fields(),'baseline_revision':before,'release':candidate,
         'baseline_inventory_sha256':sha(canonical(old)),'candidate_inventory_sha256':sha(canonical(new))},candidate)
    validate_migration_inventories(plan,old,new)
    return plan


def domain_redirect_migration_plan(baseline_revision,revision,old,new):
    """Review exactly the nullable JSONB column; no data backfill or live SQL."""
    need(isinstance(old,dict) and isinstance(new,dict) and
         DOMAIN_REDIRECT_MIGRATION not in old and
         new=={**old,DOMAIN_REDIRECT_MIGRATION:DOMAIN_REDIRECT_MIGRATION_SHA},
         'DOMAIN_REDIRECT_MIGRATION_INVENTORY_SCOPE')
    plan=migration_plan({
        'schema':1,'baseline_revision':baseline_revision,'release':revision,
        'baseline_inventory_sha256':sha(canonical(old)),
        'candidate_inventory_sha256':sha(canonical(new)),
        'pending':[{'name':DOMAIN_REDIRECT_MIGRATION,'sha256':DOMAIN_REDIRECT_MIGRATION_SHA}],
        'added_columns':{'BuildProject':['domainRedirects']},'created_tables':[],
        'reference_tables':sorted(['BuildCustomDomain','BuildDeployment','BuildHostedActivation',
            'BuildHostedHostname','BuildHostedPublicationOperation',
            'PlatformCapabilityPolicyHead','PlatformCapabilityPolicyRevision']),
    },revision)
    validate_migration_inventories(plan,old,new)
    return plan


def git_domain_redirect_migration_plan(root,before,candidate):
    subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
    return domain_redirect_migration_plan(before,candidate,git_migration_inventory(root,before),
                                          git_migration_inventory(root,candidate))


def support_sessions_migration_plan(baseline_revision,revision,old,new):
    """Review exactly the additive support-session tables; no existing-table change."""
    need(isinstance(old,dict) and isinstance(new,dict) and
         SUPPORT_SESSIONS_MIGRATION not in old and
         new=={**old,SUPPORT_SESSIONS_MIGRATION:SUPPORT_SESSIONS_MIGRATION_SHA},
         'SUPPORT_SESSIONS_MIGRATION_INVENTORY_SCOPE')
    plan=migration_plan({
        'schema':1,'baseline_revision':baseline_revision,'release':revision,
        'baseline_inventory_sha256':sha(canonical(old)),
        'candidate_inventory_sha256':sha(canonical(new)),
        'pending':[{'name':SUPPORT_SESSIONS_MIGRATION,'sha256':SUPPORT_SESSIONS_MIGRATION_SHA}],
        'added_columns':{},'created_tables':SUPPORT_SESSIONS_CREATED_TABLES,
        'reference_tables':[],
    },revision)
    validate_migration_inventories(plan,old,new)
    return plan


def git_support_sessions_migration_plan(root,before,candidate):
    subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
    return support_sessions_migration_plan(before,candidate,git_migration_inventory(root,before),
                                           git_migration_inventory(root,candidate))


MANAGED_BINARY_TABLE='BuildManagedBinaryUploadIntent'
MANAGED_BINARY_CONSTRAINT='BuildManagedBinaryUploadIntent_byteLength_check'
MANAGED_BINARY_OLD_BYTES=20971520
MANAGED_BINARY_NEW_BYTES=67108864


def managed_binary_size_plan_fields():
    return {'schema':3,'pending':[{'name':MANAGED_BINARY_SIZE_MIGRATION,'sha256':MANAGED_BINARY_SIZE_MIGRATION_SHA}],
            'added_columns':{},'created_tables':[],'reference_tables':[],
            'widened_columns':{},'created_triggers':{},'policy_transitions':[],
            'preserve_tables':[],'defaulted_boolean_columns':{},'altered_tables':[MANAGED_BINARY_TABLE]}


def managed_binary_size_plan_matches(plan):
    return all(plan.get(k)==v for k,v in managed_binary_size_plan_fields().items())


def managed_binary_constraint_sql(*,applied):
    # Exact PostgreSQL 17 catalog rendering, verified against the live baseline.
    # A NOT VALID, disabled inheritance or differently scoped constraint cannot pass.
    size=MANAGED_BINARY_NEW_BYTES if applied else MANAGED_BINARY_OLD_BYTES
    return (f"SELECT count(*) FROM pg_catalog.pg_constraint WHERE conrelid=to_regclass('public.\"{MANAGED_BINARY_TABLE}\"') "
            f"AND conname='{MANAGED_BINARY_CONSTRAINT}' AND contype='c' AND convalidated AND conislocal "
            f"AND NOT connoinherit AND coninhcount=0 AND pg_get_constraintdef(oid)='CHECK (((\"byteLength\" > 0) AND (\"byteLength\" <= {size})))'")


def managed_binary_size_migration_plan(baseline_revision,revision,old,new):
    need(isinstance(old,dict) and isinstance(new,dict) and MANAGED_BINARY_SIZE_MIGRATION not in old and
         new=={**old,MANAGED_BINARY_SIZE_MIGRATION:MANAGED_BINARY_SIZE_MIGRATION_SHA},'MANAGED_BINARY_SIZE_MIGRATION_INVENTORY_SCOPE')
    plan=migration_plan({**managed_binary_size_plan_fields(),'baseline_revision':baseline_revision,'release':revision,
        'baseline_inventory_sha256':sha(canonical(old)),'candidate_inventory_sha256':sha(canonical(new))},revision)
    validate_migration_inventories(plan,old,new)
    return plan


def git_managed_binary_size_migration_plan(root,before,candidate):
    subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
    return managed_binary_size_migration_plan(before,candidate,git_migration_inventory(root,before),git_migration_inventory(root,candidate))


# Index replacement is reviewed separately from additive schema-only updates.
# A source review does not authorize migration dispatch or a host transition.
HOSTED_BUNDLE_IDENTITY_MIGRATION='20261223233000_zoebuild_hosted_bundle_identity'
HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA='194d2a3cba5a0a8cdcb955228d19b0f639bdd6be10730c59bb96304a7ac3e350'
HOSTED_BUNDLE_IDENTITY_OLD_INDEX='BuildArtifact_buildProjectId_sourceVersion_artifactHash_key'
HOSTED_BUNDLE_IDENTITY_NEW_INDEX='BuildArtifact_bundle_identity_key'


def hosted_bundle_identity_plan_fields():
    return {'schema':3,'pending':[{'name':HOSTED_BUNDLE_IDENTITY_MIGRATION,'sha256':HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA}],
            'added_columns':{},'created_tables':[],
            'reference_tables':['BuildDeployment','BuildHostedActivation','BuildHostedPublicationOperation'],
            'widened_columns':{},'created_triggers':{},'policy_transitions':[],
            'preserve_tables':[],'defaulted_boolean_columns':{},'altered_tables':['BuildArtifact']}


def hosted_bundle_identity_plan_matches(plan):
    return all(plan.get(k)==v for k,v in hosted_bundle_identity_plan_fields().items())


def hosted_bundle_identity_migration_plan(baseline_revision,revision,old,new):
    need(isinstance(old,dict) and isinstance(new,dict) and HOSTED_BUNDLE_IDENTITY_MIGRATION not in old and
         new=={**old,HOSTED_BUNDLE_IDENTITY_MIGRATION:HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA},
         'HOSTED_BUNDLE_IDENTITY_MIGRATION_INVENTORY_SCOPE')
    plan=migration_plan({**hosted_bundle_identity_plan_fields(),'baseline_revision':baseline_revision,'release':revision,
        'baseline_inventory_sha256':sha(canonical(old)),'candidate_inventory_sha256':sha(canonical(new))},revision)
    validate_migration_inventories(plan,old,new)
    return plan


def git_hosted_bundle_identity_migration_plan(root,before,candidate):
    subprocess.run(['git','merge-base','--is-ancestor',before,candidate],cwd=root,check=True)
    return hosted_bundle_identity_migration_plan(before,candidate,git_migration_inventory(root,before),git_migration_inventory(root,candidate))


def hosted_bundle_identity_index_sql(*,applied):
    # Require the exact valid, ready, nonpartial, ordinary unique btree index.
    name=HOSTED_BUNDLE_IDENTITY_NEW_INDEX if applied else HOSTED_BUNDLE_IDENTITY_OLD_INDEX
    columns='"buildProjectId", "sourceVersion", "artifactHash"'+(', "outputPath"' if applied else '')
    definition='CREATE UNIQUE INDEX "'+name+'" ON public."BuildArtifact" USING btree ('+columns+')'
    return ("SELECT count(*) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indexrelid "
            "WHERE i.indrelid=to_regclass('public.\"BuildArtifact\"') AND c.relname='"+name+"' "
            "AND i.indisunique AND i.indisvalid AND i.indisready AND i.indislive "
            "AND i.indpred IS NULL AND i.indexprs IS NULL AND pg_get_indexdef(i.indexrelid)='"+definition+"'")


def hosted_bundle_identity_absent_sql(*,applied):
    name=HOSTED_BUNDLE_IDENTITY_OLD_INDEX if applied else HOSTED_BUNDLE_IDENTITY_NEW_INDEX
    return "SELECT count(*) FROM pg_catalog.pg_class WHERE oid=to_regclass('public.\""+name+"\"')"


def reviewed_routine_schema_plan(value,revision):
    plan=migration_plan(value,revision)
    if hosted_bundle_identity_plan_matches(plan):
        need(False,'HOSTED_BUNDLE_IDENTITY_COORDINATED_TRANSITION_REQUIRED')
    if managed_binary_size_plan_matches(plan) or account_storage_plan_matches(plan):return plan
    known={DOMAIN_REDIRECT_MIGRATION:DOMAIN_REDIRECT_MIGRATION_SHA,
           SUPPORT_SESSIONS_MIGRATION:SUPPORT_SESSIONS_MIGRATION_SHA}
    need(plan['schema']==1 and len(plan['pending'])==1 and plan['pending'][0]['name'] in known and
         plan['pending'][0]['sha256']==known[plan['pending'][0]['name']],'UPDATE_REVIEWED_ROUTINE_SCHEMA_PLAN_SCOPE')
    if plan['added_columns']:
        need(plan['added_columns']=={'BuildProject':['domainRedirects']} and not plan['created_tables'],'UPDATE_REVIEWED_ROUTINE_SCHEMA_PLAN_SCOPE')
    else:
        need(not plan['added_columns'] and bool(plan['created_tables']),'UPDATE_REVIEWED_ROUTINE_SCHEMA_PLAN_SCOPE')
    return plan


def git_migration_inventory(root,revision):
    prefix='packages/db/prisma/migrations/'
    paths=subprocess.check_output(['git','ls-tree','-r','--name-only','-z',revision,'--',prefix],cwd=root).decode().split('\0')
    result={}
    for p in paths:
        if not p:continue
        if p==prefix+'migration_lock.toml':continue
        match=re.fullmatch(re.escape(prefix)+r'([A-Za-z0-9_-]+)/migration[.]sql',p);need(match is not None,'UPDATE_SOURCE_MIGRATION_ENTRY')
        result[match[1]]=sha(subprocess.check_output(['git','show',revision+':'+p],cwd=root))
    return result


def combined_peer_schema(cfg):
    # Old, already-bound packages did not ship the combined contract. They
    # retain their historical behavior and cannot opt into this new path.
    if not (HERE/'platform_peer_schema_contract.py').is_file():return False
    import platform_peer_schema_contract as contract
    return contract.peer_schema_scope(cfg)


def schema_contract(c,a,cfg,ref,plans):
    candidate=schema_hash(c,ref);need(HEX.fullmatch(candidate),'UPDATE_PRISMA_FINGERPRINT')
    refs={x['rollback_image'] for x in plans if x.get('name')!='zoebuild-web-zoebuild-ingress-signer-1'};need(bool(refs),'UPDATE_PRISMA_BASELINE_IMAGES')
    old_hashes={schema_hash(c,r) for r in refs}
    plan=cfg.get('migration_plan') or cfg.get('post_schema_plan')
    if combined_peer_schema(cfg):
        import platform_peer_schema_contract as contract
        need(ref==contract.APP_IMAGE and len(refs)==1 and len(old_hashes)==1
             and candidate not in old_hashes and all(HEX.fullmatch(x) for x in old_hashes),
             'PLATFORM_PEER_SCHEMA_BASELINE')
        oldref=next(iter(refs));image=c.inspect(c.D,'image',oldref)
        need(oldref in image.get('RepoDigests',[]) and image['Os']=='linux'
             and image['Architecture']=='amd64' and APP_REF.fullmatch(oldref)
             and REV.fullmatch((image.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision','')),
             'PLATFORM_PEER_BASELINE_IMAGE')
        old,pending=contract.partition(a.migration_inventory(c,ref))
        need(a.migration_inventory(c,oldref)==old,'PLATFORM_PEER_BASELINE_INVENTORY')
        return {'prisma_schema_and_migrations_sha256':candidate,
                'baseline_prisma_schema_and_migrations_sha256':next(iter(old_hashes)),
                'platform_pending_inventory_sha256':contract.PENDING_SHA}
    if not plan:
        need(old_hashes=={candidate},'UPDATE_PRISMA_SCHEMA_OR_MIGRATIONS_CHANGED');return {'prisma_schema_and_migrations_sha256':candidate}
    need(len(refs)==1 and len(old_hashes)==1 and candidate not in old_hashes and all(HEX.fullmatch(x) for x in old_hashes),'UPDATE_MIGRATION_BASELINE_SCHEMA')
    oldref=next(iter(refs));image=c.inspect(c.D,'image',oldref)
    need(oldref in image.get('RepoDigests',[]) and image.get('Os')=='linux' and image.get('Architecture')=='amd64' and (image.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==plan['baseline_revision'],'UPDATE_MIGRATION_BASELINE_IMAGE_REVISION')
    validate_migration_inventories(plan,a.migration_inventory(c,oldref),a.migration_inventory(c,ref))
    return {'prisma_schema_and_migrations_sha256':candidate,'baseline_prisma_schema_and_migrations_sha256':next(iter(old_hashes))}


def runtime_database_roles(configs,plans):
    import urllib.parse
    roles=set()
    for svc in plans:
        if svc['name']=='zoebuild-web-zoebuild-ingress-signer-1':continue
        row=configs[svc['name']][0];env=dict(v.split('=',1) for v in row['Config']['Env'] if '=' in v)
        try:
            url=urllib.parse.urlsplit(env.get('DATABASE_URL',''));role=urllib.parse.unquote(url.username or '')
            need(url.scheme in ('postgresql','postgres') and url.path=='/zoeskoul' and re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]{0,62}',role),'ROUTINE_RUNTIME_DB_ROLE_SCOPE')
        except ValueError:raise RuntimeError('ROUTINE_RUNTIME_DB_ROLE_SCOPE') from None
        roles.add(role)
    need(bool(roles),'ROUTINE_RUNTIME_DB_ROLE_SCOPE');return sorted(roles)


def pending_names(cfg):return [x['name'] for x in cfg.get('migration_plan',{}).get('pending',[])]


def reviewed_hosting_plan(value):
    need(isinstance(value,dict) and set(value) in ({'bundle_sha256','admission_snapshot_sha256','resourceBudget'},{'bundle_sha256','admission_snapshot_sha256','resourceBudget','pendingPublications'}),'HOSTING_ROUTINE_PLAN_SHAPE')
    if 'pendingPublications' in value:
        pending=value['pendingPublications'];need(isinstance(pending,dict) and 0<len(pending)<=128 and all(isinstance(k,str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',k) and isinstance(v,str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',v) for k,v in pending.items()) and len(set(pending.values()))==len(pending),'HOSTING_ROUTINE_PENDING_PUBLICATION_SCOPE')
    need(all(isinstance(value[k],str) and re.fullmatch('[a-f0-9]{64}',value[k]) for k in ('bundle_sha256','admission_snapshot_sha256')),'HOSTING_ROUTINE_PLAN_PIN')
    budget=value['resourceBudget'];need(isinstance(budget,dict) and set(budget)=={'memoryMiB','cpuMillis','pids','reserveMemoryMiB','reserveDiskMiB','reserveInodes'} and all(type(v) is int and 0<v<=2**31-1 for v in budget.values()),'HOSTING_ROUTINE_BUDGET_SHAPE')
    need(budget['memoryMiB']>=512 and budget['cpuMillis']>=750 and budget['pids']>=96 and budget['reserveMemoryMiB']>=1024 and budget['reserveDiskMiB']>=5120 and budget['reserveInodes']>=1024,'HOSTING_ROUTINE_BUDGET_FLOOR')
    return value



def post_schema_plan(value,revision):
    return reviewed_routine_schema_plan(value,revision)


def stage_arguments(revision,app,runner,migrations=None,policy=None,hosting=None,post_schema=None):
    need(isinstance(revision,str) and REV.fullmatch(revision),'UPDATE_RELEASE_SHA')
    need(app is not None or runner is not None,'UPDATE_IMAGE_REQUIRED')
    need(app is None or isinstance(app,str) and APP_REF.fullmatch(app),'UPDATE_APP_IMAGE_PIN')
    need(runner is None or isinstance(runner,str) and RUNNER_REF.fullmatch(runner),'UPDATE_RUNNER_IMAGE_PIN')
    result={'release':revision,'app':app,'runner':runner}
    # No legacy schema-only or ordinary post-schema dispatch may use this plan.
    for plan in (migrations,post_schema):
        if isinstance(plan,dict) and any(isinstance(row,dict) and row.get('name')==HOSTED_BUNDLE_IDENTITY_MIGRATION for row in plan.get('pending',[])):
            need(False,'HOSTED_BUNDLE_IDENTITY_COORDINATED_TRANSITION_REQUIRED')
    if migrations is not None:
        need(app is not None and runner is None,'UPDATE_MIGRATION_APPLICATION_ONLY');result['migration_plan']=migration_plan(migrations,revision)
    if post_schema is not None:
        need(app is not None and runner is not None and migrations is None and hosting is None,'UPDATE_POST_SCHEMA_PREPARATION_SCOPE')
        result['post_schema_plan']=post_schema_plan(post_schema,revision)
    if policy is not None:
        import activation
        need(app is not None,'UPDATE_RUNTIME_POLICY_APPLICATION_ONLY');result['runtime_policy']=activation.runtime_policy(policy)
        need('preview_budget' not in policy or runner is not None,'UPDATE_PREVIEW_BUDGET_REQUIRES_RUNNER_REPLACEMENT')
        need('cloudflare_pages_runner' not in policy or runner is not None,'UPDATE_PAGES_DOMAIN_REQUIRES_RUNNER_REPLACEMENT')
        need('renderer_image' not in policy or runner is not None,'UPDATE_RENDERER_REQUIRES_RUNNER_REPLACEMENT')
    if hosting is not None:
        need(app is not None and runner is None,'UPDATE_HOSTING_APPLICATION_ONLY');result['hosting_plan']=reviewed_hosting_plan(hosting)
    if policy and policy.get('coordinated_release'):
        # A coordinated release may also carry a post_schema plan when a
        # pure-additive migration was already applied; coordinated_release
        # already forbids redirect_transition, which is the only post_schema
        # shape that would be incompatible here.
        need(app is not None and runner is not None and migrations is None and hosting is None,'UPDATE_COORDINATED_RELEASE_SCOPE')
        if policy.get('retain_shared_web'):
            need(post_schema is None,'UPDATE_RETAIN_SHARED_WEB_POST_SCHEMA_SCOPE')
    if policy and policy.get('hosted_renewal'):
        # Combined upgrades may only retain the enrolled paired renewal and
        # ingress signer. Host preparation and binding must still prove both
        # retained identities and the independent renewal owner before fencing.
        retained_combined=((activation.retained_ingress_ref(policy) is not None or policy.get('coordinated_release') is True or post_schema is not None and policy.get('redirect_transition') and activation.ingress_ref(policy) is not None)
                           and (policy['hosted_renewal'].get('paired_domains') is True or policy['hosted_renewal'].get('refresh_service') is True)
                           and migrations is None and hosting is None)
        need(app is not None and hosting is None and (runner is None or retained_combined),'UPDATE_OCCUPIED_RENEWAL_SCOPE')
    if post_schema is not None:
        renewal=(policy or {}).get('hosted_renewal',{})
        ingress_replaced=(policy.get('redirect_transition') or policy.get('coordinated_release')) and activation.ingress_ref(policy) is not None
        need(renewal.get('paired_domains') is True and not renewal.get('refresh_service') and not renewal.get('billing_acl_upgrade') and (activation.retained_ingress_ref(policy) is not None or ingress_replaced),'UPDATE_POST_SCHEMA_RETAINED_SCOPE')
    if policy and 'redirect_transition' in policy:
        need(post_schema is not None,'UPDATE_REDIRECT_REQUIRES_POST_SCHEMA')
    return result

RENEWAL_COMPOSE_SOURCE='zoe-infra/hosts/web/docker-compose.zoebuild.yml'
RENEWAL_TMPFS_OLD=b'    tmpfs: [/tmp:rw,noexec,nosuid,size=64m]\n'
RENEWAL_TMPFS_NEW=b'    tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"]\n'

def verify_renewal_compose_delta(before,after,policy):
    # Permit only the reviewed syntax correction to the deployment-only
    # renewal profile after the immutable app image was built. Never allow
    # arbitrary Compose changes, even if a new profile digest is supplied.
    import renewal_coordinator as renewal
    reviewed=(policy or {}).get('hosted_renewal')
    need(isinstance(reviewed,dict) and before.count(RENEWAL_TMPFS_OLD)==1 and RENEWAL_TMPFS_NEW not in before and after==before.replace(RENEWAL_TMPFS_OLD,RENEWAL_TMPFS_NEW),'UPDATE_RENEWAL_COMPOSE_SOURCE_DELTA')
    need(sha(renewal.profile_bytes(after))==reviewed.get('compose_sha256'),'UPDATE_RENEWAL_COMPOSE_PIN')


def renewal_compose_delta_selftest():
    import renewal_coordinator as renewal
    after=(HERE.parents[4]/RENEWAL_COMPOSE_SOURCE).read_bytes()
    need(after.count(RENEWAL_TMPFS_NEW)==1,'UPDATE_RENEWAL_COMPOSE_TEST_FIXTURE')
    before=after.replace(RENEWAL_TMPFS_NEW,RENEWAL_TMPFS_OLD)
    policy={'hosted_renewal':{'compose_sha256':sha(renewal.profile_bytes(after))}}
    verify_renewal_compose_delta(before,after,policy)
    for old,new,review in ((before,after+b'\n',policy),(before,after,None),(before,after,{'hosted_renewal':{'compose_sha256':'0'*64}}),(before+RENEWAL_TMPFS_OLD,after,policy),(after,after,policy),(before,after.replace(b'--hosted-grants',b'--hosted-grants-check'),policy)):
        try:verify_renewal_compose_delta(old,new,review)
        except RuntimeError:pass
        else:raise AssertionError('unreviewed Compose change accepted')
    print('RENEWAL_COMPOSE_SOURCE_DELTA_SELF_TEST=PASS positive=1 negative=6 NO_HOST_ACCESS=YES')


RETAINED_BUNDLE_ENV='ZOEBUILD_RETAINED_HOSTING_BUNDLE'

def reviewed_hosting_bundle(root,hosting,renewal):
    """Package the normal source closure, or reuse the exact enrolled archive.

    A recovered gateway is a separate immutable closure. Its source cannot
    substitute for the already-enrolled renewal controller. Accept an explicit
    local archive only for retained-gateway maintenance, and require both the
    original archive digest and every reviewed controller file pin.
    """
    import stat
    retained=renewal is not None and 'retained_gateway_sha256' in renewal
    supplied=os.environ.get(RETAINED_BUNDLE_ENV)
    need(not supplied or retained and hosting is None,'UPDATE_RETAINED_BUNDLE_SCOPE')
    with tempfile.TemporaryDirectory(prefix='zb-hosting-package-') as tmp:
        bundle=P(tmp)/'hosting.tar.gz'
        if retained:
            import activation,hosting_upgrade as h,renewal_coordinator as rc
            activation.renewal_handoff_policy(renewal)
            need(bool(supplied),'UPDATE_RETAINED_BUNDLE_REQUIRED')
            source=P(supplied);need(source.is_absolute(),'UPDATE_RETAINED_BUNDLE_PATH')
            fd=os.open(source,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(fd,'rb') as f:
                st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and 0<st.st_size<=2097152,'UPDATE_RETAINED_BUNDLE_FILE')
                data=f.read(2097153)
            need(len(data)==st.st_size and sha(data)==renewal['bundle_sha256'],'UPDATE_HOSTING_BUNDLE_PIN')
            bundle.write_bytes(data)
            h.bundle_files(bundle,{'BUNDLE_SHA':renewal['bundle_sha256']},{'controller_pins':renewal['compatibility']['candidate'],'new_controller':str(rc.candidate_control(renewal))})
            print('RETAINED_HOSTING_BUNDLE=PASS NO_CONTROLLER_REBUILD=YES',flush=True)
        else:
            subprocess.run([sys.executable,'-B',str(root/'package-hosting.py'),'--output',str(bundle)],check=True)
            data=bundle.read_bytes()
        need(sha(data)==(hosting or renewal)['bundle_sha256'],'UPDATE_HOSTING_BUNDLE_PIN')
        return data


def reviewed_redirect_bundle(root,plan):
    with tempfile.TemporaryDirectory(prefix='zb-redirect-bundle-') as tmp:
        bundle=P(tmp)/'hosting.tar.gz'
        subprocess.run([sys.executable,'-B',str(root/'package-hosting.py'),'--output',str(bundle)],check=True)
        data=bundle.read_bytes()
        need(sha(data)==plan['bundle_sha256'],'UPDATE_REDIRECT_BUNDLE_PIN')
        import hosting_upgrade as h
        pins=plan['controller_pins'];manifest=''.join(f'{v}  {k}\n' for k,v in sorted(pins.items())).encode()
        h.bundle_files(bundle,{'BUNDLE_SHA':plan['bundle_sha256']},{'controller_pins':pins,'new_controller':'/opt/zoebuild-hosting-'+sha(manifest)[:16]})
        return data


def retained_bundle_selftest():
    import io,tarfile
    from unittest.mock import patch
    import activation
    names=('dependency_transfer.py','fenced_state.py','hosted_application_http.py','hosted_database_relay.mjs','production_database_runtime.py','production_gateway.py','production_hosted_control.py','production_route_grants.py','production_runtime.py','production_runtime_grants.py','publication_http.py','publication_runtime.py','publication_state.py','standalonePostgresRelay.ts')
    files={'controller/'+name:name.encode() for name in names};pins={n:sha(v) for n,v in files.items()}
    predecessor=dict(pins)
    for name in ('production_gateway.py','production_hosted_control.py','production_route_grants.py','publication_http.py'):predecessor['controller/'+name]='0'*64
    manifest=''.join(f'{h}  {n}\n' for n,h in sorted(pins.items())).encode()
    files.update({'CONTROLLER.sha256':manifest,'install-hosting.sh':b'fixture'})
    b=io.BytesIO()
    with tarfile.open(fileobj=b,mode='w:gz') as tar:
        for n,v in files.items():
            member=tarfile.TarInfo(n);member.size=len(v);tar.addfile(member,io.BytesIO(v))
    raw=b.getvalue();renewal={'bundle_sha256':sha(raw),'compose_sha256':'a'*64,'compatibility':{'schema':1,'predecessor':predecessor,'candidate':pins,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True},'retained_gateway_sha256':activation.RECOVERED_GATEWAY_SHA256}
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError):return
        raise AssertionError('unreviewed retained archive accepted')
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp).resolve();source=root/'reviewed.tar.gz';source.write_bytes(raw)
        with patch.dict(os.environ,{RETAINED_BUNDLE_ENV:str(source)}),patch('subprocess.run',side_effect=AssertionError('retained archive must not rebuild')):
            need(reviewed_hosting_bundle(root,None,renewal)==raw,'UPDATE_RETAINED_BUNDLE_TEST')
            reject(lambda:reviewed_hosting_bundle(root,{'bundle_sha256':sha(raw)},None))
            reject(lambda:reviewed_hosting_bundle(root,None,dict(renewal,bundle_sha256='f'*64)))
            bad=copy.deepcopy(renewal);bad['compatibility']['candidate']['controller/production_gateway.py']='e'*64
            reject(lambda:reviewed_hosting_bundle(root,None,bad))
            source.write_bytes(raw+b'x');reject(lambda:reviewed_hosting_bundle(root,None,renewal));source.write_bytes(raw)
            link=root/'link.tar.gz';link.symlink_to(source)
            with patch.dict(os.environ,{RETAINED_BUNDLE_ENV:str(link)}):reject(lambda:reviewed_hosting_bundle(root,None,renewal))
            with patch.dict(os.environ,{RETAINED_BUNDLE_ENV:''}):reject(lambda:reviewed_hosting_bundle(root,None,renewal))
        def build(args,check):P(args[-1]).write_bytes(raw)
        with patch.dict(os.environ,{RETAINED_BUNDLE_ENV:''}),patch('subprocess.run',side_effect=build) as builder:
            need(reviewed_hosting_bundle(root,{'bundle_sha256':sha(raw)},None)==raw and builder.call_count==1,'UPDATE_NORMAL_BUNDLE_TEST')
    print('RETAINED_HOSTING_BUNDLE_SELF_TEST=PASS (exact archive, normal source packaging, six negative cases; no host access)')


def reviewed_retained_web_source(root,revision,changed):
    # Reuse candidate review's clean-main, ancestry, exact path and byte-for-byte
    # controller package validation. Never allow arbitrary controller changes.
    import release_candidate_review as review,release_build as build
    evidence=review.source_evidence(build.Commands(root),revision)
    need(sorted(changed)==evidence['changed_paths'],'UPDATE_REVIEWED_SOURCE_DRIFT')
    return review.CONTROLLER


def stage_local(engine,m,revision,app,runner,stage_pins=None,prepare_pins=None,migrations=None,policy=None,hosting=None,retirement=None,static_runtime=None,hosted_binding=None,schema_binding=None,post_schema=None):
    import io,zipfile
    cfg=stage_arguments(revision,app,runner,migrations,policy,hosting,post_schema)
    retiring=retirement is not None
    preparing=stage_pins is not None
    binding=prepare_pins is not None
    staging_hosted=static_runtime is not None
    need(sum((preparing,binding,retiring,staging_hosted))<=1,'UPDATE_PREPARE_OR_BIND')
    post_schema_full=bool(post_schema and (policy or {}).get('shared_web') and (policy or {}).get('ingress_signer_image') and ((policy or {}).get('redirect_transition') or (policy or {}).get('coordinated_release')))
    need(post_schema is None or not (binding or retiring or staging_hosted) or post_schema_full and not retiring and (not binding or hosted_binding is not None),'UPDATE_POST_SCHEMA_NOT_BINDABLE')
    if staging_hosted:
        import hosting_upgrade as upgrade
        upgrade.validate_static_stage_request(cfg,static_runtime,allow_rehearsal=True)
    if retiring:validate_ingress_retirement(cfg,retirement)
    if preparing:validate_stage_pins(cfg,stage_pins)
    need(hosted_binding is None or binding,'UPDATE_HOSTED_BIND_ONLY')
    need(schema_binding is None or (binding and hosted_binding is None),'UPDATE_SCHEMA_BIND_ONLY')
    if binding:
        import application_update_activation as act
        act.routine_scope(m,cfg,prepare_pins,'0'*64)
        if hosted_binding is not None:act.routine_hosted_binding_value(cfg,prepare_pins,hosted_binding)
        need(not (policy or {}).get('coordinated_release') or hosted_binding is not None,'UPDATE_COORDINATED_HOSTED_BINDING_REQUIRED')
        if schema_binding is not None:act.routine_schema_binding_value(cfg,prepare_pins,schema_binding)
    root=HERE.parents[4]
    subprocess.run(['git','merge-base','--is-ancestor',revision,'HEAD'],cwd=root,check=True)
    # Only deployment-tooling work may differ from the accepted source.
    def git(*args):return subprocess.check_output(['git',*args],cwd=root,text=True).strip()
    need(git('rev-parse',revision)==revision,'UPDATE_SOURCE_REVISION')
    reviewed=migrations or post_schema
    if reviewed is not None:
        subprocess.run(['git','merge-base','--is-ancestor',reviewed['baseline_revision'],revision],cwd=root,check=True)
        validate_migration_inventories(reviewed,git_migration_inventory(root,reviewed['baseline_revision']),git_migration_inventory(root,revision))
    changed=git('diff','--name-only','--no-renames',revision,'--').splitlines()+git('ls-files','--full-name','--others','--exclude-standard').splitlines()
    allowed={'zoe-infra/hosts/zoebuild/deploy.sh','zoe-infra/hosts/zoebuild/README.md','zoe-infra/production/image_retention.py','zoe-infra/hosts/zoebuild/publish-control/gateway_redirect_transition_test.py'}
    if (policy or {}).get('retain_shared_web'):
        allowed.add(reviewed_retained_web_source(root,revision,changed))
    if RENEWAL_COMPOSE_SOURCE in changed:
        original=subprocess.check_output(['git','show',revision+':'+RENEWAL_COMPOSE_SOURCE],cwd=root)
        current=(root/RENEWAL_COMPOSE_SOURCE).read_bytes()
        verify_renewal_compose_delta(original,current,policy)
        allowed.add(RENEWAL_COMPOSE_SOURCE)
        print('RENEWAL_COMPOSE_SOURCE_DELTA=PASS IMAGE_REBUILD_REQUIRED=NO',flush=True)
    need(all(n in allowed or n.startswith('zoe-infra/hosts/zoebuild/production/deployment/') or (n.startswith('docs/') and n.endswith('.md')) for n in changed),'UPDATE_SOURCE_CHECKOUT_DRIFT')
    if not (preparing or binding or retiring or staging_hosted or post_schema is not None or (policy or {}).get('coordinated_release')):
        engine.retention_local(m,'apply',cfg,tuple(role for role,key in (('web','app'),('infra','runner')) if cfg[key]),strict=False)
    with io.BytesIO() as b:
        with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:
            renewal=(policy or {}).get('hosted_renewal')
            if (hosting is not None or renewal is not None) and (preparing or binding or staging_hosted and post_schema_full):
                data=reviewed_hosting_bundle(HERE.parent,hosting,renewal);info=zipfile.ZipInfo('hosting.tar.gz',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,data)
            if renewal is not None and (preparing or binding or staging_hosted and post_schema_full):
                import renewal_coordinator
                data=renewal_coordinator.source_profile();need(sha(data)==renewal['compose_sha256'],'UPDATE_RENEWAL_COMPOSE_PIN');info=zipfile.ZipInfo('renewal-compose.yml',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,data)
            if (preparing or binding or staging_hosted) and (policy or {}).get('redirect_transition'):
                data=reviewed_redirect_bundle(HERE.parent,policy['redirect_transition']);info=zipfile.ZipInfo('redirect-hosting.tar.gz',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,data)
            if (preparing or binding or staging_hosted) and (policy or {}).get('v154_controller_transition'):
                data=reviewed_redirect_bundle(HERE.parent,policy['v154_controller_transition']);info=zipfile.ZipInfo('v154-hosting.tar.gz',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,data)
            if hosted_binding is not None:
                info=zipfile.ZipInfo('hosted-stage-binding.json',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,canonical(hosted_binding))
            if schema_binding is not None:
                info=zipfile.ZipInfo('schema-preparation-binding.json',date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED;z.writestr(info,canonical(schema_binding))
            for name in (PREPARE_MODULES if preparing or binding or retiring or staging_hosted else STAGE_MODULES):
                info=zipfile.ZipInfo(name,date_time=(1980,1,1,0,0,0));info.compress_type=zipfile.ZIP_DEFLATED
                z.writestr(info,(HERE/name).read_bytes())
        raw=b.getvalue()
    phase='stage-hosted-runtime' if staging_hosted else 'retire-ingress' if retiring else 'bind' if binding else 'prepare' if preparing else 'stage'
    result_pins={'web':None,'infra':None}
    for role,key in (('infra','runner'),('web','app')):
        if staging_hosted:
            if role!='infra':continue
        elif retiring:
            # A coordinated stage may include Runner, but retirement never
            # dispatches anything to Infra or replaces the upstream app.
            if role!='web':continue
        elif not preparing and not binding and cfg[key] is None:continue
        def command(source):
            args=(role,source,sha(raw),json.dumps(m,separators=(',',':')),json.dumps(cfg,separators=(',',':')),phase,json.dumps(static_runtime if staging_hosted else retirement if retiring else prepare_pins if binding else stage_pins,separators=(',',':')))
            result='sudo /usr/bin/python3 -I -B -c '+shlex.quote(STAGE_BOOTSTRAP)+' '+' '.join(shlex.quote(x) for x in args)
            need(len(result.encode())<120000,'UPDATE_TRANSPORT_PACKAGE_TOO_LARGE');return result
        print('UPDATE_HOST_BEGIN='+phase+' '+role,flush=True)
        # Same strict host-key and staged SCP pattern as the canonical cutover
        # package transfer. Never execute from the operator's staging path.
        import contextlib
        with tempfile.TemporaryDirectory(prefix='zb-update-transfer-') as tmp:
            package=P(tmp)/'package.zip';package.write_bytes(raw)
            remote=engine.ssh(m,role,'umask 077; mktemp -d /tmp/zb-update.XXXXXXXX',False)
            need(re.fullmatch(r'/tmp/zb-update\.[A-Za-z0-9]{8}',remote),'UPDATE_REMOTE_STAGING')
            target=remote+'/package.zip'
            try:
                from deploy import SSH_OPTIONS
                print('UPDATE_PACKAGE_TRANSFER='+role,flush=True)
                subprocess.run(['scp',*SSH_OPTIONS,str(package),'deploy@'+m['HOSTS'][role][0]+':'+target],check=True,stdin=subprocess.DEVNULL,timeout=300)
                print('UPDATE_REMOTE_CHECKS='+role+' (sudo authentication may be required)',flush=True)
                markers=engine.ssh(m,role,command(target))
                if staging_hosted:
                    need(isinstance(markers,dict) and markers.get('UPDATE_HOSTED_STAGE_ROLE')=='infra' and all(HEX.fullmatch(markers.get(k,'')) for k in ('UPDATE_HOSTED_STAGE_SHA256','UPDATE_HOSTED_PLAN_SHA256')),'UPDATE_HOSTED_STAGE_RECEIPT_MISSING')
                    return {'receipt_sha256':markers['UPDATE_HOSTED_STAGE_SHA256'],'plan_sha256':markers['UPDATE_HOSTED_PLAN_SHA256'],'tool_sha256':sha(raw)}
                if hosted_binding is not None or schema_binding is not None:need(isinstance(markers,dict) and markers.get('ROUTINE_BIND_ROLE')==role,'UPDATE_HOSTED_BIND_CONFIRMATION:'+role)
                if retiring:
                    need(isinstance(markers,dict) and markers.get('INGRESS_RETIREMENT')=='PASS' and HEX.fullmatch(markers.get('INGRESS_RETIREMENT_SHA256','')),'INGRESS_RETIREMENT_OUTCOME_REVIEW_REQUIRED')
                    engine.save_update_receipt('ingress-retirement','web',cfg,sha(raw),markers['INGRESS_RETIREMENT_SHA256'],None)
                elif not binding:
                    prefix='UPDATE_PREPARE' if preparing else 'UPDATE_STAGE'
                    need(isinstance(markers,dict) and markers.get(prefix+'_ROLE')==role and HEX.fullmatch(markers.get(prefix+'_SHA256','')),'UPDATE_REMOTE_RECEIPT_MISSING:'+role)
                    engine.save_update_receipt(phase,role,cfg,sha(raw),markers[prefix+'_SHA256'],stage_pins)
                    result_pins[role]=markers[prefix+'_SHA256']
            finally:
                with contextlib.suppress(Exception):engine.ssh(m,role,'rm -f -- '+shlex.quote(target)+'; rmdir -- '+shlex.quote(remote),False)
    if retiring:
        print('INGRESS_RETIREMENT_COMPLETE=PASS HISTORICAL_OUTCOME=UNKNOWN NO_PLATFORM_UPGRADE=YES',flush=True);return
    if binding:
        act.routine_peer_local(engine,m,cfg,prepare_pins,sha(raw),'bind')
        engine.save_update_receipt('bind','both',cfg,sha(raw),sha(raw),prepare_pins);return {'pins':prepare_pins,'tool_sha256':sha(raw)}
    print('UPDATE_PREPARATION_COMPLETE=PASS' if preparing else 'UPDATE_STAGING_COMPLETE=PASS')
    print('ACTIVATION_AUTHORIZED=NO')
    return {'pins':result_pins,'tool_sha256':sha(raw)}

def verify_executor_socket(user):
    import stat
    st=P('/run/user/'+str(user.pw_uid)+'/docker.sock').lstat()
    need(stat.S_ISSOCK(st.st_mode) and st.st_uid==user.pw_uid,'UPDATE_EXECUTOR_SOCKET_OWNER')

def refresh_services(c,m,new,role,names,hashes):
    import stat
    for name in names:
        row=c.inspect(c.D,'container',name);old=m['SERVICES'][name];labels=row['Config']['Labels']
        for suffix in ('project','service','working_dir'):
            label='com.docker.compose.'+('project.' if suffix=='working_dir' else '')+suffix
            need(labels.get(label)==old['compose_'+suffix],'UPDATE_COMPOSE_TOPOLOGY_DRIFT:'+name)
        files=labels['com.docker.compose.project.config_files'].split(',');base=old['compose_config_files'].split(',')
        need(files[:len(base)]==base and len(files)==len(set(files)),'UPDATE_COMPOSE_BASE_LAYERS:'+name)
        for path in files:
            q=P(path);need(q.is_absolute() and not q.is_symlink() and q.resolve()==q and q.is_file(),'UPDATE_CONFIG_PATH:'+name)
            h=c.file_digest(q);need(isinstance(h,str) and HEX.fullmatch(h),'UPDATE_CONFIG_HASH:'+name)
            if path in m['CONFIGS'][role]:need(h==hashes.get(path,m['CONFIGS'][role][path]),'UPDATE_CONFIG_DRIFT:'+name)
            else:
                st=q.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,'UPDATE_UNREVIEWED_OVERLAY:'+name)
            hashes[path]=h
        new['SERVICES'][name].update(id=row['Id'],image_id=row['Image'],compose_config_files=','.join(files))

def planned_names(a,cfg,role):
    key='app' if role=='web' else 'runner'
    return tuple(n for n,k in a.COMPONENTS.items() if k==key or role=='web' and k=='signer' and a.ingress_ref(cfg.get('runtime_policy')))

def configure_signer(a,new,cfg,role):
    if role=='web' and a.ingress_ref(cfg.get('runtime_policy')):new['IMAGES']['signer']=a.ingress_ref(cfg['runtime_policy'])

def plan_service(a,c,new,cfg,role,name,work,selected):
    policy=cfg.get('runtime_policy')
    return a.service_plan(c,new,name,work,media=role=='web' and selected and name!=a.INGRESS_NAME,**({'policy':policy} if selected and policy and (role=='web' or a.preview_runner_environment(policy)) else {}))

# Exercise the actual installed policy parser and authorization semantics.
# No database connection, credentials, provider calls, mounts or image pulls.
CAPABILITY_READER_PROBE=r"""
const {registerHooks}=require('node:module');
const {pathToFileURL}=require('node:url');
const assert=require('node:assert/strict');
const file='/app/packages/platform-server/src/billing/platformCapabilityPolicy.ts';
registerHooks({resolve(spec,ctx,next){
  if(spec==='./platformCapabilityVocabulary'&&ctx.parentURL===pathToFileURL(file).href)
    return next(spec+'.ts',ctx);
  return next(spec,ctx);
}});
const m=require(file);
const keys=['chat','ai_edit','live_preview','website','image','publish',
 'custom_domain','video','full_stack','database','team','advanced_deploy'];
const plans=['free','basic','intermediate','advanced'];
assert.deepEqual([...m.BUILDER_CAPABILITY_KEYS].sort(),[...keys].sort());
assert.deepEqual([...m.BUILDER_CAPABILITY_PLANS].sort(),[...plans].sort());
const switches=()=>Object.fromEntries(keys.map(k=>[k,true]));
const base={schemaVersion:1,global:switches(),plans:Object.fromEntries(plans.map(p=>[p,switches()]))};
assert.equal(m.parseBuilderCapabilityConfiguration(base).availability,undefined);
for(const key of keys){
 const availability=Object.fromEntries(keys.map(k=>[k,k===key?'planned':'available']));
 const config=m.parseBuilderCapabilityConfiguration({...base,availability});
 assert.deepEqual(config.availability,availability);
 for(const plan of plans)for(const feature of keys)
   assert.equal(m.builderCapabilityConfigured(config,plan,feature),feature!==key);
}
assert.throws(()=>m.parseBuilderCapabilityConfiguration({...base,availability:{}}));
console.log('CAPABILITY_READER_COMPATIBILITY=PASS');
"""

def capability_reader_probe(c,ref):
    need(isinstance(ref,str) and (APP_REF.fullmatch(ref) or re.fullmatch(r'ghcr[.]io/jhector1/zoeskoul-web@sha256:[a-f0-9]{64}',ref)),'CAPABILITY_READER_IMAGE_PIN')
    row=c.inspect(c.D,'image',ref)
    need(ref in row.get('RepoDigests',[]) and row.get('Os')=='linux' and row.get('Architecture')=='amd64','CAPABILITY_READER_IMAGE_IDENTITY')
    cmd=c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--entrypoint','node',ref,'--experimental-strip-types','-e',CAPABILITY_READER_PROBE]
    try:
        result=subprocess.check_output(cmd,stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60)
    except (subprocess.CalledProcessError,subprocess.TimeoutExpired):
        raise RuntimeError('CAPABILITY_READER_COMPATIBILITY_BLOCKED:'+ref) from None
    need(result.strip()=='CAPABILITY_READER_COMPATIBILITY=PASS','CAPABILITY_READER_PROOF_INVALID:'+ref)

def capability_reader_set(c,refs):
    for ref in sorted(set(refs)):capability_reader_probe(c,ref)
    print('CAPABILITY_READER_SET=PASS NO_DATABASE_MUTATIONS=YES',flush=True)

def capability_continuity(c,a,m,cfg,ref,plans):
    # App-only releases must not regress the readers after the expanded policy
    # is writable. Coordinated releases perform the complete four-image check
    # in shared_web_plan. Legacy off-only receipts keep their original scope.
    if a.shared_web_settings(cfg.get('runtime_policy')) or a.SHARED_WEB_NAME not in m['WEB_NAMES']:return
    row=c.inspect(c.D,'container',a.SHARED_WEB_NAME)
    values=[v for v in row['Config']['Env'] if v.startswith('ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED=')]
    need(len(values)<=1,'CAPABILITY_AVAILABILITY_ENV_AMBIGUOUS')
    if values==['ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED=1']:
        capability_reader_set(c,[ref]+[v['rollback_image'] for v in plans if a.COMPONENTS.get(v['name'])=='app'])

def shared_web_plan(c,a,new,cfg,work,hashes,stage=False):
    settings=a.shared_web_settings(cfg.get('runtime_policy'))
    if settings is None:return None
    need(cfg['app'] is not None and settings['catalog_revision']==new['LIVE_CATALOG_REVISION'],'SHARED_WEB_RELEASE_CATALOG_SCOPE')
    name=a.SHARED_WEB_NAME;row=c.inspect(c.D,'container',name);labels=row['Config']['Labels'];base=P(c.SHARED_WEB_COMPOSE)
    need(row['Name']=='/'+name and row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and labels.get('com.docker.compose.project')=='web' and labels.get('com.docker.compose.service')=='web' and labels.get('com.docker.compose.project.working_dir')==str(base.parent),'SHARED_WEB_COMPOSE_IDENTITY')
    paths=labels['com.docker.compose.project.config_files'].split(',');need(paths[0]==str(base) and len(paths)==len(set(paths)),'SHARED_WEB_COMPOSE_LAYERS')
    for path in paths:
        p=P(path);need(p.is_absolute() and p.resolve()==p and p.is_file() and not p.is_symlink(),'SHARED_WEB_COMPOSE_PATH')
        h=c.file_digest(p);need(isinstance(h,str) and HEX.fullmatch(h),'SHARED_WEB_COMPOSE_HASH')
        if path in hashes:need(hashes[path]==h,'SHARED_WEB_COMPOSE_DRIFT')
        else:
            # Future updates may include our own previous immutable overlay,
            # never an arbitrary unreviewed Compose file.
            need(re.fullmatch(r'/var/lib/zoebuild-deploy/runs/[a-f0-9]{64}/routine-overlays/zoeskoul-web-candidate[.]json',path),'SHARED_WEB_UNREVIEWED_LAYER');a.safe_root(p)
        hashes[path]=h
    expected={**new,'SERVICES':{**new['SERVICES'],name:{'id':row['Id'],'image_id':row['Image'],'compose_project':'web','compose_service':'web','compose_working_dir':str(base.parent),'compose_config_files':','.join(paths)}}}
    c.configure(expected)
    try:old,cmd,service=c.checked_config(name)
    finally:c.configure(new)
    need(old['Id']==row['Id'] and old['Image']==row['Image'],'SHARED_WEB_ORIGINAL_DRIFT')
    import catalog
    def env(r):
        raw=r['Config']['Env'];values=dict(v.split('=',1) for v in raw if '=' in v);need(len(values)==len(raw),'SHARED_WEB_ENVIRONMENT_FORMAT');return values
    current=env(row);editor=env(c.inspect(c.D,'container','zoebuild-web-zoebuild-1'))
    need(all(current.get(k) and current[k]==editor.get(k) for k in catalog.CHECKOUT_KEYS) and catalog.classify(current)['stripe_key_mode']=='live-format' and catalog.customer_readiness(current)['stripe_webhook_configured'],'SHARED_WEB_EXISTING_CHECKOUT_SCOPE')
    # Never disable previously active funding or silently replace a product.
    funding=a.shared_web_funding_mode(settings)
    allowed_modes=('','off','live') if funding=='live' else ('','off')
    need(current.get('ZOEBUILD_AI_CREDIT_FUNDING_MODE','') in allowed_modes and current.get('ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID','') in ('',settings['credit_product_id']) and current.get('ZOEBUILD_V1_LIVE_REVISION_ID','') in ('',settings['catalog_revision']),'SHARED_WEB_COMMERCIAL_CONFIGURATION_CONFLICT')
    funding_review=catalog.live_credit_funding_review(new['PLATFORM_SYSTEM_ID'],settings,current) if funding=='live' else None
    ref=settings['image'];need(ref!=row['Image'],'SHARED_WEB_CANDIDATE_SCOPE')
    if stage:
        c.IMAGES['shared_web']=ref
        try:c.stage(c.D,'shared_web')
        finally:c.IMAGES.pop('shared_web')
    image=c.inspect(c.D,'image',ref);need(c.valid_image(image,ref) and image['Id']!=row['Image'],'SHARED_WEB_CANDIDATE_IMAGE')
    previous=c.inspect(c.D,'image',row['Image']);refs=[r for r in previous.get('RepoDigests',[]) if re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-web@sha256:[a-f0-9]{64}',r)]
    need(len(refs)==1 and c.inspect(c.D,'image',refs[0])['Id']==row['Image'],'SHARED_WEB_ROLLBACK_IMAGE')
    fingerprint=schema_hash(c,ref);need(HEX.fullmatch(fingerprint) and fingerprint==schema_hash(c,cfg['app']),'SHARED_WEB_PLATFORM_SCHEMA_PARITY')
    if settings.get('capability_availability') is True:
        app_names=tuple(n for n,k in a.COMPONENTS.items() if k=='app')
        old_app,_=component_reference(c,app_names,'app')
        capability_reader_set(c,[ref,refs[0],cfg['app'],old_app])
    elif current.get('ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED')=='1':
        raise RuntimeError('CAPABILITY_AVAILABILITY_ROLLOUT_MUST_BE_RETAINED')
    before=a.compose_json(c,cmd);need(before['services']['web']==service,'SHARED_WEB_RESOLVED_CONFIG_DRIFT')
    overlays={'candidate':a.shared_web_overlay(settings),'rollback':a.overlay('web',refs[0])}
    for mode,doc in overlays.items():
        path=work/('shared-web-'+mode+'.json');path.write_bytes(a.canonical(doc)+b'\n');os.chmod(path,0o600)
        resolved=a.compose_json(c,cmd+['-f',str(path)])
        if mode=='candidate':a.check_shared_web_overlay(before,resolved,settings)
        else:a.check_overlay(before,resolved,'web',refs[0])
    print('SHARED_WEB_CANDIDATE_PLAN=PASS FUNDING_MODE='+funding.upper()+' NO_PROVIDER_WRITES=YES',flush=True)
    return {'name':name,'project':'web','service':'web','working_directory':str(base.parent),'compose_files':paths,'old_container_id':row['Id'],'old_image_id':row['Image'],'rollback_image':refs[0],'candidate_image':ref,'candidate_image_id':image['Id'],'overlays':overlays,'base_config_sha256':sha(a.canonical(before)),'schema_sha256':fingerprint,**({'credit_funding_review':funding_review} if funding_review else {})}

def stage_host(role,m,cfg,tool):
    import socket,stat
    import deploy as engine,checks as c,activation as a,runner_admission as admission
    need(os.geteuid()==0 and role in ('web','infra') and socket.gethostname()==m['HOSTS'][role][1] and HEX.fullmatch(tool),'UPDATE_HOST_IDENTITY')
    need(cfg==stage_arguments(cfg['release'],cfg['app'],cfg['runner'],cfg.get('migration_plan'),cfg.get('runtime_policy'),cfg.get('hosting_plan'),cfg.get('post_schema_plan')),'UPDATE_ARGUMENT_SCOPE')
    key='app' if role=='web' else 'runner';need(cfg[key] is not None,'UPDATE_ROLE_SCOPE')
    new=copy.deepcopy(m);new['SHA']=cfg['release'];new['IMAGES'][key]=cfg[key];configure_signer(a,new,cfg,role)
    # Component/service mapping is structural, never user-supplied shell text.
    names=planned_names(a,cfg,role)
    a.safe_root(engine.BASE,True)
    fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        c.configure(new);engine.health(role);c.verify_shared_web_maintenance_mount(m,role);before=c.snapshot(c.D)
        # Verify the original reviewed Compose layers and collect additional
        # live overlay hashes. Observed layers are evidence, not authorization.
        hashes=c.routine_config_hashes(m,role);retained={}
        refresh_services(c,m,new,role,names,hashes)
        c.configure(new);c.stage(c.D,key)
        if a.INGRESS_NAME in names:
            c.stage(c.D,'signer')
            policy=cfg.get('runtime_policy')
            if a.ingress_progress_requested(policy):a.ingress_progress_host_ready()
            if a.preview_edge_requested(policy):
                a.preview_edge_host_ready()
                a.ingress_image_probe(c,new['IMAGES']['signer'],progress=a.ingress_progress_requested(policy),cloudflare_preview=True)
            elif a.ingress_progress_requested(policy):a.ingress_image_probe(c,new['IMAGES']['signer'],progress=True)
            else:a.ingress_image_probe(c,new['IMAGES']['signer'])
        with tempfile.TemporaryDirectory(prefix='zb-update-stage-plan-') as temp:
            plans=[plan_service(a,c,new,cfg,role,name,P(temp),True) for name in names]
            if role=='web':
                a.media_image_probe(c,cfg[key],cfg.get("runtime_policy"));shared=shared_web_plan(c,a,new,cfg,P(temp),hashes,stage=True)
                if shared is not None:retained['shared_web_candidate']=shared
                capability_continuity(c,a,m,cfg,cfg[key],plans)
        if role=='web':
            retained.update(schema_contract(c,a,cfg,cfg[key],plans))
            # Receiver/signer identity is recorded, not silently promoted.
            for name in m['WEB_NAMES']:
                if name not in names:
                    row=c.inspect(c.D,'container',name);retained[name]={'id':row['Id'],'image_id':row['Image']}
                    if name==a.INGRESS_NAME:a.verify_retained_ingress(c,cfg.get('runtime_policy'),row)
            if a.retained_ingress_ref(cfg.get('runtime_policy')):need(a.INGRESS_NAME in retained,'UPDATE_RETAINED_INGRESS_MISSING')
        else:
            svc=plans[0];row=c.inspect(c.D,'container',svc['name'])
            admission.probe(c,dict(svc,candidate_image_id=svc['old_image_id']),row['Id'],True)
            user,executor=a.rootless(c,'zoebuild-exec');retained['rootless_uid']=user.pw_uid
            verify_executor_socket(user)
            # Run candidate code in a disposable, isolated Linux process.
            subprocess.run(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','512m','--user',f'{user.pw_uid}:{user.pw_gid}','--tmpfs','/tmp:rw,nosuid,nodev,mode=1777','--entrypoint','node',cfg[key],'--import=tsx','dist/runtimeWorkspaceSmoke.js'],check=True,stdin=subprocess.DEVNULL,timeout=90)
        need(all(c.file_digest(P(path))==h for path,h in hashes.items()),'UPDATE_COMPOSE_CHANGED_DURING_STAGE')
        need(c.snapshot(c.D)==before,'UPDATE_RUNNING_INVENTORY_CHANGED')
        proof={'schema':1,'role':role,'host':m['HOSTS'][role][1],'baseline_manifest_sha256':sha(a.canonical(m)),'release':cfg,'tool_sha256':tool,'services':plans,'config_sha256':hashes,'retained':retained,'activation_authorized':False}
        pin=sha(a.canonical(proof));d=engine.BASE/'update-staging'
        if not d.exists():d.mkdir(mode=0o700)
        a.safe_root(d,True);path=d/(pin+'.json')
        if path.exists():a.safe_root(path);need(engine.read(path)==proof,'UPDATE_STAGE_PROOF_DRIFT')
        else:engine.atomic(path,proof)
        print('UPDATE_STAGE_PROOF='+json.dumps(proof,sort_keys=True),flush=True)
        print('UPDATE_STAGE_SHA256='+pin,flush=True)
        print('UPDATE_STAGE_ROLE=PASS '+role,flush=True)
    finally:os.close(fd)

def validate_stage_pins(cfg,pins):
    need(isinstance(pins,dict) and set(pins)=={'web','infra'},'UPDATE_STAGE_PIN_SCOPE')
    for role,key in (('web','app'),('infra','runner')):
        pin=pins[role]
        need((pin is None and cfg[key] is None) or (cfg[key] is not None and isinstance(pin,str) and HEX.fullmatch(pin)),'UPDATE_STAGE_PIN_REQUIRED:'+role)


def staged_release_matches(staged,cfg):
    # Image staging never authorizes workloads. A subsequent admission review
    # may add ONLY the exact pending-publication mapping, with all image,
    # migration, runtime policy, controller and resource pins unchanged.
    if staged==cfg:return True
    if not cfg.get('hosting_plan',{}).get('pendingPublications'):return False
    prior=copy.deepcopy(cfg);del prior['hosting_plan']['pendingPublications']
    return staged==prior


def read_stage(engine,a,m,cfg,role,pin):
    d=engine.BASE/'update-staging';a.safe_root(d,True)
    path=d/(pin+'.json');a.safe_root(path);doc=engine.read(path)
    need(set(doc)=={'schema','role','host','baseline_manifest_sha256','release','tool_sha256','services','config_sha256','retained','activation_authorized'} and sha(a.canonical(doc))==pin and doc['schema']==1 and doc['role']==role and doc['host']==m['HOSTS'][role][1] and doc['baseline_manifest_sha256']==sha(a.canonical(m)) and staged_release_matches(doc['release'],cfg) and isinstance(doc['tool_sha256'],str) and HEX.fullmatch(doc['tool_sha256']) and doc['activation_authorized'] is False,'UPDATE_STAGED_RECEIPT_IDENTITY')
    return doc


def compare_stage(doc,plans,hashes,retained):
    need(doc['services']==plans and doc['config_sha256']==hashes and doc['retained']==retained,'UPDATE_STAGED_BASELINE_DRIFT')


def component_reference(c,names,key):
    # For a non-selected component, capture its *current* immutable identity,
    # never use the original release's obsolete image or promote another image.
    pattern=APP_REF if key=='app' else RUNNER_REF
    identities=set()
    for name in names:
        row=c.inspect(c.D,'container',name);image=c.inspect(c.D,'image',row['Image'])
        refs=[r for r in image.get('RepoDigests',[]) if pattern.fullmatch(r)]
        rev=(image.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')
        need(len(refs)==1 and isinstance(rev,str) and REV.fullmatch(rev) and image['Id']==row['Image'] and image['Os']=='linux' and image['Architecture']=='amd64','UPDATE_RETAINED_COMPONENT_IDENTITY:'+name)
        identities.add((refs[0],rev))
    need(len(identities)==1,'UPDATE_RETAINED_COMPONENT_MIXED_IMAGES')
    return next(iter(identities))


def prepare_web(c,a,co,new,selected,configs,plans,cfg=None):
    import rehearsal,application_update_activation as act
    expected=a.migration_inventory(c,new['IMAGES']['app'])
    # Explicit read-only snapshot, bounded statement/lock time, no DDL or writes.
    pending=(cfg or {}).get('hosting_plan',{}).get('pendingPublications')
    retain=cfg is not None and not cfg.get('hosting_plan')
    # Retain committed selections and subtract only proved passive publication
    # intents in the same read-only snapshot.
    workload_sql=act.pending_workload_sql(co.WORKLOAD_SQL) if pending else act.retained_workload_sql(co.WORKLOAD_SQL) if retain else co.WORKLOAD_SQL
    if cfg is not None:workload_sql=act.fly_workload_sql(workload_sql)
    # PostgreSQL json_agg(composite) can insert literal newlines between rows.
    # Frame all four observations in one JSONB object instead of treating
    # physical psql output lines as result boundaries. Preserve the same MVCC
    # snapshot, SQL read-only guard and existing identity/ledger checks.
    sql="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s'; SELECT jsonb_build_object('identity',("+rehearsal.IDENT+"),'read_only',current_setting('transaction_read_only'),'ledger',("+rehearsal.LEDGER+"),'sample',("+workload_sql+")); ROLLBACK;"
    raw=subprocess.check_output(c.D+['exec','-u','postgres',rehearsal.PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60)
    try: snapshot=json.loads(raw)
    except (ValueError,TypeError):raise RuntimeError('UPDATE_LEDGER_SQL_OUTPUT') from None
    need(isinstance(snapshot,dict) and set(snapshot)=={'identity','read_only','ledger','sample'} and isinstance(snapshot['ledger'],list) and isinstance(snapshot['sample'],dict),'UPDATE_LEDGER_SQL_OUTPUT')
    ident=snapshot['identity'];need(ident=={'db':'zoeskoul','major':17,'system_id':new['PLATFORM_SYSTEM_ID'],'primary':True} and snapshot['read_only']=='on','UPDATE_PLATFORM_DATABASE_IDENTITY')
    allowed=pending_names(cfg or {})
    if combined_peer_schema(cfg or {}):
        import platform_peer_schema_contract as contract
        _,pending_platform=contract.partition(expected)
        allowed=sorted(pending_platform)
    ledger=a.ledger_compare(expected,snapshot['ledger'],allowed)
    if combined_peer_schema(cfg or {}):
        contract.verify_peer_ledger(ledger,sha(a.canonical(expected)))
    if cfg and cfg.get('migration_plan'):
        need(ledger['pending']==cfg['migration_plan']['pending'],'UPDATE_PENDING_SQL_DRIFT')
    if cfg and cfg.get('post_schema_plan'):
        plan=cfg['post_schema_plan']
        need(not ledger['pending'] and sha(a.canonical(expected))==plan['candidate_inventory_sha256'],'UPDATE_POST_SCHEMA_LEDGER_SCOPE')
        rehearsal.routine_postconditions(co.admin,plan,True)
        rehearsal.routine_runtime_privileges(co.admin,plan,runtime_database_roles(configs,plans))
        print('UPDATE_POST_SCHEMA_LIVE_VERIFIED=YES MIGRATION_REPLAY=NO',flush=True)
    sample=snapshot['sample'];extra={}
    if cfg is not None:sample,extra['fly_retained_sample']=act.fly_workload_sample(sample)
    if pending:
        counts,proof=act.pending_workload_evidence(sample,pending);extra['pending_publication_evidence']=proof
    elif retain:
        counts,proof=act.retained_workload_evidence(sample);extra['retained_publications']=proof
    else:counts=sample
    need(set(counts)==act.COUNTS and all(type(n) is int and n>=0 for n in counts.values()),'UPDATE_WORKLOAD_SAMPLE_SCHEMA')
    adjusted=act.fly_adjusted_counts(counts,extra['fly_retained_sample']) if cfg is not None else counts
    c.receiver_check()
    if selected:
        rows=co.engine.catalog.inventory(new['HOSTS']['web'][1],new['PLATFORM_SYSTEM_ID'])
        commercial=co.engine.catalog.release_check_environment(configs[co.WEB],configs[co.WORKER],rows,new['LIVE_CATALOG_REVISION'])
        policy=(cfg or {}).get('runtime_policy')
        c.worker_check(*configs[co.WORKER],commercial_env=commercial,**({'runtime_policy':policy} if policy else {}));del commercial
    idle_sample=act.retained_aware_idle(adjusted,proof,sample['passive_pending']) if retain else act.pending_aware_idle(adjusted,pending)
    return {'platform_system_id':new['PLATFORM_SYSTEM_ID'],'migration_manifest_sha256':sha(a.canonical(expected)),'ledger':ledger,'workloads_sample':counts,'idle_sample':idle_sample,'receiver_source_parity':True,'candidate_worker_release_check':'passed' if selected else 'not-selected',**extra}


def ingress_evidence(a,c,configs,baseline):
    if a.INGRESS_NAME not in configs:return {} # historical self-test fixtures
    row,_,service=configs[a.INGRESS_NAME];enrolled=a.ingress_enrollment(service,row)
    if enrolled:
        v=a.ingress_probe(c,a.ingress_identity(row));need(v['status']=='open' and not v['uncertain'],'UPDATE_INGRESS_NOT_OPEN')
    return {'ingress_enrolled':enrolled}


# Local ledger observations, not proof of historical provider outcomes.
INGRESS_REVIEW_AREAS=('upstream','generation','payments','uploads','database','provider','publication')
# A machine-pending journal is deliberately observation-only in the existing
# supervisor. Only a well-bound journal with an explicitly released lease is
# eligible. All other Fly states (including expired/unknown leases) stay busy.
FLY_RETAINED_COUNT_SQL = """SELECT count(*) FROM public."BuildResource" r
 WHERE r.provider='zoebuild-fly-preview-v1' AND r.type::text='preview_origin'
 AND r.status='provisioning' AND r.config->'schemaVersion'='1'::jsonb
 AND r.config->>'phase'='machine-pending' AND r.config->'leaseUntil'='0'::jsonb
 AND r.config->>'hostname' ~ '^p-[a-z2-7]{2,50}-[a-f0-9]{10}[.]fly[.]dev$'
 AND r.config->>'operationId' ~ '^[a-f0-9-]{36}$'
 AND jsonb_typeof(r.config->'organizationId')='number'
 AND r.config->>'organizationId' ~ '^[1-9][0-9]{0,15}$'
 AND r.config->>'organizationSlug' ~ '^[a-z0-9][a-z0-9-]{0,62}$'
 AND r.config->>'image' ~ '^registry[.]fly[.]io/[a-z0-9][a-z0-9-]{0,62}@sha256:[a-f0-9]{64}$'
 AND r.config->>'region' ~ '^[a-z]{3}$' AND r.region=r.config->>'region'
 AND r.config->>'receiverOrigin' ~ '^https://[a-z0-9]+([.-][a-z0-9]+)+$'
 AND r."providerRef"=r.config->>'appReceiptId'
 AND r."providerRef" ~ '^[a-zA-Z0-9_-]{1,128}$'
 AND r."providerRef"<>split_part(r.config->>'hostname','.',1)
 AND jsonb_typeof(r.config->'appNumericId')='number'
 AND r.config->>'appNumericId' ~ '^[1-9][0-9]{0,15}$'
 AND (NOT (r.config ? 'lease') OR (jsonb_typeof(r.config->'lease')='string' AND r.config->>'lease' ~ '^[a-f0-9-]{36}$'))
 AND (NOT (r.config ? 'nextAt') OR (jsonb_typeof(r.config->'nextAt')='number' AND r.config->>'nextAt' ~ '^[0-9]{1,16}$'))
 AND (NOT (r.config ? 'secretVersion') OR (jsonb_typeof(r.config->'secretVersion')='number' AND r.config->>'secretVersion' ~ '^[0-9]{1,16}$'))
 AND NOT (r.config ?| ARRAY['machineId','retirementOperationId','retirementPhase','retirementAttemptedAt','retirementAbsentSince','retirementObservedAt'])
 AND r."secretRef" ~ '^zoebuild-secret:v1:[a-f0-9-]{36}$'
 AND EXISTS (SELECT 1 FROM public."BuildSecret" b WHERE b.id=substring(r."secretRef" FROM 20) AND b."buildProjectId"=r."buildProjectId")"""

FLY_CHECKPOINT_SQL = """SELECT json_build_object('count',count(*),'fingerprint',
 encode(sha256(convert_to(COALESCE(string_agg(
 encode(sha256(convert_to(jsonb_build_array(to_jsonb(r),to_jsonb(b))::text,'UTF8')),'hex'),
 '' ORDER BY r.id),''),'UTF8')),'hex'))
 FROM public."BuildResource" r LEFT JOIN public."BuildSecret" b
 ON b.id=substring(r."secretRef" FROM 20) AND b."buildProjectId"=r."buildProjectId"
 WHERE r.provider='zoebuild-fly-preview-v1'"""

# Read-only counterpart of the application's stale managed upload predicate.
# Neither release preparation nor retirement reclaims these objects or debits
# reservations. The durable journal stays in place for application recovery.
RETAINED_MANAGED_UPLOADS_SQL = """SELECT count(*) FROM public."BuildManagedBinaryUploadIntent" i
 JOIN public."BuildProject" b ON b.id=i."buildProjectId"
 JOIN public."CodeProject" c ON c.id=b."codeProjectId"
 JOIN public."PlatformResourceReservation" r ON r."userId"=i."ownerId"
   AND r.resource='build_managed_binary_bytes'::"PlatformResourceKey" AND r."operationKey"=i."assetId"
 WHERE c."ownerId"=i."ownerId" AND i.state='uploaded'
 AND i."updatedAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '15 minutes'
 AND c."currentVersion">i."plannedBaseVersion" AND r.state='settled' AND r."settledUnits"=i."byteLength"
 AND i."assetId" ~ '^asset_[0-9a-f]{32}$' AND i.sha256 ~ '^[a-f0-9]{64}$'
 AND i."objectKey"='project-media/'||i."ownerId"||'/'||i."buildProjectId"||'/'||i."assetId"||'/'||i.sha256
 AND NOT EXISTS(SELECT 1 FROM public."BuildManagedBinaryRevision" m WHERE m."buildProjectId"=i."buildProjectId"
   AND (m.manifest @> jsonb_build_object('bindings',jsonb_build_array(jsonb_build_object('assetId',i."assetId")))
     OR m.manifest @> jsonb_build_object('bindings',jsonb_build_array(jsonb_build_object('objectKey',i."objectKey")))))
 AND NOT EXISTS(SELECT 1 FROM public."BuildMediaAsset" a WHERE a."objectKey"=i."objectKey")"""

INGRESS_REVIEW_COUNTS={
    'fly': {'retained_machine_pending': FLY_RETAINED_COUNT_SQL},
    'payments': {
        'checkout_attempts': 'SELECT count(*) FROM public."ZoeBuildAiCreditCheckoutAttempt"',
        'checkout_without_session': 'SELECT count(*) FROM public."ZoeBuildAiCreditCheckoutAttempt" WHERE "stripeSessionId" IS NULL',
        'period_payments': 'SELECT count(*) FROM public."PlatformBuilderPeriodPayment"',
        'upgrade_payments': 'SELECT count(*) FROM public."PlatformBuilderUpgradePayment"',
        'payment_risk_events': 'SELECT count(*) FROM public."AiCreditPaymentRiskEvent"',
        'payment_risk_barriers': 'SELECT count(*) FROM public."PlatformBuilderPaymentRiskBarrier"',
        'builder_subscription_webhooks_unprocessed': "SELECT count(*) FROM public.\"StripeEvent\" e WHERE e.livemode AND e.status <> 'processed' AND EXISTS (SELECT 1 FROM public.\"Subscription\" s WHERE s.\"billingProduct\"='builder_ai' AND s.\"stripeSubscriptionId\"=e.\"subscriptionId\")",
    },
    'uploads': {
        'multipart_active': "SELECT count(*) FROM public.\"BuildMediaMultipartUpload\" WHERE phase NOT IN ('ready','rejected')",
        'managed_uncommitted': "SELECT count(*) FROM public.\"BuildManagedBinaryUploadIntent\" WHERE state <> 'committed'",
        'managed_retained': RETAINED_MANAGED_UPLOADS_SQL,
    },
    'publication': {'passive_pending': None}, # resolved by canonical publication classifier
    'provider': {
        'requests': 'SELECT count(*) FROM public."AiCreditProviderRequest"',
        'requests_without_receipt': 'SELECT count(*) FROM public."AiCreditProviderRequest" WHERE "receiptRecordedAt" IS NULL',
        'held_reservations': "SELECT count(*) FROM public.\"AiCreditReservation\" WHERE status='reserved'",
        'reconciliation_cases': 'SELECT count(*) FROM public."AiCreditReconciliationCase"',
    },
}
INGRESS_REVIEW_WORKLOADS={'queued_runs','running_runs','pending_publications','active_hosted_selections','checkpoints','inflight_media','inflight_deployments','inflight_fly'}

def ingress_review_sql():
    import rehearsal,cutover_coordinator as co,application_update_activation as act
    parts=["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "SET LOCAL statement_timeout='20s'", "SET LOCAL lock_timeout='3s'", rehearsal.IDENT,"SELECT current_setting('transaction_read_only')",rehearsal.LEDGER,co.WORKLOAD_SQL]
    for area,queries in INGRESS_REVIEW_COUNTS.items():
        if area=='publication':queries={'passive_pending':act.passive_pending_sql()}
        parts.append('SELECT json_build_object('+','.join("'"+k+"',("+v+")" for k,v in queries.items())+')')
    return '; '.join(parts+['ROLLBACK'])+';'

def ingress_review_database_snapshot(host,cluster,sql):
    # Self-contained fixed read-only probe; shipped via the existing SSH status transport.
    import json,os,socket,subprocess
    if os.geteuid()!=0 or socket.gethostname()!=host:raise RuntimeError('INGRESS_REVIEW_HOST_IDENTITY')
    args=['/usr/bin/docker','--host','unix:///var/run/docker.sock','exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]
    lines=subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=60).splitlines()
    if len(lines)!=4+len(INGRESS_REVIEW_COUNTS) or json.loads(lines[0])!={'db':'zoeskoul','major':17,'system_id':cluster,'primary':True} or lines[1]!='on':raise RuntimeError('INGRESS_REVIEW_DATABASE_IDENTITY_OR_OUTPUT')
    return dict(zip(('ledger','workloads',*INGRESS_REVIEW_COUNTS),map(json.loads,lines[2:])))

def ingress_review_database_proof(snapshot):
    need(isinstance(snapshot,dict) and set(snapshot)=={'ledger','workloads',*INGRESS_REVIEW_COUNTS},'INGRESS_REVIEW_DATABASE_SCHEMA')
    rows=snapshot['ledger'];need(isinstance(rows,list) and bool(rows) and all(isinstance(r,dict) and set(r)=={'name','sha','state'} and isinstance(r['name'],str) and re.fullmatch(r'[A-Za-z0-9_-]+',r['name']) and isinstance(r['sha'],str) and HEX.fullmatch(r['sha']) and r['state'] in ('applied','rolled_back','unfinished') for r in rows),'INGRESS_REVIEW_LEDGER_ROWS')
    for area,keys in [('workloads',INGRESS_REVIEW_WORKLOADS),*((a,set(q)) for a,q in INGRESS_REVIEW_COUNTS.items())]:
        v=snapshot[area];need(isinstance(v,dict) and set(v)==keys and all(type(n) is int and n>=0 for n in v.values()),'INGRESS_REVIEW_COUNTS:'+area)
    return {**{k:v for k,v in snapshot.items() if k!='ledger'},'database':{'ledger_sha256':sha(canonical(sorted(rows,key=lambda r:(r['name'],r['sha'],r['state'])))),'applied':sum(r['state']=='applied' for r in rows)}}

def ingress_review_blockers(proof):
    from application_update_activation import fly_adjusted_counts
    counts=fly_adjusted_counts(proof['workloads'],proof['fly']['retained_machine_pending'])
    passive=proof['publication']['passive_pending'];retained=proof['uploads']['managed_retained']
    need(type(passive) is int and 0<=passive<=counts['pending_publications'] and type(retained) is int and 0<=retained<=proof['uploads']['managed_uncommitted'],'INGRESS_REVIEW_RETAINED_COUNT')
    counts=dict(counts,pending_publications=counts['pending_publications']-passive)
    uploads=dict(proof['uploads'],managed_uncommitted=proof['uploads']['managed_uncommitted']-retained)
    return {**{k:v for k,v in counts.items() if k not in ('active_hosted_selections','checkpoints') and v},**{k:v for area,keys in [('payments',('checkout_without_session','builder_subscription_webhooks_unprocessed')),('uploads',('multipart_active','managed_uncommitted')),('provider',('held_reservations',))] for k in keys if (v:=(uploads if area=='uploads' else proof[area])[k])}}

def ingress_review_references(evidence):
    # The whole snapshot is retained and bound in the root-owned retirement journal.
    pin=sha(canonical(evidence));return {area:'sha256:'+pin+':'+area for area in INGRESS_REVIEW_AREAS}

def validate_auto_ingress_evidence(request):
    e=request['auto_evidence'];r=request['review']
    need(isinstance(e,dict) and set(e)=={'schema','stage_sha256','baseline_revision','observed_at','upstream','database_proof','historical_outcome','external_provider_outcomes_verified'} and e['schema']==1 and e['stage_sha256']==request['stage_sha256'] and isinstance(e['baseline_revision'],str) and REV.fullmatch(e['baseline_revision']) and e['historical_outcome']=='unknown' and e['external_provider_outcomes_verified'] is False,'INGRESS_AUTO_REVIEW_SCOPE')
    from datetime import datetime,timezone
    at=datetime.fromisoformat(e['observed_at']);need(at.tzinfo is not None and -30<=(datetime.now(timezone.utc)-at).total_seconds()<=600,'INGRESS_AUTO_REVIEW_EXPIRED')
    u=e['upstream'];need(isinstance(u,dict) and set(u)=={'admission','diagnostics','history'},'INGRESS_AUTO_REVIEW_TRANSPORT_SCHEMA')
    a=u['admission'];d=u['diagnostics'];h=u['history']
    need(a['container_id']==d['container_id']==r['container_id'] and a['image_id']==d['image_id']==r['image_id'] and a['restart_count']==r['restart_count'] and a['enrolled'] is True and a['admission']['status']=='open' and a['admission']['uncertain'] is True and a['prepare_gate_ready'] is False,'INGRESS_AUTO_REVIEW_TRANSPORT_IDENTITY')
    need(d['historical_outcome']=='unknown' and d['retirement_authorized'] is False and len(d['samples'])==3 and all(type(x['fd_set_stable']) is bool and x['admission_before']['status']==x['admission_after']['status']=='open' and x['admission_before']['uncertain'] is x['admission_after']['uncertain'] is True for x in d['samples']),'INGRESS_AUTO_REVIEW_TRANSPORT_UNAVAILABLE')
    need(isinstance(h,list) and all(x['status'] in ('passed','aborted-before-stop') for x in h),'INGRESS_AUTO_REVIEW_HISTORY')
    p=e['database_proof'];need(isinstance(p,dict) and set(p)=={'database','workloads',*INGRESS_REVIEW_COUNTS} and set(p['database'])=={'ledger_sha256','applied'} and HEX.fullmatch(p['database']['ledger_sha256']) and type(p['database']['applied']) is int and p['database']['applied']>0,'INGRESS_AUTO_REVIEW_DATABASE_PROOF')
    for area,keys in [('workloads',INGRESS_REVIEW_WORKLOADS),*((a,set(q)) for a,q in INGRESS_REVIEW_COUNTS.items())]:
        need(set(p[area])==keys and all(type(n) is int and n>=0 for n in p[area].values()),'INGRESS_AUTO_REVIEW_COUNTS')
    need(not ingress_review_blockers(p),'INGRESS_AUTO_REVIEW_ACTIVE_OR_UNRESOLVED_LOCAL_WORK')
    need(r['authority_evidence']==ingress_review_references(e),'INGRESS_AUTO_REVIEW_HASH_BINDING')
    return e

def validate_ingress_retirement(cfg,request):
    import activation as a
    policy=cfg.get('runtime_policy',{})
    coordinated=policy.get('coordinated_release') is True
    legacy=cfg.get('runner') is None and set(policy) in ({'ingress_signer_image'},{'ingress_signer_image','ingress_maintenance_progress'})
    # Reuse the exact coordinated stage, including its media and domain
    # mounts. This widens review input, not the mutation scope: Web signer
    # only, no schema work, and always an automatic local-ledger review.
    if coordinated:
        need(cfg==stage_arguments(cfg['release'],cfg['app'],cfg['runner'],policy=policy) and isinstance(request,dict) and 'auto_evidence' in request,'INGRESS_RETIREMENT_COORDINATED_SCOPE')
    need(cfg.get('app') is not None and not cfg.get('hosting_plan') and (legacy or coordinated),'INGRESS_RETIREMENT_COMPONENT_SCOPE')
    need(isinstance(request,dict) and set(request) in ({'stage_sha256','review'},{'stage_sha256','review','auto_evidence'}) and isinstance(request['stage_sha256'],str) and HEX.fullmatch(request['stage_sha256']),'INGRESS_RETIREMENT_STAGE_PIN')
    r=request['review'];keys={'schema','container_id','image_id','restart_count','incident_reference','reviewed_by','disposition','historical_outcome','authority_evidence'}
    need(isinstance(r,dict) and set(r)==keys and type(r['schema']) is int and r['schema']==1 and isinstance(r['container_id'],str) and HEX.fullmatch(r['container_id']) and isinstance(r['image_id'],str) and re.fullmatch('sha256:[a-f0-9]{64}',r['image_id']) and type(r['restart_count']) is int and r['restart_count']>=0,'INGRESS_RETIREMENT_REVIEW_IDENTITY')
    need(r['historical_outcome']=='unknown' and r['disposition']=='retire-transport-only-preserve-unknown-no-replay','INGRESS_RETIREMENT_DISPOSITION')
    ref=lambda v:isinstance(v,str) and re.fullmatch(r'[A-Za-z0-9_.:/-]{4,160}',v) and v.lower() not in ('none','unknown','pending','placeholder','pass','reviewed','todo')
    need(ref(r['incident_reference']) and ref(r['reviewed_by']),'INGRESS_RETIREMENT_REVIEW_REFERENCE')
    e=r['authority_evidence'];need(isinstance(e,dict) and set(e)=={'upstream','generation','payments','uploads','database','provider','publication'} and all(ref(v) for v in e.values()),'INGRESS_RETIREMENT_AUTHORITY_REVIEW_REQUIRED')
    # The references are a human review, NOT cryptographic proof of an old
    # HTTP outcome. The actual operation below never stops an upstream service.
    if 'auto_evidence' in request:validate_auto_ingress_evidence(request)
    return r


def ingress_retirement_zero(a,c,identity,closed):
    v=a.ingress_probe(c,identity)
    need(v=={'status':'closed' if closed else 'open','inFlight':0,'uncertain':True,'drained':False},'INGRESS_RETIREMENT_EXACT_UNCERTAIN_ZERO_REQUIRED')
    return v


def retire_ingress_transaction(a,c,co,engine,new,doc,review,stage_pin,tool,d,drain_timeout=90,auto_evidence=None,review_database=None):
    import time,application_update_activation as act
    svc=co.service(doc,a.INGRESS_NAME);name=a.INGRESS_NAME
    old=c.inspect(c.D,'container',name);identity=a.ingress_identity(old)
    need((identity[0],identity[1],identity[3])==(review['container_id'],review['image_id'],review['restart_count']) and svc['old_container_id']==identity[0] and svc['old_image_id']==identity[1] and svc['candidate_image_id']!=identity[1],'INGRESS_RETIREMENT_PREDECESSOR_DRIFT')
    need(a.ingress_enrolled(old) and act.routine_healthy(old),'INGRESS_RETIREMENT_PREDECESSOR_HEALTH')
    policy=old['HostConfig']['RestartPolicy'];need(policy['Name'] in ('','no','always','unless-stopped','on-failure') and type(policy['MaximumRetryCount']) is int,'INGRESS_RETIREMENT_RESTART_POLICY')
    import release_retained_policy as retained
    transition=None
    if doc.get('release',{}).get('release')==retained.RECOVERED_SUCCESSOR_REV and old['Image']==retained.RECOVERED_SIGNER.split('@')[1]:
        need(svc['candidate_image']==retained.RECOVERED_SUCCESSOR_SIGNER and auto_evidence is not None,'RECONCILIATION_SIGNER_SUCCESSOR_SCOPE')
        transition={'prior_live_sha256':retained.ingress_reconciliation_start(engine.BASE),'old_config_sha256':old['Config']['Labels']['com.docker.compose.config-hash'],'restart_policy':copy.deepcopy(policy)}
    initial=a.ingress_probe(c,identity)
    need(initial['status']=='open' and initial['uncertain'] is True,'INGRESS_RETIREMENT_OPEN_UNCERTAIN_REQUIRED')
    need(type(drain_timeout) is int and 0<=drain_timeout<=180,'INGRESS_RETIREMENT_WAIT_BOUND')
    co.ops.verify_files(c,doc);co.ops.exact_service(c,doc,svc,'candidate')
    inventory=c.snapshot(c.D);others={k:v for k,v in inventory.items() if k!=identity[0]}
    # Preserve unknown historical outcome and each verified pre-stop abort.
    # Only an exact original-process reopen permits another attempt.
    overlays=d/'overlays';prior=[]
    if os.path.lexists(d):
        a.safe_root(d,True);a.safe_root(d/'journal.json');a.safe_root(overlays,True)
        previous=engine.read(d/'journal.json')
        need(a.ingress_retirement_aborted(previous) and previous['old_identity']==list(identity) and not any(overlays.iterdir()),'INGRESS_RETIREMENT_EXISTING_ATTEMPT_REVIEW_REQUIRED')
        prior=previous.get('prior_attempts',[])
        need(isinstance(prior,list) and len(prior)<20 and all(isinstance(x,dict) and a.ingress_retirement_aborted(x) and x['old_identity']==list(identity) for x in prior),'INGRESS_RETIREMENT_PRIOR_ATTEMPT_UNPROVED')
        prior=[*prior,{k:v for k,v in previous.items() if k!='prior_attempts'}]
    else:
        d.mkdir(mode=0o700);a.safe_root(d,True);a.ingress_sync(d.parent)
        overlays.mkdir(mode=0o700);a.ingress_sync(d)
    state={'schema':1,'status':'running','review':review,'old_identity':list(identity),'candidate_image':svc['candidate_image'],'stage_sha256':stage_pin,'tool_sha256':tool,'events':[],'historical_outcome':'unknown','prior_attempts':prior}
    if auto_evidence is not None:state['auto_evidence']=auto_evidence
    path=d/'journal.json';engine.atomic(path,state)
    def record(event,details=None):
        state['events'].append({'time':engine.now(),'event':event,'details':details or {}});engine.atomic(path,state)
        print('INGRESS_RETIREMENT_EVENT='+event,flush=True)
    def guard(require_zero=True):
        co.ops.verify_files(c,doc)
        row=c.inspect(c.D,'container',name)
        need({k:v for k,v in c.snapshot(c.D).items() if k!=row['Id']}==others,'INGRESS_RETIREMENT_UNRELATED_PROCESS_CHANGED')
        need(a.ingress_dir(),'INGRESS_RETIREMENT_MARKER_OPEN')
        if not require_zero:need(a.ingress_identity(row)==identity and act.routine_healthy(row) and row['HostConfig']['RestartPolicy']==policy,'INGRESS_RETIREMENT_WAIT_PREDECESSOR_DRIFT')
        if row['Id']==identity[0] and row['State']['Running']:
            if require_zero:ingress_retirement_zero(a,c,identity,True)
            else:
                v=a.ingress_probe(c,identity)
                need(v['status']=='closed' and v['uncertain'] is True,'INGRESS_RETIREMENT_WAIT_GATE')
        elif row['Id']==identity[0]:need(a.ingress_identity(row)==identity and co.stopped(row) and not row['State'].get('OOMKilled',False),'INGRESS_RETIREMENT_OLD_STOP_UNPROVED')
        else:need(row['Image']==svc['candidate_image_id'] and co.ops.service_labels(row,svc),'INGRESS_RETIREMENT_CANDIDATE_DRIFT')
    opening=False
    try:
        record('historical-review-recorded',{'outcome':'unknown','review_sha256':sha(canonical(review))})
        a.ingress_close(record)
        record('historical-transport-wait',{'timeout_seconds':drain_timeout})
        deadline=time.monotonic()+drain_timeout
        samples=[]
        while True:
            guard(False);v=a.ingress_probe(c,identity)
            need(v['status']=='closed' and v['uncertain'] is True,'INGRESS_RETIREMENT_WAIT_GATE')
            if v['inFlight']==0:
                tcp=a.ingress_socket_sample(c,identity)
                after=a.ingress_probe(c,identity)
                need(after['status']=='closed' and after['uncertain'] is True,'INGRESS_RETIREMENT_WAIT_GATE')
                if after['inFlight']==0 and tcp['fd_set_stable'] is True and not tcp['socket_counts']['upstream_3004']:
                    samples.append(tcp)
                else:samples.clear()
            else:samples.clear()
            if len(samples)==3 and time.monotonic()<=deadline:
                drift=False
                if review_database is not None:
                    try:drift=review_database() is not True
                    except Exception:drift=True
                if not drift:break
                event='historical-transport-review-drift'
            elif time.monotonic()>=deadline:
                event='historical-transport-timeout'
            else:
                time.sleep(1);continue
            if event:
                record(event,{'inFlight':v['inFlight']})
                a.ingress_abort_retirement(c,identity,lambda:guard(False),record)
                state.update(status='aborted-before-stop',finished=engine.now());engine.atomic(path,state)
                print('INGRESS_RETIREMENT=ABORTED_BEFORE_STOP',flush=True)
                return False
        # Not drained: the old uncertainty must remain true. This is only
        # transport quiescence after admission closure, not application drain.
        for i in range(3):
            guard();ingress_retirement_zero(a,c,identity,True)
            if i<2:time.sleep(1)
        record('historical-transport-quiescent',{'id':identity[0],'samples':3,'socket_samples':samples,'drained':False,'historical_outcome':'unknown'})
        guard();co.stop_old(new,name,record);guard()
        record('historical-proxy-stopped',{'id':identity[0],'historical_outcome':'unknown'})
        cid=co.ops.recreate_stopped(c,doc,svc,overlays,'candidate',guard,record)
        co.ops.start_prepared(c,doc,svc,cid,'candidate',guard,record)
        row=c.inspect(c.D,'container',name);candidate=a.ingress_identity(row)
        need(row['Id']==cid and cid!=identity[0] and row['Image']==svc['candidate_image_id'] and act.routine_healthy(row) and a.ingress_probe(c,candidate)['drained'],'INGRESS_RETIREMENT_CANDIDATE_HEALTH')
        act.routine_policy(co,c,row,policy,record)
        def reopen_guard():
            guard();engine.health('web')
            r=c.inspect(c.D,'container',name)
            need(a.ingress_identity(r)==candidate and r['HostConfig']['RestartPolicy']==policy and a.ingress_probe(c,candidate)['drained'],'INGRESS_RETIREMENT_CANDIDATE_FENCE')
            verified=copy.deepcopy(new);verified['SERVICES'][name].update(id=cid,image_id=r['Image'],compose_config_files=','.join(svc['compose_files']+[str(overlays/(name+'-candidate.json'))]))
            c.configure(verified)
            try:c.checked_config(name)
            finally:c.configure(new)
        opening=True;a.ingress_open(c,candidate,reopen_guard,record)
        # Never use a historical uncertain process for a normal drain receipt.
        if transition is not None:
            after=c.inspect(c.D,'container',name);need(a.ingress_identity(after)==candidate and act.routine_healthy(after) and after['HostConfig']['RestartPolicy']==policy,'RECONCILIATION_SIGNER_SUCCESSOR_DRIFT')
            new_hash=after['Config']['Labels']['com.docker.compose.config-hash'];need(HEX.fullmatch(new_hash),'RECONCILIATION_SIGNER_SUCCESSOR_CONFIG')
            state['recovered_baseline_transition']={**transition,'new_config_sha256':new_hash}
        state.update(status='passed',candidate_identity=list(candidate),finished=engine.now());engine.atomic(path,state)
        print('INGRESS_RETIREMENT_SHA256='+sha(canonical(state)),flush=True)
        print('INGRESS_RETIREMENT=PASS',flush=True)
        return True
    except BaseException as e:
        if opening:
            try:
                need(a.ingress_identity(c.inspect(c.D,'container',name))==candidate,'INGRESS_RETIREMENT_CANDIDATE_DRIFT')
                if not a.ingress_dir():a.ingress_close(record)
            except BaseException:
                print('INGRESS_RETIREMENT_FENCE_OUTCOME_REVIEW_REQUIRED',flush=True)
        state.update(status='blocked',error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(e)) else type(e).__name__,finished=engine.now());engine.atomic(path,state);raise


def retire_ingress_host(role,m,cfg,tool,request):
    import socket
    import deploy as engine,checks as c,activation as a,cutover_coordinator as co,application_update_activation as act
    need(os.geteuid()==0 and role=='web' and socket.gethostname()==m['HOSTS']['web'][1] and HEX.fullmatch(tool),'INGRESS_RETIREMENT_HOST_IDENTITY')
    need(cfg==stage_arguments(cfg['release'],cfg['app'],cfg['runner'],cfg.get('migration_plan'),cfg.get('runtime_policy'),cfg.get('hosting_plan')),'INGRESS_RETIREMENT_ARGUMENT_SCOPE')
    review=validate_ingress_retirement(cfg,request);a.safe_root(engine.BASE,True);fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        stage=read_stage(engine,a,m,cfg,'web',request['stage_sha256']);new=copy.deepcopy(m);new['SHA']=cfg['release'];new['IMAGES']['app']=cfg['app'];configure_signer(a,new,cfg,'web');c.configure(new);engine.health('web')
        hashes=c.routine_config_hashes(m,'web');refresh_services(c,m,new,'web',[a.INGRESS_NAME],hashes);c.configure(new)
        for file,pin in stage['config_sha256'].items():need(c.file_digest(P(file))==pin,'INGRESS_RETIREMENT_STAGE_CONFIGURATION_DRIFT')
        with tempfile.TemporaryDirectory(prefix='zb-ingress-retirement-') as tmp:
            signer=plan_service(a,c,new,cfg,'web',a.INGRESS_NAME,P(tmp),True)
        need(signer==co.service(stage,a.INGRESS_NAME),'INGRESS_RETIREMENT_STAGE_SERVICE_DRIFT')
        policy=cfg.get('runtime_policy')
        if policy.get('coordinated_release'):
            a.ingress_image_probe(c,signer['candidate_image'],progress=a.ingress_progress_requested(policy),cloudflare_preview=a.preview_edge_requested(policy))
        else:a.ingress_image_probe(c,signer['candidate_image'])
        act.routine_assert_no_other(engine,engine.BASE/'ingress-retirement')
        parent=engine.BASE/'ingress-retirement';parent.mkdir(mode=0o700,exist_ok=True);a.safe_root(parent,True)
        # Refuse a second attempt after an interrupted/ambiguous operation,
        # even when the operator supplies a different review or stage pin.
        a.ingress_retirement_history_guard(parent)
        evidence=request.get('auto_evidence')
        def database_matches():
            actual=ingress_review_database_proof(ingress_review_database_snapshot(m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],ingress_review_sql()))
            return actual==evidence['database_proof'] and not ingress_review_blockers(actual)
        if evidence is not None:
            validate_auto_ingress_evidence(request)
            need(database_matches(),'INGRESS_AUTO_REVIEW_DATABASE_DRIFT')
            print('INGRESS_AUTO_REVIEW_LIVE_PARITY=PASS',flush=True)
        doc={**stage,'services':[signer]};need(retire_ingress_transaction(a,c,co,engine,new,doc,review,request['stage_sha256'],tool,parent/review['container_id'],auto_evidence=evidence,review_database=database_matches if evidence is not None else None),'INGRESS_RETIREMENT_WAIT_OR_REVIEW_DRIFT_ORIGINAL_REOPENED')
    finally:os.close(fd)


def prepare_infra(c,a,co,new,selected,plans,work,cfg=None):
    import runner_admission as admission
    svc=plans[0];row=c.inspect(c.D,'container',svc['name']);path=admission.old_path(row)
    marker=admission.old_marker(path);need(path==admission.HOST and marker is not None,'UPDATE_CANONICAL_ADMISSION_NOT_OPEN')
    idle=admission.old_snapshot(c,row,True)
    user,executor=a.rootless(c,'zoebuild-exec');verify_executor_socket(user)
    before=c.snapshot(executor)
    if selected:
        for mode in ('rollback','candidate'):
            co.ops.exact_service(c,{'services':plans,**({'release':cfg} if cfg else {})},svc,mode)
            co.rehearse_image(work,svc,mode)
    need(c.snapshot(executor)==before and admission.old_marker(path)==marker,'UPDATE_EXECUTOR_OR_ADMISSION_CHANGED')
    admission.probe(c,dict(svc,candidate_image_id=svc['old_image_id']),row['Id'],True)
    return {'rootless_uid':user.pw_uid,'executor_container_count_sample':len(before),'runner_idle_sample':idle,'admission_open':True,'isolated_admission_lifecycle_rehearsal':'passed' if selected else 'not-selected'}


def prepare_host(role,m,cfg,tool,pins):
    import socket
    import deploy as engine,checks as c,activation as a,cutover_coordinator as co,runner_admission as admission
    need(os.geteuid()==0 and role in ('web','infra') and socket.gethostname()==m['HOSTS'][role][1] and HEX.fullmatch(tool),'UPDATE_HOST_IDENTITY')
    need(cfg==stage_arguments(cfg['release'],cfg['app'],cfg['runner'],cfg.get('migration_plan'),cfg.get('runtime_policy'),cfg.get('hosting_plan'),cfg.get('post_schema_plan')),'UPDATE_ARGUMENT_SCOPE');validate_stage_pins(cfg,pins)
    key='app' if role=='web' else 'runner';selected=cfg[key] is not None
    names=planned_names(a,cfg,role)
    a.safe_root(engine.BASE,True);fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        if role=='web':a.ingress_retirement_history_guard(engine.BASE/'ingress-retirement')
        staged=read_stage(engine,a,m,cfg,role,pins[role]) if selected else None
        new=copy.deepcopy(m);ref,rev=(cfg[key],cfg['release']) if selected else component_reference(c,names,key)
        new['SHA']=rev;new['IMAGES'][key]=ref;configure_signer(a,new,cfg,role);c.configure(new);engine.health(role);c.verify_shared_web_maintenance_mount(m,role);before=c.snapshot(c.D)
        hashes=c.routine_config_hashes(m,role);refresh_services(c,m,new,role,names,hashes);c.configure(new)
        # Preparation never pulls: staged and rollback images must already exist.
        need(c.valid_image(c.inspect(c.D,'image',ref),ref),'UPDATE_PREPARED_IMAGE_IDENTITY')
        with tempfile.TemporaryDirectory(prefix='zb-update-prepare-',dir=engine.BASE) as tmp:
            work=P(tmp).resolve();plans=[plan_service(a,c,new,cfg,role,name,work,selected) for name in names]
            retained={}
            if role=='web':
                retained.update(schema_contract(c,a,cfg,ref,plans))
                shared=shared_web_plan(c,a,new,cfg,work,hashes)
                if shared is not None:retained['shared_web_candidate']=shared
                capability_continuity(c,a,m,cfg,ref,plans)
                for name in m['WEB_NAMES']:
                    if name not in names:
                        row=c.inspect(c.D,'container',name);retained[name]={'id':row['Id'],'image_id':row['Image']}
                        if name==a.INGRESS_NAME:a.verify_retained_ingress(c,cfg.get('runtime_policy'),row)
            else:
                user,_=a.rootless(c,'zoebuild-exec');retained['rootless_uid']=user.pw_uid
            if staged:compare_stage(staged,plans,hashes,retained)
            # Full runtime identities are needed later even for components not
            # being rebuilt. Retained receiver/signer may have appended layers.
            all_names=m['WEB_NAMES'] if role=='web' else m['INFRA_NAMES']
            compose_names=[n for n in all_names if n in m['SERVICES'] and n not in names]
            refresh_services(c,m,new,role,compose_names,hashes);c.configure(new)
            configs={n:c.checked_config(n) for n in (*names,*compose_names)}
            baseline={}
            for name in all_names:
                row=c.inspect(c.D,'container',name)
                policy=row['HostConfig']['RestartPolicy'];need(policy['Name'] in ('','no','always','unless-stopped','on-failure') and type(policy['MaximumRetryCount']) is int and policy['MaximumRetryCount']>=0,'UPDATE_RESTART_POLICY:'+name)
                baseline[name]={'id':row['Id'],'image_id':row['Image'],'started_at':row['State']['StartedAt'],'restart_count':row['RestartCount'],'restart_policy':policy,'compose':new['SERVICES'].get(name)}
                if name in retained:need(retained[name]=={'id':row['Id'],'image_id':row['Image']},'UPDATE_RETAINED_IDENTITY_CHANGED:'+name)
            evidence=prepare_web(c,a,co,new,selected,configs,plans,cfg) if role=='web' else prepare_infra(c,a,co,new,selected,plans,work,**({'cfg':cfg} if a.preview_runner_environment(cfg.get('runtime_policy')) else {}))
            if role=='web':
                evidence.update(ingress_evidence(a,c,configs,baseline))
                if a.retained_ingress_ref(cfg.get('runtime_policy')):need(evidence.get('ingress_enrolled') is True and a.INGRESS_NAME in retained,'UPDATE_RETAINED_INGRESS_NOT_ENROLLED')
                if 'retained_publications' in evidence and a.renewal_handoff_settings(cfg.get('runtime_policy')):
                    import renewal_coordinator as renewal,application_update_activation as act
                    evidence.update(renewal.retained_web_preparation(new,cfg,{'baseline':baseline},act.retained_active(evidence['retained_publications'])))
            if role=='infra' and not cfg.get('hosting_plan'):
                import renewal_coordinator as renewal
                evidence.update(renewal.infra_preparation(c,new,cfg))
            if cfg.get('runtime_policy',{}).get('hosted_renewal') and cfg.get('runner'):
                # This combined upgrade is limited to already independent
                # paired renewal; no first enrollment or owner/ACL migration.
                if role=='infra':need(evidence.get('renewal_retained_infra') is True and 'gateway_transition_preflight' not in evidence,'UPDATE_COMBINED_RENEWAL_NOT_RETAINED')
                else:need(evidence.get('renewal_retained_web',{}).get('domain_mode')=='paired','UPDATE_COMBINED_RENEWAL_NOT_PAIRED')
            if role=='web' and cfg.get('migration_plan'):
                import rehearsal
                # Rehearse before maintenance; never apply to the live database here.
                roles=runtime_database_roles(configs,plans);co.routine_migration_authority(new,cfg['migration_plan'],roles)
                evidence['runtime_database_roles']=roles
                evidence['migration_rehearsal']=rehearsal.routine_rehearse(engine,c,co,new,cfg,evidence,retained)
            if role=='infra' and cfg.get('hosting_plan'):
                import hosting_upgrade as hosting
                evidence['hosting_plan']=hosting.prepare_admitted_plan(c,m,HERE/'hosting.tar.gz',cfg['hosting_plan'])
            need(all(c.file_digest(P(path))==h for path,h in hashes.items()) and c.snapshot(c.D)==before,'UPDATE_PREPARED_BASELINE_CHANGED')
        proof={'schema':1,'kind':'routine-update-preparation','role':role,'host':m['HOSTS'][role][1],'baseline_manifest_sha256':sha(a.canonical(m)),'release':cfg,'stage_pins':pins,'tool_sha256':tool,'component_selected':selected,'services':plans,'config_sha256':hashes,'baseline':baseline,'retained':retained,'evidence':evidence,'activation_authorized':False}
        d=engine.BASE/'update-prepared'
        if not d.exists():d.mkdir(mode=0o700)
        a.safe_root(d,True);pin=sha(a.canonical(proof));path=d/(pin+'.json')
        if path.exists():a.safe_root(path);need(engine.read(path)==proof,'UPDATE_PREPARED_RECEIPT_DRIFT')
        else:engine.atomic(path,proof)
        print('UPDATE_PREPARE_EVIDENCE='+json.dumps(evidence,sort_keys=True),flush=True)
        print('UPDATE_PREPARE_SHA256='+pin,flush=True);print('UPDATE_PREPARE_ROLE=PASS '+role,flush=True)
    finally:os.close(fd)


def ingress_retirement_selftest():
    import contextlib,io,stat,types
    from unittest.mock import patch
    import activation as a,deploy as engine,application_update_activation as act
    signer='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'c'*64
    cfg=stage_arguments('a'*40,'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64,None,policy={'ingress_signer_image':signer})
    name=a.INGRESS_NAME;old_id='d'*64;old_image='sha256:'+'e'*64;candidate_id='f'*64;candidate_image='sha256:'+'c'*64
    review={'schema':1,'container_id':old_id,'image_id':old_image,'restart_count':0,'incident_reference':'fixture-incident-1','reviewed_by':'fixture-owner','disposition':'retire-transport-only-preserve-unknown-no-replay','historical_outcome':'unknown','authority_evidence':{k:'fixture-review-'+k for k in ('upstream','generation','payments','uploads','database','provider','publication')}}
    req={'stage_sha256':'a'*64,'review':review};assert validate_ingress_retirement(cfg,req)==review
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError):return
        raise AssertionError('INGRESS_RETIREMENT_EXPECTED_REJECTION')
    for bad in (dict(review,historical_outcome='completed'),dict(review,container_id='wrong'),dict(review,restart_count=True),dict(review,authority_evidence={}),dict(review,authority_evidence={**review['authority_evidence'],'payments':'pending'}),dict(review,disposition='reset')):
        reject(lambda:validate_ingress_retirement(cfg,dict(req,review=bad)))
    reject(lambda:validate_ingress_retirement(dict(cfg,runner='bad'),req))
    reject(lambda:validate_ingress_retirement(dict(cfg,runtime_policy={**cfg['runtime_policy'],'custom_domains':True}),req))
    svc={'name':name,'old_container_id':old_id,'old_image_id':old_image,'candidate_image_id':candidate_image,'candidate_image':signer,'compose_files':['/fixture/base.json']}
    doc={'services':[svc]};new={'SERVICES':{name:{}}}
    for fail in (None,'converges','inflight','socket-churn','upstream-open','review-drift','uncertainty-lost','unrelated','stop','create','start','candidate-drift','reopen'):
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            parent=P(tmp);d=parent/old_id;gate={'closed':False,'probes':0};calls=[];other={'other':('image','start',True,0)};policy={'Name':'unless-stopped','MaximumRetryCount':0}
            # The production validator requires uid 0. Local self-tests also run
            # as the unprivileged Mac/Linux operator, never with sudo. Adapt
            # only the mocked host's private fixture tree, keeping type, mode,
            # symlink and owner checks and the real production guard unchanged.
            real_safe_root=a.safe_root;fixture_uid=os.geteuid()
            def fixture_safe_root(path,directory=False):
                path=P(path)
                need(path==parent or parent in path.parents,'INGRESS_RETIREMENT_FIXTURE_PATH_SCOPE')
                st=path.lstat()
                need(not path.is_symlink() and (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)) and st.st_uid==fixture_uid and not st.st_mode&0o077,'UNSAFE_PREPARED_RUN_PATH')
                if fixture_uid==0:real_safe_root(path,directory)
            if fixture_uid!=0:reject(lambda:real_safe_root(parent,True))
            fixture_safe_root(parent,True)
            bad=parent/'unsafe-fixture';bad.mkdir(mode=0o755);bad.chmod(0o755)
            reject(lambda:fixture_safe_root(bad,True));bad.rmdir()
            bad.symlink_to(parent,target_is_directory=True)
            reject(lambda:fixture_safe_root(bad,True));bad.unlink()
            stack.enter_context(patch.object(a,'safe_root',fixture_safe_root))
            row={'Id':old_id,'Image':old_image,'RestartCount':0,'State':{'Running':True,'StartedAt':'original','Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':policy}}
            def snapshot(*args):return {**other,row['Id']:(row['Image'],row['State']['StartedAt'],row['State']['Running'],0)}
            c=types.SimpleNamespace(D=['docker'],inspect=lambda *args:row,snapshot=snapshot,configure=lambda *args:None,checked_config=lambda *args:None)
            def probe(c,identity):
                assert a.ingress_identity(row)==identity
                uncertain=row['Id']==old_id and not (fail=='uncertainty-lost' and gate['closed'])
                gate['probes']+=1
                inflight=int(row['Id']==old_id and (fail=='inflight' or (fail=='converges' and gate['probes']<3)))
                return {'status':'closed' if gate['closed'] else 'open','uncertain':uncertain,'inFlight':inflight,'drained':gate['closed'] and not uncertain and not inflight}
            def socket_sample(c,identity):
                assert gate['closed'] and a.ingress_identity(row)==identity
                return {'fd_set_stable':fail!='socket-churn','socket_counts':{'upstream_3004':{'established':1} if fail=='upstream-open' else {},'ingress_8090':{},'other':{}}}
            def close(rec):
                rec('ingress-close-intent',{'previously_closed':gate['closed']});gate['closed']=True
                if fail=='unrelated':other['other']=('image','changed',True,0)
            def stop(m,n,rec):
                assert n==name and gate['closed'];calls.append('stop')
                if fail=='stop':raise RuntimeError('FIXTURE_STOP_UNKNOWN')
                row['State']['Running']=False;row['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0}
            def recreate(c,doc,svc,overlays,mode,guard,rec):
                guard();calls.append('create')
                if fail=='create':raise RuntimeError('FIXTURE_CREATE_UNKNOWN')
                row.update(Id=candidate_id,Image=candidate_image);return candidate_id
            def start(c,doc,svc,cid,mode,guard,rec):
                guard();calls.append('start')
                if fail=='start':raise RuntimeError('FIXTURE_START_UNKNOWN')
                row['State'].update(Running=True,StartedAt='candidate')
                if fail=='candidate-drift':row['Image']='other'
            def open_gate(c,identity,guard,rec):
                guard();calls.append('open')
                if fail=='reopen':raise RuntimeError('FIXTURE_REOPEN_UNKNOWN')
                gate['closed']=False
            def abort_gate(c,identity,guard,rec):
                guard();rec('historical-retirement-abort-open-intent',{'id':identity[0]});guard();gate['closed']=False;rec('historical-retirement-abort-open-verified',{'id':identity[0],'uncertain':True})
            ops=types.SimpleNamespace(verify_files=lambda *args:None,exact_service=lambda *args:None,service_labels=lambda *args:True,recreate_stopped=recreate,start_prepared=start)
            co=types.SimpleNamespace(service=lambda doc,n:svc,ops=ops,stop_old=stop,stopped=lambda r:not r['State']['Running'])
            for k,v in {'ingress_enrolled':lambda *args:True,'ingress_probe':probe,'ingress_socket_sample':socket_sample,'ingress_dir':lambda:gate['closed'],'ingress_close':close,'ingress_open':open_gate,'ingress_abort_retirement':abort_gate}.items():stack.enter_context(patch.object(a,k,v))
            stack.enter_context(patch.object(act,'routine_policy',side_effect=lambda co,c,r,p,record:r['HostConfig'].update(RestartPolicy=p)))
            stack.enter_context(patch.object(engine,'health'));stack.enter_context(patch('time.sleep'));stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            run=lambda:retire_ingress_transaction(a,c,co,engine,new,doc,review,req['stage_sha256'],'b'*64,d,drain_timeout=0 if fail in ('inflight','socket-churn','upstream-open') else 90,review_database=lambda:fail!='review-drift')
            if fail in ('inflight','socket-churn','upstream-open','review-drift'):
                assert run() is False and not gate['closed'] and not calls
                result=engine.read(d/'journal.json');assert a.ingress_retirement_aborted(result);a.ingress_retirement_history_guard(parent)
                assert run() is False and len(engine.read(d/'journal.json')['prior_attempts'])==1
            elif fail and fail!='converges':
                reject(run);assert gate['closed'] and engine.read(d/'journal.json')['status']=='blocked'
                reject(lambda:a.ingress_retirement_history_guard(parent))
                if fail in ('inflight','uncertainty-lost','unrelated'):assert not calls
                if fail!='reopen':assert 'open' not in calls
            else:
                run();result=engine.read(d/'journal.json');assert result['status']=='passed' and result['historical_outcome']=='unknown' and not gate['closed'] and calls==['stop','create','start','open'];assert not any(e['event']=='ingress-drained' for e in result['events']);a.ingress_retirement_history_guard(parent);reject(run)
    print('HISTORICAL_INGRESS_RETIREMENT_SELF_TEST=PASS (exact review scope, fence-before-wait, timeout reopen and retry, upstream identity preserved, fault paths, no historical drain claim; mocked hosts)')


def stage_selftest():
    import contextlib, io, socket, types
    from unittest.mock import patch
    import deploy as engine,checks as c,activation as a,runner_admission as admission
    rev='a'*40;app='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64;runner='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'c'*64
    cfg=stage_arguments(rev,app,runner,policy={'project_thumbnails':True})
    def simulate(role,failure=None):
        key='app' if role=='web' else 'runner';names=tuple(n for n,k in a.COMPONENTS.items() if k==key)
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            base=P(tmp).resolve();layer=base/'base.json';layer.write_text('{}');old_hash=sha(layer.read_bytes());extra=base/'extra.json';extra.write_text('{}');m={'HOSTS':{role:['127.0.0.1','fixture']},'SHA':'0'*40,'IMAGES':{},'CONFIGS':{role:{str(layer):old_hash}},'SERVICES':{},'WEB_NAMES':list(names)};rows={};calls=[]
            for i,name in enumerate(names):
                e={'id':'1'*64,'image_id':'sha256:'+'2'*64,'compose_project':'fixture','compose_service':name,'compose_working_dir':str(base),'compose_config_files':str(layer)};m['SERVICES'][name]=e
                rows[name]={'Id':'3'*64,'Image':e['image_id'],'Config':{'Labels':{'com.docker.compose.project':'fixture','com.docker.compose.service':name,'com.docker.compose.project.working_dir':str(base),'com.docker.compose.project.config_files':str(layer)}}}
            if failure=='topology':rows[names[0]]['Config']['Labels']['com.docker.compose.service']='other'
            if failure=='config':layer.write_text('changed')
            snap={'container':('same',True)}
            def service_plan(c,new,name,work,media=False,policy=None):
                assert policy==(cfg['runtime_policy'] if role=='web' else None)
                assert new['SERVICES'][name]['id']==rows[name]['Id'];calls.append(('plan',name));return {'name':name,'old_image_id':rows[name]['Image'],'rollback_image':'old','candidate_image_id':'new','candidate_image':cfg[key]}
            def mock_stage(d,k):
                calls.append(('stage',k))
                if failure=='image':raise RuntimeError('fixture-image')
            def snapshot(d):
                calls.append(('snapshot',));return {'changed':True} if failure=='inventory' and sum(x==('snapshot',) for x in calls)>1 else snap
            for obj,name,value in ((engine,'BASE',base),(engine,'health',lambda r:None),(a,'safe_root',lambda *a:None),(c,'configure',lambda m:None),(c,'snapshot',snapshot),(c,'inspect',lambda d,k,n:rows[n]),(c,'stage',mock_stage),(a,'service_plan',service_plan),(socket,'gethostname',lambda:'fixture'),(os,'geteuid',lambda:0),(admission,'probe',lambda *args:calls.append(('admission',))),(a,'rootless',lambda *args:(types.SimpleNamespace(pw_uid=1001,pw_gid=1001),[]))):stack.enter_context(patch.object(obj,name,value))
            stack.enter_context(patch(__name__+'.verify_executor_socket'))
            stack.enter_context(patch.object(a,'media_image_probe'))
            stack.enter_context(patch(__name__+'.schema_hash',side_effect=lambda c,ref:'4'*64 if failure!='schema' or ref!='old' else '5'*64))
            run=stack.enter_context(patch('subprocess.run'));stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            try:stage_host(role,m,cfg,'6'*64)
            except RuntimeError:
                assert failure is not None and not list(base.glob('update-staging/*.json'));return
            assert failure is None
            proofs=list(base.glob('update-staging/*.json'));assert len(proofs)==1
            proof=engine.read(proofs[0]);assert proof['activation_authorized'] is False and proof['release']==cfg and len(proof['services'])==len(names) and proofs[0].stem==sha(a.canonical(proof))
            assert [('stage',key)]==[x for x in calls if x[0]=='stage']
            assert run.call_count==int(role=='infra')
            if role=='infra':assert ('admission',) in calls and '--network' in run.call_args.args[0] and 'none' in run.call_args.args[0] and '--read-only' in run.call_args.args[0]
    simulate('web');simulate('infra')
    for failure in ('topology','config','image','schema','inventory'):simulate('web',failure)
    print('UPDATE_STAGING_SELF_TEST=PASS (two host plans, five fail-closed negatives, no SSH/Docker/DB access)')

def prepare_selftest():
    import contextlib,io,socket,types
    from unittest.mock import patch
    import deploy as engine,checks as c,activation as a,cutover_coordinator as co
    import runner_admission as admission,application_update_activation as act
    app='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64
    runner='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'c'*64
    ref_by_role={'web':app,'infra':runner};rev='a'*40
    both=stage_arguments(rev,app,runner,policy={'project_thumbnails':True})
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('expected prepare rejection')
    for cfg,pins in ((both,{'web':'1'*64,'infra':'2'*64}), (stage_arguments(rev,app,None),{'web':'1'*64,'infra':None}), (stage_arguments(rev,None,runner),{'web':None,'infra':'2'*64})):
        validate_stage_pins(cfg,pins)
    for pins in ({'web':None,'infra':'2'*64},{'web':'bad','infra':'2'*64},{'web':'1'*64,'infra':'2'*64,'extra':None}):reject(lambda:validate_stage_pins(both,pins))
    reject(lambda:validate_stage_pins(stage_arguments(rev,app,None),{'web':'1'*64,'infra':'2'*64}))
    def simulate(role,selected,fail=None):
        key='app' if role=='web' else 'runner';names=tuple(n for n,k in a.COMPONENTS.items() if k==key)
        retained_names=('receiver','shared') if role=='web' else ('appdb',)
        cfg=both if selected else stage_arguments(rev,None,runner) if role=='web' else stage_arguments(rev,app,None)
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            base=P(tmp).resolve();layer=base/'layer.json';layer.write_text('{}');h=sha(layer.read_bytes())
            m={'HOSTS':{role:['127.0.0.1','fixture']},'SHA':'0'*40,'IMAGES':{},'CONFIGS':{role:{str(layer):h}},'SERVICES':{},'WEB_NAMES':list(names+retained_names) if role=='web' else [],'INFRA_NAMES':list(names+retained_names) if role=='infra' else []}
            rows={};plans=[]
            for i,name in enumerate(names+retained_names):
                cid=f'{i+1:064x}';image='sha256:'+'d'*64
                row={'Id':cid,'Image':image,'State':{'Running':True,'StartedAt':'time'},'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}},'Config':{'Labels':{'com.docker.compose.project':'fixture','com.docker.compose.service':name,'com.docker.compose.project.working_dir':str(base),'com.docker.compose.project.config_files':str(layer)}}}
                rows[name]=row
                if name in names:
                    m['SERVICES'][name]={'id':cid,'image_id':image,'compose_project':'fixture','compose_service':name,'compose_working_dir':str(base),'compose_config_files':str(layer)}
                    plans.append({'name':name,'old_container_id':cid,'old_image_id':image,'rollback_image':'old','candidate_image':ref_by_role[role],'candidate_image_id':'new'})
            retained={'prisma_schema_and_migrations_sha256':'4'*64,**{n:{'id':rows[n]['Id'],'image_id':rows[n]['Image']} for n in retained_names}} if role=='web' else {'rootless_uid':1001}
            proof={'schema':1,'role':role,'host':'fixture','baseline_manifest_sha256':sha(a.canonical(m)),'release':cfg,'tool_sha256':'6'*64,'services':plans,'config_sha256':{str(layer):h},'retained':retained,'activation_authorized':False}
            pin=sha(a.canonical(proof));pins={'web':'1'*64 if cfg['app'] else None,'infra':'2'*64 if cfg['runner'] else None};pins[role]=pin if selected else None
            d=base/'update-staging';d.mkdir();engine.atomic(d/(pin+'.json'),dict(proof,activation_authorized=True) if fail=='receipt' else proof)
            if fail=='container':rows[names[0]]['Id']='9'*64
            if fail=='config':layer.write_text('changed')
            snapshots=[]
            def snapshot(d):
                snapshots.append(d);return {'changed':True} if fail=='inventory' and len(snapshots)>1 else {'same':True}
            def plan(c,new,name,work,media=False,policy=None):
                assert policy==(cfg.get('runtime_policy') if role=='web' and selected else None)
                out=dict(next(x for x in plans if x['name']==name));out['old_container_id']=rows[name]['Id'];return out
            def inspect(d,k,n):return rows[n] if k=='container' else {'Id':'new'}
            for obj,name,value in ((engine,'BASE',base),(engine,'health',lambda r:None),(a,'safe_root',lambda *args:None),(c,'configure',lambda m:None),(c,'snapshot',snapshot),(c,'inspect',inspect),(c,'valid_image',lambda *args:fail!='image'),(c,'checked_config',lambda n:(rows[n],[],{})),(a,'service_plan',plan),(socket,'gethostname',lambda:'fixture'),(os,'geteuid',lambda:0),(a,'rootless',lambda *args:(types.SimpleNamespace(pw_uid=1001),[]))):stack.enter_context(patch.object(obj,name,value))
            stack.enter_context(patch(__name__+'.component_reference',return_value=(ref_by_role[role],rev)))
            stack.enter_context(patch(__name__+'.schema_hash',return_value='4'*64))
            web=stack.enter_context(patch(__name__+'.prepare_web',return_value={'ledger':{'applied':2,'pending':[]}}))
            infra=stack.enter_context(patch(__name__+'.prepare_infra',return_value={'admission_open':True}))
            stack.enter_context(patch('hosting_upgrade.retained_platform_snapshot',return_value={'active':{},'empty':True}))
            stack.enter_context(patch('renewal_owner_transition.marker',return_value=None))
            stage=stack.enter_context(patch.object(c,'stage',side_effect=AssertionError('must not pull')))
            run=stack.enter_context(patch('subprocess.run',side_effect=AssertionError('no host access')))
            stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
            if fail:
                reject(lambda:prepare_host(role,m,cfg,'7'*64,pins));assert not list(base.glob('update-prepared/*.json'));return
            prepare_host(role,m,cfg,'7'*64,pins)
            files=list(base.glob('update-prepared/*.json'));assert len(files)==1
            result=engine.read(files[0]);assert result['activation_authorized'] is False and result['stage_pins']==pins and result['component_selected'] is selected and set(result['baseline'])==set(names+retained_names) and files[0].stem==sha(a.canonical(result))
            assert web.call_count==int(role=='web') and infra.call_count==int(role=='infra') and stage.call_count==run.call_count==0
    for role in ('web','infra'):
        simulate(role,True);simulate(role,False)
    for fail in ('receipt','container','config','image','inventory'):simulate('web',True,fail)
    # Actual read-only ledger orchestration; no provider or DB access.
    expected={'first':'a'*64,'second':'b'*64};ledger=[{'name':n,'sha':h,'state':'applied'} for n,h in expected.items()]
    counts={k:0 for k in act.COUNTS};counts['checkpoints']=2
    ident={'db':'zoeskoul','major':17,'system_id':'123','primary':True}
    new={'IMAGES':{'app':app},'PLATFORM_SYSTEM_ID':'123'}
    with patch.object(a,'migration_inventory',return_value=expected),patch.object(c,'receiver_check') as receiver,patch('subprocess.check_output') as query:
        def result(identity=ident,rows=ledger,values=counts,readonly='on',**extra):
            if isinstance(values,dict) and 'workloads' in values:values={'sample':values,'fly_retained':0}
            return json.dumps({'identity':identity,'read_only':readonly,'ledger':rows,'sample':values,**extra},indent=2)+'\n'
        query.return_value=result();out=prepare_web(c,a,co,new,False,{},[]);assert out['ledger']=={'applied':2,'pending':[]} and out['idle_sample'] is True and receiver.call_count==1
        assert 'READ ONLY' in query.call_args.args[0][-1] and 'ROLLBACK;' in query.call_args.args[0][-1] and query.call_args.kwargs['timeout']==60
        assert "SELECT jsonb_build_object('identity'," in query.call_args.args[0][-1]
        for value in (result(dict(ident,system_id='456')),result(rows=ledger[:1]),result(rows=[dict(ledger[0],state='unfinished'),ledger[1]]),result(values=dict(counts,running_runs=False)),result(readonly='off'),result(extra=True),result(rows=None),result(values=[]),result()+'{}',result()[:-3], 'unexpected output') :
            query.return_value=value;reject(lambda:prepare_web(c,a,co,new,False,{},[]))
        # Ordinary platform updates pin the exact committed selection instead
        # of interpreting an active published app as a running deployment.
        identity={'operationId':'operation-fixture','deploymentId':'deployment-fixture','fence':'1','sourceVersion':2,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T05:00:00.000000+00:00','hostname':'fixture.sites.zoebuild.test'}
        retained={'workloads':dict(counts,active_hosted_selections=1),'retained':[{'project_id':'project-fixture','identity':identity,'fingerprint':'e'*64}],'passive_pending':0}
        query.return_value=result(values=retained)
        out=prepare_web(c,a,co,new,False,{},[],{});assert out['idle_sample'] is True and out['retained_publications']=={'project-fixture':{'identity':identity,'sha256':'e'*64}}
        assert 'BuildHostedActivation' in query.call_args.args[0][-1] and 'BuildCustomDomain' in query.call_args.args[0][-1]
        # Regression: two committed hosted selections, with multiline JSON.
        second_identity=dict(identity,operationId='operation-second',deploymentId='deployment-second')
        multi={'workloads':dict(counts,active_hosted_selections=2),'retained':[retained['retained'][0],{'project_id':'project-second','identity':second_identity,'fingerprint':'f'*64}],'passive_pending':0}
        query.return_value=result(values=multi);out=prepare_web(c,a,co,new,False,{},[],{})
        assert out['idle_sample'] is True and len(out['retained_publications'])==2 and out['retained_publications']['project-second']['identity']==second_identity
        query.return_value=result(values=dict(multi,workloads=dict(counts,active_hosted_selections=1)));reject(lambda:prepare_web(c,a,co,new,False,{},[],{}))
        query.return_value=result(values=dict(retained,retained=[]));reject(lambda:prepare_web(c,a,co,new,False,{},[],{}))
        # A failed publication does not gate replacement once passive evidence
        # has been observed. Unknown publication states remain busy.
        busy={'workloads':dict(counts,active_hosted_selections=1,pending_publications=1),'retained':retained['retained'],'passive_pending':0}
        query.return_value=result(values=busy);out=prepare_web(c,a,co,new,False,{},[],{})
        assert out['idle_sample'] is False
        query.return_value=result(values=dict(busy,passive_pending=1));out=prepare_web(c,a,co,new,False,{},[],{})
        assert out['idle_sample'] is True and out['workloads_sample']['pending_publications']==1
        # New Web preparation binds a reviewed dormant operation using the
        # same atomic snapshot as the migration ledger and all other counts.
        reviewed={'project-fixture':'operation-fixture'}
        cfg={'hosting_plan':{'pendingPublications':reviewed}}
        row={'project_id':'project-fixture','operation_id':'operation-fixture','eligible':True,'fingerprint':'d'*64}
        sample={'workloads':dict(counts,pending_publications=1),'pending':[row]}
        query.return_value=result(values=sample)
        out=prepare_web(c,a,co,new,False,{},[],cfg)
        assert out['idle_sample'] is True and out['pending_publication_evidence']=={'project-fixture':{'operationId':'operation-fixture','sha256':'d'*64}}
        assert 'hosted-resume:' in query.call_args.args[0][-1]
        query.return_value=result(values=dict(sample,pending=[dict(row,eligible=False)]));reject(lambda:prepare_web(c,a,co,new,False,{},[],cfg))
    # Real infra preparation sequence uses isolated existing rehearsal helper,
    # never mutates the actual admission marker or executor inventory.
    with contextlib.ExitStack() as stack:
        svc={'name':admission.NAME,'old_image_id':'old'};row={'Id':'running'}
        for obj,name,value in ((c,'inspect',lambda *args:row),(c,'snapshot',lambda *args:{}),(admission,'old_path',lambda r:admission.HOST),(admission,'old_marker',lambda p:{'mode':0o444}),(admission,'old_snapshot',lambda *args:True),(a,'rootless',lambda *args:(types.SimpleNamespace(pw_uid=1001),[]))):stack.enter_context(patch.object(obj,name,value))
        stack.enter_context(patch(__name__+'.verify_executor_socket'))
        probe=stack.enter_context(patch.object(admission,'probe'));exact=stack.enter_context(patch.object(co.ops,'exact_service'));rehearse=stack.enter_context(patch.object(co,'rehearse_image'))
        out=prepare_infra(c,a,co,{},True,[svc],P('/unused'));assert out['isolated_admission_lifecycle_rehearsal']=='passed' and [x.args[-1] for x in rehearse.call_args_list]==['rollback','candidate'] and exact.call_count==2 and probe.call_count==1
    # Exercise the actual deterministic package transport (no SSH/SCP calls).
    from unittest.mock import Mock
    transport=Mock();m={'HOSTS':{'web':['192.0.2.1','web-fixture'],'infra':['192.0.2.2','infra-fixture']}}
    def ssh(m,role,command,tty=True):
        calls.append((role,command,tty))
        if command.startswith('umask'):return '/tmp/zb-update.ABCDEFGH'
        if tty:return {'UPDATE_PREPARE_ROLE':role,'UPDATE_PREPARE_SHA256':'a'*64,'UPDATE_STAGE_ROLE':role,'UPDATE_STAGE_SHA256':'b'*64}
    def git(args,**kw):return rev if args[1]=='rev-parse' else ''
    calls=[];transport.ssh.side_effect=ssh
    with patch('subprocess.check_output',side_effect=git),patch('subprocess.run') as run,contextlib.redirect_stdout(io.StringIO()):
        result=stage_local(transport,m,rev,app,runner,{'web':'1'*64,'infra':'2'*64})
        assert result['pins']=={'web':'a'*64,'infra':'a'*64} and HEX.fullmatch(result['tool_sha256'])
        copies=[x.args[0] for x in run.call_args_list if x.args[0][0]=='scp'];assert len(copies)==2 and all('StrictHostKeyChecking=yes' in x for x in copies)
        assert transport.save_update_receipt.call_count==2
        assert len(calls)==6 and [r for r,cmd,tty in calls if tty]==['infra','web'] and all(len(cmd.encode())<120000 for _,cmd,_ in calls)
        assert all('/tmp/zb-update.ABCDEFGH/package.zip' in cmd for _,cmd,tty in calls if tty)
        calls.clear();run.reset_mock();transport.save_update_receipt.reset_mock()
        result=stage_local(transport,m,rev,app,None)
        assert result['pins']=={'web':'b'*64,'infra':None} and HEX.fullmatch(result['tool_sha256'])
        copies=[x.args[0] for x in run.call_args_list if x.args[0][0]=='scp'];assert len(copies)==1 and 'StrictHostKeyChecking=yes' in copies[0]
        assert transport.save_update_receipt.call_count==1
        assert len(calls)==3 and [r for r,cmd,tty in calls if tty]==['web']
        assert all('/tmp/zb-update.ABCDEFGH/package.zip' in cmd and len(cmd.encode())<120000 for _,cmd,tty in calls if tty)
    print('ROUTINE_UPDATE_PREPARE_SELF_TEST=PASS (four selected/retained scopes, five receipt/drift denials, structured multiline ledger and two-selection regression, malformed snapshot denials, isolated rehearsal sequence, package transfer; no host access)')


def capability_reader_selftest():
    from unittest.mock import Mock,patch
    import activation as a
    c=Mock();c.D=['docker'];ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64
    c.inspect.return_value={'RepoDigests':[ref],'Os':'linux','Architecture':'amd64'}
    with patch('subprocess.check_output',return_value='CAPABILITY_READER_COMPATIBILITY=PASS\n') as call:
        capability_reader_probe(c,ref)
        cmd=call.call_args.args[0]
        assert '--read-only' in cmd and '--network' in cmd and 'none' in cmd and '--pull' in cmd and 'never' in cmd and '--mount' not in cmd and '--env' not in cmd
    for output in ('','CAPABILITY_READER_COMPATIBILITY=PASS\nextra'):
        with patch('subprocess.check_output',return_value=output):
            try:capability_reader_probe(c,ref)
            except RuntimeError:pass
            else:raise AssertionError('CAPABILITY_BAD_PROOF_ACCEPTED')
    with patch('subprocess.check_output',side_effect=subprocess.CalledProcessError(1,['fixture'])):
        try:capability_reader_probe(c,ref)
        except RuntimeError as e:assert 'CAPABILITY_READER_COMPATIBILITY_BLOCKED' in str(e)
        else:raise AssertionError('CAPABILITY_OLD_READER_ACCEPTED')
    with patch(__name__+'.capability_reader_set') as readers:
        name=next(n for n,k in a.COMPONENTS.items() if k=='app')
        old=ref[:-1]+'b';plan=[{'name':name,'rollback_image':old}];m={'WEB_NAMES':[a.SHARED_WEB_NAME]}
        c.inspect.return_value={'Config':{'Env':[]}}
        capability_continuity(c,a,m,{},ref,plan);readers.assert_not_called()
        c.inspect.return_value={'Config':{'Env':['ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED=1']}}
        capability_continuity(c,a,m,{},ref,plan);readers.assert_called_once_with(c,[ref,old])
    print('CAPABILITY_READER_SELF_TEST=PASS')


def shared_web_plan_selftest():
    from unittest.mock import patch
    import contextlib,types
    import activation as a,checks as c,catalog
    ref='ghcr.io/jhector1/zoeskoul-web@sha256:'+'a'*64;oldref='ghcr.io/jhector1/zoeskoul-web@sha256:'+'b'*64;appref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'c'*64
    rev='d'*40;settings={'image':ref,'catalog_revision':'e'*64,'credit_product_id':'prod_fixture123'};cfg={'app':appref,'release':rev,'runtime_policy':{'shared_web':settings,'ingress_signer_image':'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'f'*64}}
    with tempfile.TemporaryDirectory() as tmp:
        work=P(tmp).resolve();base=work/'compose.yml';base.write_text('fixture');hashes={str(base):sha(base.read_bytes())}
        new={'SHA':rev,'SERVICES':{},'IMAGES':{'app':appref},'LIVE_CATALOG_REVISION':settings['catalog_revision'],'PLATFORM_SYSTEM_ID':'123'}
        env={k:'fixture-'+k for k in catalog.CHECKOUT_KEYS};env['LEARNOIR_STRIPE_SECRET_KEY']='sk_live_fixture';env.update(NODE_ENV='production',STRIPE_WEBHOOK_SECRET='whsec_fixture_test_secret')
        labels={'com.docker.compose.project':'web','com.docker.compose.service':'web','com.docker.compose.project.working_dir':str(work),'com.docker.compose.project.config_files':str(base)}
        original={'Name':'/zoeskoul-web','Id':'original','Image':'old-image','State':{'Running':True,'Health':{'Status':'healthy'}},'Config':{'Labels':labels,'Env':[k+'='+v for k,v in env.items()]}}
        old_image={'Id':'old-image','RepoDigests':[oldref]};image={'Id':'new-image','RepoDigests':[ref],'Architecture':'amd64','Os':'linux','Config':{'Labels':{'org.opencontainers.image.revision':rev}}}
        before={'services':{'web':{'image':'old','environment':env,'volumes':[]},'redis':{'image':'retained'}}}
        def run(failure=None,live=False,prior_live=False,availability=False,prior_availability=False):
            row=copy.deepcopy(original);editor=copy.deepcopy(original);calls=[];m=copy.deepcopy(new);candidate=copy.deepcopy(cfg)
            if live:candidate['runtime_policy']['shared_web']['credit_funding']={'mode':'live','topup_revision_id':'12345678-1234-4123-8123-123456789abc'}
            selected=candidate['runtime_policy']['shared_web']
            if availability:selected['capability_availability']=True
            if prior_availability:row['Config']['Env'].append('ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED=1')
            proof={'revision_id':'12345678-1234-4123-8123-123456789abc','pack_count':1,'stripe_live_prices_verified':True}
            if prior_live:row['Config']['Env'].append('ZOEBUILD_AI_CREDIT_FUNDING_MODE=live')
            if failure=='funding':row['Config']['Env'].append('ZOEBUILD_AI_CREDIT_FUNDING_MODE=live')
            if failure=='parity':editor['Config']['Env']=[x for x in editor['Config']['Env'] if not x.startswith('LEARNOIR_STRIPE_SECRET_KEY=')]
            if failure=='catalog':m['LIVE_CATALOG_REVISION']='0'*64
            if failure=='layer':row['Config']['Labels']['com.docker.compose.project.config_files']+=',/unknown'
            def inspect(d,k,n):
                if k=='container':return row if n==a.SHARED_WEB_NAME else editor
                if n==ref:return image
                if n in (oldref,'old-image'):return old_image
                raise AssertionError(n)
            def compose(c,cmd):
                if '-f' not in cmd:return before
                delta=json.loads(P(cmd[-1]).read_text())['services']['web'];result=copy.deepcopy(before);target=result['services']['web'];target.update(image=delta['image'],pull_policy='never')
                if 'environment' in delta:target['environment'].update(delta['environment']);target['volumes']+=delta['volumes']
                if failure=='overlay':result['services']['redis']['image']='wrong'
                return result
            with contextlib.ExitStack() as stack:
                for obj,key,value in ((c,'SHARED_WEB_COMPOSE',str(base)),(c,'IMAGES',m['IMAGES']),(c,'inspect',inspect),(c,'configure',lambda *x:None),(c,'checked_config',lambda name:(row,[],before['services']['web'])),(c,'stage',lambda d,k:calls.append(k)),(c,'valid_image',lambda r,ref:ref in r['RepoDigests']),(a,'compose_json',compose)):
                    stack.enter_context(patch.object(obj,key,value,create=True))
                stack.enter_context(patch(__name__+'.schema_hash',side_effect=lambda c,r:'1'*64 if r==appref or failure!='schema' else '2'*64))
                oldapp='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'d'*64
                stack.enter_context(patch(__name__+'.component_reference',return_value=(oldapp,rev)))
                readers=stack.enter_context(patch(__name__+'.capability_reader_set',side_effect=RuntimeError('FIXTURE_CAPABILITY_READER') if failure=='reader' else None))
                review=stack.enter_context(patch.object(catalog,'live_credit_funding_review',side_effect=RuntimeError('FIXTURE_CREDIT_REVIEW') if failure=='review' else None,return_value=proof))
                if failure:
                    try:shared_web_plan(c,a,m,candidate,work,dict(hashes))
                    except RuntimeError:pass
                    else:raise AssertionError('SHARED_WEB_PLAN_FAILURE_ACCEPTED:'+failure)
                    assert not calls
                else:
                    staged=shared_web_plan(c,a,m,candidate,work,dict(hashes),stage=True);prepared=shared_web_plan(c,a,m,candidate,work,dict(hashes))
                    assert staged==prepared and calls==['shared_web'] and staged['base_config_sha256']==sha(a.canonical(before)) and staged['overlays']['candidate']==a.shared_web_overlay(selected)
                    assert review.call_count==(2 if live else 0)
                    assert staged.get('credit_funding_review')==(proof if live else None)
                    assert readers.call_count==(2 if availability else 0)
                    if availability:readers.assert_called_with(c,[ref,oldref,appref,oldapp])
        for failure in (None,'funding','parity','catalog','layer','schema','overlay'):run(failure)
        run(live=True);run(live=True,prior_live=True);run('review',live=True)
        run(availability=True);run(availability=True,prior_availability=True);run('reader',availability=True);run('availability-retention',prior_availability=True)
    print('SHARED_WEB_STAGE_PREPARE_SELF_TEST=PASS (off and live stage/prepare parity, retained live mode, seven negative cases; mocked Docker and provider reads)')


def selftest():
    capability_reader_selftest()
    shared_web_plan_selftest()
    compile(BOOTSTRAP,'app-update-bootstrap','exec');compile(STAGE_BOOTSTRAP,'update-stage-bootstrap','exec')
    parent='a'*40;revision='b'*40;baseline_code='c'*64
    reference='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'d'*64
    cfg=validate_release(parent,revision,reference,baseline_code)
    assert cfg['release']==revision
    paths=['apps/zoebuild/src/example.ts']
    validate_source(parent,revision,paths)
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('expected rejection')
    for args in ((parent,revision,paths+['packages/db/prisma/schema.prisma']),(revision,revision,paths),(parent,parent,paths),(parent,revision,paths+['apps/runner/x.ts'])):reject(lambda:validate_source(*args))
    for args in ((parent,revision,reference.replace('@sha256:',':'),baseline_code),(parent,revision,reference,'bad'),(parent,parent,reference,baseline_code)):reject(lambda:validate_release(*args))
    s={'run_id':'a'*64};state={'scope':s,'code_sha256':baseline_code,'role':'web','status':'technical-activation-passed','finished':'now','events':[{'event':'docker-health-passed','details':{'service':'web','mode':'candidate','id':'b'*64}}]}
    validate_terminal(state,s,'web',baseline_code);assert event_id(state,'web')=='b'*64
    for changes in ({'status':'running'},{'code_sha256':'d'*64},{'scope':{}},{'role':'infra'},{'finished':None}):reject(lambda:validate_terminal(dict(state,**changes),s,'web',baseline_code))
    for events in ([],state['events']*2):reject(lambda:event_id(dict(state,events=events),'web'))
    runner='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'e'*64
    for app,r in ((reference,None),(None,runner),(reference,runner)):assert stage_arguments(revision,app,r)['release']==revision
    for app,r in ((None,None),(runner,None),(None,reference),(reference.split('@')[0]+':latest',None)):reject(lambda:stage_arguments(revision,app,r))
    # Runtime policy is scoped to selected application services, never the Runner.
    import activation
    policy={'project_thumbnails':True}
    both=stage_arguments(revision,reference,runner,policy=policy)
    assert both['runtime_policy']==policy and both['runner']==runner
    validate_stage_pins(both,{'web':'1'*64,'infra':'2'*64})
    assert activation.runtime_environment(policy,'zoebuild')=={'ZOEBUILD_PROJECT_THUMBNAILS_ENABLED':'true'}
    for service in ('zoebuild-generation-worker','zoebuild-private-authority','runner'):
        assert activation.runtime_environment(policy,service)=={}
    reject(lambda:stage_arguments(revision,None,runner,policy=policy))
    reject(lambda:stage_arguments(revision,reference,runner,policy={'project_thumbnails':'true'}))
    reject(lambda:stage_arguments(revision,reference,runner,policy={'secret':'value'}))
    reject(lambda:stage_arguments(revision,reference,runner,migrations={}))
    reject(lambda:stage_arguments(revision,reference,runner,hosting={}))
    # Exercise the actual common stage/prepare/bind argument validator, not
    # only the downstream host-phase mocks. Keep legacy app-only scopes valid.
    import application_update_activation as act
    names=['controller/'+n for n in ('production_gateway.py','production_hosted_control.py','production_route_grants.py','publication_http.py')]+['controller/fixture'+str(i)+'.py' for i in range(10)]
    predecessor={n:'1'*64 for n in names};candidate={n:('2'*64 if i<4 else '1'*64) for i,n in enumerate(names)}
    renewal={'bundle_sha256':'3'*64,'compose_sha256':'4'*64,'compatibility':{'schema':1,'predecessor':predecessor,'candidate':candidate,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True},'retained_gateway_sha256':activation.RECOVERED_GATEWAY_SHA256,'paired_domains':True}
    signer='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'5'*64
    retained={'hosted_renewal':renewal,'custom_domains':True,'retained_ingress_signer_image':signer}
    combined=stage_arguments(revision,reference,runner,policy=retained)
    assert combined=={'release':revision,'app':reference,'runner':runner,'runtime_policy':retained}
    assert stage_arguments(combined['release'],combined['app'],combined['runner'],policy=combined['runtime_policy'])==combined
    pins={'web':'6'*64,'infra':'7'*64};validate_stage_pins(combined,pins);act.routine_scope({},combined,pins,'8'*64)
    pages={**retained,'cloudflare_preview_signer':True,'cloudflare_pages_worker':True,'cloudflare_pages_preview':{'account_id':'2fc9ab68e709b1df1979a185b8f49040','max_projects':90},'cloudflare_pages_runner':True}
    assert stage_arguments(revision,reference,runner,policy=pages)['runtime_policy']==pages
    reject(lambda:stage_arguments(revision,reference,None,policy=pages))
    selected={'hosted_renewal':renewal,'custom_domains':True,'ingress_signer_image':signer}
    canonical=copy.deepcopy(selected);canonical['custom_domains']=False;del canonical['hosted_renewal']['paired_domains']
    initial=copy.deepcopy(canonical);del initial['hosted_renewal']['retained_gateway_sha256']
    for old_policy in (selected,canonical,initial):
        assert stage_arguments(revision,reference,None,policy=old_policy)['runtime_policy']==old_policy
        reject(lambda:stage_arguments(revision,reference,runner,policy=old_policy))
    for bad in (dict(retained,ingress_signer_image=signer),dict(retained,custom_domains=False),dict(retained,retained_ingress_signer_image=signer.split('@')[0]+':latest')):
        reject(lambda:stage_arguments(revision,reference,runner,policy=bad))
    reject(lambda:stage_arguments(revision,None,runner,policy=retained))
    reject(lambda:stage_arguments(revision,reference,runner,policy=retained,migrations={}))
    reject(lambda:stage_arguments(revision,reference,runner,policy=retained,hosting={}))
    refresh=copy.deepcopy(retained);refresh['custom_domains']=False;del refresh['hosted_renewal']['paired_domains'];refresh['hosted_renewal']['refresh_service']=True
    assert stage_arguments(revision,reference,runner,policy=refresh)['runtime_policy']==refresh
    reject(lambda:stage_arguments(revision,reference,runner,policy=refresh,migrations={}))
    reject(lambda:stage_arguments(revision,reference,runner,policy=refresh,hosting={}))
    print('COMBINED_RETAINED_RENEWAL_ARGUMENT_SELF_TEST=PASS (stage/prepare/bind scope, three legacy app-only scopes, nine unsafe combinations denied; no host access)')
    print('COMBINED_APPLICATION_RUNNER_POLICY_SELF_TEST=PASS')
    ingress_retirement_selftest();retained_bundle_selftest();renewal_compose_delta_selftest();stage_selftest();prepare_selftest()
    print('APPLICATION_UPDATE_PREPARE_SELF_TEST=PASS (argument-driven release, accepted baseline, exact container evidence; no host access)')
