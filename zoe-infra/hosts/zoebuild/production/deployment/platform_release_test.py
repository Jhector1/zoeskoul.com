"""Offline controller tests. No production evidence, credentials or Docker calls."""
import copy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

import deploy
import platform_manifest as spec
import platform_release as release
import platform_runtime as runtime
import platform_schema as schema
import storage_release as storage
from coordinated_journal import Journal, digest


def setUpModule():
    from unittest import addModuleCleanup
    from platform_inventory_test import historical_source
    fixture = historical_source()
    root = fixture.__enter__()
    addModuleCleanup(fixture.__exit__, None, None, None)
    original = spec.manifest
    override = patch.object(spec, 'manifest', lambda root=root: original(root))
    override.start()
    addModuleCleanup(override.stop)


class SimulatedHost:
    def __init__(self,fail):
        self.fail=fail
        self.submitted=[]

    def guard(self,phase):
        if self.fail=='guard':raise RuntimeError('lost guard')

    def execute(self,phase):
        if phase not in self.events:
            self.record(phase,dict(sequence=len(self.events)))
            self.submitted.append(phase)
            if self.fail==phase:raise RuntimeError('interrupted')
        return self.proofs[phase]


class TransactionTests(TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name).resolve()
        self.plan=dict(key='test')
        self.pin=digest(self.plan)

    def journal(self):
        return Journal(self.path,spec.PHASES)

    def test_reload_after_every_dispatch(self):
        j=self.journal()
        j.begin(self.plan,self.pin)
        host=SimulatedHost(None)
        for i,phase in enumerate(spec.PHASES):
            host.fail=phase
            with self.assertRaisesRegex(RuntimeError,'interrupted'):
                release.Transaction(self.journal(),host).run()
            j=self.journal()
            self.assertEqual(j.status()['pending'],phase)
            self.assertEqual(j.status()['completed'],i)
        host.fail=None
        for _ in range(2):
            self.assertEqual(release.Transaction(self.journal(),host).run()['state'],'complete')
        self.assertEqual(host.submitted,list(spec.PHASES))

    def test_torn_or_changed_head_blocks(self):
        j=self.journal()
        j.begin(self.plan,self.pin)
        doc=json.loads(j.path.read_text())
        doc['plan']['key']='drift'
        deploy.atomic(j.path,doc)
        with self.assertRaisesRegex(RuntimeError,'CORRUPT'):self.journal()

    def test_guard_blocks_before_intent(self):
        j=self.journal()
        with self.assertRaisesRegex(RuntimeError,'PLAN_MISMATCH'):j.begin(self.plan,'f'*64)
        j.begin(self.plan,self.pin)
        with self.assertRaisesRegex(RuntimeError,'lost guard'):
            release.Transaction(j,SimulatedHost('guard')).run()
        self.assertIsNone(self.journal().doc['pending'])

    def test_offline_plan_does_not_acquire_live_lock(self):
        with patch.object(deploy,'lock') as lock,patch('builtins.print') as output:
            release.main(['plan','--offline'])
            doc=json.loads(output.call_args.args[0])
            self.assertFalse(doc['activation_authorized'])
            self.assertFalse(doc['live_plan'])
            self.assertEqual(len(doc['manifest']['images']),12)
            self.assertEqual(len(doc['manifest']['database']['pending']),21)
            for action in ['activate','resume','recover']:
                with self.assertRaisesRegex(RuntimeError,'OFFLINE_PLAN_ONLY'):
                    release.main([action,'--offline'])
            lock.assert_not_called()

    def test_unqualified_receipts_denied(self):
        release_doc=spec.manifest()
        with self.assertRaisesRegex(RuntimeError,'QUALIFICATION_SCOPE'):
            spec.qualify(dict(release=digest(release_doc),binding='a'*64,evidence={}),release_doc,'a'*64)

    def test_standalone_storage_cannot_dispatch(self):
        with patch.object(release,'main') as main:
            with self.assertRaisesRegex(RuntimeError,'STORAGE_PLATFORM_MANIFEST'):
                storage.main(deploy,['activate','/different.json','--approve-plan',self.pin])
            main.assert_not_called()

    def test_inventory_pin_tamper(self):
        path=self.path/'zoe-infra/production/image-inventory-v3.tsv'
        path.parent.mkdir(parents=True)
        path.write_bytes(b'drift')
        with self.assertRaisesRegex(RuntimeError,'INVENTORY_DRIFT'):spec.manifest(self.path)


