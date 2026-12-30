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
