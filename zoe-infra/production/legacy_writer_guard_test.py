#!/usr/bin/env python3
"""Offline refusal/entry-point tests: no real Docker, SSH or production files."""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('legacy_writer_guard', HERE / 'legacy_writer_guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
MANIFEST = json.loads(guard.MANIFEST.read_text())


class GuardTests(unittest.TestCase):
    def test_canonical_hosts_without_installation(self):
        for address, host in MANIFEST['HOSTS'].values():
            for name in (host, host.upper(), host+'.example.test', address):
                with self.subTest(host=name):
                    self.assertTrue(guard.managed_host(name, MANIFEST, ()))

    def test_unmanaged_development_host(self):
        self.assertFalse(guard.managed_host('developer-vm', MANIFEST, ()))
        self.assertFalse(guard.managed_host('web-stage', MANIFEST, ()))

    def test_partial_installation_and_dangling_link(self):
        with tempfile.TemporaryDirectory() as temp:
            marker = Path(temp)/'housekeeper'
            self.assertFalse(guard.managed_host('renamed-host', MANIFEST, (marker,)))
            marker.mkdir()
            self.assertTrue(guard.managed_host('renamed-host', MANIFEST, (marker,)))
            marker.rmdir()
            marker.symlink_to(Path(temp)/'missing')
            self.assertTrue(guard.managed_host('renamed-host', MANIFEST, (marker,)))

    def test_inaccessible_marker_refuses(self):
        with patch.object(Path, 'lstat', side_effect=PermissionError):
            self.assertTrue(guard.managed_host('unknown', MANIFEST, (Path('/unreadable'),)))

    def test_invalid_manifest_refuses_cli(self):
        with tempfile.TemporaryDirectory() as temp:
            manifest=Path(temp)/'manifest.json'
            with patch.object(guard,'MANIFEST',manifest), patch.object(guard,'managed_host',side_effect=ValueError):
                self.assertEqual(guard.main(['web-deploy']), 1)
                manifest.write_text('{}')
                self.assertEqual(guard.main(['web-deploy']), 1)

    def test_cli_managed_and_development(self):
        for name in guard.WRITERS:
            with self.subTest(writer=name), patch.object(guard,'managed_host',return_value=True):
                self.assertEqual(guard.main([name]),1)
            with patch.object(guard,'managed_host',return_value=False):
                self.assertEqual(guard.main([name]),0)


class EntrypointTests(unittest.TestCase):
    # Exercise the real shell entrypoints with a refusing test Python command.
    # The fake records which guard was called. Docker/sudo are fail-fast traps.
    PATHS = {
        'hosts/web/deploy.sh': 'web-deploy',
        'hosts/web/migrate.sh': 'web-migrate',
        'hosts/runner/deploy.sh': 'runner-all',
        'hosts/runner/zoebuild/deploy.sh': 'runner-zoebuild',
        'hosts/runner/shared/deploy-pool.sh': 'runner-pool',
        'hosts/runner/migrate-runner-prod.sh': 'runner-legacy-migration',
        'hosts/runner/zoeskoul-learning/deploy.sh': 'runner-pool',
    }

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        self.tree=self.root/'zoe-infra'
        for relative in (*self.PATHS, 'production/legacy_writer_guard.py'):
            dest=self.tree/relative
            dest.parent.mkdir(parents=True,exist_ok=True)
            shutil.copy2(HERE.parent/relative,dest)
        self.bin=self.root/'bin';self.bin.mkdir()
        self.log=self.root/'calls'
        for name, body in {
            'python3': 'test -f "$3" || exit 99\nprintf "%s\\n" "$4" >> "$TEST_CALLS"\nexit 73\n',
            'docker': 'printf "DOCKER\\n" >> "$TEST_CALLS"\nexit 99\n',
            'sudo': 'printf "SUDO\\n" >> "$TEST_CALLS"\nexit 99\n',
        }.items():
            p=self.bin/name;p.write_text('#!/bin/bash\n'+body);p.chmod(0o700)
        # If a script sources local configuration before the guard, fail the test.
        for folder in ('hosts/web','hosts/runner/zoebuild','hosts/runner/zoeskoul-learning'):
            (self.tree/folder/'.env').write_text('printf "ENV_SOURCED\\n" >> "$TEST_CALLS"\nexit 98\n')
        self.env=dict(os.environ,PATH=str(self.bin)+':'+os.defpath,TEST_CALLS=str(self.log))

    def run_entry(self,relative,*args):
        self.log.unlink(missing_ok=True)
        return subprocess.run(['/bin/bash',str(self.tree/relative),*args],env=self.env,
                              capture_output=True,text=True,timeout=10)

    def test_every_mutating_entry_refuses_before_configuration_or_docker(self):
        commands=[('hosts/web/deploy.sh',()),('hosts/web/deploy.sh',('prod',)),
                  ('hosts/web/migrate.sh',()),('hosts/runner/deploy.sh',('all',)),
                  ('hosts/runner/zoebuild/deploy.sh',()),('hosts/runner/zoebuild/deploy.sh',('--pinned',)),
                  ('hosts/runner/shared/deploy-pool.sh',('zoebuild',)),
                  ('hosts/runner/shared/deploy-pool.sh',('zoeskoul-learning',)),
                  ('hosts/runner/zoeskoul-learning/deploy.sh',())]
        commands.extend(('hosts/runner/migrate-runner-prod.sh',(mode,))
                        for mode in ('--prepare','--apply','--resume','--rollback'))
        for path,args in commands:
            with self.subTest(path=path,args=args):
                result=self.run_entry(path,*args)
                self.assertEqual(result.returncode,73,result.stderr)
                self.assertEqual(self.log.read_text().splitlines(),[self.PATHS[path]])

    def test_readonly_pool_check_not_routed_to_mutation_guard(self):
        # The minimal tree lacks actual pool-common.sh; read-only check may
        # fail on that missing fixture, but must not call the mutation guard.
        for path,args in [('hosts/runner/zoebuild/deploy.sh',('--check',)),
                          ('hosts/runner/shared/deploy-pool.sh',('zoebuild','--check')),
                          ('hosts/runner/zoeskoul-learning/deploy.sh',('--check',))]:
            with self.subTest(path=path):
                result=self.run_entry(path,*args)
                self.assertNotEqual(result.returncode,73)
                self.assertFalse(self.log.exists())

    def test_malformed_pool_arguments_refuse_without_mutation(self):
        for args in [('untrusted',),('zoebuild','--check','extra')]:
            result=self.run_entry('hosts/runner/shared/deploy-pool.sh',*args)
            self.assertNotEqual(result.returncode,0)
            self.assertFalse(self.log.exists())


if __name__=='__main__':
    unittest.main(verbosity=2)
