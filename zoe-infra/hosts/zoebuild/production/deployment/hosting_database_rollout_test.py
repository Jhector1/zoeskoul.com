"""Isolated Docker state-machine tests; no live host, customer DB or secrets."""
import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'publish-control'))
import hosting_static_rollout as rollout
import production_runtime_grants as grants

PIN='c'*64
OLD={'id':'sha256:'+'a'*64,'image':'old-image'}
NEW={'id':'sha256:'+'b'*64,'image':'new-image'}
DIGEST='d'*64
APP='zoebuild-publish-pilot-'+DIGEST[:24]
RELAY='zoebuild-db-relay-'+DIGEST[:24]
SECRET='fixture-secret-do-not-export'

class Interrupted(BaseException):pass

class Engine:
    def __init__(self,interrupt_at=None,timeout_after=None):
        self.rows={}
        self.serial=1
        self.ops=[]
        self.interrupt_at=interrupt_at;self.timeout_after=timeout_after
        self.mutations=0;self.peak_running=0

    def add(self,name,image,*,running=True,label=None,env=None,restart='unless-stopped'):
        cid=f'{self.serial:064x}';self.serial+=1
        row={'Id':cid,'Name':'/'+name,'Image':image,'State':{'Running':running},'Config':{'Labels':{},'Env':env or []},
             'HostConfig':{'RestartPolicy':{'Name':restart,'MaximumRetryCount':0}}}
        if label:row['Config']['Labels'][rollout._DB_ROLLOUT_LABEL]=label
        self.rows[name]=row
        self.peak_running=max(self.peak_running,sum(r['State']['Running'] for r in self.rows.values()))
        return cid

    def inspect(self,d,name):return copy.deepcopy(self.rows.get(name))

    def command(self,args,timeout=60,env=None):
        op=args[1]
        if op=='container':
            if args[2]=='ls':
                name=args[args.index('--filter')+1][len('name=^/'):-1]
                return SimpleNamespace(stdout=((name+'\n') if name in self.rows else '').encode())
            return SimpleNamespace(stdout=json.dumps([self.rows[args[-1]]]).encode())
        self.ops.append((args,env))
        if op=='create':
            name=args[args.index('--name')+1]
            if name in self.rows:raise RuntimeError('Docker operation failed (exit 1)')
            image=OLD['id'] if args[-1]==OLD['image'] else NEW['id']
            self.add(name,image,running=False,label=PIN,env=['DATABASE_URL='+env['DATABASE_URL']] if env else [],restart='no')
        else:
            cid=args[-2] if op=='rename' else args[-1]
            name,row=next((n,r) for n,r in self.rows.items() if r['Id']==cid)
            if op=='update':row['HostConfig']['RestartPolicy']['Name']=args[2].split('=')[1]
            elif op=='stop':row['State']['Running']=False
            elif op=='start':
                # App must never run while the old relay is still selected.
                if name==APP:self.assert_relay(row['Image'])
                row['State']['Running']=True
            elif op=='rm':
                assert not row['State']['Running'] and row['HostConfig']['RestartPolicy']['Name']=='no'
                if name==APP:assert APP+'-rollout-'+PIN[:16] in self.rows
                del self.rows[name]
            elif op=='rename':
                target=args[-1];assert target not in self.rows
                del self.rows[name];row['Name']='/'+target;self.rows[target]=row
            else:raise AssertionError(args)
        self.peak_running=max(self.peak_running,sum(r['State']['Running'] for r in self.rows.values()))
        self.mutations+=1
        if self.mutations==self.interrupt_at:raise Interrupted()
        if self.mutations==self.timeout_after:raise subprocess.TimeoutExpired(args,timeout)
        return SimpleNamespace(stdout=b'')

    def assert_relay(self,image):
        assert self.rows[RELAY]['Image']==image and self.rows[RELAY]['State']['Running']

