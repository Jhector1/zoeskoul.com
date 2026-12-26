#!/usr/bin/env python3
"""Receipt-driven main release; only explicit approval can activate."""
import argparse
import contextlib
import copy
import fcntl
import json
import os
import re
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
HISTORICAL_MULTI_RUN_BLOCKERS={'MULTI_RUN_ACTIVATION_INTEGRATION_REQUIRED','RENDERER_ACTIVATION_INTEGRATION_REQUIRED','ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED'}


def read(path):
    return json.loads(preflight.private_read(path))


def database_rollout_review(observed,*,multi_run=False):
    """Require observed independent coverage before any DB-bearing preparation.

    The database-backed customer runtime retention is orthogonal to a platform
    migration: a release may carry both. This returns the retention proof
    regardless of the migration delta; routing to the migration flow is a
    separate decision in `route()`.
    """
    import activation as a
    review=observed['hosting_rollout']
    if 'DATABASE_LEASE_MAINTENANCE_REQUIRED' not in review['blockers']:return None
    base=ROUTINE_BLOCKERS|{'DATABASE_LEASE_MAINTENANCE_REQUIRED'}
    allowed_blockers=[base,base|{'PLATFORM_MIGRATION_REVIEW_REQUIRED'}]
    if multi_run:
        import release_candidate_review as review_module
        allowed_blockers += [x|HISTORICAL_MULTI_RUN_BLOCKERS for x in allowed_blockers]
        allowed_images=set(review_module.COMPONENTS)
    else:allowed_images=ALL
    need(review['blockers']==['DATABASE_LEASE_MAINTENANCE_REQUIRED'] and
         set(observed['activation_blockers']) in allowed_blockers and
         set(observed['images'])==allowed_images and
         review['activationAuthorized'] is False and review['emptyExecutorScope'] is False and
         review['currentImage']!=observed['images']['hosted_runtime_image'] and
         observed['web_baseline']['revision']!=observed['revision'],'AUTO_DATABASE_ROLLOUT_SCOPE')
    proof=a.database_rollout_policy(observed.get('hosting_resources',{}).get('databaseRenewalCompatibility'))
    need(proof['routes']==len(review['projects']) and proof['databaseCoverage']['projects']==sorted(p['projectId'] for p in review['projects'] if p['databaseRequired']),'AUTO_DATABASE_ROLLOUT_COVERAGE')
    return proof


def route(observed):
    need(observed['phase']=='observed' and observed['activation_authorized'] is False,'AUTO_RELEASE_OBSERVATION')
    need('accounts_image' not in observed['images'] and build.ACCOUNTS_CUTOVER_BLOCKER not in observed['activation_blockers'],build.ACCOUNTS_CUTOVER_BLOCKER)
    images=set(observed['images']);delta=observed['source_migration_delta']
    if any(delta.values()):
        preparation.validate_migration_rehearsal_observation(observed)
        return 'redirect-migration'
    if database_rollout_review(observed) is not None:return 'coordinated'
    if images=={'app_image','hosted_runtime_image'}:
        preparation.validate_observation(observed)
        return 'app-hosted'
    need(images==ALL and set(observed['activation_blockers'])==ROUTINE_BLOCKERS,'AUTO_RELEASE_UNSUPPORTED_IMAGE_SCOPE')
    # Reuse normal retained hosted review; do not widen the supported
    # customer architecture, resource or migration scope.
    preparation.validate_observation({**observed,'images':{k:observed['images'][k] for k in ('app_image','hosted_runtime_image')}})
    return 'coordinated'


def manifest_plan(observed,credit_funding_revision=None,*,retain_published_runtimes=False):
    mode=route(observed)
    schema_steps=[]
    if mode=='redirect-migration':
        from application_update import requires_redirect_transition
        redirect=requires_redirect_transition(observed['reviewed_source_migration_plan'])
        schema_steps=['rehearse-migration','stage-hosted-rehearsal']
        if redirect: schema_steps.append('review-renewal-contract')
        schema_steps.extend(['authorize-schema','apply-schema','verify-schema'])
        if redirect: schema_steps.append('prepare-redirect-coordination')
    if credit_funding_revision is not None:
        import catalog
        need(mode=="coordinated" and catalog.TOPUP_REVISION.fullmatch(credit_funding_revision),"AUTO_CREDIT_FUNDING_SCOPE")
    db=database_rollout_review(observed)
    need(db is None or credit_funding_revision is None,'AUTO_DATABASE_ROLLOUT_BILLING_SCOPE')
    need(not retain_published_runtimes or db is not None,'AUTO_RETAIN_PUBLISHED_RUNTIMES_SCOPE')
    return {**({'retain_published_runtimes':True} if retain_published_runtimes else {}),**({'database_rollout':db} if db else {}),**({"credit_funding_revision":credit_funding_revision} if credit_funding_revision is not None else {}),'schema':1,'revision':observed['revision'],'build_receipt_sha256':observed['build_receipt_sha256'],
            'route':mode,'baseline':observed['web_baseline'],'hosting_rollout':observed['hosting_rollout'],
            'images':observed['images'],'services':[{'image_key':key,'image':observed['images'][key],'services':list(SERVICES[key])}
                         for key in SERVICES if key in observed['images']],
            'migration_delta':observed['source_migration_delta'],
            'steps':schema_steps+
                    ['stage-candidates','prepare-hosts','stage-hosted-runtime','bind-coordinator']+
                    (['authorize-activation','activate-platform-and-verify','retain-original-hosted-runtime-and-gateway'] if retain_published_runtimes else ['database-activation-recovery-required'] if db else ['authorize-activation','activate-and-verify','guarded-image-retention']),
            'retained_services':['independent-hosted-renewal','enrolled-gateway-control'],
            'admin':{'provider':'cloudflare-pages','trigger':'main','verification':'external-to-host-coordinator'},
            'activation_authorized':False}


def coordinated_policy(prior,images,shared,credit_funding_revision=None,*,database_rollout=None,retain_published_runtimes=False,retain_shared_web=False,renderer=None,controller=None):
    import activation as a
    need(type(retain_shared_web) is bool,'AUTO_RETAIN_SHARED_WEB_SCOPE')
    if retain_shared_web:
        import release_candidate_review as review
        need(set(images)==set(review.COMPONENTS) and shared is None and credit_funding_revision is None and renderer is not None,'AUTO_RETAIN_SHARED_WEB_SCOPE')
        need(a.renderer_image_policy(renderer)['image']==images['renderer_image'],'AUTO_RENDERER_IMAGE_DRIFT')
    else:
        need(controller is None and renderer is None and isinstance(shared,dict) and shared.get('image')==images.get('web_image'),'AUTO_SHARED_WEB_IMAGE_DRIFT')
    if credit_funding_revision is not None:
        requested={"mode":"live","topup_revision_id":credit_funding_revision}
        need("credit_funding" not in shared or shared["credit_funding"]==requested,"AUTO_CREDIT_FUNDING_HEAD_DRIFT")
        shared={**shared,"credit_funding":requested}
    p=preparation.application_policy(prior)
    for k in ('preview_budget','cloudflare_pages_runner','ingress_maintenance_progress','renderer_image'):
        if k in prior:p[k]=copy.deepcopy(prior[k])
    p.pop('retained_ingress_signer_image')
    # Availability is a reader-compatibility rollout, not a new commercial
    # approval. The host binds the flag only after testing all current,
    # candidate and immediate rollback application/Web readers.
    p.update(coordinated_release=True,private_authority_hosting=True,ingress_signer_image=images['signer_image'])
    if retain_shared_web:
        p.update(retain_shared_web=True,renderer_image=copy.deepcopy(renderer))
    else:
        p['shared_web']={**shared,'capability_availability':True}
    if controller is not None:
        need(retain_shared_web and database_rollout is not None and not retain_published_runtimes,'AUTO_V154_CONTROLLER_SCOPE')
        p['v154_controller_transition']=a.v154_controller_policy(controller)
    elif not retain_published_runtimes and p['hosted_renewal'].get('retained_redirect_controller_pins')==a.RPC_TRANSPORT_PRIOR_PINS:
        p['rpc_transport_transition']=True
    if database_rollout is not None:
        # Both immutable reviews can be prepared together. The RPC successor
        # is not selected (nor are customer containers stopped) by preparation.
        # routine_approval still denies all DB-bearing activation.
        need(credit_funding_revision is None,'AUTO_DATABASE_ROLLOUT_BILLING_SCOPE')
        p['database_rollout']=a.database_rollout_policy(database_rollout)
    if retain_published_runtimes:
        need(database_rollout is not None,'AUTO_RETAIN_PUBLISHED_RUNTIMES_SCOPE');p['retain_published_runtimes']=True
    return a.runtime_policy(p)


