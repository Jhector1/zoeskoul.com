"""Release-bound, Web-initiated renewal handoff using the existing forced SSH peer.

The only callbacks are fixed proofs on the originating Web coordinator. No
reverse SSH key, shell command, forwarding, or untrusted command is accepted.
The detached Web deployment owns its existing lock; the Infra endpoint owns
its existing lock. An uncertain handoff never permits worker shutdown.
"""
import contextlib, hashlib, json, os, pathlib, re, secrets, select, stat, subprocess, sys, time, traceback
import activation as a
import coordinator_peer as peer
import renewal_enrollment as enrollment
import renewal_control_transition as control
import renewal_owner_transition as owner
import renewal_web_proof as web
import hosting_upgrade as hosting
import renewal_gateway_transition as gateway
import deploy as engine
P=pathlib.Path
HERE=P(__file__).resolve().parent
MAX_FRAME=131072
CALLS=frozenset(('fenced','worker','worker-protocol','standby','active','paired-standby'))
PROFILE='renewal-compose.yml'

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()

# Only source locations and statically scoped error codes are persisted. Never
# persist SSH stderr, subprocess arguments, environment, credentials or frames.
def diagnostic(exc):
    frames=[{'module':P(f.filename).name,'line':f.lineno,'function':f.name} for f in traceback.extract_tb(exc.__traceback__) if P(f.filename).parent==HERE and not P(f.filename).name.endswith('_test.py') and re.fullmatch(r'[a-z_][a-z0-9_]*\.py',P(f.filename).name) and re.fullmatch(r'[a-z_][a-z0-9_]*',f.name)]
    code=type(exc).__name__ if type(exc).__module__ in ('builtins','subprocess','json.decoder') else 'Exception'
    if isinstance(exc,RuntimeError) and len(exc.args)==1 and isinstance(exc.args[0],str):
        candidate=exc.args[0].split(':',1)[0]
        # Only literal error labels present in the pinned deployment source.
        # No arbitrary exception text, dynamic suffix, or peer-provided value.
        if re.fullmatch(r'[A-Z][A-Z0-9_]{2,95}',candidate):
            for f in reversed(frames):
                try:source=(HERE/f['module']).read_text()
                except OSError:continue
                if "'"+candidate+"'" in source or '"'+candidate+'"' in source:
                    code=candidate;break
    return {'code':code,'source':frames[-6:]}

def diagnostics(d,phase):
    # Each invocation owns its host deployment lock. Keep preflight and
    # mutating handoff diagnostics separate from exact recovery event history.
    entries=[];path=d/('renewal-'+phase+'-diagnostics.json')
    def write(stage,exc=None):
        item={'stage':stage}
        if exc is not None:item['failure']=diagnostic(exc)
        entries.append(item)
        try:engine.atomic(path,{'schema':1,'phase':phase,'entries':entries[-48:]})
        except OSError:pass  # Diagnostics must never prevent safe compensation.
        try:print('RENEWAL_DIAGNOSTIC='+json.dumps(item,sort_keys=True),file=sys.stderr,flush=True)
        except OSError:pass
    return write

def profile_bytes(source):
    # Reuse the existing Compose service, not another sandbox definition.
    # Extract the exact service and its canonical logging anchor, then bind
    # the already existing networks as external (never create a network).
    text=source.decode('utf-8');start='  zoebuild-hosted-renewal:\n';end='\n  zoebuild-private-authority:\n'
    need(text.count(start)==text.count(end)==1,'RENEWAL_COMPOSE_SOURCE_SCOPE')
    block=text.split(start,1)[1].split(end,1)[0].rstrip()+'\n'
    match=re.search(r'^    logging: &zoebuild_logging\n((?:      .+\n)+)',text,re.M)
    need(match is not None and block.count('    logging: *zoebuild_logging\n')==1,'RENEWAL_COMPOSE_LOGGING_SCOPE')
    block=block.replace('    logging: *zoebuild_logging\n','    logging:\n'+match.group(1))
    need('    profiles: [hosted-renewal]\n' in block and '    image: ${ZOEBUILD_RENEWAL_IMAGE:-zoebuild-renewal-not-configured:invalid}\n' in block,'RENEWAL_COMPOSE_PROFILE_SCOPE')
    need(block.count('    tmpfs: ["/tmp:rw,noexec,nosuid,size=64m"]\n')==1,'RENEWAL_COMPOSE_TMPFS_SCOPE')
    # The production deployment root is already protected on both hosts.
    # Rebind only the two new credential paths in the canonical service
    # template; the shared existing SSH host-trust mount is unchanged.
    for field,name in (('      - path: ','application.env'),('        source: ','ssh_key')):
        old=field+str(enrollment.LEGACY_ROOT/name)+'\n';new=field+str(enrollment.ROOT/name)+'\n'
        need(block.count(old)==1,'RENEWAL_COMPOSE_CREDENTIAL_PATH_SCOPE');block=block.replace(old,new)
    need(str(enrollment.LEGACY_ROOT) not in block,'RENEWAL_COMPOSE_LEGACY_CREDENTIAL_PATH')
    return ('services:\n'+start+block+'networks:\n  database_private:\n    external: true\n    name: zoeskoul_db_private\n  zoebuild_outbound:\n    external: true\n    name: zoebuild-web_zoebuild_outbound\n').encode()

def source_profile():return profile_bytes((HERE.parents[2]/'web/docker-compose.zoebuild.yml').read_bytes())

def settings(cfg):return a.renewal_handoff_settings(cfg.get('runtime_policy'))

def paired_policy(cfg):
    return (cfg.get('runtime_policy') or {}).get('hosted_renewal',{}).get('paired_domains') is True

def paired_upgrade(cfg,prior):
    return paired_policy(cfg) and not refresh_policy(cfg) and prior is not None and prior.get('domain_mode')=='canonical'

def refresh_policy(cfg):
    return (cfg.get('runtime_policy') or {}).get('hosted_renewal',{}).get('refresh_service') is True

def billing_upgrade(cfg):
    return (cfg.get('runtime_policy') or {}).get('hosted_renewal',{}).get('billing_acl_upgrade') is True

def refresh_domain_mode(cfg):
    return 'paired' if paired_policy(cfg) else 'canonical'

def redirect_transition(cfg):
    value=(cfg.get('runtime_policy') or {}).get('redirect_transition')
    if value is None:return None
    need(cfg.get('post_schema_plan') is not None and paired_policy(cfg) and not refresh_policy(cfg) and not billing_upgrade(cfg),'RENEWAL_REDIRECT_RELEASE_SCOPE')
    keys={'controller_pins','bundle_sha256','before_sha256','after_sha256'}
    need(isinstance(value,dict) and set(value)==keys and all(re.fullmatch('[a-f0-9]{64}',value[k]) for k in keys-{'controller_pins'}) and value['before_sha256']!=value['after_sha256'],'RENEWAL_REDIRECT_RELEASE_PINS')
    policy=settings(cfg);pins=value['controller_pins'];old=retained_gateway_pins(policy)
    need(old is not None and isinstance(pins,dict) and set(pins)==set(old) and all(isinstance(x,str) and re.fullmatch('[a-f0-9]{64}',x) for x in pins.values()) and {k for k in pins if pins[k]!=old[k]}==gateway.REDIRECT_CLOSURE_DELTA,'RENEWAL_REDIRECT_RELEASE_CLOSURE')
    return value


def rpc_transition(cfg):
    if not (cfg.get('runtime_policy') or {}).get('rpc_transport_transition'):return False
    a.runtime_policy(cfg['runtime_policy'])
    need(not cfg.get('post_schema_plan'),'RPC_TRANSPORT_NO_SCHEMA_TRANSITION')
    return True


def v154_transition(cfg):
    value=(cfg.get('runtime_policy') or {}).get('v154_controller_transition')
    if value is None:return None
    return a.v154_controller_policy(value)


def controller_transition(cfg):
    return bool(redirect_transition(cfg) or rpc_transition(cfg) or v154_transition(cfg))


def replacement_mode(cfg,prior):
    if redirect_transition(cfg):
        need(prior is not None and prior.get('domain_mode')=='paired' and prior.get('image')!=cfg.get('app'),'RENEWAL_REDIRECT_REPLACEMENT_SCOPE')
        return 'redirect-refresh'
    if paired_upgrade(cfg,prior):return 'paired-upgrade'
    if refresh_policy(cfg) and prior is not None and prior.get('domain_mode')==refresh_domain_mode(cfg) and prior.get('image')!=cfg.get('app'):return refresh_domain_mode(cfg)+'-refresh'
    return None

def replacement_policy(cfg):return paired_policy(cfg) or refresh_policy(cfg)

REPLACEMENT_MODES=('paired-upgrade','canonical-refresh','paired-refresh','redirect-refresh')

def canonical_routes(expected):
    need(all(not control.route_identity_fields(v) for v in expected.values()),'RENEWAL_PAIRED_UPGRADE_EXISTING_CUSTOM_ROUTES')

def infra_mode(cfg,doc,q):
    retained=doc['evidence'].get('renewal_retained_infra') is True
    if (cfg.get('runtime_policy') or {}).get('retain_published_runtimes'):
        need(retained and q.get('mode')=='retained','RENEWAL_DATABASE_RETAINED_WEB_REQUIRED');return 'retained'
    if redirect_transition(cfg):
        need(retained and q.get('mode')=='redirect-refresh','RENEWAL_REDIRECT_RETAINED_ONLY')
        return q['mode']
    if refresh_policy(cfg):
        need(retained and q.get('mode') in ('retained',refresh_domain_mode(cfg)+'-refresh'),'RENEWAL_REFRESH_RETAINED_ONLY')
        if not paired_policy(cfg):canonical_routes(doc['evidence']['retained_hosting']['active'])
        return q['mode']
    if paired_policy(cfg):
        need(retained and q.get('mode') in ('retained','paired-upgrade'),'RENEWAL_PAIRED_RETAINED_ONLY')
        if q['mode']=='paired-upgrade':canonical_routes(doc['evidence']['retained_hosting']['active'])
        return q['mode']
    return 'retained' if retained else 'initial'


class Channel:
    """Bounded newline framing over one authenticated SSH session.

    Both sides use monotonic deadlines; no remote clock synchronization or
    polling a second SSH connection within the 10-second grant lifetime.
    """
    def __init__(self,r,w,deadline):self.r=r;self.w=w;self.deadline=deadline;self.buf=b''
    def limit(self,timeout):return min(self.deadline,time.monotonic()+timeout)
    def wait(self,fd,write,deadline):
        left=deadline-time.monotonic();need(left>0,'RENEWAL_PEER_DEADLINE')
        ready=select.select([] if write else [fd],[fd] if write else [],[],left)
        need(bool(ready[1 if write else 0]),'RENEWAL_PEER_DEADLINE')
    def send(self,value,timeout):
        data=canonical(value)+b'\n';need(len(data)<=MAX_FRAME,'RENEWAL_PEER_FRAME_SIZE');deadline=self.limit(timeout)
        while data:
            self.wait(self.w,True,deadline);n=os.write(self.w,data[:4096]);need(n>0,'RENEWAL_PEER_CLOSED');data=data[n:]
    def recv(self,timeout):
        deadline=self.limit(timeout)
        while b'\n' not in self.buf:
            self.wait(self.r,False,deadline);raw=os.read(self.r,4096);need(raw,'RENEWAL_PEER_CLOSED');self.buf+=raw;need(len(self.buf)<=MAX_FRAME,'RENEWAL_PEER_FRAME_SIZE')
        line,self.buf=self.buf.split(b'\n',1);need(bool(line) and len(line)<MAX_FRAME,'RENEWAL_PEER_FRAME_SIZE')
        value=json.loads(line);need(type(value) is dict,'RENEWAL_PEER_FRAME');return value

class Server:
    def __init__(self,channel,nonce,trace=lambda *args:None):self.ch=channel;self.nonce=nonce;self.seq=0;self.trace=trace
    def ask(self,action,data=None,timeout=30):
        need(action in CALLS and 0<timeout<=120,'RENEWAL_PEER_CALLBACK_SCOPE');self.seq+=1
        deadline=time.monotonic()+timeout
        self.trace('callback-'+action+'-begin')
        try:
            self.ch.send({'kind':'call','nonce':self.nonce,'seq':self.seq,'action':action,'data':data,'budget_ms':int(timeout*1000)},min(timeout,2))
            v=self.ch.recv(max(.001,deadline-time.monotonic()))
            need(set(v)=={'kind','nonce','seq','ok','value'} and v['kind']=='reply' and v['nonce']==self.nonce and v['seq']==self.seq and v['ok'] is True,'RENEWAL_PEER_CALLBACK_FAILED')
        except Exception as exc:
            self.trace('callback-'+action+'-failed',exc);raise
        self.trace('callback-'+action+'-passed');return v['value']
    def finish(self,value):self.ch.send({'kind':'done','nonce':self.nonce,'seq':self.seq,'value':value},5)

