"""Exact predecessor/candidate offline transition test. No host access.
Historical source is supplied from reviewed Git history, never shipped as a
second production implementation. Run only on trusted, operator-reviewed ZIPs.
"""
import argparse, contextlib, hashlib, importlib.util, io, json, os, pathlib, re, sys, tempfile, unittest, zipfile
from unittest.mock import patch
from types import SimpleNamespace

P=pathlib.Path
HERE=P(__file__).resolve().parent
CONTROL=HERE.parents[1]/'publish-control'
PRODUCTION=HERE.parent
NAMES=frozenset(('production_gateway.py','production_hosted_control.py','production_route_grants.py','publication_http.py'))
WORKER=frozenset(('zoebuild-generation-worker.cjs','hostedProductionRouteGrant.ts','hostedRuntimeGrantSupervisor.ts','privatePublishControl.ts'))

def need(v,msg):
    if not v:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def load_module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module

def verified_sources(archive):
    package=load_module('reviewed_hosting_package',PRODUCTION/'package-hosting.py')
    files=package.contents();pins={n:sha(raw) for n,raw in files.items() if n.startswith('controller/')}
    need(len(pins)==14,'COMPATIBILITY_CANDIDATE_CLOSURE')
    with zipfile.ZipFile(archive) as z:
        names=z.namelist();expected={'controller/'+n for n in NAMES}|{'live-worker/'+n for n in WORKER}|{'production-source-evidence.json'}
        need(len(names)==len(expected) and set(names)==expected and all(0<i.file_size<=131072 and not i.is_dir() for i in z.infolist()),'COMPATIBILITY_PREDECESSOR_ARCHIVE_SCOPE')
        evidence=json.loads(z.read('production-source-evidence.json'));need(set(evidence)==NAMES,'COMPATIBILITY_PREDECESSOR_EVIDENCE')
        old={}
        for n in NAMES:
            e=evidence[n];raw=z.read('controller/'+n)
            need(set(e)=={'revision','sha256'} and re.fullmatch('[a-f0-9]{40}',e['revision']) and sha(raw)==e['sha256'] and e['sha256']!=pins['controller/'+n],'COMPATIBILITY_PREDECESSOR_PIN')
            old[n]=raw
    predecessor={**pins,**{'controller/'+n:sha(raw) for n,raw in old.items()}}
    return old,predecessor,pins

