"""Occupied gateway cutover on the existing private loopback TCP endpoint.

Linux x86_64 only. No firewall rules, DNS changes, new SSH identities or
public listeners. Linux TCP reuse-port groups enumerate listeners in listen
order. A constant classic BPF selector routes *new* connections to the chosen
listener; the old process keeps its accepted sockets until they drain.
The temporary systemd service is never enabled. A failed/unknown mutation
retains both services where possible and requires journal reconciliation.
"""
import contextlib,ctypes as C,errno,json,os,pathlib,platform,re,secrets,socket,subprocess,sys,tempfile,time
import activation as a
import deploy as engine
import hosting_upgrade as h
import renewal_control_transition as control
import renewal_owner_transition as owner
P=pathlib.Path
PORT=33109
TEMP_SERVICE='zoebuild-committed-gateway-transition.service'
TEMP_UNIT=P('/etc/systemd/system')/TEMP_SERVICE
SO_ATTACH_REUSEPORT_CBPF=51
SYS_PIDFD_GETFD=438
DRAIN_SECONDS=660  # canonical WebSocket lifetime is bounded to 600 seconds


def need(value,code):
    if not value:raise RuntimeError(code)

class Filter(C.Structure):
    _fields_=[('code',C.c_ushort),('jt',C.c_ubyte),('jf',C.c_ubyte),('k',C.c_uint)]
class Program(C.Structure):
    _fields_=[('len',C.c_ushort),('filter',C.POINTER(Filter))]


def linux():
    need(sys.platform=='linux' and platform.machine()=='x86_64' and hasattr(os,'pidfd_open') and hasattr(socket,'SO_REUSEPORT'),'GATEWAY_REUSEPORT_PLATFORM')


def select_index(sock,index):
    linux();need(type(index) is int and index in (0,1),'GATEWAY_REUSEPORT_INDEX')
    f=Filter(0x06,0,0,index);p=Program(1,C.pointer(f))
    lib=C.CDLL(None,use_errno=True);C.set_errno(0)
    if lib.setsockopt(sock.fileno(),socket.SOL_SOCKET,SO_ATTACH_REUSEPORT_CBPF,C.byref(p),C.sizeof(p))!=0:
        value=C.get_errno();raise RuntimeError('GATEWAY_REUSEPORT_SELECTOR_UNAVAILABLE:'+errno.errorcode.get(value,'ERRNO_'+str(value)))


def duplicate(pid,fd):
    linux();handle=os.pidfd_open(pid)
    try:
        lib=C.CDLL(None,use_errno=True);lib.syscall.restype=C.c_long
        value=lib.syscall(SYS_PIDFD_GETFD,handle,fd,0)
        need(value>=0,'GATEWAY_PIDFD_DUPLICATION_UNAVAILABLE')
        os.set_inheritable(value,False);return socket.socket(fileno=value)
    finally:os.close(handle)


def kernel_fixture():
    """Real ephemeral loopback sockets, no production listener changes."""
    linux();import select
    with socket.socket() as old,socket.socket() as new,socket.socket() as final:
        old.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);old.bind(('127.0.0.1',0));old.listen(8)
        with socket.create_connection(old.getsockname(),timeout=2) as prior:
            existing,_=old.accept()
            with existing:
                old.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT,1)
                new.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT,1);new.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);new.bind(old.getsockname());new.listen(8)
                select_index(old,1)
                for _ in range(8):
                    with socket.create_connection(old.getsockname(),timeout=2):
                        need(select.select([old,new],[],[],2)[0]==[new],'GATEWAY_REUSEPORT_KERNEL_ORDER')
                        accepted,_=new.accept();accepted.close()
                prior.sendall(b'x');need(existing.recv(1)==b'x','GATEWAY_REUSEPORT_EXISTING_CONNECTION')
                existing.sendall(b'y');need(prior.recv(1)==b'y','GATEWAY_REUSEPORT_EXISTING_CONNECTION')
        old.close();select_index(new,0)
        with socket.create_connection(new.getsockname(),timeout=2) as prior:
            need(select.select([new],[],[],2)[0]==[new],'GATEWAY_REUSEPORT_KERNEL_RETAINED');accepted,_=new.accept()
            with accepted:
                final.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT,1);final.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);final.bind(new.getsockname());final.listen(8);select_index(new,1)
                for _ in range(8):
                    with socket.create_connection(new.getsockname(),timeout=2):
                        need(select.select([new,final],[],[],2)[0]==[final],'GATEWAY_REUSEPORT_SECOND_ORDER');conn,_=final.accept();conn.close()
                prior.sendall(b'x');need(accepted.recv(1)==b'x','GATEWAY_REUSEPORT_SECOND_CONNECTION')
                accepted.sendall(b'y');need(prior.recv(1)==b'y','GATEWAY_REUSEPORT_SECOND_CONNECTION')
        new.close();select_index(final,0)
        with socket.create_connection(final.getsockname(),timeout=2):
            need(select.select([final],[],[],2)[0]==[final],'GATEWAY_REUSEPORT_FINAL');accepted,_=final.accept();accepted.close()


def tcp_rows(port=PORT):
    result=[]
    for file in ('tcp','tcp6'):
        for line in (P('/proc/net')/file).read_text().splitlines()[1:]:
            x=line.split();need(len(x)>=10,'GATEWAY_TCP_INVENTORY')
            addr,local=x[1].split(':');remote,rport=x[2].split(':')
            if int(local,16)!=port:continue
            if x[3]=='0A':need(file=='tcp' and addr=='0100007F','GATEWAY_NON_LOOPBACK_LISTENER')
            if file!='tcp' or addr!='0100007F':continue
            tx,rx=x[4].split(':');result.append({'state':x[3],'remote':remote,'remote_port':int(rport,16),'rx':int(rx,16),'inode':int(x[9])})
    return result


def fd_map(pid):
    result={}
    for p in (P('/proc')/str(pid)/'fd').iterdir():
        try:value=os.readlink(p)
        except FileNotFoundError:continue
        match=re.fullmatch(r'socket:\[(\d+)\]',value)
        if match:result.setdefault(int(match.group(1)),[]).append(int(p.name))
    return result


