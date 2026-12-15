"""Prepare a non-secret, immutable activation plan from a completed host run.
No migration, service replacement, SSH change, or image removal is performed.
"""
import collections, copy, hashlib, json, os, pathlib, pwd, re, socket, stat, subprocess, sys, tarfile, tempfile, urllib.parse
P=pathlib.Path
WEB_PHASES={'stage-images','configuration','receiver-parity','catalog-status','candidate-commercial-configuration','worker-release-check','backup','health'}
INFRA_PHASES={'stage-images','configuration','hosting-runtime-check','backup','health'}
COMPONENTS={'zoebuild-web-zoebuild-1':'app','zoebuild-web-zoebuild-generation-worker-1':'app','zoebuild-web-zoebuild-private-authority-1':'app','zoebuild-web-zoebuild-ingress-signer-1':'signer','zoebuild-runner-runner-1':'runner'}
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def canonical(x):return json.dumps(x,sort_keys=True,separators=(',',':')).encode()
def sha(x):return hashlib.sha256(x).hexdigest()
def read(p):return json.loads(p.read_text())
def safe_root(p,directory=False):
    s=p.lstat();need(not p.is_symlink() and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)) and s.st_uid==0 and not s.st_mode&0o077,'UNSAFE_PREPARED_RUN_PATH')
def check_state(s,role,id,revision):
    expected=WEB_PHASES if role=='web' else INFRA_PHASES
    need(s.get('role')==role and s.get('run_id')==id and s.get('release')==revision and s.get('status')=='prepared' and s.get('current')=='activation-not-authorized','PREPARED_JOURNAL_IDENTITY')
    need(set(s.get('phases',{}))==expected and all(v.get('status')=='passed' for v in s['phases'].values()),'PREPARED_PHASES_INCOMPLETE')
    need(isinstance(s['phases']['backup'].get('evidence'),str),'PREPARED_BACKUP_MISSING')
def overlay(service,ref):return {'services':{service:{'image':ref,'pull_policy':'never'}}}
def check_overlay(base,actual,service,ref):
    wanted=copy.deepcopy(base);wanted['services'][service].update(image=ref,pull_policy='never')
    need(wanted==actual,'COMPOSE_OVERLAY_CHANGED_UNRELATED_CONFIGURATION:'+service)
def compose_json(c,cmd):
    try:return json.loads(c.out(cmd+['--profile','*','config','--format','json']))
    except (subprocess.SubprocessError,ValueError):raise RuntimeError('ACTIVATION_COMPOSE_RESOLUTION_FAILED') from None
# Required private media configuration for routine application deployments.
# Stable host/container paths are a storage contract, not release identities.
MEDIA_STATE_ROOT=P('/var/lib/zoebuild-deploy')
MEDIA_ROOT=MEDIA_STATE_ROOT/'media-secrets'
MEDIA_FILE='zoebuild-media-r2.json'
MEDIA_HOST=MEDIA_ROOT/MEDIA_FILE
MEDIA_TARGET='/home/node/.zoeskoul/secrets/'+MEDIA_FILE
MEDIA_UID=1000
GEMINI_FILE='zoebuild-video-gemini.json'
GEMINI_HOST=MEDIA_ROOT/GEMINI_FILE
GEMINI_TARGET='/home/node/.zoeskoul/secrets/'+GEMINI_FILE
GEMINI_SERVICES=('zoebuild','zoebuild-generation-worker')
PUBLISH_FILE='zoebuild-publish-r2.json'
PUBLISH_HOST=MEDIA_ROOT/PUBLISH_FILE
PUBLISH_TARGET='/home/node/.zoeskoul/secrets/'+PUBLISH_FILE
PUBLISH_SERVICES=('zoebuild-generation-worker',)
SECRET_KINDS=('r2','gemini','publish')

def secret_fields(kind):
    need(kind in SECRET_KINDS,'MEDIA_SECRET_KIND')
    return MEDIA_FIELDS if kind in ('r2','publish') else {'apiKey':r'[A-Za-z0-9_.-]{20,512}'}
MEDIA_FIELDS={'accountId':r'[0-9a-f]{32}','bucket':r'[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])','accessKeyId':r'[A-Za-z0-9]{16,128}','secretAccessKey':r'[A-Za-z0-9+/=_-]{16,256}'}

def media_config(raw,kind="r2"):
    fields=secret_fields(kind)
    def unique(pairs):
        out={}
        for k,v in pairs:
            need(k not in out,'MEDIA_SECRET_INVALID');out[k]=v
        return out
    need(0<len(raw)<=4096,'MEDIA_SECRET_SIZE')
    try:v=json.loads(raw,object_pairs_hook=unique)
    except (ValueError,UnicodeError):raise RuntimeError('MEDIA_SECRET_INVALID') from None
    need(isinstance(v,dict) and set(v)==set(fields) and all(isinstance(v[k],str) and re.fullmatch(p,v[k]) for k,p in fields.items()),'MEDIA_SECRET_INVALID')
    return v

def read_media_secret(path,uid,kind="r2"):
    try:
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and 0<st.st_size<=4096,'MEDIA_SECRET_UNSAFE')
            raw=f.read(4097)
    except OSError:raise RuntimeError('MEDIA_SECRET_MISSING_OR_UNREADABLE') from None
    media_config(raw,kind);return raw

def media_parent(path):
    # No writable or symlinked ancestor under which an unprivileged user can
    # replace the secret directory or its contents.
    need(path.is_absolute() and '..' not in path.parts,'MEDIA_SECRET_PARENT_PATH')
    # Check from the root down so an unsafe ancestor is never traversed.
    for p in reversed((path,*path.parents)):
        try:s=p.lstat()
        except OSError:raise RuntimeError('MEDIA_SECRET_PARENT_UNAVAILABLE:'+str(p)) from None
        need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'MEDIA_SECRET_PARENT_UNSAFE:'+str(p))

def distinct_publish_bucket(media_raw,publish_raw):
    media=media_config(media_raw,'r2');publish=media_config(publish_raw,'publish')
    need((media['accountId'],media['bucket'])!=(publish['accountId'],publish['bucket']),'PUBLISH_BUCKET_MUST_BE_SEPARATE')
    need(media['accessKeyId']!=publish['accessKeyId'] and media['secretAccessKey']!=publish['secretAccessKey'],'PUBLISH_CREDENTIAL_MUST_BE_SEPARATE')

