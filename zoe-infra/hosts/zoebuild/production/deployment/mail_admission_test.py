"""Exercise the actual Mail CLI with canonical receipts, mocked Docker and SQL."""
import contextlib
import copy
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy
import mail_release as mail

path=Path(__file__).resolve().parents[4]/'production'/'housekeeper.py'
spec=importlib.util.spec_from_file_location('hk_mail_test',path)
h=importlib.util.module_from_spec(spec);spec.loader.exec_module(h)
e=h.engine
REPO=h.MAIL
IDS=['sha256:'+str(i)*64 for i in range(1,6)]
REVS=['b'*40,'c'*40,'a'*40]
CLAMD='clamav/clamav@'+IDS[3]

class MailAdmission(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve();self.t=dict(business='tenant-a',owner='owner-a',projects=['project-a'],sources=[],features=[],sites={},suspended=False)
        self.key=mail.route(self.t);self.project='zoemail-'+self.key;self.folder=self.base/'mail'/self.key
        self.folder.mkdir(parents=True,mode=0o700);self.oldplan=self.folder/'old.json'
        self.m=dict(source=REVS[2],rollbackSource=REVS[0],mail=IDS[2][7:],previous=IDS[0][7:],clamd=IDS[3][7:],listmonk='9'*64,cluster='1234567890123456789',tenants=[self.t])
        self.raw=self.base/'manifest.json';self.write_manifest()
        self.selected=mail.active(self.t);self.ref=REPO+'@'+IDS[2];self.old=REPO+'@'+IDS[0]
        self.spec={'services':{s:{'image':self.ref if s.startswith('zoemail') else CLAMD,'pull_policy':'never'} for s in self.selected}}
        oldspec=copy.deepcopy(self.spec)
        for s in self.selected:
            if s.startswith('zoemail'):oldspec['services'][s]['image']=self.old
        self.images=[self.image(IDS[0],self.old,REVS[0]),self.image(IDS[1],REPO+'@'+IDS[1],REVS[1]),self.image(IDS[3],CLAMD,'')]
        self.rows={};self.events=[];self.pull_count=0;self.remove_count=0;self.fail_pull=False;self.fail_start=False
        self.old_state={'status':'complete','route':self.key,'action':'activate','image':self.old,'revision':REVS[0],'services':self.selected,'phases':{k:{'status':'passed'} for k in ('backup','preflight','drain','web')}}
        self.history={'current':{'source':REVS[0],'digest':IDS[0][7:]},'previous':{'source':REVS[1],'digest':IDS[1][7:]}}
        stack=contextlib.ExitStack();self.addCleanup(stack.close)
        stack.enter_context(patch.object(e,'EVIDENCE_UID',os.getuid()))
        h.atomic_config(self.folder/'state.json',self.old_state);h.atomic_config(self.folder/'retained.json',self.history);h.atomic_config(self.oldplan,oldspec)
        for i,s in enumerate(self.selected):self.rows[self.name(s)]=self.row(s,oldspec['services'][s]['image'],str(i+1)*64,self.oldplan)
        self.config=h.new_config('web',{'HOSTS':{'web':['127.0.0.1','fixture']}});self.config.update(mode='enforce',enabled=[REPO])
        for s in self.selected:
            if s.startswith('zoemail'):self.config['pairs'][self.name(s)]={'current':self.old,'rollback':REPO+'@'+IDS[1]}
        stack.enter_context(patch.object(deploy,'BASE',self.base));stack.enter_context(patch.object(deploy.c,'configure'))
        stack.enter_context(patch.object(deploy,'manifest',side_effect=lambda p:{'HOSTS':{'web':['127.0.0.1','fixture']},'SHA':self.m['source'],'PLATFORM_SYSTEM_ID':self.m['cluster']}))
        stack.enter_context(patch.object(deploy.c,'host_housekeeper',return_value=h))
        stack.enter_context(patch.object(h,'admission_context',return_value=('web','fixture',self.config)))
        stack.enter_context(patch.object(e,'acquire_deployment_lock',side_effect=lambda b:os.open(b/'deployment.lock',os.O_CREAT|os.O_RDWR,0o600)))
        stack.enter_context(patch.object(mail.os,'geteuid',return_value=0));stack.enter_context(patch.object(mail.socket,'gethostname',return_value='fixture'))
        stack.enter_context(patch.object(e,'inventory',side_effect=lambda d:(self.images,{r['Image'] for r in self.rows.values()})))
        stack.enter_context(patch.object(e,'container_rows',side_effect=lambda d:list(self.rows.values())))
        stack.enter_context(patch.object(e,'read_routines',return_value=[]));stack.enter_context(patch.object(e,'registry_digest_proof'))
        stack.enter_context(patch.object(h,'disk_status',return_value={'admission_block_recommended':False}))
        stack.enter_context(patch.object(e,'apply_platform_review',side_effect=self.remove))
        stack.enter_context(patch.object(h.subprocess,'run',side_effect=self.pull))
        stack.enter_context(patch.object(mail,'compose',side_effect=lambda *a,**kw:copy.deepcopy(self.spec)))
        stack.enter_context(patch.object(mail,'run',side_effect=self.command))
        stack.enter_context(patch.object(mail,'preflight',side_effect=self.preflight))
        stack.enter_context(patch.object(mail,'enroll',side_effect=self.enroll))
        stack.enter_context(patch.object(deploy,'verify_backup',side_effect=lambda *a:self.events.append('backup') or '/backup'))

    def write_manifest(self):self.raw.write_text(json.dumps(self.m,sort_keys=True));self.digest=deploy.sha(self.raw.read_bytes())
    def name(self,s):return self.project+'-'+s+'-1'
    def image(self,i,ref,rev):return {'Id':i,'RepoTags':[],'RepoDigests':[ref],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':rev}},'Created':'2026-12-30T00:00:00Z'}
    def row(self,s,ref,cid,path):
        return {'Name':'/'+self.name(s),'Id':cid,'Image':e.resolve(self.images,ref),'Created':'2026-12-30T00:00:00Z',
                'State':{'Running':True,'Status':'running','Health':{'Status':'healthy'}},
                'Config':{'Image':ref,'Labels':{'com.docker.compose.project':self.project,'com.docker.compose.service':s,'com.docker.compose.project.working_dir':str(self.folder),'com.docker.compose.project.config_files':str(path),'com.docker.compose.project.environment_file':'/dev/null','com.docker.compose.config-hash':'d'*64}}}
    def pending(self):return e.pending_release_admission(self.base)
    def remove(self,b,role,repo,review,refresh,docker):
        self.assertEqual(refresh(),review);self.assertIsNotNone(self.pending());self.assertEqual(e.safe_json(self.folder/'state.json'),self.old_state)
        self.assertEqual([r['image_id'] for r in review['images'] if r['action']=='eligible-after-revalidation'],[IDS[1]])
        self.events.append('evict');self.remove_count+=1;self.images[:]=[im for im in self.images if im['Id']!=IDS[1]];return [IDS[1]]
    def pull(self,cmd,**kw):
        self.assertEqual(cmd,e.D+['pull','--platform','linux/amd64',self.ref]);self.assertIsNotNone(self.pending());self.assertEqual(e.safe_json(self.folder/'state.json'),self.old_state)
        self.events.append('pull');self.pull_count+=1
        if self.fail_pull:raise OSError('interrupted pull')
        self.images.append(self.image(IDS[2],self.ref,REVS[2]))
    def preflight(self,docker,m,t,spec,selected,rollback,*,defer_mail_image=False):
        self.events.append('preflight-deferred' if defer_mail_image else 'preflight-full')
        for s in selected:
            if not (defer_mail_image and s.startswith('zoemail')):e.resolve(self.images,spec['services'][s]['image'])
    def enroll(self,*args):self.assertIsNotNone(self.pending());self.events.append('entitlement')
    def command(self,cmd,stdin=None):
        if cmd[0]=='git':
            if cmd[-1]=='--show-current':return 'main'
            if cmd[-1]=='--porcelain':return ''
            return self.m['source']
        self.assertIn('compose',cmd)
        if 'config' in cmd:
            if '--hash' in cmd:return cmd[-1]+' '+'d'*64
            return Path(cmd[cmd.index('-f')+1]).read_text()
        self.assertIsNotNone(self.pending());self.events.append('mutation')
        if 'stop' in cmd:return ''
        if 'up' in cmd:
            self.assertIn('--no-build',cmd);self.assertEqual(cmd[cmd.index('--pull')+1],'never')
            if self.fail_start and 'zoemail' in cmd:raise RuntimeError('native start failed')
            path=Path(cmd[cmd.index('-f')+1]);plan=json.loads(path.read_text())
            for s in cmd[cmd.index('--wait-timeout')+2:]:
                ref=plan['services'][s]['image']
                if s.startswith('zoemail'):self.rows[self.name(s)]=self.row(s,ref,'f'*63+str(self.selected.index(s)),path)
            return ''
        self.fail('unexpected command '+str(cmd))
    def activate(self):
        return mail.main(deploy,['activate',str(self.raw),'--release',str(self.raw),'--business',self.t['business'],'--approve','activate:'+self.key+':'+self.digest,'--backup','/backup'])
    def test_real_writer_handoff(self):
        self.activate();self.assertIsNone(self.pending());self.assertEqual(self.remove_count,1);self.assertEqual(self.pull_count,1)
        self.assertLess(self.events.index('backup'),self.events.index('evict'));self.assertLess(self.events.index('pull'),self.events.index('entitlement'))
        state=e.safe_json(self.folder/'state.json');self.assertEqual(state['status'],'complete');self.assertTrue((self.folder/('admission-accepted-'+state['admission']+'.json')).is_file())
        prior=e.safe_json(self.folder/('admission-baseline-'+state['admission']+'.json'));self.assertEqual(prior['state'],self.old_state);self.assertEqual(prior['retained'],self.history)
        self.assertEqual({im['Id'] for im in self.images},{IDS[0],IDS[2],IDS[3]})
        review=h.collect(self.base,'web','fixture',self.config)['families'][REPO];self.assertTrue(h.family_complete(review));self.assertEqual(set(map(tuple,review['track_pairs'].values())),{(IDS[2],IDS[0])})
    def test_exact_completed_replay_does_not_repeat_native_phases(self):
        self.activate();events=list(self.events);self.activate()
        self.assertEqual(self.events,events);self.assertEqual(self.pull_count,1);self.assertIsNone(self.pending())
    def test_first_accepted_pair_upgrades_without_inventing_rollback(self):
        self.old_state.update(action='first',enabled=True,phases={k:{'status':'passed'} for k in ('workspace','verify-workspace','public-ingress')})
        self.history['previous']=None;h.atomic_config(self.folder/'state.json',self.old_state);h.atomic_config(self.folder/'retained.json',self.history)
        self.images[:]=[im for im in self.images if im['Id']!=IDS[1]]
        for p in self.config['pairs'].values():p['rollback']=None
        self.activate();self.assertIsNone(self.pending());self.assertEqual(self.remove_count,0);self.assertEqual(self.pull_count,1)
        self.assertEqual(e.safe_json(self.folder/'retained.json')['previous'],self.history['current'])
    def test_baseline_receipt_drift_fences_pull_retry(self):
        self.fail_pull=True
        with self.assertRaisesRegex(OSError,'interrupted pull'):self.activate()
        pending=self.pending();state=copy.deepcopy(self.old_state);state['phases']['backup']['evidence']='changed';h.atomic_config(self.folder/'state.json',state)
        self.fail_pull=False
        with self.assertRaisesRegex(RuntimeError,'MAIL_UPGRADE_BASELINE_HISTORY_DRIFT'):self.activate()
        self.assertEqual(self.pending(),pending);self.assertEqual(self.pull_count,1);self.assertNotIn('mutation',self.events)
    def test_preflight_failure_precedes_reservation_or_mutation(self):
        with patch.object(mail,'preflight',side_effect=RuntimeError('bad backup scope')):
            with self.assertRaisesRegex(RuntimeError,'bad backup scope'):self.activate()
        self.assertIsNone(self.pending());self.assertEqual(self.pull_count,0);self.assertEqual(self.remove_count,0)
        self.assertEqual(e.safe_json(self.folder/'state.json'),self.old_state)
    def test_pull_retry_and_different_approval(self):
        self.fail_pull=True
        with self.assertRaisesRegex(OSError,'interrupted pull'):self.activate()
        pending=self.pending();self.assertEqual(e.safe_json(self.folder/'state.json'),self.old_state);self.assertNotIn('mutation',self.events)
        self.m['tenants'][0]['owner']='owner-b';self.write_manifest()
        with self.assertRaisesRegex(RuntimeError,'MAIL_UPGRADE_RESERVATION_CONFLICT'):self.activate()
        self.assertEqual(self.pending(),pending)
        self.m['tenants'][0]['owner']='owner-a';self.write_manifest();self.fail_pull=False;self.activate()
        self.assertIsNone(self.pending());self.assertEqual(self.remove_count,1);self.assertEqual(self.pull_count,2)
    def test_native_failure_never_replays(self):
        self.fail_start=True
        with self.assertRaisesRegex(RuntimeError,'native start failed'):self.activate()
        pending=self.pending();self.assertEqual(e.safe_json(self.folder/'state.json')['status'],'blocked');events=list(self.events)
        with self.assertRaisesRegex(RuntimeError,'MAIL_UPGRADE_NATIVE_RECOVERY_REQUIRED'):self.activate()
        self.assertEqual(self.events,events);self.assertEqual(self.pending(),pending)
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_ADMISSION_WRONG_CONTROLLER'):h.admission_restore(self.base,pending,self.config)
    def test_terminal_retry_finishes_without_reactivation(self):
        with patch.object(h,'admission_archive',side_effect=OSError('archive interrupted')):
            with self.assertRaisesRegex(OSError,'archive interrupted'):self.activate()
        pending=self.pending();state=e.safe_json(self.folder/'state.json');self.assertEqual(state['status'],'complete');events=list(self.events)
        self.rows[self.name('zoemail')]['State']['Health']['Status']='unhealthy'
        with self.assertRaisesRegex(RuntimeError,'HOUSEKEEPER_MAIL_ADMISSION_LIVE_DRIFT'):self.activate()
        self.assertEqual(self.pending(),pending);self.rows[self.name('zoemail')]['State']['Health']['Status']='healthy'
        self.activate();self.assertEqual(self.events,events);self.assertIsNone(self.pending())
    def test_roster_or_auxiliary_drift_refused_before_reservation(self):
        row=self.rows.pop(self.name('zoemail-archive'))
        with self.assertRaisesRegex(RuntimeError,'MAIL_UPGRADE_ROSTER_OR_STATE'):self.activate()
        self.rows[self.name('zoemail-archive')]=row;self.rows[self.name('clamd')]['Config']['Image']='wrong'
        with self.assertRaisesRegex(RuntimeError,'MAIL_UPGRADE_BASELINE_IMAGE'):self.activate()
        self.assertIsNone(self.pending());self.assertEqual(self.pull_count,0);self.assertEqual(self.remove_count,0)

if __name__=='__main__':unittest.main()
