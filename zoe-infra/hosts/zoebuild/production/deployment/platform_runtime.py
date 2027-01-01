"""Live guards and service adapters for the combined Web transaction."""
import json
import re
import time
from pathlib import Path

import activation
import application_update_activation as routine
import platform_manifest as spec
import checks
import coordinated_database as db
import coordinated_services as services
import cutover_coordinator as coordinator
import deploy
import mail_release as mail
import platform_replacement as peers
import platform_writer_fence as writers
import storage_release as storage
from coordinated_journal import digest
from deploy import require as need

SHELL=writers.SHELL
SHELL_NETWORK='zoemail-shell-private'
SHELL_FLAGS={'ZOEMAIL_'+k+'_ENABLED':'0' for k in ('PRODUCTION','WORKER','DELIVERY')}


def workload():
    sample=db.query("SET timezone='UTC';"+routine.retained_workload_sql(coordinator.WORKLOAD_SQL))
    counts,sites=routine.retained_workload_evidence(sample)
    need(routine.retained_aware_idle(counts,sites,sample['passive_pending']),'PLATFORM_WORK_IN_FLIGHT')
    financial=db.query("""SELECT json_build_object('owners',json_agg(json_build_array(
        domain,generation,owner,environment) ORDER BY domain),
        'tickets',(SELECT count(*) FROM public."PaymentAdmission")) FROM public."PaymentAuthority" """)
    need(financial==dict(owners=[[n,2,'payment','live'] for n in ('merchant','platform')],tickets=0),
         'PLATFORM_PAYMENT_BUSY_OR_DRIFT')
    return dict(sites=digest(sites),checkpoint=db.query(routine.CHECKPOINT_SQL),financial=financial)


def discovery(rows):
    found={}
    for n in peers.ORDER:
        row=rows[n]
        labels=row['Config']['Labels']
        found[n]=dict(id=row['Id'],image_id=row['Image'],ref=row['Config']['Image'],
                      proposed_candidate=peers.reference(n),networks=sorted(writers.attached(row)),
                      compose_dir=labels[peers.LABEL+'project.working_dir'],
                      compose_files=labels[peers.LABEL+'project.config_files'])
    return found


def admission_targets(cfg,release):
    # One projection per repository. The shell shares Mail's release image,
    # while unchanged companions retain both of their existing slots.
    targets={n:peers.reference(n) for n in peers.ORDER}
    targets[SHELL]=release['images']['zoemail']['image']
    local=storage.tracks(dict(mode='local',config=cfg),{})
    remote=storage.tracks(dict(mode='remote',config=cfg),{})
    for name in local:
        need(name not in targets and name in remote,'PLATFORM_TRACK_SCOPE')
        targets[name]=remote[name]['current']
    return targets


def project(hk,ctx,targets):
    role,host,config=ctx
    hk.require_no_native_recovery(deploy.BASE,role,host)
    need(not hk.stage_reservations(deploy.BASE,role,host) and
         hk.engine.pending_release_admission(deploy.BASE) is None,'PLATFORM_OTHER_ADMISSION')
    report=hk.collect(deploy.BASE,role,host,dict(config,mode='audit'),checks.D)
    need(not report['execution_blocked'],'PLATFORM_RECOVERY_REQUIRED')
    projections={}
    for repo in {hk.engine.repo_of(ref) for ref in targets.values()}:
        requested={n:ref for n,ref in targets.items() if hk.engine.repo_of(ref)==repo}
        need(repo in config['enabled'] and all(hk.belongs(role,repo,n) for n in requested),
             'PLATFORM_UNENROLLED_TRACK')
        review=report['families'][repo]
        projections[repo]=hk.platform_projection(review,requested)
    return projections


