"""Exercise the real child protocol, sanitization and read-only retry."""
import contextlib
import io
import json
from pathlib import Path
import sys
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import Mock

import hosting_upgrade as h

FIXTURE = """
from pathlib import Path
from types import SimpleNamespace
from fenced_state import FenceError
runtime=SimpleNamespace(guard=lambda:({},SimpleNamespace(pw_uid=123,pw_dir='/fixture')),docker=lambda uid:[],private_dir=lambda p:p,Path=Path)
counter=0
def static_rollout_plan(*args):
    global counter
    counter+=1
    BEHAVIOR
"""

class PlannerDiagnostic(unittest.TestCase):
    def run_worker(self,behavior):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp,'fenced_state.py').write_text('class FenceError(RuntimeError): pass\n')
            args=[sys.executable,'-I','-B','-c',h.STATIC_ROLLOUT_WORKER,tmp,
                  FIXTURE.replace('BEHAVIOR',behavior),
                  json.dumps([h.ROLLOUT_DIAGNOSTIC_MODULES,h.ROLLOUT_DIAGNOSTIC_CODES,h.ROLLOUT_DIAGNOSTIC_TYPES])]
            output=io.StringIO();record=Mock()
            try:
                with contextlib.redirect_stdout(output):
                    result=h.static_rollout_exchange(args,{'mode':'plan','image':'fixture','revision':'fixture'},lambda:None,record,timeout=5)
            except RuntimeError as e:
                result=str(e)
            record.assert_not_called()
            return result,output.getvalue()

    def test_known_read_only_grant_expiry_retries_and_regenerates(self):
        for code in ('HOSTING_GRANT_EXPIRED','HOSTING_ROUTE_GRANT_EXPIRED'):
            result,output=self.run_worker("if counter < 3: raise FenceError("+repr(code)+")\n    return {'attempts':counter}")
            self.assertEqual(result,{'attempts':3});self.assertEqual(output,'')

    def test_persistent_grant_expiry_fails_closed(self):
        result,output=self.run_worker("raise FenceError('HOSTING_GRANT_EXPIRED')")
        self.assertEqual(result,'HOSTING_ROLLOUT_WORKER_BLOCKED:HOSTING_GRANT_EXPIRED')
        self.assertIn('"code": "HOSTING_GRANT_EXPIRED"',output)
        self.assertIn('"module": "hosting_static_rollout.py"',output)

    def test_only_fixed_diagnostic_codes_and_source_location(self):
        result,output=self.run_worker("raise RuntimeError('HOSTING_DB_ROLLOUT_PSQL_REQUIRED')")
        self.assertEqual(result,'HOSTING_ROLLOUT_WORKER_BLOCKED:HOSTING_DB_ROLLOUT_PSQL_REQUIRED')
        self.assertIn('"error_type": "RuntimeError"',output)
        result,output=self.run_worker("raise ValueError('postgresql://fixture:PRIVATE_PASSWORD@secret-host/secret-db')")
        self.assertEqual(result,'HOSTING_ROLLOUT_WORKER_BLOCKED:UNCLASSIFIED')
        self.assertNotIn('PRIVATE_PASSWORD',output);self.assertNotIn('secret-host',output)
        self.assertIn('"error_type": "ValueError"',output)

    def test_malformed_frame_cannot_emit_secret(self):
        for change in ({'code':'PRIVATE_PASSWORD'},{'location':{'module':'PRIVATE_PASSWORD','line':1}},{'error_type':'PRIVATE_PASSWORD'}):
            frame={'kind':'blocked','code':'UNCLASSIFIED','error_type':'RuntimeError','location':None,**change}
            args=[sys.executable,'-I','-B','-c','import sys;sys.stdin.readline();print('+repr(json.dumps(frame))+',flush=True)']
            output=io.StringIO()
            with contextlib.redirect_stdout(output),self.assertRaisesRegex(RuntimeError,'DIAGNOSTIC_SCOPE'):
                h.static_rollout_exchange(args,{'mode':'plan'},lambda:None,Mock(),timeout=5)
            self.assertEqual(output.getvalue(),'')

class ResourcePreflightClosure(unittest.TestCase):
    def test_candidate_pair_imports_on_exact_predecessor_without_installation(self):
        package=runpy.run_path(str(Path(h.__file__).resolve().parent.parent/'package-hosting.py'))
        sources=h.resource_preflight_sources()
        files=package['contents']()
        for predecessor in (package['static_reuse_predecessor_contents'](files),package['recovered_contents'](files)):
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp)
                for name,raw in predecessor.items():
                    if name.startswith('controller/'):(root/Path(name).name).write_bytes(raw)
                before={p.name:p.read_bytes() for p in root.iterdir()}
                # The former preflight fails before making a host observation.
                prior="import sys;sys.path.insert(0,sys.argv[1]);exec(compile(sys.argv[2],'production_runtime.py','exec'),{})"
                old=subprocess.run([sys.executable,'-I','-B','-c',prior,tmp,json.loads(sources)['production_runtime']['source']],capture_output=True)
                self.assertNotEqual(old.returncode,0)
                self.assertIn(b'verify_stream',old.stderr)
                # Exercise the exact bootstrap sent to the restricted worker.
                probe=h.RESOURCE_PREFLIGHT_LOAD+"assert ns['verify_stream'] is sys.modules['dependency_transfer'].verify_stream\n"
                result=subprocess.run([sys.executable,'-I','-B','-c',probe,tmp,sources],capture_output=True)
                self.assertEqual(result.returncode,0,result.stderr.decode())
                self.assertEqual(before,{p.name:p.read_bytes() for p in root.iterdir()})

    def test_bad_candidate_hash_or_extra_module_rejected_before_exec(self):
        for change in ('hash','scope'):
            sources=json.loads(h.resource_preflight_sources())
            if change=='hash':sources['dependency_transfer']['source']="raise AssertionError('must not execute')"
            else:sources['unexpected']={}
            result=subprocess.run([sys.executable,'-I','-B','-c',h.RESOURCE_PREFLIGHT_LOAD,'/unused',json.dumps(sources)],capture_output=True)
            self.assertNotEqual(result.returncode,0)
            self.assertIn(b'HOSTING_PREFLIGHT_CANDIDATE_'+(b'PIN' if change=='hash' else b'SCOPE'),result.stderr)
            self.assertNotIn(b'AssertionError',result.stderr)

if __name__=='__main__':unittest.main()
