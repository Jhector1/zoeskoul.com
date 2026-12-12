"""Candidate committed-only gateway. Never start alongside a publisher cutover implicitly."""
import argparse, base64, contextlib, json, os, pathlib, re, selectors, subprocess, sys, threading, time

import hosted_application_http as app_http

MAX_REQUEST = app_http.MAX_FRAME
MAX_SESSIONS = 4
PER_PROJECT = 2
IDLE_SECONDS = 30
RELAY_PROGRAM = app_http.RELAY_PROGRAM

class LineProcess:
    """One request at a time, bounded IPC in both directions; no implicit retry."""
    def __init__(self, argv, limit, timeout):
        self.limit, self.timeout = limit, timeout
        self.p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, bufsize=0)
        os.set_blocking(self.p.stdin.fileno(), False)
        os.set_blocking(self.p.stdout.fileno(), False)
    def exchange(self, value):
        raw = json.dumps(value, separators=(',', ':'), allow_nan=False).encode()+b'\n'
        if len(raw)>MAX_REQUEST or self.p.poll() is not None: raise RuntimeError('IPC_REQUEST_DENIED')
        deadline=time.monotonic()+self.timeout
        def wait(fd, events):
            with selectors.DefaultSelector() as sel:
                sel.register(fd,events)
                left=deadline-time.monotonic()
                if left<=0 or not sel.select(left): raise TimeoutError('IPC_DEADLINE')
        fd=self.p.stdin.fileno(); view=memoryview(raw)
        while view:
            wait(fd,selectors.EVENT_WRITE)
            try: count=os.write(fd,view)
            except BlockingIOError: continue
            if count<=0: raise RuntimeError('IPC_WRITE_FAILED')
            view=view[count:]
        chunks=bytearray(); fd=self.p.stdout.fileno()
        while True:
            wait(fd,selectors.EVENT_READ)
            try: part=os.read(fd,65536)
            except BlockingIOError: continue
            if not part: raise RuntimeError('IPC_EOF')
            chunks.extend(part)
            if len(chunks)>self.limit: raise RuntimeError('IPC_LIMIT')
            if b'\n' in part:
                if chunks.find(b'\n')!=len(chunks)-1: raise RuntimeError('IPC_EXTRA_DATA')
                return bytes(chunks[:-1])
    def close(self):
        self.p.stdin.close()
        try: self.p.wait(timeout=1)
        except subprocess.TimeoutExpired:
            self.p.terminate()
            try: self.p.wait(timeout=1)
            except subprocess.TimeoutExpired: self.p.kill();self.p.wait(timeout=2)
        finally: self.p.stdout.close()


class RuntimeRelay:
    def __init__(self, pilot, gateway, public_domain=None):
        self.pilot,self.gateway=pilot,gateway
        self.public_domain=public_domain
        self.current=None;self.channel=None
        self.starts=0;self.approved=None
    def close(self):
        channel=self.channel;self.channel=None;self.current=None
        if channel: channel.close()
    def fetch(self,d,name,path,method,frame,host):
        p=self.pilot
        app_http.validate_request(frame,host,self.public_domain)
        if frame['method']!=method or frame['path']!=path or not p.safe_path(path): raise ValueError('RELAY_REQUEST_DENIED')
        # Use the exact container ID from the existing successful verification,
        # not a second lookup by a potentially reused container name.
        if self.approved is None or self.approved[:2]!=(str(p.ROOT),name): raise RuntimeError('RELAY_CONTAINER_NOT_VERIFIED')
        cid=self.approved[2]
        if not isinstance(cid,str) or not re.fullmatch('[a-f0-9]{64}',cid): raise RuntimeError('RELAY_CONTAINER_ID')
        key=(tuple(d),str(p.ROOT),name,cid,frame['origin'])
        if key!=self.current or not self.channel or self.channel.p.poll() is not None:
            self.close()
            self.channel=LineProcess(d+['exec','-i',cid,'node','-e',RELAY_PROGRAM,frame['origin']],app_http.MAX_REPLY,16)
            self.current=key; self.starts+=1
        try:
            return app_http.decode_response(self.channel.exchange(frame),self.public_domain)
        except BaseException:
            self.close();raise


def committed_guard(gateway,host,project):
    guard=gateway.serving_guard(host,project)
    return guard if guard is not None and guard[0]=='fenced' else None


