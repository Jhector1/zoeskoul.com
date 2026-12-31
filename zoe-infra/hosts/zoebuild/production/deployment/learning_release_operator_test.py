"""Offline source/CI/approval and actual owning-controller integration."""
import contextlib
import io
import json
from pathlib import Path
import shlex
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import learning_release_operator as op
import learning_release as lr
import release_operator_common as common
import payment_release_operator as payment_op
import deploy
import learning_release_test as fixtures
from learning_release_test import h, e

REV='a'*40;OLD='b'*40;PIN=op.REPO+'@sha256:'+'c'*64


def logs(pin=PIN):
    return ('runner\t'+op.release.RUNNER_DISK_STEP+'\t2026-12-31T01:02:03.123Z LINUX_DISK_ACCOUNTING=11/11_PASS\n'
            +'runner\t'+op.release.RUNNER_PUBLISH_STEP+'\t2026-12-31T01:02:04.123Z sha-'+REV+': digest: '+pin.split('@')[1]+' size: 2345\n').encode()


class ProvenanceTest(unittest.TestCase):
    def test_exact_tested_push(self):
        self.assertEqual(op.published_digest(logs(),REV),PIN)
        for raw in (logs()*2,logs().replace(b'runner\t',b'other\t'),logs().replace(b'11/11_PASS',b'10/11_PASS'),logs().replace(b'sha-'+REV.encode(),b'sha-'+OLD.encode()),logs().replace(b' digest:',b' reported:')):
            with self.assertRaisesRegex(RuntimeError,'LEARNING_CI_PUBLICATION_EVIDENCE'):op.published_digest(raw,REV)

    def test_exact_runner_only_job_topology_and_registry(self):
        c=Mock();wf={'id':1,'path':'.github/workflows/'+op.WORKFLOW};run=dict(id=2,workflow_id=1,path=wf['path'],head_sha=REV,head_branch='main',event='workflow_dispatch',status='completed',conclusion='success',run_attempt=3)
        def job(name,i,conclusion,steps):return dict(name=name,id=i,run_id=2,head_sha=REV,status='completed',conclusion=conclusion,steps=[dict(name=s,status='completed',conclusion='success') for s in steps])
        jobs=[job('selection',3,'success',('Validate image selection',)),job('images',4,'skipped',()),job('runner',5,'success',('Verify committed source','Build Runner once for Linux acceptance',op.release.RUNNER_DISK_STEP,op.release.RUNNER_PUBLISH_STEP)),job('hosted-runtime',6,'skipped',())]
        c.gh.return_value=logs();registry='sha256:'+'c'*64
        def api(args,**kw):
            if args[0]=='docker':return ('Digest: '+registry+'\n').encode()
            path=args[4];return json.dumps(wf if '/workflows/' in path else [{'jobs':jobs}] if '/jobs?' in path else run).encode()
        c.run.side_effect=api
        result=op.confirm_candidate(c,REV,'2');self.assertEqual(result['image'],PIN);self.assertEqual(result['build']['run_attempt'],3);self.assertFalse(result['activation_authorized'])
        jobs[3]['name']=op.release.HOSTED_RUNTIME_JOB
        self.assertEqual(op.confirm_candidate(c,REV,'2'),result)
        jobs[1]['conclusion']='success'
        with self.assertRaisesRegex(RuntimeError,'LEARNING_CI_JOB_SCOPE'):op.confirm_candidate(c,REV,'2')
        jobs[1]['conclusion']='skipped';jobs[2]['steps'][2]['conclusion']='skipped'
        with self.assertRaisesRegex(RuntimeError,'LEARNING_CI_STEP_SCOPE'):op.confirm_candidate(c,REV,'2')
        jobs[2]['steps'][2]['conclusion']='success';run['head_branch']='staging'
        with self.assertRaisesRegex(RuntimeError,'LEARNING_CI_RUN_SCOPE'):op.confirm_candidate(c,REV,'2')
        run['head_branch']='main';registry='sha256:'+'d'*64
        with self.assertRaisesRegex(RuntimeError,'LEARNING_CI_REGISTRY_DRIFT'):op.confirm_candidate(c,REV,'2')

    def test_source_review_refuses_shared_schema_workflow_and_topology_changes(self):
        c=Mock();plan={'baseline':{op.NAME:{'revision':OLD}}};paths={'apps/runner/src/app.ts',str(op.DEPLOYMENT/'learning_release_operator.py')};c.paths.return_value=paths
        self.assertEqual(op.source_review(c,REV,plan),{'previous_revision':OLD,'source_paths':['apps/runner/src/app.ts']})
        c.run.assert_called_once_with(['git','merge-base','--is-ancestor',OLD,REV])
        for path in ('packages/db/prisma/schema.prisma','pnpm-lock.yaml','.github/workflows/'+op.WORKFLOW,'zoe-infra/hosts/runner/zoeskoul-learning/compose.yml','apps/web/src/lib/auth.ts'):
            c.paths.return_value=paths|{path}
            with self.assertRaisesRegex(RuntimeError,'LEARNING_INDEPENDENT_SOURCE_SCOPE'):op.source_review(c,REV,plan)
        c.paths.return_value=op.OPERATOR_PATHS
        with self.assertRaisesRegex(RuntimeError,'LEARNING_INDEPENDENT_SOURCE_SCOPE'):op.source_review(c,REV,plan)

    def test_shared_transport_only_exact_product_host(self):
        m={'HOSTS':{'infra':['ip','fixture-infra'],'web':['ip','fixture-web']}};ssh=Mock();d=Mock(ssh=ssh)
        for module,role in ((op,'infra'),(payment_op,'web')):
            module.send(d,m,'plan',{'code':{}});args,kw=ssh.call_args
            self.assertEqual(args[1],role);self.assertTrue(kw['sealed']);self.assertTrue(kw['capture']);self.assertEqual(shlex.split(args[2])[-3:],['fixture-'+role,'plan','{"code":{}}'])
            compile(shlex.split(args[2])[5],'<remote>','exec')
        with self.assertRaises(RuntimeError):common.remote_source('foreign','LEARNING')
        with self.assertRaises(RuntimeError):op.parse_result(b'X=1\nX=2\n','X=')