class DatabaseTransition(unittest.TestCase):
    def exercise(self,interrupt_at=None,timeout_after=None,restore=False,active=True,fail_probe=False):
        engine=Engine(interrupt_at,timeout_after)
        appid=engine.add(APP,OLD['id'],running=active,env=['DATABASE_URL='+SECRET])
        relayid=engine.add(RELAY,OLD['id'],running=active)
        binding={'scope':'original'}
        target={'binding':binding,'target':{'fixture':'target'}}
        sha=hashlib.sha256(json.dumps(target,sort_keys=True,separators=(',',':')).encode()).hexdigest()
        review={'targetSha256':sha,'appId':appid,'relayId':relayid,'appRunning':active,'relayRunning':active}
        receipt={'projectId':'fixture-project','container':APP,'databaseRuntime':{'relay':RELAY}}
        directory=Path('/fixture')/DIGEST
        events=[];probes=[]
        def app(row,*args):
            self.assertEqual(row['Config']['Env'],['DATABASE_URL='+SECRET])
            return SimpleNamespace(url=SECRET,app_env=lambda:{'DATABASE_URL':SECRET},wait_retained=lambda:None)
        def context(*args):return SimpleNamespace(wait_retained=lambda:None),None
        def app_options(directory,receipt,db,name,image,pin):
            return ['create','--name',name,image]
        def relay_options(directory,receipt,name,image,pin):
            return ['create','--name',name,image]
        def probe(db):
            probes.append(True)
            if fail_probe and len(probes)==1:raise RuntimeError('fixture SQL health failure')
        with patch.object(rollout,'_db_target',return_value=(target,None)),patch.object(rollout,'_db_verify_app',side_effect=app),patch.object(rollout,'_db_context',side_effect=context),patch.object(rollout,'_db_verify_relay'),patch.object(rollout,'_db_app_create_options',side_effect=app_options),patch.object(rollout,'_db_relay_create_options',side_effect=relay_options),patch.object(rollout.runtime_core,'command',side_effect=engine.command),patch.object(grants,'read',return_value={'phase':'committed'}),patch.object(grants,'source_binding',return_value=binding),patch('time.sleep'):
            def run(back=False):
                return rollout.execute_database_pair(directory,receipt,review,['docker'],OLD,NEW,PIN,lambda:None,lambda k,v:events.append((k,v)),active=active,entry={},restore=back,sql_probe=probe)
            if interrupt_at:
                with self.assertRaises(Interrupted):run()
                # Model the two host-crash invariants: the Docker credential
                # survives and all restart=no shadows remain stopped.
                self.assertTrue(any('DATABASE_URL='+SECRET in r['Config']['Env'] for r in engine.rows.values()))
                self.assertFalse(any(r['State']['Running'] for k,r in engine.rows.items() if '-rollout-' in k))
            if fail_probe:
                with self.assertRaisesRegex(RuntimeError,'fixture SQL health failure'):run()
                self.assertFalse(engine.rows[APP]['State']['Running'])
                self.assertEqual(engine.rows[APP]['HostConfig']['RestartPolicy']['Name'],'no')
            result=run(restore)
            before=len(engine.ops)
            again=run(restore)
            self.assertEqual(result,again)
            self.assertEqual(len(engine.ops),before,'resume must be mutation-free after completion')
        chosen=OLD if restore else NEW
        self.assertEqual(set(engine.rows),{APP,RELAY})
        self.assertEqual({r['Image'] for r in engine.rows.values()},{chosen['id']})
        self.assertEqual({r['State']['Running'] for r in engine.rows.values()},{active})
        self.assertEqual({r['HostConfig']['RestartPolicy']['Name'] for r in engine.rows.values()},{'unless-stopped'})
        self.assertEqual(result['databaseQueryVerified'],active)
        self.assertEqual(engine.peak_running,2 if active else 0)
        self.assertNotIn(SECRET,json.dumps(events))
        self.assertTrue(all(SECRET not in str(args) for args,_ in engine.ops))
        self.assertEqual(sum(1 for name,detail in events if name=='database-runtime-mutation-intent'),len(engine.ops))
        return engine.mutations

    def test_failed_sql_health_restores_original(self):self.exercise(restore=True,fail_probe=True)

    def test_active_pair(self):self.assertGreater(self.exercise(),10)

    def test_inactive_retained_pair_preserves_stopped_state(self):self.exercise(active=False)

    def test_interruption_after_each_successful_mutation(self):
        mutations=self.exercise()
        for i in range(1,mutations+1):
            with self.subTest(mutation=i):self.exercise(interrupt_at=i)

    def test_restore_after_each_interruption(self):
        mutations=self.exercise()
        for i in range(1,mutations+1):
            with self.subTest(mutation=i):self.exercise(interrupt_at=i,restore=True)

    def test_lost_docker_acknowledgement_after_each_mutation(self):
        mutations=self.exercise()
        for i in range(1,mutations+1):
            with self.subTest(mutation=i):self.exercise(timeout_after=i)

    def test_unknown_shadow_rejected_before_mutation(self):
        engine=Engine()
        cid=engine.add(APP,OLD['id'],env=['DATABASE_URL='+SECRET])
        engine.add(APP+'-rollout-'+PIN[:16],NEW['id'],running=False,label='unreviewed',restart='no')
        with patch.object(rollout.runtime_core,'command',side_effect=engine.command):
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_CONTAINER_OWNERSHIP'):
                rollout._db_select_container(['docker'],APP,PIN,cid,{OLD['id'],NEW['id']},NEW['id'],True,lambda x:None,lambda *x:None,lambda:None,lambda *x:None,{})
        self.assertFalse(engine.ops)

    def test_absent_canonical_and_shadow_not_recreated_blindly(self):
        engine=Engine()
        with patch.object(rollout.runtime_core,'command',side_effect=engine.command):
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_CREDENTIAL_CANDIDATE_MISSING'):
                rollout._db_select_container(['docker'],APP,PIN,'f'*64,{OLD['id'],NEW['id']},NEW['id'],True,lambda x:None,lambda *x:None,lambda:None,lambda *x:None,{})
        self.assertFalse(engine.ops)

