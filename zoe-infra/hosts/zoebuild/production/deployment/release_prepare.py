#!/usr/bin/env python3
"""Automatically stage and prepare the immutable app; no binding or activation."""
import argparse
import base64
import contextlib
import copy
import fcntl
import json
import os
import re
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

import release_build as build
import release_preflight as preflight

HERE=Path(__file__).resolve().parent
need=build.need


def discover_policy(engine,m,web):
    import activation as a
    src=(HERE/'release_retained_policy.py').read_text()
    def probe(role,selected):
        args=(role,m['HOSTS'][role][1],a.sha(a.canonical(m)),web['revision'],web['image'],selected)
        command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(src)+' '+' '.join(shlex.quote(x) for x in args)
        # The historical source package is not secret, but don't stream encoded
        # archive bytes into the operator log. SSH auth remains on /dev/tty.
        with tempfile.TemporaryFile(mode='w+') as out,contextlib.redirect_stdout(out):
            try:raw=engine.status_ssh(m,role,command,capture=True)
            except subprocess.CalledProcessError as exc:
                # Forward only a known redacted code, never the controller
                # archive, raw SSH output, or journal contents.
                out.flush();out.seek(0);text=out.read()
                extra=exc.output or b''
                text+='\n'+(extra.decode(errors='replace') if isinstance(extra,bytes) else extra)
                codes=set(re.findall(r'^RETAINED_POLICY_BLOCKED=([A-Za-z0-9_:]+)\r?$',text,re.M))
                if len(codes)==1:raise RuntimeError('RELEASE_RETAINED_DISCOVERY:'+role+':'+codes.pop()) from None
                raise
        need(preflight.marker(raw,'RETAINED_RELEASE_POLICY_READ_ONLY')=='YES','RELEASE_RETAINED_POLICY_READ_ONLY')
        return json.loads(preflight.marker(raw,'RETAINED_RELEASE_POLICY'))
    print('RELEASE_RETAINED_POLICY_DISCOVERY=web',flush=True)
    first=probe('web','-')
    need(set(first)=={'scope','policy','bundle_sha256','bundle_b64'},'RELEASE_RETAINED_POLICY_SHAPE')
    bundle=base64.b64decode(first.pop('bundle_b64'),validate=True)
    need(0<len(bundle)<=524288 and build.sha(bundle)==first['bundle_sha256'],'RELEASE_RETAINED_BUNDLE_PIN')
    print('RELEASE_RETAINED_POLICY_DISCOVERY=infra',flush=True)
    other=probe('infra',first['scope']['run_id'])
    need(first==other,'RELEASE_RETAINED_POLICY_PEER_MISMATCH')
    a.runtime_policy(first['policy'])
    need(first['policy']['hosted_renewal']['bundle_sha256']==first['bundle_sha256'],'RELEASE_RETAINED_POLICY_BUNDLE_MISMATCH')
    print('RELEASE_RETAINED_POLICY_DISCOVERY=PASS',flush=True)
    return first,bundle



def reconcile_v15_3_baseline(engine,m):
    """Explicit operator adoption of an exact reviewed manual baseline.

    Collect both proofs before recording either. If transport fails after a
    receipt write, rerunning is idempotent only while both proofs are unchanged.
    The normal paired preparation and activation gates still run afterwards.
    """
    import release_retained_policy as retained
    mhash=retained.digest(retained.canonical(m));need(mhash==retained.MANIFEST_PIN,'RECONCILIATION_MANIFEST_SCOPE')
    src=(HERE/'release_retained_policy.py').read_text()
    def command(mode,role,extra=()):
        args=(mode,role,m['HOSTS'][role][1],mhash,*extra)
        return 'sudo /usr/bin/python3 -I -B -c '+shlex.quote(src)+' '+' '.join(shlex.quote(x) for x in args)
    proofs={}
    for role in ('web','infra'):
        raw=engine.status_ssh(m,role,command('reconcile-review',role),capture=True)
        proofs[role]=json.loads(preflight.marker(raw,'RECONCILIATION_PROOF'))
    value=retained.reconciliation_value(proofs);pin=retained.digest(retained.canonical(value))
    encoded=base64.b64encode(retained.canonical(value)).decode()
    for role in ('web','infra'):
        raw=engine.ssh(m,role,command('reconcile-record',role,(encoded,)),capture=True)
        need(preflight.marker(raw,'RECONCILIATION_RECORDED')==pin,'RECONCILIATION_RECORD_UNCONFIRMED:'+role)
    # Re-read through the actual continuity path; both receipts and policies
    # must agree. This is deliberately not an activation receipt.
    prior,_=discover_policy(engine,m,{'revision':retained.RECOVERED_REV,'image':retained.RECOVERED_APP})
    need(prior['scope'].get('reconciliation_sha256')==pin,'RECONCILIATION_DISCOVERY_SCOPE')
    print('RECOVERED_BASELINE_RECONCILIATION=PASS',flush=True)
    print('RECONCILIATION_SHA256='+pin,flush=True)
    print('CANONICAL_ACTIVATION_CLAIMED=NO ACTIVATION_AUTHORIZED=NO',flush=True)
    return value