class HostTest(unittest.TestCase):
    def setUp(self):
        self.stack=contextlib.ExitStack();self.addCleanup(self.stack.close);self.pins={'learning':'pins'};self.config={'role':'infra','host':'fixture'}
        self.plan=dict(revision=REV,targets=[[op.NAME,lr.PROJECT,'runner',PIN,op.REPO]],baseline={op.NAME:{'container_id':'1'*64,'revision':OLD}},config_sha256=e.digest(self.config),projection={'slots':['old','new']})
        self.receipt=dict(revision=REV,image=PIN,activation_authorized=False,build={'run_id':'2'});self.env=dict(schema=1,host='fixture',code=self.pins,build=self.receipt,source={},plan=self.plan,plan_sha256=op.digest(self.plan))
        self.stack.enter_context(patch.object(op,'code_pins_installed',return_value=self.pins));self.stack.enter_context(patch.object(e,'acquire_deployment_lock',return_value=123));self.close=self.stack.enter_context(patch.object(op.os,'close'))
        self.context=self.stack.enter_context(patch.object(h,'admission_context',return_value=('infra','fixture',self.config)))
        self.review=self.stack.enter_context(patch.object(lr,'review_plan',return_value=self.plan));self.activate=self.stack.enter_context(patch.object(lr,'activate_locked',return_value='complete'))
    def execute(self,approval=None):
        with contextlib.redirect_stdout(io.StringIO()) as f:op.host_entry('fixture','execute',dict(code=self.pins,envelope=self.env,approval=approval or op.digest(self.env)))
        return f.getvalue()
    def test_plan_no_activation(self):
        with contextlib.redirect_stdout(io.StringIO()) as f:op.host_entry('fixture','plan',dict(code=self.pins,revision=REV,reference=PIN))
        self.assertEqual(json.loads(f.getvalue().split('=',1)[1]),self.plan);self.activate.assert_not_called();self.close.assert_called_once_with(123)
    def test_execute_exact_approval_scope_and_lock(self):
        with self.assertRaisesRegex(RuntimeError,'LEARNING_EXACT_PLAN_APPROVAL_REQUIRED'):self.execute('f'*64)
        self.plan['targets'][0][0]=lr.OTHER;self.env['plan_sha256']=op.digest(self.plan)
        with self.assertRaisesRegex(RuntimeError,'LEARNING_HOST_PLAN_SCOPE'):self.execute()
        self.plan['targets'][0][0]=lr.NAME;self.env['plan_sha256']=op.digest(self.plan)
        self.assertIn('LEARNING_RELEASE_OUTCOME=complete',self.execute());self.activate.assert_called_once_with(h,e.BASE,'infra','fixture',self.config,self.plan,self.env['plan_sha256'],e.D)
    def test_retry_passes_original_plan_not_fresh_review(self):
        self.activate.return_value='historical-complete';self.assertIn('historical-complete',self.execute());self.review.assert_not_called()
        self.config['drift']=True
        with self.assertRaisesRegex(RuntimeError,'LEARNING_RELEASE_CONFIG_DRIFT'):self.execute()
        self.activate.assert_called_once()
    def test_wrong_role_or_code_never_mutates(self):
        self.context.return_value=('web','fixture',self.config)
        with self.assertRaisesRegex(RuntimeError,'LEARNING_HOST_SCOPE'):self.execute()
        with patch.object(op,'code_pins_installed',return_value={}):
            with self.assertRaisesRegex(RuntimeError,'LEARNING_HOST_CODE_DRIFT'):self.execute()
        self.activate.assert_not_called()