def client(channel,nonce,handle,trace=lambda *args:None,*,idle_timeout=240):
    need(type(idle_timeout) is int and 0<idle_timeout<=360,'RENEWAL_PEER_IDLE_SCOPE')
    seq=0
    while True:
        v=channel.recv(idle_timeout)
        need(v.get('nonce')==nonce,'RENEWAL_PEER_NONCE')
        if v.get('kind')=='done':
            need(set(v)=={'kind','nonce','seq','value'} and v['seq']==seq,'RENEWAL_PEER_DONE');return v['value']
        need(set(v)=={'kind','nonce','seq','action','data','budget_ms'} and v['kind']=='call' and type(v['seq']) is int and v['seq']==seq+1 and v['action'] in CALLS and type(v['budget_ms']) is int and 0<v['budget_ms']<=120000,'RENEWAL_PEER_CALLBACK_SCOPE');seq+=1
        deadline=min(channel.deadline,time.monotonic()+v['budget_ms']/1000)
        try:
            value=handle(v['action'],v['data'],deadline);need(time.monotonic()<deadline,'RENEWAL_PEER_CALLBACK_DEADLINE')
        except Exception as exc:
            trace('callback-'+v['action']+'-failed',exc)
            # Continue accepting a bounded compensation callback. No exception
            # text or subprocess output crosses this privilege boundary.
            channel.send({'kind':'reply','nonce':nonce,'seq':seq,'ok':False,'value':None},1);continue
        channel.send({'kind':'reply','nonce':nonce,'seq':seq,'ok':True,'value':value},min(2,max(.001,deadline-time.monotonic())))

def public_key():
    enrollment.safe_directory(enrollment.ROOT);raw=enrollment.read_private(enrollment.ROOT/'ssh_key.pub');value=raw.decode().strip();control.renewal_key(value)
    enrollment.read_private(enrollment.ROOT/'ssh_key',1000)
    derived=enrollment.out(['/usr/bin/ssh-keygen','-y','-f',str(enrollment.ROOT/'ssh_key')],timeout=5).decode().strip()
    need(derived.split()[:2]==value.split()[:2],'RENEWAL_KEY_PAIR_MISMATCH');return value

def retained_coverage(cfg,expected):
    """Derive the exact route + customer database scope from reviewed policy.

    Neither a peer reply nor a journal may supply database membership.
    The existing no-database protocol keeps its original frame format.
    """
    db=(cfg.get('runtime_policy') or {}).get('database_rollout')
    if db is None:return owner.route_coverage(expected),{}
    db=a.database_rollout_policy(db)
    pinned=db['databaseCoverage'];projects=pinned['projects']
    coverage=owner.route_coverage(expected,database_projects=projects)
    need(len(expected)==db['routes'] and coverage==db['routeCoverage'] and
         paired_policy(cfg) and not refresh_policy(cfg) and not redirect_transition(cfg),
         'RENEWAL_DATABASE_RELEASE_ROUTE_DRIFT')
    return coverage,{'database_count':len(projects),'database_coverage':pinned['sha256']}


def retained_active_request(cfg,expected):
    coverage,scope=retained_coverage(cfg,expected)
    return {'routes':len(expected),'coverage':coverage,**scope}


def retained_active_proof(cfg,expected,proof,container=None):
    coverage,scope=retained_coverage(cfg,expected)
    db=(cfg.get('runtime_policy') or {}).get('database_rollout')
    if db is None:return owner.web_proof(proof,'active',expected,container)
    need(container is None or container==db['serviceIdentity'],'RENEWAL_DATABASE_WEB_BASELINE_DRIFT')
    return owner.web_proof(proof,'active',expected,db['serviceIdentity'],
                           database_projects=db['databaseCoverage']['projects'],
                           database_coverage=scope['database_coverage'])


def initial_request(scope,nonce,public,coverage,count,mode='initial',preflight=False):
    control.renewal_key(public);need(re.fullmatch('[a-f0-9]{64}',nonce) and re.fullmatch('[a-f0-9]{64}',coverage) and type(count) is int and 1<=count<=16,'RENEWAL_PEER_REQUEST_SCOPE')
    need(mode in ('initial','retained',*REPLACEMENT_MODES),'RENEWAL_PEER_MODE')
    return {'operation':'renewal-preflight' if preflight else 'renewal-handoff','scope':scope,'nonce':nonce,'public_key':public,'coverage':coverage,'count':count,'mode':mode}

def validate_request(q,scope,expected,mode='initial',preflight=False,*,cfg=None):
    coverage,db_scope=retained_coverage(cfg or {},expected)
    need(not db_scope or mode=='retained' and not preflight,'RENEWAL_DATABASE_RETAINED_WEB_REQUIRED')
    need(set(q)=={'operation','scope','nonce','public_key','coverage','count','mode'} and type(q['count']) is int and q==initial_request(scope,q['nonce'],q['public_key'],coverage,len(expected),mode,preflight),'RENEWAL_PEER_REQUEST_SCOPE')

def worker_identity(doc):
    b=doc['baseline'][enrollment.WORKER];return {k:b[k] for k in ('id','image_id','started_at','restart_count')}

def controller_path(pins):
    manifest=''.join(f'{pin}  {name}\n' for name,pin in sorted(pins.items())).encode()
    return P('/opt/zoebuild-hosting-'+sha(manifest)[:16])

def candidate_control(policy):return controller_path(policy['compatibility']['candidate'])

def predecessor_control(policy):return controller_path(policy['compatibility']['predecessor'])


def retained_gateway_pins(policy):
    if 'retained_redirect_controller_pins' in policy:
        a.renewal_handoff_policy(policy);return policy['retained_redirect_controller_pins']
    if 'retained_gateway_sha256' not in policy:return None
    pin=policy['retained_gateway_sha256'];need(pin==a.RECOVERED_GATEWAY_SHA256,'RENEWAL_RETAINED_GATEWAY_PIN')
    return {**policy['compatibility']['candidate'],'controller/production_gateway.py':pin}

def retained_gateway_control(policy):
    pins=retained_gateway_pins(policy)
    return controller_path(pins) if pins is not None else candidate_control(policy)

def verify_retired_rpc_controls(retained):
    # A direct static-reuse transition need not install the intermediate RPC
    # closure. If it exists, however, it must be exact and revoked as well.
    if retained==a.OCCUPIED_PLATFORM_REDIRECT:
        path=controller_path(a.ARTIFACT_HOTFIX_NEXT)
        need(hosting.old_controller_pins(path)==a.ARTIFACT_HOTFIX_NEXT and
             stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,
             'GATEWAY_PLATFORM_REDIRECT_PRIOR_CONTROL_REVOKED')
        verify_retired_rpc_controls(a.ARTIFACT_HOTFIX_NEXT)
        return
    if retained==a.ARTIFACT_HOTFIX_NEXT:
        path=controller_path(a.OCCUPIED_NEXT)
        need(hosting.old_controller_pins(path)==a.OCCUPIED_NEXT and
             stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,
             'GATEWAY_ARTIFACT_HOTFIX_PRIOR_CONTROL_REVOKED')
        verify_retired_rpc_controls(a.OCCUPIED_NEXT)
        return
    if retained==a.OCCUPIED_NEXT:
        path=controller_path(a.OCCUPIED_PRIOR)
        need(hosting.old_controller_pins(path)==a.OCCUPIED_PRIOR and
             stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,
             'GATEWAY_OCCUPIED_PRIOR_CONTROL_REVOKED')
        return
    if retained not in (a.RPC_TRANSPORT_NEXT_PINS,a.STATIC_REUSE_NEXT_PINS,a.V154_CONTROLLER_PINS):return
    prior=a.RPC_TRANSPORT_PRIOR_PINS;path=controller_path(prior)
    need(hosting.old_controller_pins(path)==prior and stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,'RPC_TRANSPORT_PRIOR_CONTROL_REVOKED')
    if retained in (a.STATIC_REUSE_NEXT_PINS,a.V154_CONTROLLER_PINS):
        intermediate=a.RPC_TRANSPORT_NEXT_PINS;path=controller_path(intermediate)
        if os.path.lexists(path):
            need(hosting.old_controller_pins(path)==intermediate and stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,'STATIC_REUSE_INTERMEDIATE_CONTROL_REVOKED')

    if retained==a.V154_CONTROLLER_PINS:
        intermediate=a.STATIC_REUSE_NEXT_PINS;path=controller_path(intermediate)
        if os.path.lexists(path):
            need(hosting.old_controller_pins(path)==intermediate and stat.S_IMODE(hosting.safe_file(path/control.CONTROL,(0,)).st_mode)==0o600,'V154_INTERMEDIATE_CONTROL_REVOKED')


def existing_infra(c,m,cfg,expected=None,public=None,reviewed_gateway=None,owner_mode=b'independent\n',*,database_coverage=None):
    """Read-only retention of the enrolled canonical controller and owner.

    No authority can be reconstructed from an arbitrary SSH path. Derive
    both content-addressed closures from the reviewed release policy; require
    the exact two forced commands and the disabled predecessor entrypoint.
    """
    policy=settings(cfg);need(policy is not None,'RENEWAL_RETAINED_POLICY')
    db=(cfg.get('runtime_policy') or {}).get('database_rollout')
    if db is not None:
        a.database_rollout_policy(db)
        need(database_coverage is None or database_coverage==db['databaseCoverage'],'RENEWAL_DATABASE_RELEASE_SCOPE')
        database_coverage=db['databaseCoverage']
    need(owner_mode==b'independent\n' or owner_mode==b'worker\n' and replacement_policy(cfg) and expected is not None,'RENEWAL_RETAINED_OWNER_SCOPE')
    need(owner.marker()==owner_mode,'RENEWAL_RETAINED_OWNER')
    new=candidate_control(policy);old=predecessor_control(policy);current=P(c.out(['systemctl','show',hosting.SERVICE,'-p','WorkingDirectory','--value']))
    need(old!=new and hosting.old_controller_pins(old)==policy['compatibility']['predecessor'] and hosting.old_controller_pins(new)==policy['compatibility']['candidate'],'RENEWAL_RETAINED_CONTROL_PINS')
    retained=retained_gateway_pins(policy)
    redirect_retained=policy.get('retained_redirect_controller_pins')
    if redirect_retained:
        need(reviewed_gateway is None and retained==redirect_retained and current==controller_path(retained) and current not in (old,new) and hosting.old_controller_pins(current)==retained,'RENEWAL_RETAINED_REDIRECT_GATEWAY_PINS')
        need(stat.S_IMODE(hosting.safe_file(old/control.CONTROL,(0,)).st_mode)==0o600,'RENEWAL_RETAINED_PREDECESSOR_REVOKED')
        # Current redirect closure now owns both keys; original candidate
        # entrypoint remains revoked after the previous completed transition.
        verify_retired_rpc_controls(retained)
        old,new=new,current
    elif retained is not None:
        need(reviewed_gateway is None,'RENEWAL_RETAINED_GATEWAY_POLICY_SCOPE')
        reviewed_gateway=retained
    if reviewed_gateway is None:need(current in (old,new),'RENEWAL_RETAINED_GATEWAY_PATH')
    else:
        pins=reviewed_gateway;pin=a.RECOVERED_GATEWAY_SHA256 if retained is not None else globals().get('RECOVERY_GATEWAY_SHA256');need(pin is not None and pins=={**policy['compatibility']['candidate'],'controller/production_gateway.py':pin},'RENEWAL_RECOVERED_GATEWAY_AUTHORITY');need(current==controller_path(pins) and current not in (old,new) and hosting.old_controller_pins(current)==pins and stat.S_IMODE(hosting.safe_file(current/control.CONTROL,(0,)).st_mode)==0o600,'RENEWAL_RECOVERED_GATEWAY_PINS')
    need(not os.path.lexists(gateway.TEMP_UNIT),'GATEWAY_TRANSITION_PRIOR_ATTEMPT_REVIEW')
    need(stat.S_IMODE(hosting.safe_file(old/control.CONTROL,(0,)).st_mode)==0o600 and stat.S_IMODE(hosting.safe_file(new/control.CONTROL,(0,)).st_mode)==0o644,'RENEWAL_RETAINED_CONTROL_MODE')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_RETAINED_UID')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';hosting.safe_file(auth,(0,p.pw_uid));raw=auth.read_bytes()
    hosting.rewrite_control_keys(raw,str(new),str(old))
    entries=[x for x in raw.decode().splitlines() if x.strip() and not x.lstrip().startswith('#')]
    dedicated=[x for x in entries if '--ssh-renewal"' in x]
    need(len(entries)==2 and len(dedicated)==1,'RENEWAL_RETAINED_KEY_SCOPE')
    key=dedicated[0].split(' ssh-ed25519 ',1);need(len(key)==2,'RENEWAL_RETAINED_KEY_SCOPE')
    value='ssh-ed25519 '+key[1];control.renewal_key(value)
    need(dedicated[0]==f'restrict,command="/usr/bin/python3 -B {new}/{control.CONTROL} --ssh-renewal" {value}','RENEWAL_RETAINED_KEY_SCOPE')
    if public is not None:need(value==public,'RENEWAL_RETAINED_KEY_MISMATCH')
    if database_coverage is not None:need(owner_mode==b'independent\n' and not refresh_policy(cfg) and not redirect_transition(cfg),'RENEWAL_RETAINED_DATABASE_OWNER_SCOPE')
    scope={'database_coverage':database_coverage} if database_coverage is not None else {}
    observed=hosting.retained_platform_snapshot(c,m,verify=expected is None,additional_control=new if current!=new else None,**scope)
    need(bool(observed.get('active')) and observed['configSha256'][str(auth)]==sha(raw),'RENEWAL_RETAINED_SNAPSHOT')
    if expected is not None:need(observed==expected,'RENEWAL_RETAINED_DRIFT')
    if db is not None:need(len(observed['active'])==db['routes'] and owner.route_coverage(observed['active'],database_projects=database_coverage['projects'])==db['routeCoverage'],'RENEWAL_DATABASE_RELEASE_ROUTE_DRIFT')
    if database_coverage is None:
        control.fresh_grants(p,current if reviewed_gateway is None else new,observed['active'],min_remaining=1000,timeout=6)
    else:
        control.database_rollout_grant_window(p,new,observed['active'],database_coverage)
    need(owner.marker()==owner_mode and auth.read_bytes()==raw,'RENEWAL_RETAINED_CONTROL_DRIFT')
    return observed


