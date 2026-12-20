#!/usr/bin/env python3
"""Inventory and explicitly authorized private transport for the existing hosted gateway.
Inventory/status are read-only. Installation provisions only the HTTP forward;
no provider calls, publication replay, or application/database restart.
"""
import argparse
import fcntl
import pwd
import tempfile
import time
import http.client
import ipaddress
import json
import os
import pathlib
import re
import secrets
import shlex
import socket
import stat
import subprocess
import sys
import tunnel_connector as connector
P=pathlib.Path
PORT=33109
GATEWAY_UNIT='zoebuild-committed-gateway.service'
HOSTING_POLICY=P('/etc/zoebuild-hosting/runtime.json')
DOMAIN='zoebuild.site'
D=connector.D
need=connector.need

def output(args, timeout=30, data=None):
    """Never print subprocess stderr or arbitrary configuration."""
    kw = {'input': data} if data is not None else {'stdin': subprocess.DEVNULL}
    try:
        p = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           timeout=timeout, check=False, **kw)
    except subprocess.TimeoutExpired:
        raise RuntimeError('ORIGIN_COMMAND_TIMEOUT_OUTCOME_UNKNOWN') from None
    need(p.returncode == 0, 'ORIGIN_COMMAND_FAILED:' + P(args[0]).name)
    return p.stdout.decode('utf-8').strip()


def safe_root_file(path, limit=1024*1024):
    """Only read immutable root-managed configuration; never follow symlinks."""
    for parent in path.parents:
        s = parent.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022,
             'ORIGIN_CONFIGURATION_PARENT_UNSAFE')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        s = os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022 and s.st_nlink == 1 and s.st_size <= limit,
             'ORIGIN_CONFIGURATION_FILE_UNSAFE')
        data = f.read(limit + 1)
    need(len(data) <= limit, 'ORIGIN_CONFIGURATION_TOO_LARGE')
    return data