def media_host_ready():
    media_parent(MEDIA_ROOT);safe_root(MEDIA_STATE_ROOT,True);safe_root(MEDIA_ROOT,True)
    media=read_media_secret(MEDIA_HOST,MEDIA_UID)
    if os.path.lexists(GEMINI_HOST):read_media_secret(GEMINI_HOST,MEDIA_UID,"gemini")
    if os.path.lexists(PUBLISH_HOST):distinct_publish_bucket(media,read_media_secret(PUBLISH_HOST,MEDIA_UID,"publish"))

def install_media_secret(host,staging,kind="r2"):
    secret_fields(kind)
    import fcntl
    need(os.geteuid()==0 and socket.gethostname()==host,'MEDIA_PROVISION_HOST')
    need(re.fullmatch(r'/tmp/zb-media\.[A-Za-z0-9]{8}/secret.json',staging),'MEDIA_PROVISION_STAGING')
    path=P(staging);uid=pwd.getpwnam('deploy').pw_uid;st=path.parent.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700,'MEDIA_PROVISION_STAGING_DIR')
    raw=read_media_secret(path,uid,kind)
    base=MEDIA_STATE_ROOT;media_parent(base);safe_root(base,True)
    fd=os.open(base/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise RuntimeError('HOST_DEPLOYMENT_ALREADY_RUNNING') from None
        # Never rotate a live bind-mounted secret as a side effect of provisioning.
        for journal in (base/'runs').glob('*/routine-journal.json'):
            safe_root(journal);need(read(journal)['status'] in ('passed','opened','rolled-back','aborted-before-maintenance','drain-aborted'),'MEDIA_PROVISION_ACTIVE_UPDATE')
        media_parent(MEDIA_ROOT.parent)
        # Refuse ambiguous existing secrets rather than silently migrate or rotate.
        if kind=='r2':need(not os.path.lexists(P('/opt/zoeskoul/secrets/zoebuild-media')/MEDIA_FILE),'MEDIA_PREVIOUS_LOCATION_PRESENT_REVIEW_REQUIRED')
        else:media_host_ready()
        if kind=='publish':distinct_publish_bucket(read_media_secret(MEDIA_HOST,MEDIA_UID),raw)
        if kind=='r2' and os.path.lexists(PUBLISH_HOST):distinct_publish_bucket(raw,read_media_secret(PUBLISH_HOST,MEDIA_UID,'publish'))
        if not os.path.lexists(MEDIA_ROOT):MEDIA_ROOT.mkdir(mode=0o700)
        media_parent(MEDIA_ROOT);safe_root(MEDIA_ROOT,True)
        write_media_secret({'r2':MEDIA_HOST,'gemini':GEMINI_HOST,'publish':PUBLISH_HOST}[kind],raw,MEDIA_UID,MEDIA_UID,kind)
        media_host_ready();print('MEDIA_SECRET_PROVISIONED=PASS CONFIGURATION_ACTIVATED=NO',flush=True)
        if kind=='gemini':print('VIDEO_PROVIDER_SECRET_PROVISIONED=PASS',flush=True)
        if kind=='publish':print('PUBLISH_R2_SECRET_PROVISIONED=PASS',flush=True)
    finally:os.close(fd)

def write_media_secret(path,raw,uid,gid,kind="r2"):
    media_config(raw,kind)
    if os.path.lexists(path):
        import hmac
        need(hmac.compare_digest(read_media_secret(path,uid,kind),raw),'MEDIA_SECRET_ALREADY_EXISTS_NO_ROTATION')
        return
    tmpfd,tmp=tempfile.mkstemp(prefix='.media-',dir=path.parent)
    try:
        with os.fdopen(tmpfd,'wb') as f:
            f.write(raw);f.flush();os.fchown(f.fileno(),uid,gid);os.fchmod(f.fileno(),0o600);os.fsync(f.fileno())
        os.link(tmp,path,follow_symlinks=False)
    finally:os.unlink(tmp)
    sync=os.open(path.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(sync)
    finally:os.close(sync)

def secret_mount(host,target):return {'type':'bind','source':str(host),'target':target,'read_only':True,'bind':{'create_host_path':False}}
def media_mount():return secret_mount(MEDIA_HOST,MEDIA_TARGET)
def gemini_mount():return secret_mount(GEMINI_HOST,GEMINI_TARGET)
def publish_mount():return secret_mount(PUBLISH_HOST,PUBLISH_TARGET)
def media_mounts(service):
    return [media_mount()]+([gemini_mount()] if service in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST) else [])+([publish_mount()] if service in PUBLISH_SERVICES and os.path.lexists(PUBLISH_HOST) else [])
# Explicit, non-secret runtime settings only; never copy credentials between services.
RUNTIME_POLICY_KEYS={'fly_max_gateways','multipart_customer_upload','managed_replacement','runtime_dependency_export','project_thumbnails'}
def runtime_policy(value):
    need(isinstance(value,dict) and bool(value) and set(value)<=RUNTIME_POLICY_KEYS,'UPDATE_RUNTIME_POLICY_SCOPE')
    for k,v in value.items():
        need((type(v) is int and 1<=v<=9007199254740991) if k=='fly_max_gateways' else type(v) is bool,'UPDATE_RUNTIME_POLICY_VALUE:'+k)
    return value

def runtime_environment(policy,service):
    if policy is None:return {}
    runtime_policy(policy)
    if service not in GEMINI_SERVICES:return {}
    names={'fly_max_gateways':'ZOEBUILD_FLY_MAX_GATEWAYS','multipart_customer_upload':'ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD','managed_replacement':'ZOEBUILD_MANAGED_REPLACEMENT','runtime_dependency_export':'ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT','project_thumbnails':'ZOEBUILD_PROJECT_THUMBNAILS_ENABLED'}
    # The server thumbnail gate compares against the literal string 'true'.
    # Only editor Web serves thumbnails or admits a capture request.
    return {names[k]:('true' if v else 'false') if k=='project_thumbnails' else str(int(v))
            for k,v in policy.items()
            if (k!='runtime_dependency_export' or service=='zoebuild-generation-worker')
            and (k!='project_thumbnails' or service=='zoebuild')}

def media_overlay(service,ref,policy=None):
    doc=overlay(service,ref);target=doc['services'][service];target['volumes']=media_mounts(service)
    env=runtime_environment(policy,service)
    if env:target['environment']=env
    return doc

def media_volumes(service):
    rows=service.get('volumes',[]);need(isinstance(rows,list) and all(isinstance(v,dict) and isinstance(v.get('target'),str) for v in rows),'MEDIA_VOLUME_FORMAT')
    for v in rows:
        target=P(v['target']);need(target.is_absolute(),'MEDIA_VOLUME_FORMAT')
        for wanted in (P(MEDIA_TARGET),P(GEMINI_TARGET),P(PUBLISH_TARGET)):
            need(target==wanted or (target not in wanted.parents and wanted not in target.parents),'MEDIA_CONFLICTING_MOUNT')
    return rows

def normalize_media_mount(v):
    v=copy.deepcopy(v);bind=v.get('bind',{})
    if bind.get('propagation')=='rprivate':bind.pop('propagation')
    return v

def check_media_overlay(base,actual,service,ref,policy=None):
    wanted=copy.deepcopy(base);s=wanted['services'][service];before=media_volumes(s);after=media_volumes(actual['services'][service]);expected={v['target']:v for v in media_mounts(service)}
    targets={MEDIA_TARGET,GEMINI_TARGET,PUBLISH_TARGET}
    for target in targets:
        old=[v for v in before if v['target']==target];new=[v for v in after if v['target']==target];mount=expected.get(target)
        need(len(old)<=1 and all(normalize_media_mount(v)==mount for v in old),'MEDIA_EXISTING_MOUNT_SCOPE')
        need(len(new)==(1 if mount else 0) and all(normalize_media_mount(v)==mount for v in new),'MEDIA_MOUNT_SCOPE')
    need([v for v in before if v['target'] not in targets]==[v for v in after if v['target'] not in targets],'MEDIA_UNRELATED_MOUNTS')
    s.update(image=ref,pull_policy='never',volumes=after)
    env=runtime_environment(policy,service)
    if env:s['environment']={**(s.get('environment') or {}),**env}
    need(wanted==actual,'MEDIA_UNRELATED_CONFIGURATION')

def verify_media_mount(row):
    service=row.get('Config',{}).get('Labels',{}).get('com.docker.compose.service');expected={v['target']:v for v in media_mounts(service)}
    for target in (MEDIA_TARGET,GEMINI_TARGET,PUBLISH_TARGET):
        matches=[v for v in row.get('Mounts',[]) if v.get('Destination')==target];mount=expected.get(target)
        need(len(matches)==(1 if mount else 0) and all(v.get('Type')=='bind' and v.get('Source')==mount['source'] and v.get('RW') is False for v in matches),'MEDIA_LIVE_MOUNT_SCOPE')

MEDIA_RUNTIME_PROBE="""const fs=require('node:fs'),os=require('node:os'),p=require('node:path');const path=p.join(os.homedir(),'.zoeskoul','secrets','zoebuild-media-r2.json');if(path!=='/home/node/.zoeskoul/secrets/zoebuild-media-r2.json'||process.getuid()!==1000)process.exit(1);const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&511)!==384||s.uid!==process.getuid()||s.size<1||s.size>4096)process.exit(1);const c=JSON.parse(fs.readFileSync(fd,'utf8'));if(!c||Object.keys(c).sort().join(',')!=='accessKeyId,accountId,bucket,secretAccessKey'||typeof c.accountId!=='string'||!/^[0-9a-f]{32}$/.test(c.accountId)||typeof c.bucket!=='string'||!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(c.bucket)||typeof c.accessKeyId!=='string'||!/^[A-Za-z0-9]{16,128}$/.test(c.accessKeyId)||typeof c.secretAccessKey!=='string'||!/^[A-Za-z0-9+\\/=_-]{16,256}$/.test(c.secretAccessKey))process.exit(1)}finally{fs.closeSync(fd)}"""

GEMINI_RUNTIME_PROBE="""const fs=require('node:fs'),p='/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json';if(process.getuid()!==1000||require('node:os').homedir()!=='/home/node')process.exit(1);const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&511)!==384||s.uid!==process.getuid()||s.nlink!==1||s.size<1||s.size>4096)process.exit(1);const v=JSON.parse(fs.readFileSync(fd,'utf8'));if(!v||Object.keys(v).join(',')!=='apiKey'||typeof v.apiKey!=='string'||!/^[A-Za-z0-9_.-]{20,512}$/.test(v.apiKey))process.exit(1);if(process.env.GEMINI_API_KEY?.trim()&&process.env.GEMINI_API_KEY.trim()!==v.apiKey)process.exit(1)}finally{fs.closeSync(fd)}"""

PUBLISH_RUNTIME_PROBE=MEDIA_RUNTIME_PROBE.replace(MEDIA_FILE,PUBLISH_FILE)

def media_image_probe(c,ref):
    media_host_ready()
    for host,target,probe in [(MEDIA_HOST,MEDIA_TARGET,MEDIA_RUNTIME_PROBE)]+([(GEMINI_HOST,GEMINI_TARGET,GEMINI_RUNTIME_PROBE)] if os.path.lexists(GEMINI_HOST) else [])+([(PUBLISH_HOST,PUBLISH_TARGET,PUBLISH_RUNTIME_PROBE)] if os.path.lexists(PUBLISH_HOST) else []):
        subprocess.run(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','128m','--mount','type=bind,src='+str(host)+',dst='+target+',readonly','--entrypoint','node',ref,'-e',probe],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    print('MEDIA_CANDIDATE_SECRET_READ=PASS NO_PROVIDER_WRITES=YES',flush=True)

def media_live_probe(c,row):
    media_host_ready();verify_media_mount(row)
    service=row.get('Config',{}).get('Labels',{}).get('com.docker.compose.service')
    for probe in [MEDIA_RUNTIME_PROBE]+([GEMINI_RUNTIME_PROBE] if service in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST) else [])+([PUBLISH_RUNTIME_PROBE] if service in PUBLISH_SERVICES and os.path.lexists(PUBLISH_HOST) else []):
        subprocess.run(c.D+['exec',row['Id'],'node','-e',probe],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)


def service_plan(c,m,name,work,media=False,policy=None):
    row,cmd,service=c.checked_config(name);e=m['SERVICES'][name];target=e['compose_service'];ref=m['IMAGES'][COMPONENTS[name]]
    image=c.inspect(c.D,'image',ref);need(c.valid_image(image,ref),'CANDIDATE_IMAGE_IDENTITY')
    old=c.inspect(c.D,'image',row['Image']);repo=ref.split('@')[0]
    refs=[v for v in old.get('RepoDigests',[]) if v.startswith(repo+'@sha256:') and re.fullmatch(r'[a-f0-9]{64}',v.split(':')[-1])]
    need(len(refs)==1 and c.inspect(c.D,'image',refs[0])['Id']==row['Image'],'ROLLBACK_IMAGE_AMBIGUOUS:'+name)
    before=compose_json(c,cmd);need(before['services'][target]==service,'COMPOSE_CHANGED_DURING_PLAN')
    overlays={}
    for mode,im in (('candidate',ref),('rollback',refs[0])):
        with_media=media and mode=='candidate'
        if with_media:
            need(COMPONENTS[name]=='app','MEDIA_SERVICE_SCOPE');media_host_ready()
            live_uid_home=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',"console.log(JSON.stringify([process.getuid(),require('node:os').homedir()]))"],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=20)
            need(json.loads(live_uid_home)==[MEDIA_UID,'/home/node'],'MEDIA_RUNTIME_IDENTITY')
            if target in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST):
                configured=[v.split('=',1)[1].strip() for v in row['Config'].get('Env',[]) if v.startswith('GEMINI_API_KEY=')]
                key=media_config(read_media_secret(GEMINI_HOST,MEDIA_UID,'gemini'),'gemini')['apiKey']
                need(len(configured)<=1 and (not configured or not configured[0] or configured[0]==key),'VIDEO_EXISTING_CREDENTIAL_CONFLICT')
        doc=media_overlay(target,im,policy) if with_media else overlay(target,im);p=work/(name+'-'+mode+'.json');p.write_bytes(canonical(doc)+b'\n');os.chmod(p,0o600)
        resolved=compose_json(c,cmd+['-f',str(p)])
        if with_media:check_media_overlay(before,resolved,target,im,policy)
        else:check_overlay(before,resolved,target,im)
        overlays[mode]=doc
    print('ACTIVATION_SERVICE_OVERLAYS=PASS '+name,flush=True)
    return {'name':name,'project':e['compose_project'],'service':target,'working_directory':e['compose_working_dir'],'compose_files':e['compose_config_files'].split(','),'old_container_id':row['Id'],'old_image_id':row['Image'],'rollback_image':refs[0],'candidate_image':ref,'candidate_image_id':image['Id'],'overlays':overlays}