class BoundWorker:
    """A single isolated process, one fixed project, no concurrent ROOT switching."""
    def __init__(self,project,pilot,gateway,public_domain=None):
        if not pilot.ID.fullmatch(project): raise ValueError('PROJECT_ID')
        self.project,self.pilot,self.gateway=project,pilot,gateway
        self.public_domain=public_domain
        self.root=pilot.ROOT;self.relay=RuntimeRelay(pilot,gateway,public_domain)
    def close(self):self.relay.close()
    def request(self,host,method,path,frame):
        app_http.validate_request(frame,host,self.public_domain)
        if method!=frame['method'] or path!=frame['path']:raise ValueError('WORKER_REQUEST')
        p,g=self.pilot,self.gateway
        p.ROOT=self.root
        verify=p.verify_container
        self.relay.approved=None
        try:
            before=committed_guard(g,host,self.project)
            if before is None: self.relay.close();return None
            def verified(info,dist,digest,image_id,*args,**kwargs):
                result=verify(info,dist,digest,image_id,*args,**kwargs)
                if digest==before[1]['objectSha256'] and pathlib.Path(dist)==p.ROOT/digest/'dist':
                    self.relay.approved=(str(p.ROOT),p.deployment_name(digest),info.get('Id'))
                return result
            p.verify_container=verified
            result=g.worker(host,self.project,method,path,database_routes=True,application_fetch=lambda d,n,pth,m:self.relay.fetch(d,n,pth,m,frame,host))
            p.ROOT=self.root
            if result is None or committed_guard(g,host,self.project)!=before:
                self.relay.close();return None
            return result
        except BaseException:
            self.relay.close();raise
        finally:
            p.verify_container=verify;p.ROOT=self.root;self.relay.approved=None


def worker_loop(project,pilot,gateway,public_domain=None):
    worker=BoundWorker(project,pilot,gateway,public_domain)
    try:
        while True:
            # No indefinite relay leak if the supervising process disappears.
            with selectors.DefaultSelector() as sel:
                sel.register(sys.stdin.buffer,selectors.EVENT_READ)
                if not sel.select(IDLE_SECONDS):return
            raw=sys.stdin.buffer.readline(MAX_REQUEST+1)
            if not raw:return
            if len(raw)>MAX_REQUEST or not raw.endswith(b'\n'):raise ValueError('WORKER_FRAME')
            req=pilot.unique_json(raw)
            if not isinstance(req,list) or len(req)!=4 or not all(isinstance(x,str) for x in req[:3]):raise ValueError('WORKER_REQUEST')
            result=worker.request(*req)
            sys.stdout.buffer.write(app_http.encode_response(result,public_domain)+b'\n');sys.stdout.buffer.flush()
    finally:worker.close()


class WorkerPool:
    """Bounded project-specific sessions; no waiting queue and no retry on error."""
    def __init__(self,factory,decode,public_domain=None):
        self.factory,self.decode=factory,decode
        self.public_domain=public_domain
        self.lock=threading.Lock();self.sessions=[];self.closed=False
    def fetch(self,host,project,method,path,frame):
        app_http.validate_request(frame,host,self.public_domain)
        if method!=frame['method'] or path!=frame['path']:raise ValueError('POOL_REQUEST')
        with self.lock:
            if self.closed:raise RuntimeError('POOL_CLOSED')
            now=time.monotonic()
            for item in list(self.sessions):
                if not item['busy'] and (now-item['last']>=IDLE_SECONDS or item['channel'].p.poll() is not None):
                    self.sessions.remove(item);item['channel'].close()
            item=next((i for i in self.sessions if i['project']==project and not i['busy']),None)
            if item is None:
                if len(self.sessions)>=MAX_SESSIONS or sum(i['project']==project for i in self.sessions)>=PER_PROJECT:raise RuntimeError('POOL_BUSY')
                item={'project':project,'channel':self.factory(project),'busy':False,'last':now};self.sessions.append(item)
            item['busy']=True
        failed=True
        try:
            result=self.decode(item['channel'].exchange([host,method,path,frame]));failed=False;return result
        finally:
            with self.lock:
                if failed or self.closed:
                    if item in self.sessions:self.sessions.remove(item)
                    item['channel'].close()
                else:item['busy']=False;item['last']=time.monotonic()
    def close(self):
        with self.lock:
            self.closed=True
            for item in list(self.sessions):
                if not item['busy']:
                    self.sessions.remove(item);item['channel'].close()


def main():
    import control,hosted_gateway as gateway,pilot
    parser=argparse.ArgumentParser();mode=parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--worker-project');mode.add_argument('--serve-candidate',action='store_true');args=parser.parse_args()
    control.configuration() # preserve development-only host guard
    if args.worker_project:
        worker_loop(args.worker_project,pilot,gateway);return
    path=str(pathlib.Path(__file__).resolve())
    pool=WorkerPool(lambda project:LineProcess([sys.executable,'-B',path,'--worker-project',project],app_http.MAX_REPLY,60),app_http.decode_response)
    try:
        with gateway.Gateway(('127.0.0.1',33109),{},fetch=pool.fetch,
                             lookup=lambda host:gateway.configured(True)[1].get(host),
                             guard=lambda h,p:committed_guard(gateway,h,p),application_http=True) as server:
            server.serve_forever()
    finally:pool.close()

if __name__=='__main__':main()
