"""Durable forward recovery for the reviewed post-migration gateway interruption.

This is a canonical deploy.sh operation, not an alternate deployment. It
authenticates the immutable bound routine, retains its journals, reuses its
locks/contracts, and resumes only the exact gateway reuse-port interruption.
The platform migration command is intentionally unreachable from this module.
"""
import argparse,contextlib,subprocess,tempfile,fcntl,hashlib,importlib.util,io,json,os,pathlib,re,shlex,stat,sys,time,zipfile

P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HEX=re.compile(r'[a-f0-9]{64}')
FILES=('application_update_activation.py','forward_gateway_reconcile.py','production_gateway.py','renewal_coordinator.py','renewal_enrollment.py','renewal_gateway_transition.py','routine_forward_recovery.py')
PACKAGE_GATEWAY=None
PACKAGE_PIN=None
ORIGINAL_TOOL=None
INFRA_EVENTS=(
    'old-runner-admission-close-intent','old-runner-admission-closed','old-runner-drain-verified',
    'renewal-handoff-infra-intent','occupied-control-install-intent','occupied-control-installed',
    'occupied-control-keys-intent','occupied-control-keys-selected','occupied-control-worker-protocol-proved',
    'occupied-control-revoke-intent','occupied-control-predecessor-revoked','occupied-control-predecessor-drained',
    'occupied-control-enrolled-worker-retained','renewal-owner-prepared','renewal-owner-switch-intent',
    'renewal-owner-independent-selected','renewal-owner-independent-proved','occupied-gateway-prepared',
    'occupied-gateway-reuseport-intent')
WEB_EVENTS=(
    'maintenance-started','stop-intent','stopped','infra-phase-submit','infra-phase-verified',
    'renewal-handoff-requested','renewal-standby-start-intent','renewal-standby-proved',
    'renewal-handoff-proved','renewal-retained-before-worker-stop','stop-intent','stopped',
    'stop-intent','stopped','stop-intent','stopped','ingress-directory-create-intent','ingress-close-intent',
    'stop-intent','stopped','ingress-signer-stopped','checkpoint-before','fresh-backup-intent',
    'fresh-backup-verified','platform-migration-intent','platform-migrations-applied','infra-phase-submit')


def need(ok,code):
    if not ok:raise RuntimeError(code)


def sha(raw):return hashlib.sha256(raw).hexdigest()
def canonical(value):return json.dumps(value,sort_keys=True,separators=(',',':')).encode()


def safe(path,directory=False):
    st=path.lstat();need(path.resolve()==path and st.st_uid==0 and not st.st_mode&0o077 and (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)),'FORWARD_RECOVERY_UNSAFE_PATH')


def package_directory(run_id,tool):return BASE/'runs'/run_id/('routine-forward-code-'+tool)
def journal_path(run_id,tool):return BASE/'runs'/run_id/('routine-forward-recovery-'+tool+'.json')
def unit(role,tool):return 'zoebuild-forward-'+role+'-'+tool[:24]


def verify_forward_package(run_id,tool):
    need(HEX.fullmatch(run_id) and HEX.fullmatch(tool),'FORWARD_RECOVERY_PIN')
    d=BASE/'runs'/run_id;code=package_directory(run_id,tool)
    for path in (BASE,BASE/'runs',d,code):safe(path,True)
    raw=(code/'package.zip').read_bytes();safe(code/'package.zip');need(len(raw)<=1048576 and sha(raw)==tool,'FORWARD_RECOVERY_PACKAGE_SHA')
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        need(tuple(sorted(archive.namelist()))==FILES and set(x.name for x in code.iterdir())==set(FILES)|{'package.zip'},'FORWARD_RECOVERY_PACKAGE_INVENTORY')
        for name in FILES:
            safe(code/name);need((code/name).read_bytes()==archive.read(name),'FORWARD_RECOVERY_PACKAGE_DRIFT')
    return d,code


def load_module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);need(spec is not None and spec.loader is not None,'FORWARD_RECOVERY_MODULE_SPEC')
    module=importlib.util.module_from_spec(spec);sys.modules[name]=module;spec.loader.exec_module(module);return module


def bind_review(renewal,raw,pin,original):
    import forward_gateway_reconcile as reconcile
    global PACKAGE_GATEWAY,PACKAGE_PIN,ORIGINAL_TOOL
    need(sha(raw)==reconcile.CORRECTED_GATEWAY_SHA and HEX.fullmatch(pin) and HEX.fullmatch(original),'FORWARD_GATEWAY_PACKAGE_REVIEW')
    PACKAGE_GATEWAY,PACKAGE_PIN,ORIGINAL_TOOL=raw,pin,original
    renewal.RECOVERY_GATEWAY_SHA256=sha(raw)


def verify_original(original,original_tool):
    safe(original,True);safe(original/'package.zip');raw=(original/'package.zip').read_bytes();need(len(raw)<=2097152 and sha(raw)==original_tool,'FORWARD_ORIGINAL_PACKAGE_PIN')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names=z.namelist();need(len(names)==len(set(names)) and all(re.fullmatch(r'[a-zA-Z0-9_.-]+',n) for n in names) and set(x.name for x in original.iterdir())==set(names)|{'package.zip'},'FORWARD_ORIGINAL_PACKAGE_INVENTORY')
        for n in names:safe(original/n);need((original/n).read_bytes()==z.read(n),'FORWARD_ORIGINAL_PACKAGE_DRIFT')

def context(run_id,original_tool,recovery_tool,expected_role):
    need(os.geteuid()==0,'FORWARD_RECOVERY_ROOT');os.umask(0o077)
    d,code=verify_forward_package(run_id,recovery_tool);original=d/('routine-code-'+original_tool)
    verify_original(original,original_tool);sys.path.insert(0,str(original))
    load_module('forward_gateway_reconcile',code/'forward_gateway_reconcile.py')
    # Install the corrected modules under their canonical import names before
    # loading the coordinator. All unrelated dependencies still come from the
    # authenticated immutable routine package.
    load_module('renewal_enrollment',code/'renewal_enrollment.py')
    gateway=load_module('renewal_gateway_transition',code/'renewal_gateway_transition.py')
    renewal=load_module('renewal_coordinator',code/'renewal_coordinator.py');bind_review(renewal,(code/'production_gateway.py').read_bytes(),recovery_tool,original_tool)
    tx=load_module('routine_forward_application_update_activation',code/'application_update_activation.py')
    tx.__file__=str(original/'application_update_activation.py')
    result=tx.routine_context();rd,m,cfg,pins,role,s,doc=result
    need(rd==d and role==expected_role and s['run_id']==run_id and original.name=='routine-code-'+original_tool,'FORWARD_RECOVERY_BOUND_SCOPE')
    return tx,gateway,result


def event_names(v):return tuple(x.get('event') for x in v.get('events',[]))


