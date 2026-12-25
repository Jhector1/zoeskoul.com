import copy
import hashlib
import io
import json
import os
import http.server
import subprocess
import threading
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import publication_state as control
import publication_runtime as pilot
import publication_image_smoke as runtime_fixture
import publication_state as fenced
import production_runtime as runtime
import dependency_transfer as transfer
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'production'/'deployment'))
try:
    import hosting_static_rollout as rollout
finally:
    sys.path.pop(0)

class ProductionRuntime(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name).resolve();self.project='production-fixture'
        self.base,self.parent,self.root=runtime.roots(self.home,self.project,True)
        runtime.private_dir(self.root,True)
        self.rootpatch=patch.object(pilot,'ROOT',self.root);self.rootpatch.start();self.addCleanup(self.rootpatch.stop)
        self.addCleanup(self.cleanup)
        raw,_=runtime_fixture.fixture();b=json.loads(raw);b['buildProjectId']=self.project
        payload=b'export default 42;';self.src=self.home/'deps';self.src.mkdir();(self.src/'index.js').write_bytes(payload);(self.src/'index.js').chmod(0o644)
        b['runtimeDependencies'].update(treeBytes=len(payload),treeEntries=1,treeSha256=hashlib.sha256(b'F\0index.js\x000\x00'+str(len(payload)).encode()+b'\0'+payload).hexdigest())
        self.raw=json.dumps(b,separators=(',',':')).encode();self.digest=pilot.sha(self.raw);self.identity,self.files=pilot.validate_bundle(self.raw,self.digest)
        self.op={'operationId':'operation-production','projectId':self.project,'expectedGeneration':'0','action':'publish','target':{'deploymentId':'hosted-fixture','sourceVersion':1,'artifactHash':self.identity['artifactSha256'],'objectSha256':self.digest}}
        self.cfg={'hostname':'fixture-host','image':'ghcr.io/jhector1/zoeskoul-publish-pilot@sha256:'+'a'*64,'revision':'b'*40,'publicDomain':'example.com','maxCandidates':2,'projects':{self.project:{'host':'fixture.sites.zoebuild.test','operation':self.op,'snapshotSha256':self.identity['snapshotSha256'],'databaseRequired':False}}}
        self.pcfg={k:self.cfg[k] for k in ('image','revision')};self.pcfg['projectId']=self.project
        fenced.initialize(self.pcfg)
        self.d=['docker-fixture'];self.name=pilot.deployment_name(self.digest);self.image_id='sha256:'+'c'*64
        self.container=None;self.commands=[]
    def cleanup(self):
        for p in self.root.iterdir():
            if p.is_dir() and not p.is_symlink():pilot.cleanup_dist(p)
    def stream(self,op=None,raw=None,tail=b''):
        raw=self.raw if raw is None else raw
        result=io.BytesIO();result.write(fenced.STREAM_MAGIC+str(len(raw)).encode()+b'\n'+json.dumps(self.op if op is None else op).encode()+b'\n'+raw)
        transfer.emit_tree(self.src,self.identity['runtimeDependencies'],result);result.write(tail);result.seek(0);return result
    def command(self,args,**kwargs):
        self.commands.append(args)
        if args[1:3]==['container','ls']:
            return SimpleNamespace(stdout=(self.name+'\n').encode() if self.container is not None else b'',returncode=0)
        if args[1:3]==['container','inspect']:
            return SimpleNamespace(stdout=json.dumps([self.container]).encode(),returncode=0)
        if args[1]=='run':
            self.assertIn('--pull',args);self.assertIn('never',args);self.assertIn('none',args);self.assertNotIn('--publish',args);self.assertNotIn('DATABASE_URL',str(args))
            self.container={'Name':'/'+self.name,'State':{'Running':True},'Image':self.image_id,'Config':{'User':'1000:1000','Labels':{pilot.LABEL:'true',pilot.LABEL+'.object':self.digest},'Env':['ZOEBUILD_HOSTED_APPLICATION_ORIGIN=https://fixture.example.com']},'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges=true'],'Memory':512*1024**2,'MemorySwap':512*1024**2,'NanoCpus':750000000,'PidsLimit':96,'Init':True,'RestartPolicy':{'Name':'unless-stopped'},'Tmpfs':{'/tmp':'rw,noexec,nosuid,nodev,size=128m,mode=1777'}},'Mounts':[{'Type':'bind','Source':str(self.root/self.digest/'dist'),'Destination':'/workspace/dist','RW':False},{'Type':'bind','Source':str(self.root/self.digest/'node_modules'),'Destination':'/workspace/node_modules','RW':False}]}
            return SimpleNamespace(stdout=b'',returncode=0)
        if args[1:3]==['rm','-f']:
            self.assertEqual(args[3],self.name);self.container=None;return SimpleNamespace(stdout=b'',returncode=0)
        raise AssertionError(args)
    def run_prepare(self,stream=None,smoke_error=None):
        def verify_smoke(d,name,files,hosted_origin=None):
            self.assertEqual((d,name,hosted_origin),(self.d,self.name,'https://fixture.example.com'))
            self.assertIsInstance(files,pilot.StagedFiles)
            self.assertEqual(dict(files),self.files)
            if smoke_error:raise smoke_error
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke',side_effect=verify_smoke) as smoke:
            result=runtime.prepare(self.cfg,self.project,self.base,self.parent,self.root,self.d,stream or self.stream())
            smoke.assert_called_once()
            return result
    def static_rollout_fixture(self):
        import time
        import production_route_grants as routes
        self.run_prepare()
        runtime.write_admission(self.root,self.cfg['projects'][self.project])
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke'):
            runtime.commit(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(self.op).encode()+b'\n'+self.raw))
        self.container['Id']='e'*64
        selected=control.read_runtime(self.root,self.project);entry=self.cfg['projects'][self.project]
        now=time.time_ns()//1000000
        routes.install(self.root,entry,{**self.op['target'],'projectId':self.project,'ownerId':'owner-fixture','hostname':entry['host'],'operationId':self.op['operationId'],'fence':selected['fence'],'snapshotSha256':entry['snapshotSha256'],'activatedAt':selected['activation']['activatedAt'],'databaseRequired':False,'customHostnames':['my.customer.com'],'issuedAtMs':now,'expiresAtMs':now+10000})
        # A retained rollback artifact has no container and preserves all the
        # original materialized bytes and exact dependency tree.
        b=json.loads(self.raw);b['sourceVersion']=2;raw=json.dumps(b,separators=(',',':')).encode()
        digest=pilot.sha(raw);identity,files=pilot.validate_bundle(raw,digest)
        directory=runtime.private_dir(self.root/digest,True)
        dep=io.BytesIO();transfer.emit_tree(self.src,identity['runtimeDependencies'],dep);dep.seek(0)
        pilot.materialize_verified_release(directory,identity,files,dep)
        receipt={**identity,'runtimeKind':'node-server-bundle-v1','image':self.cfg['image'],'imageId':self.image_id,'revision':self.cfg['revision'],'container':pilot.deployment_name(digest),'hostedOrigin':'https://fixture.example.com'}
        (directory/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');(directory/'receipt.json').chmod(0o600)
        runtime.write_lifecycle(directory,'reclaimed',self.op,'inactive-release')
        self.rollout_image='ghcr.io/jhector1/zoeskoul-publish-pilot@sha256:'+'f'*64
        self.rollout_revision='d'*40;self.rollout_id='sha256:'+'f'*64
        return digest

    def rollout_command(self,args,**kwargs):
        if args[1:3]==['container','ls'] and '--filter' in args:
            name=args[args.index('--filter')+1]
            self.commands.append(args)
            return SimpleNamespace(stdout=(self.name+'\n').encode() if self.container is not None and name=='name=^/'+self.name+'$' else b'',returncode=0)
        if args[1:3]==['rm','-f']:
            self.assertIsNotNone(self.container);self.assertEqual(args[3],self.container['Id'])
            return self.command([args[0],'rm','-f',self.name],**kwargs)
        if args[1]=='run':
            result=self.command(args,**kwargs)
            new=args[-1]==self.rollout_image
            self.container['Image']=self.rollout_id if new else self.image_id
            self.container['Id']='f'*64 if new else 'e'*64
            return result
        return self.command(args,**kwargs)

    def rollout_identity(self,d,image,revision,production=False):
        self.assertTrue(production)
        if image==self.rollout_image:
            self.assertEqual(revision,self.rollout_revision);return self.rollout_id
        self.assertEqual(image,self.cfg['image']);self.assertEqual(revision,self.cfg['revision']);return self.image_id

    def test_static_rollout_retains_active_and_reclaimed_release_and_restores_exact_receipts(self):
        inactive=self.static_rollout_fixture()
        events=[];seen=[]
        def record(event,detail):events.append((event,detail))
        def smoke(d,name,files,hosted_origin=None):seen.append(hosted_origin)
        old_state=control.read_runtime(self.root,self.project)
        original={x:rollout._rollout_receipt_bytes(self.root/x) for x in (self.digest,inactive)}
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.rollout_command),patch.object(pilot,'verify_image',side_effect=self.rollout_identity),patch.object(pilot,'smoke',side_effect=smoke):
            plan=rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            self.assertEqual(len(plan['projects'][0]['releases']),2)
            digest=rollout.static_rollout_digest(plan)
            commands=len(self.commands)
            with self.assertRaisesRegex(Exception,'closed required'):
                rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:(_ for _ in ()).throw(RuntimeError('closed required')),record)
            self.assertEqual(len(self.commands),commands);self.assertEqual(events,[])
            rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record)
            self.assertEqual(self.container['Image'],self.rollout_id)
            self.assertEqual(seen,['https://fixture.example.com','https://my.customer.com'])
            for release in plan['projects'][0]['releases']:
                self.assertEqual(rollout._rollout_receipt_bytes(self.root/release['digest']),release['newReceipt'])
                a=json.loads(release['oldReceipt']);b=json.loads(release['newReceipt'])
                self.assertEqual({k:v for k,v in a.items() if k not in ('image','revision','imageId')},{k:v for k,v in b.items() if k not in ('image','revision','imageId')})
            self.assertEqual(control.read_runtime(self.root,self.project),old_state)
            with self.assertRaisesRegex(Exception,'HOSTING_ROLLOUT_POLICY_NOT_SELECTED'):
                rollout.verify_static_rollout_selected(plan,digest,self.parent,self.d)
            with patch.object(runtime,'read_config',return_value=plan['newConfig']):
                self.assertEqual(rollout.verify_static_rollout_selected(plan,digest,self.parent,self.d)['activeProjects'],1)
            attempts={(e['projectId'],e['objectSha256']) for event,e in events if event=='static-runtime-release-intent'}
            self.assertEqual(attempts,{(self.project,self.digest),(self.project,inactive)})
            with self.assertRaises(Exception):rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record)
            rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record,restore=True,attempted=attempts)
            self.assertEqual(self.container['Image'],self.image_id)
            self.assertEqual({x:rollout._rollout_receipt_bytes(self.root/x) for x in original},original)
            self.assertEqual(control.read_runtime(self.root,self.project),old_state)
            self.assertEqual(seen[-1],'https://fixture.example.com')
            self.assertTrue(rollout.verify_static_rollout_selected(plan,digest,self.parent,self.d,restored=True)['restored'])

    def test_static_rollout_failed_smoke_requires_journaled_restore(self):
        inactive=self.static_rollout_fixture();events=[]
        def record(event,detail):events.append((event,detail))
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.rollout_command),patch.object(pilot,'verify_image',side_effect=self.rollout_identity),patch.object(pilot,'smoke') as smoke:
            plan=rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            digest=rollout.static_rollout_digest(plan)
            smoke.side_effect=RuntimeError('candidate smoke failed')
            with self.assertRaisesRegex(RuntimeError,'candidate smoke failed'):
                rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record)
            self.assertEqual(self.container['Image'],self.rollout_id)
            attempts={(e['projectId'],e['objectSha256']) for event,e in events if event=='static-runtime-release-intent'}
            smoke.side_effect=None
            with self.assertRaises(Exception):rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record,restore=True,attempted=())
            rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,record,restore=True,attempted=attempts)
            self.assertEqual(self.container['Image'],self.image_id)
            for release in plan['projects'][0]['releases']:self.assertEqual(rollout._rollout_receipt_bytes(self.root/release['digest']),release['oldReceipt'])

    def test_static_rollout_interrupted_remove_restores_only_journaled_release(self):
        self.static_rollout_fixture();events=[]
        def command(args,**kwargs):
            result=self.rollout_command(args,**kwargs)
            if args[1:3]==['rm','-f']:raise RuntimeError('lost removal acknowledgement')
            return result
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=command),patch.object(pilot,'verify_image',side_effect=self.rollout_identity),patch.object(pilot,'smoke'):
            plan=rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            digest=rollout.static_rollout_digest(plan)
            with self.assertRaisesRegex(RuntimeError,'lost removal acknowledgement'):
                rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,lambda *e:events.append(e))
            self.assertIsNone(self.container)
            attempts={(e['projectId'],e['objectSha256']) for event,e in events if event=='static-runtime-release-intent'}
            with self.assertRaisesRegex(Exception,'HOSTING_ROLLOUT_ACTIVE_MISSING'):
                rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,lambda *e:events.append(e),restore=True,attempted=())
            with patch.object(pilot,'command',side_effect=self.rollout_command):
                rollout.execute_static_rollout(plan,digest,self.base,self.parent,self.d,lambda:None,lambda *e:events.append(e),restore=True,attempted=attempts)
            self.assertEqual(self.container['Image'],self.image_id)
            self.assertTrue(rollout.verify_static_rollout_selected(plan,digest,self.parent,self.d,restored=True)['restored'])

    def test_static_rollout_rejects_database_and_plan_drift_before_mutation(self):
        self.static_rollout_fixture();events=[]
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.rollout_command),patch.object(pilot,'verify_image',side_effect=self.rollout_identity),patch.object(pilot,'smoke'):
            self.cfg['projects'][self.project]['databaseRequired']=True
            with self.assertRaisesRegex(Exception,'HOSTING_ROLLOUT_DATABASE_DENIED'):
                rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            self.cfg['projects'][self.project]['databaseRequired']=False
            plan=rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            with self.assertRaises(Exception):rollout.execute_static_rollout(plan,'0'*64,self.base,self.parent,self.d,lambda:None,lambda *e:events.append(e))
            self.assertEqual(events,[]);self.assertEqual(self.container['Image'],self.image_id)
            with patch.object(runtime,'read_lifecycle',return_value=None):
                with self.assertRaises(Exception):rollout.static_rollout_plan(self.cfg,self.parent,self.d,self.rollout_image,self.rollout_revision)
            self.assertEqual(self.container['Image'],self.image_id)

    def no_activation(self):self.assertEqual(fenced.status(self.pcfg),{'fence':'0','acknowledgement':None})
    def test_real_materialization_and_private_candidate(self):
        runtime.parse_config(self.cfg);result=self.run_prepare();self.assertEqual(result,{'state':'private-runtime-ready','projectId':self.project,'operationId':self.op['operationId'],'objectSha256':self.digest,'publicRouting':False,'databaseAdmitted':False})
        receipt=control.read_private(self.root/self.digest/'receipt.json');pilot.verify_retained_release(self.root/self.digest,self.identity,self.files,receipt);self.assertEqual(receipt['hostedOrigin'],'https://fixture.example.com');self.no_activation()
        lifecycle=(self.root/self.digest/runtime.LIFECYCLE_FILE).read_bytes()
        self.cfg['maxCandidates']=1
        self.assertEqual(self.run_prepare(),result)
        self.assertEqual((self.root/self.digest/runtime.LIFECYCLE_FILE).read_bytes(),lifecycle)
        self.assertEqual(sum(x[1]=='run' for x in self.commands),1);self.no_activation()

    def test_exact_prepare_retry_at_full_compute_budget(self):
        self.cfg['resourceBudget']=self.resource_budget()
        self.cfg['resourceBudget'].update(runtime.APP_RESOURCES)
        with patch.object(runtime,'host_resources',return_value=self.resource_host()):
            first=self.run_prepare()
            self.assertEqual(self.run_prepare(),first)
        self.assertEqual(sum(x[1]=='run' for x in self.commands),1);self.no_activation()

    def test_exact_prepare_retry_fails_closed_on_lifecycle_or_wire_drift(self):
        self.run_prepare();self.cfg['maxCandidates']=1
        with self.assertRaisesRegex(Exception,'DEPENDENCY_TRAILING_BYTES'):
            self.run_prepare(self.stream(tail=b'x'))
        with self.assertRaisesRegex(Exception,'Container identity mismatch'):
            self.container['Image']='sha256:'+'f'*64
            self.run_prepare()
        self.container['Image']=self.image_id
        path=self.root/self.digest/runtime.LIFECYCLE_FILE
        original=path.read_bytes()
        for change in ({'operationId':'other-operation'},{'fence':'1'},{'state':'reclaimed'}):
            path.write_text(json.dumps(dict(json.loads(original),**change)))
            with self.assertRaisesRegex(Exception,'HOSTING_PREPARED_CANDIDATE_IDENTITY'):
                self.run_prepare()
        path.unlink()
        with self.assertRaisesRegex(Exception,'HOSTING_PREPARED_CANDIDATE_IDENTITY'):
            self.run_prepare()
        path.write_bytes(original);path.chmod(0o600)
        self.assertEqual(sum(x[1]=='run' for x in self.commands),1)
        self.assertFalse(any(x[1:3]==['rm','-f'] for x in self.commands));self.no_activation()

    def test_exact_database_prepare_retry_requires_matching_handoff_and_runtime(self):
        from unittest.mock import Mock
        self.run_prepare();self.cfg['projects'][self.project]['databaseRequired']=True
        entry=self.cfg['projects'][self.project]
        handoff={'resourceId':'fixture','password':'not-a-real-secret'}
        db=Mock();db.handoff=dict(handoff)
        observed=control.read_runtime(self.root,self.project)
        def replay(value):
            wire=io.BytesIO();transfer.emit_tree(self.src,self.identity['runtimeDependencies'],wire);wire.seek(0)
            return runtime.prepare_staged(self.cfg,self.cfg,entry,self.project,self.parent,self.root,self.d,wire,self.op,self.identity,self.files,value)
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(runtime,'check_capacity') as capacity,patch.object(runtime,'verify_retained_runtime',return_value=(self.container,db)) as verify,patch.object(pilot,'smoke') as smoke,patch.object(pilot,'_prepare_verified_release') as allocate:
            result=replay(handoff)
            self.assertTrue(result['databaseAdmitted']);self.assertFalse(result['publicRouting'])
            capacity.assert_called_once_with(self.cfg,self.parent,self.d,admission_only=True,reuse_existing=True)
            verify.assert_called_once_with(self.cfg,self.project,self.root,self.d,self.identity,self.files,wait_retained=True)
            self.assertEqual(db.verify.call_count,2);smoke.assert_called_once()
            with self.assertRaisesRegex(Exception,'HOSTING_PREPARED_CANDIDATE_HANDOFF'):
                replay(dict(handoff,password='different'))
            with self.assertRaisesRegex(Exception,'HOSTING_PREPARED_CANDIDATE_DATABASE'):
                replay(None)
            db.verify.side_effect=RuntimeError('relay unavailable')
            with self.assertRaisesRegex(Exception,'relay unavailable'):replay(handoff)
            allocate.assert_not_called();self.assertEqual(smoke.call_count,1)
        self.assertEqual(control.read_runtime(self.root,self.project),observed)
        self.no_activation()
    def test_commit_retained_candidate_exactly_once(self):
        self.run_prepare()
        def frame(raw=None):return io.BytesIO(json.dumps(self.op).encode()+b'\n'+(self.raw if raw is None else raw))
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke') as smoke:
            with self.assertRaises(Exception):runtime.commit(self.cfg,self.project,self.base,self.root,self.d,frame(b'bad'))
            self.no_activation()
            ack=runtime.commit(self.cfg,self.project,self.base,self.root,self.d,frame())
            self.assertEqual(fenced.status(self.pcfg)['fence'],'1')
            self.assertEqual(runtime.commit(self.cfg,self.project,self.base,self.root,self.d,frame()),ack)
            self.assertEqual(smoke.call_count,1)
        self.assertEqual(sum(x[1]=='run' for x in self.commands),1)
    def test_republish_committed_static_artifact_at_capacity(self):
        self.run_prepare()
        previous=copy.deepcopy(self.cfg['projects'][self.project])
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke'):
            runtime.commit(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(self.op).encode()+b'\n'+self.raw))
        self.cfg['maxCandidates']=1
        op={**self.op,'operationId':'second-operation','expectedGeneration':'1'}
        entry={**previous,'operation':op}
        runtime.write_admission(self.root,previous)
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command):
            admitted=runtime.admit(self.cfg,self.home,self.project,self.d,io.BytesIO(json.dumps(entry).encode()))
            self.assertEqual(admitted['operationId'],op['operationId'])
        before=control.read_runtime(self.root,self.project)
        receipt=(self.root/self.digest/'receipt.json').read_bytes()
        self.assertTrue(runtime.reuses_committed_static(previous,entry,before))
        self.assertFalse(runtime.reuses_committed_static(previous,{**entry,'databaseRequired':True},before))
        self.assertFalse(runtime.reuses_committed_static(previous,{**entry,'snapshotSha256':'f'*64},before))
        with self.assertRaisesRegex(Exception,'DEPENDENCY_TRAILING_BYTES'):self.run_prepare(self.stream(op=op,tail=b'x'))
        self.assertEqual(control.read_runtime(self.root,self.project),before)
        self.container['Image']='sha256:'+'f'*64
        with self.assertRaisesRegex(Exception,'Container identity mismatch'):self.run_prepare(self.stream(op=op))
        self.container['Image']=self.image_id
        self.assertEqual(control.read_runtime(self.root,self.project),before)
        result=self.run_prepare(self.stream(op=op));self.assertEqual(result['operationId'],op['operationId'])
        self.assertEqual(control.read_runtime(self.root,self.project),before)
        self.assertEqual((self.root/self.digest/'receipt.json').read_bytes(),receipt)
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke'):
            ack=runtime.commit(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(op).encode()+b'\n'+self.raw))
        self.assertEqual(ack['fence'],'2')
        self.assertEqual(sum(x[1]=='run' for x in self.commands),1)
        self.assertFalse(any(x[1:3]==['rm','-f'] for x in self.commands))
    def test_database_grants_exact_binding_and_expiry(self):
        import production_runtime_grants as g
        import time
        entry=self.cfg['projects'][self.project];entry['databaseRequired']=True
        start=time.time_ns()//1000000
        grant={**self.op['target'],'projectId':self.project,'ownerId':'owner-fixture','hostname':entry['host'],'operationId':self.op['operationId'],'sourceOperationId':self.op['operationId'],'fence':'1','snapshotSha256':entry['snapshotSha256'],'resourceId':'resource-fixture','allocationId':'a'*32,'clusterSystemId':'12345','phase':'pending','activationToken':None,'issuedAtMs':start,'expiresAtMs':start+10000}
        grant['database']=g.derive_database(self.project,grant['allocationId'])
        self.assertEqual(g.install(self.root,entry,grant)['state'],'runtime-grant-installed')
        self.assertEqual(g.read(self.root,entry),grant)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_REPLAY'):g.install(self.root,entry,grant)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_DATABASE'):g.install(self.root,entry,{**grant,'database':'other'})
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_EXPIRED'):g.validate(grant,entry,{'fence':'0'},start+10000)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_BINDING_CHANGED'):g.install(self.root,entry,{**grant,'issuedAtMs':start+1,'expiresAtMs':start+10001,'resourceId':'other-resource'})
    def test_database_grant_republication_follows_exact_next_fence(self):
        import production_runtime_grants as g
        import publication_state as authority
        import time
        entry=copy.deepcopy(self.cfg['projects'][self.project]);entry['databaseRequired']=True
        now=time.time_ns()//1000000
        old={**self.op['target'],'projectId':self.project,'ownerId':'owner-fixture','hostname':entry['host'],'operationId':self.op['operationId'],'sourceOperationId':self.op['operationId'],'fence':'1','snapshotSha256':entry['snapshotSha256'],'resourceId':'resource-fixture','allocationId':'a'*32,'clusterSystemId':'12345','phase':'pending','activationToken':None,'issuedAtMs':now,'expiresAtMs':now+10000}
        old['database']=g.derive_database(self.project,old['allocationId'])
        state=fenced.checked_runtime(self.pcfg)
        state.apply(self.op,lambda expected:expected)
        first=authority.read_runtime(self.root,self.project)
        old.update(phase='committed',activationToken=first['activation']['activatedAt'])
        g.install(self.root,entry,old)
        next_entry=copy.deepcopy(entry)
        op=next_entry['operation'];op.update(operationId='second-operation',expectedGeneration='1')
        op['target'].update(deploymentId='second-deployment',sourceVersion=2,objectSha256='e'*64,artifactHash='f'*64)
        next_entry['snapshotSha256']='d'*64
        new={**old,**op['target'],'operationId':op['operationId'],'sourceOperationId':op['operationId'],'fence':'2','snapshotSha256':next_entry['snapshotSha256'],'phase':'pending','activationToken':None,'issuedAtMs':now+1,'expiresAtMs':now+10001}
        self.assertEqual(g.validate(new,next_entry,first,now+1),new)
        for bad_state in ({**first,'fence':'0'},{**first,'fence':'2'},{**first,'fence':'3'}):
            with self.assertRaisesRegex(Exception,'HOSTING_GRANT_FENCE'):g.validate(new,next_entry,bad_state,now+1)
        g.install(self.root,next_entry,new)
        self.assertEqual(g.read(self.root,next_entry),new)
        self.assertEqual(g.read(self.root,entry),old)
        self.assertNotEqual(g.runtime_directory(self.root,entry),g.runtime_directory(self.root,next_entry))
        renewed={**old,'issuedAtMs':now+2,'expiresAtMs':now+10002}
        g.install(self.root,entry,renewed)
        self.assertEqual(g.read(self.root,next_entry),new)
        state.apply(op,lambda expected:expected)
        second=authority.read_runtime(self.root,self.project)
        self.assertEqual(g.validate(new,next_entry,second,now+2),new)
        committed={**new,'phase':'committed','activationToken':second['activation']['activatedAt'],'issuedAtMs':now+3,'expiresAtMs':now+10003}
        g.install(self.root,next_entry,committed)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_REGRESSION'):g.install(self.root,next_entry,{**new,'issuedAtMs':now+4,'expiresAtMs':now+10004})
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_FENCE'):g.validate(old,entry,second,now)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_FENCE'):g.install(self.root,entry,{**renewed,'issuedAtMs':now+5,'expiresAtMs':now+10005})

    def test_retained_database_reactivation_reuses_original_mount_and_fences_new_authority(self):
        import production_runtime_grants as g
        import production_database_runtime as db
        import time
        entry=copy.deepcopy(self.cfg['projects'][self.project]);entry['databaseRequired']=True
        now=time.time_ns()//1000000
        old={**self.op['target'],'projectId':self.project,'ownerId':'owner-fixture','hostname':entry['host'],'operationId':self.op['operationId'],'sourceOperationId':self.op['operationId'],'fence':'1','snapshotSha256':entry['snapshotSha256'],'resourceId':'resource-fixture','allocationId':'a'*32,'clusterSystemId':'12345','phase':'pending','activationToken':None,'issuedAtMs':now,'expiresAtMs':now+10000}
        old['database']=g.derive_database(self.project,old['allocationId'])
        state=fenced.checked_runtime(self.pcfg)
        g.install(self.root,entry,old)
        bridge=self.root/self.digest/'database-runtime';bridge.parent.mkdir(mode=0o700);bridge.mkdir(mode=0o700)
        db.private_write(bridge/'target.json',{'binding':g.source_binding(old),'target':{}})
        ack=state.apply(self.op,lambda expected:expected)
        old.update(phase='committed',activationToken=ack['activation']['activatedAt'],issuedAtMs=now+1,expiresAtMs=now+10001);g.install(self.root,entry,old)
        stop={**self.op,'operationId':'unpublish-operation','expectedGeneration':'1','action':'unpublish','target':None};state.apply(stop,lambda expected:expected)
        rollback={**self.op,'operationId':'rollback-operation','expectedGeneration':'2','action':'rollback'}
        retained={**entry,'operation':rollback}
        fresh={**old,'operationId':rollback['operationId'],'fence':'3','phase':'pending','activationToken':None,'issuedAtMs':now+2,'expiresAtMs':now+10002}
        self.assertEqual(g.runtime_directory(self.root,entry),g.runtime_directory(self.root,retained))
        for bad in ({**fresh,'sourceOperationId':'wrong-source'},{**fresh,'resourceId':'other-resource'},{**fresh,'fence':'2'}):
            with self.assertRaises(Exception):g.install(self.root,retained,bad)
        g.install(self.root,retained,fresh);self.assertEqual(g.read(self.root,retained),fresh)
        self.assertEqual(g.source_binding(fresh),g.source_binding(old))
        with self.assertRaises(Exception):g.install(self.root,entry,{**old,'issuedAtMs':now+3,'expiresAtMs':now+10003})
        ack=state.apply(rollback,lambda expected:expected)
        committed={**fresh,'phase':'committed','activationToken':ack['activation']['activatedAt'],'issuedAtMs':now+4,'expiresAtMs':now+10004}
        g.install(self.root,retained,committed);self.assertEqual(g.read(self.root,retained),committed)
        with self.assertRaisesRegex(Exception,'HOSTING_GRANT_REGRESSION'):g.install(self.root,retained,{**fresh,'issuedAtMs':now+5,'expiresAtMs':now+10005})

    def test_database_rollback_requires_pending_admission_and_retained_proof(self):
        self.run_prepare()
        state=fenced.checked_runtime(self.pcfg);state.apply(self.op,lambda expected:expected)
        cfg=copy.deepcopy(self.cfg);entry=cfg['projects'][self.project];entry['databaseRequired']=True
        directory=self.root/self.digest;receipt=control.read_private(directory/'receipt.json');receipt['databaseRuntime']={'fixture':True}
        (directory/'receipt.json').write_text(json.dumps(receipt))
        stop={**self.op,'operationId':'unpublish-operation','expectedGeneration':'1','action':'unpublish','target':None};state.apply(stop,lambda expected:expected)
        entry['operation']=stop
        rollback={**self.op,'operationId':'rollback-operation','expectedGeneration':'2','action':'rollback'}
        def frame():return io.BytesIO(json.dumps(rollback).encode()+b'\n')
        with patch.object(runtime,'read_config',return_value=cfg),patch.object(pilot,'smoke') as smoke,patch.object(runtime,'verify_retained_runtime') as verify:
            with self.assertRaisesRegex(Exception,'HOSTING_ROLLBACK_DATABASE_GRANT_REQUIRED'):runtime.apply_management(cfg,self.project,self.base,self.root,self.d,frame())
            self.assertEqual(state.read()['fence'],'2');verify.assert_not_called()
            runtime.write_admission(self.root,{**entry,'operation':rollback},'pending-admission.json')
            verify.side_effect=RuntimeError('fixture denied')
            with self.assertRaisesRegex(Exception,'fixture denied'):runtime.apply_management(cfg,self.project,self.base,self.root,self.d,frame())
            self.assertEqual(state.read()['fence'],'2');smoke.assert_not_called()
            from unittest.mock import Mock
            db=Mock();verify.side_effect=None;verify.return_value=({'Name':'/'+self.name},db)
            ack=runtime.apply_management(cfg,self.project,self.base,self.root,self.d,frame());self.assertEqual(ack['fence'],'3');db.verify.assert_called_once();smoke.assert_called_once()

    def test_ssh_runtime_selects_exact_operation_route_uses_committed(self):
        import production_hosted_control as cli
        entry=self.cfg['projects'][self.project]
        pending=copy.deepcopy(entry);pending['operation'].update(operationId='second-operation',expectedGeneration='1')
        runtime.write_admission(self.root,pending,'pending-admission.json')
        for operation,installer,expected in (('renew-runtime-grant',cli.grants,pending),('renew-runtime-grant',cli.grants,entry),('renew-route-grant',cli.route_grants,entry)):
            grant={'operationId':expected['operation']['operationId']}
            with patch('sys.argv',['fixture',operation,self.project]),patch.object(runtime,'guard',return_value=(self.cfg,SimpleNamespace(pw_dir=self.home,pw_uid=os.getuid()))),patch.object(runtime,'read_config',return_value=self.cfg),patch.object(cli,'read_renewal_owner',return_value='worker'),patch('sys.stdin',SimpleNamespace(buffer=io.BytesIO(json.dumps(grant).encode()))),patch.object(installer,'install',return_value={'state':'fixture'}) as install,patch('sys.stdout',new=io.StringIO()):
                cli.main()
                install.assert_called_once_with(self.root,expected,grant)

    def test_renewal_owner_file_and_exclusive_grant_dispatch(self):
        import production_hosted_control as cli
        marker=self.home/'renewal-owner'
        self.assertEqual(cli.read_renewal_owner(marker,os.getuid()),'worker')
        for owner in ('worker','independent'):
            marker.write_text(owner+'\n');marker.chmod(0o644)
            self.assertEqual(cli.read_renewal_owner(marker,os.getuid()),owner)
            for dedicated in (False,True):
                if dedicated==(owner=='independent'):cli.require_renewal_owner(owner,dedicated)
                else:
                    with self.assertRaisesRegex(Exception,'HOSTING_RENEWAL_OWNER_DENIED'):cli.require_renewal_owner(owner,dedicated)
            for operation,installer in (('renew-runtime-grant',cli.grants),('renew-route-grant',cli.route_grants)):
                for dedicated in (False,True):
                    grant={'operationId':self.op['operationId']}
                    with patch('sys.argv',['fixture','--ssh-renewal' if dedicated else '--ssh']),patch.dict(os.environ,{'SSH_ORIGINAL_COMMAND':operation+' '+self.project}),patch.object(runtime,'guard',return_value=(self.cfg,SimpleNamespace(pw_dir=self.home,pw_uid=os.getuid()))),patch.object(runtime,'read_config',return_value=self.cfg),patch.object(cli,'read_renewal_owner',return_value=owner),patch('sys.stdin',SimpleNamespace(buffer=io.BytesIO(json.dumps(grant).encode()))),patch.object(installer,'install',return_value={'state':'fixture'}) as install,patch('sys.stdout',new=io.StringIO()):
                        if dedicated==(owner=='independent'):cli.main();install.assert_called_once()
                        else:
                            with self.assertRaisesRegex(Exception,'HOSTING_RENEWAL_OWNER_DENIED'):cli.main()
                            install.assert_not_called()
        for raw in ('unknown\n','independent','worker\nindependent\n',''):
            marker.write_text(raw)
            with self.assertRaises(Exception):cli.read_renewal_owner(marker,os.getuid())
        marker.write_text('worker\n');marker.chmod(0o666)
        with self.assertRaises(Exception):cli.read_renewal_owner(marker,os.getuid())
        marker.unlink();marker.symlink_to(self.home/'missing')
        with self.assertRaises(OSError):cli.read_renewal_owner(marker,os.getuid())
        marker.unlink()
        with cli.renewal_owner_lock(self.home):
            import fcntl
            with (self.home/'.zoebuild-renewal-owner.lock').open('rb') as f:
                with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        for dedicated in (False,True):
            with patch('sys.argv',['fixture','--ssh-renewal' if dedicated else '--ssh']),patch.dict(os.environ,{'SSH_ORIGINAL_COMMAND':'renewal-owner-status renewal-service'}),patch.object(runtime,'guard',return_value=(self.cfg,SimpleNamespace(pw_dir=self.home,pw_uid=os.getuid()))),patch.object(cli,'read_renewal_owner',return_value='worker'),patch('sys.stdin',SimpleNamespace(buffer=io.BytesIO(b''))),patch('sys.stdout',new=io.StringIO()) as out:
                cli.main();self.assertEqual(json.loads(out.getvalue()),{'protocol':1,'owner':'worker'})
        for command in ('renewal-owner-status project-test','renewal-owner-status renewal-service;id','renewal-owner-status  renewal-service'):
            with self.assertRaises(Exception):cli.ssh_arguments(command,renewal_only=True)

    def test_database_handoff_rejects_migration_role(self):
        import production_database_runtime as db
        import production_runtime_grants as g
        entry=self.cfg['projects'][self.project];entry['databaseRequired']=True
        database=g.derive_database(self.project,'a'*32)
        x={'resourceId':'resource-fixture','allocationId':'a'*32,'clusterSystemId':'12345','database':database,'username':database+'_r','password':'b'*64,'host':'127.0.0.1','port':55434,'caPem':'-----BEGIN CERTIFICATE-----\nfixture'}
        def read(value):return db.read_handoff(io.BytesIO(json.dumps(value).encode()+b'\n'),entry)
        self.assertEqual(read(x),x)
        with self.assertRaisesRegex(Exception,'HOSTING_DB_HANDOFF_ROLE'):read({**x,'username':database+'_m'})
        with self.assertRaisesRegex(Exception,'HOSTING_DB_HANDOFF_TRANSPORT'):read({**x,'host':'8.8.8.8'})
        obj=db.DatabaseRuntime(self.root,entry,x,self.d,self.cfg['image'],self.image_id)
        self.assertNotIn(x['password'],json.dumps(obj.metadata()))
        obj.relay.mkdir(parents=True)
        self.assertNotIn(x['password'],str(obj.app_options()))
        self.assertIn(x['password'],obj.app_env()['DATABASE_URL'])
    def test_bad_operation_before_docker(self):
        op={**self.op,'operationId':'not-admitted'}
        with self.assertRaisesRegex(Exception,'HOSTING_OPERATION_NOT_ADMITTED'):self.run_prepare(self.stream(op=op))
        self.assertEqual(self.commands,[]);self.no_activation()
    def test_bad_snapshot_before_docker(self):
        self.cfg['projects'][self.project]['snapshotSha256']='0'*64
        with self.assertRaisesRegex(Exception,'HOSTING_ARTIFACT_NOT_ADMITTED'):self.run_prepare()
        self.assertEqual(self.commands,[])
    def test_bad_dependency_no_container(self):
        with self.assertRaisesRegex(Exception,'DEPENDENCY_TRAILING_BYTES'):self.run_prepare(self.stream(tail=b'x'))
        self.assertFalse((self.root/self.digest).exists());self.assertIsNone(self.container);self.no_activation()
    def test_smoke_failure_removes_exact_candidate(self):
        with self.assertRaisesRegex(Exception,'fixture failure'):self.run_prepare(smoke_error=RuntimeError('fixture failure'))
        self.assertFalse((self.root/self.digest).exists());self.assertIsNone(self.container);self.no_activation()
    def test_daemon_failure_is_not_absence(self):
        with patch.object(pilot,'command',side_effect=RuntimeError('daemon unavailable')):
            with self.assertRaisesRegex(RuntimeError,'daemon unavailable'):runtime.inspect_exact(self.d,self.name)
    def test_capacity_and_orphan_fail_closed(self):
        with patch.object(pilot,'command',return_value=SimpleNamespace(stdout=(self.name+'\n').encode())):
            with self.assertRaisesRegex(Exception,'HOSTING_UNRECONCILED_CONTAINERS'):runtime.check_capacity(self.cfg,self.parent,self.d)
        self.run_prepare();self.cfg['maxCandidates']=1
        with patch.object(pilot,'command',side_effect=self.command):
            with self.assertRaisesRegex(Exception,'HOSTING_CAPACITY_EXHAUSTED'):runtime.check_capacity(self.cfg,self.parent,self.d)
    def resource_budget(self):
        return {'memoryMiB':4096,'cpuMillis':6000,'pids':1000,'reserveMemoryMiB':1024,'reserveDiskMiB':5120,'reserveInodes':1024}
    def resource_host(self):
        return {'memoryTotalMiB':8192,'memoryAvailableMiB':7000,'cpuMillis':8000,'disks':[{'bytes':20*1024**3,'inodes':1000000,'block':4096},{'bytes':20*1024**3,'inodes':1000000,'block':4096}]}
    def test_resource_admission_is_not_project_count(self):
        home=self.home/'resource-dynamic';home.mkdir(mode=0o700)
        policy={k:v for k,v in self.cfg.items() if k!='projects'};policy['resourceBudget']=self.resource_budget()
        def current():return runtime.load_admissions(policy,home)
        with patch.object(runtime,'read_config',side_effect=current),patch.object(pilot,'command',side_effect=self.command),patch.object(runtime,'host_resources',return_value=self.resource_host()):
            for i in range(6):
                project='resource-project-'+str(i);entry=copy.deepcopy(self.cfg['projects'][self.project]);entry['operation']['projectId']=project;entry['host']='resource-'+str(i)+'.sites.zoebuild.test'
                self.assertEqual(runtime.admit(current(),home,project,self.d,io.BytesIO(json.dumps(entry).encode()))['projectId'],project)
            self.assertEqual(len(current()['projects']),6)
            self.assertIsNone(self.container)
    def test_resource_prepare_reserves_app_and_relay(self):
        self.cfg['resourceBudget']=self.resource_budget()
        with patch.object(runtime,'host_resources',return_value=self.resource_host()):self.run_prepare()
        with patch.object(pilot,'command',side_effect=self.command),patch.object(runtime,'host_resources',return_value=self.resource_host()):
            _,candidates=runtime.capacity_inventory(self.cfg,self.parent,self.d)
            self.assertEqual(runtime.resource_usage(self.d,candidates),runtime.APP_RESOURCES)
            self.cfg['resourceBudget']['memoryMiB']=1100
            runtime.check_capacity(self.cfg,self.parent,self.d)
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_BUDGET_EXHAUSTED'):runtime.check_capacity(self.cfg,self.parent,self.d,database_required=True)
            # A stopped container is still reserved until an explicit safe lifecycle policy exists.
            self.container['State']['Running']=False
            self.assertEqual(runtime.resource_usage(self.d,candidates),runtime.APP_RESOURCES)
            self.container['HostConfig']['Memory']=1
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_CONTAINER_DRIFT'):runtime.check_capacity(self.cfg,self.parent,self.d)
    def test_resource_policy_and_headroom_fail_closed(self):
        budget=self.resource_budget();host=self.resource_host();used={k:0 for k in runtime.APP_RESOURCES};request=runtime.APP_RESOURCES
        runtime.require_resource_headroom(budget,used,host,request,1024,100)
        for key,value in [('memoryMiB',True),('reserveMemoryMiB',1),('reserveDiskMiB',0),('cpuMillis',749),('pids',95),('reserveInodes',1)]:
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_POLICY'):runtime.validate_budget(dict(budget,**{key:value}))
        with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_POLICY_SHAPE'):runtime.validate_budget(dict(budget,unknown=1))
        for change in ({'memoryTotalMiB':4000},{'cpuMillis':4000}):
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_BUDGET_EXCEEDS_HOST'):runtime.require_resource_headroom(budget,used,dict(host,**change),request)
        with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_MEMORY_HEADROOM'):runtime.require_resource_headroom(budget,used,dict(host,memoryAvailableMiB=1200),request)
        for key,value in [('bytes',5120*1024**2),('inodes',1024)]:
            bad=copy.deepcopy(host);bad['disks'][1][key]=value
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_DISK_HEADROOM'):runtime.require_resource_headroom(budget,used,bad,request,1024,100)
        self.cfg['resourceBudget']=dict(budget,memoryMiB=512)
        self.cfg['projects'][self.project]['databaseRequired']=True
        with patch.object(runtime,'host_resources',return_value=host),patch.object(pilot,'command',side_effect=self.command):
            with self.assertRaisesRegex(Exception,'HOSTING_RESOURCE_BUDGET_EXHAUSTED'):runtime.check_capacity(self.cfg,self.parent,self.d,database_required=True)
            self.assertFalse((self.root/self.digest).exists());self.assertIsNone(self.container)
    def test_dynamic_admission_persists_and_never_replaces(self):
        # A clean host has a global policy, no operator-supplied project map.
        home=self.home/'dynamic';home.mkdir(mode=0o700)
        policy={k:v for k,v in self.cfg.items() if k!='projects'}
        cfg=runtime.load_admissions(policy,home)
        self.assertEqual(cfg['projects'],{})
        entry=self.cfg['projects'][self.project]
        def current():return runtime.load_admissions(policy,home)
        def frame(value):return io.BytesIO(json.dumps(value).encode())
        with patch.object(runtime,'read_config',side_effect=current),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'ROOT',self.root):
            result=runtime.admit(cfg,home,self.project,self.d,frame(entry))
            self.assertEqual(result['state'],'runtime-admitted')
            self.assertEqual(current()['projects'],{self.project:entry})
            self.assertEqual(runtime.admit(current(),home,self.project,self.d,frame(entry)),result)
            with self.assertRaisesRegex(Exception,'HOSTING_ADMISSION_CONFLICT'):runtime.admit(current(),home,self.project,self.d,frame({**entry,'snapshotSha256':'f'*64}))
            other='production-second';second=copy.deepcopy(entry);second['operation']['projectId']=other
            with self.assertRaisesRegex(Exception,'HOSTING_HOST_COLLISION'):runtime.admit(current(),home,other,self.d,frame(second))
            second['host']='second.sites.zoebuild.test'
            self.assertEqual(runtime.admit(current(),home,other,self.d,frame(second))['projectId'],other)
            self.assertEqual(set(current()['projects']),{self.project,other})
            third='production-third';third_entry=copy.deepcopy(entry);third_entry['host']='third.sites.zoebuild.test';third_entry['operation']['projectId']=third
            with self.assertRaisesRegex(Exception,'HOSTING_PROJECTS_INVALID'):runtime.admit(current(),home,third,self.d,frame(third_entry))
            # An incomplete initialization is not a new project.
            parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
            self.assertFalse((parent/third).exists())
            (parent/third).mkdir(mode=0o700)
            with self.assertRaises(FileNotFoundError):current()

    def test_config_multi_project_and_collision(self):
        other='production-second';entry=copy.deepcopy(self.cfg['projects'][self.project]);entry['host']='second.sites.zoebuild.test';entry['operation']['projectId']=other;self.cfg['projects'][other]=entry;runtime.parse_config(self.cfg)
        entry['host']='fixture.sites.zoebuild.test'
        with self.assertRaisesRegex(Exception,'HOSTING_HOST_COLLISION'):runtime.parse_config(self.cfg)
    def test_database_and_unpinned_image_denied(self):
        for field,value in [('databaseRequired','false'),('snapshotSha256','bad')]:
            cfg=copy.deepcopy(self.cfg);cfg['projects'][self.project][field]=value
            with self.assertRaises(Exception):runtime.parse_config(cfg)
        with self.assertRaisesRegex(Exception,'HOSTING_IMAGE_INVALID'):runtime.parse_config({**self.cfg,'image':'latest'})
    def test_database_requires_separate_secret_handoff_before_docker(self):
        self.cfg['projects'][self.project]['databaseRequired']=True
        runtime.parse_config(self.cfg)
        with self.assertRaisesRegex(Exception,'HOSTING_DB_HANDOFF_REQUIRED'):self.run_prepare()
        self.assertEqual(self.commands,[])
    def test_engine_rootless_and_limits(self):
        info={'SecurityOptions':['name=rootless','name=seccomp,profile=builtin'],'CgroupVersion':'2','CgroupDriver':'systemd',**{k:True for k in ('MemoryLimit','SwapLimit','CpuCfsQuota','PidsLimit')}};runtime.verify_engine(info)
        for field,value in [('SecurityOptions',[]),('CgroupVersion','1'),('CgroupDriver','cgroupfs'),('MemoryLimit',False),('PidsLimit',False)]:
            with self.assertRaises(Exception):runtime.verify_engine({**info,field:value})
    def test_origin_and_credential_inspection(self):
        self.run_prepare();args=(self.root/self.digest/'dist',self.digest,self.image_id,True,self.root/self.digest/'node_modules','https://fixture.example.com')
        bad=copy.deepcopy(self.container);bad['Config']['Env']=['ZOEBUILD_HOSTED_APPLICATION_ORIGIN=https://other.example.com']
        with self.assertRaisesRegex(Exception,'Hosted origin mismatch'):pilot.verify_container(bad,*args)
        bad=copy.deepcopy(self.container);bad['Config']['Env'].append('DATABASE_URL=fixture')
        with self.assertRaisesRegex(Exception,'Unadmitted database'):pilot.verify_container(bad,*args)
    def test_pinned_image_and_launcher(self):
        image=self.cfg['image'];revision=self.cfg['revision'];info={'Os':'linux','Architecture':'amd64','Id':self.image_id,'RepoDigests':[image],'Config':{'Labels':{'org.opencontainers.image.revision':revision},'Entrypoint':['node','--experimental-strip-types','/opt/zoebuild/launch.mjs'],'User':'1000:1000','WorkingDir':'/workspace','Env':['NODE_ENV=production']}}
        with patch.object(pilot,'command',return_value=SimpleNamespace(stdout=json.dumps([info]).encode())):
            self.assertEqual(pilot.verify_image(self.d,image,revision,production=True),self.image_id)
        for mutation in ('digest','launcher','credential'):
            bad=copy.deepcopy(info)
            if mutation=='digest':bad['RepoDigests']=[]
            elif mutation=='launcher':bad['Config']['Entrypoint']=['sh']
            else:bad['Config']['Env'].append('DATABASE_URL=fixture')
            with patch.object(pilot,'command',return_value=SimpleNamespace(stdout=json.dumps([bad]).encode())):
                with self.assertRaises(ValueError):pilot.verify_image(self.d,image,revision,production=True)
    def test_actual_node_smoke_origin(self):
        origin='https://fixture.example.com'
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                if self.headers.get('x-zoebuild-application-origin')!=origin:self.send_error(400);return
                self.send_response(200);self.send_header('Content-Type','text/html');self.end_headers();self.wfile.write(b'origin-verified')
        with http.server.HTTPServer(('127.0.0.1',0),Handler) as server:
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            try:
                program=pilot.HTTP_PROGRAM.replace('port:5173','port:'+str(server.server_port))
                result=json.loads(subprocess.check_output(['node','-e',program,'GET','/','text/html',origin],timeout=5))
                self.assertEqual(result['status'],200);self.assertEqual(result['body'],'b3JpZ2luLXZlcmlmaWVk')
            finally:server.shutdown();thread.join()
    def test_controller_failure_detail_preserves_only_safe_fence_code(self):
        import production_hosted_control as cli
        from fenced_state import FenceError
        for code in ('HOSTING_RESOURCE_BUDGET_EXHAUSTED','HOSTING_RESOURCE_MEMORY_HEADROOM',
                     'HOSTING_RESOURCE_BUDGET_EXCEEDS_HOST','HOSTING_RESOURCE_DISK_HEADROOM',
                     'HOSTING_RESOURCE_CONTAINER_DRIFT','HOSTING_ADMISSION_CONFLICT',
                     'HOSTING_PUBLICATION_FENCE_CHANGED','HOSTING_OPERATION_NOT_ADMITTED',
                     'HOSTING_SUPERSESSION_ALREADY_ACTIVATED','HOSTING_RETAINED_IDENTITY'):
            self.assertEqual(cli.control_failure_detail(FenceError(code)),
                             ['PRODUCTION_CONTROL_FAILED=FenceError','PRODUCTION_CONTROL_FENCE_CODE='+code])
        self.assertEqual(cli.control_failure_detail(FenceError('private value with spaces')),
                         ['PRODUCTION_CONTROL_FAILED=FenceError'])
        self.assertEqual(cli.control_failure_detail(ValueError('HOSTING_RESOURCE_BUDGET_EXHAUSTED')),
                         ['PRODUCTION_CONTROL_FAILED=ValueError'])

    def test_public_commands_denied_before_config(self):
        import production_hosted_control as cli
        for op in ('serve','worker','install-grants'):
            with patch('sys.argv',['fixture',op,self.project]),patch.object(runtime,'guard',side_effect=AssertionError('no guard')):
                with self.assertRaisesRegex(Exception,'PRODUCTION_PUBLIC_ACTIVATION_NOT_ADMITTED'):cli.main()

    def test_remote_key_accepts_only_exact_private_commands(self):
        from production_hosted_control import ssh_arguments
        self.assertEqual(ssh_arguments('admit-runtime '+self.project),['admit-runtime',self.project])
        self.assertEqual(ssh_arguments('prepare-runtime '+self.project),['prepare-runtime',self.project])
        self.assertEqual(ssh_arguments('fenced-ack '+self.project),['fenced-ack',self.project])
        self.assertEqual(ssh_arguments('fenced-apply '+self.project),['fenced-apply',self.project])
        for op in ('renew-runtime-grant','renew-route-grant'):
            self.assertEqual(ssh_arguments(op+' '+self.project,renewal_only=True),[op,self.project])
        for op in ('fenced-ack','fenced-apply','admit-runtime','prepare-runtime','commit-runtime'):
            with self.assertRaisesRegex(Exception,'PRODUCTION_SSH_COMMAND_DENIED'):ssh_arguments(op+' '+self.project,renewal_only=True)
        for command in (None,'','fenced-init '+self.project,'serve '+self.project,'prepare-runtime '+self.project+';id','prepare-runtime  '+self.project,'prepare-runtime '+self.project+'\n','prepare-runtime --help'):
            with self.assertRaisesRegex(Exception,'PRODUCTION_SSH_COMMAND_DENIED'):ssh_arguments(command)

    def test_management_rejects_development_publish_frames(self):
        for raw in (fenced.STREAM_MAGIC,b'ZBRETRY1\n',json.dumps(self.op).encode()+b'\n',json.dumps({**self.op,'action':'unpublish','target':None}).encode()+b'\ntrailing'):
            with self.assertRaises(Exception):runtime.read_management_intent(self.project,io.BytesIO(raw))
        self.no_activation()

    def test_new_admission_requires_a_committed_prior_fence(self):
        home=self.home/'admissions';home.mkdir(mode=0o700)
        policy={k:v for k,v in self.cfg.items() if k!='projects'}
        entry=copy.deepcopy(self.cfg['projects'][self.project]);next_entry=copy.deepcopy(entry)
        next_entry['operation']['operationId']='second-operation';next_entry['operation']['expectedGeneration']='1'
        next_entry['snapshotSha256']='f'*64
        def current():return runtime.load_admissions(policy,home)
        def frame(value):return io.BytesIO(json.dumps(value).encode())
        with patch.object(runtime,'read_config',side_effect=current),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'ROOT',self.root):
            runtime.admit(current(),home,self.project,self.d,frame(entry))
            with self.assertRaisesRegex(Exception,'HOSTING_ADMISSION_PREVIOUS_NOT_COMMITTED'):runtime.admit(current(),home,self.project,self.d,frame(next_entry))
            _,_,root=runtime.roots(home,self.project);pilot.ROOT=root
            fenced.checked_runtime(self.pcfg).apply(entry['operation'],lambda expected:expected)
            runtime.admit(current(),home,self.project,self.d,frame(next_entry))
            self.assertEqual(current()['projects'][self.project],entry)
            self.assertEqual(runtime.effective_admission(current(),self.project,root)['projects'][self.project],next_entry)

    def test_unstarted_admission_supersession_preserves_history_and_fence(self):
        home=self.home/'supersession';home.mkdir(mode=0o700)
        policy={k:v for k,v in self.cfg.items() if k!='projects'}
        previous=copy.deepcopy(self.cfg['projects'][self.project]);entry=copy.deepcopy(previous)
        entry['operation']['operationId']='replacement-operation';entry['operation']['target'].update(sourceVersion=2,objectSha256='e'*64,artifactHash='f'*64,deploymentId='replacement-deployment');entry['snapshotSha256']='d'*64
        def current():return runtime.load_admissions(policy,home)
        def frame(value):return io.BytesIO(json.dumps(value).encode())
        envelope={'previousAdmission':previous,'replacementAdmission':entry}
        with patch.object(runtime,'read_config',side_effect=current),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'ROOT',self.root):
            runtime.admit(current(),home,self.project,self.d,frame(previous))
            base,parent,root=runtime.roots(home,self.project);pilot.ROOT=root
            before=(root/'admission.json').read_bytes()
            for altered in ({**entry,'host':'other.sites.zoebuild.test'},{**entry,'databaseRequired':True},{**entry,'operation':{**entry['operation'],'target':{**entry['operation']['target'],'sourceVersion':1}}}):
                with self.assertRaisesRegex(Exception,'HOSTING_SUPERSESSION_IDENTITY'):runtime.admit(current(),home,self.project,self.d,frame({**envelope,'replacementAdmission':altered}))
            with self.assertRaisesRegex(Exception,'HOSTING_SUPERSESSION_PREDECESSOR_CHANGED'):runtime.admit(current(),home,self.project,self.d,frame({**envelope,'previousAdmission':{**previous,'snapshotSha256':('b' if previous['snapshotSha256']!='b'*64 else 'c')*64}}))
            for name in ('pending-admission.json','runtime-grants',self.digest):
                (root/name).mkdir(mode=0o700)
                with self.assertRaisesRegex(Exception,'HOSTING_SUPERSESSION_RUNTIME_EVIDENCE'):runtime.admit(current(),home,self.project,self.d,frame(envelope))
                (root/name).rmdir()
            self.container={'fixture':True}
            with self.assertRaisesRegex(Exception,'HOSTING_UNRECONCILED_CONTAINERS'):runtime.admit(current(),home,self.project,self.d,frame(envelope))
            self.container=None
            self.assertEqual((root/'admission.json').read_bytes(),before)
            with patch.object(runtime,'write_admission',side_effect=RuntimeError('interrupted before switch')):
                with self.assertRaisesRegex(RuntimeError,'interrupted'):runtime.admit(current(),home,self.project,self.d,frame(envelope))
            self.assertEqual(current()['projects'][self.project],previous)
            history=base/'admission-history'/self.project/(previous['operation']['operationId']+'.json')
            self.assertEqual(control.read_private(history),envelope)
            result=runtime.admit(current(),home,self.project,self.d,frame(envelope));self.assertEqual(result['operationId'],'replacement-operation')
            self.assertEqual(current()['projects'][self.project],entry);self.assertEqual(fenced.status(self.pcfg),{'fence':'0','acknowledgement':None})
            self.assertEqual(runtime.admit(current(),home,self.project,self.d,frame(envelope)),result)
            self.assertEqual(control.read_private(history),envelope)
            with self.assertRaisesRegex(Exception,'HOSTING_ADMISSION_PREVIOUS_NOT_COMMITTED'):runtime.admit(current(),home,self.project,self.d,frame(previous))
            self.assertFalse(any(x[1]=='run' for x in self.commands))

    def test_supersession_cannot_replace_an_activated_admission(self):
        home=self.home/'committed';home.mkdir(mode=0o700);policy={k:v for k,v in self.cfg.items() if k!='projects'}
        old=copy.deepcopy(self.cfg['projects'][self.project]);new=copy.deepcopy(old);new['operation']['operationId']='replacement-operation';new['operation']['target']['sourceVersion']=2
        def current():return runtime.load_admissions(policy,home)
        def frame(value):return io.BytesIO(json.dumps(value).encode())
        with patch.object(runtime,'read_config',side_effect=current),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'ROOT',self.root):
            runtime.admit(current(),home,self.project,self.d,frame(old))
            _,_,root=runtime.roots(home,self.project);pilot.ROOT=root
            fenced.checked_runtime(self.pcfg).apply(old['operation'],lambda expected:expected)
            with self.assertRaisesRegex(Exception,'HOSTING_SUPERSESSION_ALREADY_ACTIVATED'):runtime.admit(current(),home,self.project,self.d,frame({'previousAdmission':old,'replacementAdmission':new}))
            self.assertEqual(current()['projects'][self.project],old)

    def test_effective_admission_rechecks_pending_and_committed(self):
        entry=copy.deepcopy(self.cfg['projects'][self.project]);entry['operation']['operationId']='next-operation';entry['operation']['expectedGeneration']='1'
        runtime.write_admission(self.root,entry,'pending-admission.json')
        effective=runtime.effective_admission(self.cfg,self.project,self.root)
        self.assertEqual(effective['projects'][self.project],entry)
        self.assertNotEqual(effective,self.cfg)
        with patch.object(runtime,'read_config',return_value=self.cfg):
            runtime.require_current_admission(self.cfg,effective,self.project,self.root)
            runtime.write_admission(self.root,{**entry,'snapshotSha256':'e'*64},'pending-admission.json')
            with self.assertRaisesRegex(Exception,'HOSTING_ADMISSION_CHANGED'):runtime.require_current_admission(self.cfg,effective,self.project,self.root)

    def test_production_management_unpublish_and_static_rollback(self):
        self.run_prepare()
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke') as smoke:
            runtime.commit(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(self.op).encode()+b'\n'+self.raw))
            unpublish={**self.op,'operationId':'unpublish-operation','expectedGeneration':'1','action':'unpublish','target':None}
            ack=runtime.apply_management(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(unpublish).encode()+b'\n'))
            self.assertEqual(ack['state'],'applied-inactive')
            self.assertIsNone(self.container)
            self.assertEqual(runtime.read_lifecycle(self.root/self.digest),{'version':1,'objectSha256':self.digest,'container':self.name,'state':'reclaimed','sequence':2,'operationId':unpublish['operationId'],'fence':'1','reason':'unpublished'})
            self.assertEqual(runtime.reconcile_admission(self.cfg,self.project,self.root)['fence'],'2')
            inactive=copy.deepcopy(self.cfg);inactive['projects'][self.project]['operation']=unpublish
            self.assertEqual(control.read_private(self.root/'admission.json'),inactive['projects'][self.project])
            rollback={**self.op,'operationId':'rollback-operation','expectedGeneration':'2','action':'rollback'}
            with patch.object(runtime,'read_config',return_value=inactive):
                ack=runtime.apply_management(inactive,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(rollback).encode()+b'\n'))
            self.assertEqual(ack['state'],'applied-active');self.assertEqual(ack['fence'],'3')
            self.assertTrue(self.container['State']['Running'])
            self.assertEqual(runtime.read_lifecycle(self.root/self.digest)['state'],'running')
            self.assertEqual(runtime.read_lifecycle(self.root/self.digest)['sequence'],4)
            self.assertEqual(smoke.call_count,2)
        self.assertEqual(sum(x[1]=='run' for x in self.commands),2)

    def test_relay_mount_accepts_exact_previous_controller_only(self):
        import production_database_runtime as db
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp).resolve();home=base/'home';home.mkdir(mode=0o700)
            (home/'.zb-db-upstream').mkdir(mode=0o700)
            root=base/'root';root.mkdir(mode=0o700)
            current=Path(str(base/'zoebuild-hosting-')+'a'*16);legacy=Path(str(base/'zoebuild-hosting-')+'b'*16)
            for directory in (current,legacy):
                directory.mkdir(mode=0o755)
                for name in db.RELAY_CODE_FILES:(directory/name).write_bytes(b'relay-'+name.encode())
            digest='a'*64
            entry={'operation':{'projectId':'project-fixture','operationId':'operation-fixture','target':{'objectSha256':digest},'action':'publish'}}
            handoff={'resourceId':'resource-fixture','allocationId':'1'*32,'clusterSystemId':'123','database':'zb_'+'b'*40,
                'username':'zb_'+'b'*40+'_r','password':'8'*64,'host':'127.0.0.1','port':5432,'caPem':'-----BEGIN CERTIFICATE-----'}
            image='fixture-image';image_id='sha256:'+'c'*64
            instance=db.DatabaseRuntime(root,entry,handoff,['docker'],image,image_id)
            instance.binding=lambda:None
            instance.bridge.mkdir(parents=True,mode=0o700);instance.relay.mkdir(mode=0o750)
            (instance.relay/'db-AbC123').mkdir(mode=0o750);(instance.relay/'db-AbC123'/'.s.PGSQL.5432').write_bytes(b'')
            (instance.relay/'current').symlink_to('db-AbC123')
            grant_dir=base/'grant';grant_dir.mkdir(mode=0o700)
            def info_for(source,rw=False):
                return {'State':{'Running':True},'Image':image_id,'Config':{'Labels':{db.SIDE_LABEL:digest},'User':'0:0'},
                    'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],
                        'SecurityOpt':['no-new-privileges=true'],'Memory':128*1024**2,'MemorySwap':128*1024**2,
                        'NanoCpus':500000000,'PidsLimit':48,'RestartPolicy':{'Name':'unless-stopped'},'Devices':[]},
                    'Mounts':[{'Type':'bind','Source':str(instance.bridge),'Destination':'/bridge','RW':True},
                        {'Type':'bind','Source':str(home/'.zb-db-upstream'),'Destination':'/bridge/.zb-db-upstream','RW':False},
                        {'Type':'bind','Source':str(grant_dir),'Destination':'/grant','RW':False},
                        {'Type':'bind','Source':str(source),'Destination':'/code','RW':rw}]}
            with (
                patch.object(db,'SOURCE',current),patch.object(db,'CONTROLLER_ROOT',str(base/'zoebuild-hosting-')),
                patch.object(db,'_relay_dir_ok',lambda st:True),patch.object(db,'_relay_file_ok',lambda st:True),
                patch.object(db.Path,'home',return_value=home),patch.object(db.Path,'is_socket',return_value=True),
                patch.object(db.grants,'runtime_directory',return_value=grant_dir),
            ):
                for source in (legacy,current):
                    with patch.object(db,'inspect',return_value=info_for(source)):
                        self.assertEqual(instance.verify()['Image'],image_id)
                # A different byte in either relay file is never accepted.
                (legacy/'hosted_database_relay.mjs').write_bytes(b'different')
                with patch.object(db,'inspect',return_value=info_for(legacy)),self.assertRaisesRegex(Exception,'HOSTING_RELAY_MOUNTS'):
                    instance.verify()
                (legacy/'hosted_database_relay.mjs').write_bytes(b'relay-hosted_database_relay.mjs')
                # Arbitrary/noncanonical host paths and writable mounts remain denied.
                other=base/'other';other.mkdir();(other/'hosted_database_relay.mjs').write_bytes(b'relay-hosted_database_relay.mjs')
                (other/'standalonePostgresRelay.ts').write_bytes(b'relay-standalonePostgresRelay.ts')
                with patch.object(db,'inspect',return_value=info_for(other)),self.assertRaisesRegex(Exception,'HOSTING_RELAY_MOUNTS'):
                    instance.verify()
                with patch.object(db,'inspect',return_value=info_for(legacy,True)),self.assertRaisesRegex(Exception,'HOSTING_RELAY_MOUNTS'):
                    instance.verify()

    def test_reclamation_replay_finishes_after_container_removal_interruption(self):
        self.run_prepare();original=runtime.write_lifecycle
        with patch.object(runtime,'read_config',return_value=self.cfg),patch.object(pilot,'command',side_effect=self.command),patch.object(pilot,'verify_image',return_value=self.image_id),patch.object(pilot,'smoke'):
            runtime.commit(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(self.op).encode()+b'\n'+self.raw))
            unpublish={**self.op,'operationId':'unpublish-interrupted','expectedGeneration':'1','action':'unpublish','target':None};failed={'value':False}
            def interrupt(directory,state,operation,reason):
                if state=='reclaimed' and not failed['value']:
                    failed['value']=True;raise RuntimeError('fixture interruption')
                return original(directory,state,operation,reason)
            with patch.object(runtime,'write_lifecycle',side_effect=interrupt),self.assertRaisesRegex(RuntimeError,'fixture interruption'):
                runtime.apply_management(self.cfg,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(unpublish).encode()+b'\n'))
            self.assertIsNone(self.container);self.assertEqual(runtime.read_lifecycle(self.root/self.digest)['state'],'reclaiming')
            self.assertEqual(runtime.reconcile_admission(self.cfg,self.project,self.root)['fence'],'2')
            inactive=copy.deepcopy(self.cfg);inactive['projects'][self.project]['operation']=unpublish
            with patch.object(runtime,'read_config',return_value=inactive):ack=runtime.apply_management(inactive,self.project,self.base,self.root,self.d,io.BytesIO(json.dumps(unpublish).encode()+b'\n'))
            self.assertEqual(ack['state'],'applied-inactive');self.assertEqual(runtime.read_lifecycle(self.root/self.digest)['state'],'reclaimed')