def ledger_compare(expected,rows,pending_allowed):
    need(isinstance(rows,list),'LEDGER_ROWS')
    seen=collections.defaultdict(list)
    for r in rows:
        n=r['name'];h=r['sha'];s=r['state'];need(n in expected and re.fullmatch('[a-f0-9]{64}',h) and s in ('applied','rolled_back','unfinished'),'LEDGER_ROW_INVALID')
        seen[n].append((h,s))
    applied=set()
    for n,rs in seen.items():
        done=[h for h,s in rs if s=='applied'];need(len(done)<=1 and not any(s=='unfinished' for _,s in rs),'LEDGER_UNFINISHED_OR_DUPLICATE')
        if done:need(done[0]==expected[n],'LEDGER_CHECKSUM_MISMATCH');applied.add(n)
        need(not any(s=='rolled_back' for _,s in rs) or bool(done),'LEDGER_UNRECONCILED_ROLLBACK')
    pending=sorted(set(expected)-applied)
    need(applied==set(sorted(expected)[:len(applied)]) and pending==pending_allowed,'UNEXPECTED_PENDING_MIGRATIONS')
    return {'applied':len(applied),'pending':[{ 'name':n,'sha256':expected[n]} for n in pending]}

def migration_inventory(c,ref):
    # Read candidate SQL bytes in a network-isolated, non-spending process.
    js="const f=require('fs'),p=require('path'),h=require('crypto');const d='/app/packages/db/prisma/migrations';const o={};for(const n of f.readdirSync(d)){const q=p.join(d,n,'migration.sql');if(f.existsSync(q))o[n]=h.createHash('sha256').update(f.readFileSync(q)).digest('hex')}console.log(JSON.stringify(o));"
    raw=subprocess.check_output(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--entrypoint','node',ref,'-e',js],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60);expected=json.loads(raw)
    need(isinstance(expected,dict) and bool(expected) and all(isinstance(n,str) and re.fullmatch(r'[A-Za-z0-9_-]+',n) and isinstance(h,str) and re.fullmatch(r'[a-f0-9]{64}',h) for n,h in expected.items()),'MIGRATION_INVENTORY_FORMAT')
    return expected

def web_plan(c,m,spec):
    expected=migration_inventory(c,m['IMAGES']['app'])
    need(len(expected)==spec['migration_count'] and sha(canonical(expected))==spec['migration_manifest_sha256'],'CANDIDATE_MIGRATION_BYTES_MISMATCH')
    sql='''BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'major',current_setting('server_version_num')::int/10000,'system_id',(SELECT system_identifier::text FROM pg_control_system()),'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
SELECT json_agg(json_build_object('name',migration_name,'sha',checksum,'state',CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled_back' WHEN finished_at IS NOT NULL THEN 'applied' ELSE 'unfinished' END)) FROM public._prisma_migrations;
SELECT json_build_object('pending_publications',(SELECT count(*) FROM public."BuildHostedPublicationOperation" o WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL),'active_hosted_selections',(SELECT count(*) FROM public."BuildHostedActivation" WHERE "deploymentId" IS NOT NULL),'queued_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='queued'),'running_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='running'),'checkpoints',(SELECT count(*) FROM public."ZoeBuildAgentCheckpoint"),'media_states',(SELECT COALESCE(json_object_agg(state,n),'{}'::json) FROM (SELECT state,count(*) n FROM public."BuildMediaGenerationJob" GROUP BY state) q),'fly_states',(SELECT COALESCE(json_object_agg(status,n),'{}'::json) FROM (SELECT status::text,count(*) n FROM public."BuildResource" WHERE provider='zoebuild-fly-preview-v1' GROUP BY status) q),'valid_tutoring_index',(SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='TutoringSessionDocument' AND c.relname='TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKe_key' AND i.indisvalid AND i.indisunique),'old_tutoring_index',(to_regclass('public."TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKey_to"') IS NOT NULL)::int);
ROLLBACK;'''
    lines=subprocess.check_output(c.D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=40).splitlines();need(len(lines)==3,'LEDGER_SQL_OUTPUT')
    ident,rows,counts=map(json.loads,lines);need(ident=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'read_only':'on','primary':True},'PLATFORM_DB_IDENTITY')
    ledger=ledger_compare(expected,rows,spec['pending_platform_migrations']);need(counts['valid_tutoring_index']==1 and counts['old_tutoring_index']==0,'HISTORICAL_INDEX_DRIFT')
    print('CANDIDATE_MIGRATIONS='+str(len(expected))+'/'+str(spec['migration_count'])+'_PASS',flush=True)
    for name in spec['pending_platform_migrations']:print('PENDING_PLATFORM_MIGRATION='+name,flush=True)
    # Validate only the existing migration authority descriptor, not its password or DB write capability.
    p=P(pwd.getpwnam('deploy').pw_dir)/'.local/share/zoeskoul-db17-hotfix/db5a-stage/migration-url'
    safe=p.is_file() and not p.is_symlink() and p.stat().st_uid in (0,pwd.getpwnam('deploy').pw_uid) and not p.stat().st_mode&0o077
    if safe:
        try:
            u=urllib.parse.urlsplit(p.read_text().strip());safe=(u.scheme,u.hostname,u.port,u.path,u.username)==('postgresql','zoeskoul-postgres17',5432,'/zoeskoul','zoeskoul_migrate') and bool(u.password)
        except (ValueError,OSError):safe=False
    return {'ledger':ledger,'workloads_sample':counts,'migration_authority_descriptor':'valid' if safe else 'review-required','migration_applied':False}