def ipv4(value, private=False):
    ip = ipaddress.IPv4Address(value)
    need(str(ip) == value and not ip.is_unspecified and not ip.is_loopback and not ip.is_multicast and not ip.is_link_local,
         'ORIGIN_ADDRESS_INVALID')
    if private:
        need(any(ip in ipaddress.IPv4Network(n) for n in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')), 'ORIGIN_BRIDGE_NOT_PRIVATE')
    return value


def bridge_details(expected):
    row = connector.state(expected)
    n = connector.network(expected)
    c = connector.checked_container(row)
    need(connector.ready(c), 'ORIGIN_CONNECTOR_NOT_READY')
    configs = [v for v in n['IPAM']['Config'] if ':' not in v.get('Subnet', '')]
    need(len(configs) == 1, 'ORIGIN_BRIDGE_ADDRESS_COUNT')
    gateway = ipv4(configs[0]['Gateway'], True)
    subnet = ipaddress.IPv4Network(configs[0]['Subnet'])
    need(ipaddress.IPv4Address(gateway) in subnet and ipaddress.IPv4Address(c['NetworkSettings']['Networks'][connector.NETWORK]['IPAddress']) in subnet,
         'ORIGIN_BRIDGE_ADDRESS_MISMATCH')
    bridge = n.get('Options', {}).get('com.docker.network.bridge.name') or 'br-' + n['Id'][:12]
    need(re.fullmatch(r'[a-zA-Z0-9_-]{1,15}', bridge), 'ORIGIN_BRIDGE_NAME')
    info = json.loads(output(['/usr/sbin/ip', '-j', '-4', 'address', 'show', 'dev', bridge]))
    need(len(info) == 1 and any(a.get('local') == gateway and a.get('prefixlen') == subnet.prefixlen for a in info[0].get('addr_info', [])), 'ORIGIN_BRIDGE_LISTENER_ADDRESS')
    return gateway, bridge, c


def bridge_gateway(expected):
    return bridge_details(expected)[0]


def check_gateway(domain):
    need(domain == DOMAIN, 'ORIGIN_DOMAIN_SCOPE')
    need(output(['/usr/bin/systemctl', 'is-active', GATEWAY_UNIT]) == 'active', 'ORIGIN_HOSTED_GATEWAY_INACTIVE')
    policy = json.loads(safe_root_file(HOSTING_POLICY, 65536))
    need(policy.get('publicDomain') == domain and policy.get('hostname') == socket.gethostname() and type(policy.get('maxCandidates')) is int and policy['maxCandidates'] > 0,
         'ORIGIN_HOSTING_POLICY_MISMATCH')
    listener_check('127.0.0.1')
    need(probe('127.0.0.1') == 404, 'ORIGIN_UNKNOWN_HOST_NOT_DENIED')
    return 'resource-budget' if 'resourceBudget' in policy else policy['maxCandidates']


def listener_addresses():
    raw = output(['/usr/bin/ss', '-H', '-ltn', 'sport = :'+str(PORT)])
    return [v.split()[3] for v in raw.splitlines() if v.strip()]


def listener_check(address):
    need(listener_addresses() == [address + ':' + str(PORT)], 'ORIGIN_LISTENER_SCOPE')


def probe(address):
    # Unique unallocated hostname; never touch a customer route or perform writes.
    host = 'zb-origin-check-' + secrets.token_hex(12) + '.' + DOMAIN
    conn = http.client.HTTPConnection(address, PORT, timeout=8)
    try:
        conn.request('GET', '/', headers={'Host': host, 'Connection': 'close'})
        response = conn.getresponse()
        return response.status
    finally:
        conn.close()



def publication_inventory(platform_id):
    need(re.fullmatch(r'[1-9][0-9]{0,19}',platform_id),'ORIGIN_PLATFORM_ID')
    sql = '''WITH commands AS (
 SELECT r."buildProjectId" AS project_id, CASE WHEN r.meta->>'operationId' ~ '^[A-Za-z0-9_-]{4,128}$' THEN r.meta->>'operationId' END AS operation_id, r."sourceVersion" AS revision,r.status::text AS status,
 CASE WHEN r."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN r."errorCode" END AS error_code,
 r."updatedAt" AS updated_at,
 (SELECT CASE WHEN h.hostname ~ '^[a-z0-9-]{1,63}[.]sites[.]zoebuild[.]test$' THEN h.hostname END FROM public."BuildHostedHostname" h WHERE h."buildProjectId"=r."buildProjectId") AS reserved_hostname,
 (SELECT c."currentVersion" FROM public."BuildProject" p JOIN public."CodeProject" c ON c.id=p."codeProjectId" WHERE p.id=r."buildProjectId") AS current_saved_revision,
 (SELECT q.status::text FROM public."BuildRun" q WHERE q.id='hosted-resume:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-publication-resume-v1') AS resume_status,
 (SELECT CASE WHEN q."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id='hosted-resume:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-publication-resume-v1') AS resume_error_code,
 (SELECT q."updatedAt" FROM public."BuildRun" q WHERE q.id='hosted-resume:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-publication-resume-v1') AS resume_updated_at,
 EXISTS(SELECT 1 FROM public."BuildRun" q WHERE q.id='hosted-resume:'||(r.meta->>'operationId')) AS resume_claim_exists,
 EXISTS(SELECT 1 FROM public."BuildRun" q WHERE q.id='hosted-runtime:'||(r.meta->>'operationId')) AS runtime_claim_exists,
 EXISTS(SELECT 1 FROM public."BuildHostedPublicationOperation" o WHERE o."buildProjectId"=r."buildProjectId" AND o.id=(r.meta->>'operationId') AND o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL) AS pending,
 (SELECT q.status::text FROM public."BuildRun" q WHERE q.id='hosted-db:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-production-database-v1') AS database_status,
 (SELECT CASE WHEN q."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id='hosted-db:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-production-database-v1') AS database_error_code,
 (SELECT q.status::text FROM public."BuildRun" q WHERE q.id='hosted-runtime:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-private-runtime-v1') AS runtime_status,
 (SELECT CASE WHEN q."errorCode" ~ '^[A-Z][A-Z0-9_]{0,95}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id='hosted-runtime:'||(r.meta->>'operationId') AND q."buildProjectId"=r."buildProjectId" AND q.provider='zoebuild-hosted-private-runtime-v1') AS runtime_error_code
 FROM public."BuildRun" r WHERE r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy' AND r."buildProjectId" ~ '^[A-Za-z0-9_-]{1,128}$' ORDER BY r."updatedAt" DESC LIMIT 20
) SELECT json_build_object('platform_identity_matches',(SELECT system_identifier::text='PLATFORM_ID' FROM pg_control_system()) AND NOT pg_is_in_recovery() AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999,
 'commands',COALESCE((SELECT json_agg(commands) FROM commands),'[]'::json),
 'pending_count',(SELECT count(*) FROM public."BuildHostedPublicationOperation" o WHERE o."completedAt" IS NULL AND to_jsonb(o)->>'supersededBy' IS NULL),
 'committed_count',(SELECT count(*) FROM public."BuildHostedActivation" WHERE "deploymentId" IS NOT NULL),
 'reserved_namespace_collision_count',(SELECT count(*) FROM public."BuildHostedHostname" WHERE split_part(hostname,'.',1) IN ('connect','publish-origin','preview-origin','fallback') OR split_part(hostname,'.',1) LIKE 'p-%' OR split_part(hostname,'.',1) LIKE 'zb-origin-check-%'));'''.replace('PLATFORM_ID',platform_id)
    result=json.loads(output(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',"BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+sql+' COMMIT;'],timeout=25))
    need(set(result)=={'platform_identity_matches','commands','pending_count','committed_count','reserved_namespace_collision_count'} and result['platform_identity_matches'] is True and isinstance(result['commands'],list) and len(result['commands'])<=20 and all(type(result[k]) is int and result[k]>=0 for k in ('pending_count','committed_count','reserved_namespace_collision_count')),'ORIGIN_PUBLICATION_INVENTORY_INVALID')
    print('HOSTED_PUBLICATION_INVENTORY='+json.dumps(result,sort_keys=True),flush=True)
    return result



def publication_detail_scope(project,hostname):
    need(isinstance(project,str) and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project),'ORIGIN_DETAIL_PROJECT_SCOPE')
    label=r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    need(isinstance(hostname,str) and len(hostname)<=253 and re.fullmatch(label+r'(?:\.'+label+r')+',hostname) and
         not re.fullmatch(r'[0-9.]+',hostname) and not any(label.startswith('xn--') for label in hostname.split('.')) and
         not any(hostname==suffix or hostname.endswith('.'+suffix) for suffix in (DOMAIN,'zoeskoul.com','zoebuild.test')),'ORIGIN_DETAIL_HOST_SCOPE')


def publication_detail(project,hostname):
    # The existing inventory must have confirmed platform identity first.
    # Only a boolean architecture projection and exact command journals are
    # emitted: no source, credentials, customer records or metadata blobs.
    publication_detail_scope(project,hostname)
    sql = """WITH p AS (
 SELECT p.id,p.specification,c."currentVersion" AS version FROM public."BuildProject" p
 JOIN public."CodeProject" c ON c.id=p."codeProjectId" WHERE p.id='PROJECT_ID' AND c."archivedAt" IS NULL
 ), cmd AS (
 SELECT r."sourceVersion" AS version,r.meta->>'operationId' AS op,r.status::text AS status,r."errorCode" AS error_code,r."updatedAt" AS updated_at
 FROM public."BuildRun" r JOIN p ON p.id=r."buildProjectId"
 WHERE r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy'
 AND r.meta->>'operationId' ~ '^[A-Za-z0-9_-]{4,128}$'
 ), d AS (
 SELECT cd."buildProjectId" AS project_id,cd."providerStatus"='active' AS provider_active,
 cd."sslStatus"='active' AS ssl_active,cd."removedAt" IS NULL AS not_removed,
 cd."operationStatus"='succeeded' AND cd."operationKind" IN ('create','reconcile') AS operation_ready,
 c."ownerId"=cd."ownerId" AS owner_matches, a."deploymentId" IS NOT NULL AS committed,
 p."primaryCustomHostname"=cd.hostname AS primary_selected
 FROM public."BuildCustomDomain" cd LEFT JOIN public."BuildProject" p ON p.id=cd."buildProjectId"
 LEFT JOIN public."CodeProject" c ON c.id=p."codeProjectId"
 LEFT JOIN public."BuildHostedActivation" a ON a."buildProjectId"=p.id WHERE cd.hostname='CUSTOM_HOST'
 )
 SELECT json_build_object('project',(SELECT json_build_object('id',id,'version',version,
 'database_required',CASE WHEN jsonb_typeof(specification->'requirements'->'database')='boolean' THEN (specification->'requirements'->>'database')::boolean END,
 'database_resources',(SELECT count(*) FROM public."BuildResource" b WHERE b."buildProjectId"=p.id AND b.type='database' AND b.status<>'deleted')) FROM p),
 'command',(SELECT json_build_object('version',version,'status',status,'operation_id',op,'updated_at',updated_at,
 'error_code',CASE WHEN error_code ~ '^(HOSTED_PUBLICATION_|APP_DATABASE_|BUILD_|RUNNER_|PREVIEW_|ZOEBUILD_)[A-Z0-9_]{1,100}$' THEN error_code ELSE NULL END,
 'copy_error',(SELECT CASE WHEN q."errorCode" ~ '^(HOSTED_PUBLICATION_|APP_DATABASE_|BUILD_|RUNNER_|PREVIEW_|ZOEBUILD_)[A-Z0-9_]{1,100}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id='copy:'||cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-existing-data-copy-v1'),
 'migration_error',(SELECT CASE WHEN q."errorCode" ~ '^(HOSTED_PUBLICATION_|APP_DATABASE_|BUILD_|RUNNER_|PREVIEW_|ZOEBUILD_)[A-Z0-9_]{1,100}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id=cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-verification-migration-v1'),
 'runtime_error',(SELECT CASE WHEN q."errorCode" ~ '^(HOSTED_PUBLICATION_|APP_DATABASE_|BUILD_|RUNNER_|PREVIEW_|ZOEBUILD_)[A-Z0-9_]{1,100}$' THEN q."errorCode" END FROM public."BuildRun" q WHERE q.id='runtime:'||cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-verification-runtime-v1'),
 'verification_allocations',(SELECT COALESCE(json_agg(json_build_object('status',b.status::text,'updated_at',b."updatedAt",'expired',CASE WHEN jsonb_typeof(b.config->'expiresAtMs')='number' THEN (b.config->>'expiresAtMs')::numeric <= EXTRACT(EPOCH FROM clock_timestamp())*1000 END) ORDER BY b."updatedAt"),'[]'::json) FROM public."BuildResource" b WHERE b."buildProjectId"='PROJECT_ID' AND b.type='database' AND b.provider='zoebuild-independent-postgres-v1' AND b.config->>'publicationOperationId'=cmd.op),
 'verification_copy',(SELECT q.status::text FROM public."BuildRun" q WHERE q.id='copy:'||cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-existing-data-copy-v1'),
 'verification_migration',(SELECT q.status::text FROM public."BuildRun" q WHERE q.id=cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-verification-migration-v1'),
 'verification_runtime',(SELECT q.status::text FROM public."BuildRun" q WHERE q.id='runtime:'||cmd.op AND q."buildProjectId"='PROJECT_ID' AND q."sourceVersion"=cmd.version AND q.provider='zoebuild-verification-runtime-v1'))
 FROM cmd),'custom_domain',(SELECT row_to_json(d) FROM d));"""
    sql=sql.replace('PROJECT_ID',project).replace('CUSTOM_HOST',hostname)
    data=json.loads(output(D+['exec','-u','postgres','zoeskoul-postgres17','psql','-X','-w','-Atq','-v','ON_ERROR_STOP=1','-d','zoeskoul','-c',"BEGIN READ ONLY; SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='2s'; "+sql+' COMMIT;'],timeout=25))
    need(set(data)=={'project','command','custom_domain'} and isinstance(data['project'],dict) and data['project'].get('id')==project,'ORIGIN_DETAIL_RESULT')
    print('HOSTED_PUBLICATION_DETAIL='+json.dumps(data,sort_keys=True),flush=True)


# Run the installed, root-owned, immutable gateway parser as its actual
# service user. No grant changes, credentials, raw grant or body output.
GRANT_DETAIL_SOURCE=r"""import sys,json,time,hmac,hashlib,secrets,http.client,subprocess,re
sys.path.insert(0,sys.argv[1])
import production_gateway as gateway,production_runtime as runtime,production_route_grants as grants
cfg,p=runtime.guard();host=sys.argv[2];now=time.time_ns()//1000000;rows=[];matching=[]
for project,entry in sorted(cfg['projects'].items()):
    row={'project_id':project,'grant_valid':False,'custom_hostname_present':False}
    try:
        _,_,root=runtime.roots(p.pw_dir,project)
        grant=grants.read(root,entry)
        row.update(grant_valid=True,custom_hostname_present=host in grant['customHostnames'])
        if row['custom_hostname_present']:matching.append((project,entry,root,grant))
    except (ValueError,RuntimeError,OSError) as error:
        code=str(error)
        row['grant_error']=code if code in ('HOSTING_ROUTE_GRANT_EXPIRED','HOSTING_ROUTE_GRANT_SHAPE','HOSTING_ROUTE_IDENTITY','HOSTING_ROUTE_FENCE','HOSTING_ROUTE_CUSTOM_HOST','HOSTING_ROUTE_CUSTOM_PAIR','HOSTING_ROUTE_CUSTOM_REDIRECT') else 'GRANT_UNCONFIRMED'
    rows.append(row)
try:key=gateway.read_edge_key() if callable(getattr(gateway,'read_edge_key',None)) else None
except (ValueError,RuntimeError,OSError):key=None
def signed_request(public,path):
    if key is None or not callable(getattr(gateway,'edge_message',None)):return None
    origin='publish-origin.'+cfg['publicDomain'];stamp=str(int(time.time()))
    proof=hmac.new(key,gateway.edge_message(origin,public,'GET',path,stamp,False),hashlib.sha256).hexdigest()
    conn=http.client.HTTPConnection('127.0.0.1',gateway.PORT,timeout=10)
    try:
        conn.request('GET',path,headers={'Host':origin,'Connection':'close',gateway.EDGE_HOST:public,gateway.EDGE_TIME:stamp,gateway.EDGE_PROOF:proof})
        result=conn.getresponse()
        return {'status':result.status,'html':result.getheader('Content-Type','').split(';',1)[0].strip().lower()=='text/html'}
    except (OSError,http.client.HTTPException):return {'status':None,'html':False}
    finally:conn.close()
nonce=secrets.token_hex(16)
detail=None
if len(matching)==1:
    project,entry,root,grant=matching[0]
    detail={'project_id':project,'image':cfg['image'],'revision':cfg['revision'],'runtime_verified':False,'runtime_source_sha256':None,'canonical_root':None}
    try:
        import hosted_application_http as app_http
        canonical=app_http.application_origin(entry['host'],cfg['publicDomain'])[8:]
        detail['canonical_root']=signed_request(canonical,'/?zoebuild-edge-check='+nonce)
        d=runtime.docker(p.pw_uid)
        info,_=runtime.verify_retained_runtime(cfg,project,root,d,committed_only=True)
        cid=info.get('Id')
        if not isinstance(cid,str) or not re.fullmatch(r'[a-f0-9]{64}',cid):raise ValueError('container identity')
        detail['runtime_verified']=True
        # Only fixed image-owned files, no generated source, secrets, or env.
        js="const fs=require('node:fs'),c=require('node:crypto');console.log(JSON.stringify(Object.fromEntries(['launch.mjs','tanstackWorkerRuntimePolicy.ts'].map(n=>[n,c.createHash('sha256').update(fs.readFileSync('/opt/zoebuild/'+n)).digest('hex')]))))"
        raw=subprocess.check_output(d+['exec',cid,'node','-e',js],stderr=subprocess.DEVNULL,timeout=12)
        hashes=json.loads(raw)
        if set(hashes)!={'launch.mjs','tanstackWorkerRuntimePolicy.ts'} or not all(isinstance(v,str) and re.fullmatch(r'[a-f0-9]{64}',v) for v in hashes.values()):raise ValueError('runtime hashes')
        detail['runtime_source_sha256']=hashes
    except (ValueError,RuntimeError,OSError,subprocess.SubprocessError,AttributeError,KeyError):
        pass
print(json.dumps({'grants':rows,'local_signed_canary':signed_request('zb-origin-check-publication.'+cfg['publicDomain'],'/_zoebuild_origin_probe/v1?nonce='+nonce),
                  'local_signed_customer':signed_request(host,'/?zoebuild-edge-check='+nonce),'matched_runtime':detail},sort_keys=True))
"""


def gateway_grant_detail(project,hostname):
    publication_detail_scope(project,hostname)
    code=P(output(['/usr/bin/systemctl','show',GATEWAY_UNIT,'-p','WorkingDirectory','--value']))
    need(re.fullmatch(r'/opt/zoebuild-hosting-[a-f0-9]{16}',str(code)) is not None and code.resolve(strict=True)==code and code.is_dir() and code.stat().st_uid==0 and not code.stat().st_mode&0o022,'ORIGIN_DETAIL_CONTROLLER')
    user=pwd.getpwnam('zoebuild-publish')
    args=['/usr/sbin/runuser','-u',user.pw_name,'--','env','-u','DOCKER_HOST','-u','DOCKER_CONTEXT','HOME='+user.pw_dir,'XDG_RUNTIME_DIR=/run/user/'+str(user.pw_uid),'/usr/bin/python3','-I','-B','-c',GRANT_DETAIL_SOURCE,str(code),hostname]
    result=json.loads(output(args,timeout=75))
    need(set(result)=={'grants','local_signed_canary','local_signed_customer','matched_runtime'} and isinstance(result['grants'],list),'ORIGIN_DETAIL_GATEWAY_RESULT')
    print('HOSTED_ROUTE_DETAIL='+json.dumps(result,sort_keys=True),flush=True)


def worker_inventory():
    r=connector.inspect('container',WORKER)
    env=r.get('Config',{}).get('Env',[])
    flags=('ZOEBUILD_GENERATION_WORKER_PROCESS','ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT',
           'ZOEBUILD_HOSTED_FENCED_PRODUCTION','ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY')
    values={}
    for k in flags:
        matches=[v.partition('=')[2] for v in env if v.partition('=')[0]==k]
        values[k]='duplicate' if len(matches)>1 else ('enabled' if matches==['1'] else 'disabled-or-missing')
    # Compare executable identities, without returning environment values or image labels.
    images={}
    for role,name in (('web','zoebuild-web-zoebuild-1'),('worker',WORKER),('authority','zoebuild-web-zoebuild-private-authority-1')):
        container=r if role=='worker' else connector.inspect('container',name)
        image=container.get('Image','')
        reference=container.get('Config',{}).get('Image','')
        images[role]={'running':container['State']['Running'],'image_id':image if re.fullmatch(r'sha256:[a-f0-9]{64}',image) else None,
                      'pinned_reference':reference if re.fullmatch(r'ghcr\.io/jhector1/zoeskoul-zoebuild@sha256:[a-f0-9]{64}',reference) else None}
    print('HOSTED_APPLICATION_IMAGE_PARITY='+json.dumps({'same_image':len({v['image_id'] for v in images.values()})==1 and all(v['image_id'] and v['running'] for v in images.values()),'services':images},sort_keys=True),flush=True)
    # This is config evidence, not proof of in-process flags set by an entrypoint.
    print('HOSTED_WORKER_INVENTORY='+json.dumps({'running':r['State']['Running'],'image_id':r['Image'] if re.fullmatch(r'sha256:[a-f0-9]{64}',r['Image']) else None,'configured_flags':values},sort_keys=True),flush=True)

def host_admissions():
    p=pwd.getpwnam('zoebuild-publish')
    parent=P(p.pw_dir)/'.zoeskoul'/'production-publish-v1'/'projects'
    rows=[]
    for d in (parent.parent.parent,parent.parent,parent):
        if not os.path.lexists(d):
            print('HOSTED_PROVIDER_ADMISSIONS=[]',flush=True);return []
        st=d.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid==p.pw_uid and stat.S_IMODE(st.st_mode)==0o700,'ORIGIN_ADMISSION_DIRECTORY_UNSAFE')
    def owned_json(path):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno())
            need(stat.S_ISREG(st.st_mode) and st.st_uid==p.pw_uid and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size<=65536,'ORIGIN_ADMISSION_FILE_UNSAFE')
            return json.loads(f.read(65537))
    for project in sorted(parent.iterdir()):
        st=project.lstat()
        need(re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project.name) and stat.S_ISDIR(st.st_mode) and st.st_uid==p.pw_uid and stat.S_IMODE(st.st_mode)==0o700,'ORIGIN_PROJECT_DIRECTORY_UNSAFE')
        row={'project_id':project.name,'admission_present':os.path.lexists(project/'admission.json'),'pending_admission_present':os.path.lexists(project/'pending-admission.json')}
        if row['admission_present']:
            a=owned_json(project/'admission.json')
            op=a.get('operation',{});oid=op.get('operationId','')
            need(op.get('projectId')==project.name and re.fullmatch(r'[A-Za-z0-9_-]{4,128}',oid),'ORIGIN_ADMISSION_SCOPE')
            row['admission_operation_id']=oid
        if os.path.lexists(project/'fenced-active-v1.json'):
            f=owned_json(project/'fenced-active-v1.json')
            need(f.get('projectId')==project.name and re.fullmatch(r'0|[1-9][0-9]{0,18}',f.get('fence','')),'ORIGIN_FENCE_SCOPE')
            row['fence']=f['fence']
        row['retained_release_count']=sum(1 for x in project.iterdir() if re.fullmatch(r'[a-f0-9]{64}',x.name) and x.is_dir() and not x.is_symlink())
        rows.append(row)
    print('HOSTED_PROVIDER_ADMISSIONS='+json.dumps(rows,sort_keys=True),flush=True)
    return rows