def application_policy(prior):
    import activation as a
    prior=a.runtime_policy(copy.deepcopy(prior))
    # This release is app-only at the existing platform coordinator. Keep
    # paired custom-domain ownership and do not reapply earlier billing,
    # shared-Web, signer, Runner, or first-enrollment transitions.
    need(prior.get('custom_domains') is True and prior.get('hosted_renewal',{}).get('paired_domains') is True,
         'RELEASE_PREPARE_RETAINED_PAIRED_POLICY_REQUIRED')
    p=copy.deepcopy(prior)
    p.pop('coordinated_release',None)
    p.pop('retain_shared_web',None)
    v154=p.pop('v154_controller_transition',None)
    if v154:p['hosted_renewal']['retained_redirect_controller_pins']=v154['controller_pins']
    p.pop('database_rollout',None)
    p.pop('retain_published_runtimes',None)
    if p.pop('rpc_transport_transition',False):
        p['hosted_renewal']['retained_redirect_controller_pins']=a.RPC_TRANSPORT_NEXT_PINS.copy()
    # A completed redirect transition is continuity evidence, not a request
    # to replay its ACL, SSH key, database or gateway changes.
    redirect=p.pop('redirect_transition',None)
    if redirect:
        p['hosted_renewal']['retained_redirect_controller_pins']=redirect['controller_pins']
    signer=p.pop('ingress_signer_image',None) or p.get('retained_ingress_signer_image')
    need(signer is not None,'RELEASE_PREPARE_RETAINED_SIGNER_REQUIRED')
    p['retained_ingress_signer_image']=signer
    for key in ('shared_web','preview_budget','cloudflare_pages_runner','ingress_maintenance_progress','renderer_image'):
        p.pop(key,None)
    p['hosted_renewal'].pop('billing_acl_upgrade',None)
    # Preserve existing independent renewal service rather than replay an
    # earlier replacement transaction during this hosted-runtime transition.
    p['hosted_renewal'].pop('refresh_service',None)
    a.runtime_policy(p)
    for name in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
        need(a.runtime_environment(p,name)==a.runtime_environment(prior,name),'RELEASE_PREPARE_RUNTIME_ENV_CHANGE')
    # The actual media mount builder reads host-only credential files;
    # the canonical remote preparation performs that check, not this laptop.
    need(a.pages_worker_requested(p)==a.pages_worker_requested(prior),'RELEASE_PREPARE_MOUNT_POLICY_CHANGE')
    return p


def rehearsal_runtime_policy(prior_policy,observed):
    """Reconstruct the migration-rehearsal runtime policy from the live prior.

    A pure-additive migration rehearsal may carry a database-backed customer
    application, so the reviewed database_rollout proof is attached to the
    runtime policy. Every consumer of the rehearsal receipt must reconstruct
    this identical policy or the schema apply reports a false drift.
    """
    import activation as a
    policy=application_policy(prior_policy)
    db_proof=observed.get('hosting_resources',{}).get('databaseRenewalCompatibility')
    if db_proof is not None:
        policy['database_rollout']=a.database_rollout_policy(db_proof)
    return policy


def validate_observation(observed):
    # The retained-policy route must never activate an app which introduces a
    # new signed grant protocol without a coordinated migration/service/gateway.
    need('20261220130000_zoebuild_domain_redirects' not in observed['source_migration_delta'].get('added',[]),
         'RELEASE_PREPARE_DOMAIN_REDIRECT_ROLLOUT_REQUIRED')
    need(observed['phase']=='observed' and observed['activation_authorized'] is False and
         set(observed['images'])=={'app_image','hosted_runtime_image'} and
         not any(observed['source_migration_delta'].values()),'RELEASE_PREPARE_BUILD_SCOPE')
    need(observed['web_baseline']['revision']!=observed['revision'],'RELEASE_PREPARE_ALREADY_ACTIVE')
    h=observed['hosting_rollout']
    need(h['activationAuthorized'] is False and not h['blockers'] and not h['emptyExecutorScope'] and
         h['currentImage']!=observed['images']['hosted_runtime_image'],'RELEASE_PREPARE_HOSTED_TRANSITION_SCOPE')
    need(set(observed['activation_blockers'])=={'CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED','HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED'},'RELEASE_PREPARE_UNREVIEWED_BLOCKERS')


