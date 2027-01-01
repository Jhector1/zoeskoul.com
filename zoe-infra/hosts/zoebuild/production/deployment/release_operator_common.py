"""Shared exact CI provenance and sealed host transport for product releases."""
import json
import os
from pathlib import Path
import re
import shlex
import release_build as release

DEPLOYMENT=Path('zoe-infra/hosts/zoebuild/production/deployment')
LIB=Path('/usr/local/lib/zoe-housekeeper')
need=release.need

def digest(value):
    return release.sha(json.dumps(value,sort_keys=True,separators=(',',':')).encode())


def confirmed_job(c, revision, rid, workflow, name, required, *, siblings=None, aliases=None, prefix="PAYMENT"):
    """Verify the exact current attempt and expected job topology."""
    need(release.SHA.fullmatch(revision) and release.RUN.fullmatch(rid),prefix+'_CI_IDENTITY')
    endpoint=f'repos/{release.REPO}/actions/runs/{rid}'
    def api(path,*flags):
        return json.loads(c.run(['gh','api','--hostname','github.com',path,*flags],capture=True))
    wf=api(f'repos/{release.REPO}/actions/workflows/{workflow}');run=api(endpoint)
    need(type(wf.get('id')) is int and wf['id']>0 and wf.get('path')=='.github/workflows/'+workflow
         and run.get('workflow_id')==wf['id'] and run.get('path','').split('@')[0]==wf['path']
         and str(run.get('id'))==rid and run.get('head_sha')==revision and run.get('head_branch')=='main'
         and run.get('event')=='workflow_dispatch' and run.get('status')=='completed' and run.get('conclusion')=='success'
         and type(run.get('run_attempt')) is int and run['run_attempt']>0,prefix+'_CI_RUN_SCOPE')
    pages=api(endpoint+f'/attempts/{run["run_attempt"]}/jobs?per_page=100','--paginate','--slurp')
    need(isinstance(pages,list) and 0<len(pages)<=10 and all(isinstance(p,dict) and isinstance(p.get('jobs'),list) for p in pages),prefix+'_CI_JOB_PAGES')
    jobs=[j for p in pages for j in p['jobs']]
    expected={name:('success',required),**(siblings or {})}
    def job_name(j):return (aliases or {}).get(j.get('name'),j.get('name'))
    need(len(jobs)==len(expected) and {job_name(j) for j in jobs}==set(expected),prefix+'_CI_JOB_SCOPE')
    for j in jobs:
        conclusion,steps=expected[job_name(j)]
        need(j.get('status')=='completed' and j.get('conclusion')==conclusion
             and type(j.get('id')) is int and j['id']>0 and j.get('run_id')==run['id'] and j.get('head_sha')==revision,
             prefix+'_CI_JOB_SCOPE')
        for step in steps:
            matches=[s for s in j['steps'] if s.get('name')==step]
            need(len(matches)==1 and matches[0].get('status')=='completed' and matches[0].get('conclusion')=='success',prefix+'_CI_STEP_SCOPE')
    job=next(j for j in jobs if job_name(j)==name)
    logs=c.gh('run','view',rid,'--job',str(job['id']),'--log',capture=True)
    need(api(endpoint)==run,prefix+'_CI_RUN_DRIFT')
    return {'run_id':rid,'run_attempt':run['run_attempt'],'job_id':job['id'],'log_sha256':release.sha(logs)},logs



def code_pins(root=None, *, product_modules):
    names=(*product_modules,'release_operator_common.py','coordinated_database.py','coordinated_services.py','coordinated_evidence.py','coordinated_host_review.py','application_update.py','checks.py','cutover_operations.py','release_build.py','deploy.py','activation.py','catalog.py','coordinated_contracts.py','coordinated_journal.py','migration_authority.py','rehearsal.py','runner_admission.py','coordinated_activation.py','coordinated_candidate.py','coordinated_fence.py','corrective_release.py','release_preflight.py')
    if root is None:
        paths={f'deployment/{n}':LIB/'deployment'/n for n in names}
        paths.update({n:LIB/n for n in ('housekeeper.py','image_retention.py','housekeeper_recovery.py','release-v1.json','release_retained_policy.py','platform_contract.py')})
        return {name:release.sha(path.read_bytes()) for name,path in paths.items()}
    paths={f'deployment/{n}':root/DEPLOYMENT/n for n in names}
    paths.update({n:root/'zoe-infra/production'/n for n in ('housekeeper.py','image_retention.py','housekeeper_recovery.py')})
    paths['release-v1.json']=root/DEPLOYMENT/'release-v1.json'
    for name in ('release_retained_policy.py','platform_contract.py'):paths[name]=root/DEPLOYMENT/name
    return {name:release.sha(path.read_bytes()) for name,path in paths.items()}



_REMOTE = r'''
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
import __MODULE__ as op
try:
    op.host_entry(host,mode,req)
except Exception as e:
    # Avoid emitting Compose render, credentials or database driver errors.
    print('__PREFIX___RELEASE_HOST_BLOCKED='+type(e).__name__,file=sys.stderr,flush=True)
    if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)):print(str(e),file=sys.stderr,flush=True)
    raise SystemExit(1)
'''

def remote_source(module,prefix):
    need((module,prefix) in {('payment_release_operator','PAYMENT'),('learning_release_operator','LEARNING')},'RELEASE_OPERATOR_SCOPE')
    return _REMOTE.replace('__MODULE__',module).replace('__PREFIX__',prefix)


def send(deploy,manifest,role,remote,mode,request):
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(remote)+' '+ ' '.join(map(shlex.quote,[manifest['HOSTS'][role][1],mode,json.dumps(request,separators=(',',':'))]))
    return deploy.ssh(manifest,role,cmd,timeout=3600 if mode=='execute' else 300,capture=True,sealed=True)


def parse_result(raw,prefix,*,product='PAYMENT'):
    values=[line[len(prefix):] for line in raw.decode('utf-8').splitlines() if line.startswith(prefix)]
    need(len(values)==1,product+'_HOST_RESULT');return values[0]


def save_plan(path,envelope):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'w') as f:json.dump(envelope,f,sort_keys=True,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
    fd=os.open(path.parent,os.O_RDONLY)
    try:os.fsync(fd)
    finally:os.close(fd)
