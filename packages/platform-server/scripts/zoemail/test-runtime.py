import hashlib
import unittest
from runtime import command,settings

class Isolation(unittest.TestCase):
    def setUp(self):
        self.c=dict(features=['forms','studio','ai','mailbox'],profiles=[],cluster='12345678901234567',redis='fixture',
                    namespace='fixture',channelKeys=dict(WORKSPACE='a'*64,GATEWAY='b'*64,AI='c'*64),digest='d'*64)
        self.route=hashlib.sha256(b'mail-owner').hexdigest()[:32]
    def env(self,lane):
        return settings(self.c,'mail-owner',self.route,lane,'e'*64,'f'*64)
    def test_scope(self):
        web=self.env('web')
        self.assertNotEqual(web['ZOEMAIL_WORKSPACE_SECRET'],web['ZOEMAIL_AI_SECRET'])
        self.assertEqual(web['ZOEMAIL_STORAGE_MODE'],'remote')
        self.assertNotIn('ZOEMAIL_KEY_v1',self.env('archive'))
        self.assertNotIn('ZOEMAIL_WORKSPACE_SECRET',self.env('sync'))
        self.assertNotIn('ZOEMAIL_DELIVERY_ENABLED',web)
        self.assertNotIn('ZOEMAIL_SEND_ENABLED',web)
        self.assertNotIn('ZOEMAIL_APPROVED_ACCOUNTS',web)
        self.assertNotIn('a'*64,str(web))
        self.assertIn('--rm',command(self.c,self.route,'sync'))
        self.assertNotIn('docker.sock',str(command(self.c,self.route,'web')))
    def test_drift(self):
        with self.assertRaises(ValueError):
            command(self.c,'../other','sync')
        self.c['features'].append('send')
        with self.assertRaises(ValueError):
            self.env('web')
if __name__=='__main__':
    unittest.main()