def bind_coordinated(c,state,engine,m,observed,**kwargs):
    # Bound the number of refreshes; unknown transport/activation failures
    # are never converted into recoverable publication drift.
    for attempt in range(3):
        try:return _bind_coordinated_once(c,state,engine,m,observed,**kwargs)
        except recovery.PublicationDrift as exc:
            if attempt==2:raise RuntimeError('AUTO_PREPARATION_RECOVERY_LIMIT') from exc
            recovery.begin(state,m,observed['revision'],exc.tool)


def multi_run_ingress_archive_identity(c,observed,plan,prior,current):
    import application_update as app,application_update_activation as act
    need(set(prior)==set(current) and {k:v for k,v in prior.items() if k not in ('source_sha256','plan_sha256')}=={k:v for k,v in current.items() if k not in ('source_sha256','plan_sha256')},'AUTO_MULTI_RUN_INGRESS_STAGE_SCOPE')
    # The reviewed source contract has already checked all subsequent changes.
    # Bind the former stage to its actual tooling commit, rather than treating
    # arbitrary local plan/source drift as a replaceable receipt.
    lo=observed['tooling_revision'];hi=plan['tooling_revision']
    need(build.SHA.fullmatch(lo) and build.SHA.fullmatch(hi),'AUTO_MULTI_RUN_INGRESS_STAGE_REVISION')
    revisions=[hi,lo,*c.git('rev-list','--ancestry-path','--max-count=129',lo+'..'+hi).splitlines()]
    need(len(revisions)<=130 and all(build.SHA.fullmatch(r) for r in revisions),'AUTO_MULTI_RUN_INGRESS_STAGE_HISTORY')
    matches=[r for r in set(revisions) if act.sha(act.canonical(dict(plan,tooling_revision=r)))==prior['plan_sha256']]
    need(len(matches)==1,'AUTO_MULTI_RUN_INGRESS_STAGE_PLAN')
    revision=matches[0];directory=HERE.relative_to(c.root).as_posix()
    pins={name:build.sha(c.run(['git','show',revision+':'+directory+'/'+name],capture=True)) for name in app.PREPARE_MODULES}
    need(build.sha(json.dumps(pins,sort_keys=True).encode())==prior['source_sha256'],'AUTO_MULTI_RUN_INGRESS_STAGE_SOURCE')
    return dict(current,plan_sha256=prior['plan_sha256'])


def archive_ingress_stage(state,path,identity,cfg):
    # No prepared, bound or authorized transaction may be replaced. Preserve
    # the old stage-only record in a private archive instead of deleting it.
    old=read(path)
    need(set(old)=={'schema','identity','phase','activation_authorized','stage'} and old['schema']==1 and old['phase']=='staged' and old['activation_authorized'] is False,'AUTO_INGRESS_STAGE_NOT_REPLACEABLE')
    prior=old['identity']
    need(isinstance(prior,dict) and set(prior)==set(identity) and build.HEX.fullmatch(prior.get('source_sha256','')) and {k:v for k,v in prior.items() if k!='source_sha256'}=={k:v for k,v in identity.items() if k!='source_sha256'},'AUTO_INGRESS_STAGE_SCOPE_DRIFT')
    preparation.valid_result(old['stage'],cfg,False)
    folder=Path(tempfile.mkdtemp(prefix='ingress-stage-history-',dir=state))
    os.rename(path,folder/path.name)
    for q in (folder,state):
        fd=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
        try:os.fsync(fd)
        finally:os.close(fd)
    print('AUTO_INGRESS_OLD_STAGE_RETAINED='+str(folder/path.name),flush=True)


def recover_coordinated_tool_drift(state,prepared_path,stage_path,target,identity,observed,*,allowed=True):
    """Discard no proof and never supersede an attempted coordinator bind.

    Stage/preparation are non-activating, content-addressed remote receipts.
    Refresh their local pointers only when the tool fingerprint is the sole
    identity change. All old root-owned evidence remains in place.
    """
    if not prepared_path.exists():return
    old=read(prepared_path)
    prior=old.get('identity')
    if prior==identity:return
    need(isinstance(prior,dict),'AUTO_COORDINATED_RECEIPT_DRIFT')
    changed=sorted(k for k in prior.keys()|identity.keys() if prior.get(k)!=identity.get(k) or (k in prior)!=(k in identity))
    print('AUTO_COORDINATED_RECEIPT_CHANGED_FIELDS='+json.dumps(changed),flush=True)
    need(changed==['source_sha256'] and isinstance(prior['source_sha256'],str) and build.HEX.fullmatch(prior['source_sha256']),'AUTO_COORDINATED_RECEIPT_DRIFT')
    need(allowed,'AUTO_COORDINATED_TOOL_REFRESH_REQUIRES_PREPARATION_ONLY')
    cfg=identity['release'];revision=observed['revision']
    need(cfg['release']==revision and cfg['runtime_policy']['coordinated_release'] is True and not cfg.get('migration_plan') and not cfg.get('post_schema_plan'),'AUTO_COORDINATED_TOOL_REFRESH_SCOPE')
    need(not target.exists() and not recovery.pending_path(state,revision).exists(),'AUTO_COORDINATED_TOOL_REFRESH_ALREADY_BOUND')
    need(all(not (state/(revision+suffix)).exists() for suffix in ('.retention.json','.preparation.json','.migration-rehearsal.json','.schema-preparation.json','.redirect-coordination-preparation.json','.hosted-stage.json','.full-redirect-hosted-stage.json')),'AUTO_COORDINATED_TOOL_REFRESH_OTHER_SCOPE')
    phase=old.get('phase')
    keys={'schema','identity','phase','activation_authorized','stage'}|({'prepared'} if phase=='prepared' else set())
    need(set(old)==keys and old['schema']==1 and phase in ('staged','prepared') and old['activation_authorized'] is False,'AUTO_COORDINATED_TOOL_REFRESH_NOT_UNAPPROVED')
    preparation.valid_result(old['stage'],cfg,False)
    pins=preparation.valid_result(old['prepared'],cfg,True)['pins'] if phase=='prepared' else None
    paths=[prepared_path]
    if stage_path.exists():
        import application_update_activation as act
        h=read(stage_path)
        need(pins is not None and set(h)=={'schema','identity','phase','activation_authorized','result'} and h['schema']==1 and h['phase']=='staged' and h['activation_authorized'] is False,'AUTO_COORDINATED_TOOL_REFRESH_HOSTED_STAGE')
        request={'image':observed['images']['hosted_runtime_image'],'review':observed['hosting_rollout'],'prepared':pins,'preparation_sha256':build.sha(preflight.private_read(prepared_path)),'build_receipt_sha256':observed['build_receipt_sha256']}
        need(h['identity']=={'release':cfg,'request':request},'AUTO_COORDINATED_TOOL_REFRESH_HOSTED_SCOPE')
        act.routine_hosted_binding_value(cfg,pins,{'schema':1,'request':request,'result':h['result']})
        paths.insert(0,stage_path)
    # Move the dependent receipt first. If interrupted, the old preparation
    # still exists and can be recovered on the next invocation.
    folder=Path(tempfile.mkdtemp(prefix='tool-preparation-history-',dir=state))
    for path in paths:
        os.rename(path,folder/path.name)
        for q in (folder,state):
            fd=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(fd)
            finally:os.close(fd)
    print('AUTO_COORDINATED_TOOL_REFRESH=ARCHIVED '+str(folder),flush=True)
    print('AUTO_COORDINATED_TOOL_REFRESH=RESTAGE_AND_REPREPARE REBUILD_REQUIRED=NO ACTIVATION_AUTHORIZED=NO',flush=True)


