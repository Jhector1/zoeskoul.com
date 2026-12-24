#!/usr/bin/env python3
"""Discover and bind a confirmed app + static hosted runtime; explicit activation only."""
import argparse
import fcntl
import json
import os
import shlex
from pathlib import Path
import subprocess
import sys
import tempfile

import release_build as build
import release_preflight as preflight
import release_prepare as preparation
import release_stage_hosted as staging

HERE=Path(__file__).resolve().parent
need=build.need


def source_pin():
    import application_update as app
    return build.sha(json.dumps({name:build.sha((HERE/name).read_bytes()) for name in app.PREPARE_MODULES},sort_keys=True).encode())


def bind(c,state,engine,m,observed,*,discover=preparation.discover_policy,dispatch=None):
    import application_update as app
    import application_update_activation as act
    if dispatch is None:dispatch=app.stage_local
    cfg,request,result=staging.confirmed_stage(m,state,observed)
    revision=cfg['release'];pins=request['prepared'];binding={'schema':1,'request':request,'result':result}
    act.routine_hosted_binding_value(cfg,pins,binding)
    prior,bundle=discover(engine,m,observed['web_baseline'])
    need(preparation.application_policy(prior['policy'])==cfg['runtime_policy'] and build.sha(bundle)==cfg['runtime_policy']['hosted_renewal']['bundle_sha256'],'RELEASE_BIND_RETAINED_POLICY_DRIFT')
    target=state/(revision+'.hosted-bind.json')
    identity={'release':cfg,'binding':binding,'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':source_pin()}
    old=json.loads(preflight.private_read(target)) if target.exists() else None
    if old:
        need(old['schema']==1 and old['identity']==identity and old['phase'] in ('bind-intent','bound') and old['activation_authorized'] is False,'RELEASE_BIND_RECEIPT_DRIFT')
        if old['phase']=='bound':
            preparation.valid_result(old['result'],cfg,True)
            need(old['result']['pins']==pins,'RELEASE_BIND_PREPARATION_DRIFT')
            engine.verify_pages_cutover_local('update-bind',cfg['runtime_policy'])
            act.routine_peer_local(engine,m,cfg,pins,old['result']['tool_sha256'],'status')
            return old
    need(build.remote_head(c,'main')==revision,'RELEASE_BIND_MAIN_DRIFT')
    engine.verify_pages_cutover_local('update-bind',cfg['runtime_policy'])
    if old is None:build.atomic_receipt(target,{'schema':1,'identity':identity,'phase':'bind-intent','activation_authorized':False})
    with tempfile.TemporaryDirectory(prefix='zb-auto-bind-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        previous=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            got=preparation.valid_result(dispatch(engine,m,revision,cfg['app'],None,prepare_pins=pins,policy=cfg['runtime_policy'],hosted_binding=binding),cfg,True)
        finally:
            if previous is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=previous
    need(got['pins']==pins and build.remote_head(c,'main')==revision and source_pin()==identity['source_sha256'],'RELEASE_BIND_RESULT_DRIFT')
    need(staging.confirmed_stage(m,state,observed)==(cfg,request,result),'RELEASE_BIND_STAGE_DRIFT')
    value={'schema':1,'identity':identity,'phase':'bound','activation_authorized':False,'result':got}
    build.atomic_receipt(target,value)
    return value


def discover_shared_web(engine,m,image):
    import activation as a
    src=(HERE/'catalog.py').read_text()
    loader="import sys\nns={'__name__':'catalog_review'}\nexec(compile("+repr(src)+",'catalog.py','exec'),ns)\nns['shared_web_release_review'](*sys.argv[1:])"
    command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in (m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],m['LIVE_CATALOG_REVISION']))
    raw=engine.status_ssh(m,'web',command,capture=True)
    settings={**json.loads(preflight.marker(raw,'SHARED_WEB_RELEASE_POLICY')),'image':image}
    return a.shared_web_policy(settings)


# Exact reviewed transport-only source transition. Preparation and hosted-stage
# receipts remain immutable; only the failed, unapproved bind is superseded.
PEER_SIZE_PRIOR_SOURCE='334966e79920e2b19ac8e22608d52ceef32a28afba628c4cca1dd6c66d32ed20'
PEER_SIZE_FIXED_SOURCE='cc941c3e15abbd381b3f13c0b57992d6197de1ca40dc984cbeea96652b018296'


