"""Initial exact-host publication canary, using the already accepted shared Worker.

No overwrite, no DNS or wildcard changes, no preview cutover. Provider operations
have no compare-and-swap: require an exclusive operator change window. An
uncertain provider response must be reconciled by inventory, never replayed.
"""
import getpass
import hashlib
import json
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import preflight as pf

ACCOUNT = '2fc9ab68e709b1df1979a185b8f49040'
ZONE = '1cf3458ce1958e3242451c50533a7b4d'
TUNNEL = '84a2875d-5d23-4c1b-b02c-f5f8eeb51fc8'
SCRIPT = 'zoebuild-preview-edge'
PATTERN = pf.PUBLICATION_CANARY + '/*'
SCRIPTS = f'/accounts/{ACCOUNT}/workers/scripts'
WORKER = SCRIPTS + '/' + SCRIPT
ROUTES = f'/zones/{ZONE}/workers/routes'
DNS = f'/zones/{ZONE}/dns_records'
SAAS_CONNECT = 'connect.'+pf.PREVIEW_ZONE
SAAS_FALLBACK = f'/zones/{ZONE}/custom_hostnames/fallback_origin'
SAAS_INVENTORY = f'/zones/{ZONE}/custom_hostnames?per_page=100'
SAAS_HOST_QUERY = f'/zones/{ZONE}/custom_hostnames?hostname='
# The originless fallback deliberately cannot bypass the authenticated Worker.
SAAS_DNS_BODY = {'type':'AAAA','name':SAAS_CONNECT,'content':'100::','proxied':True,'ttl':1}
SAAS_FALLBACK_BODY = {'origin':SAAS_CONNECT}
# More-specific no-script routes preserve all existing first-party traffic,
# except the two retained exact routes, which are more specific still.
SAAS_EXCLUSIONS = (pf.PREVIEW_ZONE+'/*','*.'+pf.PREVIEW_ZONE+'/*')
SAAS_CATCHALL = '*/*'
SAAS_ROUTING_MODE = 'authenticated-origin-v1'
SAAS_EXACT_MODULE_SHA256 = '9b0babe46d27656076d51edbbf980a931d8b60ae894afd7f8126e83ad7e2c9f8'
SAAS_ROLLBACK_REVISION = 'c6779c8c61e46014e7e0c7b40a8c380314b41750'
WORKER_MODULE = 'cloudflare-edge/preview-worker.mjs'
HEX = re.compile(r'[a-f0-9]{32}')
BASE = Path(__file__).resolve().parent


def need(condition, code):
    if not condition:
        raise ValueError(code)


def api_operation(path, method):
    # Fixed labels only: no query strings, IDs, URLs or provider text.
    exact = {SCRIPTS:'WORKER_LIST', WORKER:'WORKER_UPLOAD',
             WORKER+'/settings':'WORKER_SETTINGS', WORKER+'/subdomain':'WORKER_SUBDOMAIN',
             ROUTES:'WORKER_ROUTES', DNS:'DNS_RECORDS',
             SAAS_FALLBACK:'SAAS_FALLBACK_ORIGIN', SAAS_INVENTORY:'SAAS_CUSTOM_HOSTNAMES'}
    if path in exact: return exact[path]
    if path.startswith(SAAS_HOST_QUERY): return 'SAAS_CUSTOM_HOSTNAME_LOOKUP'
    if path.startswith('/zones?'): return 'ZONE_LOOKUP'
    if path.startswith(DNS+'?'): return 'DNS_LOOKUP'
    if path.startswith(ROUTES+'/'): return 'WORKER_ROUTE'
    return 'UNKNOWN'


def api_diagnostic(path, method, status, envelope=None):
    # Read only bounded numeric codes. Never expose provider messages, source,
    # request headers, credentials, raw responses or untrusted strings.
    errors=envelope.get('errors') if isinstance(envelope,dict) else None
    codes=[]
    if isinstance(errors,list):
        codes=sorted({e['code'] for e in errors[:32] if isinstance(e,dict) and
                      type(e.get('code')) is int and 0<=e['code']<=999999999})
    print('PUBLICATION_API_FAILURE='+json.dumps({
        'operation':api_operation(path,method),'method':method,'status':status,
        'providerCodes':codes},sort_keys=True),file=sys.stderr,flush=True)


class SaaSFallback4041551(ValueError):
    """Exact observed provider response; NOT proof of absence by itself."""


def fallback_404_1551(path, method, status, envelope):
    if (path!=SAAS_FALLBACK or method!='GET' or status!=404 or
        not isinstance(envelope,dict) or envelope.get('success') is not False or
        envelope.get('result') is not None):
        return False
    errors=envelope.get('errors')
    return (isinstance(errors,list) and len(errors)==1 and isinstance(errors[0],dict)
            and type(errors[0].get('code')) is int and errors[0]['code']==1551)


def api(path, token, method='GET', data=None, content_type='application/json'):
    # No redirect, no credentials on argv, no raw provider bodies/errors printed.
    allowed = (
        (method == 'GET' and (path in (SCRIPTS, ROUTES, WORKER+'/subdomain', WORKER+'/settings') or
            path.startswith('/zones?') or path.startswith(DNS+'?')))
        or (method == 'GET' and (path in (SAAS_FALLBACK,SAAS_INVENTORY) or
            re.fullmatch(re.escape(SAAS_HOST_QUERY)+r'[a-z0-9.-]{4,253}&per_page=5',path)))
        or (method == 'POST' and path == DNS and data == SAAS_DNS_BODY)
        or (method == 'PUT' and path == SAAS_FALLBACK and data == SAAS_FALLBACK_BODY)
        or (method == 'PUT' and path == WORKER)
        or (method == 'POST' and path in (WORKER+'/subdomain', ROUTES))
        or (method == 'DELETE' and path.startswith(ROUTES+'/') and
            HEX.fullmatch(path[len(ROUTES)+1:]))
    )
    need(allowed, 'CANARY_API_SCOPE')
    if isinstance(data, dict):
        data = json.dumps(data, separators=(',', ':')).encode()
    req = urllib.request.Request(pf.API+path, data=data, method=method, headers={
        'Authorization': 'Bearer '+token, 'Accept': 'application/json',
        'Content-Type': content_type, 'User-Agent': 'ZoeBuild-publication-canary/1',
    })
    try:
        with urllib.request.build_opener(pf.NoRedirect()).open(req, timeout=30) as res:
            raw = res.read(4*1024*1024+1)
        need(len(raw) <= 4*1024*1024, 'CANARY_RESPONSE_LIMIT')
        result = json.loads(raw)
    except urllib.error.HTTPError as exc:
        status=exc.code
        envelope=None
        try:
            raw=exc.read(65537)
            if len(raw)<=65536: envelope=json.loads(raw)
        except (OSError,ValueError,UnicodeError):
            pass
        finally:
            exc.close()
        api_diagnostic(path,method,status,envelope)
        if fallback_404_1551(path,method,status,envelope):
            raise SaaSFallback4041551('CANARY_HTTP_404') from None
        raise ValueError('CANARY_HTTP_'+str(status)) from None
    except (OSError, ValueError, UnicodeError):
        api_diagnostic(path,method,'UNCONFIRMED')
        raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED') from None
    if not (isinstance(result,dict) and result.get('success') is True and 'result' in result):
        api_diagnostic(path,method,'API_DENIED',result)
        raise ValueError('CANARY_API_DENIED')
    return result


def rows(result):
    items = result.get('result')
    info = result.get('result_info') or {}
    need(isinstance(items, list) and all(isinstance(r, dict) for r in items) and
         isinstance(info, dict) and info.get('total_pages', 1) <= 1 and
         info.get('total_count', len(items)) == len(items) and not info.get('cursor'),
         'CANARY_INVENTORY_INCOMPLETE')
    return items


def candidate():
    cfg = pf.publication_canary_config()
    # Upload the exact existing source modules, without introducing a bundler.
    modules = {
        'cloudflare-edge/preview-worker.mjs': (BASE/'preview-worker.mjs').read_bytes(),
        'ingress-signer/preview-edge-contract.mjs': (BASE.parent/'ingress-signer/preview-edge-contract.mjs').read_bytes(),
    }
    expected = {
        'cloudflare-edge/preview-worker.mjs': '668f06661ba5a29936cf18d74c6566cd3d23e8ccc5657e85554d065a5964c65b',
        'ingress-signer/preview-edge-contract.mjs': '3bfeb9fc1715864ae62c084b94406f29ffa4b859da4b666e47446940da38ddc2',
    }
    hashes = {k: hashlib.sha256(v).hexdigest() for k,v in modules.items()}
    need(hashes == expected and cfg['name'] == SCRIPT and cfg['routes'] == [{'pattern':PATTERN,'zone_name':pf.PREVIEW_ZONE}] and
         cfg['vars'] == {'PREVIEW_DOMAIN':pf.PREVIEW_ZONE,'PREVIEW_ORIGIN_HOST':pf.ORIGIN_HOST,
          'PUBLISHED_ROUTING_MODE':'authenticated-origin-canary-v1','PUBLISHED_HTTP_MODE':'bounded-v1',
          'PUBLISHED_WEBSOCKET_MODE':'disabled','CUSTOM_HOSTNAME_MODE':'disabled','PUBLISH_ORIGIN_HOST':pf.PUBLISH_ORIGIN,
          'PREVIEW_ROUTING_MODE':'existing'} and cfg['compatibility_date'] == '2026-12-14',
         'CANARY_SOURCE_DRIFT')
    public = {k:v for k,v in cfg.items() if k!='main'}
    public['main_module'] = 'cloudflare-edge/preview-worker.mjs'
    public['modules'] = hashes
    return public, modules


def inventory(token, request=api):
    z = rows(request('/zones?'+urllib.parse.urlencode({'name':pf.PREVIEW_ZONE,'per_page':50}),token))
    need(len(z)==1 and z[0].get('id')==ZONE and z[0].get('name')==pf.PREVIEW_ZONE and
         z[0].get('status')=='active' and z[0].get('account',{}).get('id')==ACCOUNT,'CANARY_ZONE_IDENTITY')
    scripts = rows(request(SCRIPTS,token))
    need(all(isinstance(r.get('id'),str) for r in scripts), 'CANARY_SCRIPT_INVENTORY')
    selected = [r for r in scripts if r['id']==SCRIPT]
    need(len(selected)<=1,'CANARY_SCRIPT_IDENTITY')
    routes = rows(request(ROUTES,token))
    need(all(isinstance(r.get('id'),str) and HEX.fullmatch(r['id']) and isinstance(r.get('pattern'),str) and
         (r.get('script') is None or isinstance(r.get('script'),str)) for r in routes),'CANARY_ROUTE_INVENTORY')
    route_rows = sorted(({k:r.get(k) for k in ('id','pattern','script')} for r in routes),key=lambda r:r['id'])
    dns={}
    for name in ('*.'+pf.PREVIEW_ZONE,pf.PUBLISH_ORIGIN,pf.PUBLICATION_CANARY):
        recs=rows(request(DNS+'?'+urllib.parse.urlencode({'name':name,'per_page':100}),token))
        need(all(r.get('name')==name for r in recs),'CANARY_DNS_IDENTITY')
        dns[name]=sorted(({k:r.get(k) for k in ('id','name','type','content','proxied')} for r in recs),key=lambda r:str(r['id']))
    public,_=candidate()
    # Print only metadata, not source, API tokens or binding values.
    return {'accountId':ACCOUNT,'zoneId':ZONE,'script':SCRIPT,'scriptPresent':bool(selected),
            'routes':route_rows,'dns':dns,'candidateSha256':pf.fingerprint(public)}


def initial(plan):
    need(not plan['scriptPresent'],'CANARY_EXISTING_SCRIPT_REQUIRES_RECONCILIATION')
    need(not plan['routes'],'CANARY_EXISTING_ROUTES_REQUIRE_REVIEW')
    d=plan['dns']; wild=d['*.'+pf.PREVIEW_ZONE]; origin=d[pf.PUBLISH_ORIGIN]
    need(len(wild)==1 and wild[0]['type'] in ('A','AAAA','CNAME') and wild[0]['proxied'] is True and
         not d[pf.PUBLICATION_CANARY], 'CANARY_DNS_CONFLICT')
    need(len(origin)==1 and origin[0]['type']=='CNAME' and origin[0]['proxied'] is True and
         origin[0]['content']==TUNNEL+'.cfargotunnel.com','CANARY_ORIGIN_DNS_DRIFT')


