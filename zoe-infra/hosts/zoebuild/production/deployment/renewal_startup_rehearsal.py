"""Rehearse exact renewal Compose creation and read-only runtime online.

No owner transfer, key enrollment, maintenance, migration or customer service
restart. A rolled-back bound routine supplies the immutable image and scope.
"""
import argparse, hashlib, inspect, json, os, pathlib, re, shlex, stat, subprocess, sys, tempfile
P=pathlib.Path
HEX=re.compile('[a-f0-9]{64}')
OLD=b'    tmpfs: [/tmp:rw,noexec,nosuid,size=64m]\n'
NEW=b'    tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"]\n'
SERVICE='zoebuild-hosted-renewal'
PROJECT='zoebuild-web'
CONTAINER=PROJECT+'-'+SERVICE+'-1'

def need(ok,code):
    if not ok:raise RuntimeError(code)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def corrected(raw):
    need(raw.count(OLD)==1 and NEW not in raw,'RENEWAL_REHEARSAL_PROFILE_DELTA')
    return raw.replace(OLD,NEW)
def error_codes(raw):
    text=raw.decode('utf-8','replace').lower();codes=[]
    for code,terms in [('INVALID_MOUNT',('invalid mount','invalid tmpfs','mount path','mount config','mount destination')),('NETWORK',('network','endpoint')),('IMAGE',('no such image','pull access','image not found')),('PERMISSION',('permission denied','operation not permitted')),('RESOURCE',('no space left','out of memory','resource temporarily unavailable')),('CONFLICT',('conflict','already in use'))]:
        if any(term in text for term in terms):codes.append(code)
    codes.extend(sorted(set(re.findall(r'\b(?:HOSTED_RENEWAL|RENEWAL|WORKER)_[A-Z0-9_]{1,100}\b',raw.decode('utf-8','replace')))))
    return codes or ['UNCLASSIFIED']
