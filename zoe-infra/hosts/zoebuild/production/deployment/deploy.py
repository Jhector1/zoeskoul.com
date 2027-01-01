#!/usr/bin/env python3
"""Canonical durable two-host preparation and explicit V1 technical cutover."""
import argparse, contextlib, datetime, fcntl, hashlib, io, json, os, pathlib, re, shlex, shutil, socket, subprocess, sys, tempfile, time, uuid, zipfile
import checks as c
import catalog
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HERE=P(__file__).resolve().parent
def retention_source(here=HERE):
    # The SSH bootstrap is copied to a shallow temporary directory without
    # the shared module. Only local packaging/cleanup/self-test needs it.
    adjacent=here/'image_retention.py'
    if adjacent.is_file():return adjacent
    for parent in here.parents:
        if parent.name=='zoe-infra':
            candidate=parent/'production'/'image_retention.py'
            if candidate.is_file():return candidate
    raise RuntimeError('IMAGE_RETENTION_SOURCE_NOT_FOUND')
FILES=('image_retention.py','deploy.py','checks.py','catalog.py','release.json','hosting.tar.gz')

def require(ok,msg):
    if not ok: raise RuntimeError(msg)
def sha(data):return hashlib.sha256(data).hexdigest()
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat()
def atomic(path,obj):
    fd,tmp=tempfile.mkstemp(prefix='.journal-',dir=path.parent)
    try:
        with os.fdopen(fd,'w') as f:
            json.dump(obj,f,sort_keys=True,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
        fd=os.open(path.parent,os.O_DIRECTORY);os.fsync(fd);os.close(fd)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
def read(path):return json.loads(path.read_text())
def manifest(path):
    m=read(path);require(m['schema']==1,'MANIFEST_VERSION')
    require(re.fullmatch('[0-9a-f]{40}',m['SHA']),'RELEASE_SHA')
    require(set(m['HOSTS'])=={'web','infra'} and set(m['IMAGES'])=={'app','signer','runner','runtime'},'MANIFEST_INVENTORY')
    for key,(address,host) in m['HOSTS'].items():
        require(re.fullmatch(r'[0-9.]+',address) and re.fullmatch(r'[a-zA-Z0-9.-]+',host),'HOST_FORMAT')
    for ref in m['IMAGES'].values():require(re.fullmatch(r'ghcr.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref),'IMAGE_PIN')
    require(re.fullmatch('[a-f0-9]{64}',m['BUNDLE_SHA']),'BUNDLE_PIN')
    require(re.fullmatch('[a-f0-9]{64}',m['LIVE_CATALOG_REVISION']),'LIVE_CATALOG_PIN')
    return m

def run_id(value):
    require(re.fullmatch(r'[0-9a-f]{64}',value),'RUN_ID');return value

def rootdir(id):return BASE/'runs'/run_id(id)
def lock(path,*,storage=False):
    fd=os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:os.close(fd);raise RuntimeError('HOST_DEPLOYMENT_ALREADY_RUNNING') from None
    except BaseException:os.close(fd);raise
    try:
        # All newly packaged production controllers share this entry point.
        # A pending direct-rollout reservation survives release of the flock.
        # Never let an unrelated routine, Mail or coordinated activation pass
        # that fence. Fast-rollout recovery owns its own canonical entry point.
        if path==BASE/'deployment.lock':
            transition=BASE/'storage-transition.json'
            if not storage and os.path.lexists(transition):
                require(not transition.is_symlink(),'STORAGE_TRANSITION_REVIEW_REQUIRED')
                head=read(transition)
                seal=head.pop('seal',None)
                require(head.get('schema')==2 and head.get('phase')=='local' and head.get('pending') is None
                        and head['current']['mode']=='local' and seal==sha(json.dumps(head,sort_keys=True,separators=(',',':')).encode()),
                        'STORAGE_TRANSITION_REVIEW_REQUIRED')
            h=c.host_housekeeper()
            require(h.engine.pending_release_admission(path.parent) is None,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED')
    except BaseException:
        os.close(fd);raise
    return fd

def phase(state,path,name,fn):
    row={'status':'running','started':now()};state['phases'][name]=row;state['current']=name;atomic(path,state)
    print('DEPLOY_PHASE='+name,flush=True)
    try:
        result=fn()
        row.update(status='passed',finished=now());
        if isinstance(result,str):row['evidence']=result
    except BaseException as e:
        row.update(status='failed',finished=now(),error=type(e).__name__)
        state['status']='blocked';atomic(path,state);raise
    atomic(path,state);print('DEPLOY_PHASE_PASS='+name,flush=True)
    return result

def verify_backup(role,path):
    p=P(path);require(p.parent==P('/var/backups') and p.name.startswith('zoebuild-deploy-'+role+'-') and p.is_dir() and not p.is_symlink(),'BACKUP_PATH')
    rows=read(p/'manifest.json');require(isinstance(rows,list) and bool(rows),'BACKUP_MANIFEST')
    for r in rows:
        q=p/r['backup'];require(q.parent==p and c.file_digest(q)==r['sha256'],'BACKUP_INTEGRITY')
        if 'source' in r:require(c.file_digest(P(r['source']))==r['sha256'],'BACKUP_CONFIG_DRIFT')
    require(role!='web' or any(r.get('database')=='zoeskoul' and r.get('cluster')==c.PLATFORM_SYSTEM_ID for r in rows),'BACKUP_DB_IDENTITY')
    return str(p)

def health(role):
    for name in c.WEB_NAMES if role=='web' else c.INFRA_NAMES:
        r=c.inspect(c.D,'container',name)
        require(r['State']['Running'],'SERVICE_NOT_RUNNING:'+name)
        expected=('healthy','none') if name=='zoebuild-app-postgres18' else ('healthy',)
        require(r['State'].get('Health',{}).get('Status','none') in expected,'SERVICE_UNHEALTHY:'+name)
    print('EXISTING_SERVICE_HEALTH=PASS',flush=True)

def host_run(role,id):
    require(os.geteuid()==0,'ROOT_REQUIRED');d=rootdir(id);m=manifest(d/'release.json');c.configure(m)
    require(socket.gethostname()==m['HOSTS'][role][1],'HOST_IDENTITY')
    os.umask(0o077);os.environ.pop('DOCKER_HOST',None);os.environ.pop('DOCKER_CONTEXT',None)
    fd=lock(BASE/'deployment.lock');path=d/'state.json'
    logfd=os.open(d/'deployment.log',os.O_CREAT|os.O_APPEND|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    os.dup2(logfd,1);os.dup2(logfd,2);os.close(logfd)
    try:
        old=read(path) if path.exists() else {};require(not old or (old['role']==role and old['release']==m['SHA']),'JOURNAL_IDENTITY')
        if old:
            atomic(d/('attempt-%06d.json'%old['attempt']),old)
        state={'schema':1,'role':role,'release':m['SHA'],'run_id':id,'status':'running','started':now(),'current':'initializing','phases':{},'attempt':old.get('attempt',0)+1}
        atomic(path,state)
        before=c.snapshot(c.D)
        # Always revalidate live prerequisites on resume; never trust old image/config evidence alone.
        phase(state,path,'stage-images',lambda:c.stage_host(role))
        configs={}
        def configuration():
            for p,h in c.CONFIGS[role].items():require(c.file_digest(P(p))==h,'LIVE_COMPOSE_FILE_CHANGED:'+P(p).name)
            for name in c.SERVICES:
                if (role=='web' and name.startswith('zoebuild-web-')) or (role=='infra' and name=='zoebuild-runner-runner-1'):configs[name]=c.checked_config(name)
        phase(state,path,'configuration',configuration)
        if role=='web':
            phase(state,path,'receiver-parity',c.receiver_check)
            rows=phase(state,path,'catalog-status',lambda:catalog.inventory(m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID']))
            commercial=phase(state,path,'candidate-commercial-configuration',lambda:catalog.release_check_environment(configs[catalog.NAMES[0]],configs[c.WORKER],rows,m['LIVE_CATALOG_REVISION']))
            phase(state,path,'worker-release-check',lambda:c.worker_check(*configs[c.WORKER],commercial_env=commercial))
        else:phase(state,path,'hosting-runtime-check',lambda:c.hosting_check(d/'hosting.tar.gz'))
        require(c.snapshot(c.D)==before,'EXISTING_CONTAINER_INVENTORY_CHANGED')
        # Fresh backups on a new attempt. Never silently treat an older DB snapshot as current.
        phase(state,path,'backup',lambda:verify_backup(role,c.backup(role)))
        phase(state,path,'health',lambda:health(role))
        require(c.snapshot(c.D)==before,'EXISTING_CONTAINER_INVENTORY_CHANGED')
        state.update(status='prepared',current='activation-not-authorized',finished=now());atomic(path,state)
        print('DEPLOY_PREPARED=PASS ROLE='+role,flush=True)
        print('PRODUCTION_ACTIVATION=NOT_PERFORMED',flush=True)
    except BaseException:
        if 'state' in locals():state.update(status='blocked',finished=now());atomic(path,state)
        raise
    finally:os.close(fd)

def install(role,id,archive):
    require(os.geteuid()==0,'ROOT_REQUIRED');os.umask(0o077);id=run_id(id)
    raw=P(archive).read_bytes();require(sha(raw)==id,'PACKAGE_CHECKSUM')
    BASE.mkdir(mode=0o700,exist_ok=True);(BASE/'runs').mkdir(mode=0o700,exist_ok=True)
    for p in (BASE,BASE/'runs'):require(p.is_dir() and not p.is_symlink() and p.stat().st_uid==0 and p.stat().st_mode&0o077==0,'STATE_DIRECTORY_PERMISSIONS')
    d=rootdir(id)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        require(sorted(z.namelist())==sorted(FILES),'PACKAGE_INVENTORY')
        if not d.exists():
            tmp=P(tempfile.mkdtemp(prefix='.install-',dir=BASE/'runs'))
            try:
                for n in FILES:(tmp/n).write_bytes(z.read(n))
                (tmp/'package.sha256').write_text(id+'\n');os.rename(tmp,d)
            finally:
                if tmp.exists():shutil.rmtree(tmp)
        require(d.is_dir() and not d.is_symlink() and d.stat().st_uid==0 and d.stat().st_mode&0o077==0,'RUN_DIRECTORY_PERMISSIONS')
        for n in FILES:require(c.file_digest(d/n)==sha(z.read(n)),'INSTALLED_PACKAGE_DRIFT')
    m=manifest(d/'release.json');require(socket.gethostname()==m['HOSTS'][role][1],'HOST_IDENTITY')
    require(c.file_digest(d/'hosting.tar.gz')==m['BUNDLE_SHA'],'BUNDLE_PIN')
    unit='zoebuild-deploy-'+id[:24]
    probe=subprocess.run(['systemctl','is-active','--quiet',unit],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    if probe.returncode==0:
        print('DURABLE_JOB_ALREADY_ACTIVE='+unit,flush=True);return
    statefile=d/'state.json'
    if statefile.exists() and read(statefile).get('status')=='prepared':
        print('DURABLE_PREPARATION_ALREADY_RECORDED='+role,flush=True);return
    subprocess.run(['systemd-run','--no-block','--collect','--unit='+unit,'--property=Type=exec','--property=UMask=0077','--property=WorkingDirectory='+str(d),'/usr/bin/python3','-B',str(d/'deploy.py'),'_run',role,id],check=True)
    print('DURABLE_JOB_SUBMITTED='+unit,flush=True)

def status(role,id,logs=False):
    require(os.geteuid()==0,'ROOT_REQUIRED');d=rootdir(id);require(d.is_dir(),'RUN_NOT_INSTALLED');m=manifest(d/'release.json');require(socket.gethostname()==m['HOSTS'][role][1],'HOST_IDENTITY')
    p=d/'state.json';state=read(p) if p.exists() else {'status':'journal-pending'}
    active=subprocess.run(['systemctl','is-active','--quiet','zoebuild-deploy-'+id[:24]+'.service'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
    if state.get('status')=='running' and not active:state['status']='interrupted-or-inactive'
    state['systemd_active']=active;print(json.dumps(state,indent=2))
    if logs:
        if (d/'deployment.log').is_file():subprocess.run(['tail','-n','160',str(d/'deployment.log')],check=True)
        else:print('DEPLOYMENT_LOG_PENDING')

def package(mpath):
    m=manifest(mpath);root=HERE.parent
    with tempfile.TemporaryDirectory(prefix='zb-deploy-package-') as work:
        bundle=P(work)/'hosting.tar.gz';subprocess.run([sys.executable,'-B',str(root/'package-hosting.py'),'--self-test','--output',str(bundle)],cwd=root,check=True)
        require(c.file_digest(bundle)==m['BUNDLE_SHA'],'LOCAL_HOSTING_BUNDLE_HASH')
        b=io.BytesIO()
        with zipfile.ZipFile(b,'w',compression=zipfile.ZIP_DEFLATED) as z:
            for name,src in [('image_retention.py',retention_source()),('deploy.py',HERE/'deploy.py'),('checks.py',HERE/'checks.py'),('catalog.py',HERE/'catalog.py'),('release.json',mpath),('hosting.tar.gz',bundle)]:
                zi=zipfile.ZipInfo(name,date_time=(1980,1,1,0,0,0));zi.compress_type=zipfile.ZIP_DEFLATED;z.writestr(zi,src.read_bytes())
        return m,b.getvalue()
def receipt_path(m):return P.home()/'.local/state/zoebuild-deploy'/ (m['SHA']+'.json')
# Operator transport only. Remote execution remains governed by sudo and the
# existing durable deployment journals; a disconnected client is not rollback.
SSH_OPTIONS=['-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=15',
             '-o','ConnectionAttempts=1','-o','ServerAliveInterval=15',
             '-o','ServerAliveCountMax=3','-o','NumberOfPasswordPrompts=1']
SSH_COMMAND_TIMEOUT=1800
SSH_SUDO_PROMPT_TIMEOUT=120
_RECEIPT_LINE=re.compile(rb'(UPDATE_(?:STAGE|PREPARE|HOSTED_STAGE|HOSTED_PLAN)_SHA256|INGRESS_RETIREMENT_SHA256)=([a-f0-9]{64})')
_RETIREMENT_RESULT=re.compile(rb'(INGRESS_RETIREMENT)=(PASS)')
_MONITOR_OUTCOME=re.compile(rb'(ROUTINE_MONITOR_OUTCOME)=(deployed|rolled-back)')
_RECEIPT_ROLE=re.compile(rb'((?:UPDATE_(?:STAGE|PREPARE|HOSTED_STAGE)_ROLE|ROUTINE_BIND_ROLE))=PASS (web|infra)')
_SUDO_PROMPT=re.compile(rb'(?:\[sudo\]|ZoeBuild sudo) password for [^\r\n:]{1,128}: ?$')

class TransportOutput:
    """Bounded marker extraction; never retain password prompts or arbitrary logs."""
    def __init__(self):self.line=b'';self.overflow=False;self.markers={};self.duplicates=set()
    def feed(self,data):
        pieces=data.split(b'\n')
        for i,piece in enumerate(pieces):
            if len(self.line)+len(piece)>4096:self.overflow=True;self.line=b''
            if not self.overflow:self.line+=piece
            if i<len(pieces)-1:
                if not self.overflow:
                    line=self.line.strip();match=_RECEIPT_LINE.fullmatch(line) or _RECEIPT_ROLE.fullmatch(line) or _RETIREMENT_RESULT.fullmatch(line) or _MONITOR_OUTCOME.fullmatch(line)
                    if match:
                        k,v=(x.decode('ascii') for x in match.groups())
                        if k in self.markers:self.duplicates.add(k)
                        self.markers[k]=v
                self.line=b'';self.overflow=False
    def pins(self):
        require(not self.duplicates,'SSH_DUPLICATE_RECEIPT_MARKER');return dict(self.markers)


# This is a connectivity probe, never a remote command or authentication
# attempt. It is deliberately separate from the durable dispatch below.
SSH_BANNER_RETRY_DELAYS=(0,5,10,20,30,60)

def ssh_banner_ready(host,timeout=15):
    deadline=time.monotonic()+timeout
    try:
        with socket.create_connection((host,22),timeout=timeout) as conn:
            pending=b'';received=0
            while received<4096:
                remaining=deadline-time.monotonic()
                if remaining<=0:return False
                conn.settimeout(remaining)
                data=conn.recv(min(512,4096-received))
                if not data:return False
                received+=len(data);pending+=data
                while b'\n' in pending:
                    line,pending=pending.split(b'\n',1)
                    if line.startswith((b'SSH-2.0-',b'SSH-1.99-')):return True
                # Bound the total pre-identification bytes as well as each line.
                if len(pending)>=4096:return False
    except OSError:
        return False
    return False

def wait_for_ssh_banner(host,role,terminal,*,probe=None,sleep=None,delays=SSH_BANNER_RETRY_DELAYS):
    probe=ssh_banner_ready if probe is None else probe
    sleep=time.sleep if sleep is None else sleep
    for index,delay in enumerate(delays,1):
        if delay:
            terminal.write((f'SSH_CONNECTIVITY_RETRY={role} ATTEMPT={index}/{len(delays)} WAIT_SECONDS={delay}\n').encode());terminal.flush()
            sleep(delay)
        if probe(host):
            if index>1:
                terminal.write((f'SSH_CONNECTIVITY_RECOVERED={role} ATTEMPT={index}\n').encode());terminal.flush()
            return
    terminal.write((f'SSH_CONNECTIVITY_EXHAUSTED={role} REMOTE_COMMAND_DISPATCHED=NO\n').encode());terminal.flush()
    raise RuntimeError('SSH_CONNECTIVITY_EXHAUSTED:'+role)


def relay_ssh(args,role,terminal,output,mirror,timeout=SSH_COMMAND_TIMEOUT,capture=False,
              prompt_timeout=SSH_SUDO_PROMPT_TIMEOUT,heartbeat=30,allow_input=True):
    import select
    # The canonical direct Web/Infra transport uses a numeric address. Do not
    # probe arbitrary SSH invocations or bypass the normal host-key check.
    if args[0]=='ssh' and role in ('web','infra','web-auth','infra-auth'):
        target=args[-2]
        if re.fullmatch(r'deploy@[0-9.]+',target):
            wait_for_ssh_banner(target.split('@',1)[1],role,terminal)
    # No line buffering: sudo prompts do not end in a newline. Only the actual
    # terminal receives interactive input. Do not log or read keystrokes.
    terminal.write(('\nSSH_BEGIN='+role+' (authenticate in this terminal if prompted)\n').encode());terminal.flush()
    parser=TransportOutput();captured=bytearray();last=time.monotonic();deadline=last+timeout;auth_deadline=None
    proc=subprocess.Popen(args,stdin=terminal if allow_input else subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=terminal)
    try:
        while True:
            now=time.monotonic()
            if now>=deadline or auth_deadline is not None and now>=auth_deadline:
                kind='SSH_SUDO_PROMPT_TIMEOUT' if auth_deadline is not None and now>=auth_deadline else 'SSH_COMMAND_TIMEOUT'
                terminal.write(('\n'+kind+'='+role+' REMOTE_OUTCOME_UNCONFIRMED; inspect status before retry\n').encode());terminal.flush()
                raise subprocess.CalledProcessError(124,['ssh',role])
            ready,_,_=select.select([proc.stdout],[],[],min(1,deadline-now,auth_deadline-now if auth_deadline is not None else 1))
            if not ready:
                if auth_deadline is None and now-last>=heartbeat:
                    terminal.write(('\nSSH_IN_PROGRESS='+role+' (no recent remote output)\n').encode());terminal.flush();last=now
                continue
            data=os.read(proc.stdout.fileno(),65536)
            if not data:break
            if mirror:terminal.write(data);terminal.flush()
            output.write(data);output.flush();last=time.monotonic()
            parser.feed(data)
            if b'\n' in data:auth_deadline=None
            if not parser.overflow and _SUDO_PROMPT.search(parser.line) and auth_deadline is None:auth_deadline=last+prompt_timeout
            if capture:
                captured.extend(data);require(len(captured)<=1048576,'PEER_ENROLLMENT_OUTPUT_LIMIT')
        try:code=proc.wait(timeout=max(.01,deadline-time.monotonic()))
        except subprocess.TimeoutExpired:raise subprocess.CalledProcessError(124,['ssh',role]) from None
        if code:raise subprocess.CalledProcessError(code,['ssh',role])
        terminal.write(('\nSSH_COMPLETE='+role+'\n').encode());terminal.flush()
        return bytes(captured) if capture else parser.pins()
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:proc.wait(timeout=3)
            except subprocess.TimeoutExpired:proc.kill();proc.wait()
        proc.stdout.close()


def operator_sudo_mode():
    mode=os.environ.get('ZOEBUILD_DEPLOY_SUDO','auto')
    require(mode in ('auto','interactive','cached'),'OPERATOR_SUDO_MODE_INVALID')
    return mode


def operator_transport_command(cmd,mode=None):
    mode=operator_sudo_mode() if mode is None else mode
    require(mode in ('auto','interactive','cached'),'OPERATOR_SUDO_MODE_INVALID')
    # Rewrite only direct canonical dispatch, never arbitrary quoted code.
    if mode in ('auto','cached') and cmd.startswith('sudo /usr/bin/python3 '):
        return 'sudo -n '+cmd[5:]
    return cmd


def operator_mirror(stdout_isatty,mode=None):
    # Normal stdout (including tee) receives each line exactly once. In the
    # explicit interactive fallback keep prompts visible during redirection.
    mode=operator_sudo_mode() if mode is None else mode
    output=os.environ.get('ZOEBUILD_DEPLOY_OUTPUT','mirror' if mode=='interactive' else 'tee')
    require(output in ('mirror','tee'),'OPERATOR_OUTPUT_MODE_INVALID')
    return not stdout_isatty and output=='mirror'


def operator_auth_command(m,role,operation):
    host=shlex.quote(m['HOSTS'][role][1])
    return 'test "$(id -un)" = deploy && test "$(hostname)" = '+host+' && /usr/bin/sudo '+operation


def ssh(m,role,cmd,tty=True,timeout=SSH_COMMAND_TIMEOUT,capture=False,auth_only=False,prefix='',sealed=False):
    mode='interactive' if auth_only else operator_sudo_mode()
    direct=cmd.startswith('sudo /usr/bin/python3 ')
    require(not prefix or direct and tty,'SSH_PRIVILEGED_PREFIX_SCOPE')
    require(not auth_only or tty and not capture and not prefix,'SSH_AUTH_ONLY_SCOPE')
    require(not sealed or direct and tty and capture and not auth_only and not prefix,'SSH_SEALED_SCOPE')
    require(not (direct and mode=='auto') or tty,'SSH_AUTO_AUTH_TERMINAL_REQUIRED')
    target='deploy@'+m['HOSTS'][role][0];base=['ssh',*SSH_OPTIONS,*(['-o','BatchMode=yes'] if not tty else []),'-tt' if tty else '-nT',target]
    args=base+[prefix+operator_transport_command(cmd,mode)]
    if tty:
        try:terminal=open('/dev/tty','r+b',buffering=0)
        except OSError:raise RuntimeError('SSH_INTERACTIVE_TERMINAL_REQUIRED') from None
        with terminal as terminal:
            # Authentication is a distinct, non-mutating command. sudo itself
            # checks/refreshes the global timestamp and only asks if expired.
            # Keep its output on the actual terminal, not in tee or receipts.
            mirror=operator_mirror(sys.stdout.isatty(),mode)
            if direct and mode=='auto':
                relay_ssh(base+[operator_auth_command(m,role,'-v')],role+'-auth',terminal,terminal,False,timeout=SSH_SUDO_PROMPT_TIMEOUT+30)
                print('OPERATOR_AUTH_READY='+role,flush=True)
            # Never retry this dispatch automatically, even if sudo expires
            # between validation and execution or SSH loses the connection.
            if sealed and mode in ('auto','cached'):
                # Only the separate authentication channel may read terminal input.
                args=['ssh',*SSH_OPTIONS,'-o','BatchMode=yes','-nT',target,operator_transport_command(cmd,mode)]
                return relay_ssh(args,role,terminal,sys.stdout.buffer,mirror,timeout,capture,allow_input=False)
            return relay_ssh(args,role,terminal,terminal if auth_only else sys.stdout.buffer,False if auth_only else mirror,timeout,capture)
    require(not capture,'SSH_CAPTURE_REQUIRES_INTERACTIVE_TERMINAL')
    print('SSH_CONNECT='+role,file=sys.stderr,flush=True)
    try:return subprocess.check_output(args,text=True,timeout=60).strip()
    except subprocess.TimeoutExpired:raise RuntimeError('SSH_NONINTERACTIVE_TIMEOUT:'+role) from None


def status_ssh(m,role,cmd,capture=False):
    # Explicit cached mode uses the existing noninteractive transport. This
    # never renews sudo, prompts for a password, retries, or changes grants.
    # Only read-only status dispatchers use this helper; mutation dispatch and
    # the default operator authentication flow keep their terminal contract.
    if operator_sudo_mode()=='cached':
        raw=ssh(m,role,cmd,tty=False)
        require(len(raw.encode())<=1048576,'STATUS_OUTPUT_LIMIT')
        print(raw,flush=True)
        if capture:return raw.encode()
    else:return ssh(m,role,cmd,**({'capture':True} if capture else {}))


OPERATOR_POLICY_SOURCE=r'''
import os, pathlib, stat, subprocess, tempfile
POLICY=b"# ZoeInfra operator sudo timestamp (no command grants)\nDefaults:deploy timestamp_type=global, timestamp_timeout=30\n"
NAME="90-zoebuild-deploy-auth"
def policy_change(directory, action, validate, owner=0):
    directory=pathlib.Path(directory)
    st=directory.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=owner or st.st_mode&0o022:
        raise RuntimeError("OPERATOR_POLICY_DIRECTORY_UNSAFE")
    path=directory/NAME
    def existing():
        try:st=path.lstat()
        except FileNotFoundError:return False
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=owner or stat.S_IMODE(st.st_mode)!=0o440 or path.read_bytes()!=POLICY:
            raise RuntimeError("OPERATOR_POLICY_DRIFT")
        return True
    def sync():
        fd=os.open(directory,os.O_DIRECTORY)
        try:os.fsync(fd)
        finally:os.close(fd)
    validate(None)
    present=existing()
    if action=="configure" and present or action=="remove" and not present:return "unchanged"
    if action not in ("configure","remove"):raise RuntimeError("OPERATOR_POLICY_ACTION")
    fd,temp=tempfile.mkstemp(prefix=".zoebuild-auth-",dir=directory)
    tmp=pathlib.Path(temp)
    try:
        with os.fdopen(fd,"wb") as f:
            os.fchmod(f.fileno(),0o440);f.write(POLICY);f.flush();os.fsync(f.fileno())
        validate(tmp)
        if action=="configure":
            os.link(tmp,path);sync()
            try:validate(None)
            except BaseException:
                if existing():path.unlink();sync()
                raise
        else:
            if not existing():raise RuntimeError("OPERATOR_POLICY_DRIFT")
            path.unlink();sync()
            try:validate(None)
            except BaseException:
                os.link(tmp,path);sync();raise
        return "changed"
    finally:tmp.unlink(missing_ok=True)
def main(action,host):
    import socket
    if os.geteuid()!=0 or os.environ.get("SUDO_USER")!="deploy" or socket.gethostname()!=host:
        raise RuntimeError("OPERATOR_POLICY_IDENTITY")
    def validate(p):
        args=["/usr/sbin/visudo","-c"] if p is None else ["/usr/sbin/visudo","-cf",str(p)]
        subprocess.run(args,check=True,timeout=20,stdout=subprocess.DEVNULL)
    state=policy_change("/etc/sudoers.d",action,validate)
    print("OPERATOR_POLICY="+state+" NO_COMMAND_GRANTS=YES",flush=True)
if __name__=="__main__":
    import sys
    main(*sys.argv[1:])
'''

def operator_auth(m,action,remote=None):
    """Opt-in operator credential cache only; no policy installation or release approval."""
    require(action in ('begin','status','end','configure','remove'),'OPERATOR_AUTH_ACTION')
    remote=remote or (lambda m,role,cmd:ssh(m,role,cmd,auth_only=True))
    def invoke(role,operation):
        remote(m,role,operator_auth_command(m,role,operation))
    failed=[];attempted=[]
    for role in ('web','infra'):
        try:
            attempted.append(role)
            if action=='begin':
                invoke(role,'-v')
                # A separate SSH channel and PTY must reuse the server cache.
                invoke(role,'-n -v')
            elif action=='status':invoke(role,'-n -v')
            elif action=='end':invoke(role,'-k')
            else:
                # An existing authorized operator must approve sudo itself.
                remote(m,role,'sudo /usr/bin/python3 -I -B -c '+shlex.quote(OPERATOR_POLICY_SOURCE)+' '+shlex.quote(action)+' '+shlex.quote(m['HOSTS'][role][1]))
                if action=='remove':invoke(role,'-K')
            print('OPERATOR_AUTH_'+action.upper()+'=PASS '+role,flush=True)
        except (RuntimeError,OSError,subprocess.SubprocessError):
            failed.append(role)
            print('OPERATOR_AUTH_'+action.upper()+'=FAILED '+role,file=sys.stderr,flush=True)
            if action=='begin':
                for target in attempted:
                    try:invoke(target,'-k')
                    except (RuntimeError,OSError,subprocess.SubprocessError):
                        print('OPERATOR_AUTH_CLEAR_UNCONFIRMED='+target,file=sys.stderr,flush=True)
                break
    require(not failed,'OPERATOR_AUTH_'+action.upper()+'_INCOMPLETE:'+','.join(failed))
    print('OPERATOR_AUTH_SCOPE=operator-only DEPLOYMENT_AUTHORIZED=NO',flush=True)


def save_update_receipt(phase,role,cfg,tool,pin,pins=None,root=None):
    # Local convenience copy, not an authorization or substitute for remote
    # receipt validation. Each successful host can be recovered independently.
    require(phase in ('stage','prepare','bind','ingress-retirement') and role in ('web','infra','both') and (phase=='bind')==(role=='both') and (phase!='ingress-retirement' or role=='web'),'LOCAL_UPDATE_RECEIPT_SCOPE')
    run_id(tool);run_id(pin)
    root=root or P.home()/'.local/state/zoebuild-deploy/update-receipts'
    temp=None
    try:
        root.mkdir(mode=0o700,parents=True,exist_ok=True)
        require(not root.is_symlink() and root.is_dir() and root.stat().st_uid==os.getuid() and not root.stat().st_mode&0o077,'LOCAL_UPDATE_RECEIPT_DIRECTORY_UNSAFE')
        fd,temp=tempfile.mkstemp(prefix='.receipt-',dir=root)
        name=root/(phase+'-'+role+'-'+P(temp).name.removeprefix('.receipt-')+'.json')
        with os.fdopen(fd,'w') as f:
            json.dump({'schema':1,'phase':phase,'role':role,'release':cfg['release'],'app':cfg['app'],'runner':cfg['runner'],'configuration_sha256':sha(json.dumps(cfg,sort_keys=True,separators=(',',':')).encode()),'tool_sha256':tool,'pin':pin,'input_pins':pins,'activation_authorized':False},f,sort_keys=True,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
        os.replace(temp,name);temp=None
        fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
        try:os.fsync(fd)
        finally:os.close(fd)
        print('LOCAL_UPDATE_RECEIPT='+str(name),flush=True);return name
    except (OSError,RuntimeError):
        print('LOCAL_UPDATE_RECEIPT_UNAVAILABLE: retain the verified remote pin; do not repeat solely for local logging',file=sys.stderr,flush=True)
        return None
    finally:
        if temp is not None:
            with contextlib.suppress(OSError):os.unlink(temp)


def transport_selftest():
    from unittest.mock import patch,MagicMock
    events=[];messages=io.BytesIO()
    def probe(host):
        events.append(host)
        return len(events)==3
    wait_for_ssh_banner('192.0.2.2','web-auth',messages,probe=probe,sleep=lambda _:None,delays=(0,1,2))
    assert events==['192.0.2.2']*3 and b'SSH_CONNECTIVITY_RECOVERED=web-auth ATTEMPT=3' in messages.getvalue()
    messages=io.BytesIO()
    try:wait_for_ssh_banner('192.0.2.2','web',messages,probe=lambda host:False,sleep=lambda _:None,delays=(0,1))
    except RuntimeError as e:assert str(e)=='SSH_CONNECTIVITY_EXHAUSTED:web'
    else:raise AssertionError('unavailable SSH was dispatched')
    assert b'REMOTE_COMMAND_DISPATCHED=NO' in messages.getvalue()
    # The banner may be fragmented; an invalid endpoint never authorizes dispatch.
    conn=MagicMock();conn.__enter__.return_value=conn;conn.recv.side_effect=[b'notice\r\nSSH-',b'2.0-fixture\r\n']
    with patch('socket.create_connection',return_value=conn):assert ssh_banner_ready('192.0.2.2')
    conn.recv.side_effect=[b'HTTP/1.1 200 OK\r\n',b'']
    with patch('socket.create_connection',return_value=conn):assert not ssh_banner_ready('192.0.2.2')
    with patch('socket.create_connection',side_effect=TimeoutError):assert not ssh_banner_ready('192.0.2.2')
    with patch.object(sys.modules[__name__],'wait_for_ssh_banner',side_effect=RuntimeError('SSH_CONNECTIVITY_EXHAUSTED:web')),patch('subprocess.Popen') as spawn:
        try:relay_ssh(['ssh','-tt','deploy@192.0.2.2','fixture'],'web',io.BytesIO(),io.BytesIO(),False)
        except RuntimeError:pass
        else:raise AssertionError('unavailable SSH was dispatched')
        spawn.assert_not_called()
    print('SSH_CONNECTIVITY_RECOVERY_SELF_TEST=PASS (bounded banner retries, no remote replay)')
    p=TransportOutput();p.feed(b'[sudo] password for deploy: ');assert not p.markers and _SUDO_PROMPT.search(p.line)
    p.feed(b'\r\n'+b'X'*8000+b'\nUPDATE_PREPARE_SHA256='+b'a'*20);p.feed(b'a'*44+b'\r\nUPDATE_PREPARE_ROLE=PASS infra\r\n');assert p.pins()=={'UPDATE_PREPARE_SHA256':'a'*64,'UPDATE_PREPARE_ROLE':'infra'}
    q=TransportOutput();q.feed(b'INGRESS_RETIREMENT_SHA256='+b'f'*64+b'\r\nINGRESS_RETIREMENT=PASS\n');assert q.pins()=={'INGRESS_RETIREMENT_SHA256':'f'*64,'INGRESS_RETIREMENT':'PASS'}
    p.feed(b'UPDATE_PREPARE_SHA256='+b'a'*64+b'\n')
    try:p.pins()
    except RuntimeError:pass
    else:raise AssertionError('duplicate pin accepted')
    with tempfile.TemporaryFile('w+b') as terminal:
        output=io.BytesIO();cmd=[sys.executable,'-c',"import os,time;os.write(1,b'[sudo] password for deploy: ');time.sleep(.05);os.write(1,b'\\r\\nUPDATE_STAGE_SHA256='+b'b'*64+b'\\nUPDATE_STAGE_ROLE=PASS web\\n')"]
        pins=relay_ssh(cmd,'web',terminal,output,True,timeout=3)
        terminal.seek(0);shown=terminal.read();assert b'password for deploy:' in shown and b'password for deploy:' in output.getvalue() and pins['UPDATE_STAGE_SHA256']=='b'*64
    with tempfile.TemporaryFile('w+b') as terminal:
        terminal.write(b'old pasted data');terminal.seek(0)
        raw=relay_ssh([sys.executable,'-c','import sys; assert sys.stdin.read()==""; print("SEALED=YES")'],'web',terminal,io.BytesIO(),False,timeout=3,capture=True,allow_input=False)
        assert raw==b'SEALED=YES\n'
    # A fake remote authentication program reads the terminal, while the
    # output destination is a separate buffer (as in a redirected invocation).
    import pty,select,threading
    master,slave=pty.openpty();seen=bytearray();accepted=[];fixture=b'fixture-only-not-a-secret'
    def operator():
        deadline=time.monotonic()+3
        while time.monotonic()<deadline:
            ready,_,_=select.select([master],[],[],.1)
            if ready:
                try:seen.extend(os.read(master,4096))
                except OSError:return
                if b'[sudo] password for deploy:' in seen:
                    os.write(master,fixture+b'\n');accepted.append(True);return
    worker=threading.Thread(target=operator);worker.start()
    try:
        with os.fdopen(slave,'r+b',buffering=0) as terminal:
            child="import os,sys,termios;state=termios.tcgetattr(0);state[3]&=~termios.ECHO;termios.tcsetattr(0,termios.TCSANOW,state);os.write(1,b'[sudo] password for deploy: ');assert sys.stdin.buffer.readline().strip()==b'fixture-only-not-a-secret';os.write(1,b'\\nUPDATE_PREPARE_SHA256='+b'c'*64+b'\\nUPDATE_PREPARE_ROLE=PASS infra\\n')"
            output=io.BytesIO();pins=relay_ssh([sys.executable,'-c',child],'infra',terminal,output,True,timeout=5)
            assert pins['UPDATE_PREPARE_ROLE']=='infra' and fixture not in output.getvalue()
        worker.join(4);assert accepted==[True] and not worker.is_alive() and fixture not in seen
    finally:
        worker.join(4);os.close(master)
    with tempfile.TemporaryFile('w+b') as terminal:
        try:relay_ssh([sys.executable,'-c',"import os,time;os.write(1,b'[sudo] password for deploy: ');time.sleep(10)"],'infra',terminal,io.BytesIO(),True,timeout=5,prompt_timeout=.1)
        except subprocess.CalledProcessError as e:assert e.returncode==124
        else:raise AssertionError('auth timeout not enforced')
        terminal.seek(0);assert b'SSH_SUDO_PROMPT_TIMEOUT=infra' in terminal.read()
    with tempfile.TemporaryFile('w+b') as terminal:
        try:relay_ssh([sys.executable,'-c','import time;time.sleep(10)'],'web',terminal,io.BytesIO(),True,timeout=.1)
        except subprocess.CalledProcessError as e:assert e.returncode==124
        else:raise AssertionError('command timeout not enforced')
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp);cfg={'release':'a'*40,'app':'candidate','runner':None}
        path=save_update_receipt('prepare','infra',cfg,'b'*64,'c'*64,{'web':'d'*64},root)
        doc=read(path);assert doc['activation_authorized'] is False and doc['pin']=='c'*64 and path.stat().st_mode&0o777==0o600
    m={'HOSTS':{'infra':['192.0.2.1','fixture']}}
    with patch('subprocess.check_output',return_value='fixture\n') as call:
        assert ssh(m,'infra','fixture',False)=='fixture';args=call.call_args.args[0];assert 'StrictHostKeyChecking=yes' in args and 'ConnectTimeout=15' in args and 'ServerAliveCountMax=3' in args and call.call_args.kwargs['timeout']==60
    with patch('subprocess.check_output',side_effect=subprocess.TimeoutExpired(['fixture'],60)):
        try:c.out(['fixture'])
        except RuntimeError as e:assert str(e)=='DEPLOYMENT_INSPECTION_TIMEOUT'
        else:raise AssertionError('inspection timeout not enforced')
    m={'HOSTS':{'web':['192.0.2.2','fixture-web'],'infra':['192.0.2.1','fixture-infra']}}
    with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'cached','ZOEBUILD_DEPLOY_OUTPUT':'tee'}):
        assert operator_transport_command('sudo /usr/bin/python3 -I -B fixture')=='sudo -n /usr/bin/python3 -I -B fixture'
        assert operator_transport_command('echo sudo /usr/bin/python3')=='echo sudo /usr/bin/python3'
        assert not operator_mirror(False) and not operator_mirror(True)
    with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'interactive','ZOEBUILD_DEPLOY_OUTPUT':'mirror'}):
        assert operator_transport_command('sudo /usr/bin/python3 -B fixture')=='sudo /usr/bin/python3 -B fixture'
        assert operator_mirror(False) and not operator_mirror(True)
    with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'invalid'}):
        try:operator_transport_command('fixture')
        except RuntimeError:pass
        else:raise AssertionError('invalid sudo mode accepted')
    with patch.dict(os.environ,{},clear=True):
        assert operator_sudo_mode()=='auto' and not operator_mirror(False) and not operator_mirror(True)
        assert operator_transport_command('sudo /usr/bin/python3 -I -B fixture')=='sudo -n /usr/bin/python3 -I -B fixture'
        assert operator_transport_command('echo sudo /usr/bin/python3')=='echo sudo /usr/bin/python3'
        with tempfile.TemporaryFile('w+b') as terminal:
            with patch('builtins.open',return_value=contextlib.nullcontext(terminal)),patch.object(sys.modules[__name__],'relay_ssh',return_value={}) as relay:
                ssh(m,'infra','sudo /usr/bin/python3 -I -B fixture')
                assert relay.call_count==2
                auth,dispatch=[call.args for call in relay.call_args_list]
                assert auth[0][-1]=='test "$(id -un)" = deploy && test "$(hostname)" = fixture-infra && /usr/bin/sudo -v'
                assert auth[2] is terminal and auth[3] is terminal and auth[4] is False
                assert dispatch[0][-1]=='sudo -n /usr/bin/python3 -I -B fixture' and dispatch[3] is sys.stdout.buffer and dispatch[4] is False
                assert all('StrictHostKeyChecking=yes' in x[0] for x in (auth,dispatch))
                relay.reset_mock();relay.side_effect=[subprocess.CalledProcessError(1,['ssh'])]
                try:ssh(m,'web','sudo /usr/bin/python3 -B fixture')
                except subprocess.CalledProcessError:pass
                else:raise AssertionError('failed authentication accepted')
                assert relay.call_count==1
                relay.reset_mock();relay.side_effect=[{},subprocess.CalledProcessError(1,['ssh'])]
                try:ssh(m,'web','sudo /usr/bin/python3 -B fixture')
                except subprocess.CalledProcessError:pass
                else:raise AssertionError('failed dispatch accepted')
                assert relay.call_count==2
                relay.reset_mock();relay.side_effect=None
                ssh(m,'web','sudo /usr/bin/python3 -B fixture',prefix='set -e; ')
                assert relay.call_count==2 and relay.call_args.args[0][-1]=='set -e; sudo -n /usr/bin/python3 -B fixture'
                relay.reset_mock();ssh(m,'web','echo fixture');assert relay.call_count==1
                relay.reset_mock();ssh(m,'web','sudo /usr/bin/python3 -B fixture',auth_only=True)
                assert relay.call_count==1 and relay.call_args.args[0][-1]=='sudo /usr/bin/python3 -B fixture' and relay.call_args.args[3] is terminal
                with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'cached'}):
                    relay.reset_mock();ssh(m,'web','sudo /usr/bin/python3 -B fixture');assert relay.call_count==1 and relay.call_args.args[0][-1].startswith('sudo -n ')
                with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'interactive'}):
                    relay.reset_mock();ssh(m,'web','sudo /usr/bin/python3 -B fixture');assert relay.call_count==1 and relay.call_args.args[0][-1].startswith('sudo /usr/bin/python3 ')
            try:ssh(m,'web','sudo /usr/bin/python3 -B fixture',tty=False)
            except RuntimeError as e:assert str(e)=='SSH_AUTO_AUTH_TERMINAL_REQUIRED'
            else:raise AssertionError('auto authentication without terminal accepted')
    print('OPERATOR_AUTO_AUTH_SELF_TEST=PASS (default renewal, terminal-only auth, one dispatch, failure/no-replay, prefix, explicit modes and host-key scope; mocked SSH)')
    calls=[]
    def fake_auth(m,role,cmd):
        assert 'test "$(id -un)" = deploy' in cmd and 'fixture-'+role in cmd
        calls.append((role,cmd.split('/usr/bin/sudo ')[1]))
    operator_auth(m,'begin',fake_auth)
    assert calls==[('web','-v'),('web','-n -v'),('infra','-v'),('infra','-n -v')]
    calls.clear();operator_auth(m,'status',fake_auth);operator_auth(m,'end',fake_auth)
    assert calls==[('web','-n -v'),('infra','-n -v'),('web','-k'),('infra','-k')]
    calls.clear()
    def failing_auth(m,role,cmd):
        fake_auth(m,role,cmd)
        if role=='infra' and cmd.endswith('-n -v'):raise RuntimeError('fixture timestamp unavailable')
    try:operator_auth(m,'begin',failing_auth)
    except RuntimeError:pass
    else:raise AssertionError('unshared timestamp accepted')
    assert calls[-2:]==[('web','-k'),('infra','-k')]
    ns={'__name__':'operator_policy_fixture'};exec(compile(OPERATOR_POLICY_SOURCE,'operator-policy','exec'),ns)
    with tempfile.TemporaryDirectory() as temp:
        directory=P(temp);policy=directory/ns['NAME'];checks=[]
        def validate(path):checks.append(path is None)
        change=ns['policy_change'];owner=os.getuid()
        assert change(directory,'configure',validate,owner)=='changed' and policy.read_bytes()==ns['POLICY'] and policy.stat().st_mode&0o777==0o440
        assert change(directory,'configure',validate,owner)=='unchanged'
        assert change(directory,'remove',validate,owner)=='changed' and not policy.exists()
        checks.clear()
        def invalid_after(path):
            checks.append(path is None)
            if len(checks)==3:raise RuntimeError('fixture visudo rejection')
        try:change(directory,'configure',invalid_after,owner)
        except RuntimeError:pass
        else:raise AssertionError('invalid sudoers accepted')
        assert not policy.exists()
        change(directory,'configure',validate,owner);checks.clear()
        try:change(directory,'remove',invalid_after,owner)
        except RuntimeError:pass
        else:raise AssertionError('invalid removal accepted')
        assert policy.read_bytes()==ns['POLICY']
        policy.unlink();policy.symlink_to('/dev/null')
        try:change(directory,'configure',validate,owner)
        except RuntimeError:pass
        else:raise AssertionError('symlink policy accepted')
        assert policy.is_symlink();policy.unlink()
        policy.write_text('unreviewed');policy.chmod(0o440)
        try:change(directory,'remove',validate,owner)
        except RuntimeError:pass
        else:raise AssertionError('unreviewed policy removed')
        assert policy.read_text()=='unreviewed'
    print('OPERATOR_AUTH_SELF_TEST=PASS (two-host cache verification, cleanup, strict command scope, single-copy output, exact policy installation and rollback fixtures; no host access)')
    print('DEPLOYMENT_TRANSPORT_SELF_TEST=PASS (real local PTY prompt/input, credential exclusion, auth and command deadlines, pin parsing, private receipt, inspection timeout, strict host key; no host access)')

