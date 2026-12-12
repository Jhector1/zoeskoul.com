#!/usr/bin/env python3
"""Canonical local-development PostgreSQL transport; no production use.
One-time provision creates the stable Ubuntu socket. Normal check/prepare never sudo.
"""
import errno, fcntl, json, os, pathlib, re, shlex, socket, stat, struct, subprocess, sys, time
P=pathlib.Path
HOST='zoeskoul-dev'
BASE='/var/lib/zoebuild-runner/workspaces'
FRONT=BASE+'/.zb-db-upstream/postgres.sock'
BACKDIR='/home/jean/.zoeskoul/zoebuild-db-forward'
BACK=BACKDIR+'/postgres.sock'
UNIT='zoebuild-dev-postgres'
SSH=['/usr/bin/ssh','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=7','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3']
CHECK=SSH+['-T','-o','ControlMaster=no','-o','ControlPath=none','-o','ClearAllForwardings=yes']
SOCKET_UNIT='''[Unit]
Description=ZoeBuild development private PostgreSQL listener
[Socket]
ListenStream={front}
SocketUser=1001
SocketGroup=1001
SocketMode=0600
DirectoryMode=0700
RemoveOnStop=yes
Accept=no
[Install]
WantedBy=sockets.target
'''.format(front=FRONT)
SERVICE_UNIT='''[Unit]
Description=ZoeBuild development private PostgreSQL socket forwarder
[Service]
ExecStart=/usr/lib/systemd/systemd-socket-proxyd {back}
User=jean
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX
'''.format(back=BACK)
# This code executes remotely either as the SSH account (inspection / owned target
# preparation) or under explicit interactive sudo (one-time socket unit installation).
REMOTE=r'''
import os,sys,stat,socket,struct,errno,subprocess,json,pwd,pathlib,re,tempfile,time
P=pathlib.Path
BASE='/var/lib/zoebuild-runner/workspaces'; FRONT=P(BASE+'/.zb-db-upstream/postgres.sock'); BACKDIR=P('/home/jean/.zoeskoul/zoebuild-db-forward'); BACK=BACKDIR/'postgres.sock'; UNIT='zoebuild-dev-postgres'
D=['docker','--host','unix:///var/run/docker.sock']; C='zoebuild-runner-runner-1'
mode=sys.argv[1]; units=json.loads(sys.argv[2]); jean=pwd.getpwnam('jean'); exe=pwd.getpwnam('zoebuild-exec')
def need(v,code):
 if not v: raise RuntimeError(code)
def cmd(a,t=12):return subprocess.check_output(a,text=True,stderr=subprocess.DEVNULL,timeout=t).strip()
def meta(p,kind,uid,gid=None,mode=None):
 s=p.lstat();need(p.resolve()==p and kind(s.st_mode) and s.st_uid==uid and (gid is None or s.st_gid==gid) and (mode is None or stat.S_IMODE(s.st_mode)==mode),'PATH_IDENTITY');return s
def probe(p):
 try:
  with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
   s.settimeout(3);s.connect(str(p));s.sendall(struct.pack('!II',8,80877103));return 'healthy' if s.recv(1)==b'S' else 'unverified'
 except OSError as e:
  return 'refused' if e.errno==errno.ECONNREFUSED else 'missing' if e.errno==errno.ENOENT else 'unverified'
def runner():
 i=json.loads(cmd(D+['inspect',C]))[0]; labels=i['Config']['Labels'];need(i['State']['Running'] and i['Config']['User']=='1001:1001' and labels.get('com.docker.compose.project')=='zoebuild-runner' and labels.get('com.docker.compose.service')=='runner','RUNNER_IDENTITY');need(any(m['Type']=='bind' and m['Source']==m['Destination']==BASE and m['RW'] for m in i['Mounts']),'WORKSPACE_MOUNT');need(any(m['Source']=='/run/user/1001/docker.sock' and m['Destination']=='/docker.sock' for m in i['Mounts']),'EXECUTOR_MOUNT');return i
JS="""const fs=require('node:fs'),net=require('node:net');const p='/var/lib/zoebuild-runner/workspaces/.zb-db-upstream/postgres.sock';try{const d=fs.lstatSync(require('node:path').dirname(p)),f=fs.lstatSync(p);if(process.getuid()!==1001||process.getgid()!==1001||!d.isDirectory()||d.uid!==1001||d.gid!==1001||(d.mode&4095)!==448||!f.isSocket()||f.uid!==1001||f.gid!==1001||(f.mode&4095)!==384||fs.realpathSync(p)!==p)process.exit(2);const s=net.createConnection(p);s.setTimeout(4000);s.once('connect',()=>{const b=Buffer.alloc(8);b.writeUInt32BE(8);b.writeUInt32BE(80877103,4);s.write(b)});s.once('data',b=>process.exit(b.length===1&&b[0]===83?0:3));s.once('error',()=>process.exit(4));s.once('timeout',()=>process.exit(5));s.once('end',()=>process.exit(6));}catch{process.exit(7)}"""
def front_probe():
 return subprocess.run(D+['exec',C,'node','-e',JS],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10).returncode==0
def configured():
 for suffix,value in units.items():
  p=P('/etc/systemd/system')/(UNIT+suffix)
  if not p.exists():return False
  meta(p,stat.S_ISREG,0,0,0o644);need(p.read_text()==value,'UNIT_DRIFT')
 return True
def active():
 for suffix in ('.socket','.service'):
  name=UNIT+suffix
  need(cmd(['systemctl','show','--property=FragmentPath','--value',name])=='/etc/systemd/system/'+name,'UNIT_FRAGMENT_DRIFT')
  need(cmd(['systemctl','show','--property=DropInPaths','--value',name])=='','UNIT_DROPIN_DRIFT')
 return subprocess.run(['systemctl','is-active','--quiet',UNIT+'.socket'],timeout=6).returncode==0
def back_state():
 if not BACKDIR.exists():return 'missing'
 meta(BACKDIR,stat.S_ISDIR,jean.pw_uid,mode=0o700)
 meta(BACKDIR.parent,stat.S_ISDIR,jean.pw_uid);need(not (BACKDIR.parent.stat().st_mode&0o022),'BACKEND_PARENT_WRITABLE')
 try:meta(BACK,stat.S_ISSOCK,jean.pw_uid,mode=0o600)
 except FileNotFoundError:return 'missing'
 return probe(BACK)
def create_backdir():
 home=P(jean.pw_dir);need(home==P('/home/jean') and home.resolve()==home,'HOME_IDENTITY');parent=BACKDIR.parent
 if not parent.exists():parent.mkdir(mode=0o700)
 meta(parent,stat.S_ISDIR,jean.pw_uid);need(not (parent.stat().st_mode&0o022),'HOME_DIRECTORY_WRITABLE');BACKDIR.mkdir(mode=0o700,exist_ok=True);meta(BACKDIR,stat.S_ISDIR,jean.pw_uid,mode=0o700)
def main():
 need(socket.gethostname()=='jean-VirtualBox' and jean.pw_dir=='/home/jean' and (exe.pw_uid,exe.pw_gid)==(1001,1001),'VM_IDENTITY');need(os.geteuid()==(0 if mode=='provision' else jean.pw_uid),'EXECUTION_IDENTITY');runner()
 if mode=='inspect':
  if not configured() or not active():print('unprovisioned');return
  b=back_state()
  if b in ('missing','refused'):print('recoverable');return
  print('healthy' if b=='healthy' and front_probe() else 'unverified');return
 if mode=='prepare-back':
  create_backdir();b=back_state();need(b in ('missing','refused'),'BACKEND_NOT_PROVEN_STALE')
  if b=='refused':
   old=meta(BACK,stat.S_ISSOCK,jean.pw_uid,mode=0o600);need(probe(BACK)=='refused','BACKEND_CHANGED');new=BACK.lstat();need((old.st_dev,old.st_ino)==(new.st_dev,new.st_ino),'BACKEND_CHANGED');BACK.unlink()
  print('prepared');return
 if mode=='backend':print(back_state());return
 need(mode=='provision','MODE');i=runner();need(i['Image']=='sha256:5b9795ba91ebda5ec1f08dbc0e46ace239bae43f8b39af40d120b46c17f08ce6','CUTOVER_IMAGE');need(P('/usr/lib/systemd/systemd-socket-proxyd').is_file(),'SYSTEMD_PROXY_MISSING');need(back_state()=='healthy','BACKEND_NOT_HEALTHY')
 meta(P(BASE),stat.S_ISDIR,1001,1001);need((P(BASE).stat().st_mode&7)==0,'WORKSPACE_MODE');meta(FRONT.parent,stat.S_ISDIR,1001,1001,0o700)
 # Require the same live idle health contract used by the controlled activation.
 health=json.loads(cmd(D+['exec',C,'node','-e',units.pop('_health')],15));need(health.get('ok') is True and abs(time.time()*1000-health['observedAt'])<60000,'HEALTH_UNVERIFIED')
 for key in units.pop('_counters'):
  x=health
  for part in key.split('.'):x=x.get(part) if isinstance(x,dict) else None
  need(type(x) is int and x==0,'RUNNER_NOT_IDLE')
 if configured():
  subprocess.run(['systemctl','daemon-reload'],check=True,timeout=15,stdout=subprocess.DEVNULL)
  if not active():subprocess.run(['systemctl','enable','--now',UNIT+'.socket'],check=True,timeout=20,stdout=subprocess.DEVNULL)
  need(front_probe(),'FRONT_TLS_UNVERIFIED');print('provisioned');return
 # Never overwrite unknown unit files, or replace a live / uncertain socket.
 for suffix in units:need(not os.path.lexists('/etc/systemd/system/'+UNIT+suffix),'UNIT_CONFLICT')
 try:
  old=meta(FRONT,stat.S_ISSOCK,1001,1001,0o600);need(probe(FRONT)=='refused','FRONT_NOT_PROVEN_STALE')
 except FileNotFoundError:old=None
 with tempfile.TemporaryDirectory(prefix='zoebuild-db-unit.') as tmp:
  paths=[]
  for suffix,value in units.items():
   p=P(tmp)/(UNIT+suffix);p.write_text(value);p.chmod(0o644);paths.append(str(p))
  subprocess.run(['systemd-analyze','verify',*paths],check=True,timeout=20,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  for p in paths:subprocess.run(['install','-o','root','-g','root','-m','0644',p,'/etc/systemd/system/'+P(p).name],check=True,timeout=5)
 if old is not None:
  new=FRONT.lstat();need((old.st_dev,old.st_ino)==(new.st_dev,new.st_ino) and probe(FRONT)=='refused','FRONT_CHANGED');FRONT.rename(FRONT.parent/('postgres.sock.stale.'+str(time.time_ns())))
 else:need(not os.path.lexists(FRONT),'FRONT_CHANGED')
 subprocess.run(['systemctl','daemon-reload'],check=True,timeout=15,stdout=subprocess.DEVNULL)
 subprocess.run(['systemctl','enable','--now',UNIT+'.socket'],check=True,timeout=20,stdout=subprocess.DEVNULL)
 need(active() and front_probe(),'FRONT_TLS_UNVERIFIED');print('provisioned')
try:main()
except Exception as e:
 msg=str(e); print('failed:'+msg if re.fullmatch('[A-Z_]+',msg) else 'failed:'+type(e).__name__);sys.exit(1)
'''
# Filled by the installation kit from the accepted M5D2 health contract.
HEALTH = "(async()=>{const r=await fetch('http://127.0.0.1:4001/health',{headers:{'x-runner-secret':process.env.RUNNER_SHARED_SECRET,'x-actor-key':'operator:zoebuild-admin-readiness-v1'},signal:AbortSignal.timeout(6000)});if(!r.ok)process.exit(1);console.log(JSON.stringify(await r.json()));})().catch(()=>process.exit(1));"
COUNTERS = ['stats.active', 'stats.pendingStartsGlobal', 'zoebuildDeployment.build.active', 'zoebuildDeployment.bootstrapQueue.waiting', 'zoebuildDeployment.bootstrapQueue.duplicateKeys', 'zoebuildDeployment.previews.totalReserved', 'zoebuildDeployment.previews.closing', 'zoebuildDeployment.previewStartQueue.admitted', 'zoebuildDeployment.previewStartQueue.executing', 'zoebuildDeployment.previewStartQueue.waiting', 'zoebuildDeployment.operationsActive', 'zoebuildDeployment.nativeStartupActive', 'zoebuildDeployment.dockerExecActive', 'zoebuildDeployment.transportRequestsActive']
def remote(mode, privileged=False):
 units={'.socket':SOCKET_UNIT,'.service':SERVICE_UNIT}
 if privileged:units.update(_health=HEALTH,_counters=COUNTERS)
 command='python3 -c '+shlex.quote(REMOTE)+' '+shlex.quote(mode)+' '+shlex.quote(json.dumps(units))
 if privileged:
  # The explicit one-time setup can prompt for sudo on the VM.
  return subprocess.run(SSH+['-t','-o','ClearAllForwardings=yes',HOST,'sudo '+command],timeout=120).returncode==0
 p=subprocess.run(CHECK+[HOST,command],capture_output=True,text=True,timeout=40)
 return p.stdout.strip() if p.returncode==0 else 'unverified'
