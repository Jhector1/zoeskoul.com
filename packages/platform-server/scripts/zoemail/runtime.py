#!/usr/bin/env python3
"""Private activation helper. No HTTP listener, free-form commands or Docker socket in Mail."""
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import fcntl
import shutil
import tempfile

ROOT=Path('/var/lib/zoemail/credentials')
CONFIG=Path('/etc/zoemail/directory.json')
HEX=r'[0-9a-f]{64}'
ROUTE=r'[0-9a-f]{32}'
POSTGRES='zoeskoul-postgres17'
IMAGE='ghcr.io/jhector1/zoeskoul-zoemail@sha256:'
ENGINES=('transactional','marketing','projection')
LANES=('web','sync','archive','dns',*ENGINES)
PROBE="""const {Client}=require('/app/packages/db/node_modules/pg');
const db=new Client({connectionString:process.env.DATABASE_URL});
(async()=>{await db.connect();
const r=await db.query(`SELECT session_user AS login,system_identifier::text AS cluster,
 row_security_active('public."MailBox"') AND NOT has_any_column_privilege('"PlatformResourceGrant"','SELECT,UPDATE')
 AND has_function_privilege('public.mail_storage_issue(text,text,text,text,text,integer,text)','EXECUTE')
 AND NOT pg_is_in_recovery() AS ok FROM pg_control_system()`);
if(!r.rows[0].ok||r.rows[0].login!==process.env.ZOEMAIL_RUNTIME_LOGIN||r.rows[0].cluster!==process.env.ZOEMAIL_DB_SYSTEM_ID)throw Error();
await db.end();
const res=await fetch(process.env.ZOESTORAGE_INTERNAL_URL+'/ready',{redirect:'error',signal:AbortSignal.timeout(5000)});
if(!res.ok)throw Error();
})().catch(()=>process.exit(1))"""

def require(ok):
    if not ok:
        raise ValueError("runtime policy")

def read(path):
    st=path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_mode&0o077==0)
    return path.read_text()

def derive(key,channel,route):
    require(re.fullmatch(HEX,key) and re.fullmatch(ROUTE,route))
    return hmac.digest(bytes.fromhex(key),f'mail:v2:{channel}:{route}'.encode(),'sha256').hex()

def engine_grant(c,route):
    # This is an optional export from private engine custody. It is never
    # supplied by the directory, a browser or a Mail container.
    path=ROOT/route/'engines.json'
    if c.get('deliveryPolicy')!='metered' or not path.exists():
        return {}
    grant=json.loads(read(path))
    require(grant['route']==route and set(grant)<={'route',*ENGINES,'publicKey','unsubscribe','senderRecords'})
    require('marketing' not in grant or 'campaigns' in c['features'])
    require('projection' not in grant or 'marketing' in grant)
    require('transactional' in grant or 'marketing' in grant)
    return grant

def engine_settings(env,grant,route,business,lane,keys):
    require(grant['route']==route and re.fullmatch(HEX,grant['unsubscribe']))
    require(re.fullmatch(r'-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?',grant['publicKey']))
    seen=set(keys)
    for engine in ENGINES:
        if engine not in grant:
            continue
        item=grant[engine]
        require(re.fullmatch(HEX,item['container']) and re.fullmatch('[A-Za-z0-9_-]{24,128}',item['key']))
        require(item['key'] not in seen and item['key']!=grant['unsubscribe'])
        seen.add(item['key'])
    require(grant['unsubscribe'] not in seen)
    if lane in ('web','dns') and 'senderRecords' in grant:
        # Public DNS material exported by the authenticated tenant's Postal service.
        records=grant['senderRecords']
        require(set(records)=={'spf','dkim','selector','dmarc','returnPath'})
        require(all(isinstance(x,str) and 0<len(x)<=4096 for x in records.values()))
        require(re.fullmatch('[a-z0-9-]{1,63}',records['selector']))
        env['ZOEMAIL_SENDER_DNS']=json.dumps(records,separators=(',',':'))
    if lane=='projection':
        env.update(ZOEMAIL_PROJECTION_ENABLED='1',ZOEMAIL_LIST_ENGINES=json.dumps({business:dict(
            tenant=business,passive=True,url='http://listmonk:9000',user='zoemail',
            database='listmonk_'+route,token=grant[lane]['key'])},separators=(',',':')))
        return
    if lane in ('web','transactional','marketing'):
        env.update(ZOEMAIL_RECEIPTS_ENABLED='1',ZOEMAIL_UNSUBSCRIBE_SECRET=grant['unsubscribe'],
                   ZOEMAIL_POSTAL_PUBLIC_KEY=grant['publicKey'])
        if lane!='web' or 'marketing' in grant:
            env.update(ZOEMAIL_DELIVERY_ENABLED='1',ZOEMAIL_DELIVERY_ARCHIVE='1')
        if lane!='web':
            env['ZOEMAIL_POSTAL_CHANNEL_KEY']=grant[lane]['key']
        if lane=='transactional':
            sender=grant[lane]['sender']
            require(re.fullmatch(r'[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+',sender))
            env['ZOEMAIL_POSTAL_SENDER']=sender

