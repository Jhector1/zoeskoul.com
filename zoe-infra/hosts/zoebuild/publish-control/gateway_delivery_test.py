"""Transport regressions. The benchmark uses these same fenced fixtures."""
import concurrent.futures
import hashlib
import http.client as client
import copy
import os
import threading
import time
import unittest
from unittest.mock import patch

import production_gateway_test as fixtures
import production_gateway as prod
import production_route_grants as grants
import publication_http as http
import publication_runtime as core

AUDIO = b'ftypM4A ' + bytes(range(256))*1024
PDF = b'%PDF-1.7\n' + b'x'*131072
JS = b'console.log("test");'*2048
CSS = b'body{color:green}'*512
def media(data, ext):
    return '/media/'+hashlib.sha256(data).hexdigest()[:24]+'.'+ext

ASSETS = {media(AUDIO,'m4a'): AUDIO, media(PDF,'pdf'): PDF,
          '/assets/app.js': JS, '/assets/app.css': CSS}
MIMES = ['audio/mp4','application/pdf','text/javascript','text/css']


def start(case, server):
    t = threading.Thread(target=server.serve_forever,args=(.01,),daemon=True)
    t.start()
    case.addCleanup(server.server_close)
    case.addCleanup(t.join,2)
    case.addCleanup(server.shutdown)
    return server


def get(server, path='/', method='GET', host='alpha.fixture.app', **headers):
    c = client.HTTPConnection(*server.server_address,timeout=12)
    try:
        c.request(method,path,headers={'Host':host,**headers})
        r = c.getresponse()
        return r.status,dict(r.getheaders()),r.read()
    finally:
        c.close()


class Admission(unittest.TestCase):
    def test_exact_predecessor_silently_dropped_fifth(self):
        import importlib.util
        from pathlib import Path
        path=Path(__file__).resolve().parents[1]/'production/deployment/recovery-evidence/publication_http.5afd02df.py'
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),
                         '5afd02df7553edb1dc5263277c7f0e4244f72d87c79c1c80b826384bf9ca3330')
        spec=importlib.util.spec_from_file_location('predecessor',path)
        legacy=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(legacy)
        barrier=threading.Barrier(5)
        release=threading.Event()
        def hold(*_):
            barrier.wait(5)
            release.wait(5)
            return 200,'text/plain',None,b'ok'
        server=start(self,legacy.Gateway(('127.0.0.1',0),{'test':'p'},hold,host_parser=lambda *_:'test'))
        with concurrent.futures.ThreadPoolExecutor(4) as pool:
            try:
                clients=[pool.submit(get,server) for _ in range(4)]
                barrier.wait(5)
                with self.assertRaises((client.RemoteDisconnected,ConnectionResetError)):get(server)
            finally:release.set()
            self.assertEqual([f.result()[0] for f in clients],[200]*4)

    def test_timed_queue_and_header_limits(self):
        policy=http.Policy(4)
        policy.wait=.05
        server=start(self,http.Gateway(('127.0.0.1',0),{'test':'p'},lambda *_:(200,'text/plain',None,b'ok'),
                     host_parser=lambda *_:'test',policy=policy))
        import contextlib
        with contextlib.ExitStack() as stack:
            for _ in range(4):
                self.assertTrue(stack.enter_context(server.ordinary.slot(time.monotonic()+1)))
            status,h,body=get(server)
            self.assertEqual((status,h['Retry-After'],body),(503,'1',b''))
        self.assertEqual(get(server,**{'A':'a'*40000,'B':'b'*40000})[0],431)
        self.assertEqual(get(server)[0],200)

    def test_width_resources(self):
        for value in (0,1,3,5,33,64,True,'16'):
            with self.assertRaises(ValueError):http.Policy(value)
        for args in ((10,1000,-1),(2000,12,-1),(2000,1000,1024)):
            with self.assertRaises(ValueError):http.Policy(8).validate(*args)

    def test_four_busy_queue_full_and_recovery(self):
        barrier = threading.Barrier(5)
        release = threading.Event()
        def hold(*args):
            if not release.is_set():
                barrier.wait(4)
                release.wait(5)
            return 200,'text/plain',None,b'ok'
        policy=http.Policy(4)
        policy.connections=5
        server=start(self,http.Gateway(('127.0.0.1',0),{'test':'p'},hold,
                     host_parser=lambda *_:'test',policy=policy))
        with concurrent.futures.ThreadPoolExecutor(5) as pool:
            try:
                clients=[pool.submit(get,server) for _ in range(4)]
                barrier.wait(4)
                clients.append(pool.submit(get,server))
                deadline=time.monotonic()+2
                while not server.ordinary.waiting:
                    self.assertLess(time.monotonic(),deadline)
                    time.sleep(.005)
                status,headers,body=get(server)
                self.assertEqual((status,headers['Retry-After'],headers['Connection'],body),(503,'1','close',b''))
            finally:release.set()
            self.assertEqual([f.result()[0] for f in clients],[200]*5)
        self.assertEqual(get(server)[0],200)