def submit(m,raw,role):
    id=sha(raw);target='deploy@'+m['HOSTS'][role][0];remote=ssh(m,role,'umask 077; mktemp -d /tmp/zb-deploy.XXXXXXXX',False)
    require(re.fullmatch(r'/tmp/zb-deploy\.[a-zA-Z0-9]{8}',remote),'REMOTE_STAGING_PATH')
    try:
        with tempfile.TemporaryDirectory() as td:
            archive=P(td)/'release.zip';archive.write_bytes(raw)
            subprocess.run(['scp',*SSH_OPTIONS,str(archive),str(HERE/'deploy.py'),str(HERE/'checks.py'),str(HERE/'catalog.py'),target+':'+remote+'/'],check=True,stdin=subprocess.DEVNULL,timeout=300)
        q=shlex.quote;prefix='set -e; cd '+q(remote)+'; printf "%s  %s\\n" '+q(c.file_digest(HERE/'deploy.py'))+' deploy.py '+q(c.file_digest(HERE/'checks.py'))+' checks.py '+q(c.file_digest(HERE/'catalog.py'))+' catalog.py | sha256sum -c -; '
        cmd='sudo /usr/bin/python3 -B '+q(remote+'/deploy.py')+' _install '+role+' '+id+' '+q(remote+'/release.zip')
        ssh(m,role,cmd,prefix=prefix)
    finally:
        with contextlib.suppress(Exception):ssh(m,role,'rm -rf -- '+shlex.quote(remote),False)
# Small standalone inspection command: it cannot depend on an installed engine.
REMOTE_INSPECTION = r"""
import json, os, pathlib, re, socket, subprocess, sys
role,host,id,mode=sys.argv[1:]
if os.geteuid()!=0 or socket.gethostname()!=host or role not in ('web','infra') or not re.fullmatch('[a-f0-9]{64}',id):
    raise SystemExit('REMOTE_INSPECTION_IDENTITY')
base=pathlib.Path('/var/lib/zoebuild-deploy');d=base/'runs'/id
unit='zoebuild-deploy-'+id[:24]+'.service'
for p in (base,base/'runs',d):
    if os.path.lexists(p) and (p.is_symlink() or not p.is_dir() or p.stat().st_uid!=0 or p.stat().st_mode&0o077):
        raise SystemExit('REMOTE_RUN_DIRECTORY_UNSAFE')
if mode=='unsubmitted':
    if os.path.lexists(d):raise SystemExit('OLD_RUN_EXISTS: use status/logs and retain its receipt')
    probe=subprocess.run(['systemctl','show','--property=LoadState','--value',unit],capture_output=True,text=True)
    if probe.returncode!=0 or probe.stdout.strip()!='not-found':raise SystemExit('OLD_UNIT_NOT_PROVEN_ABSENT')
    print('OLD_RUN_NOT_INSTALLED=PASS ROLE='+role,flush=True)
elif mode in ('status','logs'):
    if not os.path.lexists(d):
        print(json.dumps({'role':role,'run_id':id,'status':'not-installed','log_available':False}),flush=True)
    else:
        engine=d/'deploy.py'
        if not engine.is_file() or engine.is_symlink():raise SystemExit('INSTALLED_RUN_ENGINE_MISSING_OR_UNSAFE')
        os.execv('/usr/bin/python3',['/usr/bin/python3','-B',str(engine),'_'+mode,role,id])
else:raise SystemExit('REMOTE_INSPECTION_MODE')
"""
def inspect_remote(m,role,id,mode):
    run_id(id)
    ssh(m,role,'sudo /usr/bin/python3 -B -c '+shlex.quote(REMOTE_INSPECTION)+' '+ ' '.join(shlex.quote(v) for v in (role,m['HOSTS'][role][1],id,mode)))

def recover_unsubmitted(m,r,old_id,new_id,manifest_hash):
    old=read(r);require(run_id(old_id)==old['run_id'],'REPLACEMENT_RECEIPT_ID_MISMATCH')
    require(old['release']==m['SHA'] and old['manifest_sha256']==manifest_hash,'REPLACEMENT_RECEIPT_IDENTITY')
    require(old_id!=new_id,'REPLACEMENT_PACKAGE_UNCHANGED: use resume')
    for role in ('web','infra'):inspect_remote(m,role,old_id,'unsubmitted')
    archive=r.with_name(r.stem+'.unsubmitted-'+old_id+'.json')
    if archive.exists():require(read(archive)==old,'RECEIPT_ARCHIVE_CONFLICT')
    else:atomic(archive,old)
    print('UNSUBMITTED_RECEIPT_ARCHIVED='+str(archive),flush=True)

# Read-only diagnostic uses the already-bound immutable package. It does not
# change peer authorization, deployment receipts or the installed engine.
EXECUTOR_STATUS_SOURCE = r"""
import hashlib,io,json,os,pathlib,re,stat,subprocess,sys,zipfile

def need(ok,msg):
    if not ok:raise RuntimeError(msg)

def safe(p,directory=False):
    st=p.lstat();need(st.st_uid==0 and not st.st_mode&0o077 and (stat.S_ISDIR(st.st_mode) if directory else stat.S_ISREG(st.st_mode)),'EXECUTOR_STATUS_UNSAFE_PATH')

# Match routine_verify_package's reviewed module inventory, including the
# immutable hosting and renewal attachments. The bound routine_context below
# independently checks their policy hashes and the host/receipt identity.
def verify_bound_package(code,tool,prefix):
    package=code/'package.zip';safe(package);raw=package.read_bytes()
    need(0<len(raw)<=2097152 and hashlib.sha256(raw).hexdigest()==tool,prefix+'_PACKAGE_DIGEST')
    names={'application_update.py','deploy.py','checks.py','catalog.py','activation.py','runner_admission.py','cutover_coordinator.py','coordinator_peer.py','cutover_operations.py','hosting_upgrade.py','migration_authority.py','rehearsal.py','pre_migration_recovery.py','application_update_activation.py','renewal_enrollment.py','renewal_control_transition.py','renewal_owner_transition.py','renewal_web_proof.py','renewal_coordinator.py','renewal_gateway_transition.py'}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        # Older, already-bound packages remain inspectable using their exact
        # original digest. New routine bind/bootstrap requires this module.
        if 'hosting_static_rollout.py' in z.namelist():names.add('hosting_static_rollout.py')
        if 'release_retained_policy.py' in z.namelist():names.add('release_retained_policy.py')
        if 'platform_contract.py' in z.namelist():names.add('platform_contract.py')
        if 'platform_peer_schema_contract.py' in z.namelist():
            need('platform_contract.py' in names,'ROUTINE_PLATFORM_CONTRACT_INVENTORY');names.add('platform_peer_schema_contract.py')
        if 'v154-hosting.tar.gz' in z.namelist():
            need('hosting.tar.gz' in z.namelist(),prefix+'_PACKAGE_INVENTORY');names.add('v154-hosting.tar.gz')
        if 'hosted-stage-binding.json' in z.namelist():names.add('hosted-stage-binding.json')
        if 'schema-preparation-binding.json' in z.namelist():names.add('schema-preparation-binding.json')
        if 'redirect-hosting.tar.gz' in z.namelist():
            need('hosting.tar.gz' in z.namelist(),prefix+'_PACKAGE_INVENTORY')
            names.add('redirect-hosting.tar.gz')
        if 'hosting.tar.gz' in z.namelist():names.add('hosting.tar.gz')
        if 'renewal-compose.yml' in z.namelist():
            need('hosting.tar.gz' in names,prefix+'_PACKAGE_INVENTORY')
            names.add('renewal-compose.yml')
        need(len(z.namelist())==len(names) and set(z.namelist())==names and set(p.name for p in code.iterdir())==names|{'package.zip'},prefix+'_PACKAGE_INVENTORY')
        for n in names:safe(code/n);need((code/n).read_bytes()==z.read(n),prefix+'_PACKAGE_MODULE')

def executor_row(row):
    ident=row['Id'];state=row['State'];labels=row['Config'].get('Labels') or {}
    need(re.fullmatch('[a-f0-9]{64}',ident) and re.fullmatch('sha256:[a-f0-9]{64}',row['Image']),'EXECUTOR_STATUS_CONTAINER_IDENTITY')
    need(state['Status'] in ('created','running','paused','restarting','removing','exited','dead') and all(type(state[k]) is bool for k in ('Running','Paused','Restarting','OOMKilled')),'EXECUTOR_STATUS_CONTAINER_STATE')
    purpose=labels.get('com.zoeskoul.runner.purpose')
    if purpose not in ('tanstack-start-preview','production-build','build-bootstrap','project-thumbnail'):purpose='other' if purpose else 'unlabelled'
    profile=labels.get('com.zoeskoul.runner.profile')
    if profile not in ('build-preview-install-v1','build-production-v1'):profile='other' if profile else None
    out={'id':ident,'image_id':row['Image'],'state':state['Status'],'running':state['Running'],'paused':state['Paused'],'restarting':state['Restarting'],'oom_killed':state['OOMKilled'],'created':row['Created'],'started_at':state['StartedAt'],'finished_at':state['FinishedAt'],'restart_count':row['RestartCount'],'runner_managed_label':labels.get('com.zoeskoul.runner')=='true','purpose':purpose,'profile':profile}
    # Only opaque validated correlation identifiers, never owner/session labels,
    # env, commands, workspace paths, mount paths or application output.
    for k in ('tanstack-run','operation-correlation','preview-correlation'):
        value=labels.get('com.zoeskoul.runner.'+k)
        if isinstance(value,str) and re.fullmatch(r'(?:[a-f0-9]{16,64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})',value):out[k]=value
    return out

def main(rid,tool):
    need(os.geteuid()==0 and re.fullmatch('[a-f0-9]{64}',rid) and re.fullmatch('[a-f0-9]{64}',tool),'EXECUTOR_STATUS_SCOPE')
    base=pathlib.Path('/var/lib/zoebuild-deploy');d=base/'runs'/rid;code=d/('routine-code-'+tool)
    for p in (base,base/'runs',d,code):safe(p,True)
    verify_bound_package(code,tool,'EXECUTOR_STATUS')
    sys.path.insert(0,str(code))
    import application_update_activation as act,application_update as app,deploy as engine,activation as a,checks as c,runner_admission as admission
    directory,m,cfg,pins,role,scope,doc=act.routine_context()
    need(directory==d and role=='infra' and scope['run_id']==rid,'EXECUTOR_STATUS_BOUND_ROLE')
    fd=engine.lock(base/'deployment.lock')
    try:
        c.configure(m);row=c.inspect(c.D,'container',admission.NAME);svc=doc['services'][0]
        need(row['Id']==svc['old_container_id'] and row['Image']==svc['old_image_id'],'EXECUTOR_STATUS_BASELINE_DRIFT')
        path=admission.old_path(row);need(path==admission.HOST and admission.old_marker(path) is not None,'EXECUTOR_STATUS_ADMISSION_NOT_OPEN')
        admission.old_snapshot(c,row,True)
        user,executor=a.rootless(c,'zoebuild-exec');app.verify_executor_socket(user)
        need(user.pw_uid==doc['evidence']['rootless_uid'],'EXECUTOR_STATUS_UID')
        before=c.snapshot(executor)
        raw=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',admission.DRAIN_PROBE],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=15)
        counters=json.loads(raw);idle=admission.idle_snapshot(counters,True)
        rows=[executor_row(c.inspect(executor,'container',ident)) for ident in sorted(before)]
        need({r['id'] for r in rows}==set(before) and all((r['image_id'],r['started_at'],r['running'],r['restart_count'])==before[r['id']] for r in rows),'EXECUTOR_STATUS_INVENTORY_CHANGED')
        after=c.inspect(c.D,'container',admission.NAME)
        need(c.snapshot(executor)==before and after['Id']==row['Id'] and after['Image']==row['Image'] and after['State']['StartedAt']==row['State']['StartedAt'] and admission.old_marker(path) is not None,'EXECUTOR_STATUS_SAMPLE_CHANGED')
        print('RUNNER_COUNTERS='+json.dumps(counters,sort_keys=True),flush=True)
        print('ROOTLESS_EXECUTOR_INVENTORY='+json.dumps(rows,sort_keys=True),flush=True)
        print('EXECUTOR_STATUS_SUMMARY='+json.dumps({'runner_counters_idle':idle,'executor_container_count':len(rows),'idle_sample':idle and not rows,'activation_authorized':False},sort_keys=True),flush=True)
        print('UPDATE_EXECUTOR_STATUS=PASS',flush=True)
    finally:os.close(fd)

if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,subprocess.CalledProcessError) as e:
        print('EXECUTOR_STATUS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
"""

def executor_status_local(m,cfg,pins,tool):
    import application_update_activation as act
    scope=act.routine_scope(m,cfg,pins,tool)
    print('ROUTINE_ID='+scope['run_id'],flush=True)
    ssh(m,'infra','sudo /usr/bin/python3 -I -B -c '+shlex.quote(EXECUTOR_STATUS_SOURCE)+' '+shlex.quote(scope['run_id'])+' '+shlex.quote(tool))
    print('ACTIVATION_AUTHORIZED=NO',flush=True)

def bound_diagnostic_package_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace
    import application_update as app
    sources=(EXECUTOR_STATUS_SOURCE,GENERATION_STATUS_SOURCE,RUNTIME_RECOVERY_SOURCE,PUBLICATION_BROWSER_STATUS_SOURCE)
    original_lstat=P.lstat
    def fixture_lstat(path):
        st=original_lstat(path)
        return SimpleNamespace(st_uid=0,st_mode=st.st_mode)
    def reject(verify,code,digest,expected):
        try:verify(code,digest,'FIXTURE')
        except RuntimeError as e:require(str(e)==expected,'DIAGNOSTIC_WRONG_REJECTION:'+str(e))
        else:raise RuntimeError('DIAGNOSTIC_INVALID_PACKAGE_ACCEPTED')
    def fixture(code,names):
        code.mkdir(mode=0o700)
        with zipfile.ZipFile(code/'package.zip','w',zipfile.ZIP_DEFLATED) as z:
            for n in names:
                data=('fixture:'+n).encode();z.writestr(n,data)
                (code/n).write_bytes(data);(code/n).chmod(0o600)
        (code/'package.zip').chmod(0o600)
        return sha((code/'package.zip').read_bytes())
    for i,source in enumerate(sources):
        env={'__name__':'fixture'};exec(compile(source,'bound-diagnostic-package','exec'),env)
        verify=env['verify_bound_package'];base=tuple(app.PREPARE_MODULES)
        with tempfile.TemporaryDirectory() as tmp:
            root=P(tmp)
            with patch.object(P,'lstat',fixture_lstat):
                for j,extras in enumerate(((),('hosting.tar.gz',),('hosting.tar.gz','renewal-compose.yml'),('hosting.tar.gz','renewal-compose.yml','redirect-hosting.tar.gz','hosted-stage-binding.json'),('hosting.tar.gz','renewal-compose.yml','v154-hosting.tar.gz','hosted-stage-binding.json'))):
                    code=root/('valid-'+str(j));digest=fixture(code,base+extras);verify(code,digest,'FIXTURE')
                historical=root/'historical';old_digest=fixture(historical,tuple(n for n in base if n not in ('hosting_static_rollout.py','release_retained_policy.py'))+('hosting.tar.gz','renewal-compose.yml'));verify(historical,old_digest,'FIXTURE')
                target=code/'hosting_static_rollout.py';original=target.read_bytes();target.write_bytes(b'tampered')
                reject(verify,code,digest,'FIXTURE_PACKAGE_MODULE');target.write_bytes(original)
                reject(verify,code,'0'*64,'FIXTURE_PACKAGE_DIGEST')
                extra=code/'extra.py';extra.write_text('unreviewed');extra.chmod(0o600)
                reject(verify,code,digest,'FIXTURE_PACKAGE_INVENTORY');extra.unlink()
                target=code/'hosting.tar.gz';original=target.read_bytes();target.write_bytes(b'tampered')
                reject(verify,code,digest,'FIXTURE_PACKAGE_MODULE');target.write_bytes(original)
                target.chmod(0o644);reject(verify,code,digest,'EXECUTOR_STATUS_UNSAFE_PATH');target.chmod(0o600)
                target.unlink();target.symlink_to(code/'renewal-compose.yml')
                reject(verify,code,digest,'EXECUTOR_STATUS_UNSAFE_PATH');target.unlink();target.write_bytes(original);target.chmod(0o600)
                code=root/'unexpected';digest=fixture(code,base+('extra.py',));reject(verify,code,digest,'FIXTURE_PACKAGE_INVENTORY')
                code=root/'missing';digest=fixture(code,tuple(n for n in base if n!='renewal_gateway_transition.py'));reject(verify,code,digest,'FIXTURE_PACKAGE_INVENTORY')
                code=root/'invalid-renewal';digest=fixture(code,base+('renewal-compose.yml',));reject(verify,code,digest,'FIXTURE_PACKAGE_INVENTORY')
                code=root/'duplicate';digest=fixture(code,base)
                import warnings
                with warnings.catch_warnings():
                    warnings.simplefilter('ignore',UserWarning)
                    with zipfile.ZipFile(code/'package.zip','a') as z:z.writestr(base[0],b'duplicate')
                reject(verify,code,sha((code/'package.zip').read_bytes()),'FIXTURE_PACKAGE_INVENTORY')
    print('BOUND_DIAGNOSTIC_PACKAGE_SELF_TEST=PASS (4 consumers; exact modules and renewal attachments; digest, tamper, extra, missing, duplicate, symlink and permission rejection; no host access)')

