"""Run pinned services only on the local disposable VirtualBox network."""
import argparse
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

pins=manifest.manifest()['images']
images={name:p['image'] for name,p in pins.items()}
pg='postgres@sha256:837bed18782820fe967067cb5328b02b0d9992c1be9a37ee0c9c492cfc03af3b'
lab='zoe-check-'+secrets.token_hex(6)
names=[]
secret=lambda:secrets.token_hex(32)
host='zlab-web'
ssh=['ssh','-o','BatchMode=yes','-o','ConnectTimeout=60','-o','ControlMaster=auto',
     '-o','ControlPersist=300','-o','ControlPath=/tmp/'+lab+'.sock']

def remote(*args,body='',timeout=240):
    return subprocess.check_output([*ssh,host,shlex.join(args)],
        text=True,input=body,timeout=timeout).strip()

def docker(*args,**kwargs):
    return remote('docker',*args,**kwargs)

def start(name,image,env,*args):
    cid=lab+'-'+name
    docker('run','--pull','never','--name',cid,'--network',lab,'--network-alias',name,
           '--label','zoe.acceptance='+lab,'--env-file','/dev/stdin','-d',*args,image,
           body=''.join(k+'='+v+'\n' for k,v in env.items()),timeout=1500)
    names.append(cid)

def sql(query):
    return docker('exec','-i',lab+'-zoeskoul-postgres17','psql','-U','postgres','-d','zoeskoul',
                  '-XAtqw','-v','ON_ERROR_STOP=1',body=query)

def wait_ready(name,url,*,cold_start=False):
    # Registered startup installs and attests dependencies before listening.
    deadline=time.monotonic()+1200 if cold_start else None
    for i in range(1200 if cold_start else 50):
        if deadline is not None and time.monotonic()>=deadline:break
        if docker('inspect','--format','{{.State.Running}}',lab+'-'+name)!='true':
            print(docker('logs','--tail','4',lab+'-'+name)[-380:],file=sys.stderr)
            raise RuntimeError(name+' exited')
        if docker('exec',lab+'-'+name,'node','-e',
           "fetch('"+url+"',{signal:AbortSignal.timeout(3000)}).then(r=>console.log(r.ok)).catch(()=>console.log(false))")=='true':
            print(name,url,'PASS',flush=True)
            return
        time.sleep(1)
    raise RuntimeError(name+' readiness timed out')

def verify_host():
    if remote('hostname')!=host or remote('id','-u')!='1000':
        raise RuntimeError('Unexpected lab host')
    if not docker('context','inspect','--format','{{.Endpoints.docker.Host}}').startswith('unix://'):
        raise RuntimeError('Expected VM-local Docker')


def await_images():
    expected={p['image'] for n,p in pins.items() if n not in ('runner','hosted-runtime','learning-admin')}
    deadline=time.monotonic()+3600
    while not expected<=set(docker('image','ls','--digests','--format','{{.Repository}}@{{.Digest}}').splitlines()):
        if time.monotonic()>deadline:raise RuntimeError('Image import not finished')
        time.sleep(30)
    verify_images()


def verify_images():
    for service,pin in pins.items():
        if (service in ('runner','hosted-runtime','learning-admin'))!=(host=='zlab-infra'):continue
        ref=pin['image']
        image=json.loads(docker('image','inspect',ref))[0]
        if (ref not in image['RepoDigests'] or image['Os']!='linux' or image['Architecture']!='amd64'
            or image['Config']['Labels']['org.opencontainers.image.revision']!=pin['revision']):
            raise RuntimeError('Image drift '+service)
        print('VERIFIED',service,ref,flush=True)


def cleanup():
    for name in reversed(names):
        if docker('inspect','--format','{{index .Config.Labels "zoe.acceptance"}}',name)==lab:
            docker('stop','--time','45',name)
            docker('rm','-v',name)
    docker('network','rm',lab)


def run_runners(learning_only,build_only=False):
    import learning_release as learning
    import runner_admission as build
    pools=[('learning','learnlab',learning.PROJECT,learning.MARKER_MOUNT,learning.PROBE,
            '887414f5b99896b79084cfc7e976dfc929e899d7ac170e0e3d2da5e39533e346')]
    if build_only:pools=[]
    if not learning_only:
        pools.append(('build','buildlab','zoebuild',build.TARGET,build.PROBE,
                      '507402ff9f0ef467a4d817cd0566fbbbbddc55c8697fafc34123a4051fd29ff7'))
    daemons=set()
    directories=[]
    docker('network','create','--internal',lab)
    try:
        for lane,user,pool,mount,probe,runtime_pin in pools:
            uid=remote('id','-u',user)
            socket='/run/user/'+uid+'/docker.sock'
            work='/var/lib/'+user+'/workspaces'
            def executor(*args):
                return remote('sudo','-u',user,'env','XDG_RUNTIME_DIR=/run/user/'+uid,
                              'docker','--host','unix://'+socket,*args)
            info=json.loads(executor('info','--format','{{json .}}'))
            if (int(uid)<1001 or info['ID'] in daemons or 'name=rootless' not in info['SecurityOptions']
                or executor('ps','-aq') or executor('volume','ls','-q')
                or remote('sudo','find',work,'-mindepth','1','-print','-quit')):
                raise RuntimeError('Requires distinct empty rootless lab executors')
            daemons.add(info['ID'])
            ref='ghcr.io/jhector1/zoeskoul-runtime@sha256:'+runtime_pin
            gid=remote('id','-g',user)
            build_env={}
            if lane=='build':
                executor('image','inspect',ref,'--format','{{.Id}}')
                # The rootless namespace maps GID 0 to the executor group.
                # Only the already-verified empty disposable workspace is adjusted.
                if (remote('sudo','realpath','-e',work)!=work or
                    remote('sudo','stat','-c','%u:%g',work)!=uid+':'+gid):
                    raise RuntimeError('Unexpected Build lab workspace ownership')
                remote('sudo','chmod','2770',work)
                build_env=dict(RUNNER_WORKSPACE_FS_POLICY='shared-group-v1',
                    RUNNER_EXEC_UID='1000',RUNNER_EXEC_GID='0',
                    RUNNER_WORKSPACE_OWNERSHIP_REPAIR_ENABLED='false',
                    RUNNER_BOOTSTRAP_MEMORY_LIMIT_MB='1024',
                    RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB='1024',
                    RUNNER_PREVIEW_INSTALL_TIMEOUT_MS='480000',
                    RUNNER_MAX_WORKSPACE_ROOT_BYTES='10737418240',
                    ZOEBUILD_PREVIEW_TOOLCHAIN='oj',ZOEBUILD_BUILD_TOOLCHAIN='vite')
            marker='/var/tmp/'+lab+'-'+lane
            remote('sudo','mkdir','-m','0755',marker)
            directories.append(marker)
            start(lane,images['runner'],dict(NODE_ENV='production',PORT='4001',RUNNER_EXECUTION_POOL=pool,
                  DOCKER_HOST='unix:///docker.sock',DOCKER_SOCKET='/docker.sock',RUNNER_IMAGE=ref,
                  RUNNER_WORKSPACE_ROOT=work,RUNNER_SHARED_SECRET=secret(),PTY_ATTACH_SECRET=secret(),
                  RUNNER_EDGE_SECRET=secret(),HOME='/tmp',COREPACK_HOME='/tmp/corepack',XDG_CACHE_HOME='/tmp/.cache',
                  **build_env),
                  '--user',uid+':'+gid,'--read-only','--cap-drop','ALL',
                  '--tmpfs','/tmp:rw,nosuid,size=128m','--tmpfs','/run:rw,noexec,nosuid,size=16m',
                  '--security-opt','no-new-privileges','--pids-limit','256',
                  '-v',socket+':/docker.sock','-v',work+':'+work,'-v',marker+':'+mount+':ro')
            def check(opened,*,cold_start=False):
                wait_ready(lane,'http://127.0.0.1:4001/healthz',cold_start=cold_start)
                result=json.loads(docker('exec',lab+'-'+lane,'node','-e',probe))
                if lane=='learning':
                    learning.validate_probe(result,'open' if opened else 'closed',idle=not opened)
                elif result!={'admissionOpen':opened}:raise RuntimeError('Build gate drift')
                print('RUNNER',lane,'open' if opened else 'closed','PASS',flush=True)
            check(False,cold_start=lane=='build')
            remote('sudo','install','-m','0644' if lane=='learning' else '0444','/dev/null',marker+'/open')
            check(True)
            remote('sudo','unlink',marker+'/open')
            docker('restart',lab+'-'+lane,timeout=240)
            check(False)
        print('ISOLATED_EXECUTORS',len(daemons),flush=True)
    finally:
        cleanup()
        for directory in directories:
            if remote('sudo','ls','-A',directory)=='open':remote('sudo','unlink',directory+'/open')
            remote('sudo','rmdir',directory)


