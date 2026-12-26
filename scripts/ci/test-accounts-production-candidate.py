#!/usr/bin/env python3
"""Offline regression checks for Accounts enrollment and immutable promotion."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]

def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

promotion = load('promotion', 'scripts/ci/verify-image-build-checks.py')
retention = load('retention', 'zoe-infra/production/image_retention.py')

class CandidateTests(unittest.TestCase):
    def test_accounts_requires_smoke(self):
        def step(name, conclusion='success'):
            return dict(name=name, status='completed', conclusion=conclusion)
        name = promotion.JOB_NAMES['accounts']
        job = dict(name=name, status='completed', conclusion='success',
                   steps=[step(s) for s in promotion.REQUIRED_STEPS])
        self.assertFalse(promotion.successful_job(job, name))
        job['steps'].append(step('Verify isolated Accounts candidate', 'failure'))
        self.assertFalse(promotion.successful_job(job, name))
        job['steps'][-1]['conclusion'] = 'success'
        self.assertTrue(promotion.successful_job(job, name))
        job['steps'].append(step('Verify isolated Accounts candidate'))
        self.assertFalse(promotion.successful_job(job, name))

    def test_smoke_digest_must_match_exact_attributed_step(self):
        digest = 'sha256:' + 'a'*64
        line = ('Build accounts image\tVerify isolated Accounts candidate\t'
                '2026-12-25T00:00:00Z ACCOUNTS_SMOKE_DIGEST=' + digest)
        self.assertTrue(promotion.accounts_smoke_matches(line, digest))
        for raw in ('', line.replace('Build accounts image', 'Build web image'),
                    line.replace('Verify isolated Accounts candidate', 'UNKNOWN STEP'),
                    line+'\n'+line, line+'extra'):
            self.assertFalse(promotion.accounts_smoke_matches(raw, digest))
        self.assertFalse(promotion.accounts_smoke_matches(line, 'sha256:'+'b'*64))

    def test_smoke_log_lookup_requires_successful_exact_digest(self):
        digest = 'sha256:'+'a'*64
        with patch.object(promotion.subprocess, 'run') as run:
            run.return_value.stdout = ('Build accounts image\tVerify isolated Accounts candidate\t'
                                       '2026-12-25T00:00:00Z ACCOUNTS_SMOKE_DIGEST='+digest)
            self.assertTrue(promotion.verify_accounts_digest('owner/repo','token',123,{'id':456},digest))
            self.assertIn('456',run.call_args.args[0])
            run.side_effect = promotion.subprocess.TimeoutExpired('gh',60)
            self.assertFalse(promotion.verify_accounts_digest('owner/repo','token',123,{'id':456},digest))
        self.assertFalse(promotion.verify_accounts_digest('owner/repo','token',123,{},digest))

    def test_full_gate_rejects_missing_mismatched_or_duplicate_evidence(self):
        sha = 'b'*40
        digest = 'sha256:'+'a'*64
        row = dict(head_sha=sha, head_branch='main', event='push', status='completed',
                   id=123, path='.github/workflows/build-images.yml')
        job = dict(id=456, name=promotion.JOB_NAMES['accounts'], status='completed', conclusion='success',
                   steps=[dict(name=s, status='completed', conclusion='success') for s in
                          (*promotion.REQUIRED_STEPS, 'Verify isolated Accounts candidate')])
        env = {'ACCOUNTS_EXPECTED_DIGEST':digest}
        with patch.object(promotion,'require_environment',return_value=(sha,'accounts','owner/repo','token','https://api.github.com')), \
             patch.dict(promotion.os.environ,env,clear=True), \
             patch.object(promotion,'collect_pages',side_effect=[[row],[job]]), \
             patch.object(promotion,'verify_accounts_digest',return_value=False):
            with self.assertRaises(promotion.GateError): promotion.verify()
        with patch.object(promotion,'require_environment',return_value=(sha,'accounts','owner/repo','token','https://api.github.com')), \
             patch.dict(promotion.os.environ,env,clear=True), \
             patch.object(promotion,'collect_pages',side_effect=[[row],[job,job]]), \
             patch.object(promotion,'verify_accounts_digest',return_value=True):
            with self.assertRaises(promotion.GateError): promotion.verify()
        with patch.object(promotion,'require_environment',return_value=(sha,'accounts','owner/repo','token','https://api.github.com')), \
             patch.dict(promotion.os.environ,env,clear=True), \
             patch.object(promotion,'collect_pages',side_effect=[[row],[job]]), \
             patch.object(promotion,'verify_accounts_digest',return_value=True) as verify:
            promotion.verify()
            verify.assert_called_once_with('owner/repo','token',123,job,digest)

    def test_other_images_unchanged(self):
        for name in ('web', 'runner', 'runtime'):
            job = dict(name=promotion.JOB_NAMES[name], status='completed', conclusion='success',
                       steps=[dict(name=s, status='completed', conclusion='success') for s in promotion.REQUIRED_STEPS])
            self.assertTrue(promotion.successful_job(job, job['name']))

    def test_optional_web_enrollment(self):
        with patch.object(retention, 'output', return_value='zoeskoul-web') as out:
            self.assertNotIn('accounts', retention.strict_platform_groups('web', {}))
            self.assertIn('accounts', retention.strict_platform_groups('web', {'zoeskoul-accounts': {}}))
            out.assert_called_with(retention.D + ['ps', '-a', '--format', '{{.Names}}'])
        with patch.object(retention, 'output', return_value='zoeskoul-web\nzoeskoul-accounts'):
            self.assertEqual(retention.strict_platform_groups('web', {})['accounts'], ('zoeskoul-accounts',))
        with patch.object(retention, 'output', side_effect=AssertionError('no infra probe')):
            self.assertNotIn('accounts', retention.strict_platform_groups('infra', {}))
        self.assertEqual(retention.strict_platform_repository('accounts', {}), 'ghcr.io/jhector1/zoeskoul-accounts')

    def test_accounts_retention_pair_and_protected_reference(self):
        repo = retention.ACCOUNTS_REPOSITORY
        a,b,c,d = ['sha256:'+str(i)*64 for i in range(1,5)]
        rows = [dict(Id=i, RepoTags=[], RepoDigests=[repo+'@'+i]) for i in (a,b,c,d)]
        r = retention.plan(repo, rows, [a,d], [a], [b], accepted=True,
                           track_pairs={'zoeskoul-accounts': [a,b]})
        self.assertEqual({x['image_id'] for x in r['images'] if x['action']=='eligible-after-revalidation'}, {c})
        self.assertFalse(r['deletion_performed'])

if __name__ == '__main__':
    unittest.main()
