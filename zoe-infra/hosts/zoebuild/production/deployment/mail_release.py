"""ZoeMail web-host controller. Existing fixed-roster upgrades use canonical admission."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import tempfile
import time
import tomllib

ROOT = Path(__file__).resolve().parents[5]
WEB = ROOT/'zoe-infra/hosts/web'
SQL = ROOT/'packages/platform-server/scripts/zoemail'
PRIVATE = Path('/etc/zoemail')
SCANNER_OWNER, SCANNER_GROUP = 0, 1000
LANES = ('sync','archive','inventory','projection','dns','transactional','marketing')
CAPABILITIES = {'mailbox','forms','marketing','studio','ai','campaigns','send','test','delivery','projection','workspace'}
ID = r'[A-Za-z0-9_-]{1,128}'
HOST = r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}'
MAIL = 'mail.zoeskoul.com'
WORKSPACE_PROFILE = 'first-workspace-v1'
WORKSPACE_LANES = ('zoemail','clamd','zoemail-archive','listmonk','zoemail-projection')
WORKSPACE_DISABLED = ('SEND_ENABLED','TEST_SEND_ENABLED','DELIVERY_ENABLED','RECEIPTS_ENABLED',
                      'CAMPAIGNS_ENABLED','AI_ENABLED','FORMS_ENABLED','DNS_READ','MAILBOX_ENABLED',
                      'SYNC_ENABLED','PUBLICATION')


def workspace_profile(t):
    require(t.get('deploymentProfile') == WORKSPACE_PROFILE and not t['suspended'] and
            set(t['features']) == {'workspace','marketing','projection'} and not t['sites'] and
            len(t['projects']) == 1, 'MAIL_FIRST_WORKSPACE_SCOPE')


def workspace_spec(spec,t):
    # Shared with original first enrollment. Marketing entitlement alone does
    # not authorize DNS or delivery workers in this workspace-only cohort.
    workspace_profile({"deploymentProfile":WORKSPACE_PROFILE,**t})
    require(set(WORKSPACE_LANES) <= set(spec['services']), 'FIRST_SERVICES')
    spec['services']={n:s for n,s in spec['services'].items() if n in WORKSPACE_LANES}
    for n,s in spec['services'].items():
        if n.startswith('zoemail'):
            env=s['environment']
            for flag in WORKSPACE_DISABLED:env['ZOEMAIL_'+flag]='0'
            require(env['ZOEMAIL_LANE']=={'zoemail':'','zoemail-archive':'archive',
                    'zoemail-projection':'projection'}[n], 'NO_DISPATCH')
    networks={k for s in spec['services'].values() for k in s.get('networks',{})}
    spec['networks']={k:v for k,v in spec['networks'].items() if k in networks}
    return spec

def require(ok,reason):
    if not ok:
        raise RuntimeError(reason)

def route(tenant):
    return hashlib.sha256(tenant['business'].encode()).hexdigest()[:32]

def validate(m, *, allow_workspace=False):
    require(set(m)=={'source','rollbackSource','mail','previous','clamd','listmonk','cluster','tenants'},'MAIL_FIELDS')
    for k in ('source','rollbackSource','mail','previous','clamd','listmonk'):
        require(re.fullmatch('[0-9a-f]{40}' if k.endswith(('source','Source')) else '[0-9a-f]{64}',m[k]),'MAIL_PIN')
    require(m['mail']!=m['previous'] and re.fullmatch('[1-9][0-9]{15,19}',m['cluster']),'MAIL_RELEASE')
    require(isinstance(m['tenants'],list) and 1<=len(m['tenants'])<=128,'TENANT_COUNT')
    routes,projects,hosts,sources=set(),set(),set(),set()
    for t in m['tenants']:
        fields={'business','owner','projects','sources','features','sites','suspended'}
        require(set(t)==fields or (allow_workspace and set(t)==fields|{'deploymentProfile'}),'TENANT_FIELDS')
        require(type(t['suspended']) is bool and all(isinstance(t[k],list) for k in ('projects','features','sources')),'TENANT_TYPE')
        require(1<=len(t['projects'])<=512 and all(re.fullmatch(ID,x) for x in [t['business'],t['owner'],*t['projects']]),'TENANT_SCOPE')
        require(route(t) not in routes,'TENANT_COLLISION')
        routes.add(route(t))
        for project in t['projects']:
            require(project not in projects,'PROJECT_COLLISION')
            projects.add(project)
        require(len(t['sources'])<=256,'SOURCE_LIMIT')
        for source in t['sources']:
            require(re.fullmatch('[A-Za-z0-9_:./-]{1,160}',source) and source not in sources,'PAYMENTS_SOURCE')
            sources.add(source)
        f=set(t['features'])
        require(f<=CAPABILITIES and len(f)==len(t['features']),'CAPABILITY')
        for feature,deps in [('campaigns',{'marketing','delivery','studio'}),('test',{'delivery','studio'}),
                             ('ai',{'studio'}),('send',{'mailbox'}),('forms',{'mailbox'}),('projection',{'marketing'})]:
            require(feature not in f or deps<=f,'CAPABILITY_DEPENDENCY')
        require(isinstance(t['sites'],dict) and len(t['sites'])<=512,'SITE_LIMIT')
        for host,project in t['sites'].items():
            require('forms' in f and project in t['projects'] and host not in hosts and len(host)<=253 and
                    re.fullmatch(HOST,host) and not (host=='zoeskoul.com' or host.endswith('.zoeskoul.com')),'SITE_SCOPE')
            hosts.add(host)
        if 'deploymentProfile' in t:workspace_profile(t)

def compose(m,t,binary,rollback=False):
    key=route(t)
    private=PRIVATE/key
    project='zoemail-'+key
    with tempfile.TemporaryDirectory() as tmp:
        env=dict(PATH=os.environ['PATH'],HOME=tmp,MAIL_PRIVATE_DIR=str(private),MAIL_SOCKET_DIR='/run/zoemail/'+key,
                 MAIL_SIGNATURES='/var/lib/zoemail/signatures',MAIL_SCANNER_CONFIG='/etc/zoemail/clamd.conf',
                 MAIL_IMAGE_SHA256=m['previous' if rollback else 'mail'],LISTMONK_SHA256=m['listmonk'],CLAMD_SHA256=m['clamd'])
        args=binary+['--env-file','/dev/null','-p',project,'-f',str(WEB/'docker-compose.zoemail-candidate.yml'),
                     '--profile','*','config','--format','json']
        spec=json.loads(subprocess.check_output(args,env=env,timeout=30))
    services=spec['services']
    require(set(services)=={'zoemail','clamd','listmonk',*('zoemail-'+lane for lane in LANES)},'LANE_DRIFT')
    f=set() if t['suspended'] else set(t['features'])
    spec['networks']['mail_egress']={}
    for name in spec['networks']:
        spec['networks'][name]={'external':True,'name':project+'-'+name}
    for name,s in services.items():
        s.pop('profiles',None)
        require('ports' not in s and not s.get('privileged') and '@sha256:' in s['image'],'UNSAFE_SERVICE')
        s['restart']='unless-stopped'
        if not name.startswith('zoemail'):
            continue
        lane=s['environment'].get('ZOEMAIL_LANE','web')
        web=lane=='web'
        if lane=='inventory':
            s['profiles']=['audit']
            s['restart']='no'
        if lane in ('sync','web','archive','inventory','dns'):
            s['networks']['mail_egress']=None
        if web:
            s['networks']['mail_ingress']={'aliases':[project]}
            s['environment']['ZOEMAIL_SITE_BINDINGS']=json.dumps([
                dict(host=h,projectId=p,owner=t['owner']) for h,p in sorted(t['sites'].items())] if 'forms' in f else [])
            s['healthcheck']['test']=['CMD','node','-e',
                "require('http').get('http://127.0.0.1:3006/api/health',{headers:{host:'mail.zoeskoul.com',"+
                "'x-forwarded-host':'mail.zoeskoul.com','x-forwarded-port':'443','x-forwarded-proto':'https','x-zoemail-route':'"+
                key+"'}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
        if lane not in ('inventory','web'):
            s['healthcheck']=dict(test=['CMD','node','-e',
                "const fs=require('node:fs'),file='/tmp/mail-worker';"+
                "if(fs.readFileSync(file,'utf8')!=='"+key+":"+lane+"'||Date.now()-fs.statSync(file).mtimeMs>180000)process.exit(1)"],
                interval='30s',timeout='5s',start_period='30s',retries=3)
        if lane=='projection':
            s['volumes'].append(dict(type='bind',source=str(private/'listmonk.env'),target='/run/private/listmonk.env',
                                     read_only=True,bind={'create_host_path':False}))
            s['command'].insert(2,'--env-file=/run/private/listmonk.env')
        flags=dict(PRODUCTION_ENABLED=True,RETENTION_ONLY=t['suspended'],WORKER_ENABLED=not web and not t['suspended'],
                   PUBLICATION=lane in ('web','marketing','projection','transactional'),RECEIPTS_ENABLED=web or lane in ('transactional','marketing'),
                   MAILBOX_ENABLED='mailbox' in f and (web or lane=='sync'),SYNC_ENABLED='mailbox' in f and lane=='sync',
                   WORKSPACE_ENABLED=web and 'workspace' in f,FORMS_ENABLED=web and 'forms' in f,
                   PRODUCTION_STUDIO=web and 'studio' in f,AI_ENABLED=web and 'ai' in f,
                   MARKETING_ENABLED='marketing' in f,CAMPAIGNS_ENABLED='campaigns' in f,
                   SEND_ENABLED=web and 'send' in f,TEST_SEND_ENABLED=web and 'test' in f,
                   PROJECTION_ENABLED='projection' in f and lane=='projection',DNS_READ='marketing' in f and lane=='dns',
                   R2_ARCHIVE=True,DELIVERY_ARCHIVE=True,SENT_ARCHIVE=True,
                   DELIVERY_ENABLED='delivery' in f and lane in ('web','transactional','marketing'))
        s['environment'].update({'ZOEMAIL_'+k:str(int(v)) for k,v in flags.items()})
        s['environment'].update(ZOEMAIL_BUSINESS=t['business'],ZOEMAIL_RUNTIME_LOGIN='zoe_mail_tenant_'+key,
                                ZOEMAIL_DB_SYSTEM_ID=m['cluster'],ZOEMAIL_LANE='' if web else lane)
    return workspace_spec(spec,t) if 'deploymentProfile' in t else spec

# Plan-only candidate: keep the existing activation/rollback controller on
# its reviewed local mode until the storage network and rollback are accepted.
STORAGE_LANES = {'zoemail','zoemail-archive','zoemail-sync','zoemail-projection',
                 'zoemail-transactional','zoemail-marketing','zoemail-inventory'}
STORAGE_CREDENTIAL = '/home/node/.zoeskoul/secrets/zoemail-r2.json'

def storage_namespace(value):
    require(isinstance(value,str) and re.fullmatch(r'[a-f0-9]{32}/zoemail-r2(?:-[a-z0-9]+)*',value),
            'MAIL_STORAGE_NAMESPACE')
    return value

def storage_network(t):
    return 'zoemail-'+route(t)+'-mail_storage'

def remote_storage_plan(spec,t,namespace):
    namespace=storage_namespace(namespace)
    require(spec.get('name')=='zoemail-'+route(t),'MAIL_STORAGE_PROJECT')
    require('mail_storage' not in spec['networks'],'MAIL_STORAGE_NETWORK_DRIFT')
    lanes={'zoemail','clamd','listmonk',*('zoemail-'+lane for lane in LANES)}
    if 'deploymentProfile' in t:
        workspace_profile(t)
        lanes=set(WORKSPACE_LANES)
    require(set(spec['services'])==lanes,'LANE_DRIFT')
    spec['networks']['mail_storage']={'external':True,'name':storage_network(t)}
    for name,s in spec['services'].items():
        if not name.startswith('zoemail'):
            continue
        env=s['environment']
        require(env.get('ZOEMAIL_RUNTIME_LOGIN')=='zoe_mail_tenant_'+route(t),'MAIL_STORAGE_LOGIN')
        require(not any(k in env for k in ('ZOEMAIL_STORAGE_MODE','ZOEMAIL_STORAGE_NAMESPACE','ZOESTORAGE_INTERNAL_URL')),
                'MAIL_STORAGE_ENV_DRIFT')
        mounts=s.get('volumes',[])
        credentials=[v for v in mounts if v.get('target')==STORAGE_CREDENTIAL]
        require(len(credentials)==int(name in {'zoemail','zoemail-archive','zoemail-inventory','zoemail-sync'}),
                'MAIL_STORAGE_MOUNT_DRIFT')
        s['volumes']=[v for v in mounts if v.get('target')!=STORAGE_CREDENTIAL]
        env.update(ZOEMAIL_STORAGE_MODE='remote',ZOEMAIL_STORAGE_NAMESPACE=namespace,
                   ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078')
        if name in STORAGE_LANES:
            require('mail_storage' not in s['networks'],'MAIL_STORAGE_NETWORK_DRIFT')
            s['networks']['mail_storage']=None
    return spec

def storage_overlay(tenants):
    # The base service retains its original database/egress network. Only the
    # gateway joins each dedicated internal tenant network, with a scoped alias.
    networks={'private':None}
    external={}
    for t in tenants:
        key='mail_'+route(t)
        require(key not in networks,'MAIL_STORAGE_NETWORK_DRIFT')
        networks[key]={'aliases':['zoestorage']}
        external[key]={'external':True,'name':storage_network(t)}
    return {'services':{'zoestorage':{'environment':{'ZOESTORAGE_MAIL_ENABLED':'1'},
        'volumes':[{'type':'bind','source':'${ZOESTORAGE_MAIL_FILE:?reviewed Mail credential file required}',
                    'target':STORAGE_CREDENTIAL,'read_only':True,'bind':{'create_host_path':False}}],
        'networks':networks}},'networks':external}

# First-cutover readiness only. The caller supplies a reviewed immutable
# gateway digest, and all tenant networks must be empty except for that gateway.
# A partially activated tenant must be reconciled, not silently adopted.
STORAGE_IMAGE = 'ghcr.io/jhector1/zoeskoul-zoestorage@sha256:'


def storage_credential_namespace(path):
    try:
        require(path.is_absolute() and path.resolve()==path,'MAIL_STORAGE_CREDENTIAL')
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as stream:
            info=os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_uid==1000 and info.st_nlink==1 and
                    stat.S_IMODE(info.st_mode)==0o600 and 0<info.st_size<=4096,'MAIL_STORAGE_CREDENTIAL')
            raw=stream.read(4097)
            require(0<len(raw)<=4096 and os.path.samestat(info,path.lstat()),'MAIL_STORAGE_CREDENTIAL')
            data=json.loads(raw)
        require(isinstance(data,dict) and set(data)=={'accountId','bucket','accessKeyId','secretAccessKey'} and
                all(isinstance(v,str) and v for v in data.values()),'MAIL_STORAGE_CREDENTIAL')
        return storage_namespace(data['accountId']+'/'+data['bucket'])
    except (OSError,ValueError,TypeError):
        raise RuntimeError('MAIL_STORAGE_CREDENTIAL') from None


def storage_runtime_check(docker,m,namespace,digest,private_network,query=None,credential=storage_credential_namespace):
    # Resolve run at call time; fixtures use an injected read-only Docker query.
    query=query or run
    namespace=storage_namespace(namespace)
    require(isinstance(digest,str) and re.fullmatch('[a-f0-9]{64}',digest),'MAIL_STORAGE_IMAGE_PIN')
    require(isinstance(private_network,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,127}',private_network),
            'MAIL_STORAGE_PRIVATE_NETWORK')
    image=STORAGE_IMAGE+digest
    ids=query(docker+['ps','-aq','--no-trunc','--filter','label=com.docker.compose.project=zoestorage',
                      '--filter','label=com.docker.compose.service=zoestorage']).splitlines()
    require(len(ids)==1 and re.fullmatch('[a-f0-9]{64}',ids[0]),'MAIL_STORAGE_GATEWAY_COUNT')
    cid=ids[0]
    rows=json.loads(query(docker+['container','inspect',cid]))
    require(len(rows)==1 and rows[0]['Id']==cid,'MAIL_STORAGE_GATEWAY_ID')
    row=rows[0]
    config=row['Config']
    labels=config['Labels']
    require(config['Image']==image and labels.get('org.opencontainers.image.revision')==m['source'] and
            labels.get('com.docker.compose.project')=='zoestorage' and labels.get('com.docker.compose.service')=='zoestorage',
            'MAIL_STORAGE_GATEWAY_IMAGE')
    refs=json.loads(query(docker+['image','inspect','--format','{{json .RepoDigests}}',row['Image']]))
    require(image in refs,'MAIL_STORAGE_GATEWAY_IMAGE')
    state=row['State']
    host=row['HostConfig']
    require(state['Running'] and not state.get('Paused') and not state.get('Restarting') and
            state.get('Health',{}).get('Status')=='healthy' and config.get('User') in ('node','1000','1000:1000') and
            not host.get('Privileged') and not host.get('CapAdd') and host.get('PidMode')!='host' and host.get('IpcMode')!='host' and host.get('ReadonlyRootfs') is True and not host.get('PortBindings') and
            not host.get('PublishAllPorts') and host.get('NetworkMode') not in ('host','none') and
            'ALL' in (host.get('CapDrop') or []) and
            any(x in ('no-new-privileges','no-new-privileges:true') for x in (host.get('SecurityOpt') or [])),
            'MAIL_STORAGE_GATEWAY_UNSAFE')
    env=config.get('Env') or []
    for key,value in [('ZOESTORAGE_MAIL_ENABLED','1'),('ZOESTORAGE_BIND','private'),('HOME','/home/node')]:
        require([x for x in env if x.startswith(key+'=')]==[key+'='+value],'MAIL_STORAGE_GATEWAY_ENV')
    media='/home/node/.zoeskoul/secrets/zoebuild-media-r2.json'
    mounts=row.get('Mounts',[])
    require(len(mounts)==2 and {x['Destination'] for x in mounts}=={media,STORAGE_CREDENTIAL} and
            all(x['Type']=='bind' and x['RW'] is False and Path(x['Source']).is_absolute() for x in mounts),
            'MAIL_STORAGE_GATEWAY_MOUNTS')
    mail=next(x for x in mounts if x['Destination']==STORAGE_CREDENTIAL)
    require(credential(Path(mail['Source']))==namespace,'MAIL_STORAGE_NAMESPACE_MISMATCH')
    expected={storage_network(t) for t in m['tenants']}
    connected=row['NetworkSettings']['Networks']
    require(private_network not in expected and set(connected)==expected|{private_network},'MAIL_STORAGE_GATEWAY_NETWORKS')
    for t in m['tenants']:
        name=storage_network(t)
        networks=json.loads(query(docker+['network','inspect',name]))
        require(len(networks)==1,'MAIL_STORAGE_NETWORK')
        network=networks[0]
        require(network['Name']==name and network['Internal'] is True and network['Driver']=='bridge' and
                network['Labels'].get('zoemail.tenant')==route(t) and
                network['Labels'].get('zoemail.scope')=='mail_storage' and
                set(network.get('Containers') or {})=={cid} and
                connected[name]['NetworkID']==network['Id'] and
                'zoestorage' in (connected[name].get('Aliases') or []),'MAIL_STORAGE_NETWORK_PEERS')
        require(credential(PRIVATE/route(t)/'zoemail-r2.json')==namespace,'MAIL_STORAGE_NAMESPACE_MISMATCH')
    return {'mode':'first-cutover-readiness','gateway_digest':digest,'revision':m['source'],
            'tenants':len(m['tenants']),'activation_authorized':False}


def storage_plan_check(c,m,plan,binary,namespace):
    # Compare the complete reviewed directory against a fresh canonical render.
    # No user-supplied Compose override is ever executed by this command.
    require(plan.is_dir() and not plan.is_symlink(),'MAIL_STORAGE_PLAN_DIRECTORY')
    with tempfile.TemporaryDirectory() as tmp:
        fresh=Path(tmp)/'plan'
        render(c,m,fresh,binary,namespace)
        expected={p.name for p in fresh.iterdir()}
        require({p.name for p in plan.iterdir()}==expected,'MAIL_STORAGE_PLAN_DRIFT')
        for name in sorted(expected):
            p=plan/name
            require(p.is_file() and not p.is_symlink() and p.stat().st_size==(fresh/name).stat().st_size and
                    p.read_bytes()==(fresh/name).read_bytes(),'MAIL_STORAGE_PLAN_DRIFT')


def active(t):
    if 'deploymentProfile' in t:
        workspace_profile(t)
        return list(WORKSPACE_LANES)
    if t['suspended']:
        return ['zoemail']
    selected=['zoemail','clamd','zoemail-archive']
    for capability,names in [('projection',['listmonk','zoemail-projection']),('mailbox',['zoemail-sync']),
                             ('marketing',['zoemail-dns']),('delivery',['zoemail-transactional']),('campaigns',['zoemail-marketing'])]:
        if capability in t['features']:
            selected.extend(names)
    return selected

def proxy(key,host,cookies=False):
    return f"""reverse_proxy zoemail-{key}:3006 {{
            header_up Host {host}
            header_up -Forwarded
            header_up X-Forwarded-Host {host}
            header_up X-Forwarded-Proto https
            header_up X-Forwarded-Port 443
            header_up X-ZoeMail-Route {key}
            header_up -X-ZoeMail-Authority
            {'' if cookies else 'header_up -Cookie'}
        }}"""

def ingress(tenants):
    # Public links are self-routing. Browser route hints never select a DB login in application code.
    text=MAIL+""" {
    log {
        output discard
    }
    header Referrer-Policy no-referrer
    header X-Content-Type-Options nosniff
    request_body {
        max_size 6000000
    }
    route {
"""
    sites={}
    for t in tenants:
        key=route(t)
        text+=fr"""    @pin{key} {{
        method GET HEAD
        path_regexp p{key} ^/images/{key}-[a-f0-9-]{{36}}\.png$
    }}
    handle @pin{key} {{
        {proxy(key,MAIL)}
    }}
    @opt{key} {{
        path /api/unsubscribe
        query route={key}
    }}
    handle @opt{key} {{
        {proxy(key,MAIL)}
    }}
"""
        if t['suspended']:
            continue
        text+=fr"""    @entry{key} {{
        method GET
        path /t/{key}
    }}
    handle @entry{key} {{
        header Set-Cookie "__Host-zoemail-route={key}; Path=/; Secure; HttpOnly; SameSite=Lax"
        header Cache-Control no-store
        redir * / 303
    }}
    @user{key} {{
        header_regexp r{key} Cookie "(^|; *)__Host-zoemail-route={key}(;|$)"
        path / /_next/static/* /favicon.ico /api/mail /api/auth/start /api/auth/accounts-session/exchange /api/auth/logout
    }}
    handle @user{key} {{
        {proxy(key,MAIL,True)}
    }}
"""
        for host in t['sites']:
            sites[host]=f"""handle /.well-known/zoemail/v1 {{
        request_body {{
            max_size 760000
        }}
        rewrite * /api/application
        {proxy(key,host)}
    }}
"""
    return text+"    respond 404\n    }\n}\n",sites

def run(cmd,stdin=None):
    # No inherited libpq, Docker context or service environment. Never include stderr/bodies in the journal.
    result=subprocess.run(cmd,env={'PATH':'/usr/bin:/bin','HOME':'/root','PGSERVICEFILE':'/etc/zoemail/pg_service.conf',
                                    'PGCONNECT_TIMEOUT':'5'},stdin=stdin or subprocess.DEVNULL,
                          capture_output=True,timeout=240)
    require(result.returncode==0,'MAIL_COMMAND_FAILED:'+Path(cmd[0]).name)
    return result.stdout.decode().strip()

def protected(path,uid=1000):
    info=path.lstat()
    require(stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode)==0o600 and info.st_uid==uid and
            info.st_nlink==1 and 0<info.st_size<=1048576,'MAIL_PRIVATE_FILE:'+path.name)

def scanner_bytes():
    return (ROOT/'apps/zoemail/clamd.conf').read_bytes().replace(b'User clamav\n',b'')

def scanner_config(path,install=False):
    # A single non-secret bind mount. Never grant the scanner directory access.
    require(path==PRIVATE/'clamd.conf' and path.parent.resolve()==PRIVATE,'SCANNER_PATH')
    parent=PRIVATE.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid==SCANNER_OWNER and not parent.st_mode & 0o077,'SCANNER_DIRECTORY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as stream:
        fd=stream.fileno()
        data=scanner_bytes()
        info=os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink==1 and info.st_uid==SCANNER_OWNER and
                info.st_size==len(data) and stream.read(len(data)+1)==data,'SCANNER_CONFIG')
        if install and stat.S_IMODE(info.st_mode)==0o600:
            os.fchown(fd,SCANNER_OWNER,SCANNER_GROUP)
            os.fchmod(fd,0o640)
            os.fsync(fd)
        info=os.fstat(fd)
        require(os.path.samestat(info,path.lstat()) and info.st_gid==SCANNER_GROUP and
                stat.S_IMODE(info.st_mode)==0o640,'SCANNER_PERMISSIONS')

def db(name,*args):
    return run(['psql','-XwqAt','-v','ON_ERROR_STOP=1','-d','service=zoemail_control dbname='+name,*args])

def enroll(m,t,mode):
    protected(PRIVATE/'pg_service.conf',0)
    for project in t['projects']:
        db('zoeskoul','-v','database=zoeskoul','-v','cluster='+m['cluster'],'-v','operator=zoemail_control',
           '-v','mode='+mode,'-v','project='+project,'-v','owner='+t['owner'],'-v','business='+t['business'],
           '-v','approved_sources='+json.dumps(t['sources']),'-f',str(SQL/'provision.sql'))
    if mode=='provision' and 'projection' in t['features']:
        db('postgres','-v','name=listmonk_'+route(t),'-v','cluster='+m['cluster'],'-f',str(SQL/'listmonk-db.sql'))

def engine(m,t,cmd,docker,query=db):
    key=route(t)
    name='listmonk_'+key
    secret=PRIVATE/key/'installer.password'
    protected(PRIVATE/'pg_service.conf',0)
    require('projection' in t['features'] and not t['suspended'],'PROJECTION_DISABLED')
    protected(secret,0)
    protected(PRIVATE/key/'listmonk.toml')
    require(query(name,'-c',"SELECT system_identifier::text||':'||current_database() FROM pg_control_system()")==m['cluster']+':'+name,'LIST_DATABASE')
    # The bootstrap password is piped into a short-lived installer only.
    receipt=PRIVATE/key/'listmonk.env'
    require(not (PRIVATE/key/'listmonk.pending').exists(),'LISTMONK_RECONCILIATION_REQUIRED')
    if not receipt.exists():
        with secret.open('rb') as f:
            run(cmd+['run','--pull','never','--no-deps','--rm','-T','--entrypoint','/bin/sh','listmonk','-ec',
                'read -r LISTMONK_ADMIN_PASSWORD; export LISTMONK_ADMIN_PASSWORD LISTMONK_ADMIN_USER=operator; '
                'exec /listmonk/listmonk --config /run/private/listmonk.toml --install --idempotent --yes'],f)
    query(name,'-f',str(SQL/'listmonk-role.sql'))
    role=query(name,'-c',"SELECT id FROM roles WHERE name='ZoeMail projection'")
    require(re.fullmatch('[1-9][0-9]*',role),'LIST_ROLE')
    run(cmd+['up','-d','--pull','never','listmonk'])
    cid=run(cmd+['ps','-q','listmonk'])
    require(re.fullmatch('[a-f0-9]{64}',cid),'LIST_CONTAINER')
    pid=run(docker+['inspect','--format','{{.State.Pid}}',cid])
    require(pid.isdigit() and int(pid)>1,'LIST_PID')
    with secret.open('rb') as f:
        run(['nsenter','--target',pid,'--net','--','python3','-IB',str(SQL/'listmonk-provision.py'),'9000',role,t['business']],f)
    protected(PRIVATE/key/'listmonk.env')

def validate_listmonk(config,key):
    # Reject a reused or redirected tenant connection before invoking the installer.
    require(set(config)=={'app','db'} and config['app']=={'address':'0.0.0.0:9000'},'PASSIVE_CONFIG')
    db=config['db']
    require(set(db)=={'host','port','database','user','password','ssl_mode','max_open','max_idle','max_lifetime'} and
            db['host']=='zoeskoul-postgres17' and db['port']==5432 and db['database']==db['user']=='listmonk_'+key and
            isinstance(db['password'],str) and len(db['password'])>=32 and db['ssl_mode'] in ('require','verify-full') and
            1<=db['max_idle']<=db['max_open']<=3 and db['max_lifetime']=='60s','PASSIVE_DATABASE_SCOPE')

def next_release(m,history,action):
    target=dict(source=m['source'],digest=m['mail'])
    previous=dict(source=m['rollbackSource'],digest=m['previous'])
    current=history.get('current')
    if action=='rollback':
        require(current==target and history.get('previous')==previous,'NO_ACCEPTED_ROLLBACK')
        return dict(current=previous,previous=current)
    if action=='suspend':
        require(current==target,'SUSPENSION_IMAGE_DRIFT')
        return history
    if current==target:
        return history
    require(not current or current==previous,'CURRENT_IMAGE_DRIFT')
    return dict(current=target,previous=current)

def preflight(docker,m,t,spec,selected,rollback, *, defer_mail_image=False):
    private=PRIVATE/route(t)
    for directory in (PRIVATE,private):
        st=directory.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not (st.st_mode & 0o022),'PRIVATE_DIRECTORY')
    networks=set()
    images=set()
    for name in selected:
        s=spec['services'][name]
        if name=='clamd':
            mounts=[b for b in s['volumes'] if b['target']=='/etc/clamav/clamd.conf']
            require(s['user']=='1000:1000' and len(mounts)==1 and mounts[0]['type']=='bind' and
                    mounts[0].get('read_only') is True and mounts[0]['source']==str(PRIVATE/'clamd.conf'),
                    'SCANNER_MOUNT')
            scanner_config(PRIVATE/'clamd.conf')
        networks.update(s.get('networks',{}))
        image=s['image']
        if image not in images and not (defer_mail_image and name.startswith('zoemail')):
            refs=json.loads(run(docker+['image','inspect','--format','{{json .RepoDigests}}',image]))
            require(image in refs,'IMAGE_RECEIPT')
            if name.startswith('zoemail'):
                rev=run(docker+['image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',image])
                require(rev==m['rollbackSource' if rollback else 'source'],'IMAGE_REVISION')
            images.add(image)
        for bind in s.get('volumes',[]):
            path=Path(bind['source'])
            if path.parent==PRIVATE/route(t):
                protected(path)
                if name=='listmonk':
                    with path.open('rb') as stream:
                        validate_listmonk(tomllib.load(stream),route(t))
            elif bind['target']=='/run/zoemail':
                st=path.lstat()
                require(stat.S_ISDIR(st.st_mode) and st.st_uid==1000 and stat.S_IMODE(st.st_mode)==0o700,'SCANNER_SOCKET')
            elif bind['target']=='/etc/clamav/clamd.conf':
                require(name=='clamd','SCANNER_MOUNT')
            else:
                require(path==Path('/var/lib/zoemail/signatures') and path.is_dir() and not path.is_symlink() and
                        any(0<=time.time()-f.stat().st_mtime<86400 for f in path.glob('daily.c[vl]d') if not f.is_symlink()),'SCANNER_SIGNATURES')
    for network in sorted(networks):
        info=json.loads(run(docker+['network','inspect',spec['networks'][network]['name']]))[0]
        require(info['Internal'] and info['Labels'].get('zoemail.tenant')==route(t) and
                info['Labels'].get('zoemail.scope')==network,'MAIL_NETWORK')

def render(controller,m,d,binary,namespace=None):
    d.mkdir(mode=0o700,parents=True,exist_ok=True)
    text,sites=ingress(m['tenants'])
    (d/'mail.caddy').write_text(text)
    (d/'clamd.conf').write_bytes((ROOT/'apps/zoemail/clamd.conf').read_bytes().replace(b'User clamav\n',b''))
    for host,body in sites.items():
        (d/(host+'.site.caddy')).write_text(body)
    for t in m['tenants']:
        spec=compose(m,t,binary)
        if namespace is not None:
            remote_storage_plan(spec,t,namespace)
        controller.atomic(d/(route(t)+'.json'),spec)
    if namespace is not None:
        controller.atomic(d/'storage-mail.overlay.json',storage_overlay(m['tenants']))
        controller.atomic(d/'storage-mail.review.json',dict(mode='plan-only',namespace=namespace,
            networks=[storage_network(t) for t in m['tenants']],activation_authorized=False))
    controller.atomic(d/'routes.json',[{'route':route(t),'projects':t['projects'],'features':t['features']}
                                      for t in m['tenants'] if not t['suspended']])

def upgrade_owner(gate,key,digest,spec,selected):
    return dict(kind='mail-activate',route=key,manifest_sha256=digest,
                plan_sha256=gate.engine.digest(spec),services=sorted(selected))


def upgrade_baseline(gate,base,key,m,spec,selected,docker, *, verify_pair=False):
    """Only an existing healthy tenant with the exact same service roster.

    The owning controller's original state and retained history are still
    intact here, before the shared adapter can displace an older rollback.
    """
    import mail_current as current
    project='zoemail-'+key;folder=base/'mail'/key
    gate.engine.safe_dir(folder.parent);gate.engine.safe_dir(folder)
    state=gate.engine.safe_json(folder/'state.json');history=gate.engine.safe_json(folder/'retained.json')
    require(state.get('status')=='complete' and state.get('route')==key and state.get('action') in ('first','activate','rollback','suspend')
            and sorted(state.get('services',[]))==sorted(selected),'MAIL_UPGRADE_ROSTER_OR_STATE')
    phases=state.get('phases',{})
    required={'workspace','verify-workspace','public-ingress'} if state['action']=='first' else {'backup','preflight','drain','web'}
    require(isinstance(phases,dict) and required<=set(phases)
            and all(isinstance(v,dict) and v.get('status')=='passed' for v in phases.values())
            and (state['action']!='first' or state.get('enabled') is True),'MAIL_UPGRADE_BASELINE_HISTORY')
    require(set(history)=={'current','previous'} and history.get('current')==dict(source=m['rollbackSource'],digest=m['previous']), 'MAIL_UPGRADE_BASELINE_HISTORY')
    old=current.MAIL_REPO+'@sha256:'+m['previous']
    require(state.get('image')==old,'MAIL_UPGRADE_BASELINE_HISTORY')
    images,rows=gate.snapshot(docker)
    actual={name for name,r in rows.items() if (r['Config'].get('Labels') or {}).get('com.docker.compose.project')==project}
    require(actual=={project+'-'+svc+'-1' for svc in selected},'MAIL_UPGRADE_ROSTER_OR_STATE')
    targets=[];baseline={}
    for svc in sorted(selected):
        name=project+'-'+svc+'-1';r=rows[name];labels=r['Config'].get('Labels') or {};st=r['State']
        require(labels.get('com.docker.compose.service')==svc and st['Running'] and not st.get('Restarting')
                and not st.get('OOMKilled') and st.get('Health',{}).get('Status') in ((None,'healthy') if svc=='listmonk' else ('healthy',)),
                'MAIL_UPGRADE_BASELINE_HEALTH')
        ref=spec['services'][svc]['image'];previous=old if svc.startswith('zoemail') else ref
        require(r['Config']['Image']==previous and gate.engine.resolve(images,previous)==r['Image'], 'MAIL_UPGRADE_BASELINE_IMAGE')
        # Inspect the actual installed Compose configuration rather than
        # trusting a caller's service map or a mutable tag.
        installed,env=current.compose_spec(labels)
        cmd=current.compose_command(installed,env)
        livehash=current.config_hash(cmd,svc)
        require(livehash==labels.get('com.docker.compose.config-hash'),'MAIL_UPGRADE_COMPOSE_DRIFT')
        rendered=json.loads(run(cmd+['config','--format','json']))['services'][svc]
        require(rendered['image']==previous and not rendered.get('build') and not rendered.get('privileged'),'MAIL_UPGRADE_COMPOSE_DRIFT')
        if svc.startswith('zoemail'):
            require(ref==current.MAIL_REPO+'@sha256:'+m['mail'],'MAIL_UPGRADE_TARGET_IMAGE')
            if verify_pair:
                pair=gate.mail_history_pair(base,name,r,images)
                require(pair is not None and pair['current']==old,'MAIL_UPGRADE_BASELINE_HISTORY')
            targets.append([name,project,svc,ref,current.MAIL_REPO])
            baseline[name]=dict(container_id=r['Id'],image=old,revision=m['rollbackSource'],image_id=r['Image'],compose_sha256=livehash)
    return targets,baseline


def prepare_upgrade(c,gate,role,host,config,doc,m,t,key,digest,spec,selected,docker,backup):
    """Admit before writing any new native state or changing entitlements."""
    owner=upgrade_owner(gate,key,digest,spec,selected)
    folder=c.BASE/'mail'/key
    gate.engine.safe_dir(folder.parent);gate.engine.safe_dir(folder)
    state=gate.engine.safe_json(folder/'state.json');history=gate.engine.safe_json(folder/'retained.json')
    old_binding=dict(prior_state_sha256=gate.engine.digest(state),prior_history_sha256=gate.engine.digest(history))
    if doc is not None:
        recorded=doc['intent'].get('owner',{})
        require(all(recorded.get(k)==v for k,v in owner.items()),'MAIL_UPGRADE_RESERVATION_CONFLICT')
        if state.get('admission')==doc['id']:
            require(state.get('status')=='complete','MAIL_UPGRADE_NATIVE_RECOVERY_REQUIRED')
            gate.mail_admission_finish(c.BASE,role,host,config,doc,docker)
            return None,True
        require(all(recorded.get(k)==v for k,v in old_binding.items()),'MAIL_UPGRADE_BASELINE_HISTORY_DRIFT')
    owner.update(old_binding)
    c.verify_backup('web',backup)
    preflight(docker,m,t,spec,selected,False,defer_mail_image=True)
    targets,baseline=upgrade_baseline(gate,c.BASE,key,m,spec,selected,docker,verify_pair=doc is None)
    def unchanged_receipts():
        require(gate.engine.digest(gate.engine.safe_json(folder/'state.json'))==owner['prior_state_sha256']
                and gate.engine.digest(gate.engine.safe_json(folder/'retained.json'))==owner['prior_history_sha256'],
                'MAIL_UPGRADE_BASELINE_HISTORY_DRIFT')
    unchanged_receipts()
    reservation,_=gate.admission_prepare_and_pull(c.BASE,role,host,config,m['source'],targets,baseline,docker,owner=owner)
    preflight(docker,m,t,spec,selected,False)
    require(upgrade_baseline(gate,c.BASE,key,m,spec,selected,docker)==(targets,baseline),'MAIL_UPGRADE_BASELINE_DRIFT')
    unchanged_receipts()
    # Keep the exact prior native records before phase() replaces state.json.
    prior=folder/('admission-baseline-'+reservation['id']+'.json')
    evidence={'schema':1,'reservation':reservation['id'],'state':state,'retained':history}
    if prior.exists() or prior.is_symlink():
        require(gate.engine.safe_json(prior)==evidence,'MAIL_UPGRADE_BASELINE_ARCHIVE_DRIFT')
    else:
        gate.atomic_config(prior,evidence)
    return reservation,False


def main(c,argv):
    if argv[:1]==['first']:
        import mail_first
        return mail_first.main(argv[1:])
    parser=argparse.ArgumentParser(prog='deploy.py mail')
    parser.add_argument('action',choices=['plan','prepare','enroll','engines','activate','suspend','rollback','status','storage-check'])
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--output',type=Path)
    parser.add_argument('--release',type=Path)
    parser.add_argument('--business')
    parser.add_argument('--approve')
    parser.add_argument('--backup')
    parser.add_argument('--storage-namespace',help='Remote storage plan/readiness only; never activates')
    parser.add_argument('--storage-plan',type=Path)
    parser.add_argument('--storage-digest')
    parser.add_argument('--storage-private-network')
    a=parser.parse_args(argv)
    require(a.storage_namespace is None or a.action in ('plan','storage-check'),'MAIL_STORAGE_PLAN_ONLY')
    require((a.storage_plan is None and a.storage_digest is None and a.storage_private_network is None) or a.action=='storage-check','MAIL_STORAGE_PLAN_ONLY')
    if a.action=='storage-check':
        require(a.storage_namespace and a.storage_plan and a.storage_digest and a.storage_private_network and a.release,'MAIL_STORAGE_CHECK_INPUT')
    if a.storage_namespace is not None:
        storage_namespace(a.storage_namespace)
    os.umask(0o077)
    raw=a.manifest.read_bytes()
    require(len(raw)<=1048576,'MAIL_MANIFEST_LIMIT')
    m=json.loads(raw)
    validate(m)
    digest=c.sha(raw)
    if a.action=='plan':
        require(a.output and not a.output.exists(),'NEW_PLAN_DIRECTORY_REQUIRED')
        render(c,m,a.output,[os.environ['ZOEMAIL_COMPOSE']] if os.environ.get('ZOEMAIL_COMPOSE') else ['docker','compose'],a.storage_namespace)
        if a.storage_namespace is None:
            print('MAIL_PLAN_SHA256='+digest)
        else:
            print('MAIL_STORAGE_PLAN_ONLY=PASS')
        return
    require(os.geteuid()==0 and a.release and (a.business or a.action=='storage-check'),'WEB_OPERATOR_REQUIRED')
    release=c.manifest(a.release)
    c.c.configure(release)
    require(socket.gethostname()==release['HOSTS']['web'][1] and m['cluster']==str(release['PLATFORM_SYSTEM_ID']),'WEB_IDENTITY')
    if a.action=='storage-check':
        require(release['SHA']==m['source'],'MAIL_STORAGE_RELEASE_DRIFT')
        storage_plan_check(c,m,a.storage_plan,c.c.D+['compose'],a.storage_namespace)
        print(json.dumps(storage_runtime_check(c.c.D,m,a.storage_namespace,a.storage_digest,a.storage_private_network),sort_keys=True))
        print('MAIL_STORAGE_FIRST_CUTOVER_READINESS=PASS')
        return
    matches=[t for t in m['tenants'] if t['business']==a.business]
    require(len(matches)==1,'MAIL_TARGET')
    t=matches[0]
    key=route(t)
    directory=c.BASE/'mail'/key
    journal=directory/'state.json'
    gate=None
    if a.action=='activate':
        # Exact Mail-owner retries must be able to acquire the real lock even
        # with their own pending reservation. All other writers use c.lock.
        gate=c.c.host_housekeeper()
        require(all(callable(getattr(gate,k,None)) for k in ('admission_prepare_and_pull','mail_admission_finish','mail_admission_historical','require_no_native_recovery')),
                'HOUSEKEEPER_HK3C3C_REQUIRED')
        fd=gate.engine.acquire_deployment_lock(c.BASE)
    else:
        fd=c.lock(c.BASE/'deployment.lock')
    try:
        if a.action=='status':
            print(json.dumps(c.read(journal),sort_keys=True))
            return
        require(a.approve==a.action+':'+key+':'+digest and a.backup,'MAIL_APPROVAL')
        git=['git','-C',str(ROOT)]
        require(release['SHA']==m['source']==run(git+['rev-parse','HEAD'])==run(git+['rev-parse','refs/remotes/origin/main'])
                and run(git+['branch','--show-current'])=='main' and not run(git+['status','--porcelain']),'MAIN_ONLY')
        require(t['suspended']==(a.action=='suspend'),'LIFECYCLE_MISMATCH')
        reservation=None;prepared=None
        if gate is not None:
            role,host,config=gate.admission_context()
            require(role=='web' and host==release['HOSTS']['web'][1],'MAIL_UPGRADE_HOST_SCOPE')
            gate.require_no_native_recovery(c.BASE,role,host)
            pending=gate.engine.pending_release_admission(c.BASE)
            retained=directory/'retained.json'
            # Initial activation uses the separate signed first-release
            # protocol. Do not guess a predecessor or pre-pull an image.
            require(retained.is_file(),'MAIL_FIRST_RELEASE_REQUIRED')
            history=gate.engine.safe_json(retained)
            target=dict(source=m['source'],digest=m['mail'])
            if pending is None and history.get('current')==target:
                state=gate.engine.safe_json(journal)
                if state.get('admission') is not None and state.get('plan')==digest:
                    require(state.get('status')=='complete','MAIL_UPGRADE_NATIVE_RECOVERY_REQUIRED')
                    gate.mail_admission_historical(c.BASE,role,host,config,key,digest,state,c.c.D)
                    return
            if pending is not None or history.get('current')!=target:
                if pending is not None:
                    require(pending['intent'].get('owner',{}).get('route')==key,'MAIL_UPGRADE_RESERVATION_CONFLICT')
                docker=c.c.D;spec=compose(m,t,docker+['compose']);selected=active(t)
                reservation,complete=prepare_upgrade(c,gate,role,host,config,pending,m,t,key,digest,spec,selected,docker,a.backup)
                if complete:return
                prepared=(spec,selected)
        directory.mkdir(mode=0o700,parents=True,exist_ok=True)
        state={'phases':{},'plan':digest,'action':a.action,'status':'running','route':key,'revision':m['source']}
        if reservation is not None:state['admission']=reservation['id']
        def phase(name,fn):
            c.phase(state,journal,name,fn)
        phase('backup',lambda:c.verify_backup('web',a.backup))
        if a.action in ('prepare','enroll'):
            phase(a.action,lambda:enroll(m,t,'prepare' if a.action=='prepare' else 'provision'))
        else:
            retained=directory/'retained.json'
            history=c.read(retained) if retained.is_file() else {}
            if a.action!='engines':
                updated=next_release(m,history,a.action)
            docker=c.c.D
            rollback=a.action=='rollback'
            spec=prepared[0] if prepared else compose(m,t,docker+['compose'],rollback)
            plan=directory/(digest+('-previous' if rollback else '')+'.json')
            c.atomic(plan,spec)
            cmd=docker+['compose','--env-file','/dev/null','-p','zoemail-'+key,'-f',str(plan)]
            selected=prepared[1] if prepared else ['listmonk'] if a.action=='engines' else active(t)
            phase('preflight',lambda:preflight(docker,m,t,spec,selected,rollback))
            if a.action=='engines':
                phase('entitlements',lambda:enroll(m,t,'provision'))
                phase('install-passive',lambda:engine(m,t,cmd,docker))
            else:
                def stop_workers():
                    run(cmd+['stop','-t','120',*('zoemail-'+x for x in LANES if x!='inventory')])
                if not t['suspended']:
                    phase('entitlements',lambda:enroll(m,t,'provision'))
                phase('drain',stop_workers)
                if not t['suspended']:
                    phase('tenant',lambda:enroll(m,t,'activate'))
                def start(names):
                    run(cmd+['up','-d','--no-build','--pull','never','--wait','--wait-timeout','180',*names])
                if 'clamd' in selected:
                    phase('scanner',lambda:start(['clamd']))
                phase('web',lambda:start(['zoemail']))
                workers=[name for name in selected if name not in ('zoemail','clamd')]
                if workers:
                    phase('workers',lambda:start(workers))
                for name in ('listmonk','clamd'):
                    if name not in selected:
                        run(cmd+['stop','-t','120',name])
                state['image']=spec['services']['zoemail']['image']
                state['services']=selected
                c.atomic(retained,updated)
        state['status']='complete'
        c.atomic(journal,state)
        if reservation is not None:gate.mail_admission_finish(c.BASE,role,host,config,reservation,docker)
    finally:
        os.close(fd)
