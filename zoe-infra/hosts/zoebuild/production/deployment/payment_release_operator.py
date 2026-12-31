#!/usr/bin/env python3
"""Manual independent Payment image release: review, approve, execute or resume.
No build, migration, authority transition or automatic production activation.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import socket
import subprocess
import sys

import release_build as release

DEPLOYMENT = Path('zoe-infra/hosts/zoebuild/production/deployment')
LIB = Path('/usr/local/lib/zoe-housekeeper')
REPO = 'ghcr.io/jhector1/zoeskoul-payment'
WORKFLOW = 'build-payment-corrective.yml'
CHECK_WORKFLOW = 'payment-candidate.yml'
STEP = 'Build and verify Payments'
NAME = 'zoeskoul-payment'
MIGRATION = '20261231120000_payment_release_fence'
# Only reviewed operator implementation files, not broad infra or app exceptions.
OPERATOR_PATHS = {str(DEPLOYMENT/x) for x in ('payment_release.py','payment_release_test.py','payment_release_operator.py','payment_release_operator_test.py')}
OPERATOR_PATHS |= {'zoe-infra/production/HOUSEKEEPER.md','zoe-infra/production/install-housekeeper.sh'}

need = release.need

def digest(value):
    return release.sha(json.dumps(value,sort_keys=True,separators=(',',':')).encode())


def confirmed_job(c, revision, rid, workflow, name, required):
    need(release.SHA.fullmatch(revision) and release.RUN.fullmatch(rid),'PAYMENT_CI_IDENTITY')
    endpoint=f'repos/{release.REPO}/actions/runs/{rid}'
    def api(path,*flags):
        return json.loads(c.run(['gh','api','--hostname','github.com',path,*flags],capture=True))
    wf=api(f'repos/{release.REPO}/actions/workflows/{workflow}');run=api(endpoint)
    need(type(wf.get('id')) is int and wf['id']>0 and wf.get('path')=='.github/workflows/'+workflow
         and run.get('workflow_id')==wf['id'] and run.get('path','').split('@')[0]==wf['path']
         and str(run.get('id'))==rid and run.get('head_sha')==revision and run.get('head_branch')=='main'
         and run.get('event')=='workflow_dispatch' and run.get('status')=='completed' and run.get('conclusion')=='success'
         and type(run.get('run_attempt')) is int and run['run_attempt']>0,'PAYMENT_CI_RUN_SCOPE')
    pages=api(endpoint+f'/attempts/{run["run_attempt"]}/jobs?per_page=100','--paginate','--slurp')
    need(isinstance(pages,list) and 0<len(pages)<=10 and all(isinstance(p,dict) and isinstance(p.get('jobs'),list) for p in pages),'PAYMENT_CI_JOB_PAGES')
    jobs=[j for p in pages for j in p['jobs']]
    need(len(jobs)==1,'PAYMENT_CI_JOB_SCOPE');job=jobs[0]
    need(job.get('name')==name and job.get('status')=='completed' and job.get('conclusion')=='success'
         and type(job.get('id')) is int and job['id']>0 and job.get('run_id')==run['id'] and job.get('head_sha')==revision,
         'PAYMENT_CI_JOB_SCOPE')
    for step in required:
        matches=[s for s in job['steps'] if s.get('name')==step]
        need(len(matches)==1 and matches[0].get('status')=='completed' and matches[0].get('conclusion')=='success','PAYMENT_CI_STEP_SCOPE')
    logs=c.gh('run','view',rid,'--job',str(job['id']),'--log',capture=True)
    need(api(endpoint)==run,'PAYMENT_CI_RUN_DRIFT')
    return {'run_id':rid,'run_attempt':run['run_attempt'],'job_id':job['id'],'log_sha256':release.sha(logs)},logs


def published_digest(logs):
    markers=[]
    for line in logs.decode('utf-8').splitlines():
        fields=line.split('\t',2)
        if len(fields)!=3 or fields[:2]!=['payment',STEP]:continue
        m=re.fullmatch(r'\d{4}-\d\d-\d\dT\S+Z (PAYMENT_(?:LINUX_SMOKE|UPSTASH_IMAGE|CORRECTIVE_PUBLICATION)=.*|PRODUCTION_ACTIVATION=.*)',fields[2])
        if m:markers.append(m.group(1))
    pins=[v.split('=',1)[1] for v in markers if v.startswith('PAYMENT_UPSTASH_IMAGE=')]
    need(len(pins)==1 and re.fullmatch(re.escape(REPO)+r'@sha256:[a-f0-9]{64}',pins[0]) and markers==[
        'PAYMENT_LINUX_SMOKE=PASS','PAYMENT_UPSTASH_IMAGE='+pins[0],'PAYMENT_CORRECTIVE_PUBLICATION=PASS','PRODUCTION_ACTIVATION=NOT_PERFORMED'],
        'PAYMENT_CI_PUBLICATION_EVIDENCE')
    return pins[0]


def confirm_candidate(c, revision, build_id, check_id):
    check,_=confirmed_job(c,revision,check_id,CHECK_WORKFLOW,'verify',('Build isolated service and run tests','Build and smoke local candidate only'))
    build,logs=confirmed_job(c,revision,build_id,WORKFLOW,'payment',(STEP,))
    image=published_digest(logs);pin=image.split('@')[1]
    for ref in (image, REPO+':'+revision+'-coordinated'):
        raw=c.run(['docker','buildx','imagetools','inspect',ref],capture=True).decode()
        need(re.findall(r'^Digest:\s+(sha256:[0-9a-f]{64})\s*$',raw,re.M)==[pin],'PAYMENT_CI_REGISTRY_DRIFT')
    return dict(revision=revision,image=image,build=build,checks=check,activation_authorized=False)


def schema_fingerprint(c, revision):
    """Exact same file order and byte framing as application_update.schema_hash."""
    prefix='packages/db/prisma/'
    entries=c.run(['git','ls-tree','-r','-z',revision,'--',prefix+'schema.prisma',prefix+'migrations'],capture=True)
    files={}
    for item in entries.split(b'\0'):
        if not item:continue
        meta,name=item.split(b'\t',1);path=name.decode('ascii');rel=path.removeprefix(prefix)
        need(re.fullmatch(rb'100(?:644|755) blob [a-f0-9]{40}',meta) and path.startswith(prefix)
             and (rel in ('schema.prisma','migrations/migration_lock.toml') or re.fullmatch('migrations/[A-Za-z0-9_-]+/migration[.]sql',rel))
             and rel not in files,'PAYMENT_SOURCE_SCHEMA_ENTRY')
        files[rel]=c.run(['git','show',revision+':'+path],capture=True)
    need('schema.prisma' in files and 'migrations/migration_lock.toml' in files,'PAYMENT_SOURCE_SCHEMA_MISSING')
    h=hashlib.sha256()
    for rel in ['schema.prisma',*sorted(k for k in files if k!='schema.prisma')]:
        data=files[rel];h.update(json.dumps([rel,len(data)],separators=(',',':')).encode());h.update(data)
    return h.hexdigest()


def source_review(c, revision, plan, app):
    baseline=plan['baseline'][NAME];old=baseline['revision']
    need(release.SHA.fullmatch(old) and old!=revision,'PAYMENT_SOURCE_FORWARD_REQUIRED')
    c.run(['git','merge-base','--is-ancestor',old,revision])
    paths=c.paths('diff','--name-only','--no-renames','-z',old,revision)-OPERATOR_PATHS
    need(bool(paths) and all(v.startswith('apps/payment/') for v in paths),'PAYMENT_INDEPENDENT_SOURCE_SCOPE')
    before=app.git_migration_inventory(c.root,old);after=app.git_migration_inventory(c.root,revision)
    need(before==after==plan['migrations'] and MIGRATION in after
         and schema_fingerprint(c,old)==schema_fingerprint(c,revision)==plan['schema_sha256'], 'PAYMENT_SOURCE_SCHEMA_DRIFT')
    return {'previous_revision':old,'source_paths':sorted(paths),'schema_sha256':plan['schema_sha256']}


def code_pins(root=None):
    names=('payment_release.py','payment_release_operator.py','coordinated_database.py','coordinated_services.py','coordinated_evidence.py','coordinated_host_review.py','application_update.py','checks.py','cutover_operations.py','release_build.py','deploy.py','activation.py','catalog.py','coordinated_contracts.py','coordinated_journal.py','migration_authority.py','rehearsal.py','runner_admission.py','coordinated_activation.py','coordinated_candidate.py','coordinated_fence.py','corrective_release.py','release_preflight.py')
    if root is None:
        paths={f'deployment/{n}':LIB/'deployment'/n for n in names}
        paths.update({n:LIB/n for n in ('housekeeper.py','image_retention.py','housekeeper_recovery.py','release-v1.json','release_retained_policy.py')})
        return {name:release.sha(path.read_bytes()) for name,path in paths.items()}
    paths={f'deployment/{n}':root/DEPLOYMENT/n for n in names}
    paths.update({n:root/'zoe-infra/production'/n for n in ('housekeeper.py','image_retention.py','housekeeper_recovery.py')})
    paths['release-v1.json']=root/DEPLOYMENT/'release-v1.json'
    paths['release_retained_policy.py']=root/DEPLOYMENT/'release_retained_policy.py'
    return {name:release.sha(path.read_bytes()) for name,path in paths.items()}


REMOTE = r'''
import hashlib,json,os,sys,socket,re
from pathlib import Path
host,mode,raw=sys.argv[1:];req=json.loads(raw)
assert os.geteuid()==0 and socket.gethostname()==host and mode in ('plan','execute')
lib=Path('/usr/local/lib/zoe-housekeeper')
for name,sha in req['code'].items():
    assert (name=='release-v1.json' or re.fullmatch(r'(?:deployment/)?[a-z_]+[.]py',name)) and re.fullmatch(r'[a-f0-9]{64}',sha)
    p=lib/name
    assert p.is_file() and p.resolve()==p and p.stat().st_uid==0 and not p.stat().st_mode&0o022 and hashlib.sha256(p.read_bytes()).hexdigest()==sha
sys.path[:0]=[str(lib),str(lib/'deployment')]
import payment_release_operator as op
try:
    op.host_entry(host,mode,req)
except Exception as e:
    # Avoid emitting Compose render, credentials or database driver errors.
    print('PAYMENT_RELEASE_HOST_BLOCKED='+type(e).__name__,file=sys.stderr,flush=True)
    if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)):print(str(e),file=sys.stderr,flush=True)
    raise SystemExit(1)
'''


def slot_projection(hk, base, role, host, config, plan):
    report=hk.collect(base,role,host,dict(config,mode='audit'),hk.engine.D)
    need(not report['execution_blocked'] and REPO in report['families'],'PAYMENT_ADMISSION_BLOCKED')
    projection,_=hk.admission_projected_review(report['families'][REPO],{NAME:plan['targets'][0][3]})
    return projection


def host_entry(host,mode,req):
    import housekeeper as hk
    import payment_release as payment
    h=hk.engine
    # Local code pins must cover the exact required installed modules, not an
    # operator-chosen subset. Root is the existing privileged trust boundary.
    need(req['code']==code_pins_installed(),'PAYMENT_HOST_CODE_DRIFT')
    operator_file=Path(req['operator_file']);need(operator_file.is_absolute(),'PAYMENT_OPERATOR_FILE_REQUIRED')
    fd=h.acquire_deployment_lock(h.BASE)
    try:
        role,observed,config=hk.admission_context()
        need(role=='web' and observed==host,'PAYMENT_HOST_SCOPE')
        if mode=='plan':
            need(set(req)=={'code','operator_file','revision','reference','migrations','schema_sha256'},'PAYMENT_PLAN_REQUEST')
            plan=payment.review_plan(hk,h.BASE,role,host,config,req['revision'],req['reference'],req['migrations'],req['schema_sha256'],operator_file,h.D)
            result={'plan':plan,'config_sha256':h.digest(config),'projection':slot_projection(hk,h.BASE,role,host,config,plan)}
            print('PAYMENT_RELEASE_PLAN_JSON='+json.dumps(result,sort_keys=True,separators=(',',':')),flush=True)
            return
        need(mode=='execute' and set(req)=={'code','operator_file','envelope','approval'},'PAYMENT_EXECUTE_REQUEST')
        envelope=req['envelope'];plan=envelope['plan']
        need(digest(envelope)==req['approval'] and envelope['host']==host and envelope['code']==req['code']
             and envelope['operator_file']==req['operator_file'] and envelope['plan_sha256']==digest(plan)
             and envelope['build']['revision']==plan['revision'] and envelope['build']['image']==plan['targets'][0][3]
             and envelope['config_sha256']==h.digest(config),'PAYMENT_EXACT_PLAN_APPROVAL_REQUIRED')
        active=h.pending_release_admission(h.BASE)
        if active is not None:
            need(active['families'].get(REPO,{}).get('projection')==envelope['projection'],'PAYMENT_ADMISSION_PROJECTION_DRIFT')
        else:
            row=payment.checks.inspect(h.D,'container',NAME)
            # A historical retry must use the original plan and archive; never
            # substitute a projection from the already-replaced live service.
            if row['Id']==plan['baseline'][NAME]['container_id']:
                need(not h.stage_reservations(h.BASE,role,host) and slot_projection(hk,h.BASE,role,host,config,plan)==envelope['projection'],
                     'PAYMENT_ADMISSION_PROJECTION_DRIFT')
        outcome=payment.activate_locked(hk,h.BASE,role,host,config,plan,envelope['plan_sha256'],operator_file,h.D)
        print('PAYMENT_RELEASE_OUTCOME='+outcome,flush=True)
    finally:os.close(fd)


def code_pins_installed():
    return code_pins()


def send(deploy,manifest,mode,request):
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(REMOTE)+' '+ ' '.join(map(shlex.quote,[manifest['HOSTS']['web'][1],mode,json.dumps(request,separators=(',',':'))]))
    return deploy.ssh(manifest,'web',cmd,timeout=3600 if mode=='execute' else 300,capture=True,sealed=True)


def parse_result(raw,prefix):
    values=[line[len(prefix):] for line in raw.decode('utf-8').splitlines() if line.startswith(prefix)]
    need(len(values)==1,'PAYMENT_HOST_RESULT');return values[0]


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('mode',choices=('plan','execute'));p.add_argument('--plan-file',type=Path,required=True)
    p.add_argument('--build-run-id');p.add_argument('--checks-run-id');p.add_argument('--operator-file');p.add_argument('--approve');p.add_argument('--repo',type=Path,default=Path.cwd())
    a=p.parse_args();root=Path(release.Commands(a.repo.resolve()).git('rev-parse','--show-toplevel'));c=release.Commands(root)
    import application_update as app
    import deploy
    release.check_origin(c);need(c.git('branch','--show-current')=='main' and not c.git('status','--porcelain'),'PAYMENT_CLEAN_MAIN_REQUIRED')
    rev=c.git('rev-parse','HEAD');need(release.SHA.fullmatch(rev),'PAYMENT_REVISION');pins=code_pins(root)
    manifest=deploy.manifest(root/DEPLOYMENT/'release-v1.json');host=manifest['HOSTS']['web'][1]
    if a.mode=='plan':
        need(a.approve is None and all(isinstance(x,str) and release.RUN.fullmatch(x) for x in (a.build_run_id,a.checks_run_id))
             and a.operator_file and Path(a.operator_file).is_absolute() and not a.plan_file.exists() and not a.plan_file.is_symlink(),'PAYMENT_PLAN_ARGUMENTS')
        receipt=confirm_candidate(c,rev,a.build_run_id,a.checks_run_id)
        migrations=app.git_migration_inventory(root,rev);schema=schema_fingerprint(c,rev)
        raw=send(deploy,manifest,'plan',dict(code=pins,operator_file=a.operator_file,revision=rev,reference=receipt['image'],migrations=migrations,schema_sha256=schema))
        review=json.loads(parse_result(raw,'PAYMENT_RELEASE_PLAN_JSON='));plan=review['plan']
        need(set(review)=={'plan','config_sha256','projection'} and release.HEX.fullmatch(review['config_sha256']),'PAYMENT_HOST_PLAN_EVIDENCE')
        need(plan['revision']==rev and plan['targets']==[[NAME,NAME,'payment',receipt['image'],REPO]],'PAYMENT_HOST_PLAN_SCOPE')
        proof=source_review(c,rev,plan,app)
        envelope=dict(schema=1,host=host,operator_file=a.operator_file,code=pins,build=receipt,source=proof,plan=plan,plan_sha256=digest(plan),config_sha256=review['config_sha256'],projection=review['projection'])
        fd=os.open(a.plan_file,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'w') as f:json.dump(envelope,f,sort_keys=True,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
        print('PAYMENT_RELEASE_APPROVAL_SHA='+digest(envelope));print('PAYMENT_RELEASE_PLAN=PASS PRODUCTION_ACTIVATION=NOT_PERFORMED');return
    need(a.build_run_id is None and a.checks_run_id is None and a.operator_file is None and a.approve and release.HEX.fullmatch(a.approve),'PAYMENT_EXECUTE_ARGUMENTS')
    envelope=json.loads(a.plan_file.read_bytes());plan=envelope['plan'];receipt=envelope['build']
    need(digest(envelope)==a.approve and envelope['schema']==1 and envelope['host']==host and envelope['code']==pins
         and envelope['plan_sha256']==digest(plan) and receipt['revision']==rev==plan['revision'],'PAYMENT_EXACT_PLAN_APPROVAL_REQUIRED')
    need(source_review(c,rev,plan,app)==envelope['source'] and confirm_candidate(c,rev,receipt['build']['run_id'],receipt['checks']['run_id'])==receipt,
         'PAYMENT_RELEASE_EVIDENCE_DRIFT')
    need(c.git('rev-parse','HEAD')==rev and not c.git('status','--porcelain') and code_pins(root)==pins,'PAYMENT_LOCAL_SOURCE_DRIFT')
    raw=send(deploy,manifest,'execute',dict(code=pins,operator_file=envelope['operator_file'],envelope=envelope,approval=a.approve))
    outcome=parse_result(raw,'PAYMENT_RELEASE_OUTCOME=');need(outcome in ('complete','historical-complete'),'PAYMENT_HOST_OUTCOME')
    print('PAYMENT_RELEASE_OUTCOME='+outcome)


if __name__=='__main__':
    try:main()
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('PAYMENT_RELEASE_BLOCKED='+type(e).__name__,file=sys.stderr)
        if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)):print(str(e),file=sys.stderr)
        sys.exit(1)
