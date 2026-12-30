"""V20E22C owner-operated release preparation. No SSH, automatic activation or enrollment."""
import argparse
import json
import os
from pathlib import Path
import re
import tempfile

import coordinated_activation as previous
from coordinated_candidate import STEPS
from coordinated_evidence import protected_bytes, read, unique
from coordinated_journal import Journal, digest, exclusive, private
import deploy
from deploy import require as need
import release_build as build

ROOT = Path(__file__).resolve().parents[5]
COMPONENTS = {
    'app_image': (build.IMAGE, '-native-hmr-coordinated'),
    'web_image': (build.WEB_IMAGE, '-zoebuild-coordinated'),
    'signer_image': (build.SIGNER_IMAGE, '-coordinated'),
    'accounts_image': (build.ACCOUNTS_IMAGE, '-coordinated'),
    'payment_image': ('ghcr.io/jhector1/zoeskoul-payment', '-coordinated'),
}
SQL = ('corrective-audit', 'store-custody', 'subscription-consent', 'recurring', 'audit-roles', 'audit-custody')
FILES = ['apps/payment/scripts/'+n+'.sql' for n in SQL] + [
    'zoe-infra/hosts/zoebuild/production/deployment/'+n+'.py' for n in
    ('corrective_release','coordinated_journal','coordinated_evidence','deploy','coordinated_services')
] + [
    'zoe-infra/production/image_retention.py', 'apps/payment/scripts/store-adoption.ts', 'apps/payment/scripts/worker-once.ts',
    'zoe-infra/hosts/web/payment-worker/zoe-payment.service',
    'zoe-infra/hosts/web/payment-worker/zoe-payment.timer']
# These are independent operator observations. Never infer completion from intent.
CHECKS = {
    'preflight': ['backup_verified', 'recovery_reviewed', 'independent_inventory', 'webhooks_retryable'],
    'quiesce': ['writers_drained', 'worker_stopped', 'admissions_empty', 'authority_audited'],
    'store-custody': ['vault_present', 'rls_enabled', 'trigger_verified'],
    'subscription-consent': ['consent_present', 'subscriber_present'],
    'recurring': ['period_present', 'billing_identity_present'],
    'audit': ['audit_roles_pass', 'audit_custody_pass', 'authority_audited'],
    'adopt': ['references_compared', 'ciphertext_retained'],
    'verify': ['independent_process', 'legacy_key_absent', 'references_compared'],
    'services': ['digests_matched', 'products_secret_free', 'private_tls', 'webhooks_unchanged'],
    'worker': ['single_schedule', 'authenticated_sweep', 'backlog_checked'],
    'accept': ['accounts_consistent', 'funding_preserved', 'catalog_preserved', 'reviews_preserved',
               'unrelated_apps_unchanged', 'masyglink_unchanged', 'history_preserved'],
    'reopen': ['owner_approved', 'admission_verified', 'webhooks_delivering'],
    'retention': ['current_and_previous_pinned', 'protected_artifacts_retained', 'canonical_retention_verified'],
}


def candidate(doc, revision, run, attempt):
    need(re.fullmatch('[0-9a-f]{40}',revision) and revision!=previous.evidence.REVISION and
         build.RUN.fullmatch(run) and type(attempt) is int and attempt>0, 'CANDIDATE_IDENTITY')
    need(type(doc.get('schema')) is int and doc['schema']==1 and doc.get('revision')==revision and doc.get('run_id')==run
         and type(doc.get('run_attempt')) is int and doc['run_attempt']==attempt
         and doc.get('branch')=='main' and doc.get('workflow')==build.WORKFLOW
         and doc.get('kind')=='accounts-payment-production-build-candidate'
         and doc.get('phase')=='built' and doc.get('activation_authorized') is False
         and doc.get('activation_blockers')==[build.COORDINATED_CUTOVER_BLOCKER]
         and doc.get('payment_build_origins')=={'website':'https://zoeskoul.com','builder':'https://build.zoeskoul.com'}
         and set(doc['images'])==set(doc['tags'])==set(COMPONENTS),'CANDIDATE_DRIFT')
    for name,(repo,suffix) in COMPONENTS.items():
        need(doc['tags'][name]==repo+':'+revision+suffix and
             re.fullmatch(re.escape(repo)+'@sha256:[0-9a-f]{64}',doc['images'][name]),'UNPINNED_IMAGE')
    need(len({v.split('@')[1] for v in doc['images'].values()})==5,'DUPLICATE_IMAGE')


