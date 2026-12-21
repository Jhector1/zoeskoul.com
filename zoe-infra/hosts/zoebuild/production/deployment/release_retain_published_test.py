"""Platform-only activation scope; no hosted runtime or gateway mutations."""
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import activation as a
import application_update as app
import application_update_activation as act
import release_automation as auto
import release_bind_hosted as binding
import release_build as build
import release_database_coordinated_test as db
import release_automation_test as fixtures
import release_stage_hosted_test as f
import renewal_coordinator as renewal
from renewal_control_transition_test import PUBLIC


class RetainPublished(unittest.TestCase):
    def setUp(self):
        case=db.DatabaseCoordinated();case.setUp()
        self.observed=case.observed;self.proof=case.proof
        self.plan=auto.manifest_plan(self.observed,retain_published_runtimes=True)
        self.policy=auto.coordinated_policy(fixtures.prior_policy(),self.observed['images'],fixtures.shared(self.observed['images']),database_rollout=self.proof,retain_published_runtimes=True)
        self.cfg=app.stage_arguments(f.REV,self.observed['images']['app_image'],self.observed['images']['runner_image'],policy=self.policy)

    def test_explicit_policy_approval_and_no_runtime_switch(self):
        self.assertTrue(self.plan['retain_published_runtimes'])
        self.assertIn('activate-platform-and-verify',self.plan['steps'])
        self.assertNotIn('rpc_transport_transition',self.policy)
        self.assertTrue(act.routine_approval({},self.cfg)['retain_published_runtimes'])
        self.assertFalse(act.routine_approval({},self.cfg)['migration_authorized'])
        full=copy.deepcopy(self.cfg);full['runtime_policy'].pop('retain_published_runtimes')
        with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):act.routine_approval({},full)
        with self.assertRaisesRegex(RuntimeError,'RETAIN_PUBLISHED_RUNTIMES_MUTATION_DENIED'):
            act.routine_static_switch(None,None,self.cfg,None,None,None,None,None,None,None,None,None,None,None)
        with self.assertRaises(RuntimeError):a.runtime_policy({**self.policy,'rpc_transport_transition':True})

    def test_retained_handoff_does_not_replace_gateway_or_owner(self):
        expected={f.PROJECT:{'operationId':'o','deploymentId':'d','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture','hostname':'fixture.test'}}
        self.proof['routeCoverage']=renewal.owner.route_coverage(expected,database_projects=[f.PROJECT])
        cfg=copy.deepcopy(self.cfg);cfg['runtime_policy']['database_rollout']=self.proof
        scope={'fixture':True}
        q=renewal.initial_request(scope,'a'*64,PUBLIC,self.proof['routeCoverage'],1,'retained')
        snapshot={'active':expected};doc={'evidence':{'retained_hosting':snapshot,'renewal_retained_infra':True}}
        identity=self.proof['serviceIdentity']
        reply={'schema':1,'container':identity,'mode':'active','routes':1,'coverage_sha256':self.proof['routeCoverage'],
               'database_count':1,'database_coverage_sha256':self.proof['databaseCoverage']['sha256']}
        server=Mock()
        server.ask.side_effect=lambda action,*args,**kwargs:reply if action=='active' else True
        save=Mock()
        with patch.object(renewal,'existing_infra',return_value=snapshot),patch.object(renewal.gateway,'switch_redirect_protocol') as switch,patch.object(renewal.owner,'transfer') as transfer,patch.object(renewal.owner,'switch_existing_owner') as owner:
            result=renewal.infra_handoff(None,{},cfg,doc,q,server,Mock(),Mock(),save)
            self.assertEqual(result['phase'],'independent-proved')
            self.assertTrue(result['retained_existing'])
            self.assertNotIn('redirect_gateway',result)
            switch.assert_not_called();transfer.assert_not_called();owner.assert_not_called()
            save.assert_called_once_with(result)
            self.assertEqual(server.finish.call_args.args[0]['gateway_replaced'],False)
            self.assertTrue(any(call.args[0]=='active' and call.args[1]['database_count']==1 for call in server.ask.call_args_list))

    def test_infra_replace_and_open_preserve_exact_retained_runtime(self):
        from contextlib import ExitStack
        import deploy as engine,checks as c,cutover_coordinator as co,runner_admission as admission
        import hosting_upgrade as hosting
        doc={'component_selected':False,'evidence':{'retained_hosting':{'fixture':True}}}
        attached={'result':{'plan_sha256':'a'*64}}
        handoff={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'}}
        v={'prior':'fenced','renewal_handoff':handoff};record=Mock()
        gate={'opened':False};row={'Id':'old','Image':'old','State':{'Running':True,'Health':{'Status':'healthy'}}}
        def open_gate(c,svc,cid,opened,guard,record):guard();gate['opened']=opened
        with ExitStack() as stack:
            def mock(obj,name,**kw):return stack.enter_context(patch.object(obj,name,**kw))
            mock(act,'routine_current',return_value={});mock(co,'service',return_value={})
            mock(act,'routine_hosted_binding',return_value=attached)
            mock(act,'routine_row',return_value=row);mock(act,'routine_plan_files')
            mock(act,'routine_retained');mock(act,'routine_executor')
            mock(act,'routine_retained_hosting');mock(act,'routine_gateway_fence')
            mock(act,'routine_infra_proof');mock(act,'routine_save',side_effect=lambda d,v,**kw:v.update(kw))
            switch=mock(act,'routine_static_switch');upgrade=mock(renewal,'upgrade_gateway')
            mock(admission,'check_dir',side_effect=lambda _:gate['opened'])
            mock(admission,'change_gate',side_effect=open_gate)
            mock(act,'routine_hosted_plan',return_value=self.plan);routes=mock(hosting,'verify_static_routes',return_value=True)
            act.routine_infra_run(None,{},self.cfg,{},'infra',{},doc,v,'replace',record)
            self.assertEqual(v['status'],'ready');self.assertFalse(gate['opened'])
            self.assertNotIn('static_runtime_selected',v)
            v['prior']='ready';act.routine_infra_run(None,{},self.cfg,{},'infra',{},doc,v,'open',record)
            self.assertEqual(v['status'],'opened');self.assertTrue(gate['opened'])
            switch.assert_not_called();upgrade.assert_not_called();routes.assert_called_once()
            self.assertNotIn('static_runtime_selected',v)
            self.assertTrue(any(call.args[0]=='published-runtime-replacement-deferred' for call in record.call_args_list))

    def test_supersede_bound_only_after_both_unapproved(self):
        old_plan=auto.manifest_plan(self.observed)
        old_cfg=copy.deepcopy(self.cfg);old_cfg['runtime_policy'].pop('retain_published_runtimes')
        old_binding={'schema':1,'request':{'image':f.HOST,'review':self.observed['hosting_rollout'],'prepared':f.PINS,'preparation_sha256':'a'*64,'build_receipt_sha256':'b'*64},'result':f.RESULT}
        old={'schema':1,'identity':{'release':old_cfg,'binding':old_binding,'manifest_sha256':act.sha(act.canonical(f.M)),'source_sha256':'e'*64},'phase':'bound','activation_authorized':False,'result':{'pins':f.PINS,'tool_sha256':'d'*64}}
        for approved in (True,False):
            with self.subTest(approved=approved),tempfile.TemporaryDirectory() as tmp:
                state=Path(tmp);rev=f.REV
                for suffix,v in (('.automation-plan.json',old_plan),('.coordinated-preparation.json',{'fixture':'prepare'}),('.coordinated-hosted-stage.json',{'fixture':'stage'}),('.hosted-bind.json',old)):
                    build.atomic_receipt(state/(rev+suffix),v)
                scope=act.routine_scope(f.M,old_cfg,f.PINS,'d'*64)
                def status(engine,m,s,tool,role,*,require_unapproved):
                    self.assertTrue(require_unapproved);self.assertEqual(s,scope)
                    if approved and role=='infra':raise RuntimeError('already approved')
                    return {'schema':1,'scope':scope,'role':role,'status':'new','events':[],'systemd_active':False,**({'renewal_diagnostics':{'preflight':{'schema':1}}} if role=='web' else {})}
                with patch.object(act,'routine_peer_local') as peer:
                    run=lambda:auto.supersede_bound_for_retention(state,Mock(),f.M,rev,self.plan,allow_start=True,read_status=status)
                    if approved:
                        with self.assertRaisesRegex(RuntimeError,'already approved'):run()
                        peer.assert_not_called();self.assertTrue((state/(rev+'.hosted-bind.json')).exists())
                    else:
                        run();peer.assert_called_once();self.assertEqual(peer.call_args.args[-1],'revoke')
                        self.assertFalse((state/(rev+'.hosted-bind.json')).exists())
                        self.assertEqual(auto.read(state/(rev+'.automation-plan.json')),self.plan)
                        self.assertEqual(auto.read(state/(rev+'.retain-published-runtimes-superseded')/(rev+'.hosted-bind.json')),old)
                        run();peer.assert_called_once()

if __name__=='__main__':unittest.main()
