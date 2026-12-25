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


class RetentionRecoveryTests(unittest.TestCase):
    def setUp(self):
        import deploy
        self.engine=deploy
        self.accepted=['a'*64]
        self.nonces=iter(['1'*32,'2'*32,'3'*32,'4'*32])
        self.manifest={'HOSTS':{'web':['127.0.0.1','web'],'infra':['127.0.0.2','infra']}}

    def receipt(self,nonce,role='web',mode='apply',status='PASS',accepted=None):
        value={'role':role,'mode':mode,'status':status,'accepted':self.accepted if accepted is None else accepted}
        return ('RETENTION_RECEIPT_'+nonce+'='+json.dumps(value)+'\n').encode()

    def respond(self,m,role,cmd,**kwargs):
        import shlex
        payload=json.loads(shlex.split(cmd)[-1])
        self.assertEqual(kwargs,{'capture':True,'sealed':True})
        self.assertEqual(payload['web_accepted'],self.accepted if role=='infra' else [])
        return self.receipt(payload['receipt_nonce'],role,shlex.split(cmd)[-2])

    def test_historical_recovery_pulls_exact_missing_digest_only_when_authorized(self):
        import cutover_operations as ops,subprocess
        ref='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'1'*64;image_id='sha256:'+'2'*64
        svc={'service':'runner','old_image_id':image_id,'rollback_image':ref,'overlays':{'rollback':a.overlay('runner',ref)}}
        plan={'services':[svc]};c=Mock();c.D=['docker'];missing=subprocess.CalledProcessError(1,'inspect')
        with patch.object(ops.subprocess,'run') as pull:
            c.inspect.side_effect=missing
            with self.assertRaises(subprocess.CalledProcessError):ops.exact_service(c,plan,svc,'rollback')
            pull.assert_not_called()
            c.inspect.side_effect=[missing,{'Id':image_id,'RepoDigests':[ref]}]
            self.assertEqual(ops.exact_service(c,plan,svc,'rollback',allow_pull=True),(image_id,ref))
            self.assertEqual(pull.call_args.args[0],['docker','pull','--platform','linux/amd64',ref])
            c.inspect.side_effect=[missing,{'Id':'sha256:'+'3'*64,'RepoDigests':[ref]}]
            with self.assertRaisesRegex(RuntimeError,'CUTOVER_IMAGE_IDENTITY'):ops.exact_service(c,plan,svc,'rollback',allow_pull=True)

    def test_retention_dispatch_binds_canonical_validator_without_cli(self):
        e=self.engine
        scope={'__name__':'retention_transport_fixture'}
        exec(compile(e.retention_command_source(),'<retention-test>','exec'),scope)
        validator=scope['_retained_policy']
        import release_retained_policy as canonical
        self.assertEqual(validator.SUPERSEDED_RUN,canonical.SUPERSEDED_RUN)
        self.assertEqual(validator.SUPERSEDED_PINS,canonical.SUPERSEDED_PINS)
        self.assertEqual(validator.reconciled.__code__.co_code,canonical.reconciled.__code__.co_code)
        with patch.object(validator,'reconciled',return_value=None) as check:
            self.assertFalse(scope['reconciled_routine'](Path('/fixture'),Path('/fixture/run'),{'status':'blocked'}))
            check.assert_called_once()

    def test_retention_full_source_shell_transport_and_digest(self):
        import base64,hashlib,shlex,socket,subprocess,sys,zlib
        e=self.engine
        m=e.manifest(e.HERE/'release-v1.json')
        # Full production-sized manifest and cross-host proof list, but a host
        # identity that can never match: no privileged or Docker operations.
        m['HOSTS']['web'][1]='invalid-selftest-'+socket.gethostname()
        payload={'release':{},'web_accepted':['%064x'%i for i in range(1,65)],'receipt_nonce':'1'*32}
        args=('web',json.dumps(m,separators=(',',':')),'plan',json.dumps(payload,separators=(',',':')))
        source=e.retention_command_source()
        cmd=e.retention_source_command(source,args)
        words=shlex.split(cmd)
        self.assertEqual(words[:5],['sudo','/usr/bin/python3','-I','-B','-c'])
        raw=zlib.decompress(base64.b64decode(words[6],validate=True))
        self.assertEqual(raw,source.encode('utf-8'))
        self.assertEqual(words[7],hashlib.sha256(raw).hexdigest())
        self.assertEqual(words[8:],list(args))
        self.assertLessEqual(len(cmd.encode()),96*1024)
        def run():
            local=' '.join(shlex.quote(v) for v in (sys.executable,*words[2:]))
            return subprocess.run(['/bin/bash','-c',local],capture_output=True,timeout=15)
        result=run()
        self.assertEqual(result.returncode,1)
        self.assertIn(b'RuntimeError: RETENTION_HOST_IDENTITY',result.stderr)
        words[7]='0'*64
        result=run()
        self.assertEqual(result.returncode,1)
        self.assertIn(b'RuntimeError: RETENTION_SOURCE_DIGEST',result.stderr)
        self.assertNotIn(b'RETENTION_HOST_IDENTITY',result.stderr)

    def test_retention_oversize_command_rejected_before_ssh(self):
        e=self.engine
        with patch.object(e,'ssh') as remote:
            with self.assertRaisesRegex(RuntimeError,'RETENTION_SOURCE_COMMAND_LIMIT'):
                e.retention_host(self.manifest,'web','plan',{'fixture':'x'*(96*1024)},[])
            remote.assert_not_called()
        with self.assertRaisesRegex(RuntimeError,'RETENTION_SOURCE_SIZE'):
            e.retention_source_command('x'*1048577,())

    def test_manual_cleanup_must_not_report_deferred_as_success(self):
        e=self.engine
        with patch.object(e,'manifest',return_value={'IMAGES':{}}),patch.object(e,'receipt_path'),patch.object(e,'verify_pages_cutover_local'),patch.object(e,'retention_local',return_value=False) as retention:
            for dry in (True,False):
                with self.assertRaisesRegex(RuntimeError,'IMAGE_RETENTION_RECONCILIATION_REQUIRED'):
                    e.local('cleanup',Path('/fixture'),dry_run=dry)
                self.assertEqual(retention.call_args.args[1],'plan' if dry else 'apply')

    def test_duplicate_and_stale_receipt_recovers_then_infra(self):
        from types import SimpleNamespace
        e=self.engine
        old=self.receipt('0'*32)
        first=self.receipt('1'*32)
        with patch.object(e.uuid,'uuid4',side_effect=lambda:SimpleNamespace(hex=next(self.nonces))),patch.object(e.time,'sleep') as sleep,patch.object(e,'ssh',side_effect=[old+first+first,self.receipt('2'*32),self.receipt('3'*32,'infra')]) as ssh:
            self.assertTrue(e.retention_local(self.manifest,'apply'))
            self.assertEqual([call.args[1] for call in ssh.call_args_list],['web','web','infra'])
            sleep.assert_called_once_with(2)

    def test_transient_failures_replan_with_new_nonce(self):
        import subprocess
        e=self.engine
        with patch.object(e.time,'sleep') as sleep,patch.object(e,'ssh',side_effect=[subprocess.CalledProcessError(75,'ssh'),subprocess.CalledProcessError(255,'ssh')]) as ssh:
            # Use a dynamic response for the final attempt.
            errors=iter([75,255])
            def reply(*args,**kwargs):
                code=next(errors,None)
                if code is not None:raise subprocess.CalledProcessError(code,'ssh')
                return self.respond(*args,**kwargs)
            ssh.side_effect=reply
            self.assertTrue(e.retention_local(self.manifest,'apply'))
            self.assertEqual([call.args[1] for call in ssh.call_args_list],['web','web','web','infra'])
            self.assertEqual([c.args[0] for c in sleep.call_args_list],[2,5])

    def test_exhausted_web_proof_never_dispatches_infra(self):
        e=self.engine
        with patch.object(e.time,'sleep'),patch.object(e,'ssh',return_value=b'RETENTION_WEB_ACCEPTED_RUNS=[]') as ssh:
            self.assertFalse(e.retention_local(self.manifest,'apply',strict=False))
            self.assertEqual([call.args[1] for call in ssh.call_args_list],['web']*3)

    def test_nontransient_failure_and_protected_overflow_not_retried(self):
        import subprocess
        e=self.engine
        with patch.object(e.time,'sleep') as sleep,patch.object(e,'ssh',side_effect=subprocess.CalledProcessError(1,'ssh')) as ssh:
            with self.assertRaises(subprocess.CalledProcessError):
                e.retention_local(self.manifest,'apply')
            ssh.assert_called_once();sleep.assert_not_called()
        from types import SimpleNamespace
        with patch.object(e.uuid,'uuid4',side_effect=lambda:SimpleNamespace(hex=next(self.nonces))),patch.object(e.time,'sleep') as sleep,patch.object(e,'ssh',side_effect=[self.receipt('1'*32,status='DEFERRED'),self.receipt('2'*32,'infra')]) as ssh:
            self.assertFalse(e.retention_local(self.manifest,'apply'))
            self.assertEqual(ssh.call_count,2);sleep.assert_not_called()

    def test_wrong_scope_or_conflicting_proof_is_rejected(self):
        e=self.engine;nonce='1'*32
        for raw in (self.receipt(nonce,'infra'),self.receipt(nonce,mode='plan'),self.receipt(nonce,accepted=['invalid']),self.receipt(nonce,accepted=self.accepted*2)):
            with self.assertRaises(e.RetentionReceiptError):
                e.retention_receipt(raw,nonce,'web','apply',[])
        with self.assertRaises(e.RetentionReceiptError):
            e.retention_receipt(self.receipt(nonce,'infra'),nonce,'infra','apply',[])

    def test_infra_only_uses_web_proof_and_automation_shares_path(self):
        e=self.engine
        with patch.object(e,'ssh',side_effect=self.respond) as ssh:
            self.assertTrue(e.retention_local(self.manifest,'apply',roles=('infra',)))
            self.assertIn(' proof ',ssh.call_args_list[0].args[2])
        engine=Mock();engine.retention_local.return_value=False
        self.assertFalse(auto.retention_verified(engine,self.manifest,{}))
        engine.retention_local.assert_called_once_with(self.manifest,'apply',{},strict=False)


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

    def test_publication_plan_refresh_preserves_old_plan_and_stage(self):
        old=auto.manifest_plan(fixture())
        new=copy.deepcopy(old)
        rows=new['hosting_rollout']['projects'][0]['retainedReleases']
        rows[0].update(active=False,containerPresent=False,lifecycle='reclaimed')
        rows.append({'objectSha256':'b'*64,'sourceVersion':2,'active':True,'database':False,'containerPresent':True,'lifecycle':'running'})
        images=old['images'];policy=auto.coordinated_policy(prior_policy(),images,shared(images))
        cfg=app.stage_arguments(prep.REV,images['app_image'],images['runner_image'],policy=policy)
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);path=state/(prep.REV+'.automation-plan.json')
            build.atomic_receipt(path,old)
            stagepath=state/(prep.REV+'.coordinated-preparation.json')
            v={'schema':1,'phase':'staged','activation_authorized':False,'identity':{'release':cfg,'source_sha256':'e'*64,'plan_sha256':act.sha(act.canonical(old))},'stage':{'pins':stage.PINS,'tool_sha256':'a'*64}}
            build.atomic_receipt(stagepath,v)
            auto.refresh_publication_plan(state,path,new,resume=True)
            self.assertEqual(auto.read(path),new)
            self.assertFalse(stagepath.exists())
            self.assertEqual(auto.read(next(state.glob('ingress-stage-history-*/*.json'))),v)
            self.assertEqual(auto.read(next(state.glob('*.superseded-plan-*.json'))),old)
            auto.refresh_publication_plan(state,path,new,resume=True)

    def test_publication_plan_never_refreshes_authority_or_bound_receipt(self):
        old=auto.manifest_plan(fixture());new=copy.deepcopy(old)
        rows=new['hosting_rollout']['projects'][0]['retainedReleases']
        rows[0].update(active=False,containerPresent=False,lifecycle='reclaimed')
        rows.append({'objectSha256':'b'*64,'sourceVersion':2,'active':True,'database':False,'containerPresent':True,'lifecycle':'running'})
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);path=state/(prep.REV+'.automation-plan.json')
            build.atomic_receipt(path,old)
            for bad in ({**new,'credit_funding_revision':'changed'},{**new,'hosting_rollout':{**new['hosting_rollout'],'currentRevision':'f'*40}}):
                with self.assertRaises(RuntimeError):auto.refresh_publication_plan(state,path,bad,resume=True)
            with self.assertRaises(RuntimeError):auto.refresh_publication_plan(state,path,new,resume=False)
            bound=state/(prep.REV+'.hosted-bind.json')
            build.atomic_receipt(bound,{'phase':'bound'})
            with self.assertRaisesRegex(RuntimeError,'ALREADY_PREPARED'):auto.refresh_publication_plan(state,path,new,resume=True)
            self.assertEqual(auto.read(path),old)

    def test_explicit_shared_web_retention_policy(self):
        from release_renderer_policy_test import REF,ID
        import release_candidate_review as review
        images=fixture()['images'];images.pop('web_image');images['renderer_image']=REF
        renderer={'image':REF,'image_id':ID}
        prior=prior_policy()
        policy=auto.coordinated_policy(prior,images,None,retain_shared_web=True,renderer=renderer)
        self.assertTrue(policy['retain_shared_web'])
        self.assertNotIn('shared_web',policy)
        self.assertIsNone(a.shared_web_settings(policy))
        self.assertEqual(policy['renderer_image'],renderer)
        self.assertEqual(set(images),set(review.COMPONENTS))
        cfg=app.stage_arguments(prep.REV,images['app_image'],images['runner_image'],policy=policy)
        self.assertNotIn(a.SHARED_WEB_NAME,app.planned_names(a,cfg,'web'))
        self.assertEqual(a.runtime_environment(policy,'runner')[a.RENDERER_ENV],ID)
        self.assertNotIn('retain_shared_web',auto.preparation.application_policy(policy))
        with self.assertRaisesRegex(RuntimeError,'MULTI_RUN_ACTIVATION_INTEGRATION_REQUIRED'):
            act.routine_approval({},cfg)
        with self.assertRaisesRegex(RuntimeError,'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
            act.routine_approval({},{**cfg,'runtime_policy':{**policy,'database_rollout':{'fixture':True}}})
        for bad in ({**policy,'retain_shared_web':False}, {**policy,'shared_web':shared(fixture()['images'])},
                    {k:v for k,v in policy.items() if k!='renderer_image'},
                    {k:v for k,v in policy.items() if k!='coordinated_release'}):
            with self.assertRaises(RuntimeError):a.runtime_policy(bad)
        for bad_images,bad_shared,bad_renderer,credit in (
            ({**images,'web_image':fixture()['images']['web_image']},None,renderer,None),
            (images,shared(fixture()['images']),renderer,None),
            (images,None,None,None),
            (images,None,{**renderer,'image':REF[:-1]+'b'},None),
            (images,None,renderer,'598e1ccc-aec0-4a10-a26a-2c783e0388b7')):
            with self.assertRaises(RuntimeError):auto.coordinated_policy(prior,bad_images,bad_shared,credit,retain_shared_web=True,renderer=bad_renderer)

    def test_retained_web_source_exception_reuses_review(self):
        import release_candidate_review as review
        root=Path('/fixture');changed=[review.CONTROLLER, 'zoe-infra/hosts/zoebuild/production/deployment/activation.py']
        with patch.object(build,'Commands') as commands,patch.object(review,'source_evidence',return_value={'changed_paths':sorted(changed)}) as source:
            self.assertEqual(app.reviewed_retained_web_source(root,prep.REV,changed),review.CONTROLLER)
            commands.assert_called_once_with(root)
            source.assert_called_once_with(commands.return_value,prep.REV)
            with self.assertRaisesRegex(RuntimeError,'UPDATE_REVIEWED_SOURCE_DRIFT'):
                app.reviewed_retained_web_source(root,prep.REV,changed+['apps/zoebuild/unreviewed.ts'])
            source.side_effect=RuntimeError('MULTI_RUN_CONTROLLER_NOT_REVIEWED')
            with self.assertRaisesRegex(RuntimeError,'MULTI_RUN_CONTROLLER_NOT_REVIEWED'):
                app.reviewed_retained_web_source(root,prep.REV,changed)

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
        self.assertTrue(p['private_authority_hosting'])
        self.assertEqual(a.runtime_environment(p,'zoebuild-private-authority'),{
            **a.runtime_environment(old,'zoebuild-private-authority'),**a.PRIVATE_AUTHORITY_HOSTING_ENV})
        self.assertEqual(a.runtime_environment(normalized,'zoebuild-private-authority'),a.runtime_environment(p,'zoebuild-private-authority'))
        self.assertNotIn('ZOEBUILD_HOSTED_FENCED_PRODUCTION',a.runtime_environment(old,'zoebuild-private-authority'))
        fixture_row={'Config':{'Env':[k+'='+v for k,v in a.PRIVATE_AUTHORITY_HOSTING_ENV.items()]}}
        a.verify_private_authority_hosting_peer(fixture_row)
        with self.assertRaises(RuntimeError):a.verify_private_authority_hosting_peer({'Config':{'Env':[]}})
        with self.assertRaises(RuntimeError):a.verify_private_authority_hosting_peer({'Config':{'Env':fixture_row['Config']['Env']+['ZOEBUILD_HOSTED_FENCED_PRODUCTION=0']}})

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

    def test_ingress_recovery_restages_full_policy_and_only_approves_transport(self):
        import deploy
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock()
            def raw(ready):
                data={'enrolled':True,'prepare_gate_ready':ready,'admission':{'status':'open','uncertain':not ready}}
                return ('INGRESS_ADMISSION_STATUS='+json.dumps(data)+'\nINGRESS_PREPARE_GATE_READY='+('YES' if ready else 'NO')+'\nINGRESS_STATUS_COLLECTED=PASS PRODUCTION_MUTATED=NO\n').encode()
            engine.ingress_status_local.side_effect=[raw(False),raw(True)]
            engine.ingress_review_marker.side_effect=deploy.ingress_review_marker
            request={'review':'fixture'}
            engine.ingress_review_request.return_value=request
            def dispatch(*args,**kw):
                self.assertTrue(kw['policy']['coordinated_release'])
                if 'retirement' in kw:
                    self.assertIs(kw['retirement'],request)
                    self.assertEqual(args[3:5],(images['app_image'],images['runner_image']))
                    return None
                if 'static_runtime' in kw:return stage.RESULT
                return {'pins':stage.PINS,'tool_sha256':'e'*64}
            call=Mock(side_effect=dispatch)
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':call,'recover_ingress':True}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(auto.Path,'home',return_value=state):
                result=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
            self.assertEqual(result['phase'],'bound')
            self.assertEqual(call.call_count,6)
            self.assertNotIn('retirement',call.call_args_list[0].kwargs)
            self.assertIn('retirement',call.call_args_list[1].kwargs)
            self.assertNotIn('retirement',call.call_args_list[2].kwargs)
            self.assertIn('stage_pins',call.call_args_list[3].kwargs)
            engine.ingress_review_confirm.assert_called_once()
            self.assertEqual(engine.ingress_status_local.call_count,2)

    def test_archive_only_stage_receipt_with_matching_scope(self):
        o=fixture();images=o['images'];cfg=app.stage_arguments(o['revision'],images['app_image'],images['runner_image'],policy=auto.coordinated_policy(prior_policy(),images,shared(images)))
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);path=root/'receipt.json';identity={'release':cfg,'source_sha256':'1'*64,'manifest_sha256':'2'*64}
            stage_receipt={'schema':1,'identity':identity,'phase':'staged','activation_authorized':False,'stage':{'pins':stage.PINS,'tool_sha256':'e'*64}}
            for bad in ({**stage_receipt,'phase':'prepared'},{**stage_receipt,'activation_authorized':True},{**stage_receipt,'identity':{**identity,'manifest_sha256':'3'*64}}):
                build.atomic_receipt(path,bad)
                with self.assertRaises(RuntimeError):auto.archive_ingress_stage(root,path,identity,cfg)
                self.assertTrue(path.exists())
            build.atomic_receipt(path,stage_receipt)
            auto.archive_ingress_stage(root,path,{**identity,'source_sha256':'4'*64},cfg)
            self.assertFalse(path.exists())
            stored=list(root.glob('ingress-stage-history-*/receipt.json'))
            self.assertEqual(len(stored),1)
            self.assertEqual(auto.read(stored[0]),stage_receipt)

    def test_coordinated_retirement_is_review_bound_and_web_only(self):
        o=fixture();images=o['images'];cfg=app.stage_arguments(o['revision'],images['app_image'],images['runner_image'],policy=auto.coordinated_policy(prior_policy(),images,shared(images)))
        review={'schema':1,'container_id':'a'*64,'image_id':'sha256:'+'b'*64,'restart_count':0,'incident_reference':'fixture-incident','reviewed_by':'fixture-admin','historical_outcome':'unknown','disposition':'retire-transport-only-preserve-unknown-no-replay','authority_evidence':{area:'fixture-evidence' for area in app.INGRESS_REVIEW_AREAS}}
        req={'review':review,'stage_sha256':'c'*64,'auto_evidence':{}}
        with patch.object(app,'validate_auto_ingress_evidence') as verify:
            self.assertEqual(app.validate_ingress_retirement(cfg,req),review)
            verify.assert_called_once_with(req)
            with self.assertRaisesRegex(RuntimeError,'INGRESS_RETIREMENT_COORDINATED_SCOPE'):
                app.validate_ingress_retirement(cfg,{k:v for k,v in req.items() if k!='auto_evidence'})
        transport=Mock()
        calls=[]
        def ssh(m,role,command,tty=True):
            calls.append((role,command,tty))
            if command.startswith('umask'):return '/tmp/zb-update.ABCDEFGH'
            if tty:return {'INGRESS_RETIREMENT':'PASS','INGRESS_RETIREMENT_SHA256':'d'*64}
        transport.ssh.side_effect=ssh
        def git(args,**kw):return cfg['release'] if args[1]=='rev-parse' else ''
        with patch.object(app,'validate_auto_ingress_evidence'),patch('subprocess.run'),patch('subprocess.check_output',side_effect=git):
            app.stage_local(transport,stage.M,cfg['release'],cfg['app'],cfg['runner'],policy=cfg['runtime_policy'],retirement=req)
        self.assertTrue(calls and all(role=='web' for role,_,_ in calls))
        transport.save_update_receipt.assert_called_once()
        transport.retention_local.assert_not_called()

    def test_ingress_recovery_fails_closed_on_closed_gate(self):
        import deploy
        e=Mock();e.ingress_review_marker.side_effect=deploy.ingress_review_marker
        raw={'enrolled':True,'prepare_gate_ready':False,'admission':{'status':'closed','uncertain':True}}
        e.ingress_status_local.return_value=('INGRESS_ADMISSION_STATUS='+json.dumps(raw)+'\nINGRESS_PREPARE_GATE_READY=NO\nINGRESS_STATUS_COLLECTED=PASS PRODUCTION_MUTATED=NO\n').encode()
        with self.assertRaisesRegex(RuntimeError,'AUTO_INGRESS_MANUAL_REVIEW_REQUIRED'):auto.inspect_ingress_for_recovery(e,{})
        e.ingress_review_request.assert_not_called()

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

    def test_tool_change_after_failed_hosted_stage_reprepares_without_rebuild(self):
        o=fixture();images=o['images']
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);receipt=state/(prep.REV+'.json');build.atomic_receipt(receipt,{'fixture':True})
            o['build_receipt_sha256']=build.sha(receipt.read_bytes())
            engine=Mock();old={'pins':stage.PINS,'tool_sha256':'e'*64}
            fresh={'pins':{'web':'c'*64,'infra':'d'*64},'tool_sha256':'f'*64}
            dispatch=Mock(side_effect=[old,old,RuntimeError('HOSTED_STAGE_DISK_HEADROOM'),fresh,fresh,stage.RESULT,fresh])
            kwargs={'discover':lambda *x:({'policy':prior_policy(),'scope':{'run_id':'1'*64}},prep.BUNDLE),
                    'shared':lambda *x:shared(images),'dispatch':dispatch}
            with patch.object(build,'remote_head',return_value=prep.REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(auto.binding,'source_pin',return_value='a'*64) as source:
                with self.assertRaisesRegex(RuntimeError,'HOSTED_STAGE_DISK_HEADROOM'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                path=state/(prep.REV+'.coordinated-preparation.json')
                original=path.read_bytes()
                source.return_value='b'*64
                with self.assertRaisesRegex(RuntimeError,'TOOL_REFRESH_REQUIRES_PREPARATION_ONLY'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs,allow_tool_refresh=False)
                self.assertEqual(path.read_bytes(),original)
                value=auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(value['phase'],'bound')
                self.assertFalse(value['activation_authorized'])
                self.assertEqual(value['result'],fresh)
                self.assertEqual(next(state.glob('tool-preparation-history-*/*.coordinated-preparation.json')).read_bytes(),original)
                self.assertEqual(dispatch.call_count,7)
                self.assertNotIn('stage_pins',dispatch.call_args_list[3].kwargs)
                self.assertEqual(dispatch.call_args_list[4].kwargs['stage_pins'],fresh['pins'])
                self.assertEqual(dispatch.call_args_list[5].kwargs['static_runtime']['prepared'],fresh['pins'])
                self.assertEqual(build.sha(receipt.read_bytes()),o['build_receipt_sha256'])
                for call in dispatch.call_args_list:self.assertEqual(call.args[3:5],(images['app_image'],images['runner_image']))
                source.return_value='c'*64
                with self.assertRaisesRegex(RuntimeError,'TOOL_REFRESH_ALREADY_BOUND'):
                    auto.bind_coordinated(Mock(),state,engine,stage.M,o,**kwargs)
                self.assertEqual(dispatch.call_count,7)

    def test_tool_refresh_archives_hosted_stage_before_preparation(self):
        o=fixture();images=o['images'];cfg=app.stage_arguments(o['revision'],images['app_image'],images['runner_image'],policy=auto.coordinated_policy(prior_policy(),images,shared(images)))
        with tempfile.TemporaryDirectory() as tmp:
            state=Path(tmp);path=state/(prep.REV+'.coordinated-preparation.json');staged=state/(prep.REV+'.coordinated-hosted-stage.json');target=state/(prep.REV+'.hosted-bind.json')
            identity={'release':cfg,'source_sha256':'a'*64,'manifest_sha256':'b'*64,'plan_sha256':'c'*64,'prior_scope':{}}
            result={'pins':stage.PINS,'tool_sha256':'e'*64}
            original={'schema':1,'phase':'prepared','identity':identity,'activation_authorized':False,'stage':result,'prepared':result}
            build.atomic_receipt(path,original)
            request={'image':images['hosted_runtime_image'],'review':o['hosting_rollout'],'prepared':stage.PINS,'preparation_sha256':build.sha(path.read_bytes()),'build_receipt_sha256':o['build_receipt_sha256']}
            hosted={'schema':1,'phase':'staged','identity':{'release':cfg,'request':request},'activation_authorized':False,'result':stage.RESULT}
            build.atomic_receipt(staged,hosted)
            newer={**identity,'source_sha256':'d'*64}
            # No refresh for policy or manifest drift, or uncertain hosted receipt.
            with self.assertRaisesRegex(RuntimeError,'RECEIPT_DRIFT'):
                auto.recover_coordinated_tool_drift(state,path,staged,target,{**newer,'manifest_sha256':'f'*64},o)
            build.atomic_receipt(staged,{**hosted,'activation_authorized':True})
            with self.assertRaisesRegex(RuntimeError,'HOSTED_STAGE'):
                auto.recover_coordinated_tool_drift(state,path,staged,target,newer,o)
            build.atomic_receipt(staged,hosted)
            rename=os.rename
            calls=[]
            def interrupted(src,dst):
                calls.append(src)
                if src==path:raise OSError('interrupted after hosted archive')
                rename(src,dst)
            with patch.object(auto.os,'rename',side_effect=interrupted):
                with self.assertRaises(OSError):
                    auto.recover_coordinated_tool_drift(state,path,staged,target,newer,o)
            self.assertEqual(calls,[staged,path]);self.assertTrue(path.exists());self.assertFalse(staged.exists())
            auto.recover_coordinated_tool_drift(state,path,staged,target,newer,o)
            self.assertFalse(path.exists())
            self.assertEqual(auto.read(next(state.glob('tool-preparation-history-*/*.coordinated-preparation.json'))),original)
            self.assertEqual(auto.read(next(state.glob('tool-preparation-history-*/*.coordinated-hosted-stage.json'))),hosted)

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


class MultiRunBindingTests(unittest.TestCase):
    def setUp(self):
        import release_preflight_test as pre
        import release_candidate_review as review
        import renewal_gateway_transition_test as gw
        self.f=pre.MultiRunPreflightTests();self.f.setUp();self.addCleanup(self.f.doCleanups)
        self.state=self.f.state;self.c=self.f.c
        controller={'pins':a.V154_CONTROLLER_PINS,'bundle_sha256':'a'*64,'manifest_sha256':'b'*64}
        self.f.value['controller']=controller;self.f.current['controller']=controller
        self.f.write()
        expected={};proof=gw.database_fixture(expected);project=proof['databaseCoverage']['projects'][0]
        old=copy.deepcopy(stage.OBS['hosting_rollout']);old['blockers']=['DATABASE_LEASE_MAINTENANCE_REQUIRED'];old['projects'][0]['projectId']=project
        old['projects'][0]['databaseRequired']=True
        for r in old['projects'][0]['retainedReleases']:r['database']=True
        self.f.probe.return_value=(pre.WEB,{'databaseRenewalCompatibility':proof},old)
        self.observed=self.f.observe();self.path=self.state/(pre.REV+'.'+self.f.head+'.multi-run-preflight.json')
        self.images=self.observed['images'];self.renderer={'image':self.images['renderer_image'],'image_id':'sha256:'+'f'*64}
        p=copy.deepcopy(prep.POLICY);r=p['hosted_renewal'];r.pop('refresh_service');r.pop('billing_acl_upgrade')
        candidate={**a.RPC_TRANSPORT_PRIOR_PINS,**{k:'a'*64 for k in gateway.REDIRECT_CLOSURE_DELTA}}
        predecessor={**candidate,**{k:'b'*64 for k in ('controller/production_gateway.py','controller/production_hosted_control.py','controller/production_route_grants.py','controller/publication_http.py')}}
        r['compatibility'].update(candidate=candidate,predecessor=predecessor)
        r['retained_redirect_controller_pins']=a.RPC_TRANSPORT_PRIOR_PINS.copy();self.prior=p
        self.engine=Mock()
        self.dispatch=Mock(side_effect=self.dispatched)
        self.kw={'source':self.f.source,'migrations':self.f.migrations,'renderer':Mock(return_value=self.renderer),
                 'discover':lambda *x:({'policy':self.prior,'scope':{'run_id':'1'*64}},prep.BUNDLE),
                 'shared':Mock(side_effect=AssertionError('shared Web discovery prohibited')),'dispatch':self.dispatch}
    def dispatched(self,*args,**kw):
        p=kw['policy'];self.assertTrue(p['retain_shared_web']);self.assertNotIn('shared_web',p);self.assertNotIn('rpc_transport_transition',p)
        self.assertEqual(p['renderer_image'],self.renderer);self.assertEqual(p['v154_controller_transition']['controller_pins'],a.V154_CONTROLLER_PINS)
        self.assertEqual(args[3:5],(self.images['app_image'],self.images['runner_image']))
        self.assertNotIn('retirement',kw)
        if 'static_runtime' in kw:
            self.assertEqual(kw['static_runtime']['build_receipt_sha256'],self.observed['candidate_receipt_sha256'])
            return stage.RESULT
        return {'pins':stage.PINS,'tool_sha256':'e'*64}
    def run_prepare(self):
        with patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(act,'routine_peer_local') as peer:
            result=auto.prepare_multi_run(self.c,self.state,self.engine,stage.M,self.path,**self.kw)
        return result,peer
    def test_actual_four_phase_coordinator_binding_and_replay(self):
        v,peer=self.run_prepare();self.assertEqual(v['phase'],'bound');self.assertFalse(v['activation_authorized']);self.assertEqual(self.dispatch.call_count,4)
        self.engine.retention_local.assert_not_called();self.kw['shared'].assert_not_called();peer.assert_not_called()
        self.assertFalse((self.state/(prep.REV+'.json')).exists())
        cfg,pins,tool=auto.binding.binding_scope(stage.M,v)
        self.assertTrue(a.v154_database_activation_scope(cfg))
        self.assertTrue(act.routine_approval({},cfg)['maintenance_authorized'])
        again,peer=self.run_prepare();self.assertEqual(again,v);self.assertEqual(self.dispatch.call_count,4);peer.assert_called_once()
    def action(self,action,**kwargs):
        kw={k:self.kw[k] for k in ('source','migrations','renderer')}
        return auto.run_multi_run_action(self.c,self.state,self.engine,stage.M,self.path,action,**kw,**kwargs)
    def target(self):return self.state/(prep.REV+'.hosted-bind.json')
    def test_activation_uses_exact_receipts_and_persists_intent(self):
        v,_=self.run_prepare();self.engine.routine_wait_local.return_value='deployed'
        def dispatch(*args):
            if args[-1]=='activate':self.assertEqual(auto.read(self.target())['phase'],'activation-intent')
        with patch.object(act,'routine_peer_local',side_effect=dispatch) as peer:
            self.action('activate')
            self.assertEqual([x.args[-1] for x in peer.call_args_list],['status','activate'])
            self.assertEqual(auto.read(self.target())['phase'],'deployed')
            with self.assertRaisesRegex(RuntimeError,'ALREADY_REQUESTED'):self.action('activate')
            self.assertEqual(peer.call_count,2)
        self.assertEqual(self.dispatch.call_count,4)
    def test_activation_refuses_drift_and_incomplete_scope(self):
        v,_=self.run_prepare();cfg,pins,tool=auto.binding.binding_scope(stage.M,v)
        for missing in ('renderer_image','v154_controller_transition','database_rollout','ingress_signer_image','retain_shared_web'):
            policy=copy.deepcopy(cfg['runtime_policy']);policy.pop(missing)
            self.assertFalse(a.v154_database_activation_scope({**cfg,'runtime_policy':policy}))
        with patch.object(act,'routine_peer_local') as peer:
            with self.assertRaisesRegex(RuntimeError,'SOURCE_GUARD_REQUIRED'):auto.binding.activate(self.c,self.state,self.engine,stage.M,v)
            self.kw['renderer'].return_value={**self.renderer,'image_id':'sha256:'+'e'*64}
            with self.assertRaisesRegex(RuntimeError,'BOUND_POLICY_DRIFT'):self.action('activate')
            peer.assert_not_called()
    def test_historical_preflight_and_successor_baseline(self):
        self.observed['activation_blockers']=sorted(set(self.observed['activation_blockers'])|auto.HISTORICAL_MULTI_RUN_BLOCKERS)
        build.atomic_receipt(self.path,self.observed)
        v,_=self.run_prepare();cfg,_,_=auto.binding.binding_scope(stage.M,v)
        policy=auto.preparation.application_policy(cfg['runtime_policy'])
        self.assertEqual(policy['hosted_renewal']['retained_redirect_controller_pins'],a.V154_CONTROLLER_PINS)
        self.assertNotIn('v154_controller_transition',policy)
    def test_resume_database_only_from_verified_boundary(self):
        v,_=self.run_prepare();build.atomic_receipt(self.target(),{**v,'phase':'activation-intent','activation_authorized':True})
        self.engine.routine_wait_local.return_value='deployed'
        checkpoint={'count':1,'fingerprint':'a'*32}
        web={'status':'blocked','phase':'deploy','prior':'new','checkpoint':checkpoint,'renewal_handoff':{'container':'fixture'},'systemd_active':False,
             'events':[{'event':n,'details':d} for n,d in [('checkpoint-before',checkpoint),('fresh-backup-intent',{}),('fresh-backup-verified',{'backup':'/fixture'}),('infra-phase-submit',{'phase':'replace'})]]}
        infra={'status':'ready','systemd_active':False}
        with patch.object(act,'routine_peer_local') as peer:
            for w,i in (({**web,'containers':{'web':'candidate'}},infra),(web,{**infra,'systemd_active':True})):
                with self.assertRaises(RuntimeError):self.action('resume',read_status=Mock(side_effect=[w,i]))
                peer.assert_not_called()
            self.action('resume',read_status=Mock(side_effect=[web,infra]))
            self.assertEqual(peer.call_args.args[-1],'resume-database')
            self.assertEqual(self.engine.routine_wait_local.call_args.kwargs['expected'],'database-resume')
            self.assertEqual(auto.read(self.target())['phase'],'deployed')
    def test_resume_active_job_reattaches_without_dispatch(self):
        v,_=self.run_prepare();build.atomic_receipt(self.target(),{**v,'phase':'activation-intent','activation_authorized':True})
        self.engine.routine_wait_local.return_value='deployed'
        with patch.object(act,'routine_peer_local') as peer:
            self.action('resume',read_status=Mock(return_value={'status':'running','phase':'database-resume','systemd_active':True}))
            peer.assert_not_called()
            self.assertEqual(self.engine.routine_wait_local.call_args.kwargs['expected'],'database-resume')
    def test_receipt_drift_is_rejected_before_dispatch(self):
        for field,val in (('candidate_receipt_sha256','0'*64),('activation_authorized',True),('images',{**self.images,'web_image':'wrong'}),('source_migration_delta',{'added':['bad'],'removed':[],'modified':[]})):
            build.atomic_receipt(self.path,{**self.observed,field:val})
            with self.subTest(field=field),self.assertRaises(RuntimeError):self.run_prepare()
            self.dispatch.assert_not_called()
        build.atomic_receipt(self.path,self.observed)
        self.f.current['controller']={**self.observed['controller'],'bundle_sha256':'0'*64}
        with self.assertRaises(RuntimeError):self.run_prepare()
        self.dispatch.assert_not_called()
    def test_renderer_manifest_is_content_addressed(self):
        manifest={'schemaVersion':2,'mediaType':'application/vnd.oci.image.manifest.v1+json','layers':[{'digest':'sha256:'+'c'*64}],
                  'config':{'mediaType':'application/vnd.oci.image.config.v1+json','digest':'sha256:'+'f'*64}}
        raw=json.dumps(manifest).encode();ref=self.images['renderer_image'].split('@')[0]+'@sha256:'+build.sha(raw)
        c=Mock();c.run.return_value=raw+b'\n'
        self.assertEqual(auto.renderer_manifest(c,ref),{'image':ref,'image_id':ref.split('@')[1],'config_id':'sha256:'+'f'*64})
        invalid=json.dumps({**manifest,'config':{**manifest['config'],'digest':'invalid'}}).encode()
        c.run.return_value=invalid
        with self.assertRaisesRegex(RuntimeError,'UPDATE_RENDERER_IMAGE_PIN'):auto.renderer_manifest(c,ref.split('@')[0]+'@sha256:'+build.sha(invalid))
        c.run.return_value=raw+b'X'
        with self.assertRaisesRegex(RuntimeError,'MANIFEST_DIGEST'):auto.renderer_manifest(c,ref)
        raw=json.dumps({**manifest,'mediaType':'application/vnd.oci.image.index.v1+json'}).encode();c.run.return_value=raw
        with self.assertRaisesRegex(RuntimeError,'SINGLE_IMAGE_MANIFEST'):auto.renderer_manifest(c,ref.split('@')[0]+'@sha256:'+build.sha(raw))
    def test_v154_preparation_exact_bundle_and_gateway(self):
        cfg={'runtime_policy':{'v154_controller_transition':{'controller_pins':a.V154_CONTROLLER_PINS,'bundle_sha256':'a'*64},'database_rollout':{'fixture':True}}}
        expected={'controller':'prior'};path=Path('/opt/zoebuild-hosting-'+'f'*16);proof={'schema':1,'production_listener_mutated':False}
        with patch.object(gateway,'static_reuse_successor',return_value=path) as selected,patch.object(renewal.hosting,'bundle_files') as bundle,patch.object(gateway,'preflight',return_value=proof) as verify:
            self.assertEqual(renewal.v154_preparation(self.c,stage.M,cfg,expected),{'controller':str(path),'bundle_sha256':'a'*64,'gateway':proof})
            selected.assert_called_once_with(expected,a.V154_CONTROLLER_PINS,{'fixture':True});verify.assert_called_once_with(self.c,stage.M,expected)
            self.assertEqual(bundle.call_args.args[0].name,'v154-hosting.tar.gz')
            cfg['runtime_policy']['v154_controller_transition']['controller_pins']=a.RPC_TRANSPORT_NEXT_PINS
            with self.assertRaisesRegex(RuntimeError,'V154_CONTROLLER_POLICY'):renewal.v154_preparation(self.c,stage.M,cfg,expected)
            self.assertEqual(bundle.call_count,1);self.assertEqual(verify.call_count,1)

class RetainedIngressRecoveryTests(unittest.TestCase):
    def test_only_proved_retained_counts_are_excluded(self):
        proof={'workloads':dict.fromkeys(app.INGRESS_REVIEW_WORKLOADS,0),**{k:dict.fromkeys(v,0) for k,v in app.INGRESS_REVIEW_COUNTS.items()}}
        proof['workloads'].update(pending_publications=2,active_hosted_selections=3)
        proof['uploads'].update(managed_uncommitted=54)
        self.assertEqual(app.ingress_review_blockers(proof),{'pending_publications':2,'managed_uncommitted':54})
        proof['uploads']['managed_retained']=54;proof['publication']['passive_pending']=2
        self.assertEqual(app.ingress_review_blockers(proof),{})
        proof['workloads']['running_runs']=1;proof['uploads']['multipart_active']=1
        self.assertEqual(app.ingress_review_blockers(proof),{'running_runs':1,'multipart_active':1})
        for area,key,bad in [('publication','passive_pending',3),('uploads','managed_retained',55),('uploads','managed_retained',-1),('publication','passive_pending',True)]:
            value=copy.deepcopy(proof);value[area][key]=bad
            with self.assertRaisesRegex(RuntimeError,'INGRESS_REVIEW_RETAINED_COUNT'):app.ingress_review_blockers(value)
        sql=app.ingress_review_sql();self.assertIn(act.passive_pending_sql(),sql)
        self.assertIn(act.passive_publication_ctes(),act.retained_workload_sql('SELECT 1'))
        self.assertIn('o."expectedGeneration"=0',act.pending_cte())
        self.assertNotIn('FROM retained s',act.pending_cte())
        self.assertIn('FROM retained s',act.pending_cte(retained_update=True))
        self.assertIn('hosted-runtime:',act.pending_cte(retained_update=True))
        self.assertIn('REPEATABLE READ READ ONLY',sql)

    def test_archive_requires_exact_historical_plan_and_tool_bytes(self):
        lo,mid,hi='1'*40,'2'*40,'3'*40
        plan={'tooling_revision':hi,'other':'retained'}
        current={'source_sha256':'a'*64,'plan_sha256':act.sha(act.canonical(plan)),'scope':'reviewed'}
        pins={name:build.sha(name.encode()) for name in app.PREPARE_MODULES}
        prior=dict(current,source_sha256=build.sha(json.dumps(pins,sort_keys=True).encode()),plan_sha256=act.sha(act.canonical(dict(plan,tooling_revision=mid))))
        c=Mock();c.root=auto.HERE.parents[4];c.git.return_value=hi+'\n'+mid
        c.run.side_effect=lambda args,**kw:args[-1].rsplit('/',1)[-1].encode()
        self.assertEqual(auto.multi_run_ingress_archive_identity(c,{'tooling_revision':lo},plan,prior,current),dict(current,plan_sha256=prior['plan_sha256']))
        for key,val,code in [('scope','different','SCOPE'),('plan_sha256','f'*64,'PLAN'),('source_sha256','f'*64,'SOURCE')]:
            with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'AUTO_MULTI_RUN_INGRESS_STAGE_'+code):auto.multi_run_ingress_archive_identity(c,{'tooling_revision':lo},plan,dict(prior,**{key:val}),current)


if __name__=='__main__':unittest.main()
