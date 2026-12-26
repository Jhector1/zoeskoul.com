#!/usr/bin/env python3
"""Operator-owned verification, status and manual renewal. No ledger or Stripe writes.
Only an operator-sealed profile can opt into automated verification.
"""
import base64
import http.client
import urllib.parse
import ssl
import signal
import email.utils
import re
import argparse
import copy
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

ROOT = Path('/opt/zoeskoul/secrets')
REGISTRY = ROOT / 'zoebuild-billing-approval/current.json'
EVIDENCE = ROOT / 'zoebuild-v1-release/billing-evidence'
MAX_BYTES = 65536
FIELDS = ('providerAccountRegion','creditConversionEconomics','verifiedFundingAndReversals','uncertainChargeReconciliation','generationAndEditRouteEnforcement','billingOperationsAndAudit')
UTC = dt.timezone.utc
WEEK = dt.timedelta(days=7)
WARN = dt.timedelta(days=3)


def need(ok, code):
    if not ok:
        raise ValueError(code)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def protected_dir(path):
    s = path.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022, 'UNPROTECTED_DIRECTORY')


def read_protected(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        s = os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022 and 0 < s.st_size <= MAX_BYTES, 'UNPROTECTED_FILE')
        raw = f.read(MAX_BYTES + 1)
        need(len(raw) == s.st_size, 'FILE_CHANGED')
        return raw, (stat.S_IMODE(s.st_mode), s.st_gid)


def parts(doc):
    need(isinstance(doc, dict) and set(doc) == {'schemaVersion','profiles','priceReviews','operationalReviews'} and doc['schemaVersion'] == 1, 'REGISTRY_SHAPE')
    for key in ('profiles','priceReviews','operationalReviews'):
        need(isinstance(doc[key], list) and len(doc[key]) == 1 and isinstance(doc[key][0], dict), 'REGISTRY_CARDINALITY')
    return doc['profiles'][0]['evidence'], doc['priceReviews'][0], doc['operationalReviews'][0]


def date(text):
    need(isinstance(text, str) and text.endswith('Z'), 'TIMESTAMP_FORMAT')
    return dt.datetime.fromisoformat(text[:-1] + '+00:00')


def dates(doc):
    a,b,c = parts(doc)
    return [date(a['verifiedAt']),date(b['observedAt']),date(c['reviewedAt'])]


def models(doc):
    if doc.get('schemaVersion') == 1:
        return {'legacy':doc}
    need(doc.get('schemaVersion') == 2 and set(doc) == {'schemaVersion','models','routes'}, 'REGISTRY_SHAPE')
    need(isinstance(doc['models'],dict) and 1 <= len(doc['models']) <= 16, 'REGISTRY_CARDINALITY')
    need(all(re.fullmatch(r'(openai|deepseek)/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}',key) for key in doc['models']),'MODEL_KEY')
    return {key:dict(entry,schemaVersion=1) if isinstance(entry,dict) and 'schemaVersion' not in entry else {}
            for key,entry in doc['models'].items()}


def status(doc, now):
    rows=[model_status(m,now) for m in models(doc).values()]
    deadlines=[row['expiresAt'] for row in rows if row['expiresAt']]
    return {'expiresAt':min(deadlines,default=None),'operationsReviewDue':any(row['operationsReviewDue'] for row in rows),
            'state':max((r['state'] for r in rows),key=('current','renewal_due','expired','blocked').index),'models':rows}


