"""Pure-additive migration (created tables) + database-backed customer app.

Covers the routine additive migration route: the release automation must route
a release carrying a new-table-only migration together with an existing
database-backed customer application, instead of raising
AUTO_DATABASE_ROLLOUT_SCOPE.
"""
import copy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import activation as a
import application_update as app
import release_automation as auto
import release_automation_test as fixtures
import release_build as build
import release_prepare as prep
import release_prepare_test as ptest
import release_stage_hosted_test as f
import hosting_upgrade as h

REV = ptest.REV  # 'a'*40
OLD = ptest.OLD  # 'b'*40


class AdditiveMigration(unittest.TestCase):
    def setUp(self):
        old_inv = {'20261219000000_fixture': 'a'*64}
        new_inv = {**old_inv, app.SUPPORT_SESSIONS_MIGRATION: app.SUPPORT_SESSIONS_MIGRATION_SHA}
        self.plan = app.support_sessions_migration_plan(OLD, REV, old_inv, new_inv)
        self.observed = fixtures.fixture()
        self.observed['source_migration_delta'] = {'added': [app.SUPPORT_SESSIONS_MIGRATION], 'removed': [], 'modified': []}
        self.observed['reviewed_source_migration_plan'] = self.plan
        self.observed['activation_blockers'] = sorted([
            'CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED',
            'DATABASE_LEASE_MAINTENANCE_REQUIRED',
            'HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED',
            'PLATFORM_MIGRATION_REVIEW_REQUIRED',
        ])
        self.observed['hosting_rollout'] = {**self.observed['hosting_rollout'],
                                            'blockers': ['DATABASE_LEASE_MAINTENANCE_REQUIRED'],
                                            'emptyExecutorScope': False,
                                            'projects': [{'projectId': 'daymark', 'databaseRequired': True, 'retainedReleases': []}]}
        self.proof = {'schema': 1, 'routes': 1, 'databaseCoverage': {'projects': ['daymark'], 'sha256': 'c'*64},
                      'routeCoverage': 'd'*64, 'renewalImage': build.IMAGE+'@sha256:'+'f'*64,
                      'renewalRevision': 'a'*40,
                      'serviceIdentity': {'id': 'e'*64, 'image_id': 'sha256:'+'b'*64,
                                          'started_at': '2026-12-21T01:00:00Z', 'restart_count': 0},
                      'activationAuthorized': False, 'productionMutated': False}
        self.observed['hosting_resources'] = {'databaseRenewalCompatibility': self.proof}

    def test_account_storage_is_exact_and_never_changes_renewal_privileges(self):
        sql=Path(__file__).resolve().parents[5]/'packages/db/prisma/migrations'/app.ACCOUNT_STORAGE_MIGRATION/'migration.sql'
        self.assertEqual(app.sha(sql.read_bytes()),app.ACCOUNT_STORAGE_SHA)
        old={'20261225210000_platform_welcome_delivery':'a'*64}
        new={**old,app.ACCOUNT_STORAGE_MIGRATION:app.ACCOUNT_STORAGE_SHA}
        plan=app.account_storage_migration_plan(OLD,REV,old,new)
        self.observed['source_migration_delta']['added']=[app.ACCOUNT_STORAGE_MIGRATION]
        self.observed['reviewed_source_migration_plan']=plan
        self.assertEqual(prep.validate_migration_rehearsal_observation(self.observed),plan)
        self.assertFalse(app.requires_redirect_transition(plan))
        self.assertEqual(auto.route(self.observed),'redirect-migration')
        steps=auto.manifest_plan(self.observed)['steps']
        self.assertIn('verify-schema',steps)
        self.assertNotIn('review-renewal-contract',steps)
        self.assertNotIn('prepare-redirect-coordination',steps)
        with self.assertRaises(RuntimeError):
            app.account_storage_migration_plan(OLD,REV,old,{**new,'extra':'b'*64})
        with self.assertRaises(RuntimeError):
            app.reviewed_routine_schema_plan({**plan,'added_columns':{'BuildProject':['domainRedirects']}},REV)

    def test_plan_is_pure_additive(self):
        self.assertEqual(self.plan['pending'], [{'name': app.SUPPORT_SESSIONS_MIGRATION, 'sha256': app.SUPPORT_SESSIONS_MIGRATION_SHA}])
        self.assertEqual(self.plan['created_tables'], ['ZoeBuildSupportAudit', 'ZoeBuildSupportSession'])
        self.assertEqual(self.plan['added_columns'], {})

    def test_routes_to_migration_not_database_rollout_scope(self):
        # Regression: this combination previously raised AUTO_DATABASE_ROLLOUT_SCOPE.
        self.assertEqual(auto.route(self.observed), 'redirect-migration')

    def test_database_rollout_proof_is_orthogonal_to_migration(self):
        self.assertEqual(auto.database_rollout_review(self.observed), self.proof)

    def test_migration_rehearsal_accepts_additive_and_db_app(self):
        plan = prep.validate_migration_rehearsal_observation(self.observed)
        self.assertEqual(plan['created_tables'], ['ZoeBuildSupportAudit', 'ZoeBuildSupportSession'])
        self.assertFalse(plan['added_columns'])

    def test_manifest_plan_combines_migration_and_retention(self):
        plan = auto.manifest_plan(self.observed)
        self.assertEqual(plan['route'], 'redirect-migration')
        self.assertEqual(plan['database_rollout'], self.proof)

    def test_unknown_migration_still_fails_closed(self):
        o = copy.deepcopy(self.observed)
        o['source_migration_delta'] = {'added': ['20261221999999_unknown_migration'], 'removed': [], 'modified': []}
        with self.assertRaises(RuntimeError):
            auto.route(o)

    def test_migration_rehearsal_carries_database_rollout(self):
        import renewal_coordinator
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            receipt = state/(ptest.REV+'.json')
            build.atomic_receipt(receipt, {'fixture': True})
            self.observed['build_receipt_sha256'] = build.sha(receipt.read_bytes())
            captured = {}
            def dispatch(*args, **kw):
                self.assertEqual(kw['migrations'], self.plan)
                captured['policy'] = kw['policy']
                return {'pins': {'web': 'a'*64, 'infra': 'b'*64 if kw.get('stage_pins') else None}, 'tool_sha256': 'd'*64}
            with patch.object(build, 'remote_head', return_value=ptest.REV), \
                 patch.object(renewal_coordinator, 'source_profile', return_value=b'profile'), \
                 patch.object(app, 'reviewed_hosting_bundle', return_value=ptest.BUNDLE):
                prep.prepare(Mock(), state, Mock(), ptest.M, self.observed,
                             discover=lambda *x: ({'policy': fixtures.prior_policy(), 'scope': {'run_id': '1'*64}, 'bundle_sha256': build.sha(ptest.BUNDLE)}, ptest.BUNDLE),
                             stage=dispatch, migration_rehearsal_only=True)
            self.assertIn('database_rollout', captured['policy'])
            self.assertEqual(captured['policy']['database_rollout'], self.proof)

    def test_hosted_stage_rehearsal_accepts_additive_db_app(self):
        import hosting_database_stage_review_test as dbfixture
        t = dbfixture.DatabaseStageReview(); t.setUp()
        review = h.static_stage_plan_summary(t.plan)
        proof = {'schema': 1, 'routes': 1, 'databaseCoverage': t.plan['databaseCoverage'],
                 'routeCoverage': 'c'*64, 'renewalImage': build.IMAGE+'@sha256:'+'f'*64,
                 'renewalRevision': 'a'*40,
                 'serviceIdentity': {'id': 'e'*64, 'image_id': 'sha256:'+'b'*64,
                                     'started_at': '2026-12-21T01:00:00Z', 'restart_count': 0},
                 'activationAuthorized': False, 'productionMutated': False}
        policy = prep.application_policy(fixtures.prior_policy())
        policy['database_rollout'] = a.database_rollout_policy(proof)
        cfg = app.stage_arguments(ptest.REV, ptest.APP, None, migrations=self.plan, policy=policy)
        request = {'image': f.HOST, 'review': review, 'prepared': {'web': 'a'*64, 'infra': 'b'*64},
                   'preparation_sha256': 'c'*64, 'build_receipt_sha256': 'd'*64, 'migration_rehearsal_only': True}
        self.assertEqual(h.validate_static_stage_request(cfg, request, allow_rehearsal=True), request)

    def test_coordinated_bind_with_post_schema_additive(self):
        policy = auto.coordinated_policy(fixtures.prior_policy(), self.observed['images'],
                                         fixtures.shared(self.observed['images']),
                                         database_rollout=self.proof, retain_published_runtimes=True)
        self.assertIn('database_rollout', policy)
        self.assertTrue(policy['retain_published_runtimes'])
        self.assertTrue(policy['coordinated_release'])
        cfg = app.stage_arguments(ptest.REV, self.observed['images']['app_image'],
                                  self.observed['images']['runner_image'], policy=policy, post_schema=self.plan)
        self.assertEqual(cfg['post_schema_plan'], self.plan)

    def test_post_schema_plan_reaches_every_coordinated_dispatch(self):
        import application_update_activation as act
        import renewal_coordinator as renewal
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            receipt = state/(REV+'.json')
            build.atomic_receipt(receipt, {'fixture': True})
            self.observed['build_receipt_sha256'] = build.sha(receipt.read_bytes())
            images = self.observed['images']
            engine = Mock()
            def dispatch(*args, **kwargs):
                self.assertEqual(kwargs['post_schema'], self.plan)
                self.assertNotIn('migrations', kwargs)
                self.assertTrue(kwargs['policy']['retain_published_runtimes'])
                if 'static_runtime' in kwargs:
                    return f.RESULT
                return {'pins': f.PINS, 'tool_sha256': 'e'*64}
            call = Mock(side_effect=dispatch)
            with patch.object(build, 'remote_head', return_value=REV), \
                 patch.object(renewal, 'source_profile', return_value=b'profile'), \
                 patch.object(h, 'validate_static_stage_request'), \
                 patch.object(act, 'routine_hosted_binding_value'):
                result = auto._bind_coordinated_once(
                    Mock(), state, engine, f.M, self.observed,
                    discover=lambda *x: ({'policy': fixtures.prior_policy(), 'scope': {'run_id': '1'*64}}, ptest.BUNDLE),
                    shared=lambda *x: fixtures.shared(images), dispatch=call,
                    retain_published_runtimes=True, post_schema=self.plan)
            self.assertEqual(result['phase'], 'bound')
            self.assertEqual(call.call_count, 4)
            engine.retention_local.assert_not_called()

    def test_routine_approval_reconciles_additive_db_path(self):
        import application_update_activation as act
        # Schema-only apply: migration_plan + database_rollout, no retain.
        policy = prep.rehearsal_runtime_policy(ptest.POLICY, self.observed)
        self.assertIn('database_rollout', policy)
        schema_cfg = app.stage_arguments(ptest.REV, ptest.APP, None, migrations=self.plan, policy=policy)
        approval = act.routine_approval({}, schema_cfg)
        self.assertTrue(approval['migration_authorized'])
        self.assertNotIn('retain_published_runtimes', approval)
        # Coordinated activation: post_schema_plan + database_rollout + retain.
        coordinated = auto.coordinated_policy(fixtures.prior_policy(), self.observed['images'],
                                              fixtures.shared(self.observed['images']),
                                              database_rollout=self.proof, retain_published_runtimes=True)
        coordinated_cfg = app.stage_arguments(ptest.REV, self.observed['images']['app_image'],
                                              self.observed['images']['runner_image'], policy=coordinated,
                                              post_schema=self.plan)
        approval = act.routine_approval({}, coordinated_cfg)
        self.assertTrue(approval['retain_published_runtimes'])
        self.assertFalse(approval['migration_authorized'])

    def test_prepare_release_rebinds_interrupted_schema_apply(self):
        # When the schema apply was interrupted at activation-intent before the
        # submit reached the hosts (both still 'new'), prepare_release must
        # re-run apply_schema_only (re-binding the current coordinator), not
        # merely wait for a transaction that was never submitted.
        policy = prep.rehearsal_runtime_policy(ptest.POLICY, self.observed)
        schema_cfg = app.stage_arguments(ptest.REV, ptest.APP, None, migrations=self.plan, policy=policy)
        pins = {'web': 'a'*64, 'infra': 'b'*64}
        binding = {'schema': 1, 'release': ptest.REV, 'prepared': pins,
                   'migration_sha256': a.sha(a.canonical(self.plan)), 'phase': 'schema-only'}
        value = {'schema': 1,
                 'identity': {'release': schema_cfg, 'binding': binding,
                              'manifest_sha256': a.sha(a.canonical(ptest.M)), 'source_sha256': 'e'*64},
                 'phase': 'activation-intent', 'activation_authorized': True,
                 'result': {'pins': pins, 'tool_sha256': '9'*64}}
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            schema = state/(ptest.REV+'.schema-preparation.json')
            build.atomic_receipt(schema, value)
            def apply_side_effect(*args):
                build.atomic_receipt(schema, {**value, 'phase': 'schema-prepared'})
            with patch.object(prep, 'apply_schema_only', side_effect=apply_side_effect) as apply_schema, \
                 patch.object(prep, 'schema_status') as status, \
                 patch.object(auto.binding, 'read_transaction_status', return_value={'status': 'new', 'systemd_active': False}), \
                 patch.object(auto, 'bind_coordinated', return_value={'phase': 'bound'}), \
                 patch.object(auto, 'cleanup_before_stage') as cleanup:
                result = auto.prepare_release(Mock(), state, Mock(), ptest.M, self.observed,
                                              authorized=True, retain_published_runtimes=True)
                apply_schema.assert_called_once()
                cleanup.assert_not_called()
                status.assert_not_called()
                self.assertEqual(result, {'phase': 'bound'})

    def test_prepare_release_rebinds_interrupted_bind(self):
        # When the schema bind was interrupted at bind-intent before its result
        # was pinned, prepare_release must re-run apply_schema_only (the bind is
        # read-only and idempotent, and no migration is applied until
        # activation), not fall through to schema_status/schema_scope which
        # cannot reconstruct pins from a bind-intent receipt.
        policy = prep.rehearsal_runtime_policy(ptest.POLICY, self.observed)
        schema_cfg = app.stage_arguments(ptest.REV, ptest.APP, None, migrations=self.plan, policy=policy)
        pins = {'web': 'a'*64, 'infra': 'b'*64}
        binding = {'schema': 1, 'release': ptest.REV, 'prepared': pins,
                   'migration_sha256': a.sha(a.canonical(self.plan)), 'phase': 'schema-only'}
        value = {'schema': 1,
                 'identity': {'release': schema_cfg, 'binding': binding,
                              'manifest_sha256': a.sha(a.canonical(ptest.M)), 'source_sha256': 'e'*64},
                 'phase': 'bind-intent', 'activation_authorized': False}
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            schema = state/(ptest.REV+'.schema-preparation.json')
            build.atomic_receipt(schema, value)
            def apply_side_effect(*args):
                build.atomic_receipt(schema, {**value, 'phase': 'schema-prepared'})
            with patch.object(prep, 'apply_schema_only', side_effect=apply_side_effect) as apply_schema, \
                 patch.object(prep, 'schema_status') as status, \
                 patch.object(auto, 'bind_coordinated', return_value={'phase': 'bound'}), \
                 patch.object(auto, 'cleanup_before_stage') as cleanup:
                result = auto.prepare_release(Mock(), state, Mock(), ptest.M, self.observed,
                                              authorized=True, retain_published_runtimes=True)
                apply_schema.assert_called_once()
                cleanup.assert_not_called()
                status.assert_not_called()
                self.assertEqual(result, {'phase': 'bound'})

    def test_supersede_bound_is_noop_without_prior_bind(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            rev = ptest.REV
            old_plan = auto.manifest_plan(self.observed)
            new_plan = auto.manifest_plan(self.observed, retain_published_runtimes=True)
            build.atomic_receipt(state/(rev+'.automation-plan.json'), old_plan)
            # No bound receipts exist, so supersede must be a no-op (the first
            # bind is created with retention during prepare_release), not raise
            # AUTO_RETAIN_PUBLISHED_RUNTIMES_REQUIRES_BOUND_RESUME.
            auto.supersede_bound_for_retention(state, Mock(), ptest.M, rev, new_plan, allow_start=False)
            self.assertEqual(auto.read(state/(rev+'.automation-plan.json')), old_plan)
            self.assertFalse((state/(rev+'.retain-published-runtimes-superseded')).exists())

    def test_refresh_publication_plan_allows_retention_change(self):
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            rev = ptest.REV
            path = state/(rev+'.automation-plan.json')
            old_plan = auto.manifest_plan(self.observed)
            new_plan = auto.manifest_plan(self.observed, retain_published_runtimes=True)
            self.assertNotIn('retain_published_runtimes', old_plan)
            self.assertTrue(new_plan['retain_published_runtimes'])
            build.atomic_receipt(path, old_plan)
            auto.refresh_publication_plan(state, path, new_plan, resume=False)
            self.assertEqual(auto.read(path), new_plan)


class ManagedBinaryMigration(unittest.TestCase):
    def setUp(self):
        AdditiveMigration.setUp(self)
        self.old={'20261219000000_fixture':'a'*64}
        self.new={**self.old,app.MANAGED_BINARY_SIZE_MIGRATION:app.MANAGED_BINARY_SIZE_MIGRATION_SHA}
        self.plan=app.managed_binary_size_migration_plan(OLD,REV,self.old,self.new)
        self.observed['source_migration_delta']['added']=[app.MANAGED_BINARY_SIZE_MIGRATION]
        self.observed['reviewed_source_migration_plan']=self.plan

    # Exercise the identical existing preparation, rehearsal and bind dispatch
    # contracts with the constraint widening rather than a new-table plan.
    test_routes_to_migration=AdditiveMigration.test_routes_to_migration_not_database_rollout_scope
    test_rehearsal_carries_database_rollout=AdditiveMigration.test_migration_rehearsal_carries_database_rollout
    test_hosted_stage_rehearsal=AdditiveMigration.test_hosted_stage_rehearsal_accepts_additive_db_app
    test_coordinated_bind=AdditiveMigration.test_post_schema_plan_reaches_every_coordinated_dispatch
    test_approval=AdditiveMigration.test_routine_approval_reconciles_additive_db_path

    def test_exact_review_and_inventory(self):
        import release_preflight as preflight
        self.assertEqual(prep.validate_migration_rehearsal_observation(self.observed),self.plan)
        self.assertEqual(app.validate_migration_inventories(self.plan,self.old,self.new),self.plan['pending'])
        delta=self.observed['source_migration_delta']
        with patch.object(app,'git_managed_binary_size_migration_plan',return_value=self.plan):
            self.assertEqual(preflight.reviewed_domain_redirect_plan(Path('.'),OLD,REV,delta),self.plan)
            with self.assertRaises(RuntimeError):preflight.reviewed_domain_redirect_plan(Path('.'),OLD,REV,{**delta,'modified':['old']})
        for bad in ({'altered_tables':['BuildProject']},{'preserve_tables':['BuildProject']},
                    {'pending':[{'name':app.MANAGED_BINARY_SIZE_MIGRATION,'sha256':'0'*64}]},
                    {'created_tables':['Extra']}):
            with self.assertRaises(RuntimeError):app.migration_plan({**self.plan,**bad},REV)
        with self.assertRaises(RuntimeError):app.managed_binary_size_migration_plan(OLD,REV,self.old,{**self.new,'extra':'0'*64})

    def test_constraint_checks_and_row_preservation(self):
        import rehearsal,migration_authority
        before=app.managed_binary_constraint_sql(applied=False)
        after=app.managed_binary_constraint_sql(applied=True)
        self.assertIn('20971520',before);self.assertIn('67108864',after)
        for sql in (before,after):
            self.assertIn('convalidated',sql);self.assertIn('pg_get_constraintdef(oid)',sql)
        rehearsal.routine_schema_preconditions(lambda q:'1' if q==before else '0',self.plan)
        rehearsal.routine_postconditions(lambda q:'1' if q==after else '0',self.plan,True)
        with self.assertRaisesRegex(RuntimeError,'CONSTRAINT_BASELINE'):rehearsal.routine_schema_preconditions(lambda q:'0',self.plan)
        with self.assertRaisesRegex(RuntimeError,'CONSTRAINT_SCHEMA'):rehearsal.routine_postconditions(lambda q:'0',self.plan,True)
        pairs=rehearsal.routine_preservation_sql(self.plan)
        self.assertEqual(len(pairs),1);self.assertEqual(*pairs[0]);self.assertIn('BuildManagedBinaryUploadIntent',pairs[0][0])
        sql=migration_authority.routine_sql(self.plan,['zoeskoul_app'])
        self.assertIn('pg_has_role(current_user,relowner',sql)
        self.assertIn('has_table_privilege',sql)
        self.assertIn('BuildManagedBinaryUploadIntent',sql)
        q=Mock(return_value='t');rehearsal.routine_runtime_privileges(q,self.plan,['zoeskoul_app'])
        self.assertEqual(q.call_count,4)

    def test_exact_coordinated_scope(self):
        import application_update_activation as act
        policy=auto.coordinated_policy(fixtures.prior_policy(),self.observed['images'],fixtures.shared(self.observed['images']),database_rollout=self.proof,retain_published_runtimes=True)
        cfg=app.stage_arguments(REV,self.observed['images']['app_image'],self.observed['images']['runner_image'],policy=policy,post_schema=self.plan)
        scope=act.routine_scope(f.M,cfg,f.PINS,'e'*64)
        self.assertEqual(scope['web_plan'],f.PINS['web'])
        # A plain post-schema preparation still cannot authorize a bind.
        cfg['runtime_policy']['coordinated_release']=False
        with self.assertRaisesRegex(RuntimeError,'NOT_BINDABLE'):act.routine_scope(f.M,cfg,f.PINS,'e'*64)


if __name__ == '__main__':
    unittest.main()
