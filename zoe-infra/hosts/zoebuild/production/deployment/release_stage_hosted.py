#!/usr/bin/env python3
"""Stage the verified hosted-runtime candidate and pin an occupied rollout.
Never bind or activate an application-only preparation as a combined release.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

import release_build as build
import release_preflight as preflight
import release_prepare as preparation

HERE=Path(__file__).resolve().parent
need=build.need


def preparation_request(m,state,observed,*,migration_rehearsal_only=False):
    import activation as a
    import application_update as app
    import hosting_upgrade as hosting
    if migration_rehearsal_only:
        plan=preparation.validate_migration_rehearsal_observation(observed)
    else:
        preparation.validate_observation(observed)
        plan=None
    revision=observed['revision']
    raw=preflight.private_read(state/(revision+('.migration-rehearsal.json' if migration_rehearsal_only else '.preparation.json')))
    receipt=json.loads(raw)
    need(set(receipt)=={'schema','phase','identity','release','activation_authorized','stage','prepared'} and receipt['schema']==1 and receipt['phase']=='prepared' and receipt['activation_authorized'] is False,'HOSTED_STAGE_APP_PREPARATION_REQUIRED')
    cfg=receipt['release'];identity=receipt['identity']
    need(cfg==app.stage_arguments(revision,observed['images']['app_image'],None,migrations=plan,policy=cfg['runtime_policy']),'HOSTED_STAGE_APP_PREPARATION_SCOPE')
    need(all(identity[k]==observed[k] for k in ('revision','build_receipt_sha256','web_baseline','hosting_rollout')) and identity['manifest_sha256']==a.sha(a.canonical(m)) and identity['configuration_sha256']==a.sha(a.canonical(cfg)),'HOSTED_STAGE_APP_PREPARATION_DRIFT')
    preparation.valid_result(receipt['stage'],cfg,False)
    prepared=preparation.valid_result(receipt['prepared'],cfg,True)
    request={'image':observed['images']['hosted_runtime_image'],'review':observed['hosting_rollout'],'prepared':prepared['pins'],'preparation_sha256':build.sha(raw),'build_receipt_sha256':observed['build_receipt_sha256']}
    if migration_rehearsal_only:request['migration_rehearsal_only']=True
    hosting.validate_static_stage_request(cfg,request,allow_rehearsal=migration_rehearsal_only)
    return cfg,request


def confirmed_stage(m,state,observed):
    """Read the previous successful local receipt without restaging it."""
    cfg,request=preparation_request(m,state,observed)
    target=state/(cfg['release']+'.hosted-stage.json')
    receipt=json.loads(preflight.private_read(target))
    need(set(receipt)=={'schema','phase','identity','activation_authorized','result'} and receipt['schema']==1 and receipt['phase']=='staged' and receipt['activation_authorized'] is False and receipt['identity']=={'release':cfg,'request':request},'HOSTED_STAGE_CONFIRMED_RECEIPT_REQUIRED')
    result=receipt['result']
    need(isinstance(result,dict) and set(result)=={'receipt_sha256','plan_sha256','tool_sha256'} and all(isinstance(v,str) and build.HEX.fullmatch(v) for v in result.values()),'HOSTED_STAGE_REMOTE_RECEIPT')
    return cfg,request,result


def stage(c,state,engine,m,observed,*,dispatch=None,migration_rehearsal_only=False):
    import application_update as app
    cfg,request=preparation_request(m,state,observed,migration_rehearsal_only=migration_rehearsal_only)
    if dispatch is None:dispatch=app.stage_local
    revision=cfg['release']
    target=state/(revision+('.hosted-rehearsal-stage.json' if migration_rehearsal_only else '.hosted-stage.json'))
    preparation_path=state/(revision+('.migration-rehearsal.json' if migration_rehearsal_only else '.preparation.json'))
    identity={'release':cfg,'request':request}
    existing=json.loads(preflight.private_read(target)) if target.exists() else None
    if existing:
        need(existing.get('schema')==1 and existing.get('identity')==identity and existing.get('activation_authorized') is False and existing['phase'] in ('stage-intent','staged'),'HOSTED_STAGE_LOCAL_RECEIPT_DRIFT')
    def save(phase,**extra):
        value={'schema':1,'phase':phase,'identity':identity,'activation_authorized':False,**extra}
        build.atomic_receipt(target,value)
        return value
    need(build.remote_head(c,'main')==revision,'HOSTED_STAGE_MAIN_DRIFT')
    if not existing:save('stage-intent')
    # Only image caching and content-addressed, immutable plan creation
    # are replayable. Recheck the retained baseline even after prior success.
    # No coordinator submit or customer mutation is reachable here.
    extra={'migrations':cfg['migration_plan']} if migration_rehearsal_only else {}
    result=dispatch(engine,m,revision,cfg['app'],None,policy=cfg['runtime_policy'],static_runtime=request,**extra)
    need(isinstance(result,dict) and set(result)=={'receipt_sha256','plan_sha256','tool_sha256'} and all(isinstance(x,str) and build.HEX.fullmatch(x) for x in result.values()),'HOSTED_STAGE_REMOTE_RECEIPT')
    need(build.remote_head(c,'main')==revision,'HOSTED_STAGE_MAIN_DRIFT')
    need(build.sha(preflight.private_read(preparation_path))==request['preparation_sha256'],'HOSTED_STAGE_APP_PREPARATION_DRIFT')
    if existing and existing['phase']=='staged':
        prior=existing.get('result')
        if prior!=result:
            changed=sorted(k for k in set(prior)|set(result) if prior.get(k)!=result.get(k))
            need(changed==['receipt_sha256','tool_sha256'] and prior.get('plan_sha256')==result.get('plan_sha256'),'HOSTED_STAGE_RECORDED_PLAN_DRIFT')
            # Tooling-only drift: the content-addressed rollout plan and pinned
            # retained snapshot are unchanged; only the tool fingerprint moved
            # after a source correction. Preserve the old root-owned proof and
            # accept the freshly recomputed receipt.
            folder=Path(tempfile.mkdtemp(prefix='hosted-stage-history-',dir=state))
            os.rename(target,folder/target.name)
            for q in (folder,state):
                fd=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
                try:os.fsync(fd)
                finally:os.close(fd)
            print('HOSTED_STAGE_TOOL_DRIFT_ARCHIVED='+str(folder/target.name),flush=True)
    value=save('staged',result=result)
    print('HOSTED_RUNTIME_REHEARSAL_STAGED=YES NOT_BINDABLE=YES' if migration_rehearsal_only else 'HOSTED_RUNTIME_STAGED=YES')
    print('HOSTED_RUNTIME_ROLLOUT_PLAN_SHA256='+result['plan_sha256'])
    print('RELEASE_HOSTED_STAGE_RECEIPT='+str(target))
    print('COORDINATOR_BOUND=NO\nPRODUCTION_ACTIVATION_REQUESTED=NO')
    return value


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--migration-rehearsal-only',action='store_true')
    args=parser.parse_args()
    import deploy as engine
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],text=True).strip()).resolve()
    need(HERE.parents[4]==root,'HOSTED_STAGE_WRONG_REPOSITORY')
    c=build.Commands(root);git_dir=Path(c.git('rev-parse','--git-common-dir'))
    if not git_dir.is_absolute():git_dir=root/git_dir
    state=git_dir.resolve()/'zoebuild-release-build'
    need(state.is_dir() and not state.is_symlink() and state.stat().st_uid==os.getuid() and not state.stat().st_mode&0o077,'HOSTED_STAGE_RECEIPT_DIRECTORY')
    with (state/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        observed=preflight.review_release(c,state)
        m=engine.manifest(HERE/'release-v1.json')
        preparation.prepare(c,state,engine,m,observed,migration_rehearsal_only=args.migration_rehearsal_only)
        stage(c,state,engine,m,observed,migration_rehearsal_only=args.migration_rehearsal_only)


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,KeyError,ValueError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_HOSTED_STAGE_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