def database_rollout_renewal_proof(c,m,plan,expected,renewal_container,probe_web):
    """Two-sided, read-only proof for an already enrolled independent owner.

    The Infra project set and immutable grant coverage come from the reviewed
    runtime plan, never from the Web reply. probe_web is the release-scoped
    peer's bounded, exact-container coverage-database operation.
    """
    pinned=plan.get('databaseCoverage')
    projects=sorted(k for k,e in plan['oldConfig']['projects'].items() if e['databaseRequired'])
    need(plan['version']==2 and isinstance(pinned,dict) and set(pinned)=={'projects','sha256'} and
         pinned['projects']==projects and set(expected['active'])==set(plan['oldConfig']['projects']) and
         isinstance(pinned['sha256'],str) and re.fullmatch('[a-f0-9]{64}',pinned['sha256']) and callable(probe_web) and isinstance(renewal_container,dict) and bool(renewal_container),'RENEWAL_ROLLOUT_DATABASE_SCOPE')
    need(owner.marker()==b'independent\n','RENEWAL_ROLLOUT_DATABASE_OWNER')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_RETAINED_UID')
    code=P(expected['controller']);pins=expected['controllerPins']
    need(hosting.old_controller_pins(code)==pins,'RENEWAL_RETAINED_CONTROL_PINS')
    before=control.database_rollout_grant_window(p,code,expected['active'],pinned)
    coverage=owner.route_coverage(expected['active'],database_projects=projects)
    result=probe_web(len(expected['active']),coverage,len(projects),pinned['sha256'])
    owner.web_proof(result,'active',expected['active'],renewal_container,**({'database_projects':projects,'database_coverage':pinned['sha256']} if projects else {}))
    after=control.database_rollout_grant_window(p,code,expected['active'],pinned)
    need(all(set(before[k])==set(after[k]) and all(after[k][pid]['issuedAtMs']>=before[k][pid]['issuedAtMs'] for pid in before[k]) for k in ('routes','database')),'RENEWAL_ROLLOUT_DATABASE_BINDING')
    need(owner.marker()==b'independent\n' and hosting.old_controller_pins(code)==pins,'RENEWAL_ROLLOUT_DATABASE_OWNER')
    return {'owner':'independent',**pinned,'webCoverageVerified':True}


def initial_key_preflight(c,m,expected,policy):
    # This is the same rewriter used by the actual control handoff. Run it
    # against the live pinned authorized_keys before closing the editor.
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_CONTROL_UID')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';hosting.safe_file(auth,(0,p.pw_uid))
    raw=auth.read_bytes();need(sha(raw)==expected['configSha256'][str(auth)],'RENEWAL_CONTROL_KEY_DRIFT')
    control.initial_key_rewrite(raw,expected['controller'],str(candidate_control(policy)))
    need(auth.read_bytes()==raw,'RENEWAL_CONTROL_KEY_DRIFT')
    print('RENEWAL_INITIAL_SSH_SCOPE_PREFLIGHT=PASS NO_KEY_WRITES=YES',flush=True)


def v154_bundle(cfg,expected):
    target=v154_transition(cfg);need(target is not None,'RENEWAL_V154_BUNDLE_SCOPE')
    selected=gateway.static_reuse_successor(expected,target['controller_pins'],cfg['runtime_policy']['database_rollout'])
    bundle=HERE/'v154-hosting.tar.gz'
    hosting.bundle_files(bundle,{'BUNDLE_SHA':target['bundle_sha256']},
                         {'controller_pins':target['controller_pins'],'new_controller':str(selected)})
    return bundle,selected


def v154_preparation(c,m,cfg,expected):
    _,selected=v154_bundle(cfg,expected)
    return {'controller':str(selected),'bundle_sha256':v154_transition(cfg)['bundle_sha256'],
            'gateway':gateway.preflight(c,m,expected)}


def v154_handoff(c,m,cfg,doc,server,assert_fenced,record,container,public,run_dir):
    """Use the exact reviewed controller successor; never change renewal owner.

    Caller owns both deployment fences and the authenticated callback channel.
    The routine-level database activation gate remains a separate requirement.
    """
    expected=doc['evidence']['retained_hosting'];target=v154_transition(cfg)
    need(target is not None and doc['evidence'].get('renewal_retained_infra') is True,
         'RENEWAL_V154_RETAINED_SCOPE')
    db=a.database_rollout_policy(cfg['runtime_policy']['database_rollout'])
    need(container==db['serviceIdentity'] and not redirect_transition(cfg) and not rpc_transition(cfg),
         'RENEWAL_V154_RETAINED_SCOPE')
    def guard():
        assert_fenced()
        proof=server.ask('active',retained_active_request(cfg,expected['active']),timeout=10)
        retained_active_proof(cfg,expected['active'],proof,container)
    guard()
    need(v154_preparation(c,m,cfg,expected)==doc['evidence'].get('v154_gateway_preflight'),
         'RENEWAL_V154_PREPARATION_DRIFT')
    bundle,_=v154_bundle(cfg,expected)
    guard()
    result=gateway.switch_redirect_protocol(c,m,expected,P(expected['controller']),expected['controllerPins'],
        target['controller_pins'],bundle,target['bundle_sha256'],run_dir,guard,record,database_rollout=db)
    redirect_selected(c,m,cfg,expected,result,public)
    guard()
    return result


def infra_preparation(c,m,cfg):
    policy=settings(cfg)
    if (cfg.get('runtime_policy') or {}).get('database_rollout'):need(owner.marker()==b'independent\n','RENEWAL_DATABASE_RETAINED_OWNER_REQUIRED')
    if owner.marker()==b'independent\n':
        need(policy is not None,'RENEWAL_RETAINED_POLICY_REQUIRED')
        result={'retained_hosting':existing_infra(c,m,cfg),'renewal_retained_infra':True}
    else:
        need(policy is None or retained_gateway_pins(policy) is None,'RENEWAL_RETAINED_GATEWAY_REQUIRES_INDEPENDENT_OWNER')
        result={'retained_hosting':hosting.retained_platform_snapshot(c,m,verify=True)}
    expected=result['retained_hosting']
    if redirect_transition(cfg):
        redirect_bundle(cfg,expected)
        result['redirect_gateway_preflight']=gateway.preflight(c,m,expected)
    if (cfg.get('runtime_policy') or {}).get('v154_controller_transition'):
        result['v154_gateway_preflight']=v154_preparation(c,m,cfg,expected)
    if rpc_transition(cfg):
        gateway.rpc_successor_files(expected)
        result['rpc_gateway_preflight']=gateway.preflight(c,m,expected)
    if replacement_policy(cfg):need(result.get('renewal_retained_infra') is True and retained_gateway_pins(policy) is not None and expected['controller']==str(retained_gateway_control(policy)),'RENEWAL_PAIRED_GATEWAY_NOT_RETAINED')
    if policy:
        need(bool(expected.get('active')),'GATEWAY_OCCUPIED_SCOPE')
        if expected['controller']==str(predecessor_control(policy)):
            if not result.get('renewal_retained_infra'):initial_key_preflight(c,m,expected,policy)
            result['gateway_transition_preflight']=gateway.preflight(c,m,expected)
        else:need(expected['controller']==str(retained_gateway_control(policy)) and result.get('renewal_retained_infra') is True,'GATEWAY_PREPARED_CONTROLLER')
    return result


def retained_probe_retry(ref,revision,env,identity,count,coverage,deadline=None,*,database_count=None,database_coverage=None):
    # A renewal cycle can temporarily make the exact coverage proof unavailable.
    # Retry only the read-only command/deadline failures, never identity drift.
    deadline=min(time.monotonic()+6,deadline) if deadline is not None else time.monotonic()+6
    while True:
        left=deadline-time.monotonic()
        need(left>0,'RENEWAL_WEB_PROBE_DEADLINE')
        try:
            return web.retained_probe(ref,revision,env,identity,count,coverage,timeout=min(5,left),**({'database_count':database_count,'database_coverage':database_coverage} if database_count is not None else {}))
        except (RuntimeError,subprocess.TimeoutExpired) as exc:
            if isinstance(exc,RuntimeError) and exc.args not in (('RENEWAL_COMMAND_FAILED',),('RENEWAL_WEB_PROBE_DEADLINE',)):raise
            if deadline-time.monotonic()<=.1:raise
            time.sleep(.1)


def retained_web_review(d,m,cfg,doc,expected,trace=None):
    # The same prepared receipt must be proved before maintenance and again
    # after fencing. All operations here are read-only.
    if trace is None:trace=diagnostics(d,'preflight')
    trace('retained-web-review-begin')
    try:
        prior=doc['evidence']['renewal_retained_web']
        check_retained_web_receipt(prior)
        need(existing_web(m,cfg,doc,expected)==prior,'RENEWAL_RETAINED_WEB_DRIFT')
    except Exception as exc:
        trace('retained-web-review-failed',exc);raise
    trace('retained-web-review-passed')
    return prior


def existing_web(m,cfg,doc,expected):
    """Pin the running independent service, not the new Builder candidate."""
    rows=enrollment.out(enrollment.D+['ps','-a','--filter','name=^/'+web.SERVICE+'$','--format','{{.ID}}']).decode().splitlines()
    worker=web.original_worker(worker_identity(doc))
    coordinated=[x for x in worker['Config']['Env'] if x.startswith('ZOEBUILD_HOSTED_RENEWAL_COORDINATED=')]
    if not rows:
        need(not replacement_policy(cfg) and coordinated!=['ZOEBUILD_HOSTED_RENEWAL_COORDINATED=1'],'RENEWAL_RETAINED_SERVICE_MISSING');return None
    need(settings(cfg) is not None and bool(expected) and len(rows)==1 and coordinated==['ZOEBUILD_HOSTED_RENEWAL_COORDINATED=1'],'RENEWAL_RETAINED_WEB_SCOPE')
    row=enrollment.inspect('container',web.SERVICE);identity=web.identity(row)
    ref=row['Config']['Image'];need(re.fullmatch(enrollment.REF,ref),'RENEWAL_RETAINED_IMAGE_REFERENCE')
    image=enrollment.inspect('image',ref);revision=image['Config']['Labels']['org.opencontainers.image.revision']
    env=enrollment.env_from_worker(worker,m['PLATFORM_SYSTEM_ID'])
    db=(cfg.get('runtime_policy') or {}).get('database_rollout')
    if db is not None:
        a.database_rollout_policy(db);projects=db['databaseCoverage']['projects']
        coverage=owner.route_coverage(expected,database_projects=projects)
        need(ref==db['renewalImage'] and revision==db['renewalRevision'] and identity==db['serviceIdentity'] and
             len(expected)==db['routes'] and coverage==db['routeCoverage'],'RENEWAL_DATABASE_WEB_BASELINE_DRIFT')
    else:coverage=owner.route_coverage(expected)
    mode=env.get('ZOEBUILD_CUSTOM_DOMAINS_ENABLED','0');need(mode=='0' or paired_policy(cfg),'RENEWAL_PAIRED_POLICY_REQUIRED')
    if db is not None:need(mode=='1' and not refresh_policy(cfg),'RENEWAL_DATABASE_WEB_RETAINED_REQUIRED')
    if refresh_policy(cfg):need(mode==('1' if paired_policy(cfg) else '0'),'RENEWAL_REFRESH_DOMAIN_MODE')
    if replacement_policy(cfg) and mode=='0':canonical_routes(expected)
    probe_scope={'database_count':len(projects),'database_coverage':db['databaseCoverage']['sha256']} if db is not None else {}
    proof=retained_probe_retry(ref,revision,env,identity,len(expected),coverage,**probe_scope)
    owner.web_proof(proof,'active',expected,identity,**({'database_projects':projects,'database_coverage':db['databaseCoverage']['sha256']} if db is not None else {}));web.original_worker(worker_identity(doc))
    receipt={'image':ref,'revision':revision,'container':identity,'key_sha256':sha(public_key().encode())}
    if replacement_policy(cfg):receipt['domain_mode']='paired' if mode=='1' else 'canonical'
    return receipt