def stage(hk,ctx,plan,record,events,slots):
    targets={n:p['candidate'] for n,p in plan['services'].items()}
    ids={}
    for ref in sorted(set(targets.values())):
        event='platform-pull:'+ref
        def verify():
            images,rows=hk.snapshot(checks.D)
            hk.platform_slot_inventory(slots,images,rows,free=True)
            for n,p in plan['services'].items():
                pair=slots[hk.engine.repo_of(p['candidate'])]['projection']['track_slots'][n]
                need(writers.identity(rows[n])==p['identity'] and services.healthy(rows[n]) and
                     pair[-1]==rows[n]['Image'] and len(pair)==2,'PLATFORM_SLOT_DRIFT:'+n)
            return hk.controller_candidate_ids(images,{ref},plan['revision'])
        local=verify()
        hk.engine.registry_digest_proof(checks.D,ref)
        if not local:
            need(not hk.disk_status(checks.D)['admission_block_recommended'],'PLATFORM_DISK_PRESSURE')
            if event not in events:record(event,dict(ref=ref))
            if not verify():db.command(checks.D+['pull','--platform','linux/amd64',ref],timeout=1200)
        ids.update(verify())
        need(ref in ids,'PLATFORM_PULL_UNVERIFIED')
    hk.platform_slot_inventory(slots,*hk.snapshot(checks.D),pulled=True)
    return ids


def network_plan(cfg):
    result={cfg['network']:({},False),'zoehosting-private':({},True),'zoeai-private':({},True)}
    for tenant in cfg['mail']['tenants']:
        result[mail.storage_network(tenant)]=({'zoemail.scope':'mail_storage',
            'zoemail.tenant':mail.route(tenant)},True)
    need(cfg['network']=='zoestorage-private','PLATFORM_STORAGE_NETWORK')
    return result


def networks(cfg,events,record):
    for name,(labels,internal) in network_plan(cfg).items():
        event='platform-network:'+name
        existing=db.command(checks.D+['network','ls','--format','{{.Name}}']).decode().splitlines()
        if name not in existing:
            if event not in events:record(event,dict(name=name))
            options=[arg for k,v in labels.items() for arg in ('--label',k+'='+v)]
            db.command(checks.D+['network','create','--driver','bridge',*options,
                        *(['--internal'] if internal else []),name])
        net,=json.loads(db.command(checks.D+['network','inspect',name]))
        need(net['Name']==name and net['Driver']=='bridge' and net['Internal'] is internal
             and all((net.get('Labels') or {}).get(k)==v for k,v in labels.items()),
             'PLATFORM_NETWORK_IDENTITY')
        allowed=set()
        if name==cfg['network']:
            pg=services.rows()[services.PG]
            allowed.add(pg['Id'])
            if name not in writers.attached(pg):
                link='platform-storage-database-link'
                if link not in events:record(link,dict(id=pg['Id']))
                db.command(checks.D+['network','connect','--alias',services.PG,name,pg['Id']])
                net,=json.loads(db.command(checks.D+['network','inspect',name]))
        need(set(net.get('Containers') or {})==allowed,'PLATFORM_NETWORK_PEERS:'+name)


def shell(row,ref):
    cfg,hc=row['Config'],row['HostConfig']
    flags=[kv for kv in cfg['Env'] if kv.startswith('ZOEMAIL_')]
    need(row['Name']=='/'+SHELL and cfg['Image']==ref and cfg['User']=='node' and
         sorted(flags)==sorted(k+'='+v for k,v in SHELL_FLAGS.items()) and
         set(writers.attached(row))=={SHELL_NETWORK} and not row['Mounts'] and
         hc['Memory']==805306368 and hc['NanoCpus']==1000000000 and hc['CapDrop']==['ALL'] and not hc.get('CapAdd') and not hc['Privileged'] and
         not hc.get('PortBindings') and not hc.get('PublishAllPorts') and
         'no-new-privileges' in hc['SecurityOpt'],'PLATFORM_MAIL_SHELL_SCOPE')


