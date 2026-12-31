#!/usr/bin/env python3
"""Plan or explicitly execute an independent, already fence-capable Learning release.
No first transition, build, migration, Judge0 or runtime image modification.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

import release_build as release
import release_operator_common as common
from release_operator_common import digest, confirmed_job, need
import learning_release as learning

DEPLOYMENT=common.DEPLOYMENT
REPO=learning.REPO
WORKFLOW=release.WORKFLOW
NAME=learning.NAME
OPERATOR_PATHS={str(DEPLOYMENT/x) for x in ('learning_release.py','learning_release_test.py','learning_release_operator.py','learning_release_operator_test.py','release_operator_common.py','payment_release_operator.py')}
OPERATOR_PATHS|={'zoe-infra/production/HOUSEKEEPER.md','zoe-infra/production/install-housekeeper.sh','zoe-infra/hosts/runner/README.md'}


def published_digest(logs,revision):
    """Bind the tested push, not merely today's registry tag resolution."""
    need(release.SHA.fullmatch(revision),'LEARNING_CI_IDENTITY')
    disk=[];pins=[]
    for line in logs.decode('utf-8').splitlines():
        fields=line.split('\t',2)
        if len(fields)!=3 or fields[0]!='runner':continue
        m=re.fullmatch(r'\d{4}-\d\d-\d\dT\S+Z (.*)',fields[2])
        if not m:continue
        value=m.group(1)
        if fields[1]==release.RUNNER_DISK_STEP and value.startswith('LINUX_DISK_ACCOUNTING='):
            disk.append(value)
        if fields[1]==release.RUNNER_PUBLISH_STEP:
            push=re.fullmatch(r'sha-'+revision+r': digest: (sha256:[a-f0-9]{64}) size: [1-9][0-9]*',value)
            if push:pins.append(push.group(1))
    need(disk==['LINUX_DISK_ACCOUNTING=11/11_PASS'] and len(pins)==1,'LEARNING_CI_PUBLICATION_EVIDENCE')
    return REPO+'@'+pins[0]


