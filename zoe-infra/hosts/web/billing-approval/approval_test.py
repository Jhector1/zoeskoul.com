import approval as a
import tempfile
from pathlib import Path
from unittest.mock import patch, Mock
import copy
import datetime as dt
import unittest
from approval import check_renewal, renewal_reviews, status, FIELDS, UTC

NOW=dt.datetime(2026,12,19,12,tzinfo=UTC)
def at(days): return (NOW-dt.timedelta(days=days)).isoformat().replace('+00:00','Z')
def fixture(days, prefix):
    return {'schemaVersion':1,'profiles':[{'conversion':{'versionId':'immutable'},'evidence':{'verifiedAt':at(days),'verifierId':'operator'}}], 'priceReviews':[{'observedAt':at(days),'rates':{'input':'0.10'}}], 'operationalReviews':[{'reviewedAt':at(days),'reviewerId':'operator','evidenceRefs':{k:prefix+k for k in FIELDS}}]}
class ApprovalTests(unittest.TestCase):
    def test_old_dates_are_not_contractual_expiry(self):
        doc=fixture(50,'old/')
        result=status(doc,NOW)
        self.assertEqual(result['state'],'blocked')  # no continuity policy
        self.assertIsNone(result['expiresAt'])
        self.assertTrue(result['operationsReviewDue'])
        with self.assertRaises(ValueError): status(fixture(-1,'a/'),NOW)
    def test_multi_model_renewal(self):
        def bundle(days,label):
            models={key:fixture(days,key+label) for key in ('openai/example','deepseek/unit')}
            for entry in models.values():
                del entry['schemaVersion']
            return {'schemaVersion':2,'routes':{'freeEdit':'deepseek/unit'},'models':models}
        old,new=bundle(8,'a/'),bundle(0,'b/')
        self.assertEqual(len(renewal_reviews(old,new,NOW)),2)
        self.assertEqual(status(new,NOW)['state'],'blocked')
        new['models']['deepseek/unit']['profiles'][0]['pricingCatalog']=[{'effectiveUntil':at(0)}]
        self.assertEqual(status(new,NOW)['models'][1]['state'],'expired')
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


# Synthetic terms and provider responses only. Tests cannot contact a provider.
def entry(provider='openai'):
    doc=fixture(12,'unit/')
    profile=doc['profiles'][0]
    rates=dict(input='0.10',output='0.50',cached_input='0.01',cache_write='0' if provider=='deepseek' else '0.125')
    profile['pricingCatalog']=[dict(provider=provider,model='unit',effectiveFrom=at(14),
                                     rates=[dict(category=k,usdPerMillionTokens=v) for k,v in rates.items()])]
    profile['evidence']['providerEnforcedInputLimit']=10000
    _,review,ops=a.parts(doc)
    review.update(rates=rates,longContextStartsAboveInputTokens=20000,maximumModelOutputTokens=4096)
    ops.update(provider=provider,model='unit',pricingVersionId='test-price',processingTier='default',
               processingEndpoint='https://api.'+provider+'.com',regionScope='global')
    controls={k:dict(scopeSha256='a'*64,evidenceSha256='b'*64) for k in FIELDS}
    policy=dict(verifierId=a.VERIFIER,sourceUrl=ops['processingEndpoint']+'/unit',contextTokens=30000,
                maxUnverifiedHours=72,exposureUsdNano='10000',controls=controls)
    ops['verification']=dict(policy=policy,outcome='pending',lastSuccess=None,attemptedAt=None,degradedSince=None)
    ops['verification']['approvalSha256']=a.approval_digest(doc)
    return doc


def response(doc,now=NOW,**updates):
    terms=dict(a.provider_terms(doc),**updates)
    return 'application/json',a.canonical(dict(asOf=a.stamp(now),terms=terms))


def verify(doc,now=NOW,**updates):
    return a.observe(doc,now,lambda *_:response(doc,now,**updates),lambda _:None)[0]


