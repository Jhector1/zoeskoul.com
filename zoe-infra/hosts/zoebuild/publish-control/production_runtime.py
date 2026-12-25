"""Private production candidate execution on an explicitly provisioned hosting host.

Reuse the fenced journal, immutable artifact/dependency materializer and Node
sandbox. Database access requires a separate scoped handoff and grant. Public
routing remains fenced. A private smoke receipt is not an activation receipt.
"""
import contextlib
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import sys
import tempfile
import time

import publication_state as state_io
from dependency_transfer import verify_stream
import publication_runtime as runtime_core
import hosted_application_http as app_http
import production_database_runtime as database_runtime
import production_runtime_grants as grants
from fenced_state import private_file, require, intent

CONFIG=Path('/etc/zoebuild-hosting/runtime.json')
HOSTING_USER='zoebuild-publish'
# Legacy policy is kept for already-installed controllers; reviewed resource
# policies replace the count gate without silently changing old host budgets.
MAX_CANDIDATES=3
MIB=1024**2
APP_RESOURCES={'memoryMiB':512,'cpuMillis':750,'pids':96}
RELAY_RESOURCES={'memoryMiB':128,'cpuMillis':500,'pids':48}
BUDGET_FIELDS={'memoryMiB','cpuMillis','pids','reserveMemoryMiB','reserveDiskMiB','reserveInodes'}
POLICY_FIELDS={'hostname','image','revision','publicDomain','maxCandidates'}
LIFECYCLE_FILE='lifecycle-v1.json'
LIFECYCLE_STATES={'running','reclaiming','reclaimed','reactivating'}
LIFECYCLE_REASONS={'prepared','reactivated','inactive-release','unpublished'}


def validate_budget(budget):
    require(isinstance(budget,dict) and set(budget)==BUDGET_FIELDS,'HOSTING_RESOURCE_POLICY_SHAPE')
    require(all(type(v) is int and 0<v<=2**31-1 for v in budget.values()),'HOSTING_RESOURCE_POLICY_VALUE')
    require(all(budget[k]>=APP_RESOURCES[k] for k in APP_RESOURCES) and budget['reserveMemoryMiB']>=1024 and budget['reserveDiskMiB']>=5120 and budget['reserveInodes']>=1024,'HOSTING_RESOURCE_POLICY_FLOOR')
    return budget
MAX_DEPENDENCY_BYTES=512*1024*1024
MAX_DEPENDENCY_ENTRIES=100_000


