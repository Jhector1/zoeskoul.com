"""Retained database proof and durable recovery journal contracts."""
import copy
import unittest
from unittest.mock import patch
import renewal_coordinator as r
import hosting_upgrade as h
import activation as a
import release_stage_hosted_test as f
from hosting_database_stage_review_test import DatabaseStageReview
from renewal_control_transition_test import PUBLIC

class DatabaseActivationRecovery(unittest.TestCase):
    def setUp(self):
        fixture=DatabaseStageReview();fixture.setUp();self.plan=fixture.plan
        self.routes={f.PROJECT:{'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,
                     'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture','hostname':'example.test'}}
        self.coverage=r.owner.route_coverage(self.routes,database_projects=[f.PROJECT])
        self.identity={'id':'3'*64,'image_id':'sha256:'+'4'*64,'started_at':'fixture','restart_count':0}
        self.pin=self.plan['databaseCoverage']['sha256']
        self.db={'schema':1,'routes':1,'databaseCoverage':self.plan['databaseCoverage'],'routeCoverage':self.coverage,
                 'renewalImage':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'5'*64,'renewalRevision':'6'*40,
                 'serviceIdentity':self.identity,'activationAuthorized':False,'productionMutated':False}
        self.cfg={'runtime_policy':{'database_rollout':self.db,'hosted_renewal':{'paired_domains':True}}}
        self.reply={'schema':1,'container':self.identity,'mode':'active','routes':1,'coverage_sha256':self.coverage,
                    'database_count':1,'database_coverage_sha256':self.pin}
    def test_bound_handoff_request(self):
        request=r.initial_request({},'a'*64,PUBLIC,self.coverage,1,'retained')
        r.validate_request(request,{},self.routes,'retained',cfg=self.cfg)
        self.assertEqual(r.retained_active_request(self.cfg,self.routes),{'routes':1,'coverage':self.coverage,'database_count':1,'database_coverage':self.pin})
        with self.assertRaises(RuntimeError):r.validate_request(request,{},self.routes,'retained')
        for field,value in [('coverage','0'*64),('count',2),('mode','initial')]:
            with self.subTest(field=field),self.assertRaises(RuntimeError):
                r.validate_request({**request,field:value},{},self.routes,'retained',cfg=self.cfg)
    def test_proof_pinned_identity_and_database(self):
        self.assertEqual(r.retained_active_proof(self.cfg,self.routes,self.reply),self.identity)
        for change in ('missing','count','coverage','identity'):
            bad=copy.deepcopy(self.reply)
            if change=='missing':bad.pop('database_count')
            if change=='count':bad['database_count']=2
            if change=='coverage':bad['database_coverage_sha256']='0'*64
            if change=='identity':bad['container']['restart_count']=1
            with self.subTest(change=change),self.assertRaises(RuntimeError):
                r.retained_active_proof(self.cfg,self.routes,bad)
    def test_normal_and_restarted_guard_have_same_db_scope(self):
        prior={'container':self.identity,'image':self.db['renewalImage'],'revision':self.db['renewalRevision'],
               'key_sha256':r.sha(PUBLIC.encode()),'domain_mode':'paired'}
        doc={'evidence':{'renewal_retained_web':prior}}
        handoff={'owner':'independent','coverage':self.coverage,'container':self.identity,'gateway_replaced':False}
        with patch.object(r,'worker_identity',return_value={'worker':1}),patch.object(r.web,'original_worker',return_value={}),patch.object(r.enrollment,'env_from_worker',return_value={}),patch.object(r.enrollment,'inspect',return_value={}),patch.object(r.web,'identity',return_value={'worker':1}),patch.object(r.enrollment,'env_from_retained_worker',return_value={}),patch.object(r,'public_key',return_value=PUBLIC),patch.object(r.web,'retained_probe',return_value=self.reply) as probe:
            for helper in (r.retained_web_guard,r.retained_web_recovery_guard):
                guard=helper({'PLATFORM_SYSTEM_ID':'123'},self.cfg,doc,self.routes,handoff)
                self.assertTrue(guard())
                self.assertEqual(probe.call_args.kwargs['database_count'],1)
                self.assertEqual(probe.call_args.kwargs['database_coverage'],self.pin)
                probe.return_value={**self.reply,'database_coverage_sha256':'0'*64}
                with patch.object(r.time,'monotonic',side_effect=[0,0,7]):
                    with self.assertRaisesRegex(RuntimeError,'COVERAGE_LOST'):guard()
                probe.return_value=self.reply
    def test_durable_attempt_scope_after_interruption(self):
        digest=h.sha(a.canonical(self.plan))
        key=(f.PROJECT,self.plan['projects'][0]['releases'][0]['digest'])
        other=(f.PROJECT,self.plan['projects'][0]['releases'][1]['digest'])
        def event(name,detail):return {'event':name,'details':detail}
        def detail(k):return {'projectId':k[0],'objectSha256':k[1],'restore':False}
        originals=event('static-runtime-originals-retained',{'planSha256':digest,'policySha256':'a'*64,'candidatePolicySha256':'b'*64})
        intent=event('static-runtime-release-intent',detail(key))
        mutate=event('database-runtime-mutation-intent',{**detail(key),'action':'shadow-create'})
        end=event('static-runtime-release-completed',detail(key))
        self.assertEqual(h.database_rollout_attempts(self.plan,digest,[originals]),[])
        self.assertEqual(h.database_rollout_attempts(self.plan,digest,[originals,intent,mutate]),[key])
        self.assertEqual(h.database_rollout_attempts(self.plan,digest,[originals,intent,end,event('static-runtime-release-intent',detail(other))]),[key,other])
        for events in ([intent], [originals,mutate], [originals,intent,event('static-runtime-release-completed',detail(other))],
                       [originals,event('static-runtime-release-intent',{**detail(key),'restore':True})],
                       [originals,intent,end,event('static-runtime-rollout-verified',{'restore':False,'planSha256':digest})]):
            with self.subTest(events=events),self.assertRaises(RuntimeError):
                h.database_rollout_attempts(self.plan,digest,events)

if __name__=='__main__':unittest.main()