def history(v,role,doc,cfg):
    need(v.get('schema')==1 and v.get('role')==role and v.get('status')=='blocked' and v.get('prior')==('fenced' if role=='infra' else 'new'),'FORWARD_RECOVERY_JOURNAL_STATE')
    need(not any(k in v for k in ('containers','overlays','overlay_hashes','restored','restored_mode','shared_web_process')),'FORWARD_RECOVERY_LATER_MUTATION')
    if role=='infra':
        need(v.get('phase')=='replace' and v.get('error')=='GATEWAY_REUSEPORT_SELECTOR_UNAVAILABLE' and event_names(v)==INFRA_EVENTS and doc['component_selected'] is False and cfg.get('runner') is None and cfg.get('hosting_plan') is None,'FORWARD_RECOVERY_INFRA_HISTORY')
        runner=doc['baseline']['zoebuild-runner-runner-1'];events=v['events']
        need(events[0]['details']=={'id':runner['id'],'path':'/var/lib/zoebuild-deploy/runner-admission','marker':{'gid':0,'uid':0,'mode':0o444}} and events[1]['details']=={'id':runner['id'],'path':'/var/lib/zoebuild-deploy/runner-admission'} and events[2]['details']=={'id':runner['id'],'zero_samples':3} and all(not x['details'] for x in events[3:]),'FORWARD_RECOVERY_INFRA_EVIDENCE')
        handoff=v.get('renewal_handoff');need(isinstance(handoff,dict) and handoff.get('phase')=='independent-proved' and 'gateway' not in handoff,'FORWARD_RECOVERY_INFRA_HANDOFF')
    else:
        need(v.get('phase')=='deploy' and v.get('error')=='RuntimeError' and event_names(v)==WEB_EVENTS and cfg.get('app') and cfg.get('migration_plan') and doc['component_selected'] is True,'FORWARD_RECOVERY_WEB_HISTORY')
        pending=cfg['migration_plan']['pending'];events=v['events'];checkpoint=v.get('checkpoint');handoff=v.get('renewal_handoff')
        need(isinstance(handoff,dict) and set(handoff)=={'owner','coverage','container','gateway_replaced'} and handoff['owner']=='independent' and handoff['gateway_replaced'] is False,'FORWARD_RECOVERY_WEB_HANDOFF')
        names=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-fly-receiver-1','zoebuild-web-zoebuild-private-authority-1','zoebuild-web-zoebuild-ingress-signer-1')
        def stop_pair(index,name):
            baseline=doc['baseline'][name];intent=events[index]['details'];stopped=events[index+1]['details']
            return intent=={'name':name,'id':baseline['id'],'restart_policy':baseline['restart_policy']} and set(stopped)=={'name','id','exit_code'} and stopped['name']==name and stopped['id']==baseline['id'] and type(stopped['exit_code']) is int
        need(events[0]['details']=={} and stop_pair(1,names[0]) and events[3]['details']==events[4]['details']=={'phase':'fence'} and events[5]['details']=={'coverage':handoff['coverage']} and events[6]['details']=={'image':cfg['app']} and events[7]['details']=={'container':handoff['container']} and events[8]['details']==handoff and events[9]['details']=={} and stop_pair(10,names[1]) and stop_pair(12,names[2]) and stop_pair(14,names[3]) and events[16]['details']=={} and events[17]['details']=={'previously_closed':False} and stop_pair(18,names[4]) and events[20]['details']=={'first_enrollment':True},'FORWARD_RECOVERY_WEB_EVIDENCE')
        need(events[-3]['details']=={'backup':events[-4]['details']['backup'],'pending':pending} and events[-2]['details']=={'count':len(pending),'pending':pending} and events[-1]['details']=={'phase':'replace'} and events[-4]['event']=='fresh-backup-verified' and events[-4]['details'].get('backup') and events[-6]['details']==checkpoint,'FORWARD_RECOVERY_WEB_MIGRATION_EVIDENCE')
        fly='fly_retained_sample' in doc.get('evidence',{})
        need(isinstance(checkpoint,dict) and set(checkpoint)==({'count','fingerprint','fly'} if fly else {'count','fingerprint'}) and type(checkpoint['count']) is int and checkpoint['count']>=0 and re.fullmatch(r'[0-9a-f]{32}',checkpoint['fingerprint']),'FORWARD_RECOVERY_WEB_CHECKPOINT')
        if fly:
            f=checkpoint['fly']
            need(isinstance(f,dict) and set(f)=={'count','fingerprint'} and type(f['count']) is int and f['count']>=0 and isinstance(f['fingerprint'],str) and HEX.fullmatch(f['fingerprint']),'FORWARD_RECOVERY_FLY_CHECKPOINT')


def state(engine,run_id,tool,role,original_tool=None):
    p=journal_path(run_id,tool)
    if not p.exists():return {'schema':1,'run_id':run_id,'original_tool_sha256':None,'recovery_tool_sha256':tool,'role':role,'status':'new','events':[]}
    safe(p);v=engine.read(p);need(v['schema']==1 and v['run_id']==run_id and v['recovery_tool_sha256']==tool and v['role']==role and isinstance(v['events'],list) and (original_tool is None or v.get('original_tool_sha256')==original_tool),'FORWARD_RECOVERY_STATE_SCOPE');return v


def save(engine,run_id,tool,v,**values):v.update(**values);engine.atomic(journal_path(run_id,tool),v)


def recovery_record(engine,run_id,tool,v):
    def record(name,details=None):v['events'].append({'time':engine.now(),'event':name,'details':details or {}});save(engine,run_id,tool,v);print('FORWARD_RECOVERY_EVENT='+name,flush=True)
    return record


def inactive_original_units(tx,co,s,role):
    phases=('fence','replace','open','restore','restore-open') if role=='infra' else ('deploy','rollback')
    need(not any(co.unit_active(tx.routine_unit(s,role,p)) for p in phases),'FORWARD_RECOVERY_ORIGINAL_UNIT_ACTIVE')


def archive_original(tx,d,v,label):
    import coordinator_peer as peer
    raw=(d/'routine-journal.json').read_bytes();need(json.loads(raw)==v,'FORWARD_RECOVERY_ORIGINAL_JOURNAL_DRIFT')
    digest=sha(raw);peer.install_exact(d/(label+'-'+digest+'.json'),raw);return digest


def infra_preflight(tx,gateway,d,m,cfg,pins,role,s,doc,v):
    import renewal_coordinator as renewal,forward_gateway_reconcile as reconcile
    engine,c,co,admission,a,_=tx.routine_modules();inactive_original_units(tx,co,s,role)
    tx.routine_require_approval(d,s,cfg);tx.routine_assert_no_other(engine,d);new=tx.routine_current(d,m,cfg,pins,role,s,doc);svc=co.service(doc,co.RUNNER)
    def gateway_fence():
        row=tx.routine_gateway_fence(c,co,admission,a,doc,svc,'old',v)
        need(admission.old_snapshot(c,row,False),'FORWARD_RECOVERY_RUNNER_DRIFT')
    # Reconcile the real second failure without erasing any original event.
    need(event_names(v)==INFRA_EVENTS+reconcile.TAIL,'FORWARD_CONTAINED_HISTORY')
    links=v['events'][-3]['details'];need(set(links)=={'archive_sha256','gateway_journal_sha256'} and all(HEX.fullmatch(x) for x in links.values()),'FORWARD_CONTAINED_ARCHIVE_LINKS')
    old,old_sha=reconcile.read(d/('routine-forward-infra-'+links['archive_sha256']+'.json'),safe)
    need(old_sha==links['archive_sha256'],'FORWARD_CONTAINED_ORIGINAL_ARCHIVE')
    history(old,role,doc,cfg);reconcile.exact_history(v,old,INFRA_EVENTS)
    work=d/'occupied-gateway-transition';safe(work,True)
    for n in ('original.service','candidate.service','temporary.service'):safe(work/n)
    transition,gateway_sha=reconcile.read(work/'journal.json',safe)
    prior,prior_sha=reconcile.read(d/('routine-forward-gateway-'+links['gateway_journal_sha256']+'.json'),safe)
    need(prior_sha==links['gateway_journal_sha256']==transition.get('recovery_of_sha256'),'FORWARD_CONTAINED_GATEWAY_ARCHIVE')
    attempt=reconcile.previous_attempt(d,s,ORIGINAL_TOOL,transition,co,safe,PACKAGE_PIN)
    # No change to the active renewal key, owner or controller.
    gateway_fence();renewal.retained_proof(c,new,doc,v['renewal_handoff'])
    expected=doc['evidence']['retained_hosting'];policy=renewal.settings(doc['release']);enrolled=renewal.candidate_control(policy);enrolled_pins=policy['compatibility']['candidate']
    need(v['renewal_handoff']['plan']['new_controller']==str(enrolled) and v['renewal_handoff']['plan']['controller_pins']==enrolled_pins,'FORWARD_CONTAINED_CONTROL_PLAN')
    auth_sha=v['renewal_handoff']['plan']['new_auth_sha256']
    original,temporary,before,old_process=reconcile.verify_gateway_artifacts(gateway,c,new,expected,enrolled,enrolled_pins,auth_sha,d,transition,prior,gateway_fence)
    selected,selected_pins,files=reconcile.closure(gateway,renewal,enrolled,enrolled_pins,PACKAGE_GATEWAY)
    reconcile.verify_original_endpoint(tx,d,s,m,ORIGINAL_TOOL)
    need(not os.path.lexists(d/('routine-forward-gateway-work-'+PACKAGE_PIN)),'FORWARD_GATEWAY_WORK_EXISTS')
    return engine,c,new,renewal,gateway_fence,gateway_sha,expected,enrolled,enrolled_pins,auth_sha,original,temporary,before,old_process,selected,selected_pins,files,attempt