def supersede_bound_for_retention(state,engine,m,revision,plan,*,allow_start,read_status=None):
    """Explicitly supersede only a pristine, unapproved full-runtime bind.

    Preserve all immutable build/stage evidence. Revoke the old restricted
    peer before archiving pointers. A persisted archive manifest permits
    idempotent recovery if the operator disconnects during the local moves.
    Never supersede a requested or executed activation.
    """
    import application_update_activation as act
    read_status=read_status or binding.read_transaction_status
    suffixes=('.automation-plan.json','.coordinated-preparation.json','.coordinated-hosted-stage.json','.hosted-bind.json')
    paths={suffix:state/(revision+suffix) for suffix in suffixes}
    old_plan_path=paths[suffixes[0]]
    archive=state/(revision+'.retain-published-runtimes-superseded')
    marker=archive/'intent.json'
    if old_plan_path.exists() and read(old_plan_path)==plan:return
    if not marker.exists():
        if not all(p.is_file() for p in paths.values()):
            # No prior bound exists to supersede. The first bind is created
            # with retain_published_runtimes during prepare_release, so there
            # is nothing to archive or re-bind here.
            return
        need(allow_start,'AUTO_RETAIN_PUBLISHED_RUNTIMES_REQUIRES_BOUND_RESUME')
        old_plan=read(old_plan_path)
        need(old_plan.get('activation_authorized') is False and old_plan.get('database_rollout')==plan.get('database_rollout') and
             not old_plan.get('retain_published_runtimes') and {k:v for k,v in plan.items() if k not in ('steps','retain_published_runtimes')}=={k:v for k,v in old_plan.items() if k!='steps'},'AUTO_RETAIN_PUBLISHED_RUNTIMES_PLAN_DRIFT')
        old=read(paths[suffixes[-1]]);cfg,pins,tool=binding.binding_scope(m,old)
        need(old['phase']=='bound' and old['activation_authorized'] is False and cfg['release']==revision and cfg.get('runtime_policy',{}).get('database_rollout')==plan['database_rollout'] and
             not cfg['runtime_policy'].get('retain_published_runtimes'),'AUTO_RETAIN_PUBLISHED_RUNTIMES_BOUND_SCOPE')
        need(not (state/(revision+'.retention.json')).exists() and not recovery.pending_path(state,revision).exists(),'AUTO_RETAIN_PUBLISHED_RUNTIMES_OTHER_SCOPE')
        scope=act.routine_scope(m,cfg,pins,tool)
        archive.mkdir(mode=0o700,exist_ok=True)
        need(not archive.is_symlink() and archive.stat().st_uid==os.getuid() and not archive.stat().st_mode&0o077,'AUTO_RETAIN_PUBLISHED_RUNTIMES_ARCHIVE')
        manifest={'schema':1,'revision':revision,'new_plan':plan,'scope':scope,'old':old,'hashes':{k:build.sha(preflight.private_read(p)) for k,p in paths.items()}}
        build.atomic_receipt(marker,manifest)
    else:
        need(not archive.is_symlink() and archive.stat().st_uid==os.getuid() and not archive.stat().st_mode&0o077,'AUTO_RETAIN_PUBLISHED_RUNTIMES_ARCHIVE')
        manifest=read(marker);old=manifest['old'];cfg,pins,tool=binding.binding_scope(m,old);scope=act.routine_scope(m,cfg,pins,tool)
        need(manifest['schema']==1 and manifest['revision']==revision and manifest['new_plan']==plan and manifest['scope']==scope and old['phase']=='bound' and not old['activation_authorized'] and set(manifest['hashes'])==set(paths),'AUTO_RETAIN_PUBLISHED_RUNTIMES_INTENT_DRIFT')
    for k,path in paths.items():
        dest=archive/path.name
        need(path.exists()!=dest.exists() and build.sha(preflight.private_read(path if path.exists() else dest))==manifest['hashes'][k],'AUTO_RETAIN_PUBLISHED_RUNTIMES_POINTER_DRIFT')
    for role in ('web','infra'):
        row=read_status(engine,m,scope,tool,role,require_unapproved=True)
        baseline={'schema':1,'scope':scope,'role':role,'status':'new','events':[],'systemd_active':False}
        diagnostics=row.get('renewal_diagnostics',{})
        need({k:v for k,v in row.items() if k!='renewal_diagnostics'}==baseline and isinstance(diagnostics,dict) and set(diagnostics)<= {'preflight'},'AUTO_RETAIN_PUBLISHED_RUNTIMES_OLD_RUN_NOT_NEW')
    act.routine_peer_local(engine,m,cfg,pins,tool,'revoke')
    for k in reversed(suffixes):
        path=paths[k];dest=archive/path.name
        if path.exists():
            need(not dest.exists() and build.sha(preflight.private_read(path))==manifest['hashes'][k],'AUTO_RETAIN_PUBLISHED_RUNTIMES_POINTER_DRIFT')
            os.rename(path,dest)
            for folder in (archive,state):
                fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY)
                try:os.fsync(fd)
                finally:os.close(fd)
    print('RELEASE_UNAPPROVED_FULL_RUNTIME_BIND_RETIRED=PASS PUBLISHED_RUNTIME_MIGRATION_DEFERRED=YES',flush=True)
    build.atomic_receipt(old_plan_path,plan)


