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

def database_fixture(expected):
    project='project-db'
    expected['active']={project:{'operationId':'operation-db','deploymentId':'deployment-db','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture-token','hostname':'db.sites.zoebuild.test'}}
    return {'schema':1,'routes':1,'databaseCoverage':{'projects':[project],'sha256':'c'*64},
            'routeCoverage':g.owner.route_coverage(expected['active'],database_projects=[project]),
            'renewalImage':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'e'*64,'renewalRevision':'a'*40,
            'serviceIdentity':{'id':'d'*64,'image_id':'sha256:'+'e'*64,'started_at':'fixture','restart_count':0},
            'activationAuthorized':False,'productionMutated':False}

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

    def transaction(self,fault,resume=False,split=False,rpc=False,database=False,occupied=False):
        with tempfile.TemporaryDirectory() as raw,contextlib.ExitStack() as stack:
            root=P(raw).resolve();unit=root/'gateway.service';temp=root/g.TEMP_SERVICE;policy=root/'runtime.json';home=root/'home';home.mkdir();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys';auth.write_bytes(b'new-keys');policy.write_bytes(b'policy');unit.write_bytes(UNIT);work=root/'run';work.mkdir(mode=0o700)
            stack.enter_context(patch.object(g.h,'UNIT',unit));stack.enter_context(patch.object(g.h,'POLICY',policy));stack.enter_context(patch.object(g,'TEMP_UNIT',temp))
            oldpins={'old':'pin'};newpins={'new':'pin'};enrolled=P('/opt/zoebuild-hosting-'+'c'*16);enrolled_pins={'enrolled':'pin'};auth_sha=g.h.sha(auth.read_bytes());candidate,_=g.unit_bytes(UNIT,OLD,NEW)
            if occupied:
                oldpins=g.OCCUPIED_PRIOR;newpins=g.OCCUPIED_NEXT;enrolled=OLD;enrolled_pins=oldpins
                stack.enter_context(patch.object(g,'occupied_successor',return_value=NEW))
            if rpc:oldpins=g.a.RPC_TRANSPORT_PRIOR_PINS;newpins=g.a.RPC_TRANSPORT_NEXT_PINS;enrolled=OLD;enrolled_pins=oldpins
            expected={'active':{'project':{}},'projectsSha256':'p','containers':{'container':['old',1,True,0,{}]},'controller':str(OLD),'controllerPins':oldpins,'configSha256':{str(unit):g.h.sha(UNIT),str(auth):'old-key',str(policy):g.h.sha(policy.read_bytes())}}
            if database:
                oldpins=g.a.RPC_TRANSPORT_PRIOR_PINS;newpins=g.STATIC_REUSE_NEXT_PINS;enrolled=OLD;enrolled_pins=oldpins;expected['controllerPins']=oldpins
                proof=database_fixture(expected)
                stack.enter_context(patch.object(g,'static_reuse_successor',return_value=NEW))
            before={**expected,'configSha256':{**expected['configSha256'],str(auth):auth_sha}}
            after={**before,'controller':str(NEW),'controllerPins':newpins,'configSha256':{**before['configSha256'],str(unit):g.h.sha(candidate)}}
            c=Mock();c.snapshot.return_value={'container':('old',1,True,0)};events=[];commands=[];old={'pid':1};temporary={'pid':2};final={'pid':3};sock=Mock();sock.getsockopt.return_value=1;selector_marks=[];selector=Mock(side_effect=lambda *x:selector_marks.append(tuple(events)))
            def replace(path,orig,new,owners):self.assertEqual(path.read_bytes(),orig);path.write_bytes(new)
            for obj,name,kw in [(g.a,'safe_root',{}),(g.a,'rootless',{'return_value':(NS(pw_dir=str(home),pw_uid=123),[])}),(g.owner,'marker',{'return_value':b'independent\n'}),(g.h,'old_controller_pins',{'side_effect':lambda p:oldpins if p==OLD else enrolled_pins if p==enrolled else newpins}),(g.h,'safe_file',{'side_effect':lambda p,*args:NS(st_mode=0o644 if p==enrolled/g.control.CONTROL else 0o600)}),(g.h,'no_publication_mutation_inflight',{}),(g.h,'retained_platform_snapshot',{'side_effect':[after] if split else [before,after]}),(g.h,'replace_exact',{'side_effect':replace}),(g.control,'fresh_grants',{}),(g,'preflight',{'return_value':{'process':old}}),(g,'listener',{'side_effect':lambda *x:contextlib.nullcontext(sock)}),(g,'select_index',{'side_effect':selector}),(g,'probe',{}),(g,'wait_process',{'side_effect':[temporary,final]}),(g,'wait_drain',{'side_effect':RuntimeError('DRAIN_TIMEOUT') if fault else None}),(g,'draining',{'return_value':True}),(g,'same',{}),(g,'command',{'side_effect':lambda *args,**kw:commands.append((len(events),args))})]:stack.enter_context(patch.object(obj,name,**kw))
            if rpc or database or occupied:
                # Same immutable closure owns both the old listener and renewal keys.
                g.h.retained_platform_snapshot.side_effect=[before,after]
                expected=before
                call=lambda:g.switch(c,{'HOSTING_DOMAIN':'zoebuild.site'},expected,NEW,newpins,auth_sha,work,Mock(),lambda phase,value:events.append(phase.removeprefix('occupied-gateway-')),renewal_control=OLD,renewal_control_pins=oldpins,**({'database_rollout':proof} if database else {}))
            elif split:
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
            if rpc or database or occupied:
                self.assertTrue(all(x.args[1]==OLD for x in g.control.fresh_grants.call_args_list));self.assertIsNone(g.h.retained_platform_snapshot.call_args_list[0].kwargs['additional_control']);self.assertEqual(g.h.retained_platform_snapshot.call_args.kwargs['additional_control'],OLD)
            if database:
                self.assertTrue(all(x.kwargs['database_coverage']==proof['databaseCoverage'] for x in g.control.fresh_grants.call_args_list))
                self.assertTrue(all(x.kwargs['database_coverage']==proof['databaseCoverage'] for x in g.h.retained_platform_snapshot.call_args_list))
                self.assertEqual(json.loads((work/'occupied-gateway-transition/journal.json').read_text())['databaseRollout'],proof)
            if split:
                self.assertTrue(all(x.args[1]==enrolled for x in g.control.fresh_grants.call_args_list));self.assertTrue(all(x.args[-1]==enrolled for x in g.h.no_publication_mutation_inflight.call_args_list));self.assertEqual(g.h.retained_platform_snapshot.call_args.kwargs['additional_control'],enrolled)
            stops=[(events[i-1],args[-1]) for i,args in commands if 'stop' in args];self.assertEqual(stops,[('original-stop-intent',g.h.SERVICE),('temporary-stop-intent',g.TEMP_SERVICE)])
            self.assertLess(events.index('temporary-selected'),events.index('original-stop-intent'));self.assertLess(events.index('canonical-selected'),events.index('temporary-stop-intent'))
    def test_occupied_gateway_transaction(self):self.transaction(False,occupied=True)
    def test_occupied_gateway_drain_failure(self):self.transaction(True,occupied=True)
    def test_database_gateway_transaction(self):self.transaction(False,database=True)
    def test_database_gateway_drain_failure(self):self.transaction(True,database=True)
    def test_rpc_gateway_transaction(self):self.transaction(False,rpc=True)
    def test_rpc_gateway_drain_failure(self):self.transaction(True,rpc=True)
    def test_scoped_gateway_transaction(self):self.transaction(False)
    def test_exact_reuseport_intent_resume(self):self.transaction(False,True)
    def test_drain_failure_retains_serving_processes(self):self.transaction(True)
    def test_recovered_split_gateway_transaction(self):self.transaction(False,split=True)
    def test_recovered_split_gateway_drain_failure(self):self.transaction(True,split=True)


