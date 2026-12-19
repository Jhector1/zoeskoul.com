"""Read-only unit tests for the reviewed scalable preview deployment policy."""
import copy
import unittest

import activation as a
import runner_admission as r


class PreviewScaleTest(unittest.TestCase):
    def setUp(self):
        self.image='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'a'*64
        self.base={'services':{'runner':{'image':'old','environment':{
            'RUNNER_EXECUTION_POOL':'zoebuild','RUNNER_BUILD_MEMORY_LIMIT_MB':'1024',
            'RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB':'1024',
            'RUNNER_MAX_CONCURRENT_GLOBAL':'3','RUNNER_MAX_CONCURRENT_PER_ACTOR':'2',
            'SECRET':'fixture'},'volumes':[]},'other':{'image':'retained'}}}

    @staticmethod
    def policy(slots=12,owner=2):
        return {'preview_budget':{'slots':slots,'max_concurrent_per_actor':owner}}

    def resolved(self,policy):
        overlay=a.preview_runner_overlay(self.image,policy)
        result=copy.deepcopy(self.base)
        result['services']['runner'].update(image=self.image,pull_policy='never',
            environment={**self.base['services']['runner']['environment'],**a.preview_budget_environment(policy)})
        return overlay,result

    def test_sized_policy_derives_memory_cpu_global_and_owner_independently(self):
        for slots,owner in ((2,2),(6,2),(12,2),(12,4),(24,2)):
            with self.subTest(slots=slots,owner=owner):
                policy=self.policy(slots,owner)
                self.assertEqual(a.runtime_policy(policy),policy)
                self.assertEqual(a.preview_budget_environment(policy),{
                    'RUNNER_PREVIEW_BUDGET_MEMORY_MIB':str(slots*1024),
                    'RUNNER_PREVIEW_BUDGET_CPU_MILLIS':str(slots*1000),
                    'RUNNER_MAX_CONCURRENT_PER_ACTOR':str(owner),
                    'RUNNER_MAX_CONCURRENT_GLOBAL':str(slots+1)})
                self.assertEqual(a.runtime_environment(policy,'zoebuild'),{})

    def test_candidate_and_runner_admission_roundtrip_and_live_parity(self):
        for policy in (self.policy(2),self.policy(6),self.policy(12,4),self.policy(24)):
            with self.subTest(policy=policy):
                overlay,resolved=self.resolved(policy)
                a.check_preview_runner_overlay(self.base,resolved,self.image,policy)
                self.assertEqual(r.overlay_preview_budget(overlay),policy)
                svc={'name':r.NAME,'project':'zoebuild-runner','service':'runner',
                    'candidate_image':self.image,'overlays':{'candidate':overlay}}
                with_mount=copy.deepcopy(resolved)
                with_mount['services']['runner']['volumes']=[r.mount()]
                r.check_resolved(self.base,with_mount,svc)
                row={'Config':{'Env':[k+'='+v for k,v in resolved['services']['runner']['environment'].items()]}}
                a.verify_preview_budget_live(row,policy)

    def test_current_host_blocks_upgrade_even_with_no_live_previews(self):
        with self.assertRaisesRegex(RuntimeError,'HEADROOM_REQUIRED'):
            a.check_preview_budget_headroom(self.policy(6),'MemAvailable: 5542912 kB',4)
        # Enough memory alone, or enough CPUs alone, is insufficient.
        for memory,cpu in ((10240,4),(8192,8)):
            with self.assertRaisesRegex(RuntimeError,'HEADROOM_REQUIRED'):
                a.check_preview_budget_headroom(self.policy(6),f'MemAvailable: {memory*1024} kB',cpu)
        a.check_preview_budget_headroom(self.policy(6),'MemAvailable: 9437184 kB',8)
        a.check_preview_budget_headroom(self.policy(12),'MemAvailable: 15728640 kB',16)

    def test_invalid_scope_and_capacity_drift_are_denied(self):
        for value in ({'slots':1,'max_concurrent_per_actor':2},
            {'slots':25,'max_concurrent_per_actor':2},{'slots':6,'max_concurrent_per_actor':7},
            {'slots':6,'max_concurrent_per_actor':True},{'slots':6},
            {'slots':'6','max_concurrent_per_actor':2},
            {'slots':6,'max_concurrent_per_actor':2,'memory_mib':1}):
            with self.subTest(value=value),self.assertRaises(RuntimeError):
                a.preview_budget_policy(value)
        policy=self.policy(6)
        overlay,resolved=self.resolved(policy)
        for name,value in (('RUNNER_MAX_CONCURRENT_GLOBAL','8'),('RUNNER_MAX_CONCURRENT_PER_ACTOR','3'),
            ('RUNNER_PREVIEW_BUDGET_MEMORY_MIB','4096'),('RUNNER_PREVIEW_BUDGET_CPU_MILLIS','7000'),
            ('RUNNER_BUILD_MEMORY_LIMIT_MB','2048'),('RUNNER_BUILD_CPU_QUOTA','50000'),('SECRET','changed')):
            wrong=copy.deepcopy(resolved);wrong['services']['runner']['environment'][name]=value
            with self.subTest(name=name),self.assertRaises(RuntimeError):
                a.check_preview_runner_overlay(self.base,wrong,self.image,policy)
        svc={'name':r.NAME,'project':'zoebuild-runner','service':'runner',
             'candidate_image':self.image,'overlays':{'candidate':copy.deepcopy(overlay)}}
        svc['overlays']['candidate']['services']['runner']['environment']['RUNNER_PREVIEW_BUDGET_MEMORY_MIB']='1'
        with self.assertRaises(RuntimeError):r.overlay(svc)

    def test_legacy_policy_unchanged(self):
        legacy={'preview_budget':dict(a.PREVIEW_TRIAL_BUDGET,max_concurrent_per_actor=2)}
        self.assertEqual(a.preview_budget_environment(legacy),{
            'RUNNER_PREVIEW_BUDGET_MEMORY_MIB':'2048','RUNNER_PREVIEW_BUDGET_CPU_MILLIS':'2000',
            'RUNNER_MAX_CONCURRENT_PER_ACTOR':'2'})
        self.assertEqual(r.overlay_preview_budget(a.preview_runner_overlay(self.image,legacy)),legacy)


if __name__=='__main__':
    unittest.main()
