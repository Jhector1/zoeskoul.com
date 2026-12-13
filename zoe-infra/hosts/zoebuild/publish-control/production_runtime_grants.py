"""The production counterpart to the existing short-lived committed grants.
Exact admitted operation and database binding only; no secret in grant files.
"""
import hashlib, json, os, re, stat, tempfile, time, fcntl
from pathlib import Path
import publication_state as state_io
from fenced_state import require,private_file,generation,intent

TTL_MS=state_io.TTL_MS
SKEW_MS=state_io.SKEW_MS
FIELDS={'projectId','ownerId','hostname','operationId','sourceOperationId','fence','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256','phase','activationToken','resourceId','allocationId','database','clusterSystemId','issuedAtMs','expiresAtMs'}
ID=re.compile(r'[A-Za-z0-9_-]{4,128}\Z')
HEX=re.compile(r'[a-f0-9]{64}\Z')
TOKEN=re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00\Z')

def derive_database(project,allocation):
    return 'zb_'+hashlib.sha256(json.dumps([project,'production',allocation],separators=(',',':')).encode()).hexdigest()[:40]

def validate(g,entry,state,now=None):
    now=time.time_ns()//1000000 if now is None else now
    require(isinstance(g,dict) and set(g)==FIELDS,'HOSTING_GRANT_SHAPE')
    require(type(g['issuedAtMs']) is int and type(g['expiresAtMs']) is int and g['expiresAtMs']-g['issuedAtMs']==TTL_MS and 0<g['issuedAtMs']<=now+SKEW_MS and now<g['expiresAtMs'],'HOSTING_GRANT_EXPIRED')
    op=entry['operation'];t=op['target']
    require(entry['databaseRequired'] is True and g['projectId']==op['projectId'] and g['operationId']==op['operationId'] and g['hostname']==entry['host'] and g['snapshotSha256']==entry['snapshotSha256'] and all(g[k]==t[k] for k in ('deploymentId','sourceVersion','artifactHash','objectSha256')) and type(g['sourceVersion']) is int,'HOSTING_GRANT_IDENTITY')
    require(all(isinstance(g[k],str) and ID.fullmatch(g[k]) for k in ('ownerId','resourceId')) and isinstance(g['allocationId'],str) and re.fullmatch(r'[a-f0-9]{32}',g['allocationId']) and isinstance(g['clusterSystemId'],str) and re.fullmatch(r'\d{1,20}',g['clusterSystemId']) and g['database']==derive_database(g['projectId'],g['allocationId']),'HOSTING_GRANT_DATABASE')
    intent(op,g['projectId'])
    expected=generation(op['expectedGeneration']);observed=generation(state['fence'])
    require(isinstance(g['sourceOperationId'],str) and ID.fullmatch(g['sourceOperationId']) and generation(g['fence'])==expected+1 and (op['action']=='rollback' or op['action']=='publish' and g['sourceOperationId']==op['operationId']),'HOSTING_GRANT_SOURCE')
    applied=observed==expected+1 and state['intent']==op and state['activation'] is not None
    if g['phase']=='pending':
        # Pending publish authority is generation-relative, including the brief
        # provider-ACK/platform-CAS interval. Rollback additionally binds the
        # original retained relay and an independently verified platform proof.
        require(op['action'] in ('publish','rollback') and g['activationToken'] is None and (observed==expected or applied),'HOSTING_GRANT_FENCE')
    else:
        require(g['phase']=='committed' and isinstance(g['activationToken'],str) and TOKEN.fullmatch(g['activationToken']) and applied and state['activation']['activatedAt']==g['activationToken'],'HOSTING_GRANT_FENCE')
    return g

def private_directory(d,create):
    if create:d.mkdir(mode=0o700,exist_ok=True)
    s=d.lstat();require(d.resolve()==d and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,'HOSTING_GRANT_DIRECTORY')
    return d

def directory(root,create=True):
    return private_directory(root/'runtime-grants',create)

def source_binding(g):
    # Retain the original immutable publication binding in target.json. The
    # activation operation and fence are separate, renewable authority.
    return {**{k:g[k] for k in FIELDS-{'issuedAtMs','expiresAtMs','phase','activationToken','operationId','sourceOperationId','fence'}},'operationId':g['sourceOperationId']}

