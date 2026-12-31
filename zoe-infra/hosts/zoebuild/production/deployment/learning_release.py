"""Learning-only routine image replacement using canonical release admission.

Only an existing fence-capable single Runner is supported. No first install,
forced cleanup, runtime image update or Judge0 change. The future provenance-
bound operator must verify the source/build before supplying the approved plan.
"""
import json
import os
import re
import stat
import subprocess
import tempfile
import time
from types import SimpleNamespace
from pathlib import Path

import checks
import cutover_operations as ops
compose_env = ops.compose_env

NAME = 'zoeskoul-learning-runner-1'
OTHER = 'zoebuild-runner-runner-1'
PROJECT = 'zoeskoul-learning'
MARKER_DIR = Path('/etc/zoe-housekeeper/learning-runner-admission')
MARKER_MOUNT = '/run/learning-release-admission'
EMPTY_METADATA = {'.zoebuild-preview-operations', '.zoebuild-tanstack-recovery-v1', '.zb-db'}
COUNTS = ('startsInFlight', 'activeSessions', 'pendingSessionSlots', 'retainedSessions')
WORK_COUNTS = ('cleanupActive', 'cleanupTimers', 'cleanupTasks', 'sessionTeardowns', 'verifierDockerPending')
WORK_FLAGS = ('adminEnabled', 'unifiedConfigured', 'verifierDockerUncertain')
PROBE = r"""const http=require('http');const secret=process.env.RUNNER_SHARED_SECRET;
if(!secret||process.env.RUNNER_EXECUTION_POOL!=='zoeskoul-learning')process.exit(1);
const req=http.get({hostname:'127.0.0.1',port:4001,path:'/health',headers:{'x-runner-secret':secret,'x-actor-key':'operator:learning-deployment-v1'}},res=>{let body='';res.on('data',b=>{body+=b;if(body.length>131072)req.destroy()});res.on('end',()=>{try{const v=JSON.parse(body);if(res.statusCode!==200||v.ok!==true||!v.learningRelease||!v.learningReleaseWork)process.exit(1);console.log(JSON.stringify({admission:v.learningRelease,work:v.learningReleaseWork}))}catch{process.exit(1)}})});req.on('error',()=>process.exit(1));req.setTimeout(5000,()=>req.destroy());"""


def need(ok, code):
    if not ok: raise RuntimeError(code)


def marker_state(path=MARKER_DIR):
    info=path.lstat(); parent=path.parent.lstat()
    need(path.resolve()==path and stat.S_ISDIR(info.st_mode) and info.st_uid==0 and stat.S_IMODE(info.st_mode)==0o755
         and stat.S_ISDIR(parent.st_mode) and parent.st_uid==0 and not parent.st_mode&0o022,
         'LEARNING_RELEASE_MARKER_DIRECTORY')
    names={x.name for x in path.iterdir()}
    need(names<={'open'},'LEARNING_RELEASE_MARKER_CONTENTS')
    if not names:return 'closed'
    f=(path/'open').lstat()
    need(stat.S_ISREG(f.st_mode) and f.st_uid==0 and f.st_nlink==1 and f.st_size==0 and stat.S_IMODE(f.st_mode)==0o644,
         'LEARNING_RELEASE_MARKER_INVALID')
    return 'open'


def environment(row):
    values=row['Config']['Env'];out={}
    for v in values:
        k,sep,val=v.partition('=');need(sep and k not in out,'LEARNING_RELEASE_ENVIRONMENT')
        out[k]=val
    return out


