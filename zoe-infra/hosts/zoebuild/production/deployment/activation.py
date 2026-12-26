"""Prepare a non-secret, immutable activation plan from a completed host run.
No migration, service replacement, SSH change, or image removal is performed.
"""
import collections, copy, hashlib, ipaddress, json, os, pathlib, pwd, re, socket, stat, subprocess, sys, tarfile, tempfile, urllib.parse
P=pathlib.Path
WEB_PHASES={'stage-images','configuration','receiver-parity','catalog-status','candidate-commercial-configuration','worker-release-check','backup','health'}
INFRA_PHASES={'stage-images','configuration','hosting-runtime-check','backup','health'}
COMPONENTS={'zoebuild-web-zoebuild-1':'app','zoebuild-web-zoebuild-generation-worker-1':'app','zoebuild-web-zoebuild-private-authority-1':'app','zoebuild-web-zoebuild-ingress-signer-1':'signer','zoebuild-runner-runner-1':'runner'}
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def canonical(x):return json.dumps(x,sort_keys=True,separators=(',',':')).encode()
def sha(x):return hashlib.sha256(x).hexdigest()
def read(p):return json.loads(p.read_text())
def safe_root(p,directory=False):
    s=p.lstat();need(not p.is_symlink() and (stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode)) and s.st_uid==0 and not s.st_mode&0o077,'UNSAFE_PREPARED_RUN_PATH')
def check_state(s,role,id,revision):
    expected=WEB_PHASES if role=='web' else INFRA_PHASES
    need(s.get('role')==role and s.get('run_id')==id and s.get('release')==revision and s.get('status')=='prepared' and s.get('current')=='activation-not-authorized','PREPARED_JOURNAL_IDENTITY')
    need(set(s.get('phases',{}))==expected and all(v.get('status')=='passed' for v in s['phases'].values()),'PREPARED_PHASES_INCOMPLETE')
    need(isinstance(s['phases']['backup'].get('evidence'),str),'PREPARED_BACKUP_MISSING')
def rewrite_control_keys(auth,old,new):
    need(all(isinstance(x,str) and re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',x) for x in (old,new)) and old!=new,'HOSTING_UPGRADE_CONTROLLER_SCOPE')
    text=auth.decode('utf-8');seen=set();keys=set();result=[]
    for line in text.splitlines(keepends=True):
        if not line.strip() or line.lstrip().startswith('#'):
            result.append(line);continue
        # No extra permissions/options, unknown commands, duplicate roles or
        # shared keys. Preserve byte-for-byte comments and newline formatting.
        pattern=r'(restrict,command="/usr/bin/python3 -B '+re.escape(old)+r'/production_hosted_control[.]py (--ssh(?:-renewal)?)"|command="/usr/bin/python3 -B '+re.escape(old)+r'/production_hosted_control[.]py (--ssh(?:-renewal)?)",restrict)([ \t]+ssh-ed25519[ \t]+([A-Za-z0-9+/=_-]+)(?:[ \t]+[^\r\n]*)?)(\r?\n)?'
        # Existing deployments may additionally restrict the worker key to
        # one IPv4 source. Preserve that exact prefix; never accept a wildcard,
        # address list, CIDR, arbitrary option, or remove the source restriction.
        source=re.match(r'^from="([0-9.]+)",',line)
        body=line
        if source:
            try:valid=str(ipaddress.IPv4Address(source.group(1)))==source.group(1)
            except ValueError:valid=False
            need(valid,'HOSTING_UPGRADE_SSH_SCOPE');body=line[source.end():]
        match=re.fullmatch(pattern,body);need(match is not None,'HOSTING_UPGRADE_SSH_SCOPE')
        role=match.group(2) or match.group(3);key=match.group(5)
        need(source is None or role=='--ssh','HOSTING_UPGRADE_SSH_SCOPE')
        need(role not in seen and key not in keys,'HOSTING_UPGRADE_SSH_DUPLICATE')
        seen.add(role);keys.add(key);result.append(line.replace(old,new,1))
    need('--ssh' in seen and seen<= {'--ssh','--ssh-renewal'},'HOSTING_UPGRADE_SSH_SCOPE')
    return ''.join(result).encode('utf-8')


def overlay(service,ref):return {'services':{service:{'image':ref,'pull_policy':'never'}}}
def check_overlay(base,actual,service,ref):
    wanted=copy.deepcopy(base);wanted['services'][service].update(image=ref,pull_policy='never')
    need(wanted==actual,'COMPOSE_OVERLAY_CHANGED_UNRELATED_CONFIGURATION:'+service)
def compose_json(c,cmd):
    try:return json.loads(c.out(cmd+['--profile','*','config','--format','json']))
    except (subprocess.SubprocessError,ValueError):raise RuntimeError('ACTIVATION_COMPOSE_RESOLUTION_FAILED') from None
# Required private media configuration for routine application deployments.
# Stable host/container paths are a storage contract, not release identities.
MEDIA_STATE_ROOT=P('/var/lib/zoebuild-deploy')
MEDIA_ROOT=MEDIA_STATE_ROOT/'media-secrets'
MEDIA_FILE='zoebuild-media-r2.json'
MEDIA_HOST=MEDIA_ROOT/MEDIA_FILE
MEDIA_TARGET='/home/node/.zoeskoul/secrets/'+MEDIA_FILE
MEDIA_UID=1000
GEMINI_FILE='zoebuild-video-gemini.json'
GEMINI_HOST=MEDIA_ROOT/GEMINI_FILE
GEMINI_TARGET='/home/node/.zoeskoul/secrets/'+GEMINI_FILE
GEMINI_SERVICES=('zoebuild','zoebuild-generation-worker')
PUBLISH_FILE='zoebuild-publish-r2.json'
PUBLISH_HOST=MEDIA_ROOT/PUBLISH_FILE
PUBLISH_TARGET='/home/node/.zoeskoul/secrets/'+PUBLISH_FILE
PUBLISH_SERVICES=('zoebuild-generation-worker',)
DOMAIN_FILE='zoebuild-custom-domain.json'
DOMAIN_HOST=MEDIA_ROOT/DOMAIN_FILE
DOMAIN_TARGET='/home/node/.zoeskoul/secrets/'+DOMAIN_FILE
DOMAIN_SERVICES=('zoebuild',)
DATABASE_BROWSER_FILE='zoebuild-database-browser.json'
DATABASE_BROWSER_HOST=MEDIA_ROOT/DATABASE_BROWSER_FILE
DATABASE_BROWSER_TARGET='/home/node/.zoeskoul/secrets/'+DATABASE_BROWSER_FILE
DATABASE_BROWSER_SERVICES=('zoebuild','zoebuild-private-authority')
PAGES_TOKEN_HOST=MEDIA_ROOT/'zoebuild-cloudflare-pages-token.json'
PAGES_TOKEN_TARGET='/run/zoebuild-cloudflare-pages-token.json'
PAGES_WORKER_SERVICE='zoebuild-generation-worker'
PREVIEW_EDGE_HOST=MEDIA_ROOT/'zoebuild-cloudflare-preview.json'
PREVIEW_EDGE_TARGET='/run/zoebuild-cloudflare-preview.json'
PREVIEW_EDGE_FLAG='ZOEBUILD_CLOUDFLARE_PREVIEW_CONFIG_FILE'
PREVIEW_EDGE_LEGACY=('ZOEBUILD_CLOUDFLARE_PREVIEW_DOMAIN','ZOEBUILD_CLOUDFLARE_PREVIEW_ORIGIN_HOST','ZOEBUILD_CLOUDFLARE_PREVIEW_EDGE_SECRET')
SECRET_KINDS=('r2','gemini','publish','custom-domain','database-browser','cloudflare-preview','cloudflare-pages-token')

def secret_fields(kind):
    need(kind in SECRET_KINDS,'MEDIA_SECRET_KIND')
    if kind=='cloudflare-preview':return {'secret':r'[a-f0-9]{64}'}
    if kind=='cloudflare-pages-token':return {'apiToken':r'[A-Za-z0-9_-]{20,512}'}
    if kind=='database-browser':return {'secret':r'[a-f0-9]{64}','url':r'https://[0-9.]+:33004/api/internal/build/preview-source-authority','caB64':r'[A-Za-z0-9+/]+={0,2}'}
    if kind=='custom-domain':return {'zoneId':r'[a-f0-9]{32}','apiToken':r'[A-Za-z0-9._-]{20,512}'}
    return MEDIA_FIELDS if kind in ('r2','publish') else {'apiKey':r'[A-Za-z0-9_.-]{20,512}'}
MEDIA_FIELDS={'accountId':r'[0-9a-f]{32}','bucket':r'[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])','accessKeyId':r'[A-Za-z0-9]{16,128}','secretAccessKey':r'[A-Za-z0-9+/=_-]{16,256}'}

def media_config(raw,kind="r2"):
    fields=secret_fields(kind)
    def unique(pairs):
        out={}
        for k,v in pairs:
            need(k not in out,'MEDIA_SECRET_INVALID');out[k]=v
        return out
    need(0<len(raw)<=4096,'MEDIA_SECRET_SIZE')
    try:v=json.loads(raw,object_pairs_hook=unique)
    except (ValueError,UnicodeError):raise RuntimeError('MEDIA_SECRET_INVALID') from None
    need(isinstance(v,dict) and set(v)==set(fields) and all(isinstance(v[k],str) and re.fullmatch(p,v[k]) for k,p in fields.items()),'MEDIA_SECRET_INVALID')
    if kind in ('cloudflare-preview','cloudflare-pages-token'):need(raw==canonical(v),'CLOUDFLARE_PREVIEW_SECRET_CANONICAL_FORMAT')
    if kind=='database-browser':
        import base64,ssl
        ip=urllib.parse.urlsplit(v['url']).hostname
        need(private_browser_address(ip),'DATABASE_BROWSER_PRIVATE_ADDRESS')
        try:
            ca=base64.b64decode(v['caB64'],validate=True)
            need(base64.b64encode(ca).decode()==v['caB64'] and ca.count(b'-----BEGIN CERTIFICATE-----')==1 and b'PRIVATE KEY' not in ca,'DATABASE_BROWSER_CA')
            ssl.create_default_context(cadata=ca.decode('ascii'))
        except (ValueError,UnicodeError,ssl.SSLError):raise RuntimeError('DATABASE_BROWSER_CA') from None
    return v

def private_browser_address(ip):
    try:a=ipaddress.IPv4Address(ip)
    except (ValueError,TypeError):return False
    return str(a)==ip and any(a in ipaddress.IPv4Network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16'))

def read_media_secret(path,uid,kind="r2"):
    try:
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and 0<st.st_size<=4096,'MEDIA_SECRET_UNSAFE')
            raw=f.read(4097)
    except OSError:raise RuntimeError('MEDIA_SECRET_MISSING_OR_UNREADABLE') from None
    media_config(raw,kind);return raw

def media_parent(path):
    # No writable or symlinked ancestor under which an unprivileged user can
    # replace the secret directory or its contents.
    need(path.is_absolute() and '..' not in path.parts,'MEDIA_SECRET_PARENT_PATH')
    # Check from the root down so an unsafe ancestor is never traversed.
    for p in reversed((path,*path.parents)):
        try:s=p.lstat()
        except OSError:raise RuntimeError('MEDIA_SECRET_PARENT_UNAVAILABLE:'+str(p)) from None
        need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'MEDIA_SECRET_PARENT_UNSAFE:'+str(p))

def distinct_publish_bucket(media_raw,publish_raw):
    media=media_config(media_raw,'r2');publish=media_config(publish_raw,'publish')
    need((media['accountId'],media['bucket'])!=(publish['accountId'],publish['bucket']),'PUBLISH_BUCKET_MUST_BE_SEPARATE')
    need(media['accessKeyId']!=publish['accessKeyId'] and media['secretAccessKey']!=publish['secretAccessKey'],'PUBLISH_CREDENTIAL_MUST_BE_SEPARATE')

def media_host_ready():
    media_parent(MEDIA_ROOT);safe_root(MEDIA_STATE_ROOT,True);safe_root(MEDIA_ROOT,True)
    media=read_media_secret(MEDIA_HOST,MEDIA_UID)
    if os.path.lexists(GEMINI_HOST):read_media_secret(GEMINI_HOST,MEDIA_UID,"gemini")
    if os.path.lexists(PUBLISH_HOST):distinct_publish_bucket(media,read_media_secret(PUBLISH_HOST,MEDIA_UID,"publish"))
    if os.path.lexists(DOMAIN_HOST):read_media_secret(DOMAIN_HOST,MEDIA_UID,"custom-domain")
    if os.path.lexists(DATABASE_BROWSER_HOST):read_media_secret(DATABASE_BROWSER_HOST,MEDIA_UID,'database-browser')
    if os.path.lexists(PAGES_TOKEN_HOST):read_media_secret(PAGES_TOKEN_HOST,MEDIA_UID,'cloudflare-pages-token')

def install_media_secret(host,staging,kind="r2"):
    secret_fields(kind)
    import fcntl
    need(os.geteuid()==0 and socket.gethostname()==host,'MEDIA_PROVISION_HOST')
    need(re.fullmatch(r'/tmp/zb-media\.[A-Za-z0-9]{8}/secret.json',staging),'MEDIA_PROVISION_STAGING')
    path=P(staging);uid=pwd.getpwnam('deploy').pw_uid;st=path.parent.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700,'MEDIA_PROVISION_STAGING_DIR')
    need(kind!='database-browser','DATABASE_BROWSER_HOST_ENROLLMENT_REQUIRED')
    raw=read_media_secret(path,uid,kind)
    install_media_raw(kind,lambda:raw)

