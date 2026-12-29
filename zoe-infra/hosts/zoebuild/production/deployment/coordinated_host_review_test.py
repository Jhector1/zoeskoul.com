import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import coordinated_host_review as host
import release_preflight as preflight

A = 'a'*64
B = 'b'*64
REV = 'c'*40
PENDING = sorted(host.PAYMENT_MIGRATIONS)
SOURCE = {'prior':A, **{n:B for n in PENDING}}


def row(name='zoeskoul-web', env=None):
    return {'Name':'/'+name,'Id':A,'Image':'sha256:'+B,'RestartCount':0,
            'State':{'Status':'running','StartedAt':'2026-12-28T00:00:00Z','Health':{'Status':'healthy'}},
            'Config':{'Env':env or [],'Labels':{}},'NetworkSettings':{'Networks':{'private':{}},'Ports':{'3000/tcp':None}},'Mounts':[]}


def database(rows=None):
    return {'migrations': rows if rows is not None else [{'name':'prior','checksum':A,'state':'applied'}],
            'authority_table':False,'admission_table':False}


def observation():
    return {'database':database(), 'containers':host.snapshot([row(n) for n in host.REQUIRED])}


class FakeGit:
    root = Path('/unused')
    dirty = False
    branch = 'main'
    def git(self,*args):
        return {('rev-parse','HEAD'):REV,('branch','--show-current'):self.branch,('status','--porcelain'):'M x' if self.dirty else ''}[args]


class ReviewTests(unittest.TestCase):
    def test_secrets_never_projected(self):
        secret='private-value-that-must-not-appear'
        result=host.snapshot([row(env=['AUTH_SECRET='+secret,'LEARNOIR_STRIPE_SECRET_KEY=sk_live_'+secret,'DATABASE_URL='+secret])])
        self.assertNotIn(secret,json.dumps(result))
        self.assertTrue(result[host.WEB]['env_present']['AUTH_SECRET'])
        self.assertTrue(result[host.WEB]['stripe_live_key_format'])
        self.assertEqual(result[host.WEB]['published_ports'],[])

    def test_duplicate_env_fails_closed(self):
        with self.assertRaisesRegex(RuntimeError,'COORDINATED_DUPLICATE_ENV'):
            host.snapshot([row(env=['AUTH_SECRET=x','AUTH_SECRET=y'])])

    def test_pending_exact_two(self):
        review=host.migration_review(database(),SOURCE)
        self.assertEqual(review,{'pending':PENDING,'unexpected':[],'checksum_mismatch':[],'unfinished':[],'duplicates':[]})
        result=host.blockers(observation(),review)
        self.assertNotIn('PAYMENT_MIGRATION_SCOPE_REVIEW_REQUIRED',result)
        self.assertIn('COORDINATED_ACTIVATION_EXECUTOR_REQUIRED',result)

    def test_drift_and_incomplete(self):
        db=database([{'name':'prior','checksum':B,'state':'applied'},
                     {'name':'prior','checksum':B,'state':'applied'},
                     {'name':'unknown','checksum':A,'state':'applied'},
                     {'name':PENDING[0],'checksum':B,'state':'unfinished'},
                     {'name':'rolled','checksum':A,'state':'rolled_back'}])
        review=host.migration_review(db,SOURCE)
        self.assertEqual(review['checksum_mismatch'],['prior'])
        self.assertEqual(review['duplicates'],['prior'])
        self.assertEqual(review['unexpected'],['unknown'])
        self.assertEqual(review['unfinished'],[PENDING[0]])
        self.assertIn('PRODUCTION_MIGRATION_LEDGER_DRIFT',host.blockers(observation(),review))

    def test_partial_authority_never_treated_as_fresh(self):
        obs=observation();obs['database']['authority_table']=True
        self.assertIn('EXISTING_PAYMENT_AUTHORITY_RECOVERY_REVIEW_REQUIRED',host.blockers(obs,host.migration_review(obs['database'],SOURCE)))

    def test_no_healthcheck_recorded_not_fabricated(self):
        r=row('zoeskoul-social-challenge-scheduler');r['State'].pop('Health')
        self.assertIsNone(host.snapshot([r])['zoeskoul-social-challenge-scheduler']['health'])

    def test_receipt_is_not_activation(self):
        with tempfile.TemporaryDirectory() as directory:
            result=preflight.review_coordinated_host(FakeGit(),Path(directory),host_probe=observation,inventory=lambda *_:SOURCE)
            self.assertFalse(result['activation_authorized'])
            self.assertEqual(result['phase'],'coordinated-host-observed')
            target=Path(directory)/(REV+'.coordinated-host-preflight.json')
            self.assertEqual(json.loads(target.read_text()),result)
            self.assertEqual(target.stat().st_mode & 0o777,0o600)

    def test_dirty_source_rejected_before_host(self):
        c=FakeGit();c.dirty=True
        with self.assertRaisesRegex(RuntimeError,'COORDINATED_PREFLIGHT_CLEAN_MAIN'):
            preflight.review_coordinated_host(c,Path('/unused'),host_probe=lambda:self.fail('host called'),inventory=lambda *_:SOURCE)

    def test_source_drift_after_observation(self):
        c=FakeGit()
        def probe():
            c.dirty=True
            return observation()
        with self.assertRaisesRegex(RuntimeError,'COORDINATED_SOURCE_DRIFT'):
            preflight.review_coordinated_host(c,Path('/unused'),host_probe=probe,inventory=lambda *_:SOURCE)

    def test_sql_uses_read_only(self):
        with patch.object(host,'docker',return_value='{}') as docker:
            host.sql('SELECT 1')
            self.assertIn('PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=30000',docker.call_args.args)


if __name__=='__main__':
    unittest.main()
