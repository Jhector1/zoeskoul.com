import publication_development as development
"""Real bytes and durable fence; only Docker resolution and HTTP smoke mocked."""
import hashlib, io, json, os, pathlib, tempfile, unittest
from unittest.mock import patch
import publication_runtime as pilot
import publication_image_smoke as runtime_fixture, control, hosted_fenced_provider as fenced, dependency_transfer as transfer

class Tests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name).resolve()
        self.cfg={'projectId':'retained-fixture','image':'fixture-image','revision':'fixture-revision'}
        self.rootpatch=patch.object(pilot,'ROOT',self.root);self.rootpatch.start()
        self.addCleanup(self.temp.cleanup);self.addCleanup(self.rootpatch.stop);self.addCleanup(self.cleanup)
        fenced.initialize(self.cfg)
        raw,_=runtime_fixture.fixture();b=json.loads(raw);b['buildProjectId']=self.cfg['projectId']
        self.payload=b'export default 42;';b['runtimeDependencies'].update(treeBytes=len(self.payload),treeEntries=1,treeSha256=hashlib.sha256(b'F\0index.js\x000\x00'+str(len(self.payload)).encode()+b'\0'+self.payload).hexdigest())
        self.raw=json.dumps(b,separators=(',',':')).encode();self.digest=pilot.sha(self.raw)
        self.identity,self.files=pilot.validate_bundle(self.raw,self.digest)
        self.directory=self.root/self.digest
        self.op={'operationId':'operation-retry','projectId':self.cfg['projectId'],'expectedGeneration':'0','action':'publish','target':{'deploymentId':'release-retry','sourceVersion':self.identity['sourceVersion'],'artifactHash':self.identity['artifactSha256'],'objectSha256':self.digest}}
        self.receipt={**self.identity,'runtimeKind':'node-server-bundle-v1'}
        self.frame=fenced.RETRY_MAGIC+json.dumps(self.op).encode()+b'\n'+self.raw
    def cleanup(self):
        for p in self.root.iterdir():
            if p.is_dir() and not p.is_symlink():pilot.cleanup_dist(p)
    def prepare(self):
        with tempfile.TemporaryDirectory() as temp:
            src=pathlib.Path(temp).resolve();(src/'index.js').write_bytes(self.payload);(src/'index.js').chmod(0o644)
            buf=io.BytesIO();transfer.emit_tree(src,self.identity['runtimeDependencies'],buf);buf.seek(0)
            self.directory.mkdir(mode=0o700);pilot.materialize_verified_release(self.directory,self.identity,self.files,buf)
    def retry(self,frame=None,smoke_error=None):
        with patch.object(control,'resolve',return_value=(self.directory,'fixture',self.receipt)),patch.object(pilot,'smoke',side_effect=smoke_error),patch.object(development,'deploy',side_effect=AssertionError('must not deploy')):
            return fenced.apply_input(self.cfg,io.BytesIO(self.frame if frame is None else frame))
    def unchanged(self):self.assertEqual(fenced.status(self.cfg),{'fence':'0','acknowledgement':None})
    def test_retained_retry_and_exact_replay(self):
        self.prepare();a=self.retry();self.assertEqual(a['fence'],'1');self.assertEqual(self.retry(),a);self.assertEqual(fenced.status(self.cfg)['acknowledgement'],a)
    def test_missing_release(self):
        with self.assertRaisesRegex(Exception,'RETAINED_RELEASE_UNAVAILABLE'):self.retry()
        self.unchanged()
    def test_same_size_compiled_tamper(self):
        self.prepare();p=self.directory/'dist/server/server.js';p.chmod(0o644);data=p.read_bytes();p.write_bytes(b'X'+data[1:]);p.chmod(0o444)
        with self.assertRaisesRegex(Exception,'RETAINED_ARTIFACT_BYTES_INVALID'):self.retry()
        self.unchanged()
    def test_dependency_tamper(self):
        self.prepare();p=self.directory/'node_modules/index.js';p.chmod(0o644);p.write_bytes(b'export default 43;');p.chmod(0o444)
        with self.assertRaisesRegex(Exception,'DEPENDENCY_TREE_MISMATCH'):self.retry()
        self.unchanged()
    def test_receipt_mismatch(self):
        self.prepare();self.receipt={**self.receipt,'sourceVersion':99}
        with self.assertRaisesRegex(Exception,'RETAINED_RELEASE_RECEIPT_INVALID'):self.retry()
        self.unchanged()
    def test_failed_smoke(self):
        self.prepare()
        with self.assertRaisesRegex(Exception,'fixture smoke failure'):self.retry(smoke_error=RuntimeError('fixture smoke failure'))
        self.unchanged();self.assertEqual(self.retry()['fence'],'1')
    def test_writable_dependency(self):
        self.prepare();(self.directory/'node_modules/index.js').chmod(0o644)
        with self.assertRaisesRegex(Exception,'RETAINED_DEPENDENCY_MODE_INVALID'):self.retry()
        self.unchanged()
    def test_wrong_bundle(self):
        self.prepare()
        with self.assertRaisesRegex(Exception,'BUNDLE_DIGEST_MISMATCH'):self.retry(self.frame+b'x')
        self.unchanged()
    def test_extra_file(self):
        self.prepare();d=self.directory/'dist/server';d.chmod(0o755);(d/'other.js').write_text('x');(d/'other.js').chmod(0o444);d.chmod(0o555)
        with self.assertRaisesRegex(Exception,'RETAINED_ARTIFACT_FILE_INVALID'):self.retry()
        self.unchanged()
if __name__=='__main__':unittest.main()
