"""Explicit operator recovery of a failed initial renewal before owner transfer.

Reuses the *bound* immutable routine package, never replaces it or retries
an uncertain handoff. Only the original retained Runner gate and original
stopped editor may be restored. All partial recovery outcomes require review.
"""
import argparse, hashlib, json, os, pathlib, re, shlex, stat, sys

P=pathlib.Path
HEX=re.compile(r'[a-f0-9]{64}')
INFRA_EVENTS=['old-runner-admission-close-intent','old-runner-admission-closed',
              'preview-drain-progress','old-runner-drain-verified','renewal-handoff-infra-intent']
WEB_EVENTS=['maintenance-started','stop-intent','stopped','infra-phase-submit',
            'infra-phase-verified','renewal-handoff-requested']


def need(ok, code):
    if not ok: raise RuntimeError(code)


CONTROL_EVENTS=['occupied-control-'+x for x in ('install-intent','installed','keys-intent','keys-selected','worker-protocol-proved','revoke-intent','predecessor-revoked','predecessor-drained','enrolled-worker-retained')]


def history(v, role, doc, enrolled=False):
    """Accept only the two explicitly reviewed pre-owner-transfer histories."""
    need(v['status']=='blocked' and v.get('prior')=='new' and v['role']==role,
         'PREWRITE_RECOVERY_JOURNAL_STATE')
    need(not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','restored','restored_mode')),
         'PREWRITE_RECOVERY_LATER_MUTATION')
    events=v['events']; names=[e['event'] for e in events]
    if role=='infra':
        # An already-idle Runner emits no progress event. Only the exact
        # legacy unsupported event at the reviewed position is optional.
        prefix=INFRA_EVENTS if names[2:3]==['preview-drain-progress'] else INFRA_EVENTS[:2]+INFRA_EVENTS[3:]
        drain_index=len(prefix)-2
        need(v['phase']=='fence' and v['error']=='ROUTINE_RENEWAL_HANDOFF_REVIEW' and
             (set(v.get('renewal_handoff',{}))=={'phase','plan','control'} and v['renewal_handoff']['phase']=='control-enrolled' if enrolled else v.get('renewal_handoff')=={'phase':'running'}) and names==prefix+(CONTROL_EVENTS if enrolled else []) and
             doc['component_selected'] is False and not doc['evidence'].get('renewal_retained_infra'),
             'PREWRITE_RECOVERY_INFRA_HISTORY')
        row=doc['baseline']['zoebuild-runner-runner-1']; ident=row['id']
        need(events[0]['details']=={'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission',
                                    'marker':{'gid':0,'uid':0,'mode':0o444}} and
             events[1]['details']=={'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission'} and
             (drain_index==2 or events[2]['details']=={'state':'unsupported'}) and
             events[drain_index]['details']=={'id':ident,'zero_samples':3} and events[drain_index+1]['details']=={},
             'PREWRITE_RECOVERY_INFRA_EVIDENCE')
    else:
        need(role=='web' and v['phase']=='deploy' and v['error']=='RENEWAL_PEER_CLOSED' and
             names==WEB_EVENTS+(['renewal-standby-start-intent'] if enrolled else []) and 'renewal_handoff' not in v and
             doc['evidence'].get('ingress_enrolled') is False and not doc['evidence'].get('renewal_retained_web'),
             'PREWRITE_RECOVERY_WEB_HISTORY')
        row=doc['baseline']['zoebuild-web-zoebuild-1']; ident=row['id']; stop=events[2]['details']
        need(events[0]['details']=={} and events[1]['details']=={
            'name':'zoebuild-web-zoebuild-1','id':ident,'restart_policy':row['restart_policy']} and
            set(stop)=={'name','id','exit_code'} and stop['name']=='zoebuild-web-zoebuild-1' and
            stop['id']==ident and type(stop['exit_code']) is int and
            events[3]['details']==events[4]['details']=={'phase':'fence'} and
            set(events[5]['details'])=={'coverage'} and HEX.fullmatch(events[5]['details']['coverage']),
            'PREWRITE_RECOVERY_WEB_EVIDENCE')


def bound_package(run_id, tool):
    # Authenticate the package before importing it, including all its modules.
    import io, zipfile
    need(HEX.fullmatch(run_id) and HEX.fullmatch(tool), 'PREWRITE_RECOVERY_PIN')
    d=P('/var/lib/zoebuild-deploy/runs')/run_id; code=d/('routine-code-'+tool)
    for p in (P('/var/lib/zoebuild-deploy'),d.parent,d,code):
        s=p.lstat(); need(p.resolve()==p and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077,
                         'PREWRITE_RECOVERY_PACKAGE_DIRECTORY')
    def private(p):
        s=p.lstat();need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o077 and s.st_nlink==1,
                         'PREWRITE_RECOVERY_PACKAGE_FILE');return p.read_bytes()
    raw=private(code/'package.zip');need(len(raw)<=2097152 and hashlib.sha256(raw).hexdigest()==tool,
                                         'PREWRITE_RECOVERY_PACKAGE_SHA')
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        names=z.namelist();need(len(names)==len(set(names)) and all(re.fullmatch(r'[a-zA-Z0-9_.-]+',n) and n not in ('.','..','package.zip') for n in names) and
                               set(x.name for x in code.iterdir())==set(names)|{'package.zip'},'PREWRITE_RECOVERY_PACKAGE_INVENTORY')
        for n in names:need(private(code/n)==z.read(n),'PREWRITE_RECOVERY_PACKAGE_DRIFT')
    return code


def report_key_shape(raw):
    # Only options and key type; never emit a key blob or comment.
    for line in raw.decode('utf-8').splitlines():
        if not line.strip() or line.lstrip().startswith('#'):continue
        match=re.search(r'(?:^|[ \t])(ssh-ed25519|ssh-rsa|ecdsa-sha2-[A-Za-z0-9-]+)[ \t]+[^ \t]+',line)
        if not match:
            print('ORIGINAL_KEY_OPTION_SHAPE=UNRECOGNIZED',flush=True);continue
        prefix=line[:match.start()].strip()
        # The known key format contains the pinned controller forced command;
        # otherwise don't echo arbitrary option strings.
        if len(prefix)<=512 and re.fullmatch(r'[A-Za-z0-9_.,:/=\-\" \t*?!@\[\]]*',prefix) and '/production_hosted_control.py' in prefix:
            print('ORIGINAL_KEY_OPTION_SHAPE='+json.dumps({'options':prefix,'type':match.group(1)}),flush=True)
        else:print('ORIGINAL_KEY_OPTION_SHAPE=REDACTED type='+match.group(1),flush=True)


def remote(role, action, rid, tool, count, fingerprint, enrolled=False):
    need(os.geteuid()==0,'PREWRITE_RECOVERY_ROOT');os.umask(0o077)
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, coordinator_peer as peer
    import renewal_control_transition as control, hosting_upgrade as hosting
    import renewal_coordinator as renewal, renewal_web_proof as web
    d,m,cfg,pins,actual,s,doc=tx.routine_context()
    need(actual==role and s['run_id']==rid and renewal.settings(cfg) is not None and
         cfg['runtime_policy']['custom_domains'] is False and cfg['runner'] is None and not cfg.get('hosting_plan'),
         'PREWRITE_RECOVERY_BOUND_SCOPE')
    engine,c,co,admission,a,app=tx.routine_modules()
    fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,s,cfg)
        v=tx.routine_state(d,s,role);history(v,role,doc,enrolled);tx.routine_rollback_migration_guard(v)
        need(not any(co.unit_active(tx.routine_unit(s,role,phase)) for phase in ('deploy','rollback','fence','replace','open','restore','restore-open')),
             'PREWRITE_RECOVERY_UNIT_ACTIVE')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc);tx.routine_plan_files(c,co,doc)
        record=tx.routine_record(d,v)
        def archive():
            raw=(d/'routine-journal.json').read_bytes();need(json.loads(raw)==v,'PREWRITE_RECOVERY_JOURNAL_DRIFT')
            digest=tx.sha(raw);peer.install_exact(d/('routine-renewal-prewrite-'+digest+'.json'),raw)
            record('renewal-prewrite-recovery-intent',{'archive_sha256':digest,'previous_error':v['error']})
            return digest
        if role=='infra':
            need(action=='restore','PREWRITE_RECOVERY_ACTION')
            expected=doc['evidence']['retained_hosting'];old=P(expected['controller']);entry=old/control.CONTROL
            def fenced_runner():
                tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,(co.RUNNER,))
                row=tx.routine_row(c,co,doc,co.RUNNER);b=doc['baseline'][co.RUNNER]
                need(tx.routine_healthy(row) and row['State']['StartedAt']==b['started_at'] and
                     row['RestartCount']==b['restart_count'] and row['HostConfig']['RestartPolicy']==b['restart_policy'] and
                     admission.old_path(row)==admission.HOST and not admission.check_dir(admission.HOST) and admission.old_snapshot(c,row,False),
                     'PREWRITE_RECOVERY_RUNNER_DRIFT')
                user,executor=a.rootless(c,'zoebuild-exec')
                need(user.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),'ENROLLED_RECOVERY_EXECUTOR_DRIFT')
                need(control.owner_is_worker() and not os.path.lexists(d/'renewal-owner-transition'),'ENROLLED_RECOVERY_OWNER_DRIFT')
                return row
            def guard():
                row=fenced_runner()
                if enrolled:
                    need(engine.read(d/'occupied-renewal-control/journal.json')['phase']=='rolled-back','ENROLLED_RECOVERY_CONTROL_NOT_RESTORED')
                else:
                    need(not os.path.lexists(d/'occupied-renewal-control'),'PREWRITE_RECOVERY_TRANSITION_PRESENT')
                need(control.owner_is_worker() and stat.S_IMODE(hosting.safe_file(entry,(0,)).st_mode)==0o644 and
                     hosting.retained_platform_snapshot(c,m,verify=True)==expected,'PREWRITE_RECOVERY_HOSTING_DRIFT')
                tx.routine_executor(c,co,a,new,doc)
                return row
            digest=None
            if enrolled:
                import renewal_owner_transition as owner
                handoff=v['renewal_handoff'];plan=handoff['plan'];receipt=handoff['control']
                need(plan['expected']==expected,'ENROLLED_RECOVERY_PLAN_DRIFT')
                need(all(e['details']=={} for e in v['events'][-len(CONTROL_EVENTS):]),'ENROLLED_RECOVERY_EVENT_DRIFT')
                fenced_runner();owner.enrolled(c,m,plan,receipt,d)
                need(hosting.retained_platform_snapshot(c,m,verify=True,additional_control=P(plan['new_controller']))==receipt['retained'],'ENROLLED_RECOVERY_HOSTING_DRIFT')
                digest=archive()
                control.rollback(c,m,plan,d,fenced_runner,record)
                print('ORIGINAL_HOSTING_CONTROL_RESTORED=PASS',flush=True)
            row=guard()
            publisher,_=a.rootless(c,'zoebuild-publish')
            auth=P(publisher.pw_dir)/'.ssh/authorized_keys';raw=auth.read_bytes()
            need(tx.sha(raw)==expected['configSha256'][str(auth)],'PREWRITE_RECOVERY_KEY_DRIFT')
            report_key_shape(raw)
            # Prove the unchanged original worker is still renewing the retained
            # grant before reopening customer admission.
            control.fresh_grants(publisher,old,expected['active'])
            tx.routine_live_config(c,co,new,doc,co.RUNNER,'old',v);row=guard();digest=digest or archive()
            svc=co.service(doc,co.RUNNER)
            admission.change_gate(c,dict(svc,candidate_image_id=row['Image']),row['Id'],True,guard,record)
            need(control.owner_is_worker() and hosting.retained_platform_snapshot(c,m,verify=True)==expected,
                 'PREWRITE_RECOVERY_FINAL_HOSTING')
            # Archive retains the exact failed handoff. Clear only its unresolved
            # active marker only after the original control state is proved.
            proof=dict(v,status='rolled-back',restored_mode='old');proof.pop('renewal_handoff')
            status,active,_=tx.routine_infra_proof(d,m,cfg,pins,role,s,doc,proof)
            need(status=='rolled-back' and not active,'PREWRITE_RECOVERY_INFRA_FINAL_PROOF')
            record('renewal-prewrite-original-admission-restored',{'archive_sha256':digest,'owner':'worker'})
            v['renewal_handoff_rolled_back_control' if enrolled else 'renewal_handoff_aborted_before_control_write']=v.pop('renewal_handoff')
            tx.routine_save(d,v,status='rolled-back',restored_mode='old',finished=engine.now())
            print('ORIGINAL_RUNNER_ADMISSION_RESTORED=PASS',flush=True)
        else:
            need(action in ('check','restore'),'PREWRITE_RECOVERY_ACTION')
            def guard():
                tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,(co.WEB,))
                row=tx.routine_row(c,co,doc,co.WEB);b=doc['baseline'][co.WEB];st=row['State']
                need(co.stopped(row) and st['Status']=='exited' and st['StartedAt']==b['started_at'] and
                     st['ExitCode']==v['events'][2]['details']['exit_code'] and row['RestartCount']==b['restart_count'] and
                     not st.get('OOMKilled') and not st.get('Paused'),'PREWRITE_RECOVERY_EDITOR_DRIFT')
                web.original_worker(renewal.worker_identity(doc))
                names=c.out(c.D+['ps','-a','--filter','label=com.docker.compose.service=zoebuild-hosted-renewal','--format','{{.ID}}'])
                need(not names and not c.out(c.D+['ps','-a','--filter','name=^/'+web.SERVICE+'$','--format','{{.ID}}']),'PREWRITE_RECOVERY_UNEXPECTED_RENEWAL_SERVICE')
                need(tx.routine_workload_idle(co,doc) and tx.checkpoint(co)=={'count':count,'fingerprint':fingerprint},
                     'PREWRITE_RECOVERY_CHECKPOINT_OR_WORKLOAD_DRIFT')
                tx.routine_ledger(c,co,a,new,doc)
                return row
            if enrolled:need(v['events'][-1]['details']=={'image':cfg['app']},'ENROLLED_RECOVERY_STANDBY_IMAGE')
            guard();r=tx.routine_rpc(d,m,s)
            need(r['status']==('blocked' if action=='check' else 'rolled-back') and not r['active'],
                 'PREWRITE_RECOVERY_REMOTE_STATE')
            if action=='check':print('WEB_ORIGINAL_RECOVERY_PREFLIGHT=PASS',flush=True);return
            guard();digest=archive()
            # Reuse canonical start/health/restart-policy restoration. Do not
            # stop or recreate any unaffected service or run migrations.
            tx.routine_start_original(c,co,doc,co.WEB,record)
            engine.health('web');tx.routine_retained(c,doc,(co.WEB,));tx.routine_live_config(c,co,new,doc,co.WEB,'old',v)
            tx.routine_ledger(c,co,a,new,doc)
            need(tx.routine_rpc(d,m,s)['status']=='rolled-back','PREWRITE_RECOVERY_FINAL_INFRA_STATE')
            record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,'customer_acceptance':False,
                                             'renewal_prewrite_archive_sha256':digest})
            tx.routine_save(d,v,status='rolled-back',finished=engine.now())
            print('ORIGINAL_EDITOR_RESTORED=PASS',flush=True)
    finally:os.close(fd)


