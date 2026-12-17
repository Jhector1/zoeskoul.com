import base64, importlib.util, json, os, tempfile, unittest, contextlib, io
from pathlib import Path
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('ingress',Path(__file__).with_name('zoebuild-native-ingress.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        # macOS TMPDIR can traverse /var -> /private/var. Resolve only the
        # test-owned temporary root; production validators still deny aliases.
        self.base=Path(self.tmp.name).resolve();self.state=self.base/'native-ingress-v1'
        self.files={n:('fixture:'+n).encode() for n in m.FILES}
        self.key='a'*64
    def test_read_only_missing_never_creates(self):
        with self.assertRaisesRegex(RuntimeError,'MISSING'):m.state_files(self.state,self.files,self.key,False)
        self.assertFalse(self.state.exists())
    def test_persistent_secrets_reused(self):
        a=m.state_files(self.state,self.files,self.key,True);b=m.state_files(self.state,self.files,self.key,True)
        self.assertEqual(a,b);self.assertEqual(a[1]['ZOEBUILD_BUYER_IP_SIGNING_KEY'],self.key)
        self.assertNotEqual(a[0]['ZOEBUILD_EDGE_SHARED_SECRET'],self.key)
        self.assertEqual((self.state/'signer.env').stat().st_mode&0o777,0o600)
    def test_key_rotation_fails_closed(self):
        m.state_files(self.state,self.files,self.key,True)
        with self.assertRaisesRegex(RuntimeError,'STATE_SIGNING_KEY_DRIFT'):m.state_files(self.state,self.files,'b'*64,True)
    def test_source_drift_fails_closed(self):
        m.state_files(self.state,self.files,self.key,True)
        with self.assertRaisesRegex(RuntimeError,'STATE_SOURCE_DRIFT'):m.state_files(self.state,dict(self.files,Caddyfile=b'changed'),self.key,True)
    def test_symlink_refused(self):
        self.state.symlink_to(self.base,target_is_directory=True)
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_STATE_DIR'):m.state_files(self.state,self.files,self.key,True)
    def test_canonical_root_required_even_with_private_permissions(self):
        real=self.base/'real';real.mkdir(mode=0o700)
        target=real/'private';target.write_text('fixture');target.chmod(0o600)
        alias=self.base/'alias';alias.symlink_to(real,target_is_directory=True)
        m.private_dir(real);self.assertEqual(m.file_read(target,0o600),b'fixture')
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_STATE_DIR'):m.private_dir(alias)
        with self.assertRaisesRegex(RuntimeError,'UNSAFE_FILE'):m.file_read(alias/'private',0o600)
    def test_key_validation(self):
        p=self.base/'overlay';p.write_text('ZOEBUILD_BUYER_IP_SIGNING_KEY='+self.key+'\n');p.chmod(0o600)
        with patch.dict(os.environ,{},clear=True):self.assertEqual(m.read_key(p),self.key)
        with patch.dict(os.environ,{'ZOEBUILD_BUYER_IP_SIGNING_KEY':'b'*64}):
            with self.assertRaisesRegex(RuntimeError,'SIGNING_KEY_OVERRIDE'):m.read_key(p)
    def test_loopback_classification(self):
        for raw,want in [(b'','MISSING'),(b'LISTEN 0 128 127.0.0.1:18443 0.0.0.0:*\n','READY'),(b'LISTEN 0 128 0.0.0.0:18443 0.0.0.0:*\n','CONFLICT'),(b'LISTEN 0 128 127.0.0.1:18443 0.0.0.0:*\nLISTEN 0 128 [::]:18443 [::]:*\n','CONFLICT')]:
            with patch.object(m,'cmd',return_value=raw):self.assertEqual(m.port_state(18443),want)
    def metadata(self,name,s):
        env=['NODE_ENV=production']+[k+'='+v for k,v in s['env'].items()]
        return {'Image':s['image'],'Config':{'User':s['user'],'Entrypoint':[s['entry']],'Cmd':s['argv'],'Env':env,'Labels':{m.LABEL:'true',m.OWNER:'v1'}},'State':{'Running':True},'HostConfig':{'NetworkMode':'host','Privileged':False,'PortBindings':{},'GroupAdd':None,'CapDrop':['ALL'],'CapAdd':['CAP_NET_BIND_SERVICE'] if name==m.CADDY else None,'SecurityOpt':['no-new-privileges:true'],'PidsLimit':64,'ReadonlyRootfs':name==m.SIGNER,'Memory':(128 if name==m.SIGNER else 256)*1024**2,'RestartPolicy':{'Name':'unless-stopped'},'AutoRemove':False,'Tmpfs':{'/config':'rw,nosuid,nodev'} if name==m.CADDY else None},'Mounts':[{'Type':'volume' if a==m.VOLUME else 'bind','Source':a,'Name':a if a==m.VOLUME else None,'Destination':b,'RW':c} for a,b,c in s['mounts']]}
    def test_spec_validation_and_drift(self):
        edge,signer=m.state_files(self.state,self.files,self.key,True)
        for name,s in m.specs(self.state,edge,signer).items():
            image={'Config':{'Env':['NODE_ENV=production']}}
            info=self.metadata(name,s);m.validate_container(info,name,s,image)
            for k,v in [('Privileged',True),('NetworkMode','bridge'),('CapDrop',[]),('PortBindings',{'443/tcp':[]}),('AutoRemove',True),('Memory',0)]:
                bad=self.metadata(name,s);bad['HostConfig'][k]=v
                with self.assertRaises(RuntimeError):m.validate_container(bad,name,s,image)
            bad=self.metadata(name,s);bad['Config']['Env'].append('UNEXPECTED=1')
            with self.assertRaisesRegex(RuntimeError,'CONTAINER_ENV_DRIFT'):m.validate_container(bad,name,s,image)
            bad=self.metadata(name,s);bad['Mounts'][0]['RW']=True
            with self.assertRaisesRegex(RuntimeError,'CONTAINER_MOUNT_DRIFT'):m.validate_container(bad,name,s,image)
    def test_exact_docker_capability_equivalence(self):
        edge,signer=m.state_files(self.state,self.files,self.key,True)
        specs=m.specs(self.state,edge,signer);image={'Config':{'Env':['NODE_ENV=production']}}
        for allowed in (['NET_BIND_SERVICE'],['CAP_NET_BIND_SERVICE']):
            info=self.metadata(m.CADDY,specs[m.CADDY]);info['HostConfig']['CapAdd']=allowed
            m.validate_container(info,m.CADDY,specs[m.CADDY],image)
        for rejected in (None,[],['NET_ADMIN'],['CAP_NET_ADMIN'],['CAP_CAP_NET_BIND_SERVICE'],['NET_BIND_SERVICE','NET_BIND_SERVICE'],['CAP_NET_BIND_SERVICE','CAP_SYS_ADMIN'],'CAP_NET_BIND_SERVICE'):
            info=self.metadata(m.CADDY,specs[m.CADDY]);info['HostConfig']['CapAdd']=rejected
            with self.assertRaisesRegex(RuntimeError,'CONTAINER_SECURITY_DRIFT_CAP_ADD'):m.validate_container(info,m.CADDY,specs[m.CADDY],image)
        info=self.metadata(m.SIGNER,specs[m.SIGNER]);info['HostConfig']['CapAdd']=['CAP_NET_BIND_SERVICE']
        with self.assertRaisesRegex(RuntimeError,'CONTAINER_SECURITY_DRIFT_CAP_ADD'):m.validate_container(info,m.SIGNER,specs[m.SIGNER],image)
    def test_no_secret_arguments_no_ephemeral_container(self):
        edge,signer=m.state_files(self.state,self.files,self.key,True)
        for s in m.specs(self.state,edge,signer).values():
            self.assertNotIn(self.key,' '.join(s['args']));self.assertNotIn(edge['ZOEBUILD_EDGE_SHARED_SECRET'],' '.join(s['args']))
            self.assertNotIn('--rm',s['args']);self.assertIn('unless-stopped',s['args'])

    def test_missing_stopped_reused_and_conflict(self):
        home=self.base; (home/'.zoeskoul').mkdir(mode=0o700)
        state=home/'.zoeskoul/native-ingress-v1'; self.state=state
        current={}; calls=[]; conflicting=set()
        def inspect(kind,name):
            if kind=='volume':return {'Labels':{m.LABEL:'true'}}
            if kind=='image':return {'Config':{'Env':['NODE_ENV=production']}}
            if name=='zoebuild-runner-runner-1':return {'Image':m.RUNNER_IMAGE,'State':{'Running':True},'Config':{'User':'1001:1001'}}
            return current[name]
        def ports(p):
            if p==33004:return 'READY'
            if p in conflicting:return 'CONFLICT'
            name=m.CADDY if p==18443 else m.SIGNER
            return 'READY' if name in current and current[name]['State']['Running'] else 'MISSING'
        def docker(*args,timeout=20):
            calls.append(args)
            if args[0]=='ps':return ('\n'.join(current)+'\n').encode()
            if args[0] in ('run','exec'):return b'certificate-fixture'
            if args[0]=='create':
                name=args[args.index('--name')+1];edge,signer=m.state_files(state,self.files,self.key,False)
                current[name]=self.metadata(name,m.specs(state,edge,signer)[name]);current[name]['State']['Running']=False;return b'created'
            if args[0]=='start':current[args[1]]['State']['Running']=True;return b'started'
            raise AssertionError(args)
        payload={'mode':'--check','key':self.key,'ca':'b'*64,'files':{k:base64.b64encode(v).decode() for k,v in self.files.items()}}
        def run(mode):
            payload['mode']=mode
            with contextlib.redirect_stdout(io.StringIO()) as out:
                code=m.vm(payload)
            return code,out.getvalue().strip()
        with patch.object(m,'vm_home',return_value=home),patch.object(m,'CORE_PIN',m.sha(self.files['signer-core.mjs'])),patch.object(m,'inspect',side_effect=inspect),patch.object(m,'docker',side_effect=docker),patch.object(m,'port_state',side_effect=ports),patch.object(m,'ca_digest',return_value='b'*64),patch.object(m,'probe',return_value=True):
            self.assertEqual(run('--check'),(1,'NATIVE_INGRESS_LIFECYCLE=MISSING'));self.assertFalse(state.exists())
            self.assertEqual(run('--prepare'),(0,'NATIVE_INGRESS_LIFECYCLE=READY'))
            self.assertEqual(sum(c[0]=='create' for c in calls),2)
            calls.clear();self.assertEqual(run('--prepare'),(0,'NATIVE_INGRESS_LIFECYCLE=READY'));self.assertFalse(any(c[0] in ('create','start') for c in calls))
            current[m.CADDY]['State']['Running']=False;calls.clear()
            self.assertEqual(run('--check'),(1,'NATIVE_INGRESS_LIFECYCLE=MISSING'));self.assertFalse(any(c[0] in ('create','start') for c in calls))
            self.assertEqual(run('--prepare'),(0,'NATIVE_INGRESS_LIFECYCLE=READY'));self.assertIn(('start',m.CADDY),calls)
            del current[m.CADDY];calls.clear();conflicting.add(18443)
            with self.assertRaisesRegex(RuntimeError,'INGRESS_PORT_CONFLICT'):run('--prepare')
            self.assertFalse(any(c[0] in ('create','start') for c in calls));conflicting.clear()
            self.assertEqual(run('--prepare'),(0,'NATIVE_INGRESS_LIFECYCLE=READY'));self.assertEqual(sum(c[0]=='create' for c in calls),1)

    def test_runner_recovery_uses_journal_and_never_recreates(self):
        marker=self.base/'open';marker.touch();closed=self.base/'closed';ov=self.base/'override';ov.touch();j=self.base/'journal';r=self.base/'result'
        authority='fixture-authority';env={'ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET':authority,'ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID':'renderer'}
        c={'Id':'container','Image':m.RUNNER_IMAGE,'Config':{'Env':[k+'='+v for k,v in env.items()]},'State':{'Running':False,'Status':'exited'}}
        conf={'services':{'runner':{'image':'tag'}}};files=['base',str(ov)];fields={'field':'hash'}
        j.write_text(json.dumps({'candidateRunnerImage':m.RUNNER_IMAGE,'candidateRendererImage':'renderer','composeFiles':['base'],'composePins':{'base':'pin'},'overrideSha256':'pin','newResolvedConfigSha256':'config','baselineFieldHashes':fields}));j.chmod(0o600)
        r.write_text(json.dumps({'status':'activated','runnerImage':m.RUNNER_IMAGE,'rendererImage':'renderer','containerId':'container','baselineSha256':'pin'}));r.chmod(0o600)
        def check_marker(p):m.need(p.exists(),'MARKER_MISSING')
        a={'JOURNAL':j,'RESULT':r,'NR':'renderer','sha':lambda p:'pin','C':'runner','active_files':lambda c:files,'OV':ov,'render':lambda f:conf,'digest_object':lambda v:'config','expected_env':lambda i,s:env,'RKEY':'ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID','projection_hashes':lambda c:fields,'MARKER':marker,'CLOSED':closed,'marker':check_marker,'check_live':lambda *args:c,'health':lambda *args:None}
        calls=[]
        def docker(*args,**kwargs):calls.append(args);c['State']['Running']=True;return b''
        def inspect(kind,name):return {'Id':m.RUNNER_IMAGE} if kind=='image' else c
        with patch.object(m,'inspect',side_effect=inspect),patch.object(m,'docker',side_effect=docker),patch.object(m,'probe_executor') as probe,contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(m.runner_locked(a,'--runner-check',m.sha(authority.encode())),1);self.assertEqual(calls,[])
            with self.assertRaisesRegex(RuntimeError,'RUNNER_AUTHORITY_SECRET_DRIFT'):m.runner_locked(a,'--runner-prepare','b'*64)
            closed.touch()
            with self.assertRaisesRegex(RuntimeError,'RUNNER_ADMISSION_CLOSED'):m.runner_locked(a,'--runner-prepare',m.sha(authority.encode()))
            self.assertEqual(calls,[]);closed.unlink()
            self.assertEqual(m.runner_locked(a,'--runner-prepare',m.sha(authority.encode())),0);self.assertEqual(calls,[('start','runner')]);self.assertEqual(probe.call_count,2)
            self.assertEqual(m.runner_locked(a,'--runner-prepare',m.sha(authority.encode())),0);self.assertEqual(calls,[('start','runner')])
    def test_signer_image_remains_independent_of_runner(self):
        edge,signer=m.state_files(self.state,self.files,self.key,True)
        self.assertNotEqual(m.SIGNER_IMAGE,m.RUNNER_IMAGE)
        self.assertEqual(m.specs(self.state,edge,signer)[m.SIGNER]["image"],m.SIGNER_IMAGE)
        self.assertIn("!=='17'",m.EXECUTOR_PROBE)

    def test_executor_probe_uses_exact_read_only_contract(self):
        with patch.object(m,'docker',return_value=b'ROOTLESS_EXECUTOR_AND_V17=PASS') as d:
            m.probe_executor('sha256:fixture',None)
            args=d.call_args.args
            self.assertIn('--read-only',args);self.assertIn('--network',args);self.assertIn('none',args);self.assertIn('1001:1001',args);self.assertIn('type=bind,src=/run/user/1001/docker.sock,dst=/docker.sock,readonly',args)
            m.probe_executor('sha256:fixture','runner');self.assertEqual(d.call_args.args[:2],('exec','runner'))

if __name__=='__main__':unittest.main()