class Delivery(unittest.TestCase):
    def setUp(self):
        f=self.f=fixtures.ProductionGateway()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.files={'client'+k:v for k,v in ASSETS.items()}
        self.files['server/server.js']=b'export default {fetch(r){return Response.json({dynamic:true})}}'
        digest=hashlib.sha256()
        for k,v in sorted(self.files.items()):digest.update(k.encode()+b'\0'+v+b'\0')
        f.op['target']['artifactHash']=f.grant['artifactHash']=digest.hexdigest()
        f.grant['customHostnames']=['www.customer.com']
        self.release=f.root/f.grant['objectSha256']
        self.release.mkdir(mode=0o700)
        core.materialize(self.release/'dist',self.files)
        self.addCleanup(core.cleanup_dist,self.release/'dist')
        f.commit()
        grants.install(f.root,f.entry,f.grant)
        self.bound=patch.object(f.routes,'bound_runtime',return_value=([], 'a'*64))
        self.binding=self.bound.start()
        self.addCleanup(self.bound.stop)
        self.server=self.listen(8)

    def listen(self,width):
        r=self.f.routes
        return start(self,prod.CommittedGateway(('127.0.0.1',0),{},fetch=r.fetch,
            lookup=r.lookup,guard=r.guard,application_http=True,public_domain=r.domain,
            request_host_parser=r.resolve_request,stream_fetch=r.stream_fetch,
            websocket_fetch=r.websocket_fetch,asset_fetch=r.asset_fetch,policy=http.Policy(width)))

    def test_parity_ranges_and_validators(self):
        for (path,data),mime in zip(ASSETS.items(),MIMES):
            for host in ('alpha.fixture.app','www.customer.com'):
                status,h,body=get(self.server,path,host=host)
                self.assertEqual((status,h['Content-Type'],hashlib.sha256(body).digest()),
                                 (200,mime,hashlib.sha256(data).digest()))
                self.assertIn('must-revalidate',h['Cache-Control'])
                status,head,body=get(self.server,path,'HEAD',host)
                self.assertEqual((status,head['Content-Length'],body),(200,str(len(data)),b''))
                for value,expected in [('0-12',data[:13]),('-7',data[-7:]),('5-',data[5:])]:
                    status,part,body=get(self.server,path,host=host,Range='bytes='+value)
                    self.assertEqual((status,int(part['Content-Length']),body),(206,len(expected),expected))
                for headers,expected in [({'Range':'bytes=-0'},416),({'Range':'bytes=9999999-'},416),
                    ({'If-None-Match':'W/'+h['ETag']},304),({'If-Match':'"old"'},412),
                    ({'If-Modified-Since':h['Last-Modified']},304),
                    ({'If-Range':'"old"','Range':'bytes=1-3'},200),
                    ({'If-Range':h['ETag'],'Range':'bytes=1-3'},206)]:
                    self.assertEqual(get(self.server,path,host=host,**headers)[0],expected)

    def test_origin_and_release_fences(self):
        path=next(iter(ASSETS))
        self.assertEqual(get(self.server,path)[0],200)
        self.assertEqual(get(self.server,path,host='beta.fixture.app')[0],404)
        f=self.f
        renewed={**f.grant,'issuedAtMs':f.now+1,'expiresAtMs':f.now+10001}
        grants.install(f.root,f.entry,renewed)
        self.assertEqual(get(self.server,path)[0],200)
        self.binding.return_value=None
        self.assertEqual(get(self.server,path)[0],404)
        self.binding.return_value=([], 'a'*64)
        def revoke(*_):
            (f.root/'runtime-grants/route.json').unlink()
            return self.binding.return_value
        self.binding.side_effect=revoke
        self.assertEqual(get(self.server,path)[0],404)
        self.assertEqual(get(self.server,path)[0],404)

    def test_untrusted_paths_and_cache_tamper(self):
        for path in ('/server/server.js','/.env','/assets/.env.js','/assets/x.map',
                     '/assets/../server.js','/assets/%2e%2e/x.js','/media/private.pdf',
                     '/src/app.ts','/api/x.js','/assets/x.json','/assets/media.m4a'):
            self.assertIsNone(prod.asset_path({'path':path,'method':'GET','length':0}))
        path='/assets/app.js'
        self.assertEqual(get(self.server,path)[0],200)
        target=self.release/('dist/client'+path)
        target.chmod(0o600)
        target.write_bytes(b'x'*len(JS))
        target.chmod(0o444)
        self.assertEqual(get(self.server,path)[0],502)
        target.parent.chmod(0o755)
        target.unlink()
        target.symlink_to(self.release/'dist/server/server.js')
        target.parent.chmod(0o555)
        self.assertEqual(get(self.server,path)[0],502)

    def test_committed_transition_and_project_isolation(self):
        f=self.f
        path='/assets/app.js'
        old=get(self.server,path)[1]['ETag']
        def publish(project,host,digest,data,first):
            entry=copy.deepcopy(f.entry)
            entry['host']=host
            op=entry['operation']
            op.update(projectId=project,operationId='op-'+project,expectedGeneration='0' if first else '1')
            files={**self.files,'client'+path:data}
            sha=hashlib.sha256()
            for k,v in sorted(files.items()):sha.update(k.encode()+b'\0'+v+b'\0')
            op['target'].update(deploymentId='deployment-'+project,sourceVersion=2,
                                objectSha256=digest,artifactHash=sha.hexdigest())
            root=prod.runtime.roots(f.home,project)[2]
            if first:
                prod.runtime.private_dir(root,True)
                with patch.object(core,'ROOT',root):
                    fixtures.committed.initialize({'projectId':project})
            release=root/digest
            release.mkdir(mode=0o700)
            core.materialize(release/'dist',files)
            self.addCleanup(core.cleanup_dist,release/'dist')
            fixtures.FencedState(root,project).apply(op,lambda expected:expected)
            f.cfg['projects'][project]=entry
            now=time.time_ns()//1000000
            grant={**f.grant,**op['target'],'projectId':project,'hostname':host,'customHostnames':[],
                   'operationId':op['operationId'],'fence':'1' if first else '2',
                   'activatedAt':fixtures.committed.read_runtime(root,project)['activation']['activatedAt'],
                   'issuedAtMs':now,'expiresAtMs':now+10000}
            grants.install(root,entry,grant)
        publish('project-other','beta.sites.zoebuild.test','d'*64,b'beta',True)
        self.assertEqual(get(self.server,path,host='beta.fixture.app')[2],b'beta')
        self.assertEqual(get(self.server,path)[2],JS)
        publish(f.project,f.host,'e'*64,b'next',False)
        status,h,body=get(self.server,path,**{'If-None-Match':old})
        self.assertEqual((status,body),(200,b'next'))
        self.assertNotEqual(old,h['ETag'])
        self.assertEqual(get(self.server,path,host='www.customer.com')[0],404)
        self.assertEqual(get(self.server,path,host='beta.fixture.app')[2],b'beta')

    def test_real_stream_and_websocket_during_static_burst(self):
        stream=fixtures.ProductionStreaming()
        ws=fixtures.ProductionWebSocket()
        for fixture in (stream,ws):
            fixture.setUp()
            self.addCleanup(fixture.doCleanups)
        self.server.stream_fetch=stream.server.stream_fetch
        self.server.websocket_fetch=ws.server.websocket_fetch
        c=client.HTTPConnection(*self.server.server_address,timeout=5)
        self.addCleanup(c.close)
        c.request('GET','/events',headers={'Host':'alpha.fixture.app','Accept':'text/event-stream'})
        r=c.getresponse()
        self.assertEqual(r.read(5),b'first')
        with patch.object(ws,'server',self.server):
            sock,headers=ws.handshake()
        self.assertIn(b'101 ',headers)
        try:
            with concurrent.futures.ThreadPoolExecutor(32) as pool:
                self.assertTrue(all(pool.map(lambda _:get(self.server,'/assets/app.js')[2]==JS,range(32))))
            self.assertEqual(self.server.process_capacity.available,2)
        finally:
            sock.close()
            stream.gate.set()
        self.assertEqual(r.read(),b'second')

    def test_static_with_occupied_relay_pools(self):
        with self.server.websockets.slot(time.monotonic()+1), self.server.events.slot(time.monotonic()+1):
            with concurrent.futures.ThreadPoolExecutor(32) as pool:
                for n in (8,16,32):
                    self.assertEqual(list(pool.map(lambda _:get(self.server,'/assets/app.css')[2]==CSS, range(n))),[True]*n)

if __name__=='__main__':unittest.main()