def retained_web_preparation(m,cfg,doc,expected):
    proof=existing_web(m,cfg,doc,expected)
    mode=replacement_mode(cfg,proof)
    need(not billing_upgrade(cfg) or mode=='paired-refresh','RENEWAL_BILLING_REFRESH_REQUIRED')
    if mode=='paired-upgrade':enrollment.paired_candidate_contracts(proof['image'],proof['revision'],cfg['app'],cfg['release'])
    elif mode=='redirect-refresh':
        env=enrollment.env_from_worker(web.original_worker(worker_identity(doc)),m['PLATFORM_SYSTEM_ID'])
        before,after=redirect_preflight(proof,cfg,env,m['PLATFORM_SYSTEM_ID'])
        return {'renewal_retained_web':proof,'renewal_redirect_acl_preflight':{'before_sha256':sha(canonical(before)),'after_sha256':sha(canonical(after)),'production_mutated':False}}
    elif mode in ('canonical-refresh','paired-refresh'):
        if mode=='canonical-refresh':canonical_routes(expected)
        env=enrollment.env_from_worker(web.original_worker(worker_identity(doc)),m['PLATFORM_SYSTEM_ID'])
        refresh_preflight(proof,cfg,env,expected,m['PLATFORM_SYSTEM_ID'])
    return {'renewal_retained_web':proof} if proof is not None else {}


