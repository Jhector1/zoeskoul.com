"""Artifact integrity regression tests, preserved from original runtime."""
import json
import io
import http.server
import subprocess
import threading
import shutil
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
    def test_accepts_large_compiled_file_within_total_budget(self):
        _,files=fixture()
        size=min(runtime.MAX_FILE,runtime.MAX_TOTAL-sum(map(len,files.values())))
        self.assertGreater(size,0)
        files["client/large.bin"]=b"a"*size
        raw=encode_fixture(files)
        with runtime.staged_bundle(self.root,BoundedStream(raw),sha(raw)) as (_,staged):
            self.assertEqual(runtime.file_size(staged,"client/large.bin"),size)
            self.assertEqual(sum(runtime.file_size(staged,p) for p in staged),sum(map(len,files.values())))
        self.assertFalse(list(self.root.iterdir()))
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

    def test_retained_large_video_within_canonical_limits(self):
        # Production evidence: a 19,943,427-byte video exceeded the retained
        # legacy controller's 12 MiB per-file limit but fits the canonical
        # 64 MiB per-file / 64 MiB total / 96 MiB object policy.
        _, files = fixture()
        files["client/assets/video.mp4"] = b"v" * 19_943_427
        raw = encode_fixture(files)
        with runtime.staged_bundle(self.root, BoundedStream(raw), sha(raw)) as (identity, staged):
            self.assertEqual(runtime.file_size(staged, "client/assets/video.mp4"), 19_943_427)
            self.assertLessEqual(sum(runtime.file_size(staged, p) for p in staged), runtime.MAX_TOTAL)
        self.assertFalse(list(self.root.iterdir()))

    def test_legacy_limits_reject_retained_large_video(self):
        # The retained legacy controller (12 MiB file / 32 MiB total / 56 MiB
        # object) rejects the same video with "Artifact byte limit". This is the
        # observed production failure; the canonical controller must be deployed
        # instead of raising these constants by hand.
        _, files = fixture()
        files["client/assets/video.mp4"] = b"v" * 19_943_427
        raw = encode_fixture(files)
        with patch.object(runtime, "MAX_FILE", 12 * 1024 * 1024), \
             patch.object(runtime, "MAX_TOTAL", 32 * 1024 * 1024), \
             patch.object(runtime, "MAX_OBJECT", 56 * 1024 * 1024), \
             self.assertRaisesRegex(ValueError, "Artifact byte limit"):
            self.read(raw)
        self.assertFalse(list(self.root.iterdir()))


@unittest.skipUnless(shutil.which("node"),"Node required for real HTTP probe")
class ServedAssetProbeTests(unittest.TestCase):
    def setUp(self):
        self.block=b"a"*runtime.BUNDLE_BLOCK
        self.size=runtime.MAX_FILE
        self.response_size=self.size
        self.corrupt=False
        self.status=200
        self.location=None
        self.last_origin=None
        case=self
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*_):pass
            def do_GET(self):
                case.last_origin=self.headers.get("x-zoebuild-application-origin")
                self.send_response(case.status)
                self.send_header("Content-Type","image/png")
                self.send_header("Content-Length",str(case.response_size))
                if case.location:self.send_header("Location",case.location)
                self.end_headers()
                try:
                    remaining=case.response_size
                    while remaining:
                        block=case.block[:min(remaining,len(case.block))]
                        if case.corrupt:block=b"b"+block[1:]
                        self.wfile.write(block)
                        remaining-=len(block)
                except (BrokenPipeError,ConnectionResetError):pass
        self.server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
        thread=threading.Thread(target=self.server.serve_forever,daemon=True);thread.start()
        self.addCleanup(thread.join);self.addCleanup(self.server.server_close);self.addCleanup(self.server.shutdown)
        self.stdout_size=0
        def local_command(args,timeout=15):
            self.assertEqual(args[:3],["fixture-docker","exec","fixture"])
            node=args[3:];self.assertEqual(node[:2],["node","-e"])
            node[2]=node[2].replace("port:5173,",f"port:{self.server.server_port},")
            p=subprocess.run(node,capture_output=True,timeout=timeout)
            self.stdout_size=len(p.stdout)
            if p.returncode:raise RuntimeError("HTTP probe rejected")
            return p
        self.local=patch.object(runtime,"command",local_command);self.local.start();self.addCleanup(self.local.stop)
    def test_exact_canonical_file_boundary_with_small_receipt(self):
        self.assertLessEqual(runtime.MAX_FILE,runtime.MAX_TOTAL)
        with tempfile.TemporaryFile() as spool:
            remaining=self.size
            while remaining:
                n=min(remaining,len(self.block));spool.write(self.block[:n]);remaining-=n
            files=runtime.StagedFiles(spool);files.entries["client/image.png"]=(0,self.size)
            self.assertEqual(runtime.probe_asset(["fixture-docker"],"fixture",files,"client/image.png","https://fixture.zoebuild.site"),"image/png")
            self.assertLess(self.stdout_size,1024)
            self.assertEqual(self.last_origin,"https://fixture.zoebuild.site")
    def test_rejects_wrong_bytes_size_status_and_redirect(self):
        files={"client/image.png":b"a"*4096};self.response_size=4096
        for size,corrupt,status,location in [(4096,True,200,None),(4095,False,200,None),(4097,False,200,None),(4096,False,500,None),(4096,False,302,"/other"),(4096,False,200,"/other")]:
            self.response_size=size;self.corrupt=corrupt;self.status=status;self.location=location
            with self.subTest(size=size,corrupt=corrupt,status=status,location=location),self.assertRaises((ValueError,RuntimeError)):
                runtime.probe_asset(["fixture-docker"],"fixture",files,"client/image.png")
        with patch.object(runtime,"MAX_FILE",4095),self.assertRaises(ValueError):
            runtime.probe_asset(["fixture-docker"],"fixture",files,"client/image.png")
    def test_buffered_lane_remains_bounded(self):
        self.response_size=32
        self.assertEqual(runtime.fetch(["fixture-docker"],"fixture","/image.png"),(200,"image/png","",b"a"*32))
        self.response_size=runtime.MAX_PROBE_BODY+1
        with self.assertRaises(RuntimeError):runtime.fetch(["fixture-docker"],"fixture","/image.png")

if __name__ == "__main__":
    unittest.main()
