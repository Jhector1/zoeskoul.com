"""DB-bearing preparation and binding are independent of maintenance authority."""
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import activation as a
import application_update as app
import application_update_activation as act
import hosting_upgrade as h
import release_automation as auto
import release_automation_test as fixtures
import release_stage_hosted_test as f
import release_prepare_test as prep
import release_build as build
import renewal_coordinator as renewal
import hosting_database_stage_review_test as dbfixture


class DatabaseCoordinated(unittest.TestCase):
    def setUp(self):
        test=dbfixture.DatabaseStageReview()
        test.setUp()
        self.plan=test.plan
        self.observed=fixtures.fixture()
        self.observed['hosting_rollout']=h.static_stage_plan_summary(self.plan)
        self.observed['activation_blockers']=sorted(auto.ROUTINE_BLOCKERS|{'DATABASE_LEASE_MAINTENANCE_REQUIRED'})
        self.proof={'schema':1,'routes':1,'databaseCoverage':self.plan['databaseCoverage'],
                    'routeCoverage':'c'*64,'renewalImage':build.IMAGE+'@sha256:'+'f'*64,
                    'renewalRevision':'a'*40,'serviceIdentity':{'id':'d'*64,'image_id':'sha256:'+'e'*64,
                    'started_at':'2026-12-21T01:00:00Z','restart_count':0},
                    'activationAuthorized':False,'productionMutated':False}
        self.observed['hosting_resources']={'databaseRenewalCompatibility':self.proof}

    def policy(self):
        return auto.coordinated_policy(fixtures.prior_policy(),self.observed['images'],
                                       fixtures.shared(self.observed['images']),database_rollout=self.proof)

    def test_pinned_review_and_maintenance_authority(self):
        self.assertEqual(auto.route(self.observed),'coordinated')
        plan=auto.manifest_plan(self.observed)
        self.assertEqual(plan['database_rollout'],self.proof)
        self.assertNotIn('authorize-activation',plan['steps'])
        policy=self.policy()
        self.assertEqual(policy['database_rollout'],self.proof)
        plain={k:v for k,v in policy.items() if k!='database_rollout'}
        for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
            self.assertEqual(a.runtime_environment(policy,service),a.runtime_environment(plain,service))
        cfg=app.stage_arguments(f.REV,self.observed['images']['app_image'],self.observed['images']['runner_image'],policy=policy)
        with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
            act.routine_approval({},cfg)

    def test_scope_changes_fail_closed(self):
        for mutation in ('missing','project','routes','mutated','migration','extra-blocker','image'):
            o=copy.deepcopy(self.observed)
            p=o['hosting_resources']['databaseRenewalCompatibility']
            if mutation=='missing':o['hosting_resources']={}
            if mutation=='project':p['databaseCoverage']['projects']=['other-project']
            if mutation=='routes':p['routes']=2
            if mutation=='mutated':p['productionMutated']=True
            if mutation=='migration':o['source_migration_delta']['added']=['migration']
            if mutation=='extra-blocker':o['activation_blockers'].append('OTHER_BLOCKER')
            if mutation=='image':o['images'].pop('runner_image')
            with self.subTest(mutation=mutation),self.assertRaises(RuntimeError):
                auto.route(o)

    def test_stage_and_binding_receipt(self):
        cfg=app.stage_arguments(f.REV,self.observed['images']['app_image'],self.observed['images']['runner_image'],policy=self.policy())
        request={'image':f.HOST,'review':self.observed['hosting_rollout'],'prepared':f.PINS,
                 'preparation_sha256':'a'*64,'build_receipt_sha256':'b'*64}
        expected={'active':{f.PROJECT:{'customHostnames':self.plan['projects'][0]['customHostnames']}},
                  'projectsSha256':h.static_stage_projects_sha256(self.plan)}
        proof={'schema':1,'kind':'occupied-static-runtime-stage','release':cfg,'request':request,
               'tool_sha256':'1'*64,'retained_snapshot_sha256':h.sha(a.canonical(expected)),
               'plan_sha256':h.sha(a.canonical(self.plan)),'plan':self.plan,'activation_authorized':False}
        result={'receipt_sha256':h.sha(a.canonical(proof)),'plan_sha256':proof['plan_sha256'],'tool_sha256':proof['tool_sha256']}
        self.assertEqual(h.validate_static_stage_receipt(proof,cfg,request,result,expected),self.plan)
        act.routine_hosted_binding_value(cfg,f.PINS,{'schema':1,'request':request,'result':result})
        bad=copy.deepcopy(proof);bad['release']=cfg
        bad['plan']['databaseCoverage']['sha256']='0'*64
        bad['plan_sha256']=h.sha(a.canonical(bad['plan']))
        with self.assertRaisesRegex(RuntimeError,'DATABASE_PLAN_PIN'):
            h.validate_static_stage_receipt(bad,cfg,request,{**result,'receipt_sha256':h.sha(a.canonical(bad)),'plan_sha256':bad['plan_sha256']},expected)

    def test_retained_web_uses_exact_database_probe(self):
        from contextlib import ExitStack
        from renewal_coordinator_test import PUBLIC
        cfg={'runtime_policy':self.policy()}
        expected={f.PROJECT:{}}
        ident=self.proof['serviceIdentity'];ref=self.proof['renewalImage'];rev=self.proof['renewalRevision']
        coverage=self.proof['routeCoverage'];db_digest=self.proof['databaseCoverage']['sha256']
        worker={'Config':{'Env':['ZOEBUILD_HOSTED_RENEWAL_COORDINATED=1']}}
        row={'Config':{'Image':ref}}
        image={'Config':{'Labels':{'org.opencontainers.image.revision':rev}}}
        env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        reply={'schema':1,'container':ident,'mode':'active','routes':1,'coverage_sha256':coverage,
               'database_count':1,'database_coverage_sha256':db_digest}
        with ExitStack() as stack:
            def mock(target,name,**kw):return stack.enter_context(patch.object(target,name,**kw))
            mock(renewal.enrollment,'out',return_value=b'fixture\n')
            mock(renewal,'worker_identity',return_value={})
            mock(renewal.web,'original_worker',return_value=worker)
            mock(renewal.enrollment,'inspect',side_effect=[row,image])
            identity=mock(renewal.web,'identity',return_value=ident)
            mock(renewal.enrollment,'env_from_worker',return_value=env)
            route=mock(renewal.owner,'route_coverage',return_value=coverage)
            probe=mock(renewal,'retained_probe_retry',return_value=reply)
            mock(renewal,'public_key',return_value=PUBLIC)
            receipt=renewal.existing_web({'PLATFORM_SYSTEM_ID':'123'},cfg,{},expected)
            self.assertEqual(receipt['container'],ident)
            self.assertEqual(receipt['domain_mode'],'paired')
            probe.assert_called_once_with(ref,rev,env,ident,1,coverage,database_count=1,database_coverage=db_digest)
            self.assertEqual(route.call_args.kwargs,{'database_projects':[f.PROJECT]})
            probe.reset_mock()
            renewal.enrollment.inspect.side_effect=[row,image]
            identity.return_value={**ident,'restart_count':1}
            with self.assertRaisesRegex(RuntimeError,'DATABASE_WEB_BASELINE_DRIFT'):
                renewal.existing_web({'PLATFORM_SYSTEM_ID':'123'},cfg,{},expected)
            probe.assert_not_called()

    def test_pending_rpc_and_existing_live_funding_are_preparable_not_activatable(self):
        from contextlib import ExitStack
        from types import SimpleNamespace as NS
        from renewal_control_transition_test import ORIGINAL,OLD,PUBLIC
        prior=fixtures.prior_policy()
        del prior['redirect_transition']
        old=a.RPC_TRANSPORT_PRIOR_PINS.copy()
        candidate={**old,**{k:'a'*64 for k in renewal.gateway.REDIRECT_CLOSURE_DELTA}}
        predecessor={**candidate,**{k:'b'*64 for k in (*renewal.gateway.REDIRECT_CLOSURE_DELTA,'controller/production_hosted_control.py')}}
        prior['hosted_renewal']['compatibility'].update(candidate=candidate,predecessor=predecessor)
        prior['hosted_renewal']['retained_redirect_controller_pins']=old
        shared={**fixtures.shared(self.observed['images']),
                'credit_funding':{'mode':'live','topup_revision_id':'598e1ccc-aec0-4a10-a26a-2c783e0388b7'}}
        policy=auto.coordinated_policy(prior,self.observed['images'],shared,database_rollout=self.proof)
        self.assertTrue(policy['rpc_transport_transition'])
        self.assertEqual(policy['shared_web']['credit_funding'],shared['credit_funding'])
        self.assertEqual(policy['hosted_renewal']['retained_redirect_controller_pins'],old)
        cfg=app.stage_arguments(f.REV,self.observed['images']['app_image'],self.observed['images']['runner_image'],policy=policy)
        with tempfile.TemporaryDirectory() as tmp, ExitStack() as stack:
            home=Path(tmp).resolve();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys'
            previous=renewal.candidate_control(policy['hosted_renewal'])
            current=renewal.controller_path(old)
            raw=renewal.control.candidate_keys(ORIGINAL,OLD,str(current),PUBLIC);auth.write_bytes(raw)
            snapshot={'active':{f.PROJECT:{}},'controller':str(current),'controllerPins':old,
                      'configSha256':{str(auth):renewal.sha(raw)}}
            c=Mock();c.out.return_value=str(current)
            pins={renewal.predecessor_control(policy['hosted_renewal']):predecessor,previous:candidate,current:old}
            def mock(target,name,**kw):return stack.enter_context(patch.object(target,name,**kw))
            mock(renewal.owner,'marker',return_value=b'independent\n')
            mock(h,'old_controller_pins',side_effect=lambda path:pins[path])
            mock(h,'safe_file',side_effect=lambda path,*args:NS(st_mode=0o644 if path==current/renewal.control.CONTROL else 0o600))
            mock(a,'rootless',return_value=(NS(pw_dir=str(home),pw_uid=123),[]))
            snap=mock(h,'retained_platform_snapshot',return_value=snapshot)
            mock(renewal.owner,'route_coverage',return_value=self.proof['routeCoverage'])
            grant=mock(renewal.control,'database_rollout_grant_window')
            legacy=mock(renewal.control,'fresh_grants')
            successor=mock(renewal.gateway,'rpc_successor_files')
            preflight=mock(renewal.gateway,'preflight',return_value={'production_listener_mutated':False})
            write=mock(renewal.gateway,'switch_redirect_protocol')
            result=renewal.infra_preparation(c,{'HOSTING_UID':123},cfg)
            self.assertEqual(result['retained_hosting'],snapshot)
            self.assertIs(result['renewal_retained_infra'],True)
            self.assertEqual(result['rpc_gateway_preflight'],{'production_listener_mutated':False})
            self.assertEqual(snap.call_args.kwargs['database_coverage'],self.proof['databaseCoverage'])
            self.assertEqual(grant.call_args.args[1:],(current,snapshot['active'],self.proof['databaseCoverage']))
            legacy.assert_not_called();successor.assert_called_once_with(snapshot)
            preflight.assert_called_once();write.assert_not_called()
            self.assertEqual(auth.read_bytes(),raw)
            with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
                act.routine_approval({},cfg)
            with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
                renewal.web_handoff(None,{},cfg,{}, {}, {},Mock(),Mock())
            with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
                renewal.infra_handoff(None,{},cfg,{}, {},Mock(),Mock(),Mock(),Mock())
            write.assert_not_called()

    def test_automatic_preparation_staging_binding_and_resume(self):
        o=self.observed
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json')
            build.atomic_receipt(receipt,{'fixture':True});o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock()
            def dispatch(*args,**kw):
                self.assertEqual(kw['policy']['database_rollout'],self.proof)
                if 'static_runtime' in kw:
                    self.assertEqual(kw['static_runtime']['review'],o['hosting_rollout'])
                    return f.RESULT
                return {'pins':f.PINS,'tool_sha256':'e'*64}
            call=Mock(side_effect=dispatch)
            kwargs={'discover':lambda *x:({'policy':fixtures.prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:fixtures.shared(o['images']),'dispatch':call}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(act,'routine_peer_local') as peer:
                v=auto.bind_coordinated(Mock(),state,engine,f.M,o,**kwargs)
                self.assertEqual(v['phase'],'bound')
                self.assertFalse(v['activation_authorized'])
                self.assertEqual(call.call_count,4);peer.assert_not_called()
                self.assertEqual(auto.bind_coordinated(Mock(),state,engine,f.M,o,**kwargs),v)
                self.assertEqual(call.call_count,4);peer.assert_called_once()
                peer.reset_mock()
                with self.assertRaisesRegex(RuntimeError,'DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
                    auto.binding.activate(Mock(),state,engine,f.M,v)
                peer.assert_not_called()
                self.assertEqual(auto.read(state/(prep.REV+'.hosted-bind.json')),v)


if __name__=='__main__':unittest.main()