def run_infra(tx,gateway,ctx,v,record,recovery_tool):
    import coordinator_peer as peer,forward_gateway_reconcile as reconcile
    d,m,cfg,pins,role,s,doc=ctx
    engine,c,new,renewal,gateway_fence,gateway_sha,expected,enrolled,enrolled_pins,auth_sha,original,temporary,before,old_process,selected,selected_pins,files,attempt=infra_preflight(tx,gateway,d,m,cfg,pins,role,s,doc,v)
    gateway_raw=(d/'occupied-gateway-transition'/'journal.json').read_bytes();need(sha(gateway_raw)==gateway_sha,'FORWARD_RECOVERY_GATEWAY_JOURNAL_DRIFT')
    peer.install_exact(d/('routine-forward-gateway-'+gateway_sha+'.json'),gateway_raw)
    original_sha=archive_original(tx,d,v,'routine-forward-infra');original_record=tx.routine_record(d,v)
    original_record('forward-contained-infra-intent',{'archive_sha256':original_sha,'gateway_journal_sha256':gateway_sha,**attempt,'recovery_tool_sha256':recovery_tool})
    # Preserve the earlier gateway journal and unit bytes, never reset them.
    work=d/('routine-forward-gateway-work-'+recovery_tool);work.mkdir(mode=0o700);peer.sync_dir(d)
    transition=work/'occupied-gateway-transition';transition.mkdir(mode=0o700);peer.sync_dir(work)
    peer.install_exact(transition/'contained-temporary.service',temporary)
    candidate,corrected_temporary=gateway.unit_bytes(original,P(expected['controller']),selected)
    for name,raw in (('original.service',original),('candidate.service',candidate),('temporary.service',corrected_temporary)):peer.install_exact(transition/name,raw)
    journal={'schema':1,'phase':'prepared','before':before,'candidate_unit_sha256':sha(candidate),'temporary_unit_sha256':sha(corrected_temporary),'old_process':old_process,'activation_authorized':False,'recovery_of_sha256':gateway_sha,'recovery_tool_sha256':recovery_tool}
    engine.atomic(transition/'journal.json',journal)
    original_record('forward-gateway-closure-install-intent',{'path':str(selected),'pins':selected_pins})
    gateway.h.install_controller(selected,files)
    # The derivative is gateway-only. It never accepts a renewal or publish SSH command.
    control_path=selected/gateway.control.CONTROL;mode=stat.S_IMODE(gateway.h.safe_file(control_path,(0,)).st_mode)
    if mode==0o644:gateway.control.mode_exact(control_path,0o644,0o600,selected_pins['controller/'+gateway.control.CONTROL])
    need(gateway.h.old_controller_pins(selected)==selected_pins and stat.S_IMODE(gateway.h.safe_file(control_path,(0,)).st_mode)==0o600,'FORWARD_GATEWAY_CLOSURE_POSTCONDITION')
    original_record('forward-gateway-closure-installed',{'path':str(selected)})
    reconcile.replace_endpoint(tx,d,s,m,ORIGINAL_TOOL,recovery_tool,original_record)
    # Delete only the already-stopped exact unit, after archiving it. No service stop.
    gateway_fence();renewal.retained_proof(c,new,doc,v['renewal_handoff'])
    service=gateway.TEMP_SERVICE
    need(c.out(['systemctl','show',service,'-p','ActiveState','--value'])=='inactive' and c.out(['systemctl','show',service,'-p','MainPID','--value'])=='0' and gateway.TEMP_UNIT.read_bytes()==temporary,'FORWARD_CONTAINED_TEMP_DRIFT')
    gateway.h.safe_file(gateway.TEMP_UNIT,(0,));original_record('forward-contained-unit-remove-intent',{'sha256':sha(temporary)})
    gateway.TEMP_UNIT.unlink();gateway.h.sync_dir(gateway.TEMP_UNIT.parent);gateway.command('/usr/bin/systemctl','daemon-reload')
    original_record('forward-contained-unit-removed')
    with gateway.listener(c,old_process,[old_process]) as sock:
        import socket
        need(sock.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT)==1,'FORWARD_CONTAINED_REUSEPORT_STATE')
    gateway.probe(c,old_process,[old_process],new['HOSTING_DOMAIN'])
    receipt=gateway.transaction(c,new,expected,selected,selected_pins,auth_sha,work,original,candidate,corrected_temporary,journal,old_process,gateway_fence,original_record,renewal_control=enrolled,renewal_control_pins=enrolled_pins)
    receipt['recovery_gateway_sha256']=sha(PACKAGE_GATEWAY)
    handoff={**v['renewal_handoff'],'gateway':receipt};renewal.retained_proof(c,new,doc,handoff);tx.routine_save(d,v,renewal_handoff=handoff);gateway_fence()
    original_record('forward-recovery-infra-complete',{'recovery_tool_sha256':recovery_tool})
    tx.routine_save(d,v,status='ready',finished=engine.now(),forward_recovery={'tool_sha256':recovery_tool,'archive_sha256':original_sha})
    status,active,ready=tx.routine_infra_proof(d,m,cfg,pins,role,s,doc,v);need((status,active,ready)==('ready',False,True),'FORWARD_RECOVERY_INFRA_FINAL_PROOF')
    record('infra-ready',{'original_archive_sha256':original_sha,'gateway_archive_sha256':gateway_sha})