def selftest():
    import copy, contextlib, io
    def ev(name,details):return {'event':name,'details':details}
    ident='a'*64;policy={'Name':'unless-stopped','MaximumRetryCount':0}
    infra={'role':'infra','status':'blocked','prior':'new','phase':'fence','error':'ROUTINE_RENEWAL_HANDOFF_REVIEW','renewal_handoff':{'phase':'running'},'events':[
        ev(INFRA_EVENTS[0],{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission','marker':{'gid':0,'uid':0,'mode':0o444}}),
        ev(INFRA_EVENTS[1],{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission'}),ev(INFRA_EVENTS[2],{'state':'unsupported'}),ev(INFRA_EVENTS[3],{'id':ident,'zero_samples':3}),ev(INFRA_EVENTS[4],{})]}
    web={'role':'web','status':'blocked','prior':'new','phase':'deploy','error':'RENEWAL_PEER_CLOSED','events':[
        ev(WEB_EVENTS[0],{}),ev(WEB_EVENTS[1],{'name':'zoebuild-web-zoebuild-1','id':ident,'restart_policy':policy}),
        ev(WEB_EVENTS[2],{'name':'zoebuild-web-zoebuild-1','id':ident,'exit_code':1}),ev(WEB_EVENTS[3],{'phase':'fence'}),ev(WEB_EVENTS[4],{'phase':'fence'}),ev(WEB_EVENTS[5],{'coverage':'b'*64})]}
    doc={'component_selected':False,'evidence':{'ingress_enrolled':False},'baseline':{n:{'id':ident,'restart_policy':policy} for n in ('zoebuild-runner-runner-1','zoebuild-web-zoebuild-1')}}
    rejects=0
    for v in (infra,web):
        history(v,v['role'],doc)
        for edit in (lambda x:x.update(status='running'),lambda x:x.update(checkpoint={}),lambda x:x.update(error='OTHER'),lambda x:x['events'].append(ev('keys-intent',{})),lambda x:x['events'][1]['details'].update(id='c'*64),lambda x:x['events'].pop(),lambda x:x.update(prior='blocked')):
            bad=copy.deepcopy(v);edit(bad)
            try:history(bad,v['role'],doc)
            except RuntimeError:rejects+=1
            else:raise AssertionError('accepted invalid history')
    bad=copy.deepcopy(infra);bad['renewal_handoff']['phase']='control-enrolled'
    try:history(bad,'infra',doc)
    except RuntimeError:rejects+=1
    else:raise AssertionError('accepted later handoff')
    later=copy.deepcopy(infra);later['renewal_handoff']={'phase':'control-enrolled','plan':{},'control':{}};later['events'] += [ev(n,{}) for n in CONTROL_EVENTS]
    later_web=copy.deepcopy(web);later_web['events'].append(ev('renewal-standby-start-intent',{'image':'fixture'}))
    for x in (later,later_web):
        history(x,x['role'],doc,True)
        for edit in (lambda v:v['events'].append(ev('renewal-owner-switch-intent',{})),lambda v:v.update(checkpoint={}),lambda v:v['events'].pop()):
            bad=copy.deepcopy(x);edit(bad)
            try:history(bad,bad['role'],doc,True)
            except RuntimeError:rejects+=1
            else:raise AssertionError('accepted later mutation')
        try:history(x,x['role'],doc)
        except RuntimeError:rejects+=1
        else:raise AssertionError('accepted enrolled history in prewrite mode')
    # Exercise both exact journal shapes, including the observed live idle
    # sequence. Do not accept missing drain evidence or arbitrary progress.
    for fixture,enrolled in ((infra,False),(later,True)):
        idle=copy.deepcopy(fixture);del idle['events'][2]
        history(idle,'infra',doc,enrolled)
        for edit in (lambda x:x['events'][2]['details'].update(zero_samples=2),
                     lambda x:x['events'][2]['details'].update(id='c'*64),
                     lambda x:x['events'].insert(2,ev('preview-drain-progress',{'state':'drained'})),
                     lambda x:x['events'].insert(3,ev('preview-drain-progress',{'state':'unsupported'})),
                     lambda x:x['events'].pop(2),
                     lambda x:x['events'].insert(2,ev('preview-drain-progress',{'state':'unsupported'})) or x['events'].insert(2,ev('preview-drain-progress',{'state':'unsupported'}))):
            bad=copy.deepcopy(idle);edit(bad)
            try:history(bad,'infra',doc,enrolled)
            except RuntimeError:rejects+=1
            else:raise AssertionError('accepted invalid idle history')
    buf=io.StringIO()
    with contextlib.redirect_stdout(buf):report_key_shape(b'restrict,command="/usr/bin/python3 -B /opt/zoebuild-hosting-aaaaaaaaaaaaaaaa/production_hosted_control.py --ssh" ssh-ed25519 SECRET_BLOB comment\n')
    need('SECRET_BLOB' not in buf.getvalue() and 'comment' not in buf.getvalue() and 'restrict' in buf.getvalue(),'PREWRITE_RECOVERY_REDACTION_TEST')
    print('RENEWAL_PREWRITE_RECOVERY_SELF_TEST=PASS positive=6 negative='+str(rejects)+' redaction=1 NO_HOST_ACCESS=YES')


# Retained renewal review is intentionally read-only. It does not authorize
# the older initial-enrollment recovery path or clear an uncertain journal.
def retained_review_history(v,role,doc):
    need(v.get('schema')==1 and v.get('role')==role and v.get('status')=='blocked' and v.get('prior')=='new','RETAINED_REVIEW_STATE')
    need(not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','restored','restored_mode','shared_web_process')),'RETAINED_REVIEW_LATER_MUTATION')
    events=v['events'];names=[e['event'] for e in events];evidence=doc['evidence']
    if role=='infra':
        need(v.get('phase')=='fence' and v.get('error')=='ROUTINE_RENEWAL_HANDOFF_REVIEW' and v.get('renewal_handoff')=={'phase':'running'} and doc['component_selected'] is False and evidence.get('renewal_retained_infra') is True,'RETAINED_REVIEW_INFRA_SCOPE')
        # Exact observed idle history; no owner switch or other mutation intent.
        need(names==INFRA_EVENTS[:2]+INFRA_EVENTS[3:],'RETAINED_REVIEW_INFRA_PREFIX')
        ident=doc['baseline']['zoebuild-runner-runner-1']['id']
        need([e['details'] for e in events]==[{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission','marker':{'gid':0,'uid':0,'mode':0o444}},{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission'},{'id':ident,'zero_samples':3},{}],'RETAINED_REVIEW_INFRA_EVIDENCE')
    else:
        need(role=='web' and v.get('phase')=='deploy' and v.get('error')=='RENEWAL_PEER_CLOSED' and 'renewal_handoff' not in v and doc['component_selected'] is True and evidence.get('ingress_enrolled') is True and isinstance(evidence.get('renewal_retained_web'),dict) and bool(evidence['renewal_retained_web']),'RETAINED_REVIEW_WEB_SCOPE')
        need(names==WEB_EVENTS[:1]+['ingress-close-intent','ingress-drained']+WEB_EVENTS[1:],'RETAINED_REVIEW_WEB_PREFIX')
        b=doc['baseline']['zoebuild-web-zoebuild-1'];signer=doc['baseline']['zoebuild-web-zoebuild-ingress-signer-1'];stop=events[4]['details'];coverage=events[7]['details']
        need([e['details'] for e in events[:4]]==[{}, {'previously_closed':False},{'id':signer['id']},{'name':'zoebuild-web-zoebuild-1','id':b['id'],'restart_policy':b['restart_policy']}], 'RETAINED_REVIEW_WEB_EVIDENCE')
        need(set(stop)=={'name','id','exit_code'} and stop['name']=='zoebuild-web-zoebuild-1' and stop['id']==b['id'] and type(stop['exit_code']) is int and events[5]['details']==events[6]['details']=={'phase':'fence'} and set(coverage)=={'coverage'} and HEX.fullmatch(coverage['coverage']),'RETAINED_REVIEW_WEB_EVIDENCE')


def retained_review_acl_sql(contract,role,flags):
    # Same effective ACL query as paired_upgrade_sql, but no GRANT, no
    # persistent role setting, and no write transaction. Only canonical
    # image-derived contracts validated by renewal_enrollment are accepted.
    need(role=='zoebuild_hosted_renewal' and contract['flags']==list(flags),'RETAINED_REVIEW_ACL_SCOPE')
    check=contract['sql'].replace('$1',"'"+json.dumps(contract['columns'],separators=(',',':'))+"'")
    acl=' AND '.join(["role='"+role+"'",*(k for k in flags if k not in ('default_read_only','transaction_read_only'))])
    return "BEGIN READ ONLY; SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='20s'; SET LOCAL ROLE "+role+"; SELECT ("+acl+") IS TRUE FROM ("+check+") reviewed; ROLLBACK;"


def retained_gate_commit(open_gate,final_proof,commit,close_gate):
    # A failed open or final proof must keep admission fenced. A terminal
    # journal write can itself have an uncertain outcome; do not issue a
    # second mutation after it. The exact history guard rejects blind retries.
    try:
        open_gate();final_proof()
    except BaseException:
        close_gate();raise
    commit()


def retained_review_remote(role,rid,tool,action="review",expected_coverage=None,expected_key=None):
    need(action in ("review","preflight","restore") and (action=="review" or (HEX.fullmatch(expected_coverage or "") and HEX.fullmatch(expected_key or ""))),"RETAINED_RESTORE_ACTION")
    need(action!="preflight" or role=="web","RETAINED_RESTORE_PREFLIGHT_ROLE")
    need(os.geteuid()==0,'RETAINED_REVIEW_ROOT');os.umask(0o077)
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as renewal
    import coordinator_peer as peer
    import renewal_enrollment as enrollment, renewal_web_proof as web
    import renewal_owner_transition as owner, renewal_control_transition as control
    d,m,cfg,pins,actual,s,doc=tx.routine_context()
    need(actual==role and s['run_id']==rid and renewal.settings(cfg) is not None and cfg['runner'] is None and not cfg.get('hosting_plan'),'RETAINED_REVIEW_BOUND_SCOPE')
    engine,c,co,admission,a,app=tx.routine_modules()
    # Do not create a new deployment lock or use a separate authority.
    tx.safe(engine.BASE/'deployment.lock');fd=engine.lock(engine.BASE/'deployment.lock')
    def step(label,fn):
        print('RETAINED_REVIEW_CHECK='+label,flush=True)
        value=fn();print('RETAINED_REVIEW_PASS='+label,flush=True);return value
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,s,cfg)
        v=tx.routine_state(d,s,role);step('exact-journal',lambda:retained_review_history(v,role,doc));tx.routine_rollback_migration_guard(v)
        need(not any(co.unit_active(tx.routine_unit(s,role,p)) for p in ('deploy','rollback','fence','replace','open','restore','restore-open')),'RETAINED_REVIEW_UNIT_ACTIVE')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc);step('plan-files',lambda:tx.routine_plan_files(c,co,doc))
        if role=='infra':
            expected=doc['evidence']['retained_hosting'];active=expected['active']
            def runner():
                tx.routine_retained(c,doc);row=tx.routine_row(c,co,doc,co.RUNNER);b=doc['baseline'][co.RUNNER]
                need(tx.routine_healthy(row) and row['State']['StartedAt']==b['started_at'] and row['RestartCount']==b['restart_count'] and row['HostConfig']['RestartPolicy']==b['restart_policy'] and admission.old_path(row)==admission.HOST and not admission.check_dir(admission.HOST) and admission.old_snapshot(c,row,False),'RETAINED_REVIEW_RUNNER_FENCE')
                u,ex=a.rootless(c,'zoebuild-exec');need(u.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(ex),'RETAINED_REVIEW_EXECUTOR_BUSY')
                tx.routine_live_config(c,co,new,doc,co.RUNNER,'old',v)
                return row
            step('original-runner-fenced',runner)
            step('original-independent-owner',lambda:renewal.existing_infra(c,new,cfg,expected))
            p,_=a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys';raw=auth.read_bytes()
            need(tx.sha(raw)==expected['configSha256'][str(auth)],'RETAINED_REVIEW_KEY_DRIFT')
            keys=[line for line in raw.decode().splitlines() if '--ssh-renewal"' in line];need(len(keys)==1,'RETAINED_REVIEW_KEY_SCOPE')
            key='ssh-ed25519 '+keys[0].split(' ssh-ed25519 ',1)[1];control.renewal_key(key);key_sha=tx.sha(key.encode())
            step('runner-fence-recheck',runner)
        else:
            active=tx.retained_active(doc['evidence']['retained_publications']);prior=doc['evidence']['renewal_retained_web'];renewal.check_retained_web_receipt(prior)
            b=doc['baseline'][co.WEB];stop=v['events'][4]['details'];signer=doc['baseline'][co.SIGNER];gate=(signer['id'],signer['image_id'],signer['started_at'],signer['restart_count'])
            def web_fence():
                tx.routine_retained(c,doc,(co.WEB,));row=tx.routine_row(c,co,doc,co.WEB);st=row['State']
                need(co.stopped(row) and st['Status']=='exited' and st['StartedAt']==b['started_at'] and st['ExitCode']==stop['exit_code'] and row['RestartCount']==b['restart_count'] and not st.get('OOMKilled') and not st.get('Paused'),'RETAINED_REVIEW_EDITOR_DRIFT')
                need(a.ingress_probe(c,gate)['drained'],'RETAINED_REVIEW_INGRESS_FENCE');need(tx.routine_workload_idle(co,doc),'RETAINED_REVIEW_WORKLOAD_DRIFT')
                web.original_worker(renewal.worker_identity(doc))
            step('original-editor-and-ingress-fenced',web_fence)
            need(v['events'][-1]['details']['coverage']==owner.route_coverage(active),'RETAINED_REVIEW_COVERAGE_DRIFT')
            def retained_service():
                need(renewal.existing_web(new,cfg,doc,active)==prior,'RETAINED_REVIEW_RENEWAL_SERVICE_DRIFT')
            step('original-renewal-service-and-credentials',retained_service)
            # The existing retained probe checks the protected environment and
            # image. Query its actual immutable contract in that same container.
            def acl():
                mode=prior.get('domain_mode','canonical');need(mode in ('canonical','paired'),'RETAINED_REVIEW_DOMAIN_MODE')
                js=enrollment.CONTRACT.replace('hostedRenewalColumns(false)','hostedRenewalColumns(true)') if mode=='paired' else enrollment.CONTRACT
                contract=enrollment.contract_check(json.loads(enrollment.out(enrollment.D+['exec','--user','node',prior['container']['id'],'node','-e',js],timeout=20)),mode=='paired')
                sql=retained_review_acl_sql(contract,enrollment.ROLE,enrollment.FLAGS)
                need(enrollment.psql(sql)=='t','RETAINED_REVIEW_ORIGINAL_ACL_DRIFT')
            step('original-restricted-role-acl',acl)
            step('platform-migration-ledger-unchanged',lambda:tx.routine_ledger(c,co,a,new,doc))
            # Diagnostic only: this callback is an early handoff prerequisite,
            # but failure here does not imply that the retained independent
            # supervisor has lost renewal ownership.
            try:step('original-worker-owner-protocol',lambda:renewal.worker_protocol(new,renewal.worker_identity(doc),'independent'))
            except Exception as exc:
                if action!='review':raise
                print('RETAINED_REVIEW_DIAGNOSTIC=worker-owner-protocol:'+retained_review_error(exc),flush=True)
            step('retained-service-recheck',retained_service);step('web-fence-recheck',web_fence);key_sha=prior['key_sha256']
        need(tx.routine_state(d,s,role)==v,'RETAINED_REVIEW_JOURNAL_DRIFT')
        coverage=owner.route_coverage(active)
        if action!='review':
            need((coverage,key_sha)==(expected_coverage,expected_key),'RETAINED_RESTORE_CROSS_HOST_DRIFT')
            def remote_state(status):
                r=tx.routine_rpc(d,m,s);need(r['status']==status and not r['active'],'RETAINED_RESTORE_REMOTE_STATE')
            if role=='web':step('restore-remote-state',lambda:remote_state('blocked' if action=='preflight' else 'rolled-back'))
            if action=='restore':
                record=tx.routine_record(d,v)
                def archive():
                    raw=(d/'routine-journal.json').read_bytes();need(json.loads(raw)==v,'RETAINED_RESTORE_JOURNAL_DRIFT')
                    digest=tx.sha(raw);peer.install_exact(d/('routine-renewal-prewrite-'+digest+'.json'),raw)
                    record('renewal-retained-recovery-intent',{'archive_sha256':digest,'previous_error':v['error']})
                    return digest
                if role=='infra':
                    def guard():
                        tx.routine_plan_files(c,co,doc);row=runner()
                        renewal.existing_infra(c,new,cfg,expected)
                        return row
                    row=guard();svc=dict(co.service(doc,co.RUNNER),candidate_image_id=row['Image']);digest=archive()
                    # Keep the unresolved marker until the original gate and owner are proved.
                    def open_gate():admission.change_gate(c,svc,row['Id'],True,guard,record)
                    def final_proof():
                        renewal.existing_infra(c,new,cfg,expected)
                        proof=dict(v,status='rolled-back',restored_mode='old');proof.pop('renewal_handoff')
                        status,live,_=tx.routine_infra_proof(d,m,cfg,pins,role,s,doc,proof)
                        need(status=='rolled-back' and not live,'RETAINED_RESTORE_INFRA_FINAL')
                    def commit():
                        record('renewal-retained-original-admission-restored',{'archive_sha256':digest,'owner':'independent'})
                        v['renewal_handoff_aborted_before_owner_write']=v.pop('renewal_handoff')
                        tx.routine_save(d,v,status='rolled-back',restored_mode='old',finished=engine.now())
                    def close_gate():
                        if admission.check_dir(admission.HOST):
                            def close_guard():
                                current=tx.routine_row(c,co,doc,co.RUNNER);need(current['Id']==row['Id'],'RETAINED_RESTORE_CLOSE_IDENTITY')
                            admission.change_gate(c,svc,row['Id'],False,close_guard,record)
                    retained_gate_commit(open_gate,final_proof,commit,close_gate)
                    print('ORIGINAL_RUNNER_ADMISSION_RESTORED=PASS',flush=True)
                else:
                    def retained_guard():
                        tx.routine_plan_files(c,co,doc);retained_service();acl();tx.routine_ledger(c,co,a,new,doc)
                        remote_state('rolled-back');need(a.ingress_probe(c,gate)['drained'],'RETAINED_RESTORE_INGRESS_FENCE')
                    retained_guard();web_fence();digest=archive()
                    tx.routine_start_original(c,co,doc,co.WEB,record)
                    def reopen_guard():
                        retained_guard();tx.routine_retained(c,doc,(co.WEB,));engine.health('web')
                        row=tx.routine_row(c,co,doc,co.WEB)
                        need(tx.routine_healthy(row) and row['HostConfig']['RestartPolicy']==b['restart_policy'],'RETAINED_RESTORE_EDITOR_HEALTH')
                        tx.routine_live_config(c,co,new,doc,co.WEB,'old',v)
                    def open_gate():a.ingress_open(c,gate,reopen_guard,record)
                    def final_proof():
                        need(a.ingress_probe(c,gate)['status']=='open','RETAINED_RESTORE_INGRESS_FINAL')
                    def commit():
                        record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,'customer_acceptance':False,'renewal_prewrite_archive_sha256':digest})
                        tx.routine_save(d,v,status='rolled-back',finished=engine.now())
                    def close_gate():
                        if not a.ingress_dir():a.ingress_close(record)
                    retained_gate_commit(open_gate,final_proof,commit,close_gate)
                    print('ORIGINAL_EDITOR_AND_INGRESS_RESTORED=PASS',flush=True)
                return
        print('RETAINED_REVIEW_EVIDENCE='+json.dumps({'role':role,'run_id':rid,'coverage':coverage,'key_sha256':key_sha},sort_keys=True),flush=True)
    finally:os.close(fd)


def retained_review_error(exc):
    # Exception text may contain subprocess arguments or secrets. Emit only
    # an exact symbolic error code, otherwise the exception class.
    value=str(exc)
    return value if type(exc) is RuntimeError and re.fullmatch('[A-Z][A-Z0-9_]{2,100}',value) else type(exc).__name__


def retained_review_local(argv,restore=False):
    p=argparse.ArgumentParser(prog='deploy.sh update-recover-renewal-prewrite --retained-review')
    p.add_argument('manifest',type=P);p.add_argument('--run-id',required=True);p.add_argument('--coordinator-sha',required=True)
    if restore:p.add_argument('--confirm-restore-original',required=True,action='store_true')
    n=p.parse_args(argv)
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha),'RETAINED_REVIEW_ARGS')
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text();proofs=[]
    for role in ('infra','web'):
        args=['/usr/bin/python3','-I','-B','-c',source,'--retained-review-remote',role,n.run_id,n.coordinator_sha]
        print('RETAINED_REVIEW_HOST='+role,flush=True)
        raw=deploy.status_ssh(m,role,'sudo '+shlex.join(args),capture=True)
        values=[json.loads(line.split('=',1)[1]) for line in raw.decode().splitlines() if line.startswith('RETAINED_REVIEW_EVIDENCE=')]
        need(len(values)==1 and set(values[0])=={'role','run_id','coverage','key_sha256'} and values[0]['role']==role and values[0]['run_id']==n.run_id and all(HEX.fullmatch(values[0][k]) for k in ('coverage','key_sha256')),'RETAINED_REVIEW_RECEIPT')
        proofs.append(values[0])
    need(all(proofs[0][k]==proofs[1][k] for k in ('coverage','key_sha256')),'RETAINED_REVIEW_CROSS_HOST_MISMATCH')
    print('RETAINED_RENEWAL_RECOVERY_REVIEW=PASS ORIGINAL_RENEWAL_PROVED=YES RECOVERY_DISPATCHED=NO MIGRATION_DISPATCHED=NO',flush=True)
    if restore:
        coverage,key=(proofs[0][k] for k in ('coverage','key_sha256'))
        for role,action in (('web','preflight'),('infra','restore'),('web','restore')):
            args=['/usr/bin/python3','-I','-B','-c',source,'--retained-restore-remote',role,n.run_id,n.coordinator_sha,action,coverage,key]
            print('RETAINED_RECOVERY='+role+':'+action,flush=True)
            if action=='preflight':
                raw=deploy.status_ssh(m,role,'sudo '+shlex.join(args),capture=True)
                need(any(line=='RETAINED_REVIEW_EVIDENCE='+json.dumps(proofs[1],sort_keys=True) for line in raw.decode().splitlines()),'RETAINED_RESTORE_PREFLIGHT_RECEIPT')
            else:
                raw=deploy.ssh(m,role,'sudo '+shlex.join(args),capture=True)
                marker='ORIGINAL_RUNNER_ADMISSION_RESTORED=PASS' if role=='infra' else 'ORIGINAL_EDITOR_AND_INGRESS_RESTORED=PASS'
                need(marker in raw.decode().splitlines(),'RETAINED_RESTORE_OUTCOME_REVIEW')
        print('ORIGINAL_PRODUCTION_RESTORED=PASS ORIGINAL_RENEWAL_RETAINED=YES NO_MIGRATIONS=YES NO_IMAGE_REPLACEMENT=YES CUSTOMER_ACCEPTANCE=PENDING',flush=True)


def retained_restore_selftest():
    calls=[]
    def fn(name,fail=None):
        def run():
            calls.append(name)
            if name==fail:raise RuntimeError('FIXTURE_FAILURE')
        return run
    for fail,expected in ((None,['open','proof','commit']),('open',['open','close']),('proof',['open','proof','close']),('commit',['open','proof','commit'])):
        calls.clear()
        try:retained_gate_commit(*(fn(n,fail) for n in ('open','proof','commit','close')))
        except RuntimeError:need(fail is not None,'RETAINED_RESTORE_TEST_FAILURE')
        else:need(fail is None,'RETAINED_RESTORE_TEST_UNEXPECTED_SUCCESS')
        need(calls==expected,'RETAINED_RESTORE_TEST_ORDER')
    # Exercise the actual local coordinator with a fake transport. Ensure no
    # mutation follows a mismatched proof, failed preflight or uncertain infra.
    import contextlib,io,types
    from unittest.mock import patch
    rid='a'*64;tool='b'*64;coverage='c'*64;key='d'*64
    args=['release-v1.json','--run-id',rid,'--coordinator-sha',tool,'--confirm-restore-original']
    def scenario(failure):
        calls=[]
        def transport(m,role,cmd,capture=False):
            argv=shlex.split(cmd);mode=argv[6];action=argv[10] if mode=='--retained-restore-remote' else 'review'
            calls.append((role,action));need(capture,'RETAINED_RESTORE_TEST_CAPTURE')
            if (role,action)==('web','preflight') and failure=='preflight':raise RuntimeError('FIXTURE_FAILURE')
            if (role,action)==('infra','restore') and failure=='infra-ssh':raise RuntimeError('FIXTURE_FAILURE')
            if action in ('review','preflight'):
                proof={'role':role,'run_id':rid,'coverage':coverage,'key_sha256':('e'*64 if failure=='mismatch' and role=='web' else key)}
                if action=='preflight' and failure=='preflight-receipt':proof['coverage']='e'*64
                return ('RETAINED_REVIEW_EVIDENCE='+json.dumps(proof,sort_keys=True)+'\n').encode()
            if role=='infra':return b'UNKNOWN\n' if failure=='infra-receipt' else b'ORIGINAL_RUNNER_ADMISSION_RESTORED=PASS\n'
            return b'UNKNOWN\n' if failure=='web-receipt' else b'ORIGINAL_EDITOR_AND_INGRESS_RESTORED=PASS\n'
        fake=types.SimpleNamespace(manifest=lambda _: {},status_ssh=transport,ssh=transport)
        with patch.dict(sys.modules,{'deploy':fake}),contextlib.redirect_stdout(io.StringIO()) as out:
            try:retained_review_local(args,restore=True)
            except RuntimeError:need(failure is not None,'RETAINED_RESTORE_TEST_COORDINATOR_FAILURE')
            else:need(failure is None,'RETAINED_RESTORE_TEST_COORDINATOR_UNEXPECTED_SUCCESS')
        need(('ORIGINAL_PRODUCTION_RESTORED=PASS' in out.getvalue()) is (failure is None),'RETAINED_RESTORE_TEST_FINAL_RECEIPT')
        return calls
    prefix=[('infra','review'),('web','review')];preflight=prefix+[('web','preflight')];infra=preflight+[('infra','restore')];full=infra+[('web','restore')]
    for failure,expected in ((None,full),('mismatch',prefix),('preflight',preflight),('preflight-receipt',preflight),('infra-ssh',infra),('infra-receipt',infra),('web-receipt',full)):
        need(scenario(failure)==expected,'RETAINED_RESTORE_TEST_COORDINATOR_ORDER')
    print('RETAINED_RESTORE_SELF_TEST=PASS gate_order=1 failure_boundaries=3 coordinator_order=1 coordinator_rejections=6 NO_HOST_ACCESS=YES')


def retained_review_selftest():
    import copy
    def ev(name,details):return {'event':name,'details':details}
    ident='a'*64;signer='b'*64;policy={'Name':'unless-stopped','MaximumRetryCount':0}
    base={'zoebuild-runner-runner-1':{'id':ident},'zoebuild-web-zoebuild-1':{'id':ident,'restart_policy':policy},'zoebuild-web-zoebuild-ingress-signer-1':{'id':signer}}
    infra={'schema':1,'role':'infra','status':'blocked','prior':'new','phase':'fence','error':'ROUTINE_RENEWAL_HANDOFF_REVIEW','renewal_handoff':{'phase':'running'},'events':[ev(INFRA_EVENTS[0],{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission','marker':{'gid':0,'uid':0,'mode':0o444}}),ev(INFRA_EVENTS[1],{'id':ident,'path':'/var/lib/zoebuild-deploy/runner-admission'}),ev(INFRA_EVENTS[3],{'id':ident,'zero_samples':3}),ev(INFRA_EVENTS[4],{})]}
    web={'schema':1,'role':'web','status':'blocked','prior':'new','phase':'deploy','error':'RENEWAL_PEER_CLOSED','events':[ev(WEB_EVENTS[0],{}),ev('ingress-close-intent',{'previously_closed':False}),ev('ingress-drained',{'id':signer}),ev(WEB_EVENTS[1],{'name':'zoebuild-web-zoebuild-1','id':ident,'restart_policy':policy}),ev(WEB_EVENTS[2],{'name':'zoebuild-web-zoebuild-1','id':ident,'exit_code':1}),ev(WEB_EVENTS[3],{'phase':'fence'}),ev(WEB_EVENTS[4],{'phase':'fence'}),ev(WEB_EVENTS[5],{'coverage':'c'*64})]}
    idoc={'component_selected':False,'baseline':base,'evidence':{'renewal_retained_infra':True}}
    wdoc={'component_selected':True,'baseline':base,'evidence':{'renewal_retained_web':{'fixture':True},'ingress_enrolled':True}}
    count=0
    for v,doc in ((infra,idoc),(web,wdoc)):
        retained_review_history(v,v['role'],doc)
        for edit in (lambda x:x.update(status='running'),lambda x:x.update(checkpoint={}),lambda x:x.update(error='OTHER'),lambda x:x['events'].append(ev('renewal-paired-acl-intent',{})),lambda x:x['events'].append(ev('renewal-paired-owner-switch-intent',{})),lambda x:x['events'].pop(),lambda x:x['events'][1]['details'].update(id='d'*64),lambda x:x.update(prior='blocked')):
            bad=copy.deepcopy(v);edit(bad)
            try:retained_review_history(bad,bad['role'],doc)
            except RuntimeError:count+=1
            else:raise AssertionError('retained review accepted changed journal')
        bad=copy.deepcopy(doc);bad['evidence']={}
        try:retained_review_history(v,v['role'],bad)
        except RuntimeError:count+=1
        else:raise AssertionError('retained review accepted missing evidence')
    flags=('default_read_only','transaction_read_only','required_reads','no_extra_reads');sql=retained_review_acl_sql({'flags':list(flags),'columns':{'BuildProject':['id']},'sql':'WITH required AS (SELECT $1) SELECT true'},'zoebuild_hosted_renewal',flags)
    need(sql.startswith('BEGIN READ ONLY;') and sql.endswith('ROLLBACK;') and 'GRANT ' not in sql and 'COMMIT' not in sql and 'required_reads AND no_extra_reads' in sql,'RETAINED_REVIEW_SQL_TEST')
    need(retained_review_error(RuntimeError('SAFE_ERROR'))=='SAFE_ERROR' and retained_review_error(RuntimeError('secret value'))=='RuntimeError','RETAINED_REVIEW_REDACTION_TEST')
    print('RETAINED_RENEWAL_REVIEW_SELF_TEST=PASS positive=2 negative='+str(count)+' sql=1 redaction=2 NO_HOST_ACCESS=YES')


def early_history(v,role,doc):
    need(v.get('schema')==1 and v.get('role')==role and doc['component_selected'] is True and not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','renewal_handoff','restored','restored_mode')),'EARLY_RESTORE_SCOPE')
    events=v['events'];names=[e['event'] for e in events];base=doc['baseline']
    runner='zoebuild-runner-runner-1';web='zoebuild-web-zoebuild-1';signer='zoebuild-web-zoebuild-ingress-signer-1'
    def exact(i,x):need(events[i]['details']==x,'EARLY_RESTORE_EVENT')
    if role=='infra':
        prefix=['old-runner-admission-close-intent','old-runner-admission-closed']
        tail=['old-runner-drain-verified','old-runner-stop-deferred-for-retained-renewal']
        idle=names==prefix+tail
        need(v['status']=='fenced' and v['phase']=='fence' and v['prior']=='new' and (idle or names==prefix+['preview-drain-progress']+tail) and doc['evidence'].get('renewal_retained_infra') is True,'EARLY_RESTORE_INFRA')
        ident=base[runner]['id'];path='/var/lib/zoebuild-deploy/runner-admission'
        exact(0,{'id':ident,'path':path,'marker':{'uid':0,'gid':0,'mode':0o444}})
        exact(1,{'id':ident,'path':path})
        if not idle:exact(2,{'remaining':0,'state':'drained'})
        exact(len(events)-2,{'id':ident,'zero_samples':3});exact(len(events)-1,{'id':ident})
    else:
        need(role=='web' and v['status']=='blocked' and v['phase']=='deploy' and v['prior']=='new' and v['error']=='RENEWAL_COMMAND_FAILED' and doc['evidence'].get('ingress_enrolled') is True and isinstance(doc['evidence'].get('renewal_retained_web'),dict) and names==['maintenance-started','ingress-close-intent','ingress-drained','stop-intent','stopped','infra-phase-submit','infra-phase-verified'],'EARLY_RESTORE_WEB')
        exact(0,{});exact(1,{'previously_closed':False});exact(2,{'id':base[signer]['id']})
        b=base[web];exact(3,{'name':web,'id':b['id'],'restart_policy':b['restart_policy']})
        x=events[4]['details'];need(set(x)=={'name','id','exit_code'} and x['name']==web and x['id']==b['id'] and type(x['exit_code']) is int,'EARLY_RESTORE_STOP')
        exact(5,{'phase':'fence'});exact(6,{'phase':'fence'})

def early_remote(role,action,rid,tool,expected=''):
    need(role=='web' and action in ('review','restore') and (not expected if action=='review' else HEX.fullmatch(expected)),'EARLY_RESTORE_ACTION')
    need(os.geteuid()==0,'EARLY_RESTORE_ROOT');os.umask(0o077)
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as renewal, coordinator_peer as peer

    import renewal_enrollment as enrollment
    original_out = enrollment.out
    def diagnostic_out(args, stdin=None, timeout=45):
        try:
            return original_out(args, stdin, timeout)
        except Exception as exc:
            category = "other"
            if args[:1] == ["/usr/bin/docker"]:
                if "inspect" in args:
                    category = "docker-inspect"
                elif "exec" in args:
                    category = "docker-exec"
                else:
                    category = "docker"
            elif args[:1] == ["/usr/bin/ssh-keygen"]:
                category = "ssh-keygen"
            print("RENEWAL_DIAGNOSTIC=" + category + "|" + type(exc).__name__, flush=True)
            raise
    enrollment.out = diagnostic_out
    d,m,cfg,pins,actual,s,doc=tx.routine_context()
    need(actual==role and s['run_id']==rid and renewal.settings(cfg) is not None and not cfg.get('migration_plan') and not cfg.get('hosting_plan') and cfg.get('runner') is not None,'EARLY_RESTORE_BOUND')
    engine,c,co,admission,a,app=tx.routine_modules()
    need(not a.ingress_ref(cfg.get('runtime_policy')),'EARLY_RESTORE_SIGNER_SCOPE')
    tx.safe(engine.BASE/'deployment.lock');fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,s,cfg)
        v=tx.routine_state(d,s,role);early_history(v,role,doc);tx.routine_rollback_migration_guard(v)
        need(not any(co.unit_active(tx.routine_unit(s,role,p)) for p in ('deploy','rollback')),'EARLY_RESTORE_UNIT_ACTIVE')
        raw=(d/'routine-journal.json').read_bytes();need(json.loads(raw)==v,'EARLY_RESTORE_JOURNAL_DRIFT');digest=tx.sha(raw)
        if action=='restore':need(digest==expected,'EARLY_RESTORE_REVIEW_DRIFT')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc)
        active=tx.retained_active(doc['evidence']['retained_publications'])
        prior=doc['evidence']['renewal_retained_web'];need(renewal.replacement_mode(cfg,prior) is None,'EARLY_RESTORE_RENEWAL_REPLACEMENT')
        signer=doc['baseline'][co.SIGNER];gate=(signer['id'],signer['image_id'],signer['started_at'],signer['restart_count'])
        record=tx.routine_record(d,v)
        def remote(status):
            r=tx.routine_rpc(d,m,s);need(r['status']==status and not r['active'],'EARLY_RESTORE_INFRA_STATE')
        def stable(web_running=False):
            tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,(co.WEB,))
            row=tx.routine_row(c,co,doc,co.WEB);b=doc['baseline'][co.WEB];st=row['State']
            need(st['Running'] is web_running and not st.get('Restarting') and not st.get('OOMKilled') and not st.get('Paused') and row['RestartCount']==b['restart_count'],'EARLY_RESTORE_WEB_STATE')
            if not web_running:
                need(co.stopped(row) and st['Status']=='exited' and st['StartedAt']==b['started_at'] and st['ExitCode']==v['events'][4]['details']['exit_code'],'EARLY_RESTORE_WEB_STOP')
            need(a.ingress_probe(c,gate)['drained'],'EARLY_RESTORE_INGRESS')
            need(tx.routine_workload_idle(co,doc),'EARLY_RESTORE_WORKLOAD')
            tx.routine_ledger(c,co,a,new,doc)
            need(renewal.existing_web(new,cfg,doc,active)==prior,'EARLY_RESTORE_RENEWAL_WEB')
            return row
        remote('fenced');stable();cp=tx.checkpoint(co)
        need(tx.checkpoint(co)==cp,'EARLY_RESTORE_CHECKPOINT_DRIFT')
        if action=='review':
            need(tx.routine_state(d,s,role)==v,'EARLY_RESTORE_JOURNAL_DRIFT')
            print('EARLY_RESTORE_REVIEW='+json.dumps({'run_id':rid,'journal_sha256':digest}),flush=True);return
        stable();remote('fenced')
        peer.install_exact(d/('routine-early-renewal-'+digest+'.json'),raw)
        record('early-renewal-restore-intent',{'archive_sha256':digest})
        tx.routine_remote_phase(d,m,s,'restore',record)
        remote('restored');stable()
        tx.routine_remote_phase(d,m,s,'restore-open',record)
        remote('rolled-back');stable()
        need(tx.checkpoint(co)==cp,'EARLY_RESTORE_CHECKPOINT_DRIFT')
        tx.routine_start_original(c,co,doc,co.WEB,record)
        def guard():
            tx.routine_retained(c,doc,(co.WEB,));tx.routine_plan_files(c,co,doc);engine.health('web')
            row=tx.routine_row(c,co,doc,co.WEB);need(tx.routine_healthy(row) and row['HostConfig']['RestartPolicy']==doc['baseline'][co.WEB]['restart_policy'],'EARLY_RESTORE_WEB_HEALTH')
            tx.routine_live_config(c,co,new,doc,co.WEB,'old',v)
            need(tx.routine_workload_idle(co,doc) and tx.checkpoint(co)==cp,'EARLY_RESTORE_CHECKPOINT_DRIFT')
            tx.routine_ledger(c,co,a,new,doc);remote('rolled-back')
            need(renewal.existing_web(new,cfg,doc,active)==prior,'EARLY_RESTORE_RENEWAL_WEB')
        def close():
            if not a.ingress_dir():a.ingress_close(record)
        def commit():
            record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,'customer_acceptance':False,'renewal_prewrite_archive_sha256':digest})
            tx.routine_save(d,v,status='rolled-back',finished=engine.now())
        retained_gate_commit(lambda:a.ingress_open(c,gate,guard,record),
            lambda:need(a.ingress_probe(c,gate)['status']=='open','EARLY_RESTORE_INGRESS_FINAL'),
            commit,close)
        print('EARLY_RESTORE_WEB=PASS',flush=True)
    finally:os.close(fd)

def early_local(argv):
    p=argparse.ArgumentParser();p.add_argument('manifest',type=P);p.add_argument('--run-id',required=True);p.add_argument('--coordinator-sha',required=True);p.add_argument('--confirm-restore-original',action='store_true');n=p.parse_args(argv)
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha),'EARLY_RESTORE_ARGS')
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text()
    def command(action,*extra):
        return 'sudo '+shlex.join(['/usr/bin/python3','-I','-B','-c',source,'--early-renewal-remote','web',action,n.run_id,n.coordinator_sha,*extra])
    raw=deploy.status_ssh(m,'web',command('review'),capture=True)
    rows=[json.loads(x.split('=',1)[1]) for x in raw.decode().splitlines() if x.startswith('EARLY_RESTORE_REVIEW=')]
    need(len(rows)==1 and rows[0]['run_id']==n.run_id and HEX.fullmatch(rows[0]['journal_sha256']),'EARLY_RESTORE_RECEIPT')
    print('EARLY_RESTORE_REVIEW=PASS',flush=True)
    if n.confirm_restore_original:
        raw=deploy.ssh(m,'web',command('restore',rows[0]['journal_sha256']),capture=True)
        need('EARLY_RESTORE_WEB=PASS' in raw.decode().splitlines(),'EARLY_RESTORE_OUTCOME_REVIEW')
        print('ORIGINAL_PRODUCTION_RESTORED=PASS NO_MIGRATIONS=YES NO_IMAGE_REPLACEMENT=YES',flush=True)