def payment(opts):
    """Use the production authority protocol only in this disconnected, fresh lab."""
    import coordinated_database as db
    cid=lab+'-'+db.review.PG
    row=json.loads(docker('inspect',cid))[0]
    if (row['Config']['Image']!=pg or row['Config']['Labels'].get('zoe.acceptance')!=lab
        or set(row['NetworkSettings']['Networks'])!={lab} or
        docker('network','inspect','-f','{{.Internal}}',lab)!='true' or
        sql('SELECT count(*) FROM "PaymentAuthority"')!='0'):
        raise RuntimeError('Expected a fresh isolated Payment lab')
    cluster=sql('SELECT system_identifier FROM pg_control_system()')
    if not cluster.isdigit() or cluster==db.SYSTEM:raise RuntimeError('Unexpected Payment system')
    urls={role:'postgresql://'+role+':'+secret()+'@'+db.review.PG+':5432/zoeskoul'
          for role in (db.RUNTIME,db.OPERATOR)}
    roles=(root/'apps/payment/scripts/roles.sql').read_text()
    sql('CREATE ROLE zoeskoul_app LOGIN INHERIT;\n'+db.role_transaction(roles,urls))
    def transition(generation,owner):
        result=docker('exec','-i',cid,'psql','-U',db.OPERATOR,'-d','zoeskoul','-XAtqw','-v','ON_ERROR_STOP=1',
           body=f"SELECT payment_transition(d,{generation},'{owner}','live') FROM unnest(ARRAY['platform','merchant']) d;")
        if result.splitlines()!=[str(generation+1)]*2:raise RuntimeError('Payment generation')
    transition(0,'frozen')
    start('payment',images['payment'],dict(HOSTNAME='0.0.0.0',PORT='3010',DATABASE_URL=urls[db.RUNTIME],
          PAYMENT_ENVIRONMENT='live',PAYMENT_DATABASE='zoeskoul',PAYMENT_RUNTIME='canonical',
          PAYMENT_PLATFORM_GENERATION='2',PAYMENT_MERCHANT_GENERATION='2',
          PAYMENT_DB_SYSTEM_ID=cluster,ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID=cluster,
          ZOESKOUL_ACCOUNTS_CENTRAL_PROD='true',ZOESKOUL_ACCOUNTS_ORIGIN='https://accounts.zoeskoul.com',
          PAYMENT_PUBLIC_ORIGIN='https://payments.zoeskoul.com',PAYMENT_STRIPE_MODE='live',
          NEXT_PUBLIC_WEBSITE_ORIGIN='https://zoeskoul.com',APP_ORIGIN='https://zoeskoul.com',
          NEXT_PUBLIC_ZOEBUILD_ORIGIN='https://build.zoeskoul.com',
          PAYMENT_CONNECT_KEY='sk_live_synthetic_only',PAYMENT_CONNECT_WEBHOOK_SECRET=secret()),*opts)
    wait_ready('payment','http://127.0.0.1:3010/health')
    script="""
const raw=JSON.stringify({id:'evt_synthetic',account:'acct_synthetic',livemode:true,
 type:'checkout.session.completed',data:{object:{id:'cs_synthetic'}}})
const ts=Math.floor(Date.now()/1000)
const sig=require('node:crypto').createHmac('sha256',process.env.PAYMENT_CONNECT_WEBHOOK_SECRET)
 .update(ts+'.'+raw).digest('hex')
fetch('http://127.0.0.1:3010/webhooks/merchant/stripe',{method:'POST',body:raw,
 headers:{'content-type':'application/json','stripe-signature':'t='+ts+',v1='+
 (process.argv[1]==='valid'?sig:'0'.repeat(64))}}).then(r=>console.log(r.status))
"""
    def post(expect,valid='valid'):
        status=docker('exec',lab+'-payment','node','-e',script,valid)
        if status!=str(expect):raise RuntimeError(f'Payment returned {status}, expected {expect}')
    post(503)
    transition(1,'payment')
    post(400,'invalid')
    if sql('SELECT count(*) FROM "PaymentReceipt"')!='0':raise RuntimeError('Invalid receipt')
    post(204)
    post(204)
    if sql("""SELECT count(*),min(status),min("objectRef") FROM "PaymentReceipt" """)!='1|queued|cs_synthetic':
        raise RuntimeError('Payment duplicate or missing receipt')
    if sql('SELECT count(*) FROM "PaymentAdmission"')!='0':raise RuntimeError('Payment ticket leak')
    transition(2,'frozen')
    post(503)
    print('PAYMENT_FENCE_SIGNATURE_DEDUPLICATION_PASS',flush=True)


def seed_build_corepack(cache):
    """Recover the pinned build-time pnpm cache without registry access."""
    mount='type=bind,src='+cache+',dst=/zoe-corepack'
    # Dockerfile installs dependencies as root, then starts as node. Extract
    # only its existing package-manager cache from the already verified image.
    source=r'''set -eu
for home in "${COREPACK_HOME:-/nonexistent}" /root/.cache/node/corepack /home/node/.cache/node/corepack; do
    if [ -f "$home/v1/pnpm/10.33.0/.corepack" ]; then
        exec tar -C "$home" -cf - v1/pnpm/10.33.0
    fi
done
printf '%s\n' 'PINNED_BUILD_COREPACK_CACHE_NOT_FOUND' >&2
exit 1'''
    remote('bash','-c',
        'set -euo pipefail; umask 077; docker run --rm --pull never --network none '
        '--read-only --user 0 --entrypoint sh "$1" -c "$2" | '
        'tar --no-same-owner --no-same-permissions -xf - -C "$3"',
        'seed-corepack',images['zoebuild'],source,cache,timeout=180)
    version=docker('run','--rm','--pull','never','--network','none','--user','node',
        '--mount',mount,'-e','COREPACK_HOME=/zoe-corepack',
        '-e','COREPACK_ENABLE_NETWORK=0','-e','COREPACK_DEFAULT_TO_LATEST=0',
        '--entrypoint','pnpm',images['zoebuild'],'--version',timeout=180)
    if version!='10.33.0':
        raise RuntimeError('Unexpected offline pnpm version')
    print('BUILD_PINNED_COREPACK_OFFLINE_PASS',version,flush=True)
    return mount


