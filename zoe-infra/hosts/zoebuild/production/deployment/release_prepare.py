#!/usr/bin/env python3
"""Automatically stage and prepare the immutable app; no binding or activation."""
import argparse
import base64
import contextlib
import copy
import fcntl
import json
import os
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
            raw=engine.status_ssh(m,role,command,capture=True)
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


def application_policy(prior):
    import activation as a
    prior=a.runtime_policy(copy.deepcopy(prior))
    # This release is app-only at the existing platform coordinator. Keep
    # paired custom-domain ownership and do not reapply earlier billing,
    # shared-Web, signer, Runner, or first-enrollment transitions.
    need(prior.get('custom_domains') is True and prior.get('hosted_renewal',{}).get('paired_domains') is True,
         'RELEASE_PREPARE_RETAINED_PAIRED_POLICY_REQUIRED')
    p=copy.deepcopy(prior)
    signer=p.pop('ingress_signer_image',None) or p.get('retained_ingress_signer_image')
    need(signer is not None,'RELEASE_PREPARE_RETAINED_SIGNER_REQUIRED')
    p['retained_ingress_signer_image']=signer
    for key in ('shared_web','preview_budget','cloudflare_pages_runner','ingress_maintenance_progress'):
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


def prepare(c,state,engine,m,observed,*,discover=discover_policy,stage=None):
    import application_update as app
    import activation as a
    import renewal_coordinator as renewal
    validate_observation(observed)
    if stage is None:stage=app.stage_local
    prior,bundle=discover(engine,m,observed['web_baseline'])
    policy=application_policy(prior['policy'])
    need(build.sha(renewal.source_profile())==policy['hosted_renewal']['compose_sha256'],'RELEASE_PREPARE_RENEWAL_COMPOSE_DRIFT')
    revision=observed['revision'];image=observed['images']['app_image']
    cfg=app.stage_arguments(revision,image,None,policy=policy)
    identity={'revision':revision,'build_receipt_sha256':observed['build_receipt_sha256'],
              'web_baseline':observed['web_baseline'],'hosting_rollout':observed['hosting_rollout'],
              'prior_scope':prior['scope'],'bundle_sha256':prior['bundle_sha256'],
              'manifest_sha256':a.sha(a.canonical(m)),'configuration_sha256':a.sha(a.canonical(cfg))}
    target=state/(revision+'.preparation.json')
    existing=json.loads(preflight.private_read(target)) if target.exists() else None
    if existing:
        need(existing.get('identity')==identity and existing.get('activation_authorized') is False,'RELEASE_PREPARE_RECEIPT_DRIFT')
        need(existing.get('phase') in ('staged','prepared'),'RELEASE_PREPARE_UNCONFIRMED_REMOTE_OUTCOME')
        if existing['phase']=='prepared':
            print('RELEASE_PREPARATION_ALREADY_RECORDED=YES LIVE_BINDING_REVIEW_REQUIRED=YES')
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
                staged=valid_result(stage(engine,m,revision,image,None,policy=policy),cfg,False)
                save('staged',stage=staged)
            engine.verify_pages_cutover_local('update-prepare',policy)
            need(build.remote_head(c,'main')==revision,'RELEASE_PREPARE_MAIN_DRIFT')
            save('prepare-intent',stage=staged)
            prepared=valid_result(stage(engine,m,revision,image,None,stage_pins=staged['pins'],policy=policy),cfg,True)
            receipt=save('prepared',stage=staged,prepared=prepared)
        finally:
            if old is None:os.environ.pop(app.RETAINED_BUNDLE_ENV,None)
            else:os.environ[app.RETAINED_BUNDLE_ENV]=old
    print('RELEASE_APPLICATION_PREPARATION=PASS')
    print('RELEASE_PREPARATION_RECEIPT='+str(target))
    print('HOSTED_RUNTIME_STAGED=NO\nCOORDINATOR_BOUND=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return receipt


def main():
    argparse.ArgumentParser(description=__doc__).parse_args()
    import deploy as engine
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4]==root,'RELEASE_PREPARE_WRONG_REPOSITORY')
    c=build.Commands(root);git_dir=Path(c.git('rev-parse','--git-common-dir'))
    if not git_dir.is_absolute():git_dir=root/git_dir
    state=git_dir.resolve()/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink() and state.stat().st_uid==os.getuid() and not state.stat().st_mode&0o077,'RELEASE_PREPARE_RECEIPT_DIRECTORY')
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        observed=preflight.review_release(c,state)
        prepare(c,state,engine,engine.manifest(HERE/'release-v1.json'),observed)


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,KeyError,ValueError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_PREPARE_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
