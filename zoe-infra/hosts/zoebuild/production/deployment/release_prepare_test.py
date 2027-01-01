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
    def test_domain_redirect_candidate_contracts(self):
        import renewal_enrollment as e
        old={'columns':{'BuildProject':['id']},'sql':'fixture'}
        new={'columns':{'BuildProject':['id','domainRedirects']},'sql':'fixture'}
        with patch.object(e,'image_contract',side_effect=[old,old,new]) as read,patch.object(e,'domain_redirect_contract_delta') as delta:
            self.assertEqual(e.domain_redirect_candidate_contracts(OLD_APP,OLD,APP,REV),(old,new))
            self.assertEqual(read.call_args.kwargs,{'domain_redirects':True})
            delta.assert_called_once_with(old,new)
        with patch.object(e,'image_contract',side_effect=[old,new,new]):
            with self.assertRaisesRegex(RuntimeError,'DISABLED_CONTRACT_DRIFT'):
                e.domain_redirect_candidate_contracts(OLD_APP,OLD,APP,REV)

    def test_redirect_contract_receipt_is_read_only_and_pinned(self):
        import release_stage_hosted as staging
        cfg={'release':REV,'app':APP};request={'prepared':{'web':'c'*64}}
        result={'prepared':'c'*64,'release':REV,'prior_image':OLD_APP,'prior_revision':OLD,
                'candidate_image':APP,'before_sha256':'1'*64,'after_sha256':'2'*64,
                'added_columns':{'BuildProject':['domainRedirects']},'production_mutated':False}
        engine=Mock();engine.status_ssh.return_value=('RENEWAL_REDIRECT_CONTRACT_REVIEW='+json.dumps(result)+'\n').encode()
        with tempfile.TemporaryDirectory() as tmp,patch.object(staging,'preparation_request',return_value=(cfg,request)),patch.object(b,'remote_head',return_value=REV):
            m={'HOSTS':{'web':['192.0.2.1','fixture']}}
            receipt=p.review_redirect_contract(Mock(),Path(tmp),engine,m,OBS)
            self.assertFalse(receipt['activation_authorized'])
            self.assertTrue((Path(tmp)/(REV+'.renewal-redirect-contract.json')).exists())
            self.assertEqual(engine.status_ssh.call_args.args[1],'web')
            engine.status_ssh.return_value=('RENEWAL_REDIRECT_CONTRACT_REVIEW='+json.dumps({**result,'production_mutated':True})+'\n').encode()
            with self.assertRaisesRegex(RuntimeError,'REVIEW_RESULT'):
                p.review_redirect_contract(Mock(),Path(tmp),engine,m,OBS)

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

    def test_migration_rehearsal_preserves_mount_policy_and_is_not_bindable(self):
        prior={'scope':{'run_id':'1'*64},'policy':POLICY,'bundle_sha256':b.sha(BUNDLE)}
        old={'20261219000000_fixture':'a'*64}
        new={**old,app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA}
        plan=app.domain_redirect_migration_plan(OLD,REV,old,new)
        observed={**OBS,'images':{**OBS['images'],'signer_image':b.SIGNER_IMAGE+'@sha256:'+'4'*64,
            'web_image':b.WEB_IMAGE+'@sha256:'+'5'*64,'runner_image':b.RUNNER_IMAGE+'@sha256:'+'6'*64},
            'source_migration_delta':{'added':[app.DOMAIN_REDIRECT_MIGRATION],'modified':[],'removed':[]},
            'reviewed_source_migration_plan':plan,
            'activation_blockers':OBS['activation_blockers']+['DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED','PLATFORM_MIGRATION_REVIEW_REQUIRED']}
        def stage(*args,**kw):
            self.assertEqual(kw['migrations'],plan)
            self.assertTrue(kw['policy']['cloudflare_pages_worker'])
            self.assertTrue(kw['policy']['custom_domains'])
            self.assertIsNone(args[4])
            return {'pins':{'web':'a'*64,'infra':'b'*64 if kw.get('stage_pins') else None},'tool_sha256':'d'*64}
        with tempfile.TemporaryDirectory() as tmp,patch.object(b,'remote_head',return_value=REV),patch.object(renewal,'source_profile',return_value=b'profile'),patch.object(app,'reviewed_hosting_bundle',return_value=BUNDLE):
            state=Path(tmp);dispatch=Mock(side_effect=stage);engine=Mock();c=Mock()
            result=p.prepare(c,state,engine,M,observed,discover=lambda *x:(prior,BUNDLE),stage=dispatch,migration_rehearsal_only=True)
            self.assertEqual(result['phase'],'prepared')
            self.assertFalse(result['activation_authorized'])
            self.assertTrue((state/(REV+'.migration-rehearsal.json')).is_file())
            self.assertFalse((state/(REV+'.preparation.json')).exists())
            self.assertEqual(dispatch.call_count,2)
            with self.assertRaisesRegex(RuntimeError,'DOMAIN_REDIRECT_ROLLOUT_REQUIRED'):
                p.prepare(c,state,engine,M,observed,discover=lambda *x:(prior,BUNDLE),stage=dispatch)
            for bad in ({**observed,'activation_authorized':True},{**observed,'activation_blockers':[]},
                        {**observed,'reviewed_source_migration_plan':{**plan,'pending':[{'name':app.DOMAIN_REDIRECT_MIGRATION,'sha256':'0'*64}]}}):
                with self.assertRaises(RuntimeError):p.validate_migration_rehearsal_observation(bad)
            self.assertEqual(dispatch.call_count,2)

    def test_schema_only_binding_and_status(self):
        import application_update_activation as act
        import release_stage_hosted as staging
        old={'20261219000000_fixture':'a'*64}
        plan=app.domain_redirect_migration_plan(OLD,REV,old,{**old,app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA})
        cfg=app.stage_arguments(REV,APP,None,migrations=plan,policy=p.application_policy(POLICY))
        pins={'web':'c'*64,'infra':'d'*64};request={'prepared':pins}
        binding={'schema':1,'release':REV,'prepared':pins,'migration_sha256':act.sha(act.canonical(plan)),'phase':'schema-only'}
        self.assertEqual(act.routine_schema_binding_value(cfg,pins,binding),binding)
        for change in ({'phase':'combined'},{'migration_sha256':'a'*64},{'prepared':{'web':'f'*64,'infra':'d'*64}}):
            with self.assertRaises(RuntimeError):act.routine_schema_binding_value(cfg,pins,{**binding,**change})
        for change in ({'runner':b.RUNNER_IMAGE+'@sha256:'+'6'*64},{'runtime_policy':POLICY}):
            with self.assertRaises(RuntimeError):act.routine_schema_binding_value({**cfg,**change},pins,binding)
        result={'pins':pins,'tool_sha256':'9'*64}
        contract={'schema':1,'request':request,'activation_authorized':False,'result':{'release':REV,'prepared':pins['web'],'candidate_image':APP,'added_columns':{'BuildProject':['domainRedirects']},'production_mutated':False,'before_sha256':'1'*64,'after_sha256':'2'*64}}
        hosted={'schema':1,'phase':'staged','identity':{'release':cfg,'request':request},'activation_authorized':False,'result':{'receipt_sha256':'1'*64,'plan_sha256':'2'*64,'tool_sha256':'3'*64}}
        prior={'policy':POLICY,'bundle_sha256':b.sha(BUNDLE)}
        with tempfile.TemporaryDirectory() as tmp,patch.object(staging,'preparation_request',return_value=(cfg,request)),patch.object(b,'remote_head',return_value=REV),patch.object(act,'routine_peer_local') as peer:
            state=Path(tmp);target=state/(REV+'.schema-preparation.json')
            b.atomic_receipt(state/(REV+'.renewal-redirect-contract.json'),contract);b.atomic_receipt(state/(REV+'.hosted-rehearsal-stage.json'),hosted)
            engine=Mock();dispatch=Mock(return_value=result);monitor=Mock()
            def submit(*args):
                self.assertEqual(json.loads(target.read_text())['phase'],'activation-intent')
                self.assertEqual(args[-1],'activate')
            peer.side_effect=submit
            p.apply_schema_only(Mock(),state,engine,M,OBS,discover=lambda *_:(prior,BUNDLE),dispatch=dispatch,monitor=monitor)
            self.assertEqual(dispatch.call_args.kwargs['schema_binding'],binding)
            self.assertEqual(dispatch.call_args.kwargs['migrations'],plan)
            peer.assert_called_once();monitor.assert_called_once()
            value=json.loads(target.read_text());self.assertEqual(value['phase'],'activation-intent')
            # Re-running an interrupted apply (activation-intent) re-binds; a
            # completed apply (schema-prepared) is refused.
            p.apply_schema_only(Mock(),state,engine,M,OBS,discover=lambda *_:(prior,BUNDLE),dispatch=dispatch,monitor=monitor)
            self.assertEqual(dispatch.call_count,2)
            b.atomic_receipt(target,{**value,'phase':'schema-prepared'})
            with self.assertRaisesRegex(RuntimeError,'ALREADY_REQUESTED'):
                p.apply_schema_only(Mock(),state,engine,M,OBS,discover=lambda *_:(prior,BUNDLE),dispatch=dispatch,monitor=monitor)
            b.atomic_receipt(target,value)  # reset to activation-intent for the status checks
            engine.routine_wait_local.return_value='deployed'
            events=[{'event':'platform-migrations-applied','details':{'count':1,'pending':plan['pending']}},{'event':'schema-preparation-completed','details':{'original_application_retained':True,'migration_sha256':binding['migration_sha256']}},{'event':'technical-health-passed','details':{}}]
            def status(e,m,s,t,role):return {'status':'passed' if role=='web' else 'opened','systemd_active':False,'events':events if role=='web' else []}
            events.insert(1,{'event':'start-requested','details':{}})
            with self.assertRaisesRegex(RuntimeError,'OUTCOME_UNVERIFIED'):p.schema_status(state,engine,M,value,wait=True,read_status=status)
            self.assertEqual(json.loads(target.read_text())['phase'],'activation-intent')
            events.pop(1)
            p.schema_status(state,engine,M,value,wait=True,read_status=status)
            self.assertEqual(json.loads(target.read_text())['phase'],'schema-prepared')

    def test_schema_only_reconciles_database_rollout_policy(self):
        import application_update_activation as act
        import release_stage_hosted as staging
        old={'20261219000000_fixture':'a'*64}
        plan=app.support_sessions_migration_plan(OLD,REV,old,{**old,app.SUPPORT_SESSIONS_MIGRATION:app.SUPPORT_SESSIONS_MIGRATION_SHA})
        proof={'schema':1,'routes':1,'databaseCoverage':{'projects':['daymark'],'sha256':'c'*64},
               'routeCoverage':'d'*64,'renewalImage':b.IMAGE+'@sha256:'+'f'*64,'renewalRevision':'a'*40,
               'serviceIdentity':{'id':'e'*64,'image_id':'sha256:'+'b'*64,'started_at':'2026-12-21T01:00:00Z','restart_count':0},
               'activationAuthorized':False,'productionMutated':False}
        observed={**OBS,'hosting_resources':{'databaseRenewalCompatibility':proof}}
        policy=p.rehearsal_runtime_policy(POLICY,observed)
        self.assertEqual(policy['database_rollout'],a.database_rollout_policy(proof))
        # application_policy deliberately strips database_rollout; only the
        # rehearsal reconstructor may carry it, so the schema apply must use it.
        self.assertNotIn('database_rollout',p.application_policy(POLICY))
        self.assertEqual(p.rehearsal_runtime_policy(POLICY,OBS),p.application_policy(POLICY))
        cfg=app.stage_arguments(REV,APP,None,migrations=plan,policy=policy)
        pins={'web':'c'*64,'infra':'d'*64};request={'prepared':pins,'migration_rehearsal_only':True}
        binding={'schema':1,'release':REV,'prepared':pins,'migration_sha256':act.sha(act.canonical(plan)),'phase':'schema-only'}
        hosted={'schema':1,'phase':'staged','identity':{'release':cfg,'request':request},'activation_authorized':False,'result':{'receipt_sha256':'1'*64,'plan_sha256':'2'*64,'tool_sha256':'3'*64}}
        prior={'scope':{'run_id':'1'*64},'policy':POLICY,'bundle_sha256':b.sha(BUNDLE)}
        result={'pins':pins,'tool_sha256':'9'*64}
        with tempfile.TemporaryDirectory() as tmp,patch.object(staging,'preparation_request',return_value=(cfg,request)),patch.object(b,'remote_head',return_value=REV),patch.object(act,'routine_peer_local') as peer:
            state=Path(tmp);target=state/(REV+'.schema-preparation.json')
            b.atomic_receipt(state/(REV+'.hosted-rehearsal-stage.json'),hosted)
            engine=Mock();dispatch=Mock(return_value=result);monitor=Mock()
            p.apply_schema_only(Mock(),state,engine,M,observed,discover=lambda *_:(prior,BUNDLE),dispatch=dispatch,monitor=monitor)
            self.assertEqual(dispatch.call_args.kwargs['schema_binding'],binding)
            self.assertEqual(dispatch.call_args.kwargs['migrations'],plan)
            peer.assert_called_once();monitor.assert_called_once()
            self.assertEqual(json.loads(target.read_text())['phase'],'activation-intent')

    def test_post_schema_prepare_is_nonbindable_and_never_replays_migration(self):
        import application_update_activation as act
        old_inventory={'20261219000000_fixture':'a'*64}
        plan=app.domain_redirect_migration_plan(OLD,REV,old_inventory,{**old_inventory,app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA})
        policy=p.application_policy(POLICY)
        cfg=app.stage_arguments(REV,APP,None,migrations=plan,policy=policy)
        pins={'web':'c'*64,'infra':'d'*64};binding={'schema':1,'release':REV,'prepared':pins,'migration_sha256':act.sha(act.canonical(plan)),'phase':'schema-only'}
        completed={'schema':1,'identity':{'release':cfg,'binding':binding,'manifest_sha256':act.sha(act.canonical(M))},'phase':'schema-prepared','activation_authorized':True,'result':{'pins':pins,'tool_sha256':'9'*64}}
        observed={**OBS,'images':{**OBS['images'],'signer_image':b.SIGNER_IMAGE+'@sha256:'+'4'*64,
            'web_image':b.WEB_IMAGE+'@sha256:'+'5'*64,'runner_image':b.RUNNER_IMAGE+'@sha256:'+'6'*64},
            'source_migration_delta':{'added':[app.DOMAIN_REDIRECT_MIGRATION],'modified':[],'removed':[]},
            'reviewed_source_migration_plan':plan,
            'activation_blockers':OBS['activation_blockers']+['DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED','PLATFORM_MIGRATION_REVIEW_REQUIRED']}
        prior={'policy':POLICY,'bundle_sha256':b.sha(BUNDLE)}
        events=[{'event':'platform-migrations-applied','details':{'count':1,'pending':plan['pending']}},{'event':'schema-preparation-completed','details':{'original_application_retained':True,'migration_sha256':binding['migration_sha256']}},{'event':'technical-health-passed','details':{}}]
        def read_status(e,m,s,t,role):return {'status':'passed' if role=='web' else 'opened','systemd_active':False,'events':events if role=='web' else []}
        def dispatch(*args,**kw):
            self.assertEqual(args[4],observed['images']['runner_image'])
            self.assertEqual(kw['post_schema'],plan);self.assertNotIn('migrations',kw)
            return {'pins':pins,'tool_sha256':'8'*64}
        with tempfile.TemporaryDirectory() as tmp,patch.object(b,'remote_head',return_value=REV),patch.object(app,'reviewed_hosting_bundle',return_value=BUNDLE):
            state=Path(tmp);source=state/(REV+'.schema-preparation.json');b.atomic_receipt(source,completed);raw=source.read_bytes()
            engine=Mock();send=Mock(side_effect=dispatch)
            bad=Mock(side_effect=lambda e,m,s,t,r:{**read_status(e,m,s,t,r),'systemd_active':True})
            with self.assertRaisesRegex(RuntimeError,'REMOTE_NOT_COMPLETED'):
                p.prepare_after_schema(Mock(),state,engine,M,observed,discover=lambda *_:(prior,BUNDLE),dispatch=send,read_status=bad)
            send.assert_not_called()
            value=p.prepare_after_schema(Mock(),state,engine,M,observed,discover=lambda *_:(prior,BUNDLE),dispatch=send,read_status=read_status)
            self.assertEqual(value['phase'],'prepared');self.assertFalse(value['activation_authorized']);self.assertEqual(send.call_count,2)
            self.assertEqual(source.read_bytes(),raw);self.assertNotIn('migration_plan',value['release'])
            self.assertEqual(value['release']['post_schema_plan'],plan)
            with self.assertRaisesRegex(RuntimeError,'NOT_BINDABLE'):
                act.routine_scope(M,value['release'],pins,'8'*64)
            with self.assertRaises(RuntimeError):
                app.stage_arguments(REV,APP,None,policy=policy,post_schema=plan)
            with self.assertRaises(RuntimeError):
                app.stage_arguments(REV,APP,observed['images']['runner_image'],migrations=plan,policy=policy,post_schema=plan)
            # The coordination preparation gets a separate receipt and
            # leaves the original completed schema and app/Runner evidence intact.
            previous=state/(REV+'.post-schema-preparation.json');previous_raw=previous.read_bytes()
            candidate=renewal.retained_gateway_pins(policy['hosted_renewal'])
            candidate={k:'f'*64 if k in renewal.gateway.REDIRECT_CLOSURE_DELTA else v for k,v in candidate.items()}
            redirect={'controller_pins':candidate,'bundle_sha256':'1'*64,'before_sha256':'2'*64,'after_sha256':'3'*64}
            with patch.object(p,'redirect_coordination_policy',return_value={**value['release']['runtime_policy'],'redirect_transition':redirect}):
                send.reset_mock()
                coordinated=p.prepare_after_schema(Mock(),state,engine,M,observed,discover=lambda *_:(prior,BUNDLE),dispatch=send,read_status=read_status,redirect_coordination=True)
                self.assertEqual(send.call_count,2)
                self.assertEqual(coordinated['release']['runtime_policy']['redirect_transition'],redirect)
                self.assertEqual(renewal.redirect_transition(coordinated['release']),redirect)
                self.assertEqual(a.runtime_environment(coordinated['release']['runtime_policy'],'zoebuild')['ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED'],'1')
                self.assertEqual(previous.read_bytes(),previous_raw);self.assertEqual(source.read_bytes(),raw)
                self.assertFalse(coordinated['activation_authorized'])
                with self.assertRaisesRegex(RuntimeError,'NOT_BINDABLE'):act.routine_scope(M,coordinated['release'],pins,'8'*64)
                with self.assertRaisesRegex(RuntimeError,'REQUIRES_POST_SCHEMA'):app.stage_arguments(REV,APP,observed['images']['runner_image'],policy=coordinated['release']['runtime_policy'])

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