def model_status(doc, now):
    times=dates(doc)
    need(all(t<=now for t in times),'FUTURE_REVIEW')
    ops=parts(doc)[2]
    v=ops.get('verification')
    deadlines=[date(p['effectiveUntil']) for p in doc['profiles'][0].get('pricingCatalog',[]) if p.get('effectiveUntil')]
    deadline=min(deadlines,default=None)
    review_due=times[2]+WEEK<=now
    state='blocked'
    due=end=None
    if v:
        need(v['approvalSha256']==approval_digest(doc),'INVALID_APPROVAL')
        success=v.get('lastSuccess')
        if success:
            need(success['approvalSha256']==v['approvalSha256'] and success['verifierId']==VERIFIER and
                 date(success['observedAt'])<=date(v['attemptedAt'])<=now,'INVALID_OBSERVATION')
    if deadline and deadline<=now:
        state='expired'
    elif v and (REGISTRY.parent/('blocked-'+v['approvalSha256'])).exists():
        state='blocked'
    elif v and v['lastSuccess'] and v['outcome'] in ('verified','unavailable'):
        last=date(v['lastSuccess']['observedAt'])
        interval=dt.timedelta(hours=v['policy'].get('intervalHours',24))
        due=date(v['attemptedAt'])+interval
        end=last+dt.timedelta(hours=v['policy']['maxUnverifiedHours'])
        if now<end:
            state='renewal_due' if (v['outcome']!='verified' or times[2]+WEEK-now<=WARN or now>=last+interval*0.8 or
                  (deadline and deadline-now<=WARN)) else 'current'
    return dict(state=state,pricingVersion=ops.get('pricingVersionId'),outcome=v['outcome'] if v else 'unconfigured',
                operationsReviewDue=review_due,expiresAt=stamp(deadline) if deadline else None,
                nextCheck=stamp(due) if due else None,continuityEnd=stamp(end) if end else None)


def check_renewal(old, new, now):
    old_times, new_times = dates(old), dates(new)
    need(all(a < b <= now and now-b < WARN for a,b in zip(old_times,new_times)), 'FRESH_REVIEW_REQUIRED')
    old_model,old_price,old_ops = parts(old)
    model,price,ops = parts(new)
    old_refs,new_refs = old_ops['evidenceRefs'],ops['evidenceRefs']
    need(set(old_refs)==set(new_refs)==set(FIELDS) and len(set(new_refs.values()))==len(FIELDS) and not set(new_refs.values()) & set(old_refs.values()), 'NEW_DISTINCT_EVIDENCE_REQUIRED')
    before,after = copy.deepcopy(old),copy.deepcopy(new)
    for doc in (before,after):
        e,p,o=parts(doc)
        for item,keys in ((e,('verifiedAt','verifierId')),(p,('observedAt',)),(o,('reviewedAt','reviewerId','evidenceRefs'))):
            for key in keys:
                del item[key]
    need(before == after, 'IMMUTABLE_TERMS_CHANGED')
    return ops


def renewal_reviews(old,new,now):
    need(old.get('schemaVersion') == new.get('schemaVersion') and old.get('routes') == new.get('routes'), 'IMMUTABLE_TERMS_CHANGED')
    before,after=models(old),models(new)
    need(set(before)==set(after),'IMMUTABLE_TERMS_CHANGED')
    reviews={key:check_renewal(before[key],after[key],now) for key in before}
    refs=[ref for ops in reviews.values() for ref in ops['evidenceRefs'].values()]
    prior={ref for model in before.values() for ref in parts(model)[2]['evidenceRefs'].values()}
    need(len(set(refs))==len(refs) and not prior.intersection(refs),'NEW_DISTINCT_EVIDENCE_REQUIRED')
    return reviews


def verify_evidence(ops, model_key):
    protected_dir(EVIDENCE)
    pins={}
    for key,ref in ops['evidenceRefs'].items():
        need(isinstance(ref,str) and ref.startswith('file:'), 'EVIDENCE_REFERENCE')
        p=Path(ref[5:])
        need(p.is_absolute() and p.resolve()==p and p.parent.parent==EVIDENCE and p.name==key+'.json', 'EVIDENCE_SCOPE')
        protected_dir(p.parent)
        raw,_=read_protected(p)
        pins[key]=sha(raw)
        evidence=json.loads(raw)
        approval='APPROVE REVIEWED METERED V1 RENEWAL'
        if model_key!='legacy':
            approval='APPROVE REVIEWED METERED V2 RENEWAL'
            need(evidence.get('modelKey')==model_key and evidence.get('pricingVersionId')==ops['pricingVersionId'],'EVIDENCE_SCOPE')
        need(evidence.get('reviewerId')==ops['reviewerId'] and evidence.get('reviewedAt')==ops['reviewedAt'] and evidence.get('operatorApproval')==approval and isinstance(evidence.get('evidence'),dict) and bool(evidence['evidence']), 'EVIDENCE_ATTESTATION')
    return pins