def pid_identity(c,service,path,uid,unit):
    need(service in (h.SERVICE,TEMP_SERVICE) and re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',str(path)),'GATEWAY_PROCESS_SCOPE')
    need(c.out(['systemctl','is-active',service])=='active' and c.out(['systemctl','show',service,'-p','WorkingDirectory','--value'])==str(path) and c.out(['systemctl','show',service,'-p','FragmentPath','--value'])==str(unit),'GATEWAY_PROCESS_UNIT')
    need(c.out(['systemctl','show',service,'-p','DropInPaths','--value'])=='' and c.out(['systemctl','show',service,'-p','Type','--value'])=='simple','GATEWAY_PROCESS_OVERRIDE')
    pid=int(c.out(['systemctl','show',service,'-p','MainPID','--value']));need(pid>1,'GATEWAY_MAIN_PID')
    proc=P('/proc')/str(pid);need(proc.stat().st_uid==uid,'GATEWAY_PROCESS_UID')
    need((proc/'cmdline').read_bytes().rstrip(b'\0').split(b'\0')==[b'/usr/bin/python3',b'-B',os.fsencode(path/'production_gateway.py')],'GATEWAY_PROCESS_COMMAND')
    start=(proc/'stat').read_text().rsplit(')',1)[1].split()[19];need(start.isdigit(),'GATEWAY_PROCESS_START')
    return {'pid':pid,'start':start,'service':service,'controller':str(path),'uid':uid,'unit':str(unit)}


def same(c,p):
    need(pid_identity(c,p['service'],P(p['controller']),p['uid'],P(p['unit']))==p,'GATEWAY_PROCESS_DRIFT')


def group(c,processes):
    rows=tcp_rows();listeners={r['inode']:r for r in rows if r['state']=='0A'};need(len(listeners)==len(processes),'GATEWAY_LISTENER_COUNT')
    result={}
    for p in processes:
        same(c,p);fds=fd_map(p['pid']);found=set(fds)&set(listeners);need(len(found)==1,'GATEWAY_LISTENER_OWNER');inode=found.pop();need(len(fds[inode])==1 and inode not in result,'GATEWAY_LISTENER_FD')
        result[inode]=(p,fds[inode][0],listeners[inode])
    need(set(result)==set(listeners),'GATEWAY_LISTENER_SCOPE');return result


@contextlib.contextmanager
def listener(c,p,processes):
    table=group(c,processes);items=[(i,fd) for i,(v,fd,row) in table.items() if v==p];need(len(items)==1,'GATEWAY_LISTENER_IDENTITY')
    inode,fd=items[0]
    with duplicate(p['pid'],fd) as s:
        need(os.fstat(s.fileno()).st_ino==inode and s.family==socket.AF_INET and s.type==socket.SOCK_STREAM and s.getsockname()==('127.0.0.1',PORT) and s.getsockopt(socket.SOL_SOCKET,socket.SO_ACCEPTCONN)==1,'GATEWAY_DUPLICATE_SCOPE')
        same(c,p);yield s


def unknown_host_request(domain):
    # The production streaming handler requires HTTP/1.1 even for a missing
    # canonical route. HTTP/1.0 would return 505 before checking admission.
    host='zb-origin-check-'+secrets.token_hex(12)+'.'+domain
    return ('GET / HTTP/1.1\r\nHost: '+host+'\r\nConnection: close\r\n\r\n').encode('ascii')


def probe(c,p,processes,domain):
    # Prove which process accepted the real TCP connection, then issue only a
    # random unallocated Host request. Never invoke customer application code.
    group(c,processes)
    with socket.create_connection(('127.0.0.1',PORT),timeout=3) as s:
        remote=s.getsockname()[1];deadline=time.monotonic()+2
        while True:
            same(c,p);fds=fd_map(p['pid'])
            if any(r['state']=='01' and r['remote']=='0100007F' and r['remote_port']==remote and r['inode'] in fds for r in tcp_rows()):break
            need(time.monotonic()<deadline,'GATEWAY_SELECTED_PROCESS_NOT_ACCEPTING');time.sleep(.02)
        s.sendall(unknown_host_request(domain))
        response=s.makefile('rb');status=response.readline(256);response.close()
        need(re.fullmatch(rb'HTTP/1\.[01] 404 [^\r\n]*\r\n',status),'GATEWAY_UNKNOWN_HOST_NOT_DENIED')
    group(c,processes)


def draining(c,old,new):
    table=group(c,[old,new]);fds=fd_map(old['pid']);inode=next(i for i,(p,fd,row) in table.items() if p==old)
    return table[inode][2]['rx']==0 and not any(r['state']!='0A' and (r['inode'] in fds or r['state']=='03') for r in tcp_rows())


def wait_drain(c,old,new,domain,guard,timeout=DRAIN_SECONDS):
    deadline=time.monotonic()+timeout;stable=0
    while True:
        need(time.monotonic()<deadline,'GATEWAY_DRAIN_TIMEOUT_REVIEW');guard();probe(c,new,[old,new],domain)
        stable=stable+1 if draining(c,old,new) else 0
        if stable>=3:return
        time.sleep(.25 if stable else 1)


def preflight(c,m,expected):
    """Read-only production listener duplication; kernel fixture is ephemeral."""
    linux();need(os.geteuid()==0,'GATEWAY_OPERATOR_ROOT');kernel_fixture()
    need(not os.path.lexists(TEMP_UNIT),'GATEWAY_TRANSITION_PRIOR_ATTEMPT_REVIEW')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'GATEWAY_PUBLISHER_UID')
    path=P(expected['controller']);current=pid_identity(c,h.SERVICE,path,p.pw_uid,h.UNIT)
    with listener(c,current,[current]) as s:need(s.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT) in (0,1),'GATEWAY_REUSEPORT_STATE')
    probe(c,current,[current],m['HOSTING_DOMAIN'])
    need(h.old_controller_pins(path)==expected['controllerPins'] and h.sha(h.UNIT.read_bytes())==expected['configSha256'][str(h.UNIT)],'GATEWAY_PREFLIGHT_DRIFT')
    return {'schema':1,'process':current,'kernel_selector':'verified','production_listener_mutated':False}


def unit_bytes(original,old,new):
    text=original.decode('utf-8');w='WorkingDirectory='+str(old)+'\n';x='ExecStart=/usr/bin/python3 -B '+str(old)+'/production_gateway.py\n'
    need(text.count(w)==text.count(x)==1 and text.count('ExecStart=')==1 and 'User=zoebuild-publish\n' in text and 'Group=zoebuild-publish\n' in text and 'Restart=on-failure\n' in text and '\n[Install]\n' in text,'GATEWAY_UNIT_SCOPE')
    candidate=text.replace(w,'WorkingDirectory='+str(new)+'\n').replace(x,x.replace(str(old),str(new)))
    temporary=candidate.split('\n[Install]\n',1)[0]+'\n'
    return candidate.encode(),temporary.encode()


def stable(expected,observed,auth_sha,unit_sha,pins,path):
    need(observed['active']==expected['active'] and observed['projectsSha256']==expected['projectsSha256'] and observed['containers']==expected['containers'],'GATEWAY_CUSTOMER_RUNTIME_DRIFT')
    need(observed['controller']==str(path) and observed['controllerPins']==pins and observed['configSha256']=={**expected['configSha256'],str(h.UNIT):unit_sha,**{k:auth_sha for k in expected['configSha256'] if k.endswith('/authorized_keys')}},'GATEWAY_FINAL_CONFIGURATION_DRIFT')