def executor_scope(row, other):
    """Derive the actual socket/workspace from live inspect, never an input path."""
    labels=row['Config']['Labels'];e=environment(row);o=environment(other)
    need(row['Name']=='/'+NAME and other['Name']=='/'+OTHER and
         labels.get('com.docker.compose.project')==PROJECT and labels.get('com.docker.compose.service')=='runner' and
         other['Config']['Labels'].get('com.docker.compose.project')=='zoebuild-runner' and
         other['Config']['Labels'].get('com.docker.compose.service')=='runner' and
         e.get('NODE_ENV')=='production' and e.get('RUNNER_EXECUTION_POOL')==PROJECT and o.get('RUNNER_EXECUTION_POOL')=='zoebuild',
         'LEARNING_RELEASE_POOL_IDENTITY')
    need(row['State']['Running'] is True and not row['State'].get('Restarting') and
         row['State'].get('Health',{}).get('Status')=='healthy' and not row['HostConfig'].get('Privileged') and
         not row['HostConfig'].get('PortBindings'),'LEARNING_RELEASE_LIVE_SCOPE')
    user=row['Config']['User'];need(re.fullmatch(r'[1-9][0-9]*:[0-9]+',user),'LEARNING_RELEASE_EXECUTOR_UID')
    uid=int(user.split(':')[0]);socket=f'/run/user/{uid}/docker.sock'
    destination=e.get('DOCKER_SOCKET');root=e.get('RUNNER_WORKSPACE_ROOT');other_root=o.get('RUNNER_WORKSPACE_ROOT')
    need(isinstance(destination,str) and destination.startswith('/') and e.get('DOCKER_HOST')=='unix://'+destination and
         isinstance(root,str) and root.startswith('/var/lib/') and isinstance(other_root,str) and other_root.startswith('/var/lib/') and
         not (Path(root)==Path(other_root) or Path(root) in Path(other_root).parents or Path(other_root) in Path(root).parents),
         'LEARNING_RELEASE_EXECUTOR_PATHS')
    expected={destination:(socket,True),root:(root,True),MARKER_MOUNT:(str(MARKER_DIR),False)}
    mounts=row['Mounts'];need(len(expected)==3 and len(mounts)==3 and {m['Destination'] for m in mounts}==set(expected) and
         all(m['Type']=='bind' and (m['Source'],m['RW'])==expected[m['Destination']] for m in mounts),
         'LEARNING_RELEASE_MOUNT_SCOPE')
    need(all(m.get('Source') not in (socket,root,str(MARKER_DIR)) for m in other['Mounts']),
         'LEARNING_RELEASE_SHARED_EXECUTOR')
    return {'uid':uid,'socket':socket,'workspace':root}


def command(args):
    return subprocess.check_output(args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=30).strip()


def rootless_command(scope):
    uid=scope['uid'];socket=Path(scope['socket']);workspace=Path(scope['workspace'])
    s=socket.lstat();w=workspace.lstat()
    need(socket.resolve()==socket and stat.S_ISSOCK(s.st_mode) and s.st_uid==uid and
         workspace.resolve()==workspace and stat.S_ISDIR(w.st_mode) and w.st_uid==uid,
         'LEARNING_RELEASE_EXECUTOR_FILES')
    # Explicit daemon selection as the existing executor account. No context,
    # implicit system socket, or credential from the Runner environment.
    return ['/usr/bin/sudo','-u','#'+str(uid),'/usr/bin/env','-u','DOCKER_CONTEXT','-u','DOCKER_HOST',
            'XDG_RUNTIME_DIR=/run/user/'+str(uid),'/usr/bin/docker','--host','unix://'+str(socket)]


def daemon_identity(cmd):
    d=json.loads(command(cmd+['info','--format','{{json .}}']))
    need('name=rootless' in d['SecurityOptions'] and isinstance(d['ID'],str) and bool(d['ID']) and
         isinstance(d['DockerRootDir'],str) and d['DockerRootDir'].startswith('/'),
         'LEARNING_RELEASE_EXECUTOR_NOT_ROOTLESS')
    return {'id':d['ID'],'root':d['DockerRootDir']}


