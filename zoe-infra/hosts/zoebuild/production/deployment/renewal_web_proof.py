"""Read-only proof for the canonical restricted renewal Compose service.

No service is created here; the coordinator must start the existing reviewed
profile and pin its container identity. Never log inspect environments or
credential bytes. Health alone cannot authorize a handoff.
"""
import pathlib,re,stat,time
import renewal_enrollment as enrollment
import hosting_upgrade as hosting

P=pathlib.Path
SERVICE='zoebuild-web-zoebuild-hosted-renewal-1'
HEALTH_SCRIPT='scripts/zoebuild-hosted-renewal-service.cjs'
KNOWN=P('/opt/zoeskoul/secrets/zoebuild_hosting_known_hosts')
OUTBOUND='zoebuild-web_zoebuild_outbound'
HEX=re.compile('[a-f0-9]{64}')

# Must match the renewal launcher allowlist; the actual candidate health
# process additionally validates that allowlist and the restricted DB ACLs.
BASE_ENV=frozenset('PATH HOSTNAME HOME USER LOGNAME PWD SHELL TERM LANG LANGUAGE LC_ALL TZ NODE_VERSION YARN_VERSION PNPM_HOME COREPACK_HOME NEXT_TELEMETRY_DISABLED'.split())

def need(v,msg):
    if not v:raise RuntimeError(msg)

def identity(row):
    v={'id':row['Id'],'image_id':row['Image'],'started_at':row['State']['StartedAt'],'restart_count':row['RestartCount']}
    need(HEX.fullmatch(v['id']) and re.fullmatch(r'sha256:[a-f0-9]{64}',v['image_id']) and isinstance(v['started_at'],str) and bool(v['started_at']) and type(v['restart_count']) is int and v['restart_count']>=0,'RENEWAL_WEB_CONTAINER_IDENTITY');return v

def live(row):
    s=row['State'];need(s['Running'] and not s.get('Restarting') and not s.get('Paused') and not s.get('OOMKilled') and s.get('Health',{}).get('Status')=='healthy','RENEWAL_WEB_NOT_HEALTHY')

def original_worker(expected,timeout=45):
    row=enrollment.inspect('container',enrollment.WORKER,timeout=timeout);live(row)
    need(row['Name']=='/'+enrollment.WORKER and identity(row)==expected,'RENEWAL_WEB_ORIGINAL_WORKER_DRIFT');return row

