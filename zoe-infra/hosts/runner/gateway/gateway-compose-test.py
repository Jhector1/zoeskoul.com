#!/usr/bin/env python3
"""Hermetic selection tests. No Docker daemon, network or live credentials."""
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent


class GatewayComposeTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.tls = self.root / 'tls'
        self.tls.mkdir()
        for filename in ('origin.pem', 'origin.key', 'ca.pem'):
            (self.tls / filename).touch()
        self.sock = socket.socket(socket.AF_UNIX)
        self.addCleanup(self.sock.close)
        self.sock.bind(str(self.root / 'gateway.sock'))
        self.helper = self.root / 'gateway-compose.sh'
        self.helper.write_text((ROOT / self.helper.name).read_text().replace(
            '/opt/zoeskoul/secrets/zoebuild-public-origin-tls', str(self.tls)
        ).replace('/var/lib/zoebuild-hosting-ingress/gateway.sock', str(self.root / 'gateway.sock')))

    def select(self, mode='false', **changes):
        env = {**os.environ, 'ZOEBUILD_PUBLIC_INGRESS': mode,
               'ZOEBUILD_NATIVE_PREVIEW_INGRESS': 'false',
               'RUNNER_DOMAIN': 'runner.zoeskoul.com', 'JUDGE0_DOMAIN': 'judge0.zoeskoul.com',
               'COMPOSE_PROJECT_NAME': 'zoeskoul-runner-gateway', 'GATEWAY_SCHEME': 'https',
               'MOCK_IDS': '', 'MOCK_MOUNTS': '', 'MOCK_DOCKER_STATUS': '0',
               'MOCK_INSPECT_STATUS': '0', 'MOCK_SYSTEMCTL_STATUS': '0', **changes}
        return subprocess.run(['bash', '-ec', '''
docker() {
    case "$1" in
      ps) printf '%s' "$MOCK_IDS"; return "$MOCK_DOCKER_STATUS";;
      inspect) printf '%s' "$MOCK_MOUNTS"; return "$MOCK_INSPECT_STATUS";;
      *) return 99;;
    esac
}
systemctl() { return "$MOCK_SYSTEMCTL_STATUS"; }
. "$1"
gateway_compose
printf '%s\\n' "${GATEWAY_COMPOSE[@]}"
''', '--', str(self.helper)], env=env, capture_output=True, text=True)

    def assert_denied(self, result, marker=None):
        self.assertNotEqual(result.returncode, 0)
        if marker:
            self.assertIn(marker, result.stderr)
        self.assertNotIn('compose.public.yml', result.stdout)

    def test_base_selection(self):
        result = self.select()
        self.assertEqual(result.returncode, 0)
        self.assertNotIn('compose.public.yml', result.stdout)

    def test_existing_base_gateway(self):
        self.assertEqual(self.select(MOCK_IDS='old', MOCK_MOUNTS='/data\n/config').returncode, 0)

    def test_refuses_to_drop_existing_public_ingress(self):
        self.assert_denied(self.select(MOCK_IDS='old', MOCK_MOUNTS='/data\n/run/zoebuild-hosting-ingress\n'), 'PUBLIC_INGRESS_ALREADY_CONFIGURED')

    def test_refuses_docker_failure(self):
        self.assert_denied(self.select(MOCK_DOCKER_STATUS='1'))
        self.assert_denied(self.select(MOCK_IDS='old', MOCK_INSPECT_STATUS='1'))

    def test_public_selection(self):
        result = self.select('true')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.splitlines()[-2:], ['-f', 'compose.public.yml'])

    def test_native_preview_selection_requires_distinct_protected_credential(self):
        good='private-native-preview-edge-secret-2026-value'
        result=self.select('true',ZOEBUILD_NATIVE_PREVIEW_INGRESS='true',ZOEBUILD_NATIVE_PREVIEW_EDGE_SHARED_SECRET=good)
        self.assertEqual(result.returncode,0,result.stderr)
        for secret in ('','short','replace-with-private-edge-secret','contains space but is deliberately long enough'):
            self.assert_denied(self.select('true',ZOEBUILD_NATIVE_PREVIEW_INGRESS='true',ZOEBUILD_NATIVE_PREVIEW_EDGE_SHARED_SECRET=secret),'NATIVE_PREVIEW_EDGE_SECRET_INVALID')

    def test_refuses_ambiguous_native_preview_selection(self):
        self.assert_denied(self.select('true',ZOEBUILD_NATIVE_PREVIEW_INGRESS='yes'),'NATIVE_PREVIEW_INGRESS_SELECTION_INVALID')

    def test_refuses_non_https(self):
        self.assert_denied(self.select('true', GATEWAY_SCHEME='http'), 'PUBLIC_INGRESS_REQUIRES_HTTPS')

    def test_refuses_domain_overlap(self):
        for key in ('RUNNER_DOMAIN', 'JUDGE0_DOMAIN'):
            for host in ('zoebuild.site', 'a.zoebuild.site', 'A.ZOEBUILD.SITE.'):
                self.assert_denied(self.select('true', **{key: host}), 'PUBLIC_INGRESS_DOMAIN_OVERLAP')

    def test_refuses_missing_key(self):
        (self.tls / 'origin.key').unlink()
        self.assert_denied(self.select('true'), 'PUBLIC_INGRESS_PREREQUISITES_MISSING')

    def test_refuses_missing_socket(self):
        (self.root / 'gateway.sock').unlink()
        self.assert_denied(self.select('true'), 'PUBLIC_INGRESS_PREREQUISITES_MISSING')

    def test_refuses_inactive_gateway_or_socket(self):
        self.assert_denied(self.select('true', MOCK_SYSTEMCTL_STATUS='1'))

    def test_refuses_ambiguous_selection(self):
        self.assert_denied(self.select('yes'), 'PUBLIC_INGRESS_SELECTION_INVALID')


if __name__ == '__main__':
    unittest.main(verbosity=2)
