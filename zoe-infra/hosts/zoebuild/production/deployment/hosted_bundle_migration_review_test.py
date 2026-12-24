"""Read-only plan and exact index contract; no production authorization."""
import copy
from pathlib import Path
import unittest
from unittest.mock import patch
import application_update as app
import rehearsal
import release_build as build
import release_preflight as preflight

OLD='a'*40
NEW='b'*40
BASE={'20261222120000_align_managed_binary_size_policy':app.MANAGED_BINARY_SIZE_MIGRATION_SHA}
NEXT={**BASE,app.HOSTED_BUNDLE_IDENTITY_MIGRATION:app.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA}

class BundleMigrationReview(unittest.TestCase):
    def setUp(self):
        self.plan=app.hosted_bundle_identity_migration_plan(OLD,NEW,BASE,NEXT)
    def test_exact_inventory_and_single_checksum(self):
        self.assertEqual(app.validate_migration_inventories(self.plan,BASE,NEXT),self.plan['pending'])
        self.assertEqual(build.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA,app.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA)
        for successor in ({**NEXT,app.HOSTED_BUNDLE_IDENTITY_MIGRATION:'0'*64},{**NEXT,'extra':'1'*64},{app.HOSTED_BUNDLE_IDENTITY_MIGRATION:app.HOSTED_BUNDLE_IDENTITY_MIGRATION_SHA}):
            with self.assertRaisesRegex(RuntimeError,'INVENTORY_SCOPE'):
                app.hosted_bundle_identity_migration_plan(OLD,NEW,BASE,successor)
    def test_modified_plan_denied(self):
        for key,value in [('altered_tables',['Other']),('reference_tables',[]),('added_columns',{'BuildArtifact':['other']}),('pending',[{'name':app.HOSTED_BUNDLE_IDENTITY_MIGRATION,'sha256':'0'*64}])]:
            with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'PLAN_SCOPE'):
                app.migration_plan({**self.plan,key:value},NEW)
    def test_preflight_only_no_legacy_dispatch(self):
        delta={'added':[app.HOSTED_BUNDLE_IDENTITY_MIGRATION],'modified':[],'removed':[]}
        with patch.object(app,'git_hosted_bundle_identity_migration_plan',return_value=self.plan):
            self.assertEqual(preflight.reviewed_domain_redirect_plan(Path('.'),OLD,NEW,delta),self.plan)
            with self.assertRaisesRegex(RuntimeError,'SCOPE'):
                preflight.reviewed_domain_redirect_plan(Path('.'),OLD,NEW,{**delta,'modified':['other']})
        with self.assertRaisesRegex(RuntimeError,'COORDINATED_TRANSITION_REQUIRED'):
            app.reviewed_routine_schema_plan(self.plan,NEW)
        image=build.IMAGE+'@sha256:'+'1'*64
        for kwargs in ({'migrations':self.plan},{'post_schema':self.plan}):
            with self.assertRaisesRegex(RuntimeError,'COORDINATED_TRANSITION_REQUIRED'):
                app.stage_arguments(NEW,image,None,**kwargs)
    def test_exact_index_and_absence_contract(self):
        for applied,check in [(False,lambda q:rehearsal.routine_schema_preconditions(q,self.plan)),(True,lambda q:rehearsal.routine_postconditions(q,self.plan,True))]:
            good=app.hosted_bundle_identity_index_sql(applied=applied)
            absent=app.hosted_bundle_identity_absent_sql(applied=applied)
            expected={good:'1',absent:'0'}
            self.assertIn('pg_get_indexdef',good)
            self.assertEqual('"outputPath"' in good,applied)
            check(expected.__getitem__)
            for bad in ({**expected,good:'0'},{**expected,absent:'1'}):
                with self.assertRaisesRegex(RuntimeError,'ROUTINE_HOSTED_BUNDLE_IDENTITY'):
                    check(bad.__getitem__)
    def test_preservation_includes_every_publication_relation(self):
        pairs=rehearsal.routine_preservation_sql(self.plan)
        self.assertEqual(len(pairs),4)
        for table in ['BuildArtifact','BuildDeployment','BuildHostedActivation','BuildHostedPublicationOperation']:
            self.assertEqual(sum(f'public."{table}"' in before for before,after in pairs),1)
        self.assertTrue(all(before==after for before,after in pairs))

if __name__=='__main__':unittest.main()