def review_ci(rid, attempt):
    c=build.Commands(ROOT)
    build.check_origin(c)
    head=c.git('rev-parse','HEAD')
    def clean():
        need(c.git('branch','--show-current')=='main' and not c.git('status','--porcelain') and
             head==c.git('rev-parse','HEAD')==build.remote_head(c,'main'),'CLEAN_MAIN_REQUIRED')
    clean()
    need(any(str(r['databaseId'])==rid for r in build.run_list(c,head,'main')),'WRONG_WORKFLOW')
    def run():
        row=json.loads(c.gh('run','view',rid,'--json',build.RUN_FIELDS+',attempt,jobs',capture=True))
        need(build.validate_run(row,head,'main')==rid and row['attempt']==attempt and
             row['status']=='completed' and row['conclusion']=='success','FAILED_BUILD')
        jobs={j['name']:j for j in row['jobs']}
        need(len(jobs)==len(row['jobs']) and {'selection','images'}<=jobs.keys() and
             all(j['conclusion']==('success' if n in ('selection','images') else 'skipped')
                 for n,j in jobs.items()),'JOB_SCOPE')
        steps=jobs['images']['steps']
        need(len({s['name'] for s in steps})==len(steps) and
             set(STEPS+('Enforce Payments architecture and SDK source parity',))<=
             {s['name'] for s in steps if s['conclusion']=='success'},'GATES_MISSING')
    run()
    with tempfile.TemporaryDirectory() as tmp:
        c.gh('run','download',rid,'--name',f'coordinated-production-{head}-{attempt}','--dir',tmp,capture=True)
        path=Path(tmp)/'coordinated-production-candidate.json'
        need(list(Path(tmp).iterdir())==[path] and path.is_file() and not path.is_symlink()
             and path.stat().st_size<=65536,'ARTIFACT_SCOPE')
        doc=json.loads(path.read_bytes(),object_pairs_hook=unique)
    candidate(doc,head,rid,attempt)
    for group in ('tags','images','tags'):
        for name,ref in doc[group].items():
            data=c.run(['docker','buildx','imagetools','inspect',ref],capture=True).decode()
            need(re.findall(r'^Digest:\s+(sha256:[a-f0-9]{64})\s*$',data,re.M)==
                 [doc['images'][name].split('@')[1]],'REGISTRY_DRIFT')
    run()
    clean()
    return {'candidate':doc,'files':{f:deploy.sha(c.run(['git','show',head+':'+f],capture=True)) for f in FILES}}


def prior(directory):
    old=Journal(directory,previous.PHASES)
    need(old.doc is not None,'PRIOR_EVIDENCE_MISSING')
    need(not os.path.lexists(directory/'abort.json'),'HISTORICAL_ABORT_REVIEW_REQUIRED')
    state=old.status()
    # A partial historical record cannot be completed by a new procedure.
    # Require independent evidence bound to the exact pending intent and prefix.
    if state['state']!='complete':
        proof=read(directory/'independent-closure.json')
        closure=protected_bytes(directory/'closure-evidence.json')
        observed=json.loads(closure,object_pairs_hook=unique)
        need(observed['journal_hash']==state['journal_hash'] and observed['pending']==state['pending']
             and isinstance(observed['observations'],dict) and bool(observed['observations'])
             and digest(proof['historical_status'])==digest(state) and proof['resolution']=='independently-verified'
             and proof['historical_journal_unchanged'] is True and proof['no_pending_effects'] is True
             and proof['evidence_sha256']==deploy.sha(closure),
             'HISTORICAL_RECONCILIATION_REQUIRED')
        return digest([state,proof])
    return digest(state)