def web_preflight(tx,d,m,cfg,pins,role,s,doc,v,require_infra=True):
    engine,c,co,_,a,_=tx.routine_modules();history(v,role,doc,cfg);inactive_original_units(tx,co,s,role)
    tx.routine_require_approval(d,s,cfg);tx.routine_assert_no_other(engine,d);new=tx.routine_current(d,m,cfg,pins,role,s,doc)
    selected=doc['component_selected'];signer_selected=bool(a.ingress_ref(cfg.get('runtime_policy')));enrolled=doc.get('evidence',{}).get('ingress_enrolled',False)
    need(selected and signer_selected and not enrolled and 'retained_publications' in doc.get('evidence',{}),'FORWARD_RECOVERY_WEB_SCOPE')
    targets=(co.AUTH,co.WORKER,co.WEB,co.SIGNER);stopped=(co.WEB,co.WORKER,co.RECEIVER,co.AUTH,co.SIGNER)
    tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,stopped);need(all(co.stopped(tx.routine_row(c,co,doc,n)) for n in stopped),'FORWARD_RECOVERY_WEB_FENCE')
    need(tx.routine_workload_idle(co,doc) and (tx.routine_checkpoint(co,doc) if 'fly_retained_sample' in doc.get('evidence',{}) else tx.checkpoint(co))==v['checkpoint'],'FORWARD_RECOVERY_CHECKPOINT_OR_WORKLOAD_DRIFT');tx.routine_ledger(c,co,a,new,doc,True)
    backup=v['events'][-4]['details']['backup'];need(engine.verify_backup('web',backup)==backup,'FORWARD_RECOVERY_BACKUP_DRIFT')
    if require_infra:
        remote=tx.routine_rpc(d,m,s);need(remote['status']=='ready' and not remote['active'] and remote['phase_ready'],'FORWARD_RECOVERY_INFRA_NOT_READY')
    need(a.ingress_dir(),'FORWARD_RECOVERY_INGRESS_FENCE')
    import renewal_coordinator as renewal
    guard=renewal.retained_web_recovery_guard(m,cfg,doc,tx.retained_active(doc['evidence']['retained_publications']),v['renewal_handoff']);guard()
    return engine,c,co,a,new,selected,signer_selected,enrolled,targets,stopped,guard


def run_web(tx,ctx,v,record):
    d,m,cfg,pins,role,s,doc=ctx;engine,c,co,a,new,selected,signer_selected,enrolled,targets,stopped,guard=web_preflight(tx,d,m,cfg,pins,role,s,doc,v)
    original_sha=archive_original(tx,d,v,'routine-forward-web');original_record=tx.routine_record(d,v)
    tx.routine_save(d,v,status='running',forward_recovery={'tool_sha256':PACKAGE_PIN,'archive_sha256':original_sha})
    original_record('forward-recovery-web-intent',{'archive_sha256':original_sha,'migration_replayed':False})
    try:tx.routine_web_finish(d,m,cfg,pins,role,s,doc,v,original_record,new,selected,signer_selected,enrolled,targets,stopped,v['checkpoint'],None,guard)
    except BaseException as error:
        code=str(error) if isinstance(error,RuntimeError) and re.fullmatch(r'[A-Z0-9_:.-]+',str(error)) else type(error).__name__
        tx.routine_save(d,v,status='blocked',error=code,finished=engine.now());raise
    need(v['status']=='passed','FORWARD_RECOVERY_WEB_FINAL_PROOF');record('web-passed',{'original_archive_sha256':original_sha,'migration_replayed':False})


def quiesce_failed_gateway(tx,gateway,ctx,original_tool,attempt):
    """Stop only the never-ready temporary unit. Keep both journals and unit bytes."""
    import renewal_coordinator as renewal
    d,m,cfg,pins,role,s,doc=ctx
    engine,c,co,admission,a,_=tx.routine_modules()
    need(role=='infra' and HEX.fullmatch(attempt),'FORWARD_RECOVERY_QUIESCE_SCOPE')
    fd=engine.lock(BASE/'deployment.lock')
    try:
        tx.routine_require_approval(d,s,cfg)
        inactive_original_units(tx,co,s,role)
        failed=state(engine,s['run_id'],attempt,role)
        need(failed['original_tool_sha256']==original_tool and
             failed['status']=='blocked' and failed['error']=='GATEWAY_CANDIDATE_NOT_READY' and
             not co.unit_active(unit(role,attempt)),'FORWARD_RECOVERY_QUIESCE_ATTEMPT')
        current=tx.routine_state(d,s,role)
        tail=('forward-recovery-infra-intent','occupied-gateway-reuseport-reconciled','occupied-gateway-temporary-unit-intent')
        need(current['status']=='blocked' and event_names(current)==INFRA_EVENTS+tail,'FORWARD_RECOVERY_QUIESCE_HISTORY')
        links=current['events'][-3]['details']
        original_sha=links['archive_sha256']
        gateway_sha=links['gateway_journal_sha256']
        need(all(HEX.fullmatch(v) for v in (original_sha,gateway_sha)),'FORWARD_RECOVERY_QUIESCE_ARCHIVE_PIN')
        for prefix,digest in (('infra',original_sha),('gateway',gateway_sha)):
            path=d/('routine-forward-'+prefix+'-'+digest+'.json')
            tx.safe(path)
            need(sha(path.read_bytes())==digest,'FORWARD_RECOVERY_QUIESCE_ARCHIVE_DRIFT')
        work=d/'occupied-gateway-transition'
        tx.safe(work,True)
        saved=work/'journal.json'
        tx.safe(saved)
        transition=engine.read(saved)
        need(transition['phase']=='temporary-unit-intent' and 'temporary_process' not in transition and
             transition['recovery_of_sha256']==gateway_sha,'FORWARD_RECOVERY_QUIESCE_PHASE')
        gateway.h.safe_file(gateway.TEMP_UNIT,(0,))
        need(sha(gateway.TEMP_UNIT.read_bytes())==transition['temporary_unit_sha256'],
             'FORWARD_RECOVERY_QUIESCE_UNIT_DRIFT')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc)
        svc=co.service(doc,co.RUNNER)
        def prove_preservation():
            row=tx.routine_gateway_fence(c,co,admission,a,doc,svc,'old',current)
            need(admission.old_snapshot(c,row,False),'FORWARD_RECOVERY_QUIESCE_RUNNER')
            renewal.retained_proof(c,new,doc,current['renewal_handoff'])
            original=transition['old_process']
            with gateway.listener(c,original,[original]):
                pass
            gateway.probe(c,original,[original],m['HOSTING_DOMAIN'])
        service=gateway.TEMP_SERVICE
        need(c.out(['systemctl','show',service,'-p','FragmentPath','--value'])==str(gateway.TEMP_UNIT) and
             c.out(['systemctl','show',service,'-p','DropInPaths','--value'])=='',
             'FORWARD_RECOVERY_QUIESCE_UNIT_SCOPE')
        prove_preservation()
        target=d/('routine-forward-quiesce-'+attempt+'.json')
        receipt={'schema':1,'run_id':s['run_id'],'attempt_sha256':attempt,'temporary_unit_sha256':transition['temporary_unit_sha256']}
        if target.exists():
            tx.safe(target)
            previous=engine.read(target)
            need(all(previous.get(k)==v for k,v in receipt.items()) and previous['status'] in ('intent','passed'),
                 'FORWARD_RECOVERY_QUIESCE_RECEIPT')
        else:
            engine.atomic(target,{**receipt,'status':'intent','time':engine.now()})
        if co.unit_active(service.removesuffix('.service')):
            gateway.command('/usr/bin/systemctl','stop',service)
        need(not co.unit_active(service.removesuffix('.service')) and
             c.out(['systemctl','show',service,'-p','MainPID','--value'])=='0',
             'FORWARD_RECOVERY_QUIESCE_STILL_ACTIVE')
        prove_preservation()
        if not target.exists() or engine.read(target)['status']=='intent':
            engine.atomic(target,{**receipt,'status':'passed','time':engine.now()})
        print('FORWARD_RECOVERY_TEMPORARY_GATEWAY_QUIESCED=PASS',flush=True)
    finally:
        os.close(fd)


