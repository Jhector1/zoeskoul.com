import copy
from pathlib import Path
from unittest import TestCase
from unittest.mock import Mock, patch

import platform_writer_fence as f
from storage_release_test import fixture


class WriterFenceTests(TestCase):
    def setUp(self):
        self.mail=fixture()['mail'];self.mail['cluster']=f.database.SYSTEM
        self.writers,self.retained=f.roster(self.mail)
        self.rows={}
        self.peer_manifest={'SHA':'a'*40};self.peer_scope={'run_id':'b'*64}
        for i,name in enumerate(sorted(self.writers|self.retained),1):
            self.rows[name]={'Id':format(i,'064x'),'Image':'sha256:'+format(i,'064x'),
                'State':{'Running':True,'Status':'running','StartedAt':'start','Restarting':False,'OOMKilled':False,'ExitCode':0},
                'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}},
                'NetworkSettings':{'Networks':{f.services.DB:{'IPAddress':'172.19.0.2'}}},
                'Config':{'Labels':{}}}
        self.plan=f.capture(self.mail,self.rows,self.peer_manifest,self.peer_scope)
        for name in self.writers:
            self.rows[name]['State'].update(Running=False,Status='exited')
            self.rows[name]['HostConfig']['RestartPolicy']['Name']='no'
        self.sessions={'prepared':0,'clients':[['zoebuild_hosted_renewal','172.19.0.2','idle']]}

    def verify(self):f.verify_web(self.plan,self.mail,self.rows,self.sessions)

    def test_exact_stopped_roster_and_retained_renewal(self):self.verify()

    def test_each_writer_must_be_stopped(self):
        for name in self.writers:
            with self.subTest(name=name):
                row=self.rows[name];row['State']['Running']=True
                with self.assertRaisesRegex(RuntimeError,'WRITER_NOT_STOPPED'):self.verify()
                row['State']['Running']=False

    def test_restart_policy_and_dirty_shutdown(self):
        row=self.rows[f.services.PAYMENT];row['HostConfig']['RestartPolicy']['Name']='always'
        with self.assertRaisesRegex(RuntimeError,'WRITER_NOT_STOPPED'):self.verify()
        row['HostConfig']['RestartPolicy']['Name']='no'
        self.rows[f.services.WORKER]['State']['ExitCode']=143
        with self.assertRaisesRegex(RuntimeError,'BUILD_SHUTDOWN'):self.verify()

    def test_replaced_or_restarted_writer_and_retained_drift(self):
        row=self.rows[f.services.ACCOUNTS];row['Id']='f'*64
        with self.assertRaisesRegex(RuntimeError,'WRITER_IDENTITY'):self.verify()
        row['Id']=self.plan['writers'][f.services.ACCOUNTS]['id']
        self.rows[f.services.RENEWAL]['RestartCount']=1
        with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):self.verify()

    def test_unknown_database_peer_on_tenant_network(self):
        self.rows[f.services.PG]['NetworkSettings']['Networks']['mail_db']={}
        self.plan['database_networks'].append('mail_db');self.plan['database_networks'].sort()
        row=copy.deepcopy(self.rows[f.services.PG]);row['NetworkSettings']['Networks']={'mail_db':{}}
        self.rows['unknown']=row
        with self.assertRaisesRegex(RuntimeError,'UNKNOWN_DATABASE_PEER'):self.verify()
        row['State'].update(Status='paused')
        with self.assertRaisesRegex(RuntimeError,'UNKNOWN_DATABASE_PEER'):self.verify()

    def test_unknown_mail_lane_and_missing_roster(self):
        row=copy.deepcopy(self.rows[f.services.PAYMENT]);row['Config']['Labels']={'com.docker.compose.project':'zoemail-unreviewed','com.docker.compose.service':'zoemail-sync'}
        self.rows['unknown-mail']=row
        with self.assertRaisesRegex(RuntimeError,'UNKNOWN_MAIL_WRITER'):self.verify()
        del self.rows['unknown-mail'];del self.rows[f.SHELL]
        with self.assertRaisesRegex(RuntimeError,'ROSTER_DRIFT'):self.verify()

    def test_prepared_xact_and_unexpected_session(self):
        self.sessions['prepared']=1
        with self.assertRaisesRegex(RuntimeError,'DATABASE_SESSIONS'):self.verify()
        self.sessions['prepared']=0
        self.sessions['clients'].append(['zoeskoul_app','172.19.0.3','idle'])
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_DATABASE_SESSION'):self.verify()

    def test_mail_manifest_drift(self):
        self.mail['source']='f'*40
        with self.assertRaisesRegex(RuntimeError,'ROSTER_DRIFT'):self.verify()

    def test_live_peer_guard(self):
        with patch.object(f.routine,'routine_rpc',return_value={'scope':self.peer_scope,'status':'fenced','active':False,'phase_ready':True}) as rpc:
            f.assert_infra(Path('/fixture'),self.peer_manifest,self.peer_scope)
            rpc.assert_called_once_with(Path('/fixture'),self.peer_manifest,self.peer_scope)
            for key,val in [('status','opened'),('active',True),('phase_ready',False),('scope',{})]:
                orig=rpc.return_value.copy();rpc.return_value[key]=val
                with self.assertRaisesRegex(RuntimeError,'INFRA_NOT_DRAINED'):f.assert_infra(Path('/fixture'),self.peer_manifest,self.peer_scope)
                rpc.return_value=orig

    def run_phase(self,**extra):
        kwargs=dict(plan=self.plan,mail_manifest=self.mail,peer_directory=Path('/fixture'),peer_manifest=self.peer_manifest,peer_scope=self.peer_scope,
                    storage_plan={'fixture':True},storage_engine=Mock(),storage_path=Path('/fixture/storage'),
                    assert_ingress=Mock(),assert_jobs=Mock(),assert_renewal=Mock(),assert_workload=Mock(),record=Mock(),events=[])
        kwargs.update(extra)
        f.run_schema(Path('/fixture'),Mock(),**kwargs)

    def test_schema_phase_order_and_fence_loss(self):
        calls=[]
        def phase(name):
            def run(*args,**kwargs):kwargs['assert_fenced']();calls.append(name)
            return run
        def adopt(c,plan,engine,path,*,assert_fenced):
            assert_fenced();calls.append('adopt');return dict(phase='drained',combinedDrain=f.storage.signature(plan))
        with patch.object(f,'assert_infra') as infra,patch.object(f.services,'rows',return_value=self.rows),patch.object(f.database,'query',return_value=self.sessions),patch.object(f.storage,'adopt_combined_drain',side_effect=adopt),patch.object(f.schema,'migrate',side_effect=phase('migrate')),patch.object(f.schema,'provision',side_effect=phase('grants')),patch.object(f.schema,'close_initial_hosting',side_effect=phase('close')):
            self.run_phase();self.assertEqual(calls,['adopt','migrate','grants','close'])
            self.assertEqual(infra.call_count,12)
            calls.clear();infra.side_effect=[None,None,None,RuntimeError('peer lost')]
            with self.assertRaisesRegex(RuntimeError,'peer lost'):self.run_phase()
            self.assertEqual(calls,[])

    def test_wrong_peer_plan_no_dispatch(self):
        with patch.object(f.schema,'migrate') as migrate:
            with self.assertRaisesRegex(RuntimeError,'PEER_PLAN_DRIFT'):self.run_phase(peer_scope={'run_id':'c'*64})
            migrate.assert_not_called()


