"""Offline CI, source and operator/host approval contracts. No host or registry access."""
import contextlib
import copy
import hashlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

import payment_release_operator as op
import payment_release as payment
from payment_release_test import h,e,fixture

REV='a'*40;OLD='b'*40;PIN=op.REPO+'@sha256:'+'c'*64


def logs(pin=PIN):
    return ('\n'.join('payment\t'+op.STEP+'\t2026-12-31T01:02:03.123Z '+line for line in (
        'PAYMENT_LINUX_SMOKE=PASS','PAYMENT_UPSTASH_IMAGE='+pin,'PAYMENT_CORRECTIVE_PUBLICATION=PASS','PRODUCTION_ACTIVATION=NOT_PERFORMED'))+'\n').encode()


class ProvenanceTest(unittest.TestCase):
    def test_exact_published_smoked_digest(self):
        self.assertEqual(op.published_digest(logs()),PIN)
        for raw in (logs()*2,logs().replace(b'payment\t',b'other\t'),logs().replace(b'NOT_PERFORMED',b'PASS'),logs().replace(b'PAYMENT_LINUX_SMOKE=PASS',b'PAYMENT_LINUX_SMOKE=FAIL')):
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_CI_PUBLICATION_EVIDENCE'):op.published_digest(raw)

    def test_ci_exact_workflow_attempt_step_and_registry(self):
        c=Mock();wf={'id':1,'path':'.github/workflows/'+op.WORKFLOW};run=dict(id=2,workflow_id=1,path=wf['path'],head_sha=REV,head_branch='main',event='workflow_dispatch',status='completed',conclusion='success',run_attempt=3)
        job=dict(name='payment',id=4,run_id=2,head_sha=REV,status='completed',conclusion='success',steps=[dict(name=op.STEP,status='completed',conclusion='success')]);c.gh.return_value=logs()
        def api(args,**kw):
            path=args[4];obj=wf if '/workflows/' in path else [{'jobs':[job]}] if '/jobs?' in path else run
            return json.dumps(obj).encode()
        c.run.side_effect=api
        receipt,raw=op.confirmed_job(c,REV,'2',op.WORKFLOW,'payment',(op.STEP,));self.assertEqual(receipt['run_attempt'],3);self.assertEqual(raw,logs())
        run['head_branch']='staging'
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_CI_RUN_SCOPE'):op.confirmed_job(c,REV,'2',op.WORKFLOW,'payment',(op.STEP,))
        run['head_branch']='main';job['steps'][0]['conclusion']='skipped'
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_CI_STEP_SCOPE'):op.confirmed_job(c,REV,'2',op.WORKFLOW,'payment',(op.STEP,))
        with patch.object(op,'confirmed_job',side_effect=[({'run_id':'3'},b''),({'run_id':'2'},logs())]) as checked:
            c.run.side_effect=None;c.run.return_value=('Digest: '+PIN.split('@')[1]+'\n').encode()
            self.assertEqual(op.confirm_candidate(c,REV,'2','3')['image'],PIN);self.assertEqual(checked.call_count,2)
        with patch.object(op,'confirmed_job',side_effect=[({},b''),({},logs())]):
            c.run.return_value=('Digest: sha256:'+'d'*64+'\n').encode()
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_CI_REGISTRY_DRIFT'):op.confirm_candidate(c,REV,'2','3')

    def test_schema_hash_matches_canonical_byte_framing_and_refuses_nonfiles(self):
        c=Mock();prefix='packages/db/prisma/';files={'schema.prisma':b'one\n','migrations/migration_lock.toml':b'two\n','migrations/'+op.MIGRATION+'/migration.sql':b'three\n'}
        rows=b''.join(('100644 blob '+'1'*40+'\t'+prefix+p+'\0').encode() for p in reversed(list(files)))
        c.run.side_effect=lambda args,**kw:rows if args[1]=='ls-tree' else files[args[2].split(':',1)[1].removeprefix(prefix)]
        expected=hashlib.sha256()
        for path in ['schema.prisma',*sorted(k for k in files if k!='schema.prisma')]:
            expected.update(json.dumps([path,len(files[path])],separators=(',',':')).encode());expected.update(files[path])
        self.assertEqual(op.schema_fingerprint(c,REV),expected.hexdigest())
        rows=rows.replace(b'100644',b'120000',1)
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_SOURCE_SCHEMA_ENTRY'):op.schema_fingerprint(c,REV)

    def test_source_review_rejects_cross_product_and_migration_drift(self):
        c=Mock();app=Mock();migrations={op.MIGRATION:'1'*64};app.git_migration_inventory.return_value=migrations
        c.paths.return_value={'apps/payment/src/service.ts',str(op.DEPLOYMENT/'payment_release_operator.py')}
        plan=dict(baseline={op.NAME:{'revision':OLD}},migrations=migrations,schema_sha256='2'*64)
        with patch.object(op,'schema_fingerprint',return_value='2'*64):
            self.assertEqual(op.source_review(c,REV,plan,app)['source_paths'],['apps/payment/src/service.ts'])
            c.paths.return_value.add('packages/platform-server/src/billing.ts')
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_INDEPENDENT_SOURCE_SCOPE'):op.source_review(c,REV,plan,app)
            c.paths.return_value={'apps/payment/src/service.ts'};app.git_migration_inventory.return_value={}
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_SOURCE_SCHEMA_DRIFT'):op.source_review(c,REV,plan,app)