def frontends(build_only=False):
    """Separate transport checks. No claim about user sessions or settlement."""
    import base64
    opts=['--init','--read-only','--tmpfs','/tmp:mode=1777,size=128m',
          '--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','192']
    key=secret()
    origins={'web':'zoeskoul.com','zoebuild':'build.zoeskoul.com'}
    corepack_cache=None
    docker('network','create','--internal',lab)
    try:
        if docker('network','inspect','-f','{{.Internal}}',lab)!='true':
            raise RuntimeError('Expected internal Docker network')
        start('signer',images['ingress-signer'],dict(ZOEBUILD_EDGE_SHARED_SECRET=key,
              ZOEBUILD_PRIVATE_EDGE_SHARED_SECRET=secret(),ZOEBUILD_BUYER_IP_SIGNING_KEY=secret()),*opts)
        wait_ready('signer','http://127.0.0.1:8090/_zoebuild_internal/health')
        for lane,port in ([('zoebuild',3004)] if build_only else [('web',3000),('zoebuild',3004)]):
            origin='https://'+origins[lane]
            env=dict(NODE_ENV='production',NEXT_TELEMETRY_DISABLED='1',AUTH_SECRET=secret(),
                     AUTH_URL=origin,NEXTAUTH_URL=origin,APP_ORIGIN=origin)
            if lane=='zoebuild':
                env.update(ZOEBUILD_EDITOR_ORIGIN=origin,ZOEBUILD_EDGE_SHARED_SECRET=key,
                           ZOEBUILD_SECRET_MASTER_KEY_B64=base64.b64encode(secrets.token_bytes(32)).decode(),
                           **manifest.AI_FLAGS)
            # Match the canonical ZoeBuild frontend Compose runtime: its root
            # filesystem is writable (unlike the generation preflight/worker).
            # Keep the isolated network, dropped capabilities and no-new-privileges.
            lane_opts=[x for x in opts if x!='--read-only'] if lane=='zoebuild' else opts
            if lane=='zoebuild':
                corepack_cache=remote('mktemp','-d','/tmp/'+lab+'.corepack.XXXXXXXX')
                cache_mount=seed_build_corepack(corepack_cache)
                env.update(COREPACK_HOME='/zoe-corepack',COREPACK_ENABLE_NETWORK='0',
                           COREPACK_DEFAULT_TO_LATEST='0')
                lane_opts=[*lane_opts,'--mount',cache_mount]
            start(lane,images[lane],env,*lane_opts)
            script="""
const http=require('node:http')
const h=process.argv[1]
const req=http.get({hostname:'127.0.0.1',port:Number(process.argv[2]),path:'/',
  headers:{host:h,'x-forwarded-host':h,'x-forwarded-proto':'https'}},
  res=>{console.log(res.statusCode);res.resume()})
req.on('error',()=>console.log(0))
req.setTimeout(20000,()=>req.destroy(new Error('timeout')))
"""
            for i in range(40):
                if docker('inspect','--format','{{.State.Running}}',lab+'-'+lane)!='true':
                    raise RuntimeError(lane+' exited')
                try:
                    raw=docker('exec',lab+'-'+lane,'node','-e',script,origins[lane],str(port))
                    code=int(raw or '0')
                except subprocess.CalledProcessError as exc:
                    print('FRONTEND_PROBE_EXIT',lane,exc.returncode,flush=True)
                    raise
                if 200<=code<400:break
                time.sleep(3)
            else:raise RuntimeError(lane+' HTTP status '+str(code))
            print(lane,'GET /',code,flush=True)
        for cid in names:
            row=json.loads(docker('inspect',cid))[0]
            readonly_expected=cid!=lab+'-zoebuild'
            if (set(row['NetworkSettings']['Networks'])!={lab} or row['HostConfig']['PortBindings']
                or row['HostConfig']['Privileged'] or row['HostConfig']['ReadonlyRootfs']!=readonly_expected):
                raise RuntimeError('Unexpected frontend exposure')
        print('FRONTEND_INTERNAL_ONLY_PASS',flush=True)
    except Exception:
        # Capture safe state before the disposable cohort is removed.
        for cid in names:
            try:
                state=json.loads(docker('inspect','--format','{{json .State}}',cid))
                print('FRONTEND_STATE',cid,json.dumps({k:state.get(k) for k in
                      ('Status','Running','OOMKilled','ExitCode')}),flush=True)
                print('FRONTEND_MEMORY',cid,docker('inspect','--format',
                      '{{.HostConfig.Memory}}',cid),flush=True)
                # Only this invocation's synthetic, isolated containers are
                # logged; never inspect production credentials or environments.
                if state.get('Status')=='exited' or cid==lab+'-zoebuild':
                    result=subprocess.run([*ssh,host,shlex.join(['docker','logs','--tail','80',cid])],
                        text=True,input='',stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=90)
                    print('FRONTEND_STARTUP_LOG',cid,flush=True)
                    print(result.stdout[-12000:],flush=True)
            except Exception as exc:
                print('FRONTEND_DIAGNOSTIC_UNAVAILABLE',cid,type(exc).__name__,flush=True)
        raise
    finally:
        cleanup()
        if corepack_cache:
            remote('rm','-r','--',corepack_cache)


AI_START_ORDER=(('zoeai',None),('interactive','interactive,live-edit'),
                ('generation','application-generation'),('media','media-generation'),('research','research'))
GEMINI_TARGET='/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json'