def write_exclusive(path,raw,mode):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as f:os.fchmod(f.fileno(),mode);f.write(raw);f.flush();os.fsync(f.fileno())
    h.sync_dir(path.parent)


def command(*args,timeout=60):subprocess.run(args,check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=timeout)


def wait_process(c,service,path,uid,unit,other):
    deadline=time.monotonic()+30
    while True:
        try:
            p=pid_identity(c,service,path,uid,unit);group(c,[other,p]);return p
        except (RuntimeError,OSError,ValueError,subprocess.SubprocessError):need(time.monotonic()<deadline,'GATEWAY_CANDIDATE_NOT_READY');time.sleep(.2)


STATIC_REUSE_NEXT_PINS=a.STATIC_REUSE_NEXT_PINS


# One occupied, non-database V15.5 baseline. No first-publication admissions,
# policy changes, replacement images or inferred grant membership.
OCCUPIED_PRIOR=a.OCCUPIED_PRIOR
OCCUPIED_NEXT=a.OCCUPIED_NEXT
ARTIFACT_HOTFIX_NEXT=a.ARTIFACT_HOTFIX_NEXT
OCCUPIED_ROUTES='97e59eb11a5ce3c93d72dc4ed7b3836bb71784556fef98da979f85e907b80af7'
# Separately reviewed occupied platform-redirect predecessor, 2026-12-26.
# Web independent-owner proof and two fresh Infra grants agreed on this exact
# active deployment identity. Historical V15.5/V15.6 transitions keep their pin.
OCCUPIED_PLATFORM_REDIRECT_ROUTES='0e8da486d62cb917a23a6512ff4be06feae517f42f4b58e7bba58dfb9ca460e5'


def occupied_route_coverage(pins):
    return OCCUPIED_PLATFORM_REDIRECT_ROUTES if pins==a.OCCUPIED_PLATFORM_REDIRECT else OCCUPIED_ROUTES


def occupied_predecessor(pins):
    if pins==OCCUPIED_NEXT:return OCCUPIED_PRIOR
    if pins==ARTIFACT_HOTFIX_NEXT:return OCCUPIED_NEXT
    if pins==a.OCCUPIED_PLATFORM_REDIRECT:return ARTIFACT_HOTFIX_NEXT
    return None


def occupied_successor(expected,pins):
    prior=occupied_predecessor(pins)
    need(prior is not None,'GATEWAY_OCCUPIED_RELEASE_DRIFT')
    manifest=lambda values: ''.join(f'{v}  {k}\n' for k,v in sorted(values.items())).encode()
    need(expected['controllerPins']==prior and
         expected['controller']=='/opt/zoebuild-hosting-'+h.sha(manifest(prior))[:16] and
         expected['configSha256'][str(h.POLICY)]=='c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb' and
         len(expected['containers'])==len(expected['active'])==1 and
         owner.route_coverage(expected['active'])==occupied_route_coverage(pins),
         'GATEWAY_OCCUPIED_RELEASE_DRIFT')
    return P('/opt/zoebuild-hosting-'+h.sha(manifest(pins))[:16])


# Candidate-only read path under the existing publisher account. No listener,
# forced command, grant or customer container is changed by this preflight.
ARTIFACT_HOTFIX_PROBE = r'''import hashlib,io,json,os,sys,time,traceback
sys.path.insert(0,sys.argv[1])
import production_gateway as g,production_runtime as r,publication_http as http
from fenced_state import FenceError,require
from pathlib import Path
stage='configuration'
try:
    expected=json.loads(sys.argv[2]);cfg,user=r.guard()
    require(set(expected)==set(cfg['projects']),'HOTFIX_PROJECT_SCOPE')
    routes=g.Routes(cfg['publicDomain'],user.pw_dir,user.pw_uid)
    checked=0;media=0;verified=0
    class Sink:
        def __init__(self):self.wfile=io.BytesIO();self.headers={};self.status=None
        def send_response(self,status):self.status=status
        def send_header(self,k,v):self.headers[k.lower()]=v
        def end_headers(self):pass
    for project,target in expected.items():
        stage='grant'
        host=target['hostname'];before=routes.guard(host,project)
        canonical=g.app_http.application_origin(host,cfg['publicDomain'])
        require(before is not None and routes.lookup(host)==project,'HOTFIX_GRANT_SCOPE')
        _,root,grant=routes.selected(host,project)
        require(all(grant[k]==target[k] for k in ('objectSha256','artifactHash','fence','sourceVersion')),'HOTFIX_COMMITTED_IDENTITY')
        release=r.private_dir(root/grant['objectSha256'])
        stage='retained-digest'
        files=r.retained_artifact_files(release,grant['artifactHash']);verified+=len(files)
        # Sample one of each eligible extension, including M4A and PDF when
        # present. Only canonical paths from the verified artifact are used.
        stage='asset-selection'
        samples={}
        for name,raw in files.items():
            if not name.startswith('client/'):continue
            path=name[len('client'):];frame={'method':'GET','path':path,'length':0,'headers':[],
                'origin':canonical}
            candidate=g.asset_path(frame)
            if candidate is None or len(raw)<32:continue
            _,prefix,mime=candidate
            if prefix and not hashlib.sha256(raw).hexdigest().startswith(prefix):continue
            ext=Path(path).suffix.lower();samples.setdefault(ext,(frame,mime,raw[:32],len(raw)))
        require('.js' in samples,'HOTFIX_JS_PROBE_MISSING')
        require({'.m4a','.pdf'}<=set(samples),'HOTFIX_MEDIA_PROBE_MISSING')
        # Require both routes where grants allow; skip redirects rather than
        # emulate a direct delivery for an origin which is not served.
        redirects={row[0] for row in grant.get('domainRedirects',[])}
        legacy_target=grant.get('redirectCustomHostname')
        if legacy_target:redirects.update(x for x in grant['customHostnames'] if x!=legacy_target)
        origins=[origin for key,origin in [(host,canonical)]+[(x,'https://'+x) for x in grant['customHostnames']]
                 if key not in redirects]
        require(origins,'HOTFIX_GRANT_SCOPE')
        for ext,(frame,mime,raw,size) in samples.items():
            if ext not in ('.js','.css','.m4a','.pdf'):continue
            for origin in origins:
                frame={**frame,'origin':origin}
                stage='asset-open'
                opened=routes.asset_fetch(host,project,frame,before)
                require(opened is not None,'HOTFIX_ASSET_NOT_SELECTED')
                with opened:
                    stage='runtime-binding'
                    require(opened.authorized(http.Capacity(2),time.monotonic()+http.Policy.wait),'HOTFIX_RUNTIME_BINDING')
                    sink=Sink()
                    def check():require(routes.guard(host,project)==before,'HOTFIX_GRANT_CHANGED')
                    stage='range-response'
                    opened.send(sink,'GET',{'range':'bytes=0-31'},check)
                    require(sink.status==206 and sink.headers.get('content-type')==mime and
                        sink.headers.get('content-range')==f'bytes 0-31/{size}' and sink.wfile.getvalue()==raw,'HOTFIX_RANGE_BYTES')
                checked+=1;media+=int(ext in ('.m4a','.pdf'))
        stage='final-grant'
        require(routes.guard(host,project)==before,'HOTFIX_GRANT_CHANGED')
    stage='final-configuration'
    require(r.read_config()==cfg,'HOTFIX_CONFIGURATION_DRIFT')
    print(json.dumps({'files':verified,'assetChecks':checked,'mediaChecks':media}))
except Exception as exc:
    allowed={'HOSTING_RETAINED_ARTIFACT_DIGEST','HOSTING_RETAINED_ARTIFACT_ICU_UNAVAILABLE',
             'HOSTING_RETAINED_ARTIFACT_ORDER_PATH','HOSTING_RETAINED_ARTIFACT_ORDER_KEY',
             'HOSTING_RETAINED_ARTIFACT_ORDER_AMBIGUOUS','HOTFIX_PROJECT_SCOPE','HOTFIX_GRANT_SCOPE',
             'HOTFIX_COMMITTED_IDENTITY','HOTFIX_JS_PROBE_MISSING','HOTFIX_MEDIA_PROBE_MISSING','HOTFIX_ASSET_NOT_SELECTED',
             'HOTFIX_RUNTIME_BINDING','HOTFIX_GRANT_CHANGED','HOTFIX_RANGE_BYTES','HOTFIX_CONFIGURATION_DRIFT'}
    code=exc.args[0] if isinstance(exc,FenceError) and len(exc.args)==1 and isinstance(exc.args[0],str) and exc.args[0] in allowed else 'HOTFIX_PROBE_EXCEPTION'
    # No raw exception messages, source lines, customer paths or data.
    frames=[{'module':Path(f.filename).name,'line':f.lineno} for f in traceback.extract_tb(exc.__traceback__)
            if Path(f.filename).name in {'production_gateway.py','production_runtime.py','publication_http.py',
                'production_route_grants.py','publication_runtime.py','hosted_application_http.py','fenced_state.py','<string>'}]
    print(json.dumps({'failure':code,'stage':stage,'exception':type(exc).__name__,'frames':frames[-5:]}));sys.exit(1)
'''