def install_media_raw(kind,raw_factory):
    import fcntl
    base=MEDIA_STATE_ROOT;media_parent(base);safe_root(base,True)
    fd=os.open(base/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise RuntimeError('HOST_DEPLOYMENT_ALREADY_RUNNING') from None
        # Never rotate a live bind-mounted secret as a side effect of provisioning.
        for journal in (base/'runs').glob('*/routine-journal.json'):
            safe_root(journal);need(read(journal)['status'] in ('passed','opened','rolled-back','aborted-before-maintenance','drain-aborted'),'MEDIA_PROVISION_ACTIVE_UPDATE')
        media_parent(MEDIA_ROOT.parent)
        # Refuse ambiguous existing secrets rather than silently migrate or rotate.
        if kind=='r2':need(not os.path.lexists(P('/opt/zoeskoul/secrets/zoebuild-media')/MEDIA_FILE),'MEDIA_PREVIOUS_LOCATION_PRESENT_REVIEW_REQUIRED')
        else:media_host_ready()
        raw=raw_factory();media_config(raw,kind)
        if kind=='publish':distinct_publish_bucket(read_media_secret(MEDIA_HOST,MEDIA_UID),raw)
        if kind=='r2' and os.path.lexists(PUBLISH_HOST):distinct_publish_bucket(raw,read_media_secret(PUBLISH_HOST,MEDIA_UID,'publish'))
        if not os.path.lexists(MEDIA_ROOT):MEDIA_ROOT.mkdir(mode=0o700)
        media_parent(MEDIA_ROOT);safe_root(MEDIA_ROOT,True)
        write_media_secret({'r2':MEDIA_HOST,'gemini':GEMINI_HOST,'publish':PUBLISH_HOST,'custom-domain':DOMAIN_HOST,'database-browser':DATABASE_BROWSER_HOST,'cloudflare-preview':PREVIEW_EDGE_HOST,'cloudflare-pages-token':PAGES_TOKEN_HOST}[kind],raw,MEDIA_UID,MEDIA_UID,kind)
        media_host_ready();print('MEDIA_SECRET_PROVISIONED=PASS CONFIGURATION_ACTIVATED=NO',flush=True)
        if kind=='cloudflare-preview':print('CLOUDFLARE_PREVIEW_SECRET_STAGED=PASS CONFIGURATION_ACTIVATED=NO',flush=True)
        if kind=='cloudflare-pages-token':print('CLOUDFLARE_PAGES_TOKEN_STAGED=PASS CONFIGURATION_ACTIVATED=NO',flush=True)
        if kind=='gemini':print('VIDEO_PROVIDER_SECRET_PROVISIONED=PASS',flush=True)
        if kind=='publish':print('PUBLISH_R2_SECRET_PROVISIONED=PASS',flush=True)
        if kind=='custom-domain':print('CUSTOM_DOMAIN_SECRET_PROVISIONED=PASS PROVIDER_REVIEW_REQUIRED=YES',flush=True)
        if kind=='database-browser':print('DATABASE_BROWSER_CREDENTIAL_STAGED=PASS LIVE_TLS_PREFLIGHT=PASS CONFIGURATION_ACTIVATED=NO',flush=True)
    finally:os.close(fd)

# Enroll only on the already accepted Web host. The credential is generated
# there, never transported or printed. No database query or service restart.
def enroll_database_browser(host):
    need(os.geteuid()==0 and socket.gethostname()==host,'DATABASE_BROWSER_ENROLLMENT_HOST')
    install_media_raw('database-browser',database_browser_enrollment_bytes)

# The editor and private authority already share these Compose networks.
# Match the existing Fly receiver's service-name transport: host-published
# ports are for the external Runner, not container-to-container hairpin NAT.
def database_browser_peer_addresses(editor,authority):
    left=editor['NetworkSettings']['Networks'];right=authority['NetworkSettings']['Networks'];addresses=set()
    for name in ('zoeskoul_db_private','zoebuild-web_zoebuild_outbound'):
        if name not in left or name not in right:continue
        a,b=left[name],right[name]
        need(bool(re.fullmatch(r'[a-f0-9]{64}',a.get('NetworkID') or '')) and a['NetworkID']==b.get('NetworkID'),'DATABASE_BROWSER_PRIVATE_NETWORK_IDENTITY')
        need('zoebuild-private-authority' in (b.get('Aliases') or []) and private_browser_address(b.get('IPAddress')) and private_browser_address(a.get('IPAddress')) and a['IPAddress']!=b['IPAddress'],'DATABASE_BROWSER_PRIVATE_NETWORK_IDENTITY')
        addresses.add(b['IPAddress'])
    need(bool(addresses),'DATABASE_BROWSER_PRIVATE_NETWORK_SCOPE')
    return sorted(addresses)

def database_browser_enrollment_bytes():
    import base64,secrets
    docker=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
    def out(stage,args):
        try:return subprocess.check_output(docker+args,stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=25)
        except subprocess.TimeoutExpired:raise RuntimeError('DATABASE_BROWSER_'+stage+'_TIMEOUT') from None
        except subprocess.CalledProcessError:raise RuntimeError('DATABASE_BROWSER_'+stage+'_EXEC_FAILED') from None
        except OSError:raise RuntimeError('DATABASE_BROWSER_'+stage+'_EXEC_UNAVAILABLE') from None
    rows={}
    for service in DATABASE_BROWSER_SERVICES:
        name='zoebuild-web-'+service+'-1';values=json.loads(out('SERVICE_INSPECT_'+('EDITOR' if service=='zoebuild' else 'AUTHORITY'),['inspect','--type','container',name]));need(len(values)==1,'DATABASE_BROWSER_SERVICE_IDENTITY')
        row=values[0];labels=row['Config']['Labels'];need(row['Name']=='/'+name and row['State']['Running'] is True and labels['com.docker.compose.project']=='zoebuild-web' and labels['com.docker.compose.service']==service,'DATABASE_BROWSER_SERVICE_IDENTITY')
        env={}
        for pair in row['Config']['Env']:
            key,_,value=pair.partition('=');need(key not in env,'DATABASE_BROWSER_ENV_DUPLICATE');env[key]=value
        need(env.get('NODE_ENV')=='production' and not any(env.get(k) for k in ('ZOEBUILD_DATABASE_BROWSER_SECRET','ZOEBUILD_DATABASE_BROWSER_URL','ZOEBUILD_DATABASE_BROWSER_CA_B64')),'DATABASE_BROWSER_LEGACY_CONFIGURATION')
        rows[service]=(row,env)
    authority,e=rows['zoebuild-private-authority'];editor,ee=rows['zoebuild'];need(authority['Image']==editor['Image'],'DATABASE_BROWSER_SERVICE_IMAGE_MISMATCH')
    endpoint=e.get('ZOEBUILD_INTERNAL_AUTHORITY_HOST','');ip,sep,port=endpoint.partition(':');need(sep==':' and port=='33004' and private_browser_address(ip),'DATABASE_BROWSER_PRIVATE_ADDRESS')
    ports=authority['NetworkSettings']['Ports'].get('33004/tcp');need(ports==[{'HostIp':ip,'HostPort':'33004'}],'DATABASE_BROWSER_AUTHORITY_BINDING')
    mounts=[m for m in authority['Mounts'] if m['Destination']=='/run/zoebuild-authority-tls'];need(len(mounts)==1 and mounts[0]['Type']=='bind' and mounts[0]['RW'] is False and mounts[0]['Source']=='/opt/zoeskoul/secrets/zoebuild-authority-tls','DATABASE_BROWSER_AUTHORITY_TLS_MOUNT')
    addresses=database_browser_peer_addresses(editor,authority)
    ca=out('AUTHORITY_CA_READ',['exec',authority['Id'],'cat','/run/zoebuild-authority-tls/ca.pem']);need(0<len(ca)<=2800,'DATABASE_BROWSER_CA_SIZE')
    url='https://'+endpoint+'/api/internal/build/preview-source-authority';encoded=base64.b64encode(ca).decode()
    if os.path.lexists(DATABASE_BROWSER_HOST):
        raw=read_media_secret(DATABASE_BROWSER_HOST,MEDIA_UID,'database-browser');existing=media_config(raw,'database-browser');need(existing['url']==url and existing['caB64']==encoded,'DATABASE_BROWSER_EXISTING_BINDING_REVIEW_REQUIRED');secret=existing['secret']
    else:
        secret=secrets.token_hex(32);raw=canonical({'url':url,'caB64':encoded,'secret':secret})
    media_config(raw,'database-browser')
    need(all(secret!=env.get(k) for _,env in rows.values() for k in ('ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET','ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET')),'DATABASE_BROWSER_CREDENTIAL_COLLISION')
    # Unauthenticated private endpoint must fail closed, but the TLS identity
    # and network path from the editor must be valid. Only the public CA goes
    # into argv; the credential stays in memory and the protected file.
    # Return a fixed, non-secret outcome instead of stderr, raw HTTP headers,
    # exception text, certificate contents, or Docker argv.
    probe="""const https=require('node:https'),dns=require('node:dns'),{checkServerIdentity}=require('node:tls');let done=false;
const u=new URL(process.argv[1]),targets=new Set(JSON.parse(process.argv[3]));
const lookup=(hostname,options,callback)=>dns.lookup(hostname,{family:4,all:true},(error,rows)=>{if(error)return callback(error);if(!rows.length||rows.some(r=>!targets.has(r.address)))return callback(Object.assign(new Error('PEER_ADDRESS_MISMATCH'),{code:'PEER_ADDRESS_MISMATCH'}));if(options.all)return callback(null,rows);callback(null,rows[0].address,4);});
const report=value=>{if(!done){done=true;process.stdout.write(value);}};
const transportCodes=new Set(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN','PEER_ADDRESS_MISMATCH','ABORT_ERR','ERR_TLS_CERT_ALTNAME_INVALID','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_SSL_WRONG_VERSION_NUMBER']);
try{const r=https.request({hostname:'zoebuild-private-authority',family:4,port:33004,path:u.pathname,method:'POST',ca:Buffer.from(process.argv[2],'base64'),rejectUnauthorized:true,minVersion:'TLSv1.2',agent:false,lookup,checkServerIdentity:(_name,cert)=>checkServerIdentity(u.hostname,cert),headers:{host:u.host,'content-type':'application/json','content-length':'2'},signal:AbortSignal.timeout(8000)},s=>{s.resume();s.on('error',()=>report('RESPONSE_ERROR'));s.on('aborted',()=>report('RESPONSE_ABORTED'));s.on('end',()=>report(s.statusCode!==403?'HTTP_STATUS_'+s.statusCode:s.headers['x-zoe-runner-authority']!=='standalone-v1'?'AUTHORITY_MARKER_MISSING':'PASS'));});r.on('error',e=>report(transportCodes.has(e.code)?e.code:'TRANSPORT_ERROR'));r.end('{}');}catch{report('PROBE_SETUP_ERROR');}"""
    result=out('EDITOR_TLS_PROBE',['exec',editor['Id'],'node','-e',probe,url,encoded,json.dumps(addresses,separators=(',',':'))])
    if result!=b'PASS':
        allowed={b'ECONNREFUSED',b'ECONNRESET',b'ETIMEDOUT',b'EHOSTUNREACH',b'ENETUNREACH',b'ENOTFOUND',b'EAI_AGAIN',b'PEER_ADDRESS_MISMATCH',b'ABORT_ERR',b'ERR_TLS_CERT_ALTNAME_INVALID',b'CERT_HAS_EXPIRED',b'CERT_NOT_YET_VALID',b'DEPTH_ZERO_SELF_SIGNED_CERT',b'SELF_SIGNED_CERT_IN_CHAIN',b'UNABLE_TO_VERIFY_LEAF_SIGNATURE',b'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',b'ERR_SSL_WRONG_VERSION_NUMBER',b'RESPONSE_ERROR',b'RESPONSE_ABORTED',b'AUTHORITY_MARKER_MISSING',b'TRANSPORT_ERROR',b'PROBE_SETUP_ERROR'}
        code=result.decode('ascii') if result in allowed or re.fullmatch(rb'HTTP_STATUS_[1-5][0-9]{2}',result) else 'INVALID_PROBE_RESPONSE'
        raise RuntimeError('DATABASE_BROWSER_EDITOR_TLS_'+code)
    for service,(row,_) in rows.items():
        current=json.loads(out('SERVICE_RECHECK_'+('EDITOR' if service=='zoebuild' else 'AUTHORITY'),['inspect','--type','container','zoebuild-web-'+service+'-1']))[0];need(current['Id']==row['Id'] and current['State']['Running'] is True and current['State']['StartedAt']==row['State']['StartedAt'] and current['NetworkSettings']['Networks']==row['NetworkSettings']['Networks'],'DATABASE_BROWSER_SERVICE_CHANGED')
    return raw

def write_media_secret(path,raw,uid,gid,kind="r2"):
    media_config(raw,kind)
    if os.path.lexists(path):
        import hmac
        need(hmac.compare_digest(read_media_secret(path,uid,kind),raw),'MEDIA_SECRET_ALREADY_EXISTS_NO_ROTATION')
        return
    tmpfd,tmp=tempfile.mkstemp(prefix='.media-',dir=path.parent)
    try:
        with os.fdopen(tmpfd,'wb') as f:
            f.write(raw);f.flush();os.fchown(f.fileno(),uid,gid);os.fchmod(f.fileno(),0o600);os.fsync(f.fileno())
        os.link(tmp,path,follow_symlinks=False)
    finally:os.unlink(tmp)
    sync=os.open(path.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(sync)
    finally:os.close(sync)

def secret_mount(host,target):return {'type':'bind','source':str(host),'target':target,'read_only':True,'bind':{'create_host_path':False}}
def media_mount():return secret_mount(MEDIA_HOST,MEDIA_TARGET)
def gemini_mount():return secret_mount(GEMINI_HOST,GEMINI_TARGET)
def publish_mount():return secret_mount(PUBLISH_HOST,PUBLISH_TARGET)
def domain_mount():return secret_mount(DOMAIN_HOST,DOMAIN_TARGET)
def database_browser_mount():return secret_mount(DATABASE_BROWSER_HOST,DATABASE_BROWSER_TARGET)
def pages_worker_requested(policy):return (policy or {}).get("cloudflare_pages_worker") is True

def pages_worker_mounts(service,policy=None):
    if service!=PAGES_WORKER_SERVICE or not pages_worker_requested(policy):return []
    pages_worker_host_ready()
    return [secret_mount(PREVIEW_EDGE_HOST,PREVIEW_EDGE_TARGET),secret_mount(PAGES_TOKEN_HOST,PAGES_TOKEN_TARGET)]

def pages_worker_host_ready():
    preview_edge_host_ready();read_media_secret(PAGES_TOKEN_HOST,MEDIA_UID,"cloudflare-pages-token")

def media_mounts(service,policy=None):
    return pages_worker_mounts(service,policy)+[media_mount()]+([gemini_mount()] if service in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST) else [])+([publish_mount()] if service in PUBLISH_SERVICES and os.path.lexists(PUBLISH_HOST) else [])+([domain_mount()] if service in DOMAIN_SERVICES and os.path.lexists(DOMAIN_HOST) else [])+([database_browser_mount()] if service in DATABASE_BROWSER_SERVICES and os.path.lexists(DATABASE_BROWSER_HOST) else [])
# Explicit, non-secret runtime settings only; never copy credentials between services.
# Reviewed deployed controller closure and exact single-file successor.
RPC_TRANSPORT_PRIOR_PINS={'controller/dependency_transfer.py': '62895020c32ab272aba5de857b5a409b75b927c8c73a2548e880ed4c36ed75b6', 'controller/fenced_state.py': '855a14c6f35a24f40b6548e6934a052317fd3eb0421caabea19a4227873149d3', 'controller/hosted_application_http.py': '4eb79fb2d1eeb1ca1f1fe40c89b918dbdfd8253614f1fe000426d3c0a1e3a435', 'controller/hosted_database_relay.mjs': '6d587cc5b18fb265dbe8398aed430a75fc0d3030cbff14d9017fbf9e9c85b4b3', 'controller/production_database_runtime.py': '5d20f4a19e1c577e907932eb7f15d8731b36b46842b8927b691139a074f037d9', 'controller/production_gateway.py': 'c603f2b4e78dca93be38c905e7cf3c56b2770d500245083e73f03514c3abdb09', 'controller/production_hosted_control.py': 'a02d14c157267ff824e81aa3ebc3dbe4e9c6d31cfd7a55cc9cced83fe168dd14', 'controller/production_route_grants.py': '5848688e97e703840baee91423b3dc24a4d49a929a63a5ba5b486d6bc294b961', 'controller/production_runtime.py': '50eb44faf349acefb76d8c0a826914e4c7ced9515a5a2320ae6612ce1f5a9784', 'controller/production_runtime_grants.py': '463416ac86530490032945af19488c62249d8b4c8313e39a0ace4c5508ece816', 'controller/publication_http.py': '5afd02df7553edb1dc5263277c7f0e4244f72d87c79c1c80b826384bf9ca3330', 'controller/publication_runtime.py': '7c1e217ef6dfb330f2dd18eb1f56e789459f6bc5e8f66f115968e8ec7c7b64d5', 'controller/publication_state.py': '096190abebb1c3413b6f755d23783c825de64cd6b9a1ac6f74c9ca69bbeaec07', 'controller/standalonePostgresRelay.ts': '7e8560ac385da6311bedc630ba984936992339876abd54146389ab0977ae6485'}
RPC_TRANSPORT_NEXT_PINS={**RPC_TRANSPORT_PRIOR_PINS,'controller/hosted_application_http.py':'9a6f6200ef5e2413ad8d6f5c945b7c277a5b379ba7edb7f4b3f76ede0f83dfa3'}

# Exact reviewed static-reuse successor; also valid as a retained closure.
STATIC_REUSE_NEXT_PINS={**RPC_TRANSPORT_NEXT_PINS,
    'controller/dependency_transfer.py':'2a624967fa1889341b1e5b4314f9aaf904f995c4e8c593b81d225e48555632d5',
    'controller/production_runtime.py':'3c231750143d852a9f1fd9b54bbe8d6568a81c2a5c218fd955f63484cafe79b3'}

# Exact V15.4 controller closure. The existing database-aware gateway primitive
# may use this successor only with the reviewed predecessor and coverage proof.
# This is not authorization to replace the hosted runtime or bypass the
# coordinated release/activation fences.
V154_CONTROLLER_PINS={**STATIC_REUSE_NEXT_PINS,
    'controller/production_database_runtime.py':'77a20649918409ca86f1bc841d35dbc2c485be6c8bae4499df02a60125597d07',
    'controller/production_hosted_control.py':'0308bfa368893f78a7db47db214f708d76cf73e00f326bfa3715ac77f150fca4',
    'controller/production_runtime.py':'b620263903b789cae1b0062629260b457ba5d1303ee065f13295672b856a1d21',
    'controller/publication_runtime.py':'af5a570acb666b1b9eea9ed819dd6873ef126cef7430f68acbf72e3c6b42981e',
    'controller/publication_state.py':'022409c0b9fcc69e2e2466aab7fc1f016593f1256f817cbe4aa2dc7e557d889e'}

OCCUPIED_PRIOR={**V154_CONTROLLER_PINS, **{
    name:RPC_TRANSPORT_PRIOR_PINS[name] for name in (
        'controller/production_database_runtime.py','controller/production_hosted_control.py')}}
OCCUPIED_NEXT={**V154_CONTROLLER_PINS,
    'controller/production_gateway.py':'e440ea28cdfeeb833d1330716f75e65cb0f9b52bd91fea28579689f3b0dfadc8',
    'controller/publication_http.py':'34fd66fc502decdd2bca9ecb9da37097ca30222c8bfe8db1e109da7291d2711b'}

# Exact controller-only artifact-order restoration. Prior V15.5 closure remains immutable.
ARTIFACT_HOTFIX_NEXT={**OCCUPIED_NEXT,
    'controller/production_runtime.py':'a7eb25ee3a8d3f478db1754ab0e5d5602b761545dc212a1042fae68fc44f59ca',
    'controller/publication_http.py':'ac83a4744f5d5f800cca33eeb30377c2c32fe2c78c03b8b928d0f23c239034e8',
}

# Static gateway-only successor. Keep V15.6 branding, domain limits and runtime.
OCCUPIED_PLATFORM_REDIRECT={**ARTIFACT_HOTFIX_NEXT,
    'controller/production_gateway.py':'7d2a1316589e75e7a480a5b835af38a9b7c2586508e284a072f2c4ff02b81a7c',
}

# Exact presentation-only candidate for local packaging and CI evidence.
# Deliberately NOT admitted to a live gateway transition or renewal policy.
BRANDING_PRESENTATION_NEXT={**ARTIFACT_HOTFIX_NEXT,
    'controller/publication_http.py':'3d348fa3b4b22a72d1ced158c2f7aad59f2f68d1d46ff8fc502c1cde33e68ed5',
}

# Candidate-only redirect parity; exact activation admission is separate.
PLATFORM_REDIRECT_NEXT={**BRANDING_PRESENTATION_NEXT,
    'controller/production_gateway.py':'7d2a1316589e75e7a480a5b835af38a9b7c2586508e284a072f2c4ff02b81a7c',
}

# Candidate-only independent hostname capacity. Not a live transition authorization.
MULTI_DOMAIN_NEXT={**PLATFORM_REDIRECT_NEXT,
    'controller/production_route_grants.py':'202edda39e2de19f68111dee6fe4172a0689fe62fa6f7748ebd55be2a9711a45',
}

RUNTIME_POLICY_KEYS={'fly_max_gateways','multipart_customer_upload','managed_replacement','runtime_dependency_export','project_thumbnails','ingress_signer_image','retained_ingress_signer_image','ingress_maintenance_progress','retained_storage_admission','custom_domains','shared_web','hosted_renewal','preview_budget','cloudflare_preview_signer','cloudflare_pages_worker','live_web_search','cloudflare_pages_preview','cloudflare_pages_runner','redirect_transition','coordinated_release','private_authority_hosting','rpc_transport_transition','database_rollout','retain_published_runtimes','renderer_image','retain_shared_web','v154_controller_transition'}

PRIVATE_AUTHORITY_HOSTING_ENV={
    'ZOEBUILD_HOSTED_FENCED_PRODUCTION':'1',
    'ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY':'1',
    'ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN':'https://zoebuild.site',
    'ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN':'https://build.zoeskoul.com',
}

def verify_private_authority_hosting_peer(row):
    actual=row.get('Config',{}).get('Env',[])
    need(all([v for v in actual if v.startswith(k+'=')]==[k+'='+value] for k,value in PRIVATE_AUTHORITY_HOSTING_ENV.items()),'PRIVATE_AUTHORITY_HOSTING_PEER_DRIFT')

def verify_private_authority_hosting_candidate(peers, service, required=False):
    # Initial dark installations remain dark. Once either peer is hosting,
    # an image-only plan must not lose the reviewed private-authority policy.
    # Use the same canonical verifier as the explicit configuration rollout.
    need(len(peers)==2,'PRIVATE_AUTHORITY_HOSTING_PEERS_MISSING')
    active=any(any(v in ('ZOEBUILD_HOSTED_FENCED_PRODUCTION=1',
                         'ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY=1')
                   for v in row.get('Config',{}).get('Env',[])) for row in peers)
    if not active and not required:return
    for peer in peers:verify_private_authority_hosting_peer(peer)
    env=service.get('environment',{})
    need(isinstance(env,dict),'PRIVATE_AUTHORITY_HOSTING_CANDIDATE_INVALID')
    verify_private_authority_hosting_peer({'Config':{'Env':[k+'='+str(v) for k,v in env.items()]}})

def database_rollout_policy(proof):
    """Exact read-only two-host renewal baseline for a coordinated rollout."""
    fields={'schema','routes','databaseCoverage','routeCoverage','renewalImage','renewalRevision','serviceIdentity','activationAuthorized','productionMutated'}
    need(isinstance(proof,dict) and set(proof)==fields and type(proof['schema']) is int and proof['schema']==1 and
         proof['activationAuthorized'] is False and proof['productionMutated'] is False and
         type(proof['routes']) is int and 1<=proof['routes']<=16 and
         isinstance(proof['routeCoverage'],str) and re.fullmatch('[a-f0-9]{64}',proof['routeCoverage']) and
         isinstance(proof['renewalImage'],str) and re.fullmatch(r'ghcr[.]io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}',proof['renewalImage']) and
         isinstance(proof['renewalRevision'],str) and re.fullmatch('[a-f0-9]{40}',proof['renewalRevision']),'DATABASE_ROLLOUT_POLICY_SCOPE')
    coverage=proof['databaseCoverage'];identity=proof['serviceIdentity']
    need(isinstance(coverage,dict) and set(coverage)=={'projects','sha256'} and
         isinstance(coverage['projects'],list) and 1<=len(coverage['projects'])<=proof['routes'] and
         all(isinstance(k,str) and re.fullmatch('[A-Za-z0-9_-]{4,128}',k) for k in coverage['projects']) and
         coverage['projects']==sorted(set(coverage['projects'])) and
         isinstance(coverage['sha256'],str) and re.fullmatch('[a-f0-9]{64}',coverage['sha256']),'DATABASE_ROLLOUT_COVERAGE_SCOPE')
    need(isinstance(identity,dict) and set(identity)=={'id','image_id','started_at','restart_count'} and
         isinstance(identity['id'],str) and re.fullmatch('[a-f0-9]{64}',identity['id']) and
         isinstance(identity['image_id'],str) and re.fullmatch('sha256:[a-f0-9]{64}',identity['image_id']) and
         isinstance(identity['started_at'],str) and bool(identity['started_at']) and type(identity['restart_count']) is int and identity['restart_count']>=0,'DATABASE_ROLLOUT_SERVICE_SCOPE')
    return proof


def v154_controller_policy(value):
    # Distinct from the intermediate RPC-only successor. The package digest
    # is subsequently verified against every reviewed controller source pin.
    need(isinstance(value,dict) and set(value)=={'controller_pins','bundle_sha256'} and
         value['controller_pins']==V154_CONTROLLER_PINS and isinstance(value['bundle_sha256'],str) and
         re.fullmatch('[a-f0-9]{64}',value['bundle_sha256']),'V154_CONTROLLER_POLICY')
    return value


# Three separately authenticated controller inventories exceed the original
# two-inventory file budget. Keep all other policies at their historical cap.
REDIRECT_REFRESH_POLICY_BYTES=16*1024
def reviewed_policy_size(value,size):
    runtime_policy(value)
    renewal=value.get('hosted_renewal',{})
    limit=REDIRECT_REFRESH_POLICY_BYTES if renewal.get('refresh_service') and renewal.get('retained_redirect_controller_pins') else 4096
    need(0<size<=limit,'RUNTIME_POLICY_FILE')
    return value

def runtime_policy(value):
    need(isinstance(value,dict) and bool(value) and set(value)<=RUNTIME_POLICY_KEYS,'UPDATE_RUNTIME_POLICY_SCOPE')
    for k,v in value.items():
        if k in ('ingress_signer_image','retained_ingress_signer_image'):need(isinstance(v,str) and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:[a-f0-9]{64}',v),'UPDATE_INGRESS_SIGNER_IMAGE_PIN')
        elif k=='shared_web':shared_web_policy(v)
        elif k=='hosted_renewal':renewal_handoff_policy(v)
        elif k=='database_rollout':database_rollout_policy(v)
        elif k=='retain_published_runtimes':need(v is True,'RETAIN_PUBLISHED_RUNTIMES_SCOPE')
        elif k=='preview_budget':preview_budget_policy(v)
        elif k=='renderer_image':renderer_image_policy(v)
        elif k=='v154_controller_transition':v154_controller_policy(v)
        elif k=='redirect_transition':
            need(isinstance(v,dict) and set(v)=={'controller_pins','bundle_sha256','before_sha256','after_sha256'} and all(isinstance(v[x],str) and re.fullmatch('[a-f0-9]{64}',v[x]) for x in ('bundle_sha256','before_sha256','after_sha256')) and v['before_sha256']!=v['after_sha256'] and isinstance(v['controller_pins'],dict) and len(v['controller_pins'])==14 and all(re.fullmatch(r'controller/[A-Za-z_][A-Za-z0-9_.-]*',k) and isinstance(h,str) and re.fullmatch('[a-f0-9]{64}',h) for k,h in v['controller_pins'].items()),'UPDATE_REDIRECT_TRANSITION_PINS')
        elif k=='cloudflare_pages_preview':
            need(isinstance(v,dict) and set(v)=={'account_id','max_projects'} and v['account_id']=='2fc9ab68e709b1df1979a185b8f49040' and type(v['max_projects']) is int and 1<=v['max_projects']<=100,'CLOUDFLARE_PAGES_PREVIEW_POLICY')
        else:need((type(v) is int and 1<=v<=9007199254740991) if k=='fly_max_gateways' else type(v) is bool,'UPDATE_RUNTIME_POLICY_VALUE:'+k)
    need('shared_web' not in value or 'ingress_signer_image' in value,'SHARED_WEB_REQUIRES_INGRESS_FENCE')
    if 'cloudflare_preview_signer' in value:need(value['cloudflare_preview_signer'] is True and ('ingress_signer_image' in value or 'retained_ingress_signer_image' in value),'CLOUDFLARE_PREVIEW_SIGNER_POLICY_SCOPE')
    if 'cloudflare_pages_worker' in value:need(value['cloudflare_pages_worker'] is True and value.get('cloudflare_preview_signer') is True,'CLOUDFLARE_PAGES_WORKER_POLICY_SCOPE')
    if 'cloudflare_pages_preview' in value:
        need(value.get('cloudflare_pages_worker') is True and value.get('cloudflare_preview_signer') is True and ('retained_ingress_signer_image' in value or ('redirect_transition' in value or value.get('coordinated_release') is True) and 'ingress_signer_image' in value),'CLOUDFLARE_PAGES_CUTOVER_REQUIRES_RETAINED_SIGNER')
    if 'cloudflare_pages_runner' in value:need(value['cloudflare_pages_runner'] is True and 'cloudflare_pages_preview' in value,'CLOUDFLARE_PAGES_RUNNER_REQUIRES_PAGES_POLICY')
    if 'ingress_maintenance_progress' in value:need(value['ingress_maintenance_progress'] is True and 'ingress_signer_image' in value,'INGRESS_PROGRESS_POLICY_SCOPE')
    if 'retained_ingress_signer_image' in value:
        need('ingress_signer_image' not in value and 'shared_web' not in value and 'hosted_renewal' in value and (value['hosted_renewal'].get('paired_domains') is True or value['hosted_renewal'].get('refresh_service') is True),'RETAINED_INGRESS_POLICY_SCOPE')
    if 'hosted_renewal' in value:
        renewal=value['hosted_renewal'];paired=renewal.get('paired_domains') is True
        need(('ingress_signer_image' in value or 'retained_ingress_signer_image' in value) and value.get('custom_domains') is paired,'RENEWAL_HANDOFF_DOMAIN_MODE_SCOPE')
        if renewal.get('billing_acl_upgrade') is True:need('retained_ingress_signer_image' in value,'RENEWAL_BILLING_RETAINED_INGRESS_REQUIRED')
        if paired:need(renewal.get('retained_gateway_sha256')==RECOVERED_GATEWAY_SHA256,'RENEWAL_PAIRED_REQUIRES_REVIEWED_RETAINED_GATEWAY')
    if 'redirect_transition' in value:
        renewal=value.get('hosted_renewal',{});need(value.get('custom_domains') is True and renewal.get('paired_domains') is True and not renewal.get('refresh_service') and not renewal.get('billing_acl_upgrade'),'UPDATE_REDIRECT_RENEWAL_SCOPE')
    if 'private_authority_hosting' in value:
        need(value['private_authority_hosting'] is True and value.get('custom_domains') is True and value.get('hosted_renewal',{}).get('paired_domains') is True,'PRIVATE_AUTHORITY_HOSTING_POLICY_SCOPE')
    if 'retain_shared_web' in value:
        need(value['retain_shared_web'] is True and value.get('coordinated_release') is True and 'shared_web' not in value and 'renderer_image' in value,'RETAIN_SHARED_WEB_SCOPE')
    if 'coordinated_release' in value:
        need(value['coordinated_release'] is True and ('shared_web' in value or value.get('retain_shared_web') is True) and 'ingress_signer_image' in value and 'redirect_transition' not in value and value.get('custom_domains') is True and renewal_handoff_settings(value) is not None and value['hosted_renewal'].get('paired_domains') is True and not value['hosted_renewal'].get('refresh_service') and not value['hosted_renewal'].get('billing_acl_upgrade'),'COORDINATED_RELEASE_POLICY')
    if 'database_rollout' in value:
        # The reviewed database-rollout proof is a read-only coverage baseline.
        # It is also carried by an app-only migration rehearsal so the infra
        # renewal coordinator can verify (not deny) a retained DB customer
        # runtime. Activation still requires retain_published_runtimes.
        need(not value.get('redirect_transition'),'DATABASE_ROLLOUT_COORDINATED_SCOPE')
    if 'retain_published_runtimes' in value:
        need(value['retain_published_runtimes'] is True and 'database_rollout' in value and 'rpc_transport_transition' not in value,'RETAIN_PUBLISHED_RUNTIMES_SCOPE')
    if 'v154_controller_transition' in value:
        need(value.get('retain_shared_web') is True and value.get('database_rollout') is not None and
             not any(k in value for k in ('rpc_transport_transition','redirect_transition','retain_published_runtimes')) and
             value.get('hosted_renewal',{}).get('retained_redirect_controller_pins')==RPC_TRANSPORT_PRIOR_PINS,
             'V154_CONTROLLER_TRANSITION_SCOPE')
    if 'rpc_transport_transition' in value:
        need(value['rpc_transport_transition'] is True and value.get('coordinated_release') is True and value.get('hosted_renewal',{}).get('retained_redirect_controller_pins')==RPC_TRANSPORT_PRIOR_PINS,'RPC_TRANSPORT_RELEASE_SCOPE')
    if value.get('hosted_renewal',{}).get('retained_redirect_controller_pins'):
        need('redirect_transition' not in value,'RETAINED_REDIRECT_NO_REPLAY')
        if value['hosted_renewal'].get('refresh_service'):
            # Only a separate static paired refresh with the already enrolled
            # redirect controller and the current signer. No DB/ACL cutover.
            need(value.get('custom_domains') is True and retained_ingress_ref(value) is not None and
                 not any(k in value for k in ('database_rollout','retain_published_runtimes','coordinated_release',
                        'rpc_transport_transition','v154_controller_transition','shared_web')),
                 'RENEWAL_REDIRECT_REFRESH_SCOPE')
    return value

def v154_database_activation_scope(cfg):
    # Only the complete, no-schema coordinated successor is eligible.
    # Host-side approval still requires both immutable bindings and live proofs.
    if not isinstance(cfg,dict) or set(cfg)!={'release','app','runner','runtime_policy'}:return False
    policy=cfg['runtime_policy']
    if not isinstance(policy,dict) or not all(k in policy for k in ('v154_controller_transition','database_rollout','renderer_image','ingress_signer_image')):return False
    if not all(policy.get(k) is True for k in ('coordinated_release','retain_shared_web','private_authority_hosting','custom_domains')):return False
    if not cfg['app'] or not cfg['runner']:return False
    import application_update as app
    try:return app.stage_arguments(cfg['release'],cfg['app'],cfg['runner'],policy=policy)==cfg
    except (RuntimeError,KeyError,TypeError,ValueError):return False


RECOVERED_GATEWAY_SHA256='437866a7aa05d8f219c988f10fdba6daba1a5353de27a573615a99e867dcc00c'
def renewal_handoff_policy(value):
    required={'bundle_sha256','compose_sha256','compatibility'}
    need(isinstance(value,dict) and set(value) in (required,required|{'retained_gateway_sha256'},required|{'retained_gateway_sha256','paired_domains'},required|{'retained_gateway_sha256','refresh_service'},required|{'retained_gateway_sha256','paired_domains','refresh_service'},required|{'retained_gateway_sha256','paired_domains','refresh_service','billing_acl_upgrade'},required|{'retained_gateway_sha256','paired_domains','retained_redirect_controller_pins'},required|{'retained_gateway_sha256','paired_domains','retained_redirect_controller_pins','refresh_service'}) and all(isinstance(value[k],str) and re.fullmatch('[a-f0-9]{64}',value[k]) for k in ('bundle_sha256','compose_sha256')),'RENEWAL_HANDOFF_POLICY_SCOPE')
    if 'paired_domains' in value:need(value['paired_domains'] is True,'RENEWAL_PAIRED_POLICY_MODE')
    if 'refresh_service' in value:need(value['refresh_service'] is True,'RENEWAL_REFRESH_POLICY_MODE')
    if 'billing_acl_upgrade' in value:need(value['billing_acl_upgrade'] is True and value.get('paired_domains') is True and value.get('refresh_service') is True,'RENEWAL_BILLING_ACL_POLICY_MODE')
    v=value['compatibility'];need(isinstance(v,dict) and set(v)=={'schema','predecessor','candidate','canonical_transition','old_controller_revocation_required','paired_domains_require_gateway_upgrade'} and v['schema']==1 and v['canonical_transition']=='passed' and v['old_controller_revocation_required'] is True and v['paired_domains_require_gateway_upgrade'] is True,'RENEWAL_COMPATIBILITY_POLICY')
    for k in ('predecessor','candidate'):
        pins=v[k];need(isinstance(pins,dict) and len(pins)==14 and all(re.fullmatch(r'controller/[A-Za-z_][A-Za-z0-9_.-]*',n) and isinstance(h,str) and re.fullmatch('[a-f0-9]{64}',h) for n,h in pins.items()),'RENEWAL_COMPATIBILITY_PINS')
    need(set(v['predecessor'])==set(v['candidate']),'RENEWAL_COMPATIBILITY_CLOSURE')
    need({k for k in v['predecessor'] if v['predecessor'][k]!=v['candidate'][k]}=={'controller/production_gateway.py','controller/production_hosted_control.py','controller/production_route_grants.py','controller/publication_http.py'},'RENEWAL_COMPATIBILITY_DELTA')
    if 'retained_gateway_sha256' in value:
        need(value['retained_gateway_sha256']==RECOVERED_GATEWAY_SHA256 and v['candidate']['controller/production_gateway.py']!=RECOVERED_GATEWAY_SHA256,'RENEWAL_RETAINED_GATEWAY_PIN')
    if 'retained_redirect_controller_pins' in value:
        pins=value['retained_redirect_controller_pins'];base={**v['candidate'],'controller/production_gateway.py':RECOVERED_GATEWAY_SHA256}
        need(isinstance(pins,dict) and set(pins)==set(base) and all(isinstance(h,str) and re.fullmatch('[a-f0-9]{64}',h) for h in pins.values()) and ({k for k in base if base[k]!=pins[k]}=={'controller/production_gateway.py','controller/production_route_grants.py','controller/publication_http.py'} or pins in (RPC_TRANSPORT_NEXT_PINS,STATIC_REUSE_NEXT_PINS,V154_CONTROLLER_PINS,OCCUPIED_NEXT,ARTIFACT_HOTFIX_NEXT,OCCUPIED_PLATFORM_REDIRECT) and {k for k in base if base[k]!=RPC_TRANSPORT_PRIOR_PINS[k]}=={'controller/production_gateway.py','controller/production_route_grants.py','controller/publication_http.py'}),'RENEWAL_RETAINED_REDIRECT_CLOSURE')
    return value

def renewal_handoff_settings(policy):return renewal_handoff_policy(policy['hosted_renewal']) if policy and 'hosted_renewal' in policy else None

SHARED_WEB_NAME='zoeskoul-web'
SHARED_WEB_TARGET='/run/zoebuild-maintenance'
SHARED_WEB_HOST=P('/var/lib/zoebuild-deploy/public-maintenance')

def shared_web_policy(value):
    # Existing policies retain their off-only semantics. Live activation is an
    # explicit, immutable Admin top-up revision selection, not a generic env edit.
    required={'image','catalog_revision','credit_product_id'}
    need(isinstance(value,dict) and required<=set(value)<=required|{'credit_funding','capability_availability'},'SHARED_WEB_POLICY_SCOPE')
    if 'capability_availability' in value:
        need(value['capability_availability'] is True,'SHARED_WEB_CAPABILITY_AVAILABILITY_SCOPE')
    if 'credit_funding' in value:
        funding=value['credit_funding']
        need(isinstance(funding,dict) and set(funding)=={'mode','topup_revision_id'} and funding['mode']=='live' and isinstance(funding['topup_revision_id'],str) and re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',funding['topup_revision_id']),'SHARED_WEB_CREDIT_FUNDING_SCOPE')
    need(isinstance(value['image'],str) and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-web@sha256:[a-f0-9]{64}',value['image']),'SHARED_WEB_IMAGE_PIN')
    need(isinstance(value['catalog_revision'],str) and re.fullmatch('[a-f0-9]{64}',value['catalog_revision']),'SHARED_WEB_CATALOG_PIN')
    need(isinstance(value['credit_product_id'],str) and re.fullmatch(r'prod_[A-Za-z0-9]{6,64}',value['credit_product_id']),'SHARED_WEB_PRODUCT_PIN')
    return value

def shared_web_settings(policy):
    return shared_web_policy(policy['shared_web']) if policy and 'shared_web' in policy else None

def shared_web_funding_mode(settings):
    shared_web_policy(settings)
    return 'live' if 'credit_funding' in settings else 'off'

def shared_web_environment(settings):
    return {'ZOEBUILD_V1_LIVE_REVISION_ID':settings['catalog_revision'],'ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID':settings['credit_product_id'],'ZOEBUILD_AI_CREDIT_FUNDING_MODE':shared_web_funding_mode(settings),**({'ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED':'1'} if settings.get('capability_availability') is True else {})}

def shared_web_mount():return secret_mount(SHARED_WEB_HOST,SHARED_WEB_TARGET)

def shared_web_overlay(settings):
    doc=overlay('web',settings['image']);doc['services']['web'].update(environment=shared_web_environment(settings),volumes=[shared_web_mount()]);return doc

def check_shared_web_overlay(base,actual,settings):
    # Match all unrelated Compose configuration (including secrets without
    # emitting their values). Only the one image, three public policy values
    # and the reviewed capability compatibility flag and exact sanitized maintenance bind may differ.
    wanted=copy.deepcopy(base);before=wanted['services']['web'];after=actual['services']['web']
    def volumes(service):
        v=service.get('volumes',[]);need(isinstance(v,list) and all(isinstance(x,dict) and isinstance(x.get('target'),str) for x in v),'SHARED_WEB_VOLUME_FORMAT')
        target=P(SHARED_WEB_TARGET)
        need(all(P(x['target'])==target or target not in P(x['target']).parents and P(x['target']) not in target.parents for x in v),'SHARED_WEB_CONFLICTING_MOUNT')
        return v
    old=volumes(before);new=volumes(after)
    prior=[x for x in old if x['target']==SHARED_WEB_TARGET]
    need(len(prior)<=1 and all(x.get('source')==str(SHARED_WEB_HOST) and x.get('type')=='bind' and x.get('read_only') is True for x in prior),'SHARED_WEB_EXISTING_MOUNT_SCOPE')
    need([normalize_media_mount(x) for x in new if x['target']==SHARED_WEB_TARGET]==[shared_web_mount()],'SHARED_WEB_CANDIDATE_MOUNT')
    need([x for x in old if x['target']!=SHARED_WEB_TARGET]==[x for x in new if x['target']!=SHARED_WEB_TARGET],'SHARED_WEB_UNRELATED_MOUNTS')
    before.update(image=settings['image'],pull_policy='never',volumes=new,environment={**(before.get('environment') or {}),**shared_web_environment(settings)})
    need(wanted==actual,'SHARED_WEB_UNRELATED_CONFIGURATION')

def verify_shared_web_runtime(row,settings):
    actual=row.get('Config',{}).get('Env',[])
    need(all([v for v in actual if v.startswith(k+'=')]==[k+'='+value] for k,value in shared_web_environment(settings).items()),'SHARED_WEB_ENVIRONMENT_DRIFT')
    mounts=[x for x in row.get('Mounts',[]) if x.get('Destination')==SHARED_WEB_TARGET]
    need(len(mounts)==1 and mounts[0].get('Type')=='bind' and mounts[0].get('Source')==str(SHARED_WEB_HOST) and mounts[0].get('RW') is False,'SHARED_WEB_MAINTENANCE_MOUNT_DRIFT')

# Preserve the original signed trial policy byte-for-byte. A separate explicit
# scalable policy uses one slot count and an independent per-actor limit.
# Neither form changes the pinned per-container resource limits.
PREVIEW_TRIAL_BUDGET={'memory_mib':2048,'cpu_millis':2000,'host_reserve_mib':3072}
PREVIEW_SCALE_MAX_SLOTS=24
PREVIEW_SCALE_MEMORY_PER_SLOT_MIB=1024
PREVIEW_SCALE_CPU_PER_SLOT_MILLIS=1000
PREVIEW_SCALE_HOST_RESERVE_MIB=3072
PREVIEW_SCALE_HOST_RESERVE_CPUS=2

def preview_budget_policy(value):
    need(isinstance(value,dict) and all(type(v) is int for v in value.values()),'UPDATE_PREVIEW_BUDGET_REVIEW_SCOPE')
    if set(value)=={'slots','max_concurrent_per_actor'}:
        need(2<=value['slots']<=PREVIEW_SCALE_MAX_SLOTS and 1<=value['max_concurrent_per_actor']<=value['slots'],'UPDATE_PREVIEW_BUDGET_REVIEW_SCOPE')
    else:
        need(set(value) in (set(PREVIEW_TRIAL_BUDGET),set(PREVIEW_TRIAL_BUDGET)|{'max_concurrent_per_actor'}) and all(value[k]==v for k,v in PREVIEW_TRIAL_BUDGET.items()) and 1<=value.get('max_concurrent_per_actor',2)<=3,'UPDATE_PREVIEW_BUDGET_REVIEW_SCOPE')
    return value

def preview_budget_resources(value):
    v=preview_budget_policy(value)
    if 'slots' not in v:return dict(PREVIEW_TRIAL_BUDGET,global_limit=3,owner_limit=v.get('max_concurrent_per_actor',2),cpu_count=4)
    slots=v['slots']
    return {'memory_mib':slots*PREVIEW_SCALE_MEMORY_PER_SLOT_MIB,'cpu_millis':slots*PREVIEW_SCALE_CPU_PER_SLOT_MILLIS,
        'host_reserve_mib':PREVIEW_SCALE_HOST_RESERVE_MIB,'global_limit':slots+1,
        'owner_limit':v['max_concurrent_per_actor'],'cpu_count':slots+PREVIEW_SCALE_HOST_RESERVE_CPUS}

def preview_budget_environment(policy):
    if not policy or 'preview_budget' not in policy:return {}
    v=preview_budget_policy(policy['preview_budget'])
    resources=preview_budget_resources(v)
    result={'RUNNER_PREVIEW_BUDGET_MEMORY_MIB':str(resources['memory_mib']),'RUNNER_PREVIEW_BUDGET_CPU_MILLIS':str(resources['cpu_millis'])}
    if 'max_concurrent_per_actor' in v:result['RUNNER_MAX_CONCURRENT_PER_ACTOR']=str(resources['owner_limit'])
    if 'slots' in v:result['RUNNER_MAX_CONCURRENT_GLOBAL']=str(resources['global_limit'])
    return result

def check_preview_budget_inputs(env,policy):
    expected=preview_budget_environment(policy)
    if not expected:return
    need(isinstance(env,dict) and env.get('RUNNER_EXECUTION_POOL')=='zoebuild' and all(env.get(k)==v for k,v in expected.items()),'UPDATE_PREVIEW_BUDGET_ENVIRONMENT')
    def positive(key,default=None):
        v=env.get(key,default);need(isinstance(v,str) and re.fullmatch(r'[1-9][0-9]{0,8}',v),'UPDATE_PREVIEW_BUDGET_INPUT:'+key);return int(v)
    resources=preview_budget_resources(policy['preview_budget'])
    # All slot calculations rely on these exact resource limits. The global
    # ceiling still independently counts other code sessions.
    need(positive('RUNNER_BUILD_MEMORY_LIMIT_MB','384')==PREVIEW_SCALE_MEMORY_PER_SLOT_MIB and positive('RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB','384')==PREVIEW_SCALE_MEMORY_PER_SLOT_MIB and positive('RUNNER_BUILD_CPU_QUOTA','100000')==100000 and positive('RUNNER_MAX_CONCURRENT_GLOBAL')==resources['global_limit'] and positive('RUNNER_MAX_CONCURRENT_PER_ACTOR')==resources['owner_limit'],'UPDATE_PREVIEW_BUDGET_INPUT_DRIFT')

RENDERER_ENV='ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID'


def renderer_image_policy(value):
    # Classic Docker uses a config digest as Id; the production containerd
    # image store uses the single-image manifest digest. Keep config provenance
    # separate from the exact executable local ID in the latter policy.
    need(isinstance(value,dict) and set(value) in ({'image','image_id'},{'image','image_id','config_id'}) and
         isinstance(value['image'],str) and re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild-thumbnail-renderer@sha256:[a-f0-9]{64}',value['image']) and
         isinstance(value['image_id'],str) and re.fullmatch(r'sha256:[a-f0-9]{64}',value['image_id']),'UPDATE_RENDERER_IMAGE_PIN')
    digest=value['image'].split('@')[1]
    if 'config_id' in value:
        need(value['image_id']==digest and isinstance(value['config_id'],str) and
             re.fullmatch(r'sha256:[a-f0-9]{64}',value['config_id']) and value['config_id']!=digest,'UPDATE_RENDERER_IMAGE_PIN')
    else:
        need(value['image_id']!=digest,'UPDATE_RENDERER_IMAGE_PIN')
    return value


def renderer_settings(policy):
    return renderer_image_policy(policy['renderer_image']) if policy and 'renderer_image' in policy else None


def verify_renderer_available(c,policy):
    settings=renderer_settings(policy)
    if settings is None:return
    user,executor=rootless(c,'zoebuild-exec')
    need(user.pw_uid==1001,'UPDATE_RENDERER_EXECUTOR_UID')
    def identity(row):
        need(row.get('Id')==settings['image_id'] and settings['image'] in (row.get('RepoDigests') or []) and
             row.get('Os')=='linux' and row.get('Architecture')=='amd64','UPDATE_RENDERER_LOCAL_IMAGE_IDENTITY')
        if 'config_id' in settings:
            descriptor=row.get('Descriptor')
            need(isinstance(descriptor,dict) and descriptor.get('digest')==settings['image_id'] and
                 descriptor.get('mediaType') in ('application/vnd.oci.image.manifest.v1+json','application/vnd.docker.distribution.manifest.v2+json') and
                 type(descriptor.get('size')) is int and 0<descriptor['size']<=1048576,'UPDATE_RENDERER_LOCAL_MANIFEST_DESCRIPTOR')
    image=c.inspect(executor,'image',settings['image']);identity(image)
    # Look up the very ID the Runner will execute, not only the manifest.
    exact=c.inspect(executor,'image',settings['image_id']);identity(exact)


def verify_retained_renderer(c,policy,row):
    if renderer_settings(policy) is None:return
    env=row.get('Config',{}).get('Env',[])
    values=[x.split('=',1)[1] for x in env if x.startswith(RENDERER_ENV+'=')]
    need([x for x in env if x.startswith('RUNNER_EXECUTION_POOL=')]==['RUNNER_EXECUTION_POOL=zoebuild'] and
         len(values)==1 and re.fullmatch(r'sha256:[a-f0-9]{64}',values[0]),'UPDATE_RENDERER_ROLLBACK_PIN')
    user,executor=rootless(c,'zoebuild-exec');need(user.pw_uid==1001,'UPDATE_RENDERER_EXECUTOR_UID')
    old=c.inspect(executor,'image',values[0])
    need(old.get('Id')==values[0] and old.get('Os')=='linux' and old.get('Architecture')=='amd64','UPDATE_RENDERER_ROLLBACK_IMAGE_IDENTITY')


def preview_runner_environment(policy):
    env=preview_budget_environment(policy)
    renderer=renderer_settings(policy)
    if renderer:env[RENDERER_ENV]=renderer['image_id']
    if (policy or {}).get('cloudflare_pages_runner') is True:
        env['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN']='pages.dev'
    return env

def verify_preview_runner_live(row,policy):
    verify_preview_budget_live(row,policy)
    expected=preview_runner_environment(policy)
    actual=row.get('Config',{}).get('Env',[])
    if renderer_settings(policy):need([v for v in actual if v.startswith('RUNNER_EXECUTION_POOL=')]==['RUNNER_EXECUTION_POOL=zoebuild'],'UPDATE_RENDERER_RUNNER_POOL')
    need(all([v for v in actual if v.startswith(k+'=')]==[k+'='+value] for k,value in expected.items()),'UPDATE_RUNNER_PREVIEW_ENVIRONMENT_DRIFT')

def preview_runner_overlay(ref,policy):
    doc=overlay('runner',ref);env=preview_runner_environment(policy)
    if env:doc['services']['runner']['environment']=env
    return doc

def check_preview_runner_overlay(base,actual,ref,policy):
    wanted=copy.deepcopy(base);s=wanted['services']['runner'];env=preview_runner_environment(policy)
    s.update(image=ref,pull_policy='never',environment={**s.get('environment',{}),**env})
    check_preview_budget_inputs(s['environment'],policy)
    if renderer_settings(policy):need(s['environment'].get('RUNNER_EXECUTION_POOL')=='zoebuild','UPDATE_RENDERER_RUNNER_POOL')
    need(wanted==actual,'UPDATE_PREVIEW_BUDGET_UNRELATED_CONFIGURATION')

def verify_preview_budget_live(row,policy):
    expected=preview_budget_environment(policy)
    if not expected:return
    keys=set(expected)|{'RUNNER_EXECUTION_POOL','RUNNER_BUILD_MEMORY_LIMIT_MB','RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB','RUNNER_BUILD_CPU_QUOTA','RUNNER_MAX_CONCURRENT_GLOBAL','RUNNER_MAX_CONCURRENT_PER_ACTOR'}
    env={}
    for raw in row['Config']['Env']:
        k,sep,v=raw.partition('=')
        if k in keys:need(sep and k not in env,'UPDATE_PREVIEW_BUDGET_ENV_DUPLICATE');env[k]=v
    check_preview_budget_inputs(env,policy)

def check_preview_budget_headroom(policy,meminfo=None,cpu_count=None):
    if not preview_budget_environment(policy):return
    # Recheck only while the replacement Runner is fenced and executor empty.
    # MemAvailable is an instantaneous guard, not a dedicated reservation.
    v=preview_budget_resources(policy['preview_budget']);raw=P('/proc/meminfo').read_text() if meminfo is None else meminfo
    rows=re.findall(r'^MemAvailable:\s+([0-9]+) kB$',raw,re.M)
    count=len(os.sched_getaffinity(0)) if cpu_count is None else cpu_count
    need(len(rows)==1 and int(rows[0])//1024>=v['memory_mib']+v['host_reserve_mib'] and type(count) is int and count>=v['cpu_count'],'UPDATE_PREVIEW_BUDGET_HEADROOM_REQUIRED')

def runtime_environment(policy,service):
    if policy is None:return {}
    runtime_policy(policy)
    if service=='runner':return preview_runner_environment(policy)
    pages=(policy or {}).get('cloudflare_pages_preview')
    preview_env={}
    if pages and service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
        preview_env={'ZOEBUILD_PREVIEW_ORIGIN_PROVIDER':'cloudflare-pages','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN':'https://pages.dev','ZOEBUILD_PAGES_ACCOUNT_ID':pages['account_id'],'ZOEBUILD_PAGES_MAX_PROJECTS':str(pages['max_projects'])}
    if service=='zoebuild-private-authority' and policy.get('private_authority_hosting') is True:
        preview_env.update(PRIVATE_AUTHORITY_HOSTING_ENV)
    if service not in GEMINI_SERVICES:return preview_env
    names={'fly_max_gateways':'ZOEBUILD_FLY_MAX_GATEWAYS','multipart_customer_upload':'ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD','managed_replacement':'ZOEBUILD_MANAGED_REPLACEMENT','runtime_dependency_export':'ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT','project_thumbnails':'ZOEBUILD_PROJECT_THUMBNAILS_ENABLED','retained_storage_admission':'ZOEBUILD_RETAINED_STORAGE_ADMISSION','custom_domains':'ZOEBUILD_CUSTOM_DOMAINS_ENABLED','live_web_search':'ZOEBUILD_LIVE_WEB_SEARCH'}
    # The server thumbnail gate compares against the literal string 'true'.
    # Only editor Web serves thumbnails or admits a capture request.
    result={names[k]:('true' if v else 'false') if k=='project_thumbnails' else str(int(v))
            for k,v in policy.items()
            if k not in ('ingress_signer_image','retained_ingress_signer_image','shared_web','hosted_renewal','preview_budget','ingress_maintenance_progress','cloudflare_preview_signer','cloudflare_pages_worker','cloudflare_pages_preview','cloudflare_pages_runner','redirect_transition','coordinated_release','private_authority_hosting','rpc_transport_transition','database_rollout','retain_published_runtimes','renderer_image','retain_shared_web','v154_controller_transition') and (k!='runtime_dependency_export' or service=='zoebuild-generation-worker')
            and (k!='project_thumbnails' or service=='zoebuild') and (k!='live_web_search' or service=='zoebuild-generation-worker')}
    result.update(preview_env)
    if policy.get('redirect_transition') or policy.get('hosted_renewal',{}).get('retained_redirect_controller_pins'):result['ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED']='1'
    if service=='zoebuild-generation-worker' and renewal_handoff_settings(policy):result['ZOEBUILD_HOSTED_RENEWAL_COORDINATED']='1'
    if (policy.get('hosted_renewal') or {}).get('refresh_service') is True and not (policy.get('hosted_renewal') or {}).get('paired_domains'):result['ZOEBUILD_HOSTED_BRANDING_ENABLED']='0'
    if service in DOMAIN_SERVICES and policy.get('custom_domains'):
        result.update(ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW='cloudflare-saas-2026-12-14',ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET='connect.zoebuild.site')
    return result

def media_overlay(service,ref,policy=None):
    doc=overlay(service,ref);target=doc['services'][service];target['volumes']=media_mounts(service,policy)
    env=runtime_environment(policy,service)
    if service in DOMAIN_SERVICES and (policy or {}).get('custom_domains'):
        need(os.path.lexists(DOMAIN_HOST),'CUSTOM_DOMAIN_SECRET_REQUIRED')
    if env:target['environment']=env
    return doc

def media_volumes(service):
    rows=service.get('volumes',[]);need(isinstance(rows,list) and all(isinstance(v,dict) and isinstance(v.get('target'),str) for v in rows),'MEDIA_VOLUME_FORMAT')
    for v in rows:
        target=P(v['target']);need(target.is_absolute(),'MEDIA_VOLUME_FORMAT')
        for wanted in (P(MEDIA_TARGET),P(GEMINI_TARGET),P(PUBLISH_TARGET),P(DOMAIN_TARGET),P(DATABASE_BROWSER_TARGET),P(PREVIEW_EDGE_TARGET),P(PAGES_TOKEN_TARGET)):
            need(target==wanted or (target not in wanted.parents and wanted not in target.parents),'MEDIA_CONFLICTING_MOUNT')
    return rows

def normalize_media_mount(v):
    v=copy.deepcopy(v);bind=v.get('bind',{})
    if bind.get('propagation')=='rprivate':bind.pop('propagation')
    return v

def check_media_overlay(base,actual,service,ref,policy=None):
    wanted=copy.deepcopy(base);s=wanted['services'][service];before=media_volumes(s);after=media_volumes(actual['services'][service]);expected={v['target']:v for v in media_mounts(service,policy)}
    targets={MEDIA_TARGET,GEMINI_TARGET,PUBLISH_TARGET,DOMAIN_TARGET,DATABASE_BROWSER_TARGET,PREVIEW_EDGE_TARGET,PAGES_TOKEN_TARGET}
    for target in targets:
        old=[v for v in before if v['target']==target];new=[v for v in after if v['target']==target];mount=expected.get(target)
        need(len(old)<=1 and all(normalize_media_mount(v)==mount for v in old),'MEDIA_EXISTING_MOUNT_SCOPE')
        need(len(new)==(1 if mount else 0) and all(normalize_media_mount(v)==mount for v in new),'MEDIA_MOUNT_SCOPE')
    need([v for v in before if v['target'] not in targets]==[v for v in after if v['target'] not in targets],'MEDIA_UNRELATED_MOUNTS')
    s.update(image=ref,pull_policy='never',volumes=after)
    env=runtime_environment(policy,service)
    if env:s['environment']={**(s.get('environment') or {}),**env}
    need(wanted==actual,'MEDIA_UNRELATED_CONFIGURATION')

def verify_media_mount(row,policy=None):
    service=row.get('Config',{}).get('Labels',{}).get('com.docker.compose.service');expected={v['target']:v for v in media_mounts(service,policy)}
    if pages_worker_requested(policy):
        need(not any(v.split('=',1)[0] in ('ZOEBUILD_PAGES_API_TOKEN','CLOUDFLARE_PAGES_API_TOKEN','ZOEBUILD_CLOUDFLARE_PREVIEW_EDGE_SECRET') and v.partition('=')[2] for v in row.get('Config',{}).get('Env',[])),'PAGES_WORKER_LEGACY_SECRET_ENV')
    for target in (MEDIA_TARGET,GEMINI_TARGET,PUBLISH_TARGET,DOMAIN_TARGET,DATABASE_BROWSER_TARGET,PREVIEW_EDGE_TARGET,PAGES_TOKEN_TARGET):
        matches=[v for v in row.get('Mounts',[]) if v.get('Destination')==target];mount=expected.get(target)
        need(len(matches)==(1 if mount else 0) and all(v.get('Type')=='bind' and v.get('Source')==mount['source'] and v.get('RW') is False for v in matches),'MEDIA_LIVE_MOUNT_SCOPE')

MEDIA_RUNTIME_PROBE="""const fs=require('node:fs'),os=require('node:os'),p=require('node:path');const path=p.join(os.homedir(),'.zoeskoul','secrets','zoebuild-media-r2.json');if(path!=='/home/node/.zoeskoul/secrets/zoebuild-media-r2.json'||process.getuid()!==1000)process.exit(1);const fd=fs.openSync(path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&511)!==384||s.uid!==process.getuid()||s.size<1||s.size>4096)process.exit(1);const c=JSON.parse(fs.readFileSync(fd,'utf8'));if(!c||Object.keys(c).sort().join(',')!=='accessKeyId,accountId,bucket,secretAccessKey'||typeof c.accountId!=='string'||!/^[0-9a-f]{32}$/.test(c.accountId)||typeof c.bucket!=='string'||!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(c.bucket)||typeof c.accessKeyId!=='string'||!/^[A-Za-z0-9]{16,128}$/.test(c.accessKeyId)||typeof c.secretAccessKey!=='string'||!/^[A-Za-z0-9+\\/=_-]{16,256}$/.test(c.secretAccessKey))process.exit(1)}finally{fs.closeSync(fd)}"""

GEMINI_RUNTIME_PROBE="""const fs=require('node:fs'),p='/home/node/.zoeskoul/secrets/zoebuild-video-gemini.json';if(process.getuid()!==1000||require('node:os').homedir()!=='/home/node')process.exit(1);const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&511)!==384||s.uid!==process.getuid()||s.nlink!==1||s.size<1||s.size>4096)process.exit(1);const v=JSON.parse(fs.readFileSync(fd,'utf8'));if(!v||Object.keys(v).join(',')!=='apiKey'||typeof v.apiKey!=='string'||!/^[A-Za-z0-9_.-]{20,512}$/.test(v.apiKey))process.exit(1);if(process.env.GEMINI_API_KEY?.trim()&&process.env.GEMINI_API_KEY.trim()!==v.apiKey)process.exit(1)}finally{fs.closeSync(fd)}"""

PUBLISH_RUNTIME_PROBE=MEDIA_RUNTIME_PROBE.replace(MEDIA_FILE,PUBLISH_FILE)
DOMAIN_RUNTIME_PROBE="""const fs=require('node:fs'),p='/home/node/.zoeskoul/secrets/zoebuild-custom-domain.json';if(process.getuid()!==1000||require('node:os').homedir()!=='/home/node')process.exit(1);const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||(s.mode&511)!==384||s.uid!==process.getuid()||s.nlink!==1||s.size<1||s.size>4096)process.exit(1);const v=JSON.parse(fs.readFileSync(fd,'utf8'));if(!v||Object.keys(v).sort().join(',')!=='apiToken,zoneId'||typeof v.zoneId!=='string'||!/^[a-f0-9]{32}$/.test(v.zoneId)||typeof v.apiToken!=='string'||!/^[A-Za-z0-9._-]{20,512}$/.test(v.apiToken))process.exit(1)}finally{fs.closeSync(fd)}"""

DATABASE_BROWSER_RUNTIME_PROBE="const fs=require('node:fs'),{X509Certificate}=require('node:crypto'),{isIP}=require('node:net');const p='/home/node/.zoeskoul/secrets/zoebuild-database-browser.json';const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&511)!==384||s.nlink!==1||s.size<1||s.size>4096)process.exit(1);const v=JSON.parse(fs.readFileSync(fd,'utf8'));if(Object.keys(v).sort().join(',')!=='caB64,secret,url'||typeof v.secret!=='string'||!/^[a-f0-9]{64}$/.test(v.secret)||v.secret===process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET||v.secret===process.env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET)process.exit(1);const u=new URL(v.url),[a,b]=u.hostname.split('.').map(Number);if(isIP(u.hostname)!==4||!(a===10||a===172&&b>=16&&b<=31||a===192&&b===168)||v.url!=='https://'+u.hostname+':33004/api/internal/build/preview-source-authority')process.exit(1);const ca=Buffer.from(v.caB64,'base64');if(ca.toString('base64')!==v.caB64||!new X509Certificate(ca).ca)process.exit(1)}finally{fs.closeSync(fd)}"

def pages_secret_probe(path,key,pattern):
    return ("const fs=require('node:fs');const fd=fs.openSync("+repr(path)+",fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);"
            "try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&511)!==384||s.size<1||s.size>1024)process.exit(1);"
            "const raw=fs.readFileSync(fd,'utf8'),v=JSON.parse(raw);if(Object.keys(v).join(',')!=="+repr(key)+"||typeof v["+repr(key)+"]!=='string'||!/"+pattern+"/.test(v["+repr(key)+"])||JSON.stringify(v)!==raw)process.exit(1)}finally{fs.closeSync(fd)}")

def pages_worker_probes(policy):
    if not pages_worker_requested(policy):return []
    pages_worker_host_ready()
    return [(PREVIEW_EDGE_HOST,PREVIEW_EDGE_TARGET,pages_secret_probe(PREVIEW_EDGE_TARGET,'secret','^[a-f0-9]{64}$')),
            (PAGES_TOKEN_HOST,PAGES_TOKEN_TARGET,pages_secret_probe(PAGES_TOKEN_TARGET,'apiToken','^[A-Za-z0-9_-]{20,512}$'))]

def media_image_probe(c,ref,policy=None):
    media_host_ready()
    for host,target,probe in [(MEDIA_HOST,MEDIA_TARGET,MEDIA_RUNTIME_PROBE)]+([(GEMINI_HOST,GEMINI_TARGET,GEMINI_RUNTIME_PROBE)] if os.path.lexists(GEMINI_HOST) else [])+([(PUBLISH_HOST,PUBLISH_TARGET,PUBLISH_RUNTIME_PROBE)] if os.path.lexists(PUBLISH_HOST) else [])+([(DOMAIN_HOST,DOMAIN_TARGET,DOMAIN_RUNTIME_PROBE)] if os.path.lexists(DOMAIN_HOST) else [])+([(DATABASE_BROWSER_HOST,DATABASE_BROWSER_TARGET,DATABASE_BROWSER_RUNTIME_PROBE)] if os.path.lexists(DATABASE_BROWSER_HOST) else [])+pages_worker_probes(policy):
        subprocess.run(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','128m','--mount','type=bind,src='+str(host)+',dst='+target+',readonly','--entrypoint','node',ref,'-e',probe],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    print('MEDIA_CANDIDATE_SECRET_READ=PASS NO_PROVIDER_WRITES=YES',flush=True)

def media_live_probe(c,row,policy=None):
    media_host_ready();verify_media_mount(row,policy)
    service=row.get('Config',{}).get('Labels',{}).get('com.docker.compose.service')
    for probe in [MEDIA_RUNTIME_PROBE]+([GEMINI_RUNTIME_PROBE] if service in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST) else [])+([PUBLISH_RUNTIME_PROBE] if service in PUBLISH_SERVICES and os.path.lexists(PUBLISH_HOST) else [])+([DOMAIN_RUNTIME_PROBE] if service in DOMAIN_SERVICES and os.path.lexists(DOMAIN_HOST) else [])+([DATABASE_BROWSER_RUNTIME_PROBE] if service in DATABASE_BROWSER_SERVICES and os.path.lexists(DATABASE_BROWSER_HOST) else [])+([x[2] for x in pages_worker_probes(policy)] if service==PAGES_WORKER_SERVICE else []):
        subprocess.run(c.D+['exec',row['Id'],'node','-e',probe],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)


# Editor ingress admission uses the existing signer gate. This is not Runner
# admission and does not assert that private authority/background work drained.
INGRESS_NAME='zoebuild-web-zoebuild-ingress-signer-1'
INGRESS_SERVICE='zoebuild-ingress-signer'
INGRESS_HOST=P('/var/lib/zoebuild-deploy/ingress-admission')
INGRESS_TARGET='/run/zoebuild-admission'
INGRESS_FLAG='ZOEBUILD_INGRESS_ADMISSION_REQUIRED'

def ingress_ref(policy):return (policy or {}).get('ingress_signer_image')
def retained_ingress_ref(policy):return (policy or {}).get('retained_ingress_signer_image')

def verify_retained_ingress(c,policy,row):
    # The already-enrolled signer is NOT a candidate image. Its own immutable
    # digest, running identity and admission evidence are authoritative; never
    # pretend its OCI revision is the newly built application revision.
    ref=retained_ingress_ref(policy)
    if ref is None:return
    image=c.inspect(c.D,'image',ref)
    labels=image.get('Config',{}).get('Labels') or {}
    need(ref in (image.get('RepoDigests') or []) and image['Id']==row['Image'] and image.get('Os')=='linux' and image.get('Architecture')=='amd64' and re.fullmatch('[a-f0-9]{40}',labels.get('org.opencontainers.image.revision','')),'RETAINED_INGRESS_IMAGE_IDENTITY')
    need(row['State']['Running'] is True and row['State'].get('Health',{}).get('Status')=='healthy' and ingress_enrolled(row),'RETAINED_INGRESS_NOT_ENROLLED_HEALTHY')
    if preview_edge_requested(policy):preview_edge_host_ready();verify_preview_edge_mount(row,True)
    proof=ingress_probe(c,ingress_identity(row));need(proof['status']=='open' and not proof['uncertain'],'RETAINED_INGRESS_NOT_READY')

def ingress_mount(path=INGRESS_HOST):
    return {'type':'bind','source':str(path),'target':INGRESS_TARGET,'read_only':True,'bind':{'create_host_path':False}}

def ingress_progress_requested(policy):return (policy or {}).get('ingress_maintenance_progress') is True

def ingress_progress_host_ready(path=SHARED_WEB_HOST):
    st=path.lstat();need(path.resolve()==path and stat.S_ISDIR(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o755,'INGRESS_PROGRESS_HOST_DIRECTORY')

def verify_ingress_progress_mount(row,required=False):
    mounts=[v for v in row.get('Mounts',[]) if v.get('Destination')==SHARED_WEB_TARGET]
    if not required and not mounts:return False
    need(len(mounts)==1 and mounts[0].get('Type')=='bind' and mounts[0].get('Source')==str(SHARED_WEB_HOST) and mounts[0].get('RW') is False,'INGRESS_PROGRESS_LIVE_MOUNT')
    return True

def preview_edge_requested(policy):return (policy or {}).get('cloudflare_preview_signer') is True

def preview_edge_mount():return secret_mount(PREVIEW_EDGE_HOST,PREVIEW_EDGE_TARGET)

def preview_edge_host_ready():
    media_parent(MEDIA_ROOT);safe_root(MEDIA_ROOT,True)
    return read_media_secret(PREVIEW_EDGE_HOST,MEDIA_UID,'cloudflare-preview')

def verify_preview_edge_mount(row,required=False):
    env=row.get('Config',{}).get('Env',[])
    flags=[v for v in env if v.startswith(PREVIEW_EDGE_FLAG+'=')]
    mounts=[v for v in row.get('Mounts',[]) if v.get('Destination')==PREVIEW_EDGE_TARGET]
    need(not any(v.partition('=')[0] in PREVIEW_EDGE_LEGACY and v.partition('=')[2] for v in env),'CLOUDFLARE_PREVIEW_LEGACY_ENV_CONFLICT')
    if not required and not flags and not mounts:return False
    need(flags==[PREVIEW_EDGE_FLAG+'='+PREVIEW_EDGE_TARGET] and len(mounts)==1
         and mounts[0].get('Type')=='bind' and mounts[0].get('Source')==str(PREVIEW_EDGE_HOST)
         and mounts[0].get('RW') is False,'CLOUDFLARE_PREVIEW_LIVE_MOUNT')
    return True

def ingress_overlay(ref,policy=None):
    doc=overlay(INGRESS_SERVICE,ref);mounts=[ingress_mount()]
    if ingress_progress_requested(policy):mounts.append(shared_web_mount())
    env={INGRESS_FLAG:'1'}
    if preview_edge_requested(policy):
        mounts.append(preview_edge_mount());env[PREVIEW_EDGE_FLAG]=PREVIEW_EDGE_TARGET
    doc['services'][INGRESS_SERVICE].update(environment=env,volumes=mounts);return doc

def ingress_volumes(service):
    rows=service.get('volumes',[]);need(isinstance(rows,list) and all(isinstance(v,dict) and isinstance(v.get('target'),str) and P(v['target']).is_absolute() for v in rows),'INGRESS_VOLUME_FORMAT')
    for target in (P(INGRESS_TARGET),P(SHARED_WEB_TARGET),P(PREVIEW_EDGE_TARGET)):
        for v in rows:
            p=P(v['target']);need(p==target or (p not in target.parents and target not in p.parents),'INGRESS_CONFLICTING_MOUNT')
    return rows

def ingress_enrolled(row):
    flags=[v for v in row.get('Config',{}).get('Env',[]) if v.startswith(INGRESS_FLAG+'=')]
    mounts=[v for v in row.get('Mounts',[]) if v.get('Destination')==INGRESS_TARGET]
    if not flags and not mounts:return False
    need(flags==[INGRESS_FLAG+'=1'] and len(mounts)==1 and mounts[0].get('Type')=='bind' and mounts[0].get('Source')==str(INGRESS_HOST) and mounts[0].get('RW') is False,'INGRESS_LIVE_ENROLLMENT_DRIFT')
    return True

def ingress_enrollment(service,row):
    mounts=[normalize_media_mount(v) for v in ingress_volumes(service) if v['target']==INGRESS_TARGET]
    flag=(service.get('environment') or {}).get(INGRESS_FLAG)
    enrolled=ingress_enrolled(row)
    need((flag=='1' and mounts==[ingress_mount()]) if enrolled else (flag is None and not mounts),'INGRESS_BASE_ENROLLMENT_DRIFT')
    projection=[normalize_media_mount(v) for v in ingress_volumes(service) if v['target']==SHARED_WEB_TARGET]
    need(projection in ([],[shared_web_mount()]) and verify_ingress_progress_mount(row)==bool(projection),'INGRESS_PROGRESS_BASE_MOUNT')
    preview=[normalize_media_mount(v) for v in ingress_volumes(service) if v['target']==PREVIEW_EDGE_TARGET]
    env=service.get('environment') or {}
    need(not any(env.get(k) for k in PREVIEW_EDGE_LEGACY),'CLOUDFLARE_PREVIEW_LEGACY_ENV_CONFLICT')
    need(preview in ([],[preview_edge_mount()]) and verify_preview_edge_mount(row)==bool(preview)
         and (env.get(PREVIEW_EDGE_FLAG)==PREVIEW_EDGE_TARGET if preview else PREVIEW_EDGE_FLAG not in env),'CLOUDFLARE_PREVIEW_BASE_MOUNT')
    return enrolled

def check_ingress_overlay(base,actual,ref,policy=None):
    wanted=copy.deepcopy(base);before=wanted['services'][INGRESS_SERVICE];after=actual['services'][INGRESS_SERVICE]
    old=ingress_volumes(before);new=ingress_volumes(after)
    need([normalize_media_mount(v) for v in new if v['target']==INGRESS_TARGET]==[ingress_mount()],'INGRESS_CANDIDATE_MOUNT')
    need(all(normalize_media_mount(v)==ingress_mount() for v in old if v['target']==INGRESS_TARGET),'INGRESS_BASE_MOUNT')
    projection=[normalize_media_mount(v) for v in old if v['target']==SHARED_WEB_TARGET]
    need(projection in ([],[shared_web_mount()]),'INGRESS_PROGRESS_BASE_MOUNT')
    need([normalize_media_mount(v) for v in new if v['target']==SHARED_WEB_TARGET]==([shared_web_mount()] if ingress_progress_requested(policy) else projection),'INGRESS_PROGRESS_CANDIDATE_MOUNT')
    preview=[normalize_media_mount(v) for v in old if v['target']==PREVIEW_EDGE_TARGET]
    env=before.get('environment') or {}
    need(not any(env.get(k) for k in PREVIEW_EDGE_LEGACY),'CLOUDFLARE_PREVIEW_LEGACY_ENV_CONFLICT')
    need(preview in ([],[preview_edge_mount()]) and (env.get(PREVIEW_EDGE_FLAG)==PREVIEW_EDGE_TARGET if preview else PREVIEW_EDGE_FLAG not in env),'CLOUDFLARE_PREVIEW_BASE_MOUNT')
    need(not preview or preview_edge_requested(policy),'CLOUDFLARE_PREVIEW_REPLACEMENT_POLICY_REQUIRED')
    want_preview=[preview_edge_mount()] if preview_edge_requested(policy) else []
    need([normalize_media_mount(v) for v in new if v['target']==PREVIEW_EDGE_TARGET]==want_preview,'CLOUDFLARE_PREVIEW_CANDIDATE_MOUNT')
    if want_preview:env={**env,PREVIEW_EDGE_FLAG:PREVIEW_EDGE_TARGET}
    targets={INGRESS_TARGET,SHARED_WEB_TARGET,PREVIEW_EDGE_TARGET}
    need([v for v in old if v['target'] not in targets]==[v for v in new if v['target'] not in targets],'INGRESS_UNRELATED_MOUNTS')
    before.update(image=ref,pull_policy='never',volumes=new,environment={**env,INGRESS_FLAG:'1'})
    need(wanted==actual,'INGRESS_UNRELATED_CONFIGURATION')

def ingress_dir(path=INGRESS_HOST):
    s=path.lstat();need(path.resolve()==path and stat.S_ISDIR(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o755,'INGRESS_DIRECTORY_UNSAFE')
    need({p.name for p in path.iterdir()}<={'closed'},'INGRESS_DIRECTORY_CONTENTS')
    marker=path/'closed'
    if not os.path.lexists(marker):return False
    fd=os.open(marker,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd);need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o644 and s.st_nlink==1 and s.st_size==7 and os.read(fd,8)==b'closed\n','INGRESS_MARKER_UNSAFE')
    finally:os.close(fd)
    return True

def ingress_sync(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def ingress_close(record,path=INGRESS_HOST,create=False):
    safe_root(path.parent,True)
    if not os.path.lexists(path):
        need(create,'INGRESS_DIRECTORY_MISSING');record('ingress-directory-create-intent');path.mkdir(mode=0o755);os.chmod(path,0o755);ingress_sync(path.parent)
    prior=ingress_dir(path)
    record('ingress-close-intent',{'previously_closed':prior})
    if not prior:
        fd=os.open(path/'closed',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o644)
        try:os.fchmod(fd,0o644);need(os.write(fd,b'closed\n')==7,'INGRESS_MARKER_WRITE');os.fsync(fd)
        finally:os.close(fd)
        ingress_sync(path)
    need(ingress_dir(path),'INGRESS_CLOSE_POSTCONDITION')

INGRESS_PROBE="""const h=require('node:http');const q=h.get({hostname:'127.0.0.1',port:8090,path:'/_zoebuild_internal/admission'},r=>{let b='';r.on('data',x=>{b+=x;if(b.length>1024)q.destroy()});r.on('end',()=>{if(r.statusCode!==200)process.exit(1);try{console.log(JSON.stringify(JSON.parse(b)))}catch{process.exit(1)}})});q.on('error',()=>process.exit(1));q.setTimeout(4000,()=>q.destroy());"""

def ingress_identity(row):
    return (row['Id'],row['Image'],row['State']['StartedAt'],row['RestartCount'])

def ingress_probe(c,identity,path=INGRESS_HOST):
    def check():
        row=c.inspect(c.D,'container',INGRESS_NAME)
        need(ingress_identity(row)==identity and row['State']['Running'] and not row['State'].get('Restarting') and ingress_enrolled(row),'INGRESS_PROCESS_DRIFT')
    check();closed=ingress_dir(path)
    raw=subprocess.check_output(c.D+['exec',identity[0],'node','-e',INGRESS_PROBE],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=10)
    v=json.loads(raw);check();need(ingress_dir(path)==closed,'INGRESS_MARKER_CHANGED')
    need(isinstance(v,dict) and set(v)=={'status','inFlight','uncertain','drained'} and v['status']==('closed' if closed else 'open') and type(v['inFlight']) is int and v['inFlight']>=0 and type(v['uncertain']) is bool and type(v['drained']) is bool and v['drained']==(closed and v['inFlight']==0 and not v['uncertain']),'INGRESS_PROBE_INVALID')
    return v

def ingress_status_snapshot(c):
    """Read-only operator evidence; use the same live probe as preparation."""
    row=c.inspect(c.D,'container',INGRESS_NAME)
    labels=row['Config']['Labels']
    need(row['Name']=='/'+INGRESS_NAME and labels.get('com.docker.compose.project')=='zoebuild-web' and labels.get('com.docker.compose.service')==INGRESS_SERVICE,'INGRESS_STATUS_SERVICE_SCOPE')
    identity=ingress_identity(row)
    need(re.fullmatch('[a-f0-9]{64}',identity[0]) and re.fullmatch('sha256:[a-f0-9]{64}',identity[1]) and type(identity[3]) is int and identity[3]>=0,'INGRESS_STATUS_IDENTITY')
    need(row['State']['Running'] is True and not row['State'].get('Restarting'),'INGRESS_STATUS_NOT_RUNNING')
    enrolled=ingress_enrolled(row)
    result={'container_id':identity[0],'image_id':identity[1],'restart_count':identity[3],'enrolled':enrolled,'admission':None,'prepare_gate_ready':False}
    if enrolled:
        result['admission']=ingress_probe(c,identity)
        v=result['admission'];result['prepare_gate_ready']=v['status']=='open' and not v['uncertain']
    else:
        # An unenrolled signer has no admission proof. Do not imply readiness.
        after=c.inspect(c.D,'container',INGRESS_NAME)
        need(ingress_identity(after)==identity and after['State']['Running'] is True and not after['State'].get('Restarting') and not ingress_enrolled(after),'INGRESS_PROCESS_DRIFT')
    return result


def ingress_retirement_aborted(v):
    expected=['historical-review-recorded','ingress-close-intent','historical-transport-wait','historical-transport-timeout','historical-retirement-abort-open-intent','historical-retirement-abort-open-verified']
    events=v.get('events')
    return (v.get('schema')==1 and v.get('status')=='aborted-before-stop' and v.get('historical_outcome')=='unknown' and isinstance(events,list)
            and all(isinstance(e,dict) for e in events) and [e.get('event') for e in events] in (expected,expected[:3]+['historical-transport-review-drift']+expected[4:])
            and events[1].get('details')=={'previously_closed':False}
            and events[-1].get('details')=={'id':v.get('old_identity',[None])[0],'uncertain':True})


def ingress_retirement_history(parent):
    if not os.path.lexists(parent):return []
    safe_root(parent,True);rows=[]
    for d in sorted(parent.iterdir()):
        safe_root(d,True);need(re.fullmatch('[a-f0-9]{64}',d.name),'INGRESS_RETIREMENT_JOURNAL_DIRECTORY')
        path=d/'journal.json';safe_root(path);v=read(path)
        need(v.get('schema')==1 and v.get('historical_outcome')=='unknown' and v.get('status') in ('running','blocked','passed','aborted-before-stop') and v.get('old_identity',[None])[0]==d.name,'INGRESS_RETIREMENT_JOURNAL_SCOPE')
        need(v['status']!='aborted-before-stop' or ingress_retirement_aborted(v),'INGRESS_RETIREMENT_ABORT_UNPROVED')
        prior=v.get('prior_attempts',[]);need(isinstance(prior,list) and all(isinstance(x,dict) and ingress_retirement_aborted(x) and x.get('old_identity')==v['old_identity'] for x in prior),'INGRESS_RETIREMENT_PRIOR_ATTEMPT_UNPROVED')
        rows.append({'container_id':d.name,'status':v['status'],'historical_outcome':'unknown','journal_sha256':sha(canonical(v))})
    return rows


def ingress_retirement_history_guard(parent):
    need(all(v['status'] in ('passed','aborted-before-stop') for v in ingress_retirement_history(parent)),'INGRESS_RETIREMENT_PREVIOUS_ATTEMPT_REVIEW_REQUIRED')


def ingress_tcp_summary(tables, owned):
    """Count signer-owned TCP sockets only; never emit endpoints or inodes."""
    states={'01':'established','02':'syn_sent','03':'syn_recv','04':'fin_wait1','05':'fin_wait2','06':'time_wait','07':'closed','08':'close_wait','09':'last_ack','0A':'listen','0B':'closing','0C':'new_syn_recv'}
    out={k:{} for k in ('upstream_3004','ingress_8090','other')};seen=set()
    for table in tables:
        for line in table.splitlines()[1:]:
            fields=line.split();need(len(fields)>=10,'INGRESS_TCP_TABLE_INVALID')
            inode=fields[9]
            if inode not in owned or inode in seen:continue
            seen.add(inode)
            local=int(fields[1].rsplit(':',1)[1],16);remote=int(fields[2].rsplit(':',1)[1],16)
            state=states.get(fields[3].upper(),'unknown')
            group='ingress_8090' if local==8090 else 'upstream_3004' if remote==3004 else 'other'
            out[group][state]=out[group].get(state,0)+1
    return out


def ingress_socket_sample(c,identity,proc=P('/proc')):
    def check():
        row=c.inspect(c.D,'container',INGRESS_NAME)
        need(ingress_identity(row)==identity and row['State']['Running'] is True and not row['State'].get('Restarting') and ingress_enrolled(row),'INGRESS_SOCKET_PROCESS_DRIFT')
        pid=row['State']['Pid'];need(type(pid) is int and pid>1,'INGRESS_SOCKET_PID_INVALID');return pid
    pid=check();base=proc/str(pid)
    argv=(base/'cmdline').read_bytes().rstrip(b'\0').split(b'\0')
    need(len(argv)==2 and argv[0].rsplit(b'/',1)[-1]==b'node' and argv[1]==b'/app/server.mjs','INGRESS_SOCKET_PROCESS_COMMAND')
    def fds():
        out=set()
        for fd in (base/'fd').iterdir():
            try:target=os.readlink(fd)
            except FileNotFoundError:continue # concurrent request close
            m=re.fullmatch(r'socket:\[([0-9]+)\]',target)
            if m:out.add(m.group(1))
        return out
    # Check both sides of the socket inventory. A changing sample is evidence
    # of activity, not evidence of zero or of an application's outcome.
    before=fds();tables=[(base/'net'/name).read_text() for name in ('tcp','tcp6')];after=fds()
    need(check()==pid,'INGRESS_SOCKET_PID_DRIFT')
    return {'socket_counts':ingress_tcp_summary(tables,before&after),'fd_set_stable':before==after}


def ingress_transport_diagnostics(c,result):
    import time
    row=c.inspect(c.D,'container',INGRESS_NAME);identity=ingress_identity(row)
    need((identity[0],identity[1],identity[3])==(result['container_id'],result['image_id'],result['restart_count']),'INGRESS_SOCKET_PROCESS_DRIFT')
    samples=[]
    for i in range(3):
        before=ingress_probe(c,identity);tcp=ingress_socket_sample(c,identity);after=ingress_probe(c,identity)
        samples.append({'admission_before':before,'admission_after':after,**tcp})
        if i<2:time.sleep(2)
    return {'schema':1,'container_id':identity[0],'image_id':identity[1],'samples':samples,'historical_outcome':'unknown','retirement_authorized':False}


# The transport counters added by the signer are process-local diagnostics.
# Do not change the existing retirement evidence schema or admission decision.
INGRESS_COUNTER_SCOPES=('billing','auth','build','preview','static','other')
INGRESS_COUNTER_REASONS=('request-incomplete','upstream-aborted','upstream-response-error',
    'upstream-response-close','upstream-timeout','upstream-request-error','upstream-no-response',
    'client-upload-aborted','proxy-setup-error','unknown')
INGRESS_COUNTER_PROBE=INGRESS_PROBE.replace("path:'/_zoebuild_internal/admission'","path:'/_zoebuild_internal/admission-diagnostics'").replace('b.length>1024','b.length>8192')


def ingress_counter_schema(v):
    need(isinstance(v,dict) and set(v)=={'schema','completed','notDispatched','ambiguous'}
        and type(v['schema']) is int and v['schema']==1,'INGRESS_COUNTER_SCHEMA')
    integer=lambda n:type(n) is int and 0<=n<=9007199254740991
    need(integer(v['completed']) and integer(v['notDispatched']),'INGRESS_COUNTER_TOTALS')
    a=v['ambiguous'];need(isinstance(a,dict) and set(a)==set(INGRESS_COUNTER_SCOPES),'INGRESS_COUNTER_SCOPE')
    for scope in INGRESS_COUNTER_SCOPES:
        r=a[scope];need(isinstance(r,dict) and set(r)==set(INGRESS_COUNTER_REASONS)
            and all(integer(n) for n in r.values()),'INGRESS_COUNTER_REASON')
    return v


def ingress_request_counters(c,result):
    def observe():
        row=c.inspect(c.D,'container',INGRESS_NAME);identity=ingress_identity(row)
        need((identity[0],identity[1],identity[3])==(result['container_id'],result['image_id'],result['restart_count'])
            and row['Name']=='/'+INGRESS_NAME and row['State']['Running'] is True
            and not row['State'].get('Restarting') and ingress_enrolled(row),'INGRESS_COUNTER_PROCESS_DRIFT')
        return identity
    identity=observe()
    raw=subprocess.check_output(c.D+['exec',identity[0],'node','-e',INGRESS_COUNTER_PROBE],
        stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=10)
    need(len(raw)<=8192,'INGRESS_COUNTER_OUTPUT_LIMIT')
    v=ingress_counter_schema(json.loads(raw));need(observe()==identity,'INGRESS_COUNTER_PROCESS_DRIFT')
    return {'schema':1,'container_id':identity[0],'image_id':identity[1],
        'restart_count':identity[3],'process_local':True,'retirement_authorized':False,'counters':v}


def ingress_status_host(host):
    from types import SimpleNamespace
    need(os.geteuid()==0 and socket.gethostname()==host,'INGRESS_STATUS_HOST_IDENTITY')
    docker=['/usr/bin/docker','--host','unix:///var/run/docker.sock']
    def inspect(engine,kind,name):
        rows=json.loads(subprocess.check_output(engine+[kind,'inspect',name],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=15))
        need(isinstance(rows,list) and len(rows)==1,'INGRESS_STATUS_INSPECT_CARDINALITY')
        return rows[0]
    result=ingress_status_snapshot(SimpleNamespace(D=docker,inspect=inspect))
    history=ingress_retirement_history(P('/var/lib/zoebuild-deploy/ingress-retirement'));result['prepare_gate_ready']=result['prepare_gate_ready'] and all(v['status'] in ('passed','aborted-before-stop') for v in history)
    print('INGRESS_HISTORICAL_RETIREMENTS='+json.dumps(history,sort_keys=True),flush=True)
    print('INGRESS_ADMISSION_STATUS='+json.dumps(result,sort_keys=True),flush=True)
    print('INGRESS_PREPARE_GATE_READY='+('YES' if result['prepare_gate_ready'] else 'NO'),flush=True)
    if result['enrolled'] and (result['admission']['uncertain'] or result['admission']['inFlight']):
        try:
            diagnostic=ingress_transport_diagnostics(SimpleNamespace(D=docker,inspect=inspect),result)
            print('INGRESS_TRANSPORT_DIAGNOSTICS='+json.dumps(diagnostic,sort_keys=True),flush=True)
        except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
            print('INGRESS_TRANSPORT_DIAGNOSTICS=UNAVAILABLE',flush=True)
    if result['enrolled']:
        try:
            counters=ingress_request_counters(SimpleNamespace(D=docker,inspect=inspect),result)
            print('INGRESS_REQUEST_COUNTERS='+json.dumps(counters,sort_keys=True),flush=True)
        except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
            # Legacy signer or unavailable probe; never infer zero counters.
            print('INGRESS_REQUEST_COUNTERS=UNAVAILABLE',flush=True)
    print('INGRESS_STATUS_COLLECTED=PASS PRODUCTION_MUTATED=NO',flush=True)


def ingress_drain(c,identity,record,timeout=180):
    import time
    deadline=time.monotonic()+timeout
    while True:
        v=ingress_probe(c,identity);need(v['status']=='closed' and not v['uncertain'],'INGRESS_DRAIN_UNCERTAIN')
        if v['drained']:record('ingress-drained',{'id':identity[0]});return
        need(time.monotonic()<deadline,'INGRESS_DRAIN_TIMEOUT');time.sleep(1)

def ingress_open(c,identity,guard,record,path=INGRESS_HOST):
    guard();v=ingress_probe(c,identity,path);need(v['drained'],'INGRESS_REOPEN_NOT_DRAINED')
    record('ingress-open-intent',{'id':identity[0]});guard()
    try:
        (path/'closed').unlink();ingress_sync(path)
        need(ingress_probe(c,identity,path)['status']=='open','INGRESS_REOPEN_POSTCONDITION')
        record('ingress-open-verified',{'id':identity[0]})
    except BaseException:
        # An uncertain open is not success. Re-close if the canonical marker
        # is absent; the durable journal still demands operator reconciliation.
        ingress_close(record,path);raise

def ingress_abort_retirement(c,identity,guard,record,path=INGRESS_HOST):
    # Only a pre-stop abort on the original process, never normal drain.
    guard();v=ingress_probe(c,identity,path)
    need(v['status']=='closed' and v['uncertain'] is True,'INGRESS_RETIREMENT_ABORT_GATE')
    record('historical-retirement-abort-open-intent',{'id':identity[0]});guard()
    try:
        (path/'closed').unlink();ingress_sync(path)
        v=ingress_probe(c,identity,path)
        need(v['status']=='open' and v['uncertain'] is True,'INGRESS_RETIREMENT_ABORT_OPEN_UNPROVED')
        record('historical-retirement-abort-open-verified',{'id':identity[0],'uncertain':True})
    except BaseException:
        ingress_close(record,path);raise


def ingress_image_probe(c,ref,progress=False,cloudflare_preview=False):
    # Run the real candidate entrypoint using only dummy credentials and an
    # isolated closed marker. Never join a live Docker network or mount secrets.
    js="""const {spawn}=require('node:child_process');const assert=require('node:assert/strict');const child=spawn(process.execPath,['/app/server.mjs'],{stdio:'ignore',env:{NODE_ENV:'production',ZOEBUILD_INGRESS_ADMISSION_REQUIRED:'1',ZOEBUILD_EDGE_SHARED_SECRET:'a'.repeat(32),ZOEBUILD_BUYER_IP_SIGNING_KEY:'b'.repeat(32)}});const base='http://127.0.0.1:8090';const signal=()=>AbortSignal.timeout(1500);(async()=>{let ready=false;for(let i=0;i<30;i++){try{const r=await fetch(base+'/_zoebuild_internal/health',{signal:signal()});if(r.status===204){ready=true;break}}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,250))}assert(ready);const check=async()=>{const r=await fetch(base+'/_zoebuild_internal/admission',{signal:signal()});assert.equal(r.status,200);assert.deepEqual(await r.json(),{status:'closed',inFlight:0,uncertain:false,drained:true})};await check();for(const method of ['GET','POST']){const r=await fetch(base+'/fixture',{method,headers:{'x-zoebuild-edge-auth':'a'.repeat(32),'x-zoebuild-edge-ip':'192.0.2.1'},signal:signal()});assert.equal(r.status,503);await r.text()}await check()})().then(()=>{child.kill();process.exit(0)},()=>{child.kill();process.exit(1)});"""
    with tempfile.TemporaryDirectory(prefix='zb-ingress-image-check-') as tmp:
        path=P(tmp).resolve()/'admission';ingress_close(lambda *args:None,path,create=True)
        mounts=['--mount','type=bind,source='+str(path)+',target='+INGRESS_TARGET+',readonly']
        if cloudflare_preview:
            fixture=P(tmp).resolve()/'preview-edge.json'
            write_media_secret(fixture,canonical({'secret':'c'*64}),MEDIA_UID,MEDIA_UID,'cloudflare-preview')
            mounts+=['--mount','type=bind,source='+str(fixture)+',target='+PREVIEW_EDGE_TARGET+',readonly']
            js=js.replace("NODE_ENV:'production',","NODE_ENV:'production',"+PREVIEW_EDGE_FLAG+":"+repr(PREVIEW_EDGE_TARGET)+",",1)
            # Node fetch normalizes Host. Use HTTP directly to exercise the
            # dedicated Tunnel host and full nonce-bound Pages proof.
            proof_test=r"""const crypto=require('node:crypto'),http=require('node:http');const host='p-pjxwkytvnfwgillfmrtwklldmfxgc4tz-4363e91b59.pages.dev',nonce='d'.repeat(32),origin='preview-origin.zoeskoul.com';const mac=(key,msg)=>crypto.createHmac('sha256',key).update(msg).digest('hex');const key=mac('c'.repeat(64),'pages-preview-edge-v1\n'+host);const path='/_zoebuild_internal/preview-transport-probe/v1?nonce='+nonce;const probe=(headers)=>new Promise((resolve,reject)=>{const q=http.get(base+path,{headers:{host:origin,...headers},signal:signal()},r=>{let b='';r.on('data',s=>{b+=s;if(b.length>128)q.destroy()});r.on('end',()=>resolve([r.statusCode,b]));r.on('error',reject)});q.on('error',reject)});assert.equal((await probe({}))[0],403);assert.deepEqual(await probe({'x-zoebuild-cloudflare-preview-auth':key,'x-zoebuild-cloudflare-preview-host':host,'x-zoebuild-cloudflare-preview-ip':'192.0.2.1'}),[200,mac(key,['preview-transport-v1',origin,host,nonce].join('\n'))]);"""
            need(js.count('await check();for')==1,'CLOUDFLARE_PREVIEW_IMAGE_FIXTURE')
            js=js.replace('await check();for','await check();'+proof_test+'await check();for',1)
        if progress:
            import datetime
            projection=P(tmp).resolve()/'projection';projection.mkdir(mode=0o755);projection.chmod(0o755)
            file=projection/'status.json';file.write_bytes(canonical({'schema':1,'updateId':'a'*16,'phase':'updating','progress':45,'updatedAt':datetime.datetime.now(datetime.timezone.utc).isoformat()})+b'\n');file.chmod(0o644)
            mounts+=['--mount','type=bind,source='+str(projection)+',target='+SHARED_WEB_TARGET+',readonly']
            fixture='const progress=await fetch(base+\'/fixture\',{headers:{\'x-zoebuild-edge-auth\':\'a\'.repeat(32),\'x-zoebuild-edge-ip\':\'192.0.2.1\',\'sec-fetch-dest\':\'document\',\'accept\':\'text/html\'},signal:signal()});assert.equal(progress.status,503);assert((await progress.text()).includes(\'max="100" value="45"\'));'
            need(js.count('await check();for')==1,'INGRESS_PROGRESS_IMAGE_FIXTURE')
            js=js.replace('await check();for','await check();'+fixture+'for',1)
        subprocess.run(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','128m',*mounts,'--entrypoint','node',ref,'-e',js],check=True,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=60)
    print('INGRESS_CANDIDATE_GATE=PASS',flush=True)

def service_plan(c,m,name,work,media=False,policy=None):
    row,cmd,service=c.checked_config(name);e=m['SERVICES'][name];target=e['compose_service'];ref=m['IMAGES'][COMPONENTS[name]]
    image=c.inspect(c.D,'image',ref);need(c.valid_image(image,ref),'CANDIDATE_IMAGE_IDENTITY')
    old=c.inspect(c.D,'image',row['Image']);repo=ref.split('@')[0]
    refs=[v for v in old.get('RepoDigests',[]) if v.startswith(repo+'@sha256:') and re.fullmatch(r'[a-f0-9]{64}',v.split(':')[-1])]
    need(len(refs)==1 and c.inspect(c.D,'image',refs[0])['Id']==row['Image'],'ROLLBACK_IMAGE_AMBIGUOUS:'+name)
    before=compose_json(c,cmd);need(before['services'][target]==service,'COMPOSE_CHANGED_DURING_PLAN')
    if target=='runner' and renderer_settings(policy):
        verify_renderer_available(c,policy);verify_retained_renderer(c,policy,row)
        old=[x.split('=',1)[1] for x in row['Config']['Env'] if x.startswith(RENDERER_ENV+'=')]
        need(before['services'][target].get('environment',{}).get(RENDERER_ENV)==old[0],'UPDATE_RENDERER_ROLLBACK_COMPOSE_DRIFT')
    authority_peers=[]
    if target=='zoebuild-private-authority':
        for peer in ('zoebuild-web-zoebuild-1','zoebuild-web-zoebuild-generation-worker-1'):
            peer_row,_,_=c.checked_config(peer);authority_peers.append(peer_row)
    overlays={}
    for mode,im in (('candidate',ref),('rollback',refs[0])):
        with_media=media and mode=='candidate'
        if with_media:
            need(COMPONENTS[name]=='app','MEDIA_SERVICE_SCOPE');media_host_ready()
            live_uid_home=subprocess.check_output(c.D+['exec',row['Id'],'node','-e',"console.log(JSON.stringify([process.getuid(),require('node:os').homedir()]))"],stdin=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,timeout=20)
            need(json.loads(live_uid_home)==[MEDIA_UID,'/home/node'],'MEDIA_RUNTIME_IDENTITY')
            if target in DOMAIN_SERVICES and (policy or {}).get('custom_domains'):
                need(not any(v.split('=',1)[0] in ('CLOUDFLARE_ZONE_ID','CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN','CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN','CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN') and '=' in v and v.split('=',1)[1] for v in row['Config'].get('Env',[])),'CUSTOM_DOMAIN_LEGACY_ENV_CONFLICT')
            if target in GEMINI_SERVICES and os.path.lexists(GEMINI_HOST):
                configured=[v.split('=',1)[1].strip() for v in row['Config'].get('Env',[]) if v.startswith('GEMINI_API_KEY=')]
                key=media_config(read_media_secret(GEMINI_HOST,MEDIA_UID,'gemini'),'gemini')['apiKey']
                need(len(configured)<=1 and (not configured or not configured[0] or configured[0]==key),'VIDEO_EXISTING_CREDENTIAL_CONFLICT')
        gated=name==INGRESS_NAME and mode=='candidate' and ingress_ref(policy)==im
        if gated:
            ingress_enrollment(service,row)
            if ingress_progress_requested(policy):ingress_progress_host_ready()
            if preview_edge_requested(policy):preview_edge_host_ready()
        with_preview_budget=target=='runner' and mode=='candidate' and bool(preview_runner_environment(policy))
        doc=ingress_overlay(im,policy) if gated else media_overlay(target,im,policy) if with_media else preview_runner_overlay(im,policy) if with_preview_budget else overlay(target,im);p=work/(name+'-'+mode+'.json');p.write_bytes(canonical(doc)+b'\n');os.chmod(p,0o600)
        resolved=compose_json(c,cmd+['-f',str(p)])
        if gated:check_ingress_overlay(before,resolved,im,policy)
        elif with_media:check_media_overlay(before,resolved,target,im,policy)
        elif with_preview_budget:check_preview_runner_overlay(before,resolved,im,policy)
        else:check_overlay(before,resolved,target,im)
        if mode=='candidate' and target=='zoebuild-private-authority':
            verify_private_authority_hosting_candidate(authority_peers,resolved['services'][target],
                required=(policy or {}).get('private_authority_hosting') is True)
        overlays[mode]=doc
    print('ACTIVATION_SERVICE_OVERLAYS=PASS '+name,flush=True)
    return {'name':name,'project':e['compose_project'],'service':target,'working_directory':e['compose_working_dir'],'compose_files':e['compose_config_files'].split(','),'old_container_id':row['Id'],'old_image_id':row['Image'],'rollback_image':refs[0],'candidate_image':ref,'candidate_image_id':image['Id'],'overlays':overlays}

def ledger_compare(expected,rows,pending_allowed):
    need(isinstance(rows,list),'LEDGER_ROWS')
    seen=collections.defaultdict(list)
    for r in rows:
        n=r['name'];h=r['sha'];s=r['state'];need(n in expected and re.fullmatch('[a-f0-9]{64}',h) and s in ('applied','rolled_back','unfinished'),'LEDGER_ROW_INVALID')
        seen[n].append((h,s))
    applied=set()
    for n,rs in seen.items():
        done=[h for h,s in rs if s=='applied'];need(len(done)<=1 and not any(s=='unfinished' for _,s in rs),'LEDGER_UNFINISHED_OR_DUPLICATE')
        if done:need(done[0]==expected[n],'LEDGER_CHECKSUM_MISMATCH');applied.add(n)
        need(not any(s=='rolled_back' for _,s in rs) or bool(done),'LEDGER_UNRECONCILED_ROLLBACK')
    pending=sorted(set(expected)-applied)
    need(applied==set(sorted(expected)[:len(applied)]) and pending==pending_allowed,'UNEXPECTED_PENDING_MIGRATIONS')
    return {'applied':len(applied),'pending':[{ 'name':n,'sha256':expected[n]} for n in pending]}

def migration_inventory(c,ref):
    # Read candidate SQL bytes in a network-isolated, non-spending process.
    js="const f=require('fs'),p=require('path'),h=require('crypto');const d='/app/packages/db/prisma/migrations';const o={};for(const n of f.readdirSync(d)){const q=p.join(d,n,'migration.sql');if(f.existsSync(q))o[n]=h.createHash('sha256').update(f.readFileSync(q)).digest('hex')}console.log(JSON.stringify(o));"
    raw=subprocess.check_output(c.D+['run','--rm','--pull','never','--network','none','--read-only','--no-healthcheck','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--entrypoint','node',ref,'-e',js],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=60);expected=json.loads(raw)
    need(isinstance(expected,dict) and bool(expected) and all(isinstance(n,str) and re.fullmatch(r'[A-Za-z0-9_-]+',n) and isinstance(h,str) and re.fullmatch(r'[a-f0-9]{64}',h) for n,h in expected.items()),'MIGRATION_INVENTORY_FORMAT')
    return expected

def web_plan(c,m,spec):
    expected=migration_inventory(c,m['IMAGES']['app'])
    need(len(expected)==spec['migration_count'] and sha(canonical(expected))==spec['migration_manifest_sha256'],'CANDIDATE_MIGRATION_BYTES_MISMATCH')
    sql='''BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='20s'; SET LOCAL lock_timeout='3s';
SELECT json_build_object('db',current_database(),'major',current_setting('server_version_num')::int/10000,'system_id',(SELECT system_identifier::text FROM pg_control_system()),'read_only',current_setting('transaction_read_only'),'primary',NOT pg_is_in_recovery());
SELECT json_agg(json_build_object('name',migration_name,'sha',checksum,'state',CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled_back' WHEN finished_at IS NOT NULL THEN 'applied' ELSE 'unfinished' END)) FROM public._prisma_migrations;
SELECT json_build_object('pending_publications',(SELECT count(*) FROM public."BuildHostedPublicationOperation" o WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL),'active_hosted_selections',(SELECT count(*) FROM public."BuildHostedActivation" WHERE "deploymentId" IS NOT NULL),'queued_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='queued'),'running_runs',(SELECT count(*) FROM public."BuildRun" WHERE status='running'),'checkpoints',(SELECT count(*) FROM public."ZoeBuildAgentCheckpoint"),'media_states',(SELECT COALESCE(json_object_agg(state,n),'{}'::json) FROM (SELECT state,count(*) n FROM public."BuildMediaGenerationJob" GROUP BY state) q),'fly_states',(SELECT COALESCE(json_object_agg(status,n),'{}'::json) FROM (SELECT status::text,count(*) n FROM public."BuildResource" WHERE provider='zoebuild-fly-preview-v1' GROUP BY status) q),'valid_tutoring_index',(SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND t.relname='TutoringSessionDocument' AND c.relname='TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKe_key' AND i.indisvalid AND i.indisunique),'old_tutoring_index',(to_regclass('public."TutoringSessionDocument_sessionId_ownerKey_moduleKey_cardKey_to"') IS NOT NULL)::int);
ROLLBACK;'''
    lines=subprocess.check_output(c.D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',sql],stderr=subprocess.DEVNULL,stdin=subprocess.DEVNULL,text=True,timeout=40).splitlines();need(len(lines)==3,'LEDGER_SQL_OUTPUT')
    ident,rows,counts=map(json.loads,lines);need(ident=={'db':'zoeskoul','major':17,'system_id':m['PLATFORM_SYSTEM_ID'],'read_only':'on','primary':True},'PLATFORM_DB_IDENTITY')
    ledger=ledger_compare(expected,rows,spec['pending_platform_migrations']);need(counts['valid_tutoring_index']==1 and counts['old_tutoring_index']==0,'HISTORICAL_INDEX_DRIFT')
    print('CANDIDATE_MIGRATIONS='+str(len(expected))+'/'+str(spec['migration_count'])+'_PASS',flush=True)
    for name in spec['pending_platform_migrations']:print('PENDING_PLATFORM_MIGRATION='+name,flush=True)
    # Validate only the existing migration authority descriptor, not its password or DB write capability.
    p=P(pwd.getpwnam('deploy').pw_dir)/'.local/share/zoeskoul-db17-hotfix/db5a-stage/migration-url'
    safe=p.is_file() and not p.is_symlink() and p.stat().st_uid in (0,pwd.getpwnam('deploy').pw_uid) and not p.stat().st_mode&0o077
    if safe:
        try:
            u=urllib.parse.urlsplit(p.read_text().strip());safe=(u.scheme,u.hostname,u.port,u.path,u.username)==('postgresql','zoeskoul-postgres17',5432,'/zoeskoul','zoeskoul_migrate') and bool(u.password)
        except (ValueError,OSError):safe=False
    return {'ledger':ledger,'workloads_sample':counts,'migration_authority_descriptor':'valid' if safe else 'review-required','migration_applied':False}

def rootless(c,user):
    p=pwd.getpwnam(user);need(p.pw_uid!=0,'ROOTLESS_USER_IDENTITY');d=['/usr/sbin/runuser','-u',user,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT',f'XDG_RUNTIME_DIR=/run/user/{p.pw_uid}','/usr/bin/docker','--host',f'unix:///run/user/{p.pw_uid}/docker.sock'];sec=json.loads(c.out(d+['info','--format','{{json .SecurityOptions}}']));need(any(x.split(',')[0]=='name=rootless' for x in sec),'EXECUTOR_NOT_ROOTLESS');return p,d

def hosting_plan(c,m,d):
    p,rd=rootless(c,'zoebuild-publish');need(p.pw_uid==m['HOSTING_UID'] and not c.snapshot(rd),'HOSTING_EXECUTOR_NOT_EMPTY')
    projects=P(p.pw_dir)/'.zoeskoul/production-publish-v1/projects';need(not projects.is_symlink() and (not projects.exists() or (projects.is_dir() and not any(projects.iterdir()))),'HOSTING_PROJECTS_NOT_EMPTY')
    policy=P('/etc/zoebuild-hosting/runtime.json');need(c.file_digest(policy)==m['HOSTING_POLICY_SHA'],'HOSTING_POLICY_DRIFT');old=read(policy);need(old['image']==m['OLD_RUNTIME'] and old['revision']==m['OLD_REV'],'HOSTING_OLD_IMAGE_DRIFT')
    for ref in (old['image'],m['IMAGES']['runtime']):need(ref in c.inspect(rd,'image',ref).get('RepoDigests',[]),'HOSTING_IMAGE_MISSING')
    need(c.valid_image(c.inspect(rd,'image',m['IMAGES']['runtime']),m['IMAGES']['runtime']),'HOSTING_CANDIDATE_IDENTITY')
    unit=P('/etc/systemd/system/zoebuild-committed-gateway.service');need(unit.is_file() and not unit.is_symlink() and unit.stat().st_uid==0 and not unit.stat().st_mode&0o022,'GATEWAY_UNIT_UNSAFE')
    wd=c.out(['systemctl','show','zoebuild-committed-gateway.service','-p','WorkingDirectory','--value']);need(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',wd),'OLD_CONTROLLER_PATH')
    need(c.out(['systemctl','is-active','zoebuild-committed-gateway.service'])=='active','GATEWAY_INACTIVE')
    need(c.out(['systemctl','show','zoebuild-committed-gateway.service','-p','FragmentPath','--value'])==str(unit),'GATEWAY_UNIT_PATH')
    code=P(wd);need(code.is_dir() and not code.is_symlink() and code.stat().st_uid==0 and not code.stat().st_mode&0o022,'OLD_CONTROLLER_UNSAFE')
    bundle=d/'hosting.tar.gz';need(c.file_digest(bundle)==m['BUNDLE_SHA'],'HOSTING_BUNDLE_DRIFT')
    with tarfile.open(bundle,'r:gz') as t:
        items=t.getmembers();need(len(items)==16 and all(x.isfile() and re.fullmatch(r'CONTROLLER.sha256|install-hosting.sh|controller/[A-Za-z0-9_]+\.(?:py|mjs|ts)',x.name) for x in items) and len({x.name for x in items})==16,'CONTROLLER_BUNDLE_INVENTORY')
        manifest=t.extractfile('CONTROLLER.sha256').read();pins={}
        for line in manifest.decode('ascii').splitlines():
            h,n=line.split('  ',1);need(n.startswith('controller/') and n not in pins and sha(t.extractfile(n).read())==h,'CONTROLLER_PIN_MISMATCH');pins[n]=h
        need(len(pins)==14 and set(pins)=={x.name for x in items if x.name.startswith('controller/')},'CONTROLLER_PIN_INVENTORY')
    target='/opt/zoebuild-hosting-'+sha(manifest)[:16];need(wd!=target,'CONTROLLER_ALREADY_SWITCHED')
    targetpath=P(target)
    if os.path.lexists(targetpath):
        need(targetpath.is_dir() and not targetpath.is_symlink() and targetpath.stat().st_uid==0 and not targetpath.stat().st_mode&0o022,'CONTROLLER_TARGET_UNSAFE')
        need(all(c.file_digest(targetpath/P(n).name)==h for n,h in pins.items()),'CONTROLLER_TARGET_DRIFT')
    # Preserve the original key and all options; do not output or store key material.
    auth=P(p.pw_dir)/'.ssh/authorized_keys';s=auth.lstat();need(stat.S_ISREG(s.st_mode) and not auth.is_symlink() and s.st_uid in (0,p.pw_uid) and not s.st_mode&0o022,'HOSTING_AUTHORIZED_KEYS_UNSAFE')
    text=auth.read_bytes().decode('utf-8');updated=rewrite_control_keys(text.encode(),wd,target).decode('utf-8');u=unit.read_bytes().decode('utf-8');w='WorkingDirectory='+wd;x='ExecStart=/usr/bin/python3 -B '+wd+'/production_gateway.py';need(u.count(w+'\n')==1 and u.count(x+'\n')==1,'GATEWAY_UNIT_COMMAND_SCOPE')
    new_unit=u.replace(w+'\n','WorkingDirectory='+target+'\n').replace(x+'\n',x.replace(wd,target)+'\n');new_policy=dict(old,image=m['IMAGES']['runtime'],revision=m['SHA'])
    ex,ed=rootless(c,'zoebuild-exec');need(ex.pw_uid!=p.pw_uid,'EXECUTOR_UID_COLLISION');snap=c.snapshot(ed)
    print('HOSTING_CONTROLLER_SWITCH_PLAN=PASS',flush=True)
    return {'old_controller':wd,'new_controller':target,'controller_pins':pins,'old_runtime':old['image'],'new_runtime':new_policy['image'],'candidate_policy':new_policy,'old_policy_sha256':c.file_digest(policy),'gateway_unit_sha256':c.file_digest(unit),'candidate_gateway_unit_sha256':sha(new_unit.encode()),'authorized_keys_sha256':sha(text.encode()),'candidate_authorized_keys_sha256':sha(updated.encode()),'runner_executor_container_count':len(snap),'runner_executor_running_count':sum(bool(r[2]) for r in snap.values()),'hosted_executor_empty':True}

def validate_spec(spec,revision):
    need(isinstance(spec,dict) and set(spec)=={'schema','release','migration_count','migration_manifest_sha256','pending_platform_migrations'},'ACTIVATION_SPEC_FIELDS')
    need(spec['schema']==1 and spec['release']==revision and type(spec['migration_count']) is int and spec['migration_count']>0 and re.fullmatch('[a-f0-9]{64}',spec['migration_manifest_sha256']),'ACTIVATION_SPEC_IDENTITY')
    pending=spec['pending_platform_migrations'];need(isinstance(pending,list) and len(pending)<=spec['migration_count'] and all(isinstance(n,str) and re.fullmatch('[0-9]{14}_[A-Za-z0-9_]+',n) for n in pending) and pending==sorted(set(pending)),'ACTIVATION_SPEC_PENDING')
    return spec

def host(role,hostname,id,mhash,spec_json):
    need(os.geteuid()==0 and socket.gethostname()==hostname and role in ('web','infra') and re.fullmatch('[a-f0-9]{64}',id),'ACTIVATION_PLAN_HOST_IDENTITY');os.umask(0o077)
    base=P('/var/lib/zoebuild-deploy');d=base/'runs'/id
    for p in (base,base/'runs',d):safe_root(p,True)
    for name in ('deploy.py','checks.py','catalog.py','release.json','hosting.tar.gz','package.sha256','state.json'):safe_root(d/name)
    need((d/'package.sha256').read_text().strip()==id and sha((d/'release.json').read_bytes())==mhash,'PREPARED_PACKAGE_IDENTITY')
    sys.path.insert(0,str(d));import deploy as engine;import checks as c
    m=engine.manifest(d/'release.json');need(m['HOSTS'][role][1]==hostname,'PREPARED_MANIFEST_HOST');c.configure(m);spec=validate_spec(json.loads(spec_json),m['SHA'])
    fd=engine.lock(base/'deployment.lock')
    try:
        s=read(d/'state.json');check_state(s,role,id,m['SHA']);engine.verify_backup(role,s['phases']['backup']['evidence']);engine.health(role)
        for p,h in m['CONFIGS'][role].items():need(c.file_digest(P(p))==h,'LIVE_CONFIG_DRIFT')
        before=c.snapshot(c.D)
        with tempfile.TemporaryDirectory(prefix='zb-activation-plan-') as tmp:
            plans=[service_plan(c,m,n,P(tmp)) for n in sorted(COMPONENTS) if (role=='web' and n.startswith('zoebuild-web-')) or (role=='infra' and n=='zoebuild-runner-runner-1')]
        extra=web_plan(c,m,spec) if role=='web' else hosting_plan(c,m,d)
        need(c.snapshot(c.D)==before,'SERVICE_INVENTORY_DRIFT_DURING_PLAN')
        plan={'schema':1,'role':role,'release':m['SHA'],'prepared_run':id,'prepared_state_sha256':c.file_digest(d/'state.json'),'backup':s['phases']['backup']['evidence'],'config_sha256':m['CONFIGS'][role],'services':plans,'details':extra,'activation_spec':spec,'activation_authorized':False,'rollback_compatibility_verified':False}
        h=sha(canonical(plan));dest=d/('activation-plan-'+h+'.json')
        if dest.exists():safe_root(dest);need(read(dest)==plan,'ACTIVATION_PLAN_CONFLICT')
        else:engine.atomic(dest,plan)
        print(json.dumps(plan,indent=2,sort_keys=True),flush=True);print('ACTIVATION_PLAN_SHA256='+h,flush=True);print('ACTIVATION_PLAN=PASS ROLE='+role,flush=True);print('NO_SERVICE_RESTART_OR_DATABASE_MIGRATION=YES',flush=True)
    finally:os.close(fd)

def media_selftest():
    from unittest.mock import patch
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError):return
        raise AssertionError('MEDIA_EXPECTED_REJECTION')
    data={'accountId':'a'*32,'bucket':'fixture-media','accessKeyId':'b'*32,'secretAccessKey':'c'*64};raw=canonical(data)
    assert media_config(raw)==data
    for invalid in (b'{',b'{}',b'x'*4097,canonical(dict(data,bucket='BAD')),canonical(dict(data,accessKeyId=12)),raw[:-1]+b',"bucket":"other"}'):
        reject(lambda:media_config(invalid))
    with tempfile.TemporaryDirectory() as t:
        d=P(t).resolve();f=d/'secret.json';uid=os.getuid();gid=os.getgid()
        write_media_secret(f,raw,uid,gid);st=f.stat();assert st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and read_media_secret(f,uid)==raw
        write_media_secret(f,raw,uid,gid);assert f.stat().st_ino==st.st_ino
        reject(lambda:write_media_secret(f,canonical(dict(data,secretAccessKey='d'*64)),uid,gid));assert f.read_bytes()==raw
        link=d/'link';link.symlink_to(f);reject(lambda:read_media_secret(link,uid));reject(lambda:read_media_secret(f,uid+1));os.chmod(f,0o644);reject(lambda:read_media_secret(f,uid));os.chmod(f,0o600)
        hard=d/'hard';os.link(f,hard);reject(lambda:read_media_secret(f,uid));hard.unlink();assert not list(d.glob('.media-*'))
    # The configured path is inside the already protected deployment root.
    assert MEDIA_ROOT.parent==MEDIA_STATE_ROOT and MEDIA_HOST.parent==MEDIA_ROOT
    from types import SimpleNamespace
    chain=list(reversed((MEDIA_ROOT,*MEDIA_ROOT.parents)))
    good=SimpleNamespace(st_mode=stat.S_IFDIR|0o700,st_uid=0)
    seen=[]
    def fake_stat(path):
        seen.append(path);return good
    with patch.object(P,'lstat',fake_stat):media_parent(MEDIA_ROOT)
    assert seen==chain
    for wrong in (SimpleNamespace(st_mode=stat.S_IFDIR|0o770,st_uid=0),SimpleNamespace(st_mode=stat.S_IFDIR|0o700,st_uid=1000),SimpleNamespace(st_mode=stat.S_IFLNK|0o777,st_uid=0)):
        seen=[]
        def bad_stat(path):
            seen.append(path);return wrong if path==MEDIA_STATE_ROOT else good
        with patch.object(P,'lstat',bad_stat):
            try:media_parent(MEDIA_ROOT)
            except RuntimeError as e:assert str(e)=='MEDIA_SECRET_PARENT_UNSAFE:'+str(MEDIA_STATE_ROOT)
            else:raise AssertionError('UNSAFE_MEDIA_PARENT_ACCEPTED')
        assert seen[-1]==MEDIA_STATE_ROOT and MEDIA_ROOT not in seen
    print('MEDIA_PROTECTED_PARENT_SELF_TEST=PASS (root-first checks, owner/mode/symlink denial, canonical deployment root; no host access)')
    base={'services':{'web':{'image':'same','environment':{'KEEP':'same'},'volumes':[{'type':'volume','source':'data','target':'/other'}]},'keep':{'image':'unchanged'}}}
    planned=copy.deepcopy(base);planned['services']['web'].update(image='same',pull_policy='never',volumes=base['services']['web']['volumes']+[media_mount()]);check_media_overlay(base,planned,'web','same');check_media_overlay(planned,planned,'web','same')
    for edit in (lambda x:x['services']['web']['volumes'][-1].update(read_only=False),lambda x:x['services']['web']['volumes'][-1].update(source='/wrong'),lambda x:x['services']['web']['volumes'].append(media_mount()),lambda x:x['services']['web']['volumes'][0].update(source='changed'),lambda x:x['services']['keep'].update(image='bad'),lambda x:x['services']['web']['environment'].update(KEEP='changed'),lambda x:x['services']['web']['volumes'].append({'target':'/home/node'})):
        bad=copy.deepcopy(planned);edit(bad);reject(lambda:check_media_overlay(base,bad,'web','same'))
    row={'Mounts':[{'Type':'bind','Source':str(MEDIA_HOST),'Destination':MEDIA_TARGET,'RW':False}]};verify_media_mount(row);bad=copy.deepcopy(row);bad['Mounts'][0]['RW']=True;reject(lambda:verify_media_mount(bad))
    from types import SimpleNamespace
    c=SimpleNamespace(D=['docker']);ref='fixture-image'
    with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
        media_image_probe(c,ref);cmd=run.call_args.args[0];assert '--network' in cmd and cmd[cmd.index('--network')+1]=='none' and '--read-only' in cmd and '--mount' in cmd and 'readonly' in cmd[cmd.index('--mount')+1]
        media_live_probe(c,dict(row,Id='fixture'));assert run.call_args.args[0][:4]==['docker','exec','fixture','node'];assert data['secretAccessKey'] not in str(run.call_args_list)
    gem=canonical({'apiKey':'x'*39});assert media_config(gem,'gemini')=={'apiKey':'x'*39}
    auth='AQ.'+'x'*40;assert media_config(canonical({'apiKey':auth}),'gemini')=={'apiKey':auth}
    for bad in (auth+'\n',auth+' ',auth+'\t',auth+'/'):reject(lambda:media_config(canonical({'apiKey':bad}),'gemini'))
    for invalid in (b'{}',canonical({'apiKey':'short'}),canonical({'apiKey':'x'*39,'extra':1}),b'{"apiKey":"x","apiKey":"y"}'):
        reject(lambda:media_config(invalid,'gemini'))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'gemini.json';write_media_secret(f,gem,os.getuid(),os.getgid(),'gemini');assert read_media_secret(f,os.getuid(),'gemini')==gem
        reject(lambda:write_media_secret(f,canonical({'apiKey':'z'*39}),os.getuid(),os.getgid(),'gemini'))
        assert f.read_bytes()==gem
    with patch('os.path.lexists',side_effect=lambda p:p==GEMINI_HOST):
        assert media_mounts('zoebuild')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-generation-worker')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-private-authority')==[media_mount()]
        b={'services':{'zoebuild':{'image':'old','environment':{'keep':'yes'}}}};a=copy.deepcopy(b);a['services']['zoebuild'].update(image='new',pull_policy='never',volumes=media_mounts('zoebuild'));check_media_overlay(b,a,'zoebuild','new')
        a['services']['zoebuild']['volumes'][1]['read_only']=False;reject(lambda:check_media_overlay(b,a,'zoebuild','new'))
    pub=canonical(dict(data,bucket='fixture-publish',accessKeyId='d'*32,secretAccessKey='e'*64));assert media_config(pub,'publish')['bucket']=='fixture-publish';distinct_publish_bucket(raw,pub)
    reject(lambda:distinct_publish_bucket(raw,raw))
    reject(lambda:distinct_publish_bucket(raw,canonical(dict(data,bucket='fixture-publish'))))
    reject(lambda:distinct_publish_bucket(raw,canonical(dict(data,accessKeyId='d'*32,secretAccessKey='e'*64))))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'publish.json';write_media_secret(f,pub,os.getuid(),os.getgid(),'publish');assert read_media_secret(f,os.getuid(),'publish')==pub
        reject(lambda:write_media_secret(f,canonical(dict(data,bucket='other-publish')) ,os.getuid(),os.getgid(),'publish'))
    with patch('os.path.lexists',side_effect=lambda p:p in (GEMINI_HOST,PUBLISH_HOST)):
        assert media_mounts('zoebuild')==[media_mount(),gemini_mount()] and media_mounts('zoebuild-generation-worker')==[media_mount(),gemini_mount(),publish_mount()] and media_mounts('zoebuild-private-authority')==[media_mount()]
        for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
            b={'services':{service:{'image':'old','environment':{'keep':'yes'}}}};a=copy.deepcopy(b);a['services'][service].update(image='new',pull_policy='never',volumes=media_mounts(service));check_media_overlay(b,a,service,'new')
            row={'Config':{'Labels':{'com.docker.compose.service':service}},'Mounts':[{'Type':'bind','Source':v['source'],'Destination':v['target'],'RW':False} for v in media_mounts(service)]};verify_media_mount(row)
            if service=='zoebuild-generation-worker':
                row['Mounts'].pop();reject(lambda:verify_media_mount(row))
            else:
                row['Mounts'].append({'Type':'bind','Source':str(PUBLISH_HOST),'Destination':PUBLISH_TARGET,'RW':False});reject(lambda:verify_media_mount(row))
                a['services'][service]['volumes'].append(publish_mount());reject(lambda:check_media_overlay(b,a,service,'new'))
        with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
            media_image_probe(c,ref);assert run.call_count==3 and PUBLISH_TARGET in str(run.call_args_list)
    domain={'zoneId':'1'*32,'apiToken':'a'*32};d_raw=canonical(domain)
    assert media_config(d_raw,'custom-domain')==domain
    for bad in (dict(domain,apiToken='short'),dict(domain,readToken='a'*32,writeToken='b'*32),dict(domain,zoneId='bad'),dict(domain,extra='bad')):reject(lambda:media_config(canonical(bad),'custom-domain'))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'domain.json';write_media_secret(f,d_raw,os.getuid(),os.getgid(),'custom-domain');assert read_media_secret(f,os.getuid(),'custom-domain')==d_raw
        reject(lambda:write_media_secret(f,canonical(dict(domain,apiToken='c'*32)),os.getuid(),os.getgid(),'custom-domain'))
    with patch('os.path.lexists',return_value=False):reject(lambda:media_overlay('zoebuild','new',{'custom_domains':True}))
    with patch('os.path.lexists',side_effect=lambda p:p==DOMAIN_HOST):
        for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
            assert (domain_mount() in media_mounts(service))==(service=='zoebuild')
            b={'services':{service:{'image':'old','environment':{}}}};a=copy.deepcopy(b);a['services'][service].update(image='new',pull_policy='never',volumes=media_mounts(service),environment=runtime_environment({'custom_domains':True},service));check_media_overlay(b,a,service,'new',{'custom_domains':True})
            row={'Config':{'Labels':{'com.docker.compose.service':service}},'Mounts':[{'Type':'bind','Source':v['source'],'Destination':v['target'],'RW':False} for v in media_mounts(service)]};verify_media_mount(row)
            if service!='zoebuild':
                row['Mounts'].append({'Type':'bind','Source':str(DOMAIN_HOST),'Destination':DOMAIN_TARGET,'RW':False});reject(lambda:verify_media_mount(row))
        with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
            media_image_probe(c,ref);assert run.call_count==2 and DOMAIN_TARGET in str(run.call_args_list) and domain['apiToken'] not in str(run.call_args_list)
    print('CUSTOM_DOMAIN_SECRET_CONFIGURATION_SELF_TEST=PASS (editor-only read-only mount, scoped policy, no rotation, no provider access)')
    print('PUBLISH_SECRET_CONFIGURATION_SELF_TEST=PASS (separate bucket and credentials, worker-only bind, no rotation; no host access)')
    print('VIDEO_SECRET_CONFIGURATION_SELF_TEST=PASS (shared secret transport, scoped mounts, no rotation; no host access)')
    print('ROUTINE_MEDIA_CONFIGURATION_SELF_TEST=PASS (strict secret schema and permissions, atomic no-overwrite, exact read-only mount, same-image delta, redacted probes; no host access)')


def database_browser_enrollment_selftest():
    from unittest.mock import patch
    import base64
    ca=base64.b64decode('LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURPVENDQWlHZ0F3SUJBZ0lVVGY1V0hVOVNvNHdOM1ZtemFCRjhhQUlHam8wd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0xERXFNQ2dHQTFVRUF3d2hXbTlsUW5WcGJHUWdaR0YwWVdKaGMyVWdZbkp2ZDNObGNpQjBaWE4wSUVOQgpNQjRYRFRJMk1USXhOakUyTkRRd09Gb1hEVE0yTVRJeE16RTJORFF3T0Zvd0xERXFNQ2dHQTFVRUF3d2hXbTlsClFuVnBiR1FnWkdGMFlXSmhjMlVnWW5KdmQzTmxjaUIwWlhOMElFTkJNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUYKQUFPQ0FROEFNSUlCQ2dLQ0FRRUF6QTJ0dVV3aXNUTDZXekZ3bThnVVhxdkRQcTR4T1dJcnU4bUlON1dZYzQvZAozRGNiTG5FbElTNDVock5jekhjK3ovMzBNQnVOSkh6SzNVdTZhUTMzQ3RTbHJ2MXJTU2V1Vlp3UUE4WnR1RGVMCjBZM1lVRGlKL2ZFalVJVWQrZHMyTjVicnBTSXUzcDVxdGk1NG9ZM0UvVUFFR1c0UWNSc3dmN2ZwNFNzWTdOakEKYkYvNlFHeEJiUlNBaE1ON3JPNStJOFJtR2ZWamV1WEYwZ2VzekZsNEJURDkvMzE3MXpUSVJYZWxMZVkyRUNrZQpsTVlzMEIrdWdsUS9zUFcyaVJ6ck1JVHJnQW5adzRDWkFzOUVnMjByNjdOaVY3YkRBMnk3Qi94c1JBNGdLZ0hSCnRIVEhJWXl1VXJrRmwwVDQxbWpqRzhjNk9SaDkxNkZIRU1vUm1YMW1NUUlEQVFBQm8xTXdVVEFkQmdOVkhRNEUKRmdRVWtTQmhJRXBLelc0YXgvM1FpTllkOCtmaTFPSXdId1lEVlIwakJCZ3dGb0FVa1NCaElFcEt6VzRheC8zUQppTllkOCtmaTFPSXdEd1lEVlIwVEFRSC9CQVV3QXdFQi96QU5CZ2txaGtpRzl3MEJBUXNGQUFPQ0FRRUFFWDlMCklkamFwSG90bG5QK2wwRldaSmVKb2taY3VaNDBHS3R3b0N5M0VVUk95a2YxVXBEejl4M0tiQ3dpTVptV21ZZ2cKNHh0Rlh1YUFVTmxvQWloOFAydGZOd3hWeGdUd0xiUzdXaVJEa3doN1pka2ExczNtRE1zOHFIdlR1bDdEWXhtWQoxS1NqaUhrbXROb29WZ1BQUkV4MGphbzBzMFlScTlSZWtRaURpbTM1UmtmclhrZkJldWhWRjlWZDBKb0J1N3dyCkdlcjBNaDVLb1k5RDBUY01xR1U2dUJNMHI5aVBWWklmVEVMTVBEZDZSRjRLYytzU3hSRXRiV2h4VmJmNWtUYTQKenRpOG0wN0dWS2ovWGpPV0kzM0lPMjVKOVpaSXQ2djN4MUxraloybU0rd0lhU1dRWXdUOWM0VmVYR09PM0wxMwpKRVd0UFhidEpyMTBPTXRzRnc9PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==')
    endpoint='10.1.2.3:33004';url='https://'+endpoint+'/api/internal/build/preview-source-authority'
    secret='a'*64;raw=canonical({'secret':secret,'url':url,'caB64':'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURPVENDQWlHZ0F3SUJBZ0lVVGY1V0hVOVNvNHdOM1ZtemFCRjhhQUlHam8wd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0xERXFNQ2dHQTFVRUF3d2hXbTlsUW5WcGJHUWdaR0YwWVdKaGMyVWdZbkp2ZDNObGNpQjBaWE4wSUVOQgpNQjRYRFRJMk1USXhOakUyTkRRd09Gb1hEVE0yTVRJeE16RTJORFF3T0Zvd0xERXFNQ2dHQTFVRUF3d2hXbTlsClFuVnBiR1FnWkdGMFlXSmhjMlVnWW5KdmQzTmxjaUIwWlhOMElFTkJNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUYKQUFPQ0FROEFNSUlCQ2dLQ0FRRUF6QTJ0dVV3aXNUTDZXekZ3bThnVVhxdkRQcTR4T1dJcnU4bUlON1dZYzQvZAozRGNiTG5FbElTNDVock5jekhjK3ovMzBNQnVOSkh6SzNVdTZhUTMzQ3RTbHJ2MXJTU2V1Vlp3UUE4WnR1RGVMCjBZM1lVRGlKL2ZFalVJVWQrZHMyTjVicnBTSXUzcDVxdGk1NG9ZM0UvVUFFR1c0UWNSc3dmN2ZwNFNzWTdOakEKYkYvNlFHeEJiUlNBaE1ON3JPNStJOFJtR2ZWamV1WEYwZ2VzekZsNEJURDkvMzE3MXpUSVJYZWxMZVkyRUNrZQpsTVlzMEIrdWdsUS9zUFcyaVJ6ck1JVHJnQW5adzRDWkFzOUVnMjByNjdOaVY3YkRBMnk3Qi94c1JBNGdLZ0hSCnRIVEhJWXl1VXJrRmwwVDQxbWpqRzhjNk9SaDkxNkZIRU1vUm1YMW1NUUlEQVFBQm8xTXdVVEFkQmdOVkhRNEUKRmdRVWtTQmhJRXBLelc0YXgvM1FpTllkOCtmaTFPSXdId1lEVlIwakJCZ3dGb0FVa1NCaElFcEt6VzRheC8zUQppTllkOCtmaTFPSXdEd1lEVlIwVEFRSC9CQVV3QXdFQi96QU5CZ2txaGtpRzl3MEJBUXNGQUFPQ0FRRUFFWDlMCklkamFwSG90bG5QK2wwRldaSmVKb2taY3VaNDBHS3R3b0N5M0VVUk95a2YxVXBEejl4M0tiQ3dpTVptV21ZZ2cKNHh0Rlh1YUFVTmxvQWloOFAydGZOd3hWeGdUd0xiUzdXaVJEa3doN1pka2ExczNtRE1zOHFIdlR1bDdEWXhtWQoxS1NqaUhrbXROb29WZ1BQUkV4MGphbzBzMFlScTlSZWtRaURpbTM1UmtmclhrZkJldWhWRjlWZDBKb0J1N3dyCkdlcjBNaDVLb1k5RDBUY01xR1U2dUJNMHI5aVBWWklmVEVMTVBEZDZSRjRLYytzU3hSRXRiV2h4VmJmNWtUYTQKenRpOG0wN0dWS2ovWGpPV0kzM0lPMjVKOVpaSXQ2djN4MUxraloybU0rd0lhU1dRWXdUOWM0VmVYR09PM0wxMwpKRVd0UFhidEpyMTBPTXRzRnc9PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg=='})
    assert media_config(raw,'database-browser')['url']==url
    def reject(f):
        try:f()
        except (RuntimeError,subprocess.SubprocessError):return
        raise AssertionError('EXPECTED_DATABASE_BROWSER_REJECTION')
    for ip in ('127.0.0.1','169.254.1.1','8.8.8.8','172.32.0.1','10.1.02.3'):
        reject(lambda:media_config(canonical(dict(json.loads(raw),url=url.replace('10.1.2.3',ip))),'database-browser'))
    for change in ({'caB64':'YQ=='},{'secret':'short'},{'url':url+'?query=1'},{'extra':'x'}):
        reject(lambda:media_config(canonical(dict(json.loads(raw),**change)),'database-browser'))
    def rows():
        result={}
        for service in DATABASE_BROWSER_SERVICES:
            name='zoebuild-web-'+service+'-1'
            result[name]={'Name':'/'+name,'Id':service,'Image':'same','State':{'Running':True,'StartedAt':'same'},'Config':{'Labels':{'com.docker.compose.project':'zoebuild-web','com.docker.compose.service':service},'Env':['NODE_ENV=production','ZOEBUILD_INTERNAL_AUTHORITY_HOST='+endpoint,'ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET='+'b'*64,'ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET='+'c'*64]},'Mounts':[{'Destination':'/run/zoebuild-authority-tls','Type':'bind','Source':'/opt/zoeskoul/secrets/zoebuild-authority-tls','RW':False}],'NetworkSettings':{'Ports':{'33004/tcp':[{'HostIp':'10.1.2.3','HostPort':'33004'}]},'Networks':{'zoeskoul_db_private':{'NetworkID':'f'*64,'IPAddress':'172.30.1.3' if service=='zoebuild-private-authority' else '172.30.1.2','Aliases':[service]}}}}
        return result
    def attempt(modify=lambda r:None,probe_failure=False,drift=False,existing=None,probe_result=b'PASS',failure_stage=None):
        fixture=rows();modify(fixture);calls=[]
        def command(args,**kwargs):
            assert secret not in ' '.join(args) and 'b'*64 not in ' '.join(args) and 'c'*64 not in ' '.join(args);calls.append(args)
            if args[3]=='inspect':
                if failure_stage=='inspect':raise subprocess.CalledProcessError(1,args)
                row=copy.deepcopy(fixture[args[-1]])
                if drift and len(calls)>4:row['State']['StartedAt']='changed'
                return canonical([row])
            if args[3]=='exec' and args[5]=='cat':
                if failure_stage=='ca':raise subprocess.CalledProcessError(1,args)
                return ca
            assert args[3]=='exec' and args[5:7]==['node','-e'] and args[-3:-1]==[url,'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSURPVENDQWlHZ0F3SUJBZ0lVVGY1V0hVOVNvNHdOM1ZtemFCRjhhQUlHam8wd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0xERXFNQ2dHQTFVRUF3d2hXbTlsUW5WcGJHUWdaR0YwWVdKaGMyVWdZbkp2ZDNObGNpQjBaWE4wSUVOQgpNQjRYRFRJMk1USXhOakUyTkRRd09Gb1hEVE0yTVRJeE16RTJORFF3T0Zvd0xERXFNQ2dHQTFVRUF3d2hXbTlsClFuVnBiR1FnWkdGMFlXSmhjMlVnWW5KdmQzTmxjaUIwWlhOMElFTkJNSUlCSWpBTkJna3Foa2lHOXcwQkFRRUYKQUFPQ0FROEFNSUlCQ2dLQ0FRRUF6QTJ0dVV3aXNUTDZXekZ3bThnVVhxdkRQcTR4T1dJcnU4bUlON1dZYzQvZAozRGNiTG5FbElTNDVock5jekhjK3ovMzBNQnVOSkh6SzNVdTZhUTMzQ3RTbHJ2MXJTU2V1Vlp3UUE4WnR1RGVMCjBZM1lVRGlKL2ZFalVJVWQrZHMyTjVicnBTSXUzcDVxdGk1NG9ZM0UvVUFFR1c0UWNSc3dmN2ZwNFNzWTdOakEKYkYvNlFHeEJiUlNBaE1ON3JPNStJOFJtR2ZWamV1WEYwZ2VzekZsNEJURDkvMzE3MXpUSVJYZWxMZVkyRUNrZQpsTVlzMEIrdWdsUS9zUFcyaVJ6ck1JVHJnQW5adzRDWkFzOUVnMjByNjdOaVY3YkRBMnk3Qi94c1JBNGdLZ0hSCnRIVEhJWXl1VXJrRmwwVDQxbWpqRzhjNk9SaDkxNkZIRU1vUm1YMW1NUUlEQVFBQm8xTXdVVEFkQmdOVkhRNEUKRmdRVWtTQmhJRXBLelc0YXgvM1FpTllkOCtmaTFPSXdId1lEVlIwakJCZ3dGb0FVa1NCaElFcEt6VzRheC8zUQppTllkOCtmaTFPSXdEd1lEVlIwVEFRSC9CQVV3QXdFQi96QU5CZ2txaGtpRzl3MEJBUXNGQUFPQ0FRRUFFWDlMCklkamFwSG90bG5QK2wwRldaSmVKb2taY3VaNDBHS3R3b0N5M0VVUk95a2YxVXBEejl4M0tiQ3dpTVptV21ZZ2cKNHh0Rlh1YUFVTmxvQWloOFAydGZOd3hWeGdUd0xiUzdXaVJEa3doN1pka2ExczNtRE1zOHFIdlR1bDdEWXhtWQoxS1NqaUhrbXROb29WZ1BQUkV4MGphbzBzMFlScTlSZWtRaURpbTM1UmtmclhrZkJldWhWRjlWZDBKb0J1N3dyCkdlcjBNaDVLb1k5RDBUY01xR1U2dUJNMHI5aVBWWklmVEVMTVBEZDZSRjRLYytzU3hSRXRiV2h4VmJmNWtUYTQKenRpOG0wN0dWS2ovWGpPV0kzM0lPMjVKOVpaSXQ2djN4MUxraloybU0rd0lhU1dRWXdUOWM0VmVYR09PM0wxMwpKRVd0UFhidEpyMTBPTXRzRnc9PQotLS0tLUVORCBDRVJUSUZJQ0FURS0tLS0tCg==']
            assert args[-1]=='["172.30.1.3"]' and "hostname:'zoebuild-private-authority'" in args[7] and 'checkServerIdentity(u.hostname,cert)' in args[7]
            if probe_failure:raise subprocess.CalledProcessError(1,args)
            return probe_result
        with patch('subprocess.check_output',side_effect=command),patch('secrets.token_hex',return_value=secret),patch('os.path.lexists',return_value=existing is not None),patch(__name__+'.read_media_secret',return_value=existing):
            return database_browser_enrollment_bytes()
    assert attempt()==raw and attempt(existing=raw)==raw
    for kwargs,wanted in (({'failure_stage':'inspect'},'SERVICE_INSPECT_EDITOR_EXEC_FAILED'),({'failure_stage':'ca'},'AUTHORITY_CA_READ_EXEC_FAILED'),({'probe_failure':True},'EDITOR_TLS_PROBE_EXEC_FAILED'),({'probe_result':b'ABORT_ERR'},'EDITOR_TLS_ABORT_ERR'),({'probe_result':b'ERR_TLS_CERT_ALTNAME_INVALID'},'EDITOR_TLS_ERR_TLS_CERT_ALTNAME_INVALID'),({'probe_result':b'HTTP_STATUS_503'},'EDITOR_TLS_HTTP_STATUS_503'),({'probe_result':b'AUTHORITY_MARKER_MISSING'},'EDITOR_TLS_AUTHORITY_MARKER_MISSING'),({'probe_result':b'untrusted raw response'},'EDITOR_TLS_INVALID_PROBE_RESPONSE')):
        try:attempt(**kwargs)
        except RuntimeError as error:assert str(error)=='DATABASE_BROWSER_'+wanted,str(error)
        else:raise AssertionError('ENROLLMENT_DIAGNOSTIC_EXPECTED_REJECTION')
    print('DATABASE_BROWSER_ENROLLMENT_DIAGNOSTICS_SELF_TEST=PASS (8 exact redacted failures)')
    for code in (b'ENOTFOUND',b'EAI_AGAIN',b'PEER_ADDRESS_MISMATCH'):
        try:attempt(probe_result=code)
        except RuntimeError as error:assert str(error)=='DATABASE_BROWSER_EDITOR_TLS_'+code.decode('ascii')
        else:raise AssertionError('EXPECTED_PRIVATE_DNS_REJECTION')
    authority='zoebuild-web-zoebuild-private-authority-1';editor='zoebuild-web-zoebuild-1'
    for modify in (lambda r:r[authority]['NetworkSettings']['Ports'].update({'33004/tcp':[{'HostIp':'0.0.0.0','HostPort':'33004'}]}),lambda r:r[authority]['Mounts'][0].update(RW=True),lambda r:r[editor].update(Image='different'),lambda r:r[editor]['Config']['Env'].append('ZOEBUILD_DATABASE_BROWSER_SECRET='+secret),lambda r:r[authority]['Config']['Env'].append('NODE_ENV=production'),lambda r:r[editor]['Config']['Env'].__setitem__(2,'ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET='+secret)):
        reject(lambda:attempt(modify))
    for change in (lambda r:r[editor]['NetworkSettings']['Networks'].clear(),lambda r:r[authority]['NetworkSettings']['Networks']['zoeskoul_db_private'].update(NetworkID='e'*64),lambda r:r[authority]['NetworkSettings']['Networks']['zoeskoul_db_private'].update(Aliases=['unrelated']),lambda r:r[authority]['NetworkSettings']['Networks']['zoeskoul_db_private'].update(IPAddress='8.8.8.8')):
        reject(lambda:attempt(change))
    print('DATABASE_BROWSER_COMPOSE_PEER_SELF_TEST=PASS (exact shared network, alias, private peer addresses, DNS error rejection)')
    reject(lambda:attempt(probe_failure=True));reject(lambda:attempt(drift=True));reject(lambda:attempt(existing=canonical(dict(json.loads(raw),url=url.replace('10.1.2.3','10.1.2.4')))))
    with tempfile.TemporaryDirectory() as t:
        f=P(t)/'secret.json';write_media_secret(f,raw,os.getuid(),os.getgid(),'database-browser');assert read_media_secret(f,os.getuid(),'database-browser')==raw
        reject(lambda:write_media_secret(f,canonical(dict(json.loads(raw),secret='d'*64)),os.getuid(),os.getgid(),'database-browser'))
    with patch('os.path.lexists',side_effect=lambda p:p==DATABASE_BROWSER_HOST):
        for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
            assert (database_browser_mount() in media_mounts(service))==(service in DATABASE_BROWSER_SERVICES)
            before={'services':{service:{'image':'old','environment':{'keep':'yes'}}}};after=copy.deepcopy(before);after['services'][service].update(image='new',pull_policy='never',volumes=media_mounts(service));check_media_overlay(before,after,service,'new')
            row={'Config':{'Labels':{'com.docker.compose.service':service}},'Mounts':[{'Type':'bind','Source':v['source'],'Destination':v['target'],'RW':False} for v in media_mounts(service)]};verify_media_mount(row)
            if service in DATABASE_BROWSER_SERVICES:row['Mounts'][-1]['RW']=True
            else:row['Mounts'].append({'Type':'bind','Source':str(DATABASE_BROWSER_HOST),'Destination':DATABASE_BROWSER_TARGET,'RW':False})
            reject(lambda:verify_media_mount(row))
    print('DATABASE_BROWSER_ENROLLMENT_SELF_TEST=PASS (mocked host TLS dispatch, exact private binding, protected credential, no rotation, scoped mounts; no host access)')

def runtime_policy_selftest():
    from unittest.mock import patch
    import application_update as app,cutover_operations as ops
    policy={'fly_max_gateways':4,'multipart_customer_upload':True,'managed_replacement':True,'runtime_dependency_export':True,'project_thumbnails':True,'retained_storage_admission':True}
    ref='ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64
    def reject(fn):
        try:fn()
        except RuntimeError:return
        raise AssertionError('RUNTIME_POLICY_EXPECTED_REJECTION')
    assert app.stage_arguments('a'*40,ref,None,policy=policy)['runtime_policy']==policy
    assert 'runtime_policy' not in app.stage_arguments('a'*40,ref,None)
    for bad in ({},{'fly_max_gateways':True},{'fly_max_gateways':0},{'fly_max_gateways':9007199254740992},{'managed_replacement':1},{'runtime_dependency_export':1},{'project_thumbnails':1},{'project_thumbnails':'true'},{'retained_storage_admission':1},{'DATABASE_URL':'bad'}):reject(lambda:runtime_policy(bad))
    runner='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'b'*64
    assert app.stage_arguments('a'*40,ref,runner,policy=policy)['runtime_policy']==policy
    reject(lambda:app.stage_arguments('a'*40,None,runner,policy=policy))
    assert runtime_environment(policy,'runner')=={}
    assert runtime_environment({'live_web_search':True},'zoebuild-generation-worker')=={'ZOEBUILD_LIVE_WEB_SEARCH':'1'}
    assert runtime_environment({'live_web_search':False},'zoebuild-generation-worker')=={'ZOEBUILD_LIVE_WEB_SEARCH':'0'}
    for service in ('runner','zoebuild','zoebuild-publication-worker'):
        assert runtime_environment({'live_web_search':True},service)=={}
    reject(lambda:runtime_policy({'live_web_search':'true'}))

    budget={'preview_budget':dict(PREVIEW_TRIAL_BUDGET)}
    env=preview_budget_environment(budget)
    assert runtime_policy(budget)==budget and runtime_environment(budget,'runner')==env and runtime_environment(budget,'zoebuild')=={}
    assert app.stage_arguments('a'*40,ref,runner,policy=budget)['runtime_policy']==budget
    reject(lambda:app.stage_arguments('a'*40,ref,None,policy=budget))
    for bad in ({},dict(PREVIEW_TRIAL_BUDGET,memory_mib=4096),dict(PREVIEW_TRIAL_BUDGET,cpu_millis=True),dict(PREVIEW_TRIAL_BUDGET,host_reserve_mib=0),dict(PREVIEW_TRIAL_BUDGET,extra=1)):
        reject(lambda:runtime_policy({'preview_budget':bad}))
    settings={'RUNNER_EXECUTION_POOL':'zoebuild','RUNNER_BUILD_MEMORY_LIMIT_MB':'1024','RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB':'1024','RUNNER_MAX_CONCURRENT_GLOBAL':'3','RUNNER_MAX_CONCURRENT_PER_ACTOR':'2','SECRET':'fixture'}
    before={'services':{'runner':{'image':'old','environment':settings},'retained':{'image':'same'}}}
    after=copy.deepcopy(before);after['services']['runner'].update(image=runner,pull_policy='never',environment={**settings,**env})
    check_preview_runner_overlay(before,after,runner,budget)
    for k,value in (('SECRET','changed'),('RUNNER_PREVIEW_BUDGET_MEMORY_MIB','4096'),('RUNNER_BUILD_CPU_QUOTA','200000')):
        bad=copy.deepcopy(after);bad['services']['runner']['environment'][k]=value;reject(lambda:check_preview_runner_overlay(before,bad,runner,budget))
    explicit={'preview_budget':dict(PREVIEW_TRIAL_BUDGET,max_concurrent_per_actor=2)}
    for limit in (1,2,3):
        explicit['preview_budget']['max_concurrent_per_actor']=limit
        newenv=preview_budget_environment(explicit);assert newenv['RUNNER_MAX_CONCURRENT_PER_ACTOR']==str(limit)
        candidate=copy.deepcopy(after);candidate['services']['runner']['environment'].update(newenv)
        check_preview_runner_overlay(before,candidate,runner,explicit)
    for limit in (0,4,True,'2'):
        reject(lambda:preview_budget_policy(dict(PREVIEW_TRIAL_BUDGET,max_concurrent_per_actor=limit)))
    row={'Config':{'Env':[k+'='+v for k,v in after['services']['runner']['environment'].items()]}}
    verify_preview_budget_live(row,budget)
    for bad in (row['Config']['Env']+['RUNNER_PREVIEW_BUDGET_MEMORY_MIB=2048'],[v for v in row['Config']['Env'] if not v.startswith('RUNNER_PREVIEW_BUDGET_CPU_MILLIS=')],row['Config']['Env']+['RUNNER_BUILD_CPU_QUOTA=200000']):
        reject(lambda:verify_preview_budget_live({'Config':{'Env':bad}},budget))
    check_preview_budget_headroom(budget,'MemAvailable: 5585920 kB',4)
    for mem,cpu in (('MemAvailable: 5241856 kB',4),('MemAvailable: 5585920 kB',3),('unknown',4),('MemAvailable: 5585920 kB\nMemAvailable: 5585920 kB',4)):
        reject(lambda:check_preview_budget_headroom(budget,mem,cpu))
    from types import SimpleNamespace as NS
    image_id='sha256:'+'b'*64;old_ref='ghcr.io/jhector1/zoeskoul-runner@sha256:'+'c'*64
    svc={'name':'zoebuild-runner-runner-1','service':'runner','candidate_image':runner,'candidate_image_id':image_id,'rollback_image':old_ref,'old_image_id':'old-id','overlays':{'candidate':preview_runner_overlay(runner,budget),'rollback':overlay('runner',old_ref)}}
    plan={'services':[svc],'release':{'runtime_policy':budget}}
    c=NS(D=[],inspect=lambda d,kind,ref:{'Id':image_id if ref==runner else 'old-id','RepoDigests':[ref]},valid_image=lambda *x:True)
    assert ops.exact_service(c,plan,svc,'candidate')==(image_id,runner) and ops.exact_service(c,plan,svc,'rollback')==('old-id',old_ref)
    ops.verify_runtime_env(row,svc,'candidate',plan)
    reject(lambda:ops.exact_service(c,{'services':[svc]},svc,'candidate'))
    reject(lambda:ops.verify_runtime_env({'Config':{'Env':[]}},svc,'candidate',plan))
    print('PREVIEW_BUDGET_POLICY_SELF_TEST=PASS (exact reviewed budget, scoped overlay, live parity, headroom, rollback and fail-closed negatives; no host access)')
    for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
        env=runtime_environment(policy,service)
        assert bool(env)==(service!='zoebuild-private-authority')
        assert ('ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT' in env)==(service=='zoebuild-generation-worker')
        key='ZOEBUILD_PROJECT_THUMBNAILS_ENABLED'
        assert env.get(key)==('true' if service=='zoebuild' else None)
        assert env.get('ZOEBUILD_RETAINED_STORAGE_ADMISSION')==('1' if service in GEMINI_SERVICES else None)
        assert runtime_environment({'retained_storage_admission':False},service)==({'ZOEBUILD_RETAINED_STORAGE_ADMISSION':'0'} if service in GEMINI_SERVICES else {})
        assert runtime_environment({'project_thumbnails':False},service)==({key:'false'} if service=='zoebuild' else {})
        assert key not in runtime_environment({'managed_replacement':True},service)
        with patch(__name__+'.media_mounts',return_value=[]):
            base={'services':{service:{'image':'old','environment':{'SECRET':'fixture'},'volumes':[]}}}
            after=copy.deepcopy(base);after['services'][service].update(image=ref,pull_policy='never');after['services'][service]['environment'].update(env)
            check_media_overlay(base,after,service,ref,policy)
            bad=copy.deepcopy(after);bad['services'][service]['environment']['SECRET']='changed';reject(lambda:check_media_overlay(base,bad,service,ref,policy))
            svc={'service':service,'name':'zoebuild-web-'+service+'-1','candidate_image':ref,'overlays':{'candidate':media_overlay(service,ref,policy)}}
            plan={'release':{'runtime_policy':policy}}
            assert ops.has_media(svc,'candidate',plan)
            ops.verify_runtime_env({'Config':{'Env':[k+'='+v for k,v in env.items()]}},svc,'candidate',plan)
            if env:reject(lambda:ops.verify_runtime_env({'Config':{'Env':[]}},svc,'candidate',plan))
    settings={'image':'ghcr.io/jhector1/zoeskoul-web@sha256:'+'e'*64,'catalog_revision':'c'*64,'credit_product_id':'prod_fixture123'}
    combined={'ingress_signer_image':'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'f'*64,'shared_web':settings}
    assert runtime_policy(combined)==combined and runtime_environment(combined,'zoebuild')=={} and runtime_environment(combined,'zoebuild-generation-worker')=={}
    for bad in ({'shared_web':settings},dict(combined,shared_web={**settings,'funding_mode':'live'}),dict(combined,shared_web={**settings,'image':settings['image'].replace('@sha256:',':')}),dict(combined,shared_web={**settings,'catalog_revision':'bad'}),dict(combined,shared_web={**settings,'credit_product_id':'sk_live_secret'})):reject(lambda:runtime_policy(bad))
    live=dict(settings,credit_funding={'mode':'live','topup_revision_id':'12345678-1234-4123-8123-123456789abc'})
    assert runtime_policy(dict(combined,shared_web=live))['shared_web']==live
    assert shared_web_environment(live)['ZOEBUILD_AI_CREDIT_FUNDING_MODE']=='live'
    assert shared_web_environment(settings)['ZOEBUILD_AI_CREDIT_FUNDING_MODE']=='off'
    enabled=dict(live,capability_availability=True)
    assert runtime_policy(dict(combined,shared_web=enabled))['shared_web']==enabled
    assert shared_web_environment(enabled)['ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED']=='1'
    assert 'ZOEBUILD_CAPABILITY_AVAILABILITY_WRITE_ENABLED' not in shared_web_environment(settings)
    for bad in (None,False,1,'1'):reject(lambda:shared_web_policy(dict(settings,capability_availability=bad)))
    for bad in (None,{}, {'mode':'off','topup_revision_id':live['credit_funding']['topup_revision_id']},{'mode':'live','topup_revision_id':'bad'},{**live['credit_funding'],'approval':True}):reject(lambda:shared_web_policy(dict(settings,credit_funding=bad)))
    old={'services':{'web':{'image':'old','environment':{'STRIPE_WEBHOOK_SECRET':'fixture'},'volumes':[secret_mount('/other','/other')]},'redis':{'image':'retained'}}}
    candidate=copy.deepcopy(old);delta=shared_web_overlay(settings)['services']['web'];candidate['services']['web'].update(image=delta['image'],pull_policy='never',volumes=old['services']['web']['volumes']+delta['volumes'],environment={**old['services']['web']['environment'],**delta['environment']})
    check_shared_web_overlay(old,candidate,settings)
    for mutate in (lambda x:x['services']['redis'].update(image='other'),lambda x:x['services']['web']['environment'].update(STRIPE_WEBHOOK_SECRET='other'),lambda x:x['services']['web']['environment'].update(ZOEBUILD_AI_CREDIT_FUNDING_MODE='live'),lambda x:x['services']['web']['volumes'][-1].update(read_only=False),lambda x:x['services']['web']['volumes'].append(secret_mount('/private','/run'))):
        bad=copy.deepcopy(candidate);mutate(bad);reject(lambda:check_shared_web_overlay(old,bad,settings))
    row={'Config':{'Env':[k+'='+v for k,v in shared_web_environment(settings).items()]},'Mounts':[{'Type':'bind','Destination':SHARED_WEB_TARGET,'Source':str(SHARED_WEB_HOST),'RW':False}]}
    verify_shared_web_runtime(row,settings)
    for mutate in (lambda r:r['Config']['Env'].append('ZOEBUILD_AI_CREDIT_FUNDING_MODE=live'),lambda r:r['Mounts'][0].update(RW=True),lambda r:r['Mounts'][0].update(Source='/var/lib/zoebuild-deploy/runs')):
        bad=copy.deepcopy(row);mutate(bad);reject(lambda:verify_shared_web_runtime(bad,settings))
    # Existing paired renewal may retain the already-enrolled signer without
    # falsely relabeling its immutable image as the new application revision.
    from types import SimpleNamespace as NS
    names=['controller/'+x for x in ('production_gateway.py','production_hosted_control.py','production_route_grants.py','publication_http.py')]+['controller/fixture'+str(i)+'.py' for i in range(10)]
    predecessor={n:'a'*64 for n in names};candidate={n:('b'*64 if i<4 else 'a'*64) for i,n in enumerate(names)}
    renewal={'bundle_sha256':'c'*64,'compose_sha256':'d'*64,'compatibility':{'schema':1,'predecessor':predecessor,'candidate':candidate,'canonical_transition':'passed','old_controller_revocation_required':True,'paired_domains_require_gateway_upgrade':True},'retained_gateway_sha256':RECOVERED_GATEWAY_SHA256,'paired_domains':True}
    signer=combined['ingress_signer_image'];retention={'retained_ingress_signer_image':signer,'custom_domains':True,'hosted_renewal':renewal}
    assert runtime_policy(retention)==retention and ingress_ref(retention) is None and retained_ingress_ref(retention)==signer
    assert INGRESS_NAME not in app.planned_names(__import__(__name__),{'runtime_policy':retention},'web')
    assert runtime_environment(retention,'zoebuild-generation-worker')['ZOEBUILD_HOSTED_RENEWAL_COORDINATED']=='1'
    for bad in ({'retained_ingress_signer_image':signer},dict(retention,ingress_signer_image=signer),dict(retention,shared_web=settings),dict(retention,custom_domains=False),dict(retention,retained_ingress_signer_image=signer.split('@')[0]+':latest')):reject(lambda:runtime_policy(bad))
    refresh={**retention,'custom_domains':False,'hosted_renewal':{k:v for k,v in renewal.items() if k!='paired_domains'}|{'refresh_service':True}}
    assert runtime_policy(refresh)==refresh and retained_ingress_ref(refresh)==signer
    paired_refresh={**retention,'hosted_renewal':{**renewal,'refresh_service':True}}
    assert runtime_policy(paired_refresh)==paired_refresh and retained_ingress_ref(paired_refresh)==signer
    pages={**paired_refresh,'cloudflare_preview_signer':True,'cloudflare_pages_worker':True,'cloudflare_pages_preview':{'account_id':'2fc9ab68e709b1df1979a185b8f49040','max_projects':90}}
    assert runtime_policy(pages)==pages
    expected_pages={'ZOEBUILD_PREVIEW_ORIGIN_PROVIDER':'cloudflare-pages','ZOEBUILD_APPLICATION_PREVIEW_ORIGIN':'https://pages.dev','ZOEBUILD_PAGES_ACCOUNT_ID':'2fc9ab68e709b1df1979a185b8f49040','ZOEBUILD_PAGES_MAX_PROJECTS':'90'}
    for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority'):
        env=runtime_environment(pages,service)
        assert all(env[k]==v for k,v in expected_pages.items())
        assert not any(k.endswith('TOKEN') or k.endswith('SECRET') for k in env)
    assert runtime_environment(pages,'runner')=={} and runtime_environment(pages,'zoebuild-ingress-signer')=={}
    pages_runner={**pages,'cloudflare_pages_runner':True}
    expected_runner={'ZOEBUILD_APPLICATION_PREVIEW_DOMAIN':'pages.dev'}
    assert runtime_environment(pages_runner,'runner')==expected_runner
    assert runtime_environment(pages_runner,'zoebuild')==runtime_environment(pages,'zoebuild')
    reject(lambda:runtime_policy({'cloudflare_pages_runner':True}))
    reject(lambda:runtime_policy({**pages,'cloudflare_pages_runner':False}))
    verify_preview_runner_live({'Config':{'Env':['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN=pages.dev']}},pages_runner)
    for env in ([],['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN=fly.dev'],['ZOEBUILD_APPLICATION_PREVIEW_DOMAIN=pages.dev']*2):
        reject(lambda:verify_preview_runner_live({'Config':{'Env':env}},pages_runner))
    for bad in ({**pages,'cloudflare_pages_worker':False},{**pages,'cloudflare_pages_preview':{**pages['cloudflare_pages_preview'],'max_projects':101}},{**pages,'cloudflare_pages_preview':{**pages['cloudflare_pages_preview'],'account_id':'0'*32}},{**{k:v for k,v in pages.items() if k!='retained_ingress_signer_image'},'ingress_signer_image':signer}):
        reject(lambda:runtime_policy(bad))
    assert runtime_environment(paired_refresh,'zoebuild')['ZOEBUILD_CUSTOM_DOMAINS_ENABLED']=='1' and 'ZOEBUILD_HOSTED_BRANDING_ENABLED' not in runtime_environment(paired_refresh,'zoebuild')
    import renewal_coordinator as coordinator
    pins={k:v for k,v in renewal.items() if k not in ('paired_domains','retained_gateway_sha256')}
    previous={**combined,'custom_domains':False,'hosted_renewal':{**pins,'retained_gateway_sha256':RECOVERED_GATEWAY_SHA256}}
    reviewed=coordinator.refresh_runtime_policy(previous,pins,True,True,budget)
    assert reviewed['retained_ingress_signer_image']==signer and 'shared_web' not in reviewed and 'ingress_signer_image' not in reviewed and reviewed['preview_budget']==budget['preview_budget'] and reviewed['hosted_renewal']['refresh_service'] is True
    assert 'shared_web' in previous and 'ingress_signer_image' in previous and 'refresh_service' not in previous['hosted_renewal']
    assert coordinator.refresh_runtime_policy(retention,pins)==paired_refresh
    redirect_pins={**candidate,**{names[i]:'e'*64 for i in (0,2,3)}}
    redirect_retention={**retention,'hosted_renewal':{**renewal,'retained_redirect_controller_pins':redirect_pins}}
    refreshed=coordinator.refresh_runtime_policy(redirect_retention,pins)
    assert refreshed['hosted_renewal']=={**redirect_retention['hosted_renewal'],'refresh_service':True}
    assert reviewed_policy_size(refreshed,8192)==refreshed
    reject(lambda:reviewed_policy_size(paired_refresh,4097))
    reject(lambda:reviewed_policy_size(refreshed,REDIRECT_REFRESH_POLICY_BYTES+1))
    assert runtime_environment(refreshed,'zoebuild-generation-worker')['ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED']=='1'
    reject(lambda:coordinator.refresh_runtime_policy(redirect_retention,pins,billing_acl_upgrade=True))
    reject(lambda:coordinator.refresh_runtime_policy({**redirect_retention,'hosted_renewal':{**renewal,'retained_redirect_controller_pins':candidate}},pins))
    assert runtime_environment(reviewed,'zoebuild')['ZOEBUILD_HOSTED_BRANDING_ENABLED']=='0' and runtime_environment(reviewed,'zoebuild-generation-worker')['ZOEBUILD_HOSTED_BRANDING_ENABLED']=='0'
    for invoke in (lambda:coordinator.refresh_runtime_policy(previous,pins,True,False),lambda:coordinator.refresh_runtime_policy(previous,pins,False,True),lambda:coordinator.refresh_runtime_policy(previous,pins,False,False,budget),lambda:coordinator.refresh_runtime_policy(previous,{**pins,'bundle_sha256':'e'*64},True,True),lambda:coordinator.refresh_runtime_policy(previous,pins,True,True,{'preview_budget':{}})):reject(invoke)
    print('RENEWAL_REFRESH_POLICY_SELF_TEST=PASS (original bundle and compose binding, explicit retained scopes, reviewed preview budget, branding disabled; no host access)')
    for bad in (dict(refresh,custom_domains=True),dict(refresh,hosted_renewal={**refresh['hosted_renewal'],'refresh_service':False}),dict(refresh,hosted_renewal={**refresh['hosted_renewal'],'paired_domains':True}),dict(refresh,hosted_renewal={k:v for k,v in refresh['hosted_renewal'].items() if k!='retained_gateway_sha256'})):reject(lambda:runtime_policy(bad))
    image={'Id':'sha256:'+'e'*64,'RepoDigests':[signer],'Os':'linux','Architecture':'amd64','Config':{'Labels':{'org.opencontainers.image.revision':'f'*40}}}
    row={'Id':'1'*64,'Image':image['Id'],'State':{'Running':True,'StartedAt':'start','Health':{'Status':'healthy'}},'RestartCount':0,'Config':{'Env':[INGRESS_FLAG+'=1']},'Mounts':[{'Type':'bind','Source':str(INGRESS_HOST),'Destination':INGRESS_TARGET,'RW':False}]}
    c=NS(D=[],inspect=lambda *args:image)
    with patch(__name__+'.ingress_probe',return_value={'status':'open','uncertain':False}) as probe:
        verify_retained_ingress(c,retention,row);probe.assert_called_once()
        for bad in (dict(row,Image='other'),dict(row,State={**row['State'],'Running':False}),dict(row,Mounts=[])):reject(lambda:verify_retained_ingress(c,retention,bad))
        probe.return_value={'status':'closed','uncertain':False};reject(lambda:verify_retained_ingress(c,retention,row))
        probe.return_value={'status':'open','uncertain':True};reject(lambda:verify_retained_ingress(c,retention,row))
        image['RepoDigests']=[];reject(lambda:verify_retained_ingress(c,retention,row))
    print('RETAINED_INGRESS_POLICY_SELF_TEST=PASS (exact image identity, enrolled healthy open gate, no replacement selection, unsafe combinations denied; mocked hosts)')
    print('SHARED_WEB_RUNTIME_POLICY_SELF_TEST=PASS (exact scope, off default, explicit reviewed live mode, overlay, preserved secrets; no host access)')
    print('RUNTIME_POLICY_SELF_TEST=PASS (scope, reviewed overlay, retained secret, live environment verification; mocked host operations)')


def pages_worker_mount_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace as NS
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError,ValueError):return
        raise AssertionError('PAGES_WORKER_EXPECTED_REJECTION')
    ref='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'b'*64
    policy={'ingress_signer_image':ref,'cloudflare_preview_signer':True,'cloudflare_pages_worker':True}
    assert runtime_policy(policy)==policy
    reject(lambda:runtime_policy({'cloudflare_pages_worker':True}))
    reject(lambda:runtime_policy({**policy,'cloudflare_pages_worker':False}))
    assert all(runtime_environment(policy,service)=={} for service in ('zoebuild','zoebuild-generation-worker','zoebuild-private-authority','runner'))
    def live(service,mounts):
        return {'Config':{'Labels':{'com.docker.compose.service':service}},'Mounts':[{'Type':'bind','Source':v['source'],'Destination':v['target'],'RW':False} for v in mounts]}
    with patch(__name__+'.pages_worker_host_ready') as ready,patch('os.path.lexists',return_value=False):
        assert pages_worker_mounts('zoebuild-generation-worker')==[]
        assert not ready.called
        for service in ('zoebuild','zoebuild-private-authority','runner'):
            assert pages_worker_mounts(service,policy)==[]
        expected=[secret_mount(PREVIEW_EDGE_HOST,PREVIEW_EDGE_TARGET),secret_mount(PAGES_TOKEN_HOST,PAGES_TOKEN_TARGET)]
        assert pages_worker_mounts(PAGES_WORKER_SERVICE,policy)==expected
        worker=live(PAGES_WORKER_SERVICE,media_mounts(PAGES_WORKER_SERVICE,policy))
        verify_media_mount(worker,policy)
        reject(lambda:verify_media_mount(worker))
        for field,value in (('RW',True),('Source','/tmp/wrong')):
            bad=copy.deepcopy(worker);bad['Mounts'][0][field]=value;reject(lambda:verify_media_mount(bad,policy))
        bad=copy.deepcopy(worker);bad['Mounts'].pop(0);reject(lambda:verify_media_mount(bad,policy))
        reject(lambda:verify_media_mount(live('zoebuild',[media_mount(),*expected]),policy))
        bad=copy.deepcopy(worker);bad['Config']['Env']=['ZOEBUILD_PAGES_API_TOKEN=fixture'];reject(lambda:verify_media_mount(bad,policy))
        b={'services':{PAGES_WORKER_SERVICE:{'image':'old','environment':{'ZOEBUILD_PREVIEW_ORIGIN_PROVIDER':'fly'}}}}
        actual=copy.deepcopy(b);actual['services'][PAGES_WORKER_SERVICE].update(image='new',pull_policy='never',volumes=media_mounts(PAGES_WORKER_SERVICE,policy))
        check_media_overlay(b,actual,PAGES_WORKER_SERVICE,'new',policy)
        assert actual['services'][PAGES_WORKER_SERVICE]['environment']['ZOEBUILD_PREVIEW_ORIGIN_PROVIDER']=='fly'
        reject(lambda:check_media_overlay(b,actual,PAGES_WORKER_SERVICE,'new'))
        with patch(__name__+'.media_host_ready'),patch('subprocess.run') as run:
            media_image_probe(NS(D=['docker']),'candidate',policy)
            assert run.call_count==3
            for call in run.call_args_list:
                cmd=call.args[0];assert cmd[cmd.index('--network')+1]=='none' and '--read-only' in cmd
            assert PREVIEW_EDGE_TARGET in str(run.call_args_list) and PAGES_TOKEN_TARGET in str(run.call_args_list)
    print('PAGES_WORKER_MOUNT_SELF_TEST=PASS (explicit policy, isolated candidate probes, worker-only mounts, no provider selection)')

def ingress_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace as NS
    def reject(fn):
        try:fn()
        except (RuntimeError,OSError,ValueError):return
        raise AssertionError('INGRESS_EXPECTED_REJECTION')
    ref='ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'b'*64
    policy={'ingress_signer_image':ref};assert runtime_policy(policy)==policy and runtime_environment(policy,'zoebuild')=={}
    reject(lambda:runtime_policy({'ingress_signer_image':ref.split('@')[0]+':latest'}))
    base={'services':{INGRESS_SERVICE:{'image':'old','environment':{'KEY':'fixture'},'volumes':[]},'other':{'image':'retained'}}}
    candidate=copy.deepcopy(base);candidate['services'][INGRESS_SERVICE].update(image=ref,pull_policy='never',environment={'KEY':'fixture',INGRESS_FLAG:'1'},volumes=[ingress_mount()]);check_ingress_overlay(base,candidate,ref)
    for mutate in (lambda x:x['services'][INGRESS_SERVICE]['volumes'][0].update(read_only=False),lambda x:x['services'][INGRESS_SERVICE]['volumes'].append(ingress_mount()),lambda x:x['services'][INGRESS_SERVICE]['volumes'].append(dict(ingress_mount(),target=INGRESS_TARGET+'/nested')),lambda x:x['services'][INGRESS_SERVICE]['environment'].update(KEY='changed'),lambda x:x['services']['other'].update(image='wrong')):
        bad=copy.deepcopy(candidate);mutate(bad);reject(lambda:check_ingress_overlay(base,bad,ref))
    row={'Id':'signer-fixture','Image':'sha256:fixture','State':{'Running':True,'StartedAt':'fixture'},'RestartCount':0,'Config':{'Env':[INGRESS_FLAG+'=1']},'Mounts':[{'Type':'bind','Source':str(INGRESS_HOST),'Destination':INGRESS_TARGET,'RW':False}]}
    assert ingress_enrollment(candidate['services'][INGRESS_SERVICE],row)
    progress_policy={**policy,'ingress_maintenance_progress':True}
    assert runtime_policy(progress_policy)==progress_policy and ingress_overlay(ref,policy)['services'][INGRESS_SERVICE]['volumes']==[ingress_mount()]
    reject(lambda:runtime_policy({'ingress_maintenance_progress':True}))
    reject(lambda:runtime_policy({**policy,'ingress_maintenance_progress':False}))
    projected=copy.deepcopy(candidate);projected['services'][INGRESS_SERVICE]['volumes'].append(shared_web_mount())
    check_ingress_overlay(base,projected,ref,progress_policy)
    reject(lambda:check_ingress_overlay(base,projected,ref,policy))
    reject(lambda:check_ingress_overlay(base,candidate,ref,progress_policy))
    assert ingress_overlay(ref,progress_policy)['services'][INGRESS_SERVICE]['volumes']==[ingress_mount(),shared_web_mount()]
    live=copy.deepcopy(row);live['Mounts'].append({'Type':'bind','Source':str(SHARED_WEB_HOST),'Destination':SHARED_WEB_TARGET,'RW':False})
    assert ingress_enrollment(projected['services'][INGRESS_SERVICE],live)
    assert verify_ingress_progress_mount(live,True)
    reject(lambda:verify_ingress_progress_mount(row,True))
    live['Mounts'][-1]['RW']=True;reject(lambda:verify_ingress_progress_mount(live,True))
    print('INGRESS_PROGRESS_MOUNT_SELF_TEST=PASS (opt-in policy and exact read-only mount)')
    edge_policy={**progress_policy,'cloudflare_preview_signer':True}
    assert runtime_policy(edge_policy)==edge_policy and runtime_environment(edge_policy,'zoebuild')=={}
    reject(lambda:runtime_policy({'cloudflare_preview_signer':True}))
    reject(lambda:runtime_policy({**policy,'cloudflare_preview_signer':False}))
    edge=copy.deepcopy(projected)
    edge['services'][INGRESS_SERVICE]['environment'][PREVIEW_EDGE_FLAG]=PREVIEW_EDGE_TARGET
    edge['services'][INGRESS_SERVICE]['volumes'].append(preview_edge_mount())
    check_ingress_overlay(base,edge,ref,edge_policy)
    reject(lambda:check_ingress_overlay(base,edge,ref,progress_policy))
    reject(lambda:check_ingress_overlay(base,projected,ref,edge_policy))
    live_edge=copy.deepcopy(row)
    live_edge['Config']['Env'].append(PREVIEW_EDGE_FLAG+'='+PREVIEW_EDGE_TARGET)
    live_edge['Mounts'].extend([{'Type':'bind','Source':str(SHARED_WEB_HOST),'Destination':SHARED_WEB_TARGET,'RW':False},
                                {'Type':'bind','Source':str(PREVIEW_EDGE_HOST),'Destination':PREVIEW_EDGE_TARGET,'RW':False}])
    assert ingress_enrollment(edge['services'][INGRESS_SERVICE],live_edge)
    assert verify_preview_edge_mount(live_edge,True)
    bad_edge=copy.deepcopy(live_edge);bad_edge['Mounts'][-1]['RW']=True
    reject(lambda:verify_preview_edge_mount(bad_edge,True))
    bad_edge=copy.deepcopy(live_edge);bad_edge['Config']['Env'].append(PREVIEW_EDGE_LEGACY[-1]+'=old')
    reject(lambda:verify_preview_edge_mount(bad_edge,True))
    # Subsequent replacement of an enrolled signer must rehearse the same transport.
    check_ingress_overlay(edge,edge,ref,edge_policy)
    reject(lambda:check_ingress_overlay(edge,edge,ref,progress_policy))
    assert media_config(canonical({'secret':'a'*64}),'cloudflare-preview')=={'secret':'a'*64}
    assert media_config(canonical({'apiToken':'Z'*40}),'cloudflare-pages-token')=={'apiToken':'Z'*40}
    reject(lambda:media_config(canonical({'apiToken':'Z'*40})+b'\n','cloudflare-pages-token'))
    reject(lambda:media_config(canonical({'apiToken':'short'}),'cloudflare-pages-token'))
    reject(lambda:media_config(canonical({'secret':'short'}),'cloudflare-preview'))
    reject(lambda:media_config(canonical({'secret':'a'*64})+b'\n','cloudflare-preview'))
    print('CLOUDFLARE_PREVIEW_SIGNER_POLICY_SELF_TEST=PASS (protected mount, opt-in, retention, conflict denials)')

    assert not ingress_enrollment(base['services'][INGRESS_SERVICE],{'Config':{'Env':[]},'Mounts':[]})
    bad=copy.deepcopy(row);bad['Mounts'][0]['RW']=True;reject(lambda:ingress_enrolled(bad))
    bad=copy.deepcopy(row);bad['Config']['Env']=[];reject(lambda:ingress_enrolled(bad))
    # Actual filesystem modes, bytes, symlink and link counts; substitute only
    # uid for portability when the developer runs the self-test unprivileged.
    with tempfile.TemporaryDirectory() as tmp:
        parent=P(tmp).resolve();parent.chmod(0o700);path=parent/'admission';events=[]
        original_lstat=P.lstat;original_fstat=os.fstat
        def root_stat(s):
            v=list(s);v[4]=0;return os.stat_result(v)
        def lstat(p,*args,**kwargs):return root_stat(original_lstat(p,*args,**kwargs))
        with patch.object(P,'lstat',lstat),patch.object(os,'fstat',lambda fd:root_stat(original_fstat(fd))):
            record=lambda name,details=None:events.append((name,details))
            reject(lambda:ingress_close(record,path));ingress_close(record,path,create=True);assert ingress_dir(path)
            marker=path/'closed';marker.chmod(0o600);reject(lambda:ingress_dir(path));marker.chmod(0o644)
            marker.write_bytes(b'broken\n');reject(lambda:ingress_dir(path));marker.write_bytes(b'closed\n')
            os.link(marker,path/'extra');reject(lambda:ingress_dir(path));(path/'extra').unlink()
            marker.unlink();marker.symlink_to(parent/'absent');reject(lambda:ingress_dir(path));marker.unlink();ingress_close(record,path)
            c=NS(D=['docker'],inspect=lambda *args:row);identity=ingress_identity(row)
            def response(*args,**kwargs):
                closed=ingress_dir(path);return json.dumps({'status':'closed' if closed else 'open','inFlight':0,'uncertain':False,'drained':closed})
            with patch.object(subprocess,'check_output',side_effect=response):
                assert ingress_probe(c,identity,path)['drained'];row['RestartCount']=1;reject(lambda:ingress_probe(c,identity,path));row['RestartCount']=0
                ingress_open(c,identity,lambda:None,record,path);assert not ingress_dir(path)
                ingress_close(record,path)
            with patch.object(subprocess,'check_output',return_value=json.dumps({'status':'closed','inFlight':False,'uncertain':False,'drained':True})):
                reject(lambda:ingress_probe(c,identity,path))
            with patch(__name__+'.ingress_probe',side_effect=[{'drained':True},RuntimeError('fixture failed open')]):
                reject(lambda:ingress_open(c,identity,lambda:None,record,path));assert ingress_dir(path)
            def uncertain_response(*args,**kwargs):
                closed=ingress_dir(path);return json.dumps({'status':'closed' if closed else 'open','inFlight':1,'uncertain':True,'drained':False})
            with patch.object(subprocess,'check_output',side_effect=uncertain_response):
                ingress_abort_retirement(c,identity,lambda:None,record,path);assert not ingress_dir(path) and ingress_probe(c,identity,path)['uncertain']
                ingress_close(record,path)
            with patch(__name__+'.ingress_probe',side_effect=[{'status':'closed','uncertain':True},RuntimeError('fixture failed abort reopen')]):
                reject(lambda:ingress_abort_retirement(c,identity,lambda:None,record,path));assert ingress_dir(path)
            with patch(__name__+'.ingress_probe',return_value={'status':'closed','inFlight':1,'uncertain':True,'drained':False}):reject(lambda:ingress_drain(c,identity,record,0))
            with patch(__name__+'.ingress_probe',return_value={'status':'closed','inFlight':1,'uncertain':False,'drained':False}):reject(lambda:ingress_drain(c,identity,record,0))
    print('INGRESS_ENROLLMENT_SELF_TEST=PASS (reviewed image and overlay, marker tampering, process drift, bounded drain and failed reopen; local filesystem, mocked Docker)')


def ingress_status_selftest():
    from unittest.mock import patch
    from types import SimpleNamespace
    row={'Name':'/'+INGRESS_NAME,'Id':'a'*64,'Image':'sha256:'+'b'*64,'RestartCount':0,'State':{'Running':True,'StartedAt':'fixture'},'Config':{'Labels':{'com.docker.compose.project':'zoebuild-web','com.docker.compose.service':INGRESS_SERVICE},'Env':[INGRESS_FLAG+'=1','SECRET=not-for-output']},'Mounts':[{'Destination':INGRESS_TARGET,'Type':'bind','Source':str(INGRESS_HOST),'RW':False}]}
    c=SimpleNamespace(D=['docker'],inspect=lambda *args:row)
    for status,uncertain,inflight,ready in [('open',False,3,True),('open',True,0,False),('closed',False,0,False),('closed',True,1,False)]:
        v={'status':status,'uncertain':uncertain,'inFlight':inflight,'drained':status=='closed' and not uncertain and inflight==0}
        with patch(__name__+'.ingress_probe',return_value=v) as probe:
            result=ingress_status_snapshot(c)
            assert result['admission']==v and result['prepare_gate_ready'] is ready and 'not-for-output' not in json.dumps(result)
            probe.assert_called_once_with(c,ingress_identity(row))
    with patch(__name__+'.ingress_probe',side_effect=RuntimeError('INGRESS_PROCESS_DRIFT')):
        try:ingress_status_snapshot(c)
        except RuntimeError as e:assert str(e)=='INGRESS_PROCESS_DRIFT'
        else:raise AssertionError('INGRESS_DRIFT_NOT_REJECTED')
    row['Config']['Env']=[];row['Mounts']=[]
    with patch(__name__+'.ingress_probe') as probe:
        result=ingress_status_snapshot(c);assert not result['enrolled'] and not result['prepare_gate_ready'] and result['admission'] is None;probe.assert_not_called()
    row['Config']['Labels']['com.docker.compose.project']='wrong'
    try:ingress_status_snapshot(c)
    except RuntimeError as e:assert str(e)=='INGRESS_STATUS_SERVICE_SCOPE'
    else:raise AssertionError('INGRESS_SCOPE_NOT_REJECTED')
    table='header\n 0: 00000000:1F9A 00000000:0000 0A 0 0 0 0 0 11\n 1: 0100007F:8888 0200007F:0BBC 01 0 0 0 0 0 12\n 2: 0100007F:1F9A 0200007F:8888 08 0 0 0 0 0 13\n 3: 0100007F:9999 0200007F:0BBC 01 0 0 0 0 0 99\n'
    summary=ingress_tcp_summary([table,table],{'11','12','13'})
    assert summary=={'upstream_3004':{'established':1},'ingress_8090':{'listen':1,'close_wait':1},'other':{}}
    assert '0100007F' not in json.dumps(summary)
    row['Config']['Labels']['com.docker.compose.project']='zoebuild-web';row['Config']['Env']=[INGRESS_FLAG+'=1'];row['Mounts']=[{'Destination':INGRESS_TARGET,'Type':'bind','Source':str(INGRESS_HOST),'RW':False}];row['State']['Pid']=123
    with tempfile.TemporaryDirectory() as tmp:
        base=P(tmp)/'123';(base/'fd').mkdir(parents=True);(base/'net').mkdir()
        (base/'cmdline').write_bytes(b'node\0/app/server.mjs\0')
        (base/'fd'/'1').symlink_to('socket:[12]');(base/'fd'/'2').symlink_to('pipe:[99]')
        (base/'net'/'tcp').write_text(table);(base/'net'/'tcp6').write_text('header\n')
        sample=ingress_socket_sample(c,ingress_identity(row),P(tmp))
        assert sample=={'socket_counts':{'upstream_3004':{'established':1},'ingress_8090':{},'other':{}},'fd_set_stable':True}
        with patch(__name__+'.ingress_probe',return_value={'status':'open','inFlight':1,'uncertain':True,'drained':False}),patch(__name__+'.ingress_socket_sample',return_value=sample),patch('time.sleep'):
            r=ingress_transport_diagnostics(c,{'container_id':row['Id'],'image_id':row['Image'],'restart_count':0})
            assert len(r['samples'])==3 and r['retirement_authorized'] is False and r['historical_outcome']=='unknown'
    counters={'schema':1,'completed':7,'notDispatched':1,
        'ambiguous':{k:{r:0 for r in INGRESS_COUNTER_REASONS} for k in INGRESS_COUNTER_SCOPES}}
    counters['ambiguous']['build']['upstream-timeout']=2
    result={'container_id':row['Id'],'image_id':row['Image'],'restart_count':0}
    with patch('subprocess.check_output',return_value=json.dumps(counters)) as execute:
        result2=ingress_request_counters(c,result)
        assert result2['counters']==counters and result2['process_local'] is True and result2['retirement_authorized'] is False
        assert execute.call_args.args[0]==['docker','exec',row['Id'],'node','-e',INGRESS_COUNTER_PROBE]
        assert 'not-for-output' not in json.dumps(result2)
    for mutate in (lambda v:v.update(schema=0),lambda v:v.update(completed=True),
            lambda v:v.update(notDispatched=-1),lambda v:v.update(extra='secret'),
            lambda v:v['ambiguous']['build'].update(rawUrl='secret'),
            lambda v:v['ambiguous']['build'].update(unknown=9007199254740992),
            lambda v:v['ambiguous'].pop('auth')):
        bad=copy.deepcopy(counters);mutate(bad)
        with patch('subprocess.check_output',return_value=json.dumps(bad)):
            try:ingress_request_counters(c,result)
            except RuntimeError:pass
            else:raise AssertionError('INGRESS_COUNTER_BAD_SCHEMA_ACCEPTED')
    drift=copy.deepcopy(row);drift['State']['StartedAt']='changed'
    with patch.object(c,'inspect',side_effect=[row,drift]),patch('subprocess.check_output',return_value=json.dumps(counters)):
        try:ingress_request_counters(c,result)
        except RuntimeError as e:assert str(e)=='INGRESS_COUNTER_PROCESS_DRIFT'
        else:raise AssertionError('INGRESS_COUNTER_PROCESS_DRIFT_ACCEPTED')
    print('INGRESS_REQUEST_COUNTERS_SELF_TEST=PASS (exact schema, redaction, identity drift, read-only probe)')
    print('INGRESS_TRANSPORT_DIAGNOSTICS_SELF_TEST=PASS (owned socket counts, state classification, redaction, three samples; no host access)')
    print('INGRESS_STATUS_SELF_TEST=PASS (open, closed, uncertainty, legacy, drift, scope and redaction; mocked Docker)')


def selftest():
    runtime_policy_selftest()
    ingress_selftest()
    pages_worker_mount_selftest()
    ingress_status_selftest()
    def reject(f):
        try:f()
        except RuntimeError:return
        raise AssertionError('EXPECTED_REJECTION')
    r={'services':{'a':{'image':'old','environment':{'SECRET':'not-for-output'}},'b':{'image':'keep'}}};a=copy.deepcopy(r);a['services']['a'].update(image='new',pull_policy='never');check_overlay(r,a,'a','new')
    for edit in (lambda x:x['services']['a']['environment'].update(SECRET='bad'),lambda x:x['services']['b'].update(image='wrong'),lambda x:x['services']['a'].update(pull_policy='always')):
        bad=copy.deepcopy(a);edit(bad);reject(lambda:check_overlay(r,bad,'a','new'))
    exp={'a':'a'*64,'b':'b'*64};row={'name':'a','sha':'a'*64,'state':'applied'};need(ledger_compare(exp,[row],['b'])['applied']==1,'LEDGER_TEST')
    for rows in ([dict(row,sha='b'*64)],[row,row],[dict(row,state='unfinished')],[dict(row,state='rolled_back')],[dict(row,name='foreign')]):reject(lambda:ledger_compare(exp,rows,['b']))
    state={'role':'web','run_id':'x','release':'y','status':'prepared','current':'activation-not-authorized','phases':{n:{'status':'passed','evidence':'p'} for n in WEB_PHASES}};check_state(state,'web','x','y');reject(lambda:check_state(dict(state,status='running'),'web','x','y'));reject(lambda:check_state(state,'infra','x','y'))
    spec={'schema':1,'release':'y','migration_count':2,'migration_manifest_sha256':'a'*64,'pending_platform_migrations':['20260101000000_test']};validate_spec(spec,'y');reject(lambda:validate_spec(dict(spec,release='wrong'),'y'));reject(lambda:validate_spec(dict(spec,pending_platform_migrations=['bad']),'y'))
    media_selftest()
    database_browser_enrollment_selftest()
    print('ACTIVATION_PLAN_SELF_TEST=PASS (overlay, ledger, prepared-state guards; no host access)')
if __name__=='__main__':
    try:host(*sys.argv[1:])
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('ACTIVATION_PLAN_BLOCKED='+ (str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)
