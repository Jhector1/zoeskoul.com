#!/usr/bin/env python3
"""Receipt-driven main release; only explicit approval can activate."""
import argparse
import contextlib
import copy
import fcntl
import json
import os
import shlex
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time

import release_build as build
import release_preflight as preflight
import release_prepare as preparation
import release_stage_hosted as staging
import release_bind_hosted as binding
import release_prepare_recovery as recovery

HERE=Path(__file__).resolve().parent
need=build.need

# CI receipt keys are the authority. Never infer an omitted image from a tag.
SERVICES=build.RELEASE_SERVICES
ALL=set(SERVICES)
ROUTINE_BLOCKERS={'CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED','HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED'}


def read(path):
    return json.loads(preflight.private_read(path))


def route(observed):
    need(observed['phase']=='observed' and observed['activation_authorized'] is False,'AUTO_RELEASE_OBSERVATION')
    images=set(observed['images']);delta=observed['source_migration_delta']
    if any(delta.values()):
        preparation.validate_migration_rehearsal_observation(observed)
        return 'redirect-migration'
    if images=={'app_image','hosted_runtime_image'}:
        preparation.validate_observation(observed)
        return 'app-hosted'
    need(images==ALL and set(observed['activation_blockers'])==ROUTINE_BLOCKERS,'AUTO_RELEASE_UNSUPPORTED_IMAGE_SCOPE')
    # Reuse normal retained hosted review; do not widen the supported
    # customer architecture, resource or migration scope.
    preparation.validate_observation({**observed,'images':{k:observed['images'][k] for k in ('app_image','hosted_runtime_image')}})
    return 'coordinated'


def manifest_plan(observed,credit_funding_revision=None):
    mode=route(observed)
    if credit_funding_revision is not None:
        import catalog
        need(mode=="coordinated" and catalog.TOPUP_REVISION.fullmatch(credit_funding_revision),"AUTO_CREDIT_FUNDING_SCOPE")
    return {**({"credit_funding_revision":credit_funding_revision} if credit_funding_revision is not None else {}),'schema':1,'revision':observed['revision'],'build_receipt_sha256':observed['build_receipt_sha256'],
            'route':mode,'baseline':observed['web_baseline'],'hosting_rollout':observed['hosting_rollout'],
            'images':observed['images'],'services':[{'image_key':key,'image':observed['images'][key],'services':list(SERVICES[key])}
                         for key in SERVICES if key in observed['images']],
            'migration_delta':observed['source_migration_delta'],
            'steps':(['rehearse-migration','stage-hosted-rehearsal','review-renewal-contract','authorize-schema','apply-schema','verify-schema','prepare-redirect-coordination'] if mode=='redirect-migration' else [])+
                    ['stage-candidates','prepare-hosts','stage-hosted-runtime','bind-coordinator','authorize-activation','activate-and-verify','guarded-image-retention'],
            'retained_services':['independent-hosted-renewal','enrolled-gateway-control'],
            'admin':{'provider':'cloudflare-pages','trigger':'main','verification':'external-to-host-coordinator'},
            'activation_authorized':False}


def coordinated_policy(prior,images,shared,credit_funding_revision=None):
    import activation as a
    need(shared.get('image')==images['web_image'],'AUTO_SHARED_WEB_IMAGE_DRIFT')
    if credit_funding_revision is not None:
        requested={"mode":"live","topup_revision_id":credit_funding_revision}
        need("credit_funding" not in shared or shared["credit_funding"]==requested,"AUTO_CREDIT_FUNDING_HEAD_DRIFT")
        shared={**shared,"credit_funding":requested}
    p=preparation.application_policy(prior)
    for k in ('preview_budget','cloudflare_pages_runner','ingress_maintenance_progress'):
        if k in prior:p[k]=copy.deepcopy(prior[k])
    p.pop('retained_ingress_signer_image')
    # Availability is a reader-compatibility rollout, not a new commercial
    # approval. The host binds the flag only after testing all current,
    # candidate and immediate rollback application/Web readers.
    p.update(coordinated_release=True,ingress_signer_image=images['signer_image'],shared_web={**shared,'capability_availability':True})
    return a.runtime_policy(p)