def workspace_empty(path,uid):
    # Known empty metadata roots are harmless. Any entry beneath one, any
    # unknown name, or inaccessible/symlinked content is recovery-required.
    for entry in path.iterdir():
        s=entry.lstat()
        need(entry.name in EMPTY_METADATA and stat.S_ISDIR(s.st_mode) and s.st_uid==uid and
             entry.resolve()==entry and not any(entry.iterdir()),'LEARNING_RELEASE_WORKSPACE_BUSY')


def executor_empty(scope,cmd,expected):
    need(daemon_identity(cmd)==expected,'LEARNING_RELEASE_EXECUTOR_DRIFT')
    need(command(cmd+['container','ls','--all','--quiet'])=='' and command(cmd+['volume','ls','--quiet'])=='',
         'LEARNING_RELEASE_EXECUTOR_BUSY')
    networks=[json.loads(line) for line in command(cmd+['network','ls','--format','{{json .}}']).splitlines()]
    # All custom networks, even unknown or currently unattached ones, block.
    drivers={'bridge':'bridge','host':'host','none':'null'}
    need(bool(networks) and len({n['Name'] for n in networks})==len(networks) and
         all(n['Name'] in drivers and n['Driver']==drivers[n['Name']] and n['Scope']=='local' for n in networks),
         'LEARNING_RELEASE_NETWORK_BUSY')
    workspace_empty(Path(scope['workspace']),scope['uid'])
    need(daemon_identity(cmd)==expected,'LEARNING_RELEASE_EXECUTOR_DRIFT')


def validate_probe(doc, state, *, idle):
    need(isinstance(doc,dict) and set(doc)=={'admission','work'},'LEARNING_RELEASE_PROTOCOL_REQUIRED')
    a=doc['admission'];w=doc['work']
    need(set(a)=={'schema','state','sessionRegistryIdle',*COUNTS} and type(a['schema']) is int and a['schema']==1 and
         a['state']==state and type(a['sessionRegistryIdle']) is bool and all(type(a[k]) is int and a[k]>=0 for k in COUNTS) and
         set(w)=={'schema',*WORK_COUNTS,*WORK_FLAGS} and type(w['schema']) is int and w['schema']==1 and
         all(type(w[k]) is int and w[k]>=0 for k in WORK_COUNTS) and all(type(w[k]) is bool for k in WORK_FLAGS),
         'LEARNING_RELEASE_PROTOCOL_REQUIRED')
    need(not w['unifiedConfigured'] and not w['verifierDockerUncertain'],'LEARNING_RELEASE_RECOVERY_REQUIRED')
    if idle:
        need(state=='closed' and a['sessionRegistryIdle'] is True and not any(a[k] for k in COUNTS) and
             not any(w[k] for k in (*WORK_COUNTS,*WORK_FLAGS)),'LEARNING_RELEASE_WORKLOAD_BUSY')
    return doc


def probe(docker,cid,state,*,idle):
    return validate_probe(json.loads(command(docker+['exec',cid,'node','-e',PROBE])),state,idle=idle)


def drain_review(docker,expected_container,*, marker=MARKER_DIR):
    """Read-only stable proof of a CLOSED and idle dedicated Learning pool.

    Unknown or stopped resources block. No startup reaper, stop, prune, remove,
    permission changes, gate reopening or inferred absence from an error.
    """
    need(re.fullmatch('[a-f0-9]{64}',expected_container),'LEARNING_RELEASE_CONTAINER_ID')
    need(marker_state(marker)=='closed','LEARNING_RELEASE_FENCE_NOT_CLOSED')
    def rows():return (checks.inspect(docker,'container',NAME),checks.inspect(docker,'container',OTHER))
    def identity(r):return (r['Id'],r['Image'],r['State']['StartedAt'])
    row,other=rows();need(row['Id']==expected_container,'LEARNING_RELEASE_CONTAINER_DRIFT')
    scope=executor_scope(row,other);cmd=rootless_command(scope);daemon=daemon_identity(cmd)
    probe(docker,expected_container,'closed',idle=True)
    executor_empty(scope,cmd,daemon)
    probe(docker,expected_container,'closed',idle=True)
    after,other_after=rows()
    need(identity(row)==identity(after) and identity(other)==identity(other_after) and executor_scope(after,other_after)==scope and
         marker_state(marker)=='closed','LEARNING_RELEASE_DRAIN_DRIFT')
    return {'schema':1,'container_id':expected_container,'image_id':row['Image'],'started_at':row['State']['StartedAt'],
            'executor':daemon,'closed_idle':True,'activation_authorized':False}


