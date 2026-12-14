"""CLEAN-PROD6C scoped configuration-only correction. Reuse accepted app
activation, database ledger, stop/start, backup and journal machinery.
The public Web is fenced but never recreated or given private signing authority.
"""
import base64,copy,hashlib,importlib.util,json,os,pathlib,re,secrets,shlex,subprocess,sys,time
P=pathlib.Path
BASE=P('/var/lib/zoebuild-deploy')
PLAN='071cdaa5f5167f568ab05b3298e73b699b9c72f3b7f875fae25345b36a5cbf4a'
ACTIVATION='8e557087b4b17bf8bdf626227b97c71f888d87a78db19da28a6ec24fad00c5fe'
KEY='ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY'
RECOVERY='ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY'
PREVIEW='ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET'
DIR='ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR'
WEB='zoebuild-web-zoebuild-1';WORKER='zoebuild-web-zoebuild-generation-worker-1';AUTH='zoebuild-web-zoebuild-private-authority-1'
TARGETS=(AUTH,WORKER);ALL=(AUTH,WORKER,WEB)
IDS={WEB:'bd84d8a433d7436ffe9c91c0b9a260e50f6fe1ccc364cfd521bdc6057063c6b3',WORKER:'a8e3347cc5a57d9fbba63e50ebbf9bb00246d6fe9b649e7af3f253449dfaf79f',AUTH:'26fa737b924262ea0b5507e52d2ea34a41128ed0505eb59d0c527bcc498f0a26'}

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(b):return hashlib.sha256(b).hexdigest()
def valid(v):return isinstance(v,str) and re.fullmatch('[a-f0-9]{64}',v) is not None

def env(row):
    pairs=[v.split('=',1) for v in row['Config']['Env']];need(all(len(x)==2 for x in pairs) and len({x[0] for x in pairs})==len(pairs),'CONFIG_ENV_AMBIGUOUS');return dict(pairs)

def secret_gate(rows,expected=None):
    a,w,b=(env(rows[n]) for n in ALL)
    need(KEY not in b and RECOVERY not in b,'CONFIG_PUBLIC_SECRET_BOUNDARY')
    need(valid(a.get(RECOVERY)) and a[RECOVERY]==w.get(RECOVERY) and a.get(DIR)==w.get(DIR)=='/var/lib/zoebuild/recovery','CONFIG_EXISTING_RECOVERY_AUTHORITY')
    need(isinstance(a.get(PREVIEW),str) and len(a[PREVIEW])>=32 and a[PREVIEW]==w.get(PREVIEW) and a[RECOVERY]!=a[PREVIEW],'CONFIG_PREVIEW_AUTHORITY')
    if expected is None:need(KEY not in a and KEY not in w,'CONFIG_EXISTING_MIGRATION_KEY_REFUSED')
    else:need(valid(expected) and expected not in (a[RECOVERY],a[PREVIEW]) and a.get(KEY)==w.get(KEY)==expected,'CONFIG_MIGRATION_AUTHORITY_PARITY')
    return a[RECOVERY],a[PREVIEW]

def overlay_delta(before,after,service,key):
    wanted=copy.deepcopy(before);e=wanted['services'][service].setdefault('environment',{});need(KEY not in e,'CONFIG_MIGRATION_KEY_ALREADY_DECLARED');e[KEY]=key
    need(after==wanted,'CONFIG_OVERLAY_UNRELATED_CHANGE')

def unit():return 'zoebuild-migration-key-config-'+PLAN[:16]
def journal(d):return d/('migration-key-config-'+PLAN+'.json')

def load_app(s):
    d=BASE/'runs'/s['run_id'];p=d/('application-update-tool-'+ACTIVATION+'.py')
    for q in (BASE,BASE/'runs',d):
        st=q.lstat();need(st.st_uid==0 and not st.st_mode&0o077 and q.is_dir() and not q.is_symlink(),'CONFIG_ROOT_PATH')
    st=p.lstat();need(st.st_uid==0 and not st.st_mode&0o077 and p.is_file() and not p.is_symlink() and sha(p.read_bytes())==ACTIVATION,'CONFIG_ACTIVATION_PIN')
    spec=importlib.util.spec_from_file_location('accepted_app_activation',p);app=importlib.util.module_from_spec(spec);spec.loader.exec_module(app);return app

