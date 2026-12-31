"""Payment-owned handoff for the canonical image admission transaction.

The operator front end verifies CI provenance and source schema compatibility
and supplies an exact approved plan. The activate
entry point owns the canonical lock, image reservation and replacement journal.
No unapproved standalone production CLI is exposed.
"""
import json
import os
import re
import subprocess
import time
import tempfile
from pathlib import Path
from types import SimpleNamespace

import checks
import coordinated_database as db
import coordinated_host_review as review
import coordinated_services as services
import coordinated_evidence as evidence
import cutover_operations as ops
from application_update import schema_hash

PAYMENT = services.PAYMENT
REPO = 'ghcr.io/jhector1/zoeskoul-payment'
RETAINED = (services.RELAY, services.PRIVATE, services.EDGE, services.APP)
MIGRATION = '20261231120000_payment_release_fence'
OPS = {'begin': ('public.payment_release_fence_begin($1,$2,$3)', 3),
       'status': ('public.payment_release_fence_status($1)', 1),
       'finish': ('public.payment_release_fence_finish($1)', 1)}


def owner_for(hk, plan, approval):
    hk.need(set(plan)=={'revision','targets','baseline','database','retained','stripe','relay_ip','migrations','database_image','schema_sha256','candidate_compose_sha256','compose_render_sha256'}
            and hk.engine.digest(plan)==approval,'PAYMENT_RELEASE_PLAN_APPROVAL')
    d=plan['database'];stripe=plan['stripe'];retained=plan['retained']
    hk.need(set(d)=={'system_id','platform_generation','merchant_generation'}
            and re.fullmatch(r'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:[0-9a-f]{64}',plan['database_image'])
            and all(hk.engine.HEX.fullmatch(plan[k]) for k in ('schema_sha256','candidate_compose_sha256','compose_render_sha256'))
            and isinstance(plan['migrations'],dict) and MIGRATION in plan['migrations']
            and all(re.fullmatch('[A-Za-z0-9_-]+',n) and hk.engine.HEX.fullmatch(v) for n,v in plan['migrations'].items())
            and set(retained)==set(RETAINED)
            and all(set(r)=={'id','image','started'} and hk.engine.HEX.fullmatch(r['id'])
                    and hk.engine.ID.fullmatch(r['image']) and isinstance(r['started'],str) and r['started'] for r in retained.values())
            and set(stripe)=={'id','events'} and re.fullmatch('we_[A-Za-z0-9]+',stripe['id'])
            and isinstance(stripe['events'],list) and stripe['events'] and all(isinstance(x,str) for x in stripe['events'])
            and re.fullmatch(r'[0-9]{1,3}(?:\.[0-9]{1,3}){3}',plan['relay_ip']), 'PAYMENT_RELEASE_PLAN_SCOPE')
    return dict(kind='payment-release',plan_sha256=approval,**d)


