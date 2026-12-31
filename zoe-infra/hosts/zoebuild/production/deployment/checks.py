#!/usr/bin/env python3
"""Canonical deployment checks, extracted from reviewed V1 staging/preparation utilities.
Release-specific values are loaded from a pinned manifest, not code.
"""
import tempfile, tarfile, stat, datetime, argparse, hashlib, json, os, pathlib, pwd, re, shlex, shutil, socket, subprocess, sys
D=['/usr/bin/docker','--host','unix:///var/run/docker.sock']

def configure(m):
    for key in ['SHA', 'MAIN', 'BRANCH', 'IMAGES', 'HOSTS', 'WEB_NAMES', 'INFRA_NAMES', 'CONFIGS', 'SERVICES', 'RECEIVER', 'BUNDLE_SHA', 'OLD_RUNTIME', 'OLD_REV', 'WORKER', 'SAFE_FLAGS', 'WEB_FILES', 'HOSTING_POLICY_SHA', 'HOSTING_UID', 'HOSTING_DOMAIN', 'HOSTING_CAPACITY', 'PLATFORM_SYSTEM_ID']:
        globals()[key]=m[key]
    globals()['SAFE_FLAGS']=set(m['SAFE_FLAGS'])

def need(ok, why):
    if not ok: raise RuntimeError(why)

def out(args):
    try:return subprocess.check_output(args, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL, text=True,timeout=60).strip()
    except subprocess.TimeoutExpired:raise RuntimeError('DEPLOYMENT_INSPECTION_TIMEOUT') from None

def inspect(d,kind,ref):
    return json.loads(out(d+[kind,'inspect',ref]))[0]

def file_digest(p):
    if not p.is_file() or p.is_symlink():return None
    h=hashlib.sha256()
    with p.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''):h.update(block)
    return h.hexdigest()

SHARED_WEB_COMPOSE='/opt/zoeskoul/zoeskoul.com/zoe-infra/hosts/web/docker-compose.yml'
SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE='7aab6efad9dbd4065327496291737b55b6598d5fc13bcdc46b9530e4eeae158c'
SHARED_WEB_COMPOSE_WITH_MAINTENANCE='c45609c0a85c8538ed9091fee79b2aef90da536b502c5911810a3c2e376985b8'
PUBLIC_MAINTENANCE_DIRECTORY='/var/lib/zoebuild-deploy/public-maintenance'
PUBLIC_MAINTENANCE_TARGET='/run/zoebuild-maintenance'


# The already deployed admin-support feature added exactly one setting to the
# shared Web overlay. Preserve the historical manifest identity and authenticate
# the successor bytes at every routine stage/prepare/live-review boundary.
ADMIN_SUPPORT_COMPOSE='/opt/zoeskoul/secrets/zoebuild-v1-release/compose.v1-platform-web.override.json'
ADMIN_SUPPORT_BEFORE='7f4c754956576d119f96f8c6de9956b38b356e977fdba0c6b87612b12c4602d3'
ADMIN_SUPPORT_AFTER='829a341f246fbf56981dac8d41e0bad0be9628766812ba24ad8e1eff8c71b0ad'
ADMIN_SUPPORT_BACKUP_SUFFIX='.bak-1797911104'
ADMIN_SUPPORT_FLAG='ZOEBUILD_ADMIN_SUPPORT_ENABLED'


def reviewed_admin_support_transition(path,expected,actual):
    need(str(path)==ADMIN_SUPPORT_COMPOSE and expected==ADMIN_SUPPORT_BEFORE and actual==ADMIN_SUPPORT_AFTER,'ADMIN_SUPPORT_CONFIG_PIN')
    backup=path.with_name(path.name+ADMIN_SUPPORT_BACKUP_SUFFIX)
    def read(p,pin):
        st=p.lstat()
        need(p.resolve()==p and stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022 and st.st_size<=2097152,'ADMIN_SUPPORT_CONFIG_PATH')
        raw=p.read_bytes();need(hashlib.sha256(raw).hexdigest()==pin,'ADMIN_SUPPORT_CONFIG_BYTES')
        try:return json.loads(raw)
        except (ValueError,UnicodeError):raise RuntimeError('ADMIN_SUPPORT_CONFIG_JSON') from None
    before=read(backup,expected);after=read(path,actual)
    try:
        env=after['services']['web']['environment'];old_env=before['services']['web']['environment']
        need(isinstance(env,dict) and isinstance(old_env,dict) and ADMIN_SUPPORT_FLAG not in old_env,'ADMIN_SUPPORT_CONFIG_DELTA')
        flag=env.pop(ADMIN_SUPPORT_FLAG,None)
        need(type(flag) in (str,int) and str(flag)=='1' and before==after,'ADMIN_SUPPORT_CONFIG_DELTA')
    except (KeyError,TypeError,AttributeError):raise RuntimeError('ADMIN_SUPPORT_CONFIG_DELTA') from None
    row=inspect(D,'container','zoeskoul-web');labels=row['Config']['Labels']
    need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and labels.get('com.docker.compose.project')=='web' and labels.get('com.docker.compose.service')=='web' and str(path) in labels.get('com.docker.compose.project.config_files','').split(',') and [v for v in row['Config']['Env'] if v.startswith(ADMIN_SUPPORT_FLAG+'=')]==[ADMIN_SUPPORT_FLAG+'=1'],'ADMIN_SUPPORT_LIVE_CONFIG')
    print('REVIEWED_ADMIN_SUPPORT_BASELINE=PASS SHARED_WEB_MUTATED=NO',flush=True)


