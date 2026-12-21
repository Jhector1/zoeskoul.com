import copy
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch

import activation as a
import application_update as app
import application_update_activation as act
import release_automation as auto
import release_build as build
import release_prepare_test as prep
import release_stage_hosted_test as stage
import renewal_coordinator as renewal
import renewal_gateway_transition as gateway


def fixture():
    images={**stage.OBS['images'],'signer_image':build.SIGNER_IMAGE+'@sha256:'+'6'*64,'web_image':build.WEB_IMAGE+'@sha256:'+'7'*64,'runner_image':build.RUNNER_IMAGE+'@sha256:'+'8'*64}
    return {**copy.deepcopy(stage.OBS),'images':images}


def prior_policy():
    p=copy.deepcopy(prep.POLICY)
    p['hosted_renewal'].pop('refresh_service')
    p['hosted_renewal'].pop('billing_acl_upgrade')
    pins=renewal.retained_gateway_pins(p['hosted_renewal'])
    p['redirect_transition']={'controller_pins':{k:'d'*64 if k in gateway.REDIRECT_CLOSURE_DELTA else v for k,v in pins.items()},'bundle_sha256':'1'*64,'before_sha256':'2'*64,'after_sha256':'3'*64}
    return p


def shared(images):
    return {'image':images['web_image'],'catalog_revision':'e'*64,'credit_product_id':'prod_fixture123'}


class BuildAuthTests(unittest.TestCase):
    def test_refresh_uses_only_noninteractive_timestamp_validation(self):
        engine=Mock();m={};stop=Mock()
        stop.wait.side_effect=[False,True];stop.is_set.return_value=False
        engine.operator_auth_command.side_effect=lambda m,r,op:(r,op)
        auto.refresh_build_auth(engine,m,stop,7200,clock=lambda:0)
        self.assertEqual([c.args for c in engine.ssh.call_args_list],[(m,'web',('web','-n -v')),(m,'infra',('infra','-n -v'))])
        self.assertTrue(all(c.kwargs=={'tty':False} for c in engine.ssh.call_args_list))
        engine.operator_auth.assert_not_called()

    def test_expiration_and_failed_refresh_do_not_reauthenticate(self):
        engine=Mock();stop=Mock();stop.wait.return_value=False;stop.is_set.return_value=False
        auto.refresh_build_auth(engine,{},stop,0,clock=lambda:0)
        engine.ssh.assert_not_called()
        engine.ssh.side_effect=RuntimeError('expired')
        auto.refresh_build_auth(engine,{},stop,1,clock=lambda:0)
        self.assertEqual(engine.ssh.call_count,1)
        engine.operator_auth.assert_not_called()

    def test_opt_in_and_build_failure_stop_worker(self):
        engine=Mock();engine.operator_sudo_mode.return_value='auto'
        with auto.keep_build_auth(engine,{},False):pass
        engine.operator_auth.assert_not_called()
        with patch.object(auto.threading,'Thread') as thread,patch.object(auto.threading,'Event') as event:
            with self.assertRaisesRegex(ValueError,'build failed'):
                with auto.keep_build_auth(engine,{},True):raise ValueError('build failed')
            engine.operator_auth.assert_called_once_with({},'begin')
            thread.return_value.start.assert_called_once()
            event.return_value.set.assert_called_once()
            thread.return_value.join.assert_called_once()

