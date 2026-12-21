"""Recover a verified, pre-authorization publication snapshot drift.

No changes to the installed coordinator or its source pin. An old partially
bound run is archived only if it has never enrolled a peer or been approved.
The regular preparation, staging and bind checks remain the sole authority.
"""
import json
import os
from pathlib import Path
import shlex
import uuid

import release_build as build
import release_preflight as preflight

need=build.need
DRIFT='ROUTINE_RETAINED_PUBLICATION_DRIFT'
MARKER='AUTO_BIND_RECOVERABLE'
LABELS={'prepare':'.coordinated-preparation.json','stage':'.coordinated-hosted-stage.json','bind':'.hosted-bind.json'}


class PublicationDrift(RuntimeError):
    def __init__(self,tool):
        need(isinstance(tool,str) and build.HEX.fullmatch(tool),'AUTO_RECOVERY_TOOL')
        super().__init__(DRIFT);self.tool=tool


def classified_bind(dispatch,engine,*args,**kwargs):
    """Only classify the known remote RuntimeError, never an SSH failure.

    Keep the deployed ZIP bytes unchanged. The error-only wrapper is the
    outer operator transport, not a modification of any pinned module.
    """
    import application_update as app
    import deploy as transport

    class Engine:
        def __getattr__(self,name):return getattr(engine,name)
        def ssh(self,m,role,command,*a,**kw):
            prefix='sudo /usr/bin/python3 -I -B -c '
            if not command.startswith(prefix):return engine.ssh(m,role,command,*a,**kw)
            parts=shlex.split(command)
            if len(parts)!=13 or parts[5]!=app.STAGE_BOOTSTRAP or parts[11]!='bind':
                return engine.ssh(m,role,command,*a,**kw)
            need(parts[6]==role and build.HEX.fullmatch(parts[8]) and not a and not kw,'AUTO_RECOVERY_TRANSPORT_SCOPE')
            if role!='web':return engine.ssh(m,role,command)
            source="try:\n exec(compile("+repr(parts[5])+",'<bind-bootstrap>','exec'))\nexcept RuntimeError as exc:\n if str(exc)!="+repr(DRIFT)+": raise\n print("+repr(MARKER+'='+DRIFT)+",flush=True)\n"
            parts[5]=source
            wrapped=shlex.join(parts);need(len(wrapped.encode())<120000,'AUTO_RECOVERY_TRANSPORT_SIZE')
            raw=engine.ssh(m,role,wrapped,capture=True)
            # SSH must have returned normally and the typed marker must be
            # unique, with no normal successful bind receipt.
            need(isinstance(raw,bytes) and len(raw)<=1048576,'AUTO_RECOVERY_TRANSPORT_OUTPUT')
            parser=transport.TransportOutput();parser.feed(raw+b'\n');markers=parser.pins()
            rows=[x for x in raw.splitlines() if x.startswith((MARKER+'=').encode())]
            if rows:
                need(rows==[(MARKER+'='+DRIFT).encode()] and 'ROUTINE_BIND_ROLE' not in markers,'AUTO_RECOVERY_TRANSPORT_MARKER')
                raise PublicationDrift(parts[8])
            return markers
    return dispatch(Engine(),*args,**kwargs)