def verify_artifact_hotfix_candidate(publisher,files,expected):
    # Only already pinned bundle bytes, in an ephemeral root-owned directory.
    # The publisher may read/execute but cannot modify the staged code.
    with tempfile.TemporaryDirectory(prefix='zb-artifact-hotfix-probe-') as temp:
        root=P(temp);root.chmod(0o755)
        for name,raw in files.items():
            need(re.fullmatch(r'[A-Za-z0-9_]+\.(?:py|mjs|ts)',name),'HOTFIX_PROBE_FILE_SCOPE')
            target=root/name;write_exclusive(target,raw,0o644)
        result=subprocess.run(['/usr/sbin/runuser','-u',publisher.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',
            'HOME='+publisher.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(publisher.pw_uid),'/usr/bin/python3','-I','-B','-c',
            ARTIFACT_HOTFIX_PROBE,str(root),json.dumps(expected['active'],separators=(',',':'))],
            stdin=subprocess.DEVNULL,capture_output=True,timeout=120)
        try:proof=json.loads(result.stdout)
        except (ValueError,UnicodeError):raise RuntimeError('HOTFIX_CANDIDATE_PROBE_PROTOCOL') from None
        if result.returncode!=0:
            code=proof.get('failure') if isinstance(proof,dict) else None
            need(isinstance(code,str) and re.fullmatch(r'(?:HOTFIX|HOSTING_RETAINED_ARTIFACT)_[A-Z0-9_]{1,90}',code),'HOTFIX_CANDIDATE_PROBE_FAILED')
            stages={'configuration','grant','retained-digest','asset-selection','asset-open','runtime-binding','range-response','final-grant','final-configuration'}
            modules={'production_gateway.py','production_runtime.py','publication_http.py','production_route_grants.py',
                     'publication_runtime.py','hosted_application_http.py','fenced_state.py','<string>'}
            stage=proof.get('stage');kind=proof.get('exception');frames=proof.get('frames')
            if (isinstance(stage,str) and stage in stages and isinstance(kind,str) and re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,63}',kind) and
                isinstance(frames,list) and len(frames)<=5 and all(isinstance(f,dict) and set(f)=={'module','line'} and
                isinstance(f['module'],str) and f['module'] in modules and type(f['line']) is int and 0<f['line']<100000 for f in frames)):
                print('HOSTING_ARTIFACT_HOTFIX_PREFLIGHT_FAILURE='+json.dumps({'code':code,'stage':stage,'exception':kind,'frames':frames},sort_keys=True),file=sys.stderr,flush=True)
            raise RuntimeError(code)
        need(isinstance(proof,dict) and set(proof)=={'files','assetChecks','mediaChecks'} and
             all(type(v) is int and v>=0 for v in proof.values()) and proof['files']>0 and proof['assetChecks']>=3 and proof['mediaChecks']>=2,
             'HOTFIX_CANDIDATE_PROBE_INCOMPLETE')
        print('HOSTING_ARTIFACT_HOTFIX_PREFLIGHT=PASS '+json.dumps(proof,sort_keys=True),flush=True)
        return proof


def static_reuse_scope(expected,pins,database_rollout):
    """Exact reviewed successor with a two-host renewal baseline.

    This is a coordinator primitive, not release/activation authorization.
    No generic hash delta or inferred database membership is accepted.
    """
    prior=expected['controllerPins']
    # Keep historical scope unchanged; V15.4 permits the exact observed
    # production predecessor (not arbitrary controller hashes).
    reviewed=(prior in (a.RPC_TRANSPORT_PRIOR_PINS,a.RPC_TRANSPORT_NEXT_PINS) and pins==STATIC_REUSE_NEXT_PINS) or (
        prior==a.RPC_TRANSPORT_PRIOR_PINS and pins==a.V154_CONTROLLER_PINS)
    need(reviewed and database_rollout is not None,'STATIC_REUSE_CONTROLLER_SCOPE')
    proof=a.database_rollout_policy(database_rollout);coverage=proof['databaseCoverage']
    need(len(expected['active'])==proof['routes'] and
         owner.route_coverage(expected['active'],database_projects=coverage['projects'])==proof['routeCoverage'],
         'STATIC_REUSE_DATABASE_ROUTE_DRIFT')
    return coverage


