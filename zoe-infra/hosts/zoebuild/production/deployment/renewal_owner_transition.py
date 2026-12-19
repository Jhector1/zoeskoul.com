"""Private, fenced owner handoff after occupied control enrollment.

The caller is the durable two-host coordinator; it must retain the old worker,
freeze publication mutations, and provide bounded live Web probes. No public
entrypoint and no change to the main activation guard. An uncertain outcome is
journalled and must be reconciled, never silently replayed.
"""
import contextlib, fcntl, os, pathlib, re, stat, time
import activation as a
import coordinator_peer as peer
import deploy as engine
import hosting_upgrade as h
import renewal_control_transition as control

P=pathlib.Path
OWNER=control.OWNER
LOCK_NAME='.zoebuild-renewal-owner.lock'

def need(v,msg):
    if not v:raise RuntimeError(msg)

def milliseconds():return time.time_ns()//1000000

def marker(path=OWNER,uid=0):
    s=path.parent.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022 and path.parent.resolve(strict=True)==path.parent,'RENEWAL_OWNER_PARENT')
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    except FileNotFoundError:return None
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o644 and s.st_nlink==1 and s.st_size<=12,'RENEWAL_OWNER_MARKER')
        raw=f.read(13);need(raw in (b'worker\n',b'independent\n'),'RENEWAL_OWNER_MARKER_VALUE');return raw

def set_marker(path,before,after,uid=0):
    # Called under the exact controller lock. The original absent marker is
    # restored on rollback rather than manufacturing a different baseline.
    need(before!=after and marker(path,uid)==before and after in (None,b'worker\n',b'independent\n'),'RENEWAL_OWNER_MARKER_DRIFT')
    if after is None:
        path.unlink();h.sync_dir(path.parent)
    else:
        peer.atomic_bytes(path,after,mode=0o644,uid=uid,gid=0 if uid==0 else os.getgid(),expected=None if before is None else control.sha(before))
    need(marker(path,uid)==after,'RENEWAL_OWNER_MARKER_WRITE')

@contextlib.contextmanager
def exclusive(home,uid,timeout=1.0):
    """Same existing inode as production_hosted_control.renewal_owner_lock."""
    path=P(home)/LOCK_NAME
    fd=os.open(path,os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC|os.O_NONBLOCK)
    try:
        s=os.fstat(fd);need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1,'RENEWAL_OWNER_LOCK_SCOPE')
        deadline=time.monotonic()+timeout
        while True:
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);break
            except BlockingIOError:
                need(time.monotonic()<deadline,'RENEWAL_OWNER_LOCK_BUSY');time.sleep(.025)
        def same_inode():
            observed=path.lstat();current=os.fstat(fd)
            need(stat.S_ISREG(observed.st_mode) and observed.st_uid==uid and stat.S_IMODE(observed.st_mode)==0o600 and observed.st_nlink==current.st_nlink==1 and (observed.st_dev,observed.st_ino)==(s.st_dev,s.st_ino),'RENEWAL_OWNER_LOCK_REPLACED')
        same_inode();yield same_inode;same_inode()
    finally:os.close(fd)

def enrolled(c,m,plan,receipt,run_dir):
    """Prove the enrolled controller and gateway are still the reviewed ones."""
    a.safe_root(run_dir,True);work=run_dir/'occupied-renewal-control';a.safe_root(work,True)
    for n in ('plan.json','journal.json'):a.safe_root(work/n)
    digest=control.sha(control.canonical(plan));journal=engine.read(work/'journal.json')
    need(engine.read(work/'plan.json')==plan and journal=={'schema':1,'phase':'enrolled-worker-retained','plan_sha256':digest,'owner':'worker','activation_authorized':False},'RENEWAL_OWNER_CONTROL_NOT_ENROLLED')
    need(receipt=={'schema':1,'plan_sha256':digest,'retained':receipt.get('retained'),'owner':'worker','gateway_replaced':False,'customer_containers_replaced':False,'activation_authorized':False},'RENEWAL_OWNER_CONTROL_RECEIPT')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_OWNER_PUBLISHER')
    old=P(plan['expected']['controller']);new=P(plan['new_controller']);auth=P(plan['authorized_keys'])
    need(h.old_controller_pins(new)==plan['controller_pins'] and stat.S_IMODE(h.safe_file(old/control.CONTROL,(0,)).st_mode)==0o600,'RENEWAL_OWNER_PREDECESSOR_REACHABLE')
    control.retained_equal(plan['expected'],receipt['retained'],auth,plan['new_auth_sha256'])
    need(h.retained_platform_snapshot(c,m,additional_control=new)==receipt['retained'],'RENEWAL_OWNER_RETAINED_DRIFT')
    return p,old,plan['expected']['active']