def executor_status_selftest():
    from unittest.mock import patch
    env={'__name__':'fixture'};exec(compile(EXECUTOR_STATUS_SOURCE,'executor-status','exec'),env)
    row={'Id':'a'*64,'Image':'sha256:'+'b'*64,'Created':'created','RestartCount':0,'Config':{'Env':['SECRET=private'],'Labels':{'com.zoeskoul.runner':'true','com.zoeskoul.runner.purpose':'tanstack-start-preview','com.zoeskoul.runner.owner':'private','com.zoeskoul.runner.preview-correlation':'c'*16}},'State':{'Status':'running','Running':True,'Paused':False,'Restarting':False,'OOMKilled':False,'StartedAt':'start','FinishedAt':'finish'}}
    out=env['executor_row'](row);require(out['purpose']=='tanstack-start-preview' and out['preview-correlation']=='c'*16 and 'private' not in json.dumps(out),'EXECUTOR_STATUS_REDACTION')
    row['Config']['Labels']['com.zoeskoul.runner.purpose']='private';row['Config']['Labels']['com.zoeskoul.runner.preview-correlation']='private'
    out=env['executor_row'](row);require(out['purpose']=='other' and 'private' not in json.dumps(out),'EXECUTOR_STATUS_UNRECOGNIZED_LABEL')
    row['Id']='bad'
    try:env['executor_row'](row)
    except RuntimeError:pass
    else:raise RuntimeError('EXECUTOR_STATUS_BAD_ID_ACCEPTED')
    m=manifest(HERE/'release-v1.json');import application_update as app
    cfg=app.stage_arguments('a'*40,None,'ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64)
    with patch(__name__+'.ssh') as remote:
        executor_status_local(m,cfg,{'web':'c'*64,'infra':'d'*64},'e'*64)
        args=remote.call_args.args;require(args[1]=='infra' and args[2].startswith('sudo /usr/bin/python3 -I -B -c ') and args[2].endswith('e'*64),'EXECUTOR_STATUS_DISPATCH')
    print('UPDATE_EXECUTOR_STATUS_SELF_TEST=PASS (scope, read-only dispatch, metadata redaction, invalid identity; no host access)')

# Local-only foreground observer. Uses the already bound package's existing
# transaction-status endpoint and authenticated peer proof. Never submits work.
ROUTINE_WATCH_SOURCE = r"""
import json, os, pathlib, re, subprocess, sys, time

def need(ok,msg):
    if not ok:raise RuntimeError(msg)

def report(message,color=None):
    print(message if not color else '\033['+color+'m'+message+'\033[0m',flush=True)

def monitor(sample,peer,scope,timeout,expected=None,colored=False,clock=time.monotonic,sleep=time.sleep):
    deadline=clock()+timeout;seen=[];prior=None;last=None;start=clock();heartbeat=-15;tick=0;loading=False
    def clear():
        nonlocal loading
        if loading:print('\r\033[2K',end='',flush=True);loading=False
    def finish(message,code):
        clear();report(message,('32' if code==0 else '31' if code==20 else '33') if colored else None);return code
    while True:
        v=sample();need(isinstance(v,dict) and v.get('schema')==1 and v.get('role')=='web' and v.get('scope')==scope and type(v.get('systemd_active')) is bool,'WATCH_SCOPE')
        status=v.get('status');active=v['systemd_active'];phase=v.get('phase');events=v.get('events')
        need(status in ('new','submitted','running','passed','rolled-back','blocked','aborted-before-maintenance','interrupted-or-inactive') and isinstance(events,list),'WATCH_JOURNAL_STATE')
        if expected and phase!=expected:
            return finish('DEPLOYMENT_MONITOR_UNKNOWN: expected job phase not observed; use update-status',21)
        if prior is not None:need(phase==prior,'WATCH_PHASE_CHANGED')
        prior=phase
        need(len(events)>=len(seen) and events[:len(seen)]==seen,'WATCH_JOURNAL_CHANGED')
        for e in events[len(seen):]:
            name=e.get('event');need(isinstance(name,str) and re.fullmatch('[a-z0-9-]{1,80}',name),'WATCH_EVENT')
            details=e.get('details',{});need(isinstance(details,dict),'WATCH_EVENT_DETAILS')
            label=details.get('service',details.get('name',details.get('phase','')))
            if not isinstance(label,str) or not re.fullmatch('[a-z0-9-]{1,100}',label):label=''
            clear();report('  '+name+(' | '+label if label else ''))
        seen=events
        elapsed=int(clock()-start);summary=status+' | '+str(elapsed)+'s | '+('job active' if active else 'job inactive')
        if active and colored:
            print('\r\033[2K'+'|/-\\'[tick%4]+' '+summary,end='',flush=True);loading=True;tick+=1
        elif status!=last or elapsed-heartbeat>=15:
            clear();report('  '+summary);heartbeat=elapsed
        last=status
        if not active:
            if status in ('passed','rolled-back'):
                event='technical-health-passed' if status=='passed' else 'rollback-health-passed'
                need(any(e['event']==event for e in events),'WATCH_TERMINAL_PROOF_MISSING')
                r=peer();need(r.get('scope')==scope and type(r.get('active')) is bool,'WATCH_PEER_SCOPE')
                allowed=('opened',) if status=='passed' else ('rolled-back','new','drain-aborted')
                need(r.get('status') in allowed and not r['active'],'WATCH_PEER_TERMINAL_UNVERIFIED')
                if status=='passed':
                    code=finish('DEPLOYMENT SUCCESSFUL | web=passed infra=opened',0);print('ROUTINE_MONITOR_OUTCOME=deployed',flush=True);return code
                code=finish('ROLLBACK SUCCESSFUL | web=rolled-back infra='+r['status'],0);print('ROUTINE_MONITOR_OUTCOME=rolled-back',flush=True);return code
            if status in ('blocked','aborted-before-maintenance'):
                error=v.get('error','UNSPECIFIED');error=error if isinstance(error,str) and re.fullmatch('[A-Za-z0-9_:.-]{1,160}',error) else 'UNSPECIFIED'
                return finish('DEPLOYMENT FAILED | '+status+' | '+error+' | inspect update-status; no automatic retry or rollback',20)
            if status in ('new','interrupted-or-inactive'):
                return finish('DEPLOYMENT_MONITOR_UNKNOWN | '+status+' | inspect update-status; do not resubmit blindly',21)
        if clock()>=deadline:return finish('DEPLOYMENT_MONITOR_TIMEOUT | job outcome unverified; reattach with update-wait',21)
        sleep(min(3,max(0,deadline-clock())))

def main(scope_raw,tool,timeout_raw,expected,color):
    scope=json.loads(scope_raw);rid=scope['run_id'];timeout=int(timeout_raw)
    need(os.geteuid()==0 and set(scope)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and scope['schema']==1 and all(isinstance(scope[k],str) and re.fullmatch('[a-f0-9]{64}',scope[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan')) and re.fullmatch('[a-f0-9]{64}',tool) and 1<=timeout<=7200 and expected in ('auto','deploy','database-resume','rollback') and color in ('0','1'),'WATCH_ARGUMENTS')
    code=pathlib.Path('/var/lib/zoebuild-deploy')/'runs'/rid/('routine-code-'+tool);entry=code/'application_update_activation.py'
    def sample():
        # Reuse the installed package's own root/path/hash/receipt checks and
        # journal + systemd status logic on each read. No mutation endpoint.
        result=subprocess.run(['/usr/bin/python3','-I','-B',str(entry),'transaction-status'],capture_output=True,text=True,timeout=30,check=True)
        need(len(result.stdout)<=4194304,'WATCH_STATUS_SIZE');return json.loads(result.stdout)
    def peer():
        # Called only after a validated, inactive Web terminal journal. The
        # existing peer operation authenticates the live infra final proof.
        sys.path.insert(0,str(code));import application_update_activation as act
        d,m,cfg,pins,role,s,doc=act.routine_context();need(role=='web' and s==scope,'WATCH_PEER_SCOPE')
        return act.routine_rpc(d,m,s)
    return monitor(sample,peer,scope,timeout,None if expected=='auto' else expected,color=='1')

if __name__=='__main__':
    try:sys.exit(main(*sys.argv[1:]))
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,AttributeError,IndexError,subprocess.SubprocessError) as e:
        error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_]+',str(e)) else type(e).__name__
        print('',flush=True);report('DEPLOYMENT_MONITOR_UNKNOWN | '+error+' | reattach or inspect update-status','33' if sys.argv[-1]=='1' else None);sys.exit(21)
"""

def routine_wait_local(m,cfg,pins,tool,timeout=3900,expected='auto'):
    import application_update_activation as act
    scope=act.routine_scope(m,cfg,pins,tool)
    color='1' if sys.stdout.isatty() and 'NO_COLOR' not in os.environ and os.environ.get('TERM')!='dumb' else '0'
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(ROUTINE_WATCH_SOURCE)+' '+ ' '.join(shlex.quote(x) for x in (json.dumps(scope,sort_keys=True),tool,str(timeout),expected,color))
    print('Monitoring durable deployment '+scope['run_id']+' (Ctrl-C detaches the monitor only)',flush=True)
    try:
        markers=ssh(m,'web',cmd,timeout=timeout+120)
        outcome=markers.get('ROUTINE_MONITOR_OUTCOME') if isinstance(markers,dict) else None
        require(outcome in ('deployed','rolled-back') and (expected=='auto' or outcome==('rolled-back' if expected=='rollback' else 'deployed')),'WATCH_TERMINAL_OUTCOME_UNVERIFIED')
        return outcome
    except KeyboardInterrupt:
        print('MONITOR_DETACHED: deployment job may still be running; use update-wait',file=sys.stderr,flush=True);raise SystemExit(130) from None
    except subprocess.CalledProcessError as e:
        if e.returncode==20:raise SystemExit(1) from None
        print('MONITOR_NOT_CONFIRMED: deployment outcome unknown; use update-wait or update-status',file=sys.stderr,flush=True);raise SystemExit(2) from None


def routine_wait_selftest():
    from unittest.mock import patch
    env={'__name__':'fixture'};exec(compile(ROUTINE_WATCH_SOURCE,'routine-watch','exec'),env)
    monitor=env['monitor'];scope={'run_id':'a'*64};event={'event':'technical-health-passed','details':{}};rbe={'event':'rollback-health-passed','details':{}}
    def row(status,active,events=None,phase='deploy',**kw):return dict(schema=1,role='web',scope=scope,status=status,systemd_active=active,events=events or [],phase=phase,**kw)
    def run(rows,peer_status='opened',expected=None,timeout=9):
        t=[0];calls=[];it=iter(rows);last=[None]
        def sample():last[0]=next(it,last[0]);return last[0]
        def peer():calls.append('peer');return dict(scope=scope,status=peer_status,active=False)
        with contextlib.redirect_stdout(io.StringIO()) as out:
            result=monitor(sample,peer,scope,timeout,expected,False,lambda:t[0],lambda n:t.__setitem__(0,t[0]+n))
        return result,calls,out.getvalue()
    code,calls,out=run([row('running',True),row('passed',True,[event]),row('passed',False,[event])]);require(code==0 and calls==['peer'] and out.count('technical-health-passed')==1 and 'DEPLOYMENT SUCCESSFUL' in out,'WATCH_SUCCESS')
    code,calls,out=run([row('blocked',False,error='ROUTINE_TEST')]);require(code==20 and not calls and 'ROUTINE_TEST' in out,'WATCH_FAILURE')
    for rows in ([row('running',True)],[row('interrupted-or-inactive',False)],[row('new',False)]):require(run(rows)[0]==21,'WATCH_UNKNOWN')
    require(run([row('rolled-back',False,[rbe],phase='rollback')],'drain-aborted','rollback')[0]==0,'WATCH_ROLLBACK')
    require(run([row('passed',False,[event])],expected='rollback')[0]==21,'WATCH_PHASE_SCOPE')
    require(run([row('passed',False,[event],phase='database-resume')],expected='database-resume')[0]==0,'WATCH_DATABASE_RESUME')
    for rows,p in (([row('passed',False)],'opened'),([row('passed',False,[event])],'ready'),([row('running',True,[event]),row('running',True)],'opened'),([dict(row('passed',False,[event]),scope={})],'opened')):
        try:run(rows,p)
        except RuntimeError:pass
        else:raise RuntimeError('WATCH_UNSAFE_SUCCESS')
    m=manifest(HERE/'release-v1.json');import application_update as app
    cfg=app.stage_arguments('a'*40,None,'ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64)
    with patch(__name__+'.ssh',return_value={'ROUTINE_MONITOR_OUTCOME':'deployed'}) as remote:
        routine_wait_local(m,cfg,{'web':'c'*64,'infra':'d'*64},'e'*64,42,'auto');args=remote.call_args.args
        require(args[1]=='web' and args[2].startswith('sudo /usr/bin/python3 -I -B -c ') and '42 auto' in args[2],'WATCH_DISPATCH')
        for rc,want in ((20,1),(21,2),(255,2)):
            remote.side_effect=subprocess.CalledProcessError(rc,['ssh'])
            try:routine_wait_local(m,cfg,{'web':'c'*64,'infra':'d'*64},'e'*64)
            except SystemExit as e:require(e.code==want,'WATCH_EXIT_CODE')
            else:raise RuntimeError('WATCH_EXIT_REQUIRED')
    import application_update_activation as act
    common=dict(release_sha=cfg['release'],runner_image=cfg['runner'],web_prepare_sha='c'*64,infra_prepare_sha='d'*64,coordinator_sha='e'*64)
    with patch.object(act,'routine_peer_local') as mutate,patch(__name__+'.routine_wait_local',return_value='deployed') as observe,patch(__name__+'.retention_local') as retention:
        local('update-wait',HERE/'release-v1.json',**common);require(not mutate.called and observe.called and retention.call_count==1,'WATCH_ATTACH_NO_SUBMIT')
        observe.reset_mock();local('update-activate',HERE/'release-v1.json',confirm_maintenance=True,accept_no_auto_rollback=True,**common);require(mutate.call_count==1 and observe.call_args.args[-1]=='deploy' and retention.call_count==2,'WATCH_DEFAULT_ACTIVATE')
        observe.reset_mock();local('update-activate',HERE/'release-v1.json',confirm_maintenance=True,accept_no_auto_rollback=True,detach=True,**common);require(mutate.call_count==2 and not observe.called and retention.call_count==2,'WATCH_DETACH')
        local('update-rollback',HERE/'release-v1.json',confirm_maintenance=True,accept_no_auto_rollback=True,**common);require(mutate.call_count==3 and observe.call_args.args[-1]=='rollback' and retention.call_count==2,'WATCH_DEFAULT_ROLLBACK')
        observe.return_value='rolled-back'
        local('update-wait',HERE/'release-v1.json',**common);require(retention.call_count==2,'WATCH_RESTORED_NO_RETENTION')
        observe.side_effect=SystemExit(1)
        try:local('update-activate',HERE/'release-v1.json',confirm_maintenance=True,accept_no_auto_rollback=True,**common)
        except SystemExit:pass
        else:raise RuntimeError('WATCH_FAILURE_EXPECTED')
        require(retention.call_count==2,'WATCH_FAILED_NO_RETENTION')
    print('ROUTINE_FOREGROUND_WATCH_SELF_TEST=PASS (terminal proof, progress, rollback, failure/unknown, journal drift, timeout, attach/default/detach and read-only dispatch; no host access)')


# Read-only post-activation service dependency check. Never prints secret values.
MEDIA_STATUS_SOURCE = 'NODE_PROBE="const fs=require(\'node:fs\'),os=require(\'node:os\'),path=require(\'node:path\');\\nfunction check(name,gemini=false){\\n const p=path.join(os.homedir(),\'.zoeskoul\',\'secrets\',name);let fd;\\n try{\\n  fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);\\n  const st=fs.fstatSync(fd);\\n  if(!st.isFile()||(st.mode&0o777)!==0o600||st.uid!==process.getuid()||st.size>4096)return {path:p,status:\'unsafe\'};\\n  const bytes=fs.readFileSync(fd);if(bytes.length>4096)return {path:p,status:\'unsafe\'};\\n  let v;try{v=JSON.parse(bytes.toString(\'utf8\'));}catch{return {path:p,status:\'invalid\'};}\\n  if(gemini){const key=v?.apiKey;if(!v||Object.keys(v).join(\',\')!==\'apiKey\'||typeof key!==\'string\'||!/^[A-Za-z0-9_.-]{20,512}$/.test(key)||st.nlink!==1||(process.env.GEMINI_API_KEY?.trim()&&process.env.GEMINI_API_KEY.trim()!==key))return {path:p,status:\'invalid\'};return {path:p,status:\'ready\'};}\\n  const patterns={accountId:/^[0-9a-f]{32}$/,bucket:/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/,accessKeyId:/^[A-Za-z0-9]{16,128}$/,secretAccessKey:/^[A-Za-z0-9+\\\\/=_-]{16,256}$/};\\n  if(!v||typeof v!==\'object\'||Array.isArray(v)||Object.keys(v).length!==4||!Object.entries(patterns).every(([k,r])=>typeof v[k]===\'string\'&&r.test(v[k])))return {path:p,status:\'invalid\'};\\n  return {path:p,status:\'ready\'};\\n }catch(e){return {path:p,status:e.code===\'ENOENT\'?\'missing\':e.code===\'EACCES\'?\'unreadable\':e.code===\'ELOOP\'?\'unsafe\':\'unavailable\'};}\\n finally{if(fd!==undefined)fs.closeSync(fd);}\\n}\\nconst e=process.env;\\nconsole.log(JSON.stringify({uid:process.getuid(),gemini_key_configured:Boolean(e.GEMINI_API_KEY?.trim()),gemini:check(\'zoebuild-video-gemini.json\',true),openai_key_configured:Boolean(e.OPENAI_API_KEY?.trim()),media:check(\'zoebuild-media-r2.json\'),publish:check(\'zoebuild-publish-r2.json\'),app_origin_matches_editor:!!e.APP_ORIGIN&&e.APP_ORIGIN===e.ZOEBUILD_EDITOR_ORIGIN,hosted_control_matches_editor:!!e.ZOEBUILD_EDITOR_ORIGIN&&e.ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN===e.ZOEBUILD_EDITOR_ORIGIN,publish_enabled:e.ZOEBUILD_PUBLISH_ENABLED===\'true\',hosted_ready:e.ZOEBUILD_HOSTED_FENCED_PRODUCTION===\'1\'&&e.ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY===\'1\'}));\\n"\nimport json,os,subprocess,socket,sys,re,pathlib\nD=[\'/usr/bin/docker\',\'--host\',\'unix:///var/run/docker.sock\']\n\ndef need(ok,code):\n    if not ok:raise RuntimeError(code)\n\ndef output(args):return subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30)\ndef inspect(kind,ref):return json.loads(output(D+[kind,\'inspect\',ref]))[0]\n\ndef summarize(row,result):\n    need(set(result)=={\'uid\',\'gemini_key_configured\',\'openai_key_configured\',\'media\',\'publish\',\'gemini\',\'app_origin_matches_editor\',\'hosted_control_matches_editor\',\'publish_enabled\',\'hosted_ready\'} and type(result[\'uid\']) is int and result[\'uid\']>=0,\'MEDIA_STATUS_PROBE_SCHEMA\')\n    for key in (\'gemini_key_configured\',\'openai_key_configured\',\'app_origin_matches_editor\',\'hosted_control_matches_editor\',\'publish_enabled\',\'hosted_ready\'):need(type(result[key]) is bool,\'MEDIA_STATUS_PROBE_SCHEMA\')\n    for key,filename in [(\'media\',\'zoebuild-media-r2.json\'),(\'publish\',\'zoebuild-publish-r2.json\'),(\'gemini\',\'zoebuild-video-gemini.json\')]:\n        v=result[key];need(set(v)=={\'path\',\'status\'} and v[\'status\'] in (\'missing\',\'unreadable\',\'unsafe\',\'invalid\',\'ready\',\'unavailable\'),\'MEDIA_STATUS_FILE_RESULT\')\n        p=pathlib.PurePosixPath(v[\'path\']);need(p.is_absolute() and \'..\' not in p.parts and p.parts[-3:]==(\'.zoeskoul\',\'secrets\',filename),\'MEDIA_STATUS_PATH\')\n        mounts=[m for m in row.get(\'Mounts\',[]) if pathlib.PurePosixPath(m[\'Destination\'])==p or pathlib.PurePosixPath(m[\'Destination\']) in p.parents]\n        mounts.sort(key=lambda m:len(pathlib.PurePosixPath(m[\'Destination\']).parts),reverse=True)\n        mount=mounts[0] if mounts else None\n        if key==\'gemini\' and mount and (mount.get(\'Destination\')!=str(p) or mount.get(\'Source\')!=\'/var/lib/zoebuild-deploy/media-secrets/zoebuild-video-gemini.json\'):mount=None\n        result[key]={\'status\':v[\'status\'],\'mounted\':mount is not None,\'read_only_mount\':bool(mount and mount.get(\'RW\') is False),\'mount_type\':mount[\'Type\'] if mount and mount[\'Type\'] in (\'bind\',\'volume\',\'tmpfs\') else None}\n    g=result[\'gemini\'];result[\'gemini_key_configured\']=(g[\'status\']==\'ready\' and g[\'read_only_mount\'] and g[\'mount_type\']==\'bind\') if g[\'status\']!=\'missing\' else result[\'gemini_key_configured\']\n    return result\n\ndef main(host,revision,ref,services_json):\n    need(os.geteuid()==0 and socket.gethostname()==host,\'MEDIA_STATUS_HOST_IDENTITY\')\n    need(re.fullmatch(\'[a-f0-9]{40}\',revision) and re.fullmatch(r\'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}\',ref),\'MEDIA_STATUS_IMAGE_IDENTITY\')\n    services=json.loads(services_json);need(len(services)==3,\'MEDIA_STATUS_SERVICE_INVENTORY\')\n    image=inspect(\'image\',ref);need(ref in image.get(\'RepoDigests\',[]) and image[\'Config\'][\'Labels\'][\'org.opencontainers.image.revision\']==revision,\'MEDIA_STATUS_IMAGE_IDENTITY\')\n    results=[]\n    for name,project,service in services:\n        row=inspect(\'container\',name);labels=row[\'Config\'][\'Labels\'];need(row[\'Image\']==image[\'Id\'] and row[\'State\'][\'Running\'] and labels[\'com.docker.compose.project\']==project and labels[\'com.docker.compose.service\']==service,\'MEDIA_STATUS_SERVICE_IDENTITY\')\n        v=json.loads(output(D+[\'exec\',row[\'Id\'],\'node\',\'-e\',NODE_PROBE]));result=summarize(row,v)\n        after=inspect(\'container\',name);need(after[\'Id\']==row[\'Id\'] and after[\'State\'][\'StartedAt\']==row[\'State\'][\'StartedAt\'] and after[\'State\'][\'Running\'],\'MEDIA_STATUS_SERVICE_CHANGED\')\n        result[\'service\']=service;results.append(result);print(\'MEDIA_SERVICE_STATUS=\'+json.dumps(result,sort_keys=True),flush=True)\n    for root in (\'/home/deploy/.zoeskoul/secrets\',\'/opt/zoeskoul/secrets\',\'/opt/zoeskoul/secrets/zoebuild-media\',\'/var/lib/zoebuild-deploy/media-secrets\'):\n        print(\'MEDIA_HOST_FILE_STATUS=\'+json.dumps({\'directory\':root,\'media_file_present\':os.path.lexists(root+\'/zoebuild-media-r2.json\'),\'publish_file_present\':os.path.lexists(root+\'/zoebuild-publish-r2.json\'),\'gemini_file_present\':os.path.lexists(root+\'/zoebuild-video-gemini.json\')},sort_keys=True),flush=True)\n    configured=all(r[\'media\'][\'status\']==\'ready\' and r[\'media\'][\'read_only_mount\'] for r in results)\n    print(\'MEDIA_CONFIGURATION_READY=\'+(\'YES\' if configured else \'NO\'),flush=True)\n    execution=[r for r in results if r[\'service\'] in (\'zoebuild\',\'zoebuild-generation-worker\')]\n    need(len(execution)==2,\'MEDIA_VIDEO_EXECUTION_SERVICE_INVENTORY\')\n    print(\'VIDEO_PROVIDER_KEY_CONFIGURED=\'+(\'YES\' if all(r[\'gemini_key_configured\'] for r in execution) else \'NO\'),flush=True)\n    # Read only the active, immutable policy revision, no account or balance data.\n    sql="""BEGIN READ ONLY; SET LOCAL statement_timeout=\'8s\'; SELECT json_build_object(\'revision_id\',r.id,\'global\',r.configuration#>\'{global,video}\',\'free\',r.configuration#>\'{plans,free,video}\',\'basic\',r.configuration#>\'{plans,basic,video}\',\'intermediate\',r.configuration#>\'{plans,intermediate,video}\',\'advanced\',r.configuration#>\'{plans,advanced,video}\') FROM public."PlatformCapabilityPolicyHead" h JOIN public."PlatformCapabilityPolicyRevision" r ON r.product=h.product AND r.id=h."revisionId" WHERE h.product=\'builder_ai\'; COMMIT;"""\n    try:\n        policy=json.loads(output(D+[\'exec\',\'-u\',\'postgres\',\'zoeskoul-postgres17\',\'psql\',\'-X\',\'-w\',\'-Atq\',\'-v\',\'ON_ERROR_STOP=1\',\'-d\',\'zoeskoul\',\'-c\',sql]))\n        need(set(policy)=={\'revision_id\',\'global\',\'free\',\'basic\',\'intermediate\',\'advanced\'} and isinstance(policy[\'revision_id\'],str) and re.fullmatch(r\'[A-Za-z0-9_-]{1,64}\',policy[\'revision_id\']) and all(type(policy[k]) is bool for k in (\'global\',\'free\',\'basic\',\'intermediate\',\'advanced\')),\'VIDEO_POLICY_INVALID\')\n        print(\'VIDEO_CAPABILITY_POLICY=\'+json.dumps(policy,sort_keys=True),flush=True)\n    except (RuntimeError,ValueError,TypeError,KeyError,subprocess.SubprocessError):\n        print(\'VIDEO_CAPABILITY_POLICY=UNAVAILABLE\',flush=True)\n    print(\'VIDEO_LIVE_PROVIDER_ACCESS_VERIFIED=NO\',flush=True)\n    print(\'MEDIA_STATUS_COMPLETE=PASS NO_STORAGE_WRITES=YES PROVIDER_PERMISSIONS_VERIFIED=NO\',flush=True)\n\nif __name__==\'__main__\':\n    try:main(*sys.argv[1:])\n    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:\n        print(\'MEDIA_STATUS_BLOCKED=\'+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)\n'

def media_status_local(m,cfg):
    require(cfg['app'] is not None,'MEDIA_STATUS_APP_IMAGE_REQUIRED')
    names=('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1','zoebuild-web-zoebuild-private-authority-1')
    rows=[(name,m['SERVICES'][name]['compose_project'],m['SERVICES'][name]['compose_service']) for name in names]
    args=[m['HOSTS']['web'][1],cfg['release'],cfg['app'],json.dumps(rows)]
    ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote(MEDIA_STATUS_SOURCE)+' '+' '.join(shlex.quote(v) for v in args))

def media_status_selftest():
    from unittest.mock import patch
    env={'__name__':'fixture'};exec(compile(MEDIA_STATUS_SOURCE,'media-status','exec'),env)
    raw={'uid':1000,'gemini_key_configured':True,'openai_key_configured':False,'gemini':{'path':'/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json','status':'missing'},'media':{'path':'/home/node/.zoeskoul/secrets/zoebuild-media-r2.json','status':'ready'},'publish':{'path':'/home/node/.zoeskoul/secrets/zoebuild-publish-r2.json','status':'missing'},'app_origin_matches_editor':True,'hosted_control_matches_editor':False,'publish_enabled':False,'hosted_ready':True}
    row={'Mounts':[{'Destination':'/home/node/.zoeskoul/secrets','Type':'bind','RW':False,'Source':'private-source'}]}
    v=env['summarize'](row,raw);require(v['media']=={'status':'ready','mounted':True,'read_only_mount':True,'mount_type':'bind'} and 'private-source' not in json.dumps(v) and '/home/node' not in json.dumps(v),'MEDIA_STATUS_REDACTION')
    require(v['gemini_key_configured'] is True and v['openai_key_configured'] is False,'MEDIA_PROVIDER_STATUS_BOOLEAN')
    import copy
    for source,rw,wanted in (('/var/lib/zoebuild-deploy/media-secrets/zoebuild-video-gemini.json',False,True),('/wrong',False,False),('/var/lib/zoebuild-deploy/media-secrets/zoebuild-video-gemini.json',True,False)):
        sample=copy.deepcopy(raw);sample['gemini_key_configured']=False
        for key,filename,status in (('media','zoebuild-media-r2.json','ready'),('publish','zoebuild-publish-r2.json','missing'),('gemini','zoebuild-video-gemini.json','ready')):sample[key]={'path':'/home/node/.zoeskoul/secrets/'+filename,'status':status}
        candidate={'Mounts':[{'Destination':'/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json','Source':source,'Type':'bind','RW':rw}]}
        require(env['summarize'](candidate,sample)['gemini_key_configured'] is wanted,'MEDIA_VIDEO_EXACT_MOUNT_STATUS')
    require('BEGIN READ ONLY;' in MEDIA_STATUS_SOURCE and 'VIDEO_CAPABILITY_POLICY=' in MEDIA_STATUS_SOURCE,'MEDIA_VIDEO_POLICY_READ_ONLY')
    m=manifest(HERE/'release-v1.json');import application_update as app
    cfg=app.stage_arguments('a'*40,'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64,None)
    with patch(__name__+'.ssh') as remote:
        media_status_local(m,cfg);args=remote.call_args.args;require(args[1]=='web' and args[2].startswith('sudo /usr/bin/python3 -I -B -c '),'MEDIA_STATUS_DISPATCH')
    print('MEDIA_STATUS_SELF_TEST=PASS (read-only dispatch and mount metadata redaction; no host access)')

def review_custom_domain_secret(raw,request=None):
    # Reuse the existing canonical Cloudflare SaaS canary's fixed zone,
    # bounded HTTP adapter and fallback-origin parser. No provider writes.
    import activation as a
    edge=HERE.parents[1]/'cloudflare-edge'
    sys.path.insert(0,str(edge))
    try:import publication_canary as canary
    finally:sys.path.remove(str(edge))
    config=a.media_config(raw,'custom-domain')
    require(config['zoneId']==canary.ZONE,'CUSTOM_DOMAIN_WRONG_ZONE')
    call=request or canary.api
    result=call(canary.SAAS_INVENTORY,config['apiToken'])
    require(isinstance(result,dict) and result.get('success') is True and isinstance(result.get('result'),list),'CUSTOM_DOMAIN_INVENTORY_UNAVAILABLE')
    fallback=canary.saas_fallback_state(call(canary.SAAS_FALLBACK,config['apiToken']))
    require(fallback=={'origin':canary.SAAS_CONNECT,'status':'active'},'CUSTOM_DOMAIN_FALLBACK_NOT_ACTIVE')
    print('CUSTOM_DOMAIN_PROVIDER_READ_REVIEW=PASS WRITE_PERMISSION_VERIFIED=NO NO_PROVIDER_WRITES=YES',flush=True)

def bounded_source_command(bootstrap,raw,args,scope):
    """Digest-bound compressed source over the canonical privileged SSH path."""
    import base64,zlib
    require(0<len(raw)<=1048576,scope+'_SOURCE_SIZE')
    payload=base64.b64encode(zlib.compress(raw)).decode('ascii')
    cmd='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(v) for v in (bootstrap,payload,sha(raw),*args))
    # Linux execve limits each argument to ~128 KiB, independently of ARG_MAX.
    # Bound the entire remote shell command, including manifest and receipt args.
    require(len(cmd.encode('utf-8'))<=96*1024,scope+'_SOURCE_COMMAND_LIMIT')
    return cmd


def activation_source_command(entry,args):
    """Bounded, digest-bound canonical activation dispatch (no secret payload)."""
    allowed={'install_media_secret':'MEDIA_PROVISION_BLOCKED',
             'enroll_database_browser':'DATABASE_BROWSER_ENROLLMENT_BLOCKED',
             'ingress_status_host':'INGRESS_STATUS_BLOCKED'}
    require(entry in allowed,'ACTIVATION_SOURCE_ENTRY_SCOPE')
    raw=(HERE/'activation.py').read_bytes()
    bootstrap=("import base64,zlib,hashlib,sys\n"
               "try:\n"
               " raw=zlib.decompress(base64.b64decode(sys.argv[1],validate=True))\n"
               " if hashlib.sha256(raw).hexdigest()!=sys.argv[2]:raise RuntimeError('ACTIVATION_SOURCE_DIGEST')\n"
               " ns={'__name__':'activation_dispatch'}\n"
               " exec(compile(raw,'activation.py','exec'),ns)\n"
               " ns["+repr(entry)+"](*sys.argv[3:])\n"
               "except Exception as e:\n"
               " print("+repr(allowed[entry]+'=')+"+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True)\n"
               " sys.exit(1)")
    return bounded_source_command(bootstrap,raw,args,'ACTIVATION')


def media_provision_local(m,path,kind="r2"):
    import activation as a
    if kind=='database-browser':
        require(path is None,'DATABASE_BROWSER_HOST_ENROLLMENT_ONLY')
        cmd=activation_source_command('enroll_database_browser',(m['HOSTS']['web'][1],))
        ssh(m,'web',cmd);return
    require(path is not None,'MEDIA_SECRET_FILE_REQUIRED')
    raw=a.read_media_secret(P(path).expanduser(),os.getuid(),kind)
    if kind=='custom-domain':review_custom_domain_secret(raw)
    # The transport only carries a private temporary file over authenticated
    # SSH. Its contents never enter argv, the manifest, or a journal.
    remote=ssh(m,'web','umask 077; mktemp -d /tmp/zb-media.XXXXXXXX',False)
    require(re.fullmatch(r'/tmp/zb-media\.[A-Za-z0-9]{8}',remote),'MEDIA_REMOTE_STAGING')
    target=remote+'/secret.json'
    try:
        cmd=activation_source_command('install_media_secret',(m['HOSTS']['web'][1],target,kind))
        with tempfile.TemporaryDirectory(prefix='zb-media-transfer-') as td:
            p=P(td)/'secret.json';fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
            with os.fdopen(fd,'wb') as f:f.write(raw)
            subprocess.run(['scp','-p',*SSH_OPTIONS,str(p),'deploy@'+m['HOSTS']['web'][0]+':'+target],check=True,stdin=subprocess.DEVNULL,timeout=300)
        ssh(m,'web',cmd)
    finally:
        # Do not silently leave an operator-readable credential copy behind.
        ssh(m,'web','rm -f -- '+shlex.quote(target)+'; rmdir -- '+shlex.quote(remote),False)


def media_provision_selftest():
    import activation as a
    import base64,zlib
    from unittest.mock import patch
    m=manifest(HERE/'release-v1.json');raw=a.canonical({'accountId':'1'*32,'bucket':'fixture-media','accessKeyId':'2'*32,'secretAccessKey':'3'*64})
    def check_command(cmd,entry,args):
        words=shlex.split(cmd)
        assert words[:5]==['sudo','/usr/bin/python3','-I','-B','-c']
        source=zlib.decompress(base64.b64decode(words[6],validate=True))
        assert source==(HERE/'activation.py').read_bytes() and sha(source)==words[7]
        assert words[8:]==list(args) and repr(entry) in words[5]
        assert len(cmd.encode())<=96*1024
        compile(words[5],'<activation-dispatch>','exec')
        return words
    # Real shell/exec test with the complete current source. The deliberately
    # invalid target host is rejected before any privileged filesystem action.
    bad_host='invalid-selftest-host-'+uuid.uuid4().hex
    words=check_command(activation_source_command('enroll_database_browser',(bad_host,)),
                        'enroll_database_browser',(bad_host,))
    local_command=' '.join(shlex.quote(v) for v in (sys.executable,*words[2:]))
    result=subprocess.run(['/bin/bash','-c',local_command],capture_output=True,timeout=15)
    assert result.returncode==1 and result.stderr.strip()==b'DATABASE_BROWSER_ENROLLMENT_BLOCKED=DATABASE_BROWSER_ENROLLMENT_HOST'
    words[7]='0'*64
    local_command=' '.join(shlex.quote(v) for v in (sys.executable,*words[2:]))
    result=subprocess.run(['/bin/bash','-c',local_command],capture_output=True,timeout=15)
    assert result.returncode==1 and result.stderr.strip()==b'DATABASE_BROWSER_ENROLLMENT_BLOCKED=ACTIVATION_SOURCE_DIGEST'
    print('ACTIVATION_SOURCE_TRANSPORT_SELF_TEST=PASS bytes='+str(len(local_command.encode())))

    with patch(__name__+'.ssh') as remote,patch('subprocess.run') as transfer:
        media_provision_local(m,None,'database-browser');remote.assert_called_once();assert not transfer.called
        args=remote.call_args.args;assert args[1]=='web' and args[2].startswith('sudo /usr/bin/python3 -I -B -c ') and 'enroll_database_browser' in args[2]
        check_command(args[2],'enroll_database_browser',(m['HOSTS']['web'][1],))
        try:media_provision_local(m,'/unsafe/local/credential','database-browser')
        except RuntimeError:pass
        else:raise AssertionError('DATABASE_BROWSER_LOCAL_CREDENTIAL_ACCEPTED')
        assert remote.call_count==1
    with tempfile.TemporaryDirectory() as td:
        p=P(td)/'secret.json';p.write_bytes(raw);p.chmod(0o600);calls=[]
        def remote(m,role,cmd,tty=True):
            assert role=='web' and '3'*64 not in cmd;calls.append((cmd,tty));return '/tmp/zb-media.ABCDEFGH' if len(calls)==1 else ''
        def transfer(args,**kw):
            assert args[:2]==['scp','-p'] and 'StrictHostKeyChecking=yes' in args and kw['timeout']==300 and P(args[-2]).read_bytes()==raw and P(args[-2]).stat().st_mode&0o777==0o600 and '3'*64 not in ' '.join(args)
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer):media_provision_local(m,p)
        assert len(calls)==3 and 'sudo /usr/bin/python3 -I -B -c ' in calls[1][0] and calls[1][1] is True and 'rm -f -- /tmp/zb-media.ABCDEFGH/secret.json' in calls[2][0]
        raw=a.canonical({'apiKey':'x'*39});p.write_bytes(raw);calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer):media_provision_local(m,p,'gemini')
        assert len(calls)==3 and calls[1][0].endswith(' gemini') and 'x'*39 not in str(calls)
        raw=a.canonical({'accountId':'1'*32,'bucket':'fixture-publish','accessKeyId':'4'*32,'secretAccessKey':'5'*64});p.write_bytes(raw);calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer):media_provision_local(m,p,'publish')
        assert len(calls)==3 and calls[1][0].endswith(' publish') and '5'*64 not in str(calls)
        raw=a.canonical({'zoneId':'1'*32,'apiToken':'a'*32});p.write_bytes(raw);calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer),patch(__name__+'.review_custom_domain_secret') as review:media_provision_local(m,p,'custom-domain')
        review.assert_called_once_with(raw)
        assert len(calls)==3 and calls[1][0].endswith(' custom-domain') and 'a'*32 not in str(calls)
        prior_raw=raw
        raw=a.canonical({'secret':'f'*64});p.write_bytes(raw);calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer):media_provision_local(m,p,'cloudflare-preview')
        assert len(calls)==3 and calls[1][0].endswith(' cloudflare-preview') and 'f'*64 not in str(calls)
        check_command(calls[1][0],'install_media_secret',(m['HOSTS']['web'][1],'/tmp/zb-media.ABCDEFGH/secret.json','cloudflare-preview'))
        calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run') as notransfer,patch(__name__+'.activation_source_command',side_effect=RuntimeError('ACTIVATION_SOURCE_COMMAND_LIMIT')):
            try:media_provision_local(m,p,'cloudflare-preview')
            except RuntimeError as e:assert str(e)=='ACTIVATION_SOURCE_COMMAND_LIMIT'
            else:raise AssertionError('OVERSIZED_SOURCE_DISPATCHED')
            assert not notransfer.called
        assert len(calls)==2 and 'rm -f -- /tmp/zb-media.ABCDEFGH/secret.json' in calls[1][0]

        raw=a.canonical({'apiToken':'Z'*40});p.write_bytes(raw);calls.clear()
        with patch(__name__+'.ssh',side_effect=remote),patch('subprocess.run',side_effect=transfer):media_provision_local(m,p,'cloudflare-pages-token')
        assert len(calls)==3 and calls[1][0].endswith(' cloudflare-pages-token') and 'Z'*40 not in str(calls)
        check_command(calls[1][0],'install_media_secret',(m['HOSTS']['web'][1],'/tmp/zb-media.ABCDEFGH/secret.json','cloudflare-pages-token'))

        raw=prior_raw;p.write_bytes(raw)
        with patch(__name__+'.ssh') as remote,patch(__name__+'.review_custom_domain_secret',side_effect=RuntimeError('CUSTOM_DOMAIN_REVIEW_REFUSED')):
            try:media_provision_local(m,p,'custom-domain')
            except RuntimeError:pass
            else:raise AssertionError('CUSTOM_DOMAIN_INVALID_REVIEW_DISPATCHED')
            assert not remote.called
        # Actual canonical provider adapter selection, mocked read-only API.
        sys.path.insert(0,str(HERE.parents[1]/'cloudflare-edge'))
        try:import publication_canary as canary
        finally:sys.path.remove(str(HERE.parents[1]/'cloudflare-edge'))
        valid=a.canonical({'zoneId':canary.ZONE,'apiToken':'a'*32});requests=[]
        def provider(path,token):
            requests.append((path,token))
            return {'success':True,'result':{'origin':canary.SAAS_CONNECT,'status':'active'} if path==canary.SAAS_FALLBACK else []}
        review_custom_domain_secret(valid,provider)
        assert requests==[(canary.SAAS_INVENTORY,'a'*32),(canary.SAAS_FALLBACK,'a'*32)]
        for invalid,request in ((raw,provider),(valid,lambda *_:{'success':False}),(valid,lambda path,t:{'success':True,'result':{'origin':canary.SAAS_CONNECT,'status':'pending_deployment'} if path==canary.SAAS_FALLBACK else []})):
            try:review_custom_domain_secret(invalid,request)
            except (RuntimeError,ValueError):pass
            else:raise AssertionError('CUSTOM_DOMAIN_PROVIDER_REVIEW_NEGATIVE')
        print('CUSTOM_DOMAIN_PROVIDER_REVIEW_SELF_TEST=PASS (fixed zone, one scoped token, active fallback, no remote writes)')
        with patch(__name__+'.ssh') as remote,p.open('ab') as f:
            f.write(b'garbage');f.flush()
            try:media_provision_local(m,p)
            except RuntimeError:pass
            else:raise AssertionError('MEDIA_INVALID_SOURCE_DISPATCHED')
            assert not remote.called
    print('MEDIA_PROVISION_TRANSPORT_SELF_TEST=PASS (private SCP, no credentials in argv, cleanup, invalid source refusal; no SSH access)')