def early_selftest():
    import copy
    runner='zoebuild-runner-runner-1';web='zoebuild-web-zoebuild-1';signer='zoebuild-web-zoebuild-ingress-signer-1'
    policy={'Name':'unless-stopped','MaximumRetryCount':0}
    base={n:{'id':str(i+1)*64,'restart_policy':policy} for i,n in enumerate((runner,web,signer))}
    def ev(n,d=None):return {'event':n,'details':d or {},'time':'fixture'}
    ident=base[runner]['id'];path='/var/lib/zoebuild-deploy/runner-admission'
    infra={'schema':1,'role':'infra','status':'fenced','phase':'fence','prior':'new','events':[ev('old-runner-admission-close-intent',{'id':ident,'path':path,'marker':{'uid':0,'gid':0,'mode':292}}),ev('old-runner-admission-closed',{'id':ident,'path':path}),ev('preview-drain-progress',{'remaining':0,'state':'drained'}),ev('old-runner-drain-verified',{'id':ident,'zero_samples':3}),ev('old-runner-stop-deferred-for-retained-renewal',{'id':ident})]}
    ident=base[web]['id']
    webj={'schema':1,'role':'web','status':'blocked','phase':'deploy','prior':'new','error':'RENEWAL_COMMAND_FAILED','events':[ev('maintenance-started'),ev('ingress-close-intent',{'previously_closed':False}),ev('ingress-drained',{'id':base[signer]['id']}),ev('stop-intent',{'name':web,'id':ident,'restart_policy':policy}),ev('stopped',{'name':web,'id':ident,'exit_code':1}),ev('infra-phase-submit',{'phase':'fence'}),ev('infra-phase-verified',{'phase':'fence'})]}
    doc={'component_selected':True,'baseline':base,'evidence':{'renewal_retained_infra':True,'ingress_enrolled':True,'renewal_retained_web':{}}}
    rejects=0
    for v in (infra,webj):
        early_history(v,v['role'],doc)
        for edit in (lambda x:x.update(checkpoint={}),lambda x:x.update(renewal_handoff={}),lambda x:x['events'].append(ev('stop-intent')),lambda x:x['events'].pop(),lambda x:x.update(status='running')):
            bad=copy.deepcopy(v);edit(bad)
            try:early_history(bad,v['role'],doc)
            except RuntimeError:rejects+=1
            else:raise AssertionError('accepted changed history')
    print('EARLY_RENEWAL_SELF_TEST=PASS positive=2 negative='+str(rejects)+' NO_HOST_ACCESS=YES')