class WriterShutdownTests(TestCase):
    # Use the existing roster fixture, but restore the exact captured running
    # baseline before exercising actual command dispatch.
    def setUp(self):
        WriterFenceTests.setUp(self)
        for name in self.writers:
            self.rows[name]['State'].update(Running=True,Status='running')
            self.rows[name]['HostConfig']['RestartPolicy']=dict(self.plan['restart_policies'][name])
        self.events=[];self.commands=[];self.records=[]
        self.closed=Mock();self.workload=Mock()

    def verify(self):WriterFenceTests.verify(self)

    def record(self,event,details):
        self.events.append(event);self.records.append((event,details))

    def dispatch(self,cmd,timeout):
        self.commands.append(cmd)
        cid=cmd[-1];name=next(n for n,r in self.rows.items() if r['Id']==cid)
        self.assertIn(name,self.writers)
        if 'update' in cmd:
            self.assertIn('platform-restart-disable-intent:'+name,self.events)
            self.rows[name]['HostConfig']['RestartPolicy']=dict(f.NO_RESTART)
        elif 'kill' in cmd:
            self.assertIn('platform-term-intent:'+name,self.events)
            self.assertIn('--signal=SIGTERM',cmd)
            self.rows[name]['State'].update(Running=False,Status='exited',ExitCode=0)
        else:self.fail('unexpected command')

    def shutdown(self,**kwargs):
        opts=dict(assert_closed=self.closed,assert_workload=self.workload,record=self.record,
                  events=self.events,rows=lambda:self.rows,command=self.dispatch)
        opts.update(kwargs)
        f.shutdown(self.plan,self.mail,**opts)

    def test_shutdown_order_and_idempotent_recheck(self):
        self.shutdown();order=f.shutdown_order(self.mail)
        self.assertEqual(len(self.commands),2*len(order))
        self.assertEqual([cmd[-1] for cmd in self.commands if 'kill' in cmd],
                         [self.rows[n]['Id'] for n in order])
        self.assertEqual(order[-3:],(f.services.PAYMENT,f.services.RELAY,f.UPSTASH))
        self.verify();self.shutdown();self.assertEqual(len(self.commands),2*len(order))

    def test_relay_is_required_and_stopped_after_payment(self):
        self.assertIn(f.UPSTASH,self.plan['writers'])
        self.assertIn(f.UPSTASH,self.plan['restart_policies'])
        self.shutdown()
        self.assertLess(self.events.index('platform-writer-stopped:'+f.services.PAYMENT),
                        self.events.index('platform-term-intent:'+f.UPSTASH))
        self.verify()
        self.rows[f.UPSTASH]['State'].update(Running=True,Status='running')
        with self.assertRaisesRegex(RuntimeError,'WRITER_NOT_STOPPED'):self.verify()

    def test_uncertain_term_never_resent(self):
        def fail(cmd,timeout):
            if 'kill' in cmd:raise TimeoutError('uncertain')
            self.dispatch(cmd,timeout)
        with self.assertRaisesRegex(RuntimeError,'TERM_OUTCOME_REVIEW'):self.shutdown(command=fail)
        count=len(self.commands)
        with self.assertRaisesRegex(RuntimeError,'TERM_OUTCOME_REVIEW'):self.shutdown()
        self.assertEqual(len(self.commands),count)

    def test_lost_ack_reconciles_exact_exit(self):
        def lose(cmd,timeout):
            self.dispatch(cmd,timeout)
            if 'kill' in cmd:raise TimeoutError('lost acknowledgement')
        self.shutdown(command=lose);self.verify()

    def test_retry_after_restart_disable_ack_loss(self):
        def fail(cmd,timeout):
            self.dispatch(cmd,timeout)
            if 'update' in cmd:raise TimeoutError('lost acknowledgement')
        with self.assertRaises(TimeoutError):self.shutdown(command=fail)
        self.shutdown();self.verify()
        self.assertEqual(len([x for x in self.commands if 'update' in x]),len(self.writers))

    def test_closure_loss_before_term_never_signals(self):
        original=self.record
        def lose(event,details):
            original(event,details)
            if event.startswith('platform-term-intent:'):self.closed.side_effect=RuntimeError('closed lost')
        with self.assertRaisesRegex(RuntimeError,'closed lost'):self.shutdown(record=lose)
        self.assertFalse(any('kill' in c for c in self.commands))

    def test_timeout_has_no_forced_kill(self):
        def slow(cmd,timeout):
            if 'kill' in cmd:self.commands.append(cmd)
            else:self.dispatch(cmd,timeout)
        with self.assertRaisesRegex(RuntimeError,'GRACE_EXPIRED'):
            self.shutdown(command=slow,clock=Mock(side_effect=[0,1000]),sleep=Mock())
        self.assertEqual(len(self.commands),2)
        self.assertIn('--signal=SIGTERM',self.commands[-1])

    def test_out_of_order_journal_is_denied(self):
        self.events.append('platform-term-intent:'+f.services.PAYMENT)
        with self.assertRaisesRegex(RuntimeError,'SHUTDOWN_HISTORY'):self.shutdown()
        self.assertEqual(self.commands,[])

    def test_retained_restart_denied_before_command(self):
        self.rows[f.services.RENEWAL]['RestartCount']=1
        with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):self.shutdown()
        self.assertEqual(self.commands,[])
