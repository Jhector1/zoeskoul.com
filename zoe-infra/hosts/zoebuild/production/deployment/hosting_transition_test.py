import copy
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