class DatabaseFence:
    """Existing restricted operator login; credentials only through stdin.

    The owner binds the database system and unchanged authority generations.
    Read-only root observations never transition authority or clear tickets.
    """
    def __init__(self, hk, plan, image, operator_file):
        self.hk=hk;self.plan=plan;self.image=image
        self.url=db.credential(evidence.protected_bytes(operator_file,16384),db.OPERATOR)

    def verify(self):
        h=self.hk;d=self.plan['database'];s=db.query(review.DB_SQL)
        h.need(s['database']=='zoeskoul' and s['system_id']==d['system_id'] and s['replica'] is False
               and s['read_only']=='on' and s['authority_table'] and s['admission_table']
               and not any(review.migration_review(s,self.plan['migrations']).values()),'PAYMENT_RELEASE_DATABASE_DRIFT')
        a=db.query('SELECT json_build_object(\'rows\',coalesce(json_agg(json_build_array(domain,generation,owner,environment) ORDER BY domain),\'[]\')) FROM public."PaymentAuthority"')
        h.need(a['rows']==[[k,d[k+'_generation'],'payment','live'] for k in ('merchant','platform')],
               'PAYMENT_RELEASE_AUTHORITY_DRIFT')
        # Obtain the private DB endpoint from its actual container; never accept
        # an operator-provided IP or connection-string override.
        row=checks.inspect(h.engine.D,'container',review.PG)
        ip=row['NetworkSettings']['Networks'][db.authority.NET]['IPAddress']
        h.need(row['State']['Running'] and bool(ip),'PAYMENT_RELEASE_DATABASE_ENDPOINT')
        return ip

    def verify_login(self):
        ip=self.verify()
        client=db.Database(self.image,{db.OPERATOR:self.url},{},self.plan['migrations'],ip)
        sql=db.IDENTITY+", has_function_privilege(current_user,'public.payment_release_fence_begin(text,integer,integer)','EXECUTE') AND has_function_privilege(current_user,'public.payment_release_fence_status(text)','EXECUTE') AND has_function_privilege(current_user,'public.payment_release_fence_finish(text)','EXECUTE') AS release_allowed"
        rows=client.node(db.LOGIN,[self.url,sql,[]])
        self.hk.need(isinstance(rows,list) and len(rows)==1 and set(rows[0])=={'actor','login','db','ip','primary_db','major','release_allowed'}
                     and all(rows[0][k]==v for k,v in dict(actor=db.OPERATOR,login=db.OPERATOR,db='zoeskoul',ip=ip,primary_db=True,release_allowed=True).items())
                     and type(rows[0]['major']) is int and rows[0]['major']>=17,'PAYMENT_RELEASE_OPERATOR_LOGIN')

    def verify_no_competing(self, expected):
        result=db.query('SELECT json_build_object(\'tokens\',coalesce(json_agg(token),\'[]\')) FROM public."PaymentReleaseFence" WHERE "activeSlot"=1')
        self.hk.need(result['tokens']==[] or expected is not None and result['tokens']==[expected], 'PAYMENT_RELEASE_COMPETING_DATABASE_FENCE')

    def call(self, op, token):
        h=self.hk;d=self.plan['database'];ip=self.verify()
        h.need(op in OPS and h.engine.HEX.fullmatch(token),'PAYMENT_RELEASE_FENCE_OPERATION')
        expression,n=OPS[op];values=[token]
        if op=='begin':values.extend([d['platform_generation'],d['merchant_generation']])
        h.need(len(values)==n,'PAYMENT_RELEASE_FENCE_ARGUMENTS')
        # CASE makes the database identity guard part of the SQL expression.
        sql=("SELECT CASE WHEN session_user='zoeskoul_payment_operator' AND current_user=session_user "
             "AND current_database()='zoeskoul' AND NOT pg_is_in_recovery() "
             f"AND host(inet_server_addr())=${n+1} THEN {expression} END AS value")
        client=db.Database(self.image,{db.OPERATOR:self.url},{},self.plan['migrations'],ip)
        result=client.node(db.LOGIN,[self.url,sql,values+[ip]])
        h.need(isinstance(result,list) and len(result)==1 and set(result[0])=={'value'}
               and result[0]['value'] is not None,'PAYMENT_RELEASE_OPERATOR_IDENTITY')
        return result[0]['value']


def status(hk, fence, doc):
    value=fence.call('status',doc['id']);o=doc['intent']['owner']
    hk.need(isinstance(value,dict) and set(value)=={'token','state','platformGeneration','merchantGeneration','admissions'}
            and value['token']==doc['id'] and value['state'] in ('fenced','released')
            and value['platformGeneration']==o['platform_generation'] and value['merchantGeneration']==o['merchant_generation']
            and type(value['admissions']) is int and value['admissions']>=0,'PAYMENT_RELEASE_FENCE_DRIFT')
    return value