def post_restore_history(v,doc,archived):
    early_history(archived,'web',doc)
    prefix=archived['events'];tail=v['events'][len(prefix):]
    b=doc['baseline']['zoebuild-web-zoebuild-1'];signer=doc['baseline']['zoebuild-web-zoebuild-ingress-signer-1']
    expected=[
        ('early-renewal-restore-intent',None),
        ('infra-phase-submit',{'phase':'restore'}),('infra-phase-verified',{'phase':'restore'}),
        ('infra-phase-submit',{'phase':'restore-open'}),('infra-phase-verified',{'phase':'restore-open'}),
        ('original-start-intent',{'name':'zoebuild-web-zoebuild-1','id':b['id']}),
        ('restart-policy-intent',{'id':b['id'],'policy':b['restart_policy']}),
        ('original-started',{'name':'zoebuild-web-zoebuild-1','id':b['id']}),
        ('ingress-open-intent',{'id':signer['id']}),('ingress-open-verified',{'id':signer['id']})
    ]
    completed=len(tail)==len(expected)+1
    need(v['status']=='rolled-back' and v.get('finished') and v['events'][:len(prefix)]==prefix and len(tail) in (len(expected),len(expected)+1),'POST_RESTORE_HISTORY')
    need({k:x for k,x in v.items() if k not in ('events','status','finished')}=={k:x for k,x in archived.items() if k not in ('events','status','finished')},'POST_RESTORE_JOURNAL_SCOPE')
    need(all(e['event']==name and (details is None or e['details']==details) for e,(name,details) in zip(tail,expected)),'POST_RESTORE_EVENT_SCOPE')
    if completed:
        need(tail[-1]['event']=='rollback-health-passed' and tail[-1]['details']==post_restore_health_details(tail[0]['details']['archive_sha256']),'POST_RESTORE_HEALTH_EVENT')
    return completed


