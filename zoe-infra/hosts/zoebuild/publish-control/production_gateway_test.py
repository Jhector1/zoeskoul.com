import copy
import http.client
import io
import json
import os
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
        self.grant={**self.op['target'],'projectId':self.project,'ownerId':'owner-route','hostname':self.host,'operationId':self.op['operationId'],'fence':'1','snapshotSha256':self.entry['snapshotSha256'],'activatedAt':'2026-12-11T00:00:00.000000+00:00','databaseRequired':False,'issuedAtMs':self.now,'expiresAtMs':self.now+10000}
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
        self.commit();grants.install(self.root,self.entry,self.grant)
        seen=[];owner=self
        class Channel:
            def __init__(self,argv,*args):seen.append(argv)
            def exchange(self,frame):
                owner.assertEqual(frame['origin'],'https://alpha.fixture.app')
                owner.assertEqual(frame['method'],'POST');owner.assertEqual(frame['body'],'YWJj')
                if frame['path']=='/expire':(owner.root/'runtime-grants'/'route.json').unlink()
                return app.encode_response((200,'text/plain','',b'authorized',[['set-cookie','sid=x; Secure; Path=/']]),owner.domain)
            def close(self):pass
        cid='d'*64
        with patch.object(runtime,'docker',return_value=['docker-fixture']),patch.object(runtime,'verify_retained_runtime',return_value=({'Id':cid},None)) as verify,patch.object(prod,'LineProcess',Channel):
            with gateway.Gateway(('127.0.0.1',0),{},fetch=self.routes.fetch,lookup=self.routes.lookup,guard=self.routes.guard,application_http=True,public_domain=self.domain) as server:
                thread=threading.Thread(target=server.serve_forever,kwargs={'poll_interval':.01},daemon=True);thread.start()
                def req(path,host='alpha.fixture.app'):
                    c=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=3)
                    try:c.request('POST',path,body=b'abc',headers={'Host':host,'Origin':'https://'+host});response=c.getresponse();return response.status,response.read()
                    finally:c.close()
                try:
                    self.assertEqual(req('/api'),(200,b'authorized'))
                    self.assertEqual(seen[0][:4],['docker-fixture','exec','-i',cid])
                    self.assertTrue(verify.call_args.kwargs['committed_only'])
                    self.assertEqual(req('/api','beta.fixture.app')[0],404)
                    self.assertEqual(req('/expire')[0],404)
                    self.assertEqual(req('/api')[0],404)
                    self.assertEqual(len(seen),2)
                finally:server.shutdown();thread.join(2)
    def test_ssh_key_cannot_start_listener(self):
        import production_hosted_control as ctl
        self.assertEqual(ctl.ssh_arguments('renew-route-grant '+self.project),['renew-route-grant',self.project])
        for command in ('serve '+self.project,'worker '+self.project,'renew-route-grant '+self.project+';id'):
            with self.assertRaises(Exception):ctl.ssh_arguments(command)
