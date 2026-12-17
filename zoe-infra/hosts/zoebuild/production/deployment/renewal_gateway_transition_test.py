"""Real loopback selector/drain mechanics; mocked systemd transaction."""
import contextlib,json,pathlib,socket,sys,tempfile,unittest
from types import SimpleNamespace as NS
from unittest.mock import Mock,patch
import renewal_gateway_transition as g
P=pathlib.Path
OLD=P('/opt/zoebuild-hosting-'+'a'*16);NEW=P('/opt/zoebuild-hosting-'+'b'*16)
UNIT=f'''[Unit]
Description=fixture
[Service]
Type=simple
User=zoebuild-publish
Group=zoebuild-publish
WorkingDirectory={OLD}
ExecStart=/usr/bin/python3 -B {OLD}/production_gateway.py
Restart=on-failure
[Install]
WantedBy=multi-user.target
'''.encode()

class Gateway(unittest.TestCase):
    @unittest.skipUnless(sys.platform=='linux' and hasattr(socket,'SO_REUSEPORT') and hasattr(__import__('os'),'pidfd_open') and __import__('platform').machine()=='x86_64','Linux x86_64 kernel fixture')
    def test_real_two_listener_transitions(self):g.kernel_fixture()

    def test_unit_exact_delta(self):
        new,temp=g.unit_bytes(UNIT,OLD,NEW);self.assertEqual(new,UNIT.replace(str(OLD).encode(),str(NEW).encode()));self.assertEqual(temp,new.split(b'\n[Install]\n')[0]+b'\n')
        for bad in (UNIT.replace(b'User=zoebuild-publish',b'User=root'),UNIT.replace(b'Restart=on-failure',b'Restart=always'),UNIT+b'ExecStart=/tmp/other\n'):
            with self.assertRaisesRegex(RuntimeError,'UNIT_SCOPE'):g.unit_bytes(bad,OLD,NEW)

    def test_final_customer_identity(self):
        expected={'active':{'project':{}},'projectsSha256':'p','containers':{'container':['old',1,True,0,{}]},'controller':str(OLD),'controllerPins':{'old':'pin'},'configSha256':{str(g.h.UNIT):'old','/home/user/.ssh/authorized_keys':'old-key',str(g.h.POLICY):'policy'}}
        actual={**expected,'controller':str(NEW),'controllerPins':{'new':'pin'},'configSha256':{**expected['configSha256'],str(g.h.UNIT):'new','/home/user/.ssh/authorized_keys':'new-key'}}
        g.stable(expected,actual,'new-key','new',{'new':'pin'},NEW)
        for field,value in (('active',{}),('projectsSha256','changed'),('containers',{}),('controller',str(OLD)),('configSha256',{})):
            with self.assertRaises(RuntimeError):g.stable(expected,{**actual,field:value},'new-key','new',{'new':'pin'},NEW)

    def test_drain_stable_and_timeout(self):
        guard=Mock();c=Mock();old={};new={'new':True}
        with patch.object(g,'probe'),patch.object(g,'draining',side_effect=[True,False,True,True,True]),patch.object(g.time,'sleep'):
            g.wait_drain(c,old,new,'zoebuild.site',guard,timeout=5);self.assertEqual(guard.call_count,5)
        with patch.object(g.time,'monotonic',side_effect=[0,1]):
            with self.assertRaisesRegex(RuntimeError,'DRAIN_TIMEOUT'):g.wait_drain(c,old,new,'zoebuild.site',guard,timeout=0.5)

    def transaction(self,fault,resume=False,split=False):
        with tempfile.TemporaryDirectory() as raw,contextlib.ExitStack() as stack:
            root=P(raw).resolve();unit=root/'gateway.service';temp=root/g.TEMP_SERVICE;policy=root/'runtime.json';home=root/'home';home.mkdir();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys';auth.write_bytes(b'new-keys');policy.write_bytes(b'policy');unit.write_bytes(UNIT);work=root/'run';work.mkdir(mode=0o700)
            stack.enter_context(patch.object(g.h,'UNIT',unit));stack.enter_context(patch.object(g.h,'POLICY',policy));stack.enter_context(patch.object(g,'TEMP_UNIT',temp))
            oldpins={'old':'pin'};newpins={'new':'pin'};enrolled=P('/opt/zoebuild-hosting-'+'c'*16);enrolled_pins={'enrolled':'pin'};auth_sha=g.h.sha(auth.read_bytes());candidate,_=g.unit_bytes(UNIT,OLD,NEW)
            expected={'active':{'project':{}},'projectsSha256':'p','containers':{'container':['old',1,True,0,{}]},'controller':str(OLD),'controllerPins':oldpins,'configSha256':{str(unit):g.h.sha(UNIT),str(auth):'old-key',str(policy):g.h.sha(policy.read_bytes())}}
            before={**expected,'configSha256':{**expected['configSha256'],str(auth):auth_sha}}
            after={**before,'controller':str(NEW),'controllerPins':newpins,'configSha256':{**before['configSha256'],str(unit):g.h.sha(candidate)}}
            c=Mock();c.snapshot.return_value={'container':('old',1,True,0)};events=[];commands=[];old={'pid':1};temporary={'pid':2};final={'pid':3};sock=Mock();sock.getsockopt.return_value=1;selector_marks=[];selector=Mock(side_effect=lambda *x:selector_marks.append(tuple(events)))
            def replace(path,orig,new,owners):self.assertEqual(path.read_bytes(),orig);path.write_bytes(new)
            for obj,name,kw in [(g.a,'safe_root',{}),(g.a,'rootless',{'return_value':(NS(pw_dir=str(home),pw_uid=123),[])}),(g.owner,'marker',{'return_value':b'independent\n'}),(g.h,'old_controller_pins',{'side_effect':lambda p:oldpins if p==OLD else enrolled_pins if p==enrolled else newpins}),(g.h,'safe_file',{'side_effect':lambda p,*args:NS(st_mode=0o644 if p==enrolled/g.control.CONTROL else 0o600)}),(g.h,'no_publication_mutation_inflight',{}),(g.h,'retained_platform_snapshot',{'side_effect':[after] if split else [before,after]}),(g.h,'replace_exact',{'side_effect':replace}),(g.control,'fresh_grants',{}),(g,'preflight',{'return_value':{'process':old}}),(g,'listener',{'side_effect':lambda *x:contextlib.nullcontext(sock)}),(g,'select_index',{'side_effect':selector}),(g,'probe',{}),(g,'wait_process',{'side_effect':[temporary,final]}),(g,'wait_drain',{'side_effect':RuntimeError('DRAIN_TIMEOUT') if fault else None}),(g,'draining',{'return_value':True}),(g,'same',{}),(g,'command',{'side_effect':lambda *args,**kw:commands.append((len(events),args))})]:stack.enter_context(patch.object(obj,name,**kw))
            if split:
                transition=work/'occupied-gateway-transition';transition.mkdir();candidate,temporary_unit=g.unit_bytes(UNIT,OLD,NEW)
                journal={'schema':1,'phase':'prepared','before':before,'candidate_unit_sha256':g.h.sha(candidate),'temporary_unit_sha256':g.h.sha(temporary_unit),'old_process':old,'activation_authorized':False}
                call=lambda:g.transaction(c,{'HOSTING_DOMAIN':'zoebuild.site'},expected,NEW,newpins,auth_sha,work,UNIT,candidate,temporary_unit,journal,old,Mock(),lambda phase,value:events.append(phase.removeprefix('occupied-gateway-')),renewal_control=enrolled,renewal_control_pins=enrolled_pins)
            elif resume:
                transition=work/'occupied-gateway-transition';transition.mkdir()
                (transition/'original.service').write_bytes(UNIT);(transition/'candidate.service').write_bytes(candidate);temporary_unit=g.unit_bytes(UNIT,OLD,NEW)[1];(transition/'temporary.service').write_bytes(temporary_unit)
                journal={'schema':1,'phase':'reuseport-intent','before':before,'candidate_unit_sha256':g.h.sha(candidate),'temporary_unit_sha256':g.h.sha(temporary_unit),'old_process':old,'activation_authorized':False};g.engine.atomic(transition/'journal.json',journal);journal_sha=g.h.sha((transition/'journal.json').read_bytes())
                call=lambda:g.resume_reuseport_intent(c,{'HOSTING_DOMAIN':'zoebuild.site'},expected,NEW,newpins,auth_sha,work,Mock(),lambda phase,value:events.append(phase.removeprefix('occupied-gateway-')),journal_sha)
            else:call=lambda:g.switch(c,{'HOSTING_DOMAIN':'zoebuild.site'},expected,NEW,newpins,auth_sha,work,Mock(),lambda phase,value:events.append(phase.removeprefix('occupied-gateway-')))
            if fault:
                with self.assertRaisesRegex(RuntimeError,'DRAIN_TIMEOUT'):call()
                self.assertEqual(unit.read_bytes(),UNIT);self.assertTrue(temp.exists());self.assertFalse(any('stop' in args for _,args in commands));self.assertEqual(json.loads((work/'occupied-gateway-transition/journal.json').read_text())['phase'],'temporary-selected');return
            result=call();self.assertEqual(result['after'],after);self.assertEqual(unit.read_bytes(),candidate);self.assertFalse(temp.exists());self.assertEqual(events[-1],'passed');self.assertFalse(result['customer_containers_replaced']);self.assertEqual(selector.call_count,4);self.assertIn('temporary-started',selector_marks[0])
            if split:
                self.assertTrue(all(x.args[1]==enrolled for x in g.control.fresh_grants.call_args_list));self.assertTrue(all(x.args[-1]==enrolled for x in g.h.no_publication_mutation_inflight.call_args_list));self.assertEqual(g.h.retained_platform_snapshot.call_args.kwargs['additional_control'],enrolled)
            stops=[(events[i-1],args[-1]) for i,args in commands if 'stop' in args];self.assertEqual(stops,[('original-stop-intent',g.h.SERVICE),('temporary-stop-intent',g.TEMP_SERVICE)])
            self.assertLess(events.index('temporary-selected'),events.index('original-stop-intent'));self.assertLess(events.index('canonical-selected'),events.index('temporary-stop-intent'))
    def test_scoped_gateway_transaction(self):self.transaction(False)
    def test_exact_reuseport_intent_resume(self):self.transaction(False,True)
    def test_drain_failure_retains_serving_processes(self):self.transaction(True)
    def test_recovered_split_gateway_transaction(self):self.transaction(False,split=True)
    def test_recovered_split_gateway_drain_failure(self):self.transaction(True,split=True)

if __name__=='__main__':unittest.main(verbosity=2)