def post_restore_health_details(digest):
    return {'migrations_applied':0,'images_removed':False,'customer_acceptance':False,'renewal_prewrite_archive_sha256':digest,'post_restore_review':True}


def post_restore_remote(role,rid,tool,action,coverage=''):
    need(role in ('infra','web') and action in ('review','record') and (role=='web' if action=='record' else True),'POST_RESTORE_ACTION')
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as renewal
    import renewal_owner_transition as owner
    d,m,cfg,pins,actual,s,doc=tx.routine_context()
    need(actual==role and s['run_id']==rid and cfg.get('runner') is not None and not cfg.get('migration_plan') and not cfg.get('hosting_plan'),'POST_RESTORE_BOUND')
    engine,c,co,admission,a,app=tx.routine_modules()
    tx.safe(engine.BASE/'deployment.lock');fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,s,cfg)
        v=tx.routine_state(d,s,role);need(v['status']=='rolled-back','POST_RESTORE_NOT_ROLLED_BACK')
        tx.routine_rollback_migration_guard(v)
        need(not any(co.unit_active(tx.routine_unit(s,role,p)) for p in ('deploy','rollback','fence','replace','open','restore','restore-open')),'POST_RESTORE_UNIT_ACTIVE')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc)
        if role=='infra':
            need(v.get('restored_mode')=='old','POST_RESTORE_RUNNER_MODE')
            status,active,_=tx.routine_infra_proof(d,m,cfg,pins,role,s,doc,v)
            need(status=='rolled-back' and not active,'POST_RESTORE_INFRA_PROOF')
            observed=renewal.existing_infra(c,new,cfg)
            route_hash=owner.route_coverage(observed['active'])
            print('POST_RESTORE_INFRA='+json.dumps({'coverage':route_hash,'active_publications':len(observed['active']),'runner_admission_open':True}),flush=True)
            return
        need(HEX.fullmatch(coverage),'POST_RESTORE_COVERAGE_PIN')
        intent=[e for e in v['events'] if e['event']=='early-renewal-restore-intent']
        need(len(intent)==1 and set(intent[0]['details'])=={'archive_sha256'},'POST_RESTORE_ARCHIVE_INTENT')
        digest=intent[0]['details']['archive_sha256'];need(HEX.fullmatch(digest),'POST_RESTORE_ARCHIVE_SHA')
        path=d/('routine-early-renewal-'+digest+'.json');tx.safe(path)
        raw=path.read_bytes();need(tx.sha(raw)==digest,'POST_RESTORE_ARCHIVE_DRIFT')
        archived=json.loads(raw);completed=post_restore_history(v,doc,archived)
        def healthy():
            tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,(co.WEB,));engine.health('web')
            row=tx.routine_row(c,co,doc,co.WEB);b=doc['baseline'][co.WEB]
            need(tx.routine_healthy(row) and row['HostConfig']['RestartPolicy']==b['restart_policy'],'POST_RESTORE_WEB_HEALTH')
            tx.routine_live_config(c,co,new,doc,co.WEB,'old',v)
            signer=doc['baseline'][co.SIGNER];gate=(signer['id'],signer['image_id'],signer['started_at'],signer['restart_count'])
            ingress=a.ingress_probe(c,gate);need(ingress['status']=='open' and not ingress['uncertain'],'POST_RESTORE_INGRESS')
            tx.routine_ledger(c,co,a,new,doc)
            active=tx.retained_active(doc['evidence']['retained_publications'])
            need(owner.route_coverage(active)==coverage,'POST_RESTORE_RETAINED_COVERAGE')
            need(renewal.existing_web(new,cfg,doc,active)==doc['evidence']['renewal_retained_web'],'POST_RESTORE_RENEWAL_WEB')
            r=tx.routine_rpc(d,m,s);need(r['status']=='rolled-back' and not r['active'],'POST_RESTORE_PEER')
            need(tx.routine_state(d,s,role)==v,'POST_RESTORE_JOURNAL_DRIFT')
        healthy()
        projection=engine.BASE/'public-maintenance'/'status.json'
        st=projection.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o644 and projection.resolve()==projection,'POST_RESTORE_PROJECTION_FILE')
        shown=json.loads(projection.read_bytes())
        before=tx.public_maintenance_status(v,engine.now())
        need(shown['updateId']==before['updateId'] and before['phase']==('restored' if completed else 'attention') and shown['phase'] in (('attention','restored') if completed else ('attention',)),'POST_RESTORE_PROJECTION_SCOPE')
        print('POST_RESTORE_WEB_HEALTH=PASS PUBLIC_PHASE='+shown['phase'],flush=True)
        if action=='record':
            healthy()
            need(json.loads(projection.read_bytes())==shown,'POST_RESTORE_PROJECTION_DRIFT')
            if not completed:tx.routine_record(d,v)('rollback-health-passed',post_restore_health_details(digest))
            elif shown['phase']!='restored':tx.publish_public_maintenance(d,v,engine.now())
            result=json.loads(projection.read_bytes())
            need(result['updateId']==shown['updateId'] and result['phase']=='restored','POST_RESTORE_PROJECTION_NOT_RESTORED')
            print('POST_RESTORE_RECONCILED=PASS PUBLIC_PHASE=restored NO_RESTARTS=YES NO_MIGRATIONS=YES NO_IMAGE_REPLACEMENT=YES',flush=True)
    finally:os.close(fd)