def rootless(c,user):
    p=pwd.getpwnam(user);need(p.pw_uid!=0,'ROOTLESS_USER_IDENTITY');d=['/usr/sbin/runuser','-u',user,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',f'XDG_RUNTIME_DIR=/run/user/{p.pw_uid}','/usr/bin/docker','--host',f'unix:///run/user/{p.pw_uid}/docker.sock'];sec=json.loads(c.out(d+['info','--format','{{json .SecurityOptions}}']));need(any(x.split(',')[0]=='name=rootless' for x in sec),'EXECUTOR_NOT_ROOTLESS');return p,d

def hosting_plan(c,m,d):
    p,rd=rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(rd),'HOSTING_EXECUTOR_NOT_EMPTY')
    projects=P(p.pw_dir)/'.zoeskoul/production-publish-v1/projects';need(not projects.is_symlink() and (not projects.exists() or (projects.is_dir() and not any(projects.iterdir()))),'HOSTING_PROJECTS_NOT_EMPTY')
    policy=P('/etc/zoebuild-hosting/runtime.json');need(c.file_digest(policy)==m['HOSTING_POLICY_SHA'],'HOSTING_POLICY_DRIFT');old=read(policy);need(old['image']==m['OLD_RUNTIME'] and old['revision']==m['OLD_REV'],'HOSTING_OLD_IMAGE_DRIFT')
    for ref in (old['image'],m['IMAGES']['runtime']):need(ref in c.inspect(rd,'image',ref).get('RepoDigests',[]),'HOSTING_IMAGE_MISSING')
    need(c.valid_image(c.inspect(rd,'image',m['IMAGES']['runtime']),m['IMAGES']['runtime']),'HOSTING_CANDIDATE_IDENTITY')
    unit=P('/etc/systemd/system/zoebuild-committed-gateway.service');need(unit.is_file() and not unit.is_symlink() and unit.stat().st_uid==0 and not unit.stat().st_mode&0o022,'GATEWAY_UNIT_UNSAFE')
    wd=c.out(['systemctl','show','zoebuild-committed-gateway.service','-p','WorkingDirectory','--value']);need(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',wd),'OLD_CONTROLLER_PATH')
    need(c.out(['systemctl','is-active','zoebuild-committed-gateway.service'])=='active','GATEWAY_INACTIVE')
    need(c.out(['systemctl','show','zoebuild-committed-gateway.service','-p','FragmentPath','--value'])==str(unit),'GATEWAY_UNIT_PATH')
    code=P(wd);need(code.is_dir() and not code.is_symlink() and code.stat().st_uid==0 and not code.stat().st_mode&0o022,'OLD_CONTROLLER_UNSAFE')
    bundle=d/'hosting.tar.gz';need(c.file_digest(bundle)==m['BUNDLE_SHA'],'HOSTING_BUNDLE_DRIFT')
    with tarfile.open(bundle,'r:gz') as t:
        items=t.getmembers();need(len(items)==16 and all(x.isfile() and re.fullmatch(r'CONTROLLER.sha256|install-hosting.sh|controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',x.name) for x in items) and len({x.name for x in items})==16,'CONTROLLER_BUNDLE_INVENTORY')
        manifest=t.extractfile('CONTROLLER.sha256').read();pins={}
        for line in manifest.decode('ascii').splitlines():
            h,n=line.split('  ',1);need(n.startswith('controller/') and n not in pins and sha(t.extractfile(n).read())==h,'CONTROLLER_PIN_MISMATCH');pins[n]=h
        need(len(pins)==14 and set(pins)=={x.name for x in items if x.name.startswith('controller/')},'CONTROLLER_PIN_INVENTORY')
    target='/opt/zoebuild-hosting-'+sha(manifest)[:16];need(wd!=target,'CONTROLLER_ALREADY_SWITCHED')
    targetpath=P(target)
    if os.path.lexists(targetpath):
        need(targetpath.is_dir() and not targetpath.is_symlink() and targetpath.stat().st_uid==0 and not targetpath.stat().st_mode&0o022,'CONTROLLER_TARGET_UNSAFE')
        need(all(c.file_digest(targetpath/P(n).name)==h for n,h in pins.items()),'CONTROLLER_TARGET_DRIFT')
    # Preserve the original key and all options; do not output or store key material.
    auth=P(p.pw_dir)/'.ssh/authorized_keys';s=auth.lstat();need(stat.S_ISREG(s.st_mode) and not auth.is_symlink() and s.st_uid in (0,p.pw_uid) and not s.st_mode&0o022,'HOSTING_AUTHORIZED_KEYS_UNSAFE')
    text=auth.read_bytes().decode('utf-8');lines=[x for x in text.splitlines() if x.strip() and not x.lstrip().startswith('#')];cmd=f'command="/usr/bin/python3 -B {wd}/production_hosted_control.py --ssh"';need(len(lines)==1 and cmd in lines[0] and bool(re.search(r'(?:^|,)restrict(?:,|\s)',lines[0])) and text.count(cmd)==1,'HOSTING_FORCED_COMMAND_SCOPE')
    updated=text.replace(cmd,cmd.replace(wd,target));u=unit.read_bytes().decode('utf-8');w='WorkingDirectory='+wd;x='ExecStart=/usr/bin/python3 -B '+wd+'/production_gateway.py';need(u.count(w+'\n')==1 and u.count(x+'\n')==1,'GATEWAY_UNIT_COMMAND_SCOPE')
    new_unit=u.replace(w+'\n','WorkingDirectory='+target+'\n').replace(x+'\n',x.replace(wd,target)+'\n');new_policy=dict(old,image=m['IMAGES']['runtime'],revision=m['SHA'])
    ex,ed=rootless(c,'zoebuild-exec');need(ex.pw_uid!=p.pw_uid,'EXECUTOR_UID_COLLISION');snap=c.snapshot(ed)
    print('HOSTING_CONTROLLER_SWITCH_PLAN=PASS',flush=True)
    return {'old_controller':wd,'new_controller':target,'controller_pins':pins,'old_runtime':old['image'],'new_runtime':new_policy['image'],'candidate_policy':new_policy,'old_policy_sha256':c.file_digest(policy),'gateway_unit_sha256':c.file_digest(unit),'candidate_gateway_unit_sha256':sha(new_unit.encode()),'authorized_keys_sha256':sha(text.encode()),'candidate_authorized_keys_sha256':sha(updated.encode()),'runner_executor_container_count':len(snap),'runner_executor_running_count':sum(bool(r[2]) for r in snap.values()),'hosted_executor_empty':True}

def validate_spec(spec,revision):
    need(isinstance(spec,dict) and set(spec)=={'schema','release','migration_count','migration_manifest_sha256','pending_platform_migrations'},'ACTIVATION_SPEC_FIELDS')
    need(spec['schema']==1 and spec['release']==revision and type(spec['migration_count']) is int and spec['migration_count']>0 and re.fullmatch('[a-f0-9]{64}',spec['migration_manifest_sha256']),'ACTIVATION_SPEC_IDENTITY')
    pending=spec['pending_platform_migrations'];need(isinstance(pending,list) and len(pending)<=spec['migration_count'] and all(isinstance(n,str) and re.fullmatch('[0-9]{14}_[A-Za-z0-9_]+',n) for n in pending) and pending==sorted(set(pending)),'ACTIVATION_SPEC_PENDING')
    return spec

def host(role,hostname,id,mhash,spec_json):
    need(os.geteuid()==0 and socket.gethostname()==hostname and role in ('web','infra') and re.fullmatch('[a-f0-9]{64}',id),'ACTIVATION_PLAN_HOST_IDENTITY');os.umask(0o077)
    base=P('/var/lib/zoebuild-deploy');d=base/'runs'/id
    for p in (base,base/'runs',d):safe_root(p,True)
    for name in ('deploy.py','checks.py','catalog.py','release.json','hosting.tar.gz','package.sha256','state.json'):safe_root(d/name)
    need((d/'package.sha256').read_text().strip()==id and sha((d/'release.json').read_bytes())==mhash,'PREPARED_PACKAGE_IDENTITY')
    sys.path.insert(0,str(d));import deploy as engine;import checks as c
    m=engine.manifest(d/'release.json');need(m['HOSTS'][role][1]==hostname,'PREPARED_MANIFEST_HOST');c.configure(m);spec=validate_spec(json.loads(spec_json),m['SHA'])
    fd=engine.lock(base/'deployment.lock')
    try:
        s=read(d/'state.json');check_state(s,role,id,m['SHA']);engine.verify_backup(role,s['phases']['backup']['evidence']);engine.health(role)
        for p,h in m['CONFIGS'][role].items():need(c.file_digest(P(p))==h,'LIVE_CONFIG_DRIFT')
        before=c.snapshot(c.D)
        with tempfile.TemporaryDirectory(prefix='zb-activation-plan-') as tmp:
            plans=[service_plan(c,m,n,P(tmp)) for n in sorted(COMPONENTS) if (role=='web' and n.startswith('zoebuild-web-')) or (role=='infra' and n=='zoebuild-runner-runner-1')]
        extra=web_plan(c,m,spec) if role=='web' else hosting_plan(c,m,d)
        need(c.snapshot(c.D)==before,'SERVICE_INVENTORY_DRIFT_DURING_PLAN')
        plan={'schema':1,'role':role,'release':m['SHA'],'prepared_run':id,'prepared_state_sha256':c.file_digest(d/'state.json'),'backup':s['phases']['backup']['evidence'],'config_sha256':m['CONFIGS'][role],'services':plans,'details':extra,'activation_spec':spec,'activation_authorized':False,'rollback_compatibility_verified':False}
        h=sha(canonical(plan));dest=d/('activation-plan-'+h+'.json')
        if dest.exists():safe_root(dest);need(read(dest)==plan,'ACTIVATION_PLAN_CONFLICT')
        else:engine.atomic(dest,plan)
        print(json.dumps(plan,indent=2,sort_keys=True),flush=True);print('ACTIVATION_PLAN_SHA256='+h,flush=True);print('ACTIVATION_PLAN=PASS ROLE='+role,flush=True);print('NO_SERVICE_RESTART_OR_DATABASE_MIGRATION=YES',flush=True)
    finally:os.close(fd)

def media_selftest():
    from unittest.mock import patch
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError):return
        raise AssertionError('MEDIA_EXPECTED_REJECTION')
    data={'accountId':'a'*32,'bucket':'fixture-media','accessKeyId':'b'*32,'secretAccessKey':'c'*64};raw=canonical(data)
    assert media_config(raw)==data
    for invalid in (b'{',b'{}',b'x'*4097,canonical(dict(data,bucket='BAD')),canonical(dict(data,accessKeyId=12)),raw[:-1]+b',"bucket":"other"}'):
        reject(lambda:media_config(invalid))
    with tempfile.TemporaryDirectory() as t:
        d=P(t).resolve();f=d/'secret.json';uid=os.getuid();gid=os.getgid()
        write_media_secret(f,raw,uid,gid);st=f.stat();assert st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and read_media_secret(f,uid)==raw
        write_media_secret(f,raw,uid,gid);assert f.stat().st_ino==st.st_ino
        reject(lambda:write_media_secret(f,canonical(dict(data,secretAccessKey='d'*64)),uid,gid));assert f.read_bytes()==raw
        link=d/'link';link.symlink_to(f);reject(lambda:read_media_secret(link,uid));reject(lambda:read_media_secret(f,uid+1));os.chmod(f,0o644);reject(lambda:read_media_secret(f,uid));os.chmod(f,0o600)
        hard=d/'hard';os.link(f,hard);reject(lambda:read_media_secret(f,uid));hard.unlink();assert not list(d.glob('.media-*'))
    # The configured path is inside the already protected deployment root.
    assert MEDIA_ROOT.parent==MEDIA_STATE_ROOT and MEDIA_HOST.parent==MEDIA_ROOT
    from types import SimpleNamespace
    chain=list(reversed((MEDIA_ROOT,*MEDIA_ROOT.parents)))
    good=SimpleNamespace(st_mode=stat.S_IFDIR|0o700,st_uid=0)
    seen=[]
    def fake_stat(path):
        seen.append(path);return good
    with patch.object(P,'lstat',fake_stat):media_parent(MEDIA_ROOT)
    assert seen==chain
    for wrong in (SimpleNamespace(st_mode=stat.S_IFDIR|0o770,st_uid=0),SimpleNamespace(st_mode=stat.S_IFDIR|0o700,st_uid=1000),SimpleNamespace(st_mode=stat.S_IFLNK|0o777,st_uid=0)):
        seen=[]
        def bad_stat(path):
            seen.append(path);return wrong if path==MEDIA_STATE_ROOT else good
        with patch.object(P,'lstat',bad_stat):
            try:media_parent(MEDIA_ROOT)
            except RuntimeError as e:assert str(e)=='MEDIA_SECRET_PARENT_UNSAFE:'+str(MEDIA_STATE_ROOT)
            else:raise AssertionError('UNSAFE_MEDIA_PARENT_ACCEPTED')
        assert seen[-1]==MEDIA_STATE_ROOT and MEDIA_ROOT not in seen
    print('MEDIA_PROTECTED_PARENT_SELF_TEST=PASS (root-first checks, owner/mode/symlink denial, canonical deployment root; no host access)')
    base={'services':{'web':{'image':'same','environment':{'KEEP':'same'},'volumes':[{'type':'volume','source':'data','target':'/other'}]},'keep':{'image':'unchanged'}}}
    planned=copy.deepcopy(base);planned['services']['web'].update(image='same',pull_policy='never',volumes=base['services']['web']['volumes']+[media_mount()]);check_media_overlay(base,planned,'web','same');check_media_overlay(planned,planned,'web','same')
    for edit in (lambda x:x['services']['web']['volumes'][-1].update(read_only=False),lambda x:x['services']['web']['volumes'][-1].update(source='/wrong'),lambda x:x['services']['web']['volumes'].append(media_mount()),lambda x:x['services']['web']['volumes'][0].update(source='changed'),lambda x:x['services']['keep'].update(image='bad'),lambda x:x['services']['web']['environment'].update(KEEP='changed'),lambda x:x['services']['web']['volumes'].append({'target':'/home/node'})):
        bad=copy.deepcopy(planned);edit(bad);reject(lambda:check_media_overlay(base,bad,'web','same'))
    row={'Mounts':[{'Type':'bind','Source':str(MEDIA_HOST),'Destination':MEDIA_TARGET,'RW':False}]};verify_media_mount(row);bad=copy.deepcopy(row);bad['Mounts'][0]['RW']=True;reject(lambda:verify_media_mount(bad))
    from types import SimpleNamespace
    c=SimpleNamespace(D=['docker']);ref='fixture-image'
    with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
        media_image_probe(c,ref);cmd=run.call_args.args[0];assert '--network' in cmd and cmd[cmd.index('--network')+1]=='none' and '--read-only' in cmd and '--mount' in cmd and 'readonly' in cmd[cmd.index('--mount')+1]
        media_live_probe(c,dict(row,Id='fixture'));assert run.call_args.args[0][:4]==['docker','exec','fixture','node'];assert data['secretAccessKey'] not in str(run.call_args_list)
    gem=canonical({'apiKey':'x'*39});assert media_config(gem,'gemini')=={'apiKey':'x'*39}
    auth='AQ.'+'x'*40;assert media_config(canonical({'apiKey':auth}),'gemini')=={'apiKey':auth}
    for bad in (auth+'\n',auth+' ',auth+'\t',auth+'/'):reject(lambda:media_config(canonical({'apiKey':bad}),'gemini'))
    for invalid in (b'{}',canonical({'apiKey':'short'}),canonical({'apiKey':'x'*39,'extra':1}),b'{"apiKey":"x","apiKey":"y"}'):
        reject(lambda:media_config(invalid,'gemini'))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'gemini.json';write_media_secret(f,gem,os.getuid(),os.getgid(),'gemini');assert read_media_secret(f,os.getuid(),'gemini')==gem
        reject(lambda:write_media_secret(f,canonical({'apiKey':'z'*39}),os.getuid(),os.getgid(),'gemini'))
        assert f.read_bytes()==gem
    with patch('os.path.lexists',side_effect=lambda p:p==GEMINI_HOST):
        assert media_mounts('zoebuild')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-generation-worker')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-private-authority')==[media_mount()]
        b={'services':{'zoebuild':{'image':'old','environment':{'keep':'yes'}}}};a=copy.deepcopy(b);a['services']['zoebuild'].update(image='new',pull_policy='never',volumes=media_mounts('zoebuild'));check_media_overlay(b,a,'zoebuild','new')
        a['services']['zoebuild']['volumes'][1]['read_only']=False;reject(lambda:check_media_overlay(b,a,'zoebuild','new'))
    pub=canonical(dict(data,bucket='fixture-publish',accessKeyId='d'*32,secretAccessKey='e'*64));assert media_config(pub,'publish')['bucket']=='fixture-publish';distinct_publish_bucket(raw,pub)
    reject(lambda:distinct_publish_bucket(raw,raw))
    reject(lambda:distinct_publish_bucket(raw,canonical(dict(data,bucket='fixture-publish'))))
    reject(lambda:distinct_publish_bucket(raw,canonical(dict(data,accessKeyId='d'*32,secretAccessKey='e'*64))))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'publish.json';write_media_secret(f,pub,os.getuid(),os.getgid(),'publish');assert read_media_secret(f,os.getuid(),'publish')==pub
        reject(lambda:write_media_secret(f,canonical(dict(data,bucket='other-publish')) ,os.getuid(),os.getgid(),'publish'))
    with patch('os.path.lexists',side_effect=lambda p:p in (GEMINI_HOST,PUBLISH_HOST)):
        assert media_mounts('zoebuild')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-generation-worker')==[media_mount(),gemini_mount(),publish_mount()] and media_mounts('zoebuild-private-authority')==[media_mount()]
        for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
            b={'services':{service:{'image':'old','environment':{'keep':'yes'}}}};a=copy.deepcopy(b);a['services'][service].update(image='new',pull_policy='never',volumes=media_mounts(service));check_media_overlay(b,a,service,'new')
            row={'Config':{'Labels':{'com.docker.compose.service':service}},'Mounts':[{'Type':'bind','Source':v['source'],'Destination':v['target'],'RW':False} for v in media_mounts(service)]};verify_media_mount(row)
            if service=='zoebuild-generation-worker':
                row['Mounts'].pop();reject(lambda:verify_media_mount(row))
            else:
                row['Mounts'].append({'Type':'bind','Source':str(PUBLISH_HOST),'Destination':PUBLISH_TARGET,'RW':False});reject(lambda:verify_media_mount(row))
                a['services'][service]['volumes'].append(publish_mount());reject(lambda:check_media_overlay(b,a,service,'new'))
        with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
            media_image_probe(c,ref);assert run.call_count==3 and PUBLISH_TARGET in str(run.call_args_list)
    print('PUBLISH_SECRET_CONFIGURATION_SELF_TEST=PASS (separate bucket and credentials, worker-only bind, no rotation; no host access)')
    print('VIDEO_SECRET_CONFIGURATION_SELF_TEST=PASS (shared secret transport, scoped mounts, no rotation; no host access)')
    print('ROUTINE_MEDIA_CONFIGURATION_SELF_TEST=PASS (strict secret schema and permissions, atomic no-overwrite, exact read-only mount, same-image delta, redacted probes; no host access)')