def redirect_preflight(prior,cfg,env,cluster,timeout=45):
    plan=redirect_transition(cfg)
    need(plan is not None and env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_REDIRECT_PREFLIGHT_SCOPE')
    before,after=enrollment.domain_redirect_candidate_contracts(prior['image'],prior['revision'],cfg['app'],cfg['release'])
    need(sha(canonical(before))==plan['before_sha256'] and sha(canonical(after))==plan['after_sha256'],'RENEWAL_REDIRECT_CONTRACT_PIN')
    enrollment.load_password(enrollment.read_private(enrollment.ROOT/'application.env'),env)
    enrollment.psql(enrollment.domain_redirect_acl_sql(before,after,cluster),timeout=timeout)
    return before,after


def refresh_contract(prior,cfg):
    paired=paired_policy(cfg)
    need(prior.get('domain_mode')==refresh_domain_mode(cfg),'RENEWAL_REFRESH_DOMAIN_MODE')
    options={'domain_redirects':True} if cfg['runtime_policy']['hosted_renewal'].get('retained_redirect_controller_pins') else {}
    before=enrollment.image_contract(prior['image'],prior['revision'],paired,**options)
    after=enrollment.image_contract(cfg['app'],cfg['release'],paired,**options)
    if billing_upgrade(cfg):
        need(paired and refresh_policy(cfg),'RENEWAL_BILLING_REFRESH_SCOPE')
        enrollment.billing_contract_delta(before,after);return before,after
    need(before==after,'RENEWAL_REFRESH_CONTRACT_DRIFT')
    return after

def refresh_preflight(prior,cfg,env,expected,cluster,timeout=45):
    if cfg['runtime_policy']['hosted_renewal'].get('retained_redirect_controller_pins'):
        need(env.get('ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED')=='1' and paired_policy(cfg) and
             not billing_upgrade(cfg),'RENEWAL_REFRESH_REDIRECT_MODE')
    contracts=refresh_contract(prior,cfg)
    if billing_upgrade(cfg):
        need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_BILLING_PAIRED_MODE')
        enrollment.load_password(enrollment.read_private(enrollment.ROOT/'application.env'),env)
        enrollment.psql(enrollment.billing_acl_sql(*contracts,cluster),timeout=timeout)
        return contracts
    if timeout==45:refresh_projection(cfg,env,expected)
    else:refresh_projection(cfg,env,expected,timeout)
    return None

def refresh_projection(cfg,env,expected,timeout=45):
    paired=paired_policy(cfg)
    need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']==('1' if paired else '0'),'RENEWAL_REFRESH_DOMAIN_MODE')
    if not paired:canonical_routes(expected)
    # Do not relax exact route coverage. Any alias, redirect, branding,
    # deployment or entitlement change must be reconciled before replacement.
    path=enrollment.ROOT/'application.env';raw=enrollment.read_private(path)
    enrollment.load_password(raw,env)
    lines=enrollment.out(enrollment.isolated_candidate_command()+['--network','zoeskoul_db_private','--env-file',str(path),cfg['app'],'scripts/zoebuild-generation-worker.cjs','--hosted-grants-check'],timeout=timeout).decode()
    enrollment.projection(lines,len(expected),owner.route_coverage(expected))
    need(enrollment.read_private(path)==raw,'RENEWAL_REFRESH_CREDENTIAL_DRIFT')


def check_retained_web_receipt(value):
    need(isinstance(value,dict) and set(value) in ({'image','revision','container','key_sha256'},{'image','revision','container','key_sha256','domain_mode'}) and re.fullmatch(enrollment.REF,value['image']) and re.fullmatch('[a-f0-9]{40}',value['revision']) and re.fullmatch('[a-f0-9]{64}',value['key_sha256']),'RENEWAL_RETAINED_WEB_RECEIPT')
    if 'domain_mode' in value:need(value['domain_mode'] in ('canonical','paired'),'RENEWAL_RETAINED_WEB_DOMAIN_MODE')
    owner.web_proof({'schema':1,'container':value['container'],'mode':'standby','routes':None,'coverage_sha256':None},'standby')
    return value


def worker_protocol(m,identity,expected_owner='worker',timeout=7):
    need(expected_owner in ('worker','independent') and 0<timeout<=7,'RENEWAL_WORKER_PROTOCOL_SCOPE')
    row=web.original_worker(identity)
    # Use the original worker's existing pinned general control key, not a
    # root SSH credential or a new arbitrary command from the remote host.
    args=['/usr/bin/ssh','-T','-F','/dev/null','-i','/run/secrets/zoebuild_hosting_control_key','-o','IdentitiesOnly=yes','-o','IdentityAgent=none','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile=/run/secrets/zoebuild_hosting_known_hosts','-o','GlobalKnownHostsFile=/dev/null','-o','ClearAllForwardings=yes','-o','ConnectTimeout=3','zoebuild-publish@'+m['HOSTS']['infra'][0],'renewal-owner-status renewal-service']
    observed=json.loads(enrollment.out(enrollment.D+['exec','--user','node',row['Id'],*args],timeout=timeout))
    need(observed=={'protocol':1,'owner':expected_owner},'RENEWAL_WORKER_PROTOCOL');return True

def start_standby(d,m,cfg,doc,record,deadline,paired_transition=False,paired_refresh=False,redirect_refresh=False):
    ref=cfg['app'];revision=cfg['release'];identity=worker_identity(doc);web.original_worker(identity)
    profile=HERE/PROFILE;need(sha(profile.read_bytes())==settings(cfg)['compose_sha256'],'RENEWAL_COMPOSE_PIN')
    enrollment.safe_directory(enrollment.ROOT);expected=enrollment.env_from_worker(web.original_worker(identity),m['PLATFORM_SYSTEM_ID'])
    if paired_transition:
        need(paired_policy(cfg) and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_PAIRED_STANDBY_SCOPE');expected={**expected,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
    elif redirect_refresh:
        need(redirect_transition(cfg) is not None and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_REDIRECT_STANDBY_SCOPE');expected={**expected,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
    elif paired_refresh:
        need(refresh_policy(cfg) and paired_policy(cfg) and expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_PAIRED_REFRESH_STANDBY_SCOPE')
    else:need(expected['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_INITIAL_CANONICAL_ONLY')
    enrollment.load_password(enrollment.read_private(enrollment.ROOT/'application.env'),expected);public_key()
    # Never silently adopt an unrelated or previously started service. The
    # release journal owns the only initial start; unknown outcomes halt.
    raw=enrollment.out(enrollment.D+['ps','-a','--filter','name=^/'+web.SERVICE+'$','--format','{{.ID}}']).strip();need(not raw,'RENEWAL_STANDBY_ALREADY_EXISTS')
    record('renewal-standby-start-intent',{'image':ref});env={'PATH':'/usr/bin:/bin','HOME':'/root','ZOEBUILD_RENEWAL_IMAGE':ref,'COMPOSE_IGNORE_ORPHANS':'true'}
    args=enrollment.D+['compose','--project-name','zoebuild-web','--project-directory',str(d),'--env-file','/dev/null','-f',str(profile),'--profile','hosted-renewal','up','-d','--no-deps','--no-build','--pull','never','--no-recreate','zoebuild-hosted-renewal']
    result=subprocess.run(args,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=min(45,max(.001,deadline-time.monotonic())))
    need(result.returncode==0,'RENEWAL_STANDBY_START_FAILED')
    while time.monotonic()<deadline:
        try:
            value=web.probe(m['PLATFORM_SYSTEM_ID'],ref,revision,identity,'standby',timeout=min(3,max(.001,deadline-time.monotonic())),paired_transition=paired_transition,**({'redirect_transition':True} if redirect_refresh else {}));record('renewal-standby-proved',{'container':value['container']});return value
        except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):time.sleep(.25)
    raise RuntimeError('RENEWAL_STANDBY_HEALTH_TIMEOUT')

def replace_paired_standby(d,m,cfg,doc,prior,expected,assert_fenced,record,deadline):
    return replace_retained_standby(d,m,cfg,doc,prior,expected,assert_fenced,record,deadline,'paired-upgrade')

def replace_retained_standby(d,m,cfg,doc,prior,expected,assert_fenced,record,deadline,mode):
    """Replace the restricted service only while the original worker renews.

    The surrounding release owns both host locks and a closed public fence.
    Stop cleanly before changing the exact ACL. No credential rotation or
    new service/role. Unknown commits and stops halt without retry.
    """
    need(mode in REPLACEMENT_MODES and replacement_mode(cfg,prior)==mode,'RENEWAL_PAIRED_REPLACEMENT_SCOPE')
    if mode not in ('paired-refresh','redirect-refresh'):canonical_routes(expected)
    paired=mode=='paired-upgrade';redirect=mode=='redirect-refresh';prefix='renewal-paired-' if paired else 'renewal-redirect-' if redirect else 'renewal-refresh-'
    identity=worker_identity(doc);ref=cfg['app'];revision=cfg['release'];cluster=m['PLATFORM_SYSTEM_ID']
    def remaining(maximum):
        left=deadline-time.monotonic();need(left>0,'RENEWAL_PAIRED_REPLACEMENT_DEADLINE');return min(maximum,left)
    def guard():
        remaining(1);assert_fenced();web.original_worker(identity);need(sha(public_key().encode())==prior['key_sha256'],'RENEWAL_RETAINED_KEY_DRIFT');worker_protocol(m,identity,timeout=remaining(7))
    guard()
    if paired:
        before,after=enrollment.paired_candidate_contracts(prior['image'],prior['revision'],ref,revision)
        sql=enrollment.paired_upgrade_sql(before,after,cluster)
    old_env=enrollment.env_from_worker(web.original_worker(identity),cluster);need(old_env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']==('1' if mode in ('paired-refresh','redirect-refresh') else '0'),'RENEWAL_PAIRED_ORIGINAL_MODE')
    path=enrollment.ROOT/'application.env';enrollment.safe_directory(enrollment.ROOT);raw=enrollment.read_private(path)
    if paired:
        new_env={**old_env,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'};new_raw=enrollment.env_bytes(new_env,enrollment.load_password(raw,old_env))
    elif redirect:
        contracts=redirect_preflight(prior,cfg,old_env,cluster,remaining(45));guard();record(prefix+'acl-preflight-proved',{})
    else:
        contracts=refresh_preflight(prior,cfg,old_env,expected,cluster,remaining(45));guard()
        record(prefix+('acl-preflight-proved' if billing_upgrade(cfg) else 'projection-preflight-proved'),{})
    # Wait for the previous independent supervisor to acknowledge its own
    # drain. A marker alone does not prove the old writer has stopped.
    while True:
        try:
            proof=web.probe(cluster,prior['image'],prior['revision'],identity,'standby',expected_container=prior['container'],timeout=remaining(3));owner.web_proof(proof,'standby',container=prior['container']);break
        except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):remaining(1);time.sleep(.1)
    guard();row=enrollment.inspect('container',web.SERVICE,timeout=remaining(5));image=enrollment.inspect('image',prior['image'],timeout=remaining(5))
    need(web.verify(row,image,prior['image'],prior['revision'],web.protected_environment(old_env),prior['container'])==prior['container'],'RENEWAL_PAIRED_PREDECESSOR_DRIFT')
    cid=row['Id'];record(prefix+'stop-intent',{'container':prior['container']})
    enrollment.out(enrollment.D+['update','--restart=no',cid],timeout=remaining(10))
    enrollment.out(enrollment.D+['stop','--time','25',cid],timeout=remaining(35))
    stopped=enrollment.inspect('container',cid,timeout=remaining(5));state=stopped['State']
    need(web.identity(stopped)==prior['container'] and not state['Running'] and state['Status']=='exited' and state['ExitCode']==0 and not state.get('OOMKilled') and stopped['HostConfig']['RestartPolicy']['Name'] in ('','no'),'RENEWAL_PAIRED_PREDECESSOR_STOP_UNCONFIRMED')
    guard();record(prefix+'predecessor-stopped',{'container':prior['container']})
    if paired:
        # Irreversible boundary: persist intent BEFORE the SQL dispatch. The
        # exact transactional ACL checks prohibit any unexpected grants.
        record('renewal-paired-acl-intent',{'before_sha256':sha(canonical(before)),'after_sha256':sha(canonical(after))})
        enrollment.psql(sql,timeout=remaining(45));guard();record('renewal-paired-acl-committed',{})
        peer.atomic_bytes(path,new_raw,mode=0o600,uid=0,gid=0,expected=sha(raw))
        need(enrollment.read_private(path)==new_raw,'RENEWAL_PAIRED_ENV_WRITE_DRIFT');del raw,new_raw
        record('renewal-paired-environment-installed',{'domain_mode':'paired'})
        # Prove actual restricted-role login and canonical coverage with the
        # candidate image before removing the old stopped service or starting it.
        lines=enrollment.out(enrollment.isolated_candidate_command()+['--network','zoeskoul_db_private','--env-file',str(path),ref,'scripts/zoebuild-generation-worker.cjs','--hosted-grants-check'],timeout=remaining(45)).decode()
        enrollment.projection(lines,len(expected),owner.route_coverage(expected));guard();record('renewal-paired-projection-proved',{})
    elif redirect:
        need(enrollment.read_private(path)==raw,'RENEWAL_REDIRECT_CREDENTIAL_DRIFT');del raw
        enrollment.install_redirect_acl_environment(*contracts,cluster,old_env,ref,revision,len(expected),owner.route_coverage(expected),prior['container'],guard,record,timeout=remaining(45));guard()
    else:
        need(enrollment.read_private(path)==raw,'RENEWAL_REFRESH_CREDENTIAL_DRIFT');del raw
        if billing_upgrade(cfg):
            need(contracts is not None,'RENEWAL_BILLING_CONTRACTS_MISSING')
            before,after=contracts
            sql=enrollment.billing_acl_sql(before,after,cluster,commit=True)
            record('renewal-refresh-billing-acl-intent',{'before_sha256':sha(canonical(before)),'after_sha256':sha(canonical(after))})
            enrollment.psql(sql,timeout=remaining(45));guard();record('renewal-refresh-billing-acl-committed',{})
        refresh_projection(cfg,old_env,expected,remaining(45));guard();record(prefix+'projection-proved',{})
    stopped=enrollment.inspect('container',cid,timeout=remaining(5));need(web.identity(stopped)==prior['container'] and not stopped['State']['Running'] and stopped['State']['Status']=='exited','RENEWAL_PAIRED_PREDECESSOR_DRIFT')
    record(prefix+'remove-intent',{'id':cid});enrollment.out(enrollment.D+['rm',cid],timeout=remaining(10));guard()
    value=start_standby(d,m,cfg,doc,record,deadline,paired_transition=paired,paired_refresh=mode=='paired-refresh',**({'redirect_refresh':True} if redirect else {}));guard()
    record(prefix+'standby-proved',{'container':value['container']});return value


def web_handoff(d,m,cfg,s,doc,expected,assert_fenced,record,preflight=False):
    """Called by the detached Web routine after editor/Runner fencing."""
    # A schema-only migration apply never replaces a host or touches retained
    # published runtimes, so it is authorized even with a database-backed
    # customer application; the coordinated replacement still requires
    # retain_published_runtimes (mirrors routine_approval).
    need(not (cfg.get('runtime_policy') or {}).get('database_rollout') or (cfg.get('runtime_policy') or {}).get('retain_published_runtimes') is True or bool(cfg.get('migration_plan')) or a.v154_database_activation_scope(cfg),'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED')
    trace=diagnostics(d,'preflight' if preflight else 'handoff')
    trace('handoff-initial-proof-begin')
    try:
        identity=worker_identity(doc);nonce=secrets.token_hex(32);public=public_key();prior=doc['evidence'].get('renewal_retained_web');mode=replacement_mode(cfg,prior) or ('retained' if prior else 'initial')
        need(not billing_upgrade(cfg) or mode=='paired-refresh','RENEWAL_BILLING_REFRESH_REQUIRED')
        if replacement_policy(cfg):need(prior is not None and prior.get('domain_mode') in ('canonical','paired'),'RENEWAL_PAIRED_PREPARED_SCOPE')
        if refresh_policy(cfg):need(prior.get('domain_mode')==refresh_domain_mode(cfg),'RENEWAL_REFRESH_DOMAIN_MODE')
        if prior:
            check_retained_web_receipt(prior);need(prior['key_sha256']==sha(public.encode()),'RENEWAL_RETAINED_WEB_DRIFT')
            retained_web_review(d,m,cfg,doc,expected,trace)
        if mode=='redirect-refresh':
            env=enrollment.env_from_worker(web.original_worker(identity),m['PLATFORM_SYSTEM_ID']);redirect_preflight(prior,cfg,env,m['PLATFORM_SYSTEM_ID'])
        if mode=='paired-refresh':
            # Preflight again before the owner changes, not just after the
            # original restricted service has been stopped.
            env=enrollment.env_from_worker(web.original_worker(identity),m['PLATFORM_SYSTEM_ID'])
            refresh_preflight(prior,cfg,env,expected,m['PLATFORM_SYSTEM_ID'])
        need(not preflight or mode in REPLACEMENT_MODES,'RENEWAL_PREFLIGHT_MODE')
        coverage,db_scope=retained_coverage(cfg,expected)
        need(not db_scope or mode=='retained' and not preflight,'RENEWAL_DATABASE_RETAINED_WEB_REQUIRED')
        request=initial_request(s,nonce,public,coverage,len(expected),mode,preflight)
    except Exception as exc:
        trace('handoff-initial-proof-failed',exc);raise
    trace('handoff-initial-proof-passed')
    standby=None;replacement_started=False
    def handle(action,data,deadline):
        nonlocal standby,replacement_started
        if preflight:need(action in ('fenced','worker','active') or action=='worker-protocol' and data=={'owner':'independent'},'RENEWAL_PREFLIGHT_CALLBACK_SCOPE')
        if action=='fenced':need(data is None,'RENEWAL_CALLBACK_DATA');assert_fenced();return True
        if action=='worker':need(data is None,'RENEWAL_CALLBACK_DATA');web.original_worker(identity);return True
        if mode in REPLACEMENT_MODES:
            if action=='worker-protocol':
                need(data in ({'owner':'worker'},{'owner':'independent'}),'RENEWAL_PAIRED_PROTOCOL_SCOPE')
                return worker_protocol(m,identity,data['owner'],min(7,max(.001,deadline-time.monotonic())))
            if action=='paired-standby':
                need(data is None and standby is None and not replacement_started,'RENEWAL_PAIRED_STANDBY_REPLAY')
                replacement_started=True
                standby=replace_retained_standby(d,m,cfg,doc,prior,expected,assert_fenced,record,deadline,mode);return standby
            need(action=='active' and data=={'routes':len(expected),'coverage':owner.route_coverage(expected)},'RENEWAL_PAIRED_CALLBACK_SCOPE')
            if standby is None:
                need(not replacement_started,'RENEWAL_PAIRED_PREDECESSOR_NO_LONGER_PROVABLE')
                env=enrollment.env_from_worker(web.original_worker(identity),m['PLATFORM_SYSTEM_ID'])
                while time.monotonic()<deadline:
                    try:return web.retained_probe(prior['image'],prior['revision'],env,prior['container'],len(expected),data['coverage'],timeout=min(2,max(.001,deadline-time.monotonic())))
                    except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):time.sleep(.1)
                raise RuntimeError('RENEWAL_PAIRED_PREDECESSOR_ACK_TIMEOUT')
            while time.monotonic()<deadline:
                try:return web.probe(m['PLATFORM_SYSTEM_ID'],cfg['app'],cfg['release'],identity,'active',expected_container=standby['container'],routes=data['routes'],coverage=data['coverage'],timeout=min(2,max(.001,deadline-time.monotonic())),paired_transition=mode=='paired-upgrade',**({'redirect_transition':True} if mode=='redirect-refresh' else {}))
                except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):time.sleep(.1)
            raise RuntimeError('RENEWAL_PAIRED_ACTIVE_ACK_TIMEOUT')
        if mode=='retained':
            need(action=='active' and data==retained_active_request(cfg,expected),'RENEWAL_RETAINED_CALLBACK_SCOPE')
            env=enrollment.env_from_worker(web.original_worker(identity),m['PLATFORM_SYSTEM_ID'])
            proof=retained_probe_retry(prior['image'],prior['revision'],env,prior['container'],len(expected),data['coverage'],deadline,**db_scope)
            if db_scope:retained_active_proof(cfg,expected,proof,prior['container'])
            return proof
        if action=='worker-protocol':need(data is None,'RENEWAL_CALLBACK_DATA');return worker_protocol(m,identity)
        if action=='standby':
            need(data is None,'RENEWAL_CALLBACK_DATA')
            if standby is None:standby=start_standby(d,m,cfg,doc,record,deadline)
            return web.probe(m['PLATFORM_SYSTEM_ID'],cfg['app'],cfg['release'],identity,'standby',expected_container=standby['container'])
        need(action=='active' and data=={'routes':len(expected),'coverage':owner.route_coverage(expected)} and standby is not None,'RENEWAL_CALLBACK_ACTIVE_SCOPE')
        while time.monotonic()<deadline:
            try:return web.probe(m['PLATFORM_SYSTEM_ID'],cfg['app'],cfg['release'],identity,'active',expected_container=standby['container'],routes=data['routes'],coverage=data['coverage'],timeout=min(2,max(.001,deadline-time.monotonic())))
            except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):time.sleep(.1)
        raise RuntimeError('RENEWAL_ACTIVE_ACK_TIMEOUT')
    assert_fenced();web.original_worker(identity)
    if not preflight:record('renewal-handoff-requested',{'coverage':request['coverage']})
    cmd=peer.transport_command(s,lambda scope,role,create=False:(d/'coordinator-peer',m))
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0)
    try:
        ch=Channel(proc.stdout.fileno(),proc.stdin.fileno(),time.monotonic()+(1800 if controller_transition(cfg) and not preflight else 300));ch.send(request,10);value=client(ch,nonce,handle,trace)
        proc.stdin.close();need(proc.wait(timeout=5)==0,'RENEWAL_PEER_EXIT')
        if preflight:
            need(value=={'preflight':'passed','coverage':request['coverage'],'container':prior['container']},'RENEWAL_PREFLIGHT_RESULT')
            assert_fenced();web.original_worker(identity);trace('preflight-passed');return value
        selected=prior if mode=='retained' else standby
        need(selected is not None and value=={'owner':'independent','coverage':request['coverage'],'container':selected['container'],'gateway_replaced':controller_transition(cfg)},'RENEWAL_HANDOFF_RESULT')
        assert_fenced();web.original_worker(identity)
        if mode=='retained':need(existing_web(m,cfg,doc,expected)==prior,'RENEWAL_RETAINED_WEB_DRIFT')
        else:web.probe(m['PLATFORM_SYSTEM_ID'],cfg['app'],cfg['release'],identity,'active',expected_container=standby['container'],routes=len(expected),coverage=request['coverage'],paired_transition=mode=='paired-upgrade',**({'redirect_transition':True} if mode=='redirect-refresh' else {}))
        record('renewal-handoff-proved',value);return value
    except Exception as exc:
        trace('peer-failed',exc);raise
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:proc.wait(timeout=5)
            except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=5)