def confirm_candidate(c,revision,rid):
    build,logs=confirmed_job(c,revision,rid,WORKFLOW,'runner',('Verify committed source','Build Runner once for Linux acceptance',release.RUNNER_DISK_STEP,release.RUNNER_PUBLISH_STEP),
        siblings={'selection':('success',('Validate image selection',)),'images':('skipped',()),'hosted-runtime':('skipped',())},aliases={release.HOSTED_RUNTIME_JOB:'hosted-runtime'},prefix='LEARNING')
    image=published_digest(logs,revision);pin=image.split('@')[1]
    for ref in (image,REPO+':sha-'+revision):
        raw=c.run(['docker','buildx','imagetools','inspect',ref],capture=True).decode()
        need(re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$',raw,re.M)==[pin],'LEARNING_CI_REGISTRY_DRIFT')
    return dict(revision=revision,image=image,build=build,activation_authorized=False)


def source_review(c,revision,plan):
    old=plan['baseline'][NAME]['revision']
    need(release.SHA.fullmatch(old) and old!=revision,'LEARNING_SOURCE_FORWARD_REQUIRED')
    c.run(['git','merge-base','--is-ancestor',old,revision])
    paths=c.paths('diff','--name-only','--no-renames','-z',old,revision)-OPERATOR_PATHS
    # No changes to the workflow, shared packages, lockfile, gateway, runtime
    # images or infrastructure configuration. A common Runner binary can be
    # published without replacing the retained Build Runner consumer.
    need(bool(paths) and all(v.startswith('apps/runner/') for v in paths),'LEARNING_INDEPENDENT_SOURCE_SCOPE')
    return {'previous_revision':old,'source_paths':sorted(paths)}


def code_pins(root=None):
    return common.code_pins(root,product_modules=('learning_release.py','learning_release_operator.py'))


def code_pins_installed():return code_pins()


REMOTE=common.remote_source('learning_release_operator','LEARNING')


def send(deploy,manifest,mode,request):
    return common.send(deploy,manifest,'infra',REMOTE,mode,request)


def parse_result(raw,prefix):return common.parse_result(raw,prefix,product='LEARNING')


def validate_scope(plan,receipt):
    need(release.SHA.fullmatch(receipt['revision']) and re.fullmatch(re.escape(REPO)+r'@sha256:[a-f0-9]{64}',receipt['image'])
         and receipt['activation_authorized'] is False and plan['revision']==receipt['revision'] and
         plan['targets']==[[NAME,learning.PROJECT,'runner',receipt['image'],REPO]] and set(plan['baseline'])=={NAME},'LEARNING_HOST_PLAN_SCOPE')


def validate_envelope(envelope,approval,host,pins):
    need(set(envelope)=={'schema','host','code','build','source','plan','plan_sha256'} and envelope['schema']==1
         and envelope['host']==host and envelope['code']==pins and digest(envelope)==approval
         and envelope['plan_sha256']==digest(envelope['plan']),'LEARNING_EXACT_PLAN_APPROVAL_REQUIRED')
    validate_scope(envelope['plan'],envelope['build'])


def host_entry(host,mode,req):
    import housekeeper as hk
    h=hk.engine
    need(req['code']==code_pins_installed(),'LEARNING_HOST_CODE_DRIFT')
    fd=h.acquire_deployment_lock(h.BASE)
    try:
        role,observed,config=hk.admission_context()
        need(role=='infra' and observed==host,'LEARNING_HOST_SCOPE')
        if mode=='plan':
            need(set(req)=={'code','revision','reference'} and release.SHA.fullmatch(req['revision'])
                 and re.fullmatch(re.escape(REPO)+r'@sha256:[a-f0-9]{64}',req['reference']),'LEARNING_PLAN_REQUEST')
            plan=learning.review_plan(hk,h.BASE,role,host,config,req['revision'],req['reference'],h.D)
            validate_scope(plan,dict(revision=req['revision'],image=req['reference'],activation_authorized=False))
            print('LEARNING_RELEASE_PLAN_JSON='+json.dumps(plan,sort_keys=True,separators=(',',':')),flush=True)
            return
        need(mode=='execute' and set(req)=={'code','envelope','approval'},'LEARNING_EXECUTE_REQUEST')
        envelope=req['envelope'];validate_envelope(envelope,req['approval'],host,req['code']);plan=envelope['plan']
        need(plan['config_sha256']==h.digest(config),'LEARNING_RELEASE_CONFIG_DRIFT')
        # The owning writer rechecks its exact projection under this same lock
        # before reserving, or binds an existing reservation/journal on retry.
        outcome=learning.activate_locked(hk,h.BASE,role,host,config,plan,envelope['plan_sha256'],h.D)
        need(outcome in ('complete','historical-complete'),'LEARNING_HOST_OUTCOME')
        print('LEARNING_RELEASE_OUTCOME='+outcome,flush=True)
    finally:os.close(fd)


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('mode',choices=('plan','execute'));p.add_argument('--plan-file',type=Path,required=True)
    p.add_argument('--build-run-id');p.add_argument('--approve');p.add_argument('--repo',type=Path,default=Path.cwd())
    a=p.parse_args();root=Path(release.Commands(a.repo.resolve()).git('rev-parse','--show-toplevel'));c=release.Commands(root)
    import deploy
    release.check_origin(c);need(c.git('branch','--show-current')=='main' and not c.git('status','--porcelain'),'LEARNING_CLEAN_MAIN_REQUIRED')
    rev=c.git('rev-parse','HEAD');need(release.SHA.fullmatch(rev) and release.remote_head(c,'main')==rev,'LEARNING_REMOTE_MAIN_REQUIRED');pins=code_pins(root)
    manifest=deploy.manifest(root/DEPLOYMENT/'release-v1.json');host=manifest['HOSTS']['infra'][1]
    def unchanged():
        need(c.git('rev-parse','HEAD')==rev and c.git('branch','--show-current')=='main' and not c.git('status','--porcelain')
             and release.remote_head(c,'main')==rev and code_pins(root)==pins,'LEARNING_LOCAL_SOURCE_DRIFT')
    if a.mode=='plan':
        need(a.approve is None and isinstance(a.build_run_id,str) and release.RUN.fullmatch(a.build_run_id)
             and not os.path.lexists(a.plan_file),'LEARNING_PLAN_ARGUMENTS')
        receipt=confirm_candidate(c,rev,a.build_run_id)
        raw=send(deploy,manifest,'plan',dict(code=pins,revision=rev,reference=receipt['image']))
        plan=json.loads(parse_result(raw,'LEARNING_RELEASE_PLAN_JSON='));validate_scope(plan,receipt)
        proof=source_review(c,rev,plan);unchanged()
        envelope=dict(schema=1,host=host,code=pins,build=receipt,source=proof,plan=plan,plan_sha256=digest(plan))
        common.save_plan(a.plan_file,envelope)
        print('LEARNING_RELEASE_APPROVAL_SHA='+digest(envelope));print('LEARNING_RELEASE_PLAN=PASS PRODUCTION_ACTIVATION=NOT_PERFORMED');return
    need(a.build_run_id is None and a.approve and release.HEX.fullmatch(a.approve),'LEARNING_EXECUTE_ARGUMENTS')
    envelope=json.loads(a.plan_file.read_bytes());validate_envelope(envelope,a.approve,host,pins)
    plan=envelope['plan'];receipt=envelope['build'];need(receipt['revision']==rev,'LEARNING_EXACT_PLAN_APPROVAL_REQUIRED')
    need(source_review(c,rev,plan)==envelope['source'] and confirm_candidate(c,rev,receipt['build']['run_id'])==receipt,'LEARNING_RELEASE_EVIDENCE_DRIFT')
    unchanged()
    raw=send(deploy,manifest,'execute',dict(code=pins,envelope=envelope,approval=a.approve))
    outcome=parse_result(raw,'LEARNING_RELEASE_OUTCOME=');need(outcome in ('complete','historical-complete'),'LEARNING_HOST_OUTCOME')
    print('LEARNING_RELEASE_OUTCOME='+outcome)


if __name__=='__main__':
    try:main()
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('LEARNING_RELEASE_BLOCKED='+type(e).__name__,file=sys.stderr)
        if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)):print(str(e),file=sys.stderr)
        sys.exit(1)
