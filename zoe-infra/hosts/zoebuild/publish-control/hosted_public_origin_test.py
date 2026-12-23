"""Exercise public HTTPS origin projection without activating a public listener."""
import base64
import http.client
import json
import pathlib
import subprocess
import tempfile
import threading
import time
import unittest
import socket

import hosted_application_http as app
import hosted_gateway as gateway
from hosted_fast_gateway import LineProcess, WorkerPool
from publication_http import Gateway as PublicationGateway

DOMAIN='fixture.app'
HOST='alpha.sites.zoebuild.test'
PUBLIC='alpha.fixture.app'
ORIGIN='https://'+PUBLIC
PROJECT='project-alpha'

def frame(origin=ORIGIN,method='POST',headers=None):
    return {'method':method,'path':'/api','origin':origin,'headers':headers or [],'body':base64.b64encode(b'abc' if method=='POST' else b'').decode()}

class OriginPolicy(unittest.TestCase):
    def test_projection_and_exact_domain(self):
        self.assertEqual(app.canonical_host(PUBLIC,DOMAIN),HOST)
        self.assertEqual(app.application_origin(HOST,DOMAIN),ORIGIN)
        self.assertEqual(app.application_origin(HOST),'http://'+HOST)
        for host in (PUBLIC+'.evil.com','a.b.'+DOMAIN,DOMAIN,PUBLIC+':443',PUBLIC.upper(),HOST,'alpha.xn--fixture.app'):
            with self.subTest(host=host),self.assertRaises(ValueError):app.canonical_host(host,DOMAIN)
        for domain in ('localhost','https://fixture.app','fixture.app:443','a.fixture.app','xn--fixture.app','fixture.app\n'):
            with self.subTest(domain=domain),self.assertRaises(ValueError):app.validate_public_domain(domain)
    def test_public_frame_requires_exact_origin(self):
        self.assertEqual(app.validate_request(frame(),HOST,DOMAIN),frame())
        for origin in ('http://'+PUBLIC,'https://beta.fixture.app','http://'+HOST,ORIGIN+'/'):
            with self.subTest(origin=origin),self.assertRaises(ValueError):app.validate_request(frame(origin),HOST,DOMAIN)
        with self.assertRaises(ValueError):app.validate_request(frame(headers=[['origin','https://beta.fixture.app']]),HOST,DOMAIN)
        with self.assertRaises(ValueError):app.validate_request(frame(),HOST)
    def test_secure_host_only_cookies(self):
        def response(cookie):return (200,'application/json','',b'{}',[['set-cookie',cookie]])
        r=response('sid=x; Path=/; Secure; HttpOnly; SameSite=Lax')
        self.assertEqual(app.decode_response(app.encode_response(r,DOMAIN),DOMAIN),r)
        for cookie in ('sid=x; Path=/','sid=x; Secure; Domain=.fixture.app','sid=x; Secure=true','sid=x; Secure; dOmAiN = alpha.fixture.app'):
            with self.subTest(cookie=cookie),self.assertRaises(ValueError):app.encode_response(response(cookie),DOMAIN)
        self.assertEqual(app.decode_response(app.encode_response(response('sid=x'))),response('sid=x'))
    def test_private_committed_listener_required(self):
        for address,http in ((('127.0.0.1',0),False),(('0.0.0.0',0),True)):
            with self.assertRaises(ValueError):gateway.Gateway(address,{},lookup=lambda _:PROJECT,guard=lambda *_:('fenced','v1'),application_http=http,public_domain=DOMAIN)
    def test_pool_origin_policy(self):
        class Channel:
            class Process:
                def poll(self):return None
            p=Process()
            def exchange(self,v):return json.dumps(v).encode()
            def close(self):pass
        pool=WorkerPool(lambda _:Channel(),json.loads,DOMAIN)
        try:
            self.assertEqual(pool.fetch(HOST,PROJECT,'POST','/api',frame()),[HOST,'POST','/api',frame()])
            with self.assertRaises(ValueError):pool.fetch(HOST,PROJECT,'POST','/api',frame('https://beta.fixture.app'))
        finally:pool.close()

