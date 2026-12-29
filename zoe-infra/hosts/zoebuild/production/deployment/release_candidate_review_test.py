#!/usr/bin/env python3
"""Host-free regression of split-run review; mock only CI/registry/source transport."""
import json
import unittest
from unittest.mock import Mock

import release_build as build
import release_candidate_review as review

REV = 'a'*40
HEAD = 'b'*40
RUNS = {'app_image':'11', 'signer_image':'11', 'runner_image':'11', 'renderer_image':'22', 'hosted_runtime_image':'33'}


def fixture():
    components = {key: {'run_id': RUNS[key], 'image': repo+'@sha256:'+str(i+1)*64}
                  for i, (key, (repo, _, _, _)) in enumerate(review.COMPONENTS.items())}
    return {'schema':1, 'revision':REV, 'components':components}


class Fake:
    def __init__(self):
        self.value = fixture()
        self.logs = {r:[] for r in set(RUNS.values())}
        self.jobs = {r:{} for r in self.logs}
        self.calls = []
        self.bad_registry = False
        self.bad_workflow = False
        self.bad_revision = False
        for key, (_, _, job, required) in review.COMPONENTS.items():
            rid = RUNS[key]
            j = self.jobs[rid].setdefault(job, {'name':job, 'conclusion':'success','steps':[]})
            for name in required:
                if name not in {s['name'] for s in j['steps']}:
                    j['steps'].append({'name':name, 'conclusion':'success'})
            digest = self.value['components'][key]['image'].split('@')[1]
            if key in ('app_image','signer_image'):
                msg = ('APP_DIGEST' if key=='app_image' else 'SIGNER_DIGEST')+': '+digest
            else:
                tag = 'sha-'+REV if key=='runner_image' else 'sha-'+REV+'-run-22-1' if key=='renderer_image' else REV
                msg = tag+': digest: '+digest+' size: 123'
            self.line(rid,job,required[-1],msg)
            if key=='hosted_runtime_image':
                for m in ('REAL_NODE_IMAGE_SMOKE=PASS','CUSTOM_DOMAIN_IMAGE_SMOKE=PASS'):
                    self.line(rid,job,build.HOSTED_RUNTIME_TEST_STEP,m)

    def line(self,rid,job,step,msg):
        self.logs[rid].append(job+'\t'+step+'\t2026-12-24T03:56:53.2362556Z '+msg)

    def meta(self,rid):
        return {'databaseId':int(rid),'headSha':'c'*40 if self.bad_revision else REV,'headBranch':'main',
                'event':'workflow_dispatch','status':'completed','conclusion':'success',
                'url':f'https://github.com/{build.REPO}/actions/runs/{rid}'}

    def gh(self,*args,capture=False):
        self.calls.append(args)
        if args[:2]==('run','list'):
            workflow=args[args.index('--workflow')+1]
            ids=['22'] if workflow==review.RENDERER_WORKFLOW else ['11','33']
            if self.bad_workflow and workflow==review.RENDERER_WORKFLOW:ids=[]
            return json.dumps([self.meta(rid) for rid in ids]).encode()
        if args[:2]==('run','view'):
            rid=args[2]
            if '--log' in args:return ('\n'.join(self.logs[rid])+'\n').encode()
            return json.dumps({**self.meta(rid),'jobs':list(self.jobs[rid].values())}).encode()
        raise AssertionError(args)

    def run(self,args,*,capture=False):
        self.calls.append(tuple(args))
        assert args[:4]==['docker','buildx','imagetools','inspect'],args
        digest=args[-1].split('@')[1]
        return ('Digest: '+('sha256:'+'0'*64 if self.bad_registry else digest)+'\n').encode()


def source(c, revision):
    return {'tooling_revision':HEAD, 'changed_paths':[review.CONTROLLER], 'controller':{'pins':{}}}