def settings(c,business,route,lane,password,vault,grant=None):
    require(lane in LANES and re.fullmatch('mail-[A-Za-z0-9_-]{1,123}',business))
    require(hashlib.sha256(business.encode()).hexdigest()[:32]==route)
    require(re.fullmatch(HEX,password) and re.fullmatch(HEX,vault) and password!=vault)
    require(re.fullmatch('[1-9][0-9]{15,19}',c['cluster']))
    require(re.fullmatch(r'redis://[A-Za-z0-9_-]*:[^/@?#\s]+@zoebuild-handoff-redis:6379/0',c['redis']))
    features=set(c['features'])
    require(features<={'mailbox','forms','studio','ai','marketing','campaigns','publication'} and
            ('publication' not in features or {'studio','mailbox'}<=features) and
            ('ai' not in features or 'studio' in features) and
            ('campaigns' not in features or {'studio','marketing'}<=features))
    keys=c['channelKeys']
    require(set(keys)=={'WORKSPACE','AI','GATEWAY'} and all(re.fullmatch(HEX,key) for key in keys.values()))
    require(len(set([*keys.values(),password,vault]))==len(keys)+2)
    login='zoe_mail_tenant_'+route
    origin='https://mail.zoeskoul.com'
    web=lane=='web'
    mailbox='mailbox' in features and lane in ('web','sync')
    env=dict(AUTH_URL=origin,AUTH_SECRET=derive(vault,'auth',route),ZOESKOUL_MAIL_ORIGIN=origin,
        ZOESKOUL_TRUSTED_BROWSER_ORIGINS=origin,ZOESKOUL_ACCOUNTS_CENTRAL_PROD='true',
        ZOESKOUL_ACCOUNTS_CENTRAL_STAGING='false',ZOESKOUL_ACCOUNTS_ENTRY_ENABLED='true',
        ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY='reauthenticate',ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN='https://zoeskoul.com',
        ZOESKOUL_ACCOUNTS_ORIGIN='https://accounts.zoeskoul.com',ZOESKOUL_BUILD_HANDOFF_REDIS_URL=c['redis'],
        DATABASE_URL=f'postgresql://{login}:{password}@{POSTGRES}:5432/zoeskoul',
        ZOEMAIL_PRODUCTION_ENABLED='1',ZOEMAIL_DB_SYSTEM_ID=c['cluster'],ZOEMAIL_RUNTIME_LOGIN=login,
        ZOEMAIL_BUSINESS=business,ZOEMAIL_DIRECTORY_PEER='1',ZOEMAIL_STORAGE_MODE='remote',
        ZOEMAIL_STORAGE_NAMESPACE=c['namespace'],ZOESTORAGE_INTERNAL_URL='http://zoestorage:8078',
        ZOEMAIL_R2_ARCHIVE='1',ZOEMAIL_LANE=lane)
    if web:
        env.update(ZOEMAIL_WORKSPACE_ENABLED='1',ZOEMAIL_WORKSPACE_SECRET=derive(keys['WORKSPACE'],'WORKSPACE',route))
        for feature,flag in [('studio','PRODUCTION_STUDIO'),('marketing','MARKETING_ENABLED'),('campaigns','CAMPAIGNS_ENABLED'),
                             ('publication','PUBLICATION'),('forms','FORMS_ENABLED'),('ai','AI_ENABLED')]:
            if feature in features:
                env['ZOEMAIL_'+flag]='1'
        for feature,channel in [('forms','GATEWAY'),('ai','AI')]:
            if feature in features:
                env['ZOEMAIL_'+channel+'_SECRET']=derive(keys[channel],channel,route)
    else:
        env.update(ZOEMAIL_WORKER_ENABLED='1',ZOEMAIL_WORKER_ONCE='1')
    if mailbox:
        env.update(ZOEMAIL_MAILBOX_ENABLED='1',ZOEMAIL_SELF_SERVICE='1',ZOEMAIL_CLAMD_SOCKET='/run/zoemail/clamd.sock',
                   ZOEMAIL_KEY_ID='v1',ZOEMAIL_KEY_v1=vault,ZOEMAIL_PROVIDER_CATALOG=json.dumps(c['profiles'],separators=(',',':')))
        for p in ('GOOGLE','MICROSOFT'):
            if p in c.get('oauth',{}):
                for field in ('CLIENT_ID','CLIENT_SECRET'):
                    env['ZOEMAIL_'+p+'_'+field]=c['oauth'][p][field]
        if not web:
            env['ZOEMAIL_SYNC_ENABLED']='1'
    if web and mailbox and c.get('correspondencePolicy')=='metered':
        env.update(ZOEMAIL_CORRESPONDENCE_POLICY='metered',ZOEMAIL_SEND_ENABLED='1',ZOEMAIL_SENT_ARCHIVE='1')
    if lane=='dns':
        env['ZOEMAIL_DNS_READ']='1'
    if lane in ENGINES:
        require(grant and lane in grant and c.get('deliveryPolicy')=='metered')
    if grant:
        require(c.get('deliveryPolicy')=='metered')
        engine_settings(env,grant,route,business,lane,[password,vault,*keys.values()])
    require(all(isinstance(v,str) and v and not re.search(r"[\r\n\x00']",v) for k,v in env.items() if k!='ZOEMAIL_POSTAL_PUBLIC_KEY'))
    return env

