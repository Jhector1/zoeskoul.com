"""Trusted production DB sidecar and app mount. No general network or host Node.
Secret arrives on the restricted SSH stdin and is never written to a journal,
argument list, receipt or diagnostic. Docker retains the runtime-only app env.
"""
import hashlib, json, os, re, stat, tempfile, time
from pathlib import Path
from urllib.parse import urlencode
import publication_runtime as runtime_core, publication_state as state_io, production_runtime_grants as grants
from fenced_state import require

SOURCE=Path(__file__).resolve().parent
SIDE_LABEL=runtime_core.LABEL+'.db-relay'
DB_MOUNT='/run/zoe-app-db'
FRAME_MAGIC=b'ZBDB1\n'
CONTROLLER_ROOT='/opt/zoebuild-hosting-'
RELAY_CODE_FILES=('hosted_database_relay.mjs','standalonePostgresRelay.ts')

def _relay_dir_ok(st):return stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not(st.st_mode&0o022)
def _relay_file_ok(st):return stat.S_ISREG(st.st_mode) and st.st_uid==0 and not(st.st_mode&0o022)

def relay_code_snapshot(source):
    source=Path(source)
    st=source.lstat()
    require(source.is_absolute() and source.resolve()==source and _relay_dir_ok(st),'HOSTING_RELAY_CODE')
    snapshot={}
    for name in RELAY_CODE_FILES:
        p=source/name;f=p.lstat()
        require(p.resolve()==p and _relay_file_ok(f),'HOSTING_RELAY_CODE')
        snapshot[name]=p.read_bytes()
    return snapshot

def relay_source_compatible(source,current=None):
    """The current controller or an earlier immutable canonical controller
    directory whose relay files are byte-identical. Arbitrary host paths,
    writable/foreign directories and differing relay code remain rejected."""
    source=Path(source);current=SOURCE if current is None else Path(current)
    if source==current:return True
    pattern=re.escape(CONTROLLER_ROOT)+r'[a-f0-9]{16}'
    if not(re.fullmatch(pattern,str(source)) and re.fullmatch(pattern,str(current))):return False
    try:return relay_code_snapshot(source)==relay_code_snapshot(current)
    except (OSError,ValueError,RuntimeError):return False

def name(digest):return 'zoebuild-db-relay-'+digest[:24]

def read_handoff(stream,entry):
    raw=stream.readline(200001);require(len(raw)<=200000 and raw.endswith(b'\n'),'HOSTING_DB_HANDOFF_SIZE')
    x=runtime_core.unique_json(raw);require(isinstance(x,dict) and set(x)=={'resourceId','allocationId','clusterSystemId','database','username','password','host','port','caPem'},'HOSTING_DB_HANDOFF_SHAPE')
    require(all(isinstance(x[k],str) and grants.ID.fullmatch(x[k]) for k in ('resourceId',)) and isinstance(x['allocationId'],str) and re.fullmatch(r'[a-f0-9]{32}',x['allocationId']) and isinstance(x['clusterSystemId'],str) and re.fullmatch(r'\d{1,20}',x['clusterSystemId']),'HOSTING_DB_HANDOFF_IDENTITY')
    require(x['database']==grants.derive_database(entry['operation']['projectId'],x['allocationId']) and x['username']==x['database']+'_r' and isinstance(x['password'],str) and runtime_core.HEX.fullmatch(x['password']),'HOSTING_DB_HANDOFF_ROLE')
    import ipaddress
    host=ipaddress.IPv4Address(x['host']);require(str(host)==x['host'] and (str(host)=='127.0.0.1' or any(host in ipaddress.IPv4Network(net) for net in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))) and type(x['port']) is int and 0<x['port']<=65535 and isinstance(x['caPem'],str) and '-----BEGIN CERTIFICATE-----' in x['caPem'] and len(x['caPem'].encode())<=128*1024,'HOSTING_DB_HANDOFF_TRANSPORT')
    return x

