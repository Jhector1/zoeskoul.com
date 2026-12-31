from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock, patch
import copy

import deploy
import hosting_companions as h
import storage_release as st
from storage_release_test import fixture


def image_row(ident,ref,config):
    return dict(Id=ident,Image=ref,Config=dict(Image=ref,Labels={'com.docker.compose.config-hash':config}),
                State=dict(Running=True,Health=dict(Status='healthy')))


class Companion(TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name).resolve()
        self.c=SimpleNamespace(BASE=self.base,read=deploy.read,atomic=deploy.atomic,now=deploy.now)
        self.path=self.base/'storage-transition.json'
        self.name=st.SIGNER
        self.current=dict(mode='remote',config=st.render(fixture()))
        config=self.current['config']
        self.rows={name:image_row(str(i)*64,peer['ref'],'b'*64)
                   for i,(name,peer) in enumerate(config['companions'].items())}
        self.engine=Mock(docker=[])
        self.engine.baseline.side_effect=lambda *_:{n:r['Id'] for n,r in self.rows.items()}
        self.engine.peers=self.rows
        self.engine.run.side_effect=lambda args,body=None: b'20270102_test|' + b'2'*64 if args[0]=='exec' else b'zoebuild-ingress-signer '+b'b'*64
        self.ctx=('web',config['host'],{})
        self.hk=Mock()
        self.hk.engine.safe_json=deploy.read
        self.hk.engine.resolve.side_effect=lambda images,ref:ref
        self.hk.engine.pending_release_admission.return_value=None
        self.hk.snapshot.side_effect=lambda docker:([],self.rows)
        self.hk.admission_intent.return_value={'id':'intent'}
        self.hk.admission_prepare_and_pull.return_value=({'intent':{'id':'intent'}},{})
        self.engine.up.side_effect=self.up
        self.state=st.save(self.c,self.path,{},phase='remote',host=config['host'],current=self.current,
            pending=None,instances=self.engine.baseline(),tracks=st.tracks(self.current,{}))
        self.prepare('4')

    def prepare(self,n):
        cfg=self.state['current']['config']
        self.previous=cfg['companions'][self.name]['ref']
        ref=self.previous.split('@')[0]+'@sha256:'+n*64
        rev=n*40
        self.req=dict(revision=rev,fromRelease=self.state['seal'],ci=dict(revision=rev,
            evidence={self.name:dict(image=ref,run_id='1',job='images',run_log_sha256='a'*64)}),
            changes={self.name:dict(ref=ref,run_id='1',compose=dict(name='zoebuild-web',
                services={'zoebuild-ingress-signer':dict(image=ref)}))})
        target,_=h.successor(self.state,self.req)
        self.req.update(compatibility=dict(schema=h.schema(self.engine,cfg),cluster=cfg['cluster'],
            before=h.digest(self.state['current']),after=h.digest(target),protocol=1,passed=True,
            retained=sorted(set(self.rows)-{self.name})))
        self.plan=h.plan(self.hk,self.ctx,self.state,self.req,self.engine)
        self.approved=h.digest(self.plan)
        self.receipt=dict(plan=self.approved,drained=[self.name],passed=True)

    def up(self,g):
        self.rows[self.name]=image_row(g['ref'][-64:],g['ref'],'b'*64)

    def apply(self):
        h.execute(self.c,self.hk,self.ctx,self.engine,self.req,self.approved,self.receipt)
        self.state=st.load_state(self.c,self.path)

    def test_four_generations_and_rollback_pin(self):
        for n in '4567':
            self.prepare(n)
            self.apply()
            pair=self.state['companionTracks'][self.name]
            self.assertEqual(pair['rollback'],self.previous)
            self.assertEqual(self.state['current']['config']['companions'][self.name]['ref'],pair['current'])
            self.apply()
        self.assertEqual(self.engine.up.call_count,4)
        self.assertEqual(self.hk.admission_archive.call_count,4)
        self.assertEqual(self.state['instances'][st.DATABASE],self.rows[st.DATABASE]['Id'])

    def test_lost_response_observes_live_identity(self):
        def lost(g):
            self.up(g)
            raise TimeoutError()
        self.engine.up.side_effect=lost
        with self.assertRaises(TimeoutError):self.apply()
        self.hk.engine.pending_release_admission.return_value=self.hk.admission_prepare_and_pull.return_value[0]
        self.apply()
        self.engine.up.assert_called_once()
        self.hk.admission_prepare_and_pull.assert_called_once()

    def test_unknown_dispatch_fenced(self):
        self.engine.up.side_effect=TimeoutError()
        with self.assertRaises(TimeoutError):self.apply()
        self.hk.engine.pending_release_admission.return_value=self.hk.admission_prepare_and_pull.return_value[0]
        with self.assertRaisesRegex(RuntimeError,'UNCONFIRMED'):self.apply()
        self.engine.up.assert_called_once()

    def test_retained_drift(self):
        self.rows[st.DATABASE]['Id']='d'*64
        with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):self.apply()
        self.engine.up.assert_not_called()

    def test_stale_plan(self):
        self.req['changes'][self.name]['run_id']='2'
        with self.assertRaises(RuntimeError):self.apply()
        self.hk.admission_prepare_and_pull.assert_not_called()

    def test_failed_pull(self):
        self.hk.admission_prepare_and_pull.side_effect=TimeoutError()
        with self.assertRaises(TimeoutError):self.apply()
        self.engine.up.assert_not_called()
        self.hk.admission_prepare_and_pull.side_effect=None
        self.apply()
        self.engine.up.assert_called_once()

    def test_no_synthetic_rollback(self):
        first=h.enrollment('zoehosting-zoehosting-1','ghcr.io/jhector1/zoeskoul-zoehosting@sha256:'+'1'*64,'a'*40,{})
        self.assertIsNone(first['rollback'])
        with self.assertRaises(RuntimeError):
            h.enrollment('zoehosting-zoehosting-1',first['current'],first['revision'],{'zoehosting-zoehosting-1':1})

    def test_storage_scope_remains_immutable(self):
        doc=fixture()
        doc.update(intent='activate',fromRelease=self.state['seal'])
        doc['companions'][self.name]['ref']=self.req['changes'][self.name]['ref']
        with self.assertRaisesRegex(RuntimeError,'STORAGE_SCOPE_CHANGE'):st.proposal(doc,self.state)
