#!/usr/bin/env python3
"""Real disposable Git repository, mocked GitHub/registry and remote push."""
import argparse
import json
from pathlib import Path
import tempfile
import unittest

import release_build as rb

BRANCH = 'release/test'
DIGEST = 'a'*64
RID = '12345'


class Fake(rb.Commands):
    def __init__(self, root):
        super().__init__(root)
        self.remote = ''
        self.rows = []
        self.calls = []
        self.dispatches = 0
        self.pushes = 0
        self.digest = DIGEST
        self.lose_dispatch = False
        self.bad_jobs = False

    def run(self, args, *, capture=False, data=None):
        self.calls.append(tuple(args))
        if args[:2] == ['git', 'ls-remote']:
            return (self.remote+'\trefs/heads/'+BRANCH+'\n').encode()
        if args[:2] == ['git', 'push']:
            self.pushes += 1
            self.remote = args[-1].split(':', 1)[0]
            return None
        if args[0] == 'gh':
            assert args[-2:] == ['--repo', rb.REPO]
            if args[1:3] == ['run', 'list']:
                return json.dumps(self.rows).encode()
            if args[1:3] == ['workflow', 'run']:
                self.dispatches += 1
                assert 'application_only=true' in args and 'runner_only=false' in args and 'native_hmr=true' in args
                if self.lose_dispatch:
                    raise RuntimeError('fake lost response')
                self.rows = [self.row(self.remote)]
                return None
            if args[1:3] == ['run', 'watch']:
                return None
            if args[1:3] == ['run', 'view']:
                row = dict(self.rows[0], jobs=[
                    {'name':'images','conclusion':'success','steps':[
                        {'name':rb.APP_STEP,'conclusion':'success'},
                        {'name':rb.SIGNER_STEP,'conclusion':'skipped'}]},
                    {'name':'runner','conclusion':'success' if self.bad_jobs else 'skipped'},
                    {'name':'hosted-runtime','conclusion':'skipped'}])
                return json.dumps(row).encode()
            raise AssertionError(args)
        if args[0] == 'docker':
            assert args[:4] == ['docker','buildx','imagetools','inspect']
            return ('Name: '+args[4]+'\nDigest: sha256:'+self.digest+'\n').encode()
        return super().run(args, capture=capture, data=data)

    def row(self, revision):
        return dict(databaseId=int(RID),headSha=revision,headBranch=BRANCH,event='workflow_dispatch',
                    status='completed',conclusion='success',url=f'https://github.com/{rb.REPO}/actions/runs/{RID}')


