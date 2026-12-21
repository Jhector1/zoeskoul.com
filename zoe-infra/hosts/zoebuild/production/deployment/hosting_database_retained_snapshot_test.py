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

if __name__=='__main__':unittest.main()
