import contextlib
import copy
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock,patch
from types import SimpleNamespace

import activation as a
import application_update as app
import application_update_activation as act
import checks
import deploy
import hosting_upgrade as h
import release_build as b
import release_stage_hosted as stage
import release_prepare_test as fixtures
import renewal_coordinator as renewal

REV=fixtures.REV
OLD=fixtures.OLD
PROJECT='project-fixture'
RELEASE='a'*64
OLD_ID='sha256:'+'1'*64
NEW_ID='sha256:'+'2'*64
OLD_HOST=fixtures.OLD_HOST
HOST=fixtures.HOST
BUDGET={'reserveDiskMiB':10240,'reserveInodes':100000}
POLICY={'image':OLD_HOST,'revision':OLD,'resourceBudget':BUDGET}
OLD_CONFIG={**POLICY,'projects':{PROJECT:{'databaseRequired':False}}}
NEW_CONFIG={**OLD_CONFIG,'image':HOST,'revision':REV}
OLD_RECEIPT={'image':OLD_HOST,'revision':OLD,'imageId':OLD_ID,'sourceVersion':1}
NEW_RECEIPT={**OLD_RECEIPT,'image':HOST,'revision':REV,'imageId':NEW_ID}
LIFECYCLE={'state':'running'}
PLAN={'version':1,'oldConfig':OLD_CONFIG,'newConfig':NEW_CONFIG,'oldImageId':OLD_ID,'newImageId':NEW_ID,
      'projects':[{'project':PROJECT,'state':{'fence':'1'},'customHostnames':['fixture.example'],
                   'releases':[{'digest':RELEASE,'active':True,'oldReceipt':json.dumps(OLD_RECEIPT),'newReceipt':json.dumps(NEW_RECEIPT),'lifecycle':LIFECYCLE}]}]}
OBS=copy.deepcopy(fixtures.OBS)
OBS['hosting_rollout']=h.static_stage_plan_summary(PLAN)
CFG=app.stage_arguments(REV,fixtures.APP,None,policy=fixtures.p.application_policy(fixtures.POLICY))
M={'HOSTS':{'infra':['192.0.2.1','infra-fixture'],'web':['192.0.2.2','web-fixture']},'HOSTING_UID':1001,'IMAGES':{}}
PINS={'web':'a'*64,'infra':'b'*64}
PREP={'schema':1,'phase':'prepared','identity':{**{k:OBS[k] for k in ('revision','build_receipt_sha256','web_baseline','hosting_rollout')},'manifest_sha256':a.sha(a.canonical(M)),'configuration_sha256':a.sha(a.canonical(CFG))},'release':CFG,'activation_authorized':False,'stage':{'pins':{'web':'c'*64,'infra':None},'tool_sha256':'d'*64},'prepared':{'pins':PINS,'tool_sha256':'e'*64}}
RESULT={'receipt_sha256':'1'*64,'plan_sha256':'2'*64,'tool_sha256':'3'*64}
PROJECTS={PROJECT:{'admission':OLD_CONFIG['projects'][PROJECT],'state':PLAN['projects'][0]['state'],'releaseSha256':h.sha(a.canonical({RELEASE:{'receipt':OLD_RECEIPT,'lifecycle':LIFECYCLE}}))}}
SNAPSHOT={'active':{PROJECT:{'customHostnames':['fixture.example']}},'projectsSha256':h.sha(a.canonical(PROJECTS))}