class Gateway(unittest.TestCase):
    def test_public_host_and_origin_reach_canonical_grant(self):
        seen=[]
        def fetch(host,project,method,path,f):
            seen.append((host,project,f))
            cookie='sid=x; Secure; Path=/' if path!='/bad' else 'sid=x; Path=/'
            return 200,'text/plain','',b'ok',[['set-cookie',cookie]]
        # Public-origin projection belongs to the shared publication HTTP
        # adapter. The development gateway installs a private-only host parser.
        server=PublicationGateway(('127.0.0.1',0),{},fetch=fetch,lookup=lambda h:PROJECT if h==HOST else None,guard=lambda *_:('fenced','v1'),application_http=True,public_domain=DOMAIN)
        thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
        def req(host=PUBLIC,origin=ORIGIN,path='/api'):
            c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=2)
            try:
                c.request('POST',path,body=b'abc',headers={'Host':host,'Origin':origin,'X-Forwarded-Host':'evil.app','X-Forwarded-Proto':'http','X-ZoeBuild-Application-Origin':'https://evil.app'})
                r=c.getresponse();return r.status,r.read()
            finally:c.close()
        try:
            self.assertEqual(req(),(200,b'ok'));self.assertEqual(seen[0],(HOST,PROJECT,frame(headers=[['origin',ORIGIN]])))
            self.assertEqual(req(host=HOST)[0],400);self.assertEqual(req(origin='https://beta.fixture.app')[0],400)
            self.assertEqual(req(host='beta.fixture.app',origin='https://beta.fixture.app')[0],404)
            self.assertEqual(len(seen),1);self.assertEqual(req(path='/bad')[0],502)
        finally:server.shutdown();thread.join(2);server.server_close()

class NodeRuntime(unittest.TestCase):
    def test_actual_wrapper_and_relay(self):
        repo=pathlib.Path(__file__).resolve().parents[4]
        ts=repo/'apps/runner/src/services/build/tanstackWorkerRuntimePolicy.ts'
        mime=repo/'packages/build-contracts/src/websiteBinaryAssets.ts'
        command=subprocess.check_output(['node','--experimental-strip-types','--input-type=module','-e',f'import {{workerSmokeCommand}} from {json.dumps(ts.as_uri())};import {{WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION}} from {json.dumps(mime.as_uri())};console.log(JSON.stringify(workerSmokeCommand({{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",files:[{{path:"server/server.js",data:"YQ=="}}]}},WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION)))'],text=True)
        argv=json.loads(command)
        with tempfile.TemporaryDirectory() as td:
            dist=pathlib.Path(td)/'dist';(dist/'server').mkdir(parents=True);(dist/'client').mkdir();(dist/'package.json').write_text('{"type":"module"}')
            (dist/'server'/'server.js').write_text("export default {async fetch(r){return Response.json({url:r.url,body:await r.text(),forwarded:r.headers.get('x-zoebuild-application-origin')},{headers:{'set-cookie':'sid=x; Secure; Path=/'}})}}")
            # Only the fixture filesystem root and listen port differ from the real wrapper.
            with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
            argv[3]=argv[3].replace("'/workspace/dist'",json.dumps(str(dist))).replace('const port=5173;',f'const port={port};')
            server=subprocess.Popen(argv+[ORIGIN],stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            try:
                deadline=time.monotonic()+5
                while True:
                    if server.poll() is not None:self.fail(server.stderr.read().decode())
                    try:
                        with socket.create_connection(('127.0.0.1',port),timeout=.1):break
                    except OSError:
                        if time.monotonic()>deadline:self.fail('wrapper did not start')
                        time.sleep(.03)
                relay=LineProcess(['node','-e',app.RELAY_PROGRAM.replace('port:5173',f'port:{port}'),ORIGIN],app.MAX_REPLY,3)
                try:
                    result=app.decode_response(relay.exchange(frame()),DOMAIN)
                    self.assertEqual(result[0],200);self.assertEqual(json.loads(result[3]),{'url':ORIGIN+'/api','body':'abc','forwarded':None})
                    with self.assertRaises(RuntimeError):relay.exchange(frame('https://beta.fixture.app'))
                finally:relay.close()
                c=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
                try:
                    c.request('GET','/',headers={'X-ZoeBuild-Application-Origin':'https://beta.fixture.app'});r=c.getresponse();self.assertEqual(r.status,400);r.read()
                finally:c.close()
            finally:
                server.terminate();server.communicate(timeout=5)

if __name__=='__main__':unittest.main()
