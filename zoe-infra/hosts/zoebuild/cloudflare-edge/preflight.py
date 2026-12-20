#!/usr/bin/env python3
"""Cloudflare/PSL inventory and explicitly reviewed initial origin enrollment."""
import argparse
import getpass
import hashlib
import hmac
import os
import time
import http.client
import secrets
import ssl
import json
import re
import sys
import subprocess
import urllib.parse
import urllib.request
import urllib.error
import uuid
from pathlib import Path

PSL='https://publicsuffix.org/list/public_suffix_list.dat'
API='https://api.cloudflare.com/client/v4'
PREVIEW_ZONE='zoebuild.site'
ORIGIN_ZONE='zoeskoul.com'
ORIGIN_HOST='preview-origin.zoeskoul.com'
ROOT=Path(__file__).resolve().parents[4]
SNAPSHOT=ROOT/'apps/zoebuild/src/lib/build/publicSuffixList.snapshot.ts'
MANIFEST=Path(__file__).resolve().parent.parent/'production/deployment/release-v1.json'
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None

def request_url(url,token=None,method='GET',payload=None):
    headers={'User-Agent':'ZoeBuild-edge-preflight/1','Accept':'application/json' if token else 'text/plain'}
    if token:headers['Authorization']='Bearer '+token
    if payload is not None:headers['Content-Type']='application/json'
    try:
        with urllib.request.build_opener(NoRedirect()).open(urllib.request.Request(url,headers=headers,method=method,data=None if payload is None else json.dumps(payload,separators=(',',':')).encode()),timeout=15) as response:
            raw=response.read(4*1024*1024+1)
            if len(raw)>4*1024*1024:raise ValueError('RESPONSE_LIMIT')
            return raw.decode('utf-8')
    except urllib.error.HTTPError as e:raise ValueError('HTTP_'+str(e.code)) from None
    except (urllib.error.URLError,TimeoutError,OSError,UnicodeError):raise ValueError('NETWORK_UNAVAILABLE') from None

def read_url(url,token=None):
    return request_url(url,token)

def private_psl(text):
    begin='// ===BEGIN PRIVATE DOMAINS===';end='// ===END PRIVATE DOMAINS==='
    if text.count(begin)!=1 or text.count(end)!=1 or begin not in text.split(end,1)[0]:raise ValueError('PSL_FORMAT')
    return {line.strip() for line in text.split(begin,1)[1].split(end,1)[0].splitlines() if line.strip() and not line.strip().startswith('//')}

def bundled_psl(text):
    match=re.search(r'^export const PRIVATE_RULES=(".*");\s*$',text,re.M)
    if not match:raise ValueError('BUNDLED_PSL_FORMAT')
    return set(json.loads(match[1]).splitlines())

def get_api(path,token,read=read_url):
    if not re.fullmatch(r'/zones(?:/[a-f0-9]{32}/(?:dns_records|workers/routes|custom_hostnames))?(?:\?[^#]*)?',path):raise ValueError('API_SCOPE')
    data=json.loads(read(API+path,token))
    if not isinstance(data,dict) or data.get('success') is not True or not isinstance(data.get('result'),list):raise ValueError('API_DENIED')
    return data

def zone(name,token,read=read_url):
    data=get_api('/zones?'+urllib.parse.urlencode({'name':name,'per_page':50}),token,read)
    rows=[r for r in data['result'] if r.get('name')==name]
    if len(rows)!=1 or not re.fullmatch('[a-f0-9]{32}',rows[0].get('id','')):raise ValueError('ZONE_NOT_UNIQUE_OR_ACCESSIBLE')
    return rows[0]

def records_summary(data,name):
    rows=[r for r in data['result'] if r.get('name')==name]
    info=data.get('result_info',{})
    if info.get('total_pages',1)>1:raise ValueError('DNS_INVENTORY_INCOMPLETE')
    return {'count':len(rows),'proxied':any(r.get('proxied') is True for r in rows),'tunnel_cname':any(r.get('type')=='CNAME' and isinstance(r.get('content'),str) and r['content'].endswith('.cfargotunnel.com') for r in rows)}

def report(token,read=read_url):
    for name,dns_names in [(PREVIEW_ZONE,['*.'+PREVIEW_ZONE,'publish-origin.'+PREVIEW_ZONE,'connect.'+PREVIEW_ZONE]),(ORIGIN_ZONE,[ORIGIN_HOST])]:
        z=zone(name,token,read);p='/zones/'+z['id'];print('CLOUDFLARE_ZONE='+json.dumps({'name':name,'active':z.get('status')=='active'}))
        for dns_name in dns_names:
            try:
                d=get_api(p+'/dns_records?'+urllib.parse.urlencode({'name':dns_name,'per_page':100}),token,read)
                print('CLOUDFLARE_DNS='+json.dumps({'name':dns_name,**records_summary(d,dns_name)}))
            except (ValueError,KeyError,TypeError):print('CLOUDFLARE_DNS=UNAVAILABLE '+dns_name)
        if name==PREVIEW_ZONE:
            try:
                d=get_api(p+'/workers/routes',token,read)
                routes=d['result'];print('CLOUDFLARE_WORKER_ROUTES='+json.dumps({'count':len(routes),'wildcard_present':any(r.get('pattern') in ('*.'+name+'/*','https://*.'+name+'/*','*'+name+'/*','*/*') for r in routes)}))
            except (ValueError,KeyError,TypeError):print('CLOUDFLARE_WORKER_ROUTES=UNAVAILABLE')
            try:
                d=get_api(p+'/custom_hostnames?per_page=1',token,read);total=d.get('result_info',{}).get('total_count')
                print('CLOUDFLARE_SAAS_INVENTORY='+json.dumps({'readable':True,'total':total if type(total) is int else None}))
            except (ValueError,KeyError,TypeError) as e:
                code=str(e) if re.fullmatch(r'HTTP_[0-9]{3}|API_DENIED|NETWORK_UNAVAILABLE',str(e)) else 'UNCONFIRMED'
                print('CLOUDFLARE_SAAS_INVENTORY=UNAVAILABLE '+code)

# The public origin enrollment is deliberately separate from wildcard routing.
# Cloudflare's configuration update replaces the entire ingress configuration;
# inventory and fingerprint the complete object before authorizing any write.
PUBLISH_ORIGIN='publish-origin.'+PREVIEW_ZONE
ORIGIN_SERVICE='http://172.30.0.1:33109'

def fingerprint(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode()).hexdigest()

def tunnel_result(path,token,read):
    body=json.loads(read(API+path,token))
    if not isinstance(body,dict) or body.get('success') is not True or not isinstance(body.get('result'),dict):raise ValueError('TUNNEL_CONFIG_UNAVAILABLE')
    return body['result']

def tunnel_config(account,tunnel,token,read=read_url):
    if not re.fullmatch(r'[a-f0-9]{32}',account) or str(uuid.UUID(tunnel))!=tunnel:raise ValueError('TUNNEL_IDENTITY')
    path=f'/accounts/{account}/cfd_tunnel/{tunnel}'
    # Configuration identity/source fields are optional in Cloudflare's GET
    # schema. Bind the response to the independently verified tunnel resource.
    meta=tunnel_result(path,token,read)
    checks={'tunnelIdMatches':meta.get('id')==tunnel,'accountMatches':meta.get('account_tag')==account,'remotelyManaged':meta.get('config_src')=='cloudflare','notDeleted':'deleted_at' in meta and meta['deleted_at'] is None,'cloudflaredType':meta.get('tun_type')=='cfd_tunnel'}
    if 'remote_config' in meta:checks['remoteConfigConsistent']=meta['remote_config'] is True
    print('CLOUDFLARE_TUNNEL_IDENTITY_CHECKS='+json.dumps(checks,sort_keys=True))
    if not all(checks.values()):raise ValueError('TUNNEL_METADATA_IDENTITY')
    row=tunnel_result(path+'/configurations',token,read);cfg=row.get('config')
    # Omitted optional fields are not equivalent to an explicit conflict.
    # Never print raw provider configuration, identifiers, or credentials.
    def field(name,expected):
        return 'omitted' if name not in row else ('match' if row[name]==expected else 'conflict')
    evidence={'tunnelId':field('tunnel_id',tunnel),'accountId':field('account_id',account),'source':field('source','cloudflare'),'versionValid':type(row.get('version')) is int and row['version']>=0,'configObject':isinstance(cfg,dict),'configState':('omitted' if 'config' not in row else 'null' if cfg is None else 'object' if isinstance(cfg,dict) else 'invalid'),'versionZero':type(row.get('version')) is int and row['version']==0}
    print('CLOUDFLARE_TUNNEL_CONFIG_CHECKS='+json.dumps(evidence,sort_keys=True))
    if any(evidence[k]=='conflict' for k in ('tunnelId','accountId','source')) or not evidence['versionValid']:raise ValueError('TUNNEL_CONFIG_IDENTITY')
    # A version-zero remote configuration may not have been initialized.
    # Preserve that observation rather than pretending the catch-all exists.
    if evidence['configObject']:return row['version'],cfg
    if evidence['versionZero'] and evidence['configState'] in ('null','omitted'):
        return row['version'],None
    raise ValueError('TUNNEL_CONFIG_SHAPE_UNCONFIRMED')