class ReviewTest(unittest.TestCase):
    def setUp(self):self.c=Fake()
    def run_review(self):return review.review(self.c,self.c.value,source=source)

    def test_review_keeps_both_revisions_and_all_five_components(self):
        got=self.run_review()
        self.assertEqual(got['build_revision'],REV)
        self.assertEqual(got['tooling_revision'],HEAD)
        self.assertEqual(set(got['components']),set(review.COMPONENTS))
        self.assertFalse(got['activation_authorized'])
        self.assertFalse(got['production_preflight_completed'])
        self.assertTrue(got['retain_shared_web'])
        self.assertEqual(len([x for x in self.c.calls if '--log' in x]),3)
        self.assertEqual(len([x for x in self.c.calls if x[0]=='docker']),5)

    def test_reject_coordinated_accounts_payment_run(self):
        self.c.jobs['11']['images']['steps'].append({
            'name':build.COORDINATED_CANDIDATE_STEP,'conclusion':'success'})
        with self.assertRaisesRegex(RuntimeError,build.COORDINATED_CUTOVER_BLOCKER):
            self.run_review()

    def test_reject_shared_web_component(self):
        self.c.value['components']['web_image']={'image':build.WEB_IMAGE+'@sha256:'+'a'*64,'run_id':'11'}
        with self.assertRaisesRegex(RuntimeError,'COMPONENT_SCOPE'):self.run_review()

    def test_reject_mismatched_run(self):
        self.c.value['components']['signer_image']['run_id']='33'
        with self.assertRaisesRegex(RuntimeError,'PLATFORM_GROUP'):self.run_review()

    def test_reject_wrong_workflow(self):
        self.c.bad_workflow=True
        with self.assertRaisesRegex(RuntimeError,'WRONG_WORKFLOW'):self.run_review()

    def test_reject_wrong_revision(self):
        self.c.bad_revision=True
        with self.assertRaisesRegex(RuntimeError,'WORKFLOW_IDENTITY'):self.run_review()

    def test_reject_failed_runner_acceptance(self):
        self.c.jobs['11']['runner']['steps'][0]['conclusion']='failure'
        with self.assertRaisesRegex(RuntimeError,'ACCEPTANCE:runner_image'):self.run_review()

    def test_reject_digest_only_in_unrelated_step(self):
        self.c.logs['11']=[x.replace(build.RUNNER_PUBLISH_STEP,'Unrelated step') for x in self.c.logs['11']]
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST:runner_image'):self.run_review()

    def test_reject_conflicting_app_digest(self):
        self.c.line('11','images',review.IMAGE_RECORD,'APP_DIGEST: sha256:'+'0'*64)
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST:app_image'):self.run_review()

    def test_reject_renderer_run_tag_drift(self):
        self.c.logs['22']=[x.replace('-run-22-1','-run-23-1') for x in self.c.logs['22']]
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST:renderer_image'):self.run_review()

    def test_reject_hosted_smoke_missing(self):
        self.c.logs['33']=[x for x in self.c.logs['33'] if 'CUSTOM_DOMAIN_IMAGE_SMOKE' not in x]
        with self.assertRaisesRegex(RuntimeError,'HOSTED_SMOKE'):self.run_review()

    def unknown_hosted(self):
        job = build.HOSTED_RUNTIME_JOB
        digest = self.c.value['components']['hosted_runtime_image']['image'].split('@')[1]
        for step in self.c.jobs['33'][job]['steps']:
            if step['name'] == build.HOSTED_RUNTIME_TEST_STEP:
                step.update(startedAt='2026-12-24T04:02:37Z', completedAt='2026-12-24T04:02:52Z')
            elif step['name'] == build.HOSTED_RUNTIME_PUBLISH_STEP:
                step.update(startedAt='2026-12-24T04:02:52Z', completedAt='2026-12-24T04:02:55Z')
        self.c.logs['33'] = [job+'\tUNKNOWN STEP\t'+stamp+' '+msg for stamp,msg in (
            ('2026-12-24T04:02:34.0922140Z','#15 exporting manifest '+digest+' done'),
            ('2026-12-24T04:02:52.1690503Z','REAL_NODE_IMAGE_SMOKE=PASS'),
            ('2026-12-24T04:02:52.1690818Z','CUSTOM_DOMAIN_IMAGE_SMOKE=PASS'),
            ('2026-12-24T04:02:54.5139629Z',REV+': digest: '+digest+' size: 2756'),
        )]

    def test_unknown_hosted_step_with_successful_timed_metadata(self):
        self.unknown_hosted()
        self.assertFalse(self.run_review()['activation_authorized'])

    def test_unknown_hosted_rejects_missing_step_timing(self):
        self.unknown_hosted()
        for step in self.c.jobs['33'][build.HOSTED_RUNTIME_JOB]['steps']:
            step.pop('startedAt', None)
        with self.assertRaisesRegex(RuntimeError,'HOSTED_LOG_TIME'):self.run_review()

    def test_unknown_hosted_rejects_publication_outside_step(self):
        self.unknown_hosted()
        self.c.logs['33'][-1] = self.c.logs['33'][-1].replace('04:02:54','04:02:34')
        with self.assertRaisesRegex(RuntimeError,'HOSTED_LOG_WINDOW'):self.run_review()

    def test_unknown_hosted_rejects_digest_only_in_build_output(self):
        self.unknown_hosted()
        self.c.logs['33'].pop()
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST'):self.run_review()

    def test_unknown_hosted_rejects_wrong_job(self):
        self.unknown_hosted()
        self.c.logs['33'][-1] = self.c.logs['33'][-1].replace(build.HOSTED_RUNTIME_JOB,'other job')
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST'):self.run_review()

    def test_unknown_hosted_rejects_conflicting_publication(self):
        self.unknown_hosted()
        digest = self.c.value['components']['hosted_runtime_image']['image'].split('@')[1]
        self.c.logs['33'].append(self.c.logs['33'][-1].replace(digest,'sha256:'+'0'*64))
        with self.assertRaisesRegex(RuntimeError,'PUBLISHED_DIGEST'):self.run_review()

    def test_unknown_hosted_rejects_publication_before_smoke(self):
        self.unknown_hosted()
        self.c.logs['33'][-1] = self.c.logs['33'][-1].replace('04:02:54.5139629','04:02:52.1000000')
        with self.assertRaisesRegex(RuntimeError,'HOSTED_LOG_ORDER'):self.run_review()

    def test_unknown_hosted_still_requires_successful_acceptance_step(self):
        self.unknown_hosted()
        self.c.jobs['33'][build.HOSTED_RUNTIME_JOB]['steps'][-1]['conclusion']='failure'
        with self.assertRaisesRegex(RuntimeError,'ACCEPTANCE'):self.run_review()

    def test_reject_registry_drift(self):
        self.c.bad_registry=True
        with self.assertRaisesRegex(RuntimeError,'REGISTRY_DIGEST'):self.run_review()

    def test_reject_source_drift_after_remote_checks(self):
        first=source(self.c,REV)
        with self.assertRaisesRegex(RuntimeError,'SOURCE_DRIFT'):
            review.review(self.c,self.c.value,source=Mock(side_effect=[first,{**first,'tooling_revision':'c'*40}]))

    def test_exact_reviewed_controller_bytes(self):
        import activation
        c=build.Commands(review.HERE.parents[4])
        result=review.controller_evidence(c,[])
        self.assertEqual(result['pins'],activation.MULTI_DOMAIN_NEXT)
        self.assertEqual({k for k,v in result['pins'].items() if v!=activation.ARTIFACT_HOTFIX_NEXT[k]},{'controller/publication_http.py','controller/production_gateway.py','controller/production_route_grants.py'})
        self.assertRegex(result['bundle_sha256'],r'^[0-9a-f]{64}$')


if __name__=='__main__':unittest.main()