def runtime_validate(raw,observations=None,image=None):
    # During initial enrollment the running release may predate this format.
    # A previously pulled, verified main image can validate offline without mounts.
    command=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
    if image:
        need(re.fullmatch(r'ghcr.io/[a-z0-9._-]+/zoeskoul-zoebuild@sha256:[a-f0-9]{64}',image),'IMAGE_DIGEST')
        command+=['run','--rm','-i','--pull=never','--network=none','--read-only','--cap-drop=ALL',
                  '--security-opt=no-new-privileges','--tmpfs','/tmp:rw,nosuid,nodev,size=64m','--entrypoint=node',image]
    else:
        command+=['exec','-i','zoebuild-web-zoebuild-1','node']
    command+=['/app/apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs']
    if observations is not None:
        command+=['--observations',*observations]
    result=subprocess.run(command,input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=40,check=False)
    need(result.returncode==0 and result.stdout.strip()==b'BILLING_APPROVAL_CANDIDATE=PASS','RUNTIME_VALIDATOR_FAILED')


def write_atomic(path, raw, mode, gid=0):
    fd,tmp=tempfile.mkstemp(prefix='.approval-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchown(f.fileno(),0,gid)
            os.fchmod(f.fileno(),mode)
            f.write(raw); f.flush(); os.fsync(f.fileno())
        os.replace(tmp,path)
        d=os.open(path.parent,os.O_DIRECTORY | os.O_NOFOLLOW)
        try: os.fsync(d)
        finally: os.close(d)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)


# A verifier may only update observations on a previously sealed approval.
VERIFIER='zoebuild-provider-check-v1'
HOSTS={'openai':('developers.openai.com','platform.openai.com','api.openai.com'),
       'deepseek':('api.deepseek.com','api-docs.deepseek.com')}
MAX_DOCUMENT=1024*1024


def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()


def strict_json(raw):
    def unique(items):
        need(len(items)==len(dict(items)),'DUPLICATE_FIELD')
        return dict(items)
    def invalid(_):
        raise ValueError('INVALID_NUMBER')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique, parse_float=invalid, parse_constant=invalid)


def approval_digest(entry):
    _,review,ops=parts(entry)
    operations=dict(ops)
    policy=operations.pop('verification')['policy']
    return sha(canonical(dict(profile=entry['profiles'][0],review=review,operations=operations,policy=policy)))


def provider_terms(entry):
    _,review,ops=parts(entry)
    profile=entry['profiles'][0]
    price=profile['pricingCatalog'][0]
    provider=price['provider']
    need(provider in HOSTS,'PROVIDER')
    rates=review['rates']
    need({r['category']:r['usdPerMillionTokens'] for r in price['rates']}==rates,'RATE_MISMATCH')
    terms=dict(provider=provider,model=price['model'],currency='USD',billingUnit='million_tokens',
               input=rates['input'],cached_input=rates['cached_input'],cache_write=rates['cache_write'],output=rates['output'],
               reasoning='included_in_output',longContextStartsAboveInputTokens=review['longContextStartsAboveInputTokens'],
               contextTokens=ops['verification']['policy']['contextTokens'],maximumOutputTokens=review['maximumModelOutputTokens'],
               processingTier=ops['processingTier'],region=ops['regionScope'],endpoint=ops['processingEndpoint'],
               additionalBillableFeatures=[],effectiveUntil=price.get('effectiveUntil'))
    if provider=='openai':
        terms.update(cacheWriteDuration='30m',inputAccounting='responses/input_tokens',outputLimit='max_output_tokens')
    else:
        terms.update(cacheWriteDuration='none',inputAccounting='prompt_cache_hit_tokens+prompt_cache_miss_tokens',
                     maximumBilledInputTokens=profile['evidence']['providerEnforcedInputLimit'],outputLimit='max_tokens')
    return terms


class Unavailable(Exception):
    pass


def fetch_document(url,provider):
    # Direct TLS only, no proxy, userinfo, credentials, arbitrary hosts or redirects.
    need(isinstance(url,str) and re.fullmatch(r'https://[a-z.-]+/[a-zA-Z0-9_./-]{1,400}',url)
         and '..' not in url and provider in HOSTS,'SOURCE_URL')
    parsed=urllib.parse.urlsplit(url)
    need(parsed.hostname in HOSTS[provider],'SOURCE_HOST')
    return request_document(parsed)


def bounded_fetch(url,provider):
    def deadline(*_):
        raise Unavailable()
    previous=signal.signal(signal.SIGALRM,deadline)
    signal.alarm(8)
    try:
        return fetch_document(url,provider)
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM,previous)


