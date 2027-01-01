"""Actual canonical reservation/handoff contracts; Docker and operator SQL mocked."""
import contextlib
import copy
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0,str(Path(__file__).resolve().parents[4]/'production'))
import housekeeper_test as fixture
import payment_release as payment
h=fixture.hk;e=h.engine
REPO=fixture.REPO;IDS=fixture.IDS
REAL_CONTINUITY=payment.continuity


class PaymentReleaseTest(unittest.TestCase):
    def setUp(self):
        f=self.f=fixture.HousekeeperTests();f.setUp();self.addCleanup(f.doCleanups)
        self.targets,self.baseline,self.ref=f.controller_fixture('web',REPO,[(payment.PAYMENT,'zoeskoul-payment','payment')],rollback=True)
        f.rows[payment.PAYMENT]['Config']['Labels']['com.docker.compose.config-hash']='c'*64
        # Retained independent Stripe relay uses a distinct release track.
        f.images.append(fixture.im(IDS[2]));f.rows[payment.services.RELAY]=fixture.row(payment.services.RELAY,IDS[2],'2'*64)
        f.config['pairs'][payment.services.RELAY]={'current':REPO+'@'+IDS[2],'rollback':None}
        self.plan={'revision':'a'*40,'targets':self.targets,'baseline':self.baseline,
                   'database':{'system_id':'1234567890123456789','platform_generation':3,'merchant_generation':4},
                   'retained':{n:{'id':str(i+1)*64,'image':IDS[2],'started':'fixture'} for i,n in enumerate(payment.RETAINED)},
                   'stripe':{'id':'we_fixture','events':['invoice.paid']},'relay_ip':'192.168.64.254',
                   'migrations':{payment.MIGRATION:'b'*64},'database_image':'ghcr.io/jhector1/zoeskoul-zoebuild@'+IDS[4],
                   'schema_sha256':'f'*64,'candidate_compose_sha256':'d'*64,'compose_render_sha256':'e'*64}
        self.approval=e.digest(self.plan);self.state=None;self.busy=0;self.lost=False;self.events=[]
        st=contextlib.ExitStack();self.addCleanup(st.close)
        st.enter_context(patch.object(e,'EVIDENCE_UID',os.getuid()));st.enter_context(f.mocks())
        st.enter_context(patch.object(e,'registry_digest_proof'));st.enter_context(patch.object(h,'disk_status',return_value={'admission_block_recommended':False}))
        self.remove=st.enter_context(patch.object(e,'apply_platform_review',side_effect=f.admission_remove))
        self.pull=st.enter_context(patch.object(h.subprocess,'run',side_effect=lambda *a,**kw:f.images.append(f.controller_image(REPO))))
        self.cont=st.enter_context(patch.object(payment,'continuity',side_effect=lambda *a:self.events.append('continuity')))
        self.probes=st.enter_context(patch.object(payment.services,'probes',side_effect=self.probe))
        self.schema=st.enter_context(patch.object(payment,'schema_hash',return_value='f'*64))
        self.client=st.enter_context(patch.object(payment.db,'Database'));self.client.return_value.node.return_value=self.plan['migrations']
        self.fence=st.enter_context(patch.object(payment,'DatabaseFence'));self.fence.return_value.call.side_effect=self.call
    def call(self,op,token):
        doc=e.pending_release_admission(self.f.base);self.assertIsNotNone(doc);self.assertEqual(token,doc['id'])
        self.events.append(op)
        if op=='begin':
            if self.state=='released':raise RuntimeError('replayed')
            self.state='fenced';return self.state
        if op=='finish':
            self.assertEqual(self.busy,0);self.state='released'
            if self.lost:self.lost=False;raise OSError('lost SQL response')
            return self.state
        return {'token':token,'state':self.state,'platformGeneration':3,'merchantGeneration':4,'admissions':self.busy}
    def probe(self,*a):
        self.assertEqual(self.state,'released');self.events.append('ready')
    def prepare(self):
        f=self.f
        return payment.prepare(h,f.base,'web','fixture',f.config,self.plan,self.approval,Path('/operator'),e.D,drain_seconds=0)
    def journal(self):
        f=self.f;name=payment.PAYMENT
        folder=f.base/'direct-rollouts'/'fast-aaaaaaaaa-payment';folder.mkdir(parents=True,mode=0o700)
        overlay=folder/(name+'.json');h.atomic_config(overlay,{'services':{'payment':{'image':self.ref,'pull_policy':'never'}}})
        f.rows[name]=fixture.row(name,IDS[3],'4'*64)
        f.rows[name]['Config']['Labels']={'com.docker.compose.project':'zoeskoul-payment','com.docker.compose.service':'payment','com.docker.compose.project.config_files':str(overlay)}
        path=folder/'journal.json';h.atomic_config(path,{'revision':'a'*40,'targets':self.targets,'baseline':self.baseline,'events':[
            {'event':'prepared','service':None},{'event':'replace-intent','service':name},
            {'event':'image-replaced','service':name},{'event':'images-replaced','service':None}]})
        return path
    def finish(self,doc,path):
        payment.finish(h,self.f.base,doc,path,self.plan,self.approval,Path('/operator'),e.D)
    def test_real_admission_and_fence_handoff(self):
        doc=self.prepare();self.assertEqual(self.state,'fenced');self.assertNotIn('ready',self.events)
        path=self.journal();self.finish(doc,path)
        self.assertEqual(self.state,'released');self.assertIsNone(e.pending_release_admission(self.f.base))
        self.assertLess(self.events.index('finish'),self.events.index('ready'));self.remove.assert_called_once();self.pull.assert_called_once()
        self.assertEqual({im['Id'] for im in self.f.images},{IDS[0],IDS[2],IDS[3]})
    def test_busy_drain_keeps_exact_reservation_and_retry(self):
        self.busy=1
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_DRAIN_REQUIRED'):self.prepare()
        doc=e.pending_release_admission(self.f.base);self.assertEqual(self.state,'fenced')
        self.busy=0;self.assertEqual(self.prepare(),doc);self.pull.assert_called_once();self.remove.assert_called_once()
    def test_lost_release_reply_and_readiness_retry(self):
        doc=self.prepare();path=self.journal();self.lost=True
        with self.assertRaisesRegex(OSError,'lost SQL response'):self.finish(doc,path)
        self.assertEqual(e.pending_release_admission(self.f.base),doc);self.assertEqual(self.state,'released')
        self.probes.side_effect=RuntimeError('ready failed')
        with self.assertRaisesRegex(RuntimeError,'ready failed'):self.finish(doc,path)
        self.assertEqual(e.pending_release_admission(self.f.base),doc)
        self.probes.side_effect=self.probe;self.finish(doc,path)
        self.assertIsNone(e.pending_release_admission(self.f.base));self.assertEqual(self.events.count('finish'),1)
    def test_retained_drift_or_invalid_journal_never_releases(self):
        doc=self.prepare();path=self.journal();old=self.f.rows[payment.services.RELAY]['Id'];self.f.rows[payment.services.RELAY]['Id']='9'*64
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_CONSUMER_DRIFT'):self.finish(doc,path)
        self.f.rows[payment.services.RELAY]['Id']=old
        self.cont.side_effect=RuntimeError('stripe endpoint drift')
        with self.assertRaisesRegex(RuntimeError,'stripe endpoint drift'):self.finish(doc,path)
        self.assertEqual(self.state,'fenced');self.assertNotIn('finish',self.events)
    def test_generic_finish_and_restore_cannot_bypass_owner(self):
        doc=self.prepare()
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_WRONG_CONTROLLER'):h.admission_restore(self.f.base,doc,self.f.config)
        path=self.journal()
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PAYMENT_ADMISSION_OWNER_REQUIRED'):h.admission_finish(self.f.base,doc,path)
        self.assertEqual(e.pending_release_admission(self.f.base),doc)
    def test_schema_or_plan_drift_before_reservation(self):
        self.schema.return_value='e'*64
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_SCHEMA_DRIFT'):self.prepare()
        self.assertIsNone(e.pending_release_admission(self.f.base));self.pull.assert_not_called()
        self.plan['database']['platform_generation']=9
        with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_PLAN_APPROVAL'):self.prepare()
        self.fence.return_value.call.assert_not_called()
    def test_wrong_target_owner_refused(self):
        plan=copy.deepcopy(self.plan);plan['targets'][0][1]='wrong'
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PAYMENT_ADMISSION_OWNER'):
            h.admission_intent('web','fixture',self.f.config,'a'*40,plan['targets'],plan['baseline'],owner=payment.owner_for(h,plan,e.digest(plan)))

    def activate_fixture(self, lost=False, fail_old=False):
        f=self.f;name=payment.PAYMENT;ref=self.ref
        folder=f.base/'direct-rollouts'/('fast-aaaaaaaaa-'+self.approval);overlay=folder/(name+'.json')
        replacement=[]
        def run(cmd,**kwargs):
            if 'pull' in cmd and 'up' not in cmd:
                f.images.append(f.controller_image(REPO));return
            self.assertEqual(cmd[-1],'payment');self.assertIn('--no-deps',cmd);self.assertIn('--no-build',cmd)
            self.assertIn('--wait',cmd);self.assertEqual(self.state,'fenced');self.assertEqual(self.busy,0)
            replacement.append(cmd)
            if fail_old:raise OSError('before replacement')
            f.rows[name]=fixture.row(name,IDS[3],'4'*64)
            f.rows[name]['Config']['Labels']={'com.docker.compose.project':'zoeskoul-payment','com.docker.compose.service':'payment','com.docker.compose.project.config_files':str(overlay)}
            if lost:raise OSError('lost Compose response')
        self.pull.side_effect=run
        def inspect(d,kind,value):
            if kind=='container':return f.rows[value]
            return next(im for im in f.images if value in im['RepoDigests'])
        st=contextlib.ExitStack();self.addCleanup(st.close)
        st.enter_context(patch.object(payment.checks,'inspect',side_effect=inspect))
        st.enter_context(patch.object(payment,'compose_commands',return_value=['docker','compose','-f',str(overlay)]))
        def activate():return payment.activate_locked(h,f.base,'web','fixture',f.config,self.plan,self.approval,Path('/operator'),e.D)
        return activate,replacement

    def test_actual_writer_replacement_and_historical_retry(self):
        activate,replacements=self.activate_fixture()
        self.assertEqual(activate(),'complete');self.assertEqual(self.state,'released');self.assertEqual(len(replacements),1)
        self.assertEqual(activate(),'historical-complete');self.assertEqual(len(replacements),1)

    def test_writer_lost_compose_response_finalizes_without_restart(self):
        activate,replacements=self.activate_fixture(lost=True)
        with self.assertRaisesRegex(OSError,'lost Compose response'):activate()
        self.assertEqual(self.state,'fenced');self.assertIsNotNone(e.pending_release_admission(self.f.base))
        self.assertEqual(activate(),'complete');self.assertEqual(len(replacements),1)

    def test_writer_failed_start_stays_fenced(self):
        activate,replacements=self.activate_fixture(fail_old=True)
        with self.assertRaisesRegex(OSError,'before replacement'):activate()
        self.assertEqual(self.state,'fenced');self.assertIsNotNone(e.pending_release_admission(self.f.base))
        self.assertNotIn('finish',self.events)

    def test_unowned_canonical_payment_direct_refused(self):
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PAYMENT_ADMISSION_OWNER_REQUIRED'):
            h.admission_intent('web','fixture',self.f.config,'a'*40,self.targets,self.baseline)
        self.assertIsNone(e.pending_release_admission(self.f.base))

    def test_compose_render_rejects_non_image_delta_and_disables_orphans(self):
        f=self.f;name=payment.PAYMENT;row=f.rows[name];wd=f.base;source=wd/'compose.json';source.write_text('{}')
        overlay=wd/'new.json';overlay.write_text('{}')
        row['Config']['Labels'].update({'com.docker.compose.project.working_dir':str(wd),'com.docker.compose.project.config_files':str(source)})
        before={'image':self.baseline[name]['image'],'container_name':name,'environment':{'PAYMENT_RUN_WORKER':'0'}}
        after=dict(before,image=self.ref,pull_policy='never');self.plan['compose_render_sha256']=e.digest(before)
        def output(cmd,**kw):
            self.assertEqual(kw['env']['COMPOSE_REMOVE_ORPHANS'],'false')
            new=str(overlay) in cmd
            if '--hash' in cmd:return ('payment '+('d' if new else 'c')*64).encode()
            return json.dumps({'services':{'payment':after if new else before}}).encode()
        with patch.object(payment.checks,'inspect',side_effect=lambda d,k,v:row if k=='container' else {'Id':IDS[0]}),patch.object(payment.subprocess,'check_output',side_effect=output):
            self.assertEqual(payment.compose_commands(h,self.plan,overlay,e.D)[-2:],['-f',str(overlay)])
            after['environment']={'PAYMENT_RUN_WORKER':'1'}
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_COMPOSE_DELTA'):payment.compose_commands(h,self.plan,overlay,e.D)

    def test_real_continuity_checks_use_health_not_financial_readiness(self):
        # The orchestration fixtures mock continuity, so independently test
        # actual retained identity, runtime scope and provider probe ordering.
        rows={}
        for n,r in self.plan['retained'].items():
            rows[n]={'Name':'/'+n,'Id':r['id'],'Image':r['image'],'State':{'Running':True,'Restarting':False,'OOMKilled':False,'StartedAt':r['started']}}
        rows[payment.services.RELAY]['NetworkSettings']={'Networks':{payment.services.STRIPE:{'IPAddress':self.plan['relay_ip']}}}
        b=self.baseline[payment.PAYMENT];s=payment.services
        env={'PAYMENT_RUNTIME':'canonical','PAYMENT_ENVIRONMENT':'live','PAYMENT_RUN_WORKER':'0',
            'PAYMENT_DB_SYSTEM_ID':self.plan['database']['system_id'],'PAYMENT_DATABASE':'zoeskoul',
            'PAYMENT_PLATFORM_GENERATION':'3','PAYMENT_MERCHANT_GENERATION':'4','APP_ORIGIN':'https://zoeskoul.com',
            'PAYMENT_PUBLIC_ORIGIN':'https://payments.zoeskoul.com','PAYMENT_INTERNAL_ORIGIN':s.ORIGIN}
        rows[payment.PAYMENT]={'Name':'/'+payment.PAYMENT,'Id':b['container_id'],'Image':b['image_id'],
            'State':{'Running':True,'Restarting':False,'OOMKilled':False,'Health':{'Status':'healthy'}},
            'Config':{'Image':b['image'],'Env':[k+'='+v for k,v in env.items()],'Labels':{'com.docker.compose.project':'zoeskoul-payment','com.docker.compose.service':'payment','com.docker.compose.config-hash':'c'*64}},
            'HostConfig':{'ExtraHosts':['api.stripe.com:'+self.plan['relay_ip']]},'NetworkSettings':{'Networks':dict.fromkeys((s.PAYNET,s.DB,s.HANDOFF,s.ALIAS,s.STRIPE),{})}}
        # Restore the real continuity function from the class's patched fixture.
        actual=REAL_CONTINUITY
        with patch.object(payment.checks,'inspect',side_effect=lambda d,k,v:rows[v] if k=='container' else {'Id':rows[s.APP]['Image'],'RepoDigests':[self.plan['database_image']]}),patch.object(payment.subprocess,'run') as health,patch.object(payment.db,'command') as tls,patch.object(s,'stripe_endpoint') as stripe:
            actual(h,self.plan,e.D);health.assert_called_once();self.assertIn('/health',health.call_args.args[0][-1]);self.assertNotIn('/ready',health.call_args.args[0][-1]);tls.assert_called_once();stripe.assert_called_once()
            original_env=rows[payment.PAYMENT]['Config']['Env']
            for wrong in ([], ['APP_ORIGIN=https://payments.zoeskoul.com'], ['APP_ORIGIN=https://zoeskoul.test']):
                with self.subTest(origin=wrong):
                    rows[payment.PAYMENT]['Config']['Env']=[x for x in original_env if not x.startswith('APP_ORIGIN=')]+wrong
                    with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_LIVE_SCOPE'):actual(h,self.plan,e.D)
            rows[payment.PAYMENT]['Config']['Env']=original_env
            rows[s.RELAY]['NetworkSettings']['Networks'][s.STRIPE]['IPAddress']='192.0.2.2'
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_RELAY_ADDRESS_DRIFT'):actual(h,self.plan,e.D)