def ai_lane_spec(name,lanes,ai,build_secret,keys,billing,gemini):
    env=dict(ai,ZOEAI_ROLE='worker',ZOEAI_LANES=lanes) if lanes else dict(ai,ZOEAI_ROLE='gateway',ZOEAI_BUILD_SECRET=build_secret,ZOEAI_BIND='0.0.0.0')
    if name=='media':env.update(ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078',ZOESTORAGE_AI_SECRET=keys['AI'])
    mounts={manifest.BILLING_TARGET:billing}
    if name in ('zoeai','media'):
        env.update(manifest.AI_FLAGS)
        mounts[GEMINI_TARGET]=gemini
    return env,mounts


def central_tail(folder,fixture,url,cluster,keys,opts,change,billing,adopted=None):
    """Shared AI and Hosting runtime probes for a fresh or verified resumed lab."""
    if adopted is None:
        gemini=fixture('zoebuild-video-gemini.json',dict(apiKey=secret()))
        # Synthetic publication for the disconnected guest only.
        print("GENERATING_SYNTHETIC_AI_TERMS",flush=True)
        terms=subprocess.check_output(['node','--import','tsx','-e',"""
const {billingFixture}=require('../zoebuild/tests/platformBillingFixture.ts')
const t=new Date(Date.now()-3600000).toISOString()
console.log(JSON.stringify(billingFixture(t,t)))
"""],text=True,cwd=root/'apps/zoeai',timeout=120)
        print('SYNTHETIC_AI_TERMS_READY',flush=True)
        remote('mkdir',billing)
        remote('python3','-c','import sys;open(sys.argv[1],"x").write(sys.stdin.read())',billing+'/current.json',body=terms)
        remote('sudo','chown','root:root',billing,billing+'/current.json')
        remote('sudo','chmod','755',billing)
        remote('sudo','chmod','644',billing+'/current.json')
        ai=dict(ZOEAI_DATABASE_URL=url('zoeai_runtime'),ZOEAI_DATA_KEY=secret(),
                NODE_ENV='production',OPENAI_API_KEY=secret(),ZOEBUILD_LIVE_WEB_SEARCH='1')
        build_secret=secret()
        existing=set()
    else:
        ai,build_secret,billing,gemini,existing=adopted
    for name,lanes in AI_START_ORDER:
        if name in existing:
            print('REUSED_AI_LANE',name,flush=True)
            continue
        env,mounts=ai_lane_spec(name,lanes,ai,build_secret,keys,billing,gemini)
        start(name,images['zoeai'],env,*opts,*[arg for target,source in mounts.items() for arg in ('-v',source+':'+target+':ro')])
    for name in ('zoeai','interactive','generation','media','research'):
        wait_ready(name,'http://127.0.0.1:8080/health/ready',cold_start=True)
    for lane,served in manifest.AI_LANES.items():
        routes=json.loads(docker('exec',lab+'-'+lane,'node','--import','tsx','-e',runtime.AI_MODELS))
        if served is None:
            runtime.ai_review(routes)
            expected=routes
        elif [r for r in expected if r[0] in served]!=[r for r in routes if r[0] in served]:
            raise RuntimeError('Model drift '+lane)
        print('ROUTES',lane,sorted(served or manifest.CAPABILITIES),flush=True)
    docker('exec',lab+'-zoeai','node','--import','tsx','-e',"""
const {headers}=require('@zoeskoul/ai-client/protocol')
const path='/v1/models', url='http://127.0.0.1:8080'+path
const scope={userId:'synthetic',workspaceId:'synthetic',capability:'website.generate'}
async function test(){
  const signed=headers(process.env.ZOEAI_BUILD_SECRET,path,scope,'')
  const request=h=>fetch(url,{headers:h,signal:AbortSignal.timeout(5000)})
  const valid=await request(signed)
  if(!valid.ok||!(await valid.json()).length)throw Error('AI_AUTH')
  if((await request(signed)).status!==403)throw Error('AI_REPLAY')
  if((await request(headers('0'.repeat(64),path,scope,''))).status!==403)throw Error('AI_BAD_KEY')
}
test().catch(e=>{console.error(e.message);process.exit(1)})
""")
    print('AI_AUTH_REPLAY_PASS',flush=True)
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

def remove_billing(billing):
    remote('bash','-c', 'set -eu; if [ -f "$1/current.json" ]; then sudo -n unlink "$1/current.json"; fi; if [ -d "$1" ]; then rmdir "$1"; fi', 'billing-cleanup',billing)


def hosting_worker_checkpoint(cluster, keys, net):
    """Real worker and canonical TLS/delegation handler, on a no-job lab only.

    The authority fixture deliberately denies publication dispatch and preview
    operations. This is not a qualification of the full Build authority process.
    """
    import ipaddress
    import re
    import coordinated_database as db
    if sql('SELECT count(*) FROM "BuildRun" WHERE provider LIKE \'zoebuild-hosted-%\'')!='0':
        raise RuntimeError('LAB_HOSTING_COMMANDS_PRESENT')
    role_names=('zoeskoul_app','zoehosting_worker')
    role_rows=json.loads(sql("SELECT jsonb_object_agg(rolname,jsonb_build_object('password',rolpassword,'safe',rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))) FROM pg_authid WHERE rolname IN ('zoeskoul_app','zoehosting_worker')"))
    if set(role_rows)!=set(role_names) or not all(r['safe'] for r in role_rows.values()):
        raise RuntimeError('LAB_AUTHORITY_ROLE_DRIFT')
    if sql("SELECT count(*) FROM pg_stat_activity WHERE usename IN ('zoeskoul_app','zoehosting_worker')")!='0':
        raise RuntimeError('LAB_AUTHORITY_ALREADY_IN_USE')
    if sql("SELECT has_schema_privilege('zoeskoul_app','public','USAGE') AND has_database_privilege('zoeskoul_app','zoeskoul','CONNECT')")!='t':
        raise RuntimeError('LAB_AUTHORITY_ROLE_SCOPE')
    had_execute=sql("SELECT has_function_privilege('zoeskoul_app','public.hosting_delegate(uuid,text,text,text)','EXECUTE')")=='t'
    for r in role_rows.values():
        p=r['password']
        if p is not None and not re.fullmatch(r'SCRAM-SHA-256\$[0-9]+:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+',p):
            raise RuntimeError('LAB_AUTHORITY_PASSWORD_FORMAT')
    configs=[c for c in net['IPAM']['Config'] if ':' not in c['Subnet']]
    if len(configs)!=1:raise RuntimeError('LAB_NETWORK_ADDRESS_SCOPE')
    subnet=ipaddress.ip_network(configs[0]['Subnet'])
    if not subnet.is_private or subnet.num_addresses<16:raise RuntimeError('LAB_NETWORK_ADDRESS_SCOPE')
    used={v['IPv4Address'].split('/')[0] for v in net['Containers'].values()}
    used.add(configs[0].get('Gateway'))
    ip=next((str(subnet.broadcast_address-i) for i in range(2,15) if str(subnet.broadcast_address-i) not in used),None)
    if not ip:raise RuntimeError('LAB_AUTHORITY_ADDRESS_UNAVAILABLE')
    folder=remote('mktemp','-d','/tmp/'+lab+'.hosting.XXXXXXXX')
    newpw={r:secret() for r in role_names}
    delegate=secret()
    def url(role):return 'postgresql://'+role+':'+newpw[role]+'@zoeskoul-postgres17:5432/zoeskoul'
    def change(action,target):
        snap=json.loads(sql(hosting.SNAPSHOT))
        if (snap['cluster']!=cluster or snap['schema']!=schema.inventory(root) or snap['tickets'] or not snap['clean']):
            raise RuntimeError('LAB_HOSTING_GATE_DRIFT')
        sql(hosting.transaction(dict(action=action,target=target,ticket=None,snapshot=snap)))
    def stop_new(name):
        cid=lab+'-'+name
        if cid not in names:return
        if docker('inspect','--format','{{index .Config.Labels "zoe.acceptance"}}',cid)!=lab:
            raise RuntimeError('LAB_CLEANUP_SCOPE')
        if docker('inspect','--format','{{.State.Running}}',cid)=='true':docker('stop','--time','45',cid)
        docker('rm','-v',cid)
        names.remove(cid)
    opts=['--init','--read-only','--tmpfs','/tmp:mode=1777,size=64m','--cap-drop','ALL',
          '--security-opt','no-new-privileges','--pids-limit','128']
    roles_changed=False
    try:
        remote('bash','-c',r'''set -euo pipefail
umask 077
cd "$1"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=zoe-lab-ca -keyout ca-key.pem -out ca.pem >/dev/null 2>&1
openssl req -newkey rsa:2048 -nodes -subj /CN=zoe-lab-authority -keyout key.pem -out leaf.csr >/dev/null 2>&1
printf 'subjectAltName=IP:%s\nextendedKeyUsage=serverAuth\n' "$2" > leaf.ext
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -days 1 -extfile leaf.ext -out cert.pem >/dev/null 2>&1
openssl verify -CAfile ca.pem -verify_ip "$2" cert.pem
rm ca-key.pem ca.srl leaf.csr leaf.ext
chmod 644 ca.pem cert.pem
''','lab-tls',folder,ip)
        # The Hosting image intentionally omits the Build HTTP gateway.
        # Read the exact shipped implementation from the verified Build image
        # in a disposable, network-disabled container. Mount only this module
        # into the authority fixture, never into the actual Hosting worker.
        gateway_path='/app/apps/zoebuild/scripts/zoebuild-private-authority-gateway.cjs'
        gateway_source=docker('run','--rm','--pull','never','--network','none',
            '--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
            '--label','zoe.acceptance='+lab,'--entrypoint','/bin/cat',
            images['zoebuild'],gateway_path,timeout=240)
        if 'module.exports={createAuthorityGateway' not in gateway_source:
            raise RuntimeError('LAB_SHIPPED_GATEWAY_INVALID')
        gateway_file=folder+'/zoebuild-private-authority-gateway.cjs'
        remote('python3','-c','import os,sys; os.umask(0o077); open(sys.argv[1],"x").write(sys.stdin.read())',
            gateway_file,body=gateway_source+'\n')
        print('LAB_SHIPPED_BUILD_GATEWAY_LOADED',flush=True)
        sql('BEGIN;\n'+''.join(f"ALTER ROLE {r} PASSWORD '{db.scram(newpw[r])}';\n" for r in role_names)+
            ('' if had_execute else 'GRANT EXECUTE ON FUNCTION public.hosting_delegate(uuid,text,text,text) TO zoeskoul_app;\n')+'COMMIT;')
        roles_changed=True
        address=ip+':33004'
        # Use the shipped gateway and commandHandler, with a fail-closed
        # dispatch callback. No synthetic 204 responder or provider work.
        js=r'''
const {getPrismaClient,createHostingJournalClient}=require('@zoeskoul/db');
const {commandHandler}=require('./src/authority/delegation');
const {createAuthorityGateway}=require('../zoebuild/scripts/zoebuild-private-authority-gateway.cjs');
const {readAuthorityTls}=require('../zoebuild/scripts/zoebuild-production-services.cjs');
const authority=getPrismaClient(), worker=createHostingJournalClient();
const host=process.env.ZOEBUILD_INTERNAL_AUTHORITY_HOST;
const gateway=createAuthorityGateway({authorityHost:host,privateOnly:true,tlsOptions:readAuthorityTls(host),
 handleAuthority:async()=>new Response(null,{status:403}),
 handleHosting:commandHandler(authority,worker,async()=>{throw Error('LAB_DISPATCH_FORBIDDEN')})});
gateway.listen(33004,'0.0.0.0',()=>console.log('LAB_CANONICAL_TLS_HANDLER_LISTENING'));
let closing=false;
async function close(){if(closing)return;closing=true;await gateway.drainAuthority();await Promise.all([authority.$disconnect(),worker.$disconnect()]);}
process.once('SIGTERM',()=>close().catch(()=>{process.exitCode=1}));
'''
        authority_env=dict(NODE_ENV='production',DATABASE_URL=url('zoeskoul_app'),
            ZOEHOSTING_JOURNAL_PASSWORD=newpw['zoehosting_worker'],ZOEHOSTING_DELEGATE_SECRET=delegate,
            ZOEBUILD_INTERNAL_AUTHORITY_HOST=address)
        cid=lab+'-hosting-authority-fixture'
        docker('run','--pull','never','--name',cid,'--network',lab,'--ip',ip,
            '--label','zoe.acceptance='+lab,'--env-file','/dev/stdin','-d',*opts,
            '-v',folder+':/run/zoebuild-authority-tls:ro',
            '--mount','type=bind,src='+gateway_file+',dst='+gateway_path+',readonly',
            '--no-healthcheck',images['zoehosting'],
            'node','--import','tsx','-e',js,body=''.join(k+'='+v+'\n' for k,v in authority_env.items()),timeout=1500)
        names.append(cid)
        for _ in range(90):
            if docker('inspect','--format','{{.State.Running}}',cid)!='true':raise RuntimeError('LAB_TLS_HANDLER_EXITED')
            if 'LAB_CANONICAL_TLS_HANDLER_LISTENING' in docker('logs','--tail','20',cid):break
            time.sleep(2)
        else:raise RuntimeError('LAB_TLS_HANDLER_TIMEOUT')
        env=dict(NODE_ENV='production',ZOEHOSTING_PROCESS='worker',DATABASE_URL=url('zoehosting_worker'),
            ZOEHOSTING_DELEGATE_SECRET=delegate,ZOEBUILD_INTERNAL_AUTHORITY_HOST=address,
            ZOESTORAGE_HOSTING_SECRET=keys['HOSTING'],ZOESTORAGE_SOURCE_SECRET=keys['SOURCE'],
            ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078',ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID=cluster,
            ZOEBUILD_HOSTED_FENCED_PRODUCTION='1',ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY='1',
            ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN='https://example.org',
            ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN='https://build.example.com',
            ZOEBUILD_PUBLICATION_STORAGE_MODE='remote',ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT='1')
        lane='zoehosting-worker'
        # main.ts deliberately redacts unexpected errors. Probe the same
        # shipped dependencies with the same restricted identity and TLS
        # configuration before launching its unchanged startup command.
        # Never start the publication supervisor from this diagnostic.
        probe=r'''
const {registerHooks}=require('node:module');
const {pathToFileURL}=require('node:url');
let stage='server-only-hook', db;
(async()=>{
 const marker=pathToFileURL(require.resolve('next/dist/compiled/server-only/empty.js')).href;
 registerHooks({resolve(specifier,context,next){return specifier==='server-only'?{url:marker,shortCircuit:true}:next(specifier,context)}});
 stage='database-config';
 const {hostingDatabaseUrl,hostingDatabasePrivileges}=require('./src/authority/databasePrivileges');
 hostingDatabaseUrl(process.env,'worker');
 db=require('@zoeskoul/db').prisma;
 stage='database-connect';
 await db.$queryRaw`SELECT current_user`;
 stage='database-privileges';
 if(!await hostingDatabasePrivileges(db,'worker'))throw Error('HOSTING_DATABASE_PRIVILEGES');
 console.log('HOSTING_WORKER_DIAGNOSTIC_DB_PASS');
 stage='delegation-import';
 const {sendCommand}=require('./src/authority/delegation');
 stage='delegation-tls';
 if(!await sendCommand())throw Error('HOSTING_AUTHORITY_UNAVAILABLE');
 console.log('HOSTING_WORKER_DIAGNOSTIC_TLS_PASS');
 stage='publication-supervisor-import';
 const supervisor=require('./src/publication/hostedPublicationCommand');
 if(typeof supervisor.startHostedPublicationSupervisor!=='function')throw Error('HOSTING_SUPERVISOR_EXPORT_MISSING');
 console.log('HOSTING_WORKER_DIAGNOSTIC_IMPORT_PASS');
})().catch(e=>{
 const code=String(e?.code||e?.name||'Error');
 const msg=String(e?.message||'');
 // Only emit bounded known error codes and module specifiers, never URLs,
 // connection strings, SQL parameters or environment values.
 const missing=msg.match(/Cannot find (?:module|package) ['"]([@A-Za-z0-9_./-]+)['"]/);
 const known=/^(?:HOSTING_[A-Z_]+|PRODUCTION_SERVICE_CONFIGURATION_INVALID)$/.test(msg)?msg:'';
 console.error('HOSTING_WORKER_DIAGNOSTIC_FAILED',JSON.stringify({stage,code:/^[A-Za-z0-9_]{1,64}$/.test(code)?code:'Error',known,missing:missing?.[1]?.slice(0,240)}));
 process.exitCode=1;
}).finally(async()=>{if(db)await db.$disconnect()});
'''
        ca_mount=folder+'/ca.pem:/run/zoebuild-authority-tls/ca.pem:ro'
        print('HOSTING_WORKER_DIAGNOSTIC_BEGIN',flush=True)
        print(docker('run','--rm','--pull','never','--network',lab,
            '--label','zoe.acceptance='+lab,'--env-file','/dev/stdin',*opts,
            '--no-healthcheck','-v',ca_mount,images['zoehosting'],
            'node','--import','tsx','-e',probe,
            body=''.join(k+'='+v+'\n' for k,v in env.items()),timeout=240),flush=True)
        start(lane,images['zoehosting'],env,*opts,'-v',ca_mount)
        ready='http://127.0.0.1:8079/ready'
        preflight='http://127.0.0.1:8079/preflight'
        wait_ready(lane,preflight,cold_start=True)
        def closed():
            status=docker('exec',lab+'-'+lane,'node','-e',"fetch('"+ready+"',{signal:AbortSignal.timeout(10000)}).then(r=>console.log(r.status))")
            if status!='503':raise RuntimeError('LAB_HOSTING_WORKER_CLOSED_GATE')
        closed()
        print('HOSTING_WORKER_CLOSED_PASS',flush=True)
        docker('exec',lab+'-'+lane,'node','--import','tsx','-e',r'''
const {sendCommand}=require('./src/authority/delegation');
(async()=>{if(!await sendCommand())throw Error('LAB_VALID_DELEGATE_REJECTED');
process.env.ZOEHOSTING_DELEGATE_SECRET='0'.repeat(64);
try{await sendCommand()}catch(e){if(e.message==='HOSTING_AUTHORITY_UNCONFIRMED')return;throw e}
throw Error('LAB_BAD_DELEGATE_ACCEPTED');})().catch(e=>{console.error(e.message);process.exit(1)});
''')
        print('HOSTING_WORKER_TLS_AUTH_PASS',flush=True)
        change('open','private')
        wait_ready(lane,ready,cold_start=True)
        print('HOSTING_WORKER_OPEN_PASS',flush=True)
        docker('restart','--time','45',lab+'-'+lane,timeout=240)
        wait_ready(lane,ready,cold_start=True)
        print('HOSTING_WORKER_RESTART_PASS',flush=True)
        docker('stop','--time','45',lab+'-'+lane)
        change('close','closed')
        docker('start',lab+'-'+lane)
        wait_ready(lane,preflight,cold_start=True)
        closed()
        print('HOSTING_WORKER_RECLOSED_PASS',flush=True)
    except Exception:
        for cid in names[:]:
            try:
                print('HOSTING_LAB_STATE',cid,docker('inspect','--format','{{json .State}}',cid),flush=True)
                print(docker('logs','--tail','25',cid),flush=True)
            except Exception:pass
        raise
    finally:
        stop_new('zoehosting-worker')
        stop_new('hosting-authority-fixture')
        if roles_changed:
            snap=json.loads(sql(hosting.SNAPSHOT))
            if snap['mode']=='private':change('close','closed')
            if snap['tickets']:raise RuntimeError('LAB_HOSTING_TICKET_REVIEW_REQUIRED')
            restore=[]
            for r in role_names:
                value=role_rows[r]['password']
                restore.append(f"ALTER ROLE {r} PASSWORD "+('NULL' if value is None else "'"+value+"'")+';')
            if not had_execute:restore.append('REVOKE EXECUTE ON FUNCTION public.hosting_delegate(uuid,text,text,text) FROM zoeskoul_app;')
            sql('BEGIN;\n'+'\n'.join(restore)+'\nCOMMIT;')
        # Remove only the files created in the fresh private fixture directory.
        remote('bash','-c','set -eu; cd "$1"; rm -f ca.pem cert.pem key.pem ca-key.pem ca.srl leaf.csr leaf.ext zoebuild-private-authority-gateway.cjs; cd /; rmdir "$1"','lab-cleanup',folder)
    print('HOSTING_WORKER_TLS_GATE_RESTART_PASS',flush=True)


def resume_central(cohort, *, hosting_worker_only=False):
    """Resume an abandoned synthetic Storage cohort, never a production host.

    Only the base checkpoint plus a contiguous AI startup prefix is accepted. Existing containers
    and their network are preserved; no migration or grant replay occurs.
    """
    import re
    from urllib.parse import urlsplit
    import coordinated_database as db
    global lab
    if host!='zlab-web' or not re.fullmatch(r'zoe-check-[0-9a-f]{12}',cohort):
        raise RuntimeError('INVALID_LAB_COHORT')
    lab=cohort
    required={'zoeskoul-postgres17':pg,'payment':images['payment'],
              'accounts':images['accounts'],'public-shell':images['zoemail'],
              'zoestorage':images['zoestorage']}
    found=set(docker('ps','-a','--filter','label=zoe.acceptance='+lab,'--format','{{.Names}}').splitlines())
    base={lab+'-'+n for n in required}
    prefix=[n for n,_ in AI_START_ORDER]
    extra=found-base
    count=len(extra)
    if not base<=found or count>len(prefix) or extra!={lab+'-'+n for n in prefix[:count]}:
        raise RuntimeError('LAB_CHECKPOINT_NOT_EXACT: '+','.join(sorted(found)))
    existing=set(prefix[:count])
    required.update({n:images['zoeai'] for n in existing})
    net=json.loads(docker('network','inspect',lab))[0]
    rows={n:json.loads(docker('inspect',lab+'-'+n))[0] for n in required}
    attached={v['Name'] for v in net['Containers'].values()}
    running={lab+'-'+n for n,row in rows.items() if row['State']['Running']}
    if not net['Internal'] or not running<=attached<=found:
        raise RuntimeError('LAB_NETWORK_NOT_ISOLATED')
    for n,row in rows.items():
        if (row['Config']['Image']!=required[n] or row['Config']['Labels'].get('zoe.acceptance')!=lab
            or row['Image']!=docker('image','inspect','--format','{{.Id}}',required[n])
            or set(row['NetworkSettings']['Networks'])!={lab} or row['HostConfig']['PortBindings']
            or row['HostConfig']['Privileged']):
            raise RuntimeError('LAB_CHECKPOINT_DRIFT:'+n)
        if not row['State']['Running']:
            if n in existing:
                print('EXISTING_AI_STATE',n,row['State']['Status'],row['State']['ExitCode'],flush=True)
                print(docker('logs','--tail','40',lab+'-'+n),flush=True)
            raise RuntimeError('LAB_CHECKPOINT_NOT_RUNNING:'+n)
    pgrow=rows['zoeskoul-postgres17']
    if pgrow['Mounts'] and any(m['Type']!='tmpfs' for m in pgrow['Mounts']):
        raise RuntimeError('LAB_DATABASE_NOT_DISPOSABLE')
    if '/var/lib/postgresql/data' not in (pgrow['HostConfig']['Tmpfs'] or {}):
        raise RuntimeError('LAB_DATABASE_NOT_TMPFS')
    env=dict(v.split('=',1) for v in rows['zoestorage']['Config']['Env'])
    keys={k:env['ZOESTORAGE_'+k+'_SECRET'] for k in ['BUILD','AI','HOSTING','SOURCE']}
    u=urlsplit(env['ZOESTORAGE_DATABASE_URL'])
    if (u.scheme!='postgresql' or u.username!='zoestorage_runtime' or u.hostname!='zoeskoul-postgres17'
        or u.port!=5432 or u.path!='/zoeskoul' or not re.fullmatch('[a-f0-9]{64}',u.password or '')
        or not all(re.fullmatch('[a-f0-9]{64}',v) for v in keys.values())):
        raise RuntimeError('LAB_STORAGE_CONFIG_DRIFT')
    cluster=sql('SELECT system_identifier FROM pg_control_system()')
    snapshot=json.loads(sql(hosting.SNAPSHOT))
    if (not cluster.isdigit() or cluster==db.SYSTEM or snapshot['cluster']!=cluster
        or snapshot['database']!='zoeskoul' or snapshot['schema']!=schema.inventory(root)
        or not snapshot['clean'] or snapshot['mode']!='closed' or snapshot['tickets']
        or schema.role_state(json.loads(sql(schema.ROLE_SQL)))!='active'):
        raise RuntimeError('LAB_DATABASE_CHECKPOINT_DRIFT')
    wait_ready('zoestorage','http://127.0.0.1:8078/ready')
    if hosting_worker_only:
        hosting_worker_checkpoint(cluster,keys,net)
        return
    # Keep every existing consumer's credentials and mounted fixtures. No
    # gateway password rotation or recreation when adopting an AI prefix.
    adopted=None
    pw={r:secret() for r in schema.ROLES};pw['zoestorage_runtime']=u.password
    preserved={'zoestorage_runtime'}
    if existing:
        gateway=rows['zoeai']
        ge=dict(v.split('=',1) for v in gateway['Config']['Env'])
        ai={k:ge[k] for k in ('ZOEAI_DATABASE_URL','ZOEAI_DATA_KEY','NODE_ENV','OPENAI_API_KEY','ZOEBUILD_LIVE_WEB_SEARCH')}
        build_secret=ge['ZOEAI_BUILD_SECRET']
        au=urlsplit(ai['ZOEAI_DATABASE_URL'])
        if (au.scheme!='postgresql' or au.username!='zoeai_runtime' or au.hostname!='zoeskoul-postgres17'
            or au.port!=5432 or au.path!='/zoeskoul' or au.query or au.fragment
            or not all(re.fullmatch('[a-f0-9]{64}',v or '') for v in
                       (au.password,ai['ZOEAI_DATA_KEY'],ai['OPENAI_API_KEY'],build_secret))
            or ai['NODE_ENV']!='production' or ai['ZOEBUILD_LIVE_WEB_SEARCH']!='1'):
            raise RuntimeError('LAB_AI_CONFIG_DRIFT')
        def mount_map(row):
            mounts=[m for m in row['Mounts'] if not (m['Type']=='tmpfs' and m['Destination']=='/tmp')]
            if any(m['Type']!='bind' or m['RW'] for m in mounts):
                raise RuntimeError('LAB_AI_MOUNT_DRIFT')
            return {m['Destination']:m['Source'] for m in mounts}
        gm=mount_map(gateway)
        billing_path=gm[manifest.BILLING_TARGET];gemini_path=gm[GEMINI_TARGET]
        folder_path=str(Path(billing_path).parent)
        if (not re.fullmatch('/tmp/'+lab+r'(?:\.resume)?\.[A-Za-z0-9]{8}',folder_path)
            or billing_path!=folder_path+'/billing'
            or gemini_path!=folder_path+'/zoebuild-video-gemini.json'):
            raise RuntimeError('LAB_AI_FIXTURE_PATH_DRIFT')
        for name,lanes in AI_START_ORDER:
            if name not in existing:continue
            expected_env,expected_mounts=ai_lane_spec(name,lanes,ai,build_secret,keys,billing_path,gemini_path)
            row=rows[name]
            actual_env=dict(v.split('=',1) for v in row['Config']['Env'])
            if (any(actual_env.get(k)!=v for k,v in expected_env.items()) or mount_map(row)!=expected_mounts
                or not row['HostConfig']['ReadonlyRootfs']):
                raise RuntimeError('LAB_AI_LANE_DRIFT:'+name)
            wait_ready(name,'http://127.0.0.1:8080/health/ready',cold_start=True)
        pw['zoeai_runtime']=au.password
        preserved.add('zoeai_runtime')
        adopted=(ai,build_secret,billing_path,gemini_path,existing)
        print('LAB_AI_CHECKPOINT_ACCEPTED',','.join(sorted(existing)),flush=True)
    if set(docker('ps','-a','--filter','label=zoe.acceptance='+lab,'--format','{{.Names}}').splitlines())!=found:
        raise RuntimeError('LAB_CHECKPOINT_CHANGED_DURING_REVIEW')
    sql('BEGIN;\n'+''.join(f"ALTER ROLE {r} PASSWORD '{db.scram(pw[r])}';\n" for r in schema.ROLES if r not in preserved)+'COMMIT;')
    def url(r):return 'postgresql://'+r+':'+pw[r]+'@zoeskoul-postgres17:5432/zoeskoul'
    def change(action,mode):
        snap=json.loads(sql(hosting.SNAPSHOT))
        if snap['cluster']!=cluster or snap['schema']!=schema.inventory(root):
            raise RuntimeError('LAB_DATABASE_CHECKPOINT_DRIFT')
        sql(hosting.transaction(dict(action=action,target=mode,ticket=None,snapshot=snap)))
    folder=remote('mktemp','-d','/tmp/'+lab+'.resume.XXXXXXXX')
    fixtures=[];billing=folder+'/billing'
    def fixture(name,doc):
        path=folder+'/'+name
        remote('python3','-c','import os,sys; os.umask(0o077); open(sys.argv[1],"x").write(sys.stdin.read())',path,body=json.dumps(doc))
        fixtures.append(path)
        return path
    opts=['--init','--read-only','--tmpfs','/tmp:mode=1777,size=64m','--cap-drop','ALL',
          '--security-opt','no-new-privileges','--pids-limit','128']
    print('LAB_STORAGE_CHECKPOINT_ACCEPTED',flush=True)
    try:
        central_tail(folder,fixture,url,cluster,keys,opts,change,billing,adopted)
    except Exception:
        for name in [*(lab+'-'+n for n in sorted(existing)),*names]:
            try:
                print('CENTRAL_STATE',name,docker('inspect','--format','{{json .State}}',name),flush=True)
                result=subprocess.run([*ssh,host,shlex.join(['docker','logs','--tail','40',name])],text=True,input='',stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=90)
                print(result.stdout[-8000:],flush=True)
            except Exception:pass
        raise
    finally:
        # Only new containers are registered in names. Preserve the old lab.
        for name in reversed(names):
            if docker('inspect','--format','{{index .Config.Labels "zoe.acceptance"}}',name)==lab:
                docker('stop','--time','45',name);docker('rm','-v',name)
        snap=json.loads(sql(hosting.SNAPSHOT))
        if snap['mode']=='private' and not snap['tickets']:change('close','closed')
        for path in fixtures:remote('unlink',path)
        remove_billing(billing)
        remote('rmdir',folder)


def run(await_import):
    if pg not in docker('image','ls','--digests','--format','{{.Repository}}@{{.Digest}}').splitlines():
        if len(set(docker('image','ls','-q','postgres').splitlines()))>=2:
            raise RuntimeError('No free image slot')
        remote('timeout','1500','docker','pull','-q',pg,timeout=1560)
    folder=None
    fixtures=[]
    billing=None
    docker('network','create','--internal',lab)
    try:
        password=secret()
        start('zoeskoul-postgres17',pg,dict(POSTGRES_PASSWORD=password),
              '--tmpfs','/var/lib/postgresql/data:rw,size=1g')
        for _ in range(60):
            try:
                version=docker('exec',names[0],'pg_isready','-h','127.0.0.1','-U','postgres')
                if 'accepting connections' in version:break
            except subprocess.CalledProcessError:pass
            time.sleep(2)
        else:raise RuntimeError('PostgreSQL not ready')
        version=docker('exec',names[0],'psql','-U','postgres','-XAtqw','-c','show server_version_num')
        if int(version)//10000!=17:raise RuntimeError('PostgreSQL version mismatch')
        print('POSTGRESQL',version,flush=True)
        cluster=docker('exec',names[0],'psql','-U','postgres','-XAtqw','-c','select system_identifier from pg_control_system()')
        ip=docker('inspect','--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',names[0])
        import ipaddress
        assert ipaddress.ip_address(ip).is_private
        tunnel=subprocess.Popen(['ssh','-F',ssh[-1],'-o','BatchMode=yes',
            '-o','ExitOnForwardFailure=yes','-N','-L','127.0.0.1:58463:'+ip+':5432',host])
        try:
            import socket
            for _ in range(100):
                if tunnel.poll() is not None:raise RuntimeError('No lab tunnel')
                try:
                    with socket.create_connection(('127.0.0.1',58463),timeout=1):break
                except OSError:time.sleep(1)
            else:raise RuntimeError('Lab tunnel timeout')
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
        if await_import:await_images()
        payment(opts)
        origin='https://accounts.zoeskoul.com'
        accounts=dict(NODE_ENV='production',AUTH_URL=origin,NEXTAUTH_URL=origin,AUTH_SECRET=secret(),
            ZOESKOUL_ACCOUNTS_ENTRY_ENABLED='true',ZOESKOUL_ACCOUNTS_CENTRAL_PROD='true',
            ZOESKOUL_ACCOUNTS_CENTRAL_DEV='false',ZOESKOUL_ACCOUNTS_CENTRAL_STAGING='false',
            ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY='reauthenticate',
            ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN='https://zoeskoul.com',ZOESKOUL_ACCOUNTS_ORIGIN=origin)
        start('accounts',images['accounts'],accounts,*opts)
        start('public-shell',images['zoemail'],runtime.SHELL_FLAGS,*opts)
        wait_ready('accounts','http://127.0.0.1:3005/api/health')
        docker('exec',lab+'-accounts','node','-e',"fetch('http://127.0.0.1:3005/api/health').then(r=>r.json()).then(j=>{if(!j.oauthAuthority||!j.ok||j.mode!=='central-authority-configured')process.exit(1)})")
        wait_ready('public-shell','http://127.0.0.1:3006/')
        keys={k:secret() for k in ['BUILD','AI','HOSTING','SOURCE']}
        folder=remote('mktemp','-d','/tmp/'+lab+'.XXXXXXXX')
        def fixture(name,doc):
            path=folder+'/'+name
            remote('python3','-c',
                'import os,sys; os.umask(0o077); open(sys.argv[1],"x").write(sys.stdin.read())',path,
                body=json.dumps(doc))
            fixtures.append(path)
            return path
        r2=[]
        for lane in ['zoebuild-media','zoebuild-publish','zoemail']:
            r2+=['-v',folder+'/'+lane+'-r2.json:/home/node/.zoeskoul/secrets/'+lane+'-r2.json:ro']
            fixture(lane+'-r2.json',dict(accountId=secret()[:32],bucket=lane,
                accessKeyId=secret()[:32],secretAccessKey=secret()))
        start('zoestorage',images['zoestorage'],dict(HOME='/home/node',ZOESTORAGE_BIND='private',
            ZOESTORAGE_MAIL_ENABLED='1',ZOESTORAGE_PUBLICATION_ENABLED='1',ZOESTORAGE_RECLAMATION_ENABLED='0',
            ZOESTORAGE_DATABASE_URL=url('zoestorage_runtime'),**{'ZOESTORAGE_'+k+'_SECRET':v for k,v in keys.items()}),
            *opts,*r2)
        wait_ready('zoestorage','http://127.0.0.1:8078/ready')
        billing=folder+'/billing'
        central_tail(folder,fixture,url,cluster,keys,opts,change,billing)
    finally:
        cleanup()
        for path in fixtures:remote('unlink',path)
        if billing:
            remove_billing(billing)
        if folder:remote('rmdir',folder)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--lab-dir',type=Path,required=True)
    parser.add_argument('--role',choices=['web','infra'],default='web')
    parser.add_argument('--await-import',action='store_true')
    parser.add_argument('--verify-only',action='store_true')
    parser.add_argument('--resume-central',metavar='LAB_COHORT')
    parser.add_argument('--hosting-worker-only',action='store_true')
    runner_subset=parser.add_mutually_exclusive_group()
    runner_subset.add_argument('--learning-only',action='store_true')
    runner_subset.add_argument('--build-only',action='store_true')
    frontend_subset=parser.add_mutually_exclusive_group()
    frontend_subset.add_argument('--frontends-only',action='store_true')
    frontend_subset.add_argument('--build-frontend-only',action='store_true')
    args=parser.parse_args()
    host='zlab-'+args.role
    ssh+=['-F',str(args.lab_dir.resolve()/('ssh-'+args.role))]
    verify_host()
    if args.hosting_worker_only and not args.resume_central:
        parser.error('--hosting-worker-only requires --resume-central')
    if args.resume_central and (args.role!='web' or args.verify_only or args.await_import or args.frontends_only or args.build_frontend_only or args.learning_only or args.build_only):
        parser.error('--resume-central requires an isolated Web checkpoint only')
    if args.await_import and (args.role!='web' or args.verify_only):
        parser.error('--await-import is only for a Web rehearsal')
    if ((args.learning_only or args.build_only) and args.role!='infra') or ((args.frontends_only or args.build_frontend_only) and args.role!='web'):
        parser.error('Selected probe does not match the lab role')
    if not args.await_import:verify_images()
    if not args.verify_only:
        if args.role=='infra':run_runners(args.learning_only,args.build_only)
        elif args.frontends_only or args.build_frontend_only:
            if args.await_import:await_images()
            frontends(args.build_frontend_only)
        elif args.resume_central:resume_central(args.resume_central,hosting_worker_only=args.hosting_worker_only)
        else:run(args.await_import)
