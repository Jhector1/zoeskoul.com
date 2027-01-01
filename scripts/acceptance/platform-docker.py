"""Run pinned services only on the local disposable VirtualBox network."""
import csv
import json
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import sys
import time

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / 'zoe-infra/hosts/zoebuild/production/deployment'))
import platform_schema as schema
import hosting_transition as hosting
import platform_manifest as manifest
import platform_runtime as runtime

images = {r['service']:r['image'] for r in csv.DictReader(
    (root/'zoe-infra/production/image-inventory-v3.tsv').read_text().splitlines(),delimiter='\t')}
pg='postgres@sha256:837bed18782820fe967067cb5328b02b0d9992c1be9a37ee0c9c492cfc03af3b'
lab='zoe-check-'+secrets.token_hex(6)
names=[]
secret=lambda:secrets.token_hex(32)
ssh=['ssh','-o','BatchMode=yes','-o','ConnectTimeout=60','-o','ControlMaster=auto',
     '-o','ControlPersist=60','-o','ControlPath=/tmp/'+lab+'.sock']

def remote(*args,body='',timeout=120):
    return subprocess.check_output([*ssh,'web-stage',shlex.join(args)],
        text=True,input=body,timeout=timeout).strip()

def docker(*args,**kwargs):
    return remote('docker',*args,**kwargs)

def start(name,image,env,*args):
    cid=lab+'-'+name
    docker('run','--pull','never','--name',cid,'--network',lab,'--network-alias',name,
           '--label','zoe.acceptance='+lab,'--env-file','/dev/stdin','-d',*args,image,
           body=''.join(k+'='+v+'\n' for k,v in env.items()))
    names.append(cid)

def sql(query):
    return docker('exec','-i',lab+'-zoeskoul-postgres17','psql','-U','postgres','-d','zoeskoul',
                  '-XAtqw','-v','ON_ERROR_STOP=1',body=query)

def wait_ready(name,url):
    for i in range(50):
        if docker('inspect','--format','{{.State.Running}}',lab+'-'+name)!='true':
            raise RuntimeError(name+' exited')
        if docker('exec',lab+'-'+name,'node','-e',
           "fetch('"+url+"',{signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.ok)).catch(()=>console.log(false))")=='true':
            print(name,url,'PASS',flush=True)
            return
        time.sleep(1)
    raise RuntimeError(name+' readiness timed out')

