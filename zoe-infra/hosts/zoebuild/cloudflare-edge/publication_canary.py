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
HEX = re.compile(r'[a-f0-9]{32}')
BASE = Path(__file__).resolve().parent


def need(condition, code):
    if not condition:
        raise ValueError(code)


def api(path, token, method='GET', data=None, content_type='application/json'):
    # No redirect, no credentials on argv, no raw provider bodies/errors printed.
    allowed = (
        (method == 'GET' and (path in (SCRIPTS, ROUTES, WORKER+'/subdomain', WORKER+'/settings') or
            path.startswith('/zones?') or path.startswith(DNS+'?')))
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
        raise ValueError('CANARY_HTTP_'+str(exc.code)) from None
    except (OSError, ValueError, UnicodeError):
        raise ValueError('CANARY_PROVIDER_OUTCOME_UNCONFIRMED') from None
    need(isinstance(result, dict) and result.get('success') is True and 'result' in result,
         'CANARY_API_DENIED')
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
        'cloudflare-edge/preview-worker.mjs': '9b0babe46d27656076d51edbbf980a931d8b60ae894afd7f8126e83ad7e2c9f8',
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
        if hashlib.sha256(observed_modules.get('cloudflare-edge/preview-worker.mjs',b'')).hexdigest()==EXACT_PREDECESSOR_MODULE_SHA256:
            expected={**expected,'cloudflare-edge/preview-worker.mjs':EXACT_PREDECESSOR_MODULE_SHA256}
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


def exact_state(token,host,request=api,download=download_modules):
    exact_host(host)
    state=inventory(token,request)
    # Reuse the existing canary DNS/Tunnel validation, without permitting
    # any extra script or route to be silently overwritten.
    initial({**state,'scriptPresent':False,'routes':[]})
    need(state['scriptPresent'],'EXACT_CANARY_REQUIRED')
    recs=rows(request(DNS+'?'+urllib.parse.urlencode({'name':host,'per_page':100}),token))
    need(not recs,'EXACT_CUSTOMER_DNS_CONFLICT')
    canaries=[r for r in state['routes'] if r['pattern']==PATTERN and r['script']==SCRIPT]
    customers=[r for r in state['routes'] if r['pattern']==host+'/*' and r['script']==SCRIPT]
    need(len(canaries)==1 and len(customers)<=1 and len(state['routes'])==1+len(customers),'EXACT_ROUTE_SCOPE')
    modules=download(token)
    public,_=candidate()
    current_hash=hashlib.sha256(modules.get('cloudflare-edge/preview-worker.mjs',b'')).hexdigest()
    expected={**public['modules'],'cloudflare-edge/preview-worker.mjs':current_hash}
    need(current_hash in (EXACT_PREDECESSOR_MODULE_SHA256,public['modules']['cloudflare-edge/preview-worker.mjs']),'EXACT_WORKER_SOURCE_DRIFT')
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
        need(current_hash==public['modules']['cloudflare-edge/preview-worker.mjs'],'EXACT_MODE_SOURCE_DRIFT')
    else:raise ValueError('EXACT_MODE_UNKNOWN')
    worker_evidence(token,public,modules,request,expected)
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


def exact_main(argv):
    import argparse
    parser=argparse.ArgumentParser(description='Exact-host publication promotion using the retained canary')
    parser.add_argument('action',choices=('plan','apply','rollback','self-test'));parser.add_argument('host',nargs='?');parser.add_argument('--key-file');args=parser.parse_args(argv)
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
    print('PUBLICATION_EXACT_SELF_TEST=PASS (promotion, rollback, scope, drift, failed and uncertain provider outcomes, TLS and HMAC fixtures; mocked provider, no network)')


if __name__=='__main__':
    try:exact_main(sys.argv[1:])
    except (OSError,ValueError) as e:
        # All raised ValueError messages are fixed diagnostic codes. Avoid raw
        # OS errors, which could include local paths or transport details.
        print('PUBLICATION_EXACT_FAILED='+(str(e) if isinstance(e,ValueError) and re.fullmatch(r'[A-Z0-9_]+',str(e)) else 'LOCAL_OR_PROVIDER_ERROR'),file=sys.stderr)
        sys.exit(1)
