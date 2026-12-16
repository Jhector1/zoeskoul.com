import copy,unittest
import renewal_web_proof as p

class Proof(unittest.TestCase):
    def setUp(self):
        self.ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64;self.rev='b'*40
        self.env={'NODE_ENV':'production','DATABASE_URL':'fixture','ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'0'}
        self.image={'Id':'sha256:'+'c'*64,'RepoDigests':[self.ref],'Architecture':'amd64','Os':'linux','Config':{'Labels':{'org.opencontainers.image.revision':self.rev}}}
        self.row={'Id':'d'*64,'Image':self.image['Id'],'Name':'/'+p.SERVICE,'RestartCount':0,'State':{'Running':True,'StartedAt':'fixture','Health':{'Status':'healthy'}},'Config':{'Labels':{'com.docker.compose.project':'zoebuild-web','com.docker.compose.service':'zoebuild-hosted-renewal'},'Entrypoint':['node','scripts/zoebuild-generation-worker.cjs'],'Cmd':['--hosted-grants'],'WorkingDir':'/app/apps/zoebuild','User':'node','Healthcheck':{'Test':['CMD','node',p.HEALTH_SCRIPT,'health']},'Env':[f'{k}={v}' for k,v in self.env.items()]+['PATH=/bin']},'HostConfig':{'ReadonlyRootfs':True,'Privileged':False,'Init':True,'CapDrop':['ALL'],'SecurityOpt':['no-new-privileges:true'],'PidsLimit':128,'Memory':536870912,'NanoCpus':500000000,'Tmpfs':{'/tmp':'rw,noexec,nosuid,size=64m'}},'NetworkSettings':{'Networks':{'zoeskoul_db_private':{},p.OUTBOUND:{}}},'Mounts':[{'Type':'bind','RW':False,'Source':str(p.enrollment.ROOT/'ssh_key'),'Destination':'/run/secrets/zoebuild_hosting_renewal_key'},{'Type':'bind','RW':False,'Source':str(p.KNOWN),'Destination':'/run/secrets/zoebuild_hosting_known_hosts'}]}
    def verify(self,row,expected=None):return p.verify(row,self.image,self.ref,self.rev,self.env,expected)
    def test_exact_service_and_container_identity(self):
        original=self.verify(self.row);self.assertEqual(self.verify(self.row,original),original)
        row=copy.deepcopy(self.row);row['RestartCount']=1
        with self.assertRaisesRegex(RuntimeError,'REPLACED'):self.verify(row,original)
    def test_scope_denials(self):
        edits=[(lambda r:r['Config']['Env'].append('STRIPE_SECRET_KEY=fixture'),'ENV_SCOPE'),(lambda r:r['Config']['Env'].append('DATABASE_URL=fixture'),'ENV_DUPLICATE'),(lambda r:r['Config']['Env'].__setitem__(1,'DATABASE_URL=wrong'),'ENV_SCOPE'),(lambda r:r['HostConfig'].update(Privileged=True),'SANDBOX'),(lambda r:r['HostConfig'].update(PortBindings={'3004/tcp':[]}),'SANDBOX'),(lambda r:r['HostConfig'].update(PidMode='host'),'SANDBOX'),(lambda r:r['HostConfig'].update(Tmpfs={'/tmp':'rw,size=64m'}),'TMPFS'),(lambda r:r['NetworkSettings']['Networks'].update(public={}),'NETWORK_SCOPE'),(lambda r:r['Mounts'][0].update(RW=True),'MOUNT_SCOPE'),(lambda r:r['Mounts'].append({'Type':'bind','RW':True,'Source':'/var/run/docker.sock','Destination':'/var/run/docker.sock'}),'MOUNT_SCOPE'),(lambda r:r['Config'].update(Cmd=['--run']),'ENTRYPOINT'),(lambda r:r['State']['Health'].update(Status='unhealthy'),'NOT_HEALTHY')]
        for edit,error in edits:
            with self.subTest(error=error):
                r=copy.deepcopy(self.row);edit(r)
                with self.assertRaisesRegex(RuntimeError,error):self.verify(r)

if __name__=='__main__':unittest.main(verbosity=2)
