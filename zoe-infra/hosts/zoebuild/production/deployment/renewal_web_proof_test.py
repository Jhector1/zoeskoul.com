import copy,unittest
from unittest.mock import patch
import renewal_web_proof as p

class Proof(unittest.TestCase):
    def setUp(self):
        self.ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;self.rev='b'*40
        self.env={'NODE_ENV':'production','DATABASE_URL':'fixture','ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'}
        self.image={'Id':'sha256:'+'c'*64,'RepoDigests':[self.ref],'Architecture':'amd64','Os':'linux','Config':{'Labels':{'org.opencontainers.image.revision':self.rev}}}
        self.row={'Id':'d'*64,'Image':self.image['Id'],'Name':'/'+p.SERVICE,'RestartCount':0,'State':{'Running':True,'StartedAt':'fixture','Health':{'Status':'healthy'}},'Config':{'Labels':{'com.docker.compose.project':'zoebuild-web','com.docker.compose.service':'zoebuild-hosted-renewal'},'Entrypoint':['node','scripts/zoebuild-generation-worker.cjs'],'Cmd':['--hosted-grants'],'WorkingDir':'/app/apps/zoebuild','User':'node','Healthcheck':{'Test':['CMD','node',p.HEALTH_SCRIPT,'health']},'Env':[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin']},'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0},'ReadonlyRootfs':True,'Privileged':False,'Init':True,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges:true'],'PidsLimit':128,'Memory':536870912,'NanoCpus':500000000,'Tmpfs':{'/tmp':'rw,noexec,nosuid,size=64m'}},'NetworkSettings':{'Networks':{'zoeskoul_db_private':{},p.OUTBOUND:{}}},'Mounts':[{'Type':'bind','RW':False,'Source':str(p.enrollment.ROOT/'ssh_key'),'Destination':'/run/secrets/zoebuild_hosting_renewal_key'},{'Type':'bind','RW':False,'Source':str(p.KNOWN),'Destination':'/run/secrets/zoebuild_hosting_known_hosts'}]}
    def verify(self,row,expected=None):return p.verify(row,self.image,self.ref,self.rev,self.env,expected)
    def test_exact_service_and_container_identity(self):
        original=self.verify(self.row);self.assertEqual(self.verify(self.row,original),original)
        row=copy.deepcopy(self.row);row['RestartCount']=1
        with self.assertRaisesRegex(RuntimeError,'REPLACED'):self.verify(row,original)
    def test_scope_denials(self):
        edits=[(lambda r:r['HostConfig'].update(RestartPolicy={'Name':'no','MaximumRetryCount':0}),'RESTART_POLICY'),(lambda r:r['Config']['Env'].append('STRIPE_SECRET_KEY=fixture'),'ENV_SCOPE'),(lambda r:r['Config']['Env'].append('DATABASE_URL=fixture'),'ENV_DUPLICATE'),(lambda r:r['Config']['Env'].__setitem__(1,'DATABASE_URL=wrong'),'ENV_SCOPE'),(lambda r:r['HostConfig'].update(Privileged=True),'SANDBOX'),(lambda r:r['HostConfig'].update(PortBindings={'3004/tcp':[]}),'SANDBOX'),(lambda r:r['HostConfig'].update(PidMode='host'),'SANDBOX'),(lambda r:r['HostConfig'].update(Tmpfs={'/tmp':'rw,size=64m'}),'TMPFS'),(lambda r:r['NetworkSettings']['Networks'].update(public={}),'NETWORK_SCOPE'),(lambda r:r['Mounts'][0].update(RW=True),'MOUNT_SCOPE'),(lambda r:r['Mounts'].append({'Type':'bind','RW':True,'Source':'/var/run/docker.sock','Destination':'/var/run/docker.sock'}),'MOUNT_SCOPE'),(lambda r:r['Config'].update(Cmd=['--run']),'ENTRYPOINT'),(lambda r:r['State']['Health'].update(Status='unhealthy'),'NOT_HEALTHY')]
        for edit,error in edits:
            with self.subTest(error=error):
                r=copy.deepcopy(self.row);edit(r)
                with self.assertRaisesRegex(RuntimeError,error):self.verify(r)

    def test_retained_probe_never_reads_worker(self):
        expected={k:'fixture' for k in p.enrollment.CANDIDATE_ENV};expected.update(NODE_ENV='production',TSX_DISABLE_CACHE='1',ZOEBUILD_HOSTED_RENEWAL_SERVICE='1',ZOEBUILD_CUSTOM_DOMAINS_ENABLED='0')
        self.env={**expected,'DATABASE_URL':'fixture'};self.row['Config']['Env']=[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin'];identity=self.verify(self.row);coverage='a'*64
        with patch.object(p,'original_worker',side_effect=AssertionError('worker must not be queried')),patch.object(p,'protected_environment',return_value=self.env),patch.object(p.enrollment,'inspect',side_effect=lambda kind,*args,**kwargs:self.image if kind=='image' else self.row),patch.object(p.enrollment,'out',return_value=b'HOSTED_RENEWAL_RETAINED_COVERAGE=PASS'):
            self.assertEqual(p.retained_probe(self.ref,self.rev,expected,identity,1,coverage)['container'],identity)
            self.row['RestartCount']=1
            with self.assertRaisesRegex(RuntimeError,'REPLACED'):p.retained_probe(self.ref,self.rev,expected,identity,1,coverage)
            self.row['RestartCount']=0
            with self.assertRaisesRegex(RuntimeError,'PROTECTED_ENV_DRIFT'):p.retained_probe(self.ref,self.rev,{**expected,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'},identity,1,coverage)
            with self.assertRaisesRegex(RuntimeError,'RETAINED_ENV_SCOPE'):p.retained_probe(self.ref,self.rev,{**expected,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'unknown'},identity,1,coverage)
            expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']='1';self.env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']='1';self.row['Config']['Env']=[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin']
            self.assertEqual(p.retained_probe(self.ref,self.rev,expected,identity,1,coverage)['container'],identity)
            flag='ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED'
            expected[flag]='1';self.env[flag]='1';self.row['Config']['Env']=[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin']
            self.assertEqual(p.retained_probe(self.ref,self.rev,expected,identity,1,coverage)['container'],identity)
            for bad in ({**expected,flag:'0'},{**expected,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'}):
                with self.assertRaisesRegex(RuntimeError,'RETAINED_ENV_SCOPE'):p.retained_probe(self.ref,self.rev,bad,identity,1,coverage)

    def test_database_proof_exact_command_and_no_fallback(self):
        expected={k:'fixture' for k in p.enrollment.CANDIDATE_ENV};expected.update(NODE_ENV='production',TSX_DISABLE_CACHE='1',ZOEBUILD_HOSTED_RENEWAL_SERVICE='1',ZOEBUILD_CUSTOM_DOMAINS_ENABLED='0')
        self.env={**expected,'DATABASE_URL':'fixture'};self.row['Config']['Env']=[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin'];identity=self.verify(self.row)
        with patch.object(p,'original_worker',side_effect=AssertionError('worker must not be queried')),patch.object(p,'protected_environment',return_value=self.env),patch.object(p.enrollment,'inspect',side_effect=lambda kind,*args,**kwargs:self.image if kind=='image' else self.row),patch.object(p.enrollment,'out',return_value=b'HOSTED_RENEWAL_RETAINED_DATABASE_COVERAGE=PASS') as out:
            kwargs=dict(database_count=1,database_coverage='b'*64)
            receipt=p.retained_probe(self.ref,self.rev,expected,identity,2,'a'*64,**kwargs)
            self.assertEqual(receipt,{'schema':1,'container':identity,'mode':'active','routes':2,'coverage_sha256':'a'*64,'database_count':1,'database_coverage_sha256':'b'*64})
            self.assertEqual(out.call_args.args[0][-5:],['coverage-database','2','a'*64,'1','b'*64])
            for bad in (dict(database_count=1),dict(database_coverage='b'*64),dict(database_count=0,database_coverage='b'*64),dict(database_count=True,database_coverage='b'*64),dict(database_count=3,database_coverage='b'*64),dict(database_count=1,database_coverage='bad')):
                out.reset_mock()
                with self.assertRaisesRegex(RuntimeError,'DATABASE_PROBE_SCOPE'):p.retained_probe(self.ref,self.rev,expected,identity,2,'a'*64,**bad)
                out.assert_not_called()
            out.return_value=b'HOSTED_RENEWAL_RETAINED_COVERAGE=PASS'
            with self.assertRaisesRegex(RuntimeError,'ACKNOWLEDGEMENT'):p.retained_probe(self.ref,self.rev,expected,identity,2,'a'*64,**kwargs)
            out.return_value=b'HOSTED_RENEWAL_RETAINED_DATABASE_COVERAGE=PASS'
            with self.assertRaisesRegex(RuntimeError,'ACKNOWLEDGEMENT'):p.retained_probe(self.ref,self.rev,expected,identity,2,'a'*64)
            self.row['RestartCount']=1
            with self.assertRaisesRegex(RuntimeError,'REPLACED'):p.retained_probe(self.ref,self.rev,expected,identity,2,'a'*64,**kwargs)

    def test_database_projection_requires_exact_counts_and_digest(self):
        import json
        from renewal_enrollment import projection
        sample={'runtimeScopes':1,'runtimeProjected':1,'routeSelected':2,'routeProjected':2,'routeCoverageSha256':'a'*64,'databaseCoverageSha256':'b'*64}
        def lines(v):return 'HOSTED_RENEWAL_READ_ONLY_PROJECTION='+json.dumps(v)+'\nHOSTED_RENEWAL_RESTRICTED_ROLE=PASS\nHOSTED_RENEWAL_PROJECTION_CHECK=PASS\n'
        self.assertEqual(projection(lines(sample),2,'a'*64,database_count=1,database_coverage='b'*64),sample)
        with self.assertRaisesRegex(RuntimeError,'COVERAGE_MISMATCH'):projection(lines(sample),2,'a'*64)
        for change in ({'runtimeScopes':2},{'runtimeProjected':0},{'runtimeProjected':True},{'databaseCoverageSha256':None},{'databaseCoverageSha256':'c'*64},{'routeCoverageSha256':'c'*64},{'routeProjected':1}):
            with self.subTest(change=change),self.assertRaisesRegex(RuntimeError,'COVERAGE_MISMATCH'):projection(lines({**sample,**change}),2,'a'*64,database_count=1,database_coverage='b'*64)
        for count,digest in ((None,'b'*64),(0,'b'*64),(3,'b'*64),(True,'b'*64),(1,None)):
            with self.assertRaisesRegex(RuntimeError,'DATABASE_SCOPE'):projection(lines(sample),2,'a'*64,database_count=count,database_coverage=digest)

if __name__=='__main__':unittest.main(verbosity=2)