def recovered_peer(run_id,original_tool,recovery_tool,action):
    """Same forced key and nonce protocol; only status and the pending open phase.

    No replacement, rollback, migration, arbitrary command or new authority.
    The existing coordinator executes open under its original unit and lock.
    """
    import contextlib
    with contextlib.redirect_stdout(sys.stderr):
        tx,gateway,ctx=context(run_id,original_tool,recovery_tool,'infra');d,m,cfg,pins,role,s,doc=ctx
        engine,c,co,*_=tx.routine_modules();v=state(engine,run_id,recovery_tool,role,original_tool)
        need(v['status']=='passed','FORWARD_RECOVERY_PEER_INFRA_NOT_PASSED')
        original=tx.routine_state(d,s,role)
        need(original.get('forward_recovery',{}).get('tool_sha256')==recovery_tool and original.get('renewal_handoff',{}).get('gateway',{}).get('recovery_gateway_sha256')==sha(PACKAGE_GATEWAY),'FORWARD_RECOVERY_PEER_RECEIPT')
        if action=='open-run':
            need(original.get('status')=='submitted' and original.get('phase')=='open' and original.get('prior')=='ready','FORWARD_RECOVERY_PEER_OPEN_STATE')
            tx.routine_transaction_entry('transaction-run','open');return
        need(action=='peer-endpoint','FORWARD_RECOVERY_PEER_ACTION')
        raw=sys.stdin.buffer.readline(8193);need(len(raw)<=8192 and not sys.stdin.buffer.read(1),'FORWARD_RECOVERY_PEER_REQUEST_SIZE');q=json.loads(raw)
        tx.routine_validate_request(q,s);need(q['operation']=='routine-status' or (q['operation']=='routine-submit' and q['phase']=='open'),'FORWARD_RECOVERY_PEER_PHASE')
        def submit(directory,scope,actual,phase,journal):
            need(directory==d and scope==s and actual=='infra' and phase=='open' and journal['status']=='ready','FORWARD_RECOVERY_PEER_OPEN_SCOPE')
            name=tx.routine_unit(s,role,phase);need(not co.unit_active(name),'ROUTINE_UNIT_ACTIVE')
            tx.routine_save(d,journal,status='submitted',prior='ready',phase='open')
            path=package_directory(run_id,recovery_tool)/'routine_forward_recovery.py'
            argv=['systemd-run','--no-block','--collect','--unit='+name,'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=3600','/usr/bin/python3','-I','-B',str(path),run_id,original_tool,recovery_tool,role,'open-run']
            try:co.command(argv,20)
            except BaseException:tx.routine_save(d,journal,status='blocked',error='SUBMISSION_OUTCOME_REVIEW');raise
            return name
        if q['operation']=='routine-submit':
            fd=engine.lock(BASE/'deployment.lock')
            try:
                # Delegate the ordinary pre-open proof and transition checks.
                tx.routine_submit=submit;result=tx.routine_transaction_endpoint(d,m,cfg,pins,role,s,doc,q)
            finally:os.close(fd)
        else:
            if original.get('status')=='opened':
                import renewal_coordinator as renewal
                new=tx.routine_current(d,m,cfg,pins,role,s,doc)
                renewal.retained_proof(c,new,doc,original['renewal_handoff'])
            result=tx.routine_transaction_endpoint(d,m,cfg,pins,role,s,doc,q)
    print(json.dumps(result,sort_keys=True),flush=True)


def dispatch(run_id,original_tool,recovery_tool,role,action):
    need(role in ('infra','web') and action in ('status','submit','run'),'FORWARD_RECOVERY_ARGUMENTS')
    tx,gateway,ctx=context(run_id,original_tool,recovery_tool,role);d,m,cfg,pins,actual,s,doc=ctx;engine,c,co,*_=tx.routine_modules();v=state(engine,run_id,recovery_tool,role,original_tool if journal_path(run_id,recovery_tool).exists() else None);v['original_tool_sha256']=original_tool
    active=co.unit_active(unit(role,recovery_tool))
    if action=='status':
        original=tx.routine_state(d,s,role);shown=dict(v,systemd_active=active,original_status=original['status'],original_phase=original.get('phase'),original_error=original.get('error'))
        if shown['status'] in ('submitted','running') and not active:shown['status']='interrupted-or-inactive'
        print(json.dumps(shown,sort_keys=True),flush=True);return
    lock_path=BASE/'deployment.lock'
    # The detached service can start before its submitter releases the lock.
    # Match the ordinary routine's blocking acquisition for the durable job.
    fd=os.open(lock_path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600) if action=='run' else engine.lock(lock_path)
    try:
        if action=='run':fcntl.flock(fd,fcntl.LOCK_EX)
        v=state(engine,run_id,recovery_tool,role,original_tool if journal_path(run_id,recovery_tool).exists() else None);v['original_tool_sha256']=original_tool
        active=co.unit_active(unit(role,recovery_tool))
        if action=='submit':
            need(v['status']=='new' and not active,'FORWARD_RECOVERY_PRIOR_ATTEMPT_REVIEW')
            original=tx.routine_state(d,s,role)
            if role=='infra':infra_preflight(tx,gateway,d,m,cfg,pins,role,s,doc,original)
            else:web_preflight(tx,d,m,cfg,pins,role,s,doc,original)
            save(engine,run_id,recovery_tool,v,status='submitted',started=engine.now())
            argv=['systemd-run','--no-block','--collect','--unit='+unit(role,recovery_tool),'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=3600','/usr/bin/python3','-I','-B',str((package_directory(run_id,recovery_tool)/'routine_forward_recovery.py').resolve()),run_id,original_tool,recovery_tool,role,'run']
            try:co.command(argv,20)
            except BaseException:save(engine,run_id,recovery_tool,v,status='blocked',error='FORWARD_RECOVERY_SUBMISSION_OUTCOME_REVIEW',finished=engine.now());raise
            print('DURABLE_FORWARD_RECOVERY_SUBMITTED='+unit(role,recovery_tool),flush=True);return
        need(v['status']=='submitted' and active,'FORWARD_RECOVERY_RUN_STATE');save(engine,run_id,recovery_tool,v,status='running');record=recovery_record(engine,run_id,recovery_tool,v)
        try:
            original=tx.routine_state(d,s,role)
            if role=='infra':run_infra(tx,gateway,ctx,original,record,recovery_tool)
            else:run_web(tx,ctx,original,record)
            save(engine,run_id,recovery_tool,v,status='passed',finished=engine.now())
        except BaseException as error:
            code=str(error) if isinstance(error,RuntimeError) and re.fullmatch(r'[A-Z0-9_:.-]+',str(error)) else type(error).__name__
            save(engine,run_id,recovery_tool,v,status='blocked',error=code,finished=engine.now());raise RuntimeError(code) from None
    finally:os.close(fd)


def source_package(directory=None):
    root=P(__file__).resolve().parent if directory is None else P(directory)
    def encode(method):
        out=io.BytesIO()
        with zipfile.ZipFile(out,'w',method,compresslevel=9) as archive:
            for name in FILES:
                # Historical forward recovery is pinned to the exact reviewed
                # repair bytes, not to the evolving live controller source.
                if name=='production_gateway.py':
                    from forward_gateway_reconcile import CORRECTED_GATEWAY_SHA
                    raw=(root/'recovery-evidence'/'production_gateway.437866a7.py').read_bytes()
                    need(sha(raw)==CORRECTED_GATEWAY_SHA,'FORWARD_RECOVERY_GATEWAY_EVIDENCE_PIN')
                else:raw=(root/name).read_bytes()
                info=zipfile.ZipInfo(name,(1980,1,1,0,0,0));info.external_attr=0o600<<16;info.compress_type=method;archive.writestr(info,raw,compresslevel=9)
        return out.getvalue()
    raw=encode(zipfile.ZIP_DEFLATED)
    need(len(raw)<=1048576,'FORWARD_RECOVERY_PACKAGE_SIZE')
    return raw