def enrollment_plan(cfg,dns,tunnel,*,initial=False):
    # Never modify or replace an existing wildcard, catch-all, path rule,
    # global origin request override, or mismatched exact record.
    if initial is not (cfg is None):raise ValueError('ORIGIN_INITIAL_STATE_UNCONFIRMED')
    current=cfg
    if initial:cfg={'ingress':[{'service':'http_status:404'}]}
    if not isinstance(cfg,dict) or not isinstance(dns,dict) or not isinstance(dns.get('result'),list):raise ValueError('ORIGIN_INVENTORY_SHAPE')
    rules=cfg.get('ingress')
    if not isinstance(rules,list) or not rules or any(not isinstance(r,dict) or not isinstance(r.get('service'),str) for r in rules):raise ValueError('ORIGIN_INGRESS_SHAPE')
    if rules[-1]!={'service':'http_status:404'} or any(not isinstance(r.get('hostname'),str) or not r['hostname'] for r in rules[:-1]):raise ValueError('ORIGIN_CATCHALL_NOT_SAFE')
    if cfg.get('originRequest') not in (None,{}):raise ValueError('ORIGIN_GLOBAL_SETTINGS_REVIEW_REQUIRED')
    desired={'hostname':PUBLISH_ORIGIN,'service':ORIGIN_SERVICE}
    exact=[r for r in rules[:-1] if r['hostname'].lower().rstrip('.')==PUBLISH_ORIGIN]
    if len(exact)>1 or (exact and exact[0]!=desired):raise ValueError('ORIGIN_EXISTING_RULE_CONFLICT')
    # A wildcard matching the reserved origin could shadow the exact route.
    if any('*' in r['hostname'] for r in rules[:-1]):raise ValueError('ORIGIN_WILDCARD_REVIEW_REQUIRED')
    info=dns.get('result_info')
    if not isinstance(info,dict) or type(info.get('total_pages')) is not int or info['total_pages']>1 or info['total_pages']<0 or type(info.get('total_count')) is not int or info['total_count']!=len(dns['result']):raise ValueError('ORIGIN_DNS_INVENTORY_INCOMPLETE')
    rows=dns['result'];target=tunnel+'.cfargotunnel.com'
    if any(not isinstance(r,dict) or r.get('name')!=PUBLISH_ORIGIN for r in rows):raise ValueError('ORIGIN_DNS_SCOPE')
    if len(rows)>1 or (rows and (rows[0].get('type')!='CNAME' or rows[0].get('content')!=target or rows[0].get('proxied') is not True or not re.fullmatch(r'[a-f0-9]{32}',str(rows[0].get('id',''))))):raise ValueError('ORIGIN_EXISTING_DNS_CONFLICT')
    candidate={**cfg,'ingress':rules if exact else [*rules[:-1],desired,rules[-1]]}
    return {'hostname':PUBLISH_ORIGIN,'service':ORIGIN_SERVICE,'dnsTarget':target,'ingressAction':'initialize' if initial else 'retain' if exact else 'add-before-catchall','dnsAction':'retain' if rows else 'create-proxied-cname','existingIngressCount':0 if initial else len(rules),'candidateIngressCount':len(candidate['ingress']),'currentConfigSha256':fingerprint(current),'candidateConfigSha256':fingerprint(candidate),'currentDnsSha256':fingerprint(rows)}

def origin_inventory(tunnel,token,read=read_url):
    if str(uuid.UUID(tunnel))!=tunnel:raise ValueError('TUNNEL_IDENTITY')
    z=zone(PREVIEW_ZONE,token,read)
    if z.get('status')!='active' or not isinstance(z.get('account'),dict):raise ValueError('ORIGIN_ZONE_NOT_ACTIVE')
    account=z['account'].get('id','');version,cfg=tunnel_config(account,tunnel,token,read)
    dns=get_api('/zones/'+z['id']+'/dns_records?'+urllib.parse.urlencode({'name':PUBLISH_ORIGIN,'per_page':100}),token,read)
    plan={'zoneId':z['id'],'accountId':account,'tunnelId':tunnel,'tunnelConfigVersion':version,'currentConfigState':'uninitialized' if cfg is None else 'configured',**enrollment_plan(cfg,dns,tunnel,initial=version==0 and cfg is None)}
    if cfg is not None:
        evidence=initial_config_evidence(cfg)
        plan['initialConfigEquivalent']=all(evidence.values())
        print('CLOUDFLARE_ORIGIN_CONFIG_EQUIVALENCE='+json.dumps(evidence,sort_keys=True))
    return plan

def report_origin_enrollment(tunnel,token,read=read_url):
    plan=origin_inventory(tunnel,token,read)
    print('CLOUDFLARE_ORIGIN_ENROLLMENT_PLAN='+json.dumps(plan,sort_keys=True))
    print('CLOUDFLARE_ORIGIN_ENROLLMENT_PLAN_SHA256='+fingerprint(plan))
    print('ORIGIN_ENROLLMENT_PLAN=PASS PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO')
    print('PUBLIC_ROUTING_AUTHORIZED=NO PREVIEW_CUTOVER_AUTHORIZED=NO')


# This write operation intentionally supports only an empty tunnel or a
# previously enrolled exact two-rule configuration. It cannot update unrelated
# ingress, DNS records, wildcard routing, Workers, or previews.
def initial_candidate():
    return {'ingress':[{'hostname':PUBLISH_ORIGIN,'service':ORIGIN_SERVICE},{'service':'http_status:404'}]}

def initial_config_evidence(cfg):
    # Cloudflare GET may materialize documented top-level default settings.
    # Only allow explicit harmless representations; never discard unknown
    # settings, active private routing, or any ingress rule differences.
    # The complete original config remains in the plan's raw fingerprint.
    warp=cfg.get('warp-routing')
    return {
        'exactIngress':cfg.get('ingress')==initial_candidate()['ingress'],
        'knownTopLevelFields':set(cfg)<= {'ingress','originRequest','warp-routing'},
        'noGlobalOriginOverride':cfg.get('originRequest') is None or cfg.get('originRequest')=={},
        'noEnabledWarpRouting':'warp-routing' not in cfg or (isinstance(warp,dict) and set(warp)=={'enabled'} and warp['enabled'] is False),
    }

def initial_scope(plan):
    action=plan['ingressAction']
    if action=='initialize':
        safe=(plan['currentConfigState']=='uninitialized' and plan['tunnelConfigVersion']==0 and plan['existingIngressCount']==0 and plan['candidateIngressCount']==2 and plan['currentConfigSha256']==fingerprint(None) and plan['candidateConfigSha256']==fingerprint(initial_candidate()))
    elif action=='retain':
        safe=(plan['currentConfigState']=='configured' and plan['tunnelConfigVersion']>0 and plan['existingIngressCount']==2 and plan['candidateIngressCount']==2 and plan.get('initialConfigEquivalent') is True and plan['currentConfigSha256']==plan['candidateConfigSha256'])
    else:safe=False
    if not safe:raise ValueError('ORIGIN_INITIAL_ENROLLMENT_SCOPE')

