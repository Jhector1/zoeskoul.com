import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import release_preflight as p
import release_build as b

REV = 'a'*40
OLD = 'b'*40
APP = b.IMAGE+'@sha256:'+'1'*64
HOSTED = b.HOSTED_RUNTIME_IMAGE+'@sha256:'+'2'*64
OLD_HOSTED = b.HOSTED_RUNTIME_IMAGE+'@sha256:'+'3'*64
RECEIPT = {'phase':'built','revision':REV,'branch':'main','run_id':'123','app_image':APP,
           'with_hosted_runtime':True,'hosted_runtime_image':HOSTED}
WEB = {'revision':OLD,'image':APP}
RES = {'projects':1}
HOSTING = {'currentImage':OLD_HOSTED,'currentRevision':OLD,'projects':[{}],
           'blockers':[],'emptyExecutorScope':False,'activationAuthorized':False}
DELTA = {'added':[],'removed':[],'modified':[]}


def raw(value): return json.dumps(value).encode()


class ReleasePreflightTests(unittest.TestCase):
    def test_build_scope(self):
        self.assertEqual(p.parse_receipt(raw(RECEIPT),REV),('123',[False,False,False,True],{'app_image':APP,'hosted_runtime_image':HOSTED}))

    def test_receipt_refusals(self):
        for d in ({'phase':'watching'}, {'revision':OLD}, {'branch':'dev'}, {'run_id':12},
                  {'app_image':'latest'}, {'with_runner':1}, {'with_hosted_runtime':False},
                  {'hosted_runtime_image':APP}, {'with_runner':True}):
            with self.subTest(d=d), self.assertRaises(RuntimeError):
                p.parse_receipt(raw({**RECEIPT,**d}),REV)

    def test_baseline(self):
        data = ('CURRENT_RELEASE_SHA='+OLD+'\r\nCURRENT_APP_IMAGE='+APP+'\r\nBASELINE_COMMON_APP_IDENTITY=YES\r\nPRODUCTION_MUTATED=NO\r\n').encode()
        self.assertEqual(p.baseline(data),WEB)
        for bad in (data+data,data.replace(b'=YES',b'=NO'),data.replace(b'MUTATED=NO',b'MUTATED=YES')):
            with self.assertRaises(RuntimeError): p.baseline(bad)

    def test_hosting(self):
        def data(review=HOSTING, resource=RES):
            return b'HOSTING_RESOURCE_PREFLIGHT='+raw(resource)+b'\nHOSTING_RUNTIME_ROLLOUT_REVIEW='+raw(review)+b'\nHOSTING_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES\n'
        self.assertEqual(p.hosting_review(data()),(RES,HOSTING))
        for bad in (data()+data(),data().replace(b'MUTATIONS=YES',b'MUTATIONS=NO'),
                    data({**HOSTING,'activationAuthorized':True}), data(resource={'projects':2}),
                    data({**HOSTING,'currentImage':APP}),data({**HOSTING,'emptyExecutorScope':True})):
            with self.assertRaises(RuntimeError): p.hosting_review(bad)

    def run_review(self, *, changed=(), remote=None, images=None, delta=None, hosting=None, migration_review=p.reviewed_domain_redirect_plan):
        with tempfile.TemporaryDirectory() as td:
            state = Path(td)
            receipt = state/(REV+'.json')
            receipt.write_bytes(raw(RECEIPT)); receipt.chmod(0o600)
            c = Mock(); c.root=state
            c.git.side_effect=lambda *args: 'main' if args[0]=='branch' else REV
            c.paths.side_effect=[set(changed),set()]
            probe=Mock(return_value=(WEB,RES,hosting or HOSTING))
            confirm=Mock(return_value=images if images is not None else {'app_image':APP,'hosted_runtime_image':HOSTED})
            with patch.object(b,'check_origin'), patch.object(b,'remote_head',side_effect=remote or [REV,REV]), contextlib.redirect_stdout(io.StringIO()):
                try:
                    value=p.review_release(c,state,host_probe=probe,migrations=Mock(return_value=delta or DELTA),migration_review=migration_review,confirm=confirm)
                except Exception:
                    self.assertFalse((state/(REV+'.preflight.json')).exists())
                    raise
            self.assertEqual(json.loads((state/(REV+'.preflight.json')).read_text()),value)
            return value

    def test_exact_review(self):
        result=self.run_review()
        self.assertFalse(result['activation_authorized'])
        self.assertIn('HOSTED_RUNTIME_COORDINATOR_TRANSITION_REQUIRED',result['activation_blockers'])
        self.assertIn('CANONICAL_LIVE_PREPARATION_AND_BIND_REQUIRED',result['activation_blockers'])

    def test_migration_and_database_blockers(self):
        result=self.run_review(delta={**DELTA,'added':['new']},
                               hosting={**HOSTING,'blockers':['DATABASE_LEASE_MAINTENANCE_REQUIRED']})
        self.assertIn('PLATFORM_MIGRATION_REVIEW_REQUIRED',result['activation_blockers'])
        self.assertIn('DATABASE_LEASE_MAINTENANCE_REQUIRED',result['activation_blockers'])

    def test_domain_redirect_migration_review_binds_exact_append_only_inventory(self):
        import application_update as app
        prior={'20261218233000_product_billing_identity':'a'*64}
        successor={**prior,app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA}
        plan=app.domain_redirect_migration_plan(OLD,REV,prior,successor)
        self.assertEqual(plan['added_columns'],{'BuildProject':['domainRedirects']})
        self.assertEqual(plan['created_tables'],[])
        self.assertIn('PlatformCapabilityPolicyHead',plan['reference_tables'])
        self.assertEqual(plan['pending'],[{'name':app.DOMAIN_REDIRECT_MIGRATION,'sha256':app.DOMAIN_REDIRECT_MIGRATION_SHA}])
        self.assertEqual(app.validate_migration_inventories(plan,prior,successor),plan['pending'])
        delta={'added':[app.DOMAIN_REDIRECT_MIGRATION],'removed':[],'modified':[]}
        with patch.object(app,'git_domain_redirect_migration_plan',return_value=plan) as review:
            self.assertEqual(p.reviewed_domain_redirect_plan(Path('.'),OLD,REV,delta),plan)
            review.assert_called_once_with(Path('.'),OLD,REV)
            with self.assertRaisesRegex(RuntimeError,'SCOPE'):
                p.reviewed_domain_redirect_plan(Path('.'),OLD,REV,{**delta,'modified':['legacy']})
        result=self.run_review(delta=delta,migration_review=Mock(return_value=plan))
        self.assertEqual(result['reviewed_source_migration_plan'],plan)
        self.assertIn('DOMAIN_REDIRECT_COORDINATOR_TRANSITION_REQUIRED',result['activation_blockers'])
        self.assertFalse(result['activation_authorized'])
        import rehearsal
        def query(sql):
            if sql==app.domain_redirect_column_sql():return '1'
            if 'json_agg(attname' in sql:return '["domainRedirects"]'
            if 'IS NOT NULL' in sql:return '0'
            raise AssertionError(sql)
        rehearsal.routine_postconditions(query,plan,True)
        with self.assertRaisesRegex(RuntimeError,'COLUMN_SCHEMA'):
            rehearsal.routine_postconditions(lambda sql:'0' if sql==app.domain_redirect_column_sql() else query(sql),plan,True)
        for bad in ({**successor,app.DOMAIN_REDIRECT_MIGRATION:'b'*64},
                    {**successor,'20261221000000_other':'c'*64},
                    {app.DOMAIN_REDIRECT_MIGRATION:app.DOMAIN_REDIRECT_MIGRATION_SHA},
                    {**successor,'20261218233000_product_billing_identity':'d'*64}):
            with self.assertRaisesRegex(RuntimeError,'SCOPE'):
                app.domain_redirect_migration_plan(OLD,REV,prior,bad)

    def test_drift(self):
        for kwargs in ({'changed':['apps/zoebuild/src/app.ts']},{'remote':[REV,OLD]},
                       {'images':{'app_image':APP,'hosted_runtime_image':OLD_HOSTED}}):
            with self.subTest(kwargs=kwargs), self.assertRaises(RuntimeError): self.run_review(**kwargs)

    def test_tooling_allowed(self):
        self.assertEqual(self.run_review(changed=['zoe-infra/hosts/zoebuild/production/deployment/release_preflight.py'])['phase'],'observed')

    def test_private_receipt(self):
        with tempfile.TemporaryDirectory() as td:
            file=Path(td)/'receipt';file.write_bytes(b'{}');file.chmod(0o644)
            with self.assertRaises(RuntimeError):p.private_read(file)
            file.chmod(0o600);link=Path(td)/'link';link.symlink_to(file)
            with self.assertRaises(OSError):p.private_read(link)


if __name__=='__main__':
    unittest.main(verbosity=2)