def refresh_publication_plan(state,path,plan,*,resume):
    """Refresh only a static publication inventory before host binding.

    The immutable build, baseline, commercial choice and deployment scope
    must be identical. Never supersede a prepared or bound transaction here.
    """
    old=read(path)
    if old==plan:return
    changed=sorted(k for k in old.keys()|plan.keys() if old.get(k)!=plan.get(k) or (k in old)!=(k in plan))
    print('AUTO_RELEASE_PLAN_CHANGED_FIELDS='+json.dumps(changed),flush=True)
    if changed==['retain_published_runtimes','steps']:
        # Retaining published runtimes only adjusts the activation step
        # sequence and the retention flag; every immutable input (build,
        # baseline, database coverage, images, migration delta) is unchanged.
        need(old.get('activation_authorized') is False and plan.get('activation_authorized') is False and
             old.get('retain_published_runtimes') is not True and plan.get('retain_published_runtimes') is True and
             old.get('database_rollout')==plan.get('database_rollout'),'AUTO_RELEASE_PLAN_DRIFT')
        build.atomic_receipt(path,plan)
        return
    need(resume and old.get('route')==plan.get('route')=='coordinated' and old.get('activation_authorized') is False and plan.get('activation_authorized') is False and changed==['hosting_rollout'],'AUTO_RELEASE_PLAN_DRIFT')
    before,after=old['hosting_rollout'],plan['hosting_rollout']
    need(set(before)==set(after) and {k:v for k,v in before.items() if k!='projects'}=={k:v for k,v in after.items() if k!='projects'},'AUTO_RELEASE_HOSTING_AUTHORITY_DRIFT')
    def inventory(review):
        result={}
        for project in review['projects']:
            key=project['projectId'];rows=project['retainedReleases']
            need(key not in result and project['databaseRequired'] is False and rows and sum(r['active'] is True for r in rows)==1,'AUTO_RELEASE_PUBLICATION_SCOPE')
            releases={}
            for row in rows:
                obj=row['objectSha256'];active=row['active']
                need(build.HEX.fullmatch(obj) and obj not in releases and type(active) is bool and row['database'] is False and row['containerPresent'] is active and row['lifecycle']==('running' if active else 'reclaimed') and type(row['sourceVersion']) is int and row['sourceVersion']>0,'AUTO_RELEASE_PUBLICATION_SCOPE')
                releases[obj]=row['sourceVersion']
            result[key]=releases
        return result
    prev,now=inventory(before),inventory(after)
    need(bool(prev) and set(prev)==set(now) and all(all(now[k].get(obj)==version for obj,version in rows.items()) for k,rows in prev.items()),'AUTO_RELEASE_PUBLICATION_SCOPE_DRIFT')
    revision=plan['revision']
    # No previously prepared, hosted-staged, bound, or recovery-pending
    # receipt may be superseded. These require their own reconciliation.
    for suffix in ('.coordinated-hosted-stage.json','.hosted-bind.json','.preparation-recovery.json','.preparation.json','.migration-rehearsal.json','.schema-preparation.json','.redirect-coordination-preparation.json','.hosted-stage.json','.full-redirect-hosted-stage.json','.retention.json'):
        need(not (state/(revision+suffix)).exists(),'AUTO_RELEASE_PLAN_ALREADY_PREPARED')
    prep=state/(revision+'.coordinated-preparation.json')
    from application_update_activation import canonical
    old_pin=build.sha(canonical(old))
    if prep.exists():
        v=read(prep);identity=v['identity'];cfg=identity['release'];policy=cfg['runtime_policy']
        need(identity['plan_sha256']==old_pin and cfg['release']==revision and cfg['app']==plan['images']['app_image'] and cfg['runner']==plan['images']['runner_image'] and policy['coordinated_release'] is True and policy['ingress_signer_image']==plan['images']['signer_image'] and policy['shared_web']['image']==plan['images']['web_image'],'AUTO_RELEASE_PLAN_STAGE_SCOPE')
        need(v['phase']=='staged' and v['activation_authorized'] is False,'AUTO_RELEASE_PLAN_ALREADY_PREPARED')
        # Archive stage first. A crash here leaves the old plan and no active
        # stage; a subsequent resume can safely refresh it again.
        archive_ingress_stage(state,prep,identity,cfg)
    history=state/(revision+'.superseded-plan-'+old_pin+'.json')
    recovery.write_once(history,old)
    need(read(history)==old,'AUTO_RELEASE_PLAN_ARCHIVE_DRIFT')
    build.atomic_receipt(path,plan)
    print('AUTO_RELEASE_PLAN_REFRESHED=PUBLICATION_INVENTORY REBUILD_REQUIRED=NO ACTIVATION_AUTHORIZED=NO',flush=True)


def inspect_ingress_for_recovery(engine,m):
    raw=engine.ingress_status_local(m,capture=True)
    need(preflight.marker(raw,'INGRESS_STATUS_COLLECTED')=='PASS PRODUCTION_MUTATED=NO','AUTO_INGRESS_STATUS_UNCONFIRMED')
    a=engine.ingress_review_marker(raw,'INGRESS_ADMISSION_STATUS')
    ready=preflight.marker(raw,'INGRESS_PREPARE_GATE_READY')
    need(ready in ('YES','NO') and a['prepare_gate_ready']==(ready=='YES'),'AUTO_INGRESS_STATUS_DRIFT')
    if ready=='YES':
        need(a['enrolled'] is True and a['admission']['status']=='open' and a['admission']['uncertain'] is False,'AUTO_INGRESS_OPEN_UNCONFIRMED')
        return False
    need(a['enrolled'] is True and a['admission']['status']=='open' and a['admission']['uncertain'] is True,'AUTO_INGRESS_MANUAL_REVIEW_REQUIRED')
    return True


def recover_coordinated_ingress(engine,m,observed,cfg,stage,dispatch,stable):
    import getpass
    root=Path.home()/'.local/state/zoebuild-deploy/ingress-reviews'
    root.mkdir(parents=True,mode=0o700,exist_ok=True)
    d=Path(tempfile.mkdtemp(prefix='review-',dir=root))
    print('AUTO_INGRESS_STEP=REVIEW_LOCAL_WORK_AND_TRANSPORT',flush=True)
    request=engine.ingress_review_request(m,cfg,stage['pins']['web'],observed['web_baseline']['revision'],getpass.getuser(),d)
    # Historical external outcomes are unknown. Preserve the existing explicit
    # transport-only approval; no prompt is needed for ordinary read-only work.
    engine.ingress_review_confirm(request,d)
    stable()
    print('AUTO_INGRESS_STEP=DRAIN_AND_RETIRE_SIGNER_ONLY',flush=True)
    dispatch(engine,m,cfg['release'],cfg['app'],cfg['runner'],policy=cfg['runtime_policy'],retirement=request)
    stable()
    need(not inspect_ingress_for_recovery(engine,m),'AUTO_INGRESS_POST_RETIREMENT_NOT_READY')
    print('AUTO_INGRESS_STEP=OPEN_VERIFIED_RESTAGE',flush=True)


