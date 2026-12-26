"""Occupied hosting control-only enrollment primitive.

Called by a future durable two-host handoff transaction, not a public CLI.
The original gateway and customer containers are retained. This phase never
changes the owner or enables custom domains. Both old and new canonical grant
parsers must be verified against the precise reviewed predecessor beforehand.
"""
import base64, hashlib, json, os, pathlib, re, stat, struct, subprocess, time
import activation as a
import hosting_upgrade as h
import deploy as engine

P=pathlib.Path
OWNER=P('/etc/zoebuild-hosting/renewal-owner')
CONTROL='production_hosted_control.py'
COMPATIBLE_FILES=frozenset('controller/'+n for n in ('production_gateway.py',CONTROL,'production_route_grants.py','publication_http.py'))

def need(ok,code):
    if not ok:raise RuntimeError(code)
def sha(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()

def renewal_key(raw):
    need(isinstance(raw,str) and re.fullmatch(r'ssh-ed25519 [A-Za-z0-9+/]+={0,2} zoebuild-hosted-renewal',raw),'RENEWAL_CONTROL_PUBLIC_KEY_FORMAT')
    token=raw.split()[1];blob=base64.b64decode(token,validate=True)
    need(len(blob)==51 and blob[:19]==struct.pack('>I',11)+b'ssh-ed25519'+struct.pack('>I',32) and base64.b64encode(blob).decode()==token,'RENEWAL_CONTROL_PUBLIC_KEY_BLOB')
    return token

def initial_key_rewrite(original,old,new):
    # Also used before maintenance, when the new renewal key is not yet sent
    # to Infra. Validate the exact existing one-key forced-command scope.
    rewritten=h.rewrite_control_keys(original,old,new)
    entries=[x for x in rewritten.decode().splitlines() if x.strip() and not x.lstrip().startswith('#')]
    need(len(entries)==1 and '--ssh-renewal"' not in entries[0],'RENEWAL_CONTROL_EXISTING_KEY_SCOPE')
    need(h.rewrite_control_keys(rewritten,new,old)==original,'RENEWAL_CONTROL_KEY_ROUNDTRIP')
    return rewritten


def candidate_keys(original,old,new,public):
    token=renewal_key(public)
    rewritten=initial_key_rewrite(original,old,new)
    need(token not in rewritten.decode().split(),'RENEWAL_CONTROL_EXISTING_KEY_SCOPE')
    line=f'restrict,command="/usr/bin/python3 -B {new}/{CONTROL} --ssh-renewal" {public}\n'.encode()
    result=rewritten+(b'\n' if not rewritten.endswith(b'\n') else b'')+line
    # Prove both resulting keys have exactly the canonical forced-command scope.
    h.rewrite_control_keys(result,new,old)
    return result

def owner_is_worker():
    try:fd=os.open(OWNER,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    except FileNotFoundError:return True
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());return stat.S_ISREG(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o644 and s.st_nlink==1 and f.read(13)==b'worker\n'

def retained_equal(expected,observed,auth,auth_sha):
    value={**expected,'configSha256':{**expected['configSha256'],str(auth):auth_sha}}
    need(value==observed,'RENEWAL_CONTROL_RETAINED_DRIFT')

ROUTE_IDENTITY_FIELDS=frozenset(('operationId','deploymentId','fence','sourceVersion','artifactHash','objectSha256','activatedAt','hostname'))
CUSTOM_IDENTITY_FIELDS=frozenset(('customHostnames','redirectCustomHostname'))
BRANDING_IDENTITY_FIELDS=frozenset(('showZoeBuildBranding',))
SEO_IDENTITY_FIELDS=frozenset(('socialImagePath',))
CUSTOM_HOST=re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\Z')


# Generated from hostedCustomDomainPair.ts by policy:sync.
MAX_CUSTOM_HOSTS=10
MAX_DOMAIN_REDIRECTS=MAX_CUSTOM_HOSTS+1

def route_identity_fields(identity):
    need(isinstance(identity,dict),'ROUTINE_RETAINED_IDENTITY_FORMAT')
    fields=set(identity)-{'domainRedirects'}
    need(fields in (ROUTE_IDENTITY_FIELDS,ROUTE_IDENTITY_FIELDS|CUSTOM_IDENTITY_FIELDS,ROUTE_IDENTITY_FIELDS|CUSTOM_IDENTITY_FIELDS|BRANDING_IDENTITY_FIELDS,ROUTE_IDENTITY_FIELDS|CUSTOM_IDENTITY_FIELDS|SEO_IDENTITY_FIELDS,ROUTE_IDENTITY_FIELDS|CUSTOM_IDENTITY_FIELDS|BRANDING_IDENTITY_FIELDS|SEO_IDENTITY_FIELDS),'ROUTINE_RETAINED_IDENTITY_FORMAT')
    branding='showZoeBuildBranding' in identity;seo='socialImagePath' in identity
    if seo:
        value=identity['socialImagePath'];need(isinstance(value,str) and len(value)<=512 and '..' not in value and re.fullmatch(r'/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:png|jpe?g|webp|gif)',value,re.I|re.ASCII),'RENEWAL_SOCIAL_IMAGE_PATH')
    if branding:need(type(identity['showZoeBuildBranding']) is bool,'RENEWAL_BRANDING_POLICY')
    independent='domainRedirects' in identity
    hosts=identity.get('customHostnames',[]);redirect=identity.get('redirectCustomHostname')
    if independent:
        need(isinstance(hosts,list) and all(isinstance(h,str) for h in hosts),'RENEWAL_CUSTOM_HOSTS')
        rules=identity['domainRedirects'];names={identity['hostname'],*hosts}
        need(redirect is None and isinstance(rules,list) and len(rules)<=MAX_DOMAIN_REDIRECTS and all(isinstance(r,list) and len(r)==3 and all(isinstance(v,str) for v in r) for r in rules),'RENEWAL_DOMAIN_REDIRECT_SHAPE')
        sources=[r[0] for r in rules]
        need(sources==sorted(set(sources)),'RENEWAL_DOMAIN_REDIRECT_ORDER')
        for source,target,kind in rules:
            need(source in names and target not in sources and (kind=='project' and target in names or kind=='external' and target not in names and len(target)<=253 and CUSTOM_HOST.fullmatch(target) and not any(target==s or target.endswith('.'+s) for s in ('zoebuild.site','zoeskoul.com','sites.zoebuild.test'))),'RENEWAL_DOMAIN_REDIRECT_SCOPE')
    def extended(base):return base+[['domain-redirects-v1',identity['domainRedirects']]] if independent else base
    if 'customHostnames' not in identity:return extended([])
    need(isinstance(hosts,list) and (0 if branding or seo or independent else 1)<=len(hosts)<=(MAX_CUSTOM_HOSTS if independent else 2) and all(isinstance(h,str) and len(h)<=253 and CUSTOM_HOST.fullmatch(h) and not any(x.startswith('xn--') for x in h.split('.')) and not any(h==suffix or h.endswith('.'+suffix) for suffix in ('zoebuild.site','zoeskoul.com','sites.zoebuild.test')) for h in hosts) and hosts==sorted(set(hosts)),'RENEWAL_CUSTOM_HOSTS')
    if len(hosts)==2 and not independent:
        a,b=hosts;need((a=='www.'+b and not b.startswith('www.')) or (b=='www.'+a and not a.startswith('www.')),'RENEWAL_CUSTOM_PAIR')
    need(redirect is None or len(hosts)==2 and redirect in hosts,'RENEWAL_CUSTOM_REDIRECT')
    if seo:return extended([hosts,redirect,identity.get('showZoeBuildBranding'),['seo-image-v1',identity['socialImagePath']]])
    return extended([hosts,redirect,identity['showZoeBuildBranding']] if branding else [hosts,redirect] if hosts else [])

DATABASE_COVERAGE_FIELDS=('projectId','operationId','sourceOperationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256','activationToken','resourceId','allocationId','database','clusterSystemId','ownerId','hostname')
def database_coverage(grants):
    # Input from canonical runtime-grant reader only; no credentials or times.
    need(isinstance(grants,list) and len(grants)<=16 and all(isinstance(g,dict) and g.get('phase')=='committed' and all(k in g and g[k] is not None for k in DATABASE_COVERAGE_FIELDS) for g in grants),'RENEWAL_DATABASE_COVERAGE_SCOPE')
    need(len({g['projectId'] for g in grants})==len(grants),'RENEWAL_DATABASE_COVERAGE_DUPLICATE')
    return sha(canonical([[g[k] for k in DATABASE_COVERAGE_FIELDS] for g in sorted(grants,key=lambda g:g['projectId'])]))

# Read the *actual* canonical route grant with the retained gateway's parser.
# No Docker operation, no writes, no lease extension, no credential output.
GRANT_READ=h.DORMANT_ADMISSION_READER+r'''import json,sys,time
sys.path.insert(0,sys.argv[1])
import production_runtime as r, production_route_grants as g, publication_state as state
from fenced_state import require
cfg,p=r.guard();expected=json.loads(sys.argv[2]);now=time.time_ns()//1000000
database_projects=json.loads(sys.argv[3]) if len(sys.argv)>=4 else []
review=json.loads(sys.argv[4]) if len(sys.argv)==5 else {}
require(not review or database_projects,'RENEWAL_DORMANT_DATABASE_PROOF_REQUIRED')
require(isinstance(database_projects,list) and database_projects==sorted(set(database_projects)) and set(database_projects)<=set(expected),'RENEWAL_CONTROL_DATABASE_SCOPE')
if database_projects:
 require(not set(expected)&set(review) and set(expected)|set(review)==set(cfg['projects']) and set(database_projects)=={k for k,e in cfg['projects'].items() if e['databaseRequired']},'RENEWAL_CONTROL_DATABASE_SCOPE')
 for project in sorted(review):
  entry=cfg['projects'][project];_,_,root=r.roots(p.pw_dir,project)
  reviewed_dormant(r,state,project,entry,root,state.read_runtime(root,project),review)
result={}
for project,identity in sorted(expected.items()):
 entry=cfg['projects'][project];require(entry['databaseRequired'] is (project in database_projects),'RENEWAL_CONTROL_DATABASE_SCOPE')
 _,_,root=r.roots(p.pw_dir,project);grant=g.read(root,entry)
 require(all(grant[k]==v for k,v in identity.items() if k not in ('customHostnames','redirectCustomHostname','showZoeBuildBranding','socialImagePath','domainRedirects')) and grant['projectId']==project and sorted(grant['customHostnames'])==identity.get('customHostnames',[]) and grant.get('redirectCustomHostname')==identity.get('redirectCustomHostname') and ('showZoeBuildBranding' in grant)==('showZoeBuildBranding' in identity) and grant.get('showZoeBuildBranding')==identity.get('showZoeBuildBranding') and ('socialImagePath' in grant)==('socialImagePath' in identity) and grant.get('socialImagePath')==identity.get('socialImagePath') and ('domainRedirects' in grant)==('domainRedirects' in identity) and grant.get('domainRedirects')==identity.get('domainRedirects'),'RENEWAL_CONTROL_GRANT_IDENTITY')
 result[project]={'issuedAtMs':grant['issuedAtMs'],'expiresAtMs':grant['expiresAtMs']}
print(json.dumps(result,separators=(',',':')))
'''

# Read-only DB counterpart. The caller must obtain the expected project set
# from the independently verified retained inventory, not from Web health.
# Existing maintenance gates still reject DB selections until coordinated use.
DATABASE_GRANT_READ=r'''import sys,json,hashlib
sys.path.insert(0,sys.argv[1])
import production_runtime as r,production_runtime_grants as g,production_route_grants as routes
from fenced_state import require
cfg,p=r.guard();expected=json.loads(sys.argv[2]);fields=json.loads(sys.argv[3]);rows=[];times={}
require(isinstance(expected,list) and 0<len(expected)<=16 and expected==sorted(set(expected)),'RENEWAL_DATABASE_PROJECT_SET')
require(set(expected)=={k for k,e in cfg['projects'].items() if e['databaseRequired']},'RENEWAL_DATABASE_PROJECT_DRIFT')
for project in expected:
 entry=cfg['projects'][project];_,_,root=r.roots(p.pw_dir,project);grant=g.read(root,entry);route=routes.read(root,entry)
 require(grant['phase']=='committed' and route['databaseRequired'] is True and grant['activationToken']==route['activatedAt'] and all(grant[k]==route[k] for k in ('projectId','ownerId','hostname','operationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256')),'RENEWAL_DATABASE_ROUTE_BINDING')
 require(g.source_binding(grant)==g.retained_binding(root,entry),'RENEWAL_DATABASE_RETAINED_BINDING')
 rows.append([grant[k] for k in fields]);times[project]={'issuedAtMs':grant['issuedAtMs'],'expiresAtMs':grant['expiresAtMs']}
print(json.dumps({'count':len(rows),'sha256':hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest(),'times':times},separators=(',',':')))
'''

def database_grant_proof(p,code,projects):
    need(isinstance(projects,list) and 0<len(projects)<=16 and all(isinstance(k,str) and re.fullmatch('[A-Za-z0-9_-]{4,128}',k) for k in projects) and projects==sorted(set(projects)),'RENEWAL_DATABASE_PROJECT_SET')
    args=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',DATABASE_GRANT_READ,str(code),json.dumps(projects,separators=(',',':')),json.dumps(DATABASE_COVERAGE_FIELDS)]
    raw=subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3)
    need(len(raw)<=16384,'RENEWAL_DATABASE_PROOF_SIZE');value=json.loads(raw)
    need(isinstance(value,dict) and set(value)=={'count','sha256','times'} and type(value['count']) is int and value['count']==len(projects) and isinstance(value['sha256'],str) and re.fullmatch('[a-f0-9]{64}',value['sha256']) and isinstance(value['times'],dict) and set(value['times'])==set(projects),'RENEWAL_DATABASE_PROOF_SHAPE')
    now=time.time_ns()//1000000
    need(all(isinstance(v,dict) and set(v)=={'issuedAtMs','expiresAtMs'} and type(v['issuedAtMs']) is int and type(v['expiresAtMs']) is int and v['expiresAtMs']-v['issuedAtMs']==10000 and v['expiresAtMs']>now+2000 for v in value['times'].values()),'RENEWAL_DATABASE_PROOF_WINDOW')
    return value

def grant_times(p,code,expected,*,database_projects=()):
    for identity in expected.values():route_identity_fields(identity)
    need(isinstance(database_projects,(tuple,list)) and all(isinstance(k,str) for k in database_projects) and list(database_projects)==sorted(set(database_projects)) and set(database_projects)<=set(expected),'RENEWAL_CONTROL_DATABASE_SCOPE')
    args=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',GRANT_READ,str(code),json.dumps(expected,separators=(',',':'))]
    reviewed=h.reviewed_dormant_scope()
    need(reviewed is None or database_projects,'RENEWAL_DORMANT_DATABASE_PROOF_REQUIRED')
    if database_projects:args.append(json.dumps(list(database_projects),separators=(',',':')))
    if reviewed is not None:args.append(json.dumps(reviewed,separators=(',',':')))
    raw=subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=3)
    value=json.loads(raw);need(set(value)==set(expected),'RENEWAL_CONTROL_GRANT_SET')
    need(all(set(v)=={'issuedAtMs','expiresAtMs'} and type(v['issuedAtMs']) is int and type(v['expiresAtMs']) is int and v['expiresAtMs']-v['issuedAtMs']==10000 for v in value.values()),'RENEWAL_CONTROL_GRANT_TIME')
    return value