def static_reuse_successor(expected,pins,database_rollout):
    static_reuse_scope(expected,pins,database_rollout)
    old=P(expected['controller']);prior=expected['controllerPins']
    manifest=lambda p: ''.join(f'{v}  {k}\n' for k,v in sorted(p.items())).encode()
    need(old==P('/opt/zoebuild-hosting-'+h.sha(manifest(prior))[:16]) and h.old_controller_pins(old)==prior,
         'STATIC_REUSE_PREDECESSOR_DRIFT')
    return P('/opt/zoebuild-hosting-'+h.sha(manifest(pins))[:16])


def transaction(c,m,expected,new,pins,auth_sha,run_dir,original,candidate,temporary,journal,old_process,assert_fenced,record,renewal_control=None,renewal_control_pins=None,*,database_rollout=None):
    """Finish the one gateway switch after the old listener is reuse-port ready."""
    old=P(expected['controller']);before=journal['before'];p,d=a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys';work=run_dir/'occupied-gateway-transition'
    coverage=static_reuse_scope(expected,pins,database_rollout) if database_rollout is not None else None
    if coverage is not None:
        need(new==static_reuse_successor(expected,pins,database_rollout) and renewal_control==old and
             renewal_control_pins==expected['controllerPins'],'STATIC_REUSE_SPLIT_SCOPE')
    need(journal.get('databaseRollout')==database_rollout,'GATEWAY_DATABASE_JOURNAL_DRIFT')
    scope={'database_coverage':coverage} if coverage is not None else {}
    def phase(name,**details):journal.update(phase=name,**details);engine.atomic(work/'journal.json',journal);record('occupied-gateway-'+name,{})
    def guard():
        assert_fenced();h.safe_file(auth,(0,p.pw_uid));h.safe_file(h.POLICY,(0,));h.safe_file(h.UNIT,(0,));
        need(h.UNIT.read_bytes() in (original,candidate) and h.old_controller_pins(old)==expected['controllerPins'] and h.safe_file(old/control.CONTROL,(0,)).st_mode&0o777==(0o644 if renewal_control==old else 0o600),'GATEWAY_PREDECESSOR_SCOPE_DRIFT')
        if os.path.lexists(TEMP_UNIT):h.safe_file(TEMP_UNIT,(0,));need(TEMP_UNIT.read_bytes()==temporary,'GATEWAY_TEMPORARY_UNIT_DRIFT')
        h.no_publication_mutation_inflight(p.pw_uid,old,new if renewal_control==old else renewal_control or new)
        if renewal_control is not None:
            need(h.safe_file(new/control.CONTROL,(0,)).st_mode&0o777==0o600 and h.old_controller_pins(renewal_control)==renewal_control_pins and h.safe_file(renewal_control/control.CONTROL,(0,)).st_mode&0o777==0o644,'GATEWAY_RECOVERY_CONTROL_SCOPE')
        need(owner.marker()==b'independent\n' and h.sha(auth.read_bytes())==auth_sha and h.sha(h.POLICY.read_bytes())==expected['configSha256'][str(h.POLICY)] and h.old_controller_pins(new)==pins,'GATEWAY_SWITCH_SCOPE_DRIFT')
        need(c.snapshot(d)=={k:tuple(v[:4]) for k,v in expected['containers'].items()},'GATEWAY_CUSTOMER_CONTAINER_DRIFT')
        control.fresh_grants(p,renewal_control or new,expected['active'],min_remaining=1000,timeout=6,**scope)
    def steer(source,target):
        guard()
        with listener(c,source,[source,target]) as s:select_index(s,1)
        for _ in range(3):probe(c,target,[source,target],m['HOSTING_DOMAIN'])
    def alone(current):
        with listener(c,current,[current]) as s:select_index(s,0)
        probe(c,current,[current],m['HOSTING_DOMAIN'])
    guard();phase('temporary-unit-intent');write_exclusive(TEMP_UNIT,temporary,0o644);command('/usr/bin/systemd-analyze','verify',str(TEMP_UNIT));command('/usr/bin/systemctl','daemon-reload');command('/usr/bin/systemctl','start',TEMP_SERVICE)
    tmp=wait_process(c,TEMP_SERVICE,new,p.pw_uid,TEMP_UNIT,old_process);phase('temporary-started',temporary_process=tmp)
    phase('temporary-steer-intent');steer(old_process,tmp);phase('temporary-selected')
    wait_drain(c,old_process,tmp,m['HOSTING_DOMAIN'],guard);phase('original-drained');guard();need(draining(c,old_process,tmp),'GATEWAY_ORIGINAL_DRAIN_LOST')
    phase('original-stop-intent');command('/usr/bin/systemctl','stop',h.SERVICE);alone(tmp);phase('original-stopped')
    guard();phase('canonical-unit-intent');h.replace_exact(h.UNIT,original,candidate,(0,));command('/usr/bin/systemd-analyze','verify',str(h.UNIT));command('/usr/bin/systemctl','daemon-reload');command('/usr/bin/systemctl','start',h.SERVICE)
    final=wait_process(c,h.SERVICE,new,p.pw_uid,h.UNIT,tmp);phase('canonical-started',canonical_process=final)
    phase('canonical-steer-intent');steer(tmp,final);phase('canonical-selected');wait_drain(c,tmp,final,m['HOSTING_DOMAIN'],guard);phase('temporary-drained');guard();need(draining(c,tmp,final),'GATEWAY_TEMPORARY_DRAIN_LOST')
    phase('temporary-stop-intent');command('/usr/bin/systemctl','stop',TEMP_SERVICE);alone(final);phase('temporary-stopped');need(TEMP_UNIT.read_bytes()==temporary,'GATEWAY_TEMPORARY_UNIT_DRIFT');h.safe_file(TEMP_UNIT,(0,));TEMP_UNIT.unlink();h.sync_dir(TEMP_UNIT.parent);command('/usr/bin/systemctl','daemon-reload')
    guard();observed=h.retained_platform_snapshot(c,m,verify=True,additional_control=renewal_control,**scope) if renewal_control is not None else h.retained_platform_snapshot(c,m,verify=True,**scope);stable(expected,observed,auth_sha,h.sha(candidate),pins,new);same(c,final);phase('passed',after=observed)
    return {'schema':1,'before':before,'after':observed,'process':final,'candidate_unit_sha256':h.sha(candidate),'customer_containers_replaced':False}


