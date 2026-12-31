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
from unittest.mock import patch, Mock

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
                ns={};stdout=io.StringIO();admission=Mock();admission.admission_context.return_value=('web',socket.gethostname(),{});admission.admission_prepare_and_pull.return_value=({'fixture':True},{new:newid})
                with patch.dict(sys.modules,{'housekeeper':admission}),patch.object(sys,'argv',['remote',socket.gethostname(),mode,self.rev,json.dumps(targets),json.dumps(baseline),'1','{}']),patch.object(os,'geteuid',return_value=0),patch.object(os,'umask'),patch.dict(os.environ),patch.object(subprocess,'check_output',side_effect=output),patch.object(subprocess,'run',side_effect=run),contextlib.redirect_stdout(stdout):
                    try:exec(compile(source,'remote','exec'),ns)
                    except SystemExit as e:self.assertEqual(e.code,0)
                    finally:
                        if 'lock' in ns:ns['lock'].close()
                if mode=='deploy' and 'DIRECT_HOST_IMAGE_REPLACEMENT=PASS' in stdout.getvalue():
                    self.assertEqual([c[0] for c in admission.method_calls],['admission_context','admission_prepare_and_pull','admission_finish'])
                return stdout.getvalue()
            baseline=rollout.parse_baseline(remote('inspect',{}).encode(),targets)
            self.assertEqual(baseline[name]['image'],old)
            result=remote('deploy',baseline)
            self.assertIn('HEALTH=starting',result)
            self.assertIn('DIRECT_HOST_IMAGE_REPLACEMENT=PASS',result)
            self.assertNotIn('not-logged',result)
            self.assertEqual(sum('up' in cmd for cmd in commands),1)
            self.assertFalse(any(any(x in cmd for x in ('exec','stop','prune','rm','pull')) and 'up' not in cmd for cmd in commands))


    def test_renderer_transition_requires_receipt_and_preserves_image_overlay(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as d:
            root=Path(d).resolve();base=root/'base';base.mkdir(mode=0o700);(root/'compose.json').write_text('{}')
            receipts=base/'renderer-acceptance';receipts.mkdir(mode=0o700)
            repo=release.RUNNER_IMAGE;old=repo+'@sha256:'+'1'*64;new=repo+'@sha256:'+'2'*64;oldid='sha256:'+'3'*64;newid='sha256:'+'4'*64
            previous='sha256:'+'7'*64;candidate='sha256:'+'8'*64;renderer_repo='ghcr.io/jhector1/zoeskoul-zoebuild-thumbnail-renderer';ref=renderer_repo+'@'+candidate
            request={'image_id':candidate,'source_sha256':'a'*64,'seccomp_sha256':'b'*64}
            name='zoebuild-runner-runner-1';targets=[[name,'zoebuild-runner','runner',new,repo]]
            key='ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID';env={key:previous,'RUNNER_EXECUTION_POOL':'zoebuild','ZOEBUILD_PROJECT_THUMBNAILS_ENABLED':'true','SECRET':'not-logged'}
            row={'Name':'/'+name,'Id':'5'*64,'Image':oldid,'Config':{'Image':old,'Env':[k+'='+v for k,v in env.items()],'Labels':{'com.docker.compose.project':'zoebuild-runner','com.docker.compose.service':'runner','com.docker.compose.project.working_dir':str(root),'com.docker.compose.project.config_files':str(root/'compose.json')}},'State':{'Running':True,'Health':{'Status':'healthy'}}}
            receipt={'schema':1,'revision':self.rev,'reference':ref,'previous_image_id':previous,'runner_container_id':row['Id'],'engine_version':'29.5.3','uid':1001,'fixtures':['normal','missing-image','wrong-css','script-error'],'accepted_at_unix':1,**request}
            path=receipts/(candidate[7:]+'.json');path.write_text(json.dumps(receipt));path.chmod(0o600)
            commands=[];bad_delta=False
            def output(cmd,**kwargs):
                commands.append(cmd)
                if cmd[0]=='/usr/sbin/runuser':
                    if 'info' in cmd:return json.dumps(['name=rootless'])
                    if 'version' in cmd:return json.dumps({'Version':'29.5.3','Arch':'amd64'})
                    self.assertIn(cmd[-1],(previous,candidate,ref));identity=previous if cmd[-1]==previous else candidate
                    return json.dumps([{'Id':identity,'RepoDigests':[ref] if identity==candidate else [],'Os':'linux','Architecture':'amd64','Config':{'User':'1000:1000','Entrypoint':['python','-I','-u','/opt/zoe-thumbnail/render.py'],'Labels':{'org.opencontainers.image.revision':self.rev,'com.zoeskoul.thumbnail-renderer.version':'18'}}}])
                if cmd[3:5]==['container','inspect']:return json.dumps([row])
                if cmd[3:5]==['image','inspect']:
                    isold=cmd[5] in (old,oldid);self.assertIn(cmd[5],(old,oldid,new,newid))
                    return json.dumps([{'Id':oldid if isold else newid,'RepoDigests':[old if isold else new],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':'b'*40 if isold else self.rev}}}])
                if 'config' in cmd:
                    v={'image':old,'environment':dict(env)}
                    for i,c in enumerate(cmd):
                        if c=='-f' and cmd[i+1]!=str(root/'compose.json'):
                            delta=json.loads(Path(cmd[i+1]).read_text())['services']['runner']
                            if 'environment' in delta:v['environment'].update(delta['environment'])
                            else:v.update(delta)
                    if bad_delta and cmd.count('-f')>1:v['environment']['SECRET']='unexpected'
                    return json.dumps({'services':{'runner':v}})
                raise AssertionError(cmd)
            def run(cmd,**kwargs):
                commands.append(cmd);self.assertEqual(cmd[-8:],['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','runner'])
                self.assertEqual(cmd.count('-f'),3)
                image_overlay=json.loads(Path(cmd[cmd.index('up')-1]).read_text());self.assertEqual(image_overlay,{'services':{'runner':{'image':new,'pull_policy':'never'}}})
                row.update(Image=newid,Id='6'*64,State={'Running':True,'Health':{'Status':'starting'}})
                row['Config']['Env']=[k+'='+v for k,v in {**env,key:candidate}.items()]
            source=rollout.REMOTE.replace("Path('/var/lib/zoebuild-deploy')",'Path('+repr(str(base))+')').replace('st_uid==0','st_uid=='+str(os.getuid()))
            def remote(mode,baseline):
                ns={};stdout=io.StringIO();admission=Mock();admission.admission_context.return_value=('web',socket.gethostname(),{});admission.admission_prepare_and_pull.return_value=({'fixture':True},{new:newid})
                with patch.dict(sys.modules,{'housekeeper':admission}),patch.object(sys,'argv',['remote',socket.gethostname(),mode,self.rev,json.dumps(targets),json.dumps(baseline),'1',json.dumps(request)]),patch.object(os,'geteuid',return_value=0),patch.object(os,'umask'),patch.dict(os.environ),patch('pwd.getpwnam',return_value=SimpleNamespace(pw_name='zoebuild-exec',pw_uid=1001)),patch.object(subprocess,'check_output',side_effect=output),patch.object(subprocess,'run',side_effect=run),contextlib.redirect_stdout(stdout):
                    try:exec(compile(source,'remote','exec'),ns)
                    except SystemExit as e:self.assertEqual(e.code,0)
                    finally:
                        if 'lock' in ns:ns['lock'].close()
                if mode=='deploy' and 'DIRECT_HOST_IMAGE_REPLACEMENT=PASS' in stdout.getvalue():
                    self.assertEqual([c[0] for c in admission.method_calls],['admission_context','admission_prepare_and_pull','admission_finish'])
                return stdout.getvalue()
            baseline=rollout.parse_baseline(remote('inspect',{}).encode(),targets)
            self.assertFalse(any('up' in cmd for cmd in commands))
            path.write_text(json.dumps({**receipt,'runner_container_id':'0'*64}))
            with self.assertRaisesRegex(RuntimeError,'RENDERER_RECEIPT_BINDING'):remote('deploy',baseline)
            path.write_text(json.dumps(receipt));bad_delta=True
            with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_COMPOSE_DELTA'):remote('deploy',baseline)
            self.assertFalse(any('up' in cmd for cmd in commands));bad_delta=False
            result=remote('deploy',baseline)
            self.assertIn('DIRECT_RENDERER_PIN=PASS IMAGE_ID='+candidate,result)
            self.assertNotIn('not-logged',result)
            self.assertEqual(sum('up' in cmd for cmd in commands),1)
            journals=list((base/'direct-rollouts').glob('*/journal.json'));self.assertEqual(len(journals),1)
            self.assertEqual(set(json.loads(journals[0].read_text())),{'revision','baseline','targets','events'})
            self.assertEqual(json.loads((journals[0].parent/'renderer-transition.json').read_text())['previous'],previous)

    def test_renderer_request_binds_committed_source_and_profile(self):
        profile='{"defaultAction":"SCMP_ACT_ERRNO"}'
        raw=('export const THUMBNAIL_SECCOMP_PROFILE = '+json.dumps(profile)+';\n').encode()
        with patch.object(subprocess,'check_output',side_effect=[b'render source',raw]) as call:
            req=rollout.renderer_request(Path('/repo'),self.rev,'sha256:'+'9'*64)
        self.assertEqual(req['source_sha256'],hashlib.sha256(b'render source').hexdigest())
        self.assertEqual(req['seccomp_sha256'],hashlib.sha256(profile.encode()).hexdigest())
        self.assertTrue(all(c.args[0][:2]==['git','show'] and c.args[0][2].startswith(self.rev+':') for c in call.call_args_list))


class AccountsDirectRolloutTest(unittest.TestCase):
    rev='a'*40
    name='zoeskoul-accounts'
    repo=release.ACCOUNTS_IMAGE
    old=repo+'@sha256:'+'1'*64
    new=repo+'@sha256:'+'2'*64
    oldid='sha256:'+'3'*64
    newid='sha256:'+'4'*64

    def test_source_scope_and_migrations(self):
        base={self.name:{'revision':'b'*40,'image':self.old}}
        receipt={'image':self.new};app=Mock();app.git_migration_inventory.return_value={'initial':'c'*64}
        with patch.object(rollout,'ancestor'),patch.object(rollout,'git',side_effect=['apps/accounts/src/page.tsx\0','']):
            plan=rollout.accounts_plan(Path('/repo'),self.rev,receipt,base,app)
            self.assertEqual(plan['source_paths'],['apps/accounts/src/page.tsx'])
        with patch.object(rollout,'ancestor'),patch.object(rollout,'git',return_value='packages/auth-client/src/index.ts\0'):
            with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_INDEPENDENT_SOURCE_SCOPE'):rollout.accounts_plan(Path('/repo'),self.rev,receipt,base,app)
        app.git_migration_inventory.side_effect=[{'a':'b'},{'a':'c'}]
        with patch.object(rollout,'ancestor'),patch.object(rollout,'git',return_value='apps/accounts/src/page.tsx\0'):
            with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_MIGRATION_INVENTORY_CHANGED'):rollout.accounts_plan(Path('/repo'),self.rev,receipt,base,app)

    def test_exact_operator_plan_approval(self):
        from types import SimpleNamespace
        args=SimpleNamespace(platform_images=False,renderer_image_id=None,accounts_run_id='123',accounts_project='accounts',deploy=False,approve_accounts_plan=None)
        candidate={'image':self.new,'revision':self.rev,'run_id':'123'}
        baseline={self.name:{'container_id':'5'*64,'image':self.old,'revision':'b'*40,'image_id':self.oldid,'compose_sha256':'c'*64}}
        dep=Mock();dep.manifest.return_value={'HOSTS':{'web':['fixture','web']}}
        dep.ssh.return_value=('DIRECT_BASELINE_JSON='+json.dumps(baseline)+'\n').encode()
        app=Mock();app.git_migration_inventory.return_value={'initial':'c'*64}
        def git(root,*args):return 'apps/accounts/src/page.tsx\0' if '--no-renames' in args else ''
        with patch.object(rollout,'git',side_effect=git),patch.object(rollout,'ancestor'),patch.object(release,'confirm_accounts_candidate',return_value=candidate),contextlib.redirect_stdout(io.StringIO()) as stdout:
            rollout.accounts_rollout(Path('/repo'),self.rev,args,dep,app,release)
            sha=next(line.split('=',1)[1] for line in stdout.getvalue().splitlines() if line.startswith('ACCOUNTS_DIRECT_PLAN_SHA='))
            dep.ssh.assert_called_once();args.deploy=True;args.approve_accounts_plan='0'*64
            with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_EXACT_PLAN_APPROVAL_REQUIRED'):rollout.accounts_rollout(Path('/repo'),self.rev,args,dep,app,release)
            self.assertEqual(dep.ssh.call_count,2)
            args.approve_accounts_plan=sha;rollout.accounts_rollout(Path('/repo'),self.rev,args,dep,app,release)
            self.assertEqual(dep.ssh.call_count,4);self.assertEqual(dep.ssh.call_args.kwargs['timeout'],3600)

    def remote_fixture(self, *, drift=False, schema_drift=False, unhealthy=False, staged=False):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as d:
            root=Path(d).resolve();(root/'base').mkdir(mode=0o700);(root/'compose.json').write_text('{}')
            row={'Name':'/'+self.name,'Id':'5'*64,'Image':self.oldid,'Config':{'Image':self.old,'Labels':{'com.docker.compose.project':'accounts','com.docker.compose.service':'accounts','com.docker.compose.project.working_dir':str(root),'com.docker.compose.project.config_files':str(root/'compose.json'),'com.docker.compose.config-hash':'c'*64}},'State':{'Running':True,'Health':{'Status':'healthy'}}}
            targets=[[self.name,'accounts','accounts',self.new,self.repo]];commands=[]
            admission=Mock();admission.admission_context.return_value=('web',socket.gethostname(),{});admission.admission_prepare_and_pull.return_value=({'fixture':True},{self.new:self.newid})
            admission.ACCOUNTS_DIRECT_ENV={'ZOESKOUL_ACCOUNTS_CENTRAL_PROD':'true'}
            admission.stage_reservations.return_value={'accounts':{'reference':self.new}} if staged else {}
            admission.engine.repo_of.side_effect=lambda ref:ref.split('@')[0]
            def health(value,docker):
                if value['State']['Health']['Status']!='healthy':raise RuntimeError('ACCOUNTS_UNHEALTHY_FIXTURE')
            admission.accounts_direct_health.side_effect=health
            schema=Mock(side_effect=['d'*64,('e' if schema_drift else 'd')*64]);app=SimpleNamespace(schema_hash=schema)
            def output(cmd,**kwargs):
                commands.append(cmd)
                if cmd[3:5]==['container','inspect']:return json.dumps([row])
                if cmd[3:5]==['image','inspect']:
                    ref=cmd[5];old=ref in (self.old,self.oldid);return json.dumps([{'Id':self.oldid if old else self.newid,'RepoDigests':[self.old if old else self.new],'Config':{'Labels':{'org.opencontainers.image.revision':'b'*40 if old else self.rev}}}])
                if '--hash' in cmd:return 'accounts '+('d' if drift else 'c')*64+'\n'
                if 'config' in cmd:
                    v={'image':self.old,'container_name':self.name,'environment':dict(admission.ACCOUNTS_DIRECT_ENV)}
                    if cmd.count('-f')==2:v.update(image=self.new,pull_policy='never')
                    return json.dumps({'services':{'accounts':v}})
                raise AssertionError(cmd)
            def run(cmd,**kwargs):
                commands.append(cmd)
                self.assertEqual(cmd[-11:],['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','240','accounts'])
                row.update(Image=self.newid,Id='6'*64,State={'Running':True,'Health':{'Status':'unhealthy' if unhealthy else 'healthy'}})
            source=rollout.REMOTE.replace("Path('/var/lib/zoebuild-deploy')",'Path('+repr(str(root/'base'))+')').replace('st_uid==0','st_uid=='+str(os.getuid()))
            def remote(mode,baseline):
                ns={};stdout=io.StringIO()
                with patch.dict(sys.modules,{'housekeeper':admission,'application_update':app}),patch.object(sys,'path',list(sys.path)),patch.object(sys,'argv',['remote',socket.gethostname(),mode,self.rev,json.dumps(targets),json.dumps(baseline),'accounts','{}']),patch.object(os,'geteuid',return_value=0),patch.object(os,'umask'),patch.dict(os.environ),patch.object(subprocess,'check_output',side_effect=output),patch.object(subprocess,'run',side_effect=run),contextlib.redirect_stdout(stdout):
                    try:exec(compile(source,'remote','exec'),ns)
                    except SystemExit as e:self.assertEqual(e.code,0)
                    finally:
                        if 'lock' in ns:ns['lock'].close()
                return stdout.getvalue()
            if drift or staged:
                with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_(COMPOSE_BASELINE_HASH|STAGED_RECOVERY_REQUIRED)'):remote('inspect',{})
                admission.admission_prepare_and_pull.assert_not_called();return
            baseline=rollout.parse_baseline(remote('inspect',{}).encode(),targets)
            if schema_drift or unhealthy:
                with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_(IMAGE_SCHEMA_CHANGED|UNHEALTHY_FIXTURE)'):remote('deploy',baseline)
                admission.admission_finish.assert_not_called()
                self.assertEqual(sum('up' in c for c in commands),0 if schema_drift else 1);return
            result=remote('deploy',baseline)
            self.assertIn('ACCOUNTS_CENTRAL_PROBE_PASS',result);admission.admission_finish.assert_called_once()
            self.assertEqual(sum('up' in c for c in commands),1);self.assertEqual(schema.call_count,2)

    def test_actual_remote_accounts_replacement(self):self.remote_fixture()
    def test_actual_remote_refuses_compose_drift(self):self.remote_fixture(drift=True)
    def test_actual_remote_refuses_schema_drift(self):self.remote_fixture(schema_drift=True)
    def test_actual_remote_refuses_failed_health_handoff(self):self.remote_fixture(unhealthy=True)
    def test_actual_remote_refuses_existing_stage(self):self.remote_fixture(staged=True)


if __name__ == '__main__':
    unittest.main()