def database_rollout_grant_window(p,code,expected,coverage):
    """Check every public route plus exact DB allocation, without renewing.

    Only immutable scope is carried by the plan. Lease time is freshly read
    at every check; a retained old receipt or a Web coverage acknowledgement
    alone cannot satisfy this guard.
    """
    need(isinstance(coverage,dict) and set(coverage)=={'projects','sha256'} and
         isinstance(coverage['projects'],list) and isinstance(coverage['sha256'],str) and
         re.fullmatch('[a-f0-9]{64}',coverage['sha256']),'RENEWAL_ROLLOUT_DATABASE_SCOPE')
    projects=coverage['projects']
    routes=grant_times(p,code,expected,database_projects=projects)
    if projects:
        database=database_grant_proof(p,code,projects)
        need(database['count']==len(projects) and database['sha256']==coverage['sha256'] and set(database['times'])==set(projects),'RENEWAL_ROLLOUT_DATABASE_BINDING')
    else:
        need(coverage['sha256']==database_coverage([]),'RENEWAL_ROLLOUT_DATABASE_BINDING')
        database={'times':{}}
    now=time.time_ns()//1000000
    need(routes and all(type(t.get('issuedAtMs')) is int and type(t.get('expiresAtMs')) is int and
        t['issuedAtMs']<=now and t['expiresAtMs']-t['issuedAtMs']==10000 and t['expiresAtMs']>now+1000
        for t in [*routes.values(),*database['times'].values()]),'RENEWAL_ROLLOUT_GRANT_WINDOW')
    return {'routes':routes,'database':database['times']}