class RedirectProtocol(unittest.TestCase):
    @staticmethod
    def pins():
        names={*g.REDIRECT_CLOSURE_DELTA,'controller/production_hosted_control.py'}
        names.update('controller/fixture%d.py'%i for i in range(10))
        old={k:'a'*64 for k in names}
        prior={**old,'controller/production_gateway.py':'b'*64}
        candidate={**old,**{k:'c'*64 for k in g.REDIRECT_CLOSURE_DELTA}}
        return old,prior,candidate

    def test_exact_closure_delta(self):
        old,prior,candidate=self.pins()
        expected={'controllerPins':old,'active':{'p':{'hostname':'fixture'}}}
        self.assertEqual(g.redirect_successor_pins(expected,prior,candidate).parent,P('/opt'))
        for bad in ({**candidate,'controller/fixture0.py':'d'*64},old,{**candidate,'controller/production_gateway.py':old['controller/production_gateway.py']}):
            with self.assertRaisesRegex(RuntimeError,'GATEWAY_REDIRECT_CLOSURE_DELTA'):
                g.redirect_successor_pins(expected,prior,bad)
        with self.assertRaisesRegex(RuntimeError,'GATEWAY_REDIRECT_LEGACY_ROUTE_SCOPE'):
            g.redirect_successor_pins({**expected,'active':{'p':{'domainRedirects':[]}}},prior,candidate)

    def run_transition(self,fail_fresh=False,rpc=False,database=False,occupied=False,hotfix=False,platform=False):
        oldpins,priorpins,newpins=self.pins()
        if occupied:oldpins=priorpins=g.OCCUPIED_PRIOR;newpins=g.OCCUPIED_NEXT
        if platform:oldpins=priorpins=g.ARTIFACT_HOTFIX_NEXT;newpins=g.a.OCCUPIED_PLATFORM_REDIRECT
        if hotfix:oldpins=priorpins=g.OCCUPIED_NEXT;newpins=g.ARTIFACT_HOTFIX_NEXT
        if rpc:oldpins=priorpins=g.a.RPC_TRANSPORT_PRIOR_PINS;newpins=g.a.RPC_TRANSPORT_NEXT_PINS
        if database:oldpins=priorpins=g.a.RPC_TRANSPORT_PRIOR_PINS;newpins=g.STATIC_REUSE_NEXT_PINS
        with tempfile.TemporaryDirectory() as tmp,contextlib.ExitStack() as stack:
            root=P(tmp);home=root/'home';home.mkdir();(home/'.ssh').mkdir()
            auth=home/'.ssh/authorized_keys';old=root/'listener';prior=root/'prior';new=root/'new'
            if rpc or database or occupied or hotfix or platform:prior=old
            for d in {old,prior}:d.mkdir()
            original=(f'restrict,command="/usr/bin/python3 -B {prior}/{g.control.CONTROL} --ssh" ssh-ed25519 oldkey worker\n'
                      f'restrict,command="/usr/bin/python3 -B {prior}/{g.control.CONTROL} --ssh-renewal" ssh-ed25519 newkey renewal\n').encode()
            auth.write_bytes(original);replacement=original.replace(str(prior).encode(),str(new).encode())
            modes={old/g.control.CONTROL:0o600,prior/g.control.CONTROL:0o644}
            expected={'controller':str(old),'controllerPins':oldpins,'active':{'p':{'hostname':'fixture'}},
                      'configSha256':{str(auth):g.h.sha(original)},'containers':{'customer':['id']}}
            if database:proof=database_fixture(expected)
            selected={**expected,'controller':str(new),'controllerPins':newpins,'gatewayProcessSha256':'fixture'}
            after={**selected,'configSha256':{str(auth):g.h.sha(replacement)}}
            active=[False];events=[];calls=[]
            def install(path,files):
                path.mkdir();modes[path/g.control.CONTROL]=0o644
            def mode(path,before,after,pin):
                self.assertEqual(modes[path],before);modes[path]=after;calls.append(('mode',path.parent,after))
            def snapshot(*args,**kwargs):
                if database:self.assertEqual(kwargs['database_coverage'],proof['databaseCoverage'])
                return expected if not active[0] else (selected if auth.read_bytes()==original else after)
            def switch(*args,**kwargs):
                self.assertEqual(auth.read_bytes(),original)
                self.assertEqual(modes[new/g.control.CONTROL],0o600)
                self.assertEqual(kwargs['renewal_control'],prior)
                if database:self.assertEqual(kwargs['database_rollout'],proof)
                active[0]=True;calls.append(('listener',));return {'after':selected}
            def replace(path,before,after,owners):
                self.assertTrue(active[0]);self.assertEqual(path.read_bytes(),before)
                path.write_bytes(after);calls.append(('keys',))
            def fresh(p,path,*args,**kwargs):
                if database:self.assertEqual(kwargs['database_coverage'],proof['databaseCoverage'])
                if path==new:
                    self.assertEqual(modes[prior/g.control.CONTROL],0o600)
                    self.assertIn(('drain',),calls)
                    self.assertGreater(kwargs['after_ms'],0)
                    if fail_fresh:raise RuntimeError('fresh fixture failure')
                calls.append(('fresh',path))
            def rewrite(raw,a,b):return raw.replace(a.encode(),b.encode())
            mocks=[
                (g,'occupied_successor',Mock(return_value=new)),
                (g,'redirect_successor_pins',Mock(return_value=new)),
                (g,'static_reuse_successor',Mock(return_value=new)),
                (g,'rpc_successor_files',Mock(return_value=(new,{},'d'*64))),
                (g.a,'safe_root',Mock()),(g.a,'rootless',Mock(return_value=(NS(pw_uid=1000,pw_dir=str(home)),None))),
                (g.owner,'marker',Mock(return_value=b'independent\n')),
                (g.h,'old_controller_pins',lambda path:{old:oldpins,prior:priorpins,new:newpins}[path]),
                (g.h,'safe_file',lambda path,owners:NS(st_mode=modes.get(path,0o600))),
                (g.h,'retained_platform_snapshot',snapshot),(g.h,'rewrite_control_keys',rewrite),
                (g.h,'bundle_files',Mock(return_value={})),(g.h,'install_controller',install),
                (g.h,'replace_exact',replace),(g.control,'mode_exact',mode),
                (g.control,'old_processes_drained',lambda *_:calls.append(('drain',))),
                (g.control,'fresh_grants',fresh),(g,'switch',switch),
            ]
            for obj,name,value in mocks:stack.enter_context(patch.object(obj,name,value))
            run=lambda:g.switch_redirect_protocol(None,{'HOSTING_UID':1000},expected,prior,priorpins,newpins,
                None if rpc else root/'bundle','d'*64,root,lambda:None,lambda e,d:events.append(e),rpc_transport=rpc,**({'database_rollout':proof} if database else {}))
            if fail_fresh:
                with self.assertRaisesRegex(RuntimeError,'fresh fixture failure'):run()
                self.assertEqual(json.loads((root/'occupied-redirect-protocol/journal.json').read_text())['phase'],'prior-revoked')
                self.assertNotIn('occupied-redirect-protocol-passed',events)
                return
            result=run()
            self.assertEqual(result['after'],after)
            self.assertFalse(result['customer_containers_replaced'])
            self.assertEqual(events[-1],'occupied-redirect-protocol-passed')
            self.assertLess(calls.index(('listener',)),calls.index(('keys',)))
            self.assertLess(calls.index(('keys',)),calls.index(('drain',)))
            self.assertLess(calls.index(('drain',)),calls.index(('fresh',new)))

    def test_static_reuse_exact_scope(self):
        import copy
        # The transition remains bound to the exact archived V13C closure.
        manifest=P(__file__).resolve().parent/'recovery-evidence/CONTROLLER.bcdba81d.sha256'
        actual={name:sha for sha,name in (line.split() for line in manifest.read_text().splitlines() if line.strip())}
        self.assertEqual(g.STATIC_REUSE_NEXT_PINS,actual)
        for prior,path in ((g.a.RPC_TRANSPORT_PRIOR_PINS,'28409c079363235a'),(g.a.RPC_TRANSPORT_NEXT_PINS,'f3274e45073629ca')):
            expected={'controller':'/opt/zoebuild-hosting-'+path,'controllerPins':prior}
            proof=database_fixture(expected)
            with patch.object(g.h,'old_controller_pins',return_value=prior):
                self.assertEqual(str(g.static_reuse_successor(expected,actual,proof)),'/opt/zoebuild-hosting-bcdba81d5c6cee2a')
                for bad in ({**proof,'activationAuthorized':True},{**proof,'routeCoverage':'0'*64},{**proof,'routes':2}):
                    with self.assertRaises(RuntimeError):g.static_reuse_successor(expected,actual,bad)
                with self.assertRaises(RuntimeError):g.static_reuse_successor(expected,{**actual,'controller/production_runtime.py':'0'*64},proof)
                with self.assertRaises(RuntimeError):g.static_reuse_successor({**expected,'controller':str(NEW)},actual,proof)

    def test_occupied_gateway_release(self):
        self.run_transition(occupied=True)
        self.run_transition(fail_fresh=True,occupied=True)
        from renewal_coordinator import controller_path
        manifest=P(__file__).resolve().parent/'recovery-evidence/CONTROLLER.cf8405dd.sha256'
        prior={n:h for h,n in (line.split() for line in manifest.read_text().splitlines())}
        self.assertEqual(prior,g.OCCUPIED_PRIOR)
        expected={'controller':str(controller_path(prior)), 'controllerPins':prior,
                  'configSha256':{str(g.h.POLICY):'c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb'},
                  'containers':{'test':[]}}
        database_fixture(expected)
        with self.assertRaises(RuntimeError):g.occupied_successor(expected,g.OCCUPIED_NEXT)
        with patch.object(g,'OCCUPIED_ROUTES',g.owner.route_coverage(expected['active'])):
            self.assertEqual(g.occupied_successor(expected,g.OCCUPIED_NEXT),controller_path(g.OCCUPIED_NEXT))
            for key in prior:
                with self.assertRaises(RuntimeError):g.occupied_successor(expected,{**g.OCCUPIED_NEXT,key:'0'*64})
            for field in ('containers','controllerPins','controller'):
                with self.assertRaises(RuntimeError):g.occupied_successor({**expected,field:{}},g.OCCUPIED_NEXT)

    def test_platform_redirect_only_from_exact_hotfix(self):
        self.run_transition(platform=True)
        self.run_transition(fail_fresh=True,platform=True)
        from renewal_coordinator import controller_path
        prior=g.ARTIFACT_HOTFIX_NEXT
        pins=g.a.OCCUPIED_PLATFORM_REDIRECT
        self.assertEqual([k for k in pins if pins[k]!=prior[k]],['controller/production_gateway.py'])
        expected={'controller':str(controller_path(prior)), 'controllerPins':prior,
                  'configSha256':{str(g.h.POLICY):'c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb'},
                  'containers':{'test':[]}}
        database_fixture(expected)
        with patch.object(g,'OCCUPIED_PLATFORM_REDIRECT_ROUTES',g.owner.route_coverage(expected['active'])):
            self.assertEqual(g.occupied_successor(expected,pins),controller_path(pins))
            for other in (g.a.MULTI_DOMAIN_NEXT,g.a.PLATFORM_REDIRECT_NEXT,g.a.BRANDING_PRESENTATION_NEXT):
                with self.assertRaises(RuntimeError):g.occupied_successor(expected,other)
            with self.assertRaises(RuntimeError):g.occupied_successor({**expected,'controllerPins':g.OCCUPIED_NEXT},pins)

    def test_reviewed_platform_redirect_coverage_preserves_exact_deployment(self):
        from renewal_coordinator import controller_path
        from copy import deepcopy
        prior=g.ARTIFACT_HOTFIX_NEXT
        pins=g.a.OCCUPIED_PLATFORM_REDIRECT
        key='cmxy6c0jl00010xpblpuxrvo3'
        route={'activatedAt':'2026-12-25T11:32:11.513949+00:00',
               'artifactHash':'e8c4da5bb0f37aaed8828b9e0dbe8263048fb71ec3fcfae3b16dec52974aeccb',
               'customHostnames':['myriamdumornee.com','www.myriamdumornee.com'],
               'deploymentId':'hosted-53fa6f6ec9e051fbeba2d93e60787dc5dc8d57e9160a361ad8abe8332e0b4e37',
               'domainRedirects':[['myriam-du-mornee.sites.zoebuild.test','myriamdumornee.com','project'],
                                  ['www.myriamdumornee.com','myriamdumornee.com','project']],
               'fence':'2','hostname':'myriam-du-mornee.sites.zoebuild.test',
               'objectSha256':'df91da76ec5f05b5009b37a2a954908e3ee3c3604d4c6ac569c3570c98c3f484',
               'operationId':'730b39f8-75de-4ee6-9bfc-4136924e231c','redirectCustomHostname':None,'sourceVersion':16}
        expected={'controller':str(controller_path(prior)), 'controllerPins':prior,
                  'configSha256':{str(g.h.POLICY):'c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb'},
                  'containers':{'fixture':[]},'active':{key:route}}
        self.assertEqual(g.owner.route_coverage(expected['active']),g.OCCUPIED_PLATFORM_REDIRECT_ROUTES)
        self.assertEqual(g.occupied_successor(expected,pins),controller_path(pins))
        self.assertEqual(g.occupied_route_coverage(g.OCCUPIED_NEXT),g.OCCUPIED_ROUTES)
        self.assertEqual(g.occupied_route_coverage(g.ARTIFACT_HOTFIX_NEXT),g.OCCUPIED_ROUTES)
        for field,value in [('sourceVersion',17),('fence','3'),('artifactHash','a'*64),
                            ('domainRedirects',route['domainRedirects'][1:])]:
            changed=deepcopy(expected);changed['active'][key][field]=value
            with self.assertRaisesRegex(RuntimeError,'OCCUPIED_RELEASE_DRIFT'):
                g.occupied_successor(changed,pins)
        with patch.object(g.owner,'route_coverage',return_value=g.OCCUPIED_ROUTES):
            with self.assertRaisesRegex(RuntimeError,'OCCUPIED_RELEASE_DRIFT'):
                g.occupied_successor(expected,pins)

    def test_artifact_hotfix_exact_successor(self):
        self.run_transition(hotfix=True)
        self.run_transition(fail_fresh=True,hotfix=True)
        from renewal_coordinator import controller_path
        expected={'controller':str(controller_path(g.OCCUPIED_NEXT)),
                  'controllerPins':g.OCCUPIED_NEXT,
                  'configSha256':{str(g.h.POLICY):'c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb'},
                  'containers':{'test':[]}}
        database_fixture(expected)
        with patch.object(g,'OCCUPIED_ROUTES',g.owner.route_coverage(expected['active'])):
            self.assertEqual(g.occupied_successor(expected,g.ARTIFACT_HOTFIX_NEXT),controller_path(g.ARTIFACT_HOTFIX_NEXT))
            with self.assertRaisesRegex(RuntimeError,'OCCUPIED_RELEASE_DRIFT'):
                g.occupied_successor({**expected,'controllerPins':g.OCCUPIED_PRIOR},g.ARTIFACT_HOTFIX_NEXT)
            with self.assertRaisesRegex(RuntimeError,'OCCUPIED_RELEASE_DRIFT'):
                g.occupied_successor(expected,{**g.ARTIFACT_HOTFIX_NEXT,'controller/production_runtime.py':'0'*64})
            with self.assertRaisesRegex(RuntimeError,'OCCUPIED_RELEASE_DRIFT'):
                g.occupied_successor(expected,g.OCCUPIED_NEXT)

    def test_artifact_hotfix_candidate_probe_is_mandatory(self):
        compile(g.ARTIFACT_HOTFIX_PROBE,'<hotfix-probe>','exec')
        publisher=NS(pw_name='fixture',pw_dir='/home/fixture',pw_uid=123)
        files={'production_runtime.py':b'fixture'};expected={'active':{'test':{}}}
        result=NS(returncode=0,stdout=b'{"files":75,"assetChecks":6,"mediaChecks":4}')
        with patch.object(g.subprocess,'run',return_value=result):
            self.assertEqual(g.verify_artifact_hotfix_candidate(publisher,files,expected)['files'],75)
        for result,code in [(NS(returncode=1,stdout=b'{"failure":"HOSTING_RETAINED_ARTIFACT_DIGEST"}'),'HOSTING_RETAINED_ARTIFACT_DIGEST'),
                            (NS(returncode=0,stdout=b'{"files":75,"assetChecks":1,"mediaChecks":0}'),'HOTFIX_CANDIDATE_PROBE_INCOMPLETE')]:
            with patch.object(g.subprocess,'run',return_value=result),self.assertRaisesRegex(RuntimeError,code):
                g.verify_artifact_hotfix_candidate(publisher,files,expected)

    def test_artifact_hotfix_probe_uses_public_origin_and_reports_safe_failure(self):
        import hashlib,importlib.util,io
        source=P(__file__).resolve().parents[2]/'publish-control'
        spec=importlib.util.spec_from_file_location('hotfix_http_fixture',source/'hosted_application_http.py')
        app=importlib.util.module_from_spec(spec);spec.loader.exec_module(app)
        project='fixture';host='fixture.sites.zoebuild.test';canonical='https://fixture.zoebuild.site'
        custom='https://example.com';cfg={'publicDomain':'zoebuild.site','projects':{project:{}}}
        grant={'objectSha256':'a'*64,'artifactHash':'b'*64,'fence':'1','sourceVersion':1,'customHostnames':['example.com']}
        expected={project:{**grant,'hostname':host}}
        files={f'client/assets/a.{ext}':b'x'*64 for ext in ('js','css')}
        for ext in ('m4a','pdf'):
            raw=ext.encode()*32;files['client/media/'+hashlib.sha256(raw).hexdigest()[:24]+'.'+ext]=raw
        mime={'js':'text/javascript','css':'text/css','m4a':'audio/mp4','pdf':'application/pdf'}
        seen=[]
        class Asset:
            def __init__(self,frame):self.frame=frame
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def authorized(self,*args):return True
            def send(self,sink,method,headers,check):
                check();raw=files['client'+self.frame['path']]
                sink.send_response(206);sink.send_header('Content-Type',mime[self.frame['path'].rsplit('.',1)[1]])
                sink.send_header('Content-Range',f'bytes 0-31/{len(raw)}');sink.wfile.write(raw[:32])
        def asset_fetch(h,p,frame,before):
            if frame['origin'] not in (canonical,custom):raise PermissionError('private path must not escape')
            seen.append(frame['origin']);return Asset(frame)
        routes=NS(guard=lambda *args:'stable',lookup=lambda h:project,selected=lambda *args:(cfg,P('/fixture'),grant),asset_fetch=asset_fetch)
        runtime=NS(guard=lambda:(cfg,NS(pw_dir='/fixture',pw_uid=1)),private_dir=lambda p:p,retained_artifact_files=lambda *args:files,read_config=lambda:cfg)
        gateway=NS(Routes=lambda *args:routes,app_http=app,asset_path=lambda f:('client'+f['path'],None,mime[f['path'].rsplit('.',1)[1]]))
        http=NS(Capacity=lambda n:None,Policy=NS(wait=8))
        modules={'production_gateway':gateway,'production_runtime':runtime,'publication_http':http}
        def probe():
            out=io.StringIO()
            with patch.dict(sys.modules,modules),patch.object(sys,'path',list(sys.path)),patch.object(sys,'argv',['probe',str(source),json.dumps(expected)]),contextlib.redirect_stdout(out):
                try:exec(compile(g.ARTIFACT_HOTFIX_PROBE,'<string>','exec'),{})
                except SystemExit as exc:self.assertEqual(exc.code,1)
            return json.loads(out.getvalue())
        self.assertEqual(probe(),{'files':4,'assetChecks':8,'mediaChecks':4})
        self.assertEqual(seen.count(canonical),4);self.assertEqual(seen.count(custom),4)
        def fail(*args):raise PermissionError('secret /customer/path')
        routes.asset_fetch=fail
        proof=probe();self.assertEqual(proof['stage'],'asset-open');self.assertEqual(proof['exception'],'PermissionError')
        self.assertNotIn('secret',json.dumps(proof));self.assertNotIn('/customer/path',json.dumps(proof))

    def test_v154_exact_observed_predecessor_and_candidate(self):
        manifest=P(__file__).resolve().parent.parent/'CONTROLLER.sha256'
        pins={n:h for h,n in (line.split() for line in manifest.read_text().splitlines())}
        self.assertEqual(pins,g.a.MULTI_DOMAIN_NEXT)
        self.assertEqual({k for k in pins if pins[k]!=g.ARTIFACT_HOTFIX_NEXT[k]}, {'controller/publication_http.py','controller/production_gateway.py','controller/production_route_grants.py'})
        self.assertIsNone(g.occupied_predecessor(pins), 'Presentation candidate must not grant activation authority')
        pins=g.ARTIFACT_HOTFIX_NEXT
        self.assertEqual({k for k in pins if pins[k]!=g.OCCUPIED_NEXT[k]},
                         {'controller/production_runtime.py','controller/publication_http.py'})
        pins=g.OCCUPIED_NEXT
        self.assertEqual({k for k in pins if pins[k]!=g.a.V154_CONTROLLER_PINS[k]},
                         {'controller/production_gateway.py','controller/publication_http.py'})
        pins=g.a.V154_CONTROLLER_PINS
        prior=g.a.RPC_TRANSPORT_PRIOR_PINS
        self.assertEqual({k for k in prior if prior[k]!=pins[k]}, {'controller/dependency_transfer.py','controller/hosted_application_http.py','controller/production_database_runtime.py','controller/production_hosted_control.py','controller/production_runtime.py','controller/publication_runtime.py','controller/publication_state.py'})
        expected={'controller':'/opt/zoebuild-hosting-28409c079363235a','controllerPins':prior}
        proof=database_fixture(expected)
        with patch.object(g.h,'old_controller_pins',return_value=prior):
            self.assertEqual(str(g.static_reuse_successor(expected,pins,proof)),'/opt/zoebuild-hosting-50a6f06ea22b5c44')
            for bad in (None,{**proof,'activationAuthorized':True},{**proof,'routeCoverage':'0'*64}):
                with self.assertRaises(RuntimeError):g.static_reuse_successor(expected,pins,bad)
            for key in pins:
                with self.assertRaises(RuntimeError):g.static_reuse_successor(expected,{**pins,key:'0'*64},proof)
            with self.assertRaises(RuntimeError):g.static_reuse_successor({**expected,'controllerPins':g.a.RPC_TRANSPORT_NEXT_PINS},pins,proof)

    def test_database_listener_before_keys_and_fresh_after_revocation(self):self.run_transition(database=True)
    def test_database_unknown_coverage_never_commits(self):self.run_transition(True,database=True)
    def test_rpc_listener_before_keys_and_fresh_after_revocation(self):self.run_transition(rpc=True)
    def test_rpc_unknown_coverage_never_commits(self):self.run_transition(True,rpc=True)
    def test_listener_before_keys_and_fresh_after_revocation(self):self.run_transition()
    def test_unknown_final_coverage_never_commits(self):self.run_transition(True)