REPO='ghcr.io/jhector1/zoeskoul-runner'
RETAINED=(OTHER,'zoeskoul-learning-judge0-1','zoeskoul-learning-judge0-db-1',
          'zoeskoul-learning-judge0-redis-1','zoeskoul-learning-judge0-worker-1','zoeskoul-runner-gateway-caddy-1')


def owner_for(hk,plan,approval):
    need(set(plan)=={'revision','targets','baseline','config_sha256','projection','scope','daemon','retained',
         'compose_render_sha256','candidate_compose_sha256'} and hk.engine.digest(plan)==approval and
         set(plan['retained'])==set(RETAINED) and len(plan['targets'])==1 and
         plan['targets'][0][:3]==[NAME,PROJECT,'runner'] and plan['targets'][0][4]==REPO and
         all(hk.engine.HEX.fullmatch(plan[k]) for k in ('config_sha256','compose_render_sha256','candidate_compose_sha256')),
         'LEARNING_RELEASE_PLAN_APPROVAL')
    return {'kind':'learning-release','plan_sha256':approval}


def container_identity(row):
    need(row['State']['Running'] is True and not row['State'].get('Restarting') and not row['State'].get('OOMKilled') and
         row['State'].get('Health',{}).get('Status','healthy')=='healthy','LEARNING_RELEASE_RETAINED_HEALTH')
    return {'id':row['Id'],'image':row['Image'],'started':row['State']['StartedAt']}


def observe(hk,docker):
    _,rows=hk.snapshot(docker);r=rows[NAME];other=rows[OTHER]
    need(set(n for n,x in rows.items() if (x['Config'].get('Labels') or {}).get('com.docker.compose.project')==PROJECT)==
         {NAME,*[n for n in RETAINED if n.startswith(PROJECT+'-')]},'LEARNING_RELEASE_ROSTER')
    scope=executor_scope(r,other);cmd=rootless_command(scope);daemon=daemon_identity(cmd)
    # A second socket path is not enough if it is actually a proxy to the
    # same daemon. Independently inspect the retained Build executor.
    oe=environment(other);user=other['Config']['User']
    need(re.fullmatch(r'[1-9][0-9]*:[0-9]+',user),'LEARNING_RELEASE_OTHER_UID')
    uid=int(user.split(':')[0]);sock=f'/run/user/{uid}/docker.sock';root=oe['RUNNER_WORKSPACE_ROOT']
    need(uid!=scope['uid'] and any(m['Type']=='bind' and m['Source']==sock and m['Destination']==oe['DOCKER_SOCKET'] for m in other['Mounts']) and
         any(m['Type']=='bind' and m['Source']==root and m['Destination']==root for m in other['Mounts']), 'LEARNING_RELEASE_OTHER_MOUNT')
    other_daemon=daemon_identity(rootless_command({'uid':uid,'socket':sock,'workspace':root}))
    need(other_daemon['id']!=daemon['id'] and other_daemon['root']!=daemon['root'],'LEARNING_RELEASE_SHARED_EXECUTOR')
    daemon=dict(daemon,retained_build=other_daemon)
    for n,x in rows.items():
        if n==NAME:continue
        # No other rootful service may own the private execution resources.
        for mount in x.get('Mounts',[]):
            source=mount.get('Source','')
            if not source.startswith('/'):continue
            p=Path(source)
            need(all(q!=Path(v) and q not in Path(v).parents and Path(v) not in q.parents
                     for q in (p,p.resolve()) for v in (scope['socket'],scope['workspace'],str(MARKER_DIR))), 'LEARNING_RELEASE_SHARED_EXECUTOR')
    retained={n:container_identity(rows[n]) for n in RETAINED}
    return r,scope,daemon,retained


