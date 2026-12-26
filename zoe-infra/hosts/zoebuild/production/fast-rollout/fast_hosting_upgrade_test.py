"""Offline operator tests: no SSH, Docker, or production mutations."""
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import fast_hosting_upgrade as upgrade

PROJECT='project-fixture'
OP='12345678-1234-4234-8234-123456789abc'


class FastHostingUpgradeTest(unittest.TestCase):
    def test_platform_renewal_uses_separate_reviewed_coverage(self):
        from types import SimpleNamespace
        pins=object()
        gw=SimpleNamespace(a=SimpleNamespace(OCCUPIED_PLATFORM_REDIRECT=pins),
                           OCCUPIED_ROUTES='historical',occupied_route_coverage=Mock(return_value='reviewed'))
        self.assertEqual(upgrade.live_renewal(gw)['routeCoverage'],'historical')
        self.assertEqual(upgrade.live_renewal(gw,platform=True)['routeCoverage'],'reviewed')
        gw.occupied_route_coverage.assert_called_once_with(pins)

    def test_manual_runner_canary_and_image_drift(self):
        c=Mock()
        wp=Mock()
        wp.identity.return_value={'id':'runner'}
        env=['ZOEBUILD_PREVIEW_TOOLCHAIN=oj','ZOEBUILD_BUILD_TOOLCHAIN=vite','ZOEBUILD_OJ_PREVIEW_PROJECTS=fixture']
        cfg={'Image':upgrade.LIVE_RUNNER,'Env':env,
             'Labels':{'com.docker.compose.project.config_files':str(upgrade.CANARY)}}
        runner={'Config':cfg,'State':{'Running':True,'Restarting':False},'Image':'id'}
        image={'RepoDigests':[upgrade.LIVE_RUNNER],'Id':'id',
               'Config':{'Labels':{'org.opencontainers.image.revision':upgrade.LIVE_REVISION}}}
        c.file_digest.return_value='39ef6d13002c764266599a6b8511f77a62a79112a45e8746726864392d92b97b'
        c.inspect.side_effect=lambda _,kind,name:runner if kind=='container' else image
        before=upgrade.runner_baseline(c,wp)
        env[-1]='ZOEBUILD_OJ_PREVIEW_PROJECTS=other'
        self.assertNotEqual(before,upgrade.runner_baseline(c,wp))
        with patch.dict(cfg,Env=env[:2],Labels={'com.docker.compose.project.config_files':'/runner/compose.yml'}):
            with self.assertRaisesRegex(RuntimeError, 'COMPOSE_DRIFT'):
                upgrade.runner_baseline(c,wp)
            compose=Path(__file__).resolve().parents[3]/'runner/zoebuild/compose.yml'
            with patch.object(c,'file_digest',return_value=upgrade.sha(compose.read_bytes())):
                upgrade.runner_baseline(c,wp)
        for key,value in [('Env',env[1:]),('Env',env+env[:1]),('Env',['ZOEBUILD_PREVIEW_TOOLCHAIN=vite',*env[1:]]),
                          ('Image','other'),('Labels',{'com.docker.compose.project.config_files':'other'})]:
            with patch.dict(cfg,{key:value}), self.assertRaisesRegex(RuntimeError,'HOSTING_RUNNER_(TOOLCHAIN|COMPOSE)_DRIFT'):
                upgrade.runner_baseline(c,wp)

    def test_platform_redirect_archive_runs_with_the_retained_controller(self):
        import runpy
        root=Path(__file__).resolve().parents[1]
        d=root/'deployment'
        pack=runpy.run_path(str(root/'package-hosting.py'))
        files=pack['occupied_platform_redirect'](pack['contents']())
        with tempfile.TemporaryDirectory() as tmp, patch.object(sys,'path',[str(d),*sys.path]):
            import activation as a
            import hosting_upgrade as h
            from renewal_coordinator import controller_path
            bundle=Path(tmp)/'candidate.tar.gz'
            bundle.write_bytes(pack['archive'](files))
            pins=a.OCCUPIED_PLATFORM_REDIRECT
            checked=h.bundle_files(bundle,{'BUNDLE_SHA':upgrade.sha(bundle.read_bytes())},
                {'controller_pins':pins,'new_controller':str(controller_path(pins))})
            for name,data in checked.items():(Path(tmp)/name).write_bytes(data)
            test=root.parent/'publish-control'/'production_gateway_test.py'
            (Path(tmp)/test.name).write_bytes(test.read_bytes())
            subprocess.run([sys.executable,'-B','-m','unittest',
                'production_gateway_test.ProductionGateway.test_direct_platform_redirect_parity_and_fail_closed'],
                cwd=tmp,check=True,timeout=30)

    def test_exact_operator_scope_is_shared(self):
        application = 'apps/zoebuild/src/example.ts'
        infra = str(upgrade.DEPLOYMENT / 'hosting_upgrade.py')
        unexpected = str(upgrade.FAST_ROLLOUT / 'other.py')
        shared = 'packages/db/prisma/schema.prisma'
        self.assertEqual(upgrade.application_paths([*sorted(upgrade.OPERATOR_ONLY_PATHS),
            application, infra, unexpected, shared]), [application, infra, unexpected, shared])

    def test_exact_reviewed_admissions(self):
        self.assertEqual(upgrade.admissions([PROJECT+'='+OP]), {PROJECT: OP})
        for bad in ([], [PROJECT], ['../bad='+OP], [PROJECT+'=unknown'], [PROJECT+'='+OP]*2):
            with self.subTest(bad=bad), self.assertRaises(RuntimeError):upgrade.admissions(bad)

    def test_plan_hash_binds_each_input(self):
        request={'revision':'a'*40,'admissions':{PROJECT:OP}}
        web={'app':{'id':'old'}}
        infra={'controller':'old','projectsSha256':'x','containers':{'id':[]}}
        args=[request,'configuration',web,infra,'b'*64]
        first=upgrade.plan_hash(*args)
        self.assertEqual(first,upgrade.plan_hash(*args))
        for index,value in ((0,{**request,'admissions':{}}),(1,'other'),(2,{}),(3,{**infra,'projectsSha256':'y'}),(4,'c'*64)):
            changed=list(args);changed[index]=value
            self.assertNotEqual(first,upgrade.plan_hash(*changed))

    def test_plan_fingerprints_isolate_drift_without_disclosing_values(self):
        request={'revision':'a'*40,'admissions':{PROJECT:OP}}
        web={'app':{'id':'private-container-id'}}
        infra={'controller':'old','projectsSha256':'private-project-pin','containers':{'id':[]}}
        args=[request,'configuration',web,infra,'b'*64]
        first=upgrade.plan_fingerprints(*args)
        self.assertEqual(first,upgrade.plan_fingerprints(*args))
        changed=list(args);changed[3]={**infra,'projectsSha256':'changed'}
        second=upgrade.plan_fingerprints(*changed)
        self.assertEqual({k for k in first if first[k]!=second[k]}, {'infra','infraFields'})
        self.assertEqual({k for k in first['infraFields'] if first['infraFields'][k]!=second['infraFields'][k]}, {'projectsSha256'})
        self.assertNotEqual(upgrade.plan_hash(*args),upgrade.plan_hash(*changed))
        self.assertNotIn('private-container-id',json.dumps(first))
        self.assertNotIn('private-project-pin',json.dumps(first))

    def test_deterministic_package_and_exact_source_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            d=root/upgrade.DEPLOYMENT;d.mkdir(parents=True)
            f=root/upgrade.FAST_ROLLOUT;f.mkdir()
            for path in (d/'deploy.py', d/'release-v1.json',f/'fast_hosting_upgrade.py',f/'fast_app_rollout.py',root/'bundle'):
                path.write_text(path.name)
            one=root/'one.zip';two=root/'two.zip'
            first,names=upgrade.package(root,root/'bundle',one,['deploy.py'])
            second,again=upgrade.package(root,root/'bundle',two,['deploy.py'])
            self.assertEqual((first,names),(second,again));self.assertEqual(one.read_bytes(),two.read_bytes())
            self.assertEqual(set(names),{'deploy.py','release-v1.json','fast_hosting_upgrade.py','fast_app_rollout.py','v154-hosting.tar.gz'})
            (d/'deploy.py').unlink();(d/'deploy.py').symlink_to(root/'bundle')
            with self.assertRaisesRegex(RuntimeError,'PACKAGE_SCOPE'):upgrade.package(root,root/'bundle',root/'bad.zip',['deploy.py'])

    def test_channel_bounded_and_multiple_frames(self):
        read,write=os.pipe()
        with os.fdopen(read,'rb',buffering=0) as r,os.fdopen(write,'wb',buffering=0) as w:
            channel=upgrade.Channel(r,w)
            channel.send({'one':1});channel.send({'two':2})
            self.assertEqual(channel.receive(.5),{'one':1});self.assertEqual(channel.receive(.5),{'two':2})
            with self.assertRaisesRegex(RuntimeError,'PEER_TIMEOUT'):channel.receive(.01)
            with patch.object(upgrade,'MAX_FRAME',32):
                with self.assertRaisesRegex(RuntimeError,'FRAME_SIZE'):channel.send({'long':'x'*40})

    def test_rollback_never_dispatches(self):
        command=[sys.executable,'-B',str(Path(upgrade.__file__)),'--rollback']
        p=subprocess.run(command,capture_output=True,text=True)
        self.assertNotEqual(p.returncode,0)
        self.assertIn('not authorized',p.stderr)

    def test_deploy_requires_exact_plan_before_any_ssh(self):
        command=[sys.executable,'-B',str(Path(upgrade.__file__)),'--deploy','--web-prepared','a'*64,'--infra-prepared','b'*64,'--admission',PROJECT+'='+OP]
        p=subprocess.run(command,capture_output=True,text=True)
        self.assertNotEqual(p.returncode,0);self.assertIn('PLAN_APPROVAL_REQUIRED',p.stderr)
        p=subprocess.run(command+['--plan-sha','c'*64],capture_output=True,text=True)
        self.assertNotEqual(p.returncode,0);self.assertIn('FORWARD_RECOVERY_ACK_REQUIRED',p.stderr)

    def relay_fixture(self, messages, answers, *, mode='deploy', infra_exit=0):
        web,infra=Mock(),Mock();web.poll.return_value=None;web.wait.return_value=0
        infra.poll.return_value=infra_exit;infra.wait.return_value=infra_exit
        wp,ip=Mock(),Mock();wp.receive.side_effect=[{'ready':True,'configuration':'cfg','baseline':{'a':1}},*answers]
        ip.receive.side_effect=messages
        with patch.object(upgrade,'Channel',side_effect=[wp,ip]):
            try:upgrade.relay(web,infra,mode)
            except RuntimeError as exc:return wp,ip,exc
        return wp,ip,None

    def test_plan_never_fences_web(self):
        wp,ip,error=self.relay_fixture([{'op':'configuration','value':'cfg'},{'plan':'a'*64},{'done':True}],
                                       [{'ok':True}],mode='plan')
        self.assertIsNone(error);self.assertEqual([c.args[0] for c in wp.send.call_args_list],[{'op':'abort'}])
        self.assertEqual(ip.send.call_args.args[0],{'ok':True,'value':{'a':1}})

    def test_success_requires_mutation_and_reopens(self):
        wp,ip,error=self.relay_fixture([{'op':'fence','plan_sha256':'a'*64},{'op':'mutation'},{'done':True}],
                                       [{'ok':True,'value':True},{'ok':True,'value':True},{'ok':True}])
        self.assertIsNone(error);self.assertEqual(wp.send.call_args.args[0],{'op':'finish'})

    def test_known_pre_mutation_failure_reopens_exact_fenced_web(self):
        wp,ip,error=self.relay_fixture([{'op':'fence','plan_sha256':'a'*64},
             {'failed':True,'before_mutation':True,'reason':'STATE_DRIFT'}],
             [{'ok':True,'value':True},{'ok':True}],infra_exit=1)
        self.assertEqual(str(error),'STATE_DRIFT');self.assertEqual(wp.send.call_args.args[0],{'op':'abort'})

    def test_unknown_partial_fence_never_reopens(self):
        wp,ip,error=self.relay_fixture([{'op':'fence','plan_sha256':'a'*64},
             {'failed':True,'before_mutation':True,'reason':'STOP_FAILED'}],
             [{'ok':False},{'ok':True}],infra_exit=1)
        self.assertEqual(str(error),'STOP_FAILED');self.assertEqual(wp.send.call_args.args[0],{'op':'hold'})

    def test_partial_controller_mutation_never_reopens_or_replays(self):
        wp,ip,error=self.relay_fixture([{'op':'fence','plan_sha256':'a'*64},{'op':'mutation'},
             {'failed':True,'before_mutation':False,'reason':'SWITCH_FAILED'}],
             [{'ok':True,'value':True},{'ok':True,'value':True},{'ok':True}],infra_exit=1)
        self.assertEqual(str(error),'SWITCH_FAILED');self.assertEqual(wp.send.call_args.args[0],{'op':'hold'})
        self.assertNotIn({'op':'finish'},[c.args[0] for c in wp.send.call_args_list])


if __name__=='__main__':unittest.main()