def upload_body(public, modules, key):
    # Secret is included only in the TLS-protected multipart request in memory.
    meta={'main_module':public['main_module'],'compatibility_date':public['compatibility_date'],
          'bindings':[{'type':'plain_text','name':k,'text':v} for k,v in sorted(public['vars'].items())]+
          [{'type':'secret_text','name':'PUBLICATION_EDGE_SECRET','text':key}]}
    boundary='zb-'+secrets.token_hex(24)
    parts=[('metadata','application/json',json.dumps(meta,separators=(',',':')).encode())]
    parts.extend((name,'application/javascript+module',code) for name,code in modules.items())
    body=b''.join((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}"\r\nContent-Type: {kind}\r\n\r\n'.encode()+value+b'\r\n') for name,kind,value in parts)+f'--{boundary}--\r\n'.encode()
    return body,'multipart/form-data; boundary='+boundary


def exact_route(state, route_id):
    return state['scriptPresent'] and state['routes']==[{'id':route_id,'pattern':PATTERN,'script':SCRIPT}]


def remove_route(token, route_id, request=api):
    need(isinstance(route_id,str) and HEX.fullmatch(route_id),'CANARY_ROUTE_ID')
    state=inventory(token,request)
    need(exact_route(state,route_id),'CANARY_ROLLBACK_SCOPE')
    print('CANARY_PROVIDER_DISPATCH=delete-exact-route',flush=True)
    request(ROUTES+'/'+route_id,token,'DELETE')
    after=inventory(token,request)
    need(after['scriptPresent'] and not after['routes'] and after['dns']==state['dns'],'CANARY_ROLLBACK_UNCONFIRMED')
    print('CANARY_ROUTE_REMOVED=PASS WORKER_RETAINED=YES WILDCARD_MUTATED=NO',flush=True)


def apply(token, key, reviewed, request=api, probe=pf.publication_probe, pause=time.sleep):
    initial(reviewed)
    need(inventory(token,request)==reviewed,'CANARY_PLAN_DRIFT')
    public, modules=candidate()
    need(pf.fingerprint(public)==reviewed['candidateSha256'],'CANARY_PLAN_DRIFT')
    body,content=upload_body(public,modules,key)
    print('CANARY_PROVIDER_DISPATCH=create-worker',flush=True)
    request(WORKER,token,'PUT',body,content)
    state=inventory(token,request)
    need(state=={**reviewed,'scriptPresent':True},'CANARY_POST_UPLOAD_DRIFT')
    print('CANARY_PROVIDER_DISPATCH=disable-workers-dev-and-previews',flush=True)
    request(WORKER+'/subdomain',token,'POST',{'enabled':False,'previews_enabled':False})
    sub=request(WORKER+'/subdomain',token)['result']
    need(isinstance(sub,dict) and sub.get('enabled') is False and sub.get('previews_enabled') is False,'CANARY_SUBDOMAIN_NOT_DISABLED')
    need(inventory(token,request)==state,'CANARY_PRE_ROUTE_DRIFT')
    route_and_probe(token,reviewed,request,probe,pause)


def route_and_probe(token,reviewed,request=api,probe=pf.publication_probe,pause=time.sleep):
    print('CANARY_PROVIDER_DISPATCH=create-exact-route',flush=True)
    created=request(ROUTES,token,'POST',{'pattern':PATTERN,'script':SCRIPT})['result']
    need(isinstance(created,dict) and isinstance(created.get('id'),str) and HEX.fullmatch(created['id']) and created.get('pattern')==PATTERN and created.get('script')==SCRIPT,'CANARY_ROUTE_OUTCOME_UNCONFIRMED')
    route_id=created['id']
    print('CANARY_ROUTE_ID='+route_id,flush=True)
    after=inventory(token,request)
    need(exact_route(after,route_id) and after['dns']==reviewed['dns'],'CANARY_POST_ROUTE_DRIFT')
    # DNS/route propagation can lag. Repeat only read-only probes, not writes.
    for attempt in range(7):
        try:
            probe(canary=True,announce=False)
            break
        except (ValueError,OSError):
            if attempt < 6:
                pause(5)
            else:
                # Only undo the exact newly created route; keep the script.
                remove_route(token,route_id,request)
                raise ValueError('CANARY_PROBE_FAILED_ROUTE_REMOVED') from None
    need(inventory(token,request)==after,'CANARY_POST_PROBE_DRIFT')
    print('PUBLICATION_WORKER_CANARY=PASS TLS_VERIFIED=YES PROVIDER_MUTATED=YES',flush=True)
    print('PUBLIC_ROUTING_AUTHORIZED=NO PREVIEW_CUTOVER_AUTHORIZED=NO WILDCARD_MUTATED=NO DNS_MUTATED=NO APPLICATION_RESTART=NO',flush=True)


def download_modules(token):
    # The existing API returns a raw multipart form, not JSON. Never print it.
    req=urllib.request.Request(pf.API+WORKER,headers={'Authorization':'Bearer '+token,'Accept':'multipart/form-data','User-Agent':'ZoeBuild-publication-canary/1'})
    try:
        with urllib.request.build_opener(pf.NoRedirect()).open(req,timeout=30) as res:
            content=res.headers.get('Content-Type','');raw=res.read(4*1024*1024+1)
    except urllib.error.HTTPError as exc:
        # HTTPError inherits OSError. Preserve status before the generic catch;
        # never print the response body, request headers or credentials.
        code=exc.code
        exc.close()
        need(type(code) is int and 300<=code<=599,'CANARY_WORKER_DOWNLOAD_UNCONFIRMED')
        raise ValueError('CANARY_WORKER_DOWNLOAD_HTTP_'+str(code)) from None
    except (OSError,ValueError):raise ValueError('CANARY_WORKER_DOWNLOAD_UNCONFIRMED') from None
    return parse_modules(content,raw)


def parse_modules(content,raw):
    from email.parser import BytesParser
    from email import policy
    need(len(raw)<=4*1024*1024 and content.lower().startswith('multipart/form-data;') and '\r' not in content and '\n' not in content,'CANARY_WORKER_DOWNLOAD_SHAPE')
    message=BytesParser(policy=policy.default).parsebytes(('Content-Type: '+content+'\r\nMIME-Version: 1.0\r\n\r\n').encode('ascii')+raw)
    need(message.is_multipart() and not message.defects,'CANARY_WORKER_DOWNLOAD_SHAPE')
    modules={}
    for part in message.iter_parts():
        name=part.get_param('name',header='content-disposition')
        need(isinstance(name,str) and name not in modules and not part.is_multipart() and not part.defects,'CANARY_WORKER_DOWNLOAD_SHAPE')
        modules[name]=part.get_payload(decode=True)
    return modules


def retained_evidence(token, state, request=api, download=download_modules, previous=False):
    need(state['scriptPresent'],'CANARY_RETAINED_SCRIPT_REQUIRED')
    initial({**state,'scriptPresent':False})
    public,modules=candidate()
    observed_modules=download(token)
    if previous:
        expected={**public['modules'],'cloudflare-edge/preview-worker.mjs':'103a211dec2d6701a251c70918b586b8527e284c1d598fc3b4d5a87b061fd2ed'}
    else:
        expected=public['modules']
        # A retained, previously accepted fixed canary can still resume after
        # installing exact-host support locally but before Worker promotion.
        if (old_hash:=hashlib.sha256(observed_modules.get(WORKER_MODULE,b'')).hexdigest()) in (EXACT_PREDECESSOR_MODULE_SHA256,SAAS_EXACT_MODULE_SHA256):
            expected={**expected,WORKER_MODULE:old_hash}
    return worker_evidence(token,public,observed_modules,request,expected)


def worker_evidence(token,public,observed_modules,request=api,expected=None):
    hashes={k:hashlib.sha256(v).hexdigest() for k,v in observed_modules.items()}
    need(hashes==(public['modules'] if expected is None else expected),'CANARY_RETAINED_MODULE_DRIFT')
    settings=request(WORKER+'/settings',token)['result']
    need(isinstance(settings,dict) and settings.get('compatibility_date')==public['compatibility_date'] and not settings.get('compatibility_flags'),'CANARY_RETAINED_COMPATIBILITY_DRIFT')
    bindings=settings.get('bindings')
    need(isinstance(bindings,list) and all(isinstance(b,dict) for b in bindings),'CANARY_RETAINED_BINDINGS_SHAPE')
    observed={}
    for b in bindings:
        name=b.get('name');kind=b.get('type')
        need(isinstance(name,str) and name not in observed,'CANARY_RETAINED_BINDINGS_SHAPE')
        if kind=='plain_text':observed[name]=(kind,b.get('text'))
        elif kind=='secret_text':observed[name]=(kind,None)
        else:raise ValueError('CANARY_RETAINED_BINDING_DRIFT')
    expected={k:('plain_text',v) for k,v in public['vars'].items()};expected['PUBLICATION_EDGE_SECRET']=('secret_text',None)
    need(observed==expected,'CANARY_RETAINED_BINDING_DRIFT')
    sub=request(WORKER+'/subdomain',token)['result']
    need(isinstance(sub,dict) and sub.get('enabled') is False and sub.get('previews_enabled') is False,'CANARY_SUBDOMAIN_NOT_DISABLED')
    return {'modulesMatch':True,'bindingsMatch':True,'compatibilityMatches':True,'subdomainsDisabled':True,'secretValueVerified':False}


def resume(token,state,request=api,download=download_modules,probe=pf.publication_probe,pause=time.sleep):
    need(inventory(token,request)==state,'CANARY_PLAN_DRIFT')
    retained_evidence(token,state,request,download)
    need(inventory(token,request)==state,'CANARY_PRE_ROUTE_DRIFT')
    route_and_probe(token,state,request,probe,pause)


def repair(token,key,state,request=api,download=download_modules,probe=pf.publication_probe,pause=time.sleep):
    # Only the exact previously accepted, unrouted broken candidate may be replaced.
    # A confirmed direct origin probe precedes this operation in main().
    need(inventory(token,request)==state,'CANARY_PLAN_DRIFT')
    retained_evidence(token,state,request,download,previous=True)
    need(inventory(token,request)==state,'CANARY_PRE_REPAIR_DRIFT')
    public,modules=candidate()
    need(pf.fingerprint(public)==state['candidateSha256'],'CANARY_PLAN_DRIFT')
    body,content=upload_body(public,modules,key)
    print('CANARY_PROVIDER_DISPATCH=replace-exact-unrouted-worker',flush=True)
    request(WORKER,token,'PUT',body,content)
    need(inventory(token,request)==state,'CANARY_POST_REPAIR_DRIFT')
    # Reassert disabled public development endpoints if the provider changed them.
    sub=request(WORKER+'/subdomain',token)['result']
    if not (isinstance(sub,dict) and sub.get('enabled') is False and sub.get('previews_enabled') is False):
        print('CANARY_PROVIDER_DISPATCH=disable-workers-dev-and-previews',flush=True)
        request(WORKER+'/subdomain',token,'POST',{'enabled':False,'previews_enabled':False})
    retained_evidence(token,state,request,download)
    print('CANARY_FIXED_WORKER_VERIFIED=PASS',flush=True)
    need(inventory(token,request)==state,'CANARY_PRE_ROUTE_DRIFT')
    route_and_probe(token,state,request,probe,pause)


def main(action,key_file=None,route_id=None):
    need(sys.stdin.isatty(),'CANARY_INTERACTIVE_TERMINAL_REQUIRED')
    token=getpass.getpass('Cloudflare scoped Workers/DNS/Zone API token (not saved): ')
    need(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token),'TOKEN_FORMAT')
    state=inventory(token)
    print('PUBLICATION_CANARY_INVENTORY='+json.dumps(state,sort_keys=True),flush=True)
    print('PUBLICATION_CANARY_PLAN_SHA256='+pf.fingerprint(state),flush=True)
    if action=='inventory':
        print('PUBLICATION_CANARY_INVENTORY=PASS PROVIDER_MUTATED=NO PUBLIC_ROUTING_AUTHORIZED=NO');return
    if action=='remove':
        need(exact_route(state,route_id),'CANARY_ROLLBACK_SCOPE')
        need(input('Type REMOVE to delete only this exact canary route: ')=='REMOVE','CANARY_CONFIRMATION_REQUIRED')
        remove_route(token,route_id);return
    need(action in ('deploy','resume','repair') and key_file,'CANARY_ARGUMENT_SCOPE')
    if action=='deploy':initial(state)
    else:print('CANARY_RETAINED_WORKER_EVIDENCE='+json.dumps(retained_evidence(token,state,previous=action=='repair'),sort_keys=True),flush=True)
    import origin_integration as integration
    key=integration.key_bytes(Path(key_file).expanduser(),os.getuid())[:-1].decode('ascii')
    pf.publication_probe(key_file,announce=False)
    print('PUBLICATION_AUTHENTICATED_ORIGIN=PASS',flush=True)
    confirmation={'resume':'RESUME','deploy':'CANARY','repair':'REPAIR'}[action]
    prompt={'resume':'Type RESUME to recreate only the exact canary route (no Worker upload): ','deploy':'Type CANARY to upload the new Worker and exact route: ','repair':'Type REPAIR to replace the exact unrouted Worker and test only the canary route: '}[action]
    need(input('Exclusive Cloudflare change window required. '+prompt)==confirmation,'CANARY_CONFIRMATION_REQUIRED')
    try:
        if action=='resume':resume(token,state)
        elif action=='repair':repair(token,key,state)
        else:apply(token,key,state)
    except (ValueError,OSError):
        print('CANARY_OUTCOME_REQUIRES_INVENTORY=YES NO_AUTOMATIC_REPLAY=YES',flush=True)
        raise