def post_restore_local(argv):
    p=argparse.ArgumentParser();p.add_argument('manifest',type=P);p.add_argument('--run-id',required=True);p.add_argument('--coordinator-sha',required=True);p.add_argument('--confirm-record-restored-health',action='store_true');n=p.parse_args(argv)
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha),'POST_RESTORE_ARGS')
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text()
    def command(role,action,coverage=''):
        return 'sudo '+shlex.join(['/usr/bin/python3','-I','-B','-c',source,'--post-restore-remote',role,n.run_id,n.coordinator_sha,action,coverage])
    raw=deploy.status_ssh(m,'infra',command('infra','review'),capture=True)
    rows=[json.loads(line.split('=',1)[1]) for line in raw.decode().splitlines() if line.startswith('POST_RESTORE_INFRA=')]
    need(len(rows)==1 and HEX.fullmatch(rows[0]['coverage']) and rows[0]['runner_admission_open'] is True,'POST_RESTORE_INFRA_RECEIPT')
    coverage=rows[0]['coverage']
    raw=deploy.status_ssh(m,'web',command('web','review',coverage),capture=True)
    need(any(line in ('POST_RESTORE_WEB_HEALTH=PASS PUBLIC_PHASE=attention','POST_RESTORE_WEB_HEALTH=PASS PUBLIC_PHASE=restored') for line in raw.decode().splitlines()),'POST_RESTORE_WEB_RECEIPT')
    print('POST_RESTORE_REVIEW=PASS',flush=True)
    if n.confirm_record_restored_health:
        raw=deploy.ssh(m,'web',command('web','record',coverage),capture=True)
        need(any(line.startswith('POST_RESTORE_RECONCILED=PASS ') for line in raw.decode().splitlines()),'POST_RESTORE_RECORD_OUTCOME')
        print('RECOVERY_STATUS_RECONCILIATION=PASS CUSTOMER_ACCEPTANCE=PENDING',flush=True)


def post_restore_selftest():
    import copy
    runner='zoebuild-runner-runner-1';web='zoebuild-web-zoebuild-1';signer='zoebuild-web-zoebuild-ingress-signer-1'
    policy={'Name':'unless-stopped','MaximumRetryCount':0}
    base={n:{'id':str(i+1)*64,'restart_policy':policy} for i,n in enumerate((runner,web,signer))}
    def ev(n,d=None):return {'event':n,'details':d or {},'time':'fixture'}
    ident=base[web]['id']
    archived={'schema':1,'role':'web','status':'blocked','phase':'deploy','prior':'new','error':'RENEWAL_COMMAND_FAILED','events':[ev('maintenance-started'),ev('ingress-close-intent',{'previously_closed':False}),ev('ingress-drained',{'id':base[signer]['id']}),ev('stop-intent',{'name':web,'id':ident,'restart_policy':policy}),ev('stopped',{'name':web,'id':ident,'exit_code':1}),ev('infra-phase-submit',{'phase':'fence'}),ev('infra-phase-verified',{'phase':'fence'})]}
    doc={'component_selected':True,'baseline':base,'evidence':{'ingress_enrolled':True,'renewal_retained_web':{}}}
    v=copy.deepcopy(archived);v.update(status='rolled-back',finished='fixture')
    v['events'] += [ev('early-renewal-restore-intent',{'archive_sha256':'a'*64}),ev('infra-phase-submit',{'phase':'restore'}),ev('infra-phase-verified',{'phase':'restore'}),ev('infra-phase-submit',{'phase':'restore-open'}),ev('infra-phase-verified',{'phase':'restore-open'}),ev('original-start-intent',{'name':web,'id':ident}),ev('restart-policy-intent',{'id':ident,'policy':policy}),ev('original-started',{'name':web,'id':ident}),ev('ingress-open-intent',{'id':base[signer]['id']}),ev('ingress-open-verified',{'id':base[signer]['id']})]
    need(post_restore_history(v,doc,archived) is False,'POST_RESTORE_TEST')
    rejected=0
    for edit in (lambda x:x.update(status='blocked'),lambda x:x['events'].pop(),lambda x:x['events'][-1]['details'].update(id='f'*64),lambda x:x.update(checkpoint={}),lambda x:x['events'].append(ev('platform-migration-intent'))):
        bad=copy.deepcopy(v);edit(bad)
        try:post_restore_history(bad,doc,archived)
        except RuntimeError:rejected+=1
        else:raise AssertionError('accepted altered rollback history')
    v['events'].append(ev('rollback-health-passed',post_restore_health_details('a'*64)))
    need(post_restore_history(v,doc,archived) is True,'POST_RESTORE_IDEMPOTENCE_TEST')
    print('POST_RESTORE_SELF_TEST=PASS positive=2 negative='+str(rejected)+' NO_HOST_ACCESS=YES')



# The billing refresh has a different irreversible boundary from prewrite
# recovery. This operation only diagnoses that exact committed checkpoint.
BILLING_REFRESH_WEB_EVENTS=(
    'maintenance-started','ingress-close-intent','ingress-drained','stop-intent','stopped',
    'infra-phase-submit','infra-phase-verified','renewal-handoff-requested',
    'renewal-refresh-acl-preflight-proved','renewal-refresh-stop-intent',
    'renewal-refresh-predecessor-stopped','renewal-refresh-billing-acl-intent',
    'renewal-refresh-billing-acl-committed')
BILLING_REFRESH_INFRA_EVENTS=(
    'old-runner-admission-close-intent','old-runner-admission-closed',
    'old-runner-drain-verified','old-runner-stop-deferred-for-retained-renewal',
    'renewal-handoff-infra-intent','renewal-paired-owner-switch-intent',
    'renewal-paired-owner-selected','renewal-paired-owner-proved')