def inspect(d,n):
    require(re.fullmatch(r'zoebuild-db-relay-[a-f0-9]{24}',n),'HOSTING_RELAY_NAME')
    names=runtime_core.command(d+['container','ls','-a','--filter','name=^/'+n+'$','--format','{{.Names}}']).stdout.decode().splitlines();require(names in ([],[n]),'HOSTING_RELAY_LIST')
    if not names:return None
    records=runtime_core.unique_json(runtime_core.command(d+['container','inspect',n]).stdout);require(isinstance(records,list) and len(records)==1 and records[0].get('Name')=='/'+n,'HOSTING_RELAY_INSPECT');return records[0]

def private_write(p,value):
    fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    with os.fdopen(fd,'w') as f:json.dump(value,f,separators=(',',':'));f.flush();os.fsync(f.fileno())

def mount(src,dst,readonly=True):
    require(src.is_absolute() and src.resolve(strict=True)==src and not re.search(r'[,\r\n]',str(src)),'HOSTING_DB_MOUNT_PATH')
    return ['--mount',f'type=bind,source={src},target={dst}'+(',readonly' if readonly else '')]

class DatabaseRuntime:
    def __init__(self,root,entry,handoff,d,image,image_id):
        self.root,self.entry,self.handoff,self.d,self.image,self.image_id=root,entry,handoff,d,image,image_id
        self.attempted=False
        self.digest=entry['operation']['target']['objectSha256'];self.name=name(self.digest)
        self.bridge=root/self.digest/'database-runtime';self.relay=self.bridge/'relay'
        self.url='postgresql://'+handoff['username']+':'+handoff['password']+'@localhost:5432/'+handoff['database']+'?'+urlencode({'host':DB_MOUNT+'/current','sslmode':'disable'})
    def binding(self):
        g=grants.read(self.root,self.entry)
        require(all(g[k]==self.handoff[k] for k in ('resourceId','allocationId','clusterSystemId','database')),'HOSTING_DB_GRANT_BINDING')
        return grants.source_binding(g)
    def metadata(self):
        return {'database':self.handoff['database'],'resourceId':self.handoff['resourceId'],'allocationId':self.handoff['allocationId'],'clusterSystemId':self.handoff['clusterSystemId'],'relay':self.name,'urlSha256':hashlib.sha256(self.url.encode()).hexdigest()}
    def wait_binding(self):
        deadline=time.monotonic()+15
        while time.monotonic()<deadline:
            try:return self.binding()
            except (FileNotFoundError,ValueError,RuntimeError):time.sleep(.25)
        raise RuntimeError('HOSTING_RUNTIME_GRANT_UNAVAILABLE')
    def start(self):
        binding=self.wait_binding();require(inspect(self.d,self.name) is None,'HOSTING_RELAY_EXISTS')
        self.attempted=True
        self.bridge.mkdir(mode=0o700);self.relay.mkdir(mode=0o750);os.chmod(self.relay,0o750)
        (self.bridge/'.zb-db-upstream').mkdir(mode=0o700)
        upstream=Path.home()/'.zb-db-upstream';s=upstream.lstat();sock=upstream/'postgres.sock';ss=sock.lstat()
        require(upstream.resolve()==upstream and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and s.st_gid==os.getgid() and stat.S_IMODE(s.st_mode)==0o700 and stat.S_ISSOCK(ss.st_mode) and ss.st_uid==os.getuid() and ss.st_gid==os.getgid() and stat.S_IMODE(ss.st_mode)==0o600,'HOSTING_DB_UPSTREAM')
        target={k:self.handoff[k] for k in ('host','port','caPem','database','username')};target.update(purpose='runtime',transport='hosted-private-unix')
        private_write(self.bridge/'target.json',{'binding':binding,'target':target})
        # Code is installed with the reviewed controller, not built from or
        # sourced from a user workspace. Pin ownership on the production host.
        for p in (SOURCE,SOURCE/'hosted_database_relay.mjs',SOURCE/'standalonePostgresRelay.ts'):
            st=p.lstat();require(p.resolve()==p and st.st_uid==0 and not(st.st_mode&0o022),'HOSTING_RELAY_CODE')
        args=['run','-d','--pull','never','--name',self.name,'--label',SIDE_LABEL+'='+self.digest,'--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges=true','--user','0:0','--memory','128m','--memory-swap','128m','--cpus','0.5','--pids-limit','48','--init','--restart','unless-stopped','--log-driver','local','--log-opt','max-size=1m','--log-opt','max-file=2','--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777','--entrypoint','node']
        args+=mount(self.bridge,'/bridge',False)+mount(upstream,'/bridge/.zb-db-upstream')+mount(grants.runtime_directory(self.root,self.entry),'/grant')+mount(SOURCE,'/code')+[self.image,'--experimental-transform-types','/code/hosted_database_relay.mjs']
        runtime_core.command(self.d+args,timeout=60)
        deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            self.binding()
            info=inspect(self.d,self.name)
            link=self.relay/'current'
            if info and info['State']['Running'] and link.is_symlink() and re.fullmatch(r'db-[A-Za-z0-9]{6}',os.readlink(link)) and (link/'.s.PGSQL.5432').is_socket():
                self.verify();return
            time.sleep(.2)
        raise RuntimeError('HOSTING_RELAY_STARTUP_TIMEOUT')
    def wait_retained(self):
        # The retained relay may be restarting after its previous lease expired.
        # Never recreate it, change its mount, or resend the database secret.
        deadline=time.monotonic()+20
        while time.monotonic()<deadline:
            try:return self.verify()
            except (FileNotFoundError,ValueError,RuntimeError):time.sleep(.25)
        raise RuntimeError('HOSTING_RETAINED_RELAY_UNAVAILABLE')
    def app_options(self):
        return ['--group-add','0','--env','DATABASE_URL',*mount(self.relay,DB_MOUNT)]
    def app_env(self):
        return dict(os.environ,DATABASE_URL=self.url)
    def verify(self):
        self.binding();info=inspect(self.d,self.name);require(info and info['State']['Running'] and info['Image']==self.image_id and info['Config']['Labels'].get(SIDE_LABEL)==self.digest and info['Config']['User']=='0:0','HOSTING_RELAY_IDENTITY')
        h=info['HostConfig'];require(h['NetworkMode']=='none' and h['ReadonlyRootfs'] and not h['Privileged'] and 'ALL' in h['CapDrop'] and any(v in ('no-new-privileges:true','no-new-privileges=true','no-new-privileges') for v in h['SecurityOpt']) and h['Memory']==128*1024**2 and h['MemorySwap']==h['Memory'] and h['NanoCpus']==500000000 and h['PidsLimit']==48 and h['RestartPolicy']['Name']=='unless-stopped' and not h.get('PortBindings') and not h.get('Devices'),'HOSTING_RELAY_ISOLATION')
        expected={'/bridge':(self.bridge,True),'/bridge/.zb-db-upstream':(Path.home()/'.zb-db-upstream',False),'/grant':(grants.runtime_directory(self.root,self.entry),False),'/code':(SOURCE,False)}
        mounts=[m for m in info['Mounts'] if m['Type']!='tmpfs']
        def mount_ok(m):
            dest=m['Destination'];want=expected.get(dest)
            if m['Type']!='bind' or want is None or m['RW']!=want[1]:return False
            actual=Path(m['Source']).resolve()
            return relay_source_compatible(actual,want[0]) if dest=='/code' else actual==want[0]
        require(len(mounts)==len(expected) and set(m['Destination'] for m in mounts)==set(expected) and all(mount_ok(m) for m in mounts),'HOSTING_RELAY_MOUNTS')
        link=self.relay/'current'
        require(link.is_symlink() and re.fullmatch(r'db-[A-Za-z0-9]{6}',os.readlink(link)) and (link/'.s.PGSQL.5432').is_socket(),'HOSTING_RELAY_SOCKET')
        return info
    def cleanup(self):
        if not self.attempted:return
        info=inspect(self.d,self.name)
        if info:
            require(info['Image']==self.image_id and info['Config']['Labels'].get(SIDE_LABEL)==self.digest,'HOSTING_RELAY_CLEANUP_IDENTITY')
            runtime_core.command(self.d+['rm','-f',info['Id']]);require(inspect(self.d,self.name) is None,'HOSTING_RELAY_CLEANUP_FAILED')