def grant_window(times,expected,now,minimum,after=None):
    need(set(times)==set(expected) and bool(times),'RENEWAL_OWNER_GRANT_SET')
    for t in times.values():
        need(set(t)=={'issuedAtMs','expiresAtMs'} and type(t['issuedAtMs']) is int and type(t['expiresAtMs']) is int and t['expiresAtMs']-t['issuedAtMs']==10000 and t['expiresAtMs']>now+minimum and (after is None or t['issuedAtMs']>after),'RENEWAL_OWNER_GRANT_WINDOW')
    return min(t['expiresAtMs'] for t in times.values())

def route_coverage(expected,*,database_projects=()):
    fields=('operationId','deploymentId','fence','sourceVersion','artifactHash','objectSha256','activatedAt','hostname')
    need(0<len(expected)<=16,'RENEWAL_OWNER_COVERAGE_SCOPE')
    # The caller must derive this exact set from independent retained inventory.
    # Never infer database membership from the Web service health reply.
    need(isinstance(database_projects,(list,tuple)) and all(isinstance(k,str) for k in database_projects) and len(set(database_projects))==len(database_projects) and set(database_projects)<=set(expected),'RENEWAL_OWNER_DATABASE_SCOPE')
    selected=set(database_projects)
    rows=[[project,*(identity[k] for k in fields),project in selected,*control.route_identity_fields(identity)] for project,identity in sorted(expected.items())]
    return control.sha(control.canonical(rows))

def web_proof(value,mode,expected=None,container=None,*,database_projects=(),database_coverage=None):
    need(isinstance(database_projects,(list,tuple)) and ((not database_projects and database_coverage is None) or (mode=='active' and bool(database_projects) and isinstance(database_coverage,str) and re.fullmatch('[a-f0-9]{64}',database_coverage))),'RENEWAL_OWNER_DATABASE_SCOPE')
    fields={'schema','container','mode','routes','coverage_sha256'}|({'database_count','database_coverage_sha256'} if database_projects else set())
    need(isinstance(value,dict) and set(value)==fields and value['schema']==1 and value['mode']==mode,'RENEWAL_OWNER_WEB_PROOF')
    identity=value['container'];need(isinstance(identity,dict) and set(identity)=={'id','image_id','started_at','restart_count'} and re.fullmatch('[a-f0-9]{64}',identity['id']) and re.fullmatch('sha256:[a-f0-9]{64}',identity['image_id']) and isinstance(identity['started_at'],str) and bool(identity['started_at']) and type(identity['restart_count']) is int and identity['restart_count']>=0,'RENEWAL_OWNER_WEB_IDENTITY')
    if container is not None:need(identity==container,'RENEWAL_OWNER_WEB_RESTART')
    if mode=='standby':need(value['routes'] is None and value['coverage_sha256'] is None,'RENEWAL_OWNER_STANDBY_PROOF')
    else:
        coverage=route_coverage(expected,database_projects=database_projects) if database_projects else route_coverage(expected)
        need(type(value['routes']) is int and value['routes']==len(expected) and value['coverage_sha256']==coverage,'RENEWAL_OWNER_WEB_COVERAGE')
        if database_projects:need(type(value['database_count']) is int and value['database_count']==len(database_projects) and value['database_coverage_sha256']==database_coverage,'RENEWAL_OWNER_WEB_DATABASE_COVERAGE')
    return identity

@contextlib.contextmanager
def fresh_existing_window(p,code,expected,before,assert_fenced):
    """Exact read-only pre-switch checks, reused by the live preflight.

    The exclusive lock prevents a concurrent renewal writer from changing
    the sampled grant before the caller uses it. No remote callback occurs
    while the grant window is being consumed or while this lock is held.
    """
    need(before in (b'independent\n',b'worker\n'),'RENEWAL_PAIRED_OWNER_SCOPE')
    assert_fenced();need(marker()==before,'RENEWAL_PAIRED_OWNER_DRIFT')
    # Complete remote checks before sampling the 10-second lease.
    # This is an optimistic acquisition threshold, not switch authorization.
    # A healthy multi-route cycle may deliver all grants with 7.5–8s left.
    # Preserve the locked 7s guard and the final 6.5s switch guard below.
    assert_fenced();control.fresh_grants(p,code,expected,min_remaining=7500)
    with exclusive(p.pw_dir,p.pw_uid) as check:
        need(marker()==before,'RENEWAL_PAIRED_OWNER_DRIFT')
        previous=control.grant_times(p,code,expected);expiry=grant_window(previous,expected,milliseconds(),7000)
        check();yield check,expiry


