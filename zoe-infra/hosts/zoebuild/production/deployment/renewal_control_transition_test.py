"""Local transaction sequencing fixtures; no SSH, Docker or production writes."""
import base64,contextlib,copy,io,json,os,pathlib,struct,sys,tempfile,unittest
from types import SimpleNamespace
from unittest.mock import patch,Mock
import renewal_control_transition as t

OLD='/opt/zoebuild-hosting-'+'a'*16
NEW='/opt/zoebuild-hosting-'+'b'*16

def key(byte):return base64.b64encode(struct.pack('>I',11)+b'ssh-ed25519'+struct.pack('>I',32)+byte*32).decode()
GENERAL=key(b'a');PUBLIC='ssh-ed25519 '+key(b'b')+' zoebuild-hosted-renewal'
ORIGINAL=f'# retained\nrestrict,command="/usr/bin/python3 -B {OLD}/{t.CONTROL} --ssh" ssh-ed25519 {GENERAL} worker\n'.encode()

class Transition(unittest.TestCase):
    def test_scoped_key_delta(self):
        out=t.candidate_keys(ORIGINAL,OLD,NEW,PUBLIC)
        self.assertEqual(out.count(b'--ssh-renewal"'),1);self.assertEqual(out.count(b'--ssh"'),1);self.assertNotIn(OLD.encode(),out);self.assertTrue(out.startswith(b'# retained\n'));self.assertIn(GENERAL.encode(),out)
        for original,public in ((ORIGINAL,PUBLIC.replace(key(b'b'),GENERAL)),(ORIGINAL,PUBLIC+' extra'),(ORIGINAL,b'bad'),(ORIGINAL.replace(b'restrict,',b''),PUBLIC),(ORIGINAL+ORIGINAL,PUBLIC),(ORIGINAL,PUBLIC.replace(key(b'b'),'AAAA'))):
            with self.assertRaises((RuntimeError,ValueError)):t.candidate_keys(original,OLD,NEW,public)
    def test_live_source_restriction_preserved(self):
        prefix=b'from="45.137.194.202",'
        original=ORIGINAL.replace(b'restrict,',prefix+b'restrict,',1)
        expected=original.replace(OLD.encode(),NEW.encode(),1)
        self.assertEqual(t.initial_key_rewrite(original,OLD,NEW),expected)
        out=t.candidate_keys(original,OLD,NEW,PUBLIC)
        self.assertTrue(out.startswith(expected));self.assertEqual(out.count(prefix),1)
        self.assertEqual(t.h.rewrite_control_keys(out,NEW,OLD).splitlines(keepends=True)[:2],original.splitlines(keepends=True))
        for invalid in (b'from="*",',b'from="45.137.194.202/24",',b'from="45.137.194.202,1.2.3.4",',b'from="999.137.194.202",',b'from="45.137.194.202",agent-forwarding,',b'from="45.137.194.202",from="1.2.3.4",'):
            with self.assertRaisesRegex(RuntimeError,'HOSTING_UPGRADE_SSH_SCOPE'):
                t.initial_key_rewrite(original.replace(prefix,invalid),OLD,NEW)
        with self.assertRaisesRegex(RuntimeError,'HOSTING_UPGRADE_SSH_SCOPE'):
            t.h.rewrite_control_keys(out.replace(b'\nrestrict,',b'\n'+prefix+b'restrict,'),NEW,OLD)
        with self.assertRaisesRegex(RuntimeError,'RENEWAL_CONTROL_EXISTING_KEY_SCOPE'):
            t.initial_key_rewrite(out,NEW,OLD)
    def test_actual_gateway_grant_binding_includes_custom_domains(self):
        # Execute the real read-only proof against a real committed grant fixture.
        directory=pathlib.Path(__file__).resolve().parents[2]/'publish-control';old=list(sys.path);sys.path.insert(0,str(directory))
        try:
            import production_runtime as runtime,production_route_grants as grants
            from production_gateway_test import ProductionGateway
            f=ProductionGateway();f.setUp()
            try:
                f.commit();identity={k:f.grant[k] for k in t.ROUTE_IDENTITY_FIELDS};expected={f.project:identity}
                def observe(expected):
                    output=io.StringIO()
                    with patch.object(runtime,'guard',return_value=(f.cfg,SimpleNamespace(pw_dir=f.home,pw_uid=os.getuid()))),patch.object(sys,'argv',['-c',str(directory),json.dumps(expected)]),contextlib.redirect_stdout(output):
                        exec(compile(t.GRANT_READ,'grant-read','exec'),{'__name__':'fixture'})
                    return json.loads(output.getvalue())
                grants.install(f.root,f.entry,f.grant);self.assertIn(f.project,observe(expected))
                pair=['example.net','www.example.net'];paired={**f.grant,'customHostnames':pair,'redirectCustomHostname':pair[1],'issuedAtMs':f.now+1,'expiresAtMs':f.now+10001};grants.install(f.root,f.entry,paired)
                full={f.project:{**identity,'customHostnames':pair,'redirectCustomHostname':pair[1]}}
                self.assertIn(f.project,observe(full))
                for wrong in (expected,{f.project:{**identity,'customHostnames':pair,'redirectCustomHostname':pair[0]}},{f.project:{**identity,'customHostnames':pair,'redirectCustomHostname':None}},{f.project:{**identity,'customHostnames':[pair[0]],'redirectCustomHostname':None}}):
                    with self.assertRaisesRegex(Exception,'RENEWAL_CONTROL_GRANT_IDENTITY'):observe(wrong)
                revoked={**f.grant,'issuedAtMs':f.now+2,'expiresAtMs':f.now+10002};grants.install(f.root,f.entry,revoked)
                self.assertIn(f.project,observe(expected))
                with self.assertRaisesRegex(Exception,'RENEWAL_CONTROL_GRANT_IDENTITY'):observe(full)
                for offset,branding in ((3,True),(4,False)):
                    branded={**revoked,'showZoeBuildBranding':branding,'issuedAtMs':f.now+offset,'expiresAtMs':f.now+10000+offset};grants.install(f.root,f.entry,branded)
                    branded_expected={f.project:{**identity,'customHostnames':[],'redirectCustomHostname':None,'showZoeBuildBranding':branding}}
                    self.assertIn(f.project,observe(branded_expected))
                    for wrong in (expected,{f.project:{**branded_expected[f.project],'showZoeBuildBranding':not branding}}):
                        with self.assertRaisesRegex(Exception,'RENEWAL_CONTROL_GRANT_IDENTITY'):observe(wrong)
                # The branded projection must not silently accept a legacy grant.
                grants.install(f.root,f.entry,{**revoked,'issuedAtMs':f.now+5,'expiresAtMs':f.now+10005})
                with self.assertRaisesRegex(Exception,'RENEWAL_CONTROL_GRANT_IDENTITY'):observe(branded_expected)
            finally:f.doCleanups()
        finally:sys.path[:]=old

    def test_independent_redirect_coverage_binds_exact_source_and_destination(self):
        identity={k:'fixture' for k in t.ROUTE_IDENTITY_FIELDS};identity['hostname']='app.sites.zoebuild.test'
        self.assertEqual(t.route_identity_fields(identity),[])
        rules=[[identity['hostname'],'external.com','external']]
        self.assertEqual(t.route_identity_fields({**identity,'domainRedirects':rules}),[['domain-redirects-v1',rules]])
        rules=[['customer.com',identity['hostname'],'project']]
        full={**identity,'customHostnames':['customer.com'],'redirectCustomHostname':None,'domainRedirects':rules}
        self.assertEqual(t.route_identity_fields(full),[['customer.com'],None,['domain-redirects-v1',rules]])
        with self.assertRaises(RuntimeError):t.route_identity_fields({**full,'domainRedirects':[['foreign.com','external.com','external']]})
        with self.assertRaises(RuntimeError):t.route_identity_fields({**full,'redirectCustomHostname':'customer.com'})

    def test_independent_multi_domain_coverage(self):
        identity={k:'fixture' for k in t.ROUTE_IDENTITY_FIELDS};identity['hostname']='app.sites.zoebuild.test'
        hosts=sorted(f'alias{i}.customer.com' for i in range(t.MAX_CUSTOM_HOSTS))
        rules=sorted([[host,'target.example.net','external'] for host in [identity['hostname'],*hosts]])
        full={**identity,'customHostnames':hosts,'redirectCustomHostname':None,'domainRedirects':rules}
        self.assertEqual(t.route_identity_fields(full),[hosts,None,['domain-redirects-v1',rules]])
        with self.assertRaises(RuntimeError):t.route_identity_fields({**full,'customHostnames':sorted(hosts+['extra.customer.com'])})
        with self.assertRaises(RuntimeError):t.route_identity_fields({k:v for k,v in full.items() if k!='domainRedirects'})

    def test_real_committed_database_grant_proof(self):
        directory=pathlib.Path(__file__).resolve().parents[2]/'publish-control';old=list(sys.path);sys.path.insert(0,str(directory))
        try:
            import production_runtime as runtime,production_route_grants as routes,production_runtime_grants as grants
            from production_gateway_test import ProductionGateway
            f=ProductionGateway();f.setUp()
            try:
                f.entry['databaseRequired']=True;f.commit();route={**f.grant,'databaseRequired':True};routes.install(f.root,f.entry,route)
                grant={k:v for k,v in route.items() if k not in ('activatedAt','databaseRequired','customHostnames')}
                grant.update(sourceOperationId=route['operationId'],phase='committed',activationToken=route['activatedAt'],resourceId='resource-fixture',allocationId='a'*32,clusterSystemId='12345');grant['database']=grants.derive_database(f.project,grant['allocationId'])
                grants.install(f.root,f.entry,grant)
                bridge=f.root/grant['objectSha256']/'database-runtime';bridge.parent.mkdir(mode=0o700,exist_ok=True);bridge.mkdir(mode=0o700);target=bridge/'target.json';target.write_text(json.dumps({'binding':grants.source_binding(grant)}));target.chmod(0o600)
                def observe(projects):
                    output=io.StringIO()
                    with patch.object(runtime,'guard',return_value=(f.cfg,SimpleNamespace(pw_dir=f.home,pw_uid=os.getuid()))),patch.object(sys,'argv',['-c',str(directory),json.dumps(projects),json.dumps(t.DATABASE_COVERAGE_FIELDS)]),contextlib.redirect_stdout(output):
                        exec(compile(t.DATABASE_GRANT_READ,'database-grant-read','exec'),{'__name__':'fixture'})
                    return json.loads(output.getvalue())
                expected=t.database_coverage([grant]);self.assertEqual(observe([f.project])['sha256'],expected)
                identity={k:route[k] for k in t.ROUTE_IDENTITY_FIELDS}
                def observe_routes(projects):
                    output=io.StringIO()
                    with patch.object(runtime,'guard',return_value=(f.cfg,SimpleNamespace(pw_dir=f.home,pw_uid=os.getuid()))),patch.object(sys,'argv',['-c',str(directory),json.dumps({f.project:identity}),json.dumps(projects)]),contextlib.redirect_stdout(output):
                        exec(compile(t.GRANT_READ,'db-aware-route-read','exec'),{'__name__':'fixture'})
                    return json.loads(output.getvalue())
                self.assertEqual(set(observe_routes([f.project])),{f.project})
                for projects in ([],['other-project'],[f.project,f.project]):
                    with self.assertRaisesRegex(RuntimeError,'RENEWAL_CONTROL_DATABASE_SCOPE'):observe_routes(projects)

                for projects in ([],[f.project,f.project],['other-project']):
                    with self.assertRaises(RuntimeError):observe(projects)
                before=target.read_bytes();target.write_text(json.dumps({'binding':{**grants.source_binding(grant),'resourceId':'other-resource'}}))
                with self.assertRaisesRegex(RuntimeError,'RENEWAL_DATABASE_RETAINED_BINDING'):observe([f.project])
                target.write_bytes(before)
                # A legitimate renewal changes times but not immutable coverage.
                newer={**grant,'issuedAtMs':f.now+1,'expiresAtMs':f.now+10001};grants.install(f.root,f.entry,newer)
                self.assertEqual(observe([f.project])['sha256'],expected)
                self.assertEqual(observe([f.project])['times'][f.project]['issuedAtMs'],f.now+1)
            finally:f.doCleanups()
        finally:sys.path[:]=old

    def test_database_handoff_requires_fresh_route_and_database_leases(self):
        coverage={'projects':['project-db'],'sha256':'a'*64}
        route={'issuedAtMs':24000,'expiresAtMs':34000}
        db={'issuedAtMs':23000,'expiresAtMs':33000}
        stale={'issuedAtMs':20000,'expiresAtMs':30000}
        valid={'routes':{'project-db':route},'database':{'project-db':db}}
        for invalid in ({**valid,'routes':{'project-db':stale}},
                        {**valid,'database':{'project-db':stale}},
                        {**valid,'database':{'project-db':{'issuedAtMs':26000,'expiresAtMs':36000}}},
                        {**valid,'database':{'project-db':{'issuedAtMs':21000,'expiresAtMs':31000}}}):
            with self.subTest(invalid=invalid),patch.object(t.time,'monotonic',side_effect=[0,0,2]),patch.object(t.time,'time_ns',return_value=25000000000),patch.object(t.time,'sleep'),patch.object(t,'database_rollout_grant_window',return_value=invalid),patch.object(t,'grant_times') as legacy:
                with self.assertRaisesRegex(RuntimeError,'FRESH_GRANT_TIMEOUT'):
                    t.fresh_grants(None,NEW,{},after_ms=20000,min_remaining=6000,timeout=1,database_coverage=coverage)
                legacy.assert_not_called()
        with patch.object(t.time,'time_ns',return_value=25000000000),patch.object(t,'database_rollout_grant_window',return_value=valid) as read,patch.object(t,'grant_times') as legacy:
            self.assertEqual(t.fresh_grants(None,NEW,{},after_ms=20000,database_coverage=coverage),valid)
            read.assert_called_once_with(None,NEW,{},coverage);legacy.assert_not_called()

    def test_snapshot_only_authorized_key_changes(self):
        auth=pathlib.Path('/home/fixture/.ssh/authorized_keys');expected={'active':{'p':{}},'containers':{'c':['image','start',True,0,{}]},'configSha256':{str(auth):'old','unit':'unit'},'gatewayProcessSha256':'same'}
        candidate=copy.deepcopy(expected);candidate['configSha256'][str(auth)]='new';t.retained_equal(expected,candidate,auth,'new')
        for k,v in (('active',{}),('containers',{}),('gatewayProcessSha256','changed'),('configSha256',{str(auth):'new','unit':'changed'})):
            with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):t.retained_equal(expected,{**candidate,k:v},auth,'new')
    def test_journalled_sequence_and_protocol_denial(self):
        for denied in (False,True):
            with self.subTest(denied=denied),tempfile.TemporaryDirectory() as tmp:
                root=pathlib.Path(tmp);auth=root/'authorized_keys';auth.write_bytes(ORIGINAL)
                replacement=t.candidate_keys(ORIGINAL,OLD,NEW,PUBLIC);expected={'controller':OLD,'controllerPins':{'controller/'+t.CONTROL:'c'*64},'active':{'fixture':{}},'configSha256':{str(auth):t.sha(ORIGINAL)},'gatewayProcessSha256':'retained','containers':{'runtime':['same']}}
                plan={'expected':expected,'bundle_sha256':'d'*64,'public_key':PUBLIC,'new_controller':NEW,'authorized_keys':str(auth),'old_auth_sha256':t.sha(ORIGINAL),'new_auth_sha256':t.sha(replacement)}
                p=SimpleNamespace(pw_uid=123,pw_name='fixture',pw_dir=tmp);events=[]
                def snapshot(*args,**kw):return {**expected,'configSha256':{str(auth):t.sha(auth.read_bytes())}}
                def replace(path,old,new,owners):self.assertEqual(path.read_bytes(),old);path.write_bytes(new);events.append('replace')
                def protocol():
                    events.append('protocol')
                    if denied:raise RuntimeError('fixture-protocol-denied')
                def record(phase,meta):events.append(phase)
                with patch.object(t,'prepare',return_value=plan),patch.object(t.a,'safe_root'),patch.object(t.a,'rootless',return_value=(p,[])),patch.object(t.h,'install_controller',side_effect=lambda *x:events.append('install')),patch.object(t.h,'bundle_files',return_value={}),patch.object(t.h,'retained_platform_snapshot',side_effect=snapshot),patch.object(t.h,'replace_exact',side_effect=replace),patch.object(t,'fresh_grants',return_value={}),patch.object(t,'owner_is_worker',return_value=True),patch.object(t,'mode_exact',side_effect=lambda *x:events.append('revoke')),patch.object(t,'old_processes_drained',side_effect=lambda *x:events.append('drain')):
                    if denied:
                        with self.assertRaisesRegex(RuntimeError,'fixture-protocol-denied'):t.apply(None,{},plan,None,{},root,lambda:None,protocol,record)
                        self.assertNotIn('revoke',events);self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'keys-selected')
                    else:
                        proof=t.apply(None,{},plan,None,{},root,lambda:None,protocol,record);self.assertEqual(proof['owner'],'worker');self.assertFalse(proof['activation_authorized']);self.assertFalse(proof['gateway_replaced']);self.assertFalse(proof['customer_containers_replaced'])
                        self.assertLess(events.index('occupied-control-install-intent'),events.index('install'));self.assertLess(events.index('occupied-control-keys-intent'),events.index('replace'));self.assertLess(events.index('protocol'),events.index('revoke'));self.assertLess(events.index('revoke'),events.index('drain'))
                        self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'enrolled-worker-retained')
                    self.assertEqual((root/'occupied-renewal-control/original-authorized-keys').read_bytes(),ORIGINAL)
                    with self.assertRaisesRegex(RuntimeError,'PRIOR_ATTEMPT_RECONCILE|KEY_DRIFT'):t.apply(None,{},plan,None,{},root,lambda:None,protocol,record)
                    with patch.object(t.h,'safe_file',return_value=SimpleNamespace(st_mode=0o600 if not denied else 0o644)):
                        t.rollback(None,{},plan,root,lambda:None,record)
                    self.assertEqual(auth.read_bytes(),ORIGINAL);self.assertEqual(t.engine.read(root/'occupied-renewal-control/journal.json')['phase'],'rolled-back')

if __name__=='__main__':unittest.main(verbosity=2)
