import copy
from datetime import datetime,timezone,timedelta
import hashlib
import json
from pathlib import Path
import runpy
import unittest

base=Path(__file__).parent
extension=runpy.run_path(str(base/'first-mailbox-extension.py'))
egress=runpy.run_path(str(base/'first-mailbox-egress.py'))
ledger=runpy.run_path(str(base/'review-first-mailbox-ledger.py'))

class Approval(unittest.TestCase):
    def setUp(self):
        self.now=datetime(2027,1,2,tzinfo=timezone.utc)
        self.doc=dict(kind='first-mailbox-extension-v1',owner=extension['OWNER'],business='mail-'+extension['OWNER'],
                      project=extension['PROJECT'],administrator=extension['ADMIN'],units=dict(extension['LIMITS']),
                      expires='2027-02-01T00:00:00Z',correspondence=True,paymentGeneration=2,
                      cluster='1234567890123456789',originalApprovalSha='a'*64)
    def check(self,d): return extension['validate'](json.dumps(d).encode(),self.now)
    def test_valid_rollback_only(self):
        d=self.check(self.doc)
        raw=json.dumps(d).encode()
        sql=extension['render'](raw,d)
        self.assertIn(hashlib.sha256(raw).hexdigest(),sql)
        self.assertTrue(sql.rstrip().endswith('ROLLBACK;'))
        self.assertNotIn('\nCOMMIT;',sql)
    def test_scope(self):
        for k,v in [('owner','another'),('administrator',extension['OWNER']),('project','another'),('business','another'),('correspondence',False),('paymentGeneration',True),('cluster','0'),('expires','2028-01-01T00:00:00Z'),('originalApprovalSha','x')]:
            with self.subTest(k=k),self.assertRaises((TypeError,ValueError)):
                self.check({**self.doc,k:v})
    def test_units(self):
        for val in (0,-1,True,'1',101):
            d=copy.deepcopy(self.doc); d['units']['mail_v1_business_sends']=val
            with self.subTest(val=val),self.assertRaises(ValueError): self.check(d)
        d=copy.deepcopy(self.doc); d['units']['mail_v1_marketing_sends']=1
        with self.assertRaises(ValueError): self.check(d)
    def test_duplicate_fields(self):
        raw=json.dumps(self.doc)[:-1]+',"kind":"first-mailbox-extension-v1"}'
        with self.assertRaises(ValueError): extension['validate'](raw.encode(),self.now)

class Egress(unittest.TestCase):
    def setUp(self):
        self.doc=dict(provider='network-solutions',imap='imap.provider.net',smtp='smtp.provider.net',port=587,
                      imapIPv4=['8.8.4.4'],smtpIPv4=['8.8.8.8'],dnsIPv4=['1.1.1.1'],subnet='10.123.45.0/28',gateway='10.123.45.1')
    def test_rules(self):
        plan=egress['render'](self.doc)
        self.assertEqual(plan['activation'],'NOT_AUTHORIZED')
        self.assertIn('enable_icc=false',str(plan['networkCreateArguments']))
        self.assertIn('tcp dport 993',plan['firewall'])
        self.assertIn('tcp dport 587',plan['firewall'])
        self.assertNotIn('tcp dport 465',plan['firewall'])
        self.assertIn('meta nfproto ipv6 counter drop',plan['firewall'])
        self.assertIn('hook input',plan['firewall'])
        self.assertNotIn('flush ruleset',plan['firewall'])
    def test_negative(self):
        for ip in ('127.0.0.1','169.254.169.254','10.0.0.1','224.0.0.1','192.0.2.1','198.18.1.1','192.88.99.1','::1','8.8.8.8/24'):
            with self.subTest(ip=ip),self.assertRaises(ValueError): egress['render']({**self.doc,'imapIPv4':[ip]})
        for k,v in [('port',25),('port',443),('imap','127.0.0.1'),('smtp','x.local'),('provider','generic'),('subnet','0.0.0.0/0'),('gateway','10.0.0.1')]:
            with self.subTest(k=k),self.assertRaises(ValueError): egress['render']({**self.doc,k:v})

class Ledger(unittest.TestCase):
    def setUp(self):
        # Read real archived migrations, not invented fixture hashes. The archive
        # intentionally omits the db/scripts manifest; verify the pinned inventory.
        migrations=base.parents[2]/'db'/'prisma'/'migrations'
        self.rows={p.parent.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in migrations.glob('*/migration.sql')}
        ledger['review']['verify'](self.rows)
        self.applied=[dict(name=k,checksum=v,finished=True,rolledBack=False,steps=1) for k,v in self.rows.items()]
        self.rollback=dict(name=ledger['HISTORICAL'],checksum=ledger['CHECKSUM'],finished=False,rolledBack=True,steps=0)
    def test_exact(self):
        for expected in (224,228):
            rows=[x for x in self.applied if expected==228 or x['name'] not in ledger['review']['new']]+[self.rollback]
            self.assertEqual(len(ledger['verify'](self.rows,rows,expected)),228-expected)
    def test_historical_completed_zero_steps(self):
        rows=copy.deepcopy(self.applied)
        prior=next(x for x in rows if x['name'] not in ledger['review']['new'])
        prior['steps']=0
        self.assertEqual(ledger['verify'](self.rows,rows+[self.rollback],228),[])
        for changes in ({'finished':False},{'checksum':'0'*64},{'steps':2},{'steps':-1}):
            altered=[{**x,**changes} if x['name']==prior['name'] else x for x in rows]
            with self.assertRaises(ValueError): ledger['verify'](self.rows,altered+[self.rollback],228)
        new=next(iter(ledger['review']['new']))
        altered=[{**x,'steps':0} if x['name']==new else x for x in rows]
        with self.assertRaises(ValueError): ledger['verify'](self.rows,altered+[self.rollback],228)
    def test_reject_drift(self):
        for changed in ({**self.rollback,'steps':1},{**self.rollback,'checksum':'0'*64},{**self.rollback,'finished':True}):
            with self.assertRaises(ValueError): ledger['verify'](self.rows,self.applied+[changed],228)
        with self.assertRaises(ValueError): ledger['verify'](self.rows,self.applied+[self.rollback,self.rollback],228)
        with self.assertRaises(ValueError): ledger['verify'](self.rows,self.applied+[self.applied[0]],228)

if __name__=='__main__': unittest.main()
