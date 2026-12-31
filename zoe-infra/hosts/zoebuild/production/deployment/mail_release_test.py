import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import deploy
import mail_release as mail

def tenant(i):
    return dict(business='tenant-'+i,owner='owner-'+i,projects=['project-'+i],sources=['approved:'+i],
                features=sorted(mail.CAPABILITIES),sites={'site-'+i+'.example':'project-'+i},suspended=False)

class ProductionPlan(unittest.TestCase):
    def setUp(self):
        self.m=dict(source='a'*40,rollbackSource='b'*40,mail='c'*64,previous='d'*64,
                    clamd='e'*64,listmonk='f'*64,cluster='1234567890123456789',tenants=[tenant('a'),tenant('b')])
        self.a,self.b=self.m['tenants']
        self.compose=[os.environ['ZOEMAIL_COMPOSE']]

    def test_render(self):
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)/'plan'
            path=Path(tmp)/'input.json'
            path.write_text(json.dumps(self.m))
            mail.main(deploy,['plan',str(path),'--output',str(out)])
            keys=set()
            for t in [self.a,self.b]:
                key=mail.route(t)
                cfg=out/(key+'.json')
                spec=json.loads(subprocess.check_output(self.compose+['--env-file','/dev/null','-f',str(cfg),
                                      '--profile','*','config','--format','json'],timeout=30))
                services=spec['services']
                self.assertEqual(10,len(services))
                self.assertNotIn('zoemail-inventory',mail.active(t))
                for n,s in services.items():
                    self.assertNotIn('ports',s)
                    self.assertIn('mem_limit',s)
                    self.assertIn('pids_limit',s)
                    self.assertEqual('never',s['pull_policy'])
                    if n.startswith('zoemail'):
                        self.assertEqual('zoe_mail_tenant_'+key,s['environment']['ZOEMAIL_RUNTIME_LOGIN'])
                        self.assertNotIn('DATABASE_URL',s['environment'])
                        self.assertEqual('1',s['environment']['ZOEMAIL_PRODUCTION_ENABLED'])
                self.assertIn('/tmp/mail-worker',services['zoemail-archive']['healthcheck']['test'][-1])
                self.assertIn('--passive',services['listmonk']['command'])
                self.assertEqual('none',services['clamd']['network_mode'])
                self.assertIn('--env-file=/run/private/listmonk.env',services['zoemail-projection']['command'])
                for n in spec['networks'].values():
                    self.assertTrue(n['external'])
                    self.assertNotIn(n['name'],keys)
                    keys.add(n['name'])
                self.assertNotIn('password',cfg.read_text().lower())

    def test_storage_full_tenant(self):
        from unittest.mock import patch
        import storage_release as st
        import storage_release_test as fixture
        doc=fixture.fixture()
        tenant=doc['mail']['tenants'][0]
        key=mail.route(tenant)
        for mode in ('local','remote'):
            project=mail.compose(doc['mail'],tenant,self.compose,rollback=mode=='local')
            doc[mode]['tenants'][key]=project
            for name in ('clamd','listmonk'):
                doc['companions'][project['name']+'-'+name+'-1']['ref']=project['services'][name]['image']
        p=st.render(fixture.qualify(doc))
        engine=st.Docker(deploy)
        engine.docker=[]
        with patch.object(mail,'compose',side_effect=[
                mail.compose(doc['mail'],tenant,self.compose,rollback=True),mail.compose(doc['mail'],tenant,self.compose)]):
            engine.mail_projects(p,'local')
            engine.mail_projects(p,'remote')
        self.assertEqual(set(p['remote'][-1]['names']),set(mail.active(tenant))-{'clamd','listmonk'})
        for name in p['remote'][-1]['names']:
            service=p['remote'][-1]['spec']['services'][name]
            self.assertEqual('mail_storage' in service['networks'],name in mail.STORAGE_LANES)
            self.assertFalse(any(v['target']==mail.STORAGE_CREDENTIAL for v in service['volumes']))

    def test_storage_plan(self):
        namespace='a'*32+'/zoemail-r2'
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)/'plan'
            path=Path(tmp)/'input.json'
            path.write_text(json.dumps(self.m))
            mail.main(deploy,['plan',str(path),'--output',str(out),'--storage-namespace',namespace])
            review=json.loads((out/'storage-mail.review.json').read_text())
            self.assertFalse(review['activation_authorized'])
            self.assertEqual(review['namespace'],namespace)
            overlay=json.loads((out/'storage-mail.overlay.json').read_text())
            storage=overlay['services']['zoestorage']
            self.assertEqual(storage['environment']['ZOESTORAGE_MAIL_ENABLED'],'1')
            self.assertEqual(storage['volumes'][0]['target'],mail.STORAGE_CREDENTIAL)
            self.assertTrue(storage['volumes'][0]['read_only'])
            self.assertEqual(len(overlay['networks']),2)
            self.assertEqual(set(review['networks']),{mail.storage_network(t) for t in (self.a,self.b)})
            for t in (self.a,self.b):
                key=mail.route(t)
                spec=json.loads(subprocess.check_output(self.compose+['--env-file','/dev/null','-f',str(out/(key+'.json')),
                        '--profile','*','config','--format','json'],timeout=30))
                self.assertEqual(spec['networks']['mail_storage']['name'],mail.storage_network(t))
                for n,service in spec['services'].items():
                    self.assertEqual('mail_storage' in service.get('networks',{}),n in mail.STORAGE_LANES)
                    if not n.startswith('zoemail'):
                        continue
                    self.assertEqual(service['environment']['ZOEMAIL_RUNTIME_LOGIN'],'zoe_mail_tenant_'+key)
                    mounts=[v for v in service.get('volumes',[]) if v['target']==mail.STORAGE_CREDENTIAL]
                    self.assertEqual(len(mounts),0)
                    self.assertEqual(service['environment']['ZOEMAIL_STORAGE_MODE'],'remote')
                    self.assertEqual(service['environment']['ZOEMAIL_STORAGE_NAMESPACE'],namespace)
                    self.assertEqual(service['environment']['ZOESTORAGE_INTERNAL_URL'],'http://zoestorage:8078')
            # Compose config resolves env_file even without a running daemon.
            # Use disposable, non-secret fixtures rather than nonexistent host paths.
            storage_env=Path(tmp)/'storage.env'
            media_file=Path(tmp)/'media.json'
            mail_file=Path(tmp)/'mail.json'
            storage_env.write_text('')
            media_file.write_text('{}\n')
            mail_file.write_text('{}\n')
            env=dict(os.environ,ZOESTORAGE_DIGEST='a'*64,ZOESTORAGE_PRIVATE_NETWORK='fixture-private',
                     ZOESTORAGE_ENV=str(storage_env),ZOESTORAGE_MEDIA_FILE=str(media_file),
                     ZOESTORAGE_MAIL_FILE=str(mail_file))
            merged=json.loads(subprocess.check_output(self.compose+['--env-file','/dev/null',
                '-f',str(mail.ROOT/'zoe-infra/hosts/zoestorage/compose.yaml'),
                '-f',str(out/'storage-mail.overlay.json'),'config','--format','json'],env=env,timeout=30))
            gateway=merged['services']['zoestorage']
            self.assertNotIn('ports',gateway)
            self.assertEqual(len(gateway['networks']),3)
            self.assertEqual(len(gateway['volumes']),2)
            self.assertTrue(all(v['read_only'] for v in gateway['volumes']))
            self.assertEqual({Path(v['source']).resolve() for v in gateway['volumes']},
                             {media_file.resolve(),mail_file.resolve()})
            self.assertEqual(gateway['environment']['ZOESTORAGE_MAIL_ENABLED'],'1')

    def test_storage_plan_rejects_activation_and_drift(self):
        namespace='a'*32+'/zoemail-r2'
        # Rejected before opening any manifest or contacting a runtime.
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_PLAN_ONLY'):
            mail.main(deploy,['activate','/nonexistent','--storage-namespace',namespace])
        for invalid in ('', 'a'*32+'/builder-media','https://example.com'):
            with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_NAMESPACE'):
                mail.storage_namespace(invalid)
        spec=mail.compose(self.m,self.a,self.compose)
        spec['services']['zoemail']['environment']['ZOEMAIL_STORAGE_MODE']='local'
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_ENV_DRIFT'):
            mail.remote_storage_plan(spec,self.a,namespace)

    def test_storage_runtime_readiness(self):
        namespace='a'*32+'/zoemail-r2'
        digest='7'*64
        cid='8'*64
        image=mail.STORAGE_IMAGE+digest
        names=[mail.storage_network(t) for t in self.m['tenants']]
        connected={name:{'NetworkID':str(i),'Aliases':['zoestorage']} for i,name in enumerate(names)}
        connected['storage-private']={'NetworkID':'base','Aliases':['zoestorage']}
        gateway={'Id':cid,'Image':'sha256:'+'9'*64,'Config':{'Image':image,'User':'node',
            'Labels':{'org.opencontainers.image.revision':self.m['source'],
                      'com.docker.compose.project':'zoestorage','com.docker.compose.service':'zoestorage'},
            'Env':['ZOESTORAGE_MAIL_ENABLED=1','ZOESTORAGE_BIND=private','HOME=/home/node']},
            'State':{'Running':True,'Health':{'Status':'healthy'}},
            'HostConfig':{'ReadonlyRootfs':True,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges:true']},
            'Mounts':[{'Destination':target,'Type':'bind','RW':False,'Source':source} for target,source in [
                (mail.STORAGE_CREDENTIAL,'/fixture/mail.json'),
                ('/home/node/.zoeskoul/secrets/zoebuild-media-r2.json','/fixture/media.json')]],
            'NetworkSettings':{'Networks':connected}}
        networks={name:{'Name':name,'Id':str(i),'Internal':True,'Driver':'bridge',
            'Labels':{'zoemail.tenant':mail.route(t),'zoemail.scope':'mail_storage'},'Containers':{cid:{}}}
            for i,(name,t) in enumerate(zip(names,self.m['tenants']))}
        def check(row=gateway,nets=networks,refs=None,ns=namespace,ids=cid):
            def query(args):
                if args[1]=='ps': return ids
                if args[1:3]==['container','inspect']: return json.dumps([row])
                if args[1:3]==['image','inspect']: return json.dumps([image] if refs is None else refs)
                if args[1:3]==['network','inspect']: return json.dumps([nets[args[-1]]])
                self.fail('unexpected command')
            return mail.storage_runtime_check(['docker'],self.m,namespace,digest,'storage-private',query,lambda _:ns)
        result=check()
        self.assertFalse(result['activation_authorized'])
        self.assertEqual(result['tenants'],2)
        for key,value in [('Privileged',True),('PortBindings',{'8078/tcp':[{'HostPort':'8078'}]}),('ReadonlyRootfs',False)]:
            row=copy.deepcopy(gateway);row['HostConfig'][key]=value
            with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_UNSAFE'): check(row=row)
        row=copy.deepcopy(gateway);row['Config']['Env'].append('ZOESTORAGE_MAIL_ENABLED=0')
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_ENV'): check(row=row)
        row=copy.deepcopy(gateway);row['Mounts'][0]['RW']=True
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_MOUNTS'): check(row=row)
        row=copy.deepcopy(gateway);row['NetworkSettings']['Networks']['other']={}
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_NETWORKS'): check(row=row)
        for change in ({'Internal':False},{'Containers':{cid:{},'foreign':{}}},{'Id':'wrong'}):
            nets=copy.deepcopy(networks);nets[names[0]].update(change)
            with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_NETWORK_PEERS'): check(nets=nets)
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_IMAGE'): check(refs=[])
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_NAMESPACE_MISMATCH'): check(ns='b'*32+'/zoemail-r2')
        with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_GATEWAY_COUNT'): check(ids=cid+'\n'+'9'*64)

    def test_storage_review_drift(self):
        namespace='a'*32+'/zoemail-r2'
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)/'plan'
            mail.render(deploy,self.m,out,self.compose,namespace)
            mail.storage_plan_check(deploy,self.m,out,self.compose,namespace)
            path=out/'storage-mail.overlay.json'
            path.write_text(path.read_text()+'\n')
            with self.assertRaisesRegex(RuntimeError,'MAIL_STORAGE_PLAN_DRIFT'):
                mail.storage_plan_check(deploy,self.m,out,self.compose,namespace)

    def test_fail_closed(self):
        for changes in [dict(owner='../x'),dict(business='tenant-a'),dict(projects=self.a['projects']),dict(sources=self.a['sources']),
                        dict(features=['ai']),dict(sites={'mail.zoeskoul.com':'project-b'}),dict(sites={'x.invalid':'project-a'}),
                        dict(endpoint='http://localhost'),dict(suspended='false')]:
            m=copy.deepcopy(self.m)
            m['tenants'][1].update(changes)
            with self.assertRaises(RuntimeError):
                mail.validate(m)
        self.m['mail']='latest'
        with self.assertRaises(RuntimeError):
            mail.validate(self.m)

    def test_retention(self):
        self.b['suspended']=True
        k=mail.route(self.b)
        text,sites=mail.ingress(self.m['tenants'])
        self.assertIn('/t/'+mail.route(self.a),text)
        self.assertNotIn('/t/'+k,text)
        self.assertIn('/images/'+k,text)
        self.assertIn('query route='+k,text)
        self.assertNotIn('/api/internal',text)
        self.assertNotIn('/api/events',text)
        self.assertNotIn('/api/application',text)
        self.assertEqual(list(sites),['site-a.example'])
        self.assertEqual(mail.active(self.b),['zoemail'])
        spec=mail.compose(self.m,self.b,self.compose)
        for name,s in spec['services'].items():
            if name.startswith('zoemail'):
                env=s['environment']
                self.assertEqual('1',env['ZOEMAIL_RETENTION_ONLY'])
                for flag in ['DELIVERY_ENABLED','WORKER_ENABLED','MAILBOX_ENABLED','AI_ENABLED','FORMS_ENABLED']:
                    self.assertEqual('0',env['ZOEMAIL_'+flag])
        self.assertEqual('1',spec['services']['zoemail']['environment']['ZOEMAIL_RECEIPTS_ENABLED'])

    def test_binding(self):
        k=mail.route(self.a)
        config=dict(app=dict(address='0.0.0.0:9000'),db=dict(host='zoeskoul-postgres17',port=5432,
                    user='listmonk_'+k,database='listmonk_'+k,password='x'*36,ssl_mode='require',max_open=3,max_idle=1,max_lifetime='60s'))
        mail.validate_listmonk(config,k)
        with self.assertRaises(RuntimeError):
            mail.validate_listmonk(config,mail.route(self.b))
        config['db']['host']='public.example'
        with self.assertRaises(RuntimeError):
            mail.validate_listmonk(config,k)

    def test_retained_receipts(self):
        first=mail.next_release(self.m,{},'activate')
        self.assertEqual(first,mail.next_release(self.m,first,'suspend'))
        with self.assertRaises(RuntimeError):
            mail.next_release(self.m,first,'rollback')
        upgrade=dict(self.m,mail='1'*64,source='2'*40,previous=self.m['mail'],rollbackSource=self.m['source'])
        second=mail.next_release(upgrade,first,'activate')
        self.assertEqual(first['current'],second['previous'])
        restored=mail.next_release(upgrade,second,'rollback')
        self.assertEqual(restored['current'],first['current'])
        with self.assertRaises(RuntimeError):
            mail.next_release(dict(upgrade,previous='3'*64),second,'rollback')

    def test_rollback(self):
        spec=mail.compose(self.m,self.a,self.compose,True)
        self.assertTrue(spec['services']['zoemail']['image'].endswith(self.m['previous']))
        self.assertEqual('zoe_mail_tenant_'+mail.route(self.a),spec['services']['zoemail']['environment']['ZOEMAIL_RUNTIME_LOGIN'])

if __name__=='__main__':
    unittest.main()
