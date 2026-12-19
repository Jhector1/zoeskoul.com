"""Owner marker and lock fixtures; production paths are never opened."""
import fcntl,json,os,pathlib,subprocess,tempfile,time,unittest
from types import SimpleNamespace
from unittest.mock import patch
import renewal_owner_transition as t

class OwnerTransition(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name).resolve();self.uid=os.getuid();self.owner=self.root/'renewal-owner';self.lock=self.root/t.LOCK_NAME
        self.lock.touch(mode=0o600);os.chmod(self.lock,0o600)
    def test_exact_marker_roundtrip(self):
        self.assertIsNone(t.marker(self.owner,self.uid))
        t.set_marker(self.owner,None,b'independent\n',self.uid)
        self.assertEqual(t.marker(self.owner,self.uid),b'independent\n')
        with self.assertRaisesRegex(RuntimeError,'MARKER_DRIFT'):t.set_marker(self.owner,None,b'worker\n',self.uid)
        t.set_marker(self.owner,b'independent\n',None,self.uid)
        self.assertFalse(self.owner.exists())
        t.set_marker(self.owner,None,b'worker\n',self.uid);t.set_marker(self.owner,b'worker\n',b'independent\n',self.uid);t.set_marker(self.owner,b'independent\n',b'worker\n',self.uid)
        self.assertEqual(t.marker(self.owner,self.uid),b'worker\n')
        os.chmod(self.owner,0o666)
        with self.assertRaisesRegex(RuntimeError,'MARKER'):t.marker(self.owner,self.uid)
        self.owner.unlink();self.owner.symlink_to(self.lock)
        with self.assertRaises(OSError):t.marker(self.owner,self.uid)
    def test_exclusive_is_the_same_inode_and_bounded(self):
        fd=os.open(self.lock,os.O_RDWR)
        try:
            fcntl.flock(fd,fcntl.LOCK_SH)
            start=time.monotonic()
            with self.assertRaisesRegex(RuntimeError,'LOCK_BUSY'):
                with t.exclusive(self.root,self.uid,.07):pass
            self.assertLess(time.monotonic()-start,1)
            fcntl.flock(fd,fcntl.LOCK_UN)
            with t.exclusive(self.root,self.uid) as same:
                same()
                with self.assertRaises(BlockingIOError):fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
            fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
        finally:os.close(fd)
        os.chmod(self.lock,0o644)
        with self.assertRaisesRegex(RuntimeError,'LOCK_SCOPE'):
            with t.exclusive(self.root,self.uid):pass
    def test_lock_replacement_denied(self):
        with self.assertRaisesRegex(RuntimeError,'LOCK_REPLACED'):
            with t.exclusive(self.root,self.uid) as same:
                self.lock.rename(self.root/'old-lock');self.lock.touch(mode=0o600);same()
    def test_exact_grant_window(self):
        times={'project':{'issuedAtMs':100,'expiresAtMs':10100}}
        self.assertEqual(t.grant_window(times,{'project':{}},1000,7000,99),10100)
        for args in ((times,{},1000,7000,99),(times,{'project':{}},5000,7000,99),(times,{'project':{}},1000,7000,100),({'project':{'issuedAtMs':100,'expiresAtMs':10001}},{'project':{}},1000,7000,99)):
            with self.assertRaisesRegex(RuntimeError,'GRANT_'):t.grant_window(*args)
    def test_cross_language_route_coverage(self):
        # Run the actual TypeScript function with Node's native type stripping.
        # The fixture intentionally varies alias order, redirects and revocation.
        identity={'operationId':'operation-fixture','deploymentId':'deployment-fixture','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'fixture.sites.zoebuild.test'}
        expected={'project-fixture':identity};legacy=t.control.sha(t.control.canonical([['project-fixture',*identity.values(),False]]))
        self.assertEqual(t.route_coverage(expected),legacy)
        cases=[identity,{**identity,'customHostnames':['example.net'],'redirectCustomHostname':None},{**identity,'customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net'},{**identity,'customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'example.net'},{**identity,'customHostnames':['example.net','www.example.net'],'redirectCustomHostname':None}]
        cases.extend({**v,'customHostnames':v.get('customHostnames',[]),'redirectCustomHostname':v.get('redirectCustomHostname'),'showZoeBuildBranding':branding} for v in list(cases) for branding in (True,False))
        cases.extend({**v,'customHostnames':v.get('customHostnames',[]),'redirectCustomHostname':v.get('redirectCustomHostname'),'socialImagePath':'/images/share.png'} for v in list(cases))
        rows=[{**v,'projectId':'project-fixture','databaseRequired':False,'customHostnames':list(reversed(v.get('customHostnames',[])))} for v in cases]
        root=pathlib.Path(__file__).resolve().parents[5];source=root/'apps/zoebuild/src/lib/build/hostedRenewalCoverage.ts'
        js="import {hostedRouteCoverage} from "+json.dumps(source.as_uri())+";console.log(JSON.stringify(JSON.parse(process.argv[1]).map(g=>hostedRouteCoverage([g]))));"
        result=json.loads(subprocess.check_output(['node','--experimental-strip-types','--input-type=module','-e',js,json.dumps(rows)],stderr=subprocess.DEVNULL,timeout=20))
        self.assertEqual(result,[t.route_coverage({'project-fixture':v}) for v in cases]);self.assertEqual(len(set(result)),len(cases))
        for domains,redirect in (([],'example.net'),(['example.net','other.net'],None),(['example.net','example.net'],None),(['zoebuild.site'],None),(['example.net'],'example.net'),(['www.example.net','example.net'],None),(['example.net','www.example.net'],'other.net')):
            with self.subTest(domains=domains,redirect=redirect),self.assertRaises(RuntimeError):t.route_coverage({'project-fixture':{**identity,'customHostnames':domains,'redirectCustomHostname':redirect}})

    def test_mixed_database_route_and_web_proof(self):
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'now','hostname':'fixture.sites.zoebuild.test'}
        routes={'project-app':identity,'project-db':{**identity,'customHostnames':[],'redirectCustomHostname':None,'showZoeBuildBranding':False,'socialImagePath':'/share.webp'}}
        rows=[{**v,'projectId':k,'databaseRequired':k=='project-db','customHostnames':v.get('customHostnames',[])} for k,v in routes.items()]
        source=pathlib.Path(__file__).resolve().parents[5]/'apps/zoebuild/src/lib/build/hostedRenewalCoverage.ts'
        js='import {hostedRouteCoverage} from '+json.dumps(source.as_uri())+';console.log(hostedRouteCoverage(JSON.parse(process.argv[1])));'
        actual=subprocess.check_output(['node','--experimental-strip-types','--input-type=module','-e',js,json.dumps(rows)],stderr=subprocess.DEVNULL,timeout=20).decode().strip()
        digest=t.route_coverage(routes,database_projects=['project-db']);self.assertEqual(digest,actual);self.assertNotEqual(digest,t.route_coverage(routes));self.assertNotEqual(digest,t.route_coverage(routes,database_projects=['project-app']))
        for bad in (['missing-project'],['project-db','project-db'],'project-db',[True]):
            with self.assertRaisesRegex(RuntimeError,'DATABASE_SCOPE'):t.route_coverage(routes,database_projects=bad)
        ident={'id':'d'*64,'image_id':'sha256:'+'e'*64,'started_at':'fixture','restart_count':0}
        proof={'schema':1,'container':ident,'mode':'active','routes':2,'coverage_sha256':digest,'database_count':1,'database_coverage_sha256':'f'*64}
        args=dict(database_projects=['project-db'],database_coverage='f'*64)
        self.assertEqual(t.web_proof(proof,'active',routes,ident,**args),ident)
        for bad in ({k:v for k,v in proof.items() if k!='database_count'},{**proof,'database_count':True},{**proof,'database_count':2},{**proof,'database_coverage_sha256':'c'*64},{**proof,'coverage_sha256':t.route_coverage(routes)}):
            with self.assertRaises(RuntimeError):t.web_proof(bad,'active',routes,ident,**args)
        with self.assertRaises(RuntimeError):t.web_proof(proof,'active',routes,ident)

    def test_branding_coverage_requires_exact_shape(self):
        identity={'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'now','hostname':'fixture.sites.zoebuild.test'}
        for delta in ({'showZoeBuildBranding':True},{'customHostnames':[],'redirectCustomHostname':None,'showZoeBuildBranding':0},{'customHostnames':[],'redirectCustomHostname':'example.net','showZoeBuildBranding':True},{'customHostnames':[],'redirectCustomHostname':None}):
            with self.assertRaises(RuntimeError):t.route_coverage({'project':{**identity,**delta}})

    def test_cross_language_database_coverage(self):
        g={'projectId':'project-db','operationId':'operation-db','sourceOperationId':'source-db','fence':'2','deploymentId':'deployment-db','sourceVersion':4,'artifactHash':'a'*64,'objectSha256':'b'*64,'snapshotSha256':'c'*64,'phase':'committed','activationToken':'2026-12-15T12:00:00.000000+00:00','resourceId':'resource-db','allocationId':'d'*32,'database':'zb_'+'e'*40,'clusterSystemId':'1234','ownerId':'owner-db','hostname':'db.sites.zoebuild.test','issuedAtMs':100,'expiresAtMs':10100}
        cases=[[],[g],[dict(g,allocationId='f'*32)],[dict(g,sourceOperationId='source-other')],[dict(g,activationToken='2026-12-15T12:00:01.000000+00:00')],[g,dict(g,projectId='project-other')],[dict(g,projectId='project-other'),g],[dict(g,issuedAtMs=200,expiresAtMs=10200)]]
        root=pathlib.Path(__file__).resolve().parents[5];source=root/'apps/zoebuild/src/lib/build/hostedRenewalCoverage.ts'
        result=json.loads(subprocess.check_output(['node','--experimental-strip-types','--input-type=module','-e','import {hostedDatabaseCoverage} from '+json.dumps(source.as_uri())+';let raw="";for await(const chunk of process.stdin)raw+=chunk;console.log(JSON.stringify(JSON.parse(raw).map(hostedDatabaseCoverage)));'],input=json.dumps(cases).encode()))
        self.assertEqual(result,[t.control.database_coverage(v) for v in cases]);self.assertEqual(result[5],result[6]);self.assertEqual(result[1],result[7]);self.assertEqual(len(set(result[:6])),6)
        for bad in ([dict(g,phase='pending',activationToken=None)],[g,g],[dict(g,resourceId=None)]):
            with self.assertRaises(RuntimeError):t.control.database_coverage(bad)

    def transaction(self,fail=False):
        # Real local marker/lock; all production checks and clocks are fixtures.
        p=SimpleNamespace(pw_dir=str(self.root),pw_uid=self.uid)
        plan={'new_controller':'/opt/zoebuild-hosting-'+'b'*16};receipt={'plan_sha256':'a'*64,'retained':{'runtime':'same'}};expected={'project':{'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}}
        container={'id':'c'*64,'image_id':'sha256:'+'d'*64,'started_at':'now','restart_count':0}
        events=[];clock=100000;before={'project':{'issuedAtMs':clock-100,'expiresAtMs':clock+9900}};after={'project':{'issuedAtMs':clock+1,'expiresAtMs':clock+10001}}
        original_marker=t.marker;original_set=t.set_marker
        def mk():return original_marker(self.owner,self.uid)
        def put(path,old,new):return original_set(self.owner,old,new,self.uid)
        def ack(deadline):
            self.assertEqual(mk(),b'independent\n');events.append('ack')
            if fail:raise RuntimeError('fixture-ack-failed')
            return {'schema':1,'container':container,'mode':'active','routes':1,'coverage_sha256':t.route_coverage(expected)}
        def record(name,data):events.append(name)
        guard=lambda:events.append('fence');worker=lambda:events.append('worker')
        def standby():
            events.append('standby');return {'schema':1,'container':container,'mode':'standby','routes':None,'coverage_sha256':None}
        with patch.object(t,'OWNER',self.owner),patch.object(t,'marker',side_effect=lambda *args,**kw:original_marker(*args,**kw) if args else mk()),patch.object(t,'set_marker',side_effect=put),patch.object(t.os,'geteuid',return_value=0),patch.object(t,'milliseconds',return_value=clock),patch.object(t,'enrolled',return_value=(p,self.root,expected)),patch.object(t.a,'safe_root'),patch.object(t.control,'fresh_grants',return_value=after),patch.object(t.control,'grant_times',side_effect=[before,after]),patch.object(t.h,'retained_platform_snapshot',return_value=receipt['retained']):
            if fail:
                with self.assertRaisesRegex(RuntimeError,'fixture-ack-failed'):t.transfer(None,{},plan,receipt,self.root,guard,worker,standby,ack,record)
                self.assertEqual(t.engine.read(self.root/'renewal-owner-transition/journal.json')['phase'],'recovery-required')
            else:
                proof=t.transfer(None,{},plan,receipt,self.root,guard,worker,standby,ack,record)
                self.assertEqual(proof['phase'],'independent-proved');self.assertEqual(proof['owner'],'independent');self.assertFalse(proof['activation_authorized']);self.assertFalse(proof['customer_containers_replaced'])
            self.assertLess(events.index('renewal-owner-switch-intent'),events.index('ack'))
            restored=t.restore(None,{},plan,receipt,self.root,guard,worker,record)
            self.assertEqual(restored['phase'],'worker-restored');self.assertIsNone(mk())
            with self.assertRaisesRegex(RuntimeError,'PRIOR_ATTEMPT'):t.transfer(None,{},plan,receipt,self.root,guard,worker,standby,ack,record)
    def test_paired_owner_switch_requires_fresh_post_switch_grant(self):
        p=SimpleNamespace(pw_dir=str(self.root),pw_uid=self.uid)
        expected={'project':{'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}}
        clock=100000;old={'project':{'issuedAtMs':clock-100,'expiresAtMs':clock+9900}};new={'project':{'issuedAtMs':clock+1,'expiresAtMs':clock+10001}}
        original_marker=t.marker;original_set=t.set_marker
        def mk():return original_marker(self.owner,self.uid)
        def put(path,before,after):return original_set(self.owner,before,after,self.uid)
        for before,after in ((b'independent\n',b'worker\n'),(b'worker\n',b'independent\n')):
            original_set(self.owner,mk(),before,self.uid) if mk()!=before else None
            events=[]
            def ack(deadline):self.assertEqual(mk(),after)
            with patch.object(t,'OWNER',self.owner),patch.object(t,'marker',side_effect=lambda *args,**kw:original_marker(*args,**kw) if args else mk()),patch.object(t,'set_marker',side_effect=put),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',side_effect=[old,new]),patch.object(t.control,'grant_times',return_value=old):
                self.assertEqual(t.switch_existing_owner(p,self.root,expected,before,after,lambda:None,ack,lambda n,d:events.append(n)),new)
            self.assertEqual(events,['renewal-paired-owner-switch-intent','renewal-paired-owner-selected','renewal-paired-owner-proved'])
            self.assertEqual(mk(),after)
        events=[]
        with patch.object(t,'OWNER',self.owner),patch.object(t,'marker',side_effect=lambda *args,**kw:original_marker(*args,**kw) if args else mk()),patch.object(t,'set_marker',side_effect=put),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',side_effect=[old,old]),patch.object(t.control,'grant_times',return_value=old):
            with self.assertRaisesRegex(RuntimeError,'GRANT_WINDOW'):t.switch_existing_owner(p,self.root,expected,b'independent\n',b'worker\n',lambda:None,lambda deadline:None,lambda n,d:events.append(n))
        self.assertEqual(events[-1],'renewal-paired-owner-recovery-required');self.assertNotIn('renewal-paired-owner-proved',events)
        self.assertEqual(mk(),b'worker\n')

    def test_paired_acquisition_accepts_healthy_multi_route_window_without_relaxing_lock_guard(self):
        p=SimpleNamespace(pw_dir=str(self.root),pw_uid=self.uid)
        expected={'first':{},'second':{}}
        clock=100000
        fresh={'first':{'issuedAtMs':clock-2192,'expiresAtMs':clock+7808},
               'second':{'issuedAtMs':clock-2000,'expiresAtMs':clock+8000}}
        locked={'first':{'issuedAtMs':clock-2900,'expiresAtMs':clock+7100},
                'second':fresh['second']}
        with patch.object(t,'marker',return_value=b'independent\n'),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',return_value=fresh) as sample,patch.object(t.control,'grant_times',return_value=locked),patch.object(t,'set_marker') as switch:
            with t.fresh_existing_window(p,self.root,expected,b'independent\n',lambda:None) as (check,expiry):
                check();self.assertEqual(expiry,clock+7100)
            sample.assert_called_once_with(p,self.root,expected,min_remaining=7500)
            switch.assert_not_called()
        locked['first']={'issuedAtMs':clock-3000,'expiresAtMs':clock+7000}
        with patch.object(t,'marker',return_value=b'independent\n'),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',return_value=fresh),patch.object(t.control,'grant_times',return_value=locked),patch.object(t,'set_marker') as switch:
            with self.assertRaisesRegex(RuntimeError,'RENEWAL_OWNER_GRANT_WINDOW'):
                with t.fresh_existing_window(p,self.root,expected,b'independent\n',lambda:None):self.fail('locked guard must reject')
            switch.assert_not_called()

    def test_paired_freshness_sample_after_remote_fences(self):
        from unittest.mock import Mock
        events=[];p=SimpleNamespace(pw_dir=str(self.root),pw_uid=self.uid)
        expected={'project':{}};clock=100000
        old={'project':{'issuedAtMs':clock-100,'expiresAtMs':clock+9900}}
        new={'project':{'issuedAtMs':clock+1,'expiresAtMs':clock+10001}}
        def fresh(*args,**kw):events.append('fresh');return new if kw.get('after_ms') else old
        def read(*args):events.append('locked-read');return old
        with patch.object(t,'marker',side_effect=[b'independent\n',b'independent\n',b'worker\n']),patch.object(t,'set_marker'),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',side_effect=fresh),patch.object(t.control,'grant_times',side_effect=read),patch.object(t,'route_coverage',return_value='a'*64):
            t.switch_existing_owner(p,self.root,expected,b'independent\n',b'worker\n',lambda:events.append('fence'),lambda deadline:None,lambda *args:None)
        self.assertEqual(events[:4],['fence','fence','fresh','locked-read'])

    def test_paired_failed_ack_restores_exact_predecessor_without_continuing(self):
        p=SimpleNamespace(pw_dir=str(self.root),pw_uid=self.uid)
        expected={'project':{'operationId':'operation','deploymentId':'deployment','fence':'1','sourceVersion':1,'artifactHash':'a'*64,'objectSha256':'b'*64,'activatedAt':'2026-12-15T00:00:00.000000+00:00','hostname':'example.test'}}
        clock=100000;old={'project':{'issuedAtMs':clock-100,'expiresAtMs':clock+9900}};fresh={'project':{'issuedAtMs':clock+1,'expiresAtMs':clock+10001}}
        original_marker=t.marker;original_set=t.set_marker;original_set(self.owner,None,b'independent\n',self.uid)
        def mk(*args,**kw):return original_marker(*args,**kw) if args else original_marker(self.owner,self.uid)
        def put(path,before,after):return original_set(self.owner,before,after,self.uid)
        def ack(deadline):raise RuntimeError('fixture unknown ack')
        def restored(deadline):self.assertEqual(mk(),b'independent\n')
        events=[]
        with patch.object(t,'OWNER',self.owner),patch.object(t,'marker',side_effect=mk),patch.object(t,'set_marker',side_effect=put),patch.object(t,'milliseconds',return_value=clock),patch.object(t.control,'fresh_grants',side_effect=[old,fresh]),patch.object(t.control,'grant_times',return_value=old):
            with self.assertRaisesRegex(RuntimeError,'fixture unknown ack'):
                t.switch_existing_owner(p,self.root,expected,b'independent\n',b'worker\n',lambda:None,ack,lambda n,d:events.append(n),prove_restored=restored)
        self.assertEqual(mk(),b'independent\n');self.assertEqual(events[-1],'renewal-paired-owner-restored');self.assertNotIn('renewal-paired-owner-proved',events)

    def test_success_and_explicit_rollback(self):self.transaction()
    def test_failed_ack_no_activation_and_explicit_recovery(self):self.transaction(True)

if __name__=='__main__':unittest.main(verbosity=2)
