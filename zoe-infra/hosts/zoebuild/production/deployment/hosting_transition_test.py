import copy
import json
import time
import unittest
from unittest.mock import Mock, patch
import hosting_transition as gate


class Transition(unittest.TestCase):
    def setUp(self):
        rev='1'*40
        self.ctx=('web','example',{'mode':'enforce'})
        self.snapshot=dict(database='zoeskoul',cluster='123',mode='closed',generation=6,clean=True,
                           tickets=[],schema={'20270102040000_zoehosting_delegation':'a'*64})
        self.doc=dict(action='open',target='private',ticket=None,generation=6,storage='2'*64,main=rev,
                      schema=gate.digest(self.snapshot['schema']),expires=int(time.time())+120,instances={},
                      receipts={k:gate.digest(k) for k in ('verifiedMain','legacyExclusion','ingress','domains',
                         'websites','renewal','housekeeper','peerBarrier','drain','journalReview',
                         'storageSettlement','rollbackCompatibility')})
        cfg=dict(cluster='123',companions={},hostingCandidate={})
        self.state=dict(host='example',phase='remote',pending=None,seal=self.doc['storage'],instances={},
                        tracks={},current={'config':cfg})
        for name in gate.ALWAYS+gate.PRIVATE+gate.WEB:
            image='ghcr.io/jhector1/zoeskoul-zoehosting@sha256:'+'d'*64
            self.state['instances'][name]=gate.digest(name)
            self.doc['instances'][name]=dict(container=gate.digest(name),image=image,revision=rev)
            if name in gate.ALWAYS:
                cfg['companions'][name]=dict(ref=image,revision=rev)
            else:
                self.state['tracks'][name]=dict(current=image,revision=rev,rollback=None,rollbackRevision=None)

    def review(self):
        with patch.object(gate,'observe'):
            return gate.plan(Mock(),self.ctx,self.state,self.doc,lambda _:self.snapshot)

    def test_first_install_has_no_invented_rollback(self):
        review=self.review()
        self.assertIn('hosting_authority_change(6',gate.transaction(review))
        self.assertIn(gate.digest(review),gate.transaction(review))

    def test_stale_generation_and_admission_barrier(self):
        self.snapshot['generation']+=1
        with self.assertRaisesRegex(RuntimeError,'DRIFT'):self.review()
        self.snapshot['generation']-=1
        self.snapshot['tickets']=[dict(ticket='busy')]
        with self.assertRaisesRegex(RuntimeError,'DRAIN'):self.review()

    def test_attested_peer_and_expiry(self):
        self.doc['expires']=0
        with self.assertRaisesRegex(RuntimeError,'PEER'):self.review()
        self.doc['expires']=int(time.time())+60
        del self.doc['receipts']['peerBarrier']
        with self.assertRaisesRegex(RuntimeError,'PEER'):self.review()

    def test_release_pair_and_control_plane_drift(self):
        pair=self.state['tracks'][gate.PRIVATE[1]]
        pair.update(rollback=pair['current'],rollbackRevision=pair['revision'])
        with self.assertRaisesRegex(RuntimeError,'PAIR'):self.review()
        pair.update(rollback=None,rollbackRevision=None)
        self.state['instances'][gate.WEB[0]]='changed'
        with self.assertRaisesRegex(RuntimeError,'DRIFT'):self.review()

    def test_no_legacy_writer_even_under_an_alias(self):
        engine=Mock()
        engine.run.side_effect=[b'instance',b'[{"Name":"/unexpected","Image":"old","Config":{"Image":"local","Env":["ZOEHOSTING_PROCESS=worker"]},"State":{"Running":true}}]']
        with self.assertRaisesRegex(RuntimeError,'UNREVIEWED'):
            gate.observe(engine,[],dict(instances={}),"open")

    def test_peer_receipt_binds_exact_host_and_generation(self):
        hk=Mock()
        folder=Mock()
        folder.is_symlink.return_value=False
        folder.__truediv__=Mock(side_effect=lambda name:name)
        docs={}
        for name in self.doc['receipts']:
            record=dict(check=name,web='example',source=self.doc['main'],generation=6,target='private',ticket=None,
                        expires=self.doc['expires'],result='pass',evidence='b'*64,host='infra' if name=='peerBarrier' else 'example')
            self.doc['receipts'][name]=gate.digest(record)
            docs[name+'.json']=record
        hk.engine.safe_json.side_effect=docs.get
        gate.attestations(hk,folder,self.doc,'example')
        docs['peerBarrier.json']['host']='example'
        with self.assertRaisesRegex(RuntimeError,'DRIFT'):gate.attestations(hk,folder,self.doc,'example')
        self.doc['receipts']['peerBarrier']=gate.digest(docs['peerBarrier.json'])
        with self.assertRaisesRegex(RuntimeError,'PEER'):gate.attestations(hk,folder,self.doc,'example')

    def test_no_release_changes_during_storage_work(self):
        self.state['pending']=copy.deepcopy(self.state['current'])
        with self.assertRaisesRegex(RuntimeError,'BUSY'):self.review()


    def test_open_acceptance_uses_actual_ready_and_exact_instances(self):
        review=self.review()
        for n in gate.PRIVATE:
            review['instances'][n].update(imageId='sha256:'+'a'*64,restarts=0)
        live=dict(self.snapshot,mode='private',generation=7)
        engine=Mock()
        def run(args):
            if args[0]=='container':
                name,row=next((n,r) for n,r in review['instances'].items() if r['container']==args[-1])
                return json.dumps([dict(Name='/'+name,Id=row['container'],Image=row['imageId'],
                     Config=dict(Image=row['image']),RestartCount=0,State=dict(Running=True))]).encode()
            self.assertEqual(args[0],'exec');self.assertIn('/ready',args[-1]);self.assertNotIn('/preflight',args[-1])
            return b''
        engine.run.side_effect=run
        gate.verify_open(engine,review,lambda _:live)
        self.assertEqual(len([c for c in engine.run.call_args_list if c.args[0][0]=='exec']),2)
        live['tickets']=[dict(generation=7,lane='private-worker',actor='zoehosting_worker')]
        gate.verify_open(engine,review,lambda _:live)
        live['tickets'][0]['generation']=6
        with self.assertRaisesRegex(RuntimeError,'ACCEPTANCE_DRIFT'):gate.verify_open(engine,review,lambda _:live)
        live['tickets']=[]
        live['generation']=8
        with self.assertRaisesRegex(RuntimeError,'ACCEPTANCE_DRIFT'):gate.verify_open(engine,review,lambda _:live)

    def test_open_acceptance_failure_never_runs_a_transition(self):
        review=self.review()
        row=review['instances'][gate.PRIVATE[0]]
        row.update(imageId='sha256:'+'a'*64,restarts=0)
        engine=Mock();engine.run.side_effect=[json.dumps([dict(Name='/'+gate.PRIVATE[0],Id=row['container'],
              Image=row['imageId'],Config=dict(Image=row['image']),RestartCount=0,State=dict(Running=True))]).encode(),RuntimeError('not ready')]
        with self.assertRaisesRegex(RuntimeError,'not ready'):
            gate.verify_open(engine,review,lambda _:dict(self.snapshot,mode='private',generation=7))
        self.assertEqual(engine.run.call_count,2)