class OwningWriterTest(unittest.TestCase):
    def test_read_only_review_builds_actual_admission_projection(self):
        f=fixtures.LearningActivationTest('test_actual_reservation_replacement_and_historical_retry');f.setUp();self.addCleanup(f.doCleanups)
        row=f.f.rows[lr.NAME];plan=f.plan;before={'services':{'runner':{'image':f.baseline[lr.NAME]['image']}}}
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(lr,'observe',return_value=(row,plan['scope'],plan['daemon'],plan['retained'])))
            s.enter_context(patch.object(lr.checks,'inspect',return_value=f.f.images[0]))
            s.enter_context(patch.object(lr,'compose_review',return_value=([],before,'c'*64,'d'*64)))
            reviewed=lr.review_plan(h,f.f.base,'infra',f.host,f.f.config,plan['revision'],f.ref,e.D)
            self.assertEqual(reviewed['projection'],plan['projection']);self.assertEqual(reviewed['baseline'],plan['baseline']);self.assertEqual(reviewed['compose_render_sha256'],e.digest(before))
            self.assertIsNone(e.pending_release_admission(f.f.base));f.remove.assert_not_called();f.runner.assert_not_called()

    def test_host_entry_real_reservation_and_lost_reply_resume(self):
        f=fixtures.LearningActivationTest('test_actual_reservation_replacement_and_historical_retry');f.setUp();self.addCleanup(f.doCleanups)
        pins={'fixture':'pins'};plan=f.plan
        envelope=dict(schema=1,host=f.host,code=pins,build=dict(revision=plan['revision'],image=f.ref,activation_authorized=False),source={},plan=plan,plan_sha256=f.approval)
        req=dict(code=pins,envelope=envelope,approval=op.digest(envelope));f.lost=True
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(op,'code_pins_installed',return_value=pins));s.enter_context(patch.object(e,'BASE',f.f.base));s.enter_context(patch.object(h,'admission_context',return_value=('infra',f.host,f.f.config)))
            from types import SimpleNamespace
            real_fstat=e.os.fstat
            def root_lock_stat(fd):
                st=real_fstat(fd)
                lock=(f.f.base/'deployment.lock').stat()
                if (st.st_dev,st.st_ino)==(lock.st_dev,lock.st_ino):
                    return SimpleNamespace(st_mode=st.st_mode,st_uid=0)
                return st
            s.enter_context(patch.object(e.os,'fstat',side_effect=root_lock_stat))
            s.enter_context(contextlib.redirect_stdout(io.StringIO()))
            with self.assertRaisesRegex(OSError,'lost Compose reply'):op.host_entry(f.host,'execute',req)
            self.assertEqual(f.state,'closed');self.assertIsNotNone(e.pending_release_admission(f.f.base));self.assertEqual(len(f.replacements),1)
            op.host_entry(f.host,'execute',req)
            self.assertEqual(f.state,'open');self.assertIsNone(e.pending_release_admission(f.f.base));self.assertEqual(len(f.replacements),1)
            op.host_entry(f.host,'execute',req);self.assertEqual(len(f.replacements),1)