def shell_start(plan,admitted,guard,events,record):
    ref=plan['candidate']
    old=plan['identity']
    guard()
    live=services.rows()
    event='platform-shell-intent'
    backup=SHELL+'-rollback-'+old['id'][:12]
    if event not in events:
        row=live[SHELL]
        shell(row,plan['ref'])
        writers.verify_stopped(SHELL,row)
        need(backup not in live and writers.identity(row)==old,'PLATFORM_MAIL_SHELL_DRIFT')
        record(event,old)
        guard()
        db.command(checks.D+['rename',old['id'],backup])
    # A completed rename can be reconciled independently of the subsequent run.
    # Never submit run twice after a transport failure.
    live=services.rows()
    previous=live.get(backup)
    need(previous and writers.identity(previous)==old and previous['Config']['Image']==plan['ref'],
         'PLATFORM_MAIL_ROLLBACK_DRIFT')
    writers.verify_stopped(backup,previous)
    if 'platform-shell-run' not in events:
        need(SHELL not in live and ref in admitted,'PLATFORM_MAIL_SHELL_COLLISION')
        guard()
        record('platform-shell-run',dict(ref=ref,id=admitted[ref]))
        args=[a for k,v in SHELL_FLAGS.items() for a in ('-e',k+'='+v)]
        db.command(checks.D+['run','-d','--pull','never','--name',SHELL,'--network',SHELL_NETWORK,
            '--user','node','--memory','768m','--cpus','1','--restart','unless-stopped','--cap-drop','ALL',
            '--security-opt','no-new-privileges',*args,ref])
    guard()
    for _ in range(60):
        row=services.rows()[SHELL]
        shell(row,ref)
        need(writers.running(row) and row['Image']==admitted[ref] and row['Id']!=old['id'],
             'PLATFORM_MAIL_SHELL_CANDIDATE')
        result=db.command(checks.D+['exec',row['Id'],'node','-e',
            "fetch('http://127.0.0.1:3006/',{signal:AbortSignal.timeout(4000)}).then(r=>console.log(r.ok)).catch(()=>console.log(false))"])
        if result.strip()==b'true':
            guard()
            need(writers.identity(services.rows()[SHELL])==writers.identity(row),
                 'PLATFORM_MAIL_SHELL_RESTART')
            return writers.identity(row)
        time.sleep(1)
    raise RuntimeError('PLATFORM_MAIL_SHELL_NOT_READY')


def receiver(plan,events,record,guard):
    name=writers.RECEIVER
    old=plan['writers'][name]
    policy=plan['restart_policies'][name]
    guard()
    row=services.rows()[name]
    need(row['Id']==old['id'] and row['Image']==old['image'],'PLATFORM_RECEIVER_DRIFT')
    if 'platform-receiver-intent' not in events:
        writers.verify_stopped(name,row)
        need(policy['Name']=='unless-stopped','PLATFORM_RECEIVER_POLICY')
        record('platform-receiver-intent',old)
        guard()
        db.command(checks.D+['update','--restart=unless-stopped',old['id']])
    if 'platform-receiver-start' not in events:
        row=services.rows()[name]
        need(writers.identity(row)==old and writers.restart_policy(row)==policy and
             row['State']['Status']=='exited' and not row['State']['Running'],
             'PLATFORM_RECEIVER_RESTART_DRIFT')
        guard()
        record('platform-receiver-start',old)
        db.command(checks.D+['start',old['id']])
    for _ in range(60):
        row=services.rows()[name]
        need(row['Id']==old['id'] and writers.restart_policy(row)==policy,'PLATFORM_RECEIVER_REPLACED')
        if services.healthy(row):return writers.identity(row)
        time.sleep(1)
    raise RuntimeError('PLATFORM_RECEIVER_NOT_READY')