def retained_web_guard(m,cfg,doc,expected,handoff,*,return_proof=False):
    # Capture only nonsecret configuration while the original worker is
    # still alive. The returned proof is valid after that worker is stopped.
    coverage,db_scope=retained_coverage(cfg,expected);count=len(expected)
    need(set(handoff)=={'owner','coverage','container','gateway_replaced'} and handoff['owner']=='independent' and handoff['coverage']==coverage and handoff['gateway_replaced'] is controller_transition(cfg),'RENEWAL_RETAINED_WEB_HANDOFF')
    identity=worker_identity(doc);original=web.original_worker(identity)
    env=enrollment.env_from_worker(original,m['PLATFORM_SYSTEM_ID']);container=dict(handoff['container'])
    prior=doc.get('evidence',{}).get('renewal_retained_web')
    upgrade=replacement_mode(cfg,prior)
    if prior:
        check_retained_web_receipt(prior)
        need((prior['container']!=container if upgrade else prior['container']==container),'RENEWAL_RETAINED_WEB_HANDOFF')
    if upgrade=='paired-upgrade':
        need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_PAIRED_ORIGINAL_MODE');env={**env,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
    if upgrade=='redirect-refresh':
        need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_REDIRECT_ORIGINAL_MODE');env={**env,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
    ref,revision=(prior['image'],prior['revision']) if prior and not upgrade else (cfg['app'],cfg['release'])
    if db_scope:
        db=cfg['runtime_policy']['database_rollout']
        need(prior is not None and not upgrade and (ref,revision,container)==(db['renewalImage'],db['renewalRevision'],db['serviceIdentity']),'RENEWAL_DATABASE_WEB_BASELINE_DRIFT')
    def check():
        # A cycle may be in progress near its expiry; tolerate only a bounded
        # retry, never a generic healthy result or different container.
        deadline=time.monotonic()+6
        while True:
            try:
                if prior:need(sha(public_key().encode())==prior['key_sha256'],'RENEWAL_RETAINED_KEY_DRIFT')
                proof=web.retained_probe(ref,revision,env,container,count,coverage,timeout=min(3,max(.001,deadline-time.monotonic())),**db_scope)
                if db_scope:retained_active_proof(cfg,expected,proof,container)
                else:need(proof=={'schema':1,'container':container,'mode':'active','routes':count,'coverage_sha256':coverage},'RENEWAL_RETAINED_WEB_PROOF')
                return proof if return_proof else True
            except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):
                if time.monotonic()>=deadline:raise RuntimeError('RENEWAL_RETAINED_WEB_COVERAGE_LOST') from None
                time.sleep(.1)
    check();return check

def retained_web_recovery_guard(m,cfg,doc,expected,handoff,*,return_proof=False):
    """Rebuild the retained proof after the original worker was fenced.

    The normal handoff deliberately captures this environment in memory
    before shutdown. A durable forward recovery instead derives the same
    nonsecret values from the exact stopped original container in the bound
    plan, then proves the already-running independent service and coverage.
    """
    coverage,db_scope=retained_coverage(cfg,expected);count=len(expected)
    need(set(handoff)=={'owner','coverage','container','gateway_replaced'} and handoff['owner']=='independent' and handoff['coverage']==coverage and handoff['gateway_replaced'] is controller_transition(cfg),'RENEWAL_RETAINED_WEB_HANDOFF')
    identity=worker_identity(doc);original=enrollment.inspect('container',enrollment.WORKER)
    need(web.identity(original)==identity,'RENEWAL_WEB_ORIGINAL_WORKER_DRIFT')
    env=enrollment.env_from_retained_worker(original,m['PLATFORM_SYSTEM_ID']);container=dict(handoff['container'])
    prior=doc.get('evidence',{}).get('renewal_retained_web')
    upgrade=replacement_mode(cfg,prior)
    if prior:
        check_retained_web_receipt(prior)
        need((prior['container']!=container if upgrade else prior['container']==container),'RENEWAL_RETAINED_WEB_HANDOFF')
    if upgrade=='paired-upgrade':
        need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='0','RENEWAL_PAIRED_ORIGINAL_MODE');env={**env,'ZOEBUILD_CUSTOM_DOMAINS_ENABLED':'1'}
    if upgrade=='redirect-refresh':
        need(env['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1','RENEWAL_REDIRECT_ORIGINAL_MODE');env={**env,'ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED':'1'}
    ref,revision=(prior['image'],prior['revision']) if prior and not upgrade else (cfg['app'],cfg['release'])
    if db_scope:
        db=cfg['runtime_policy']['database_rollout']
        need(prior is not None and not upgrade and (ref,revision,container)==(db['renewalImage'],db['renewalRevision'],db['serviceIdentity']),'RENEWAL_DATABASE_WEB_BASELINE_DRIFT')
    def check():
        deadline=time.monotonic()+6
        while True:
            try:
                if prior:need(sha(public_key().encode())==prior['key_sha256'],'RENEWAL_RETAINED_KEY_DRIFT')
                proof=web.retained_probe(ref,revision,env,container,count,coverage,timeout=min(3,max(.001,deadline-time.monotonic())),**db_scope)
                if db_scope:retained_active_proof(cfg,expected,proof,container)
                else:need(proof=={'schema':1,'container':container,'mode':'active','routes':count,'coverage_sha256':coverage},'RENEWAL_RETAINED_WEB_PROOF')
                return proof if return_proof else True
            except (RuntimeError,subprocess.SubprocessError,ValueError,KeyError):
                if time.monotonic()>=deadline:raise RuntimeError('RENEWAL_RETAINED_WEB_COVERAGE_LOST') from None
                time.sleep(.1)
    check();return check


def database_runtime_request(scope,nonce,phase):
    need(phase in ('replace','open','resume-replace') and isinstance(nonce,str) and re.fullmatch('[a-f0-9]{64}',nonce),'RENEWAL_RUNTIME_PEER_SCOPE')
    return {'operation':'routine-database-runtime','scope':scope,'nonce':nonce,'phase':phase}


def validate_database_runtime_request(value,scope):
    need(isinstance(value,dict) and set(value)=={'operation','scope','nonce','phase'} and
         value==database_runtime_request(scope,value['nonce'],value['phase']),'RENEWAL_RUNTIME_PEER_SCOPE')


def database_runtime_scope(cfg,expected):
    db=(cfg.get('runtime_policy') or {}).get('database_rollout')
    need(db is not None and v154_transition(cfg) and not (cfg.get('runtime_policy') or {}).get('retain_published_runtimes') and not cfg.get('migration_plan'),'RENEWAL_RUNTIME_DATABASE_SCOPE')
    return retained_active_request(cfg,expected)


def database_runtime_web_handle(m,cfg,doc,expected,handoff,assert_fenced,*,fresh_probe=None):
    """Only two read-only callbacks; reconstruct the proof from the stopped
    original worker, not from a prior success flag or a peer-supplied identity.
    The Web coordinator owns its deployment lock and local public fence.
    """
    request=database_runtime_scope(cfg,expected)
    need(callable(assert_fenced),'RENEWAL_RUNTIME_PEER_SCOPE')
    assert_fenced()
    # A live transaction captures the original worker configuration before
    # stopping it. Its name may already refer to the replacement by open.
    # A restarted transaction must reconstruct from the exact stopped original.
    need(fresh_probe is None or callable(fresh_probe),'RENEWAL_RUNTIME_CALLBACK_SCOPE')
    probe=fresh_probe if fresh_probe is not None else retained_web_recovery_guard(m,cfg,doc,expected,handoff,return_proof=True)
    def handle(action,data,deadline):
        need(time.monotonic()<deadline,'RENEWAL_PEER_DEADLINE')
        assert_fenced()
        if action=='fenced':
            need(data is None,'RENEWAL_RUNTIME_CALLBACK_SCOPE');return True
        need(action=='active' and data==request,'RENEWAL_RUNTIME_CALLBACK_SCOPE')
        proof=probe();retained_active_proof(cfg,expected,proof,handoff['container'])
        assert_fenced();need(time.monotonic()<deadline,'RENEWAL_PEER_DEADLINE')
        return proof
    return handle


def database_runtime_web_phase(d,m,cfg,scope,doc,expected,handoff,phase,assert_fenced,record,*,fresh_probe=None):
    """Use the existing release-bound forced-command SSH identity. No reverse
    credential or command forwarding. Loss of the connection withholds the
    Infra worker's next mutation acknowledgement.
    """
    handle=database_runtime_web_handle(m,cfg,doc,expected,handoff,assert_fenced,fresh_probe=fresh_probe)
    nonce=secrets.token_hex(32);request=database_runtime_request(scope,nonce,phase)
    cmd=peer.transport_command(scope,lambda scope,role,create=False:(d/'coordinator-peer',m))
    assert_fenced();record('infra-phase-submit',{'phase':phase})
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0)
    try:
        ch=Channel(proc.stdout.fileno(),proc.stdin.fileno(),time.monotonic()+3590)
        ch.send(request,10);value=client(ch,nonce,handle,idle_timeout=360)
        proc.stdin.close();need(proc.wait(timeout=5)==0,'RENEWAL_PEER_EXIT')
        need(value=={'phase':phase,'status':{'replace':'ready','resume-replace':'ready','open':'opened'}[phase]},'RENEWAL_RUNTIME_PEER_RESULT')
        assert_fenced();record('infra-phase-verified',{'phase':phase})
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:proc.wait(timeout=5)
            except subprocess.TimeoutExpired:proc.kill();proc.wait(timeout=5)


def database_runtime_server_probe(server,cfg,expected):
    request=database_runtime_scope(cfg,expected)
    def probe(routes,coverage,database_count,database_coverage):
        need({'routes':routes,'coverage':coverage,'database_count':database_count,'database_coverage':database_coverage}==request,'RENEWAL_RUNTIME_CALLBACK_SCOPE')
        need(server.ask('fenced',timeout=20) is True,'RENEWAL_RUNTIME_WEB_FENCE')
        proof=server.ask('active',request,timeout=20)
        retained_active_proof(cfg,expected,proof)
        return proof
    return probe

def paired_readiness(c,m,cfg,expected,q,server,fenced,worker,trace=lambda *args:None):
    active_routes=expected['active'];policy=settings(cfg)
    if q['mode'] not in ('paired-refresh','redirect-refresh'):canonical_routes(active_routes)
    need(retained_gateway_pins(policy) is not None and expected['controller']==str(retained_gateway_control(policy)),'RENEWAL_PAIRED_GATEWAY_NOT_RETAINED')
    trace('paired-infra-retention');existing_infra(c,m,cfg,expected,q['public_key'])
    proof=server.ask('active',{'routes':q['count'],'coverage':q['coverage']},timeout=10)
    old_container=owner.web_proof(proof,'active',active_routes)
    need(server.ask('worker-protocol',{'owner':'independent'}) is True,'RENEWAL_PAIRED_WORKER_STANDBY')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_RETAINED_UID')
    # After the redirect transition the predecessor entrypoint is revoked.
    code=retained_gateway_control(policy) if policy.get('retained_redirect_controller_pins') else candidate_control(policy)
    fenced();worker();return p,code,old_container


