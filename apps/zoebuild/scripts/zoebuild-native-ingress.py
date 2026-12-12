#!/usr/bin/env python3
"""Canonical development-only persistent ingress, invoked by startup-health.
The Mac sends reviewed source and the existing signing key over authenticated SSH
stdin. No secrets are passed on the command line or written to startup output.
"""
import base64, runpy, contextlib, io, fcntl, hashlib, http.client, json, os, re, secrets, shlex, socket, ssl, stat, subprocess, sys, tempfile, time
from pathlib import Path

CADDY='zoebuild-origin-m4-dev-ingress'
SIGNER='zoebuild-origin-dev-commerce-signer'
VOLUME='zoebuild-origin-m4-dev-tls'
LABEL='io.zoeskoul.origin-m4.dev-only'
OWNER='io.zoeskoul.native-ingress.lifecycle'
CADDY_IMAGE='sha256:e70b164da81ef698b3ad19af799ea6086ce6d9e48ed4079eb9fe26f6fbf14ee5'
RUNNER_IMAGE='sha256:2a0127937b3aff2ff6e9486ee51e71653f27492415cfdd17de76fc3a647ba9f7'
# Signer has an independent immutable runtime image; no reason to recreate it.
SIGNER_IMAGE='sha256:95134a4b54b5cabd559668b8757ba2b9c4e207d9a30b4e65a8776b664be26eea'
CORE_PIN='73d7a3aed3bfdf6b9897e07a4287808bf643f8a18e4a163502f2161c0f4748d1'
CORE_PATH='zoe-infra/hosts/zoebuild/ingress-signer/signer-core.mjs'
FILES=('Caddyfile','signer-core.mjs','zoebuild-native-tls-ask.mjs','zoebuild-native-commerce-signer.mjs')
D=['docker','--host','unix:///var/run/docker.sock']
SSH=['/usr/bin/ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ConnectTimeout=7','-o','ControlMaster=no','-o','ControlPath=none','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2']

def need(ok,code):
    if not ok: raise RuntimeError(code)
