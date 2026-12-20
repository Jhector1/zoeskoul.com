import contextlib
import copy
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch
import zipfile

import activation as a
import application_update as app
import application_update_activation as act
import deploy
import hosting_upgrade as hosting
import release_bind_hosted as bind
import release_stage_hosted_test as f
import release_prepare_test as prep
import release_build as build
import renewal_coordinator as renewal

class Tests(unittest.TestCase):
    def setup_receipt(self,state):
        build.atomic_receipt(state/(f.REV+'.preparation.json'),f.PREP)
        cfg,req=bind.staging.preparation_request(f.M,state,f.OBS)
        build.atomic_receipt(state/(f.REV+'.hosted-stage.json'),{'schema':1,'phase':'staged','identity':{'release':cfg,'request':req},'activation_authorized':False,'result':f.RESULT})
        return cfg,req

    def test_bind_reuses_stage_and_no_activation(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);cfg,req=self.setup_receipt(state)
            engine=Mock();dispatch=Mock(return_value={'pins':f.PINS,'tool_sha256':'e'*64})
            discovery=Mock(return_value=({'policy':prep.POLICY},prep.BUNDLE))
            with patch.object(build,'remote_head',return_value=f.REV),patch.object(act,'routine_peer_local') as peer:
                value=bind.bind(Mock(),state,engine,f.M,f.OBS,discover=discovery,dispatch=dispatch)
                self.assertEqual(value['phase'],'bound')
                self.assertFalse(value['activation_authorized'])
                self.assertEqual(dispatch.call_args.kwargs['hosted_binding'],{'schema':1,'request':req,'result':f.RESULT})
                peer.assert_not_called() # dispatch owns binding
                self.assertEqual(bind.bind(Mock(),state,engine,f.M,f.OBS,discover=discovery,dispatch=dispatch),value)
                self.assertEqual(dispatch.call_count,1)
                self.assertEqual(peer.call_args.args[-1],'status')
                with patch.object(bind,'source_pin',return_value='f'*64),self.assertRaisesRegex(RuntimeError,'BIND_RECEIPT_DRIFT'):
                    bind.bind(Mock(),state,engine,f.M,f.OBS,discover=discovery,dispatch=dispatch)

    def test_activation_intent_precedes_submit_and_no_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);cfg,req=self.setup_receipt(state);engine=Mock()
            value={'schema':1,'phase':'bound','activation_authorized':False,
                   'identity':{'release':cfg,'binding':{'schema':1,'request':req,'result':f.RESULT},'manifest_sha256':a.sha(a.canonical(f.M)),'source_sha256':bind.source_pin()},
                   'result':{'pins':f.PINS,'tool_sha256':'e'*64}}
            target=state/(f.REV+'.hosted-bind.json')
            build.atomic_receipt(target,value)
            def submit(*args):
                self.assertEqual(args[-1],'activate')
                self.assertEqual(json.loads(target.read_text())['phase'],'activation-intent')
                raise RuntimeError('lost transport')
            with patch.object(build,'remote_head',return_value=f.REV),patch.object(act,'routine_peer_local',side_effect=submit) as peer:
                with self.assertRaisesRegex(RuntimeError,'lost transport'):bind.activate(Mock(),state,engine,f.M,value)
                intent=json.loads(target.read_text())
                with self.assertRaisesRegex(RuntimeError,'ACTIVATION_SCOPE'):bind.activate(Mock(),state,engine,f.M,intent)
                peer.assert_called_once();engine.routine_wait_local.assert_not_called()
            engine.routine_wait_local.return_value='deployed';bind.wait(state,engine,f.M,intent)
            self.assertEqual(json.loads(target.read_text())['phase'],'deployed')

    def test_resume_only_proven_aborted_before_maintenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);cfg,req=self.setup_receipt(state);engine=Mock()
            value={'schema':1,'phase':'activation-intent','activation_authorized':True,
                   'identity':{'release':cfg,'binding':{'schema':1,'request':req,'result':f.RESULT},'manifest_sha256':a.sha(a.canonical(f.M)),'source_sha256':bind.source_pin()},
                   'result':{'pins':f.PINS,'tool_sha256':'e'*64}}
            target=state/(f.REV+'.hosted-bind.json');build.atomic_receipt(target,value)
            scope=act.routine_scope(f.M,cfg,f.PINS,'e'*64)
            infra={'schema':1,'scope':scope,'role':'infra','status':'new','systemd_active':False,'events':[]}
            web={'schema':1,'scope':scope,'role':'web','status':'aborted-before-maintenance','systemd_active':False,'events':[],'phase':'deploy','prior':'new','error':'ROUTINE_INFRA_BUSY'}
            reader=Mock(side_effect=[infra,web]);engine.routine_wait_local.return_value='deployed'
            with patch.object(build,'remote_head',return_value=f.REV),patch.object(act,'routine_peer_local') as peer:
                bind.resume_before_maintenance(Mock(),state,engine,f.M,value,read_status=reader)
                self.assertEqual([x.args[-1] for x in peer.call_args_list],['status','activate'])
                self.assertEqual(json.loads(target.read_text())['phase'],'deployed')
                build.atomic_receipt(target,value)
                for bad in ({**web,'events':[{'event':'maintenance-started'}]},{**web,'systemd_active':True},{**web,'status':'blocked'},{**web,'error':'SUBMISSION_OUTCOME_REVIEW'},{**web,'prior':'running'}):
                    peer.reset_mock();reader=Mock(side_effect=[infra,bad])
                    with self.assertRaisesRegex(RuntimeError,'RESUME_WEB_NOT_SAFE'):bind.resume_before_maintenance(Mock(),state,engine,f.M,value,read_status=reader)
                    peer.assert_not_called()
                reader=Mock(side_effect=[{**infra,'status':'fenced'},web])
                with self.assertRaisesRegex(RuntimeError,'RESUME_INFRA_NOT_NEW'):bind.resume_before_maintenance(Mock(),state,engine,f.M,value,read_status=reader)
                peer.assert_not_called()

    def test_read_transaction_status_rejects_scope_drift(self):
        engine=Mock();scope=act.routine_scope(f.M,f.CFG,f.PINS,'e'*64)
        row={'schema':1,'scope':scope,'role':'infra','status':'new','systemd_active':False,'events':[]}
        engine.status_ssh.return_value=(json.dumps(row)+'\r\n').encode()
        self.assertEqual(bind.read_transaction_status(engine,f.M,scope,'e'*64,'infra'),row)
        self.assertIn('transaction-status',engine.status_ssh.call_args.args[2])
        engine.status_ssh.return_value=json.dumps({**row,'role':'web'}).encode()
        with self.assertRaisesRegex(RuntimeError,'RESUME_STATUS_SCOPE'):bind.read_transaction_status(engine,f.M,scope,'e'*64,'infra')

    def test_binding_attachment_is_scope(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg,req=self.setup_receipt(Path(tmp));binding={'schema':1,'request':req,'result':f.RESULT}
            self.assertEqual(act.routine_hosted_binding_value(cfg,f.PINS,binding),binding)
            for bad in ({**binding,'result':{**f.RESULT,'plan_sha256':'bad'}},{**binding,'request':{**req,'prepared':{'web':'f'*64,'infra':'e'*64}}}):
                with self.assertRaises(RuntimeError):act.routine_hosted_binding_value(cfg,f.PINS,bad)
            s1=act.routine_scope(f.M,cfg,f.PINS,'a'*64);s2=act.routine_scope(f.M,cfg,f.PINS,'b'*64)
            self.assertNotEqual(s1,s2)
            # Actual package verifier accepts only the exact attachment bytes.
            path=Path(tmp)/'code';path.mkdir()
            names=app.PREPARE_MODULES+('hosted-stage-binding.json',)
            for name in names:(path/name).write_bytes(a.canonical(binding) if name.endswith('.json') else b'fixture')
            with zipfile.ZipFile(path/'package.zip','w') as z:
                for name in names:z.writestr(name,(path/name).read_bytes())
            digest=a.sha((path/'package.zip').read_bytes())
            with patch.object(act,'safe'):
                act.routine_verify_package(path,digest)
                (path/'hosted-stage-binding.json').write_text('{}')
                with self.assertRaisesRegex(RuntimeError,'PACKAGE_MODULE_DRIFT'):act.routine_verify_package(path,digest)

    def test_routes_exact_expected_redirect_and_reject_non_html(self):
        plan=copy.deepcopy(f.PLAN);plan['oldConfig']['publicDomain']='example.site'
        expected={'active':{f.PROJECT:{'hostname':'app.sites.zoebuild.test','customHostnames':['www.example.com','example.com'],'redirectCustomHostname':'example.com'}}}
        targets=hosting.static_route_targets(plan,expected)
        self.assertEqual(targets,{'app.example.site':None,'www.example.com':'example.com','example.com':None})
        path='/?fixture=1'
        self.assertTrue(hosting.static_route_response(None,path,{'status':200,'html':True,'location':None}))
        self.assertFalse(hosting.static_route_response(None,path,{'status':400,'html':True,'location':None}))
        self.assertFalse(hosting.static_route_response(None,path,{'status':200,'html':False,'location':None}))
        self.assertTrue(hosting.static_route_response('example.com',path,{'status':308,'html':False,'location':'https://example.com'+path}))
        self.assertFalse(hosting.static_route_response('example.com',path,{'status':308,'html':False,'location':'https://foreign.example'+path}))
        with patch('socket.getaddrinfo',return_value=[(2,1,6,'',('127.0.0.1',443))]):
            with self.assertRaisesRegex(RuntimeError,'PUBLIC_DNS_SCOPE'):hosting.static_public_probe('example.com',path)
        compile(hosting.STATIC_SIGNED_PROBES,'signed','exec')

    def test_actual_coordinator_switch_journals_before_selected(self):
        expected={'controller':'/opt/fixture','controllerPins':{'a':'b'},'configSha256':{}}
        doc={'evidence':{'retained_hosting':expected}}
        handoff={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':a.sha(a.canonical(expected))}
        v={'renewal_handoff':handoff};binding={'result':f.RESULT}
        new=Mock();c=Mock();co=Mock();admission=Mock();events=[];d=Mock()
        record=lambda name,detail:events.append(name)
        with contextlib.ExitStack() as stack:
            def mock(obj,name,**kw):return stack.enter_context(patch.object(obj,name,**kw))
            mock(act,'routine_hosted_plan',return_value=f.PLAN)
            mock(act,'routine_gateway_fence')
            mock(renewal,'retained_proof')
            mock(renewal,'settings',return_value={'compatibility':{'candidate':{'a':'b'}}})
            mock(renewal,'candidate_control',return_value=Path('/opt/fixture'))
            mock(renewal.owner,'marker',return_value=b'independent\n')
            mock(hosting,'old_controller_pins',return_value={'a':'b'})
            mock(hosting,'no_publication_mutation_inflight')
            mock(renewal,'existing_infra',return_value={'selected':True})
            mock(hosting,'validate_static_selected_snapshot')
            routes=mock(hosting,'verify_static_routes',return_value=True)
            def switch(c,m,plan,digest,d,fence,rec,verify):
                self.assertEqual(events,['hosted-runtime-switch-intent']);fence()
                self.assertTrue(verify(plan,False))
            mock(hosting,'static_rollout_switch',side_effect=switch)
            proof=mock(hosting,'prove_static_selected',return_value={'selected':True})
            mock(act,'routine_save',side_effect=lambda d,v,**kw:v.update(kw))
            act.routine_static_switch(d,f.M,f.CFG,f.PINS,doc,v,binding,c,co,admission,a,new,{},record)
            self.assertEqual(events,['hosted-runtime-switch-intent','hosted-runtime-selected'])
            self.assertEqual(v['static_runtime_selected']['snapshot'],{'selected':True});routes.assert_called_once()
            v.pop('static_runtime_selected');events.clear();proof.side_effect=RuntimeError('unconfirmed')
            with self.assertRaisesRegex(RuntimeError,'unconfirmed'):act.routine_static_switch(d,f.M,f.CFG,f.PINS,doc,v,binding,c,co,admission,a,new,{},record)
            self.assertNotIn('static_runtime_selected',v)
            self.assertEqual(events,['hosted-runtime-switch-intent'])

    def test_combined_infra_phase_open_requires_route_proof(self):
        from types import SimpleNamespace
        import runner_admission as admission
        import cutover_coordinator as co
        import checks as c
        cfg=f.CFG;doc={'component_selected':False,'services':[{'name':co.RUNNER}], 'evidence':{'rootless_uid':123,'retained_hosting':f.SNAPSHOT}}
        binding={'result':f.RESULT};scope={'run_id':'a'*64}
        v={'prior':'fenced','renewal_handoff':{'phase':'independent-proved'},'events':[]}
        gate={'open':False};events=[]
        def switch(d,m,cfg,pins,doc,v,binding,*args):
            events.append('switch');v['static_runtime_selected']={'snapshot':f.SNAPSHOT}
        def change(c,svc,cid,opened,guard,rec):
            guard();gate['open']=opened;events.append('open')
        with contextlib.ExitStack() as stack:
            def mock(obj,name,**kw):return stack.enter_context(patch.object(obj,name,**kw))
            for name in ('routine_plan_files','routine_retained','routine_executor','routine_infra_proof','routine_live_config'):
                mock(act,name)
            mock(act,'routine_current',return_value=f.M)
            mock(act,'routine_hosted_binding',return_value=binding)
            mock(act,'routine_hosted_plan',return_value=f.PLAN)
            mock(act,'routine_row',return_value={'Id':'runner','Image':'old'})
            mock(act,'routine_healthy',return_value=True)
            mock(act,'routine_static_switch',side_effect=switch)
            mock(act,'routine_static_selected',return_value={'snapshot':f.SNAPSHOT})
            mock(act,'routine_save',side_effect=lambda d,v,**kw:v.update(kw))
            mock(a,'rootless',return_value=(SimpleNamespace(pw_uid=123),[]))
            mock(c,'snapshot',return_value={})
            mock(admission,'check_dir',side_effect=lambda path:gate['open'])
            mock(admission,'change_gate',side_effect=change)
            routes=mock(hosting,'verify_static_routes',return_value=False)
            record=lambda *args:None
            act.routine_infra_run(Mock(),f.M,cfg,f.PINS,'infra',scope,doc,v,'replace',record)
            self.assertEqual(v['status'],'ready');self.assertEqual(events,['switch'])
            v['prior']='ready'
            with self.assertRaisesRegex(RuntimeError,'PREOPEN_ROUTES'):act.routine_infra_run(Mock(),f.M,cfg,f.PINS,'infra',scope,doc,v,'open',record)
            self.assertFalse(gate['open'])
            routes.return_value=True
            act.routine_infra_run(Mock(),f.M,cfg,f.PINS,'infra',scope,doc,v,'open',record)
            self.assertTrue(gate['open']);self.assertEqual(events,['switch','open'])

    def test_future_build_activation_flags(self):
        import sys
        root=Path(build.__file__).resolve().parents[5]
        argv=['release_build.py','--auto','--stage-hosted','--bind-hosted','--activate','--accept-no-auto-rollback']
        with patch.object(sys,'argv',argv),patch.object(build.subprocess,'check_output',return_value=str(root)),patch.object(build.Commands,'git',return_value='.git'),patch.object(build,'build'),patch.object(build.subprocess,'run') as follow:
            build.main()
            self.assertEqual(follow.call_count,2)
            self.assertTrue(follow.call_args_list[0].args[0][-1].endswith('release_stage_hosted.py'))
            self.assertEqual(follow.call_args.args[0][-2:],['--activate','--accept-no-auto-rollback'])
        with patch.object(sys,'argv',argv[:-1]),self.assertRaisesRegex(RuntimeError,'ACTIVATION_EXPLICIT_SCOPE'):build.main()

    def test_bootstrap_transport_marker(self):
        compile(app.STAGE_BOOTSTRAP,'stage','exec')
        parser=deploy.TransportOutput();parser.feed(b'ROUTINE_BIND_ROLE=PASS infra\n')
        self.assertEqual(parser.pins(),{'ROUTINE_BIND_ROLE':'infra'})

if __name__=='__main__':unittest.main()
