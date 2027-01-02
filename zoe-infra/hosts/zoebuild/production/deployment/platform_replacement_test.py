import copy
import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch

import platform_replacement as p


class ReplacementTests(unittest.TestCase):
    def setUp(self):
        self.plan={'revision':p.schema.RELEASE,'services':{}}
        self.rows={};self.admitted={};self.events=[];self.proofs={};self.calls=[]
        self.guard=Mock();self.admission=Mock();self.ready=Mock()
        for i,name in enumerate(p.ORDER,1):
            project,lane,_=p.SCOPE[name];ref=p.reference(name)
            self.admitted[ref]='sha256:'+p.PINS[p.SCOPE[name][2]]
            row={'Name':'/'+name,'Id':format(i,'064x'),'Image':'sha256:'+format(i,'064x'),
                 'Config':{'Image':'old','Labels':{p.LABEL+'project':project,p.LABEL+'service':lane,
                     p.LABEL+'config-hash':'a'*64,p.LABEL+'project.config_files':'/base'}},
                 'State':{'Running':False,'Status':'exited','StartedAt':'old','Restarting':False,'OOMKilled':False,'ExitCode':0},
                 'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'no','MaximumRetryCount':0}},
                 'NetworkSettings':{'Networks':{'private':{}}}}
            self.rows[name]=row
            self.plan['services'][name]={'spec':{'service':lane,'compose_files':['/base']},
                'baseline':{'container_id':row['Id']},'identity':p.writers.identity(row),
                'restart':{'Name':'unless-stopped','MaximumRetryCount':0},'candidate_hash':'b'*64,
                'overlay':'/overlay','networks':['private']}
        self.commands=patch.object(p,'commands',side_effect=lambda n,doc,c:['compose',n]);self.commands.start();self.addCleanup(self.commands.stop)

    def inspect(self,d,kind,ref):
        return {'Id':self.admitted[ref],'RepoDigests':[ref],'Os':'linux','Architecture':'amd64',
                'Config':{'Labels':{'org.opencontainers.image.revision':p.schema.RELEASE}}}

    def record(self,name,value):self.events.append(name);self.proofs[name]=copy.deepcopy(value)
    def command(self,cmd):
        name=cmd[1];self.calls.append(name);row=self.rows[name];ref=p.reference(name)
        row['Id']=format(100+p.ORDER.index(name),'064x');row['Image']=self.admitted[ref]
        row['Config']['Image']=ref;row['Config']['Labels'].update({p.LABEL+'config-hash':'b'*64,p.LABEL+'project.config_files':'/base,/overlay'})
        row['State'].update(Running=True,Status='running',StartedAt='new');row['HostConfig']['RestartPolicy']={'Name':'unless-stopped','MaximumRetryCount':0}
        self.assertIn('--no-deps',cmd);self.assertIn('--no-build',cmd);self.assertEqual(cmd[cmd.index('--pull')+1],'never')
        return b''

    def apply(self,**extra):
        args=dict(assert_guard=self.guard,assert_admission=self.admission,assert_ready=self.ready,
                  record=self.record,events=self.events,proofs=self.proofs,rows=lambda:self.rows,
                  command=self.command,inspect=self.inspect)
        args.update(extra)
        return p.replace(self.plan,p.digest(self.plan),self.admitted,**args)

    def test_all_and_resume(self):
        self.assertEqual(set(self.apply()),set(p.ORDER));self.apply();self.assertEqual(self.calls,list(p.ORDER))
        self.assertGreater(self.ready.call_count,5)

    def test_lost_ack_recovers_without_recreate(self):
        def lost(cmd):self.command(cmd);raise RuntimeError('lost reply')
        with self.assertRaisesRegex(RuntimeError,'lost reply'):self.apply(command=lost)
        self.apply();self.assertEqual(self.calls,list(p.ORDER))

    def test_no_effect_never_replays(self):
        def fail(cmd):self.calls.append(cmd[1]);raise RuntimeError('lost reply')
        with self.assertRaisesRegex(RuntimeError,'lost reply'):self.apply(command=fail)
        with self.assertRaisesRegex(RuntimeError,'CANDIDATE_DRIFT'):self.apply()
        self.assertEqual(self.calls,[p.ORDER[0]])

    def test_unadmitted_or_unfenced_no_start(self):
        self.admission.side_effect=RuntimeError('no admission')
        with self.assertRaisesRegex(RuntimeError,'no admission'):self.apply()
        self.assertEqual(self.calls,[]);self.admission.side_effect=None;self.guard.side_effect=RuntimeError('not fenced')
        with self.assertRaisesRegex(RuntimeError,'not fenced'):self.apply()
        self.assertEqual(self.calls,[])

    def test_running_baseline_denied(self):
        self.rows[p.ORDER[0]]['State'].update(Running=True,Status='running')
        with self.assertRaisesRegex(RuntimeError,'WRITER_NOT_STOPPED'):self.apply()
        self.assertEqual(self.calls,[])

    def test_wrong_candidate_labels_and_revision(self):
        def wrong(*args):
            im=self.inspect(*args);im['Config']['Labels']['org.opencontainers.image.revision']='a'*40;return im
        with self.assertRaisesRegex(RuntimeError,'IMAGE_DRIFT'):self.apply(inspect=wrong)
        self.assertEqual(self.calls,[])

    def test_candidate_identity_drift_on_resume(self):
        self.apply();self.rows[p.ORDER[0]]['RestartCount']=1
        with self.assertRaisesRegex(RuntimeError,'JOURNAL_NOT_UPDATED'):self.apply()
        self.assertEqual(self.calls,list(p.ORDER))

    def test_compose_only_image_delta(self):
        name=p.services.PAYMENT;old={'image':'old','environment':{'APP_ORIGIN':'https://zoeskoul.com'},'healthcheck':{'test':['CMD','true']}}
        new=dict(old,image=p.reference(name),pull_policy='never');p.validate_delta(name,old,new)
        new['environment']={'APP_ORIGIN':'https://wrong.invalid'}
        with self.assertRaisesRegex(RuntimeError,'COMPOSE_DELTA'):p.validate_delta(name,old,new)

    def test_candidate_requires_canonical_compose_file_label(self):
        self.apply()
        name=p.ORDER[0]
        labels=self.rows[name]['Config']['Labels']
        labels[p.LABEL+'project.config_files']='/base,/unreviewed'
        with self.assertRaisesRegex(RuntimeError,'CANDIDATE_DRIFT'):self.apply()
        self.assertEqual(self.calls,list(p.ORDER))

    def test_bad_history_denied(self):
        self.events=['platform-peer-started:'+p.ORDER[0]]
        with self.assertRaisesRegex(RuntimeError,'HISTORY'):self.apply()
        self.assertEqual(self.calls,[])


