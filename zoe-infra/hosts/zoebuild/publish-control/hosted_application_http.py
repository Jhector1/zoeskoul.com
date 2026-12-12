"""Bounded private application HTTP frames; never contains platform credentials.
Canonical hostname transport with explicit operator-owned HTTPS origin projection.
No external redirects or domain cookies.
"""
import base64, re, json

METHODS=frozenset(('GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'))
MAX_BODY=1024*1024
MAX_RESPONSE=12*1024*1024
MAX_HEADERS=16384
MAX_FRAME=2*1024*1024
MAX_REPLY=MAX_RESPONSE*4//3+MAX_HEADERS*4+4096
REQUEST_HEADERS=frozenset(('accept','accept-language','content-type','cookie','authorization','origin','referer','if-match','if-none-match','if-modified-since','if-unmodified-since','x-csrf-token','x-xsrf-token','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','access-control-request-method','access-control-request-headers'))
RESPONSE_HEADERS=frozenset(('content-language','etag','last-modified','vary','www-authenticate','allow','access-control-allow-origin','access-control-allow-credentials','access-control-allow-methods','access-control-allow-headers','access-control-expose-headers','content-disposition','retry-after','set-cookie'))
HOST=re.compile(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sites\.zoebuild\.test\Z')

def need(ok):
    if not ok: raise ValueError('APPLICATION_HTTP_FRAME_DENIED')

CANONICAL_SUFFIX='.sites.zoebuild.test'
LABEL=r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
PUBLIC_DOMAIN=re.compile(LABEL+r'\.(?:com|net|org|site|app|dev)\Z')

def validate_public_domain(domain):
    need(isinstance(domain,str) and PUBLIC_DOMAIN.fullmatch(domain) and not domain.startswith('xn--'))
    return domain

def application_origin(host,public_domain=None):
    need(isinstance(host,str) and HOST.fullmatch(host))
    if public_domain is None:return 'http://'+host
    return 'https://'+host[:-len(CANONICAL_SUFFIX)]+'.'+validate_public_domain(public_domain)

def canonical_host(public_host,public_domain):
    suffix='.'+validate_public_domain(public_domain)
    need(isinstance(public_host,str) and public_host.endswith(suffix))
    host=public_host[:-len(suffix)]+CANONICAL_SUFFIX
    need(HOST.fullmatch(host));return host

def path_ok(v):
    return isinstance(v,str) and 0<len(v)<=2048 and v.startswith('/') and not v.startswith('//') and not re.search(r'[\\#\x00-\x20\x7f-\uffff]',v)

def value_ok(v):
    return isinstance(v,str) and len(v)<=MAX_HEADERS and not re.search(r'[^\x20-\x7e]',v)

def decode_bytes(v,limit):
    need(isinstance(v,str) and len(v)<=4*((limit+2)//3)); data=base64.b64decode(v,validate=True)
    need(len(data)<=limit and base64.b64encode(data).decode()==v);return data

def headers_ok(items,allowed,repeat_cookie=False,secure=False):
    need(isinstance(items,list) and len(items)<=64);seen=set();size=0;out=[]
    for entry in items:
        need(isinstance(entry,list) and len(entry)==2)
        k,v=entry;need(isinstance(k,str) and k in allowed and value_ok(v));need(k not in seen or (repeat_cookie and k=='set-cookie'))
        if k=='set-cookie':
            # Host-only cookies are required to prevent one project setting a sibling's session.
            attrs=[a.strip().lower() for a in v.split(';')[1:]]
            need('=' in v.split(';',1)[0] and not any(a.split('=',1)[0].strip()=='domain' for a in attrs))
            if secure:need('secure' in attrs)
        seen.add(k);size+=len(k)+len(v);need(size<=MAX_HEADERS);out.append([k,v])
    return out

def validate_request(frame,host,public_domain=None):
    need(isinstance(host,str) and HOST.fullmatch(host));need(isinstance(frame,dict) and set(frame)=={'method','path','origin','headers','body'})
    need(isinstance(frame['method'],str) and frame['method'] in METHODS and path_ok(frame['path']) and frame['origin']==application_origin(host,public_domain))
    headers=headers_ok(frame['headers'],REQUEST_HEADERS);body=decode_bytes(frame['body'],MAX_BODY)
    need(frame['method'] not in ('GET','HEAD') or not body)
    h=dict(headers)
    # Exact application origin; application still owns CSRF/auth enforcement.
    if frame['method'] not in ('GET','HEAD','OPTIONS') and 'origin' in h:need(h['origin']==frame['origin'])
    return frame

def from_http(method,path,host,headers,stream,public_domain=None):
    need(method in METHODS and path_ok(path));need(not headers.get_all('Transfer-Encoding') and not headers.get_all('Expect'))
    lengths=headers.get_all('Content-Length',[]);need(len(lengths)<=1)
    n=0
    if lengths:
        need(re.fullmatch(r'0|[1-9][0-9]{0,6}',lengths[0]));n=int(lengths[0]);need(n<=MAX_BODY)
    need(method not in ('GET','HEAD') or n==0)
    # No upgrades or client-selected hop-by-hop header forwarding.
    need(not headers.get_all('Upgrade') and headers.get_all('Content-Encoding',[]) in ([],['identity']))
    for value in headers.get_all('Connection',[]):
        need(all(v.strip().lower() in ('close','keep-alive') for v in value.split(',')))
    # Deny ambiguous singleton header values rather than normalizing them.
    pairs=[]
    for k in sorted(REQUEST_HEADERS):
        values=headers.get_all(k,[]);need(len(values)<=1)
        if values:pairs.append([k,values[0]])
    headers_ok(pairs,REQUEST_HEADERS)
    body=stream.read(n) if n else b'';need(len(body)==n)
    return validate_request({'method':method,'path':path,'origin':application_origin(host,public_domain),'headers':pairs,'body':base64.b64encode(body).decode()},host,public_domain)

def decode_response(raw,public_domain=None):
    need(len(raw)<=MAX_REPLY); data=json.loads(raw,object_pairs_hook=unique_object)
    if data is None:return None
    need(isinstance(data,list) and len(data)==5);status,mime,location,body,headers=data
    need(type(status) is int and 200<=status<=599 and value_ok(mime) and 0<len(mime)<=200)
    need(isinstance(location,str) and (not location or path_ok(location)))
    return status,mime,location,decode_bytes(body,MAX_RESPONSE),headers_ok(headers,RESPONSE_HEADERS,True,secure=public_domain is not None)

def unique_object(items):
    out={}
    for k,v in items:need(k not in out);out[k]=v
    return out

def encode_response(result,public_domain=None):
    if result is None:return b'null'
    status,mime,location,body,headers=result
    raw=json.dumps([status,mime,location,base64.b64encode(body).decode(),headers],separators=(',',':')).encode()
    decode_response(raw,public_domain);return raw

# Trusted fixed program with exact server-selected origin; request data enters stdin.
# Node inside verified network-none container can reach only its own loopback HTTP server.
RELAY_PROGRAM=r'''const http=require('node:http');
const expectedOrigin=process.argv[1];
const maxFrame=2097152,maxBody=1048576,maxResponse=12582912,maxHeaders=16384;
const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
const requestHeaders=new Set(__REQUEST_HEADERS__),responseHeaders=new Set(__RESPONSE_HEADERS__);
let pending=Buffer.alloc(0),busy=false,timer;
function fail(){process.exit(2)}
function idle(){clearTimeout(timer);timer=setTimeout(()=>process.exit(0),45000)}
idle();
process.stdin.on('data',chunk=>{
 clearTimeout(timer);if(busy||pending.length+chunk.length>maxFrame)return fail();pending=Buffer.concat([pending,chunk]);const end=pending.indexOf(10);if(end<0)return;if(end!==pending.length-1)return fail();
 let f;try{f=JSON.parse(pending.subarray(0,end).toString('utf8'));}catch{return fail()}pending=Buffer.alloc(0);
 if(!f||Object.keys(f).sort().join(',')!=='body,headers,method,origin,path'||!methods.has(f.method)||typeof f.path!=='string'||f.path.length>2048||!f.path.startsWith('/')||f.path.startsWith('//')||/[\\#\x00-\x20\x7f-\uffff]/.test(f.path)||typeof f.origin!=='string'||f.origin!==expectedOrigin||!Array.isArray(f.headers)||f.headers.length>64||typeof f.body!=='string')return fail();
 const body=Buffer.from(f.body,'base64');if(body.length>maxBody||body.toString('base64')!==f.body||(['GET','HEAD'].includes(f.method)&&body.length))return fail();
 const headers={'accept-encoding':'identity','x-zoebuild-application-origin':f.origin};let size=0;
 for(const pair of f.headers){if(!Array.isArray(pair)||pair.length!==2)return fail();const [k,v]=pair;if(!requestHeaders.has(k)||Object.hasOwn(headers,k)||typeof v!=='string'||/[^\x20-\x7e]/.test(v)||(size+=k.length+v.length)>maxHeaders)return fail();headers[k]=v;}
 if(!['GET','HEAD','OPTIONS'].includes(f.method)&&headers.origin!==undefined&&headers.origin!==f.origin)return fail();
 if(!['GET','HEAD'].includes(f.method))headers['content-length']=String(body.length);
 busy=true;timer=setTimeout(fail,14000);
 const req=http.request({hostname:'127.0.0.1',port:5173,method:f.method,path:f.path,headers},res=>{
  if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity')return fail();
  let total=0,hs=0;const chunks=[],out=[];
  for(let i=0;i<res.rawHeaders.length;i+=2){const k=res.rawHeaders[i].toLowerCase(),v=res.rawHeaders[i+1];if(responseHeaders.has(k)){if((hs+=k.length+v.length)>maxHeaders)return fail();out.push([k,v])}}
  res.on('data',c=>{total+=c.length;if(total>maxResponse)return fail();chunks.push(c)});
  res.on('error',fail);res.on('aborted',fail);res.on('end',()=>{clearTimeout(timer);busy=false;idle();process.stdout.write(JSON.stringify([res.statusCode,res.headers['content-type']||'application/octet-stream',res.headers.location||'',Buffer.concat(chunks).toString('base64'),out])+'\n')});
 });req.on('error',fail);req.end(body);
});process.stdin.on('end',()=>process.exit(busy?2:0));process.stdin.on('error',fail);'''.replace('__REQUEST_HEADERS__',json.dumps(sorted(REQUEST_HEADERS))).replace('__RESPONSE_HEADERS__',json.dumps(sorted(RESPONSE_HEADERS)))