def _bind_coordinated_once(c,state,engine,m,observed,*,discover=preparation.discover_policy,shared=binding.discover_shared_web,dispatch=None,credit_funding_revision=None,recover_ingress=False,allow_tool_refresh=True,retain_published_runtimes=False,post_schema=None,multi_run=None):
    """Five-image no-schema routine. Keep current renewal and control keys.
    Only receipt-pinned candidate images may change, under existing fencing.

    `post_schema` is set for a pure-additive migration whose schema has already
    been applied; it routes through the same coordinated bind while pinning the
    applied migration plan so the update machinery treats it as post-schema.
    """
    import activation as a
    import application_update as app
    import application_update_activation as act
    import hosting_upgrade as hosting
    import renewal_coordinator as renewal
    if multi_run is None:
        need(post_schema is not None or route(observed)=='coordinated','AUTO_COORDINATED_ROUTE')
    else:
        need(observed['phase']=='multi-run-observed' and credit_funding_revision is None and post_schema is None and not retain_published_runtimes and not allow_tool_refresh,'AUTO_MULTI_RUN_PREPARATION_SCOPE')
        multi_run['stable']()
    def real_dispatch(engine,*args,**kwargs):
        if kwargs.get('prepare_pins') is not None:return recovery.classified_bind(app.stage_local,engine,*args,**kwargs)
        return app.stage_local(engine,*args,**kwargs)
    dispatch=dispatch or real_dispatch
    revision=observed['revision'];images=observed['images']
    prior,bundle=discover(engine,m,observed['web_baseline'])
    if multi_run is None:
        policy=coordinated_policy(prior['policy'],images,shared(engine,m,images['web_image']),credit_funding_revision,database_rollout=database_rollout_review(observed),retain_published_runtimes=retain_published_runtimes)
        plan=manifest_plan(observed,credit_funding_revision,retain_published_runtimes=retain_published_runtimes)
    else:
        plan=multi_run['plan']
        policy=coordinated_policy(prior['policy'],images,None,database_rollout=database_rollout_review(observed,multi_run=True),retain_shared_web=True,renderer=plan['renderer'],controller=plan['controller'])
    need(build.sha(bundle)==policy['hosted_renewal']['bundle_sha256'] and build.sha(renewal.source_profile())==policy['hosted_renewal']['compose_sha256'],'AUTO_COORDINATED_RENEWAL_DRIFT')
    cfg=app.stage_arguments(revision,images['app_image'],images['runner_image'],policy=policy,post_schema=post_schema)
    idem={'release':cfg,'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':binding.source_pin(),
          'plan_sha256':act.sha(act.canonical(plan)),'prior_scope':prior['scope']}
    prepared_path=state/(revision+'.coordinated-preparation.json')
    stage_path=state/(revision+'.coordinated-hosted-stage.json')
    target=state/(revision+'.hosted-bind.json')
    def stable():
        need(binding.source_pin()==idem['source_sha256'],'AUTO_COORDINATED_SOURCE_DRIFT')
        if multi_run is None:
            need(build.remote_head(c,'main')==revision,'AUTO_COORDINATED_SOURCE_DRIFT')
            need(build.sha(preflight.private_read(state/(revision+'.json')))==observed['build_receipt_sha256'],'AUTO_COORDINATED_BUILD_DRIFT')
        else:multi_run['stable']()
    def stored(path,identity,phases):
        if not path.exists():return None
        v=read(path)
        need(v['schema']==1 and v['identity']==identity and v['phase'] in phases and v['activation_authorized'] is False,'AUTO_COORDINATED_RECEIPT_DRIFT')
        return v
    def save(path,identity,phase,**extra):
        value={'schema':1,'identity':identity,'phase':phase,'activation_authorized':False,**extra}
        build.atomic_receipt(path,value);return value
    stable()
    if multi_run is None:
        recovery.finish(state,engine,m,revision,idem)
        recover_coordinated_tool_drift(state,prepared_path,stage_path,target,idem,observed,allowed=allow_tool_refresh)
    else:
        need(not recovery.pending_path(state,revision).exists(),'AUTO_MULTI_RUN_PENDING_RECOVERY')
    with tempfile.TemporaryDirectory(prefix='zb-coordinated-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        previous=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            args=(engine,m,revision,cfg['app'],cfg['runner']);opts={'policy':policy}
            # Every stage must carry the same verified applied migration plan.
            # Omitting it silently changes the remote configuration and pins.
            if post_schema is not None:opts['post_schema']=cfg['post_schema_plan']
            # The old stage cannot be reused after changing the signer.
            # Tool-only upgrades may also invalidate its source pin.
            if recover_ingress and prepared_path.exists() and read(prepared_path)['phase']=='staged':
                need(not stage_path.exists() and not target.exists(),'AUTO_INGRESS_ALREADY_BOUND')
                archive_identity=idem
                if multi_run is not None:
                    previous=read(prepared_path)['identity']
                    if previous!=idem:archive_identity=multi_run_ingress_archive_identity(c,observed,plan,previous,idem)
                archive_ingress_stage(state,prepared_path,archive_identity,cfg)
            p=stored(prepared_path,idem,('staged','prepared'))
            if recover_ingress and p is None:
                need(not stage_path.exists() and not target.exists(),'AUTO_INGRESS_ALREADY_BOUND')
                print('AUTO_INGRESS_STEP=CHECK_ADMISSION',flush=True)
                if inspect_ingress_for_recovery(engine,m):
                    print('AUTO_INGRESS_STEP=STAGE_REVIEWED_CANDIDATES',flush=True)
                    engine.verify_pages_cutover_local('update-stage',policy)
                    ingress_stage=preparation.valid_result(dispatch(*args,**opts),cfg,False)
                    stable()
                    recover_coordinated_ingress(engine,m,observed,cfg,ingress_stage,dispatch,stable)
                    # A fresh stage below rebinds all service identities. Never
                    # replay the previous stage after successful retirement.
            if p is None:
                if multi_run is None and not retain_published_runtimes:cleanup_before_stage(engine,m,cfg,images)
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
                     'preparation_sha256':build.sha(preflight.private_read(prepared_path)),
                     # This canonical wire field pins the immutable provenance
                     # receipt, not necessarily a single CI run.
                     'build_receipt_sha256':observed['build_receipt_sha256'] if multi_run is None else plan['candidate_receipt_sha256']}
            hosting.validate_static_stage_request(cfg,request)
            stage_id={'release':cfg,'request':request}
            old=stored(stage_path,stage_id,('staged',))
            if old is None:
                if multi_run is None and not retain_published_runtimes:cleanup_before_stage(engine,m,cfg,images)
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


def prepare_release(c,state,engine,m,observed,authorized=False,credit_funding_revision=None,recover_ingress=False,retain_published_runtimes=False):
    mode=route(observed);revision=observed['revision']
    need(credit_funding_revision is None or mode=='coordinated','AUTO_CREDIT_FUNDING_SCOPE')
    need(not recover_ingress or mode=='coordinated','AUTO_INGRESS_RECOVERY_COORDINATED_ONLY')
    if mode=='coordinated':return bind_coordinated(c,state,engine,m,observed,credit_funding_revision=credit_funding_revision,recover_ingress=recover_ingress,allow_tool_refresh=not authorized,retain_published_runtimes=retain_published_runtimes)
    if not retain_published_runtimes:cleanup_before_stage(engine,m,{},observed['images'])
    if mode=='app-hosted':
        preparation.prepare(c,state,engine,m,observed)
        cleanup_before_stage(engine,m,{},observed['images'])
        staging.stage(c,state,engine,m,observed)
        return binding.bind(c,state,engine,m,observed)
    schema=state/(revision+'.schema-preparation.json')
    plan=preparation.validate_migration_rehearsal_observation(observed)
    from application_update import requires_redirect_transition
    redirect_transition=requires_redirect_transition(plan)
    if not schema.exists():
        preparation.prepare(c,state,engine,m,observed,migration_rehearsal_only=True)
        if not retain_published_runtimes:cleanup_before_stage(engine,m,{},observed['images'])
        staging.stage(c,state,engine,m,observed,migration_rehearsal_only=True)
        if redirect_transition:
            preparation.review_redirect_contract(c,state,engine,m,observed)
        if not authorized:return None
        preparation.apply_schema_only(c,state,engine,m,observed)
    elif not authorized:return None
    if read(schema)['phase']!='schema-prepared':
        value=read(schema)
        if value['phase']=='bind-intent':
            # A bind-intent was recorded before the read-only bind dispatch;
            # no migration is applied until activation, so a bind interrupted
            # before its result was pinned is re-run safely. The bind itself is
            # idempotent (immutable package install plus read-only receipt and
            # live validation), and the migration ledger still gates any apply.
            preparation.apply_schema_only(c,state,engine,m,observed)
        elif value['phase']=='activation-intent':
            # A prior activation intent may have been interrupted before the
            # approve+submit reached the hosts, or the detached activation may
            # have blocked before applying the migration. Roll back a blocked
            # partial maintenance first (restores the original services), then
            # re-run the schema-only apply: the bind is idempotent and the
            # migration ledger still gates any apply.
            import application_update_activation as act
            cfg,pins,tool,scope=preparation.schema_scope(m,value)
            rows={role:binding.read_transaction_status(engine,m,scope,tool,role) for role in ('infra','web')}
            restartable=('new','blocked','rolled-back','aborted-before-maintenance')
            if all(row['status'] in restartable and not row['systemd_active'] for row in rows.values()):
                if any(row['status']=='blocked' for row in rows.values()):
                    act.routine_peer_local(engine,m,cfg,pins,tool,'rollback')
                    need(engine.routine_wait_local(m,cfg,pins,tool,expected='rollback')=='rolled-back','RELEASE_SCHEMA_ROLLBACK_UNCONFIRMED')
                preparation.apply_schema_only(c,state,engine,m,observed)
            else:
                preparation.schema_status(state,engine,m,value,wait=True)
        else:
            preparation.schema_status(state,engine,m,value,wait=True)
    need(read(schema)['phase']=='schema-prepared','AUTO_SCHEMA_UNCONFIRMED')
    if redirect_transition:
        preparation.prepare_after_schema(c,state,engine,m,observed,redirect_coordination=True)
        return binding.bind_full_redirect(c,state,engine,m,observed)
    # Pure-additive migration: schema already applied. Reuse the coordinated
    # bind (with database-backed retention when present) and pin the applied
    # plan so the update machinery treats this as post-schema.
    return bind_coordinated(c,state,engine,m,observed,allow_tool_refresh=not authorized,retain_published_runtimes=retain_published_runtimes,post_schema=plan)