def runtime_policy_selftest():
    from unittest.mock import patch
    import application_update as app,cutover_operations as ops
    policy={'fly_max_gateways':4,'multipart_customer_upload':True,'managed_replacement':True,'runtime_dependency_export':True,'project_thumbnails':True}
    ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('RUNTIME_POLICY_EXPECTED_REJECTION')
    assert app.stage_arguments('a'*40,ref,None,policy=policy)['runtime_policy']==policy
    assert 'runtime_policy' not in app.stage_arguments('a'*40,ref,None)
    for bad in ({},{'fly_max_gateways':True},{'fly_max_gateways':0},{'fly_max_gateways':9007199254740992},{'managed_replacement':1},{'runtime_dependency_export':1},{'project_thumbnails':1},{'project_thumbnails':'true'},{'DATABASE_URL':'bad'}):reject(lambda:runtime_policy(bad))
    runner='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64
    assert app.stage_arguments('a'*40,ref,runner,policy=policy)['runtime_policy']==policy
    reject(lambda:app.stage_arguments('a'*40,None,runner,policy=policy))
    assert runtime_environment(policy,'runner')=={}
    for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
        env=runtime_environment(policy,service)
        assert bool(env)==(service!='zoebuild-private-authority')
        assert ('ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT' in env)==(service=='zoebuild-generation-worker')
        key='ZOEBUILD_PROJECT_THUMBNAILS_ENABLED'
        assert env.get(key)==('true' if service=='zoebuild' else None)
        assert runtime_environment({'project_thumbnails':False},service)==({key:'false'} if service=='zoebuild' else {})
        assert key not in runtime_environment({'managed_replacement':True},service)
        with patch(__name__+'.media_mounts',return_value=[]):
            base={'services':{service:{'image':'old','environment':{'SECRET':'fixture'},'volumes':[]}}}
            after=copy.deepcopy(base);after['services'][service].update(image=ref,pull_policy='never');after['services'][service]['environment'].update(env)
            check_media_overlay(base,after,service,ref,policy)
            bad=copy.deepcopy(after);bad['services'][service]['environment']['SECRET']='changed';reject(lambda:check_media_overlay(base,bad,service,ref,policy))
            svc={'service':service,'name':'zoebuild-web-'+service+'-1','candidate_image':ref,'overlays':{'candidate':media_overlay(service,ref,policy)}}
            plan={'release':{'runtime_policy':policy}}
            assert ops.has_media(svc,'candidate',plan)
            ops.verify_runtime_env({'Config':{'Env':[k+'='+v for k,v in env.items()]}},svc,'candidate',plan)
            if env:reject(lambda:ops.verify_runtime_env({'Config':{'Env':[]}},svc,'candidate',plan))
    print('RUNTIME_POLICY_SELF_TEST=PASS (scope, reviewed overlay, retained secret, live environment verification; mocked host operations)')


