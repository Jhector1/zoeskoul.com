#!/usr/bin/env python3
"""Canonical connector-only enrollment. No DNS, routes, app or signer changes."""
import argparse, base64, contextlib, fcntl, getpass, ipaddress, json, os, pathlib, re, shlex, socket, stat, subprocess, sys, tempfile, time, urllib.request, urllib.error, uuid
P=pathlib.Path
NAME='zoebuild-edge-connector'
NETWORK='zoebuild-edge-connector'
LABEL='com.zoeskoul.zoebuild.edge'
VERSION='2026.12.0'
REPO='cloudflare/cloudflared'
BASE=P('/var/lib/zoebuild-deploy')
STATE=BASE/'cloudflare-edge-connector'
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
UID=65532
MOUNT='/run/zoebuild/tunnel-token'
COMMAND=['tunnel','--no-autoupdate','--metrics','0.0.0.0:2000','run','--token-file',MOUNT]
DIGEST=re.compile(r'(?:docker.io/)?cloudflare/cloudflared@sha256:[a-f0-9]{64}')

def need(ok,code):
    if not ok:raise RuntimeError(code)

def tunnel_id(value):
    try:result=str(uuid.UUID(value))
    except (ValueError,AttributeError,TypeError):raise RuntimeError('TUNNEL_ID_INVALID') from None
    need(result==value,'TUNNEL_ID_INVALID');return result

def parse_token(value,expected):
    # Accept only the literal dashboard command or raw credential, never execute it.
    value=value.strip()
    if value.startswith('docker '):
        parts=value.split()
        need(parts[:-1]==['docker','run','cloudflare/cloudflared:latest','tunnel','--no-autoupdate','run','--token'],'DASHBOARD_COMMAND_FORMAT')
        value=parts[-1]
    need(re.fullmatch(r'[A-Za-z0-9+/=_-]{40,4096}',value) is not None,'TOKEN_FORMAT')
    try:
        raw=base64.b64decode(value+'='*((-len(value))%4),altchars=b'-_',validate=True)
        info=json.loads(raw)
    except (ValueError,UnicodeError,TypeError):raise RuntimeError('TOKEN_FORMAT') from None
    need(isinstance(info,dict) and info.get('t')==expected and isinstance(info.get('s'),str) and bool(info['s']) and isinstance(info.get('a'),str) and bool(info['a']),'TOKEN_TUNNEL_ID_MISMATCH_OR_FORMAT')
    return value.encode('ascii')

def run(args,timeout=60):
    # Docker output may contain credential or provider details. Never relay it.
    try:p=subprocess.run(D+args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout,check=False)
    except subprocess.TimeoutExpired:raise RuntimeError('DOCKER_TIMEOUT_OUTCOME_UNKNOWN') from None
    need(p.returncode==0,'DOCKER_COMMAND_FAILED:'+args[0]);return p.stdout.decode('utf-8')

def inspect(kind,name):
    rows=json.loads(run([kind,'inspect',name]));need(len(rows)==1,'DOCKER_INSPECT_COUNT');return rows[0]

def present(kind,name):
    args=['ps','-a','--format','{{.Names}}'] if kind=='container' else ['network','ls','--format','{{.Name}}']
    return name in run(args).splitlines()

def private_dir(path):
    s=path.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077,'PRIVATE_DIRECTORY_UNSAFE')

def private_read(path,owner,limit=8192):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());need(stat.S_ISREG(s.st_mode) and s.st_uid==owner and not s.st_mode&0o077 and s.st_nlink==1 and s.st_size<=limit,'PRIVATE_FILE_UNSAFE')
        data=f.read(limit+1);need(len(data)<=limit,'PRIVATE_FILE_TOO_LARGE');return data

def create_file(path,data,owner=0):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f:
        os.fchown(f.fileno(),owner,owner);os.fchmod(f.fileno(),0o400);f.write(data);f.flush();os.fsync(f.fileno())
    fd=os.open(path.parent,os.O_DIRECTORY);os.fsync(fd);os.close(fd)

