#!/usr/bin/env python3
"""Release-scoped coordinator transport. No application credential is used.
The initial endpoint authorizes only a prepared-state challenge. Mutating RPCs
must be installed separately by the operator, not supplied by the peer.
"""
import base64, datetime, fcntl, hashlib, json, os, pathlib, pwd, re, secrets, shlex, socket, stat, subprocess, sys, tempfile
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
HEX=re.compile(r'[a-f0-9]{64}')
USER='deploy'

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def canonical(obj):return json.dumps(obj,sort_keys=True,separators=(',',':')).encode()
def read(path):return json.loads(path.read_text())
def check_path(p,directory=False,owners=(0,),private=True):
    s=p.lstat();need(not p.is_symlink() and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)) and s.st_uid in owners and not s.st_mode&(0o077 if private else 0o022),'PEER_UNSAFE_PATH:'+p.name)
    return s

def sync_dir(p):
    fd=os.open(p,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def atomic_bytes(p,raw,mode=0o600,uid=0,gid=0,expected=None):
    if expected is not None:
        need(p.is_file() and not p.is_symlink() and sha(p.read_bytes())==expected,'PEER_FILE_DRIFT:'+p.name)
    elif os.path.lexists(p):raise RuntimeError('PEER_FILE_EXISTS:'+p.name)
    fd,tmp=tempfile.mkstemp(prefix='.zb-peer-',dir=p.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchown(f.fileno(),uid,gid);os.fchmod(f.fileno(),mode);f.write(raw);f.flush();os.fsync(f.fileno())
        if expected is not None:need(not p.is_symlink() and sha(p.read_bytes())==expected,'PEER_FILE_DRIFT:'+p.name)
        else:need(not os.path.lexists(p),'PEER_FILE_EXISTS:'+p.name)
        os.replace(tmp,p);sync_dir(p.parent)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def install_exact(p,raw,mode=0o600):
    if os.path.lexists(p):
        s=check_path(p,private=mode==0o600);need(stat.S_IMODE(s.st_mode)==mode and p.read_bytes()==raw,'PEER_INSTALLED_FILE_DRIFT:'+p.name)
    else:atomic_bytes(p,raw,mode)

def public_key(value):
    parts=value.strip().split();need(len(parts)>=2 and parts[0]=='ssh-ed25519','PEER_PUBLIC_KEY_TYPE')
    try:raw=base64.b64decode(parts[1],validate=True)
    except ValueError:raise RuntimeError('PEER_PUBLIC_KEY_ENCODING') from None
    # SSH wire format: string algorithm, string 32-byte Ed25519 key.
    need(len(raw)==51 and raw[:19]==b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20','PEER_PUBLIC_KEY_WIRE_FORMAT')
    need(base64.b64encode(raw).decode()==parts[1],'PEER_PUBLIC_KEY_CANONICAL')
    return 'ssh-ed25519 '+parts[1]

def scope(rid,mhash,web,infra):
    need(all(isinstance(x,str) and HEX.fullmatch(x) for x in (rid,mhash,web,infra)),'PEER_SCOPE_HASH')
    return {'run_id':rid,'manifest_sha256':mhash,'web_plan':web,'infra_plan':infra,'schema':1}

def prepared(s,role):
    need(os.geteuid()==0 and role in ('web','infra'),'PEER_ROOT_ROLE')
    rid=s['run_id'];d=BASE/'runs'/rid
    for p in (BASE,BASE/'runs',d):check_path(p,True)
    for name in ('release.json','state.json','package.sha256'):check_path(d/name)
    m=read(d/'release.json');need(sha((d/'release.json').read_bytes())==s['manifest_sha256'] and (d/'package.sha256').read_text().strip()==rid,'PEER_PREPARED_PACKAGE')
    need(socket.gethostname()==m['HOSTS'][role][1],'PEER_HOST_IDENTITY')
    state=read(d/'state.json');need(state.get('role')==role and state.get('status')=='prepared' and state.get('release')==m['SHA'] and state.get('run_id')==rid and state.get('current')=='activation-not-authorized' and state.get('phases') and all(x.get('status')=='passed' for x in state['phases'].values()),'PEER_PREPARATION_STATE')
    ph=s[role+'_plan'];p=d/('activation-plan-'+ph+'.json');check_path(p);plan=read(p)
    need(sha(canonical(plan))==ph and plan.get('prepared_run')==rid and plan.get('release')==m['SHA'] and plan.get('role')==role and plan.get('prepared_state_sha256')==sha((d/'state.json').read_bytes()) and plan.get('activation_authorized') is False,'PEER_ACTIVATION_PLAN')
    return d,m,plan

def directory(s,role,create=True):
    d,m,plan=prepared(s,role)
    p=d/'coordinator-peer'
    if not os.path.lexists(p):
        need(create,'PEER_NOT_ENROLLED');p.mkdir(mode=0o700);sync_dir(d)
    check_path(p,True);need(stat.S_IMODE(p.stat().st_mode)==0o700,'PEER_DIRECTORY_MODE')
    return p,m

def request(s,nonce):
    need(isinstance(nonce,str) and HEX.fullmatch(nonce),'PEER_NONCE')
    return {'operation':'prepared-proof','scope':s,'nonce':nonce}

def validate_request(doc,s):
    need(type(doc) is dict and set(doc)=={'operation','scope','nonce'} and doc['operation']=='prepared-proof' and doc['scope']==s,'PEER_REQUEST_SCOPE')
    need(type(doc['nonce']) is str and HEX.fullmatch(doc['nonce']),'PEER_NONCE')
    return doc['nonce']

def proof(s,m,nonce):return {'protocol':'zoebuild-deploy-peer-v1','scope':s,'host':m['HOSTS']['infra'][1],'release':m['SHA'],'status':'prepared','nonce':nonce,'mutation_authorized':False}

def validate_proof(doc,s,m,nonce):need(doc==proof(s,m,nonce),'PEER_RESPONSE_IDENTITY')

def authorized_line(key,address,endpoint,rid):
    import ipaddress
    need(str(ipaddress.IPv4Address(address))==address and HEX.fullmatch(rid),'PEER_FROM_ADDRESS')
    need(str(endpoint)==str(BASE/'runs'/rid/'coordinator-peer'/'endpoint.py'),'PEER_ENDPOINT_PATH')
    return f'from="{address}",restrict,command="/usr/bin/sudo -n /usr/bin/python3 -I -B {endpoint} endpoint" {public_key(key)} zoebuild-deploy-peer-{rid}\n'

def merge_key(old,line,key,rid):
    text=old.decode('utf-8');token=public_key(key).split()[1];comment='zoebuild-deploy-peer-'+rid
    found=[x for x in text.splitlines() if token in x.split() or comment in x.split()]
    if found:
        need(found==[line.rstrip('\n')],'PEER_EXISTING_KEY_CONFLICT');return old
    need('\x00' not in text,'PEER_AUTHORIZED_KEYS_INVALID')
    return (text+('' if not text or text.endswith('\n') else '\n')+line).encode()

def web_key(s,infra_host_key,directory_fn=directory):
    p,m=directory_fn(s,'web');install_exact(p/'scope.json',canonical(s)+b'\n')
    hostkey=public_key(infra_host_key);install_exact(p/'known_hosts',(m['HOSTS']['infra'][0]+' '+hostkey+'\n').encode())
    key=p/'identity';pub=p/'identity.pub'
    if not os.path.lexists(key):
        need(not os.path.lexists(pub),'PEER_PARTIAL_KEY')
        # Generate in a private temporary directory then publish the key pair.
        with tempfile.TemporaryDirectory(prefix='.key-',dir=p) as tmp:
            q=P(tmp)/'identity'
            subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-C','zoebuild-deploy-peer-'+s['run_id'],'-f',str(q)],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
            os.chmod(q,0o600);os.chmod(q.with_suffix('.pub'),0o600)
            os.replace(q,key);os.replace(q.with_suffix('.pub'),pub);sync_dir(p)
    check_path(key);need(stat.S_IMODE(key.stat().st_mode)==0o600,'PEER_PRIVATE_KEY_MODE')
    actual=public_key(subprocess.check_output(['/usr/bin/ssh-keygen','-y','-f',str(key)],text=True,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15))
    # A crash between the two renames can be recovered from the private key.
    if not os.path.lexists(pub):install_exact(pub,(actual+'\n').encode())
    check_path(pub);need(public_key(pub.read_text())==actual,'PEER_KEY_PAIR_MISMATCH')
    print('PEER_PUBLIC_KEY='+actual,flush=True)

def install_infra(s,key,source,directory_fn=directory):
    p,m=directory_fn(s,'infra');install_exact(p/'scope.json',canonical(s)+b'\n');endpoint=p/'endpoint.py';install_exact(endpoint,source);install_exact(p/'peer.pub',(public_key(key)+'\n').encode())
    # Existing operator account only; no general-purpose SSH or sudo grant.
    # The dedicated key is forced to the one root-owned endpoint with no arguments
    # beyond its fixed mode, with no PTY, forwarding, agent or user rc.
    u=pwd.getpwnam(USER);need(u.pw_uid!=0,'PEER_OPERATOR_ACCOUNT');home=P(u.pw_dir);check_path(home,True,(0,u.pw_uid),False)
    sshdir=home/'.ssh';check_path(sshdir,True,(0,u.pw_uid),False);auth=sshdir/'authorized_keys';st=check_path(auth,False,(0,u.pw_uid),False)
    addr=m['HOSTS']['web'][0]
    cfg=subprocess.check_output(['/usr/sbin/sshd','-T','-C',f'user={USER},host={addr},addr={addr}'],text=True,stderr=subprocess.DEVNULL,timeout=15)
    opts=dict(x.split(' ',1) for x in cfg.splitlines() if ' ' in x)
    need(opts.get('pubkeyauthentication')=='yes' and ('.ssh/authorized_keys' in opts.get('authorizedkeysfile','').split() or '%h/.ssh/authorized_keys' in opts.get('authorizedkeysfile','').split()),'PEER_SSHD_KEY_CONFIGURATION')
    line=authorized_line(key,addr,endpoint,s['run_id']);old=auth.read_bytes();new=merge_key(old,line,key,s['run_id'])
    # Root-only receipt preserves the exact pre-enrollment file bytes, not logs.
    backup=p/'authorized_keys.before'
    if not backup.exists():need(new!=old,'PEER_KEY_WITHOUT_BACKUP');install_exact(backup,old)
    else:check_path(backup);need(line.encode() not in backup.read_bytes(),'PEER_KEY_BACKUP_INVALID')
    sudo_dir=P('/etc/sudoers.d');check_path(sudo_dir,True,private=False)
    rule=sudo_dir/('zoebuild-deploy-peer-'+s['run_id'][:24])
    content=f'{USER} ALL=(root) NOPASSWD: /usr/bin/python3 -I -B {endpoint} endpoint\n'.encode()
    # visudo validates the exact drop-in before installation. No wildcard or SETENV.
    with tempfile.TemporaryDirectory(prefix='.sudo-check-',dir=p) as temp:
        candidate=P(temp)/'rule';candidate.write_bytes(content);os.chmod(candidate,0o440)
        subprocess.run(['/usr/sbin/visudo','-cf',str(candidate)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    subprocess.run(['/usr/sbin/visudo','-c'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    created=not os.path.lexists(rule)
    install_exact(rule,content,0o440)
    try:subprocess.run(['/usr/sbin/visudo','-c'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    except BaseException:
        if created and rule.read_bytes()==content:rule.unlink();sync_dir(sudo_dir)
        raise
    if new!=old:atomic_bytes(auth,new,stat.S_IMODE(st.st_mode),st.st_uid,st.st_gid,sha(old))
    need(merge_key(auth.read_bytes(),line,key,s['run_id'])==auth.read_bytes(),'PEER_KEY_POSTCONDITION')
    print('COORDINATOR_INFRA_RESTRICTED_KEY=INSTALLED',flush=True)

def revoke_key(old,line,key,rid):
    text=old.decode('utf-8');token=public_key(key).split()[1];comment='zoebuild-deploy-peer-'+rid
    found=[x for x in text.splitlines(keepends=True) if token in x.split() or comment in x.split()]
    if not found:return old
    need(found==[line],'PEER_REVOKE_KEY_CONFLICT')
    return text.replace(line,'',1).encode()

def revoke_infra(s,directory_fn=directory):
    p,m=directory_fn(s,'infra',False);check_path(p/'scope.json');need(read(p/'scope.json')==s,'PEER_SCOPE_DRIFT');check_path(p/'peer.pub')
    key=public_key((p/'peer.pub').read_text());endpoint=p/'endpoint.py';check_path(endpoint)
    u=pwd.getpwnam(USER);home=P(u.pw_dir);check_path(home,True,(0,u.pw_uid),False);check_path(home/'.ssh',True,(0,u.pw_uid),False);auth=home/'.ssh/authorized_keys';st=check_path(auth,False,(0,u.pw_uid),False)
    line=authorized_line(key,m['HOSTS']['web'][0],endpoint,s['run_id']);old=auth.read_bytes();new=revoke_key(old,line,key,s['run_id'])
    rule=P('/etc/sudoers.d')/('zoebuild-deploy-peer-'+s['run_id'][:24]);content=f'{USER} ALL=(root) NOPASSWD: /usr/bin/python3 -I -B {endpoint} endpoint\n'.encode()
    if os.path.lexists(rule):check_path(rule,private=False);need(rule.read_bytes()==content,'PEER_REVOKE_SUDO_RULE_DRIFT')
    if old!=new:atomic_bytes(auth,new,stat.S_IMODE(st.st_mode),st.st_uid,st.st_gid,sha(old))
    if os.path.lexists(rule):rule.unlink();sync_dir(rule.parent)
    subprocess.run(['/usr/sbin/visudo','-c'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=15)
    need(revoke_key(auth.read_bytes(),line,key,s['run_id'])==auth.read_bytes() and not os.path.lexists(rule),'PEER_REVOKE_POSTCONDITION')
    print('COORDINATOR_PEER_AUTHORIZATION_REVOKED=PASS',flush=True)

def endpoint():
    p=P(__file__).resolve().parent;check_path(p,True);check_path(p/'scope.json');s=read(p/'scope.json');need(s==scope(s['run_id'],s['manifest_sha256'],s['web_plan'],s['infra_plan']),'PEER_SCOPE_SCHEMA')
    need(p==BASE/'runs'/s['run_id']/'coordinator-peer','PEER_ENDPOINT_LOCATION')
    raw=sys.stdin.buffer.read(8193);need(len(raw)<=8192,'PEER_REQUEST_SIZE')
    nonce=validate_request(json.loads(raw),s);_,m,_=prepared(s,'infra')
    print(json.dumps(proof(s,m,nonce),sort_keys=True),flush=True)

def check_transport(s,directory_fn=directory,request_fn=request,validate_fn=validate_proof,timeout=30,report=True):
    p,m=directory_fn(s,'web',False);check_path(p/'scope.json');need(read(p/'scope.json')==s,'PEER_SCOPE_DRIFT');check_path(p/'identity');check_path(p/'known_hosts')
    nonce=secrets.token_hex(32);cmd=['/usr/bin/ssh','-F','/dev/null','-T','-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','HostKeyAlgorithms=ssh-ed25519','-o','UserKnownHostsFile='+str(p/'known_hosts'),'-o','GlobalKnownHostsFile=/dev/null','-o','ConnectTimeout=10','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-i',str(p/'identity'),USER+'@'+m['HOSTS']['infra'][0],'zoebuild-deploy-peer-v1']
    result=subprocess.run(cmd,input=canonical(request_fn(s,nonce))+b'\n',capture_output=True,timeout=timeout)
    need(result.returncode==0,'COORDINATOR_PEER_SSH_FAILED');need(len(result.stdout)<=8192,'PEER_RESPONSE_SIZE')
    doc=json.loads(result.stdout);validate_fn(doc,s,m,nonce)
    evidence=p/'last-proof.json';raw=canonical({'verified_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'proof':doc})+b'\n'
    if os.path.lexists(evidence):check_path(evidence);atomic_bytes(evidence,raw,expected=sha(evidence.read_bytes()))
    else:atomic_bytes(evidence,raw)
    if report:print('COORDINATOR_PEER_AUTHENTICATED=PASS',flush=True);print('COORDINATOR_PEER_PREPARED_PLAN=PASS',flush=True);print('COORDINATOR_PEER_MUTATION_AUTHORIZED=NO',flush=True)

def host(mode,rid,mhash,web,infra,extra='',source=b''):
    os.umask(0o077);s=scope(rid,mhash,web,infra)
    need(os.geteuid()==0,'PEER_ROOT_REQUIRED');check_path(BASE,True)
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise RuntimeError('HOST_DEPLOYMENT_ALREADY_RUNNING') from None
        if mode=='web-key':web_key(s,extra)
        elif mode=='infra-install':install_infra(s,extra,source)
        elif mode=='verify':check_transport(s)
        elif mode=='revoke':revoke_infra(s)
        else:raise RuntimeError('PEER_HOST_MODE')
    finally:os.close(fd)

def capture_public_key(m,command):
    args=['ssh','-o','StrictHostKeyChecking=yes','-tt',USER+'@'+m['HOSTS']['web'][0],command]
    output=bytearray()
    with open('/dev/tty','rb') as tty:
        proc=subprocess.Popen(args,stdin=tty,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
        while True:
            data=os.read(proc.stdout.fileno(),4096)
            if not data:break
            sys.stdout.buffer.write(data);sys.stdout.buffer.flush();output.extend(data)
            need(len(output)<=1048576,'PEER_ENROLLMENT_OUTPUT_LIMIT')
        need(proc.wait()==0,'PEER_WEB_KEY_SUBMISSION')
    keys=[x.split('=',1)[1] for x in output.decode(errors='replace').splitlines() if x.startswith('PEER_PUBLIC_KEY=')]
    need(len(keys)==1,'PEER_PUBLIC_KEY_MARKER');return public_key(keys[0])

def local(engine,m,receipt,web,infra,action):
    s=scope(receipt['run_id'],receipt['manifest_sha256'],web,infra);src=P(__file__).read_bytes();digest=sha(src)
    boot="import base64,hashlib,sys;raw=base64.b64decode(sys.argv[1],validate=True);assert hashlib.sha256(raw).hexdigest()==sys.argv[2];g={'__name__':'peer_bootstrap'};exec(compile(raw,'peer.py','exec'),g);g['host'](*sys.argv[3:],source=raw)"
    def command(mode,extra=''):
        return 'sudo /usr/bin/python3 -I -B -c '+shlex.quote(boot)+' '+' '.join(shlex.quote(v) for v in (base64.b64encode(src).decode(),digest,mode,s['run_id'],s['manifest_sha256'],web,infra,extra))
    if action=='coordinator-enroll':
        # The host public key is retrieved over the Mac's already authenticated,
        # strictly host-key-checked SSH connection. No trust-on-first-use keyscan.
        hk=public_key(engine.ssh(m,'infra','cat /etc/ssh/ssh_host_ed25519_key.pub',False))
        key=capture_public_key(m,command('web-key',hk));engine.ssh(m,'infra',command('infra-install',key))
    if action=='coordinator-revoke':engine.ssh(m,'infra',command('revoke'))
    else:engine.ssh(m,'web',command('verify'))
    print('PRODUCTION_ACTIVATION=NOT_PERFORMED',flush=True)

def selftest():
    import struct
    k='ssh-ed25519 '+base64.b64encode(struct.pack('>I',11)+b'ssh-ed25519'+struct.pack('>I',32)+b'x'*32).decode();assert public_key(k+' comment')==k
    s=scope('a'*64,'b'*64,'c'*64,'d'*64);n='e'*64;doc=request(s,n);assert validate_request(doc,s)==n
    def reject(fn):
        try:fn()
        except (RuntimeError,ValueError):return
        raise AssertionError('PEER_EXPECTED_REJECTION')
    for bad in (dict(doc,operation='execute'),dict(doc,nonce='bad'),dict(doc,scope=dict(s,infra_plan='f'*64)),dict(doc,command='id'),None):reject(lambda:validate_request(bad,s))
    m={'HOSTS':{'infra':['127.0.0.1','infra']},'SHA':'f'*40};p=proof(s,m,n);validate_proof(p,s,m,n);reject(lambda:validate_proof(dict(p,mutation_authorized=True),s,m,n));reject(lambda:validate_proof(dict(p,nonce='a'*64),s,m,n))
    line=authorized_line(k,'192.0.2.1',BASE/'runs'/s['run_id']/'coordinator-peer'/'endpoint.py',s['run_id']);old=b'# existing key\n';new=merge_key(old,line,k,s['run_id']);assert new==old+line.encode() and merge_key(new,line,k,s['run_id'])==new and revoke_key(new,line,k,s['run_id'])==old and revoke_key(old,line,k,s['run_id'])==old
    reject(lambda:merge_key(old+(k+' unrestricted\n').encode(),line,k,s['run_id']));reject(lambda:revoke_key(old+(k+' unrestricted\n').encode(),line,k,s['run_id']));reject(lambda:authorized_line(k,'192.0.2.1',P('/tmp/evil.py'),s['run_id']));reject(lambda:public_key('ssh-ed25519 AAAA'))
    print('COORDINATOR_PEER_SELF_TEST=PASS (scope, key format, forced command, replay challenge; no SSH access)')

if __name__=='__main__':
    try:
        need(sys.argv[1:]==['endpoint'],'PEER_ENDPOINT_MODE');endpoint()
    except (RuntimeError,ValueError,OSError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('COORDINATOR_PEER_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