def validate_migration_rehearsal_observation(observed):
    """Only the reviewed five-image migration release; never a binding receipt.

    A column-adding migration (the domain redirect) requires the separate
    renewal-contract and redirect-coordination transition and is only valid
    when no database-backed customer runtime is present. A pure additive
    migration (created tables only) has no reader-compatibility or redirect
    concern and may carry a database-backed customer application.
    """
    import application_update as app
    need(observed['phase']=='observed' and observed['activation_authorized'] is False and
         set(observed['images'])=={'app_image','signer_image','web_image','runner_image','hosted_runtime_image'},
         'RELEASE_MIGRATION_REHEARSAL_SCOPE')
    delta=observed['source_migration_delta']
    need(not delta['removed'] and not delta['modified'] and len(delta['added'])==1,
         'RELEASE_MIGRATION_REHEARSAL_DELTA')
    added=delta['added'][0]
    plan=app.reviewed_routine_schema_plan(observed.get('reviewed_source_migration_plan'),observed['revision'])
    need(plan['baseline_revision']==observed['web_baseline']['revision'] and
         [x['name'] for x in plan['pending']]==[added],'RELEASE_MIGRATION_REHEARSAL_PLAN')
    column_add=bool(plan['added_columns'])
    h=observed['hosting_rollout']
    need(h['activationAuthorized'] is False and not h['emptyExecutorScope'] and
         h['currentImage']!=observed['images']['hosted_runtime_image'],'RELEASE_MIGRATION_REHEARSAL_HOSTED_SCOPE')
    if column_add:
        need(not h['blockers'],'RELEASE_MIGRATION_REHEARSAL_HOSTED_SCOPE')
        expected={'CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED',
                  'DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED',
                  'HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED',
                  'PLATFORM_MIGRATION_REVIEW_REQUIRED'}
    else:
        need(h['blockers'] in ([],['DATABASE_LEASE_MAINTENANCE_REQUIRED']),'RELEASE_MIGRATION_REHEARSAL_HOSTED_SCOPE')
        expected={'CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED',
                  'HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED',
                  'PLATFORM_MIGRATION_REVIEW_REQUIRED'}
        if h['blockers']:
            expected.add('DATABASE_LEASE_MAINTENANCE_REQUIRED')
    need(set(observed['activation_blockers'])==expected,'RELEASE_MIGRATION_REHEARSAL_BLOCKERS')
    return plan


def valid_result(value,cfg,preparing):
    need(isinstance(value,dict) and set(value)=={'pins','tool_sha256'} and
         isinstance(value['tool_sha256'],str) and build.HEX.fullmatch(value['tool_sha256']),'RELEASE_PREPARE_TOOL_PIN')
    pins=value['pins']
    if preparing:
        need(set(pins)=={'web','infra'} and all(isinstance(x,str) and build.HEX.fullmatch(x) for x in pins.values()),
             'RELEASE_PREPARE_REMOTE_PINS')
    else:
        import application_update as app
        app.validate_stage_pins(cfg,pins)
    return value


