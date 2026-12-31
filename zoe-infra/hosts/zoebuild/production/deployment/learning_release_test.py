"""Offline Learning activation and drain tests; no real Docker or host mutation."""
import contextlib
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[4]/'production'))
import housekeeper_test as fixture
import learning_release as lr
h=fixture.hk;e=h.engine;IDS=fixture.IDS


def probe_value(state='closed'):
    return {'admission':dict(schema=1,state=state,sessionRegistryIdle=state=='closed',**{k:0 for k in lr.COUNTS}),
            'work':dict(schema=1,**{k:0 for k in lr.WORK_COUNTS},**{k:False for k in lr.WORK_FLAGS})}


class DrainProofTest(unittest.TestCase):
    def test_exact_schema_and_each_independent_blocker(self):
        self.assertEqual(lr.validate_probe(probe_value(),'closed',idle=True),probe_value())
        for group,fields in [('admission',lr.COUNTS),('work',lr.WORK_COUNTS+lr.WORK_FLAGS)]:
            for field in fields:
                with self.subTest(field=field):
                    d=probe_value();d[group][field]=True if field in lr.WORK_FLAGS else 1
                    with self.assertRaisesRegex(RuntimeError,'LEARNING_RELEASE_(WORKLOAD_BUSY|RECOVERY_REQUIRED)'):
                        lr.validate_probe(d,'closed',idle=True)
        for d in [{'admission':probe_value()['admission']},probe_value('open')]:
            with self.assertRaises(RuntimeError):lr.validate_probe(d,'closed',idle=True)
        d=probe_value();d['work']['cleanupActive']=False
        with self.assertRaises(RuntimeError):lr.validate_probe(d,'closed',idle=True)

    def test_resource_inventory_never_mutates_and_refuses_unknowns(self):
        with tempfile.TemporaryDirectory() as tmp:
            # macOS TMPDIR may use /var rather than its canonical /private/var.
            # Production deliberately requires canonical paths; normalize only the fixture.
            tmp=str(Path(tmp).resolve())
            scope={'uid':os.getuid(),'workspace':tmp};daemon={'id':'daemon','root':'/rootless'}
            cmd=['fixture'];net={'Name':'bridge','Driver':'bridge','Scope':'local'}
            with patch.object(lr,'daemon_identity',return_value=daemon),patch.object(lr,'command',side_effect=['','',json.dumps(net)]) as run:
                lr.executor_empty(scope,cmd,daemon)
                self.assertEqual([c.args[0][1:3] for c in run.call_args_list],[['container','ls'],['volume','ls'],['network','ls']])
            for results in [['stopped-container'],['','leftover-volume'],['','',json.dumps(dict(net,Name='custom'))]]:
                with patch.object(lr,'daemon_identity',return_value=daemon),patch.object(lr,'command',side_effect=results):
                    with self.assertRaises(RuntimeError):lr.executor_empty(scope,cmd,daemon)
            (Path(tmp)/'.zb-db').mkdir();lr.workspace_empty(Path(tmp),os.getuid())
            (Path(tmp)/'.zb-db'/'leftover').touch()
            with self.assertRaisesRegex(RuntimeError,'WORKSPACE_BUSY'):lr.workspace_empty(Path(tmp),os.getuid())
            (Path(tmp)/'.zb-db'/'leftover').unlink()
            (Path(tmp)/'.zb-db').rmdir()
            (Path(tmp)/'.zb-db').symlink_to(Path(tmp),target_is_directory=True)
            with self.assertRaisesRegex(RuntimeError,'WORKSPACE_BUSY'):lr.workspace_empty(Path(tmp),os.getuid())

    def test_drain_rechecks_runtime_gate_and_container(self):
        old={'Id':'1'*64,'Image':IDS[0],'State':{'StartedAt':'old'}};other=copy.deepcopy(old);other['Id']='2'*64
        scope={'uid':1,'socket':'/socket','workspace':'/root'};daemon={'id':'daemon','root':'/rootless'}
        with patch.object(lr,'marker_state',return_value='closed'),patch.object(lr.checks,'inspect',side_effect=[old,other,old,other]), \
             patch.object(lr,'executor_scope',return_value=scope),patch.object(lr,'rootless_command',return_value=['docker']), \
             patch.object(lr,'daemon_identity',return_value=daemon),patch.object(lr,'probe') as probe,patch.object(lr,'executor_empty') as empty:
            self.assertFalse(lr.drain_review(e.D,old['Id'])['activation_authorized']);self.assertEqual(probe.call_count,2);empty.assert_called_once()
        changed=copy.deepcopy(other);changed['State']['StartedAt']='new'
        with patch.object(lr,'marker_state',return_value='closed'),patch.object(lr.checks,'inspect',side_effect=[old,other,old,changed]), \
             patch.object(lr,'executor_scope',return_value=scope),patch.object(lr,'rootless_command',return_value=['docker']), \
             patch.object(lr,'daemon_identity',return_value=daemon),patch.object(lr,'probe'),patch.object(lr,'executor_empty'):
            with self.assertRaisesRegex(RuntimeError,'DRAIN_DRIFT'):lr.drain_review(e.D,old['Id'])

    def test_live_mount_and_other_pool_identity(self):
        row=fixture.row(lr.NAME,IDS[0],repo=lr.REPO);other=fixture.row(lr.OTHER,IDS[2],repo=lr.REPO)
        root='/var/lib/learning/workspaces';socket='/run/user/1000/docker.sock'
        row['Config'].update(User='1000:1000',Labels={'com.docker.compose.project':lr.PROJECT,'com.docker.compose.service':'runner'},
                            Env=['NODE_ENV=production','RUNNER_EXECUTION_POOL='+lr.PROJECT,'DOCKER_SOCKET=/docker.sock','DOCKER_HOST=unix:///docker.sock','RUNNER_WORKSPACE_ROOT='+root]);row['HostConfig']={}
        row['Mounts']=[{'Destination':d,'Source':s,'RW':rw,'Type':'bind'} for d,s,rw in [('/docker.sock',socket,True),(root,root,True),(lr.MARKER_MOUNT,str(lr.MARKER_DIR),False)]]
        other['Config'].update(Labels={'com.docker.compose.project':'zoebuild-runner','com.docker.compose.service':'runner'},Env=['RUNNER_EXECUTION_POOL=zoebuild','RUNNER_WORKSPACE_ROOT=/var/lib/build/workspaces']);other['Mounts']=[]
        self.assertEqual(lr.executor_scope(row,other),{'uid':1000,'socket':socket,'workspace':root})
        for field,value in [('RW',True),('Source','/tmp/fake')]:
            bad=copy.deepcopy(row);bad['Mounts'][2][field]=value
            with self.assertRaisesRegex(RuntimeError,'MOUNT_SCOPE'):lr.executor_scope(bad,other)
        bad=copy.deepcopy(other);bad['Mounts']=[{'Source':socket}]
        with self.assertRaisesRegex(RuntimeError,'SHARED_EXECUTOR'):lr.executor_scope(row,bad)

    def test_compose_render_entire_project_image_only(self):
        with tempfile.TemporaryDirectory() as td:
            wd=Path(td).resolve();base=wd/'compose.yml';base.touch();overlay=wd/'candidate.json';overlay.touch()
            row={'Config':{'Labels':{'com.docker.compose.project.working_dir':str(wd),'com.docker.compose.project.config_files':str(base)}}}
            before={'services':{n:{'image':'old'} for n in ('runner','judge0','judge0-db','judge0-redis','judge0-worker')},'networks':{'internal':{}}}
            after=copy.deepcopy(before);ref=lr.REPO+'@'+IDS[3];after['services']['runner'].update(image=ref,pull_policy='never')
            def output(args,**kw):
                self.assertEqual(kw['env']['COMPOSE_REMOVE_ORPHANS'],'false');self.assertEqual(kw['env']['COMPOSE_IGNORE_ORPHANS'],'true')
                candidate=str(overlay) in args
                if '--hash' in args:return ('runner '+('d' if candidate else 'c')*64+'\n').encode()
                return json.dumps(after if candidate else before).encode()
            with patch.object(lr.subprocess,'check_output',side_effect=output):
                cmd,render,old,new=lr.compose_review(h,e.D,row,ref,overlay)
                self.assertEqual((render,old,new),(before,'c'*64,'d'*64));self.assertEqual(cmd[-2:],['-f',str(overlay)])
                after['services']['judge0']['image']='foreign'
                with self.assertRaisesRegex(RuntimeError,'COMPOSE_DELTA'):lr.compose_review(h,e.D,row,ref,overlay)

    def test_marker_protocol_does_not_adopt_invalid_state(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as td:
            root=Path(td).resolve();marker=root/'learning';marker.mkdir(mode=0o755);marker.chmod(0o755)
            real=Path.lstat
            def root_owned(path,*args,**kwargs):
                s=real(path,*args,**kwargs)
                return SimpleNamespace(st_uid=0,st_mode=s.st_mode,st_nlink=s.st_nlink,st_size=s.st_size)
            with patch.object(Path,'lstat',root_owned),patch.object(lr,'MARKER_DIR',marker):
                self.assertEqual(lr.marker_state(marker),'closed');lr.change_marker(True);self.assertEqual(lr.marker_state(marker),'open')
                lr.change_marker(False);self.assertEqual(lr.marker_state(marker),'closed')
                (marker/'open').symlink_to(root/'foreign')
                with self.assertRaisesRegex(RuntimeError,'MARKER_INVALID'):lr.change_marker(False)


class LearningActivationTest(unittest.TestCase):
    def setUp(self):
        f=self.f=fixture.HousekeeperTests();f.setUp();self.addCleanup(f.doCleanups)
        self.targets,self.baseline,self.ref=f.controller_fixture('infra',lr.REPO,[(lr.NAME,lr.PROJECT,'runner')],rollback=True)
        f.rows[lr.NAME]['State']['StartedAt']='old';f.rows[lr.NAME]['Config']['Labels']['com.docker.compose.config-hash']='c'*64
        f.images.append(fixture.im(IDS[2],lr.REPO));f.rows[lr.OTHER]=fixture.row(lr.OTHER,IDS[2],'2'*64,repo=lr.REPO)
        f.config['pairs'][lr.OTHER]={'current':lr.REPO+'@'+IDS[2],'rollback':None}
        self.host=f.config['host'];self.state='open';self.busy=False;self.lost=False;self.bad_open=False;self.drift=False;self.replacements=[]
        st=contextlib.ExitStack();self.addCleanup(st.close)
        st.enter_context(patch.object(e,'EVIDENCE_UID',os.getuid()));st.enter_context(f.mocks())
        st.enter_context(patch.object(e,'registry_digest_proof'));st.enter_context(patch.object(h,'disk_status',return_value={'admission_block_recommended':False}))
        self.remove=st.enter_context(patch.object(e,'apply_platform_review',side_effect=f.admission_remove))
        self.plan=dict(revision='a'*40,targets=self.targets,baseline=self.baseline,config_sha256=e.digest(f.config),
            projection=lr.projection(h,f.base,'infra',self.host,f.config,self.ref,e.D),scope={'uid':1000,'socket':'/rootless','workspace':'/learning'},
            daemon={'id':'daemon','root':'/rootless','retained_build':{'id':'build','root':'/build'}},
            retained={n:{} for n in lr.RETAINED},compose_render_sha256='e'*64,candidate_compose_sha256='d'*64)
        self.approval=e.digest(self.plan);self.folder=f.base/'direct-rollouts'/('fast-aaaaaaaaa-'+self.approval)
        st.enter_context(patch.object(lr,'marker_state',side_effect=lambda *_:self.state));st.enter_context(patch.object(lr,'change_marker',side_effect=self.gate))
        st.enter_context(patch.object(lr,'continuity',side_effect=self.continuity));st.enter_context(patch.object(lr,'compose_commands',return_value=['docker','compose']))
        st.enter_context(patch.object(lr,'drain_review',side_effect=self.drain));st.enter_context(patch.object(lr,'probe',side_effect=self.probe))
        self.runner=st.enter_context(patch.object(h.subprocess,'run',side_effect=self.run_command))
    def gate(self,opened):self.state='open' if opened else 'closed'
    def continuity(self,*a):
        if self.drift:raise RuntimeError('LEARNING_RELEASE_RETAINED_DRIFT')
        r=self.f.rows[lr.NAME];return r,r['Id']==self.baseline[lr.NAME]['container_id']
    def probe(self,docker,cid,state,*,idle):
        self.assertEqual(state,self.state)
        if state=='open' and self.bad_open and self.replacements:raise RuntimeError('open probe failed')
        return probe_value(state)
    def drain(self,*a,**kw):
        self.assertEqual(self.state,'closed')
        if self.busy:raise RuntimeError('LEARNING_RELEASE_WORKLOAD_BUSY')
        return {'executor':{'id':'daemon','root':'/rootless'}}
    def run_command(self,cmd,**kw):
        f=self.f
        if 'up' not in cmd:
            self.assertEqual(cmd,e.D+['pull','--platform','linux/amd64',self.ref]);f.images.append(f.controller_image(lr.REPO));return
        self.assertEqual(self.state,'closed');self.assertFalse(self.busy);self.assertEqual(cmd[-1],'runner')
        self.assertIn('--no-deps',cmd);self.assertIn('--no-build',cmd);self.assertIn('--wait',cmd);self.replacements.append(cmd)
        r=fixture.row(lr.NAME,IDS[3],'4'*64,repo=lr.REPO);r['State']['StartedAt']='new'
        r['Config']['Labels']={'com.docker.compose.project':lr.PROJECT,'com.docker.compose.service':'runner',
                             'com.docker.compose.project.config_files':str(self.folder/(lr.NAME+'.json'))}
        f.rows[lr.NAME]=r
        if self.lost:raise OSError('lost Compose reply')
    def activate(self):return lr.activate_locked(h,self.f.base,'infra',self.host,self.f.config,self.plan,self.approval,e.D,drain_seconds=0)
    def test_actual_reservation_replacement_and_historical_retry(self):
        self.assertEqual(self.activate(),'complete');self.assertEqual(self.state,'open');self.assertEqual(len(self.replacements),1)
        self.assertIsNone(e.pending_release_admission(self.f.base));self.assertEqual(self.activate(),'historical-complete')
        self.assertEqual(len(self.replacements),1);self.remove.assert_called_once()
        self.assertEqual({i['Id'] for i in self.f.images},{IDS[0],IDS[2],IDS[3]})
    def test_busy_drain_blocks_restart_and_exact_retry(self):
        self.busy=True
        with self.assertRaisesRegex(RuntimeError,'WORKLOAD_BUSY'):self.activate()
        self.assertEqual(self.state,'closed');self.assertIsNotNone(e.pending_release_admission(self.f.base));self.assertFalse(self.replacements)
        self.busy=False;self.assertEqual(self.activate(),'complete');self.remove.assert_called_once()
    def test_lost_compose_reply_and_post_open_probe_retry(self):
        self.lost=True
        with self.assertRaisesRegex(OSError,'lost Compose reply'):self.activate()
        self.assertEqual(self.state,'closed');self.assertEqual(len(self.replacements),1)
        self.bad_open=True
        with self.assertRaisesRegex(RuntimeError,'open probe failed'):self.activate()
        self.assertEqual(self.state,'open');self.assertIsNotNone(e.pending_release_admission(self.f.base))
        self.bad_open=False;self.assertEqual(self.activate(),'complete');self.assertEqual(len(self.replacements),1)
    def test_unowned_closed_gate_and_approval_drift_refuse(self):
        self.state='closed'
        with self.assertRaisesRegex(RuntimeError,'APPROVAL_DRIFT'):self.activate()
        self.runner.assert_not_called();self.assertIsNone(e.pending_release_admission(self.f.base))
        self.plan['scope']['uid']=9
        with self.assertRaisesRegex(RuntimeError,'PLAN_APPROVAL'):self.activate()
    def test_generic_admission_and_restore_cannot_bypass_owner(self):
        with self.assertRaisesRegex(RuntimeError,'LEARNING_ADMISSION_OWNER_REQUIRED'):
            h.admission_intent('infra',self.host,self.f.config,'a'*40,self.targets,self.baseline)
        self.busy=True
        with self.assertRaisesRegex(RuntimeError,'WORKLOAD_BUSY'):self.activate()
        doc=e.pending_release_admission(self.f.base)
        with self.assertRaisesRegex(RuntimeError,'WRONG_CONTROLLER'):h.admission_restore(self.f.base,doc,self.f.config)
        with self.assertRaisesRegex(RuntimeError,'WRONG_CONTROLLER'):h.admission_finish(self.f.base,doc,self.folder/'journal.json')
    def test_retained_drift_after_lost_reply_never_opens(self):
        self.lost=True
        with self.assertRaisesRegex(OSError,'lost Compose reply'):self.activate()
        self.drift=True
        with self.assertRaisesRegex(RuntimeError,'RETAINED_DRIFT'):self.activate()
        self.assertEqual(self.state,'closed');self.assertIsNotNone(e.pending_release_admission(self.f.base))


if __name__=='__main__':unittest.main()