def validate_bindings(cfg,passwords):
    """Compare peer secret material in memory only. Never persist Env values."""
    from coordinated_evidence import protected_bytes
    fingerprints={}
    def env(path):
        raw=protected_bytes(Path(path))
        fingerprints[path]=deploy.sha(raw)
        rows=[line.split('=',1) for line in raw.decode().splitlines()
              if line and not line.startswith('#')]
        need(all(len(r)==2 and r[1] for r in rows) and len(dict(rows))==len(rows),
             'PLATFORM_CREDENTIAL_FORMAT')
        return dict(rows)
    def url(role):
        return 'postgresql://'+role+':'+passwords[role]+'@'+services.PG+':5432/zoeskoul'
    ai=env('/etc/zoeai/gateway.env')
    worker=env('/etc/zoeai/worker.env')
    authority=env('/etc/zoehosting/authority-peer.env')
    hosting=env('/etc/zoehosting/worker.env')
    api=env('/etc/zoehosting/api.env')
    need(set(authority)=={'ZOEHOSTING_DELEGATE_SECRET','ZOEHOSTING_JOURNAL_PASSWORD'} and
         authority['ZOEHOSTING_DELEGATE_SECRET']==hosting['ZOEHOSTING_DELEGATE_SECRET'] and
         authority['ZOEHOSTING_JOURNAL_PASSWORD']==passwords['zoehosting_worker'] and
         api['DATABASE_URL']==url('zoehosting_api') and hosting['DATABASE_URL']==url('zoehosting_worker')
         and api['ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID']==hosting['ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID']==db.SYSTEM
         and env('/etc/zoehosting/build-peer.env')=={'ZOEHOSTING_BUILD_SECRET':api['ZOEHOSTING_BUILD_SECRET']},
         'PLATFORM_HOSTING_CREDENTIAL_DRIFT')
    gemini=activation.read_media_secret(activation.GEMINI_HOST,activation.MEDIA_UID,'gemini')
    fingerprints[str(activation.GEMINI_HOST)]=deploy.sha(gemini)
    need(ai.get('OPENAI_API_KEY') and worker.get('OPENAI_API_KEY') and
         not any('GEMINI_API_KEY' in d for d in (worker,ai)),'PLATFORM_AI_PROVIDER_BINDINGS')
    need(ai['ZOEAI_DATABASE_URL']==worker['ZOEAI_DATABASE_URL']==url('zoeai_runtime')
         and ai['ZOEAI_DATA_KEY']==worker['ZOEAI_DATA_KEY'] and 'ZOEAI_BUILD_SECRET' not in worker
         and env('/etc/zoeai/build-peer.env')=={'ZOEAI_BUILD_SECRET':ai['ZOEAI_BUILD_SECRET']}
         and env('/etc/zoestorage/runtime.env')['ZOESTORAGE_DATABASE_URL']==url('zoestorage_runtime'),
         'PLATFORM_SERVICE_CREDENTIAL_DRIFT')
    need(cfg['gateway']['spec']['services'][storage.GATE]['env_file']==['/etc/zoestorage/runtime.env']
         and cfg['keys']=={k:'/etc/zoestorage/'+name+'.env' for k,name in
                             [('zoeai','ai'),('zoebuild','build'),('source','source'),('hosting','hosting')]},
         'PLATFORM_STORAGE_KEY_PATH')
    groups={g['spec']['name']:g['spec'] for g in cfg['remote']}
    build=groups['zoebuild-web']
    for lane,svc in build['services'].items():
        paths=set(svc.get('env_file',[]))
        names={build['networks'][alias]['name'] for alias in svc['networks']}
        need(('/etc/zoehosting/authority-peer.env' in paths)==(lane==storage.BUILD[2])
             and ('/etc/zoehosting/build-peer.env' in paths)==(lane==storage.BUILD[0]),
             'PLATFORM_BUILD_HOSTING_SCOPE')
        if lane in storage.BUILD[:2]:
            need('/etc/zoeai/build-peer.env' in paths and 'zoeai-private' in names
                 and svc['environment']['ZOEAI_INTERNAL_URL']=='http://zoeai:8080',
                 'PLATFORM_BUILD_AI_SCOPE')
    project=groups['zoeai']
    for lane,svc in project['services'].items():
        names={project['networks'][alias]['name'] for alias in svc['networks']}
        role='gateway' if lane=='zoeai' else 'worker'
        expected=['/etc/zoeai/'+role+'.env']
        if lane=='media':expected.append(cfg['keys']['zoeai'])
        volumes=svc.get('volumes',[])
        expected_mounts=[activation.secret_mount(spec.BILLING,spec.BILLING_TARGET)]
        if lane in ('zoeai','media'):expected_mounts.append(activation.gemini_mount())
        need(volumes==expected_mounts,
             'PLATFORM_AI_APPROVAL_MOUNT')
        need(svc['env_file']==expected and services.DB in names
             and ('zoeai-private' in names)==(lane=='zoeai') and not svc.get('ports')
             and svc['read_only'] and svc['cap_drop']==['ALL'] and
             'no-new-privileges:true' in svc['security_opt'],'PLATFORM_AI_RUNTIME_SCOPE')
    registry=Path(spec.BILLING)/'current.json'
    import stat
    for path in (registry.parent,registry):
        info=path.lstat()
        need(path.resolve()==path and info.st_uid==0 and not info.st_mode&0o022 and
             (stat.S_ISDIR(info.st_mode) if path==registry.parent else
              stat.S_ISREG(info.st_mode) and 0<info.st_size<=65536),'PLATFORM_AI_REGISTRY')
    fingerprints[str(registry)]=deploy.sha(registry.read_bytes())
    return digest(fingerprints)