# Read-only workload diagnosis against the existing bound package and database.
# Reuse the same private package validation as the executor diagnostic.
GENERATION_STATUS_SOURCE = EXECUTOR_STATUS_SOURCE.split('def executor_row(',1)[0] + r'''
SQL="""WITH active AS (
 SELECT r.*,hashtextextended('zoebuild-generation-owner-v1:'||r."buildProjectId",0) AS owner_key
 FROM public."BuildRun" r WHERE r.status IN ('queued','running')
), details AS (
 SELECT json_build_object(
 'run_id',CASE WHEN r.id ~ '^[A-Za-z0-9:_-]{1,128}$' THEN r.id ELSE '[redacted]' END,
 'project_id',CASE WHEN r."buildProjectId" ~ '^[A-Za-z0-9_-]{1,48}$' THEN r."buildProjectId" ELSE '[redacted]' END,
 'operation',r.operation::text,'status',r.status::text,
 'created_at',r."createdAt",'started_at',r."startedAt",'updated_at',r."updatedAt",
 'seconds_since_update',GREATEST(0,extract(epoch FROM (clock_timestamp() AT TIME ZONE 'UTC')-r."updatedAt")::bigint),
 'error_code',CASE WHEN r."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN r."errorCode" ELSE NULL END,
 'kind',CASE WHEN r.meta->>'kind' IN ('zoe-agent-execution-v1','zoebuild-generation-submission-v1','zoebuild-initial-generation-v1','zoebuild-verification-runtime-v1','zoebuild-verification-migration-v1') THEN r.meta->>'kind' ELSE 'other' END,
 'progress_stage',CASE WHEN r.meta->>'progressStage' IN ('waiting-authorization','saving','recovering-verification') THEN r.meta->>'progressStage' WHEN r.meta ? 'progressStage' THEN 'other' ELSE NULL END,
 'progress_revision',CASE WHEN jsonb_typeof(r.meta->'progressRevision')='number' AND r.meta->>'progressRevision' ~ '^[0-9]{1,15}$' THEN r.meta->'progressRevision' ELSE NULL END,
 'continuation_requested',COALESCE(r.meta->>'continuationRequested'='true',false),
 'continuation_grant_present',COALESCE(r.meta ? 'continuationGrant',false),
 'connector_handoff_present',COALESCE(r.meta ? 'connectorHandoff',false),
 'recovery_probes',CASE WHEN jsonb_typeof(r.meta->'recoveryProbes')='number' AND r.meta->>'recoveryProbes' ~ '^[0-9]{1,9}$' THEN r.meta->'recoveryProbes' ELSE NULL END,
 'recovery_next_at_ms',CASE WHEN jsonb_typeof(r.meta->'recoveryNextAt')='number' AND r.meta->>'recoveryNextAt' ~ '^[0-9]{1,15}$' THEN r.meta->'recoveryNextAt' ELSE NULL END,
 'owner_lock_count',(SELECT count(*) FROM pg_locks l WHERE l.locktype='advisory' AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND l.granted AND l.objsubid=1 AND l.classid=((r.owner_key>>32)&4294967295)::oid AND l.objid=(r.owner_key&4294967295)::oid),
 'canonical_owner_lock_count',(SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid WHERE l.locktype='advisory' AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND l.granted AND l.objsubid=1 AND l.classid=((r.owner_key>>32)&4294967295)::oid AND l.objid=(r.owner_key&4294967295)::oid AND a.application_name='zoebuild-generation-ownership'),
 'matching_checkpoints',(SELECT COALESCE(json_agg(json_build_object('source_version',p."sourceVersion",'next_step',p."nextStep",'staged_file_count',p."stagedFileCount",'updated_at',p."updatedAt",'commit_outcome_present',p."commitOutcome" IS NOT NULL,'working_phase',p.phase='working','runtime_checkpoint_matches',CASE WHEN r.provider='zoebuild-verification-runtime-v1' AND r.operation='test' THEN p."contentSha256"=r.meta->>'checkpointSha256' AND p."sourceVersion"=r."sourceVersion" ELSE NULL END)),'[]'::json) FROM public."ZoeBuildAgentCheckpoint" p WHERE p."buildProjectId"=r."buildProjectId" AND p."userId"=CASE WHEN r.provider='zoebuild-verification-runtime-v1' AND r.operation='test' THEN r.meta->>'ownerId' ELSE r.meta->>'userId' END AND p."operationId"=r.meta->>'operationId'),
 'verification_runtime',CASE WHEN r.operation='test' AND r.provider='zoebuild-verification-runtime-v1' AND r.id ~ '^runtime:[0-9a-f-]{36}$' THEN json_build_object(
 'identity_kind_matches',COALESCE(r.meta->>'kind'=r.provider,false),
 'source_version',r."sourceVersion",'completed_at',r."completedAt",
 'parent',(SELECT json_build_object('run_id',CASE WHEN e.id ~ '^[0-9a-f-]{36}$' THEN e.id ELSE '[redacted]' END,'status',e.status::text,'started_at',e."startedAt",'completed_at',e."completedAt",'updated_at',e."updatedAt",'error_code',CASE WHEN e."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN e."errorCode" ELSE NULL END,'scope_matches',COALESCE(e.meta->>'kind'='zoe-agent-execution-v1' AND e.meta->>'userId'=r.meta->>'ownerId' AND e.meta->>'operationId'=r.meta->>'operationId' AND e.meta->>'sourceVersion'=r."sourceVersion"::text,false)) FROM public."BuildRun" e WHERE e.id=r.meta->>'executionId' AND e."buildProjectId"=r."buildProjectId" AND e.operation='ai_edit'),
 'migration',(SELECT json_build_object('status',m.status::text,'completed_at',m."completedAt",'scope_matches',COALESCE(m."sourceVersion"=r."sourceVersion" AND m.meta->>'ownerId'=r.meta->>'ownerId' AND m.meta->>'resourceId'=r.meta->>'resourceId' AND m.meta->>'snapshotSha256'=r.meta->>'snapshotSha256',false)) FROM public."BuildRun" m WHERE m.id=substring(r.id FROM 9) AND m."buildProjectId"=r."buildProjectId" AND m.operation='migrate' AND m.provider='zoebuild-verification-migration-v1'),
 'allocation',(SELECT json_build_object('status',a.status::text,'scope_matches',COALESCE(a.config->>'environment'='verification' AND a.config->>'ownerId'=r.meta->>'ownerId' AND a.config->>'attemptId'=substring(r.id FROM 9) AND a.config->>'snapshotSha256'=r.meta->>'snapshotSha256' AND a.config->>'sourceVersion'=r."sourceVersion"::text AND a.config->>'allocationId'=a."providerRef",false),'expires_at_ms',CASE WHEN jsonb_typeof(a.config->'expiresAtMs')='number' AND a.config->>'expiresAtMs' ~ '^[0-9]{1,15}$' THEN (a.config->>'expiresAtMs')::bigint ELSE NULL END,'expired',CASE WHEN jsonb_typeof(a.config->'expiresAtMs')='number' AND a.config->>'expiresAtMs' ~ '^[0-9]{1,15}$' THEN (a.config->>'expiresAtMs')::bigint <= extract(epoch FROM clock_timestamp())*1000 ELSE NULL END,'existing_data_verification',COALESCE(a.config ? 'existingDataVerification',false),'synthetic_debug',COALESCE(a.config ? 'syntheticBrowserDebug',false)) FROM public."BuildResource" a WHERE a.id=r.meta->>'resourceId' AND a."buildProjectId"=r."buildProjectId" AND a.type='database' AND a.provider='zoebuild-independent-postgres-v1')
 ) ELSE NULL END
 ) AS detail FROM active r ORDER BY r."createdAt",r.id LIMIT 32
) SELECT json_build_object('sampled_at',clock_timestamp(),'queued',(SELECT count(*) FROM active WHERE status='queued'),'running',(SELECT count(*) FROM active WHERE status='running'),'runs',(SELECT COALESCE(json_agg(detail),'[]'::json) FROM details));"""

def sample(c,authority):
    raw=subprocess.check_output(c.D+['exec','-u','postgres',authority.PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',"BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+SQL+' COMMIT;'],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=20)
    v=json.loads(raw);need(set(v)=={'sampled_at','queued','running','runs'} and all(type(v[k]) is int and v[k]>=0 for k in ('queued','running')) and isinstance(v['runs'],list) and len(v['runs'])==min(32,v['queued']+v['running']),'GENERATION_STATUS_RESULT')
    return v

# Exact-project incident view: no prompt, source, secret, raw metadata or provider identifiers.
PROJECT_SQL="""WITH scope AS (SELECT p.id,p.status::text AS project_status,(p."stackId"='tanstack-start-v1') AS registered_stack,(p.specification IS NOT NULL) AS specification_present,c."currentVersion" AS source_version,(c."archivedAt" IS NULL) AS active_code_project,(c."ownerId" ~ '^[A-Za-z0-9_-]{4,128}$' AND c."ownerId" NOT LIKE '-%') AS hosted_owner_shape FROM public."BuildProject" p JOIN public."CodeProject" c ON c.id=p."codeProjectId" WHERE p.id='PROJECT_ID'),
preview_origins AS (SELECT r.status::text AS status,CASE WHEN r.config->>'phase' IN ('app','app-created','ip','ip-pending','secret','machine','machine-pending','proof') THEN r.config->>'phase' ELSE NULL END AS phase,(r."providerRef" IS NOT NULL) AS provider_binding,(r.config->>'appNumericId' ~ '^[1-9][0-9]{0,15}$') AS numeric_binding,r."updatedAt" AS updated_at FROM public."BuildResource" r JOIN scope s ON s.id=r."buildProjectId" WHERE r.type='preview_origin' AND r.provider='zoebuild-fly-preview-v1' ORDER BY r."updatedAt" DESC LIMIT 4),
publication_ops AS (SELECT CASE WHEN o.action IN ('publish','rollback','unpublish') THEN o.action ELSE 'other' END AS action,o."targetSourceVersion" AS source_version,(o."completedAt" IS NOT NULL) AS completed,o."createdAt" AS created_at FROM public."BuildHostedPublicationOperation" o JOIN scope s ON s.id=o."buildProjectId" ORDER BY o."createdAt" DESC LIMIT 12),
upload_inventory AS (SELECT a.kind,a.origin,CASE WHEN a."mimeType" IN ('image/png','image/jpeg','image/webp','image/avif','video/mp4') THEN a."mimeType" ELSE 'other' END AS mime_type,CASE WHEN a.state IN ('pending','ready','purging') THEN a.state ELSE 'other' END AS state,(a."displayName" IS NOT NULL) AS named,(a."trashedAt" IS NOT NULL) AS trashed,count(*) AS count FROM public."BuildMediaAsset" a JOIN scope s ON s.id=a."buildProjectId" GROUP BY 1,2,3,4,5,6 ORDER BY 1,2,3,4,5,6 LIMIT 64),
runs AS (SELECT r.id,r.operation::text AS operation,r.status::text AS status,r."sourceVersion" AS source_version,r."updatedAt" AS updated_at,
 CASE WHEN r."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN r."errorCode" ELSE NULL END AS error_code,
 CASE WHEN r.meta->>'kind' IN ('zoe-agent-execution-v1','zoebuild-generation-submission-v1','zoebuild-initial-generation-v1','zoebuild-verification-runtime-v1','zoebuild-verification-migration-v1') THEN r.meta->>'kind' ELSE 'other' END AS kind,
 CASE WHEN r.provider='zoebuild-verification-runtime-v1' AND r.operation='test' AND r.id ~ '^runtime:[0-9a-f-]{36}$' THEN json_build_object(
 'publication_bound',COALESCE(r.meta ? 'publicationBindingSha256',false),
 'evidence_present',COALESCE(r.meta ? 'evidence',false),
 'completed',r."completedAt" IS NOT NULL,
 'command',(SELECT json_build_object('status',b.status::text,'completed',b."completedAt" IS NOT NULL,'scope_matches',COALESCE(b.meta->>'operationId'=substring(r.id FROM 9) AND b.meta->>'ownerId'=r.meta->>'ownerId' AND b.meta->>'snapshotSha256'=r.meta->>'snapshotSha256' AND b."sourceVersion"=r."sourceVersion",false)) FROM public."BuildRun" b WHERE b."buildProjectId"=r."buildProjectId" AND b.provider='zoebuild-hosted-publication-command-v1' AND b.operation='deploy' AND b.meta->>'operationId'=substring(r.id FROM 9) LIMIT 1),
 'owner_lock_count',(SELECT count(*) FROM pg_locks l WHERE l.locktype='advisory' AND l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND l.granted AND l.objsubid=1 AND l.classid=((hashtextextended('zoebuild-generation-owner-v1:'||r."buildProjectId",0)>>32)&4294967295)::oid AND l.objid=(hashtextextended('zoebuild-generation-owner-v1:'||r."buildProjectId",0)&4294967295)::oid),
 'allocation',(SELECT json_build_object('status',a.status::text,'scope_matches',COALESCE(a.config->>'environment'='verification' AND a.config->>'ownerId'=r.meta->>'ownerId' AND a.config->>'attemptId'=substring(r.id FROM 9) AND a.config->>'snapshotSha256'=r.meta->>'snapshotSha256' AND a.config->>'sourceVersion'=r."sourceVersion"::text AND a.config->>'allocationId'=a."providerRef",false),'publication_matches',COALESCE(a.config->>'publicationOperationId'=substring(r.id FROM 9),false),'expired',CASE WHEN jsonb_typeof(a.config->'expiresAtMs')='number' AND a.config->>'expiresAtMs' ~ '^[0-9]{1,15}$' THEN (a.config->>'expiresAtMs')::bigint<=extract(epoch FROM clock_timestamp())*1000 ELSE NULL END,'copied_data',COALESCE(a.config ? 'existingDataVerification',false)) FROM public."BuildResource" a WHERE a.id=r.meta->>'resourceId' AND a."buildProjectId"=r."buildProjectId" AND a.type='database' AND a.provider='zoebuild-independent-postgres-v1')
 ) ELSE NULL END AS runtime_diagnostic
 FROM public."BuildRun" r JOIN scope p ON p.id=r."buildProjectId" ORDER BY r."updatedAt" DESC,r.id LIMIT 20),
checkpoints AS (SELECT p."sourceVersion" AS source_version,p."nextStep" AS next_step,p."stagedFileCount" AS staged_files,p.phase,p."updatedAt" AS updated_at,(p."commitOutcome" IS NOT NULL) AS committed
 FROM public."ZoeBuildAgentCheckpoint" p JOIN scope s ON s.id=p."buildProjectId" ORDER BY p."updatedAt" DESC LIMIT 12),
media AS (SELECT j.id AS job_id,j.kind,j.state,j.funding,j."updatedAt" AS updated_at,
 CASE WHEN j."failureCode" ~ '^[A-Za-z][A-Za-z0-9_]{0,31}$' THEN j."failureCode" ELSE NULL END AS failure_code,
 r.status::text AS credit_status,(pr."receiptRecordedAt" IS NOT NULL) AS usage_receipt,(pr."providerResponseId" IS NOT NULL) AS provider_response_recorded,
 (jr."reservationId" IS NOT NULL) AS recoverable_result,
 a.state AS asset_state,a."byteLength" AS asset_bytes,a."mimeType" AS asset_mime,
 (SELECT count(*) FROM public."BuildMediaVariant" v WHERE v."sourceAssetId"=j."assetId" AND v."ownerId"=j."ownerId" AND v."buildProjectId"=j."buildProjectId") AS variants,
 (SELECT COALESCE(json_agg(json_build_object('profile',q."profileId",'state',q.state,'finished_at',q."finishedAt")),'[]'::json) FROM (SELECT o."profileId",o.state,o."finishedAt" FROM public."BuildMediaOptimizationAttempt" o WHERE o."sourceAssetId"=j."assetId" AND o."ownerId"=j."ownerId" AND o."buildProjectId"=j."buildProjectId" ORDER BY o."createdAt" DESC LIMIT 8) q) AS optimization_attempts
 FROM public."BuildMediaGenerationJob" j JOIN scope s ON s.id=j."buildProjectId"
 LEFT JOIN public."AiCreditReservation" r ON r.id=j."creditReservationId" AND r."userId"=j."ownerId"
 LEFT JOIN public."AiCreditProviderRequest" pr ON pr."reservationId"=r.id
 LEFT JOIN public."AiCreditResultJournal" jr ON jr."reservationId"=r.id AND jr."userId"=j."ownerId"
 LEFT JOIN public."BuildMediaAsset" a ON a.id=j."assetId" AND a."ownerId"=j."ownerId" AND a."buildProjectId"=j."buildProjectId"
 ORDER BY j."updatedAt" DESC,j.id LIMIT 12)
SELECT json_build_object('project_exists',EXISTS(SELECT 1 FROM scope),'head',(SELECT json_build_object('project_status',project_status,'registered_stack',registered_stack,'specification_present',specification_present,'source_version',source_version,'active_code_project',active_code_project,'hosted_owner_shape',hosted_owner_shape) FROM scope),'preview_origins',(SELECT COALESCE(json_agg(preview_origins),'[]'::json) FROM preview_origins),'fly_allocated_count',(SELECT count(*) FROM public."BuildResource" WHERE type='preview_origin' AND provider='zoebuild-fly-preview-v1' AND status<>'deleted'),'publication_ops',(SELECT COALESCE(json_agg(publication_ops),'[]'::json) FROM publication_ops),'upload_inventory',(SELECT COALESCE(json_agg(upload_inventory),'[]'::json) FROM upload_inventory),'runs',(SELECT COALESCE(json_agg(runs),'[]'::json) FROM runs),'checkpoints',(SELECT COALESCE(json_agg(checkpoints),'[]'::json) FROM checkpoints),'media',(SELECT COALESCE(json_agg(media),'[]'::json) FROM media));"""

def sample_project(c,authority,project):
    need(isinstance(project,str) and re.fullmatch('[A-Za-z0-9_-]{1,48}',project),'GENERATION_PROJECT_ID')
    raw=subprocess.check_output(c.D+['exec','-u','postgres',authority.PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',"BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+PROJECT_SQL.replace('PROJECT_ID',project)+' COMMIT;'],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=20)
    v=json.loads(raw);need(set(v)=={'project_exists','head','preview_origins','fly_allocated_count','publication_ops','upload_inventory','runs','checkpoints','media'} and type(v['fly_allocated_count']) is int and v['fly_allocated_count']>=0 and v['project_exists'] is True and isinstance(v['head'],dict) and all(isinstance(v[k],list) and len(v[k])<=limit for k,limit in (('runs',20),('checkpoints',12),('media',12),('preview_origins',4),('publication_ops',12),('upload_inventory',64))),'GENERATION_PROJECT_RESULT')
    return v

PUBLICATION_SCOPE_SQL="""SELECT COALESCE((SELECT json_build_object('request_id',r.meta->>'operationId','project_id',p.id,'source_version',r."sourceVersion",'snapshot_sha256',r.meta->>'snapshotSha256') FROM public."BuildRun" r JOIN public."BuildProject" p ON p.id=r."buildProjectId" JOIN public."CodeProject" c ON c.id=p."codeProjectId" WHERE p.id='PROJECT_ID' AND r.id='COMMAND_ID' AND r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy' AND r.status='failed' AND r."errorCode" IN ('HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_PAGE_EXCEPTION','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_HYDRATION_MISMATCH','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_EXTERNAL_RESOURCE_BLOCKED','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_REQUEST_POLICY_BLOCKED','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_RESOURCE_UNAVAILABLE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_RESOURCE_CONTENT_TYPE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_RELAY_FAILURE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_WEBSOCKET_BLOCKED','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_NAVIGATION_UNVERIFIED','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_DOCUMENT_INCOMPLETE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_FUNCTIONAL_STEP_FAILED','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_RENDERER_BUSY','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_RENDERER_UNAVAILABLE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_VERIFICATION_DEADLINE','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_POLICY_NAVIGATION','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_POLICY_METHOD','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_POLICY_ENDPOINT','HOSTED_PUBLICATION_PRODUCTION_BUILD_RUNTIME_SMOKE_BROWSER_POLICY_REQUEST_SHAPE') AND r."sourceVersion"=c."currentVersion" AND r."sourceVersion">0 AND c."archivedAt" IS NULL AND r.meta->>'kind'=r.provider AND r.meta->>'ownerId'=c."ownerId" AND r.meta->>'projectId'=p.id AND r.meta->>'sourceVersion'=r."sourceVersion"::text AND r.meta->>'operationId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' AND r.meta->>'snapshotSha256' ~ '^[a-f0-9]{64}$'),'null'::json);"""

def publication_browser_scope(c,authority,project):
    need(isinstance(project,str) and re.fullmatch('[A-Za-z0-9_-]{1,48}',project),'GENERATION_PROJECT_ID')
    command='hosted-command:'+hashlib.sha256(project.encode()).hexdigest()
    sql=PUBLICATION_SCOPE_SQL.replace('COMMAND_ID',command).replace('PROJECT_ID',project)
    raw=subprocess.check_output(c.D+['exec','-u','postgres',authority.PG,'psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',"BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+sql+' COMMIT;'],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=20)
    v=json.loads(raw)
    if v is not None:
        need(set(v)=={'request_id','project_id','source_version','snapshot_sha256'} and v['project_id']==project and type(v['source_version']) is int and v['source_version']>0 and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',v['request_id']) and re.fullmatch('[a-f0-9]{64}',v['snapshot_sha256']),'PUBLICATION_BROWSER_SCOPE_INVALID')
    return v

def main(rid,tool,project=''):
    need(os.geteuid()==0 and re.fullmatch('[a-f0-9]{64}',rid) and re.fullmatch('[a-f0-9]{64}',tool),'GENERATION_STATUS_SCOPE')
    base=pathlib.Path('/var/lib/zoebuild-deploy');d=base/'runs'/rid;code=d/('routine-code-'+tool)
    for p in (base,base/'runs',d,code):safe(p,True)
    verify_bound_package(code,tool,'GENERATION_STATUS')
    sys.path.insert(0,str(code))
    import application_update_activation as act,deploy as engine,cutover_coordinator as co,checks as c,migration_authority as authority
    directory,m,cfg,pins,role,scope,doc=act.routine_context()
    need(directory==d and role=='web' and scope['run_id']==rid,'GENERATION_STATUS_BOUND_ROLE')
    fd=engine.lock(base/'deployment.lock')
    try:
        c.configure(m);co.db_identity(m)
        name=co.WORKER
        if project:
            journal=act.routine_state(d,scope,role)
            need(journal['status']=='passed' and (journal.get('phase')=='deploy' or journal.get('phase')=='database-resume' and __import__('activation').v154_database_activation_scope(cfg)) and not co.unit_active(act.routine_unit(scope,role,journal['phase'])) and journal['events'] and journal['events'][-1]['event']=='technical-health-passed','GENERATION_PROJECT_DEPLOYMENT_NOT_ACCEPTED')
            worker=act.routine_row(c,co,doc,name,'candidate' if doc['component_selected'] else 'old',journal)
            need(act.routine_healthy(worker),'GENERATION_PROJECT_WORKER_UNHEALTHY')
            v=sample_project(c,authority,project)
            publication_scope=publication_browser_scope(c,authority,project)
        else:
            worker=c.inspect(c.D,'container',name);baseline=doc['baseline'][name]
            need(worker['Id']==baseline['id'] and worker['Image']==baseline['image_id'] and worker['State']['Running'] and worker['State']['StartedAt']==baseline['started_at'],'GENERATION_STATUS_WORKER_DRIFT')
            v=sample(c,authority)
        after=c.inspect(c.D,'container',name);need(after['Id']==worker['Id'] and after['State']['StartedAt']==worker['State']['StartedAt'] and after['State']['Running'],'GENERATION_STATUS_WORKER_CHANGED')
        print('GENERATION_WORKER_STATUS='+json.dumps({'running':True,'restart_count':after['RestartCount'],'started_at':after['State']['StartedAt']},sort_keys=True),flush=True)
        print(('GENERATION_PROJECT_STATUS=' if project else 'GENERATION_STATUS=')+json.dumps(v,sort_keys=True),flush=True)
        if project:print('PUBLICATION_BROWSER_SCOPE='+json.dumps(publication_scope,sort_keys=True),flush=True)
        print('UPDATE_GENERATION_STATUS=PASS READ_ONLY=YES',flush=True)
    finally:os.close(fd)

if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,subprocess.SubprocessError) as e:
        print('GENERATION_STATUS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
'''


