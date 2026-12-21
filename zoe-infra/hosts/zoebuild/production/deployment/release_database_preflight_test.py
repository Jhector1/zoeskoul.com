"""Automatic database preflight does not authorize a customer mutation."""
import copy
import json
import unittest
from unittest.mock import patch
import deploy as engine
import hosting_upgrade as h
import release_preflight as p
import hosting_database_renewal_review_test as renewal_fixture
from release_preflight_test import HOSTING, WEB

class AutomaticDatabasePreflight(unittest.TestCase):
    def setUp(self):
        fixture=renewal_fixture.DatabaseRenewalReview();fixture.setUp()
        self.fixture=fixture
        identity=fixture.scope['active'][fixture.project]
        self.review={**HOSTING,'blockers':['DATABASE_LEASE_MAINTENANCE_REQUIRED'],
            'projects':[{'projectId':fixture.project,'databaseRequired':True,
                'retainedReleases':[{'objectSha256':identity['objectSha256'],'sourceVersion':identity['sourceVersion'],
                  'active':True,'database':True,'lifecycle':'running','containerPresent':True}]}]}
        self.resource={'projects':1}
    def infra(self,review=None,scope=None):
        return self.fixture.infra(scope)+(
            'HOSTING_RESOURCE_PREFLIGHT='+json.dumps(self.resource)+'\n'+
            'HOSTING_RUNTIME_ROLLOUT_REVIEW='+json.dumps(self.review if review is None else review)+'\n'+
            'HOSTING_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES\n').encode()
    def test_normal_collect_hosts_automatically_brackets_renewal(self):
        with patch.object(h,'resource_preflight_local',return_value=self.infra()) as infra,patch.object(engine,'status_ssh',side_effect=[b'baseline',self.fixture.web(),b'baseline']) as ssh,patch.object(p,'baseline',return_value=WEB):
            web,resource,review=p.collect_hosts()
        self.assertEqual(web,WEB)
        self.assertEqual(review,self.review)
        self.assertEqual(infra.call_count,3)
        self.assertEqual(ssh.call_count,3)
        proof=resource['databaseRenewalCompatibility']
        self.assertFalse(proof['activationAuthorized'])
        self.assertFalse(proof['productionMutated'])
        self.assertEqual(proof['databaseCoverage'],self.fixture.scope['databaseCoverage'])
        self.assertEqual(review['blockers'],['DATABASE_LEASE_MAINTENANCE_REQUIRED'])
    def test_inventory_drift_denies_review(self):
        changed=copy.deepcopy(self.review);changed['currentRevision']='f'*40
        with patch.object(h,'resource_preflight_local',side_effect=[self.infra(),self.infra(changed)]),patch.object(engine,'status_ssh',return_value=b'baseline'),patch.object(p,'baseline',return_value=WEB):
            with self.assertRaisesRegex(RuntimeError,'ROLLOUT_DRIFT'):p.collect_hosts()
    def test_active_selection_drift_denies_review_before_web_probe(self):
        changed=copy.deepcopy(self.fixture.scope)
        changed['active'][self.fixture.project]['sourceVersion']+=1
        with patch.object(h,'resource_preflight_local',return_value=self.infra(scope=changed)),patch.object(engine,'status_ssh') as ssh:
            with self.assertRaisesRegex(RuntimeError,'ROLLOUT_SELECTION'):
                h.database_renewal_review_local(expected_review=self.review)
            ssh.assert_not_called()
    def test_static_and_unrelated_blockers_unchanged(self):
        for review in ({**self.review,'projects':[{'projectId':'static','databaseRequired':False}],'blockers':[]},
                       {**self.review,'blockers':['DATABASE_LEASE_MAINTENANCE_REQUIRED','PUBLICATION_OR_ADMISSION_IN_FLIGHT']}):
            with patch.object(h,'resource_preflight_local',return_value=self.infra(review)),patch.object(h,'database_renewal_review_local') as probe,patch.object(engine,'status_ssh',return_value=b'baseline'),patch.object(p,'baseline',return_value=WEB):
                _,resource,observed=p.collect_hosts()
            self.assertEqual(observed,review);self.assertEqual(resource,self.resource);probe.assert_not_called()

if __name__=='__main__':unittest.main()