def supersede_peer_size_bind(state,engine,m,target,old,identity,pins,old_tool,read_status=None):
    import application_update_activation as act
    need(build.HEX.fullmatch(old_tool or '') and old=={'schema':1,'identity':{**identity,'source_sha256':PEER_SIZE_PRIOR_SOURCE},'phase':'bind-intent','activation_authorized':False} and identity['source_sha256']==PEER_SIZE_FIXED_SOURCE,'RELEASE_PEER_REPAIR_SCOPE')
    cfg=identity['release'];scope=act.routine_scope(m,cfg,pins,old_tool)
    if read_status is None:read_status=read_transaction_status
    for role in ('infra','web'):
        row=read_status(engine,m,scope,old_tool,role,require_unapproved=True)
        need(row=={'schema':1,'scope':scope,'role':role,'status':'new','events':[],'systemd_active':False},'RELEASE_PEER_REPAIR_NOT_NEW:'+role)
    # Old restricted authorization is removed via its exact, immutable tool.
    # Never modify either installed package, a host journal or prior stage proof.
    act.routine_peer_local(engine,m,cfg,pins,old_tool,'revoke')
    need(json.loads(preflight.private_read(target))==old,'RELEASE_PEER_REPAIR_RECEIPT_DRIFT')
    archive=state/(cfg['release']+'.peer-size-superseded-'+scope['run_id']+'.json')
    record={'schema':1,'scope':scope,'tool_sha256':old_tool,'retired':old,'replacement_source_sha256':identity['source_sha256'],'activation_authorized':False}
    if archive.exists():need(json.loads(preflight.private_read(archive))==record,'RELEASE_PEER_REPAIR_ARCHIVE_DRIFT')
    else:build.atomic_receipt(archive,record)
    print('RELEASE_UNAPPROVED_PEER_BIND_SUPERSEDED=PASS',flush=True)


