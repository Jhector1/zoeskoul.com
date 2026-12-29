"""Offline tests of actual selection shell, evidence binding and fail-closed scope."""
import importlib.util
import os
from pathlib import Path
import subprocess
import textwrap
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('candidate', HERE / 'record-coordinated-candidate.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
REV = 'a' * 40


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.env = {'GITHUB_SHA': REV, 'GITHUB_REF': 'refs/heads/main',
                    'GITHUB_REPOSITORY': m.build.REPO, 'GITHUB_EVENT_NAME': 'workflow_dispatch',
                    'GITHUB_RUN_ID': '12345', 'GITHUB_RUN_ATTEMPT': '1'}
        self.registry = {}
        for i, (repo, suffix, var) in enumerate(m.COMPONENTS.values()):
            digest = 'sha256:' + str(i) * 64
            self.env[var] = digest
            self.registry[repo + ':' + REV + suffix] = digest
            self.registry[repo + '@' + digest] = digest

    def create(self):
        return m.candidate(self.env, REV, self.registry.__getitem__)

    def test_all_five_pins_and_no_authorization(self):
        c = self.create()
        self.assertEqual(set(c['images']), set(m.COMPONENTS))
        self.assertIs(c['activation_authorized'], False)
        self.assertEqual(c['activation_blockers'], [m.build.COORDINATED_CUTOVER_BLOCKER])
        self.assertTrue(all(tag.endswith('-coordinated') for tag in c['tags'].values()))
        self.assertEqual(c['payment_build_origins']['builder'], 'https://build.zoeskoul.com')

    def test_identity_denials(self):
        for var, value in [('GITHUB_REF', 'refs/heads/staging/v19-accounts-payment'),
                           ('GITHUB_EVENT_NAME', 'push'), ('GITHUB_SHA', 'b'*40),
                           ('GITHUB_REPOSITORY', 'other/repo'), ('GITHUB_RUN_ATTEMPT', '0')]:
            with self.subTest(var=var):
                original = self.env[var]
                self.env[var] = value
                with self.assertRaisesRegex(RuntimeError, 'CI_IDENTITY'):
                    self.create()
                self.env[var] = original

    def test_missing_or_bad_digest(self):
        for _, _, var in m.COMPONENTS.values():
            with self.subTest(var=var):
                original = self.env[var]
                self.env[var] = ''
                with self.assertRaisesRegex(RuntimeError, 'IMAGE_DIGEST'):
                    self.create()
                self.env[var] = original

    def test_registry_pin_mismatch(self):
        for ref in self.registry.copy():
            with self.subTest(ref=ref):
                old = self.registry[ref]
                self.registry[ref] = 'sha256:' + 'f'*64
                with self.assertRaisesRegex(RuntimeError, 'REGISTRY_PIN'):
                    self.create()
                self.registry[ref] = old

    def test_concurrent_tag_change(self):
        seen = set()
        def inspect(ref):
            if ref in seen:
                return 'sha256:' + 'f'*64
            seen.add(ref)
            return self.registry[ref]
        with self.assertRaisesRegex(RuntimeError, 'TAG_DRIFT'):
            m.candidate(self.env, REV, inspect)


class SelectionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        workflow = (m.ROOT / '.github/workflows/build-zoebuild-image.yml').read_text()
        cls.selection = textwrap.dedent(workflow.split('      - name: Validate image selection\n',1)[1]
                                        .split('        run: |\n',1)[1].split('\n  images:',1)[0])
        cls.workflow = workflow

    def invoke(self, **changes):
        env = {**os.environ, 'GITHUB_REF': 'refs/heads/main',
               'APPLICATION_ONLY':'true','RUNNER_ONLY':'false','INCLUDE_SIGNER':'true',
               'INCLUDE_WEB':'true','INCLUDE_RUNNER':'false','INCLUDE_HOSTED_RUNTIME':'false',
               'NATIVE_HMR':'true','PRODUCTION_ACCOUNTS_PAYMENT':'true',
               'PAYMENT_NODE_IMAGE':'node@sha256:'+'1'*64, **changes}
        return subprocess.run(['bash','-c',self.selection], env=env, capture_output=True, text=True)

    def test_production_exact_scope(self):
        self.assertEqual(self.invoke().returncode, 0)
        for key in ('APPLICATION_ONLY','INCLUDE_SIGNER','INCLUDE_WEB','NATIVE_HMR'):
            with self.subTest(key=key):
                self.assertNotEqual(self.invoke(**{key:'false'}).returncode, 0)
        for key in ('RUNNER_ONLY','INCLUDE_RUNNER','INCLUDE_HOSTED_RUNTIME'):
            with self.subTest(key=key):
                self.assertNotEqual(self.invoke(**{key:'true'}).returncode, 0)
        self.assertNotEqual(self.invoke(PAYMENT_NODE_IMAGE='node:latest').returncode, 0)
        self.assertNotEqual(self.invoke(GITHUB_REF='refs/heads/staging/v19-accounts-payment').returncode, 0)

    def test_existing_scopes(self):
        self.assertEqual(self.invoke(PRODUCTION_ACCOUNTS_PAYMENT='false', PAYMENT_NODE_IMAGE='').returncode, 0)
        self.assertEqual(self.invoke(PRODUCTION_ACCOUNTS_PAYMENT='false', GITHUB_REF='refs/heads/staging/v19-accounts-payment').returncode, 0)
        self.assertEqual(self.invoke(PRODUCTION_ACCOUNTS_PAYMENT='false', GITHUB_REF='refs/heads/staging/v16d4h-stripe', INCLUDE_SIGNER='false').returncode, 0)
        self.assertNotEqual(self.invoke(PRODUCTION_ACCOUNTS_PAYMENT='false', GITHUB_REF='refs/heads/other').returncode, 0)

    def test_canonical_origins_and_step(self):
        config = (m.ROOT / 'packages/app-config/src/index.ts').read_text()
        self.assertIn('productionOrigin: "https://build.zoeskoul.com"', config)
        self.assertIn('productionOrigin: "https://zoeskoul.com"', config)
        self.assertIn("inputs.production_accounts_payment && 'https://build.zoeskoul.com' || 'https://zoebuild.test'", self.workflow)
        self.assertIn(m.build.COORDINATED_CANDIDATE_STEP, self.workflow)


if __name__ == '__main__':
    unittest.main(verbosity=2)