def plan(folder, historical):
    ci=read(folder/'ci.json')
    d=ci['candidate']
    candidate(d,d['revision'],d['run_id'],d['run_attempt'])
    need(ci['files']=={f:deploy.sha((ROOT/f).read_bytes()) for f in FILES},'SOURCE_DRIFT')
    baseline=read(folder/'baseline.json')
    need(baseline['historical']==prior(historical) and baseline['ci']==digest(ci),'PLAN_BINDING')
    need(re.fullmatch('[1-9][0-9]{8,19}',baseline['system_id']) and
         set(baseline['generations'])=={'platform','merchant'} and
         all(type(n) is int and n>0 for n in baseline['generations'].values()) and
         all(type(baseline[k]) is int and baseline[k]>=0 for k in ('connections','verified')) and
         baseline['verified']<=2*baseline['connections'],'BASELINE_INVALID')
    for key in ('inventory','backup','external-acceptance','rollback','provider-continuity'):
        raw=protected_bytes(folder/(key+'.json'))
        evidence=json.loads(raw,object_pairs_hook=unique)
        need(baseline[key]==deploy.sha(raw) and evidence['kind']==key and
             evidence['revision']==d['revision'] and evidence['system_id']==baseline['system_id'] and
             evidence['reviewed'] is True and bool(evidence['observations']) and
             isinstance(evidence['observations'],dict),'EVIDENCE_DRIFT')
    return {'ci':ci,'baseline':baseline,'procedure':'V20E22C','checks':CHECKS}


def service_check(folder, expected, retention=False):
    import coordinated_services as services
    release=expected['ci']['candidate']
    pinned={name:release['images'][key] for name,key in services.KEYS.items()}
    live=services.rows()
    images,refs=services.retention.inventory(services.checks.D)
    for name,ref in pinned.items():
        image=services.retention.resolve(images,ref)
        row=live[name]
        need(row['Image']==image and row['Config']['Image']==ref and services.healthy(row)
             and row['Config']['Labels']['org.opencontainers.image.revision']==release['revision'],'SERVICE_DRIFT')
        env=dict(key.split('=',1) for key in row['Config']['Env'])
        if name!=services.PAYMENT:
            need(not services.forbidden_provider_keys(name,env) and not any(
                v and (k.startswith(('PAYMENT_VAULT','PAYMENT_CONNECT_','PAYMENT_SQUARE_','PAYMENT_MONCASH_'))
                 or k in ('PAYMENT_APPLICATIONS_JSON','PAYMENT_STORE_INGRESS_PRIVATE_B64')
                 or re.search(r'STRIPE.*(SECRET|PRIVATE|API_KEY|WEBHOOK_KEY)',k))
                for k,v in env.items()),'PRODUCT_CREDENTIALS')
        else:
            need(not env.get('ZOEBUILD_SECRET_MASTER_KEY_B64') and env.get('PAYMENT_RUNTIME')=='canonical'
                 and env.get('PAYMENT_ENVIRONMENT')=='live' and env.get('PAYMENT_DB_SYSTEM_ID')==expected['baseline']['system_id']
                 and all(env.get('PAYMENT_'+k.upper()+'_GENERATION')==str(v)
                         for k,v in expected['baseline']['generations'].items()),'PAYMENT_BINDING')
    if retention:
        rollback=read(folder/'rollback.json')['observations']
        need(set(rollback['refs'])==set(pinned) and all(re.fullmatch(
             re.escape(ref.split('@')[0])+r'@sha256:[0-9a-f]{64}',rollback['refs'][name])
             for name,ref in pinned.items()),'PREVIOUS_DIGEST_REQUIRED')
        routines=services.retention.read_routines(deploy.BASE,'web','zile-digital')
        registry=deploy.BASE/'image-retention-consumers.json'
        extra=[rollback['protected'],services.retention.safe_json(registry) if registry.exists() else {}]
        pins=services.retention.pending_pins(deploy.BASE,'web','zile-digital',images,live,routines,extra)
        pair={'refs':pinned,'rollback':rollback['refs']}
        for repo in sorted({ref.split('@')[0] for ref in pinned.values()}):
            result=services.retention_plan(repo,pair,live,images,refs,pins)
            need(all(row['action']=='keep' for row in result['images']),'CANONICAL_RETENTION_REVIEW_REQUIRED')