# Executed under the existing root-only deployment lock. No production
# containers, services, databases, grants, receipt contents or journals are
# edited. A run with any peer enrollment or authorization is NEVER retired.
REMOTE_RETIRE=r'''
import fcntl, hashlib, json, os, pathlib, re, socket, stat, sys, zipfile

def need(ok,code):
    if not ok:raise RuntimeError(code)
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def digest(v):return hashlib.sha256(canonical(v)).hexdigest()
def safe(p,directory=False):
    s=p.lstat()
    need(s.st_uid==0 and not s.st_mode&0o077 and p.resolve()==p and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1),'AUTO_RECOVERY_UNSAFE_PATH')
def exists(p):return os.path.lexists(p)
def sync(p):
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
def retire(base,role,m,cfg,pins,tool,rid,attempt,binding):
    need(os.geteuid()==0 and role in ('web','infra') and socket.gethostname()==m['HOSTS'][role][1],'AUTO_RECOVERY_HOST')
    need(all(re.fullmatch('[a-f0-9]{64}',x) for x in (tool,rid,pins['web'],pins['infra'])) and re.fullmatch('[a-f0-9]{32}',attempt),'AUTO_RECOVERY_RUN_PIN')
    mh=digest(m);need(rid==digest({'kind':'routine-update-v1','manifest_sha256':mh,'release':cfg,'prepared':pins,'tool_sha256':tool}),'AUTO_RECOVERY_SCOPE')
    scope={'schema':1,'run_id':rid,'manifest_sha256':mh,'web_plan':pins['web'],'infra_plan':pins['infra']}
    value={'schema':1,'scope':scope,'manifest':m,'release':cfg,'prepared':pins,'tool_sha256':tool,'role':role,'mutation_authorized':False}
    safe(base,True);runs=base/'runs';safe(runs,True)
    lock=base/'deployment.lock';fd=os.open(lock,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        safe(lock);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        root=base/'superseded-unapproved-routines'
        if not exists(root):root.mkdir(mode=0o700);sync(base)
        safe(root,True)
        src=runs/rid;dest=root/(rid+'-'+attempt);code='routine-code-'+tool
        def check(d):
            safe(d,True)
            # Absence of peer, journal, approval, and every other mutation
            # artifact is stronger than checking status alone.
            need(set(x.name for x in d.iterdir())=={'routine.json',code},'AUTO_RECOVERY_RUN_NOT_PRISTINE')
            p=d/'routine.json';safe(p);need(json.loads(p.read_bytes())==value,'AUTO_RECOVERY_BINDING_IDENTITY')
            c=d/code;safe(c,True);p=c/'package.zip';safe(p)
            need(0<p.stat().st_size<=2097152 and hashlib.sha256(p.read_bytes()).hexdigest()==tool,'AUTO_RECOVERY_PACKAGE_PIN')
            with zipfile.ZipFile(p) as z:
                names=z.namelist()
                need(len(names)==len(set(names)) and all(re.fullmatch('[a-zA-Z0-9_-]+[.](py|json|tar[.]gz|yml)',n) for n in names) and set(x.name for x in c.iterdir())==set(names)|{'package.zip'},'AUTO_RECOVERY_PACKAGE_INVENTORY')
                for n in names:
                    q=c/n;safe(q);need(q.read_bytes()==z.read(n),'AUTO_RECOVERY_PACKAGE_DRIFT')
                need(json.loads(z.read('hosted-stage-binding.json'))==binding,'AUTO_RECOVERY_HOSTED_BINDING')
        if exists(dest):
            need(not exists(src),'AUTO_RECOVERY_DUPLICATE_RUN');check(dest);return 'archived'
        if not exists(src):
            need(role=='web','AUTO_RECOVERY_INFRA_BIND_MISSING');return 'absent'
        check(src);os.rename(src,dest);sync(runs);sync(root);return 'archived'
    finally:os.close(fd)

if __name__=='__main__':
    os.umask(0o077)
    role,m,cfg,pins,tool,rid,attempt,binding=json.loads(sys.argv[1])
    result=retire(pathlib.Path('/var/lib/zoebuild-deploy'),role,m,cfg,pins,tool,rid,attempt,binding)
    print('AUTO_RECOVERY_RETIRED='+result,flush=True)
'''


def retire_remote(engine,m,cfg,pins,tool,rid,attempt,binding):
    # Web first: no stale web controller can subsequently authorize the old
    # transaction. In the observed failure web was never bound.
    for role in ('web','infra'):
        payload=json.dumps([role,m,cfg,pins,tool,rid,attempt,binding],separators=(',',':'))
        command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(REMOTE_RETIRE)+' '+shlex.quote(payload)
        need(len(command.encode())<120000,'AUTO_RECOVERY_TRANSPORT_SIZE')
        raw=engine.ssh(m,role,command,capture=True)
        result=preflight.marker(raw,'AUTO_RECOVERY_RETIRED')
        need(result=='archived' or role=='web' and result=='absent','AUTO_RECOVERY_RETIRE_RESULT')


def pending_path(state,revision):return state/(revision+'.preparation-recovery.json')


def original_path(state,revision,label):return state/(revision+LABELS[label])


def archive_path(state,revision,attempt,label):return state/(revision+'.superseded-'+attempt+'-'+label+'.json')


def read(path):return json.loads(preflight.private_read(path))


def write_once(path,value):
    if path.exists():need(read(path)==value,'AUTO_RECOVERY_ARCHIVE_DRIFT')
    else:build.atomic_receipt(path,value)