def switch_existing_owner(p,code,expected,before,after,assert_fenced,prove_selected,record,prove_restored=None):
    """Switch one retained owner while both authorities remain available.

    The caller must prove the predecessor and route inventory beforehand.
    A failed/unknown proof never continues deployment. When both authorities
    still exist, an exact fenced compare-and-swap can restore the previous
    owner; restoration must itself produce fresh coverage.
    """
    need((before,after) in ((b'independent\n',b'worker\n'),(b'worker\n',b'independent\n')),'RENEWAL_PAIRED_OWNER_SCOPE')
    with fresh_existing_window(p,code,expected,before,assert_fenced) as (check,expiry):
        record('renewal-paired-owner-switch-intent',{'before':before.decode().strip(),'after':after.decode().strip(),'coverage':route_coverage(expected)})
        check();need(expiry>milliseconds()+6500,'RENEWAL_PAIRED_SWITCH_BUDGET')
        switched=milliseconds();set_marker(OWNER,before,after);check()
    record('renewal-paired-owner-selected',{'owner':after.decode().strip(),'switched_at_ms':switched})
    try:
        deadline=time.monotonic()+max(0,min(4.5,(expiry-milliseconds()-2000)/1000))
        prove_selected(deadline);need(time.monotonic()<deadline,'RENEWAL_PAIRED_OWNER_ACK_TIMEOUT')
        times=control.fresh_grants(p,code,expected,after_ms=switched,min_remaining=2000,timeout=max(.001,deadline-time.monotonic()))
        grant_window(times,expected,milliseconds(),2000,switched);need(marker()==after,'RENEWAL_PAIRED_OWNER_SELECTION_LOST')
        assert_fenced();record('renewal-paired-owner-proved',{'owner':after.decode().strip(),'coverage':route_coverage(expected)});return times
    except Exception:
        record('renewal-paired-owner-recovery-required',{'attempted_owner':after.decode().strip()})
        if prove_restored is not None:
            # This compensates only the owner marker, never a SQL dispatch or
            # a service stop. Both authorities still exist at either switch.
            try:
                assert_fenced()
                with exclusive(p.pw_dir,p.pw_uid) as check:
                    need(marker()==after,'RENEWAL_PAIRED_RESTORE_DRIFT')
                    record('renewal-paired-owner-restore-intent',{'owner':before.decode().strip()});check()
                    restored=milliseconds();set_marker(OWNER,after,before);check()
                restore_deadline=time.monotonic()+5
                prove_restored(restore_deadline);need(time.monotonic()<restore_deadline,'RENEWAL_PAIRED_RESTORE_ACK_TIMEOUT')
                times=control.fresh_grants(p,code,expected,after_ms=restored,min_remaining=2000,timeout=max(.001,restore_deadline-time.monotonic()))
                grant_window(times,expected,milliseconds(),2000,restored);need(marker()==before,'RENEWAL_PAIRED_RESTORE_SELECTION_LOST')
                assert_fenced();record('renewal-paired-owner-restored',{'owner':before.decode().strip(),'coverage':route_coverage(expected)})
            except Exception:
                record('renewal-paired-owner-restore-unconfirmed',{'owner':before.decode().strip()})
        raise