def billing_refresh_history(v,role,doc,coverage):
    need(role in ('web','infra') and v.get('schema')==1 and v.get('role')==role and v.get('status')=='blocked' and v.get('prior')=='new','BILLING_REFRESH_JOURNAL_STATE')
    need(not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes','restored','restored_mode','shared_web_process')),'BILLING_REFRESH_LATER_MUTATION')
    need(doc['component_selected'] is True and HEX.fullmatch(coverage),'BILLING_REFRESH_COMPONENT_SCOPE')
    base=doc['baseline'];events=v['events'];names=tuple(e['event'] for e in events)
    if role=='infra':
        expected=BILLING_REFRESH_INFRA_EVENTS
        if 'preview-drain-progress' in names:expected=expected[:2]+('preview-drain-progress',)+expected[2:]
        need(names==expected and v['phase']=='fence' and v['error']=='ROUTINE_RENEWAL_HANDOFF_REVIEW' and v.get('renewal_handoff')=={'phase':'running'} and doc['evidence'].get('renewal_retained_infra') is True,'BILLING_REFRESH_INFRA_HISTORY')
        ident=base['zoebuild-runner-runner-1']['id'];path='/var/lib/zoebuild-deploy/runner-admission'
        e={x['event']:x['details'] for x in events}
        need(e[expected[0]]=={'id':ident,'path':path,'marker':{'uid':0,'gid':0,'mode':292}} and e[expected[1]]=={'id':ident,'path':path} and e['old-runner-drain-verified']=={'id':ident,'zero_samples':3} and e['old-runner-stop-deferred-for-retained-renewal']=={'id':ident} and e['renewal-handoff-infra-intent']=={},'BILLING_REFRESH_INFRA_EVIDENCE')
        if 'preview-drain-progress' in e:need(e['preview-drain-progress']=={'remaining':0,'state':'drained'},'BILLING_REFRESH_DRAIN')
        need(e['renewal-paired-owner-switch-intent']=={'before':'independent','after':'worker','coverage':coverage} and e['renewal-paired-owner-proved']=={'owner':'worker','coverage':coverage},'BILLING_REFRESH_OWNER_EVIDENCE')
        selected=e['renewal-paired-owner-selected'];need(set(selected)=={'owner','switched_at_ms'} and selected['owner']=='worker' and type(selected['switched_at_ms']) is int and selected['switched_at_ms']>0,'BILLING_REFRESH_OWNER_SELECTED')
        return
    need(names==BILLING_REFRESH_WEB_EVENTS and v['phase']=='deploy' and v['error']=='RENEWAL_PEER_CLOSED' and 'renewal_handoff' not in v and doc['evidence'].get('ingress_enrolled') is True,'BILLING_REFRESH_WEB_HISTORY')
    b=base['zoebuild-web-zoebuild-1'];signer=base['zoebuild-web-zoebuild-ingress-signer-1'];prior=doc['evidence']['renewal_retained_web']
    need([e['details'] for e in events[:4]]==[{}, {'previously_closed':False},{'id':signer['id']},{'name':'zoebuild-web-zoebuild-1','id':b['id'],'restart_policy':b['restart_policy']}],'BILLING_REFRESH_WEB_EVIDENCE')
    stop=events[4]['details'];need(set(stop)=={'name','id','exit_code'} and stop['name']=='zoebuild-web-zoebuild-1' and stop['id']==b['id'] and type(stop['exit_code']) is int,'BILLING_REFRESH_WEB_STOP')
    need([e['details'] for e in events[5:11]]==[{'phase':'fence'},{'phase':'fence'},{'coverage':coverage},{},{'container':prior['container']},{'container':prior['container']}],'BILLING_REFRESH_WEB_PREFIX')
    contract=events[11]['details'];need(set(contract)=={'before_sha256','after_sha256'} and all(HEX.fullmatch(x) for x in contract.values()) and contract['before_sha256']!=contract['after_sha256'] and events[12]['details']=={},'BILLING_REFRESH_ACL_RECEIPT')


def billing_projection_diagnostic(stdout,stderr,returncode):
    # Do not print arbitrary stderr, Prisma query text, stack traces, paths,
    # environment values, module names, or raw projection/customer records.
    markers=('WORKER_NODE_MODULE_HOOKS','WORKER_PRODUCTION_DATABASE_CONFIGURATION',
             'WORKER_TYPESCRIPT_RUNTIME','HOSTED_RENEWAL_RESTRICTED_ROLE',
             'HOSTED_RENEWAL_PROJECTION_CHECK')
    phases=('runtime','env','server-marker','typescript-runtime','hosted-grants')
    codes=('HOSTED_RENEWAL_PRIVILEGES_DENIED','ERR_MODULE_NOT_FOUND','MODULE_NOT_FOUND',
           'ERR_PACKAGE_PATH_NOT_EXPORTED','ERR_REQUIRE_ESM')
    lines=stderr.decode('utf-8','replace').splitlines()
    phase=[x for x in phases if 'WORKER_RUNTIME_IMPORT_GATE=FAIL PHASE='+x in lines]
    code=[x for x in codes if 'WORKER_ERROR_CODE='+x in lines]
    code.extend(x[18:] for x in lines if re.fullmatch(r'WORKER_ERROR_CODE=P[0-9]{4}',x))
    # A PostgreSQL/Prisma code is a finite-shape label, never a message.
    return {'returncode':returncode,'phase':phase[0] if len(phase)==1 else 'unknown',
            'codes':sorted(set(code)),'passed':[x for x in markers if x+'=PASS' in stdout.decode('utf-8','replace').splitlines()]}



# Execute the candidate's actual exported read functions, in the same
# isolated restricted-role container. No customer identifiers or raw
# errors are returned to the operator.
BILLING_DETAIL_JS=r'''
const {createRequire,registerHooks}=require('node:module');
const {resolve}=require('node:path');
const {pathToFileURL}=require('node:url');
const app=process.cwd();
const load=createRequire(resolve(app,'package.json'));
const dbRequire=createRequire(resolve(app,'../../packages/db/package.json'));
const stages=[];
const roles=['config','identity','privileges','owner_lookup','paid_access','capability_policy','free_month','feature_publish','feature_database','feature_custom_domain','runtime_scopes','runtime_projection','route_projection'];
const freeSteps=['free_user','free_reservation','free_subscription_guard','free_wallet','free_funding_guard','free_account','free_storage_guard','free_lot','free_count','free_commercial_policy','free_purchased','free_month_traced','free_month_explicit_reservation'];
roles.push(...freeSteps);
const labels=['HOSTED_RENEWAL_POLICY_UNAVAILABLE','HOSTED_RENEWAL_PRIVILEGES_DENIED','WORKER_RUNTIME_ASSERTION_FAILED','HOSTED_RUNTIME_GRANT_DENIED','HOSTED_ROUTE_GRANT_DENIED','V1_FREE_ELIGIBILITY_REQUIRED','V1_FREE_FUNDING_CONFLICT','V1_FREE_STORAGE_CONFLICT'];
const safe=(e)=>{
 const codes=[e?.code,e?.meta?.code,e?.meta?.driverAdapterError?.cause?.originalCode,e?.cause?.code].filter(x=>typeof x==='string'&&(/^(?:P[0-9]{4}|[0-9A-Z]{5})$/.test(x)||labels.includes(x)));
 const msgs=[e?.message,e?.meta?.message,e?.meta?.driverAdapterError?.cause?.originalMessage,e?.cause?.message].filter(x=>typeof x==='string');
 const categories=['permission denied','read-only transaction','does not exist','function','timeout','connection','invalid input','transaction'].filter(x=>msgs.some(m=>m.toLowerCase().includes(x)));
 const known=labels.filter(x=>msgs.some(m=>m===x));
 return {codes:[...new Set([...codes,...known])],categories};
};
async function step(stage,fn){
 if(!roles.includes(stage))throw Error('unexpected stage');
 try{const v=await fn();stages.push({stage,status:'pass'});return {ok:true,v};}
 catch(e){stages.push({stage,status:'fail',...safe(e)});return {ok:false};}
}
function ensure(ok){if(!ok)throw Error('WORKER_RUNTIME_ASSERTION_FAILED');}
// Expose only the exact read operations that the accepted free-month
// function uses. No writes, no generic Prisma passthrough and no raw
// argument values in output. A second transaction can use an explicit
// two-column reservation read to test the suspected implicit PK selection.
function freeReadClient(db,explicitReservation){
 function traced(stage,fn){
  return async (...args)=>{
   const result=await step(stage,()=>fn(...args));
   if(!result.ok)throw Error('FREE_READ_STAGE_FAILED');
   return result.v;
  };
 }
 return {$transaction:(fn,options)=>db.$transaction(tx=>{
  const delegate=(name,methods)=>Object.fromEntries(Object.entries(methods).map(([method,stage])=>[method,traced(stage,(...args)=>tx[name][method](...args))]));
  const reservation=delegate('platformProductCheckoutReservation',{findMany:'free_reservation'});
  if(explicitReservation)reservation.findMany=traced('free_reservation',async args=>{
    ensure(args&&Object.keys(args).sort().join(',')==='select,where'&&Object.keys(args.where).sort().join(',')==='product,userId'&&typeof args.where.userId==='string'&&args.where.product==='builder_ai'&&Object.keys(args.select).sort().join(',')==='attemptId,reservedAt'&&args.select.attemptId===true&&args.select.reservedAt===true);
    return tx.$queryRawUnsafe('SELECT "attemptId","reservedAt" FROM "PlatformProductCheckoutReservation" WHERE "userId"=$1 AND product=$2',args.where.userId,args.where.product);
  });
  // Tagged SQL is classified by its reviewed static FROM clauses;
  // parameters (customer IDs, dates and values) are never inspected.
  const raw=async (...args)=>{
   const text=Array.isArray(args[0])?args[0].join('?'):'';
   let label;
   if(text.includes('FROM "Subscription" s WHERE'))label='free_subscription_guard';
   else if(text.includes('FROM "AiCreditLot" l WHERE'))label='free_funding_guard';
   else if(text.includes('FROM "PlatformResourceGrant" g WHERE'))label='free_storage_guard';
   else if(text.includes('FROM "PlatformCapabilityPolicyHead" h'))label='free_commercial_policy';
   else throw Error('unreviewed free-month read');
   return traced(label,(...values)=>tx.$queryRaw(...values))(...args);
  };
  return fn({
   user:delegate('user',{findUnique:'free_user'}),
   platformProductCheckoutReservation:reservation,
   aiCreditWallet:delegate('aiCreditWallet',{findUnique:'free_wallet'}),
   platformResourceAccount:delegate('platformResourceAccount',{findUnique:'free_account'}),
   aiCreditLot:delegate('aiCreditLot',{findUnique:'free_lot',count:'free_count',aggregate:'free_purchased'}),
   $queryRaw:raw
  });
 },options)};
}

async function run(){
 const marker=load.resolve('next/dist/compiled/server-only/empty.js');
 registerHooks({resolve(specifier,context,nextResolve){return specifier==='server-only'?{url:pathToFileURL(marker).href,shortCircuit:true}:nextResolve(specifier,context);}});
 const tsconfig=resolve(app,'tsconfig.json');
 dbRequire('tsx/cjs/api').register({tsconfig});
 (await import(pathToFileURL(dbRequire.resolve('tsx/esm/api')).href)).register({tsconfig});
 globalThis.fetch=async()=>{throw Error('HOSTED_RENEWAL_HTTP_FORBIDDEN');};
 const {resolveWorkerPlatformIdentity,verifyWorkerPlatformObservation}=load('./scripts/zoebuild-worker-platform-identity.cjs');
 const config=await step('config',async()=>{ensure(load('./src/lib/build/hostedProductionPolicy.ts').productionHostedConfig(process.env));return resolveWorkerPlatformIdentity(process.env,{renewalOnly:true});});
 if(!config.ok)return;
 const db=load('@zoeskoul/db').getPrismaClient();
 try{
 const identity=await step('identity',async()=>{
  const {rows,productionRows}=await db.$transaction(async tx=>{
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    const rows=await tx.$queryRawUnsafe("SELECT current_database() AS db,current_setting('transaction_read_only') AS ro,to_regclass('public.\"BuildRun\"') IS NOT NULL AS journal,to_regclass('public.\"ZoeBuildAgentCheckpoint\"') IS NOT NULL AS checkpoint,(to_regclass('public.\"ZoeBuildGenerationSessionAuthority\"') IS NOT NULL AND to_regclass('public.\"ZoeBuildGenerationAccountAuthority\"') IS NOT NULL) AS authority,to_regclass('public.\"ZoeBuildCandidateCommerceGrant\"') IS NOT NULL AS commerce_authority");
    const productionRows=await tx.$queryRawUnsafe("SELECT current_user::text AS role,current_schema()::text AS schema,inet_server_port()::integer AS port,current_setting('server_version_num')::integer AS version,NOT pg_is_in_recovery() AS primary,(SELECT system_identifier::text FROM pg_control_system()) AS system_id");
    return {rows,productionRows};
  },{timeout:15000});
  verifyWorkerPlatformObservation(config.v,rows,productionRows);
 });
 if(!identity.ok)return;
 const privileges=await step('privileges',()=>load('./scripts/zoebuild-hosted-renewal-privileges.cjs').verifyHostedRenewalPrivileges(db,{customDomainsEnabled:process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==='1',seoEnabled:process.env.ZOEBUILD_HOSTED_SEO_ENABLED==='1'}));
 if(!privileges.ok)return;
 process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS='1';
 const ids=JSON.parse(process.argv[1]);ensure(Array.isArray(ids)&&ids.length>0&&ids.length<=16&&ids.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(x)));
 const owners=await step('owner_lookup',async()=>{
  const result=[];
  for(const id of ids){const rows=await db.$queryRawUnsafe('SELECT c."ownerId" FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId" WHERE p.id=$1',id);ensure(rows.length===1&&typeof rows[0].ownerId==='string');result.push(rows[0].ownerId);}
  return [...new Set(result)];
 });
 if(!owners.ok)return;
 for(const userId of owners.v){
   const paid=await step('paid_access',()=>load('@zoeskoul/platform-server/billing/platformBuilderPaidAccess').readBuilderPaidAccess({client:db,userId}));
   await step('capability_policy',()=>load('@zoeskoul/platform-server/billing/platformCapabilityPolicy').readBuilderCapabilityRevision(db));
   if(paid.ok&&!paid.v){
     const read=load('@zoeskoul/platform-server/ai-credits/ledger').readBuilderFreeMonth;
     const free=await step('free_month',()=>read({client:db,userId}));
     if(!free.ok){
       const start=stages.length;
       await step('free_month_traced',()=>read({client:freeReadClient(db,false),userId}));
       if(stages.slice(start).some(x=>x.stage==='free_reservation'&&x.status==='fail'&&x.codes?.includes('42501')))
         await step('free_month_explicit_reservation',()=>read({client:freeReadClient(db,true),userId}));
     }
   }
   for(const feature of ['publish','database','custom_domain'])await step('feature_'+feature,async()=>{
      const d=await load('./src/lib/billing/v1FeatureAccess.ts').checkV1Feature(userId,feature);
      if(d?.status===503)throw Error('HOSTED_RENEWAL_POLICY_UNAVAILABLE');
   });
 }
 const runtime=load('./src/lib/build/hostedProductionRuntimeGrant.ts');
 const scopes=await step('runtime_scopes',()=>runtime.readHostedRuntimeGrantScopes(db));
 if(scopes.ok)await step('runtime_projection',()=>Promise.all(scopes.v.map(x=>runtime.projectHostedProductionRuntimeGrant(db,x))));
 await step('route_projection',()=>load('./src/lib/build/hostedProductionRouteGrant.ts').projectHostedProductionRouteGrants(db,process.env));
 }finally{await db.$disconnect();}
}
run().catch(()=>{process.exitCode=1;}).finally(()=>console.log('BILLING_DETAIL='+JSON.stringify(stages)));
'''

BILLING_DETAIL_STAGES=frozenset(('config','identity','privileges','owner_lookup','paid_access','capability_policy','free_month','feature_publish','feature_database','feature_custom_domain','runtime_scopes','runtime_projection','route_projection'))|frozenset(('free_user','free_reservation','free_subscription_guard','free_wallet','free_funding_guard','free_account','free_storage_guard','free_lot','free_count','free_commercial_policy','free_purchased','free_month_traced','free_month_explicit_reservation'))
BILLING_DETAIL_CODES=frozenset(('HOSTED_RENEWAL_POLICY_UNAVAILABLE','HOSTED_RENEWAL_PRIVILEGES_DENIED','WORKER_RUNTIME_ASSERTION_FAILED','HOSTED_RUNTIME_GRANT_DENIED','HOSTED_ROUTE_GRANT_DENIED','V1_FREE_ELIGIBILITY_REQUIRED','V1_FREE_FUNDING_CONFLICT','V1_FREE_STORAGE_CONFLICT'))
BILLING_DETAIL_CATEGORIES=frozenset(('permission denied','read-only transaction','does not exist','function','timeout','connection','invalid input','transaction'))

def billing_detail_result(raw):
    lines=[x[15:] for x in raw.decode('utf-8','replace').splitlines() if x.startswith('BILLING_DETAIL=')]
    need(len(lines)==1,'BILLING_DETAIL_RECEIPT')
    rows=json.loads(lines[0]);need(isinstance(rows,list) and len(rows)<=500,'BILLING_DETAIL_COUNT')
    for r in rows:
        need(isinstance(r,dict) and r.get('stage') in BILLING_DETAIL_STAGES and r.get('status') in ('pass','fail'),'BILLING_DETAIL_STAGE')
        if r['status']=='pass':need(set(r)=={'stage','status'},'BILLING_DETAIL_PASS_SHAPE')
        else:
            need(set(r)=={'stage','status','codes','categories'} and isinstance(r['codes'],list) and isinstance(r['categories'],list) and len(r['codes'])<=12 and len(r['categories'])<=8,'BILLING_DETAIL_FAILURE_SHAPE')
            need(all(isinstance(x,str) and (x in BILLING_DETAIL_CODES or re.fullmatch(r'(?:P[0-9]{4}|[0-9A-Z]{5})',x)) for x in r['codes']) and all(isinstance(x,str) and x in BILLING_DETAIL_CATEGORIES for x in r['categories']),'BILLING_DETAIL_REDACTION')
    return rows

def billing_refresh_review_remote(role,rid,tool,expected_coverage=''):
    import subprocess
    need(role in ('infra','web') and (role=='infra' and not expected_coverage or role=='web' and HEX.fullmatch(expected_coverage)),'BILLING_REFRESH_REVIEW_ARGS')
    need(os.geteuid()==0,'BILLING_REFRESH_ROOT');os.umask(0o077)
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as renewal
    import renewal_enrollment as enrollment, renewal_web_proof as web, renewal_owner_transition as owner
    d,m,cfg,pins,actual,scope,doc=tx.routine_context()
    need(actual==role and scope['run_id']==rid and renewal.billing_upgrade(cfg) and renewal.paired_policy(cfg) and renewal.refresh_policy(cfg) and cfg.get('runner') and not cfg.get('migration_plan') and not cfg.get('hosting_plan'),'BILLING_REFRESH_BOUND_SCOPE')
    engine,c,co,admission,a,app=tx.routine_modules()
    tx.safe(engine.BASE/'deployment.lock');fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,scope,cfg)
        v=tx.routine_state(d,scope,role)
        active=doc['evidence']['retained_hosting']['active'] if role=='infra' else tx.retained_active(doc['evidence']['retained_publications'])
        coverage=owner.route_coverage(active)
        billing_refresh_history(v,role,doc,coverage)
        phases=('fence','replace','open','restore','restore-open') if role=='infra' else ('deploy','rollback')
        need(not any(co.unit_active(tx.routine_unit(scope,role,p)) for p in phases),'BILLING_REFRESH_UNIT_ACTIVE')
        new=tx.routine_current(d,m,cfg,pins,role,scope,doc);tx.routine_plan_files(c,co,doc)
        if role=='infra':
            tx.routine_retained(c,doc)
            row=tx.routine_row(c,co,doc,co.RUNNER)
            need(admission.old_path(row)==admission.HOST and not admission.check_dir(admission.HOST) and admission.old_snapshot(c,row,False),'BILLING_REFRESH_RUNNER_FENCE')
            renewal.existing_infra(c,new,cfg,doc['evidence']['retained_hosting'],owner_mode=b'worker\n')
            need(tx.routine_state(d,scope,role)==v,'BILLING_REFRESH_JOURNAL_DRIFT')
            print('BILLING_REFRESH_INFRA_REVIEW='+json.dumps({'coverage':coverage,'owner':'worker','runner_admission':'closed'},sort_keys=True),flush=True)
            return
        need(coverage==expected_coverage,'BILLING_REFRESH_CROSS_HOST_COVERAGE')
        prior=doc['evidence']['renewal_retained_web'];renewal.check_retained_web_receipt(prior)
        need(renewal.replacement_mode(cfg,prior)=='paired-refresh','BILLING_REFRESH_POLICY')
        identity=renewal.worker_identity(doc);cluster=m['PLATFORM_SYSTEM_ID']
        signer=doc['baseline'][co.SIGNER];gate=tuple(signer[k] for k in ('id','image_id','started_at','restart_count'))
        def fence():
            tx.routine_retained(c,doc,(co.WEB,web.SERVICE))
            row=tx.routine_row(c,co,doc,co.WEB);b=doc['baseline'][co.WEB];st=row['State']
            need(co.stopped(row) and st['StartedAt']==b['started_at'] and st['ExitCode']==v['events'][4]['details']['exit_code'] and row['RestartCount']==b['restart_count'],'BILLING_REFRESH_EDITOR_FENCE')
            probe=a.ingress_probe(c,gate);need(probe['status']=='closed' and probe['drained'],'BILLING_REFRESH_INGRESS_FENCE')
            stopped=enrollment.inspect('container',web.SERVICE);st=stopped['State']
            need(web.identity(stopped)==prior['container'] and not st['Running'] and st['Status']=='exited' and st['ExitCode']==0 and not st.get('OOMKilled') and stopped['HostConfig']['RestartPolicy']['Name'] in ('','no'),'BILLING_REFRESH_STANDBY_FENCE')
            web.original_worker(identity);renewal.worker_protocol(new,identity,'worker')
            need(tx.routine_state(d,scope,role)==v,'BILLING_REFRESH_JOURNAL_DRIFT')
        fence()
        before,after=renewal.refresh_contract(prior,cfg)
        receipt=v['events'][11]['details'];need(receipt=={'before_sha256':tx.sha(tx.canonical(before)),'after_sha256':tx.sha(tx.canonical(after))},'BILLING_REFRESH_CONTRACT_RECEIPT_DRIFT')
        old_acl=enrollment.psql(retained_review_acl_sql(before,enrollment.ROLE,enrollment.FLAGS))
        new_acl=enrollment.psql(retained_review_acl_sql(after,enrollment.ROLE,enrollment.FLAGS))
        need(old_acl=='f' and new_acl=='t','BILLING_REFRESH_COMMITTED_ACL_DRIFT')
        print('BILLING_REFRESH_COMMITTED_ACL=PASS',flush=True)
        env=enrollment.env_from_worker(web.original_worker(identity),cluster)
        path=enrollment.ROOT/'application.env';raw=enrollment.read_private(path);enrollment.load_password(raw,env)
        command=enrollment.isolated_candidate_command()+['--network','zoeskoul_db_private','--env-file',str(path),cfg['app'],'scripts/zoebuild-generation-worker.cjs','--hosted-grants-check']
        try:
            result=subprocess.run(command,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=60)
            diagnostic=billing_projection_diagnostic(result.stdout,result.stderr,result.returncode)
            if result.returncode==0:
                try:enrollment.projection(result.stdout.decode(),len(active),coverage);diagnostic['coverage']='match'
                except Exception:diagnostic['coverage']='mismatch'
        except subprocess.TimeoutExpired:
            diagnostic={'returncode':None,'phase':'timeout','codes':[],'passed':[]}
        need(enrollment.read_private(path)==raw,'BILLING_REFRESH_CREDENTIAL_DRIFT')
        fence()
        print('BILLING_REFRESH_PROJECTION_DIAGNOSTIC='+json.dumps(diagnostic,sort_keys=True),flush=True)
        if diagnostic['returncode']!=0:
            fence()
            deep=enrollment.isolated_candidate_command()+['--network','zoeskoul_db_private','--env-file',str(path),cfg['app'],'-e',BILLING_DETAIL_JS,json.dumps(sorted(active))]
            try:
                result=subprocess.run(deep,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=120)
                detail={'returncode':result.returncode,'stages':billing_detail_result(result.stdout)}
            except subprocess.TimeoutExpired:
                detail={'returncode':None,'stages':[],'timeout':True}
            need(enrollment.read_private(path)==raw,'BILLING_REFRESH_CREDENTIAL_DRIFT');fence()
            print('BILLING_REFRESH_DETAILED_DIAGNOSTIC='+json.dumps(detail,sort_keys=True),flush=True)
        print('BILLING_REFRESH_REVIEW=COMPLETE NO_ACL_WRITES=YES NO_OWNER_WRITES=YES NO_SERVICE_REPLACEMENT=YES',flush=True)
    finally:os.close(fd)