def enrollment_safe(role, evidence):
    if role=='infra':
        need(isinstance(evidence,list) and all(r.get('retained_release_count')==0 and r.get('fence','0')=='0' and r.get('pending_admission_present') is False for r in evidence),'ORIGIN_ENROLLMENT_RUNTIME_STATE_REVIEW_REQUIRED')
    elif role=='web':
        need(evidence.get('committed_count')==0 and evidence.get('reserved_namespace_collision_count')==0,'ORIGIN_ENROLLMENT_PUBLICATION_STATE_REVIEW_REQUIRED')
    else:raise RuntimeError('ORIGIN_HOST_SCOPE')

def migration_stage_summary(raw):
    # Nearby observations only: old runner logs do not bind these markers
    # to the publication operation. Never output raw log text or identifiers.
    if len(raw)>4*1024*1024:return {'state':'log-budget-exceeded','scope':'recent-not-request-bound'}
    stages=[]
    allowed={'native-tool-check','credential-relay','prisma-execution','journal','registered-dependency-lookup','workspace','workspace-permissions','dependency-prepare','dependency-install','native-tool-prepare','database-migration','workspace-cleanup'}
    for marker,body in re.findall(r'^\[ZOE-(DB-MIGRATION|WORKER-STAGE)\]\s*\{([^{}]{0,512})\}',raw,re.M):
        stage=re.search(r"\bstage:\s*'([a-z-]+)'",body);outcome=re.search(r"\boutcome:\s*'(completed|failed)'",body)
        if not stage or stage[1] not in allowed or not outcome:continue
        elapsed=re.search(r'\belapsedMs:\s*([0-9]{1,9})\b',body)
        stages.append({'marker':marker,'stage':stage[1],'outcome':outcome[1],'elapsed_ms':int(elapsed[1]) if elapsed else None})
    return {'state':'observed' if stages else 'no-matching-markers','scope':'recent-not-request-bound','stages':stages[-40:]}


