"""Fenced V1 hosting-controller upgrade. Never called directly by CLI.
The old controller and original config are retained. No customer resources,
application databases, or Docker volumes are modified. A failed or interrupted
switch preserves its journal and requires the coordinator to reconcile it.
"""
import contextlib, contextvars, hashlib, json, os, pathlib, pwd, re, shutil, stat, subprocess, tarfile, tempfile, time
import activation
P=pathlib.Path
POLICY=P('/etc/zoebuild-hosting/runtime.json')
UNIT=P('/etc/systemd/system/zoebuild-committed-gateway.service')
SERVICE='zoebuild-committed-gateway.service'

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def sha(x):return hashlib.sha256(x).hexdigest()
def sync_dir(p):
    fd=os.open(p,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def safe_file(p,owners):
    s=p.lstat();need(stat.S_ISREG(s.st_mode) and not p.is_symlink() and s.st_uid in owners and not s.st_mode&0o022 and s.st_nlink==1,'HOSTING_UPGRADE_FILE_SCOPE:'+p.name);return s

rewrite_control_keys=activation.rewrite_control_keys


def changes(details,policy,unit,auth):
    """Exact old hashes and exactly the intended text substitutions."""
    need(sha(policy)==details['old_policy_sha256'] and sha(unit)==details['gateway_unit_sha256'] and sha(auth)==details['authorized_keys_sha256'],'HOSTING_UPGRADE_CONFIG_DRIFT')
    old=details['old_controller'];new=details['new_controller']
    need(old!=new and all(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',p) for p in (old,new)),'HOSTING_UPGRADE_CONTROLLER_SCOPE')
    oldp=json.loads(policy);newp=details['candidate_policy'];need(set(oldp)==set(newp) and oldp['image']==details['old_runtime'] and newp['image']==details['new_runtime'] and {k:v for k,v in oldp.items() if k not in ('image','revision')}=={k:v for k,v in newp.items() if k not in ('image','revision')},'HOSTING_UPGRADE_POLICY_SCOPE')
    u=unit.decode('utf-8');w='WorkingDirectory='+old+'\n';x='ExecStart=/usr/bin/python3 -B '+old+'/production_gateway.py\n';need(u.count(w)==1 and u.count(x)==1,'HOSTING_UPGRADE_UNIT_SCOPE')
    u=u.replace(w,'WorkingDirectory='+new+'\n').replace(x,x.replace(old,new)).encode()
    a=rewrite_control_keys(auth,old,new)
    need(sha(u)==details['candidate_gateway_unit_sha256'] and sha(a)==details['candidate_authorized_keys_sha256'],'HOSTING_UPGRADE_CANDIDATE_HASH')
    return {'policy':(json.dumps(newp,sort_keys=True,indent=2)+'\n').encode(),'unit':u,'authorized_keys':a}

def bundle_files(bundle,m,details):
    need(sha(bundle.read_bytes())==m['BUNDLE_SHA'],'HOSTING_UPGRADE_BUNDLE_PIN')
    pins=details['controller_pins'];need(len(pins)==14,'HOSTING_UPGRADE_PIN_COUNT')
    with tarfile.open(bundle,'r:gz') as t:
        items=t.getmembers();need(len(items)==16 and {x.name for x in items}==set(pins)|{'CONTROLLER.sha256','install-hosting.sh'} and all(x.isfile() for x in items),'HOSTING_UPGRADE_BUNDLE_SCOPE')
        manifest=t.extractfile('CONTROLLER.sha256').read();need(details['new_controller']=='/opt/zoebuild-hosting-'+sha(manifest)[:16],'HOSTING_UPGRADE_DIRECTORY_PIN')
        files={}
        for n,h in pins.items():
            need(re.fullmatch(r'controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',n),'HOSTING_UPGRADE_BUNDLE_NAME')
            raw=t.extractfile(n).read();need(sha(raw)==h,'HOSTING_UPGRADE_SOURCE_PIN');files[P(n).name]=raw
        need(manifest==''.join(f'{h}  {n}\n' for n,h in sorted(pins.items())).encode(),'HOSTING_UPGRADE_MANIFEST_PIN')
    return files

def verify_controller(target,files):
    s=target.lstat();need(stat.S_ISDIR(s.st_mode) and not target.is_symlink() and s.st_uid==0 and not s.st_mode&0o022,'HOSTING_UPGRADE_DIRECTORY_UNSAFE')
    need({p.name for p in target.iterdir()}==set(files),'HOSTING_UPGRADE_DIRECTORY_CONTENTS')
    for n,raw in files.items():safe_file(target/n,(0,));need((target/n).read_bytes()==raw,'HOSTING_UPGRADE_CONTROLLER_DRIFT')

def install_controller(target,files):
    if os.path.lexists(target):verify_controller(target,files);return
    need(target.parent==P('/opt') and re.fullmatch(r'zoebuild-hosting-[a-f0-9]{16}',target.name),'HOSTING_UPGRADE_DIRECTORY_SCOPE')
    with tempfile.TemporaryDirectory(prefix='.zb-hosting-stage-',dir='/opt') as tmp:
        q=P(tmp)/'controller';q.mkdir(mode=0o755);os.chmod(q,0o755)
        for n,raw in files.items():
            fd=os.open(q/n,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
            with os.fdopen(fd,'wb') as f:os.fchmod(f.fileno(),0o644);f.write(raw);f.flush();os.fsync(f.fileno())
        sync_dir(q);need(not os.path.lexists(target),'HOSTING_UPGRADE_DIRECTORY_RACE');os.rename(q,target);sync_dir(target.parent)
    verify_controller(target,files)

def replace_exact(p,old,new,owners):
    s=safe_file(p,owners);need(p.read_bytes()==old,'HOSTING_UPGRADE_FILE_DRIFT:'+p.name)
    fd,tmp=tempfile.mkstemp(prefix='.zb-hosting-',dir=p.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchown(f.fileno(),s.st_uid,s.st_gid);os.fchmod(f.fileno(),stat.S_IMODE(s.st_mode));f.write(new);f.flush();os.fsync(f.fileno())
        safe_file(p,owners);need(p.read_bytes()==old,'HOSTING_UPGRADE_FILE_DRIFT:'+p.name);os.replace(tmp,p);sync_dir(p.parent)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    need(p.read_bytes()==new,'HOSTING_UPGRADE_FILE_POSTCONDITION')

def assert_empty(c,m):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_UPGRADE_EXECUTOR_OCCUPIED')
    projects=P(p.pw_dir)/'.zoeskoul/production-publish-v1/projects';need(not projects.is_symlink() and (not projects.exists() or (projects.is_dir() and not any(projects.iterdir()))),'HOSTING_UPGRADE_PROJECTS_OCCUPIED')
    return p,d


# Explicitly reviewed first-publication admissions may coexist with retained
# committed runtimes. Default coordinated releases still reject all fence-0
# namespaces. The scope is process-local and never inferred from live state.
_REVIEWED_DORMANT = contextvars.ContextVar('reviewed_dormant_admissions', default=None)

@contextlib.contextmanager
def reviewed_dormant_admissions(operations):
    need(isinstance(operations,dict) and 0<len(operations)<=16 and all(
        isinstance(k,str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',k) and
        isinstance(v,str) and re.fullmatch(r'[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}',v)
        for k,v in operations.items()),'HOSTING_REVIEWED_DORMANT_SCOPE')
    need(_REVIEWED_DORMANT.get() is None,'HOSTING_REVIEWED_DORMANT_NESTED')
    token=_REVIEWED_DORMANT.set(dict(operations))
    try:yield
    finally:_REVIEWED_DORMANT.reset(token)


def reviewed_dormant_scope():
    return _REVIEWED_DORMANT.get()


# Executed under the retained publisher identity using its own state reader.
# Both snapshot and grant checks share this helper. No directory is created,
# no lock is acquired or file rewritten, and every retained byte is pinned.
DORMANT_ADMISSION_READER = r"""
def reviewed_dormant(r,state,project,entry,root,selected,review):
    import hashlib,os,stat
    from fenced_state import require,private_file
    require(project in review,'RETAINED_UNREVIEWED_ADMISSION')
    op=entry['operation']
    require(op['operationId']==review[project] and op['projectId']==project and
        op['expectedGeneration']=='0' and op['action']=='publish' and
        entry['databaseRequired'] is False,'RETAINED_DORMANT_OPERATION')
    require(selected=={'version':1,'projectId':project,'fence':'0','intent':None,'activation':None},'RETAINED_DORMANT_FENCE')
    r.private_dir(root)
    required={'admission.json',state.FENCED_MARKER,state.FENCED_STATE}
    names={p.name for p in root.iterdir()}
    require(required<=names<=required|{'activation.lock'},'RETAINED_DORMANT_FILES')
    hashes={}
    for name in sorted(names):
        fd=os.open(root/name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        with os.fdopen(fd,'rb') as f:
            private_file(f.fileno());st=os.fstat(f.fileno());raw=f.read(65537)
            require(len(raw)==st.st_size<=65536,'RETAINED_DORMANT_FILE_SIZE')
        hashes[name]=hashlib.sha256(raw).hexdigest()
    require(state.read_private(root/'admission.json')==entry and state.read_runtime(root,project)==selected,'RETAINED_DORMANT_STATE_DRIFT')
    return hashes
"""


# A routine platform update does not replace the hosting controller or its
# runtime. Reuse the installed canonical parser, resource inventory and fenced
# state reader. Renewable grants are deliberately NOT part of the stable pin.
RETAINED_SNAPSHOT_SOURCE = DORMANT_ADMISSION_READER + r"""import sys,json,hashlib,os
sys.path.insert(0,sys.argv[1])
import production_runtime as r, publication_runtime as core, publication_state as state, production_route_grants as routes
from fenced_state import require
cfg,user=r.guard();d=r.docker(user.pw_uid);home=r.Path(user.pw_dir)
parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
require(parent.is_dir() and not parent.is_symlink(),'RETAINED_PROJECT_ROOT')
r.private_dir(parent)
count,candidates=r.capacity_inventory(cfg,parent,d);r.resource_usage(d,candidates)
# The database-aware reader is opt-in and release scoped. Legacy snapshot
# callers still deny any database runtime. Never infer authorization from
# the existence of a relay or an active project.
coverage=json.loads(sys.argv[3]) if len(sys.argv)>=4 else None
review=json.loads(sys.argv[4]) if len(sys.argv)==5 else {}
require(not review or coverage is not None,'RETAINED_DORMANT_DATABASE_PROOF_REQUIRED')
db_projects=sorted(k for k,e in cfg['projects'].items() if e['databaseRequired'])
if coverage is None:
    if any(allocation!=r.APP_RESOURCES for digest,allocation in candidates.values()) or db_projects:
        print(json.dumps({'blocked':'HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED'}));sys.exit(0)
else:
    require(coverage['projects']==db_projects,'RETAINED_DATABASE_PROJECT_DRIFT')
projects={};active={};containers={};expected_names=set();db_seen=False;dormant=set()
for project,entry in sorted(cfg['projects'].items()):
    _,_,root=r.roots(home,project);r.private_dir(root)
    require(not os.path.lexists(root/'pending-admission.json'),'RETAINED_PENDING_ADMISSION')
    selected=state.read_runtime(root,project)
    if selected['fence']=='0' and project in review:
        hashes=reviewed_dormant(r,state,project,entry,root,selected,review)
        projects[project]={'admission':entry,'state':selected,'dormantSha256':hashes}
        dormant.add(project);continue
    require(selected['fence']!='0' and selected['intent']==entry['operation'],'RETAINED_UNCOMMITTED_ADMISSION')
    releases={}
    for path in sorted(root.iterdir()):
        if not core.HEX.fullmatch(path.name):continue
        r.private_dir(path);receipt=state.read_private(path/'receipt.json');life=r.read_lifecycle(path)
        require(receipt.get('projectId')==project and receipt.get('objectSha256')==path.name,'RETAINED_RECEIPT_IDENTITY')
        database='databaseRuntime' in receipt
        if database and coverage is None:
            print(json.dumps({'blocked':'HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED'}));sys.exit(0)
        require(life is None or life['state'] in ('running','reclaimed'),'RETAINED_LIFECYCLE_IN_FLIGHT')
        if coverage is not None:
            require(database==os.path.lexists(path/'database-runtime'),'RETAINED_DATABASE_RECEIPT_DRIFT')
            name=core.deployment_name(path.name)
            require(receipt['container']==name and receipt['image']==cfg['image'] and receipt['revision']==cfg['revision'],'RETAINED_DATABASE_IMAGE_DRIFT')
            if life is None or life['state']!='reclaimed':expected_names.add(name)
            if database:
                db_seen=True;relay=r.database_runtime.name(path.name)
                require(life is not None and life['state']=='running' and receipt['databaseRuntime']['relay']==relay and
                    candidates.get(name)==(path.name,r.APP_RESOURCES) and candidates.get(relay)==(path.name,r.RELAY_RESOURCES),'RETAINED_DATABASE_PAIR_DRIFT')
                expected_names.add(relay)
        releases[path.name]={'receipt':receipt,'lifecycle':life}
    projects[project]={'admission':entry,'state':selected,'releaseSha256':hashlib.sha256(json.dumps(releases,sort_keys=True,separators=(',',':')).encode()).hexdigest()}
    if selected['activation'] is not None:
        t=entry['operation']['target'];n=core.deployment_name(t['objectSha256']);require(n in candidates and t['objectSha256'] in releases,'RETAINED_ACTIVE_CONTAINER_MISSING')
        rec=releases[t['objectSha256']]['receipt'];require(rec.get('artifactSha256')==t['artifactHash'] and rec.get('sourceVersion')==t['sourceVersion'] and rec.get('snapshotSha256')==entry['snapshotSha256'],'RETAINED_ACTIVE_RECEIPT_DRIFT')
        if coverage is not None:require(('databaseRuntime' in rec)==entry['databaseRequired'],'RETAINED_DATABASE_ACTIVE_DRIFT')
        if sys.argv[2]=='verify' or coverage is not None:
            info,db=r.verify_retained_runtime(cfg,project,root,d,committed_only=True)
            if coverage is not None and entry['databaseRequired']:
                require(db is not None,'RETAINED_DATABASE_ACTIVE_DRIFT');db.verify()
        active[project]={'operationId':entry['operation']['operationId'],'deploymentId':t['deploymentId'],'fence':selected['fence'],'sourceVersion':t['sourceVersion'],'artifactHash':t['artifactHash'],'objectSha256':t['objectSha256'],'activatedAt':selected['activation']['activatedAt'],'hostname':entry['host']}
        # Canonical-only snapshots remain byte-compatible with old receipts.
        # For a custom route, require the actual fresh grant from the retained
        # gateway's parser, not a hostname reservation or a stale grant file.
        grant_path=root/'runtime-grants'/'route.json'
        if os.path.lexists(grant_path):
            raw=state.read_private(routes.grants.directory(root,False)/'route.json')
            require('showZoeBuildBranding' not in raw,'RETAINED_BRANDING_HANDOFF_REVIEW_REQUIRED')
            require('socialImagePath' not in raw,'RETAINED_SEO_HANDOFF_REVIEW_REQUIRED')
            if raw.get('customHostnames') or 'redirectCustomHostname' in raw or 'domainRedirects' in raw:
                g=routes.read(root,entry)
                if g['customHostnames']:
                    active[project].update(customHostnames=sorted(g['customHostnames']),redirectCustomHostname=g.get('redirectCustomHostname'))
                else:require('domainRedirects' in g,'RETAINED_CUSTOM_ROUTE_SCOPE')
                if 'domainRedirects' in g:active[project]['domainRedirects']=g['domainRedirects']
require(dormant==set(review),'RETAINED_DORMANT_SCOPE_DRIFT')
if coverage is not None:
    require(db_seen and set(candidates)==expected_names and set(active)|dormant==set(cfg['projects']),'RETAINED_DATABASE_INVENTORY_DRIFT')
    image_id=core.verify_image(d,cfg['image'],cfg['revision'],production=True)
for name,(digest,allocation) in sorted(candidates.items()):
    row=r.inspect_exact(d,name) if allocation==r.APP_RESOURCES else r.database_runtime.inspect(d,name)
    require(row is not None,'RETAINED_CONTAINER_MISSING');st=row['State']
    if coverage is not None:require(row['Image']==image_id,'RETAINED_DATABASE_IMAGE_DRIFT')
    require(not any(st.get(k) for k in ('Paused','Restarting','OOMKilled')),'RETAINED_CONTAINER_UNSAFE')
    if digest in {x['objectSha256'] for x in active.values()}:require(st['Running'],'RETAINED_ACTIVE_CONTAINER_STOPPED')
    containers[row['Id']]=[row['Image'],st['StartedAt'],st['Running'],row['RestartCount'],row['HostConfig']['RestartPolicy']]
require(len(containers)==len(candidates) and count>=len(active),'RETAINED_INVENTORY_SCOPE')
require(r.read_config()==cfg,'RETAINED_POLICY_DRIFT')
print(json.dumps({'active':active,'projectsSha256':hashlib.sha256(json.dumps(projects,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'containers':containers},sort_keys=True,separators=(',',':')))
"""

def renewal_only(args,env,code):
    # Forced-command invocation uses --ssh; the original command is a single
    # environment value, never evaluated or logged. Permit only the existing
    # grant renewal commands: fenced-ack can reconcile admission and is NOT read-only.
    script=os.fsencode(str(code/'production_hosted_control.py'))
    if script not in args:return False
    rest=args[args.index(script)+1:]
    if rest in ([b'--ssh'],[b'--ssh-renewal']):
        prefix=b'SSH_ORIGINAL_COMMAND='
        matches=[x[len(prefix):] for x in env.split(b'\0') if x.startswith(prefix)]
        if len(matches)!=1:return False
        command=matches[0]
    elif len(rest)==2:command=b' '.join(rest)
    else:return False
    # The exact owner-status RPC is read-only. A standby poll must not be
    # mistaken for an in-flight publication mutation.
    return command==b'renewal-owner-status renewal-service' or re.fullmatch(rb'(renew-runtime-grant|renew-route-grant) [A-Za-z0-9_][A-Za-z0-9_-]{3,127}',command) is not None


def _check_no_publication_mutation_inflight(uid,code,additional_control=None):
    allowed=(code,) if additional_control is None else (code,additional_control)
    for proc in P('/proc').iterdir():
        if not proc.name.isdigit():continue
        try:
            if proc.stat().st_uid!=uid:continue
            args=(proc/'cmdline').read_bytes().rstrip(b'\0').split(b'\0')
            if any(x.endswith(b'/production_hosted_control.py') for x in args):
                env=(proc/'environ').read_bytes() if args[-1:] in ([b'--ssh'],[b'--ssh-renewal']) else b''
                need(any(renewal_only(args,env,selected) for selected in allowed),'HOSTING_RETAINED_MUTATION_IN_FLIGHT')
        except (FileNotFoundError,ProcessLookupError):pass


def no_publication_mutation_inflight(uid,code,additional_control=None,*,timeout=30):
    # A short-lived control process can exit between the inventory and the
    # next check. Resample only the read-only guard. Never ignore a process
    # that remains in flight, or retry a mutation.
    deadline=time.monotonic()+timeout
    while True:
        try:
            return _check_no_publication_mutation_inflight(uid,code,additional_control)
        except RuntimeError as exc:
            if str(exc)!='HOSTING_RETAINED_MUTATION_IN_FLIGHT':
                raise
            remaining=deadline-time.monotonic()
            if remaining<=0:
                raise
            time.sleep(min(1,remaining))


def retained_platform_snapshot(c,m,verify=False,additional_control=None,*,database_coverage=None):
    """Read-only stable hosting identity; never extend a grant or touch a runtime."""
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'HOSTING_RETAINED_UID')
    if database_coverage is not None:
        from renewal_owner_transition import marker
        need(isinstance(database_coverage,dict) and set(database_coverage)=={'projects','sha256'} and
             isinstance(database_coverage['projects'],list) and all(isinstance(k,str) and re.fullmatch('[A-Za-z0-9_-]{4,128}',k) for k in database_coverage['projects']) and
             database_coverage['projects']==sorted(set(database_coverage['projects'])) and len(database_coverage['projects'])<=16 and
             isinstance(database_coverage['sha256'],str) and re.fullmatch('[a-f0-9]{64}',database_coverage['sha256']) and marker()==b'independent\n',
             'HOSTING_RETAINED_DATABASE_AUTHORITY')
    reviewed=reviewed_dormant_scope()
    need(reviewed is None or database_coverage is not None,'HOSTING_REVIEWED_DORMANT_DATABASE_PROOF_REQUIRED')
    before=c.snapshot(d);parent=P(p.pw_dir)/'.zoeskoul/production-publish-v1/projects'
    if not before and not parent.is_symlink() and (not parent.exists() or parent.is_dir() and not any(parent.iterdir())):
        need(database_coverage is None,'HOSTING_RETAINED_DATABASE_EMPTY');assert_empty(c,m);no_control_inflight(p.pw_uid);return {'active':{},'empty':True}
    # Controller path is root-owned and content-addressed, not supplied by a
    # project. Check the running gateway and exact controller closure.
    code=P(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']))
    pins=old_controller_pins(code)
    # A reviewed control-only transition may use a second immutable forced
    # command directory while the exact old gateway continues serving. The
    # additional path is never inferred from an untrusted project or SSH input.
    extra_pins=None if additional_control is None else old_controller_pins(additional_control)
    if extra_pins is not None:need(additional_control!=code and set(extra_pins)==set(pins),'HOSTING_RETAINED_CONTROL_CLOSURE')
    need(c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_RETAINED_GATEWAY_IDENTITY')
    gateway=c.out(['systemctl','show',SERVICE,'-p','MainPID','-p','ExecMainStartTimestampMonotonic'])
    need(re.search(r'^MainPID=[1-9][0-9]*$',gateway,re.M) and re.search(r'^ExecMainStartTimestampMonotonic=[1-9][0-9]*$',gateway,re.M),'HOSTING_RETAINED_GATEWAY_PROCESS')
    auth=P(p.pw_dir)/'.ssh/authorized_keys'
    for path,owners in ((POLICY,(0,)),(UNIT,(0,)),(auth,(0,p.pw_uid))):safe_file(path,owners)
    files={str(path):sha(path.read_bytes()) for path in (POLICY,UNIT,auth)}
    policy=json.loads(POLICY.read_bytes());need(policy['hostname']==m['HOSTS']['infra'][1] and policy['publicDomain']==m['HOSTING_DOMAIN'],'HOSTING_RETAINED_POLICY')
    no_publication_mutation_inflight(p.pw_uid,code,additional_control)
    args=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',RETAINED_SNAPSHOT_SOURCE,str(code),'verify' if verify else 'retain']
    if database_coverage is not None:args.append(json.dumps(database_coverage,separators=(',',':')))
    if reviewed is not None:args.append(json.dumps(reviewed,separators=(',',':')))
    try:raw=subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=120)
    except subprocess.CalledProcessError:raise RuntimeError('HOSTING_RETAINED_SNAPSHOT_BLOCKED') from None
    need(len(raw)<=1048576,'HOSTING_RETAINED_SNAPSHOT_SIZE');value=json.loads(raw)
    if value=={'blocked':'HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED'}:raise RuntimeError(value['blocked'])
    need(set(value)=={'active','projectsSha256','containers'} and isinstance(value['active'],dict) and isinstance(value['containers'],dict),'HOSTING_RETAINED_SNAPSHOT_FORMAT')
    if database_coverage is not None:
        import renewal_control_transition as control
        control.database_rollout_grant_window(p,code,value['active'],database_coverage)
        need(marker()==b'independent\n','HOSTING_RETAINED_DATABASE_AUTHORITY')
    need({k:tuple(v[:4]) for k,v in value['containers'].items()}==before and c.snapshot(d)==before,'HOSTING_RETAINED_CONTAINER_DRIFT')
    no_publication_mutation_inflight(p.pw_uid,code,additional_control)
    need(old_controller_pins(code)==pins and all(sha(P(path).read_bytes())==h for path,h in files.items()) and c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','MainPID','-p','ExecMainStartTimestampMonotonic'])==gateway,'HOSTING_RETAINED_CONTROLLER_DRIFT')
    if extra_pins is not None:need(old_controller_pins(additional_control)==extra_pins,'HOSTING_RETAINED_CONTROL_DRIFT')
    return {**value,'controller':str(code),'controllerPins':pins,'configSha256':files,'gatewayProcessSha256':sha(gateway.encode())}


def admission_only_snapshot(home,uid,expected_operations=None):
    """Exact first-publication namespace evidence for a controller-only
    replacement. Existing released containers (including retained DB relays
    with immutable /code mounts), grants and pending replacements are outside
    this adapter. This function never creates a missing state directory."""
    home=P(home);need(home.is_absolute() and home.resolve(strict=True)==home and home.is_dir() and home.stat().st_uid==uid and not home.stat().st_mode&0o022,'HOSTING_ADMITTED_HOME_UNSAFE');base=home/'.zoeskoul'/'production-publish-v1';parent=base/'projects'
    def directory(path):
        st=path.lstat();need(stat.S_ISDIR(st.st_mode) and not path.is_symlink() and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700,'HOSTING_ADMITTED_ROOT_UNSAFE')
    def owned(path,limit=65536):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size<=limit,'HOSTING_ADMITTED_FILE_UNSAFE')
            raw=f.read(limit+1);need(len(raw)==st.st_size,'HOSTING_ADMITTED_FILE_DRIFT');return raw
    def unique(pairs):
        v={}
        for k,x in pairs:need(k not in v,'HOSTING_ADMITTED_JSON_DUPLICATE');v[k]=x
        return v
    for path in (home/'.zoeskoul',base,parent):
        if not os.path.lexists(path):
            need(not expected_operations,'HOSTING_ADMITTED_OPERATION_SCOPE');return {}
        directory(path)
    result={}
    fields={'admission.json','activation.lock','fenced-mode-v1','fenced-active-v1.json'}
    for project in sorted(parent.iterdir()):
        need(re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project.name),'HOSTING_ADMITTED_PROJECT_SCOPE');directory(project)
        actual={x.name for x in project.iterdir()}
        need(fields-{'activation.lock'}<=actual<=fields,'HOSTING_ADMITTED_RELEASE_OR_GRANT_PRESENT')
        raw={n:owned(project/n) for n in sorted(actual)}
        need(raw['fenced-mode-v1']==b'fenced-v1\n' and json.loads(raw['fenced-active-v1.json'],object_pairs_hook=unique)=={'version':1,'projectId':project.name,'fence':'0','intent':None,'activation':None},'HOSTING_ADMITTED_NONZERO_FENCE')
        e=json.loads(raw['admission.json'],object_pairs_hook=unique);op=e.get('operation',{})
        need(set(e)=={'host','operation','snapshotSha256','databaseRequired'} and set(op)=={'operationId','projectId','expectedGeneration','action','target'} and op['projectId']==project.name and op['expectedGeneration']=='0' and op['action']=='publish','HOSTING_ADMITTED_OPERATION_SCOPE')
        # Full schema/hostname/image validation is performed by the canonical
        # controller guard during candidate validation, not reimplemented here.
        if expected_operations is not None:need(expected_operations.get(project.name)==op['operationId'],'HOSTING_ADMITTED_REVIEWED_OPERATION_MISMATCH')
        result[project.name]={n:sha(data) for n,data in raw.items()}
    if expected_operations is not None:need(set(result)==set(expected_operations),'HOSTING_ADMITTED_REVIEWED_PROJECT_MISMATCH')
    return result


def assert_admitted_only(c,m,expected):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_ADMITTED_EXECUTOR_OCCUPIED')
    need(admission_only_snapshot(p.pw_dir,p.pw_uid)==expected,'HOSTING_ADMITTED_SNAPSHOT_DRIFT')
    return p,d


def admitted_controller_probe(p,target,policy=None):
    # The immutable candidate's canonical parser and exact pinned runtime
    # validate existing admissions without provisioning or mutating them.
    script="import sys,json;sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as core;c,u=r.guard();p=json.loads(sys.argv[2]);cfg=r.parse_config({**p,'projects':c['projects']}) if p is not None else c;d=r.docker(u.pw_uid);core.verify_image(d,c['image'],c['revision'],production=True);parent=r.Path(u.pw_dir)/'.zoeskoul'/'production-publish-v1'/'projects';r.require_resource_headroom(cfg['resourceBudget'],{k:0 for k in r.APP_RESOURCES},r.host_resources(parent if parent.is_dir() else r.Path(u.pw_dir),d),{k:0 for k in r.APP_RESOURCES})"
    subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',script,str(target),json.dumps(policy,separators=(',',':'))],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)


def admitted_only_changes(details,policy,unit,auth):
    # Reuse exact immutable controller/unit/SSH substitution checks. Only the
    # optional reviewed resource budget may be added; the current runtime
    # image/revision must remain unchanged for this controller-only operation.
    old=json.loads(policy);candidate=details['candidate_policy'];budget=candidate.get('resourceBudget')
    need(details.get('upgrade_mode')=='admission-only-controller' and details.get('old_runtime')==details.get('new_runtime')==old['image'] and {k:v for k,v in candidate.items() if k!='resourceBudget'}=={k:v for k,v in old.items() if k!='resourceBudget'},'HOSTING_ADMITTED_POLICY_SCOPE')
    need(isinstance(budget,dict) and set(budget)=={'memoryMiB','cpuMillis','pids','reserveMemoryMiB','reserveDiskMiB','reserveInodes'} and all(type(v) is int and 0<v<=2**31-1 for v in budget.values()),'HOSTING_ADMITTED_BUDGET_SHAPE')
    adjusted=changes({**details,'candidate_policy':old},policy,unit,auth)
    adjusted['policy']=(json.dumps(candidate,sort_keys=True,indent=2)+'\n').encode()
    return adjusted


def reviewed_plan(value):
    from application_update import reviewed_hosting_plan
    return reviewed_hosting_plan(value)


def old_controller_pins(path):
    s=path.lstat();need(path.resolve(strict=True)==path and path.parent==P('/opt') and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'HOSTING_ROUTINE_OLD_CONTROLLER')
    pins={}
    for f in sorted(path.iterdir()):
        need(re.fullmatch(r'[A-Za-z0-9_]+\.(?:py|mjs|ts)',f.name),'HOSTING_ROUTINE_OLD_SOURCE');safe_file(f,(0,));pins['controller/'+f.name]=sha(f.read_bytes())
    manifest=''.join(f'{h}  {n}\n' for n,h in sorted(pins.items())).encode()
    need(len(pins)==14 and path.name=='zoebuild-hosting-'+sha(manifest)[:16],'HOSTING_ROUTINE_OLD_SOURCE_PIN')
    return pins


def prepare_admitted_plan(c,m,bundle,settings):
    """Read-only live binding; identical plan required before mutation."""
    reviewed_plan(settings);p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(d),'HOSTING_ADMITTED_EXECUTOR_OCCUPIED')
    snapshot=admission_only_snapshot(p.pw_dir,p.pw_uid,settings.get('pendingPublications'))
    need(not snapshot or settings.get('pendingPublications'),'HOSTING_ADMITTED_PENDING_REVIEW_REQUIRED')
    need(sha(json.dumps(snapshot,sort_keys=True,separators=(',',':')).encode())==settings['admission_snapshot_sha256'],'HOSTING_ROUTINE_SNAPSHOT_PIN')
    safe_file(bundle,(0,));need(bundle.stat().st_size<=2097152 and sha(bundle.read_bytes())==settings['bundle_sha256'],'HOSTING_ROUTINE_BUNDLE_PIN')
    with tarfile.open(bundle,'r:gz') as t:
        member=t.getmember('CONTROLLER.sha256');need(member.isfile() and member.size<4096,'HOSTING_ROUTINE_MANIFEST_SCOPE');manifest=t.extractfile(member).read()
    pins={}
    for line in manifest.decode('ascii').splitlines():
        h,n=line.split('  ');need(re.fullmatch('[a-f0-9]{64}',h) and n not in pins and re.fullmatch(r'controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',n),'HOSTING_ROUTINE_MANIFEST_SCOPE');pins[n]=h
    old=c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']);new='/opt/zoebuild-hosting-'+sha(manifest)[:16]
    need(old!=new and re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',old),'HOSTING_ROUTINE_CONTROLLER_SCOPE')
    old_pins=old_controller_pins(P(old));need(set(old_pins)==set(pins),'HOSTING_ROUTINE_CLOSURE_CHANGED')
    auth=P(p.pw_dir)/'.ssh/authorized_keys'
    for path,owners in ((POLICY,(0,)),(UNIT,(0,)),(auth,(0,p.pw_uid))):safe_file(path,owners)
    policy,unit,keys=POLICY.read_bytes(),UNIT.read_bytes(),auth.read_bytes();original=json.loads(policy)
    need(original['hostname']==m['HOSTS']['infra'][1] and original['publicDomain']==m['HOSTING_DOMAIN'],'HOSTING_ROUTINE_POLICY_IDENTITY')
    details={'upgrade_mode':'admission-only-controller','old_controller':old,'new_controller':new,'old_controller_pins':old_pins,'controller_pins':pins,'old_runtime':original['image'],'new_runtime':original['image'],'candidate_policy':dict(original,resourceBudget=settings['resourceBudget']),'old_policy_sha256':sha(policy),'gateway_unit_sha256':sha(unit),'authorized_keys_sha256':sha(keys),'candidate_gateway_unit_sha256':sha(unit.replace(old.encode(),new.encode())),'candidate_authorized_keys_sha256':sha(rewrite_control_keys(keys,old,new)),'admission_snapshot':snapshot}
    admitted_only_changes(details,policy,unit,keys);bundle_files(bundle,{**m,'BUNDLE_SHA':settings['bundle_sha256']},details)
    gateway_ready(c,m,{**details,'new_controller':old});assert_admitted_only(c,m,snapshot)
    return details


def controller_proof(c,m,details,bundle,settings,selected,check_snapshot=False):
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'HOSTING_ROUTINE_UID')
    if check_snapshot:assert_admitted_only(c,m,details['admission_snapshot'])
    auth=P(p.pw_dir)/'.ssh/authorized_keys'
    for path,owners in ((POLICY,(0,)),(UNIT,(0,)),(auth,(0,p.pw_uid))):safe_file(path,owners)
    if selected:
        verify_controller(P(details['new_controller']),bundle_files(bundle,{**m,'BUNDLE_SHA':settings['bundle_sha256']},details))
        need(json.loads(POLICY.read_bytes())==details['candidate_policy'] and sha(UNIT.read_bytes())==details['candidate_gateway_unit_sha256'] and sha(auth.read_bytes())==details['candidate_authorized_keys_sha256'],'HOSTING_ROUTINE_CANDIDATE_DRIFT')
    else:
        need(old_controller_pins(P(details['old_controller']))==details['old_controller_pins'] and sha(POLICY.read_bytes())==details['old_policy_sha256'] and sha(UNIT.read_bytes())==details['gateway_unit_sha256'] and sha(auth.read_bytes())==details['authorized_keys_sha256'],'HOSTING_ROUTINE_ORIGINAL_DRIFT')
    gateway_ready(c,m,{**details,'new_controller':details['new_controller'] if selected else details['old_controller']})


def no_control_inflight(uid):
    for proc in P('/proc').iterdir():
        if not proc.name.isdigit():continue
        try:
            if proc.stat().st_uid==uid:
                args=(proc/'cmdline').read_bytes().split(b'\0')
                need(not any(x.endswith(b'/production_hosted_control.py') for x in args),'HOSTING_ADMITTED_CONTROL_IN_FLIGHT')
        except (FileNotFoundError,ProcessLookupError):pass


def restore_admitted_only(c,m,details,run_dir,bundle,settings,assert_fenced,record):
    # Explicit routine rollback only. A new grant/release or a different
    # admission prevents the old controller from being restored.
    assert_fenced();need(os.geteuid()==0,'HOSTING_ROUTINE_ROLLBACK_ROOT');p,d=assert_admitted_only(c,m,details['admission_snapshot'])
    def closed():assert_fenced();assert_admitted_only(c,m,details['admission_snapshot']);no_control_inflight(p.pw_uid)
    closed();controller_proof(c,m,details,bundle,settings,True,True)
    work=run_dir/'hosting-upgrade-originals';activation.safe_root(work,True)
    paths={'policy':POLICY,'unit':UNIT,'authorized_keys':P(p.pw_dir)/'.ssh/authorized_keys'};owners={'policy':(0,),'unit':(0,),'authorized_keys':(0,p.pw_uid)}
    original={}
    for k in paths:activation.safe_root(work/k);original[k]=(work/k).read_bytes()
    new=admitted_only_changes(details,original['policy'],original['unit'],original['authorized_keys'])
    need(old_controller_pins(P(details['old_controller']))==details['old_controller_pins'] and all(paths[k].read_bytes()==new[k] for k in paths),'HOSTING_ROUTINE_ROLLBACK_DRIFT')
    closed();record('hosting-rollback-stop-intent',{});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60);need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_UPGRADE_GATEWAY_NOT_STOPPED')
    for k in ('policy','authorized_keys','unit'):
        closed();record('hosting-rollback-file-intent',{'file':k,'sha256':sha(original[k])});replace_exact(paths[k],new[k],original[k],owners[k]);record('hosting-rollback-file-restored',{'file':k})
    closed();record('hosting-rollback-start-intent',{});subprocess.run(['systemctl','daemon-reload'],check=True,timeout=60);subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:controller_proof(c,m,details,bundle,settings,False,True);break
        except (RuntimeError,subprocess.SubprocessError,IndexError):need(time.monotonic()<deadline,'HOSTING_ROUTINE_ROLLBACK_HEALTH_TIMEOUT');time.sleep(2)
    closed();record('hosting-rollback-verified',{'controller':details['old_controller']})


def switch_admitted_only(c,m,details,run_dir,assert_fenced,record):
    """Reusable switch primitive for the routine coordinator. The
    external coordinator MUST hold both deployment locks and keep all Web
    publication callers fenced throughout. This is deliberately not a public
    CLI or a replacement for the existing durable transaction coordinator.
    On uncertainty keep original evidence and require reconciliation."""
    assert_fenced();need(os.geteuid()==0 and details.get('upgrade_mode')=='admission-only-controller','HOSTING_ADMITTED_UPGRADE_SCOPE')
    activation.safe_root(run_dir,True)
    expected=details['admission_snapshot'];p,d=assert_admitted_only(c,m,expected)
    # In addition to the caller fence, deny already-running forced commands.
    def quiescent():
        assert_fenced();assert_admitted_only(c,m,expected)
        no_control_inflight(p.pw_uid)
    quiescent()
    return switch_controller(c,m,details,run_dir,p,quiescent,record,
        admitted_only_changes,lambda target:admitted_controller_probe(p,target,details['candidate_policy']),
        lambda target:admitted_controller_probe(p,target),{'admission_snapshot':expected})


def gateway_ready(c,m,details):
    need(c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value'])==details['new_controller'] and c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_UPGRADE_GATEWAY_IDENTITY')
    listeners=c.out(['/usr/bin/ss','-H','-ltn','sport = :33109']).splitlines();need(len(listeners)==1 and len(listeners[0].split())>=5 and listeners[0].split()[3]=='127.0.0.1:33109','HOSTING_UPGRADE_GATEWAY_LISTENER')
    status=c.out(['/usr/bin/curl','-sS','--max-time','5','-o','/dev/null','-w','%{http_code}','-H','Host: not-published.'+m['HOSTING_DOMAIN'],'http://127.0.0.1:33109/']);need(status=='404','HOSTING_UPGRADE_GATEWAY_UNPUBLISHED_DENIAL')

def switch(c,m,plan,run_dir,assert_fenced,record):
    """Actual controller switch. The coordinator must maintain a live fence on
    all callers, hold both deployment locks, and write-ahead journal each event.
    This initial V1 adapter is deliberately restricted to the empty executor.
    Resume after any partial write is review-required, not automatic.
    """
    assert_fenced();need(os.geteuid()==0 and plan['role']=='infra' and plan['release']==m['SHA'] and plan['details']['hosted_executor_empty'] is True,'HOSTING_UPGRADE_SCOPE')
    activation.safe_root(run_dir,True);details=plan['details'];p,d=assert_empty(c,m)
    fresh=activation.hosting_plan(c,m,run_dir);need(fresh==details,'HOSTING_UPGRADE_LIVE_PLAN_DRIFT')
    def quiescent():assert_fenced();assert_empty(c,m)
    def probe(target):
        verify="import sys;sys.path.insert(0,sys.argv[1]);import production_runtime as r,publication_runtime as p;c,u=r.guard();assert not c['projects'];p.verify_image(r.docker(u.pw_uid),c['image'],c['revision'],production=True)"
        subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-B','-c',verify,str(target)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    return switch_controller(c,m,details,run_dir,p,quiescent,record,changes,lambda target:None,probe,{})


def switch_controller(c,m,details,run_dir,p,quiescent,record,policy_changes,candidate_probe,installed_probe,evidence):
    # Shared immutable installation, original retention and exact config switch.
    # Caller owns authorization, both deployment locks, and live fencing.
    auth=P(p.pw_dir)/'.ssh/authorized_keys';paths={'policy':POLICY,'unit':UNIT,'authorized_keys':auth};owners={'policy':(0,),'unit':(0,),'authorized_keys':(0,p.pw_uid)}
    need(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value'])==details['old_controller'] and c.out(['systemctl','is-active',SERVICE])=='active' and c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_UPGRADE_GATEWAY_DRIFT')
    old={}
    for k,path in paths.items():safe_file(path,owners[k]);old[k]=path.read_bytes()
    new=policy_changes(details,old['policy'],old['unit'],old['authorized_keys']);files=bundle_files(run_dir/'hosting.tar.gz',m,details)
    target=P(details['new_controller']);work=run_dir/'hosting-upgrade-originals';need(not os.path.lexists(work),'HOSTING_UPGRADE_PRIOR_ATTEMPT_RECONCILE');work.mkdir(mode=0o700);sync_dir(run_dir)
    for k,raw in old.items():
        fd=os.open(work/k,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
        with os.fdopen(fd,'wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
    sync_dir(work);record('hosting-originals-retained',{'directory':str(work),'hashes':{k:sha(raw) for k,raw in old.items()},**evidence})
    quiescent();record('hosting-controller-install-intent',{'target':str(target)});install_controller(target,files);record('hosting-controller-installed',{'target':str(target)})
    candidate_probe(target);quiescent()
    # Validate candidate systemd unit without touching the installed unit.
    with tempfile.TemporaryDirectory(prefix='zb-hosting-unit-',dir=run_dir) as tmp:
        q=P(tmp)/SERVICE;q.write_bytes(new['unit']);subprocess.run(['/usr/bin/systemd-analyze','verify',str(q)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
    quiescent();record('hosting-gateway-stop-intent',{'service':SERVICE});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60);need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_UPGRADE_GATEWAY_NOT_STOPPED')
    for k in ('policy','authorized_keys','unit'):
        quiescent();record('hosting-file-replace-intent',{'file':k,'old_sha256':sha(old[k]),'new_sha256':sha(new[k])});replace_exact(paths[k],old[k],new[k],owners[k]);record('hosting-file-replaced',{'file':k,'sha256':sha(new[k])})
    quiescent();installed_probe(target)
    quiescent();record('hosting-gateway-start-intent',{'service':SERVICE});subprocess.run(['systemctl','daemon-reload'],check=True,timeout=60);subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:gateway_ready(c,m,details);break
        except (RuntimeError,subprocess.SubprocessError,IndexError):
            need(time.monotonic()<deadline,'HOSTING_UPGRADE_GATEWAY_HEALTH_TIMEOUT');time.sleep(2)
    for k,path in paths.items():need(path.read_bytes()==new[k],'HOSTING_UPGRADE_POST_SWITCH_DRIFT')
    quiescent();record('hosting-switch-verified',{'controller':str(target),'runtime':details['new_runtime'],'files':{k:sha(raw) for k,raw in new.items()},**evidence})
    return str(target)

# Internal rootless migration bridge. The trusted child must receive an
# acknowledgement after the root coordinator has durably recorded an intent.
# It is never exposed through a customer or SSH forced-command endpoint.
# Fixed diagnostic vocabulary. Never export exception strings, paths, local
# variables, Docker output, database credentials, or generated application data.
ROLLOUT_DIAGNOSTIC_MODULES=('hosting_static_rollout.py','production_runtime.py','production_database_runtime.py','production_runtime_grants.py','production_route_grants.py','publication_runtime.py','publication_state.py','hosted_application_http.py','fenced_state.py','dependency_transfer.py')
ROLLOUT_DIAGNOSTIC_CODES=('HOSTING_GRANT_EXPIRED','HOSTING_ROUTE_GRANT_EXPIRED','HOSTING_RETAINED_RELAY_UNAVAILABLE','HOSTING_DB_ROLLOUT_PSQL_REQUIRED','HOSTING_DB_ROLLOUT_SQL_SOCKET','HOSTING_DB_ROLLOUT_SQL_UNCONFIRMED','HOSTING_DB_ROLLOUT_RELAY_CODE','HOSTING_DB_ROLLOUT_RELAY_MOUNTS','HOSTING_DB_ROLLOUT_RELAY_ISOLATION','HOSTING_DB_ROLLOUT_RELAY_IDENTITY','HOSTING_DB_ROLLOUT_APP_LAUNCHER','HOSTING_DB_ROLLOUT_PAIR_NOT_READY','HOSTING_DB_ROLLOUT_TARGET_BINDING','HOSTING_DB_ROLLOUT_TARGET_SCOPE','HOSTING_DB_ROLLOUT_URL_PIN','HOSTING_DB_ROLLOUT_GRANT_BINDING','HOSTING_ROLLOUT_LIFECYCLE','HOSTING_ROLLOUT_RECEIPT_PIN','HOSTING_ROLLOUT_INVENTORY_DRIFT','HOSTING_RETAINED_ARTIFACT_DIGEST')
ROLLOUT_DIAGNOSTIC_TYPES=('RuntimeError','FenceError','ValueError','KeyError','FileNotFoundError','PermissionError','OSError','CalledProcessError','TimeoutExpired','Other')

STATIC_ROLLOUT_WORKER=r"""import sys,json,os,time
sys.path.insert(0,sys.argv[1])
ns={'__name__':'static_rollout_worker'}

def send(value):print(json.dumps(value,separators=(',',':')),flush=True)
def ack(value):
    send(value)
    if sys.stdin.buffer.readline(8)!=b'ACK\n':raise RuntimeError('HOSTING_ROLLOUT_COORDINATOR_ACK')
def fenced():ack({'kind':'fence'})
def record(event,detail):ack({'kind':'event','event':event,'detail':detail})
try:
    exec(compile(sys.argv[2],'hosting_static_rollout.py','exec'),ns)
    request=json.loads(sys.stdin.buffer.readline(2097153));mode=request['mode']
    r=ns['runtime'];cfg,p=r.guard();d=r.docker(p.pw_uid)
    base=r.private_dir(r.private_dir(r.Path(p.pw_dir)/'.zoeskoul')/'production-publish-v1')
    parent=r.private_dir(base/'projects')
    if mode=='plan':
        # Retry only known renewable grant expiry during a read-only plan.
        # The entire plan is regenerated; never reuse part of an old sample.
        from fenced_state import FenceError
        for attempt in range(3):
            try:
                result=ns['static_rollout_plan'](cfg,parent,d,request['image'],request['revision'])
                break
            except FenceError as e:
                if attempt==2 or e.args not in (('HOSTING_GRANT_EXPIRED',),('HOSTING_ROUTE_GRANT_EXPIRED',)):raise
                time.sleep(.35)

    elif mode in ('apply','restore','resume'):
        result=ns['execute_static_rollout'](request['plan'],request['sha256'],base,parent,d,fenced,record,restore=mode=='restore',attempted=request.get('attempted',[]),resume=mode=='resume')
    elif mode=='proof':
        fenced();result=ns['verify_static_rollout_selected'](request['plan'],request['sha256'],parent,d,restored=request['restored'])
    else:raise RuntimeError('HOSTING_ROLLOUT_WORKER_SCOPE')
    send({'kind':'result','value':result})
except Exception as error:
    # The parent supplies fixed vocabularies from its reviewed package.
    modules,codes,types=json.loads(sys.argv[3])
    name=type(error).__name__;kind=name if name in types else 'Other'
    code=error.args[0] if len(error.args)==1 and isinstance(error.args[0],str) and error.args[0] in codes else 'UNCLASSIFIED'
    location=None;tb=error.__traceback__
    while tb is not None:
        module=os.path.basename(tb.tb_frame.f_code.co_filename)
        # Omit generic require/need frames to identify the actual failed check.
        if module in modules and tb.tb_frame.f_code.co_name not in ('require','need'):
            location={'module':module,'line':tb.tb_lineno}
        tb=tb.tb_next
    send({'kind':'blocked','code':code,'error_type':kind,'location':location});sys.exit(1)
"""


def static_rollout_exchange(args,request,assert_fenced,record,*,timeout=1800):
    """Root side of the acknowledged, bounded worker protocol.
    A lost or incomplete response is review-required, never auto-replayed.
    """
    import select
    need(request['mode'] in ('plan','apply','restore','resume','proof') and callable(assert_fenced) and callable(record),'HOSTING_ROLLOUT_BRIDGE_SCOPE')
    payload=json.dumps(request,separators=(',',':'),ensure_ascii=True).encode()+b'\n'
    need(len(payload)<=2097152,'HOSTING_ROLLOUT_BRIDGE_SIZE')
    plan=request.get('plan');keys={(p['project'],r['digest']) for p in plan['projects'] for r in p['releases']} if plan else set()
    database_keys={(p['project'],r['digest']):json.loads(r['oldReceipt']) for p in plan['projects'] for r in p['releases'] if 'databasePair' in r} if plan else {}
    events={'database-runtime-mutation-intent','static-runtime-release-intent','static-runtime-container-remove-intent','static-runtime-container-create-intent','static-runtime-container-start-intent','static-runtime-receipt-replace-intent','static-runtime-release-completed','static-runtime-rollout-verified'}
    deadline=time.monotonic()+timeout
    process=subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,bufsize=0)
    pending=b''
    def line():
        nonlocal pending
        while b'\n' not in pending:
            left=deadline-time.monotonic();need(left>0 and bool(select.select([process.stdout],[],[],left)[0]),'HOSTING_ROLLOUT_WORKER_TIMEOUT')
            chunk=os.read(process.stdout.fileno(),65536)
            need(bool(chunk),'HOSTING_ROLLOUT_WORKER_UNCONFIRMED');pending+=chunk;need(len(pending)<=2097152,'HOSTING_ROLLOUT_BRIDGE_SIZE')
        raw,pending=pending.split(b'\n',1);return json.loads(raw)
    def send(raw):
        view=memoryview(raw)
        while view:
            left=deadline-time.monotonic();need(left>0 and bool(select.select([],[process.stdin],[],left)[1]),'HOSTING_ROLLOUT_WORKER_TIMEOUT')
            n=os.write(process.stdin.fileno(),view[:4096]);need(n>0,'HOSTING_ROLLOUT_WORKER_UNCONFIRMED');view=view[n:]
    try:
        assert_fenced();send(payload)
        for _ in range(16384):
            message=line();need(isinstance(message,dict),'HOSTING_ROLLOUT_WORKER_FRAME')
            kind=message.get('kind')
            if kind=='fence':
                need(set(message)=={'kind'} and request['mode']!='plan','HOSTING_ROLLOUT_WORKER_FRAME')
                assert_fenced();send(b'ACK\n')
            elif kind=='event':
                need(set(message)=={'kind','event','detail'} and request['mode'] in ('apply','restore','resume') and message['event'] in events and isinstance(message['detail'],dict),'HOSTING_ROLLOUT_WORKER_EVENT')
                event=message['event'];detail=message['detail'];restoring=request['mode']=='restore'
                need(detail.get('restore') is restoring,'HOSTING_ROLLOUT_WORKER_EVENT')
                if event=='static-runtime-rollout-verified':
                    need(set(detail)=={'restore','planSha256'} and detail['planSha256']==request['sha256'],'HOSTING_ROLLOUT_WORKER_EVENT')
                elif event=='database-runtime-mutation-intent':
                    key=detail.get('projectId'),detail.get('objectSha256')
                    need(key in database_keys,'HOSTING_ROLLOUT_WORKER_DATABASE_EVENT')
                    receipt=database_keys[key];action=detail.get('action')
                    need(action in ('shadow-create','shadow-remove','canonical-rename','restart-policy-disable','restart-policy-restore','container-start','container-stop','original-remove') and
                         detail.get('name') in (receipt['container'],receipt['databaseRuntime']['relay']),'HOSTING_ROLLOUT_WORKER_DATABASE_EVENT')
                    fields={'projectId','objectSha256','restore','action','name'}|({'containerId'} if action!='shadow-create' else set())
                    need(set(detail)==fields and (action=='shadow-create' or isinstance(detail['containerId'],str) and re.fullmatch('[a-f0-9]{64}',detail['containerId'])),'HOSTING_ROLLOUT_WORKER_DATABASE_EVENT')
                else:
                    fields={'projectId','objectSha256','restore'}|({'containerId'} if event in ('static-runtime-container-remove-intent','static-runtime-container-start-intent') else set())
                    need(set(detail)==fields and (detail.get('projectId'),detail.get('objectSha256')) in keys,'HOSTING_ROLLOUT_WORKER_EVENT')
                    if 'containerId' in fields:need(isinstance(detail['containerId'],str) and re.fullmatch('[a-f0-9]{64}',detail['containerId']),'HOSTING_ROLLOUT_WORKER_EVENT')
                # Journal failure or a lost fence withholds permission.
                assert_fenced();record(event,detail);send(b'ACK\n')
            elif kind=='result':
                need(set(message)=={'kind','value'} and isinstance(message['value'],dict) and not pending,'HOSTING_ROLLOUT_WORKER_FRAME')
                process.stdin.close();need(process.wait(timeout=max(.1,deadline-time.monotonic()))==0,'HOSTING_ROLLOUT_WORKER_UNCONFIRMED')
                need(process.stdout.read()==b'','HOSTING_ROLLOUT_WORKER_TRAILING')
                assert_fenced();return message['value']
            elif kind=='blocked':
                # Only fixed tokens and a trusted source line may leave the
                # rootless planner; do not print the child frame on rejection.
                if set(message)=={'kind','code','error_type','location'}:
                    location=message['location']
                    need(message['code'] in (*ROLLOUT_DIAGNOSTIC_CODES,'UNCLASSIFIED') and message['error_type'] in ROLLOUT_DIAGNOSTIC_TYPES and
                         (location is None or isinstance(location,dict) and set(location)=={'module','line'} and location['module'] in ROLLOUT_DIAGNOSTIC_MODULES and type(location['line']) is int and 0<location['line']<=100000),
                         'HOSTING_ROLLOUT_WORKER_DIAGNOSTIC_SCOPE')
                    print('HOSTING_ROLLOUT_WORKER_DIAGNOSTIC='+json.dumps({k:message[k] for k in ('code','error_type','location')},sort_keys=True),flush=True)
                    raise RuntimeError('HOSTING_ROLLOUT_WORKER_BLOCKED:'+message['code'])
                raise RuntimeError('HOSTING_ROLLOUT_WORKER_BLOCKED')
            else:raise RuntimeError('HOSTING_ROLLOUT_WORKER_FRAME')
        raise RuntimeError('HOSTING_ROLLOUT_WORKER_EVENT_LIMIT')
    finally:
        if process.poll() is None:
            # A Docker operation interrupted after acknowledgement stays
            # ambiguous in the outer journal; do not retry it here.
            process.kill();process.wait()
        if not process.stdin.closed:process.stdin.close()
        process.stdout.close()


def static_rollout_worker(c,m,request,assert_fenced,record):
    """Run the migration under the exact current hosting service identity.
    The implementation comes from the root-owned deployment code, importing
    only the installed immutable production controller.
    """
    need(os.geteuid()==0,'HOSTING_ROLLOUT_ROOT_REQUIRED')
    p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'HOSTING_ROLLOUT_UID')
    code=P(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']))
    pins=old_controller_pins(code)
    source=P(__file__).resolve().with_name('hosting_static_rollout.py');safe_file(source,(0,))
    args=['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',STATIC_ROLLOUT_WORKER,str(code),source.read_text(),json.dumps([ROLLOUT_DIAGNOSTIC_MODULES,ROLLOUT_DIAGNOSTIC_CODES,ROLLOUT_DIAGNOSTIC_TYPES])]
    result=static_rollout_exchange(args,request,assert_fenced,record)
    need(old_controller_pins(code)==pins,'HOSTING_ROLLOUT_CONTROLLER_DRIFT')
    return result


def database_rollout_authority(plan,checks):
    """Validate a DB-aware root transition's independently pinned coverage.

    The checks callback must be supplied by the two-host coordinator: it
    proves both the retained Infra grants and the exact Web renewal service.
    This function does not authorize DB staging, binding or standalone use.
    """
    need(plan['version']==2 and callable(checks),'HOSTING_DB_ROLLOUT_AUTHORITY_REQUIRED')
    expected=plan.get('databaseCoverage')
    projects=sorted(k for k,e in plan['oldConfig']['projects'].items() if e['databaseRequired'])
    need(isinstance(expected,dict) and set(expected)=={'projects','sha256'} and expected['projects']==projects and
         len(projects)<=16 and isinstance(expected['sha256'],str) and re.fullmatch('[a-f0-9]{64}',expected['sha256']),
         'HOSTING_DB_ROLLOUT_COVERAGE_SCOPE')
    observed=checks(plan)
    need(isinstance(observed,dict) and set(observed)=={'owner','projects','sha256','webCoverageVerified'} and
         observed=={'owner':'independent',**expected,'webCoverageVerified':True},'HOSTING_DB_ROLLOUT_RENEWAL_UNCONFIRMED')


def database_rollout_attempts(plan,digest,events):
    """Reconstruct authorized mutation scope from the durable Infra journal.

    A worker acknowledges a release intent before making any Docker or receipt
    change. A missing completion is not evidence of no mutation: retain every
    acknowledged key, including an interrupted attempt. Do not trust a list
    of project IDs supplied by a recovery command or infer it from live state.
    """
    need(plan['version']==2 and sha(activation.canonical(plan))==digest and isinstance(events,list),'HOSTING_DB_RECOVERY_PLAN_PIN')
    keys=[(p['project'],r['digest']) for p in plan['projects'] for r in p['releases']]
    need(len(keys)==len(set(keys)),'HOSTING_DB_RECOVERY_PLAN_SCOPE')
    known=set(keys);attempted=set();completed=set();originals=False;current=None
    mutation_events={'database-runtime-mutation-intent','static-runtime-container-remove-intent',
                     'static-runtime-container-create-intent','static-runtime-container-start-intent',
                     'static-runtime-receipt-replace-intent','static-runtime-release-completed'}
    for e in events:
        need(isinstance(e,dict) and isinstance(e.get('event'),str) and isinstance(e.get('details'),dict),'HOSTING_DB_RECOVERY_JOURNAL')
        name=e['event'];d=e['details']
        if name=='static-runtime-originals-retained':
            need(not originals and set(d)=={'planSha256','policySha256','candidatePolicySha256'} and d['planSha256']==digest and
                 all(isinstance(d[k],str) and re.fullmatch('[a-f0-9]{64}',d[k]) for k in ('policySha256','candidatePolicySha256')),'HOSTING_DB_RECOVERY_ORIGINALS')
            originals=True
        elif name=='static-runtime-release-intent':
            key=(d.get('projectId'),d.get('objectSha256'))
            need(originals and set(d)=={'projectId','objectSha256','restore'} and d['restore'] is False and key in known,'HOSTING_DB_RECOVERY_RELEASE_INTENT')
            attempted.add(key);current=key;completed.discard(key)
        elif name in mutation_events:
            key=(d.get('projectId'),d.get('objectSha256'))
            need(originals and d.get('restore') is False and key==current and key in attempted and key not in completed,'HOSTING_DB_RECOVERY_UNACKNOWLEDGED_MUTATION')
            if name=='static-runtime-release-completed':completed.add(key);current=None
        elif name=='static-runtime-rollout-verified':
            need(originals and d=={'restore':False,'planSha256':digest} and completed==known,'HOSTING_DB_RECOVERY_INCOMPLETE')
    need(originals,'HOSTING_DB_RECOVERY_ORIGINALS_MISSING')
    return [key for key in keys if key in attempted]


def static_rollout_switch(c,m,plan,expected_digest,run_dir,assert_fenced,record,verify_routes,*,restore=False,attempted=(),resume=False,verify_database_renewal=None):
    """Internal policy selection transaction for an occupied static executor.
    External coordinator owns both deployment locks, drained public gateway
    traffic and the publication/Runner fences. A failed or ambiguous write
    keeps the original bytes and requires explicit journal-based restoration.
    """
    assert_fenced()
    need(os.geteuid()==0 and callable(record) and callable(verify_routes) and type(restore) is bool and type(resume) is bool and not (restore and resume),'HOSTING_ROLLOUT_SWITCH_SCOPE')
    raw_plan=json.dumps(plan,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()
    need(sha(raw_plan)==expected_digest and plan['version'] in (1,2) and (restore or resume or not attempted) and (not resume or plan['version']==2),'HOSTING_ROLLOUT_PLAN_PIN')
    old,new=plan['oldConfig'],plan['newConfig']
    need(old=={**new,'image':old['image'],'revision':old['revision']} and old['hostname']==m['HOSTS']['infra'][1] and old['publicDomain']==m['HOSTING_DOMAIN'] and bool(old['projects']),'HOSTING_ROLLOUT_POLICY_SCOPE')
    if plan['version']==2:database_rollout_authority(plan,verify_database_renewal)
    else:need(all(not e['databaseRequired'] for e in old['projects'].values()) and verify_database_renewal is None,'HOSTING_ROLLOUT_DATABASE_DENIED')
    activation.safe_root(run_dir,True)
    if plan['version']==2 and (resume or restore):
        journal=run_dir/'routine-journal.json';activation.safe_root(journal)
        history=json.loads(journal.read_bytes())
        need(history.get('schema')==1 and history.get('role')=='infra' and
             history.get('scope',{}).get('run_id')==run_dir.name and
             history.get('status') in ('running','blocked','interrupted-or-inactive'),
             'HOSTING_DB_RECOVERY_JOURNAL_SCOPE')
        authorized=database_rollout_attempts(plan,expected_digest,history.get('events'))
        need(list(attempted)==authorized,'HOSTING_DB_RECOVERY_ATTEMPT_SCOPE')
        attempted=authorized
    code=P(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']));pins=old_controller_pins(code)
    need(c.out(['systemctl','show',SERVICE,'-p','FragmentPath','--value'])==str(UNIT),'HOSTING_ROLLOUT_GATEWAY_IDENTITY')
    def fence():
        assert_fenced();need(old_controller_pins(code)==pins and c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value'])==str(code),'HOSTING_ROLLOUT_CONTROLLER_DRIFT')
        if plan['version']==2:database_rollout_authority(plan,verify_database_renewal)
    work=run_dir/'static-runtime-originals'
    safe_file(POLICY,(0,))
    old_policy={k:v for k,v in old.items() if k!='projects'};new_policy={k:v for k,v in new.items() if k!='projects'}
    if not restore and not resume:
        original=POLICY.read_bytes();need(json.loads(original)==old_policy and not os.path.lexists(work),'HOSTING_ROLLOUT_ORIGINAL_DRIFT')
        candidate=(json.dumps(new_policy,sort_keys=True,indent=2)+'\n').encode()
        fresh=static_rollout_worker(c,m,{'mode':'plan','image':new['image'],'revision':new['revision']},fence,record)
        need(fresh==plan,'HOSTING_ROLLOUT_LIVE_PLAN_DRIFT')
        fence();work.mkdir(mode=0o700);sync_dir(run_dir)
        for name,data in (('policy',original),('candidate-policy',candidate),('plan.json',raw_plan)):
            fd=os.open(work/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
            with os.fdopen(fd,'wb') as f:os.fchmod(f.fileno(),0o600);f.write(data);f.flush();os.fsync(f.fileno())
        sync_dir(work);record('static-runtime-originals-retained',{'planSha256':expected_digest,'policySha256':sha(original),'candidatePolicySha256':sha(candidate)})
    else:
        activation.safe_root(work,True)
        for name in ('policy','candidate-policy','plan.json'):activation.safe_root(work/name)
        original=(work/'policy').read_bytes();candidate=(work/'candidate-policy').read_bytes()
        need((work/'plan.json').read_bytes()==raw_plan and json.loads(original)==old_policy and json.loads(candidate)==new_policy and POLICY.read_bytes() in (original,candidate),'HOSTING_ROLLOUT_RESTORE_DRIFT')
    fence();state=c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])
    need(state=='active' or (restore or resume) and state=='inactive','HOSTING_ROLLOUT_GATEWAY_STATE')
    if state=='active':
        record('static-runtime-gateway-stop-intent',{'restore':restore});subprocess.run(['systemctl','stop',SERVICE],check=True,timeout=60)
    def stopped():
        fence();need(c.out(['systemctl','show',SERVICE,'-p','ActiveState','--value'])=='inactive','HOSTING_ROLLOUT_GATEWAY_NOT_STOPPED')
    stopped()
    target=old if restore else new
    result=static_rollout_worker(c,m,{'mode':'restore' if restore else 'resume' if resume else 'apply','plan':plan,'sha256':expected_digest,'attempted':list(attempted)},stopped,record)
    need(result=={'planSha256':expected_digest,'restored':restore,'image':target['image'],'revision':target['revision']},'HOSTING_ROLLOUT_WORKER_RESULT')
    stopped();before=POLICY.read_bytes();after=original if restore else candidate
    need(before in ((original,candidate) if restore or resume else (original,)),'HOSTING_ROLLOUT_POLICY_DRIFT')
    if before!=after:
        record('static-runtime-policy-select-intent',{'restore':restore,'sha256':sha(after)})
        replace_exact(POLICY,before,after,(0,))
    stopped();proof=static_rollout_worker(c,m,{'mode':'proof','plan':plan,'sha256':expected_digest,'restored':restore},stopped,record)
    need(proof=={'planSha256':expected_digest,'restored':restore,'image':target['image'],'revision':target['revision'],'activeProjects':len(old['projects'])},'HOSTING_ROLLOUT_SELECTED_PROOF')
    stopped();record('static-runtime-gateway-start-intent',{'restore':restore});subprocess.run(['systemctl','start',SERVICE],check=True,timeout=60)
    deadline=time.monotonic()+60
    while True:
        try:gateway_ready(c,m,{'new_controller':str(code)});break
        except (RuntimeError,subprocess.SubprocessError,IndexError):
            need(time.monotonic()<deadline,'HOSTING_ROLLOUT_GATEWAY_HEALTH_TIMEOUT');time.sleep(1)
    fence();need(verify_routes(plan,restore) is True,'HOSTING_ROLLOUT_PUBLIC_ROUTE_UNCONFIRMED')
    fence();need(POLICY.read_bytes()==after,'HOSTING_ROLLOUT_POLICY_DRIFT')
    record('static-runtime-switch-verified',{'restore':restore,'planSha256':expected_digest,'image':target['image']})
    return proof



def validate_static_stage_request(cfg,request,*,allow_rehearsal=False):
    """Exactly one already-prepared app + occupied static runtime candidate."""
    keys={'image','review','prepared','preparation_sha256','build_receipt_sha256'}
    rehearsal=isinstance(request,dict) and request.get('migration_rehearsal_only') is True
    need(isinstance(request,dict) and set(request)==(keys|{'migration_rehearsal_only'} if rehearsal else keys),'HOSTED_STAGE_REQUEST')
    redirect=bool(cfg.get('post_schema_plan') and cfg.get('runtime_policy',{}).get('redirect_transition') and cfg.get('runtime_policy',{}).get('shared_web') and cfg.get('runtime_policy',{}).get('ingress_signer_image'))
    need(cfg.get('app') and (cfg.get('runner') is None or redirect or cfg.get('runtime_policy',{}).get('coordinated_release') is True) and not cfg.get('hosting_plan'),'HOSTED_STAGE_RELEASE_SCOPE')
    if rehearsal:
        import application_update as app
        need(allow_rehearsal is True,'HOSTED_STAGE_REHEARSAL_NOT_BINDABLE')
        app.reviewed_routine_schema_plan(cfg.get('migration_plan'),cfg['release'])
    else:need(not cfg.get('migration_plan'),'HOSTED_STAGE_RELEASE_SCOPE')
    renewal=cfg.get('runtime_policy',{}).get('hosted_renewal',{})
    need(cfg['runtime_policy'].get('custom_domains') is True and renewal.get('paired_domains') is True and not renewal.get('refresh_service') and not renewal.get('billing_acl_upgrade'),'HOSTED_STAGE_RETAINED_RENEWAL_REQUIRED')
    def pin(ref):return isinstance(ref,str) and re.fullmatch(r'ghcr[.]io/jhector1/zoeskoul-publish-pilot@sha256:[a-f0-9]{64}',ref)
    review=request['review'];db=cfg['runtime_policy'].get('database_rollout')
    # A pure-additive migration rehearsal may carry a database-backed customer
    # runtime (the infra renewal coordinator verifies, never mutates, its lease).
    # The read-only rehearsal does not transition the hosted runtime; activation
    # still requires retain_published_runtimes.
    if db is not None:activation.database_rollout_policy(db)
    need(isinstance(review,dict) and set(review)=={'currentImage','currentRevision','projects','blockers','emptyExecutorScope','activationAuthorized'} and review['blockers']==(['DATABASE_LEASE_MAINTENANCE_REQUIRED'] if db else []) and review['emptyExecutorScope'] is False and review['activationAuthorized'] is False,'HOSTED_STAGE_REVIEW_SCOPE')
    need(pin(request['image']) and pin(review['currentImage']) and request['image']!=review['currentImage'] and re.fullmatch('[a-f0-9]{40}',review['currentRevision']) and review['currentRevision']!=cfg['release'],'HOSTED_STAGE_IMAGE_SCOPE')
    need(isinstance(request['prepared'],dict) and set(request['prepared'])=={'web','infra'} and all(isinstance(v,str) and re.fullmatch('[a-f0-9]{64}',v) for v in (*request['prepared'].values(),request['preparation_sha256'],request['build_receipt_sha256'])),'HOSTED_STAGE_PREPARATION_PIN')
    need(isinstance(review['projects'],list) and bool(review['projects']),'HOSTED_STAGE_PROJECT_SCOPE')
    seen=set()
    for project in review['projects']:
        need(set(project)=={'projectId','databaseRequired','retainedReleases'} and re.fullmatch('[A-Za-z0-9_-]{4,128}',project['projectId']) and project['projectId'] not in seen and type(project['databaseRequired']) is bool and (db is not None or not project['databaseRequired']),'HOSTED_STAGE_PROJECT_SCOPE')
        seen.add(project['projectId']);rows=project['retainedReleases']
        need(isinstance(rows,list) and bool(rows) and len({r['objectSha256'] for r in rows})==len(rows),'HOSTED_STAGE_RELEASE_INVENTORY')
        for row in rows:
            need(set(row)=={'objectSha256','sourceVersion','active','database','lifecycle','containerPresent'} and re.fullmatch('[a-f0-9]{64}',row['objectSha256']) and type(row['sourceVersion']) is int and row['sourceVersion']>0 and type(row['active']) is bool and type(row['database']) is bool and (db is not None or not row['database']) and (not row['active'] or row['database'] is project['databaseRequired']) and row['containerPresent'] is (row['active'] or row['database']) and row['lifecycle']==('running' if row['active'] or row['database'] else 'reclaimed'),'HOSTED_STAGE_RELEASE_SCOPE')
        need(sum(r['active'] for r in rows)==1,'HOSTED_STAGE_ACTIVE_COUNT')
    if db is not None:need(len(seen)==db['routes'] and sorted(p['projectId'] for p in review['projects'] if p['databaseRequired'])==db['databaseCoverage']['projects'],'HOSTED_STAGE_DATABASE_REVIEW_SCOPE')
    return request


def database_plan_container_scope(plan):
    """Validate the nonsecret DB plan envelope and exact old container scope.

    Not an activation authorization: the canonical runtime worker separately
    verifies each receipt, artifact, credential binding, mount and SQL probe.
    """
    need(plan['version']==2,'HOSTED_STAGE_DATABASE_PLAN_VERSION')
    old=plan['oldConfig'];coverage=plan.get('databaseCoverage')
    projects=sorted(k for k,e in old['projects'].items() if e['databaseRequired'])
    need(isinstance(coverage,dict) and set(coverage)=={'projects','sha256'} and
         coverage['projects']==projects and len(projects)<=16 and
         isinstance(coverage['sha256'],str) and re.fullmatch('[a-f0-9]{64}',coverage['sha256']),
         'HOSTED_STAGE_DATABASE_COVERAGE')
    rows=plan['projects'];need(len(rows)==len(old['projects']) and
         {row['project'] for row in rows}==set(old['projects']),'HOSTED_STAGE_DATABASE_PROJECT_SCOPE')
    pairs={};static_count=0
    for row in rows:
        releases=row['releases'];active=[r for r in releases if r['active']]
        need(len(active)==1 and len({r['digest'] for r in releases})==len(releases),'HOSTED_STAGE_DATABASE_RELEASE_SCOPE')
        for release in releases:
            receipt=json.loads(release['oldReceipt']);database='databaseRuntime' in receipt
            need(type(release['active']) is bool and
                 (not release['active'] or database is old['projects'][row['project']]['databaseRequired']) and
                 database==('databasePair' in release) and
                 release['lifecycle']['state']==('running' if release['active'] or database else 'reclaimed'),
                 'HOSTED_STAGE_DATABASE_RELEASE_SCOPE')
            if not database:
                static_count+=int(release['active']);continue
            pair=release['databasePair']
            need(isinstance(pair,dict) and set(pair)=={'targetSha256','appId','relayId','appRunning','relayRunning'} and
                 all(isinstance(pair[k],str) and re.fullmatch('[a-f0-9]{64}',pair[k]) for k in ('targetSha256','appId','relayId')) and
                 all(type(pair[k]) is bool for k in ('appRunning','relayRunning')) and
                 (not release['active'] or pair['appRunning'] and pair['relayRunning']),
                 'HOSTED_STAGE_DATABASE_PAIR_SCOPE')
            for id_key,running_key in (('appId','appRunning'),('relayId','relayRunning')):
                cid=pair[id_key];need(cid not in pairs,'HOSTED_STAGE_DATABASE_PAIR_DUPLICATE')
                pairs[cid]=pair[running_key]
    need(bool(pairs),'HOSTED_STAGE_DATABASE_PAIR_SCOPE')
    return pairs,static_count


def static_stage_plan_summary(plan):
    """Cross-check exact retained release identities without exporting receipts."""
    old=plan['oldConfig'];new=plan['newConfig']
    need(plan['version'] in (1,2) and old=={**new,'image':old['image'],'revision':old['revision']},'HOSTED_STAGE_PLAN_CONFIG')
    if plan['version']==2:database_plan_container_scope(plan)
    projects=[]
    for row in plan['projects']:
        releases=[]
        for release in row['releases']:
            receipt=json.loads(release['oldReceipt']);candidate=json.loads(release['newReceipt'])
            need(candidate=={**receipt,'image':new['image'],'revision':new['revision'],'imageId':plan['newImageId']} and receipt['image']==old['image'] and receipt['revision']==old['revision'] and receipt['imageId']==plan['oldImageId'],'HOSTED_STAGE_PLAN_RECEIPT')
            releases.append({'objectSha256':release['digest'],'sourceVersion':receipt['sourceVersion'],'active':release['active'],'database':'databaseRuntime' in receipt,'lifecycle':release['lifecycle']['state'],'containerPresent':release['active'] or 'databaseRuntime' in receipt})
        projects.append({'projectId':row['project'],'databaseRequired':old['projects'][row['project']]['databaseRequired'],'retainedReleases':releases})
    return {'currentImage':old['image'],'currentRevision':old['revision'],'projects':projects,'blockers':['DATABASE_LEASE_MAINTENANCE_REQUIRED'] if plan['version']==2 else [],'emptyExecutorScope':False,'activationAuthorized':False}


def static_stage_projects_sha256(plan,*,candidate=False):
    """Stable digest of the complete admission, fence and retained releases."""
    config=plan['newConfig' if candidate else 'oldConfig']
    projects={}
    for row in plan['projects']:
        pid=row['project'];need(pid not in projects,'HOSTED_STAGE_DUPLICATE_PROJECT')
        releases={}
        for release in row['releases']:
            digest=release['digest'];need(digest not in releases,'HOSTED_STAGE_DUPLICATE_RELEASE')
            releases[digest]={'receipt':json.loads(release['newReceipt' if candidate else 'oldReceipt']),'lifecycle':release['lifecycle']}
        projects[pid]={'admission':config['projects'][pid],'state':row['state'],'releaseSha256':sha(activation.canonical(releases))}
    need(set(projects)==set(config['projects']),'HOSTED_STAGE_PLAN_PROJECT_SCOPE')
    return sha(activation.canonical(projects))


def validate_static_stage_receipt(proof,cfg,request,result,expected,*,allow_rehearsal=False):
    """Consume the already-confirmed stage, independent of newer tool bytes."""
    validate_static_stage_request(cfg,request,allow_rehearsal=allow_rehearsal)
    need(isinstance(result,dict) and set(result)=={'receipt_sha256','plan_sha256','tool_sha256'} and all(isinstance(v,str) and re.fullmatch('[a-f0-9]{64}',v) for v in result.values()),'HOSTED_STAGE_RESULT_SCOPE')
    keys={'schema','kind','release','request','tool_sha256','retained_snapshot_sha256','plan_sha256','plan','activation_authorized'}
    need(isinstance(proof,dict) and set(proof)==keys and proof['schema']==1 and proof['kind']=='occupied-static-runtime-stage' and proof['activation_authorized'] is False and proof['release']==cfg and proof['request']==request and proof['tool_sha256']==result['tool_sha256'] and proof['plan_sha256']==result['plan_sha256'] and sha(activation.canonical(proof))==result['receipt_sha256'],'HOSTED_STAGE_RECEIPT_IDENTITY')
    plan=proof['plan'];db=cfg['runtime_policy'].get('database_rollout')
    need((plan['version']==2)==(db is not None) and (db is None or plan['databaseCoverage']==db['databaseCoverage']),'HOSTED_STAGE_DATABASE_PLAN_PIN')
    need(sha(activation.canonical(plan))==proof['plan_sha256'] and sha(activation.canonical(expected))==proof['retained_snapshot_sha256'],'HOSTED_STAGE_RECEIPT_PIN')
    need(static_stage_plan_summary(plan)==request['review'] and plan['newConfig']['image']==request['image'] and plan['newConfig']['revision']==cfg['release'],'HOSTED_STAGE_PLAN_DRIFT')
    need({r['project']:r['customHostnames'] for r in plan['projects']}=={k:v.get('customHostnames',[]) for k,v in expected['active'].items()},'HOSTED_STAGE_CUSTOM_DOMAIN_DRIFT')
    need(static_stage_projects_sha256(plan)==expected['projectsSha256'],'HOSTED_STAGE_RETAINED_RECEIPT_DRIFT')
    return plan


def read_static_stage_receipt(base,cfg,request,result,expected):
    """Read a root-private, content-addressed receipt, never an operator path."""
    need(isinstance(result,dict) and isinstance(result.get('receipt_sha256'),str) and re.fullmatch('[a-f0-9]{64}',result['receipt_sha256']),'HOSTED_STAGE_RESULT_SCOPE')
    root=base/'hosted-runtime-staged';activation.safe_root(root,True)
    path=root/(result['receipt_sha256']+'.json');activation.safe_root(path)
    need(path.stat().st_nlink==1 and 0<path.stat().st_size<=16*1024*1024,'HOSTED_STAGE_RECEIPT_FILE')
    return validate_static_stage_receipt(json.loads(path.read_bytes()),cfg,request,result,expected)


def validate_static_selected_snapshot(plan,expected,observed,*,restored=False,policy_sha256):
    """Check only the planned stable delta. Caller must also run canonical
    selected-runtime proof for exact names, mounts, artifact bytes and images.
    """
    fields={'active','projectsSha256','containers','controller','controllerPins','configSha256','gatewayProcessSha256'}
    need(set(expected)==set(observed)==fields,'HOSTED_SELECTED_SNAPSHOT_SCOPE')
    need(expected['active']==observed['active'] and set(expected['active'])=={r['project'] for r in plan['projects']},'HOSTED_SELECTED_ROUTES_DRIFT')
    need(expected['projectsSha256']==static_stage_projects_sha256(plan) and observed['projectsSha256']==static_stage_projects_sha256(plan,candidate=not restored),'HOSTED_SELECTED_RECEIPTS_DRIFT')
    need(all(expected[k]==observed[k] for k in ('controller','controllerPins')),'HOSTED_SELECTED_CONTROLLER_DRIFT')
    if not restored:
        candidate_policy={k:v for k,v in plan['newConfig'].items() if k!='projects'}
        need(policy_sha256==sha((json.dumps(candidate_policy,sort_keys=True,indent=2)+'\n').encode()),'HOSTED_SELECTED_POLICY_PIN')
    target_files={**expected['configSha256'],str(POLICY):policy_sha256}
    need(str(POLICY) in expected['configSha256'] and re.fullmatch('[a-f0-9]{64}',policy_sha256) and observed['configSha256']==target_files and (not restored or policy_sha256==expected['configSha256'][str(POLICY)]),'HOSTED_SELECTED_CONFIG_DRIFT')
    need(isinstance(observed['gatewayProcessSha256'],str) and re.fullmatch('[a-f0-9]{64}',observed['gatewayProcessSha256']) and (restored or observed['gatewayProcessSha256']!=expected['gatewayProcessSha256']),'HOSTED_SELECTED_GATEWAY_PROOF')
    old=expected['containers'];new=observed['containers']
    db_pairs,static_count=database_plan_container_scope(plan) if plan['version']==2 else ({},len(plan['projects']))
    count=len(db_pairs)+static_count
    need(len(old)==len(new)==count and (restored or not set(old)&set(new)),'HOSTED_SELECTED_CONTAINER_SCOPE')
    for rows,image in ((old,plan['oldImageId']),(new,plan['oldImageId' if restored else 'newImageId'])):
        need(all(re.fullmatch('[a-f0-9]{64}',cid) and isinstance(row,list) and len(row)==5 and row[0]==image and isinstance(row[1],str) and bool(row[1]) and type(row[2]) is bool and type(row[3]) is int and row[3]>=0 for cid,row in rows.items()),'HOSTED_SELECTED_CONTAINER_IDENTITY')
    need(set(db_pairs)<=set(old) and all(old[cid][2] is running for cid,running in db_pairs.items()) and
         all(row[2] for cid,row in old.items() if cid not in db_pairs) and
         sum(row[2] for row in new.values())==static_count+sum(db_pairs.values()),'HOSTED_SELECTED_CONTAINER_SCOPE')
    return observed


def prove_static_selected(c,m,cfg,plan,digest,expected,policy_sha256,assert_fenced,*,restored=False):
    """Prove the selected runtime and independent renewal against the staged
    snapshot after gateway restart. No customer requests or writes are made.
    """
    import renewal_coordinator as renewal
    need(sha(activation.canonical(plan))==digest,'HOSTED_STAGE_PLAN_DRIFT')
    assert_fenced()
    scope={'database_coverage':plan['databaseCoverage']} if plan['version']==2 else {}
    before=renewal.existing_infra(c,m,cfg,**scope)
    validate_static_selected_snapshot(plan,expected,before,restored=restored,policy_sha256=policy_sha256)
    proof=static_rollout_worker(c,m,{'mode':'proof','plan':plan,'sha256':digest,'restored':restored},assert_fenced,lambda *_:need(False,'HOSTED_SELECTED_UNEXPECTED_MUTATION'))
    target=plan['oldConfig' if restored else 'newConfig']
    need(proof=={'planSha256':digest,'restored':restored,'image':target['image'],'revision':target['revision'],'activeProjects':len(plan['projects'])},'HOSTED_SELECTED_RUNTIME_PROOF')
    assert_fenced()
    after=renewal.existing_infra(c,m,cfg,expected=before,**scope)
    need(after==before,'HOSTED_SELECTED_SNAPSHOT_DRIFT')
    return after


STATIC_SIGNED_PROBES=r"""import sys,json,time,hmac,hashlib,http.client
sys.path.insert(0,sys.argv[1])
import production_gateway as gateway,production_runtime as runtime
cfg,p=runtime.guard();hosts,path=json.loads(sys.argv[2]);key=gateway.read_edge_key()
assert key is not None
out={}
for public in hosts:
 origin='publish-origin.'+cfg['publicDomain'];stamp=str(int(time.time()))
 proof=hmac.new(key,gateway.edge_message(origin,public,'GET',path,stamp,False),hashlib.sha256).hexdigest()
 conn=http.client.HTTPConnection('127.0.0.1',gateway.PORT,timeout=8)
 try:
  conn.request('GET',path,headers={'Host':origin,'Connection':'close',gateway.EDGE_HOST:public,gateway.EDGE_TIME:stamp,gateway.EDGE_PROOF:proof})
  result=conn.getresponse()
  out[public]={'status':result.status,'html':result.getheader('Content-Type','').split(';',1)[0].strip().lower()=='text/html','location':result.getheader('Location')}
 finally:conn.close()
print(json.dumps(out,sort_keys=True))
"""


def static_route_targets(plan,expected):
    targets={}
    domain=plan['oldConfig']['publicDomain']
    for project,row in expected['active'].items():
        host=row['hostname'];suffix='.sites.zoebuild.test'
        need(host.endswith(suffix),'HOSTED_ROUTE_CANONICAL_SCOPE')
        canonical=host[:-len(suffix)]+'.'+domain
        custom=row.get('customHostnames',[]);redirect=row.get('redirectCustomHostname')
        need(redirect is None or redirect in custom,'HOSTED_ROUTE_REDIRECT_SCOPE')
        rules={source:(target,kind) for source,target,kind in row.get('domainRedirects',[])}
        for public in (canonical,*custom):
            need(isinstance(public,str) and len(public)<=253 and re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+',public) and public not in targets,'HOSTED_ROUTE_HOST_SCOPE')
            key=host if public==canonical else public
            if key in rules:
                target,kind=rules[key];targets[public]={'host':canonical if target==host else target,'external':kind=='external'}
            else:targets[public]=redirect if public in custom and redirect!=public else None
    need(bool(targets) and len(targets)<=32,'HOSTED_ROUTE_PROBE_SCOPE')
    return targets


def static_public_probe(host,path):
    """Public HTTPS only, no redirects, no cookies or credentials, no body.
    Resolve once and pin a globally routable address before TLS/SNI validation.
    """
    import socket,ssl,ipaddress,http.client
    addresses=socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)
    need(bool(addresses) and all(ipaddress.ip_address(row[4][0]).is_global for row in addresses),'HOSTED_ROUTE_PUBLIC_DNS_SCOPE')
    family,kind,proto,_,address=next((row for row in addresses if row[0]==socket.AF_INET),addresses[0])
    class Pinned(http.client.HTTPSConnection):
        def connect(self):
            raw=socket.socket(family,kind,proto);raw.settimeout(8)
            try:
                raw.connect(address);self.sock=self._context.wrap_socket(raw,server_hostname=host)
            except BaseException:raw.close();raise
    conn=Pinned(host,443,context=ssl.create_default_context(),timeout=8)
    try:
        conn.request('GET',path,headers={'Host':host,'Connection':'close','Cache-Control':'no-cache'})
        result=conn.getresponse()
        return {'status':result.status,'html':result.getheader('Content-Type','').split(';',1)[0].strip().lower()=='text/html','location':result.getheader('Location')}
    finally:conn.close()


def static_route_response(target,path,row):
    if target is None:return row['status']==200 and row['html'] is True
    if isinstance(target,dict):return row['status']==307 and row['location']=='https://'+target['host']+('/' if target['external'] else path)
    return row['status'] in (301,302,307,308) and row['location']=='https://'+target+path


def verify_static_routes(c,m,plan,expected,assert_fenced):
    import secrets
    targets=static_route_targets(plan,expected)
    path='/?zoebuild-edge-check='+secrets.token_hex(16)
    user,_=activation.rootless(c,'zoebuild-publish');need(user.pw_uid==m['HOSTING_UID'],'HOSTED_ROUTE_UID')
    code=P(c.out(['systemctl','show',SERVICE,'-p','WorkingDirectory','--value']))
    need(str(code)==expected['controller'] and old_controller_pins(code)==expected['controllerPins'],'HOSTED_ROUTE_CONTROLLER_DRIFT')
    args=['/usr/sbin/runuser','-u',user.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+user.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(user.pw_uid),'/usr/bin/python3','-I','-B','-c',STATIC_SIGNED_PROBES,str(code),json.dumps([list(targets),path])]
    assert_fenced()
    raw=subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=8*len(targets)+15)
    local=json.loads(raw);need(set(local)==set(targets),'HOSTED_ROUTE_SIGNED_SCOPE')
    for host,target in targets.items():
        assert_fenced()
        need(static_route_response(target,path,local[host]),'HOSTED_ROUTE_SIGNED_RESPONSE')
        need(static_route_response(target,path,static_public_probe(host,path)),'HOSTED_ROUTE_PUBLIC_RESPONSE')
    assert_fenced();return True


def stage_static_runtime_host(role,m,cfg,tool,request):
    """Cache an immutable candidate and pin the exact rollout plan. Never
    stop/recreate any customer container, change policy, or authorize activation.
    The existing root-owned deployment lock and app preparation remain required.
    """
    import socket
    import deploy as engine,checks as c,application_update_activation as act
    import renewal_coordinator as renewal
    validate_static_stage_request(cfg,request,allow_rehearsal=True)
    need(os.geteuid()==0 and role=='infra' and socket.gethostname()==m['HOSTS'][role][1] and re.fullmatch('[a-f0-9]{64}',tool),'HOSTED_STAGE_HOST_SCOPE')
    activation.safe_root(engine.BASE,True);fd=engine.lock(engine.BASE/'deployment.lock')
    try:
        act.routine_assert_no_other(engine,engine.BASE/'not-an-active-run')
        doc=act.routine_prepared(m,cfg,request['prepared'],role)
        evidence=doc['evidence'];expected=evidence['retained_hosting']
        need(evidence.get('renewal_retained_infra') is True and 'gateway_transition_preflight' not in evidence and bool(expected['active']),'HOSTED_STAGE_RETAINED_CONTROLLER_SCOPE')
        live=act.routine_live(m,cfg,role,doc)
        need(live['renewal_mode']=='retained' and live['admission_open'] is True and live['retained_active']==expected['active'],'HOSTED_STAGE_PREPARED_DRIFT')
        p,d=activation.rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'],'HOSTED_STAGE_UID')
        safe_file(POLICY,(0,));policy=json.loads(POLICY.read_bytes())
        review=request['review']
        need(policy['image']==review['currentImage'] and policy['revision']==review['currentRevision'],'HOSTED_STAGE_OLD_PIN')
        budget=policy['resourceBudget']
        reserve=budget['reserveDiskMiB']*1024**2;inodes=budget['reserveInodes']
        docker_root=P(c.out(d+['info','--format','{{.DockerRootDir}}']))
        need(docker_root.is_absolute() and docker_root.resolve(strict=True)==docker_root and docker_root.is_dir() and docker_root.stat().st_uid==p.pw_uid,'HOSTED_STAGE_DOCKER_ROOT')
        def disk(extra=0):
            for path in (docker_root,P(p.pw_dir)):
                st=os.statvfs(path);need(st.f_bavail*st.f_frsize>=reserve+extra and st.f_favail>=inodes,'HOSTED_STAGE_DISK_HEADROOM')
        def guard():
            need(renewal.existing_infra(c,m,cfg,expected)==expected,'HOSTED_STAGE_HOSTING_DRIFT')
        guard();disk()
        try:c.inspect(d,'image',request['image'])
        except subprocess.CalledProcessError:disk(5*1024**3)
        # Use the canonical digest/architecture/revision checked pull; no prune.
        c.configure({**m,'SHA':cfg['release'],'IMAGES':{**m['IMAGES'],'runtime':request['image']}})
        c.stage(d,'runtime');disk();guard()
        plan=static_rollout_worker(c,m,{'mode':'plan','image':request['image'],'revision':cfg['release']},guard,lambda *_:need(False,'HOSTED_STAGE_UNEXPECTED_MUTATION'))
        need(static_stage_plan_summary(plan)==review and plan['newConfig']['image']==request['image'] and plan['newConfig']['revision']==cfg['release'],'HOSTED_STAGE_PLAN_DRIFT')
        need({r['project']:r['customHostnames'] for r in plan['projects']}=={k:v.get('customHostnames',[]) for k,v in expected['active'].items()},'HOSTED_STAGE_CUSTOM_DOMAIN_DRIFT')
        need(static_stage_projects_sha256(plan)==expected['projectsSha256'],'HOSTED_STAGE_RETAINED_RECEIPT_DRIFT')
        # The full plan contains retained receipt bytes. Keep it in root-owned
        # private state, never send those bytes back over SSH or to stdout.
        digest=sha(activation.canonical(plan));guard()
        proof={'schema':1,'kind':'occupied-static-runtime-stage','release':cfg,'request':request,'tool_sha256':tool,'retained_snapshot_sha256':sha(activation.canonical(expected)),'plan_sha256':digest,'plan':plan,'activation_authorized':False}
        root=engine.BASE/'hosted-runtime-staged'
        if not root.exists():root.mkdir(mode=0o700);sync_dir(engine.BASE)
        activation.safe_root(root,True);pin=sha(activation.canonical(proof));path=root/(pin+'.json')
        validate_static_stage_receipt(proof,cfg,request,{'receipt_sha256':pin,'plan_sha256':digest,'tool_sha256':tool},expected,allow_rehearsal=True)
        if path.exists():activation.safe_root(path);need(engine.read(path)==proof,'HOSTED_STAGE_RECEIPT_DRIFT')
        else:engine.atomic(path,proof)
        print('UPDATE_HOSTED_PLAN_SHA256='+digest,flush=True)
        print('UPDATE_HOSTED_STAGE_SHA256='+pin,flush=True)
        print('UPDATE_HOSTED_STAGE_ROLE=PASS infra',flush=True)
    finally:os.close(fd)

def rollout_review(ns,cfg,parent,d,candidates):
    """Read-only inventory for an occupied runtime upgrade, not authorization.
    Report only release identities, lifecycle and architecture. The global
    image pin still applies to active and rollback receipts alike.
    """
    core=ns['runtime_core'];state=ns['state_io'];require=ns['require']
    image_id=core.verify_image(d,cfg['image'],cfg['revision'],production=True)
    projects=[];blockers=set()
    for project,entry in sorted(cfg['projects'].items()):
        root=ns['private_dir'](parent/project)
        selected=state.read_runtime(root,project)
        if os.path.lexists(root/'pending-admission.json') or selected['fence']=='0' or selected['intent']!=entry['operation']:
            blockers.add('PUBLICATION_OR_ADMISSION_IN_FLIGHT')
        activation=selected['activation'];active=activation['objectSha256'] if activation else None
        releases=[]
        if entry['databaseRequired']:blockers.add('DATABASE_LEASE_MAINTENANCE_REQUIRED')
        for path in sorted(root.iterdir()):
            if not core.HEX.fullmatch(path.name):continue
            ns['private_dir'](path)
            receipt=state.read_private(path/'receipt.json');life=ns['read_lifecycle'](path)
            require(receipt.get('projectId')==project and receipt.get('objectSha256')==path.name and receipt.get('runtimeKind')=='node-server-bundle-v1' and receipt.get('container')==core.deployment_name(path.name),'HOSTING_ROLLOUT_RECEIPT_IDENTITY')
            require(receipt.get('image')==cfg['image'] and receipt.get('revision')==cfg['revision'] and receipt.get('imageId')==image_id,'HOSTING_ROLLOUT_RECEIPT_PIN')
            database='databaseRuntime' in receipt
            if database or os.path.lexists(path/'database-runtime'):blockers.add('DATABASE_LEASE_MAINTENANCE_REQUIRED')
            lifecycle=life['state'] if life else 'legacy-retained'
            if lifecycle in ('reactivating','reclaiming'):blockers.add('RETAINED_LIFECYCLE_IN_FLIGHT')
            present=receipt['container'] in candidates
            if path.name==active:
                require(present,'HOSTING_ROLLOUT_ACTIVE_MISSING')
                # DB receipts need a separate lease-preserving rollout; do
                # not reconstruct credentials just to classify that blocker.
                if not database and not entry['databaseRequired']:
                    ns['verify_retained_runtime'](cfg,project,root,d,committed_only=True)
            elif present and not database:
                ns['verify_static_container'](ns['inspect_exact'](d,receipt['container']),path,receipt,image_id)
            releases.append({'objectSha256':path.name,'sourceVersion':receipt['sourceVersion'],'active':path.name==active,'database':database,'lifecycle':lifecycle,'containerPresent':present})
        require(active is None or any(r['active'] for r in releases),'HOSTING_ROLLOUT_ACTIVE_RECEIPT_MISSING')
        projects.append({'projectId':project,'databaseRequired':entry['databaseRequired'],'retainedReleases':releases})
    require(ns['read_config']()==cfg,'HOSTING_ROLLOUT_POLICY_DRIFT')
    return {'currentImage':cfg['image'],'currentRevision':cfg['revision'],'projects':projects,'blockers':sorted(blockers),'emptyExecutorScope':not bool(projects),'activationAuthorized':False}


def database_rollout_evidence(ns,cfg,parent,d,candidates):
    """Non-authorizing preflight of the current DB runtime and renewable grant.

    Only opaque receipt/identity fingerprints and bounded status codes leave
    this process. Never return Docker inspect data, DATABASE_URL, grant bytes,
    CA material, or generated HTTP responses. This is NOT a candidate switch.
    """
    import hashlib
    import production_runtime_grants as grants
    import production_route_grants as routes
    core=ns['runtime_core'];state=ns['state_io'];require=ns['require']
    db_runtime=ns['database_runtime']
    def digest(value):
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    rows=[]
    for pid,entry in sorted(cfg['projects'].items()):
        root=ns['private_dir'](parent/pid)
        selected=state.read_runtime(root,pid)
        active=selected['activation']['objectSha256'] if selected['activation'] else None
        releases=[]
        for path in sorted(root.iterdir()):
            if not core.HEX.fullmatch(path.name):continue
            receipt=state.read_private(path/'receipt.json')
            if 'databaseRuntime' in receipt or os.path.lexists(path/'database-runtime'):
                releases.append((path,receipt))
        if not entry['databaseRequired'] and not releases:continue
        row={'projectId':pid,'activeObjectSha256':active,'retainedDatabaseReleases':len(releases),
             'inactiveDatabaseReleases':sum(path.name!=active for path,_ in releases),
             'status':'blocked','reason':'DATABASE_ROLLOUT_SCOPE_UNVERIFIED'}
        try:
            require(entry['databaseRequired'] is True and selected['intent']==entry['operation'] and selected['fence']!='0' and
                    active==entry['operation']['target']['objectSha256'] and not os.path.lexists(root/'pending-admission.json'),
                    'DATABASE_ROLLOUT_SCOPE_UNVERIFIED')
            row['reason']='DATABASE_ROLLOUT_ACTIVE_RECEIPT'
            matches=[(path,receipt) for path,receipt in releases if path.name==active]
            require(len(matches)==1,'DATABASE_ROLLOUT_ACTIVE_RECEIPT')
            path,receipt=matches[0]
            ns['private_dir'](path);ns['private_dir'](path/'database-runtime')
            row['reason']='DATABASE_ROLLOUT_CONTAINER_SCOPE'
            require(receipt['projectId']==pid and receipt['objectSha256']==active and
                    receipt['container']==core.deployment_name(active) and
                    candidates.get(receipt['container'])==(active,ns['APP_RESOURCES']) and
                    candidates.get(db_runtime.name(active))==(active,ns['RELAY_RESOURCES']),
                    'DATABASE_ROLLOUT_CONTAINER_SCOPE')
            # Reuse the canonical validator: checks exact retained image,
            # application environment hash, sandbox mounts and live relay.
            row['reason']='DATABASE_ROLLOUT_RUNTIME_NOT_VERIFIED'
            info,db=ns['verify_retained_runtime'](cfg,pid,root,d,committed_only=True)
            require(db is not None,'DATABASE_ROLLOUT_RUNTIME_NOT_VERIFIED')
            relay=db.verify()
            row['reason']='DATABASE_ROLLOUT_GRANT_BINDING'
            grant=grants.read(root,entry);route=routes.read(root,entry)
            require(grant['phase']=='committed' and route['databaseRequired'] is True and
                    grant['activationToken']==route['activatedAt'] and all(grant[k]==route[k] for k in
                    ('projectId','ownerId','hostname','operationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256')) and
                    grants.source_binding(grant)==grants.retained_binding(root,entry),'DATABASE_ROLLOUT_GRANT_BINDING')
            row['reason']='DATABASE_ROLLOUT_EVIDENCE_DRIFT'
            require(state.read_runtime(root,pid)==selected and state.read_private(path/'receipt.json')==receipt and
                    ns['read_config']()==cfg,'DATABASE_ROLLOUT_EVIDENCE_DRIFT')
            # Recheck identities after the grant read: a relay restart while
            # sampling is not evidence that the same live runtime was kept.
            row['reason']='DATABASE_ROLLOUT_CONTAINER_DRIFT'
            for before,after in ((info,ns['inspect_exact'](d,receipt['container'])),(relay,db_runtime.inspect(d,db_runtime.name(active)))):
                require(after is not None and before['Id']==after['Id'] and before['Image']==after['Image'] and
                        before['State']['StartedAt']==after['State']['StartedAt'] and before['RestartCount']==after['RestartCount'] and
                        after['State']['Running'] and not any(after['State'].get(k) for k in ('Paused','Restarting','OOMKilled')),
                        'DATABASE_ROLLOUT_CONTAINER_DRIFT')
            row.update(status='current-runtime-verified',reason=None,receiptSha256=digest(receipt),
                       databaseBindingSha256=digest(grants.source_binding(grant)))
        except (RuntimeError,ValueError,OSError,KeyError,TypeError):
            # Deliberately do not relay exception text from Docker, generated
            # code or private runtime files.
            pass
        rows.append(row)
    return {'schema':1,'activationAuthorized':False,'candidateRuntimeVerified':False,
            'databaseQueriesVerified':False,'productionMutated':False,'projects':rows}


def database_renewal_scope(ns,cfg,parent,d,candidates,evidence):
    """Read actual acknowledged route and DB grant identities, never secrets."""
    import production_runtime_grants as grants,production_route_grants as routes
    import hashlib,json
    require=ns['require'];db_projects=sorted(k for k,e in cfg['projects'].items() if e['databaseRequired'])
    require(0<len(db_projects)<=len(cfg['projects'])<=16,'HOSTING_DATABASE_RENEWAL_SCOPE')
    verified={row['projectId']:row for row in evidence['projects']}
    require(set(db_projects)<=set(verified) and all(verified[k]['status']=='current-runtime-verified' for k in db_projects),'HOSTING_DATABASE_RENEWAL_UNVERIFIED')
    active={};rows=[]
    fields=('operationId','deploymentId','fence','sourceVersion','artifactHash','objectSha256','activatedAt','hostname')
    db_fields=('projectId','operationId','sourceOperationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256','activationToken','resourceId','allocationId','database','clusterSystemId','ownerId','hostname')
    for pid,entry in sorted(cfg['projects'].items()):
        root=ns['private_dir'](parent/pid);route=routes.read(root,entry)
        require(route['projectId']==pid and route['databaseRequired'] is entry['databaseRequired'],'HOSTING_DATABASE_RENEWAL_ROUTE')
        identity={k:route[k] for k in fields}
        if route['customHostnames'] or 'showZoeBuildBranding' in route or 'socialImagePath' in route or 'domainRedirects' in route:
            identity.update(customHostnames=sorted(route['customHostnames']),redirectCustomHostname=route.get('redirectCustomHostname'))
        for k in ('showZoeBuildBranding','socialImagePath','domainRedirects'):
            if k in route:identity[k]=route[k]
        active[pid]=identity
        if entry['databaseRequired']:
            grant=grants.read(root,entry)
            binding=grants.source_binding(grant);digest=hashlib.sha256(json.dumps(binding,sort_keys=True,separators=(',',':')).encode()).hexdigest()
            require(grant['phase']=='committed' and grant['activationToken']==route['activatedAt'] and all(grant[k]==route[k] for k in
                ('projectId','ownerId','hostname','operationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256')) and
                binding==grants.retained_binding(root,entry) and digest==verified[pid]['databaseBindingSha256'] and
                grant['objectSha256']==verified[pid]['activeObjectSha256'],'HOSTING_DATABASE_RENEWAL_BINDING')
            rows.append([grant[k] for k in db_fields])
    require(ns['read_config']()==cfg,'HOSTING_DATABASE_RENEWAL_CONFIG_DRIFT')
    return {'active':active,'databaseCoverage':{'projects':db_projects,'sha256':hashlib.sha256(json.dumps(rows,separators=(',',':')).encode()).hexdigest()}}


# Remote Web probe loads the existing canonical verifier in memory. No file
# installation, image pull, service start, grant renewal or database mutation.
DATABASE_RENEWAL_WEB_PROBE=r"""import json,os,socket,subprocess,sys,time
assert os.geteuid()==0 and socket.gethostname()==sys.argv[1]
scope=json.loads(sys.argv[3]);import renewal_enrollment as enrollment,renewal_web_proof as web
worker=enrollment.inspect('container',enrollment.WORKER)
worker_id=web.identity(worker);web.original_worker(worker_id)
row=enrollment.inspect('container',web.SERVICE);identity=web.identity(row)
ref=row['Config']['Image'];image=enrollment.inspect('image',ref)
revision=image['Config']['Labels']['org.opencontainers.image.revision']
env=enrollment.env_from_worker(worker,sys.argv[2])
web.verify(row,image,ref,revision,web.protected_environment(env),identity)
# Capability classification only: never substitute source presence for a live
# coverage acknowledgement. The script's bytes and inspect env remain private.
program="const fs=require('node:fs');const s=fs.readFileSync('scripts/zoebuild-hosted-renewal-service.cjs','utf8');console.log(s.includes('coverage-database')?'present':'absent')"
capability=enrollment.out(enrollment.D+['exec','--user','node',identity['id'],'node','-e',program],timeout=5).decode().strip()
assert capability in ('present','absent')
print('HOSTING_DATABASE_RENEWAL_WEB_PROTOCOL='+capability,flush=True)
if capability!='present':raise RuntimeError('HOSTING_DATABASE_RENEWAL_PROTOCOL_ABSENT')
deadline=time.monotonic()+12
while True:
 try:
  proof=web.retained_probe(ref,revision,env,identity,scope['routes'],scope['routeCoverage'],timeout=min(5,max(.001,deadline-time.monotonic())),database_count=scope['databaseCount'],database_coverage=scope['databaseCoverage'])
  web.original_worker(worker_id);break
 except (RuntimeError,ValueError,OSError,KeyError,subprocess.SubprocessError):
  if time.monotonic()>=deadline:raise RuntimeError('HOSTING_DATABASE_RENEWAL_WEB_UNCONFIRMED') from None
  time.sleep(.2)
print('HOSTING_DATABASE_RENEWAL_WEB_PROOF='+json.dumps({'image':ref,'revision':revision,'proof':proof},sort_keys=True),flush=True)
"""


def database_renewal_review_local(budget_file=None,*,expected_review=None):
    """Non-authorizing, bracketed compatibility proof of the retained service."""
    import inspect,shlex,deploy as engine,renewal_owner_transition as owner,renewal_enrollment,renewal_web_proof
    import release_preflight as preflight
    m=engine.manifest(engine.HERE/'release-v1.json')
    def sample():
        raw=resource_preflight_local(budget_file,True,capture=True,renewal_scope=True)
        need(preflight.marker(raw,'HOSTING_DATABASE_RENEWAL_OWNER')=='independent','HOSTING_DATABASE_RENEWAL_OWNER')
        if expected_review is not None:
            _,review=preflight.hosting_review(raw)
            need(review==expected_review,'HOSTING_DATABASE_RENEWAL_ROLLOUT_DRIFT')
        value=json.loads(preflight.marker(raw,'HOSTING_DATABASE_RENEWAL_SCOPE'))
        need(isinstance(value,dict) and set(value)=={'active','databaseCoverage'},'HOSTING_DATABASE_RENEWAL_SCOPE')
        return value
    scope=sample();projects=scope['databaseCoverage']['projects'];digest=scope['databaseCoverage']['sha256']
    if expected_review is not None:
        # Match the active publication and architecture in the immutable rollout
        # observation, not just the number of routes returned by Web.
        rows=expected_review['projects']
        need(set(scope['active'])=={p['projectId'] for p in rows} and
             projects==sorted(p['projectId'] for p in rows if p['databaseRequired']),
             'HOSTING_DATABASE_RENEWAL_ROLLOUT_SCOPE')
        for row in rows:
            selected=[r for r in row['retainedReleases'] if r['active']]
            identity=scope['active'][row['projectId']]
            need(len(selected)==1 and selected[0]['objectSha256']==identity['objectSha256'] and
                 selected[0]['sourceVersion']==identity['sourceVersion'] and
                 selected[0]['database'] is row['databaseRequired'],
                 'HOSTING_DATABASE_RENEWAL_ROLLOUT_SELECTION')
    coverage=owner.route_coverage(scope['active'],database_projects=projects)
    request={'routes':len(scope['active']),'routeCoverage':coverage,'databaseCount':len(projects),'databaseCoverage':digest}
    # Keep the canonical web verifier intact; the hosting facade exposes only
    # the exact file ownership validator used by protected_environment().
    files={'hosting_upgrade':'import os,stat\n'+inspect.getsource(need)+inspect.getsource(safe_file),
           'renewal_enrollment':P(renewal_enrollment.__file__).read_text(),
           'renewal_web_proof':P(renewal_web_proof.__file__).read_text()}
    loader="import sys,types\nfor name,source in "+repr(files)+".items():\n m=types.ModuleType(name);sys.modules[name]=m;exec(compile(source,name,'exec'),m.__dict__)\ntry:exec(compile("+repr(DATABASE_RENEWAL_WEB_PROBE)+",'database-renewal-web-probe','exec'),globals())\nexcept Exception as e:print('HOSTING_DATABASE_RENEWAL_WEB_BLOCKED='+type(e).__name__,file=sys.stderr,flush=True);sys.exit(1)"
    args=[m['HOSTS']['web'][1],str(m['PLATFORM_SYSTEM_ID']),json.dumps(request,separators=(',',':'))]
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in args)
    need(len(cmd.encode())<120000,'HOSTING_DATABASE_RENEWAL_COMMAND_SIZE')
    raw=engine.status_ssh(m,'web',cmd,capture=True)
    result=json.loads(preflight.marker(raw,'HOSTING_DATABASE_RENEWAL_WEB_PROOF'))
    need(set(result)=={'image','revision','proof'} and re.fullmatch(renewal_enrollment.REF,result['image']) and re.fullmatch('[a-f0-9]{40}',result['revision']),'HOSTING_DATABASE_RENEWAL_WEB_IDENTITY')
    owner.web_proof(result['proof'],'active',scope['active'],database_projects=projects,database_coverage=digest)
    need(sample()==scope,'HOSTING_DATABASE_RENEWAL_SCOPE_DRIFT')
    proof={'schema':1,'routes':request['routes'],'databaseCoverage':scope['databaseCoverage'],'routeCoverage':coverage,'renewalImage':result['image'],'renewalRevision':result['revision'],'serviceIdentity':result['proof']['container'],'activationAuthorized':False,'productionMutated':False}
    print('HOSTING_DATABASE_RENEWAL_COMPATIBILITY='+json.dumps(proof,sort_keys=True),flush=True)
    print('HOSTING_DATABASE_RENEWAL_COMPATIBILITY_STATUS=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)
    return proof


def resource_preflight_sources():
    # Reuse the canonical packager's exact inventory and hash checks. The two
    # V13C modules must be loaded together; the live predecessor lacks
    # dependency_transfer.verify_stream. Never install the candidate here.
    import runpy
    package=runpy.run_path(str(P(__file__).resolve().parent.parent/'package-hosting.py'))
    files=package['contents']()
    return json.dumps({name:{'source':files['controller/'+name+'.py'].decode('utf-8'),
                             'sha256':sha(files['controller/'+name+'.py'])}
                       for name in ('dependency_transfer','production_runtime')},separators=(',',':'))


RESOURCE_PREFLIGHT_LOAD=r"""import sys,json,os,pathlib,hashlib,types
sys.path.insert(0,sys.argv[1]);candidate=json.loads(sys.argv[2])
if set(candidate)!={'dependency_transfer','production_runtime'}:raise RuntimeError('HOSTING_PREFLIGHT_CANDIDATE_SCOPE')
for name in ('dependency_transfer','production_runtime'):
 entry=candidate[name]
 if set(entry)!={'source','sha256'} or hashlib.sha256(entry['source'].encode('utf-8')).hexdigest()!=entry['sha256']:raise RuntimeError('HOSTING_PREFLIGHT_CANDIDATE_PIN')
# Load the matching dependency module before any installed module imports it.
# All other imports remain in the installed root-owned closure.
name='dependency_transfer';module=types.ModuleType(name);module.__file__=name+'.py';sys.modules[name]=module
exec(compile(candidate[name]['source'],module.__file__,'exec'),module.__dict__)
ns={'__name__':'reviewed_resource_candidate'};exec(compile(candidate['production_runtime']['source'],'production_runtime.py','exec'),ns)
"""


def resource_preflight_local(budget_file=None,review_rollout=False,*,capture=False,renewal_scope=False):
    """Read-only host sample through the same strict deployment SSH transport.
    The reviewed candidate runtime and dependency module execute in memory as
    the restricted hosting identity. All other imports use the installed
    root-owned closure. No config or candidate files are installed."""
    import inspect,shlex,sys,deploy as engine
    m=engine.manifest(engine.HERE/'release-v1.json')
    budget=json.loads(P(budget_file).read_text()) if budget_file else None
    candidate=resource_preflight_sources()
    worker=RESOURCE_PREFLIGHT_LOAD+r"""
cfg,p=ns['guard']();d=ns['docker'](p.pw_uid);home=pathlib.Path(p.pw_dir);parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
if parent.is_dir():count,candidates=ns['capacity_inventory'](cfg,parent,d)
else:
 assert not ns['runtime_core'].command(d+['container','ls','-a','--format','{{.Names}}']).stdout.strip();count,candidates=0,{}
used=ns['resource_usage'](d,candidates);host=ns['host_resources'](parent if parent.is_dir() else home,d)
row={'projects':len(cfg['projects']),'retainedReleases':count,'allocatedContainers':len(candidates),'reserved':used,'host':host,'policyMode':'resource-budget' if 'resourceBudget' in cfg else 'legacy-count','currentResourceBudget':cfg.get('resourceBudget')}
budget=json.loads(sys.argv[3]);row['reviewedBudget']=budget;row['reviewedBudgetHeadroom']=None
if budget is not None:
 ns['validate_budget'](budget)
 try:ns['require_resource_headroom'](budget,used,host,{k:0 for k in used});row['reviewedBudgetHeadroom']=True
 except RuntimeError:row['reviewedBudgetHeadroom']=False
print('HOSTING_RESOURCE_PREFLIGHT='+json.dumps(row,sort_keys=True),flush=True)
if sys.argv[4]=='yes':
 exec(compile(sys.argv[5],'rollout_review','exec'),globals())
 print('HOSTING_RUNTIME_ROLLOUT_REVIEW='+json.dumps(rollout_review(ns,cfg,parent,d,candidates),sort_keys=True),flush=True)
 if any(e['databaseRequired'] for e in cfg['projects'].values()) or any(v[1]==ns['RELAY_RESOURCES'] for v in candidates.values()):
  evidence=database_rollout_evidence(ns,cfg,parent,d,candidates)
  print('HOSTING_DATABASE_ROLLOUT_EVIDENCE='+json.dumps(evidence,sort_keys=True),flush=True)
  if sys.argv[6]=='yes':
   print('HOSTING_DATABASE_RENEWAL_SCOPE='+json.dumps(database_renewal_scope(ns,cfg,parent,d,candidates,evidence),sort_keys=True),flush=True)
"""
    # Ship the exact snapshot helper rather than maintaining a second parser.
    from renewal_owner_transition import marker as renewal_owner_marker
    loader='import hashlib,json,os,pathlib,pwd,re,socket,stat,subprocess,sys\nP=pathlib.Path\nOWNER=P("/etc/zoebuild-hosting/renewal-owner")\n'+inspect.getsource(need)+'\n'+inspect.getsource(sha)+'\n'+inspect.getsource(admission_only_snapshot)+'\n'+inspect.getsource(renewal_owner_marker)+r"""
try:
 need(os.geteuid()==0 and socket.gethostname()==sys.argv[1],'HOSTING_PREFLIGHT_IDENTITY')
 p=pwd.getpwnam('zoebuild-publish');need(p.pw_uid==int(sys.argv[2]),'HOSTING_PREFLIGHT_UID')
 def out(a):return subprocess.check_output(a,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30).strip()
 service='zoebuild-committed-gateway.service';code=P(out(['systemctl','show',service,'-p','WorkingDirectory','--value']))
 need(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',str(code)) is not None and code.resolve(strict=True)==code and code.is_dir() and code.stat().st_uid==0 and not code.stat().st_mode&0o022 and out(['systemctl','is-active',service])=='active','HOSTING_PREFLIGHT_CONTROLLER')
 for f in code.iterdir():
  st=f.lstat();need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022 and not f.is_symlink(),'HOSTING_PREFLIGHT_CONTROLLER_FILE')
 try:
  snap=admission_only_snapshot(p.pw_dir,p.pw_uid);print('HOSTING_ADMISSION_ONLY_SNAPSHOT='+json.dumps({'projectCount':len(snap),'sha256':sha(json.dumps(snap,sort_keys=True,separators=(',',':')).encode())}),flush=True)
 except (RuntimeError,ValueError,OSError):print('HOSTING_ADMISSION_ONLY_SNAPSHOT=BLOCKED',flush=True)
 if sys.argv[8]=='yes':need(marker()==b'independent\n','HOSTING_DATABASE_RENEWAL_OWNER')
 subprocess.run(['/usr/sbin/runuser','-u',p.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+p.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(p.pw_uid),'/usr/bin/python3','-I','-B','-c',sys.argv[3],str(code),sys.argv[4],sys.argv[5],sys.argv[6],sys.argv[7],sys.argv[8]],check=True,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=120)
 if sys.argv[8]=='yes':
  need(marker()==b'independent\n','HOSTING_DATABASE_RENEWAL_OWNER')
  print('HOSTING_DATABASE_RENEWAL_OWNER=independent',flush=True)
 print('HOSTING_RESOURCE_PREFLIGHT=PASS NO_PRODUCTION_MUTATIONS=YES',flush=True)
except Exception as e:
 print('HOSTING_RESOURCE_PREFLIGHT_BLOCKED='+type(e).__name__,file=sys.stderr,flush=True);sys.exit(1)
"""
    args=[m['HOSTS']['infra'][1],str(m['HOSTING_UID']),worker,candidate,json.dumps(budget,separators=(',',':')),'yes' if review_rollout else 'no',inspect.getsource(rollout_review)+'\n'+inspect.getsource(database_rollout_evidence)+'\n'+inspect.getsource(database_renewal_scope),'yes' if renewal_scope else 'no']
    cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(x) for x in args)
    need(len(cmd.encode())<120000,'HOSTING_PREFLIGHT_COMMAND_SIZE')
    if capture:return engine.status_ssh(m,'infra',cmd,capture=True)
    return engine.ssh(m,'infra',cmd)



def database_rollout_evidence_selftest():
    import sys
    from types import SimpleNamespace as NS
    from unittest.mock import Mock,patch
    control=P(__file__).resolve().parents[2]/'publish-control'
    with tempfile.TemporaryDirectory() as temp:
        old_path=list(sys.path);sys.path.insert(0,str(control))
        try:
            import production_runtime_grants as grants,production_route_grants as routes
            project='project-fixture';obj='a'*64
            parent=P(temp);root=parent/project;directory=root/obj;directory.mkdir(parents=True)
            (directory/'database-runtime').mkdir()
            entry={'databaseRequired':True,'operation':{'target':{'objectSha256':obj}}}
            cfg={'projects':{project:entry}}
            state={'activation':{'objectSha256':obj},'fence':'1','intent':entry['operation']}
            receipt={'projectId':project,'objectSha256':obj,'container':'app','databaseRuntime':{'urlSha256':'b'*64}}
            identity={'projectId':project,'ownerId':'owner','hostname':'fixture.example.com','operationId':'operation','fence':'1',
                      'deploymentId':'depl','sourceVersion':1,'artifactHash':'c'*64,'objectSha256':obj,'snapshotSha256':'d'*64}
            route={**identity,'activatedAt':'token','databaseRequired':True}
            grant={**identity,'phase':'committed','activationToken':'token'}
            app={'Id':'e'*64,'Image':'sha256:'+'f'*64,'State':{'StartedAt':'start','Running':True},'RestartCount':0,
                 'Config':{'Env':['DATABASE_URL=fixture-secret-never-export']}}
            relay={**app,'Id':'1'*64}
            app_alloc={'cpuMillis':750};relay_alloc={'cpuMillis':500}
            candidates={'app':(obj,app_alloc),'relay':(obj,relay_alloc)}
            db=NS(verify=Mock(return_value=relay))
            # Canonical validators are mocked; the orchestration must never
            # call Docker mutation primitives or export their raw return data.
            core=NS(HEX=re.compile('[a-f0-9]{64}'),deployment_name=lambda _: 'app',command=Mock(side_effect=AssertionError('unexpected Docker call')))
            def read_private(path):return receipt
            ns={'runtime_core':core,'state_io':NS(read_runtime=lambda *_:state,read_private=read_private),
                'require':need,'database_runtime':NS(name=lambda _:'relay',inspect=Mock(return_value=relay)),
                'private_dir':lambda p:p,'APP_RESOURCES':app_alloc,'RELAY_RESOURCES':relay_alloc,
                'verify_retained_runtime':Mock(return_value=(app,db)),'read_config':lambda:cfg,'inspect_exact':Mock(return_value=app)}
            with patch.object(grants,'read',return_value=grant),patch.object(routes,'read',return_value=route),patch.object(grants,'source_binding',return_value=identity),patch.object(grants,'retained_binding',return_value=identity):
                def sample():return database_rollout_evidence(ns,cfg,parent,[],candidates)
                complete=sample();row=complete['projects'][0]
                assert row['status']=='current-runtime-verified' and row['reason'] is None
                assert row['retainedDatabaseReleases']==1 and row['inactiveDatabaseReleases']==0
                assert complete['activationAuthorized'] is False and complete['candidateRuntimeVerified'] is False and complete['productionMutated'] is False
                assert 'fixture-secret-never-export' not in json.dumps(complete)
                ns['verify_retained_runtime'].assert_called_once_with(cfg,project,root,[],committed_only=True)
                ns['database_runtime'].inspect.return_value={**relay,'RestartCount':1}
                assert sample()['projects'][0]['status']=='blocked'
                ns['database_runtime'].inspect.return_value=relay
                with patch.object(grants,'read',return_value={**grant,'activationToken':'wrong'}):
                    assert sample()['projects'][0]['status']=='blocked'
                with patch.object(grants,'retained_binding',return_value={'wrong':True}):
                    assert sample()['projects'][0]['status']=='blocked'
                candidates.pop('relay')
                assert sample()['projects'][0]['status']=='blocked'
                candidates['relay']=(obj,relay_alloc)
                ns['verify_retained_runtime'].side_effect=RuntimeError('fixture-secret-never-export')
                failed=sample()
                assert failed['projects'][0]['status']=='blocked' and 'fixture-secret-never-export' not in json.dumps(failed)
                assert not core.command.called
        finally:sys.path[:]=old_path
    print('HOSTING_DATABASE_ROLLOUT_EVIDENCE_SELF_TEST=PASS (credential redaction, grant binding, relay drift, no mutations; mocked runtime)')


def retained_platform_selftest():
    import contextlib,io,sys
    from unittest.mock import patch
    from types import SimpleNamespace as NS
    # Only the known transient condition can be resampled.
    with patch(__name__+'._check_no_publication_mutation_inflight',side_effect=[RuntimeError('HOSTING_RETAINED_MUTATION_IN_FLIGHT'),None]) as check, patch.object(time,'sleep') as sleep:
        no_publication_mutation_inflight(123,P('/opt/fixture'))
        assert check.call_count==2 and sleep.call_count==1
    with patch(__name__+'._check_no_publication_mutation_inflight',side_effect=RuntimeError('OTHER')) as check, patch.object(time,'sleep') as sleep:
        try:no_publication_mutation_inflight(123,P('/opt/fixture'))
        except RuntimeError as exc:assert str(exc)=='OTHER'
        else:raise AssertionError('unexpected success')
        assert check.call_count==1 and not sleep.called
    with patch(__name__+'._check_no_publication_mutation_inflight',side_effect=RuntimeError('HOSTING_RETAINED_MUTATION_IN_FLIGHT')) as check:
        try:no_publication_mutation_inflight(123,P('/opt/fixture'),timeout=0)
        except RuntimeError as exc:assert str(exc)=='HOSTING_RETAINED_MUTATION_IN_FLIGHT'
        else:raise AssertionError('unexpected success')
        assert check.call_count==1
    code=P('/opt/zoebuild-hosting-'+'a'*16);script=os.fsencode(str(code/'production_hosted_control.py'))
    args=[b'/usr/bin/python3',b'-B',script,b'--ssh']
    assert renewal_only(args,b'X=private\0SSH_ORIGINAL_COMMAND=renew-route-grant project-fixture\0',code)
    assert renewal_only(args,b'SSH_ORIGINAL_COMMAND=renewal-owner-status renewal-service\0',code)
    assert not renewal_only(args,b'SSH_ORIGINAL_COMMAND=renewal-owner-status project-fixture\0',code)
    assert renewal_only(args[:-1]+[b'renew-runtime-grant',b'project-fixture'],b'',code)
    for command in (b'fenced-ack project-fixture',b'commit-runtime project-fixture',b'renew-route-grant project-fixture extra',b'renew-route-grant -invalid',b'renew-route-grant project-fixture\0SSH_ORIGINAL_COMMAND=fenced-apply project-fixture'):
        assert not renewal_only(args,b'SSH_ORIGINAL_COMMAND='+command+b'\0',code)
    assert not renewal_only(args,b'',code)
    assert not renewal_only(args,b'SSH_ORIGINAL_COMMAND=renew-route-grant project-fixture\0',P('/opt/other'))
    # Actual fenced state, release receipt, canonical capacity inventory and
    # verification helpers, with Docker calls replaced by the existing fixture.
    control=P(__file__).resolve().parents[2]/'publish-control'
    old_path=list(sys.path);sys.path.insert(0,str(control))
    try:
        import production_runtime as r,publication_runtime as core
        from production_runtime_test import ProductionRuntime
        t=ProductionRuntime();t.setUp()
        try:
            t.run_prepare();r.write_admission(t.root,t.cfg['projects'][t.project])
            t.container.update(Id='a'*64,RestartCount=0);t.container['State']['StartedAt']='fixture-start';t.container['HostConfig']['RestartPolicy']['MaximumRetryCount']=0
            with patch.object(r,'read_config',return_value=t.cfg),patch.object(core,'command',side_effect=t.command),patch.object(core,'verify_image',return_value=t.image_id),patch.object(core,'smoke'):
                r.commit(t.cfg,t.project,t.base,t.root,t.d,io.BytesIO(json.dumps(t.op).encode()+b'\n'+t.raw))
            def snapshot(mode='retain'):
                output=io.StringIO()
                with patch.object(r,'guard',return_value=(t.cfg,NS(pw_dir=str(t.home),pw_uid=os.getuid()))),patch.object(r,'docker',return_value=t.d),patch.object(r,'read_config',return_value=t.cfg),patch.object(core,'command',side_effect=t.command),patch.object(core,'verify_image',return_value=t.image_id),patch.object(sys,'argv',['-c',str(control),mode]),contextlib.redirect_stdout(output):
                    try:exec(compile(RETAINED_SNAPSHOT_SOURCE,'retained-snapshot','exec'),{'__name__':'fixture'})
                    except SystemExit as e:assert e.code==0
                return json.loads(output.getvalue())
            def reject(fn):
                try:fn()
                except (RuntimeError,ValueError,KeyError,OSError):return
                raise AssertionError('retained snapshot accepted unsafe state')
            first=snapshot('verify');assert first==snapshot() and set(first['active'])=={t.project} and set(first['containers'])=={'a'*64}
            def review():
                with patch.object(r,'read_config',return_value=t.cfg),patch.object(core,'command',side_effect=t.command),patch.object(core,'verify_image',return_value=t.image_id):
                    _,candidates=r.capacity_inventory(t.cfg,t.root.parent,t.d)
                    return rollout_review(vars(r),t.cfg,t.root.parent,t.d,candidates)
            plan=review()
            assert not plan['activationAuthorized'] and not plan['emptyExecutorScope'] and not plan['blockers']
            assert plan['projects'][0]['retainedReleases'][0]['active'] and not plan['projects'][0]['databaseRequired']
            with patch.object(r,'verify_retained_runtime',return_value=(t.container,None)):
                t.cfg['projects'][t.project]['databaseRequired']=True
                try:assert review()['blockers']==['DATABASE_LEASE_MAINTENANCE_REQUIRED']
                finally:t.cfg['projects'][t.project]['databaseRequired']=False
            # An old pin is not silently accepted under the new global policy.
            read=r.state_io.read_private
            def bad_receipt(path,*args,**kwargs):
                value=read(path,*args,**kwargs)
                return {**value,'revision':'0'*40} if path.name=='receipt.json' else value
            with patch.object(r.state_io,'read_private',side_effect=bad_receipt):
                reject(review)
            (t.root/'pending-admission.json').write_text('{}')
            try:assert review()['blockers']==['PUBLICATION_OR_ADMISSION_IN_FLIGHT']
            finally:(t.root/'pending-admission.json').unlink()
            assert review()==plan
            print('HOSTING_RUNTIME_ROLLOUT_REVIEW_SELF_TEST=PASS (active receipt, DB and in-flight blockers, pin drift, no mutation; mocked Docker)')


            grant_dir=t.root/'runtime-grants';r.private_dir(grant_dir,True);(grant_dir/'fixture-grant.json').write_text('renewed');assert snapshot()==first
            import production_route_grants as routes
            now=time.time_ns()//1000000;identity=first['active'][t.project];entry=t.cfg['projects'][t.project]
            grant={**identity,'projectId':t.project,'ownerId':'owner-fixture','snapshotSha256':entry['snapshotSha256'],'databaseRequired':False,'customHostnames':['example.net','www.example.net'],'redirectCustomHostname':'www.example.net','issuedAtMs':now,'expiresAtMs':now+10000}
            routes.install(t.root,entry,grant);paired=snapshot();assert paired['active'][t.project]=={**identity,'customHostnames':grant['customHostnames'],'redirectCustomHostname':'www.example.net'} and paired['containers']==first['containers'] and paired['projectsSha256']==first['projectsSha256']
            routes.install(t.root,entry,{**grant,'redirectCustomHostname':'example.net','issuedAtMs':now+1,'expiresAtMs':now+10001});assert snapshot()['active'][t.project]['redirectCustomHostname']=='example.net'
            revoked={k:v for k,v in grant.items() if k!='redirectCustomHostname'};routes.install(t.root,entry,{**revoked,'customHostnames':[],'issuedAtMs':now+2,'expiresAtMs':now+10002});assert snapshot()==first
            pending=t.root/'pending-admission.json';pending.write_text('{}');reject(snapshot);pending.unlink()
            t.container['RestartCount']=1;assert snapshot()!=first;t.container['RestartCount']=0
            t.container['State']['Running']=False;reject(snapshot);t.container['State']['Running']=True
            t.container['State']['OOMKilled']=True;reject(snapshot);t.container['State'].pop('OOMKilled')
            t.cfg['projects'][t.project]['databaseRequired']=True;assert snapshot()=={'blocked':'HOSTING_RETAINED_DATABASE_LEASE_MAINTENANCE_REQUIRED'};t.cfg['projects'][t.project]['databaseRequired']=False
            unknown=t.root/'unexpected';unknown.mkdir();reject(snapshot);unknown.rmdir()
            assert snapshot()==first
            assert not any(x[1:3]==['rm','-f'] for x in t.commands) and sum(x[1]=='run' for x in t.commands)==1
        finally:t.doCleanups()
    finally:sys.path[:]=old_path
    print('HOSTING_RETAINED_PLATFORM_SELF_TEST=PASS (real fenced receipt and canonical inventory, renewal tolerance, process/receipt drift and unsupported DB lease denial; mocked Docker)')


def static_rollout_bridge_selftest():
    import sys
    from unittest.mock import patch
    from types import SimpleNamespace
    plan={'projects':[{'project':'project-fixture','releases':[{'digest':'a'*64}]}]}
    digest=sha(json.dumps(plan,sort_keys=True,separators=(',',':')).encode())
    request={'mode':'apply','plan':plan,'sha256':digest}
    event={'kind':'event','event':'static-runtime-release-intent','detail':{'projectId':'project-fixture','objectSha256':'a'*64,'restore':False}}
    def script(frame):
        return [sys.executable,'-I','-B','-c','import sys,json;json.loads(sys.stdin.readline());print(json.dumps('+repr({'kind':'fence'})+'),flush=True);assert sys.stdin.readline()=="ACK\\n";print(json.dumps('+repr(frame)+'),flush=True);assert sys.stdin.readline()=="ACK\\n";print(json.dumps({"kind":"result","value":{"fixture":True}}),flush=True)']
    observed=[]
    assert static_rollout_exchange(script(event),request,lambda:observed.append('fence'),lambda e,d:observed.append((e,d)),timeout=5)=={'fixture':True}
    assert observed==['fence','fence','fence',(event['event'],event['detail']),'fence']
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('unexpected rollout bridge success')
    reject(lambda:static_rollout_exchange(script(event),request,lambda:None,lambda *_:need(False,'JOURNAL_WRITE_FAILED'),timeout=5))
    bad={**event,'detail':{**event['detail'],'projectId':'unknown-project'}}
    reject(lambda:static_rollout_exchange(script(bad),request,lambda:None,lambda *_:need(False,'UNREVIEWED_EVENT'),timeout=5))
    print('HOSTING_STATIC_ROLLOUT_BRIDGE_SELF_TEST=PASS (real subprocess acknowledgement, journal failure and foreign release denial; no host access)')

    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp);policy=root/'runtime.json';unit=root/'gateway.service';run=root/'run';run.mkdir()
        code='/opt/zoebuild-hosting-'+'a'*16;old={'hostname':'infra','publicDomain':'example.com','image':'old','revision':'old','maxCandidates':2,'projects':{'project-fixture':{'databaseRequired':False}}}
        new={**old,'image':'new','revision':'new'};plan={'version':1,'oldConfig':old,'newConfig':new,'projects':[{'project':'project-fixture','releases':[]}]}
        digest=sha(json.dumps(plan,sort_keys=True,separators=(',',':')).encode());original=json.dumps({k:v for k,v in old.items() if k!='projects'}).encode();policy.write_bytes(original)
        m={'HOSTS':{'infra':('ignored','infra')},'HOSTING_DOMAIN':'example.com'}
        state={'gateway':'active','fail':False};events=[];calls=[]
        def out(args):
            if args[-2:]==['WorkingDirectory','--value']:return code
            if args[-2:]==['FragmentPath','--value']:return str(unit)
            if args[-2:]==['ActiveState','--value']:return state['gateway']
            raise AssertionError(args)
        def command(args,**kw):
            calls.append(args[1]);state['gateway']='inactive' if args[1]=='stop' else 'active'
        def worker(c,m,q,fence,record):
            fence()
            if q['mode']=='plan':return plan
            restoring=q.get('restored') if q['mode']=='proof' else q['mode']=='restore'
            target=old if restoring else new
            if q['mode']=='apply' and state['fail']:raise RuntimeError('candidate failure')
            result={'planSha256':digest,'restored':restoring,'image':target['image'],'revision':target['revision']}
            if q['mode']=='proof':
                assert json.loads(policy.read_bytes())['image']==target['image'];result['activeProjects']=1
            return result
        def replace(path,before,after,owners):
            assert path==policy and path.read_bytes()==before;path.write_bytes(after)
        with patch(__name__+'.POLICY',policy),patch(__name__+'.UNIT',unit),patch.object(os,'geteuid',return_value=0),patch.object(activation,'safe_root'),patch(__name__+'.safe_file'),patch(__name__+'.old_controller_pins',return_value={'fixture':'a'}),patch(__name__+'.static_rollout_worker',side_effect=worker),patch(__name__+'.replace_exact',side_effect=replace),patch(__name__+'.gateway_ready'),patch('subprocess.run',side_effect=command):
            c=SimpleNamespace(out=out)
            def record(e,d):events.append(e)
            def routes(p,restoring):assert state['gateway']=='active';return True
            result=static_rollout_switch(c,m,plan,digest,run,lambda:None,record,routes)
            assert result['image']=='new' and calls==['stop','start'] and json.loads(policy.read_bytes())['image']=='new'
            assert events.index('static-runtime-originals-retained')<events.index('static-runtime-gateway-stop-intent')<events.index('static-runtime-policy-select-intent')<events.index('static-runtime-gateway-start-intent')
            static_rollout_switch(c,m,plan,digest,run,lambda:None,record,routes,restore=True)
            assert policy.read_bytes()==original and calls==['stop','start','stop','start']
            second=root/'second';second.mkdir();state['fail']=True
            reject(lambda:static_rollout_switch(c,m,plan,digest,second,lambda:None,record,routes))
            assert state['gateway']=='inactive' and policy.read_bytes()==original and (second/'static-runtime-originals'/'plan.json').exists()
            static_rollout_switch(c,m,plan,digest,second,lambda:None,record,routes,restore=True)
            assert state['gateway']=='active' and policy.read_bytes()==original
            # A DB root transition is never authorized merely by a v2 plan.
            old['projects']['project-fixture']['databaseRequired']=True
            plan={**plan,'version':2,'databaseCoverage':{'projects':['project-fixture'],'sha256':'b'*64},'projects':[{'project':'project-fixture','releases':[{'digest':'d'*64}]}]}
            digest=sha(json.dumps(plan,sort_keys=True,separators=(',',':')).encode())
            third=root/'third';third.mkdir();before_calls=list(calls)
            reject(lambda:static_rollout_switch(c,m,plan,digest,third,lambda:None,record,routes))
            reject(lambda:static_rollout_switch(c,m,plan,digest,third,lambda:None,record,routes,verify_database_renewal=lambda p:{'owner':'worker',**p['databaseCoverage'],'webCoverageVerified':True}))
            assert calls==before_calls and not (third/'static-runtime-originals').exists()
            checks=[]
            def authority(p):
                checks.append(p['databaseCoverage'])
                return {'owner':'independent',**p['databaseCoverage'],'webCoverageVerified':True}
            reject(lambda:static_rollout_switch(c,m,plan,digest,third,lambda:None,record,routes,verify_database_renewal=authority))
            assert state['gateway']=='inactive' and policy.read_bytes()==original
            state['fail']=False
            original_event={'event':'static-runtime-originals-retained','details':{'planSha256':digest,'policySha256':sha(original),'candidatePolicySha256':sha((third/'static-runtime-originals'/'candidate-policy').read_bytes())}}
            intent={'event':'static-runtime-release-intent','details':{'projectId':'project-fixture','objectSha256':'d'*64,'restore':False}}
            (third/'routine-journal.json').write_text(json.dumps({'schema':1,'role':'infra','scope':{'run_id':third.name},'status':'blocked','events':[original_event,intent]}))
            reject(lambda:static_rollout_switch(c,m,plan,digest,third,lambda:None,record,routes,resume=True,attempted=[],verify_database_renewal=authority))
            static_rollout_switch(c,m,plan,digest,third,lambda:None,record,routes,resume=True,attempted=[('project-fixture','d'*64)],verify_database_renewal=authority)
            assert state['gateway']=='active' and json.loads(policy.read_bytes())['image']=='new' and len(checks)>3
    print('HOSTING_STATIC_ROLLOUT_TRANSACTION_SELF_TEST=PASS (original policy retention, fenced switch, failed candidate and explicit restore; mocked host operations)')


def selftest():
    static_rollout_bridge_selftest()
    retained_platform_selftest()
    database_rollout_evidence_selftest()
    old='/opt/zoebuild-hosting-'+'a'*16;new='/opt/zoebuild-hosting-'+'b'*16
    p={'hostname':'infra','image':'old','revision':'old','maxCandidates':3,'publicDomain':'example.site'};po=json.dumps(p).encode();u=(f'WorkingDirectory={old}\nExecStart=/usr/bin/python3 -B {old}/production_gateway.py\n').encode();a=(f'restrict,command="/usr/bin/python3 -B {old}/production_hosted_control.py --ssh" ssh-ed25519 public-key\n').encode()
    detail={'old_controller':old,'new_controller':new,'old_policy_sha256':sha(po),'gateway_unit_sha256':sha(u),'authorized_keys_sha256':sha(a),'old_runtime':'old','new_runtime':'new','candidate_policy':dict(p,image='new',revision='new'),'candidate_gateway_unit_sha256':sha(u.replace(old.encode(),new.encode())),'candidate_authorized_keys_sha256':sha(a.replace(old.encode(),new.encode()))}
    x=changes(detail,po,u,a);assert json.loads(x['policy'])==detail['candidate_policy'] and x['unit']==u.replace(old.encode(),new.encode()) and x['authorized_keys']==a.replace(old.encode(),new.encode())
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('HOSTING_EXPECTED_REJECTION')
    for d in (dict(detail,new_controller='/tmp/evil'),dict(detail,candidate_policy=dict(detail['candidate_policy'],maxCandidates=999)),dict(detail,candidate_authorized_keys_sha256='f'*64),dict(detail,candidate_gateway_unit_sha256='f'*64),dict(detail,old_policy_sha256='f'*64)):reject(lambda:changes(d,po,u,a))
    reject(lambda:changes(detail,po,u,a+b'changed'))
    renewal=(f'restrict,command="/usr/bin/python3 -B {old}/production_hosted_control.py --ssh-renewal" ssh-ed25519 renewal-fixture\n').encode()
    both=a+renewal;want=both.replace(old.encode(),new.encode())
    assert rewrite_control_keys(both,old,new)==want
    dual=dict(detail,authorized_keys_sha256=sha(both),candidate_authorized_keys_sha256=sha(want))
    assert changes(dual,po,u,both)['authorized_keys']==want
    for invalid in (renewal,a+a,a+renewal.replace(b'renewal-fixture',b'public-key'),a+renewal.replace(b'--ssh-renewal',b'--ssh-other'),a+renewal.replace(b'restrict,',b''),a+renewal.replace(old.encode(),new.encode())):
        reject(lambda:rewrite_control_keys(invalid,old,new))
    print('HOSTING_DUAL_FORCED_KEY_SELF_TEST=PASS (2 valid scopes, 6 negative cases; no host access)')
    from unittest.mock import patch
    with patch('subprocess.run') as run:reject(lambda:switch(None,{}, {},P('/unused'),lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
    budget={'memoryMiB':4096,'cpuMillis':6000,'pids':1000,'reserveMemoryMiB':1024,'reserveDiskMiB':5120,'reserveInodes':1024}
    admitted=dict(detail,upgrade_mode='admission-only-controller',new_runtime='old',candidate_policy=dict(p,resourceBudget=budget))
    assert json.loads(admitted_only_changes(admitted,po,u,a)['policy'])==admitted['candidate_policy']
    reject(lambda:admitted_only_changes(dict(admitted,candidate_policy=dict(admitted['candidate_policy'],revision='new')),po,u,a))
    reject(lambda:admitted_only_changes(dict(admitted,candidate_policy=dict(admitted['candidate_policy'],resourceBudget=dict(budget,pids=True))),po,u,a))
    with tempfile.TemporaryDirectory() as tmp:
        home=P(tmp).resolve();parent=home/'.zoeskoul'/'production-publish-v1'/'projects';project=parent/'project-fixture'
        assert admission_only_snapshot(home,os.getuid())=={}
        for d in (home/'.zoeskoul',parent.parent,parent,project):d.mkdir(mode=0o700)
        e={'host':'project.sites.zoebuild.test','operation':{'operationId':'operation-fixture','projectId':project.name,'expectedGeneration':'0','action':'publish','target':{}},'snapshotSha256':'a'*64,'databaseRequired':True}
        state={'version':1,'projectId':project.name,'fence':'0','intent':None,'activation':None}
        for name,raw in [('admission.json',json.dumps(e).encode()),('fenced-mode-v1',b'fenced-v1\n'),('fenced-active-v1.json',json.dumps(state).encode()),('activation.lock',b'')]:
            q=project/name;q.write_bytes(raw);q.chmod(0o600)
        snapshot=admission_only_snapshot(home,os.getuid());assert set(snapshot)=={project.name} and snapshot[project.name]['admission.json']==sha((project/'admission.json').read_bytes())
        assert admission_only_snapshot(home,os.getuid(),{project.name:'operation-fixture'})==snapshot
        for bad in ({},{project.name:'different'},{project.name:'operation-fixture','another-project':'other-operation'}):reject(lambda:admission_only_snapshot(home,os.getuid(),bad))
        for name in ('pending-admission.json','runtime-grants','a'*64):
            q=project/name;q.mkdir();reject(lambda:admission_only_snapshot(home,os.getuid()));q.rmdir()
        q=project/'fenced-active-v1.json';q.write_text(json.dumps(dict(state,fence='1')));reject(lambda:admission_only_snapshot(home,os.getuid()));q.write_text(json.dumps(state))
        q=project/'admission.json';q.chmod(0o644);reject(lambda:admission_only_snapshot(home,os.getuid()));q.chmod(0o600)
        with patch('subprocess.run') as run:reject(lambda:switch_admitted_only(None,{}, {},home,lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
    # Verify the exact same shared switch is used for admitted-only state, and
    # that its precondition probe precedes every live gateway mutation.
    from types import SimpleNamespace
    from unittest.mock import Mock
    with tempfile.TemporaryDirectory() as tmp:
        root=P(tmp).resolve();home=root/'publisher';home.mkdir();(home/'.ssh').mkdir()
        policy=root/'policy';unit=root/'unit';auth=home/'.ssh/authorized_keys'
        for path,raw in ((policy,po),(unit,u),(auth,a)):path.write_bytes(raw)
        c=Mock();c.out.side_effect=lambda args: str(unit) if 'FragmentPath' in args else old if 'WorkingDirectory' in args else 'inactive' if 'ActiveState' in args else 'active'
        events=[];probe=Mock(side_effect=lambda *_:events.append('candidate-probe'));installed=Mock(side_effect=lambda *_:events.append('installed-probe'))
        def replace(path,before,after,_owners):assert path.read_bytes()==before;path.write_bytes(after);events.append('file:'+path.name)
        with patch(__name__+'.POLICY',policy),patch(__name__+'.UNIT',unit),patch(__name__+'.safe_file'),patch(__name__+'.bundle_files',return_value={'controller.py':b'reviewed'}),patch(__name__+'.install_controller'),patch(__name__+'.replace_exact',side_effect=replace),patch(__name__+'.gateway_ready'),patch('subprocess.run',side_effect=lambda args,**kw:events.append('command:'+args[0]+':'+args[1])):
            result=switch_controller(c,{},admitted,root,SimpleNamespace(pw_dir=str(home),pw_uid=os.getuid()),lambda:None,lambda name,_:events.append(name),admitted_only_changes,probe,installed,{'admission_snapshot':snapshot})
        assert result==new and json.loads(policy.read_bytes())==admitted['candidate_policy'] and auth.read_bytes()==a.replace(old.encode(),new.encode())
        assert events.index('candidate-probe')<events.index('hosting-gateway-stop-intent')<events.index('file:policy')<events.index('installed-probe')<events.index('hosting-gateway-start-intent')<events.index('hosting-switch-verified')
        assert (root/'hosting-upgrade-originals'/'policy').read_bytes()==po
        restored=[];settings={'bundle_sha256':'a'*64};publisher=SimpleNamespace(pw_dir=str(home),pw_uid=os.getuid())
        detail_for_restore={**admitted,'old_controller_pins':{'fixture':'pin'},'admission_snapshot':snapshot}
        with patch(__name__+'.POLICY',policy),patch(__name__+'.UNIT',unit),patch.object(os,'geteuid',return_value=0),patch(__name__+'.assert_admitted_only',return_value=(publisher,[])),patch(__name__+'.no_control_inflight'),patch(__name__+'.controller_proof'),patch(__name__+'.old_controller_pins',return_value={'fixture':'pin'}),patch.object(activation,'safe_root'),patch(__name__+'.replace_exact',side_effect=replace),patch('subprocess.run') as run:
            reject(lambda:restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:need(False,'FENCE_REQUIRED'),lambda *_:None));assert not run.called
            with patch(__name__+'.assert_admitted_only',side_effect=RuntimeError('SNAPSHOT_CHANGED')):
                reject(lambda:restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:None,lambda *_:None));assert not run.called
            restore_admitted_only(c,{},detail_for_restore,root,root/'unused',settings,lambda:None,lambda name,_:restored.append(name))
        assert policy.read_bytes()==po and unit.read_bytes()==u and auth.read_bytes()==a and restored[-1]=='hosting-rollback-verified'
    print('HOSTING_ADMITTED_ROLLBACK_SELF_TEST=PASS (exact original files, prior fence, snapshot drift refusal; mocked host operations)')
    # Compile both exact payloads of the read-only command, without SSH.
    import deploy as engine,shlex
    with patch.object(engine,'ssh') as ssh:
        resource_preflight_local();ssh.assert_called_once();_,role,cmd=ssh.call_args.args;assert role=='infra'
        parts=shlex.split(cmd);assert parts[:5]==['sudo','/usr/bin/python3','-I','-B','-c'];compile(parts[5],'resource_preflight_loader','exec');compile(parts[8],'resource_preflight_worker','exec');sources=json.loads(parts[9]);assert set(sources)=={'dependency_transfer','production_runtime'};assert parts[10]=='null'
        for name,entry in sources.items():
            assert sha(entry['source'].encode())==entry['sha256'];compile(entry['source'],name+'.py','exec')
    print('HOSTING_ADMITTED_SWITCH_SEQUENCE_SELF_TEST=PASS (mocked shared switch, original retention, preflight payload syntax; no host access)')
    print('HOSTING_ADMITTED_ONLY_SELF_TEST=PASS (exact fence-zero state, resource policy delta, retained release and grant denials, external fence required; no host access)')
    print('HOSTING_UPGRADE_SELF_TEST=PASS (exact policy/unit/key changes, six negative cases, fence guard; no host access)')


if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(description='Read-only hosted resource and admission evidence')
    parser.add_argument('action',choices=('resource-preflight','self-test'))
    parser.add_argument('--budget-file')
    parser.add_argument('--rollout-review',action='store_true',help='read-only occupied runtime and rollback receipt review')
    parser.add_argument('--database-renewal-review',action='store_true',help='read-only two-host compatibility check for the retained independent service')
    args=parser.parse_args()
    if args.action=='self-test':selftest()
    elif args.database_renewal_review:database_renewal_review_local(args.budget_file)
    else:resource_preflight_local(args.budget_file,args.rollout_review)