def begin(state,m,revision,tool):
    import application_update_activation as act
    paths={k:original_path(state,revision,k) for k in LABELS}
    originals={k:read(p) for k,p in paths.items()}
    old=originals['bind'];prep=originals['prepare'];stage=originals['stage']
    need(old['schema']==1 and old['phase']=='bind-intent' and old['activation_authorized'] is False and prep['phase']=='prepared' and stage['phase']=='staged' and all(v['activation_authorized'] is False for v in originals.values()),'AUTO_RECOVERY_NOT_UNAPPROVED')
    cfg=old['identity']['release'];attached=old['identity']['binding'];pins=attached['request']['prepared']
    need(cfg['release']==revision and cfg.get('runtime_policy',{}).get('coordinated_release') is True and not cfg.get('migration_plan') and not cfg.get('post_schema_plan'),'AUTO_RECOVERY_RELEASE_SCOPE')
    need(prep['identity']['release']==cfg and prep['prepared']['pins']==pins and stage['identity']=={'release':cfg,'request':attached['request']} and stage['result']==attached['result'],'AUTO_RECOVERY_RECEIPT_SCOPE')
    need(attached['request']['preparation_sha256']==build.sha(preflight.private_read(paths['prepare'])),'AUTO_RECOVERY_PREPARE_PIN')
    scope=act.routine_scope(m,cfg,pins,tool);attempt=uuid.uuid4().hex
    # Keep all three old receipts. Write intent last so a partial local copy
    # cannot cause retirement; no application or build receipts are touched.
    hashes={}
    for key,p in paths.items():
        dst=archive_path(state,revision,attempt,key);write_once(dst,originals[key])
        hashes[key]=build.sha(preflight.private_read(p))
        need(build.sha(preflight.private_read(dst))==hashes[key],'AUTO_RECOVERY_ARCHIVE_BYTES')
    value={'schema':1,'revision':revision,'attempt':attempt,'scope':scope,'tool':tool,'hashes':hashes,'reason':DRIFT,'phase':'retiring','activation_authorized':False}
    p=pending_path(state,revision);need(not p.exists(),'AUTO_RECOVERY_ALREADY_PENDING');write_once(p,value)
    print('AUTOMATED_PREPARATION_RECOVERY=RECORDED',flush=True)


def finish(state,engine,m,revision,identity,*,retire=retire_remote):
    import application_update_activation as act
    p=pending_path(state,revision)
    if not p.exists():return
    v=read(p);attempt=v['attempt'];need(v['schema']==1 and v['revision']==revision and v['reason']==DRIFT and v['phase']=='retiring' and v['activation_authorized'] is False and isinstance(attempt,str) and len(attempt)==32 and all(c in '0123456789abcdef' for c in attempt),'AUTO_RECOVERY_INTENT_SCOPE')
    paths={k:original_path(state,revision,k) for k in LABELS};old={}
    for key in LABELS:
        src=archive_path(state,revision,attempt,key);raw=preflight.private_read(src)
        need(build.sha(raw)==v['hashes'][key],'AUTO_RECOVERY_ARCHIVE_PIN');old[key]=json.loads(raw)
    prep=old['prepare'];bind=old['bind'];cfg=identity['release'];attached=bind['identity']['binding'];pins=attached['request']['prepared']
    need(prep['identity']==identity and bind['identity']=={'release':cfg,'binding':attached,'manifest_sha256':identity['manifest_sha256'],'source_sha256':identity['source_sha256']} and bind['phase']=='bind-intent' and bind['activation_authorized'] is False,'AUTO_RECOVERY_IDENTITY_DRIFT')
    need(v['scope']==act.routine_scope(m,cfg,pins,v['tool']),'AUTO_RECOVERY_SCOPE_DRIFT')
    reset={k:prep[k] for k in ('schema','identity','activation_authorized','stage')};reset['phase']='staged'
    # Validate all live pointers before touching either host. On restart the
    # only allowed partial progress is a reset stage pointer / absent files.
    for key,path in paths.items():
        if path.exists():
            live=read(path)
            need(live==old[key] or key=='prepare' and live==reset,'AUTO_RECOVERY_LOCAL_POINTER_DRIFT')
        else:need(key!='prepare','AUTO_RECOVERY_STAGE_POINTER_MISSING')
    retire(engine,m,cfg,pins,v['tool'],v['scope']['run_id'],attempt,attached)
    # Both old scopes now confirmed inert. Re-use the existing candidate
    # image stage pins, but require fresh preparation and hosted plan pins.
    build.atomic_receipt(paths['prepare'],reset)
    for key in ('bind','stage'):
        if paths[key].exists():paths[key].unlink()
    write_once(archive_path(state,revision,attempt,'recovery'),{**v,'phase':'superseded'})
    p.unlink()
    fd=os.open(state,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
    print('AUTOMATED_PREPARATION_RECOVERY=SUPERSEDED REBUILD_REQUIRED=NO',flush=True)