def request_document(parsed):
    connection=http.client.HTTPSConnection(parsed.hostname,timeout=6,context=ssl.create_default_context())
    try:
        connection.request('GET',parsed.path,headers={'Cache-Control':'no-cache','Accept-Encoding':'identity','User-Agent':VERIFIER})
        response=connection.getresponse()
        if response.status in (408,429) or 500<=response.status<600:
            raise Unavailable()
        need(response.status==200 and response.getheader('Content-Encoding','identity')=='identity','SOURCE_RESPONSE')
        need(response.getheader('Age','0')=='0','CACHED_RESPONSE')
        stamp=email.utils.parsedate_to_datetime(response.getheader('Date',''))
        need(abs((dt.datetime.now(UTC)-stamp).total_seconds())<300,'SOURCE_CLOCK')
        kind=response.getheader('Content-Type','').split(';')[0].strip().lower()
        raw=response.read(MAX_DOCUMENT+1)
        need(0<len(raw)<=MAX_DOCUMENT,'SOURCE_SIZE')
        return kind,raw
    except ssl.SSLCertVerificationError as exc:
        raise ValueError('SOURCE_CERTIFICATE') from exc
    except (OSError,http.client.HTTPException) as exc:
        raise Unavailable() from exc
    finally:
        connection.close()


def parse_document(kind,raw,expected,bindings,now):
    if kind=='application/json' and bindings is None:
        data=strict_json(raw)
        need(isinstance(data,dict) and set(data)=={'asOf','terms'} and isinstance(data['terms'],dict),'SOURCE_SCHEMA')
        need(dt.timedelta()<=now-date(data['asOf'])<=dt.timedelta(hours=24),'SOURCE_STALE')
        need(set(data['terms'])==set(expected),'SOURCE_COVERAGE')
        return canonical(data['terms'])==canonical(expected)
    # Reviewed, document-specific literal boundaries. Each economic value must
    # actually be present verbatim in one disjoint slot. No heuristic scraping.
    need(kind in ('text/plain','text/html','text/markdown') and isinstance(bindings,dict),'SOURCE_FORMAT')
    need(set(bindings)=={'documentSha256','fields'} and set(bindings['fields'])==set(expected),'SOURCE_COVERAGE')
    text=raw.decode('utf-8',errors='strict')
    slots=[]
    for field,value in expected.items():
        item=bindings['fields'][field]
        need(set(item) in ({'before','after'},{'before','after','literal','normalized'}),'SOURCE_SELECTOR')
        left,right=item['before'],item['after']
        need(isinstance(left,str) and isinstance(right,str) and 8<=len(left)<=500 and 1<=len(right)<=500 and text.count(left)==1,'SOURCE_ANCHOR')
        start=text.index(left)+len(left)
        end=text.index(right,start)
        need(0<end-start<=500,'SOURCE_SLOT')
        wanted=value if isinstance(value,str) else canonical(value).decode()
        if 'literal' in item:
            # Only explicitly reviewed wording for categorical statements.
            # Monetary values, limits, endpoint, identity and dates must match directly.
            need(field in ('reasoning','billingUnit','inputAccounting','outputLimit','cacheWriteDuration',
                           'additionalBillableFeatures','processingTier','region') and
                 canonical(item['normalized'])==canonical(value) and isinstance(item['literal'],str) and
                 item['literal'].strip(),'SOURCE_MAPPING')
            wanted=item['literal']
        observed=text[start:end]
        if type(value) is int and re.fullmatch(r'[1-9][0-9]{0,2}(,[0-9]{3})+',observed):
            observed=observed.replace(',','')
        slots.append((start,end,observed==wanted))
    slots.sort()
    need(all(a[1]<=b[0] for a,b in zip(slots,slots[1:])),'SOURCE_OVERLAP')
    if not all(s[2] for s in slots):
        return False
    # Even a change outside a selected value may add a new charge or exception.
    need(sha(raw)==bindings['documentSha256'],'SOURCE_CONTEXT_CHANGED')
    return True