def local_ready():
 try:
  with socket.create_connection(('127.0.0.1',55434),timeout=3) as s:
   s.settimeout(3);s.sendall(struct.pack('!II',8,80877103));return s.recv(1)==b'S'
 except OSError:return False
def private_dir(p):
 p.mkdir(mode=0o700,exist_ok=True);s=p.lstat()
 if p.resolve()!=p or not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.getuid() or stat.S_IMODE(s.st_mode)!=0o700:raise RuntimeError('PRIVATE_STATE_IDENTITY')
def ensure_backend():
 home=P.home()/'.zoeskoul';private_dir(home);state=home/'db-forward';private_dir(state);ctl=state/'ctl'
 if len(os.fsencode(str(ctl)))>=100:raise RuntimeError('CONTROL_PATH_TOO_LONG')
 lock=state/'lock';fd=os.open(lock,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
 try:
  st=os.fstat(fd)
  if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or stat.S_IMODE(st.st_mode)!=0o600:raise RuntimeError('LOCK_IDENTITY')
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  b=remote('backend')
  if b=='healthy':return True
  if b not in ('missing','refused'):return False
  master=SSH+['-S',str(ctl)]
  if os.path.lexists(ctl):
   s=ctl.lstat()
   if not stat.S_ISSOCK(s.st_mode) or s.st_uid!=os.getuid():raise RuntimeError('CONTROL_IDENTITY')
   check=subprocess.run(master+['-O','check',HOST],capture_output=True,timeout=10)
   if check.returncode==0:
    subprocess.run(master+['-O','exit',HOST],check=True,capture_output=True,timeout=10)
   # Wait for SSH to remove its own control socket; do not unlink ambiguous state.
   for _ in range(20):
    if not os.path.lexists(ctl):break
    time.sleep(.1)
   if os.path.lexists(ctl):
    # A refused local control socket can be safely removed, never a live listener.
    old=ctl.lstat()
    if not stat.S_ISSOCK(old.st_mode) or old.st_uid!=os.getuid():raise RuntimeError('CONTROL_IDENTITY')
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
     s.settimeout(1)
     try:s.connect(str(ctl))
     except OSError as e:
      if e.errno!=errno.ECONNREFUSED:raise
     else:raise RuntimeError('CONTROL_STILL_LIVE')
    now=ctl.lstat()
    if not stat.S_ISSOCK(now.st_mode) or now.st_uid!=os.getuid() or (old.st_dev,old.st_ino)!=(now.st_dev,now.st_ino):raise RuntimeError('CONTROL_CHANGED')
    ctl.unlink()
  if remote('prepare-back')!='prepared':return False
  # Alias must not add unrelated forwarded ports to our dedicated master.
  cfg=subprocess.check_output(SSH+['-G',HOST],text=True,stderr=subprocess.DEVNULL,timeout=10)
  if any(re.match(r'^(localforward|remoteforward|dynamicforward) ',line) for line in cfg.splitlines()):raise RuntimeError('SSH_ALIAS_FORWARD_CONFLICT')
  args=master+['-M','-o','ControlPersist=no','-o','ExitOnForwardFailure=yes','-fNT','-R',BACK+':127.0.0.1:55434',HOST]
  p=subprocess.run(args,capture_output=True,timeout=20)
  if p.returncode!=0:return False
  for _ in range(4):
   if remote('backend')=='healthy':return True
   time.sleep(.5)
  subprocess.run(master+['-O','exit',HOST],capture_output=True,timeout=10)
  return False
 finally:os.close(fd)
def main():
 mode=sys.argv[1] if len(sys.argv)==2 else ''
 if mode not in ('--check','--prepare','--provision') or sys.platform!='darwin' or os.environ.get('NODE_ENV')=='production':raise RuntimeError('DEV_SCOPE_REQUIRED')
 os.umask(0o077)
 if not local_ready():print('DB_TRANSPORT_STATE=LOCAL_POSTGRES_UNAVAILABLE');return 1
 if mode=='--provision':
  if not sys.stdin.isatty():raise RuntimeError('INTERACTIVE_PROVISION_REQUIRED')
  if not ensure_backend():print('DB_TRANSPORT_STATE=BACKEND_UNVERIFIED');return 1
  if not remote('provision',True):print('DB_TRANSPORT_STATE=PROVISION_FAILED');return 1
 state=remote('inspect')
 if mode=='--prepare' and state=='recoverable':
  if ensure_backend():state=remote('inspect')
 print('DB_TRANSPORT_STATE='+{'healthy':'HEALTHY','recoverable':'RECOVERABLE','unprovisioned':'UNPROVISIONED'}.get(state,'UNVERIFIED'))
 return 0 if state=='healthy' else 1
if __name__=='__main__':
 try:sys.exit(main())
 except Exception as e:print('DB_TRANSPORT_STATE=UNVERIFIED');print('DB_TRANSPORT_DIAGNOSTIC='+type(e).__name__);sys.exit(1)