def verify(row,image,ref,revision,expected_env,expected_container=None):
    live(row);v=identity(row);cfg=row['Config'];host=row['HostConfig'];labels=cfg['Labels']
    need(row['Name']=='/'+SERVICE and labels.get('com.docker.compose.project')=='zoebuild-web' and labels.get('com.docker.compose.service')=='zoebuild-hosted-renewal','RENEWAL_WEB_SERVICE_IDENTITY')
    need(v['image_id']==image['Id'] and ref in image['RepoDigests'] and image['Config']['Labels']['org.opencontainers.image.revision']==revision and image['Architecture']=='amd64' and image['Os']=='linux','RENEWAL_WEB_IMAGE_PIN')
    if expected_container is not None:need(v==expected_container,'RENEWAL_WEB_SERVICE_REPLACED')
    need(cfg['Entrypoint']==['node','scripts/zoebuild-generation-worker.cjs'] and cfg['Cmd']==['--hosted-grants'] and cfg['WorkingDir']=='/app/apps/zoebuild' and cfg['User']=='node' and cfg['Healthcheck']['Test']==['CMD','node',HEALTH_SCRIPT,'health'],'RENEWAL_WEB_ENTRYPOINT')
    env={}
    for raw in cfg['Env']:
        k,sep,value=raw.partition('=');need(sep and k not in env,'RENEWAL_WEB_ENV_DUPLICATE');env[k]=value
    need(set(env)-BASE_ENV==set(expected_env) and all(env[k]==value for k,value in expected_env.items()),'RENEWAL_WEB_ENV_SCOPE')
    need(host.get('ReadonlyRootfs') is True and host.get('Privileged') is False and host.get('Init') is True and set(host.get('CapDrop') or [])=={'ALL'} and not host.get('CapAdd') and host.get('SecurityOpt') in (['no-new-privileges:true'],['no-new-privileges']) and not host.get('PortBindings') and not host.get('PublishAllPorts') and host.get('PidMode','')!='host' and host.get('IpcMode','')!='host' and not host.get('Devices') and not host.get('DeviceRequests') and not host.get('VolumesFrom') and host.get('PidsLimit')==128 and host.get('Memory')==536870912 and host.get('NanoCpus')==500000000,'RENEWAL_WEB_SANDBOX')
    need(host.get('RestartPolicy')=={'Name':'unless-stopped','MaximumRetryCount':0},'RENEWAL_WEB_RESTART_POLICY')
    tmp=host.get('Tmpfs') or {};need(set(tmp)=={'/tmp'} and set(tmp['/tmp'].split(',')) in ({'rw','noexec','nosuid','size=64m'},{'rw','noexec','nosuid','size=67108864'}),'RENEWAL_WEB_TMPFS')
    need(set(row['NetworkSettings']['Networks'])=={'zoeskoul_db_private',OUTBOUND},'RENEWAL_WEB_NETWORK_SCOPE')
    expected={str(enrollment.ROOT/'ssh_key'):'/run/secrets/zoebuild_hosting_renewal_key',str(KNOWN):'/run/secrets/zoebuild_hosting_known_hosts'}
    mounts=[x for x in row['Mounts'] if x['Type']!='tmpfs'];need(len(mounts)==2 and all(x['Type']=='bind' and x['RW'] is False and expected.get(x['Source'])==x['Destination'] for x in mounts) and {x['Source'] for x in mounts}==set(expected),'RENEWAL_WEB_MOUNT_SCOPE')
    need(all(x['Destination']=='/tmp' for x in row['Mounts'] if x['Type']=='tmpfs'),'RENEWAL_WEB_MOUNT_SCOPE')
    return v

def protected_environment(expected):
    enrollment.safe_directory(enrollment.ROOT);need(stat.S_IMODE(enrollment.ROOT.stat().st_mode)==0o700,'RENEWAL_WEB_SECRET_ROOT')
    raw=enrollment.read_private(enrollment.ROOT/'application.env');password=enrollment.load_password(raw,expected)
    env={**expected,'DATABASE_URL':f'postgresql://{enrollment.ROLE}:{password}@{enrollment.PG}:5432/zoeskoul?schema=public'};del password
    enrollment.read_private(enrollment.ROOT/'ssh_key',1000);hosting.safe_file(KNOWN,(0,1000))
    return env

def _probe(ref,revision,mode,expected,expected_container,routes,coverage,remaining,*,database_count=None,database_coverage=None):
    env=protected_environment(expected);need(all(env.get(k)==v for k,v in expected.items()),'RENEWAL_WEB_PROTECTED_ENV_DRIFT')
    image=enrollment.inspect('image',ref,timeout=remaining());row=enrollment.inspect('container',SERVICE,timeout=remaining());v=verify(row,image,ref,revision,env,expected_container)
    if mode=='standby':args=['health'];marker='HOSTED_RENEWAL_HEALTH=standby'
    elif database_count is not None:
        args=['coverage-database',str(routes),coverage,str(database_count),database_coverage];marker='HOSTED_RENEWAL_RETAINED_DATABASE_COVERAGE=PASS'
    else:args=['coverage',str(routes),coverage];marker='HOSTED_RENEWAL_RETAINED_COVERAGE=PASS'
    output=enrollment.out(enrollment.D+['exec','--user','node',v['id'],'node',HEALTH_SCRIPT,*args],timeout=remaining()).decode().strip()
    need(output==marker,'RENEWAL_WEB_ACKNOWLEDGEMENT')
    need(verify(enrollment.inspect('container',SERVICE,timeout=remaining()),image,ref,revision,env,v)==v,'RENEWAL_WEB_SERVICE_DRIFT')
    need(protected_environment(expected)==env,'RENEWAL_WEB_SECRET_DRIFT');remaining()
    result={'schema':1,'container':v,'mode':mode,'routes':routes,'coverage_sha256':coverage}
    if database_count is not None:result.update(database_count=database_count,database_coverage_sha256=database_coverage)
    return result