class RetainedArtifactOrderContract(unittest.TestCase):
    # Digest generated by Node v22.16.0 / ICU 77.1 using the historical
    # Runner v1 path.localeCompare(other, "en") + UTF-8 path/NUL/bytes/NUL.
    # Never derive the expected digest from the Python verifier under test.
    EXPECTED = '925cc1a5896aca6c86ff4b3c7c8e320c92aa66504cb1084a76f0197b1c404a34'
    FILES = {
        'client/assets/_-OTrd3GlY.js': b'export default 1;',
        'client/assets/A-upper.js': b'upper',
        'client/assets/a-lower.js': b'lower',
        'client/assets/-entry.js': b'dash',
        'client/assets/z_nested/b.js': b'nested',
        'server/server.js': b'export default {};',
    }

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.release = Path(tmp.name).resolve()
        pilot.materialize(self.release/'dist', self.FILES)
        self.addCleanup(pilot.cleanup_dist, self.release/'dist')

    def test_historical_node_order_digest(self):
        self.assertEqual(runtime.retained_artifact_files(self.release, self.EXPECTED), self.FILES)

    def test_historical_node_order_matches_canonical_bundle(self):
        import base64
        bundle=json.loads(runtime_fixture.fixture()[0])
        ordered=['client/assets/_-OTrd3GlY.js','client/assets/-entry.js',
                 'client/assets/a-lower.js','client/assets/A-upper.js',
                 'client/assets/z_nested/b.js','server/server.js']
        self.assertEqual(runtime.retained_english_order(self.FILES),ordered)
        bundle['artifact'].update(sha256=self.EXPECTED,totalBytes=sum(map(len,self.FILES.values())),
            files=[{'path':path,'encoding':'base64','data':base64.b64encode(self.FILES[path]).decode()} for path in ordered])
        bundle['runtimeDependencies']['artifactSha256']=self.EXPECTED
        raw=json.dumps(bundle).encode()
        identity,files=pilot.validate_bundle(raw,pilot.sha(raw))
        self.assertEqual(identity['artifactSha256'],self.EXPECTED)
        self.assertEqual(runtime.retained_artifact_files(self.release,self.EXPECTED),files)

    def test_codepoint_legacy_order_is_preserved(self):
        digest=runtime.retained_artifact_digest(self.FILES,sorted(self.FILES))
        self.assertNotEqual(digest,self.EXPECTED)
        self.assertEqual(runtime.retained_artifact_files(self.release,digest),self.FILES)

    def test_historical_node_order_digest_rejects_altered_bytes(self):
        p = self.release/'dist/client/assets/A-upper.js'
        p.chmod(0o644)
        try:
            p.write_bytes(b'UPPER')
        finally:
            p.chmod(0o444)
        with self.assertRaisesRegex(Exception, 'HOSTING_RETAINED_ARTIFACT_DIGEST'):
            runtime.retained_artifact_files(self.release, self.EXPECTED)


if __name__=='__main__':unittest.main()