# Read only an exact failed production-build receipt on the accepted Runner.
# Never print the artifact, export ticket, actor identity, or candidate content.
PUBLICATION_BROWSER_RECEIPT_NODE = r"""const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const [requestId,projectId,sourceVersionText,snapshot]=process.argv.slice(1);
const hex=/^[a-f0-9]{64}$/;const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const allowed=new Set(["BROWSER_PAGE_EXCEPTION","BROWSER_HYDRATION_MISMATCH","BROWSER_EXTERNAL_RESOURCE_BLOCKED","BROWSER_REQUEST_POLICY_BLOCKED","BROWSER_RESOURCE_UNAVAILABLE","BROWSER_RESOURCE_CONTENT_TYPE","BROWSER_RELAY_FAILURE","BROWSER_WEBSOCKET_BLOCKED","BROWSER_NAVIGATION_UNVERIFIED","BROWSER_DOCUMENT_INCOMPLETE","BROWSER_FUNCTIONAL_STEP_FAILED","BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE","BROWSER_POLICY_NAVIGATION","BROWSER_POLICY_METHOD","BROWSER_POLICY_ENDPOINT","BROWSER_POLICY_REQUEST_SHAPE"]);
const need=v=>{if(!v)throw Error('invalid');};const digest=v=>crypto.createHash('sha256').update(v,'utf8').digest('hex');
const print=v=>process.stdout.write(JSON.stringify(v)+'\n');
try{
  const sourceVersion=Number(sourceVersionText),root=process.env.RUNNER_WORKSPACE_ROOT||'/workspaces';
  need(uuid.test(requestId)&&/^[A-Za-z0-9_-]{1,48}$/.test(projectId)&&/^[1-9][0-9]*$/.test(sourceVersionText)&&Number.isSafeInteger(sourceVersion)&&hex.test(snapshot)&&path.isAbsolute(root));
  const dir=path.join(root,'.zoebuild-worker-results-v1');
  let ds;try{ds=fs.lstatSync(dir);}catch(e){if(e.code==='ENOENT'){print({state:'receipt-unavailable'});process.exit(0);}throw e;}
  need(ds.isDirectory()&&!ds.isSymbolicLink()&&!(ds.mode&0o077));
  let fd;try{fd=fs.openSync(path.join(dir,requestId+'.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(e){if(e.code==='ENOENT'){print({state:'receipt-unavailable'});process.exit(0);}throw e;}
  let record;try{const st=fs.fstatSync(fd);need(st.isFile()&&!(st.mode&0o077)&&st.size>=2&&st.size<=64*1024*1024);record=JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
  need(record&&Object.keys(record).sort().join(',')==='actorSha256,createdAt,format,requestId,requestSha256,result,resultSha256'&&record.format===1&&record.requestId===requestId&&hex.test(record.actorSha256)&&hex.test(record.requestSha256)&&hex.test(record.resultSha256)&&Number.isSafeInteger(record.createdAt)&&record.createdAt>0&&record.createdAt<=Date.now()+60000&&digest(JSON.stringify(record.result))===record.resultSha256);
  const r=record.result,smoke=r?.runtimeSmoke;
  need(r?.operation==='production-build'&&r.buildProjectId===projectId&&r.sourceVersion===sourceVersion&&r.snapshotSha256===snapshot&&r.artifact?.type==='node-server-bundle'&&hex.test(r.artifact.sha256)&&smoke?.state==='failed'&&smoke.stage==='browser'&&smoke.artifactSha256===r.artifact.sha256);
  need(smoke.browserDiagnostic===undefined||allowed.has(smoke.browserDiagnostic));
  print({state:'failed-browser',browser_diagnostic:smoke.browserDiagnostic??null,receipt_created_ms:record.createdAt});
}catch{print({state:'receipt-invalid'});process.exitCode=1;}
"""
PUBLICATION_BROWSER_STATUS_SOURCE = EXECUTOR_STATUS_SOURCE.split('def executor_row(',1)[0] + 'READER='+repr(PUBLICATION_BROWSER_RECEIPT_NODE)+'\n' + r'''
# The existing logs lack a request ID on host-stage messages. Report them as
# nearby observations, never as a receipt-bound root cause.
RENDERER_STAGES={'sandbox-configuration','cleanup-fenced','wrong-pool','disabled','admission','engine-inspect','image-inspect','container-create','container-journal','container-attach','container-start','renderer-protocol','container-cleanup'}
RENDERER_PHASES={'python_started','ready_acknowledged','chromium_launch','context_create','route_registration','page_create','navigation_start','navigation_return','stylesheet_mime_rejected','websocket_callback_entered','websocket_closed','functional_checks_start','functional_checks_complete','relay_drain_start','relay_drain_complete','terminal_ready','renderer_failed'}

def renderer_log_summary(raw):
    # Node's console can print the object on one or several lines. Strip no
    # arbitrary content into the result; only accept fixed marker fields.
    stages=[];phases=[]
    if len(raw)>4*1024*1024:return {'state':'log-budget-exceeded','scope':'receipt-time-window-not-request-bound'}
    for marker,body in re.findall(r'^\[ZOE-(RENDERER-HOST|WORKER-BROWSER-PHASE)\]\s*\{([^{}]{0,512})\}',raw,re.M):
        if marker=='RENDERER-HOST':
            mode=re.search(r"\bmode:\s*'([a-z]+)'",body);stage=re.search(r"\bstage:\s*'([a-z-]+)'",body);code=re.search(r"\bcode:\s*'(BROWSER_[A-Z_]+)'",body)
            if mode and mode[1]=='verification' and stage and stage[1] in RENDERER_STAGES and code and code[1] in {'BROWSER_RENDERER_UNAVAILABLE','BROWSER_RENDERER_BUSY','BROWSER_VERIFICATION_DEADLINE'}:
                status=re.search(r'\bdockerStatus:\s*([1-5][0-9]{2})\b',body)
                stages.append({'stage':stage[1],'code':code[1],'docker_status':int(status[1]) if status else None})
        else:
            phase=re.search(r"\bphase:\s*'([a-z_]+)'",body)
            if phase and phase[1] in RENDERER_PHASES:phases.append(phase[1])
    return {'state':'observed' if stages or phases else 'no-matching-markers','scope':'receipt-time-window-not-request-bound','host_stages':stages[-20:],'renderer_phases':phases[-40:]}

def renderer_log_window(c,row,created):
    # Use the original receipt time, not a retry's later platform timestamp.
    end=created//1000+15;start=max(0,created//1000-600)
    try:
        raw=subprocess.check_output(c.D+['logs','--since',str(start),'--until',str(end),'--tail','1200',row['Id']],stdin=subprocess.DEVNULL,stderr=subprocess.STDOUT,timeout=20).decode('utf-8','replace')
        return renderer_log_summary(raw)
    except (subprocess.SubprocessError,OSError):return {'state':'logs-unavailable','scope':'receipt-time-window-not-request-bound'}

def main(rid,tool,request,project,version,snapshot):
    need(os.geteuid()==0 and re.fullmatch('[a-f0-9]{64}',rid) and re.fullmatch('[a-f0-9]{64}',tool),'PUBLICATION_BROWSER_STATUS_SCOPE')
    need(re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',request) and re.fullmatch('[A-Za-z0-9_-]{1,48}',project) and re.fullmatch('[1-9][0-9]{0,14}',version) and re.fullmatch('[a-f0-9]{64}',snapshot),'PUBLICATION_BROWSER_STATUS_IDENTITY')
    base=pathlib.Path('/var/lib/zoebuild-deploy');d=base/'runs'/rid;code=d/('routine-code-'+tool)
    for p in (base,base/'runs',d,code):safe(p,True)
    verify_bound_package(code,tool,'PUBLICATION_BROWSER_STATUS')
    sys.path.insert(0,str(code))
    import application_update_activation as act,deploy as engine,cutover_coordinator as co,checks as c,runner_admission as admission
    directory,m,cfg,pins,role,scope,doc=act.routine_context()
    need(directory==d and role=='infra' and scope['run_id']==rid,'PUBLICATION_BROWSER_STATUS_BOUND_ROLE')
    fd=engine.lock(base/'deployment.lock')
    try:
        c.configure(m);journal=act.routine_state(d,scope,role)
        need(journal['status']=='opened' and journal.get('phase')=='open' and not co.unit_active(act.routine_unit(scope,role,'open')),'PUBLICATION_BROWSER_STATUS_DEPLOYMENT_NOT_ACCEPTED')
        row=act.routine_row(c,co,doc,admission.NAME,'candidate' if doc['component_selected'] else 'old',journal)
        need(act.routine_healthy(row),'PUBLICATION_BROWSER_STATUS_RUNNER_UNHEALTHY')
        raw=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',READER,request,project,version,snapshot],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30)
        v=json.loads(raw);need(v=={'state':'receipt-unavailable'} or set(v)=={'state','browser_diagnostic','receipt_created_ms'} and v['state']=='failed-browser' and type(v['receipt_created_ms']) is int and 0<v['receipt_created_ms']<10**15 and (v['browser_diagnostic'] is None or re.fullmatch('BROWSER_[A-Z_]{1,64}',v['browser_diagnostic'])),'PUBLICATION_BROWSER_STATUS_RESULT')
        if v.get('browser_diagnostic')=='BROWSER_RENDERER_UNAVAILABLE':
            print('PUBLICATION_BROWSER_HOST_OBSERVATIONS='+json.dumps(renderer_log_window(c,row,v['receipt_created_ms']),sort_keys=True),flush=True)
        v.pop('receipt_created_ms',None)
        after=act.routine_row(c,co,doc,admission.NAME,'candidate' if doc['component_selected'] else 'old',journal)
        need(after['Id']==row['Id'] and after['State']['StartedAt']==row['State']['StartedAt'] and act.routine_healthy(after),'PUBLICATION_BROWSER_STATUS_RUNNER_CHANGED')
        print('PUBLICATION_BROWSER_STATUS='+json.dumps(v,sort_keys=True),flush=True)
        print('PUBLICATION_BROWSER_READ_ONLY=YES',flush=True)
    finally:os.close(fd)
if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,subprocess.SubprocessError) as e:
        print('PUBLICATION_BROWSER_STATUS_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
'''

def generation_status_local(m,cfg,pins,tool,project=None):
    import application_update_activation as act
    scope=act.routine_scope(m,cfg,pins,tool)
    print('ROUTINE_ID='+scope['run_id'],flush=True)
    require(project is None or re.fullmatch('[A-Za-z0-9_-]{1,48}',project),'GENERATION_PROJECT_ID')
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(GENERATION_STATUS_SOURCE)+' '+shlex.quote(scope['run_id'])+' '+shlex.quote(tool)+(' '+shlex.quote(project) if project else '')
    if project:
        raw=status_ssh(m,'web',cmd,capture=True)
        markers=[line[len(b'PUBLICATION_BROWSER_SCOPE='):] for line in raw.splitlines() if line.startswith(b'PUBLICATION_BROWSER_SCOPE=')]
        require(len(markers)==1,'PUBLICATION_BROWSER_SCOPE_MISSING')
        v=json.loads(markers[0])
        if v is not None:
            require(set(v)=={'request_id','project_id','source_version','snapshot_sha256'} and v['project_id']==project and type(v['source_version']) is int and 0<v['source_version']<10**15 and re.fullmatch('[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',v['request_id']) and re.fullmatch('[a-f0-9]{64}',v['snapshot_sha256']),'PUBLICATION_BROWSER_SCOPE_INVALID')
            args=[scope['run_id'],tool,v['request_id'],project,str(v['source_version']),v['snapshot_sha256']]
            status_ssh(m,'infra','sudo /usr/bin/python3 -I -B -c '+shlex.quote(PUBLICATION_BROWSER_STATUS_SOURCE)+' '+' '.join(shlex.quote(x) for x in args))
    else:ssh(m,'web',cmd)
    print('ACTIVATION_AUTHORIZED=NO',flush=True)