def infra_preflight(m,cfg,doc,q,server,assert_ready,trace=lambda *args:None):
    expected=doc['evidence']['retained_hosting'];mode=infra_mode(cfg,doc,q)
    need(mode in REPLACEMENT_MODES,'RENEWAL_PREFLIGHT_MODE');validate_request(q,q['scope'],expected['active'],mode,True)
    def ready():assert_ready();need(server.ask('fenced') is True,'RENEWAL_PREFLIGHT_WEB_READY')
    def worker():need(server.ask('worker') is True,'RENEWAL_ORIGINAL_WORKER')
    ready();worker();p,code,old=paired_readiness(__import__('checks'),m,cfg,expected,q,server,ready,worker,trace)
    # Read-only proof that a usable short grant window can be obtained.
    # No owner switch, no ACL/credential writes, no container lifecycle.
    trace('paired-fresh-grant')
    with owner.fresh_existing_window(p,code,expected['active'],b'independent\n',lambda:(ready(),worker())) as (check,expiry):
        check();need(expiry>owner.milliseconds()+6500,'RENEWAL_PAIRED_SWITCH_BUDGET')
    ready();worker();server.finish({'preflight':'passed','coverage':q['coverage'],'container':old})


def redirect_bundle(cfg,expected):
    plan=redirect_transition(cfg);policy=settings(cfg)
    need(plan is not None,'RENEWAL_REDIRECT_BUNDLE_SCOPE')
    selected=gateway.redirect_successor_pins(expected,policy['compatibility']['candidate'],plan['controller_pins'])
    bundle=HERE/'redirect-hosting.tar.gz'
    hosting.bundle_files(bundle,{'BUNDLE_SHA':plan['bundle_sha256']},{'controller_pins':plan['controller_pins'],'new_controller':str(selected)})
    return bundle,selected


def redirect_control_selected(c,m,cfg,expected,receipt,public=None,owner_mode=b'independent\n'):
    policy=settings(cfg);rpc=rpc_transition(cfg);v154=v154_transition(cfg)
    prior=P(expected['controller']) if v154 else retained_gateway_control(policy) if rpc else candidate_control(policy)
    need(set(receipt)=={'schema','before','after','gateway','legacy_grants_preserved','prior_control_revoked','customer_containers_replaced'} and receipt['schema']==1 and receipt['before']==expected and receipt['legacy_grants_preserved'] is True and receipt['prior_control_revoked'] is True and receipt['customer_containers_replaced'] is False,'RENEWAL_REDIRECT_RECEIPT_SCOPE')
    if v154:_,selected=v154_bundle(cfg,expected)
    elif rpc:selected,_,_=gateway.rpc_successor_files(expected)
    else:_,selected=redirect_bundle(cfg,expected)
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_REDIRECT_PUBLISHER')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';hosting.safe_file(auth,(0,p.pw_uid));raw=auth.read_bytes()
    before=hosting.rewrite_control_keys(raw,str(selected),str(prior))
    need(sha(before)==expected['configSha256'][str(auth)] and owner.marker()==owner_mode,'RENEWAL_REDIRECT_KEYS_OR_OWNER_DRIFT')
    if public is not None:
        control.renewal_key(public)
        need(raw.decode().splitlines().count(f'restrict,command="/usr/bin/python3 -B {selected}/{control.CONTROL} --ssh-renewal" {public}')==1,'RENEWAL_REDIRECT_KEY_MISMATCH')
    prior_pins=expected['controllerPins'] if v154 else a.RPC_TRANSPORT_PRIOR_PINS if rpc else policy['compatibility']['candidate']
    need(hosting.old_controller_pins(prior)==prior_pins and hosting.safe_file(prior/control.CONTROL,(0,)).st_mode&0o777==0o600 and hosting.safe_file(selected/control.CONTROL,(0,)).st_mode&0o777==0o644,'RENEWAL_REDIRECT_CONTROL_MODE')
    if v154:
        need(hosting.old_controller_pins(selected)==v154['controller_pins'],'RENEWAL_V154_CONTROL_DRIFT')
        verify_retired_rpc_controls(v154['controller_pins'])
    need(not os.path.lexists(gateway.TEMP_UNIT),'RENEWAL_REDIRECT_TEMP_UNIT')
    return p,selected,auth,raw


def redirect_selected(c,m,cfg,expected,receipt,public=None,owner_mode=b'independent\n'):
    p,selected,auth,raw=redirect_control_selected(c,m,cfg,expected,receipt,public,owner_mode)
    v154=v154_transition(cfg)
    plan=v154 or ({'controller_pins':a.RPC_TRANSPORT_NEXT_PINS} if rpc_transition(cfg) else redirect_transition(cfg))
    scope={'database_coverage':gateway.static_reuse_scope(expected,v154['controller_pins'],cfg['runtime_policy']['database_rollout'])} if v154 else {}
    observed=hosting.retained_platform_snapshot(c,m,verify=True,**scope)
    gateway.stable(expected,observed,sha(raw),receipt['gateway']['candidate_unit_sha256'],plan['controller_pins'],selected)
    need(observed==receipt['after'] and not os.path.lexists(gateway.TEMP_UNIT),'RENEWAL_REDIRECT_SNAPSHOT_DRIFT')
    gateway.same(c,receipt['gateway']['process']);gateway.probe(c,receipt['gateway']['process'],[receipt['gateway']['process']],m['HOSTING_DOMAIN'])
    control.fresh_grants(p,selected,expected['active'],min_remaining=1000,timeout=6,**scope)
    need(owner.marker()==owner_mode and auth.read_bytes()==raw,'RENEWAL_REDIRECT_PROOF_DRIFT')
    return observed


def redirect_static_selected(c,m,cfg,original,receipt,plan,policy_sha256):
    # The hosted-runtime switch deliberately replaces the serving process
    # and static containers. Keep the gateway closure and keys pinned;
    # authorize only the separately reviewed static receipt/container delta.
    p,selected,auth,raw=redirect_control_selected(c,m,cfg,original,receipt)
    v154=v154_transition(cfg)
    scope={}
    if v154:
        coverage=gateway.static_reuse_scope(original,v154['controller_pins'],cfg['runtime_policy']['database_rollout'])
        need(plan['version']==2 and plan.get('databaseCoverage')==coverage,'RENEWAL_V154_STATIC_DATABASE_SCOPE')
        scope={'database_coverage':coverage}
    previous=receipt['after'];observed=hosting.retained_platform_snapshot(c,m,verify=True,**scope)
    hosting.validate_static_selected_snapshot(plan,previous,observed,policy_sha256=policy_sha256)
    control.fresh_grants(p,selected,original['active'],min_remaining=1000,timeout=6,**scope)
    need(owner.marker()==b'independent\n' and auth.read_bytes()==raw,'RENEWAL_REDIRECT_STATIC_DRIFT')
    return observed


def infra_handoff(d,m,cfg,doc,q,server,assert_fenced,record,save):
    """Actual controller + owner transitions under the existing Infra lock."""
    # A schema-only migration apply never replaces a host or touches retained
    # published runtimes; the coordinated replacement still requires
    # retain_published_runtimes (mirrors routine_approval).
    need(not (cfg.get('runtime_policy') or {}).get('database_rollout') or (cfg.get('runtime_policy') or {}).get('retain_published_runtimes') is True or bool(cfg.get('migration_plan')) or a.v154_database_activation_scope(cfg),'ROUTINE_DATABASE_ACTIVATION_RECOVERY_REQUIRED')
    expected=doc['evidence']['retained_hosting'];mode=infra_mode(cfg,doc,q);validate_request(q,q['scope'],expected['active'],mode,cfg=cfg);policy=settings(cfg)
    need(policy is not None,'RENEWAL_HANDOFF_POLICY_REQUIRED')
    def fenced():assert_fenced();need(server.ask('fenced') is True,'RENEWAL_WEB_FENCE')
    def worker():need(server.ask('worker') is True,'RENEWAL_ORIGINAL_WORKER')
    fenced();worker()
    if mode in REPLACEMENT_MODES:
        c=__import__('checks');active_routes=expected['active']
        p,code,old_container=paired_readiness(c,m,cfg,expected,q,server,fenced,worker)
        def guarded():fenced();worker()
        redirect=mode=='redirect-refresh';redirect_receipt=None
        if redirect:
            need('redirect_gateway_preflight' in doc['evidence'],'RENEWAL_REDIRECT_GATEWAY_REVIEW_REQUIRED')
            bundle,selected=redirect_bundle(cfg,expected);plan=redirect_transition(cfg)
            redirect_receipt=gateway.switch_redirect_protocol(c,m,expected,code,policy['compatibility']['candidate'],plan['controller_pins'],bundle,plan['bundle_sha256'],d,guarded,record)
            code=selected
            redirect_selected(c,m,cfg,expected,redirect_receipt,q['public_key']);guarded()
        def selected_proof(owner_mode=b'independent\n'):
            if redirect:return redirect_selected(c,m,cfg,expected,redirect_receipt,q['public_key'],owner_mode)
            return existing_infra(c,m,cfg,expected,q['public_key'],owner_mode=owner_mode)
        def worker_selected(deadline):
            need(server.ask('worker-protocol',{'owner':'worker'},timeout=min(3,max(.001,deadline-time.monotonic()))) is True,'RENEWAL_PAIRED_WORKER_ACK')
        def old_selected(deadline):
            value=server.ask('active',{'routes':q['count'],'coverage':q['coverage']},timeout=max(.001,deadline-time.monotonic()));owner.web_proof(value,'active',active_routes,old_container)
        owner.switch_existing_owner(p,code,active_routes,b'independent\n',b'worker\n',guarded,worker_selected,record,prove_restored=old_selected)
        selected_proof(b'worker\n')
        # The worker now demonstrably renews. The only mutating callback
        # replaces the existing restricted service on Web under its lock.
        standby=server.ask('paired-standby',timeout=120);new_container=owner.web_proof(standby,'standby')
        need(new_container!=old_container,'RENEWAL_PAIRED_SERVICE_NOT_REPLACED')
        selected_proof(b'worker\n')
        def independent_selected(deadline):
            value=server.ask('active',{'routes':q['count'],'coverage':q['coverage']},timeout=max(.001,deadline-time.monotonic()));owner.web_proof(value,'active',active_routes,new_container)
        guarded();owner.switch_existing_owner(p,code,active_routes,b'worker\n',b'independent\n',guarded,independent_selected,record,prove_restored=worker_selected)
        selected_proof();guarded()
        evidence={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(expected))}
        if redirect:evidence['redirect_gateway']=redirect_receipt
        save(evidence);record('renewal-paired-owner-transition-proved',{'coverage':q['coverage'],'container':new_container})
        server.finish({'owner':'independent','coverage':q['coverage'],'container':new_container,'gateway_replaced':redirect});return evidence
    if mode=='retained':
        c=__import__('checks');existing_infra(c,m,cfg,expected,q['public_key'])
        proof=server.ask('active',retained_active_request(cfg,expected['active']),timeout=10);container=retained_active_proof(cfg,expected['active'],proof)
        fenced();existing_infra(c,m,cfg,expected,q['public_key'])
        evidence={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(expected))}
        rpc=rpc_transition(cfg);v154=v154_transition(cfg)
        if v154:
            need(not rpc,'RENEWAL_V154_RETAINED_SCOPE')
            def guarded():fenced();worker()
            evidence['redirect_gateway']=v154_handoff(c,m,cfg,doc,server,guarded,record,container,q['public_key'],d)
        elif rpc:
            need('rpc_gateway_preflight' in doc['evidence'],'RPC_TRANSPORT_GATEWAY_REVIEW_REQUIRED')
            _,_,manifest=gateway.rpc_successor_files(expected)
            def guarded():fenced();worker()
            evidence['redirect_gateway']=gateway.switch_redirect_protocol(c,m,expected,P(expected['controller']),a.RPC_TRANSPORT_PRIOR_PINS,a.RPC_TRANSPORT_NEXT_PINS,None,manifest,d,guarded,record,rpc_transport=True)
            redirect_selected(c,m,cfg,expected,evidence['redirect_gateway'],q['public_key']);guarded()
        save(evidence);record('renewal-existing-owner-proved',{'coverage':q['coverage']})
        server.finish({'owner':'independent','coverage':q['coverage'],'container':container,'gateway_replaced':bool(rpc or v154)});return evidence
    bundle=HERE/'hosting.tar.gz'
    plan=control.prepare(__import__('checks'),m,expected,bundle,policy['bundle_sha256'],q['public_key'],policy['compatibility'])
    # The control transaction journals each write. Do not replay an uncertain
    # mutation. Worker stays running until the final active proof is returned.
    c=__import__('checks');receipt=control.apply(c,m,plan,bundle,policy['compatibility'],d,fenced,lambda:need(server.ask('worker-protocol') is True,'RENEWAL_WORKER_PROTOCOL'),record)
    save({'plan':plan,'control':receipt,'phase':'control-enrolled'})
    def standby():return server.ask('standby',timeout=75)
    def active(deadline):return server.ask('active',{'routes':q['count'],'coverage':q['coverage']},timeout=max(.001,deadline-time.monotonic()))
    try:
        result=owner.transfer(c,m,plan,receipt,d,fenced,worker,standby,active,record)
    except Exception:
        # Bounded explicit compensation only while the exact original worker
        # and fence can still be proved. A disconnected/unknown peer cannot
        # authorize another mutation. Both Web processes remain alive.
        work=d/'renewal-owner-transition'/'journal.json'
        if work.is_file() and engine.read(work).get('phase')=='recovery-required':
            try:owner.restore(c,m,plan,receipt,d,fenced,worker,record);save({'plan':plan,'control':receipt,'phase':'worker-restored'})
            except Exception:record('renewal-owner-compensation-unconfirmed')
        raise
    evidence={'plan':plan,'control':receipt,'owner':result,'phase':'independent-proved'};save(evidence)
    final={'owner':'independent','coverage':q['coverage'],'container':result['standby_container'],'gateway_replaced':False};server.finish(final)
    return evidence