def arguments(ref,revision,mode,expected_container,routes,coverage,timeout,*,database_count=None,database_coverage=None):
    need(mode in ('standby','active') and re.fullmatch(enrollment.REF,ref) and re.fullmatch('[a-f0-9]{40}',revision) and 0<timeout<=5,'RENEWAL_WEB_PROBE_ARGUMENTS')
    need((mode=='standby' and routes is None and coverage is None) or (mode=='active' and type(routes) is int and 1<=routes<=16 and isinstance(coverage,str) and HEX.fullmatch(coverage) and expected_container is not None),'RENEWAL_WEB_PROBE_SCOPE')

    # Database-aware proof is opt-in. No legacy health or route-only reply can
    # satisfy it, and standby cannot assert acknowledged database coverage.
    need((database_count is None and database_coverage is None) or (mode=='active' and type(database_count) is int and 1<=database_count<=routes and isinstance(database_coverage,str) and HEX.fullmatch(database_coverage)),'RENEWAL_WEB_DATABASE_PROBE_SCOPE')

def probe(cluster,ref,revision,worker,mode,expected_container=None,routes=None,coverage=None,timeout=3,paired_transition=False,*,redirect_transition=False,database_count=None,database_coverage=None):
    arguments(ref,revision,mode,expected_container,routes,coverage,timeout,database_count=database_count,database_coverage=database_coverage);deadline=time.monotonic()+timeout
    def remaining():
        left=deadline-time.monotonic();need(left>0,'RENEWAL_WEB_PROBE_DEADLINE');return left
    original=original_worker(worker,remaining());expected=enrollment.env_from_worker(original,cluster)
    if paired_transition:
        need(expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_WEB_TRANSITION_ORIGINAL_MODE');expected={**expected,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
    if redirect_transition:
        need(not paired_transition and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_WEB_REDIRECT_SCOPE');expected={**expected,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
    value=_probe(ref,revision,mode,expected,expected_container,routes,coverage,remaining,**({} if database_count is None else {'database_count':database_count,'database_coverage':database_coverage}))
    original_worker(worker,remaining());remaining();return value

def retained_probe(ref,revision,expected,expected_container,routes,coverage,timeout=5,*,database_count=None,database_coverage=None):
    # The expected nonsecret environment is captured from the exact original
    # worker before shutdown, not reconstructed from an arbitrary replacement.
    # No dependency on that process remains after the verified handoff.
    arguments(ref,revision,'active',expected_container,routes,coverage,timeout,database_count=database_count,database_coverage=database_coverage)
    base=set(enrollment.CANDIDATE_ENV)|{'NODE_ENV','TSX_DISABLE_CACHE','ZOEBUILD_HOSTED_RENEWAL_SERVICE','ZOEBUILD_CUSTOM_DOMAINS_ENABLED'}
    redirect='ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED'
    need(set(expected) in (base,base|{redirect}) and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED'] in ('0','1') and (redirect not in expected or expected[redirect]=='1' and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1'),'RENEWAL_WEB_RETAINED_ENV_SCOPE')
    deadline=time.monotonic()+timeout
    def remaining():
        left=deadline-time.monotonic();need(left>0,'RENEWAL_WEB_PROBE_DEADLINE');return left
    return _probe(ref,revision,'active',expected,expected_container,routes,coverage,remaining,**({} if database_count is None else {'database_count':database_count,'database_coverage':database_coverage}))
