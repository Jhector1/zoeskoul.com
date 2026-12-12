#!/usr/bin/env python3
"""Offline contract tests. Fake Docker only; no real containers or network."""
import json, os, subprocess, tempfile, unittest
from pathlib import Path

HERE=Path(__file__).resolve().parent
REV='a'*40
DIGEST='sha256:'+'b'*64
IMAGE='ghcr.io/fixture/zoeskoul-zoebuild@'+DIGEST
MARKERS='\n'.join(['WORKER_VIDEO_CODEC=PASS','WORKER_POSTGRES_COPY_TOOLS=PASS','WORKER_PRODUCTION_PLATFORM_DATABASE_IDENTITY=PASS','WORKER_DATABASE_READ_ONLY=PASS','WORKER_DURABLE_AUTHORITY_SCHEMA=PASS','WORKER_CANDIDATE_COMMERCE_AUTHORITY_SCHEMA=PASS','WORKER_APPLICATION_DATABASE_ADMISSION=PASS','WORKER_RUNTIME_IMPORT_GATE=PASS','GENERATION_DISPATCHED=NO'])
FAKE='''#!/usr/bin/env python3
import json,os,sys
args=sys.argv[1:]
with open(os.environ['FAKE_CALLS'],'a') as f:f.write(json.dumps(args)+'\\n')
if args[:2]==['image','inspect']:
 if os.environ.get('FAKE_CASE')=='missing':sys.exit(1)
 if 'RepoDigests' in args[-1]: print(json.dumps([os.environ['FAKE_IMAGE'] if os.environ.get('FAKE_CASE')!='wrong-digest' else 'other']))
 else: print(os.environ['FAKE_REV'] if os.environ.get('FAKE_CASE')!='wrong-revision' else 'other')
 sys.exit(0)
if args[:1]==['compose']:
 assert args[1:9]==['--profile','v1-preflight','run','--rm','--no-deps','--pull','never','-T']
 assert args[9:]==['zoebuild-generation-preflight']+(['--release-check'] if os.environ.get('FAKE_RELEASE')=='1' else [])
 assert os.environ['ZOEBUILD_PREFLIGHT_IMAGE']==os.environ['FAKE_IMAGE']
 print('fixture-credential-do-not-print')
 if os.environ.get('FAKE_CASE')=='failed':
  print('WORKER_RUNTIME_IMPORT_GATE=FAIL PHASE=database');sys.exit(1)
 print(os.environ['FAKE_MARKERS'] if os.environ.get('FAKE_CASE')!='missing-marker' else 'WORKER_RUNTIME_IMPORT_GATE=PASS')
 sys.exit(0)
raise SystemExit(99)
'''
class Contract(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
  self.root=Path(self.temp.name); fake=self.root/'docker';fake.write_text(FAKE);fake.chmod(0o700)
  self.calls=self.root/'calls';self.env={**os.environ,'PATH':str(self.root)+os.pathsep+os.environ['PATH'],'FAKE_CALLS':str(self.calls),'FAKE_REV':REV,'FAKE_IMAGE':IMAGE,'FAKE_MARKERS':MARKERS}
 def run_helper(self,case='',owner='fixture',rev=REV,digest=DIGEST,release=False):
  return subprocess.run(['bash','-c','source "$1"; COMPOSE=(docker compose); shift; verify_zoebuild_worker_image "$@"','bash',str(HERE/'verify-zoebuild-worker-image.sh'),owner,rev,digest,*(['--release-check'] if release else [])],env={**self.env,'FAKE_CASE':case,'FAKE_RELEASE':'1' if release else '0'},text=True,capture_output=True)
 def seen(self):return [json.loads(x) for x in self.calls.read_text().splitlines()] if self.calls.exists() else []
 def test_block_web_only_deployment_before_docker(self):
  for args in [[],[REV],['--native-hmr',REV]]:
   r=subprocess.run(['bash',str(HERE/'deploy-zoebuild.sh'),*args],env={**self.env,'ZOEBUILD_PRODUCTION_ACTIVATION':'1'},text=True,capture_output=True)
   self.assertNotEqual(r.returncode,0);self.assertIn('PRODUCTION_RELEASE=BLOCKED',r.stderr)
  self.assertEqual(self.seen(),[])
 def test_worker_check_requires_explicit_native_revision(self):
  for args in [['--check','--worker-image-check',DIGEST],['--check',REV,'--worker-image-check',DIGEST],['--check','--native-hmr',REV,'--worker-image-check','bad']]:
   r=subprocess.run(['bash',str(HERE/'deploy-zoebuild.sh'),*args],env=self.env,text=True,capture_output=True)
   self.assertEqual(r.returncode,2)
  self.assertEqual(self.seen(),[])
 def test_exact_digest_preflight(self):
  r=self.run_helper();self.assertEqual(r.returncode,0,r.stderr);self.assertIn('WORKER_IMAGE_PREFLIGHT=PASS',r.stdout)
  self.assertEqual(len(self.seen()),3);self.assertTrue(all(x[2]==IMAGE for x in self.seen()[:2]));self.assertNotIn('fixture-credential',r.stdout+r.stderr)
 def test_release_check_needs_explicit_image(self):
  r=subprocess.run(['bash',str(HERE/'deploy-zoebuild.sh'),'--check','--release-check'],env=self.env,text=True,capture_output=True)
  self.assertEqual(r.returncode,2);self.assertEqual(self.seen(),[])
 def test_release_check_requires_all_commercial_markers(self):
  extra=['WORKER_PRODUCTION_TEXT_POLICY=PASS','WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION=PASS','WORKER_LIVE_CATALOG_SELECTION=PASS']
  for missing in extra:
   self.env['FAKE_MARKERS']=MARKERS+'\n'+'\n'.join(m for m in extra if m!=missing)
   r=self.run_helper(release=True);self.assertNotEqual(r.returncode,0);self.assertNotIn('WORKER_RELEASE_CONFIGURATION_CHECK=PASS',r.stdout)
  self.env['FAKE_MARKERS']=MARKERS+'\n'+'\n'.join(extra)
  r=self.run_helper(release=True);self.assertEqual(r.returncode,0,r.stderr);self.assertIn('WORKER_RELEASE_CONFIGURATION_CHECK=PASS',r.stdout)
  self.assertIn('PRODUCTION_SERVICES_ACTIVATED=NO',r.stdout)
 def test_missing_image(self):
  r=self.run_helper('missing');self.assertNotEqual(r.returncode,0);self.assertEqual(len(self.seen()),1)
 def test_wrong_revision(self):
  r=self.run_helper('wrong-revision');self.assertNotEqual(r.returncode,0);self.assertEqual(len(self.seen()),1)
 def test_wrong_digest(self):
  r=self.run_helper('wrong-digest');self.assertNotEqual(r.returncode,0);self.assertEqual(len(self.seen()),2)
 def test_failed_check_redacts_raw_logs(self):
  r=self.run_helper('failed');self.assertNotEqual(r.returncode,0);self.assertIn('PHASE=database',r.stderr);self.assertNotIn('fixture-credential',r.stdout+r.stderr)
 def test_missing_marker_fails_even_on_zero_exit(self):
  r=self.run_helper('missing-marker');self.assertNotEqual(r.returncode,0);self.assertIn('MARKER_MISSING',r.stderr)
 def test_missing_runtime_tool_marker_fails(self):
  for marker in ['WORKER_VIDEO_CODEC=PASS','WORKER_POSTGRES_COPY_TOOLS=PASS','WORKER_APPLICATION_DATABASE_ADMISSION=PASS']:
   self.env['FAKE_MARKERS']='\n'.join(x for x in MARKERS.splitlines() if x!=marker)
   r=self.run_helper();self.assertNotEqual(r.returncode,0);self.assertIn('MARKER_MISSING',r.stderr)
 def test_private_database_transport_is_scoped_to_backend_services(self):
  source=(HERE/'docker-compose.zoebuild.yml').read_text()
  blocks={}
  import re
  matches=list(re.finditer(r'^  (zoebuild[^:]*):\s*$',source,re.M))
  for i,m in enumerate(matches):blocks[m.group(1)]=source[m.end():matches[i+1].start() if i+1<len(matches) else len(source)]
  for service in ('zoebuild-generation-preflight','zoebuild-generation-worker','zoebuild-private-authority'):
   self.assertIn('      - /opt/zoeskoul/secrets/zoebuild-appdb/application.env',blocks[service])
   self.assertIn('      - zoebuild_appdb_private',blocks[service])
   self.assertIn('ZOEBUILD_APP_DB_COPY_BIN_DIR: /usr/lib/postgresql/18/bin',blocks[service])
  for service in ('zoebuild','zoebuild-ingress-signer'):
   self.assertNotIn('/opt/zoeskoul/secrets/zoebuild-appdb/application.env',blocks[service])
   self.assertNotIn('      - zoebuild_appdb_private',blocks[service])
  self.assertIn('  zoebuild_appdb_private:\n    external: true\n    name: zoebuild-appdb-private',source)
 def test_invalid_owner_revision_digest_never_call_docker(self):
  for kw in [{'owner':'bad/owner'},{'rev':'latest'},{'digest':'sha256:bad'}]:self.assertNotEqual(self.run_helper(**kw).returncode,0)
  self.assertEqual(self.seen(),[])
if __name__=='__main__':unittest.main(verbosity=2)