class Tests(unittest.TestCase):
    def setup_preparation(self,root):
        b.atomic_receipt(root/(REV+'.preparation.json'),PREP)
        return stage.preparation_request(M,root,OBS)

    def test_migration_rehearsal_stage_cannot_bind(self):
        old={'20261219000000_fixture':'a'*64}
        plan=app.domain_redirect_migration_plan(OLD,REV,old,{**old,app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA})
        observed={**OBS,'images':{**OBS['images'],'signer_image':b.SIGNER_IMAGE+'@sha256:'+'4'*64,
            'web_image':b.WEB_IMAGE+'@sha256:'+'5'*64,'runner_image':b.RUNNER_IMAGE+'@sha256:'+'6'*64},
            'source_migration_delta':{'added':[app.DOMAIN_REDIRECT_MIGRATION],'modified':[],'removed':[]},
            'reviewed_source_migration_plan':plan,
            'activation_blockers':OBS['activation_blockers']+['DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED','PLATFORM_MIGRATION_REVIEW_REQUIRED']}
        cfg=app.stage_arguments(REV,fixtures.APP,None,migrations=plan,policy=CFG['runtime_policy'])
        prep={**PREP,'release':cfg,'identity':{**PREP['identity'],'configuration_sha256':a.sha(a.canonical(cfg))}}
        with tempfile.TemporaryDirectory() as tmp,patch.object(b,'remote_head',return_value=REV):
            root=Path(tmp);b.atomic_receipt(root/(REV+'.migration-rehearsal.json'),prep)
            dispatch=Mock(return_value=RESULT)
            staged=stage.stage(Mock(),root,Mock(),M,observed,dispatch=dispatch,migration_rehearsal_only=True)
            self.assertEqual(staged['phase'],'staged')
            self.assertFalse(staged['activation_authorized'])
            self.assertEqual(dispatch.call_args.kwargs['migrations'],plan)
            request=dispatch.call_args.kwargs['static_runtime']
            self.assertTrue(request['migration_rehearsal_only'])
            self.assertEqual(h.validate_static_stage_request(cfg,request,allow_rehearsal=True),request)
            with self.assertRaisesRegex(RuntimeError,'REHEARSAL_NOT_BINDABLE'):
                act.routine_hosted_binding_value(cfg,PINS,{'schema':1,'request':request,'result':RESULT})
            with self.assertRaises(RuntimeError):
                h.validate_static_stage_request(cfg,{k:v for k,v in request.items() if k!='migration_rehearsal_only'},allow_rehearsal=True)
            self.assertTrue((root/(REV+'.hosted-rehearsal-stage.json')).is_file())
            self.assertFalse((root/(REV+'.hosted-stage.json')).exists())
            with self.assertRaises(RuntimeError):stage.confirmed_stage(M,root,observed)

    def test_confirmed_stage_does_not_dispatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);cfg,request=self.setup_preparation(root)
            target=root/(REV+'.hosted-stage.json')
            receipt={'schema':1,'phase':'staged','identity':{'release':cfg,'request':request},'activation_authorized':False,'result':RESULT}
            b.atomic_receipt(target,receipt)
            self.assertEqual(stage.confirmed_stage(M,root,OBS),(cfg,request,RESULT))
            for change in ({'phase':'stage-intent'},{'activation_authorized':True},{'result':{**RESULT,'tool_sha256':'bad'}}):
                b.atomic_receipt(target,{**receipt,**change})
                with self.assertRaises(RuntimeError):stage.confirmed_stage(M,root,OBS)

    def test_content_addressed_stage_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);cfg,request=self.setup_preparation(root)
            proof={'schema':1,'kind':'occupied-static-runtime-stage','release':cfg,'request':request,
                   'tool_sha256':RESULT['tool_sha256'],'retained_snapshot_sha256':h.sha(a.canonical(SNAPSHOT)),
                   'plan_sha256':h.sha(a.canonical(PLAN)),'plan':PLAN,'activation_authorized':False}
            result={**RESULT,'receipt_sha256':h.sha(a.canonical(proof)),'plan_sha256':proof['plan_sha256']}
            self.assertEqual(h.validate_static_stage_receipt(proof,cfg,request,result,SNAPSHOT),PLAN)
            self.assertEqual(h.static_stage_projects_sha256(PLAN),SNAPSHOT['projectsSha256'])
            for change in ({'activation_authorized':True},{'tool_sha256':'a'*64},{'request':{**request,'image':OLD_HOST}}):
                with self.assertRaises(RuntimeError):h.validate_static_stage_receipt({**proof,**change},cfg,request,result,SNAPSHOT)
            with self.assertRaises(RuntimeError):h.validate_static_stage_receipt(proof,cfg,request,result,{**SNAPSHOT,'projectsSha256':'f'*64})
            with self.assertRaises(RuntimeError):h.read_static_stage_receipt(root,cfg,request,{**result,'receipt_sha256':'../bad'},SNAPSHOT)

    def test_selected_snapshot_exact_delta(self):
        old={**SNAPSHOT,'controller':'fixture','controllerPins':{'controller':'c'*64},
             'configSha256':{str(h.POLICY):'1'*64,'other':'2'*64},'gatewayProcessSha256':'3'*64,
             'containers':{'4'*64:[OLD_ID,'old',True,0,{'Name':'always'}]}}
        policy_pin=h.sha((json.dumps({k:v for k,v in NEW_CONFIG.items() if k!='projects'},sort_keys=True,indent=2)+'\n').encode())
        new={**old,'projectsSha256':h.static_stage_projects_sha256(PLAN,candidate=True),
             'configSha256':{str(h.POLICY):policy_pin,'other':'2'*64},'gatewayProcessSha256':'6'*64,
             'containers':{'7'*64:[NEW_ID,'new',True,0,{'Name':'always'}]}}
        check=lambda snapshot:h.validate_static_selected_snapshot(PLAN,old,snapshot,policy_sha256=policy_pin)
        self.assertEqual(check(new),new)
        for change in ({'active':{}},{'projectsSha256':old['projectsSha256']},{'controller':'foreign'},{'gatewayProcessSha256':old['gatewayProcessSha256']},
                       {'configSha256':{**new['configSha256'],'other':'f'*64}},
                       {'containers':old['containers']},{'containers':{'4'*64:next(iter(new['containers'].values()))}},
                       {'containers':{'7'*64:[NEW_ID,'new',False,0,{}]}}):
            with self.subTest(change=change),self.assertRaises(RuntimeError):check({**new,**change})
        restored={**old,'containers':{'8'*64:[OLD_ID,'restored',True,0,{'Name':'always'}]}}
        self.assertEqual(h.validate_static_selected_snapshot(PLAN,old,restored,restored=True,policy_sha256='1'*64),restored)

    def test_selected_proof_checks_both_snapshots(self):
        snapshot={'fixture':True};digest=h.sha(a.canonical(PLAN))
        proof={'planSha256':digest,'restored':False,'image':HOST,'revision':REV,'activeProjects':1}
        guard=Mock()
        with patch.object(renewal,'existing_infra',return_value=snapshot) as live,patch.object(h,'validate_static_selected_snapshot') as validate,patch.object(h,'static_rollout_worker',return_value=proof) as worker:
            self.assertEqual(h.prove_static_selected(Mock(),M,CFG,PLAN,digest,SNAPSHOT,'5'*64,guard),snapshot)
            self.assertEqual(live.call_count,2)
            self.assertEqual(live.call_args.kwargs['expected'],snapshot)
            validate.assert_called_once()
            self.assertEqual(worker.call_args.args[2]['mode'],'proof')
            self.assertEqual(guard.call_count,2)
            worker.return_value={**proof,'activeProjects':0}
            with self.assertRaisesRegex(RuntimeError,'SELECTED_RUNTIME_PROOF'):h.prove_static_selected(Mock(),M,CFG,PLAN,digest,SNAPSHOT,'5'*64,guard)

    def test_preparation_and_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);cfg,req=self.setup_preparation(root)
            calls=Mock(return_value=RESULT)
            with patch.object(b,'remote_head',return_value=REV):
                first=stage.stage(Mock(),root,Mock(),M,OBS,dispatch=calls)
                self.assertEqual(first['phase'],'staged')
                self.assertFalse(first['activation_authorized'])
                self.assertEqual(calls.call_args.kwargs['static_runtime'],req)
                self.assertEqual(stage.stage(Mock(),root,Mock(),M,OBS,dispatch=calls),first)
                self.assertEqual(calls.call_count,2)
                calls.return_value={**RESULT,'plan_sha256':'f'*64}
                with self.assertRaisesRegex(RuntimeError,'RECORDED_PLAN_DRIFT'):
                    stage.stage(Mock(),root,Mock(),M,OBS,dispatch=calls)

    def test_tool_only_drift_archives_and_accepts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.setup_preparation(root)
            target=root/(REV+'.hosted-stage.json')
            with patch.object(b,'remote_head',return_value=REV):
                stage.stage(Mock(),root,Mock(),M,OBS,dispatch=Mock(return_value=RESULT))
                # Re-dispatch after a source correction: the plan is identical,
                # only the tool/receipt fingerprints moved.
                drifted={**RESULT,'receipt_sha256':'4'*64,'tool_sha256':'5'*64}
                second=stage.stage(Mock(),root,Mock(),M,OBS,dispatch=Mock(return_value=drifted))
                self.assertEqual(second['result'],drifted)
                self.assertEqual(json.loads(target.read_bytes())['result'],drifted)
                archived=list(root.glob('hosted-stage-history-*'))
                self.assertEqual(len(archived),1)
                self.assertEqual(json.loads((archived[0]/target.name).read_bytes())['result'],RESULT)

    def test_non_tool_drift_still_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.setup_preparation(root)
            with patch.object(b,'remote_head',return_value=REV):
                stage.stage(Mock(),root,Mock(),M,OBS,dispatch=Mock(return_value=RESULT))
                # A receipt change without a tool change is a retained-snapshot
                # drift, not tooling-only; the recorded plan must be enforced.
                with self.assertRaisesRegex(RuntimeError,'RECORDED_PLAN_DRIFT'):
                    stage.stage(Mock(),root,Mock(),M,OBS,dispatch=Mock(return_value={**RESULT,'receipt_sha256':'4'*64}))

    def test_uncertain_image_cache_is_rechecked(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.setup_preparation(root)
            calls=Mock(side_effect=[RuntimeError('connection lost'),RESULT])
            with patch.object(b,'remote_head',return_value=REV):
                with self.assertRaises(RuntimeError):stage.stage(Mock(),root,Mock(),M,OBS,dispatch=calls)
                self.assertEqual(json.loads((root/(REV+'.hosted-stage.json')).read_text())['phase'],'stage-intent')
                self.assertEqual(stage.stage(Mock(),root,Mock(),M,OBS,dispatch=calls)['phase'],'staged')

    def test_preparation_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);self.setup_preparation(root)
            for change in ({'phase':'prepare-intent'},{'activation_authorized':True},{'identity':{**PREP['identity'],'configuration_sha256':'f'*64}}):
                with self.subTest(change=change):
                    b.atomic_receipt(root/(REV+'.preparation.json'),{**PREP,**change})
                    with self.assertRaises(RuntimeError):stage.preparation_request(M,root,OBS)

    def test_invalid_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg,request=self.setup_preparation(Path(tmp))
            for key,value in [('image','latest'),('prepared',{'infra':'a'*64}),('review',{**request['review'],'blockers':['DATABASE_LEASE_MAINTENANCE_REQUIRED']}),('review',{**request['review'],'emptyExecutorScope':True})]:
                with self.subTest(key=key),self.assertRaises(RuntimeError):h.validate_static_stage_request(cfg,{**request,key:value})
            for key,value in [('databaseRequired',True),('retainedReleases',[{**request['review']['projects'][0]['retainedReleases'][0],'database':True}])]:
                review=copy.deepcopy(request['review']);review['projects'][0][key]=value
                with self.assertRaises(RuntimeError):h.validate_static_stage_request(cfg,{**request,'review':review})

    def test_plan_summary_and_candidate_delta(self):
        self.assertEqual(h.static_stage_plan_summary(PLAN),OBS['hosting_rollout'])
        bad=copy.deepcopy(PLAN);bad['projects'][0]['releases'][0]['newReceipt']=json.dumps({**NEW_RECEIPT,'sourceVersion':2})
        with self.assertRaisesRegex(RuntimeError,'PLAN_RECEIPT'):h.static_stage_plan_summary(bad)

    def test_ssh_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg,request=self.setup_preparation(Path(tmp));transport=Mock()
            def ssh(m,role,cmd,tty=True):
                self.assertEqual(role,'infra')
                if cmd.startswith('umask'):return '/tmp/zb-update.ABCDEFGH'
                if tty:
                    self.assertIn('stage-hosted-runtime',cmd)
                    return {'UPDATE_HOSTED_STAGE_ROLE':'infra','UPDATE_HOSTED_STAGE_SHA256':RESULT['receipt_sha256'],'UPDATE_HOSTED_PLAN_SHA256':RESULT['plan_sha256']}
            transport.ssh.side_effect=ssh
            def git(args,**kw):return REV if args[1]=='rev-parse' else ''
            with patch('subprocess.check_output',side_effect=git),patch('subprocess.run') as run:
                got=app.stage_local(transport,M,REV,cfg['app'],None,policy=cfg['runtime_policy'],static_runtime=request)
            self.assertEqual(got['receipt_sha256'],RESULT['receipt_sha256'])
            self.assertEqual(got['plan_sha256'],RESULT['plan_sha256'])
            self.assertEqual(run.call_count,2) # git ancestry, SCP only
            transport.retention_local.assert_not_called()
            self.assertEqual(transport.ssh.call_count,3)
            compile(app.STAGE_BOOTSTRAP,'stage-bootstrap','exec')
            parser=deploy.TransportOutput()
            parser.feed(b'UPDATE_HOSTED_STAGE_ROLE=PASS infra\r\nUPDATE_HOSTED_STAGE_SHA256='+b'1'*64+b'\nUPDATE_HOSTED_PLAN_SHA256='+b'2'*64+b'\n')
            self.assertEqual(parser.pins(),{'UPDATE_HOSTED_STAGE_ROLE':'infra','UPDATE_HOSTED_STAGE_SHA256':'1'*64,'UPDATE_HOSTED_PLAN_SHA256':'2'*64})

    def test_build_continues_to_hosted_staging(self):
        import sys
        root=Path(b.__file__).resolve().parents[5]
        with patch.object(sys,'argv',['release_build.py','--auto','--stage-hosted']),patch.object(b.subprocess,'check_output',return_value=str(root)),patch.object(b.Commands,'git',return_value='.git'),patch.object(b,'build') as builder,patch.object(b.subprocess,'run') as follow:
            b.main()
            self.assertTrue(builder.call_args.args[1].with_hosted_runtime)
            self.assertEqual(Path(follow.call_args.args[0][-1]).name,'release_stage_hosted.py')
        with patch.object(sys,'argv',['release_build.py','--auto','--stage-hosted','--with-runner']),patch.object(b,'build') as builder:
            with self.assertRaisesRegex(RuntimeError,'STAGING_SCOPE'):b.main()
            builder.assert_not_called()

    def test_remote_stage_and_fail_closed(self):
        for failure in (None,'busy','disk','plan','snapshot','pull','wrong-host'):
            with self.subTest(failure=failure),tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
                root=Path(tmp).resolve();cfg,request=self.setup_preparation(root)
                policy=root/'runtime.json';policy.write_text(json.dumps(POLICY))
                def pp(obj,name,value=None,**kw):
                    return stack.enter_context(patch.object(obj,name,**({'return_value':value} if not kw else kw)))
                pp(deploy,'BASE',new=root)
                # Run the real admission check on the temporary fixture journal.
                # The root-owned host installation is absent in offline tests.
                import runpy
                engine=SimpleNamespace(**runpy.run_path(str(deploy.retention_source())))
                pp(checks,'host_housekeeper',SimpleNamespace(engine=engine))
                pp(h,'POLICY',new=policy)
                pp(a,'safe_root')
                pp(h,'safe_file')
                pp(h.os,'geteuid',0)
                pp(h.os,'statvfs',SimpleNamespace(f_bavail=1 if failure=='disk' else 6000000,f_frsize=4096,f_favail=200000))
                pp(a,'rootless',(SimpleNamespace(pw_uid=root.stat().st_uid,pw_dir=str(root)),['rootless-docker']))
                m={**M,'HOSTING_UID':root.stat().st_uid}
                pp(__import__('socket'),'gethostname','other' if failure=='wrong-host' else 'infra-fixture')
                guard=pp(act,'routine_assert_no_other',side_effect=RuntimeError('busy') if failure=='busy' else None)
                pp(act,'routine_prepared',{'evidence':{'retained_hosting':SNAPSHOT,'renewal_retained_infra':True}})
                pp(act,'routine_live',{'renewal_mode':'retained','admission_open':True,'retained_active':SNAPSHOT['active']})
                pp(checks,'configure')
                pp(checks,'out',str(root))
                pp(checks,'inspect',side_effect=subprocess.CalledProcessError(1,['docker']))
                pull=pp(checks,'stage',side_effect=RuntimeError('pull failed') if failure=='pull' else None)
                pp(renewal,'existing_infra',{'other':True} if failure=='snapshot' else SNAPSHOT)
                changed=copy.deepcopy(PLAN);changed['newConfig']['revision']='f'*40
                worker=pp(h,'static_rollout_worker',changed if failure=='plan' else PLAN)
                stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
                if failure:
                    with self.assertRaises(RuntimeError):h.stage_static_runtime_host('infra',m,cfg,'a'*64,request)
                    self.assertFalse(list(root.glob('hosted-runtime-staged/*.json')))
                    if failure in ('busy','disk','snapshot','wrong-host'):pull.assert_not_called()
                else:
                    h.stage_static_runtime_host('infra',m,cfg,'a'*64,request)
                    h.stage_static_runtime_host('infra',m,cfg,'a'*64,request)
                    paths=list(root.glob('hosted-runtime-staged/*.json'));self.assertEqual(len(paths),1)
                    proof=json.loads(paths[0].read_bytes())
                    self.assertEqual(paths[0].stem,h.sha(a.canonical(proof)))
                    self.assertEqual(proof['plan'],PLAN)
                    self.assertFalse(proof['activation_authorized'])
                    self.assertEqual(worker.call_args.args[2]['mode'],'plan')
                    self.assertEqual(policy.read_text(),json.dumps(POLICY))

if __name__=='__main__':unittest.main(verbosity=2)