def selftest():
    runtime_policy_selftest()
    def reject(f):
        try:f()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    r={'services':{'a':{'image':'old','environment':{'SECRET':'not-for-output'}},'b':{'image':'keep'}}};a=copy.deepcopy(r);a['services']['a'].update(image='new',pull_policy='never');check_overlay(r,a,'a','new')
    for edit in (lambda x:x['services']['a']['environment'].update(SECRET='bad'),lambda x:x['services']['b'].update(image='wrong'),lambda x:x['services']['a'].update(pull_policy='always')):
        bad=copy.deepcopy(a);edit(bad);reject(lambda:check_overlay(r,bad,'a','new'))
    exp={'a':'a'*64,'b':'b'*64};row={'name':'a','sha':'a'*64,'state':'applied'};need(ledger_compare(exp,[row],['b'])['applied']==1,'LEDGER_TEST')
    for rows in ([dict(row,sha='b'*64)],[row,row],[dict(row,state='unfinished')],[dict(row,state='rolled_back')],[dict(row,name='foreign')]):reject(lambda:ledger_compare(exp,rows,['b']))
    state={'role':'web','run_id':'x','release':'y','status':'prepared','current':'activation-not-authorized','phases':{n:{'status':'passed','evidence':'p'} for n in WEB_PHASES}};check_state(state,'web','x','y');reject(lambda:check_state(dict(state,status='running'),'web','x','y'));reject(lambda:check_state(state,'infra','x','y'))
    spec={'schema':1,'release':'y','migration_count':2,'migration_manifest_sha256':'a'*64,'pending_platform_migrations':['20260101000000_test']};validate_spec(spec,'y');reject(lambda:validate_spec(dict(spec,release='wrong'),'y'));reject(lambda:validate_spec(dict(spec,pending_platform_migrations=['bad']),'y'))
    media_selftest()
    print('ACTIVATION_PLAN_SELF_TEST=PASS (overlay, ledger, prepared-state guards; no host access)')
if __name__=='__main__':
    try:host(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('ACTIVATION_PLAN_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