def generation_status_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace
    env={'__name__':'fixture'};exec(compile(GENERATION_STATUS_SOURCE,'generation-status','exec'),env)
    fixture={'sampled_at':'fixture','queued':0,'running':1,'runs':[{'run_id':'fixture'}]}
    with patch('subprocess.check_output',return_value=json.dumps(fixture)) as p:
        require(env['sample'](SimpleNamespace(D=['docker']),SimpleNamespace(PG='pg'))==fixture,'GENERATION_STATUS_SAMPLE')
        sql=p.call_args.args[0][-1];require(sql.startswith('BEGIN READ ONLY;') and sql.endswith(' COMMIT;') and 'pg_locks' in sql and 'continuation_grant_present' in sql and 'ciphertext' not in sql,'GENERATION_STATUS_SQL_SCOPE')
        require(all(k in sql for k in ('verification_runtime','runtime_checkpoint_matches','expires_at_ms','existing_data_verification','scope_matches','substring(r.id FROM 9)')) and 'a.config->>\'ownerId\'' in sql and 'a.config->>\'attemptId\'' in sql and 'e.id=r.meta->>\'executionId\'' in sql and 'secretRef' not in sql,'GENERATION_RUNTIME_DIAGNOSTIC_SCOPE')
        p.return_value=json.dumps(dict(fixture,running=2))
        try:env['sample'](SimpleNamespace(D=['docker']),SimpleNamespace(PG='pg'))
        except RuntimeError:pass
        else:raise RuntimeError('GENERATION_STATUS_INVALID_SAMPLE')
    project_fixture={'project_exists':True,'head':{'source_version':1},'preview_origins':[],'fly_allocated_count':0,'publication_ops':[],'upload_inventory':[],'runs':[],'checkpoints':[],'media':[]}
    with patch('subprocess.check_output',return_value=json.dumps(project_fixture)) as p:
        require(env['sample_project'](SimpleNamespace(D=['docker']),SimpleNamespace(PG='pg'),'project_1')==project_fixture,'GENERATION_PROJECT_SAMPLE')
        sql=p.call_args.args[0][-1];require(sql.startswith('BEGIN READ ONLY;') and sql.endswith(' COMMIT;') and "id='project_1'" in sql and 'BuildMediaOptimizationAttempt' in sql and 'AiCreditProviderRequest' in sql and 'ciphertext' not in sql and 'objectKey' not in sql and 'summary' not in sql and 'preview_origins' in sql and 'publication_ops' in sql and 'upload_inventory' in sql and 'secretRef' not in sql and 'activationToken' not in sql and all(k in sql for k in ('runtime_diagnostic','publication_bound','publication_matches','owner_lock_count','evidence_present','scope_matches','expired')),'GENERATION_PROJECT_SQL_SCOPE')
        try:env['sample_project'](SimpleNamespace(D=['docker']),SimpleNamespace(PG='pg'),"bad'project")
        except RuntimeError:pass
        else:raise RuntimeError('GENERATION_PROJECT_INVALID_ID')
        require(p.call_count==1,'GENERATION_PROJECT_INVALID_QUERY_DISPATCH')
    with patch(__name__+'.ssh') as remote:
        local('update-generation-status',HERE/'release-v1.json',release_sha='a'*40,app_image='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64,web_prepare_sha='c'*64,infra_prepare_sha='d'*64,coordinator_sha='e'*64)
        require(remote.call_count==1 and remote.call_args.args[1]=='web','GENERATION_STATUS_DISPATCH')
        remote.return_value=b'PUBLICATION_BROWSER_SCOPE=null\n'
        local('update-generation-status',HERE/'release-v1.json',release_sha='a'*40,app_image='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64,web_prepare_sha='c'*64,infra_prepare_sha='d'*64,coordinator_sha='e'*64,generation_project_id='project_1')
        require(remote.call_count==2 and remote.call_args.args[2].endswith(' project_1'),'GENERATION_PROJECT_DISPATCH')
        receipt_scope={'request_id':'12345678-1234-4234-8234-123456789abc','project_id':'project_1','source_version':2,'snapshot_sha256':'f'*64}
        remote.return_value=('PUBLICATION_BROWSER_SCOPE='+json.dumps(receipt_scope)+'\n').encode()
        local('update-generation-status',HERE/'release-v1.json',release_sha='a'*40,app_image='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'b'*64,web_prepare_sha='c'*64,infra_prepare_sha='d'*64,coordinator_sha='e'*64,generation_project_id='project_1')
        require(remote.call_count==4 and remote.call_args.args[1]=='infra' and remote.call_args.args[2].endswith(receipt_scope['request_id']+' project_1 2 '+'f'*64),'PUBLICATION_BROWSER_BOUND_DISPATCH')
        with patch('subprocess.check_output',return_value=json.dumps(receipt_scope)) as query:
            require(env['publication_browser_scope'](SimpleNamespace(D=['docker']),SimpleNamespace(PG='pg'),'project_1')==receipt_scope,'PUBLICATION_BROWSER_SCOPE_SAMPLE')
            sql=query.call_args.args[0][-1];require(sql.startswith('BEGIN READ ONLY;') and 'hosted-command:'+hashlib.sha256(b'project_1').hexdigest() in sql and 'r.meta->>\'ownerId\'=c."ownerId"' in sql and 'RUNTIME_SMOKE_BROWSER_REQUEST_POLICY_BLOCKED' in sql and all(('RUNTIME_SMOKE_'+code) in sql for code in ('BROWSER_POLICY_NAVIGATION','BROWSER_POLICY_METHOD','BROWSER_POLICY_ENDPOINT','BROWSER_POLICY_REQUEST_SHAPE')),'PUBLICATION_BROWSER_SCOPE_SQL')
    # Real Node journal parsing, with synthetic artifacts only. No Docker/SSH.
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp);directory=root/'.zoebuild-worker-results-v1';directory.mkdir(mode=0o700)
        request_id=receipt_scope['request_id'];target=directory/(request_id+'.json')
        env_vars=dict(os.environ,RUNNER_WORKSPACE_ROOT=tmp)
        cmd=['node','-e',PUBLICATION_BROWSER_RECEIPT_NODE,request_id,'project_1','2','f'*64]
        result={'operation':'production-build','buildProjectId':'project_1','sourceVersion':2,'snapshotSha256':'f'*64,'artifact':{'type':'node-server-bundle','sha256':'a'*64,'private':'SYNTHETIC_PRIVATE_CONTENT'},'runtimeSmoke':{'state':'failed','stage':'browser','artifactSha256':'a'*64,'browserDiagnostic':'BROWSER_REQUEST_POLICY_BLOCKED'}}
        def write_result(value,**changes):
            serialized=json.dumps(value,separators=(',',':'),ensure_ascii=False)
            record={'format':1,'requestId':request_id,'actorSha256':'b'*64,'requestSha256':'c'*64,'createdAt':int(time.time()*1000)-900000,'resultSha256':hashlib.sha256(serialized.encode()).hexdigest(),'result':value}
            record.update(changes);target.write_text(json.dumps(record));target.chmod(0o600);return record['createdAt']
        def run_receipt(expected,code=0):
            completed=subprocess.run(cmd,env=env_vars,stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=10)
            require(completed.returncode==code and json.loads(completed.stdout)==expected and not completed.stderr and 'SYNTHETIC_PRIVATE_CONTENT' not in completed.stdout,'PUBLICATION_BROWSER_RECEIPT_FIXTURE')
        run_receipt({'state':'receipt-unavailable'})
        created=write_result(result);before=target.read_bytes();run_receipt({'state':'failed-browser','browser_diagnostic':'BROWSER_REQUEST_POLICY_BLOCKED','receipt_created_ms':created});require(target.read_bytes()==before,'PUBLICATION_BROWSER_RECEIPT_CHANGED')
        created=write_result(dict(result,runtimeSmoke={k:v for k,v in result['runtimeSmoke'].items() if k!='browserDiagnostic'}));run_receipt({'state':'failed-browser','browser_diagnostic':None,'receipt_created_ms':created})
        for value in (dict(result,buildProjectId='other'),dict(result,sourceVersion=3),dict(result,snapshotSha256='d'*64),dict(result,runtimeSmoke=dict(result['runtimeSmoke'],browserDiagnostic='SYNTHETIC_PRIVATE_CONTENT')),dict(result,runtimeSmoke=dict(result['runtimeSmoke'],artifactSha256='e'*64))):
            write_result(value);run_receipt({'state':'receipt-invalid'},1)
        write_result(result,resultSha256='0'*64);run_receipt({'state':'receipt-invalid'},1)
        write_result(result);target.chmod(0o644);run_receipt({'state':'receipt-invalid'},1)
        target.unlink();other=root/'other.json';other.write_text('{}');target.symlink_to(other);run_receipt({'state':'receipt-invalid'},1)
    logs={'__name__':'fixture'};exec(compile(PUBLICATION_BROWSER_STATUS_SOURCE,'renderer-host','exec'),logs)
    sample="[ZOE-RENDERER-HOST] {\n  mode: 'verification',\n  stage: 'engine-inspect',\n  code: 'BROWSER_RENDERER_UNAVAILABLE',\n  dockerStatus: null\n}\n[ZOE-WORKER-BROWSER-PHASE] { containerId: 'private-id', phase: 'chromium_launch', elapsedMs: 4 }\n[ZOE-RENDERER-HOST] { mode: 'thumbnail', stage: 'image-inspect', code: 'BROWSER_RENDERER_UNAVAILABLE' }\n[ZOE-RENDERER-HOST] { mode: 'verification', stage: 'PRIVATE_VALUE', code: 'BROWSER_RENDERER_UNAVAILABLE' }"
    summary=logs['renderer_log_summary'](sample)
    require(summary['host_stages']==[{'stage':'engine-inspect','code':'BROWSER_RENDERER_UNAVAILABLE','docker_status':None}] and summary['renderer_phases']==['chromium_launch'] and 'private-id' not in json.dumps(summary) and 'PRIVATE_VALUE' not in json.dumps(summary),'RENDERER_LOG_REDACTION')
    require(logs['renderer_log_summary']('unrelated')['state']=='no-matching-markers' and logs['renderer_log_summary']('a'*(4*1024*1024+1))['state']=='log-budget-exceeded','RENDERER_LOG_EMPTY_AND_BUDGET')
    with patch('subprocess.check_output',return_value=sample.encode()) as p:
        require(logs['renderer_log_window'](SimpleNamespace(D=['docker']),{'Id':'runner'},1700000000000)==summary and p.call_args.args[0]==['docker','logs','--since','1699999400','--until','1700000015','--tail','1200','runner'],'RENDERER_LOG_WINDOW')
        p.side_effect=subprocess.CalledProcessError(1,['docker']);require(logs['renderer_log_window'](SimpleNamespace(D=['docker']),{'Id':'runner'},1700000000000)['state']=='logs-unavailable','RENDERER_LOG_UNAVAILABLE')
    print('PUBLICATION_BROWSER_HOST_OBSERVATION_SELF_TEST=PASS (bounded historical window, closed stages, redaction, no host access)')
    print('PUBLICATION_BROWSER_RECEIPT_SELF_TEST=PASS (exact result identity, historical receipt, missing receipt, closed diagnostic, integrity, mode and symlink denial; no host access)')
    print('UPDATE_GENERATION_STATUS_SELF_TEST=PASS (read-only query shape, runtime parent/allocation/checkpoint scope, bounded sample, bound web and Runner dispatch; mocked PostgreSQL and SSH)')



# The operator-only copied-data retirement lane uses the accepted launcher
# bootstrap and installed domain services. No filesystem overlay, running
# worker restart, provider dispatch, or SQL status override.
RUNTIME_RECOVERY_FUNCTION = r'''// Operator recovery of an expired copied-data verification attempt only.
// Uses the deployed application services, not a SQL status override.
async function reconcileExpiredCopiedRuntime(db,load,appRequire,runId,env=process.env,report=console.log){
 const {isDeepStrictEqual:eq}=require('node:util');
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
 const sha=/^[a-f0-9]{64}$/;
 const need=(ok,reason)=>{if(!ok)throw Object.assign(Error('RUNTIME_RECOVERY_'+reason),{code:'RUNTIME_RECOVERY_'+reason});};
 const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
 const date=v=>v instanceof Date&&Number.isFinite(v.getTime());
 const provider='zoebuild-verification-runtime-v1';
 need(env.NODE_ENV==='production'&&typeof runId==='string'&&runId.startsWith('runtime:')&&uuid.test(runId.slice(8)),'SCOPE');
 const attemptId=runId.slice(8);
 const first=await db.buildRun.findUnique({where:{id:runId}});
 const firstMeta=first?.meta;
 need(first?.status==='running'&&first.operation==='test'&&first.provider===provider&&object(firstMeta)&&typeof firstMeta.resourceId==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(first.buildProjectId),'TARGET');
 const firstResource=await db.buildResource.findUnique({where:{id:firstMeta.resourceId}});
 const expiry=firstResource?.config?.expiresAtMs;
 need(Number.isSafeInteger(expiry)&&expiry>0&&firstResource?.buildProjectId===first.buildProjectId&&firstResource?.config?.environment==='verification'&&firstResource?.config?.attemptId===attemptId&&object(firstResource?.config?.existingDataVerification),'EXPIRY_SCOPE');
 // Bounded pre-expiry wait; no ownership lock or database mutation while waiting.
 const delay=Math.max(0,expiry-Date.now()+1000);
 need(delay<=15*60_000,'NOT_EXPIRED');
 if(delay){report('RUNTIME_RECOVERY_WAITING_FOR_EXPIRY_SECONDS='+Math.ceil(delay/1000));await new Promise(r=>setTimeout(r,delay));}
 const {acquireZoeGenerationOwnership}=appRequire('@zoeskoul/db/zoe-generation-ownership');
 const {deriveAppDatabaseNames,fenceIndependentVerificationDatabase}=appRequire('@zoeskoul/db');
 const {configuredStandaloneDatabaseAdmin,verifyStandaloneDatabaseAdmission}=appRequire('@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator');
 const {readOwnedZoeAgentCheckpoint}=load('src/lib/build/zoeAgentCheckpointStore.ts');
 const {bindStandaloneDraftVerificationPlan}=load('src/lib/build/standaloneDraftVerificationPlan.ts');
 const authority=load('src/lib/build/zoeStandaloneDraftAuthority.ts');
 const runtime=load('src/lib/build/standaloneVerificationRuntimeJournal.ts');
 const migration=load('src/lib/build/standaloneVerificationMigrationJournal.ts');
 const copyService=load('src/lib/build/standaloneExistingDataVerification.ts');
 const archive=load('src/lib/build/standaloneExistingDataRecoveryArchive.ts');
 const {confirmRunnerQuiescent}=load('src/lib/build/standaloneSyntheticBrowserDebug.ts');
 const {generationReservationKey}=load('src/lib/build/generationFundingIdentity.ts');
 const {ZOE_AGENT_MAX_NEXT_STEP}=load('src/lib/build/zoeAgentStepBudget.ts');
 const ownership=await acquireZoeGenerationOwnership(first.buildProjectId);
 need(ownership,'OWNER_BUSY');
 try{
  await db.$transaction(async tx=>{
   await ownership.check();
   const row=await tx.buildRun.findUnique({where:{id:runId}}),m=row?.meta;
   need(eq(row,first)&&object(m)&&row.errorCode===null&&row.completedAt===null&&date(row.startedAt)&&m.kind===provider&&typeof m.ownerId==='string'&&m.ownerId.length>0&&m.ownerId.length<=128&&typeof m.operationId==='string'&&m.operationId.startsWith('zb:edit:'+row.buildProjectId+':')&&uuid.test(m.operationId.slice(('zb:edit:'+row.buildProjectId+':').length))&&uuid.test(m.executionId)&&sha.test(m.snapshotSha256)&&sha.test(m.checkpointSha256)&&sha.test(m.bindingFingerprint)&&Number.isSafeInteger(row.sourceVersion)&&row.sourceVersion>0,'JOURNAL_DRIFT');
   const scope={ownerId:m.ownerId,projectId:row.buildProjectId,sourceVersion:row.sourceVersion,attemptId,snapshotSha256:m.snapshotSha256};
   const {ownerId,projectId,sourceVersion}=scope;
   const locked=await tx.$queryRaw`SELECT b.id FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=${projectId} AND c."ownerId"=${ownerId} AND b.status='draft' AND c."archivedAt" IS NULL AND c."currentVersion"=${sourceVersion} FOR UPDATE OF b FOR SHARE OF c`;
   need(locked.length===1&&await authority.readStandaloneDraftProject(tx,scope,env),'PROJECT_SCOPE');
   const parent=await tx.buildRun.findUnique({where:{id:m.executionId}}),pm=parent?.meta;
   need(parent?.buildProjectId===projectId&&parent.operation==='ai_edit'&&['succeeded','failed','canceled'].includes(parent.status)&&date(parent.startedAt)&&date(parent.completedAt)&&parent.startedAt<=row.startedAt&&parent.completedAt>=row.startedAt&&object(pm)&&pm.kind==='zoe-agent-execution-v1'&&pm.userId===ownerId&&pm.operationId===m.operationId&&pm.sourceVersion===sourceVersion,'PARENT');
   const active=()=>tx.buildRun.count({where:{buildProjectId:projectId,status:{in:['queued','running']},id:{not:runId}}});
   need(await active()===0,'PROJECT_BUSY');
   const cpKey={buildProjectId_userId_operationId:{buildProjectId:projectId,userId:ownerId,operationId:m.operationId}};
   const cp=await tx.zoeBuildAgentCheckpoint.findUnique({where:cpKey,select:{sourceVersion:true,phase:true,nextStep:true,contentSha256:true,commitOutcome:true}});
   need(cp?.sourceVersion===sourceVersion&&cp.phase==='working'&&cp.commitOutcome===null&&cp.contentSha256===m.checkpointSha256&&Number.isSafeInteger(cp.nextStep)&&cp.nextStep>=0&&cp.nextStep<ZOE_AGENT_MAX_NEXT_STEP,'CHECKPOINT');
   const frozen=await readOwnedZoeAgentCheckpoint({client:tx,userId:ownerId,buildProjectId:projectId,operationId:m.operationId});
   need(frozen?.sourceVersion===sourceVersion&&frozen.contentSha256===m.checkpointSha256&&['paid','free_generation'].includes(frozen.draft.funding),'CHECKPOINT_AUTHENTICATION');
   const bound=bindStandaloneDraftVerificationPlan(frozen.draft.state,scope.snapshotSha256);
   need(bound,'PLAN');
   const generation=await authority.resolveStandaloneRecoveryGeneration(tx,{...scope,operationId:m.operationId},bound,env);
   need(authority.approvedStandaloneMigrationAttempt({...scope,requested:true,resume:true,planAttemptSha256:bound.planAttemptSha256,recoveryGeneration:generation},env)===attemptId,'CANONICAL_ATTEMPT');
   const plan=runtime.runtimeVerificationPlan(bound.plan,bound.commerceRequired);
   const keys=[`${m.operationId}:edit`,`${m.operationId}:edit:step:${cp.nextStep}`].map(k=>generationReservationKey(ownerId,k,'free_generation'));
   const held=()=>tx.aiCreditReservation.count({where:{userId:ownerId,status:'reserved',OR:[{idempotencyKey:{startsWith:`${m.operationId}:`}},{idempotencyKey:{in:keys}}]}});
   need(await held()===0,'CREDIT_RESERVATION');
   const resource=await tx.buildResource.findUnique({where:{id:m.resourceId}}),c=resource?.config;
   const admin=configuredStandaloneDatabaseAdmin(env);
   const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
   need(eq(resource,firstResource)&&resource?.buildProjectId===projectId&&resource.status==='ready'&&resource.type==='database'&&resource.provider==='zoebuild-independent-postgres-v1'&&object(c)&&c.schemaVersion===1&&c.environment==='verification'&&c.ownerId===ownerId&&c.sourceVersion===sourceVersion&&c.attemptId===attemptId&&c.snapshotSha256===scope.snapshotSha256&&c.clusterSystemId===admin.fence.applicationSystemId&&typeof resource.providerRef==='string'&&/^[a-f0-9]{32}$/.test(resource.providerRef)&&c.allocationId===resource.providerRef&&c.database===deriveAppDatabaseNames(projectId,'verification',c.allocationId).database&&typeof resource.secretRef==='string'&&resource.secretRef.startsWith('zoebuild-secret:v1:')&&typeof c.migrationSecretRef==='string'&&c.migrationSecretRef.startsWith('zoebuild-secret:v1:')&&resource.secretRef!==c.migrationSecretRef&&!('syntheticBrowserDebug' in c)&&c.expiresAtMs===expiry&&row.startedAt.getTime()<=expiry&&typeof secret==='string'&&secret.length>=32,'ALLOCATION');
   const [{now}]=await tx.$queryRaw`SELECT clock_timestamp() AS now`;
   need(date(now)&&now.getTime()>=expiry&&Date.now()>=expiry,'NOT_EXPIRED');
   const copyPlan=copyService.parseExistingDataCopyPlan(c.existingDataVerification);
   need(copyPlan,'COPY_PLAN');
   const mf=migration.verificationMigrationBindingFingerprint(scope,{id:resource.id,providerRef:resource.providerRef,secretRef:resource.secretRef,migrationSecretRef:c.migrationSecretRef,database:c.database,clusterSystemId:c.clusterSystemId,expiresAtMs:c.expiresAtMs},secret,copyPlan);
   const rf=migration.verificationRuntimeBindingFingerprint(mf,plan,secret);
   const runScope={...scope,resourceId:resource.id,bindingFingerprint:rf,executionId:m.executionId,checkpointSha256:m.checkpointSha256,operationId:m.operationId};
   need(rf===m.bindingFingerprint&&await runtime.verificationRuntimeRunning(tx,runScope,plan),'RUNTIME_BINDING');
   const mig=await tx.buildRun.findUnique({where:{id:attemptId}});
   const migrationProof=await migration.readVerificationMigrationRun(tx,{...scope,resourceId:resource.id,bindingFingerprint:mf},'succeeded');
   need(mig?.errorCode===null&&date(mig.completedAt)&&mig.completedAt<=row.startedAt&&migrationProof&&eq(migrationProof.history,copyPlan.target),'MIGRATION_BINDING');
   const copy=await copyService.readExistingDataCopy(tx,scope,resource.id,c.allocationId,copyPlan,env);
   need(copy&&copy.evidence.clusterSystemId===admin.fence.applicationSystemId&&copy.evidence.sourceAllocationId!==c.allocationId,'COPY_EVIDENCE');
   const authorize=async()=>{await ownership.check();return await active()===0&&await held()===0&&eq(await tx.buildRun.findUnique({where:{id:runId}}),row)&&eq(await tx.buildRun.findUnique({where:{id:m.executionId}}),parent)&&eq(await tx.buildResource.findUnique({where:{id:resource.id}}),resource)&&eq(await tx.zoeBuildAgentCheckpoint.findUnique({where:cpKey,select:{sourceVersion:true,phase:true,nextStep:true,contentSha256:true,commitOutcome:true}}),cp)&&await authority.readStandaloneDraftProject(tx,scope,env);};
   await verifyStandaloneDatabaseAdmission(tx,admin);
   need(await authorize(),'AUTHORITY_DRIFT');
   await archive.verifyRecoveryArchive(copy.recovery,copy.recoveryArchive,authorize,AbortSignal.timeout(80_000));
   report('RUNTIME_RECOVERY_COPY_ARCHIVE=PASS');
   need(await confirmRunnerQuiescent(scope),'RUNNER_BUSY');
   await runtime.assertVerificationAllocationQuiescent(admin,{projectId,database:c.database,allocationId:c.allocationId});
   need(await authorize(),'AUTHORITY_DRIFT');
   // Exact isolated verification roles only; never touch development or production roles.
   await fenceIndependentVerificationDatabase(admin.connect,admin.fence,{projectId,allocationId:c.allocationId});
   await runtime.assertVerificationAllocationQuiescent(admin,{projectId,database:c.database,allocationId:c.allocationId});
   report('RUNTIME_RECOVERY_VERIFICATION_FENCE=PASS');
   need(await confirmRunnerQuiescent(scope)&&await authorize(),'FINAL_QUIESCENCE');
   const [{now:done}]=await tx.$queryRaw`SELECT clock_timestamp() AS now`;
   need(date(done)&&done.getTime()>=expiry,'CLOCK');
   // Existing expired-runtime marker: no fabricated success, no new credential, no replay.
   const changed=await tx.buildRun.updateMany({where:{id:runId,buildProjectId:projectId,sourceVersion,operation:'test',provider,status:'running',errorCode:null,completedAt:null,meta:{equals:m}},data:{status:'canceled',errorCode:authority.RECONCILED_EXPIRED_RUNTIME,completedAt:done,summary:'Expired copied-data verification runtime fenced and reconciled; unknown outcome, not verified'}});
   need(changed.count===1,'JOURNAL_CAS');
   need(await authority.resolveStandaloneRecoveryGeneration(tx,{...scope,operationId:m.operationId},bound,env)===generation+1,'SUCCESSOR_IDENTITY');
   need(eq(await tx.zoeBuildAgentCheckpoint.findUnique({where:cpKey,select:{sourceVersion:true,phase:true,nextStep:true,contentSha256:true,commitOutcome:true}}),cp),'CHECKPOINT_CHANGED');
   await ownership.check();
  },{maxWait:5000,timeout:150_000});
 }finally{await ownership.close();}
 report('RUNTIME_RECOVERY_COMMITTED=PASS');
 report('RUNTIME_RECOVERY_OUTCOME=UNKNOWN_NOT_VERIFIED');
}
'''
RUNTIME_ID = re.compile(r'runtime:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}')
WORKER_LAUNCHER = 'apps/zoebuild/scripts/zoebuild-generation-worker.cjs'

def recovery_launcher(source):
    require(len(source.encode())<40000 and source.startswith("'use strict';\n"),'RUNTIME_RECOVERY_LAUNCHER_FORMAT')
    replacements=(
        ("const authorityMode=mode==='--authority';", "const authorityMode=mode==='--authority';\nconst reconcileMode=mode==='--reconcile-expired-runtime';"),
        ("ensure((checking||authorityMode||mode==='--run')&&process.argv.length===3);", "ensure(reconcileMode ? process.argv.length===4 : ((checking||authorityMode||mode==='--run')&&process.argv.length===3));"),
        ("    if(checking){await db.$disconnect();console.log('GENERATION_DISPATCHED=NO');return;}", "    if(reconcileMode){phase='expired-runtime-reconciliation';try{ensure(production);await reconcileExpiredCopiedRuntime(db,load,appRequire,process.argv[3]);}finally{await db.$disconnect();}return;}\n    if(checking){await db.$disconnect();console.log('GENERATION_DISPATCHED=NO');return;}"),
        ("async function main(){",RUNTIME_RECOVERY_FUNCTION+'\nasync function main(){'),
    )
    for before,after in replacements:
        require(source.count(before)==1,'RUNTIME_RECOVERY_LAUNCHER_ANCHOR');source=source.replace(before,after,1)
    return source.encode()

RUNTIME_RECOVERY_SOURCE = GENERATION_STATUS_SOURCE.split('# Exact-project incident view:',1)[0] + r'''

def run_recovery(argv,script,timeout=1100):
    import selectors,time
    allowed=re.compile(r'(?:WORKER_RUNTIME_IMPORT_GATE=(?:PASS|FAIL PHASE=[a-z-]+)|WORKER_ERROR_CODE=[A-Z0-9_]{1,80}|RUNTIME_RECOVERY_(?:WAITING_FOR_EXPIRY_SECONDS=[0-9]{1,4}|COPY_ARCHIVE=PASS|VERIFICATION_FENCE=PASS|COMMITTED=PASS|OUTCOME=UNKNOWN_NOT_VERIFIED))')
    proc=subprocess.Popen(argv,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    lines=[];buf=b'';total=0;deadline=time.monotonic()+timeout
    try:
        proc.stdin.write(script);proc.stdin.close()
        with selectors.DefaultSelector() as sel:
            sel.register(proc.stdout,selectors.EVENT_READ)
            while True:
                remaining=deadline-time.monotonic();need(remaining>0,'RUNTIME_RECOVERY_MONITOR_TIMEOUT_OUTCOME_UNKNOWN')
                if not sel.select(min(15,remaining)):
                    print('RUNTIME_RECOVERY_MONITOR=RUNNING',flush=True);continue
                chunk=os.read(proc.stdout.fileno(),65536)
                if not chunk:break
                total+=len(chunk);need(total<=1048576,'RUNTIME_RECOVERY_OUTPUT_LIMIT_OUTCOME_UNKNOWN');buf+=chunk
                while b'\n' in buf:
                    raw,buf=buf.split(b'\n',1);line=raw.decode('utf-8','replace').rstrip('\r')
                    if allowed.fullmatch(line):lines.append(line);print(line,flush=True)
            if buf:
                line=buf.decode('utf-8','replace').rstrip('\r')
                if allowed.fullmatch(line):lines.append(line);print(line,flush=True)
        return proc.wait(timeout=max(1,deadline-time.monotonic())),lines
    finally:
        if proc.poll() is None:proc.kill();proc.wait()
        proc.stdout.close()

def main(rid,tool,run_id,revision,original_sha,script_sha,encoded):
    import base64
    need(os.geteuid()==0 and all(re.fullmatch('[a-f0-9]{64}',x) for x in (rid,tool,original_sha,script_sha)) and re.fullmatch('[a-f0-9]{40}',revision) and re.fullmatch(r'runtime:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}',run_id),'RUNTIME_RECOVERY_SCOPE')
    script=base64.b64decode(encoded,validate=True);need(len(script)<60000 and hashlib.sha256(script).hexdigest()==script_sha,'RUNTIME_RECOVERY_PAYLOAD')
    base=pathlib.Path('/var/lib/zoebuild-deploy');d=base/'runs'/rid;code=d/('routine-code-'+tool)
    for p in (base,base/'runs',d,code):safe(p,True)
    verify_bound_package(code,tool,'RUNTIME_RECOVERY')
    sys.path.insert(0,str(code))
    import application_update_activation as act,deploy as engine,cutover_coordinator as co,checks as c,migration_authority as authority
    directory,m,cfg,pins,role,scope,doc=act.routine_context()
    need(directory==d and role=='web' and scope['run_id']==rid and cfg['release']==revision and cfg['app'] is not None,'RUNTIME_RECOVERY_BOUND_ROLE')
    fd=engine.lock(base/'deployment.lock')
    try:
        act.routine_assert_no_other(engine,d)
        state=act.routine_state(d,scope,'web');need(state['status']=='new' and not state['events'] and not co.unit_active(act.routine_unit(scope,'web','deploy')),'RUNTIME_RECOVERY_DEPLOYMENT_STARTED')
        peer=act.routine_rpc(d,m,scope);need(peer['status']=='new' and not peer['active'],'RUNTIME_RECOVERY_INFRA_STARTED')
        c.configure(m);co.db_identity(m)
        name=co.WORKER;worker=c.inspect(c.D,'container',name);baseline=doc['baseline'][name]
        need(worker['Id']==baseline['id'] and worker['Image']==baseline['image_id'] and worker['State']['Running'] and worker['State']['StartedAt']==baseline['started_at'],'RUNTIME_RECOVERY_WORKER_DRIFT')
        config=worker['Config'];host=worker['HostConfig'];need(config['Entrypoint']==['node','scripts/zoebuild-generation-worker.cjs'] and config['Cmd']==['--run'] and config['WorkingDir']=='/app/apps/zoebuild' and config['User']=='node' and host['ReadonlyRootfs'] and not host['Privileged'],'RUNTIME_RECOVERY_WORKER_SECURITY')
        image=c.inspect(c.D,'image',worker['Image']);need(image['Config']['Labels']['org.opencontainers.image.revision']==revision and cfg['app'] in image.get('RepoDigests',[]),'RUNTIME_RECOVERY_IMAGE_REVISION')
        original=subprocess.check_output(c.D+['exec','-u','node','-w','/app/apps/zoebuild',worker['Id'],'sha256sum','scripts/zoebuild-generation-worker.cjs'],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=10).split()
        need(original==[original_sha,'scripts/zoebuild-generation-worker.cjs'],'RUNTIME_RECOVERY_LAUNCHER_DRIFT')
        before=sample(c,authority);matches=[r for r in before['runs'] if r['run_id']==run_id];need(len(matches)==1 and matches[0]['operation']=='test' and matches[0]['kind']=='zoebuild-verification-runtime-v1','RUNTIME_RECOVERY_TARGET_NOT_RUNNING')
        # No other code is installed in the container. Execute the reviewed
        # stdin program in the existing nonroot, read-only worker environment.
        print('RUNTIME_RECOVERY_STARTED='+run_id,flush=True)
        result,lines=run_recovery(c.D+['exec','-i','-u','node','-w','/app/apps/zoebuild',worker['Id'],'node','--input-type=commonjs','-','--reconcile-expired-runtime',run_id],script)
        need(result==0 and lines.count('RUNTIME_RECOVERY_COMMITTED=PASS')==1 and lines.count('RUNTIME_RECOVERY_OUTCOME=UNKNOWN_NOT_VERIFIED')==1,'RUNTIME_RECOVERY_NOT_CONFIRMED')
        after=c.inspect(c.D,'container',name);need(after['Id']==worker['Id'] and after['State']['StartedAt']==worker['State']['StartedAt'] and after['State']['Running'],'RUNTIME_RECOVERY_WORKER_CHANGED')
        # Independent read-only terminal proof. The target is a validated UUID,
        # never an operator-provided SQL expression or a database name.
        proof=json.loads(co.admin("BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SELECT json_build_object('terminal',r.status='canceled' AND r.\"errorCode\"='APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED' AND r.\"completedAt\" IS NOT NULL,'checkpoint_preserved',EXISTS(SELECT 1 FROM public.\"ZoeBuildAgentCheckpoint\" p WHERE p.\"buildProjectId\"=r.\"buildProjectId\" AND p.\"userId\"=r.meta->>'ownerId' AND p.\"operationId\"=r.meta->>'operationId' AND p.\"sourceVersion\"=r.\"sourceVersion\" AND p.\"contentSha256\"=r.meta->>'checkpointSha256' AND p.\"commitOutcome\" IS NULL),'unknown_not_verified',NOT(r.meta ? 'evidence')) FROM public.\"BuildRun\" r WHERE r.id='"+run_id+"' AND r.operation='test' AND r.provider='zoebuild-verification-runtime-v1'; COMMIT;"))
        need(proof=={'terminal':True,'checkpoint_preserved':True,'unknown_not_verified':True},'RUNTIME_RECOVERY_TERMINAL_PROOF')
        print('RUNTIME_RECOVERY_TERMINAL_PROOF=PASS',flush=True)
        post=sample(c,authority);need(not any(r['run_id']==run_id for r in post['runs']) and post['queued']+post['running']<=32,'RUNTIME_RECOVERY_POSTCHECK')
        print('GENERATION_STATUS='+json.dumps(post,sort_keys=True),flush=True)
        print('UPDATE_RUNTIME_RECONCILE=PASS VERIFICATION_NOT_PASSED=YES NO_GENERATION_DISPATCH=YES',flush=True)
    finally:os.close(fd)

if __name__=='__main__':
    try:main(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,IndexError,subprocess.SubprocessError) as e:
        print('RUNTIME_RECOVERY_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
'''

def runtime_reconcile_local(m,cfg,pins,tool,run_id):
    import application_update_activation as act,base64
    require(isinstance(run_id,str) and RUNTIME_ID.fullmatch(run_id) and cfg['app'] is not None,'RUNTIME_RECOVERY_ARGUMENTS')
    scope=act.routine_scope(m,cfg,pins,tool)
    root=HERE.parents[4]
    original=subprocess.check_output(['git','show',cfg['release']+':'+WORKER_LAUNCHER],cwd=root)
    script=recovery_launcher(original.decode('utf-8'))
    args=(scope['run_id'],tool,run_id,cfg['release'],sha(original),sha(script),base64.b64encode(script).decode())
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(RUNTIME_RECOVERY_SOURCE)+' '+' '.join(shlex.quote(x) for x in args)
    require(len(cmd.encode())<120000,'RUNTIME_RECOVERY_TRANSPORT_SIZE')
    print('ROUTINE_ID='+scope['run_id'],flush=True)
    ssh(m,'web',cmd)
    print('ACTIVATION_AUTHORIZED=NO',flush=True)


def runtime_recovery_selftest():
    from unittest.mock import patch
    fixture=r'''const assert=require('node:assert/strict');
const {isDeepStrictEqual:eq}=require('node:util');
const id='runtime:12345678-1234-4123-8123-123456789abc',attempt=id.slice(8),project='project',owner='owner',parentId='ab123456-1234-4123-8123-123456789abc',op='zb:edit:project:'+parentId;
const hash='a'.repeat(64),mf='b'.repeat(64),rf='c'.repeat(64),allocation='d'.repeat(32),expiry=Date.now()-1000;
function fixture(negative){
 const events=[],run={id,buildProjectId:project,sourceVersion:2,status:'running',operation:'test',provider:'zoebuild-verification-runtime-v1',errorCode:null,completedAt:null,startedAt:new Date(expiry-10000),meta:{kind:'zoebuild-verification-runtime-v1',ownerId:owner,resourceId:'resource',operationId:op,executionId:parentId,snapshotSha256:hash,checkpointSha256:hash,bindingFingerprint:rf}};
 const cp={sourceVersion:2,phase:'working',nextStep:5,contentSha256:hash,commitOutcome:null};
 const parent={id:parentId,buildProjectId:project,sourceVersion:null,status:'succeeded',operation:'ai_edit',startedAt:new Date(expiry-20000),completedAt:new Date(expiry-9000),meta:{kind:'zoe-agent-execution-v1',userId:owner,operationId:op,sourceVersion:2}};
 const copyPlan={baseline:[{name:'a',checksum:hash}],target:[{name:'a',checksum:hash}]};
 const resource={id:'resource',buildProjectId:project,status:'ready',type:'database',provider:'zoebuild-independent-postgres-v1',providerRef:allocation,secretRef:'zoebuild-secret:v1:r',config:{schemaVersion:1,environment:'verification',ownerId:owner,sourceVersion:2,attemptId:attempt,snapshotSha256:hash,clusterSystemId:'app',allocationId:allocation,database:'verified-only',migrationSecretRef:'zoebuild-secret:v1:m',expiresAtMs:expiry,existingDataVerification:copyPlan}};
 const mig={id:attempt,status:'succeeded',errorCode:null,completedAt:new Date(expiry-11000)};
 if(negative==='PARENT')parent.status='running';if(negative==='CHECKPOINT')cp.contentSha256='f'.repeat(64);if(negative==='ALLOCATION')resource.config.database='development';if(negative==='EXPIRY_SCOPE')delete resource.config.existingDataVerification;
 let pending=null,inside=false;const copy=o=>structuredClone(o);
 const tx={buildRun:{findUnique:async({where})=>copy(where.id===id?(pending??run):where.id===parentId?parent:mig),count:async()=>negative==='PROJECT_BUSY'?1:0,updateMany:async({where,data})=>{assert(inside);assert.equal(where.id,id);assert.equal(where.status,'running');assert(eq(where.meta.equals,run.meta));assert.equal(data.status,'canceled');assert.equal(data.errorCode,'APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED');assert(!('meta' in data));events.push('cas');pending={...run,...data};return {count:negative==='JOURNAL_CAS'?0:1};}},buildResource:{findUnique:async()=>copy(resource)},zoeBuildAgentCheckpoint:{findUnique:async()=>copy(cp)},aiCreditReservation:{count:async()=>negative==='CREDIT_RESERVATION'?1:0},$queryRaw:async(sql)=>String(sql).includes('clock_timestamp')?[{now:new Date()}]:[{id:project}]};
 const db={...tx,$transaction:async(cb)=>{inside=true;try{await cb(tx);if(pending)Object.assign(run,pending);events.push('commit');}finally{inside=false;pending=null;}}};
 const modules={
 'zoeAgentCheckpointStore':{readOwnedZoeAgentCheckpoint:async()=>({sourceVersion:2,contentSha256:hash,draft:{funding:'paid',state:{}}})},
 'standaloneDraftVerificationPlan':{bindStandaloneDraftVerificationPlan:()=>({snapshotSha256:hash,plan:{}})},
 'zoeStandaloneDraftAuthority':{readStandaloneDraftProject:async()=>true,resolveStandaloneRecoveryGeneration:async()=>pending&&negative!=='SUCCESSOR_IDENTITY'?1:0,approvedStandaloneMigrationAttempt:()=>attempt,RECONCILED_EXPIRED_RUNTIME:'APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED'},
 'standaloneVerificationRuntimeJournal':{runtimeVerificationPlan:()=>({}),verificationRuntimeRunning:async()=>negative!=='RUNTIME_BINDING',assertVerificationAllocationQuiescent:async()=>{if(negative==='DATABASE_BUSY')throw Error('busy');events.push('db-idle');}},
 'standaloneVerificationMigrationJournal':{verificationMigrationBindingFingerprint:(s,r,k,p)=>{assert(eq(p,copyPlan));return mf;},verificationRuntimeBindingFingerprint:()=>rf,readVerificationMigrationRun:async()=>negative==='MIGRATION_BINDING'?null:{history:copyPlan.target}},
 'standaloneExistingDataVerification':{parseExistingDataCopyPlan:x=>x,readExistingDataCopy:async()=>negative==='COPY_EVIDENCE'?null:{evidence:{clusterSystemId:'app',sourceAllocationId:'e'.repeat(32)},recovery:{},recoveryArchive:{}}},
 'standaloneExistingDataRecoveryArchive':{verifyRecoveryArchive:async(a,r,authorize)=>{assert(await authorize());if(negative==='ARCHIVE')throw Error('archive');events.push('archive');}},
 'standaloneSyntheticBrowserDebug':{confirmRunnerQuiescent:async()=>{events.push('runner');return negative!=='RUNNER_BUSY';}},
 'generationFundingIdentity':{generationReservationKey:(o,k)=>o+k},'zoeAgentStepBudget':{ZOE_AGENT_MAX_NEXT_STEP:2147483647}
 };
 const req=(n)=>n==='@zoeskoul/db/zoe-generation-ownership'?{acquireZoeGenerationOwnership:async()=>negative==='OWNER_BUSY'?null:{check:async()=>{},close:async()=>events.push('release')}}:n==='@zoeskoul/db'?{deriveAppDatabaseNames:()=>({database:'verified-only'}),fenceIndependentVerificationDatabase:async(a,f,s)=>{assert(eq(s,{projectId:project,allocationId:allocation}));assert(events.includes('runner')&&events.includes('archive')&&events.includes('db-idle'));if(negative==='FENCE')throw Error('fence');events.push('fence');}}:{configuredStandaloneDatabaseAdmin:()=>({fence:{applicationSystemId:'app',platformSystemId:'platform'},connect:()=>{}}),verifyStandaloneDatabaseAdmission:async()=>{}};
 const load=p=>{const n=p.split('/').at(-1).replace('.ts','');assert(modules[n],n);return modules[n];};
 return {db,load,req,events,run,resource,cp};
}
(async()=>{
 const env={NODE_ENV:'production',ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:'s'.repeat(32)};
 for(const negative of [null,'PARENT','CHECKPOINT','ALLOCATION','EXPIRY_SCOPE','OWNER_BUSY','PROJECT_BUSY','CREDIT_RESERVATION','RUNTIME_BINDING','MIGRATION_BINDING','COPY_EVIDENCE','ARCHIVE','RUNNER_BUSY','DATABASE_BUSY','FENCE','JOURNAL_CAS','SUCCESSOR_IDENTITY']){
  const f=fixture(negative),before=structuredClone(f.run),resource=structuredClone(f.resource),checkpoint=structuredClone(f.cp);let err;
  try{await reconcileExpiredCopiedRuntime(f.db,f.load,f.req,id,env,()=>{});}catch(e){err=e;}
  if(!negative){assert.ifError(err);assert.equal(f.run.status,'canceled');assert.deepEqual(f.events,['archive','runner','db-idle','fence','db-idle','runner','cas','commit','release']);}
  else{assert(err,negative);assert.deepEqual(f.run,before);assert(!f.events.includes('commit'));if(!['JOURNAL_CAS','SUCCESSOR_IDENTITY'].includes(negative))assert(!f.events.includes('cas'));if(!['FENCE','JOURNAL_CAS','SUCCESSOR_IDENTITY'].includes(negative))assert(!f.events.includes('fence'));}
  assert.deepEqual(f.resource,resource);assert.deepEqual(f.cp,checkpoint);
 }
 console.log('RUNTIME_RECOVERY_FIXTURE=PASS (1 positive, 16 negative; mocked domain services)');
})().catch(e=>{console.error(e);process.exitCode=1;});
'''
    subprocess.run(['node','-'],input=(RUNTIME_RECOVERY_FUNCTION+'\n'+fixture).encode(),check=True,timeout=20)
    source="'use strict';\nconst mode=process.argv[2];\nconst authorityMode=mode==='--authority';\nasync function main(){\nensure((checking||authorityMode||mode==='--run')&&process.argv.length===3);\n    if(checking){await db.$disconnect();console.log('GENERATION_DISPATCHED=NO');return;}\n}\n"
    script=recovery_launcher(source)
    subprocess.run(['node','--check'],input=script,check=True,timeout=10)
    require(b'await reconcileExpiredCopiedRuntime(db,load,appRequire,process.argv[3])' in script,'RUNTIME_RECOVERY_MODE_WIRING')
    try:recovery_launcher(source.replace('async function main(){','async function other(){'))
    except RuntimeError:pass
    else:raise RuntimeError('RUNTIME_RECOVERY_LAUNCHER_DRIFT_ACCEPTED')
    scope={'run_id':'a'*64};rid='runtime:12345678-1234-4123-8123-123456789abc'
    with patch('application_update_activation.routine_scope',return_value=scope),patch('subprocess.check_output',return_value=source.encode()),patch(__name__+'.ssh') as remote:
        runtime_reconcile_local({}, {'app':'fixture','release':'b'*40},{},'c'*64,rid)
        require(remote.call_count==1 and remote.call_args.args[1]=='web' and rid in remote.call_args.args[2],'RUNTIME_RECOVERY_DISPATCH')
    env={'__name__':'fixture'};exec(compile(RUNTIME_RECOVERY_SOURCE,'runtime-reconcile','exec'),env)
    import contextlib,io
    with contextlib.redirect_stdout(io.StringIO()) as captured:
        result,lines=env['run_recovery']([sys.executable,'-c',"import sys;sys.stdin.buffer.read();print('secret fixture');print('RUNTIME_RECOVERY_COMMITTED=PASS');print('RUNTIME_RECOVERY_OUTCOME=UNKNOWN_NOT_VERIFIED')"],b'fixture',5)
    require(result==0 and len(lines)==2 and 'secret fixture' not in captured.getvalue(),'RUNTIME_RECOVERY_REDACTION')
    print('UPDATE_RUNTIME_RECONCILE_SELF_TEST=PASS (expired copied-data scope, fixture recovery, launcher parity, output filtering, bound dispatch; no production access)')




def ingress_status_local(m,capture=False):
    name='zoebuild-web-zoebuild-ingress-signer-1'
    svc=m['SERVICES'][name]
    require(svc['compose_project']=='zoebuild-web' and svc['compose_service']=='zoebuild-ingress-signer','INGRESS_STATUS_MANIFEST_SCOPE')
    cmd=activation_source_command('ingress_status_host',(m['HOSTS']['web'][1],))
    return status_ssh(m,'web',cmd,**({'capture':True} if capture else {}))


def ingress_status_dispatch_selftest():
    import base64,zlib
    from unittest.mock import patch
    m=manifest(HERE/'release-v1.json')
    with patch(__name__+'.ssh') as transport:
        ingress_status_local(m)
        transport.assert_called_once()
        got=transport.call_args.args
        require(got[:2]==(m,'web'),'INGRESS_STATUS_DISPATCH_HOST')
        words=shlex.split(got[2]);require(words[:5]==['sudo','/usr/bin/python3','-I','-B','-c'] and len(words)==9,'INGRESS_STATUS_DISPATCH_FORMAT')
        raw=zlib.decompress(base64.b64decode(words[6]));require(raw==(HERE/'activation.py').read_bytes() and sha(raw)==words[7] and words[8]==m['HOSTS']['web'][1],'INGRESS_STATUS_DISPATCH_SOURCE')
        compile(words[5],'<bootstrap>','exec');compile(raw,'activation.py','exec')
    import contextlib
    with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'cached'}),patch(__name__+'.ssh',return_value='INGRESS_STATUS_COLLECTED=PASS') as transport,contextlib.redirect_stdout(io.StringIO()) as output:
        ingress_status_local(m)
        require(transport.call_count==1 and transport.call_args.kwargs=={'tty':False} and output.getvalue()=='INGRESS_STATUS_COLLECTED=PASS\n','INGRESS_STATUS_CACHED_TRANSPORT')
    with patch.dict(os.environ,{'ZOEBUILD_DEPLOY_SUDO':'cached'}),patch(__name__+'.ssh',side_effect=subprocess.CalledProcessError(1,['ssh'])) as transport:
        try:ingress_status_local(m)
        except subprocess.CalledProcessError:pass
        else:raise AssertionError('cached status failure accepted')
        require(transport.call_count==1,'INGRESS_STATUS_NO_RETRY')
    print('INGRESS_STATUS_DISPATCH_SELF_TEST=PASS (canonical SSH transport and source binding; no host access)')


def require_live_credit_confirmation(action,policy,confirmed):
    settings=(policy or {}).get('shared_web') or {}
    require(confirmed==(action=='update-activate' and 'credit_funding' in settings),'EXPLICIT_LIVE_CREDIT_FUNDING_CONFIRMATION_REQUIRED_FOR_ACTIVATION_ONLY')