class DatabasePreflightTest(unittest.TestCase):
    def test_operator_login_is_read_only_and_has_exact_fence_permissions(self):
        f=payment.DatabaseFence.__new__(payment.DatabaseFence);f.hk=h;f.plan={'migrations':{}};f.image='helper';f.url='private';f.verify=Mock(return_value='192.0.2.1')
        row=dict(actor=payment.db.OPERATOR,login=payment.db.OPERATOR,db='zoeskoul',ip='192.0.2.1',primary_db=True,major=17,release_allowed=True)
        with patch.object(payment.db,'Database') as client:
            client.return_value.node.return_value=[row];f.verify_login()
            script,data=client.return_value.node.call_args.args;self.assertEqual(script,payment.db.LOGIN);self.assertEqual(data[2],[])
            self.assertIn('payment_release_fence_begin(text,integer,integer)',data[1]);self.assertNotIn('private',data[1])
            row['release_allowed']=False
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_OPERATOR_LOGIN'):f.verify_login()
    def test_competing_database_fence_refuses_before_admission(self):
        f=payment.DatabaseFence.__new__(payment.DatabaseFence);f.hk=h
        with patch.object(payment.db,'query',return_value={'tokens':['a'*64]}) as query:
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_COMPETING_DATABASE_FENCE'):f.verify_no_competing(None)
            f.verify_no_competing('a'*64)
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_COMPETING_DATABASE_FENCE'):f.verify_no_competing('b'*64)
            self.assertIn('WHERE "activeSlot"=1',query.call_args.args[0])



class HostTest(unittest.TestCase):
    def setUp(self):
        self.stack=contextlib.ExitStack();self.addCleanup(self.stack.close);self.pins={'payment':'pins'};self.config={'role':'web','host':'fixture'}
        self.plan=dict(revision=REV,targets=[[op.NAME,op.NAME,'payment',PIN,op.REPO]],baseline={op.NAME:{'container_id':'1'*64}})
        self.projection={'slots':['old','new']};self.env=dict(schema=1,host='fixture',operator_file='/operator',code=self.pins,build={'revision':REV,'image':PIN},source={},plan=self.plan,plan_sha256=op.digest(self.plan),config_sha256=e.digest(self.config),projection=self.projection)
        self.stack.enter_context(patch.object(op,'code_pins_installed',return_value=self.pins));self.stack.enter_context(patch.object(e,'acquire_deployment_lock',return_value=123));self.close=self.stack.enter_context(patch.object(op.os,'close'))
        self.stack.enter_context(patch.object(h,'admission_context',return_value=('web','fixture',self.config)));self.active=self.stack.enter_context(patch.object(e,'pending_release_admission',return_value=None));self.stack.enter_context(patch.object(e,'stage_reservations',return_value={}))
        self.review=self.stack.enter_context(patch.object(payment,'review_plan',return_value=self.plan));self.project=self.stack.enter_context(patch.object(op,'slot_projection',return_value=self.projection));self.inspect=self.stack.enter_context(patch.object(payment.checks,'inspect',return_value={'Id':'1'*64}));self.activate=self.stack.enter_context(patch.object(payment,'activate_locked',return_value='complete'))
    def execute(self,approval=None):
        with contextlib.redirect_stdout(io.StringIO()) as f:
            op.host_entry('fixture','execute',dict(code=self.pins,operator_file='/operator',envelope=self.env,approval=approval or op.digest(self.env)))
        return f.getvalue()
    def test_plan_only_no_activation(self):
        with contextlib.redirect_stdout(io.StringIO()) as f:op.host_entry('fixture','plan',dict(code=self.pins,operator_file='/operator',revision=REV,reference=PIN,migrations={},schema_sha256='2'*64))
        self.assertEqual(json.loads(f.getvalue().split('=',1)[1])['plan'],self.plan);self.activate.assert_not_called();self.close.assert_called_once_with(123)
    def test_execute_exact_approval_and_projection(self):
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_EXACT_PLAN_APPROVAL_REQUIRED'):self.execute('f'*64)
        self.project.return_value={'drift':True}
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_ADMISSION_PROJECTION_DRIFT'):self.execute()
        self.activate.assert_not_called();self.project.return_value=self.projection
        self.assertIn('PAYMENT_RELEASE_OUTCOME=complete',self.execute());self.activate.assert_called_once()
    def test_resume_preserves_approved_projection_and_original_plan(self):
        self.active.return_value={'families':{op.REPO:{'projection':self.projection}}};self.inspect.return_value={'Id':'2'*64}
        self.execute();self.project.assert_not_called();self.assertEqual(self.activate.call_args.args[5],self.plan)
        self.active.return_value={'families':{op.REPO:{'projection':{}}}}
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_ADMISSION_PROJECTION_DRIFT'):self.execute()
        self.activate.assert_called_once()
    def test_config_or_code_drift_fails_before_activation(self):
        self.config['drift']=True
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_EXACT_PLAN_APPROVAL_REQUIRED'):self.execute()
        with patch.object(op,'code_pins_installed',return_value={}):
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_HOST_CODE_DRIFT'):self.execute()
        self.activate.assert_not_called()


