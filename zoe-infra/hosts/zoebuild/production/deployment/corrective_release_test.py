"""Synthetic local evidence for controller tests only."""
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch
import corrective_release as r


def ci():
    revision='a'*40
    return dict(schema=1,revision=revision,run_id='12345678901',run_attempt=1,branch='main',
        phase='built',workflow=r.build.WORKFLOW,activation_authorized=False,
        activation_blockers=[r.build.COORDINATED_CUTOVER_BLOCKER],kind='accounts-payment-production-build-candidate',
        payment_build_origins={'website':'https://zoeskoul.com','builder':'https://build.zoeskoul.com'},
        tags={k:repo+':'+revision+suffix for k,(repo,suffix) in r.COMPONENTS.items()},
        images={k:repo+'@sha256:'+r.digest(k) for k,(repo,_) in r.COMPONENTS.items()})


class CorrectiveTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name).resolve()
        self.hist=self.base/'old'
        self.hist.mkdir(mode=0o700)
        self.d=self.base/'inputs'
        self.d.mkdir(mode=0o700)
        old=r.Journal(self.hist,r.previous.PHASES)
        old.begin({'test':True},r.digest({'test':True}))
        old.doc['pending']={'phase':r.previous.PHASES[0],'before':{},'started':r.deploy.now()}
        old.save()
        self.original=old.path.read_bytes()
        def write(name,data):r.deploy.atomic(self.d/name,data)
        self.write=write
        raw={'test':'isolated'}
        r.deploy.atomic(self.hist/'closure-evidence.json',dict(journal_hash=old.status()['journal_hash'],
            pending=old.status()['pending'],observations=raw))
        r.deploy.atomic(self.hist/'independent-closure.json',dict(historical_status=old.status(),
            resolution='independently-verified',historical_journal_unchanged=True,no_pending_effects=True,
            evidence_sha256=r.deploy.sha((self.hist/'closure-evidence.json').read_bytes())))
        artifact={'candidate':ci(),'files':{f:r.deploy.sha((r.ROOT/f).read_bytes()) for f in r.FILES}}
        write('ci.json',artifact)
        b=dict(system_id='123456789012345',generations={'merchant':2,'platform':2},
               ci=r.digest(artifact),connections=1,verified=2,historical=r.prior(self.hist))
        for k in ('inventory','backup','external-acceptance','rollback','provider-continuity'):
            write(k+'.json',dict(kind=k,revision=artifact['candidate']['revision'],system_id=b['system_id'],reviewed=True,observations=raw))
            b[k]=r.deploy.sha((self.d/(k+'.json')).read_bytes())
        write('baseline.json',b)
        self.plan=r.plan(self.d,self.hist)
        self.approval=r.digest(self.plan)
        self.operator=r.Operator(self.d,self.hist,self.plan)
        self.journal=lambda:r.Journal(self.hist,tuple(r.CHECKS),'corrective.json')

    def record(self,intent):
        phase=intent['phase']
        self.write(phase+'.proof',dict(operation=phase,connections=1,verified=2) if phase in ('adopt','verify') else intent)
        self.write(phase+'.json',dict(intent,system_id='123456789012345',owner='payment',
            generations={'merchant':2,'platform':2},checks=dict.fromkeys(r.CHECKS[phase],True),
            connections=1,verified=2,images=ci()['images'],proof=r.deploy.sha((self.d/(phase+'.proof')).read_bytes())))

    def test_every_interruption_and_lost_ack(self):
        self.journal().begin(self.plan,self.approval)
        installed=[]
        def crash(intent):
            installed.append(intent['phase'])
            self.record(intent)
            raise InterruptedError()
        with patch.object(self.operator,'apply',crash),patch.object(r,'service_check'):
            for phase in r.CHECKS:
                with self.assertRaises(InterruptedError):
                    self.journal().run(self.approval,self.operator)
                self.assertEqual(self.journal().status()['pending'],phase)
            self.assertEqual(self.journal().run(self.approval,self.operator)['state'],'complete')
        self.assertEqual(installed,list(r.CHECKS))
        self.assertEqual((self.hist/'journal.json').read_bytes(),self.original)
        self.write('adopt.proof',{'invalid':1})
        with self.assertRaises(Exception):self.journal().run(self.approval,self.operator)

    def test_missing_prior_closure(self):
        (self.hist/'independent-closure.json').rename(self.hist/'unavailable')
        with self.assertRaises(Exception):r.plan(self.d,self.hist)

    def test_abort_or_stale_closure(self):
        closure=r.read(self.hist/'closure-evidence.json')
        closure['pending']='different-step'
        r.deploy.atomic(self.hist/'closure-evidence.json',closure)
        with self.assertRaisesRegex(RuntimeError,'HISTORICAL_RECONCILIATION_REQUIRED'):r.plan(self.d,self.hist)
        r.deploy.atomic(self.hist/'abort.json',{'pending':True})
        with self.assertRaisesRegex(RuntimeError,'HISTORICAL_ABORT_REVIEW_REQUIRED'):r.plan(self.d,self.hist)

    def test_receipt_cannot_self_authorize(self):
        self.journal().begin(self.plan,self.approval)
        with self.assertRaises(Exception):self.journal().run('b'*64,self.operator)
        with patch.object(self.operator,'apply',side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):self.journal().run(self.approval,self.operator)
        self.record(self.journal().doc['pending'])
        receipt=r.read(self.d/'preflight.json')
        receipt['generations']['platform']=3
        self.write('preflight.json',receipt)
        with self.assertRaises(Exception):self.journal().run(self.approval,self.operator)

    def test_tamper_and_permissions(self):
        (self.d/'ci.json').chmod(0o644)
        with self.assertRaises(Exception):r.plan(self.d,self.hist)

    def test_no_tags(self):
        doc=ci()
        doc['images']['app_image']=doc['tags']['app_image']
        with self.assertRaises(Exception):r.candidate(doc,doc['revision'],doc['run_id'],1)

    def test_local_image_and_custody(self):
        import coordinated_services as svc
        doc=ci()
        images=[dict(Id=ref.split('@')[1],RepoDigests=[ref]) for ref in doc['images'].values()]
        live={}
        for name,key in svc.KEYS.items():
            ref=doc['images'][key]
            env=[] if name!=svc.PAYMENT else ['PAYMENT_RUNTIME=canonical','PAYMENT_ENVIRONMENT=live',
                 'PAYMENT_DB_SYSTEM_ID=123456789012345','PAYMENT_PLATFORM_GENERATION=2','PAYMENT_MERCHANT_GENERATION=2']
            live[name]=dict(Image=ref.split('@')[1],State=dict(Running=True,Restarting=False,OOMKilled=False),
                Config=dict(Image=ref,Env=env,Labels={'org.opencontainers.image.revision':doc['revision']}))
        with patch.object(svc,'rows',return_value=live),patch.object(svc.retention,'inventory',return_value=(images,set())):
            r.service_check(self.d,self.plan)
            live[svc.WEB]['Config']['Env'].append('PAYMENT_VAULT_fixture=test')
            with self.assertRaisesRegex(RuntimeError,'PRODUCT_CREDENTIALS'):r.service_check(self.d,self.plan)
            live[svc.WEB]['Config']['Env'].clear()
            live[svc.APP]['Image']=live[svc.WEB]['Image']
            with self.assertRaisesRegex(RuntimeError,'SERVICE_DRIFT'):r.service_check(self.d,self.plan)

    def test_ambiguous_effect(self):
        self.journal().begin(self.plan,self.approval)
        with patch.object(self.operator,'apply',side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):self.journal().run(self.approval,self.operator)
        self.write('preflight.proof',{'partial':True})
        with patch('builtins.input',return_value='BEFORE'),patch('builtins.print'):
            with self.assertRaisesRegex(RuntimeError,'AMBIGUOUS_PRIOR_EFFECT'):
                self.journal().run(self.approval,self.operator)
        self.assertEqual(self.journal().status()['completed'],0)

    def test_unreviewed_evidence(self):
        item=r.read(self.d/'external-acceptance.json')
        item['reviewed']=False
        self.write('external-acceptance.json',item)
        baseline=r.read(self.d/'baseline.json')
        baseline['external-acceptance']=r.deploy.sha((self.d/'external-acceptance.json').read_bytes())
        self.write('baseline.json',baseline)
        with self.assertRaisesRegex(RuntimeError,'EVIDENCE_DRIFT'):r.plan(self.d,self.hist)

    def test_exclusive(self):
        with r.exclusive(self.base):
            with self.assertRaisesRegex(RuntimeError,"HOST_DEPLOYMENT_ALREADY_RUNNING"):
                with r.exclusive(self.base):self.fail('concurrent lock')


if __name__=='__main__':unittest.main()