def routine_config_hashes(m,role):
    pins=dict(m['CONFIGS'][role])
    for name,expected in pins.items():
        path=pathlib.Path(name);actual=file_digest(path)
        if actual==expected:continue
        need(role=='web' and name==ADMIN_SUPPORT_COMPOSE and expected==ADMIN_SUPPORT_BEFORE and actual==ADMIN_SUPPORT_AFTER,'UPDATE_BASE_CONFIG_DRIFT:'+path.name)
        reviewed_admin_support_transition(path,expected,actual)
        pins[name]=actual
    return pins


def maintenance_manifest_transition(m,compose_bytes):
    import copy
    # Only the previously accepted two-line bind-mount addition is authorized.
    delta=b'      # Read only the sanitized public projection, never the deployment journals.\n      - /var/lib/zoebuild-deploy/public-maintenance:/run/zoebuild-maintenance:ro\n'
    need(m['CONFIGS']['web'].get(SHARED_WEB_COMPOSE)==SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE and m['WEB_FILES'].get('docker-compose.yml')==SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE,'SHARED_WEB_MAINTENANCE_BASELINE')
    need(compose_bytes.count(delta)==1 and hashlib.sha256(compose_bytes).hexdigest()==SHARED_WEB_COMPOSE_WITH_MAINTENANCE and hashlib.sha256(compose_bytes.replace(delta,b'',1)).hexdigest()==SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE,'SHARED_WEB_MAINTENANCE_CONFIG_DELTA')
    result=copy.deepcopy(m)
    result['CONFIGS']['web'][SHARED_WEB_COMPOSE]=SHARED_WEB_COMPOSE_WITH_MAINTENANCE
    result['WEB_FILES']['docker-compose.yml']=SHARED_WEB_COMPOSE_WITH_MAINTENANCE
    return result


def verify_shared_web_maintenance_mount(m,role):
    if role!='web' or m['CONFIGS']['web'].get(SHARED_WEB_COMPOSE)!=SHARED_WEB_COMPOSE_WITH_MAINTENANCE:return
    # A locally generated successor manifest is not evidence of a live change.
    need(m['WEB_FILES'].get('docker-compose.yml')==SHARED_WEB_COMPOSE_WITH_MAINTENANCE and file_digest(pathlib.Path(SHARED_WEB_COMPOSE))==SHARED_WEB_COMPOSE_WITH_MAINTENANCE,'SHARED_WEB_MAINTENANCE_LIVE_CONFIG')
    directory=pathlib.Path(PUBLIC_MAINTENANCE_DIRECTORY)
    st=directory.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o755 and directory.resolve()==directory,'SHARED_WEB_MAINTENANCE_DIRECTORY')
    row=inspect(D,'container','zoeskoul-web')
    mounts=[v for v in row.get('Mounts',[]) if v.get('Destination')==PUBLIC_MAINTENANCE_TARGET]
    need(row['State']['Running'] and row['State'].get('Health',{}).get('Status')=='healthy' and len(mounts)==1 and mounts[0].get('Type')=='bind' and mounts[0].get('Source')==PUBLIC_MAINTENANCE_DIRECTORY and mounts[0].get('RW') is False,'SHARED_WEB_MAINTENANCE_LIVE_MOUNT')
    print('SHARED_WEB_MAINTENANCE_MOUNT=PASS',flush=True)


