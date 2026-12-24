"""Renderer deployment pin regression tests; no Docker, SSH or host writes."""
import copy
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import activation as a
import application_update as app
import cutover_operations as ops
import runner_admission as admission

REF='ghcr.io/jhector1/zoeskoul-zoebuild-thumbnail-renderer@sha256:'+'a'*64
ID='sha256:'+'b'*64
OLD='sha256:'+'c'*64
RUNNER='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'d'*64
APP='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'e'*64
POLICY={'renderer_image':{'image':REF,'image_id':ID}}
IMAGE={'Id':ID,'RepoDigests':[REF],'Os':'linux','Architecture':'amd64'}

class RendererPolicyTests(unittest.TestCase):
    def test_exact_pair_and_runner_only_environment(self):
        self.assertEqual(a.runtime_policy(POLICY),POLICY)
        self.assertEqual(a.runtime_environment(POLICY,'runner'),{a.RENDERER_ENV:ID})
        for name in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority','zoebuild-ingress-signer','web'):
            self.assertEqual(a.runtime_environment(POLICY,name),{})
        self.assertEqual(a.preview_runner_environment(None),{})

    def test_reject_mutable_or_wrong_image_identity(self):
        for bad in ({'image':REF.split('@')[0]+':latest','image_id':ID},
                    {'image':REF.replace('thumbnail-renderer','runner'),'image_id':ID},
                    {'image':REF,'image_id':REF.split('@')[1]},
                    {'image':REF,'image_id':ID,'extra':True}, {'image':REF}, True):
            with self.subTest(bad=bad), self.assertRaisesRegex(RuntimeError,'UPDATE_RENDERER_IMAGE_PIN'):
                a.runtime_policy({'renderer_image':bad})

    def test_app_only_policy_does_not_reapply_renderer(self):
        import release_prepare as prepare
        from release_prepare_test import POLICY as PRIOR
        prior={**copy.deepcopy(PRIOR),**POLICY}
        self.assertNotIn('renderer_image',prepare.application_policy(prior))
        self.assertEqual(prior['renderer_image'],POLICY['renderer_image'])

    def test_requires_runner_replacement(self):
        with self.assertRaisesRegex(RuntimeError,'REQUIRES_RUNNER_REPLACEMENT'):
            app.stage_arguments('f'*40,APP,None,policy=POLICY)
        self.assertEqual(app.stage_arguments('f'*40,APP,RUNNER,policy=POLICY)['runtime_policy'],POLICY)

    def test_local_registry_and_image_id_lookup(self):
        c=Mock();c.inspect.return_value=IMAGE
        with patch.object(a,'rootless',return_value=(SimpleNamespace(pw_uid=1001),['rootless'])) as root:
            a.verify_renderer_available(c,POLICY)
        root.assert_called_once_with(c,'zoebuild-exec')
        self.assertEqual([x.args for x in c.inspect.call_args_list],[(['rootless'],'image',REF),(['rootless'],'image',ID)])

    def test_reject_local_image_drift_and_wrong_executor(self):
        c=Mock()
        with patch.object(a,'rootless',return_value=(SimpleNamespace(pw_uid=1001),['rootless'])):
            for bad in (dict(IMAGE,Id=OLD),dict(IMAGE,RepoDigests=[]),dict(IMAGE,Architecture='arm64'),dict(IMAGE,Os='windows')):
                c.inspect.side_effect=None;c.inspect.return_value=bad
                with self.assertRaisesRegex(RuntimeError,'LOCAL_IMAGE_IDENTITY'):a.verify_renderer_available(c,POLICY)
            c.inspect.side_effect=[IMAGE,dict(IMAGE,Id=OLD)]
            with self.assertRaisesRegex(RuntimeError,'LOCAL_IMAGE_IDENTITY'):a.verify_renderer_available(c,POLICY)
        with patch.object(a,'rootless',return_value=(SimpleNamespace(pw_uid=1002),['other'])):
            with self.assertRaisesRegex(RuntimeError,'EXECUTOR_UID'):a.verify_renderer_available(c,POLICY)

    def test_containerd_manifest_identity_and_exact_execution_pin(self):
        digest=REF.split('@')[1]
        policy={'renderer_image':{'image':REF,'image_id':digest,'config_id':ID}}
        descriptor={'digest':digest,'mediaType':'application/vnd.oci.image.manifest.v1+json','size':1439}
        image=dict(IMAGE,Id=digest,Descriptor=descriptor)
        self.assertEqual(a.runtime_policy(policy),policy)
        self.assertEqual(a.runtime_environment(policy,'runner'),{a.RENDERER_ENV:digest})
        c=Mock();c.inspect.return_value=image
        with patch.object(a,'rootless',return_value=(SimpleNamespace(pw_uid=1001),['rootless'])):
            a.verify_renderer_available(c,policy)
            self.assertEqual([x.args for x in c.inspect.call_args_list],[(['rootless'],'image',REF),(['rootless'],'image',digest)])
            for bad in (None,dict(descriptor,digest=OLD),dict(descriptor,mediaType='application/vnd.oci.image.index.v1+json'),dict(descriptor,size=0)):
                c.inspect.side_effect=[image,dict(image,Descriptor=bad)]
                with self.assertRaisesRegex(RuntimeError,'LOCAL_MANIFEST_DESCRIPTOR'):a.verify_renderer_available(c,policy)
            c.inspect.side_effect=[image,dict(image,RepoDigests=[])]
            with self.assertRaisesRegex(RuntimeError,'LOCAL_IMAGE_IDENTITY'):a.verify_renderer_available(c,policy)
        for bad in (dict(policy['renderer_image'],config_id=digest),dict(policy['renderer_image'],image_id=ID),dict(policy['renderer_image'],config_id=None)):
            with self.assertRaisesRegex(RuntimeError,'UPDATE_RENDERER_IMAGE_PIN'):a.runtime_policy({'renderer_image':bad})

    def test_original_renderer_for_rollback(self):
        row={'Config':{'Env':['RUNNER_EXECUTION_POOL=zoebuild',a.RENDERER_ENV+'='+OLD]}}
        c=Mock();c.inspect.return_value=dict(IMAGE,Id=OLD)
        with patch.object(a,'rootless',return_value=(SimpleNamespace(pw_uid=1001),['rootless'])):
            a.verify_retained_renderer(c,POLICY,row)
            c.inspect.assert_called_once_with(['rootless'],'image',OLD)
            c.inspect.return_value=IMAGE
            with self.assertRaisesRegex(RuntimeError,'ROLLBACK_IMAGE_IDENTITY'):a.verify_retained_renderer(c,POLICY,row)
            row['Config']['Env'].append(a.RENDERER_ENV+'='+OLD)
            with self.assertRaisesRegex(RuntimeError,'ROLLBACK_PIN'):a.verify_retained_renderer(c,POLICY,row)

    def test_live_env_rejects_duplicate_or_wrong_pool(self):
        env=['RUNNER_EXECUTION_POOL=zoebuild',a.RENDERER_ENV+'='+ID]
        a.verify_preview_runner_live({'Config':{'Env':env}},POLICY)
        for bad in (env+[env[1]],env[:1],['RUNNER_EXECUTION_POOL=zoelearning',env[1]]):
            with self.assertRaises(RuntimeError):a.verify_preview_runner_live({'Config':{'Env':bad}},POLICY)

    def test_overlay_and_admission_exact_scope(self):
        svc={'name':admission.NAME,'project':'zoebuild-runner','service':'runner','candidate_image':RUNNER,
             'overlays':{'candidate':a.preview_runner_overlay(RUNNER,POLICY)}}
        base={'services':{'runner':{'image':'old','environment':{'RUNNER_EXECUTION_POOL':'zoebuild',a.RENDERER_ENV:OLD,'OTHER':'retained'},'volumes':[]},'other':{'image':'unchanged'}}}
        resolved=copy.deepcopy(base);resolved['services']['runner'].update(image=RUNNER,pull_policy='never')
        resolved['services']['runner']['environment'][a.RENDERER_ENV]=ID
        a.check_preview_runner_overlay(base,resolved,RUNNER,POLICY)
        resolved['services']['runner']['volumes']=[admission.mount()]
        admission.check_resolved(base,resolved,svc,policy=POLICY)
        with self.assertRaises(RuntimeError):admission.overlay(svc)
        wrong=copy.deepcopy(svc);wrong['overlays']['candidate']['services']['runner']['environment'][a.RENDERER_ENV]=OLD
        with self.assertRaisesRegex(RuntimeError,'RENDERER_OVERLAY'):admission.overlay(wrong,policy=POLICY)
        bad=copy.deepcopy(resolved);bad['services']['other']['image']='changed'
        with self.assertRaises(RuntimeError):admission.check_resolved(base,bad,svc,policy=POLICY)

    def test_cutover_checks_rootless_renderer_before_use(self):
        svc={'name':admission.NAME,'service':'runner','candidate_image':RUNNER,'candidate_image_id':ID,
             'rollback_image':RUNNER,'old_image_id':OLD,
             'overlays':{'candidate':a.preview_runner_overlay(RUNNER,POLICY),'rollback':a.overlay('runner',RUNNER)}}
        plan={'services':[svc],'release':{'runtime_policy':POLICY}}
        c=Mock();c.inspect.return_value={'Id':ID,'RepoDigests':[RUNNER]};c.valid_image.return_value=True
        with patch.object(a,'verify_renderer_available') as verify:
            self.assertEqual(ops.exact_service(c,plan,svc,'candidate'),(ID,RUNNER))
            verify.assert_called_once_with(c,POLICY)
            verify.side_effect=RuntimeError('UPDATE_RENDERER_LOCAL_IMAGE_IDENTITY')
            with self.assertRaisesRegex(RuntimeError,'LOCAL_IMAGE_IDENTITY'):ops.exact_service(c,plan,svc,'candidate')

if __name__=='__main__':unittest.main()