def origin_write(plan,action,token,request=request_url):
    initial_scope(plan)
    if not re.fullmatch('[a-f0-9]{32}',plan['accountId']) or not re.fullmatch('[a-f0-9]{32}',plan['zoneId']) or str(uuid.UUID(plan['tunnelId']))!=plan['tunnelId']:raise ValueError('ORIGIN_WRITE_IDENTITY')
    if action=='initialize' and plan['ingressAction']=='initialize' and plan['tunnelConfigVersion']==0 and plan['currentConfigSha256']==fingerprint(None):
        method='PUT';path=f"/accounts/{plan['accountId']}/cfd_tunnel/{plan['tunnelId']}/configurations";payload={'config':initial_candidate()}
    elif action=='create-dns' and plan['ingressAction']=='retain' and plan['dnsAction']=='create-proxied-cname' and plan['currentDnsSha256']==fingerprint([]):
        method='POST';path=f"/zones/{plan['zoneId']}/dns_records";payload={'type':'CNAME','name':PUBLISH_ORIGIN,'content':plan['tunnelId']+'.cfargotunnel.com','proxied':True,'ttl':1}
    else:raise ValueError('ORIGIN_WRITE_SCOPE')
    result=json.loads(request(API+path,token,method,payload))
    if not isinstance(result,dict) or result.get('success') is not True or not isinstance(result.get('result'),dict):raise ValueError('ORIGIN_WRITE_UNCONFIRMED')

def check_initial_origin(tunnel):
    # Reuse the exact existing live SSH/connector/gateway checks; no writes.
    import origin_integration
    origin_integration.transport_local(tunnel,False,False)
    origin_integration.local(tunnel,enrollment=True)

def apply_origin_enrollment(tunnel,expected,read_token,write_token,read=read_url,request=request_url,host_check=check_initial_origin):
    if not re.fullmatch('[a-f0-9]{64}',expected) or read_token==write_token:raise ValueError('ORIGIN_REVIEW_OR_TOKEN_SCOPE')
    def observed():return origin_inventory(tunnel,read_token,read)
    plan=observed();initial_scope(plan)
    if fingerprint(plan)!=expected:raise ValueError('ORIGIN_REVIEW_PLAN_DRIFT')
    host_check(tunnel)
    # Recheck after the live checks, immediately before dispatch. Cloudflare
    # does not expose an atomic config compare-and-swap in this operation.
    plan=observed();initial_scope(plan)
    if fingerprint(plan)!=expected:raise ValueError('ORIGIN_REVIEW_PLAN_DRIFT')
    identities=tuple(plan[k] for k in ('accountId','zoneId','tunnelId'))
    def recheck():
        new=observed();initial_scope(new)
        if tuple(new[k] for k in ('accountId','zoneId','tunnelId'))!=identities:raise ValueError('ORIGIN_WRITE_IDENTITY_DRIFT')
        return new
    attempted=False
    try:
        if plan['ingressAction']=='initialize':
            attempted=True
            print('ORIGIN_PROVIDER_DISPATCH=initialize',flush=True)
            origin_write(plan,'initialize',write_token,request)
            new=recheck()
            if new['ingressAction']!='retain' or new['tunnelConfigVersion']<=plan['tunnelConfigVersion'] or new['currentDnsSha256']!=plan['currentDnsSha256']:raise ValueError('ORIGIN_INGRESS_WRITE_UNCONFIRMED')
            plan=new
            print('ORIGIN_INGRESS_VERIFIED=PASS',flush=True)
        if plan['dnsAction']=='create-proxied-cname':
            new=recheck()
            if fingerprint(new)!=fingerprint(plan):raise ValueError('ORIGIN_DNS_PREWRITE_DRIFT')
            attempted=True
            print('ORIGIN_PROVIDER_DISPATCH=create-dns',flush=True)
            origin_write(plan,'create-dns',write_token,request)
            new=recheck()
            if new['dnsAction']!='retain' or new['ingressAction']!='retain' or new['tunnelConfigVersion']!=plan['tunnelConfigVersion'] or new['currentConfigSha256']!=plan['currentConfigSha256']:raise ValueError('ORIGIN_DNS_WRITE_UNCONFIRMED')
            plan=new
        if plan['ingressAction']!='retain' or plan['dnsAction']!='retain':raise ValueError('ORIGIN_ENROLLMENT_UNCONFIRMED')
    except (ValueError,KeyError,TypeError,OSError,RuntimeError):
        if attempted:print('ORIGIN_PROVIDER_OUTCOME=UNCONFIRMED RUN_FRESH_READ_ONLY_PLAN=YES NO_AUTOMATIC_RETRY=YES',file=sys.stderr,flush=True)
        raise
    print('ORIGIN_ENROLLMENT_CONFIG=PASS PROVIDER_WRITES_DISPATCHED='+('YES' if attempted else 'NO'),flush=True)
    print('ORIGIN_ENROLLMENT_FINAL_PLAN_SHA256='+fingerprint(plan),flush=True)
    print('PUBLIC_ROUTING_AUTHORIZED=NO PREVIEW_CUTOVER_AUTHORIZED=NO WILDCARD_ROUTE_WRITES=NO APPLICATION_RESTART=NO',flush=True)

def public_origin_probe(connect=http.client.HTTPSConnection):
    # Fixed reserved origin only. No credentials, redirects, cookies, proxy,
    # public customer routing, or mutation. TLS validates hostname and trust.
    path='/__zb_origin_check_'+secrets.token_hex(16)
    conn=connect(PUBLISH_ORIGIN,443,timeout=15,context=ssl.create_default_context())
    try:
        conn.request('GET',path,headers={'Accept':'text/html','Accept-Encoding':'identity','Cache-Control':'no-cache, no-store','Connection':'close','User-Agent':'ZoeBuild-edge-preflight/1'})
        response=conn.getresponse()
        raw=response.read(16385)
        status=response.status
        ray=response.getheader('CF-Ray','')
        cached=response.getheader('CF-Cache-Status','').upper()
        mime=response.getheader('Content-Type','').lower()
        gateway_shape=(b'<h1>Error response</h1>' in raw and b'<p>Error code: 404</p>' in raw and b'<p>Message: Not Found.</p>' in raw)
        checks={'status':status,'tlsVerified':True,'cloudflareResponse':bool(re.fullmatch(r'[0-9a-fA-F]{16,32}-[A-Z0-9]{3,8}',ray)),'gatewayDenialShape':gateway_shape and mime.startswith('text/html'),'boundedBody':len(raw)<=16384,'noCachedHit':cached in ('','DYNAMIC','BYPASS','MISS'),'noRedirect':not response.getheader('Location'),'noCookie':not response.getheader('Set-Cookie')}
    except (OSError,http.client.HTTPException) as e:
        raise ValueError('ORIGIN_HTTPS_CONNECTION_UNCONFIRMED') from None
    finally:conn.close()
    print('CLOUDFLARE_PUBLIC_ORIGIN_HTTPS_CHECKS='+json.dumps(checks,sort_keys=True),flush=True)
    if status!=404 or not all(value is True for key,value in checks.items() if key!='status'):
        raise ValueError('ORIGIN_HTTPS_DENIAL_UNCONFIRMED')
    # An externally observed denial is not cryptographic proof of backend
    # identity, authenticated customer routing, or a full publication test.
    print('ORIGIN_PUBLIC_HTTPS_NEGATIVE_PROBE=PASS',flush=True)
    print('PUBLIC_ROUTING_AUTHORIZED=NO PREVIEW_CUTOVER_AUTHORIZED=NO PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO',flush=True)


PUBLICATION_CANARY='zb-origin-check-publication.'+PREVIEW_ZONE
PUBLICATION_PROBE_PATH='/_zoebuild_origin_probe/v1'


