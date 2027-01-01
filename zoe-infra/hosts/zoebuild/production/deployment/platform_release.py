"""Combined Web release under the canonical deployment lock and journal."""
import argparse
import json
import os
from pathlib import Path
import re
import time

import application_update_activation as routine
import checks
import coordinated_activation as coordinated
import coordinated_database as db
import coordinated_evidence as evidence
import coordinated_fence as fence
import coordinated_services as services
import deploy
import hosting_companions as companions
import hosting_transition as hosting
import migration_authority as authority
import payment_release as payment
import platform_infra as infra
import platform_ingress as ingress
import platform_manifest as spec
import platform_replacement as peers
import platform_runtime as runtime
import platform_schema as schema
import platform_writer_fence as writers
import renewal_web_proof as renewal
import storage_release as storage
from coordinated_journal import Journal, digest, private
from deploy import require as need

DIRECTORY=deploy.BASE/('platform-'+schema.RELEASE)
INPUT=Path('/etc/zoe-platform')/schema.RELEASE


class Transaction:
    """Keep phase intent and sub-operation proofs in a single atomic journal."""
    def __init__(self,journal,host):
        self.journal=journal
        self.host=host
        doc=journal.doc
        self.entries=doc.setdefault('events',[])
        self.events=[row['event'] for row in self.entries]
        self.proofs={row['event']:row['proof'] for row in self.entries}
        need(len(self.events)==len(self.proofs) and all(
            r['proof']==digest(r['evidence']) for r in doc['done']),'PLATFORM_JOURNAL_DRIFT')
        host.events=self.events
        host.record=self.record
        host.proofs=self.proofs
        host.approval=doc['plan_hash']

    def record(self,event,proof):
        need(event not in self.events,'PLATFORM_DUPLICATE_EVENT')
        self.entries.append(dict(event=event,proof=proof,at=deploy.now()))
        self.journal.save()
        self.events.append(event)
        self.proofs[event]=proof

    def run(self):
        j=self.journal
        while len(j.doc['done'])<len(j.phases):
            phase=j.phases[len(j.doc['done'])]
            self.host.guard(phase)
            if j.doc['pending'] is None:
                j.doc['pending']=dict(phase=phase,started=deploy.now())
                j.save()
            print('PLATFORM_PHASE='+phase,flush=True)
            proof=self.host.execute(phase)
            need(proof,'PLATFORM_MISSING_POSTCONDITION')
            j.doc['done'].append(dict(j.doc['pending'],finished=deploy.now(),
                                      proof=digest(proof),evidence=proof))
            j.doc['pending']=None
            j.save()
        return j.status()


