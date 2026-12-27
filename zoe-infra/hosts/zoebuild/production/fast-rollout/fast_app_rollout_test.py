"""Local regression tests for repository placement and exact scope exclusions."""
import contextlib
import hashlib
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import fast_app_rollout as rollout
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"deployment"))
import release_build as release


class FastRolloutScopeTest(unittest.TestCase):
    def test_exact_operator_paths_only(self):
        application = 'apps/zoebuild/src/example.ts'
        infra = str(rollout.DEPLOYMENT / 'activation.py')
        unexpected = str(rollout.FAST_ROLLOUT / 'other.py')
        shared = 'packages/db/prisma/schema.prisma'
        self.assertEqual(
            rollout.application_paths([*sorted(rollout.OPERATOR_ONLY_PATHS), application, infra, unexpected, shared]),
            [application, infra, unexpected, shared],
        )
        self.assertEqual(rollout.application_paths(sorted(rollout.OPERATOR_ONLY_PATHS)), [])

    def test_repository_discovery(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / rollout.DEPLOYMENT).mkdir(parents=True)
            script = root / rollout.FAST_ROLLOUT / 'fast_app_rollout.py'
            script.parent.mkdir(parents=True)
            script.touch()
            with patch.object(rollout, '__file__', str(script)):
                self.assertEqual(rollout.default_repo(), root)


