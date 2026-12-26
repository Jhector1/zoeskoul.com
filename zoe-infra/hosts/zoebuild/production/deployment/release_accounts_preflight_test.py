"""Six-image read-only preflight; no SSH, GitHub or Docker access in tests."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch
import release_build as b
import release_preflight as p
import release_automation as a
from release_accounts_candidate_test import REV,IMAGES,RUN,IMAGE

class AccountsPreflightTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory();self.addCleanup(tmp.cleanup);self.state=Path(tmp.name)
        self.account=dict(revision=REV,run_id=RUN,image=IMAGE,activation_authorized=False,oauth_authority=False)
        self.receipt=self.state/(REV+'.json');self.manifest=self.state/(REV+'.candidate-manifest.json')
        self.r=dict(phase='built',revision=REV,branch='main',run_id='987',with_signer=True,with_web=True,with_runner=True,with_hosted_runtime=True,**IMAGES,accounts_run_id=RUN,accounts_candidate=self.account)
        self.write()
        self.c=Mock();self.c.root=self.state
        self.c.git.side_effect=lambda *args: 'main' if args[0]=='branch' else REV if args[0]=='rev-parse' else ''
        for target,kwargs in [('check_origin',{}),('remote_head',{'return_value':REV})]:
            ctx=patch.object(b,target,**kwargs);setattr(self,target,ctx.start());self.addCleanup(ctx.stop)
        self.confirm=Mock(return_value=IMAGES);self.confirm_accounts=Mock(return_value=self.account)
        self.probe=Mock(return_value=({'revision':'b'*40,'image':IMAGES['app_image']},{'projects':0},{'currentImage':IMAGES['hosted_runtime_image'],'blockers':[]}))
        self.migrations=Mock(return_value={'added':['pending'],'removed':[],'modified':[]})
    def write(self):
        b.atomic_receipt(self.receipt,self.r)
        b.atomic_receipt(self.manifest,b.candidate_manifest(REV,'main','987',IMAGES,b.sha(self.receipt.read_bytes()),self.account))
    def review(self):
        return p.review_accounts_release(self.c,self.state,host_probe=self.probe,migrations=self.migrations,confirm=self.confirm,confirm_accounts=self.confirm_accounts)
    def test_exact_combined_review_does_not_authorize_or_emit_legacy_receipt(self):
        result=self.review();self.assertEqual(result['phase'],'accounts-observed');self.assertFalse(result['activation_authorized']);self.assertFalse(result['runtime_activation_authorized']);self.assertEqual(result['images'],{**IMAGES,'accounts_image':IMAGE});self.assertIn(b.ACCOUNTS_CUTOVER_BLOCKER,result['activation_blockers']);self.assertIn('PLATFORM_MIGRATION_REVIEW_REQUIRED',result['activation_blockers']);self.assertEqual(self.confirm.call_count,2);self.assertEqual(self.confirm_accounts.call_count,2)
        self.assertEqual(json.loads((self.state/(REV+'.accounts-preflight.json')).read_text()),result)
        self.assertFalse((self.state/(REV+'.preflight.json')).exists())
        with self.assertRaises(RuntimeError):a.route(result)
    def test_missing_manifest(self):
        self.manifest.unlink()
        with self.assertRaises(OSError):self.review()
        self.probe.assert_not_called()
    def test_manifest_drift(self):
        m=json.loads(self.manifest.read_bytes());m['activation_authorized']=True;b.atomic_receipt(self.manifest,m)
        with self.assertRaisesRegex(RuntimeError,'MANIFEST_DRIFT'):self.review()
        self.probe.assert_not_called()
    def test_accounts_evidence_drift(self):
        self.confirm_accounts.return_value={**self.account,'job_id':999}
        with self.assertRaisesRegex(RuntimeError,'EVIDENCE_DRIFT'):self.review()
        self.probe.assert_not_called()
    def test_image_drift_after_host_observation(self):
        self.confirm.side_effect=[IMAGES,{**IMAGES,'web_image':'wrong'}]
        with self.assertRaisesRegex(RuntimeError,'EVIDENCE_DRIFT'):self.review()
        self.assertFalse((self.state/(REV+'.accounts-preflight.json')).exists())
    def test_main_drift(self):
        self.remote_head.side_effect=[REV,'f'*40]
        with self.assertRaisesRegex(RuntimeError,'RELEASE_DRIFT'):self.review()
    def test_dirty_checkout(self):
        self.c.git.side_effect=lambda *args:'main' if args[0]=='branch' else REV if args[0]=='rev-parse' else 'dirty'
        with self.assertRaisesRegex(RuntimeError,'CLEAN_MAIN'):self.review()
        self.probe.assert_not_called()
    def test_receipt_drift_after_host_observation(self):
        def probe():
            b.atomic_receipt(self.receipt,{**self.r,'run_id':'555'})
            return {'revision':'b'*40},{},{'currentImage':IMAGES['hosted_runtime_image'],'blockers':[]}
        self.probe.side_effect=probe
        with self.assertRaisesRegex(RuntimeError,'RELEASE_DRIFT'):self.review()
    def test_legacy_scope_is_still_rejected(self):
        with self.assertRaisesRegex(RuntimeError,b.ACCOUNTS_CUTOVER_BLOCKER):p.parse_receipt(self.receipt.read_bytes(),REV)

if __name__=='__main__':unittest.main()