def switch(c,m,expected,selected,pins,auth_sha,run_dir,assert_fenced,record,*,renewal_control=None,renewal_control_pins=None,database_rollout=None):
    """Canonical durable Infra replace phase, independent grants already active."""
    assert_fenced();a.safe_root(run_dir,True);old=P(expected['controller']);new=P(selected);need(old!=new and owner.marker()==b'independent\n','GATEWAY_SWITCH_OWNER')
    p,_=a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys';need(h.old_controller_pins(new)==pins,'GATEWAY_CANDIDATE_CLOSURE')
    coverage=static_reuse_scope(expected,pins,database_rollout) if database_rollout is not None else None
    if coverage is not None:need(new==static_reuse_successor(expected,pins,database_rollout) and renewal_control==old,'STATIC_REUSE_SPLIT_SCOPE')
    scope={'database_coverage':coverage} if coverage is not None else {}
    need((renewal_control is None)==(renewal_control_pins is None),'GATEWAY_SPLIT_CONTROL_SCOPE')
    occupied = occupied_predecessor(pins) is not None
    if occupied:
        need(new==occupied_successor(expected,pins) and renewal_control==old and
             renewal_control_pins==occupied_predecessor(pins) and database_rollout is None,'GATEWAY_OCCUPIED_SPLIT_SCOPE')
    if renewal_control is not None:
        need(renewal_control!=new and (renewal_control!=old or occupied or (renewal_control_pins==expected['controllerPins']==a.RPC_TRANSPORT_PRIOR_PINS and pins==a.RPC_TRANSPORT_NEXT_PINS) or (coverage is not None and renewal_control_pins==expected['controllerPins'])) and h.old_controller_pins(renewal_control)==renewal_control_pins and
             h.safe_file(renewal_control/control.CONTROL,(0,)).st_mode&0o777==0o644 and
             h.safe_file(new/control.CONTROL,(0,)).st_mode&0o777==0o600,'GATEWAY_SPLIT_CONTROL_SCOPE')
    before=h.retained_platform_snapshot(c,m,additional_control=None if renewal_control==old else renewal_control or new,**scope);control.retained_equal(expected,before,auth,auth_sha)
    check=preflight(c,m,expected);original=h.UNIT.read_bytes();candidate,temporary=unit_bytes(original,old,new)
    work=run_dir/'occupied-gateway-transition';need(not os.path.lexists(work),'GATEWAY_PRIOR_TRANSITION_REVIEW');work.mkdir(mode=0o700);h.sync_dir(run_dir)
    write_exclusive(work/'original.service',original,0o600);write_exclusive(work/'candidate.service',candidate,0o600);write_exclusive(work/'temporary.service',temporary,0o600)
    journal={'schema':1,'phase':'prepared','before':before,'candidate_unit_sha256':h.sha(candidate),'temporary_unit_sha256':h.sha(temporary),'old_process':check['process'],'activation_authorized':False}
    if coverage is not None:journal['databaseRollout']=database_rollout
    def phase(name):journal.update(phase=name);engine.atomic(work/'journal.json',journal);record('occupied-gateway-'+name,{})
    phase('prepared');assert_fenced();phase('reuseport-intent')
    # A listener which enabled SO_REUSEPORT only after listen(2) is not yet a
    # selectable reuse-port group. Linux returns EINVAL if CBPF is attached
    # before the candidate listener joins. Keep the old process serving, start
    # the exact compatible candidate, then transaction() installs the selector
    # before the first process can be stopped.
    with listener(c,check['process'],[check['process']]) as s:
        s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT,1);need(s.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT)==1,'GATEWAY_REUSEPORT_NOT_ENABLED')
    phase('old-listener-ready')
    extra={} if renewal_control is None else {'renewal_control':renewal_control,'renewal_control_pins':renewal_control_pins}
    if coverage is not None:extra['database_rollout']=database_rollout
    return transaction(c,m,expected,new,pins,auth_sha,run_dir,original,candidate,temporary,journal,check['process'],assert_fenced,record,**extra)


REDIRECT_CLOSURE_DELTA=frozenset('controller/'+x for x in ('production_gateway.py','production_route_grants.py','publication_http.py'))


RPC_TRANSPORT_CHANGES=[(b"REQUEST_HEADERS=frozenset(('accept','accept-language','content-type','cookie','authorization','origin','referer','if-match','if-none-match','if-modified-since','if-unmodified-since','x-csrf-token','x-xsrf-token','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','access-control-request-method','access-control-request-headers'))\nRESPONSE_HEADERS=frozenset(('content-language','etag','last-modified','vary','www-authenticate','allow','access-control-allow-origin','access-control-allow-credentials','access-control-allow-methods','access-control-allow-headers','access-control-expose-headers','content-disposition','retry-after','set-cookie'))\n", b"REQUEST_HEADERS=frozenset(('accept','accept-language','content-type','cookie','authorization','origin','referer','if-match','if-none-match','if-modified-since','if-unmodified-since','x-csrf-token','x-xsrf-token','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','access-control-request-method','access-control-request-headers','x-tsr-serverfn'))\nRESPONSE_HEADERS=frozenset(('content-language','etag','last-modified','vary','www-authenticate','allow','access-control-allow-origin','access-control-allow-credentials','access-control-allow-methods','access-control-allow-headers','access-control-expose-headers','content-disposition','retry-after','set-cookie','x-tss-serialized','x-tss-raw'))\n# TanStack Start RPC markers describe application serialization, not platform\n# authorization. Preserve the literal protocol values in both HTTP relays.\nRPC_MARKERS=frozenset(('x-tsr-serverfn','x-tss-serialized','x-tss-raw'))\n"), (b"        k,v=entry;need(isinstance(k,str) and k in allowed and value_ok(v));need(k not in seen or (repeat_cookie and k=='set-cookie'))\n", b"        k,v=entry;need(isinstance(k,str) and k in allowed and value_ok(v));need(k not in seen or (repeat_cookie and k=='set-cookie'))\n        if k in RPC_MARKERS:need(v=='true')\n"), (b"WS_REQUEST_HEADERS=REQUEST_HEADERS|{'sec-websocket-key','sec-websocket-version','sec-websocket-protocol'}\n", b"WS_REQUEST_HEADERS=(REQUEST_HEADERS-{'x-tsr-serverfn'})|{'sec-websocket-key','sec-websocket-version','sec-websocket-protocol'}\n")]

def rpc_transport_bytes(raw):
    need(h.sha(raw)==a.RPC_TRANSPORT_PRIOR_PINS['controller/hosted_application_http.py'],'RPC_TRANSPORT_PRIOR_HASH')
    for before,after in RPC_TRANSPORT_CHANGES:
        need(raw.count(before)==1,'RPC_TRANSPORT_SOURCE_SCOPE')
        raw=raw.replace(before,after)
    need(h.sha(raw)==a.RPC_TRANSPORT_NEXT_PINS['controller/hosted_application_http.py'],'RPC_TRANSPORT_NEXT_HASH')
    return raw