class Tests(unittest.TestCase):
    def test_five_image_no_migration_manifest(self):
        o=fixture();m=auto.manifest_plan(o)
        self.assertEqual(m['route'],'coordinated')
        self.assertEqual({r['image_key']:r['image'] for r in m['services']},o['images'])
        self.assertFalse(m['activation_authorized'])
        self.assertNotIn('apply-schema',m['steps'])
        self.assertEqual(auto.route(stage.OBS),'app-hosted')

    def test_credit_funding_selection_is_explicit_and_pinned(self):
        import deploy as engine
        rev="598e1ccc-aec0-4a10-a26a-2c783e0388b7"
        o=fixture();images=o["images"];old=prior_policy()
        self.assertNotIn("credit_funding_revision",auto.manifest_plan(o))
        self.assertEqual(auto.manifest_plan(o,rev)["credit_funding_revision"],rev)
        policy=auto.coordinated_policy(old,images,shared(images),rev)
        self.assertEqual(policy["shared_web"]["credit_funding"],{"mode":"live","topup_revision_id":rev})
        self.assertEqual(a.shared_web_environment(policy["shared_web"])["ZOEBUILD_AI_CREDIT_FUNDING_MODE"],"live")
        self.assertNotIn("credit_funding",auto.coordinated_policy(old,images,shared(images))["shared_web"])
        for bad in ("bad",""):
            with self.assertRaises(RuntimeError):auto.manifest_plan(o,bad)
            with self.assertRaises(RuntimeError):auto.coordinated_policy(old,images,shared(images),bad)
        with self.assertRaises(RuntimeError):auto.manifest_plan(stage.OBS,rev)
        with self.assertRaisesRegex(RuntimeError,"AUTO_CREDIT_FUNDING_HEAD_DRIFT"):
            auto.coordinated_policy(old,images,policy["shared_web"],"12345678-1234-4123-8123-123456789abc")
        with self.assertRaisesRegex(RuntimeError,"EXPLICIT_LIVE_CREDIT_FUNDING"):
            engine.require_live_credit_confirmation("update-activate",policy,False)
        engine.require_live_credit_confirmation("update-activate",policy,True)
        with self.assertRaises(RuntimeError):engine.require_live_credit_confirmation("update-stage",policy,True)

    def test_credit_funding_selection_flows_to_coordinated_preparation(self):
        rev="598e1ccc-aec0-4a10-a26a-2c783e0388b7"
        with patch.object(auto,"bind_coordinated",return_value={"phase":"bound"}) as bind:
            auto.prepare_release(None,None,None,None,fixture(),credit_funding_revision=rev)
            self.assertEqual(bind.call_args.kwargs["credit_funding_revision"],rev)

    def test_unknown_or_unsafe_scope_fails_closed(self):
        o=fixture()
        for bad in ({**o,'images':{k:v for k,v in o['images'].items() if k!='runner_image'}},
                    {**o,'source_migration_delta':{'added':['unknown'],'removed':[],'modified':[]}},
                    {**o,'activation_blockers':o['activation_blockers']+['SOME_UNREVIEWED_PROBLEM']},
                    {**o,'hosting_rollout':{**o['hosting_rollout'],'emptyExecutorScope':True}}):
            with self.assertRaises(RuntimeError):auto.route(bad)

    def test_retains_applied_redirect_without_replay(self):
        old=prior_policy();images=fixture()['images']
        p=auto.coordinated_policy(old,images,shared(images))
        self.assertIs(p['shared_web']['capability_availability'],True)
        self.assertEqual(a.shared_web_environment(p['shared_web'])['ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED'],'1')
        self.assertNotIn('redirect_transition',p)
        self.assertNotIn('refresh_service',p['hosted_renewal'])
        self.assertEqual(renewal.retained_gateway_pins(p['hosted_renewal']),old['redirect_transition']['controller_pins'])
        self.assertEqual(a.runtime_environment(p,'zoebuild-generation-worker')['ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED'],'1')
        self.assertEqual(a.runtime_environment(p,'runner'),a.runtime_environment(old,'runner'))
        self.assertEqual(a.runtime_environment(p,'zoebuild'),a.runtime_environment(old,'zoebuild'))
        cfg=app.stage_arguments(prep.REV,images['app_image'],images['runner_image'],policy=p)
        self.assertNotIn('migration_plan',cfg)
        self.assertNotIn('post_schema_plan',cfg)
        with self.assertRaises(RuntimeError):app.stage_arguments(prep.REV,images['app_image'],None,policy=p)
        with self.assertRaises(RuntimeError):a.runtime_policy({**p,'redirect_transition':old['redirect_transition']})
        with self.assertRaises(RuntimeError):a.runtime_policy({**p,'hosted_renewal':{**p['hosted_renewal'],'retained_redirect_controller_pins':prep.PRE}})
        normalized=auto.preparation.application_policy(p)
        self.assertNotIn('coordinated_release',normalized)
        self.assertEqual(normalized['hosted_renewal']['retained_redirect_controller_pins'],old['redirect_transition']['controller_pins'])

    def test_coordinated_binds_all_images_and_reuses_receipts(self):
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock()
            def dispatch(*args,**kw):
                self.assertEqual(args[3:5],(images['app_image'],images['runner_image']))
                self.assertNotIn('migrations',kw);self.assertNotIn('post_schema',kw)
                self.assertEqual(kw['policy']['shared_web'],{**shared(images),'capability_availability':True})
                self.assertEqual(kw['policy']['ingress_signer_image'],images['signer_image'])
                self.assertTrue(kw['policy']['coordinated_release'])
                self.assertEqual(Path(os.environ[app.RETAINED_BUNDLE_ENV]).read_bytes(),prep.BUNDLE)
                if 'static_runtime' in kw:
                    self.assertEqual(kw['static_runtime']['image'],images['hosted_runtime_image'])
                    return stage.RESULT
                return {'pins':stage.PINS,'tool_sha256':'e'*64}
            call=Mock(side_effect=dispatch)
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':call}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(act,'routine_peer_local') as peer:
                v=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(v['phase'],'bound');self.assertFalse(v['activation_authorized'])
                self.assertEqual(call.call_count,4);peer.assert_not_called()
                self.assertEqual(engine.retention_local.call_count,2)
                self.assertEqual(auto.binding.binding_scope(stage.M,v)[0]['runner'],images['runner_image'])
                self.assertEqual(auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs),v)
                self.assertEqual(call.call_count,4);peer.assert_called_once()
                with self.assertRaisesRegex(RuntimeError,'RECEIPT_DRIFT'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**{**kwargs,'shared':lambda *x:{**shared(images),'credit_product_id':'prod_fixture456'}})
                self.assertEqual(call.call_count,4)

    def test_failed_hosted_stage_resumes_without_rebuilding_or_repreparing(self):
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock();stage_result={'pins':stage.PINS,'tool_sha256':'e'*64}
            dispatch=Mock(side_effect=[stage_result,stage_result,RuntimeError('HOSTED_STAGE_DISK_HEADROOM'),stage.RESULT,stage_result])
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':dispatch}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'):
                with self.assertRaisesRegex(RuntimeError,'HOSTED_STAGE_DISK_HEADROOM'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(dispatch.call_count,3)
                self.assertFalse((state/(prep.REV+'.hosted-bind.json')).exists())
                value=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(value['phase'],'bound')
                self.assertEqual(dispatch.call_count,5)
                self.assertIn('static_runtime',dispatch.call_args_list[3].kwargs)
                self.assertEqual(engine.retention_local.call_count,3)

    def test_publication_drift_reprepares_same_images_and_archives_old_intent(self):
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock();initial={'pins':stage.PINS,'tool_sha256':'e'*64}
            fresh={'pins':{'web':'c'*64,'infra':'d'*64},'tool_sha256':'e'*64}
            new_stage={**stage.RESULT,'receipt_sha256':'4'*64}
            dispatch=Mock(side_effect=[initial,initial,stage.RESULT,auto.recovery.PublicationDrift('f'*64),fresh,new_stage,fresh])
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':dispatch}
            def retire(*args):pass
            original=auto.recovery.finish
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(auto.recovery,'finish',side_effect=lambda *args:original(*args,retire=retire)) as finish:
                value=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(value['phase'],'bound');self.assertFalse(value['activation_authorized'])
                self.assertEqual(value['result']['pins'],fresh['pins'])
                self.assertEqual(dispatch.call_count,7);self.assertEqual(finish.call_count,2)
                self.assertEqual(dispatch.call_args_list[4].kwargs['stage_pins'],initial['pins'])
                self.assertEqual(dispatch.call_args_list[5].kwargs['static_runtime']['prepared'],fresh['pins'])
                self.assertEqual(dispatch.call_args_list[6].kwargs['prepare_pins'],fresh['pins'])
                self.assertEqual(len(list(state.glob('*.superseded-*-recovery.json'))),1)
                self.assertFalse(auto.recovery.pending_path(state,prep.REV).exists())
                self.assertEqual(build.sha(receipt.read_bytes()),o['build_receipt_sha256'])
                for call in dispatch.call_args_list:self.assertEqual(call.args[3:5],(images['app_image'],images['runner_image']))

    def test_recovery_resumes_durable_intent_before_repreparing(self):
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock();initial={'pins':stage.PINS,'tool_sha256':'e'*64}
            fresh={'pins':{'web':'c'*64,'infra':'d'*64},'tool_sha256':'e'*64}
            dispatch=Mock(side_effect=[initial,initial,stage.RESULT,auto.recovery.PublicationDrift('f'*64),fresh,stage.RESULT,fresh])
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':dispatch}
            retire=Mock(side_effect=[OSError('interrupted'),None]);original=auto.recovery.finish
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(auto.recovery,'finish',side_effect=lambda *args:original(*args,retire=retire)):
                with self.assertRaisesRegex(OSError,'interrupted'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertTrue(auto.recovery.pending_path(state,prep.REV).exists());self.assertEqual(dispatch.call_count,4)
                value=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(value['phase'],'bound');self.assertEqual(retire.call_count,2)
                self.assertFalse(auto.recovery.pending_path(state,prep.REV).exists())

    def test_unknown_bind_failure_is_never_automatically_retried(self):
        import subprocess
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            initial={'pins':stage.PINS,'tool_sha256':'e'*64}
            dispatch=Mock(side_effect=[initial,initial,stage.RESULT,subprocess.CalledProcessError(124,['ssh'])])
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':dispatch}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'):
                with self.assertRaises(subprocess.CalledProcessError):
                    auto.bind_coordinated(Mock(),state,Mock(),stage.M,o,**kwargs)
                self.assertEqual(dispatch.call_count,4)
                self.assertFalse(auto.recovery.pending_path(state,prep.REV).exists())

    def test_retained_redirect_gateway_uses_current_keys_and_grants(self):
        from types import SimpleNamespace as NS
        from renewal_control_transition_test import ORIGINAL,OLD
        from renewal_coordinator_test import PUBLIC
        r=renewal
        p=auto.coordinated_policy(prior_policy(),fixture()['images'],shared(fixture()['images']))
        cfg={'runtime_policy':p};policy=p['hosted_renewal']
        previous=r.candidate_control(policy);older=r.predecessor_control(policy);current=r.retained_gateway_control(policy)
        old_pins=policy['compatibility']['predecessor'];previous_pins=policy['compatibility']['candidate'];current_pins=r.retained_gateway_pins(policy)
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp);(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys'
            raw=r.control.candidate_keys(ORIGINAL,OLD,str(current),PUBLIC);auth.write_bytes(raw)
            expected={'active':{'fixture':{}},'configSha256':{str(auth):r.sha(raw)},'controller':str(current),'controllerPins':current_pins}
            pins={older:old_pins,previous:previous_pins,current:current_pins}
            def safe(path,*args):return NS(st_mode=0o644 if path==current/r.control.CONTROL else 0o600)
            c=Mock();c.out.return_value=str(current)
            with patch.object(r.owner,'marker',return_value=b'independent\n'),patch.object(r.hosting,'old_controller_pins',side_effect=lambda x:pins[x]),patch.object(r.hosting,'safe_file',side_effect=safe),patch.object(r.a,'rootless',return_value=(NS(pw_dir=str(home),pw_uid=123),[])),patch.object(r.hosting,'retained_platform_snapshot',return_value=expected) as snap,patch.object(r.control,'fresh_grants') as grants,patch.object(r.gateway,'preflight') as transition:
                self.assertEqual(r.infra_preparation(c,{'HOSTING_UID':123},cfg),{'retained_hosting':expected,'renewal_retained_infra':True})
                self.assertEqual(grants.call_args.args[1],current)
                self.assertIsNone(snap.call_args.kwargs['additional_control'])
                transition.assert_not_called()
                self.assertEqual(auth.read_bytes(),raw)
                c.out.return_value=str(previous)
                with self.assertRaisesRegex(RuntimeError,'RETAINED_REDIRECT_GATEWAY_PINS'):r.existing_infra(c,{'HOSTING_UID':123},cfg)

    def test_retention_only_after_confirmed_activation(self):
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);engine=Mock();cfg={'release':prep.REV};value={'phase':'deployed'}
            build.atomic_receipt(state/(prep.REV+'.hosted-bind.json'),value)
            with patch.object(auto.binding,'binding_scope',return_value=(cfg,None,None)),patch.object(auto,'retention_verified',return_value=True) as retain:
                with self.assertRaisesRegex(RuntimeError,'RETENTION_DEPLOYMENT_REQUIRED'):auto.retain_after_activation(state,engine,None,{'phase':'bound'})
                retain.assert_not_called()
                auto.retain_after_activation(state,engine,None,value)
                auto.retain_after_activation(state,engine,None,value)
                retain.assert_called_once_with(engine,None,cfg)

    def test_preparation_never_activates(self):
        with patch.object(auto,'bind_coordinated',return_value={'phase':'bound'}) as bind,patch.object(auto.binding,'activate') as activate:
            self.assertEqual(auto.prepare_release(None,None,None,None,fixture()),{'phase':'bound'})
            bind.assert_called_once();activate.assert_not_called()

if __name__=='__main__':unittest.main()
