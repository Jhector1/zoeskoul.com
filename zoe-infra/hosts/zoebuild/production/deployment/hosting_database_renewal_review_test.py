"""Two-host compatibility probe; no SSH, Docker, credentials or databases."""
import copy
import hashlib
import json
from pathlib import Path
import shlex
import sys
import unittest
from unittest.mock import patch
import hosting_upgrade as h
import renewal_coordinator as renewal
import renewal_owner_transition as owner
import renewal_control_transition as control
import deploy as engine

class DatabaseRenewalReview(unittest.TestCase):
    def setUp(self):
        self.project='project-db'
        identity={'operationId':'operation-db','deploymentId':'deployment-db','fence':'1','sourceVersion':1,
                  'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture-token','hostname':'db.sites.zoebuild.test'}
        self.scope={'active':{self.project:identity},'databaseCoverage':{'projects':[self.project],'sha256':'c'*64}}
        self.proof={'schema':1,'container':{'id':'d'*64,'image_id':'sha256:'+'e'*64,'started_at':'fixture','restart_count':0},
                    'mode':'active','routes':1,'coverage_sha256':owner.route_coverage(self.scope['active'],database_projects=[self.project]),
                    'database_count':1,'database_coverage_sha256':'c'*64}
        self.result={'image':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'f'*64,'revision':'a'*40,'proof':self.proof}

    def infra(self,scope=None,mode='independent'):
        return ('HOSTING_DATABASE_RENEWAL_OWNER='+mode+'\nHOSTING_DATABASE_RENEWAL_SCOPE='+json.dumps(self.scope if scope is None else scope)+'\n').encode()

    def web(self,result=None):
        return ('HOSTING_DATABASE_RENEWAL_WEB_PROOF='+json.dumps(self.result if result is None else result)+'\n').encode()

    def test_bracketed_read_only_probe(self):
        with patch.object(h,'resource_preflight_local',return_value=self.infra()) as infra,patch.object(engine,'status_ssh',return_value=self.web()) as ssh:
            proof=h.database_renewal_review_local()
            self.assertEqual(infra.call_count,2)
            self.assertEqual(infra.call_args.kwargs,{'capture':True,'renewal_scope':True})
            self.assertFalse(proof['activationAuthorized']);self.assertFalse(proof['productionMutated'])
            self.assertEqual(proof['databaseCoverage'],self.scope['databaseCoverage'])
            args=shlex.split(ssh.call_args.args[2]);self.assertEqual(ssh.call_args.args[1],'web')
            self.assertEqual(args[:5],['sudo','/usr/bin/python3','-I','-B','-c'])
            compile(args[5],'remote-web-loader','exec')
            self.assertIn('coverage-database',args[5])
            self.assertEqual(json.loads(args[-1])['databaseCoverage'],'c'*64)

    def test_wrong_owner_or_unacknowledged_database_fails(self):
        with patch.object(h,'resource_preflight_local',return_value=self.infra(mode='worker')),patch.object(engine,'status_ssh') as ssh:
            with self.assertRaisesRegex(RuntimeError,'DATABASE_RENEWAL_OWNER'):h.database_renewal_review_local()
            ssh.assert_not_called()
        bad=copy.deepcopy(self.result);bad['proof']['database_coverage_sha256']='0'*64
        with patch.object(h,'resource_preflight_local',return_value=self.infra()),patch.object(engine,'status_ssh',return_value=self.web(bad)):
            with self.assertRaisesRegex(RuntimeError,'WEB_DATABASE_COVERAGE'):h.database_renewal_review_local()

    def test_scope_drift_fails(self):
        bad=copy.deepcopy(self.scope);bad['databaseCoverage']['sha256']='0'*64
        with patch.object(h,'resource_preflight_local',side_effect=[self.infra(),self.infra(bad)]),patch.object(engine,'status_ssh',return_value=self.web()):
            with self.assertRaisesRegex(RuntimeError,'SCOPE_DRIFT'):h.database_renewal_review_local()

    def test_canonical_grant_coverage(self):
        sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'publish-control'))
        try:
            import production_runtime_grants as grants,production_route_grants as routes
            identity=self.scope['active'][self.project];pid=self.project
            route={**identity,'projectId':pid,'ownerId':'owner-db','snapshotSha256':'2'*64,'databaseRequired':True,'customHostnames':[]}
            grant={k:v for k,v in route.items() if k not in ('activatedAt','databaseRequired','customHostnames')}
            grant.update(sourceOperationId=grant['operationId'],phase='committed',activationToken=route['activatedAt'],resourceId='resource-db',
                         allocationId='3'*32,clusterSystemId='123',database='zb_'+'4'*40)
            binding=grants.source_binding({**grant,'issuedAtMs':1,'expiresAtMs':10001})
            evidence={'projects':[{'projectId':pid,'status':'current-runtime-verified','databaseBindingSha256':hashlib.sha256(control.canonical(binding)).hexdigest(),'activeObjectSha256':grant['objectSha256']}]}
            cfg={'projects':{pid:{'databaseRequired':True}}};ns={'require':h.need,'private_dir':lambda x:x,'read_config':lambda:cfg}
            with patch.object(grants,'read',return_value={**grant,'issuedAtMs':1,'expiresAtMs':10001}),patch.object(grants,'retained_binding',return_value=binding),patch.object(routes,'read',return_value=route):
                actual=h.database_renewal_scope(ns,cfg,Path('/fixture'),[],{},evidence)
                self.assertEqual(actual['databaseCoverage'],{'projects':[pid],'sha256':control.database_coverage([grant])})
                self.assertEqual(actual['active'],self.scope['active'])
                with patch.object(grants,'retained_binding',return_value={}):
                    with self.assertRaisesRegex(RuntimeError,'RENEWAL_BINDING'):h.database_renewal_scope(ns,cfg,Path('/fixture'),[],{},evidence)
        finally:sys.path.pop(0)

if __name__=='__main__':unittest.main()