def docker(*args,optional=False):
    r=subprocess.run(['/usr/bin/docker',*args],stdin=subprocess.DEVNULL,capture_output=True,timeout=220)
    if r.returncode and not optional:
        raise RuntimeError('private runtime unavailable')
    return r.stdout.decode().strip()

def required_peers(c):
    required={POSTGRES,'zoebuild-handoff-redis','zoestorage','zoebuild','web','zoemail-directory'}
    if 'publication' in c['features'] or c.get('deliveryPolicy')=='metered':
        required.add('zoemail-ingress')
    return required

def inspect_container(reference):
    state=json.loads(docker('container','inspect',reference))[0]
    require(re.fullmatch(HEX,state['Id']) and state['State']['Running'])
    return state

def resolve_peers(c):
    # A release may supply stable names with approved image pins, or the
    # original exact ID map for the compatibility window. Never fall back.
    if 'peerServices' not in c:
        peers=c['peers']
        require(set(peers)==required_peers(c))
        require(all(re.fullmatch(HEX,identity) for identity in peers.values()))
    else:
        require('peers' not in c and set(c['peerServices'])==required_peers(c))
        peers={}
        for alias,pin in c['peerServices'].items():
            require(set(pin)=={'name','image'} and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}',pin['name']))
            require(re.fullmatch('[a-z0-9./_-]+@sha256:'+HEX,pin['image']))
            state=inspect_container(pin['name'])
            require(state['Name']=='/'+pin['name'] and state['Config']['Image']==pin['image'])
            image=json.loads(docker('image','inspect',pin['image']))[0]
            require(image['Id']==state['Image'] and pin['image'] in image['RepoDigests'])
            peers[alias]=state['Id']
    require(len(set(peers.values()))==len(peers))
    return peers