def cleanup_before_stage(engine,m,cfg,images):
    # Same deployment lock and exact accepted image pairs as post-activation
    # retention. Protect the arriving candidates; never force rm.
    print('AUTOMATED_PRE_STAGE_RETENTION=BEGIN',flush=True)
    engine.retention_local(m,'apply',{'release':cfg,'candidate_images':images},strict=False)
    print('AUTOMATED_PRE_STAGE_RETENTION=CHECKED',flush=True)


def retention_verified(engine,m,cfg):
    # Manual cleanup and release automation share the same recovery and
    # proof verification path. Protected overflow is not success.
    return engine.retention_local(m,'apply',cfg,strict=False)


def retain_after_activation(state,engine,m,value):
    cfg,_,_=binding.binding_scope(m,value)
    need(value['phase']=='deployed','AUTO_RETENTION_DEPLOYMENT_REQUIRED')
    target=state/(cfg['release']+'.retention.json')
    identity={'schema':1,'phase':'retention-completed','release':cfg['release'],'binding_sha256':build.sha(preflight.private_read(state/(cfg['release']+'.hosted-bind.json')))}
    if target.exists():
        need(read(target)==identity,'AUTO_RETENTION_RECEIPT_DRIFT');return
    if cfg.get('runtime_policy',{}).get('retain_published_runtimes'):
        print('AUTOMATED_IMAGE_RETENTION=DEFERRED PUBLISHED_RUNTIME_AND_GATEWAY_RETAINED=YES',flush=True);return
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


def renderer_manifest(c,image):
    """Bind the verified single manifest to the production containerd local ID."""
    import activation as a
    raw=c.run(['docker','buildx','imagetools','inspect','--raw',image],capture=True)
    need(isinstance(raw,bytes) and 0<len(raw)<=1048576,'AUTO_RENDERER_MANIFEST_SIZE')
    # buildx may add one trailing newline to the raw registry bytes.
    digest=image.split('@')[1]
    if 'sha256:'+build.sha(raw)!=digest and raw.endswith(b'\n'):raw=raw[:-1]
    need('sha256:'+build.sha(raw)==digest,'AUTO_RENDERER_MANIFEST_DIGEST')
    value=json.loads(raw)
    need(value.get('schemaVersion')==2 and value.get('mediaType') in (
        'application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json') and
        isinstance(value.get('layers'),list) and bool(value['layers']) and isinstance(value.get('config'),dict) and
        value['config'].get('mediaType') in ('application/vnd.oci.image.config.v1+json','application/vnd.docker.container.image.v1+json'),
        'AUTO_RENDERER_SINGLE_IMAGE_MANIFEST')
    return a.renderer_image_policy({'image':image,'image_id':digest,'config_id':value['config'].get('digest')})


def multi_run_preparation_input(c,state,path,*,source=None,migrations=preflight.migration_delta):
    """Revalidate the already observed receipt against the immutable candidate.

    Historical host observations remain observations. The canonical host stage,
    prepare, and bind repeat live identity and authority checks before binding.
    No legacy single-run receipt is manufactured or rewritten.
    """
    path=Path(path);need(path.parent.resolve()==state.resolve(),'AUTO_MULTI_RUN_PREFLIGHT_DIRECTORY')
    raw=preflight.private_read(path);o=json.loads(raw)
    fields={'schema','phase','revision','branch','review_tooling_revision','tooling_revision',
        'candidate_receipt_sha256','components','controller','retain_shared_web','images',
        'web_baseline','hosting_resources','hosting_rollout','source_migration_delta','activation_blockers','activation_authorized'}
    need(isinstance(o,dict) and set(o)==fields and o['schema']==1 and o['phase']=='multi-run-observed' and
         o['branch']=='main' and o['retain_shared_web'] is True and o['activation_authorized'] is False,
         'AUTO_MULTI_RUN_PREFLIGHT_SCOPE')
    rev,reviewed,observed_tool=(o[k] for k in ('revision','review_tooling_revision','tooling_revision'))
    need(all(isinstance(x,str) and build.SHA.fullmatch(x) for x in (rev,reviewed,observed_tool)) and
         path.name==rev+'.'+observed_tool+'.multi-run-preflight.json','AUTO_MULTI_RUN_PREFLIGHT_IDENTITY')
    candidate=state/(rev+'.'+reviewed+'.multi-run-candidate.json')
    candidate_raw,value,current=preflight.multi_run_input(c,state,candidate,source=source)
    c.run(['git','merge-base','--is-ancestor',reviewed,observed_tool]);c.run(['git','merge-base','--is-ancestor',observed_tool,current['tooling_revision']])
    need(o['candidate_receipt_sha256']==build.sha(candidate_raw) and o['components']==value['components'] and
         o['controller']==value['controller']==current['controller'] and o['images']=={k:r['image'] for k,r in value['components'].items()},
         'AUTO_MULTI_RUN_PREFLIGHT_CANDIDATE_DRIFT')
    delta=migrations(c.root,o['web_baseline']['revision'],rev)
    need(delta==o['source_migration_delta']=={'added':[],'removed':[],'modified':[]},'AUTO_MULTI_RUN_MIGRATION_SCOPE')
    expected=ROUTINE_BLOCKERS|{'DATABASE_LEASE_MAINTENANCE_REQUIRED'}
    need(set(o['activation_blockers']) in (expected,expected|HISTORICAL_MULTI_RUN_BLOCKERS) and len(o['activation_blockers'])==len(set(o['activation_blockers'])) and
         database_rollout_review(o,multi_run=True) is not None,'AUTO_MULTI_RUN_BLOCKER_SCOPE')
    return raw,o,current


