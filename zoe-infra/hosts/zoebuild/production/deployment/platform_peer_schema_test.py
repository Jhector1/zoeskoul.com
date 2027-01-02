"""Exact combined-peer ledger contract; offline, no Docker or production access."""
import copy
import hashlib
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

import activation
import application_update as app
import platform_peer_schema_contract as contract

ROOT=Path(__file__).resolve().parents[5]


class PeerSchemaTests(TestCase):
    @classmethod
    def setUpClass(cls):
        from platform_inventory_test import historical_source
        import platform_schema
        with historical_source() as fixture:
            cls.inventory=platform_schema.inventory(fixture)
        cls.old,cls.pending=contract.partition(cls.inventory)

    def setUp(self):
        self.cfg={'release':contract.RELEASE,'app':contract.APP_IMAGE,'runner':contract.RUNNER_IMAGE,
                  'runtime_policy':{'coordinated_release':True,'retain_published_runtimes':True}}
        self.rows=[{'name':n,'sha':h,'state':'applied'} for n,h in sorted(self.old.items())]
        self.ledger=activation.ledger_compare(self.inventory,self.rows,sorted(self.pending))
        self.oldref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64
        self.c=SimpleNamespace(D=[],inspect=lambda *args:{'RepoDigests':[self.oldref],
             'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':'b'*40}}})
        self.a=SimpleNamespace(migration_inventory=lambda c,ref:self.inventory if ref==contract.APP_IMAGE else self.old)
        self.plans=[{'name':'build','rollback_image':self.oldref}]

    def test_exact_pending_baseline(self):
        self.assertTrue(app.combined_peer_schema(self.cfg))
        contract.verify_peer_ledger(self.ledger,contract.INVENTORY_SHA)
        self.assertEqual(self.ledger['applied'],203)
        self.assertEqual(len(self.ledger['pending']),21)

    def test_wrong_release_ordinary_policy_unchanged(self):
        self.assertFalse(app.combined_peer_schema(dict(self.cfg,release='c'*40)))
        self.assertFalse(app.combined_peer_schema(dict(self.cfg,runtime_policy={})))
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_PENDING_MIGRATIONS'):
            activation.ledger_compare(self.inventory,self.rows,app.pending_names({}))

    def test_scope_rejects_wrong_app_runner_or_migration_owner(self):
        for changed in ({'app':self.oldref},{'runner':'bad'},{'migration_plan':{}},
                        {'post_schema_plan':{}},{'hosting_plan':{}},
                        {'runtime_policy':{'coordinated_release':True}}):
            with self.subTest(changed=changed),self.assertRaisesRegex(RuntimeError,'PLATFORM_PEER_SCHEMA_SCOPE'):
                app.combined_peer_schema(dict(self.cfg,**changed))

    def test_exact_schema_contract_only_for_combined_release(self):
        with patch.object(app,'schema_hash',side_effect=lambda c,r:'1'*64 if r==contract.APP_IMAGE else '2'*64):
            proof=app.schema_contract(self.c,self.a,self.cfg,contract.APP_IMAGE,self.plans)
            self.assertEqual(proof['platform_pending_inventory_sha256'],contract.PENDING_SHA)
            with self.assertRaisesRegex(RuntimeError,'UPDATE_PRISMA_SCHEMA_OR_MIGRATIONS_CHANGED'):
                app.schema_contract(self.c,self.a,{},contract.APP_IMAGE,self.plans)

    def test_altered_baseline_and_candidate_denied(self):
        with patch.object(app,'schema_hash',side_effect=lambda c,r:'1'*64 if r==contract.APP_IMAGE else '2'*64):
            for ref in (self.oldref,contract.APP_IMAGE):
                def inv(c,r):
                    source=self.inventory if r==contract.APP_IMAGE else self.old
                    return dict(source,**{next(iter(source)):'0'*64}) if r==ref else source
                with self.subTest(ref=ref),patch.object(self.a,'migration_inventory',side_effect=inv),self.assertRaisesRegex(RuntimeError,'PLATFORM_PEER_.*INVENTORY'):
                    app.schema_contract(self.c,self.a,self.cfg,contract.APP_IMAGE,self.plans)

    def test_partial_applied_or_tampered_receipt_denied(self):
        for mutation in ('applied','checksum','order','duplicate','missing','wrong_inventory'):
            with self.subTest(mutation=mutation),self.assertRaises(RuntimeError):
                doc=copy.deepcopy(self.ledger);pin=contract.INVENTORY_SHA
                if mutation=='applied':doc['applied']+=1
                elif mutation=='checksum':doc['pending'][0]['sha256']='0'*64
                elif mutation=='order':doc['pending'].reverse()
                elif mutation=='duplicate':doc['pending'][1]=doc['pending'][0]
                elif mutation=='missing':doc['pending'].pop()
                else:pin='0'*64
                contract.verify_peer_ledger(doc,pin)

    def test_ordinary_web_dispatch_is_denied_before_mutation(self):
        for mode in ('transaction-submit','transaction-run','transaction-rollback','transaction-resume-database',
                     'transaction-recovery-peer-fence','transaction-recovery-peer-release'):
            with self.subTest(mode=mode),self.assertRaisesRegex(RuntimeError,'PLATFORM_COMBINED_WEB_CONTROLLER_REQUIRED'):
                contract.web_dispatch_guard(self.cfg,'web',mode)
        for mode in ('transaction-status','transaction-approve'):
            contract.web_dispatch_guard(self.cfg,'web',mode)
        contract.web_dispatch_guard(self.cfg,'infra','transaction-run')
        contract.web_dispatch_guard({},'web','transaction-submit')