def sha(b): return hashlib.sha256(b).hexdigest()
def output(state): print('NATIVE_INGRESS_LIFECYCLE='+state,flush=True)
def cmd(args, timeout=20, data=None):
    r=subprocess.run(args,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    need(r.returncode==0,'COMMAND_FAILED_'+str(args[0]).split('/')[-1].upper())
    return r.stdout
def docker(*args,timeout=20): return cmd(D+list(args),timeout)
def inspect(kind,name): return json.loads(docker(kind,'inspect',name))[0]
def file_read(p,mode=None):
    s=p.lstat(); need(p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and s.st_size<1024*1024 and not s.st_mode&0o022,'UNSAFE_FILE')
    if mode is not None: need(stat.S_IMODE(s.st_mode)==mode,'UNSAFE_FILE_MODE')
    return p.read_bytes()
def private_dir(p):
    s=p.lstat(); need(p.resolve()==p and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,'UNSAFE_STATE_DIR')
def env_map(values): return dict(v.split('=',1) for v in values or [])
def ca_digest(data): return sha(ssl.PEM_cert_to_DER_cert(data.decode('ascii')))
def port_state(port):
    rows=cmd(['ss','-H','-ltn',f'sport = :{port}']).decode().splitlines()
    if not rows: return 'MISSING'
    return 'READY' if len(rows)==1 and rows[0].split()[3]==f'127.0.0.1:{port}' else 'CONFLICT'
def probe(port, method, path, expected, headers=None):
    conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
    try:
        conn.request(method,path,headers=headers or {}); r=conn.getresponse(); return r.status==expected
    except (OSError,http.client.HTTPException): return False
    finally: conn.close()
def read_key(p):
    raw=file_read(p,0o600).decode(); lines=[x for x in raw.splitlines() if re.match(r'^\s*(?:export\s+)?ZOEBUILD_BUYER_IP_SIGNING_KEY\s*=',x)]
    need(len(lines)==1 and re.fullmatch(r'ZOEBUILD_BUYER_IP_SIGNING_KEY=[0-9a-f]{64}',lines[0]),'EXISTING_SIGNING_KEY_REQUIRED')
    key=lines[0].split('=',1)[1]; need(os.environ.get('ZOEBUILD_BUYER_IP_SIGNING_KEY',key)==key,'SIGNING_KEY_OVERRIDE')
    return key

def ssh_request(payload):
    cfg=cmd(['/usr/bin/ssh','-G','zoeskoul-dev']).decode()
    need(not re.search(r'^(localforward|remoteforward|dynamicforward) ',cfg,re.M),'UNEXPECTED_SSH_FORWARDS')
    source=base64.b64encode(file_read(Path(__file__).resolve())).decode()
    remote='python3 -B -c '+shlex.quote('import base64;exec(compile(base64.b64decode('+repr(source)+'),"<native-ingress>","exec"))')+' --vm'
    r=subprocess.run(SSH+['zoeskoul-dev',remote],input=json.dumps(payload).encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=110)
    status=r.stdout.decode('ascii',errors='ignore').strip()
    need(re.fullmatch(r'(NATIVE_INGRESS_LIFECYCLE|RUNNER_LIFECYCLE)=[A-Z0-9_]+',status),'VM_INGRESS_INSPECTION_UNAVAILABLE')
    print(status,flush=True);return r.returncode

def local(mode):
    need(sys.platform=='darwin' and os.getuid()!=0,'MAC_DEVELOPMENT_ONLY')
    root=Path(__file__).resolve().parents[3]; scripts=Path(__file__).resolve().parent
    need(root==Path.home()/'Documents/NextJSProject/zoeskoul-web-infra','CHECKOUT_IDENTITY')
    need(os.environ.get('NODE_ENV')!='production','PRODUCTION_REFUSED')
    core=file_read(root/CORE_PATH); need(sha(core)==CORE_PIN,'SIGNER_CORE_PIN_MISMATCH')
    overlay=root/'apps/zoebuild/.env.development.local'
    cmd(['git','-C',str(root),'check-ignore','-q',str(overlay)])
    tracked=cmd(['git','-C',str(root),'ls-files','--',str(overlay)])
    need(not tracked.strip(),'SIGNING_OVERLAY_TRACKED')
    key=read_key(overlay)
    ca=ca_digest(file_read(Path.home()/'.zoeskoul/origin-m4/ubuntu-root.crt'))
    data=dict(zip(FILES,[file_read(scripts/'zoebuild-native-ingress.Caddyfile'),core,file_read(scripts/FILES[2]),file_read(scripts/FILES[3])]))
    payload={'mode':mode,'key':key,'ca':ca,'files':{n:base64.b64encode(b).decode() for n,b in data.items()}}
    return ssh_request(payload)

# Reuse the accepted activation verification functions and durable result. Do not
# recreate or change the Runner, executor, admission or deployment configuration.
# V17 supplies accepted generic verification helpers; V26 is the only active Runner authority.
ACTIVATION_PIN='709b0812c8dec17b5624ec247a02a02cc8fa4020c3906c409065f729f536b4fc'
V26_ACTIVATION_PIN='d7b126e76fdee71fb7b9c189a1eca7987344de918c6c2d15e9a0bfc7a496e452'
V26_BASELINE_PIN='117b299d7dfb9ec49511ed181ccb0719d4dfaef1aaac4b88f3f97573666f39dd'
V26_CONTAINER='617b285ca8e29db4290aca6d251eb8fd1f14e76f003394459501d3ade4ec0872'
V26_RENDERER='sha256:02c76ab9571d928ed1093f80118c74d88800fed78a90f56ec17090f2a554b161'
V26_OVERLAY='d0bd65358e224e2a8f30d55ec9c34c568f3031340332613678817d3c49db9320'

def runner_lifecycle(payload):
    home=vm_home();mode=payload['mode'];digest=payload['authorityDigest']
    need(mode in ('--runner-check','--runner-prepare') and re.fullmatch('[a-f0-9]{64}',digest),'INVALID_RUNNER_REQUEST')
    kit=home/'.zoeskoul/runner-mp4.YpaXtTVn';private_dir(kit)
    helper=home/'.zoeskoul/final7-v17.d4NVTvYO';private_dir(helper)
    script=kit/'activate-v26.py';need(sha(file_read(script))==V26_ACTIVATION_PIN,'V26_ACTIVATION_SOURCE_DRIFT')
    release=runpy.run_path(str(script))
    need(release['KIT']==kit and release['NEW']==RUNNER_IMAGE and release['OLD']=='sha256:8f562e24c1febbb0893ba5270369321e7d1785f834bbe7d320111238a6c60dd2' and release['RENDERER']==V26_RENDERER and release['OVERLAY']==V26_OVERLAY and release['RETRY']==helper/'activate-v17-retry.py','V26_ACTIVATION_CONTRACT_DRIFT')
    script=release['RETRY'];need(sha(file_read(script))==ACTIVATION_PIN,'ACTIVATION_SOURCE_DRIFT')
    a=runpy.run_path(str(script));g=a['health'].__globals__
    need(g['NEW']=='sha256:1c74eccd0034d9af31066711801eee05c2feb65b62f943c079724639176183d2' and g['NR']==V26_RENDERER,'ACTIVATION_HELPER_CONTRACT_DRIFT')
    lock=a['MARKER'].parent/'shop-final6e-activation.lock';file_read(lock)
    with file_lock(lock):
        journal=release['JOURNAL'];result=release['RESULT'];ov=release['OV']
        need((journal,result,ov)==(kit/'v26-activation-baseline.json',kit/'v26-activation-result.json',kit/'v26.compose.override.json'),'V26_ACTIVATION_PATH_DRIFT')
        need(sha(file_read(journal,0o600))==V26_BASELINE_PIN,'V26_BASELINE_PIN_DRIFT')
        record=json.loads(file_read(result,0o600))
        need(record=={'status':'activated','runnerImage':RUNNER_IMAGE,'rendererImage':V26_RENDERER,'containerId':V26_CONTAINER,'baselineSha256':V26_BASELINE_PIN,'startupWarmup':{'mode': 'published', 'elapsedMs': 99978}},'V26_ACTIVATION_RESULT_DRIFT')
        prior_closed=a['CLOSED'];v18_closed=a['MARKER'].with_name('open.gen12e-v18.closed');v19_closed=a['MARKER'].with_name('open.gen12f-v19.closed');v20_closed=a['MARKER'].with_name('open.gen12-v20.closed');v21_closed=a['MARKER'].with_name('open.gen12-v21.closed');v22_closed=a['MARKER'].with_name('open.gen12-v22.closed');v23_closed=a['MARKER'].with_name('open.gen12-v23.closed');v24_closed=a['MARKER'].with_name('open.gen12-v24.closed');v25_closed=a['MARKER'].with_name('open.gen12-v25.closed');closed=a['MARKER'].with_name('open.gen12-v26.closed')
        need(not any(os.path.lexists(p) for p in (prior_closed,v18_closed,v19_closed,v20_closed,v21_closed,v22_closed,v23_closed,v24_closed,v25_closed,closed)),'RUNNER_ADMISSION_CLOSED')
        g.update(OLD=release['OLD'],NEW=RUNNER_IMAGE,OR=V26_RENDERER,NR=V26_RENDERER,RTAG=release['TAG'],NTAG=release['RENDERER_TAG'],CLOSED=closed,OV=ov,JOURNAL=journal,RESULT=result)
        a.update(OV=ov,JOURNAL=journal,RESULT=result,CLOSED=closed,NR=V26_RENDERER)
        return runner_locked(a,mode,digest)

def runner_locked(a,mode,digest):
    journal=json.loads(file_read(a['JOURNAL'],0o600));result=json.loads(file_read(a['RESULT'],0o600))
    need(result.get('status')=='activated' and result.get('runnerImage')==RUNNER_IMAGE and result.get('rendererImage')==a['NR'] and result.get('baselineSha256')==a['sha'](a['JOURNAL']),'ACTIVATION_EVIDENCE_DRIFT')
    need(journal.get('candidateRunnerImage')==RUNNER_IMAGE and journal.get('candidateRendererImage')==a['NR'],'ACTIVATION_PAIR_DRIFT')
    c=inspect('container',a['C']);need(c['Image']==RUNNER_IMAGE and c['Id']==result['containerId'],'RUNNER_CONTAINER_DRIFT')
    files=a['active_files'](c);need(files==journal['composeFiles']+[str(a['OV'])],'RUNNER_COMPOSE_DRIFT')
    need(all(a['sha'](f)==v for f,v in journal['composePins'].items()) and a['sha'](a['OV'])==journal['overrideSha256'],'RUNNER_COMPOSE_PIN_DRIFT')
    conf=a['render'](files);need(a['digest_object'](conf)==journal['newResolvedConfigSha256'],'RUNNER_RESOLVED_CONFIG_DRIFT')
    service=conf['services']['runner'];image=inspect('image',service['image']);env=env_map(c['Config']['Env'])
    need(image['Id']==RUNNER_IMAGE and env==a['expected_env'](image,service) and env.get(a['RKEY'])==a['NR'],'RUNNER_ENVIRONMENT_DRIFT')
    need(sha(env.get('ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET','').encode())==digest,'RUNNER_AUTHORITY_SECRET_DRIFT')
    need(a['projection_hashes'](c)==journal['baselineFieldHashes'],'RUNNER_RUNTIME_PROJECTION_DRIFT')
    a['marker'](a['MARKER']);need(not os.path.lexists(a['CLOSED']),'RUNNER_ADMISSION_CLOSED')
    # Rootless socket may be inside another user's 0700 runtime directory.
    # Probe through the exact UID1001 Runner, not through Jean's filesystem
    # permissions or passwordless sudo. Only two read-only engine requests.
    restarted=not c['State']['Running']
    if restarted:
        if mode=='--runner-check':print('RUNNER_LIFECYCLE=MISSING',flush=True);return 1
        need(c['State']['Status'] in ('created','exited'),'RUNNER_STATE_UNSAFE')
        probe_executor(a['NR'],None)
        docker('start',a['C'])
        with contextlib.redirect_stdout(io.StringIO()):a['health'](True,30)
    live=a['check_live'](RUNNER_IMAGE,a['NR'],files,conf)
    need(live['Id']==c['Id'] and a['projection_hashes'](live)==journal['baselineFieldHashes'],'RUNNER_START_UNVERIFIED')
    probe_executor(a['NR'],a['C'])
    print('RUNNER_LIFECYCLE=READY',flush=True);return 0


EXECUTOR_PROBE=r"""const http=require('node:http'),fs=require('node:fs');
const path='/docker.sock'; const id=process.argv[1];
function get(url){return new Promise((resolve,reject)=>{const req=http.get({socketPath:path,path:url,timeout:4000},r=>{if(r.statusCode!==200){r.resume();reject(Error('status'));return}let n=0,b=[];r.on('data',c=>{n+=c.length;if(n>2097152)req.destroy(Error('size'));else b.push(c)});r.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(b)))}catch(e){reject(e)}});r.on('error',reject)});req.on('timeout',()=>req.destroy(Error('timeout')));req.on('error',reject)})}
(async()=>{const s=fs.lstatSync(path);if(process.getuid()!==1001||process.getgid()!==1001||!s.isSocket()||s.uid!==1001)process.exit(2);const info=await get('/info');if(info.DockerRootDir!=='/home/zoebuild-exec/.local/share/docker'||!info.SecurityOptions?.includes('name=rootless'))process.exit(3);const image=await get('/images/'+id+'/json');if(image.Id!==id||image.Config?.Labels?.['com.zoeskoul.thumbnail-renderer.version']!=='17')process.exit(4);console.log('ROOTLESS_EXECUTOR_AND_V17=PASS')})().catch(()=>process.exit(5));"""
def probe_executor(renderer,container):
    if container:
        args=['exec',container,'node','-e',EXECUTOR_PROBE,renderer]
    else:
        args=['run','--rm','--pull','never','--network','none','--user','1001:1001','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--mount','type=bind,src=/run/user/1001/docker.sock,dst=/docker.sock,readonly','--entrypoint','node',RUNNER_IMAGE,'-e',EXECUTOR_PROBE,renderer]
    need(docker(*args,timeout=20).strip()==b'ROOTLESS_EXECUTOR_AND_V17=PASS','ROOTLESS_EXECUTOR_UNVERIFIED')


def state_files(state,files,key,create):
    if not os.path.lexists(state):
        need(create,'MISSING')
        with tempfile.TemporaryDirectory(prefix='.native-ingress.',dir=state.parent) as tmp:
            stage=Path(tmp)/'state'; stage.mkdir(mode=0o700)
            for n,b in files.items():
                p=stage/n;p.write_bytes(b);p.chmod(0o444)
            edge=secrets.token_hex(32)
            for n,text in [('edge.env','ZOEBUILD_EDGE_SHARED_SECRET='+edge+'\n'),('signer.env','ZOEBUILD_EDGE_SHARED_SECRET='+edge+'\nZOEBUILD_BUYER_IP_SIGNING_KEY='+key+'\n')]:
                p=stage/n;p.write_text(text);p.chmod(0o600)
            stage.rename(state)
    private_dir(state)
    for n,b in files.items(): need(file_read(state/n,0o444)==b,'STATE_SOURCE_DRIFT')
    edge=file_read(state/'edge.env',0o600).decode(); signer=file_read(state/'signer.env',0o600).decode()
    need(re.fullmatch(r'ZOEBUILD_EDGE_SHARED_SECRET=[0-9a-f]{64}\n',edge) and edge.split('=',1)[1].strip()!=key,'EDGE_SECRET_INVALID')
    need(signer==edge+'ZOEBUILD_BUYER_IP_SIGNING_KEY='+key+'\n','STATE_SIGNING_KEY_DRIFT')
    return env_map(edge.splitlines()),env_map(signer.splitlines())

def specs(state,edge,signer):
    common=['--network','host','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--restart','unless-stopped','--label',LABEL+'=true','--label',OWNER+'=v1']
    result={}
    for name,image,user,entry,argv,env,mounts,extra,ports in [
        (SIGNER,SIGNER_IMAGE,'1001:1001','node',['/tmp/zoebuild-native-commerce-signer.mjs'],signer,[(str(state/n),'/tmp/'+n,False) for n in FILES[1:]],['--user','1001:1001','--read-only','--memory','128m'],[18090,19123]),
        (CADDY,CADDY_IMAGE,'','/usr/bin/caddy',['run','--config','/etc/caddy/Caddyfile','--adapter','caddyfile'],dict(edge,ZOEBUILD_LOCAL_CADDY_STORAGE='/data/zoebuild-origin'),[(str(state/'Caddyfile'),'/etc/caddy/Caddyfile',False),(VOLUME,'/data',True)],['--cap-add','NET_BIND_SERVICE','--tmpfs','/config:rw,nosuid,nodev','--memory','256m'],[18443])]:
        mountargs=[]
        for source,dest,rw in mounts:
            mountargs+=['--mount',f'type={"volume" if source==VOLUME else "bind"},src={source},dst={dest}'+('' if rw else ',readonly')]
        args=common+extra+mountargs+['--env-file',str(state/('signer.env' if name==SIGNER else 'edge.env'))]
        if name==CADDY:args+=['-e','ZOEBUILD_LOCAL_CADDY_STORAGE=/data/zoebuild-origin']
        result[name]=dict(image=image,user=user,entry=entry,argv=argv,env=env,mounts=mounts,ports=ports,args=args)
    return result

def validate_container(info,name,spec,image):
    c=info['Config']; h=info['HostConfig']; labels=c.get('Labels') or {}
    need(info['Image']==spec['image'] and labels.get(LABEL)=='true' and labels.get(OWNER)=='v1','CONTAINER_IDENTITY_CONFLICT')
    need(c.get('User','')==spec['user'] and c.get('Entrypoint')==[spec['entry']] and c.get('Cmd')==spec['argv'],'CONTAINER_COMMAND_DRIFT')
    expected=env_map(image['Config'].get('Env'));expected.update(spec['env'])
    need(env_map(c.get('Env'))==expected,'CONTAINER_ENV_DRIFT')
    # Docker can serialize the same exact capability with an optional CAP_ prefix.
    # Only the single allowed capability is equivalent; no broad normalization.
    checks={
        'NETWORK_MODE':h['NetworkMode']=='host',
        'PRIVILEGED':h['Privileged'] is False,
        'PORT_BINDINGS':not h.get('PortBindings'),
        'GROUP_ADD':not h.get('GroupAdd'),
        'CAP_DROP':h.get('CapDrop')==['ALL'],
        'CAP_ADD':(h.get('CapAdd') in (['NET_BIND_SERVICE'],['CAP_NET_BIND_SERVICE']) if name==CADDY else h.get('CapAdd') in (None,[])),
        'SECURITY_OPT':h.get('SecurityOpt') in (['no-new-privileges'],['no-new-privileges:true']),
        'PIDS_LIMIT':h['PidsLimit']==64,
    }
    for field,ok in checks.items():need(ok,'CONTAINER_SECURITY_DRIFT_'+field)
    need(h['ReadonlyRootfs']==(name==SIGNER) and h['Memory']==(128 if name==SIGNER else 256)*1024**2 and h['RestartPolicy']['Name']=='unless-stopped' and not h.get('AutoRemove'),'CONTAINER_LIFECYCLE_DRIFT')
    actual={(m.get('Name') if m['Type']=='volume' else m['Source'],m['Destination'],m['RW']) for m in info['Mounts'] if m['Type']!='tmpfs'}
    need(actual==set(spec['mounts']),'CONTAINER_MOUNT_DRIFT')
    need(not h.get('Devices') and not h.get('DeviceRequests') and h.get('PidMode','')!='host' and h.get('IpcMode','')!='host' and not h.get('ExtraHosts') and not h.get('Sysctls'),'CONTAINER_NAMESPACE_DRIFT')
    need((h.get('Tmpfs') or {})==({'/config':'rw,nosuid,nodev'} if name==CADDY else {}),'CONTAINER_TMPFS_DRIFT')

def vm_home():
    need(socket.gethostname()=='jean-VirtualBox' and Path.home()==Path('/home/jean') and os.getuid()!=0,'VM_IDENTITY_UNVERIFIED')
    return Path.home()

def vm(payload):
    home=vm_home()
    os.umask(0o077)
    need(set(payload)=={'mode','key','ca','files'} and payload['mode'] in ('--check','--prepare'),'INVALID_REQUEST')
    prepare=payload['mode']=='--prepare'; key=payload['key']; ca=payload['ca']
    need(re.fullmatch('[0-9a-f]{64}',key) and re.fullmatch('[0-9a-f]{64}',ca) and set(payload['files'])==set(FILES),'INVALID_INPUT')
    files={n:base64.b64decode(v,validate=True) for n,v in payload['files'].items()};need(all(len(b)<1000000 for b in files.values()) and sha(files['signer-core.mjs'])==CORE_PIN,'SIGNER_CORE_PIN_MISMATCH')
    base=home/'.zoeskoul';private_dir(base); state=base/'native-ingress-v1'
    # Serialize read/prepare with the same directory lock, without creating a lock file.
    with directory_lock(base):
        runner=inspect('container','zoebuild-runner-runner-1');need(runner['Image']==RUNNER_IMAGE and runner['State']['Running'] and runner['Config']['User']=='1001:1001','RUNNER_IDENTITY_UNVERIFIED')
        need(port_state(33004)=='READY','AUTHORITY_LISTENER_UNVERIFIED')
        volume=inspect('volume',VOLUME);need((volume.get('Labels') or {}).get(LABEL)=='true','TLS_VOLUME_IDENTITY_UNVERIFIED')
        names=set(docker('ps','-a','--format','{{.Names}}').decode().splitlines())
        if not os.path.lexists(state):
            need(not names.intersection({CADDY,SIGNER}) and all(port_state(p)=='MISSING' for p in (18090,19123,18443)),'EXISTING_INGRESS_CONFLICT')
            if not prepare: output('MISSING');return 1
        # Verify the trusted CA before creating any long-lived service. No CA rotation or new trust.
        if prepare:
            cert=docker('run','--rm','--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--mount',f'type=volume,src={VOLUME},dst=/data,readonly','--tmpfs','/config','--entrypoint','/bin/cat',CADDY_IMAGE,'/data/zoebuild-origin/pki/authorities/local/root.crt')
            need(ca_digest(cert)==ca,'TLS_CA_MISMATCH')
        edge,signer=state_files(state,files,key,prepare)
        definitions=specs(state,edge,signer)
        images={n:inspect('image',s['image']) for n,s in definitions.items()}
        # Validate both identities before changing either container.
        current={}
        for n,s in definitions.items():
            if n in names:
                current[n]=inspect('container',n);validate_container(current[n],n,s,images[n])
            if n not in current or not current[n]['State']['Running']:
                need(all(port_state(p)=='MISSING' for p in s['ports']),'INGRESS_PORT_CONFLICT')
        if not prepare and any(n not in current or not current[n]['State']['Running'] for n in definitions): output('MISSING');return 1
        for n,s in definitions.items():
            if n not in current:
                if n==CADDY:
                    # Same image, env, config, and persistent TLS volume; validation does not start a listener.
                    docker('run','--rm','--pull','never','--network','none','--cap-drop','ALL','--cap-add','NET_BIND_SERVICE','--security-opt','no-new-privileges','--env-file',str(state/'edge.env'),'-e','ZOEBUILD_LOCAL_CADDY_STORAGE=/data/zoebuild-origin','--mount',f'type=bind,src={state}/Caddyfile,dst=/etc/caddy/Caddyfile,readonly','--mount',f'type=volume,src={VOLUME},dst=/data','--tmpfs','/config','--entrypoint','/usr/bin/caddy',CADDY_IMAGE,'validate','--config','/etc/caddy/Caddyfile','--adapter','caddyfile')
                docker('create','--pull','never','--name',n,*s['args'],'--entrypoint',s['entry'],s['image'],*s['argv'])
                current[n]=inspect('container',n);validate_container(current[n],n,s,images[n])
            if not current[n]['State']['Running']: docker('start',n)
            for _ in range(30):
                if all(port_state(p)=='READY' for p in s['ports']): break
                time.sleep(.2)
            need(all(port_state(p)=='READY' for p in s['ports']),'INGRESS_LISTENER_NOT_READY')
            live=inspect('container',n);validate_container(live,n,s,images[n]);need(live['State']['Running'],'INGRESS_PROCESS_NOT_RUNNING')
            if n==SIGNER:
                need(probe(19123,'GET','/allow?domain=zoebuild-editor.localhost',200) and probe(19123,'GET','/allow?domain=evil.example',403) and probe(18090,'POST','/.well-known/zoebuild/commerce',403,{'Host':'p-mfrgg-ba7816bf8f.localhost'}),'SIGNER_OR_TLS_ASK_UNVERIFIED')
        cert=docker('exec',CADDY,'cat','/data/zoebuild-origin/pki/authorities/local/root.crt');need(ca_digest(cert)==ca,'TLS_CA_MISMATCH')
        output('READY');return 0

from contextlib import contextmanager
@contextmanager
def file_lock(p):
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);yield
    finally:os.close(fd)

