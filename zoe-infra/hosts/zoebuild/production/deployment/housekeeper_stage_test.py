"""Offline shared-controller admission integration tests (no Docker or SSH)."""
import contextlib
import fcntl
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import checks
import deploy

REPO='ghcr.io/jhector1/zoeskoul-web'
REF=REPO+'@sha256:'+'1'*64
IMAGE={'Id':'sha256:'+'2'*64,'RepoDigests':[REF], 'Os':'linux','Architecture':'amd64',
       'Config':{'Labels':{'org.opencontainers.image.revision':'a'*40}}}
MISSING=subprocess.CalledProcessError(1,'inspect')


class SharedAdmissionTests(unittest.TestCase):
    def stage_context(self, gate, inspect):
        stack=contextlib.ExitStack()
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        stack.enter_context(patch.object(checks,'IMAGES',{'shared_web':REF,'runtime':REF},create=True))
        stack.enter_context(patch.object(checks,'SHA','a'*40,create=True))
        stack.enter_context(patch.object(checks,'host_housekeeper',return_value=gate))
        stack.enter_context(patch.object(checks,'inspect',side_effect=inspect))
        stack.enter_context(patch.object(checks,'out',return_value='/fake/docker'))
        stack.enter_context(patch.object(checks.shutil,'disk_usage',return_value=Mock(free=10*1024**3)))
        pull=stack.enter_context(patch.object(checks.subprocess,'run'))
        return stack,pull

    def gate(self):
        h=Mock();h.engine.BASE=Path('/fixture');h.admission_context.return_value=('web','host',{'mode':'enforce'})
        h.stage_pull_guard.return_value={'projection':'fixture'}
        return h

    def test_rootful_stage_calls_canonical_guard_before_pull_and_verifies_after(self):
        h=self.gate();stack,pull=self.stage_context(h,[MISSING,IMAGE])
        def perform(*args,**kw):
            h.stage_pull_guard.assert_called_once_with(h.engine.BASE,'web','host',{'mode':'enforce'},'shared_web',REF,checks.D)
            h.stage_pull_verify.assert_not_called()
        with stack:
            pull.side_effect=perform
            checks.stage(checks.D,'shared_web')
            self.assertEqual(pull.call_args.args[0],checks.D+['pull','--platform','linux/amd64',REF])
            h.stage_pull_verify.assert_called_once_with({'projection':'fixture'},checks.D)

    def test_guard_refusal_prevents_pull(self):
        h=self.gate();h.stage_pull_guard.side_effect=RuntimeError('HOUSEKEEPER_STAGE_DURABLE_ADAPTER_REQUIRED')
        stack,pull=self.stage_context(h,[MISSING])
        with stack,self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DURABLE_ADAPTER_REQUIRED'):
            checks.stage(checks.D,'shared_web')
        pull.assert_not_called();h.stage_pull_verify.assert_not_called()

    def test_already_local_rootful_revalidated_and_rootless_unchanged(self):
        h=self.gate();stack,pull=self.stage_context(h,[IMAGE])
        with stack:checks.stage(checks.D,'shared_web')
        pull.assert_not_called();h.stage_pull_guard.assert_called_once();h.stage_pull_verify.assert_called_once()
        h=self.gate();stack,pull=self.stage_context(h,[MISSING,IMAGE])
        rootless=['/usr/bin/docker','--host','unix:///run/user/1001/docker.sock']
        with stack:checks.stage(rootless,'runtime')
        pull.assert_called_once();h.stage_pull_guard.assert_not_called();h.stage_pull_verify.assert_not_called()

    def test_already_local_rootful_cannot_bypass_failed_guard(self):
        h=self.gate();h.stage_pull_guard.side_effect=RuntimeError('HOUSEKEEPER_STAGE_RECOVERY_REQUIRED')
        stack,pull=self.stage_context(h,[IMAGE])
        with stack,self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
            checks.stage(checks.D,'shared_web')
        pull.assert_not_called();h.stage_pull_verify.assert_not_called()

    def test_native_preflight_uses_host_gate_and_propagates_refusal(self):
        h=self.gate();doc={'role':'web','component_selected':True}
        with patch.object(checks,'host_housekeeper',return_value=h):
            checks.verify_routine_stage_admission('web',doc)
            h.verify_routine_stage_admission.assert_called_once_with(h.engine.BASE,'web','host',{'mode':'enforce'},doc,checks.D)
            h.verify_routine_stage_admission.side_effect=RuntimeError('HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION')
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION'):
                checks.verify_routine_stage_admission('web',doc)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_SCOPE'):
                checks.verify_routine_stage_admission('infra',doc)

    def test_existing_native_transaction_contracts_offline(self):
        import application_update_activation as native
        # The packaged-controller fixtures use temporary roots and mock host
        # operations. Supply the installed-host loader only inside this test;
        # never require or install production code on the development machine.
        h=self.gate();h.engine.pending_release_admission.return_value=None
        with patch.object(checks,'host_housekeeper',return_value=h):
            native.routine_selftest()
            native.routine_transaction_selftest()
            native.routine_infra_transaction_selftest()
            native.routine_web_rollback_selftest()

    def test_native_rollback_peer_proof_reuses_read_only_rpc(self):
        import application_update_activation as native
        d=Path('/fixture');m={'HOSTS':{'infra':['127.0.0.2','fixture-infra']}};cfg={};pins={};scope={'run_id':'a'*64};doc={'fixture':True}
        v={'status':'rolled-back','finished':'fixture','events':[{'event':'rollback-health-passed',
             'details':{'migrations_applied':0,'images_removed':False,'customer_acceptance':False}}]}
        co=Mock();co.unit_active.return_value=False
        response={'scope':scope,'nonce':'b'*64,'status':'new','active':False,'phase_ready':True}
        def call():return native.routine_recovery_peer_proof(d,m,cfg,pins,'web',scope,doc)
        with patch.object(native,'routine_modules',return_value=(Mock(),Mock(),co)), \
             patch.object(native,'routine_require_approval'),patch.object(native,'routine_assert_no_other'), \
             patch.object(native,'routine_state',return_value=v),patch.object(native,'routine_rpc',return_value=response) as rpc, \
             patch.object(native,'routine_save') as save,patch.object(native,'routine_submit') as submit:
            out=call();rpc.assert_called_once_with(d,m,scope);self.assertFalse(out['mutation_authorized'])
            self.assertEqual(out['prepared_sha256'],native.sha(native.canonical(doc)))
            self.assertEqual(out['journal_sha256'],native.sha(native.canonical(v)))
            rpc.return_value=dict(response,status='rolled-back',phase_ready=False);self.assertEqual(call()['peer_status'],'rolled-back')
            for bad in (dict(response,active=True),dict(response,status='opened'),dict(response,phase_ready=False),dict(response,nonce='wrong'),dict(response,scope={})):
                rpc.return_value=bad
                with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_NOT_QUALIFIED'):call()
            co.unit_active.return_value=True
            with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_ACTIVE'):call()
            save.assert_not_called();submit.assert_not_called()

    def test_peer_fence_endpoint_exact_scope_and_untouched_runner(self):
        import application_update_activation as native
        d=Path('/fixture');scope={'run_id':'a'*64};m={'HOSTS':{'infra':['127.0.0.2','fixture-infra']}}
        gate=self.gate();gate.admission_context.return_value=('infra','fixture-infra',{'mode':'enforce'})
        gate.collect.return_value={'execution_blocked':False}
        co=Mock();co.unit_active.return_value=False;engine=Mock(BASE=Path('/fixture'))
        doc={'component_selected':False};v={'status':'new','events':[]};fence='e'*64
        q=native.routine_request(scope,'b'*64,'routine-recovery-fence',fence)
        def transition(base,host,s,fence_id,action,verify):
            self.assertEqual((base,host,s,fence_id,action),(engine.BASE,'fixture-infra',scope,fence,'fence'))
            verify();return {'state':'fenced'}
        gate.peer_fence_transition.side_effect=transition
        def call(request=q):return native.routine_recovery_fence_endpoint(d,m,{},{},'infra',scope,doc,request,gate)
        with patch.object(native,'routine_modules',return_value=(engine,Mock(),co)),patch.object(native,'routine_require_approval'),patch.object(native,'routine_assert_no_other'),patch.object(native,'routine_state',return_value=v),patch.object(native,'routine_infra_proof',return_value=('new',False,True)) as proof:
            self.assertEqual(call(),{'state':'fenced','nonce':'b'*64})
            doc['component_selected']=True
            with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_SELECTED'):call()
            doc['component_selected']=False
            gate.collect.return_value={'execution_blocked':True}
            with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_INDEPENDENT_OPERATION'):call()
            gate.collect.return_value={'execution_blocked':False}
            proof.return_value=('new',True,True)
            with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_NOT_QUALIFIED'):call()
            for bad in (dict(q,phase='wrong'),dict(q,scope={}),dict(q,nonce='wrong'),dict(q,operation='execute')):
                with self.assertRaises(RuntimeError):call(bad)

    def test_peer_fence_rpc_binds_nonce_scope_and_fence(self):
        import application_update_activation as native,coordinator_peer
        d=Path('/fixture');scope={'run_id':'a'*64};m={'HOSTS':{'infra':['127.0.0.2','fixture-infra']}};fence='e'*64;nonce='b'*64
        expected={'schema':1,'scope':scope,'peer_host':'fixture-infra','fence_id':fence,'state':'fenced','mutation_authorized':False}
        response=dict(expected,nonce=nonce)
        def transport(s,directory,request,validate,**kwargs):
            self.assertEqual(request(s,nonce),native.routine_request(scope,nonce,'routine-recovery-fence',fence));validate(response,s,m,nonce)
        with patch.object(coordinator_peer,'check_transport',side_effect=transport):
            self.assertEqual(native.routine_rpc(d,m,scope,'routine-recovery-fence',fence),expected)
            for key,bad in [('nonce','wrong'),('fence_id','a'*64),('peer_host','other'),('mutation_authorized',True),('state','released')]:
                saved=response[key];response[key]=bad
                with self.assertRaisesRegex(RuntimeError,'ROUTINE_RECOVERY_PEER_FENCE_RESPONSE'):native.routine_rpc(d,m,scope,'routine-recovery-fence',fence)
                response[key]=saved

    def test_pending_reservation_fences_shared_lock_and_releases_fd(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp).resolve();path=base/'deployment.lock';h=self.gate()
            with patch.object(deploy,'BASE',base),patch.object(checks,'host_housekeeper',return_value=h):
                h.engine.pending_release_admission.return_value={'reservation':'pending'}
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED'):deploy.lock(path)
                # Failed admission must not leak the flock.
                h.engine.pending_release_admission.return_value=None
                fd=deploy.lock(path)
                try:
                    h.engine.pending_release_admission.assert_called_with(base)
                    with self.assertRaisesRegex(RuntimeError,'HOST_DEPLOYMENT_ALREADY_RUNNING'):deploy.lock(path)
                finally:os.close(fd)
                h.engine.pending_release_admission.side_effect=RuntimeError('RETENTION_ADMISSION_RECEIPT_INVALID')
                with self.assertRaisesRegex(RuntimeError,'RETENTION_ADMISSION_RECEIPT_INVALID'):deploy.lock(path)
                # An unrelated lock is not a deployment admission path.
                fd=deploy.lock(base/'rehearsal-submission.lock');os.close(fd)
                h.engine.pending_release_admission.side_effect=None
                fd=deploy.lock(path);os.close(fd)


if __name__=='__main__':unittest.main(verbosity=2)
