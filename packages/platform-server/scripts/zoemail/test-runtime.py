import hashlib
import unittest
import json
from unittest.mock import patch
from runtime import command,settings,network,fingerprint,POSTGRES,capacity
from pathlib import Path
import tempfile

class Isolation(unittest.TestCase):
    def setUp(self):
        self.c=dict(features=['forms','studio','ai','mailbox'],profiles=[],cluster='12345678901234567',redis='redis://:fixture@zoebuild-handoff-redis:6379/0',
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
        self.assertIn('/run/mail-archive',str(command(self.c,self.route,'archive')))
        self.assertNotIn('/run/mail-archive',str(command(self.c,self.route,'sync')))
        self.assertIn('--rm',command(self.c,self.route,'sync'))
        self.assertNotIn('docker.sock',str(command(self.c,self.route,'web',revision='3'*64)))
    def test_engine_scope(self):
        self.c['features']+=['marketing','campaigns']
        grant=dict(route=self.route,publicKey='-----BEGIN PUBLIC KEY-----\nYQ==\n-----END PUBLIC KEY-----',
                   unsubscribe='1'*64,marketing=dict(container='2'*64,key='M'*32),
                   projection=dict(container='3'*64,key='P'*32),
                   transactional=dict(container='4'*64,key='T'*32,sender='sender@example.org'))
        grant['senderRecords']=dict(spf='v=spf1 -all',dkim='v=DKIM1',selector='postal',dmarc='v=DMARC1; p=none',returnPath='rp.example.org')
        def env(lane):
            return settings(self.c,'mail-owner',self.route,lane,'e'*64,'f'*64,grant)
        with self.assertRaises(ValueError):
            env('marketing')
        self.c['deliveryPolicy']='metered'
        for lane in ['web','marketing','transactional','projection','archive']:
            value=env(lane)
            for other in ['marketing','projection','transactional']:
                self.assertEqual(grant[other]['key'] in str(value),other==lane)
            self.assertEqual('ZOEMAIL_POSTAL_PUBLIC_KEY' in value,lane in ['web','transactional','marketing'])
            self.assertEqual('ZOEMAIL_POSTAL_SENDER' in value,lane=='transactional')
        for lane in ['web','dns','sync','archive','marketing','projection','transactional']:
            self.assertEqual('ZOEMAIL_SENDER_DNS' in env(lane),lane in ['web','dns'])
        grant['projection']['key']=grant['marketing']['key']
        with self.assertRaises(ValueError):
            env('projection')
        grant['route']='0'*32
        with self.assertRaises(ValueError):
            env('web')
    def test_pinned_network(self):
        peers={key:str(i)*64 for i,key in enumerate([POSTGRES,'zoebuild-handoff-redis','zoestorage','zoebuild','web','zoemail-directory'])}
        self.c['peers']=peers
        name='zoemail-private-'+self.route
        attached={}
        def docker(*args,**kwargs):
            if args[:2]==('network','connect'):
                attached[args[-1]]={'Name':args[3]}
                return ''
            if args[:2]==('container','inspect'):
                aliases=[attached[args[2]]['Name']]
                return json.dumps([dict(Id=args[2],State=dict(Running=True),NetworkSettings=dict(Networks={name:dict(Aliases=aliases)}))])
            return json.dumps([dict(Internal=True,Labels={'zoemail.route':self.route},Containers=attached)])
        with patch('runtime.docker',docker):
            for _ in range(2):
                self.assertEqual(network(self.c,self.route),name)
            self.assertEqual(len(attached),6)
            before=fingerprint(self.c,{})
            self.c['features'].append('publication')
            self.assertNotEqual(before,fingerprint(self.c,{}))
            with self.assertRaises(ValueError):
                network(self.c,self.route)
            peers['zoemail-ingress']='7'*64
            network(self.c,self.route)
            attached['8'*64]={'Name':'other'}
            with self.assertRaises(ValueError):
                network(self.c,self.route)
    def test_capacity(self):
        self.c['capacity']=dict(tenantSlots=1,networkSlots=1,reserveMemoryBytes=100,reserveDiskBytes=100,maxLoadPerCPU=1)
        with tempfile.TemporaryDirectory() as path,patch('runtime.os.getloadavg',return_value=(0,0,0)),patch('runtime.docker',return_value='') as docker:
            root=Path(path)
            mem=root/'mem'
            mem.write_text('MemAvailable: 4000000 kB')
            capacity(self.c,self.route,root,mem,101)
            (root/self.route).mkdir()
            capacity(self.c,self.route,root,mem,101)
            with self.assertRaises(ValueError):
                capacity(self.c,'a'*32,root,mem,101)
            with self.assertRaises(ValueError):
                capacity(self.c,self.route,root,mem,99)
            docker.return_value='zoemail-private-'+'b'*32
            with self.assertRaises(ValueError):
                capacity(self.c,self.route,root,mem,101)
            docker.return_value=''
            mem.write_text('MemAvailable: 500 kB')
            with self.assertRaises(ValueError):
                capacity(self.c,self.route,root,mem,101)
    def test_drift(self):
        with self.assertRaises(ValueError):
            command(self.c,'../other','sync')
        self.c['features'].append('send')
        with self.assertRaises(ValueError):
            self.env('web')
if __name__=='__main__':
    unittest.main()