def gateway_transition_required(doc):return 'gateway_transition_preflight' in doc.get('evidence',{})

def gateway_auth_sha(expected):
    keys=[v for k,v in expected['configSha256'].items() if k.endswith('/authorized_keys')];need(len(keys)==1,'GATEWAY_AUTH_SCOPE');return keys[0]

def upgrade_gateway(c,m,doc,handoff,run_dir,assert_fenced,record):
    need(gateway_transition_required(doc) and 'gateway' not in handoff,'GATEWAY_RELEASE_SCOPE')
    retained_proof(c,m,doc,handoff)
    policy=settings(doc['release']);expected=doc['evidence']['retained_hosting'];new=candidate_control(policy);pins=policy['compatibility']['candidate']
    auth_sha=gateway_auth_sha(expected) if handoff.get('retained_existing') else handoff['plan']['new_auth_sha256']
    receipt=gateway.switch(c,m,expected,new,pins,auth_sha,run_dir,assert_fenced,record)
    value={**handoff,'gateway':receipt};retained_proof(c,m,doc,value);return value


def retained_proof(c,m,doc,handoff):
    # Never accept a generic 'healthy' flag. Match the original customer
    # identity, exact key and gateway delta and a fresh grant cycle.
    need(handoff['phase']=='independent-proved' and handoff['owner']['owner']=='independent' and owner.marker()==b'independent\n','RENEWAL_RETAINED_OWNER')
    expected=doc['evidence']['retained_hosting'];base={k:v for k,v in handoff.items() if k not in ('gateway','redirect_gateway')}
    if controller_transition(doc['release']):
        need(doc['evidence'].get('renewal_retained_infra') is True and base=={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(expected))} and 'redirect_gateway' in handoff and 'gateway' not in handoff,'RENEWAL_REDIRECT_HANDOFF_SCOPE')
        redirect_selected(c,m,doc['release'],expected,handoff['redirect_gateway']);return
    need('redirect_gateway' not in handoff,'RENEWAL_REDIRECT_HANDOFF_UNREVIEWED')
    if handoff.get('retained_existing') is True:
        need(doc['evidence'].get('renewal_retained_infra') is True and base=={'phase':'independent-proved','retained_existing':True,'owner':{'owner':'independent'},'snapshot_sha256':sha(canonical(expected))},'RENEWAL_RETAINED_EXISTING_SCOPE')
        if 'gateway' not in handoff:existing_infra(c,m,doc['release'],expected);return
        auth_sha=gateway_auth_sha(expected)
    else:
        plan=handoff['plan'];receipt=handoff['control'];need(plan['expected']==expected,'RENEWAL_RETAINED_SCOPE');auth_sha=plan['new_auth_sha256']
        if 'gateway' not in handoff:
            observed=hosting.retained_platform_snapshot(c,m,additional_control=P(plan['new_controller']))
            control.retained_equal(expected,observed,P(plan['authorized_keys']),auth_sha);need(observed==receipt['retained'],'RENEWAL_RETAINED_DRIFT')
    p,_=a.rootless(c,'zoebuild-publish')
    if 'gateway' in handoff:
        need(gateway_transition_required(doc),'GATEWAY_RECEIPT_UNREVIEWED')
        policy=settings(doc['release']);current=candidate_control(policy)
        receipt=handoff['gateway']
        if 'recovery_gateway_sha256' in receipt:
            # Only a separately authenticated recovery package may select this
            # exact gateway-only delta. Never trust a journal-provided path.
            pin=globals().get('RECOVERY_GATEWAY_SHA256')
            need(pin is not None and receipt['recovery_gateway_sha256']==pin and not handoff.get('retained_existing') and plan['new_controller']==str(current) and plan['controller_pins']==policy['compatibility']['candidate'] and receipt['before']==handoff['control']['retained'],'RENEWAL_RECOVERED_GATEWAY_AUTHORITY')
            pins={**policy['compatibility']['candidate'],'controller/production_gateway.py':pin}
            need(set(receipt)=={'schema','before','after','process','candidate_unit_sha256','customer_containers_replaced','recovery_gateway_sha256'},'RENEWAL_RECOVERED_GATEWAY_RECEIPT')
            selected=controller_path(pins)
            observed=gateway.proof(c,m,expected,receipt,pins,selected,auth_sha,renewal_control=current)
            existing_infra(c,m,doc['release'],observed,reviewed_gateway=pins)
        else:
            observed=gateway.proof(c,m,expected,receipt,policy['compatibility']['candidate'],current,auth_sha)
            existing_infra(c,m,doc['release'],observed)
    else:control.fresh_grants(p,P(expected['controller']),expected['active'],min_remaining=1000,timeout=6)

def reconcile_platform_redirect_policy(value,receipt):
    """Derive a separate policy only after the journaled occupied switch.
    No live access or receipt mutation. Preparation still proves the live pair.
    """
    import release_prepare
    policy=release_prepare.application_policy(value)
    prior=policy['hosted_renewal'].get('retained_redirect_controller_pins')
    need(prior in (a.RPC_TRANSPORT_PRIOR_PINS,a.V154_CONTROLLER_PINS,a.OCCUPIED_NEXT,
                   a.ARTIFACT_HOTFIX_NEXT,a.OCCUPIED_PLATFORM_REDIRECT),
         'PLATFORM_REDIRECT_POLICY_PREDECESSOR')
    need(receipt['schema']==1 and receipt['legacy_grants_preserved'] is True and
         receipt['prior_control_revoked'] is True and receipt['customer_containers_replaced'] is False,
         'PLATFORM_REDIRECT_SWITCH_RECEIPT')
    before,after=receipt['before'],receipt['after']
    selected=gateway.occupied_successor(before,a.OCCUPIED_PLATFORM_REDIRECT)
    listener=receipt['gateway']
    need(listener['schema']==1 and listener['customer_containers_replaced'] is False and
         listener['before']==before,'PLATFORM_REDIRECT_LISTENER_RECEIPT')
    keys=[k for k in before['configSha256'] if k.endswith('/authorized_keys')]
    need(len(keys)==1,'PLATFORM_REDIRECT_KEYS')
    gateway.stable(before,listener['after'],before['configSha256'][keys[0]],
                   listener['candidate_unit_sha256'],a.OCCUPIED_PLATFORM_REDIRECT,selected)
    gateway.stable(before,after,after['configSha256'][keys[0]],
                   listener['candidate_unit_sha256'],a.OCCUPIED_PLATFORM_REDIRECT,selected)
    need(after['configSha256'][keys[0]]!=before['configSha256'][keys[0]],'PLATFORM_REDIRECT_KEY_ROTATION')
    policy['hosted_renewal']['retained_redirect_controller_pins']=a.OCCUPIED_PLATFORM_REDIRECT.copy()
    return a.runtime_policy(policy)


def refresh_runtime_policy(value,pins,retain_ingress=False,retain_shared_web=False,preview_budget=None,billing_acl_upgrade=False):
    prior=value.get('hosted_renewal')
    paired=value.get('custom_domains') is True
    expected={**pins,'retained_gateway_sha256':a.RECOVERED_GATEWAY_SHA256,**({'paired_domains':True} if paired else {})}
    if isinstance(prior,dict) and 'retained_redirect_controller_pins' in prior:
        a.renewal_handoff_policy(prior)
        need(paired and not billing_acl_upgrade,'RENEWAL_REFRESH_REDIRECT_MODE')
        expected['retained_redirect_controller_pins']=prior['retained_redirect_controller_pins']
    need(type(value.get('custom_domains')) is bool and prior==expected,'RENEWAL_REFRESH_RETAINED_POLICY_PIN')
    need(type(billing_acl_upgrade) is bool and (not billing_acl_upgrade or paired),'RENEWAL_BILLING_REFRESH_POLICY_SCOPE')
    value={**value,'hosted_renewal':{**prior,'refresh_service':True,**({'billing_acl_upgrade':True} if billing_acl_upgrade else {})}}
    need(not retain_shared_web or retain_ingress,'RENEWAL_REFRESH_SHARED_WEB_SCOPE')
    if retain_ingress:
        if retain_shared_web:value.pop('shared_web',None)
        need('shared_web' not in value,'RENEWAL_REFRESH_RETAIN_SHARED_WEB_REQUIRED')
        image=value.pop('ingress_signer_image',None)
        if image is not None:
            need('retained_ingress_signer_image' not in value,'RENEWAL_REFRESH_INGRESS_PIN')
            value['retained_ingress_signer_image']=image
    if preview_budget is not None:
        need(retain_ingress and isinstance(preview_budget,dict) and set(preview_budget)=={'preview_budget'},'RENEWAL_REFRESH_PREVIEW_BUDGET_SCOPE')
        value['preview_budget']=a.preview_budget_policy(preview_budget['preview_budget'])
    return a.runtime_policy(value)

if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser();p.add_argument('--policy',required=True);p.add_argument('--compatibility');p.add_argument('--bundle',required=True);p.add_argument('--output',required=True);modes=p.add_mutually_exclusive_group();modes.add_argument('--paired-retained',action='store_true');modes.add_argument('--refresh-retained',action='store_true');p.add_argument('--retain-ingress',action='store_true');p.add_argument('--retain-shared-web',action='store_true');p.add_argument('--preview-budget-fragment');p.add_argument('--billing-acl-upgrade',action='store_true');p.add_argument('--platform-redirect-receipt');n=p.parse_args()
    need(n.refresh_retained or (n.compatibility and not n.retain_ingress and not n.retain_shared_web and not n.preview_budget_fragment and not n.billing_acl_upgrade),'RENEWAL_REFRESH_OPTION_SCOPE')
    value=json.loads(P(n.policy).read_text());review=json.loads(P(n.compatibility).read_text()) if n.compatibility else value.get('hosted_renewal',{}).get('compatibility');pins={'bundle_sha256':sha(P(n.bundle).read_bytes()),'compose_sha256':sha(source_profile()),'compatibility':review}
    if n.platform_redirect_receipt:
        need(n.refresh_retained and not any((n.retain_ingress,n.retain_shared_web,n.preview_budget_fragment,n.billing_acl_upgrade,n.compatibility)),
             'PLATFORM_REDIRECT_REFRESH_SCOPE')
        value=reconcile_platform_redirect_policy(value,json.loads(P(n.platform_redirect_receipt).read_text()))
    if n.refresh_retained:
        value=refresh_runtime_policy(value,pins,n.retain_ingress,n.retain_shared_web,json.loads(P(n.preview_budget_fragment).read_text()) if n.preview_budget_fragment else None,n.billing_acl_upgrade)
        hosting.bundle_files(P(n.bundle),{'BUNDLE_SHA':pins['bundle_sha256']},{'controller_pins':review['candidate'],'new_controller':str(candidate_control(pins))})
    elif n.paired_retained:
        prior=value.get('hosted_renewal');need(value.get('custom_domains') is False and prior=={**pins,'retained_gateway_sha256':a.RECOVERED_GATEWAY_SHA256},'RENEWAL_PAIRED_RETAINED_POLICY_PIN')
        value['hosted_renewal']={**prior,'paired_domains':True};value['custom_domains']=True
    else:
        # Initial handoff only serves canonical routes.
        need(value.get('custom_domains') is False,'RENEWAL_GATEWAY_CUTOVER_REQUIRED_BEFORE_CUSTOM_DOMAINS');value['hosted_renewal']=pins
    a.runtime_policy(value);raw=canonical(value)+b'\n';a.reviewed_policy_size(value,len(raw))
    with P(n.output).open('xb') as f:f.write(raw)
    print('HOSTED_RENEWAL_POLICY=PASS CUSTOM_DOMAINS_REQUESTED='+('YES' if value.get('custom_domains') else 'NO')+' ACTIVATION_AUTHORIZED=NO')
