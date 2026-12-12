"""The production counterpart to the existing short-lived committed grants.
Exact admitted operation and database binding only; no secret in grant files.
"""
import hashlib,json,os,re,stat,tempfile,time,fcntl
from pathlib import Path
import control
import hosted_committed_authority as committed
from fenced_state import require,private_file

TTL_MS=committed.TTL_MS
SKEW_MS=committed.SKEW_MS
FIELDS={'projectId','ownerId','hostname','operationId','deploymentId','sourceVersion','artifactHash','objectSha256','snapshotSha256','phase','activationToken','resourceId','allocationId','database','clusterSystemId','issuedAtMs','expiresAtMs'}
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
    if g['phase']=='pending':
        # Provider ACK may be durable before the platform CAS commits. That
        # brief interval must not revoke the already running candidate.
        require(g['activationToken'] is None and (state['fence']=='0' or state['fence']=='1' and state['intent']==op and state['activation'] is not None),'HOSTING_GRANT_FENCE')
    else:
        require(g['phase']=='committed' and isinstance(g['activationToken'],str) and TOKEN.fullmatch(g['activationToken']) and state['fence']=='1' and state['intent']==op and state['activation'] is not None and state['activation']['activatedAt']==g['activationToken'],'HOSTING_GRANT_FENCE')
    return g

def directory(root,create=True):
    d=root/'runtime-grants'
    if create:d.mkdir(mode=0o700,exist_ok=True)
    s=d.lstat();require(d.resolve()==d and stat.S_ISDIR(s.st_mode) and s.st_uid==os.getuid() and stat.S_IMODE(s.st_mode)==0o700,'HOSTING_GRANT_DIRECTORY')
    return d

def read(root,entry):
    return validate(control.read_private(directory(root)/'grant.json'),entry,committed.read_runtime(root,entry['operation']['projectId']))

def install(root,entry,g):
    return install_record(root,entry,g,'grant',validate,FIELDS-{'issuedAtMs','expiresAtMs','phase','activationToken'},True)

def install_record(root,entry,g,name,validator,binding,phase_check=False):
    require(name in ('grant','route'),'HOSTING_GRANT_NAME')
    d=directory(root)
    fd=os.open(d/(name+'.lock'),os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        private_file(fd);fcntl.flock(fd,fcntl.LOCK_EX)
        validator(g,entry,committed.read_runtime(root,entry['operation']['projectId']))
        dest=d/(name+'.json')
        if os.path.lexists(dest):
            old=control.read_private(dest)
            require(type(old.get('issuedAtMs')) is int and old['issuedAtMs']<g['issuedAtMs'],'HOSTING_GRANT_REPLAY')
            require(all(old.get(k)==g[k] for k in binding),'HOSTING_GRANT_BINDING_CHANGED')
            require(not phase_check or old.get('phase')!='committed' or g['phase']=='committed','HOSTING_GRANT_REGRESSION')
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
