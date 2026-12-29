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
        self.coordinated_candidate = False
        self.legacy_jobs = False
        self.selection_conclusion = 'success'
        self.extra_job = False
        self.with_signer = False
        self.signer_digest = 'c'*64
        self.with_web = False
        self.web_digest = 'd'*64
        self.with_runner = False
        self.runner_digest = 'e'*64
        self.bad_runner_steps = False
        self.with_hosted_runtime=False
        self.hosted_digest='f'*64
        self.hosted_bad_step=False
        self.hosted_bad_job=False
        self.auto_gate_failure=False
        self.auto_gate_mutation=False
        self.auto_fetch_drift=False
        self.hosted_skipped_job=None
        self.hosted_log='smoke\t2026-01-01T01:00:00Z REAL_NODE_IMAGE_SMOKE=PASS\nsmoke\t2026-01-01T01:00:01Z CUSTOM_DOMAIN_IMAGE_SMOKE=PASS\n'

    def run(self, args, *, capture=False, data=None):
        self.calls.append(tuple(args))
        if args[:2] == ['git', 'ls-remote']:
            return (self.remote+'\trefs/heads/'+BRANCH+'\n').encode()
        if args[:2] == ['git','fetch']:
            if self.auto_fetch_drift:self.remote='b'*40
            return None
        if args[0] in ('pnpm','bash','node'):
            if self.auto_gate_failure:raise RuntimeError('FIXTURE_GATE_FAILED')
            if self.auto_gate_mutation:
                (self.root/'apps/zoebuild/reviewed.ts').write_text('concurrent change')
            return None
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
                self.with_signer = 'include_signer=true' in args
                self.with_web = 'include_web=true' in args
                self.with_runner = 'include_runner=true' in args
                self.with_hosted_runtime = 'include_hosted_runtime=true' in args
                if self.lose_dispatch:
                    raise RuntimeError('fake lost response')
                self.rows = [self.row(self.remote)]
                return None
            if args[1:3] == ['run', 'watch']:
                return None
            if args[1:3] == ['run', 'view']:
                if '--log' in args:return self.hosted_log.encode()
                row = dict(self.rows[0], jobs=[
                    {'name':'images','conclusion':'success','steps':[
                        {'name':rb.APP_STEP,'conclusion':'success'},
                        {'name':rb.SIGNER_STEP,'conclusion':'success' if self.with_signer else 'skipped'},
                        {'name':rb.WEB_STEP,'conclusion':'success' if self.with_web else 'skipped'}]},
                    {'name':'runner','conclusion':'success' if self.bad_jobs or self.with_runner else 'skipped','steps':[
                        {'name':rb.RUNNER_DISK_STEP,'conclusion':'failure' if self.bad_runner_steps else 'success'},
                        {'name':rb.RUNNER_PUBLISH_STEP,'conclusion':'success'}]},
                    {'name':'hosted-runtime','conclusion':'skipped'} if self.legacy_jobs else
                    {'name':'selection','conclusion':self.selection_conclusion}])
                if self.coordinated_candidate:
                    row['jobs'][0]['steps'].append({'name':rb.COORDINATED_CANDIDATE_STEP,'conclusion':'success'})
                if self.with_hosted_runtime:
                    row['jobs'].append({'name':rb.HOSTED_RUNTIME_JOB,
                        'conclusion':'failure' if self.hosted_bad_job else 'success',
                        'steps':[{'name':k,'conclusion':'failure' if self.hosted_bad_step and k==rb.HOSTED_RUNTIME_TEST_STEP else 'success'} for k in (rb.HOSTED_RUNTIME_BUILD_STEP,rb.HOSTED_RUNTIME_TEST_STEP,rb.HOSTED_RUNTIME_PUBLISH_STEP)]})
                elif self.hosted_skipped_job:
                    row['jobs'].append({'name':self.hosted_skipped_job,'conclusion':'skipped'})
                if self.extra_job:
                    row['jobs'].append({'name':'unexpected','conclusion':'success'})
                return json.dumps(row).encode()
            raise AssertionError(args)
        if args[0] == 'docker':
            assert args[:4] == ['docker','buildx','imagetools','inspect']
            digest = self.signer_digest if args[4].startswith(rb.SIGNER_IMAGE+':') else self.web_digest if args[4].startswith(rb.WEB_IMAGE+':') else self.runner_digest if args[4].startswith(rb.RUNNER_IMAGE+':') else self.hosted_digest if args[4].startswith(rb.HOSTED_RUNTIME_IMAGE+':') else self.digest
            return ('Name: '+args[4]+'\nDigest: sha256:'+digest+'\n').encode()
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

    def args(self, *, manifest=False, run_id=None, with_signer=False, with_web=False, with_runner=False, commit_only=False, with_hosted_runtime=False):
        return argparse.Namespace(branch=BRANCH,manifest=str(self.manifest) if manifest else None,
            manifest_sha=rb.sha(self.manifest.read_bytes()) if manifest else None,base=self.base if manifest else None,
            message='accepted release' if manifest else None,revision=None if manifest else self.c.git('rev-parse','HEAD'),run_id=run_id,
            with_signer=with_signer,with_web=with_web,with_runner=with_runner,commit_only=commit_only,with_hosted_runtime=with_hosted_runtime)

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

    def test_coordinated_candidate_cannot_be_adopted_as_ordinary_release(self):
        self.c.rows = [self.c.row(self.base)]
        self.c.with_signer = True
        self.c.with_web = True
        self.c.coordinated_candidate = True
        with self.assertRaisesRegex(RuntimeError, rb.COORDINATED_CUTOVER_BLOCKER):
            rb.confirm_build(self.c, self.base, BRANCH, RID, True, True)
        self.assertFalse(any(call[0] == 'docker' for call in self.c.calls))

    def test_manifest_drift(self):
        n=self.prepare(); (self.root/'file.txt').write_text('changed')
        with self.assertRaisesRegex(RuntimeError,'SOURCE_DRIFT'): self.build(n)
        self.assertEqual(self.c.dispatches,0)

    def test_manifest_traversal_and_duplicate(self):
        for names in ('../file','a/../b','.git/config','a\n'+'a'*64+'  a'):
            raw=('a'*64+'  '+names+'\n').encode()
            with self.assertRaises(RuntimeError):rb.parse_manifest(raw,rb.sha(raw))

    def deletion_manifest(self, name='file.txt', digest=None):
        self.manifest.write_text('DELETE '+(digest or rb.sha(b'old\n'))+'  '+name+'\n')
        return self.args(manifest=True)

    def test_reviewed_deletion_and_addition(self):
        (self.root/'file.txt').unlink()
        (self.root/'new.txt').write_text('replacement\n')
        self.deletion_manifest()
        with self.manifest.open('a') as f:
            f.write(rb.sha(b'replacement\n')+'  new.txt\n')
        self.assertEqual(self.build(self.args(manifest=True)),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual(self.c.git('ls-tree','--name-only','HEAD'),'new.txt')
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_reviewed_already_staged_deletion(self):
        self.c.run(['git','rm','file.txt'])
        n=self.deletion_manifest();n.commit_only=True
        self.assertEqual(self.build(n),self.c.git('rev-parse','HEAD'))
        self.assertEqual(self.c.git('ls-tree','--name-only','HEAD'),'')
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,0))

    def test_deletion_requires_original_bytes(self):
        (self.root/'file.txt').unlink()
        with self.assertRaisesRegex(RuntimeError,'DELETION_BASE_DRIFT'):
            self.build(self.deletion_manifest(digest='b'*64))
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)

    def test_deletion_requires_absence(self):
        with self.assertRaisesRegex(RuntimeError,'DELETION_NOT_ABSENT'):
            self.build(self.deletion_manifest())
        (self.root/'file.txt').unlink()
        (self.root/'file.txt').symlink_to('missing.txt')
        with self.assertRaisesRegex(RuntimeError,'DELETION_NOT_ABSENT'):
            self.build(self.deletion_manifest())
        self.assertEqual(self.c.pushes,0)

    def test_deletion_manifest_cannot_name_absent_untracked_path(self):
        (self.root/'file.txt').write_text('new\n')
        self.deletion_manifest('absent.txt')
        with self.manifest.open('a') as f:
            f.write(rb.sha(b'new\n')+'  file.txt\n')
        with self.assertRaisesRegex(RuntimeError,'DELETION_NOT_CHANGED'):
            self.build(self.args(manifest=True))
        self.assertEqual(self.c.pushes,0)

    def test_unreviewed_deletion_denied(self):
        n=self.prepare()
        (self.root/'file.txt').unlink()
        self.manifest.write_text(rb.sha(b'new file\n')+'  new file.txt\n')
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_PATHS'):
            self.build(self.args(manifest=True))
        self.assertEqual(self.c.pushes,0)

    def test_symlink_base_deletion_denied(self):
        (self.root/'link.txt').symlink_to('file.txt')
        self.c.run(['git','add','link.txt']); self.c.run(['git','commit','-qm','link base'])
        self.base=self.c.git('rev-parse','HEAD');self.c.remote=self.base
        (self.root/'link.txt').unlink()
        with self.assertRaisesRegex(RuntimeError,'DELETION_BASE_NOT_REGULAR_FILE'):
            self.build(self.deletion_manifest('link.txt',rb.sha(b'file.txt')))
        self.assertEqual(self.c.pushes,0)

    def test_commit_hook_cannot_replace_reviewed_deletion(self):
        (self.root/'file.txt').unlink()
        hook=self.root/'.git/hooks/pre-commit'
        hook.write_text('#!/bin/sh\nprintf "replaced\\n" > file.txt\ngit add file.txt\n')
        hook.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError,'COMMITTED_DELETION_DRIFT'):
            self.build(self.deletion_manifest())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_deletion_manifest_duplicate_and_traversal(self):
        for raw in (b'DELETE '+b'a'*64+b'  ../file.txt\n',
                    b'DELETE '+b'a'*64+b'  file.txt\n'+b'a'*64+b'  file.txt\n'):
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

    def test_legacy_job_layout(self):
        self.c.legacy_jobs = True
        self.c.rows = [self.c.row(self.base)]
        self.build(self.args(run_id=RID))

    def test_failed_selection_rejected(self):
        self.c.selection_conclusion = 'failure'
        self.c.rows = [self.c.row(self.base)]
        with self.assertRaisesRegex(RuntimeError, 'APPLICATION_ONLY_JOBS'):
            self.build(self.args(run_id=RID))

    def test_unexpected_job_rejected(self):
        self.c.extra_job = True
        self.c.rows = [self.c.row(self.base)]
        with self.assertRaisesRegex(RuntimeError, 'APPLICATION_ONLY_JOBS'):
            self.build(self.args(run_id=RID))

    def test_wrong_job_selection(self):
        self.c.rows=[self.c.row(self.base)];self.c.bad_jobs=True
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'):self.build(self.args(run_id=RID))

    def test_receipt_digest_drift_preserved(self):
        self.c.rows=[self.c.row(self.base)]
        self.build(self.args(run_id=RID));self.c.digest='b'*64
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT'):self.build(self.args(run_id=RID))
        self.assertEqual(json.loads((self.state/(self.base+'.json')).read_text())['app_image'],rb.IMAGE+'@sha256:'+DIGEST)

    def test_app_and_signer_build_and_resume(self):
        n=self.prepare();n.with_signer=True
        self.assertEqual(self.build(n),rb.IMAGE+'@sha256:'+DIGEST)
        revision=self.c.git('rev-parse','HEAD')
        receipt=self.state/(revision+'.json')
        self.assertEqual(json.loads(receipt.read_text())['signer_image'],rb.SIGNER_IMAGE+'@sha256:'+'c'*64)
        self.assertIn(('docker','buildx','imagetools','inspect',rb.SIGNER_IMAGE+':'+revision),self.c.calls)
        self.assertEqual(self.build(self.args(with_signer=True)),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_BUILD_SCOPE'):self.build(self.args())
        self.c.signer_digest='d'*64
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT:signer_image'):self.build(self.args(with_signer=True))
        self.assertEqual(json.loads(receipt.read_text())['signer_image'],rb.SIGNER_IMAGE+'@sha256:'+'c'*64)

    def test_wrong_signer_step_cannot_be_accepted(self):
        self.c.rows=[self.c.row(self.base)]
        with self.assertRaisesRegex(RuntimeError,'IMAGE_SELECTION_STEPS'):self.build(self.args(run_id=RID,with_signer=True))
        self.assertFalse(any(x[0]=='docker' for x in self.c.calls))
        self.assertFalse((self.state/(self.base+'.json')).exists())
        self.assertEqual(self.build(self.args(run_id=RID)),rb.IMAGE+'@sha256:'+DIGEST)

    def test_unrequested_signer_cannot_be_accepted(self):
        self.c.rows=[self.c.row(self.base)];self.c.with_signer=True
        with self.assertRaisesRegex(RuntimeError,'IMAGE_SELECTION_STEPS'):self.build(self.args(run_id=RID))
        self.assertFalse((self.state/(self.base+'.json')).exists())
        self.assertEqual(self.build(self.args(run_id=RID,with_signer=True)),rb.IMAGE+'@sha256:'+DIGEST)

    def test_commit_only_reuses_reviewed_commit_and_never_builds(self):
        n=self.prepare();n.commit_only=True
        revision=self.build(n)
        self.assertEqual(self.c.git('rev-parse','HEAD'),revision)
        self.assertEqual(self.c.remote,revision)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,0))
        self.assertFalse(any(x[0] in ('gh','docker') for x in self.c.calls))
        self.assertFalse((self.state/(revision+'.json')).exists())
        self.assertEqual(self.build(self.args(with_signer=True)),rb.IMAGE+'@sha256:'+DIGEST)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_commit_only_rejects_revision_and_build_flags(self):
        with self.assertRaisesRegex(RuntimeError,'RELEASE_BUILD_MODE'):self.build(self.args(commit_only=True))
        n=self.prepare();n.commit_only=True;n.with_signer=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_BUILD_MODE'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_old_application_only_receipt_remains_compatible(self):
        self.c.rows=[self.c.row(self.base)]
        self.build(self.args(run_id=RID))
        path=self.state/(self.base+'.json');old=json.loads(path.read_text());del old['with_signer'];path.write_text(json.dumps(old))
        self.assertEqual(self.build(self.args(run_id=RID)),rb.IMAGE+'@sha256:'+DIGEST)
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_BUILD_SCOPE'):self.build(self.args(run_id=RID,with_signer=True))

    def test_shared_web_scope_and_digest_retained(self):
        self.build(self.args(with_signer=True,with_web=True))
        receipt=json.loads((self.state/(self.base+'.json')).read_text())
        self.assertEqual(receipt['web_image'],rb.WEB_IMAGE+'@sha256:'+self.c.web_digest)
        self.assertIn(('docker','buildx','imagetools','inspect',rb.WEB_IMAGE+':'+self.base+'-zoebuild'),self.c.calls)
        self.assertNotIn(('docker','buildx','imagetools','inspect',rb.WEB_IMAGE+':'+self.base),self.c.calls)
        self.assertTrue(receipt['with_web'])
        self.assertEqual(self.c.dispatches,1)
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_BUILD_SCOPE'):self.build(self.args(with_signer=True))
        self.c.web_digest='e'*64
        with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT:web_image'):self.build(self.args(with_signer=True,with_web=True))
        self.assertEqual(self.c.dispatches,1)

    def test_shared_web_adoption_wrong_scope(self):
        self.c.rows=[self.c.row(self.base)]
        with self.assertRaisesRegex(RuntimeError,'SHARED_WEB_SELECTION_STEP'):self.build(self.args(run_id=RID,with_web=True))
        self.assertFalse((self.state/(self.base+'.json')).exists())

    def test_shared_web_commit_only_exclusion(self):
        n=self.prepare();n.commit_only=True;n.with_web=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_BUILD_MODE'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_coordinated_runner_build_and_resume(self):
        self.build(self.args(with_runner=True))
        path=self.state/(self.base+'.json')
        accepted=json.loads(path.read_text())
        self.assertTrue(accepted['with_runner'])
        self.assertEqual(accepted['runner_image'],rb.RUNNER_IMAGE+'@sha256:'+self.c.runner_digest)
        self.assertIn(('docker','buildx','imagetools','inspect',rb.RUNNER_IMAGE+':sha-'+self.base),self.c.calls)
        self.assertNotIn('signer_image',accepted)
        self.assertNotIn('web_image',accepted)
        self.build(self.args(with_runner=True))
        self.assertEqual(self.c.dispatches,1)
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_BUILD_SCOPE'): self.build(self.args())
        self.c.runner_digest='f'*64
        with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT:runner_image'): self.build(self.args(with_runner=True))
        self.assertEqual(json.loads(path.read_text())['runner_image'],accepted['runner_image'])

    def test_runner_acceptance_steps_required(self):
        self.c.rows=[self.c.row(self.base)]
        self.c.with_runner=True
        self.c.bad_runner_steps=True
        with self.assertRaisesRegex(RuntimeError,'RUNNER_ACCEPTANCE_STEPS'): self.build(self.args(run_id=RID,with_runner=True))
        self.assertFalse((self.state/(self.base+'.json')).exists())
        self.assertFalse(any(x[0]=='docker' for x in self.c.calls))

    def test_runner_wrong_scope_rejected(self):
        self.c.rows=[self.c.row(self.base)]
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'): self.build(self.args(run_id=RID,with_runner=True))
        self.assertFalse((self.state/(self.base+'.json')).exists())
        self.c.with_runner=True
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'): self.build(self.args(run_id=RID))
        self.assertFalse((self.state/(self.base+'.json')).exists())

    def test_runner_commit_only_exclusion(self):
        n=self.prepare();n.commit_only=True;n.with_runner=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_BUILD_MODE'): self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_consolidated_hosted_runtime_and_runner(self):
        n=self.prepare();n.with_runner=True;n.with_hosted_runtime=True
        self.build(n)
        revision=self.c.git('rev-parse','HEAD')
        path=self.state/(revision+'.json')
        accepted=json.loads(path.read_text())
        self.assertEqual(accepted['hosted_runtime_image'],rb.HOSTED_RUNTIME_IMAGE+'@sha256:'+self.c.hosted_digest)
        self.assertTrue(accepted['with_hosted_runtime'])
        self.assertEqual(accepted['phase'],'built')
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))
        self.build(self.args(with_runner=True,with_hosted_runtime=True))
        self.assertEqual(self.c.dispatches,1)
        self.c.hosted_digest='b'*64
        with self.assertRaisesRegex(RuntimeError,'DIGEST_DRIFT:hosted_runtime_image'):
            self.build(self.args(with_runner=True,with_hosted_runtime=True))
        self.assertEqual(json.loads(path.read_text())['hosted_runtime_image'],accepted['hosted_runtime_image'])

    def test_hosted_smoke_missing_stops_release(self):
        self.c.hosted_log='REAL_NODE_IMAGE_SMOKE=PASS\n'
        with self.assertRaisesRegex(RuntimeError,'HOSTED_RUNTIME_SMOKE_MISSING:CUSTOM_DOMAIN_IMAGE_SMOKE'):
            self.build(self.args(with_hosted_runtime=True))
        path=self.state/(self.base+'.json')
        self.assertNotEqual(json.loads(path.read_text())['phase'],'built')
        self.assertFalse(any(rb.HOSTED_RUNTIME_IMAGE+':'+self.base in c for c in self.c.calls))
        self.c.hosted_log+='CUSTOM_DOMAIN_IMAGE_SMOKE=PASS\n'
        self.build(self.args(with_hosted_runtime=True))
        self.assertEqual(self.c.dispatches,1)

    def test_hosted_requires_exact_ci_job_steps(self):
        self.c.rows=[self.c.row(self.base)]
        self.c.with_hosted_runtime=True
        self.c.hosted_bad_step=True
        with self.assertRaisesRegex(RuntimeError,'HOSTED_RUNTIME_ACCEPTANCE_STEPS'):
            self.build(self.args(run_id=RID,with_hosted_runtime=True))
        self.c.hosted_bad_step=False
        self.c.hosted_bad_job=True
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'):
            self.build(self.args(run_id=RID,with_hosted_runtime=True))
        self.assertFalse((self.state/(self.base+'.json')).exists())
        self.c.hosted_bad_job=False
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'):
            self.build(self.args(run_id=RID))
        self.c.with_hosted_runtime=False
        with self.assertRaisesRegex(RuntimeError,'APPLICATION_ONLY_JOBS'):
            self.build(self.args(run_id=RID,with_hosted_runtime=True))

    def test_hosted_reusable_job_skipped(self):
        self.c.rows=[self.c.row(self.base)]
        for name in ('hosted-runtime',rb.HOSTED_RUNTIME_JOB):
            self.c.hosted_skipped_job=name
            self.build(self.args(run_id=RID))
        self.assertEqual(self.c.dispatches,0)

    def test_hosted_scope_and_commit_only_exclusion(self):
        n=self.prepare();n.commit_only=True;n.with_hosted_runtime=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_BUILD_MODE'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def auto_args(self, **kwargs):
        n=self.args(**kwargs);n.revision=None;n.auto=True
        return n

    def auto_file(self, name='apps/zoebuild/reviewed.ts', value='const value = 1;\n'):
        path=self.root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(value)
        return path

    def auto_commit(self,name,value='const value = 1;\n'):
        self.auto_file(name,value);self.c.run(['git','add',name]);self.c.run(['git','commit','-qm','reviewed change']);return self.c.git('rev-parse','HEAD')

    def test_auto_discovers_ahead_history_and_dirty_source(self):
        first=self.auto_commit('zoe-infra/hosts/zoebuild/first.py')
        second=self.auto_commit('zoe-infra/hosts/zoebuild/second.py')
        self.auto_file()
        n=self.auto_args(with_hosted_runtime=True)
        self.build(n)
        revision=self.c.git('rev-parse','HEAD')
        self.assertEqual(self.c.git('rev-parse','HEAD^'),second)
        self.assertEqual(self.c.remote,revision)
        source=list(self.state.glob('source-*.json'))
        self.assertEqual(len(source),1)
        record=json.loads(source[0].read_text());self.assertEqual(record['ahead'],[first,second])
        self.assertIn('apps/zoebuild/reviewed.ts',record['manifest'])
        self.assertEqual(self.c.dispatches,1)
        gates=[call for call in self.c.calls if call[0] in ('pnpm','bash','node')]
        self.assertEqual(len(gates),31)
        self.assertEqual([call[-1] for call in gates[-4:]],['release-preflight-self-test','release-prepare-self-test','release-stage-hosted-self-test','release-automation-self-test'])
        self.build(self.auto_args(with_hosted_runtime=True))
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_auto_defaults_to_complete_candidate_scope_and_resumes_existing_scope(self):
        self.build(self.auto_args())
        self.assertTrue(all((self.c.with_signer,self.c.with_web,self.c.with_runner,self.c.with_hosted_runtime)))
        self.assertEqual(self.c.dispatches,1)
        self.build(self.auto_args())
        self.assertEqual(self.c.dispatches,1)

    def test_auto_resumes_previously_narrow_scope(self):
        self.build(self.auto_args(with_hosted_runtime=True))
        self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,1))
        self.assertTrue(self.c.with_hosted_runtime)
        self.assertFalse(self.c.with_runner)

    def test_auto_redirect_migration_requires_coordinated_rollout_before_build(self):
        path='packages/db/prisma/migrations/20261220130000_zoebuild_domain_redirects/migration.sql'
        self.auto_file(path)
        with self.assertRaisesRegex(RuntimeError,'DOMAIN_REDIRECT_ROLLOUT_REQUIRED'):self.build(self.auto_args())
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        self.assertFalse(any(c[0] in ('pnpm','bash','node') for c in self.c.calls))

    def test_auto_includes_admin_source_and_retains_sensitive_path_guards(self):
        self.auto_file('apps/admin/src/features/platform/approved.tsx')
        self.auto_file('apps/admin/.env.production')
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_PATH'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        (self.root/'apps/admin/.env.production').unlink()
        self.build(self.auto_args())
        record=json.loads(next(self.state.glob('source-*.json')).read_text())
        self.assertIn('apps/admin/src/features/platform/approved.tsx',record['manifest'])
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_auto_enrolls_exact_shared_policy_source_only(self):
        for name in (
            'apps/student/src/components/learner-workspace/appAdapter.tsx',
            'apps/student/src/legacy-web/lib/ide/workspacePolicy.test.ts',
            'apps/student/src/legacy-web/lib/review/api/progress/schemas.ts',
            'scripts/check-zoebuild-hosting-policy.mjs',
            'scripts/check-zoebuild-hosting-policy.test.mjs',
            'scripts/isolated-billing-cluster.mjs',
            'scripts/isolated-billing-cluster.test.mjs',
            'scripts/run-isolated-billing-postgres.mjs',
        ):
            rb.automatic_path(name)
        for name in ('scripts/unknown.mjs','apps/student/src/unknown.ts'):
            with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_PATH'):
                rb.automatic_path(name)
        for name in ('scripts/.env.production','apps/student/.env'):
            with self.assertRaisesRegex(RuntimeError,'UNSAFE_PATH'):
                rb.automatic_path(name)

    def test_review_only_validates_full_source_without_commit_push_or_ci(self):
        from application_update import DOMAIN_REDIRECT_MIGRATION,DOMAIN_REDIRECT_MIGRATION_SHA
        path='packages/db/prisma/migrations/'+DOMAIN_REDIRECT_MIGRATION+'/migration.sql'
        self.auto_file(path,'ALTER TABLE "BuildProject" ADD COLUMN "domainRedirects" JSONB;\n')
        self.assertEqual(rb.sha((self.root/path).read_bytes()),DOMAIN_REDIRECT_MIGRATION_SHA)
        self.auto_file()
        n=self.auto_args();n.review_only=True
        self.assertEqual(self.build(n),self.base)
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        receipt=json.loads(next(self.state.glob('review-*.json')).read_text())
        self.assertEqual(receipt['reviewed_migrations'],[{'name':DOMAIN_REDIRECT_MIGRATION,'sha256':DOMAIN_REDIRECT_MIGRATION_SHA}])
        self.assertFalse(receipt['activation_authorized']);self.assertFalse(receipt['commit_authorized'])
        self.assertIn(path,receipt['source']['manifest'])
        self.assertFalse(list(self.state.glob('source-*.json')))
        self.assertTrue(any(call[0]=='pnpm' for call in self.c.calls))
        # Review evidence never unlocks the production build guard.
        with self.assertRaisesRegex(RuntimeError,'DOMAIN_REDIRECT_ROLLOUT_REQUIRED'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_managed_binary_migration_review_and_candidate_only(self):
        from application_update import MANAGED_BINARY_SIZE_MIGRATION,MANAGED_BINARY_SIZE_MIGRATION_SHA
        path='packages/db/prisma/migrations/'+MANAGED_BINARY_SIZE_MIGRATION+'/migration.sql'
        self.auto_file(path,'-- Align the durable managed-binary upload journal with the canonical\n-- ZoeBuild resource policy (ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes).\n-- The previous 20 MiB database ceiling rejected valid 20–64 MiB uploads\n-- after application validation and quota reservation.\nALTER TABLE "BuildManagedBinaryUploadIntent"\n  DROP CONSTRAINT "BuildManagedBinaryUploadIntent_byteLength_check",\n  ADD CONSTRAINT "BuildManagedBinaryUploadIntent_byteLength_check"\n    CHECK ("byteLength" > 0 AND "byteLength" <= 67108864);\n')
        self.assertEqual(rb.sha((self.root/path).read_bytes()),MANAGED_BINARY_SIZE_MIGRATION_SHA)
        review=self.auto_args();review.review_only=True
        self.assertEqual(self.build(review),self.base)
        receipt=json.loads(next(self.state.glob('review-*.json')).read_text())
        self.assertEqual(receipt['reviewed_migrations'],[{'name':MANAGED_BINARY_SIZE_MIGRATION,'sha256':MANAGED_BINARY_SIZE_MIGRATION_SHA}])
        self.assertFalse(receipt['commit_authorized']);self.assertFalse(receipt['activation_authorized'])
        with self.assertRaisesRegex(RuntimeError,'MANAGED_BINARY_MIGRATION_ROLLOUT_REQUIRED'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)
        original=(self.root/path).read_bytes()
        (self.root/path).write_text('altered')
        with self.assertRaisesRegex(RuntimeError,'MIGRATION_PIN'):self.build(review)
        (self.root/path).write_bytes(original)
        n=self.auto_args();n.candidate_only=True
        self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_hosted_bundle_migration_is_pinned_for_review_and_candidate_only(self):
        name=rb.HOSTED_BUNDLE_IDENTITY_MIGRATION
        path='packages/db/prisma/migrations/'+name+'/migration.sql'
        file=self.auto_file(path,'-- A compiled artifact hash identifies output files, not the complete hosted\n-- bundle (which also binds the snapshot and runtime dependency receipt).\n-- Keep all existing rows, IDs, object paths and deployment foreign keys intact.\n-- One atomic statement installs the replacement uniqueness rule before dropping\n-- the old one. The existing static publisher continues to use outputPath=dist.\nDO $$\nBEGIN\n  CREATE UNIQUE INDEX "BuildArtifact_bundle_identity_key"\n    ON "BuildArtifact" ("buildProjectId", "sourceVersion", "artifactHash", "outputPath");\n  DROP INDEX "BuildArtifact_buildProjectId_sourceVersion_artifactHash_key";\nEND $$;\n')
        original=file.read_bytes()
        self.assertEqual(rb.sha(original),rb.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA)
        with self.assertRaisesRegex(RuntimeError,'HOSTED_BUNDLE_MIGRATION_ROLLOUT_REQUIRED'):
            self.build(self.auto_args())
        review=self.auto_args();review.review_only=True
        self.assertEqual(self.build(review),self.base)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        receipt=json.loads(next(self.state.glob('review-*.json')).read_text())
        self.assertEqual(receipt['reviewed_migrations'],[{'name':name,'sha256':rb.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA}])
        self.assertFalse(receipt['commit_authorized']);self.assertFalse(receipt['activation_authorized'])
        n=self.auto_args();n.candidate_only=True
        file.write_bytes(original+b'-- drift\n')
        with self.assertRaisesRegex(RuntimeError,'MIGRATION_PIN'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        file.write_bytes(original)
        self.build(n)
        revision=self.c.git('rev-parse','HEAD')
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))
        receipt=json.loads((self.state/(revision+'.json')).read_text())
        for key in ('app_image','signer_image','web_image','runner_image','hosted_runtime_image'):self.assertIn(key,receipt)
        source=json.loads(next(self.state.glob('source-*.json')).read_text())
        self.assertTrue(source['candidate_only']);self.assertFalse(source['activation_authorized'])
        self.assertEqual(source['reviewed_migrations'],[{'name':name,'sha256':rb.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA}])

    def test_candidate_only_builds_all_images_and_does_not_authorize_activation(self):
        from application_update import DOMAIN_REDIRECT_MIGRATION
        path='packages/db/prisma/migrations/'+DOMAIN_REDIRECT_MIGRATION+'/migration.sql'
        self.auto_file(path,'ALTER TABLE "BuildProject" ADD COLUMN "domainRedirects" JSONB;\n')
        self.auto_file('apps/admin/src/features/platform/approved.tsx')
        n=self.auto_args();n.candidate_only=True
        self.build(n)
        revision=self.c.git('rev-parse','HEAD')
        self.assertNotEqual(revision,self.base)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))
        receipt=json.loads((self.state/(revision+'.json')).read_text())
        for key in ('app_image','signer_image','web_image','runner_image','hosted_runtime_image'):self.assertIn(key,receipt)
        review=json.loads(next(self.state.glob('source-*.json')).read_text())
        self.assertTrue(review['candidate_only']);self.assertFalse(review['activation_authorized'])
        self.assertEqual(review['reviewed_migrations'][0]['name'],DOMAIN_REDIRECT_MIGRATION)
        self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_candidate_only_refuses_unreviewed_migration_and_combined_activation(self):
        from application_update import DOMAIN_REDIRECT_MIGRATION
        path='packages/db/prisma/migrations/'+DOMAIN_REDIRECT_MIGRATION+'/migration.sql'
        self.auto_file(path,'ALTER TABLE "BuildProject" ADD COLUMN "domainRedirects" JSONB;\n')
        for attr in ('stage_hosted','bind_hosted','activate','review_only','with_web','commit_only'):
            n=self.auto_args();n.candidate_only=True;setattr(n,attr,True)
            with self.assertRaisesRegex(RuntimeError,'CANDIDATE_ONLY_SCOPE'):self.build(n)
        (self.root/path).write_text('altered')
        n=self.auto_args();n.candidate_only=True
        with self.assertRaisesRegex(RuntimeError,'MIGRATION_PIN'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)

    def test_review_only_rejects_altered_migration_other_migrations_and_activation(self):
        from application_update import DOMAIN_REDIRECT_MIGRATION
        path='packages/db/prisma/migrations/'+DOMAIN_REDIRECT_MIGRATION+'/migration.sql'
        self.auto_file(path,'altered')
        n=self.auto_args();n.review_only=True
        with self.assertRaisesRegex(RuntimeError,'MIGRATION_PIN'):self.build(n)
        (self.root/path).unlink()
        self.auto_file('packages/db/prisma/migrations/20261221000000_unknown/migration.sql')
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_MIGRATION_SCOPE'):self.build(n)
        n.activate=True
        with self.assertRaisesRegex(RuntimeError,'REVIEW_ONLY_SCOPE'):self.build(n)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))
        self.assertFalse(list(self.state.glob('review-*.json')))

    def test_auto_regression_includes_admin_web_runner_renderer_and_renewal(self):
        rb.automatic_regression(self.c)
        calls=self.c.calls
        for command in (
            ('node','--experimental-strip-types','scripts/check-zoebuild-hosting-policy.mjs','--check'),
            ('node','--experimental-strip-types','--test','scripts/check-zoebuild-hosting-policy.test.mjs'),
            ('node','--test','scripts/isolated-billing-cluster.test.mjs'),
            ('node','--experimental-strip-types','--test','apps/zoebuild/scripts/zoebuild-seo-image-autosave.test.mjs'),
            ('pnpm','--filter','@zoeskoul/build-contracts','test'),
            ('pnpm','--filter','@zoeskoul/build-executor-contracts','test'),
            ('pnpm','--filter','@zoeskoul/build-application','test'),
            ('pnpm','--filter','@zoeskoul/build-preparation','test'),
            ('pnpm','exec','vitest','run','packages/learner-workspace/src/lib/ide/ideProductConfig.test.ts'),
            ('pnpm','--dir','apps/student','typecheck'),
            ('bash','zoe-infra/hosts/zoebuild/deploy.sh','hosted-renewal-self-test'),
            ('pnpm','--dir','packages/platform-server','typecheck'),
            ('pnpm','--dir','apps/admin','exec','vitest','run','src'),
            ('pnpm','--dir','apps/admin','typecheck'),
            ('pnpm','--dir','apps/web','exec','vitest','run','builder-capabilities/route.test.ts'),
            ('pnpm','--dir','apps/web','typecheck'),
            ('pnpm','--dir','apps/runner','exec','vitest','run','src'),
            ('pnpm','--dir','apps/runner','typecheck'),
            ('pnpm','--dir','packages/lesson-renderer','test'),
            ('pnpm','--dir','packages/lesson-renderer','typecheck'),
            ('node','--test','apps/zoebuild/scripts/zoebuild-worker-platform-identity.test.cjs',
             'apps/zoebuild/scripts/zoebuild-hosted-renewal-service.test.cjs'),
        ):self.assertIn(command,calls)

    def test_auto_failed_gate_preserves_dirty_source(self):
        self.auto_file();self.c.auto_gate_failure=True
        with self.assertRaisesRegex(RuntimeError,'FIXTURE_GATE_FAILED'):self.build(self.auto_args())
        self.assertEqual(self.c.git('rev-parse','HEAD'),self.base)
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_refuses_source_drift_during_gates(self):
        self.auto_file();self.c.auto_gate_mutation=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_AUTO_SOURCE_DRIFT'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_denies_unknown_and_secret_paths(self):
        path=self.auto_file('unreviewed.txt')
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_PATH'):self.build(self.auto_args())
        path.unlink()
        self.auto_file('apps/zoebuild/.env.production')
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_PATH'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_denies_prior_unreviewed_commit(self):
        self.auto_commit('unreviewed.txt')
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED_PATH'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_refuses_remote_drift(self):
        self.c.auto_fetch_drift=True
        with self.assertRaisesRegex(RuntimeError,'RELEASE_AUTO_REMOTE_DRIFT'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_clean_behind_fast_forwards(self):
        remote=self.auto_commit('apps/zoebuild/remote.ts');self.c.remote=remote
        self.c.run(['git','reset','--hard',self.base]) # disposable fixture only
        self.build(self.auto_args())
        self.assertEqual(self.c.git('rev-parse','HEAD'),remote)
        self.assertEqual(self.c.pushes,0)

    def test_auto_dirty_behind_and_divergence_stop(self):
        remote=self.auto_commit('apps/zoebuild/remote.ts');self.c.remote=remote
        self.c.run(['git','reset','--hard',self.base]) # disposable fixture only
        path=self.auto_file()
        with self.assertRaisesRegex(RuntimeError,'RELEASE_AUTO_BEHIND_DIRTY'):self.build(self.auto_args())
        path.unlink()
        self.auto_commit('apps/zoebuild/local.ts')
        with self.assertRaisesRegex(RuntimeError,'RELEASE_AUTO_DIVERGED_OR_BEHIND'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_staged_changes_are_not_silently_released(self):
        self.auto_file();self.c.run(['git','add','apps/zoebuild/reviewed.ts'])
        with self.assertRaisesRegex(RuntimeError,'RELEASE_AUTO_STAGED_CHANGES'):self.build(self.auto_args())
        self.assertEqual((self.c.pushes,self.c.dispatches),(0,0))

    def test_auto_deletion_retains_original_pin(self):
        previous=self.auto_commit('apps/zoebuild/old.ts');self.c.remote=previous
        (self.root/'apps/zoebuild/old.ts').unlink()
        self.build(self.auto_args())
        self.assertEqual(self.c.git('ls-tree','--name-only','HEAD','apps/zoebuild/old.ts'),'')
        self.assertEqual((self.c.pushes,self.c.dispatches),(1,1))

    def test_multiple_runs_require_id(self):
        self.c.rows=[self.c.row(self.base),dict(self.c.row(self.base),databaseId=23456,url=f'https://github.com/{rb.REPO}/actions/runs/23456')]
        with self.assertRaisesRegex(RuntimeError,'MULTIPLE_RUNS'):self.build(self.args())
        self.assertEqual(self.c.dispatches,0)


if __name__=='__main__':
    result=unittest.TextTestRunner(verbosity=1).run(unittest.defaultTestLoader.loadTestsFromTestCase(Tests))
    if not result.wasSuccessful(): raise SystemExit(1)
    print(f'RELEASE_BUILD_SELF_TEST=PASS ({result.testsRun} tests; disposable Git, mocked remote/CI/registry; no host access)')