class PaymentOperatorTransportTest(unittest.TestCase):
    def test_exact_parameterized_operator_call_and_identity(self):
        # Real transport method; only external root observation and node call mocked.
        f=payment.DatabaseFence.__new__(payment.DatabaseFence)
        f.hk=h;f.plan={'database':{'platform_generation':3,'merchant_generation':4},'migrations':{}}
        f.image='helper';f.url='credential';f.verify=Mock(return_value='192.0.2.1')
        with patch.object(payment.db,'Database') as client:
            client.return_value.node.return_value=[{'value':'fenced'}]
            self.assertEqual(f.call('begin','a'*64),'fenced')
            script,data=client.return_value.node.call_args.args
            self.assertEqual(script,payment.db.LOGIN);self.assertEqual(data[2],['a'*64,3,4,'192.0.2.1'])
            self.assertIn('payment_release_fence_begin($1,$2,$3)',data[1]);self.assertIn('session_user=',data[1]);self.assertNotIn('credential',data[1]);self.assertNotIn('a'*64,data[1])
            client.return_value.node.return_value=[{'value':None}]
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_OPERATOR_IDENTITY'):f.call('finish','a'*64)
            with self.assertRaisesRegex(RuntimeError,'PAYMENT_RELEASE_FENCE_OPERATION'):f.call('transition','a'*64)

if __name__=='__main__':unittest.main()
