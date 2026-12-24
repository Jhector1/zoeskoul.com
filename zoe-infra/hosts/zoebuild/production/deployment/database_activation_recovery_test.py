"""Retained database proof and durable recovery journal contracts."""
import copy
import unittest
from unittest.mock import patch, Mock, call
import renewal_coordinator as r
import hosting_upgrade as h
import activation as a
import application_update_activation as tx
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

    def runtime_config(self):
        cfg=copy.deepcopy(self.cfg)
        cfg['runtime_policy']['v154_controller_transition']={'controller_pins':a.V154_CONTROLLER_PINS,'bundle_sha256':'a'*64}
        return cfg

    def test_database_runtime_peer_requests_exact_scope_and_phase(self):
        scope={'run_id':'a'*64};nonce='b'*64
        for phase in ('replace','open','resume-replace'):
            request=r.database_runtime_request(scope,nonce,phase)
            r.validate_database_runtime_request(request,scope)
            for bad in (dict(request,scope={}),dict(request,phase='fence'),dict(request,nonce='short'),dict(request,operation='routine-submit'),dict(request,extra=True)):
                with self.assertRaises(RuntimeError):r.validate_database_runtime_request(bad,scope)

    def test_database_runtime_web_callback_uses_fresh_exact_proof(self):
        cfg=self.runtime_config();handoff={'container':self.identity};fence=Mock();probe=Mock(return_value=self.reply)
        request=r.retained_active_request(cfg,self.routes)
        with patch.object(r,'retained_web_recovery_guard',return_value=probe) as recovery:
            handle=r.database_runtime_web_handle({},cfg,{},self.routes,handoff,fence)
            recovery.assert_called_once_with({},cfg,{},self.routes,handoff,return_proof=True)
            self.assertTrue(handle('fenced',None,float('inf')))
            probe.assert_not_called()
            self.assertEqual(handle('active',request,float('inf')),self.reply)
            self.assertEqual(probe.call_count,1)
            for action,data in [('worker',None),('active',{**request,'database_count':2}),('fenced',{})]:
                with self.assertRaises(RuntimeError):handle(action,data,float('inf'))
            self.assertEqual(probe.call_count,1)
            probe.return_value={**self.reply,'database_coverage_sha256':'0'*64}
            with self.assertRaises(RuntimeError):handle('active',request,float('inf'))
            fence.side_effect=RuntimeError('WEB_FENCE_LOST')
            with self.assertRaisesRegex(RuntimeError,'WEB_FENCE_LOST'):handle('active',request,float('inf'))

    def test_database_runtime_infra_callback_rejects_drift_or_missing_web_fence(self):
        cfg=self.runtime_config();server=Mock();server.ask.side_effect=[True,self.reply]
        probe=r.database_runtime_server_probe(server,cfg,self.routes)
        args=(1,self.coverage,1,self.pin)
        self.assertEqual(probe(*args),self.reply)
        self.assertEqual(server.ask.call_args_list,[call('fenced',timeout=20),call('active',r.retained_active_request(cfg,self.routes),timeout=20)])
        server.reset_mock();server.ask.side_effect=None
        with self.assertRaises(RuntimeError):probe(1,self.coverage,1,'0'*64)
        server.ask.assert_not_called()
        server.ask.return_value=False
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_RUNTIME_WEB_FENCE'):probe(*args)
        server.reset_mock();server.ask.side_effect=[True,{**self.reply,'container':{**self.identity,'restart_count':2}}]
        with self.assertRaises(RuntimeError):probe(*args)

    def test_database_runtime_authority_pins_controller_and_plan_before_each_probe(self):
        cfg=self.runtime_config();original={'active':self.routes,'controllerPins':a.RPC_TRANSPORT_PRIOR_PINS}
        after={**original,'controllerPins':a.V154_CONTROLLER_PINS};redirect={'after':after}
        doc={'evidence':{'retained_hosting':original}}
        handoff={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':r.sha(r.canonical(original)),'redirect_gateway':redirect}
        v={'renewal_handoff':handoff};probe=Mock();proof={'owner':'independent',**self.plan['databaseCoverage'],'webCoverageVerified':True}
        with patch.object(r,'redirect_control_selected') as controller,patch.object(r,'database_rollout_renewal_proof',return_value=proof) as grant:
            with self.assertRaisesRegex(RuntimeError,'ROUTINE_DATABASE_RUNTIME_PEER_REQUIRED'):tx.routine_database_runtime_authority(None,{},cfg,doc,v,self.plan,None)
            verify=tx.routine_database_runtime_authority(None,{},cfg,doc,v,self.plan,probe)
            h.database_rollout_authority(self.plan,verify);h.database_rollout_authority(self.plan,verify)
            self.assertEqual(controller.call_count,2);grant.assert_called_with(None,{},self.plan,after,self.identity,probe)
            with self.assertRaises(RuntimeError):verify({**self.plan,'version':1})
            self.assertEqual(grant.call_count,2)
            for bad in ({**v,'renewal_handoff':{**handoff,'snapshot_sha256':'0'*64}},{**v,'renewal_handoff':{**handoff,'redirect_gateway':{'after':original}}}):
                with self.assertRaises(RuntimeError):tx.routine_database_runtime_authority(None,{},cfg,doc,bad,self.plan,probe)

    def test_database_runtime_resume_uses_only_exact_interrupted_journal(self):
        digest=h.sha(a.canonical(self.plan));key=(f.PROJECT,self.plan['projects'][0]['releases'][0]['digest'])
        events=[{'event':'hosted-runtime-switch-intent','details':{'planSha256':digest}},
                {'event':'static-runtime-originals-retained','details':{'planSha256':digest,'policySha256':'a'*64,'candidatePolicySha256':'b'*64}},
                {'event':'static-runtime-release-intent','details':{'projectId':key[0],'objectSha256':key[1],'restore':False}}]
        v={'status':'blocked','phase':'replace','prior':'fenced','events':events}
        self.assertEqual(tx.routine_database_resume_attempts(self.plan,digest,v),[key])
        for bad in (dict(v,status='ready'),dict(v,phase='open'),dict(v,prior='new'),dict(v,events=events[1:]),dict(v,events=events+[events[0]]),dict(v,static_runtime_selected={'fixture':True})):
            with self.assertRaises(RuntimeError):tx.routine_database_resume_attempts(self.plan,digest,bad)

    def test_database_runtime_phase_scope_does_not_remove_activation_fence(self):
        cfg=self.runtime_config();self.assertTrue(tx.routine_database_runtime_required(cfg))
        for change in ({'migration_plan':{'fixture':True}}, {'runtime_policy':{**cfg['runtime_policy'],'retain_published_runtimes':True}}, {'runtime_policy':{}}):
            self.assertFalse(tx.routine_database_runtime_required({**cfg,**change}))
        with self.assertRaisesRegex(RuntimeError,'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED'):tx.routine_approval({},cfg)

    def test_live_captured_proof_survives_worker_replacement(self):
        cfg=self.runtime_config();prior={'container':self.identity,'image':self.db['renewalImage'],'revision':self.db['renewalRevision'],
               'key_sha256':r.sha(PUBLIC.encode()),'domain_mode':'paired'}
        doc={'evidence':{'renewal_retained_web':prior}}
        handoff={'owner':'independent','coverage':self.coverage,'container':self.identity,'gateway_replaced':True}
        with patch.object(r,'worker_identity',return_value={'worker':1}),patch.object(r.web,'original_worker',return_value={}) as original,patch.object(r.enrollment,'env_from_worker',return_value={}),patch.object(r,'public_key',return_value=PUBLIC),patch.object(r.web,'retained_probe',return_value=self.reply) as probe,patch.object(r,'retained_web_recovery_guard',side_effect=AssertionError('original already replaced')):
            guard=r.retained_web_guard({'PLATFORM_SYSTEM_ID':'123'},cfg,doc,self.routes,handoff,return_proof=True)
            original.side_effect=AssertionError('original already replaced')
            handle=r.database_runtime_web_handle({},cfg,doc,self.routes,handoff,Mock(),fresh_probe=guard)
            request=r.retained_active_request(cfg,self.routes)
            self.assertEqual(handle('active',request,float('inf')),self.reply)
            self.assertEqual(handle('active',request,float('inf')),self.reply)
            original.assert_called_once();self.assertEqual(probe.call_count,3)
            probe.return_value={**self.reply,'database_count':2}
            with patch.object(r.time,'monotonic',side_effect=[0,0,0,7]):
                with self.assertRaises(RuntimeError):handle('active',request,float('inf'))

    def web_resume_fixture(self):
        def event(name,detail):return {'event':name,'details':detail}
        checkpoint={'count':1,'fingerprint':'a'*32}
        v={'status':'blocked','phase':'deploy','prior':'new','checkpoint':checkpoint,'renewal_handoff':{'container':self.identity},
            'events':[event('checkpoint-before',checkpoint),event('fresh-backup-intent',{}),event('fresh-backup-verified',{'backup':'/var/backups/zoebuild-deploy-web-test'}),event('infra-phase-submit',{'phase':'replace'})]}
        return v

    def test_web_resume_history_admits_only_pre_overlay_boundary(self):
        v=self.web_resume_fixture();backup=v['events'][2]['details']['backup']
        self.assertEqual(tx.routine_database_web_resume_history(v),backup)
        resumed={**v,'phase':'database-resume','prior':'blocked','events':v['events']+[
            {'event':'infra-phase-submit','details':{'phase':'resume-replace'}},
            {'event':'infra-phase-verified','details':{'phase':'resume-replace'}}]}
        self.assertEqual(tx.routine_database_web_resume_history(resumed),backup)
        for bad in ({**v,'status':'passed'}, {**v,'containers':{'web':'candidate'}}, {**v,'overlays':{'web':'candidate'}},
                    {**v,'checkpoint':{}}, {**v,'events':v['events'][:-1]},
                    {**v,'events':v['events']+[{'event':'infra-phase-verified','details':{'phase':'open'}}]},
                    {**v,'events':v['events']+[{'event':'infra-phase-verified','details':{'phase':'resume-replace'}}]},
                    {**v,'events':v['events']+[{'event':'create-intent','details':{}}]},
                    {**v,'events':v['events']+[{'event':'start-requested','details':{'service':'web'}}]}):
            with self.subTest(bad=bad),self.assertRaises(RuntimeError):tx.routine_database_web_resume_history(bad)

    def test_web_resume_reuses_tail_only_after_reauthenticated_ready(self):
        v=self.web_resume_fixture();cfg=self.runtime_config();guard=Mock();fence=Mock();record=Mock();scope={'run_id':'a'*64};doc={}
        for status,expected_phase in [('fenced','replace'),('ready','resume-replace'),('blocked','resume-replace'),('interrupted-or-inactive','resume-replace')]:
            with patch.object(tx,'routine_database_web_resume_context',return_value=({},True,True,True,('auth','worker','web','signer'),('auth','worker','web','signer','receiver'),self.routes,guard,fence)),patch.object(tx,'routine_rpc',side_effect=[{'status':status,'active':False,'phase_ready':status in ('fenced','ready')},{'status':'ready','active':False,'phase_ready':True}]),patch.object(r,'database_runtime_web_phase') as peer,patch.object(tx,'routine_web_finish') as finish:
                tx.routine_database_web_resume(None,{},cfg,{},'web',scope,doc,v,record)
                peer.assert_called_once_with(None,{},cfg,scope,doc,self.routes,v['renewal_handoff'],expected_phase,fence,record,fresh_probe=guard)
                finish.assert_called_once();self.assertIs(finish.call_args.args[-1],guard)
        for remote in ({'status':'opened','active':False,'phase_ready':False},{'status':'ready','active':True,'phase_ready':False},{'status':'fenced','active':False,'phase_ready':False}):
            with patch.object(tx,'routine_database_web_resume_context',return_value=({},True,True,True,(),(),self.routes,guard,fence)),patch.object(tx,'routine_rpc',return_value=remote),patch.object(r,'database_runtime_web_phase') as peer,patch.object(tx,'routine_web_finish') as finish:
                with self.assertRaises(RuntimeError):tx.routine_database_web_resume(None,{},cfg,{},'web',scope,doc,v,record)
                peer.assert_not_called();finish.assert_not_called()

    def test_infra_resume_does_not_repeat_runner_or_controller_replacement(self):
        from contextlib import ExitStack
        cfg=self.runtime_config();digest=h.sha(a.canonical(self.plan));key=(f.PROJECT,self.plan['projects'][0]['releases'][0]['digest'])
        v={'status':'blocked','phase':'replace','prior':'fenced','events':[
            {'event':'hosted-runtime-switch-intent','details':{'planSha256':digest}},
            {'event':'static-runtime-originals-retained','details':{'planSha256':digest,'policySha256':'a'*64,'candidatePolicySha256':'b'*64}},
            {'event':'static-runtime-release-intent','details':{'projectId':key[0],'objectSha256':key[1],'restore':False}}],
            'renewal_handoff':{'redirect_gateway':{'after':{'active':self.routes}}}}
        engine,c,co,admission,act,app=[Mock() for _ in range(6)];co.RUNNER='runner';act.preview_runner_environment.return_value=False
        authority=Mock();probe=Mock();record=Mock();doc={'component_selected':True};binding={'result':{'plan_sha256':digest}}
        with ExitStack() as st:
            def mock(obj,name,**kw):return st.enter_context(patch.object(obj,name,**kw))
            mock(tx,'routine_modules',return_value=(engine,c,co,admission,act,app));mock(tx,'routine_current',return_value={});mock(tx,'routine_hosted_binding',return_value=binding);mock(tx,'routine_hosted_plan',return_value=self.plan)
            mock(tx,'routine_database_runtime_authority',return_value=authority);mock(tx,'routine_gateway_fence',return_value={'Id':'runner'});mock(tx,'routine_live_config');admission.old_snapshot.return_value=True
            mock(h,'database_rollout_authority');switch=mock(tx,'routine_static_switch');selected=mock(tx,'routine_static_selected');routes=mock(h,'verify_static_routes',return_value=True)
            proof=mock(tx,'routine_infra_proof',return_value=('ready',False,True));save=mock(tx,'routine_save')
            tx.routine_database_infra_resume(None,{},cfg,{},'infra',{},doc,v,record,probe)
            self.assertTrue(switch.call_args.kwargs['resume']);self.assertIs(switch.call_args.kwargs['probe_web'],probe);selected.assert_not_called();save.assert_called_once()
            co.stop_old.assert_not_called();co.ops.recreate_stopped.assert_not_called();co.ops.start_prepared.assert_not_called()
            switch.reset_mock();save.reset_mock()
            tx.routine_database_infra_resume(None,{},cfg,{},'infra',{},doc,{**v,'status':'ready','static_runtime_selected':{'receipt':True}},record,probe)
            switch.assert_not_called();selected.assert_called_once();routes.assert_called_once();save.assert_called_once()
            switch.reset_mock();save.reset_mock()
            with self.assertRaises(RuntimeError):tx.routine_database_infra_resume(None,{},cfg,{},'infra',{},doc,{**v,'events':v['events'][:1]},record,probe)
            switch.assert_not_called();save.assert_not_called()

if __name__=='__main__':unittest.main()
