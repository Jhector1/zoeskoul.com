"""Test the controller transaction against the running disposable platform."""
from pathlib import Path
import json
import os
import subprocess
import sys
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'zoe-infra/hosts/zoebuild/production/deployment'))
import hosting_transition as gate

assert (os.environ['PGHOST'],os.environ['PGPORT'],os.environ['PGDATABASE'])==('127.0.0.1','58439','zoe_fresh_hosting01')
def sql(q,fail=False):
    result=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],input=q,text=True,capture_output=True)
    if fail:
        assert result.returncode and 'HOSTING_PLAN_DRIFT' in result.stderr
    else:
        assert not result.returncode,result.stderr
    return result.stdout.strip()

assert sql('show data_directory')==str(Path(os.environ['TMPDIR'])/'db')
def snapshot():
    return json.loads(sql("SET timezone='UTC';"+gate.SNAPSHOT))
def plan(action,target,ticket=None):
    return dict(snapshot=snapshot(),action=action,target=target,ticket=ticket)
def transition(action,target,ticket=None):
    p=plan(action,target,ticket)
    body=gate.transaction(p)
    sql(body)
    sql(body) # simulate lost acknowledgement, exact journal replay
    assert sql('SELECT count(*) FROM "ZoeHostingTransition" WHERE digest=\''+gate.digest(p)+"'")=='1'
    assert snapshot()['mode']==target

assert snapshot()['mode']=='private'
legacy=subprocess.run(['psql','-XqAt','-v','ON_ERROR_STOP=1'],env={**os.environ,'PGUSER':'zoeskoul_app','PGPASSWORD':os.environ['AUTH_PASS']},
    input="""UPDATE "BuildRun" SET summary=summary WHERE provider='zoebuild-hosted-publication-command-v1' """,text=True,capture_output=True)
assert legacy.returncode and 'HOSTING_PREVIOUS_WRITER_FENCED' in legacy.stderr,legacy.stderr
print('DATABASE_LEGACY_COMMAND_WRITER_FENCED=PASS')
stale=gate.transaction(plan('close','closed'))
# A real worker dies between admission commit and release. No TTL cleanup.
ticket=str(uuid.uuid4())
worker={**os.environ,'PGUSER':'zoehosting_worker','PGPASSWORD':os.environ['JOURNAL_PASS']}
process=subprocess.Popen(['psql','-XqAt','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,env=worker)
try:
    process.stdin.write("SELECT public.hosting_authority_admit('private-worker','"+ticket+"');\n")
    process.stdin.flush()
    assert process.stdout.readline().strip()=='t'
finally:
    process.kill()
    process.wait()
assert snapshot()['tickets'][0]['ticket']==ticket
sql(stale,True)
transition('close','closed')
for p in (plan('open','embedded'),plan('reconcile','closed',str(uuid.uuid4()))):
    try:gate.transaction(p)
    except RuntimeError:pass
    else:raise AssertionError()
transition('reconcile','closed',ticket)
transition('open','embedded')
transition('close','closed')
transition('open','private')
assert not snapshot()['tickets']
print('WORKER_TERMINATION_STALE_PLAN_ABANDONED_TICKET_ROLLBACK_FORWARD_REPLAY=PASS')
