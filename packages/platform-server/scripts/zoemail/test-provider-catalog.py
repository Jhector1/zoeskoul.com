import copy,hashlib,json,runpy,unittest
from pathlib import Path
m=runpy.run_path(str(Path(__file__).with_name('first-mailbox-egress.py')))
class Catalog(unittest.TestCase):
    def setUp(self):
        self.first=dict(provider='network-solutions',imap='netsol-imap-oxcs.hostingplatform.com',smtp='netsol-smtp-oxcs.hostingplatform.com',port=587,imapIPv4=['74.208.176.43'],smtpIPv4=['74.208.176.43'])
        self.second=dict(provider='generic',imap='imap.example.net',smtp='smtp.example.net',port=465,imapIPv4=['8.8.4.4'],smtpIPv4=['8.8.8.8'])
        self.doc=dict(profiles=[self.first,self.second],dnsIPv4=['1.1.1.1'],subnet='10.240.16.0/28',gateway='10.240.16.1')
    def test_existing_receipt_unchanged(self):
        old={**self.first,**{k:self.doc[k] for k in ('dnsIPv4','subnet','gateway')}}
        plan=m['render'](old)
        self.assertEqual(hashlib.sha256(plan['firewall'].encode()).hexdigest(),'4155a17688b50e7cd5c2720925afb621057ab78ce701a113ae323ac703765806')
        self.assertEqual(hashlib.sha256((json.dumps(plan,indent=2)+'\n').encode()).hexdigest(),'41800cb0781fd53fdb8425adb91e6c110e8db02189dee6d8ce73e4f0219f3cd0')
    def test_multi_provider_exact_ports(self):
        plan=m['render_catalog'](self.doc)
        self.assertEqual(len(plan['profiles']),2)
        self.assertIn('ip daddr { 8.8.8.8 } tcp dport 465',plan['firewall'])
        self.assertIn('ip daddr { 74.208.176.43 } tcp dport 587',plan['firewall'])
        self.assertIn('ip daddr { 74.208.176.43, 8.8.4.4 } tcp dport 993',plan['firewall'])
        self.assertNotIn('tcp dport 443',plan['firewall'])
    def test_reject_unapproved_scope(self):
        for k,v in [('provider','google'),('port',25),('imap','imap.gmail.com'),('smtpIPv4',['169.254.169.254']),('imapIPv4',['10.1.2.3']),('imapIPv4',['::1']),('imapIPv4',['1.1.1.1'])]:
            d=copy.deepcopy(self.doc);d['profiles'][1][k]=v
            with self.subTest(k=k),self.assertRaises((ValueError,TypeError)):m['render_catalog'](d)
        with self.assertRaises(ValueError):m['render_catalog']({**self.doc,'profiles':[self.first,self.first]})
    def test_larger_reviewed_pool(self):
        plan=m['render_catalog']({**self.doc,'subnet':'10.240.16.0/24'})
        self.assertIn('10.240.16.0/24',plan['networkCreateArguments'])
if __name__=='__main__':unittest.main()
