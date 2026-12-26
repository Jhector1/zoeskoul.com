import copy
import http.client
import hashlib
import hmac
from email.message import Message
import io
import json
import os
import socket
import socketserver
import subprocess
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import hosted_application_http as app
import publication_http as gateway
import publication_state as committed
import production_runtime as runtime
import production_route_grants as grants
import production_gateway as prod
from fenced_state import FencedState
import publication_state as control
import publication_runtime as pilot

class ProductionGateway(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name).resolve();self.project='project-route';self.host='alpha.sites.zoebuild.test';self.domain='fixture.app'
        _,_,self.root=runtime.roots(self.home,self.project,True);runtime.private_dir(self.root,True)
        self.op={'operationId':'operation-route','projectId':self.project,'action':'publish','expectedGeneration':'0','target':{'deploymentId':'deployment-route','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64}}
        self.entry={'host':self.host,'operation':self.op,'snapshotSha256':'c'*64,'databaseRequired':False}
        self.cfg={'publicDomain':self.domain,'image':'image','revision':'revision','projects':{self.project:self.entry}}
        self.state=FencedState(self.root,self.project)
        with patch.object(pilot,'ROOT',self.root):
            import publication_state as fenced
            fenced.initialize({'projectId':self.project})
        self.routes=prod.Routes(self.domain,self.home,os.getuid())
        p=patch.object(runtime,'read_config',return_value=self.cfg);p.start();self.addCleanup(p.stop)
        self.now=time.time_ns()//1000000
        self.grant={**self.op['target'],'projectId':self.project,'ownerId':'owner-route','hostname':self.host,'operationId':self.op['operationId'],'fence':'1','snapshotSha256':self.entry['snapshotSha256'],'activatedAt':'2026-12-11T00:00:00.000000+00:00','databaseRequired':False,'customHostnames':[],'issuedAtMs':self.now,'expiresAtMs':self.now+10000}

    @unittest.skipUnless(hasattr(socket, 'SO_REUSEPORT'), 'needs SO_REUSEPORT')
    def test_committed_gateway_can_share_listener_on_python310(self):
        def python310_bind(server):
            if server.allow_reuse_address:
                server.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            server.socket.bind(server.server_address)
            server.server_address = server.socket.getsockname()

        def gateway_at(address):
            return prod.CommittedGateway(address, {}, fetch=self.routes.fetch, lookup=self.routes.lookup,
                                         guard=self.routes.guard, application_http=True, public_domain=self.domain)

        with patch.object(socketserver.TCPServer, 'server_bind', python310_bind):
            with gateway_at(('127.0.0.1', 0)) as old:
                with gateway_at(old.server_address) as candidate:
                    self.assertEqual(candidate.server_address, old.server_address)
                    for server in (old, candidate):
                        self.assertTrue(server.socket.getsockopt(socket.SOL_SOCKET, socket.SO_REUSEPORT))
            with self.assertRaisesRegex(RuntimeError, 'LOOPBACK_REQUIRED'):
                prod.CommittedGateway(('0.0.0.0', 0), {}, fetch=self.routes.fetch, host_parser=self.routes.resolve)
    def commit(self):
        self.state.apply(self.op,lambda expected:expected)
        self.grant['activatedAt']=committed.read_runtime(self.root,self.project)['activation']['activatedAt']
    def test_pending_not_servable_and_cannot_install_route_grant(self):
        self.assertIsNone(self.routes.guard(self.host,self.project))
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_FENCE'):grants.install(self.root,self.entry,self.grant)
        self.assertIsNone(self.routes.guard(self.host,self.project))
    def test_exact_grant_renewal_and_replay(self):
        self.commit();ack=grants.install(self.root,self.entry,self.grant)
        self.assertEqual(ack['state'],'route-grant-installed')
        first=self.routes.guard(self.host,self.project);self.assertIsNotNone(first)
        renewed={**self.grant,'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,renewed);self.assertEqual(first,self.routes.guard(self.host,self.project))
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_REPLAY'):grants.install(self.root,self.entry,self.grant)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_BINDING_CHANGED'):grants.install(self.root,self.entry,{**renewed,'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002,'ownerId':'owner-other'})
    def test_custom_hostname_renewal_can_add_and_revoke_same_committed_release(self):
        self.commit();grants.install(self.root,self.entry,self.grant)
        original=self.routes.guard(self.host,self.project)
        added={**self.grant,'customHostnames':['www.customer.com'],'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,added)
        self.assertNotEqual(self.routes.guard(self.host,self.project),original)
        self.assertEqual(self.routes.resolve(['www.customer.com'],443),(self.host,'https://www.customer.com'))
        removed={**added,'customHostnames':[],'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002}
        grants.install(self.root,self.entry,removed)
        self.assertEqual(self.routes.guard(self.host,self.project),original)
        with self.assertRaisesRegex(Exception,'HOSTING_CUSTOM_ROUTE_UNAVAILABLE'):self.routes.resolve(['www.customer.com'],443)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_REPLAY'):grants.install(self.root,self.entry,added)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_BINDING_CHANGED'):grants.install(self.root,self.entry,{**removed,'ownerId':'different-owner','issuedAtMs':self.now+3,'expiresAtMs':self.now+10003})

    def test_branding_policy_is_renewable_and_fenced(self):
        self.commit();grants.install(self.root,self.entry,self.grant)
        before=self.routes.guard(self.host,self.project)
        self.assertFalse(self.routes.document_branding(self.host,self.project,before))
        branded={**self.grant,'showZoeBuildBranding':True,'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,branded)
        current=self.routes.guard(self.host,self.project)
        self.assertNotEqual(before,current);self.assertTrue(self.routes.document_branding(self.host,self.project,current))
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_BRANDING_CHANGED'):self.routes.document_branding(self.host,self.project,before)
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_BRANDING_POLICY'):grants.validate({**branded,'showZoeBuildBranding':1},self.entry,committed.read_runtime(self.root,self.project),self.now)
        paid={**branded,'showZoeBuildBranding':False,'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002}
        grants.install(self.root,self.entry,paid)
        self.assertFalse(self.routes.document_branding(self.host,self.project,self.routes.guard(self.host,self.project)))
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_BINDING_CHANGED'):grants.install(self.root,self.entry,{**paid,'ownerId':'foreign-owner','issuedAtMs':self.now+3,'expiresAtMs':self.now+10003})

    def test_social_image_requires_committed_public_raster_and_exact_grant(self):
        self.commit();grants.install(self.root,self.entry,self.grant)
        old=self.routes.guard(self.host,self.project)
        for invalid in ('https://example.com/x.png','/../x.png','/private.svg','/x.png?token=secret','/x.png\n'):
            with self.subTest(invalid=invalid),self.assertRaises(Exception):
                grants.validate({**self.grant,'socialImagePath':invalid},self.entry,committed.read_runtime(self.root,self.project),self.now)
        new={**self.grant,'socialImagePath':'/images/share.png','issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,new);guard=self.routes.guard(self.host,self.project)
        self.assertNotEqual(old,guard)
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_SOCIAL_IMAGE_CHANGED'):self.routes.document_social_image(self.host,self.project,old)
        self.assertIsNone(self.routes.document_social_image(self.host,self.project,guard))
        release=self.root/new['objectSha256'];release.mkdir(mode=0o700)
        pilot.materialize(release/'dist',{'client/images/share.png':b'\x89PNG\r\n\x1a\nfixture'})
        image=release/'dist/client/images/share.png'
        self.addCleanup(lambda: [p.chmod(0o700) for p in [release/'dist',release/'dist/client',image.parent]])
        self.assertEqual(self.routes.document_social_image(self.host,self.project,guard),'/images/share.png')
        image.chmod(0o644);self.assertIsNone(self.routes.document_social_image(self.host,self.project,guard))
        image.chmod(0o444);image.parent.chmod(0o700);image.unlink();image.symlink_to('/etc/passwd');image.parent.chmod(0o555)
        self.assertIsNone(self.routes.document_social_image(self.host,self.project,guard))
        removed={**self.grant,'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002};grants.install(self.root,self.entry,removed)
        self.assertIsNone(self.routes.document_social_image(self.host,self.project,self.routes.guard(self.host,self.project)))

    def test_committed_route_rotates_without_waiting_for_prior_expiry(self):
        self.commit();grants.install(self.root,self.entry,self.grant)
        new=copy.deepcopy(self.entry);op=new['operation'];op.update(operationId='operation-next',expectedGeneration='1')
        op['target'].update(deploymentId='deployment-next',sourceVersion=2,objectSha256='d'*64)
        next_grant={**self.grant,**op['target'],'operationId':op['operationId'],'fence':'2','issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_FENCE'):grants.install(self.root,new,next_grant)
        self.assertEqual(grants.read(self.root,self.entry),self.grant)
        self.state.apply(op,lambda expected:expected)
        next_grant['activatedAt']=committed.read_runtime(self.root,self.project)['activation']['activatedAt']
        grants.install(self.root,new,next_grant)
        self.assertEqual(grants.read(self.root,new),next_grant)
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_FENCE'):grants.read(self.root,self.entry)

    def test_mismatch_expiry_and_wrong_host(self):
        self.commit();state=committed.read_runtime(self.root,self.project)
        for change in ({'hostname':'beta.sites.zoebuild.test'},{'projectId':'other-project'},{'objectSha256':'d'*64},{'databaseRequired':True},{'sourceVersion':True},{'fence':'2'},{'activatedAt':'2026-12-01T00:00:00.000000+00:00'}):
            with self.subTest(change=change),self.assertRaises(Exception):grants.validate({**self.grant,**change},self.entry,state,self.now)
        with self.assertRaisesRegex(Exception,'HOSTING_ROUTE_GRANT_EXPIRED'):grants.validate(self.grant,self.entry,state,self.now+10000)
        grants.install(self.root,self.entry,self.grant)
        self.assertIsNone(self.routes.guard('beta.sites.zoebuild.test',self.project))
        self.assertIsNone(self.routes.lookup('beta.sites.zoebuild.test'))
    def test_actual_http_uses_exact_verified_container_and_rechecks_grant(self):
        self.commit();self.grant['customHostnames']=['www.customer.com'];grants.install(self.root,self.entry,self.grant)
        seen=[];origins=[];owner=self
        class Channel:
            def __init__(self,argv,*args):seen.append(argv)
            def exchange(self,frame):
                origins.append(frame['origin']);owner.assertIn(frame['origin'],('https://alpha.fixture.app','https://www.customer.com'))
                owner.assertEqual(frame['method'],'POST');owner.assertEqual(frame['body'],'YWJj')
                if frame['path']=='/expire':(owner.root/'runtime-grants'/'route.json').unlink()
                return app.encode_response((200,'text/plain','',b'authorized',[['set-cookie','sid=x; Secure; Path=/']]),owner.domain)
            def close(self):pass
        cid='d'*64;self.routes.edge_key=b'b'*64
        with patch.object(runtime,'docker',return_value=['docker-fixture']),patch.object(runtime,'verify_retained_runtime',return_value=({'Id':cid},None)) as verify,patch.object(prod,'LineProcess',Channel):
            with gateway.Gateway(('127.0.0.1',0),{},fetch=self.routes.fetch,lookup=self.routes.lookup,guard=self.routes.guard,application_http=True,public_domain=self.domain,host_parser=self.routes.resolve,request_host_parser=self.routes.resolve_request) as server:
                thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
                def req(path,host='alpha.fixture.app',edge=False):
                    c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                    headers={'Host':host,'Origin':'https://'+host}
                    if edge:
                        origin='publish-origin.'+self.domain;stamp=str(int(time.time()));headers.update({'Host':origin,prod.EDGE_HOST:host,prod.EDGE_TIME:stamp,prod.EDGE_PROOF:hmac.new(self.routes.edge_key,prod.edge_message(origin,host,'POST',path,stamp,False),hashlib.sha256).hexdigest()})
                    try:c.request('POST',path,body=b'abc',headers=headers);response=c.getresponse();return response.status,response.read()
                    finally:c.close()
                try:
                    self.assertEqual(req('/api'),(200,b'authorized'))
                    self.assertEqual(req('/api','www.customer.com',edge=True),(200,b'authorized'))
                    self.assertEqual(seen[0][:4],['docker-fixture','exec','-i',cid])
                    self.assertEqual(origins[:2],['https://alpha.fixture.app','https://www.customer.com'])
                    self.assertTrue(verify.call_args.kwargs['committed_only'])
                    self.assertEqual(req('/api','beta.fixture.app')[0],404)
                    self.assertEqual(req('/expire')[0],404)
                    self.assertEqual(req('/api')[0],404)
                    self.assertEqual(len(seen),3)
                finally:server.shutdown();thread.join(2)
    def test_committed_custom_origin_real_hosting_launcher_and_stream_relay(self):
        # Real canonical launcher and HTTP wrapper, real committed grant and
        # signed edge path, real streaming relay. Only Docker isolation and
        # the fixture filesystem/listener address are substituted.
        self.commit();self.grant['customHostnames']=['my.customer.com'];grants.install(self.root,self.entry,self.grant)
        self.routes.edge_key=b'b'*64
        repo=Path(__file__).resolve().parents[4]
        ts=repo/'apps/runner/src/services/build/tanstackWorkerRuntimePolicy.ts'
        with tempfile.TemporaryDirectory() as td:
            fixture=Path(td);dist=fixture/'dist';(dist/'server').mkdir(parents=True);(dist/'client').mkdir()
            (dist/'package.json').write_text('{"type":"module"}')
            (dist/'server'/'server.js').write_text("export default {async fetch(r){return Response.json({url:r.url,body:await r.text(),forwarded:r.headers.get('x-zoebuild-application-origin')},{headers:{'set-cookie':'sid=x; Secure; Path=/'}})}}")
            with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
            (fixture/ts.name).write_text(ts.read_text().replace("'/workspace/dist'",repr(str(dist))).replace('const port=5173;',f'const port={port};'))
            (fixture/'websiteBinaryAssets.ts').write_bytes((repo/'packages/build-contracts/src/websiteBinaryAssets.ts').read_bytes())
            launch=fixture/'launch.mjs'
            launch.write_text(Path(__file__).with_name('launch.mjs').read_text().replace("cwd:'/workspace'","cwd:"+json.dumps(str(fixture))))
            process=subprocess.Popen(['node','--experimental-strip-types',str(launch)],env={**os.environ,'ZOEBUILD_HOSTED_APPLICATION_ORIGIN':'https://alpha.fixture.app'},stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            try:
                deadline=time.monotonic()+5
                while True:
                    if process.poll() is not None:self.fail(process.stderr.read().decode())
                    try:
                        with socket.create_connection(('127.0.0.1',port),timeout=.1):break
                    except OSError:
                        if time.monotonic()>deadline:self.fail('hosting launcher did not start')
                        time.sleep(.03)
                cid='d'*64;real_stream=gateway.StreamProcess;seen=[]
                def stream(argv):
                    self.assertEqual(argv[:4],['docker-fixture','exec','-i',cid])
                    self.assertEqual(argv[4:6],['node','-e']);seen.append(argv[-1])
                    return real_stream(['node','-e',argv[6].replace('port:5173',f'port:{port}'),argv[7]])
                with patch.object(runtime,'docker',return_value=['docker-fixture']),patch.object(runtime,'verify_retained_runtime',return_value=({'Id':cid},None)),patch.object(gateway,'StreamProcess',side_effect=stream):
                    with gateway.Gateway(('127.0.0.1',0),{},fetch=self.routes.fetch,lookup=self.routes.lookup,guard=self.routes.guard,application_http=True,public_domain=self.domain,request_host_parser=self.routes.resolve_request,stream_fetch=self.routes.stream_fetch) as server:
                        thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
                        def req(host,method='GET',spoof=None):
                            path='/api';origin='publish-origin.'+self.domain;stamp=str(int(time.time()))
                            headers={'Host':origin,prod.EDGE_HOST:host,prod.EDGE_TIME:stamp,prod.EDGE_PROOF:hmac.new(self.routes.edge_key,prod.edge_message(origin,host,method,path,stamp,False),hashlib.sha256).hexdigest()}
                            if spoof:headers['X-ZoeBuild-Application-Origin']=spoof
                            body=b'abc' if method=='POST' else None
                            if body:headers['Origin']='https://'+host
                            c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=5)
                            try:
                                c.request(method,path,body=body,headers=headers);r=c.getresponse();return r.status,r.read(),r.getheader('Set-Cookie')
                            finally:c.close()
                        try:
                            for host in ('alpha.fixture.app','my.customer.com'):
                                for method in ('GET','POST'):
                                    status,body,cookie=req(host,method,'https://forged.customer.com')
                                    self.assertEqual(status,200);self.assertEqual(json.loads(body),{'url':'https://'+host+'/api','body':'abc' if method=='POST' else '','forwarded':None})
                                    self.assertEqual(cookie,'sid=x; Secure; Path=/')
                                self.assertEqual(req(host,'HEAD')[:2],(200,b''))
                            self.assertEqual(req('unowned.customer.com')[0],404)
                            self.assertEqual(len(seen),6)
                            removed={**self.grant,'customHostnames':[],'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
                            grants.install(self.root,self.entry,removed)
                            self.assertEqual(req('my.customer.com')[0],404)
                            self.assertEqual(req('alpha.fixture.app')[0],200)
                            self.assertEqual(len(seen),7)
                        finally:server.shutdown();thread.join(2)
                # The wrapper is not a public listener. Even its private
                # projection rejects platform siblings and malformed origins.
                for origin in ('https://beta.fixture.app','https://other.zoebuild.site','https://zoeskoul.com','https://xn--bad.customer.com','https://customer.com:443','http://my.customer.com','https://my.customer.com/','https://127.0.0.1'):
                    with self.subTest(origin=origin):
                        c=http.client.HTTPConnection('127.0.0.1',port,timeout=2)
                        try:
                            c.request('GET','/',headers={'X-ZoeBuild-Application-Origin':origin});r=c.getresponse();self.assertEqual(r.status,400);r.read()
                        finally:c.close()
            finally:
                process.terminate();process.communicate(timeout=5)

    def test_custom_hostname_resolves_only_from_current_grant_and_preserves_public_origin(self):
        self.commit();self.grant['customHostnames']=['www.customer.com'];grants.install(self.root,self.entry,self.grant)
        self.assertEqual(self.routes.resolve(['www.customer.com'],443),(self.host,'https://www.customer.com'))
        self.assertEqual(self.routes.resolve(['alpha.fixture.app'],443),(self.host,None))
        with self.assertRaisesRegex(Exception,'HOSTING_CUSTOM_ROUTE_UNAVAILABLE'):self.routes.resolve(['other.customer.example'],443)
        frame={'method':'GET','path':'/account','origin':'https://www.customer.com','headers':[],'body':''}
        self.assertTrue(self.routes.frame_allowed(self.host,self.project,frame))
        frame['origin']='https://other.customer.example';self.assertFalse(self.routes.frame_allowed(self.host,self.project,frame))
        (self.root/'runtime-grants'/'route.json').unlink()
        with self.assertRaisesRegex(Exception,'HOSTING_CUSTOM_ROUTE_UNAVAILABLE'):self.routes.resolve(['www.customer.com'],443)
    def test_fixed_origin_authority_and_probe(self):
        self.commit();self.grant['customHostnames']=['www.customer.com'];grants.install(self.root,self.entry,self.grant)
        self.routes.edge_key=b'b'*64
        origin='publish-origin.'+self.domain
        probe=prod.PROBE_PATH+'?nonce='+'a'*32
        def signed(host,path='/',method='GET',stamp=None,upgrade=False):
            stamp=str(int(time.time()) if stamp is None else stamp);h=Message();h['Host']=origin
            h[prod.EDGE_HOST]=host;h[prod.EDGE_TIME]=stamp
            h[prod.EDGE_PROOF]=hmac.new(self.routes.edge_key,prod.edge_message(origin,host,method,path,stamp,upgrade),hashlib.sha256).hexdigest()
            if upgrade:h['Upgrade']='websocket'
            return h
        def resolve(headers,path='/',method='GET'):
            return self.routes.resolve_request(headers.get_all('Host',[]),headers,method,path)
        self.assertEqual(resolve(signed('alpha.fixture.app')),(self.host,None))
        self.assertEqual(resolve(signed('www.customer.com')),(self.host,'https://www.customer.com'))
        self.assertIsNone(resolve(signed('other.customer.com')))
        self.assertIsNone(resolve(signed('p-invalid.fixture.app')))
        self.assertIsNone(resolve(signed(origin)))
        self.assertIs(resolve(signed(prod.PROBE_LABEL+'.'+self.domain,probe),probe),gateway.ORIGIN_PROBE)
        self.assertIsNone(resolve(signed(prod.PROBE_LABEL+'.'+self.domain)))
        self.assertIsNone(resolve(signed('alpha.fixture.app',stamp=int(time.time())-61)))
        self.assertIsNone(resolve(signed('alpha.fixture.app',stamp=int(time.time())+61)))
        self.assertIsNone(resolve(signed('alpha.fixture.app','/a'),'/b'))
        self.assertIsNone(resolve(signed('alpha.fixture.app','/a'),'/a','POST'))
        for field,value in [(prod.EDGE_PROOF,'0'*64),(prod.EDGE_HOST,'other.customer.com'),(prod.EDGE_TIME,'1234567890'),('Host','alpha.fixture.app')]:
            h=signed('alpha.fixture.app');h.replace_header(field,value);self.assertIsNone(resolve(h))
        for field in (prod.EDGE_HOST,prod.EDGE_TIME,prod.EDGE_PROOF):
            h=signed('alpha.fixture.app');h[field]=h[field];self.assertIsNone(resolve(h))
        h=signed('alpha.fixture.app');h['Connection']=prod.EDGE_PROOF;self.assertIsNone(resolve(h))
        h=signed('alpha.fixture.app');h['x-zoebuild-publication-extra']='extra';self.assertIsNone(resolve(h))
        h=signed('alpha.fixture.app');h['Upgrade']='websocket';self.assertIsNone(resolve(h))
        self.assertEqual(resolve(signed('alpha.fixture.app',upgrade=True)),(self.host,None))
        h=signed(prod.PROBE_LABEL+'.'+self.domain,probe);h['Cookie']='sid=x';self.assertIsNone(resolve(h,probe))
        h=Message();h['Host']=origin;h['X-Forwarded-Host']='alpha.fixture.app';self.assertIsNone(resolve(h))
        # Exact real HTTP handler proves the probe does not enter app lookup.
        with gateway.Gateway(('127.0.0.1',0),{},fetch=lambda *_:self.fail('probe fetched app'),lookup=lambda *_:self.fail('probe looked up app'),guard=lambda *_:self.fail('probe checked app'),application_http=True,public_domain=self.domain,request_host_parser=self.routes.resolve_request) as server:
            thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
            try:
                c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                c.request('GET',probe,headers=dict(signed(prod.PROBE_LABEL+'.'+self.domain,probe).items()));response=c.getresponse();self.assertEqual(response.status,204);self.assertEqual(response.read(),b'');c.close()
                c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3);c.request('GET',probe,headers={'Host':origin});response=c.getresponse();self.assertEqual(response.status,404);response.read();c.close()
            finally:server.shutdown();thread.join(2)
        (self.root/'runtime-grants'/'route.json').unlink();self.assertIsNone(resolve(signed('www.customer.com')))
        self.routes.edge_key=None;self.assertIsNone(resolve(h))

    def test_verified_pair_redirects_over_authenticated_https_gateway(self):
        self.commit();self.routes.edge_key=b'b'*64
        self.grant['customHostnames']=['customer.com','www.customer.com'];self.grant['redirectCustomHostname']='www.customer.com'
        grants.install(self.root,self.entry,self.grant)
        path='/account/orders?next=%2Fcart&x=1';origin='publish-origin.'+self.domain
        def headers(host,method='GET'):
            stamp=str(int(time.time()))
            return {'Host':origin,prod.EDGE_HOST:host,prod.EDGE_TIME:stamp,prod.EDGE_PROOF:hmac.new(self.routes.edge_key,prod.edge_message(origin,host,method,path,stamp,False),hashlib.sha256).hexdigest()}
        def req(server,host,method='GET',signed=True):
            c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
            try:
                c.request(method,path,headers=headers(host,method) if signed else {'Host':origin});r=c.getresponse();r.read();return r.status,r.getheader('Location'),r.getheader('Cache-Control')
            finally:c.close()
        with gateway.Gateway(('127.0.0.1',0),{},fetch=lambda *_:None,lookup=self.routes.lookup,guard=self.routes.guard,application_http=True,public_domain=self.domain,request_host_parser=self.routes.resolve_request) as server:
            thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
            try:
                self.assertEqual(req(server,'customer.com'),(307,'https://www.customer.com'+path,'private, no-store'))
                self.assertEqual(req(server,'customer.com','HEAD')[0],307)
                self.assertEqual(req(server,'customer.com','POST')[0],404)
                self.assertEqual(req(server,'customer.com',signed=False)[0],404)
                self.assertEqual(req(server,'other.customer.com')[0],404)
                # primary is forwarded, not redirected; fixture fetch returns no response
                self.assertEqual(req(server,'www.customer.com')[0],404)
                newer={**self.grant,'redirectCustomHostname':'customer.com','issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
                grants.install(self.root,self.entry,newer)
                self.assertEqual(req(server,'www.customer.com')[:2],(307,'https://customer.com'+path))
                newer={**newer,'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002};del newer['redirectCustomHostname']
                grants.install(self.root,self.entry,newer)
                self.assertEqual(req(server,'www.customer.com')[0],404)
                (self.root/'runtime-grants'/'route.json').unlink()
                self.assertEqual(req(server,'www.customer.com')[0],404)
            finally:server.shutdown();thread.join(2)

    def test_independent_external_and_platform_redirects(self):
        self.commit();self.routes.edge_key=b'b'*64
        self.grant['customHostnames']=['customer.com','www.customer.com']
        self.grant['domainRedirects']=[[self.host,'customer.com','project'],['www.customer.com','external.com','external']]
        grants.install(self.root,self.entry,self.grant)
        path='/account?secret=abc';origin='publish-origin.'+self.domain
        def signed(public,method='GET',extra=None):
            stamp=str(int(time.time()));h=Message()
            for k,v in {'Host':origin,prod.EDGE_HOST:public,prod.EDGE_TIME:stamp,prod.EDGE_PROOF:hmac.new(self.routes.edge_key,prod.edge_message(origin,public,method,path,stamp,False),hashlib.sha256).hexdigest(),**(extra or {})}.items():h[k]=v
            return self.routes.resolve_request([origin],h,method,path)
        self.assertEqual(signed('alpha.fixture.app').location,'https://customer.com'+path)
        self.assertEqual(signed('www.customer.com').location,'https://external.com/')
        self.assertEqual(signed('www.customer.com','HEAD').location,'https://external.com/')
        self.assertIsNone(signed('www.customer.com','POST'))
        self.assertIsNone(signed('www.customer.com',extra={'Content-Length':'1'}))
        self.assertIsNone(signed('www.customer.com',extra={'Authorization':'Bearer fixture'}))
        self.assertIsNone(signed('www.customer.com',extra={'X-CSRF-Token':'fixture'}))
        self.assertEqual(signed('customer.com'),(self.host,'https://customer.com'))
        newer={**self.grant,'domainRedirects':[['customer.com',self.host,'project']],'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,newer)
        self.assertEqual(signed('customer.com').location,'https://alpha.fixture.app'+path)
        self.assertEqual(signed('alpha.fixture.app'),(self.host,None))
        (self.root/'runtime-grants'/'route.json').unlink()
        self.assertIsNone(signed('customer.com'))

    def test_direct_platform_redirect_parity_and_fail_closed(self):
        self.commit()
        self.grant['customHostnames']=['customer.com','www.customer.com']
        self.grant['domainRedirects']=[[self.host,'customer.com','project'],['www.customer.com','customer.com','project']]
        grants.install(self.root,self.entry,self.grant)
        public='alpha.fixture.app';path='/nested/page?q=1%202'
        def direct(method='GET',extra=None,host=public,target=path):
            h=Message();h['Host']=host
            for k,v in (extra or {}).items():h[k]=v
            return self.routes.resolve_request([host],h,method,target)
        self.assertEqual(direct().location,'https://customer.com'+path)
        self.assertEqual(direct('HEAD').location,'https://customer.com'+path)
        self.assertEqual(direct(host=public.upper()).location,'https://customer.com'+path)
        for method in ('POST','PUT','PATCH','DELETE','OPTIONS'):
            self.assertIsNone(direct(method))
        for extra in ({'Upgrade':'websocket'},{'Content-Length':'1'},{'Transfer-Encoding':'chunked'},{'Expect':'100-continue'},{prod.EDGE_HOST:'customer.com'}):
            self.assertIsNone(direct(extra=extra))
        self.assertIsNone(direct(target='//attacker.test/'))
        self.assertIsNone(direct(target='/x\r\nLocation: evil'))
        self.assertIsNone(direct(host='unbound.fixture.app'))
        self.assertIsNone(direct(host='alphK.fixture.app'))
        self.assertIsNone(direct(host='publish-origin.fixture.app'))
        # Custom-domain redirect authority still requires the authenticated edge.
        self.assertEqual(direct(host='www.customer.com'),(self.host,'https://www.customer.com'))
        with gateway.Gateway(('127.0.0.1',0),{},fetch=lambda *_:self.fail('redirect fetched application'),lookup=self.routes.lookup,guard=self.routes.guard,application_http=True,public_domain=self.domain,request_host_parser=self.routes.resolve_request) as server:
            t=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);t.start()
            try:
                for method in ('GET','HEAD'):
                    for target in ('/', '/about?test=1', path):
                        c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                        c.request(method,target,headers={'Host':public});r=c.getresponse()
                        self.assertEqual((r.status,r.getheader('Location'),r.getheader('Cache-Control'),r.read()),(307,'https://customer.com'+target,'private, no-store',b''));c.close()
            finally:server.shutdown();t.join(2)
        # A route change between initial authorization and redirect is denied.
        before=self.routes.guard(self.host,self.project)
        with patch.object(self.routes,'guard',side_effect=[before,('changed',)]):
            self.assertIsNone(direct())
        newer={**self.grant,'domainRedirects':[[self.host,'external.com','external']],'issuedAtMs':self.now+1,'expiresAtMs':self.now+10001}
        grants.install(self.root,self.entry,newer)
        self.assertEqual(direct().location,'https://external.com/')
        self.assertIsNone(direct(extra={'Authorization':'Bearer fixture'}))
        self.assertIsNone(direct(extra={'X-CSRF-Token':'fixture'}))
        newer={**newer,'domainRedirects':[],'issuedAtMs':self.now+2,'expiresAtMs':self.now+10002}
        grants.install(self.root,self.entry,newer)
        self.assertEqual(direct(),(self.host,None))
        self.assertEqual(direct('POST'),(self.host,None))
        (self.root/'runtime-grants'/'route.json').unlink()
        self.assertIsNone(direct())

    def test_independent_redirect_policy_rejects_invalid_grants(self):
        self.commit();self.grant['customHostnames']=['customer.com','www.customer.com']
        for rows in (
            [['foreign.com','external.com','external']],
            [['customer.com','customer.com','project']],
            [['customer.com','www.customer.com','project'],['www.customer.com','customer.com','project']],
            [['customer.com','www.customer.com','project'],['www.customer.com','external.com','external']],
            [['customer.com','external.com','project']],
            [['customer.com','www.customer.com','external']],
            [['customer.com','127.0.0.1','external']],
            [['customer.com','other.zoebuild.site','external']],
            [['customer.com','evil.com/path','external']],
            [['customer.com','evil.com\n','external']],
        ):
            with self.subTest(rows=rows),self.assertRaises((RuntimeError,ValueError)):
                grants.install(self.root,self.entry,{**self.grant,'domainRedirects':rows})
        with self.assertRaises((RuntimeError,ValueError)):
            grants.install(self.root,self.entry,{**self.grant,'redirectCustomHostname':'customer.com','domainRedirects':[]})

    def test_invalid_pair_and_redirect_grant_rejected(self):
        self.commit()
        for extra in ({'customHostnames':['customer.com','other.com']},{'customHostnames':['customer.com','customer.com']},{'customHostnames':['customer.com'],'redirectCustomHostname':'customer.com'},{'customHostnames':['customer.com','www.customer.com'],'redirectCustomHostname':'other.com'}):
            with self.assertRaises(Exception):grants.install(self.root,self.entry,{**self.grant,**extra})

    def test_independent_multi_domain_grant_capacity(self):
        self.commit()
        hosts=[f'alias{i}.customer.com' for i in range(grants.MAX_CUSTOM_HOSTS)]
        rules=sorted([[host,'target.example.net','external'] for host in [self.host,*hosts]])
        value={**self.grant,'customHostnames':hosts,'domainRedirects':rules}
        grants.install(self.root,self.entry,value)
        self.assertEqual(grants.read(self.root,self.entry)['domainRedirects'],rules)
        for bad in ({**value,'customHostnames':hosts+['extra.customer.com']},
                    {**value,'customHostnames':hosts[:-1]+[hosts[0]]},
                    {**value,'redirectCustomHostname':hosts[0]},
                    {**value,'domainRedirects':rules+[['foreign.com','target.example.net','external']]}):
            with self.assertRaises(Exception):grants.install(self.root,self.entry,bad)
        legacy={k:v for k,v in value.items() if k!='domainRedirects'}
        with self.assertRaises(Exception):grants.install(self.root,self.entry,legacy)

    def test_ssh_key_cannot_start_listener(self):
        import production_hosted_control as ctl
        self.assertEqual(ctl.ssh_arguments('renew-route-grant '+self.project),['renew-route-grant',self.project])
        for command in ('serve '+self.project,'worker '+self.project,'renew-route-grant '+self.project+';id'):
            with self.assertRaises(Exception):ctl.ssh_arguments(command)


class ProductionStreaming(unittest.TestCase):
    def setUp(self):
        import http.server
        owner=self;self.received=[];self.grant=('fenced','fixture');self.gate=threading.Event();self.opened=threading.Event()
        class App(http.server.BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def log_message(self,*_):pass
            def do_POST(self):
                import hashlib
                data=hashlib.sha256();count=0
                if self.headers.get('Transfer-Encoding')=='chunked':
                    while True:
                        n=int(self.rfile.readline(),16)
                        if not n:self.rfile.readline();break
                        part=self.rfile.read(n);self.rfile.read(2);data.update(part);count+=len(part)
                else:
                    count=int(self.headers.get('Content-Length','0'));left=count
                    while left:
                        part=self.rfile.read(min(65536,left));data.update(part);left-=len(part)
                owner.received.append((count,data.hexdigest(),self.headers.get('Authorization'),self.headers.get('X-Zoebuild-Application-Origin')))
                if self.path.startswith('/_serverFn/'):
                    owner.received.append(self.headers.get('X-TSR-ServerFn'))
                    raw=b'{"fixture":"serialized"}'
                    self.send_response(200);self.send_header('Content-Type','application/json')
                    self.send_header('X-TSS-Serialized','true')
                    self.send_header('Set-Cookie','sid=fixture; Secure; HttpOnly; Path=/')
                    self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw);return
                self.send_response(201);self.send_header('Content-Type','text/plain');self.send_header('Set-Cookie','sid=1; Secure; Path=/');self.send_header('Content-Length','2');self.end_headers();self.wfile.write(b'ok')
            def do_GET(self):
                if self.path in ('/','/document','/download'):
                    raw=b'<!doctype html><html><head><title>Site</title></head><body>Content</body></html>'
                    owner.received.append(self.headers.get('If-None-Match'))
                    self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8');self.send_header('ETag','"fixture"');self.send_header('Content-Length',str(len(raw)))
                    if self.path=='/download':self.send_header('Content-Disposition','attachment; filename="site.html"')
                    self.end_headers();self.wfile.write(raw);return
                if self.path=='/bad-cookie':
                    self.send_response(200);self.send_header('Set-Cookie','sid=x; Domain=.fixture.app; Secure');self.send_header('Content-Length','0');self.end_headers();return
                self.send_response(200);self.send_header('Content-Type','text/event-stream');self.send_header('Transfer-Encoding','chunked');self.end_headers()
                self.wfile.write(b'5\r\nfirst\r\n');self.wfile.flush();owner.opened.set()
                owner.gate.wait(4)
                try:self.wfile.write(b'6\r\nsecond\r\n0\r\n\r\n');self.wfile.flush()
                except OSError:pass
        self.up=http.server.ThreadingHTTPServer(('127.0.0.1',0),App)
        self.ut=threading.Thread(target=self.up.serve_forever,kwargs={'poll_interval':.01},daemon=True);self.ut.start()
        self.channels=[]
        def start(host,project,frame,before):
            relay=app.STREAM_RELAY_PROGRAM.replace('port:5173','port:'+str(self.up.server_port))
            self.channels.append((host,project,before))
            return gateway.StreamProcess(['node','-e',relay,frame['origin']])
        self.server=gateway.Gateway(('127.0.0.1',0),{},fetch=lambda *_:self.fail('legacy fetch'),lookup=lambda h:'project-route' if h=='alpha.sites.zoebuild.test' else None,guard=lambda *_:self.grant,application_http=True,public_domain='fixture.app',stream_fetch=start)
        self.t=threading.Thread(target=self.server.serve_forever,kwargs={'poll_interval':.01},daemon=True);self.t.start();self.addCleanup(self.close)
    def close(self):
        self.gate.set();self.server.shutdown();self.t.join(2);self.server.server_close();self.up.shutdown();self.ut.join(2);self.up.server_close()
    def connection(self):
        c=http.client.HTTPConnection('127.0.0.1',self.server.server_port,timeout=5);self.addCleanup(c.close);return c
    def test_real_node_large_fixed_and_chunked_uploads(self):
        import hashlib
        part=b'x'*65536;data=part*33
        for chunked in (False,True):
            c=self.connection();c.request('POST','/upload',body=iter([part]*33) if chunked else data,headers={'Host':'alpha.fixture.app','Origin':'https://alpha.fixture.app','Authorization':'Bearer app','Content-Type':'application/octet-stream'},encode_chunked=chunked)
            r=c.getresponse();self.assertEqual(r.status,201);self.assertEqual(r.read(),b'ok');self.assertEqual(r.getheader('Set-Cookie'),'sid=1; Secure; Path=/');c.close()
            self.assertEqual(self.received[-1],(len(data),hashlib.sha256(data).hexdigest(),'Bearer app','https://alpha.fixture.app'))
    def test_real_node_server_function_round_trip_preserves_rpc_and_cookie(self):
        c=self.connection();c.request('POST','/_serverFn/'+'a'*64,body=b'{}',headers={
            'Host':'alpha.fixture.app','Origin':'https://alpha.fixture.app','X-TSR-ServerFn':'true',
            'Content-Type':'application/json','Accept':'application/json','X-ZoeBuild-Application-Origin':'https://forged.fixture.app'})
        r=c.getresponse();self.assertEqual(r.status,200)
        self.assertEqual(r.getheader('X-TSS-Serialized'),'true')
        self.assertEqual(r.getheader('Set-Cookie'),'sid=fixture; Secure; HttpOnly; Path=/')
        self.assertEqual(json.loads(r.read()),{'fixture':'serialized'});c.close()
        self.assertEqual(self.received[-1],'true')
        self.assertEqual(self.received[-2][-1],'https://alpha.fixture.app')
    def test_real_document_branding_does_not_change_downloads_or_paid_documents(self):
        self.server.document_branding=lambda *_:True
        c=self.connection();c.request('GET','/document',headers={'Host':'alpha.fixture.app','Accept':'text/html','If-None-Match':'"fixture"'})
        r=c.getresponse();data=r.read();self.assertEqual(r.status,200);self.assertEqual(data.count(gateway.BRANDING_SCRIPT),1);self.assertIsNone(r.getheader('ETag'));self.assertIsNone(self.received[-1]);c.close()
        c=self.connection();c.request('GET','/download',headers={'Host':'alpha.fixture.app'});r=c.getresponse();self.assertNotIn(gateway.BRANDING_SCRIPT,r.read());self.assertEqual(r.getheader('ETag'),'"fixture"');c.close()
        self.server.document_branding=lambda *_:False
        c=self.connection();c.request('GET','/document',headers={'Host':'alpha.fixture.app'});r=c.getresponse();self.assertNotIn(gateway.BRANDING_SCRIPT,r.read());self.assertEqual(r.getheader('ETag'),'"fixture"');c.close()

    def test_real_social_image_is_home_only_and_uses_public_origin(self):
        self.server.document_social_image=lambda *_:'/images/share.png'
        for path in ('/','/document','/download'):
            c=self.connection();c.request('GET',path,headers={'Host':'alpha.fixture.app','If-None-Match':'"fixture"'});r=c.getresponse();data=r.read();self.assertEqual(r.status,200)
            if path=='/':
                self.assertIn(b'content="https://alpha.fixture.app/images/share.png"',data);self.assertIsNone(r.getheader('ETag'));self.assertIsNone(self.received[-1])
            else:self.assertNotIn(b'og:image',data);self.assertEqual(r.getheader('ETag'),'"fixture"')
            self.assertNotIn(gateway.BRANDING_SCRIPT,data);c.close()

    def test_real_stream_first_chunk_before_completion(self):
        c=self.connection();c.request('GET','/events',headers={'Host':'alpha.fixture.app'});r=c.getresponse()
        self.assertEqual(r.status,200);self.assertEqual(r.read(5),b'first');self.assertFalse(self.gate.is_set());self.gate.set();self.assertEqual(r.read(),b'second')
    def test_route_revocation_aborts_not_clean_eof(self):
        c=self.connection();c.request('GET','/events',headers={'Host':'alpha.fixture.app'});r=c.getresponse();self.assertEqual(r.read(5),b'first')
        self.grant=None;self.gate.set()
        with self.assertRaises(http.client.IncompleteRead):r.read()
    def test_pre_dispatch_rejections(self):
        for headers,status in [({'Host':'unknown.fixture.app'},404),({'Host':'alpha.fixture.app','Content-Length':str(app.STREAM_BODY+1)},413),({'Host':'alpha.fixture.app','Transfer-Encoding':'chunked','Content-Length':'1'},400),({'Host':'alpha.fixture.app','Origin':'https://other.fixture.app'},400),({'Host':'alpha.fixture.app','Upgrade':'websocket'},400)]:
            c=self.connection();c.request('POST','/',body=b'',headers=headers);r=c.getresponse();self.assertEqual(r.status,status);r.read();c.close()
        self.assertEqual(self.channels,[])
    def test_bad_response_cookie_fails_before_headers(self):
        c=self.connection();c.request('GET','/bad-cookie',headers={'Host':'alpha.fixture.app'});r=c.getresponse();self.assertEqual(r.status,502);r.read()

    def test_chunk_framing_and_limit(self):
        from email.message import Message
        headers=Message();headers['Transfer-Encoding']='chunked'
        f=app.stream_request('POST','/upload','alpha.sites.zoebuild.test',headers,'fixture.app')
        self.assertIsNone(f['length'])
        self.assertEqual(list(app.stream_body(io.BytesIO(b'3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n'),None,lambda:None)),[b'abc',b'de'])
        for raw in (b'3;foo=x\r\nabc\r\n0\r\n\r\n',b'1\r\nxX\n0\r\n\r\n',b'0\r\nX-Test: x\r\n\r\n',b'1\r\n',b'-1\r\n'):
            with self.subTest(raw=raw),self.assertRaises(ValueError):list(app.stream_body(io.BytesIO(raw),None,lambda:None))
        with self.assertRaises(app.BodyLimit):list(app.stream_body(io.BytesIO(('%x\r\n'%(app.STREAM_BODY+1)).encode()),None,lambda:None))
        with self.assertRaises(ValueError):list(app.stream_body(io.BytesIO(b'short'),10,lambda:None))


class ProductionWebSocket(unittest.TestCase):
    def setUp(self):
        import http.server,base64,hashlib
        owner=self;self.grant=('fenced','fixture');self.seen=[]
        class App(http.server.BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def log_message(self,*_):pass
            def do_GET(self):
                owner.seen.append((self.path,self.headers.get('Authorization'),self.headers.get('Origin'),self.headers.get('Sec-WebSocket-Extensions')))
                if self.path=='/denied':self.send_error(403);return
                accept=base64.b64encode(hashlib.sha1((self.headers['Sec-WebSocket-Key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
                self.send_response(101);self.send_header('Upgrade','websocket');self.send_header('Connection','Upgrade');self.send_header('Sec-WebSocket-Accept','wrong' if self.path=='/wrong' else accept);self.send_header('Sec-WebSocket-Protocol','chat');self.send_header('Set-Cookie','sid=ok; Secure; Path=/');self.end_headers();self.wfile.flush();self.close_connection=True
                try:
                    while True:
                        head=self.rfile.read(2)
                        if not head:return
                        n=head[1]&127;mask=self.rfile.read(4);body=self.rfile.read(n)
                        if len(body)!=n:return
                        self.wfile.write(bytes((head[0],n))+bytes(x^mask[i%4] for i,x in enumerate(body)));self.wfile.flush()
                except OSError:return
        self.up=http.server.ThreadingHTTPServer(('127.0.0.1',0),App);self.ut=threading.Thread(target=self.up.serve_forever,kwargs={'poll_interval':.01},daemon=True);self.ut.start()
        def start(host,project,frame,before):
            relay=app.WS_RELAY_PROGRAM.replace('port:5173','port:'+str(self.up.server_port))
            return gateway.WebSocketProcess(['node','-e',relay,frame['origin']])
        self.server=gateway.Gateway(('127.0.0.1',0),{},fetch=lambda *_:None,lookup=lambda h:'project-route' if h=='alpha.sites.zoebuild.test' else None,guard=lambda *_:self.grant,application_http=True,public_domain='fixture.app',stream_fetch=lambda *_:None,websocket_fetch=start)
        self.t=threading.Thread(target=self.server.serve_forever,kwargs={'poll_interval':.01},daemon=True);self.t.start();self.addCleanup(self.close)
    def close(self):
        self.server.shutdown();self.t.join(2);self.server.server_close();self.up.shutdown();self.ut.join(2);self.up.server_close()
    def handshake(self,path='/ws',origin='https://alpha.fixture.app',host='alpha.fixture.app',key='dGhlIHNhbXBsZSBub25jZQ=='):
        import socket
        s=socket.create_connection(('127.0.0.1',self.server.server_port),timeout=5);self.addCleanup(s.close)
        s.sendall((f'GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Protocol: chat\r\nSec-WebSocket-Extensions: permessage-deflate\r\nOrigin: {origin}\r\nAuthorization: Bearer app\r\n\r\n').encode());headers=b''
        while not headers.endswith(b'\r\n\r\n'):
            part=s.recv(1)
            if not part:break
            headers+=part
        return s,headers
    def test_real_websocket_duplex_and_idle_revocation(self):
        s,h=self.handshake();self.assertIn(b'101 Switching Protocols',h);self.assertIn(b'sec-websocket-protocol: chat',h.lower());self.assertIn(b'set-cookie: sid=ok; secure; path=/',h.lower());self.assertEqual(self.seen,[('/ws','Bearer app','https://alpha.fixture.app',None)])
        mask=b'abcd';payload=b'hello';s.sendall(b'\x81\x85'+mask+bytes(x^mask[i%4] for i,x in enumerate(payload)))
        got=b''
        while len(got)<7:
            part=s.recv(7-len(got));self.assertTrue(part);got+=part
        self.assertEqual(got,b'\x81\x05hello');self.grant=None;self.assertEqual(s.recv(1),b'')
    def test_handshake_denials(self):
        for args,status in [({'origin':'https://other.fixture.app'},400),({'host':'unknown.fixture.app','origin':'https://unknown.fixture.app'},404),({'key':'invalid'},400),({'path':'/wrong'},502),({'path':'/denied'},403)]:
            with self.subTest(args=args):
                s,h=self.handshake(**args);self.assertIn((' '+str(status)+' ').encode(),h);s.close()
        self.assertEqual([x[0] for x in self.seen],['/wrong','/denied'])
    def test_websocket_quota_preserves_http_slots(self):
        a,h=self.handshake();self.assertIn(b'101 ',h);b,h=self.handshake();self.assertIn(b'101 ',h);c,h=self.handshake();self.assertIn(b'503 ',h);c.close();a.close();b.close()

class BrandingHeadTests(unittest.TestCase):
    def test_branded_document_uses_canonical_logo_and_public_landing_page(self):
        self.assertIn(b'Built with ZoeBuild',gateway.BRANDING_SCRIPT)
        self.assertIn(b'https://build.zoeskoul.com/zoebuild-logo.png',gateway.BRANDING_SCRIPT)
        self.assertIn(b'background:#c6ff32',gateway.BRANDING_SCRIPT)
        self.assertNotIn(b'Edit with ZoeBuild',gateway.BRANDING_SCRIPT)

    def test_every_chunk_boundary_preserves_original_bytes(self):
        raw='<!doctype html><html><head><!-- </head> --><script>var t="</head>";</script><title>Zoé</title></HEAD><body>Hi</body></html>'.encode('utf-8')
        expected=raw.replace(b'</HEAD>',gateway.BRANDING_SCRIPT+b'</HEAD>')
        for i in range(len(raw)+1):
            with self.subTest(split=i):
                transform=gateway.BrandingHead();result=transform.feed(raw[:i])+transform.feed(raw[i:])+transform.feed(b'',True)
                self.assertEqual(result,expected)
    def test_missing_or_oversize_head_preserves_original(self):
        for raw in (b'<body>Plain fragment</body>',b'<html><head>'+b'x'*65536+b'</head>',b'<html><head><script>missing end'):
            transform=gateway.BrandingHead();self.assertEqual(transform.feed(raw)+transform.feed(b'',True),raw)

    def test_social_metadata_replaces_tags_not_script_or_title_text(self):
        raw=b'<html><head><title>literal <meta property="og:image" content="title"> </title><script>var m="<meta property=og:image>";</script><meta property="og:image" content="old"><meta name="twitter:card" content="summary"></head><body>ok</body></html>'
        url='https://alpha.fixture.app/images/share.png'
        for i in range(len(raw)+1):
            transform=gateway.BrandingHead(False,url);data=transform.feed(raw[:i])+transform.feed(raw[i:])+transform.feed(b'',True)
            self.assertIn(b'content="title"',data);self.assertIn(b'var m="<meta property=og:image>";',data);self.assertNotIn(b'content="old"',data);self.assertNotIn(b'content="summary"',data);self.assertEqual(data.count(url.encode()),2);self.assertNotIn(gateway.BRANDING_SCRIPT,data)