def migration_stage_inventory():
    try:
        raw=subprocess.check_output(D+['logs','--since','45m','--tail','3000','zoebuild-runner-runner-1'],stdin=subprocess.DEVNULL,stderr=subprocess.STDOUT,timeout=25).decode('utf-8','replace')
        result=migration_stage_summary(raw)
    except (subprocess.SubprocessError,OSError):result={'state':'logs-unavailable','scope':'recent-not-request-bound'}
    print('HOSTED_MIGRATION_RUNNER_OBSERVATIONS='+json.dumps(result,sort_keys=True),flush=True)



def migration_completion_summary(raw,project,role):
    need(re.fullmatch(r'[A-Za-z0-9_-]{4,128}',project) is not None and role in ('infra','web'),'ORIGIN_MIGRATION_COMPLETION_SCOPE')
    if len(raw)>4*1024*1024:return {'state':'log-budget-exceeded','role':role,'project_id':project,'observations':[]}
    stages={'runner-ack'} if role=='infra' else {'authority-binding','copy-preservation','history-and-privileges','journal-confirmed'}
    rows=[]
    for line in raw.splitlines():
        if not line.startswith('[ZOE-DB-MIGRATION-COMPLETION] ') or len(line)>512:continue
        try:marker=json.loads(line.split(' ',1)[1])
        except (ValueError,IndexError):continue
        if not isinstance(marker,dict) or set(marker)!={'projectId','attemptId','stage','outcome','elapsedMs'}:continue
        attempt=marker['attemptId'];elapsed=marker['elapsedMs'];stage=marker['stage'];outcome=marker['outcome']
        if marker['projectId']!=project or not isinstance(attempt,str) or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}',attempt):continue
        if not isinstance(stage,str) or stage not in stages or not isinstance(outcome,str) or outcome not in ('completed','unconfirmed') or type(elapsed) is not int or not 0<=elapsed<=86400000:continue
        rows.append({'operation_id':attempt,'stage':stage,'outcome':outcome,'elapsed_ms':elapsed})
    return {'state':'observed' if rows else 'no-matching-markers','role':role,'project_id':project,'observations':rows[-40:]}


def migration_completion_inventory(project,role):
    container={'infra':'zoebuild-runner-runner-1','web':'zoebuild-web-zoebuild-private-authority-1'}[role]
    try:
        raw=subprocess.check_output(D+['logs','--since','45m','--tail','3000',container],stdin=subprocess.DEVNULL,stderr=subprocess.STDOUT,timeout=25).decode('utf-8','replace')
        result=migration_completion_summary(raw,project,role)
    except (subprocess.SubprocessError,OSError):result={'state':'logs-unavailable','role':role,'project_id':project,'observations':[]}
    print('HOSTED_MIGRATION_COMPLETION_OBSERVATIONS='+json.dumps(result,sort_keys=True),flush=True)


def host(role, hostname, expected, platform, enrollment='no',project='',custom=''):
    need(bool(project)==bool(custom) and (not project or enrollment=='no'),'ORIGIN_DETAIL_SCOPE')
    if project:publication_detail_scope(project,custom)
    need(enrollment in ('yes','no'),'ORIGIN_ENROLLMENT_SCOPE')
    need(os.geteuid()==0 and socket.gethostname()==hostname,'ORIGIN_HOST_IDENTITY')
    connector.tunnel_id(expected)
    if role=='infra':
        print('HOSTED_GATEWAY_READY=YES CAPACITY='+str(check_gateway(DOMAIN)),flush=True)
        rows=host_admissions()
        if project:
            gateway_grant_detail(project,custom)
            migration_stage_inventory()
            migration_completion_inventory(project,role)
        if enrollment=='yes':enrollment_safe(role,rows)
    elif role=='web':
        bridge=bridge_gateway(expected)
        if enrollment=='yes':need(bridge=='172.30.0.1','ORIGIN_ENROLLMENT_BRIDGE_DRIFT')
        print('CLOUDFLARE_CONNECTOR_BRIDGE='+bridge,flush=True)
        print('HOSTED_WEB_LISTENER_COUNT='+str(len(listener_addresses())),flush=True)
        evidence=publication_inventory(platform)
        if project:
            publication_detail(project,custom)
            migration_completion_inventory(project,role)
        if enrollment=='yes':enrollment_safe(role,evidence)
        worker_inventory()
    else: raise RuntimeError('ORIGIN_HOST_SCOPE')
    print('ORIGIN_INVENTORY_ROLE=PASS '+role,flush=True)


def local(expected,enrollment=False,project='',custom=''):
    need(bool(project)==bool(custom) and (not project or not enrollment),'ORIGIN_DETAIL_SCOPE')
    if project:publication_detail_scope(project,custom)
    connector.tunnel_id(expected)
    sys.path.insert(0,str(P(__file__).resolve().parent.parent/'production/deployment')); import deploy as engine
    m=engine.manifest(engine.HERE/'release-v1.json')
    need(m['HOSTING_DOMAIN']==DOMAIN,'ORIGIN_DOMAIN_SCOPE')
    shared=P(connector.__file__).read_text(); code=P(__file__).read_text()
    loader=("import sys,types\nmodule=types.ModuleType('tunnel_connector');sys.modules[module.__name__]=module\n"
        "exec(compile("+repr(shared)+",'connector','exec'),module.__dict__)\n"
        "ns={'__name__':'remote_origin'};exec(compile("+repr(code)+",'origin','exec'),ns)\n"
        "try:ns['host'](*sys.argv[1:])\nexcept Exception as e:\n print('CLOUDFLARE_ORIGIN_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)")
    failures=[]
    for role in ('infra','web'):
        args=[role,m['HOSTS'][role][1],expected,m['PLATFORM_SYSTEM_ID'],'yes' if enrollment else 'no',project,custom]
        cmd='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+ ' '.join(shlex.quote(v) for v in args)
        try:engine.ssh(m,role,cmd)
        except (RuntimeError,subprocess.SubprocessError,OSError):
            failures.append(role);print('ORIGIN_INVENTORY_ROLE=UNCONFIRMED '+role,flush=True)
    need(not failures,'ORIGIN_INVENTORY_INCOMPLETE:'+','.join(failures))
    print('CLOUDFLARE_ORIGIN_INVENTORY=PASS NO_PROVIDER_WRITES=YES NO_PRODUCTION_MUTATIONS=YES',flush=True)



# The existing appdb transport establishes the trusted Infra host key. Do not
# widen that key's PermitOpen or reuse its private credential for public HTTP.
TRANSPORT=P('/etc/zoebuild-hosted-origin')
DB_TRUST=P('/etc/zoebuild-appdb-transport/known_hosts')
CLIENT='zoebuild-origin-tunnel'
FORWARD='zoebuild-origin-forward'
FORWARD_HOME=P('/var/lib/zoebuild-origin-forward')
SSH_UNIT='zoebuild-hosted-origin-ssh.service'
PROXY_SOCKET='zoebuild-hosted-origin-bridge.socket'
PROXY_UNIT='zoebuild-hosted-origin-bridge.service'
SSHD=P('/etc/ssh/sshd_config')
START='# BEGIN ZOEBUILD HOSTED ORIGIN FORWARD (managed)'
END='# END ZOEBUILD HOSTED ORIGIN FORWARD (managed)'
SYSTEMD=P('/etc/systemd/system')
WORKER='zoebuild-web-zoebuild-generation-worker-1'

def root_dir(path,mode):
    if not os.path.lexists(path):
        path.mkdir(mode=mode)
        path.chmod(mode)
    st=path.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==mode,'ORIGIN_MANAGED_DIRECTORY_UNSAFE')

def install_exact(path,data,mode=0o644):
    if os.path.lexists(path):
        need(safe_root_file(path)==data and stat.S_IMODE(path.lstat().st_mode)==mode,'ORIGIN_MANAGED_FILE_DRIFT:'+path.name)
        return
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as f:
        os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())

