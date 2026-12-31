"""Offline contract tests: fake tool binaries, no database or credentials."""
from pathlib import Path
import os
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
MODULE = runpy.run_path(str(HERE / 'postgres-policy.py'))
POLICY = MODULE['load_policy']()


class CanonicalPolicy(unittest.TestCase):
    def tools(self, directory, major, mismatch=None):
        for name in POLICY['requiredLocalTools']:
            tool = Path(directory) / name
            actual = major if name != mismatch else major - 1
            tool.write_text(f'#!/bin/sh\nprintf "%s\\n" "{name} (PostgreSQL) {actual}.3 (fixture)"\n')
            tool.chmod(0o700)

    def test_target_and_active_identity_are_distinct(self):
        self.assertEqual(POLICY['targetMajor'], 18)
        self.assertEqual(POLICY['platform']['activeMajor'], 17)
        self.assertEqual(POLICY['platform']['activeHost'], 'zoeskoul-postgres17')
        self.assertEqual(POLICY['platform']['targetHost'], 'zoeskoul-postgres')

    def test_exact_single_toolchain_and_explicit_override(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.tools(tmp, POLICY['targetMajor'])
            self.assertEqual(MODULE['verify_bin'](tmp), Path(tmp).resolve())
            with patch.dict(os.environ, {'ZOE_POSTGRES_BIN': tmp}, clear=True):
                self.assertEqual(MODULE['discover'](), Path(tmp).resolve())
            env = {**os.environ, 'ZOE_POSTGRES_BIN': tmp, 'ZOE_POSTGRES_MAJOR': '15',
                   'ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR': '15'}
            result = subprocess.run(['bash', '-euc', 'source "$1"; zoe_postgres_local_toolchain; '
                'printf "%s:%s:%s" "$ZOE_POSTGRES_MAJOR" "$ZOE_POSTGRES_ACTIVE_PLATFORM_MAJOR" "${PATH%%:*}"',
                'bash', str(HERE/'postgres-toolchain.sh')], env=env, capture_output=True, text=True, check=True)
            self.assertEqual(result.stdout, f"18:17:{Path(tmp).resolve()}")

    def test_reject_legacy_mixed_missing_relative_and_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.tools(tmp, POLICY['targetMajor'] - 1)
            with self.assertRaisesRegex(ValueError, 'MAJOR_MISMATCH'):
                MODULE['verify_bin'](tmp)
            self.tools(tmp, POLICY['targetMajor'], mismatch='pg_restore')
            with self.assertRaisesRegex(ValueError, 'MAJOR_MISMATCH:pg_restore'):
                MODULE['verify_bin'](tmp)
            self.tools(tmp, POLICY['targetMajor'])
            (Path(tmp)/'pg_dump').unlink()
            with self.assertRaisesRegex(ValueError, 'BINARY_MISSING:pg_dump'):
                MODULE['verify_bin'](tmp)
            for invalid in ('', 'relative/bin'):
                with patch.dict(os.environ, {'ZOE_POSTGRES_BIN': invalid}, clear=True):
                    with self.assertRaisesRegex(ValueError, 'ABSOLUTE_REQUIRED'):
                        MODULE['discover']()

    def test_fixture_sql_is_derived_fail_closed_and_does_not_change_production(self):
        for kind, name in [('provision','provision.sql'),('listmonk','listmonk-db.sql')]:
            source = MODULE['MAIL']/name
            before = source.read_bytes()
            original = before.decode()
            rendered = MODULE['render_mail_fixture'](kind)
            self.assertIn('18', rendered)
            self.assertIn("current_setting('data_directory')", rendered)
            self.assertIn('inet_server_addr() IS NOT NULL' if kind=='provision' else 'inet_server_addr() IS NULL', rendered)
            self.assertIn('fixture', rendered)
            self.assertIn('system_identifier', rendered)
            self.assertIn('pg_is_in_recovery()', rendered)
            self.assertIn("current_setting('server_version_num')::int/10000", original)
            self.assertEqual(source.read_bytes(), before)
            for changed in ('SELECT 1;', original + original):
                with self.assertRaisesRegex(ValueError, 'SQL_CONTRACT_DRIFT'):
                    MODULE['render_mail_fixture'](kind, changed)


if __name__ == '__main__':
    unittest.main()