def bind_full_redirect(c,state,engine,m,observed,*,discover=preparation.discover_policy,shared=discover_shared_web,dispatch=None,read_status=None,repair_peer_tool=None):
    """Complete the existing schema/redirect release with all five pinned images."""
    import application_update as app
    import application_update_activation as act
    import hosting_upgrade as hosting
    if dispatch is None:dispatch=app.stage_local
    if read_status is None:read_status=read_transaction_status
    plan=preparation.validate_migration_rehearsal_observation(observed)
    revision=observed['revision'];images=observed['images']
    schema_path=state/(revision+'.schema-preparation.json')
    coordination_path=state/(revision+'.redirect-coordination-preparation.json')
    schema_raw=preflight.private_read(schema_path);coordination_raw=preflight.private_read(coordination_path)
    completed=json.loads(schema_raw);coordination=json.loads(coordination_raw)
    old,pins,tool,scope=preparation.schema_scope(m,completed)
    need(completed['phase']=='schema-prepared' and old['release']==revision and old['app']==images['app_image'] and old['migration_plan']==plan,'RELEASE_FULL_SCHEMA_SCOPE')
    proof={role:read_status(engine,m,scope,tool,role) for role in ('infra','web')}
    need(proof['infra']['status']=='opened' and proof['web']['status']=='passed' and not any(row['systemd_active'] for row in proof.values()),'RELEASE_FULL_SCHEMA_NOT_COMPLETED')
    preparation.schema_status(state,engine,m,completed,read_status=lambda e,m,s,t,r:proof[r])
    prior,bundle=discover(engine,m,observed['web_baseline'])
    policy=preparation.application_policy(prior['policy'])
    need(policy==old['runtime_policy'] and build.sha(bundle)==policy['hosted_renewal']['bundle_sha256'],'RELEASE_FULL_RETAINED_POLICY_DRIFT')
    for key in ('cloudflare_pages_runner','preview_budget'):
        if prior['policy'].get(key):policy[key]=prior['policy'][key]
    policy=preparation.redirect_coordination_policy(state,observed,old,pins,policy)
    previous_cfg=app.stage_arguments(revision,images['app_image'],images['runner_image'],policy=policy,post_schema=plan)
    need(coordination['schema']==1 and coordination['phase']=='prepared' and coordination['activation_authorized'] is False and coordination['release']==previous_cfg and coordination['identity']['schema_receipt_sha256']==build.sha(schema_raw) and coordination['identity']['build_receipt_sha256']==observed['build_receipt_sha256'] and coordination['identity']['images']==images,'RELEASE_FULL_REDIRECT_COORDINATION_REQUIRED')
    preparation.valid_result(coordination['prepared'],previous_cfg,True)
    policy.pop('retained_ingress_signer_image')
    policy['ingress_signer_image']=images['signer_image']
    if prior['policy'].get('ingress_maintenance_progress'):policy['ingress_maintenance_progress']=True
    policy['shared_web']=shared(engine,m,images['web_image'])
    cfg=app.stage_arguments(revision,images['app_image'],images['runner_image'],policy=policy,post_schema=plan)
    identity={'release':cfg,'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':source_pin(),'coordination_sha256':build.sha(coordination_raw),'schema_sha256':build.sha(schema_raw),'build_receipt_sha256':observed['build_receipt_sha256']}
    prepared_path=state/(revision+'.full-redirect-preparation.json')
    stage_path=state/(revision+'.full-redirect-hosted-stage.json')
    target=state/(revision+'.hosted-bind.json')
    def stable():
        need(build.remote_head(c,'main')==revision and source_pin()==identity['source_sha256'] and preflight.private_read(schema_path)==schema_raw and preflight.private_read(coordination_path)==coordination_raw,'RELEASE_FULL_SOURCE_DRIFT')
    def stored(path,ident,phases):
        if not path.exists():return None
        v=json.loads(preflight.private_read(path))
        need(v['schema']==1 and v['identity']==ident and v['activation_authorized'] is False and v['phase'] in phases,'RELEASE_FULL_RECEIPT_DRIFT')
        return v
    def save(path,ident,phase,**extra):
        v={'schema':1,'identity':ident,'phase':phase,'activation_authorized':False,**extra};build.atomic_receipt(path,v);return v
    stable()
    with tempfile.TemporaryDirectory(prefix='zb-full-redirect-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        previous=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            opts={'policy':policy,'post_schema':plan}
            args=(engine,m,revision,cfg['app'],cfg['runner'])
            # Only the exact reviewed source pair can reuse the unchanged
            # preparation evidence from before this transport-only correction.
            prior_identity={**identity,'source_sha256':PEER_SIZE_PRIOR_SOURCE}
            if identity['source_sha256']==PEER_SIZE_FIXED_SOURCE and prepared_path.exists() and json.loads(preflight.private_read(prepared_path)).get('identity')==prior_identity:
                prepared=stored(prepared_path,prior_identity,('prepared',))
            else:prepared=stored(prepared_path,identity,('staged','prepared'))
            if prepared is None:
                engine.verify_pages_cutover_local('update-stage',policy)
                staged=preparation.valid_result(dispatch(*args,**opts),cfg,False)
                stable();prepared=save(prepared_path,identity,'staged',stage=staged)
            staged=preparation.valid_result(prepared['stage'],cfg,False)
            if prepared['phase']!='prepared':
                engine.verify_pages_cutover_local('update-prepare',policy)
                got=preparation.valid_result(dispatch(*args,stage_pins=staged['pins'],**opts),cfg,True)
                stable();prepared=save(prepared_path,identity,'prepared',stage=staged,prepared=got)
            pins=preparation.valid_result(prepared['prepared'],cfg,True)['pins']
            request={'image':images['hosted_runtime_image'],'review':observed['hosting_rollout'],'prepared':pins,'preparation_sha256':build.sha(preflight.private_read(prepared_path)),'build_receipt_sha256':observed['build_receipt_sha256']}
            hosting.validate_static_stage_request(cfg,request)
            stage_identity={'release':cfg,'request':request}
            previous_stage=stored(stage_path,stage_identity,('staged',))
            if previous_stage is None:
                result=dispatch(*args,static_runtime=request,**opts)
                stable();save(stage_path,stage_identity,'staged',result=result)
            else:result=previous_stage['result']
            binding={'schema':1,'request':request,'result':result}
            act.routine_hosted_binding_value(cfg,pins,binding)
            bind_identity={'release':cfg,'binding':binding,'manifest_sha256':identity['manifest_sha256'],'source_sha256':identity['source_sha256']}
            if target.exists() and json.loads(preflight.private_read(target)).get('identity')=={**bind_identity,'source_sha256':PEER_SIZE_PRIOR_SOURCE} and identity['source_sha256']==PEER_SIZE_FIXED_SOURCE:
                old_bind=json.loads(preflight.private_read(target))
                need(repair_peer_tool is not None,'RELEASE_PEER_REPAIR_EXPLICIT_TOOL_REQUIRED')
                stable()
                supersede_peer_size_bind(state,engine,m,target,old_bind,bind_identity,pins,repair_peer_tool)
                stable()
                save(target,bind_identity,'bind-intent')
            bound=stored(target,bind_identity,('bind-intent','bound'))
            stable();engine.verify_pages_cutover_local('update-bind',policy)
            if bound and bound['phase']=='bound':
                preparation.valid_result(bound['result'],cfg,True)
                need(bound['result']['pins']==pins,'RELEASE_FULL_BOUND_PIN_DRIFT')
                act.routine_peer_local(engine,m,cfg,pins,bound['result']['tool_sha256'],'status')
                return bound
            save(target,bind_identity,'bind-intent')
            got=preparation.valid_result(dispatch(*args,prepare_pins=pins,hosted_binding=binding,**opts),cfg,True)
            stable();need(got['pins']==pins,'RELEASE_FULL_BIND_PIN_DRIFT')
            return save(target,bind_identity,'bound',result=got)
        finally:
            if previous is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=previous


def binding_scope(m,value):
    import application_update_activation as act
    cfg=value['identity']['release'];binding=value['identity']['binding'];pins=value['result']['pins'];tool=value['result']['tool_sha256']
    need(value['schema']==1 and value['identity']['manifest_sha256']==act.sha(act.canonical(m)) and value['phase'] in ('bound','activation-intent','deployed'),'RELEASE_BOUND_SCOPE')
    need(value['activation_authorized'] is (value['phase']!='bound'),'RELEASE_BOUND_AUTHORIZATION')
    act.routine_hosted_binding_value(cfg,pins,binding)
    preparation.valid_result(value['result'],cfg,True)
    act.routine_scope(m,cfg,pins,tool)
    return cfg,pins,tool


def activation_source_current(c,value,source_guard=None):
    if source_guard is not None:source_guard()
    else:need(build.remote_head(c,'main')==value['identity']['release']['release'],'RELEASE_ACTIVATION_SOURCE_REVISION')
    need(source_pin()==value['identity']['source_sha256'],'RELEASE_ACTIVATION_SOURCE_PIN')


def activate(c,state,engine,m,value,*,confirm_live_credit_funding=False,source_guard=None):
    import application_update_activation as act
    cfg,pins,tool=binding_scope(m,value);revision=cfg['release'];target=state/(revision+'.hosted-bind.json')
    act.routine_approval(act.routine_scope(m,cfg,pins,tool),cfg)
    engine.require_live_credit_confirmation('update-activate',cfg.get('runtime_policy'),confirm_live_credit_funding)
    import activation as a
    need(not a.v154_database_activation_scope(cfg) or callable(source_guard),'RELEASE_MULTI_RUN_SOURCE_GUARD_REQUIRED')
    need(value['phase']=='bound' and json.loads(preflight.private_read(target))==value,'RELEASE_ACTIVATION_SCOPE')
    activation_source_current(c,value,source_guard)
    engine.verify_pages_cutover_local('update-activate',cfg['runtime_policy'])
    activation_source_current(c,value,source_guard)
    need(json.loads(preflight.private_read(target))==value,'RELEASE_ACTIVATION_DRIFT')
    # Persist before either host can authorize. A disconnected submit must
    # never be retried blindly; --wait or --status are read-only reattachment.
    intent={**value,'phase':'activation-intent','activation_authorized':True}
    build.atomic_receipt(target,intent)
    act.routine_peer_local(engine,m,cfg,pins,tool,'activate')
    wait(state,engine,m,intent)


def read_transaction_status(engine,m,scope,tool,role,*,require_unapproved=False):
    import application_update_activation as act
    path=act.BASE/'runs'/scope['run_id']/('routine-code-'+tool)/'application_update_activation.py'
    cmd='sudo /usr/bin/python3 -I -B '+shlex.quote(str(path))+' transaction-status'
    if require_unapproved:
        approval=shlex.quote(str(path.parent.parent/'routine-approval.json'))
        cmd='sudo /usr/bin/test ! -e '+approval+' && sudo /usr/bin/test ! -L '+approval+' && '+cmd
    raw=engine.status_ssh(m,role,cmd,capture=True)
    need(isinstance(raw,bytes) and len(raw)<=1048576,'RELEASE_RESUME_STATUS_SIZE')
    rows=[json.loads(line) for line in raw.decode().splitlines() if line.strip().startswith('{')]
    need(len(rows)==1,'RELEASE_RESUME_STATUS_FRAME')
    row=rows[0]
    need(row['schema']==1 and row['scope']==scope and row['role']==role and type(row['systemd_active']) is bool and isinstance(row['events'],list),'RELEASE_RESUME_STATUS_SCOPE')
    return row


def resume_before_maintenance(c,state,engine,m,value,*,read_status=read_transaction_status,confirm_live_credit_funding=False,source_guard=None):
    """A fresh operator-authorized submit only after proven zero maintenance.
    The installed coordinator independently rechecks both hosts at submission,
    retains the aborted journal and refuses any ambiguous mutation outcome.
    """
    import application_update_activation as act
    cfg,pins,tool=binding_scope(m,value);revision=cfg['release']
    target=state/(revision+'.hosted-bind.json')
    engine.require_live_credit_confirmation('update-activate',cfg.get('runtime_policy'),confirm_live_credit_funding)
    import activation as a
    need(not a.v154_database_activation_scope(cfg) or callable(source_guard),'RELEASE_MULTI_RUN_SOURCE_GUARD_REQUIRED')
    need(value['phase']=='activation-intent' and json.loads(preflight.private_read(target))==value,'RELEASE_RESUME_SCOPE')
    activation_source_current(c,value,source_guard)
    scope=act.routine_scope(m,cfg,pins,tool)
    infra=read_status(engine,m,scope,tool,'infra')
    web=read_status(engine,m,scope,tool,'web')
    need(infra['status']=='new' and infra['systemd_active'] is False and not infra['events'],'RELEASE_RESUME_INFRA_NOT_NEW')
    # Approval can fail before submit, leaving both journal states new.
    # Do not infer safety from an SSH failure: require the same scoped,
    # inactive, empty transaction status as the existing aborted path.
    unsubmitted=web['status']=='new' and not any(k in web for k in ('phase','prior','error')) and set(web.get('renewal_diagnostics',{}))<={'preflight'}
    aborted=web['status']=='aborted-before-maintenance' and web.get('phase')=='deploy' and web.get('prior')=='new' and web.get('error') in ('ROUTINE_INFRA_BUSY','ROUTINE_WEB_BUSY')
    need((unsubmitted or aborted) and web['systemd_active'] is False and not web['events'],'RELEASE_RESUME_WEB_NOT_SAFE')
    print('RELEASE_RESUME_BEFORE_MAINTENANCE=VERIFIED',flush=True)
    # Recheck current live peer and canary; no staging, approval reset or
    # journal edits on the laptop. The installed submit checks readiness again.
    engine.verify_pages_cutover_local('update-activate',cfg['runtime_policy'])
    act.routine_peer_local(engine,m,cfg,pins,tool,'status')
    activation_source_current(c,value,source_guard)
    need(json.loads(preflight.private_read(target))==value,'RELEASE_RESUME_DRIFT')
    # Existing transaction approves both roles idempotently and archives its
    # exact prior aborted journal only upon a proven safe retry.
    act.routine_peer_local(engine,m,cfg,pins,tool,'activate')
    wait(state,engine,m,value)


def wait(state,engine,m,value,*,expected='deploy'):
    cfg,pins,tool=binding_scope(m,value)
    need(value['phase'] in ('activation-intent','deployed'),'RELEASE_ACTIVATION_NOT_REQUESTED')
    import activation as a
    need(expected=='deploy' or expected=='database-resume' and a.v154_database_activation_scope(cfg),'RELEASE_MONITOR_PHASE_SCOPE')
    need(engine.routine_wait_local(m,cfg,pins,tool,expected=expected)=='deployed','RELEASE_MONITOR_UNCONFIRMED')
    build.atomic_receipt(state/(cfg['release']+'.hosted-bind.json'),{**value,'phase':'deployed'})
    if cfg.get('runtime_policy',{}).get('retain_published_runtimes'):
        print('PLATFORM_RELEASE_ACTIVATED=PASS\nPUBLISHED_RUNTIME_AND_GATEWAY_RETAINED=YES\nHOSTED_RUNTIME_UPGRADE_DEFERRED=YES\nCUSTOMER_ACCEPTANCE_TESTS_REQUIRED=YES\nIMAGE_PRUNE_REQUESTED=NO')
    else:print('COMBINED_RELEASE_ACTIVATED=PASS\nCUSTOMER_ACCEPTANCE_TESTS_REQUIRED=YES\nIMAGE_PRUNE_REQUESTED=NO')


def project_status(engine,m,value,project):
    import re
    cfg,pins,tool=binding_scope(m,value)
    need(value['phase']=='deployed' and isinstance(project,str) and re.fullmatch('[A-Za-z0-9_-]{1,48}',project),'RELEASE_PROJECT_STATUS_SCOPE')
    engine.generation_status_local(m,cfg,pins,tool,project)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--activate',action='store_true');mode.add_argument('--status',action='store_true');mode.add_argument('--wait',action='store_true');mode.add_argument('--resume-before-maintenance',action='store_true');mode.add_argument('--project-status',metavar='BUILD_PROJECT_ID',help='read-only incident evidence for one project on the accepted release')
    p.add_argument('--redirect-full',action='store_true',help='complete the reviewed five-image post-schema redirect release')
    p.add_argument('--repair-peer-bind',metavar='OLD_TOOL_SHA256',help='supersede the exact unapproved peer response-size binding')
    p.add_argument('--accept-no-auto-rollback',action='store_true')
    p.add_argument('--confirm-live-credit-funding',action='store_true')
    n=p.parse_args();need((n.activate or n.resume_before_maintenance)==n.accept_no_auto_rollback,'RELEASE_EXPLICIT_MAINTENANCE_AUTHORIZATION')
    need(not n.confirm_live_credit_funding or n.activate or n.resume_before_maintenance,'RELEASE_CREDIT_FUNDING_CONFIRMATION_SCOPE')
    need(n.repair_peer_bind is None or n.redirect_full and not any((n.activate,n.status,n.wait,n.resume_before_maintenance,n.project_status)) and build.HEX.fullmatch(n.repair_peer_bind),'RELEASE_PEER_REPAIR_ARGUMENTS')
    import deploy as engine
    import application_update_activation as act
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4]==root,'RELEASE_BIND_WRONG_REPOSITORY')
    c=build.Commands(root);git_dir=Path(c.git('rev-parse','--git-common-dir'))
    if not git_dir.is_absolute():git_dir=root/git_dir
    state=git_dir.resolve()/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink() and state.stat().st_uid==os.getuid() and not state.stat().st_mode&0o077,'RELEASE_BIND_RECEIPT_DIRECTORY')
    m=engine.manifest(HERE/'release-v1.json')
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        need(c.git('branch','--show-current')=='main','RELEASE_BIND_BRANCH')
        revision=c.git('rev-parse','HEAD');need(build.SHA.fullmatch(revision),'RELEASE_BIND_REVISION')
        target=state/(revision+'.hosted-bind.json')
        if n.status or n.wait or n.resume_before_maintenance or n.project_status is not None:
            value=json.loads(preflight.private_read(target));cfg,pins,tool=binding_scope(m,value)
            need(cfg['release']==revision,'RELEASE_BIND_REVISION')
            if n.project_status is not None:project_status(engine,m,value,n.project_status)
            elif n.status:act.routine_peer_local(engine,m,cfg,pins,tool,'transaction-status')
            elif n.resume_before_maintenance:resume_before_maintenance(c,state,engine,m,value,confirm_live_credit_funding=n.confirm_live_credit_funding)
            else:wait(state,engine,m,value)
            return
        if target.exists():
            value=json.loads(preflight.private_read(target))
            need(value['phase'] in ('bind-intent','bound'),'RELEASE_ACTIVATION_ALREADY_REQUESTED_USE_STATUS_OR_WAIT')
        observed=preflight.review_release(c,state)
        value=bind_full_redirect(c,state,engine,m,observed,repair_peer_tool=n.repair_peer_bind) if n.redirect_full else bind(c,state,engine,m,observed)
        print('COORDINATOR_BOUND=YES\nRELEASE_HOSTED_BIND_RECEIPT='+str(target))
        if n.activate:activate(c,state,engine,m,value,confirm_live_credit_funding=n.confirm_live_credit_funding)
        else:print('PRODUCTION_ACTIVATION_REQUESTED=NO')


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,KeyError,ValueError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_HOSTED_BIND_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