def run(archive,output):
    raw,predecessor,candidate=verified_sources(archive)
    # This report records the complete tested closure. The deployment
    # coordinator must independently match it to the live Infra receipt.
    with tempfile.TemporaryDirectory(prefix='zb-renewal-compat-') as tmp:
        root=P(tmp)
        for n,data in raw.items():(root/n).write_bytes(data)
        sys.path.insert(0,str(CONTROL))
        import production_gateway as new_gateway, production_route_grants as new_grants, production_hosted_control as new_control, production_runtime as runtime, publication_http as new_http
        from production_gateway_test import ProductionGateway
        old_grants=load_module('predecessor_route_grants',root/'production_route_grants.py')
        old_http=load_module('predecessor_publication_http',root/'publication_http.py')
        with patch.dict(sys.modules,{'production_route_grants':old_grants,'publication_http':old_http}):
            old_gateway=load_module('predecessor_gateway',root/'production_gateway.py')
            old_control=load_module('predecessor_hosted_control',root/'production_hosted_control.py')
        class Compatibility(unittest.TestCase):
            def setUp(self):
                self.f=ProductionGateway();self.f.setUp();self.addCleanup(self.f.doCleanups);self.f.commit()
                self.old_routes=old_gateway.Routes(self.f.domain,self.f.home,os.getuid());self.new_routes=new_gateway.Routes(self.f.domain,self.f.home,os.getuid())
                self.owner='worker';self.n=0
            def grant(self,**kw):
                self.n+=1
                return {**self.f.grant,'issuedAtMs':self.f.now+self.n,'expiresAtMs':self.f.now+self.n+10000,**kw}
            def dispatch(self,controller,grant,dedicated=False):
                with patch('sys.argv',['controller','--ssh-renewal' if dedicated else '--ssh']),patch.dict(os.environ,{'SSH_ORIGINAL_COMMAND':'renew-route-grant '+self.f.project}),patch.object(runtime,'guard',return_value=(self.f.cfg,SimpleNamespace(pw_dir=self.f.home,pw_uid=os.getuid()))),patch('sys.stdin',SimpleNamespace(buffer=io.BytesIO(json.dumps(grant).encode()))),contextlib.redirect_stdout(io.StringIO()) as out:
                    if controller is new_control:
                        with patch.object(new_control,'read_renewal_owner',return_value=self.owner):controller.main()
                    else:controller.main()
                    self.assertEqual(json.loads(out.getvalue())['issuedAtMs'],grant['issuedAtMs'])
            def test_canonical_transfer_and_rollback(self):
                self.dispatch(old_control,self.grant());before=self.old_routes.guard(self.f.host,self.f.project);self.assertIsNotNone(before)
                candidate_before=self.new_routes.guard(self.f.host,self.f.project);self.assertIsNotNone(candidate_before)
                self.dispatch(new_control,self.grant());self.assertEqual(self.old_routes.guard(self.f.host,self.f.project),before)
                with self.assertRaisesRegex(Exception,'HOSTING_RENEWAL_OWNER_DENIED'):self.dispatch(new_control,self.grant(),True)
                self.owner='independent';self.dispatch(new_control,self.grant(),True)
                self.assertEqual(self.old_routes.guard(self.f.host,self.f.project),before);self.assertEqual(self.new_routes.guard(self.f.host,self.f.project),candidate_before)
                with self.assertRaisesRegex(Exception,'HOSTING_RENEWAL_OWNER_DENIED'):self.dispatch(new_control,self.grant())
                self.owner='worker';self.dispatch(new_control,self.grant());self.assertEqual(self.old_routes.guard(self.f.host,self.f.project),before)
            def test_pair_requires_gateway_upgrade(self):
                self.dispatch(new_control,self.grant(customHostnames=['example.net','www.example.net'],redirectCustomHostname='example.net'))
                self.assertIsNone(self.old_routes.guard(self.f.host,self.f.project));self.assertIsNotNone(self.new_routes.guard(self.f.host,self.f.project))
            def test_predecessor_bypasses_owner_if_reachable(self):
                self.owner='independent';self.dispatch(new_control,self.grant(),True);self.dispatch(old_control,self.grant());self.assertIsNotNone(self.old_routes.guard(self.f.host,self.f.project))
            def test_dedicated_key_never_admits_publication_mutations(self):
                for op in ('admit-runtime','commit-runtime','fenced-apply','fenced-ack','prepare-runtime'):
                    with self.assertRaisesRegex(Exception,'PRODUCTION_SSH_COMMAND_DENIED'):new_control.ssh_arguments(op+' '+self.f.project,renewal_only=True)
            def test_predecessor_http_serves_across_canonical_owner_transition(self):
                import http.client,threading,hosted_application_http as app
                self.dispatch(old_control,self.grant());fixture=self
                class Channel:
                    def __init__(self,argv,*args):fixture.assertEqual(argv[:4],['docker-fixture','exec','-i','d'*64])
                    def exchange(self,frame):return app.encode_response((200,'text/plain','',b'continuity',[]),fixture.f.domain)
                    def close(self):pass
                with patch.object(runtime,'docker',return_value=['docker-fixture']),patch.object(runtime,'verify_retained_runtime',return_value=({'Id':'d'*64},None)),patch.object(old_gateway,'LineProcess',Channel):
                    with old_http.Gateway(('127.0.0.1',0),{},fetch=self.old_routes.fetch,lookup=self.old_routes.lookup,guard=self.old_routes.guard,application_http=True,public_domain=self.f.domain,host_parser=self.old_routes.resolve,request_host_parser=self.old_routes.resolve_request) as server:
                        t=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);t.start()
                        def get():
                            client=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                            try:
                                client.request('GET','/',headers={'Host':'alpha.fixture.app'});response=client.getresponse();self.assertEqual((response.status,response.read()),(200,b'continuity'))
                            finally:client.close()
                        try:
                            get();self.dispatch(new_control,self.grant());get();self.owner='independent';self.dispatch(new_control,self.grant(),True);get();self.owner='worker';self.dispatch(new_control,self.grant());get()
                        finally:server.shutdown();t.join(2)
            def test_streaming_gateway_unknown_host_probe(self):
                import socket,threading
                from renewal_gateway_transition import unknown_host_request
                from unittest.mock import Mock
                for http,routes in ((old_http,self.old_routes),(new_http,self.new_routes)):
                    with self.subTest(gateway=http.__name__):
                        fetch=Mock(side_effect=AssertionError('unallocated host must never reach application'))
                        stream=Mock(side_effect=AssertionError('unallocated host must never reach relay'))
                        with http.Gateway(('127.0.0.1',0),{},fetch=fetch,lookup=routes.lookup,guard=routes.guard,application_http=True,public_domain=self.f.domain,host_parser=routes.resolve,stream_fetch=stream,request_host_parser=routes.resolve_request) as server:
                            t=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);t.start()
                            try:
                                request=unknown_host_request(self.f.domain)
                                def status(raw):
                                    with socket.create_connection(('127.0.0.1',server.server_port),timeout=3) as client:
                                        client.sendall(raw)
                                        with client.makefile('rb') as response:
                                            line=response.readline(256);response.read();return line
                                self.assertRegex(status(request.replace(b'HTTP/1.1',b'HTTP/1.0',1)),rb'^HTTP/1\.[01] 505 ')
                                self.assertRegex(status(request),rb'^HTTP/1\.[01] 404 ')
                                fetch.assert_not_called();stream.assert_not_called()
                            finally:server.shutdown();t.join(2)
        result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(Compatibility));need(result.wasSuccessful() and result.testsRun==6,'COMPATIBILITY_TEST_FAILED')
    receipt={'schema':1,'predecessor':predecessor,'candidate':candidate,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True}
    if output is not None:
        fd=os.open(output,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'w') as f:json.dump(receipt,f,sort_keys=True,indent=2);f.write('\n')
    print('OCCUPIED_RENEWAL_COMPATIBILITY=PASS TESTS=6 NO_HOST_ACCESS=YES')
    print('PREDECESSOR_CLOSURE_SHA256='+sha(json.dumps(predecessor,sort_keys=True,separators=(',',':')).encode()))
    print('CANDIDATE_CLOSURE_SHA256='+sha(json.dumps(candidate,sort_keys=True,separators=(',',':')).encode()))

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('archive',type=P);p.add_argument('--output',type=P);v=p.parse_args();run(v.archive,v.output)