class AdoptionTests(TestCase):
    def run_adoption(self,counts):
        events=['platform-hosting-closed']
        def query(sql,write):
            self.assertEqual(write,sql.startswith('\\set apply true'))
            n=next(counts)
            return 'original|1200|4750|0|0|'+str(n)+('|1000' if write else '')+'\n1|0|0|0|1|1'
        schema.adoption(spec.ROOT,spec.manifest()['database']['adoption'],
            assert_fenced=lambda:None,record=lambda k,v:events.append(k),events=events,psql=query)
        return events

    def test_repeated_bounded_adoption(self):
        events=self.run_adoption(iter([1200,1200,200,200,0]))
        self.assertEqual(events[1:],['platform-adoption-intent','platform-adoption-applied'])

    def test_no_progress_denied(self):
        with self.assertRaisesRegex(RuntimeError,'NO_PROGRESS'):self.run_adoption(iter([3,3,3]))


class ShellTests(TestCase):
    def test_no_runtime_or_delivery_on_shell(self):
        row=dict(Name='/'+runtime.SHELL,Config=dict(User='node',Image='fixture',
            Env=[k+'='+v for k,v in runtime.SHELL_FLAGS.items()]),Mounts=[],
            NetworkSettings=dict(Networks={runtime.SHELL_NETWORK:{}}),
            HostConfig=dict(Memory=805306368,NanoCpus=1000000000,CapDrop=['ALL'],Privileged=False,
                            SecurityOpt=['no-new-privileges']))
        runtime.shell(row,'fixture')
        drift=copy.deepcopy(row)
        drift['Config']['Env'].append('ZOEMAIL_DELIVERY_ENABLED=1')
        with self.assertRaisesRegex(RuntimeError,'SHELL_SCOPE'):runtime.shell(drift,'fixture')


class PeerTests(TestCase):
    def test_learning_mount_and_image_required_on_peer(self):
        from unittest.mock import Mock
        c=Mock()
        pin=spec.manifest()['images']['runner']
        cfg=dict(release=pin['revision'],runner=pin['image'],runtime_policy=dict(retain_published_runtimes=True))
        row=dict(Mounts=[],Config=dict(Image=pin['image']),Image='image')
        c.inspect.return_value=row
        with self.assertRaisesRegex(RuntimeError,'LEARNING_ENROLLMENT'):
            release.routine.platform_retained_learning(c,cfg)
        row['Mounts']=[dict(Type='bind',RW=False,Source='/etc/zoe-housekeeper/learning-runner-admission',
                            Destination='/run/learning-release-admission')]
        im=dict(Id='image',RepoDigests=[pin['image']],Config=dict(Labels={
            'org.opencontainers.image.revision':pin['revision']}))
        with patch.object(release.routine,'routine_healthy',return_value=True):
            c.inspect.side_effect=[row,im,row,dict(im,Id='different')]
            release.routine.platform_retained_learning(c,cfg)
            with self.assertRaisesRegex(RuntimeError,'CANDIDATE_DRIFT'):
                release.routine.platform_retained_learning(c,cfg)

    def test_only_exact_companion_admission_resumes(self):
        from unittest.mock import Mock
        hk,j=Mock(),Mock()
        hk.engine.pending_release_admission.return_value=dict(intent=dict(
            owner=dict(kind='hosting-companions',plan_sha256='a'*64)))
        j.doc=dict(plan_hash='b'*64,pending=dict(phase='signer'),events=[
            dict(event='platform-signer-intent',proof=dict(approval='a'*64))])
        release.admission_guard(hk,j,'resume','b'*64)
        for op,pin in [('plan','b'),('activate','b'),('recover','a')]:
            with self.assertRaisesRegex(RuntimeError,'FOREIGN_ADMISSION'):
                release.admission_guard(hk,j,op,pin*64)
        j.doc['pending']['phase']='storage'
        with self.assertRaisesRegex(RuntimeError,'FOREIGN_ADMISSION'):
            release.admission_guard(hk,j,'resume','b'*64)

    def test_signer_binding_is_exact(self):
        s=release.services
        name=storage.SIGNER
        svc=dict(image='test',ports=s.expected_ports(name))
        change=dict(ref='test',compose=dict(name='zoebuild-web',services={'zoebuild-ingress-signer':svc}))
        release.companions.group(name,change,'test')
        svc['ports'][0]['host_ip']='0.0.0.0'
        with self.assertRaisesRegex(RuntimeError,'PRIVATE_TRANSPORT'):
            release.companions.group(name,change,'test')


