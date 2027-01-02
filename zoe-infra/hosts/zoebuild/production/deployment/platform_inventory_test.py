"""Keep the old release pinned while qualifying each exact successor offline."""
from contextlib import contextmanager
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest

import platform_peer_schema_contract as contract
import platform_schema

ROOT = Path(__file__).resolve().parents[5]
review = runpy.run_path(str(ROOT / 'packages/platform-server/scripts/zoemail/review-inventory.py'))


@contextmanager
def historical_source():
    rows = review['source']()
    with TemporaryDirectory() as directory:
        root = Path(directory).resolve()
        for name in ('zoe-infra', 'scripts', 'apps'):
            (root / name).symlink_to(ROOT / name)
        migrations = Path('packages/db/prisma/migrations')
        (root / migrations).mkdir(parents=True)
        for name in rows.keys() - review['new'].keys():
            (root / migrations / name).symlink_to(ROOT / migrations / name)
        yield root


class InventoryTests(unittest.TestCase):
    def test_successors(self):
        rows = review['source']()
        compare = review['successor']
        ledger = [dict(name=k, checksum=rows[k], state='applied') for k in sorted(rows)]
        for count in (224, 226, 228):
            self.assertEqual(compare(rows, ledger[:count]), sorted(rows)[count:])
        for bad in (ledger[:225], ledger[:227], ledger[1:], ledger + ledger[:1],
                    ledger[:-1]+[dict(ledger[-1], checksum='bad')],
                    ledger[:-1]+[dict(ledger[-1], state='failed')]):
            with self.assertRaises(ValueError):
                compare(rows, bad)

    def test_first_release_rejects_successors(self):
        with self.assertRaises(RuntimeError):
            platform_schema.inventory(ROOT)
        with self.assertRaises(RuntimeError):
            contract.partition(review['source']())