class ReconciliationTests(unittest.TestCase):
    def proofs(self):
        scope={'schema':1,'run_id':r.HISTORICAL_RUN,'manifest_sha256':r.MANIFEST_PIN,'web_plan':'a'*64,'infra_plan':'b'*64}
        return {role:{'role':role,'manual_sha256':r.MANUAL_PINS[role][1],'superseded_sha256':r.SUPERSEDED_PINS[role][1],'historical_sha256':r.HISTORICAL_PINS[role][1],'historical_scope':copy.deepcopy(scope),'live_sha256':'c'*64 if role=='web' else 'd'*64} for role in ('web','infra')}

    def test_two_peer_scope_is_not_activation(self):
        proofs=self.proofs();value=r.reconciliation_value(proofs)
        self.assertFalse(value['activation_authorized']);self.assertFalse(value['canonical_activation_claimed'])
        for role,field,bad in [('web','manual_sha256','0'*64),('infra','superseded_sha256','0'*64),('web','historical_sha256','0'*64),('infra','role','web'),('infra','live_sha256','bad'),('infra','historical_scope',{'run_id':r.HISTORICAL_RUN})]:
            changed=copy.deepcopy(proofs);changed[role][field]=bad
            with self.subTest(field=field),self.assertRaises(RuntimeError):r.reconciliation_value(changed)
        with self.assertRaises(RuntimeError):r.reconciliation_value({'web':proofs['web']})

    def test_record_write_once_and_no_journal_mutation(self):
        proofs=self.proofs();value=r.reconciliation_value(proofs)
        with tempfile.TemporaryDirectory() as tmp,patch.object(r,'safe',side_effect=lambda path,directory=False:path.lstat()),patch.object(r,'reconciliation_proof',return_value=proofs['web']) as prove:
            base=Path(tmp);root=base/'runs'/r.SUPERSEDED_RUN;root.mkdir(parents=True);journal=root/'routine-journal.json';journal.write_bytes(b'original immutable historical journal\n')
            r.record_reconciliation(base,'web',value);target=root/r.RECOVERY_FILE;before=target.read_bytes();self.assertEqual(json.loads(before),value)
            r.record_reconciliation(base,'web',value);self.assertEqual(target.read_bytes(),before)
            changed=copy.deepcopy(proofs);changed['web']['live_sha256']='9'*64;other=r.reconciliation_value(changed)
            with self.assertRaisesRegex(RuntimeError,'LIVE_DRIFT'):r.record_reconciliation(base,'web',other)
            prove.return_value=changed['web']
            with self.assertRaisesRegex(RuntimeError,'ALREADY_DIFFERENT'):r.record_reconciliation(base,'web',other)
            self.assertEqual(target.read_bytes(),before);self.assertEqual(journal.read_bytes(),b'original immutable historical journal\n')
            self.assertFalse(list(root.glob('.reconciliation-*')))

    def test_historical_receipt_checked_on_every_guard(self):
        import application_update_activation as tx
        proofs=self.proofs();journal={'role':'web','status':'blocked'};raw=r.canonical(journal)
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);root=base/'runs'/r.SUPERSEDED_RUN;root.mkdir(parents=True);path=root/'routine-journal.json';path.write_bytes(raw)
            pins={**r.SUPERSEDED_PINS,'web':('blocked',r.digest(raw))}
            # The guard imports the policy lazily after other suites reload it.
            with patch.dict('sys.modules',release_retained_policy=r),patch.object(r,'SUPERSEDED_PINS',pins),patch.object(r,'safe',side_effect=lambda path,directory=False:path.lstat()),patch.object(tx,'safe'),patch.object(r,'static_reconciliation',return_value=({}, {'scope':proofs['web']['historical_scope']}, BUNDLE)),patch.object(r,'assert_old_inactive') as inactive:
                proofs=self.proofs();value=r.reconciliation_value(proofs);engine=Mock(BASE=base,read=lambda p:json.loads(p.read_text()))
                with self.assertRaisesRegex(RuntimeError,'OTHER_UPDATE'):tx.routine_assert_no_other(engine,base/'new')
                (root/r.RECOVERY_FILE).write_bytes(r.canonical(value));tx.routine_assert_no_other(engine,base/'new');inactive.assert_called_once()
                foreign=base/'runs'/('f'*64);foreign.mkdir();(foreign/'routine-journal.json').write_text('{"role":"web","status":"blocked"}');(foreign/r.RECOVERY_FILE).write_bytes(r.canonical(value))
                with self.assertRaisesRegex(RuntimeError,'OTHER_UPDATE'):tx.routine_assert_no_other(engine,base/'new')
                (foreign/'routine-journal.json').unlink();path.write_bytes(r.canonical({**journal,'other':'changed'}))
                with self.assertRaisesRegex(RuntimeError,'JOURNAL_DRIFT'):tx.routine_assert_no_other(engine,base/'new')
                path.write_bytes(raw);(root/r.RECOVERY_FILE).write_bytes(r.canonical({**value,'activation_authorized':True}))
                with self.assertRaisesRegex(RuntimeError,'RECORD_DRIFT'):tx.routine_assert_no_other(engine,base/'new')

    def test_discover_recovers_exact_manual_baseline_both_roles(self):
        proofs=self.proofs();value=r.reconciliation_value(proofs)
        with tempfile.TemporaryDirectory() as tmp,patch.object(r,'safe',side_effect=lambda path,directory=False:path.lstat()):
            base=Path(tmp);old=base/'runs'/r.SUPERSEDED_RUN;old.mkdir(parents=True);historic=base/'runs'/r.HISTORICAL_RUN;historic.mkdir();(old/'routine-journal.json').write_text('{"status":"blocked"}');(historic/'routine-journal.json').write_text('{"status":"opened"}')
            result={'scope':proofs['web']['historical_scope'],'policy':{'ingress_signer_image':'prior'},'bundle_sha256':b.sha(BUNDLE)}
            with patch.object(r,'reconciled',side_effect=lambda *_:(value,{},copy.deepcopy(result),BUNDLE)),patch.object(r,'live_reconciliation',side_effect=lambda base,role,manual,prior_live=None:proofs[role]['live_sha256']):
                first,bundle=r.discover(base,'web',r.MANIFEST_PIN,r.RECOVERED_REV,r.RECOVERED_APP,live={});second,_=r.discover(base,'infra',r.MANIFEST_PIN,r.RECOVERED_REV,r.RECOVERED_APP,r.HISTORICAL_RUN)
                self.assertEqual(first,second);self.assertEqual(bundle,BUNDLE);self.assertEqual(first['scope']['kind'],'recovered-baseline');self.assertEqual(first['policy']['ingress_signer_image'],r.RECOVERED_SIGNER)
                self.assertEqual(first['scope']['reconciliation_sha256'],r.digest(r.canonical(value)))
                with self.assertRaisesRegex(RuntimeError,'MATCH_COUNT'):r.discover(base,'web',r.MANIFEST_PIN,REV,APP,live={})
                with self.assertRaisesRegex(RuntimeError,'SELECTED_SCOPE'):r.discover(base,'infra',r.MANIFEST_PIN,r.RECOVERED_REV,r.RECOVERED_APP,'e'*64)
                with patch.object(r,'live_reconciliation',return_value='0'*64),self.assertRaisesRegex(RuntimeError,'BASELINE_DRIFT'):r.discover(base,'web',r.MANIFEST_PIN,r.RECOVERED_REV,r.RECOVERED_APP,live={})
                # A later verified canonical activation wins; the old receipt
                # is only an overlap reconciliation, not a perpetual baseline.
                future=base/'runs'/('f'*64);future.mkdir();live={n:('1'*64,APP) for n in r.APP_NAMES};(future/'routine-journal.json').write_text(json.dumps({'status':'passed','containers':{n:v[0] for n,v in live.items()},'events':[{'event':'technical-health-passed'}]}))
                with patch.object(r,'verified_binding',return_value=({'scope':{'run_id':future.name}},BUNDLE)) as verify:
                    got,_=r.discover(base,'web',r.MANIFEST_PIN,REV,APP,live=live);self.assertEqual(got['scope']['run_id'],future.name);self.assertEqual(verify.call_args.args[0],future)

    def test_operator_collects_both_before_writes_and_checks_peer_ack(self):
        from unittest.mock import call
        m=json.loads((p.HERE/'release-v1.json').read_text());proofs=self.proofs();value=r.reconciliation_value(proofs);pin=r.digest(r.canonical(value));engine=Mock()
        engine.status_ssh.side_effect=[b'RECONCILIATION_PROOF='+r.canonical(proofs[role])+b'\n' for role in ('web','infra')]
        engine.ssh.side_effect=[b'RECONCILIATION_RECORDED='+pin.encode()+b'\n']*2
        with patch.object(p,'discover_policy',return_value=({'scope':{'reconciliation_sha256':pin}},BUNDLE)):
            self.assertEqual(p.reconcile_v15_3_baseline(engine,m),value)
        self.assertEqual([x[0] for x in engine.mock_calls],['status_ssh','status_ssh','ssh','ssh'])
        engine.reset_mock();engine.status_ssh.side_effect=[b'RECONCILIATION_PROOF='+r.canonical(proofs['web'])+b'\n',RuntimeError('missing peer')]
        with self.assertRaisesRegex(RuntimeError,'missing peer'):p.reconcile_v15_3_baseline(engine,m)
        engine.ssh.assert_not_called()
        engine.reset_mock();engine.status_ssh.side_effect=[b'RECONCILIATION_PROOF='+r.canonical(proofs[role])+b'\n' for role in ('web','infra')];engine.ssh.side_effect=[b'RECONCILIATION_RECORDED='+pin.encode()+b'\n',RuntimeError('reply lost')]
        with patch.object(p,'discover_policy') as discover,self.assertRaisesRegex(RuntimeError,'reply lost'):p.reconcile_v15_3_baseline(engine,m)
        discover.assert_not_called();self.assertEqual(engine.ssh.call_count,2)

    def test_live_reconciliation_rejects_image_config_gate_and_restart_drift(self):
        import stat
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp).resolve();gate=base/'runner-admission';gate.mkdir(mode=0o755);gate.chmod(0o755);(gate/'open').touch(mode=0o444);(gate/'open').chmod(0o444)
            name=next(iter(r.RECOVERED_NAMES['infra']));ref=r.RECOVERED_RUNNER;restart={'Name':'unless-stopped','MaximumRetryCount':0}
            manual={'entries':[{'name':name,'new':ref,'new_id':ref.split('@')[1],'candidate_hash':'a'*64}],'events':[{'event':'stop-intent','details':{'name':name,'restart':restart}}]}
            row={'Name':'/'+name,'Id':'b'*64,'Image':ref.split('@')[1],'State':{'Running':True,'Health':{'Status':'healthy'}},'Config':{'Image':ref,'Labels':{'org.opencontainers.image.revision':r.RECOVERED_REV,'com.docker.compose.config-hash':'a'*64}},'HostConfig':{'RestartPolicy':restart}}
            original=Path.lstat
            def owned(path,*args,**kwargs):
                s=original(path,*args,**kwargs)
                return SimpleNamespace(st_uid=0,st_mode=s.st_mode,st_nlink=s.st_nlink,st_size=s.st_size)
            with patch.object(Path,'lstat',owned),patch.object(r.subprocess,'check_output',return_value=r.canonical([row])) as docker:
                self.assertTrue(r.HEX.fullmatch(r.live_reconciliation(base,'infra',manual)))
                for mutate,code in [(lambda x:x.update(Image='sha256:'+'0'*64),'IMAGE_OR_CONFIG'),(lambda x:x['Config']['Labels'].update({'com.docker.compose.config-hash':'0'*64}),'IMAGE_OR_CONFIG'),(lambda x:x['State']['Health'].update(Status='unhealthy'),'LIVE_HEALTH'),(lambda x:x['HostConfig']['RestartPolicy'].update(Name='no'),'RESTART_POLICY_DRIFT')]:
                    bad=copy.deepcopy(row);mutate(bad);docker.return_value=r.canonical([bad])
                    with self.subTest(code=code),self.assertRaisesRegex(RuntimeError,code):r.live_reconciliation(base,'infra',manual)
                docker.return_value=r.canonical([row]);(gate/'open').unlink()
                with self.assertRaisesRegex(RuntimeError,'ADMISSION_CLOSED'):r.live_reconciliation(base,'infra',manual)


    def test_renderer_v18_exact_overlay_and_effective_delta(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp).resolve();directory=root/r.RECOVERED_REV;directory.mkdir()
            base=directory/'runner.json';base.write_text('{}')
            overlay=directory/'renderer-v18.json';raw=r.canonical({'services':{'runner':{'environment':{r.RENDERER_V18_KEY:r.RENDERER_V18_ID}}}});overlay.write_bytes(raw);overlay.chmod(0o600)
            e={'wd':str(directory),'project':'zoebuild-runner','service':'runner','envfiles':[],'candidate_hash':r.RENDERER_V18_BEFORE}
            labels={'com.docker.compose.project.working_dir':str(directory),'com.docker.compose.project':'zoebuild-runner','com.docker.compose.service':'runner','com.docker.compose.project.config_files':str(base)+','+str(overlay),'com.docker.compose.config-hash':r.RENDERER_V18_AFTER}
            row={'Config':{'Labels':labels,'Env':[r.RENDERER_V18_KEY+'='+r.RENDERER_V18_ID]},'HostConfig':{'Memory':1073741824,'MemorySwap':1073741824}}
            before={'services':{'runner':{'image':r.RECOVERED_RUNNER,'environment':{'OTHER':'retained'}}}}
            after=copy.deepcopy(before);after['services']['runner']['environment'][r.RENDERER_V18_KEY]=r.RENDERER_V18_ID
            def outputs(a=after,first=r.RENDERER_V18_BEFORE,last=r.RENDERER_V18_AFTER):
                return [r.canonical(before),('runner '+first+'\n').encode(),r.canonical(a),('runner '+last+'\n').encode()]
            original=Path.lstat
            # Preserve real mode, size, and identity fields; only emulate root ownership.
            from types import SimpleNamespace
            def owned(path,*args,**kwargs):
                st=original(path,*args,**kwargs)
                return SimpleNamespace(**{k:(0 if k=='st_uid' else getattr(st,k)) for k in ('st_uid','st_mode','st_nlink','st_size','st_dev','st_ino','st_mtime_ns','st_ctime_ns')})
            with patch.object(r,'MANUAL_BASE',root),patch.object(r,'RENDERER_V18_OVERLAY_SHA',r.digest(raw)),patch.object(Path,'lstat',owned),patch.object(r.subprocess,'check_output',side_effect=outputs()) as docker:
                self.assertTrue(r.renderer_v18_config(e,row));self.assertEqual(docker.call_count,4)
                self.assertNotIn(str(overlay),docker.call_args_list[0].args[0]);self.assertIn(str(overlay),docker.call_args_list[2].args[0])
                self.assertTrue(all('config' in x.args[0] for x in docker.call_args_list))
                docker.side_effect=outputs(first='0'*64)
                with self.assertRaisesRegex(RuntimeError,'COMPOSE_HASH'):r.renderer_v18_config(e,row)
                bad=copy.deepcopy(after);bad['services']['runner']['environment']['OTHER']='changed';docker.side_effect=outputs(bad)
                with self.assertRaisesRegex(RuntimeError,'UNRELATED_CONFIG_DRIFT'):r.renderer_v18_config(e,row)
                wrong=copy.deepcopy(row);wrong['Config']['Env']=[];docker.side_effect=outputs()
                with self.assertRaisesRegex(RuntimeError,'LIVE_SETTINGS'):r.renderer_v18_config(e,wrong)
                wrong=copy.deepcopy(row);wrong['Config']['Labels']['com.docker.compose.config-hash']='0'*64
                with self.assertRaisesRegex(RuntimeError,'LIVE_IMAGE_OR_CONFIG'):r.renderer_v18_config(e,wrong)
                overlay.write_bytes(b'{}')
                with self.assertRaisesRegex(RuntimeError,'OVERLAY_PIN'):r.renderer_v18_config(e,row)