def inspect_sources(policy,provider,expected,bindings,now,fetch):
    # Prices and limits may be published on separate official pages.
    if not isinstance(bindings,dict) or 'documents' not in bindings:
        kind,raw=fetch(policy['sourceUrl'],provider)
        try:
            matches=parse_document(kind,raw,expected,bindings,dt.datetime.now(UTC) if fetch is bounded_fetch else now)
        except (ValueError,TypeError,KeyError,OverflowError,RecursionError):
            return 'ambiguous',raw
        return ('verified' if matches else 'changed'),raw
    documents=bindings['documents']
    need(set(bindings)=={'documents'} and isinstance(documents,list) and 1<=len(documents)<=4,'SOURCE_COUNT')
    need(documents[0]['url']==policy['sourceUrl'] and len({d['url'] for d in documents})==len(documents),'SOURCE_IDENTITY')
    fields=[key for d in documents for key in d['fields']]
    need(sorted(fields)==sorted(expected),'SOURCE_COVERAGE')
    records=[]
    outcomes=set()
    for doc in documents:
        need(set(doc)=={'url','documentSha256','fields'} and doc['fields'],'SOURCE_BINDINGS')
        try:
            kind,raw=fetch(doc['url'],provider)
            records.append(dict(url=doc['url'],kind=kind,sha256=sha(raw),body=base64.b64encode(raw).decode()))
            subset={key:expected[key] for key in doc['fields']}
            selectors=dict(documentSha256=doc['documentSha256'],fields=doc['fields'])
            if not parse_document(kind,raw,subset,selectors,now):
                outcomes.add('changed')
        except Unavailable:
            outcomes.add('unavailable')
        except (ValueError,TypeError,KeyError,OverflowError,RecursionError):
            outcomes.add('ambiguous')
    outcome=next((s for s in ('changed','ambiguous','unavailable') if s in outcomes),'verified')
    return outcome,canonical(records)


def evidence_pins(entry):
    _,_,ops=parts(entry)
    policy=ops['verification']['policy']
    need(set(policy['controls'])==set(FIELDS) and set(ops['evidenceRefs'])==set(FIELDS),'CONTROL_COVERAGE')
    protected_dir(EVIDENCE)
    bindings=None
    for field in FIELDS:
        ref=ops['evidenceRefs'][field]
        need(isinstance(ref,str) and ref.startswith('file:'),'EVIDENCE_REFERENCE')
        path=Path(ref[5:])
        need(path.is_absolute() and path.resolve()==path and path.parent.parent==EVIDENCE and path.name==field+'.json','EVIDENCE_SCOPE')
        protected_dir(path.parent)
        raw,_=read_protected(path)
        pin=policy['controls'][field]
        need(sha(raw)==pin['evidenceSha256'],'EVIDENCE_CHANGED')
        record=strict_json(raw)
        payload=record.get('evidence')
        need(isinstance(payload,dict) and any(value not in (None,'',{},[]) for value in payload.values()) and isinstance(record.get('reviewerId'),str)
             and record['reviewerId'].strip() and date(record['reviewedAt'])<=dt.datetime.now(UTC)
             and record.get('operatorApproval') in ('APPROVE REVIEWED METERED V1 RENEWAL',
                 'APPROVE REVIEWED METERED V2 RENEWAL','APPROVE REVIEWED METERED CONTROL'),'EVIDENCE_INCOMPLETE')
        if record['operatorApproval']=='APPROVE REVIEWED METERED CONTROL':
            need(record.get('scopeSha256')==pin['scopeSha256'] and record.get('category')==field,'CONTROL_SCOPE')
        if record['operatorApproval']!='APPROVE REVIEWED METERED V1 RENEWAL':
            need(record.get('modelKey')==ops['provider']+'/'+ops['model'] and
                 record.get('pricingVersionId')==ops['pricingVersionId'],'EVIDENCE_MODEL')
        else:
            need(ops['provider']=='openai' and ops['model']=='gpt-6-luna','EVIDENCE_MODEL')
        if field=='billingOperationsAndAudit':
            bindings=payload.get('providerDocument')
    return bindings


def stamp(now):
    return now.isoformat(timespec='milliseconds').replace('+00:00','Z')


