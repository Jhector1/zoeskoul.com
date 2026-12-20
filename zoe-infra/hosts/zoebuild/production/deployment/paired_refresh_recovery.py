"""One-run recovery for the observed paired-refresh ACK failure.
Never switches ownership, replaces services, dispatches migration or retries activation.
Restores original editor and Runner admission; retains candidate renewal.
"""
import argparse, hashlib, json, os, pathlib, re, shlex, stat, sys, time
P=pathlib.Path
HEX=re.compile(r'[a-f0-9]{64}')
RID='f88fe9ccdb6bfe4a3b5dba646bbf0c76924e6f041f2ef04db6c6adfe4a60c390'
TOOL='553e5ec79afba702aa7e2343f18cbedf4bd84c4f9d4e5abb9a58855a65c2a9f4'
RELEASE='683c80cd34fa007c769830d8eb61ff5673ff417f'
COVERAGE='75a110a4df8caa0d9980a7ef5542c33834ebe457b5b028820715989978173172'
APP='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:3a33e9684ba5fad740922d829d964949ddf9c8d1c5c0bc68e9c2939dfb666c17'

def need(ok, code):
    if not ok: raise RuntimeError(code)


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


def retained_review_error(exc):
    # Exception text may contain subprocess arguments or secrets. Emit only
    # an exact symbolic error code, otherwise the exception class.
    value=str(exc)
    return value if type(exc) is RuntimeError and re.fullmatch('[A-Z][A-Z0-9_]{2,100}',value) else type(exc).__name__


INFRA_EVENTS=(
 'old-runner-admission-close-intent','old-runner-admission-closed',
 'old-runner-drain-verified','old-runner-stop-deferred-for-retained-renewal',
 'renewal-handoff-infra-intent','renewal-paired-owner-switch-intent',
 'renewal-paired-owner-selected','renewal-paired-owner-proved',
 'renewal-paired-owner-switch-intent','renewal-paired-owner-selected',
 'renewal-paired-owner-recovery-required','renewal-paired-owner-restore-unconfirmed')
WEB_EVENTS=(
 'maintenance-started','ingress-close-intent','ingress-drained','stop-intent','stopped',
 'infra-phase-submit','infra-phase-verified','renewal-handoff-requested',
 'renewal-refresh-projection-preflight-proved','renewal-refresh-stop-intent',
 'renewal-refresh-predecessor-stopped','renewal-refresh-projection-proved',
 'renewal-refresh-remove-intent','renewal-standby-start-intent',
 'renewal-standby-proved','renewal-refresh-standby-proved')

def selection(owner, ms):
    return {'owner':owner,'switched_at_ms':ms}

def history(v,role,doc,cfg):
    need(role in ('infra','web') and v['schema']==1 and v['role']==role and
         v['scope']['run_id']==RID and v['status']=='blocked' and v['prior']=='new',
         'PAIRED_RECOVERY_JOURNAL_STATE')
    need(cfg['release']==RELEASE and cfg['app']==APP and not cfg.get('hosting_plan'),
         'PAIRED_RECOVERY_RELEASE_SCOPE')
    need(not any(k in v for k in ('checkpoint','containers','overlays','overlay_hashes',
                                 'restored','restored_mode','shared_web_process','paired_refresh_recovery')),
         'PAIRED_RECOVERY_LATER_MUTATION')
    events=v['events'];names=tuple(e['event'] for e in events);details=[e['details'] for e in events]
    b=doc['baseline']
    if role=='infra':
        need(names==INFRA_EVENTS and v['phase']=='fence' and v['error']=='ROUTINE_RENEWAL_HANDOFF_REVIEW'
             and v['renewal_handoff']=={'phase':'running'} and doc['evidence']['renewal_retained_infra'] is True,
             'PAIRED_RECOVERY_INFRA_HISTORY')
        ident=b['zoebuild-runner-runner-1']['id'];path='/var/lib/zoebuild-deploy/runner-admission'
        first=details[6].get('switched_at_ms');second=details[9].get('switched_at_ms')
        need(type(first) is int and type(second) is int and 0<first<second,
             'PAIRED_RECOVERY_SWITCH_TIMES')
        need(details==[
            {'id':ident,'path':path,'marker':{'gid':0,'uid':0,'mode':292}},
            {'id':ident,'path':path},{'id':ident,'zero_samples':3},{'id':ident},{},
            {'before':'independent','after':'worker','coverage':COVERAGE},selection('worker',first),
            {'owner':'worker','coverage':COVERAGE},
            {'before':'worker','after':'independent','coverage':COVERAGE},selection('independent',second),
            {'attempted_owner':'independent'},{'owner':'worker'}],
            'PAIRED_RECOVERY_INFRA_EVENTS')
        return second
    need(names==WEB_EVENTS and v['phase']=='deploy' and v['error']=='BrokenPipeError'
         and 'renewal_handoff' not in v and doc['component_selected'] is True
         and doc['evidence']['ingress_enrolled'] is True,'PAIRED_RECOVERY_WEB_HISTORY')
    prior=doc['evidence']['renewal_retained_web'];old=prior['container'];new=details[-1]['container']
    need(prior['domain_mode']=='paired' and new!=old and new['image_id']==APP.split('@')[1]
         and set(new)=={'id','image_id','started_at','restart_count'} and HEX.fullmatch(new['id'])
         and type(new['restart_count']) is int and new['restart_count']==0,'PAIRED_RECOVERY_RENEWAL_IDENTITY')
    editor=b['zoebuild-web-zoebuild-1'];signer=b['zoebuild-web-zoebuild-ingress-signer-1']
    stop=details[4]
    need(set(stop)=={'name','id','exit_code'} and stop['name']=='zoebuild-web-zoebuild-1'
         and stop['id']==editor['id'] and type(stop['exit_code']) is int,'PAIRED_RECOVERY_EDITOR_STOP')
    need(details==[{}, {'previously_closed':False},{'id':signer['id']},
        {'id':editor['id'],'name':stop['name'],'restart_policy':editor['restart_policy']},stop,
        {'phase':'fence'},{'phase':'fence'},{'coverage':COVERAGE},{},
        {'container':old},{'container':old},{},{'id':old['id']},{'image':APP},
        {'container':new},{'container':new}], 'PAIRED_RECOVERY_WEB_EVENTS')
    return new

