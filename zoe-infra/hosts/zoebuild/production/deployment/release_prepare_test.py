import copy
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock,patch
import zipfile

import activation as a
import release_build as b
import release_prepare as p
import release_retained_policy as r
import application_update as app
import renewal_coordinator as renewal

REV='a'*40; OLD='b'*40
APP=b.IMAGE+'@sha256:'+'1'*64
OLD_APP=b.IMAGE+'@sha256:'+'2'*64
HOST=b.HOSTED_RUNTIME_IMAGE+'@sha256:'+'3'*64
OLD_HOST=b.HOSTED_RUNTIME_IMAGE+'@sha256:'+'4'*64
BUNDLE=b'test fixture archive'
M={'test':'manifest'}
NAMES=['controller/'+x for x in ['production_gateway.py','production_hosted_control.py','production_route_grants.py','publication_http.py']]+['controller/f'+str(i)+'.py' for i in range(10)]
PRE={n:'a'*64 for n in NAMES}; POST={n:('b'*64 if i<4 else 'a'*64) for i,n in enumerate(NAMES)}
POLICY={'custom_domains':True,'retained_ingress_signer_image':b.SIGNER_IMAGE+'@sha256:'+'9'*64,'live_web_search':True,'cloudflare_preview_signer':True,'cloudflare_pages_worker':True,'cloudflare_pages_preview':{'account_id':'2fc9ab68e709b1df1979a185b8f49040','max_projects':90},'cloudflare_pages_runner':True,'hosted_renewal':{'bundle_sha256':b.sha(BUNDLE),'compose_sha256':b.sha(b'profile'),'compatibility':{'schema':1,'predecessor':PRE,'candidate':POST,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True},'retained_gateway_sha256':a.RECOVERED_GATEWAY_SHA256,'paired_domains':True,'refresh_service':True,'billing_acl_upgrade':True}}
OBS={'phase':'observed','activation_authorized':False,'revision':REV,'build_receipt_sha256':'3'*64,'web_baseline':{'revision':OLD,'image':OLD_APP},'images':{'app_image':APP,'hosted_runtime_image':HOST},'source_migration_delta':{'added':[],'modified':[],'removed':[]},'hosting_rollout':{'activationAuthorized':False,'blockers':[],'emptyExecutorScope':False,'currentImage':OLD_HOST},'activation_blockers':['CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED','HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED']}