# Like the canonical stage and media transports, use a private operator-owned
# SCP directory, then verify bounded bytes against the reviewed digest as root.
# No package content enters the remote command line.
READ_PACKAGE=r"""
def read_package(path,pin):
 import pwd
 need(re.fullmatch(r'/tmp/zb-forward\.[A-Za-z0-9]{8}/package\.zip',path) and re.fullmatch('[a-f0-9]{64}',pin))
 uid=pwd.getpwnam('deploy').pw_uid
 directory=os.open(str(P(path).parent),os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  st=os.fstat(directory);need(st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700)
  fd=os.open('package.zip',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory)
  try:
   st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and 0<st.st_size<=1048576)
   with os.fdopen(fd,'rb',closefd=False) as f:raw=f.read(1048577)
   need(len(raw)==st.st_size and hashlib.sha256(raw).hexdigest()==pin)
   return raw
  finally:os.close(fd)
 finally:os.close(directory)
"""


UPLOAD=r'''import hashlib,io,os,pathlib,re,stat,sys,tempfile,zipfile
rid,pin,package=sys.argv[1:];P=pathlib.Path;need=lambda ok:ok or (_ for _ in ()).throw(RuntimeError('FORWARD_RECOVERY_INSTALL'))
need(os.geteuid()==0 and re.fullmatch('[a-f0-9]{64}',rid) and re.fullmatch('[a-f0-9]{64}',pin));os.umask(0o077);d=P('/var/lib/zoebuild-deploy/runs')/rid;target=d/('routine-forward-code-'+pin)
for p in (P('/var/lib/zoebuild-deploy'),P('/var/lib/zoebuild-deploy/runs'),d):
 s=p.lstat();need(p.resolve()==p and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077)
''' + READ_PACKAGE + r'''
raw=read_package(package,pin)
with zipfile.ZipFile(io.BytesIO(raw)) as z:
 names=tuple(sorted(z.namelist()));expected=('application_update_activation.py','forward_gateway_reconcile.py','production_gateway.py','renewal_coordinator.py','renewal_enrollment.py','renewal_gateway_transition.py','routine_forward_recovery.py');need(names==expected)
 if target.exists():
  s=target.lstat();need(target.resolve()==target and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077 and (target/'package.zip').read_bytes()==raw and set(x.name for x in target.iterdir())==set(expected)|{'package.zip'} and all((target/n).read_bytes()==z.read(n) for n in expected))
 else:
  stage=P(tempfile.mkdtemp(prefix='.routine-forward-',dir=d));os.chmod(stage,0o700)
  for n in expected:
   p=stage/n;fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
   with os.fdopen(fd,'wb') as f:f.write(z.read(n));f.flush();os.fsync(f.fileno())
  p=stage/'package.zip';fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
  fd=os.open(stage,os.O_DIRECTORY);os.fsync(fd);os.close(fd);os.rename(stage,target);fd=os.open(d,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
print('FORWARD_RECOVERY_PACKAGE_INSTALLED='+pin)'''


STATUS=r'''import json,os,pathlib,re,stat,sys
rid,original,pin,role=sys.argv[1:];p=pathlib.Path('/var/lib/zoebuild-deploy/runs')/rid/('routine-forward-code-'+pin)/'routine_forward_recovery.py'
if not p.exists():print(json.dumps({'status':'not-installed','role':role,'systemd_active':False},sort_keys=True));raise SystemExit
s=p.lstat();assert os.geteuid()==0 and re.fullmatch('[a-f0-9]{64}',rid) and re.fullmatch('[a-f0-9]{64}',original) and re.fullmatch('[a-f0-9]{64}',pin) and role in ('infra','web') and stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077
os.execv('/usr/bin/python3',['/usr/bin/python3','-I','-B',str(p),rid,original,pin,role,'status'])'''

READONLY=r'''import hashlib,io,json,os,pathlib,re,stat,sys,types,zipfile
rid,original,pin,role,package=sys.argv[1:6];extra=sys.argv[6:];P=pathlib.Path;need=lambda ok:ok or (_ for _ in ()).throw(RuntimeError('FORWARD_RECOVERY_READONLY_PREFLIGHT'))
need(os.geteuid()==0 and role in ('infra','web') and all(re.fullmatch('[a-f0-9]{64}',x) for x in (rid,original,pin)));d=P('/var/lib/zoebuild-deploy/runs')/rid;code=d/('routine-code-'+original)
for p in (P('/var/lib/zoebuild-deploy'),P('/var/lib/zoebuild-deploy/runs'),d,code):
 s=p.lstat();need(p.resolve()==p and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077)
''' + READ_PACKAGE + r'''
raw=read_package(package,pin)
oldraw=(code/'package.zip').read_bytes();need(len(oldraw)<=2097152 and hashlib.sha256(oldraw).hexdigest()==original)
with zipfile.ZipFile(io.BytesIO(oldraw)) as oldz:
 ns=oldz.namelist();need(len(ns)==len(set(ns)) and all(re.fullmatch('[a-zA-Z0-9_.-]+',n) for n in ns) and set(x.name for x in code.iterdir())==set(ns)|{'package.zip'})
 for n in ns:
  p=code/n;st=p.lstat();need(p.resolve()==p and stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077 and p.read_bytes()==oldz.read(n))
z=zipfile.ZipFile(io.BytesIO(raw));expected=('application_update_activation.py','forward_gateway_reconcile.py','production_gateway.py','renewal_coordinator.py','renewal_enrollment.py','renewal_gateway_transition.py','routine_forward_recovery.py');need(tuple(sorted(z.namelist()))==expected);sys.path.insert(0,str(code))
def load(name,filename,canonical=None):
 m=types.ModuleType(name);m.__file__=str(canonical or ('forward-memory:/'+filename));sys.modules[name]=m;exec(compile(z.read(filename),m.__file__,'exec'),m.__dict__);return m
load('forward_gateway_reconcile','forward_gateway_reconcile.py');load('renewal_enrollment','renewal_enrollment.py');gateway=load('renewal_gateway_transition','renewal_gateway_transition.py');renewal=load('renewal_coordinator','renewal_coordinator.py');tx=load('forward_application_update_activation','application_update_activation.py',code/'application_update_activation.py');fr=load('forward_recovery_readonly','routine_forward_recovery.py');fr.bind_review(renewal,z.read('production_gateway.py'),pin,original)
ctx=tx.routine_context();rd,m,cfg,pins,actual,s,doc=ctx;need(rd==d and actual==role and s['run_id']==rid);v=tx.routine_state(d,s,role)
if extra:
 need(len(extra)==2 and extra[0]=='quiesce' and role=='infra');fr.quiesce_failed_gateway(tx,gateway,ctx,original,extra[1]);raise SystemExit
evidence={}
if role=='infra':
 proof=fr.infra_preflight(tx,gateway,d,m,cfg,pins,role,s,doc,v);evidence={'gateway_journal_sha256':proof[5],'renewal_controller':str(proof[7]),'corrected_gateway_controller':str(proof[14]),'corrected_gateway_sha256':hashlib.sha256(fr.PACKAGE_GATEWAY).hexdigest(),**proof[-1]}
else:fr.web_preflight(tx,d,m,cfg,pins,role,s,doc,v,False);evidence={'checkpoint':v['checkpoint']}
print(json.dumps({'evidence':evidence,'role':role,'status':'pass','original_status':v['status'],'original_journal_sha256':hashlib.sha256((d/'routine-journal.json').read_bytes()).hexdigest(),'events':len(v['events']),'migration_replayed':False},sort_keys=True))'''


def remote_status(deploy,m,role,run_id,original,pin):
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(STATUS)+' '+' '.join(shlex.quote(x) for x in (run_id,original,pin,role))
    raw=deploy.ssh(m,role,cmd,True,capture=True);value=json.loads(raw.strip().splitlines()[-1]);need(value.get('role')==role,'FORWARD_RECOVERY_REMOTE_STATUS');return value