class DatabaseConfiguration(unittest.TestCase):
    def test_database_relay_rollout_accepts_only_exact_previous_controller_source(self):
        import production_database_runtime as db
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp).resolve()
            current=Path(str(base/'zoebuild-hosting-')+'a'*16);legacy=Path(str(base/'zoebuild-hosting-')+'b'*16)
            for directory in (current,legacy):
                directory.mkdir(mode=0o755)
                for name in db.RELAY_CODE_FILES:(directory/name).write_bytes(b'relay-'+name.encode())
            grant=base/'grant';grant.mkdir();bridge=base/'bridge'
            directory=base/DIGEST;directory.mkdir()
            image_id='sha256:'+'c'*64
            def info_for(source):
                return {'Id':'f'*64,'Image':image_id,'State':{'Running':True},
                    'Config':{'Labels':{db.SIDE_LABEL:DIGEST},'User':'0:0','Entrypoint':['node'],'Cmd':['--experimental-transform-types','/code/hosted_database_relay.mjs']},
                    'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],
                        'SecurityOpt':['no-new-privileges=true'],'Memory':128*1024**2,'MemorySwap':128*1024**2,
                        'NanoCpus':500000000,'PidsLimit':48,'Init':True,'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0},
                        'Tmpfs':{'/tmp':'rw,noexec,nosuid,nodev,size=32m,mode=1777'}},
                    'Mounts':[{'Type':'bind','Source':str(bridge),'Destination':'/bridge','RW':True},
                        {'Type':'bind','Source':str(base/'upstream'),'Destination':'/bridge/.zb-db-upstream','RW':False},
                        {'Type':'bind','Source':str(grant),'Destination':'/grant','RW':False},
                        {'Type':'bind','Source':str(source),'Destination':'/code','RW':False}]}
            expected={'/bridge':(bridge,True),'/bridge/.zb-db-upstream':(base/'upstream',False),'/grant':(grant,False),'/code':(current,False)}
            with (
                patch.object(rollout,'_db_target',return_value=({},grant)),
                patch.object(rollout,'_db_relay_mounts',return_value=expected),
                patch.object(db,'SOURCE',current),patch.object(db,'CONTROLLER_ROOT',str(base/'zoebuild-hosting-')),
                patch.object(db,'_relay_dir_ok',lambda st:True),patch.object(db,'_relay_file_ok',lambda st:True),
            ):
                self.assertEqual(rollout._db_verify_relay(info_for(legacy),directory,{},image_id),'unless-stopped')
                (legacy/'hosted_database_relay.mjs').write_bytes(b'different')
                with self.assertRaisesRegex(Exception,'HOSTING_DB_ROLLOUT_RELAY_MOUNTS'):
                    rollout._db_verify_relay(info_for(legacy),directory,{},image_id)

    def test_canonical_database_handoff_and_mounts(self):
        from production_database_runtime import DatabaseRuntime, private_write
        with tempfile.TemporaryDirectory() as tmp:
            project='project-fixture';root=Path(tmp).resolve()/project;root.mkdir(mode=0o700)
            directory=root/DIGEST;directory.mkdir(mode=0o700)
            bridge=directory/'database-runtime';bridge.mkdir(mode=0o700)
            relay=bridge/'relay';relay.mkdir(mode=0o750)
            for n in ('dist','node_modules'):(directory/n).mkdir(mode=0o700)
            operation='operation-fixture';grant=grants.directory(root)/operation;grant.mkdir(mode=0o700)
            database=grants.derive_database(project,'1'*32)
            handoff={'resourceId':'resource-fixture','allocationId':'1'*32,'clusterSystemId':'123','database':database,
                     'username':database+'_r','password':'8'*64,'host':'127.0.0.1','port':5432,'caPem':'-----BEGIN CERTIFICATE-----'}
            binding={k:handoff[k] for k in ('resourceId','allocationId','clusterSystemId','database')}
            binding.update(projectId=project,ownerId='owner-fixture',hostname='fixture',operationId=operation,
                           deploymentId='deployment-fixture',sourceVersion=1,artifactHash='1'*64,objectSha256=DIGEST,snapshotSha256='2'*64)
            target={k:handoff[k] for k in ('host','port','caPem','database','username')}
            target.update(purpose='runtime',transport='hosted-private-unix')
            private_write(bridge/'target.json',{'binding':binding,'target':target})
            entry={'operation':{'projectId':project,'operationId':operation,'target':{'objectSha256':DIGEST},'action':'publish'}}
            db=DatabaseRuntime(root,entry,handoff,['docker'],OLD['image'],OLD['id'])
            receipt={'projectId':project,'objectSha256':DIGEST,'container':APP,'sourceVersion':1,
                     'artifactSha256':'1'*64,'snapshotSha256':'2'*64,'databaseRuntime':db.metadata(),'hostedOrigin':'https://fixture.zoebuild.site'}
            core=rollout.runtime_core
            info={'Id':'f'*64,'Image':OLD['id'],'State':{'Running':False},
                  'Config':{'Labels':{core.LABEL:'true',core.LABEL+'.object':DIGEST},'User':'1000:1000',
                            'Entrypoint':['node','--experimental-strip-types','/opt/zoebuild/launch.mjs'],'WorkingDir':'/workspace',
                            'Env':['DATABASE_URL='+db.url,'ZOEBUILD_HOSTED_APPLICATION_ORIGIN='+receipt['hostedOrigin']]},
                  'HostConfig':{'NetworkMode':'none','ReadonlyRootfs':True,'Privileged':False,'CapDrop':['ALL'],
                                'SecurityOpt':['no-new-privileges=true'],'Memory':512*1024**2,'MemorySwap':512*1024**2,
                                'NanoCpus':750000000,'PidsLimit':96,'Init':True,'RestartPolicy':{'Name':'no','MaximumRetryCount':0},
                                'Tmpfs':{'/tmp':'rw,noexec,nosuid,nodev,size=128m,mode=1777'},'GroupAdd':['0']},
                  'Mounts':[{'Type':'bind','Source':str(path),'Destination':dest,'RW':False}
                            for dest,path in (('/workspace/dist',directory/'dist'),('/workspace/node_modules',directory/'node_modules'),('/run/zoe-app-db',relay))]}
            checked=rollout._db_verify_app(info,directory,receipt,['docker'],OLD['image'],OLD['id'])
            self.assertEqual(checked.metadata(),receipt['databaseRuntime'])
            self.assertEqual(checked.app_env()['DATABASE_URL'],db.url)
            args=rollout._db_app_create_options(directory,receipt,checked,APP+'-rollout-'+PIN[:16],NEW['image'],PIN)
            self.assertIn('DATABASE_URL',args)
            self.assertNotIn(handoff['password'],' '.join(args))
            self.assertNotIn(handoff['password'],(bridge/'target.json').read_text())
            wrong=copy.deepcopy(info);wrong['Config']['Env'][0]+='x'
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_URL_PIN'):
                rollout._db_verify_app(wrong,directory,receipt,['docker'],OLD['image'],OLD['id'])
            wrong=copy.deepcopy(info);wrong['Mounts'][-1]['RW']=True
            with self.assertRaisesRegex(ValueError,'Unexpected container mounts'):
                rollout._db_verify_app(wrong,directory,receipt,['docker'],OLD['image'],OLD['id'])
            wrong_receipt={**receipt,'artifactSha256':'3'*64}
            with self.assertRaisesRegex(RuntimeError,'HOSTING_DB_ROLLOUT_TARGET_BINDING'):
                rollout._db_target(directory,wrong_receipt)

if __name__=='__main__':unittest.main()