class Operator:
    def __init__(self, folder, historical, expected):
        self.folder,self.historical,self.expected=folder,historical,expected
    def guard(self,doc):
        need(doc['plan']==self.expected==plan(self.folder,self.historical),'PLAN_DRIFT')
        for entry in doc['done']:
            need(entry['proof']==digest(self.verify(entry)),'COMPLETED_PROOF_DRIFT')
    def before(self,phase):
        return {'nonce':os.urandom(24).hex(),'plan':digest(self.expected)}
    def reconcile(self,intent):
        self.guard({'done':[],'plan':self.expected})
        if not os.path.lexists(self.folder/(intent['phase']+'.json')):
            print(json.dumps(dict(intent,required=CHECKS[intent['phase']]),sort_keys=True),flush=True)
            need(self.recover(intent), 'AMBIGUOUS_PRIOR_EFFECT')
    def recover(self,intent):
        observed=input('Inspect actual state. Enter BEFORE for unchanged or AFTER for recovered proof > ')
        path=self.folder/(intent['phase']+'.json')
        if observed=='AFTER':
            self.verify(intent)
            return True
        return observed=='BEFORE' and not os.path.lexists(path) and not os.path.lexists(path.with_suffix('.proof'))
    def observe(self,intent):
        if not os.path.lexists(self.folder/(intent['phase']+'.json')):
            return 'before'
        self.verify(intent)
        return 'after'
    def apply(self,intent):
        # An operator performs the documented step under this held lock.
        # No shell fragments, credentials or commands are read from receipts.
        print(json.dumps(dict(intent,required=CHECKS[intent['phase']]),sort_keys=True),flush=True)
        need(input('Record independent step evidence, then enter VERIFY > ')=='VERIFY','STEP_PENDING')
    def verify(self,intent):
        phase=intent['phase']
        receipt=read(self.folder/(phase+'.json'))
        base=self.expected['baseline']
        need(receipt['phase']==phase and receipt['before']==intent['before'] and
             receipt['started']==intent['started'] and receipt['system_id']==base['system_id'] and
             digest(receipt['generations'])==digest(base['generations']) and receipt['owner']=='payment' and
             receipt['checks']==dict.fromkeys(CHECKS[phase],True) and
             all(v is True for v in receipt['checks'].values()),'STEP_NOT_VERIFIED')
        raw=protected_bytes(self.folder/(phase+'.proof'))
        proof=deploy.sha(raw)
        need(receipt['proof']==proof,'PROOF_DRIFT')
        if phase in ('adopt','verify'):
            observed=json.loads(raw,object_pairs_hook=unique)
            need(digest(observed)==digest(dict(operation=phase,connections=base['connections'],verified=base['verified'])),
                 'CUSTODY_PROOF_MISMATCH')
            need(all(type(receipt[k]) is int and receipt[k]==base[k] for k in ('connections','verified')),
                 'CUSTODY_COUNT_DRIFT')
        if phase in ('services','retention'):
            service_check(self.folder,self.expected,phase=='retention')
        if phase=='services':
            need(receipt['images']==self.expected['ci']['candidate']['images'],'IMAGE_DRIFT')
        return {'receipt':digest(receipt),'proof':proof}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('action',choices=['ci','history-status','history','plan','start','resume','status'])
    parser.add_argument('--run')
    parser.add_argument('--attempt',type=int)
    parser.add_argument('--approve')
    parser.add_argument('--journal')
    args=parser.parse_args()
    if args.action=='ci':
        return review_ci(args.run,args.attempt)
    with exclusive(deploy.BASE) as historical:
        if args.action=='history-status':
            return Journal(historical,previous.PHASES).status()
        if args.action=='history':
            return {'historical':prior(historical)}
        folder=deploy.BASE/'v20e22c-inputs'
        private(folder,True)
        journal=Journal(historical,tuple(CHECKS),'corrective-v20e22c.json')
        if args.action=='status':
            return journal.status()
        expected=plan(folder,historical)
        if args.action=='plan':
            return {'approval':digest(expected),'images':expected['ci']['candidate']['images']}
        if args.action=='start':
            journal.begin(expected,args.approve)
        elif journal.doc and journal.doc['pending']:
            need(args.journal==journal.status()['journal_hash'],'RECOVERY_JOURNAL_MISMATCH')
        return journal.run(args.approve,Operator(folder,historical,expected))


if __name__=='__main__':
    print(json.dumps(main(),sort_keys=True))