def rpc_successor_files(expected):
    old=P(expected['controller']);pins=a.RPC_TRANSPORT_NEXT_PINS
    need(expected['controllerPins']==a.RPC_TRANSPORT_PRIOR_PINS and h.old_controller_pins(old)==a.RPC_TRANSPORT_PRIOR_PINS and bool(expected['active']),'RPC_TRANSPORT_PRIOR_SCOPE')
    files={}
    for name,prior in a.RPC_TRANSPORT_PRIOR_PINS.items():
        path=old/P(name).name;h.safe_file(path,(0,));raw=path.read_bytes()
        need(h.sha(raw)==prior,'RPC_TRANSPORT_SOURCE_DRIFT')
        if name=='controller/hosted_application_http.py':raw=rpc_transport_bytes(raw)
        need(h.sha(raw)==pins[name],'RPC_TRANSPORT_SUCCESSOR_DRIFT');files[path.name]=raw
    manifest=''.join(f'{v}  {k}\n' for k,v in sorted(pins.items())).encode()
    return P('/opt/zoebuild-hosting-'+h.sha(manifest)[:16]),files,h.sha(manifest)


def redirect_successor_pins(expected,prior_control,pins):
    """Exact additive protocol transition; no unrelated controller revisions."""
    retained=expected['controllerPins']
    need(set(retained)==set(prior_control)==set(pins) and len(pins)==14 and
         {k for k in retained if retained[k]!=prior_control[k]}=={'controller/production_gateway.py'} and
         {k for k in retained if retained[k]!=pins[k]}==REDIRECT_CLOSURE_DELTA and
         all(re.fullmatch('[a-f0-9]{64}',v) for d in (retained,prior_control,pins) for v in d.values()),
         'GATEWAY_REDIRECT_CLOSURE_DELTA')
    need(bool(expected['active']) and all(not set(x)&{'domainRedirects','showZoeBuildBranding','socialImagePath'} for x in expected['active'].values()),'GATEWAY_REDIRECT_LEGACY_ROUTE_SCOPE')
    manifest=''.join(f'{v}  {k}\n' for k,v in sorted(pins.items())).encode()
    return P('/opt/zoebuild-hosting-'+h.sha(manifest)[:16])


def switch_redirect_protocol(c,m,expected,prior_control,prior_pins,pins,bundle,bundle_sha,run_dir,assert_fenced,record,*,rpc_transport=False,database_rollout=None):
    """Coordinator-only forward gateway/control transaction.

    Keep the independent renewal process issuing legacy grants while the
    listener drains. Move the existing forced keys, revoke the old entry
    point, and prove renewal after revocation. Never change the DB, renewer
    image, owner marker or customer runtime. No automatic replay.
    """
    assert_fenced();a.safe_root(run_dir,True)
    prior_control=P(prior_control);old=P(expected['controller'])
    # DB-bearing handoff is restricted to the exact static-reuse successor.
    # The legacy RPC and redirect transitions retain their original guards.
    database=database_rollout is not None
    occupied=occupied_predecessor(pins) is not None
    shared=rpc_transport or database or occupied
    coverage=static_reuse_scope(expected,pins,database_rollout) if database else None
    scope={'database_coverage':coverage} if database else {}
    if occupied:
        need(not rpc_transport and not database and prior_control==old and
             prior_pins==occupied_predecessor(pins) and bundle is not None,'GATEWAY_OCCUPIED_SCOPE')
        new=occupied_successor(expected,pins)
    elif database:
        need(not rpc_transport and prior_control==old and prior_pins==expected['controllerPins'] and bundle is not None,'STATIC_REUSE_SWITCH_SCOPE')
        new=static_reuse_successor(expected,pins,database_rollout)
    elif rpc_transport:
        new,files,manifest_sha=rpc_successor_files(expected)
        need(prior_pins==a.RPC_TRANSPORT_PRIOR_PINS and pins==a.RPC_TRANSPORT_NEXT_PINS and bundle is None and bundle_sha==manifest_sha and prior_control==old,'RPC_TRANSPORT_SWITCH_SCOPE')
    else:new=redirect_successor_pins(expected,prior_pins,pins)
    need(new not in (old,prior_control) and (shared or old!=prior_control) and
         owner.marker()==b'independent\n' and h.old_controller_pins(prior_control)==prior_pins and
         h.old_controller_pins(old)==expected['controllerPins'],'GATEWAY_REDIRECT_PRIOR_SCOPE')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'GATEWAY_REDIRECT_PUBLISHER')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';h.safe_file(auth,(0,p.pw_uid));original=auth.read_bytes()
    auth_sha=h.sha(original);need(expected['configSha256'][str(auth)]==auth_sha,'GATEWAY_REDIRECT_AUTH_DRIFT')
    replacement=h.rewrite_control_keys(original,str(prior_control),str(new))
    entries=[x for x in original.decode().splitlines() if x.strip() and not x.lstrip().startswith('#')]
    need(len(entries)==2 and sum('--ssh-renewal"' in x for x in entries)==1 and
         h.rewrite_control_keys(replacement,str(new),str(prior_control))==original,'GATEWAY_REDIRECT_KEYS_SCOPE')
    need(h.safe_file(prior_control/control.CONTROL,(0,)).st_mode&0o777==0o644 and
         h.safe_file(old/control.CONTROL,(0,)).st_mode&0o777==(0o644 if shared else 0o600),'GATEWAY_REDIRECT_PRIOR_MODE')
    need(h.retained_platform_snapshot(c,m,verify=True,additional_control=None if shared else prior_control,**scope)==expected,'GATEWAY_REDIRECT_RETAINED_DRIFT')
    if not rpc_transport:files=h.bundle_files(bundle,{**m,'BUNDLE_SHA':bundle_sha},{'controller_pins':pins,'new_controller':str(new)})
    work=run_dir/'occupied-redirect-protocol';need(not os.path.lexists(work),'GATEWAY_REDIRECT_PRIOR_ATTEMPT_REVIEW')
    work.mkdir(mode=0o700);h.sync_dir(run_dir)
    write_exclusive(work/'original-authorized-keys',original,0o600)
    token={'schema':1,'candidate':str(new),'candidate_pins':pins,'prior_control':str(prior_control),
           'prior_pins':prior_pins,'prior_snapshot':expected,'bundle_sha256':bundle_sha,
           'old_auth_sha256':auth_sha,'new_auth_sha256':h.sha(replacement)}
    if database:token['databaseRollout']=database_rollout
    engine.atomic(work/'plan.json',token)
    def phase(label,**details):
        engine.atomic(work/'journal.json',{'schema':1,'plan_sha256':h.sha(control.canonical(token)),'phase':label,**details})
        record('occupied-redirect-protocol-'+label,{})
    def base():
        assert_fenced()
        need(owner.marker()==b'independent\n' and h.old_controller_pins(prior_control)==prior_pins and
             h.old_controller_pins(new)==pins,'GATEWAY_REDIRECT_CONTROL_DRIFT')
    phase('install-intent')
    existed=os.path.lexists(new);h.install_controller(new,files)
    if not existed:control.mode_exact(new/control.CONTROL,0o644,0o600,pins['controller/'+control.CONTROL])
    need(h.safe_file(new/control.CONTROL,(0,)).st_mode&0o777==0o600,'GATEWAY_REDIRECT_CANDIDATE_MODE')
    base();phase('installed')
    phase('listener-intent')
    result=switch(c,m,expected,new,pins,auth_sha,run_dir,assert_fenced,record,
                  renewal_control=prior_control,renewal_control_pins=prior_pins,**({'database_rollout':database_rollout} if database else {}))
    selected=result['after'];phase('listener-selected',snapshot=selected)
    base();need(h.retained_platform_snapshot(c,m,verify=True,additional_control=prior_control,**scope)==selected and
                auth.read_bytes()==original,'GATEWAY_REDIRECT_LISTENER_DRIFT')
    control.fresh_grants(p,prior_control,expected['active'],**scope)
    phase('keys-intent')
    control.mode_exact(new/control.CONTROL,0o600,0o644,pins['controller/'+control.CONTROL])
    h.replace_exact(auth,original,replacement,(0,p.pw_uid))
    phase('keys-selected')
    base();need(auth.read_bytes()==replacement,'GATEWAY_REDIRECT_KEYS_DRIFT')
    phase('revoke-intent')
    control.mode_exact(prior_control/control.CONTROL,0o644,0o600,prior_pins['controller/'+control.CONTROL])
    control.old_processes_drained(p.pw_uid,prior_control/control.CONTROL)
    phase('prior-revoked')
    base();after_ms=time.time_ns()//1000000
    control.fresh_grants(p,new,expected['active'],after_ms=after_ms,**scope)
    after=h.retained_platform_snapshot(c,m,verify=True,**scope)
    control.retained_equal(selected,after,auth,h.sha(replacement))
    need(h.safe_file(new/control.CONTROL,(0,)).st_mode&0o777==0o644 and
         h.safe_file(prior_control/control.CONTROL,(0,)).st_mode&0o777==0o600 and
         auth.read_bytes()==replacement and owner.marker()==b'independent\n','GATEWAY_REDIRECT_FINAL_SCOPE')
    phase('passed',snapshot=after)
    return {'schema':1,'before':expected,'after':after,'gateway':result,
            'legacy_grants_preserved':True,'prior_control_revoked':True,'customer_containers_replaced':False}


