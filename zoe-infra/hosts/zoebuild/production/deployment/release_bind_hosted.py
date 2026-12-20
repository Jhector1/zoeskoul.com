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


def binding_scope(m,value):
    import application_update_activation as act
    cfg=value['identity']['release'];binding=value['identity']['binding'];pins=value['result']['pins'];tool=value['result']['tool_sha256']
    need(value['schema']==1 and value['identity']['manifest_sha256']==act.sha(act.canonical(m)) and value['phase'] in ('bound','activation-intent','deployed'),'RELEASE_BOUND_SCOPE')
    need(value['activation_authorized'] is (value['phase']!='bound'),'RELEASE_BOUND_AUTHORIZATION')
    act.routine_hosted_binding_value(cfg,pins,binding)
    preparation.valid_result(value['result'],cfg,True)
    act.routine_scope(m,cfg,pins,tool)
    return cfg,pins,tool


def activate(c,state,engine,m,value):
    import application_update_activation as act
    cfg,pins,tool=binding_scope(m,value);revision=cfg['release'];target=state/(revision+'.hosted-bind.json')
    need(value['phase']=='bound' and json.loads(preflight.private_read(target))==value and build.remote_head(c,'main')==revision and source_pin()==value['identity']['source_sha256'],'RELEASE_ACTIVATION_SCOPE')
    engine.verify_pages_cutover_local('update-activate',cfg['runtime_policy'])
    need(build.remote_head(c,'main')==revision and source_pin()==value['identity']['source_sha256'],'RELEASE_ACTIVATION_DRIFT')
    # Persist before either host can authorize. A disconnected submit must
    # never be retried blindly; --wait or --status are read-only reattachment.
    intent={**value,'phase':'activation-intent','activation_authorized':True}
    build.atomic_receipt(target,intent)
    act.routine_peer_local(engine,m,cfg,pins,tool,'activate')
    wait(state,engine,m,intent)


def read_transaction_status(engine,m,scope,tool,role):
    import application_update_activation as act
    path=act.BASE/'runs'/scope['run_id']/('routine-code-'+tool)/'application_update_activation.py'
    cmd='sudo /usr/bin/python3 -I -B '+shlex.quote(str(path))+' transaction-status'
    raw=engine.status_ssh(m,role,cmd,capture=True)
    need(isinstance(raw,bytes) and len(raw)<=1048576,'RELEASE_RESUME_STATUS_SIZE')
    rows=[json.loads(line) for line in raw.decode().splitlines() if line.strip().startswith('{')]
    need(len(rows)==1,'RELEASE_RESUME_STATUS_FRAME')
    row=rows[0]
    need(row['schema']==1 and row['scope']==scope and row['role']==role and type(row['systemd_active']) is bool and isinstance(row['events'],list),'RELEASE_RESUME_STATUS_SCOPE')
    return row


def resume_before_maintenance(c,state,engine,m,value,*,read_status=read_transaction_status):
    """A fresh operator-authorized submit only after proven zero maintenance.
    The installed coordinator independently rechecks both hosts at submission,
    retains the aborted journal and refuses any ambiguous mutation outcome.
    """
    import application_update_activation as act
    cfg,pins,tool=binding_scope(m,value);revision=cfg['release']
    target=state/(revision+'.hosted-bind.json')
    need(value['phase']=='activation-intent' and json.loads(preflight.private_read(target))==value and build.remote_head(c,'main')==revision and source_pin()==value['identity']['source_sha256'],'RELEASE_RESUME_SCOPE')
    scope=act.routine_scope(m,cfg,pins,tool)
    infra=read_status(engine,m,scope,tool,'infra')
    web=read_status(engine,m,scope,tool,'web')
    need(infra['status']=='new' and infra['systemd_active'] is False and not infra['events'],'RELEASE_RESUME_INFRA_NOT_NEW')
    need(web['status']=='aborted-before-maintenance' and web['systemd_active'] is False and not web['events'] and web.get('phase')=='deploy' and web.get('prior')=='new' and web.get('error') in ('ROUTINE_INFRA_BUSY','ROUTINE_WEB_BUSY'),'RELEASE_RESUME_WEB_NOT_SAFE')
    print('RELEASE_RESUME_BEFORE_MAINTENANCE=VERIFIED',flush=True)
    # Recheck current live peer and canary; no staging, approval reset or
    # journal edits on the laptop. The installed submit checks readiness again.
    engine.verify_pages_cutover_local('update-activate',cfg['runtime_policy'])
    act.routine_peer_local(engine,m,cfg,pins,tool,'status')
    need(build.remote_head(c,'main')==revision and source_pin()==value['identity']['source_sha256'] and json.loads(preflight.private_read(target))==value,'RELEASE_RESUME_DRIFT')
    # Existing transaction approves both roles idempotently and archives its
    # exact prior aborted journal only upon a proven safe retry.
    act.routine_peer_local(engine,m,cfg,pins,tool,'activate')
    wait(state,engine,m,value)


def wait(state,engine,m,value):
    cfg,pins,tool=binding_scope(m,value)
    need(value['phase'] in ('activation-intent','deployed'),'RELEASE_ACTIVATION_NOT_REQUESTED')
    need(engine.routine_wait_local(m,cfg,pins,tool,expected='deploy')=='deployed','RELEASE_MONITOR_UNCONFIRMED')
    build.atomic_receipt(state/(cfg['release']+'.hosted-bind.json'),{**value,'phase':'deployed'})
    print('COMBINED_RELEASE_ACTIVATED=PASS\nCUSTOMER_ACCEPTANCE_TESTS_REQUIRED=YES\nIMAGE_PRUNE_REQUESTED=NO')


def main():
    p=argparse.ArgumentParser(description=__doc__)
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--activate',action='store_true');mode.add_argument('--status',action='store_true');mode.add_argument('--wait',action='store_true');mode.add_argument('--resume-before-maintenance',action='store_true')
    p.add_argument('--accept-no-auto-rollback',action='store_true')
    n=p.parse_args();need((n.activate or n.resume_before_maintenance)==n.accept_no_auto_rollback,'RELEASE_EXPLICIT_MAINTENANCE_AUTHORIZATION')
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
        if n.status or n.wait or n.resume_before_maintenance:
            value=json.loads(preflight.private_read(target));cfg,pins,tool=binding_scope(m,value)
            need(cfg['release']==revision,'RELEASE_BIND_REVISION')
            if n.status:act.routine_peer_local(engine,m,cfg,pins,tool,'transaction-status')
            elif n.resume_before_maintenance:resume_before_maintenance(c,state,engine,m,value)
            else:wait(state,engine,m,value)
            return
        if target.exists():
            value=json.loads(preflight.private_read(target))
            need(value['phase'] in ('bind-intent','bound'),'RELEASE_ACTIVATION_ALREADY_REQUESTED_USE_STATUS_OR_WAIT')
        observed=preflight.review_release(c,state)
        value=bind(c,state,engine,m,observed)
        print('COORDINATOR_BOUND=YES\nRELEASE_HOSTED_BIND_RECEIPT='+str(target))
        if n.activate:activate(c,state,engine,m,value)
        else:print('PRODUCTION_ACTIVATION_REQUESTED=NO')


if __name__=='__main__':
    os.umask(0o077)
    try:main()
    except (RuntimeError,OSError,KeyError,ValueError,TypeError,subprocess.SubprocessError) as exc:
        print('RELEASE_HOSTED_BIND_BLOCKED='+(str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__),file=sys.stderr)
        sys.exit(1)