class CapabilityTests(TestCase):
    def test_media_candidates_leave_rollback_unchanged(self):
        import activation
        def project(names):
            return dict(services={name:dict(environment={}) for name in names})
        current=project(storage.BUILD)
        for name in storage.BUILD[:2]:
            current['services'][name]['volumes']=[activation.gemini_mount()]
        doc=dict(local=dict(zoebuild=current),remote=dict(zoebuild=current,zoeai=project(storage.AI)))
        # Real manifests are JSON trees with no shared mutable references.
        doc=json.loads(json.dumps(doc))
        new=spec.ai_profile(doc)
        self.assertEqual(new['local'],doc['local'])
        self.assertEqual(spec.ai_profile(new),new)
        for product,group in new['remote'].items():
            for lane,svc in group['services'].items():
                self.assertEqual(activation.gemini_mount() in svc.get('volumes',[]),lane in ('media','zoeai'))
                if lane in (*storage.BUILD[:2],'media','zoeai'):
                    self.assertTrue(spec.AI_FLAGS.items()<=svc['environment'].items())
        doc['remote']['zoeai']['services']['media']['environment']['GEMINI_API_KEY']='inline'
        with self.assertRaisesRegex(RuntimeError,'INLINE_SECRET'):
            spec.ai_profile(doc)

    def test_media_and_all_other_routes_required(self):
        rows=[[name,'gemini' if name.startswith('media.video') else 'openai','fixture',None,'price']
              for name in spec.CAPABILITIES]
        runtime.ai_review(rows)
        for i in range(len(rows)):
            with self.assertRaisesRegex(RuntimeError,'CAPABILITY_MISSING'):
                runtime.ai_review(rows[:i]+rows[i+1:])
        rows[0][-1]=None
        with self.assertRaisesRegex(RuntimeError,'PRICE_MISSING'):
            runtime.ai_review(rows)

    def test_registry_discovers_media_without_spending(self):
        import os,subprocess
        with TemporaryDirectory() as home:
            key=Path(home)/'.zoeskoul/secrets/zoebuild-video-gemini.json'
            key.parent.mkdir(parents=True)
            key.write_text(json.dumps(dict(apiKey='fixture_'+'a'*40)))
            key.chmod(0o600)
            def routes():
                raw=subprocess.check_output(['node','--import','tsx','-e',runtime.AI_MODELS],
                    cwd=spec.ROOT/'apps/zoeai',env=dict(PATH=os.environ['PATH'],HOME=home,
                    NODE_ENV='production',OPENAI_API_KEY='fixture',**spec.AI_FLAGS))
                return {row[0]:row[1] for row in json.loads(raw) if row[0] in spec.MEDIA_ROUTES}
            self.assertEqual(routes(),{'media.image.generate':'openai','media.video.generate':'gemini',
                                       'media.video.poll':'gemini'})
            key.chmod(0o644)
            self.assertEqual(routes(),{'media.image.generate':'openai'})