def self_test(previous_modules=None):
    import copy
    import contextlib
    import io
    class Fixture:
        def __init__(self):
            self.script=False;self.allow_repair=False;self.routes=[];self.sub={'enabled':True,'previews_enabled':True};self.calls=[]
            self.dns={n:[] for n in ('*.'+pf.PREVIEW_ZONE,pf.PUBLISH_ORIGIN,pf.PUBLICATION_CANARY)}
            self.dns['*.'+pf.PREVIEW_ZONE]=[{'id':'a'*32,'name':'*.'+pf.PREVIEW_ZONE,'type':'A','content':'192.0.2.1','proxied':True}]
            self.dns[pf.PUBLISH_ORIGIN]=[{'id':'b'*32,'name':pf.PUBLISH_ORIGIN,'type':'CNAME','content':TUNNEL+'.cfargotunnel.com','proxied':True}]
        def request(self,path,token,method='GET',data=None,content_type='application/json'):
            assert token=='fixture-token';self.calls.append((method,path))
            if path.startswith('/zones?') and method=='GET':out=[{'name':pf.PREVIEW_ZONE,'id':ZONE,'account':{'id':ACCOUNT},'status':'active'}]
            elif path==SCRIPTS and method=='GET':out=[{'id':SCRIPT}] if self.script else []
            elif path==ROUTES and method=='GET':out=self.routes
            elif path.startswith(DNS+'?') and method=='GET':out=self.dns[urllib.parse.parse_qs(urllib.parse.urlparse(path).query)['name'][0]]
            elif path==WORKER and method=='PUT':
                assert (not self.script or self.allow_repair) and content_type.startswith('multipart/form-data; boundary=')
                assert b'"type":"secret_text","name":"PUBLICATION_EDGE_SECRET","text":"'+b'1'*64+b'"' in data
                assert b'"main_module":"cloudflare-edge/preview-worker.mjs"' in data and b'authenticated-origin-canary-v1' in data
                assert b'name="ingress-signer/preview-edge-contract.mjs"' in data
                self.script=True;out={'id':SCRIPT}
            elif path==WORKER+'/subdomain' and method=='POST':self.sub=copy.deepcopy(data);out=self.sub
            elif path==WORKER+'/subdomain' and method=='GET':out=self.sub
            elif path==WORKER+'/settings' and method=='GET':
                public,_=candidate();out={'compatibility_date':public['compatibility_date'],'bindings':[{'name':k,'type':'plain_text','text':v} for k,v in public['vars'].items()]+[{'name':'PUBLICATION_EDGE_SECRET','type':'secret_text'}]}
            elif path==ROUTES and method=='POST':
                assert not self.routes and self.sub=={'enabled':False,'previews_enabled':False}
                out={'id':'c'*32,**data};self.routes=[out]
            elif path==ROUTES+'/'+'c'*32 and method=='DELETE':self.routes=[];out={'id':'c'*32}
            else:raise AssertionError((method,path))
            return {'success':True,'result':copy.deepcopy(out)}
    def reject(fn,code):
        try:fn()
        except ValueError as exc:assert str(exc)==code,(str(exc),code)
        else:raise AssertionError(code)
    def passed(**kw):assert kw=={'canary':True,'announce':False}
    def failed(**kw):raise ValueError('PUBLICATION_PROBE_FAILED')
    with contextlib.redirect_stdout(io.StringIO()):
        f=Fixture();p=inventory('fixture-token',f.request);apply('fixture-token','1'*64,p,f.request,passed)
        assert exact_route(inventory('fixture-token',f.request),'c'*32)
        assert [m for m,_ in f.calls if m!='GET']==['PUT','POST','POST']
        remove_route('fixture-token','c'*32,f.request);assert f.script and not f.routes
        reject(lambda:apply('fixture-token','1'*64,inventory('fixture-token',f.request),f.request,passed),'CANARY_EXISTING_SCRIPT_REQUIRES_RECONCILIATION')
        f=Fixture();p=inventory('fixture-token',f.request)
        reject(lambda:apply('fixture-token','1'*64,p,f.request,failed,lambda _:None),'CANARY_PROBE_FAILED_ROUTE_REMOVED');assert f.script and not f.routes
        assert [m for m,_ in f.calls if m!='GET']==['PUT','POST','POST','DELETE']
        for case,code in [('script','CANARY_EXISTING_SCRIPT_REQUIRES_RECONCILIATION'),('routes','CANARY_EXISTING_ROUTES_REQUIRE_REVIEW'),('dns','CANARY_DNS_CONFLICT'),('origin','CANARY_ORIGIN_DNS_DRIFT')]:
            f=Fixture()
            if case=='script':f.script=True
            elif case=='routes':f.routes=[{'id':'c'*32,'pattern':'*.zoebuild.site/*','script':'other'}]
            elif case=='dns':f.dns[pf.PUBLICATION_CANARY]=[{'name':pf.PUBLICATION_CANARY}]
            else:f.dns[pf.PUBLISH_ORIGIN][0]['content']='different'
            reject(lambda:apply('fixture-token','1'*64,inventory('fixture-token',f.request),f.request,passed),code)
            assert all(m=='GET' for m,_ in f.calls)
        f=Fixture();p=inventory('fixture-token',f.request);f.dns['*.'+pf.PREVIEW_ZONE][0]['content']='192.0.2.2'
        reject(lambda:apply('fixture-token','1'*64,p,f.request,passed),'CANARY_PLAN_DRIFT');assert all(m=='GET' for m,_ in f.calls)
        f=Fixture();f.script=True;f.routes=[{'id':'c'*32,'pattern':'*.zoebuild.site/*','script':SCRIPT}]
        reject(lambda:remove_route('fixture-token','c'*32,f.request),'CANARY_ROLLBACK_SCOPE');assert all(m=='GET' for m,_ in f.calls)
        f=Fixture();p=inventory('fixture-token',f.request)
        def uncertain(path,token,method='GET',data=None,content_type='application/json'):
            result=f.request(path,token,method,data,content_type)
            if path==ROUTES and method=='POST':raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
            return result
        reject(lambda:apply('fixture-token','1'*64,p,uncertain,passed),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
        assert [m for m,_ in f.calls if m!='GET']==['PUT','POST','POST'] and f.routes
        reject(lambda:rows({'result':[],'result_info':{'total_pages':2}}),'CANARY_INVENTORY_INCOMPLETE')
        reject(lambda:api('/accounts/other/workers/scripts','fixture-token'),'CANARY_API_SCOPE')
        f=Fixture();f.script=True;f.sub={'enabled':False,'previews_enabled':False};p=inventory('fixture-token',f.request)
        def downloaded(token):assert token=='fixture-token';return candidate()[1]
        reject(lambda:resume('fixture-token',p,f.request,lambda _: {},passed),'CANARY_RETAINED_MODULE_DRIFT')
        assert all(m=='GET' for m,_ in f.calls)
        resume('fixture-token',p,f.request,downloaded,passed)
        assert [m for m,_ in f.calls if m!='GET']==['POST']
        remove_route('fixture-token','c'*32,f.request)
        f.calls=[]
        reject(lambda:resume('fixture-token',p,f.request,downloaded,failed,lambda _:None),'CANARY_PROBE_FAILED_ROUTE_REMOVED')
        assert [m for m,_ in f.calls if m!='GET']==['POST','DELETE'] and f.script and not f.routes
        f.sub['enabled']=True
        reject(lambda:resume('fixture-token',p,f.request,downloaded,passed),'CANARY_SUBDOMAIN_NOT_DISABLED')
        f.sub['enabled']=False
        def bad_settings(path,token,method='GET',data=None,content_type='application/json'):
            result=f.request(path,token,method,data,content_type)
            if path==WORKER+'/settings':result['result']['bindings'].pop()
            return result
        reject(lambda:resume('fixture-token',p,bad_settings,downloaded,passed),'CANARY_RETAINED_BINDING_DRIFT')
        # Unknown or already repaired module is not accepted as the old version.
        f=Fixture();f.script=True;f.sub={'enabled':False,'previews_enabled':False};f.allow_repair=True;p=inventory('fixture-token',f.request)
        reject(lambda:repair('fixture-token','1'*64,p,f.request,downloaded,passed),'CANARY_RETAINED_MODULE_DRIFT')
        assert all(m=='GET' for m,_ in f.calls)
        from unittest.mock import patch
        original_evidence=retained_evidence
        checks=[]
        def repair_evidence(token,state,request,download,previous=False):
            checks.append(previous)
            # Old module hash verification is tested separately; simulate the exact accepted old bytes here.
            return original_evidence(token,state,request,download,previous=False)
        f.calls=[]
        with patch(__name__+'.retained_evidence',side_effect=repair_evidence):
            repair('fixture-token','1'*64,p,f.request,downloaded,passed)
        assert checks==[True,False] and [m for m,_ in f.calls if m!='GET']==['PUT','POST']
        remove_route('fixture-token','c'*32,f.request)
        f.calls=[];checks=[]
        with patch(__name__+'.retained_evidence',side_effect=repair_evidence):
            reject(lambda:repair('fixture-token','1'*64,p,f.request,downloaded,failed,lambda _:None),'CANARY_PROBE_FAILED_ROUTE_REMOVED')
        assert checks==[True,False] and [m for m,_ in f.calls if m!='GET']==['PUT','POST','DELETE'] and f.script and not f.routes
        if previous_modules is not None:
            f=Fixture();f.script=True;f.sub={'enabled':False,'previews_enabled':False};f.allow_repair=True;p=inventory('fixture-token',f.request)
            def actual_old_download(token):
                assert token=='fixture-token'
                return candidate()[1] if ('PUT',WORKER) in f.calls else previous_modules
            assert retained_evidence('fixture-token',p,f.request,actual_old_download,previous=True)['modulesMatch']
            repair('fixture-token','1'*64,p,f.request,actual_old_download,passed)
            assert [m for m,_ in f.calls if m!='GET']==['PUT','POST']
        modules=candidate()[1];boundary='fixture-boundary'
        raw=b''.join((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}"\r\nContent-Type: application/javascript+module\r\n\r\n'.encode()+code+b'\r\n') for name,code in modules.items())+f'--{boundary}--\r\n'.encode()
        assert parse_modules('multipart/form-data; boundary='+boundary,raw)==modules
        reject(lambda:parse_modules('application/json',b'{}'),'CANARY_WORKER_DOWNLOAD_SHAPE')
        # Exercise the actual download boundary, not only the MIME parser.
        from unittest.mock import patch,Mock
        opener=Mock()
        response=Mock()
        response.__enter__=Mock(return_value=response)
        response.__exit__=Mock(return_value=False)
        response.headers={'Content-Type':'multipart/form-data; boundary='+boundary}
        response.read.return_value=raw
        with patch('urllib.request.build_opener',return_value=opener):
            opener.open.return_value=response
            assert download_modules('fixture-token')==modules
            req=opener.open.call_args.args[0]
            assert req.full_url==pf.API+WORKER and req.get_method()=='GET'
            assert req.get_header('Authorization')=='Bearer fixture-token'
            assert response.read.call_args.args==(4*1024*1024+1,)
            for code in (301,401,403,404,429,500,503):
                body=io.BytesIO(b'private provider diagnostic')
                opener.open.side_effect=urllib.error.HTTPError(pf.API+WORKER,code,'private diagnostic',{},body)
                reject(lambda:download_modules('fixture-token'),'CANARY_WORKER_DOWNLOAD_HTTP_'+str(code))
                assert body.closed
            opener.open.side_effect=urllib.error.URLError('private network detail')
            reject(lambda:download_modules('fixture-token'),'CANARY_WORKER_DOWNLOAD_UNCONFIRMED')
            opener.open.side_effect=None
            response.headers={'Content-Type':'application/json'}
            response.read.return_value=b'{}'
            reject(lambda:download_modules('fixture-token'),'CANARY_WORKER_DOWNLOAD_SHAPE')
    # Exercise the actual JSON API boundary for every read operation, including
    # SaaS fallback 404. No HTTP error is converted into permission to write.
    cases=[(SCRIPTS,'WORKER_LIST'),(WORKER+'/settings','WORKER_SETTINGS'),
           (WORKER+'/subdomain','WORKER_SUBDOMAIN'),(ROUTES,'WORKER_ROUTES'),
           (SAAS_INVENTORY,'SAAS_CUSTOM_HOSTNAMES'),(SAAS_FALLBACK,'SAAS_FALLBACK_ORIGIN'),
           (DNS+'?name=fixture','DNS_LOOKUP'),('/zones?name=fixture','ZONE_LOOKUP')]
    from unittest.mock import patch,Mock
    with contextlib.redirect_stderr(io.StringIO()) as log,patch('urllib.request.build_opener',return_value=opener):
        for path,label in cases:
            for status in (403,404,429,503):
                body=io.BytesIO(json.dumps({'errors':[{'code':7003,'message':'private provider detail'},
                    {'code':'private-string'},{'code':True}], 'success':False}).encode())
                opener.open.side_effect=urllib.error.HTTPError(pf.API+path,status,'private diagnostic',{},body)
                reject(lambda:api(path,'fixture-token'),'CANARY_HTTP_'+str(status))
                assert body.closed
                req=opener.open.call_args.args[0];assert req.full_url==pf.API+path and req.get_method()=='GET'
                line=log.getvalue().splitlines()[-1];assert line.startswith('PUBLICATION_API_FAILURE=')
                assert json.loads(line.split('=',1)[1])=={'operation':label,'method':'GET','status':status,'providerCodes':[7003]}
        for raw in (b'not json',b'x'*65537,b'{"errors":null}'):
            body=io.BytesIO(raw);opener.open.side_effect=urllib.error.HTTPError(pf.API+SAAS_FALLBACK,404,'private diagnostic',{},body)
            reject(lambda:api(SAAS_FALLBACK,'fixture-token'),'CANARY_HTTP_404');assert body.closed
            assert json.loads(log.getvalue().splitlines()[-1].split('=',1)[1])['providerCodes']==[]
        opener.open.side_effect=urllib.error.URLError('private transport')
        reject(lambda:api(SAAS_FALLBACK,'fixture-token'),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
        assert json.loads(log.getvalue().splitlines()[-1].split('=',1)[1])['status']=='UNCONFIRMED'
        opener.open.side_effect=None;response.read.return_value=b'{"success":false,"errors":[{"code":1234,"message":"private"}],"result":null}'
        reject(lambda:api(SAAS_FALLBACK,'fixture-token'),'CANARY_API_DENIED')
        assert json.loads(log.getvalue().splitlines()[-1].split('=',1)[1])['providerCodes']==[1234]
        # Only the exact fallback GET, single numeric 1551, failed envelope
        # and absent result produces the distinct review-required exception.
        base={'success':False,'result':None,'errors':[{'code':1551,'message':'private'}]}
        for path,status,envelope,typed in (
            (SAAS_FALLBACK,404,base,True),
            (SAAS_FALLBACK,403,base,False),
            (SAAS_INVENTORY,404,base,False),
            (SAAS_FALLBACK,404,{**base,'errors':[{'code':1551},{'code':7003}]},False),
            (SAAS_FALLBACK,404,{**base,'errors':[{'code':'1551'}]},False),
            (SAAS_FALLBACK,404,{**base,'success':True},False),
            (SAAS_FALLBACK,404,{**base,'result':{'origin':'other.example'}},False)):
            body=io.BytesIO(json.dumps(envelope).encode())
            opener.open.side_effect=urllib.error.HTTPError(pf.API+path,status,'private',{},body)
            try:api(path,'fixture-token')
            except ValueError as exc:
                assert (type(exc) is SaaSFallback4041551)==typed and str(exc)=='CANARY_HTTP_'+str(status)
            else:raise AssertionError('unexpected success')
            assert body.closed
        opener.open.side_effect=None
        response.read.return_value=b'{"success":true,"result":null}'
        assert api(SAAS_FALLBACK,'fixture-token')=={'success':True,'result':None}
        assert not any(secret in log.getvalue() for secret in ('fixture-token','private','https://', 'name=fixture'))
    print('PUBLICATION_JSON_API_DIAGNOSTICS_SELF_TEST=PASS (eight read operations, 32 HTTP failures, malformed and oversized bodies, transport, API denial, success; no secret disclosure; mocked provider)')
    print('PUBLICATION_WORKER_DOWNLOAD_SELF_TEST=PASS (exact GET, multipart success, seven HTTP statuses, transport failure, invalid response shape; mocked provider)')
    print('PUBLICATION_CANARY_PROVIDER_SELF_TEST=PASS (initial create, exact route rollback, existing script/route, DNS and plan drift, incomplete inventory, uncertain dispatch, retained module/settings verification route-only resume and scoped unrouted replacement; mocked provider, no network)')


# The existing deployed canary module before exact-host support. Only this
# reviewed source (or the current candidate) can be promoted.
EXACT_PREDECESSOR_MODULE_SHA256='9459866ea2b289f1ce96a2c261f55f2a1e12ccf7b6dc1f1940960b21b72d4d1d'
EXACT_RESERVED=frozenset('connect publish-origin preview-origin fallback www api admin auth app build zoebuild zoeskoul assets cdn static media mail smtp imap pop ftp ns dns localhost status support billing dashboard login account accounts docs help preview publish deploy gateway runner internal test dev staging production root host sites site'.split())


def exact_host(host):
    suffix='.'+pf.PREVIEW_ZONE
    label=host[:-len(suffix)] if isinstance(host,str) and host.endswith(suffix) else ''
    need(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',label) and label not in EXACT_RESERVED and not re.fullmatch(r'ns\d+',label) and not label.startswith(('p-','xn--','zb-origin-check-')),'EXACT_CUSTOMER_HOST_INVALID')
    return host


def exact_candidate(host):
    exact_host(host)
    public,modules=candidate()
    public={**public,'vars':{**public['vars'],'PUBLISHED_ROUTING_MODE':'authenticated-origin-exact-v1','PUBLICATION_EXACT_HOST':host}}
    return public,modules


def exact_state(token,host,request=api,download=download_modules,*,allow_direct_identity=False,saas_routing=False):
    exact_host(host)
    state=inventory(token,request)
    # Reuse the existing canary DNS/Tunnel validation, without permitting
    # any extra script or route to be silently overwritten.
    initial({**state,'scriptPresent':False,'routes':[]})
    listed=state['scriptPresent']
    need(listed or allow_direct_identity,'EXACT_CANARY_REQUIRED')
    recs=rows(request(DNS+'?'+urllib.parse.urlencode({'name':host,'per_page':100}),token))
    need(not recs,'EXACT_CUSTOMER_DNS_CONFLICT')
    canaries=[r for r in state['routes'] if r['pattern']==PATTERN and r['script']==SCRIPT]
    customers=[r for r in state['routes'] if r['pattern']==host+'/*' and r['script']==SCRIPT]
    extras=[r for r in state['routes'] if r not in canaries+customers]
    need(len(canaries)==1 and len(customers)<=1,'EXACT_ROUTE_SCOPE')
    if saas_routing:
        need(len(customers)==1 and len({r['pattern'] for r in extras})==len(extras) and
             len({r['id'] for r in state['routes']})==len(state['routes']) and
             all((r['pattern'] in SAAS_EXCLUSIONS and r['script'] is None) or
                 (r['pattern']==SAAS_CATCHALL and r['script']==SCRIPT) for r in extras),'SAAS_ROUTING_ROUTE_SCOPE')
    else:need(not extras,'EXACT_ROUTE_SCOPE')
    if not listed:
        # Only SaaS preparation may reconcile an omitted list entry. Both
        # existing named routes and all direct named Worker evidence are
        # mandatory; never use this to authorize initial creation or upload.
        need(len(customers)==1,'SAAS_DIRECT_WORKER_ROUTE_REQUIRED')
        print('SAAS_WORKER_LIST_ENTRY_MISSING=YES DIRECT_VERIFICATION_REQUIRED=YES',flush=True)
    modules=download(token)
    public,_=candidate()
    current_hash=hashlib.sha256(modules.get('cloudflare-edge/preview-worker.mjs',b'')).hexdigest()
    expected={**public['modules'],'cloudflare-edge/preview-worker.mjs':current_hash}
    need(current_hash in (EXACT_PREDECESSOR_MODULE_SHA256,SAAS_EXACT_MODULE_SHA256,public['modules']['cloudflare-edge/preview-worker.mjs']),'EXACT_WORKER_SOURCE_DRIFT')
    # Read actual mode only; no binding values (especially secrets) are printed.
    settings=request(WORKER+'/settings',token)['result']
    bindings=settings.get('bindings') if isinstance(settings,dict) else None
    need(isinstance(bindings,list) and all(isinstance(b,dict) for b in bindings),'EXACT_BINDINGS_SHAPE')
    modes=[b.get('text') for b in bindings if b.get('name')=='PUBLISHED_ROUTING_MODE' and b.get('type')=='plain_text']
    need(len(modes)==1,'EXACT_MODE_UNKNOWN');mode=modes[0]
    if mode=='authenticated-origin-canary-v1':
        need(not customers,'EXACT_ROUTE_WITH_CANARY_MODE')
    elif mode=='authenticated-origin-exact-v1':
        public,_=exact_candidate(host)
        need(current_hash in (SAAS_EXACT_MODULE_SHA256,public['modules'][WORKER_MODULE]),'EXACT_MODE_SOURCE_DRIFT')
    elif saas_routing and mode==SAAS_ROUTING_MODE:
        public,_=saas_routing_candidate()
        need(current_hash==public['modules'][WORKER_MODULE],'SAAS_ROUTING_SOURCE_DRIFT')
    else:raise ValueError('EXACT_MODE_UNKNOWN')
    if saas_routing:
        need(mode in ('authenticated-origin-exact-v1',SAAS_ROUTING_MODE),'SAAS_ROUTING_MODE_REQUIRED')
        if any(r['pattern']==SAAS_CATCHALL for r in extras):
            need(mode==SAAS_ROUTING_MODE and all(any(r['pattern']==p for r in extras) for p in SAAS_EXCLUSIONS),'SAAS_ROUTING_EXCLUSIONS_REQUIRED')
    worker_evidence(token,public,modules,request,expected)
    if not listed:
        need(mode=='authenticated-origin-exact-v1' or (saas_routing and mode==SAAS_ROUTING_MODE),'SAAS_DIRECT_WORKER_MODE_REQUIRED')
        state={**state,'scriptPresent':True,'scriptEvidence':'direct-verified-list-omitted'}
    return {'host':host,'inventory':state,'mode':mode,'sourceSha256':current_hash,'customerRouteId':customers[0]['id'] if customers else None}


def exact_probe(host,key=None,connect=None):
    # A credential-free read against an uncommitted pilot, not an application
    # readiness claim. Signed direct and public route must both fail closed.
    import http.client,ssl,hmac
    exact_host(host)
    path='/?zoebuild-edge-check='+secrets.token_hex(16)
    headers={'Accept-Encoding':'identity','Cache-Control':'no-cache, no-store','Connection':'close','User-Agent':'ZoeBuild-edge-preflight/1'}
    target=host
    if key is not None:
        target=pf.PUBLISH_ORIGIN;stamp=str(int(time.time()))
        msg='\n'.join(('publication-origin-v1',target,host,'GET',path,stamp,'-')).encode('ascii')
        headers.update({'x-zoebuild-publication-host':host,'x-zoebuild-publication-timestamp':stamp,'x-zoebuild-publication-proof':hmac.new(key.encode('ascii'),msg,hashlib.sha256).hexdigest()})
    conn=(connect or http.client.HTTPSConnection)(target,443,timeout=15,context=ssl.create_default_context())
    try:
        conn.request('GET',path,headers=headers);res=conn.getresponse();body=res.read(16385)
        need(res.status==404 and len(body)<=16384 and b'<p>Error code: 404</p>' in body and not res.getheader('Set-Cookie') and not res.getheader('Location') and bool(re.fullmatch(r'[0-9a-fA-F]{16,32}-[A-Z0-9]{3,8}',res.getheader('CF-Ray',''))) and res.getheader('CF-Cache-Status','').upper() in ('','DYNAMIC','BYPASS','MISS'),'EXACT_NEGATIVE_PROBE_FAILED')
    except (OSError,http.client.HTTPException):raise ValueError('EXACT_NEGATIVE_PROBE_UNCONFIRMED') from None
    finally:conn.close()


def exact_upload(token,public,modules,key,request=api):
    body,content=upload_body(public,modules,key)
    request(WORKER,token,'PUT',body,content)
    sub=request(WORKER+'/subdomain',token)['result']
    if not (isinstance(sub,dict) and sub.get('enabled') is False and sub.get('previews_enabled') is False):
        request(WORKER+'/subdomain',token,'POST',{'enabled':False,'previews_enabled':False})


def exact_apply(token,key,reviewed,request=api,download=download_modules,negative=exact_probe,probe=pf.publication_probe,pause=time.sleep):
    host=reviewed['host']
    need(reviewed['mode']=='authenticated-origin-canary-v1' and reviewed['customerRouteId'] is None,'EXACT_PROMOTION_STATE')
    need(exact_state(token,host,request,download)==reviewed,'EXACT_PLAN_DRIFT')
    negative(host,key);probe(canary=True,announce=False)
    need(exact_state(token,host,request,download)==reviewed,'EXACT_PLAN_DRIFT')
    public,modules=exact_candidate(host)
    print('EXACT_PROVIDER_DISPATCH=promote-existing-worker',flush=True)
    exact_upload(token,public,modules,key,request)
    after=exact_state(token,host,request,download)
    need(after['mode']=='authenticated-origin-exact-v1' and after['customerRouteId'] is None and after['inventory']==reviewed['inventory'],'EXACT_POST_UPLOAD_DRIFT')
    # Verify the existing canary still works before adding any customer route.
    probe(canary=True,announce=False)
    need(exact_state(token,host,request,download)==after,'EXACT_PRE_ROUTE_DRIFT')
    print('EXACT_PROVIDER_DISPATCH=create-customer-route',flush=True)
    created=request(ROUTES,token,'POST',{'pattern':host+'/*','script':SCRIPT})['result']
    need(isinstance(created,dict) and isinstance(created.get('id'),str) and HEX.fullmatch(created['id']) and created.get('pattern')==host+'/*' and created.get('script')==SCRIPT,'EXACT_ROUTE_OUTCOME_UNCONFIRMED')
    print('EXACT_CUSTOMER_ROUTE_ID='+created['id'],flush=True)
    expected_inventory={**after['inventory'],'routes':sorted(after['inventory']['routes']+[{'id':created['id'],'pattern':host+'/*','script':SCRIPT}],key=lambda r:r['id'])}
    expected={**after,'inventory':expected_inventory,'customerRouteId':created['id']}
    need(exact_state(token,host,request,download)==expected,'EXACT_POST_ROUTE_DRIFT')
    for attempt in range(7):
        try:negative(host);probe(canary=True,announce=False);break
        except (OSError,ValueError):
            if attempt==6:raise ValueError('EXACT_PROBE_FAILED_ROLLBACK_REQUIRED') from None
            pause(5)
    need(exact_state(token,host,request,download)==expected,'EXACT_POST_PROBE_DRIFT')
    print('PUBLICATION_EXACT_TRANSPORT=PASS CUSTOMER_ROUTE='+host+' UNCOMMITTED_DENIAL=PASS CANARY_RETAINED=YES',flush=True)
    print('WILDCARD_MUTATED=NO DNS_MUTATED=NO PREVIEW_CUTOVER_AUTHORIZED=NO CUSTOMER_PUBLICATION_VERIFIED=NO',flush=True)


def exact_rollback(token,key,reviewed,request=api,download=download_modules,probe=pf.publication_probe):
    host=reviewed['host'];need(reviewed['mode']=='authenticated-origin-exact-v1','EXACT_ROLLBACK_STATE')
    need(exact_state(token,host,request,download)==reviewed,'EXACT_PLAN_DRIFT')
    route_id=reviewed['customerRouteId'];expected=reviewed
    if route_id:
        print('EXACT_PROVIDER_DISPATCH=delete-exact-customer-route',flush=True)
        request(ROUTES+'/'+route_id,token,'DELETE')
        expected={**reviewed,'customerRouteId':None,'inventory':{**reviewed['inventory'],'routes':[r for r in reviewed['inventory']['routes'] if r['id']!=route_id]}}
        need(exact_state(token,host,request,download)==expected,'EXACT_ROLLBACK_ROUTE_UNCONFIRMED')
    public,modules=candidate()
    print('EXACT_PROVIDER_DISPATCH=restore-canary-only-mode',flush=True)
    exact_upload(token,public,modules,key,request)
    restored=exact_state(token,host,request,download)
    need(restored['mode']=='authenticated-origin-canary-v1' and restored['customerRouteId'] is None and restored['inventory']==expected['inventory'],'EXACT_ROLLBACK_WORKER_UNCONFIRMED')
    probe(canary=True,announce=False)
    print('PUBLICATION_EXACT_ROLLBACK=PASS CANARY_RETAINED=YES WILDCARD_MUTATED=NO DNS_MUTATED=NO',flush=True)


def saas_dns_record(record):
    need(isinstance(record,dict) and isinstance(record.get('id'),str) and HEX.fullmatch(record['id']) and
         record.get('proxied') is True and type(record.get('ttl')) is int and
         all(record.get(k)==v for k,v in SAAS_DNS_BODY.items()),'SAAS_CONNECT_DNS_CONFLICT')
    return {k:record[k] for k in ('id',*SAAS_DNS_BODY)}


def saas_fallback_state(envelope):
    # Parse only successful provider responses. The separately reviewed
    # initial-enrollment 404 path is handled by saas_state, never here.
    need(envelope.get('success') is True and 'result' in envelope and not envelope.get('errors'),'SAAS_FALLBACK_UNCONFIRMED')
    r=envelope['result']
    if r is None or r=={}:return None
    need(isinstance(r,dict) and r.get('origin')==SAAS_CONNECT and r.get('status') in
         ('initializing','pending_deployment','active') and not r.get('errors'),'SAAS_FALLBACK_CONFLICT')
    return {'origin':r['origin'],'status':r['status']}


def saas_state(token,host,request=api,download=download_modules,*,confirm_fallback_absent=False,saas_routing=False):
    exact=exact_state(token,host,request,download,allow_direct_identity=True,saas_routing=saas_routing)
    need((exact['mode']=='authenticated-origin-exact-v1' or (saas_routing and exact['mode']==SAAS_ROUTING_MODE)) and exact['customerRouteId'] is not None,'SAAS_EXACT_BASELINE_REQUIRED')
    envelope=request(SAAS_INVENTORY,token)
    info=envelope.get('result_info')
    need(not rows(envelope) and isinstance(info,dict) and type(info.get('total_count')) is int and
         info['total_count']==0,'SAAS_EXISTING_CUSTOM_HOSTNAMES')
    records=rows(request(DNS+'?'+urllib.parse.urlencode({'name':SAAS_CONNECT,'per_page':100}),token))
    need(len(records)<=1,'SAAS_CONNECT_DNS_CONFLICT')
    dns=saas_dns_record(records[0]) if records else None
    evidence='provider-success'
    try:
        fallback=saas_fallback_state(request(SAAS_FALLBACK,token))
    except SaaSFallback4041551:
        # The provider's numeric code is not publicly documented as absence.
        # Require an explicit independent operator review of the zone's
        # Custom Hostnames dashboard; all preceding inventory gates must pass.
        need(confirm_fallback_absent,'SAAS_FALLBACK_404_1551_REVIEW_REQUIRED')
        fallback=None
        evidence='operator-confirmed-absent-provider-404-1551'
    need(fallback is None or dns is not None,'SAAS_FALLBACK_DNS_MISSING')
    return {'exact':exact,'connectDns':dns,'fallback':fallback,'fallbackEvidence':evidence,'customHostnames':0}


def saas_steps(state):
    if state['fallback'] is not None:
        return []
    return ([] if state['connectDns'] else ['create-connect-dns'])+['set-fallback-origin']


def saas_prepare(token,host,reviewed,request=api,download=download_modules,probe=pf.publication_probe,*,confirm_fallback_absent=False):
    # No routes, Worker code/bindings, existing DNS or custom hostnames change.
    # An exclusive provider window is required; provider APIs do not offer CAS.
    state=saas_state(token,host,request,download,confirm_fallback_absent=confirm_fallback_absent)
    need(state==reviewed,'SAAS_PLAN_DRIFT')
    probe(canary=True,announce=False)
    need(saas_state(token,host,request,download,confirm_fallback_absent=confirm_fallback_absent)==state,'SAAS_PLAN_DRIFT')
    for step in saas_steps(state):
        need(saas_state(token,host,request,download,confirm_fallback_absent=confirm_fallback_absent)==state,'SAAS_PLAN_DRIFT')
        print('SAAS_PROVIDER_DISPATCH='+step,flush=True)
        if step=='create-connect-dns':
            created=saas_dns_record(request(DNS,token,'POST',dict(SAAS_DNS_BODY))['result'])
            expected={**state,'connectDns':created}
            after=saas_state(token,host,request,download,confirm_fallback_absent=confirm_fallback_absent)
            need(after==expected,'SAAS_CONNECT_CREATE_UNCONFIRMED')
        else:
            created=saas_fallback_state(request(SAAS_FALLBACK,token,'PUT',dict(SAAS_FALLBACK_BODY)))
            need(created is not None,'SAAS_FALLBACK_WRITE_UNCONFIRMED')
            after=saas_state(token,host,request,download,confirm_fallback_absent=confirm_fallback_absent)
            # The provider can advance from initializing to active between reads.
            order={'initializing':0,'pending_deployment':1,'active':2}
            need(after['fallback'] is not None and order[after['fallback']['status']]>=order[created['status']] and
                 after=={**state,'fallback':after['fallback'],'fallbackEvidence':'provider-success'},'SAAS_FALLBACK_WRITE_UNCONFIRMED')
        state=after
        probe(canary=True,announce=False)
    return state


def saas_main(action,host,plan_sha,confirm_fallback_absent=False):
    exact_host(host);need(sys.stdin.isatty(),'SAAS_INTERACTIVE_TERMINAL_REQUIRED')
    need((action=='saas-plan' and plan_sha is None) or (action=='saas-prepare' and isinstance(plan_sha,str) and re.fullmatch(r'[a-f0-9]{64}',plan_sha)),'SAAS_ARGUMENT_SCOPE')
    token=getpass.getpass('Cloudflare scoped '+('READ' if action=='saas-plan' else 'DNS/SSL WRITE and Workers READ')+' API token (not saved): ')
    need(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token),'TOKEN_FORMAT')
    state=saas_state(token,host,confirm_fallback_absent=confirm_fallback_absent)
    plan={'state':state,'steps':saas_steps(state)}
    digest=pf.fingerprint(plan)
    print('PUBLICATION_SAAS_PLAN='+json.dumps(plan,sort_keys=True),flush=True)
    print('PUBLICATION_SAAS_PLAN_SHA256='+digest,flush=True)
    if action=='saas-plan':
        print('PUBLICATION_SAAS_PLAN=PASS PROVIDER_MUTATED=NO CUSTOM_DOMAINS_ENABLED=NO');return
    need(digest==plan_sha,'SAAS_REVIEWED_PLAN_DRIFT')
    need(input('Exclusive Cloudflare change window; type PREPARE '+SAAS_CONNECT+': ')=='PREPARE '+SAAS_CONNECT,'SAAS_CONFIRMATION_REQUIRED')
    try:after=saas_prepare(token,host,state,confirm_fallback_absent=confirm_fallback_absent)
    except (OSError,ValueError):
        print('SAAS_OUTCOME_REQUIRES_FRESH_PLAN=YES NO_AUTOMATIC_REPLAY=YES',flush=True);raise
    print('PUBLICATION_SAAS_PREPARED_STATE='+json.dumps(after,sort_keys=True))
    status=after['fallback']['status'] if after['fallback'] else 'missing'
    print('PUBLICATION_SAAS_PREPARATION='+('PASS' if status=='active' else 'PENDING')+' FALLBACK_STATUS='+status+' WORKER_MUTATED=NO ROUTES_MUTATED=NO CUSTOM_DOMAINS_ENABLED=NO')



def saas_routing_candidate():
    public,modules=candidate()
    return {**public,'vars':{**public['vars'],'PUBLISHED_ROUTING_MODE':SAAS_ROUTING_MODE,
                            'CUSTOM_HOSTNAME_MODE':'cloudflare-saas-v1'}},modules


def saas_rollback_candidate(host,read_original=None):
    # Git is the existing source authority. Never download an arbitrary old
    # Worker or use a second maintained copy. Pin the reviewed prior commit AND bytes.
    import subprocess
    public,modules=exact_candidate(host)
    if read_original is None:
        def read_original():
            root=BASE.parents[3]
            try:return subprocess.run(['git','-C',str(root),'show',SAAS_ROLLBACK_REVISION+':zoe-infra/hosts/zoebuild/'+WORKER_MODULE],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=10).stdout
            except (OSError,subprocess.SubprocessError):raise ValueError('SAAS_ROLLBACK_SOURCE_UNAVAILABLE') from None
    source=read_original()
    need(isinstance(source,bytes) and hashlib.sha256(source).hexdigest()==SAAS_EXACT_MODULE_SHA256,'SAAS_ROLLBACK_SOURCE_DRIFT')
    return {**public,'modules':{**public['modules'],WORKER_MODULE:SAAS_EXACT_MODULE_SHA256}},{**modules,WORKER_MODULE:source}


def saas_routing_state(token,host,request=api,download=download_modules):
    state=saas_state(token,host,request,download,saas_routing=True)
    need(state['connectDns'] is not None and state['fallback']=={'origin':SAAS_CONNECT,'status':'active'},'SAAS_ROUTING_FALLBACK_NOT_ACTIVE')
    return state


def saas_routing_steps(state,rollback=False):
    e=state['exact'];patterns={r['pattern'] for r in e['inventory']['routes']}
    if rollback:
        return ([('delete-route',SAAS_CATCHALL)] if SAAS_CATCHALL in patterns else [])+ \
            ([('restore-exact-worker',None)] if e['mode']==SAAS_ROUTING_MODE or e['sourceSha256']!=SAAS_EXACT_MODULE_SHA256 else [])+ \
            [('delete-route',p) for p in reversed(SAAS_EXCLUSIONS) if p in patterns]
    return [('create-exclusion',p) for p in SAAS_EXCLUSIONS if p not in patterns]+ \
        ([('promote-worker',None)] if e['mode']!=SAAS_ROUTING_MODE else [])+ \
        ([('create-catchall',SAAS_CATCHALL)] if SAAS_CATCHALL not in patterns else [])


def saas_customer_probe(host,connect=None):
    # Non-mutating, bounded root document reachability check for the already
    # published exact-host application. Never print its content or cookies.
    import http.client,ssl
    exact_host(host)
    path='/?zoebuild-edge-check='+secrets.token_hex(16)
    conn=(connect or http.client.HTTPSConnection)(host,443,timeout=15,context=ssl.create_default_context())
    try:
        conn.request('GET',path,headers={'Accept-Encoding':'identity','Cache-Control':'no-cache, no-store','Connection':'close','User-Agent':'ZoeBuild-edge-preflight/1'})
        res=conn.getresponse();body=res.read(1)
        need(res.status==200 and bool(body) and not res.getheader('Location') and
             res.getheader('Content-Type','').split(';',1)[0].strip().lower()=='text/html' and
             bool(re.fullmatch(r'[0-9a-fA-F]{16,32}-[A-Z0-9]{3,8}',res.getheader('CF-Ray',''))) and
             res.getheader('CF-Cache-Status','').upper() in ('','DYNAMIC','BYPASS','MISS'),'SAAS_EXISTING_CUSTOMER_PROBE_FAILED')
    except (OSError,http.client.HTTPException):raise ValueError('SAAS_EXISTING_CUSTOMER_PROBE_UNCONFIRMED') from None
    finally:conn.close()


def saas_routing_transition(token,key,host,reviewed,rollback,request=api,download=download_modules,probe=pf.publication_probe,customer_probe=saas_customer_probe,pause=time.sleep,read_original=None):
    # One reviewed state, an exclusive window, exact route IDs, no automatic
    # replay on uncertain writes. Existing exact customer/canary routes are
    # never changed. All writes leave DNS and SaaS fallback unchanged.
    old_public,old_modules=saas_rollback_candidate(host,read_original)
    state=saas_routing_state(token,host,request,download)
    need(state==reviewed,'SAAS_ROUTING_PLAN_DRIFT')
    def verify_public():
        for attempt in range(7):
            try:probe(canary=True,announce=False);customer_probe(host);return
            except (OSError,ValueError):
                if attempt==6:raise ValueError('SAAS_ROUTING_PUBLIC_PROBE_FAILED') from None
                pause(5)
    # Rollback must remain possible if public routing is broken; the CLI
    # separately verifies the signed origin with the existing private key.
    if not rollback:verify_public()
    for step,pattern in saas_routing_steps(state,rollback):
        need(saas_routing_state(token,host,request,download)==state,'SAAS_ROUTING_PLAN_DRIFT')
        e=state['exact'];inv=e['inventory'];routes=inv['routes']
        print('SAAS_ROUTING_PROVIDER_DISPATCH='+step+((':'+pattern) if pattern else ''),flush=True)
        if step in ('promote-worker','restore-exact-worker'):
            public,modules=(saas_routing_candidate() if step=='promote-worker' else (old_public,old_modules))
            exact_upload(token,public,modules,key,request)
            expected={**e,'mode':public['vars']['PUBLISHED_ROUTING_MODE'],'sourceSha256':public['modules'][WORKER_MODULE]}
        elif step=='delete-route':
            chosen=next(r for r in routes if r['pattern']==pattern)
            request(ROUTES+'/'+chosen['id'],token,'DELETE')
            expected={**e,'inventory':{**inv,'routes':[r for r in routes if r!=chosen]}}
        else:
            body={'pattern':pattern}
            if step=='create-catchall':body['script']=SCRIPT
            created=request(ROUTES,token,'POST',body)['result']
            need(isinstance(created,dict) and isinstance(created.get('id'),str) and HEX.fullmatch(created['id']) and
                 created.get('pattern')==pattern and created.get('script')==body.get('script') and
                 all(r['id']!=created['id'] for r in routes),'SAAS_ROUTING_ROUTE_CREATE_UNCONFIRMED')
            row={'id':created['id'],'pattern':pattern,'script':body.get('script')}
            expected={**e,'inventory':{**inv,'routes':sorted(routes+[row],key=lambda r:r['id'])}}
        after=saas_routing_state(token,host,request,download)
        need(after=={**state,'exact':expected},'SAAS_ROUTING_POST_WRITE_DRIFT')
        state=after
        if not rollback:verify_public()
    verify_public()
    need(saas_routing_state(token,host,request,download)==state,'SAAS_ROUTING_POST_PROBE_DRIFT')
    need(not saas_routing_steps(state,rollback),'SAAS_ROUTING_INCOMPLETE')
    return state


def saas_routing_main(action,host,plan_sha,key_file):
    exact_host(host);need(sys.stdin.isatty(),'SAAS_ROUTING_INTERACTIVE_TERMINAL_REQUIRED')
    planning=action in ('saas-route-plan','saas-route-rollback-plan')
    rollback=action in ('saas-route-rollback-plan','saas-route-rollback')
    need((planning and plan_sha is None and key_file is None) or
         (not planning and key_file and isinstance(plan_sha,str) and re.fullmatch(r'[a-f0-9]{64}',plan_sha)),'SAAS_ROUTING_ARGUMENT_SCOPE')
    # Require the exact original source to be available before any promotion.
    old_public,_=saas_rollback_candidate(host)
    token=getpass.getpass('Cloudflare scoped '+('READ' if planning else 'Workers EDIT and Routes WRITE, DNS/SSL READ')+' API token (not saved): ')
    need(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token),'TOKEN_FORMAT')
    state=saas_routing_state(token,host)
    plan={'state':state,'rollback':rollback,'steps':saas_routing_steps(state,rollback),
          'rollbackSourceSha256':old_public['modules'][WORKER_MODULE],
          'candidateSha256':pf.fingerprint(saas_routing_candidate()[0])}
    digest=pf.fingerprint(plan)
    print('PUBLICATION_SAAS_ROUTING_PLAN='+json.dumps(plan,sort_keys=True),flush=True)
    print('PUBLICATION_SAAS_ROUTING_PLAN_SHA256='+digest,flush=True)
    if planning:
        if not rollback:
            pf.publication_probe(canary=True,announce=False)
            saas_customer_probe(host)
            need(saas_routing_state(token,host)==state,'SAAS_ROUTING_POST_PROBE_DRIFT')
        print('PUBLICATION_SAAS_ROUTING_PLAN=PASS PROVIDER_MUTATED=NO');return
    need(digest==plan_sha,'SAAS_ROUTING_REVIEWED_PLAN_DRIFT')
    import origin_integration as integration
    key=integration.key_bytes(Path(key_file).expanduser(),os.getuid())[:-1].decode('ascii')
    pf.publication_probe(key_file,announce=False)
    confirmation=('ROLLBACK SAAS ROUTING ' if rollback else 'ENABLE SAAS ROUTING ')+pf.PREVIEW_ZONE
    need(input('Exclusive Cloudflare change window; type '+confirmation+': ')==confirmation,'SAAS_ROUTING_CONFIRMATION_REQUIRED')
    try:after=saas_routing_transition(token,key,host,state,rollback)
    except (OSError,ValueError):
        print('SAAS_ROUTING_OUTCOME_REQUIRES_FRESH_PLAN=YES NO_AUTOMATIC_REPLAY=YES',flush=True);raise
    print('PUBLICATION_SAAS_ROUTING_STATE='+json.dumps(after,sort_keys=True))
    print('PUBLICATION_SAAS_ROUTING_'+('ROLLBACK' if rollback else 'PROMOTION')+'=PASS EXISTING_CUSTOMER_HTTP=PASS CANARY=PASS DNS_MUTATED=NO CUSTOM_DOMAINS_ENROLLED=NO PREVIEW_CUTOVER_AUTHORIZED=NO')


def status_hostname(host):
    # Exact enrolled external hostname only. No arbitrary URLs, IPs or ports.
    label=r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    need(isinstance(host,str) and 4<=len(host)<=253 and
         re.fullmatch(label+r'(?:\.'+label+r')+',host) and
         not any(x.startswith('xn--') for x in host.split('.')) and
         not re.fullmatch(r'[0-9.]+',host) and
         not any(host==suffix or host.endswith('.'+suffix) for suffix in
                 (pf.PREVIEW_ZONE,'zoeskoul.com','zoebuild.test')),'SAAS_STATUS_HOST_INVALID')
    return host


def status_http(host,key=None,connect=None):
    # The optional signed origin probe uses the same HMAC and fixed origin as
    # sharedFetch. It does not grant or renew a hostname. Never follow redirects.
    import http.client,ssl,hmac
    target=pf.PUBLISH_ORIGIN if key is not None else host
    path='/?zoebuild-edge-check='+secrets.token_hex(16)
    headers={'Accept':'text/html','Accept-Encoding':'identity','Cache-Control':'no-cache, no-store',
             'Connection':'close','User-Agent':'ZoeBuild-edge-preflight/1'}
    if key is not None:
        need(re.fullmatch(r'[a-f0-9]{64}',key),'SAAS_STATUS_KEY_INVALID')
        stamp=str(int(time.time()))
        message='\n'.join(('publication-origin-v1',target,host,'GET',path,stamp,'-'))
        headers.update({'x-zoebuild-publication-host':host,'x-zoebuild-publication-timestamp':stamp,
                        'x-zoebuild-publication-proof':hmac.new(key.encode('ascii'),message.encode('ascii'),hashlib.sha256).hexdigest()})
    conn=None
    try:
        conn=(connect or http.client.HTTPSConnection)(target,443,timeout=15,context=ssl.create_default_context())
        conn.request('GET',path,headers=headers)
        res=conn.getresponse()
        return {'status':res.status,'tls':'verified','response':'http',
                'html':res.getheader('Content-Type','').split(';',1)[0].strip().lower()=='text/html',
                'cloudflare':bool(re.fullmatch(r'[0-9a-fA-F]{16,32}-[A-Z0-9]{3,8}',res.getheader('CF-Ray','')))}
    except ssl.SSLError:
        return {'status':None,'tls':'failed','response':'unconfirmed'}
    except (OSError,http.client.HTTPException):
        return {'status':None,'tls':'unconfirmed','response':'unconfirmed'}
    finally:
        if conn is not None:conn.close()


def saas_hostname_status(token,host,key=None,request=api,probe=status_http):
    """Read-only diagnosis for an already enrolled hostname, unlike initial
    SaaS promotion. No zero-hostname guard is relaxed on any mutation path."""
    status_hostname(host)
    zone=rows(request('/zones?'+urllib.parse.urlencode({'name':pf.PREVIEW_ZONE,'per_page':50}),token))
    need(len(zone)==1 and zone[0].get('id')==ZONE and zone[0].get('account',{}).get('id')==ACCOUNT and
         zone[0].get('name')==pf.PREVIEW_ZONE and zone[0].get('status')=='active','CANARY_ZONE_IDENTITY')
    enrolled=rows(request(SAAS_HOST_QUERY+host+'&per_page=5',token))
    need(len(enrolled)==1 and enrolled[0].get('hostname')==host,'SAAS_STATUS_HOST_NOT_ENROLLED')
    record=enrolled[0]
    ssl_status=record.get('ssl')
    need(isinstance(ssl_status,dict),'SAAS_STATUS_PROVIDER_SHAPE')
    def active(value):return value=='active'
    dns=rows(request(DNS+'?'+urllib.parse.urlencode({'name':SAAS_CONNECT,'per_page':100}),token))
    connect_matches=len(dns)==1 and all(dns[0].get(k)==v for k,v in SAAS_DNS_BODY.items())
    try:
        fallback=saas_fallback_state(request(SAAS_FALLBACK,token))
        fallback_active=fallback=={'origin':SAAS_CONNECT,'status':'active'}
    except SaaSFallback4041551:
        fallback_active=False
    routes=rows(request(ROUTES,token))
    catchall=[r for r in routes if r.get('pattern')==SAAS_CATCHALL]
    settings=request(WORKER+'/settings',token)['result']
    bindings=settings.get('bindings') if isinstance(settings,dict) else None
    need(isinstance(bindings,list) and all(isinstance(b,dict) for b in bindings),'SAAS_STATUS_BINDINGS_SHAPE')
    def binding(name,value):
        selected=[b for b in bindings if b.get('name')==name]
        return len(selected)==1 and selected[0].get('type')=='plain_text' and selected[0].get('text')==value
    checks={'hostnameActive':active(record.get('status')),'sslActive':active(ssl_status.get('status')),
            'fallbackActive':fallback_active,'connectDnsMatches':connect_matches,
            'catchallActive':len(catchall)==1 and catchall[0].get('script')==SCRIPT,
            'publishedRoutingMode':binding('PUBLISHED_ROUTING_MODE',SAAS_ROUTING_MODE),
            'customHostnameMode':binding('CUSTOM_HOSTNAME_MODE','cloudflare-saas-v1'),
            'publicationOriginMatches':binding('PUBLISH_ORIGIN_HOST',pf.PUBLISH_ORIGIN),
            'customOriginOverrideAbsent':not record.get('custom_origin_server') and not record.get('custom_origin_sni')}
    public=probe(host,None)
    origin=probe(host,key) if key is not None else None
    return {'hostname':host,'checks':checks,'public':public,'authenticatedOrigin':origin,
            'providerChecksPassed':all(checks.values()),
            'publicRootHtml200':public.get('status')==200 and public.get('html') is True,
            'authenticatedOriginRootHtml200':None if origin is None else origin.get('status')==200 and origin.get('html') is True}


def saas_hostname_status_main(host,key_file):
    host=status_hostname(host)
    need(sys.stdin.isatty(),'SAAS_INTERACTIVE_TERMINAL_REQUIRED')
    token=getpass.getpass('Cloudflare scoped Zone/DNS/Workers/SSL READ API token (not saved): ')
    need(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token),'TOKEN_FORMAT')
    key=None
    if key_file is not None:
        import origin_integration as integration
        key=integration.key_bytes(Path(key_file).expanduser(),os.getuid())[:-1].decode('ascii')
    result=saas_hostname_status(token,host,key)
    print('PUBLICATION_SAAS_HOST_STATUS='+json.dumps(result,sort_keys=True),flush=True)
    print('PUBLICATION_SAAS_HOST_STATUS=OBSERVED READ_ONLY=YES PROVIDER_MUTATED=NO',flush=True)


def exact_main(argv):
    import argparse
    parser=argparse.ArgumentParser(description='Exact-host publication promotion using the retained canary')
    parser.add_argument('action',choices=('plan','apply','rollback','self-test','saas-plan','saas-prepare','saas-route-plan','saas-route-apply','saas-route-rollback-plan','saas-route-rollback','saas-host-status'));parser.add_argument('host',nargs='?');parser.add_argument('--key-file');parser.add_argument('--plan-sha');parser.add_argument('--confirm-fallback-absent',action='store_true',help='Only after independently verifying no fallback is configured in the zone dashboard');args=parser.parse_args(argv)
    if args.action=='saas-host-status':
        need(args.plan_sha is None and not args.confirm_fallback_absent,'SAAS_STATUS_ARGUMENT_SCOPE')
        saas_hostname_status_main(args.host,args.key_file);return
    if args.action.startswith('saas-route-'):
        need(not args.confirm_fallback_absent,'SAAS_ROUTING_ARGUMENT_SCOPE');saas_routing_main(args.action,args.host,args.plan_sha,args.key_file);return
    if args.action in ('saas-plan','saas-prepare'):
        need(args.key_file is None,'SAAS_ARGUMENT_SCOPE');saas_main(args.action,args.host,args.plan_sha,args.confirm_fallback_absent);return
    need(args.plan_sha is None and not args.confirm_fallback_absent,'EXACT_ARGUMENT_SCOPE')
    if args.action=='self-test':
        need(args.host is None and args.key_file is None,'EXACT_ARGUMENT_SCOPE');exact_self_test();return
    host=exact_host(args.host);need(sys.stdin.isatty(),'EXACT_INTERACTIVE_TERMINAL_REQUIRED')
    need(bool(args.key_file)==(args.action!='plan'),'EXACT_ARGUMENT_SCOPE')
    token=getpass.getpass('Cloudflare scoped Workers/DNS/Zone API token (not saved): ')
    need(re.fullmatch(r'[A-Za-z0-9_-]{20,256}',token),'TOKEN_FORMAT')
    state=exact_state(token,host)
    print('PUBLICATION_EXACT_PLAN='+json.dumps(state,sort_keys=True),flush=True)
    print('PUBLICATION_EXACT_PLAN_SHA256='+pf.fingerprint(state),flush=True)
    if args.action=='plan':print('PUBLICATION_EXACT_PLAN=PASS PROVIDER_MUTATED=NO');return
    import origin_integration as integration
    key=integration.key_bytes(Path(args.key_file).expanduser(),os.getuid())[:-1].decode('ascii')
    pf.publication_probe(args.key_file,announce=False)
    confirmation=('PROMOTE ' if args.action=='apply' else 'ROLLBACK ')+host
    need(input('Exclusive Cloudflare change window; type '+confirmation+': ')==confirmation,'EXACT_CONFIRMATION_REQUIRED')
    try:
        if args.action=='apply':exact_apply(token,key,state)
        else:exact_rollback(token,key,state)
    except (OSError,ValueError):
        print('EXACT_OUTCOME_REQUIRES_FRESH_PLAN=YES NO_AUTOMATIC_REPLAY=YES',flush=True);raise


def exact_self_test():
    import copy,contextlib,io
    host='new-project.'+pf.PREVIEW_ZONE
    canary={'id':'c'*32,'pattern':PATTERN,'script':SCRIPT}
    customer={'id':'d'*32,'pattern':host+'/*','script':SCRIPT}
    class Fixture:
        def __init__(self):
            self.routes=[copy.deepcopy(canary)];self.calls=[];self.vars=candidate()[0]['vars'];self.sub={'enabled':False,'previews_enabled':False};self.modules=candidate()[1];self.extra_dns=[]
        def request(self,path,token,method='GET',data=None,content_type='application/json'):
            assert token=='fixture';self.calls.append((method,path))
            if path.startswith('/zones?'):out=[{'name':pf.PREVIEW_ZONE,'id':ZONE,'account':{'id':ACCOUNT},'status':'active'}]
            elif path==SCRIPTS:out=[{'id':SCRIPT}]
            elif path==ROUTES and method=='GET':out=self.routes
            elif path.startswith(DNS+'?'):
                name=urllib.parse.parse_qs(urllib.parse.urlparse(path).query)['name'][0]
                out=([{'id':'a'*32,'name':name,'type':'A','content':'192.0.2.1','proxied':True}] if name=='*.'+pf.PREVIEW_ZONE else [{'id':'b'*32,'name':name,'type':'CNAME','content':TUNNEL+'.cfargotunnel.com','proxied':True}] if name==pf.PUBLISH_ORIGIN else self.extra_dns if name==host else [])
            elif path==WORKER+'/settings':out={'compatibility_date':candidate()[0]['compatibility_date'],'bindings':[{'name':k,'type':'plain_text','text':v} for k,v in self.vars.items()]+[{'name':'PUBLICATION_EDGE_SECRET','type':'secret_text'}]}
            elif path==WORKER+'/subdomain' and method=='GET':out=self.sub
            elif path==WORKER+'/subdomain' and method=='POST':self.sub=copy.deepcopy(data);out=self.sub
            elif path==WORKER and method=='PUT':
                parts=parse_modules(content_type,data);meta=json.loads(parts.pop('metadata'));assert meta['main_module']=='cloudflare-edge/preview-worker.mjs';assert meta['bindings'][-1]=={'type':'secret_text','name':'PUBLICATION_EDGE_SECRET','text':'1'*64}
                self.modules=parts;self.vars={b['name']:b['text'] for b in meta['bindings'] if b['type']=='plain_text'};out={'id':SCRIPT}
            elif path==ROUTES and method=='POST':assert data=={'pattern':customer['pattern'],'script':SCRIPT};self.routes.append(copy.deepcopy(customer));out=customer
            elif path==ROUTES+'/'+customer['id'] and method=='DELETE':self.routes=[r for r in self.routes if r['id']!=customer['id']];out={'id':customer['id']}
            else:raise AssertionError((method,path))
            return {'result':copy.deepcopy(out),'success':True}
        def download(self,token):assert token=='fixture';return self.modules
        def state(self):return exact_state('fixture',host,self.request,self.download)
        def writes(self):return [m for m,_ in self.calls if m!='GET']
    def reject(fn,code):
        try:fn()
        except ValueError as e:assert str(e)==code,(str(e),code)
        else:raise AssertionError(code)
    probes=[]
    def canary_probe(**kw):assert kw=={'canary':True,'announce':False};probes.append('canary')
    def negative(h,key=None):assert h==host;assert key is None or key=='1'*64;probes.append('direct' if key else 'public')
    def apply(f,state,neg=negative):return exact_apply('fixture','1'*64,state,f.request,f.download,neg,canary_probe,lambda _:None)
    def rollback(f,state):return exact_rollback('fixture','1'*64,state,f.request,f.download,canary_probe)
    with contextlib.redirect_stdout(io.StringIO()):
        f=Fixture();before=f.state();assert before['mode']=='authenticated-origin-canary-v1';assert not f.writes()
        apply(f,before);assert f.state()['customerRouteId']==customer['id'];assert f.writes()==['PUT','POST'];assert probes==['direct','canary','canary','public','canary']
        rollback(f,f.state());assert f.routes==[canary] and f.state()['mode']=='authenticated-origin-canary-v1';assert f.writes()==['PUT','POST','DELETE','PUT']
        f=Fixture();before=f.state();f.routes.append({'id':'e'*32,'pattern':'*.zoebuild.site/*','script':SCRIPT});reject(lambda:apply(f,before),'EXACT_ROUTE_SCOPE');assert not f.writes()
        f=Fixture();before=f.state();f.extra_dns=[{'name':host}];reject(lambda:apply(f,before),'EXACT_CUSTOMER_DNS_CONFLICT');assert not f.writes()
        f=Fixture();before=f.state();f.vars['PUBLISHED_HTTP_MODE']='streaming-v1';reject(lambda:apply(f,before),'CANARY_RETAINED_BINDING_DRIFT');assert not f.writes()
        f=Fixture();before=f.state();f.modules={**f.modules,'cloudflare-edge/preview-worker.mjs':b'unknown'};reject(lambda:apply(f,before),'EXACT_WORKER_SOURCE_DRIFT');assert not f.writes()
        f=Fixture();before=f.state()
        def fail_public(h,key=None):
            if key is None:raise ValueError('FIXTURE_PUBLIC_FAILED')
        reject(lambda:apply(f,before,fail_public),'EXACT_PROBE_FAILED_ROLLBACK_REQUIRED');assert f.writes()==['PUT','POST'];rollback(f,f.state());assert f.routes==[canary]
        f=Fixture();before=f.state();f.vars=exact_candidate(host)[0]['vars'];rollback(f,f.state());assert f.writes()==['PUT'] and f.routes==[canary]
        for invalid in ['*.zoebuild.site','connect.zoebuild.site','p-abc.zoebuild.site','a.b.zoebuild.site','abc.example.com','xn--abc.zoebuild.site','ns1.zoebuild.site','zb-origin-check-publication.zoebuild.site']:
            reject(lambda:exact_host(invalid),'EXACT_CUSTOMER_HOST_INVALID')
        # Unknown provider outcome must not trigger a second write or delete.
        f=Fixture();before=f.state()
        def uncertain(path,token,method='GET',data=None,content_type='application/json'):
            result=f.request(path,token,method,data,content_type)
            if path==ROUTES and method=='POST':raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
            return result
        reject(lambda:exact_apply('fixture','1'*64,before,uncertain,f.download,negative,canary_probe,lambda _:None),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.writes()==['PUT','POST'];assert f.state()['customerRouteId']==customer['id']
    # Reuse the same exact-host inventory fixture; no alternate fake controller.
    class SaaSFixture(Fixture):
        def __init__(self):
            super().__init__();self.routes.append(copy.deepcopy(customer));self.vars=exact_candidate(host)[0]['vars']
            self.connect=[];self.fallback=None;self.hostnames=[];self.missing_count=False;self.unknown_after=None;self.omit_script=False;self.deny_settings=False;self.fallback_404=False;self.generic_404=False
        def request(self,path,token,method='GET',data=None,content_type='application/json'):
            assert token=='fixture'
            if path==SCRIPTS and method=='GET' and self.omit_script:
                self.calls.append((method,path));return {'success':True,'result':[]}
            if path==WORKER+'/settings' and self.deny_settings:
                raise ValueError('CANARY_HTTP_403')
            if path==SAAS_INVENTORY and method=='GET':
                self.calls.append((method,path));return {'success':True,'result':copy.deepcopy(self.hostnames),'result_info':{} if self.missing_count else {'total_count':len(self.hostnames),'total_pages':1}}
            if path==SAAS_FALLBACK and method=='GET':
                self.calls.append((method,path))
                if self.fallback is None and self.generic_404:raise ValueError('CANARY_HTTP_404')
                if self.fallback is None and self.fallback_404:raise SaaSFallback4041551('CANARY_HTTP_404')
                return {'success':True,'result':copy.deepcopy(self.fallback)}
            if path==SAAS_FALLBACK and method=='PUT':
                assert data==SAAS_FALLBACK_BODY and not self.fallback and len(self.connect)==1
                self.calls.append((method,path));self.fallback={'origin':SAAS_CONNECT,'status':'pending_deployment'}
                if self.unknown_after==path:raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
                return {'success':True,'result':copy.deepcopy(self.fallback)}
            if path.startswith(DNS+'?') and urllib.parse.parse_qs(urllib.parse.urlparse(path).query).get('name')==[SAAS_CONNECT] and method=='GET':
                self.calls.append((method,path));return {'success':True,'result':copy.deepcopy(self.connect)}
            if path==DNS and method=='POST':
                assert data==SAAS_DNS_BODY and not self.connect
                self.calls.append((method,path));self.connect=[{'id':'f'*32,**data}]
                if self.unknown_after==path:raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
                return {'success':True,'result':copy.deepcopy(self.connect[0])}
            assert method=='GET',(method,path)
            return super().request(path,token,method,data,content_type)
        def state(self,confirmed=False):return saas_state('fixture',host,self.request,self.download,confirm_fallback_absent=confirmed)
        def prepare(self,reviewed,probe=canary_probe,confirmed=False):return saas_prepare('fixture',host,reviewed,self.request,self.download,probe,confirm_fallback_absent=confirmed)
    with contextlib.redirect_stdout(io.StringIO()):
        # A specific provider 404 still requires independent dashboard review;
        # the review is bound into the plan and rechecked before each write.
        f=SaaSFixture();f.fallback_404=True
        reject(f.state,'SAAS_FALLBACK_404_1551_REVIEW_REQUIRED');assert not f.writes()
        before=f.state(True);assert before['fallbackEvidence']=='operator-confirmed-absent-provider-404-1551'
        assert saas_steps(before)==['create-connect-dns','set-fallback-origin']
        reject(lambda:f.prepare(before),'SAAS_FALLBACK_404_1551_REVIEW_REQUIRED');assert not f.writes()
        after=f.prepare(before,confirmed=True);assert after['fallbackEvidence']=='provider-success' and f.writes()==['POST','PUT']
        assert not saas_steps(f.state());assert f.state()==after
        f=SaaSFixture();f.fallback_404=True;before=f.state(True);f.fallback_404=False
        reject(lambda:f.prepare(before,confirmed=True),'SAAS_PLAN_DRIFT');assert not f.writes()
        f=SaaSFixture();f.generic_404=True;reject(lambda:f.state(True),'CANARY_HTTP_404');assert not f.writes()
        f=SaaSFixture();f.fallback_404=True;f.hostnames=[{'hostname':'customer.example'}]
        reject(lambda:f.state(True),'SAAS_EXISTING_CUSTOM_HOSTNAMES');assert not f.writes()
        f=SaaSFixture();f.fallback_404=True;f.unknown_after=DNS;before=f.state(True)
        reject(lambda:f.prepare(before,confirmed=True),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.writes()==['POST']
        assert saas_steps(f.state(True))==['set-fallback-origin']
        f=SaaSFixture();f.fallback_404=True;f.unknown_after=SAAS_FALLBACK;before=f.state(True)
        reject(lambda:f.prepare(before,confirmed=True),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.writes()==['POST','PUT']
        assert not saas_steps(f.state())
        f=SaaSFixture();f.fallback_404=True;f.fallback={'origin':'other.zoebuild.site','status':'active'}
        reject(lambda:f.state(True),'SAAS_FALLBACK_CONFLICT');assert not f.writes()
        # A list omission alone is not proof of absence. Direct evidence
        # must bind exact routes, module bytes, settings and disabled subdomain.
        f=SaaSFixture();f.omit_script=True;before=f.state();assert before['exact']['inventory']['scriptEvidence']=='direct-verified-list-omitted';assert not f.writes()
        reject(lambda:exact_state('fixture',host,f.request,f.download),'EXACT_CANARY_REQUIRED')
        after=f.prepare(before);assert after['exact']==before['exact'];assert f.writes()==['POST','PUT']
        f=SaaSFixture();f.omit_script=True;f.deny_settings=True;reject(f.state,'CANARY_HTTP_403');assert not f.writes()
        f=SaaSFixture();f.omit_script=True;f.modules={**f.modules,'cloudflare-edge/preview-worker.mjs':b'wrong'};reject(f.state,'EXACT_WORKER_SOURCE_DRIFT');assert not f.writes()
        f=SaaSFixture();f.omit_script=True;f.routes.pop();reject(f.state,'SAAS_DIRECT_WORKER_ROUTE_REQUIRED');assert not f.writes()
        f=SaaSFixture();f.omit_script=True;f.sub['enabled']=True;reject(f.state,'CANARY_SUBDOMAIN_NOT_DISABLED');assert not f.writes()
        f=SaaSFixture();f.omit_script=True;before=f.state();f.omit_script=False;reject(lambda:f.prepare(before),'SAAS_PLAN_DRIFT');assert not f.writes()
        f=SaaSFixture();before=f.state();assert saas_steps(before)==['create-connect-dns','set-fallback-origin'];assert not f.writes()
        after=f.prepare(before);assert after['exact']==before['exact'];assert after['fallback']['status']=='pending_deployment';assert f.writes()==['POST','PUT']
        assert saas_steps(after)==[];assert f.prepare(after)==after;assert f.writes()==['POST','PUT']
        f.fallback['status']='active';assert f.state()['fallback']['status']=='active';assert not saas_steps(f.state())
        f=SaaSFixture();f.connect=[{'id':'f'*32,**SAAS_DNS_BODY}];assert saas_steps(f.state())==['set-fallback-origin'];f.prepare(f.state());assert f.writes()==['PUT']
        f=SaaSFixture();before=f.state();f.connect=[{'id':'f'*32,**SAAS_DNS_BODY}];reject(lambda:f.prepare(before),'SAAS_PLAN_DRIFT');assert not f.writes()
        f=SaaSFixture();f.connect=[{'id':'f'*32,**SAAS_DNS_BODY,'content':'2001:db8::1'}];reject(f.state,'SAAS_CONNECT_DNS_CONFLICT');assert not f.writes()
        f=SaaSFixture();f.fallback={'origin':'other.zoebuild.site','status':'active'};reject(f.state,'SAAS_FALLBACK_CONFLICT');assert not f.writes()
        f=SaaSFixture();f.fallback={'origin':SAAS_CONNECT,'status':'active'};reject(f.state,'SAAS_FALLBACK_DNS_MISSING');assert not f.writes()
        f=SaaSFixture();f.hostnames=[{'hostname':'customer.example'}];reject(f.state,'SAAS_EXISTING_CUSTOM_HOSTNAMES');assert not f.writes()
        f=SaaSFixture();f.missing_count=True;reject(f.state,'SAAS_EXISTING_CUSTOM_HOSTNAMES');assert not f.writes()
        f=SaaSFixture();f.routes.pop();reject(f.state,'SAAS_EXACT_BASELINE_REQUIRED');assert not f.writes()
        f=SaaSFixture();f.unknown_after=DNS;reject(lambda:f.prepare(f.state()),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.writes()==['POST'];assert saas_steps(f.state())==['set-fallback-origin']
        f=SaaSFixture();f.unknown_after=SAAS_FALLBACK;reject(lambda:f.prepare(f.state()),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.writes()==['POST','PUT'];assert saas_steps(f.state())==[]
        f=SaaSFixture();def_before=f.state()
        def failed_probe(**kw):raise ValueError('FIXTURE_PROBE_FAILED')
        reject(lambda:f.prepare(def_before,failed_probe),'FIXTURE_PROBE_FAILED');assert not f.writes()
        f=SaaSFixture();def_before=f.state()
        def failed_after_dns(**kw):
            if f.connect:raise ValueError('FIXTURE_PROBE_FAILED')
        reject(lambda:f.prepare(def_before,failed_after_dns),'FIXTURE_PROBE_FAILED');assert f.writes()==['POST']
        reject(lambda:saas_fallback_state({'success':False,'result':None}),'SAAS_FALLBACK_UNCONFIRMED')
        reject(lambda:saas_fallback_state({'success':True}),'SAAS_FALLBACK_UNCONFIRMED')
        reject(lambda:saas_fallback_state({'success':True,'result':{'origin':SAAS_CONNECT,'status':'deployment_timed_out'}}),'SAAS_FALLBACK_CONFLICT')
        reject(lambda:api(DNS,'fixture','POST',{**SAAS_DNS_BODY,'name':'*.zoebuild.site'}),'CANARY_API_SCOPE')
        reject(lambda:api(SAAS_FALLBACK,'fixture','PUT',{'origin':'other.zoebuild.site'}),'CANARY_API_SCOPE')
        reject(lambda:api(SAAS_FALLBACK,'fixture','DELETE'),'CANARY_API_SCOPE')
    print('PUBLICATION_SAAS_PREPARATION_SELF_TEST=PASS (exact baseline, direct identity on list omission, independently reviewed 404/1551, originless DNS, fallback, pending/active reconciliation, conflict, drift, ambiguous writes, probe and API scope; mocked provider)')
    # Exercise the actual promotion/rollback controller against the same
    # provider fixture, including the byte-exact historical rollback source.
    old_public,old_modules=saas_rollback_candidate(host)
    def original():return old_modules[WORKER_MODULE]
    class RoutingFixture(SaaSFixture):
        def __init__(self):
            super().__init__();self.modules=copy.deepcopy(old_modules)
            self.connect=[{'id':'f'*32,**SAAS_DNS_BODY}];self.fallback={'origin':SAAS_CONNECT,'status':'active'}
            self.route_ids={SAAS_EXCLUSIONS[0]:'1'*32,SAAS_EXCLUSIONS[1]:'2'*32,SAAS_CATCHALL:'3'*32}
            self.uncertain_step=None;self.dispatched=[];self.drift=False
        def request(self,path,token,method='GET',data=None,content_type='application/json'):
            if path==ROUTES and method=='POST':
                assert token=='fixture' and data['pattern'] in self.route_ids
                pattern=data['pattern'];assert not any(r['pattern']==pattern for r in self.routes)
                assert data==({'pattern':pattern,'script':SCRIPT} if pattern==SAAS_CATCHALL else {'pattern':pattern})
                if pattern==SAAS_CATCHALL:
                    assert self.vars==saas_routing_candidate()[0]['vars']
                    assert all(any(r['pattern']==p and r['script'] is None for r in self.routes) for p in SAAS_EXCLUSIONS)
                self.calls.append((method,path));self.dispatched.append(('add',pattern))
                row={'id':self.route_ids[pattern],'pattern':pattern,'script':data.get('script')};self.routes.append(row)
                if self.uncertain_step==('add',pattern):raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
                return {'success':True,'result':copy.deepcopy(row)}
            if method=='DELETE' and path.startswith(ROUTES+'/'):
                selected=next(r for r in self.routes if r['id']==path.rsplit('/',1)[-1]);assert selected['pattern'] in self.route_ids
                if selected['pattern']!=SAAS_CATCHALL:assert not any(r['pattern']==SAAS_CATCHALL for r in self.routes)
                self.calls.append((method,path));self.dispatched.append(('delete',selected['pattern']));self.routes.remove(selected)
                if self.uncertain_step==('delete',selected['pattern']):raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
                return {'success':True,'result':{'id':selected['id']}}
            if path==WORKER and method=='PUT':
                assert not any(r['pattern']==SAAS_CATCHALL for r in self.routes)
                result=Fixture.request(self,path,token,method,data,content_type)
                self.dispatched.append(('upload',self.vars['PUBLISHED_ROUTING_MODE']))
                if self.uncertain_step==self.dispatched[-1]:raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED')
                return result
            return super().request(path,token,method,data,content_type)
        def route_state(self):return saas_routing_state('fixture',host,self.request,self.download)
        def transition(self,state,rollback=False,customer_check=lambda h:None):
            return saas_routing_transition('fixture','1'*64,host,state,rollback,self.request,self.download,canary_probe,customer_check,lambda _:None,original)
    def assert_preserved(f):
        assert canary in f.routes and customer in f.routes
        assert f.connect==[{'id':'f'*32,**SAAS_DNS_BODY}] and f.fallback=={'origin':SAAS_CONNECT,'status':'active'}
    def check_customer(h):assert h==host
    with contextlib.redirect_stdout(io.StringIO()):
        f=RoutingFixture();before=f.route_state();assert before['exact']['sourceSha256']==SAAS_EXACT_MODULE_SHA256
        assert saas_steps(f.state())==[] # old read-only preparation still works
        assert saas_routing_steps(before)==[('create-exclusion',p) for p in SAAS_EXCLUSIONS]+[('promote-worker',None),('create-catchall',SAAS_CATCHALL)]
        after=f.transition(before,customer_check=check_customer);assert_preserved(f);assert f.route_state()==after
        assert f.dispatched==[('add',p) for p in SAAS_EXCLUSIONS]+[('upload',SAAS_ROUTING_MODE),('add',SAAS_CATCHALL)]
        assert not saas_routing_steps(after);assert f.transition(after)==after and len(f.dispatched)==4
        # The old exact controller must not mutate the expanded route inventory.
        reject(f.state,'EXACT_ROUTE_SCOPE')
        restored=f.transition(after,True,check_customer);assert restored==before;assert f.modules==old_modules
        assert f.dispatched[4:]==[('delete',SAAS_CATCHALL),('upload','authenticated-origin-exact-v1')]+[('delete',p) for p in reversed(SAAS_EXCLUSIONS)]
        assert_preserved(f);assert not saas_routing_steps(restored,True)
        # Refuse arbitrary route additions, missing exclusions, nonempty SaaS
        # inventory, source drift, wrong fallback, and concurrent edits.
        f=RoutingFixture();f.routes.append({'id':'9'*32,'pattern':'other.example/*','script':SCRIPT});reject(f.route_state,'SAAS_ROUTING_ROUTE_SCOPE');assert not f.writes()
        f=RoutingFixture();f.routes.append({'id':'9'*32,'pattern':SAAS_EXCLUSIONS[0],'script':SCRIPT});reject(f.route_state,'SAAS_ROUTING_ROUTE_SCOPE');assert not f.writes()
        f=RoutingFixture();f.routes.append({'id':'9'*32,'pattern':SAAS_CATCHALL,'script':SCRIPT});reject(f.route_state,'SAAS_ROUTING_EXCLUSIONS_REQUIRED');assert not f.writes()
        f=RoutingFixture();f.hostnames=[{'hostname':'customer.example'}];reject(f.route_state,'SAAS_EXISTING_CUSTOM_HOSTNAMES');assert not f.writes()
        f=RoutingFixture();f.fallback['status']='pending_deployment';reject(f.route_state,'SAAS_ROUTING_FALLBACK_NOT_ACTIVE');assert not f.writes()
        f=RoutingFixture();before=f.route_state();f.routes.append({'id':'1'*32,'pattern':SAAS_EXCLUSIONS[0],'script':None});reject(lambda:f.transition(before),'SAAS_ROUTING_PLAN_DRIFT');assert not f.writes()
        reject(lambda:saas_rollback_candidate(host,lambda:b'wrong'),'SAAS_ROLLBACK_SOURCE_DRIFT')
        # Uncertain provider responses stop immediately. A fresh reviewed
        # plan can resume or roll back the observed exact partial state.
        for uncertain in [('add',p) for p in SAAS_EXCLUSIONS]+[('upload',SAAS_ROUTING_MODE),('add',SAAS_CATCHALL)]:
            f=RoutingFixture();before=f.route_state();f.uncertain_step=uncertain
            reject(lambda:f.transition(before),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert f.dispatched[-1]==uncertain;assert_preserved(f)
            f.uncertain_step=None;partial=f.route_state();assert f.transition(partial,True)==before
        f=RoutingFixture();before=f.route_state();after=f.transition(before);f.uncertain_step=('delete',SAAS_CATCHALL)
        reject(lambda:f.transition(after,True),'CANARY_PROVIDER_OUTCOME_UNCONFIRMED');assert not any(r['pattern']==SAAS_CATCHALL for r in f.routes)
        f.uncertain_step=None;assert f.transition(f.route_state(),True)==before
        f=RoutingFixture();before=f.route_state()
        def failed_customer(h):raise ValueError('FIXTURE_CUSTOMER_DOWN')
        reject(lambda:f.transition(before,customer_check=failed_customer),'SAAS_ROUTING_PUBLIC_PROBE_FAILED');assert not f.writes()
        f=RoutingFixture();before=f.route_state()
        def fail_after_upload(h):
            if f.vars['PUBLISHED_ROUTING_MODE']==SAAS_ROUTING_MODE:raise ValueError('FIXTURE_CUSTOMER_DOWN')
        reject(lambda:f.transition(before,customer_check=fail_after_upload),'SAAS_ROUTING_PUBLIC_PROBE_FAILED');assert not any(r['pattern']==SAAS_CATCHALL for r in f.routes)
        assert f.transition(f.route_state(),True,fail_after_upload)==before # rollback works even if pre-rollback app check would fail
        f=RoutingFixture();f.omit_script=True;before=f.route_state();after=f.transition(before);assert after['exact']['inventory']['scriptEvidence']=='direct-verified-list-omitted';assert f.transition(after,True)==before
    print('PUBLICATION_SAAS_ROUTING_SELF_TEST=PASS (retained exact routes, two no-script exclusions, catchall last, byte-exact rollback, zero hostname scope, drift, partial writes, failed public probe and reconciliation; mocked provider)')
    import hmac,ssl
    class ProbeFixture:
        def __init__(self,target,port,timeout,context):
            assert port==443 and timeout==15 and context.verify_mode==ssl.CERT_REQUIRED and context.check_hostname
            self.target=target;self.status=404;self.closed=False
        def request(self,method,path,headers):
            assert method=='GET' and re.fullmatch(r'/\?zoebuild-edge-check=[a-f0-9]{32}',path)
            if self.target==pf.PUBLISH_ORIGIN:
                stamp=headers['x-zoebuild-publication-timestamp']
                message='\n'.join(('publication-origin-v1',self.target,host,'GET',path,stamp,'-')).encode('ascii')
                assert headers['x-zoebuild-publication-host']==host and hmac.compare_digest(headers['x-zoebuild-publication-proof'],hmac.new(b'1'*64,message,hashlib.sha256).hexdigest())
            else:
                assert self.target==host and not any(k.startswith('x-zoebuild-') for k in headers)
        def getresponse(self):return self
        def read(self,n):assert n==16385;return b'<p>Error code: 404</p>'
        def getheader(self,k,default=None):return {'CF-Ray':'a'*16+'-ORD','CF-Cache-Status':'DYNAMIC'}.get(k,default)
        def close(self):self.closed=True
    exact_probe(host,'1'*64,ProbeFixture);exact_probe(host,connect=ProbeFixture)
    class WrongResponse(ProbeFixture):
        def getheader(self,k,default=None):return 'HIT' if k=='CF-Cache-Status' else super().getheader(k,default)
    reject(lambda:exact_probe(host,connect=WrongResponse),'EXACT_NEGATIVE_PROBE_FAILED')
    class CustomerProbeFixture:
        def __init__(self,target,port,timeout,context):
            assert target==host and port==443 and timeout==15 and context.check_hostname and context.verify_mode==ssl.CERT_REQUIRED
            self.status=200
        def request(self,method,path,headers):
            assert method=='GET' and re.fullmatch(r'/\?zoebuild-edge-check=[a-f0-9]{32}',path)
            assert not any(k.lower().startswith('x-zoebuild-') for k in headers)
        def getresponse(self):return self
        def read(self,n):assert n==1;return b'<'
        def getheader(self,k,default=None):return {'CF-Ray':'a'*16+'-ORD','CF-Cache-Status':'DYNAMIC','Content-Type':'text/html; charset=utf-8'}.get(k,default)
        def close(self):pass
    saas_customer_probe(host,CustomerProbeFixture)
    class CustomerWrongResponse(CustomerProbeFixture):
        def getheader(self,k,default=None):return 'HIT' if k=='CF-Cache-Status' else super().getheader(k,default)
    reject(lambda:saas_customer_probe(host,CustomerWrongResponse),'SAAS_EXISTING_CUSTOMER_PROBE_FAILED')
    print('PUBLICATION_EXACT_SELF_TEST=PASS (promotion, rollback, scope, drift, failed and uncertain provider outcomes, TLS and HMAC fixtures; mocked provider, no network)')


if __name__=='__main__':
    try:exact_main(sys.argv[1:])
    except (OSError,ValueError) as e:
        # All raised ValueError messages are fixed diagnostic codes. Avoid raw
        # OS errors, which could include local paths or transport details.
        print('PUBLICATION_EXACT_FAILED='+(str(e) if isinstance(e,ValueError) and re.fullmatch(r'[A-Z0-9_]+',str(e)) else 'LOCAL_OR_PROVIDER_ERROR'),file=sys.stderr)
        sys.exit(1)