def continuity(hk, plan, docker):
    rows={n:checks.inspect(docker,'container',n) for n in (PAYMENT,*RETAINED)};r=rows[PAYMENT]
    hk.need(all(row['Name']=='/'+n for n,row in rows.items()),'PAYMENT_RELEASE_CONTAINER_SCOPE')
    im=checks.inspect(docker,'image',plan['database_image'])
    hk.need(im['Id']==rows[services.APP]['Image'] and plan['database_image'] in (im.get('RepoDigests') or []),
            'PAYMENT_RELEASE_DATABASE_HELPER_DRIFT')
    for name,expected in plan['retained'].items():
        row=rows[name]
        hk.need(services.healthy(row) and dict(id=row['Id'],image=row['Image'],started=row['State']['StartedAt'])==expected,
                'PAYMENT_RELEASE_RETAINED_DRIFT:'+name)
    baseline=plan['baseline'][PAYMENT];labels=r['Config']['Labels']
    is_old=r['Image']==baseline['image_id']
    expected_hash=baseline['compose_sha256'] if is_old else plan['candidate_compose_sha256']
    hk.need(labels.get('com.docker.compose.project')=='zoeskoul-payment'
            and labels.get('com.docker.compose.service')=='payment'
            and labels.get('com.docker.compose.config-hash')==expected_hash
            and (r['Id']==baseline['container_id'] if is_old else r['Config']['Image']==plan['targets'][0][3]),
            'PAYMENT_RELEASE_COMPOSE_DRIFT')
    hk.need(rows[services.RELAY]['NetworkSettings']['Networks'][services.STRIPE]['IPAddress']==plan['relay_ip'],
            'PAYMENT_RELEASE_RELAY_ADDRESS_DRIFT')
    env=r['Config']['Env'];d=plan['database']
    required={'PAYMENT_RUNTIME':'canonical','PAYMENT_ENVIRONMENT':'live','PAYMENT_RUN_WORKER':'0',
              'PAYMENT_DB_SYSTEM_ID':d['system_id'],'PAYMENT_DATABASE':'zoeskoul',
              'PAYMENT_PLATFORM_GENERATION':str(d['platform_generation']),'PAYMENT_MERCHANT_GENERATION':str(d['merchant_generation']),
              'PAYMENT_PUBLIC_ORIGIN':'https://payments.zoeskoul.com','PAYMENT_INTERNAL_ORIGIN':services.ORIGIN}
    hk.need(services.healthy(r) and r['State'].get('Health',{}).get('Status')=='healthy'
            and all([x for x in env if x.startswith(k+'=')]==[k+'='+v] for k,v in required.items())
            and not r['HostConfig'].get('Privileged') and not r['HostConfig'].get('PortBindings')
            and set(r['NetworkSettings']['Networks'])=={services.PAYNET,services.DB,services.HANDOFF,services.ALIAS,services.STRIPE}
            and r['HostConfig'].get('ExtraHosts')==['api.stripe.com:'+plan['relay_ip']], 'PAYMENT_RELEASE_LIVE_SCOPE')
    # /ready admits financial work, so it MUST NOT be used while fenced.
    js="fetch('http://127.0.0.1:3010/health',{signal:AbortSignal.timeout(5000)}).then(async r=>{const j=await r.json();if(!r.ok||j.service!=='payment'||j.alive!==true)process.exit(1)}).catch(()=>process.exit(1))"
    subprocess.run(docker+['exec',r['Id'],'node','-e',js],check=True,stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    db.command(docker+['exec',r['Id'],'node','-e',services.TLS,plan['relay_ip']])
    services.stripe_endpoint(PAYMENT,plan['stripe'],evidence.TARGET)


def prepare(hk, base, role, host, config, plan, approval, operator_file, docker, *, drain_seconds=180):
    """Reserve/pull and fence/drain; caller must hold the shared lock."""
    owner=owner_for(hk,plan,approval)
    hk.admission_intent(role,host,config,plan['revision'],plan['targets'],plan['baseline'],owner=owner)
    old=plan['baseline'][PAYMENT]['image'];candidate=plan['targets'][0][3]
    hk.need(old!=candidate,'PAYMENT_RELEASE_FORWARD_REQUIRED')
    fence=DatabaseFence(hk,plan,plan['database_image'],operator_file);fence.verify_login()
    active=hk.engine.pending_release_admission(base)
    fence.verify_no_competing(active['id'] if active is not None else None);continuity(hk,plan,docker)
    # Payment is a standalone Next.js runtime. Reuse the retained canonical
    # database helper, not a guessed schema or tools inside Payment. The owning
    # controller must independently compare old/new source schema and CI.
    client=db.Database(plan['database_image'],{},{},plan['migrations'],None)
    hk.need(client.node(db.IMAGE_INVENTORY)==plan['migrations'],'PAYMENT_RELEASE_IMAGE_LEDGER_DRIFT')
    a=schema_hash(SimpleNamespace(D=docker),plan['database_image'])
    hk.need(hk.engine.HEX.fullmatch(a) and a==plan['schema_sha256'],'PAYMENT_RELEASE_SCHEMA_DRIFT')
    doc,ids=hk.admission_prepare_and_pull(base,role,host,config,plan['revision'],plan['targets'],plan['baseline'],docker,owner=owner)
    hk.need(ids[candidate]!=plan['baseline'][PAYMENT]['image_id'],'PAYMENT_RELEASE_FORWARD_REQUIRED')
    hk.need(hk.engine.pending_release_admission(base)==doc,'PAYMENT_RELEASE_RESERVATION_DRIFT')
    hk.need(fence.call('begin',doc['id'])=='fenced','PAYMENT_RELEASE_FENCE_BEGIN')
    deadline=time.monotonic()+drain_seconds
    while True:
        s=status(hk,fence,doc);hk.need(s['state']=='fenced','PAYMENT_RELEASE_FENCE_LOST')
        if s['admissions']==0:break
        hk.need(time.monotonic()<deadline,'PAYMENT_RELEASE_DRAIN_REQUIRED')
        time.sleep(2)
    hk.admission_verify_pulled(base,doc,docker);continuity(hk,plan,docker)
    s=status(hk,fence,doc)
    hk.need(s['state']=='fenced' and s['admissions']==0,'PAYMENT_RELEASE_DRAIN_REQUIRED')
    return doc


def finish(hk, base, doc, journal, plan, approval, operator_file, docker):
    """Release only after exact replacement proof; retry lost replies safely.

    If readiness fails after release, keep the image reservation. Never
    re-fence using a released token or silently repeat a container restart.
    """
    owner=owner_for(hk,plan,approval);intent=doc['intent']
    hk.need(intent.get('owner')==owner and all(intent[k]==plan[k] for k in ('revision','targets','baseline')),
            'PAYMENT_RELEASE_OWNER_DRIFT')
    hk.verify_direct_admission(base,doc,Path(journal),docker,payment=True)
    continuity(hk,plan,docker)
    fence=DatabaseFence(hk,plan,plan['database_image'],operator_file)
    s=status(hk,fence,doc)
    if s['state']=='fenced':
        hk.need(s['admissions']==0,'PAYMENT_RELEASE_DRAIN_REQUIRED')
        hk.need(fence.call('finish',doc['id'])=='released','PAYMENT_RELEASE_FENCE_FINISH')
    hk.need(status(hk,fence,doc)['state']=='released','PAYMENT_RELEASE_NOT_RELEASED')
    # Now financial admission is open: use the canonical private readiness
    # and unsigned/invalid worker-auth checks, never fabricate a signed sweep.
    services.probes(plan['relay_ip'])
    hk.verify_direct_admission(base,doc,Path(journal),docker,payment=True)
    continuity(hk,plan,docker)
    hk.admission_archive(base,doc,'replaced',str(journal))


def compose_env():
    env=dict(os.environ)
    for k in ('DOCKER_HOST','DOCKER_CONTEXT','COMPOSE_FILE','COMPOSE_PROJECT_NAME','COMPOSE_ENV_FILES'):
        env.pop(k,None)
    env.update(COMPOSE_REMOVE_ORPHANS='false',COMPOSE_IGNORE_ORPHANS='true')
    return env


def compose_review(hk, reference, overlay, docker):
    """Render from the current live Compose labels, changing only image/pull policy."""
    row=checks.inspect(docker,'container',PAYMENT);labels=row['Config']['Labels'];wd=Path(labels['com.docker.compose.project.working_dir'])
    hk.need(wd.is_absolute() and wd.is_dir() and wd.resolve()==wd,'PAYMENT_RELEASE_COMPOSE_DIRECTORY')
    def paths(key):
        values=[str((wd/x).resolve()) for x in labels.get(key,'').split(',') if x and x!='<no value>']
        hk.need(len(values)==len(set(values)) and all(Path(x).is_file() for x in values),'PAYMENT_RELEASE_COMPOSE_FILES')
        return values
    files=paths('com.docker.compose.project.config_files');env=paths('com.docker.compose.project.environment_file')
    if str(overlay) in files:
        hk.need(files[-1]==str(overlay),'PAYMENT_RELEASE_COMPOSE_OVERLAY_ORDER');files=files[:-1]
    hk.need(bool(files),'PAYMENT_RELEASE_COMPOSE_FILES')
    cmd=ops.compose_command(SimpleNamespace(D=docker),dict(project='zoeskoul-payment',working_directory=str(wd),compose_files=files))
    for f in env:cmd+=['--env-file',f]
    cmd+=['--profile','*'];candidate=cmd+['-f',str(overlay)]
    def output(c):return subprocess.check_output(c,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60,env=compose_env())
    def render(c):return json.loads(output(c+['config','--format','json']))['services']['payment']
    before=render(cmd);after=render(candidate);ref=reference
    hk.need(after==dict(before,image=ref,pull_policy='never')
            and not before.get('ports') and not before.get('build') and not before.get('privileged') and not before.get('network_mode')
            and before.get('container_name')==PAYMENT and 'docker.sock' not in json.dumps(before.get('volumes',[])),
            'PAYMENT_RELEASE_COMPOSE_DELTA')
    def service_hash(c):
        words=output(c+['config','--hash','payment']).decode().split()
        hk.need(len(words)==2 and words[0]=='payment' and hk.engine.HEX.fullmatch(words[1]),'PAYMENT_RELEASE_COMPOSE_HASH')
        return words[1]
    return candidate,before,service_hash(cmd),service_hash(candidate)


def compose_commands(hk, plan, overlay, docker):
    cmd,before,old_hash,new_hash=compose_review(hk,plan['targets'][0][3],overlay,docker)
    hk.need(checks.inspect(docker,'image',before['image'])['Id']==plan['baseline'][PAYMENT]['image_id']
            and hk.engine.digest(before)==plan['compose_render_sha256'],'PAYMENT_RELEASE_COMPOSE_DELTA')
    hk.need(old_hash==plan['baseline'][PAYMENT]['compose_sha256'] and new_hash==plan['candidate_compose_sha256'],
            'PAYMENT_RELEASE_COMPOSE_HASH')
    return cmd


def activate_locked(hk,base,role,host,config,plan,approval,operator_file,docker):
    """Execute or resume an approved single-service replacement under the lock.

    A missing/stopped or unrecognized container after an interrupted Compose
    operation is a recovery blocker, not permission to restart blindly.
    """
    owner=owner_for(hk,plan,approval)
    intent=hk.admission_intent(role,host,config,plan['revision'],plan['targets'],plan['baseline'],owner=owner)
    h=hk.engine;active=h.pending_release_admission(base)
    hk.need(active is None or active['intent']==intent,'PAYMENT_RELEASE_RESERVATION_CONFLICT')
    parent=base/'direct-rollouts';parent.mkdir(mode=0o700,exist_ok=True);h.safe_dir(parent)
    folder=parent/('fast-'+plan['revision'][:9]+'-'+approval);folder.mkdir(mode=0o700,exist_ok=True);h.safe_dir(folder)
    def bind(path,value):
        if path.exists() or path.is_symlink():hk.need(h.safe_json(path)==value,'PAYMENT_RELEASE_PERSISTED_PLAN_DRIFT')
        else:hk.atomic_config(path,value)
    bind(folder/'payment-plan.json',plan)
    overlay=folder/(PAYMENT+'.json');bind(overlay,{'services':{'payment':{'image':plan['targets'][0][3],'pull_policy':'never'}}})
    journal=folder/'journal.json';events=[{'event':'prepared','service':None},{'event':'replace-intent','service':PAYMENT},
        {'event':'image-replaced','service':PAYMENT},{'event':'images-replaced','service':None}]
    def record(n):hk.atomic_config(journal,dict(revision=plan['revision'],targets=plan['targets'],baseline=plan['baseline'],events=events[:n]))
    if journal.exists() or journal.is_symlink():
        j=h.safe_json(journal);n=len(j['events'])
        hk.need(1<=n<=4 and j==dict(revision=plan['revision'],targets=plan['targets'],baseline=plan['baseline'],events=events[:n]),
                'PAYMENT_RELEASE_JOURNAL_DRIFT')
    else:record(1);n=1
    if active is None and n>1:
        # A completed archive is historical evidence, never a request to replay
        # activation or a claim about the current live service.
        matches=list(base.glob('release-admission-'+h.digest(intent)+'-replaced-*.json'))
        hk.need(n==4 and len(matches)==1,'PAYMENT_RELEASE_HISTORICAL_REVIEW_REQUIRED')
        receipt=h.safe_json(matches[0]);hk.need(receipt['reservation']['intent']==intent and receipt['reservation']['id']==h.digest(intent)
            and receipt['outcome']=='replaced' and receipt['journal']==str(journal)
            and matches[0].name=='release-admission-'+h.digest(intent)+'-replaced-'+h.digest(receipt)[:16]+'.json',
            'PAYMENT_RELEASE_ARCHIVE_DRIFT')
        return 'historical-complete'
    cmd=compose_commands(hk,plan,overlay,docker)
    row=checks.inspect(docker,'container',PAYMENT);baseline=plan['baseline'][PAYMENT]
    old=row['Id']==baseline['container_id'] and row['Image']==baseline['image_id']
    if old:
        hk.need(n<=2,'PAYMENT_RELEASE_JOURNAL_LIVE_DRIFT')
        doc=prepare(hk,base,role,host,config,plan,approval,operator_file,docker)
        hk.need(compose_commands(hk,plan,overlay,docker)==cmd,'PAYMENT_RELEASE_COMPOSE_DRIFT')
        hk.admission_verify_pulled(base,doc,docker)
        fence=DatabaseFence(hk,plan,plan['database_image'],operator_file)
        state=status(hk,fence,doc)
        hk.need(state['state']=='fenced' and state['admissions']==0,'PAYMENT_RELEASE_FENCE_LOST')
        record(2)
        # No dependencies, pulls, builds, migrations, public ingress or relay restart.
        subprocess.run(cmd+['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','240','payment'],
                       check=True,stdin=subprocess.DEVNULL,timeout=300,env=compose_env())
    else:
        hk.need(active is not None and n>=2,'PAYMENT_RELEASE_UNREVIEWED_REPLACEMENT');doc=active
    # A lost Compose response may be finalized ONLY if the approved candidate
    # and its exact persistent overlay are live; never rerun a started candidate.
    row=checks.inspect(docker,'container',PAYMENT);ref=plan['targets'][0][3]
    im=checks.inspect(docker,'image',ref);labels=row['Config']['Labels']
    hk.need(row['Id']!=baseline['container_id'] and row['Image']==im['Id'] and row['Config']['Image']==ref
            and str(overlay) in labels.get('com.docker.compose.project.config_files','').split(','),
            'PAYMENT_RELEASE_REPLACEMENT_UNCERTAIN')
    continuity(hk,plan,docker)
    hk.need(compose_commands(hk,plan,overlay,docker)==cmd,'PAYMENT_RELEASE_COMPOSE_DRIFT')
    record(4);finish(hk,base,doc,journal,plan,approval,operator_file,docker)
    return 'complete'


def activate(hk, plan, approval, operator_file):
    """Host-local entry point for the future provenance-bound operator front end."""
    base=hk.engine.BASE;fd=hk.engine.acquire_deployment_lock(base)
    try:
        role,host,config=hk.admission_context()
        return activate_locked(hk,base,role,host,config,plan,approval,Path(operator_file),hk.engine.D)
    finally:os.close(fd)


def review_plan(hk, base, role, host, config, revision, reference, migrations, source_schema, operator_file, docker):
    """Read-only host review. No candidate pull, container replacement or DB write."""
    h=hk.engine
    hk.need(role=='web' and h.pending_release_admission(base) is None and not h.stage_reservations(base,role,host),
            'PAYMENT_RELEASE_RECOVERY_REQUIRED')
    rows={n:checks.inspect(docker,'container',n) for n in (PAYMENT,*RETAINED)}
    row=rows[PAYMENT];image=checks.inspect(docker,'image',row['Image']);labels=row['Config']['Labels']
    def exact_ref(im,repo):
        refs=hk.registry_refs(im,repo);hk.need(len(refs)==1,'PAYMENT_RELEASE_LIVE_DIGEST');return refs[0]
    old=exact_ref(image,REPO);oldrev=image['Config']['Labels']['org.opencontainers.image.revision']
    hk.need(re.fullmatch('[a-f0-9]{40}',oldrev) and oldrev!=revision and old!=reference,'PAYMENT_RELEASE_FORWARD_REQUIRED')
    baseline={PAYMENT:dict(container_id=row['Id'],image=old,image_id=row['Image'],revision=oldrev,
                          compose_sha256=labels['com.docker.compose.config-hash'])}
    targets=[[PAYMENT,'zoeskoul-payment','payment',reference,REPO]]
    d=db.query(review.DB_SQL)
    a=db.query('SELECT json_build_object(\'rows\',coalesce(json_agg(json_build_array(domain,generation,owner,environment) ORDER BY domain),\'[]\')) FROM public."PaymentAuthority"')['rows']
    hk.need(len(a)==2 and [r[0] for r in a]==['merchant','platform'] and all(r[2:]==['payment','live'] for r in a),'PAYMENT_RELEASE_AUTHORITY_DRIFT')
    database=dict(system_id=d['system_id'],merchant_generation=a[0][1],platform_generation=a[1][1])
    helper=exact_ref(checks.inspect(docker,'image',rows[services.APP]['Image']),'ghcr.io/jhector1/zoeskoul-zoebuild')
    retained={n:dict(id=rows[n]['Id'],image=rows[n]['Image'],started=rows[n]['State']['StartedAt']) for n in RETAINED}
    endpoints=json.loads(db.command(docker+['exec',PAYMENT,'node','-e',services.ENDPOINTS]))
    matches=[r for r in endpoints if r[1] in (evidence.WEBHOOK,evidence.TARGET)]
    hk.need(len(matches)==1 and matches[0][1:4]==[evidence.TARGET,'enabled',True],'PAYMENT_RELEASE_STRIPE_SCOPE')
    stripe=dict(id=matches[0][0],events=sorted(matches[0][4]))
    relay_ip=rows[services.RELAY]['NetworkSettings']['Networks'][services.STRIPE]['IPAddress']
    with tempfile.TemporaryDirectory(prefix='payment-review-',dir=base) as tmp:
        overlay=Path(tmp)/'candidate.json'
        hk.atomic_config(overlay,{'services':{'payment':{'image':reference,'pull_policy':'never'}}})
        _,before,old_hash,new_hash=compose_review(hk,reference,overlay,docker)
        hk.need(old_hash==baseline[PAYMENT]['compose_sha256'] and checks.inspect(docker,'image',before['image'])['Id']==row['Image'],
                'PAYMENT_RELEASE_COMPOSE_DRIFT')
    plan=dict(revision=revision,targets=targets,baseline=baseline,database=database,retained=retained,stripe=stripe,relay_ip=relay_ip,
              migrations=migrations,database_image=helper,schema_sha256=source_schema,candidate_compose_sha256=new_hash,
              compose_render_sha256=h.digest(before))
    owner=owner_for(hk,plan,h.digest(plan));hk.admission_intent(role,host,config,revision,targets,baseline,owner=owner)
    fence=DatabaseFence(hk,plan,helper,operator_file);fence.verify_login();fence.verify_no_competing(None);continuity(hk,plan,docker)
    client=db.Database(helper,{},{},migrations,None)
    hk.need(client.node(db.IMAGE_INVENTORY)==migrations and schema_hash(SimpleNamespace(D=docker),helper)==source_schema,
            'PAYMENT_RELEASE_SCHEMA_DRIFT')
    return plan