def state(expected):
    private_dir(STATE);row=json.loads(private_read(STATE/'identity.json',0));need(set(row)=={'tunnel','image','image_id'} and row['tunnel']==expected and DIGEST.fullmatch(row['image']) and re.fullmatch(r'sha256:[a-f0-9]{64}',row['image_id']),'CONNECTOR_IDENTITY_MISMATCH');parse_token(private_read(STATE/'token',UID).decode(),expected);return row

def network(expected,create=False):
    if not present('network',NETWORK):
        need(create,'CONNECTOR_NETWORK_MISSING');run(['network','create','--driver','bridge','--label',LABEL+'='+expected,NETWORK])
    n=inspect('network',NETWORK);need(n['Driver']=='bridge' and n['Scope']=='local' and n.get('Labels',{}).get(LABEL)==expected and not n['Internal'],'CONNECTOR_NETWORK_DRIFT')
    need(all(c.get('Name')==NAME for c in (n.get('Containers') or {}).values()),'CONNECTOR_NETWORK_HAS_OTHER_SERVICES');return n

def spec(row):
    return ['create','--name',NAME,'--label',LABEL+'='+row['tunnel'],'--network',NETWORK,'--restart','unless-stopped','--user',f'{UID}:{UID}','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=16m','--log-opt','max-size=10m','--log-opt','max-file=3','--mount',f'type=bind,src={STATE}/token,dst={MOUNT},readonly',row['image'],*COMMAND]

def checked_container(row):
    r=inspect('container',NAME);c=r['Config'];h=r['HostConfig'];n=r['NetworkSettings'];mounts=r.get('Mounts',[])
    need(c.get('Labels',{}).get(LABEL)==row['tunnel'] and r['Image']==row['image_id'] and c['Cmd']==COMMAND and c['User']==f'{UID}:{UID}','CONNECTOR_CONTAINER_IDENTITY_DRIFT')
    need(h['ReadonlyRootfs'] and not h['Privileged'] and set(h.get('CapDrop') or [])=={'ALL'} and not h.get('CapAdd') and any(x in ('no-new-privileges','no-new-privileges:true') for x in (h.get('SecurityOpt') or [])) and not h.get('PortBindings') and h['RestartPolicy']['Name']=='unless-stopped','CONNECTOR_SECURITY_DRIFT')
    need(len([m for m in mounts if m['Type']!='tmpfs'])==1 and any(m['Type']=='bind' and m['Source']==str(STATE/'token') and m['Destination']==MOUNT and not m['RW'] for m in mounts) and set(n['Networks'])=={NETWORK},'CONNECTOR_MOUNT_OR_NETWORK_DRIFT')
    return r

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

def ready(r):
    if not r['State']['Running']:return False
    try:
        ip=ipaddress.IPv4Address(r['NetworkSettings']['Networks'][NETWORK]['IPAddress']);need(ip.is_private and not ip.is_loopback and not ip.is_link_local,'CONNECTOR_IP_INVALID')
        with urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(f'http://{ip}:2000/ready',timeout=2) as result:return result.status==200
    except (OSError,ValueError,urllib.error.URLError):return False

def status(row,wait=False):
    end=time.monotonic()+(90 if wait else 0)
    while True:
        r=checked_container(row);ok=ready(r)
        if ok or time.monotonic()>=end:break
        time.sleep(3)
    print('CLOUDFLARE_CONNECTOR_IMAGE='+row['image'],flush=True)
    print('CLOUDFLARE_CONNECTOR_RUNNING='+('YES' if r['State']['Running'] else 'NO'),flush=True)
    print('CLOUDFLARE_CONNECTOR_READY='+('YES' if ok else 'NO'),flush=True)
    print('PUBLIC_ROUTES_CHANGED=NO APPLICATION_SERVICES_CHANGED=NO',flush=True)
    need(ok,'CONNECTOR_NOT_READY; use cloudflare-tunnel-status before retry')

