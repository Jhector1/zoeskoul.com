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
        with tempfile.TemporaryDirectory() as folder,patch('runtime.ROOT',Path(folder)),patch('runtime.read',lambda path:path.read_text()):
            (Path(folder)/self.route).mkdir()
            self.exercise_network()

    def exercise_network(self):
        peers={key:str(i)*64 for i,key in enumerate([POSTGRES,'zoebuild-handoff-redis','zoestorage','zoebuild','web','zoemail-directory'])}
        self.c['peers']=peers.copy()
        name='zoemail-private-'+self.route
        pin='example.org/service@sha256:'+'f'*64
        attached={}
        aliases={}
        unavailable=set()
        interrupted=set()
        changed=set()
        def docker(*args,**kwargs):
            if args[:2]==('network','connect'):
                if args[-1] in interrupted:
                    raise TimeoutError()
                attached[args[-1]]={'Name':args[3]}
                aliases[args[-1]]=[args[3]]
                return ''
            if args[:2]==('network','disconnect'):
                del attached[args[-1]]
                return ''
            if args[:2]==('image','inspect'):
                return json.dumps([dict(Id='image',RepoDigests=[pin])])
            if args[:2]==('container','inspect'):
                ref=args[2]
                if ref in unavailable:
                    raise RuntimeError()
                identity=peers.get(ref,ref)
                return json.dumps([dict(Id=identity,Name='/'+ref,Config=dict(Image=pin if ref not in changed else 'unapproved'),
                    Image='image',State=dict(Running=True),NetworkSettings=dict(Networks={name:dict(Aliases=aliases.get(identity,[]))}))])
            return json.dumps([dict(Id='c'*64,Internal=True,Labels={'zoemail.route':self.route},Containers=attached)])
        with patch('runtime.docker',docker):
            for _ in range(2):
                self.assertEqual(network(self.c,self.route),name)
            self.assertEqual(len(attached),6)
            self.c.pop('peers')
            self.c['peerServices']={k:dict(name=k,image=pin) for k in peers}
            before=fingerprint(self.c,{})
            old=peers['zoestorage']
            peers['zoestorage']='7'*64
            changed.add('zoestorage')
            with self.assertRaises(ValueError):
                network(self.c,self.route)
            changed.clear()
            unavailable.add('web')
            with self.assertRaises(RuntimeError):
                network(self.c,self.route)
            unavailable.clear()
            self.assertIn(old,attached)
            interrupted.add('7'*64)
            with self.assertRaises(TimeoutError):
                network(self.c,self.route)
            interrupted.clear()
            self.assertNotIn(old,attached)
            network(self.c,self.route)
            self.assertEqual(before,fingerprint(self.c,{}))
            self.assertEqual(set(attached),set(peers.values()))
            aliases[peers['zoestorage']].append('web')
            with self.assertRaises(ValueError):
                network(self.c,self.route)
            aliases[peers['zoestorage']]=['wrong']
            with self.assertRaises(ValueError):
                network(self.c,self.route)
            aliases[peers['zoestorage']]=['zoestorage']
            attached['8'*64]={'Name':'other'}
            with self.assertRaises(ValueError):
                network(self.c,self.route)
            self.assertIn('8'*64,attached)
            del attached['8'*64]
            peers['zoebuild']=peers['web']
            with self.assertRaises(ValueError):
                network(self.c,self.route)
    def test_refresh_preserves_identity(self):
        from activation import refresh_peer
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            for route in ['a'*32,'b'*32]:
                d=root/route
                d.mkdir()
                for f in ['active','database','vault-v1','web.env']:
                    (d/f).write_text(f)
            visits=[]
            def visit(op,route,kind):
                self.assertEqual(op,'reconcile')
                visits.append(route)
            for _ in range(3):
                refresh_peer(root,visit)
            self.assertEqual(visits,['a'*32,'b'*32,'a'*32])
            for d in root.iterdir():
                if d.is_dir():
                    for f in d.iterdir():
                        self.assertEqual(f.read_text(),f.name)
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
    def test_legacy_adoption(self):
        from runtime import adopt
        self.c['peers']={'web':'a'*64}
        old=hashlib.sha256(json.dumps([self.c,{}],sort_keys=True,separators=(',',':')).encode()).hexdigest()
        self.c['capacity']={}
        with tempfile.TemporaryDirectory() as root, patch('runtime.ROOT',Path(root)), patch('runtime.network'), patch('runtime.read',lambda path:path.read_text()):
            d=Path(root)/self.route
            d.mkdir()
            for name in ('database','vault-v1'):
                (d/name).write_text('b'*64)
            (d/'ready').write_text('invalid')
            with self.assertRaises(ValueError):
                adopt(self.c,self.route)
            (d/'ready').write_text(old)
            adopt(self.c,self.route)
            self.assertEqual((d/'prepared').read_text(),fingerprint(self.c,{}))
            self.assertFalse((d/'active').exists())
    def test_drift(self):
        with self.assertRaises(ValueError):
            command(self.c,'../other','sync')
        self.c['features'].append('send')
        with self.assertRaises(ValueError):
            self.env('web')
if __name__=='__main__':
    unittest.main()