def transfer(c,m,plan,receipt,run_dir,assert_fenced,assert_worker_running,assert_standby,await_active,record):
    """Transfer only while original worker stays alive and publication is fenced.

    Web callbacks must use the release-scoped peer and return within their
    deadline. `await_active(deadline)` must verify exact acknowledged coverage
    on the pinned standby container (not merely Docker health). The independent
    host proof is then checked with the retained gateway's actual parser.
    """
    need(os.geteuid()==0,'RENEWAL_OWNER_ROOT_REQUIRED');assert_fenced();assert_worker_running();standby=web_proof(assert_standby(),'standby')
    p,old,expected=enrolled(c,m,plan,receipt,run_dir)
    work=run_dir/'renewal-owner-transition';need(not os.path.lexists(work),'RENEWAL_OWNER_PRIOR_ATTEMPT_RECONCILE');work.mkdir(mode=0o700);h.sync_dir(run_dir)
    prior=marker();need(prior in (None,b'worker\n'),'RENEWAL_OWNER_NOT_WORKER')
    doc={'schema':1,'control_plan_sha256':receipt['plan_sha256'],'retained_sha256':control.sha(control.canonical(receipt['retained'])),'original_marker':None if prior is None else 'worker','phase':'prepared','activation_authorized':False,'standby_container':standby,'coverage_sha256':route_coverage(expected)}
    def phase(value,**data):
        doc.update(phase=value,**data);engine.atomic(work/'journal.json',doc);record('renewal-owner-'+value,{})
    phase('prepared')
    # Do not revoke any live grant. Wait for a fresh canonical cycle before
    # acquiring the exclusive owner lock. Recheck *under the lock* to account
    # for writers that finished while we were waiting. No remote call under it.
    control.fresh_grants(p,old,expected,min_remaining=8000)
    assert_fenced();assert_worker_running();web_proof(assert_standby(),'standby',container=standby)
    try:
        with exclusive(p.pw_dir,p.pw_uid) as check:
            times=control.grant_times(p,old,expected);expiry=grant_window(times,expected,milliseconds(),7000)
            phase('switch-intent',previous_grants=times);check()
            # Never start with a lease already too close to expiration.
            need(expiry>milliseconds()+6500,'RENEWAL_OWNER_SWITCH_BUDGET')
            switched=milliseconds();set_marker(OWNER,prior,b'independent\n');check()
        phase('independent-selected',switched_at_ms=switched)
        # Leave at least 3 seconds in the previous leases for compensating
        # recovery. A slow/unknown network result is not transfer proof.
        deadline=time.monotonic()+max(0,min(3.5,(expiry-milliseconds()-3000)/1000))
        web_proof(await_active(deadline),'active',expected,standby);need(time.monotonic()<deadline,'RENEWAL_OWNER_WEB_ACK_TIMEOUT')
        current=control.grant_times(p,old,expected);grant_window(current,expected,milliseconds(),2000,switched)
        need(marker()==b'independent\n','RENEWAL_OWNER_SELECTION_LOST');assert_fenced();assert_worker_running()
        need(h.retained_platform_snapshot(c,m,additional_control=P(plan['new_controller']))==receipt['retained'],'RENEWAL_OWNER_RETAINED_DRIFT')
        phase('independent-proved',acknowledged_grants=current)
        return {**doc,'owner':'independent','customer_containers_replaced':False,'gateway_replaced':False}
    except Exception:
        # Journal the unknown outcome. Do not claim success or silently replay.
        # The caller must use restore() with the same pinned original worker
        # and fence. If the lock/host itself failed, do not change ownership
        # using another path. Keep both services alive pending reconciliation.
        phase('recovery-required');raise

def restore(c,m,plan,receipt,run_dir,assert_fenced,assert_worker_running,record):
    """Explicit compensation before worker shutdown; never a full release rollback."""
    need(os.geteuid()==0,'RENEWAL_OWNER_ROOT_REQUIRED');assert_fenced();assert_worker_running()
    p,old,expected=enrolled(c,m,plan,receipt,run_dir)
    work=run_dir/'renewal-owner-transition';a.safe_root(work,True);a.safe_root(work/'journal.json');doc=engine.read(work/'journal.json')
    need(doc.get('schema')==1 and doc.get('control_plan_sha256')==receipt['plan_sha256'] and doc.get('retained_sha256')==control.sha(control.canonical(receipt['retained'])) and doc.get('original_marker') in (None,'worker') and doc.get('phase') in ('switch-intent','independent-selected','independent-proved','recovery-required','restore-intent'),'RENEWAL_OWNER_RESTORE_SCOPE')
    prior=None if doc['original_marker'] is None else b'worker\n'
    doc['phase']='restore-intent';engine.atomic(work/'journal.json',doc);record('renewal-owner-restore-intent',{})
    with exclusive(p.pw_dir,p.pw_uid) as check:
        current=marker();need(current in (prior,b'independent\n'),'RENEWAL_OWNER_RESTORE_DRIFT');check()
        restored=milliseconds()
        if current!=prior:set_marker(OWNER,current,prior)
        check()
    current=control.fresh_grants(p,old,expected,after_ms=restored,min_remaining=4000)
    assert_fenced();assert_worker_running();need(marker()==prior and h.retained_platform_snapshot(c,m,additional_control=P(plan['new_controller']))==receipt['retained'],'RENEWAL_OWNER_RESTORE_PROOF')
    doc.update(phase='worker-restored',restored_grants=current);engine.atomic(work/'journal.json',doc);record('renewal-owner-worker-restored',{})
    return doc