def require_custom_domain_confirmation(action,policy,confirmed):
    require(confirmed==(action=='update-activate' and (policy or {}).get('custom_domains') is True),'EXPLICIT_CUSTOM_DOMAIN_CONFIRMATION_REQUIRED_FOR_ACTIVATION_ONLY')


def custom_domain_confirmation_selftest():
    for action,policy,confirm in (('update-activate',{'custom_domains':True},True),('update-stage',{'custom_domains':True},False),('update-rollback',{'custom_domains':True},False),('update-activate',None,False),('update-activate',{'custom_domains':False},False)):
        require_custom_domain_confirmation(action,policy,confirm)
    for action,policy,confirm in (('update-activate',{'custom_domains':True},False),('update-stage',{'custom_domains':True},True),('update-activate',None,True),('update-rollback',{'custom_domains':True},True)):
        try:require_custom_domain_confirmation(action,policy,confirm)
        except RuntimeError:pass
        else:raise AssertionError('CUSTOM_DOMAIN_CONFIRMATION_NEGATIVE_ACCEPTED')
    print('CUSTOM_DOMAIN_CONFIRMATION_SELF_TEST=PASS (explicit activation, stage/rollback scope, no host access)')


def live_credit_confirmation_selftest():
    live={'shared_web':{'credit_funding':{'mode':'live'}}}
    for action,policy,confirm in (('update-activate',live,True),('update-stage',live,False),('update-rollback',live,False),('update-activate',None,False)):
        require_live_credit_confirmation(action,policy,confirm)
    for action,policy,confirm in (('update-activate',live,False),('update-stage',live,True),('update-activate',None,True),('update-rollback',live,True)):
        try:require_live_credit_confirmation(action,policy,confirm)
        except RuntimeError:pass
        else:raise AssertionError('LIVE_CREDIT_CONFIRMATION_NEGATIVE_ACCEPTED')
    print('LIVE_CREDIT_CONFIRMATION_SELF_TEST=PASS (explicit activation, stage/rollback scope, no host access)')


class RetentionReceiptError(RuntimeError):
    pass


def retention_receipt(raw, nonce, role, mode, expected):
    # Bind the result to this invocation, not to a pasted historical transcript.
    prefix=('RETENTION_RECEIPT_'+nonce+'=').encode()
    def valid(ok):
        if not ok:raise RetentionReceiptError('RETENTION_RECEIPT_INVALID')
    valid(isinstance(raw,bytes))
    values=[line[len(prefix):] for line in raw.splitlines() if line.startswith(prefix)]
    valid(len(values)==1)
    try:value=json.loads(values[0])
    except (ValueError,UnicodeError) as exc:raise RetentionReceiptError('RETENTION_RECEIPT_INVALID') from exc
    valid(isinstance(value,dict) and set(value)=={'role','mode','accepted','status'})
    valid(value['role']==role and value['mode']==mode)
    accepted=value['accepted']
    valid(isinstance(accepted,list) and all(isinstance(i,str) and re.fullmatch('[a-f0-9]{64}',i) for i in accepted))
    valid(accepted==sorted(set(accepted)))
    valid(role=='web' or accepted==expected)
    valid(value['status'] in (('PASS',) if mode=='proof' else ('PASS','DEFERRED')))
    return accepted,value['status']


RETENTION_RETRY_DELAYS=(2,5)


def retention_command_source():
    # The remote cleanup is executed with Python -I -c, so sibling imports
    # are not available. Bind the existing canonical validator from the same
    # reviewed checkout, without running its CLI or copying production files.
    policy=(HERE/'release_retained_policy.py').read_text()
    return ("import types as _retention_types\n"
            "_retained_policy = _retention_types.ModuleType('release_retained_policy')\n"
            "exec(compile("+repr(policy)+",'release_retained_policy.py','exec'), _retained_policy.__dict__)\n"
            +retention_source().read_text())


def retention_source_command(source,args):
    # Keep the original image_retention.py CLI argv and __main__ semantics.
    # Verify source identity before executing the bundled validator or planner.
    bootstrap=("import base64,zlib,hashlib,sys\n"
               "raw=zlib.decompress(base64.b64decode(sys.argv[1],validate=True))\n"
               "if hashlib.sha256(raw).hexdigest()!=sys.argv[2]:raise RuntimeError('RETENTION_SOURCE_DIGEST')\n"
               "sys.argv=sys.argv[:1]+sys.argv[3:]\n"
               "exec(compile(raw,'image_retention.py','exec'),globals())")
    return bounded_source_command(bootstrap,source.encode('utf-8'),args,'RETENTION')


def retention_host(m,role,mode,extra,accepted):
    source=retention_command_source()
    for attempt in range(len(RETENTION_RETRY_DELAYS)+1):
        nonce=uuid.uuid4().hex
        payload={'release':extra or {},'web_accepted':accepted,'receipt_nonce':nonce}
        args=(role,json.dumps(m,separators=(',',':')),mode,json.dumps(payload,separators=(',',':')))
        cmd=retention_source_command(source,args)
        print(f'RETENTION_PROGRESS={role}:{mode}:attempt-{attempt+1}',flush=True)
        try:
            raw=ssh(m,role,cmd,capture=True,sealed=True)
            result=retention_receipt(raw,nonce,role,mode,accepted)
            print(f'RETENTION_PROGRESS={role}:{mode}:{result[1]}',flush=True)
            return result
        except RetentionReceiptError:
            reason='receipt-unconfirmed'
        except subprocess.CalledProcessError as exc:
            # Lock contention (75), timeout (124), or SSH transport loss (255).
            # Never retry arbitrary remote validation or authorization failures.
            if exc.returncode not in (75,124,255):raise
            reason={75:'host-busy',124:'timeout',255:'transport-lost'}[exc.returncode]
        if attempt==len(RETENTION_RETRY_DELAYS):
            raise RetentionReceiptError('RETENTION_RETRY_EXHAUSTED:'+role+':'+reason)
        delay=RETENTION_RETRY_DELAYS[attempt]
        print(f'RETENTION_RECOVERY={role}:{reason}:retry-in-{delay}s REVALIDATE_LIVE_STATE=YES',flush=True)
        # Cleanup is safe to re-enter: the host takes the deployment lock,
        # rebuilds its plan from live inventory and revalidates before each rm.
        time.sleep(delay)


def retention_local(m, mode, extra=None, roles=('web','infra'), *, strict=True):
    # Web's terminal journal independently authorizes the matching Infra run.
    # Do not accept Infra's local "opened" as a complete cross-host release.
    web_accepted=[];complete=True
    for role in ('web','infra'):
        if role not in roles and not (role=='web' and 'infra' in roles):continue
        try:
            accepted,status=retention_host(m,role,mode if role in roles else 'proof',extra,web_accepted)
            if role=='web':web_accepted=accepted
            complete=complete and status=='PASS'
        except (RuntimeError,OSError,ValueError,subprocess.SubprocessError) as e:
            if strict:raise
            print('IMAGE_RETENTION_DEFERRED='+role+':'+type(e).__name__,flush=True)
            complete=False
            if role=='web':break
    return complete


def verify_pages_cutover_local(action,policy):
    # Local operator credential files stay local. The existing exact canary
    # checks deployment identity, origin denial, HMAC and canary route denial.
    # Status/rollback never depend on external canary availability.
    pages=(policy or {}).get('cloudflare_pages_preview')
    if pages is None or action not in ('update-stage','update-prepare','update-bind','update-activate'):return
    import activation
    activation.runtime_policy(policy)
    script=HERE.parents[4]/'apps'/'zoebuild'/'scripts'/'zoebuild-pages-canary.mjs'
    require(script.is_file(),'CLOUDFLARE_PAGES_CANARY_SOURCE_REQUIRED')
    subprocess.run(['node',str(script),'verify','--account-id',pages['account_id']],check=True,stdin=subprocess.DEVNULL,timeout=180)
    print('CLOUDFLARE_PAGES_CUTOVER_LIVE_CANARY=PASS',flush=True)


def pages_cutover_local_selftest():
    import activation
    from unittest.mock import patch
    policy={'cloudflare_pages_preview':{'account_id':'2fc9ab68e709b1df1979a185b8f49040','max_projects':90}}
    with patch.object(activation,'runtime_policy') as validate,patch.object(subprocess,'run') as run:
        for action in ('update-status','update-rollback','update-peer-status'):
            verify_pages_cutover_local(action,policy)
        verify_pages_cutover_local('update-stage',None)
        assert run.call_count==0
        for action in ('update-stage','update-prepare','update-bind','update-activate'):
            verify_pages_cutover_local(action,policy)
        assert run.call_count==validate.call_count==4
        for call in run.call_args_list:
            args=call.args[0]
            assert args[0]=='node' and args[1].endswith('zoebuild-pages-canary.mjs') and args[2:]==['verify','--account-id',policy['cloudflare_pages_preview']['account_id']]
            assert call.kwargs['check'] is True and call.kwargs['timeout']==180
        run.side_effect=subprocess.CalledProcessError(1,['node'])
        try:verify_pages_cutover_local('update-activate',policy)
        except subprocess.CalledProcessError:pass
        else:raise AssertionError('failed live canary must block activation')
    print('PAGES_CUTOVER_LOCAL_SELF_TEST=PASS (fresh proof gates stage/prepare/bind/activate; no host or provider access)')


def local(action,mpath,dry_run=False,replace_unsubmitted=None,plan_sha=None,web_plan_sha=None,infra_plan_sha=None,confirm_maintenance=False,accept_no_auto_rollback=False,release_sha=None,app_image=None,runner_image=None,web_stage_sha=None,infra_stage_sha=None,web_prepare_sha=None,infra_prepare_sha=None,coordinator_sha=None,detach=False,wait_timeout=3900,media_secret_file=None,runtime_run_id=None,media_secret_kind="r2",migration_plan=None,generation_project_id=None,runtime_policy=None,hosting_plan=None,confirm_live_credit_funding=False,confirm_custom_domains=False):
    require_live_credit_confirmation(action,runtime_policy,confirm_live_credit_funding)
    require_custom_domain_confirmation(action,runtime_policy,confirm_custom_domains)
    m=manifest(mpath);r=receipt_path(m)
    verify_pages_cutover_local(action,runtime_policy)
    if action=='update-media-provision':
        media_provision_local(m,media_secret_file,media_secret_kind);return
    if action=='update-media-status':
        import application_update as app
        media_status_local(m,app.stage_arguments(release_sha,app_image,runner_image));return
    if action in ('update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile'):
        import application_update as app,application_update_activation as act
        pins={'web':web_prepare_sha,'infra':infra_prepare_sha}
        if action in ('update-activate','update-rollback'):require(confirm_maintenance and accept_no_auto_rollback,'ROUTINE_EXPLICIT_MAINTENANCE_REQUIRED')
        if action=='update-runtime-reconcile':runtime_reconcile_local(m,app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan),pins,coordinator_sha,runtime_run_id)
        elif action=='update-generation-status':generation_status_local(m,app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan),pins,coordinator_sha,generation_project_id)
        elif action=='update-executor-status':executor_status_local(m,app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan),pins,coordinator_sha)
        elif action=='update-bind':app.stage_local(sys.modules[__name__],m,release_sha,app_image,runner_image,prepare_pins=pins,migrations=migration_plan,policy=runtime_policy,hosting=hosting_plan)
        elif action=='update-wait':
            cfg=app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan)
            if routine_wait_local(m,cfg,pins,coordinator_sha,wait_timeout)=='deployed':retention_local(m,'apply',cfg,strict=False)
        else:
            act.routine_peer_local(sys.modules[__name__],m,app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan),pins,coordinator_sha,{'update-peer-status':'status','update-peer-revoke':'revoke','update-activate':'activate','update-status':'transaction-status','update-rollback':'rollback'}[action])
            if action in ('update-activate','update-rollback') and not detach:
                cfg=app.stage_arguments(release_sha,app_image,runner_image,migration_plan,runtime_policy,hosting_plan)
                outcome=routine_wait_local(m,cfg,pins,coordinator_sha,wait_timeout,'deploy' if action=='update-activate' else 'rollback')
                if action=='update-activate' and outcome=='deployed':retention_local(m,'apply',cfg,strict=False)
        return
    if action in ('update-stage','update-prepare'):
        import application_update
        pins={'web':web_stage_sha,'infra':infra_stage_sha} if action=='update-prepare' else None
        application_update.stage_local(sys.modules[__name__],m,release_sha,app_image,runner_image,pins,migrations=migration_plan,policy=runtime_policy,hosting=hosting_plan);return
    if action in ('initial-journal-apply','initial-journal-status'):
        import initial_journal_migration as j
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        j.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),run_id(plan_sha or ''),'submit' if action=='initial-journal-apply' else 'status');return
    if action in ('migration-key-configure','migration-key-status'):
        import migration_key_configuration as config
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        config.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),run_id(plan_sha or ''),'submit' if action=='migration-key-configure' else 'status');return
    if action in ('application-update-activate','application-update-status'):
        import application_update_activation as app
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        app.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),run_id(plan_sha or ''),'submit' if action=='application-update-activate' else 'status',release_sha,app_image);return
    if action=='application-update-prepare':
        import application_update
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        application_update.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),release_sha,app_image);return
    if action in ('cutover-recover-pre-migration','cutover-recovery-status'):
        import pre_migration_recovery
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        pre_migration_recovery.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),action);return
    if action in ('deploy','cutover-retry','cutover-status','cutover-lifecycle-rehearsal','cutover-recover-unsubmitted'):
        import cutover_coordinator
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        require(action not in ('deploy','cutover-retry') or (confirm_maintenance and accept_no_auto_rollback),'EXPLICIT_MAINTENANCE_AND_FORWARD_RECOVERY_AUTHORIZATION_REQUIRED')
        cutover_coordinator.local(m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),action);return
    if action in ('coordinator-enroll','coordinator-peer-status','coordinator-revoke'):
        import coordinator_peer
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY')
        coordinator_peer.local(sys.modules[__name__],m,receipt,run_id(web_plan_sha or ''),run_id(infra_plan_sha or ''),action);return
    if action=='cleanup':
        require(retention_local(m,'plan' if dry_run else 'apply',m['IMAGES']),
                'IMAGE_RETENTION_RECONCILIATION_REQUIRED')
        return
    if action=='ingress-status':
        ingress_status_local(m);return
    if action=='baseline-status':
        import baseline_inventory as inventory
        args=(m['HOSTS']['web'][1],json.dumps(inventory.project_services(m)))
        status_ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote((HERE/'baseline_inventory.py').read_text())+' '+' '.join(shlex.quote(v) for v in args))
        return
    if action=='catalog-status':
        source=shlex.quote((HERE/'catalog.py').read_text())
        status_ssh(m,'web','sudo /usr/bin/python3 -B -c '+source+' '+shlex.quote(m['HOSTS']['web'][1])+' '+shlex.quote(m['PLATFORM_SYSTEM_ID']))
        status_ssh(m,'infra','sudo /usr/bin/python3 -B -c '+source+' runner-thumbnails '+shlex.quote(m['HOSTS']['infra'][1]));return
    if action in ('migration-authority','repair-migration-guard-owner'):
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY');id=run_id(receipt['run_id']);plan=run_id(plan_sha or '')
        args=(m['HOSTS']['web'][1],id,receipt['manifest_sha256'],plan,'repair-guard-owner' if action=='repair-migration-guard-owner' else 'read-only')
        cmd='sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'migration_authority.py').read_text())+' '+' '.join(shlex.quote(v) for v in args)
        ssh(m,'web',cmd);return
    if action in ('migration-rehearsal','rehearsal-status'):
        import base64
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY');id=run_id(receipt['run_id']);plan=run_id(plan_sha or '')
        source=(HERE/'rehearsal.py').read_bytes();args=(m['HOSTS']['web'][1],id,receipt['manifest_sha256'],plan)
        if action=='migration-rehearsal':
            bootstrap="import base64,hashlib,sys;raw=base64.b64decode(sys.argv[1]);assert hashlib.sha256(raw).hexdigest()==sys.argv[2];g={'__name__':'rehearsal_bootstrap'};exec(compile(raw,'rehearsal.py','exec'),g);g['submit'](*sys.argv[3:],raw)"
            cmd='sudo /usr/bin/python3 -B -c '+shlex.quote(bootstrap)+' '+' '.join(shlex.quote(v) for v in (base64.b64encode(source).decode(),sha(source),*args))
        else:
            cmd='sudo /usr/bin/python3 -B -c '+shlex.quote(source.decode())+' '+' '.join(shlex.quote(v) for v in ('status',*args))
        ssh(m,'web',cmd);return
    if action=='activation-plan':
        import activation
        receipt=read(r);require(receipt['release']==m['SHA'] and receipt['manifest_sha256']==sha(mpath.read_bytes()),'PREPARED_RECEIPT_IDENTITY');id=run_id(receipt['run_id'])
        spec_path=mpath.with_name(mpath.name.replace('release-','activation-',1));require(spec_path!=mpath,'ACTIVATION_SPEC_PATH')
        spec=activation.validate_spec(read(spec_path),m['SHA'])
        for role in ('web','infra'):
            args=(role,m['HOSTS'][role][1],id,receipt['manifest_sha256'],json.dumps(spec,sort_keys=True,separators=(',',':')))
            ssh(m,role,'sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'activation.py').read_text())+' '+' '.join(shlex.quote(v) for v in args))
        print('COORDINATED_ACTIVATION_PLAN=PASS');print('PRODUCTION_ACTIVATION=NOT_PERFORMED');return
    if action in ('activate','rollback'):raise RuntimeError('ACTIVATION_ADAPTER_NOT_IMPLEMENTED: no production changes authorized by this version')
    if action in ('prepare','resume'):
        root=HERE.parent.parents[3]
        current=subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()
        # Permit a reviewed deployment-tooling-only commit after the image source.
        subprocess.run(['git','merge-base','--is-ancestor',m['SHA'],current],cwd=root,check=True)
        prefix='zoe-infra/hosts/zoebuild/production/'
        changed=subprocess.check_output(['git','diff','--name-only','--no-renames','-z',m['SHA'],'--'],cwd=root).decode().split('\0')
        untracked=subprocess.check_output(['git','ls-files','--full-name','--others','--exclude-standard','-z'],cwd=root).decode().split('\0')
        require(all(not n or n in ('zoe-infra/hosts/zoebuild/deploy.sh','zoe-infra/hosts/zoebuild/README.md') or n=='zoe-infra/production/image_retention.py' or n.startswith(prefix+'deployment/') for n in changed+untracked),'CHECKOUT_HAS_NON_DEPLOYMENT_CHANGES')
        m,raw=package(mpath);id=sha(raw);r.parent.mkdir(parents=True,mode=0o700,exist_ok=True)
        if action=='resume':require(r.exists() and read(r)['run_id']==id,'RESUME_PACKAGE_CHANGED')
        if replace_unsubmitted:
            require(r.exists(),'NO_RECEIPT_TO_REPLACE')
            recover_unsubmitted(m,r,replace_unsubmitted,id,sha(mpath.read_bytes()))
        elif r.exists():require(read(r)['run_id']==id,'EXISTING_RELEASE_RECEIPT_DIFFERS: use explicit --replace-unsubmitted only if neither host installed the old package')
        atomic(r,{'run_id':id,'release':m['SHA'],'manifest_sha256':sha(mpath.read_bytes())})
        for role in ('web','infra'):submit(m,raw,role)
        print('RUN_ID='+id);print('DURABLE_PREPARATION_SUBMITTED=YES');print('PRODUCTION_ACTIVATION=NOT_PERFORMED')
    else:
        receipt=read(r);require(receipt['manifest_sha256']==sha(mpath.read_bytes()),'RECEIPT_MANIFEST_CHANGED');id=run_id(receipt['run_id'])
        for role in ('web','infra'):inspect_remote(m,role,id,action)

def selftest():
    pages_cutover_local_selftest()
    live_credit_confirmation_selftest()
    custom_domain_confirmation_selftest()
    import activation,rehearsal,migration_authority,cutover_operations,runner_admission,coordinator_peer,hosting_upgrade,cutover_coordinator
    import pre_migration_recovery, application_update, application_update_activation, routine_forward_recovery
    import migration_key_configuration, initial_journal_migration, baseline_inventory
    import v1_release_plan
    v1_release_plan.selftest();baseline_inventory.selftest();ingress_status_dispatch_selftest();ingress_auto_review_selftest();transport_selftest();c.maintenance_manifest_selftest((HERE.parents[2]/'web'/'docker-compose.yml').read_bytes())
    initial_journal_migration.selftest();migration_key_configuration.selftest();application_update_activation.selftest();application_update_activation.routine_selftest();application_update_activation.routine_transaction_selftest();application_update_activation.routine_migration_selftest();application_update_activation.routine_infra_transaction_selftest();application_update_activation.routine_web_rollback_selftest();application_update_activation.routine_preview_maintenance_selftest();bound_diagnostic_package_selftest();executor_status_selftest();generation_status_selftest();runtime_recovery_selftest();application_update_activation.routine_early_stop_selftest();routine_wait_selftest();media_status_selftest();media_provision_selftest();routine_forward_recovery.selftest();application_update.selftest();pre_migration_recovery.selftest();activation.selftest();rehearsal.selftest();migration_authority.selftest();cutover_operations.selftest();runner_admission.selftest();coordinator_peer.selftest();hosting_upgrade.selftest();cutover_coordinator.selftest()
    m=manifest(HERE/'release-v1.json');c.configure(m);c.selftest();c.profile_self_test();catalog.selftest();subprocess.run([sys.executable,'-B',str(retention_source()),'--self-test'],check=True)
    with tempfile.TemporaryDirectory() as work:
        p=P(work)/'state.json';s={'phases':{}};phase(s,p,'success',lambda:'proof');require(read(p)['phases']['success']['status']=='passed','JOURNAL_SUCCESS')
        try:phase(s,p,'failure',lambda:(_ for _ in ()).throw(RuntimeError('test')))
        except RuntimeError:pass
        require(read(p)['status']=='blocked' and read(p)['phases']['failure']['status']=='failed','JOURNAL_FAILURE')
        fd=lock(P(work)/'lock')
        try:
            try:lock(P(work)/'lock')
            except RuntimeError:pass
            else:raise RuntimeError('LOCK_TEST')
        finally:os.close(fd)
    print('DURABLE_JOURNAL_SELF_TEST=PASS (success, failure, exclusive lock; no host access)')
    with tempfile.TemporaryDirectory(prefix='zb-deploy-bootstrap-test-') as work:
        d=P(work)
        for n in ('deploy.py','checks.py','catalog.py'):shutil.copyfile(HERE/n,d/n)
        subprocess.run([sys.executable,'-B',str(d/'deploy.py'),'--help'],stdout=subprocess.DEVNULL,check=True)
        # No image-retention source is present in the temporary bootstrap.
        try:retention_source(P('/tmp/zb-deploy-no-source'))
        except RuntimeError as e:require(str(e)=='IMAGE_RETENTION_SOURCE_NOT_FOUND','RETENTION_MISSING_DIAGNOSTIC')
        else:raise RuntimeError('RETENTION_SHALLOW_PATH_TEST')
        compile(REMOTE_INSPECTION,'remote-inspection','exec')
        # Exercise receipt replacement: first host passes, second fails, no receipt mutation.
        r=d/'receipt.json';old='a'*64;new='b'*64;mh='c'*64
        original={'run_id':old,'release':m['SHA'],'manifest_sha256':mh};atomic(r,original)
        calls=[];probe=globals()['inspect_remote']
        def fake(m,role,id,mode):
            calls.append((role,id,mode))
            if role=='infra':raise RuntimeError('simulated installed host')
        try:
            globals()['inspect_remote']=fake
            try:recover_unsubmitted(m,r,old,new,mh)
            except RuntimeError:pass
            else:raise RuntimeError('RECEIPT_REPLACEMENT_MUST_FAIL')
            require(read(r)==original and len(calls)==2 and not list(d.glob('*.unsubmitted-*')),'RECEIPT_PRESERVATION')
            globals()['inspect_remote']=lambda *args:None
            recover_unsubmitted(m,r,old,new,mh)
            require(read(r)==original and read(r.with_name(r.stem+'.unsubmitted-'+old+'.json'))==original,'RECEIPT_ARCHIVE')
        finally:globals()['inspect_remote']=probe
    print('DETACHED_BOOTSTRAP_AND_RECEIPT_SELF_TEST=PASS (copied engine, shallow path, receipt protection; no host access)')

def ingress_review_marker(raw,key):
    require(isinstance(raw,bytes),'INGRESS_AUTO_REVIEW_CAPTURE')
    rows=[line[len(key)+1:] for line in raw.decode().splitlines() if line.startswith(key+'=')]
    require(len(rows)==1,'INGRESS_AUTO_REVIEW_MARKER:'+key)
    return json.loads(rows[0])


def ingress_review_database_local(m,expected):
    import inspect,application_update as app,activation as a
    # Same immutable source functions as the remote locked pre-retirement recheck.
    source='import re,json,hashlib,collections,sys\n'+ '\n'.join(f'{k}={getattr(app,k)!r}' for k in ('INGRESS_REVIEW_COUNTS','INGRESS_REVIEW_WORKLOADS'))+"\nHEX=re.compile(r'[a-f0-9]{64}')\n"
    source+='\n'.join(inspect.getsource(f) for f in (app.need,app.sha,app.canonical,app.ingress_review_database_snapshot,app.ingress_review_database_proof,a.ledger_compare))
    source+="\nraw=ingress_review_database_snapshot(*sys.argv[1:4]);ledger_compare(json.loads(sys.argv[4]),raw['ledger'],[]);print('INGRESS_AUTO_REVIEW_DATABASE='+json.dumps(ingress_review_database_proof(raw),sort_keys=True),flush=True)\n"
    args=(source,m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],app.ingress_review_sql(),json.dumps(expected,separators=(',',':')))
    command='sudo /usr/bin/python3 -I -B -c '+' '.join(shlex.quote(x) for x in args)
    require(len(command.encode())<120000,'INGRESS_AUTO_REVIEW_TRANSPORT_SIZE')
    return ingress_review_marker(status_ssh(m,'web',command,capture=True),'INGRESS_AUTO_REVIEW_DATABASE')