def maintenance_manifest_selftest(compose_bytes):
    from unittest.mock import patch
    m={'CONFIGS':{'web':{SHARED_WEB_COMPOSE:SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE,'other':'retained'},'infra':{'other':'retained'}},'WEB_FILES':{'docker-compose.yml':SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE,'other':'retained'},'other':'retained'}
    new=maintenance_manifest_transition(m,compose_bytes)
    assert new['CONFIGS']['web'][SHARED_WEB_COMPOSE]==SHARED_WEB_COMPOSE_WITH_MAINTENANCE and new['WEB_FILES']['docker-compose.yml']==SHARED_WEB_COMPOSE_WITH_MAINTENANCE
    assert new['other']==m['other'] and new['CONFIGS']['infra']==m['CONFIGS']['infra'] and new['CONFIGS']['web']['other']=='retained' and new['WEB_FILES']['other']=='retained'
    assert m['CONFIGS']['web'][SHARED_WEB_COMPOSE]==SHARED_WEB_COMPOSE_BEFORE_MAINTENANCE
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('expected refusal')
    reject(lambda:maintenance_manifest_transition(m,compose_bytes+b'\n'))
    reject(lambda:maintenance_manifest_transition(new,compose_bytes))
    reject(lambda:maintenance_manifest_transition(m,compose_bytes.replace(b':ro\n',b':rw\n',1)))
    import types
    row={'State':{'Running':True,'Health':{'Status':'healthy'}},'Mounts':[{'Destination':PUBLIC_MAINTENANCE_TARGET,'Source':PUBLIC_MAINTENANCE_DIRECTORY,'Type':'bind','RW':False}]}
    with patch(__name__+'.file_digest',return_value=SHARED_WEB_COMPOSE_WITH_MAINTENANCE),patch(__name__+'.inspect',return_value=row) as probe,patch.object(pathlib.Path,'lstat',return_value=types.SimpleNamespace(st_mode=stat.S_IFDIR|0o755,st_uid=0)),patch.object(pathlib.Path,'resolve',lambda p:p):
        verify_shared_web_maintenance_mount(m,'web');verify_shared_web_maintenance_mount(new,'infra');assert not probe.called
        verify_shared_web_maintenance_mount(new,'web')
        row['Mounts'][0]['RW']=True;reject(lambda:verify_shared_web_maintenance_mount(new,'web'))
        row['Mounts'].clear();reject(lambda:verify_shared_web_maintenance_mount(new,'web'))
    print('SHARED_WEB_MAINTENANCE_MANIFEST_SELF_TEST=PASS (exact delta and read-only mount; mocked host)')