def host(action,hostname,expected,staged=''):
    need(os.geteuid()==0 and socket.gethostname()==hostname,'HOST_IDENTITY');tunnel_id(expected);os.umask(0o077);private_dir(BASE)
    fd=os.open(BASE/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if action=='status':
            row=state(expected);network(expected);status(row);return
        if action=='install':
            need(re.fullmatch(r'/tmp/zb-cftunnel\.[A-Za-z0-9]{8}/token',staged),'STAGING_PATH');import pwd
            owner=pwd.getpwnam('deploy').pw_uid;p=P(staged);s=p.parent.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==owner and not s.st_mode&0o077,'STAGING_DIRECTORY_UNSAFE')
            token=parse_token(private_read(p,owner).decode(),expected)
            if STATE.exists() or STATE.is_symlink():
                row=state(expected);need(private_read(STATE/'token',UID)==token,'TOKEN_ROTATION_REQUIRES_SEPARATE_OPERATION')
            else:
                need(not present('container',NAME) and not present('network',NETWORK),'EXISTING_UNMANAGED_CONNECTOR')
                print('CLOUDFLARE_CONNECTOR_PULL='+VERSION,flush=True);run(['pull',REPO+':'+VERSION],timeout=1200)
                image=inspect('image',REPO+':'+VERSION);pins=[x for x in image.get('RepoDigests',[]) if DIGEST.fullmatch(x)];need(len(pins)==1 and image['Os']=='linux' and image['Architecture']=='amd64','CONNECTOR_IMAGE_IDENTITY')
                row={'tunnel':expected,'image':pins[0],'image_id':image['Id']};STATE.mkdir(mode=0o700);create_file(STATE/'token',token,UID);create_file(STATE/'identity.json',json.dumps(row).encode())
        elif action=='resume':row=state(expected)
        else:raise RuntimeError('ACTION_INVALID')
        need(inspect('image',row['image'])['Id']==row['image_id'],'PINNED_IMAGE_MISSING_OR_CHANGED');network(expected,True)
        if not present('container',NAME):print('CLOUDFLARE_CONNECTOR_CREATE',flush=True);run(spec(row))
        r=checked_container(row)
        if not r['State']['Running']:print('CLOUDFLARE_CONNECTOR_START',flush=True);run(['start',NAME])
        status(row,True)
    finally:os.close(fd)

def local(action,expected,confirmed=False):
    # Reuse the canonical SSH relay, host manifest and credential SCP pattern.
    sys.path.insert(0,str(P(__file__).resolve().parent.parent/'production/deployment'));import deploy as engine
    m=engine.manifest(P(engine.HERE)/'release-v1.json');tunnel_id(expected)
    src=P(__file__).read_text();loader="import sys\nns={'__name__':'remote_connector'}\nexec(compile("+repr(src)+",'connector','exec'),ns)\ntry:ns['host'](*sys.argv[1:])\nexcept Exception as e:\n print('CLOUDFLARE_CONNECTOR_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)"
    command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+shlex.quote(action)+' '+shlex.quote(m['HOSTS']['web'][1])+' '+expected
    if action=='status':engine.ssh(m,'web',command);return
    need(confirmed,'EXPLICIT_CONNECTOR_INSTALL_OR_RESUME_CONFIRMATION_REQUIRED')
    if action=='resume':engine.ssh(m,'web',command);return
    need(sys.stdin.isatty(),'INTERACTIVE_TERMINAL_REQUIRED');token=parse_token(getpass.getpass('Paste the Cloudflare Docker command or tunnel token (hidden): '),expected)
    private_transfer(engine,m,'web','cftunnel','token',token,command)


def private_transfer(engine,m,role,purpose,filename,raw,command):
    # Same protected SCP/SSH staging for connector credentials and the
    # dedicated publication transport key. Nothing secret in argv/output.
    need((role,purpose,filename) in (('web','cftunnel','token'),('infra','publication-key','key')),'PRIVATE_TRANSFER_SCOPE')
    prefix='/tmp/zb-'+purpose+'.'
    remote=engine.ssh(m,role,'umask 077; mktemp -d '+prefix+'XXXXXXXX',False)
    need(re.fullmatch(re.escape(prefix)+r'[A-Za-z0-9]{8}',remote),'REMOTE_STAGING_INVALID');target=remote+'/'+filename
    try:
        with tempfile.TemporaryDirectory(prefix='zb-'+purpose+'-') as td:
            p=P(td)/filename;fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,'wb') as f:f.write(raw)
            subprocess.run(['scp','-p',*engine.SSH_OPTIONS,str(p),'deploy@'+m['HOSTS'][role][0]+':'+target],check=True,stdin=subprocess.DEVNULL,timeout=300)
        engine.ssh(m,role,command+' '+shlex.quote(target))
    finally:
        engine.ssh(m,role,'rm -f -- '+shlex.quote(target)+'; rmdir -- '+shlex.quote(remote),False)

