"""Artifact integrity regression tests, preserved from original runtime."""
import json
import io
import tracemalloc
from unittest.mock import patch
import publication_runtime as runtime
from pathlib import Path
import tempfile
import unittest
from publication_runtime import (validate_bundle,sha,unique_json,materialize,cleanup_dist,safe_path,container_options)
from publication_image_smoke import fixture,encode_fixture
from publication_development import deploy,load_deployment

class Tests(unittest.TestCase):
    def test_bundle(self):
        raw,files=fixture();ref,out=validate_bundle(raw,sha(raw));self.assertEqual(files,out);self.assertEqual(ref["sourceVersion"],1)
    def test_dependency_binding(self):
        raw,_=fixture()
        for field,value in [("treeSha256","bad"),("snapshotSha256","b"*64),("artifactSha256","b"*64),("treeBytes",True),("runtimeImageId","latest"),("path","/host")]:
            candidate=json.loads(raw);candidate["runtimeDependencies"][field]=value;bad=json.dumps(candidate).encode()
            with self.subTest(field=field),self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
        candidate=json.loads(raw);del candidate["runtimeDependencies"];bad=json.dumps(candidate).encode()
        with self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
    def test_legacy_kind_and_metadata(self):
        raw,files=fixture();value=json.loads(raw);value["kind"]="worker-bundle-v1"
        old=json.dumps(value).encode()
        with self.assertRaises(ValueError):validate_bundle(old,sha(old))
        for name in ("server/wrangler.json","server/index.js"):
            bad=encode_fixture({**files,name:b"{}"})
            with self.assertRaises(ValueError):validate_bundle(bad,sha(bad))
    def test_unadmitted_hosting(self):
        with self.assertRaisesRegex(RuntimeError,"BUILD_STANDALONE_HOSTING_NOT_READY"):deploy(None)
        with self.assertRaisesRegex(RuntimeError,"BUILD_STANDALONE_HOSTING_NOT_READY"):load_deployment("a"*64)
    def test_wrong_digest(self):
        raw,_=fixture()
        with self.assertRaises(ValueError):validate_bundle(raw,"f"*64)
    def test_paths(self):
        _,files=fixture()
        for path in ["client/../escape","server/.env","server/.dev.vars.local","client\\x","client/assets/app.css/x","client/ASSETS/APP.CSS","/client/a"]:
            raw=encode_fixture({**files,path:b"x"})
            with self.subTest(path=path),self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_tampered_artifact(self):
        raw,_=fixture();value=json.loads(raw);value["artifact"]["files"][0]["data"]="YQ==";raw=json.dumps(value).encode()
        with self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_duplicate_json(self):
        raw=b'{"kind":"x","kind":"y"}'
        with self.assertRaises(ValueError):validate_bundle(raw,sha(raw))
    def test_materialization(self):
        _,files=fixture();root=Path(tempfile.mkdtemp())
        try:
            materialize(root/"dist",files)
            for p,value in files.items():self.assertEqual((root/"dist"/p).read_bytes(),value)
        finally:cleanup_dist(root)
    def test_paths_transport(self):
        self.assertTrue(safe_path("/assets/app.js?v=1"))
        for p in ["//other/","https://other/","/x\r\nX:1","/x\\y","/x#frag"]:self.assertFalse(safe_path(p))
    def test_isolation_args(self):
        args=container_options("test","image",Path("/private/dist"),"a"*64,True)
        for flag in ["--network","none","--read-only","--cap-drop","ALL","--memory-swap","512m","--restart","unless-stopped"]:self.assertIn(flag,args)
        for flag in ["--privileged","-p","--publish","--env-file","--env"]:self.assertNotIn(flag,args)


class BoundedStream(io.BytesIO):
    def __init__(self, data, step=65536):
        super().__init__(data);self.step=step
    def read(self,n=-1):
        if not 0<=n<=runtime.BUNDLE_BLOCK:raise AssertionError("unbounded read")
        return super().read(min(n,self.step))


class StagedBundleTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
    def read(self,raw,step=65536,length=None,expected=None):
        with runtime.staged_bundle(self.root,BoundedStream(raw,step),expected or sha(raw),length) as (identity,files):
            return identity,dict(files)
    def test_exact_legacy_identity_fragmented_and_dependency_boundary(self):
        raw,files=fixture()
        for step in (1,3,17,65536):
            stream=BoundedStream(raw+b'ZBDEP1\n',step)
            with runtime.staged_bundle(self.root,stream,sha(raw),len(raw)) as (identity,staged):
                self.assertEqual((identity,dict(staged)),validate_bundle(raw,sha(raw)))
            self.assertEqual(stream.tell(),len(raw))
        self.assertFalse(list(self.root.iterdir()))
    def test_escaped_strings_reordered_fields_and_empty_file(self):
        _,files=fixture();files['client/empty']=b'';files['client/data']=b'\xff\xff\xff'
        b=json.loads(encode_fixture(files))
        b['artifact']['files']=[dict(reversed(list(f.items()))) for f in b['artifact']['files']]
        raw=json.dumps(dict(reversed(list(b.items())))).replace('////',r'\/\u002f\/\/').encode()
        self.assertEqual(self.read(raw,3),validate_bundle(raw,sha(raw)))
    def test_invalid_wire(self):
        raw,_=fixture()
        for bad in (raw[:-1],raw+b'x',raw.replace(b'"kind":',b'"kind":"x","kind":',1),raw.replace(b'"data":',b'"data":"","data":',1),raw.replace(b'"files":[',b'"files":[{},',1),raw.replace(b'"kind":',b'"unknown":',1),raw.replace(b'"sourceVersion":1',b'"sourceVersion":true',1)):
            with self.subTest(data=bad[:60]),self.assertRaises(ValueError):self.read(bad)
        with self.assertRaises(ValueError):self.read(raw,expected='f'*64)
        with self.assertRaises(ValueError):self.read(raw,length=len(raw)+1)
        self.assertFalse(list(self.root.iterdir()))
    def test_invalid_base64_and_path(self):
        raw,files=fixture()
        for value in ('YQ=A','YR==','YQ==YQ==','YQ','YQ==\n','****'):
            b=json.loads(raw);b['artifact']['files'][0]['data']=value
            with self.subTest(value=value),self.assertRaises(ValueError):self.read(json.dumps(b).encode(),3)
        for path in ('client/../escape','server/.env','client/assets/app.css/other','client/ASSETS/APP.CSS'):
            with self.subTest(path=path),self.assertRaises(ValueError):self.read(encode_fixture({**files,path:b'x'}))
    def test_limits_before_materialization(self):
        raw,files=fixture();b=json.loads(raw)
        with patch.object(runtime,'MAX_FILE',16),self.assertRaises(ValueError):self.read(raw)
        with patch.object(runtime,'MAX_TOTAL',20),self.assertRaises(ValueError):self.read(raw)
        with patch.object(runtime,'MAX_OBJECT',len(raw)-1),self.assertRaises(ValueError):self.read(raw)
        b['artifact']['files']=[{'path':f'client/{i}','encoding':'base64','data':''} for i in range(1001)]
        with self.assertRaisesRegex(ValueError,'Artifact file limit'):self.read(json.dumps(b).encode())
    def test_large_artifact_memory_materialization_and_cleanup(self):
        _,files=fixture();files['client/a.bin']=b'a'*(10*1024**2);files['client/b.bin']=b'b'*(10*1024**2)
        raw=encode_fixture(files);digest=sha(raw);stream=BoundedStream(raw)
        tracemalloc.start()
        try:
            with runtime.staged_bundle(self.root,stream,digest) as (identity,staged):
                self.assertEqual(sum(runtime.file_size(staged,p) for p in staged),sum(map(len,files.values())))
                materialize(self.root/'dist',staged)
                for p,value in files.items():
                    with (self.root/'dist'/p).open('rb') as f:self.assertTrue(runtime.file_matches(staged,p,f))
                _,peak=tracemalloc.get_traced_memory()
            self.assertLess(peak,2*1024**2)
        finally:
            tracemalloc.stop();cleanup_dist(self.root/'dist')
        self.assertTrue(staged.spool.closed)
        self.assertFalse(list(self.root.iterdir()))

if __name__ == "__main__":
    unittest.main()
