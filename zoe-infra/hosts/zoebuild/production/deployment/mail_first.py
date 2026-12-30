"""First-tenant, workspace-only admission through the existing Mail controller."""
import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import socket
from urllib.parse import urlsplit

import checks
import coordinated_database as platform
import coordinated_host_review as review
import coordinated_services as services
from coordinated_fence import EDGE_PATH, Edge
from coordinated_journal import private, digest
import deploy
import mail_current as current
import mail_release as mail
from deploy import require as need

BASELINE = '615e27eeb97aa63fc0320c8a4c5bbc525efd0448'
OWNER = 'cmm4e0fzz000004lbjxylgocg'
PROJECT = 'cmy0lkeh400030jp8oxrp67v5'
BUSINESS = 'mail-' + OWNER
KEY = mail.route({'business': BUSINESS})
PREFIX = 'zoemail-' + KEY
DB = 'listmonk_' + KEY
LOGIN = 'zoe_mail_tenant_' + KEY
EVENTS = 'zoe_mail_events_' + KEY
CONTROL = 'zoemail_control'
PRIVATE = mail.PRIVATE / KEY
RESOURCES = {'mail_v1_'+k for k in ('storage_bytes','mailboxes','audiences','subscribers','contacts')}
PEERS = (services.WEB, services.ACCOUNTS, services.APP)
D = checks.D
ADMIN = 'cmm1lyxhq000004l5b2usfqs0'
MAX_REQUEST_BYTES = 32 * 1024
LIMITS = dict(mail_v1_mailboxes=5,mail_v1_storage_bytes=5_000_000_000,mail_v1_contacts=5000,
              mail_v1_subscribers=5000,mail_v1_audiences=5)