class ObservationTests(unittest.TestCase):
    def test_unchanged_terms_both_adapters_and_schedule(self):
        for provider in ('deepseek','openai'):
            doc=entry(provider)
            old=copy.deepcopy(doc)
            ops=a.parts(doc)[2]
            ops['verification']=verify(doc)
            self.assertEqual(ops['verification']['outcome'],'verified')
            self.assertEqual(ops['verification']['lastSuccess']['sourceSha256'],a.sha(response(doc)[1]))
            self.assertFalse(a.verify_due(doc,NOW+dt.timedelta(hours=23)))
            self.assertTrue(a.verify_due(doc,NOW+dt.timedelta(days=1)))
            self.assertEqual(status(doc,NOW)['state'],'renewal_due')
            self.assertEqual(a.approval_digest(doc),a.approval_digest(old))
            self.assertEqual(ops['reviewedAt'],at(12))
            self.assertEqual(doc['profiles'],old['profiles'])
            self.assertEqual(doc['priceReviews'],old['priceReviews'])

    def test_outage_does_not_move_hard_deadline_or_reset_budget(self):
        doc=entry()
        ops=a.parts(doc)[2]
        ops['verification']=verify(doc)
        for hours in (24,48,72):
            now=NOW+dt.timedelta(hours=hours)
            v,_=a.observe(doc,now,Mock(side_effect=a.Unavailable),lambda _:None)
            ops['verification']=v
            self.assertEqual(v['outcome'],'unavailable')
            self.assertEqual(v['degradedSince'],a.stamp(NOW+dt.timedelta(days=1)))
            self.assertEqual(status(doc,now)['state'],'blocked' if hours==72 else 'renewal_due')
        self.assertEqual(verify(doc,NOW+dt.timedelta(hours=73))['outcome'],'verified')

    def test_changed_terms_cannot_self_heal(self):
        doc=entry()
        for key in a.provider_terms(doc):
            result=verify(doc,**{key:'changed'})
            self.assertEqual(result['outcome'],'changed',key)
            self.assertIsNone(result['lastSuccess'])
        a.parts(doc)[2]['verification']=result
        self.assertFalse(a.verify_due(doc,NOW+dt.timedelta(days=5)))
        with self.assertRaises(ValueError):verify(doc,NOW+dt.timedelta(days=5))

    def test_source_ambiguity_and_unreviewed_host(self):
        doc=entry()
        for raw in (b'{}',b'{"x":1,"x":2}',b'not json',response(doc,NOW-dt.timedelta(days=2))[1],
                    response(doc)[1].replace(b'"input":"0.10",',b'')):
            result,_=a.observe(doc,NOW,lambda *_:('application/json',raw),lambda _:None)
            self.assertEqual(result['outcome'],'ambiguous')
        with self.assertRaises(ValueError):a.fetch_document('https://example.invalid/unit','deepseek')

    def test_pinned_page_requires_all_independent_values_and_context(self):
        terms=a.provider_terms(entry())
        anchors={k:dict(before='document.'+k+'=',after='|') for k in terms}
        text=''.join(anchors[k]['before']+(v if isinstance(v,str) else a.canonical(v).decode())+'|' for k,v in terms.items())
        raw=text.encode()
        bindings=dict(documentSha256=a.sha(raw),fields=anchors)
        self.assertTrue(a.parse_document('text/plain',raw,terms,bindings,NOW))
        self.assertFalse(a.parse_document('text/plain',raw.replace(b'0.10',b'0.90'),terms,bindings,NOW))
        with self.assertRaises(ValueError):a.parse_document('text/plain',raw+b'new charge',terms,bindings,NOW)
        del anchors['region']
        with self.assertRaises(ValueError):a.parse_document('text/plain',raw,terms,bindings,NOW)

    def test_multiple_documents_preserve_known_changes_during_partial_outage(self):
        doc=entry()
        v=a.parts(doc)[2]['verification']
        terms=a.provider_terms(doc)
        documents=[]
        bodies={}
        for group in (['input'],[k for k in terms if k!='input']):
            url=v['policy']['sourceUrl']+('' if not documents else '/limits')
            fields={k:dict(before='document.'+k+'=',after='|') for k in group}
            body=''.join(fields[k]['before']+(terms[k] if isinstance(terms[k],str)
                        else a.canonical(terms[k]).decode())+'|' for k in group).encode()
            documents.append(dict(url=url,fields=fields,documentSha256=a.sha(body)))
            bodies[url]=body
        def fetch(url,_):
            if url not in bodies:
                raise a.Unavailable()
            return 'text/plain',bodies[url]
        def check():
            return a.observe(doc,NOW,fetch,lambda _:dict(documents=documents))[0]['outcome']
        self.assertEqual(check(),'verified')
        del bodies[documents[1]['url']]
        self.assertEqual(check(),'unavailable')
        bodies[documents[0]['url']]=b'document.input=0.20|'
        self.assertEqual(check(),'changed')

    def test_material_account_changes_require_new_scoped_evidence(self):
        before=entry()
        proposal=copy.deepcopy(before)
        ops=a.parts(proposal)[2]
        v=ops['verification']
        v['policy']['accountKeySha256']='c'*64
        v['approvalSha256']=a.approval_digest(proposal)
        with self.assertRaisesRegex(ValueError,'NEW_CONTROL_EVIDENCE_REQUIRED'):
            a.enrollment(before,proposal)
        ops['evidenceRefs']['providerAccountRegion']='new/account'
        v['policy']['controls']['providerAccountRegion']['evidenceSha256']='d'*64
        v['approvalSha256']=a.approval_digest(proposal)
        self.assertEqual(a.enrollment(before,proposal),{'legacy'})

    def test_lock_refuses_concurrent_verifier_before_read(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(a,'REGISTRY',Path(tmp)/'synthetic'), \
             patch.object(a,'protected_dir'),patch.object(a.os,'geteuid',return_value=0), \
             patch.object(a,'read_protected') as read,patch('sys.argv',['approval.py','verify']):
            with open(Path(tmp)/'.renew.lock','wb') as lock:
                a.fcntl.flock(lock,a.fcntl.LOCK_EX|a.fcntl.LOCK_NB)
                with patch.object(a.os,'fstat',return_value=Mock(st_uid=0,st_mode=0o100600)):
                    with self.assertRaises(BlockingIOError):a.main()
                read.assert_not_called()

    def test_empty_historical_evidence_cannot_enable_renewal(self):
        doc=entry()
        ops=a.parts(doc)[2]
        raw=a.canonical(dict(reviewerId='old',reviewedAt=at(3),evidence={},operatorApproval='APPROVE REVIEWED METERED V1 RENEWAL'))
        for field in FIELDS:
            ops['evidenceRefs'][field]='file:'+str(a.EVIDENCE/'fixture'/(field+'.json'))
            ops['verification']['policy']['controls'][field]['evidenceSha256']=a.sha(raw)
        ops['verification']['approvalSha256']=a.approval_digest(doc)
        with patch.object(a,'protected_dir'),patch.object(a,'read_protected',return_value=(raw,None)):
            fetch=Mock()
            result,_=a.observe(doc,NOW,fetch)
            self.assertEqual(result['outcome'],'controls_changed')
            fetch.assert_not_called()

    def test_partial_provider_outage(self):
        one,two=entry(),entry('deepseek')
        doc=dict(schemaVersion=2,models={},routes={})
        for key,model in [('openai/unit',one),('deepseek/unit',two)]:
            doc['models'][key]={k:v for k,v in model.items() if k!='schemaVersion'}
        def fetch(_,provider):
            if provider=='openai':raise a.Unavailable()
            return response(two)
        validator=Mock()
        outcomes=a.verify_current(a.canonical(doc),0,0,NOW,False,validator,fetch,lambda _:None)
        self.assertEqual(outcomes,{'openai/unit':'unavailable','deepseek/unit':'verified'})
        self.assertEqual(len(validator.call_args.args[1]),1)

    def test_enrollment_rejects_prerecorded_success_or_changed_economics(self):
        new=entry()
        old=copy.deepcopy(new)
        del a.parts(old)[2]['verification']
        self.assertEqual(a.enrollment(old,new),{'legacy'})
        a.parts(new)[2]['verification']=verify(new)
        with self.assertRaises(ValueError):a.enrollment(old,new)
        old['profiles'][0]['conversion']['versionId']='changed'
        with self.assertRaises(ValueError):a.enrollment(old,entry())

    def test_atomic_archive_recovery_conflict_and_deny_latch(self):
        # Exercise the filesystem protocol in a private fixture directory with
        # a simulated owner. Never touch a real approval file or invoke Docker.
        doc=entry()
        raw=a.canonical(doc)
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'synthetic'
            path.write_bytes(raw)
            def read(p):return p.read_bytes(),(0o600,0)
            def run(validate,**updates):
                return a.verify_current(raw,0o600,0,NOW,True,validate,lambda *_:response(doc,**updates),lambda _:None)
            with patch.object(a,'REGISTRY',path),patch.object(a,'EVIDENCE',Path(tmp)),patch.object(a,'protected_dir'),\
                 patch.object(a,'read_protected',read),patch.object(a.os,'fchown'):
                self.assertEqual(run(Mock()),{'legacy':'verified'})
                self.assertEqual(next(Path(tmp).glob('*/previous-registry.json')).read_bytes(),raw)
                self.assertEqual(next(Path(tmp).glob('*/accepted-registry.json')).read_bytes(),path.read_bytes())
                path.write_bytes(raw)
                with self.assertRaisesRegex(ValueError,'CONCURRENT_CHANGE'):
                    run(lambda *_:path.write_bytes(b'concurrent'))
                self.assertEqual(path.read_bytes(),b'concurrent')
                path.write_bytes(raw)
                with self.assertRaisesRegex(ValueError,'failed'):
                    run(Mock(side_effect=ValueError('failed')),output='20')
                self.assertEqual(path.read_bytes(),raw)
                self.assertEqual(run(Mock()),{'legacy':'blocked'})

if __name__=='__main__':unittest.main()