class Tests(unittest.TestCase):
    def test_policy_normalization(self):
        value=p.application_policy(POLICY)
        self.assertNotIn('cloudflare_pages_runner',value)
        self.assertNotIn('refresh_service',value['hosted_renewal'])
        self.assertNotIn('billing_acl_upgrade',value['hosted_renewal'])
        self.assertTrue(value['hosted_renewal']['paired_domains'])
        self.assertTrue(value['live_web_search'])
        self.assertTrue(POLICY['hosted_renewal']['refresh_service'])

    def test_invalid_policy(self):
        for policy in ({}, {**POLICY,'custom_domains':False}, {**POLICY,'retained_ingress_signer_image':'latest'}):
            with self.subTest(policy=policy),self.assertRaises(RuntimeError):p.application_policy(policy)

    def test_observation_blocks(self):
        for change in ({'activation_authorized':True},{'source_migration_delta':{'added':['migration']}},{'images':{'app_image':APP}},{'hosting_rollout':{**OBS['hosting_rollout'],'blockers':['DB_REQUIRED']}},{'activation_blockers':[]}):
            with self.subTest(change=change),self.assertRaises(RuntimeError):p.validate_observation({**OBS,**change})

    def test_redirect_migration_requires_new_coordinator(self):
        observed={**OBS,'source_migration_delta':{'added':['20261220130000_zoebuild_domain_redirects'],'modified':[],'removed':[]}}
        with self.assertRaisesRegex(RuntimeError,'DOMAIN_REDIRECT_ROLLOUT_REQUIRED'):p.validate_observation(observed)

    def fixture(self,base,role='web'):
        cfg={'release':OLD,'app':OLD_APP,'runner':None,'runtime_policy':POLICY}
        data=io.BytesIO()
        with zipfile.ZipFile(data,'w') as z:z.writestr('hosting.tar.gz',BUNDLE)
        raw=data.getvalue();tool=r.digest(raw);mh=r.digest(r.canonical(M))
        pins={'web':'c'*64,'infra':'d'*64}
        ident={'kind':'routine-update-v1','manifest_sha256':mh,'release':cfg,'prepared':pins,'tool_sha256':tool}
        rid=r.digest(r.canonical(ident));scope={'schema':1,'run_id':rid,'manifest_sha256':mh,'web_plan':pins['web'],'infra_plan':pins['infra']}
        root=base/'runs'/rid;code=root/('routine-code-'+tool);code.mkdir(parents=True)
        live={n:(str(i+1)*64,OLD_APP) for i,n in enumerate(r.APP_NAMES)}
        (root/'routine.json').write_text(json.dumps({'schema':1,'scope':scope,'manifest':M,'release':cfg,'prepared':pins,'tool_sha256':tool,'role':role,'mutation_authorized':False}))
        (root/'routine-journal.json').write_text(json.dumps({'schema':1,'scope':scope,'role':role,'status':'passed' if role=='web' else 'opened','events':[{'event':'technical-health-passed'}],'containers':{k:v[0] for k,v in live.items()}}))
        (code/'package.zip').write_bytes(raw)
        return root,mh,live,scope

    def test_policy_discovery_and_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);root,mh,live,scope=self.fixture(base)
            # Fixture operator is non-root; retain all other parser constraints.
            with patch.object(r,'safe',side_effect=lambda path,directory=False:path.lstat()):
                value,bundle=r.discover(base,'web',mh,OLD,OLD_APP,live=live)
                self.assertEqual(bundle,BUNDLE);self.assertEqual(value['scope'],scope)
                changed=copy.deepcopy(live);changed[r.APP_NAMES[0]]=('f'*64,OLD_APP)
                with self.assertRaises(RuntimeError):r.discover(base,'web',mh,OLD,OLD_APP,live=changed)
                package=next(root.glob('routine-code-*/package.zip'));package.write_bytes(b'bad')
                with self.assertRaises(RuntimeError):r.discover(base,'web',mh,OLD,OLD_APP,live=live)

    def test_peer_scope_and_busy_refusal(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);root,mh,live,scope=self.fixture(base,'infra')
            with patch.object(r,'safe',side_effect=lambda path,directory=False:path.lstat()):
                self.assertEqual(r.discover(base,'infra',mh,OLD,OLD_APP,scope['run_id'])[0]['scope'],scope)
                with self.assertRaises(RuntimeError):r.discover(base,'infra',mh,OLD,OLD_APP,'e'*64)
                busy=base/'runs'/('e'*64);busy.mkdir();(busy/'routine-journal.json').write_text('{"status":"running"}')
                with self.assertRaisesRegex(RuntimeError,'OTHER_ROUTINE'):r.discover(base,'infra',mh,OLD,OLD_APP,scope['run_id'])

    def test_prepare_and_stop_uncertain(self):
        for failure in (None,'stage','prepare'):
            with self.subTest(failure=failure),tempfile.TemporaryDirectory() as tmp:
                state=Path(tmp);engine=Mock();c=Mock()
                prior={'scope':{'run_id':'1'*64},'policy':POLICY,'bundle_sha256':b.sha(BUNDLE)}
                def stage(*args,**kw):
                    phase='prepare' if kw.get('stage_pins') else 'stage'
                    if phase==failure:raise RuntimeError('REMOTE_UNCONFIRMED')
                    return {'pins':{'web':'a'*64,'infra':'b'*64 if phase=='prepare' else None},'tool_sha256':'d'*64}
                dispatch=Mock(side_effect=stage)
                with patch.object(b,'remote_head',return_value=REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(app,'reviewed_hosting_bundle',return_value=BUNDLE):
                    if failure:
                        with self.assertRaisesRegex(RuntimeError,'REMOTE_UNCONFIRMED'):p.prepare(c,state,engine,M,OBS,discover=lambda *x:(prior,BUNDLE),stage=dispatch)
                        receipt=json.loads((state/(REV+'.preparation.json')).read_text())
                        self.assertEqual(receipt['phase'],failure+'-intent')
                        with self.assertRaisesRegex(RuntimeError,'UNCONFIRMED_REMOTE_OUTCOME'):p.prepare(c,state,engine,M,OBS,discover=lambda *x:(prior,BUNDLE),stage=dispatch)
                    else:
                        result=p.prepare(c,state,engine,M,OBS,discover=lambda *x:(prior,BUNDLE),stage=dispatch)
                        self.assertEqual(result['phase'],'prepared');self.assertFalse(result['activation_authorized'])
                        self.assertEqual(dispatch.call_count,2)
                        p.prepare(c,state,engine,M,OBS,discover=lambda *x:(prior,BUNDLE),stage=dispatch)
                        self.assertEqual(dispatch.call_count,2)


if __name__=='__main__':unittest.main(verbosity=2)