class RpcTransportPolicy(unittest.TestCase):
    def test_source_bytes_match_reviewed_transport_patch(self):
        path=P(__file__).resolve().parents[2]/'publish-control/hosted_application_http.py'
        new=path.read_bytes()
        if g.h.sha(new)==g.a.RPC_TRANSPORT_PRIOR_PINS['controller/hosted_application_http.py']:
            old=new
            new=g.rpc_transport_bytes(old)
        else:
            self.assertEqual(g.h.sha(new),g.a.RPC_TRANSPORT_NEXT_PINS['controller/hosted_application_http.py'])
            old=new
            for before,after in reversed(g.RPC_TRANSPORT_CHANGES):
                self.assertEqual(old.count(after),1)
                old=old.replace(after,before)
        self.assertEqual(g.rpc_transport_bytes(old),new)
        with self.assertRaisesRegex(RuntimeError,'RPC_TRANSPORT_PRIOR_HASH'):g.rpc_transport_bytes(old+b'\n')
        self.assertEqual({k for k,v in g.a.RPC_TRANSPORT_PRIOR_PINS.items() if v!=g.a.RPC_TRANSPORT_NEXT_PINS[k]}, {'controller/hosted_application_http.py'})
        import renewal_coordinator as r
        self.assertEqual(str(r.controller_path(g.a.RPC_TRANSPORT_PRIOR_PINS)),'/opt/zoebuild-hosting-28409c079363235a')
        self.assertEqual(str(r.controller_path(g.a.RPC_TRANSPORT_NEXT_PINS)),'/opt/zoebuild-hosting-f3274e45073629ca')

    def test_coordinated_transition_and_future_retention(self):
        import copy,release_prepare as p,release_automation as auto,release_automation_test as fixtures
        prior=fixtures.prior_policy()
        del prior['redirect_transition']
        r=prior['hosted_renewal']
        old=g.a.RPC_TRANSPORT_PRIOR_PINS.copy()
        candidate={**old,**{k:'a'*64 for k in g.REDIRECT_CLOSURE_DELTA}}
        predecessor={**candidate,**{k:'b'*64 for k in (*g.REDIRECT_CLOSURE_DELTA,'controller/production_hosted_control.py')}}
        r['compatibility'].update(candidate=candidate,predecessor=predecessor)
        r['retained_redirect_controller_pins']=old
        images=fixtures.fixture()['images']
        current=auto.coordinated_policy(prior,images,fixtures.shared(images))
        self.assertIs(current['rpc_transport_transition'],True)
        self.assertEqual(current['hosted_renewal']['retained_redirect_controller_pins'],old)
        self.assertEqual(g.a.runtime_environment(current,'zoebuild-generation-worker'),g.a.runtime_environment({k:v for k,v in current.items() if k!='rpc_transport_transition'},'zoebuild-generation-worker'))
        future=p.application_policy(current)
        self.assertNotIn('rpc_transport_transition',future)
        self.assertEqual(future['hosted_renewal']['retained_redirect_controller_pins'],g.a.RPC_TRANSPORT_NEXT_PINS)
        self.assertNotIn('rpc_transport_transition',auto.coordinated_policy(current,images,fixtures.shared(images)))
        wrong=copy.deepcopy(current)
        wrong['hosted_renewal']['retained_redirect_controller_pins']['controller/publication_http.py']='f'*64
        with self.assertRaisesRegex(RuntimeError,'RPC_TRANSPORT_RELEASE_SCOPE'):g.a.runtime_policy(wrong)

    def test_v154_retained_policy_exact_pin(self):
        import copy,release_automation_test as fixtures
        prior=fixtures.prior_policy();del prior['redirect_transition']
        renewal=prior['hosted_renewal']
        candidate={**g.a.RPC_TRANSPORT_PRIOR_PINS,**{k:'a'*64 for k in g.REDIRECT_CLOSURE_DELTA}}
        predecessor={**candidate,**{k:'b'*64 for k in (*g.REDIRECT_CLOSURE_DELTA,'controller/production_hosted_control.py')}}
        renewal['compatibility'].update(candidate=candidate,predecessor=predecessor)
        renewal['retained_redirect_controller_pins']=g.a.V154_CONTROLLER_PINS.copy()
        g.a.runtime_policy(prior)
        for name in g.a.V154_CONTROLLER_PINS:
            wrong=copy.deepcopy(prior);wrong['hosted_renewal']['retained_redirect_controller_pins'][name]='0'*64
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_RETAINED_REDIRECT_CLOSURE'):g.a.runtime_policy(wrong)

    def test_static_reuse_retained_policy_requires_exact_reviewed_closure(self):
        import copy,release_prepare as p,release_automation as auto,release_automation_test as fixtures
        prior=fixtures.prior_policy();del prior['redirect_transition']
        renewal=prior['hosted_renewal']
        candidate={**g.a.RPC_TRANSPORT_PRIOR_PINS,**{k:'a'*64 for k in g.REDIRECT_CLOSURE_DELTA}}
        predecessor={**candidate,**{k:'b'*64 for k in (*g.REDIRECT_CLOSURE_DELTA,'controller/production_hosted_control.py')}}
        renewal['compatibility'].update(candidate=candidate,predecessor=predecessor)
        renewal['retained_redirect_controller_pins']=g.a.STATIC_REUSE_NEXT_PINS.copy()
        g.a.runtime_policy(prior)
        future=p.application_policy(prior)
        self.assertEqual(future['hosted_renewal']['retained_redirect_controller_pins'],g.a.STATIC_REUSE_NEXT_PINS)
        images=fixtures.fixture()['images']
        current=auto.coordinated_policy(prior,images,fixtures.shared(images))
        self.assertNotIn('rpc_transport_transition',current)
        self.assertEqual(current['hosted_renewal']['retained_redirect_controller_pins'],g.a.STATIC_REUSE_NEXT_PINS)
        for name in g.a.STATIC_REUSE_NEXT_PINS:
            wrong=copy.deepcopy(prior)
            wrong['hosted_renewal']['retained_redirect_controller_pins'][name]='0'*64
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_RETAINED_REDIRECT_CLOSURE'):g.a.runtime_policy(wrong)
        wrong=copy.deepcopy(prior)
        for name in ('candidate','predecessor'):
            wrong['hosted_renewal']['compatibility'][name]['controller/dependency_transfer.py']='e'*64
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_RETAINED_REDIRECT_CLOSURE'):g.a.runtime_policy(wrong)


if __name__=='__main__':unittest.main(verbosity=2)