@contextlib.contextmanager
def staged_package(deploy,m,role,raw):
    need(0<len(raw)<=1048576,'FORWARD_RECOVERY_PACKAGE_SIZE')
    remote=deploy.ssh(m,role,'umask 077; mktemp -d /tmp/zb-forward.XXXXXXXX',False)
    need(re.fullmatch(r'/tmp/zb-forward\.[A-Za-z0-9]{8}',remote),'FORWARD_RECOVERY_REMOTE_STAGING')
    target=remote+'/package.zip'
    try:
        with tempfile.TemporaryDirectory(prefix='zb-forward-transfer-') as tmp:
            p=P(tmp)/'package.zip';fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,'wb') as f:f.write(raw)
            subprocess.run(['scp','-p',*deploy.SSH_OPTIONS,str(p),'deploy@'+m['HOSTS'][role][0]+':'+target],check=True,stdin=subprocess.DEVNULL,timeout=300)
        yield target
    finally:
        deploy.ssh(m,role,'rm -f -- '+shlex.quote(target)+'; rmdir -- '+shlex.quote(remote),False)


def package_command(source,args):
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(source)+' '+' '.join(shlex.quote(x) for x in args)
    need(len(cmd.encode())<16384,'FORWARD_RECOVERY_SSH_COMMAND_SIZE')
    return cmd


def remote_preflight(deploy,m,role,run_id,original,pin,raw):
    with staged_package(deploy,m,role,raw) as path:
        cmd=package_command(READONLY,(run_id,original,pin,role,path))
        result=deploy.ssh(m,role,cmd,True,capture=True,timeout=240)
    value=json.loads(result.strip().splitlines()[-1]);need(value=={**value,'role':role,'status':'pass','migration_replayed':False} and type(value.get('events')) is int and HEX.fullmatch(value.get('original_journal_sha256','')),'FORWARD_RECOVERY_READONLY_PREFLIGHT');return value


def wait_role(deploy,m,role,run_id,original,pin,timeout=3700):
    deadline=time.monotonic()+timeout
    while True:
        value=remote_status(deploy,m,role,run_id,original,pin);status=value['status']
        if status=='passed' and not value.get('systemd_active'):return value
        if status=='passed' and time.monotonic()<deadline:
            time.sleep(3)
            continue
        need(status in ('submitted','running') and value.get('systemd_active') and time.monotonic()<deadline,'FORWARD_RECOVERY_REMOTE_BLOCKED:'+role+':'+status)
        time.sleep(3)


def local_main(argv):
    p=argparse.ArgumentParser(prog='deploy.sh update-forward-recovery');p.add_argument('action',choices=('status','preflight','recover','quiesce','self-test'));p.add_argument('manifest',type=P,nargs='?');p.add_argument('--run-id');p.add_argument('--coordinator-sha');p.add_argument('--attempt-sha');p.add_argument('--expected-package-sha');p.add_argument('--confirm-quiesce',action='store_true');p.add_argument('--confirm-forward-recovery',action='store_true');p.add_argument('--confirm-maintenance',action='store_true');p.add_argument('--accept-no-auto-rollback',action='store_true');n=p.parse_args(argv)
    need((n.action=='quiesce')==n.confirm_quiesce==(n.attempt_sha is not None) and
         (n.attempt_sha is None or HEX.fullmatch(n.attempt_sha)),'FORWARD_RECOVERY_EXPLICIT_QUIESCE_AUTHORIZATION_REQUIRED')
    if n.action=='self-test':need(n.manifest is None and n.run_id is None and n.coordinator_sha is None and not n.confirm_forward_recovery and not n.confirm_maintenance and not n.accept_no_auto_rollback,'FORWARD_RECOVERY_SELF_TEST_SCOPE');selftest();return
    need(n.manifest is not None and isinstance(n.run_id,str) and HEX.fullmatch(n.run_id) and isinstance(n.coordinator_sha,str) and HEX.fullmatch(n.coordinator_sha),'FORWARD_RECOVERY_LOCAL_SCOPE')
    authorized=n.confirm_forward_recovery and n.confirm_maintenance and n.accept_no_auto_rollback
    need(authorized==(n.action=='recover'),'FORWARD_RECOVERY_EXPLICIT_AUTHORIZATION_REQUIRED')
    import deploy;manifest=deploy.manifest(n.manifest.resolve());raw=source_package();pin=sha(raw);need((n.action=='recover' and n.expected_package_sha==pin) or (n.action!='recover' and n.expected_package_sha is None),'FORWARD_RECOVERY_APPROVED_PACKAGE_PIN');need(0<len(raw)<=1048576,'FORWARD_RECOVERY_PACKAGE_SIZE');print('FORWARD_RECOVERY_TOOL_SHA256='+pin,flush=True);print('ORIGINAL_COORDINATOR_SHA256='+n.coordinator_sha,flush=True)
    if n.action=='quiesce':
        with staged_package(deploy,manifest,'infra',raw) as path:
            cmd=package_command(READONLY,(n.run_id,n.coordinator_sha,pin,'infra',path,'quiesce',n.attempt_sha))
            deploy.ssh(manifest,'infra',cmd,True,timeout=240)
        return
    if n.action=='preflight':
        for role in ('infra','web'):print('FORWARD_RECOVERY_PREFLIGHT_'+role.upper()+'='+json.dumps(remote_preflight(deploy,manifest,role,n.run_id,n.coordinator_sha,pin,raw),sort_keys=True),flush=True)
        print('PRODUCTION_MUTATED=NO FORWARD_RECOVERY_PREFLIGHT=PASS',flush=True);return
    if n.action=='status':
        for role in ('infra','web'):print('FORWARD_RECOVERY_STATUS_'+role.upper()+'='+json.dumps(remote_status(deploy,manifest,role,n.run_id,n.coordinator_sha,pin),sort_keys=True),flush=True)
        print('PRODUCTION_MUTATED=NO',flush=True);return
    for role in ('infra','web'):
        with staged_package(deploy,manifest,role,raw) as path:
            deploy.ssh(manifest,role,package_command(UPLOAD,(n.run_id,pin,path)))
    for role in ('infra','web'):
        value=remote_status(deploy,manifest,role,n.run_id,n.coordinator_sha,pin)
        if value['status']=='new':
            path=package_directory(n.run_id,pin)/'routine_forward_recovery.py';cmd='sudo /usr/bin/python3 -I -B '+shlex.quote(str(path))+' '+' '.join(shlex.quote(x) for x in (n.run_id,n.coordinator_sha,pin,role,'submit'));deploy.ssh(manifest,role,cmd)
        elif value['status']=='passed' and not value.get('systemd_active'):continue
        elif value['status']=='passed':pass
        else:need(value['status'] in ('submitted','running') and value.get('systemd_active'),'FORWARD_RECOVERY_PRIOR_ATTEMPT_REVIEW:'+role)
        wait_role(deploy,manifest,role,n.run_id,n.coordinator_sha,pin)
    print('FORWARD_RECOVERY_TECHNICAL_ACTIVATION=PASS',flush=True)