class ReviewedConfigBaselineTests(unittest.TestCase):
    def test_exact_admin_support_successor_and_fail_closed(self):
        import checks as c
        import stat
        from types import SimpleNamespace
        from contextlib import ExitStack
        with tempfile.TemporaryDirectory() as tmp,ExitStack() as stack:
            path=Path(tmp).resolve()/'platform-web.json';backup=path.with_name(path.name+c.ADMIN_SUPPORT_BACKUP_SUFFIX)
            other=path.with_name('other.json');other.write_bytes(b'other')
            before={'services':{'web':{'environment':{'OTHER':'retained'}},'scheduler':{'image':'retained'}}}
            after=copy.deepcopy(before);after['services']['web']['environment'][c.ADMIN_SUPPORT_FLAG]='1'
            backup.write_text(json.dumps(before));path.write_text(json.dumps(after));backup.chmod(0o600);path.chmod(0o600)
            old=c.file_digest(backup);new=c.file_digest(path);other_pin=c.file_digest(other)
            m={'CONFIGS':{'web':{str(path):old,str(other):other_pin},'infra':{str(path):old}}};saved=copy.deepcopy(m)
            row={'State':{'Running':True,'Health':{'Status':'healthy'}},'Config':{'Labels':{'com.docker.compose.project':'web','com.docker.compose.service':'web','com.docker.compose.project.config_files':str(path)},'Env':[c.ADMIN_SUPPORT_FLAG+'=1']}}
            real=Path.lstat
            def owned(p,*args,**kwargs):
                st=real(p,*args,**kwargs);return SimpleNamespace(st_uid=0,st_mode=st.st_mode,st_size=st.st_size)
            for key,value in [('ADMIN_SUPPORT_COMPOSE',str(path)),('ADMIN_SUPPORT_BEFORE',old),('ADMIN_SUPPORT_AFTER',new)]:stack.enter_context(patch.object(c,key,value))
            stack.enter_context(patch.object(Path,'lstat',owned));inspect=stack.enter_context(patch.object(c,'inspect',return_value=row))
            self.assertEqual(c.routine_config_hashes(m,'web'),{str(path):new,str(other):other_pin});self.assertEqual(m,saved)
            inspect.assert_called_once_with(c.D,'container','zoeskoul-web')
            with self.assertRaisesRegex(RuntimeError,'UPDATE_BASE_CONFIG_DRIFT'):c.routine_config_hashes(m,'infra')
            row['Config']['Env']=[]
            with self.assertRaisesRegex(RuntimeError,'ADMIN_SUPPORT_LIVE_CONFIG'):c.routine_config_hashes(m,'web')
            row['Config']['Env']=[c.ADMIN_SUPPORT_FLAG+'=1'];path.chmod(0o622)
            with self.assertRaisesRegex(RuntimeError,'ADMIN_SUPPORT_CONFIG_PATH'):c.routine_config_hashes(m,'web')
            path.chmod(0o600);backup.write_text('{}')
            with self.assertRaisesRegex(RuntimeError,'ADMIN_SUPPORT_CONFIG_BYTES'):c.routine_config_hashes(m,'web')
            backup.write_text(json.dumps(before));other.write_bytes(b'bad')
            with self.assertRaisesRegex(RuntimeError,'UPDATE_BASE_CONFIG_DRIFT:other.json'):c.routine_config_hashes(m,'web')
            other.write_bytes(b'other');after['services']['scheduler']['image']='unreviewed';path.write_text(json.dumps(after))
            with self.assertRaisesRegex(RuntimeError,'UPDATE_BASE_CONFIG_DRIFT'):c.routine_config_hashes(m,'web')
            with patch.object(c,'ADMIN_SUPPORT_AFTER',c.file_digest(path)):
                with self.assertRaisesRegex(RuntimeError,'ADMIN_SUPPORT_CONFIG_DELTA'):c.routine_config_hashes(m,'web')
            path.write_text(json.dumps(before));inspect.reset_mock()
            self.assertEqual(c.routine_config_hashes(m,'web'),saved['CONFIGS']['web']);inspect.assert_not_called()