def continuity(hk,plan,docker):
    r,scope,daemon,retained=observe(hk,docker);b=plan['baseline'][NAME];labels=r['Config']['Labels']
    need((scope,daemon,retained)==(plan['scope'],plan['daemon'],plan['retained']), 'LEARNING_RELEASE_RETAINED_DRIFT')
    old=r['Id']==b['container_id'] and r['Image']==b['image_id']
    need(labels.get('com.docker.compose.config-hash')==(b['compose_sha256'] if old else plan['candidate_compose_sha256']),
         'LEARNING_RELEASE_COMPOSE_DRIFT')
    if not old:
        ref=plan['targets'][0][3];im=checks.inspect(docker,'image',ref)
        need(r['Id']!=b['container_id'] and r['Config']['Image']==ref and r['Image']==im['Id'] and
             ref in im.get('RepoDigests',[]) and im['Config']['Labels']['org.opencontainers.image.revision']==plan['revision'],
             'LEARNING_RELEASE_CANDIDATE_DRIFT')
    return r,old


def compose_review(hk,docker,row,ref,overlay):
    labels=row['Config']['Labels'];wd=Path(labels['com.docker.compose.project.working_dir'])
    need(wd.is_absolute() and wd.is_dir() and wd.resolve()==wd,'LEARNING_RELEASE_COMPOSE_DIRECTORY')
    def paths(key):
        files=[str((wd/x).resolve()) for x in labels.get(key,'').split(',') if x and x!='<no value>']
        need(len(files)==len(set(files)) and all(Path(x).is_file() for x in files),'LEARNING_RELEASE_COMPOSE_FILES')
        return files
    files=paths('com.docker.compose.project.config_files');env=paths('com.docker.compose.project.environment_file')
    if str(overlay) in files:
        need(files[-1]==str(overlay),'LEARNING_RELEASE_OVERLAY_ORDER');files=files[:-1]
    need(bool(files),'LEARNING_RELEASE_COMPOSE_FILES')
    cmd=ops.compose_command(SimpleNamespace(D=docker),dict(project=PROJECT,working_directory=str(wd),compose_files=files))
    for f in env:cmd+=['--env-file',f]
    cmd+=['--profile','*'];candidate=cmd+['-f',str(overlay)]
    def output(c):return subprocess.check_output(c,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60,env=compose_env())
    def render(c):return json.loads(output(c+['config','--format','json']))
    before=render(cmd);after=render(candidate)
    expected=json.loads(json.dumps(before));expected['services']['runner'].update(image=ref,pull_policy='never')
    need(after==expected and set(before['services'])=={'runner','judge0','judge0-db','judge0-redis','judge0-worker'},
         'LEARNING_RELEASE_COMPOSE_DELTA')
    runner=before['services']['runner'];need(not runner.get('ports') and not runner.get('build') and not runner.get('privileged') and
         not runner.get('network_mode'),'LEARNING_RELEASE_COMPOSE_DELTA')
    def service_hash(c):
        words=output(c+['config','--hash','runner']).decode().split()
        need(len(words)==2 and words[0]=='runner' and hk.engine.HEX.fullmatch(words[1]),'LEARNING_RELEASE_COMPOSE_HASH')
        return words[1]
    return candidate,before,service_hash(cmd),service_hash(candidate)


def compose_commands(hk,plan,overlay,docker,row):
    cmd,before,old_hash,new_hash=compose_review(hk,docker,row,plan['targets'][0][3],overlay)
    b=plan['baseline'][NAME]
    need(hk.engine.digest(before)==plan['compose_render_sha256'] and old_hash==b['compose_sha256'] and
         new_hash==plan['candidate_compose_sha256'] and checks.inspect(docker,'image',before['services']['runner']['image'])['Id']==b['image_id'],
         'LEARNING_RELEASE_COMPOSE_DRIFT')
    return cmd


