from pathlib import Path
from unittest import TestCase
from unittest.mock import patch, Mock

import platform_infra as i


class InfraTests(TestCase):
    def setUp(self):
        self.manifest={'SHA':'a'*40}
        self.scope={'run_id':'b'*64}
        self.plan={'peer_manifest':i.digest(self.manifest),'peer_scope':i.digest(self.scope)}
        self.events=[];self.calls=[];self.state='new';self.active=False
        self.guard=Mock();self.submit_failure=False;self.no_effect=False
        self.rpc=patch.object(i.routine,'routine_rpc',side_effect=self.remote)
        self.rpc.start();self.addCleanup(self.rpc.stop)

    def remote(self,d,m,s,operation='routine-status',phase=None):
        if operation=='routine-submit':
            self.calls.append(phase)
            if not self.no_effect:self.state=i.routine.ROUTINE_PHASES[phase][1]
            if self.submit_failure:raise RuntimeError('lost acknowledgement')
        return {'scope':self.scope,'status':self.state,'active':self.active,
                'phase_ready':self.state in ('new','fenced','ready')}

    def record(self,e,data):self.events.append(e)

    def run_phase(self,name,**kw):
        i.phase(Path('/fixture'),self.manifest,self.scope,self.plan,name,
                assert_guard=self.guard,record=self.record,events=self.events,**kw)

    def test_full_order_and_retry(self):
        for p in i.PHASES:
            self.run_phase(p);self.run_phase(p)
        self.assertEqual(self.calls,list(i.PHASES))
        self.assertEqual(self.state,'opened')

    def test_lost_ack_reconciled(self):
        self.submit_failure=True;self.run_phase('fence')
        self.assertEqual(self.calls,['fence'])

    def test_uncertain_submission_never_repeated(self):
        self.submit_failure=True;self.no_effect=True
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError,'UNCERTAIN_OR_BLOCKED'):self.run_phase('fence')
        self.assertEqual(self.calls,['fence'])

    def test_resume_pending_active(self):
        self.events=[i.event('fence','intent')];self.state='running';self.active=True
        def complete(_):self.state='fenced';self.active=False
        self.run_phase('fence',sleep=complete)
        self.assertEqual(self.calls,[])

    def test_open_not_before_replace(self):
        with self.assertRaisesRegex(RuntimeError,'PHASE_ORDER'):self.run_phase('open')
        self.assertEqual(self.calls,[])

    def test_guard_denial(self):
        self.guard.side_effect=RuntimeError('guard')
        with self.assertRaisesRegex(RuntimeError,'guard'):self.run_phase('fence')
        self.assertEqual(self.calls,[])

    def test_peer_binding_drift(self):
        self.plan['peer_scope']='f'*64
        with self.assertRaisesRegex(RuntimeError,'PEER_DRIFT'):self.run_phase('fence')
        self.assertEqual(self.calls,[])

    def test_completed_fence_drift(self):
        self.run_phase('fence');self.state='new'
        with self.assertRaisesRegex(RuntimeError,'COMPLETION_DRIFT'):self.run_phase('fence')
        self.assertEqual(self.calls,['fence'])

    def test_invalid_history(self):
        self.events=[i.event('fence','verified')]
        with self.assertRaisesRegex(RuntimeError,'HISTORY'):self.run_phase('fence')

    def test_active_timeout(self):
        self.events=[i.event('fence','intent')];self.state='running';self.active=True
        now=iter([0,901])
        with self.assertRaisesRegex(RuntimeError,'TIMEOUT'):self.run_phase('fence',clock=lambda:next(now))
        self.assertEqual(self.calls,[])