def publication_probe(key_file=None,canary=False,connect=http.client.HTTPSConnection,announce=True):
    # Direct signed probe verifies the deployed gateway and matching key before
    # any Worker route is enabled. Canary verifies the exact Worker->Tunnel->
    # gateway route. Both touch only a fixed credential-free synthetic endpoint.
    if canary:
        if key_file is not None:raise ValueError('PUBLICATION_PROBE_ARGUMENT_SCOPE')
        key=None
    else:
        if not key_file:raise ValueError('PUBLICATION_PROBE_KEY_REQUIRED')
        import origin_integration as integration
        key=integration.key_bytes(Path(key_file).expanduser(),os.getuid())[:-1]
    host=PUBLICATION_CANARY if canary else PUBLISH_ORIGIN
    path=PUBLICATION_PROBE_PATH+'?nonce='+secrets.token_hex(16)
    def request(headers,expected):
        conn=connect(host,443,timeout=15,context=ssl.create_default_context())
        try:
            conn.request('GET',path,headers={'Accept-Encoding':'identity','Cache-Control':'no-cache, no-store','Connection':'close','User-Agent':'ZoeBuild-edge-preflight/1',**headers})
            res=conn.getresponse();body=res.read(16385)
            checks={'statusMatches':res.status==expected,'cloudflareResponse':bool(re.fullmatch(r'[0-9a-fA-F]{16,32}-[A-Z0-9]{3,8}',res.getheader('CF-Ray',''))),'noCachedHit':res.getheader('CF-Cache-Status','').upper() in ('','DYNAMIC','BYPASS','MISS'),'noCookie':not res.getheader('Set-Cookie'),'noRedirect':not res.getheader('Location'),'expectedBody':body==b'' if expected==204 else len(body)<=16384 and b'<p>Error code: 404</p>' in body}
        except (OSError,http.client.HTTPException) as exc:
            if canary:print('PUBLICATION_CANARY_CONNECTION_FAILURE='+type(exc).__name__,flush=True)
            raise ValueError('PUBLICATION_PROBE_UNCONFIRMED') from None
        finally:conn.close()
        if not all(checks.values()):
            if canary:
                cache=res.getheader('CF-Cache-Status','').upper()
                safe_cache=cache if cache in ('','DYNAMIC','BYPASS','MISS','HIT','NONE/UNKNOWN','EXPIRED','REVALIDATED','STALE','UPDATING') else 'OTHER'
                stage=res.getheader('x-zoebuild-canary-stage','')
                stage=stage if stage in ('proof','fetch','response') else 'unreported'
                print('PUBLICATION_CANARY_PROBE_EVIDENCE='+json.dumps({'workerStage':stage,'status':res.status,'checks':checks,'cacheStatus':safe_cache,'bodyBytes':len(body),'workerErrorShape':body==b'Preview transport unavailable.'},sort_keys=True),flush=True)
            raise ValueError('PUBLICATION_PROBE_FAILED')
    if canary:request({},204)
    else:
        stamp=str(int(time.time()));msg='\n'.join(('publication-origin-v1',PUBLISH_ORIGIN,PUBLICATION_CANARY,'GET',path,stamp,'-')).encode('ascii');proof=hmac.new(key,msg,hashlib.sha256).hexdigest()
        headers={'x-zoebuild-publication-host':PUBLICATION_CANARY,'x-zoebuild-publication-timestamp':stamp,'x-zoebuild-publication-proof':proof}
        request({},404);request({**headers,'x-zoebuild-publication-proof':('0' if proof[0]!='0' else '1')+proof[1:]},404);request(headers,204)
    if announce:print(('PUBLICATION_WORKER_CANARY' if canary else 'PUBLICATION_AUTHENTICATED_ORIGIN')+'=PASS TLS_VERIFIED=YES PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO PUBLIC_ROUTING_AUTHORIZED=NO PREVIEW_CUTOVER_AUTHORIZED=NO',flush=True)


def publication_canary_config():
    # Render only; no provider writes, no secret material, no wildcard route.
    base=Path(__file__).resolve().parent
    cfg=json.loads((base/'wrangler.candidate.json').read_text())
    if (cfg.get('main')!='preview-worker.mjs' or cfg.get('name')!='zoebuild-preview-edge' or cfg.get('workers_dev') is not False or cfg.get('preview_urls') is not False or 'routes' in cfg or 'route' in cfg or cfg.get('vars',{}).get('PUBLISHED_ROUTING_MODE')!='disabled' or cfg['vars'].get('PREVIEW_DOMAIN')!=PREVIEW_ZONE or cfg['vars'].get('PUBLISH_ORIGIN_HOST')!=PUBLISH_ORIGIN or any('SECRET' in k for k in cfg['vars'])):raise ValueError('PUBLICATION_CANARY_CONFIG_DRIFT')
    cfg['main']=str(base/'preview-worker.mjs')
    cfg['vars']['PUBLISHED_ROUTING_MODE']='authenticated-origin-canary-v1'
    cfg['vars']['CUSTOM_HOSTNAME_MODE']='disabled'
    cfg['vars']['PUBLISHED_WEBSOCKET_MODE']='disabled'
    cfg['vars']['PUBLISHED_HTTP_MODE']='bounded-v1'
    cfg['routes']=[{'pattern':PUBLICATION_CANARY+'/*','zone_name':PREVIEW_ZONE}]
    return cfg


def publication_probe_self_test():
    from unittest.mock import patch
    import origin_integration as integration
    from tempfile import TemporaryDirectory
    calls=[]
    class Response:
        def __init__(self,status):self.status=status
        def read(self,n):return b'' if self.status==204 else b'<p>Error code: 404</p>'
        def getheader(self,key,default=None):return '1234567890abcdef-DFW' if key=='CF-Ray' else default
    class Connection:
        def __init__(self,host,port,**kw):self.host=host;assert port==443 and kw['context'].check_hostname
        def request(self,method,path,headers):
            assert method=='GET' and path.startswith(PUBLICATION_PROBE_PATH+'?nonce=');calls.append((self.host,headers))
            proof=headers.get('x-zoebuild-publication-proof');stamp=headers.get('x-zoebuild-publication-timestamp')
            if self.host==PUBLICATION_CANARY:self.status=204;assert proof is None
            elif not proof:self.status=404
            else:
                msg='\n'.join(('publication-origin-v1',PUBLISH_ORIGIN,PUBLICATION_CANARY,'GET',path,stamp,'-')).encode();expected=hmac.new(b'b'*64,msg,hashlib.sha256).hexdigest();self.status=204 if proof==expected else 404
        def getresponse(self):return Response(self.status)
        def close(self):pass
    with TemporaryDirectory() as td:
        key=Path(td)/'key';key.write_bytes(b'b'*64+b'\n');key.chmod(0o600)
        publication_probe(key,connect=Connection,announce=False);publication_probe(canary=True,connect=Connection,announce=False)
        assert [host for host,_ in calls]==[PUBLISH_ORIGIN]*3+[PUBLICATION_CANARY]
        assert all('b'*64 not in str(h) for _,h in calls)
        with patch.object(Response,'getheader',return_value='bad'):
            try:publication_probe(canary=True,connect=Connection,announce=False)
            except ValueError as e:assert str(e)=='PUBLICATION_PROBE_FAILED'
            else:raise AssertionError('BAD_CANARY_ACCEPTED')
    cfg=publication_canary_config();assert cfg['routes']==[{'pattern':PUBLICATION_CANARY+'/*','zone_name':PREVIEW_ZONE}] and cfg['vars']['PUBLISHED_ROUTING_MODE']=='authenticated-origin-canary-v1' and not cfg['workers_dev'] and not cfg['preview_urls']
    print('PUBLICATION_AUTHENTICATED_PROBE_SELF_TEST=PASS (fixed hosts, negative/forged/positive proof, no key in headers, TLS, no network)')

