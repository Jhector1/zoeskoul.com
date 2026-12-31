"""Internal production cutover operations, called only by the future fenced coordinator.
No CLI or remote bootstrap. Callers must hold the deployment lock and supply a
live, cross-host fence verifier, not an inventory sample or historical receipt.
"""
import copy, json, os, pathlib, re, stat, subprocess, tempfile, time
import activation
import migration_authority as authority
import rehearsal
import runner_admission as admission
P=pathlib.Path


def need(ok, message):
    if not ok: raise RuntimeError(message)


def verify_files(c, plan):
    for path, digest in plan['config_sha256'].items():
        need(c.file_digest(P(path)) == digest, 'CUTOVER_CONFIG_DRIFT:'+P(path).name)


def exact_service(c, plan, svc, mode, *, allow_pull=False):
    """Verify a target against the immutable plan; never resolve a mutable tag."""
    need(mode in ('candidate','rollback') and svc in plan['services'], 'CUTOVER_SERVICE_SCOPE')
    expected=svc['candidate_image_id'] if mode=='candidate' else svc['old_image_id']
    ref=svc['candidate_image'] if mode=='candidate' else svc['rollback_image']
    need(re.fullmatch(r'ghcr\.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref), 'CUTOVER_IMAGE_REF')
    try:image=c.inspect(c.D,'image',ref)
    except subprocess.CalledProcessError:
        if not allow_pull:raise
        subprocess.run(c.D+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
        image=c.inspect(c.D,'image',ref)
    need(image['Id']==expected and ref in image.get('RepoDigests',[]), 'CUTOVER_IMAGE_IDENTITY')
    if mode=='candidate':need(c.valid_image(image,ref),'CUTOVER_CANDIDATE_REVISION')
    expected_overlay=activation.overlay(svc['service'],ref)
    if shared_web_selected(svc,mode,plan):expected_overlay=activation.shared_web_overlay(activation.shared_web_settings(planned_policy(plan)))
    if mode=='candidate' and activation.runtime_environment(planned_policy(plan),svc['service']):
        if svc['name']==admission.NAME:
            activation.verify_renderer_available(c,planned_policy(plan))
            expected_overlay=activation.preview_runner_overlay(ref,planned_policy(plan))
        else:need(has_media(svc,mode,plan),'CUTOVER_RUNTIME_POLICY_OVERLAY_REQUIRED')
    if has_media(svc,mode,plan):activation.media_host_ready();expected_overlay=activation.media_overlay(svc['service'],ref,planned_policy(plan))
    if gated_ingress(svc,mode,plan):
        if activation.preview_edge_requested(planned_policy(plan)):activation.preview_edge_host_ready()
        expected_overlay=activation.ingress_overlay(ref,planned_policy(plan))
    need(svc['overlays'][mode]==expected_overlay,'CUTOVER_OVERLAY_SCOPE')
    return expected,ref


def planned_policy(plan):
    release=plan.get('release')
    return release.get('runtime_policy') if isinstance(release,dict) else None

def shared_web_selected(svc,mode,plan):
    return mode=='candidate' and svc['name']==activation.SHARED_WEB_NAME and activation.shared_web_settings(planned_policy(plan)) is not None

def gated_ingress(svc,mode,plan):
    return mode=='candidate' and svc['name']==activation.INGRESS_NAME and activation.ingress_ref(planned_policy(plan))==svc['candidate_image']

def has_media(svc,mode,plan):
    return mode=='candidate' and activation.COMPONENTS.get(svc['name'])=='app' and svc['overlays'][mode]==activation.media_overlay(svc['service'],svc['candidate_image'],planned_policy(plan))

def verify_runtime_env(row,svc,mode,plan):
    if shared_web_selected(svc,mode,plan):activation.verify_shared_web_runtime(row,activation.shared_web_settings(planned_policy(plan)))
    env=activation.runtime_environment(planned_policy(plan),svc['service']) if mode=='candidate' else {}
    if mode=='candidate' and svc['name']==admission.NAME:activation.verify_preview_runner_live(row,planned_policy(plan))
    if gated_ingress(svc,mode,plan) and activation.preview_edge_requested(planned_policy(plan)):activation.verify_preview_edge_mount(row,True)
    actual=row.get('Config',{}).get('Env',[])
    need(all([v for v in actual if v.startswith(k+'=')]==[k+'='+value] for k,value in env.items()),'CUTOVER_RUNTIME_POLICY_DRIFT')

def compose_env():
    env=dict(os.environ)
    for k in ('DOCKER_HOST','DOCKER_CONTEXT','COMPOSE_FILE','COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES'):
        env.pop(k,None)
    env.update(COMPOSE_REMOVE_ORPHANS='false',COMPOSE_IGNORE_ORPHANS='true')
    return env


def compose_command(c, svc):
    cmd=c.D+['compose','--project-name',svc['project'],'--project-directory',svc['working_directory']]
    for p in svc['compose_files']:cmd+=['-f',p]
    return cmd


def service_labels(row,svc):
    labels=row['Config'].get('Labels') or {}
    return (labels.get('com.docker.compose.project')==svc['project'] and
            labels.get('com.docker.compose.service')==svc['service'] and
            labels.get('com.docker.compose.project.working_dir')==svc['working_directory'])


def put_overlay(path,doc):
    raw=activation.canonical(doc)+b'\n'
    if path.exists():
        activation.safe_root(path);need(path.read_bytes()==raw,'CUTOVER_PERSISTENT_OVERLAY_DRIFT')
    else:
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
        fd=os.open(path.parent,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
    return path


def recreate_stopped(c,plan,svc,overlay_dir,mode,assert_fenced,record):
    """Actual Compose replacement, but create stopped; startup is a distinct phase.
    record is the coordinator's durable write-ahead journal callback.
    Both callbacks must be provided by the coordinator, not from CLI input.
    """
    assert_fenced();verify_files(c,plan)
    activation.safe_root(overlay_dir,True)
    expected,ref=exact_service(c,plan,svc,mode,allow_pull=True)
    old=c.inspect(c.D,'container',svc['name'])
    need(service_labels(old,svc) and not old['State']['Running'],'CUTOVER_TARGET_NOT_STOPPED')
    # The only allowed existing image identities are the planned old and new.
    need(old['Image'] in (svc['old_image_id'],svc['candidate_image_id']),'CUTOVER_UNEXPECTED_EXISTING_IMAGE')
    if old['Image']==svc['old_image_id']:
        # A reconstructed old container is not the original prepared container;
        # only a coordinator with a reconciled operation may continue afterward.
        need(old['Id']==svc['old_container_id'] or mode=='rollback','CUTOVER_ORIGINAL_CONTAINER_DRIFT')
    gated_runner=mode=='candidate' and svc['name']==admission.NAME
    if gated_runner:
        assert_fenced();admission.prepare_closed(admission.HOST,record)
    doc=admission.overlay(svc,policy=planned_policy(plan)) if gated_runner else svc['overlays'][mode]
    path=put_overlay(overlay_dir/(svc['name']+'-'+mode+'.json'),doc)
    cmd=compose_command(c,svc)
    before=activation.compose_json(c,cmd);resolved=activation.compose_json(c,cmd+['-f',str(path)])
    if shared_web_selected(svc,mode,plan):
        need(activation.sha(activation.canonical(before))==svc['base_config_sha256'],'SHARED_WEB_BASE_CONFIGURATION_DRIFT')
        activation.check_shared_web_overlay(before,resolved,activation.shared_web_settings(planned_policy(plan)))
    elif gated_runner:admission.check_resolved(before,resolved,svc,policy=planned_policy(plan))
    elif gated_ingress(svc,mode,plan):activation.check_ingress_overlay(before,resolved,ref,planned_policy(plan))
    elif has_media(svc,mode,plan):activation.check_media_overlay(before,resolved,svc['service'],ref,planned_policy(plan))
    else:activation.check_overlay(before,resolved,svc['service'],ref)
    if old['Image']==expected:
        # A previous successful create can be recognized only by the exact
        # overlay path recorded in its Compose labels.
        paths=(old['Config'].get('Labels') or {}).get('com.docker.compose.project.config_files','').split(',')
        if paths==svc['compose_files']+[str(path)]:
            if gated_runner:admission.verify_mount(old,svc)
            if gated_ingress(svc,mode,plan):need(activation.ingress_enrolled(old),'INGRESS_CANDIDATE_NOT_ENROLLED')
            if has_media(svc,mode,plan):activation.verify_media_mount(old,planned_policy(plan))
            verify_runtime_env(old,svc,mode,plan)
            return old['Id']
    inventory=c.snapshot(c.D)
    record('create-started',{'service':svc['name'],'old_id':old['Id'],'target_image':expected,'mode':mode})
    assert_fenced()
    subprocess.run(cmd+['-f',str(path),'up','--no-start','--no-deps','--pull','never','--no-build','--force-recreate',svc['service']],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=180)
    new=c.inspect(c.D,'container',svc['name'])
    need(new['Image']==expected and service_labels(new,svc) and not new['State']['Running'],'CUTOVER_CREATE_POSTCONDITION')
    if gated_runner:admission.verify_mount(new,svc)
    if gated_ingress(svc,mode,plan):need(activation.ingress_enrolled(new),'INGRESS_CANDIDATE_NOT_ENROLLED')
    if has_media(svc,mode,plan):activation.verify_media_mount(new,planned_policy(plan))
    verify_runtime_env(new,svc,mode,plan)
    paths=(new['Config'].get('Labels') or {}).get('com.docker.compose.project.config_files','').split(',')
    need(paths==svc['compose_files']+[str(path)],'CUTOVER_CREATE_OVERLAY_IDENTITY')
    after=c.snapshot(c.D)
    need({k:v for k,v in inventory.items() if k!=old['Id']}=={k:v for k,v in after.items() if k!=new['Id']},'CUTOVER_UNRELATED_CONTAINER_CHANGED')
    record('created-stopped',{'service':svc['name'],'id':new['Id'],'image':expected,'mode':mode})
    return new['Id']


def start_prepared(c,plan,svc,cid,mode,assert_fenced,record,timeout=300):
    """Start exactly the container created by the coordinator; never Compose up all."""
    assert_fenced();verify_files(c,plan);expected,_=exact_service(c,plan,svc,mode)
    row=c.inspect(c.D,'container',svc['name'])
    need(row['Id']==cid and row['Image']==expected and service_labels(row,svc),'CUTOVER_START_IDENTITY')
    gated_runner=mode=='candidate' and svc['name']==admission.NAME
    if gated_runner:
        admission.verify_mount(row,svc);need(not admission.check_dir(admission.HOST),'RUNNER_START_ADMISSION_OPEN')
    if gated_ingress(svc,mode,plan):
        need(activation.ingress_enrolled(row) and activation.ingress_dir(),'INGRESS_CANDIDATE_START_NOT_CLOSED')
        if activation.ingress_progress_requested(planned_policy(plan)):activation.verify_ingress_progress_mount(row,True)
    if has_media(svc,mode,plan):activation.verify_media_mount(row,planned_policy(plan))
    record('start-requested',{'service':svc['name'],'id':cid,'mode':mode})
    if not row['State']['Running']:
        subprocess.run(c.D+['start',cid],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    deadline=time.monotonic()+timeout
    while True:
        row=c.inspect(c.D,'container',svc['name']);need(row['Id']==cid and row['Image']==expected and row['State']['Running'],'CUTOVER_SERVICE_EXITED')
        health=row['State'].get('Health',{}).get('Status')
        if health=='healthy':break
        need(health in ('starting','unhealthy') and time.monotonic()<deadline,'CUTOVER_SERVICE_HEALTH_TIMEOUT')
        time.sleep(2)
    if gated_runner:admission.probe(c,svc,cid,False)
    if mode=='rollback' and svc['name']==admission.NAME:activation.verify_retained_renderer(c,planned_policy(plan),row)
    if gated_ingress(svc,mode,plan):need(activation.ingress_probe(c,activation.ingress_identity(row))['drained'],'INGRESS_CANDIDATE_START_PROBE')
    verify_runtime_env(row,svc,mode,plan)
    if has_media(svc,mode,plan):activation.media_live_probe(c,row,planned_policy(plan))
    record('docker-health-passed',{'service':svc['name'],'id':cid,'mode':mode})
    return cid


def migration_command(c,m):
    # Reuse hosts/web/migrate.sh's private-network, stdin-only DATABASE_URL
    # contract and the pinned @zoeskoul/db Prisma config in the candidate image.
    script='''set -eu
IFS= read -r DATABASE_URL
export DATABASE_URL
unset ADMIN_DATABASE_URL WEB_DATABASE_URL DIRECT_URL
exec ./node_modules/.bin/prisma migrate deploy --schema prisma/schema.prisma'''
    return c.D+['run','--rm','-i','--pull','never','--no-healthcheck','--network',authority.NET,'--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','128','--memory','512m','--workdir','/app/packages/db','--entrypoint','sh',m['IMAGES']['app'],'-c',script]


def ledger_state(expected,rows):
    """Classify exact ledger state, never repair Prisma ledger automatically."""
    try:activation.ledger_compare(expected,rows,[]);return 'applied'
    except RuntimeError:pass
    activation.ledger_compare(expected,rows,[rehearsal.MIGRATION]);return 'pending'


def migrate(c,m,plan,proof,fresh_backup,assert_fenced,record,admin,credential):
    """Actual Prisma execution, only after the coordinator verifies a live fence.
    admin is the existing local read-only platform identity/ledger query helper.
    The coordinator owns credential reading, fresh backup verification and locks.
    """
    assert_fenced();verify_files(c,plan)
    need(proof.get('status')=='passed' and proof.get('release')==m['SHA'] and proof.get('run_id')==plan['prepared_run'] and proof.get('plan')==activation.sha(activation.canonical(plan)) and proof.get('guard_identity',{}).get('owner_mode')==authority.OWNER_ROLE and proof.get('checks')=={k:True for k in authority.PRIVILEGES} and len(proof.get('identity_checks',{}))==11 and all(v is True for v in proof['identity_checks'].values()),'CUTOVER_MIGRATION_AUTHORITY_EVIDENCE')
    need(isinstance(fresh_backup,str) and fresh_backup!=plan['backup'],'CUTOVER_FRESH_BACKUP_REQUIRED')
    expected,_=rehearsal.candidate_migrations(c,m,plan)
    need(json.loads(admin(rehearsal.IDENT))=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'primary':True},'CUTOVER_DATABASE_IDENTITY')
    state=ledger_state(expected,json.loads(admin(rehearsal.LEDGER)))
    if state=='applied':
        record('migration-already-applied',{'count':len(expected)});return
    authority.validate_url(credential)
    need(b'\n' not in credential.strip() and b'\r' not in credential.strip(),'CUTOVER_CREDENTIAL_LINE')
    record('migration-started',{'backup':fresh_backup,'migration':rehearsal.MIGRATION})
    assert_fenced()
    # Suppress raw Prisma output: a failing connection may contain sensitive URL data.
    result=subprocess.run(migration_command(c,m),input=credential.strip()+b'\n',stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=600)
    need(result.returncode==0,'CUTOVER_PRISMA_FAILED_RECONCILE_LEDGER_NO_AUTO_RETRY')
    need(ledger_state(expected,json.loads(admin(rehearsal.LEDGER)))=='applied','CUTOVER_POST_MIGRATION_LEDGER')
    record('migration-applied',{'count':len(expected),'migration':rehearsal.MIGRATION})


def media_replacement_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace as NS
    name='zoebuild-web-zoebuild-1';service='zoebuild';ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;image='sha256:'+'b'*64
    svc={'name':name,'project':'fixture','service':service,'working_directory':'/fixture','compose_files':['/base'],'old_container_id':'original','old_image_id':image,'candidate_image_id':image,'rollback_image':ref,'candidate_image':ref,'overlays':{'candidate':activation.media_overlay(service,ref),'rollback':activation.overlay(service,ref)}}
    plan={'services':[svc],'config_sha256':{}};labels={'com.docker.compose.project':'fixture','com.docker.compose.service':service,'com.docker.compose.project.working_dir':'/fixture','com.docker.compose.project.config_files':'/base'}
    row={'Id':'original','Image':image,'Config':{'Labels':labels},'State':{'Running':False},'Mounts':[]};base={'services':{service:{'image':ref},'retained':{'image':'untouched'}}};events=[];other={'other':('same','time',True,0)}
    def inspect(d,kind,ref):return copy.deepcopy(row) if kind=='container' else {'Id':image,'RepoDigests':[svc['candidate_image']]}
    c=NS(D=['docker'],inspect=inspect,valid_image=lambda *a:True,snapshot=lambda d:dict(other,**{row['Id']:(image,'time',False,0)}))
    def resolve(c,cmd):
        out=copy.deepcopy(base)
        if len(cmd)>len(compose_command(c,svc)):
            doc=activation.read(P(cmd[-1]));out['services'][service].update(doc['services'][service])
        return out
    def run(cmd,**kw):
        path=P(cmd[cmd.index('up')-1]);doc=activation.read(path);mounted='volumes' in doc['services'][service];row['Id']='candidate' if mounted else 'restored';row['Config']['Labels']['com.docker.compose.project.config_files']='/base,'+str(path);row['Mounts']=[{'Type':'bind','Source':str(activation.MEDIA_HOST),'Destination':activation.MEDIA_TARGET,'RW':False}] if mounted else []
    with tempfile.TemporaryDirectory() as t,patch.object(activation,'safe_root'),patch.object(activation,'media_host_ready'),patch.object(activation,'compose_json',side_effect=resolve),patch('subprocess.run',side_effect=run) as docker:
        d=P(t).resolve();record=lambda e,v=None:events.append((e,v));fence=lambda:None
        assert recreate_stopped(c,plan,svc,d,'candidate',fence,record)=='candidate';activation.verify_media_mount(row)
        assert recreate_stopped(c,plan,svc,d,'rollback',fence,record)=='restored';assert row['Mounts']==[] and docker.call_count==2
        assert [e for e,v in events]==['create-started','created-stopped','create-started','created-stopped']
    print('ROUTINE_MEDIA_SAME_IMAGE_REPLACEMENT_SELF_TEST=PASS (exact same-image candidate mount and pre-public rollback; mocked Docker)')


def selftest():
    from unittest.mock import patch
    from types import SimpleNamespace
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    expected={'20260101000000_a':'a'*64,rehearsal.MIGRATION:rehearsal.PIN}
    first={'name':'20260101000000_a','sha':'a'*64,'state':'applied'}
    second={'name':rehearsal.MIGRATION,'sha':rehearsal.PIN,'state':'applied'}
    assert ledger_state(expected,[first])=='pending'
    assert ledger_state(expected,[first,second])=='applied'
    for rows in ([first,dict(second,state='unfinished')],[first,dict(second,sha='b'*64)],[first,second,second],[]):reject(lambda:ledger_state(expected,rows))
    c=SimpleNamespace(D=['docker']);m={'IMAGES':{'app':'candidate'}}
    cmd=migration_command(c,m);assert '--network' in cmd and cmd[cmd.index('--network')+1]==authority.NET and '--pull' in cmd and 'never' in cmd and 'candidate' in cmd and 'migrate deploy' in cmd[-1] and 'DATABASE_URL' in cmd[-1] and 'prisma migrate reset' not in cmd[-1]
    plan={'services':[],'config_sha256':{}};calls=[]
    def fenced():raise RuntimeError('FENCE_CLOSED')
    with patch('subprocess.run') as run:
        reject(lambda:recreate_stopped(c,plan,{},P('/unused'),'candidate',fenced,lambda *v:calls.append(v)))
        reject(lambda:start_prepared(c,plan,{},'id','candidate',fenced,lambda *v:calls.append(v)))
        reject(lambda:migrate(c,m,plan,{},'',fenced,lambda *v:calls.append(v),lambda q:'',b''))
        assert not run.called and not calls
    media_replacement_selftest()
    print('CUTOVER_OPERATIONS_SELF_TEST=PASS (ledger classification, command scope, fail-closed operation entry; no host access)')