class Host:
    def __init__(self,release,previous=None):
        self.release=release
        self.hk=checks.host_housekeeper()
        self.ctx=self.hk.admission_context()
        role,host,config=self.ctx
        need(role=='web' and all(callable(getattr(self.hk,n,None)) for n in
             ('storage_first_admission','storage_consumer_admission','storage_state','platform_release_slots','platform_projection','platform_slot_inventory')),
             'PLATFORM_INSTALL_MATCHING_HOUSEKEEPER')
        private(INPUT,True)
        files={name:deploy.sha(evidence.protected_bytes(INPUT/name)) for name in spec.INPUTS}
        self.scope=evidence.read(INPUT/'scope.json')
        self.plan=spec.bind_storage(evidence.read(INPUT/'storage.json'),release)
        self.cfg=self.plan['target']['config']
        need(self.cfg['host']==host,'PLATFORM_HOST')
        self.mail=self.cfg['mail']
        self.engine=storage.Docker(deploy,compatibility=INPUT/'compatibility.json')
        self.path=deploy.BASE/'storage-transition.json'
        self.engine.compatible(self.cfg['compatibility'])
        self.engine.files(self.cfg,'remote')
        self.engine.mail_projects(self.cfg,'remote')
        self.peer_dir=deploy.rootdir(self.scope['run_id'])
        peer=evidence.read(self.peer_dir/'routine.json')
        self.peer=spec.peer(peer,release)
        self.m=peer['manifest']
        need(self.peer['run_id']==self.peer_dir.name and self.m['HOSTS']['web'][1]==host,
             'PLATFORM_PEER_HOST')
        code=self.peer_dir/('routine-code-'+peer['tool_sha256'])
        routine.routine_verify_package(code,peer['tool_sha256'])
        for name in ('application_update_activation.py','application_update.py','platform_contract.py','platform_peer_schema_contract.py'):
            need((code/name).read_bytes()==(Path(routine.__file__).resolve().parent/name).read_bytes(),
                 'PLATFORM_PEER_CONTROLLER_DRIFT:'+name)
        binding=routine.routine_hosted_binding_value(peer['release'],peer['prepared'],
            evidence.read(code/'hosted-stage-binding.json'))
        need(binding['request']['image']==release['images']['hosted-runtime']['image'],
             'PLATFORM_HOSTED_RUNTIME_DRIFT')
        self.peer_release=peer['release']
        routine.routine_require_approval(self.peer_dir,self.peer,self.peer_release)
        self.jobs=fence.Jobs(dict(timer='zoebuild-billing-monitor.timer',
            hold=dict(timer=True,weekly=True),dependencies={fence.MONITOR:True,fence.WEEKLY:True}))
        self.edge=ingress.Edge(INPUT/'original.Caddyfile',INPUT/'closed.Caddyfile',self.mail,
                               previous['edge'] if previous else None)
        live=services.rows()
        self.source=schema.inventory(spec.ROOT)
        ip=writers.attached(live[services.PG])[services.DB]['IPAddress']
        url=db.credential(evidence.protected_bytes(INPUT/'migration.url'),authority.LOGIN_ROLE)
        self.database=db.Database(schema.IMAGE,{authority.LOGIN_ROLE:url},{},self.source,ip)
        self.financial=payment.DatabaseFence(self.hk,dict(database=release['payment'],migrations=self.source),
                                             schema.IMAGE,INPUT/'operator.url')
        credentials=runtime.validate_bindings(self.cfg,schema.passwords())
        self.binding=dict(runtime=credentials,release=digest(release),files=files,storage=storage.signature(self.plan),
                          peer=digest(self.peer),config=digest(config),ip=ip)
        if previous:
            need(previous['binding']==self.binding,'PLATFORM_APPROVAL_DRIFT')
            self.review=previous
        else:
            need(not storage.load_state(deploy,self.path),'PLATFORM_ALREADY_ENROLLED')
            need(schema.ledger(db.query(schema.review.DB_SQL),self.source)=='pending','PLATFORM_LEDGER')
            self.infra_status('new')
            self.renewal()
            runtime.network_plan(self.cfg)
            w=writers.capture(self.mail,live,self.m,self.peer)
            # The dedicated DB attachment is created during admission, after approval.
            w['database_networks']=sorted(set(w['database_networks'])|{self.cfg['network']})
            observed=runtime.discovery(live)
            project=peers.build_plan(DIRECTORY,observed)
            slots=runtime.project(self.hk,self.ctx,runtime.admission_targets(self.cfg,release))
            shell=live[writers.SHELL]
            runtime.shell(shell,shell['Config']['Image'])
            self.review=dict(binding=self.binding,edge=self.edge.plan,writers=w,jobs=self.jobs.state(),
                work=runtime.workload(),peers=project,slots=slots,
                shell=dict(identity=writers.identity(shell),ref=shell['Config']['Image'],
                           candidate=release['images']['zoemail']['image']))
        self.w=self.review['writers']
        self.qualify()

    def qualify(self):
        receipt=evidence.read(INPUT/'qualification.json')
        binding=digest({k:v for k,v in self.binding['files'].items() if k!='qualification.json'})
        spec.qualify(receipt,self.release,binding)
        for lane,pin in receipt['evidence'].items():
            path=INPUT/(lane+'.json')
            evidence.checked(path,pin)
            doc=evidence.read(path)
            need(doc['lane']==lane and doc['release']==digest(self.release) and
                 doc['binding']==binding and doc['passed'] is True and doc['environment']=='isolated'
                 and doc['observations'] and doc['images']==self.release['images'],
                 'PLATFORM_QUALIFICATION_REQUIRED:'+lane)
            if lane=='provider':
                need(doc['observations']['runtime']==self.binding['runtime'],
                     'PLATFORM_PROVIDER_BINDING')
                self.ai_routes=doc['observations']['routes']
                runtime.ai_review(self.ai_routes)

    def renewal(self):
        return renewal.retained_probe(**self.scope['renewal'])

    def infra_status(self,target):
        need(infra.proved(infra.observe(self.peer_dir,self.m,self.peer),target),'PLATFORM_INFRA_'+target.upper())

    def ingress_closed(self):
        self.edge.verify_identity()
        need(self.edge.state()==('fenced','fenced'),'PLATFORM_INGRESS_LOST')

    def held(self):
        need(self.jobs.state()==dict(self.review['jobs'],**self.jobs.desired(self.review['jobs'],'timer',True))
             and self.jobs.idle(),'PLATFORM_JOB_FENCE_LOST')

    def work(self):
        need(runtime.workload()==self.review['work'],'PLATFORM_WORKLOAD_DRIFT')

    def barrier(self):
        self.ingress_closed()
        self.held()
        self.renewal()
        self.work()

    def guard(self,phase):
        self.qualify()
        routine.routine_require_approval(self.peer_dir,self.peer,self.peer_release)
        if phase=='maintenance':
            need(self.w==writers.capture(self.mail,services.rows(),self.m,self.peer),
                 'PLATFORM_WRITER_DRIFT_BEFORE_MAINTENANCE')
            self.infra_status('new')
            self.work()
            self.renewal()
        need(runtime.validate_bindings(self.cfg,schema.passwords())==self.binding['runtime'],
             'PLATFORM_RUNTIME_CREDENTIAL_DRIFT')
        need(all(deploy.sha(evidence.protected_bytes(INPUT/k))==v
             for k,v in self.binding['files'].items()),'PLATFORM_INPUT_DRIFT')
        if phase not in ('admission','maintenance','traffic','schedulers'):
            self.barrier()
        if phase in ('shutdown','schema','adoption','payment-fence'):self.infra_status('fenced')
        if phase in ('peers','storage','shell','signer','hosting','acceptance','payment-open'):self.infra_status('ready')
        if phase in ('infra-replace','peers','storage','shell','signer','hosting','acceptance'):self.payment_status('fenced')

    def set_jobs(self,hold):
        before=self.review['jobs']
        goal=dict(before,**self.jobs.desired(before,'timer',True)) if hold else before
        for job in ('timer','weekly'):
            state=self.jobs.state()
            need(all(state[k]==before[k] for k in ('cron','units')),'PLATFORM_JOBS_DRIFT')
            if state[job]!=goal[job] or job=='timer' and state['enabled']!=goal['enabled']:
                event=('hold-' if hold else 'restore-')+job
                if event not in self.events:self.record(event,state)
                self.jobs.set(job,before,hold)
        if hold:self.jobs.wait()
        need(self.jobs.state()==goal,'PLATFORM_SCHEDULER_POSTCONDITION')
        return goal

    def payment_status(self,target):
        doc=dict(id=self.approval,intent=dict(owner=self.release['payment']))
        state=payment.status(self.hk,self.financial,doc)
        need(state['state']==target and state['admissions']==0,'PLATFORM_PAYMENT_FENCE')
        return state

    def payment_change(self,operation,target):
        event='platform-payment-'+operation
        if event not in self.events:
            self.financial.verify_login()
            self.financial.verify_no_competing(None if target=='fenced' else self.approval)
            if target=='released':self.payment_status('fenced')
            self.record(event,dict(token=self.approval))
            self.barrier()
            self.financial.call(operation,self.approval)
        return self.payment_status(target)

    def state(self):
        state=storage.load_state(deploy,self.path)
        if state:need(state['plan']==self.binding['storage'],'PLATFORM_STORAGE_PLAN_DRIFT')
        return state

    def admit(self):
        runtime.networks(self.cfg,self.events,self.record)
        need(self.w==writers.capture(self.mail,services.rows(),self.m,self.peer),'PLATFORM_WRITER_BASELINE')
        self.infra_status('new')
        self.work()
        for action in ('reserve','stage-first'):
            storage.transition(deploy,self.plan,action,self.engine,self.path)
        slots=self.review['slots']
        need({n:ref for f in slots.values() for n,ref in f['projection']['requested'].items()}
             ==runtime.admission_targets(self.cfg,self.release),'PLATFORM_ADMISSION_TARGET_DRIFT')
        self.hk.platform_release_slots(deploy.BASE,*self.ctx,self.release['revision'],self.approval,
                                       slots,self.binding['storage'],checks.D)
        self.engine.platform_slots=slots
        storage.transition(deploy,self.plan,'stage-consumers',self.engine,self.path)
        state=self.state()
        self.engine.preflight(state['current'],state['pending'])
        self.engine.verify_admitted(storage.first_admission_ids(state,self.cfg))
        self.database.verify_source()
        ids=runtime.stage(self.hk,self.ctx,self.review['peers'],self.record,self.events,slots)
        if 'platform-admitted' not in self.events:self.record('platform-admitted',ids)
        need(ids==self.proofs['platform-admitted'],'PLATFORM_ADMISSION_DRIFT')
        return ids

    def drained(self):
        self.barrier()
        self.infra_status('fenced')
        writers.verify_web(self.w,self.mail,services.rows(),db.query(coordinated.SESSIONS))

    def candidate_guard(self):
        self.barrier()
        self.infra_status('ready')
        self.payment_status('fenced')

    def replace(self):
        plan=self.review['peers']
        def admission(name,p,i):
            state=self.state()
            need(state['phase']=='drained' and state['combinedDrain']==self.binding['storage']
                 and self.proofs['platform-admitted'][p['candidate']]==i,'PLATFORM_RESERVATION_DRIFT')
        def ready(name,identity):
            if name==services.ACCOUNTS:self.hk.accounts_direct_health(services.rows()[name])
            if name==services.PAYMENT:self.payment_status('fenced')
        return peers.replace(plan,digest(plan),self.proofs['platform-admitted'],
            assert_guard=self.candidate_guard,assert_admission=admission,assert_ready=ready,
            record=self.record,events=self.events,proofs=self.proofs)

    def startup(self):
        state=self.state()
        self.candidate_guard()
        if state['phase']!='remote':
            review=evidence.read(INPUT/'storage-review.json')
            need(deploy.sha(evidence.protected_bytes(INPUT/'storage-reconciliation.json'))==review['reviewSha256'],
                 'PLATFORM_STORAGE_RECONCILIATION')
            storage.transition(deploy,self.plan,'activate',self.engine,self.path,review)
        state=self.state()
        need(state['phase']=='remote' and state['current']==self.plan['target'],'PLATFORM_STORAGE_SETTLEMENT')
        self.candidate_guard()
        return dict(seal=state['seal'])

    def signer(self):
        self.candidate_guard()
        state=self.state()
        self.engine.prepare_closed_hosting(self.cfg)
        pin=self.release['images']['ingress-signer']
        request=evidence.read(INPUT/'signer-request.json')
        receipt=evidence.read(INPUT/'signer-drain.json')
        approval=receipt['plan']
        event='platform-signer-intent'
        need(re.fullmatch(storage.HEX,approval) and request['revision']==pin['revision']
             and set(request['changes'])=={storage.SIGNER}
             and request['changes'][storage.SIGNER]['ref']==pin['image']
             and request['changes'][storage.SIGNER]['run_id']==pin['run'],
             'PLATFORM_SIGNER_REVIEW')
        proof=dict(approval=approval,request=digest(request),receipt=digest(receipt))
        if event not in self.events:
            need(state['current']==self.plan['target'] and
                 companions.digest(companions.plan(self.hk,self.ctx,state,request,self.engine))==approval,
                 'PLATFORM_SIGNER_PLAN')
            self.record(event,proof)
        need(self.proofs[event]==proof,'PLATFORM_SIGNER_DRIFT')
        def guard():
            self.candidate_guard()
            self.engine.assert_closed_hosting()
        guard()
        companions.execute(deploy,self.hk,self.ctx,self.engine,request,approval,receipt,guard=guard)
        guard()
        return self.check_signer(self.state())

    def check_signer(self,state):
        import copy
        expected=copy.deepcopy(self.plan['target'])
        pin=self.release['images']['ingress-signer']
        expected['config']['companions'][storage.SIGNER].update(ref=pin['image'],revision=pin['revision'])
        row=services.rows()[storage.SIGNER]
        need(state['phase']=='remote' and state['current']==expected and
             state['companionPlan']==self.proofs['platform-signer-intent']['approval'] and
             row['Id']==state['instances'][storage.SIGNER] and row['Config']['Image']==pin['image'] and
             row['HostConfig']['PortBindings']==services.expected_bindings(storage.SIGNER) and
             storage.healthy(row),'PLATFORM_SIGNER_POSTCONDITION')
        return dict(seal=state['seal'],identity=writers.identity(row))

    def open_hosting(self):
        self.candidate_guard()
        state=self.state()
        self.check_signer(state)
        event='platform-hosting-open-intent'
        if event not in self.events:
            doc=evidence.read(INPUT/'hosting-open.json')
            need(doc['main']==schema.RELEASE and doc['action']=='open' and doc['target']=='private'
                 and doc['generation']==2,'PLATFORM_HOSTING_SCOPE')
            review=hosting.plan(self.engine,self.ctx,state,doc,db.query)
            hosting.attestations(self.hk,INPUT/'hosting-evidence',review,self.ctx[1])
            self.record(event,review)
            self.candidate_guard()
            need(time.time()<review['expires'] and self.state()==state,'PLATFORM_HOSTING_REVIEW_EXPIRED')
            db.psql(hosting.transaction(review),write=True)
        review=self.proofs[event]
        pin=hosting.digest(review)
        need(db.query("SELECT evidence FROM public.\"ZoeHostingTransition\" WHERE digest='"+pin+"'")==review,
             'PLATFORM_HOSTING_OUTCOME_REVIEW')
        hosting.verify_open(self.engine,review,db.query)
        return dict(receipt=pin)

    def accepted(self):
        state=self.state()
        self.check_signer(state)
        self.engine.closed_hosting=None
        self.engine.preflight(state['current'],state['current'])
        need(self.engine.accept(state['current'])==state['instances'],'PLATFORM_COHORT_DRIFT')
        hosting.verify_open(self.engine,self.proofs['platform-hosting-open-intent'],db.query)
        live=services.rows()
        for n,p in self.review['peers']['services'].items():
            row=peers.candidate_identity(n,live[n],p,self.proofs['platform-admitted'][p['candidate']])
            need(row==self.proofs['platform-peer-started:'+n],'PLATFORM_PEER_DRIFT')
        for n in (writers.SHELL,writers.RECEIVER):
            need(writers.identity(live[n])==self.proofs['accepted:'+n] and services.healthy(live[n]),
                 'PLATFORM_AUXILIARY_DRIFT')
        if 'platform-payment-finish' in self.events:
            self.payment_status('released')
            services.probes(self.scope['stripe_ip'])
        self.renewal()
        routes=runtime.ai_capabilities(live,self.ai_routes)
        return dict(storage=state['seal'],hosting=3,ai=routes)

    def execute(self,phase):
        if phase=='admission':return self.admit()
        if phase=='maintenance':
            self.set_jobs(True)
            self.edge.transition('fenced',approval=digest(self.edge.plan),assert_guard=self.held,
                                 record=self.record,events=self.events)
            return self.edge.pins['fenced']
        if phase.startswith('infra-'):
            name=phase.removeprefix('infra-')
            def guard():
                self.barrier()
                if name=='replace':self.payment_status('fenced')
                if name=='open':
                    self.payment_status('released')
                    self.accepted()
            infra.phase(self.peer_dir,self.m,self.peer,self.w,name,assert_guard=guard,
                        record=self.record,events=self.events)
            return self.proofs[infra.event(name,'verified')]
        if phase=='shutdown':
            def closed():
                self.ingress_closed()
                self.held()
                self.renewal()
                self.infra_status('fenced')
            writers.shutdown(self.w,self.mail,assert_closed=closed,assert_workload=self.work,
                             record=self.record,events=self.events)
            self.drained()
            return digest(self.w)
        if phase=='schema':
            writers.run_schema(spec.ROOT,self.database,plan=self.w,mail_manifest=self.mail,
                peer_directory=self.peer_dir,peer_manifest=self.m,peer_scope=self.peer,
                storage_plan=self.plan,storage_engine=self.engine,storage_path=self.path,
                assert_ingress=self.ingress_closed,assert_jobs=self.held,assert_renewal=self.renewal,
                assert_workload=self.work,record=self.record,events=self.events)
            return schema.INVENTORY_SHA
        if phase=='adoption':
            return schema.adoption(spec.ROOT,self.release['database']['adoption'],
                assert_fenced=self.drained,record=self.record,events=self.events,proofs=self.proofs)
        if phase=='payment-fence':return self.payment_change('begin','fenced')
        if phase=='peers':return self.replace()
        if phase=='storage':return self.startup()
        if phase=='shell':
            self.candidate_guard()
            result={}
            for name,fn,args in [(writers.SHELL,runtime.shell_start,(self.review['shell'],self.state()['consumerAdmission'])),
                                 (writers.RECEIVER,runtime.receiver,(self.w,))]:
                key='accepted:'+name
                value=fn(*args,events=self.events,record=self.record,guard=self.candidate_guard)
                if key not in self.events:self.record(key,value)
                need(self.proofs[key]==value,'PLATFORM_AUXILIARY_DRIFT')
                result[name]=value
            return result
        if phase=='signer':
            runtime.ai_capabilities(services.rows(),self.ai_routes)
            return self.signer()
        if phase=='hosting':return self.open_hosting()
        if phase=='acceptance':return self.accepted()
        if phase=='payment-open':
            self.accepted()
            return self.payment_change('finish','released')
        if phase=='traffic':
            def ready():
                self.held()
                self.infra_status('opened')
                self.payment_status('released')
                self.accepted()
            self.edge.transition('original',approval=digest(self.edge.plan),assert_guard=ready,
                                 record=self.record,events=self.events)
            return self.edge.pins['original']
        need(phase=='schedulers' and self.edge.state()==('original','original'),'PLATFORM_TRAFFIC_DRIFT')
        self.infra_status('opened')
        self.accepted()
        return self.set_jobs(False)


