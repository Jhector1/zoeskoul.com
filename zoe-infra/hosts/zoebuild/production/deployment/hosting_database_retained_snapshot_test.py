"""Read-only DB snapshot inventory fixtures; no Docker or live hosting."""
import contextlib
import copy
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch, Mock
import hosting_upgrade as h

class DatabaseSnapshot(unittest.TestCase):
    def test_opt_in_snapshot_active_and_retained_pairs(self):
        sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'publish-control'))
        self.addCleanup(sys.path.pop,0)
        import production_runtime as r
        from production_route_grants import grants
        project='project-fixture';digests=['a'*64,'b'*64]
        image='candidate';image_id='sha256:'+'c'*64
        receipt=lambda digest:{'projectId':project,'objectSha256':digest,'container':r.runtime_core.deployment_name(digest),
            'image':image,'revision':'d'*40,'artifactSha256':'e'*64,'sourceVersion':1,'snapshotSha256':'f'*64,
            'databaseRuntime':{'relay':r.database_runtime.name(digest)}}
        operation={'operationId':'operation-fixture','target':{'objectSha256':digests[0],'deploymentId':'deployment-fixture','sourceVersion':1,'artifactHash':'e'*64}}
        entry={'operation':operation,'databaseRequired':True,'host':'fixture.sites.zoebuild.test','snapshotSha256':'f'*64}
        selected={'fence':'1','intent':operation,'activation':{'activatedAt':'fixture-activation'}}
        cfg={'image':image,'revision':'d'*40,'projects':{project:entry}}
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp);root=home/'.zoeskoul/production-publish-v1/projects'/project;root.mkdir(parents=True)
            candidates={};containers={};ids={}
            for i,digest in enumerate(digests):
                p=root/digest;p.mkdir();(p/'database-runtime').mkdir();(p/'receipt.json').write_text(json.dumps(receipt(digest)))
                for j,(name,resource) in enumerate(((r.runtime_core.deployment_name(digest),r.APP_RESOURCES),(r.database_runtime.name(digest),r.RELAY_RESOURCES))):
                    candidates[name]=(digest,resource);cid=str(i*2+j+1)*64;ids[name]=cid
                    containers[name]={'Id':cid,'Image':image_id,'State':{'Running':i==0,'StartedAt':'fixture'},
                        'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped'}}}
            db=Mock()
            def observe(coverage=None):
                args=['-c','/fixture','retain'];args+=[] if coverage is None else [json.dumps(coverage)]
                out=io.StringIO()
                with contextlib.ExitStack() as stack:
                    for obj,name,kw in [(r,'guard',{'return_value':(cfg,SimpleNamespace(pw_dir=str(home),pw_uid=1000))}),
                        (r,'docker',{'return_value':[]}), (r,'capacity_inventory',{'return_value':(2,candidates)}),
                        (r,'resource_usage',{}),(r,'private_dir',{'side_effect':lambda p:p}),
                        (r,'roots',{'return_value':(home,root.parent,root)}),(r,'read_config',{'return_value':cfg}),
                        (r.state_io,'read_runtime',{'return_value':selected}),(r.state_io,'read_private',{'side_effect':lambda p:json.loads(p.read_text())}),
                        (r,'read_lifecycle',{'return_value':{'state':'running'}}),(r,'inspect_exact',{'side_effect':lambda d,n:containers[n]}),
                        (r.database_runtime,'inspect',{'side_effect':lambda d,n:containers[n]}),
                        (r.runtime_core,'verify_image',{'return_value':image_id}),
                        (r,'verify_retained_runtime',{'return_value':(containers[r.runtime_core.deployment_name(digests[0])],db)}),
                        (sys,'argv',{'new':args})]:
                        stack.enter_context(patch.object(obj,name,**kw))
                    stack.enter_context(contextlib.redirect_stdout(out))
                    try:exec(compile(h.RETAINED_SNAPSHOT_SOURCE,'retained-snapshot','exec'),{'__name__':'fixture'})
                    except SystemExit as e:self.assertEqual(e.code,0)
                return json.loads(out.getvalue())
            self.assertEqual(observe(),{'blocked':'HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED'})
            pin={'projects':[project],'sha256':'a'*64}
            result=observe(pin)
            self.assertEqual(set(result['containers']),set(ids.values()))
            self.assertEqual(sum(row[2] for row in result['containers'].values()),2)
            self.assertEqual(result['active'][project]['objectSha256'],digests[0])
            db.verify.assert_called_once()
            with self.assertRaisesRegex(RuntimeError,'RETAINED_DATABASE_PROJECT_DRIFT'):observe({'projects':[],'sha256':'a'*64})
            relay=r.database_runtime.name(digests[0]);containers[relay]['State']['Running']=False
            with self.assertRaisesRegex(RuntimeError,'RETAINED_ACTIVE_CONTAINER_STOPPED'):observe(pin)
            containers[relay]['State']['Running']=True
            containers[relay]['Image']='wrong-image'
            with self.assertRaisesRegex(RuntimeError,'RETAINED_DATABASE_IMAGE_DRIFT'):observe(pin)
            containers[relay]['Image']=image_id
            del candidates[relay]
            with self.assertRaisesRegex(RuntimeError,'RETAINED_DATABASE_PAIR_DRIFT'):observe(pin)

    def test_mixed_static_database_and_reviewed_dormant_admission(self):
        """Actual embedded snapshot/grant readers, real private admission bytes,
        mocked Docker and committed receipt/grant access. No host writes."""
        import os
        import renewal_control_transition as control
        sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'publish-control'))
        self.addCleanup(sys.path.pop,0)
        import production_runtime as r
        import production_route_grants as routes
        database,static,dormant='project-db','project-static','project-dormant'
        reviewed={dormant:'12345678-1234-4234-8234-123456789abc'}
        image='fixture-image';image_id='sha256:'+'c'*64
        active_projects={database:'a'*64,static:'b'*64}
        cfg={'image':image,'revision':'d'*40,'projects':{}}
        selected={};roots={};candidates={};containers={};identities={}
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp);parent=home/'.zoeskoul/production-publish-v1/projects';parent.mkdir(parents=True)
            for project,digest in active_projects.items():
                root=parent/project;root.mkdir(mode=0o700);roots[project]=root
                operation={'operationId':'operation-'+project,'target':{'objectSha256':digest,'deploymentId':'deployment-'+project,'sourceVersion':7,'artifactHash':'e'*64}}
                entry={'operation':operation,'databaseRequired':project==database,'host':project+'.zoebuild.site','snapshotSha256':'f'*64}
                cfg['projects'][project]=entry
                selected[project]={'fence':'2','intent':operation,'activation':{'activatedAt':'fixture-token'}}
                path=root/digest;path.mkdir(mode=0o700)
                name=r.runtime_core.deployment_name(digest)
                receipt={'projectId':project,'objectSha256':digest,'container':name,'image':image,'revision':cfg['revision'],'artifactSha256':'e'*64,'sourceVersion':7,'snapshotSha256':'f'*64}
                allocations=[(name,r.APP_RESOURCES)]
                if project==database:
                    relay=r.database_runtime.name(digest);(path/'database-runtime').mkdir();receipt['databaseRuntime']={'relay':relay};allocations.append((relay,r.RELAY_RESOURCES))
                (path/'receipt.json').write_text(json.dumps(receipt))
                for n,resource in allocations:
                    candidates[n]=(digest,resource);cid=str(len(containers)+1)*64
                    containers[n]={'Id':cid,'Image':image_id,'State':{'Running':True,'StartedAt':'fixture'},'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped'}}}
                identities[project]={'operationId':operation['operationId'],'deploymentId':operation['target']['deploymentId'],'fence':'2','sourceVersion':7,'artifactHash':'e'*64,'objectSha256':digest,'activatedAt':'fixture-token','hostname':entry['host']}
            root=parent/dormant;root.mkdir(mode=0o700);roots[dormant]=root
            entry={'host':'dormant.zoebuild.site','databaseRequired':False,'snapshotSha256':'1'*64,'operation':{'operationId':reviewed[dormant],'projectId':dormant,'expectedGeneration':'0','action':'publish','target':{}}}
            cfg['projects'][dormant]=entry
            selected[dormant]={'version':1,'projectId':dormant,'fence':'0','intent':None,'activation':None}
            for name,raw in [('admission.json',json.dumps(entry).encode()),(r.state_io.FENCED_MARKER,b'fenced-v1\n'),(r.state_io.FENCED_STATE,json.dumps(selected[dormant]).encode())]:
                path=root/name;path.write_bytes(raw);path.chmod(0o600)
            coverage={'projects':[database],'sha256':'2'*64}
            db=Mock();user=SimpleNamespace(pw_dir=str(home),pw_uid=os.getuid())
            def grant(path,entry):
                self.assertIn(path.name,identities)
                return {**identities[path.name],'projectId':path.name,'customHostnames':[],'issuedAtMs':1000,'expiresAtMs':11000}
            def observe(review=None,grant_reader=False):
                source=control.GRANT_READ if grant_reader else h.RETAINED_SNAPSHOT_SOURCE
                args=['-c','/fixture',json.dumps(identities),json.dumps([database])] if grant_reader else ['-c','/fixture','verify',json.dumps(coverage)]
                if review is not None:args.append(json.dumps(review))
                out=io.StringIO()
                with contextlib.ExitStack() as stack:
                    for obj,name,kw in [(r,'guard',{'return_value':(cfg,user)}),(r,'docker',{'return_value':[]}),(r,'capacity_inventory',{'return_value':(2,candidates)}),(r,'resource_usage',{}),(r,'private_dir',{'side_effect':lambda p:p}),(r,'roots',{'side_effect':lambda h,p:(home,parent,roots[p])}),(r,'read_config',{'return_value':cfg}),(r.state_io,'read_runtime',{'side_effect':lambda p,project:selected[project]}),(r.state_io,'read_private',{'side_effect':lambda p:json.loads(p.read_text())}),(r,'read_lifecycle',{'return_value':{'state':'running'}}),(r,'inspect_exact',{'side_effect':lambda d,n:containers[n]}),(r.database_runtime,'inspect',{'side_effect':lambda d,n:containers[n]}),(r.runtime_core,'verify_image',{'return_value':image_id}),(r,'verify_retained_runtime',{'side_effect':lambda cfg,p,*args,**kw:(containers[r.runtime_core.deployment_name(active_projects[p])],db if p==database else None)}),(routes,'read',{'side_effect':grant}),(sys,'argv',{'new':args})]:
                        stack.enter_context(patch.object(obj,name,**kw))
                    stack.enter_context(contextlib.redirect_stdout(out))
                    exec(compile(source,'mixed-retained-fixture','exec'),{'__name__':'fixture'})
                return json.loads(out.getvalue())
            # The default production gate is unchanged; only an exact approved
            # fence-zero operation can coexist with committed runtimes.
            with self.assertRaisesRegex((RuntimeError,ValueError),'RETAINED_UNCOMMITTED_ADMISSION'):observe()
            first=observe(reviewed);self.assertEqual(first['active'],identities)
            self.assertEqual(len(first['containers']),3);self.assertTrue(db.verify.called)
            self.assertEqual(set(observe(reviewed,True)),set(active_projects))
            for grant_reader in (False,True):
                with self.assertRaisesRegex((RuntimeError,ValueError),'DORMANT_OPERATION'):observe({dormant:'9'*36},grant_reader)
                with self.assertRaisesRegex((RuntimeError,ValueError),'DORMANT_FILES'):
                    extra=root/'runtime-grants';extra.mkdir()
                    try:observe(reviewed,grant_reader)
                    finally:extra.rmdir()
            # Harmless JSON reserialization still changes the exact retained
            # bytes and therefore invalidates an already-reviewed plan hash.
            (root/'admission.json').write_text(json.dumps(entry,indent=2))
            self.assertNotEqual(first['projectsSha256'],observe(reviewed)['projectsSha256'])
            self.assertEqual(first['containers'],observe(reviewed)['containers'])
            self.assertIsNone(h.reviewed_dormant_scope())
            with self.assertRaisesRegex(RuntimeError,'fixture-error'):
                with h.reviewed_dormant_admissions(reviewed):
                    self.assertEqual(h.reviewed_dormant_scope(),reviewed)
                    with self.assertRaisesRegex(RuntimeError,'NESTED'):
                        with h.reviewed_dormant_admissions(reviewed):pass
                    raise RuntimeError('fixture-error')
            self.assertIsNone(h.reviewed_dormant_scope())

if __name__=='__main__':unittest.main()
