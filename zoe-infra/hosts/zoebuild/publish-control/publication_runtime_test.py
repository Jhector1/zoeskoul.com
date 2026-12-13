"""Artifact integrity regression tests, preserved from original runtime."""
import json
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

if __name__ == "__main__":
    unittest.main()