def observe(entry,now,fetch=bounded_fetch,check=evidence_pins):
    _,_,ops=parts(entry)
    v=ops['verification']
    policy=v['policy']
    need(policy['verifierId']==VERIFIER and v['approvalSha256']==approval_digest(entry),'UNAUTHORIZED_VERIFIER')
    need(v['outcome'] in ('verified','pending','unavailable'),'REVIEW_REQUIRED')
    at=stamp(now)
    need(v['attemptedAt'] is None or date(v['attemptedAt'])<now,'NON_MONOTONE_CHECK')
    result=dict(v,attemptedAt=at)
    raw=None
    try:
        bindings=check(entry)
        expected=provider_terms(entry)
    except (ValueError,TypeError,KeyError,OSError,AttributeError,RecursionError):
        return dict(result,outcome='controls_changed'),raw
    try:
        outcome,raw=inspect_sources(policy,ops['provider'],expected,bindings,now,fetch)
        if fetch is bounded_fetch:
            now=dt.datetime.now(UTC)
            at=result['attemptedAt']=stamp(now)
        if outcome=='unavailable':
            raise Unavailable()
        if outcome!='verified':
            return dict(result,outcome=outcome),raw
        success=dict(observedAt=at,sourceSha256=sha(raw),verifierId=VERIFIER,approvalSha256=v['approvalSha256'])
        return dict(result,outcome='verified',lastSuccess=success,degradedSince=None),raw
    except Unavailable:
        # Keep the first failure. Repeated outages cannot mint another window.
        return dict(result,outcome='unavailable',degradedSince=v['degradedSince'] or at),raw
    except (ValueError,TypeError,KeyError,OverflowError,RecursionError):
        return dict(result,outcome='ambiguous'),raw


def verify_due(entry,now):
    v=parts(entry)[2].get('verification')
    if not v or v['outcome'] not in ('pending','verified','unavailable'):
        return False
    price=entry['profiles'][0]['pricingCatalog'][0]
    if date(price['effectiveFrom'])>now or (price.get('effectiveUntil') and date(price['effectiveUntil'])<=now):
        return False
    if not v['attemptedAt']:
        return True
    return now>=date(v['attemptedAt'])+dt.timedelta(hours=v['policy'].get('intervalHours',24))


def enrollment(original,proposal):
    # A human can enroll one model or replace individual control records.
    # Never take a success timestamp, a route or economic revision from this path.
    need(original.get('schemaVersion')==proposal.get('schemaVersion') and
         original.get('routes')==proposal.get('routes'),'ROUTE_CHANGED')
    before,after=models(original),models(proposal)
    need(all(before.values()) and all(after.values()),'REGISTRY_SHAPE')
    need(set(before)==set(after),'MODEL_CHANGED')
    selected=set()
    for key,entry in after.items():
        old=before[key]
        if canonical(entry)==canonical(old):
            continue
        selected.add(key)
        a,b=parts(old)[2],parts(entry)[2]
        v=b['verification']
        need(v['outcome']=='pending' and all(v[field] is None for field in ('attemptedAt','lastSuccess','degradedSince'))
             and approval_digest(entry)==v['approvalSha256'],'PENDING_REQUIRED')
        need(v['approvalSha256']!=a.get('verification',{}).get('approvalSha256'),'NEW_APPROVAL_REQUIRED')
        previous=a.get('verification',{}).get('policy')
        if previous:
            triggers={
                'providerAccountRegion':('accountKeySha256','contextTokens'),
                'generationAndEditRouteEnforcement':('authorizedOperations',),
                'billingOperationsAndAudit':('sourceUrl','verifierId','intervalHours','maxUnverifiedHours','exposureUsdNano'),
            }
            for field,keys in triggers.items():
                if any(previous.get(k)!=v['policy'].get(k) for k in keys):
                    need(previous['controls'][field]['evidenceSha256']!=v['policy']['controls'][field]['evidenceSha256'] and
                         b['evidenceRefs'][field]!=a['evidenceRefs'][field],'NEW_CONTROL_EVIDENCE_REQUIRED')
        for field in FIELDS:
            pin=v['policy']['controls'][field]
            prior=a.get('verification',{}).get('policy',{}).get('controls',{}).get(field)
            if prior and pin['scopeSha256']!=prior['scopeSha256']:
                need(pin['evidenceSha256']!=prior['evidenceSha256'] and
                     b['evidenceRefs'][field]!=a['evidenceRefs'][field],'NEW_CONTROL_EVIDENCE_REQUIRED')
        def fixed(doc):
            result=copy.deepcopy(doc)
            for name in ('verification','reviewedAt','reviewerId','evidenceRefs'):
                parts(result)[2].pop(name,None)
            return canonical(result)
        need(fixed(old)==fixed(entry),'IMMUTABLE_TERMS_CHANGED')
    need(selected,'NO_CHANGE')
    return selected