def fresh_grants(p,code,expected,after_ms=0,min_remaining=4000,timeout=12,*,database_coverage=None):
    deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        try:
            if database_coverage is None:
                value=grant_times(p,code,expected);times=list(value.values())
            else:
                # Reuse the canonical retained allocation and route binding
                # proof; both leases must have renewed after a key handoff.
                value=database_rollout_grant_window(p,code,expected,database_coverage)
                times=[*value['routes'].values(),*value['database'].values()]
            now=time.time_ns()//1000000
            if times and all(after_ms<v['issuedAtMs']<=now and v['expiresAtMs']>now+min_remaining for v in times):return value
        except (subprocess.SubprocessError,OSError,ValueError,RuntimeError):pass
        time.sleep(.15)
    raise RuntimeError('RENEWAL_CONTROL_FRESH_GRANT_TIMEOUT')

def old_processes_drained(uid,script,timeout=6):
    # After revocation the publisher cannot open the predecessor script.
    # Already-running interpreters are still capable of writing. Drain them
    # before permitting *any* future ownership transfer. Never kill them.
    needle=os.fsencode(str(script));deadline=time.monotonic()+timeout
    while time.monotonic()<deadline:
        active=False
        for p in P('/proc').iterdir():
            if not p.name.isdigit():continue
            try:
                if p.stat().st_uid!=uid:continue
                if any(needle in part for part in (p/'cmdline').read_bytes().split(b'\0')):active=True;break
            except (FileNotFoundError,ProcessLookupError):continue
        if not active:return
        time.sleep(.1)
    raise RuntimeError('RENEWAL_CONTROL_PREDECESSOR_INFLIGHT')