def remote(role,action,expected_key=''):
    need(os.geteuid()==0 and action in ('review','restore') and role in ('infra','web')
         and (action=='review' or HEX.fullmatch(expected_key)), 'PAIRED_RECOVERY_ACTION')
    os.umask(0o077)
    code=bound_package(RID,TOOL);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as renewal
    import renewal_web_proof as web, renewal_owner_transition as owner
    import renewal_control_transition as control, renewal_enrollment as enrollment
    import coordinator_peer as peer
    d,m,cfg,pins,actual,s,doc=tx.routine_context()
    need(actual==role and s['run_id']==RID and renewal.refresh_policy(cfg)
         and renewal.paired_policy(cfg) and not renewal.billing_upgrade(cfg),'PAIRED_RECOVERY_BOUND_SCOPE')
    engine,c,co,admission,a,app=tx.routine_modules()
    tx.safe(engine.BASE/'deployment.lock');fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);tx.routine_require_approval(d,s,cfg)
        v=tx.routine_state(d,s,role);receipt=history(v,role,doc,cfg)
        need(not any(co.unit_active(tx.routine_unit(s,role,p)) for p in
                     ('deploy','rollback','fence','replace','open','restore','restore-open')),
             'PAIRED_RECOVERY_UNIT_ACTIVE')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc)
        tx.routine_plan_files(c,co,doc)
        record=tx.routine_record(d,v)
        def archive():
            raw=(d/'routine-journal.json').read_bytes()
            need(json.loads(raw)==v,'PAIRED_RECOVERY_JOURNAL_DRIFT')
            digest=tx.sha(raw)
            peer.install_exact(d/('routine-paired-refresh-original-'+digest+'.json'),raw)
            record('paired-refresh-recovery-intent',{'archive_sha256':digest,'previous_error':v['error']})
            return digest
        if role=='infra':
            expected=doc['evidence']['retained_hosting'];active=expected['active']
            need(len(active)==2 and owner.route_coverage(active)==COVERAGE,'PAIRED_RECOVERY_INFRA_COVERAGE')
            def retained():
                renewal.existing_infra(c,new,cfg,expected)
                p,_=a.rootless(c,'zoebuild-publish');auth=P(p.pw_dir)/'.ssh/authorized_keys'
                raw=auth.read_bytes()
                need(tx.sha(raw)==expected['configSha256'][str(auth)],'PAIRED_RECOVERY_KEY_DRIFT')
                keys=[line for line in raw.decode().splitlines() if '--ssh-renewal"' in line]
                need(len(keys)==1,'PAIRED_RECOVERY_KEY_SCOPE')
                key='ssh-ed25519 '+keys[0].split(' ssh-ed25519 ',1)[1];control.renewal_key(key)
                return tx.sha(key.encode())
            def guard():
                tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc)
                row=tx.routine_row(c,co,doc,co.RUNNER)
                need(admission.old_path(row)==admission.HOST and not admission.check_dir(admission.HOST)
                     and admission.old_snapshot(c,row,False),'PAIRED_RECOVERY_RUNNER_FENCE')
                user,executor=a.rootless(c,'zoebuild-exec')
                need(user.pw_uid==doc['evidence']['rootless_uid'] and not c.snapshot(executor),
                     'PAIRED_RECOVERY_EXECUTOR_BUSY')
                tx.routine_live_config(c,co,new,doc,co.RUNNER,'old',v)
                need(retained()==key_sha,'PAIRED_RECOVERY_KEY_CHANGED')
                return row
            key_sha=retained();row=guard()
            need(tx.routine_state(d,s,role)==v,'PAIRED_RECOVERY_JOURNAL_DRIFT')
            if action=='restore':
                need(key_sha==expected_key,'PAIRED_RECOVERY_CROSS_HOST_KEY')
                svc=dict(co.service(doc,co.RUNNER),candidate_image_id=row['Image'])
                digest=archive()
                def open_gate():admission.change_gate(c,svc,row['Id'],True,guard,record)
                def final_proof():
                    need(retained()==key_sha,'PAIRED_RECOVERY_KEY_CHANGED')
                    proof=dict(v,status='rolled-back',restored_mode='old')
                    proof.pop('renewal_handoff')
                    need(tx.routine_infra_proof(d,m,cfg,pins,role,s,doc,proof)==('rolled-back',False,False),
                         'PAIRED_RECOVERY_INFRA_FINAL')
                def close_gate():
                    if admission.check_dir(admission.HOST):
                        def identity_guard():
                            need(tx.routine_row(c,co,doc,co.RUNNER)['Id']==row['Id'],
                                 'PAIRED_RECOVERY_CLOSE_IDENTITY')
                        admission.change_gate(c,svc,row['Id'],False,identity_guard,record)
                def commit():
                    record('paired-refresh-runner-restored',{'archive_sha256':digest,'owner':'independent'})
                    v['paired_refresh_recovery']={'archive_sha256':digest,'unresolved_handoff':v.pop('renewal_handoff'),
                                                  'renewal_retained':True,'coverage':COVERAGE}
                    tx.routine_save(d,v,status='rolled-back',restored_mode='old',finished=engine.now())
                retained_gate_commit(open_gate,final_proof,commit,close_gate)
                print('PAIRED_REFRESH_RUNNER_RESTORED=PASS',flush=True)
        else:
            active=tx.retained_active(doc['evidence']['retained_publications'])
            prior=doc['evidence']['renewal_retained_web'];renewal.check_retained_web_receipt(prior)
            need(len(active)==2 and owner.route_coverage(active)==COVERAGE and
                 renewal.replacement_mode(cfg,prior)=='paired-refresh','PAIRED_RECOVERY_WEB_COVERAGE')
            worker=renewal.worker_identity(doc);key_sha=prior['key_sha256']
            signer=doc['baseline'][co.SIGNER];gate=(signer['id'],signer['image_id'],signer['started_at'],signer['restart_count'])
            base=doc['baseline'][co.WEB];stop=v['events'][4]['details']
            def renewal_proof():
                need(tx.sha(renewal.public_key().encode())==key_sha,'PAIRED_RECOVERY_KEY_CHANGED')
                deadline=time.monotonic()+12
                while True:
                    try:
                        proof=web.probe(m['PLATFORM_SYSTEM_ID'],cfg['app'],cfg['release'],worker,'active',
                                        expected_container=receipt,routes=2,coverage=COVERAGE,timeout=5)
                        owner.web_proof(proof,'active',active,receipt);return
                    except (RuntimeError,ValueError,KeyError):
                        if time.monotonic()>=deadline:raise RuntimeError('PAIRED_RECOVERY_WEB_PROOF') from None
                        time.sleep(.2)
            def acl():
                js=enrollment.CONTRACT.replace('hostedRenewalColumns(false)','hostedRenewalColumns(true)')
                raw=enrollment.out(enrollment.D+['exec','--user','node',receipt['id'],'node','-e',js],timeout=20)
                contract=enrollment.contract_check(json.loads(raw),True)
                need(enrollment.psql(retained_review_acl_sql(contract,enrollment.ROLE,enrollment.FLAGS))=='t',
                     'PAIRED_RECOVERY_ACL_DRIFT')
            def common():
                tx.routine_plan_files(c,co,doc);tx.routine_retained(c,doc,(co.WEB,web.SERVICE))
                need(a.ingress_probe(c,gate)['drained'],'PAIRED_RECOVERY_INGRESS_FENCE')
                web.original_worker(worker);renewal_proof()
            def fenced():
                common();row=tx.routine_row(c,co,doc,co.WEB);st=row['State']
                need(co.stopped(row) and st['Status']=='exited' and st['StartedAt']==base['started_at']
                     and st['ExitCode']==stop['exit_code'] and row['RestartCount']==base['restart_count']
                     and not st.get('OOMKilled') and not st.get('Paused'),'PAIRED_RECOVERY_EDITOR_DRIFT')
                need(tx.routine_workload_idle(co,doc),'PAIRED_RECOVERY_WORKLOAD_DRIFT')
            def remote_state(want):
                r=tx.routine_rpc(d,m,s)
                need(r['status']==want and not r['active'],'PAIRED_RECOVERY_REMOTE_STATE')
            fenced();acl();tx.routine_ledger(c,co,a,new,doc);fenced()
            remote_state('blocked' if action=='review' else 'rolled-back')
            need(tx.routine_state(d,s,role)==v,'PAIRED_RECOVERY_JOURNAL_DRIFT')
            if action=='restore':
                need(key_sha==expected_key,'PAIRED_RECOVERY_CROSS_HOST_KEY')
                digest=archive();tx.routine_start_original(c,co,doc,co.WEB,record)
                tx.routine_ledger(c,co,a,new,doc)
                def reopen_guard():
                    common();remote_state('rolled-back');engine.health('web')
                    tx.routine_live_config(c,co,new,doc,co.WEB,'old',v)
                    need(tx.routine_row(c,co,doc,co.WEB)['HostConfig']['RestartPolicy']==base['restart_policy'],
                         'PAIRED_RECOVERY_EDITOR_POLICY')
                def open_gate():a.ingress_open(c,gate,reopen_guard,record)
                def final_proof():
                    need(a.ingress_probe(c,gate)['status']=='open','PAIRED_RECOVERY_INGRESS_FINAL')
                    renewal_proof();engine.health('web')
                def close_gate():
                    if not a.ingress_dir():a.ingress_close(record)
                def commit():
                    record('rollback-health-passed',{'migrations_applied':0,'images_removed':False,
                          'customer_acceptance':False,'paired_refresh_archive_sha256':digest,'renewal_retained':True})
                    tx.routine_save(d,v,status='rolled-back',finished=engine.now(),
                        paired_refresh_recovery={'archive_sha256':digest,'renewal_retained':True,
                                                 'coverage':COVERAGE,'container':receipt})
                retained_gate_commit(open_gate,final_proof,commit,close_gate)
                print('PAIRED_REFRESH_EDITOR_RESTORED=PASS',flush=True)
        print('PAIRED_REFRESH_EVIDENCE='+json.dumps({'role':role,'run_id':RID,'coverage':COVERAGE,
                                                   'key_sha256':key_sha},sort_keys=True),flush=True)
    finally:os.close(fd)