def approval(doc):
    need(set(doc)=={'kind','owner','project','business','administrator','units','expires','outbound','paymentGeneration'} and
         doc['kind']=='complimentary-mail-workspace-v1' and doc['outbound'] is False and
         (doc['owner'],doc['project'],doc['business'])==(OWNER,PROJECT,BUSINESS) and
         re.fullmatch(mail.ID,doc['administrator']) and doc['administrator']!=OWNER,'FIRST_APPROVAL_SCOPE')
    need(type(doc['paymentGeneration']) is int and 0<doc['paymentGeneration']<=2147483647,'PLATFORM_GENERATION')
    units=doc['units']
    need(isinstance(units,dict) and set(units)==RESOURCES and
         all(type(v) is int and 0<v<=9007199254740991 for v in units.values()),'COMPLIMENTARY_LIMITS')
    expires=datetime.strptime(doc['expires'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    need(expires>datetime.now(timezone.utc),'APPROVAL_EXPIRED')
    return dict(business=BUSINESS,owner=OWNER,projects=[PROJECT],features=['workspace','marketing','projection'],
                sites={},suspended=False,sources=['complimentary:'+BUSINESS+':'+k for k in sorted(units)])


def sql_request(doc,mode,cluster,operator='postgres',database='zoeskoul'):
    t=approval(doc)
    raw=json.dumps(doc,sort_keys=True,separators=(',',':'))
    values=dict(mode=mode,cluster=cluster,operator=operator,database=database,business=BUSINESS,owner=OWNER,
                project=PROJECT,approved_sources=json.dumps(t['sources']),first_approval=raw,approval_sha=deploy.sha(raw.encode()))
    need(mode in ('prepare','provision','activate') and all(re.fullmatch(r'[A-Za-z0-9_."{}:, \[\]-]+',v)
         for v in values.values()),'MAIL_REQUEST')
    # Expand the sole reviewed include before passing psql the transaction over stdin.
    script=(mail.SQL/'provision.sql').read_text()
    return ''.join("\\set "+k+" '"+v+"'\n" for k,v in values.items())+script.replace(
        r'\ir first-complimentary.sql',(mail.SQL/'first-complimentary.sql').read_text())


def verify_ledger(info):
    need(info['system_id']==platform.SYSTEM and info['database']=='zoeskoul' and info['version']//10000==17
         and info['read_only']=='on' and not info['replica'],'MAIL_DATABASE')
    checksums,_,historical=runpy.run_path(str(mail.SQL/'staging-ledger.py'))['canonical']()
    expected=Counter((name,value,'applied') for name,value in checksums.items())
    expected[historical,checksums[historical],'rolled_back']+=1
    need(Counter((r['name'],r['checksum'],r['state']) for r in info['migrations'])==expected,'MAIL_LEDGER')


def attest_password(role,verifier):
    need(role in (LOGIN,EVENTS,CONTROL,DB) and re.fullmatch(r'SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+',verifier),'ROLE_SCOPE')
    create=''
    if role==CONTROL:
        create=f"""IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{role}') THEN
          CREATE ROLE zoemail_control LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE
            NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1;
          EXECUTE format('GRANT CONNECT ON DATABASE %I TO zoemail_control',current_database());
          GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO zoemail_control;
        END IF;
        IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='{role}' AND NOT rolinherit AND rolconnlimit=1)
          OR EXISTS(SELECT FROM pg_auth_members WHERE member='{role}'::regrole OR roleid='{role}'::regrole)
        THEN RAISE EXCEPTION 'Control login drift'; END IF;"""
    return f"""DO $guard$ DECLARE current_verifier text;
    BEGIN
      {create}
      SELECT rolpassword INTO STRICT current_verifier FROM pg_authid WHERE rolname='{role}'
       AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls);
      IF current_verifier IS NULL THEN
        ALTER ROLE {role} PASSWORD '{verifier}';
      ELSIF current_verifier<>'{verifier}' THEN RAISE EXCEPTION 'Mail credential conflict'; END IF;
    END $guard$;"""


ORIGIN='https://'+mail.MAIL
CENTRAL=dict(ZOESKOUL_ACCOUNTS_CENTRAL_PROD='true',ZOESKOUL_ACCOUNTS_CENTRAL_STAGING='false',
             ZOESKOUL_ACCOUNTS_CENTRAL_DEV='false',ZOESKOUL_ACCOUNTS_ENTRY_ENABLED='true',
             ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY='reauthenticate',
             ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN='https://zoeskoul.com',
             ZOESKOUL_ACCOUNTS_ORIGIN='https://accounts.zoeskoul.com')
ROLES=(CONTROL,LOGIN,EVENTS,DB)


def save_once(path,data,uid=0):
    """Never replace a credential or adopt an unrelated file on retry."""
    if not os.path.lexists(path):
        tmp=path.with_name('.'+path.name+'-'+secrets.token_hex(8))
        with tmp.open('xb') as f:
            os.fchmod(f.fileno(),0o600)
            f.write(data)
            f.flush()
            if os.geteuid()==0 or os.fstat(f.fileno()).st_uid!=uid:
                os.fchown(f.fileno(),uid,uid)
            os.fsync(f.fileno())
        os.link(tmp,path)
        tmp.unlink()
        fd=os.open(path.parent,os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    mail.protected(path,uid)
    need(path.read_bytes()==data,'FIRST_FILE_DRIFT:'+path.name)


def vault(directory):
    path=directory/'keys.json'
    if not path.exists():
        values={k:secrets.token_hex(32) for k in (*ROLES,'installer','auth','workspace')}
        save_once(path,json.dumps(dict(values=values,verifiers={k:platform.scram(values[k]) for k in ROLES})).encode())
    private(path)
    data=deploy.read(path)
    values=data['values']
    need(len(set(values.values()))==len(values) and all(re.fullmatch('[0-9a-f]{64}',v) for v in values.values()),'KEY_STORE')
    return values,data['verifiers']


def as_env(values):
    need(all(re.fullmatch('[A-Z0-9_]+',k) and not re.search(r"['\r\n\x00]",v) for k,v in values.items()),'ENV_SYNTAX')
    return ''.join(f"{k}='{v}'\n" for k,v in sorted(values.items())).encode()


def credentials(values,redis,r2):
    url=urlsplit(redis)
    need(url.scheme=='redis' and url.hostname in ('zoebuild-handoff-redis','build-handoff-redis',services.REDIS) and url.port in (None,6379) and url.path in ('','/0')
         and url.password and not url.query and not url.fragment,'HANDOFF_REDIS')
    redis=url._replace(path='/0',netloc=url.netloc.rsplit('@',1)[0]+'@zoebuild-handoff-redis:6379').geturl()
    need(r2.name=='zoemail-r2.json' and r2.resolve()==r2,'R2_SCOPE')
    mail.protected(r2)
    need(json.loads(r2.read_bytes())['bucket']=='zoemail-r2','MAIL_BUCKET')
    save_once(PRIVATE/'zoemail-r2.json',r2.read_bytes(),1000)
    settings=dict(CENTRAL,AUTH_URL=ORIGIN,AUTH_SECRET=values['auth'],ZOESKOUL_MAIL_ORIGIN=ORIGIN,
                  ZOESKOUL_TRUSTED_BROWSER_ORIGINS=ORIGIN,ZOESKOUL_BUILD_HANDOFF_REDIS_URL=redis,
                  DATABASE_URL=f"postgresql://{LOGIN}:{values[LOGIN]}@{review.PG}:5432/zoeskoul")
    for lane in ('mail','projection','archive'):
        save_once(PRIVATE/(lane+'.env'),as_env(dict(settings,ZOEMAIL_WORKSPACE_SECRET=values['workspace'])
                  if lane=='mail' else settings),1000)
    save_once(PRIVATE/'installer.password',(values['installer']+'\n').encode())
    save_once(PRIVATE/'listmonk.toml',f"""[app]
address="0.0.0.0:9000"
[db]
host="{review.PG}"
port=5432
user="{DB}"
database="{DB}"
password="{values[DB]}"
ssl_mode="require"
max_open=3
max_idle=1
max_lifetime="60s"
""".encode(),1000)
    # The control credential is an attestation login, never a tenant or DDL superuser.
    # Use the existing PG container network namespace, with no host-published DB port.
    service=f"[{CONTROL}]\nhost=127.0.0.1\nport=5432\ndbname=zoeskoul\nuser={CONTROL}\npassword={values[CONTROL]}\nsslmode=require\n"
    save_once(mail.PRIVATE/'pg_service.conf',service.encode())
    scanner=mail.PRIVATE/'clamd.conf'
    if not os.path.lexists(scanner):
        save_once(scanner,mail.scanner_bytes())
    mail.scanner_config(scanner,install=True)
    socket_dir=Path('/run/zoemail')/KEY
    if not socket_dir.exists():
        socket_dir.mkdir(mode=0o700,parents=True)
        os.chown(socket_dir,1000,1000)


def peer_sql(database,script):
    need(database in ('postgres',DB,'zoeskoul'),'DB_SCOPE')
    return platform.command(D+['exec','-i','-u','postgres','-e','PGOPTIONS=-c statement_timeout=90000 -c lock_timeout=5000',
        review.PG,'psql','-XAtqw','-v','ON_ERROR_STOP=1','-d',database],script.encode(),150).decode().strip()


def in_network(name):
    pid=mail.run(D+['inspect','--format','{{.State.Pid}}',name])
    need(pid.isdigit() and int(pid)>1,'CONTAINER_PID')
    return ['nsenter','--target',pid,'--net','--']


def configure_logins(verifiers):
    # Use only the existing operator peer for DDL. The protected control login
    # checks the actual PG service independently before provisioning the tenant.
    platform.psql(attest_password(CONTROL,verifiers[CONTROL]),True)
    identity=mail.run(in_network(review.PG)+['psql','-XAtwq','service=zoemail_control','-c',
        "SELECT session_user||':'||current_database()||':'||system_identifier::text FROM pg_control_system()"])
    need(identity==CONTROL+':zoeskoul:'+platform.SYSTEM,'CONTROL_SERVICE')
    peer_sql('postgres',f"\\set cluster {platform.SYSTEM}\n\\set name {DB}\n"+(mail.SQL/'listmonk-db.sql').read_text())
    platform.psql('BEGIN;\n'+''.join(attest_password(r,verifiers[r]) for r in (LOGIN,EVENTS,DB))+
                  '\nGRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO '+LOGIN+'; GRANT CONNECT ON DATABASE zoeskoul TO '+LOGIN+', '+EVENTS+';\nCOMMIT;',True)


def list_sql(database,*args):
    need(database==DB,'LIST_SCOPE')
    if args[0]=='-f':
        need(Path(args[1])==mail.SQL/'listmonk-role.sql','LIST_ROLE_FILE')
        return peer_sql(database,'SET ROLE '+DB+';\n'+Path(args[1]).read_text())
    need(args[0]=='-c' and args[1].startswith('SELECT '),'LIST_QUERY')
    return peer_sql(database,args[1])


def workspace_spec(req,tenant,binary):
    # Only installed digests. The first release has no accepted predecessor.
    m={k:req[k] for k in ('source','mail','clamd','listmonk','previous','rollbackSource')}
    need(m['source']==BASELINE and all(re.fullmatch('[a-f0-9]{64}',m[k]) for k in ('mail','clamd','listmonk')),'FIRST_IMAGE_PIN')
    m.update(cluster=platform.SYSTEM,tenants=[tenant])
    mail.validate(m)
    spec=mail.compose(m,tenant,binary)
    keep={'zoemail','zoemail-archive','zoemail-projection','listmonk','clamd'}
    spec['services']={n:s for n,s in spec['services'].items() if n in keep}
    need(set(spec['services'])==keep,'FIRST_SERVICES')
    for n,s in spec['services'].items():
        if n.startswith('zoemail'):
            env=s['environment']
            for flag in ('SEND_ENABLED','TEST_SEND_ENABLED','DELIVERY_ENABLED','RECEIPTS_ENABLED','CAMPAIGNS_ENABLED',
                         'AI_ENABLED','FORMS_ENABLED','DNS_READ','MAILBOX_ENABLED','SYNC_ENABLED','PUBLICATION'):
                env['ZOEMAIL_'+flag]='0'
            need(env['ZOEMAIL_LANE'] in ('','projection','archive'),'NO_DISPATCH')
    networks={k for s in spec['services'].values() for k in s.get('networks',{})}
    spec['networks']={k:v for k,v in spec['networks'].items() if k in networks}
    return m,spec


def inspect(name):
    return json.loads(mail.run(D+['container','inspect',name]))[0]


def attach_networks(spec,verify=False):
    # No route to a general-purpose bridge. Web reaches the dedicated Mail
    # alias through its persisted Compose overlay, never through the public DNS.
    upstream={'mail_db':(review.PG,review.PG),'list_db':(review.PG,review.PG),
              'mail_identity':(services.REDIS,'zoebuild-handoff-redis'),
              'mail_ingress':(services.EDGE,None),'mail_projection':None,'mail_egress':None}
    need(set(spec['networks'])==set(upstream),'PRIVATE_NETWORK_SET')
    existing=set(mail.run(D+['network','ls','--format','{{.Name}}']).splitlines())
    for scope,net in spec['networks'].items():
        name=net['name']
        need(name==PREFIX+'-'+scope and net['external'],'PRIVATE_NETWORK')
        if name not in existing:
            need(not verify,'MISSING_NETWORK')
            mail.run(D+['network','create','--internal','--driver','bridge','--label','zoemail.tenant='+KEY,
                        '--label','zoemail.scope='+scope,name])
        row=json.loads(mail.run(D+['network','inspect',name]))[0]
        labels=row.get('Labels') or {}
        need(row['Internal'] and row['Driver']=='bridge' and labels.get('zoemail.tenant')==KEY and
             labels.get('zoemail.scope')==scope,'PRIVATE_NETWORK_DRIFT')
        peer=upstream[scope]
        allowed={PREFIX+'-'+n+'-1' for n,s in spec['services'].items() if scope in s.get('networks',{})}
        if peer:
            allowed.add(peer[0])
        if scope=='mail_ingress':
            allowed.add(services.WEB)
        members={c['Name'] for c in (row.get('Containers') or {}).values()}
        need(members<=allowed and (not verify or members==allowed),'UNREVIEWED_NETWORK_PEER')
        if peer:
            container,alias=peer
            if container not in members:
                need(not verify,'MISSING_NETWORK_PEER')
                mail.run(D+['network','connect']+(['--alias',alias] if alias else [])+[name,container])
            endpoint=inspect(container)['NetworkSettings']['Networks'][name]
            need(endpoint['NetworkID']==row['Id'] and (not alias or alias in (endpoint.get('Aliases') or [])),
                 'NETWORK_ALIAS_DRIFT')


def routing(name,env,key):
    need(name in PEERS and env.get('NODE_ENV')=='production' and not env.get('ZOEMAIL_RUNTIME_LOGIN')
         and env.get('ZOEMAIL_LOCAL')!='1' and env.get('ZOEMAIL_STAGING_ENABLED')!='1','CENTRAL_PEER')
    for k,v in CENTRAL.items():
        need(env.get(k,v)==v,'CENTRAL_ORIGIN_DRIFT')
    if name!=services.APP:
        need(env.get('ZOESKOUL_ACCOUNTS_CENTRAL_PROD')=='true','ACCOUNTS_DISABLED')
    origins=[o for o in re.split(r'[\s,]+',env.get('ZOESKOUL_TRUSTED_BROWSER_ORIGINS','')) if o]
    if ORIGIN not in origins:
        origins.append(ORIGIN)
    values=dict(CENTRAL,ZOESKOUL_MAIL_ORIGIN=ORIGIN,ZOESKOUL_TRUSTED_BROWSER_ORIGINS=','.join(origins),
                ZOEMAIL_PRODUCTION_ENABLED='1')
    if name==services.WEB:
        values.update(ZOEMAIL_WORKSPACE_ENABLED='1',ZOEMAIL_WORKSPACE_ROUTES=json.dumps(
            [dict(route=KEY,projects=[PROJECT],secret=key)],separators=(',',':')))
    if name==services.APP:
        # Embedded Builder uses the existing authenticated Web handoff exclusively.
        values.update(ZOEMAIL_AI_ENABLED='0',ZOEMAIL_FORMS_ENABLED='0')
    for k,v in env.items():
        if k.startswith('ZOEMAIL_') and v not in ('0','',values.get(k)):
            raise RuntimeError('EXISTING_MAIL_DELEGATION')
    return values


def peer_plan(name,settings,key,directory):
    row=inspect(name)
    need(services.healthy(row),'PEER_UNHEALTHY')
    labels=row['Config']['Labels']
    spec,env_files=current.compose_spec(labels)
    path=directory/(name+'.mail.json')
    installed=spec['compose_files'][-1]==str(path)
    if installed:
        spec['compose_files'].pop()
    files=spec['compose_files']
    need(files and str(path) not in files,'PEER_SOURCE')
    if set(settings)=={'image','envFile'}:  # Original exact-release request.
        env_files=[settings['envFile']]
        private(Path(env_files[0]))
    else:
        need(set(settings)=={'image','envFiles'} and settings['envFiles']==env_files,'PEER_ENV_SOURCE')
    ref=settings['image']
    repo={services.ACCOUNTS:'accounts',services.WEB:'web',services.APP:'zoebuild'}[name]
    need(re.fullmatch('ghcr.io/jhector1/zoeskoul-'+repo+'@sha256:[0-9a-f]{64}',ref) and
         mail.run(D+['image','inspect','--format','{{.Id}}',ref])==row['Image'],'PEER_IMAGE')
    env=review.env_map(row)
    desired=routing(name,env,key)
    service=spec['service']
    override={'image':ref,'environment':desired}
    overlay={'services':{service:override}}
    if name==services.WEB:
        overlay['networks']={'zoemail_first':{'external':True,'name':PREFIX+'-mail_ingress'}}
        override['networks']={'zoemail_first':None}
    save_once(path,json.dumps(overlay,sort_keys=True).encode())
    base=current.compose_command(spec,env_files)
    cmd=base+['-f',str(path)]
    def config(args):
        return json.loads(mail.run(args+['config','--format','json']))
    prior=config(base)
    target=config(cmd)
    # Match every non-Mail setting, including Payments generation and mounts.
    expected=prior['services'][service]
    expected['image']=ref
    expected['environment'].update(desired)
    if name==services.WEB:
        expected['networks']['zoemail_first']=None
    need(target['services'][service]==expected and not expected.get('build') and not expected.get('privileged'),
         'PEER_CONFIG_DELTA')
    nets={target['networks'][k]['name'] for k in expected['networks']}
    attached=set(row['NetworkSettings']['Networks'])
    need(nets==attached|({PREFIX+'-mail_ingress'} if name==services.WEB else set()),'PEER_NETWORK_DRIFT')
    need(all(env.get(k)==v for k,v in expected['environment'].items() if k not in desired),'PEER_ENV_DRIFT')
    def verify_hash(args,container):
        need(current.config_hash(args,service)==container['Config']['Labels']['com.docker.compose.config-hash'],
             'PEER_COMPOSE_DRIFT')
    verify_hash(cmd if installed else base,row)
    def apply():
        if not installed:
            need(inspect(name)['Id']==row['Id'],'PEER_REPLACED')
            mail.run(cmd+['up','-d','--no-build','--no-deps','--pull','never','--wait','--wait-timeout','150',service])
        new=inspect(name)
        verify_hash(cmd,new)
        updated=review.env_map(new)
        need(services.healthy(new) and updated=={**env,**desired} and new['Image']==row['Image'] and
             set(new['NetworkSettings']['Networks'])==nets,'PEER_UNVERIFIED')
    if installed:
        need(all(env.get(k)==v for k,v in desired.items()),'PEER_ROUTE_DRIFT')
    return apply,env,installed


def rewrite_site(raw,tenant):
    # Replace only the exact dedicated vhost. Keep the existing certificate
    # and key references byte-for-byte. Never synthesize a second site.
    text=raw.decode()
    starts=list(re.finditer(r'(?m)^(?:https://)?mail\.zoeskoul\.com\s*\{[ \t]*$',text))
    need(len(starts)==1,'MAIL_SITE_COUNT')
    start=starts[0].start()
    end=re.search(r'(?m)^}[ \t]*$',text[starts[0].end():])
    need(end,'MAIL_SITE_END')
    stop=starts[0].end()+end.end()
    old=text[start:stop]
    need(not re.search(r'(?m)^[^ \t#\n}].*\{[ \t]*$',old.split('\n',1)[1]),'AMBIGUOUS_MAIL_SITE')
    tls=re.findall(r'(?m)^[ \t]*tls[ \t]+(/[a-zA-Z0-9_./-]+)[ \t]+(/[a-zA-Z0-9_./-]+)[ \t]*$',old)
    need(len(tls)==1 and all('..' not in p.split('/') for p in tls[0]),'ORIGIN_CERTIFICATE_REQUIRED')
    fragment,_=mail.ingress([tenant])
    fragment=fragment.replace('    log {\n        output discard\n    }','    log_skip')
    fragment=fragment.replace('    log_skip','    tls '+' '.join(tls[0])+'\n    log_skip')
    fragment=fragment.replace('    respond 404',f'''    @firstEntry {{
        method GET
        path /
    }}
    redir @firstEntry /t/{KEY} 303
    respond 404''')
    return (text[:start]+fragment.rstrip()+text[stop:]).encode(),tls[0][0]


class MailSite(Edge):
    def __init__(self,tenant,request,directory):
        self.args=D+['exec','-i',services.EDGE]
        info=review.edge_file([inspect(services.EDGE)])
        need(info['path']==str(EDGE_PATH),'EDGE_PATH')
        if directory is None:
            original=EDGE_PATH.read_bytes()
            request['caddySha256']=info['sha256']
        else:
            path=directory/'Caddyfile.before'
            if not path.exists():
                need(info['sha256']==request['caddySha256'],'EDGE_ORIGINAL')
                save_once(path,EDGE_PATH.read_bytes())
            private(path)
            original=path.read_bytes()
        need(deploy.sha(original)==request['caddySha256'],'EDGE_BACKUP')
        new,cert=rewrite_site(original,tenant)
        need(new!=original,'EDGE_ALREADY_MANAGED')
        self.raw={'before':original,'after':new}
        self.pins={}
        for state,raw in self.raw.items():
            adapted=json.loads(platform.command(self.args+['caddy','adapt','--validate','--adapter','caddyfile','--config','-'],raw))
            self.pins[state]=digest(adapted)
        pem=platform.command(self.args+['cat',cert])
        der=platform.command(['openssl','x509','-outform','DER'],pem)
        if directory is None:
            request['certificateSha256']=deploy.sha(der)
        self.cert=request['certificateSha256']
        need(deploy.sha(der)==self.cert,'ORIGIN_CERT_PIN')
        platform.command(['openssl','x509','-checkend','86400','-noout'],pem)
        need(b'does match certificate' in platform.command(['openssl','x509','-checkhost',mail.MAIL,'-noout'],pem),
             'ORIGIN_CERT_HOST')
        need(self.state() in (('before','before'),('after','before'),('after','after')),'EDGE_DRIFT')

    def activate(self):
        if self.state()!=('after','after'):
            self.change('before','after')
        need(self.state()==('after','after'),'EDGE_RELOAD')
        self.verify_live()

    def verify_live(self):
        live=platform.command(in_network(services.EDGE)+['openssl','s_client','-connect','127.0.0.1:443',
                              '-servername',mail.MAIL,'-showcerts'],timeout=15)
        need(deploy.sha(platform.command(['openssl','x509','-outform','DER'],live))==self.cert,'ORIGIN_LIVE_CERT')


def release_proof(binding):
    # The container records include ordered Compose histories. The file map
    # binds every input path to its content, including all rollout receipts.
    proof=dict(binding)
    proof['containersSha256']=digest(proof.pop('containers'))
    proof['filesSha256']=digest(proof.pop('files'))
    return proof


def bounded_request(raw):
    need(0<len(raw)<=MAX_REQUEST_BYTES,'REQUEST_SIZE')
    return raw


def request_bytes(req):
    raw=json.dumps(req,sort_keys=True,separators=(',',':'),allow_nan=False).encode()+b'\n'
    return bounded_request(raw)


def read_request(path):
    private(path)
    with path.open('rb') as stream:
        return bounded_request(stream.read(MAX_REQUEST_BYTES+1))


def admission(raw,signature,signers):
    def unique(items):
        need(len(dict(items))==len(items),'DUPLICATE_SETTING')
        return dict(items)
    req=json.loads(bounded_request(raw),object_pairs_hook=unique)
    need(set(req)-{'currentRelease'}=={'approval','source','previous','rollbackSource','mail','listmonk','clamd','caddySha256','certificateSha256',
                    'services','r2','releaseSha256'} and set(req['services'])==set(PEERS),'FIRST_REQUEST')
    tenant=approval(req['approval'])
    need(re.fullmatch('[0-9a-f]{40}',req['rollbackSource']) and req['source']==BASELINE
         and req['previous']!=req['mail'],'RECOVERY_CANDIDATE')
    for field in ('mail','previous','listmonk','clamd','caddySha256','certificateSha256','releaseSha256'):
        need(re.fullmatch('[0-9a-f]{64}',req[field]),'REVIEWED_DIGEST')
    if 'currentRelease' in req:
        approved_scope(req['approval'])
    private(signers)
    private(signature)
    platform.command(['ssh-keygen','-Y','verify','-f',str(signers),'-I',req['approval']['administrator'],
                      '-n','zoemail-first','-s',str(signature)],raw)
    return req,tenant


def approved_scope(doc):
    need(doc['units']==LIMITS and doc['administrator']==ADMIN and doc['paymentGeneration']==2 and
         datetime.strptime(doc['expires'],'%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
         <=datetime.now(timezone.utc)+timedelta(days=365),'APPROVED_ALLOCATION')


def current_binding(req,directory,resume):
    info=review.sql(review.DB_SQL)
    verify_ledger(info)
    need(info['version']==170012,'CURRENT_DATABASE_VERSION')
    need(review.sql("""SELECT json_build_object('payment',EXISTS(
      SELECT FROM public."PaymentAuthority" WHERE domain='platform' AND owner='payment'
      AND generation=2 AND environment='live'),'tls',current_setting('ssl')='on')""")
      ==dict(payment=True,tls=True),'CURRENT_DATABASE_AUTHORITY')
    binding,routes=current.rollout(BASELINE,PEERS,inspect,directory,resume)
    binding.update(database=info['database'],cluster=info['system_id'],version=info['version'],
                   migrations=digest(info['migrations']),source=BASELINE,host=socket.gethostname(),
                   historicalSha256=req['releaseSha256'])
    return binding,routes


def check_release(req,release_path,preparing=False):
    private(release_path)
    need(deploy.sha(release_path.read_bytes())==req['releaseSha256'],'PLATFORM_RELEASE_PIN')
    release=deploy.manifest(release_path)
    need(release['HOSTS']['web'][1]==socket.gethostname() and release['PLATFORM_SYSTEM_ID']==platform.SYSTEM,'FIRST_HOST')
    git=['git','-C',str(mail.ROOT)]
    rev=mail.run(git+['rev-parse','HEAD'])
    need(mail.run(git+['branch','--show-current'])=='main' and rev==mail.run(git+['rev-parse','refs/remotes/origin/main'])
         and not mail.run(git+['status','--porcelain']),'VERIFIED_MAIN_REQUIRED')
    # A controller-only commit must not invalidate the already installed runtime.
    need(req['source']==BASELINE,'MAIN_SOURCE')
    mail.run(git+['merge-base','--is-ancestor',BASELINE,rev])
    mail.run(git+['merge-base','--is-ancestor',req['rollbackSource'],BASELINE])
    paths=mail.run(git+['diff','--name-only',BASELINE,rev]).splitlines()
    need(all(p.startswith(('docs/zoemail/','zoe-infra/hosts/zoebuild/production/deployment/',
                           'packages/platform-server/scripts/zoemail/')) for p in paths),'APPLICATION_CHANGED')
    verified=req
    if preparing or 'currentRelease' in req:
        mail.run(git+['merge-base','--is-ancestor',release['SHA'],rev])
        approved_scope(req['approval'])
        directory=deploy.BASE/'mail'/KEY
        resume=not preparing and (directory/'state.json').exists()
        binding,routes=current_binding(req,directory,resume)
        proof=release_proof(binding)
        if preparing:
            verified=dict(req,currentRelease=proof,services=routes)
        else:
            # Previously signed inline requests still require the full live binding.
            need(req['currentRelease'] in (proof,binding) and req['services']==routes,'CURRENT_RELEASE_DRIFT')
            # Give recovery the reconstructed inputs without changing the signed request.
            verified=dict(req,currentRelease=binding)
    else:
        need(release['SHA'] in (rev,BASELINE),'MAIN_SOURCE')
    checks.configure(release)
    return rev,verified


def validate_target(doc,initial):
    data=review.sql(f"""SELECT json_build_object(
       'tls',current_setting('ssl')='on',
       'roles',(SELECT count(*) FROM pg_roles WHERE rolname IN ('zoe_mail_runtime','zoe_mail_outbox')
         AND NOT (rolcanlogin OR rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)),
       'business',(SELECT count(*) FROM "PlatformBusiness" WHERE "ownerId"='{OWNER}'),
       'tenants',(SELECT count(*) FROM "MailTenant"),
       'logins',(SELECT count(*) FROM pg_roles WHERE rolname IN ('{LOGIN}','{EVENTS}','{DB}','{CONTROL}')),
       'list_db',EXISTS(SELECT FROM pg_database WHERE datname='{DB}'),
       'administrator',EXISTS(SELECT FROM "User" u JOIN "Account" a ON a."userId"=u.id
         WHERE u.id='{doc['administrator']}' AND 'admin'=ANY(u.roles) AND a.provider='keycloak'),
       'enabled',EXISTS(SELECT FROM "MailTenant" WHERE id='{BUSINESS}' AND enabled),
       'other',EXISTS(SELECT FROM "MailTenant" WHERE id<>'{BUSINESS}'),
       'grants',(SELECT count(*) FROM "PlatformResourceGrant" WHERE "userId"='{OWNER}' AND left(resource::text,8)='mail_v1_')
    )""")
    need(data['tls'] and data['roles']==2 and data['administrator'] and not data['other'],'FIRST_AUTHORITY_OR_TLS')
    if initial:
        need(not any(data[k] for k in ('business','tenants','logins','list_db','grants')),'FIRST_ALREADY_OWNED')
    return data


def verify_runtime():
    sql=f"""BEGIN;
    SET LOCAL SESSION AUTHORIZATION {LOGIN};
    SELECT session_user='{LOGIN}' AND current_user=session_user AND
      row_security_active('public."MailTenant"') AND row_security_active('public."MailPublication"')
      AND row_security_active('public."MailPrivateObject"') AND NOT has_any_column_privilege('"User"','SELECT,UPDATE')
      AND NOT has_any_column_privilege('"PlatformResourceGrant"','SELECT,INSERT,UPDATE')
      AND public.mail_bound_project('{BUSINESS}','{PROJECT}') AND
      public.mail_owner_epoch('{BUSINESS}','{PROJECT}','{OWNER}') IS NOT NULL
      AND EXISTS(SELECT FROM public.mail_context('{BUSINESS}','{OWNER}')
          WHERE rights @> '[["workspace","{BUSINESS}","mail.open"]]'::jsonb
          AND (limits->>'mail_v1_storage_bytes')::bigint>0 AND (limits->>'mail_v1_mailboxes')::bigint>0);
    ROLLBACK;"""
    need(platform.psql(sql,True)=='t','FIRST_RUNTIME_SCOPE')


def bound_backup(req,directory,request_hash):
    # This additional file is part of the canonical backup manifest, alongside
    # the actual Compose inputs and verified PG dump. Never edit the old manifest.
    binding=req['currentRelease']
    receipt=directory/'current-release.json'
    save_once(receipt,json.dumps(dict(requestSha256=request_hash,release=binding),sort_keys=True).encode())
    pins={**binding['files'],str(receipt):checks.file_digest(receipt)}
    paths=set(checks.CONFIGS['web'])|set(pins)|{str(EDGE_PATH)}
    for name in PEERS:
        paths.add(str(directory/(name+'.mail.json')))
    pins.update({p:checks.file_digest(Path(p)) for p in paths if p not in pins})
    need(all(pins.values()),'CURRENT_BACKUP_SOURCE')
    previous=checks.CONFIGS
    try:
        checks.CONFIGS={**previous,'web':pins}
        result=checks.backup('web')
        deploy.verify_backup('web',result)
    finally:
        checks.CONFIGS=previous
    records=deploy.read(Path(result)/'manifest.json')
    need({r['source']:r['sha256'] for r in records if 'source' in r}==pins,'CURRENT_BACKUP_COVERAGE')
    need(current_binding(req,directory,True)==(binding,req['services']),'CURRENT_RELEASE_CHANGED')
    return result


def run_first(req,tenant,directory,revision,request_hash):
    path=directory/'state.json'
    retained=directory/'retained.json'
    state=deploy.read(path) if path.exists() else {'phases':{},'plan':request_hash,'revision':revision,'status':'new'}
    need(state['plan']==request_hash and state['revision']==revision,'FIRST_REPLAY_CONFLICT')
    initial=state['status']=='new'
    history=deploy.read(retained) if retained.exists() else {}
    target=dict(source=req['source'],digest=req['mail'])
    need(not history or (not initial and history.get('current')==target and not history.get('previous')),'RELEASE_HISTORY')
    verify_ledger(review.sql(review.DB_SQL))
    observation=validate_target(req['approval'],initial or not state.get('backups'))
    need(not observation['enabled'] or state.get('enabled') or 'activate-workspace' in state['phases'],
         'UNEXPECTED_ACTIVATION')
    if state.get('enabled') or state['status']=='complete':
        need(observation['enabled'],'TENANT_REVOKED')
    site=MailSite(tenant,req,directory)
    m,spec=workspace_spec(req,tenant,D+['compose'])
    for name in ('zoemail','clamd','listmonk'):
        image=spec['services'][name]['image']
        refs=json.loads(mail.run(D+['image','inspect','--format','{{json .RepoDigests}}',image]))
        need(image in refs,'FIRST_IMAGE_UNAVAILABLE')
    image=spec['services']['zoemail']['image']
    need(mail.run(D+['image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',image])==
         m['source'],'FIRST_REVISION')
    recovery=image.split('@')[0]+'@sha256:'+m['previous']
    need(recovery in json.loads(mail.run(D+['image','inspect','--format','{{json .RepoDigests}}',recovery]))
         and mail.run(D+['image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',
                         recovery])==m['rollbackSource'],'RECOVERY_IMAGE_UNAVAILABLE')
    next_history=mail.next_release(m,history,'activate')
    existing=set(mail.run(D+['ps','-a','--filter','label=com.docker.compose.project='+PREFIX,
                             '--format','{{.Names}}']).splitlines())
    need(not existing or ('passive-engine' in state['phases'] and
         existing<={PREFIX+'-'+n+'-1' for n in spec['services']}),'FIRST_CONTAINER_CONFLICT')
    need(initial or (directory/'keys.json').exists(),'MISSING_KEY_STORE')
    values,verifiers=vault(directory)
    peers={name:peer_plan(name,req['services'][name],values['workspace'],directory) for name in PEERS}
    redis=peers[services.WEB][1]['ZOESKOUL_BUILD_HANDOFF_REDIS_URL']
    need(str(req['approval']['paymentGeneration'])==peers[services.WEB][1]['PAYMENT_PLATFORM_GENERATION'],
         'PLATFORM_GENERATION_DRIFT')
    need(redis==peers[services.ACCOUNTS][1]['ZOESKOUL_BUILD_HANDOFF_REDIS_URL'],'REDIS_DRIFT')
    need(peers[services.APP][1]['ZOESKOUL_BUILD_HANDOFF_SECRET']==peers[services.WEB][1]['ZOESKOUL_BUILD_HANDOFF_SECRET']
         and len(peers[services.WEB][1]['ZOESKOUL_BUILD_HANDOFF_SECRET'])>=48,'BUILDER_HANDOFF')
    plan=directory/'first.compose.json'
    save_once(plan,json.dumps(spec,sort_keys=True).encode())
    cmd=D+['compose','--env-file','/dev/null','-p',PREFIX,'-f',str(plan)]
    def phase(label,fn):
        return deploy.phase(state,path,label,fn)
    def business(mode):
        approval(req['approval'])
        platform.psql(sql_request(req['approval'],mode,platform.SYSTEM),True)
    def verify_services():
        for n,s in spec['services'].items():
            row=inspect(PREFIX+'-'+n+'-1')
            networks={spec['networks'][k]['name'] for k in s.get('networks',{})}
            if n=='clamd':
                need(row['HostConfig']['NetworkMode']=='none','SCANNER_NETWORK')
                networks={'none'}
            need(services.healthy(row) and row['Config']['Image']==s['image'] and
                 not row['HostConfig'].get('PortBindings') and
                 set(row['NetworkSettings']['Networks'])==networks,
                 'FIRST_SERVICE_DRIFT')
            if n.startswith('zoemail'):
                need(s['environment'].items()<=review.env_map(row).items(),'FIRST_LANE_DRIFT')
        names=set(mail.run(D+['ps','--filter','label=com.docker.compose.project='+PREFIX,
                              '--format','{{.Names}}']).splitlines())
        need(names=={PREFIX+'-'+n+'-1' for n in spec['services']},'UNEXPECTED_MAIL_SERVICE')
    if state.get('backups') and 'currentRelease' in req:
        need(state.get('currentReleaseSha256')==digest(req['currentRelease']),'BACKUP_RELEASE_DRIFT')
    for saved in state.get('backups',[]):
        manifest=Path(saved)/'manifest.json'
        need(deploy.sha(manifest.read_bytes())==state['backupPins'][saved],'BACKUP_MANIFEST_DRIFT')
        for entry in deploy.read(manifest):
            copy=manifest.parent/entry['backup']
            need(copy.parent==manifest.parent and not copy.is_symlink() and
                 checks.file_digest(copy)==entry['sha256'],'BACKUP_CONTENT_DRIFT')
    if state['status']=='complete':
        need(state.get('backups') and state['recoveryCandidate']==recovery,'FIRST_BACKUP_MISSING')
        mail.preflight(D,m,tenant,spec,list(spec['services']),False)
        need(history.get('current')==target and site.state()==('after','after'),'FIRST_RECEIPT_DRIFT')
        business('prepare')  # verifies the original signed grants without replacing them
        verify_runtime()
        verify_services()
        attach_networks(spec,verify=True)
        for _,env,installed in peers.values():
            need(installed and env.get('ZOEMAIL_PRODUCTION_ENABLED')=='1','FIRST_PEER_DISABLED')
        site.activate()
        print('MAIL_FIRST=VERIFIED')
        return
    # Preserve every backup receipt. A retry after a partially loaded edge
    # gets a fresh snapshot without overwriting the original recovery point.
    state.update(status='running',action='first',route=KEY,recoveryCandidate=recovery)
    def backup():
        if 'currentRelease' in req:
            result=bound_backup(req,directory,request_hash)
            state['currentReleaseSha256']=digest(req['currentRelease'])
        else:
            result=checks.backup('web')
            deploy.verify_backup('web',result)
        state.setdefault('backupPins',{})[result]=deploy.sha((Path(result)/'manifest.json').read_bytes())
        state.setdefault('backups',[]).append(result)
        return result
    phase('verified-backup',backup)
    if 'prepare' not in state['phases']:
        validate_target(req['approval'],True)
    phase('credentials',lambda:credentials(values,redis,Path(req['r2'])))
    phase('prepare',lambda:business('prepare'))
    phase('provision',lambda:business('provision'))
    phase('restricted-logins',lambda:configure_logins(verifiers))
    phase('networks',lambda:attach_networks(spec))
    phase('engine-preflight',lambda:mail.preflight(D,m,tenant,spec,['listmonk'],False))
    phase('passive-engine',lambda:mail.engine(m,tenant,cmd,D,query=list_sql))
    phase('workspace-preflight',lambda:mail.preflight(D,m,tenant,spec,list(spec['services']),False))
    def start(*names):
        mail.run(cmd+['up','-d','--no-build','--pull','never','--wait','--wait-timeout','180',*names])
    phase('scanner',lambda:start('clamd'))
    def enable():
        business('activate')
        state['enabled']=True
        verify_runtime()
    phase('activate-workspace',enable)
    phase('workspace',lambda:start('zoemail','zoemail-archive','zoemail-projection'))
    phase('verify-workspace',verify_services)
    for name,(apply,_,_) in peers.items():
        phase('route-'+name,apply)
    phase('verify-routing',lambda:attach_networks(spec,verify=True))
    phase('verify-authority',verify_runtime)
    phase('public-ingress',site.activate)
    deploy.atomic(retained,next_history)
    state.update(status='complete',route=KEY,image=image,services=sorted(spec['services']))
    deploy.atomic(path,state)
    print('MAIL_FIRST=ACTIVE OUTBOUND=DISABLED')


def template():
    return dict(approval=dict(kind='complimentary-mail-workspace-v1',owner=OWNER,project=PROJECT,business=BUSINESS,
                administrator='<Accounts admin user ID>',paymentGeneration=None,expires='YYYY-MM-DDTHH:MM:SSZ',
                outbound=False,units={k:None for k in sorted(RESOURCES)}),source=BASELINE,
                previous='<prior distinct Mail candidate SHA256>',rollbackSource='<prior candidate main commit>',
                mail='<installed Mail SHA256>',listmonk='<installed Listmonk 6.2.0 SHA256>',
                clamd='<installed ClamAV SHA256>',caddySha256='<current Caddyfile SHA256>',
                certificateSha256='<Cloudflare Origin leaf DER SHA256>',releaseSha256='<release JSON SHA256>',
                r2='/etc/zoemail/zoemail-r2.json',
                services={name:dict(image='ghcr.io/jhector1/zoeskoul-'+repo+'@sha256:<installed SHA256>',
                                    envFile='<absolute existing Compose env file>')
                          for name,repo in zip(PEERS,('web','accounts','zoebuild'))})


def prepare(argv):
    parser=argparse.ArgumentParser(prog='deploy.py mail first --prepare',
        description='Write a protected unsigned first-tenant request only. Never sign or apply it.')
    parser.add_argument('--release',required=True,type=Path,help='unchanged historical platform manifest')
    parser.add_argument('--output',type=Path,default=mail.PRIVATE/'first.json')
    parser.add_argument('--r2',type=Path,default=mail.PRIVATE/'zoemail-r2.json')
    for key in ('mail','previous','listmonk','clamd'):
        parser.add_argument('--'+key,help='bare installed SHA256 if multiple candidates exist')
    args=parser.parse_args(argv)
    need(os.geteuid()==0 and not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT'),'WEB_OPERATOR_ONLY')
    os.umask(0o077)
    private(mail.PRIVATE,True)
    private(args.release)
    need(args.output.parent==mail.PRIVATE and args.output.suffix=='.json' and not os.path.lexists(args.output)
         and not os.path.lexists(str(args.output)+'.sig'),'NEW_UNSIGNED_REQUEST_REQUIRED')
    need(args.r2.name=='zoemail-r2.json' and args.r2.resolve()==args.r2,'R2_SCOPE')
    mail.protected(args.r2)
    fd=deploy.lock(deploy.BASE/'deployment.lock')
    try:
        req=template()
        req.update(current.installed_images(BASELINE,vars(args)))
        req.update(r2=str(args.r2),releaseSha256=deploy.sha(args.release.read_bytes()))
        req['approval'].update(administrator=ADMIN,units=LIMITS,paymentGeneration=2,
            expires=(datetime.now(timezone.utc)+timedelta(days=365)).strftime('%Y-%m-%dT%H:%M:%SZ'))
        tenant=approval(req['approval'])
        _,req=check_release(req,args.release,preparing=True)
        validate_target(req['approval'],True)
        workspace_spec(req,tenant,D+['compose'])
        site=MailSite(tenant,req,None)
        site.verify_live()
        raw=request_bytes(req)
        save_once(args.output,raw)
        print('UNSIGNED_REQUEST='+str(args.output))
        print('REQUEST_BYTES='+str(len(raw)))
        print('REQUEST_SHA256='+deploy.sha(raw))
    finally:
        os.close(fd)


def main(argv):
    if argv[:1]==['--prepare']:
        return prepare(argv[1:])
    if argv==['--template']:
        print(json.dumps(template(),indent=2))
        return
    parser=argparse.ArgumentParser(prog='deploy.py mail first',description='First approved complimentary workspace only',
        epilog='Use --template alone for the request. Fill all pins, positive limits, expiry and the active platform '
               'generation. Administrator signs with ssh-keygen -Y sign -f KEY -n zoemail-first REQUEST. Install '
               'the allowed_signers file at /etc/zoemail/administrator_signers with the Accounts ID as principal. '
               'Use root-private files. Retry identical bytes under the same reviewed main revision.')
    parser.add_argument('request',type=Path,help='signed operator JSON, with adjacent .sig')
    parser.add_argument('--release',type=Path,required=True,help='pinned existing platform release')
    parser.add_argument('--approve',required=True,help='SHA-256 of the signed request bytes')
    parser.add_argument('--confirm-maintenance',action='store_true',required=True)
    parser.add_argument('--accept-no-auto-rollback',action='store_true',required=True)
    args=parser.parse_args(argv)
    need(os.geteuid()==0 and not os.getenv('DOCKER_HOST') and not os.getenv('DOCKER_CONTEXT'),'WEB_OPERATOR_ONLY')
    os.umask(0o077)
    raw=read_request(args.request)
    need(deploy.sha(raw)==args.approve,'REQUEST_APPROVAL')
    private(mail.PRIVATE,True)
    req,tenant=admission(raw,Path(str(args.request)+'.sig'),mail.PRIVATE/'administrator_signers')
    fd=deploy.lock(deploy.BASE/'deployment.lock')
    try:
        revision,verified=check_release(req,args.release)
        directory=deploy.BASE/'mail'/KEY
        for root in (directory.parent,directory,PRIVATE):
            root.mkdir(mode=0o700,exist_ok=True)
            private(root,True)
        run_first(verified,tenant,directory,revision,args.approve)
    finally:
        os.close(fd)