class FastImageOnlyTest(unittest.TestCase):
    rev='a'*40
    def receipt(self,root,multi):
        images={'app_image':release.IMAGE+'@sha256:'+'1'*64}
        if multi:
            for key,repo in [('signer_image',release.SIGNER_IMAGE),('web_image',release.WEB_IMAGE),('runner_image',release.RUNNER_IMAGE),('hosted_runtime_image',release.HOSTED_RUNTIME_IMAGE)]:
                images[key]=repo+'@sha256:'+'2'*64
        raw=json.dumps({'revision':self.rev,'branch':'main','phase':'built','run_id':'123',**images,**{'with_'+k[:-6]:k in images for k in ('signer_image','web_image','runner_image','hosted_runtime_image')}}).encode()
        (root/(self.rev+'.json')).write_bytes(raw)
        (root/(self.rev+'.candidate-manifest.json')).write_text(json.dumps(release.candidate_manifest(self.rev,'main','123',images,hashlib.sha256(raw).hexdigest())))
        return images

    def test_post_rollout_retention_uses_canonical_transport(self):
        from unittest.mock import Mock
        deploy=Mock();deploy.retention_host.side_effect=[([], 'PASS'), ([], 'PASS')]
        rollout.post_rollout_retention(deploy, {}, {'infra':[], 'web':[]})
        self.assertEqual([(c.args[1],c.args[2]) for c in deploy.retention_host.call_args_list], [('web','auto'),('infra','auto')])
        self.assertTrue(all(c.args[3]['kind']=='strict-platform-v1' for c in deploy.retention_host.call_args_list))

    def test_legacy_receipt_contract_and_platform_scope(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);images=self.receipt(root,False)
            self.assertEqual(rollout.build_receipt(root,self.rev,release),images['app_image'])
            images=self.receipt(root,True)
            with self.assertRaisesRegex(RuntimeError,'NOT_APPLICATION_ONLY'):
                rollout.build_receipt(root,self.rev,release)
            self.assertEqual(rollout.build_receipt(root,self.rev,release,True),images)
            targets=rollout.rollout_targets(images,release)
            self.assertEqual(list(targets),['infra','web'])
            self.assertEqual([t[0] for t in targets['infra']],['zoebuild-runner-runner-1'])
            self.assertEqual([t[0] for t in targets['web']],['zoeskoul-web','zoebuild-web-zoebuild-ingress-signer-1','zoebuild-web-zoebuild-private-authority-1','zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1'])
            self.assertNotIn(images['hosted_runtime_image'],[t[3] for ts in targets.values() for t in ts])
            (root/(self.rev+'.candidate-manifest.json')).write_text('{}')
            with self.assertRaisesRegex(RuntimeError,'CANDIDATE_MANIFEST_MISMATCH'):
                rollout.build_receipt(root,self.rev,release,True)

    def test_remote_replace_uses_only_scoped_compose_with_legacy_tag_and_env(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d).resolve();(root/'base').mkdir(mode=0o700);(root/'compose.json').write_text('{}');(root/'fixture.env').touch()
            repo=release.WEB_IMAGE;old=repo+'@sha256:'+'1'*64;new=repo+'@sha256:'+'2'*64;oldid='sha256:'+'3'*64;newid='sha256:'+'4'*64
            name='zoeskoul-web';targets=[[name,'web','web',new,repo]]
            row={'Name':'/'+name,'Id':'5'*64,'Image':oldid,'Config':{'Image':repo+':legacy','Labels':{'com.docker.compose.project':'web','com.docker.compose.service':'web','com.docker.compose.project.working_dir':str(root),'com.docker.compose.project.config_files':str(root/'compose.json'),'com.docker.compose.project.environment_file':'fixture.env'}},'State':{'Running':True,'Health':{'Status':'unhealthy'}}}
            commands=[]
            def inspect_image(ref):
                if ref in (old,oldid,repo+':legacy'):return {'Id':oldid,'RepoDigests':[old],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':'b'*40}}}
                if ref in (new,newid):return {'Id':newid,'RepoDigests':[new],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':self.rev}}}
                raise AssertionError(ref)
            def output(cmd,**kwargs):
                commands.append(cmd)
                if cmd[3:5]==['container','inspect']:return json.dumps([row])
                if cmd[3:5]==['image','inspect']:return json.dumps([inspect_image(cmd[5])])
                if 'config' in cmd:
                    self.assertEqual(kwargs['cwd'],str(root));self.assertIn(str(root/'fixture.env'),cmd)
                    v={'image':repo+':legacy','environment':{'SENSITIVE':'not-logged'}}
                    if cmd.count('-f')==2:v.update(image=new,pull_policy='never')
                    return json.dumps({'services':{'web':v}})
                raise AssertionError(cmd)
            def run(cmd,**kwargs):
                commands.append(cmd)
                self.assertEqual(cmd[-8:],['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','web'])
                row.update(Image=newid,Id='6'*64,State={'Running':True,'Health':{'Status':'starting'}})
            source=rollout.REMOTE.replace("Path('/var/lib/zoebuild-deploy')",'Path('+repr(str(root/'base'))+')').replace('st_uid==0','st_uid=='+str(os.getuid()))
            def remote(mode,baseline):
                ns={};stdout=io.StringIO()
                with patch.object(sys,'argv',['remote',socket.gethostname(),mode,self.rev,json.dumps(targets),json.dumps(baseline),'1']),patch.object(os,'geteuid',return_value=0),patch.object(os,'umask'),patch.dict(os.environ),patch.object(subprocess,'check_output',side_effect=output),patch.object(subprocess,'run',side_effect=run),contextlib.redirect_stdout(stdout):
                    try:exec(compile(source,'remote','exec'),ns)
                    except SystemExit as e:self.assertEqual(e.code,0)
                    finally:
                        if 'lock' in ns:ns['lock'].close()
                return stdout.getvalue()
            baseline=rollout.parse_baseline(remote('inspect',{}).encode(),targets)
            self.assertEqual(baseline[name]['image'],old)
            result=remote('deploy',baseline)
            self.assertIn('HEALTH=starting',result)
            self.assertIn('DIRECT_HOST_IMAGE_REPLACEMENT=PASS',result)
            self.assertNotIn('not-logged',result)
            self.assertEqual(sum('up' in cmd for cmd in commands),1)
            self.assertFalse(any(any(x in cmd for x in ('exec','stop','prune','rm','pull')) and 'up' not in cmd for cmd in commands))


if __name__ == '__main__':
    unittest.main()