def self_test():
    expected='84a2875d-5d23-4c1b-b02c-f5f8eeb51fc8';value=base64.b64encode(json.dumps({'a':'a'*32,'s':'fixture-not-secret','t':expected}).encode()).decode();assert parse_token(value,expected)==value.encode();assert parse_token('docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token '+value,expected)==value.encode()
    for v in ['wrong','docker run evil tunnel --token '+value,value+';echo test']:
        try:parse_token(v,expected)
        except RuntimeError:pass
        else:raise AssertionError('INVALID_TOKEN_ACCEPTED')
    try:parse_token(value,str(uuid.uuid4()))
    except RuntimeError:pass
    else:raise AssertionError('WRONG_TUNNEL_ACCEPTED')
    row={'tunnel':expected,'image':REPO+'@sha256:'+'a'*64,'image_id':'sha256:'+'b'*64};args=spec(row);assert '--token-file' in args and value not in str(args) and '--privileged' not in args and '-p' not in args and '--publish' not in args and '--read-only' in args and row['image'] in args
    from unittest.mock import patch
    r={'Config':{'Labels':{LABEL:expected},'Cmd':COMMAND,'User':f'{UID}:{UID}'},'Image':row['image_id'],'HostConfig':{'ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges'],'RestartPolicy':{'Name':'unless-stopped'}},'Mounts':[{'Type':'bind','Source':str(STATE/'token'),'Destination':MOUNT,'RW':False}],'NetworkSettings':{'Networks':{NETWORK:{}}}}
    with patch(__name__+'.inspect',return_value=r):assert checked_container(row)==r
    import copy
    for key,value in [('Privileged',True),('PortBindings',{'2000/tcp':[]}),('ReadonlyRootfs',False)]:
        bad=copy.deepcopy(r);bad['HostConfig'][key]=value
        with patch(__name__+'.inspect',return_value=bad):
            try:checked_container(row)
            except RuntimeError:pass
            else:raise AssertionError('CONTAINER_DRIFT_ACCEPTED')
    r['State']={'Running':False};calls=[]
    with patch(__name__+'.inspect',return_value={'Id':row['image_id']}),patch(__name__+'.network') as net,patch(__name__+'.present',return_value=False),patch(__name__+'.checked_container',return_value=r),patch(__name__+'.run',side_effect=lambda a,**kw:calls.append(a)),patch(__name__+'.status') as st,patch(__name__+'.state',return_value=row),patch(__name__+'.private_dir'),patch('os.geteuid',return_value=0),patch('socket.gethostname',return_value='fixture'),patch('os.open',return_value=123),patch('os.close'),patch('fcntl.flock'),patch('os.umask'):
        host('resume','fixture',expected)
        assert calls==[spec(row),['start',NAME]] and st.call_args.args==(row,True) and net.call_args.args==(expected,True)
        calls.clear();host('status','fixture',expected);assert not calls and st.call_args.args==(row,)
    print('CLOUDFLARE_TUNNEL_SELF_TEST=PASS (token identity, command parsing, secret-free argv, pinned image, security drift, resume/status scope; no host access)')

def main():
    p=argparse.ArgumentParser();p.add_argument('action',choices=['install','status','resume','self-test']);p.add_argument('--tunnel-id');p.add_argument('--confirm-connector',action='store_true');a=p.parse_args()
    if a.action=='self-test':self_test();return
    local(a.action,a.tunnel_id,a.confirm_connector)
if __name__=='__main__':
    try:main()
    except (RuntimeError,OSError,ValueError,subprocess.SubprocessError) as e:
        print('CLOUDFLARE_CONNECTOR_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr);sys.exit(1)
