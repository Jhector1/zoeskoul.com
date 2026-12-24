"""Local regression tests for repository placement and exact scope exclusions."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import fast_app_rollout as rollout


class FastRolloutScopeTest(unittest.TestCase):
    def test_exact_operator_paths_only(self):
        application = 'apps/zoebuild/src/example.ts'
        infra = str(rollout.DEPLOYMENT / 'activation.py')
        unexpected = str(rollout.FAST_ROLLOUT / 'other.py')
        shared = 'packages/db/prisma/schema.prisma'
        self.assertEqual(
            rollout.application_paths([*sorted(rollout.OPERATOR_ONLY_PATHS), application, infra, unexpected, shared]),
            [application, infra, unexpected, shared],
        )
        self.assertEqual(rollout.application_paths(sorted(rollout.OPERATOR_ONLY_PATHS)), [])

    def test_repository_discovery(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / rollout.DEPLOYMENT).mkdir(parents=True)
            script = root / rollout.FAST_ROLLOUT / 'fast_app_rollout.py'
            script.parent.mkdir(parents=True)
            script.touch()
            with patch.object(rollout, '__file__', str(script)):
                self.assertEqual(rollout.default_repo(), root)


if __name__ == '__main__':
    unittest.main()
