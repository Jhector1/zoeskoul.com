"""Private production candidate execution on an explicitly provisioned hosting host.

Reuse the fenced journal, immutable artifact/dependency materializer and Node
sandbox. Database access requires a separate scoped handoff and grant. Public
routing remains fenced. A private smoke receipt is not an activation receipt.
"""
import contextlib
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import sys
import tempfile

import control
import pilot
import hosted_application_http as app_http
import hosted_fenced_provider as fenced
import production_database_runtime as database_runtime
import production_runtime_grants as grants
from fenced_state import private_file, require, intent

CONFIG=Path('/etc/zoebuild-hosting/runtime.json')
HOSTING_USER='zoebuild-publish'
MAX_CANDIDATES=3
MAX_DEPENDENCY_BYTES=512*1024*1024
MAX_DEPENDENCY_ENTRIES=100_000


def parse_config(value):
    require(isinstance(value,dict) and set(value)=={'hostname','image','revision','publicDomain','maxCandidates','projects'},'HOSTING_CONFIG_SHAPE')
    require(isinstance(value['hostname'],str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,252}',value['hostname']),'HOSTING_HOSTNAME_INVALID')
    require(isinstance(value['image'],str) and pilot.IMAGE.fullmatch(value['image']) and isinstance(value['revision'],str) and re.fullmatch(r'[a-f0-9]{40}',value['revision']),'HOSTING_IMAGE_INVALID')
    app_http.validate_public_domain(value['publicDomain'])
    require(type(value['maxCandidates']) is int and 1<=value['maxCandidates']<=MAX_CANDIDATES,'HOSTING_CAPACITY_INVALID')
    projects=value['projects'];require(isinstance(projects,dict) and len(projects)<=value['maxCandidates'],'HOSTING_PROJECTS_INVALID')
    hosts=set()
    for project,entry in projects.items():
        require(isinstance(project,str) and pilot.ID.fullmatch(project) and isinstance(entry,dict) and set(entry)=={'host','operation','snapshotSha256','databaseRequired'},'HOSTING_PROJECT_INVALID')
        require(type(entry['databaseRequired']) is bool,'HOSTING_DATABASE_NETWORK_NOT_ADMITTED')
        app_http.application_origin(entry['host'],value['publicDomain'])
        require(entry['host'] not in hosts,'HOSTING_HOST_COLLISION');hosts.add(entry['host'])
        intent(entry['operation'],project)
        require(entry['operation']['action']=='publish' and entry['operation']['expectedGeneration']=='0' and isinstance(entry['snapshotSha256'],str) and pilot.HEX.fullmatch(entry['snapshotSha256']),'HOSTING_ADMISSION_INVALID')
    return value


def read_config():
    require(CONFIG.resolve(strict=True)==CONFIG,'HOSTING_CONFIG_PATH')
    for directory in CONFIG.parents:
        s=directory.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not (s.st_mode&0o022),'HOSTING_CONFIG_PARENT')
    fd=os.open(CONFIG,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not (s.st_mode&0o022) and s.st_nlink==1 and s.st_size<=65536,'HOSTING_CONFIG_FILE')
        policy=pilot.unique_json(f.read(65537))
    require(isinstance(policy,dict) and set(policy)=={'hostname','image','revision','publicDomain','maxCandidates'},'HOSTING_POLICY_SHAPE')
    return load_admissions(policy,Path(pwd.getpwnam(HOSTING_USER).pw_dir))


def guard():
    p=pwd.getpwnam(HOSTING_USER)
    require(os.getuid()==os.geteuid()==p.pw_uid and p.pw_uid>0,'HOSTING_IDENTITY_DENIED')
    cfg=read_config()
    require(socket.gethostname()==cfg['hostname'],'HOSTING_IDENTITY_DENIED')
    home=Path(p.pw_dir);require(home.resolve(strict=True)==home and home.is_dir() and home.stat().st_uid==p.pw_uid and not(home.stat().st_mode&0o022),'HOSTING_HOME_DENIED')
    os.umask(0o077)
    return cfg,p


def docker(uid):
    # No sudo, system Docker socket, daemon selection from the environment or pull.
    directory=Path('/run/user')/str(uid);sock=directory/'docker.sock'
    s=directory.lstat();require(directory.resolve(strict=True)==directory and stat.S_ISDIR(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o700,'HOSTING_SOCKET_DIRECTORY')
    s=sock.lstat();require(stat.S_ISSOCK(s.st_mode) and s.st_uid==uid and not(s.st_mode&0o002),'HOSTING_SOCKET_DENIED')
    d=['/usr/bin/docker','--host','unix://'+str(sock)]
    info=pilot.unique_json(pilot.command(d+['info','--format','{{json .}}']).stdout)
    verify_engine(info)
    return d


def verify_engine(info):
    require(isinstance(info,dict) and any(isinstance(v,str) and v.split(',')[0]=='name=rootless' for v in info.get('SecurityOptions',[])) and info.get('CgroupVersion')=='2' and info.get('CgroupDriver')=='systemd','HOSTING_ROOTLESS_CGROUP_REQUIRED')
    require(all(info.get(k) is True for k in ('MemoryLimit','SwapLimit','CpuCfsQuota','PidsLimit')),'HOSTING_RESOURCE_LIMITS_REQUIRED')


def private_dir(path,create=False):
    if create:path.mkdir(mode=0o700,exist_ok=True)
    s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,'HOSTING_PRIVATE_DIRECTORY')
    return path


