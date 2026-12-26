"""Candidate Runner's existing operator admission marker, not a second gate.
Internal cutover adapter. Callers must hold the host deployment lock and a
coordinator-owned authorization/fence; no CLI or remote bootstrap.
"""
import copy, json, os, pathlib, stat, subprocess, time
import activation
P=pathlib.Path
HOST=P('/var/lib/zoebuild-deploy/runner-admission')
TARGET='/run/zoebuild-preview-admission'
NAME='zoebuild-runner-runner-1'
MARKER='open'

def need(ok,msg):
    if not ok:raise RuntimeError(msg)

def check_dir(path):
    s=path.lstat()
    need(path.resolve()==path and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o755,'RUNNER_ADMISSION_DIRECTORY_UNSAFE')
    names={p.name for p in path.iterdir()}
    need(names<= {MARKER},'RUNNER_ADMISSION_DIRECTORY_CONTENTS')
    if MARKER not in names:return False
    f=(path/MARKER).lstat()
    need(stat.S_ISREG(f.st_mode) and f.st_uid==0 and f.st_nlink==1 and f.st_size==0 and stat.S_IMODE(f.st_mode)==0o444,'RUNNER_ADMISSION_MARKER_UNSAFE')
    return True

def sync_dir(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def prepare_closed(path,record):
    activation.safe_root(path.parent,True)
    need(path.name=='runner-admission','RUNNER_ADMISSION_DIRECTORY_SCOPE')
    if not os.path.lexists(path):
        record('runner-admission-directory-intent',{'path':str(path)})
        path.mkdir(mode=0o755);os.chmod(path,0o755);sync_dir(path.parent)
    # Called only after the old Runner is fenced. A previously installed
    # canonical marker may still be open; close exactly that validated marker.
    if check_dir(path):
        record('runner-admission-close-existing-intent',{'path':str(path)})
        (path/MARKER).unlink();sync_dir(path)
    need(not check_dir(path),'RUNNER_ADMISSION_CLOSE_POSTCONDITION')
    record('runner-admission-closed',{'path':str(path)})

def mount(path=HOST):
    return {'type':'bind','source':str(path),'target':TARGET,'read_only':True,'bind':{'create_host_path':False}}

def overlay_preview_budget(doc):
    # Reconstruct only the exact reviewed policy represented by the pinned
    # candidate overlay. The application transaction independently validates
    # its full runtime policy and image identity.
    env=doc['services']['runner'].get('environment',{})
    if 'RUNNER_MAX_CONCURRENT_GLOBAL' in env:
        global_limit=env['RUNNER_MAX_CONCURRENT_GLOBAL']
        owner=env.get('RUNNER_MAX_CONCURRENT_PER_ACTOR')
        need(isinstance(global_limit,str) and isinstance(owner,str) and
            global_limit in tuple(str(n) for n in range(3,activation.PREVIEW_SCALE_MAX_SLOTS+2)) and
            owner in tuple(str(n) for n in range(1,activation.PREVIEW_SCALE_MAX_SLOTS+1)),'RUNNER_ADMISSION_SCALE_LIMIT')
        budget={'slots':int(global_limit)-1,'max_concurrent_per_actor':int(owner)}
    else:
        budget=dict(activation.PREVIEW_TRIAL_BUDGET)
        if 'RUNNER_MAX_CONCURRENT_PER_ACTOR' in env:
            raw=env['RUNNER_MAX_CONCURRENT_PER_ACTOR']
            need(isinstance(raw,str) and raw in ('1','2','3'),'RUNNER_ADMISSION_OWNER_LIMIT')
            budget['max_concurrent_per_actor']=int(raw)
    return {'preview_budget':activation.preview_budget_policy(budget)}

def overlay(svc,path=HOST,*,policy=None):
    need(svc['name']==NAME and svc['project']=='zoebuild-runner' and svc['service']=='runner','RUNNER_ADMISSION_SERVICE_SCOPE')
    doc=copy.deepcopy(svc['overlays']['candidate'])
    base=activation.overlay('runner',svc['candidate_image'])
    if activation.renderer_settings(policy):
        # The exact image pair is bound by the caller's release policy; never
        # reconstruct renderer authority from a local image ID in an overlay.
        need(doc==activation.preview_runner_overlay(svc['candidate_image'],policy),'RUNNER_ADMISSION_RENDERER_OVERLAY')
        doc['services']['runner']['volumes']=[mount(path)]
        return doc
    # Validate the domain independently of budget; no arbitrary environment
    # override or legacy suffix is permitted in a candidate domain overlay.
    reviewed_doc=copy.deepcopy(doc)
    env=reviewed_doc['services']['runner'].get('environment',{})
    if 'ZOEBUILD_APPLICATION_PREVIEW_DOMAIN' in env:
        need(env.pop('ZOEBUILD_APPLICATION_PREVIEW_DOMAIN')=='pages.dev','RUNNER_ADMISSION_PREVIEW_DOMAIN')
        if not env:reviewed_doc['services']['runner'].pop('environment')
    reviewed=activation.preview_runner_overlay(svc['candidate_image'],overlay_preview_budget(reviewed_doc))
    need(reviewed_doc in (base,reviewed),'RUNNER_ADMISSION_BASE_OVERLAY')
    doc['services']['runner']['volumes']=[mount(path)]
    return doc

def target_mounts(service):
    volumes=service.get('volumes',[])
    need(isinstance(volumes,list) and all(isinstance(v,dict) and isinstance(v.get('target'),str) for v in volumes),'RUNNER_ADMISSION_VOLUME_FORMAT')
    return [v for v in volumes if v['target']==TARGET]

def existing_mount(service):
    matches=target_mounts(service)
    need(len(matches)<=1,'RUNNER_ADMISSION_BASE_MOUNT_COUNT')
    if not matches:return None
    v=matches[0]
    # The existing pinned Compose target can be replaced, not any other mount.
    # No named-volume or tmpfs conversion is inferred. The final candidate
    # mount is still required to match the canonical read-only bind exactly.
    need(v.get('type')=='bind' and isinstance(v.get('source'),str) and P(v['source']).is_absolute() and type(v.get('read_only',False)) is bool,'RUNNER_ADMISSION_BASE_MOUNT_UNSUPPORTED')
    return v

def verify_existing_mount(service,row):
    old=existing_mount(service);live=[v for v in row.get('Mounts',[]) if v.get('Destination')==TARGET]
    need(len(live)==int(old is not None),'RUNNER_ADMISSION_BASE_LIVE_MOUNT_COUNT')
    if old:
        m=live[0]
        need(m.get('Type')=='bind' and m.get('Source')==old['source'] and m.get('RW') is (not old.get('read_only',False)),'RUNNER_ADMISSION_BASE_LIVE_MOUNT_DRIFT')
    print('RUNNER_ADMISSION_BASE_MOUNT='+('existing-bind' if old else 'absent'),flush=True)

def check_resolved(base,actual,svc,path=HOST,*,policy=None):
    wanted=copy.deepcopy(base)
    s=wanted['services']['runner'];a=actual['services']['runner']
    need(s.get('environment',{}).get('RUNNER_EXECUTION_POOL')=='zoebuild','RUNNER_ADMISSION_POOL')
    existing_mount(s)
    before=s.get('volumes',[]);after=a.get('volumes',[])
    matches=target_mounts(a)
    need(len(matches)==1,'RUNNER_ADMISSION_MOUNT_COUNT')
    got=copy.deepcopy(matches[0]);bind=got.get('bind',{})
    if bind.get('propagation')=='rprivate':bind.pop('propagation')
    need(got==mount(path),'RUNNER_ADMISSION_MOUNT_SCOPE')
    need([v for v in after if v['target']!=TARGET]==[v for v in before if v['target']!=TARGET],'RUNNER_ADMISSION_UNRELATED_MOUNTS')
    s.update(image=svc['candidate_image'],pull_policy='never',volumes=after)
    env=overlay(svc,path,policy=policy)['services']['runner'].get('environment')
    if env:
        s['environment']={**s.get('environment',{}),**env}
        if any(k.startswith('RUNNER_') for k in env):
            activation.check_preview_budget_inputs(s['environment'],overlay_preview_budget(svc['overlays']['candidate']))
    need(wanted==actual,'RUNNER_ADMISSION_UNRELATED_CONFIGURATION')

def verify_mount(row,svc,path=HOST):
    need(row['Image']==svc['candidate_image_id'],'RUNNER_ADMISSION_CANDIDATE_IDENTITY')
    matches=[v for v in row.get('Mounts',[]) if v.get('Destination')==TARGET]
    need(len(matches)==1,'RUNNER_ADMISSION_LIVE_MOUNT_COUNT')
    m=matches[0]
    need(m.get('Type')=='bind' and m.get('Source')==str(path) and m.get('RW') is False,'RUNNER_ADMISSION_LIVE_MOUNT_SCOPE')
    env=row['Config'].get('Env',[])
    need('RUNNER_EXECUTION_POOL=zoebuild' in env,'RUNNER_ADMISSION_LIVE_POOL')
    from checks import check_runner_toolchains
    check_runner_toolchains(env)

# Use the already-authenticated Runner health endpoint. Secret is read only in
# the container's process environment; never copied to host logs or arguments.
PROBE="""const http=require('http');const secret=process.env.RUNNER_SHARED_SECRET;
if(!secret||process.env.RUNNER_EXECUTION_POOL!=='zoebuild')process.exit(1);
const req=http.get({hostname:'127.0.0.1',port:4001,path:'/health',headers:{'x-runner-secret':secret,'x-actor-key':'operator:zoebuild-deployment-v1'}},res=>{let body='';res.on('data',b=>{body+=b;if(body.length>131072)req.destroy()});res.on('end',()=>{try{const v=JSON.parse(body);if(res.statusCode!==200||v.ok!==true||typeof v.zoebuildDeployment?.admissionOpen!=='boolean')process.exit(1);console.log(JSON.stringify({admissionOpen:v.zoebuildDeployment.admissionOpen}))}catch{process.exit(1)}})});req.on('error',()=>process.exit(1));req.setTimeout(5000,()=>req.destroy());"""

def probe(c,svc,cid,expected,path=HOST):
    row=c.inspect(c.D,'container',NAME)
    need(row['Id']==cid and row['State']['Running'],'RUNNER_ADMISSION_LIVE_IDENTITY')
    verify_mount(row,svc,path)
    need(check_dir(path) is expected,'RUNNER_ADMISSION_HOST_STATE')
    raw=subprocess.check_output(c.D+['exec',cid,'node','-e',PROBE],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=15)
    doc=json.loads(raw)
    need(set(doc)=={'admissionOpen'} and doc['admissionOpen'] is expected,'RUNNER_ADMISSION_RUNTIME_STATE')

# Only the selected candidate uses the new callback. Previous images remain
# rollback targets and must not be asked to implement a later protocol.
STORAGE_PROBE="""import('./dist/services/build/tanstackSavedSourceAuthorityClient.js')
.then(async m=>{await m.verifyPreviewStorageAuthority();console.log('PREVIEW_STORAGE_V1')})
.catch(()=>process.exit(1))"""

def change_gate(c,svc,cid,opened,assert_authorized,record,path=HOST):
    """Only coordinator may reopen after release/health authorization.
    The root directory persists across reboot. Failure after an open attempt
    closes the marker again; neither command can open the old Runner.
    """
    need(type(opened) is bool and callable(assert_authorized) and callable(record),'RUNNER_ADMISSION_OPERATION_SCOPE')
    assert_authorized()
    row=c.inspect(c.D,'container',NAME);need(row['Id']==cid and row['State']['Running'],'RUNNER_ADMISSION_LIVE_IDENTITY');verify_mount(row,svc,path)
    prior=check_dir(path);record('runner-admission-change-intent',{'id':cid,'open':opened,'previously_open':prior})
    assert_authorized()
    try:
        if opened and svc.get('require_preview_storage'):
            proof=subprocess.check_output(c.D+['exec',cid,'node','--import=tsx','-e',STORAGE_PROBE],
                stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=15)
            need(proof.strip()=='PREVIEW_STORAGE_V1','RUNNER_STORAGE_AUTHORITY_INCOMPATIBLE')
            assert_authorized()
            record('runner-storage-authority-verified',{'id':cid,'protocol':'v1'})
        if opened and not prior:
            fd=os.open(path/MARKER,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o444)
            try:os.fchmod(fd,0o444);os.fsync(fd)
            finally:os.close(fd)
        elif not opened and prior:(path/MARKER).unlink()
        sync_dir(path);probe(c,svc,cid,opened,path)
        record('runner-admission-change-verified',{'id':cid,'open':opened})
    except BaseException:
        if opened and check_dir(path):
            (path/MARKER).unlink();sync_dir(path)
        raise

# The old production Runner already uses this exact read-only marker. Reuse
# the verified mount while fencing it; the candidate keeps its canonical path.
OLD_HOST=P('/var/lib/zoebuild/preview-admission')
COUNTERS={'build':('active',),'bootstrapQueue':('activeMs','duplicateKeys','waiting'),
          'previews':('active','closing','quarantined','totalReserved'),
          'previewStartQueue':('waiting',)}
ACTIVE=('operationsActive','nativeStartupActive','dockerExecActive','transportRequestsActive')
SESSION=('active','pendingStartsGlobal')
DRAIN_PROBE="""const http=require('http');const secret=process.env.RUNNER_SHARED_SECRET;
if(!secret||process.env.RUNNER_EXECUTION_POOL!=='zoebuild')process.exit(1);
const req=http.get({hostname:'127.0.0.1',port:4001,path:'/health',headers:{'x-runner-secret':secret,'x-actor-key':'operator:zoebuild-deployment-v1'}},res=>{let body='';res.on('data',b=>{body+=b;if(body.length>131072)req.destroy()});res.on('end',()=>{try{const v=JSON.parse(body);if(res.statusCode!==200||v.ok!==true||!v.zoebuildDeployment||!v.stats)process.exit(1);const d=v.zoebuildDeployment;const out={admissionOpen:d.admissionOpen,build:{active:d.build?.active},bootstrapQueue:{activeMs:d.bootstrapQueue?.activeMs,duplicateKeys:d.bootstrapQueue?.duplicateKeys,waiting:d.bootstrapQueue?.waiting},previews:{active:d.previews?.active,closing:d.previews?.closing,quarantined:d.previews?.quarantined,totalReserved:d.previews?.totalReserved},previewStartQueue:{waiting:d.previewStartQueue?.waiting},operationsActive:d.operationsActive,nativeStartupActive:d.nativeStartupActive,dockerExecActive:d.dockerExecActive,transportRequestsActive:d.transportRequestsActive,session:{active:v.stats.active,pendingStartsGlobal:v.stats.pendingStartsGlobal}};console.log(JSON.stringify(out))}catch{process.exit(1)}})});req.on('error',()=>process.exit(1));req.setTimeout(5000,()=>req.destroy());"""

def idle_snapshot(v,opened):
    need(type(v) is dict and set(v)=={'admissionOpen','session',*COUNTERS,*ACTIVE},'RUNNER_DRAIN_SCHEMA')
    need(type(v['admissionOpen']) is bool and v['admissionOpen'] is opened,'RUNNER_DRAIN_ADMISSION_STATE')
    values=[]
    for key,fields in (*COUNTERS.items(),('session',SESSION)):
        obj=v[key];need(type(obj) is dict and set(obj)==set(fields),'RUNNER_DRAIN_COUNTER_SCHEMA:'+key)
        values.extend(obj[k] for k in fields)
    values.extend(v[k] for k in ACTIVE)
    need(all(type(x) is int and x>=0 for x in values),'RUNNER_DRAIN_COUNTER_VALUE')
    return all(x==0 for x in values)

def old_path(row):
    need('RUNNER_EXECUTION_POOL=zoebuild' in row['Config'].get('Env',[]),'RUNNER_OLD_POOL')
    mounts=[v for v in row.get('Mounts',[]) if v.get('Destination')==TARGET]
    need(len(mounts)==1,'RUNNER_OLD_MOUNT_COUNT');m=mounts[0]
    need(m.get('Type')=='bind' and m.get('RW') is False and m.get('Source') in (str(OLD_HOST),str(HOST)),'RUNNER_OLD_MOUNT_SCOPE')
    return P(m['Source'])

def old_marker(path):
    s=path.lstat();need(path.resolve()==path and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o755,'RUNNER_OLD_GATE_DIRECTORY')
    need({p.name for p in path.iterdir()}<={MARKER},'RUNNER_OLD_GATE_CONTENTS')
    if not os.path.lexists(path/MARKER):return None
    f=(path/MARKER).lstat();mode=stat.S_IMODE(f.st_mode)
    need(stat.S_ISREG(f.st_mode) and f.st_uid==0 and f.st_nlink==1 and f.st_size==0 and mode in (0o444,0o644),'RUNNER_OLD_GATE_MARKER')
    return {'mode':mode,'uid':f.st_uid,'gid':f.st_gid}

def old_counters(c,row,opened):
    need(row['State']['Running'] and not row['State'].get('Restarting') and not row['State'].get('Paused') and not row['State'].get('OOMKilled'),'RUNNER_OLD_NOT_RUNNING')
    path=old_path(row);need((old_marker(path) is not None) is opened,'RUNNER_OLD_GATE_HOST_STATE')
    raw=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',DRAIN_PROBE],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=15)
    v=json.loads(raw);idle_snapshot(v,opened)
    after=c.inspect(c.D,'container',NAME)
    need(after['Id']==row['Id'] and after['Image']==row['Image'] and after['State']['Running'] and after['State']['StartedAt']==row['State']['StartedAt'],'RUNNER_OLD_PROCESS_CHANGED')
    return v

def old_snapshot(c,row,opened):
    return idle_snapshot(old_counters(c,row,opened),opened)

def preview_only_snapshot(v,opened):
    # Full existing counter schema validation, no relaxation for non-preview work.
    idle_snapshot(v,opened)
    p=v['previews']
    return (p['quarantined']==0 and p['closing']<=p['active'] and p['totalReserved']==p['active'] and
            all(v[k][f]==0 for k,fields in (*COUNTERS.items(),('session',SESSION)) if k!='previews' for f in fields) and
            all(v[k]==0 for k in ACTIVE))

class PreviewDrainTimeout(RuntimeError):
    pass

# A local-only service-authenticated request on the exact verified Runner.
# A 404 is the single upgrade transition from the already-deployed Runner,
# which still uses its existing passive drain. No cleanup is inferred from it.
MAINTENANCE_DRAIN_REQUEST="""const http=require('http');const secret=process.env.RUNNER_SHARED_SECRET;
if(!secret||process.env.RUNNER_EXECUTION_POOL!=='zoebuild')process.exit(1);
const req=http.request({hostname:'127.0.0.1',port:4001,path:'/build/previews/maintenance-drain',method:'POST',headers:{'x-runner-secret':secret,'x-actor-key':'operator:zoebuild-deployment-v1','Content-Length':'0'}},res=>{let body='';res.on('data',b=>{body+=b;if(body.length>4096)req.destroy()});res.on('end',()=>{if(res.statusCode===404){console.log(JSON.stringify({state:'unsupported'}));return;}try{const v=JSON.parse(body);if(res.statusCode!==200||v.ok!==true||Object.keys(v).sort().join(',')!=='ok,remaining,state')process.exit(1);console.log(JSON.stringify({state:v.state,remaining:v.remaining}))}catch{process.exit(1)}})});req.on('error',()=>process.exit(1));req.setTimeout(90000,()=>req.destroy());req.end();"""

def request_preview_drain(c,row):
    path=old_path(row);need(old_marker(path) is None,'RUNNER_MAINTENANCE_FENCE_OPEN')
    raw=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',MAINTENANCE_DRAIN_REQUEST],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=100)
    v=json.loads(raw)
    if v!={'state':'unsupported'}:need(type(v) is dict and set(v)=={'state','remaining'} and v['state'] in ('drained','progress','busy') and type(v['remaining']) is int and v['remaining']>=0 and (v['state']!='drained' or v['remaining']==0) and (v['state']!='progress' or v['remaining']>0),'RUNNER_MAINTENANCE_DRAIN_RECEIPT')
    after=c.inspect(c.D,'container',NAME)
    need(after['Id']==row['Id'] and after['Image']==row['Image'] and after['State']['Running'] and after['State']['StartedAt']==row['State']['StartedAt'] and old_marker(path) is None,'RUNNER_MAINTENANCE_DRAIN_IDENTITY')
    return v

def drain_old(c,row_for,assert_idle,record,timeout=90,preview_guard=None,retire_preview=None):
    # Caller holds host deployment lock; all Web writers are fenced first.
    row=row_for();path=old_path(row);prior=old_marker(path)
    need(prior is not None,'RUNNER_OLD_GATE_NOT_OPEN')
    if preview_guard is None:
        need(old_snapshot(c,row,True),'RUNNER_OLD_NOT_IDLE_AT_FENCE');assert_idle()
    else:preview_guard(row,True)
    record('old-runner-admission-close-intent',{'id':row['Id'],'path':str(path),'marker':prior})
    need(old_marker(path)==prior,'RUNNER_OLD_GATE_DRIFT');(path/MARKER).unlink();sync_dir(path)
    record('old-runner-admission-closed',{'id':row['Id'],'path':str(path)})
    deadline=time.monotonic()+timeout;consecutive=0;last_progress=None
    while True:
        current=row_for();need(current['Id']==row['Id'] and current['State']['StartedAt']==row['State']['StartedAt'],'RUNNER_OLD_PROCESS_CHANGED')
        # Require both executor inventories and hosted-control fence at each sample.
        if preview_guard is None:
            idle=old_snapshot(c,current,False);assert_idle()
        else:idle=preview_guard(current,False)
        consecutive=consecutive+1 if idle else 0
        if consecutive>=3:break
        if time.monotonic()>=deadline:
            if preview_guard is not None:raise PreviewDrainTimeout('RUNNER_PREVIEW_DRAIN_TIMEOUT')
            raise RuntimeError('RUNNER_OLD_DRAIN_TIMEOUT')
        if not idle and retire_preview is not None:
            progress=retire_preview(current)
            if progress!=last_progress:
                record('preview-drain-progress',progress);last_progress=progress
            if progress['state']=='unsupported':retire_preview=None
        time.sleep(2)
    record('old-runner-drain-verified',{'id':row['Id'],'zero_samples':consecutive})
    # The callback is deliberately invoked again immediately before stop.
    def guard():
        current=row_for();need(current['Id']==row['Id'] and current['State']['StartedAt']==row['State']['StartedAt'],'RUNNER_OLD_PROCESS_CHANGED')
        need(old_snapshot(c,current,False),'RUNNER_OLD_DRAIN_LOST');assert_idle()
    guard();return guard


def selftest():
    import tempfile
    from unittest.mock import patch
    from types import SimpleNamespace
    def reject(f):
        try:f()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    svc={'name':NAME,'project':'zoebuild-runner','service':'runner','candidate_image':'candidate','candidate_image_id':'candidate-id','overlays':{'candidate':activation.overlay('runner','candidate')}}
    base={'services':{'runner':{'image':'old','environment':{'RUNNER_EXECUTION_POOL':'zoebuild'},'volumes':[{'type':'bind','source':'/socket','target':'/docker.sock'}]},'untouched':{'image':'other'}}}
    after=copy.deepcopy(base);after['services']['runner'].update(image='candidate',pull_policy='never');after['services']['runner']['volumes'].append(mount());check_resolved(base,after,svc)
    assert overlay(svc)['services']['runner']['volumes']==[mount()]
    domain=copy.deepcopy(svc);domain['overlays']['candidate']=activation.preview_runner_overlay('candidate',{'cloudflare_pages_runner':True})
    before_domain=copy.deepcopy(base);before_domain['services']['runner']['environment']['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='fly.dev'
    after_domain=copy.deepcopy(after);after_domain['services']['runner']['environment']['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='pages.dev'
    check_resolved(before_domain,after_domain,domain)
    bad=copy.deepcopy(domain);bad['overlays']['candidate']['services']['runner']['environment']['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='fly.dev';reject(lambda:overlay(bad))
    bad=copy.deepcopy(after_domain);bad['services']['runner']['environment']['RUNNER_MAX_CONCURRENT_PER_ACTOR']='99';reject(lambda:check_resolved(before_domain,bad,domain))
    policy={'preview_budget':activation.PREVIEW_TRIAL_BUDGET}
    trial=copy.deepcopy(svc);trial['overlays']['candidate']=activation.preview_runner_overlay('candidate',policy)
    before_trial=copy.deepcopy(base);before_trial['services']['runner']['environment'].update(RUNNER_BUILD_MEMORY_LIMIT_MB='1024',RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB='1024',RUNNER_MAX_CONCURRENT_GLOBAL='3',RUNNER_MAX_CONCURRENT_PER_ACTOR='2')
    after_trial=copy.deepcopy(before_trial);after_trial['services']['runner'].update(image='candidate',pull_policy='never');after_trial['services']['runner']['volumes'].append(mount());after_trial['services']['runner']['environment'].update(activation.preview_budget_environment(policy))
    check_resolved(before_trial,after_trial,trial)
    combined=copy.deepcopy(trial);combined['overlays']['candidate']=activation.preview_runner_overlay('candidate',{**policy,'cloudflare_pages_runner':True})
    combined_before=copy.deepcopy(before_trial);combined_before['services']['runner']['environment']['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='fly.dev'
    combined_after=copy.deepcopy(after_trial);combined_after['services']['runner']['environment']['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='pages.dev'
    check_resolved(combined_before,combined_after,combined)
    for limit in (1,2,3):
        explicit={'preview_budget':dict(activation.PREVIEW_TRIAL_BUDGET,max_concurrent_per_actor=limit)}
        chosen=copy.deepcopy(trial);chosen['overlays']['candidate']=activation.preview_runner_overlay('candidate',explicit)
        resolved=copy.deepcopy(after_trial);resolved['services']['runner']['environment'].update(activation.preview_budget_environment(explicit))
        check_resolved(before_trial,resolved,chosen)
        wrong=copy.deepcopy(resolved);wrong['services']['runner']['environment']['RUNNER_MAX_CONCURRENT_PER_ACTOR']=str(4)
        reject(lambda:check_resolved(before_trial,wrong,chosen))
    bad=copy.deepcopy(after_trial);bad['services']['runner']['environment']['RUNNER_PREVIEW_BUDGET_CPU_MILLIS']='1000';reject(lambda:check_resolved(before_trial,bad,trial))
    bad=copy.deepcopy(trial);bad['overlays']['candidate']['services']['runner']['environment']['SECRET']='changed';reject(lambda:overlay(bad))
    for old_mount in (mount(),dict(mount(),source='/existing/admission',read_only=False,bind={'create_host_path':True})):
        old_base=copy.deepcopy(base);old_base['services']['runner']['volumes'].append(old_mount)
        check_resolved(old_base,after,svc)
        live={'Mounts':[{'Type':'bind','Source':old_mount['source'],'Destination':TARGET,'RW':not old_mount['read_only']}]}
        verify_existing_mount(old_base['services']['runner'],live)
        reject(lambda:verify_existing_mount(old_base['services']['runner'],{'Mounts':[]}))
        reject(lambda:verify_existing_mount(old_base['services']['runner'],{'Mounts':[dict(live['Mounts'][0],Source='/different')]}))
    verify_existing_mount(base['services']['runner'],{'Mounts':[]})
    for bad_mounts in ([mount(),mount()],[dict(mount(),type='volume')],[dict(mount(),source='relative')]):
        bad=copy.deepcopy(base);bad['services']['runner']['volumes']+=bad_mounts;reject(lambda:check_resolved(bad,after,svc))
    print('RUNNER_EXISTING_ADMISSION_MOUNT_SELF_TEST=PASS (existing bind replacement, live parity, duplicate and unsupported mount rejection)')
    for edit in (lambda x:x['services']['runner']['volumes'][-1].update(read_only=False),lambda x:x['services']['runner']['volumes'][-1]['bind'].update(create_host_path=True),lambda x:x['services']['runner']['volumes'].pop(0),lambda x:x['services']['untouched'].update(image='bad'),lambda x:x['services']['runner']['environment'].update(RUNNER_EXECUTION_POOL='zoeskoul-learning'),lambda x:x['services']['runner']['volumes'].append(mount())):
        bad=copy.deepcopy(after);edit(bad);reject(lambda:check_resolved(base,bad,svc))
    row={'Id':'cid','Image':'candidate-id','State':{'Running':True},'Config':{'Env':['RUNNER_EXECUTION_POOL=zoebuild','ZOEBUILD_PREVIEW_TOOLCHAIN=oj','ZOEBUILD_BUILD_TOOLCHAIN=vite']},'Mounts':[{'Type':'bind','Source':str(HOST),'Destination':TARGET,'RW':False}]};verify_mount(row,svc)
    for bad in (dict(row,Image='old'),dict(row,Mounts=[]),dict(row,Mounts=[dict(row['Mounts'][0],RW=True)])):
        reject(lambda:verify_mount(bad,svc))
    # On Mac local tests run unprivileged; only the stat-owner guard is mocked.
    # Actual file creation, sync, marker transition and failed-open recovery are exercised.
    with tempfile.TemporaryDirectory() as tmp:
        p=P(tmp).resolve()/'runner-admission';p.mkdir(mode=0o755);os.chmod(p,0o755)
        events=[];record=lambda k,v:events.append((k,v));c=SimpleNamespace(D=['docker'],inspect=lambda *_:dict(row,Mounts=[dict(row['Mounts'][0],Source=str(p))]))
        def state(path):
            marker=path/MARKER
            if not marker.exists():return False
            s=marker.lstat();need(stat.S_ISREG(s.st_mode) and s.st_size==0 and s.st_nlink==1 and stat.S_IMODE(s.st_mode)==0o444,'MARKER_TEST');return True
        with patch(__name__+'.check_dir',side_effect=state),patch(__name__+'.probe'),patch.object(subprocess,'check_output') as execute:
            candidate=dict(svc,require_preview_storage=True)
            execute.return_value='old'
            reject(lambda:change_gate(c,candidate,'cid',True,lambda:None,record,p));assert not state(p)
            execute.return_value='PREVIEW_STORAGE_V1'
            change_gate(c,candidate,'cid',True,lambda:None,record,p);assert state(p)
            assert execute.call_args.args[0][-1]==STORAGE_PROBE
            change_gate(c,candidate,'cid',False,lambda:None,record,p);assert not state(p)
            assert execute.call_count==2
        with patch(__name__+'.check_dir',side_effect=state),patch(__name__+'.probe'):
            change_gate(c,svc,'cid',True,lambda:None,record,p);assert state(p)
            change_gate(c,svc,'cid',False,lambda:None,record,p);assert not state(p)
        with patch(__name__+'.check_dir',side_effect=state),patch(__name__+'.probe',side_effect=RuntimeError('PROBE_FAILURE')):
            reject(lambda:change_gate(c,svc,'cid',True,lambda:None,record,p));assert not state(p)
        reject(lambda:change_gate(c,svc,'cid',True,lambda:need(False,'NOT_AUTHORIZED'),record,p));assert not state(p)
        with patch(__name__+'.check_dir',side_effect=state),patch.object(activation,'safe_root'),patch(__name__+'.probe'):
            change_gate(c,svc,'cid',True,lambda:None,record,p);assert state(p)
            prepare_closed(p,record);assert not state(p)
            assert any(k=='runner-admission-close-existing-intent' for k,_ in events)
    counters={'admissionOpen':False,'session':{k:0 for k in SESSION},**{k:{x:0 for x in fields} for k,fields in COUNTERS.items()},**{k:0 for k in ACTIVE}}
    need(idle_snapshot(counters,False),'RUNNER_DRAIN_ZERO_TEST')
    for mutate in (lambda x:x.pop('session'),lambda x:x['previews'].pop('totalReserved'),lambda x:x.update(admissionOpen=True),lambda x:x.update(operationsActive=False),lambda x:x['session'].update(active=-1)):
        v=copy.deepcopy(counters);mutate(v);reject(lambda:idle_snapshot(v,False))
    for key in ACTIVE:
        v=copy.deepcopy(counters);v[key]=1;need(not idle_snapshot(v,False),'RUNNER_DRAIN_BUSY_TEST')
    for key,fields in (*COUNTERS.items(),('session',SESSION)):
        for field in fields:
            v=copy.deepcopy(counters);v[key][field]=1;need(not idle_snapshot(v,False),'RUNNER_DRAIN_NESTED_BUSY_TEST')
    with tempfile.TemporaryDirectory() as tmp:
        p=P(tmp).resolve();os.chmod(p,0o755);f=p/MARKER;f.touch();os.chmod(f,0o644)
        if os.geteuid()==0:
            need(old_marker(p)=={'uid':0,'gid':f.stat().st_gid,'mode':0o644},'RUNNER_OLD_MARKER_TEST');os.chmod(f,0o666);reject(lambda:old_marker(p));os.chmod(f,0o644)
        else:reject(lambda:old_marker(p))
        # Exercise the actual file close and zero sampling; owner-only path
        # validation was tested above, even when the local account is non-root.
        events=[];checks=[];r={'Id':'old','State':{'StartedAt':'fixed'}}
        def marker(path):return {'uid':0,'gid':0,'mode':0o644} if (path/MARKER).exists() else None
        def sample(_,row,opened):
            need((p/MARKER).exists() is opened,'RUNNER_DRAIN_FIXTURE_GATE');checks.append(opened);return True
        with patch(__name__+'.old_path',return_value=p),patch(__name__+'.old_marker',side_effect=marker),patch(__name__+'.old_snapshot',side_effect=sample),patch('time.sleep'):
            guard=drain_old(None,lambda:r,lambda:None,lambda k,v:events.append((k,v)));need(not f.exists() and checks==[True,False,False,False,False],'RUNNER_DRAIN_SAMPLE_COUNT');guard()
            need([x[0] for x in events]==['old-runner-admission-close-intent','old-runner-admission-closed','old-runner-drain-verified'],'RUNNER_DRAIN_EVENT_ORDER')
            f.touch();reject(guard)
        f.unlink()
        with patch(__name__+'.old_path',return_value=p),patch(__name__+'.old_marker',side_effect=marker):reject(lambda:drain_old(None,lambda:r,lambda:None,lambda *_:None))
    with tempfile.TemporaryDirectory() as tmp:
        p=P(tmp).resolve();f=p/MARKER;f.touch();events=[];samples=[];r={'Id':'old','State':{'StartedAt':'fixed'}}
        def marker(path):return {'uid':0,'gid':0,'mode':0o444} if (path/MARKER).exists() else None
        def preview(row,opened):
            assert f.exists() is opened;samples.append(opened)
            return not opened and samples.count(False)>=2
        with patch(__name__+'.old_path',return_value=p),patch(__name__+'.old_marker',side_effect=marker),patch(__name__+'.old_snapshot',return_value=True),patch('time.sleep'):
            guard=drain_old(None,lambda:r,lambda:None,lambda k,v:events.append(k),preview_guard=preview)
            assert samples==[True,False,False,False,False] and not f.exists();guard()
            assert events==['old-runner-admission-close-intent','old-runner-admission-closed','old-runner-drain-verified']
            f.touch();events.clear()
            try:drain_old(None,lambda:r,lambda:None,lambda k,v:events.append(k),timeout=0,preview_guard=lambda *args:False)
            except PreviewDrainTimeout:assert not f.exists() and events[-1]=='old-runner-admission-closed'
            else:raise AssertionError('timeout not fenced')
    with tempfile.TemporaryDirectory() as tmp:
        p=P(tmp).resolve();f=p/MARKER;f.touch();events=[];remaining=[2];calls=[];r={'Id':'old','Image':'image','State':{'Running':True,'StartedAt':'fixed'}}
        def marker(path):return {'uid':0,'gid':0,'mode':0o444} if (path/MARKER).exists() else None
        def retire(row):
            assert not f.exists();calls.append(row['Id']);remaining[0]-=1
            return {'state':'progress' if remaining[0] else 'drained','remaining':remaining[0]}
        with patch(__name__+'.old_path',return_value=p),patch(__name__+'.old_marker',side_effect=marker),patch(__name__+'.old_snapshot',return_value=True),patch('time.sleep'):
            drain_old(None,lambda:r,lambda:None,lambda k,v:events.append((k,v)),preview_guard=lambda row,opened:remaining[0]==0,retire_preview=retire)
            assert calls==['old','old'] and [v for k,v in events if k=='preview-drain-progress']==[{'state':'progress','remaining':1},{'state':'drained','remaining':0}]
            host=SimpleNamespace(D=['docker'],inspect=lambda *args:r)
            for response in ({'state':'unsupported'},{'state':'drained','remaining':0},{'state':'busy','remaining':1}):
                with patch('subprocess.check_output',return_value=json.dumps(response)):assert request_preview_drain(host,r)==response
            with patch('subprocess.check_output',return_value='{"state":"drained","remaining":1}'):reject(lambda:request_preview_drain(host,r))
            f.touch();reject(lambda:request_preview_drain(host,r))
    print('RUNNER_EXPLICIT_MAINTENANCE_DRAIN_SELF_TEST=PASS (closed fence, actual progress, legacy compatibility, malformed receipt denial; mocked Docker)')
    print('RUNNER_PREVIEW_DRAIN_SELF_TEST=PASS (real marker fixture, active preview drain, stable zero and timeout fence; no Docker access)')
    print('RUNNER_OLD_DRAIN_SELF_TEST=PASS (strict complete counter schema, marker guards, stable zero samples, re-open refusal; no Docker access)')
    print('RUNNER_ADMISSION_SELF_TEST=PASS (scoped overlay, live mount guards, marker transitions, failed-open recovery; no Docker access)')