def public_origin_probe_self_test():
    import contextlib,io
    body=b'<h1>Error response</h1><p>Error code: 404</p><p>Message: Not Found.</p>'
    headers={'CF-Ray':'1234567890abcdef-ORD','CF-Cache-Status':'DYNAMIC','Content-Type':'text/html;charset=utf-8'}
    def run(status=404,raw=body,overrides=None,fail=False):
        closed=[]
        class Response:
            def read(self,n):
                assert n==16385;return raw[:n]
            def getheader(self,k,default=None):return {**headers,**(overrides or {})}.get(k,default)
        class Conn:
            def __init__(self,host,port,timeout,context):
                assert host==PUBLISH_ORIGIN and port==443 and timeout==15 and context.check_hostname and context.verify_mode==ssl.CERT_REQUIRED
            def request(self,method,path,headers):
                assert method=='GET' and re.fullmatch(r'/__zb_origin_check_[a-f0-9]{32}',path) and 'Authorization' not in headers and 'Cookie' not in headers
                if fail:raise OSError('fixture')
            def getresponse(self):
                r=Response();r.status=status;return r
            def close(self):closed.append(True)
        capture=io.StringIO()
        with contextlib.redirect_stdout(capture):
            try:public_origin_probe(Conn)
            finally:assert closed==[True]
        assert 'ORIGIN_PUBLIC_HTTPS_NEGATIVE_PROBE=PASS' in capture.getvalue()
    run()
    for kwargs in ({'status':200},{'status':302},{'status':502},{'raw':b'404 page not found'},{'raw':body+b'x'*16385},{'overrides':{'CF-Ray':''}},{'overrides':{'CF-Cache-Status':'HIT'}},{'overrides':{'Location':'https://other.example'}},{'overrides':{'Set-Cookie':'fixture=1'}},{'overrides':{'Content-Type':'text/plain'}},{'fail':True}):
        try:run(**kwargs)
        except ValueError as e:assert str(e) in ('ORIGIN_HTTPS_DENIAL_UNCONFIRMED','ORIGIN_HTTPS_CONNECTION_UNCONFIRMED')
        else:raise AssertionError('ORIGIN_HTTPS_FALSE_ACCEPTANCE')
    print('CLOUDFLARE_PUBLIC_ORIGIN_HTTPS_SELF_TEST=PASS (TLS validation, fixed host, eleven negative fixtures; no network)')

def origin_enrollment_self_test():
    tunnel='84a2875d-5d23-4c1b-b02c-f5f8eeb51fc8';account='b'*32
    cfg={'ingress':[{'hostname':'unrelated.example','service':'http://localhost:8080'},{'service':'http_status:404'}]}
    dns={'result':[],'result_info':{'total_count':0,'total_pages':1}}
    original=fingerprint(cfg);plan=enrollment_plan(cfg,dns,tunnel)
    assert plan['ingressAction']=='add-before-catchall' and plan['dnsAction']=='create-proxied-cname' and plan['candidateIngressCount']==3 and fingerprint(cfg)==original
    enrolled={'ingress':[cfg['ingress'][0],{'hostname':PUBLISH_ORIGIN,'service':ORIGIN_SERVICE},cfg['ingress'][-1]]}
    present={'result':[{'name':PUBLISH_ORIGIN,'id':'c'*32,'type':'CNAME','content':tunnel+'.cfargotunnel.com','proxied':True}],'result_info':{'total_count':1,'total_pages':1}}
    same=enrollment_plan(enrolled,present,tunnel);assert same['ingressAction']==same['dnsAction']=='retain' and same['currentConfigSha256']==same['candidateConfigSha256']
    for bad,bad_dns in [({'ingress':[]},dns),({'ingress':[{'service':'http://localhost:80'}]},dns),({'ingress':[{'hostname':'*.zoebuild.site','service':'http://localhost:80'},cfg['ingress'][-1]]},dns),({'ingress':[{'hostname':PUBLISH_ORIGIN,'service':'http://localhost:80'},cfg['ingress'][-1]]},dns),({**cfg,'originRequest':{'httpHostHeader':'wrong'}},dns),(cfg,{'result':[],'result_info':{'total_count':2,'total_pages':2}}),(cfg,{**present,'result':[dict(present['result'][0],proxied=False)]}),(cfg,{**present,'result':[dict(present['result'][0],name='*.zoebuild.site')]}),(cfg,{**present,'result':[dict(present['result'][0],content='wrong.cfargotunnel.com')]})]:
        try:enrollment_plan(bad,bad_dns,tunnel)
        except ValueError:pass
        else:raise AssertionError('UNSAFE_ORIGIN_PLAN_ACCEPTED')
    calls=[]
    meta={'id':tunnel,'account_tag':account,'config_src':'cloudflare','remote_config':True,'deleted_at':None,'tun_type':'cfd_tunnel'}
    row={'tunnel_id':tunnel,'account_id':account,'source':'cloudflare','version':2,'config':cfg}
    path=API+f'/accounts/{account}/cfd_tunnel/{tunnel}'
    def fake(url,token):
        assert token=='fixture-token';calls.append(url)
        if url==path:return json.dumps({'success':True,'result':meta})
        if url==path+'/configurations':return json.dumps({'success':True,'result':row})
        if '/dns_records?' in url:return json.dumps({'success':True,**dns})
        return json.dumps({'success':True,'result':[{'id':'a'*32,'name':PREVIEW_ZONE,'status':'active','account':{'id':account}}]})
    import contextlib,io
    capture=io.StringIO()
    with contextlib.redirect_stdout(capture):report_origin_enrollment(tunnel,'fixture-token',fake)
    assert len(calls)==4 and 'ORIGIN_ENROLLMENT_PLAN=PASS' in capture.getvalue() and 'fixture-token' not in capture.getvalue() and 'unrelated.example' not in capture.getvalue()
    assert calls[1:3]==[path,path+'/configurations']
    def fixture(metadata,configuration):
        def reader(url,token):
            assert token=='fixture-token' and url in (path,path+'/configurations')
            return json.dumps({'success':True,'result':metadata if url==path else configuration})
        with contextlib.redirect_stdout(io.StringIO()):return tunnel_config(account,tunnel,'fixture-token',reader)
    # Real API documentation makes the three binding fields optional.
    for omitted in (('source',),('tunnel_id',),('account_id',),('source','tunnel_id','account_id')):
        assert fixture(meta,{k:v for k,v in row.items() if k not in omitted})==(2,cfg)
    for changed in (dict(row,tunnel_id='wrong'),dict(row,account_id='e'*32),dict(row,source='local'),dict(row,version=True),dict(row,config=[]),dict(row,source=None),dict(row,tunnel_id=None)):
        try:fixture(meta,changed)
        except ValueError as e:assert str(e) in ('TUNNEL_CONFIG_IDENTITY','TUNNEL_CONFIG_SHAPE_UNCONFIRMED')
        else:raise AssertionError('UNBOUND_CONFIG_ACCEPTED')
    for changed in (dict(meta,id='wrong'),dict(meta,account_tag='e'*32),dict(meta,config_src='local'),dict(meta,remote_config=False),dict(meta,deleted_at='2026-01-01'),dict(meta,tun_type='warp_tunnel')):
        try:fixture(changed,row)
        except ValueError as e:assert str(e)=='TUNNEL_METADATA_IDENTITY'
        else:raise AssertionError('UNBOUND_METADATA_ACCEPTED')
    # Independently bound remote metadata plus version zero is required.
    for initial_row in (dict(row,version=0,config=None),{k:v for k,v in dict(row,version=0).items() if k!='config'}):
        assert fixture(meta,initial_row)==(0,None)
        row_saved=row.copy();row.clear();row.update(initial_row)
        try:
            with contextlib.redirect_stdout(io.StringIO()) as initial_output:report_origin_enrollment(tunnel,'fixture-token',fake)
            assert 'ORIGIN_ENROLLMENT_PLAN=PASS' in initial_output.getvalue()
            assert '"ingressAction": "initialize"' in initial_output.getvalue()
        finally:row.clear();row.update(row_saved)
    initial_plan=enrollment_plan(None,dns,tunnel,initial=True)
    assert initial_plan['existingIngressCount']==0 and initial_plan['candidateIngressCount']==2 and initial_plan['currentConfigSha256']==fingerprint(None)
    assert initial_plan['candidateConfigSha256']==fingerprint({'ingress':[{'hostname':PUBLISH_ORIGIN,'service':ORIGIN_SERVICE},{'service':'http_status:404'}]})
    for invalid in (dict(row,version=1,config=None),{k:v for k,v in row.items() if k!='config'},dict(row,version=0,config=[]),dict(row,version=0,config=''),dict(row,version=0,config=False)):
        try:fixture(meta,invalid)
        except ValueError as e:assert str(e)=='TUNNEL_CONFIG_SHAPE_UNCONFIRMED'
        else:raise AssertionError('UNCONFIRMED_INITIAL_CONFIG_ACCEPTED')
    for invalid_cfg,initial_flag in ((None,False),(cfg,True)):
        try:enrollment_plan(invalid_cfg,dns,tunnel,initial=initial_flag)
        except ValueError as e:assert str(e)=='ORIGIN_INITIAL_STATE_UNCONFIRMED'
        else:raise AssertionError('UNBOUND_INITIAL_PLAN_ACCEPTED')
    assert fingerprint({'version':2,**plan})!=fingerprint({'version':3,**plan})
    print('CLOUDFLARE_ORIGIN_ENROLLMENT_PLAN_SELF_TEST=PASS (GET-only metadata binding, four optional-field cases, nine conflict denials, thirteen identity/shape denials, two version-zero cases, seven initial-state denials; no network)')