class RecoveredSignerContinuityTests(unittest.TestCase):
    def test_exact_successor_journal_reconstructs_predecessor_and_rejects_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp).resolve();parent=base/'ingress-retirement';parent.mkdir(mode=0o700)
            oldid='1'*64;newid='2'*64;pin='3'*64;oldhash='4'*64;newhash='5'*64
            d=parent/oldid;d.mkdir(mode=0o700);overlays=d/'overlays';overlays.mkdir(mode=0o700);stages=base/'update-staging';stages.mkdir(mode=0o700)
            name=r.RECOVERED_SIGNER_NAME;oldimage=r.RECOVERED_SIGNER.split('@')[1];newimage=r.RECOVERED_SUCCESSOR_SIGNER.split('@')[1]
            old=[oldid,oldimage,'old-start',0];new=[newid,newimage,'new-start',0];policy={'Name':'unless-stopped','MaximumRetryCount':0}
            config=base/'compose.json';config.write_bytes(b'{}');overlay=overlays/(name+'-candidate.json');candidate={'services':{'signer':{'image':r.RECOVERED_SUCCESSOR_SIGNER}}};overlay.write_bytes(r.canonical(candidate)+b'\n');overlay.chmod(0o600)
            plan={'name':name,'old_container_id':oldid,'old_image_id':oldimage,'rollback_image':r.RECOVERED_SIGNER,'candidate_image_id':newimage,'candidate_image':r.RECOVERED_SUCCESSOR_SIGNER,'compose_files':[str(config)],'overlays':{'candidate':candidate},'project':'zoebuild-web','service':'signer','working_directory':str(base)}
            stage={'role':'web','host':r.socket.gethostname(),'baseline_manifest_sha256':r.MANIFEST_PIN,'activation_authorized':False,'release':{'release':r.RECOVERED_SUCCESSOR_REV,'runtime_policy':{'ingress_signer_image':r.RECOVERED_SUCCESSOR_SIGNER}},'services':[plan],'config_sha256':{str(config):r.digest(config.read_bytes())}}
            stagepin=r.digest(r.canonical(stage));stagepath=stages/(stagepin+'.json');stagepath.write_bytes(r.canonical(stage));stagepath.chmod(0o600)
            auto={'baseline_revision':r.RECOVERED_REV,'stage_sha256':stagepin,'historical_outcome':'unknown','external_provider_outcomes_verified':False}
            review={'container_id':oldid,'image_id':oldimage,'restart_count':0,'disposition':'retire-transport-only-preserve-unknown-no-replay','historical_outcome':'unknown','authority_evidence':app.ingress_review_references(auto)}
            sample={'fd_set_stable':True,'socket_counts':{'upstream_3004':{}}}
            details=[('historical-review-recorded',{'outcome':'unknown','review_sha256':r.digest(r.canonical(review))}),('ingress-close-intent',{'previously_closed':False}),('historical-transport-wait',{}),('historical-transport-quiescent',{'id':oldid,'samples':3,'drained':False,'historical_outcome':'unknown','socket_samples':[copy.deepcopy(sample) for _ in range(3)]}),('stop-intent',{'name':name,'id':oldid,'restart_policy':policy}),('stopped',{'id':oldid}),('historical-proxy-stopped',{'id':oldid,'historical_outcome':'unknown'}),('create-started',{}),('created-stopped',{'service':name,'id':newid,'image':newimage,'mode':'candidate'}),('start-requested',{}),('docker-health-passed',{'service':name,'id':newid,'mode':'candidate'}),('restart-policy-intent',{'id':newid,'policy':policy}),('ingress-open-intent',{'id':newid}),('ingress-open-verified',{'id':newid})]
            journal={'schema':1,'status':'passed','historical_outcome':'unknown','candidate_image':r.RECOVERED_SUCCESSOR_SIGNER,'tool_sha256':'6'*64,'stage_sha256':stagepin,'old_identity':old,'candidate_identity':new,'review':review,'auto_evidence':auto,'recovered_baseline_transition':{'prior_live_sha256':pin,'old_config_sha256':oldhash,'new_config_sha256':newhash,'restart_policy':policy},'events':[{'event':k,'details':v} for k,v in details]}
            jp=d/'journal.json'
            def write(value):jp.write_bytes(r.canonical(value));jp.chmod(0o600)
            write(journal)
            row={'Id':newid,'Image':newimage,'RestartCount':0,'State':{'StartedAt':'new-start'},'HostConfig':{'RestartPolicy':policy},'Config':{'Image':r.RECOVERED_SUCCESSOR_SIGNER,'Labels':{'org.opencontainers.image.revision':r.RECOVERED_SUCCESSOR_REV,'com.docker.compose.config-hash':newhash,'com.docker.compose.project.config_files':str(config)+','+str(overlay),'com.docker.compose.project':plan['project'],'com.docker.compose.service':plan['service'],'com.docker.compose.project.working_dir':plan['working_directory']}}}
            entry={'candidate_hash':oldhash}
            # Only emulate ownership in the local fixture. Production checks are unchanged.
            def owned(path,directory=False):
                st=path.lstat();self.assertFalse(path.is_symlink());self.assertFalse(st.st_mode&0o077);self.assertEqual(path.is_dir(),directory);return st
            with patch.object(r,'safe',side_effect=owned):
                self.assertEqual(r.retired_ingress_predecessor(base,entry,row,pin),{'id':oldid,'image_id':oldimage,'config_sha256':oldhash,'restart_policy':policy})
                bad=copy.deepcopy(journal);bad['events'][3]['details']['socket_samples'][0]['socket_counts']['upstream_3004']={'ESTABLISHED':1};write(bad)
                with self.assertRaisesRegex(RuntimeError,'DRAIN_PROOF'):r.retired_ingress_predecessor(base,entry,row,pin)
                write(journal)
                with self.assertRaisesRegex(RuntimeError,'SIGNER_TRANSITION'):r.retired_ingress_predecessor(base,entry,row,'0'*64)
                row['RestartCount']=1
                with self.assertRaisesRegex(RuntimeError,'SIGNER_PROCESS'):r.retired_ingress_predecessor(base,entry,row,pin)
                row['RestartCount']=0;overlay.write_bytes(b'{}')
                with self.assertRaisesRegex(RuntimeError,'SIGNER_OVERLAY'):r.retired_ingress_predecessor(base,entry,row,pin)
                overlay.write_bytes(r.canonical(candidate)+b'\n');config.write_bytes(b'changed')
                with self.assertRaisesRegex(RuntimeError,'STAGE_CONFIG_DRIFT'):r.retired_ingress_predecessor(base,entry,row,pin)


if __name__=='__main__':unittest.main(verbosity=2)