def run():
    if remote('hostname')!='web-stage' or remote('id','-u')!='1000':
        raise RuntimeError('Unexpected lab host')
    if not docker('context','inspect','--format','{{.Endpoints.docker.Host}}').startswith('unix://'):
        raise RuntimeError('Expected VM-local Docker')
    for ref in [pg,images['zoeai'],images['zoehosting'],images['zoestorage']]:
        if ref not in docker('image','ls','--digests','--format','{{.Repository}}@{{.Digest}}').splitlines():
            if len(set(docker('image','ls','-q',ref.split('@')[0]).splitlines()))>=2:
                raise RuntimeError('No free image slot')
            print('PULL',ref,flush=True)
            remote('timeout','--kill-after=15','1500','docker','pull','-q',ref,timeout=1560)
    folder=None
    fixtures=[]
    docker('network','create','--internal',lab)
    try:
        password=secret()
        start('zoeskoul-postgres17',pg,dict(POSTGRES_PASSWORD=password),
              '--tmpfs','/var/lib/postgresql/data:rw,size=1g')
        time.sleep(6)
        cluster=docker('exec',names[0],'psql','-U','postgres','-XAtqw','-c','select system_identifier from pg_control_system()')
        ip=docker('inspect','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',names[0])
        import ipaddress
        assert ipaddress.ip_address(ip).is_private
        tunnel=subprocess.Popen(['ssh','-o','BatchMode=yes',
            '-o','ExitOnForwardFailure=yes','-N','-L','127.0.0.1:58463:'+ip+':5432','web-stage'])
        try:
            time.sleep(3)
            if tunnel.poll() is not None:raise RuntimeError('No lab tunnel')
            env=dict(PATH=os.environ['PATH'],HOME=os.environ['HOME'],
                     ZOE_FRESH_POSTGRES_ADMIN_URL='postgresql://postgres:'+password+'@127.0.0.1:58463/postgres')
            subprocess.run(['python3','packages/db/scripts/bootstrap-fresh-database.py','--new-database',
                'zoe_fresh_platform01','--expected-system-id',cluster],env=env,cwd=root,check=True)
        finally:
            tunnel.terminate()
            tunnel.wait(timeout=20)
        docker('exec','-i',names[0],'psql','-U','postgres','-d','postgres','-XAtqw','-v','ON_ERROR_STOP=1',
            body='ALTER DATABASE zoe_fresh_platform01 RENAME TO zoeskoul;')
        sql('CREATE ROLE zoeai_runtime NOINHERIT; CREATE ROLE zoestorage_runtime NOINHERIT;')
        pw={r:secret() for r in schema.ROLES}
        sql(schema.grant_transaction(schema.canonical_grants(root),pw))
        assert schema.role_state(json.loads(sql(schema.ROLE_SQL)))=='active'
        def url(r):return 'postgresql://'+r+':'+pw[r]+'@zoeskoul-postgres17:5432/zoeskoul'
        def change(action,mode):
            snapshot=json.loads(sql(hosting.SNAPSHOT))
            assert snapshot['schema']==schema.inventory(root)
            sql(hosting.transaction(dict(action=action,target=mode,ticket=None,snapshot=snapshot)))
        change('close','closed')
        opts=['--init','--read-only','--tmpfs','/tmp:mode=1777,size=64m','--cap-drop','ALL',
              '--security-opt','no-new-privileges','--pids-limit','128']
        keys={k:secret() for k in ['BUILD','AI','HOSTING','SOURCE']}
        folder=remote('mktemp','-d','/tmp/'+lab+'.XXXXXXXX')
        def fixture(name,doc):
            path=folder+'/'+name
            remote('python3','-c',
                'import os,sys; os.umask(0o077); open(sys.argv[1],"x").write(sys.stdin.read())',path,
                body=json.dumps(doc))
            fixtures.append(path)
            return path
        for lane in ['zoebuild-media','zoebuild-publish','zoemail']:
            fixture(lane+'-r2.json',dict(accountId=secret()[:32],bucket=lane,
                accessKeyId=secret()[:32],secretAccessKey=secret()))
        start('zoestorage',images['zoestorage'],dict(HOME='/home/node',ZOESTORAGE_BIND='private',
            ZOESTORAGE_MAIL_ENABLED='1',ZOESTORAGE_PUBLICATION_ENABLED='1',ZOESTORAGE_RECLAMATION_ENABLED='0',
            ZOESTORAGE_DATABASE_URL=url('zoestorage_runtime'),**{'ZOESTORAGE_'+k+'_SECRET':v for k,v in keys.items()}),
            *opts,'-v',folder+':/home/node/.zoeskoul/secrets:ro')
        wait_ready('zoestorage','http://127.0.0.1:8078/ready')
        gemini=fixture('zoebuild-video-gemini.json',dict(apiKey=secret()))
        ai=dict(ZOEAI_DATABASE_URL=url('zoeai_runtime'),ZOEAI_DATA_KEY=secret())
        for name,lanes in [('zoeai',None),('interactive','interactive,live-edit'),('generation','application-generation'),
                           ('media','media-generation'),('research','research')]:
            env=dict(ai,ZOEAI_ROLE='worker',ZOEAI_LANES=lanes) if lanes else dict(ai,ZOEAI_ROLE='gateway',ZOEAI_BUILD_SECRET=secret(),ZOEAI_BIND='0.0.0.0')
            if name=='media':env.update(ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078',ZOESTORAGE_AI_SECRET=keys['AI'])
            mounts=[]
            if name in ('zoeai','media'):
                env.update(OPENAI_API_KEY=secret(),**manifest.AI_FLAGS)
                mounts=['-v',gemini+':/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json:ro']
            start(name,images['zoeai'],env,*opts,*mounts)
        for name in ('zoeai','interactive','generation','media','research'):
            wait_ready(name,'http://127.0.0.1:8080/health/ready')
        for lane in ('zoeai','media'):
            routes=json.loads(docker('exec',lab+'-'+lane,'node','--import','tsx','-e',runtime.AI_MODELS))
            if not manifest.MEDIA_ROUTES<={r[0] for r in routes}:raise RuntimeError('Media routes missing')
        wait_ready('media','http://zoestorage:8078/ready')
        start('zoehosting',images['zoehosting'],dict(NODE_ENV='production',ZOEHOSTING_PROCESS='api',
            ZOEHOSTING_BIND='private',DATABASE_URL=url('zoehosting_api'),ZOEHOSTING_BUILD_SECRET=secret(),
            ZOESTORAGE_SOURCE_SECRET=keys['SOURCE'],ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078',
            ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID=cluster,ZOEBUILD_HOSTED_FENCED_PRODUCTION='1',
            ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY='1',ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN='https://example.org',
            ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN='https://build.example.com'),*opts)
        wait_ready('zoehosting','http://127.0.0.1:8079/preflight')
        change('open','private')
        wait_ready('zoehosting','http://127.0.0.1:8079/ready')
        docker('restart',lab+'-interactive')
        wait_ready('interactive','http://127.0.0.1:8080/health/ready')
        print('PG17_STORAGE_AI_HOSTING_API_PASS')
    finally:
        for name in reversed(names):
            if docker('inspect','--format','{{index .Config.Labels "zoe.acceptance"}}',name)==lab:
                docker('rm','-fv',name)
        docker('network','rm',lab)
        for path in fixtures:remote('unlink',path)
        if folder:remote('rmdir',folder)

if __name__=='__main__':run()
