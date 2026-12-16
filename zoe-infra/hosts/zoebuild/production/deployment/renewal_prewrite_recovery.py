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


def main():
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