def local(argv):
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('manifest',type=P)
    p.add_argument('--confirm-restore-original',action='store_true')
    n=p.parse_args(argv)
    import deploy
    m=deploy.manifest(n.manifest.resolve());source=P(__file__).read_text()
    def invoke(role,action,key=''):
        args=['/usr/bin/python3','-I','-B','-c',source,'--remote',role,action,key]
        command='sudo '+shlex.join(args)
        print('PAIRED_RECOVERY_STEP='+role+':'+action,flush=True)
        raw=(deploy.status_ssh(m,role,command,capture=True) if action=='review'
             else deploy.ssh(m,role,command,capture=True))
        lines=raw.decode().splitlines()
        proofs=[json.loads(x.split('=',1)[1]) for x in lines if x.startswith('PAIRED_REFRESH_EVIDENCE=')]
        need(len(proofs)==1,'PAIRED_RECOVERY_RECEIPT')
        proof=proofs[0]
        need(set(proof)=={'role','run_id','coverage','key_sha256'} and proof['role']==role
             and proof['run_id']==RID and proof['coverage']==COVERAGE and HEX.fullmatch(proof['key_sha256']),
             'PAIRED_RECOVERY_RECEIPT_SCOPE')
        if action=='restore':
            marker='PAIRED_REFRESH_'+('RUNNER' if role=='infra' else 'EDITOR')+'_RESTORED=PASS'
            need(marker in lines and proof['key_sha256']==key,'PAIRED_RECOVERY_RESTORE_RECEIPT')
        return proof['key_sha256']
    key=invoke('infra','review');need(invoke('web','review')==key,'PAIRED_RECOVERY_CROSS_HOST_KEY')
    print('PAIRED_REFRESH_RECOVERY_REVIEW=PASS',flush=True)
    if n.confirm_restore_original:
        invoke('infra','restore',key);invoke('web','restore',key)
        print('PAIRED_REFRESH_ORIGINAL_EDITOR_AND_RUNNER_RESTORED=PASS NEW_RENEWAL_RETAINED=YES FULL_RELEASE_ACTIVATED=NO',flush=True)

if __name__=='__main__':
    try:
        if len(sys.argv)==5 and sys.argv[1]=='--remote':remote(*sys.argv[2:])
        else:local(sys.argv[1:])
    except Exception as exc:
        print('PAIRED_REFRESH_RECOVERY_BLOCKED='+retained_review_error(exc),flush=True)
        sys.exit(1)