def key_line(value):
    fields=value.strip().split()
    need(len(fields)==2 and fields[0]=='ssh-ed25519' and re.fullmatch(r'[A-Za-z0-9+/=]{68}',fields[1]),'ORIGIN_PUBLIC_KEY_INVALID')
    import base64
    raw=base64.b64decode(fields[1],validate=True)
    need(len(raw)==51 and raw[:19]==b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20','ORIGIN_PUBLIC_KEY_INVALID')
    return ' '.join(fields)

def account(name,home,forward=False):
    try:p=pwd.getpwnam(name)
    except KeyError:
        args=['/usr/sbin/useradd','--system','--user-group','--home-dir',str(home),'--shell','/usr/sbin/nologin']
        # Non-locked, unguessable password hash for OpenSSH account eligibility;
        # no password auth is allowed by the dedicated Match policy.
        if forward:
            digest=output(['/usr/bin/openssl','passwd','-6','-stdin'],data=(secrets.token_hex(48)+'\n').encode())
            need(digest.startswith('$6$'),'ORIGIN_ACCOUNT_HASH')
            args+=['--password',digest]
        output(args+[name]);p=pwd.getpwnam(name)
    need(p.pw_uid>0 and p.pw_dir==str(home) and p.pw_shell=='/usr/sbin/nologin','ORIGIN_ACCOUNT_DRIFT')
    return p

def trusted_hosts(infra):
    data=safe_root_file(DB_TRUST)
    lines=data.decode().splitlines()
    need(bool(lines),'ORIGIN_EXISTING_HOST_TRUST_MISSING')
    for line in lines:
        f=line.split()
        need(len(f)==3 and f[0]==infra and f[1] in ('ssh-ed25519','ssh-rsa','ecdsa-sha2-nistp256','ecdsa-sha2-nistp384','ecdsa-sha2-nistp521') and re.fullmatch(r'[A-Za-z0-9+/=]+',f[2]),'ORIGIN_EXISTING_HOST_TRUST_SCOPE')
    return data

def web_identity(infra):
    trust=trusted_hosts(infra)
    p=account(CLIENT,P('/var/lib/zoebuild-origin-tunnel'))
    root_dir(TRANSPORT,0o755)
    install_exact(TRANSPORT/'known_hosts',trust)
    key=TRANSPORT/'client-key';pub=TRANSPORT/'client-key.pub'
    if not os.path.lexists(key) and not os.path.lexists(pub):
        output(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-C','zoebuild-hosted-origin','-f',str(key)])
        os.chown(key,p.pw_uid,p.pw_gid);key.chmod(0o400);pub.chmod(0o644)
    st=key.lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid==p.pw_uid and stat.S_IMODE(st.st_mode)==0o400 and st.st_nlink==1,'ORIGIN_PRIVATE_KEY_UNSAFE')
    line=key_line(' '.join(safe_root_file(pub).decode().split()[:2]))
    derived=output(['/usr/sbin/runuser','-u',CLIENT,'--','/usr/bin/ssh-keygen','-y','-f',str(key)])
    need(key_line(' '.join(derived.split()[:2]))==line,'ORIGIN_KEY_PAIR_MISMATCH')
    print('ORIGIN_WEB_IDENTITY=PASS',flush=True)
    return line

def ssh_policy():
    return f'''{START}
Match User {FORWARD}
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding local
    PermitOpen 127.0.0.1:{PORT}
    PermitListen none
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PermitTunnel no
    GatewayPorts no
    MaxSessions 0
    ForceCommand /bin/false
    AuthorizedKeysFile {FORWARD_HOME}/.ssh/authorized_keys
{END}
'''

def ssh_candidate(old,block):
    text=old.decode()
    if START in text or END in text:
        need(text.count(START)==text.count(END)==1 and block in text,'ORIGIN_SSH_POLICY_DRIFT')
        return old
    return (text.rstrip('\n')+'\n\n'+block).encode()

def replace_sshd(old,new):
    mode=stat.S_IMODE(SSHD.lstat().st_mode)
    need(safe_root_file(SSHD)==old,'ORIGIN_SSH_CONFIG_CHANGED')
    fd,tmp=tempfile.mkstemp(prefix='.zb-origin-',dir=SSHD.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchmod(f.fileno(),mode);f.write(new);f.flush();os.fsync(f.fileno())
        os.replace(tmp,SSHD)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def verify_sshd(path,web,web_host):
    output(['/usr/sbin/sshd','-t','-f',str(path)])
    lines=output(['/usr/sbin/sshd','-T','-f',str(path),'-C',f'user={FORWARD},host={web_host},addr={web}']).splitlines()
    for v in ('authenticationmethods publickey','passwordauthentication no','kbdinteractiveauthentication no','allowtcpforwarding local',f'permitopen 127.0.0.1:{PORT}','permitlisten none','allowstreamlocalforwarding no','allowagentforwarding no','x11forwarding no','permittty no','permittunnel no','gatewayports no','maxsessions 0','forcecommand /bin/false',f'authorizedkeysfile {FORWARD_HOME}/.ssh/authorized_keys'):
        need(v in lines,'ORIGIN_EFFECTIVE_SSH_POLICY:'+v.split()[0])

def infra_authorize(web,web_host,key):
    check_gateway(DOMAIN)
    key=key_line(key)
    account(FORWARD,FORWARD_HOME,True)
    root_dir(FORWARD_HOME,0o755);root_dir(FORWARD_HOME/'.ssh',0o755)
    auth=f'from="{web}",restrict,port-forwarding,permitopen="127.0.0.1:{PORT}",command="/bin/false" {key} zoebuild-hosted-origin\n'
    install_exact(FORWARD_HOME/'.ssh/authorized_keys',auth.encode())
    old=safe_root_file(SSHD);new=ssh_candidate(old,ssh_policy())
    with tempfile.TemporaryDirectory(prefix='zb-origin-sshd-') as td:
        candidate=P(td)/'sshd_config';candidate.write_bytes(new)
        verify_sshd(candidate,web,web_host)
    if old!=new:
        backup=SSHD.parent/('sshd_config.zoebuild-origin-before-'+__import__('hashlib').sha256(old).hexdigest()[:16])
        install_exact(backup,old,stat.S_IMODE(SSHD.lstat().st_mode))
        replace_sshd(old,new)
        try:
            verify_sshd(SSHD,web,web_host);output(['/usr/bin/systemctl','reload','ssh.service'])
        except Exception:
            replace_sshd(new,old);output(['/usr/bin/systemctl','reload','ssh.service']);raise
    else:
        # A previous interruption may have written the file before reload.
        verify_sshd(SSHD,web,web_host);output(['/usr/bin/systemctl','reload','ssh.service'])
    print('ORIGIN_INFRA_FORWARD_SCOPE=PASS',flush=True)

def units(infra,gateway,bridge):
    ipv4(infra);ipv4(gateway,True)
    need(re.fullmatch(r'[A-Za-z0-9_-]{1,15}',bridge),'ORIGIN_BRIDGE_NAME')
    hardening=f'''User={CLIENT}
Group={CLIENT}
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
'''
    return {
        SSH_UNIT: f'''[Unit]
Description=ZoeBuild private committed website origin
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0
[Service]
{hardening}ExecStart=/usr/bin/ssh -F /dev/null -NT -o BatchMode=yes -o IdentitiesOnly=yes -o IdentityAgent=none -o StrictHostKeyChecking=yes -o UserKnownHostsFile={TRANSPORT}/known_hosts -o GlobalKnownHostsFile=/dev/null -o UpdateHostKeys=no -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=10 -i {TRANSPORT}/client-key -L 127.0.0.1:{PORT}:127.0.0.1:{PORT} {FORWARD}@{infra}
Restart=always
RestartSec=3s
[Install]
WantedBy=multi-user.target
''',
        PROXY_SOCKET:f'''[Unit]
Description=ZoeBuild committed website origin on connector bridge only
Requires=docker.service {SSH_UNIT}
After=docker.service {SSH_UNIT}
[Socket]
ListenStream={gateway}:{PORT}
BindToDevice={bridge}
Accept=no
[Install]
WantedBy=multi-user.target
''',
        PROXY_UNIT:f'''[Unit]
Description=ZoeBuild committed website origin byte relay
Requires={SSH_UNIT}
After={SSH_UNIT}
[Service]
{hardening}ExecStart=/usr/lib/systemd/systemd-socket-proxyd 127.0.0.1:{PORT}
'''
    }

def listener_presence(gateway,bridge,rows):
    # A device-qualified ss address is the same endpoint, not another listener.
    loop=f'127.0.0.1:{PORT}'
    edge=f'{gateway}:{PORT}'
    qualified=f'{gateway}%{bridge}:{PORT}'
    normalized=[edge if row==qualified else row for row in rows]
    expected={loop,edge}
    if not set(normalized)<=expected or len(normalized)!=len(set(normalized)):
        print('ORIGIN_WEB_LISTENER_EVIDENCE='+json.dumps({'expected':sorted(expected),'observed':rows},sort_keys=True),flush=True)
        raise RuntimeError('ORIGIN_WEB_LISTENER_SCOPE')
    return {'loopback':loop in normalized,'bridge':edge in normalized}


def scoped_listeners(gateway,bridge,rows):
    presence=listener_presence(gateway,bridge,rows)
    if not all(presence.values()):
        # Type=simple SSH may be active before authentication/local bind.
        # Only a missing allowed endpoint is retryable, never an unsafe bind.
        print('ORIGIN_WEB_LISTENER_PENDING='+json.dumps(presence,sort_keys=True),flush=True)
        raise RuntimeError('ORIGIN_WEB_LISTENER_NOT_READY')


def web_listener_diagnostics():
    # Capture state before stopping our units. Never emit unit environments,
    # argv, credentials, SSH debug output or arbitrary journal messages.
    for name in (SSH_UNIT,PROXY_SOCKET):
        try:
            raw=output(['/usr/bin/systemctl','show','--property=ActiveState,SubState,Result,ExecMainStatus,NRestarts',name])
            values={}
            for line in raw.splitlines():
                key,sep,value=line.partition('=')
                if sep and key in ('ActiveState','SubState','Result','ExecMainStatus','NRestarts') and re.fullmatch(r'[A-Za-z0-9_-]{1,64}',value):
                    values[key]=value
            print('ORIGIN_WEB_UNIT_STATE='+json.dumps({'unit':name,**values},sort_keys=True),flush=True)
        except (RuntimeError,OSError,subprocess.SubprocessError):
            print('ORIGIN_WEB_UNIT_STATE_UNAVAILABLE='+name,flush=True)


def wait_web_status(expected,infra):
    for attempt in range(12):
        try:web_status(expected,infra);return
        except (RuntimeError,OSError,http.client.HTTPException,subprocess.SubprocessError) as e:
            if attempt==11 or (isinstance(e,RuntimeError) and str(e) in ('ORIGIN_OTHER_NETWORK_NOT_DENIED','ORIGIN_WEB_LISTENER_SCOPE','ORIGIN_NEGATIVE_NAMESPACE_SCOPE')):raise
            time.sleep(2)

def namespace_probe(c,gateway):
    pid=c['State']['Pid'];need(type(pid) is int and pid>1,'ORIGIN_CONNECTOR_PID')
    host='zb-origin-check-'+secrets.token_hex(12)+'.'+DOMAIN
    return output(['/usr/bin/nsenter','--target',str(pid),'--net','--','/usr/bin/curl','--noproxy','*','--silent','--show-error','--max-time','8','--output','/dev/null','--write-out','%{http_code}','--header','Host: '+host,f'http://{gateway}:{PORT}/'],timeout=12)

def web_status(expected,infra):
    gateway,bridge,c=bridge_details(expected)
    for name,body in units(infra,gateway,bridge).items():
        need(safe_root_file(SYSTEMD/name)==body.encode(),'ORIGIN_UNIT_DRIFT:'+name)
    for name in (SSH_UNIT,PROXY_SOCKET):
        need(output(['/usr/bin/systemctl','is-active',name])=='active','ORIGIN_UNIT_INACTIVE:'+name)
        need(output(['/usr/bin/systemctl','is-enabled',name])=='enabled','ORIGIN_UNIT_NOT_PERSISTENT:'+name)
    scoped_listeners(gateway,bridge,listener_addresses())
    need(probe('127.0.0.1')==404,'ORIGIN_LOOPBACK_PROBE')
    need(namespace_probe(c,gateway)=='404','ORIGIN_CONNECTOR_NAMESPACE_PROBE')
    # The unrelated existing worker is not a member of the connector bridge.
    # Test the network namespace without exec'ing application code or creating a container.
    negative=connector.inspect('container',WORKER)
    need(negative['State']['Running'] and connector.NETWORK not in negative['NetworkSettings']['Networks'],'ORIGIN_NEGATIVE_NAMESPACE_SCOPE')
    pid=negative['State']['Pid'];need(type(pid) is int and pid>1,'ORIGIN_NEGATIVE_NAMESPACE_PID')
    args=['/usr/bin/nsenter','--target',str(pid),'--net','--','/usr/bin/curl','--noproxy','*','--silent','--max-time','3','--output','/dev/null',f'http://{gateway}:{PORT}/']
    result=subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=6,check=False)
    need(result.returncode in (7,28),'ORIGIN_OTHER_NETWORK_NOT_DENIED')
    print('HOSTED_OTHER_DOCKER_NETWORK_DENIED=PASS',flush=True)
    print('HOSTED_CONNECTOR_ORIGIN=http://'+gateway+':'+str(PORT),flush=True)
    print('HOSTED_CONNECTOR_UNKNOWN_HOST_DENIED=PASS',flush=True)

def web_install(expected,infra):
    for path in ('/usr/lib/systemd/systemd-socket-proxyd','/usr/bin/nsenter','/usr/bin/curl','/usr/bin/ssh'):
        need(os.access(path,os.X_OK),'ORIGIN_REQUIRED_BINARY_MISSING:'+P(path).name)
    web_identity(infra)
    gateway,bridge,_=bridge_details(expected)
    desired=units(infra,gateway,bridge)
    # Never commandeer an existing listener or overwrite an unrelated unit.
    current=listener_addresses()
    listener_presence(gateway,bridge,current)
    need(not current or all(os.path.lexists(SYSTEMD/n) for n in desired),'ORIGIN_PORT_OCCUPIED')
    with tempfile.TemporaryDirectory(prefix='zb-origin-units-') as td:
        for name,body in desired.items():(P(td)/name).write_text(body)
        output(['/usr/bin/systemd-analyze','verify',*[str(P(td)/n) for n in desired]])
    for name,body in desired.items():install_exact(SYSTEMD/name,body.encode())
    output(['/usr/bin/systemctl','daemon-reload'])
    try:
        output(['/usr/bin/systemctl','enable','--now',SSH_UNIT,PROXY_SOCKET])
        wait_web_status(expected,infra)
    except Exception:
        web_listener_diagnostics()
        # Fail closed on an unverified bridge. Preserve exact configuration/key
        # for an explicit resume; never touch existing DB or application units.
        output(['/usr/bin/systemctl','disable','--now',PROXY_SOCKET,SSH_UNIT])
        output(['/usr/bin/systemctl','stop',PROXY_UNIT])
        raise

def transport_host(action,hostname,expected,web,web_host,infra,key=''):
    need(os.geteuid()==0 and socket.gethostname()==hostname,'ORIGIN_HOST_IDENTITY')
    connector.tunnel_id(expected);ipv4(web);ipv4(infra)
    need(web!=infra and re.fullmatch(r'[A-Za-z0-9.-]{1,253}',web_host),'ORIGIN_TOPOLOGY')
    if action=='infra-status':
        check_gateway(DOMAIN);print('ORIGIN_INFRA_GATEWAY=PASS',flush=True);return
    if action=='infra-transport-status':
        check_gateway(DOMAIN)
        verify_sshd(SSHD,web,web_host)
        auth=safe_root_file(FORWARD_HOME/'.ssh/authorized_keys').decode()
        prefix=f'from="{web}",restrict,port-forwarding,permitopen="127.0.0.1:{PORT}",command="/bin/false" '
        need(auth.startswith(prefix) and auth.endswith(' zoebuild-hosted-origin\n') and len(auth.splitlines())==1,'ORIGIN_FORWARD_AUTH_SCOPE')
        key_line(auth[len(prefix):-len(' zoebuild-hosted-origin\n')])
        print('ORIGIN_INFRA_FORWARD_SCOPE=PASS',flush=True);return
    if action=='web-status':web_status(expected,infra);return
    # Serialize origin changes with the existing deployment lock per host.
    os.umask(0o077)
    st=connector.BASE.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,'ORIGIN_DEPLOYMENT_ROOT_UNSAFE')
    fd=os.open(connector.BASE/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077,'ORIGIN_LOCK_UNSAFE')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if action=='web-prepare':
            bridge_details(expected)
            with socket.create_connection((infra,22),timeout=6):pass
            web_identity(infra)
        elif action=='infra-authorize':infra_authorize(web,web_host,key)
        elif action=='web-install':web_install(expected,infra)
        else:raise RuntimeError('ORIGIN_TRANSPORT_ACTION')
    finally:os.close(fd)

