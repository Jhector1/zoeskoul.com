import json
import tempfile
import unittest
from pathlib import Path
from scheduler import schedule, due

class Scheduling(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        for name in 'abc':
            d=self.root/(name*32)
            d.mkdir()
            for file in ('sync.env','archive.env','active'):
                (d/file).touch()
    def test_fairness(self):
        records=[]
        for _ in range(3):
            self.assertEqual(schedule(self.root,2,lambda *x:records.append(x)),2)
        self.assertEqual(len(set(records)),6)
        self.assertEqual(schedule(self.root,2,lambda *x:records.append(x)),0)
    def test_backpressure(self):
        with self.assertRaises(ValueError):
            schedule(self.root,33,None)
        def interrupted(route,lane):
            self.assertEqual(schedule(self.root,1,None),0)
            raise TimeoutError()
        with self.assertRaises(RuntimeError):
            schedule(self.root,1,interrupted)
        records=list(self.root.glob('*/*.schedule'))
        self.assertEqual(len(records),1)
        self.assertEqual(json.loads(records[0].read_text())[1],1)
    def test_disabled(self):
        for f in self.root.glob('*/active'):
            f.unlink()
        self.assertEqual(due(self.root,1e6),[])
if __name__=='__main__':
    unittest.main()