def ingress_review_request(m,cfg,stage,baseline,reviewer,d):
    import application_update as app,v1_release_plan
    root=HERE.parents[4]
    require(app.REV.fullmatch(baseline),'INGRESS_AUTO_REVIEW_CLEAN_SOURCE_REQUIRED')
    if cfg.get('runtime_policy',{}).get('coordinated_release') is True:
        import release_build as build,release_preflight as preflight
        commands=build.Commands(root)
        import activation as a
        if a.v154_database_activation_scope(cfg):
            # The multi-run coordinator has already revalidated the reviewed
            # candidate receipt. Require the same clean-main source contract,
            # not equality between immutable build revision and tooling HEAD.
            import release_candidate_review as candidate
            candidate.source_evidence(commands,cfg['release'])
        else:
            require(commands.git('rev-parse','HEAD')==cfg['release'],'INGRESS_AUTO_REVIEW_RELEASE_DRIFT')
            paths=commands.paths('diff','--name-only','--no-renames','-z','HEAD','--')|commands.paths('ls-files','--others','--exclude-standard','-z')
            require(all(preflight.deployment_tooling_path(path) for path in paths),'INGRESS_AUTO_REVIEW_CLEAN_SOURCE_REQUIRED')
    else:require(not subprocess.check_output(['git','status','--porcelain'],cwd=root),'INGRESS_AUTO_REVIEW_CLEAN_SOURCE_REQUIRED')
    subprocess.run(['git','merge-base','--is-ancestor',baseline,cfg['release']],cwd=root,check=True)
    subprocess.run(['git','merge-base','--is-ancestor',cfg['release'],'HEAD'],cwd=root,check=True)
    expected=app.git_migration_inventory(root,baseline)
    require(bool(expected),'INGRESS_AUTO_REVIEW_BASELINE_INVENTORY')
    # Existing live planner checks the exact baseline app containers and DB ledger.
    live=v1_release_plan.live_review(sys.modules[__name__],m,baseline,expected,[])
    proof=ingress_review_database_local(m,expected)
    require(live['workloads']==proof['workloads'] and live['ledger']=={'applied':proof['database']['applied'],'pending':[]},'INGRESS_AUTO_REVIEW_LIVE_SNAPSHOT_DRIFT')
    raw=ingress_status_local(m,capture=True)
    upstream={k:ingress_review_marker(raw,marker) for k,marker in [('admission','INGRESS_ADMISSION_STATUS'),('diagnostics','INGRESS_TRANSPORT_DIAGNOSTICS'),('history','INGRESS_HISTORICAL_RETIREMENTS')]}
    a=upstream['admission'];e={'schema':1,'stage_sha256':stage,'baseline_revision':baseline,'observed_at':now(),'upstream':upstream,'database_proof':proof,'historical_outcome':'unknown','external_provider_outcomes_verified':False}
    review={'schema':1,'container_id':a['container_id'],'image_id':a['image_id'],'restart_count':a['restart_count'],'incident_reference':'ZB-INGRESS-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:8],'reviewed_by':reviewer,'disposition':'retire-transport-only-preserve-unknown-no-replay','historical_outcome':'unknown','authority_evidence':app.ingress_review_references(e)}
    request={'stage_sha256':stage,'review':review,'auto_evidence':e}
    # Retain evidence even if validation/approval fails. Never save an approved
    # review document before the explicit operator decision.
    atomic(d/'evidence.json',e)
    with (d/'evidence.sha256').open('x') as f:f.write(sha((d/'evidence.json').read_bytes())+'  evidence.json\n')
    print('INGRESS_AUTO_REVIEW_SUMMARY='+json.dumps({'incident':review['incident_reference'],'reviewer':reviewer,'historical_outcome':'unknown','external_provider_outcomes_verified':False,'local_ledger':proof,'blockers':app.ingress_review_blockers(proof)},sort_keys=True),flush=True)
    app.validate_ingress_retirement(cfg,request)
    return request


def ingress_review_confirm(request,d):
    import application_update as app
    print('Local snapshots do not establish historical Stripe, AI, R2 or other provider outcomes. No external outcome is verified; no request replay, payment change or data mutation is authorized. Do not approve if unresolved operations make transport retirement unsafe. The signer may be briefly unavailable; no automatic rollback is authorized.',flush=True)
    with open('/dev/tty','r') as inp,open('/dev/tty','w') as out:
        out.write('Type RETIRE-TRANSPORT-ONLY to approve the collected transport-only review: ');out.flush();decision=inp.readline().strip()
    require(decision=='RETIRE-TRANSPORT-ONLY','INGRESS_RETIREMENT_NOT_AUTHORIZED')
    app.validate_auto_ingress_evidence(request)
    require(read(d/'evidence.json')==request['auto_evidence'] and (d/'evidence.sha256').read_text()==sha((d/'evidence.json').read_bytes())+'  evidence.json\n','INGRESS_AUTO_REVIEW_LOCAL_EVIDENCE_DRIFT')
    atomic(d/'approved-request.json',request)
    pins={name:sha((d/name).read_bytes()) for name in ('evidence.json','approved-request.json')}
    with (d/'manifest.sha256').open('x') as f:
        for name,pin in sorted(pins.items()):f.write(pin+'  '+name+'\n')
    print('INGRESS_AUTO_REVIEW_APPROVED=YES',flush=True)


def fly_retention_selftest():
    from unittest.mock import Mock,patch
    import application_update as app,application_update_activation as act
    counts=dict.fromkeys(act.COUNTS,0);counts['inflight_fly']=1
    doc={'evidence':{'fly_retained_sample':1}}
    co=Mock();co.WORKLOAD_SQL='SELECT NULL'
    co.admin.return_value=json.dumps({'sample':counts,'fly_retained':1})
    assert act.routine_workload_idle(co,doc)
    sql=co.admin.call_args.args[0]
    assert 'READ ONLY' in sql and app.FLY_RETAINED_COUNT_SQL in sql and sql.endswith('ROLLBACK;')
    assert "r.config->'leaseUntil'='0'::jsonb" in sql and "r.config->>'phase'='machine-pending'" in sql
    assert 'BuildSecret' in sql and 'providerRef' in sql and 'retirementPhase' in sql
    # No retention for active/invalid Fly journals; every other busy counter stays strict.
    for retained in (0,):
        co.admin.return_value=json.dumps({'sample':counts,'fly_retained':retained})
        assert not act.routine_workload_idle(co,doc)
    for key in act.COUNTS-{'inflight_fly','checkpoints'}:
        co.admin.return_value=json.dumps({'sample':dict(counts,**{key:1}),'fly_retained':1})
        assert not act.routine_workload_idle(co,doc)
    for bad in (-1,2,True,'1',None):
        co.admin.return_value=json.dumps({'sample':counts,'fly_retained':bad})
        try:act.routine_workload_idle(co,doc)
        except RuntimeError:pass
        else:raise AssertionError('invalid retention count')
    co.workloads.return_value=counts
    assert not act.routine_workload_idle(co,{'evidence':{}}) # historical receipts remain strict
    # A periodic observation lease may coincide with a guard sample. Wait
    # only on Fly-only busy snapshots, and still require strict idle afterward.
    busy=json.dumps({'sample':counts,'fly_retained':0})
    quiet=json.dumps({'sample':counts,'fly_retained':1})
    co.admin.reset_mock();co.admin.side_effect=[busy,quiet]
    with patch.object(act.time,'sleep') as sleep:
        act.routine_wait_fly_observation(co,doc,False,'fixture-busy')
        assert co.admin.call_count==2 and sleep.call_count==1
    def rejected_wait(d):
        try:act.routine_wait_fly_observation(co,d,False,'fixture-busy')
        except RuntimeError as e:assert str(e)=='fixture-busy'
        else:raise AssertionError('busy guard opened')
    co.admin.side_effect=None
    co.admin.return_value=json.dumps({'sample':dict(counts,running_runs=1),'fly_retained':0})
    with patch.object(act.time,'sleep') as sleep:
        rejected_wait(doc);assert not sleep.called
    co.admin.return_value=busy
    with patch.object(act.time,'monotonic',side_effect=[0,21]),patch.object(act.time,'sleep') as sleep:
        rejected_wait(doc);assert not sleep.called
    rejected_wait({'evidence':{}})
    cp={'count':8,'fingerprint':'a'*32};fly={'count':1,'fingerprint':'b'*64}
    co.admin.return_value=json.dumps(fly)
    with patch.object(act,'checkpoint',return_value=cp):
        before=act.routine_checkpoint(co,doc)
        assert before==dict(cp,fly=fly)
        co.admin.return_value=json.dumps(dict(fly,fingerprint='c'*64))
        assert act.routine_checkpoint(co,doc)!=before
        assert act.routine_checkpoint(co,{'evidence':{}})==cp
    proof={'workloads':counts,**{area:dict.fromkeys(keys,0) for area,keys in app.INGRESS_REVIEW_COUNTS.items()}}
    assert app.ingress_review_blockers(proof)=={'inflight_fly':1}
    proof['fly']['retained_machine_pending']=1
    assert not app.ingress_review_blockers(proof)
    proof['payments']['checkout_without_session']=1
    assert app.ingress_review_blockers(proof)=={'checkout_without_session':1}
    print('ROUTINE_FLY_RETENTION_SELF_TEST=PASS (same snapshot, lease/receipt predicate, other work blockers, legacy strictness, journal fingerprint drift; mocked DB)')


def ingress_auto_review_selftest():
    fly_retention_selftest()
    import application_update as app,unittest.mock as mock
    from copy import deepcopy
    proof={'database':{'ledger_sha256':'1'*64,'applied':1},'workloads':dict.fromkeys(app.INGRESS_REVIEW_WORKLOADS,0),**{k:dict.fromkeys(v,0) for k,v in app.INGRESS_REVIEW_COUNTS.items()}}
    a={'container_id':'a'*64,'image_id':'sha256:'+'b'*64,'restart_count':0,'enrolled':True,'admission':{'status':'open','inFlight':1,'uncertain':True,'drained':False},'prepare_gate_ready':False}
    d={'container_id':a['container_id'],'image_id':a['image_id'],'historical_outcome':'unknown','retirement_authorized':False,'samples':[{'fd_set_stable':True,'admission_before':a['admission'],'admission_after':a['admission']} for _ in range(3)]}
    e={'schema':1,'stage_sha256':'c'*64,'baseline_revision':'d'*40,'observed_at':now(),'upstream':{'admission':a,'diagnostics':d,'history':[]},'database_proof':proof,'historical_outcome':'unknown','external_provider_outcomes_verified':False}
    r={'schema':1,'container_id':a['container_id'],'image_id':a['image_id'],'restart_count':0,'incident_reference':'fixture-incident','reviewed_by':'fixture-admin','historical_outcome':'unknown','disposition':'retire-transport-only-preserve-unknown-no-replay','authority_evidence':app.ingress_review_references(e)}
    request={'stage_sha256':e['stage_sha256'],'review':r,'auto_evidence':e}
    assert app.validate_auto_ingress_evidence(request)==e
    d['samples'][0]['fd_set_stable']=False
    r['authority_evidence']=app.ingress_review_references(e)
    assert app.validate_auto_ingress_evidence(request)==e
    assert ingress_review_marker(b'X=1\n','X')==1
    def rejected(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('unsafe review accepted')
    bad=deepcopy(request);bad['auto_evidence']['upstream']['diagnostics']['samples'][0]['fd_set_stable']='false';bad['review']['authority_evidence']=app.ingress_review_references(bad['auto_evidence']);rejected(lambda:app.validate_auto_ingress_evidence(bad))
    for marker in (b'X=1\nX=2\n',b'Y=1\n'):rejected(lambda:ingress_review_marker(marker,'X'))
    for area,k in [('workloads','running_runs'),('payments','checkout_without_session'),('payments','builder_subscription_webhooks_unprocessed'),('uploads','managed_uncommitted'),('uploads','multipart_active'),('provider','held_reservations')]:
        bad=deepcopy(request);bad['auto_evidence']['database_proof'][area][k]=1;bad['review']['authority_evidence']=app.ingress_review_references(bad['auto_evidence']);rejected(lambda:app.validate_auto_ingress_evidence(bad))
    for field,value in [('external_provider_outcomes_verified',True),('observed_at','2000-01-01T00:00:00+00:00')]:
        bad=deepcopy(request);bad['auto_evidence'][field]=value;bad['review']['authority_evidence']=app.ingress_review_references(bad['auto_evidence']);rejected(lambda:app.validate_auto_ingress_evidence(bad))
    bad=deepcopy(request);bad['review']['authority_evidence']['payments']='fake-ref';rejected(lambda:app.validate_auto_ingress_evidence(bad))
    sql=app.ingress_review_sql();assert sql.startswith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;') and sql.endswith('ROLLBACK;')
    snapshot={'ledger':[{'name':'migration_1','sha':'1'*64,'state':'applied'}],**{k:v for k,v in proof.items() if k!='database'}}
    assert app.ingress_review_database_proof(snapshot)['database']['applied']==1
    bad=deepcopy(snapshot);bad['uploads'].pop('multipart_active');rejected(lambda:app.ingress_review_database_proof(bad))
    # Verify exact command source is executable and uses the existing status transport.
    with mock.patch(__name__+'.status_ssh',return_value=('INGRESS_AUTO_REVIEW_DATABASE='+json.dumps(proof)).encode()) as dispatch:
        assert ingress_review_database_local(manifest(HERE/'release-v1.json'),{'migration_1':'1'*64})==proof
        words=shlex.split(dispatch.call_args.args[2]);compile(words[5],'<review>','exec');assert dispatch.call_args.kwargs=={'capture':True}
        sql_lines=[json.dumps({'db':'zoeskoul','major':17,'system_id':words[7],'primary':True}),'on',json.dumps(snapshot['ledger']),*(json.dumps(snapshot[k]) for k in ('workloads',*app.INGRESS_REVIEW_COUNTS))]
        with mock.patch('os.geteuid',return_value=0),mock.patch('socket.gethostname',return_value=words[6]),mock.patch('subprocess.check_output',return_value='\n'.join(sql_lines)),mock.patch.object(sys,'argv',['-c',*words[6:]]),contextlib.redirect_stdout(io.StringIO()) as captured:
            exec(compile(words[5],'<review>','exec'),{})
        assert ingress_review_marker(captured.getvalue().encode(),'INGRESS_AUTO_REVIEW_DATABASE')==app.ingress_review_database_proof(snapshot)
    with tempfile.TemporaryDirectory() as tmp:
        path=P(tmp);atomic(path/'evidence.json',e);(path/'evidence.sha256').write_text(sha((path/'evidence.json').read_bytes())+'  evidence.json\n')
        with mock.patch('builtins.open',side_effect=lambda name,*args,**kw:io.StringIO('NO\n') if name=='/dev/tty' else __import__('io').open(name,*args,**kw)):
            rejected(lambda:ingress_review_confirm(request,path))
        assert not (path/'approved-request.json').exists()
        with mock.patch('builtins.open',side_effect=lambda name,*args,**kw:io.StringIO('RETIRE-TRANSPORT-ONLY\n') if name=='/dev/tty' else __import__('io').open(name,*args,**kw)):
            ingress_review_confirm(request,path)
        assert read(path/'approved-request.json')==request and (path/'manifest.sha256').is_file()
    print('INGRESS_AUTO_REVIEW_SELF_TEST=PASS (read-only source, exact counts, blockers, hash/expiry, single approval and denial; mocked hosts)')


def main():
    if sys.argv[1:2]==['hosting-transition']:
        import hosting_transition
        return hosting_transition.main(sys.modules[__name__],sys.argv[2:])
    if sys.argv[1:2]==['hosting-companions']:
        import hosting_companions
        return hosting_companions.main(sys.modules[__name__],sys.argv[2:])
    if sys.argv[1:2]==['platform']:
        import platform_release
        return platform_release.cli(sys.argv[2:])
    if sys.argv[1:2]==['storage']:
        import storage_release
        return storage_release.main(sys.modules[__name__],sys.argv[2:])
    if sys.argv[1:2]==['mail']:
        import mail_release
        return mail_release.main(sys.modules[__name__],sys.argv[2:])
    if sys.argv[1:2]==['ingress-retire']:
        import application_update as app
        parser=argparse.ArgumentParser(prog='deploy.sh ingress-retire')
        parser.add_argument('manifest',type=P);parser.add_argument('--release-sha',required=True);parser.add_argument('--app-image',required=True);parser.add_argument('--runtime-policy',required=True,type=P);parser.add_argument('--migration-plan',type=P);parser.add_argument('--web-stage-sha',required=True);group=parser.add_mutually_exclusive_group(required=True);group.add_argument('--review-file',type=P);group.add_argument('--auto-review',action='store_true');parser.add_argument('--baseline-revision');parser.add_argument('--reviewer');parser.add_argument('--review-only',action='store_true');parser.add_argument('--confirm-historical-transport-retirement',action='store_true');parser.add_argument('--accept-no-auto-rollback',action='store_true')
        n=parser.parse_args(sys.argv[2:]);require((n.auto_review and n.baseline_revision is not None) or (not n.auto_review and n.baseline_revision is None and n.reviewer is None and not n.review_only),'INGRESS_AUTO_REVIEW_ARGUMENT_SCOPE');require((n.review_only and not n.confirm_historical_transport_retirement and not n.accept_no_auto_rollback) or (not n.review_only and n.confirm_historical_transport_retirement and n.accept_no_auto_rollback),'INGRESS_RETIREMENT_EXPLICIT_APPROVAL_REQUIRED')
        def document(path,limit):
            require(path.is_file() and not path.is_symlink() and path.stat().st_size<=limit,'INGRESS_RETIREMENT_INPUT_FILE');return read(path)
        policy=document(n.runtime_policy,4096);migration=document(n.migration_plan,65536) if n.migration_plan else None
        cfg=app.stage_arguments(n.release_sha,n.app_image,None,migration,policy);m=manifest(n.manifest.resolve())
        if n.auto_review:
            import getpass
            require(app.HEX.fullmatch(n.web_stage_sha) and set(policy) in ({'ingress_signer_image'},{'ingress_signer_image','ingress_maintenance_progress'}),'INGRESS_AUTO_REVIEW_SCOPE')
            reviewer=n.reviewer or getpass.getuser()
            parent=P.home()/'.local/state/zoebuild-deploy/ingress-reviews';parent.mkdir(parents=True,mode=0o700,exist_ok=True)
            d=P(tempfile.mkdtemp(prefix='review-',dir=parent));print('INGRESS_AUTO_REVIEW_EVIDENCE_DIRECTORY='+str(d),flush=True)
            request=ingress_review_request(m,cfg,n.web_stage_sha,n.baseline_revision,reviewer,d)
            if n.review_only:print('INGRESS_AUTO_REVIEW_ONLY=PASS PRODUCTION_MUTATED=NO',flush=True);return
            ingress_review_confirm(request,d)
        else:request={'stage_sha256':n.web_stage_sha,'review':document(n.review_file,8192)}
        app.validate_ingress_retirement(cfg,request)
        try:app.stage_local(sys.modules[__name__],m,n.release_sha,n.app_image,None,migrations=migration,policy=policy,retirement=request)
        except Exception:
            if n.auto_review:
                print('INGRESS_AUTO_REVIEW_RETIREMENT_NOT_CONFIRMED=YES NO_AUTOMATIC_RETRY=YES',flush=True)
                with contextlib.suppress(Exception):ingress_status_local(m)
            raise
        if n.auto_review:ingress_status_local(m)
        return
    if sys.argv[1:2]==['v1-release-plan']:
        import v1_release_plan
        v1_release_plan.main(sys.modules[__name__],sys.argv[2:]);return
    if sys.argv[1:2]==['legacy-subscription-review']:
        parser=argparse.ArgumentParser(prog='deploy.sh legacy-subscription-review')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--email',required=True)
        n=parser.parse_args(sys.argv[2:]);catalog.billing_account_sql(n.email)
        m=manifest(n.manifest.resolve());args=('legacy-subscription-review',m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],n.email)
        status_ssh(m,'web','sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'catalog.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['billing-account-status']:
        parser=argparse.ArgumentParser(prog='deploy.sh billing-account-status')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--email',required=True)
        n=parser.parse_args(sys.argv[2:]);catalog.billing_account_sql(n.email)
        m=manifest(n.manifest.resolve());args=('billing-account-status',m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],n.email)
        status_ssh(m,'web','sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'catalog.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['runtime-outcome-status']:
        import runtime_outcome_status as outcome
        parser=argparse.ArgumentParser(prog='deploy.sh runtime-outcome-status')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--since',required=True);parser.add_argument('--until',required=True);parser.add_argument('--attempt',required=True)
        n=parser.parse_args(sys.argv[2:]);outcome.window(n.since,n.until)
        require(re.fullmatch(outcome.UUID,n.attempt),'RUNTIME_OUTCOME_ATTEMPT_FORMAT')
        m=manifest(n.manifest.resolve());args=(m['HOSTS']['infra'][1],n.since,n.until,n.attempt)
        status_ssh(m,'infra','sudo /usr/bin/python3 -I -B -c '+shlex.quote((HERE/'runtime_outcome_status.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['credit-price-discovery']:
        parser=argparse.ArgumentParser(prog='deploy.sh credit-price-discovery')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--product',default='')
        parser.add_argument('--self-test',action='store_true')
        n=parser.parse_args(sys.argv[2:])
        require(not n.product or re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',n.product),'CREDIT_REVIEW_PRODUCT_FORMAT')
        if n.self_test:
            require(not n.product,'CREDIT_DISCOVERY_SELF_TEST_SCOPE')
            catalog.credit_price_discovery_selftest();return
        m=manifest(n.manifest.resolve());args=('credit-price-discovery',m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],n.product)
        status_ssh(m,'web','sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'catalog.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['credit-funding-preflight']:
        parser=argparse.ArgumentParser(prog='deploy.sh credit-funding-preflight')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--product',required=True)
        n=parser.parse_args(sys.argv[2:]);require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',n.product),'LIVE_CREDIT_PRODUCT_FORMAT')
        m=manifest(n.manifest.resolve());args=('credit-funding-preflight',m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],n.product)
        status_ssh(m,'web','sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'catalog.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['credit-price-review']:
        parser=argparse.ArgumentParser(prog='deploy.sh credit-price-review')
        parser.add_argument('--manifest',type=P,default=HERE/'release-v1.json')
        parser.add_argument('--product',required=True);parser.add_argument('--price',required=True);parser.add_argument('--amount-cents',required=True,type=int)
        n=parser.parse_args(sys.argv[2:]);require(re.fullmatch(r'prod_[A-Za-z0-9_]{1,150}',n.product) and re.fullmatch(r'price_[A-Za-z0-9_]{1,150}',n.price) and 500<=n.amount_cents<=50000,'CREDIT_REVIEW_ARGUMENTS')
        m=manifest(n.manifest.resolve());args=('credit-price-review',m['HOSTS']['web'][1],m['PLATFORM_SYSTEM_ID'],n.product,n.price,str(n.amount_cents))
        ssh(m,'web','sudo /usr/bin/python3 -B -c '+shlex.quote((HERE/'catalog.py').read_text())+' '+' '.join(shlex.quote(v) for v in args));return
    if sys.argv[1:2]==['maintenance-manifest']:
        parser=argparse.ArgumentParser(prog='deploy.sh maintenance-manifest')
        parser.add_argument('manifest',type=P);parser.add_argument('output',type=P)
        n=parser.parse_args(sys.argv[2:])
        source=HERE.parents[2]/'web'/'docker-compose.yml'
        require(source.is_file() and not source.is_symlink(),'SHARED_WEB_MAINTENANCE_SOURCE')
        result=c.maintenance_manifest_transition(manifest(n.manifest.resolve()),source.read_bytes())
        # Never overwrite the accepted original manifest or another file.
        with n.output.open('x',encoding='utf8') as f:json.dump(result,f,sort_keys=True,indent=2);f.write('\n')
        print('MAINTENANCE_MANIFEST_PREPARED='+str(n.output),flush=True)
        print('PRODUCTION_MUTATED=NO ACTIVATION_AUTHORIZED=NO',flush=True);return
    if sys.argv[1:2]==['operator-auth']:
        a=argparse.ArgumentParser(prog='deploy.sh operator-auth')
        a.add_argument('operation',choices=('begin','status','end','configure','remove'))
        a.add_argument('manifest',type=P)
        a.add_argument('--confirm-shared-sudo-window',action='store_true')
        n=a.parse_args(sys.argv[2:])
        require(n.confirm_shared_sudo_window==(n.operation in ('configure','remove')),'OPERATOR_POLICY_EXPLICIT_CONFIRMATION_REQUIRED')
        require(n.operation not in ('configure','remove') or operator_sudo_mode() in ('auto','interactive'),'OPERATOR_POLICY_INTERACTIVE_SUDO_REQUIRED')
        operator_auth(manifest(n.manifest.resolve()),n.operation);return
    a=argparse.ArgumentParser();a.add_argument('action',choices=['prepare','resume','status','logs','deploy','activate','rollback','catalog-status','baseline-status','baseline-status-self-test','ingress-status','ingress-status-self-test','transport-self-test','cleanup','activation-plan','migration-rehearsal','rehearsal-status','migration-authority','repair-migration-guard-owner','coordinator-enroll','coordinator-peer-status','coordinator-revoke','cutover-retry','cutover-status','cutover-lifecycle-rehearsal','cutover-recover-unsubmitted','cutover-recover-pre-migration','cutover-recovery-status','update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile','update-media-status','update-media-provision','application-update-prepare','application-update-activate','application-update-status','migration-key-configure','migration-key-status','initial-journal-apply','initial-journal-status','self-test','_install','_run','_status','_logs']);a.add_argument('args',nargs='*');a.add_argument('--dry-run',action='store_true');a.add_argument('--replace-unsubmitted',metavar='OLD_RUN_ID');a.add_argument('--plan-sha');a.add_argument('--web-plan-sha');a.add_argument('--infra-plan-sha');a.add_argument('--release-sha');a.add_argument('--app-image');a.add_argument('--runner-image');a.add_argument('--web-stage-sha');a.add_argument('--infra-stage-sha');a.add_argument('--web-prepare-sha');a.add_argument('--infra-prepare-sha');a.add_argument('--coordinator-sha');a.add_argument('--confirm-maintenance',action='store_true');a.add_argument('--accept-no-auto-rollback',action='store_true');a.add_argument('--detach',action='store_true',help='submit routine update without foreground monitoring');a.add_argument('--wait-timeout',type=int,help='routine monitor deadline in seconds (default 3900)');a.add_argument('--migration-plan',help='reviewed append-only platform migration JSON');a.add_argument('--runtime-policy',help='reviewed non-secret application runtime policy JSON');a.add_argument('--hosting-plan',help='reviewed admission-only hosting controller plan JSON');a.add_argument('--confirm-platform-migrations',action='store_true');a.add_argument('--confirm-live-credit-funding',action='store_true');a.add_argument('--confirm-custom-domains',action='store_true');a.add_argument('--media-secret-file');a.add_argument('--media-secret-kind',choices=('r2','gemini','publish','custom-domain','database-browser','cloudflare-preview','cloudflare-pages-token'));a.add_argument('--runtime-run-id');a.add_argument('--confirm-runtime-reconciliation',action='store_true');a.add_argument('--generation-project-id');a.add_argument('--strict-platform-retention',choices=('web','infra'));a.add_argument('--platform-pairs');a.add_argument('--platform-plan-sha');n=a.parse_args();require(n.generation_project_id is None or n.action=='update-generation-status' and re.fullmatch('[A-Za-z0-9_-]{1,48}',n.generation_project_id),'GENERATION_PROJECT_ARGUMENT_SCOPE');require((n.runtime_run_id is not None)==n.confirm_runtime_reconciliation==(n.action=='update-runtime-reconcile') and (n.runtime_run_id is None or RUNTIME_ID.fullmatch(n.runtime_run_id)),'RUNTIME_RECOVERY_EXPLICIT_SCOPE');require((n.media_secret_file is not None)==(n.action=='update-media-provision' and n.media_secret_kind!='database-browser') and (n.action!='update-media-provision' or len(n.args)==1),'MEDIA_PROVISION_ARGUMENT_SCOPE');require(n.media_secret_kind is None or n.action=='update-media-provision','MEDIA_SECRET_KIND_SCOPE');require(not n.detach or n.action in ('update-activate','update-rollback'),'DETACH_ONLY_FOR_ROUTINE_SUBMISSION');require(n.wait_timeout is None or (n.action in ('update-activate','update-rollback','update-wait') and not n.detach and 1<=n.wait_timeout<=7200),'WAIT_TIMEOUT_SCOPE');require(n.confirm_maintenance==(n.action in ('deploy','cutover-retry','application-update-activate','migration-key-configure','initial-journal-apply','update-activate','update-rollback')) and n.accept_no_auto_rollback==(n.action in ('deploy','cutover-retry','application-update-activate','migration-key-configure','initial-journal-apply','update-activate','update-rollback')),'EXPLICIT_MAINTENANCE_AND_NO_AUTO_ROLLBACK_AUTHORIZATION_REQUIRED_FOR_DEPLOY_OR_RETRY_ONLY');require((n.web_plan_sha is not None)==(n.infra_plan_sha is not None)==(n.action in ('coordinator-enroll','coordinator-peer-status','coordinator-revoke','deploy','cutover-retry','cutover-status','cutover-lifecycle-rehearsal','cutover-recover-unsubmitted','cutover-recover-pre-migration','cutover-recovery-status','application-update-prepare','application-update-activate','application-update-status','migration-key-configure','migration-key-status','initial-journal-apply','initial-journal-status')),'COORDINATOR_PLAN_HASHES_REQUIRED');require((n.plan_sha is not None)==(n.action in ('migration-rehearsal','rehearsal-status','migration-authority','repair-migration-guard-owner','application-update-activate','application-update-status','migration-key-configure','migration-key-status','initial-journal-apply','initial-journal-status')),'PLAN_SHA_REQUIRED_FOR_REHEARSAL_OR_AUTHORITY_ONLY');require(not n.dry_run or n.action=='cleanup','DRY_RUN_ONLY_FOR_CLEANUP');require(not n.replace_unsubmitted or n.action=='prepare','REPLACE_UNSUBMITTED_ONLY_FOR_PREPARE')
    require(n.strict_platform_retention is not None or (n.platform_pairs is None and n.platform_plan_sha is None),'PLATFORM_RETENTION_ARGUMENT_SCOPE')
    if n.strict_platform_retention:
        require(n.action=='cleanup' and len(n.args)<=1 and ((n.dry_run and n.platform_plan_sha is None) or (not n.dry_run and isinstance(n.platform_plan_sha,str) and re.fullmatch('[a-f0-9]{64}',n.platform_plan_sha))), 'PLATFORM_RETENTION_EXPLICIT_PLAN_REQUIRED')
        require(not any((n.release_sha,n.app_image,n.runner_image,n.runtime_policy,n.hosting_plan,n.migration_plan,n.confirm_platform_migrations,n.confirm_live_credit_funding,n.confirm_custom_domains)), 'PLATFORM_RETENTION_ARGUMENT_SCOPE')
        pairs={}
        if n.platform_pairs:
            path=P(n.platform_pairs);require(path.is_file() and not path.is_symlink() and path.stat().st_size<=32768,'PLATFORM_PAIR_FILE');pairs=json.loads(path.read_bytes())
        m=manifest(P(n.args[0]).resolve() if n.args else HERE/'release-v1.json')
        role=n.strict_platform_retention;accepted=[]
        if role=='infra':
            accepted,_=retention_host(m,'web','proof',{'kind':'strict-platform-v1','role':'web','plan_sha256':None,'pairs':{}},[])
        _,status=retention_host(m,role,'plan' if n.dry_run else 'apply',{'kind':'strict-platform-v1','role':role,'plan_sha256':n.platform_plan_sha,'pairs':pairs},accepted)
        require(status=='PASS','STRICT_PLATFORM_RETENTION_DEFERRED')
        return
    migration_actions=('update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile')
    require(n.migration_plan is None or n.action in migration_actions and n.app_image is not None and n.runner_image is None,'MIGRATION_PLAN_COMMAND_SCOPE')
    require(n.confirm_platform_migrations==(n.action=='update-activate' and n.migration_plan is not None),'EXPLICIT_PLATFORM_MIGRATION_CONFIRMATION_REQUIRED_FOR_ACTIVATION_ONLY')
    runtime_policy=None
    if n.runtime_policy is not None:
        require(n.action in ('update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile') and n.app_image is not None,'RUNTIME_POLICY_COMMAND_SCOPE')
        import activation
        p=P(n.runtime_policy);require(p.is_file() and not p.is_symlink() and p.stat().st_size<=activation.REDIRECT_REFRESH_POLICY_BYTES,'RUNTIME_POLICY_FILE')
        runtime_policy=activation.reviewed_policy_size(read(p),p.stat().st_size)
    require_live_credit_confirmation(n.action,runtime_policy,n.confirm_live_credit_funding)
    require_custom_domain_confirmation(n.action,runtime_policy,n.confirm_custom_domains)
    hosting_plan=None
    if n.hosting_plan is not None:
        require(n.action in ('update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile') and n.app_image is not None and n.runner_image is None,'HOSTING_PLAN_COMMAND_SCOPE')
        p=P(n.hosting_plan);require(p.is_file() and not p.is_symlink() and p.stat().st_size<=4096,'HOSTING_PLAN_FILE')
        import application_update as app
        hosting_plan=app.reviewed_hosting_plan(read(p))
    migration_plan=None
    if n.migration_plan is not None:
        p=P(n.migration_plan);require(p.is_file() and not p.is_symlink() and p.stat().st_size<=65536,'MIGRATION_PLAN_FILE');migration_plan=read(p)
        import application_update as app
        app.stage_arguments(n.release_sha,n.app_image,n.runner_image,migration_plan,runtime_policy,hosting_plan)
    update_actions=('update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile','update-media-status','application-update-prepare','application-update-activate','application-update-status')
    if n.action in update_actions:
        require(len(n.args)==1 and n.release_sha is not None,'EXPLICIT_BASELINE_MANIFEST_AND_RELEASE_SHA_REQUIRED')
        if n.action in ('update-stage','update-prepare','update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile'):require(n.app_image is not None or n.runner_image is not None,'UPDATE_IMAGE_REQUIRED')
        elif n.action=='update-media-status':require(n.app_image is not None and n.runner_image is None,'MEDIA_STATUS_APP_IMAGE_ONLY')
        else:require(n.app_image is not None and n.runner_image is None,'APPLICATION_UPDATE_APP_IMAGE_ONLY')
    else:require(n.release_sha is None and n.app_image is None and n.runner_image is None,'RELEASE_IMAGE_ARGUMENTS_ONLY_FOR_UPDATE')
    if n.action=='update-prepare':
        import application_update as update
        update.validate_stage_pins(update.stage_arguments(n.release_sha,n.app_image,n.runner_image,migration_plan,runtime_policy,hosting_plan),{'web':n.web_stage_sha,'infra':n.infra_stage_sha})
    else:require(n.web_stage_sha is None and n.infra_stage_sha is None,'STAGE_PINS_ONLY_FOR_UPDATE_PREPARE')
    if n.action in ('update-bind','update-peer-status','update-peer-revoke','update-activate','update-status','update-rollback','update-wait','update-executor-status','update-generation-status','update-runtime-reconcile'):
        import application_update as app,application_update_activation as act
        act.routine_scope({},app.stage_arguments(n.release_sha,n.app_image,n.runner_image,migration_plan,runtime_policy,hosting_plan),{'web':n.web_prepare_sha,'infra':n.infra_prepare_sha},'0'*64 if n.action=='update-bind' else n.coordinator_sha)
        require(n.coordinator_sha is None if n.action=='update-bind' else n.coordinator_sha is not None,'ROUTINE_COORDINATOR_PIN_SCOPE')
    else:require(n.web_prepare_sha is None and n.infra_prepare_sha is None and n.coordinator_sha is None,'PREPARE_PINS_ONLY_FOR_ROUTINE_BINDING')
    if n.action=='transport-self-test':
        require(not n.args,'TRANSPORT_SELF_TEST_ARGUMENT_SCOPE');transport_selftest()
    elif n.action=='baseline-status-self-test':
        require(not n.args,'BASELINE_SELF_TEST_ARGUMENT_SCOPE')
        import baseline_inventory;baseline_inventory.selftest()
    elif n.action=='ingress-status-self-test':
        require(not n.args,'INGRESS_STATUS_SELF_TEST_ARGUMENT_SCOPE')
        import activation
        activation.ingress_selftest();activation.ingress_status_selftest();ingress_status_dispatch_selftest();ingress_auto_review_selftest()
    elif n.action=='ingress-status':
        require(len(n.args)==1,'INGRESS_STATUS_MANIFEST_REQUIRED')
        local(n.action,P(n.args[0]).resolve())
    elif n.action=='baseline-status':
        require(len(n.args)==1,'BASELINE_MANIFEST_REQUIRED')
        local(n.action,P(n.args[0]).resolve())
    elif n.action=='self-test':selftest()
    elif n.action=='_install':install(*n.args)
    elif n.action=='_run':host_run(*n.args)
    elif n.action in ('_status','_logs'):status(*n.args,logs=n.action=='_logs')
    else:local(n.action,P(n.args[0]).resolve() if n.args else HERE/'release-v1.json',n.dry_run,n.replace_unsubmitted,n.plan_sha,n.web_plan_sha,n.infra_plan_sha,n.confirm_maintenance,n.accept_no_auto_rollback,n.release_sha,n.app_image,n.runner_image,n.web_stage_sha,n.infra_stage_sha,n.web_prepare_sha,n.infra_prepare_sha,n.coordinator_sha,n.detach,n.wait_timeout if n.wait_timeout is not None else 3900,n.media_secret_file,n.runtime_run_id,n.media_secret_kind or "r2",migration_plan,n.generation_project_id,runtime_policy,hosting_plan,confirm_live_credit_funding=n.confirm_live_credit_funding,confirm_custom_domains=n.confirm_custom_domains)
if __name__=='__main__':
    try:main()
    except (RuntimeError,subprocess.SubprocessError,OSError,ValueError,KeyError,TypeError,IndexError) as e:
        print('DEPLOY_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
