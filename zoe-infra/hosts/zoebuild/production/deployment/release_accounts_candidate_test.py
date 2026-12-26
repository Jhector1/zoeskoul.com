"""Accounts candidate-only evidence, using mocked GitHub and registry."""
import argparse
import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import release_build as b
import release_preflight as p
import release_automation as a

REV='a'*40
DIGEST='sha256:'+'b'*64
RUN='123'
IMAGE=b.ACCOUNTS_IMAGE+'@'+DIGEST
WORKFLOW='.github/workflows/build-images.yml'
LOG=('Build accounts image\tVerify isolated Accounts candidate\t'
     '2026-12-25T00:00:00Z ACCOUNTS_SMOKE_DIGEST='+DIGEST).encode()
IMAGES={k:repo+'@'+DIGEST for k,repo in (
    ('app_image',b.IMAGE),('signer_image',b.SIGNER_IMAGE),('web_image',b.WEB_IMAGE),
    ('runner_image',b.RUNNER_IMAGE),('hosted_runtime_image',b.HOSTED_RUNTIME_IMAGE))}

class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.run=dict(id=123,workflow_id=4,run_attempt=2,path=WORKFLOW,head_sha=REV,
                      head_branch='main',event='push',status='completed')
        self.workflow=dict(id=4,path=WORKFLOW)
        self.job=dict(name='Build accounts image',id=456,run_id=123,head_sha=REV,
                      status='completed',conclusion='success',steps=[
                          dict(name=n,status='completed',conclusion='success') for n in (
                          'Build and publish immutable image','Record published candidate digest','Verify isolated Accounts candidate')])
        self.pages=[dict(total_count=1,jobs=[self.job])]
        self.logs=LOG
        self.pin=DIGEST
        self.tag_reads=0
        self.tag_drift=False
        self.run_drift=False
        self.run_reads=0
        self.source_mode='100644'
        self.c=Mock()
        self.c.run.side_effect=self.command
        self.c.gh.side_effect=lambda *args,**kw:self.logs if args==('run','view',RUN,'--job','456','--log') else self.fail(str(args))
    def command(self,args,*,capture=False):
        self.assertTrue(capture)
        if args[:4]==['gh','api','--hostname','github.com']:
            endpoint=args[4]
            if endpoint.endswith('/workflows/build-images.yml'):return json.dumps(self.workflow).encode()
            if endpoint.endswith('/attempts/2/jobs?per_page=100'):
                self.assertEqual(args[5:],['--paginate','--slurp'])
                return json.dumps(self.pages).encode()
            if endpoint.endswith('/runs/123'):
                self.run_reads+=1
                return json.dumps({**self.run,'run_attempt':3} if self.run_drift and self.run_reads>1 else self.run).encode()
        if args[:4]==['docker','buildx','imagetools','inspect']:
            if args[4]==IMAGE:return ('Digest: '+self.pin+'\n').encode()
            self.assertEqual(args[4],b.ACCOUNTS_IMAGE+':'+REV)
            self.tag_reads+=1
            return ('Digest: '+('sha256:'+'f'*64 if self.tag_drift and self.tag_reads>1 else DIGEST)+'\n').encode()
        if args[:3]==['git','--literal-pathspecs','ls-tree']:
            return (self.source_mode+' blob '+'f'*40+'\t'+args[-1]+'\0').encode()
        if args[:2]==['git','show']:return args[2].encode()
        self.fail(str(args))
    def check(self):return b.confirm_accounts_candidate(self.c,REV,RUN)
    def test_exact_evidence_and_manifest(self):
        e=self.check();self.assertEqual(e['image'],IMAGE)
        self.assertEqual(e['run_attempt'],2);self.assertEqual(e['job_id'],456)
        self.assertEqual(e['run_log_sha256'],b.sha(LOG));self.assertFalse(e['activation_authorized'])
        self.assertEqual(e['source_pins'],{n:b.sha((REV+':'+n).encode()) for n in b.ACCOUNTS_SOURCE_PATHS})
        m=b.candidate_manifest(REV,'main','987',IMAGES,'c'*64,e)
        self.assertEqual(m['images']['accounts_image'],IMAGE);self.assertEqual(m['accounts_candidate'],e)
        self.assertFalse(m['activation_authorized']);self.assertEqual(m['activation_blockers'],[b.ACCOUNTS_CUTOVER_BLOCKER])
        self.assertNotIn('accounts_image',b.RELEASE_SERVICES)
        self.assertNotIn('accounts_image',IMAGES)
    def test_wrong_workflow(self):
        self.run['workflow_id']=9
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_RUN_SCOPE'):self.check()
    def test_wrong_revision(self):
        self.run['head_sha']='d'*40
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_RUN_SCOPE'):self.check()
    def test_wrong_job(self):
        self.job['run_id']=999
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_JOB_SCOPE'):self.check()
    def test_duplicate_job(self):
        self.pages.append(dict(jobs=[copy.deepcopy(self.job)]))
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_JOB_SCOPE'):self.check()
    def test_failed_step(self):
        self.job['steps'][-1]['conclusion']='failure'
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_JOB_SCOPE'):self.check()
    def test_duplicate_marker(self):
        self.logs=LOG+b'\n'+LOG
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_SMOKE_DIGEST'):self.check()
    def test_wrong_digest(self):
        self.logs=LOG.replace(DIGEST.encode(),('sha256:'+'f'*64).encode())
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_SMOKE_DIGEST'):self.check()
    def test_wrong_log_job(self):
        self.logs=LOG.replace(b'Build accounts image',b'Build web image')
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_SMOKE_DIGEST'):self.check()
    def test_attempt_drift(self):
        self.run_drift=True
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_RUN_DRIFT'):self.check()
    def test_registry_pin_drift(self):
        self.pin='sha256:'+'f'*64
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_REGISTRY_PIN'):self.check()
    def test_tag_drift(self):
        self.tag_drift=True
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_REGISTRY_PIN'):self.check()
    def test_symlink_source(self):
        self.source_mode='120000'
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_SOURCE_SCOPE'):self.check()
    def test_legacy_consumer_refusal(self):
        e=self.check()
        receipt=dict(phase='built',revision=REV,branch='main',run_id='987',**IMAGES,accounts_run_id=RUN,accounts_candidate=e)
        with self.assertRaisesRegex(RuntimeError,b.ACCOUNTS_CUTOVER_BLOCKER):p.parse_receipt(json.dumps(receipt),REV)
        with self.assertRaisesRegex(RuntimeError,b.ACCOUNTS_CUTOVER_BLOCKER):a.route(dict(phase='observed',activation_authorized=False,images={**IMAGES,'accounts_image':IMAGE},activation_blockers=[b.ACCOUNTS_CUTOVER_BLOCKER]))

class BuildTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.state=Path(self.temp.name)
        self.c=Mock()
        self.c.git.side_effect=lambda *args: 'main' if args[0] in ('branch','check-ref-format') else REV if args[0]=='rev-parse' else ''
        self.n=argparse.Namespace(branch='main',revision=REV,run_id='987',manifest=None,
                                  with_signer=True,with_web=True,with_runner=True,with_hosted_runtime=True,accounts_run_id=RUN)
        self.e=dict(revision=REV,image=IMAGE,run_id=RUN,activation_authorized=False,oauth_authority=False)
        for target,kwargs in [('check_origin',{}),('remote_head',{'return_value':REV}),('run_list',{'return_value':[dict(databaseId=987)]}),('confirm_build',{'return_value':IMAGES}),('confirm_accounts_candidate',{'return_value':self.e})]:
            ctx=patch.object(b,target,**kwargs);setattr(self,target,ctx.start());self.addCleanup(ctx.stop)
    def build(self):return b.build(self.c,self.n,self.state)
    def test_build_receipt_and_resume_scope(self):
        self.build()
        receipt=self.state/(REV+'.json');candidate=self.state/(REV+'.candidate-manifest.json')
        r=json.loads(receipt.read_bytes());m=json.loads(candidate.read_bytes())
        self.assertEqual(r['accounts_candidate'],self.e);self.assertEqual(r['accounts_run_id'],RUN)
        self.assertEqual(m['build_receipt_sha256'],b.sha(receipt.read_bytes()))
        self.assertEqual(m['images']['accounts_image'],IMAGE)
        self.build();self.assertEqual(json.loads(receipt.read_bytes()),r)
        self.n.accounts_run_id=None
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_RECEIPT_SCOPE'):self.build()
    def test_activation_not_allowed(self):
        self.n.activate=True
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_ONLY_SCOPE'):self.build()
        self.confirm_build.assert_not_called()
    def test_partial_scope_not_allowed(self):
        self.n.with_runner=False
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_ONLY_SCOPE'):self.build()
    def test_prior_preparation_not_superseded(self):
        (self.state/(REV+'.coordinated-preparation.json')).write_text('{}')
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_EXISTING_PREPARATION'):self.build()
    def test_evidence_drift_refusal(self):
        self.confirm_accounts_candidate.side_effect=[self.e,{**self.e,'image':b.ACCOUNTS_IMAGE+'@sha256:'+'f'*64}]
        with self.assertRaisesRegex(RuntimeError,'ACCOUNTS_BUILD_EVIDENCE_DRIFT'):self.build()
        self.assertFalse((self.state/(REV+'.candidate-manifest.json')).exists())

if __name__=='__main__':unittest.main()
