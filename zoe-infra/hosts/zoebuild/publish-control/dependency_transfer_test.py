import copy
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import tempfile
import unittest
import dependency_transfer as dt
import publication_runtime as pilot
import publication_image_smoke as runtime_fixture

class Tests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=Path(self.tmp.name).resolve()
        self.src=self.root/'source';self.src.mkdir();(self.src/'pkg').mkdir();(self.src/'pkg'/'index.js').write_bytes(b'export default 42;');(self.src/'pkg'/'index.js').chmod(0o755);(self.src/'link').symlink_to('pkg')
        h=hashlib.sha256();h.update(b'L\0link\0pkg\0D\0pkg\0F\0pkg/index.js\x0073\x0018\x00');h.update(b'export default 42;')
        self.receipt={'format':'zoebuild-dependency-tree-v1','treeSha256':h.hexdigest(),'treeBytes':18,'treeEntries':3}
        self.dst=self.root/'stage';self.dst.mkdir(mode=0o700)
    def tearDown(self):
        for d,_,_ in os.walk(self.root,followlinks=False):os.chmod(d,0o700)
        self.tmp.cleanup()
    def frame(self):
        stream=io.BytesIO();dt.emit_tree(self.src,self.receipt,stream);return stream.getvalue()
    def denied(self,raw,receipt=None):
        with self.assertRaises((ValueError,OSError)):dt.receive_tree(self.dst,receipt or self.receipt,io.BytesIO(raw))
        self.assertEqual(list(self.dst.iterdir()),[])
    def test_exact_transfer_and_replay(self):
        raw=self.frame();result=dt.receive_tree(self.dst,self.receipt,io.BytesIO(raw));dt.verify_tree(result,self.receipt)
        self.assertEqual((result/'pkg/index.js').read_bytes(),b'export default 42;');self.assertEqual((result/'pkg/index.js').stat().st_mode&0o777,0o555);self.assertEqual(os.readlink(result/'link'),'pkg')
        with self.assertRaises(ValueError):dt.receive_tree(self.dst,self.receipt,io.BytesIO(raw))
        dt.verify_tree(result,self.receipt)
    def test_verify_stream_uses_same_wire_validation_without_materialization(self):
        raw=self.frame();dt.verify_stream(self.receipt,io.BytesIO(raw))
        for invalid in (raw[:-5],raw+b'x',raw.replace(b'export default 42;',b'export default 43;')):
            with self.assertRaises(ValueError):dt.verify_stream(self.receipt,io.BytesIO(invalid))
        self.assertEqual(list(self.dst.iterdir()),[])
    def test_truncated(self):self.denied(self.frame()[:-5])
    def test_trailing(self):self.denied(self.frame()+b'x')
    def test_tampered(self):self.denied(self.frame().replace(b'export default 42;',b'export default 43;'))
    def test_receipt_mismatch(self):self.denied(self.frame(),{**self.receipt,'treeBytes':17})
    def test_path_traversal(self):
        stream=io.BytesIO();stream.write(dt.MAGIC);dt.write_header(stream,{'type':'D','path':'../outside'});stream.write(struct.pack('>I',0));self.denied(stream.getvalue());self.assertFalse((self.root/'outside').exists())
    def test_link_parent_denied(self):
        stream=io.BytesIO();stream.write(dt.MAGIC);dt.write_header(stream,{'type':'L','path':'link','target':'pkg'});dt.write_header(stream,{'type':'F','path':'link/x','exec':0,'size':0});self.denied(stream.getvalue())
    def test_escaping_source(self):
        (self.src/'link').unlink();(self.src/'link').symlink_to('..');
        with self.assertRaises(ValueError):self.frame()
    def test_hardlink_source(self):
        os.link(self.src/'pkg/index.js',self.root/'outside');
        with self.assertRaises(ValueError):self.frame()
    def test_materialize_and_mount(self):
        raw,files=runtime_fixture.fixture();b=json.loads(raw);b['runtimeDependencies'].update(self.receipt);raw=json.dumps(b,separators=(',',':')).encode();identity,files=pilot.validate_bundle(raw,pilot.sha(raw));release=self.root/identity['objectSha256'];release.mkdir(mode=0o700)
        deps=pilot.materialize_verified_release(release,identity,files,io.BytesIO(self.frame()));dt.verify_tree(deps,self.receipt)
        args=pilot.container_options('fixture','image',release/'dist',identity['objectSha256'],dependencies=deps)
        self.assertIn(f'type=bind,source={deps},target=/workspace/node_modules,readonly',args);self.assertIn('none',args);self.assertIn('--read-only',args)
        info={'State':{'Running':True},'Image':'img','Config':{'User':'1000:1000','Labels':{pilot.LABEL:'true',pilot.LABEL+'.object':identity['objectSha256']}},'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges=true'],'Memory':512*1024**2,'MemorySwap':512*1024**2,'NanoCpus':750000000,'PidsLimit':96,'Init':True,'RestartPolicy':{'Name':'no'},'Tmpfs':{'/tmp':'rw,noexec,nosuid,nodev,size=128m,mode=1777'}},'Mounts':[{'Type':'bind','Source':str(release/'dist'),'Destination':'/workspace/dist','RW':False},{'Type':'bind','Source':str(deps),'Destination':'/workspace/node_modules','RW':False}]}
        pilot.verify_container(info,release/'dist',identity['objectSha256'],'img',False,deps)
        for change in ('writable','missing','foreign'):
            bad=copy.deepcopy(info)
            if change=='writable':bad['Mounts'][1]['RW']=True
            elif change=='missing':bad['Mounts'].pop()
            else:bad['Mounts'][1]['Source']=str(self.src)
            with self.assertRaises(ValueError):pilot.verify_container(bad,release/'dist',identity['objectSha256'],'img',False,deps)
        pilot.cleanup_dist(release);self.assertFalse(release.exists());self.assertTrue(self.src.exists())
    def test_missing_stream(self):
        raw,files=runtime_fixture.fixture();identity,files=pilot.validate_bundle(raw,pilot.sha(raw));release=self.root/identity['objectSha256'];release.mkdir(mode=0o700)
        with self.assertRaises(ValueError):pilot.materialize_verified_release(release,identity,files,None)
        self.assertEqual(list(release.iterdir()),[])
if __name__=='__main__':unittest.main(verbosity=2)