def context(s,pin):
    need(pin==PLAN and os.geteuid()==0 and set(s)=={'schema','run_id','manifest_sha256','web_plan','infra_plan'} and s['schema']==1 and all(valid(s[k]) for k in ('run_id','manifest_sha256','web_plan','infra_plan')),'CONFIG_PLAN_SCOPE');os.umask(0o077)
    app=load_app(s);co,d,m,new,oldplan,doc,base=app.context(s,pin)
    state=app.state_for(d,pin,s,ACTIVATION)
    need(state['status']=='technical-activation-passed' and state['candidate_containers']==IDS and not co.unit_active(app.unit(pin)),'CONFIG_APPLICATION_BASELINE')
    current=copy.deepcopy(new)
    for svc in doc['services']:
        name=svc['name'];p=d/('application-update-'+pin+'.overlays')/(name+'-candidate.json');app.safe(p);need(co.read(p)==svc['overlays']['candidate'],'CONFIG_PRIOR_OVERLAY_DRIFT')
        current['SERVICES'][name].update(id=IDS[name],image_id=svc['candidate_image_id'],compose_config_files=','.join(svc['compose_files']+[str(p)]))
        current['CONFIGS']['web'][str(p)]=co.c.file_digest(p)
    return app,co,d,m,current,oldplan,doc,base