def mode_exact(path,before,after,pin):
    # Root-owned immutable predecessor source stays byte-for-byte retained.
    # Remove publisher read permission to revoke even a previously accepted
    # SSH forced command, then drain interpreters that already opened it.
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    try:
        s=os.fstat(fd);need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and stat.S_IMODE(s.st_mode)==before and s.st_size<=131072,'RENEWAL_CONTROL_PREDECESSOR_MODE')
        need(sha(os.read(fd,131073))==pin,'RENEWAL_CONTROL_PREDECESSOR_PIN')
        os.fchmod(fd,after);os.fsync(fd)
        need(stat.S_IMODE(os.fstat(fd).st_mode)==after,'RENEWAL_CONTROL_PREDECESSOR_REVOCATION')
    finally:os.close(fd)
    h.sync_dir(path.parent)

def prepare(c,m,expected,bundle,bundle_sha,public,review):
    """Read-only plan from a reviewed exact predecessor/candidate test receipt."""
    need(os.geteuid()==0 and owner_is_worker(),'RENEWAL_CONTROL_OWNER_SCOPE')
    need(isinstance(expected,dict) and 0<len(expected.get('active',{}))<=16 and not expected.get('empty'),'RENEWAL_CONTROL_OCCUPIED_SCOPE')
    need(h.retained_platform_snapshot(c,m,verify=True)==expected,'RENEWAL_CONTROL_PREPARED_DRIFT')
    p,_=a.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'RENEWAL_CONTROL_UID')
    old=P(expected['controller']);pins=expected['controllerPins'];need(h.old_controller_pins(old)==pins,'RENEWAL_CONTROL_PREDECESSOR_PINS')
    # bundle_files is the canonical immutable hosting package verifier.
    import tarfile
    h.safe_file(bundle,(0,));need(bundle.stat().st_size<=2097152 and sha(bundle.read_bytes())==bundle_sha,'RENEWAL_CONTROL_BUNDLE_PIN')
    with tarfile.open(bundle,'r:gz') as t:
        item=t.getmember('CONTROLLER.sha256');need(item.isfile() and item.size<4096,'RENEWAL_CONTROL_MANIFEST');manifest=t.extractfile(item).read()
    candidate={}
    for line in manifest.decode('ascii').splitlines():
        pin,name=line.split('  ');need(re.fullmatch('[a-f0-9]{64}',pin) and name not in candidate,'RENEWAL_CONTROL_MANIFEST');candidate[name]=pin
    new=P('/opt/zoebuild-hosting-'+sha(manifest)[:16]);need(old!=new and set(candidate)==set(pins),'RENEWAL_CONTROL_CLOSURE')
    changed={n for n in pins if pins[n]!=candidate[n]};need(COMPATIBLE_FILES==changed,'RENEWAL_CONTROL_UNREVIEWED_DELTA')
    details={'new_controller':str(new),'controller_pins':candidate}
    h.bundle_files(bundle,{**m,'BUNDLE_SHA':bundle_sha},details)
    # Review is a local test receipt, not live authorization. The orchestrator
    # must bind its digest to the durable handoff scope separately.
    need(review=={'schema':1,'predecessor':pins,'candidate':candidate,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True},'RENEWAL_CONTROL_COMPATIBILITY_REVIEW')
    auth=P(p.pw_dir)/'.ssh/authorized_keys';h.safe_file(auth,(0,p.pw_uid));original=auth.read_bytes()
    need(sha(original)==expected['configSha256'][str(auth)],'RENEWAL_CONTROL_KEY_DRIFT')
    replacement=candidate_keys(original,str(old),str(new),public)
    pred=h.safe_file(old/CONTROL,(0,));need(stat.S_IMODE(pred.st_mode)==0o644,'RENEWAL_CONTROL_PREDECESSOR_MODE')
    return {'schema':1,'expected':expected,'bundle_sha256':bundle_sha,'review_sha256':sha(canonical(review)),'new_controller':str(new),'controller_pins':candidate,'authorized_keys':str(auth),'old_auth_sha256':sha(original),'new_auth_sha256':sha(replacement),'public_key':public}