class CliTest(unittest.TestCase):
    def test_plan_and_execute_reverify_source_and_ci(self):
        with tempfile.TemporaryDirectory() as td,contextlib.ExitStack() as s:
            root=Path(td).resolve();path=root/'plan.json';c=Mock();c.root=root;c.git.side_effect=lambda *a:{('rev-parse','--show-toplevel'):str(root),('branch','--show-current'):'main',('status','--porcelain'):'',('rev-parse','HEAD'):REV}[a]
            plan=dict(revision=REV,targets=[[op.NAME,lr.PROJECT,'runner',PIN,op.REPO]],baseline={op.NAME:{'revision':OLD}},config_sha256='e'*64,projection={});receipt=dict(revision=REV,image=PIN,activation_authorized=False,build={'run_id':'2'});proof={'previous_revision':OLD,'source_paths':['apps/runner/src/app.ts']};pins={'code':'hash'}
            for obj,name,value in [(op.release,'Commands',c),(op.release,'check_origin',None),(op.release,'remote_head',REV),(op,'code_pins',pins),(deploy,'manifest',{'HOSTS':{'infra':['ip','fixture']}}),(op,'source_review',proof)]:s.enter_context(patch.object(obj,name,return_value=value))
            confirm=s.enter_context(patch.object(op,'confirm_candidate',return_value=receipt));send=s.enter_context(patch.object(op,'send',return_value=('LEARNING_RELEASE_PLAN_JSON='+json.dumps(plan)+'\n').encode()))
            s.enter_context(contextlib.redirect_stdout(io.StringIO()))
            def call(*args):
                with patch.object(sys,'argv',['operator',*args,'--plan-file',str(path),'--repo',str(root)]):op.main()
            call('plan','--build-run-id','2');env=json.loads(path.read_bytes());approval=op.digest(env);self.assertEqual(env['plan'],plan);self.assertEqual(path.stat().st_mode&0o777,0o600)
            with self.assertRaisesRegex(RuntimeError,'LEARNING_PLAN_ARGUMENTS'):call('plan','--build-run-id','2')
            send.return_value=b'LEARNING_RELEASE_OUTCOME=complete\n';call('execute','--approve',approval);self.assertEqual(confirm.call_count,2);self.assertEqual(send.call_args.args[2],'execute');self.assertEqual(send.call_args.args[3]['envelope'],env)
            confirm.return_value=dict(receipt,image=op.REPO+'@sha256:'+'d'*64)
            with self.assertRaisesRegex(RuntimeError,'LEARNING_RELEASE_EVIDENCE_DRIFT'):call('execute','--approve',approval)
            self.assertEqual(send.call_count,2)


if __name__=='__main__':unittest.main()