class PlanTests(unittest.TestCase):
    def test_build_and_revalidate_actual_overlay_and_input_pins(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp=str(Path(tmp).resolve())
            d=Path(tmp);observed={};rows={};old_images={};original={}
            for i,name in enumerate(p.ORDER,1):
                project,lane,product=p.SCOPE[name]
                old='ghcr.io/jhector1/zoeskoul-'+product+'@sha256:'+format(i,'064x')
                path=d/(name+'.json');path.write_text('{}')
                iid='sha256:'+format(i,'064x');cid=format(i+10,'064x')
                labels={p.LABEL+'project':project,p.LABEL+'service':lane,p.LABEL+'project.working_dir':tmp,
                        p.LABEL+'project.config_files':str(path),p.LABEL+'config-hash':'a'*64,
                        p.LABEL+'project.environment_file':'/dev/null'}
                rows[name]={'Name':'/'+name,'Id':cid,'Image':iid,'Config':{'Image':old,'Labels':labels},
                            'State':{'Running':True,'Status':'running','StartedAt':'start','Restarting':False,'OOMKilled':False},
                            'RestartCount':0,'HostConfig':{'RestartPolicy':{'Name':'unless-stopped','MaximumRetryCount':0}},
                            'NetworkSettings':{'Networks':{'private':{}}}}
                old_images[old]={'Id':iid,'RepoDigests':[old],'Os':'linux','Architecture':'amd64',
                                 'Config':{'Labels':{'org.opencontainers.image.revision':'a'*40}}}
                observed[name]={'id':cid,'image_id':iid,'ref':old,'proposed_candidate':p.reference(name),
                                'compose_dir':tmp,'compose_files':str(path),'networks':['private']}
                original[name]={'image':old,'environment':{'PRIVATE':'fixture'},'healthcheck':{'test':['CMD','true']}}
            def cmd(args):
                files=[args[i+1] for i,k in enumerate(args) if k=='-f'];name=Path(files[0]).stem
                lane=p.SCOPE[name][1];candidate=len(files)>1
                if '--hash' in args:return (lane+' '+('b' if candidate else 'a')*64).encode()
                data=copy.deepcopy(original[name]);
                if candidate:data.update(json.loads(Path(files[-1]).read_bytes())['services'][lane])
                return json.dumps({'services':{lane:data}}).encode()
            plan=p.build_plan(d,observed,rows=lambda:rows,command=cmd,inspect=lambda a,b,ref:old_images[ref])
            self.assertNotIn('fixture',json.dumps(plan));self.assertEqual(set(plan['services']),set(p.ORDER))
            name=p.ORDER[0];item=plan['services'][name];p.commands(name,item,cmd)
            Path(item['overlay']).unlink()
            with self.assertRaises(FileNotFoundError):p.commands(name,item,cmd)
            self.assertFalse(Path(item['overlay']).exists())
            p.overlay(d,name,create=True);Path(observed[name]['compose_files']).write_text('{"changed":true}')
            with self.assertRaisesRegex(RuntimeError,'INPUT_DRIFT'):p.commands(name,item,cmd)

    def test_exact_discovery_target_required(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp=str(Path(tmp).resolve())
            with self.assertRaisesRegex(RuntimeError,'DISCOVERY_SCOPE'):
                p.build_plan(Path(tmp),{},rows=lambda:{})