def command(args,env,label,timeout=45):
    r=subprocess.run(args,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    if r.returncode:
        print(label+'_ERROR_CODES='+json.dumps(error_codes(r.stderr+b'\n'+r.stdout)),flush=True)
        print(label+'_EXIT='+str(r.returncode),flush=True)
        raise RuntimeError(label+'_FAILED')
    return r.stdout

def remote(rid,tool,new_sha):
    code=bound_package(rid,tool);sys.path.insert(0,str(code))
    import application_update_activation as tx, renewal_coordinator as r, renewal_enrollment as e, renewal_web_proof as w
    d,m,cfg,pins,role,s,doc=tx.routine_context();need(role=='web' and s['run_id']==rid and r.settings(cfg) is not None and not doc['evidence'].get('renewal_retained_web'),'RENEWAL_REHEARSAL_SCOPE')
    engine,c,co,admission,a,app=tx.routine_modules();fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        tx.routine_assert_no_other(engine,d);v=tx.routine_state(d,s,role);tx.routine_rollback_migration_guard(v)
        need(v['status']=='rolled-back' and not any(co.unit_active(tx.routine_unit(s,role,p)) for p in ('deploy','rollback')),'RENEWAL_REHEARSAL_NOT_RESTORED')
        old=code/r.PROFILE;raw=old.read_bytes();fixed=corrected(raw)
        need(sha(raw)==r.settings(cfg)['compose_sha256'] and sha(fixed)==new_sha,'RENEWAL_REHEARSAL_PROFILE_PIN')
        new=tx.routine_current(d,m,cfg,pins,role,s,doc);tx.routine_plan_files(c,co,doc)
        ident=r.worker_identity(doc);worker=w.original_worker(ident);expected=e.env_from_worker(worker,m['PLATFORM_SYSTEM_ID']);w.protected_environment(expected);r.public_key()
        image=e.inspect('image',cfg['app']);need(cfg['app'] in image['RepoDigests'] and image['Config']['Labels']['org.opencontainers.image.revision']==cfg['release'] and image['Architecture']=='amd64' and image['Os']=='linux','RENEWAL_REHEARSAL_IMAGE')
        tx.routine_retained(c,doc,(co.WEB,));editor=tx.routine_row(c,co,doc,co.WEB);need(tx.routine_healthy(editor),'RENEWAL_REHEARSAL_EDITOR')
        editor_id=w.identity(editor);pub=doc['evidence']['retained_publications'];active={k:x['identity'] for k,x in pub.items()};coverage=r.owner.route_coverage(active)
        need(1<=len(active)<=16,'RENEWAL_REHEARSAL_COVERAGE')
        env={'PATH':'/usr/bin:/bin','HOME':'/root','ZOEBUILD_RENEWAL_IMAGE':cfg['app'],'COMPOSE_IGNORE_ORPHANS':'true'}
        def names():return e.out(e.D+['ps','-a','--filter','label=com.docker.compose.service='+SERVICE,'--format','{{.ID}}']).strip()
        def exact_name():return e.out(e.D+['ps','-a','--filter','name=^/'+CONTAINER+'$','--format','{{.ID}}']).strip()
        need(not names() and not exact_name(),'RENEWAL_REHEARSAL_EXISTING_SERVICE')
        def compose(path):return e.D+['compose','--project-name',PROJECT,'--project-directory',str(d),'--env-file','/dev/null','-f',str(path),'--profile','hosted-renewal']
        def tmpfs(path):
            value=json.loads(command(compose(path)+['config','--format','json'],env,'RENEWAL_COMPOSE_CONFIG'))
            need(set(value['services'])=={SERVICE},'RENEWAL_REHEARSAL_SERVICE_SCOPE');return value['services'][SERVICE]['tmpfs']
        prior=tmpfs(old);need(isinstance(prior,list) and set(prior)=={'/tmp:rw','noexec','nosuid','size=64m'} and len(prior)==4,'RENEWAL_REHEARSAL_OLD_TMPFS_SHAPE')
        print('ORIGINAL_COMPOSE_TMPFS_MOUNTS=4 INVALID_SPLIT_CONFIRMED=YES',flush=True)
        with tempfile.TemporaryDirectory(prefix='renewal-rehearsal-',dir=d) as td:
            path=P(td)/r.PROFILE;path.write_bytes(fixed);path.chmod(0o600);base=compose(path)
            need(tmpfs(path)==['/tmp:rw,noexec,nosuid,size=64m'],'RENEWAL_REHEARSAL_FIXED_TMPFS_SHAPE')
            print('CORRECTED_COMPOSE_TMPFS_MOUNTS=1',flush=True)
            try:
                command(base+['up','--no-start','--no-deps','--no-build','--pull','never','--no-recreate',SERVICE],env,'RENEWAL_COMPOSE_CREATE')
                row=e.inspect('container',CONTAINER);labels=row['Config']['Labels'];need(row['Image']==image['Id'] and row['State']['Status']=='created' and not row['State']['Running'] and row['Config']['Cmd']==['--hosted-grants'] and labels.get('com.docker.compose.project')==PROJECT and labels.get('com.docker.compose.service')==SERVICE and labels.get('com.docker.compose.project.config_files')==str(path),'RENEWAL_REHEARSAL_CREATED_IDENTITY')
                mounts=row['HostConfig']['Tmpfs'];need(set(mounts)=={'/tmp'} and set(mounts['/tmp'].split(',')) in ({'rw','noexec','nosuid','size=64m'},{'rw','noexec','nosuid','size=67108864'}),'RENEWAL_REHEARSAL_CREATED_TMPFS')
                print('EXACT_RENEWAL_CONTAINER_CREATION=PASS SERVICE_STARTED=NO',flush=True)
            finally:
                if exact_name():
                    row=e.inspect('container',CONTAINER);labels=row['Config']['Labels'];need(row['Image']==image['Id'] and row['State']['Status']=='created' and not row['State']['Running'] and labels.get('com.docker.compose.project')==PROJECT and labels.get('com.docker.compose.service')==SERVICE and labels.get('com.docker.compose.project.config_files')==str(path),'RENEWAL_REHEARSAL_CLEANUP_REVIEW')
                    command(e.D+['rm',row['Id']],env,'RENEWAL_CREATED_CONTAINER_CLEANUP')
            need(not names() and not exact_name(),'RENEWAL_REHEARSAL_CREATION_CLEANUP')
            name='zb-renewal-readonly-'+rid[:16]
            need(not e.out(e.D+['ps','-a','--filter','name=^/'+name+'$','--format','{{.ID}}']).strip(),'RENEWAL_REHEARSAL_CHECK_EXISTS')
            try:
                output=command(base+['run','--rm','--no-deps','--pull','never','--name',name,'-T',SERVICE,'--hosted-grants-check'],env,'RENEWAL_READONLY_RUNTIME',120)
                e.projection(output.decode(),len(active),coverage)
                print('RENEWAL_COMPOSE_READONLY_RUNTIME=PASS EXACT_RETAINED_COVERAGE=PASS',flush=True)
            finally:
                need(not names() and not exact_name() and not e.out(e.D+['ps','-a','--filter','name=^/'+name+'$','--format','{{.ID}}']).strip(),'RENEWAL_REHEARSAL_ONEOFF_CLEANUP_REVIEW')
        w.original_worker(ident);tx.routine_retained(c,doc,(co.WEB,));editor=tx.routine_row(c,co,doc,co.WEB);need(tx.routine_healthy(editor) and w.identity(editor)==editor_id,'RENEWAL_REHEARSAL_EDITOR_DRIFT')
        print('RENEWAL_ONLINE_REHEARSAL=PASS EDITOR_UNCHANGED=YES OWNER_TRANSFER_REQUESTED=NO FULL_STANDBY_HEALTH_VERIFIED=NO',flush=True)
    finally:os.close(fd)

def remote_payload():
    import renewal_prewrite_recovery as recovery
    return inspect.getsource(recovery.bound_package)+'\n'+P(__file__).read_text()

def payload_selftest():
    # Run inside the exact isolated payload used by SSH. Check all global
    # loads in the copied reader and remote execution path, including nested
    # helpers, without invoking production operations.
    import builtins, dis, types
    def verify(code):
        for op in dis.get_instructions(code):
            if op.opname=='LOAD_GLOBAL':
                need(op.argval in globals() or hasattr(builtins,op.argval),
                     'RENEWAL_REHEARSAL_PAYLOAD_UNBOUND:'+str(op.argval))
        for child in code.co_consts:
            if isinstance(child,types.CodeType):verify(child)
    for fn in (bound_package,remote,need,sha,corrected,error_codes,command):verify(fn.__code__)
    need(bound_package.__globals__['stat'] is stat,'RENEWAL_REHEARSAL_PAYLOAD_STAT')
    try:bound_package('invalid','invalid')
    except RuntimeError as exc:need(str(exc)=='PREWRITE_RECOVERY_PIN','RENEWAL_REHEARSAL_PAYLOAD_GUARD')
    else:raise AssertionError('invalid package pin accepted')
    print('RENEWAL_REMOTE_PAYLOAD_SELF_TEST=PASS isolated=YES NO_HOST_ACCESS=YES')

def selftest():
    assert corrected(b'prefix\n'+OLD)==b'prefix\n'+NEW
    for raw in (b'',NEW,OLD+OLD,OLD+NEW):
        try:corrected(raw)
        except RuntimeError:pass
        else:raise AssertionError('invalid delta accepted')
    assert error_codes(b'invalid mount path: secret123')==['INVALID_MOUNT']
    assert error_codes(b'DATABASE_URL=secret')==['UNCLASSIFIED']
    subprocess.run([sys.executable,'-I','-B','-c',remote_payload(),'--payload-self-test'],check=True,timeout=15)
    print('RENEWAL_ONLINE_REHEARSAL_SELF_TEST=PASS profile_delta=5 redaction=2 payload=1 NO_HOST_ACCESS=YES')

def main():
    if sys.argv[1:]==['--payload-self-test']:payload_selftest();return
    if sys.argv[1:]==['--self-test']:selftest();return
    if len(sys.argv)==5 and sys.argv[1]=='--remote':remote(*sys.argv[2:]);return
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('manifest',type=P);p.add_argument('--run-id',required=True);p.add_argument('--coordinator-sha',required=True);p.add_argument('--confirm-online-rehearsal',required=True,action='store_true');n=p.parse_args()
    need(HEX.fullmatch(n.run_id) and HEX.fullmatch(n.coordinator_sha),'RENEWAL_REHEARSAL_ARGS')
    import deploy, renewal_coordinator as r
    fixed=r.source_profile();need(fixed.count(NEW)==1 and OLD not in fixed,'RENEWAL_REHEARSAL_SOURCE')
    # Reuse the verified immutable-package reader from canonical recovery.
    source=remote_payload()
    args=['/usr/bin/python3','-I','-B','-c',source,'--remote',n.run_id,n.coordinator_sha,sha(fixed)]
    deploy.ssh(deploy.manifest(n.manifest),'web','sudo '+shlex.join(args))
    print('CORRECTED_RENEWAL_COMPOSE_SHA256='+sha(fixed),flush=True)

if __name__=='__main__':main()
