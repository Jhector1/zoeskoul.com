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
import tempfile

ROOT=Path('/var/lib/zoemail/credentials')
CONFIG=Path('/etc/zoemail/directory.json')
HEX=r'[0-9a-f]{64}'
ROUTE=r'[0-9a-f]{32}'
POSTGRES='zoeskoul-postgres17'
IMAGE='ghcr.io/jhector1/zoeskoul-zoemail@sha256:'
LANES=('web','sync','archive','dns')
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

def settings(c,business,route,lane,password,vault):
    require(lane in LANES and re.fullmatch('mail-[A-Za-z0-9_-]{1,123}',business))
    require(hashlib.sha256(business.encode()).hexdigest()[:32]==route)
    require(re.fullmatch(HEX,password) and re.fullmatch(HEX,vault) and password!=vault)
    require(re.fullmatch('[1-9][0-9]{15,19}',c['cluster']))
    features=set(c['features'])
    require(features<={'mailbox','forms','studio','ai','marketing','campaigns'} and
            ('ai' not in features or 'studio' in features) and
            ('campaigns' not in features or {'studio','marketing'}<=features))
    keys=c['channelKeys']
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
                             ('forms','FORMS_ENABLED'),('ai','AI_ENABLED')]:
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
    require(all(isinstance(v,str) and v and not re.search(r"[\r\n\x00']",v) for v in env.values()))
    return env

def docker(*args,optional=False):
    r=subprocess.run(['/usr/bin/docker',*args],stdin=subprocess.DEVNULL,capture_output=True,timeout=220)
    if r.returncode and not optional:
        raise RuntimeError('private runtime unavailable')
    return r.stdout.decode().strip()

def network(c,route):
    name='zoemail-private-'+route
    if not docker('network','inspect',name,optional=True):
        docker('network','create','--internal','--label','zoemail.route='+route,name)
    info=json.loads(docker('network','inspect',name))[0]
    require(info['Internal'] and info['Labels']['zoemail.route']==route)
    peers=c['peers']
    require(set(peers)=={POSTGRES,'zoebuild-handoff-redis','zoestorage','zoebuild','web','zoemail-directory'})
    for alias,identity in peers.items():
        require(re.fullmatch(HEX,identity))
        if identity not in info['Containers']:
            docker('network','connect','--alias',alias,name,identity)
    return name

def command(c,route,lane,probe=False):
    require(re.fullmatch(HEX,c['digest']) and re.fullmatch(ROUTE,route) and lane in LANES)
    name='zoemail-'+route
    worker=lane!='web'
    env=ROOT/route/(lane+'.env')
    args=['run','--pull=never','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges',
          '--user=1000:1000','--pids-limit=192','--memory=768m','--cpus=1','--tmpfs=/tmp:rw,noexec,nosuid,size=32m',
          '--network=zoemail-private-'+route,'--mount',f'type=bind,src={env},dst=/run/mail.env,readonly']
    if probe or worker:
        args+=['--rm','--name',name+('-probe' if probe else '-worker')]
    else:
        args+=['--detach','--restart=unless-stopped','--name',name]
    if lane in ('sync','web') and 'mailbox' in c['features']:
        args+=['--mount','type=bind,src=/run/zoemail/clamd.sock,dst=/run/zoemail/clamd.sock,readonly']
    if not probe and (lane=='dns' or ('mailbox' in c['features'] and lane in ('sync','web'))):
        args+=['--network=zoemail-filtered-egress']
    args+=[IMAGE+c['digest'],'node','--env-file=/run/mail.env']
    if probe:
        return args+['-e',PROBE]
    return args+(['--import','tsx','src/worker.ts'] if worker else
        ['node_modules/next/dist/bin/next','start','--hostname','0.0.0.0','--port','3006'])

def prepare(c,route,business):
    d=ROOT/route
    lanes=['web','archive']
    if 'mailbox' in c['features']:
        lanes.append('sync')
        require(stat.S_ISSOCK(Path('/run/zoemail/clamd.sock').lstat().st_mode))
    if 'marketing' in c['features']:
        lanes.append('dns')
    if len(lanes)>2:
        net=json.loads(docker('network','inspect','zoemail-filtered-egress'))[0]
        require(net['Id']==c['egressNetwork'] and net['Options']['com.docker.network.bridge.enable_icc']=='false')
    for lane in lanes:
        env=settings(c,business,route,lane,read(d/'database'),read(d/'vault-v1'))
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
        require(state['Config']['Image']==IMAGE+c['digest'] and state['State']['Running'] and
                'zoemail-private-'+route in state['NetworkSettings']['Networks'])
    else:
        docker(*command(c,route,'web'))
    (d/'ready').touch(mode=0o600)

if __name__=='__main__':
    try:
        operation,route,value=sys.argv[1:]
        require(os.getuid()==0 and re.fullmatch(ROUTE,route))
        c=json.loads(read(CONFIG))
        if operation=='prepare':
            prepare(c,route,value)
        else:
            require(operation=='run' and value in LANES[1:] and (ROOT/route/'ready').is_file())
            docker(*command(c,route,value))
    except Exception:
        raise SystemExit('Mail runtime deferred')
