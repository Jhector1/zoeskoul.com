"""Local, synthetic fixtures only. No live gates can be satisfied by this process."""
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import sys

root = Path(__file__).resolve().parents[4]
os.chdir(root)
os.umask(0o077)
base = 'packages/platform-server/scripts/zoemail/'
production=sys.argv[1:]==['--production']
out = root/('tmp/production' if production else 'tmp/v20e22')
out.mkdir(parents=True,exist_ok=True)
run = Path(tempfile.mkdtemp(dir=out,prefix='run-'))
keys = ('PATH','HOME','TMPDIR','ZOEMAIL_CHROMIUM','LISTMONK_BIN','ZOEMAIL_CLAMD_BIN',
        'ZOEMAIL_CLAMD_DATABASE','ZOEMAIL_CLAMD_CERTS','ZOE_POSTGRES_BIN','ZOEMAIL_COMPOSE')
env = {k:os.environ[k] for k in keys if k in os.environ}
env.update(CI='1',LC_ALL='C',NEXT_TELEMETRY_DISABLED='1',CHECKPOINT_DISABLE='1',npm_config_offline='true')
report = {'release':'BLOCKED','activation':'NOT_PERFORMED','gates':{}}
print(run,flush=True)

def save():
    (run/'report.json').write_text(json.dumps(report,indent=2)+'\n')

def gate(name,cmd,seconds=600):
    log=run/(name+'.log')
    with log.open('wb') as stream:
        try: proc=subprocess.Popen(cmd,env=env,stdout=stream,stderr=subprocess.STDOUT,start_new_session=True)
        except FileNotFoundError:
            report['gates'][name]=dict(command=cmd,state='BLOCKED',reason='required executable missing')
            save()
            return
        try: code=proc.wait(timeout=seconds)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid,signal.SIGTERM)
            try: proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid,signal.SIGKILL)
                proc.wait()
            code=124
    data=log.read_bytes()
    text=re.sub(r'\x1b\[[0-9;]*m','',data.decode(errors='replace'))
    counts={k:0 for k in ['passed','failed','skipped']}
    for line in text.splitlines():
        if re.match(r'^\s*Tests\s+',line):
            for n,k in re.findall(r'(\d+) (passed|failed|skipped)',line): counts[k]+=int(n)
    state='PASS' if code==0 else 'FAIL'
    if name=='controller' and code==0:
        parsed=re.search(r'^Ran (\d+) tests? in ',text,re.M)
        if not parsed or int(parsed[1])<1: state='FAIL'
        else: counts['passed']=int(parsed[1])
    if name=='stack' and 'POSTGRES_TARGET=BLOCKED' in text: state='BLOCKED'
    if name=='stack' and code==0 and not all(m in text for m in (
        'FRESH_BOOTSTRAP=PASS','LISTMONK_API_ISOLATION=PASS','LISTMONK_DATABASE_ISOLATION=PASS',
        'TENANT_PROVISIONING=PASS','MAIL_PAIRED_OBJECTS=PASS','MAIL_APPROVED_PIN_RESTORE=PASS','MAIL_STAGING_RESTORE=PASS',
        'MAIL_SUBMISSION_ARCHIVE_RESTORE=PASS','OUTBOX_ISOLATION_AND_REVOCATION=PASS','MAIL_BROWSER=PASS','MAIL_BROWSER_REDIS_RESTART=PASS','PASS 390','PASS 1360')):
        state='FAIL'
    report['gates'][name]=dict(command=cmd,state=state,exit=code,sha256=hashlib.sha256(data).hexdigest(),tests=counts)
    print(name,state,counts,flush=True)
    save()

for directory in ['.','packages','packages/db','apps/zoemail','apps/accounts','apps/payment','apps/zoebuild','apps/web']:
    if any(f.is_file() and f.suffix not in ['.sample','.example'] for f in Path(directory).glob('.env*')):
        raise SystemExit('Use a checkout without environment files')
report['versions']={'python':sys.version.split()[0]}
for tool,cmd in [('node',['node','-v']),('pnpm',['pnpm','--version']),('redis',['redis-server','--version']),
                 ('postgres',[str(Path(env.get('ZOE_POSTGRES_BIN',''))/'postgres'),'--version']),
                 ('client',['psql','--version']),('dump',['pg_dump','--version']),
                 ('listmonk',[env.get('LISTMONK_BIN',''),'--version']),
                 ('clamd',[env.get('ZOEMAIL_CLAMD_BIN',''),'--config-file='+str(root/'apps/zoemail/clamd.conf'),'--version']),
                 ('compose',[env.get('ZOEMAIL_COMPOSE',''),'version','--short']),('openssl',['openssl','version'])]:
    try: report['versions'][tool]=subprocess.check_output(cmd,env=env,text=True,timeout=10,stderr=subprocess.STDOUT).strip()
    except (OSError,subprocess.SubprocessError): report['versions'][tool]=None