def prepare(c,state,engine,m,observed,*,discover=discover_policy,stage=None,migration_rehearsal_only=False):
    import application_update as app
    import activation as a
    import renewal_coordinator as renewal
    if migration_rehearsal_only:
        migration=validate_migration_rehearsal_observation(observed)
    else:
        validate_observation(observed)
        migration=None
    if stage is None:stage=app.stage_local
    prior,bundle=discover(engine,m,observed['web_baseline'])
    # A migration rehearsal is part of a coordinated release that may carry a
    # database-backed customer application. The infra renewal coordinator's
    # retained-platform snapshot is database-aware only when the reviewed
    # database_rollout proof is present; without it the legacy snapshot denies
    # the DB runtime (HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED).
    policy=rehearsal_runtime_policy(prior['policy'],observed) if migration_rehearsal_only else application_policy(prior['policy'])
    need(build.sha(renewal.source_profile())==policy['hosted_renewal']['compose_sha256'],'RELEASE_PREPARE_RENEWAL_COMPOSE_DRIFT')
    revision=observed['revision'];image=observed['images']['app_image']
    cfg=app.stage_arguments(revision,image,None,migrations=migration,policy=policy)
    migration_args={'migrations':migration} if migration_rehearsal_only else {}
    identity={'revision':revision,'build_receipt_sha256':observed['build_receipt_sha256'],
              'web_baseline':observed['web_baseline'],'hosting_rollout':observed['hosting_rollout'],
              'prior_scope':prior['scope'],'bundle_sha256':prior['bundle_sha256'],
              'manifest_sha256':a.sha(a.canonical(m)),'configuration_sha256':a.sha(a.canonical(cfg))}
    target=state/(revision+('.migration-rehearsal.json' if migration_rehearsal_only else '.preparation.json'))
    existing=json.loads(preflight.private_read(target)) if target.exists() else None
    if existing:
        need(existing.get('identity')==identity and existing.get('activation_authorized') is False,'RELEASE_PREPARE_RECEIPT_DRIFT')
        need(existing.get('phase') in ('staged','prepared'),'RELEASE_PREPARE_UNCONFIRMED_REMOTE_OUTCOME')
        if existing['phase']=='prepared':
            print('RELEASE_MIGRATION_REHEARSAL_ALREADY_RECORDED=YES NOT_BINDABLE=YES' if migration_rehearsal_only else 'RELEASE_PREPARATION_ALREADY_RECORDED=YES LIVE_BINDING_REVIEW_REQUIRED=YES')
            print('RELEASE_PREPARATION_RECEIPT='+str(target));return existing
    def save(phase,**extra):
        result={'schema':1,'phase':phase,'identity':identity,'release':cfg,
                'activation_authorized':False,**extra}
        build.atomic_receipt(target,result);return result
    with tempfile.TemporaryDirectory(prefix='zb-auto-prepare-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        old=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            # Validate the exact installed/prior source closure before either
            # image retention or remote stage operations can run.
            app.reviewed_hosting_bundle(HERE.parent,None,policy['hosted_renewal'])
            if existing:
                staged=valid_result(existing['stage'],cfg,False)
            else:
                engine.verify_pages_cutover_local('update-stage',policy)
                need(build.remote_head(c,'main')==revision,'RELEASE_PREPARE_MAIN_DRIFT')
                save('stage-intent')
                staged=valid_result(stage(engine,m,revision,image,None,policy=policy,**migration_args),cfg,False)
                save('staged',stage=staged)
            engine.verify_pages_cutover_local('update-prepare',policy)
            need(build.remote_head(c,'main')==revision,'RELEASE_PREPARE_MAIN_DRIFT')
            save('prepare-intent',stage=staged)
            prepared=valid_result(stage(engine,m,revision,image,None,stage_pins=staged['pins'],policy=policy,**migration_args),cfg,True)
            receipt=save('prepared',stage=staged,prepared=prepared)
        finally:
            if old is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=old
    print('RELEASE_MIGRATION_REHEARSAL_PREPARATION=PASS NOT_BINDABLE=YES' if migration_rehearsal_only else 'RELEASE_APPLICATION_PREPARATION=PASS')
    print('RELEASE_PREPARATION_RECEIPT='+str(target))
    print('HOSTED_RUNTIME_STAGED=NO\nCOORDINATOR_BOUND=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return receipt


def review_redirect_contract(c,state,engine,m,observed):
    import activation as a
    import application_update as app
    import release_stage_hosted as staging
    cfg,request=staging.preparation_request(m,state,observed,migration_rehearsal_only=True)
    target=state/(cfg['release']+'.renewal-redirect-contract.json')
    source=(HERE/'renewal_enrollment.py').read_text()
    loader="import sys\nns={'__name__':'renewal_remote'}\nexec(compile("+repr(source)+",'renewal-enrollment','exec'),ns)\nns['redirect_contract_review_remote'](*sys.argv[1:])"
    args=(m['HOSTS']['web'][1],request['prepared']['web'],a.sha(a.canonical(m)),json.dumps(cfg,separators=(',',':')))
    command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in args)
    need(len(command.encode())<120000,'RENEWAL_REDIRECT_REVIEW_TRANSPORT_SIZE')
    raw=engine.status_ssh(m,'web',command,capture=True)
    result=json.loads(preflight.marker(raw,'RENEWAL_REDIRECT_CONTRACT_REVIEW'))
    need(set(result)=={'prepared','release','prior_image','prior_revision','candidate_image','before_sha256','after_sha256','added_columns','production_mutated'} and
         result['prepared']==request['prepared']['web'] and result['release']==cfg['release'] and result['candidate_image']==cfg['app'] and
         result['production_mutated'] is False and result['added_columns']=={'BuildProject':['domainRedirects']} and
         app.APP_REF.fullmatch(result['prior_image']) and build.SHA.fullmatch(result['prior_revision']) and all(build.HEX.fullmatch(result[k]) for k in ('before_sha256','after_sha256')) and result['before_sha256']!=result['after_sha256'],
         'RENEWAL_REDIRECT_REVIEW_RESULT')
    need(build.remote_head(c,'main')==cfg['release'],'RENEWAL_REDIRECT_REVIEW_MAIN_DRIFT')
    receipt={'schema':1,'request':request,'result':result,'activation_authorized':False}
    if target.exists():need(json.loads(preflight.private_read(target))==receipt,'RENEWAL_REDIRECT_REVIEW_RECEIPT_DRIFT')
    else:build.atomic_receipt(target,receipt)
    print('RELEASE_RENEWAL_REDIRECT_CONTRACT=PASS NO_PRODUCTION_MUTATIONS=YES')
    print('RELEASE_RENEWAL_REDIRECT_CONTRACT_RECEIPT='+str(target))
    return receipt


def schema_scope(m,value):
    import application_update_activation as act
    cfg=value['identity']['release'];binding=value['identity']['binding']
    need(value.get('phase')!='bind-intent','RELEASE_SCHEMA_BIND_OUTCOME_REVIEW_REQUIRED')
    need(value['schema']==1 and value['identity']['manifest_sha256']==act.sha(act.canonical(m)) and
         value['phase'] in ('bound','activation-intent','schema-prepared'),'RELEASE_SCHEMA_RECEIPT_SCOPE')
    need(value['activation_authorized'] is (value['phase']!='bound'),'RELEASE_SCHEMA_AUTHORIZATION')
    result=valid_result(value['result'],cfg,True);pins=result['pins'];tool=result['tool_sha256']
    act.routine_schema_binding_value(cfg,pins,binding)
    return cfg,pins,tool,act.routine_scope(m,cfg,pins,tool)


def schema_status(state,engine,m,value,*,wait=False,read_status=None):
    import release_bind_hosted as coordinator
    if read_status is None:read_status=coordinator.read_transaction_status
    cfg,pins,tool,scope=schema_scope(m,value)
    if wait:
        need(value['phase'] in ('activation-intent','schema-prepared'),'RELEASE_SCHEMA_NOT_REQUESTED')
        need(engine.routine_wait_local(m,cfg,pins,tool,expected='deploy')=='deployed','RELEASE_SCHEMA_MONITOR_UNCONFIRMED')
    infra=read_status(engine,m,scope,tool,'infra')
    web=read_status(engine,m,scope,tool,'web')
    print('RELEASE_SCHEMA_STATUS='+json.dumps({'web':web['status'],'infra':infra['status'],'web_active':web['systemd_active'],'infra_active':infra['systemd_active']},sort_keys=True),flush=True)
    if web['status']=='passed' and infra['status']=='opened' and not web['systemd_active'] and not infra['systemd_active']:
        need(value['phase'] in ('activation-intent','schema-prepared'),'RELEASE_SCHEMA_UNAUTHORIZED_OUTCOME')
        events=web['events'];names=[e['event'] for e in events]
        expected={'original_application_retained':True,'migration_sha256':value['identity']['binding']['migration_sha256']}
        need(names.count('schema-preparation-completed')==1 and
             next(e['details'] for e in events if e['event']=='schema-preparation-completed')==expected and
             names.count('platform-migrations-applied')==1 and next(e['details'] for e in events if e['event']=='platform-migrations-applied')=={'count':1,'pending':cfg['migration_plan']['pending']} and names.count('technical-health-passed')==1 and
             names.index('platform-migrations-applied')<names.index('schema-preparation-completed')<names.index('technical-health-passed') and
             not any(e['event'] in ('start-requested','overlay-created','shared-web-replacement-intent') for e in events),
             'RELEASE_SCHEMA_OUTCOME_UNVERIFIED')
        need(not any(e['event']=='start-requested' for e in infra['events']),'RELEASE_SCHEMA_RUNNER_REPLACEMENT')
        if value['phase']!='schema-prepared':build.atomic_receipt(state/(cfg['release']+'.schema-preparation.json'),{**value,'phase':'schema-prepared'})
        print('RELEASE_SCHEMA_PREPARATION=PASS\nORIGINAL_APPLICATION_RETAINED=YES\nCANDIDATE_SERVICES_ACTIVATED=NO\nCOMBINED_RELEASE_ACTIVATION_REQUIRED=YES')
    elif wait:need(False,'RELEASE_SCHEMA_OUTCOME_UNVERIFIED')


def apply_schema_only(c,state,engine,m,observed,*,discover=discover_policy,dispatch=None,monitor=schema_status):
    import application_update as app
    import application_update_activation as act
    import release_stage_hosted as staging
    import release_bind_hosted as coordinator
    if dispatch is None:dispatch=app.stage_local
    cfg,request=staging.preparation_request(m,state,observed,migration_rehearsal_only=True)
    revision=cfg['release'];pins=request['prepared'];target=state/(revision+'.schema-preparation.json')
    # An interrupted schema apply (before schema-prepared) is safe to re-run:
    # the coordinator is re-bound to the current source and the approve+submit
    # is re-dispatched. A completed schema apply is never re-requested here.
    if target.exists():
        prior=json.loads(preflight.private_read(target))
        need(prior.get('schema')==1 and prior.get('phase') in ('bind-intent','bound','activation-intent'),'RELEASE_SCHEMA_ALREADY_REQUESTED_USE_STATUS_OR_WAIT')
    # The rehearsal and staged hosted image must refer to the same prepared
    # baseline; none of them authorizes activation. Only a column-adding
    # migration requires the reader-compatibility renewal contract; a pure
    # additive migration changes no existing table.
    if cfg['migration_plan'].get('added_columns'):
        contract=json.loads(preflight.private_read(state/(revision+'.renewal-redirect-contract.json')))
        result=contract['result']
        need(contract['schema']==1 and contract['activation_authorized'] is False and contract['request']==request and
             result['release']==revision and result['prepared']==pins['web'] and result['candidate_image']==cfg['app'] and
             result['added_columns']=={'BuildProject':['domainRedirects']} and result['production_mutated'] is False and
             all(build.HEX.fullmatch(result[k]) for k in ('before_sha256','after_sha256')) and result['before_sha256']!=result['after_sha256'],
             'RELEASE_SCHEMA_RENEWAL_CONTRACT_REQUIRED')
    hosted=json.loads(preflight.private_read(state/(revision+'.hosted-rehearsal-stage.json')))
    need(hosted['schema']==1 and hosted['phase']=='staged' and hosted['activation_authorized'] is False and hosted['identity']=={'release':cfg,'request':request} and
         set(hosted['result'])=={'receipt_sha256','plan_sha256','tool_sha256'} and all(build.HEX.fullmatch(x) for x in hosted['result'].values()),'RELEASE_SCHEMA_HOSTED_REHEARSAL_REQUIRED')
    prior,bundle=discover(engine,m,observed['web_baseline'])
    need(rehearsal_runtime_policy(prior['policy'],observed)==cfg['runtime_policy'] and build.sha(bundle)==cfg['runtime_policy']['hosted_renewal']['bundle_sha256'],'RELEASE_SCHEMA_POLICY_DRIFT')
    binding={'schema':1,'release':revision,'prepared':pins,'migration_sha256':act.sha(act.canonical(cfg['migration_plan'])),'phase':'schema-only'}
    act.routine_schema_binding_value(cfg,pins,binding)
    identity={'release':cfg,'binding':binding,'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':coordinator.source_pin()}
    def stable():
        need(build.remote_head(c,'main')==revision and coordinator.source_pin()==identity['source_sha256'],'RELEASE_SCHEMA_SOURCE_DRIFT')
        need(staging.preparation_request(m,state,observed,migration_rehearsal_only=True)==(cfg,request),'RELEASE_SCHEMA_PREPARATION_DRIFT')
    engine.verify_pages_cutover_local('update-bind',cfg['runtime_policy']);stable()
    value={'schema':1,'identity':identity,'phase':'bind-intent','activation_authorized':False}
    build.atomic_receipt(target,value)
    with tempfile.TemporaryDirectory(prefix='zb-schema-bind-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        previous=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            got=valid_result(dispatch(engine,m,revision,cfg['app'],None,prepare_pins=pins,migrations=cfg['migration_plan'],policy=cfg['runtime_policy'],schema_binding=binding),cfg,True)
        finally:
            if previous is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=previous
    need(got['pins']==pins,'RELEASE_SCHEMA_BIND_PIN_DRIFT');stable()
    value={**value,'phase':'bound','result':got};build.atomic_receipt(target,value)
    engine.verify_pages_cutover_local('update-activate',cfg['runtime_policy']);stable()
    value={**value,'phase':'activation-intent','activation_authorized':True};build.atomic_receipt(target,value)
    act.routine_peer_local(engine,m,cfg,pins,got['tool_sha256'],'activate')
    monitor(state,engine,m,value,wait=True)



def redirect_coordination_policy(state,observed,old,pins,policy):
    import renewal_coordinator as renewal
    import renewal_gateway_transition as gateway
    revision=observed['revision']
    contract=json.loads(preflight.private_read(state/(revision+'.renewal-redirect-contract.json')))
    result=contract['result']
    need(contract['schema']==1 and contract['activation_authorized'] is False and result['prepared']==pins['web'] and result['release']==revision and result['candidate_image']==old['app'] and result['production_mutated'] is False and result['added_columns']=={'BuildProject':['domainRedirects']},'RELEASE_REDIRECT_REVIEW_SCOPE')
    need(all(build.HEX.fullmatch(result[k]) for k in ('before_sha256','after_sha256')) and result['before_sha256']!=result['after_sha256'],'RELEASE_REDIRECT_REVIEW_PINS')
    manifest=(HERE.parent/'CONTROLLER.sha256').read_bytes()
    controller=dict((line.split('  ')[1],line.split('  ')[0]) for line in manifest.decode().splitlines())
    prior=renewal.retained_gateway_pins(policy['hosted_renewal'])
    need(set(controller)==set(prior) and {k for k in controller if controller[k]!=prior[k]}==gateway.REDIRECT_CLOSURE_DELTA,'RELEASE_REDIRECT_CONTROLLER_DELTA')
    with tempfile.TemporaryDirectory(prefix='zb-redirect-plan-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz'
        subprocess.run([sys.executable,'-B',str(HERE.parent/'package-hosting.py'),'--output',str(archive)],check=True)
        digest=build.sha(archive.read_bytes())
    return {**policy,'redirect_transition':{'controller_pins':controller,'bundle_sha256':digest,'before_sha256':result['before_sha256'],'after_sha256':result['after_sha256']}}


def prepare_after_schema(c,state,engine,m,observed,*,discover=discover_policy,dispatch=None,read_status=None,redirect_coordination=False):
    """Prepare app and Runner from the completed schema phase, never activate."""
    import application_update as app
    import application_update_activation as act
    import release_bind_hosted as coordinator
    if dispatch is None:dispatch=app.stage_local
    if read_status is None:read_status=coordinator.read_transaction_status
    plan=validate_migration_rehearsal_observation(observed)
    revision=observed['revision'];source=state/(revision+'.schema-preparation.json')
    raw=preflight.private_read(source);completed=json.loads(raw)
    old,pins,tool,scope=schema_scope(m,completed)
    need(completed['phase']=='schema-prepared' and old['release']==revision and
         old['migration_plan']==plan and old['app']==observed['images']['app_image'],'RELEASE_POST_SCHEMA_COMPLETION_REQUIRED')
    # Prove both immutable remote journals again. A local phase string is not
    # sufficient, and the original service images must still be running.
    proof={role:read_status(engine,m,scope,tool,role) for role in ('infra','web')}
    need(proof['infra']['status']=='opened' and proof['web']['status']=='passed' and
         not any(row['systemd_active'] for row in proof.values()),'RELEASE_POST_SCHEMA_REMOTE_NOT_COMPLETED')
    schema_status(state,engine,m,completed,read_status=lambda e,m,s,t,r:proof[r])
    need(preflight.private_read(source)==raw,'RELEASE_POST_SCHEMA_RECEIPT_DRIFT')
    prior,bundle=discover(engine,m,observed['web_baseline'])
    policy=application_policy(prior['policy'])
    need(policy==old['runtime_policy'] and build.sha(bundle)==policy['hosted_renewal']['bundle_sha256'],'RELEASE_POST_SCHEMA_POLICY_DRIFT')
    if prior['policy'].get('cloudflare_pages_runner'):policy['cloudflare_pages_runner']=True
    if prior['policy'].get('preview_budget'):policy['preview_budget']=prior['policy']['preview_budget']
    if prior['policy'].get('renderer_image'):policy['renderer_image']=copy.deepcopy(prior['policy']['renderer_image'])
    if redirect_coordination:
        previous_raw=preflight.private_read(state/(revision+'.post-schema-preparation.json'))
        prior_receipt=json.loads(previous_raw)
        previous_cfg=app.stage_arguments(revision,observed['images']['app_image'],observed['images']['runner_image'],policy=policy,post_schema=plan)
        need(prior_receipt['schema']==1 and prior_receipt['phase']=='prepared' and prior_receipt['activation_authorized'] is False and prior_receipt['release']==previous_cfg and prior_receipt['identity']['schema_receipt_sha256']==build.sha(raw) and prior_receipt['identity']['build_receipt_sha256']==observed['build_receipt_sha256'],'RELEASE_REDIRECT_POST_SCHEMA_PREPARATION_REQUIRED')
        valid_result(prior_receipt['prepared'],previous_cfg,True)
        policy=redirect_coordination_policy(state,observed,old,pins,policy)
    cfg=app.stage_arguments(revision,observed['images']['app_image'],observed['images']['runner_image'],
                            policy=policy,post_schema=plan)
    target=state/(revision+('.redirect-coordination-preparation.json' if redirect_coordination else '.post-schema-preparation.json'))
    identity={'revision':revision,'schema_receipt_sha256':build.sha(raw),'build_receipt_sha256':observed['build_receipt_sha256'],
              'manifest_sha256':act.sha(act.canonical(m)),'source_sha256':coordinator.source_pin(),
              'web_baseline':observed['web_baseline'],'images':observed['images']}
    if redirect_coordination:identity['previous_preparation_sha256']=build.sha(previous_raw)
    previous=json.loads(preflight.private_read(target)) if target.exists() else None
    if previous:
        need(previous['identity']==identity and previous['release']==cfg and previous['activation_authorized'] is False and
             previous['phase'] in ('staged','prepared'),'RELEASE_POST_SCHEMA_PREPARATION_REVIEW_REQUIRED')
        if previous['phase']=='prepared':
            valid_result(previous['prepared'],cfg,True)
            print('RELEASE_POST_SCHEMA_ALREADY_PREPARED=YES NOT_BINDABLE=YES')
            return previous
    def stable():
        need(build.remote_head(c,'main')==revision and preflight.private_read(source)==raw and
             coordinator.source_pin()==identity['source_sha256'],'RELEASE_POST_SCHEMA_SOURCE_DRIFT')
        if redirect_coordination:need(preflight.private_read(state/(revision+'.post-schema-preparation.json'))==previous_raw,'RELEASE_REDIRECT_PREPARATION_DRIFT')
    def save(phase,**extra):
        result={'schema':1,'identity':identity,'release':cfg,'phase':phase,'activation_authorized':False,**extra}
        build.atomic_receipt(target,result);return result
    with tempfile.TemporaryDirectory(prefix='zb-post-schema-') as tmp:
        archive=Path(tmp)/'hosting.tar.gz';archive.write_bytes(bundle);archive.chmod(0o600)
        prior_env=os.environ.get(app.RETAINED_BUNDLE_ENV)
        try:
            os.environ[app.RETAINED_BUNDLE_ENV]=str(archive)
            app.reviewed_hosting_bundle(HERE.parent,None,policy['hosted_renewal'])
            if previous:staged=valid_result(previous['stage'],cfg,False)
            else:
                engine.verify_pages_cutover_local('update-stage',policy);stable();save('stage-intent')
                staged=valid_result(dispatch(engine,m,revision,cfg['app'],cfg['runner'],policy=policy,post_schema=plan),cfg,False)
                save('staged',stage=staged)
            engine.verify_pages_cutover_local('update-prepare',policy);stable();save('prepare-intent',stage=staged)
            prepared=valid_result(dispatch(engine,m,revision,cfg['app'],cfg['runner'],stage_pins=staged['pins'],policy=policy,post_schema=plan),cfg,True)
            stable();value=save('prepared',stage=staged,prepared=prepared)
        finally:
            if prior_env is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=prior_env
    print('RELEASE_REDIRECT_COORDINATION_PREPARATION=PASS NOT_BINDABLE=YES' if redirect_coordination else 'RELEASE_POST_SCHEMA_PREPARATION=PASS NOT_BINDABLE=YES')
    print('RELEASE_POST_SCHEMA_PREPARATION_RECEIPT='+str(target))
    print('APP_RUNNER_PREPARED=YES MIGRATION_REPLAY=NO ACTIVATION_REQUESTED=NO')
    print('REDIRECT_GATEWAY_RENEWAL_AND_REMAINING_IMAGES_COORDINATION_REQUIRED=YES')
    return value


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--reconcile-v15-3-baseline',action='store_true',help='record exact reviewed historical manual-baseline supersession; no service mutation or activation')
    mode.add_argument('--migration-rehearsal-only',action='store_true',help='use the retained policy for isolated redirect migration rehearsal, never a combined binding')
    mode.add_argument('--review-redirect-contract-only',action='store_true',help='compare retained and candidate renewal image ACL contracts without writes')
    mode.add_argument('--apply-schema-only',action='store_true',help='apply the reviewed additive migration and reopen the original services')
    mode.add_argument('--schema-only-status',action='store_true')
    mode.add_argument('--schema-only-wait',action='store_true')
    mode.add_argument('--redirect-coordination-prepare-only',action='store_true',help='verify the exact gateway and restricted renewal transition, without activation')
    mode.add_argument('--post-schema-prepare-only',action='store_true',help='verify applied schema and prepare application and Runner without activation')
    parser.add_argument('--confirm-maintenance',action='store_true')
    parser.add_argument('--accept-no-auto-rollback',action='store_true')
    args=parser.parse_args()
    need(args.apply_schema_only==args.confirm_maintenance==args.accept_no_auto_rollback,'RELEASE_SCHEMA_MAINTENANCE_AUTHORIZATION')
    import deploy as engine
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4]==root,'RELEASE_PREPARE_WRONG_REPOSITORY')
    c=build.Commands(root);git_dir=Path(c.git('rev-parse','--git-common-dir'))
    if not git_dir.is_absolute():git_dir=root/git_dir
    state=git_dir.resolve()/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink() and state.stat().st_uid==os.getuid() and not state.stat().st_mode&0o077,'RELEASE_PREPARE_RECEIPT_DIRECTORY')
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        m=engine.manifest(HERE/'release-v1.json')
        if args.reconcile_v15_3_baseline:
            need(c.git('branch','--show-current')=='main' and not c.git('status','--porcelain') and c.git('rev-parse','HEAD')==build.remote_head(c,'main'),'RECONCILIATION_CLEAN_MAIN_REQUIRED')
            return reconcile_v15_3_baseline(engine,m)
        if args.schema_only_status or args.schema_only_wait:
            need(c.git('branch','--show-current')=='main','RELEASE_SCHEMA_BRANCH')
            revision=c.git('rev-parse','HEAD');need(build.SHA.fullmatch(revision),'RELEASE_SCHEMA_REVISION')
            value=json.loads(preflight.private_read(state/(revision+'.schema-preparation.json')))
            need(value['identity']['release']['release']==revision,'RELEASE_SCHEMA_REVISION')
            schema_status(state,engine,m,value,wait=args.schema_only_wait);return
        observed=preflight.review_release(c,state)
        if args.redirect_coordination_prepare_only:prepare_after_schema(c,state,engine,m,observed,redirect_coordination=True)
        elif args.post_schema_prepare_only:prepare_after_schema(c,state,engine,m,observed)
        elif args.apply_schema_only:apply_schema_only(c,state,engine,m,observed)
        elif args.review_redirect_contract_only:review_redirect_contract(c,state,engine,m,observed)
        else:prepare(c,state,engine,m,observed,migration_rehearsal_only=args.migration_rehearsal_only)


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,KeyError,ValueError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_PREPARE_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
