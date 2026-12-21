import unittest
from runtime_outcome_status import parse_records,parse_resolution_records,window

class OutcomeTest(unittest.TestCase):
    def test_only_classified_fields(self):
        ts="2026-12-21T06:42:00.123456789Z "
        uuid="95d98745-766d-4662-9a4e-65a87b8b3e3a"
        lines=["untrusted secret","[ZOE-DB-RUNTIME-OUTCOME] {",f"  runId: '{uuid}',","  outcome: 'failed',","  stage: 'browser',","  reason: 'browser-rejected',","  browserDiagnostic: 'BROWSER_FUNCTIONAL_STEP_FAILED',","  failedStep: 0","}","another secret"]
        result=parse_records("\n".join(ts+line for line in lines))
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["reason"],"browser-rejected")
        self.assertNotIn("secret",str(result))
        self.assertEqual(parse_records("\n".join(ts+line for line in lines[:-2]+["  password: 'secret'","}"])),[])
    def test_runtime_resolution_fixed_vocabulary(self):
        ts="2026-12-21T06:41:30.123456789Z "
        raw="\n".join(ts+line for line in ["[ZOE-DB-RUNTIME-RESOLVE] { outcome: 'response-received', elapsedMs: 9234 }","[ZOE-DB-RUNTIME-RESOLVE] { outcome: 'timeout', elapsedMs: 45001 }","[ZOE-DB-RUNTIME-RESOLVE] { outcome: 'private-secret', elapsedMs: 42 }","[ZOE-DB-RUNTIME-RESOLVE] { outcome: 'unconfirmed', elapsedMs: 42, secret: 'value' }"])
        self.assertEqual(parse_resolution_records(raw),[{"timestamp":ts.strip(),"outcome":"response-received","elapsedMs":9234},{"timestamp":ts.strip(),"outcome":"timeout","elapsedMs":45001}])
    def test_window(self):
        window("2026-12-21T06:40:00Z","2026-12-21T06:54:00Z")
        with self.assertRaises(ValueError):window("2026-12-21T06:00:00Z","2026-12-21T06:54:00Z")
        with self.assertRaises(ValueError):window("yesterday","today")
if __name__=="__main__":unittest.main()