def bind_coordinated(c,state,engine,m,observed,**kwargs):
    # Bound the number of refreshes; unknown transport/activation failures
    # are never converted into recoverable publication drift.
    for attempt in range(3):
        try:return _bind_coordinated_once(c,state,engine,m,observed,**kwargs)
        except recovery.PublicationDrift as exc:
            if attempt==2:raise RuntimeError('AUTO_PREPARATION_RECOVERY_LIMIT') from exc
            recovery.begin(state,m,observed['revision'],exc.tool)


def _bind_coordinated_once(c,state,engine,m,observed,*,discover=preparation.discover_policy,shared=binding.discover_shared_web,dispatch=None,credit_funding_revision=None):
    """Five-image no-schema routine. Keep current renewal and control keys.
    Only receipt-pinned candidate images may change, under existing fencing.
    """
    import activation as a
    import application_update as app
    import application_update_activation as act
    import hosting_upgrade as hosting
    import renewal_coordinator as renewal
    need(route(observed)=='coordinated','AUTO_COORDINATED_ROUTE')
    def real_dispatch(engine,*args,**kwargs):
        if kwargs.get('prepare_pins') is not None:return recovery.classified_bind(app.stage_local,engine,*args,**kwargs)
        return app.stage_local(engine,*args,**kwargs)
    dispatch=dispatch or real_dispatch
    revision=observed['revision'];images=observed['images']
    prior,bundle=discover(engine,m,observed['web_baseline'])
    policy=coordinated_policy(prior['policy'],images,shared(engine,m,images['web_image']),credit_funding_revision)
    need(build.sha(bundle)==policy['hosted_renewal']['bundle_sha256'] and build.sha(renewal.source_profile())==policy['hosted_renewal']['compose_sha256'],'AUTO_COORDINATED_RENEWAL_DRIFT')
    cfg=app.stage_arguments(revision,images['app_image'],images['runner_image'],policy=policy)
    idem={'release':cfg,'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':binding.source_pin(),
          'plan_sha256':act.sha(act.canonical(manifest_plan(observed,credit_funding_revision))),'prior_scope':prior['scope']}
    prepared_path=state/(revision+'.coordinated-preparation.json')
    stage_path=state/(revision+'.coordinated-hosted-stage.json')
    target=state/(revision+'.hosted-bind.json')
    def stable():
        need(build.remote_head(c,'main')==revision and binding.source_pin()==idem['source_sha256'],'AUTO_COORDINATED_SOURCE_DRIFT')
        need(build.sha(preflight.private_read(state/(revision+'.json')))==observed['build_receipt_sha256'],'AUTO_COORDINATED_BUILD_DRIFT')
    def stored(path,identity,phases):
        if not path.exists():return None
        v=read(path)
        need(v['schema']==1 and v['identity']==identity and v['phase'] in phases and v['activation_authorized'] is False,'AUTO_COORDINATED_RECEIPT_DRIFT')
        return v
    def save(path,identity,phase,**extra):
        value={'schema':1,'identity':identity,'phase':phase,'activation_authorized':False,**extra}
        build.atomic_receipt(path,value);return value
    stable()
    recovery.finish(state,engine,m,revision,idem)
    with tempfile.TemporaryDirectory(prefix='zb-coordinated-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        previous=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            args=(engine,m,revision,cfg['app'],cfg['runner']);opts={'policy':policy}
            p=stored(prepared_path,idem,('staged','prepared'))
            if p is None:
                cleanup_before_stage(engine,m,cfg,images)
                engine.verify_pages_cutover_local('update-stage',policy)
                staged=preparation.valid_result(dispatch(*args,**opts),cfg,False)
                stable();p=save(prepared_path,idem,'staged',stage=staged)
            stage=preparation.valid_result(p['stage'],cfg,False)
            if p['phase']!='prepared':
                engine.verify_pages_cutover_local('update-prepare',policy)
                got=preparation.valid_result(dispatch(*args,stage_pins=stage['pins'],**opts),cfg,True)
                stable();p=save(prepared_path,idem,'prepared',stage=stage,prepared=got)
            pins=preparation.valid_result(p['prepared'],cfg,True)['pins']
            request={'image':images['hosted_runtime_image'],'review':observed['hosting_rollout'],'prepared':pins,
                     'preparation_sha256':build.sha(preflight.private_read(prepared_path)),'build_receipt_sha256':observed['build_receipt_sha256']}
            hosting.validate_static_stage_request(cfg,request)
            stage_id={'release':cfg,'request':request}
            old=stored(stage_path,stage_id,('staged',))
            if old is None:
                cleanup_before_stage(engine,m,cfg,images)
                result=dispatch(*args,static_runtime=request,**opts)
                act.routine_hosted_binding_value(cfg,pins,{'schema':1,'request':request,'result':result})
                stable();save(stage_path,stage_id,'staged',result=result)
            else:result=old['result']
            attached={'schema':1,'request':request,'result':result}
            act.routine_hosted_binding_value(cfg,pins,attached)
            identity={'release':cfg,'binding':attached,'manifest_sha256':idem['manifest_sha256'],'source_sha256':idem['source_sha256']}
            old=stored(target,identity,('bind-intent','bound'))
            stable();engine.verify_pages_cutover_local('update-bind',policy)
            if old and old['phase']=='bound':
                need(preparation.valid_result(old['result'],cfg,True)['pins']==pins,'AUTO_COORDINATED_BOUND_PINS')
                act.routine_peer_local(engine,m,cfg,pins,old['result']['tool_sha256'],'status')
                return old
            if old is None:save(target,identity,'bind-intent')
            got=preparation.valid_result(dispatch(*args,prepare_pins=pins,hosted_binding=attached,**opts),cfg,True)
            stable();need(got['pins']==pins,'AUTO_COORDINATED_BIND_PINS')
            return save(target,identity,'bound',result=got)
        finally:
            if previous is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=previous


def prepare_release(c,state,engine,m,observed,authorized=False,credit_funding_revision=None):
    mode=route(observed);revision=observed['revision']
    need(credit_funding_revision is None or mode=='coordinated','AUTO_CREDIT_FUNDING_SCOPE')
    if mode=='coordinated':return bind_coordinated(c,state,engine,m,observed,credit_funding_revision=credit_funding_revision)
    cleanup_before_stage(engine,m,{},observed['images'])
    if mode=='app-hosted':
        preparation.prepare(c,state,engine,m,observed)
        cleanup_before_stage(engine,m,{},observed['images'])
        staging.stage(c,state,engine,m,observed)
        return binding.bind(c,state,engine,m,observed)
    schema=state/(revision+'.schema-preparation.json')
    if not schema.exists():
        preparation.prepare(c,state,engine,m,observed,migration_rehearsal_only=True)
        cleanup_before_stage(engine,m,{},observed['images'])
        staging.stage(c,state,engine,m,observed,migration_rehearsal_only=True)
        preparation.review_redirect_contract(c,state,engine,m,observed)
        if not authorized:return None
        preparation.apply_schema_only(c,state,engine,m,observed)
    elif not authorized:return None
    if read(schema)['phase']!='schema-prepared':
        # Never re-submit an ambiguous schema-only activation.
        preparation.schema_status(state,engine,m,read(schema),wait=True)
    need(read(schema)['phase']=='schema-prepared','AUTO_SCHEMA_UNCONFIRMED')
    preparation.prepare_after_schema(c,state,engine,m,observed,redirect_coordination=True)
    return binding.bind_full_redirect(c,state,engine,m,observed)


def cleanup_before_stage(engine,m,cfg,images):
    # Same deployment lock and exact accepted image pairs as post-activation
    # retention. Protect the arriving candidates; never force rm.
    print('AUTOMATED_PRE_STAGE_RETENTION=BEGIN',flush=True)
    engine.retention_local(m,'apply',{'release':cfg,'candidate_images':images},strict=False)
    print('AUTOMATED_PRE_STAGE_RETENTION=CHECKED',flush=True)


def retention_verified(engine,m,cfg):
    # A successful SSH command is not a successful retention outcome: the
    # remote planner may deliberately defer a protected family.
    accepted=[];complete=True
    for role in ('web','infra'):
        payload={'release':cfg,'web_accepted':accepted}
        args=(role,json.dumps(m,separators=(',',':')),'apply',json.dumps(payload,separators=(',',':')))
        command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(engine.retention_source().read_text())+' '+' '.join(shlex.quote(x) for x in args)
        raw=engine.ssh(m,role,command,capture=True)
        if role=='web':
            accepted=json.loads(preflight.marker(raw,'RETENTION_WEB_ACCEPTED_RUNS'))
            need(isinstance(accepted,list) and all(build.HEX.fullmatch(i) for i in accepted),'AUTO_RETENTION_WEB_PROOF')
        result=preflight.marker(raw,'IMAGE_RETENTION_COMPLETE')
        need(result in ('PASS','DEFERRED'),'AUTO_RETENTION_RESULT')
        complete=complete and result=='PASS'
    return complete


def retain_after_activation(state,engine,m,value):
    cfg,_,_=binding.binding_scope(m,value)
    need(value['phase']=='deployed','AUTO_RETENTION_DEPLOYMENT_REQUIRED')
    target=state/(cfg['release']+'.retention.json')
    identity={'schema':1,'phase':'retention-completed','release':cfg['release'],'binding_sha256':build.sha(preflight.private_read(state/(cfg['release']+'.hosted-bind.json')))}
    if target.exists():
        need(read(target)==identity,'AUTO_RETENTION_RECEIPT_DRIFT');return
    # Existing retention checks terminal journals, active containers and
    # rollback/in-flight pins. Never use generic Docker prune or remove
    # customer executor/runtime images from this controller.
    if not retention_verified(engine,m,cfg):
        print('AUTOMATED_IMAGE_RETENTION=DEFERRED PROTECTED_IMAGES_RETAINED=YES',flush=True)
        return
    build.atomic_receipt(target,identity)
    print('AUTOMATED_IMAGE_RETENTION=PASS',flush=True)


def report_status(state,revision):
    for suffix in ('.json','.candidate-manifest.json','.preflight.json','.automation-plan.json','.coordinated-preparation.json','.preparation.json','.migration-rehearsal.json','.schema-preparation.json','.redirect-coordination-preparation.json','.coordinated-hosted-stage.json','.hosted-stage.json','.full-redirect-hosted-stage.json','.hosted-bind.json','.preparation-recovery.json','.retention.json'):
        p=state/(revision+suffix)
        if p.exists():
            value=read(p)
            print('RELEASE_RECEIPT='+json.dumps({'file':p.name,'phase':value.get('phase','planned'),'activation_authorized':value.get('activation_authorized',False)},sort_keys=True))
    plan=state/(revision+'.automation-plan.json')
    if plan.exists():print('RELEASE_PLAN='+json.dumps(read(plan),sort_keys=True))


# Only a deliberately authenticated operator session may be refreshed. Keep
# the server's existing 30-minute policy; no passwords, grants or unattended
# approval. Stop renewing at build completion or after a hard time limit.
BUILD_AUTH_REFRESH_SECONDS=300
BUILD_AUTH_LIMIT_SECONDS=7200

def refresh_build_auth(engine,m,stop,deadline,*,clock=time.monotonic):
    while True:
        remaining=deadline-clock()
        if remaining<=0:
            print('BUILD_OPERATOR_AUTH=WINDOW_EXPIRED PREFLIGHT_AUTH_MAY_BE_REQUIRED=YES',flush=True);return
        if stop.wait(min(BUILD_AUTH_REFRESH_SECONDS,remaining)):return
        if clock()>=deadline:continue
        try:
            for role in ('web','infra'):
                if stop.is_set() or clock()>=deadline:return
                # BatchMode, hostname/identity validation, noninteractive
                # sudo timestamp refresh only; never perform a release write.
                engine.ssh(m,role,engine.operator_auth_command(m,role,'-n -v'),tty=False)
        except (RuntimeError,OSError,subprocess.SubprocessError):
            print('BUILD_OPERATOR_AUTH=REFRESH_STOPPED PREFLIGHT_AUTH_MAY_BE_REQUIRED=YES',flush=True);return

@contextlib.contextmanager
def keep_build_auth(engine,m,enabled):
    if not enabled:
        yield;return
    need(engine.operator_sudo_mode()=='auto','BUILD_OPERATOR_AUTH_REQUIRES_AUTO')
    # Authentication occurs on this terminal, before the long CI wait.
    engine.operator_auth(m,'begin')
    stop=threading.Event()
    worker=threading.Thread(target=refresh_build_auth,args=(engine,m,stop,time.monotonic()+BUILD_AUTH_LIMIT_SECONDS),name='zoebuild-build-auth')
    worker.start()
    print('BUILD_OPERATOR_AUTH=READY MAX_RENEWAL_SECONDS='+str(BUILD_AUTH_LIMIT_SECONDS),flush=True)
    try:yield
    finally:
        stop.set();worker.join()
        print('BUILD_OPERATOR_AUTH=RENEWAL_STOPPED',flush=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--status',action='store_true')
    mode.add_argument('--activate',action='store_true')
    mode.add_argument('--resume',action='store_true',help='reattach to existing activation or resume preparation without authorizing writes')
    mode.add_argument('--new',action='store_true',help='build reviewed main source even when current HEAD already has an immutable receipt')
    p.add_argument('--accept-no-auto-rollback',action='store_true')
    p.add_argument('--keep-auth-during-build',action='store_true',help='authenticate once before CI and refresh existing sudo timestamps for at most two hours')
    p.add_argument('--credit-funding-revision',help='select an exact reviewed Admin top-up revision for a coordinated release')
    p.add_argument('--confirm-live-credit-funding',action='store_true',help='explicitly authorize live funding during activation')
    n=p.parse_args();need(n.activate==n.accept_no_auto_rollback,'AUTO_RELEASE_EXPLICIT_AUTHORIZATION')
    import catalog
    need(n.credit_funding_revision is None or (n.new or n.resume or n.activate) and catalog.TOPUP_REVISION.fullmatch(n.credit_funding_revision),'AUTO_CREDIT_FUNDING_ARGUMENTS')
    need(not n.confirm_live_credit_funding or n.activate,'AUTO_CREDIT_FUNDING_CONFIRMATION_SCOPE')
    need(not (n.activate and n.credit_funding_revision is not None) or n.confirm_live_credit_funding,'AUTO_CREDIT_FUNDING_CONFIRMATION_REQUIRED')
    need(not n.keep_auth_during_build or n.new or n.resume,'BUILD_OPERATOR_AUTH_REQUIRES_NEW_OR_RESUME')
    import deploy as engine
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4]==root,'AUTO_RELEASE_WRONG_REPOSITORY')
    c=build.Commands(root);need(c.git('branch','--show-current')=='main','AUTO_RELEASE_MAIN_ONLY')
    gd=Path(c.git('rev-parse','--git-common-dir'));gd=gd if gd.is_absolute() else root/gd
    state=gd.resolve()/'zoebuild-release-build';state.mkdir(mode=0o700,parents=True,exist_ok=True)
    need(not state.is_symlink() and state.stat().st_uid==os.getuid() and not state.stat().st_mode&0o077,'AUTO_RELEASE_STATE_DIRECTORY')
    m=engine.manifest(HERE/'release-v1.json')
    with (state/'automation.lock').open('a') as outer:
        fcntl.flock(outer,fcntl.LOCK_EX|fcntl.LOCK_NB)
        revision=c.git('rev-parse','HEAD');need(build.SHA.fullmatch(revision),'AUTO_RELEASE_REVISION')
        if n.status:return report_status(state,revision)
        target=state/(revision+'.hosted-bind.json');plan_path=state/(revision+'.automation-plan.json')
        changes=c.paths('diff','--name-only','--no-renames','-z','HEAD','--')|c.paths('ls-files','--others','--exclude-standard','-z')
        phase=read(target)['phase'] if target.exists() else None
        build.check_origin(c)
        remote=build.remote_head(c,'main')
        new_source=not n.activate and not n.resume and (n.new or remote!=revision or phase=='deployed' and bool(changes) or any(not preflight.deployment_tooling_path(k) for k in changes))
        need(not (phase=='activation-intent' and new_source),'AUTO_RELEASE_ACTIVATION_IN_PROGRESS')
        if phase in ('activation-intent','deployed') and not new_source:
            need(n.credit_funding_revision is None and not n.confirm_live_credit_funding,'AUTO_CREDIT_FUNDING_NEW_RELEASE_REQUIRED')
            with (state/'lock').open('a') as inner:
                fcntl.flock(inner,fcntl.LOCK_EX|fcntl.LOCK_NB)
                v=read(target)
                if v['phase']=='activation-intent':
                    binding.wait(state,engine,m,v)
                    retain_after_activation(state,engine,m,read(target))
                elif n.resume or n.activate:
                    if not (state/(revision+'.retention.json')).exists():
                        binding.wait(state,engine,m,v)
                        retain_after_activation(state,engine,m,read(target))
                    report_status(state,revision)
                else:report_status(state,revision)
            return
        if n.activate:
            need(plan_path.exists(),'AUTO_RELEASE_PLAN_REVIEW_REQUIRED')
        elif new_source or not (state/(revision+'.json')).exists():
            need(not n.resume,'AUTO_RELEASE_NO_BUILD_TO_RESUME')
            with keep_build_auth(engine,m,n.keep_auth_during_build):
                c.run([sys.executable,'-B',str(HERE/'release_build.py'),'--auto','--candidate-only'])
            revision=c.git('rev-parse','HEAD');target=state/(revision+'.hosted-bind.json');plan_path=state/(revision+'.automation-plan.json')
        else:
            candidate=read(state/(revision+'.json'))
            if candidate['phase']!='built':
                need(candidate['phase'] in ('dispatching','watching'),'AUTO_RELEASE_BUILD_RECEIPT_PHASE')
                flags=['--'+key.replace('_','-') for key in ('with_signer','with_web','with_runner','with_hosted_runtime') if candidate.get(key)]
                rid=candidate.get('run_id')
                with keep_build_auth(engine,m,n.keep_auth_during_build):
                    c.run([sys.executable,'-B',str(HERE/'release_build.py'),'--revision',revision,*flags,*(['--run-id',rid] if rid else [])])
        with (state/'lock').open('a') as inner:
            fcntl.flock(inner,fcntl.LOCK_EX|fcntl.LOCK_NB)
            observed=preflight.review_release(c,state);plan=manifest_plan(observed,n.credit_funding_revision)
            need(observed['revision']==revision,'AUTO_RELEASE_HEAD_DRIFT')
            if plan_path.exists():need(read(plan_path)==plan,'AUTO_RELEASE_PLAN_DRIFT')
            else:
                need(not n.activate,'AUTO_RELEASE_PLAN_REVIEW_REQUIRED');build.atomic_receipt(plan_path,plan)
            print('RELEASE_PLAN='+json.dumps(plan,sort_keys=True),flush=True)
            value=prepare_release(c,state,engine,m,observed,n.activate,n.credit_funding_revision)
            if value is None:print('RELEASE_MIGRATION_REHEARSED=YES\nOWNER_AUTHORIZATION_REQUIRED=YES');return
            print('COORDINATOR_BOUND=YES\nRELEASE_HOSTED_BIND_RECEIPT='+str(target),flush=True)
            if n.activate:
                binding.activate(c,state,engine,m,value,confirm_live_credit_funding=n.confirm_live_credit_funding)
                retain_after_activation(state,engine,m,read(target))
            else:print('OWNER_AUTHORIZATION_REQUIRED=YES\nPRODUCTION_ACTIVATION_REQUESTED=NO')


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as exc:
        print('AUTOMATED_RELEASE_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