def transport_selftest(raw):
    from unittest.mock import patch
    import types
    calls=[];remote='/tmp/zb-forward.ABCDef12';target=remote+'/package.zip'
    def ssh(m,role,cmd,tty=True,**kw):
        calls.append(cmd)
        if cmd.startswith('umask'):return remote
        if cmd.startswith('rm -f'):return ''
        raise AssertionError('unexpected remote operation')
    deploy=types.SimpleNamespace(ssh=ssh,SSH_OPTIONS=['-o','StrictHostKeyChecking=yes'])
    m={'HOSTS':{'web':['192.0.2.1','fixture']}}
    payload=raw+b'X'*200000
    def copy(args,**kw):
        assert args[:2]==['scp','-p'] and args[-1]=='deploy@192.0.2.1:'+target
        assert P(args[-2]).read_bytes()==payload and stat.S_IMODE(P(args[-2]).stat().st_mode)==0o600
    with patch.object(subprocess,'run',side_effect=copy):
        with staged_package(deploy,m,'web',payload) as path:
            assert path==target
            for source,args in ((UPLOAD,('a'*64,'b'*64,path)),(READONLY,('a'*64,'b'*64,'c'*64,'web',path)),(READONLY,('a'*64,'b'*64,'c'*64,'infra',path,'quiesce','d'*64))):
                cmd=package_command(source,args);assert len(cmd.encode())<16384 and shlex.split(cmd)[-len(args):]==list(args)
        assert len(calls)==2 and calls[-1]=='rm -f -- '+target+'; rmdir -- '+remote
    with patch.object(subprocess,'run',side_effect=subprocess.CalledProcessError(1,['scp'])):
        try:
            with staged_package(deploy,m,'web',payload):raise AssertionError('failed transfer yielded package')
        except subprocess.CalledProcessError:pass
        else:raise AssertionError('failed transfer accepted')
        assert len(calls)==4 and calls[-1].startswith('rm -f')
    # Execute the same bounded file reader used in the remote bootstrap.
    # Mock only the deploy-account uid; all file opens, modes and digests
    # are real, including the symlink and wrong-pin denials.
    import pwd
    namespace={'P':P,'os':os,'re':re,'stat':stat,'hashlib':hashlib,'need':lambda ok:need(ok,'FIXTURE_PACKAGE_REJECTED')}
    exec(READ_PACKAGE,namespace);reader=namespace['read_package']
    directory='/tmp/zb-forward.'+os.urandom(4).hex();os.mkdir(directory,0o700)
    try:
        file=P(directory)/'package.zip';file.write_bytes(raw);file.chmod(0o600)
        with patch.object(pwd,'getpwnam',return_value=types.SimpleNamespace(pw_uid=os.getuid())):
            assert reader(str(file),sha(raw))==raw
            def reject(pin):
                try:reader(str(file),pin)
                except (RuntimeError,OSError):return
                raise AssertionError('invalid package accepted')
            reject('0'*64)
            file.chmod(0o644);reject(sha(raw));file.chmod(0o600)
            file.unlink();file.symlink_to('/dev/null');reject(sha(raw))
    finally:
        import shutil
        shutil.rmtree(directory)
    print('FORWARD_RECOVERY_SCP_TRANSPORT_SELF_TEST=PASS (oversized argv payload, bounded command, private file, cleanup and failed transfer; no host access)')


def selftest():
    import copy,tempfile
    import forward_gateway_reconcile as reconcile
    raw=source_package();need(raw==source_package() and sha(raw)==sha(source_package()),'FORWARD_RECOVERY_PACKAGE_NONDETERMINISTIC')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:need(tuple(sorted(z.namelist()))==FILES and all(z.read(n) for n in FILES) and sha(z.read('production_gateway.py'))==reconcile.CORRECTED_GATEWAY_SHA,'FORWARD_RECOVERY_PACKAGE_SELF_TEST')
    transport_selftest(raw)
    compile(UPLOAD,'forward-upload','exec');compile(STATUS,'forward-status','exec');compile(READONLY,'forward-readonly','exec')
    ident='a'*64;policy={'Name':'unless-stopped','MaximumRetryCount':0};runner={'id':ident};doc={'component_selected':False,'baseline':{'zoebuild-runner-runner-1':runner},'evidence':{}}
    infra={'schema':1,'role':'infra','status':'blocked','prior':'fenced','phase':'replace','error':'GATEWAY_REUSEPORT_SELECTOR_UNAVAILABLE','renewal_handoff':{'phase':'independent-proved'},'events':[{'event':name,'details':({} if i>2 else ({'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission','marker':{'gid':0,'uid':0,'mode':0o444}} if i==0 else {'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission'} if i==1 else {'id':ident,'zero_samples':3}))} for i,name in enumerate(INFRA_EVENTS)]}
    history(infra,'infra',doc,{'runner':None,'hosting_plan':None})
    rejects=0
    for edit in (lambda x:x.update(status='running'),lambda x:x.update(error='RuntimeError'),lambda x:x['events'].pop(),lambda x:x.update(containers={}),lambda x:x['renewal_handoff'].update(gateway={})):
        bad=copy.deepcopy(infra);edit(bad)
        try:history(bad,'infra',doc,{'runner':None,'hosting_plan':None})
        except RuntimeError:rejects+=1
        else:raise AssertionError('accepted invalid forward history')
    names=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-fly-receiver-1','zoebuild-web-zoebuild-private-authority-1','zoebuild-web-zoebuild-ingress-signer-1');baseline={name:{'id':str(i+1)*64,'restart_policy':policy} for i,name in enumerate(names)};checkpoint={'count':1,'fingerprint':'f'*32};container={'id':'renewal'};handoff={'owner':'independent','coverage':'b'*64,'container':container,'gateway_replaced':False};pending=[{'name':'migration','sha256':'e'*64}];details=[{},None,None,{'phase':'fence'},{'phase':'fence'},{'coverage':handoff['coverage']},{'image':'image'},{'container':container},handoff,{},None,None,None,None,None,None,{}, {'previously_closed':False},None,None,{'first_enrollment':True},checkpoint,{}, {'backup':'/backup'}, {'backup':'/backup','pending':pending},{'count':1,'pending':pending},{'phase':'replace'}]
    for index,name in ((1,names[0]),(10,names[1]),(12,names[2]),(14,names[3]),(18,names[4])):
        details[index]={'name':name,'id':baseline[name]['id'],'restart_policy':policy};details[index+1]={'name':name,'id':baseline[name]['id'],'exit_code':0}
    web={'schema':1,'role':'web','status':'blocked','prior':'new','phase':'deploy','error':'RuntimeError','renewal_handoff':handoff,'checkpoint':checkpoint,'events':[{'event':name,'details':details[i]} for i,name in enumerate(WEB_EVENTS)]};web_doc={'component_selected':True,'baseline':baseline,'evidence':{}};web_cfg={'app':'image','migration_plan':{'pending':pending}}
    history(web,'web',web_doc,web_cfg)
    for edit in (lambda x:x['events'][-2]['details'].update(count=0),lambda x:x['events'][10]['details'].update(id='9'*64),lambda x:x['events'][8]['details'].update(coverage='c'*64)):
        bad=copy.deepcopy(web);edit(bad)
        try:history(bad,'web',web_doc,web_cfg)
        except RuntimeError:rejects+=1
        else:raise AssertionError('accepted invalid forward web history')
    need(rejects==8,'FORWARD_RECOVERY_REJECTION_SELF_TEST')
    print('FORWARD_RECOVERY_SELF_TEST=PASS (deterministic authenticated payload, exact history rejection, explicit authorization; no host access)',flush=True)


if __name__=='__main__':
    try:
        if len(sys.argv)==6 and all(HEX.fullmatch(x) for x in sys.argv[1:4]) and sys.argv[4]=='infra' and sys.argv[5] in ('peer-endpoint','open-run'):recovered_peer(*sys.argv[1:4],sys.argv[5])
        elif len(sys.argv)==6 and all(HEX.fullmatch(x) for x in sys.argv[1:4]) and sys.argv[4] in ('infra','web') and sys.argv[5] in ('status','submit','run'):dispatch(*sys.argv[1:])
        else:local_main(sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,zipfile.BadZipFile) as error:
        print('FORWARD_RECOVERY_BLOCKED='+(str(error) if isinstance(error,RuntimeError) else type(error).__name__),file=sys.stderr,flush=True);raise SystemExit(1)
