"""Transport and orchestration fixtures; no remote host access."""
import socket,threading,time,tempfile,unittest
from pathlib import Path
from unittest.mock import patch,Mock
import renewal_coordinator as r
from renewal_control_transition_test import PUBLIC

class Coordinator(unittest.TestCase):
    def test_duplex_compensation(self):
        a,b=socket.socketpair();errors=[];actions=[];nonce='a'*64
        def run():
            try:
                server=r.Server(r.Channel(a.fileno(),a.fileno(),time.monotonic()+4),nonce)
                self.assertTrue(server.ask('fenced',timeout=1))
                with self.assertRaisesRegex(RuntimeError,'CALLBACK_FAILED'):server.ask('active',{},timeout=1)
                self.assertTrue(server.ask('worker',timeout=1));server.finish({'result':'restored'})
            except BaseException as exc:errors.append(exc)
        def handle(action,data,deadline):
            actions.append(action)
            if action=='active':raise RuntimeError('fixture private error')
            return True
        try:
            t=threading.Thread(target=run,daemon=True);t.start()
            self.assertEqual(r.client(r.Channel(b.fileno(),b.fileno(),time.monotonic()+4),nonce,handle),{'result':'restored'})
            t.join(4);self.assertFalse(t.is_alive());self.assertEqual(errors,[]);self.assertEqual(actions,['fenced','active','worker'])
        finally:a.close();b.close()
    def test_callback_denials(self):
        for change in ({'action':'shell'},{'seq':2},{'nonce':'b'*64},{'budget_ms':120001}):
            a,b=socket.socketpair()
            try:
                now=time.monotonic()+1;nonce='a'*64;frame={'kind':'call','nonce':nonce,'seq':1,'action':'worker','data':None,'budget_ms':500};frame.update(change)
                r.Channel(a.fileno(),a.fileno(),now).send(frame,.5);handler=Mock()
                with self.assertRaises(RuntimeError):r.client(r.Channel(b.fileno(),b.fileno(),now),nonce,handler)
                handler.assert_not_called()
            finally:a.close();b.close()
    def test_deadline_and_truncation(self):
        a,b=socket.socketpair()
        try:
            with self.assertRaisesRegex(RuntimeError,'DEADLINE'):r.Channel(a.fileno(),a.fileno(),time.monotonic()+.02).recv(1)
            b.sendall(b'{"partial":');b.close()
            with self.assertRaisesRegex(RuntimeError,'CLOSED'):r.Channel(a.fileno(),a.fileno(),time.monotonic()+1).recv(1)
        finally:a.close();b.close()
    def test_request_scope(self):
        active={'fixture':{}};scope={'release':'fixture'}
        with patch.object(r.owner,'route_coverage',return_value='b'*64):
            q=r.initial_request(scope,'a'*64,PUBLIC,'b'*64,1);r.validate_request(q,scope,active)
            for bad in ({'count':True},{'count':2},{'coverage':'c'*64},{'scope':{}},{'command':'id'}):
                with self.assertRaises(RuntimeError):r.validate_request({**q,**bad},scope,active)
    def test_control_owner_sequence(self):
        for failure in (False,True):
            with self.subTest(failure=failure),tempfile.TemporaryDirectory() as tmp:
                d=Path(tmp);expected={'active':{'p':{}}};doc={'evidence':{'retained_hosting':expected}};scope={'fixture':1};events=[];server=Mock();server.ask.return_value=True
                def apply(c,m,plan,bundle,compat,dir,fenced,protocol,record):
                    fenced();protocol();events.append('control');return {'retained':expected}
                def transfer(*args):
                    events.append('transfer')
                    if failure:
                        work=d/'renewal-owner-transition';work.mkdir();r.engine.atomic(work/'journal.json',{'phase':'recovery-required'});raise RuntimeError('fixture')
                    return {'owner':'independent','standby_container':{'id':'fixture'}}
                with patch.object(r.owner,'route_coverage',return_value='b'*64),patch.object(r,'settings',return_value={'bundle_sha256':'c'*64,'compatibility':{}}),patch.object(r.control,'prepare',return_value={'fixture':1}),patch.object(r.control,'apply',side_effect=apply),patch.object(r.owner,'transfer',side_effect=transfer),patch.object(r.owner,'restore',side_effect=lambda *args:events.append('restore')):
                    q=r.initial_request(scope,'a'*64,PUBLIC,'b'*64,1)
                    invoke=lambda:r.infra_handoff(d,{}, {},doc,q,server,lambda:None,lambda *args:None,lambda proof:events.append(proof['phase']))
                    if failure:
                        with self.assertRaisesRegex(RuntimeError,'fixture'):invoke()
                        self.assertEqual(events,['control','control-enrolled','transfer','restore','worker-restored']);server.finish.assert_not_called()
                    else:
                        self.assertEqual(invoke()['phase'],'independent-proved');self.assertEqual(events,['control','control-enrolled','transfer','independent-proved']);server.finish.assert_called_once()
    def test_profile(self):
        data=r.source_profile();self.assertIn(b'zoebuild-hosted-renewal:',data);self.assertNotIn(b'zoebuild-generation-worker:',data);self.assertEqual(data.count(b'external: true'),2);self.assertEqual(data,r.source_profile())

if __name__=='__main__':unittest.main(verbosity=2)