def status(journal):
    result=journal.status()
    if journal.doc:
        result['lastEvent']=next((e['event'] for e in reversed(journal.doc.get('events',[]))),None)
        result['recovery']='forward-only' if any(
            r['event']=='platform-schema-intent' for r in journal.doc.get('events',[])) else 'verify-before-resume'
        state=storage.load_state(deploy,deploy.BASE/'storage-transition.json')
        if state:
            result['storage']={k:state.get(k) for k in ('phase','seal','plan','challenge')}
    return result


def admission_guard(hk,journal,action,approval):
    active=hk.engine.pending_release_admission(deploy.BASE)
    if active is None:return
    # Only the exact interrupted companion step may resume its own reservation.
    # The companion adapter rechecks the entire intent before any Docker call.
    doc=journal.doc or {}
    owner=active['intent'].get('owner') or {}
    need(action in ('resume','recover') and doc.get('plan_hash')==approval and
         (doc.get('pending') or {}).get('phase')=='signer' and
         owner.get('kind')=='hosting-companions' and
         [e['proof']['approval'] for e in doc.get('events',[]) if e['event']=='platform-signer-intent']
             ==[owner.get('plan_sha256')],'PLATFORM_FOREIGN_ADMISSION')


def main(argv):
    parser=argparse.ArgumentParser(prog='deploy.sh platform')
    parser.add_argument('action',choices=['plan','activate','status','resume','recover'])
    parser.add_argument('--approve-plan')
    parser.add_argument('--offline',action='store_true')
    args=parser.parse_args(argv)
    release=spec.manifest()
    if args.offline:
        need(args.action=='plan' and not args.approve_plan,'PLATFORM_OFFLINE_PLAN_ONLY')
        print(json.dumps(dict(manifest=release,manifest_sha256=digest(release),
                              live_plan=False,activation_authorized=False),sort_keys=True,indent=2))
        return
    need(os.geteuid()==0,'PLATFORM_WEB_OPERATOR_REQUIRED')
    os.umask(0o077)
    if args.action=='status':
        if not os.path.lexists(DIRECTORY):
            print(json.dumps(dict(state='absent')))
            return
        private(DIRECTORY,True)
        print(json.dumps(status(Journal(DIRECTORY,spec.PHASES)),sort_keys=True))
        return
    hk=checks.host_housekeeper()
    fd=hk.engine.acquire_deployment_lock(deploy.BASE)
    try:
        DIRECTORY.mkdir(mode=0o700,exist_ok=True)
        private(DIRECTORY,True)
        j=Journal(DIRECTORY,spec.PHASES)
        admission_guard(hk,j,args.action,args.approve_plan)
        if args.action in ('activate','plan'):
            need(not j.doc,'PLATFORM_EXISTING_JOURNAL')
            host=Host(release)
            if args.action=='plan':
                print(json.dumps(dict(plan_sha256=digest(host.review),plan=host.review),sort_keys=True))
                return
            j.begin(host.review,args.approve_plan)
        else:
            need(j.doc and j.doc['plan_hash']==args.approve_plan,'PLATFORM_RESUME_APPROVAL')
            if j.status()['state']=='complete':
                print(json.dumps(status(j)))
                return
            host=Host(release,j.doc['plan'])
            if args.action=='recover':
                # Recovery reconciles the pending phase against live state.
                # It cannot clear tickets, replace an unknown writer or undo SQL.
                need(j.doc['pending'],'PLATFORM_NO_PENDING_EFFECT_USE_RESUME')
        print(json.dumps(Transaction(j,host).run(),sort_keys=True))
    finally:
        os.close(fd)


def cli(argv):
    try:
        main(argv)
    except Exception as exc:
        # A subprocess error may include sensitive command arguments.
        reason=str(exc) if type(exc) is RuntimeError else type(exc).__name__
        if isinstance(exc,FileNotFoundError) and exc.filename:
            reason='MISSING_INPUT:'+Path(exc.filename).name
        if not re.fullmatch(r'[A-Za-z0-9_.:/-]{1,180}',reason):reason='PLATFORM_CHECK_FAILED'
        raise SystemExit(reason) from None
