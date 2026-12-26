import copy
import datetime as dt
import unittest
from approval import check_renewal, renewal_reviews, status, FIELDS, UTC

NOW=dt.datetime(2026,12,19,12,tzinfo=UTC)
def at(days): return (NOW-dt.timedelta(days=days)).isoformat().replace('+00:00','Z')
def fixture(days, prefix):
    return {'schemaVersion':1,'profiles':[{'conversion':{'versionId':'immutable'},'evidence':{'verifiedAt':at(days),'verifierId':'operator'}}], 'priceReviews':[{'observedAt':at(days),'rates':{'input':'0.10'}}], 'operationalReviews':[{'reviewedAt':at(days),'reviewerId':'operator','evidenceRefs':{k:prefix+k for k in FIELDS}}]}
class ApprovalTests(unittest.TestCase):
    def test_earliest_deadline(self):
        doc=fixture(1,'old/');doc['priceReviews'][0]['observedAt']=at(6)
        self.assertEqual(status(doc,NOW)['state'],'renewal_due');self.assertEqual(status(doc,NOW)['remainingHours'],24)
    def test_ready_expired_and_future(self):
        self.assertEqual(status(fixture(0,'a/'),NOW)['state'],'current')
        self.assertEqual(status(fixture(7,'a/'),NOW)['state'],'expired')
        with self.assertRaises(ValueError): status(fixture(-1,'a/'),NOW)
    def test_old_ops_warns_without_expiring_price(self):
        doc=fixture(0,'old/')
        doc['operationalReviews'][0]['reviewedAt']=at(12)
        result=status(doc,NOW)
        self.assertEqual(result['state'],'renewal_due')
        self.assertTrue(result['operationsReviewDue'])
        self.assertEqual(result['remainingHours'],168)
    def test_multi_model_renewal(self):
        def bundle(days,label):
            models={key:fixture(days,key+label) for key in ('openai/example','deepseek/unit')}
            for entry in models.values():
                del entry['schemaVersion']
            return {'schemaVersion':2,'routes':{'freeEdit':'deepseek/unit'},'models':models}
        old,new=bundle(8,'a/'),bundle(0,'b/')
        self.assertEqual(len(renewal_reviews(old,new,NOW)),2)
        self.assertEqual(status(new,NOW)['state'],'current')
        new['models']['deepseek/unit']['profiles'][0]['pricingCatalog']=[{'effectiveUntil':at(0)}]
        self.assertEqual(status(new,NOW)['state'],'expired')
        with self.assertRaises(ValueError): renewal_reviews(old,new,NOW)
        new=bundle(0,'c/')
        new['routes']['freeEdit']='openai/example'
        with self.assertRaises(ValueError): renewal_reviews(old,new,NOW)
    def test_renewal(self):
        old,new=fixture(8,'old/'),fixture(0,'new/')
        self.assertEqual(check_renewal(old,new,NOW)['reviewedAt'],at(0))
        for change in ('conversion','rates','old_refs','duplicate_refs','stale','future'):
            candidate=copy.deepcopy(new)
            if change=='conversion':candidate['profiles'][0]['conversion']['versionId']='different'
            if change=='rates':candidate['priceReviews'][0]['rates']['input']='0.20'
            if change=='old_refs':candidate['operationalReviews'][0]['evidenceRefs']=old['operationalReviews'][0]['evidenceRefs']
            if change=='duplicate_refs':candidate['operationalReviews'][0]['evidenceRefs']={k:'same' for k in FIELDS}
            if change=='stale':candidate=fixture(5,'new/')
            if change=='future':candidate=fixture(-1,'new/')
            with self.subTest(change=change),self.assertRaises(ValueError):check_renewal(old,candidate,NOW)
if __name__=='__main__':unittest.main()