def apply(c,m,plan,bundle,review,run_dir,assert_fenced,assert_worker_protocol,record):
    """Coordinator-only subtransaction. Caller holds both deployment locks.

    Original owner must stay worker. The gateway unit/policy/customer runtime
    is never stopped or changed. Every mutation has a durable intent. A partial
    result is deliberately not an enrollment or transfer receipt.
    """
    assert_fenced();a.safe_root(run_dir,True)
    work=run_dir/'occupied-renewal-control';need(not os.path.lexists(work),'RENEWAL_CONTROL_PRIOR_ATTEMPT_RECONCILE')
    need(prepare(c,m,plan['expected'],bundle,plan['bundle_sha256'],plan['public_key'],review)==plan,'RENEWAL_CONTROL_PLAN_DRIFT')
    p,_=a.rootless(c,'zoebuild-publish');old=P(plan['expected']['controller']);new=P(plan['new_controller']);auth=P(plan['authorized_keys']);original=auth.read_bytes();replacement=candidate_keys(original,str(old),str(new),plan['public_key']);pin=plan['expected']['controllerPins']['controller/'+CONTROL]
    need(sha(original)==plan['old_auth_sha256'] and sha(replacement)==plan['new_auth_sha256'],'RENEWAL_CONTROL_KEY_DRIFT')
    work.mkdir(mode=0o700);h.sync_dir(run_dir)
    fd=os.open(work/'original-authorized-keys',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f:f.write(original);f.flush();os.fsync(f.fileno())
    engine.atomic(work/'plan.json',plan)
    def journal(phase):
        engine.atomic(work/'journal.json',{'schema':1,'phase':phase,'plan_sha256':sha(canonical(plan)),'owner':'worker','activation_authorized':False});record('occupied-control-'+phase,{})
    journal('install-intent');h.install_controller(new,h.bundle_files(bundle,{**m,'BUNDLE_SHA':plan['bundle_sha256']},plan));journal('installed')
    assert_fenced();need(owner_is_worker(),'RENEWAL_CONTROL_OWNER_CHANGED')
    fresh_grants(p,old,plan['expected']['active'],min_remaining=6500)
    need(h.retained_platform_snapshot(c,m)==plan['expected'],'RENEWAL_CONTROL_LIVE_DRIFT')
    journal('keys-intent');h.replace_exact(auth,original,replacement,(0,p.pw_uid));journal('keys-selected')
    # The Web-side caller must prove the existing worker key really reaches
    # the new owner-status RPC before the predecessor path is revoked.
    assert_worker_protocol();need(owner_is_worker(),'RENEWAL_CONTROL_OWNER_CHANGED');journal('worker-protocol-proved')
    # No stop/restart and no gateway changes. The original worker's next SSH
    # call uses the new forced command with the same original key and payload.
    journal('revoke-intent');mode_exact(old/CONTROL,0o644,0o600,pin);journal('predecessor-revoked')
    old_processes_drained(p.pw_uid,old/CONTROL);drained_at=time.time_ns()//1000000
    journal('predecessor-drained')
    fresh_grants(p,old,plan['expected']['active'],after_ms=drained_at)
    assert_fenced();need(owner_is_worker(),'RENEWAL_CONTROL_OWNER_CHANGED')
    observed=h.retained_platform_snapshot(c,m,verify=True,additional_control=new)
    retained_equal(plan['expected'],observed,auth,plan['new_auth_sha256'])
    journal('enrolled-worker-retained')
    return {'schema':1,'plan_sha256':sha(canonical(plan)),'retained':observed,'owner':'worker','gateway_replaced':False,'customer_containers_replaced':False,'activation_authorized':False}

# Failure after a write retains the journal and original bytes. The caller must
# restore the original control path only while the owner is still worker and
# a live publication fence is held. There is no auto-replay of unknown writes.
def rollback(c,m,plan,run_dir,assert_fenced,record):
    assert_fenced();a.safe_root(run_dir,True);work=run_dir/'occupied-renewal-control';a.safe_root(work,True)
    for name in ('plan.json','journal.json','original-authorized-keys'):a.safe_root(work/name)
    need(engine.read(work/'plan.json')==plan and owner_is_worker(),'RENEWAL_CONTROL_ROLLBACK_SCOPE')
    journal=engine.read(work/'journal.json');need(journal['plan_sha256']==sha(canonical(plan)) and journal['phase'] in ('keys-intent','keys-selected','worker-protocol-proved','revoke-intent','predecessor-revoked','predecessor-drained','enrolled-worker-retained','rollback-intent'),'RENEWAL_CONTROL_ROLLBACK_PHASE')
    p,_=a.rootless(c,'zoebuild-publish');old=P(plan['expected']['controller']);new=P(plan['new_controller']);auth=P(plan['authorized_keys']);original=(work/'original-authorized-keys').read_bytes();replacement=candidate_keys(original,str(old),str(new),plan['public_key']);pin=plan['expected']['controllerPins']['controller/'+CONTROL]
    need(sha(original)==plan['old_auth_sha256'] and sha(replacement)==plan['new_auth_sha256'],'RENEWAL_CONTROL_ROLLBACK_KEY_PIN')
    h.safe_file(auth,(0,p.pw_uid));current=auth.read_bytes();need(current in (original,replacement),'RENEWAL_CONTROL_ROLLBACK_KEY_DRIFT')
    retained_equal(plan['expected'],h.retained_platform_snapshot(c,m,additional_control=new),auth,sha(current))
    mode=stat.S_IMODE(h.safe_file(old/CONTROL,(0,)).st_mode);need(mode in (0o600,0o644),'RENEWAL_CONTROL_ROLLBACK_MODE')
    engine.atomic(work/'journal.json',{**journal,'phase':'rollback-intent'});record('occupied-control-rollback-intent',{})
    if mode==0o600:mode_exact(old/CONTROL,0o600,0o644,pin)
    if current==replacement:h.replace_exact(auth,replacement,original,(0,p.pw_uid))
    old_processes_drained(p.pw_uid,new/CONTROL)
    fresh_grants(p,old,plan['expected']['active'],after_ms=time.time_ns()//1000000)
    assert_fenced();need(owner_is_worker() and h.retained_platform_snapshot(c,m,verify=True)==plan['expected'],'RENEWAL_CONTROL_ROLLBACK_PROOF')
    engine.atomic(work/'journal.json',{**journal,'phase':'rolled-back'});record('occupied-control-rolled-back',{})