def save_receipt(path,network_id,peers):
    with tempfile.NamedTemporaryFile(dir=path.parent,mode='w',delete=False) as f:
        json.dump({'network':network_id,'peers':peers},f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,path)

def network(c,route):
    require(re.fullmatch(ROUTE,route))
    peers=resolve_peers(c)
    name='zoemail-private-'+route
    receipt=ROOT/route/'topology.json'
    prior=json.loads(read(receipt)) if receipt.exists() else None
    def inspect_net():
        info=json.loads(docker('network','inspect',name))[0]
        require(info['Internal'] and info['Labels']['zoemail.route']==route and re.fullmatch(HEX,info['Id']))
        if prior:
            require(prior['network']==info['Id'])
        return info
    if not docker('network','inspect',name,optional=True):
        require(not prior)
        docker('network','create','--internal','--label','zoemail.route='+route,name)
    info=inspect_net()
    old=prior['peers'] if prior else {}
    owned=set()
    stale=[]
    for identity,entry in info['Containers'].items():
        if identity in peers.values():
            continue
        if identity in old.values():
            stale.append(identity)
            continue
        require(entry['Name'] in {'zoemail-'+route,'zoemail-'+route+'-worker','zoemail-'+route+'-probe'})
        state=inspect_container(identity)
        require(state['Config']['Image']==IMAGE+c['digest'] and state['Id']==identity)
        labels=state['Config']['Labels']
        if labels.get('zoemail.route')!=route:
            # V2G web has only the revision label. Prove custody before adoption.
            env=ROOT/route/'web.env'
            require('zoemail.route' not in labels and entry['Name']=='zoemail-'+route and
                    labels.get('zoemail.revision')==hashlib.sha256(env.read_bytes()).hexdigest() and
                    any(m['Type']=='bind' and m['Source']==str(env) and m['Destination']=='/run/mail.env'
                        and not m['RW'] for m in state['Mounts']))
        owned.add(identity)
    # Validate the complete desired roster before touching the old one.
    for alias,identity in peers.items():
        state=inspect_container(identity)
        require(state['Id']==identity)
        if identity in info['Containers']:
            aliases=set(state['NetworkSettings']['Networks'][name]['Aliases'] or [])
            require(aliases.intersection(peers)=={alias} and 'zoemail-'+route not in aliases)
    for identity in stale:
        docker('network','disconnect',name,identity)
    # Persist desired identities before connecting. A crash is replayable,
    # including a subsequent approved replacement during the interrupted pass.
    save_receipt(receipt,info['Id'],peers)
    for alias,identity in peers.items():
        if identity not in info['Containers']:
            docker('network','connect','--alias',alias,name,identity)
        state=inspect_container(identity)
        aliases=set(state['NetworkSettings']['Networks'][name]['Aliases'] or [])
        require(state['Id']==identity and aliases.intersection(peers)=={alias} and 'zoemail-'+route not in aliases)
    final=inspect_net()
    require(final['Id']==info['Id'] and set(peers.values())<=set(final['Containers'])<=set(peers.values())|owned)
    return name

def isolated_engine(route,lane,grant):
    name='zoemail-'+lane+'-'+route
    if not docker('network','inspect',name,optional=True):
        docker('network','create','--internal','--label','zoemail.route='+route,name)
    info=json.loads(docker('network','inspect',name))[0]
    target=grant[lane]['container']
    require(info['Internal'] and info['Labels']['zoemail.route']==route and not set(info['Containers'])-{target})
    if target not in info['Containers']:
        alias='listmonk' if lane=='projection' else 'postal-'+lane
        docker('network','connect','--alias',alias,name,target)