def multi_run_plan(first,renderer_policy):
    raw,o,current=first
    import activation as a
    need(a.renderer_image_policy(renderer_policy)['image']==o['images']['renderer_image'],'AUTO_RENDERER_IMAGE_DRIFT')
    target=a.v154_controller_policy({'controller_pins':o['controller']['pins'],'bundle_sha256':o['controller']['bundle_sha256']})
    return {'schema':1,'phase':'multi-run-preparation','activation_authorized':False,
          'revision':o['revision'],'tooling_revision':current['tooling_revision'],
          'candidate_receipt_sha256':o['candidate_receipt_sha256'],'preflight_receipt_sha256':build.sha(raw),
          'images':o['images'],'retain_shared_web':True,'renderer':renderer_policy,'controller':target,
          'database_rollout':database_rollout_review(o,multi_run=True)}


def prepare_multi_run(c,state,engine,m,path,*,source=None,migrations=preflight.migration_delta,renderer=renderer_manifest,**kwargs):
    first=multi_run_preparation_input(c,state,path,source=source,migrations=migrations)
    raw,o,current=first
    plan=multi_run_plan(first,renderer(c,o['images']['renderer_image']))
    def stable():
        need(multi_run_preparation_input(c,state,path,source=source,migrations=migrations)==first,'AUTO_MULTI_RUN_PREPARATION_DRIFT')
    stable()
    # Reuse the existing local/remote coordinator journals. No image pruning,
    # approval, submit, or build dispatch is reachable. Transport-only
    # signer recovery remains a separate explicit operator-reviewed option.
    value=_bind_coordinated_once(c,state,engine,m,o,multi_run={'plan':plan,'stable':stable},allow_tool_refresh=False,**kwargs)
    stable();need(value['phase']=='bound' and value['activation_authorized'] is False,'AUTO_MULTI_RUN_BOUND_SCOPE')
    print('MULTI_RUN_COORDINATOR_BOUND=PASS\nBUILD_DISPATCHED=NO\nACTIVATION_AUTHORIZED=NO',flush=True)
    print('RELEASE_HOSTED_BIND_RECEIPT='+str(state/(o['revision']+'.hosted-bind.json')),flush=True)
    return value


def multi_run_bound(c,state,m,path,*,source=None,migrations=preflight.migration_delta,renderer=renderer_manifest):
    import activation as a
    import application_update_activation as act
    first=multi_run_preparation_input(c,state,path,source=source,migrations=migrations)
    _,o,_=first;rev=o['revision'];images=o['images']
    target=state/(rev+'.hosted-bind.json');prepared_path=state/(rev+'.coordinated-preparation.json');stage_path=state/(rev+'.coordinated-hosted-stage.json')
    value=read(target)
    need(set(value)=={'schema','identity','phase','activation_authorized','result'} and set(value['identity'])=={'release','binding','manifest_sha256','source_sha256'},'AUTO_MULTI_RUN_BOUND_SCHEMA')
    cfg,pins,tool=binding.binding_scope(m,value);policy=cfg['runtime_policy']
    need(a.v154_database_activation_scope(cfg) and cfg['release']==rev and cfg['app']==images['app_image'] and cfg['runner']==images['runner_image'] and policy['ingress_signer_image']==images['signer_image'],'AUTO_MULTI_RUN_BOUND_IMAGE_SCOPE')
    plan=multi_run_plan(first,renderer(c,images['renderer_image']))
    need(policy['renderer_image']==plan['renderer'] and policy['v154_controller_transition']==plan['controller'] and policy['database_rollout']==plan['database_rollout'],'AUTO_MULTI_RUN_BOUND_POLICY_DRIFT')
    prepared_raw=preflight.private_read(prepared_path);prepared=json.loads(prepared_raw);ident=prepared['identity']
    need(set(prepared)=={'schema','identity','phase','activation_authorized','stage','prepared'} and prepared['schema']==1 and prepared['phase']=='prepared' and prepared['activation_authorized'] is False,'AUTO_MULTI_RUN_PREPARED_SCOPE')
    need(set(ident)=={'release','manifest_sha256','source_sha256','plan_sha256','prior_scope'} and ident['release']==cfg and ident['manifest_sha256']==value['identity']['manifest_sha256'] and ident['source_sha256']==value['identity']['source_sha256']==binding.source_pin() and ident['plan_sha256']==act.sha(act.canonical(plan)),'AUTO_MULTI_RUN_PREPARED_IDENTITY')
    preparation.valid_result(prepared['stage'],cfg,False)
    need(preparation.valid_result(prepared['prepared'],cfg,True)['pins']==pins,'AUTO_MULTI_RUN_PREPARED_PINS')
    attached=value['identity']['binding'];req=attached['request'];staged=read(stage_path)
    expected={'image':images['hosted_runtime_image'],'review':o['hosting_rollout'],'prepared':pins,'preparation_sha256':build.sha(prepared_raw),'build_receipt_sha256':o['candidate_receipt_sha256']}
    need(req==expected and staged=={'schema':1,'identity':{'release':cfg,'request':expected},'phase':'staged','activation_authorized':False,'result':attached['result']},'AUTO_MULTI_RUN_HOSTED_STAGE_DRIFT')
    bound_raw=preflight.private_read(target);stage_raw=preflight.private_read(stage_path)
    need(json.loads(bound_raw)==value and json.loads(stage_raw)==staged,'AUTO_MULTI_RUN_BOUND_DRIFT')
    def stable():
        need(multi_run_preparation_input(c,state,path,source=source,migrations=migrations)==first and binding.source_pin()==ident['source_sha256'] and preflight.private_read(prepared_path)==prepared_raw and preflight.private_read(stage_path)==stage_raw and preflight.private_read(target)==bound_raw,'AUTO_MULTI_RUN_BOUND_DRIFT')
    stable();return value,stable