def parse_config(value):
    require(isinstance(value,dict) and set(value) in (POLICY_FIELDS|{'projects'},POLICY_FIELDS|{'projects','resourceBudget'}),'HOSTING_CONFIG_SHAPE')
    require(isinstance(value['hostname'],str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]{0,252}',value['hostname']),'HOSTING_HOSTNAME_INVALID')
    require(isinstance(value['image'],str) and runtime_core.IMAGE.fullmatch(value['image']) and isinstance(value['revision'],str) and re.fullmatch(r'[a-f0-9]{40}',value['revision']),'HOSTING_IMAGE_INVALID')
    app_http.validate_public_domain(value['publicDomain'])
    require(type(value['maxCandidates']) is int and 1<=value['maxCandidates']<=MAX_CANDIDATES,'HOSTING_CAPACITY_INVALID')
    if 'resourceBudget' in value:validate_budget(value['resourceBudget'])
    projects=value['projects'];require(isinstance(projects,dict) and ('resourceBudget' in value or len(projects)<=value['maxCandidates']),'HOSTING_PROJECTS_INVALID')
    hosts=set()
    for project,entry in projects.items():
        require(isinstance(project,str) and runtime_core.ID.fullmatch(project) and isinstance(entry,dict) and set(entry)=={'host','operation','snapshotSha256','databaseRequired'},'HOSTING_PROJECT_INVALID')
        require(type(entry['databaseRequired']) is bool,'HOSTING_DATABASE_NETWORK_NOT_ADMITTED')
        app_http.application_origin(entry['host'],value['publicDomain'])
        require(entry['host'] not in hosts,'HOSTING_HOST_COLLISION');hosts.add(entry['host'])
        intent(entry['operation'],project)
        require(isinstance(entry['snapshotSha256'],str) and runtime_core.HEX.fullmatch(entry['snapshotSha256']),'HOSTING_ADMISSION_INVALID')
    return value


def read_config():
    require(CONFIG.resolve(strict=True)==CONFIG,'HOSTING_CONFIG_PATH')
    for directory in CONFIG.parents:
        s=directory.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not (s.st_mode&0o022),'HOSTING_CONFIG_PARENT')
    fd=os.open(CONFIG,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    with os.fdopen(fd,'rb') as f:
        s=os.fstat(f.fileno());require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not (s.st_mode&0o022) and s.st_nlink==1 and s.st_size<=65536,'HOSTING_CONFIG_FILE')
        policy=runtime_core.unique_json(f.read(65537))
    require(isinstance(policy,dict) and set(policy) in (POLICY_FIELDS,POLICY_FIELDS|{'resourceBudget'}),'HOSTING_POLICY_SHAPE')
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
    info=runtime_core.unique_json(runtime_core.command(d+['info','--format','{{json .}}']).stdout)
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
    require(isinstance(project,str) and runtime_core.ID.fullmatch(project),'HOSTING_PROJECT_INVALID')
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
        require(runtime_core.ID.fullmatch(project.name),'HOSTING_PROJECT_INVALID')
        private_dir(project)
        fd=os.open(project/'admission.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        with os.fdopen(fd,'rb') as f:
            private_file(f.fileno());raw=f.read(65537)
        require(len(raw)<=65536,'HOSTING_ADMISSION_TOO_LARGE')
        entry=runtime_core.unique_json(raw)
        # Initialization writes the fence and marker before the atomic receipt.
        # Actual command paths independently validate the fence under its lock.
        for name in (state_io.FENCED_MARKER,state_io.FENCED_STATE):
            st=(project/name).lstat();require(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o600,'HOSTING_ADMISSION_FENCE_MISSING')
        cfg['projects'][project.name]=entry
    return parse_config(cfg)


def write_admission(root,entry,name='admission.json'):
    require(name in ('admission.json','pending-admission.json'),'HOSTING_ADMISSION_NAME')
    fd,tmp=tempfile.mkstemp(prefix='.admission-',dir=root)
    try:
        with os.fdopen(fd,'w') as f:
            json.dump(entry,f,separators=(',',':'),allow_nan=False);f.flush();os.fsync(f.fileno())
        os.replace(tmp,root/name);runtime_core.sync_directory(root)
    finally:
        if os.path.lexists(tmp):os.unlink(tmp)


def read_lifecycle(directory):
    path=directory/LIFECYCLE_FILE
    if not os.path.lexists(path):return None
    value=state_io.read_private(path)
    require(isinstance(value,dict) and set(value)=={'version','objectSha256','container','state','sequence','operationId','fence','reason'},'HOSTING_LIFECYCLE_SHAPE')
    require(value['version']==1 and value['objectSha256']==directory.name and runtime_core.HEX.fullmatch(value['objectSha256']) and value['container']==runtime_core.deployment_name(directory.name),'HOSTING_LIFECYCLE_IDENTITY')
    require(value['state'] in LIFECYCLE_STATES and type(value['sequence']) is int and 0<=value['sequence']<2**63 and isinstance(value['operationId'],str) and runtime_core.ID.fullmatch(value['operationId']) and isinstance(value['fence'],str) and re.fullmatch(r'(?:0|[1-9][0-9]{0,18})',value['fence']) and value['reason'] in LIFECYCLE_REASONS,'HOSTING_LIFECYCLE_VALUE')
    return value


def write_lifecycle(directory,state,operation,reason):
    require(state in LIFECYCLE_STATES and reason in LIFECYCLE_REASONS,'HOSTING_LIFECYCLE_TRANSITION')
    previous=read_lifecycle(directory);sequence=0 if previous is None else previous['sequence']+1
    require(previous is None or previous['objectSha256']==directory.name,'HOSTING_LIFECYCLE_IDENTITY')
    value={'version':1,'objectSha256':directory.name,'container':runtime_core.deployment_name(directory.name),'state':state,'sequence':sequence,'operationId':operation['operationId'],'fence':operation['expectedGeneration'],'reason':reason}
    fd,tmp=tempfile.mkstemp(prefix='.lifecycle-',dir=directory)
    try:
        with os.fdopen(fd,'w') as f:
            os.fchmod(f.fileno(),0o600);json.dump(value,f,separators=(',',':'),allow_nan=False);f.flush();os.fsync(f.fileno())
        os.replace(tmp,directory/LIFECYCLE_FILE);runtime_core.sync_directory(directory)
    finally:
        if os.path.lexists(tmp):os.unlink(tmp)
    return value


@contextlib.contextmanager
def admission_mutation_lock(base,project):
    # Separate from capacity: a live prepare holds capacity while waiting for
    # runtime grant renewal. Grant renewal must never wait on that lock.
    locks=private_dir(base/'admission-locks',True)
    fd=os.open(locks/(project+'.lock'),os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        private_file(fd);fcntl.flock(fd,fcntl.LOCK_EX);yield
    finally:os.close(fd)


def retain_supersession(base,project,previous,entry):
    history=private_dir(private_dir(base/'admission-history',True)/project,True)
    path=history/(previous['operation']['operationId']+'.json')
    record={'previousAdmission':previous,'replacementAdmission':entry}
    if os.path.lexists(path):
        require(state_io.read_private(path)==record,'HOSTING_SUPERSESSION_HISTORY_CONFLICT');return
    fd,tmp=tempfile.mkstemp(prefix='.supersession-',dir=history)
    try:
        with os.fdopen(fd,'w') as f:
            json.dump(record,f,separators=(',',':'),allow_nan=False);f.flush();os.fsync(f.fileno())
        os.link(tmp,path);runtime_core.sync_directory(history)
        runtime_core.sync_directory(history.parent);runtime_core.sync_directory(base)
    finally:
        if os.path.lexists(tmp):os.unlink(tmp)


def supersede_admission(cfg,home,project,d,previous,entry):
    parse_config({**cfg,'projects':{**cfg['projects'],project:previous}})
    parse_config({**cfg,'projects':{**cfg['projects'],project:entry}})
    old,new=previous['operation'],entry['operation']
    require(old['action']==new['action']=='publish' and old['expectedGeneration']==new['expectedGeneration']=='0' and old['operationId']!=new['operationId'] and old['target']['sourceVersion']<new['target']['sourceVersion'] and previous['host']==entry['host'] and previous['databaseRequired']==entry['databaseRequired'],'HOSTING_SUPERSESSION_IDENTITY')
    base,parent,root=roots(home,project)
    with capacity_lock(base),admission_mutation_lock(base,project):
        current=read_config()
        require({k:v for k,v in current.items() if k!='projects'}=={k:v for k,v in cfg.items() if k!='projects'},'HOSTING_POLICY_CHANGED')
        require(project in current['projects'],'HOSTING_SUPERSESSION_ABSENT')
        actual=current['projects'][project]
        if actual==entry:
            # Exact replay after a lost acknowledgement; never create history
            # retroactively or touch a prepared release on replay.
            path=private_dir(private_dir(base/'admission-history')/project)/(old['operationId']+'.json')
            require(state_io.read_private(path)=={'previousAdmission':previous,'replacementAdmission':entry},'HOSTING_SUPERSESSION_HISTORY_CONFLICT')
        else:
            require(actual==previous,'HOSTING_SUPERSESSION_PREDECESSOR_CHANGED')
            runtime_core.ROOT=private_dir(root)
            state=state_io.checked_runtime({'projectId':project,'image':cfg['image'],'revision':cfg['revision']})
            with state.locked() as directory:
                observed=state._read(directory)
                require(observed['fence']=='0' and observed['intent'] is None and observed['activation'] is None,'HOSTING_SUPERSESSION_ALREADY_ACTIVATED')
                require(set(x.name for x in root.iterdir())=={'activation.lock','admission.json',state_io.FENCED_MARKER,state_io.FENCED_STATE},'HOSTING_SUPERSESSION_RUNTIME_EVIDENCE')
                # Reconcile the whole isolated engine; stopped/orphaned
                # containers are not evidence of an unstarted runtime.
                capacity_inventory(current,parent,d)
                require(read_config()==current,'HOSTING_ADMISSION_CHANGED')
                retain_supersession(base,project,previous,entry)
                write_admission(root,entry)
    return {'state':'runtime-admitted','projectId':project,'operationId':new['operationId'],'objectSha256':new['target']['objectSha256']}


def reuses_committed_static(previous,entry,state):
    """Only a new publish of the exact currently committed static release."""
    old,new=previous['operation'],entry['operation']
    return (not previous['databaseRequired'] and not entry['databaseRequired']
            and state['activation'] is not None and state['intent']==old
            and old['target'] is not None and old['target']==new['target']
            and new['action']=='publish' and new['operationId']!=old['operationId']
            and new['expectedGeneration']==state['fence']
            and previous['host']==entry['host'] and previous['snapshotSha256']==entry['snapshotSha256'])


def admit(cfg,home,project,d,stream):
    """Only the restricted backend SSH key can submit this operation. The
    operator policy fixes image, domain and capacity; callers cannot alter it.
    Exact admission retry is read-only. No adoption of incomplete roots."""
    raw=stream.read(65537);require(len(raw)<=65536,'HOSTING_ADMISSION_TOO_LARGE')
    entry=runtime_core.unique_json(raw)
    if isinstance(entry,dict) and set(entry)=={'previousAdmission','replacementAdmission'}:
        return supersede_admission(cfg,home,project,d,entry['previousAdmission'],entry['replacementAdmission'])
    parse_config({**cfg,'projects':{**cfg['projects'],project:entry}})
    base,parent,root=roots(home,project,True)
    with capacity_lock(base):
        current=read_config()
        require({k:v for k,v in current.items() if k!='projects'}=={k:v for k,v in cfg.items() if k!='projects'},'HOSTING_POLICY_CHANGED')
        if project in current['projects']:
            previous=current['projects'][project]
            if previous!=entry:
                require(entry['operation']['operationId']!=previous['operation']['operationId'],'HOSTING_ADMISSION_CONFLICT')
                require(entry['host']==previous['host'] and entry['databaseRequired']==previous['databaseRequired'],'HOSTING_ADMISSION_SCOPE_CHANGED')
                runtime_core.ROOT=private_dir(root)
                state=state_io.checked_runtime({'projectId':project,'image':cfg['image'],'revision':cfg['revision']}).read()
                op=entry['operation']
                require(state['fence']!='0' and state['intent']==previous['operation'],'HOSTING_ADMISSION_PREVIOUS_NOT_COMMITTED')
                require(op['action'] in ('publish','rollback') and op['expectedGeneration']==state['fence'],'HOSTING_ADMISSION_FENCE_CHANGED')
                if op['action']=='rollback':
                    require(entry['databaseRequired'],'HOSTING_ROLLBACK_ADMISSION_DENIED')
                    target=op['target'];directory=private_dir(root/target['objectSha256'])
                    receipt=state_io.read_private(directory/'receipt.json')
                    require(receipt.get('projectId')==project and receipt.get('sourceVersion')==target['sourceVersion'] and receipt.get('artifactSha256')==target['artifactHash'] and receipt.get('objectSha256')==target['objectSha256'] and receipt.get('snapshotSha256')==entry['snapshotSha256'] and 'databaseRuntime' in receipt,'HOSTING_RETAINED_IDENTITY')
                    grants.retained_binding(root,entry)
                else:check_capacity(current,parent,d,admission_only=True,reuse_existing=reuses_committed_static(previous,entry,state))
                pending=root/'pending-admission.json'
                if os.path.lexists(pending):require(state_io.read_private(pending)==entry,'HOSTING_ADMISSION_PENDING')
                else:write_admission(root,entry,'pending-admission.json')
        else:
            proposed=parse_config({**current,'projects':{**current['projects'],project:entry}})
            require(entry['operation']['action']=='publish' and not os.path.lexists(root),'HOSTING_PROJECT_ALREADY_EXISTS')
            check_capacity(current,parent,d,admission_only=True)
            runtime_core.ROOT=private_dir(root,True)
            state_io.initialize({'projectId':project,'image':proposed['image'],'revision':proposed['revision']})
            write_admission(root,entry);runtime_core.sync_directory(parent)
        op=entry['operation']
        return {'state':'runtime-admitted','projectId':project,'operationId':op['operationId'],'objectSha256':op['target']['objectSha256']}


def reconcile_admission(cfg,project,root):
    """Project the latest committed provider fence, never a stale read.
    A crash after admission replacement but before pending cleanup is recoverable."""
    base=root.parent.parent
    with capacity_lock(base):
        current=read_config()
        require({k:v for k,v in current.items() if k!='projects'}=={k:v for k,v in cfg.items() if k!='projects'},'HOSTING_POLICY_CHANGED')
        entry=current['projects'][project]
        pcfg={'projectId':project,'image':current['image'],'revision':current['revision']}
        state=state_io.checked_runtime(pcfg).read();op=state['intent'];pending=root/'pending-admission.json'
        proposed=state_io.read_private(pending) if os.path.lexists(pending) else None
        if op is None:return state
        if entry['operation']==op:
            if proposed is not None and proposed['operation']==op:
                require(proposed==entry,'HOSTING_ADMISSION_RECONCILIATION_DENIED')
                os.unlink(pending);runtime_core.sync_directory(root)
            return state
        if proposed is not None:require(proposed['operation']==op,'HOSTING_ADMISSION_RECONCILIATION_DENIED')
        if op['action']=='unpublish':next_entry={**entry,'operation':op}
        else:
            target=op['target'];receipt=state_io.read_private(root/target['objectSha256']/'receipt.json')
            require(receipt.get('projectId')==project and receipt.get('sourceVersion')==target['sourceVersion'] and receipt.get('artifactSha256')==target['artifactHash'] and receipt.get('objectSha256')==target['objectSha256'] and isinstance(receipt.get('snapshotSha256'),str) and runtime_core.HEX.fullmatch(receipt['snapshotSha256']),'HOSTING_ADMISSION_RECONCILIATION_DENIED')
            next_entry={**(proposed or entry),'operation':op,'snapshotSha256':receipt['snapshotSha256'],'databaseRequired':'databaseRuntime' in receipt}
            if proposed is not None:require(next_entry==proposed,'HOSTING_ADMISSION_RECONCILIATION_DENIED')
        parse_config({**current,'projects':{**current['projects'],project:next_entry}})
        write_admission(root,next_entry)
        if os.path.lexists(pending):os.unlink(pending);runtime_core.sync_directory(root)
        return state


def inspect_exact(d,name):
    # Docker inspect failure is not proof of absence. Only a successful list
    # with no exact name permits allocation or artifact cleanup.
    require(re.fullmatch(r'zoebuild-publish-pilot-[a-f0-9]{24}',name),'HOSTING_CONTAINER_NAME')
    names=runtime_core.command(d+['container','ls','-a','--filter','name=^/'+name+'$','--format','{{.Names}}']).stdout.decode().splitlines()
    require(names in ([],[name]),'HOSTING_CONTAINER_LIST_INVALID')
    if not names:return None
    records=runtime_core.unique_json(runtime_core.command(d+['container','inspect',name]).stdout)
    require(isinstance(records,list) and len(records)==1 and records[0].get('Name')=='/'+name,'HOSTING_CONTAINER_INSPECT_INVALID')
    return records[0]


def capacity_inventory(cfg,parent,d):
    """Read the exact retained directory/container correspondence. Count
    stopped containers too: their existing restart policy can consume compute
    after a host restart. Never infer that absent state is reclaimable."""
    candidates={};count=0
    for project in parent.iterdir():
        require(project.name in cfg['projects'],'HOSTING_UNKNOWN_PROJECT_RETAINED');private_dir(project)
        for entry in project.iterdir():
            if runtime_core.HEX.fullmatch(entry.name):
                private_dir(entry);count+=1
                receipt=state_io.read_private(entry/'receipt.json')
                lifecycle=read_lifecycle(entry)
                reclaimed=lifecycle is not None and lifecycle['state']=='reclaimed'
                require(not reclaimed or receipt.get('objectSha256')==entry.name and 'databaseRuntime' not in receipt,'HOSTING_LIFECYCLE_RECLAIM_DENIED')
                if reclaimed:continue
                if lifecycle is not None and lifecycle['state'] in ('reclaiming','reactivating') and inspect_exact(d,receipt['container']) is None:
                    require('databaseRuntime' not in receipt,'HOSTING_LIFECYCLE_RECOVERY_DENIED')
                    continue
                name=runtime_core.deployment_name(entry.name)
                require(name not in candidates,'HOSTING_CONTAINER_ID_COLLISION')
                candidates[name]=(entry.name,APP_RESOURCES)
                if os.path.lexists(entry/'database-runtime'):
                    private_dir(entry/'database-runtime')
                    name=database_runtime.name(entry.name)
                    require(name not in candidates,'HOSTING_CONTAINER_ID_COLLISION')
                    candidates[name]=(entry.name,RELAY_RESOURCES)
            elif entry.name=='runtime-grants':private_dir(entry)
            else:require(entry.name in ('activation.lock','admission.json','pending-admission.json',state_io.FENCED_MARKER,state_io.FENCED_STATE),'HOSTING_UNRECONCILED_STATE')
    containers=runtime_core.command(d+['container','ls','-a','--format','{{.Names}}']).stdout.decode().splitlines()
    require(len(containers)==len(set(containers)) and set(containers)==set(candidates),'HOSTING_UNRECONCILED_CONTAINERS')
    return count,candidates


def resource_usage(d,candidates):
    """Inspect only exact reconciled container names. No environment or
    credentials enter the returned aggregate."""
    used={k:0 for k in APP_RESOURCES}
    for name,(digest,allocation) in candidates.items():
        info=inspect_exact(d,name) if allocation==APP_RESOURCES else database_runtime.inspect(d,name)
        require(info is not None,'HOSTING_UNRECONCILED_CONTAINERS')
        h=info.get('HostConfig',{});labels=info.get('Config',{}).get('Labels',{})
        label=runtime_core.LABEL+'.object' if allocation==APP_RESOURCES else database_runtime.SIDE_LABEL
        require(labels.get(label)==digest and h.get('Memory')==allocation['memoryMiB']*MIB and h.get('MemorySwap')==h.get('Memory') and h.get('NanoCpus')==allocation['cpuMillis']*1000000 and h.get('PidsLimit')==allocation['pids'],'HOSTING_RESOURCE_CONTAINER_DRIFT')
        for k in used:used[k]+=allocation[k]
    return used


def host_resources(parent,d):
    # Host and filesystem headroom are additional to the reviewed hosting
    # budget; do not assume the runner and PostgreSQL have no resource usage.
    mem={}
    with open('/proc/meminfo','r',encoding='ascii') as f:
        for line in f:
            m=re.fullmatch(r'(MemTotal|MemAvailable):\s+([0-9]+) kB\s*',line)
            if m:mem[m[1]]=int(m[2])*1024
    require(set(mem)=={'MemTotal','MemAvailable'} and 0<mem['MemAvailable']<=mem['MemTotal'],'HOSTING_RESOURCE_MEMORY_UNAVAILABLE')
    cores=len(os.sched_getaffinity(0));require(cores>0,'HOSTING_RESOURCE_CPU_UNAVAILABLE')
    info=runtime_core.unique_json(runtime_core.command(d+['info','--format','{{json .}}']).stdout)
    verify_engine(info)
    docker_root=Path(info['DockerRootDir']);require(docker_root.is_absolute() and docker_root.resolve(strict=True)==docker_root and docker_root.is_dir() and docker_root.stat().st_uid==os.getuid(),'HOSTING_RESOURCE_DOCKER_ROOT')
    paths=(parent,docker_root)
    disks=[]
    for path in paths:
        v=os.statvfs(path);require(v.f_frsize>0 and v.f_bavail>=0 and v.f_favail>=0,'HOSTING_RESOURCE_DISK_UNAVAILABLE')
        disks.append({'bytes':v.f_bavail*v.f_frsize,'inodes':v.f_favail,'block':v.f_frsize})
    return {'memoryTotalMiB':mem['MemTotal']//MIB,'memoryAvailableMiB':mem['MemAvailable']//MIB,'cpuMillis':cores*1000,'disks':disks}


def require_resource_headroom(budget,used,host,requested,material_bytes=0,material_entries=0):
    validate_budget(budget)
    require(budget['memoryMiB']+budget['reserveMemoryMiB']<=host['memoryTotalMiB'] and budget['cpuMillis']<=host['cpuMillis'],'HOSTING_RESOURCE_BUDGET_EXCEEDS_HOST')
    require(all(used[k]+requested[k]<=budget[k] for k in APP_RESOURCES),'HOSTING_RESOURCE_BUDGET_EXHAUSTED')
    require(host['memoryAvailableMiB']>=budget['reserveMemoryMiB']+used['memoryMiB']+requested['memoryMiB'],'HOSTING_RESOURCE_MEMORY_HEADROOM')
    # Conservative per-entry block overhead (including directory metadata),
    # fixed staging/log headroom, and a reserve on both backing filesystems.
    for disk in host['disks']:
        need_bytes=material_bytes+material_entries*disk['block']*2+(64*MIB if any(requested.values()) else 0)
        require(disk['bytes']>=budget['reserveDiskMiB']*MIB+need_bytes and disk['inodes']>=budget['reserveInodes']+material_entries,'HOSTING_RESOURCE_DISK_HEADROOM')


def check_capacity(cfg,parent,d,*,admission_only=False,database_required=False,material_bytes=0,material_entries=0,reuse_existing=False):
    require(not reuse_existing or admission_only,'HOSTING_REUSE_CAPACITY_SCOPE')
    count,candidates=capacity_inventory(cfg,parent,d)
    if 'resourceBudget' not in cfg:
        require(count<=cfg['maxCandidates'] if reuse_existing else count<cfg['maxCandidates'],'HOSTING_CAPACITY_EXHAUSTED')
        return
    used=resource_usage(d,candidates)
    # Admission is a durable namespace reservation, not a compute allocation.
    # Preparation holds the capacity lock from this check through Docker start.
    requested={k:0 if admission_only else v+(RELAY_RESOURCES[k] if database_required else 0) for k,v in APP_RESOURCES.items()}
    require_resource_headroom(cfg['resourceBudget'],used,host_resources(parent,d),requested,material_bytes,material_entries)


def effective_admission(cfg,project,root):
    pending=root/'pending-admission.json'
    entry=state_io.read_private(pending) if os.path.lexists(pending) else cfg['projects'][project]
    return parse_config({**cfg,'projects':{**cfg['projects'],project:entry}})


def require_current_admission(committed,effective,project,root):
    # read_config contains committed admissions, not pending candidates.
    # Verify both records independently before doing any provider work.
    require(read_config()==committed and effective_admission(committed,project,root)==effective,'HOSTING_ADMISSION_CHANGED')


def check_staging_capacity(cfg,root):
    # The global capacity lock serializes these unnamed spools. Reserve the
    # maximum decoded artifact plus filesystem overhead before consuming it.
    disk=os.statvfs(root);budget=cfg.get('resourceBudget',{})
    require(disk.f_frsize>0 and disk.f_bavail*disk.f_frsize>=budget.get('reserveDiskMiB',0)*MIB+runtime_core.MAX_TOTAL+2*disk.f_frsize and disk.f_favail>=budget.get('reserveInodes',0)+1,'HOSTING_RESOURCE_DISK_HEADROOM')


def prepare(cfg,project,base,parent,root,d,stream):
    committed=cfg;cfg=effective_admission(committed,project,root)
    entry=cfg['projects'][project]
    first=stream.readline(state_io.LIMIT+2)
    handoff=None
    if entry['databaseRequired']:
        require(first==database_runtime.FRAME_MAGIC,'HOSTING_DB_HANDOFF_REQUIRED')
        handoff=database_runtime.read_handoff(stream,entry)
        first=stream.readline(state_io.LIMIT+2)
    require(first==state_io.STREAM_MAGIC,'HOSTING_DEPENDENCY_STREAM_REQUIRED')
    op,length=state_io.read_publish_header({'projectId':project},stream)
    require(op==entry['operation'],'HOSTING_OPERATION_NOT_ADMITTED')
    with capacity_lock(base):
        check_staging_capacity(cfg,root)
        with runtime_core.staged_bundle(root,stream,op['target']['objectSha256'],length) as (identity,files):
            return prepare_staged(committed,cfg,entry,project,parent,root,d,stream,op,identity,files,handoff)


def prepare_staged(committed,cfg,entry,project,parent,root,d,stream,op,identity,files,handoff):
    require(identity['projectId']==project and identity['sourceVersion']==op['target']['sourceVersion'] and identity['artifactSha256']==op['target']['artifactHash'] and identity['snapshotSha256']==entry['snapshotSha256'],'HOSTING_ARTIFACT_NOT_ADMITTED')
    deps=identity['runtimeDependencies']
    require(deps['treeBytes']<=MAX_DEPENDENCY_BYTES and deps['treeEntries']<=MAX_DEPENDENCY_ENTRIES,'HOSTING_DEPENDENCY_CAPACITY')
    pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
    require(runtime_core.ROOT==root,'HOSTING_ROOT_MISMATCH')
    origin=app_http.application_origin(entry['host'],cfg['publicDomain'])
    # One lock orders all capacity reservations; the existing project lock
    # prevents changing the activation fence while preparing a candidate.
    state=state_io.checked_runtime(pcfg)
    with state.locked() as directory:
        observed=state._read(directory)
        require(observed['fence']==op['expectedGeneration'],'HOSTING_PUBLICATION_FENCE_CHANGED')
        previous=committed['projects'][project]
        retained=root/identity['objectSha256']
        reuse_static=reuses_committed_static(previous,entry,observed)
        if reuse_static or os.path.lexists(retained):
            # A lost prepare acknowledgement must not request another compute
            # allocation. Reuse only the exact, durably prepared candidate at
            # the unchanged fence, or the existing committed static reuse path.
            if not reuse_static:
                lifecycle=read_lifecycle(private_dir(retained))
                require(lifecycle is not None and lifecycle['state']=='running' and lifecycle['reason']=='prepared' and lifecycle['operationId']==op['operationId'] and lifecycle['fence']==op['expectedGeneration'],'HOSTING_PREPARED_CANDIDATE_IDENTITY')
            check_capacity(committed,parent,d,admission_only=True,reuse_existing=True)
            require_current_admission(committed,cfg,project,root)
            verify_stream(deps,stream)
            info,db=verify_retained_runtime(cfg,project,root,d,identity,files,wait_retained=entry['databaseRequired'])
            require((db is not None)==entry['databaseRequired'] and (handoff is not None)==entry['databaseRequired'],'HOSTING_PREPARED_CANDIDATE_DATABASE')
            if db is not None:
                # Compare the exact handoff in memory; never persist or log it.
                require(db.handoff==handoff,'HOSTING_PREPARED_CANDIDATE_HANDOFF')
                db.verify()
            with contextlib.redirect_stdout(sys.stderr):runtime_core.smoke(d,info['Name'][1:],files,hosted_origin=origin)
            if db is not None:db.verify()
            require_current_admission(committed,cfg,project,root)
            return {'state':'private-runtime-ready','projectId':project,'operationId':op['operationId'],'objectSha256':identity['objectSha256'],'publicRouting':False,'databaseAdmitted':entry['databaseRequired']}
        # Verified artifact paths may create additional directories; count
        # path components conservatively rather than just regular files.
        entries=deps['treeEntries']+sum(len(path.split('/')) for path in files)+64
        check_capacity(cfg,parent,d,database_required=handoff is not None,material_bytes=deps['treeBytes']+sum(runtime_core.file_size(files,path) for path in files),material_entries=entries)
        # Recheck the exact host admission and root-owned policy before materialization.
        require_current_admission(committed,cfg,project,root)
        with contextlib.redirect_stdout(sys.stderr):
            if handoff is None:receipt=runtime_core._prepare_verified_release(d,cfg['image'],cfg['revision'],identity,files,stream,hosted_origin=origin,inspect_container=inspect_exact)
            else:
                image_id=runtime_core.verify_image(d,cfg['image'],cfg['revision'],production=True)
                db=database_runtime.DatabaseRuntime(root,entry,handoff,d,cfg['image'],image_id)
                db.wait_binding()
                receipt=runtime_core._prepare_verified_release(d,cfg['image'],cfg['revision'],identity,files,stream,hosted_origin=origin,inspect_container=inspect_exact,database_runtime=db)
        write_lifecycle(root/receipt['objectSha256'],'running',op,'prepared')
    # No active pointer, routing grant, credentials or DB publication receipt.
    return {'state':'private-runtime-ready','projectId':project,'operationId':op['operationId'],'objectSha256':receipt['objectSha256'],'publicRouting':False,'databaseAdmitted':handoff is not None}


def commit(cfg,project,base,root,d,stream):
    """Commit the existing provider fence only after retained candidate proof.
    This is not a route grant. Only the platform CAS may complete publication.
    No recompilation, new container, database allocation or migration replay.
    """
    committed=cfg;cfg=effective_admission(committed,project,root)
    entry=cfg['projects'][project]
    op=entry['operation'];target=op['target']
    header=stream.readline(state_io.LIMIT+2)
    require(header.endswith(b'\n') and len(header)<=state_io.LIMIT+1 and runtime_core.unique_json(header)==op,'HOSTING_COMMIT_INTENT')
    with capacity_lock(base):
        check_staging_capacity(cfg,root)
        with runtime_core.staged_bundle(root,stream,target['objectSha256']) as (identity,files):
            return commit_staged(committed,cfg,entry,project,root,d,op,target,identity,files)


def commit_staged(committed,cfg,entry,project,root,d,op,target,identity,files):
    require(identity['projectId']==project and identity['sourceVersion']==target['sourceVersion'] and identity['artifactSha256']==target['artifactHash'] and identity['snapshotSha256']==entry['snapshotSha256'],'HOSTING_COMMIT_ARTIFACT')
    directory=root/target['objectSha256'];origin=app_http.application_origin(entry['host'],cfg['publicDomain']);pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
    def prepared(expected):
        require_current_admission(committed,cfg,project,root)
        info,db=verify_retained_runtime(cfg,project,root,d,identity,files)
        n=info['Name'][1:]
        with contextlib.redirect_stdout(sys.stderr):runtime_core.smoke(d,n,files,hosted_origin=origin)
        if db is not None:db.verify()
        require_current_admission(committed,cfg,project,root)
        runtime_core.sync_directory(directory);runtime_core.sync_directory(root)
        return expected
    result=state_io.checked_runtime(pcfg).apply(op,prepared)
    reclaim_inactive_static_releases(cfg,project,root,d,target['objectSha256'],op)
    return result


def verify_static_container(info,directory,receipt,image_id):
    require(info is not None and 'databaseRuntime' not in receipt,'HOSTING_STATIC_RUNTIME_EXPECTED')
    # Docker preserves the immutable configuration for a stopped container.
    # Validate that exact configuration without treating liveness as identity.
    checked=copy.deepcopy(info);checked.setdefault('State',{})['Running']=True
    return runtime_core.verify_container(checked,directory/'dist',receipt['objectSha256'],image_id,True,directory/'node_modules',receipt['hostedOrigin'])


def reactivate_static_runtime(cfg,entry,directory,d,receipt,files):
    lifecycle=read_lifecycle(directory)
    info=inspect_exact(d,receipt['container'])
    require(lifecycle is not None and lifecycle['state'] in ('reclaimed','reactivating') and (lifecycle['state']=='reactivating' or info is None),'HOSTING_REACTIVATION_STATE')
    if info is None and 'resourceBudget' in cfg:
        _,candidates=capacity_inventory(cfg,directory.parent.parent,d)
        used=resource_usage(d,candidates)
        require_resource_headroom(cfg['resourceBudget'],used,host_resources(directory.parent.parent,d),APP_RESOURCES)
    image_id=runtime_core.verify_image(d,cfg['image'],cfg['revision'],production=True)
    if lifecycle['state']=='reclaimed':write_lifecycle(directory,'reactivating',entry['operation'],'reactivated')
    try:
        if info is None:
            args=runtime_core.container_options(receipt['container'],cfg['image'],directory/'dist',receipt['objectSha256'],True,directory/'node_modules',receipt['hostedOrigin'])
            runtime_core.command(d+args,timeout=60);info=inspect_exact(d,receipt['container'])
        verify_static_container(info,directory,receipt,image_id)
        write_lifecycle(directory,'running',entry['operation'],'reactivated')
        return info
    except BaseException:
        info=inspect_exact(d,receipt['container'])
        if info and info.get('Config',{}).get('Labels',{}).get(runtime_core.LABEL+'.object')==receipt['objectSha256'] and info.get('Image')==image_id:
            runtime_core.command(d+['rm','-f',receipt['container']])
            if inspect_exact(d,receipt['container']) is None:write_lifecycle(directory,'reclaimed',entry['operation'],'reactivated')
        raise


def reclaim_inactive_static_releases(cfg,project,root,d,active_digest,operation):
    """Reclaim compute only after the durable fence no longer selects it.
    Database releases retain their Docker-held runtime credential; active
    releases are never selected by traffic or idle time for reclamation."""
    reclaimed=[]
    for directory in sorted(root.iterdir(),key=lambda p:p.name):
        if not runtime_core.HEX.fullmatch(directory.name) or directory.name==active_digest:continue
        private_dir(directory);receipt=state_io.read_private(directory/'receipt.json')
        require(receipt.get('objectSha256')==directory.name and receipt.get('container')==runtime_core.deployment_name(directory.name),'HOSTING_RETAINED_IDENTITY')
        if 'databaseRuntime' in receipt:continue
        lifecycle=read_lifecycle(directory);info=inspect_exact(d,receipt['container'])
        if info is None:
            require(lifecycle is not None and lifecycle['state'] in ('reclaiming','reclaimed','reactivating'),'HOSTING_RECLAIMED_CONTAINER_MISSING')
            if lifecycle['state']!='reclaimed':
                if lifecycle['state']!='reclaiming':write_lifecycle(directory,'reclaiming',operation,'unpublished' if active_digest is None else 'inactive-release')
                write_lifecycle(directory,'reclaimed',operation,'unpublished' if active_digest is None else 'inactive-release')
            continue
        image_id=runtime_core.verify_image(d,cfg['image'],cfg['revision'],production=True)
        verify_static_container(info,directory,receipt,image_id)
        if lifecycle is None or lifecycle['state']!='reclaiming':write_lifecycle(directory,'reclaiming',operation,'unpublished' if active_digest is None else 'inactive-release')
        runtime_core.command(d+['rm','-f',receipt['container']]);require(inspect_exact(d,receipt['container']) is None,'HOSTING_RECLAIM_FAILED')
        write_lifecycle(directory,'reclaimed',operation,'unpublished' if active_digest is None else 'inactive-release');reclaimed.append(directory.name)
    return reclaimed


def verify_retained_runtime(cfg,project,root,d,identity=None,files=None,committed_only=False,wait_retained=False,reactivate=False):
    """Shared commit and serving identity check. No process-global ROOT mutation."""
    entry=cfg['projects'][project];target=entry['operation']['target']
    directory=private_dir(root/target['objectSha256']);origin=app_http.application_origin(entry['host'],cfg['publicDomain'])
    receipt=state_io.read_private(directory/'receipt.json')
    require(receipt.get('runtimeKind')=='node-server-bundle-v1' and receipt.get('projectId')==project and receipt.get('sourceVersion')==target['sourceVersion'] and receipt.get('artifactSha256')==target['artifactHash'] and receipt.get('objectSha256')==target['objectSha256'] and receipt.get('snapshotSha256')==entry['snapshotSha256'],'HOSTING_RETAINED_IDENTITY')
    if identity is not None:runtime_core.verify_retained_release(directory,identity,files,receipt)
    else:
        for name in ('dist','node_modules'):
            path=directory/name;st=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISDIR(st.st_mode) and st.st_uid==os.getuid() and stat.S_IMODE(st.st_mode)==0o555,'HOSTING_RETAINED_MOUNT')
    image_id=runtime_core.verify_image(d,cfg['image'],cfg['revision'],production=True)
    n=runtime_core.deployment_name(target['objectSha256']);require(receipt['image']==cfg['image'] and receipt['revision']==cfg['revision'] and receipt['imageId']==image_id and receipt['container']==n and receipt.get('hostedOrigin')==origin,'HOSTING_COMMIT_RECEIPT')
    info=inspect_exact(d,n)
    if info is None and reactivate:
        require(not entry['databaseRequired'],'HOSTING_DATABASE_REACTIVATION_REQUIRES_RETAINED_CONTAINER')
        if files is None:files=retained_artifact_files(directory,receipt['artifactSha256'])
        info=reactivate_static_runtime(cfg,entry,directory,d,receipt,files)
    db=None
    if entry['databaseRequired']:
        # Reconstruct only from the exact retained private candidate. No
        # vault access, credential resend or untrusted app-provided input.
        require(info is not None,'HOSTING_COMMIT_CONTAINER')
        if wait_retained:
            deadline=time.monotonic()+15
            while True:
                try:g=grants.read(root,entry);break
                except (FileNotFoundError,ValueError,RuntimeError):
                    if time.monotonic()>=deadline:raise
                    time.sleep(.25)
        else:g=grants.read(root,entry)
        bridge=directory/'database-runtime'
        if committed_only:require(g['phase']=='committed','HOSTING_DB_COMMITTED_GRANT_REQUIRED')
        target_cfg=state_io.read_private(bridge/'target.json',200000)['target']
        envs=[v for v in info['Config']['Env'] if v.startswith('DATABASE_URL=')];require(len(envs)==1,'HOSTING_COMMIT_DB_URL')
        match=re.fullmatch(r'postgresql://'+g['database']+r'_r:([a-f0-9]{64})@localhost:5432/'+g['database']+r'\?host=%2Frun%2Fzoe-app-db%2Fcurrent&sslmode=disable',envs[0][len('DATABASE_URL='):]);require(match,'HOSTING_COMMIT_DB_URL')
        handoff={**{k:g[k] for k in ('resourceId','allocationId','clusterSystemId','database')},**{k:target_cfg[k] for k in ('host','port','caPem','username')},'password':match[1]}
        db=database_runtime.DatabaseRuntime(root,entry,handoff,d,cfg['image'],image_id)
        require(receipt.get('databaseRuntime')==db.metadata(),'HOSTING_COMMIT_DB_RECEIPT')
        if wait_retained:db.wait_retained()
    else:require('databaseRuntime' not in receipt,'HOSTING_COMMIT_DB_UNEXPECTED')
    if db is None:runtime_core.verify_container(info,directory/'dist',target['objectSha256'],image_id,True,directory/'node_modules',origin)
    else:runtime_core.verify_container(info,directory/'dist',target['objectSha256'],image_id,True,directory/'node_modules',origin,db)
    return info,db


def read_management_intent(project,stream):
    header=stream.readline(state_io.LIMIT+2)
    require(header.endswith(b'\n') and len(header)<=state_io.LIMIT+1 and not stream.read(1),'HOSTING_MANAGEMENT_FRAME_INVALID')
    op=runtime_core.unique_json(header[:-1]);intent(op,project)
    require(op['action'] in ('rollback','unpublish'),'HOSTING_MANAGEMENT_ACTION_DENIED')
    return op


def retained_english_order(paths):
    """Recover the historical v1 Runner's English ICU collation for ASCII paths.

    The publication bundle parser admits ASCII paths only, with unique
    case-insensitive names. Its original ordered file list is not retained.
    Native ICU supplies a candidate order, not proof of artifact identity:
    the caller MUST reproduce the original committed SHA-256 before use.
    A host ICU version difference or ambiguous order fails closed. No Node
    process, Docker exec, locale mutation, or per-request network dependency.
    """
    import ctypes as C
    import ctypes.util
    paths=list(paths)
    require(0<len(paths)<=1000 and all(isinstance(path,str) and path.isascii() and
            0<len(path)<=1024 and all(runtime_core.PART.fullmatch(part) for part in path.split('/'))
            for path in paths) and len({path.casefold() for path in paths})==len(paths),
            'HOSTING_RETAINED_ARTIFACT_ORDER_PATH')
    # Linux uses its existing system ICU library. The additional Darwin
    # lookup supports developer/CI Python distributions without assuming brew.
    names=[ctypes.util.find_library('icui18n')]
    if sys.platform=='darwin':
        names += [str(Path(sys.prefix)/'lib'/'libicui18n.dylib'),ctypes.util.find_library('icucore')]
    collator=None;close=None
    for name in filter(None,names):
        try:
            lib=C.CDLL(name)
            actual=str(Path(name).resolve()) if os.path.isabs(name) else name
            major=re.search(r'(?:\.so\.|\.)([0-9]+)(?:\.dylib)?$',actual)
            def symbol(key):
                fn=getattr(lib,key,None)
                if fn is None and major:fn=getattr(lib,key+'_'+major.group(1),None)
                if fn is None:raise AttributeError(key)
                return fn
            open_collator=symbol('ucol_open');open_collator.argtypes=[C.c_char_p,C.POINTER(C.c_int32)];open_collator.restype=C.c_void_p
            close=symbol('ucol_close');close.argtypes=[C.c_void_p];close.restype=None
            sort_key=symbol('ucol_getSortKey');sort_key.argtypes=[C.c_void_p,C.POINTER(C.c_uint16),C.c_int32,C.POINTER(C.c_uint8),C.c_int32];sort_key.restype=C.c_int32
            error=C.c_int32(0);collator=open_collator(b'en',C.byref(error))
            if not collator or error.value>0:
                if collator:close(collator)
                collator=None;continue
            break
        except (OSError,AttributeError):continue
    require(collator is not None,'HOSTING_RETAINED_ARTIFACT_ICU_UNAVAILABLE')
    try:
        ordered=[]
        for path in paths:
            text=(C.c_uint16*len(path))(*path.encode('ascii'))
            length=sort_key(collator,text,len(path),None,0)
            require(0<length<=32*len(path)+128,'HOSTING_RETAINED_ARTIFACT_ORDER_KEY')
            key=(C.c_uint8*length)()
            require(sort_key(collator,text,len(path),key,length)==length,'HOSTING_RETAINED_ARTIFACT_ORDER_KEY')
            ordered.append((bytes(key),path))
        ordered.sort()
        require(len({key for key,_ in ordered})==len(paths),'HOSTING_RETAINED_ARTIFACT_ORDER_AMBIGUOUS')
        return [path for _,path in ordered]
    finally:close(collator)


def retained_artifact_digest(files,order):
    # Same framing as the verified incoming V1 bundle. Do not replace the
    # historical contract or update a stored digest to fit reconstructed bytes.
    sha=hashlib.sha256()
    for rel in order:
        sha.update(rel.encode());sha.update(b'\0');sha.update(files[rel]);sha.update(b'\0')
    return sha.hexdigest()


def retained_artifact_files(directory,digest):
    dist=directory/'dist';files={};total=0
    for current,dirs,names in os.walk(dist,followlinks=False):
        here=Path(current)
        require(not here.is_symlink(),'HOSTING_RETAINED_ARTIFACT_LINK')
        for name in dirs:require(not (here/name).is_symlink(),'HOSTING_RETAINED_ARTIFACT_LINK')
        for name in names:
            path=here/name;st=path.lstat();rel=path.relative_to(dist).as_posix()
            require(stat.S_ISREG(st.st_mode) and st.st_size<=runtime_core.MAX_FILE and len(files)<1000,'HOSTING_RETAINED_ARTIFACT_INVALID')
            total+=st.st_size;require(total<=runtime_core.MAX_TOTAL,'HOSTING_RETAINED_ARTIFACT_LIMIT')
            fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            with os.fdopen(fd,'rb') as f:
                require(runtime_core.file_identity(os.fstat(f.fileno()))==runtime_core.file_identity(st),'HOSTING_RETAINED_ARTIFACT_CHANGED')
                data=f.read(st.st_size+1)
                require(len(data)==st.st_size and runtime_core.file_identity(os.fstat(f.fileno()))==runtime_core.file_identity(st),'HOSTING_RETAINED_ARTIFACT_CHANGED')
                files[rel]=data
    require(files and isinstance(digest,str) and runtime_core.HEX.fullmatch(digest),'HOSTING_RETAINED_ARTIFACT_DIGEST')
    # Retain exact compatibility with earlier codepoint-ordered receipts.
    # If that order disagrees, reconstruct the historical Runner order and
    # require the SAME committed digest, never a newly accepted identity.
    if retained_artifact_digest(files,sorted(files))!=digest:
        require(retained_artifact_digest(files,retained_english_order(files))==digest,
                'HOSTING_RETAINED_ARTIFACT_DIGEST')
    return files


def apply_management(cfg,project,base,root,d,stream):
    op=read_management_intent(project,stream)
    entry=cfg['projects'][project]
    pcfg={'projectId':project,'image':cfg['image'],'revision':cfg['revision']}
    with capacity_lock(base):
        require(read_config()==cfg,'HOSTING_ADMISSION_CHANGED')
        state=state_io.checked_runtime(pcfg)
        observed=state.read()
        require(observed['intent']==entry['operation'],'HOSTING_ADMISSION_RECONCILIATION_REQUIRED')
        # Read-only exact replay, including after an admission was reconciled.
        if observed['intent']==op:
            result=state.apply(op,lambda expected:expected)
            active=op['target']['objectSha256'] if op['action']!='unpublish' else None
            reclaim_inactive_static_releases(cfg,project,root,d,active,op)
            return result
        pending_path=root/'pending-admission.json'
        database_rollback=op['action']=='rollback' and entry['databaseRequired']
        if database_rollback:
            require(os.path.lexists(pending_path),'HOSTING_ROLLBACK_DATABASE_GRANT_REQUIRED')
            effective=effective_admission(cfg,project,root)
            admitted=effective['projects'][project]
            require(admitted['operation']==op and admitted['databaseRequired'] and admitted['host']==entry['host'],'HOSTING_ROLLBACK_ADMISSION_DENIED')
        else:
            require(not os.path.lexists(pending_path),'HOSTING_ADMISSION_CHANGED')
            effective=None
        def prepared(expected):
            target=op['target'];directory=private_dir(root/target['objectSha256'])
            receipt=state_io.read_private(directory/'receipt.json')
            require(isinstance(receipt.get('snapshotSha256'),str) and runtime_core.HEX.fullmatch(receipt['snapshotSha256']),'HOSTING_RETAINED_IDENTITY')
            if database_rollback:
                require('databaseRuntime' in receipt and admitted['snapshotSha256']==receipt['snapshotSha256'],'HOSTING_RETAINED_IDENTITY')
                candidate=effective
            else:
                require(not entry['databaseRequired'] and 'databaseRuntime' not in receipt,'HOSTING_ROLLBACK_DATABASE_GRANT_REQUIRED')
                candidate=parse_config({**cfg,'projects':{**cfg['projects'],project:{**entry,'operation':op,'snapshotSha256':receipt['snapshotSha256']}}})
            identity={**expected,'artifactSha256':expected['artifactHash'],'snapshotSha256':receipt['snapshotSha256'],'runtimeDependencies':receipt['runtimeDependencies']}
            del identity['artifactHash']
            files=retained_artifact_files(directory,target['artifactHash'])
            info,db=verify_retained_runtime(candidate,project,root,d,identity,files,wait_retained=database_rollback,reactivate=True)
            require((db is not None)==database_rollback,'HOSTING_ROLLBACK_DATABASE_GRANT_REQUIRED')
            origin=app_http.application_origin(entry['host'],cfg['publicDomain'])
            with contextlib.redirect_stdout(sys.stderr):runtime_core.smoke(d,info['Name'][1:],files,hosted_origin=origin)
            if db is not None:db.verify()
            if database_rollback:require_current_admission(cfg,candidate,project,root)
            else:require(read_config()==cfg,'HOSTING_ADMISSION_CHANGED')
            runtime_core.sync_directory(directory);runtime_core.sync_directory(root)
            return expected
        result=state.apply(op,prepared)
        active=op['target']['objectSha256'] if op['action']!='unpublish' else None
        reclaim_inactive_static_releases(cfg,project,root,d,active,op)
        return result