def projection(hk,base,role,host,config,ref,docker):
    report=hk.collect(base,role,host,dict(config,mode='audit'),docker)
    need(not report['execution_blocked'] and REPO in report['families'],'LEARNING_RELEASE_ADMISSION_BLOCKED')
    p,_=hk.admission_projected_review(report['families'][REPO],{NAME:ref});return p


def review_plan(hk,base,role,host,config,revision,ref,docker):
    need(role=='infra' and hk.engine.pending_release_admission(base) is None and not hk.stage_reservations(base,role,host),
         'LEARNING_RELEASE_RECOVERY_REQUIRED')
    row,scope,daemon,retained=observe(hk,docker);need(marker_state(MARKER_DIR)=='open','LEARNING_RELEASE_FENCE_NOT_OPEN')
    doc=probe(docker,row['Id'],'open',idle=False);need(not doc['work']['adminEnabled'],'LEARNING_RELEASE_ADMIN_ENABLED')
    im=checks.inspect(docker,'image',row['Image']);refs=hk.registry_refs(im,REPO)
    need(len(refs)==1 and refs[0]!=ref,'LEARNING_RELEASE_FORWARD_REQUIRED')
    rev=im['Config']['Labels']['org.opencontainers.image.revision'];need(re.fullmatch('[a-f0-9]{40}',rev) and rev!=revision,'LEARNING_RELEASE_REVISION')
    baseline={NAME:dict(container_id=row['Id'],image=refs[0],image_id=row['Image'],revision=rev,
                        compose_sha256=row['Config']['Labels']['com.docker.compose.config-hash'])}
    targets=[[NAME,PROJECT,'runner',ref,REPO]]
    with tempfile.TemporaryDirectory(prefix='learning-review-',dir=base) as tmp:
        overlay=Path(tmp)/'candidate.json';hk.atomic_config(overlay,{'services':{'runner':{'image':ref,'pull_policy':'never'}}})
        _,before,old_hash,new_hash=compose_review(hk,docker,row,ref,overlay)
        need(old_hash==baseline[NAME]['compose_sha256'] and checks.inspect(docker,'image',before['services']['runner']['image'])['Id']==row['Image'],
             'LEARNING_RELEASE_COMPOSE_DRIFT')
    plan=dict(revision=revision,targets=targets,baseline=baseline,config_sha256=hk.engine.digest(config),
              projection=projection(hk,base,role,host,config,ref,docker),scope=scope,daemon=daemon,retained=retained,
              compose_render_sha256=hk.engine.digest(before),candidate_compose_sha256=new_hash)
    owner=owner_for(hk,plan,hk.engine.digest(plan));hk.admission_intent(role,host,config,revision,targets,baseline,owner=owner)
    continuity(hk,plan,docker);return plan


def sync_dir(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)


def change_marker(opened):
    state=marker_state(MARKER_DIR);path=MARKER_DIR/'open'
    if opened and state=='closed':
        fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
        try:os.fchmod(fd,0o644);os.fsync(fd)
        finally:os.close(fd)
        sync_dir(MARKER_DIR)
    elif not opened and state=='open':
        path.unlink();sync_dir(MARKER_DIR)
    need(marker_state(MARKER_DIR)==('open' if opened else 'closed'),'LEARNING_RELEASE_GATE_POSTCONDITION')