def reuseport_recovery_preflight(c,m,expected,selected,pins,auth_sha,run_dir,assert_fenced,original_journal_sha256):
    """Read-only reconciliation of the observed single-listener interruption."""
    assert_fenced();a.safe_root(run_dir,True);need(re.fullmatch(r'[a-f0-9]{64}',original_journal_sha256),'GATEWAY_RECOVERY_JOURNAL_PIN')
    old=P(expected['controller']);new=P(selected);need(old!=new and owner.marker()==b'independent\n','GATEWAY_SWITCH_OWNER')
    p,_=a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys';need(h.old_controller_pins(new)==pins,'GATEWAY_CANDIDATE_CLOSURE')
    before=h.retained_platform_snapshot(c,m,additional_control=new);control.retained_equal(expected,before,auth,auth_sha)
    work=run_dir/'occupied-gateway-transition';a.safe_root(work,True)
    for name in ('original.service','candidate.service','temporary.service','journal.json'):a.safe_root(work/name)
    original=(work/'original.service').read_bytes();candidate=(work/'candidate.service').read_bytes();temporary=(work/'temporary.service').read_bytes();journal_raw=(work/'journal.json').read_bytes();need(h.sha(journal_raw)==original_journal_sha256,'GATEWAY_RECOVERY_JOURNAL_DRIFT');journal=engine.read(work/'journal.json')
    expected_candidate,expected_temporary=unit_bytes(original,old,new)
    need(candidate==expected_candidate and temporary==expected_temporary and journal=={'schema':1,'phase':'reuseport-intent','before':before,'candidate_unit_sha256':h.sha(candidate),'temporary_unit_sha256':h.sha(temporary),'old_process':journal.get('old_process'),'activation_authorized':False},'GATEWAY_RECOVERY_ARTIFACT_DRIFT')
    need(h.UNIT.read_bytes()==original and not os.path.lexists(TEMP_UNIT),'GATEWAY_RECOVERY_LATER_MUTATION')
    old_process=journal['old_process'];same(c,old_process)
    with listener(c,old_process,[old_process]) as s:need(s.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEPORT)==1,'GATEWAY_RECOVERY_REUSEPORT_STATE')
    return original,candidate,temporary,journal,old_process


def resume_reuseport_intent(c,m,expected,selected,pins,auth_sha,run_dir,assert_fenced,record,original_journal_sha256):
    """Resume only the reconciled single-listener EINVAL interruption.

    The caller archives both failed journals first. No migration, owner
    transfer, Runner replacement, unit replacement or temporary service may
    have followed the recorded reuse-port intent.
    """
    original,candidate,temporary,journal,old_process=reuseport_recovery_preflight(c,m,expected,selected,pins,auth_sha,run_dir,assert_fenced,original_journal_sha256)
    work=run_dir/'occupied-gateway-transition'
    journal.update(phase='reuseport-reconciled',recovery_of_sha256=original_journal_sha256);engine.atomic(work/'journal.json',journal);record('occupied-gateway-reuseport-reconciled',{})
    new=P(selected)
    return transaction(c,m,expected,new,pins,auth_sha,run_dir,original,candidate,temporary,journal,old_process,assert_fenced,record)


def proof(c,m,expected,receipt,pins,selected,auth_sha,renewal_control=None):
    need(receipt['schema']==1 and receipt['customer_containers_replaced'] is False and not os.path.lexists(TEMP_UNIT),'GATEWAY_RECEIPT_SCOPE')
    observed=h.retained_platform_snapshot(c,m,additional_control=renewal_control) if renewal_control is not None else h.retained_platform_snapshot(c,m);stable(expected,observed,auth_sha,receipt['candidate_unit_sha256'],pins,P(selected));need(observed==receipt['after'],'GATEWAY_RECEIPT_DRIFT')
    same(c,receipt['process']);probe(c,receipt['process'],[receipt['process']],m['HOSTING_DOMAIN']);return observed