def origin_apply_self_test():
    import contextlib,io
    tunnel='84a2875d-5d23-4c1b-b02c-f5f8eeb51fc8';account='b'*32;zid='a'*32
    path=API+f'/accounts/{account}/cfd_tunnel/{tunnel}';dns_path=API+'/zones/'+zid+'/dns_records'
    def default_config():return {**initial_candidate(),'originRequest':{},'warp-routing':{'enabled':False}}
    def scenario(mode):
        state={'cfg':None,'version':0,'dns':[],'writes':[],'checks':0}
        meta={'id':tunnel,'account_tag':account,'config_src':'cloudflare','remote_config':True,'deleted_at':None,'tun_type':'cfd_tunnel'}
        def read(url,token):
            assert token=='read-token'
            if url==path:result=meta
            elif url==path+'/configurations':result={'tunnel_id':tunnel,'version':state['version'],'config':state['cfg']}
            elif url.startswith(dns_path+'?'):return json.dumps({'success':True,'result':state['dns'],'result_info':{'total_pages':1,'total_count':len(state['dns'])}})
            else:
                assert url.startswith(API+'/zones?');result=[{'id':zid,'name':PREVIEW_ZONE,'status':'active','account':{'id':account}}]
            return json.dumps({'success':True,'result':result})
        def write(url,token,method,body):
            assert token=='write-token';state['writes'].append(method)
            if method=='PUT':
                assert url==path+'/configurations' and body=={'config':initial_candidate()};state.update(cfg=body['config'],version=1)
                if mode=='normalized-put':state['cfg']=default_config()
                if mode=='unsafe-put':state['cfg']={**initial_candidate(),'warp-routing':{'enabled':True}}
                if mode=='uncertain-put':raise ValueError('NETWORK_UNAVAILABLE')
            else:
                assert url==dns_path and method=='POST' and body=={'type':'CNAME','name':PUBLISH_ORIGIN,'content':tunnel+'.cfargotunnel.com','proxied':True,'ttl':1}
                state['dns']=[{**body,'id':'c'*32}]
                if mode=='uncertain-post':raise ValueError('NETWORK_UNAVAILABLE')
            return json.dumps({'success':True,'result':{}})
        def check(t):
            assert t==tunnel;state['checks']+=1
            if mode=='host-denied':raise RuntimeError('HOST_DENIED')
            if mode=='drift':state.update(cfg=initial_candidate(),version=1)
            if mode=='raw-drift':state['cfg']=initial_candidate()
        if mode=='resume':state.update(cfg=initial_candidate(),version=1)
        if mode in ('normalized-resume','raw-drift'):state.update(cfg=default_config(),version=1)
        if mode=='normalized-retain':state.update(cfg=default_config(),version=1,dns=[{'id':'c'*32,'type':'CNAME','name':PUBLISH_ORIGIN,'content':tunnel+'.cfargotunnel.com','proxied':True}])
        if mode=='warp-enabled':state.update(cfg={**initial_candidate(),'warp-routing':{'enabled':True}},version=1)
        if mode=='warp-integer':state.update(cfg={**initial_candidate(),'warp-routing':{'enabled':0}},version=1)
        if mode=='unknown-field':state.update(cfg={**initial_candidate(),'unexpected':{}},version=1)
        if mode=='warp-extra':state.update(cfg={**initial_candidate(),'warp-routing':{'enabled':False,'unexpected':True}},version=1)
        if mode=='warp-null':state.update(cfg={**initial_candidate(),'warp-routing':None},version=1)
        if mode=='retain':state.update(cfg=initial_candidate(),version=1,dns=[{'id':'c'*32,'type':'CNAME','name':PUBLISH_ORIGIN,'content':tunnel+'.cfargotunnel.com','proxied':True}])
        if mode=='unrelated':state.update(cfg={'ingress':[{'hostname':'unrelated.example','service':'http://localhost:80'},{'service':'http_status:404'}]},version=1)
        with contextlib.redirect_stdout(io.StringIO()) as out,contextlib.redirect_stderr(io.StringIO()) as err:
            plan=origin_inventory(tunnel,'read-token',read)
            try:apply_origin_enrollment(tunnel,'0'*64 if mode=='wrong-plan' else fingerprint(plan),'read-token','read-token' if mode=='same-token' else 'write-token',read,write,check)
            except (ValueError,RuntimeError):
                assert mode not in ('success','resume','retain','normalized-put','normalized-resume','normalized-retain')
                if mode.startswith('uncertain-') or mode=='unsafe-put':assert 'ORIGIN_PROVIDER_OUTCOME=UNCONFIRMED' in err.getvalue()
            else:
                assert mode in ('success','resume','retain','normalized-put','normalized-resume','normalized-retain') and 'ORIGIN_ENROLLMENT_CONFIG=PASS' in out.getvalue()
        assert state['writes']=={'success':['PUT','POST'],'resume':['POST'],'retain':[],'uncertain-put':['PUT'],'uncertain-post':['PUT','POST'],'normalized-put':['PUT','POST'],'normalized-resume':['POST'],'unsafe-put':['PUT']}.get(mode,[]),(mode,state['writes'])
    for mode in ('success','resume','retain','wrong-plan','same-token','host-denied','drift','unrelated','uncertain-put','uncertain-post','normalized-put','normalized-resume','normalized-retain','unsafe-put','raw-drift','warp-enabled','warp-integer','unknown-field','warp-extra','warp-null'):scenario(mode)
    assert all(initial_config_evidence(initial_candidate()).values())
    assert all(initial_config_evidence({**initial_candidate(),'originRequest':None}).values())
    assert not all(initial_config_evidence({**initial_candidate(),'originRequest':{'httpHostHeader':'wrong'}}).values())
    print('CLOUDFLARE_ORIGIN_APPLY_SELF_TEST=PASS (20 scenarios, strict provider default equivalence, raw drift, exact dispatch, no automatic replay; no network)')

