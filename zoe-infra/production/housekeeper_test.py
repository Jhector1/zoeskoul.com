#!/usr/bin/env python3
"""Offline contract tests. Never access Docker or systemd."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('housekeeper',HERE/'housekeeper.py')
hk=importlib.util.module_from_spec(spec);sys.modules['housekeeper']=hk;spec.loader.exec_module(hk)
e=hk.engine
read_native_routines=e.read_routines
REPO=hk.PREFIX+'zoeskoul-payment'
IDS=['sha256:'+str(i)*64 for i in range(1,8)]

def im(i,repo=REPO):
    return {'Id':i,'RepoTags':[],'RepoDigests':[repo+'@'+i], 'Config':{'Labels':{'org.opencontainers.image.revision':'a'*40}},'Created':'2026-12-30T00:00:00Z'}

def row(name,i,cid='1'*64,running=True,repo=REPO):
    return {'Name':'/'+name,'Id':cid,'Image':i,'State':{'Running':running,'Status':'running' if running else 'exited','ExitCode':0,'Health':{'Status':'healthy'}},'Config':{'Image':repo+'@'+i},'Created':'2026-12-30T00:00:00Z'}

class HousekeeperTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve()
        self.manifest={'HOSTS':{'web':['127.0.0.1','fixture'],'infra':['127.0.0.2','fixture-infra']}}
        self.config=hk.new_config('web',self.manifest)
        self.images=[im(i) for i in IDS[:5]]
        self.rows={'zoeskoul-payment':row('zoeskoul-payment',IDS[0]),
                   'zoeskoul-stripe-relay':row('zoeskoul-stripe-relay',IDS[2],'2'*64)}
        self.config['pairs']={'zoeskoul-payment':{'current':REPO+'@'+IDS[0],'rollback':REPO+'@'+IDS[1]},
                              'zoeskoul-stripe-relay':{'current':REPO+'@'+IDS[2],'rollback':None}}
    def planner(self,repo=REPO,**kw):
        return e.platform_family_plan(self.base,'web','fixture',repo,(),self.config['pairs'],[],enrolled=self.rows,**kw)
    def mocks(self):
        stack=contextlib.ExitStack()
        stack.enter_context(patch.object(e,'inventory',side_effect=lambda d:(self.images,{r['Image'] for r in self.rows.values()})))
        stack.enter_context(patch.object(e,'container_rows',side_effect=lambda d:list(self.rows.values())))
        stack.enter_context(patch.object(e,'read_routines',return_value=[]))
        return stack
    def storage_fixture(self,product='zoestorage',rollback=True):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        self.repo=hk.PREFIX+'zoeskoul-'+product
        self.images=[im(i,self.repo) for i in IDS[:3]]
        self.rows={}
        self.config.update(mode='enforce',enabled=[REPO])
        names=[product] if product=='zoestorage' else ['zoeai','interactive','generation','media','research']
        current=self.repo+'@'+IDS[0]
        group=dict(spec=dict(name=product),names=names,ref=current,revision='a'*40)
        config=dict(remote=[],gateway=group) if product=='zoestorage' else dict(remote=[group],gateway=dict(group,names=[]))
        state=dict(schema=2,host='fixture',phase='remote',pending=None,instances={},tracks={},
                   current=dict(mode='remote',config=config))
        for i,n in enumerate(names):
            name=product+'-'+n+'-1'
            cid=str(i+1)*64
            self.rows[name]=row(name,IDS[0],cid,repo=self.repo)
            state['instances'][name]=cid
            state['tracks'][name]=dict(current=current,rollback=self.repo+'@'+IDS[1] if rollback else None,
                                       revision='a'*40,rollbackRevision='a'*40 if rollback else None)
        self.receipt=self.base/'storage-transition.json'
        self.write_state(state)
        return state

    def write_state(self,state):
        self.receipt.write_text(json.dumps(dict(state,seal=e.digest(state))))
        self.receipt.chmod(0o600)

    def scheduled(self):
        return hk.collect(self.base,'web','fixture',self.config)

    def test_storage_enforcement_and_refresh(self):
        self.storage_fixture()
        with self.mocks(),patch.object(e,'record_retention_event') as audit,patch.object(e,'registry_digest_proof') as proof,patch.object(e.subprocess,'run') as remove:
            report=self.scheduled()
            self.assertFalse(report['execution_blocked'],report)
            enrolled=hk.verified_auto_enrollment('web',self.config,report)
            self.assertEqual(enrolled,{self.repo})
            self.assertEqual(hk.apply_report(self.base,'web','fixture',self.config,report,enrolled),([IDS[2]],[]))
            proof.assert_called_once_with(e.D,self.repo+'@'+IDS[2])
            self.assertEqual(remove.call_args.args[0],e.D+['image','rm','--no-prune',IDS[2]])
            self.assertEqual(audit.call_count,2)
            remove.reset_mock()
            proof.side_effect=RuntimeError('RETENTION_REGISTRY_DIGEST')
            self.assertTrue(hk.apply_report(self.base,'web','fixture',self.config,report,enrolled)[1])
            remove.assert_not_called()

    def test_storage_receipt_only_is_not_generic_admission(self):
        self.storage_fixture()
        with self.mocks():
            self.assertIn(hk.STORAGE,hk.RETENTION_COORDINATED['web'])
            self.assertNotIn(hk.STORAGE,hk.AUTO_COORDINATED['web'])
            with self.assertRaisesRegex(RuntimeError,'ADMISSION_SCOPE'):
                hk.admission_plan(self.base,'web','fixture',self.config,{'zoestorage-zoestorage-1':self.repo+'@'+IDS[2]})
            with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTROLLED'):
                hk.require_storage_unowned(self.base,'web','fixture')
        self.receipt.unlink()
        with self.mocks():
            self.assertEqual(self.scheduled()['families'][self.repo]['eligible_count'],0)
            self.assertEqual(hk.verified_auto_enrollment('web',self.config,self.scheduled()),set())

    def test_storage_first_and_pending(self):
        state=self.storage_fixture(rollback=False)
        with self.mocks():
            report=self.scheduled()
            self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),{self.repo})
            self.assertEqual(report['families'][self.repo]['track_pairs']['zoestorage-zoestorage-1'],IDS[:1])
            state.update(phase='reserved',pending={'ref':self.repo+'@'+IDS[2]})
            self.write_state(state)
            pending=self.scheduled()
            self.assertTrue(pending['execution_blocked'])
            self.assertEqual(pending['operation_protection'][0]['images'],[IDS[0],IDS[2]])
            with patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as remove:
                self.assertTrue(hk.apply_report(self.base,'web','fixture',self.config,report,{self.repo})[1])
                remove.assert_not_called()

    def test_ai_shared_tracks_stopped_and_missing(self):
        self.storage_fixture('zoeai')
        with self.mocks():
            report=self.scheduled()
            self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),{self.repo})
            r=report['families'][self.repo]
            self.assertEqual(len(r['track_pairs']),5)
            self.assertEqual(r['eligible_count'],1)
            self.rows['stopped']=row('stopped',IDS[2],'8'*64,False,self.repo)
            self.assertEqual(self.scheduled()['families'][self.repo]['eligible_count'],0)
            del self.rows['stopped']
            self.images[-1]['RepoTags']=['customer.example/project:keep']
            self.assertEqual(self.scheduled()['families'][self.repo]['eligible_count'],0)
            del self.rows['zoeai-media-1']
            self.assertTrue(self.scheduled()['execution_blocked'])

    def test_ai_receipt_drift(self):
        state=self.storage_fixture('zoeai')
        with self.mocks():
            self.rows['zoeai-media-1']['Id']='9'*64
            self.assertTrue(self.scheduled()['execution_blocked'])
            self.receipt.write_text(json.dumps(dict(state,seal='f'*64)))
            self.assertTrue(self.scheduled()['execution_blocked'])

    def first_install_fixture(self):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        self.images=[];self.rows={};self.config.update(mode='enforce',enabled=[],pairs={})
        groups=[];candidates={}
        for i,(project,names) in enumerate((('zoestorage',['zoestorage']),
                     ('zoeai',['zoeai','interactive','generation','media','research']),
                     ('zoehosting',['zoehosting','zoehosting-worker']))):
            repo=hk.PREFIX+'zoeskoul-'+project;ref=repo+'@'+IDS[i];rev=str(i+1)*40
            groups.append(dict(spec=dict(name=project,services={n:dict(image=ref) for n in names}),
                               names=names,ref=ref,revision=rev))
            img=im(IDS[i],repo);img.update(Os='linux',Architecture='amd64')
            img['Config'].update(User='node',Labels={'org.opencontainers.image.revision':rev,
                'org.zoeskoul.'+project.removeprefix('zoe')+'.protocol':'1','org.zoeskoul.node-base':'9'*64})
            candidates[ref]=img
        cfg=dict(firstAIEnrollment=True,local=[],remote=groups[1:],gateway=groups[0],
                 candidate=dict(ref=groups[0]['ref'],revision=groups[0]['revision'],base='9'*64),
                 hostingCandidate=dict(ref=groups[2]['ref'],revision=groups[2]['revision'],base='9'*64))
        plan=dict(intent='activate',target=dict(mode='remote',config=cfg))
        state=dict(schema=2,host='fixture',phase='reserved',intent='activate',plan=e.digest(plan),
                   pending=plan['target'],current=dict(mode='local',config=cfg),tracks={},instances={})
        self.receipt=self.base/'storage-transition.json';self.write_state(state)
        return plan,state,candidates

    def first_install(self,plan):
        return hk.storage_first_admission(self.base,'web','fixture',self.config,plan)

    def consumer_fixture(self):
        plan,state,first=self.first_install_fixture()
        self.images=list(first.values());state['firstAdmission']={r:i['Id'] for r,i in first.items()}
        cfg=plan['target']['config'];repo=hk.PREFIX+'zoeskoul-zoebuild'
        names=['zoebuild','zoebuild-generation-worker','zoebuild-private-authority']
        def group(identity,rev):
            ref=repo+'@'+identity
            return dict(spec=dict(name='zoebuild-web',services={n:dict(image=ref) for n in names}),names=names,ref=ref,revision=rev)
        old=group(IDS[3],'a'*40);new=group(IDS[4],'b'*40)
        cfg['local'].append(old);cfg['remote'].append(new)
        self.images.append(im(IDS[3],repo))
        self.config['enabled']=[repo]
        for i,svc in enumerate(names):
            n='zoebuild-web-'+svc+'-1';r=row(n,IDS[3],str(i+4)*64,repo=repo)
            r['Config']['Labels']={'com.docker.compose.project':'zoebuild-web','com.docker.compose.service':svc}
            self.rows[n]=r;state['instances'][n]=r['Id']
            state['tracks'][n]=dict(current=old['ref'],revision=old['revision'],rollback=None,rollbackRevision=None)
            self.config['pairs'][n]=dict(current=old['ref'],rollback=None)
        state['plan']=e.digest(plan);self.write_state(state)
        candidate=im(IDS[4],repo);candidate.update(Os='linux',Architecture='amd64');candidate['Config']['Labels']['org.opencontainers.image.revision']='b'*40
        return plan,state,new['ref'],candidate

    def consumer_admission(self,plan):
        return hk.storage_consumer_admission(self.base,'web','fixture',self.config,plan)

    def test_storage_consumer_free_slot_exact_retry(self):
        plan,state,ref,candidate=self.consumer_fixture()
        def pull(args,**kw):
            self.assertEqual(args,e.D+['pull','--platform','linux/amd64',ref]);self.images.append(candidate)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e.subprocess,'run',side_effect=pull) as run:
            self.assertEqual(self.consumer_admission(plan),{ref:candidate['Id']})
            self.assertEqual(self.consumer_admission(plan),{ref:candidate['Id']})
            self.assertEqual(run.call_count,1)

    def test_storage_consumer_mail_shared_shell_preserved(self):
        plan,state,buildref,buildimage=self.consumer_fixture()
        project='zoemail-'+'a'*32;repo=hk.MAIL;names=['zoemail','zoemail-archive']
        oldid='sha256:'+'8'*64;newid='sha256:'+'9'*64;shellid='sha256:'+'a'*64
        old=repo+'@'+oldid;new=repo+'@'+newid;shell=repo+'@'+shellid
        cfg=plan['target']['config']
        for mode,ref,rev in [('local',old,'a'*40),('remote',new,'b'*40)]:
            cfg[mode].append(dict(spec=dict(name=project,services={n:dict(image=ref) for n in names}),names=names,ref=ref,revision=rev))
        self.images.extend([im(oldid,repo),im(shellid,repo)])
        self.config['enabled'].append(repo)
        for i,svc in enumerate(names):
            n=project+'-'+svc+'-1';r=row(n,oldid,str(i+7)*64,repo=repo)
            r['Config']['Labels']={'com.docker.compose.project':project,'com.docker.compose.service':svc}
            self.rows[n]=r;state['instances'][n]=r['Id'];state['tracks'][n]=dict(current=old,revision='a'*40,rollback=None,rollbackRevision=None)
            self.config['pairs'][n]=dict(current=old,rollback=None)
        self.rows['zoemail-public-shell']=row('zoemail-public-shell',shellid,'f'*64,repo=repo)
        self.config['pairs']['zoemail-public-shell']=dict(current=shell,rollback=None)
        state['plan']=e.digest(plan);self.write_state(state)
        candidate=im(newid,repo);candidate.update(Os='linux',Architecture='amd64');candidate['Config']['Labels']['org.opencontainers.image.revision']='b'*40
        incoming={buildref:buildimage,new:candidate}
        def pull(args,**kw):self.images.append(incoming[args[-1]])
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e.subprocess,'run',side_effect=pull) as run:
            self.assertEqual(self.consumer_admission(plan),{r:i['Id'] for r,i in incoming.items()})
            self.assertEqual(run.call_count,2)
            self.assertEqual(self.rows['zoemail-public-shell']['Image'],shellid)
            self.assertIn(shellid,{i['Id'] for i in self.images})

    def test_storage_consumer_refuses_unassigned_and_baseline_drift(self):
        plan,state,ref,candidate=self.consumer_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as run:
            self.images.append(im(IDS[5],e.repo_of(ref)))
            with self.assertRaisesRegex(RuntimeError,'SLOT_RECONCILIATION_REQUIRED|UNASSIGNED_IMAGE'):self.consumer_admission(plan)
            self.images.pop();next(iter(self.rows.values()))['Id']='9'*64
            with self.assertRaisesRegex(RuntimeError,'CONSUMER_BASELINE'):self.consumer_admission(plan)
            run.assert_not_called()

    def test_storage_consumer_refuses_prior_rollback_and_first_drift(self):
        plan,state,ref,candidate=self.consumer_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as run:
            repo=e.repo_of(ref);self.images.append(im(IDS[5],repo))
            for n in state['tracks']:
                self.config['pairs'][n]['rollback']=repo+'@'+IDS[5]
                state['tracks'][n].update(rollback=repo+'@'+IDS[5],rollbackRevision='a'*40)
            self.write_state(state)
            with self.assertRaisesRegex(RuntimeError,'SLOT_RECONCILIATION_REQUIRED'):self.consumer_admission(plan)
            self.images.pop(0)
            with self.assertRaisesRegex(RuntimeError,'CANDIDATE_MISSING'):self.consumer_admission(plan)
            run.assert_not_called()

    def test_first_install_reservation_exact_pull_and_retry(self):
        plan,state,candidates=self.first_install_fixture()
        def pull(args,**kw):
            self.assertEqual(args[:-1],e.D+['pull','--platform','linux/amd64'])
            self.assertEqual(hk.storage_state(self.base,'web','fixture')['plan'],e.digest(plan))
            self.images.append(candidates[args[-1]])
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof,patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e.subprocess,'run',side_effect=pull) as run:
            expected={ref:img['Id'] for ref,img in candidates.items()}
            self.assertEqual(self.first_install(plan),expected)
            self.assertEqual(run.call_count,3)
            self.assertEqual(self.first_install(plan),expected)
            self.assertEqual(run.call_count,3)
            self.assertTrue(self.scheduled()['execution_blocked'])
            self.assertEqual(set(self.scheduled()['operation_protection'][0]['images']),set(expected.values()))
            self.assertGreaterEqual(proof.call_count,6)

    def test_first_install_failed_registry_no_pull(self):
        plan,state,candidates=self.first_install_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof',side_effect=RuntimeError('registry')),patch.object(e.subprocess,'run') as run:
            with self.assertRaisesRegex(RuntimeError,'registry'):self.first_install(plan)
            run.assert_not_called()
            self.assertEqual(hk.storage_state(self.base,'web','fixture')['plan'],e.digest(plan))

    def test_first_install_partial_pull_resume(self):
        plan,state,candidates=self.first_install_fixture()
        calls=[]
        def pull(args,**kw):
            calls.append(args[-1])
            self.images.append(candidates[args[-1]])
            if len(calls)==1:raise RuntimeError('lost reply')
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e.subprocess,'run',side_effect=pull):
            with self.assertRaisesRegex(RuntimeError,'lost reply'):self.first_install(plan)
            self.assertEqual(len(self.images),1)
            self.assertEqual(self.first_install(plan),{r:i['Id'] for r,i in candidates.items()})
            self.assertEqual(len(set(calls)),3)
            self.assertEqual(len(calls),3)

    def test_first_install_rejects_old_image_stopped_consumer_wrong_metadata(self):
        import copy
        plan,state,candidates=self.first_install_fixture()
        ref=next(iter(candidates));repo=e.repo_of(ref);candidate=candidates[ref]
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as run:
            self.images=[im(IDS[5],repo)]
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_SLOT'):self.first_install(plan)
            self.images=[candidate];self.rows={'unrelated':row('unrelated',candidate['Id'],running=False,repo=repo)}
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_CONSUMER'):self.first_install(plan)
            self.rows={};self.images=[copy.deepcopy(candidate)]
            self.images[0]['Architecture']='arm64'
            with self.assertRaisesRegex(RuntimeError,'CANDIDATE_IDENTITY'):self.first_install(plan)
            self.images[0]['Architecture']='amd64';self.images[0]['Config']['Labels']['org.zoeskoul.storage.protocol']='2'
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_PROTOCOL'):self.first_install(plan)
            run.assert_not_called()

    def test_first_install_rejects_unbound_plan_and_other_operation(self):
        plan,state,candidates=self.first_install_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as run:
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_RESERVATION'):
                self.first_install(dict(plan,extra=True))
            with patch.object(hk,'collect',return_value={'execution_blocked':True,'operation_protection':[{'reason':'STORAGE_TRANSITION_PENDING'},{'reason':'COORDINATED_RECOVERY_REVIEW_REQUIRED'}]}):
                with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_OTHER_OPERATION'):self.first_install(plan)
            run.assert_not_called()

    def test_first_install_wrong_pull_result_and_disk_pressure(self):
        plan,state,candidates=self.first_install_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':True}) as disk,patch.object(e.subprocess,'run') as run:
            with self.assertRaisesRegex(RuntimeError,'DISK_PRESSURE'):self.first_install(plan)
            run.assert_not_called()
            disk.return_value={'admission_block_recommended':False}
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_PULL_RESULT'):self.first_install(plan)
            self.assertEqual(run.call_count,1)
            self.assertEqual(hk.storage_state(self.base,'web','fixture')['plan'],e.digest(plan))

    def test_first_install_rejects_roster_and_other_stage_reservation(self):
        plan,state,candidates=self.first_install_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e.subprocess,'run') as run:
            with patch.object(hk,'stage_reservations',return_value={'other':{}}):
                with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_OTHER_ADMISSION'):self.first_install(plan)
            group=plan['target']['config']['remote'][0]
            group['names'].remove('media')
            state['plan']=e.digest(plan)
            self.write_state(state)
            with self.assertRaisesRegex(RuntimeError,'FIRST_ENROLLMENT_ROSTER'):self.first_install(plan)
            run.assert_not_called()

    def admission_fixture(self):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        self.images=self.images[:3]
        self.config.update(mode='enforce',enabled=[REPO])
        name='zoeskoul-payment';target=REPO+'@'+IDS[3]
        targets=[[name,'payment','payment',target,REPO]]
        baseline={name:{'container_id':self.rows[name]['Id'],'image':REPO+'@'+IDS[0],
                        'revision':'b'*40,'image_id':IDS[0],'compose_sha256':'c'*64}}
        return name,targets,baseline

    def admission_remove(self,base,role,repo,review,refresh,docker):
        self.assertIsNotNone(e.pending_release_admission(base))
        self.assertEqual(refresh(),review)
        ids=[r['image_id'] for r in review['images'] if r['action']=='eligible-after-revalidation']
        self.assertEqual(ids,[IDS[1]])
        self.images[:]=[i for i in self.images if i['Id'] not in ids]
        return ids

    def controller_fixture(self,role,repo,names, *, rollback=False):
        self.config=hk.new_config(role,self.manifest)
        self.config.update(mode='enforce',enabled=[repo])
        self.images=[im(IDS[0],repo)]+([im(IDS[1],repo)] if rollback else [])
        self.images[0]['Config']['Labels']['org.opencontainers.image.revision']='b'*40
        self.rows={};targets=[];baseline={}
        ref=repo+'@'+IDS[3]
        for i,(name,project,svc) in enumerate(names):
            r=row(name,IDS[0],str(i+1)*64,repo=repo)
            r['Config']['Labels']={'com.docker.compose.project':project,'com.docker.compose.service':svc}
            self.rows[name]=r
            self.config['pairs'][name]={'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1] if rollback else None}
            targets.append([name,project,svc,ref,repo])
            baseline[name]={'container_id':r['Id'],'image':repo+'@'+IDS[0],'revision':'b'*40,'image_id':IDS[0],'compose_sha256':'c'*64}
        return targets,baseline,ref

    def controller_image(self,repo, *, architecture='amd64',revision='a'*40):
        image=im(IDS[3],repo);image.update(Os='linux',Architecture=architecture)
        image['Config']['Labels']['org.opencontainers.image.revision']=revision
        return image

    def test_controller_adapter_existing_enrolled_product_tracks(self):
        # Only the canonical existing-track planner is used; these fixtures
        # deliberately do not claim product-level activation or first release.
        cases=[('web',hk.PREFIX+'zoeskoul-accounts',[('zoeskoul-accounts','web','accounts')]),
               ('web',REPO,[('zoeskoul-payment','payment','payment')]),
               ('infra',hk.PREFIX+'zoeskoul-runner',[('zoeskoul-learning-runner-1','zoeskoul-learning','runner')]),
               ('web',hk.MAIL,[('zoemail-'+'a'*32+'-zoemail-1','zoemail-'+'a'*32,'zoemail'),('zoemail-'+'a'*32+'-zoemail-sync-1','zoemail-'+'a'*32,'zoemail-sync')])]
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()):
            for role,repo,names in cases:
                with self.subTest(role=role,repo=repo),tempfile.TemporaryDirectory() as d:
                    base=Path(d).resolve();targets,baseline,ref=self.controller_fixture(role,repo,names,rollback=True)
                    def pull(cmd,**kwargs):
                        self.assertEqual(cmd,e.D+['pull','--platform','linux/amd64',ref]);self.assertIsNotNone(e.pending_release_admission(base))
                        self.assertEqual({i['Id'] for i in self.images},{IDS[0]})
                        self.images.append(self.controller_image(repo))
                    # Use the real common reservation, projection and receipt
                    # implementation, with Docker eviction and pull mocked.
                    def remove(b,rr,rp,review,refresh,docker):
                        self.assertEqual(b,base);self.assertEqual(refresh(),review)
                        self.assertIsNotNone(e.pending_release_admission(base));self.images.pop(1);return [IDS[1]]
                    with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=remove) as evict,patch.object(hk.subprocess,'run',side_effect=pull) as download:
                        owner={'kind':'learning-release','plan_sha256':'d'*64} if role=='infra' else None
                        if owner:
                            self.rows[names[0][0]]['Config']['Labels']['com.docker.compose.config-hash']='c'*64
                        doc,ids=hk.admission_prepare_and_pull(base,role,self.config['host'],self.config,'a'*40,targets,baseline,owner=owner)
                        self.assertEqual(ids,{ref:IDS[3]});self.assertEqual(e.pending_release_admission(base),doc)
                        self.assertEqual(hk.admission_prepare_and_pull(base,role,self.config['host'],self.config,'a'*40,targets,baseline,owner=owner),(doc,ids))
                        evict.assert_called_once();download.assert_called_once()
                        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[3]})

    def test_controller_adapter_rejects_wrong_local_candidate_before_eviction(self):
        targets,baseline,ref=self.controller_fixture('web',REPO,[('zoeskoul-payment','payment','payment')],rollback=True)
        with self.mocks(),patch.object(hk,'admission_prepare') as reserve,patch.object(hk.subprocess,'run') as pull:
            for kwargs in ({'architecture':'arm64'},{'revision':'c'*40}):
                self.images=self.images[:2]+[self.controller_image(REPO,**kwargs)]
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY'):
                    hk.admission_prepare_and_pull(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            reserve.assert_not_called();pull.assert_not_called()

    def test_controller_adapter_refuses_live_compose_or_revision_drift(self):
        targets,baseline,ref=self.controller_fixture('web',REPO,[('zoeskoul-payment','payment','payment')])
        with self.mocks(),patch.object(hk,'admission_prepare') as reserve,patch.object(hk.subprocess,'run') as pull:
            name=targets[0][0]
            for key,value in (('com.docker.compose.project','wrong'),('com.docker.compose.service','wrong')):
                labels=self.rows[name]['Config']['Labels'];old=labels[key];labels[key]=value
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_SERVICE_IDENTITY'):
                    hk.admission_prepare_and_pull(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
                labels[key]=old
            baseline[name]['revision']='c'*40
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_SERVICE_IDENTITY'):
                hk.admission_prepare_and_pull(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            reserve.assert_not_called();pull.assert_not_called()

    def test_controller_adapter_failed_pull_exact_retry_and_wrong_download(self):
        targets,baseline,ref=self.controller_fixture('web',REPO,[('zoeskoul-payment','payment','payment')],rollback=True)
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.admission_remove) as evict:
            args=(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            with patch.object(hk.subprocess,'run',side_effect=OSError('pull interrupted')):
                with self.assertRaisesRegex(OSError,'pull interrupted'):hk.admission_prepare_and_pull(*args)
            doc=e.pending_release_admission(self.base);self.assertIsNotNone(doc)
            def bad_pull(*a,**kw):self.images.append(self.controller_image(REPO,revision='c'*40))
            with patch.object(hk.subprocess,'run',side_effect=bad_pull):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY'):hk.admission_prepare_and_pull(*args)
            self.assertEqual(e.pending_release_admission(self.base),doc)
            # Refuse automatic removal of an invalid resident image; the
            # operator/controller must reconcile it before the next retry.
            with patch.object(hk.subprocess,'run') as pull:
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY'):hk.admission_prepare_and_pull(*args)
                pull.assert_not_called()
            self.images.pop()
            with patch.object(hk.subprocess,'run',side_effect=lambda *a,**kw:self.images.append(self.controller_image(REPO))):
                self.assertEqual(hk.admission_prepare_and_pull(*args),(doc,{ref:IDS[3]}))
            evict.assert_called_once()

    def test_controller_adapter_requires_exact_pull_result_and_fences_drift(self):
        targets,baseline,ref=self.controller_fixture('web',REPO,[('zoeskoul-payment','payment','payment')])
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}):
            args=(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            with patch.object(hk.subprocess,'run') as pull:
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_MISSING'):hk.admission_prepare_and_pull(*args)
                pull.assert_called_once()
            doc=e.pending_release_admission(self.base);self.assertIsNotNone(doc)
            def drift(*a,**kw):
                self.images.append(self.controller_image(REPO));self.rows[targets[0][0]]['Id']='9'*64
            with patch.object(hk.subprocess,'run',side_effect=drift):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_BASELINE_DRIFT'):hk.admission_prepare_and_pull(*args)
            self.assertEqual(e.pending_release_admission(self.base),doc)

    def test_controller_adapter_unqualified_ai_scope_never_reserves(self):
        targets,baseline,ref=self.controller_fixture('web',hk.ZOEAI,[('zoeai-zoeai-1','zoeai','zoeai')])
        with self.mocks(),patch.object(hk,'admission_prepare') as reserve,patch.object(hk.subprocess,'run') as pull:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_BASELINE'):
                hk.admission_prepare_and_pull(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            reserve.assert_not_called();pull.assert_not_called()

    def test_platform_handoff_requires_complete_receipt_and_disjoint_targets(self):
        name,_,_=self.admission_fixture()
        rev=hk.contract.RELEASE
        folder=self.base/('platform-'+rev)
        folder.mkdir(mode=0o700)
        approval=REPO+'@'+IDS[3]
        previous=REPO+'@'+IDS[0]
        service=dict(candidate=approval,baseline=dict(image=previous,image_id=IDS[0]),
                     candidate_hash='3'*64,overlay=str(folder/(name+'.image.json')))
        plan=dict(peers=dict(services={name:service}))
        target=[[name,name,'payment',approval,REPO]]
        def check(targets=target):
            hk.require_admission_owner(self.base,'web','fixture',dict(kind='payment-release'),targets)
        cfg=dict(remote=[],gateway=dict(spec=dict(name='zoestorage'),ref=hk.STORAGE+'@'+IDS[4],
                 revision=rev,names=['zoestorage']))
        state=dict(schema=2,phase='remote',host='fixture',pending=None,
                   instances={'zoestorage-zoestorage-1':'a'*64},current=dict(mode='remote',config=cfg),
                   tracks={'zoestorage-zoestorage-1':dict(current=cfg['gateway']['ref'],revision=rev)})
        hk.atomic_config(self.base/'storage-transition.json',dict(state,seal=e.digest(state)))
        doc=dict(schema=1,phases=list(hk.contract.PHASES),plan=plan,plan_hash=e.digest(plan),done=[],pending=None)
        def write():hk.atomic_config(folder/'journal.json',dict(doc,checksum=e.digest(doc)))
        write()
        with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTROLLED'):check()
        for phase in hk.contract.PHASES:
            value={name:dict(id='4'*64,image=IDS[3])} if phase=='peers' else 'ok'
            doc['done'].append(dict(phase=phase,evidence=value,proof=e.digest(value)))
        write()
        check()
        with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTROLLED'):check(target+target)
        with self.assertRaisesRegex(RuntimeError,'STORAGE_CONTROLLED'):check([['zoestorage-zoestorage-1','zoestorage','zoestorage',approval,hk.STORAGE]])
        self.images.append(im(IDS[3]))
        r=row(name,IDS[3],'4'*64)
        r['Config']['Labels']={'com.docker.compose.config-hash':service['candidate_hash'],
                              'com.docker.compose.project.config_files':service['overlay']}
        self.assertEqual(hk.platform_pairs(self.base,'web',REPO,self.images,{name:r}),
                         {name:dict(current=approval,rollback=previous)})
        doc['done'][-1]['evidence']='changed'
        write()
        with self.assertRaisesRegex(RuntimeError,'PLATFORM_JOURNAL'):check()

    def test_platform_slots_bound_to_pending_journal_and_exact_retry(self):
        name,targets,_=self.admission_fixture()
        revision=hk.contract.RELEASE
        folder=self.base/('platform-'+revision)
        folder.mkdir(mode=0o700)
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof:
            review=hk.collect(self.base,'web','fixture',self.config)['families'][REPO]
            families={REPO:hk.platform_projection(review,{name:targets[0][3]})}
            plan=dict(slots=families,binding=dict(config=e.digest(self.config),storage='a'*64))
            approval=e.digest(plan)
            doc=dict(schema=1,phases=list(hk.contract.PHASES),plan=plan,plan_hash=approval,done=[],pending=dict(phase='admission'))
            hk.atomic_config(folder/'journal.json',dict(doc,checksum=e.digest(doc)))
            state=dict(schema=2,phase='reserved',intent='activate',host='fixture',tracks={},
                       pending=dict(mode='remote'),current=dict(mode='local'),plan='a'*64,firstAdmission={'ref':IDS[4]})
            hk.atomic_config(self.base/'storage-transition.json',dict(state,seal=e.digest(state)))
            def remove(base,role,repo,review,refresh,docker):
                self.assertEqual(refresh()['track_pairs'],review['track_pairs'])
                self.images.pop(1)
                return [IDS[1]]
            def stage(token=approval):
                hk.platform_release_slots(self.base,'web','fixture',self.config,revision,token,families,'a'*64)
            with patch.object(e,'apply_platform_review',side_effect=remove) as eviction:
                with self.assertRaisesRegex(RuntimeError,'PLATFORM_APPROVAL'):stage('c'*64)
                eviction.assert_not_called()
                with patch.object(e,'registry_digest_proof',side_effect=RuntimeError('offline')):
                    with self.assertRaisesRegex(RuntimeError,'offline'):stage()
                eviction.assert_not_called()
                stage()
                self.assertEqual({call.args[1] for call in proof.call_args_list},{REPO+'@'+IDS[i] for i in (1,3)})
                stage()
                self.images.append(im(IDS[3]))
                stage()
                eviction.assert_called_once()
                hk.platform_slot_inventory(families,self.images,self.rows,pulled=True)
                self.images.append(im(IDS[1]))
                with self.assertRaisesRegex(RuntimeError,'INVENTORY_DRIFT'):stage()
                self.images.pop()
                self.rows[name]['Id']='f'*64
                with self.assertRaisesRegex(RuntimeError,'CONSUMER_DRIFT'):stage()

    def test_admission_durable_before_eviction_and_exact_retry(self):
        name,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof,patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.admission_remove) as remove:
            doc=hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.assertEqual(e.pending_release_admission(self.base),doc)
            self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[2]})
            self.assertEqual(proof.call_count,2)
            self.assertTrue(hk.collect(self.base,'web','fixture',self.config)['execution_blocked'])
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED'):
                hk.admission_prepare(self.base,'web','fixture',self.config,'d'*40,targets,baseline)
            self.assertEqual(hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline),doc)
            self.assertEqual(remove.call_count,1)
            self.images.append(im(IDS[3]))
            hk.admission_verify_pulled(self.base,doc)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RESTORE_CANDIDATE_PRESENT'):
                hk.admission_restore(self.base,doc,self.config)
            self.assertEqual(e.pending_release_admission(self.base),doc)

    def test_admission_registry_refusal_creates_no_receipt_or_eviction(self):
        _,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof',side_effect=RuntimeError('RETENTION_REGISTRY_DIGEST')),patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'RETENTION_REGISTRY_DIGEST'):
                hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.assertIsNone(e.pending_release_admission(self.base));remove.assert_not_called()

    def test_admission_failed_eviction_preserves_receipt_and_never_pulls(self):
        _,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review',return_value=[]),patch.object(e.subprocess,'run') as pull:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_EVICTION_REFUSED'):
                hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.assertIsNotNone(e.pending_release_admission(self.base));pull.assert_not_called()

    def test_admission_restore_uses_exact_digest_and_archives_receipt(self):
        _,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.admission_remove):
            doc=hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            def pull(cmd,**kw):
                self.assertEqual(cmd[-4:],['pull','--platform','linux/amd64',REPO+'@'+IDS[1]])
                self.images.append(im(IDS[1]))
            with patch.object(hk.subprocess,'run',side_effect=pull):hk.admission_restore(self.base,doc,self.config)
            self.assertIsNone(e.pending_release_admission(self.base))
            archived=list(self.base.glob('release-admission-*-restored-*.json'))
            self.assertEqual(len(archived),1);self.assertEqual(e.safe_json(archived[0])['reservation'],doc)

    def test_admission_finish_binds_complete_direct_journal_and_live_overlay(self):
        name,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.admission_remove):
            doc=hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.images.append(im(IDS[3]));hk.admission_verify_pulled(self.base,doc)
            folder=self.base/'direct-rollouts'/'fast-aaaaaaaaa-test';folder.mkdir(parents=True,mode=0o700)
            overlay=folder/(name+'.json');hk.atomic_config(overlay,{'services':{'payment':{'image':targets[0][3],'pull_policy':'never'}}})
            self.rows[name]=row(name,IDS[3],'4'*64)
            self.rows[name]['Config']['Labels']={'com.docker.compose.project':'payment','com.docker.compose.service':'payment','com.docker.compose.project.config_files':str(overlay)}
            journal=folder/'journal.json';state={'revision':'a'*40,'baseline':baseline,'targets':targets,'events':[{'event':'prepared','service':None}]}
            hk.atomic_config(journal,state)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_JOURNAL_INCOMPLETE'):hk.admission_finish(self.base,doc,journal)
            state['events'] += [{'event':'replace-intent','service':name},{'event':'image-replaced','service':name},{'event':'images-replaced','service':None}]
            hk.atomic_config(journal,state);hk.admission_finish(self.base,doc,journal)
            self.assertIsNone(e.pending_release_admission(self.base))
            self.assertEqual(len(list(self.base.glob('release-admission-*-replaced-*.json'))),1)
            self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[2],IDS[3]})

    def test_admission_receipt_tampering_and_baseline_drift_fail_closed(self):
        name,targets,baseline=self.admission_fixture()
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.admission_remove):
            doc=hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.rows[name]['Id']='f'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_BASELINE_DRIFT'):hk.admission_restore(self.base,doc,self.config)
            doc['intent']['revision']='d'*40;hk.atomic_config(self.base/e.ADMISSION_ACTIVE,doc)
            with self.assertRaisesRegex(RuntimeError,'RETENTION_ADMISSION_RECEIPT_INVALID'):e.pending_release_admission(self.base)
            self.assertTrue(hk.collect(self.base,'web','fixture',self.config)['execution_blocked'])

    def test_admission_refuses_unreconciled_family_before_mutation(self):
        _,targets,baseline=self.admission_fixture();self.images.append(im(IDS[4]))
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof,patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RECONCILE_FIRST'):
                hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.assertIsNone(e.pending_release_admission(self.base));proof.assert_not_called();remove.assert_not_called()

    def routine_fixture(self,rollback=False):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        repo=hk.PREFIX+'zoeskoul-web';name='zoeskoul-web'
        self.images=[im(IDS[0],repo),im(IDS[2],repo)]
        self.rows={name:row(name,IDS[0],repo=repo),'zoeskoul-social-challenge-scheduler':row('zoeskoul-social-challenge-scheduler',IDS[2],'2'*64,repo=repo)}
        self.config.update(mode='enforce',enabled=[repo],pairs={name:{'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1] if rollback else None},'zoeskoul-social-challenge-scheduler':{'current':repo+'@'+IDS[2],'rollback':None}})
        if rollback:self.images.append(im(IDS[1],repo))
        return repo,repo+'@'+IDS[3]

    def test_routine_stage_free_slot_and_post_pull_shared_track(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof') as proof,patch.object(e,'apply_platform_review') as remove:
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertTrue(plan['ready_without_eviction']);self.assertEqual(proof.call_args.args[1],ref)
            self.assertIsNone(e.pending_release_admission(self.base));remove.assert_not_called()
            self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
            self.images.append(im(IDS[4],repo))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_SLOT_DRIFT'):hk.stage_pull_verify(plan)

    def stage_remove(self,base,role,repo,review,refresh,docker):
        # Exercise the actual canonical revalidation engine; Docker I/O only
        # is simulated. The receipt must predate even the remove intent.
        doc=hk.stage_reservations(base,role,'fixture')['shared_web']
        self.assertEqual(doc['schema'],2)
        def remove(i):
            self.assertEqual(i,IDS[1]);self.images[:]=[im for im in self.images if im['Id']!=i]
        return e.execute_plan(review,refresh,remove,lambda event,i:None)

    def prepared_stage(self,repo,ref):
        name='zoeskoul-web';r=self.rows[name]
        return {'role':'web','host':'fixture','component_selected':True,'services':[],
                'retained':{'shared_web_candidate':{'name':name,'old_container_id':r['Id'],
                'old_image_id':r['Image'],'rollback_image':repo+'@'+r['Image'],
                'candidate_image':ref,'candidate_image_id':IDS[3]}}}

    def test_native_activation_requires_exact_stage_and_baseline(self):
        repo,ref=self.routine_fixture()
        doc=self.prepared_stage(repo,ref)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}):
            self.images.append(im(IDS[3],repo))
            verify=lambda:hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION'):verify()
            self.images.pop()
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan);verify()
            original=hk.stage_reservations(self.base,'web','fixture')
            self.assertTrue(original)
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='e'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_RESERVATION'):verify()
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='2'*64
            candidate=doc['retained']['shared_web_candidate'];candidate['candidate_image_id']=IDS[4]
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_IDENTITY'):verify()
            candidate['candidate_image_id']=IDS[3]
            with patch.object(e,'pending_release_admission',return_value={'pending':True}):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RECOVERY_REQUIRED'):verify()
            verify();self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),original)
            # A native unresolved transaction must keep even a free-slot pin.
            with patch.object(e,'read_routines',side_effect=RuntimeError('RETENTION_UNRESOLVED_ROUTINE')):
                with self.assertRaisesRegex(RuntimeError,'RETENTION_UNRESOLVED_ROUTINE'):
                    hk.abandon_stage(self.base,'web','fixture','shared_web',original['shared_web']['checksum'])
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),original)

    def test_native_activation_displacement_requires_exact_inventory_and_config(self):
        repo,ref=self.routine_fixture(rollback=True)
        doc=self.prepared_stage(repo,ref)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
            verify=lambda:hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)
            verify();self.images.append(im(IDS[1],repo))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_SLOT_DRIFT'):verify()
            self.images.pop()
            self.config['cache']=not self.config['cache']
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_CONFIG_DRIFT'):verify()

    def test_native_activation_requires_complete_shared_app_roster(self):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        repo=hk.PREFIX+'zoeskoul-zoebuild';ref=repo+'@'+IDS[3]
        targets=sorted(hk.routine_stage_targets('app'))
        self.rows={n:row(n,IDS[0],str(i+1)*64,repo=repo) for i,n in enumerate(targets)}
        self.images=[im(IDS[0],repo)]
        self.config.update(mode='enforce',enabled=[repo],pairs={n:{'current':repo+'@'+IDS[0],'rollback':None} for n in targets})
        plans=[{'name':n,'old_container_id':r['Id'],'old_image_id':r['Image'],
                'rollback_image':repo+'@'+IDS[0],'candidate_image':ref,'candidate_image_id':IDS[3]} for n,r in self.rows.items()]
        doc={'role':'web','host':'fixture','component_selected':True,'services':plans,'retained':{}}
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'app',ref)
            self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
            verify=lambda:hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)
            verify()
            doc['services']=plans[:-1]
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_TARGETS'):verify()
            doc['services']=plans
            plans[0]['candidate_image']=repo+'@'+IDS[4]
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_ACTIVATION_REFERENCE'):verify()
            plans[0]['candidate_image']=ref
            self.images[:]=[im(IDS[3],repo)]
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_INVENTORY_INVALID'):verify()

    def test_native_activation_noop_and_unselected_scope(self):
        repo,_=self.routine_fixture();doc=self.prepared_stage(repo,repo+'@'+IDS[0])
        p=doc['retained']['shared_web_candidate'];p['candidate_image_id']=IDS[0]
        with self.mocks():
            hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)
            doc['component_selected']=False
            hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)
            p['candidate_image_id']=IDS[3]
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_UNSELECTED_REPLACEMENT'):
                hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,doc)

    def test_stage_displaces_only_reviewed_rollback_and_exact_retry(self):
        repo,ref=self.routine_fixture(rollback=True)
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof,patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove) as remove:
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            doc=plan['stage_reservation']['receipt']
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')['shared_web'],doc)
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[2]})
            self.assertIn(repo+'@'+IDS[1],[c.args[1] for c in proof.call_args_list])
            self.assertEqual(hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref),plan)
            self.images.append(im(IDS[3],repo))
            hk.stage_pull_verify(plan)
            self.assertEqual(hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref),plan)
            self.assertEqual(remove.call_count,1)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',repo+'@'+IDS[4])
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RESTORE_CANDIDATE_PRESENT'):
                hk.abandon_stage(self.base,'web','fixture','shared_web',doc['checksum'],config=self.config)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')['shared_web'],doc)
            # The native accepted pair, not observation of the new image,
            # discharges this receipt. Simulate the new reviewed pair.
            self.rows['zoeskoul-web']=row('zoeskoul-web',IDS[3],'4'*64,repo=repo)
            self.config['pairs']['zoeskoul-web']={'current':ref,'rollback':repo+'@'+IDS[0]}
            final=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertNotIn('stage_reservation',final)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
            self.assertEqual(len(list((self.base/hk.STAGE_DIRECTORY/'history').glob('*.json'))),1)

    def test_stage_displacement_registry_refusal_and_failed_eviction(self):
        repo,ref=self.routine_fixture(rollback=True)
        with self.mocks(),patch.object(e,'registry_digest_proof',side_effect=RuntimeError('REGISTRY_OFFLINE')),patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'REGISTRY_OFFLINE'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            remove.assert_not_called();self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review',return_value=[]) as remove:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_EVICTION_REFUSED'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertEqual(remove.call_count,1)
            self.assertIn('shared_web',hk.stage_reservations(self.base,'web','fixture'))
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[1],IDS[2]})
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[2]})

    def test_stage_restore_before_candidate_exact_identity(self):
        repo,ref=self.routine_fixture(rollback=True)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            doc=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)['stage_reservation']['receipt']
            def pull(cmd,**kw):
                self.assertEqual(cmd[-4:],['pull','--platform','linux/amd64',repo+'@'+IDS[1]])
                self.images.append(im(IDS[1],repo))
            with patch.object(hk.subprocess,'run',side_effect=pull) as run:
                hk.abandon_stage(self.base,'web','fixture','shared_web',doc['checksum'],config=self.config)
                self.assertEqual(run.call_count,1)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[1],IDS[2]})
            self.assertTrue(hk.family_complete(hk.collect(self.base,'web','fixture',self.config)['families'][repo]))

    def test_stage_displacement_config_inventory_and_alias_drift(self):
        repo,ref=self.routine_fixture(rollback=True)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove) as remove:
            doc=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)['stage_reservation']['receipt']
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_CONFIG_DRIFT'):
                hk.stage_pull_guard(self.base,'web','fixture',dict(self.config,cache_enabled=True),'shared_web',ref)
            self.images.append(im(IDS[1],repo='example.invalid/foreign'))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISPLACED_ALIAS_DRIFT'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.pop();self.images.append(im(IDS[4],repo))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_INVENTORY_DRIFT'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.pop();self.rows['zoeskoul-social-challenge-scheduler']['Id']='e'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertEqual(remove.call_count,1)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')['shared_web'],doc)

    def test_stage_displacement_refuses_unreconciled_family(self):
        repo,ref=self.routine_fixture(rollback=True);self.images.append(im(IDS[4],repo))
        with self.mocks(),patch.object(e,'registry_digest_proof') as proof,patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_RECONCILE_FIRST'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            proof.assert_not_called();remove.assert_not_called();self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})

    def test_stage_preserves_rollback_required_by_another_track(self):
        repo,ref=self.routine_fixture(rollback=True)
        self.config['pairs']['zoeskoul-social-challenge-scheduler']['rollback']=repo+'@'+IDS[1]
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review') as remove:
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertEqual(plan['stage_reservation']['receipt']['schema'],1)
            self.assertTrue(plan['ready_without_eviction']);remove.assert_not_called()
            self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
            self.assertIn(IDS[1],{im['Id'] for im in self.images})
            self.assertEqual(plan['families'][repo]['track_slots']['zoeskoul-social-challenge-scheduler'],[IDS[2],IDS[1]])

    def test_stage_failed_restore_preserves_receipt_and_exact_retry(self):
        import subprocess
        repo,ref=self.routine_fixture(rollback=True)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            doc=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)['stage_reservation']['receipt']
            with patch.object(hk.subprocess,'run',side_effect=subprocess.CalledProcessError(1,['docker','pull'])):
                with self.assertRaises(subprocess.CalledProcessError):
                    hk.abandon_stage(self.base,'web','fixture','shared_web',doc['checksum'],config=self.config)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')['shared_web'],doc)
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[2]})
            def pull(cmd,**kw):self.images.append(im(IDS[1],repo))
            with patch.object(hk.subprocess,'run',side_effect=pull):
                hk.abandon_stage(self.base,'web','fixture','shared_web',doc['checksum'],config=self.config)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})

    def discard_fixture(self):
        repo,ref=self.routine_fixture(rollback=True)
        stack=self.mocks();self.addCleanup(stack.close)
        stack.enter_context(patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}))
        self.proof=stack.enter_context(patch.object(e,'registry_digest_proof'))
        with patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
        self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
        return repo,ref,plan['stage_reservation']['receipt']

    def discard_remove(self,base,role,repo,review,refresh,docker):
        doc=hk.stage_reservations(base,role,'fixture')['shared_web']
        self.assertEqual(hk.stage_discard_intent(base,doc)['candidate_id'],IDS[3])
        def remove(i):
            self.assertEqual(i,IDS[3]);self.images[:]=[im for im in self.images if im['Id']!=i]
        return e.execute_plan(review,refresh,remove,lambda event,i:None)

    def discard_call(self,doc):
        return hk.discard_stage_candidate(self.base,'web','fixture','shared_web',doc['checksum'],self.config)

    def test_discard_resident_candidate_and_restore_exact_rollback(self):
        repo,ref,doc=self.discard_fixture()
        def pull(cmd,**kw):
            self.assertNotIn(IDS[3],{i['Id'] for i in self.images})
            self.assertEqual(cmd[-4:],['pull','--platform','linux/amd64',repo+'@'+IDS[1]])
            self.images.append(im(IDS[1],repo))
        with patch.object(e,'apply_platform_review',side_effect=self.discard_remove) as remove,patch.object(hk.subprocess,'run',side_effect=pull) as run:
            self.discard_call(doc)
            self.assertEqual(remove.call_count,1);self.assertEqual(run.call_count,1)
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[1],IDS[2]})
        self.assertTrue(hk.family_complete(hk.collect(self.base,'web','fixture',self.config)['families'][repo]))
        archived=[e.safe_json(path) for path in (self.base/hk.STAGE_DIRECTORY/'history').glob('*.json')]
        self.assertEqual(len(archived),1);self.assertEqual(archived[0]['outcome'],'restored-after-candidate-discard')
        self.assertEqual(archived[0]['discard']['candidate_id'],IDS[3])
        # The archived intent does not fence a NEW identical reservation.
        with patch.object(e,'apply_platform_review',side_effect=self.stage_remove):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
        self.assertEqual(plan['stage_reservation']['receipt'],doc)
        self.assertIsNone(hk.stage_discard_intent(self.base,doc))

    def test_discard_intent_fences_and_failed_eviction_retries(self):
        repo,ref,doc=self.discard_fixture()
        with patch.object(e,'apply_platform_review',return_value=[]) as remove,patch.object(hk.subprocess,'run') as pull:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_EVICTION_REFUSED'):self.discard_call(doc)
            pull.assert_not_called()
        self.assertEqual(hk.stage_discard_intent(self.base,doc)['candidate_id'],IDS[3])
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED'):
            hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED'):
            hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,self.prepared_stage(repo,ref))
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_RECOVERY_REQUIRED'):
            hk.abandon_stage(self.base,'web','fixture','shared_web',doc['checksum'],config=self.config)
        # The native handoff calculation cannot unpin an explicit discard.
        rows=dict(self.rows);rows['zoeskoul-web']=row('zoeskoul-web',IDS[3],repo=repo)
        self.assertTrue(e.stage_pair_handoff(doc,self.images,rows,{'zoeskoul-web':[IDS[3],IDS[0]]}))
        self.assertIn(IDS[3],e.stage_reservation_pins(self.base,'web','fixture',self.images,rows,pairs={'zoeskoul-web':[IDS[3],IDS[0]]})['shared_web'])
        with patch.object(e,'apply_platform_review',side_effect=self.discard_remove),patch.object(hk.subprocess,'run',side_effect=lambda *a,**kw:self.images.append(im(IDS[1],repo))):
            self.discard_call(doc)
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})

    def test_discard_interrupted_after_removal_before_restore(self):
        import subprocess
        repo,ref,doc=self.discard_fixture()
        with patch.object(e,'apply_platform_review',side_effect=self.discard_remove),patch.object(hk.subprocess,'run',side_effect=subprocess.CalledProcessError(1,['docker','pull'])):
            with self.assertRaises(subprocess.CalledProcessError):self.discard_call(doc)
        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[2]})
        self.assertIsNotNone(hk.stage_discard_intent(self.base,doc))
        with patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run',side_effect=lambda *a,**kw:self.images.append(im(IDS[1],repo))):
            self.discard_call(doc);remove.assert_not_called()
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})

    def test_discard_refuses_native_evidence_and_shared_pins(self):
        repo,ref,doc=self.discard_fixture()
        prepared=dict(self.prepared_stage(repo,ref),activation_authorized=False)
        folder=self.base/'update-prepared';folder.mkdir(mode=0o700)
        path=folder/(e.digest(prepared)+'.json');hk.atomic_config(path,prepared)
        with patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_NATIVE_EVIDENCE'):self.discard_call(doc)
            path.unlink()
            with patch.object(e,'read_routines',return_value=[('native',prepared,{'status':'rolled-back'})]):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_NATIVE_EVIDENCE'):self.discard_call(doc)
            with patch.object(hk,'operation_protection',return_value=({IDS[3]},[])):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_OTHER_PIN'):self.discard_call(doc)
            remove.assert_not_called()
        self.assertIsNone(hk.stage_discard_intent(self.base,doc))

    def test_discard_refuses_alias_registry_and_live_drift(self):
        repo,ref,doc=self.discard_fixture()
        candidate=next(i for i in self.images if i['Id']==IDS[3])
        with patch.object(e,'apply_platform_review') as remove:
            candidate['RepoTags']=[repo+':mutable']
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_ALIAS_DRIFT'):self.discard_call(doc)
            candidate['RepoTags']=[]
            self.rows['zoeskoul-web']['State']['Health']['Status']='unhealthy'
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_BASELINE_HEALTH'):self.discard_call(doc)
            self.rows['zoeskoul-web']['State']['Health']['Status']='healthy'
            self.rows['unknown']=row('unknown',IDS[3],'e'*64,running=False,repo=repo)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_BASELINE_DRIFT'):self.discard_call(doc)
            del self.rows['unknown']
            with patch.object(e,'registry_digest_proof',side_effect=RuntimeError('REGISTRY_OFFLINE')):
                with self.assertRaisesRegex(RuntimeError,'REGISTRY_OFFLINE'):self.discard_call(doc)
            remove.assert_not_called()
        self.assertIsNone(hk.stage_discard_intent(self.base,doc))

    def test_discard_partial_alias_removal_refuses_restore(self):
        repo,ref,doc=self.discard_fixture()
        with patch.object(e,'apply_platform_review',return_value=[]):
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_EVICTION_REFUSED'):self.discard_call(doc)
        candidate=next(i for i in self.images if i['Id']==IDS[3]);candidate['RepoDigests']=[]
        with patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as pull:
            with self.assertRaises(RuntimeError):self.discard_call(doc)
            remove.assert_not_called();pull.assert_not_called()
        self.assertEqual(hk.stage_discard_intent(self.base,doc)['candidate_id'],IDS[3])

    def native_rollback_fixture(self):
        # Real root-owned-equivalent native binding and journal reader. Only
        # Docker inventory, registry and removal during fixture setup mocked.
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        repo=hk.PREFIX+'zoeskoul-zoebuild-ingress-signer';ref=repo+'@'+IDS[3]
        name=hk.routine_stage_targets('signer')[0];key='signer'
        self.rows={name:row(name,IDS[0],repo=repo)}
        self.images=[im(IDS[0],repo),im(IDS[1],repo)]
        self.config.update(mode='enforce',enabled=[repo],pairs={name:{'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1]}})
        stack=self.mocks();self.addCleanup(stack.close)
        stack.enter_context(patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}))
        self.proof=stack.enter_context(patch.object(e,'registry_digest_proof'))
        def remove(base,role,repo,review,refresh,docker):
            def evict(i):
                self.assertEqual(i,IDS[1]);self.images[:]=[im for im in self.images if im['Id']!=i]
            return e.execute_plan(review,refresh,evict,lambda event,i:None)
        with patch.object(e,'apply_platform_review',side_effect=remove):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,key,ref)
        self.images.append(im(IDS[3],repo));hk.stage_pull_verify(plan)
        doc=plan['stage_reservation']['receipt']
        policy={'Name':'unless-stopped','MaximumRetryCount':0};self.rows[name]['HostConfig']={'RestartPolicy':policy}
        manifest=self.manifest;release='a'*40
        svc={'name':name,'old_container_id':self.rows[name]['Id'],'old_image_id':IDS[0],
             'rollback_image':repo+'@'+IDS[0],'candidate_image':ref,'candidate_image_id':IDS[3],
             'project':'fixture','service':'signer','working_directory':'/fixture','compose_files':['/fixture/compose.yml'],
             'overlays':{'rollback':{'services':{'signer':{'image':repo+'@'+IDS[0]}}}}}
        prepared={'role':'web','host':'fixture','component_selected':True,'services':[svc],
                  'baseline':{name:{'id':svc['old_container_id'],'image_id':IDS[0],'restart_policy':policy}},
                  'kind':'routine-update-preparation','release':release,'activation_authorized':False,
                  'baseline_manifest_sha256':e.digest(manifest)}
        pin=e.digest(prepared);pins={'web':pin,'infra':'f'*64};tool='b'*64
        rid=e.digest({'kind':'routine-update-v1','manifest_sha256':e.digest(manifest),'release':release,'prepared':pins,'tool_sha256':tool})
        scope={'schema':1,'run_id':rid,'manifest_sha256':e.digest(manifest),'web_plan':pin,'infra_plan':pins['infra']}
        folder=self.base/'runs'/rid;folder.mkdir(mode=0o700,parents=True)
        (self.base/'update-prepared').mkdir(mode=0o700)
        hk.atomic_config(self.base/'update-prepared'/(pin+'.json'),prepared)
        hk.atomic_config(folder/'routine.json',{'schema':1,'role':'web','scope':scope,'manifest':manifest,'release':release,'prepared':pins,'tool_sha256':tool,'mutation_authorized':False})
        journal={'schema':1,'role':'web','scope':scope,'status':'rolled-back','finished':'fixture',
                 'events':[{'event':'rollback-health-passed','details':{'migrations_applied':0,'images_removed':False,'customer_acceptance':False}}]}
        path=folder/'routine-journal.json';hk.atomic_config(path,journal)
        stack.enter_context(patch.object(e,'read_routines',side_effect=read_native_routines))
        return doc,name,svc,rid,journal,path

    def native_review_call(self,doc,rid):
        return hk.native_rollback_review(self.base,'web','fixture',doc['component'],doc['checksum'],rid,self.config)

    def native_recreate_fixture(self,name,svc,journal,path):
        folder=path.parent/'routine-overlays';folder.mkdir(mode=0o700)
        overlay=folder/(name+'-rollback.json');hk.atomic_config(overlay,svc['overlays']['rollback'])
        journal.update(restored=[name],containers={name:'e'*64},overlays={name:str(overlay)},
                       overlay_hashes={name:hk.hashlib.sha256(overlay.read_bytes()).hexdigest()})
        self.rows[name]['Id']='e'*64
        self.rows[name]['Config']['Labels']={'com.docker.compose.project':svc['project'],
            'com.docker.compose.service':svc['service'],'com.docker.compose.project.working_dir':svc['working_directory'],
            'com.docker.compose.project.config_files':','.join(svc['compose_files']+[str(overlay)])}
        hk.atomic_config(path,journal)
        return overlay

    def test_native_rollback_review_original_identity_read_only(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        before={p:p.read_bytes() for p in self.base.rglob('*.json')}
        with patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as pull:
            result=self.native_review_call(doc,rid)
            self.assertEqual(result['status'],'LOCAL_WEB_TERMINAL_EVIDENCE_VERIFIED')
            self.assertFalse(result['mutation_authorized']);self.assertTrue(result['pair_rebinding_required'])
            self.assertEqual(result['recreated_targets'],[]);remove.assert_not_called();pull.assert_not_called()
        self.assertEqual(before,{p:p.read_bytes() for p in self.base.rglob('*.json')})
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture')[doc['component']],doc)

    def test_native_rollback_review_recreated_identity_and_overlay(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        overlay=self.native_recreate_fixture(name,svc,journal,path)
        self.assertEqual(self.native_review_call(doc,rid)['recreated_targets'],[name])
        self.rows[name]['Id']='d'*64
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_REPLACEMENT_IDENTITY'):self.native_review_call(doc,rid)
        self.rows[name]['Id']='e'*64;hk.atomic_config(overlay,{'services':{}})
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_OVERLAY'):self.native_review_call(doc,rid)

    def test_native_rollback_review_terminal_and_forward_boundary(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        journal['status']='passed';hk.atomic_config(path,journal)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_TERMINAL'):self.native_review_call(doc,rid)
        journal['status']='rolled-back';journal['events'].insert(0,{'event':'platform-migration-intent','details':{}});hk.atomic_config(path,journal)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_FORWARD_REVIEW'):self.native_review_call(doc,rid)
        journal['events'].pop(0);hk.atomic_config(path,journal)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_RUN'):self.native_review_call(doc,'f'*64)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_WEB_ONLY'):
            hk.native_rollback_review(self.base,'infra','fixture',doc['component'],doc['checksum'],rid,self.config)

    def test_native_rollback_review_refuses_health_consumer_registry_drift(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        self.rows[name]['State']['Health']['Status']='unhealthy'
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_HEALTH'):self.native_review_call(doc,rid)
        self.rows[name]['State']['Health']['Status']='healthy'
        self.rows['unexpected']=row('unexpected',IDS[3],repo=hk.engine.repo_of(doc['reference']))
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_DISCARD_CONTAINER_REFERENCE'):self.native_review_call(doc,rid)
        del self.rows['unexpected'];self.proof.side_effect=RuntimeError('RETENTION_REGISTRY_DIGEST')
        with self.assertRaisesRegex(RuntimeError,'RETENTION_REGISTRY_DIGEST'):self.native_review_call(doc,rid)
        self.proof.side_effect=None
        self.config['cache']=not self.config['cache']
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_CONFIG_DRIFT'):self.native_review_call(doc,rid)

    def native_peer_fixture(self,doc,rid,path,status='new'):
        local=self.native_review_call(doc,rid)
        binding=e.safe_json(path.parent/'routine.json')
        return {'schema':1,'scope':binding['scope'],'peer_host':'fixture-infra',
                'prepared_sha256':local['prepared_sha256'],'journal_sha256':local['journal_sha256'],
                'peer_status':status,'peer_phase_ready':status=='new','peer_active':False,'mutation_authorized':False}

    def native_plan_call(self,doc,rid):
        return hk.native_recovery_plan(self.base,'web','fixture',doc['component'],doc['checksum'],rid,self.config)

    def test_native_recovery_plan_recreated_pair_read_only(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        self.native_recreate_fixture(name,svc,journal,path)
        proof=self.native_peer_fixture(doc,rid,path)
        before={p:p.read_bytes() for p in self.base.rglob('*.json')}
        with patch.object(hk,'native_peer_observation',return_value=proof) as peer,patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as pull:
            result=self.native_plan_call(doc,rid)
            peer.assert_called_once_with(self.base,rid);remove.assert_not_called();pull.assert_not_called()
        pair=result['prior_pairs'][name];repo=e.repo_of(doc['reference'])
        self.assertEqual(pair,{'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1],'container_id':'e'*64,
                               'current_image_id':IDS[0],'rollback_image_id':IDS[1]})
        self.assertEqual(result['status'],'CROSS_HOST_RECOVERY_PLAN_REVIEWED')
        self.assertEqual(result['plan_sha256'],e.digest({k:v for k,v in result.items() if k!='plan_sha256'}))
        for key in ('mutation_authorized','candidate_discard_authorized','pair_rebound'):self.assertFalse(result[key])
        self.assertEqual(before,{p:p.read_bytes() for p in self.base.rglob('*.json')})
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture')[doc['component']],doc)

    def test_native_recovery_plan_peer_binding_and_status_refused(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture();proof=self.native_peer_fixture(doc,rid,path)
        for bad in (dict(proof,peer_host='other'),dict(proof,scope=dict(proof['scope'],run_id='e'*64)),
                    dict(proof,prepared_sha256='a'*64),dict(proof,journal_sha256='a'*64),dict(proof,peer_active=True),
                    dict(proof,peer_status='opened',peer_phase_ready=False),dict(proof,peer_phase_ready=False),
                    dict(proof,mutation_authorized=True),dict(proof,peer_status='drain-aborted')):
            with patch.object(hk,'native_peer_observation',return_value=bad),self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_RESPONSE'):
                self.native_plan_call(doc,rid)
        with patch.object(hk,'native_peer_observation',return_value=self.native_peer_fixture(doc,rid,path,'rolled-back')):
            result=self.native_plan_call(doc,rid)
            self.assertIn('PEER_RELEASE_PAIR_RECONCILIATION_REQUIRED',result['blockers'])

    def test_native_recovery_plan_rechecks_local_after_peer(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture();proof=self.native_peer_fixture(doc,rid,path)
        def peer(*a):
            self.rows[name]['State']['Health']['Status']='unhealthy';return proof
        with patch.object(hk,'native_peer_observation',side_effect=peer),self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_ROLLBACK_HEALTH'):
            self.native_plan_call(doc,rid)
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture')[doc['component']],doc)

    def test_native_recovery_plan_reports_independent_candidate_pin(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture();proof=self.native_peer_fixture(doc,rid,path)
        with patch.object(hk,'native_peer_observation',return_value=proof),patch.object(hk,'operation_protection',return_value=({IDS[3]},[])):
            result=self.native_plan_call(doc,rid)
        self.assertIn('INDEPENDENT_CANDIDATE_PIN',result['blockers'])
        self.assertFalse(result['mutation_authorized'])

    def reserve_fixture(self):
        doc,name,svc,rid,journal,path=self.native_rollback_fixture()
        self.native_recreate_fixture(name,svc,journal,path)
        proof=self.native_peer_fixture(doc,rid,path)
        peer=patch.object(hk,'native_peer_observation',return_value=proof);mock=peer.start();self.addCleanup(peer.stop)
        plan=self.native_plan_call(doc,rid)
        return doc,rid,path,plan,mock

    def reserve_call(self,doc,rid,plan):
        return hk.reserve_native_recovery(self.base,'web','fixture',doc['component'],doc['checksum'],rid,plan['plan_sha256'],self.config)

    def test_native_recovery_intent_durable_exact_retry_and_cancel(self):
        doc,rid,path,plan,_=self.reserve_fixture()
        before={p:p.read_bytes() for p in self.base.rglob('*.json')}
        with patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as pull:
            intent=self.reserve_call(doc,rid,plan)
            self.assertEqual(e.native_recovery_intent(self.base,'web','fixture'),intent)
            self.assertEqual(self.reserve_call(doc,rid,plan),intent)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_DRIFT'):
                hk.cancel_native_recovery(self.base,'web','fixture','a'*64)
            hk.cancel_native_recovery(self.base,'web','fixture',intent['checksum'])
            remove.assert_not_called();pull.assert_not_called()
        self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'))
        folder=self.base/e.STAGE_DIRECTORY/'native-recovery'
        self.assertEqual(e.safe_json(folder/('cancelled-'+intent['checksum']+'.json')),intent)
        self.assertEqual(before,{p:p.read_bytes() for p in before})
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture')[doc['component']],doc)

    def test_native_recovery_intent_rejects_plan_drift_and_conflict(self):
        doc,rid,path,plan,peer=self.reserve_fixture()
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT'):
            self.reserve_call(doc,rid,dict(plan,plan_sha256='a'*64))
        self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'))
        intent=self.reserve_call(doc,rid,plan)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_CONFLICT'):
            self.reserve_call(doc,'f'*64,plan)
        peer.return_value=dict(peer.return_value,peer_status='rolled-back',peer_phase_ready=False)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_APPROVAL_DRIFT'):
            self.reserve_call(doc,rid,plan)
        self.assertEqual(e.native_recovery_intent(self.base,'web','fixture'),intent)

    def test_native_recovery_intent_independent_blockers(self):
        doc,rid,path,plan,peer=self.reserve_fixture()
        peer.return_value=dict(peer.return_value,peer_status='rolled-back',peer_phase_ready=False)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER'):
            self.reserve_call(doc,rid,self.native_plan_call(doc,rid))
        peer.return_value=dict(peer.return_value,peer_status='new',peer_phase_ready=True)
        with patch.object(hk,'operation_protection',return_value=({IDS[3]},[])):
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER'):
                self.reserve_call(doc,rid,self.native_plan_call(doc,rid))
        self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'))

    def test_native_recovery_intent_fences_local_mutations_and_retention(self):
        doc,rid,path,plan,_=self.reserve_fixture()
        self.reserve_call(doc,rid,plan)
        repo=e.repo_of(doc['reference']);self.images.append(im(IDS[5],repo))
        pins=e.stage_reservation_pins(self.base,'web','fixture',self.images,self.rows)
        self.assertEqual(pins[doc['component']],{IDS[0],IDS[3],IDS[5]})
        funcs=[lambda:hk.stage_pull_guard(self.base,'web','fixture',self.config,doc['component'],doc['reference']),
               lambda:hk.abandon_stage(self.base,'web','fixture',doc['component'],doc['checksum'],config=self.config),
               lambda:hk.discard_stage_candidate(self.base,'web','fixture',doc['component'],doc['checksum'],self.config),
               lambda:hk.archive_stage(self.base,doc,'canonical-pair-handoff'),
               lambda:hk.verify_routine_stage_admission(self.base,'web','fixture',self.config,{}),
               lambda:hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,[],{}),
               lambda:hk.apply_report(self.base,'web','fixture',self.config,{},set())]
        with patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as pull:
            for func in funcs:
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_ACTIVE'):func()
            remove.assert_not_called();pull.assert_not_called()

    def test_native_recovery_intent_corruption_fails_closed(self):
        doc,rid,path,plan,_=self.reserve_fixture()
        intent=self.reserve_call(doc,rid,plan)
        active=self.base/e.STAGE_DIRECTORY/'native-recovery'/'active.json'
        bad=dict(intent,run_id='f'*64);hk.atomic_config(active,bad)
        with self.assertRaisesRegex(RuntimeError,'RETENTION_NATIVE_RECOVERY_INTENT_INVALID'):
            e.stage_reservation_pins(self.base,'web','fixture',self.images,self.rows)
        bad['checksum']=e.digest({k:v for k,v in bad.items() if k!='checksum'});hk.atomic_config(active,bad)
        with self.assertRaisesRegex(RuntimeError,'RETENTION_NATIVE_RECOVERY_INTENT_SCOPE'):
            hk.require_no_native_recovery(self.base,'web','fixture')

    def recovery_execution_fixture(self):
        doc,rid,path,plan,peer=self.reserve_fixture();intent=self.reserve_call(doc,rid,plan)
        observed=peer.return_value;remote=self.base/'fixture-peer';remote.mkdir(mode=0o700)
        def exchange(base,run_id,*,action=None,fence_id=None):
            self.assertEqual(run_id,rid)
            if action is None:return observed
            return hk.peer_fence_transition(remote,observed['peer_host'],observed['scope'],fence_id,action,lambda:None)
        peer.side_effect=exchange
        repo=e.repo_of(doc['reference']);calls=[]
        def remove(base,role,repo,review,refresh,docker):
            self.assertIsNotNone(e.native_recovery_peer_fence(remote))
            def evict(i):
                self.assertEqual(i,IDS[3]);calls.append('discard');self.images[:]=[im for im in self.images if im['Id']!=i]
            return e.execute_plan(review,refresh,evict,lambda event,i:None)
        def pull(cmd,**kw):
            self.assertIsNotNone(e.native_recovery_peer_fence(remote));self.assertEqual(cmd[-1],repo+'@'+IDS[1])
            self.assertNotIn(IDS[3],{i['Id'] for i in self.images});calls.append('restore');self.images.append(im(IDS[1],repo))
        return doc,intent,path,remote,peer,exchange,remove,pull,calls

    def test_native_recovery_execute_pair_and_exact_historical_retry(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        before=path.read_bytes();repo=e.repo_of(doc['reference']);name=doc['targets'][0]
        with patch.object(e,'apply_platform_review',side_effect=remove),patch.object(hk.subprocess,'run',side_effect=pull):
            result=hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
            self.assertEqual(hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config),result)
        self.assertEqual(calls,['discard','restore']);self.assertEqual(path.read_bytes(),before)
        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[1]});self.assertIsNone(e.native_recovery_peer_fence(remote))
        self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'));self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
        # Legacy strict planner and scheduled planner both use the new exact
        # restored pair without an operator override or fabricated acceptance.
        reviewed=e.platform_family_plan(self.base,'web','fixture',repo,(),{},[],enrolled=[name])
        self.assertEqual(reviewed['track_pairs'][name],[IDS[0],IDS[1]])
        self.assertEqual(reviewed['accepted_runs'],[]);self.assertEqual(reviewed['pair_sources'][name],'native-rollback-recovery:'+intent['run_id'])
        self.rows[name]['Id']='f'*64
        self.assertIsNone(e.recovered_native_pair(self.base,'web','fixture',repo,name,self.rows[name],self.images,e.read_routines(self.base,'web','fixture')))

    def test_native_recovery_execute_interrupted_pull_and_resume(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        def run():return hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
        with patch.object(e,'apply_platform_review',side_effect=remove),patch.object(hk.subprocess,'run',side_effect=RuntimeError('fixture pull interrupted')):
            with self.assertRaisesRegex(RuntimeError,'fixture pull interrupted'):run()
        self.assertIsNotNone(e.native_recovery_peer_fence(remote));self.assertIsNotNone(e.native_recovery_intent(self.base,'web','fixture'))
        self.assertEqual(calls,['discard']);self.assertEqual({i['Id'] for i in self.images},{IDS[0]})
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_EXECUTION_STARTED'):hk.cancel_native_recovery(self.base,'web','fixture',intent['checksum'])
        with patch.object(e,'apply_platform_review') as evict,patch.object(hk.subprocess,'run',side_effect=pull):
            run();evict.assert_not_called()
        self.assertEqual(calls,['discard','restore']);self.assertIsNone(e.native_recovery_peer_fence(remote))

    def test_native_recovery_execute_lost_peer_release_response(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        def interrupted(*a,**kw):
            result=exchange(*a,**kw)
            if kw.get('action')=='release':raise RuntimeError('fixture lost release response')
            return result
        peer.side_effect=interrupted
        def run():return hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
        with patch.object(e,'apply_platform_review',side_effect=remove),patch.object(hk.subprocess,'run',side_effect=pull):
            with self.assertRaisesRegex(RuntimeError,'fixture lost release response'):run()
        self.assertIsNotNone(e.native_recovery_completion(self.base,intent));self.assertIsNotNone(e.native_recovery_intent(self.base,'web','fixture'))
        self.assertIsNone(e.native_recovery_peer_fence(remote));self.assertEqual(calls,['discard','restore'])
        peer.side_effect=exchange
        with patch.object(e,'apply_platform_review') as evict,patch.object(hk.subprocess,'run') as fetch:
            run();evict.assert_not_called();fetch.assert_not_called()
        self.assertEqual(calls,['discard','restore']);self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'))

    def test_native_recovery_peer_lost_fence_response_cancellation_and_replay(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        def interrupted(*a,**kw):
            result=exchange(*a,**kw)
            if kw.get('action')=='fence':raise RuntimeError('fixture lost fence response')
            return result
        peer.side_effect=interrupted
        with patch.object(e,'apply_platform_review') as evict,patch.object(hk.subprocess,'run') as fetch:
            with self.assertRaisesRegex(RuntimeError,'fixture lost fence response'):
                hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
            evict.assert_not_called();fetch.assert_not_called()
        link=hk.native_peer_link(self.base,intent);self.assertIsNotNone(link)
        self.assertIsNotNone(e.native_recovery_peer_fence(remote))
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_FENCE_ACTIVE'):e.require_no_recovery_fences(remote)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_FENCE_ACTIVE'):e.pending_release_admission(remote)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INTENT_ACTIVE'):e.pending_release_admission(self.base)
        self.assertIsNone(e.pending_release_admission(remote,recovery_read=True))
        peer.side_effect=exchange
        hk.cancel_native_recovery(self.base,'web','fixture',intent['checksum'])
        self.assertIsNone(e.native_recovery_peer_fence(remote));e.require_no_recovery_fences(remote)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_FENCE_ALREADY_RELEASED'):
            exchange(self.base,intent['run_id'],action='fence',fence_id=link['fence_id'])
        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[3]})

    def test_native_recovery_independent_legacy_pin_and_peer_fence_conflict(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        with patch.object(e,'pending_pins',return_value={IDS[3]}),patch.object(e,'apply_platform_review') as evict,patch.object(hk.subprocess,'run') as fetch:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_RECOVERY_INDEPENDENT_BLOCKER'):
                hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
            evict.assert_not_called();fetch.assert_not_called()
        link=hk.bind_native_recovery_peer(self.base,'web','fixture',intent['checksum'],self.config)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_FENCE_CONFLICT'):
            exchange(self.base,intent['run_id'],action='release',fence_id='a'*64)
        self.assertEqual(e.native_recovery_peer_fence(remote)['fence_id'],link['fence_id'])

    def test_native_recovery_archive_interruption_after_stage_removal(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        atomic=hk.atomic_config
        def interrupted(path,value):
            if path.name.startswith('peer-released-'):raise RuntimeError('fixture archive interrupted')
            return atomic(path,value)
        def run():return hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
        with patch.object(e,'apply_platform_review',side_effect=remove),patch.object(hk.subprocess,'run',side_effect=pull),patch.object(hk,'atomic_config',side_effect=interrupted):
            with self.assertRaisesRegex(RuntimeError,'fixture archive interrupted'):run()
        self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
        self.assertEqual(e.native_recovery_intent(self.base,'web','fixture'),intent)
        self.assertIsNone(e.native_recovery_peer_fence(remote));self.assertEqual(calls,['discard','restore'])
        with patch.object(e,'apply_platform_review') as evict,patch.object(hk.subprocess,'run') as fetch:
            run();evict.assert_not_called();fetch.assert_not_called()
        self.assertIsNone(e.native_recovery_intent(self.base,'web','fixture'));self.assertEqual(calls,['discard','restore'])

    def test_native_recovery_next_release_can_displace_restored_rollback(self):
        doc,intent,path,remote,peer,exchange,remove,pull,calls=self.recovery_execution_fixture()
        with patch.object(e,'apply_platform_review',side_effect=remove),patch.object(hk.subprocess,'run',side_effect=pull):
            hk.execute_native_recovery(self.base,'web','fixture',intent['checksum'],self.config)
        repo=e.repo_of(doc['reference']);ref=repo+'@'+IDS[4]
        def remove_previous(base,role,repo,review,refresh,docker):
            def evict(i):
                self.assertEqual(i,IDS[1]);self.images[:]=[im for im in self.images if im['Id']!=i]
            return e.execute_plan(review,refresh,evict,lambda event,i:None)
        with patch.object(e,'apply_platform_review',side_effect=remove_previous):
            staged=hk.stage_pull_guard(self.base,'web','fixture',self.config,doc['component'],ref)
            self.images.append(im(IDS[4],repo));hk.stage_pull_verify(staged)
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')[doc['component']]['reference'],ref)
        self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[4]})

    def test_native_peer_observation_verifies_exact_package(self):
        import io,zipfile,os
        stack=contextlib.ExitStack();self.addCleanup(stack.close)
        stack.enter_context(patch.object(e,'EVIDENCE_UID',os.getuid()))
        run='a'*64;raw=io.BytesIO();source=b'# fixture\n'
        with zipfile.ZipFile(raw,'w') as z:z.writestr('application_update_activation.py',source)
        content=raw.getvalue();tool=hk.hashlib.sha256(content).hexdigest()
        folder=self.base/'runs'/run;code=folder/('routine-code-'+tool);code.mkdir(mode=0o700,parents=True)
        hk.atomic_config(folder/'routine.json',{'role':'web','scope':{'run_id':run},'tool_sha256':tool})
        for path,data in ((code/'package.zip',content),(code/'application_update_activation.py',source)):
            path.write_bytes(data);path.chmod(0o600)
        with patch.object(hk.subprocess,'run',return_value=__import__('types').SimpleNamespace(stdout=b'{"fixture":true}')) as cmd:
            self.assertEqual(hk.native_peer_observation(self.base,run),{'fixture':True})
            self.assertEqual(cmd.call_args.args[0],['/usr/bin/python3','-I','-B',str(code/'application_update_activation.py'),'transaction-recovery-peer-proof'])
            (code/'application_update_activation.py').write_bytes(b'# drift\n')
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_NATIVE_PEER_PACKAGE_DIGEST'):hk.native_peer_observation(self.base,run)
            cmd.assert_called_once()

    def test_routine_stage_disk_and_registry_and_plan_drift(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':True}),patch.object(e,'registry_digest_proof') as proof:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_DISK_PRESSURE'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            proof.assert_not_called()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof',side_effect=RuntimeError('REGISTRY_OFFLINE')):
            with self.assertRaisesRegex(RuntimeError,'REGISTRY_OFFLINE'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
        def drift(*args):self.images.append(im(IDS[4],repo))
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof',side_effect=drift):
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_PLAN_DRIFT'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)

    def test_stage_reservation_protects_candidate_after_crash_before_native_proof(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof'):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            receipt=plan['stage_reservation']['receipt']
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture')['shared_web'],receipt)
            self.assertEqual(e.stage_reservation_pins(self.base,'web','fixture',self.images,self.rows)['shared_web'],{IDS[0]})
            # Another process may observe a completed pull before the native
            # controller has written update-staging or any prepared receipt.
            self.images.append(im(IDS[3],repo))
            report=hk.collect(self.base,'web','fixture',self.config)
            item=next(x for x in report['families'][repo]['images'] if x['image_id']==IDS[3])
            self.assertEqual(item['action'],'keep');self.assertIn('retained-or-in-flight',item['reasons'])
            legacy=e.platform_family_plan(self.base,'web','fixture',repo,(),self.config['pairs'],[],enrolled=self.rows,
                                         inventory_snapshot=(self.images,self.rows),routines_snapshot=[])
            self.assertEqual(next(x for x in legacy['images'] if x['image_id']==IDS[3])['action'],'keep')
            retry=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertEqual(retry['stage_reservation']['receipt'],receipt)
            hk.stage_pull_verify(retry)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',repo+'@'+IDS[4])

    def test_legacy_executable_retention_preserves_unhanded_stage(self):
        repo=hk.PREFIX+'zoeskoul-zoebuild';names=sorted(hk.routine_stage_targets('app'))
        self.images=[im(i,repo) for i in IDS[:3]]
        self.rows={n:row(n,IDS[0],str(i)*64,repo=repo) for i,n in enumerate(names,1)}
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        doc={'schema':1,'role':'web','host':'fixture','component':'app','reference':repo+'@'+IDS[2],
             'baseline':hk.stage_consumers(self.images,self.rows,repo),'targets':names}
        doc['checksum']=e.digest(doc);folder=self.base/hk.STAGE_DIRECTORY;folder.mkdir(mode=0o700)
        hk.atomic_config(folder/'app.json',doc)
        with self.mocks(),patch.object(e,'service_rows',return_value=self.rows),patch.object(e,'accepted_pair',return_value=({IDS[0]},{IDS[1]},['accepted-fixture'])),patch.object(e,'owned_candidates',return_value=set()),patch.object(e,'pending_pins',return_value=set()):
            result=e.executable_plan(self.base,'web','fixture',repo,names,{})
            candidate=next(x for x in result['images'] if x['image_id']==IDS[2])
            self.assertEqual(candidate['action'],'keep');self.assertIn('release-stage/app',candidate['pin_sources'])

    def test_stage_reservation_fences_direct_writer_before_pull(self):
        repo,ref=self.routine_fixture();name='zoeskoul-web'
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review') as remove:
            hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            baseline={name:{'container_id':self.rows[name]['Id'],'image':repo+'@'+IDS[0],'revision':'a'*40,'image_id':IDS[0],'compose_sha256':'c'*64}}
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
                hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,[[name,'web','web',repo+'@'+IDS[4],repo]],baseline)
            self.assertIsNone(e.pending_release_admission(self.base));remove.assert_not_called()

    def test_stage_abandonment_is_exact_and_never_removes_an_image(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review') as remove:
            receipt=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)['stage_reservation']['receipt']
            self.images.append(im(IDS[3],repo))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECEIPT_DRIFT'):
                hk.abandon_stage(self.base,'web','fixture','shared_web','f'*64)
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='e'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_BASELINE_DRIFT'):
                hk.abandon_stage(self.base,'web','fixture','shared_web',receipt['checksum'])
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='2'*64
            hk.abandon_stage(self.base,'web','fixture','shared_web',receipt['checksum'])
            self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})
            archived=list((self.base/hk.STAGE_DIRECTORY/'history').glob('*.json'))
            self.assertEqual(len(archived),1);self.assertEqual(e.safe_json(archived[0])['reservation'],receipt)
            self.assertIn(IDS[3],{i['Id'] for i in self.images});remove.assert_not_called()

    def test_stage_receipt_corruption_and_consumer_drift_fail_closed(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof'):
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.append(im(IDS[3],repo))
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='e'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_BASELINE_DRIFT'):hk.stage_pull_verify(plan)
            self.rows['zoeskoul-social-challenge-scheduler']['Id']='2'*64
            doc=plan['stage_reservation']['receipt'];doc['reference']=repo+'@'+IDS[4]
            hk.atomic_config(self.base/hk.STAGE_DIRECTORY/'shared_web.json',doc)
            self.assertTrue(hk.collect(self.base,'web','fixture',self.config)['execution_blocked'])
            with self.assertRaisesRegex(RuntimeError,'RETENTION_STAGE_RECEIPT_INVALID'):hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)

    def test_stage_fulfilled_not_historical_pin_and_noop_does_not_reserve(self):
        repo,ref=self.routine_fixture()
        with self.mocks(),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'registry_digest_proof'):
            current=repo+'@'+IDS[0]
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',current)
            self.assertNotIn('stage_reservation',plan);hk.stage_pull_verify(plan)
            hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.images.append(im(IDS[3],repo));self.rows['zoeskoul-web']=row('zoeskoul-web',IDS[3],'4'*64,repo=repo)
            self.assertIn('shared_web',e.stage_reservation_pins(self.base,'web','fixture',self.images,self.rows))
            # Image observation alone cannot discharge the prior current pin.
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_STAGE_RECOVERY_REQUIRED'):
                hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            # The native accepted/adopted pair is still required for retirement.
            review=hk.collect(self.base,'web','fixture',self.config)['families'][repo]
            self.assertTrue(review['missing_pairs']);self.assertEqual(review['eligible_count'],0)
            self.config['pairs']['zoeskoul-web']={'current':ref,'rollback':repo+'@'+IDS[0]}
            plan=hk.stage_pull_guard(self.base,'web','fixture',self.config,'shared_web',ref)
            self.assertNotIn('stage_reservation',plan);self.assertEqual(hk.stage_reservations(self.base,'web','fixture'),{})

    def test_zoeai_shared_workers_recognized_but_never_automatically_enrolled(self):
        repo=hk.ZOEAI
        self.images=[im(IDS[0],repo),im(IDS[1],repo)]
        self.rows={f'zoeai-{svc}-1':row(f'zoeai-{svc}-1',IDS[0],str(i)*64,repo=repo)
                   for i,svc in enumerate(('zoeai','interactive','generation','media','research'),1)}
        self.config.update(mode='enforce',enabled=[REPO],pairs={})
        with self.mocks():
            report=hk.collect(self.base,'web','fixture',self.config);review=report['families'][repo]
            self.assertEqual(len(review['consumers']),5);self.assertEqual(review['eligible_count'],0)
            self.assertEqual(review['missing_pairs'],[{'reason':'ZOEAI_RELEASE_WRITER_NOT_QUALIFIED'}])
            self.assertNotIn(repo,report['unmanaged']['repositories'])
            self.assertNotIn(repo,hk.verified_auto_enrollment('web',self.config,report))
            self.assertEqual(hk.enrollment_proposal(self.base,'web','fixture',self.config)['current_only_pairs'],{})
        self.assertTrue(hk.belongs('infra',repo,'zoeai-generation-2'));self.assertFalse(hk.belongs('web',repo,'zoeai-other-1'))
        self.assertNotIn(repo,hk.AUTO_COORDINATED['infra']);self.assertNotIn(repo,hk.AUTO_COORDINATED['web'])

    def mail_fixture(self):
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        key='a'*32;name='zoemail-'+key+'-zoemail-1';repo=hk.MAIL
        self.images=[im(IDS[0],repo),im(IDS[1],repo)];self.rows={name:row(name,IDS[0],repo=repo)}
        self.config.update(mode='enforce',enabled=[hk.PREFIX+'zoeskoul-web'],pairs={})
        folder=self.base/'mail'/key;folder.mkdir(parents=True,mode=0o700)
        state={'status':'complete','route':key,'action':'first','image':repo+'@'+IDS[0],'revision':'a'*40,'services':['zoemail'],'enabled':True,'phases':{k:{'status':'passed'} for k in ('workspace','verify-workspace','public-ingress')}}
        history={'current':{'source':'a'*40,'digest':IDS[0][7:]},'previous':None}
        hk.atomic_config(folder/'state.json',state);hk.atomic_config(folder/'retained.json',history)
        return folder,name,state,history

    def test_first_mail_receipt_auto_enrollment_no_guessed_rollback(self):
        folder,name,state,history=self.mail_fixture()
        with self.mocks():
            report=hk.collect(self.base,'web','fixture',self.config)
            review=report['families'][hk.MAIL]
            self.assertEqual(review['track_pairs'],{name:[IDS[0]]})
            self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),{hk.MAIL})
            self.assertEqual(review['eligible_count'],1)
            state['phases']['verify-workspace']['status']='running';hk.atomic_config(folder/'state.json',state)
            report=hk.collect(self.base,'web','fixture',self.config)
            self.assertTrue(report['families'][hk.MAIL]['missing_pairs']);self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set())

    def test_mail_receipt_upgrades_current_only_and_rejects_conflicting_pair(self):
        folder,name,state,history=self.mail_fixture()
        self.config['pairs'][name]={'current':hk.MAIL+'@'+IDS[0],'rollback':None}
        history['previous']={'source':'a'*40,'digest':IDS[1][7:]};hk.atomic_config(folder/'retained.json',history)
        state.update(action='activate',phases={k:{'status':'passed'} for k in ('backup','preflight','drain','web')});hk.atomic_config(folder/'state.json',state)
        with self.mocks():
            report=hk.collect(self.base,'web','fixture',self.config)
            self.assertEqual(report['families'][hk.MAIL]['track_pairs'][name],[IDS[0],IDS[1]])
            self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),{hk.MAIL})
            self.config['pairs'][name]['rollback']=hk.MAIL+'@'+IDS[2]
            report=hk.collect(self.base,'web','fixture',self.config)
            self.assertEqual(report['families'][hk.MAIL]['missing_pairs'][0]['reason'],'MAIL_RETAINED_PAIR_CONFLICT')

    def test_mail_receipt_invalid_revision_and_lane(self):
        folder,name,state,history=self.mail_fixture()
        state['services']=['zoemail-archive'];hk.atomic_config(folder/'state.json',state)
        self.assertIsNone(hk.mail_history_pair(self.base,name,self.rows[name],self.images))
        state.update(services=['zoemail'],revision='b'*40);hk.atomic_config(folder/'state.json',state)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_MAIL_RECEIPT_REVISION'):
            hk.mail_history_pair(self.base,name,self.rows[name],self.images)

    def test_scope_and_config(self):
        self.assertEqual(hk.validate_config(self.config,self.manifest),'web')
        self.assertTrue(hk.belongs('web',hk.MAIL,'zoemail-'+'f'*32+'-zoemail-projection-1'))
        self.assertFalse(hk.belongs('web',hk.MAIL,'customer-preview'))
        self.config['enabled']=['ghcr.io/jhector1/customer-project']
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ENABLED_SCOPE'):hk.validate_config(self.config,self.manifest)
    def test_two_per_track_and_pending(self):
        with self.mocks():
            review=self.planner(operation_pins={IDS[3]})
            self.assertEqual(review['track_pairs'],{'zoeskoul-payment':[IDS[0],IDS[1]],'zoeskoul-stripe-relay':[IDS[2]]})
            self.assertEqual([x['image_id'] for x in review['images'] if x['action']=='eligible-after-revalidation'],[IDS[4]])
            self.assertFalse(hk.family_complete(review))
            self.assertIn('retained-or-in-flight',next(x['reasons'] for x in review['images'] if x['image_id']==IDS[3]))
    def test_unknown_consumer_blocks(self):
        self.rows['customer-preview']=row('customer-preview',IDS[4],'3'*64)
        with self.mocks():
            review=e.platform_family_plan(self.base,'web','fixture',REPO,(),self.config['pairs'],[],enrolled=('zoeskoul-payment','zoeskoul-stripe-relay'))
            self.assertEqual(review['eligible_count'],0)
            self.assertTrue(any(x['reason']=='UNENROLLED_CONTAINER_REFERENCE' for x in review['missing_pairs']))
    def test_completed_job_reference_not_deleted(self):
        repo=hk.MAIL;self.images=[im(i,repo) for i in IDS[:4]]
        name='zoemail-'+'a'*32+'-zoemail-1';job='zoemail-release'
        self.rows={name:row(name,IDS[0],repo=repo),job:row(job,IDS[2],'2'*64,running=False,repo=repo)}
        self.config['pairs']={name:{'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1]}}
        with self.mocks():
            review=self.planner(repo,completed_jobs={job})
            self.assertNotIn(job,review['track_pairs']);self.assertIn(job,review['completed_job_references']);self.assertFalse(hk.family_complete(review))
            self.assertEqual([r['image_id'] for r in review['images'] if r['action']=='eligible-after-revalidation'],[IDS[3]])
            self.assertIn('container-reference',next(r['reasons'] for r in review['images'] if r['image_id']==IDS[2]))
    def test_artifact_requires_reviewed_pair(self):
        repo=hk.PREFIX+'zilecommerce-migrate';self.rows={};self.images=[im(i,repo) for i in IDS[:4]];self.config['pairs']={}
        with self.mocks():
            review=self.planner(repo)
            self.assertEqual(review['eligible_count'],0)
            self.assertEqual(review['missing_pairs'][0]['reason'],'NO_VERIFIED_RELEASE_TRACK')
            review=self.planner(repo,artifact_pair={'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1]})
            self.assertEqual(review['eligible_count'],2)
    def test_stale_config_pair_not_used(self):
        self.rows['zoeskoul-payment']['Image']=IDS[3];self.rows['zoeskoul-payment']['Config']['Image']=REPO+'@'+IDS[3]
        with self.mocks():
            review=hk.review_family(self.base,'web','fixture',REPO,self.config,self.images,self.rows,set(),[])
            self.assertEqual(review['eligible_count'],0)
            self.assertTrue(any(x.get('service')=='zoeskoul-payment' for x in review['missing_pairs']))
    def test_alias_and_registry_required(self):
        self.images[-1]['RepoTags']=['unmanaged.example/product:keep']
        self.images[-2]['RepoDigests']=[];self.images[-2]['RepoTags']=[REPO+':local-only']
        with self.mocks():
            review=self.planner();self.assertEqual(review['eligible_count'],0)
            self.assertIn('immutable-registry-reference-required',next(x['reasons'] for x in review['images'] if x['image_id']==IDS[3]))
            self.assertIn('shared-repository-alias',next(x['reasons'] for x in review['images'] if x['image_id']==IDS[4]))
    def test_registry_failure_does_not_remove(self):
        with self.mocks(), patch.object(e,'registry_digest_proof',side_effect=RuntimeError('RETENTION_REGISTRY_DIGEST')),patch.object(e.subprocess,'run') as mutate:
            review=self.planner()
            with self.assertRaisesRegex(RuntimeError,'RETENTION_REGISTRY_DIGEST'):
                e.apply_platform_review(self.base,'web','payment',review,self.planner)
            mutate.assert_not_called()
    def test_adaptive_cache_interval_pressure_and_failed_run(self):
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),patch.object(hk.time,'time',return_value=10000) as clock,patch.object(e,'prune_host_build_cache') as prune:
            self.assertTrue(hk.maintain_cache(self.base,'web','fixture',26))
            self.assertFalse(hk.maintain_cache(self.base,'web','fixture',26))
            clock.return_value=13600
            self.assertTrue(hk.maintain_cache(self.base,'web','fixture',26))
            self.assertTrue(hk.maintain_cache(self.base,'web','fixture',90))
            self.assertTrue(hk.maintain_cache(self.base,'web','fixture',26,explicit=True))
            self.assertEqual(prune.call_count,4)
            receipt=e.safe_json(self.base/'housekeeper-cache-last-success.json')
            clock.return_value=18000;prune.side_effect=RuntimeError('CACHE_FAIL')
            with self.assertRaisesRegex(RuntimeError,'CACHE_FAIL'):hk.maintain_cache(self.base,'web','fixture',26)
            self.assertEqual(e.safe_json(self.base/'housekeeper-cache-last-success.json'),receipt)

    def test_cache_only_uses_supported_builder_prune(self):
        with patch.object(e.subprocess,'run') as run, patch.object(e,'output',return_value='  --keep-storage string'):
            e.prune_host_build_cache(pressure=True)
            self.assertEqual(run.call_args.args[0],e.D+['builder','prune','--all','--force','--keep-storage',e.POLICY['webBuildCacheKeepStorage']])
        with patch.object(e.subprocess,'run') as run, patch.object(e,'output',return_value='  --reserved-space string'):
            e.prune_host_build_cache(pressure=True)
            self.assertEqual(run.call_args.args[0],e.D+['builder','prune','--all','--force','--reserved-space',e.POLICY['webBuildCacheKeepStorage']])
        with patch.object(e.subprocess,'run') as run, patch.object(e,'output',return_value='no budget flag'):
            with self.assertRaisesRegex(RuntimeError,'RETENTION_BUILD_CACHE_BUDGET_FLAG_UNAVAILABLE'):e.prune_host_build_cache(pressure=True)
            run.assert_not_called()
    def test_unmanaged_does_not_become_release(self):
        images=self.images+[im(IDS[6],hk.PREFIX+'customer-site')]
        self.assertEqual(hk.unmanaged_inventory('web',images)['repositories'],{hk.PREFIX+'customer-site':1})
    def test_incomplete_coordinated_journal_is_blocker(self):
        folder=self.base/'accounts-payment-v20e21';folder.mkdir(mode=0o700)
        doc={'schema':1,'plan':{'image':REPO+'@'+IDS[4]},'phases':['fence','open'],'done':[],'pending':{'phase':'fence'}}
        doc['plan_hash']=e.digest(doc['plan']);doc['checksum']=e.digest(doc)
        p=folder/'journal.json';p.write_text(json.dumps(doc));p.chmod(0o600)
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),patch.object(hk,'canonical_coordinated_closure',return_value=False),patch.object(hk.recovery,'retired_ids',return_value=None):
            pins,reasons=hk.operation_protection(self.base,'web','fixture',self.images,self.rows,[])
            self.assertIn(IDS[4],pins);self.assertIn('COORDINATED_RECOVERY_REVIEW_REQUIRED',[r['reason'] for r in reasons])
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),patch.object(hk,'canonical_coordinated_closure',return_value=True):
            pins,reasons=hk.operation_protection(self.base,'web','fixture',self.images,self.rows,[])
            self.assertFalse(pins);self.assertFalse(reasons)
    def test_audit_does_not_mutate_and_busy_defers(self):
        report={'schema':1,'role':'web','host':'fixture','families':{},'execution_blocked':False,'operation_protection':[],'unmanaged':{}}
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(hk.os,'geteuid',return_value=0));s.enter_context(patch.object(hk.os,'umask'))
            s.enter_context(patch.dict(hk.os.environ,{},clear=False));s.enter_context(patch.object(hk.socket,'gethostname',return_value='fixture'))
            s.enter_context(patch.object(e,'safe_json',side_effect=lambda p:self.manifest if p==hk.manifest_path() else self.config))
            lock=s.enter_context(patch.object(e,'acquire_deployment_lock',return_value=42));s.enter_context(patch.object(hk.os,'close'))
            s.enter_context(patch.object(hk,'disk_status',return_value={'used_percent':98,'free_bytes':100}))
            s.enter_context(patch.object(hk,'collect',return_value=report));apply=s.enter_context(patch.object(hk,'apply_report'));cache=s.enter_context(patch.object(e,'prune_host_build_cache'))
            s.enter_context(contextlib.redirect_stdout(io.StringIO()))
            self.assertEqual(hk.main(['run']),0);apply.assert_not_called();cache.assert_not_called()
            lock.side_effect=BlockingIOError;self.assertEqual(hk.main(['run']),75);apply.assert_not_called()
    def test_plan_approval_drift_refuses_enable(self):
        report={'schema':1,'role':'web','host':'fixture','families':{},'execution_blocked':False,'operation_protection':[],'unmanaged':{}}
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(hk.os,'geteuid',return_value=0));s.enter_context(patch.object(hk.os,'umask'))
            s.enter_context(patch.dict(hk.os.environ,{},clear=False));s.enter_context(patch.object(hk.socket,'gethostname',return_value='fixture'))
            s.enter_context(patch.object(e,'safe_json',side_effect=lambda p:self.manifest if p==hk.manifest_path() else self.config))
            s.enter_context(patch.object(e,'acquire_deployment_lock',return_value=42));s.enter_context(patch.object(hk.os,'close'))
            s.enter_context(patch.object(hk,'disk_status',return_value={'used_percent':98,'free_bytes':100}))
            s.enter_context(patch.object(hk,'collect',return_value=report));write=s.enter_context(patch.object(hk,'atomic_config'))
            s.enter_context(contextlib.redirect_stdout(io.StringIO()))
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PLAN_DRIFT'):hk.main(['enable','--plan-sha','0'*64])
            write.assert_not_called()


    def historical_fixture(self):
        # The actual canonical journal validator supplies PHASES and checksums.
        # No live Docker, provider or financial acceptance is fabricated.
        r=hk.recovery
        folder=self.base/'accounts-payment-v20e21';folder.mkdir(mode=0o700)
        with r.canonical_modules() as (a,ev,journal,svc):
            doc={'schema':1,'plan':{'refs':[REPO+'@'+IDS[3],REPO+'@'+IDS[4]]},'phases':list(a.PHASES),
                 'done':[],'pending':{'phase':a.PHASES[0]},'started':'fixture'}
            doc['plan_hash']=e.digest(doc['plan']);doc['checksum']=e.digest(doc)
            path=folder/'journal.json';path.write_text(json.dumps(doc));path.chmod(0o600)
            status=journal.Journal(folder,a.PHASES).status()
            common={'journal_hash':status['journal_hash'],'plan_hash':status['plan_hash'],
                    'bundle_sha256':'a'*64,'canonical_release_complete':False}
            for kind,value in [('intent',dict(common,owner_authorization='fixture',exceptions={'browser_acceptance':'pending'})),
                               ('result',dict(common,journal_preserved=True,schedules_restored=True))]:
                raw=json.dumps(value).encode();p=folder/('manual-operational-'+kind+'-'+r.file_sha(raw)+'.json')
                p.write_bytes(raw);p.chmod(0o600)
            rows={n:row(n,IDS[0],format(i+1,'064x')) for i,n in enumerate(sorted(set(svc.review.REQUIRED)|set(svc.ORDER)))}
            for value in rows.values():value['State'].update(Restarting=False,OOMKilled=False)
        return path,rows
    def test_retirement_distinct_from_closure_and_registry_failures(self):
        r=hk.recovery;path,rows=self.historical_fixture();before=path.read_bytes()
        managed=hk.managed_repos('web')
        def fresh():return r.proposal(self.base,'web','fixture',self.images,rows,managed)
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),patch.object(hk,'canonical_coordinated_closure',return_value=False):
            plan=fresh();self.assertEqual(set(plan['registry_recoverable_candidates']),{IDS[3],IDS[4]})
            self.assertFalse(plan['canonical_release_complete'])
            self.assertIsNone(r.retired_ids(self.base,'web','fixture',self.images,managed))
            def proof(docker,ref):
                if ref.endswith(IDS[4]):raise RuntimeError('RETENTION_REGISTRY_DIGEST')
            with patch.object(e,'registry_digest_proof',side_effect=proof) as verify:
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_RETIREMENT_PLAN_DRIFT'):
                    r.prove_and_record(self.base,plan,'0'*64,managed,hk.atomic_config,fresh)
                verify.assert_not_called()
                result=r.prove_and_record(self.base,plan,e.digest(plan),managed,hk.atomic_config,fresh)
            self.assertEqual(result,{'proved':[IDS[3]],'still_pinned':[IDS[4]]})
            self.assertEqual(path.read_bytes(),before)
            self.assertFalse((path.parent/'independent-closure.json').exists())
            pins,reasons=hk.operation_protection(self.base,'web','fixture',self.images,rows,[])
            self.assertEqual(pins,{IDS[4]});self.assertEqual(reasons[-1]['reason'],'COORDINATED_HISTORICAL_LOCAL_RESIDENCY_RETIRED')
            self.assertFalse(reasons[-1]['canonical_release_complete'])
            # The next scheduled enforce run retries only previously approved
            # exact registry refs, without modifying the historical record.
            with patch.dict(r.RETRY_PROOFS,{},clear=True),patch.object(e,'registry_digest_proof') as verify:
                self.assertEqual(r.retired_ids(self.base,'web','fixture',self.images,managed,retry_unverified=True),{IDS[3],IDS[4]})
                self.assertEqual(r.retired_ids(self.base,'web','fixture',self.images,managed,retry_unverified=True),{IDS[3],IDS[4]})
                self.assertEqual(verify.call_count,1)
            # A later historical mutation or distinct recovery invalidates the record.
            (path.parent/'abort.json').write_text('{}');(path.parent/'abort.json').chmod(0o600)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_DIFFERENT_RECOVERY_PRESENT'):
                r.retired_ids(self.base,'web','fixture',self.images,managed)
    def test_retirement_refuses_drift_and_tampered_receipts(self):
        r=hk.recovery;path,rows=self.historical_fixture();managed=hk.managed_repos('web')
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()):
            plan=r.proposal(self.base,'web','fixture',self.images,rows,managed)
            with patch.object(e,'registry_digest_proof'):
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_RETIREMENT_PLAN_DRIFT'):
                    r.prove_and_record(self.base,plan,e.digest(plan),managed,hk.atomic_config,lambda:dict(plan,host='other'))
            self.assertFalse(r.record_path(self.base).exists())
            receipt=next(path.parent.glob('manual-operational-intent-*.json'))
            receipt.write_bytes(receipt.read_bytes()+b' ')
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_MANUAL_RECEIPT_HASH'):
                r.proposal(self.base,'web','fixture',self.images,rows,managed)
    def test_enrollment_current_only_and_preserve_verified_pairs(self):
        # Existing approved pair is retained; only the second track lacks history.
        del self.config['pairs']['zoeskoul-stripe-relay']
        with self.mocks(),patch.object(e,'EVIDENCE_UID',__import__('os').getuid()):
            plan=hk.enrollment_proposal(self.base,'web','fixture',self.config)
            self.assertEqual(plan['current_only_pairs'],{'zoeskoul-stripe-relay':{'current':REPO+'@'+IDS[2],'rollback':None}})
            self.assertNotIn('zoeskoul-payment',plan['current_only_pairs'])
            with patch.object(e,'registry_digest_proof') as verify,patch.object(hk,'atomic_config') as write:
                with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ENROLLMENT_PLAN_DRIFT'):
                    hk.adopt_enrollment(self.base,'web','fixture',self.config,plan,'0'*64,self.manifest)
                write.assert_not_called();verify.assert_not_called()
                config=hk.adopt_enrollment(self.base,'web','fixture',self.config,plan,e.digest(plan),self.manifest)
                self.assertEqual(config['pairs']['zoeskoul-payment'],self.config['pairs']['zoeskoul-payment'])
                self.assertIsNone(config['pairs']['zoeskoul-stripe-relay']['rollback'])
                self.assertEqual(verify.call_count,1)
            reviewed=hk.collect(self.base,'web','fixture',config)['families'][REPO]
            self.assertEqual(reviewed['eligible_count'],2)
    def test_tag_bound_current_only(self):
        repo=hk.PREFIX+'zilecommerce-admin';self.images=[im(i,repo) for i in IDS[:4]]
        name='zilecommerce-contabo-administrator-1';tag=repo+':sha-'+'a'*40
        self.images[0]['RepoTags']=[tag];self.rows={name:row(name,IDS[0],repo=repo)};self.rows[name]['Config']['Image']=tag
        self.config['pairs']={}
        with self.mocks(),patch.object(e,'EVIDENCE_UID',__import__('os').getuid()):
            plan=hk.enrollment_proposal(self.base,'web','fixture',self.config)
            self.assertEqual(plan['current_only_pairs'][name]['current'],repo+'@'+IDS[0])
            self.config['pairs']=plan['current_only_pairs']
            review=hk.collect(self.base,'web','fixture',self.config)['families'][repo]
            self.assertEqual(review['eligible_count'],3)
            self.images[0]['RepoTags']=[]
            self.assertEqual(hk.collect(self.base,'web','fixture',self.config)['families'][repo]['eligible_count'],0)
    def test_migration_artifact_exact_release_tag(self):
        tracks={'zilecommerce-contabo-administrator-1':'zilecommerce-admin','zilecommerce-contabo-commerce-api-1':'zilecommerce-commerce-api','zilecommerce-contabo-hamoc-1':'zilecommerce-hamoc-store'}
        images=[];rows={}
        for i,(name,short) in enumerate(tracks.items()):
            repo=hk.PREFIX+short;tag=repo+':sha-'+'a'*40
            image=im(IDS[i],repo);image['RepoTags']=[tag];images.append(image)
            rows[name]=row(name,IDS[i],format(i+1,'064x'),repo=repo);rows[name]['Config']['Image']=tag
        repo=hk.PREFIX+'zilecommerce-migrate';image=im(IDS[3],repo);image['RepoTags']=[repo+':sha-'+'a'*40];images.append(image)
        self.assertEqual(hk.commerce_migration_proposal(images,rows),{'current':repo+'@'+IDS[3],'rollback':None})
        rows['zilecommerce-contabo-hamoc-1']['Config']['Image']=hk.PREFIX+'zilecommerce-hamoc-store:sha-'+'b'*40
        self.assertIsNone(hk.commerce_migration_proposal(images,rows))
    def test_single_snapshot_and_independent_registry_deferral(self):
        with self.mocks(),patch.object(e,'EVIDENCE_UID',__import__('os').getuid()):
            report=hk.collect(self.base,'web','fixture',self.config)
            self.assertEqual(e.inventory.call_count,1)
            self.assertEqual(report['families'][REPO]['eligible_count'],2)
            def remove(base,role,repo,review,refresh,docker):
                image=review['images'][0]['image_id']
                if image==IDS[3]:raise RuntimeError('RETENTION_REGISTRY_DIGEST')
                return [image]
            with patch.object(e,'apply_platform_review',side_effect=remove):
                removed,deferred=hk.apply_report(self.base,'web','fixture',self.config,report,{REPO})
            self.assertEqual(removed,[IDS[4]])
            self.assertEqual(deferred[0]['image_id'],IDS[3])
    def test_reconcile_one_session_enables_full_coordinated_scope(self):
        config_path=self.base/'housekeeper-config.json'
        with self.mocks(),patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),patch.object(hk,'CONFIG',config_path), \
             patch.object(hk.sys.stdin,'isatty',return_value=True),patch.object(hk,'approve_phrase') as approve, \
             patch.object(hk,'disk_status',return_value={'used_percent':75,'free_bytes':100}),contextlib.redirect_stdout(io.StringIO()):
            hk.atomic_config(config_path,self.config)
            def apply(base,role,host,config,report,selected,docker):
                self.assertEqual(selected,{REPO})
                remove={i['image_id'] for i in report['families'][REPO]['images'] if i['action']=='eligible-after-revalidation'}
                self.images[:]=[im for im in self.images if im['Id'] not in remove]
                return sorted(remove),[]
            with patch.object(hk,'apply_report',side_effect=apply):
                self.assertEqual(hk.reconcile(self.base,'web','fixture',self.config,self.manifest),0)
            config=e.safe_json(config_path)
            self.assertEqual(config['mode'],'enforce');self.assertTrue(config['cache'])
            self.assertEqual(set(config['enabled']),hk.AUTO_COORDINATED['web'])
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[1],IDS[2]})
            self.assertEqual(approve.call_count,1)
    def test_cache_scheduler_can_be_enabled_without_image_approval(self):
        base=patch.object(e,'BASE',self.base);base.start();self.addCleanup(base.stop)
        report={'schema':1,'role':'web','host':'fixture','families':{},'execution_blocked':True,'operation_protection':[{'reason':'COORDINATED_RECOVERY_REVIEW_REQUIRED','images':[]}],'unmanaged':{}}
        with contextlib.ExitStack() as s:
            s.enter_context(patch.object(hk.os,'geteuid',return_value=0));s.enter_context(patch.object(hk.os,'umask'))
            s.enter_context(patch.dict(hk.os.environ,{},clear=False));s.enter_context(patch.object(hk.socket,'gethostname',return_value='fixture'))
            s.enter_context(patch.object(e,'safe_json',side_effect=lambda p:self.manifest if p==hk.manifest_path() else self.config))
            s.enter_context(patch.object(e,'acquire_deployment_lock',return_value=42));s.enter_context(patch.object(hk.os,'close'))
            s.enter_context(patch.object(hk,'disk_status',return_value={'used_percent':98,'free_bytes':100}))
            s.enter_context(patch.object(hk,'collect',return_value=report));apply=s.enter_context(patch.object(hk,'apply_report'))
            cache=s.enter_context(patch.object(e,'prune_host_build_cache'));write=s.enter_context(patch.object(hk,'atomic_config'))
            s.enter_context(contextlib.redirect_stdout(io.StringIO()))
            self.assertEqual(hk.main(['enable-cache']),0);self.assertTrue(self.config['cache']);write.assert_called_once()
            self.assertEqual(hk.main(['run']),0);cache.assert_called_once_with(docker=e.D,pressure=True);apply.assert_not_called()
    def test_scoped_result_reports_external_without_failing_selected(self):
        good={'missing_pairs':[], 'track_pairs':{'service':[IDS[0]]},'images':[{'image_id':IDS[0]}]}
        bad=dict(good,missing_pairs=[{'reason':'NO_VERIFIED_RELEASE_TRACK'}])
        external=hk.PREFIX+'zilecommerce-admin'
        report={'families':{REPO:good,external:bad},'execution_blocked':False}
        result=hk.scoped_result(report,{REPO},[],[])
        self.assertEqual(result['status'],'ENROLLED_FAMILIES_COMPLETE')
        self.assertEqual(result['incomplete_selected'],[])
        self.assertEqual(result['incomplete_outside_scope'],[external])
        self.assertFalse(result['all_host_services_enrolled'])
        self.assertEqual(hk.scoped_result(report,{REPO,external},[],[])['status'],'DEFERRED')
    def test_scoped_result_fails_closed_for_missing_or_incomplete_selected(self):
        good={'missing_pairs':[], 'track_pairs':{'service':[IDS[0]]},'images':[{'image_id':IDS[0]}]}
        report={'families':{REPO:good},'execution_blocked':False}
        missing=hk.PREFIX+'zoeskoul-web'
        self.assertEqual(hk.scoped_result(report,{REPO,missing},[],[])['incomplete_selected'],[missing])
        report['families'][REPO]=dict(good,images=good['images']+[{'image_id':IDS[1]}])
        self.assertEqual(hk.scoped_result(report,{REPO},[],[])['status'],'DEFERRED')
    def test_scoped_result_preserves_execution_and_removal_failures(self):
        good={'missing_pairs':[], 'track_pairs':{'service':[IDS[0]]},'images':[{'image_id':IDS[0]}]}
        report={'families':{REPO:good},'execution_blocked':False}
        self.assertEqual(hk.scoped_result(report,{REPO},[],[{'reason':'registry'}])['status'],'DEFERRED')
        report['execution_blocked']=True
        self.assertEqual(hk.scoped_result(report,{REPO},[],[])['status'],'DEFERRED')

    def test_slot_projection_new_release_retires_only_old_rollback(self):
        with self.mocks():
            review=self.planner()
        result=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[5]})
        self.assertEqual(result['track_slots']['zoeskoul-payment'],[REPO+'@'+IDS[5],IDS[0]])
        self.assertEqual(result['track_slots']['zoeskoul-stripe-relay'],[IDS[2]])
        self.assertEqual({x['image_id'] for x in result['evict_before_pull']},{IDS[1],IDS[3],IDS[4]})
        self.assertFalse(result['ready_without_eviction']);self.assertFalse(result['mutation_authorized'])
        self.assertEqual(result['blockers'],[])
    def test_slot_projection_preserves_noop_and_reuses_local_candidate(self):
        with self.mocks():review=self.planner()
        noop=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[0]})
        self.assertEqual(noop['track_slots']['zoeskoul-payment'],[IDS[0],IDS[1]])
        switch=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[1]})
        self.assertEqual(switch['track_slots']['zoeskoul-payment'],[IDS[1],IDS[0]])
        self.assertEqual({x['image_id'] for x in switch['evict_before_pull']},{IDS[3],IDS[4]})
    def test_slot_projection_preserves_other_track_and_real_pins(self):
        self.config['pairs']['zoeskoul-stripe-relay']['rollback']=REPO+'@'+IDS[1]
        with self.mocks():review=self.planner(operation_pins={IDS[4]})
        result=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[5]})
        self.assertEqual(result['track_slots']['zoeskoul-stripe-relay'],[IDS[2],IDS[1]])
        self.assertEqual([x['image_id'] for x in result['evict_before_pull']],[IDS[3]])
        self.assertEqual(result['blockers'],[{'image_id':IDS[4],'reasons':['retained-or-in-flight']}])
        with self.mocks():review=self.planner(operation_pins={IDS[1]})
        result=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[5], 'zoeskoul-stripe-relay':REPO+'@'+IDS[6]})
        self.assertIn({'image_id':IDS[1],'reasons':['retained-or-in-flight']},result['blockers'])
    def test_slot_projection_rejects_mutable_unknown_and_missing_proof(self):
        with self.mocks():review=self.planner()
        for name,ref in [('zoeskoul-payment',REPO+':latest'),('customer',REPO+'@'+IDS[5]),('zoeskoul-payment',hk.MAIL+'@'+IDS[5])]:
            with self.assertRaisesRegex(RuntimeError,'RETENTION_ADMISSION_'):
                e.release_slot_review(review,{name:ref})
        r=e.release_slot_review(dict(review,missing_pairs=[{'reason':'unproved'}]),{'zoeskoul-payment':REPO+'@'+IDS[5]})
        self.assertFalse(r['ready_without_eviction']);self.assertEqual(r['evict_before_pull'],[])
    def test_slot_projection_ready_when_only_current_is_local(self):
        self.images=self.images[:3]
        self.images.pop(1);self.config['pairs']['zoeskoul-payment']['rollback']=None
        with self.mocks():review=self.planner()
        result=e.release_slot_review(review,{'zoeskoul-payment':REPO+'@'+IDS[5]})
        self.assertTrue(result['ready_without_eviction']);self.assertFalse(result['mutation_authorized'])
    def test_canonical_pair_upgrades_current_only_adoption(self):
        self.config['pairs']['zoeskoul-payment']['rollback']=None
        def direct(base,repo,name,row,images):
            return (IDS[1],'completed-fast-rollout:fixture') if name=='zoeskoul-payment' else None
        with self.mocks(),patch.object(e,'completed_fast_pair',side_effect=direct):
            review=self.planner()
            self.assertEqual(review['track_pairs']['zoeskoul-payment'],[IDS[0],IDS[1]])
            self.assertEqual(review['pair_sources']['zoeskoul-payment'],'completed-fast-rollout:fixture')
            self.config['pairs']['zoeskoul-payment']['rollback']=REPO+'@'+IDS[3]
            with self.assertRaisesRegex(RuntimeError,'RETENTION_OPERATOR_PAIR_CONFLICT'):self.planner()
    def test_web_legacy_tag_and_digest_alias_are_owned_only_when_exact(self):
        repo=hk.PREFIX+'zoeskoul-web';name='zoeskoul-web'
        self.images=[im(i,repo) for i in IDS[:3]];self.rows={name:row(name,IDS[0],repo=repo)}
        self.config['pairs']={name:{'current':repo+'@'+IDS[0],'rollback':repo+'@'+IDS[1]}}
        old=self.images[2];tag='local/zoeskoul-web:db17-verified-'+IDS[2][7:19];dg='local/zoeskoul-web@'+IDS[2]
        old['RepoTags']=[tag,repo+':prod'];old['RepoDigests'].append(dg)
        with self.mocks():
            r=self.planner(repo);item=next(x for x in r['images'] if x['image_id']==IDS[2])
            self.assertEqual(item['action'],'eligible-after-revalidation');self.assertEqual(set(item['local_tags']),{tag,dg,repo+':prod'})
            r=self.planner(repo,operation_pins={IDS[2]});item=next(x for x in r['images'] if x['image_id']==IDS[2])
            self.assertEqual(item['reasons'],['retained-or-in-flight'])
            old['RepoTags'].append('customer/unknown:keep');r=self.planner(repo)
            self.assertEqual(next(x for x in r['images'] if x['image_id']==IDS[2])['reasons'],['shared-repository-alias'])
    def test_auto_enrollment_requires_canonical_pairs_and_coordinated_scope(self):
        external=hk.PREFIX+'zilecommerce-admin'
        good={'missing_pairs':[],'track_pairs':{'zoeskoul-payment':[IDS[0],IDS[1]]},'pair_sources':{'zoeskoul-payment':'completed-fast-rollout:fixture'}}
        outside={'missing_pairs':[],'track_pairs':{'zilecommerce-contabo-administrator-1':[IDS[0],IDS[1]]},'pair_sources':{'zilecommerce-contabo-administrator-1':'accepted-routine'}}
        report={'families':{REPO:good,external:outside},'execution_blocked':False}
        self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set())
        self.config['mode']='enforce'
        self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set()) # cache-only must not enroll images
        self.config['enabled']=[hk.PREFIX+'zoeskoul-web']
        self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),{REPO})
        report['execution_blocked']=True;self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set());report['execution_blocked']=False
        good['pair_sources']['zoeskoul-payment']='operator-reviewed-pair'
        self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set())
        good['pair_sources']['zoeskoul-payment']='accepted-routine';good['missing_pairs']=[{'reason':'unknown consumer'}]
        self.assertEqual(hk.verified_auto_enrollment('web',self.config,report),set())
    def test_live_admission_uses_audit_mode_and_rejects_external(self):
        with self.mocks():review=self.planner()
        self.config['mode']='enforce'
        with patch.object(hk,'collect',return_value={'families':{REPO:review},'execution_blocked':False}) as collect,patch.object(hk,'atomic_config') as write,patch.object(e,'apply_platform_review') as remove:
            result=hk.admission_plan(self.base,'web','fixture',self.config,{'zoeskoul-payment':REPO+'@'+IDS[5]})
            self.assertFalse(result['mutation_authorized']);self.assertFalse(result['enforcement_implemented'])
            self.assertEqual(collect.call_args.args[3]['mode'],'audit');self.assertEqual(self.config['mode'],'enforce')
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_SCOPE'):
                hk.admission_plan(self.base,'web','fixture',self.config,{'zilecommerce-contabo-administrator-1':hk.PREFIX+'zilecommerce-admin@'+IDS[5]})
            write.assert_not_called();remove.assert_not_called()

    def test_interactive_approval_is_explicit(self):
        with patch('builtins.input',return_value='yes'),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_OPERATOR_DECLINED'):
                hk.approve_phrase('review','RETIRE-V20E21-LOCAL-RESIDENCY')
        with patch('builtins.input',return_value='RETIRE-V20E21-LOCAL-RESIDENCY'),contextlib.redirect_stdout(io.StringIO()):
            hk.approve_phrase('review','RETIRE-V20E21-LOCAL-RESIDENCY')

    def product_stage_fixture(self,key, *, rollback=True):
        role,repo,name,service=e.PRODUCT_STAGE_COMPONENTS[key]
        project='zoeskoul-learning' if key=='learning_runner' else 'fixture-'+key
        self.controller_fixture(role,repo,[(name,project,service)],rollback=rollback)
        self.rows[name]['Config']['Labels']['com.docker.compose.config-hash']='c'*64
        # The Payment relay and ZoeBuild Runner independently share the
        # release repository and must retain their own current image.
        sibling={'payment':'zoeskoul-stripe-relay','learning_runner':'zoebuild-runner-runner-1'}.get(key)
        if sibling:
            self.images.append(im(IDS[2],repo));self.rows[sibling]=row(sibling,IDS[2],'2'*64,repo=repo)
            self.config['pairs'][sibling]={'current':repo+'@'+IDS[2],'rollback':None}
        uid=patch.object(e,'EVIDENCE_UID',__import__('os').getuid());uid.start();self.addCleanup(uid.stop)
        return role,repo,name,self.config['host'],repo+'@'+IDS[3]

    def product_stage_remove(self,base,role,repo,review,refresh,docker):
        doc=next(iter(hk.stage_reservations(base,role,self.config['host']).values()))
        self.assertEqual(doc['schema'],2)
        def remove(i):
            self.assertEqual(i,IDS[1]);self.images[:]=[im for im in self.images if im['Id']!=i]
        return e.execute_plan(review,refresh,remove,lambda event,i:None)

    def test_product_stage_actual_pull_and_shared_tracks(self):
        for key in ('accounts','payment','learning_runner'):
            with self.subTest(key=key),tempfile.TemporaryDirectory() as d:
                base=Path(d).resolve();role,repo,name,host,ref=self.product_stage_fixture(key)
                old_rows=json.loads(json.dumps(self.rows))
                def pull(cmd,**kw):
                    self.assertEqual(cmd,e.D+['pull','--platform','linux/amd64',ref])
                    doc=hk.stage_reservations(base,role,host)[key]
                    self.assertEqual(doc['reference'],ref);self.assertEqual(doc['targets'],[name])
                    self.assertNotIn(IDS[1],{im['Id'] for im in self.images})
                    self.images.append(self.controller_image(repo))
                with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.product_stage_remove) as remove,patch.object(hk.subprocess,'run',side_effect=pull) as download:
                    plan=hk.product_stage_plan(base,role,host,self.config,key,ref,'a'*40)
                    self.assertEqual(hk.stage_reservations(base,role,host),{});remove.assert_not_called();download.assert_not_called()
                    approved=plan['scope_sha256'];result=hk.product_stage_pull(base,role,host,self.config,key,ref,'a'*40,approved)
                    self.assertEqual(result['status'],'STAGED_NOT_ACTIVATED');self.assertFalse(result['activation_authorized'])
                    self.assertEqual(result['image_id'],IDS[3]);self.assertEqual(self.rows,old_rows)
                    self.assertEqual(hk.product_stage_pull(base,role,host,self.config,key,ref,'a'*40,approved),result)
                    self.assertEqual(hk.product_stage_plan(base,role,host,self.config,key,ref,'a'*40)['scope_sha256'],approved)
                    remove.assert_called_once();download.assert_called_once()
                    self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[3]}|({IDS[2]} if key!='accounts' else set()))

    def test_product_stage_first_current_only_and_noop(self):
        key='accounts';role,repo,name,host,ref=self.product_stage_fixture(key,rollback=False)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run',side_effect=lambda *a,**k:self.images.append(self.controller_image(repo))) as download:
            self.images[0].update(Os='linux',Architecture='amd64')
            current=repo+'@'+IDS[0];p=hk.product_stage_plan(self.base,role,host,self.config,key,current,'b'*40)
            result=hk.product_stage_pull(self.base,role,host,self.config,key,current,'b'*40,p['scope_sha256'])
            self.assertIsNone(result['reservation']);download.assert_not_called();remove.assert_not_called()
            p=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            result=hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            self.assertEqual(hk.stage_reservations(self.base,role,host)[key]['schema'],1)
            self.assertEqual(hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256']),result)
            remove.assert_not_called();download.assert_called_once()

    def test_product_stage_refuses_approval_health_and_scope_drift(self):
        key='payment';role,repo,name,host,ref=self.product_stage_fixture(key)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as download:
            plan=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT'):
                hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,'0'*64)
            self.rows['zoeskoul-stripe-relay']['Id']='f'*64
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT'):
                hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,plan['scope_sha256'])
            self.rows[name]['State']['Health']['Status']='unhealthy'
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_SERVICE_IDENTITY'):
                hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_SCOPE'):
                hk.product_stage_plan(self.base,role,host,self.config,'accounts',ref,'a'*40)
            self.assertEqual(hk.stage_reservations(self.base,role,host),{});remove.assert_not_called();download.assert_not_called()

    def test_product_stage_pull_failure_exact_retry_and_restore(self):
        key='payment';role,repo,name,host,ref=self.product_stage_fixture(key)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.product_stage_remove) as remove:
            p=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            with patch.object(hk.subprocess,'run',side_effect=OSError('lost pull')):
                with self.assertRaisesRegex(OSError,'lost pull'):
                    hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            doc=hk.stage_reservations(self.base,role,host)[key]
            self.assertEqual(hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)['scope_sha256'],p['scope_sha256'])
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_RESERVATION_CONFLICT'):
                hk.product_stage_plan(self.base,role,host,self.config,key,repo+'@'+IDS[4],'a'*40)
            with patch.object(hk.subprocess,'run',side_effect=lambda *a,**k:self.images.append(im(IDS[1],repo))):
                hk.abandon_stage(self.base,role,host,key,doc['checksum'],config=self.config)
            self.assertEqual(hk.stage_reservations(self.base,role,host),{});remove.assert_called_once()
            self.assertEqual({i['Id'] for i in self.images},{IDS[0],IDS[1],IDS[2]})

    def test_product_stage_wrong_candidate_metadata_retains_reservation(self):
        key='accounts';role,repo,name,host,ref=self.product_stage_fixture(key)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review',side_effect=self.product_stage_remove) as remove,patch.object(hk.subprocess,'run',side_effect=lambda *a,**k:self.images.append(self.controller_image(repo,architecture='arm64'))) as download:
            p=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY'):
                hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            self.assertIsNotNone(hk.stage_reservations(self.base,role,host).get(key));remove.assert_called_once();download.assert_called_once()
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_CONTROLLER_CANDIDATE_IDENTITY'):
                hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            remove.assert_called_once();download.assert_called_once()

    def test_product_stage_shared_rollback_remains_for_other_track(self):
        key='payment';role,repo,name,host,ref=self.product_stage_fixture(key)
        self.rows['zoeskoul-stripe-relay']['Image']=IDS[1]
        self.rows['zoeskoul-stripe-relay']['Config']['Image']=repo+'@'+IDS[1]
        self.config['pairs']['zoeskoul-stripe-relay']['current']=repo+'@'+IDS[1]
        self.images[:]=[im for im in self.images if im['Id']!=IDS[2]]
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run',side_effect=lambda *a,**k:self.images.append(self.controller_image(repo))) as download:
            p=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            self.assertEqual(p['projection']['evict_before_pull'],[])
            hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[1],IDS[3]})
            self.assertEqual(hk.stage_reservations(self.base,role,host)[key]['schema'],1)
            remove.assert_not_called();download.assert_called_once()

    def test_product_stage_cli_lock_and_explicit_approval(self):
        import os
        key='accounts';role,repo,name,host,ref=self.product_stage_fixture(key,rollback=False)
        config_path=self.base/'config.json';manifest_path=self.base/'manifest.json'
        hk.atomic_config(config_path,self.config);hk.atomic_config(manifest_path,self.manifest)
        flags=['--product-component',key,'--candidate-reference',ref,'--candidate-revision','a'*40]
        with self.mocks(),patch.object(hk,'CONFIG',config_path),patch.object(e,'BASE',self.base),patch.object(hk,'manifest_path',return_value=manifest_path),patch.object(hk.os,'geteuid',return_value=0),patch.object(hk.os,'umask'),patch.object(hk.os,'environ',{}),patch.object(hk.socket,'gethostname',return_value=host),patch.object(e,'acquire_deployment_lock',side_effect=lambda base:os.open(base/'deployment.lock',os.O_CREAT|os.O_RDWR,0o600)) as lock,patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}),patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run',side_effect=lambda *a,**k:self.images.append(self.controller_image(repo))) as download:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_OPTION_SCOPE'):
                hk.main(['product-stage-pull',*flags])
            lock.assert_not_called();download.assert_not_called()
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(hk.main(['product-stage-plan',*flags]),0)
            approval=next(line.split('=',1)[1] for line in out.getvalue().splitlines() if line.startswith('HOUSEKEEPER_PRODUCT_STAGE_SCOPE_SHA='))
            lock.assert_called_once_with(self.base);download.assert_not_called()
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(hk.main(['product-stage-pull',*flags,'--product-scope-sha',approval]),0)
            self.assertIn('STAGED_NOT_ACTIVATED',out.getvalue());self.assertEqual(lock.call_count,2)
            download.assert_called_once();remove.assert_not_called()
            self.assertIsNotNone(hk.stage_reservations(self.base,role,host).get(key))

    def test_product_stage_alias_drift_requires_new_approval(self):
        key='accounts';role,repo,name,host,ref=self.product_stage_fixture(key)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review') as remove,patch.object(hk.subprocess,'run') as download:
            p=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            self.images[1]['RepoTags']=[repo+':older-rollback']
            fresh=hk.product_stage_plan(self.base,role,host,self.config,key,ref,'a'*40)
            self.assertNotEqual(fresh['scope_sha256'],p['scope_sha256'])
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_APPROVAL_DRIFT'):
                hk.product_stage_pull(self.base,role,host,self.config,key,ref,'a'*40,p['scope_sha256'])
            self.assertEqual(hk.stage_reservations(self.base,role,host),{});remove.assert_not_called();download.assert_not_called()

    def test_product_stage_refuses_projection_drift_before_eviction(self):
        key='accounts';role,repo,name,host,ref=self.product_stage_fixture(key)
        with self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(e,'apply_platform_review') as remove:
            with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_PRODUCT_STAGE_PROJECTION_DRIFT'):
                hk.stage_pull_guard(self.base,role,host,self.config,key,ref,expected_projection={})
            self.assertEqual(hk.stage_reservations(self.base,role,host),{});remove.assert_not_called()

    def accounts_health_row(self, repo, image=IDS[0], cid='1'*64):
        value=row('zoeskoul-accounts',image,cid,repo=repo)
        value['Config'].update(Labels={'com.docker.compose.project':'accounts','com.docker.compose.service':'accounts'},
                               Env=[k+'='+v for k,v in hk.ACCOUNTS_DIRECT_ENV.items()])
        value['HostConfig']={'Privileged':False,'PortBindings':{},'RestartPolicy':{'Name':'unless-stopped'}}
        value['NetworkSettings']={'Networks':dict.fromkeys(hk.ACCOUNTS_DIRECT_NETWORKS,{}),'Ports':{}}
        return value

    def test_accounts_direct_health_requires_live_central_authority(self):
        repo=hk.PREFIX+'zoeskoul-accounts';r=self.accounts_health_row(repo)
        with patch.object(hk.subprocess,'run') as probe:
            hk.accounts_direct_health(r)
            cmd=probe.call_args.args[0]
            self.assertEqual(cmd[:len(e.D)+2],e.D+['exec',r['Id']])
            self.assertIn('central-authority-configured',cmd[-1])
            for field,value in [('health','unhealthy'),('network','public'),('privileged',True),('authority','false'),('ports',{'3005/tcp':[]} )]:
                with self.subTest(field=field):
                    changed=json.loads(json.dumps(r))
                    if field=='health':changed['State']['Health']['Status']=value
                    elif field=='network':changed['NetworkSettings']['Networks'][value]={}
                    elif field=='privileged':changed['HostConfig']['Privileged']=value
                    elif field=='ports':changed['HostConfig']['PortBindings']=value
                    else:changed['Config']['Env'].append('ZOESKOUL_ACCOUNTS_CENTRAL_PROD='+value)
                    with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ACCOUNTS_'):hk.accounts_direct_health(changed)
            probe.assert_called_once()

    def test_accounts_admission_finish_fails_closed_until_health_passes(self):
        repo=hk.PREFIX+'zoeskoul-accounts';name='zoeskoul-accounts'
        targets,baseline,ref=self.controller_fixture('web',repo,[(name,'accounts','accounts')],rollback=False)
        self.rows[name]=self.accounts_health_row(repo)
        with patch.object(e,'EVIDENCE_UID',__import__('os').getuid()),self.mocks(),patch.object(e,'registry_digest_proof'),patch.object(hk,'disk_status',return_value={'admission_block_recommended':False}):
            doc=hk.admission_prepare(self.base,'web','fixture',self.config,'a'*40,targets,baseline)
            self.images.append(self.controller_image(repo));hk.admission_verify_pulled(self.base,doc)
            folder=self.base/'direct-rollouts'/'fast-aaaaaaaaa-test';folder.mkdir(parents=True,mode=0o700)
            overlay=folder/(name+'.json');hk.atomic_config(overlay,{'services':{'accounts':{'image':ref,'pull_policy':'never'}}})
            self.rows[name]=self.accounts_health_row(repo,IDS[3],'4'*64)
            self.rows[name]['Config']['Labels']['com.docker.compose.project.config_files']=str(overlay)
            journal=folder/'journal.json';state={'revision':'a'*40,'baseline':baseline,'targets':targets,'events':[
                {'event':'prepared','service':None},{'event':'replace-intent','service':name},{'event':'image-replaced','service':name},{'event':'images-replaced','service':None}]}
            hk.atomic_config(journal,state)
            with patch.object(hk.subprocess,'run',side_effect=__import__('subprocess').CalledProcessError(1,['probe'])):
                with self.assertRaises(__import__('subprocess').CalledProcessError):hk.admission_finish(self.base,doc,journal)
            self.assertEqual(e.pending_release_admission(self.base),doc)
            with patch.object(hk.subprocess,'run') as probe:hk.admission_finish(self.base,doc,journal);probe.assert_called_once()
            self.assertIsNone(e.pending_release_admission(self.base))
            report=hk.collect(self.base,'web','fixture',self.config)
            self.assertEqual(report['families'][repo]['track_pairs'][name],[IDS[3],IDS[0]])


if __name__=='__main__':unittest.main(verbosity=2)