@contextmanager
def directory_lock(p):
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);yield
    finally: os.close(fd)

if __name__=='__main__':
    try:
        if sys.argv[1:]==['--vm']:
            payload=json.loads(sys.stdin.buffer.read(4000000))
            result=runner_lifecycle(payload) if payload.get('mode') in ('--runner-check','--runner-prepare') else vm(payload)
        elif len(sys.argv)==2 and sys.argv[1] in ('--check','--prepare'):result=local(sys.argv[1])
        elif len(sys.argv)==2 and sys.argv[1] in ('--runner-check','--runner-prepare'):
            need(sys.platform=='darwin' and os.getuid()!=0 and os.environ.get('NODE_ENV')!='production','MAC_DEVELOPMENT_ONLY')
            digest=sys.stdin.read(80).strip();need(re.fullmatch('[a-f0-9]{64}',digest),'INVALID_AUTHORITY_DIGEST')
            result=ssh_request({'mode':sys.argv[1],'authorityDigest':digest})
        else: raise RuntimeError('INVALID_MODE')
        sys.exit(result)
    except Exception as e:
        # Only our constant error codes, never raw Docker errors or payloads.
        code=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)) else 'INSPECTION_UNAVAILABLE'
        if any(x.startswith('--runner-') for x in sys.argv[1:]) or (isinstance(locals().get('payload'),dict) and str(payload.get('mode','')).startswith('--runner-')):print('RUNNER_LIFECYCLE='+code,flush=True)
        else:output(code)
        sys.exit(1)