# Use the published gateway's authorization and pricing resolver. This local
# query never dispatches an attempt or sends a provider request.
AI_MODELS="""
const {models}=require('./src/registry.ts')
const {capabilities}=require('@zoeskoul/ai-client/protocol')
const {hasReviewedMediaPrice}=require('@zoeskoul/ai-core/reviewedMediaPricing')
const routes=Object.keys(capabilities).sort().flatMap(capability=>
  models({capability}).map(({provider,model,operation,pricingVersion})=>
    [capability,provider,model,operation??null,pricingVersion??null]))
for(const [capability,provider,model] of routes){
  if(capability.startsWith('media.') &&
     !hasReviewedMediaPrice(capability==='media.image.generate'?'image':'video',model))
    throw Error('PLATFORM_MEDIA_PRICE_MISSING')
}
console.log(JSON.stringify(routes))
"""


def ai_review(expected):
    need(isinstance(expected,list) and all(isinstance(r,list) and len(r)==5 and
         all(isinstance(v,str) and v for v in r[:3]) and
         all(v is None or isinstance(v,str) for v in r[3:]) for r in expected),
         'PLATFORM_AI_REVIEW_FORMAT')
    need(len({tuple(r) for r in expected})==len(expected),'PLATFORM_AI_REVIEW_DUPLICATE')
    need({r[0] for r in expected}==set(spec.CAPABILITIES),'PLATFORM_AI_CAPABILITY_MISSING')
    for capability,provider,model,operation,price in expected:
        if capability in spec.MEDIA_ROUTES:
            need(provider==('openai' if capability=='media.image.generate' else 'gemini'),
                 'PLATFORM_AI_MEDIA_PROVIDER')
        elif capability not in ('research.web.search','chat.respond'):
            need(price,'PLATFORM_AI_PRICE_MISSING')


def ai_capabilities(rows,expected,command=db.command):
    ai_review(expected)
    for lane in storage.AI:
        row=rows['zoeai-'+lane+'-1']
        need(storage.healthy(row),'PLATFORM_AI_NOT_READY')
        result=json.loads(command(checks.D+['exec',row['Id'],'node','--import','tsx','-e',AI_MODELS]))
        served=spec.AI_LANES[lane]
        need([r for r in result if served is None or r[0] in served]==
             [r for r in expected if served is None or r[0] in served],'PLATFORM_AI_CAPABILITY_DRIFT:'+lane)
        mounts=[m for m in row['Mounts'] if m['Destination']==activation.GEMINI_TARGET
                or m.get('Source')==str(activation.GEMINI_HOST)]
        need(len(mounts)==int(lane in ('zoeai','media')) and all(
            m['Source']==str(activation.GEMINI_HOST) and m['Destination']==activation.GEMINI_TARGET
            and not m['RW'] for m in mounts),'PLATFORM_AI_LIVE_MOUNT')
    for lane in storage.BUILD[:2]:
        row=rows['zoebuild-web-'+lane+'-1']
        need(all(k+'='+v in row['Config']['Env'] for k,v in spec.AI_FLAGS.items()) and
             not any(m['Destination']==activation.GEMINI_TARGET for m in row['Mounts']),
             'PLATFORM_BUILD_MEDIA_BINDING')
    return digest(expected)