def activate_locked(hk,base,role,host,config,plan,approval,docker,*,drain_seconds=180):
    """Exact approved routine replacement; caller owns deployment.lock.

    Failures before reopening retain the durable image reservation and closed
    marker; failures after reopening retain the reservation without interrupting
    newly admitted sessions. Never cancel sessions, invoke a reaper or guess
    a replacement. A lost Compose response can finalize the exact candidate.
    """
    h=hk.engine;owner=owner_for(hk,plan,approval)
    intent=hk.admission_intent(role,host,config,plan['revision'],plan['targets'],plan['baseline'],owner=owner)
    need(plan['config_sha256']==h.digest(config) and not hk.stage_reservations(base,role,host),'LEARNING_RELEASE_CONFIG_DRIFT')
    active=h.pending_release_admission(base);need(active is None or active['intent']==intent,'LEARNING_RELEASE_RESERVATION_CONFLICT')
    parent=base/'direct-rollouts';parent.mkdir(mode=0o700,exist_ok=True);h.safe_dir(parent)
    folder=parent/('fast-'+plan['revision'][:9]+'-'+approval);folder.mkdir(mode=0o700,exist_ok=True);h.safe_dir(folder)
    def bind(path,value):
        if path.exists() or path.is_symlink():need(h.safe_json(path)==value,'LEARNING_RELEASE_EVIDENCE_DRIFT')
        else:hk.atomic_config(path,value)
    bind(folder/'learning-plan.json',plan);ref=plan['targets'][0][3];b=plan['baseline'][NAME]
    overlay=folder/(NAME+'.json');bind(overlay,{'services':{'runner':{'image':ref,'pull_policy':'never'}}})
    journal=folder/'journal.json';events=[{'event':'prepared','service':None},{'event':'replace-intent','service':NAME},
        {'event':'image-replaced','service':NAME},{'event':'images-replaced','service':None}]
    def body(n):return dict(revision=plan['revision'],targets=plan['targets'],baseline=plan['baseline'],events=events[:n])
    def record(n):hk.atomic_config(journal,body(n))
    if journal.exists() or journal.is_symlink():
        j=h.safe_json(journal);n=len(j['events']);need(1<=n<=4 and j==body(n),'LEARNING_RELEASE_JOURNAL_DRIFT')
    else:record(1);n=1
    if active is None and n>1:
        matches=list(base.glob('release-admission-'+h.digest(intent)+'-replaced-*.json'))
        need(n==4 and len(matches)==1,'LEARNING_RELEASE_HISTORICAL_REVIEW_REQUIRED')
        receipt=h.safe_json(matches[0]);need(receipt['reservation']['intent']==intent and receipt['reservation']['id']==h.digest(intent) and
             receipt['outcome']=='replaced' and receipt['journal']==str(journal) and
             matches[0].name=='release-admission-'+h.digest(intent)+'-replaced-'+h.digest(receipt)[:16]+'.json',
             'LEARNING_RELEASE_ARCHIVE_DRIFT');return 'historical-complete'
    row,old=continuity(hk,plan,docker);cmd=compose_commands(hk,plan,overlay,docker,row)
    close=folder/'close-intent.json';opening=folder/'open-intent.json'
    if old:
        need(n<=2 and not os.path.lexists(opening),'LEARNING_RELEASE_JOURNAL_LIVE_DRIFT')
        if active is None:
            need(marker_state(MARKER_DIR)=='open' and not os.path.lexists(close) and
                 projection(hk,base,role,host,config,ref,docker)==plan['projection'],'LEARNING_RELEASE_APPROVAL_DRIFT')
            initial=probe(docker,row['Id'],'open',idle=False);need(not initial['work']['adminEnabled'],'LEARNING_RELEASE_ADMIN_ENABLED')
        else:need(active['families'][REPO]['projection']==plan['projection'],'LEARNING_RELEASE_APPROVAL_DRIFT')
        doc,ids=hk.admission_prepare_and_pull(base,role,host,config,plan['revision'],plan['targets'],plan['baseline'],docker,owner=owner)
        need(doc['families'][REPO]['projection']==plan['projection'] and ids[ref]!=b['image_id'],'LEARNING_RELEASE_APPROVAL_DRIFT')
        if not os.path.lexists(close):need(marker_state(MARKER_DIR)=='open','LEARNING_RELEASE_UNOWNED_CLOSURE')
        bind(close,{'reservation':doc['id'],'container':row['Id']});change_marker(False)
        deadline=time.monotonic()+drain_seconds
        while True:
            try:drain_review(docker,row['Id'],marker=MARKER_DIR);break
            except RuntimeError as exc:
                if str(exc) not in ('LEARNING_RELEASE_WORKLOAD_BUSY','LEARNING_RELEASE_EXECUTOR_BUSY','LEARNING_RELEASE_NETWORK_BUSY','LEARNING_RELEASE_WORKSPACE_BUSY') or time.monotonic()>=deadline:raise
                time.sleep(2)
        hk.admission_verify_pulled(base,doc,docker)
        row,old=continuity(hk,plan,docker);need(old and compose_commands(hk,plan,overlay,docker,row)==cmd,'LEARNING_RELEASE_COMPOSE_DRIFT')
        record(2);proof=drain_review(docker,row['Id'],marker=MARKER_DIR)
        need(proof['executor']=={k:plan['daemon'][k] for k in ('id','root')},'LEARNING_RELEASE_EXECUTOR_DRIFT')
        continuity(hk,plan,docker)
        subprocess.run(cmd+['up','-d','--no-deps','--no-build','--pull','never','--force-recreate','--wait','--wait-timeout','240','runner'],
                       check=True,stdin=subprocess.DEVNULL,timeout=300,env=compose_env())
    else:
        need(active is not None and n>=2,'LEARNING_RELEASE_UNREVIEWED_REPLACEMENT');doc=active
    need(h.safe_json(close)=={'reservation':doc['id'],'container':b['container_id']},'LEARNING_RELEASE_CLOSE_EVIDENCE')
    row,old=continuity(hk,plan,docker);need(not old and str(overlay) in row['Config']['Labels']['com.docker.compose.project.config_files'].split(',') and
         compose_commands(hk,plan,overlay,docker,row)==cmd,'LEARNING_RELEASE_REPLACEMENT_UNCERTAIN')
    if not os.path.lexists(opening):
        proof=drain_review(docker,row['Id'],marker=MARKER_DIR)
        need(proof['executor']=={k:plan['daemon'][k] for k in ('id','root')},'LEARNING_RELEASE_EXECUTOR_DRIFT')
        record(4)
        hk.verify_direct_admission(base,doc,journal,docker,learning=True)
        bind(opening,{'reservation':doc['id'],'candidate':container_identity(row)})
    else:
        need(h.safe_json(opening)=={'reservation':doc['id'],'candidate':container_identity(row)} and h.safe_json(journal)==body(4),
             'LEARNING_RELEASE_OPEN_EVIDENCE')
        hk.verify_direct_admission(base,doc,journal,docker,learning=True)
    if marker_state(MARKER_DIR)=='closed':
        proof=drain_review(docker,row['Id'],marker=MARKER_DIR)
        need(proof['executor']=={k:plan['daemon'][k] for k in ('id','root')},'LEARNING_RELEASE_EXECUTOR_DRIFT')
        continuity(hk,plan,docker);change_marker(True)
    probe(docker,row['Id'],'open',idle=False)
    row,old=continuity(hk,plan,docker);need(not old and h.safe_json(opening)['candidate']==container_identity(row),'LEARNING_RELEASE_OPEN_DRIFT')
    hk.verify_direct_admission(base,doc,journal,docker,learning=True);hk.admission_archive(base,doc,'replaced',str(journal))
    return 'complete'


def activate(hk,plan,approval):
    """Host entry for a provenance-bound operator; not a standalone CLI."""
    base=hk.engine.BASE;fd=hk.engine.acquire_deployment_lock(base)
    try:
        role,host,config=hk.admission_context()
        return activate_locked(hk,base,role,host,config,plan,approval,hk.engine.D)
    finally:os.close(fd)