def preview_namespace(domain, hosting, bundled, current, token=None, read=read_url):
    """Read-only evidence for a separate tenant namespace; never cutover authority."""
    def valid(name):
        return (isinstance(name,str) and len(name)<=189 and len(name.split('.'))>=2
                and all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',x)
                        and not x.startswith('xn--') for x in name.split('.'))
                and not name.split('.')[-1].isdigit())
    def overlaps(a,b):
        return a==b or a.endswith('.'+b) or b.endswith('.'+a)
    if not valid(domain) or not valid(hosting):
        raise ValueError('PREVIEW_NAMESPACE_FORMAT')
    reserved_child=domain=='preview.'+hosting
    if (overlaps(domain,hosting) and not reserved_child
            or any(overlaps(domain,z) for z in (ORIGIN_ZONE,'fly.dev','workers.dev'))):
        raise ValueError('PREVIEW_NAMESPACE_NOT_DEDICATED')
    # The shared parent also needs an exact PSL rule: otherwise an untrusted
    # preview can attempt to set a Domain cookie on the publication parent.
    required=[domain,hosting] if reserved_child else [domain]
    zone_name=hosting if reserved_child else domain
    result={'domain':domain,'publishedDomain':hosting,'cloudflareZone':zone_name,
            'bundledExactPrivateRule':domain in bundled,
            'currentExactPrivateRule':None if current is None else domain in current,
            'requiredExactPrivateRules':required,
            'bundledMissingRules':[r for r in required if r not in bundled],
            'currentMissingRules':None if current is None else [r for r in required if r not in current],
            'wildcardTlsName':'*.'+domain,
            'secondLevelWildcard':reserved_child,
            'candidateConfig':{
                'name':'zoebuild-preview-transport','main':'preview-worker.mjs',
                'compatibility_date':'2026-12-14','workers_dev':False,'preview_urls':False,
                'vars':{'PREVIEW_DOMAIN':domain,'PREVIEW_ORIGIN_HOST':ORIGIN_HOST,
                        'PUBLISHED_ROUTING_MODE':'disabled','CUSTOM_HOSTNAME_MODE':'disabled',
                        'PREVIEW_ROUTING_MODE':'authenticated'}},
            'intendedRoute':{'pattern':'*.'+domain+'/*','zone_name':zone_name},
            'providerInventory':None,'cutoverAuthorized':False}
    if token is not None:
        z=zone(zone_name,token,read)
        p='/zones/'+z['id']
        def inventory(endpoint):
            rows=[]
            for page in range(1,21):
                data=get_api(p+endpoint+'?'+urllib.parse.urlencode({'per_page':50,'page':page}),token,read)
                part=data['result']
                rows.extend(part)
                info=data.get('result_info',{})
                total=info.get('total_count')
                pages=info.get('total_pages')
                if type(pages) is int and 1<=pages<=20 and type(total) is int and total>=0:
                    if page==pages and len(rows)==total:return rows
                    if page>=pages:raise ValueError('PREVIEW_NAMESPACE_INVENTORY_INCOMPLETE')
                elif endpoint=='/workers/routes' and not info:
                    # Cloudflare's routes API returns the full unpaginated list.
                    return rows
                else:
                    raise ValueError('PREVIEW_NAMESPACE_INVENTORY_INCOMPLETE')
            raise ValueError('PREVIEW_NAMESPACE_INVENTORY_INCOMPLETE')
        dns=inventory('/dns_records')
        routes=inventory('/workers/routes')
        custom=inventory('/custom_hostnames')
        result['providerInventory']={'active':z.get('status')=='active','dnsRecords':len(dns),
                                     'workerRoutes':len(routes),'customHostnames':len(custom),
                                     'namespaceDnsRecords':sum(isinstance(r.get('name'),str) and
                                         (r['name']==domain or r['name'].endswith('.'+domain)) for r in dns)}
        # Counts are zone-wide for route and custom hostname collision review.
        # Never infer a clean namespace merely from an empty exact DNS query.
    return result


def preview_namespace_self_test():
    d='isolated-preview.example'
    expected=preview_namespace(d,PREVIEW_ZONE,{d},set())
    assert expected['domain']==d and expected['cloudflareZone']==d
    assert expected['bundledMissingRules']==[] and expected['currentMissingRules']==[d]
    assert expected['cutoverAuthorized'] is False
    child='preview.'+PREVIEW_ZONE
    shared=preview_namespace(child,PREVIEW_ZONE,{child},{child})
    assert shared['cloudflareZone']==PREVIEW_ZONE and shared['secondLevelWildcard'] is True
    assert shared['bundledMissingRules']==[PREVIEW_ZONE] and shared['currentMissingRules']==[PREVIEW_ZONE]
    assert shared['intendedRoute']=={'pattern':'*.'+child+'/*','zone_name':PREVIEW_ZONE}
    assert shared['candidateConfig']['vars']['PREVIEW_DOMAIN']==child
    assert shared['candidateConfig']['vars']['PUBLISHED_ROUTING_MODE']=='disabled'
    assert 'routes' not in shared['candidateConfig'] and 'PUBLISH_ORIGIN_HOST' not in shared['candidateConfig']['vars']
    assert shared['cutoverAuthorized'] is False
    fully_listed=preview_namespace(child,PREVIEW_ZONE,{child,PREVIEW_ZONE},{child,PREVIEW_ZONE})
    assert fully_listed['bundledMissingRules']==[] and fully_listed['currentMissingRules']==[]
    assert fully_listed['cutoverAuthorized'] is False
    future=preview_namespace('zoebuild.dev',PREVIEW_ZONE,set(),set())
    assert future['candidateConfig']['vars']['PREVIEW_DOMAIN']=='zoebuild.dev'
    assert future['intendedRoute']['zone_name']=='zoebuild.dev'
    assert future['publishedDomain']==PREVIEW_ZONE
    assert preview_namespace(d,PREVIEW_ZONE,{'*.'+d},None)['bundledExactPrivateRule'] is False
    for name in (PREVIEW_ZONE,'foo.'+PREVIEW_ZONE,'p.preview.'+PREVIEW_ZONE,ORIGIN_ZONE,'preview.'+ORIGIN_ZONE,'fly.dev','workers.dev','https://example.net','example.net.','127.0.0.1'):
        try:preview_namespace(name,PREVIEW_ZONE,set(),set())
        except ValueError:pass
        else:raise AssertionError('UNSAFE_PREVIEW_NAMESPACE')
    def fake(url,token):
        assert token=='read-only-fixture'
        if url.startswith(API+'/zones?'):rows=[{'id':'a'*32,'name':d,'status':'active'}]
        elif '/dns_records?' in url:rows=[{'name':d}]
        elif '/workers/routes?' in url:return json.dumps({'success':True,'result':[]})
        elif '/custom_hostnames?' in url:rows=[]
        else:raise AssertionError('UNEXPECTED_API_SCOPE')
        return json.dumps({'success':True,'result':rows,'result_info':{'total_pages':1,'total_count':len(rows)}})
    observed=preview_namespace(d,PREVIEW_ZONE,{d},{d},'read-only-fixture',fake)
    assert observed['providerInventory']=={'active':True,'dnsRecords':1,'workerRoutes':0,'customHostnames':0,'namespaceDnsRecords':1}
    assert observed['cutoverAuthorized'] is False
    def incomplete(url,token):
        if '/dns_records?' in url:return json.dumps({'success':True,'result':[],'result_info':{'total_pages':1,'total_count':1}})
        return fake(url,token)
    try:preview_namespace(d,PREVIEW_ZONE,{d},{d},'read-only-fixture',incomplete)
    except ValueError:pass
    else:raise AssertionError('PARTIAL_PREVIEW_NAMESPACE_INVENTORY')