def retained_binding(root,entry):
    op=entry['operation'];target=op['target']
    bridge=private_directory(private_directory(root/target['objectSha256'],False)/'database-runtime',False)
    b=state_io.read_private(bridge/'target.json',200000)['binding']
    require(isinstance(b,dict) and set(b)==FIELDS-{'issuedAtMs','expiresAtMs','phase','activationToken','sourceOperationId','fence'} and b['projectId']==op['projectId'] and b['hostname']==entry['host'] and b['snapshotSha256']==entry['snapshotSha256'] and all(b[k]==target[k] for k in ('deploymentId','sourceVersion','artifactHash','objectSha256')) and isinstance(b['operationId'],str) and ID.fullmatch(b['operationId']),'HOSTING_RETAINED_GRANT_BINDING')
    return b

def runtime_directory(root,entry,create=False):
    operation=entry['operation'];op=operation['operationId'] if operation['action']=='publish' else retained_binding(root,entry)['operationId']
    require(isinstance(op,str) and ID.fullmatch(op),'HOSTING_GRANT_OPERATION')
    return private_directory(directory(root,create)/op,create)

def validate_source(root,entry,g,state):
    validate(g,entry,state)
    if entry['operation']['action']=='rollback':
        require(source_binding(g)==retained_binding(root,entry),'HOSTING_RETAINED_GRANT_BINDING')
    return g

def read(root,entry):
    return validate_source(root,entry,state_io.read_private(runtime_directory(root,entry)/'activation-grant.json'),state_io.read_runtime(root,entry['operation']['projectId']))

def install(root,entry,g):
    return install_record(root,entry,g,'grant',lambda grant,e,state:validate_source(root,e,grant,state),FIELDS-{'issuedAtMs','expiresAtMs','phase','activationToken','operationId','fence'},True)

def install_record(root,entry,g,name,validator,binding,phase_check=False):
    require(name in ('grant','route'),'HOSTING_GRANT_NAME')
    validator(g,entry,state_io.read_runtime(root,entry['operation']['projectId']))
    d=runtime_directory(root,entry,True) if name=='grant' else directory(root)
    fd=os.open(d/(name+'.lock'),os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        private_file(fd);fcntl.flock(fd,fcntl.LOCK_EX)
        validator(g,entry,state_io.read_runtime(root,entry['operation']['projectId']))
        dest=d/('activation-grant.json' if name=='grant' else 'route.json')
        if os.path.lexists(dest):
            old=state_io.read_private(dest)
            require(type(old.get('issuedAtMs')) is int and old['issuedAtMs']<g['issuedAtMs'],'HOSTING_GRANT_REPLAY')
            same=all(old.get(k)==g[k] for k in binding)
            # A retained DB relay stays bound to the original publication;
            # only a strictly newer activation may replace its lease.
            advance_db=name=='grant' and same and old.get('operationId')!=g['operationId'] and generation(old['fence'])<generation(g['fence'])
            if name=='grant':require(advance_db or old.get('operationId')==g['operationId'] and old.get('fence')==g['fence'],'HOSTING_GRANT_REGRESSION')
            advance=name=='route' and old.get('operationId')!=g['operationId'] and all(old.get(k)==g[k] for k in ('projectId','ownerId','hostname')) and isinstance(old.get('fence'),str) and generation(old['fence'])<generation(g['fence'])
            require(same or advance,'HOSTING_GRANT_BINDING_CHANGED')
            require(not phase_check or advance_db or old.get('phase')!='committed' or g['phase']=='committed','HOSTING_GRANT_REGRESSION')
        out,tmp=tempfile.mkstemp(prefix='.grant-',dir=d)
        try:
            with os.fdopen(out,'w') as f:
                json.dump(g,f,separators=(',',':'),allow_nan=False);f.flush();os.fsync(f.fileno())
            os.replace(tmp,dest)
            dd=os.open(d,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(dd)
            finally:os.close(dd)
        finally:
            if os.path.lexists(tmp):os.unlink(tmp)
    finally:os.close(fd)
    return {'state':('runtime' if name=='grant' else 'route')+'-grant-installed','operationId':g['operationId'],'issuedAtMs':g['issuedAtMs']}