def command(c,route,lane,probe=False,revision=''):
    require(re.fullmatch(HEX,c['digest']) and re.fullmatch(ROUTE,route) and lane in LANES)
    name='zoemail-'+route
    worker=lane!='web'
    env=ROOT/route/(lane+'.env')
    args=['run','--label','zoemail.route='+route,'--pull=never','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
          '--user=1000:1000','--pids-limit=192','--memory=768m','--cpus=1','--tmpfs=/tmp:rw,noexec,nosuid,size=32m',
          '--network=zoemail-private-'+route,'--mount',f'type=bind,src={env},dst=/run/mail.env,readonly']
    if probe or worker:
        args+=['--rm','--name',name+('-probe' if probe else '-worker')]
    else:
        require(re.fullmatch(HEX,revision))
        args+=['--label','zoemail.revision='+revision]
        args+=['--detach','--restart=unless-stopped','--name',name]
    if lane=='archive':
        args+=['--mount',f'type=bind,src={ROOT/route/"archive-state"},dst=/run/mail-archive']
    if lane in ('sync','web') and 'mailbox' in c['features']:
        args+=['--mount','type=bind,src=/run/zoemail/clamd.sock,dst=/run/zoemail/clamd.sock,readonly']
    if not probe and (lane=='dns' or ('mailbox' in c['features'] and lane in ('sync','web'))):
        args+=['--network=zoemail-filtered-egress']
    if lane in ENGINES:
        args+=['--network=zoemail-'+lane+'-'+route]
    args+=[IMAGE+c['digest'],'node','--env-file=/run/mail.env']
    if probe:
        return args+['-e',PROBE]
    return args+(['--import','tsx','src/worker.ts'] if worker else
        ['node_modules/next/dist/bin/next','start','--hostname','0.0.0.0','--port','3006'])

def fingerprint(c,grant):
    # Topology is re-attested separately. Replacing a pinned private peer
    # never changes a tenant credential, route or storage namespace.
    config={k:v for k,v in c.items() if k not in ('peers','peerServices','capacity')}
    return hashlib.sha256(json.dumps([config,grant],sort_keys=True,separators=(',',':')).encode()).hexdigest()

def adopt(c,route):
    # Adopt once using the original pinned peers, before swapping the roster.
    # The activation role still has to confirm durable readiness to publish.
    d=ROOT/route
    require('peers' in c and not (d/'active').exists())
    grant=engine_grant(c,route)
    legacy={k:v for k,v in c.items() if k!='capacity'}
    previous=hashlib.sha256(json.dumps([legacy,grant],sort_keys=True,separators=(',',':')).encode()).hexdigest()
    require(read(d/'ready')==previous)
    require(all(re.fullmatch(HEX,read(d/key)) for key in ('database','vault-v1')))
    network(c,route)
    with tempfile.NamedTemporaryFile(dir=d,mode='w',delete=False) as marker:
        marker.write(fingerprint(c,grant))
        marker.flush()
        os.fsync(marker.fileno())
    os.replace(marker.name,d/'prepared')

def capacity(c,route,root=ROOT,meminfo=Path('/proc/meminfo'),disk=None):
    # All limits are mandatory. A failed attempt retains its slot for recovery.
    # Never evict a credential, a live container or a journal to free capacity.
    limits=c['capacity']
    require(set(limits)=={'tenantSlots','networkSlots','reserveMemoryBytes','reserveDiskBytes','maxLoadPerCPU'})
    require(all(type(x) is int and x>0 for x in limits.values()))
    require(re.fullmatch(ROUTE,route))
    owned=[d.name for d in root.iterdir() if re.fullmatch(ROUTE,d.name)]
    require(len(set(owned+[route]))<=limits['tenantSlots'])
    networks=set(docker('network','ls','--format','{{.Name}}').splitlines())
    allocated={x for x in networks if re.fullmatch('zoemail-(private|projection|marketing|transactional)-'+ROUTE,x)}
    planned={'zoemail-private-'+route}
    if c.get('deliveryPolicy')=='metered':
        planned.update('zoemail-'+lane+'-'+route for lane in ENGINES if lane in engine_grant(c,route))
    require(len(allocated|planned)<=limits['networkSlots'])
    available=int(re.search(r'^MemAvailable:\s+(\d+) kB$',meminfo.read_text(),re.M)[1])*1024
    require(available>=limits['reserveMemoryBytes']+2*768*1024**2)
    require((shutil.disk_usage(root).free if disk is None else disk)>=limits['reserveDiskBytes'])
    require(os.getloadavg()[0]<=limits['maxLoadPerCPU']*(os.cpu_count() or 1))