def preflight(ctx,s):
    app,co,d,m,current,oldplan,doc,base=ctx;c=co.c
    app.infra(co,s,current);co.engine.health('web');co.shared_health();co.ops.verify_files(c,{'config_sha256':current['CONFIGS']['web']});app.ledger(co,current,oldplan,doc)
    need(app.idle(co.workloads()),'CONFIG_WORKLOAD_NOT_IDLE')
    rows={};commands={}
    for name in ALL:
        row,cmd,svc=c.checked_config(name);need(row['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0},'CONFIG_RESTART_POLICY');rows[name]=row;commands[name]=cmd
    secret_gate(rows)
    signer=co.candidate_row(oldplan,co.SIGNER);need(signer['Id']==[e['details']['id'] for e in base['events'] if e['event']=='docker-health-passed' and e['details'].get('service')==co.SIGNER][0],'CONFIG_SIGNER_DRIFT')
    receiver=co.old_row(m,co.RECEIVER);need(receiver['State']['Running'],'CONFIG_RECEIVER_DRIFT')
    w=rows[WORKER];need(w['Config'].get('Entrypoint')==['node','scripts/zoebuild-generation-worker.cjs'] and w['Config'].get('Cmd')==['--run'],'CONFIG_WORKER_ENTRYPOINT')
    co.command(c.D+['exec',w['Id'],'node','-e',"const s=require('fs').readFileSync('scripts/zoebuild-generation-worker.cjs','utf8');if(!s.includes('SIGTERM')||!s.includes('ZOEBUILD_GENERATION_WORKER=STOPPED')||!s.includes('await worker.stop()'))process.exit(1)"],20)
    return rows,commands,receiver['Id']

def activate(ctx,s,record):
    app,co,d,m,current,oldplan,doc,base=ctx;c=co.c
    rows,commands,receiver=preflight(ctx,s);record('preflight-passed')
    old_recovery,old_preview=secret_gate(rows);key=secrets.token_hex(32);need(key not in (old_recovery,old_preview),'CONFIG_KEY_COLLISION')
    directory=d/('migration-key-config-'+PLAN+'.overlays');need(not directory.exists(),'CONFIG_EXISTING_SECRET_OVERLAY_REVIEW');directory.mkdir(mode=0o700);app.safe(directory,True)
    # Root-only persistent Compose overlays; never print resolved config or keys.
    # Each overlay targets only its own backend service. Historical files remain immutable.
    paths={};expected={};resolved={}
    for n in TARGETS:
        svc=co.service(doc,n);cmd=commands[n];p=directory/(n+'.json');co.ops.put_overlay(p,{'services':{svc['service']:{'environment':{KEY:key}}}});paths[n]=p
        before=co.a.compose_json(c,cmd);after=co.a.compose_json(c,cmd+['-f',str(p)]);overlay_delta(before,after,svc['service'],key);resolved[n]=after
        expected[n]=dict(env(rows[n]),**{KEY:key});current['CONFIGS']['web'][str(p)]=c.file_digest(p)
    record('private-key-overlays-prepared',{'paths':[str(paths[n]) for n in TARGETS],'public_web_key':False})
    inventory=c.snapshot(c.D);unchanged={k:v for k,v in inventory.items() if k not in set(IDS.values())|{receiver}}
    co.stop_old(current,WEB,record);deadline=time.monotonic()+180
    while not app.idle(co.workloads()):need(time.monotonic()<deadline,'CONFIG_DRAIN_TIMEOUT');time.sleep(3)
    co.stop_old(current,WORKER,record);receiver_policy=co.stop_old(m,co.RECEIVER,record);co.stop_old(current,AUTH,record)
    need(all(co.stopped(co.old_row(current,n)) for n in ALL) and co.stopped(co.old_row(m,co.RECEIVER)) and app.idle(co.workloads()),'CONFIG_FENCE')
    proof=app.checkpoint(co);record('checkpoint-before',proof);app.ledger(co,current,oldplan,doc)
    backup=co.engine.verify_backup('web',c.backup('web'));record('fresh-backup-verified',{'backup':backup})
    def fence():
        app.infra(co,s,current);co.shared_health();need(co.stopped(co.old_row(current,WEB)),'CONFIG_PUBLIC_FENCE');co.ops.verify_files(c,{'config_sha256':current['CONFIGS']['web']})
    ids={WEB:IDS[WEB]}
    for n in TARGETS:
        fence();svc=co.service(doc,n);cmd=commands[n];p=paths[n];need(co.stopped(co.old_row(current,n)),'CONFIG_TARGET_NOT_STOPPED')
        need(co.a.compose_json(c,cmd+['-f',str(p)])==resolved[n],'CONFIG_RESOLUTION_DRIFT');prior=c.snapshot(c.D);record('create-intent',{'service':n,'old_id':IDS[n]})
        co.command(cmd+['-f',str(p),'up','--no-start','--no-deps','--pull','never','--no-build','--force-recreate',svc['service']],180)
        r=c.inspect(c.D,'container',n);labels=r['Config']['Labels'];cid=r['Id'];need(cid!=IDS[n] and r['Image']==svc['candidate_image_id'] and co.ops.service_labels(r,svc) and not r['State']['Running'] and env(r)==expected[n] and r['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0},'CONFIG_CREATED_CONTAINER_SCOPE')
        need(labels['com.docker.compose.project.config_files']==current['SERVICES'][n]['compose_config_files']+','+str(p),'CONFIG_CREATED_LAYER_SCOPE');after=c.snapshot(c.D);need({k:v for k,v in prior.items() if k!=IDS[n]}=={k:v for k,v in after.items() if k!=cid},'CONFIG_UNRELATED_CONTAINER_CHANGED')
        ids[n]=cid;record('created-stopped',{'service':n,'id':cid});co.ops.start_prepared(c,doc,svc,cid,'candidate',fence,record)
    co.restart_receiver(m,receiver_policy,record);fence()
    after_rows={n:c.inspect(c.D,'container',n) for n in ALL};need(secret_gate(after_rows,key)==(old_recovery,old_preview),'CONFIG_EXISTING_KEY_CHANGED')
    for n in TARGETS:need(after_rows[n]['Id']==ids[n] and after_rows[n]['State']['Running'] and after_rows[n]['State']['Health']['Status']=='healthy' and env(after_rows[n])==expected[n],'CONFIG_BACKEND_HEALTH_OR_ENV')
    need(app.idle(co.workloads()) and app.checkpoint(co)==proof,'CONFIG_CHECKPOINT_OR_WORKLOAD_DRIFT');record('checkpoint-preserved',proof);app.ledger(co,current,oldplan,doc)
    # Same Web container, no secret injection. Keep restart disabled until healthy.
    co.ops.start_prepared(c,doc,co.service(doc,WEB),IDS[WEB],'candidate',fence,record)
    co.engine.health('web');co.shared_health();app.infra(co,s,current)
    co.command(c.D+['update','--restart=unless-stopped',IDS[WEB]],30)
    final={n:c.inspect(c.D,'container',n) for n in ALL};need(secret_gate(final,key)==(old_recovery,old_preview) and env(final[WEB])==env(rows[WEB]),'CONFIG_FINAL_SECRET_SCOPE')
    need(all(final[n]['Id']==ids[n] and final[n]['HostConfig']['RestartPolicy']=={'Name':'unless-stopped','MaximumRetryCount':0} and final[n]['State']['Health']['Status']=='healthy' for n in ALL),'CONFIG_FINAL_HEALTH')
    need({k:v for k,v in c.snapshot(c.D).items() if k not in set(ids.values())|{receiver}}==unchanged,'CONFIG_FINAL_UNRELATED_DRIFT')
    record('migration-key-parity-passed',{'backend_services':2,'public_web_key':False,'recovery_key_preserved':True,'migrations_applied':0});return ids

# Use the same hash-checked root upload/loader contract as the accepted activation.
def entry(scope_json,pin,action,tool,path):
    s=json.loads(scope_json);need(pin==PLAN,'CONFIG_PLAN_PIN');app,co,d,*_=ctx=context(s,pin);p=journal(d)
    def state():
        if not p.exists():return {'schema':1,'scope':s,'plan_sha256':pin,'tool_sha256':tool,'status':'new','events':[]}
        app.safe(p);v=co.read(p);need(v['scope']==s and v['plan_sha256']==pin and v['tool_sha256']==tool,'CONFIG_JOURNAL_SCOPE');return v
    if action=='status':
        v=state();v['systemd_active']=co.unit_active(unit())
        if v['status'] in ('submitted','running') and not v['systemd_active']:v['status']='interrupted-or-inactive'
        print(json.dumps(v,indent=2,sort_keys=True),flush=True);return
    if action=='submit':
        fd=co.engine.lock(BASE/'deployment.lock')
        try:
            v=state();need(v['status']=='new' and not co.unit_active(unit()),'CONFIG_PRIOR_ATTEMPT_REVIEW');preflight(ctx,s);v.update(status='submitted',started=co.now());co.save(p,v)
            try:co.command(['systemd-run','--no-block','--collect','--unit='+unit(),'--property=Type=exec','--property=UMask=0077','--property=RuntimeMaxSec=1800','/usr/bin/python3','-I','-B','-c',app.LOADER,str(path),tool,scope_json,pin,'run'],20)
            except BaseException:v.update(status='blocked',error='CONFIG_SUBMISSION_REVIEW');co.save(p,v);raise
            print('DURABLE_MIGRATION_KEY_CONFIGURATION_SUBMITTED='+unit(),flush=True)
        finally:os.close(fd)
        return
    need(action=='run','CONFIG_ACTION');import fcntl
    fd=os.open(BASE/'deployment.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600);fcntl.flock(fd,fcntl.LOCK_EX)
    try:
        v=state();need(v['status']=='submitted','CONFIG_SUBMISSION_STATE');v['status']='running';co.save(p,v)
        def record(n,details=None):v['events'].append({'time':co.now(),'event':n,'details':details or {}});co.save(p,v);print('CONFIG_EVENT='+n,flush=True)
        try:ids=activate(ctx,s,record);v.update(status='migration-authority-configured',finished=co.now(),candidate_containers=ids,customer_acceptance=False,cleanup_performed=False);co.save(p,v)
        except BaseException as e:
            error=str(e) if isinstance(e,RuntimeError) and re.fullmatch('[A-Z0-9_:.-]+',str(e)) else type(e).__name__;v.update(status='blocked',error=error,finished=co.now());co.save(p,v);raise RuntimeError(error) from None
    finally:os.close(fd)

def local(engine,m,receipt,web,infra,pin,action):
    import application_update_activation as app,coordinator_peer as peer
    need(pin==PLAN and sha(P(app.__file__).read_bytes())==ACTIVATION,'CONFIG_ACCEPTED_ACTIVATION_SOURCE');s=peer.scope(receipt['run_id'],receipt['manifest_sha256'],web,infra);app.scope_ok(s)
    source=P(__file__).read_bytes();args=(app.canonical(s).decode(),pin,action,sha(source),base64.b64encode(source).decode());engine.ssh(m,'web','sudo /usr/bin/python3 -I -B -c '+shlex.quote(app.UPLOAD)+' '+' '.join(shlex.quote(x) for x in args))

def selftest():
    from unittest.mock import patch
    def reject(f):
        try:f()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    def row(e):return {'Config':{'Env':[k+'='+v for k,v in e.items()]}}
    old={RECOVERY:'a'*64,PREVIEW:'b'*40,DIR:'/var/lib/zoebuild/recovery'};rows={AUTH:row(old),WORKER:row(old),WEB:row({})};key='c'*64
    assert secret_gate(rows)==(old[RECOVERY],old[PREVIEW]);new={AUTH:row(dict(old,**{KEY:key})),WORKER:row(dict(old,**{KEY:key})),WEB:row({})};assert secret_gate(new,key)==(old[RECOVERY],old[PREVIEW]);reject(lambda:secret_gate(new));reject(lambda:secret_gate(dict(new,**{WEB:row({KEY:key})}),key));reject(lambda:secret_gate(dict(new,**{AUTH:row(dict(old,**{KEY:'d'*64}))}),key));reject(lambda:secret_gate(dict(rows,**{AUTH:row(dict(old,**{RECOVERY:'d'*64}))})))
    before={'services':{'worker':{'environment':{'NODE_ENV':'production'}},'web':{'image':'same'}}};after=copy.deepcopy(before);after['services']['worker']['environment'][KEY]=key;overlay_delta(before,after,'worker',key);changed=copy.deepcopy(after);changed['services']['web']['image']='different';reject(lambda:overlay_delta(before,changed,'worker',key));reject(lambda:overlay_delta(after,after,'worker',key))
    assert unit()=='zoebuild-migration-key-config-071cdaa5f5167f56';print('MIGRATION_KEY_CONFIGURATION_SELF_TEST=PASS (secret scope, parity, existing-key refusal, exact Compose delta; no host access)')
    # Exercise actual orchestration with a fake daemon, no external services.
    from types import SimpleNamespace as NS
    import tempfile
    def simulate(drift=False,leak=False):
        policy={'Name':'unless-stopped','MaximumRetryCount':0};rec='receiver';sig='signer';digest='sha256:'+'1'*64
        rows={n:dict(row(old if n!=WEB else {}),Id=IDS[n],Image=digest,State={'Running':True,'Health':{'Status':'healthy'}},HostConfig={'RestartPolicy':dict(policy)}) for n in ALL}
        for n in ALL:rows[n]['Config']['Labels']={'com.docker.compose.project.config_files':'/base'}
        for n in (rec,sig):rows[n]={'Id':n,'Image':digest,'State':{'Running':True,'Health':{'Status':'healthy'}},'HostConfig':{'RestartPolicy':dict(policy)}}
        commands={n:[n] for n in ALL};svcs=[{'name':n,'service':n,'candidate_image_id':digest} for n in ALL];doc={'services':svcs};current={'SERVICES':{n:{'compose_config_files':'/base'} for n in ALL},'CONFIGS':{'web':{}}};events=[];files={}
        def snapshot(_):return {r['Id']:(r['Image'],r['State']['Running']) for r in rows.values()}
        def stop(_,n,record):rows[n]['State']['Running']=False;rows[n]['HostConfig']['RestartPolicy']={'Name':'no','MaximumRetryCount':0};record('stop',{'name':n});return dict(policy)
        def put(p,doc):p.write_text(json.dumps(doc));files[str(p)]=doc
        def compose(c,cmd):
            n=cmd[0];b={'services':{n:{'environment':dict(old)}}}
            if len(cmd)>1:b['services'][n]['environment'].update(files[cmd[-1]]['services'][n]['environment'])
            return b
        def command(args,timeout):
            if 'up' in args:
                n=args[0];p=args[2];e=env(rows[n]);e[KEY]=files[p]['services'][n]['environment'][KEY];rows[n].update(row(e),Id='new-'+n,HostConfig={'RestartPolicy':dict(policy)});rows[n]['Config']['Labels']={'com.docker.compose.project.config_files':'/base,'+p}
                if leak:rows[n]['Config']['Env'].append('EXTRA=changed')
            else:assert args==['update','--restart=unless-stopped',IDS[WEB]];rows[WEB]['HostConfig']['RestartPolicy']=dict(policy)
        def start(c,doc,svc,cid,mode,fence,record):fence();assert rows[svc['name']]['Id']==cid;rows[svc['name']]['State']['Running']=True;record('start',{'name':svc['name']})
        def restart(m,p,record):rows[rec]['State']['Running']=True;rows[rec]['HostConfig']['RestartPolicy']=dict(p)
        before={'count':1,'fingerprint':'a'*32};proofs=iter([before,dict(before,fingerprint='b'*32) if drift else before]);app=NS(safe=lambda *a:None,idle=lambda x:True,infra=lambda *a:None,ledger=lambda *a:None,checkpoint=lambda co:next(proofs));co=NS(c=NS(D=[],snapshot=snapshot,inspect=lambda d,k,n:rows[n],file_digest=lambda p:sha(p.read_bytes()),backup=lambda r:'/fixture'),engine=NS(health=lambda r:None,verify_backup=lambda r,p:p),a=NS(compose_json=compose),ops=NS(put_overlay=put,verify_files=lambda *a:None,service_labels=lambda *a:True,start_prepared=start),shared_health=lambda:None,workloads=lambda:{},stop_old=stop,old_row=lambda m,n:rows[n],stopped=lambda r:not r['State']['Running'],RECEIVER=rec,restart_receiver=restart,service=lambda doc,n:next(s for s in svcs if s['name']==n),command=command)
        with tempfile.TemporaryDirectory() as t,patch(__name__+'.preflight',return_value=(copy.deepcopy(rows),commands,rec)),patch(__name__+'.secrets.token_hex',return_value=key):
            try:ids=activate((app,co,P(t),{},current,{},doc,{}),{},lambda n,v=None:events.append((n,v or {})))
            except RuntimeError as e:
                assert (drift and str(e)=='CONFIG_CHECKPOINT_OR_WORKLOAD_DRIFT') or (leak and str(e)=='CONFIG_CREATED_CONTAINER_SCOPE');assert not rows[WEB]['State']['Running'];return
            assert not drift and not leak and ids=={WEB:IDS[WEB],AUTH:'new-'+AUTH,WORKER:'new-'+WORKER};assert secret_gate(rows,key)==(old[RECOVERY],old[PREVIEW]);assert [v['name'] for n,v in events if n=='start']==list(ALL);assert events[-1][0]=='migration-key-parity-passed';assert key not in json.dumps(events)
    simulate();simulate(drift=True);simulate(leak=True);print('MIGRATION_KEY_CONFIGURATION_SEQUENCE_SELF_TEST=PASS (mocked backend-only recreation, exact Web reuse, checkpoint drift and unrelated env rejection)')