def self_test():
    preview_namespace_self_test()
    fixture='// ===BEGIN ICANN DOMAINS===\nsite\n// ===END ICANN DOMAINS===\n// ===BEGIN PRIVATE DOMAINS===\n// zoebuild.site\n*.other.site\nfly.dev\n// ===END PRIVATE DOMAINS===\n'
    assert private_psl(fixture)=={'*.other.site','fly.dev'}
    assert PREVIEW_ZONE not in private_psl(fixture)
    assert PREVIEW_ZONE in private_psl(fixture.replace('// zoebuild.site','zoebuild.site'))
    assert bundled_psl('export const PRIVATE_RULES="fly.dev\\nzoebuild.site";')=={'fly.dev','zoebuild.site'}
    assert records_summary({'result':[{'name':'a.example','proxied':True,'type':'CNAME','content':'id.cfargotunnel.com'}]},'a.example')=={'count':1,'proxied':True,'tunnel_cname':True}
    try:records_summary({'result':[],'result_info':{'total_pages':2}},'a.example')
    except ValueError:pass
    else:raise AssertionError('INCOMPLETE_INVENTORY')
    def fake(url,token):
        assert url.startswith(API+'/zones?') and token=='fixture-token';return json.dumps({'success':True,'result':[{'id':'a'*32,'name':PREVIEW_ZONE,'status':'active'}]})
    assert zone(PREVIEW_ZONE,'fixture-token',fake)['status']=='active'
    origin_enrollment_self_test()
    origin_apply_self_test()
    public_origin_probe_self_test()
    publication_probe_self_test()
    import publication_canary
    publication_canary.self_test()
    print('CLOUDFLARE_PREFLIGHT_SELF_TEST=PASS (PSL exact rule, local snapshot, DNS and zone fixtures; no network)')

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--provider',action='store_true',help='optional authenticated GET-only inventory; prompt for scoped read token');ap.add_argument('--self-test',action='store_true');ap.add_argument('--origin-enrollment-plan',metavar='TUNNEL_UUID',help='GET-only exact publication origin enrollment inventory');ap.add_argument('--origin-enrollment-apply',metavar='TUNNEL_UUID');ap.add_argument('--plan-sha256');ap.add_argument('--confirm',action='store_true');ap.add_argument('--origin-https-check',action='store_true',help='read-only fixed public origin TLS and negative HTTP probe');ap.add_argument('--publication-authenticated-check',action='store_true');ap.add_argument('--publication-canary-check',action='store_true');ap.add_argument('--publication-key-file');ap.add_argument('--publication-canary-config',action='store_true');ap.add_argument('--publication-canary-inventory',action='store_true');ap.add_argument('--publication-canary-deploy',action='store_true');ap.add_argument('--publication-canary-remove',metavar='ROUTE_ID');ap.add_argument('--publication-canary-resume',action='store_true');ap.add_argument('--publication-canary-repair',action='store_true');ap.add_argument('--preview-domain',help='read-only dedicated preview namespace evidence');a=ap.parse_args()
    if a.preview_domain is not None:
        if any(value for key,value in vars(a).items() if key not in ('provider','preview_domain')):
            raise ValueError('PREVIEW_NAMESPACE_ARGUMENT_SCOPE')
        hosting=json.loads(MANIFEST.read_text())['HOSTING_DOMAIN']
        bundled=bundled_psl(SNAPSHOT.read_text())
        preview_namespace(a.preview_domain,hosting,bundled,None)
        try:current=private_psl(read_url(PSL))
        except ValueError:current=None
        token=None
        if a.provider:
            if not sys.stdin.isatty():raise ValueError('INTERACTIVE_TERMINAL_REQUIRED')
            token=getpass.getpass('Cloudflare scoped Zone/DNS/Worker routes/custom hostnames READ API token (not saved): ')
            if not re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token):raise ValueError('TOKEN_FORMAT')
        print('PREVIEW_NAMESPACE='+json.dumps(preview_namespace(a.preview_domain,hosting,bundled,current,token)))
        print('PREVIEW_CUTOVER_AUTHORIZED=NO')
        print('PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO')
        return
    if a.publication_canary_inventory or a.publication_canary_deploy or a.publication_canary_remove or a.publication_canary_resume or a.publication_canary_repair:
        if sum(bool(v) for v in (a.publication_canary_inventory,a.publication_canary_deploy,a.publication_canary_remove,a.publication_canary_resume,a.publication_canary_repair))!=1 or any((a.self_test,a.provider,a.origin_enrollment_plan,a.origin_enrollment_apply,a.origin_https_check,a.plan_sha256,a.confirm,a.publication_authenticated_check,a.publication_canary_check,a.publication_canary_config)) or bool(a.publication_key_file)!=(a.publication_canary_deploy or a.publication_canary_resume or a.publication_canary_repair):raise ValueError('CANARY_ARGUMENT_SCOPE')
        import publication_canary as canary
        canary.main('deploy' if a.publication_canary_deploy else 'resume' if a.publication_canary_resume else 'repair' if a.publication_canary_repair else 'remove' if a.publication_canary_remove else 'inventory',a.publication_key_file,a.publication_canary_remove);return
    if a.publication_canary_config:
        if any((a.self_test,a.provider,a.origin_enrollment_plan,a.origin_enrollment_apply,a.origin_https_check,a.plan_sha256,a.confirm,a.publication_authenticated_check,a.publication_canary_check,a.publication_key_file)):raise ValueError('PUBLICATION_CANARY_ARGUMENT_SCOPE')
        print(json.dumps(publication_canary_config(),indent=2));return
    if a.publication_authenticated_check or a.publication_canary_check:
        if a.self_test or a.provider or a.origin_enrollment_plan or a.origin_enrollment_apply or a.origin_https_check or a.plan_sha256 or a.confirm or (a.publication_authenticated_check and a.publication_canary_check):raise ValueError('PUBLICATION_PROBE_ARGUMENT_SCOPE')
        publication_probe(a.publication_key_file,a.publication_canary_check);return
    if a.publication_key_file:raise ValueError('PUBLICATION_PROBE_ARGUMENT_SCOPE')
    if a.origin_https_check:
        if a.self_test or a.provider or a.origin_enrollment_plan or a.origin_enrollment_apply or a.plan_sha256 or a.confirm:raise ValueError('ORIGIN_HTTPS_ARGUMENT_SCOPE')
        public_origin_probe();return
    if a.origin_enrollment_apply:
        if a.self_test or a.provider or a.origin_enrollment_plan or not a.confirm or not a.plan_sha256 or not sys.stdin.isatty():raise ValueError('ORIGIN_APPLY_REVIEW_AND_INTERACTIVE_TERMINAL_REQUIRED')
        if not re.fullmatch('[a-f0-9]{64}',a.plan_sha256):raise ValueError('ORIGIN_REVIEW_OR_TOKEN_SCOPE')
        read_token=getpass.getpass('Cloudflare scoped Zone/DNS/Tunnel READ API token (not saved): ')
        write_token=getpass.getpass('Cloudflare separate DNS/Tunnel WRITE API token (not saved): ')
        if not all(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',t) for t in (read_token,write_token)):raise ValueError('TOKEN_FORMAT')
        apply_origin_enrollment(a.origin_enrollment_apply,a.plan_sha256,read_token,write_token);return
    if a.plan_sha256 or a.confirm:raise ValueError('ORIGIN_APPLY_ARGUMENT_SCOPE')
    if a.self_test:self_test();return
    if a.origin_enrollment_plan:
        if a.provider or not sys.stdin.isatty():raise ValueError('ORIGIN_PLAN_INTERACTIVE_TERMINAL_REQUIRED')
        token=getpass.getpass('Cloudflare scoped Zone/DNS/Tunnel READ API token (not saved): ')
        if not re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token):raise ValueError('TOKEN_FORMAT')
        report_origin_enrollment(a.origin_enrollment_plan,token);return
    bundled=PREVIEW_ZONE in bundled_psl(SNAPSHOT.read_text());print('PSL_BUNDLED_EXACT_RULE='+('YES' if bundled else 'NO'))
    try:current=PREVIEW_ZONE in private_psl(read_url(PSL));print('PSL_CURRENT_EXACT_RULE='+('YES' if current else 'NO'))
    except ValueError as e:current=False;print('PSL_CURRENT_EXACT_RULE=UNCONFIRMED '+str(e))
    hosting=json.loads(MANIFEST.read_text())['HOSTING_DOMAIN'];print('PUBLISHED_DOMAIN_SHARED='+('YES' if hosting==PREVIEW_ZONE else 'NO'))
    if a.provider:
        if not sys.stdin.isatty():raise ValueError('INTERACTIVE_TERMINAL_REQUIRED')
        token=getpass.getpass('Cloudflare scoped READ API token (not saved): ')
        if not re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token):raise ValueError('TOKEN_FORMAT')
        try:report(token)
        except (ValueError,KeyError,TypeError):print('CLOUDFLARE_PROVIDER_INVENTORY=INCOMPLETE')
    else:print('CLOUDFLARE_PROVIDER_INVENTORY=NOT_REQUESTED')
    print('PREVIEW_CUTOVER_AUTHORIZED=NO')
    print('REMAINING_GATE=browser_isolation,namespace_collision_inventory,live_tunnel_tls,authenticated_http_hmr,publication_route,rollback')
    print('PROVIDER_MUTATED=NO PRODUCTION_MUTATED=NO')

if __name__=='__main__':
    try:main()
    except (ValueError,KeyError,TypeError,OSError,RuntimeError,subprocess.SubprocessError) as e:
        code=str(e) if isinstance(e,ValueError) and re.fullmatch(r'[A-Z][A-Z0-9_]{2,80}',str(e)) else 'UNCONFIRMED'
        print('CLOUDFLARE_PREFLIGHT=BLOCKED '+code,file=sys.stderr);sys.exit(1)
