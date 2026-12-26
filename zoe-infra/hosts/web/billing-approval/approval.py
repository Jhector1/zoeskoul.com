#!/usr/bin/env python3
"""Operator-side approval expiry report and unchanged-terms renewal.
Never discovers or attests provider pricing, contacts Stripe, or writes a ledger.
A new, independently reviewed candidate and six new protected evidence records
are required; this command never advances a date or invents evidence.
"""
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
    need(all(set(entry)=={'profiles','priceReviews','operationalReviews'} for entry in doc['models'].values()), 'REGISTRY_SHAPE')
    return {key:dict(entry,schemaVersion=1) for key,entry in doc['models'].items()}


def status(doc, now):
    rows=[model_status(m,now) for m in models(doc).values()]
    earliest=min(rows,key=lambda r:r['expiresAt'])
    return {**earliest,'operationsReviewDue':any(row['operationsReviewDue'] for row in rows),
            'state':max((r['state'] for r in rows), key=('current','renewal_due','expired').index)}


def model_status(doc, now):
    times = dates(doc)
    need(all(t <= now for t in times), 'FUTURE_REVIEW')
    deadline = min(times[:2]) + WEEK
    for price in doc['profiles'][0].get('pricingCatalog',[]):
        if 'effectiveUntil' in price:
            deadline=min(deadline,date(price['effectiveUntil']))
    operations_due = times[2] + WEEK - now <= WARN
    state = 'expired' if deadline <= now else 'renewal_due' if deadline-now <= WARN or operations_due else 'current'
    return {'state':state,'operationsReviewDue':operations_due,'expiresAt':deadline.isoformat(),'remainingHours':round((deadline-now).total_seconds()/3600,2)}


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


def runtime_validate(raw):
    # Same parser and pricing/ops validators as the deployed app, not a substitute
    # for an independent review. Fixed existing container, no extra privileges.
    result=subprocess.run(['/usr/bin/docker','--host','unix:///var/run/docker.sock','exec','-i','zoebuild-web-zoebuild-1','node','/app/apps/zoebuild/scripts/zoebuild-billing-approval-check.cjs'],input=raw,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=40,check=False)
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


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    subs=parser.add_subparsers(dest='action',required=True)
    subs.add_parser('status')
    renew=subs.add_parser('renew')
    renew.add_argument('--candidate',type=Path,required=True)
    renew.add_argument('--current-sha256',required=True)
    renew.add_argument('--candidate-sha256',required=True)
    renew.add_argument('--confirm-reviewed',action='store_true',help='actually publish; otherwise verify only')
    args=parser.parse_args()
    need(os.geteuid()==0,'ROOT_REQUIRED')
    protected_dir(REGISTRY.parent)
    now=dt.datetime.now(UTC)
    if args.action=='status':
        raw,_=read_protected(REGISTRY)
        result=status(json.loads(raw),now)
        print('BILLING_APPROVAL_STATUS='+json.dumps({**result,'sha256':sha(raw)},sort_keys=True))
        # Do not claim current dates establish current operational readiness.
        return {'current':0,'renewal_due':2,'expired':3}[result['state']]
    lock=os.open(REGISTRY.parent/'.renew.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(lock);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_mode & 0o077==0,'LOCK_IDENTITY')
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        raw,(mode,gid)=read_protected(REGISTRY)
        protected_dir(args.candidate.parent)
        next_raw,_=read_protected(args.candidate)
        need(sha(raw)==args.current_sha256 and sha(next_raw)==args.candidate_sha256,'REVIEWED_DIGEST_MISMATCH')
        reviews=renewal_reviews(json.loads(raw),json.loads(next_raw),now)
        def verify_all():
            return {key:verify_evidence(ops,key) for key,ops in reviews.items()}
        evidence_pins=verify_all()
        runtime_validate(next_raw)
        need(read_protected(REGISTRY)[0]==raw and read_protected(args.candidate)[0]==next_raw,'CONCURRENT_CHANGE')
        need(verify_all()==evidence_pins,'EVIDENCE_CHANGED')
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