class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()/'repo'
        self.root.mkdir()
        self.state = Path(self.tmp.name)/'receipts'
        self.c = Fake(self.root)
        for cmd in (['init','-q'], ['checkout','-qb',BRANCH], ['config','user.name','Fixture'],
                    ['config','user.email','fixture@example.invalid'], ['config','commit.gpgsign','false'],
                    ['remote','add','origin','https://github.com/'+rb.REPO+'.git']):
            self.c.run(['git',*cmd])
        (self.root/'file.txt').write_text('old\n')
        self.c.run(['git','add','file.txt']); self.c.run(['git','commit','-qm','base'])
        self.base = self.c.git('rev-parse','HEAD'); self.c.remote = self.base
        self.manifest = Path(self.tmp.name)/'manifest.sha256'

    def args(self, *, manifest=False, run_id=None):
        return argparse.Namespace(branch=BRANCH,manifest=str(self.manifest) if manifest else None,
            manifest_sha=rb.sha(self.manifest.read_bytes()) if manifest else None,base=self.base if manifest else None,
            message='accepted release' if manifest else None,revision=None if manifest else self.c.git('rev-parse','HEAD'),run_id=run_id)

    def prepare(self):
        (self.root/'file.txt').write_text('new\n')
        (self.root/'new file.txt').write_text('new file\n')
        self.manifest.write_text(''.join(rb.sha((self.root/n).read_bytes())+'  '+n+'\n' for n in ['file.txt','new file.txt']))
        return self.args(manifest=True)

    def build(self, n):
        return rb.build(self.c,n,self.state,sleep=lambda _:None)

    def test_full_and_resume(self):
        self.assertEqual(self.build(self.prepare()),rb.IMAGE+'@sha256:'+DIGEST)
        revision=self.c.git('rev-parse','HEAD')
        self.assertEqual(self.c.git('rev-parse','HEAD^'),self.base)
        self.assertEqual(self.build(self.args()),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual(self.build(self.args(run_id=RID)),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))
        self.assertEqual(json.loads((self.state/(revision+'.json')).read_text())['phase'],'built')

    def test_adopt_existing_with_dirty_tooling(self):
        self.c.rows=[self.c.row(self.base)]
        (self.root/'uncommitted.txt').write_text('tooling')
        self.assertEqual(self.build(self.args(run_id=RID)),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_unreviewed_changes(self):
        n=self.prepare(); (self.root/'unreviewed').write_text('not in manifest')
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_PATHS'): self.build(n)
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)
        self.assertEqual(self.c.pushes,0)

    def test_manifest_drift(self):
        n=self.prepare(); (self.root/'file.txt').write_text('changed')
        with self.assertRaisesRegex(RuntimeError,'SOURCE_DRIFT'): self.build(n)
        self.assertEqual(self.c.dispatches,0)

    def test_manifest_traversal_and_duplicate(self):
        for names in ('../file','a/../b','.git/config','a\n'+'a'*64+'  a'):
            raw=('a'*64+'  '+names+'\n').encode()
            with self.assertRaises(RuntimeError):rb.parse_manifest(raw,rb.sha(raw))

    def test_remote_drift(self):
        self.c.remote='b'*40
        with self.assertRaisesRegex(RuntimeError,'REMOTE_BASE_MISMATCH'):self.build(self.prepare())
        self.assertEqual(self.c.pushes,0)

    def test_dispatch_unknown_not_replayed(self):
        self.c.lose_dispatch=True
        with self.assertRaisesRegex(RuntimeError,'lost response'):self.build(self.prepare())
        with self.assertRaisesRegex(RuntimeError,'DISPATCH_OUTCOME_UNKNOWN'):self.build(self.args())
        self.assertEqual(self.c.dispatches,1)
        self.c.rows=[self.c.row(self.c.remote)]
        self.assertEqual(self.build(self.args(run_id=RID)),rb.IMAGE+'@sha256:'+DIGEST)

    def test_wrong_run_revision(self):
        self.c.rows=[self.c.row('b'*40)]
        with self.assertRaisesRegex(RuntimeError,'WORKFLOW_IDENTITY'):self.build(self.args(run_id=RID))

    def test_wrong_job_selection(self):
        self.c.rows=[self.c.row(self.base)];self.c.bad_jobs=True
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'):self.build(self.args(run_id=RID))

    def test_receipt_digest_drift_preserved(self):
        self.c.rows=[self.c.row(self.base)]
        self.build(self.args(run_id=RID));self.c.digest='b'*64
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT'):self.build(self.args(run_id=RID))
        self.assertEqual(json.loads((self.state/(self.base+'.json')).read_text())['app_image'],rb.IMAGE+'@sha256:'+DIGEST)

    def test_multiple_runs_require_id(self):
        self.c.rows=[self.c.row(self.base),dict(self.c.row(self.base),databaseId=23456,url=f'https://github.com/{rb.REPO}/actions/runs/23456')]
        with self.assertRaisesRegex(RuntimeError,'MULTIPLE_RUNS'):self.build(self.args())
        self.assertEqual(self.c.dispatches,0)


if __name__=='__main__':
    result=unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests))
    if not result.wasSuccessful(): raise SystemExit(1)
    print(f'RELEASE_BUILD_SELF_TEST=PASS ({result.testsRun} tests; disposable Git, mocked remote/CI/registry; no host access)')