if not (report['versions']['node'] or '').startswith('v22.') or report['versions']['pnpm']!='10.33.0':
    raise SystemExit('Requires Node 22 and pnpm 10.33.0')
for name in ('ZOEMAIL_CHROMIUM','LISTMONK_BIN','ZOEMAIL_CLAMD_BIN','ZOEMAIL_COMPOSE'):
    path=Path(env.get(name,''))
    if path.is_absolute() and path.is_file():
        with path.open('rb') as f: report['versions'][name+'_sha256']=hashlib.file_digest(f,'sha256').hexdigest()
gate('ledger',['python3',base+'staging-ledger.py','--self-test'])
gate('bootstrap',['python3','packages/db/scripts/bootstrap-fresh-database.py','--self-test'])
gate('selector',['python3','-B','scripts/ci/test-select-production-images.py'])
gate('staging-preflight',['python3',base+'staging-compose-preflight.py','--self-test'])
gate('contracts',['pnpm','exec','vitest','run','packages/platform-server/src/auth','packages/app-config/src','packages/build-application/src/cloudflareR2','--maxWorkers=2'])
if all(env.get(k) for k in ['ZOEMAIL_CHROMIUM','LISTMONK_BIN','ZOEMAIL_CLAMD_BIN','ZOE_POSTGRES_BIN']):
    gate('stack',['bash',base+'acceptance.sh','run'],1200)
else: report['gates']['stack']={'state':'BLOCKED','reason':'missing canonical PostgreSQL or fixture tools'}
for package in ['db','app-config','build-application','zoemail-ui','zoemail']:
    gate('types-'+package,['pnpm','--filter','@zoeskoul/'+package,'typecheck'])
if production:
    for package in ['platform-server','zoebuild','web']:
        gate('types-'+package,['pnpm','--filter','@zoeskoul/'+package,'exec','tsc','--noEmit','--pretty','false'],900)
    gate('web-handoff',['pnpm','--filter','@zoeskoul/web','exec','vitest','run','src/app/api/auth/build-handoff/mail/route.test.ts','src/lib/auth/buildHandoffProtocol.test.ts','src/lib/auth/buildHandoffStore.test.ts','--maxWorkers=2'])
    if env.get('ZOEMAIL_COMPOSE'): gate('controller',['python3','-B','zoe-infra/hosts/zoebuild/production/deployment/mail_release_test.py'])
    else: report['gates']['controller']={'state':'BLOCKED','reason':'missing offline Compose executable'}
else: gate('identity-billing',['bash','apps/payment/acceptance/regression.sh'],2400)
gate('builder-pricing',['env','ZOEMAIL_CHECK_PRICING=1','DATABASE_URL=postgresql://unused@127.0.0.1:1/zoemail_invalid',
     'pnpm','--filter','@zoeskoul/zoebuild','exec','vitest','run','zoeMailAgent.test.ts']+(['apps/zoebuild/src/app/api/zoemail/route.test.ts','--maxWorkers=2'] if production else []))
gate('source',['python3',base+'release.py'])
if env.get('ZOEMAIL_COMPOSE'):
    gate('candidate',['python3',base+'candidate-check.py'])
    gate('postal-config',['bash',base+'postal-local.sh','offline-check'])
else: report['gates']['postal-config']={'state':'BLOCKED','reason':'missing Compose executable'}
report['tests']={k:sum(g.get('tests',{}).get(k,0) for g in report['gates'].values()) for k in ('passed','failed','skipped')}
report['local']='PASS' if all(g['state']=='PASS' for g in report['gates'].values()) else 'FAIL' if any(g['state']=='FAIL' for g in report['gates'].values()) else 'BLOCKED'
for name,reason in [('postal-stack','Requires isolated non-relaying Docker lab'),
                    ('billing-lab','Existing payment lab contains independent credentials and is outside the clean checkout'),
                    ('live-storage','This revision has no live recovery or deletion acceptance'),
                    ('live-identity','Production SSO, ingress and tenant isolation not authorized'),
                    ('live-engines','Private engine, sender and delivery acceptance not authorized'),
                    ('images','Verified main builds and registry receipts required')]:
    report['gates'][name]={'state':'BLOCKED','reason':reason}
save()
print('LOCAL='+report['local']+' RELEASE='+report['release'],flush=True)
raise SystemExit(1 if report['local']=='FAIL' else 2)