def billing_refresh_review_local(argv):
    p=argparse.ArgumentParser();p.add_argument('manifest',type=P);p.add_argument('--run-id',required=True);p.add_argument('--coordinator-sha',required=True);n=p.parse_args(argv)
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha),'BILLING_REFRESH_REVIEW_PIN')
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text()
    def command(role,*extra):return 'sudo '+shlex.join(['/usr/bin/python3','-I','-B','-c',source,'--billing-refresh-review-remote',role,n.run_id,n.coordinator_sha,*extra])
    raw=deploy.status_ssh(m,'infra',command('infra'),capture=True)
    rows=[json.loads(x.split('=',1)[1]) for x in raw.decode().splitlines() if x.startswith('BILLING_REFRESH_INFRA_REVIEW=')]
    need(len(rows)==1 and set(rows[0])=={'coverage','owner','runner_admission'} and HEX.fullmatch(rows[0]['coverage']) and rows[0]['owner']=='worker' and rows[0]['runner_admission']=='closed','BILLING_REFRESH_INFRA_RECEIPT')
    deploy.status_ssh(m,'web',command('web',rows[0]['coverage']))


def billing_refresh_review_selftest():
    import copy
    def ev(n,d):return {'event':n,'details':d,'time':'fixture'}
    cov='a'*64;runner='1'*64;editor='2'*64;signer='3'*64;prior={'container':{'id':'4'*64}}
    policy={'Name':'unless-stopped','MaximumRetryCount':0}
    doc={'component_selected':True,'baseline':{'zoebuild-runner-runner-1':{'id':runner},'zoebuild-web-zoebuild-1':{'id':editor,'restart_policy':policy},'zoebuild-web-zoebuild-ingress-signer-1':{'id':signer}},'evidence':{'renewal_retained_infra':True,'ingress_enrolled':True,'renewal_retained_web':prior}}
    path='/var/lib/zoebuild-deploy/runner-admission'
    infra=[{'id':runner,'path':path,'marker':{'uid':0,'gid':0,'mode':292}},{'id':runner,'path':path},{'id':runner,'zero_samples':3},{'id':runner},{},{'before':'independent','after':'worker','coverage':cov},{'owner':'worker','switched_at_ms':1},{'owner':'worker','coverage':cov}]
    web=[{}, {'previously_closed':False},{'id':signer},{'name':'zoebuild-web-zoebuild-1','id':editor,'restart_policy':policy},{'name':'zoebuild-web-zoebuild-1','id':editor,'exit_code':1},{'phase':'fence'},{'phase':'fence'},{'coverage':cov},{},{'container':prior['container']},{'container':prior['container']},{'before_sha256':'b'*64,'after_sha256':'c'*64},{}]
    rejects=0
    for role,names,details,error,phase in [('infra',BILLING_REFRESH_INFRA_EVENTS,infra,'ROUTINE_RENEWAL_HANDOFF_REVIEW','fence'),('web',BILLING_REFRESH_WEB_EVENTS,web,'RENEWAL_PEER_CLOSED','deploy')]:
        v={'schema':1,'role':role,'status':'blocked','prior':'new','phase':phase,'error':error,'events':[ev(n,d) for n,d in zip(names,details)]}
        if role=='infra':v['renewal_handoff']={'phase':'running'}
        billing_refresh_history(v,role,doc,cov)
        for edit in (lambda z:z.update(status='running'),lambda z:z['events'].pop(),lambda z:z['events'].append(ev('unreviewed',{})),lambda z:z.update(checkpoint={}),lambda z:z['events'][-1]['details'].update(unreviewed=True)):
            bad=copy.deepcopy(v);edit(bad)
            try:billing_refresh_history(bad,role,doc,cov)
            except RuntimeError:rejects+=1
            else:raise AssertionError('accepted altered checkpoint')
    redacted=billing_projection_diagnostic(b'WORKER_TYPESCRIPT_RUNTIME=PASS\nsecret\n',b'WORKER_RUNTIME_IMPORT_GATE=FAIL PHASE=hosted-grants\nWORKER_ERROR_CODE=P2010\nsecret password\n',1)
    need(redacted=={'returncode':1,'phase':'hosted-grants','codes':['P2010'],'passed':['WORKER_TYPESCRIPT_RUNTIME']},'BILLING_REFRESH_DIAGNOSTIC_REDACTION')
    need(billing_detail_result(b'BILLING_DETAIL=[{"stage":"identity","status":"pass"}]')==[{'stage':'identity','status':'pass'}],'BILLING_DETAIL_TEST')
    try:billing_detail_result(b'BILLING_DETAIL=[{"stage":"identity","status":"fail","codes":["secret password"],"categories":[]}]')
    except RuntimeError:pass
    else:raise AssertionError('accepted unreviewed diagnostic')
    print('BILLING_REFRESH_REVIEW_SELF_TEST=PASS positive=3 negative='+str(rejects+1)+' redaction=2 NO_HOST_ACCESS=YES')

def main():
    if sys.argv[1:]==['--billing-refresh-review-self-test']:billing_refresh_review_selftest();return
    if sys.argv[1:2]==['--billing-refresh-review']:billing_refresh_review_local(sys.argv[2:]);return
    if len(sys.argv) in (5,6) and sys.argv[1]=='--billing-refresh-review-remote':
        try:billing_refresh_review_remote(*sys.argv[2:])
        except Exception as exc:
            print('BILLING_REFRESH_REVIEW_BLOCKED='+retained_review_error(exc),flush=True);sys.exit(1)
        return
    if sys.argv[1:]==['--post-restore-self-test']:post_restore_selftest();return
    if sys.argv[1:2]==['--post-restore-reconcile']:post_restore_local(sys.argv[2:]);return
    if len(sys.argv)==7 and sys.argv[1]=='--post-restore-remote':
        try:post_restore_remote(*sys.argv[2:])
        except Exception as exc:
            print('POST_RESTORE_BLOCKED='+retained_review_error(exc),flush=True);sys.exit(1)
        return
    if sys.argv[1:2]==['--early-renewal']:early_local(sys.argv[2:]);return
    if len(sys.argv) in (6,7) and sys.argv[1]=='--early-renewal-remote':
        try:early_remote(*sys.argv[2:])
        except Exception as exc:
            print('EARLY_RESTORE_BLOCKED='+retained_review_error(exc),flush=True);sys.exit(1)
        return
    if sys.argv[1:]==['--early-renewal-self-test']:early_selftest();return

    if sys.argv[1:]==['--retained-restore-self-test']:retained_restore_selftest();return
    if sys.argv[1:2]==['--retained-restore']:retained_review_local(sys.argv[2:],restore=True);return
    if len(sys.argv)==8 and sys.argv[1]=='--retained-restore-remote':
        try:retained_review_remote(*sys.argv[2:])
        except Exception as exc:
            print('RETAINED_RESTORE_BLOCKED='+retained_review_error(exc),flush=True);sys.exit(1)
        return
    if sys.argv[1:]==['--retained-review-self-test']:retained_review_selftest();return
    if sys.argv[1:2]==['--retained-review']:retained_review_local(sys.argv[2:]);return
    if len(sys.argv)==5 and sys.argv[1]=='--retained-review-remote':
        try:retained_review_remote(*sys.argv[2:])
        except Exception as exc:
            print('RETAINED_REVIEW_BLOCKED='+retained_review_error(exc),flush=True);sys.exit(1)
        return
    if sys.argv[1:]==['--self-test']:selftest();return
    if len(sys.argv) in (8,9) and sys.argv[1]=='--remote':
        _,_,role,action,rid,tool,count,fingerprint,*mode=sys.argv;need(mode in ([],['enrolled']),'RECOVERY_MODE');remote(role,action,rid,tool,int(count),fingerprint,bool(mode));return
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest',type=P);parser.add_argument('--run-id',required=True);parser.add_argument('--coordinator-sha',required=True)
    parser.add_argument('--checkpoint-count',required=True,type=int);parser.add_argument('--checkpoint-fingerprint',required=True)
    parser.add_argument('--confirm-restore-original',required=True,action='store_true');parser.add_argument('--confirm-rollback-enrolled-control',action='store_true');n=parser.parse_args()
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha) and n.checkpoint_count>=0 and re.fullmatch('[a-f0-9]{32}',n.checkpoint_fingerprint),'PREWRITE_RECOVERY_ARGS')
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text()
    for role,action in (('web','check'),('infra','restore'),('web','restore')):
        args=['/usr/bin/python3','-I','-B','-c',source,'--remote',role,action,n.run_id,n.coordinator_sha,str(n.checkpoint_count),n.checkpoint_fingerprint]
        if n.confirm_rollback_enrolled_control:args.append('enrolled')
        print('RENEWAL_RECOVERY='+role+':'+action,flush=True)
        deploy.ssh(m,role,'sudo '+shlex.join(args))
    print('ORIGINAL_PRODUCTION_RESTORED=PASS NO_MIGRATIONS=YES NO_IMAGE_REPLACEMENT=YES',flush=True)


if __name__=='__main__':main()
