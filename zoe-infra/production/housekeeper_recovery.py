"""Explicit retirement of *local image residency*, not cutover acceptance.

The original coordinated journal is immutable history. Only the operator can
abandon resumption of its historical operation. This helper binds the exact
journal, manual operational receipts, current healthy topology and immutable
registry identities to that separate local-residency decision. The canonical
corrective-release closure validator is not relaxed or satisfied by it.
"""
from contextlib import contextmanager
import hashlib
import json
import re
import sys
import subprocess
from pathlib import Path

import image_retention as engine

HERE = Path(__file__).resolve().parent
INSTALLED = Path('/usr/local/lib/zoe-housekeeper')
need = engine.require
KIND = 'historical-local-image-retirement-v1'
# Per invocation only. An unavailable approved manifest is retried on the
# next scheduled enforcement run, not on every image removal refresh.
RETRY_PROOFS = {}


@contextmanager
def canonical_modules():
    deployment = HERE/'deployment' if HERE == INSTALLED else HERE.parent/'hosts/zoebuild/production/deployment'
    if HERE == INSTALLED:
        engine.safe_dir(deployment)
    sys.path.insert(0, str(deployment))
    try:
        import coordinated_activation as activation
        import coordinated_evidence as evidence
        import coordinated_journal as journal
        import coordinated_services as services
        yield activation, evidence, journal, services
    finally:
        sys.path.remove(str(deployment))


def record_path(base):
    with canonical_modules() as (_, _, journal, _):
        return journal.local_image_retirement(base/'accounts-payment-v20e21')


def file_sha(raw):
    return hashlib.sha256(raw).hexdigest()


def manual_receipt(folder, kind, status, evidence):
    candidates = []
    for path in sorted(folder.glob('manual-operational-'+kind+'-*.json')):
        match = re.fullmatch(r'manual-operational-'+kind+r'-([a-f0-9]{64})\.json', path.name)
        need(match is not None, 'HOUSEKEEPER_MANUAL_RECEIPT_NAME')
        raw = evidence.protected_bytes(path)
        sha = file_sha(raw)
        need(sha == match[1], 'HOUSEKEEPER_MANUAL_RECEIPT_HASH')
        data = json.loads(raw, object_pairs_hook=evidence.unique)
        if data.get('journal_hash') == status['journal_hash'] and data.get('plan_hash') == status['plan_hash']:
            candidates.append((sha, data))
    need(len(candidates) == 1, 'HOUSEKEEPER_MANUAL_RECEIPT_AMBIGUOUS:'+kind)
    return candidates[0]


def historical_inputs(base):
    folder = base/'accounts-payment-v20e21'
    engine.safe_dir(folder)
    with canonical_modules() as (activation, evidence, journal, _):
        # A distinct abort or corrective operation must be reconciled by its
        # own controller, never bypassed by an older retirement receipt.
        import os
        need(not any(os.path.lexists(folder/name) for name in ('abort.json','corrective-v20e22c.json')),
             'HOUSEKEEPER_DIFFERENT_RECOVERY_PRESENT')
        old = journal.Journal(folder, activation.PHASES)
        status = old.status()
        need(status['state'] == 'forward-recovery', 'HOUSEKEEPER_HISTORICAL_RECOVERY_SCOPE')
        journal_sha = file_sha(evidence.protected_bytes(folder/'journal.json'))
        intent_sha, intent = manual_receipt(folder, 'intent', status, evidence)
        result_sha, result = manual_receipt(folder, 'result', status, evidence)
        bundle = intent.get('bundle_sha256')
        need(isinstance(bundle, str) and engine.HEX.fullmatch(bundle) and result.get('bundle_sha256') == bundle,
             'HOUSEKEEPER_MANUAL_BUNDLE_BINDING')
        need(intent.get('canonical_release_complete') is False and result.get('canonical_release_complete') is False
             and result.get('journal_preserved') is True and result.get('schedules_restored') is True
             and isinstance(intent.get('owner_authorization'), str) and bool(intent['owner_authorization'].strip())
             and isinstance(intent.get('exceptions'), dict), 'HOUSEKEEPER_MANUAL_RETIREMENT_EVIDENCE_REQUIRED')
        # No arbitrary receipt data or secrets in the public plan. The exact
        # bytes (including outstanding exceptions) are bound by their hashes.
        exception_names = sorted(intent['exceptions'])
        need(all(re.fullmatch(r'[a-zA-Z0-9_]{1,80}', k) for k in exception_names), 'HOUSEKEEPER_MANUAL_EXCEPTION_SCOPE')
        observation = {'historical_status':status, 'journal_file_sha256':journal_sha,
                       'manual_intent_sha256':intent_sha, 'manual_result_sha256':result_sha,
                       'bundle_sha256':bundle, 'canonical_release_complete':False,
                       'journal_preserved':True, 'schedules_restored':True,
                       'manual_exceptions':exception_names}
        return observation, old.doc['plan']


def current_topology(rows):
    with canonical_modules() as (_, _, _, services):
        names = sorted(set(services.review.REQUIRED)|set(services.ORDER))
        need(all(n in rows and services.healthy(rows[n]) for n in names), 'HOUSEKEEPER_RETIREMENT_LIVE_HEALTH_REQUIRED')
        result = {n: {'container_id':rows[n]['Id'], 'image_id':rows[n]['Image'],
                      'health':rows[n]['State'].get('Health',{}).get('Status')} for n in names}
        need(all(engine.HEX.fullmatch(r['container_id']) and engine.ID.fullmatch(r['image_id']) for r in result.values()),
             'HOUSEKEEPER_RETIREMENT_LIVE_IDENTITY')
        return result