def run_multi_run_action(c,state,engine,m,path,action,*,read_status=binding.read_transaction_status,**kwargs):
    import application_update_activation as act
    value,stable=multi_run_bound(c,state,m,path,**kwargs)
    cfg,pins,tool=binding.binding_scope(m,value);scope=act.routine_scope(m,cfg,pins,tool)
    if action=='activate':
        need(value['phase']=='bound','AUTO_MULTI_RUN_ACTIVATION_ALREADY_REQUESTED')
        act.routine_peer_local(engine,m,cfg,pins,tool,'status');stable()
        binding.activate(c,state,engine,m,value,source_guard=stable)
    elif action=='status':
        act.routine_peer_local(engine,m,cfg,pins,tool,'transaction-status')
    else:
        need(action in ('wait','resume') and value['phase'] in ('activation-intent','deployed'),'AUTO_MULTI_RUN_ACTIVATION_NOT_REQUESTED')
        web=read_status(engine,m,scope,tool,'web')
        if action=='wait' or value['phase']=='deployed' or web['systemd_active'] or web['status']=='passed':
            need(web.get('phase') in ('deploy','database-resume'),'AUTO_MULTI_RUN_MONITOR_PHASE')
            stable();binding.wait(state,engine,m,value,expected=web['phase']);return
        infra=read_status(engine,m,scope,tool,'infra');need(not infra['systemd_active'],'AUTO_MULTI_RUN_RECOVERY_INFRA_ACTIVE')
        if web['status'] in ('new','aborted-before-maintenance'):
            stable();binding.resume_before_maintenance(c,state,engine,m,value,source_guard=stable,read_status=read_status);return
        need(web['status'] in ('blocked','interrupted-or-inactive') and web.get('phase') in ('deploy','database-resume') and infra['status'] in ('fenced','ready','blocked','interrupted-or-inactive'),'AUTO_MULTI_RUN_RECOVERY_SCOPE')
        act.routine_database_web_resume_history(web)
        stable();act.routine_peer_local(engine,m,cfg,pins,tool,'resume-database')
        binding.wait(state,engine,m,value,expected='database-resume')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--status',action='store_true')
    mode.add_argument('--prepare-multi-run',type=Path,metavar='PREFLIGHT_RECEIPT',help='prepare and bind the reviewed ZoeBuild-only release; never authorize activation')
    mode.add_argument('--activate-multi-run',type=Path,metavar='PREFLIGHT_RECEIPT')
    mode.add_argument('--resume-multi-run',type=Path,metavar='PREFLIGHT_RECEIPT')
    mode.add_argument('--wait-multi-run',type=Path,metavar='PREFLIGHT_RECEIPT')
    mode.add_argument('--status-multi-run',type=Path,metavar='PREFLIGHT_RECEIPT')
    mode.add_argument('--activate',action='store_true')
    mode.add_argument('--resume',action='store_true',help='reattach to existing activation or resume preparation without authorizing writes')
    mode.add_argument('--new',action='store_true',help='build reviewed main source even when current HEAD already has an immutable receipt')
    p.add_argument('--accept-no-auto-rollback',action='store_true')
    p.add_argument('--retain-published-runtimes',action='store_true',help='explicitly deploy the platform while retaining all currently published runtime and gateway images')
    p.add_argument('--recover-ingress',action='store_true',help='review and recover an uncertain ingress signer before coordinated preparation; one explicit transport-only approval')
    p.add_argument('--keep-auth-during-build',action='store_true',help='authenticate once before CI and refresh existing sudo timestamps for at most two hours')
    p.add_argument('--credit-funding-revision',help='select an exact reviewed Admin top-up revision for a coordinated release')
    p.add_argument('--confirm-live-credit-funding',action='store_true',help='explicitly authorize live funding during activation')
    n=p.parse_args();need(bool(n.activate or n.activate_multi_run or n.resume_multi_run)==n.accept_no_auto_rollback,'AUTO_RELEASE_EXPLICIT_AUTHORIZATION')
    need(not n.retain_published_runtimes or (n.resume or n.activate) and not n.recover_ingress,'AUTO_RETAIN_PUBLISHED_RUNTIMES_ARGUMENTS')
    import catalog
    need(n.credit_funding_revision is None or (n.new or n.resume or n.activate) and catalog.TOPUP_REVISION.fullmatch(n.credit_funding_revision),'AUTO_CREDIT_FUNDING_ARGUMENTS')
    need(not n.confirm_live_credit_funding or n.activate,'AUTO_CREDIT_FUNDING_CONFIRMATION_SCOPE')
    need(not (n.activate and n.credit_funding_revision is not None) or n.confirm_live_credit_funding,'AUTO_CREDIT_FUNDING_CONFIRMATION_REQUIRED')
    need(not n.keep_auth_during_build or n.new or n.resume,'BUILD_OPERATOR_AUTH_REQUIRES_NEW_OR_RESUME')
    need(not n.recover_ingress or n.new or n.resume or n.prepare_multi_run is not None,'AUTO_INGRESS_RECOVERY_REQUIRES_NEW_OR_RESUME')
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
        multi_modes={'prepare':n.prepare_multi_run,'activate':n.activate_multi_run,'resume':n.resume_multi_run,'wait':n.wait_multi_run,'status':n.status_multi_run}
        for action,path in multi_modes.items():
            if path is None:continue
            need(not any((n.retain_published_runtimes,n.keep_auth_during_build,n.credit_funding_revision,n.confirm_live_credit_funding)) and (not n.recover_ingress or action=='prepare'),'AUTO_MULTI_RUN_ARGUMENTS')
            with (state/'lock').open('a') as inner:
                fcntl.flock(inner,fcntl.LOCK_EX|fcntl.LOCK_NB)
                if action=='prepare':return prepare_multi_run(c,state,engine,m,path,recover_ingress=n.recover_ingress)
                return run_multi_run_action(c,state,engine,m,path,action)
        revision=c.git('rev-parse','HEAD');need(build.SHA.fullmatch(revision),'AUTO_RELEASE_REVISION')
        if n.status:return report_status(state,revision)
        # A candidate with Accounts is not a legacy five-service activation.
        candidate_path=state/(revision+'.json')
        if candidate_path.exists():
            need(not any(k in read(candidate_path) for k in ('accounts_run_id','accounts_candidate','accounts_image')),build.ACCOUNTS_CUTOVER_BLOCKER)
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
            # Recover a blocked schema-only apply before the preflight baseline
            # check, which requires the original web container to be running.
            # A detached activation that blocked before applying the migration
            # left the original web service stopped; roll it back first.
            schema_path=state/(revision+'.schema-preparation.json')
            if schema_path.exists() and read(schema_path).get('phase')=='activation-intent':
                import application_update_activation as act
                v=read(schema_path);cfg,pins,tool,scope=preparation.schema_scope(m,v)
                rows={role:binding.read_transaction_status(engine,m,scope,tool,role) for role in ('infra','web')}
                if any(row['status']=='blocked' for row in rows.values()):
                    act.routine_peer_local(engine,m,cfg,pins,tool,'rollback')
                    need(engine.routine_wait_local(m,cfg,pins,tool,expected='rollback')=='rolled-back','RELEASE_SCHEMA_ROLLBACK_UNCONFIRMED')
                    print('RELEASE_SCHEMA_BLOCKED_ROLLBACK=PASS ORIGINAL_SERVICES_RESTORED=YES',flush=True)
            observed=preflight.review_release(c,state);plan=manifest_plan(observed,n.credit_funding_revision,retain_published_runtimes=n.retain_published_runtimes)
            need(observed['revision']==revision,'AUTO_RELEASE_HEAD_DRIFT')
            need(not n.activate or 'database_rollout' not in plan or plan.get('retain_published_runtimes') is True,'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED')
            if n.retain_published_runtimes: supersede_bound_for_retention(state,engine,m,revision,plan,allow_start=n.resume)
            if plan_path.exists():refresh_publication_plan(state,plan_path,plan,resume=n.resume)
            else:
                need(not n.activate,'AUTO_RELEASE_PLAN_REVIEW_REQUIRED');build.atomic_receipt(plan_path,plan)
            print('RELEASE_PLAN='+json.dumps(plan,sort_keys=True),flush=True)
            value=prepare_release(c,state,engine,m,observed,n.activate,n.credit_funding_revision,recover_ingress=n.recover_ingress,retain_published_runtimes=n.retain_published_runtimes)
            if value is None:print('RELEASE_MIGRATION_REHEARSED=YES\nOWNER_AUTHORIZATION_REQUIRED=YES');return
            print('COORDINATOR_BOUND=YES\nRELEASE_HOSTED_BIND_RECEIPT='+str(target),flush=True)
            if n.activate:
                binding.activate(c,state,engine,m,value,confirm_live_credit_funding=n.confirm_live_credit_funding)
                retain_after_activation(state,engine,m,read(target))
            elif 'database_rollout' in plan and not plan.get('retain_published_runtimes'):print('DATABASE_ACTIVATION_RECOVERY_REQUIRED=YES\nPRODUCTION_ACTIVATION_REQUESTED=NO')
            else:print('OWNER_AUTHORIZATION_REQUIRED=YES\nPRODUCTION_ACTIVATION_REQUESTED=NO')


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as exc:
        print('AUTOMATED_RELEASE_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