class HostReviewTest(unittest.TestCase):
    def test_read_only_review_builds_exact_plan(self):
        f=fixture.HousekeeperTests();f.setUp();self.addCleanup(f.doCleanups);targets,baseline,ref=f.controller_fixture('web',op.REPO,[(op.NAME,op.NAME,'payment')],rollback=True)
        row=f.rows[op.NAME];row['Config']['Labels']['com.docker.compose.config-hash']='c'*64
        rows={op.NAME:row};helper='ghcr.io/jhector1/zoeskoul-zoebuild@'+fixture.IDS[4]
        for i,n in enumerate(payment.RETAINED):rows[n]={'Id':str(i+1)*64,'Image':fixture.IDS[4],'State':{'StartedAt':'fixture'}}
        rows[payment.services.RELAY]['NetworkSettings']={'Networks':{payment.services.STRIPE:{'IPAddress':'192.0.2.2'}}}
        image={'Id':row['Image'],'RepoDigests':[baseline[op.NAME]['image']],'Config':{'Labels':{'org.opencontainers.image.revision':OLD}}}
        migrations={op.MIGRATION:'b'*64};before={'image':baseline[op.NAME]['image']}
        def inspect(d,k,v):return rows[v] if k=='container' else image if v in (row['Image'],before['image']) else {'RepoDigests':[helper]}
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(e,'EVIDENCE_UID',__import__('os').getuid()));s.enter_context(patch.object(payment.checks,'inspect',side_effect=inspect));s.enter_context(patch.object(payment.db,'query',side_effect=[{'system_id':'1234567890123456789'},{'rows':[['merchant',4,'payment','live'],['platform',3,'payment','live']]}]));s.enter_context(patch.object(payment.db,'command',return_value=json.dumps([['we_fixture',payment.evidence.TARGET,'enabled',True,['invoice.paid']]]).encode()));s.enter_context(patch.object(payment,'compose_review',return_value=([],before,'c'*64,'d'*64)));s.enter_context(patch.object(payment,'DatabaseFence'));s.enter_context(patch.object(payment,'continuity'));client=s.enter_context(patch.object(payment.db,'Database'));client.return_value.node.return_value=migrations;s.enter_context(patch.object(payment,'schema_hash',return_value='e'*64))
            prepare=s.enter_context(patch.object(h,'admission_prepare_and_pull'));plan=payment.review_plan(h,f.base,'web','fixture',f.config,REV,ref,migrations,'e'*64,Path('/operator'),e.D)
            self.assertEqual(plan['database']['merchant_generation'],4);self.assertEqual(plan['baseline'][op.NAME]['revision'],OLD);self.assertEqual(plan['candidate_compose_sha256'],'d'*64);prepare.assert_not_called()


if __name__=='__main__':unittest.main()