def roots(home,project,create=False):
    require(isinstance(project,str) and pilot.ID.fullmatch(project),'HOSTING_PROJECT_INVALID')
    base=private_dir(private_dir(Path(home)/'.zoeskoul',create)/'production-publish-v1',create)
    parent=private_dir(base/'projects',create)
    return base,parent,parent/project


@contextlib.contextmanager
def capacity_lock(base):
    fd=os.open(base/'capacity.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        private_file(fd);fcntl.flock(fd,fcntl.LOCK_EX);yield
    finally:os.close(fd)


def load_admissions(policy,home):
    """Read immutable first-publication admissions. Missing state in an existing
    project root is an ambiguous failure, not an invitation to recreate it."""
    cfg=parse_config({**policy,'projects':{}})
    parent=home/'.zoeskoul'/'production-publish-v1'/'projects'
    for directory in (parent.parent.parent,parent.parent,parent):
        if not os.path.lexists(directory):return cfg
        private_dir(directory)
    for project in parent.iterdir():
        require(pilot.ID.fullmatch(project.name),'HOSTING_PROJECT_INVALID')
        private_dir(project)
        fd=os.open(project/'admission.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        with os.fdopen(fd,'rb') as f:
            private_file(f.fileno());raw=f.read(65537)
        require(len(raw)<=65536,'HOSTING_ADMISSION_TOO_LARGE')
        entry=pilot.unique_json(raw)
        # Initialization writes the fence and marker before the atomic receipt.
        # Actual command paths independently validate the fence under its lock.
        for name in (control.FENCED_MARKER,control.FENCED_STATE):
            st=(project/name).lstat();require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600,'HOSTING_ADMISSION_FENCE_MISSING')
        cfg['projects'][project.name]=entry
    return parse_config(cfg)


def admit(cfg,home,project,d,stream):
    """Only the restricted backend SSH key can submit this operation. The
    operator policy fixes image, domain and capacity; callers cannot alter it.
    Exact admission retry is read-only. No adoption of incomplete roots."""
    raw=stream.read(65537);require(len(raw)<=65536,'HOSTING_ADMISSION_TOO_LARGE')
    entry=pilot.unique_json(raw)
    parse_config({**cfg,'projects':{**cfg['projects'],project:entry}})
    base,parent,root=roots(home,project,True)
    with capacity_lock(base):
        current=read_config()
        require({k:v for k,v in current.items() if k!='projects'}=={k:v for k,v in cfg.items() if k!='projects'},'HOSTING_POLICY_CHANGED')
        if project in current['projects']:
            require(current['projects'][project]==entry,'HOSTING_ADMISSION_CONFLICT')
        else:
            proposed=parse_config({**current,'projects':{**current['projects'],project:entry}})
            require(not os.path.lexists(root),'HOSTING_PROJECT_ALREADY_EXISTS')
            check_capacity(current,parent,d)
            pilot.ROOT=private_dir(root,True)
            fenced.initialize({'projectId':project,'image':proposed['image'],'revision':proposed['revision']})
            fd,tmp=tempfile.mkstemp(prefix='.admission-',dir=root)
            try:
                with os.fdopen(fd,'w') as f:
                    json.dump(entry,f,separators=(',',':'),allow_nan=False);f.flush();os.fsync(f.fileno())
                os.replace(tmp,root/'admission.json');pilot.sync_directory(root);pilot.sync_directory(parent)
            finally:
                if os.path.lexists(tmp):os.unlink(tmp)
        op=entry['operation']
        return {'state':'runtime-admitted','projectId':project,'operationId':op['operationId'],'objectSha256':op['target']['objectSha256']}


def inspect_exact(d,name):
    # Docker inspect failure is not proof of absence. Only a successful list
    # with no exact name permits allocation or artifact cleanup.
    require(re.fullmatch(r'zoebuild-publish-pilot-[a-f0-9]{24}',name),'HOSTING_CONTAINER_NAME')
    names=pilot.command(d+['container','ls','-a','--filter','name=^/'+name+'$','--format','{{.Names}}']).stdout.decode().splitlines()
    require(names in ([],[name]),'HOSTING_CONTAINER_LIST_INVALID')
    if not names:return None
    records=pilot.unique_json(pilot.command(d+['container','inspect',name]).stdout)
    require(isinstance(records,list) and len(records)==1 and records[0].get('Name')=='/'+name,'HOSTING_CONTAINER_INSPECT_INVALID')
    return records[0]


def check_capacity(cfg,parent,d):
    candidates=set()
    count=0
    for project in parent.iterdir():
        require(project.name in cfg['projects'],'HOSTING_UNKNOWN_PROJECT_RETAINED');private_dir(project)
        for entry in project.iterdir():
            if pilot.HEX.fullmatch(entry.name):
                private_dir(entry);count+=1;candidates.add(pilot.deployment_name(entry.name))
                if (entry/'database-runtime').exists():candidates.add(database_runtime.name(entry.name))
            elif entry.name=='runtime-grants':private_dir(entry)
            else:require(entry.name in ('activation.lock','admission.json',control.FENCED_MARKER,control.FENCED_STATE),'HOSTING_UNRECONCILED_STATE')
    containers=pilot.command(d+['container','ls','-a','--format','{{.Names}}']).stdout.decode().splitlines()
    require(len(containers)==len(set(containers)) and all(re.fullmatch(r'(?:zoebuild-publish-pilot|zoebuild-db-relay)-[a-f0-9]{24}',n) for n in containers),'HOSTING_UNRECONCILED_CONTAINERS')
    require(set(containers)==candidates,'HOSTING_UNRECONCILED_CONTAINERS')
    require(count<cfg['maxCandidates'],'HOSTING_CAPACITY_EXHAUSTED')


def prepare(cfg,project,base,parent,root,d,stream):
    parse_config(cfg)
    entry=cfg['projects'][project]
    first=stream.readline(fenced.LIMIT+2)
    handoff=None
    if entry['databaseRequired']:
        require(first==database_runtime.FRAME_MAGIC,'HOSTING_DB_HANDOFF_REQUIRED')
        handoff=database_runtime.read_handoff(stream,entry)
        first=stream.readline(fenced.LIMIT+2)
    require(first==fenced.STREAM_MAGIC,'HOSTING_DEPENDENCY_STREAM_REQUIRED')
    op,raw=fenced.read_publish_stream({'projectId':project},stream)
    require(op==entry['operation'],'HOSTING_OPERATION_NOT_ADMITTED')
    identity,files=pilot.validate_bundle(raw,op['target']['objectSha256'])
    require(identity['projectId']==project and identity['sourceVersion']==op['target']['sourceVersion'] and identity['artifactSha256']==op['target']['artifactHash'] and identity['snapshotSha256']==entry['snapshotSha256'],'HOSTING_ARTIFACT_NOT_ADMITTED')
    deps=identity['runtimeDependencies']
    require(deps['treeBytes']<=MAX_DEPENDENCY_BYTES and deps['treeEntries']<=MAX_DEPENDENCY_ENTRIES,'HOSTING_DEPENDENCY_CAPACITY')
    pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
    require(pilot.ROOT==root,'HOSTING_ROOT_MISMATCH')
    origin=app_http.application_origin(entry['host'],cfg['publicDomain'])
    # One lock orders all capacity reservations; the existing project lock
    # prevents changing the activation fence while preparing a candidate.
    with capacity_lock(base):
        state=fenced.checked_runtime(pcfg)
        with state.locked() as directory:
            require(state._read(directory)['fence']=='0','HOSTING_FIRST_PUBLICATION_ONLY')
            check_capacity(cfg,parent,d)
            # Recheck the exact host admission and root-owned policy before materialization.
            require(read_config()==cfg,'HOSTING_ADMISSION_CHANGED')
            with contextlib.redirect_stdout(sys.stderr):
                if handoff is None:receipt=pilot._prepare_verified_release(d,cfg['image'],cfg['revision'],identity,files,stream,hosted_origin=origin,inspect_container=inspect_exact)
                else:
                    image_id=pilot.verify_image(d,cfg['image'],cfg['revision'],production=True)
                    db=database_runtime.DatabaseRuntime(root,entry,handoff,d,cfg['image'],image_id)
                    db.wait_binding()
                    receipt=pilot._prepare_verified_release(d,cfg['image'],cfg['revision'],identity,files,stream,hosted_origin=origin,inspect_container=inspect_exact,database_runtime=db)
    # No active pointer, routing grant, credentials or DB publication receipt.
    return {'state':'private-runtime-ready','projectId':project,'operationId':op['operationId'],'objectSha256':receipt['objectSha256'],'publicRouting':False,'databaseAdmitted':handoff is not None}


def commit(cfg,project,base,root,d,stream):
    """Commit the existing provider fence only after retained candidate proof.
    This is not a route grant. Only the platform CAS may complete publication.
    No recompilation, new container, database allocation or migration replay.
    """
    entry=cfg['projects'][project];op=entry['operation'];target=op['target']
    header=stream.readline(fenced.LIMIT+2)
    require(header.endswith(b'\n') and len(header)<=fenced.LIMIT+1 and pilot.unique_json(header)==op,'HOSTING_COMMIT_INTENT')
    raw=stream.read(pilot.MAX_OBJECT+1);identity,files=pilot.validate_bundle(raw,target['objectSha256'])
    require(identity['projectId']==project and identity['sourceVersion']==target['sourceVersion'] and identity['artifactSha256']==target['artifactHash'] and identity['snapshotSha256']==entry['snapshotSha256'],'HOSTING_COMMIT_ARTIFACT')
    directory=root/target['objectSha256'];origin=app_http.application_origin(entry['host'],cfg['publicDomain']);pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
    def prepared(expected):
        require(read_config()==cfg,'HOSTING_ADMISSION_CHANGED')
        info,db=verify_retained_runtime(cfg,project,root,d,identity,files)
        n=info['Name'][1:]
        with contextlib.redirect_stdout(sys.stderr):pilot.smoke(d,n,files,hosted_origin=origin)
        if db is not None:db.verify()
        require(read_config()==cfg,'HOSTING_ADMISSION_CHANGED')
        pilot.sync_directory(directory);pilot.sync_directory(root)
        return expected
    with capacity_lock(base):
        return fenced.checked_runtime(pcfg).apply(op,prepared)


def verify_retained_runtime(cfg,project,root,d,identity=None,files=None,committed_only=False):
    """Shared commit and serving identity check. No process-global ROOT mutation."""
    entry=cfg['projects'][project];target=entry['operation']['target']
    directory=private_dir(root/target['objectSha256']);origin=app_http.application_origin(entry['host'],cfg['publicDomain'])
    receipt=control.read_private(directory/'receipt.json')
    require(receipt.get('runtimeKind')=='node-server-bundle-v1' and receipt.get('projectId')==project and receipt.get('sourceVersion')==target['sourceVersion'] and receipt.get('artifactSha256')==target['artifactHash'] and receipt.get('objectSha256')==target['objectSha256'] and receipt.get('snapshotSha256')==entry['snapshotSha256'],'HOSTING_RETAINED_IDENTITY')
    if identity is not None:pilot.verify_retained_release(directory,identity,files,receipt)
    else:
        for name in ('dist','node_modules'):
            path=directory/name;st=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o555,'HOSTING_RETAINED_MOUNT')
    image_id=pilot.verify_image(d,cfg['image'],cfg['revision'],production=True)
    n=pilot.deployment_name(target['objectSha256']);require(receipt['image']==cfg['image'] and receipt['revision']==cfg['revision'] and receipt['imageId']==image_id and receipt['container']==n and receipt.get('hostedOrigin')==origin,'HOSTING_COMMIT_RECEIPT')
    info=inspect_exact(d,n)
    db=None
    if entry['databaseRequired']:
        # Reconstruct only from the exact retained private candidate. No
        # vault access, credential resend or untrusted app-provided input.
        require(info is not None,'HOSTING_COMMIT_CONTAINER')
        g=grants.read(root,entry);bridge=directory/'database-runtime'
        if committed_only:require(g['phase']=='committed','HOSTING_DB_COMMITTED_GRANT_REQUIRED')
        target_cfg=control.read_private(bridge/'target.json',200000)['target']
        envs=[v for v in info['Config']['Env'] if v.startswith('DATABASE_URL=')];require(len(envs)==1,'HOSTING_COMMIT_DB_URL')
        match=re.fullmatch(r'postgresql://'+g['database']+r'_r:([a-f0-9]{64})@localhost:5432/'+g['database']+r'\?host=%2Frun%2Fzoe-app-db%2Fcurrent&sslmode=disable',envs[0][len('DATABASE_URL='):]);require(match,'HOSTING_COMMIT_DB_URL')
        handoff={**{k:g[k] for k in ('resourceId','allocationId','clusterSystemId','database')},**{k:target_cfg[k] for k in ('host','port','caPem','username')},'password':match[1]}
        db=database_runtime.DatabaseRuntime(root,entry,handoff,d,cfg['image'],image_id)
        require(receipt.get('databaseRuntime')==db.metadata(),'HOSTING_COMMIT_DB_RECEIPT')
    else:require('databaseRuntime' not in receipt,'HOSTING_COMMIT_DB_UNEXPECTED')
    if db is None:pilot.verify_container(info,directory/'dist',target['objectSha256'],image_id,True,directory/'node_modules',origin)
    else:pilot.verify_container(info,directory/'dist',target['objectSha256'],image_id,True,directory/'node_modules',origin,db)
    return info,db