def verify_current(raw,mode,gid,now,publish,validate,fetch=bounded_fetch,check=evidence_pins,proposal=None):
    original=strict_json(raw)
    selected=enrollment(original,proposal) if proposal is not None else None
    updated=copy.deepcopy(proposal if selected else original)
    evidence={}
    findings={}
    for key,entry in models(updated).items():
        if selected and key not in selected:
            continue
        try:
            ops=parts(entry)[2]
            v=ops.get('verification')
            if v:
                need(re.fullmatch(r'[0-9a-f]{64}',v['approvalSha256']),'INVALID_APPROVAL')
            if v and (REGISTRY.parent/('blocked-'+v['approvalSha256'])).exists():
                findings[key]='blocked'
                continue
            if not verify_due(entry,now):
                findings[key]=model_status(entry,now)['state'] if not v else v['outcome']
                if any(p.get('effectiveUntil') and date(p['effectiveUntil'])<=now for p in entry['profiles'][0]['pricingCatalog']):
                    findings[key]='expired'
                continue
            result,source=observe(entry,now,fetch,check)
        except (KeyError,ValueError,TypeError,IndexError,OverflowError,AttributeError):
            findings[key]='invalid'
            continue
        ops['verification']=result
        findings[key]=result['outcome']
        affected=v
        if selected:
            affected=parts(models(original)[key])[2].get('verification') if result['outcome']=='changed' else None
        if publish and affected and result['outcome'] in ('changed','controls_changed','ambiguous'):
            # Denial only. If validation, archive or publication fails, the
            # existing approval must not keep granting spend on a known change.
            need(re.fullmatch(r'[0-9a-f]{64}',affected['approvalSha256']),'INVALID_APPROVAL')
            write_atomic(REGISTRY.parent/('blocked-'+affected['approvalSha256']),canonical({'at':stamp(now),'outcome':result['outcome']}),0o644)
        evidence[key]=source
    if selected:
        need(set(evidence)==selected and all(findings[k]=='verified' for k in selected),'ENROLLMENT_NOT_VERIFIED')
    if not evidence:
        return findings
    candidate=canonical(updated)
    need(len(candidate)<=MAX_BYTES,'SIZE')
    before,after=sha(raw),sha(candidate)
    successes=[parts(entry)[2]['verification']['approvalSha256'] for key,entry in models(updated).items()
               if key in evidence and findings[key]=='verified']
    validate(candidate,successes)
    if not publish:
        return findings
    protected_dir(EVIDENCE)
    archive=Path(tempfile.mkdtemp(prefix='verification-',dir=EVIDENCE))
    write_atomic(archive/'previous-registry.json',raw,0o600)
    write_atomic(archive/'accepted-registry.json',candidate,0o600)
    for key,source in evidence.items():
        if source is not None:
            write_atomic(archive/(sha(key.encode())+'.source'),source,0o600)
    write_atomic(archive/'audit.json',canonical(dict(verifierId=VERIFIER,uid=os.geteuid(),at=stamp(now),
        before=before,after=after,outcomes=findings,sources={k:sha(s) for k,s in evidence.items() if s is not None})),0o600)
    directory_fd=os.open(EVIDENCE,os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(directory_fd)
    finally: os.close(directory_fd)
    for key,entry in models(updated).items():
        if key in evidence and findings[key]=='verified':
            check(entry)
            need(not (REGISTRY.parent/('blocked-'+parts(entry)[2]['verification']['approvalSha256'])).exists(),'REVOKED')
    need(sha(read_protected(archive/'accepted-registry.json')[0])==after and
         sha(read_protected(archive/'previous-registry.json')[0])==before and
         read_protected(REGISTRY)==(raw,(mode,gid)),'CONCURRENT_CHANGE')
    write_atomic(REGISTRY,candidate,mode,gid)
    need(sha(read_protected(REGISTRY)[0])==after,'PUBLICATION_MISMATCH')
    return findings


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    subs=parser.add_subparsers(dest='action',required=True)
    subs.add_parser('status')
    auto=subs.add_parser('verify')
    auto.add_argument('--publish',action='store_true',help='publish only due machine observations for preauthorized profiles')
    digest=subs.add_parser('digest')
    digest.add_argument('--candidate',type=Path,required=True)
    enroll=subs.add_parser('enroll')
    enroll.add_argument('--validator-image',help='Already verified and locally present main image by digest')
    enroll.add_argument('--candidate',type=Path,required=True)
    enroll.add_argument('--current-sha256',required=True)
    enroll.add_argument('--candidate-sha256',required=True)
    enroll.add_argument('--confirm-reviewed',action='store_true')
    renew=subs.add_parser('renew')
    renew.add_argument('--candidate',type=Path,required=True)
    renew.add_argument('--current-sha256',required=True)
    renew.add_argument('--candidate-sha256',required=True)
    renew.add_argument('--confirm-reviewed',action='store_true',help='actually publish; otherwise verify only')
    args=parser.parse_args()
    need(os.geteuid()==0,'ROOT_REQUIRED')
    protected_dir(REGISTRY.parent)
    now=dt.datetime.now(UTC)
    if args.action=='digest':
        protected_dir(args.candidate.parent)
        doc=strict_json(read_protected(args.candidate)[0])
        for entry in models(doc).values():
            ops=parts(entry)[2]
            if 'verification' in ops:
                print(ops['pricingVersionId'],approval_digest(entry))
        return 0
    if args.action=='status':
        raw,_=read_protected(REGISTRY)
        result=status(strict_json(raw),now)
        print('BILLING_APPROVAL_STATUS='+json.dumps({**result,'sha256':sha(raw)},sort_keys=True))
        # Do not claim current dates establish current operational readiness.
        return {'current':0,'renewal_due':2,'expired':3,'blocked':4}[result['state']]
    lock=os.open(REGISTRY.parent/'.renew.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(lock);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_mode & 0o077==0,'LOCK_IDENTITY')
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        raw,(mode,gid)=read_protected(REGISTRY)
        if args.action=='verify':
            outcomes=verify_current(raw,mode,gid,now,args.publish,runtime_validate)
            print('BILLING_VERIFICATION='+json.dumps(dict(outcomes=outcomes,publish=args.publish),sort_keys=True))
            return 0 if all(v=='verified' for v in outcomes.values()) else 2
        protected_dir(args.candidate.parent)
        next_raw,_=read_protected(args.candidate)
        need(sha(raw)==args.current_sha256 and sha(next_raw)==args.candidate_sha256,'REVIEWED_DIGEST_MISMATCH')
        if args.action=='enroll':
            def validate(data,successes):
                runtime_validate(data,successes,args.validator_image)
                need(read_protected(args.candidate)[0]==next_raw,'CONCURRENT_CHANGE')
            outcomes=verify_current(raw,mode,gid,now,args.confirm_reviewed,validate,proposal=strict_json(next_raw))
            print('BILLING_ENROLLMENT='+json.dumps(dict(outcomes=outcomes,publish=args.confirm_reviewed),sort_keys=True))
            return 0
        reviews=renewal_reviews(strict_json(raw),strict_json(next_raw),now)
        def verify_all():
            return {key:verify_evidence(ops,key) for key,ops in reviews.items()}
        manual_pins=verify_all()
        runtime_validate(next_raw)
        need(read_protected(REGISTRY)[0]==raw and read_protected(args.candidate)[0]==next_raw,'CONCURRENT_CHANGE')
        need(verify_all()==manual_pins,'EVIDENCE_CHANGED')
        if not args.confirm_reviewed:
            print('BILLING_APPROVAL_RENEWAL_PREFLIGHT=PASS REGISTRY_MUTATED=NO')
            return 0
        protected_dir(EVIDENCE)
        backup=Path(tempfile.mkdtemp(prefix='registry-backup-',dir=EVIDENCE))
        write_atomic(backup/'previous-registry.json',raw,0o600)
        write_atomic(backup/'accepted-registry.json',next_raw,0o600)
        need(read_protected(REGISTRY)[0]==raw,'CONCURRENT_CHANGE')
        write_atomic(REGISTRY,next_raw,mode,gid)
        print('BILLING_APPROVAL_RENEWED=PASS backup='+str(backup))
        return 0
    finally: os.close(lock)


if __name__=='__main__':
    try: raise SystemExit(main())
    except Exception as exc:
        # Never emit arbitrary candidate contents or subprocess stderr.
        print('BILLING_APPROVAL_BLOCKED='+type(exc).__name__)
        raise SystemExit(4)