def transport_local(expected,install,confirmed):
    connector.tunnel_id(expected)
    need(not install or confirmed,'ORIGIN_INSTALL_CONFIRMATION_REQUIRED')
    sys.path.insert(0,str(P(__file__).resolve().parent.parent/'production/deployment'));import deploy as engine
    m=engine.manifest(engine.HERE/'release-v1.json');need(m['HOSTING_DOMAIN']==DOMAIN,'ORIGIN_DOMAIN_SCOPE')
    web,web_host=m['HOSTS']['web'];infra,infra_host=m['HOSTS']['infra']
    shared=P(connector.__file__).read_text();code=P(__file__).read_text()
    loader=("import sys,types\nmodule=types.ModuleType('tunnel_connector');sys.modules[module.__name__]=module\n"
        "exec(compile("+repr(shared)+",'connector','exec'),module.__dict__)\n"
        "ns={'__name__':'remote_origin'};exec(compile("+repr(code)+",'origin','exec'),ns)\n"
        "try:ns['transport_host'](*sys.argv[1:])\nexcept Exception as e:\n print('CLOUDFLARE_ORIGIN_TRANSPORT_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)")
    def remote(role,action,key=''):
        args=[action,m['HOSTS'][role][1],expected,web,web_host,infra,key]
        engine.ssh(m,role,'sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+' '.join(shlex.quote(v) for v in args))
    remote('infra','infra-status')
    if install:
        remote('web','web-prepare')
        public=engine.ssh(m,'web','cat '+shlex.quote(str(TRANSPORT/'client-key.pub')),False)
        key=key_line(' '.join(public.split()[:2]))
        remote('infra','infra-authorize',key)
        remote('web','web-install')
    else:
        remote('infra','infra-transport-status')
        remote('web','web-status')
    print('CLOUDFLARE_ORIGIN_TRANSPORT=PASS NO_PROVIDER_WRITES=YES NO_APPLICATION_RESTART=YES',flush=True)


PUBLICATION_KEY=P('/etc/zoebuild-hosting/publication-edge.key')

def key_bytes(path,owner):
    raw=connector.private_read(path,owner,65)
    need(re.fullmatch(rb'[a-f0-9]{64}\n',raw) is not None,'PUBLICATION_KEY_FORMAT')
    return raw


def generate_publication_key(path,announce=True):
    path=P(path).expanduser()
    need(path.is_absolute() and path.parent.is_dir() and not path.parent.is_symlink(),'PUBLICATION_KEY_PATH')
    # Never overwrite or print key material. Keep the file outside the source tree.
    repo=P(__file__).resolve().parents[4]
    need(not path.resolve().is_relative_to(repo),'PUBLICATION_KEY_OUTSIDE_REPOSITORY_REQUIRED')
    st=path.parent.lstat();need(st.st_uid==os.getuid() and not st.st_mode&0o022,'PUBLICATION_KEY_PARENT')
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f:f.write(secrets.token_hex(32).encode()+b'\n');f.flush();os.fsync(f.fileno())
    if announce:print('PUBLICATION_KEY_CREATED=YES KEY_PRINTED=NO PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO',flush=True)


def install_publication_key(path,raw,gid):
    need(re.fullmatch(rb'[a-f0-9]{64}\n',raw) is not None and type(gid) is int and gid>0,'PUBLICATION_KEY_FORMAT')
    for parent in path.parents:
        st=parent.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,'PUBLICATION_KEY_PARENT')
    def verify():
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        with os.fdopen(fd,'rb') as f:
            st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o440 and st.st_nlink==1 and st.st_size==65,'PUBLICATION_KEY_FILE')
            need(secrets.compare_digest(f.read(66),raw),'PUBLICATION_KEY_EXISTS_DIFFERENT_NO_ROTATION')
    if os.path.lexists(path):verify();return
    fd,tmp=tempfile.mkstemp(prefix='.publication-edge-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as f:
            os.fchown(f.fileno(),0,gid);os.fchmod(f.fileno(),0o440);f.write(raw);f.flush();os.fsync(f.fileno())
        # link refuses overwrite, even if a concurrent external admin created it.
        os.link(tmp,path,follow_symlinks=False);os.unlink(tmp)
        fd=os.open(path.parent,os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        verify()
    finally:
        if os.path.lexists(tmp):os.unlink(tmp)


def stage_publication_key_host(hostname,uid,staged):
    need(os.geteuid()==0 and socket.gethostname()==hostname,'PUBLICATION_KEY_HOST_IDENTITY')
    publisher=pwd.getpwnam('zoebuild-publish');need(str(publisher.pw_uid)==uid and publisher.pw_uid>0 and publisher.pw_gid>0,'PUBLICATION_KEY_SERVICE_IDENTITY')
    need(re.fullmatch(r'/tmp/zb-publication-key\.[A-Za-z0-9]{8}/key',staged),'PUBLICATION_KEY_STAGING_PATH')
    p=P(staged);owner=pwd.getpwnam('deploy').pw_uid;st=p.parent.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==owner and stat.S_IMODE(st.st_mode)==0o700,'PUBLICATION_KEY_STAGING_DIR')
    raw=key_bytes(p,owner)
    connector.private_dir(connector.BASE)
    fd=os.open(connector.BASE/'deployment.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1,'PUBLICATION_KEY_LOCK')
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        check_gateway(DOMAIN);enrollment_safe('infra',host_admissions())
        install_publication_key(PUBLICATION_KEY,raw,publisher.pw_gid)
    finally:os.close(fd)
    print('PUBLICATION_EDGE_KEY_STAGED=PASS KEY_PRINTED=NO ROTATION=NO APPLICATION_RESTART=NO',flush=True)


def stage_publication_key_local(path,confirmed):
    need(confirmed,'PUBLICATION_KEY_STAGE_CONFIRMATION_REQUIRED')
    raw=key_bytes(P(path).expanduser(),os.getuid())
    sys.path.insert(0,str(P(__file__).resolve().parent.parent/'production/deployment'));import deploy as engine
    m=engine.manifest(engine.HERE/'release-v1.json');need(m['HOSTING_DOMAIN']==DOMAIN,'PUBLICATION_KEY_DOMAIN_SCOPE')
    shared=P(connector.__file__).read_text();code=P(__file__).read_text()
    loader=("import sys,types\nmodule=types.ModuleType('tunnel_connector');sys.modules[module.__name__]=module\n"
        "exec(compile("+repr(shared)+",'connector','exec'),module.__dict__)\n"
        "ns={'__name__':'remote_origin'};exec(compile("+repr(code)+",'origin','exec'),ns)\n"
        "try:ns['stage_publication_key_host'](*sys.argv[1:])\nexcept Exception as e:\n print('PUBLICATION_KEY_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr,flush=True);sys.exit(1)")
    command='sudo /usr/bin/python3 -I -B -c '+shlex.quote(loader)+' '+shlex.quote(m['HOSTS']['infra'][1])+' '+str(m['HOSTING_UID'])
    connector.private_transfer(engine,m,'infra','publication-key','key',raw,command)
    print('PUBLICATION_KEY_STAGE=PASS PROVIDER_MUTATED=NO PUBLIC_ROUTING_AUTHORIZED=NO',flush=True)


def publication_key_self_test():
    from unittest.mock import patch
    with tempfile.TemporaryDirectory() as tmp:
        path=P(tmp)/'key';generate_publication_key(path,announce=False);raw=key_bytes(path,os.getuid());assert len(raw)==65
        try:generate_publication_key(path)
        except FileExistsError:pass
        else:raise AssertionError('KEY_OVERWRITTEN')
        assert path.read_bytes()==raw
        path.chmod(0o644)
        try:key_bytes(path,os.getuid())
        except RuntimeError:pass
        else:raise AssertionError('UNSAFE_KEY_ACCEPTED')
        path.chmod(0o600)
        # Verify the reusable secret transport without connecting to hosts.
        class Engine:
            SSH_OPTIONS=['-o','StrictHostKeyChecking=yes']
            def __init__(self):self.calls=[]
            def ssh(self,m,role,cmd,tty=True):
                assert role=='infra' and raw.decode().strip() not in cmd
                self.calls.append((cmd,tty));return '/tmp/zb-publication-key.ABCDEFGH' if len(self.calls)==1 else ''
        e=Engine()
        def transfer(args,**kw):
            assert args[:2]==['scp','-p'] and 'StrictHostKeyChecking=yes' in args and P(args[-2]).read_bytes()==raw and stat.S_IMODE(P(args[-2]).stat().st_mode)==0o600 and raw.decode().strip() not in str(args)
        with patch('subprocess.run',side_effect=transfer):connector.private_transfer(e,{'HOSTS':{'infra':['192.0.2.1','fixture']}},'infra','publication-key','key',raw,'sudo fixture')
        assert len(e.calls)==3 and e.calls[1]==('sudo fixture /tmp/zb-publication-key.ABCDEFGH/key',True) and e.calls[2][1] is False
    print('PUBLICATION_KEY_SELF_TEST=PASS (private key generation, no overwrite, private transfer, no secrets in argv; no host access)',flush=True)

def self_test():
    publication_key_self_test()
    from unittest.mock import patch
    enrollment_safe('infra',[{'retained_release_count':0,'fence':'0','pending_admission_present':False}])
    enrollment_safe('web',{'committed_count':0,'reserved_namespace_collision_count':0})
    for role,evidence in [('infra',[{'retained_release_count':1,'fence':'0','pending_admission_present':False}]),('infra',[{'retained_release_count':0,'fence':'1','pending_admission_present':False}]),('infra',[{'retained_release_count':0,'fence':'0','pending_admission_present':True}]),('web',{'committed_count':1,'reserved_namespace_collision_count':0}),('web',{'committed_count':0,'reserved_namespace_collision_count':1})]:
        try:enrollment_safe(role,evidence)
        except RuntimeError:pass
        else:raise AssertionError('ORIGIN_ENROLLMENT_STATE_ACCEPTED')
    print('ORIGIN_ENROLLMENT_STATE_SELF_TEST=PASS (admission-only state, namespace and committed-state denials; no host access)')
    good={'platform_identity_matches':True,'commands':[],'pending_count':1,'committed_count':0,'reserved_namespace_collision_count':0}
    with patch(__name__+'.output',return_value=json.dumps(good)) as f:
        publication_inventory('1234'); sql=f.call_args.args[0][-1]
        assert sql.startswith('BEGIN READ ONLY;') and all(field in sql for field in ('hosted-db:','hosted-runtime:','hosted-resume:','resume_claim_exists','runtime_claim_exists','reserved_hostname','current_saved_revision','resume_error_code')) and 'secretRef' not in sql and 'activationToken' not in sql
        try:publication_inventory("1';DROP TABLE x;")
        except RuntimeError:pass
        else:raise AssertionError('UNSAFE_SQL_ID')
        assert f.call_count==1
    detail={'project':{'id':'project_1','database_required':True,'version':1,'database_resources':1},
            'command':{'version':1,'status':'failed','verification_copy':None,'verification_migration':None,'verification_runtime':None,'operation_id':'operation_1','error_code':'HOSTED_PUBLICATION_PRODUCTION_BUILD_UNCONFIRMED','updated_at':None,'copy_error':None,'migration_error':None,'runtime_error':None,'verification_allocations':[]},
            'custom_domain':None}
    with patch(__name__+'.output',return_value=json.dumps(detail)) as f:
        publication_detail('project_1','my.customer.com');sql=f.call_args.args[0][-1]
        assert sql.startswith('BEGIN READ ONLY;') and sql.endswith(' COMMIT;') and all(name in sql for name in ('database_required','verification_copy','verification_runtime','copy_error','migration_error','runtime_error','verification_allocations','publicationOperationId','my.customer.com')) and 'secretRef' not in sql and 'activationToken' not in sql
        for project,host in (("bad'project",'my.customer.com'),('project_1',"bad'host.com"),('project_1','127.0.0.1'),('project_1','connect.zoebuild.site')):
            try:publication_detail(project,host)
            except RuntimeError:pass
            else:raise AssertionError('UNSAFE_DETAIL_SCOPE')
        assert f.call_count==1
    from contextlib import redirect_stdout
    from io import StringIO
    def test_images(same):
        fixture={'State':{'Running':True},'Config':{'Env':['PRIVATE_SECRET=not-output'],'Image':'ghcr.io/jhector1/zoeskoul-zoebuild@sha256:'+'a'*64},'Image':'sha256:'+'b'*64}
        drift={**fixture,'Image':'sha256:'+'c'*64}
        with patch.object(connector,'inspect',side_effect=[fixture,fixture,fixture if same else drift]),redirect_stdout(StringIO()) as stream:
            worker_inventory()
        lines=stream.getvalue().splitlines()
        assert 'PRIVATE_SECRET' not in stream.getvalue() and 'not-output' not in stream.getvalue()
        result=json.loads(next(line.split('=',1)[1] for line in lines if line.startswith('HOSTED_APPLICATION_IMAGE_PARITY=')))
        assert result['same_image'] is same and set(result['services'])=={'web','worker','authority'}
    test_images(True);test_images(False)
    print('ORIGIN_APPLICATION_IMAGE_PARITY_SELF_TEST=PASS (matched and mismatched image identities; no host access)')
    marker="[ZOE-DB-MIGRATION] { stage: 'prisma-execution', outcome: 'failed', secret: 'not-output' }"
    evidence=migration_stage_summary(marker)
    assert evidence['stages']==[{'marker':'DB-MIGRATION','stage':'prisma-execution','outcome':'failed','elapsed_ms':None}] and 'not-output' not in json.dumps(evidence)
    assert migration_stage_summary("[ZOE-DB-MIGRATION] { stage: 'secret', outcome: 'failed' }")['state']=='no-matching-markers'
    print('ORIGIN_MIGRATION_STAGE_SELF_TEST=PASS (bounded marker projection; no host access)')
    marker={'projectId':'project_1','attemptId':'12345678-1234-4234-8234-123456789abc','stage':'copy-preservation','outcome':'unconfirmed','elapsedMs':11000}
    def line(v):return '[ZOE-DB-MIGRATION-COMPLETION] '+json.dumps(v)
    observed=migration_completion_summary('\n'.join((line(marker),line({**marker,'projectId':'foreign'}),line({**marker,'secret':'not-output'}),line({**marker,'stage':['bad']}))),'project_1','web')
    assert observed['observations']==[{'operation_id':marker['attemptId'],'stage':'copy-preservation','outcome':'unconfirmed','elapsed_ms':11000}]
    assert migration_completion_summary(line(marker),'project_1','infra')['state']=='no-matching-markers'
    assert 'not-output' not in json.dumps(observed)
    print('ORIGIN_MIGRATION_COMPLETION_SELF_TEST=PASS (exact project and operation markers; no raw logs)')
    compile(GRANT_DETAIL_SOURCE,'grant-detail','exec')
    print('ORIGIN_PUBLICATION_DETAIL_SELF_TEST=PASS (scoped read-only SQL, invalid-scope rejection, installed-controller probe syntax; no host access)')
    with patch(__name__+'.listener_addresses',return_value=['0.0.0.0:33109']):
        try:listener_check('127.0.0.1')
        except RuntimeError:pass
        else:raise AssertionError('PUBLIC_LISTENER_ACCEPTED')
    with patch(__name__+'.listener_addresses',return_value=['127.0.0.1:33109']):listener_check('127.0.0.1')
    for addr in ('127.0.0.1','0.0.0.0','8.8.8.8'):
        try:ipv4(addr,True)
        except RuntimeError:pass
        else:raise AssertionError('UNSAFE_BRIDGE_ACCEPTED')
    block=ssh_policy()
    before=b'# existing configuration\n'
    after=ssh_candidate(before,block)
    assert ssh_candidate(after,block)==after and 'PermitOpen 127.0.0.1:33109' in block and 'MaxSessions 0' in block and 'PermitListen none' in block
    try:ssh_candidate(after.replace(b'MaxSessions 0',b'MaxSessions 1'),block)
    except RuntimeError:pass
    else:raise AssertionError('SSH_POLICY_DRIFT_ACCEPTED')
    desired=units('192.0.2.2','172.30.0.1','br-example')
    assert 'BindToDevice=br-example' in desired[PROXY_SOCKET] and 'ListenStream=172.30.0.1:33109' in desired[PROXY_SOCKET] and '127.0.0.1:33109:127.0.0.1:33109' in desired[SSH_UNIT]
    scoped_listeners('172.30.0.1','br-example',['127.0.0.1:33109','172.30.0.1%br-example:33109'])
    for rows in (['0.0.0.0:33109'],['127.0.0.1:33109','172.30.0.1:33109','0.0.0.0:33109']):
        try:scoped_listeners('172.30.0.1','br-example',rows)
        except RuntimeError:pass
        else:raise AssertionError('PUBLIC_ORIGIN_LISTENER_ACCEPTED')
    # A missing endpoint is retryable, but wildcard, unrelated and duplicate
    # listeners still fail closed, even during startup.
    edge='172.30.0.1:33109';loop='127.0.0.1:33109';qualified='172.30.0.1%br-example:33109'
    scoped_listeners('172.30.0.1','br-example',[edge,loop])
    for rows in ([],[loop],[edge],[qualified]):
        try:scoped_listeners('172.30.0.1','br-example',rows)
        except RuntimeError as e:assert str(e)=='ORIGIN_WEB_LISTENER_NOT_READY'
        else:raise AssertionError('INCOMPLETE_ORIGIN_ACCEPTED')
    for rows in ([loop,loop],[loop,edge,qualified],[loop,'172.30.0.1%wrong:33109'],[loop,'[::]:33109'],[loop,'192.0.2.1:33109']):
        try:scoped_listeners('172.30.0.1','br-example',rows)
        except RuntimeError as e:assert str(e)=='ORIGIN_WEB_LISTENER_SCOPE'
        else:raise AssertionError('UNSAFE_ORIGIN_ACCEPTED')
    with patch(__name__+'.web_status',side_effect=[RuntimeError('ORIGIN_WEB_LISTENER_NOT_READY'),None]) as status,patch(__name__+'.time.sleep') as sleep:
        wait_web_status('fixture','192.0.2.2')
        assert status.call_count==2 and sleep.call_count==1
    for code,attempts in (('ORIGIN_WEB_LISTENER_NOT_READY',12),('ORIGIN_WEB_LISTENER_SCOPE',1),('ORIGIN_OTHER_NETWORK_NOT_DENIED',1)):
        with patch(__name__+'.web_status',side_effect=RuntimeError(code)) as status,patch(__name__+'.time.sleep') as sleep:
            try:wait_web_status('fixture','192.0.2.2')
            except RuntimeError as e:assert str(e)==code
            else:raise AssertionError('FAILED_ORIGIN_ACCEPTED')
            assert status.call_count==attempts and sleep.call_count==attempts-1
    with patch(__name__+'.output',return_value='ActiveState=activating\nExecMainStatus=255\nNRestarts=2\nEnvironment=secret'):
        from contextlib import redirect_stdout
        import io
        result=io.StringIO()
        with redirect_stdout(result):web_listener_diagnostics()
        assert 'activating' in result.getvalue() and '255' in result.getvalue() and 'secret' not in result.getvalue()
    print('CLOUDFLARE_ORIGIN_LISTENER_READINESS_SELF_TEST=PASS')
    import base64
    valid='ssh-ed25519 '+base64.b64encode(b'\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20'+b'x'*32).decode()
    assert key_line(valid)==valid
    for invalid in ('ssh-ed25519 invalid',valid+' comment','ssh-rsa '+valid.split()[1]):
        try:key_line(invalid)
        except RuntimeError:pass
        else:raise AssertionError('INVALID_KEY_ACCEPTED')
    print('CLOUDFLARE_ORIGIN_SELF_TEST=PASS (journal inventory, scoped SSH policy, bridge listeners and key fixtures; no host access)')

if __name__=='__main__':
    try:
        parser=argparse.ArgumentParser();parser.add_argument('--tunnel-id');parser.add_argument('--self-test',action='store_true');parser.add_argument('--project-id');parser.add_argument('--custom-hostname');parser.add_argument('--transport',choices=['install','status']);parser.add_argument('--confirm',action='store_true');parser.add_argument('--publication-key-generate');parser.add_argument('--publication-key-stage');args=parser.parse_args()
        need(bool(args.project_id)==bool(args.custom_hostname) and (not args.project_id or not (args.self_test or args.transport or args.publication_key_generate or args.publication_key_stage or args.confirm)),'ORIGIN_DETAIL_ARGUMENT_SCOPE')
        if args.publication_key_generate or args.publication_key_stage:
            need(not (args.self_test or args.transport or args.tunnel_id or (args.publication_key_generate and args.publication_key_stage)),'PUBLICATION_KEY_ARGUMENT_SCOPE')
            if args.publication_key_generate:
                need(not args.confirm,'PUBLICATION_KEY_ARGUMENT_SCOPE');generate_publication_key(args.publication_key_generate)
            else:stage_publication_key_local(args.publication_key_stage,args.confirm)
        elif args.self_test:self_test()
        elif args.transport:transport_local(args.tunnel_id,args.transport=='install',args.confirm)
        else:local(args.tunnel_id,project=args.project_id or '',custom=args.custom_hostname or '')
    except (RuntimeError,OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError) as e:
        print('CLOUDFLARE_ORIGIN_BLOCKED='+(str(e) if isinstance(e,RuntimeError) else type(e).__name__),file=sys.stderr);sys.exit(1)
