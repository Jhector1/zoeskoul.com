"""Transport and orchestration fixtures; no remote host access."""
import socket,threading,time,tempfile,unittest
from pathlib import Path
from unittest.mock import patch,Mock
import renewal_coordinator as r
from renewal_control_transition_test import PUBLIC

class Coordinator(unittest.TestCase):
    def test_two_host_database_rollout_proof(self):
        from types import SimpleNamespace
        import copy
        ids=['project-a','project-b']
        base={'operationId':'operation-a','deploymentId':'deployment-a','fence':'1','sourceVersion':1,
              'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture-token','hostname':'a.sites.zoebuild.test'}
        routes={ids[0]:base,ids[1]:{**base,'hostname':'b.sites.zoebuild.test'}}
        pin='c'*64
        plan={'version':2,'oldConfig':{'projects':{ids[0]:{'databaseRequired':False},ids[1]:{'databaseRequired':True}}},
              'databaseCoverage':{'projects':[ids[1]],'sha256':pin}}
        snapshot={'active':routes,'controller':'/opt/fixture','controllerPins':{'fixture':'d'*64}}
        container={'id':'e'*64,'image_id':'sha256:'+'f'*64,'started_at':'fixture','restart_count':0}
        coverage=r.owner.route_coverage(routes,database_projects=[ids[1]])
        response={'schema':1,'container':container,'mode':'active','routes':2,'coverage_sha256':coverage,
                  'database_count':1,'database_coverage_sha256':pin}
        now=time.time_ns()//1000000
        window={'issuedAtMs':now-100,'expiresAtMs':now+9900}
        grant={'count':1,'sha256':pin,'times':{ids[1]:window}}
        with patch.object(r.a,'rootless',return_value=(SimpleNamespace(pw_uid=1000),None)),patch.object(r.hosting,'old_controller_pins',return_value=snapshot['controllerPins']),patch.object(r.owner,'marker',return_value=b'independent\n') as marker,patch.object(r.control,'database_grant_proof',return_value=grant) as grant_proof,patch.object(r.control,'grant_times',return_value={pid:dict(window) for pid in ids}) as route_proof:
            probe=Mock(return_value=response)
            run=lambda:r.database_rollout_renewal_proof(None,{'HOSTING_UID':1000},plan,snapshot,container,probe)
            self.assertEqual(run(),{'owner':'independent','projects':[ids[1]],'sha256':pin,'webCoverageVerified':True})
            probe.assert_called_once_with(2,coverage,1,pin)
            self.assertEqual(grant_proof.call_count,2)
            self.assertEqual(route_proof.call_count,2)
            route_proof.assert_called_with(unittest.mock.ANY,Path(snapshot['controller']),routes,database_projects=[ids[1]])
            marker.return_value=b'worker\n'
            with self.assertRaisesRegex(RuntimeError,'DATABASE_OWNER'):run()
            marker.return_value=b'independent\n'
            grant_proof.return_value={**grant,'sha256':'1'*64}
            with self.assertRaisesRegex(RuntimeError,'DATABASE_BINDING'):run()
            grant_proof.return_value=grant
            probe.return_value={**response,'database_coverage_sha256':'2'*64}
            with self.assertRaisesRegex(RuntimeError,'DATABASE_COVERAGE'):run()
            probe.return_value=response
            stale=copy.deepcopy(grant);stale['times'][ids[1]]['issuedAtMs']-=1;stale['times'][ids[1]]['expiresAtMs']-=1
            grant_proof.side_effect=[grant,stale]
            with self.assertRaisesRegex(RuntimeError,'DATABASE_BINDING'):run()
            grant_proof.side_effect=None
            route_proof.return_value={**{pid:dict(window) for pid in ids},ids[0]:{'issuedAtMs':now-10000,'expiresAtMs':now}}
            with self.assertRaisesRegex(RuntimeError,'GRANT_WINDOW'):run()
            route_proof.return_value={pid:dict(window) for pid in ids}
            route_proof.side_effect=[{pid:dict(window) for pid in ids},
                {ids[0]:{'issuedAtMs':window['issuedAtMs']-1,'expiresAtMs':window['expiresAtMs']-1},ids[1]:dict(window)}]
            with self.assertRaisesRegex(RuntimeError,'DATABASE_BINDING'):run()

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
    def test_retained_guard_capture_and_exact_proof(self):
        coverage='b'*64;identity={'id':'fixture'};expected={'project':{}};cfg={'app':'fixture-image','release':'fixture-release'};m={'PLATFORM_SYSTEM_ID':'123'};env={'nonsecret':'fixture'};proof={'schema':1,'container':identity,'mode':'active','routes':1,'coverage_sha256':coverage};handoff={'owner':'independent','coverage':coverage,'container':identity,'gateway_replaced':False}
        with patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r,'worker_identity',return_value={'worker':1}),patch.object(r.web,'original_worker',return_value={'old':1}) as original,patch.object(r.enrollment,'env_from_worker',return_value=env),patch.object(r.web,'retained_probe',return_value=proof) as probe:
            guard=r.retained_web_guard(m,cfg,{},expected,handoff);self.assertTrue(guard());original.assert_called_once();self.assertEqual(probe.call_count,2)
            self.assertEqual(probe.call_args.args,('fixture-image','fixture-release',env,identity,1,coverage))
            with self.assertRaisesRegex(RuntimeError,'HANDOFF'):r.retained_web_guard(m,cfg,{},expected,{**handoff,'coverage':'c'*64})
            # Force deterministic deadline expiration without waiting or
            # permitting a mismatched identity to count as an acknowledgement.
            probe.return_value={**proof,'container':{'id':'different'}}
            with patch.object(r.time,'monotonic',side_effect=[0,0,7]):
                with self.assertRaisesRegex(RuntimeError,'COVERAGE_LOST'):guard()
    def test_retained_recovery_guard_uses_exact_stopped_worker(self):
        coverage='b'*64;container={'id':'fixture'};worker={'id':'c'*64,'image_id':'sha256:'+'d'*64,'started_at':'start','restart_count':0};expected={'project':{}};cfg={'app':'fixture-image','release':'fixture-release'};m={'PLATFORM_SYSTEM_ID':'123'};env={'nonsecret':'fixture'};proof={'schema':1,'container':container,'mode':'active','routes':1,'coverage_sha256':coverage};handoff={'owner':'independent','coverage':coverage,'container':container,'gateway_replaced':False};row={'State':{'Running':False}}
        with patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r,'worker_identity',return_value=worker),patch.object(r.enrollment,'inspect',return_value=row) as inspect,patch.object(r.web,'identity',return_value=worker),patch.object(r.enrollment,'env_from_retained_worker',return_value=env) as recovered,patch.object(r.web,'original_worker') as live_worker,patch.object(r.web,'retained_probe',return_value=proof) as probe:
            guard=r.retained_web_recovery_guard(m,cfg,{},expected,handoff);self.assertTrue(guard());inspect.assert_called_once_with('container',r.enrollment.WORKER);recovered.assert_called_once_with(row,'123');live_worker.assert_not_called();self.assertEqual(probe.call_count,2)
            with self.assertRaisesRegex(RuntimeError,'WORKER_DRIFT'):
                with patch.object(r.web,'identity',return_value={**worker,'restart_count':1}):r.retained_web_recovery_guard(m,cfg,{},expected,handoff)
    def test_paired_handoff_requires_worker_before_replacement_and_new_owner_after(self):
        from types import SimpleNamespace
        cfg={'runtime_policy':{'hosted_renewal':{'paired_domains':True}}};m={'HOSTING_UID':123}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'};doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected}}
        coverage=r.owner.route_coverage(routes);q=r.initial_request({'release':'fixture'},'a'*64,PUBLIC,coverage,1,'paired-upgrade')
        for failed in (False,True):
            events=[];mode='independent';old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'};replacement=False
            def ask(action,data=None,timeout=30):
                nonlocal replacement
                if action in ('fenced','worker'):return True
                if action=='worker-protocol':return data=={'owner':mode}
                if action=='paired-standby':
                    self.assertEqual(mode,'worker');events.append('replace')
                    if failed:raise RuntimeError('fixture replacement unknown')
                    replacement=True;return {'schema':1,'container':new,'mode':'standby','routes':None,'coverage_sha256':None}
                self.assertEqual(action,'active');self.assertEqual(mode,'independent');return {'schema':1,'container':new if replacement else old,'mode':'active','routes':1,'coverage_sha256':coverage}
            def switch(p,code,expected,before,after,guard,prove,record,prove_restored=None):
                nonlocal mode
                self.assertEqual(mode,before.decode().strip());guard();mode=after.decode().strip();events.append(mode);prove(time.monotonic()+3)
            server=Mock();server.ask.side_effect=ask
            with patch.object(r,'settings',return_value={'fixture':True}),patch.object(r,'retained_gateway_pins',return_value={'fixture':True}),patch.object(r,'retained_gateway_control',return_value=Path(expected['controller'])),patch.object(r,'candidate_control',return_value=Path('/reviewed/control')),patch.object(r,'existing_infra'),patch.object(r.a,'rootless',return_value=(SimpleNamespace(pw_uid=123),[])),patch.object(r.owner,'switch_existing_owner',side_effect=switch):
                invoke=lambda:r.infra_handoff(Path('/fixture'),m,cfg,doc,q,server,lambda:None,lambda *args:None,lambda proof:events.append(proof['phase']))
                if failed:
                    with self.assertRaisesRegex(RuntimeError,'replacement unknown'):invoke()
                    self.assertEqual(events,['worker','replace']);server.finish.assert_not_called()
                else:
                    self.assertEqual(invoke()['phase'],'independent-proved');self.assertEqual(events,['worker','replace','independent','independent-proved']);self.assertEqual(server.finish.call_args.args[0]['container'],new)
        with self.assertRaisesRegex(RuntimeError,'EXISTING_CUSTOM_ROUTES'):
            r.canonical_routes({'project':{**identity,'customHostnames':['example.net'],'redirectCustomHostname':None}})
        with self.assertRaisesRegex(RuntimeError,'RETAINED_ONLY'):
            r.infra_mode(cfg,{'evidence':{'renewal_retained_infra':False}},q)

    def test_canonical_refresh_requires_worker_before_replacement_and_new_owner_after(self):
        from types import SimpleNamespace
        cfg={'runtime_policy':{'hosted_renewal':{'refresh_service':True}}};m={'HOSTING_UID':123}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'};doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected}}
        coverage=r.owner.route_coverage(routes);q=r.initial_request({'release':'fixture'},'a'*64,PUBLIC,coverage,1,'canonical-refresh')
        for failed in (False,True):
            events=[];mode='independent';old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'};replacement=False
            def ask(action,data=None,timeout=30):
                nonlocal replacement
                if action in ('fenced','worker'):return True
                if action=='worker-protocol':return data=={'owner':mode}
                if action=='paired-standby':
                    self.assertEqual(mode,'worker');events.append('replace')
                    if failed:raise RuntimeError('fixture replacement unknown')
                    replacement=True;return {'schema':1,'container':new,'mode':'standby','routes':None,'coverage_sha256':None}
                self.assertEqual(action,'active');self.assertEqual(mode,'independent');return {'schema':1,'container':new if replacement else old,'mode':'active','routes':1,'coverage_sha256':coverage}
            def switch(p,code,expected,before,after,guard,prove,record,prove_restored=None):
                nonlocal mode
                self.assertEqual(mode,before.decode().strip());guard();mode=after.decode().strip();events.append(mode);prove(time.monotonic()+3)
            server=Mock();server.ask.side_effect=ask
            with patch.object(r,'settings',return_value={'fixture':True}),patch.object(r,'retained_gateway_pins',return_value={'fixture':True}),patch.object(r,'retained_gateway_control',return_value=Path(expected['controller'])),patch.object(r,'candidate_control',return_value=Path('/reviewed/control')),patch.object(r,'existing_infra'),patch.object(r.a,'rootless',return_value=(SimpleNamespace(pw_uid=123),[])),patch.object(r.owner,'switch_existing_owner',side_effect=switch):
                invoke=lambda:r.infra_handoff(Path('/fixture'),m,cfg,doc,q,server,lambda:None,lambda *args:None,lambda proof:events.append(proof['phase']))
                if failed:
                    with self.assertRaisesRegex(RuntimeError,'replacement unknown'):invoke()
                    self.assertEqual(events,['worker','replace']);server.finish.assert_not_called()
                else:
                    self.assertEqual(invoke()['phase'],'independent-proved');self.assertEqual(events,['worker','replace','independent','independent-proved']);self.assertEqual(server.finish.call_args.args[0]['container'],new)
        with self.assertRaisesRegex(RuntimeError,'EXISTING_CUSTOM_ROUTES'):
            r.canonical_routes({'project':{**identity,'customHostnames':['example.net'],'redirectCustomHostname':None}})
        with self.assertRaisesRegex(RuntimeError,'RETAINED_ONLY'):
            r.infra_mode(cfg,{'evidence':{'renewal_retained_infra':False}},q)

    def test_paired_refresh_retains_aliases_requires_worker_before_replacement_and_new_owner_after(self):
        from types import SimpleNamespace
        cfg={'runtime_policy':{'hosted_renewal':{'refresh_service':True,'paired_domains':True}}};m={'HOSTING_UID':123}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test','customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'};doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected}}
        coverage=r.owner.route_coverage(routes);q=r.initial_request({'release':'fixture'},'a'*64,PUBLIC,coverage,1,'paired-refresh')
        for failed in (False,True):
            events=[];mode='independent';old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'};replacement=False
            def ask(action,data=None,timeout=30):
                nonlocal replacement
                if action in ('fenced','worker'):return True
                if action=='worker-protocol':return data=={'owner':mode}
                if action=='paired-standby':
                    self.assertEqual(mode,'worker');events.append('replace')
                    if failed:raise RuntimeError('fixture replacement unknown')
                    replacement=True;return {'schema':1,'container':new,'mode':'standby','routes':None,'coverage_sha256':None}
                self.assertEqual(action,'active');self.assertEqual(mode,'independent');return {'schema':1,'container':new if replacement else old,'mode':'active','routes':1,'coverage_sha256':coverage}
            def switch(p,code,expected,before,after,guard,prove,record,prove_restored=None):
                nonlocal mode
                self.assertEqual(mode,before.decode().strip());guard();mode=after.decode().strip();events.append(mode);prove(time.monotonic()+3)
            server=Mock();server.ask.side_effect=ask
            with patch.object(r,'settings',return_value={'fixture':True}),patch.object(r,'retained_gateway_pins',return_value={'fixture':True}),patch.object(r,'retained_gateway_control',return_value=Path(expected['controller'])),patch.object(r,'candidate_control',return_value=Path('/reviewed/control')),patch.object(r,'existing_infra'),patch.object(r.a,'rootless',return_value=(SimpleNamespace(pw_uid=123),[])),patch.object(r.owner,'switch_existing_owner',side_effect=switch):
                invoke=lambda:r.infra_handoff(Path('/fixture'),m,cfg,doc,q,server,lambda:None,lambda *args:None,lambda proof:events.append(proof['phase']))
                if failed:
                    with self.assertRaisesRegex(RuntimeError,'replacement unknown'):invoke()
                    self.assertEqual(events,['worker','replace']);server.finish.assert_not_called()
                else:
                    self.assertEqual(invoke()['phase'],'independent-proved');self.assertEqual(events,['worker','replace','independent','independent-proved']);self.assertEqual(server.finish.call_args.args[0]['container'],new)
        with self.assertRaisesRegex(RuntimeError,'EXISTING_CUSTOM_ROUTES'):
            r.canonical_routes({'project':{**identity,'customHostnames':['example.net'],'redirectCustomHostname':None}})
        with self.assertRaisesRegex(RuntimeError,'RETAINED_ONLY'):
            r.infra_mode(cfg,{'evidence':{'renewal_retained_infra':False}},q)

    def test_redirect_gateway_precedes_owner_and_acl_replacement(self):
        from types import SimpleNamespace
        from contextlib import ExitStack
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test','customHostnames':['example.net'],'redirectCustomHostname':None}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'}
        doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected,'redirect_gateway_preflight':{}}}
        coverage=r.owner.route_coverage(routes);q=r.initial_request({'release':'fixture'},'a'*64,PUBLIC,coverage,1,'redirect-refresh')
        old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'}
        policy={'compatibility':{'candidate':{}}};plan={'controller_pins':{},'bundle_sha256':'c'*64}
        for fail in ('gateway','replacement',None):
            events=[];mode='independent';replacement=False
            def ask(action,data=None,timeout=30):
                nonlocal replacement
                if action in ('fenced','worker'):return True
                if action=='worker-protocol':return data=={'owner':mode}
                if action=='paired-standby':
                    self.assertEqual(mode,'worker');events.append('acl-and-replacement')
                    if fail=='replacement':raise RuntimeError('fixture replacement')
                    replacement=True
                    return {'schema':1,'container':new,'mode':'standby','routes':None,'coverage_sha256':None}
                return {'schema':1,'container':new if replacement else old,'mode':'active','routes':1,'coverage_sha256':coverage}
            def gateway(*args):
                events.append('gateway')
                self.assertEqual(mode,'independent')
                if fail=='gateway':raise RuntimeError('fixture gateway')
                return {'receipt':True}
            def switch(p,code,active,before,after,guard,prove,record,prove_restored=None):
                nonlocal mode
                self.assertEqual(code,Path('/reviewed/redirect'));self.assertEqual(mode,before.decode().strip());guard();mode=after.decode().strip();events.append(mode);prove(time.monotonic()+3)
            server=Mock();server.ask.side_effect=ask
            with ExitStack() as stack:
                for obj,name,value in ((r,'redirect_transition',Mock(return_value=plan)),(r,'settings',Mock(return_value=policy)),(r,'retained_gateway_pins',Mock(return_value={})),(r,'retained_gateway_control',Mock(return_value=Path(expected['controller']))),(r,'candidate_control',Mock(return_value=Path('/reviewed/control'))),(r,'existing_infra',Mock()),(r.a,'rootless',Mock(return_value=(SimpleNamespace(pw_uid=123),[]))),(r,'redirect_bundle',Mock(return_value=(Path('/fixture/bundle'),Path('/reviewed/redirect')))),(r.gateway,'switch_redirect_protocol',Mock(side_effect=gateway)),(r,'redirect_selected',Mock()),(r.owner,'switch_existing_owner',Mock(side_effect=switch))):
                    stack.enter_context(patch.object(obj,name,value))
                call=lambda:r.infra_handoff(Path('/fixture'),{'HOSTING_UID':123},{},doc,q,server,lambda:None,lambda *a:None,lambda proof:events.append(proof['phase']))
                if fail:
                    with self.assertRaisesRegex(RuntimeError,'fixture'):call()
                    self.assertEqual(events,['gateway'] if fail=='gateway' else ['gateway','worker','acl-and-replacement']);server.finish.assert_not_called()
                else:
                    result=call();self.assertEqual(events,['gateway','worker','acl-and-replacement','independent','independent-proved']);self.assertEqual(result['redirect_gateway'],{'receipt':True});self.assertTrue(server.finish.call_args.args[0]['gateway_replaced'])

    def test_redirect_acl_only_after_original_service_stopped(self):
        from contextlib import ExitStack
        cfg={'app':'new','release':'new-rev'};m={'PLATFORM_SYSTEM_ID':'123'}
        old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64}
        prior={'image':'old','revision':'old-rev','domain_mode':'paired','container':old,'key_sha256':r.sha(PUBLIC.encode())}
        env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        standby={'schema':1,'container':old,'mode':'standby','routes':None,'coverage_sha256':None};new_standby={**standby,'container':new}
        stopped={'Id':old['id'],'State':{'Running':False,'Status':'exited','ExitCode':0,'OOMKilled':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        for fail in ('preflight','stop','acl',None):
            events=[];commands=[]
            def inspect(kind,name,**kw):
                if kind=='image':return {}
                if name==r.web.SERVICE:return {'Id':old['id']}
                if fail=='stop':return {**stopped,'State':{**stopped['State'],'ExitCode':1}}
                return stopped
            def dispatch(args,**kw):commands.append(args[len(r.enrollment.D)]);return b''
            def acl(*args,**kw):
                self.assertEqual(commands,['update','stop']);events.append('acl')
                if fail=='acl':raise RuntimeError('fixture acl')
            with ExitStack() as stack:
                for obj,name,value in ((r,'replacement_mode',Mock(return_value='redirect-refresh')),(r,'worker_identity',Mock(return_value={})),(r.web,'original_worker',Mock(return_value={})),(r,'public_key',Mock(return_value=PUBLIC)),(r,'worker_protocol',Mock(return_value=True)),(r.enrollment,'env_from_worker',Mock(return_value=env)),(r.enrollment,'safe_directory',Mock()),(r.enrollment,'read_private',Mock(return_value=b'fixture')),(r,'redirect_preflight',Mock(return_value=({},{}),side_effect=RuntimeError('fixture preflight') if fail=='preflight' else None)),(r.web,'probe',Mock(return_value=standby)),(r.enrollment,'inspect',Mock(side_effect=inspect)),(r.web,'verify',Mock(return_value=old)),(r.web,'protected_environment',Mock(return_value=env)),(r.enrollment,'out',Mock(side_effect=dispatch)),(r.web,'identity',Mock(return_value=old)),(r.enrollment,'install_redirect_acl_environment',Mock(side_effect=acl)),(r.owner,'route_coverage',Mock(return_value='a'*64)),(r,'start_standby',Mock(return_value=new_standby))):
                    stack.enter_context(patch.object(obj,name,value))
                call=lambda:r.replace_retained_standby(Path('/fixture'),m,cfg,{},prior,{'project':{}},lambda:None,lambda name,details:events.append(name),time.monotonic()+30,'redirect-refresh')
                if fail:
                    with self.assertRaises(RuntimeError):call()
                    r.start_standby.assert_not_called()
                    self.assertEqual(commands,[] if fail=='preflight' else ['update','stop'])
                    if fail!='acl':r.enrollment.install_redirect_acl_environment.assert_not_called()
                else:
                    self.assertEqual(call(),new_standby);self.assertEqual(commands,['update','stop','rm']);self.assertTrue(r.start_standby.call_args.kwargs['redirect_refresh'])

    def test_retained_request_mode_binding(self):
        expected={'fixture':{}};scope={'release':'fixture'}
        with patch.object(r.owner,'route_coverage',return_value='b'*64):
            q=r.initial_request(scope,'a'*64,PUBLIC,'b'*64,1,'retained')
            r.validate_request(q,scope,expected,'retained')
            with self.assertRaisesRegex(RuntimeError,'REQUEST_SCOPE'):r.validate_request(q,scope,expected,'initial')
            with self.assertRaisesRegex(RuntimeError,'REQUEST_SCOPE'):r.validate_request({**q,'mode':'initial'},scope,expected,'retained')
            with self.assertRaisesRegex(RuntimeError,'PEER_MODE'):r.initial_request(scope,'a'*64,PUBLIC,'b'*64,1,'invalid')

    def test_recovered_gateway_retained_without_replacement(self):
        from types import SimpleNamespace as NS
        from renewal_control_transition_test import ORIGINAL,OLD
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys';c=Mock()
            predecessor={'controller/production_hosted_control.py':'a'*64,'controller/production_gateway.py':'b'*64}
            candidate={'controller/production_hosted_control.py':'c'*64,'controller/production_gateway.py':'d'*64}
            policy={'compatibility':{'predecessor':predecessor,'candidate':candidate},'retained_gateway_sha256':r.a.RECOVERED_GATEWAY_SHA256}
            new=r.candidate_control(policy);recovered=r.retained_gateway_control(policy);recovered_pins=r.retained_gateway_pins(policy)
            raw=r.control.candidate_keys(ORIGINAL,OLD,str(new),PUBLIC);auth.write_bytes(raw)
            expected={'active':{'fixture':{}},'configSha256':{str(auth):r.sha(raw)},'controller':str(recovered),'controllerPins':recovered_pins}
            pins={Path(OLD):predecessor,new:candidate,recovered:recovered_pins}
            def safe(path,*args):return NS(st_mode=0o644 if path==new/r.control.CONTROL else 0o600)
            c.out.return_value=str(recovered)
            with patch.object(r,'settings',return_value=policy),patch.object(r,'predecessor_control',return_value=Path(OLD)),patch.object(r.owner,'marker',return_value=b'independent\n') as marker,patch.object(r.hosting,'old_controller_pins',side_effect=lambda p:pins[p]),patch.object(r.hosting,'safe_file',side_effect=safe),patch.object(r.a,'rootless',return_value=(NS(pw_dir=str(home),pw_uid=123),[])),patch.object(r.hosting,'retained_platform_snapshot',return_value=expected) as snap,patch.object(r.control,'fresh_grants') as fresh,patch.object(r.gateway,'preflight') as transition:
                m={'HOSTING_UID':123};self.assertEqual(r.infra_preparation(c,m,{}),{'retained_hosting':expected,'renewal_retained_infra':True})
                self.assertEqual(snap.call_args.kwargs['additional_control'],new);self.assertEqual(fresh.call_args.args[1],new);transition.assert_not_called()
                self.assertEqual(r.existing_infra(c,m,{},expected,PUBLIC),expected)
                c.out.return_value=str(new)
                with self.assertRaisesRegex(RuntimeError,'RECOVERED_GATEWAY_PINS'):r.existing_infra(c,m,{})
                c.out.return_value=str(recovered);pins[recovered]=candidate
                with self.assertRaisesRegex(RuntimeError,'RECOVERED_GATEWAY_PINS'):r.existing_infra(c,m,{})
                pins[recovered]=recovered_pins;marker.return_value=b'worker\n'
                with self.assertRaisesRegex(RuntimeError,'REQUIRES_INDEPENDENT_OWNER'):r.infra_preparation(c,m,{})
                self.assertEqual(auth.read_bytes(),raw)
            with self.assertRaisesRegex(RuntimeError,'RETAINED_GATEWAY_PIN'):r.retained_gateway_pins({**policy,'retained_gateway_sha256':'0'*64})

    def test_static_reuse_retired_controls_are_exact_and_revoked(self):
        from types import SimpleNamespace as NS
        prior=r.controller_path(r.a.RPC_TRANSPORT_PRIOR_PINS)
        intermediate=r.controller_path(r.a.RPC_TRANSPORT_NEXT_PINS)
        pins={prior:r.a.RPC_TRANSPORT_PRIOR_PINS,intermediate:r.a.RPC_TRANSPORT_NEXT_PINS}
        modes={prior/r.control.CONTROL:0o600,intermediate/r.control.CONTROL:0o600}
        with patch.object(r.hosting,'old_controller_pins',side_effect=lambda p:pins[p]) as read,patch.object(r.hosting,'safe_file',side_effect=lambda p,*args:NS(st_mode=modes[p])),patch.object(r.os.path,'lexists',return_value=False) as exists:
            r.verify_retired_rpc_controls(r.a.STATIC_REUSE_NEXT_PINS)
            read.assert_called_once_with(prior)
            exists.return_value=True;read.reset_mock()
            r.verify_retired_rpc_controls(r.a.STATIC_REUSE_NEXT_PINS)
            self.assertEqual([x.args[0] for x in read.call_args_list],[prior,intermediate])
            modes[intermediate/r.control.CONTROL]=0o644
            with self.assertRaisesRegex(RuntimeError,'STATIC_REUSE_INTERMEDIATE_CONTROL_REVOKED'):r.verify_retired_rpc_controls(r.a.STATIC_REUSE_NEXT_PINS)
            modes[intermediate/r.control.CONTROL]=0o600
            pins[intermediate]={}
            with self.assertRaisesRegex(RuntimeError,'STATIC_REUSE_INTERMEDIATE_CONTROL_REVOKED'):r.verify_retired_rpc_controls(r.a.STATIC_REUSE_NEXT_PINS)
            pins[intermediate]=r.a.RPC_TRANSPORT_NEXT_PINS
            modes[prior/r.control.CONTROL]=0o644
            with self.assertRaisesRegex(RuntimeError,'RPC_TRANSPORT_PRIOR_CONTROL_REVOKED'):r.verify_retired_rpc_controls(r.a.STATIC_REUSE_NEXT_PINS)
            with self.assertRaisesRegex(RuntimeError,'RPC_TRANSPORT_PRIOR_CONTROL_REVOKED'):r.verify_retired_rpc_controls(r.a.RPC_TRANSPORT_NEXT_PINS)

    def test_v154_retired_controls(self):
        from types import SimpleNamespace as NS
        closures=(r.a.RPC_TRANSPORT_PRIOR_PINS,r.a.RPC_TRANSPORT_NEXT_PINS,r.a.STATIC_REUSE_NEXT_PINS)
        pins={r.controller_path(c):c for c in closures}
        modes={path/r.control.CONTROL:0o600 for path in pins}
        with patch.object(r.hosting,'old_controller_pins',side_effect=lambda p:pins[p]),patch.object(r.hosting,'safe_file',side_effect=lambda p,*args:NS(st_mode=modes[p])),patch.object(r.os.path,'lexists',return_value=True):
            r.verify_retired_rpc_controls(r.a.V154_CONTROLLER_PINS)
            for path in modes:
                modes[path]=0o644
                with self.assertRaises(RuntimeError):r.verify_retired_rpc_controls(r.a.V154_CONTROLLER_PINS)
                modes[path]=0o600

    def test_retained_infra_is_exact_and_read_only(self):
        from types import SimpleNamespace as NS
        from renewal_control_transition_test import ORIGINAL,OLD,key
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys';c=Mock();c.out.return_value=OLD
            predecessor={'controller/production_hosted_control.py':'a'*64};candidate={'controller/production_hosted_control.py':'b'*64}
            policy={'compatibility':{'predecessor':predecessor,'candidate':candidate}};new=r.candidate_control(policy)
            raw=r.control.candidate_keys(ORIGINAL,OLD,str(new),PUBLIC);auth.write_bytes(raw)
            expected={'active':{'fixture':{}},'configSha256':{str(auth):r.sha(raw)},'controller':OLD}
            def pins(path):return predecessor if path==Path(OLD) else candidate
            def safe(path,*args):return NS(st_mode=0o600 if path==Path(OLD)/r.control.CONTROL else 0o644)
            with patch.object(r,'settings',return_value=policy),patch.object(r,'predecessor_control',return_value=Path(OLD)),patch.object(r.owner,'marker',return_value=b'independent\n') as marker,patch.object(r.hosting,'old_controller_pins',side_effect=pins),patch.object(r.hosting,'safe_file',side_effect=safe),patch.object(r.a,'rootless',return_value=(NS(pw_dir=str(home),pw_uid=123),[])),patch.object(r.hosting,'retained_platform_snapshot',return_value=expected) as snap,patch.object(r.control,'fresh_grants') as fresh:
                m={'HOSTING_UID':123};self.assertEqual(r.existing_infra(c,m,{},expected,PUBLIC),expected)
                self.assertEqual(snap.call_args.kwargs['additional_control'],new);fresh.assert_called_once()
                c.out.return_value=str(new);updated={**expected,'controller':str(new)};snap.return_value=updated
                self.assertEqual(r.existing_infra(c,m,{},updated,PUBLIC),updated);self.assertIsNone(snap.call_args.kwargs['additional_control'])
                self.assertEqual(fresh.call_args.args[1],new)
                c.out.return_value=OLD;snap.return_value=expected
                with self.assertRaisesRegex(RuntimeError,'KEY_MISMATCH'):r.existing_infra(c,m,{},expected,PUBLIC.replace(key(b'b'),key(b'c')))
                for bad in (raw.replace(b'--ssh-renewal',b'--ssh'),ORIGINAL,raw+raw):
                    auth.write_bytes(bad)
                    with self.assertRaises(RuntimeError):r.existing_infra(c,m,{},expected)
                auth.write_bytes(raw);marker.return_value=b'worker\n'
                with self.assertRaisesRegex(RuntimeError,'RETAINED_OWNER'):r.existing_infra(c,m,{},expected)
                self.assertEqual(auth.read_bytes(),raw)

    def test_initial_key_preflight_checks_live_bytes_without_writes(self):
        from types import SimpleNamespace as NS
        from renewal_control_transition_test import ORIGINAL,OLD
        with tempfile.TemporaryDirectory() as tmp:
            home=Path(tmp).resolve();(home/'.ssh').mkdir();auth=home/'.ssh/authorized_keys'
            raw=ORIGINAL.replace(b'restrict,',b'from="45.137.194.202",restrict,',1);auth.write_bytes(raw)
            policy={'compatibility':{'candidate':{'controller/production_hosted_control.py':'b'*64}}}
            expected={'controller':OLD,'configSha256':{str(auth):r.sha(raw)}}
            with patch.object(r.a,'rootless',return_value=(NS(pw_dir=str(home),pw_uid=123),[])),patch.object(r.hosting,'safe_file'):
                r.initial_key_preflight(Mock(),{'HOSTING_UID':123},expected,policy)
                self.assertEqual(auth.read_bytes(),raw)
                bad=raw.replace(b'restrict,',b'agent-forwarding,restrict,');auth.write_bytes(bad)
                with self.assertRaisesRegex(RuntimeError,'RENEWAL_CONTROL_KEY_DRIFT'):
                    r.initial_key_preflight(Mock(),{'HOSTING_UID':123},expected,policy)
                expected['configSha256'][str(auth)]=r.sha(bad)
                with self.assertRaisesRegex(RuntimeError,'HOSTING_UPGRADE_SSH_SCOPE'):
                    r.initial_key_preflight(Mock(),{'HOSTING_UID':123},expected,policy)
                self.assertEqual(auth.read_bytes(),bad)
    def test_existing_web_pins_previous_image(self):
        ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;rev='b'*40;ident={'id':'c'*64,'image_id':'sha256:'+'a'*64,'started_at':'fixture','restart_count':0};coverage='d'*64
        worker={'Config':{'Env':['ZOEBUILD_HOSTED_RENEWAL_COORDINATED=1']}};row={'Config':{'Image':ref}};image={'Config':{'Labels':{'org.opencontainers.image.revision':rev}}};expected={'fixture':{}};doc={};m={'PLATFORM_SYSTEM_ID':'123'};proof={'schema':1,'container':ident,'mode':'active','routes':1,'coverage_sha256':coverage}
        with patch.object(r.enrollment,'out',return_value=b'fixture\n') as listed,patch.object(r,'worker_identity',return_value={}),patch.object(r.web,'original_worker',return_value=worker),patch.object(r,'settings',return_value={}),patch.object(r.enrollment,'inspect',side_effect=[row,image]),patch.object(r.web,'identity',return_value=ident),patch.object(r.enrollment,'env_from_worker',return_value={'env':'fixture'}),patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r.web,'retained_probe',return_value=proof) as probe,patch.object(r,'public_key',return_value=PUBLIC):
            result=r.existing_web(m,{'app':'unrelated-new-image'},doc,expected)
            self.assertEqual(result,{'image':ref,'revision':rev,'container':ident,'key_sha256':r.sha(PUBLIC.encode())});r.check_retained_web_receipt(result)
            probe.assert_called_once_with(ref,rev,{'env':'fixture'},ident,1,coverage,timeout=5)
            listed.return_value=b''
            with self.assertRaisesRegex(RuntimeError,'SERVICE_MISSING'):r.existing_web(m,{},doc,expected)
            worker['Config']['Env']=[];self.assertIsNone(r.existing_web(m,{},doc,expected))
            listed.return_value=b'fixture\n'
            with self.assertRaisesRegex(RuntimeError,'WEB_SCOPE'):r.existing_web(m,{},doc,expected)

    def test_retained_handoff_never_reenrolls_or_transfers(self):
        expected={'active':{'fixture':{}}};doc={'evidence':{'retained_hosting':expected,'renewal_retained_infra':True},'release':{}};coverage='b'*64;ident={'id':'c'*64,'image_id':'sha256:'+'a'*64,'started_at':'fixture','restart_count':0};server=Mock();proof={'schema':1,'container':ident,'mode':'active','routes':1,'coverage_sha256':coverage}
        server.ask.side_effect=lambda action,*args,**kw:proof if action=='active' else True
        with patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r,'settings',return_value={}),patch.object(r,'existing_infra',return_value=expected) as retained,patch.object(r.control,'prepare') as prepare,patch.object(r.control,'apply') as apply,patch.object(r.owner,'transfer') as transfer,patch.object(r.owner,'restore') as restore,patch.object(r.owner,'marker',return_value=b'independent\n'):
            q=r.initial_request({},'a'*64,PUBLIC,coverage,1,'retained');saved=[]
            evidence=r.infra_handoff(None,{}, {},doc,q,server,lambda:None,lambda *args:None,saved.append)
            self.assertTrue(evidence['retained_existing']);self.assertEqual(saved,[evidence]);self.assertEqual(retained.call_count,2)
            r.retained_proof(None,{},doc,evidence)
            self.assertEqual(retained.call_count,3);server.finish.assert_called_once_with({'owner':'independent','coverage':coverage,'container':ident,'gateway_replaced':False})
            for fn in (prepare,apply,transfer,restore):fn.assert_not_called()
            with self.assertRaisesRegex(RuntimeError,'REQUEST_SCOPE'):r.infra_handoff(None,{}, {},doc,{**q,'mode':'initial'},server,lambda:None,lambda *args:None,saved.append)
            server.ask.side_effect=lambda action,*args,**kw:{**proof,'coverage_sha256':'e'*64} if action=='active' else True
            with self.assertRaisesRegex(RuntimeError,'WEB_COVERAGE'):r.infra_handoff(None,{}, {},doc,q,server,lambda:None,lambda *args:None,saved.append)
            self.assertEqual(len(saved),1)

    def test_retained_guard_uses_previous_release_after_worker_shutdown(self):
        ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;rev='b'*40;ident={'id':'c'*64,'image_id':'sha256:'+'a'*64,'started_at':'fixture','restart_count':0};coverage='d'*64;expected={'fixture':{}};receipt={'image':ref,'revision':rev,'container':ident,'key_sha256':r.sha(PUBLIC.encode())};doc={'evidence':{'renewal_retained_web':receipt}};proof={'schema':1,'container':ident,'mode':'active','routes':1,'coverage_sha256':coverage};handoff={'owner':'independent','coverage':coverage,'container':ident,'gateway_replaced':False}
        with patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r,'worker_identity',return_value={}),patch.object(r.web,'original_worker',return_value={}) as worker,patch.object(r.enrollment,'env_from_worker',return_value={}),patch.object(r.web,'retained_probe',return_value=proof) as probe,patch.object(r,'public_key',return_value=PUBLIC):
            guard=r.retained_web_guard({'PLATFORM_SYSTEM_ID':'123'},{'app':'new','release':'new'},doc,expected,handoff)
            worker.side_effect=AssertionError('old worker already stopped');self.assertTrue(guard());worker.assert_called_once();self.assertEqual(probe.call_count,2);self.assertEqual(probe.call_args.args,(ref,rev,{},ident,1,coverage))

    def test_paired_preflight_has_no_mutating_callbacks(self):
        cfg={'runtime_policy':{'hosted_renewal':{'paired_domains':True}}}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'}
        doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected}};coverage=r.owner.route_coverage(routes)
        container={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0}
        server=Mock();server.ask.side_effect=lambda action,*args,**kw: {'schema':1,'container':container,'mode':'active','routes':1,'coverage_sha256':coverage} if action=='active' else True
        q=r.initial_request({},'a'*64,PUBLIC,coverage,1,'paired-upgrade',True)
        with patch.object(r,'settings',return_value={}),patch.object(r,'retained_gateway_pins',return_value={'fixture':True}),patch.object(r,'retained_gateway_control',return_value=Path('/reviewed/gateway')),patch.object(r,'existing_infra'),patch.object(r.a,'rootless',return_value=(type('P',(),{'pw_uid':123})(),[])),patch.object(r,'candidate_control',return_value=Path('/candidate')),patch.object(r.owner,'fresh_existing_window') as grants,patch.object(r.owner,'switch_existing_owner') as switch,patch.object(r.enrollment,'psql') as sql:
            grants.return_value.__enter__.return_value=(Mock(),r.owner.milliseconds()+9500)
            r.infra_preflight({'HOSTING_UID':123},cfg,doc,q,server,lambda:None)
            server.finish.assert_called_once_with({'preflight':'passed','coverage':coverage,'container':container})
            self.assertEqual(set(c.args[0] for c in server.ask.call_args_list),{'fenced','worker','active','worker-protocol'})
            grants.assert_called_once();switch.assert_not_called();sql.assert_not_called()
            with self.assertRaisesRegex(RuntimeError,'REQUEST_SCOPE'):r.infra_preflight({'HOSTING_UID':123},cfg,doc,{**q,'operation':'renewal-handoff'},server,lambda:None)
            server.reset_mock();grants.side_effect=RuntimeError('fixture grant failure')
            with self.assertRaisesRegex(RuntimeError,'fixture grant failure'):r.infra_preflight({'HOSTING_UID':123},cfg,doc,q,server,lambda:None)
            server.finish.assert_not_called();switch.assert_not_called();sql.assert_not_called()

    def test_canonical_refresh_preflight_has_no_mutating_callbacks(self):
        cfg={'runtime_policy':{'hosted_renewal':{'refresh_service':True}}}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        routes={'project':identity};expected={'active':routes,'controller':'/reviewed/gateway'}
        doc={'evidence':{'renewal_retained_infra':True,'retained_hosting':expected}};coverage=r.owner.route_coverage(routes)
        container={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0}
        server=Mock();server.ask.side_effect=lambda action,*args,**kw: {'schema':1,'container':container,'mode':'active','routes':1,'coverage_sha256':coverage} if action=='active' else True
        q=r.initial_request({},'a'*64,PUBLIC,coverage,1,'canonical-refresh',True)
        with patch.object(r,'settings',return_value={}),patch.object(r,'retained_gateway_pins',return_value={'fixture':True}),patch.object(r,'retained_gateway_control',return_value=Path('/reviewed/gateway')),patch.object(r,'existing_infra'),patch.object(r.a,'rootless',return_value=(type('P',(),{'pw_uid':123})(),[])),patch.object(r,'candidate_control',return_value=Path('/candidate')),patch.object(r.owner,'fresh_existing_window') as grants,patch.object(r.owner,'switch_existing_owner') as switch,patch.object(r.enrollment,'psql') as sql:
            grants.return_value.__enter__.return_value=(Mock(),r.owner.milliseconds()+9500)
            r.infra_preflight({'HOSTING_UID':123},cfg,doc,q,server,lambda:None)
            server.finish.assert_called_once_with({'preflight':'passed','coverage':coverage,'container':container})
            self.assertEqual(set(c.args[0] for c in server.ask.call_args_list),{'fenced','worker','active','worker-protocol'})
            grants.assert_called_once();switch.assert_not_called();sql.assert_not_called()
            with self.assertRaisesRegex(RuntimeError,'REQUEST_SCOPE'):r.infra_preflight({'HOSTING_UID':123},cfg,doc,{**q,'operation':'renewal-handoff'},server,lambda:None)
            server.reset_mock();grants.side_effect=RuntimeError('fixture grant failure')
            with self.assertRaisesRegex(RuntimeError,'fixture grant failure'):r.infra_preflight({'HOSTING_UID':123},cfg,doc,q,server,lambda:None)
            server.finish.assert_not_called();switch.assert_not_called();sql.assert_not_called()

    def test_refresh_contract_and_projection_require_same_acl_and_exact_coverage(self):
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True}}};prior={'image':'old','revision':'old-rev','domain_mode':'canonical'}
        self.assertEqual(r.replacement_mode(cfg,prior),'canonical-refresh')
        self.assertIsNone(r.replacement_mode(cfg,{**prior,'image':'new'}))
        self.assertIsNone(r.replacement_mode(cfg,{**prior,'domain_mode':'paired'}))
        with patch.object(r.enrollment,'image_contract',side_effect=[{'acl':1},{'acl':1}]) as contract:
            self.assertEqual(r.refresh_contract(prior,cfg),{'acl':1});self.assertEqual([c.args for c in contract.call_args_list],[('old','old-rev',False),('new','new-rev',False)])
        with patch.object(r.enrollment,'image_contract',side_effect=[{'acl':1},{'acl':2}]):
            with self.assertRaisesRegex(RuntimeError,'CONTRACT_DRIFT'):r.refresh_contract(prior,cfg)
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        expected={'project':identity};coverage=r.owner.route_coverage(expected);env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'}
        import json
        result={'runtimeScopes':0,'runtimeProjected':0,'routeSelected':1,'routeProjected':1,'routeCoverageSha256':coverage}
        def lines(value):return ('HOSTED_RENEWAL_READ_ONLY_PROJECTION='+json.dumps(value)+'\nHOSTED_RENEWAL_RESTRICTED_ROLE=PASS\nHOSTED_RENEWAL_PROJECTION_CHECK=PASS\n').encode()
        with patch.object(r.enrollment,'read_private',return_value=b'fixture') as read,patch.object(r.enrollment,'load_password'),patch.object(r.enrollment,'out',return_value=lines(result)) as command,patch.object(r.enrollment,'psql') as sql,patch.object(r.peer,'atomic_bytes') as write:
            r.refresh_projection(cfg,env,expected);self.assertIn('--hosted-grants-check',command.call_args.args[0]);sql.assert_not_called();write.assert_not_called()
            for bad in ({**result,'runtimeScopes':1,'runtimeProjected':1},{**result,'routeCoverageSha256':'e'*64},{**result,'routeProjected':0}):
                command.return_value=lines(bad)
                with self.assertRaisesRegex(RuntimeError,'PROJECTION_COVERAGE_MISMATCH'):r.refresh_projection(cfg,env,expected)
            command.return_value=lines(result);read.side_effect=[b'fixture',b'changed']
            with self.assertRaisesRegex(RuntimeError,'CREDENTIAL_DRIFT'):r.refresh_projection(cfg,env,expected)

    def test_platform_redirect_receipt_reconciles_only_the_occupied_controller(self):
        import copy
        a=r.a
        names=['controller/'+name for name in ['production_gateway.py','publication_http.py','production_route_grants.py']]
        candidate={**a.RPC_TRANSPORT_PRIOR_PINS,**{key:'e'*64 for key in names}}
        predecessor={**candidate,**{key:'f'*64 for key in names+['controller/production_hosted_control.py']}}
        pins={'bundle_sha256':'b'*64,'compose_sha256':'c'*64,'compatibility':{
              'schema':1,'candidate':candidate,'predecessor':predecessor,'canonical_transition':'passed',
              'old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True}}
        policy={'custom_domains':True,'retained_ingress_signer_image':'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'d'*64,
                'hosted_renewal':{**pins,'paired_domains':True,'retained_gateway_sha256':a.RECOVERED_GATEWAY_SHA256,
                                  'retained_redirect_controller_pins':a.RPC_TRANSPORT_PRIOR_PINS}}
        original=copy.deepcopy(policy)
        key='/home/fixture/.ssh/authorized_keys'
        unit=str(r.hosting.UNIT)
        before={'active':{'project':{}},'projectsSha256':'a'*64,'containers':{'container':[]},
                'controllerPins':a.ARTIFACT_HOTFIX_NEXT,'controller':str(r.controller_path(a.ARTIFACT_HOTFIX_NEXT)),
                'configSha256':{key:'b'*64,unit:'c'*64,str(r.hosting.POLICY):'c992ceac75efdf9b818b18b184ee800446ce1ef4c1b0ca3ccf73eb934d5cdacb'}}
        selected={**before,'controllerPins':a.OCCUPIED_PLATFORM_REDIRECT,
                  'controller':str(r.controller_path(a.OCCUPIED_PLATFORM_REDIRECT)),
                  'configSha256':{**before['configSha256'],unit:'d'*64}}
        after={**selected,'configSha256':{**selected['configSha256'],key:'e'*64}}
        receipt={'schema':1,'before':before,'after':after,'prior_control_revoked':True,
                 'customer_containers_replaced':False,'legacy_grants_preserved':True,
                 'gateway':{'schema':1,'before':before,'after':selected,'candidate_unit_sha256':'d'*64,
                            'customer_containers_replaced':False}}
        with patch.object(r.owner,'route_coverage',return_value=r.gateway.OCCUPIED_PLATFORM_REDIRECT_ROUTES):
            output=r.reconcile_platform_redirect_policy(policy,receipt)
            new=r.refresh_runtime_policy(output,pins)
            self.assertEqual(new['hosted_renewal'],{**policy['hosted_renewal'],'refresh_service':True,
                             'retained_redirect_controller_pins':a.OCCUPIED_PLATFORM_REDIRECT})
            self.assertEqual(policy,original)
            for bad in [{'prior_control_revoked':False},{'after':selected},{'after':{**after,'active':{}}},
                        {'customer_containers_replaced':True},{'after':{**after,'controllerPins':a.MULTI_DOMAIN_NEXT}}]:
                with self.assertRaises(RuntimeError):r.reconcile_platform_redirect_policy(policy,{**receipt,**bad})

    def test_retained_redirect_refresh_rechecks_enabled_contract_without_changing_acl(self):
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True,
             'paired_domains':True,'retained_redirect_controller_pins':{'controller/production_gateway.py':'a'*64}}}}
        prior={'image':'old','revision':'old-rev','domain_mode':'paired'}
        env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1','ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
        self.assertEqual(r.replacement_mode(cfg,prior),'paired-refresh')
        with patch.object(r.enrollment,'image_contract',return_value={'acl':1}) as contract,patch.object(r,'refresh_projection') as project,patch.object(r.enrollment,'psql') as sql:
            r.refresh_preflight(prior,cfg,env,{},'123')
            self.assertEqual([call.kwargs for call in contract.call_args_list],[{'domain_redirects':True}]*2)
            project.assert_called_once();sql.assert_not_called()
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_REFRESH_REDIRECT_MODE'):
                r.refresh_preflight(prior,cfg,{**env,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'0'},{},'123')
            contract.side_effect=[{'acl':1},{'acl':2}]
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_REFRESH_CONTRACT_DRIFT'):
                r.refresh_preflight(prior,cfg,env,{},'123')
            project.assert_called_once();sql.assert_not_called()

    def test_paired_refresh_contract_and_projection_require_same_acl_and_exact_alias_coverage(self):
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True,'paired_domains':True}}};prior={'image':'old','revision':'old-rev','domain_mode':'paired'}
        self.assertEqual(r.replacement_mode(cfg,prior),'paired-refresh')
        self.assertIsNone(r.replacement_mode(cfg,{**prior,'image':'new'}))
        self.assertIsNone(r.replacement_mode(cfg,{**prior,'domain_mode':'canonical'}))
        self.assertFalse(r.paired_upgrade(cfg,{**prior,'domain_mode':'canonical'}))
        with patch.object(r.enrollment,'image_contract',side_effect=[{'acl':1},{'acl':1}]) as contract:
            self.assertEqual(r.refresh_contract(prior,cfg),{'acl':1});self.assertEqual([c.args for c in contract.call_args_list],[('old','old-rev',True),('new','new-rev',True)])
        with patch.object(r.enrollment,'image_contract',side_effect=[{'acl':1},{'acl':2}]):
            with self.assertRaisesRegex(RuntimeError,'CONTRACT_DRIFT'):r.refresh_contract(prior,cfg)
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test','customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'}
        expected={'project':identity};coverage=r.owner.route_coverage(expected);env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        import json
        result={'runtimeScopes':0,'runtimeProjected':0,'routeSelected':1,'routeProjected':1,'routeCoverageSha256':coverage}
        def lines(value):return ('HOSTED_RENEWAL_READ_ONLY_PROJECTION='+json.dumps(value)+'\nHOSTED_RENEWAL_RESTRICTED_ROLE=PASS\nHOSTED_RENEWAL_PROJECTION_CHECK=PASS\n').encode()
        with patch.object(r.enrollment,'read_private',return_value=b'fixture') as read,patch.object(r.enrollment,'load_password'),patch.object(r.enrollment,'out',return_value=lines(result)) as command,patch.object(r.enrollment,'psql') as sql,patch.object(r.peer,'atomic_bytes') as write:
            r.refresh_projection(cfg,env,expected);self.assertIn('--hosted-grants-check',command.call_args.args[0]);sql.assert_not_called();write.assert_not_called()
            for bad in ({**result,'runtimeScopes':1,'runtimeProjected':1},{**result,'routeCoverageSha256':'e'*64},{**result,'routeProjected':0}):
                command.return_value=lines(bad)
                with self.assertRaisesRegex(RuntimeError,'PROJECTION_COVERAGE_MISMATCH'):r.refresh_projection(cfg,env,expected)
            command.return_value=lines(result);read.side_effect=[b'fixture',b'changed']
            with self.assertRaisesRegex(RuntimeError,'CREDENTIAL_DRIFT'):r.refresh_projection(cfg,env,expected)

    def test_refresh_replaces_only_restricted_service_and_never_changes_acl(self):
        from contextlib import ExitStack
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True}}};m={'PLATFORM_SYSTEM_ID':'123'}
        old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'}
        prior={'image':'old','revision':'old-rev','domain_mode':'canonical','container':old,'key_sha256':r.sha(PUBLIC.encode())}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}
        expected={'project':identity};env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'}
        standby={'schema':1,'container':old,'mode':'standby','routes':None,'coverage_sha256':None};new_standby={**standby,'container':new}
        old_row={'Id':old['id']};stopped={'Id':old['id'],'State':{'Running':False,'Status':'exited','ExitCode':0,'OOMKilled':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        for failure in ('projection','stop','second-projection','start',None):
            events=[];commands=[];projections=[]
            def projection(*args):
                projections.append(True)
                if failure=='projection' or failure=='second-projection' and len(projections)==2:raise RuntimeError('fixture projection')
            def dispatch(args,**kw):commands.append(args[len(r.enrollment.D):]);return b''
            def inspect(kind,name,**kw):
                if kind=='image':return {'fixture':True}
                if name==r.web.SERVICE:return old_row
                if failure=='stop':return {**stopped,'State':{**stopped['State'],'ExitCode':1}}
                return stopped
            with ExitStack() as stack:
                for obj,name,value in ((r,'worker_identity',Mock(return_value={})),(r.web,'original_worker',Mock(return_value={})),(r,'public_key',Mock(return_value=PUBLIC)),(r,'worker_protocol',Mock(return_value=True)),(r,'refresh_contract',Mock()),(r.enrollment,'env_from_worker',Mock(return_value=env)),(r.enrollment,'safe_directory',Mock()),(r.enrollment,'read_private',Mock(return_value=b'fixture')),(r,'refresh_projection',Mock(side_effect=projection)),(r.web,'probe',Mock(return_value=standby)),(r.enrollment,'inspect',Mock(side_effect=inspect)),(r.web,'verify',Mock(return_value=old)),(r.web,'protected_environment',Mock(return_value=env)),(r.enrollment,'out',Mock(side_effect=dispatch)),(r.web,'identity',Mock(return_value=old)),(r,'start_standby',Mock(side_effect=RuntimeError('fixture start') if failure=='start' else None,return_value=new_standby))):stack.enter_context(patch.object(obj,name,value))
                sql=stack.enter_context(patch.object(r.enrollment,'psql'));write=stack.enter_context(patch.object(r.peer,'atomic_bytes'));acl=stack.enter_context(patch.object(r.enrollment,'paired_candidate_contracts'))
                invoke=lambda:r.replace_retained_standby(Path('/fixture'),m,cfg,{},prior,expected,lambda:None,lambda name,details:events.append(name),time.monotonic()+30,'canonical-refresh')
                if failure:
                    with self.assertRaises(RuntimeError):invoke()
                    self.assertNotIn('renewal-refresh-standby-proved',events)
                else:
                    self.assertEqual(invoke(),new_standby);self.assertEqual(events,['renewal-refresh-projection-preflight-proved','renewal-refresh-stop-intent','renewal-refresh-predecessor-stopped','renewal-refresh-projection-proved','renewal-refresh-remove-intent','renewal-refresh-standby-proved']);self.assertFalse(r.start_standby.call_args.kwargs['paired_transition'])
                sql.assert_not_called();write.assert_not_called();acl.assert_not_called()
                if failure=='projection':self.assertEqual(commands,[])
                elif failure in ('stop','second-projection'):self.assertEqual([a[0] for a in commands],['update','stop'])
                else:self.assertEqual([a[0] for a in commands],['update','stop','rm'])

    def test_paired_refresh_replaces_only_restricted_service_preserves_aliases_and_never_changes_acl(self):
        from contextlib import ExitStack
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True,'paired_domains':True}}};m={'PLATFORM_SYSTEM_ID':'123'}
        old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'}
        prior={'image':'old','revision':'old-rev','domain_mode':'paired','container':old,'key_sha256':r.sha(PUBLIC.encode())}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test','customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'}
        expected={'project':identity};env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        standby={'schema':1,'container':old,'mode':'standby','routes':None,'coverage_sha256':None};new_standby={**standby,'container':new}
        old_row={'Id':old['id']};stopped={'Id':old['id'],'State':{'Running':False,'Status':'exited','ExitCode':0,'OOMKilled':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        for failure in ('projection','stop','second-projection','start',None):
            events=[];commands=[];projections=[]
            def projection(*args):
                projections.append(True)
                if failure=='projection' or failure=='second-projection' and len(projections)==2:raise RuntimeError('fixture projection')
            def dispatch(args,**kw):commands.append(args[len(r.enrollment.D):]);return b''
            def inspect(kind,name,**kw):
                if kind=='image':return {'fixture':True}
                if name==r.web.SERVICE:return old_row
                if failure=='stop':return {**stopped,'State':{**stopped['State'],'ExitCode':1}}
                return stopped
            with ExitStack() as stack:
                for obj,name,value in ((r,'worker_identity',Mock(return_value={})),(r.web,'original_worker',Mock(return_value={})),(r,'public_key',Mock(return_value=PUBLIC)),(r,'worker_protocol',Mock(return_value=True)),(r,'refresh_contract',Mock()),(r.enrollment,'env_from_worker',Mock(return_value=env)),(r.enrollment,'safe_directory',Mock()),(r.enrollment,'read_private',Mock(return_value=b'fixture')),(r,'refresh_projection',Mock(side_effect=projection)),(r.web,'probe',Mock(return_value=standby)),(r.enrollment,'inspect',Mock(side_effect=inspect)),(r.web,'verify',Mock(return_value=old)),(r.web,'protected_environment',Mock(return_value=env)),(r.enrollment,'out',Mock(side_effect=dispatch)),(r.web,'identity',Mock(return_value=old)),(r,'start_standby',Mock(side_effect=RuntimeError('fixture start') if failure=='start' else None,return_value=new_standby))):stack.enter_context(patch.object(obj,name,value))
                sql=stack.enter_context(patch.object(r.enrollment,'psql'));write=stack.enter_context(patch.object(r.peer,'atomic_bytes'));acl=stack.enter_context(patch.object(r.enrollment,'paired_candidate_contracts'))
                invoke=lambda:r.replace_retained_standby(Path('/fixture'),m,cfg,{},prior,expected,lambda:None,lambda name,details:events.append(name),time.monotonic()+30,'paired-refresh')
                if failure:
                    with self.assertRaises(RuntimeError):invoke()
                    self.assertNotIn('renewal-refresh-standby-proved',events)
                else:
                    self.assertEqual(invoke(),new_standby);self.assertEqual(events,['renewal-refresh-projection-preflight-proved','renewal-refresh-stop-intent','renewal-refresh-predecessor-stopped','renewal-refresh-projection-proved','renewal-refresh-remove-intent','renewal-refresh-standby-proved']);self.assertFalse(r.start_standby.call_args.kwargs['paired_transition']);self.assertTrue(r.start_standby.call_args.kwargs['paired_refresh'])
                sql.assert_not_called();write.assert_not_called();acl.assert_not_called()
                if failure=='projection':self.assertEqual(commands,[])
                elif failure in ('stop','second-projection'):self.assertEqual([a[0] for a in commands],['update','stop'])
                else:self.assertEqual([a[0] for a in commands],['update','stop','rm'])

    def test_billing_refresh_acl_failure_and_projection_failure_keep_worker(self):
        from contextlib import ExitStack
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True,'paired_domains':True,'billing_acl_upgrade':True}}};m={'PLATFORM_SYSTEM_ID':'123'}
        old={'id':'a'*64,'image_id':'sha256:'+'b'*64,'started_at':'old','restart_count':0};new={**old,'id':'c'*64,'started_at':'new'}
        prior={'image':'old','revision':'old-rev','domain_mode':'paired','container':old,'key_sha256':r.sha(PUBLIC.encode())}
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test','customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'}
        expected={'project':identity};env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        standby={'schema':1,'container':old,'mode':'standby','routes':None,'coverage_sha256':None};new_standby={**standby,'container':new}
        old_row={'Id':old['id']};stopped={'Id':old['id'],'State':{'Running':False,'Status':'exited','ExitCode':0,'OOMKilled':False},'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        for failure in ('preflight','stop','acl','projection','start',None):
            events=[];commands=[];projections=[]
            def projection(*args):
                projections.append(True)
                if failure=='projection':raise RuntimeError('fixture projection')
            def dispatch(args,**kw):commands.append(args[len(r.enrollment.D):]);return b''
            def inspect(kind,name,**kw):
                if kind=='image':return {'fixture':True}
                if name==r.web.SERVICE:return old_row
                if failure=='stop':return {**stopped,'State':{**stopped['State'],'ExitCode':1}}
                return stopped
            with ExitStack() as stack:
                for obj,name,value in ((r,'worker_identity',Mock(return_value={})),(r.web,'original_worker',Mock(return_value={})),(r,'public_key',Mock(return_value=PUBLIC)),(r,'worker_protocol',Mock(return_value=True)),(r,'refresh_preflight',Mock(side_effect=RuntimeError('fixture preflight') if failure=='preflight' else None,return_value=({'old':1},{'new':1}))),(r.enrollment,'env_from_worker',Mock(return_value=env)),(r.enrollment,'safe_directory',Mock()),(r.enrollment,'read_private',Mock(return_value=b'fixture')),(r,'refresh_projection',Mock(side_effect=projection)),(r.web,'probe',Mock(return_value=standby)),(r.enrollment,'inspect',Mock(side_effect=inspect)),(r.web,'verify',Mock(return_value=old)),(r.web,'protected_environment',Mock(return_value=env)),(r.enrollment,'out',Mock(side_effect=dispatch)),(r.web,'identity',Mock(return_value=old)),(r,'start_standby',Mock(side_effect=RuntimeError('fixture start') if failure=='start' else None,return_value=new_standby))):stack.enter_context(patch.object(obj,name,value))
                sql=stack.enter_context(patch.object(r.enrollment,'psql',side_effect=RuntimeError('fixture ACL') if failure=='acl' else None));stack.enter_context(patch.object(r.enrollment,'billing_acl_sql',return_value='fixture ACL'));write=stack.enter_context(patch.object(r.peer,'atomic_bytes'));acl=stack.enter_context(patch.object(r.enrollment,'paired_candidate_contracts'))
                invoke=lambda:r.replace_retained_standby(Path('/fixture'),m,cfg,{},prior,expected,lambda:None,lambda name,details:events.append(name),time.monotonic()+30,'paired-refresh')
                if failure:
                    with self.assertRaises(RuntimeError):invoke()
                    self.assertNotIn('renewal-refresh-standby-proved',events)
                else:
                    self.assertEqual(invoke(),new_standby);self.assertEqual(events,['renewal-refresh-acl-preflight-proved','renewal-refresh-stop-intent','renewal-refresh-predecessor-stopped','renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed','renewal-refresh-projection-proved','renewal-refresh-remove-intent','renewal-refresh-standby-proved']);self.assertFalse(r.start_standby.call_args.kwargs['paired_transition']);self.assertTrue(r.start_standby.call_args.kwargs['paired_refresh'])
                self.assertEqual(sql.call_count,0 if failure in ('preflight','stop') else 1);write.assert_not_called();acl.assert_not_called()
                if failure in ('acl','projection'):r.start_standby.assert_not_called()
                if failure=='preflight':self.assertEqual(commands,[])
                elif failure in ('stop','acl','projection'):self.assertEqual([a[0] for a in commands],['update','stop'])
                else:self.assertEqual([a[0] for a in commands],['update','stop','rm'])

    def test_billing_contract_exact_delta_and_read_only_preflight(self):
        import copy,json,subprocess
        e=r.enrollment
        script=Path(__file__).resolve().parents[5]/'apps/zoebuild/scripts/zoebuild-hosted-renewal-privileges.cjs'
        code="const m=require(process.argv[1]);console.log(JSON.stringify({columns:m.hostedRenewalColumns(true),sql:m.SQL,flags:m.flags}))"
        after=json.loads(subprocess.check_output(['node','-e',code,str(script)]))
        before=copy.deepcopy(after)
        for table,cols in e.BILLING_ACL_DELTA.items():
            before['columns'][table]=[c for c in before['columns'][table] if c not in cols]
            if not before['columns'][table]:del before['columns'][table]
        self.assertEqual(e.billing_contract_delta(before,after),e.BILLING_ACL_DELTA)
        self.assertEqual(sum(map(len,e.BILLING_ACL_DELTA.values())),17)
        readonly=e.billing_acl_sql(before,after,'123')
        self.assertIn('BEGIN READ ONLY;',readonly);self.assertIn('ROLLBACK;',readonly)
        self.assertNotIn('GRANT SELECT',readonly);self.assertNotIn('COMMIT;',readonly)
        sql=e.billing_acl_sql(before,after,'123',commit=True)
        self.assertEqual(sql.count('GRANT SELECT ('),4);self.assertIn('COMMIT;',sql)
        self.assertIn(e.BILLING_HISTORY_BODY_SHA,sql);self.assertIn('NOT p.prosecdef',sql)
        for name,checksum in e.BILLING_MIGRATIONS.items():
            self.assertIn(name,sql);self.assertIn(checksum,sql)
        for forbidden in ('GRANT ALL','SECURITY DEFINER','ALTER ROLE','reviewedBy','evidenceReference','payload'):
            self.assertNotIn(forbidden,sql)
        for table,col in [('StripeEvent','payload'),('User','password')]:
            bad=copy.deepcopy(after);bad['columns'][table].append(col)
            with self.assertRaisesRegex(RuntimeError,'CONTRACT_DELTA'):e.billing_contract_delta(before,bad)
        bad=copy.deepcopy(after);bad['columns']['Subscription'].remove('trialEnd')
        with self.assertRaisesRegex(RuntimeError,'CONTRACT_DELTA'):e.billing_contract_delta(before,bad)
        with self.assertRaisesRegex(RuntimeError,'BASELINE_SCOPE'):e.billing_contract_delta(after,after)
        cfg={'runtime_policy':{'hosted_renewal':{'billing_acl_upgrade':True,'paired_domains':True,'refresh_service':True}}}
        with patch.object(r,'refresh_contract',return_value=(before,after)),patch.object(e,'read_private',return_value=b'fixture'),patch.object(e,'load_password'),patch.object(e,'psql') as dispatch,patch.object(r,'refresh_projection') as projection:
            self.assertEqual(r.refresh_preflight({},cfg,{'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'},{},'123'),(before,after))
            dispatch.assert_called_once_with(readonly,timeout=45);projection.assert_not_called()

    def test_domain_redirect_acl_requires_only_the_reviewed_nullable_column(self):
        import copy,json,subprocess
        import application_update as app
        e=r.enrollment
        script=Path(__file__).resolve().parents[5]/'apps/zoebuild/scripts/zoebuild-hosted-renewal-privileges.cjs'
        code="const m=require(process.argv[1]);console.log(JSON.stringify([false,true].map(mode=>({columns:m.hostedRenewalColumns(true,false,mode),sql:m.SQL,flags:m.flags}))))"
        before,after=json.loads(subprocess.check_output(['node','-e',code,str(script)]))
        self.assertEqual(e.domain_redirect_contract_delta(before,after),{'BuildProject':['domainRedirects']})
        read=e.domain_redirect_acl_sql(before,after,'123')
        self.assertIn('BEGIN READ ONLY;',read);self.assertIn('ROLLBACK;',read)
        self.assertNotIn('GRANT SELECT',read);self.assertNotIn('COMMIT;',read)
        sql=e.domain_redirect_acl_sql(before,after,'123',commit=True)
        self.assertEqual(sql.count('GRANT SELECT ('),1)
        self.assertIn('GRANT SELECT ("domainRedirects") ON TABLE public."BuildProject" TO zoebuild_hosted_renewal;',sql)
        self.assertIn(app.DOMAIN_REDIRECT_MIGRATION_SHA,sql)
        self.assertIn("atttypid='jsonb'::regtype",sql)
        self.assertIn('NOT attnotnull AND NOT atthasdef',sql)
        self.assertIn('COMMIT;',sql)
        bad=copy.deepcopy(after);bad['columns']['BuildProject'].append('seoSettings')
        with self.assertRaises(RuntimeError):e.domain_redirect_contract_delta(before,bad)
        bad=copy.deepcopy(after);bad['columns']['Subscription'].append('customerSecret')
        with self.assertRaisesRegex(RuntimeError,'CONTRACT_DELTA'):e.domain_redirect_contract_delta(before,bad)
        with self.assertRaises(RuntimeError):e.domain_redirect_contract_delta(after,after)

    def test_redirect_acl_environment_commit_order_and_no_replay(self):
        import json,subprocess
        from unittest.mock import Mock
        e=r.enrollment
        script=Path(__file__).resolve().parents[5]/'apps/zoebuild/scripts/zoebuild-hosted-renewal-privileges.cjs'
        code="const m=require(process.argv[1]);console.log(JSON.stringify([false,true].map(mode=>({columns:m.hostedRenewalColumns(true,false,mode),sql:m.SQL,flags:m.flags}))))"
        before,after=json.loads(subprocess.check_output(['node','-e',code,str(script)]))
        env={**{k:'fixture' for k in e.CANDIDATE_ENV},'NODE_ENV':'production','TSX_DISABLE_CACHE':'1',
             'ZOEBUILD_HOSTED_RENEWAL_SERVICE':'1','ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        secret='a'*64;original=e.env_bytes(env,secret);wanted={**env,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
        prior={'id':'b'*64,'image_id':'sha256:'+'c'*64,'started_at':'fixture','restart_count':0}
        row={'Id':prior['id'],'Image':prior['image_id'],'RestartCount':0,'Name':'/'+r.web.SERVICE,
             'State':{'StartedAt':'fixture','Running':False,'Status':'exited','ExitCode':0},
             'HostConfig':{'RestartPolicy':{'Name':'no'}}}
        ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'d'*64
        for failure in (None,'live-predecessor','uncertain-commit','projection'):
            data=[original];events=[];sql_calls=[]
            def sql(raw,**kw):
                sql_calls.append(raw)
                if 'COMMIT;' in raw and failure=='uncertain-commit':raise RuntimeError('unknown commit fixture')
            def write(path,raw,**kw):
                self.assertEqual(data[0],original)
                self.assertEqual(kw['expected'],e.digest(original))
                self.assertIn('renewal-redirect-acl-committed',events)
                data[0]=raw
            def projected(*_):
                self.assertEqual(data[0],e.env_bytes(wanted,secret))
                if failure=='projection':raise RuntimeError('projection fixture')
            actual={**row,'State':{**row['State'],'Running':True}} if failure=='live-predecessor' else row
            with patch.object(e,'safe_directory'),patch.object(e,'read_private',side_effect=lambda *_:data[0]),patch.object(e,'inspect',return_value=actual),patch.object(e,'psql',side_effect=sql),patch.object(r.peer,'atomic_bytes',side_effect=write),patch.object(e,'out',return_value=b'fixture'),patch.object(e,'projection',side_effect=projected):
                run=lambda:e.install_redirect_acl_environment(before,after,'123',env,ref,'e'*40,2,'f'*64,prior,lambda:None,lambda name,details:events.append(name))
                if failure:
                    with self.assertRaises(RuntimeError):run()
                    self.assertNotIn('renewal-redirect-projection-proved',events)
                    if failure=='live-predecessor':self.assertEqual(sql_calls,[])
                    if failure=='uncertain-commit':
                        self.assertEqual(data[0],original)
                        self.assertNotIn('renewal-redirect-acl-committed',events)
                    continue
                self.assertEqual(run(),wanted)
                self.assertEqual(len(sql_calls),2)
                self.assertIn('BEGIN READ ONLY;',sql_calls[0]);self.assertIn('COMMIT;',sql_calls[1])
                self.assertEqual(events,['renewal-redirect-acl-intent','renewal-redirect-acl-committed',
                    'renewal-redirect-environment-intent','renewal-redirect-environment-installed','renewal-redirect-projection-proved'])
                self.assertEqual(e.load_password(data[0],wanted),secret)

    def test_billing_refresh_journal_requires_complete_ordered_handoff(self):
        import application_update_activation as a
        names=['renewal-refresh-acl-preflight-proved','renewal-refresh-stop-intent','renewal-refresh-predecessor-stopped','renewal-refresh-billing-acl-intent','renewal-refresh-billing-acl-committed','renewal-refresh-projection-proved','renewal-refresh-remove-intent','renewal-refresh-standby-proved','renewal-handoff-proved']
        def state(events,owner='independent'):return {'events':[{'event':e} for e in events],'renewal_handoff':{'owner':owner}}
        a.routine_migration_dispatch_guard(state(names))
        for bad in (state(names[:-1]),state(list(reversed(names))),state(names+[names[3]]),state(names,'worker'),state(names+['renewal-refresh-projection-preflight-proved'])):
            with self.assertRaises(RuntimeError):a.routine_migration_dispatch_guard(bad)
        with self.assertRaises(RuntimeError):a.routine_rollback_migration_guard(state(names))

    def test_paired_refresh_rechecks_projection_before_peer_dispatch(self):
        cfg={'app':'new','release':'new-rev','runtime_policy':{'hosted_renewal':{'refresh_service':True,'paired_domains':True}}}
        prior={'image':'old','revision':'old-rev','domain_mode':'paired','key_sha256':r.sha(PUBLIC.encode())}
        doc={'evidence':{'renewal_retained_web':prior}}
        env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
        with patch.object(r,'diagnostics',return_value=Mock()),patch.object(r,'worker_identity',return_value={}),patch.object(r,'public_key',return_value=PUBLIC),patch.object(r,'check_retained_web_receipt'),patch.object(r,'retained_web_review'),patch.object(r.web,'original_worker',return_value={}),patch.object(r.enrollment,'env_from_worker',return_value=env),patch.object(r,'refresh_contract'),patch.object(r,'refresh_projection',side_effect=RuntimeError('fixture projection drift')) as projection,patch.object(r.subprocess,'Popen') as dispatch:
            with self.assertRaisesRegex(RuntimeError,'projection drift'):
                r.web_handoff(Path('/fixture'),{'PLATFORM_SYSTEM_ID':'123'},cfg,{},doc,{'fixture':{}},lambda:None,lambda *args:None)
            projection.assert_called_once_with(cfg,env,{'fixture':{}})
            dispatch.assert_not_called()

    def test_refresh_guard_uses_new_service_and_unchanged_environment(self):
        ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;new_ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'e'*64;rev='b'*40;new_rev='d'*40
        old={'id':'c'*64,'image_id':'sha256:'+'a'*64,'started_at':'old','restart_count':0};new={**old,'id':'f'*64,'image_id':'sha256:'+'e'*64,'started_at':'new'};coverage='d'*64;expected={'fixture':{}};prior={'image':ref,'revision':rev,'container':old,'key_sha256':r.sha(PUBLIC.encode()),'domain_mode':'canonical'};doc={'evidence':{'renewal_retained_web':prior}};cfg={'app':new_ref,'release':new_rev,'runtime_policy':{'hosted_renewal':{'refresh_service':True}}};env={'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'};proof={'schema':1,'container':new,'mode':'active','routes':1,'coverage_sha256':coverage};handoff={'owner':'independent','coverage':coverage,'container':new,'gateway_replaced':False}
        with patch.object(r.owner,'route_coverage',return_value=coverage),patch.object(r,'worker_identity',return_value={}),patch.object(r.web,'original_worker',return_value={}),patch.object(r.enrollment,'env_from_worker',return_value=env),patch.object(r.web,'retained_probe',return_value=proof) as probe,patch.object(r,'public_key',return_value=PUBLIC):
            guard=r.retained_web_guard({'PLATFORM_SYSTEM_ID':'123'},cfg,doc,expected,handoff);self.assertTrue(guard());self.assertEqual(probe.call_args.args,(new_ref,new_rev,env,new,1,coverage))
            with self.assertRaisesRegex(RuntimeError,'RETAINED_WEB_HANDOFF'):r.retained_web_guard({'PLATFORM_SYSTEM_ID':'123'},cfg,doc,expected,{**handoff,'container':old})

    def test_diagnostics_never_persist_raw_exception_values(self):
        import json
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);trace=r.diagnostics(root,'handoff')
            try:r.need(False,'RENEWAL_PREFLIGHT_MODE')
            except RuntimeError as exc:trace('fixture',exc)
            try:raise RuntimeError('postgres://admin:secret@db/private')
            except RuntimeError as exc:trace('fixture',exc)
            try:raise RuntimeError('RENEWAL_FAKE_SECRET_TOKEN')
            except RuntimeError as exc:trace('fixture',exc)
            raw=(root/'renewal-handoff-diagnostics.json').read_text();doc=json.loads(raw)
            self.assertEqual(doc['entries'][0]['failure']['code'],'RENEWAL_PREFLIGHT_MODE')
            self.assertEqual(doc['entries'][1]['failure']['code'],'RuntimeError')
            self.assertNotIn('postgres://',raw);self.assertNotIn('secret@',raw);self.assertNotIn('RENEWAL_FAKE_SECRET_TOKEN',raw)

    def test_retained_probe_retry_transient_only(self):
        args=('ref','revision',{}, {},2,'a'*64)
        with patch.object(r.web,'retained_probe',side_effect=[RuntimeError('RENEWAL_COMMAND_FAILED'),{'proof':True}]) as probe:
            self.assertEqual(r.retained_probe_retry(*args),{'proof':True})
            self.assertEqual(probe.call_count,2)
        with patch.object(r.web,'retained_probe',side_effect=RuntimeError('RENEWAL_WEB_SERVICE_DRIFT')) as probe:
            with self.assertRaisesRegex(RuntimeError,'SERVICE_DRIFT'):r.retained_probe_retry(*args)
            probe.assert_called_once()
        with patch.object(r.web,'retained_probe') as probe:
            with self.assertRaisesRegex(RuntimeError,'PROBE_DEADLINE'):r.retained_probe_retry(*args,deadline=time.monotonic()-1)
            probe.assert_not_called()

    def test_retained_review_requires_exact_receipt(self):
        trace=Mock();doc={'evidence':{'renewal_retained_web':{'fixture':1}}}
        with patch.object(r,'check_retained_web_receipt'),patch.object(r,'existing_web',return_value={'fixture':1}):
            self.assertEqual(r.retained_web_review(None,{}, {},doc,{},trace),{'fixture':1})
        with patch.object(r,'check_retained_web_receipt'),patch.object(r,'existing_web',return_value={'fixture':2}):
            with self.assertRaisesRegex(RuntimeError,'RETAINED_WEB_DRIFT'):r.retained_web_review(None,{}, {},doc,{},trace)
            self.assertEqual(trace.call_args.args[0],'retained-web-review-failed')

    def test_retained_preflight_runs_without_handoff(self):
        import application_update_activation as act
        doc={'evidence':{'renewal_retained_web':{'fixture':1},'retained_publications':{'fixture':2}}}
        with patch.object(r,'replacement_mode',return_value=None),patch.object(act,'retained_active',return_value={'p':{}}),patch.object(r,'retained_web_review') as review,patch.object(r,'web_handoff') as handoff:
            act.routine_paired_preflight(None,{}, {},{},'web',{},doc)
            review.assert_called_once_with(None,{}, {},doc,{'p':{}})
            handoff.assert_not_called()
            review.side_effect=RuntimeError('RENEWAL_RETAINED_WEB_DRIFT')
            with self.assertRaisesRegex(RuntimeError,'RETAINED_WEB_DRIFT'):act.routine_paired_preflight(None,{}, {},{},'web',{},doc)
            handoff.assert_not_called()

    def test_profile(self):
        data=r.source_profile();self.assertIn(b'zoebuild-hosted-renewal:',data);self.assertNotIn(b'zoebuild-generation-worker:',data);self.assertEqual(data.count(b'external: true'),2);self.assertEqual(data,r.source_profile())
        self.assertEqual(r.enrollment.ROOT,r.enrollment.STATE/'hosted-renewal')
        self.assertIn(b'path: /var/lib/zoebuild-deploy/hosted-renewal/application.env\n',data)
        self.assertIn(b'source: /var/lib/zoebuild-deploy/hosted-renewal/ssh_key\n',data)
        self.assertNotIn(str(r.enrollment.LEGACY_ROOT).encode(),data)
        source=(r.HERE.parents[2]/'web/docker-compose.zoebuild.yml').read_bytes()
        self.assertIn(b'    tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"]\n',data)
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_COMPOSE_TMPFS_SCOPE'):
            r.profile_bytes(source.replace(b'tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"]',b'tmpfs: [/tmp:rw,noexec,nosuid,size=64m]'))
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_COMPOSE_CREDENTIAL_PATH_SCOPE'):
            r.profile_bytes(source.replace(str(r.enrollment.LEGACY_ROOT/'ssh_key').encode(),b'/tmp/unknown-key'))

    def v154_fixture(self):
        from types import SimpleNamespace as NS
        import copy
        routes={'project-db':{'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,
            'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'fixture','hostname':'example.test'}}
        container={'id':'c'*64,'image_id':'sha256:'+'d'*64,'started_at':'fixture','restart_count':0}
        db={'schema':1,'routes':1,'databaseCoverage':{'projects':['project-db'],'sha256':'e'*64},
            'routeCoverage':r.owner.route_coverage(routes,database_projects=['project-db']),
            'renewalImage':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'f'*64,'renewalRevision':'1'*40,
            'serviceIdentity':container,'activationAuthorized':False,'productionMutated':False}
        target={'controller_pins':r.a.V154_CONTROLLER_PINS,'bundle_sha256':'2'*64}
        cfg={'runtime_policy':{'database_rollout':db,'hosted_renewal':{'paired_domains':True},'v154_controller_transition':target}}
        expected={'active':routes,'controller':str(r.controller_path(r.a.RPC_TRANSPORT_PRIOR_PINS)),
                  'controllerPins':r.a.RPC_TRANSPORT_PRIOR_PINS}
        selected=r.controller_path(r.a.V154_CONTROLLER_PINS)
        review={'controller':str(selected),'bundle_sha256':target['bundle_sha256'],'gateway':{'fixture':True}}
        doc={'release':cfg,'evidence':{'retained_hosting':expected,'renewal_retained_infra':True,'v154_gateway_preflight':review}}
        reply={'schema':1,'container':container,'mode':'active','routes':1,'coverage_sha256':db['routeCoverage'],
               'database_count':1,'database_coverage_sha256':db['databaseCoverage']['sha256']}
        return NS(cfg=cfg,expected=expected,doc=doc,db=db,container=container,selected=selected,target=target,review=review,reply=reply)

    def test_v154_handoff_reuses_exact_controller_and_live_database_callback(self):
        from unittest.mock import call
        x=self.v154_fixture();server=Mock();server.ask.return_value=x.reply;fence=Mock();record=Mock();receipt={'reviewed':True}
        def switch(*args,**kw):
            self.assertEqual(args[:9],(None,{},x.expected,Path(x.expected['controller']),r.a.RPC_TRANSPORT_PRIOR_PINS,
                            r.a.V154_CONTROLLER_PINS,Path('/fixture/bundle'),x.target['bundle_sha256'],Path('/fixture/run')))
            self.assertEqual(kw,{'database_rollout':x.db});self.assertIs(args[10],record)
            args[9]();return receipt
        with patch.object(r,'v154_bundle',return_value=(Path('/fixture/bundle'),x.selected)), \
             patch.object(r,'v154_preparation',return_value=x.review) as preflight, \
             patch.object(r.gateway,'switch_redirect_protocol',side_effect=switch) as mutate, \
             patch.object(r,'redirect_selected') as verify:
            self.assertEqual(r.v154_handoff(None,{},x.cfg,x.doc,server,fence,record,x.container,PUBLIC,Path('/fixture/run')),receipt)
            mutate.assert_called_once();verify.assert_called_once_with(None,{},x.cfg,x.expected,receipt,PUBLIC)
            request=r.retained_active_request(x.cfg,x.expected['active'])
            self.assertEqual(server.ask.call_args_list,[call('active',request,timeout=10)]*4)
            self.assertEqual(fence.call_count,4);preflight.assert_called_once()

    def test_v154_handoff_denies_wrong_renewal_identity_or_preflight(self):
        import copy
        x=self.v154_fixture();server=Mock();server.ask.return_value=x.reply;fence=Mock();record=Mock()
        with patch.object(r,'v154_bundle',return_value=(Path('/fixture/bundle'),x.selected)), \
             patch.object(r,'v154_preparation',return_value=x.review) as preflight, \
             patch.object(r.gateway,'switch_redirect_protocol') as mutate,patch.object(r,'redirect_selected'):
            def run(container=None):return r.v154_handoff(None,{},x.cfg,x.doc,server,fence,record,container or x.container,PUBLIC,Path('/fixture/run'))
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_V154_RETAINED_SCOPE'):run({**x.container,'restart_count':1})
            server.ask.return_value={**x.reply,'database_coverage_sha256':'0'*64}
            with self.assertRaises(RuntimeError):run()
            server.ask.return_value=x.reply;preflight.return_value={**x.review,'bundle_sha256':'0'*64}
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_V154_PREPARATION_DRIFT'):run()
            preflight.return_value=x.review
            wrong=copy.deepcopy(x.cfg);wrong['runtime_policy']['v154_controller_transition']['controller_pins']=r.a.RPC_TRANSPORT_NEXT_PINS
            with self.assertRaisesRegex(RuntimeError,'V154_CONTROLLER_POLICY'):r.v154_transition(wrong)
            mutate.assert_not_called()

    def test_v154_selected_and_static_proofs_keep_database_scope(self):
        x=self.v154_fixture();receipt={'gateway':{'candidate_unit_sha256':'2'*64,'process':{}},'after':{'fixture':True}}
        auth=Mock();auth.read_bytes.return_value=b'fixture';p=Mock();observed=receipt['after'];scope={'database_coverage':x.db['databaseCoverage']}
        with patch.object(r,'redirect_control_selected',return_value=(p,x.selected,auth,b'fixture')), \
             patch.object(r.hosting,'retained_platform_snapshot',return_value=observed) as snapshot, \
             patch.object(r.gateway,'stable') as stable,patch.object(r.gateway,'same'),patch.object(r.gateway,'probe'), \
             patch.object(r.os.path,'lexists',return_value=False),patch.object(r.owner,'marker',return_value=b'independent\n'), \
             patch.object(r.control,'fresh_grants') as grants,patch.object(r.hosting,'validate_static_selected_snapshot') as selected:
            self.assertEqual(r.redirect_selected(None,{'HOSTING_DOMAIN':'fixture'},x.cfg,x.expected,receipt),observed)
            stable.assert_called_once_with(x.expected,observed,r.sha(b'fixture'),'2'*64,r.a.V154_CONTROLLER_PINS,x.selected)
            snapshot.assert_called_with(None,{'HOSTING_DOMAIN':'fixture'},verify=True,**scope)
            grants.assert_called_with(p,x.selected,x.expected['active'],min_remaining=1000,timeout=6,**scope)
            plan={'version':2,'databaseCoverage':x.db['databaseCoverage']}
            self.assertEqual(r.redirect_static_selected(None,{},x.cfg,x.expected,receipt,plan,'3'*64),observed)
            snapshot.assert_called_with(None,{},verify=True,**scope)
            selected.assert_called_once_with(plan,receipt['after'],observed,policy_sha256='3'*64)
            grants.assert_called_with(p,x.selected,x.expected['active'],min_remaining=1000,timeout=6,**scope)
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_V154_STATIC_DATABASE_SCOPE'):
                r.redirect_static_selected(None,{},x.cfg,x.expected,receipt,{'version':1},'3'*64)

    def test_v154_retained_proof_dispatch_and_activation_gate(self):
        import application_update_activation as tx
        x=self.v154_fixture();receipt={'fixture':True}
        handoff={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},
                 'snapshot_sha256':r.sha(r.canonical(x.expected)),'redirect_gateway':receipt}
        self.assertTrue(r.controller_transition(x.cfg))
        with patch.object(r.owner,'marker',return_value=b'independent\n'),patch.object(r,'redirect_selected') as verify:
            r.retained_proof(None,{},x.doc,handoff)
            verify.assert_called_once_with(None,{},x.cfg,x.expected,receipt)
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_REDIRECT_HANDOFF_SCOPE'):
                r.retained_proof(None,{},x.doc,{k:v for k,v in handoff.items() if k!='redirect_gateway'})
        with self.assertRaisesRegex(RuntimeError,'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED'):
            tx.routine_approval({},x.cfg)

if __name__=='__main__':unittest.main(verbosity=2)