def immutable_refs(image, managed):
    return sorted(set(ref for ref in image.get('RepoDigests') or []
                      if engine.repo_of(ref) in managed and re.fullmatch(r'ghcr\.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref)))


def proposal(base, role, host, images, rows, managed):
    import os
    need(role == 'web', 'HOUSEKEEPER_RETIREMENT_WEB_ONLY')
    need(not os.path.lexists(record_path(base)), 'HOUSEKEEPER_RETIREMENT_ALREADY_RECORDED')
    historical, plan = historical_inputs(base)
    topology = current_topology(rows)
    pinned = engine.reference_ids(plan, images)
    releasable = {r['Id']:immutable_refs(r,managed) for r in images if r['Id'] in pinned and immutable_refs(r,managed)}
    return {'schema':1, 'kind':KIND, 'role':role, 'host':host, 'historical':historical,
            'observed_live_topology':topology, 'registry_recoverable_candidates':releasable,
            'remaining_historical_pins':sorted(pinned-set(releasable)),
            'canonical_release_complete':False, 'historical_resume_abandoned':True,
            'local_residency_only':True}


def prove_and_record(base, review, approved, managed, write, refresh, docker=engine.D):
    need(engine.digest(review)==approved, 'HOUSEKEEPER_RETIREMENT_PLAN_DRIFT')
    # Verify all exact old platform manifests before retiring any of their
    # local-residency claims. The ordinary eviction path verifies again.
    proved={};unverified=[]
    for image_id,refs in sorted(review['registry_recoverable_candidates'].items()):
        need(all(engine.repo_of(ref) in managed for ref in refs), 'HOUSEKEEPER_RETIREMENT_REGISTRY_SCOPE')
        try:
            for ref in refs:engine.registry_digest_proof(docker,ref)
        except (RuntimeError,OSError,subprocess.SubprocessError):
            # A missing registry manifest is not an authorization to remove it.
            # Preserve that image's pin while permitting independently proved ones.
            unverified.append(image_id)
        else:proved[image_id]=refs
    need(refresh()==review, 'HOUSEKEEPER_RETIREMENT_PLAN_DRIFT')
    path=record_path(base)
    import os
    need(not os.path.lexists(path), 'HOUSEKEEPER_RETIREMENT_ALREADY_RECORDED')
    write(path, {'schema':1,'kind':KIND,'plan':review,'plan_sha256':approved,
                 'proved_registry_candidates':proved,'unverified_candidates':unverified,
                 'approval':'operator-abandon-historical-resume-retire-local-images-only'})
    return {'proved':sorted(proved),'still_pinned':unverified+review['remaining_historical_pins']}


def retired_ids(base, role, host, images, managed, *, retry_unverified=False, docker=engine.D):
    """None = no retirement. A valid record only releases listed local pins.

    Missing or changed original/manual evidence fails closed. Later current
    deployments may rotate containers, but an altered historical journal or a
    different recovery operation can never inherit this retirement authority.
    """
    import os
    path=record_path(base)
    if not os.path.lexists(path):
        return None
    record=engine.safe_json(path)
    need(set(record)=={'schema','kind','plan','plan_sha256','approval','proved_registry_candidates','unverified_candidates'} and record['schema']==1
         and record['kind']==KIND and record['approval']=='operator-abandon-historical-resume-retire-local-images-only',
         'HOUSEKEEPER_RETIREMENT_RECORD_SCOPE')
    plan=record['plan']
    need(engine.digest(plan)==record['plan_sha256'] and plan['schema']==1 and plan['kind']==KIND
         and role=='web' and plan['role']==role and plan['host']==host
         and plan['local_residency_only'] is True and plan['canonical_release_complete'] is False
         and plan['historical_resume_abandoned'] is True, 'HOUSEKEEPER_RETIREMENT_RECORD_BINDING')
    historical,old_plan=historical_inputs(base)
    need(historical==plan['historical'], 'HOUSEKEEPER_RETIREMENT_EVIDENCE_DRIFT')
    candidates=plan['registry_recoverable_candidates']
    need(isinstance(candidates,dict) and all(engine.ID.fullmatch(i) and isinstance(refs,list) and refs
         and len(refs)==len(set(refs)) and all(isinstance(r,str) and engine.repo_of(r) in managed
         and re.fullmatch(r'ghcr\.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',r) for r in refs)
         for i,refs in candidates.items()), 'HOUSEKEEPER_RETIREMENT_REGISTRY_SCOPE')
    proved=record['proved_registry_candidates'];unverified=record['unverified_candidates']
    need(isinstance(proved,dict) and isinstance(unverified,list) and len(set(unverified))==len(unverified)
         and not set(proved)&set(unverified) and set(proved)|set(unverified)==set(candidates)
         and all(candidates[i]==refs for i,refs in proved.items()),'HOUSEKEEPER_RETIREMENT_PROOF_SCOPE')
    pinned=engine.reference_ids(old_plan,images)
    approved=dict(proved)
    if retry_unverified:
        for im in images:
            i=im['Id']
            if i not in pinned or i not in unverified or not set(candidates[i])<=set(immutable_refs(im,managed)):
                continue
            key=(record['plan_sha256'],i,tuple(candidates[i]))
            if key not in RETRY_PROOFS:
                try:
                    for ref in candidates[i]:engine.registry_digest_proof(docker,ref)
                except (RuntimeError,OSError,subprocess.SubprocessError):RETRY_PROOFS[key]=False
                else:RETRY_PROOFS[key]=True
            if RETRY_PROOFS[key]:approved[i]=candidates[i]
    return {im['Id'] for im in images if im['Id'] in pinned and im['Id'] in approved
            and set(approved[im['Id']])<=set(immutable_refs(im,managed))}