def valid_image(row,ref):
    return (ref in (row.get('RepoDigests') or []) and row.get('Os')=='linux' and row.get('Architecture')=='amd64' and (row.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision')==SHA)

def snapshot(d):
    ids=out(d+['ps','-aq','--no-trunc']).splitlines()
    if not ids: return {}
    rows=json.loads(out(d+['inspect']+ids))
    return {r['Id']:(r['Image'],r['State']['StartedAt'],r['State']['Running'],r['RestartCount']) for r in rows}

def host_housekeeper():
    """Load the installed host authority; never import an arbitrary checkout.

    The versioned controller and host housekeeper are deliberately separate
    release artifacts. Missing/outdated host code fails closed before a pull.
    """
    import importlib.util
    root=pathlib.Path('/usr/local/lib/zoe-housekeeper')
    path=root/'housekeeper.py'
    for p in (root,path):
        st=p.lstat()
        need(p.resolve()==p and st.st_uid==0 and not st.st_mode&0o022
             and (stat.S_ISDIR(st.st_mode) if p==root else stat.S_ISREG(st.st_mode) and st.st_nlink==1),
             'HOUSEKEEPER_INSTALLED_SOURCE_IDENTITY')
    spec=importlib.util.spec_from_file_location('_zoe_host_housekeeper',path)
    need(spec is not None and spec.loader is not None,'HOUSEKEEPER_INSTALLED_SOURCE_UNAVAILABLE')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    need(all(callable(getattr(module,n,None)) for n in ('admission_context','stage_pull_guard','stage_pull_verify','stage_reservations','verify_routine_stage_admission')),
         'HOUSEKEEPER_HK3C2C_REQUIRED')
    return module


def verify_routine_stage_admission(role,prepared):
    gate=host_housekeeper()
    observed,host,config=gate.admission_context()
    need(observed==role,'HOUSEKEEPER_STAGE_ACTIVATION_SCOPE')
    gate.verify_routine_stage_admission(gate.engine.BASE,role,host,config,prepared,D)


def stage(d,key):
    ref=IMAGES[key]
    print('STAGE_IMAGE='+key,flush=True)
    gate=None
    try: row=inspect(d,'image',ref)
    except subprocess.CalledProcessError:row=None
    if row is not None:need(valid_image(row,ref),'IMAGE_IDENTITY_MISMATCH:'+key)
    if row is None:
        root=out(d+['info','--format','{{.DockerRootDir}}'])
        free=shutil.disk_usage(root).free
        print('DOCKER_FREE_BYTES='+str(free),flush=True)
        need(free>=5*1024**3,'INSUFFICIENT_DOCKER_FREE_SPACE')
    if d==D:
        gate=host_housekeeper()
        role,host,config=gate.admission_context()
        plan=gate.stage_pull_guard(gate.engine.BASE,role,host,config,key,ref,d)
    if row is None:
        subprocess.run(d+['pull','--platform','linux/amd64',ref],check=True,stdin=subprocess.DEVNULL,timeout=1200)
        row=inspect(d,'image',ref)
    need(valid_image(row,ref),'IMAGE_IDENTITY_MISMATCH:'+key)
    if gate is not None:gate.stage_pull_verify(plan,d)
    print(json.dumps({'component':key,'reference':ref,'local_image_id':row['Id'],'revision':SHA,'architecture':'linux/amd64'},sort_keys=True),flush=True)
    print(key.upper()+'_IMAGE=PASS',flush=True)

def report(d,name):
    r=inspect(d,'container',name)
    need(r['State']['Running'],'EXPECTED_SERVICE_NOT_RUNNING:'+name)
    labels=r['Config'].get('Labels') or {}
    old=inspect(d,'image',r['Image'])
    wd=labels.get('com.docker.compose.project.working_dir','')
    configs=labels.get('com.docker.compose.project.config_files','')
    info={'name':name,'id':r['Id'],'image_id':r['Image'],'repo_digests':old.get('RepoDigests') or [],'image_revision':(old.get('Config',{}).get('Labels') or {}).get('org.opencontainers.image.revision'),'health':r['State'].get('Health',{}).get('Status','not-configured'),'compose_project':labels.get('com.docker.compose.project'),'compose_service':labels.get('com.docker.compose.service'),'compose_working_dir':wd,'compose_config_files':configs,'compose_config_hash':labels.get('com.docker.compose.config-hash')}
    # No container env, commands, secret file contents, or unfiltered inspect output.
    print(json.dumps(info,sort_keys=True),flush=True)
    for s in configs.split(','):
        if s and pathlib.Path(s).is_absolute():
            print(json.dumps({'compose_file':s,'sha256':file_digest(pathlib.Path(s))},sort_keys=True),flush=True)
    return wd

def stage_host(role):
    need(os.geteuid()==0,'ROOT_REQUIRED')
    need(socket.gethostname()==HOSTS[role][1],'HOST_IDENTITY_MISMATCH')
    os.environ.pop('DOCKER_HOST',None); os.environ.pop('DOCKER_CONTEXT',None)
    print('HOST_IDENTITY=PASS '+role,flush=True)
    before=snapshot(D)
    for n in WEB_NAMES if role=='web' else INFRA_NAMES:
        wd=report(D,n)
    if role=='web':
        stage(D,'app'); stage(D,'signer')
    else:
        p=pwd.getpwnam('zoebuild-publish')
        need(p.pw_uid==HOSTING_UID,'HOSTING_EXECUTOR_UID_MISMATCH')
        rd=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',f'XDG_RUNTIME_DIR=/run/user/{HOSTING_UID}','/usr/bin/docker','--host',f'unix:///run/user/{HOSTING_UID}/docker.sock']
        sec=json.loads(out(rd+['info','--format','{{json .SecurityOptions}}']))
        need(any(x.split(',')[0]=='name=rootless' for x in sec),'HOSTING_ENGINE_NOT_ROOTLESS')
        need(not snapshot(rd),'HOSTING_EXECUTOR_NOT_EMPTY_REVIEW_REQUIRED')
        state=pathlib.Path(p.pw_dir)/'.zoeskoul/production-publish-v1/projects'
        need(not state.is_symlink() and (not state.exists() or (state.is_dir() and not any(state.iterdir()))),'HOSTING_PROJECT_STATE_REVIEW_REQUIRED')
        print('HOSTING_EXECUTOR_EMPTY=PASS',flush=True)
        cfg=pathlib.Path('/etc/zoebuild-hosting/runtime.json')
        need(cfg.is_file() and not cfg.is_symlink(),'HOSTING_POLICY_MISSING')
        c=json.loads(cfg.read_text())
        need(c.get('hostname')==HOSTS[role][1] and c.get('publicDomain')==HOSTING_DOMAIN and c.get('maxCandidates')==HOSTING_CAPACITY,'HOSTING_POLICY_IDENTITY_MISMATCH')
        need(not c.get('projects'),'HOSTING_POLICY_PROJECTS_PRESENT')
        print(json.dumps({'hosting_policy_sha256':file_digest(cfg),'current_runtime_image':c.get('image'),'current_runtime_revision':c.get('revision'),'capacity':c.get('maxCandidates'),'domain':c.get('publicDomain')},sort_keys=True),flush=True)
        old=inspect(rd,'image',c['image'])
        need(c['image'] in (old.get('RepoDigests') or []),'OLD_RUNTIME_IMAGE_NOT_RETAINED')
        gateway=out(['systemctl','show','zoebuild-committed-gateway.service','-p','MainPID','-p','ActiveState','-p','WorkingDirectory','-p','FragmentPath'])
        print(gateway,flush=True)
        stage(D,'runner'); stage(rd,'runtime')
        need(not snapshot(rd),'HOSTING_EXECUTOR_CHANGED')
        need(gateway==out(['systemctl','show','zoebuild-committed-gateway.service','-p','MainPID','-p','ActiveState','-p','WorkingDirectory','-p','FragmentPath']),'GATEWAY_CHANGED')
        need(inspect(rd,'image',c['image'])['Id']==old['Id'],'OLD_RUNTIME_IMAGE_CHANGED')
    need(snapshot(D)==before,'SYSTEM_CONTAINER_INVENTORY_CHANGED_DURING_STAGE_REVIEW')
    print('EXISTING_CONTAINER_IDENTITIES_UNCHANGED=PASS',flush=True)
    print('PROD5_IMAGE_STAGE_'+role.upper()+'=PASS',flush=True)
    print('NO_CONTAINER_ACTIVATION=YES\nNO_DATABASE_MIGRATION=YES\nNO_IMAGE_PRUNE=YES\nNO_CONFIG_MODIFICATION=YES',flush=True)

def selftest():
    for ref in IMAGES.values():
        need(re.fullmatch(r'ghcr.io/jhector1/[a-z0-9-]+@sha256:[a-f0-9]{64}',ref),'REF_INVALID')
        row={'RepoDigests':[ref],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':SHA}}}
        need(valid_image(row,ref),'POSITIVE_TEST')
        for k,v in [('Os','windows'),('Architecture','arm64'),('RepoDigests',[]),('Config',{'Labels':{'org.opencontainers.image.revision':'0'*40}})]:
            need(not valid_image(dict(row,**{k:v}),ref),'NEGATIVE_TEST:'+k)
    print('IMAGE_STAGE_SELF_TEST=PASS (4 references, 16 negative identity checks; no host access)')

def check_runner_toolchains(live,rendered=None):
    # Compare both directions. A missing Compose key can silently disappear
    # on recreation even when every remaining key matches the live Runner.
    expected={'ZOEBUILD_PREVIEW_TOOLCHAIN':'oj','ZOEBUILD_BUILD_TOOLCHAIN':'vite'}
    for key,value in expected.items():
        need((rendered is None or rendered.get(key)==value) and [v for v in live if v.startswith(key+'=')]==[key+'='+value],
             'ZOEBUILD_RUNNER_TOOLCHAIN_DRIFT:'+key)


def checked_config(name):
    print('CHECK_SERVICE='+name,flush=True)
    r=inspect(D,'container',name); expected=SERVICES[name]
    need(r['Id']==expected['id'] and r['Image']==expected['image_id'] and r['State']['Running'],'SERVICE_IDENTITY_CHANGED:'+name)
    labels=r['Config']['Labels']
    for k in ('project','service','working_dir','config_files'):
        label='com.docker.compose.'+('project.' if k in ('working_dir','config_files') else '')+k
        need(labels.get(label)==expected['compose_'+k],'COMPOSE_LABEL_CHANGED:'+name)
    paths=expected['compose_config_files'].split(',')
    cmd=D+['compose','--project-name',expected['compose_project'],'--project-directory',expected['compose_working_dir']]
    for p in paths:cmd+=['-f',p]
    # Compose config omits inactive profiles by default. Enable profiles only
    # for inspection; the returned command still targets the original service
    # explicitly and never performs an all-profile up.
    try: cfg=json.loads(out(cmd+['--profile','*','config','--format','json']))
    except (subprocess.CalledProcessError,ValueError):raise RuntimeError('LIVE_COMPOSE_RESOLUTION_FAILED:'+name) from None
    need(isinstance(cfg,dict) and isinstance(cfg.get('services'),dict),'COMPOSE_SERVICES_MISSING:'+name)
    service=cfg['services'].get(expected['compose_service'])
    need(isinstance(service,dict),'COMPOSE_TARGET_SERVICE_MISSING:'+name)
    image=service.get('image')
    need(isinstance(image,str) and bool(image),'COMPOSE_TARGET_IMAGE_MISSING:'+name)
    try: resolved=inspect(D,'image',image)
    except (subprocess.CalledProcessError,ValueError,IndexError):raise RuntimeError('COMPOSE_TARGET_IMAGE_UNAVAILABLE:'+name) from None
    need(resolved.get('Id')==r['Image'],'COMPOSE_IMAGE_DIFFERS_FROM_RUNNING:'+name)
    actual=dict(e.split('=',1) for e in r['Config']['Env'] if '=' in e)
    env=service.get('environment') or {}
    need(isinstance(env,dict),'COMPOSE_ENV_FORMAT')
    if name=='zoebuild-runner-runner-1':
        check_runner_toolchains(r['Config']['Env'],env)
    differences=sorted(k for k,v in env.items() if v is not None and actual.get(k)!=str(v))
    if differences:
        print(json.dumps({'service':name,'differing_environment_keys':differences}),flush=True)
        raise RuntimeError('COMPOSE_ENV_DIFFERS_FROM_RUNNING:'+name)
    flags={k:actual[k] if actual[k] in ('0','1','true','false','production','fly','runner','native','') else 'configured' for k in SAFE_FLAGS if k in actual}
    print(json.dumps({'service':name,'compose_layers':len(paths),'environment_matches':True,'networks':sorted(r['NetworkSettings']['Networks']),'safe_flags':flags},sort_keys=True),flush=True)
    return r,cmd,service

def worker_check(r,cmd,service,commercial_env,runtime_policy=None):
    need(r['Config']['Entrypoint']==['node','scripts/zoebuild-generation-worker.cjs'] and r['Config']['Cmd']==['--run'] and r['Config']['WorkingDir']=='/app/apps/zoebuild','WORKER_COMMAND_NOT_CANONICAL')
    need(not r['HostConfig']['Privileged'] and r['HostConfig']['ReadonlyRootfs'] and r['Config']['User']=='node','WORKER_SECURITY_MISMATCH')
    need(not service.get('ports'),'WORKER_PUBLIC_PORTS')
    need(set(commercial_env)=={'ZOEBUILD_V1_LIVE_REVISION_ID','LEARNOIR_STRIPE_SECRET_KEY'},'CHECK_COMMERCIAL_ENV_SCOPE')
    need(re.fullmatch(r'[a-f0-9]{64}',commercial_env['ZOEBUILD_V1_LIVE_REVISION_ID']) and re.fullmatch(r'sk_live_[A-Za-z0-9_]+',commercial_env['LEARNOIR_STRIPE_SECRET_KEY']),'CHECK_COMMERCIAL_ENV_FORMAT')
    with tempfile.TemporaryDirectory(prefix='zb-prod5-release-check-') as work:
        p=pathlib.Path(work)/'override.json'
        # Secrets stay on the Web host, in a root-only transient file, never
        # command-line arguments, manifest, journal, or printed Compose config.
        fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'w') as f:
            import activation
            env={**commercial_env,**activation.runtime_environment(runtime_policy,SERVICES[WORKER]['compose_service'])}
            json.dump({'services':{SERVICES[WORKER]['compose_service']:{'image':IMAGES['app'],'pull_policy':'never','environment':env}}},f)
        import selectors, time, uuid
        name='zb-prod5-worker-check-'+uuid.uuid4().hex[:16]
        print('CANDIDATE_CHECK_CONTAINER='+name,flush=True)
        argv=cmd+['-f',str(p),'run','--rm','--name',name,'--no-deps','--pull','never','-T',SERVICES[WORKER]['compose_service'],'--release-check']
        lines=[]
        def emit(raw):
            line=raw.decode('utf-8',errors='replace').strip()
            if re.fullmatch(r'WORKER_[A-Z0-9_]+=(?:PASS|PENDING|FAIL PHASE=[a-z-]+|[A-Z0-9_]{1,80})|GENERATION_DISPATCHED=NO',line):
                lines.append(line);print(line,flush=True)
            elif re.fullmatch(r'WORKER_MISSING_MODULE=[a-zA-Z0-9_@./-]{1,240}',line) and not line.split('=',1)[1].startswith('/'):
                print(line,flush=True)
        proc=subprocess.Popen(argv,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL)
        pending=b'';deadline=time.monotonic()+180; timed_out=False
        try:
            with selectors.DefaultSelector() as sel:
                sel.register(proc.stdout,selectors.EVENT_READ)
                while True:
                    remaining=deadline-time.monotonic()
                    if remaining<=0:timed_out=True;break
                    if not sel.select(timeout=remaining):timed_out=True;break
                    chunk=os.read(proc.stdout.fileno(),8192)
                    if not chunk:break
                    pending+=chunk
                    while b'\n' in pending:
                        line,pending=pending.split(b'\n',1);emit(line)
                    # Do not retain arbitrary unbounded diagnostic output.
                    if len(pending)>16384:pending=b''
                if pending:emit(pending)
            if not timed_out:
                try:proc.wait(timeout=max(0.1,deadline-time.monotonic()))
                except subprocess.TimeoutExpired:timed_out=True
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:proc.wait(timeout=5)
                except subprocess.TimeoutExpired:proc.kill();proc.wait()
            proc.stdout.close()
            # Only clean up our uniquely named, exact candidate release-check
            # container. Never stop the real worker or other services.
            probe=subprocess.run(D+['container','inspect',name],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=15)
            if probe.returncode==0:
                row=json.loads(probe.stdout)[0];labels=row['Config'].get('Labels') or {}
                need(row['Name']=='/'+name and row['Image']==inspect(D,'image',IMAGES['app'])['Id'] and labels.get('com.docker.compose.project')==SERVICES[WORKER]['compose_project'] and labels.get('com.docker.compose.service')==SERVICES[WORKER]['compose_service'] and labels.get('com.docker.compose.oneoff','').lower()=='true' and row['Config']['Cmd']==['--release-check'],'CHECK_CONTAINER_CLEANUP_IDENTITY_MISMATCH')
                subprocess.run(D+['container','rm','-f',row['Id']],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
                print('CHECK_CONTAINER_CLEANUP=PASS',flush=True)
        print('CANDIDATE_CHECK_EXIT_CODE='+str(proc.returncode),flush=True)
        if timed_out:
            print('CANDIDATE_CHECK_TIMEOUT=YES',flush=True)
            raise RuntimeError('CANDIDATE_WORKER_RELEASE_CHECK_TIMEOUT')
        markers=['WORKER_PRODUCTION_TEXT_POLICY','WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION','WORKER_LIVE_CATALOG_SELECTION','WORKER_VIDEO_CODEC','WORKER_POSTGRES_COPY_TOOLS','WORKER_PRODUCTION_PLATFORM_DATABASE_IDENTITY','WORKER_DATABASE_READ_ONLY','WORKER_DURABLE_AUTHORITY_SCHEMA','WORKER_CANDIDATE_COMMERCE_AUTHORITY_SCHEMA','WORKER_APPLICATION_DATABASE_ADMISSION','WORKER_RUNTIME_IMPORT_GATE']
        need(proc.returncode==0 and all(k+'=PASS' in lines for k in markers) and 'GENERATION_DISPATCHED=NO' in lines,'CANDIDATE_WORKER_RELEASE_CHECK_FAILED')
    print('CANDIDATE_WORKER_RELEASE_CHECK=PASS',flush=True)

def receiver_check():
    for name,digest in RECEIVER.items():
        v=out(D+['exec','zoebuild-web-zoebuild-fly-receiver-1','sha256sum','/app/'+name]).split()[0]
        need(v==digest,'FLY_RECEIVER_SOURCE_MISMATCH:'+name)
    print('FLY_RECEIVER_SOURCE_PARITY=3/3_PASS',flush=True)

def hosting_check(bundle):
    need(file_digest(bundle)==BUNDLE_SHA,'HOSTING_BUNDLE_HASH_MISMATCH')
    policy=pathlib.Path('/etc/zoebuild-hosting/runtime.json')
    need(file_digest(policy)==HOSTING_POLICY_SHA,'HOSTING_POLICY_CHANGED')
    p=pwd.getpwnam('zoebuild-publish');need(p.pw_uid==HOSTING_UID,'HOSTING_UID')
    rd=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',f'XDG_RUNTIME_DIR=/run/user/{HOSTING_UID}','/usr/bin/docker','--host',f'unix:///run/user/{HOSTING_UID}/docker.sock']
    need(not snapshot(rd),'HOSTING_EXECUTOR_NOT_EMPTY')
    need(valid_image(inspect(rd,'image',IMAGES['runtime']),IMAGES['runtime']),'RUNTIME_IMAGE_MISMATCH')
    with tempfile.TemporaryDirectory(prefix='zb-prod5-hosting-check-') as tmp:
        with tarfile.open(bundle,'r:gz') as tar:
            items=tar.getmembers();need(len(items)==16 and all(m.isfile() and re.fullmatch(r'CONTROLLER.sha256|install-hosting.sh|controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',m.name) for m in items),'BUNDLE_INVENTORY')
            need(len({m.name for m in items})==16,'BUNDLE_DUPLICATES')
            for m in items:
                dest=pathlib.Path(tmp)/m.name;dest.parent.mkdir(exist_ok=True);dest.write_bytes(tar.extractfile(m).read())
        installer=pathlib.Path(tmp)/'install-hosting.sh';s=installer.read_text()
        for old,new in [('IMAGE='+OLD_RUNTIME,'IMAGE='+IMAGES['runtime']),('REV='+OLD_REV,'REV='+SHA)]:
            need(s.count(old+'\n')==1,'INSTALLER_PIN_MISMATCH');s=s.replace(old+'\n',new+'\n')
        installer.write_text(s)
        result=subprocess.run(['bash',str(installer),'--check',str(HOSTING_CAPACITY),'--no-pull',HOSTS['infra'][1],HOSTING_DOMAIN],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,stdin=subprocess.DEVNULL,timeout=90)
        for l in result.stdout.splitlines():
            if re.fullmatch(r'(?:HOSTING_[A-Z_]+|PRODUCTION_HOSTING_[A-Z_]+|BLOCKER|RELEASE_BLOCKER)=[A-Za-z0-9_:.-]+',l):print(l,flush=True)
        need(result.returncode==0 and all(k in result.stdout.splitlines() for k in ('HOSTING_ENGINE=PASS','HOSTING_IMAGE=PASS','HOSTING_DB_TRANSPORT_TLS_NEGOTIATION=PASS','PRODUCTION_HOSTING_INSTALL_BLOCKERS=0','PRODUCTION_HOSTING_PREPARE=CHECK_PASS')),'HOSTING_NEW_RUNTIME_CHECK_FAILED')
    print('NEW_HOSTING_RUNTIME_PRECHECK=PASS',flush=True)

def backup(role):
    base=pathlib.Path('/var/backups');need(base.is_dir() and not base.is_symlink(),'BACKUP_ROOT_INVALID')
    dest=pathlib.Path(tempfile.mkdtemp(prefix='zoebuild-deploy-'+role+'-',dir=base));os.chmod(dest,0o700)
    manifest=[]
    paths=list(CONFIGS[role]);
    if role=='infra':paths+=['/etc/zoebuild-hosting/runtime.json','/etc/systemd/system/zoebuild-committed-gateway.service']
    for i,p in enumerate(paths):
        src=pathlib.Path(p);need(src.is_file() and not src.is_symlink(),'BACKUP_SOURCE_INVALID');s=src.stat();target=dest/f'config-{i:02d}';shutil.copyfile(src,target);os.chmod(target,0o600)
        h=file_digest(target);need(h==file_digest(src),'BACKUP_HASH_MISMATCH');manifest.append({'source':p,'backup':target.name,'sha256':h,'uid':s.st_uid,'gid':s.st_gid,'mode':stat.S_IMODE(s.st_mode)})
    if role=='web':
        pg=D+['exec','-u','postgres','zoeskoul-postgres17'];sql="SELECT current_database()||':'||current_setting('server_version_num')||':'||(SELECT system_identifier::text FROM pg_control_system())||':'||pg_database_size(current_database())::text"
        db,version,ident,size=out(pg+['psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql]).split(':')
        need(db=='zoeskoul' and version.startswith('17') and ident==PLATFORM_SYSTEM_ID,'BACKUP_PLATFORM_DATABASE_IDENTITY')
        need(shutil.disk_usage(dest).free>=2*int(size)+2*1024**3,'BACKUP_DISK_HEADROOM')
        target=dest/'platform.dump'
        with target.open('xb') as f:
            os.chmod(target,0o600)
            subprocess.run(pg+['pg_dump','-w','-Fc','-Z','3','-d','zoeskoul'],stdout=f,stderr=subprocess.DEVNULL,check=True,stdin=subprocess.DEVNULL)
        need(target.stat().st_size>0,'BACKUP_EMPTY')
        with target.open('rb') as f:
            subprocess.run(D+['exec','-i','-u','postgres','zoeskoul-postgres17','pg_restore','--file=/dev/null'],stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        manifest.append({'backup':target.name,'sha256':file_digest(target),'size':target.stat().st_size,'database':db,'cluster':ident})
        print('PLATFORM_DATABASE_BACKUP_ARCHIVE_READ=PASS',flush=True)
    (dest/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n');os.chmod(dest/'manifest.json',0o600)
    print('HOST_LOCAL_BACKUP='+str(dest),flush=True)
    print('CONFIGURATION_BACKUP=PASS',flush=True)
    return str(dest)

def profile_self_test():
    from unittest.mock import patch
    import contextlib, io
    for name,e in SERVICES.items():
        labels={'com.docker.compose.'+('project.' if k in ('working_dir','config_files') else '')+k:e['compose_'+k] for k in ('project','service','working_dir','config_files')}
        row={'Id':e['id'],'Image':e['image_id'],'State':{'Running':True},'Config':{'Labels':labels,'Env':['NODE_ENV=production','PRIVATE_TEST_VALUE=not-for-output']},'NetworkSettings':{'Networks':{'private':{}}}}
        svc={'image':'mock-image','environment':{'NODE_ENV':'production','PRIVATE_TEST_VALUE':'not-for-output'}}
        def fake_inspect(d,kind,ref):
            return row if kind=='container' else {'Id':e['image_id']}
        def fake_out(args):
            need(args[-5:]==['--profile','*','config','--format','json'],'SELF_TEST_PROFILE_NOT_ENABLED')
            return json.dumps({'services':{e['compose_service']:svc}})
        with patch(__name__+'.inspect',side_effect=fake_inspect),patch(__name__+'.out',side_effect=fake_out),contextlib.redirect_stdout(io.StringIO()) as capture:
            _,cmd,actual=checked_config(name)
            need('--profile' not in cmd and actual==svc,'SELF_TEST_TARGET_COMMAND')
            need('not-for-output' not in capture.getvalue(),'SELF_TEST_SECRET_OUTPUT')
        for bad,reason in [({},'COMPOSE_SERVICES_MISSING'),({'services':{}},'COMPOSE_TARGET_SERVICE_MISSING'),({'services':{e['compose_service']:{}}},'COMPOSE_TARGET_IMAGE_MISSING')]:
            with patch(__name__+'.inspect',side_effect=fake_inspect),patch(__name__+'.out',return_value=json.dumps(bad)),contextlib.redirect_stdout(io.StringIO()):
                try:checked_config(name)
                except RuntimeError as err:need(str(err)==reason+':'+name,'SELF_TEST_WRONG_DIAGNOSTIC')
                else:raise RuntimeError('SELF_TEST_MISSING_FAILURE')
    print('COMPOSE_PROFILE_SELF_TEST=PASS (6 services, 18 negative configuration cases; no host access)')