def prepare(c,route,business):
    d=ROOT/route
    cursor=d/'archive-state'
    if not cursor.exists():
        cursor.mkdir(mode=0o700)
        os.chown(cursor,1000,1000)
    require(stat.S_ISDIR(cursor.lstat().st_mode) and cursor.lstat().st_uid==1000)
    grant=engine_grant(c,route)
    lanes=['web','archive',*(lane for lane in ENGINES if lane in grant)]
    if 'mailbox' in c['features']:
        lanes.append('sync')
        require(stat.S_ISSOCK(Path('/run/zoemail/clamd.sock').lstat().st_mode))
    if 'marketing' in c['features']:
        lanes.append('dns')
    if 'sync' in lanes or 'dns' in lanes:
        net=json.loads(docker('network','inspect','zoemail-filtered-egress'))[0]
        require(net['Id']==c['egressNetwork'] and net['Options']['com.docker.network.bridge.enable_icc']=='false')
    for lane in lanes:
        env=settings(c,business,route,lane,read(d/'database'),read(d/'vault-v1'),grant)
        if lane in ENGINES:
            isolated_engine(route,lane,grant)
        with tempfile.NamedTemporaryFile(dir=d,mode='w',delete=False) as f:
            for key,value in env.items():
                f.write(f"{key}='{value}'\n")
            f.flush()
            os.fsync(f.fileno())
            os.fchown(f.fileno(),1000,1000)
        os.replace(f.name,d/(lane+'.env'))
    network(c,route)
    docker(*command(c,route,'web',True))
    name='zoemail-'+route
    current=docker('container','inspect',name,optional=True)
    if current:
        state=json.loads(current)[0]
        require(state['Config']['Labels']['zoemail.revision']==hashlib.sha256((d/'web.env').read_bytes()).hexdigest()
                and state['Config']['Image']==IMAGE+c['digest'] and state['State']['Running'] and
                'zoemail-private-'+route in state['NetworkSettings']['Networks'])
    else:
        docker(*command(c,route,'web',revision=hashlib.sha256((d/'web.env').read_bytes()).hexdigest()))
    # The tenant must still be disabled here. Test process liveness before
    # SQL promotion, never treat a disabled tenant as a healthy user session.
    docker('exec',name,'node','-e',"""(async()=>{
        for(let i=0;i<25;i++){
          try{if((await fetch('http://127.0.0.1:3006/api/live',
             {redirect:'error',signal:AbortSignal.timeout(1000)})).status===204)return;}catch{}
          await new Promise(r=>setTimeout(r,500));
        }
        process.exit(1)
    })()""")
    with tempfile.NamedTemporaryFile(dir=d,mode='w',delete=False) as ready:
        ready.write(fingerprint(c,grant))
        ready.flush()
        os.fsync(ready.fileno())
    os.replace(ready.name,d/'prepared')

if __name__=='__main__':
    try:
        operation,route,value=sys.argv[1:]
        require(os.getuid()==0 and re.fullmatch(ROUTE,route))
        c=json.loads(read(CONFIG))
        if operation in ('reconcile','prepare','run','adopt'):
            guard=(ROOT/route/'network.lock').open('a')
            fcntl.flock(guard,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if operation=='reconcile':
            d=ROOT/route
            require((d/'active').is_file() and read(d/'active')==fingerprint(c,engine_grant(c,route)))
            network(c,route)
        elif operation=='adopt':
            adopt(c,route)
        elif operation=='capacity':
            capacity(c,route)
        elif operation=='prepare':
            prepare(c,route,value)
        else:
            require(operation=='run' and value in LANES[1:] and (ROOT/route/'active').is_file())
            grant=engine_grant(c,route)
            require(read(ROOT/route/'active')==fingerprint(c,grant))
            require((ROOT/route/(value+'.env')).is_file())
            require(value!='sync' or 'mailbox' in c['features'])
            require(value!='dns' or 'marketing' in c['features'])
            network(c,route)
            if value in ENGINES:
                require(value in grant)
                isolated_engine(route,value,grant)
            docker(*command(c,route,value))
    except Exception:
        raise SystemExit('Mail runtime deferred')
