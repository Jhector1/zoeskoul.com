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
REQUEST_HEADERS=frozenset(('accept','accept-language','content-type','cookie','authorization','origin','referer','if-match','if-none-match','if-modified-since','if-unmodified-since','x-csrf-token','x-xsrf-token','sec-fetch-site','sec-fetch-mode','sec-fetch-dest','access-control-request-method','access-control-request-headers','x-tsr-serverfn'))
RESPONSE_HEADERS=frozenset(('content-language','etag','last-modified','vary','www-authenticate','allow','access-control-allow-origin','access-control-allow-credentials','access-control-allow-methods','access-control-allow-headers','access-control-expose-headers','content-disposition','retry-after','set-cookie','x-tss-serialized','x-tss-raw'))
# TanStack Start RPC markers describe application serialization, not platform
# authorization. Preserve the literal protocol values in both HTTP relays.
RPC_MARKERS=frozenset(('x-tsr-serverfn','x-tss-serialized','x-tss-raw'))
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

def request_origin(host,public_domain=None,override=None):
    expected=application_origin(host,public_domain)
    if override is None:return expected
    need(public_domain is not None and isinstance(override,str) and re.fullmatch(r'https://'+LABEL+r'(?:\.'+LABEL+r')+',override))
    name=override[8:];need(not any(name==suffix or name.endswith('.'+suffix) for suffix in (public_domain,'zoeskoul.com','sites.zoebuild.test')))
    return override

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
        if k in RPC_MARKERS:need(v=='true')
        if k=='set-cookie':
            # Host-only cookies are required to prevent one project setting a sibling's session.
            attrs=[a.strip().lower() for a in v.split(';')[1:]]
            need('=' in v.split(';',1)[0] and not any(a.split('=',1)[0].strip()=='domain' for a in attrs))
            if secure:need('secure' in attrs)
        seen.add(k);size+=len(k)+len(v);need(size<=MAX_HEADERS);out.append([k,v])
    return out

def validate_request(frame,host,public_domain=None,public_origin=None):
    need(isinstance(host,str) and HOST.fullmatch(host));need(isinstance(frame,dict) and set(frame)=={'method','path','origin','headers','body'})
    need(isinstance(frame['method'],str) and frame['method'] in METHODS and path_ok(frame['path']) and frame['origin']==request_origin(host,public_domain,public_origin))
    headers=headers_ok(frame['headers'],REQUEST_HEADERS);body=decode_bytes(frame['body'],MAX_BODY)
    need(frame['method'] not in ('GET','HEAD') or not body)
    h=dict(headers)
    # Exact application origin; application still owns CSRF/auth enforcement.
    if frame['method'] not in ('GET','HEAD','OPTIONS') and 'origin' in h:need(h['origin']==frame['origin'])
    return frame

def from_http(method,path,host,headers,stream,public_domain=None,public_origin=None):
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
    origin=request_origin(host,public_domain,public_origin)
    return validate_request({'method':method,'path':path,'origin':origin,'headers':pairs,'body':base64.b64encode(body).decode()},host,public_domain,public_origin)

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

# Production streaming uses the existing application authority and header
# contract; only the byte transport changes. Preview/development frames stay
# unchanged. Limits are per request, not per buffered frame.
STREAM_CHUNK=64*1024
STREAM_BODY=64*1024*1024
STREAM_RESPONSE=128*1024*1024
STREAM_LINE=4*((STREAM_CHUNK+2)//3)+MAX_HEADERS*4+4096
STREAM_SECONDS=120
STREAM_IDLE=20
STREAM_REQUEST_HEADERS=REQUEST_HEADERS|{'range','if-range'}
STREAM_RESPONSE_HEADERS=RESPONSE_HEADERS|{'accept-ranges','content-range'}

class BodyLimit(ValueError):pass


def stream_request(method,path,host,headers,public_domain,public_origin=None):
    need(method in METHODS and path_ok(path) and public_domain is not None)
    need(not headers.get_all('Expect') and not headers.get_all('Upgrade') and not headers.get_all('Trailer') and headers.get_all('Content-Encoding',[]) in ([],['identity']))
    for value in headers.get_all('Connection',[]):
        need(all(v.strip().lower() in ('close','keep-alive') for v in value.split(',')))
    lengths=headers.get_all('Content-Length',[]);encoding=headers.get_all('Transfer-Encoding',[])
    need(len(lengths)<=1 and encoding in ([],['chunked']) and not(lengths and encoding))
    length=0
    if lengths:
        need(re.fullmatch(r'0|[1-9][0-9]{0,9}',lengths[0]));length=int(lengths[0])
        if length>STREAM_BODY:raise BodyLimit('APPLICATION_HTTP_BODY_LIMIT')
    elif encoding:length=None
    need(method not in ('GET','HEAD','OPTIONS') or length==0)
    pairs=[]
    for k in sorted(STREAM_REQUEST_HEADERS):
        values=headers.get_all(k,[]);need(len(values)<=1)
        if values:pairs.append([k,values[0]])
    headers_ok(pairs,STREAM_REQUEST_HEADERS)
    origin=request_origin(host,public_domain,public_origin);h=dict(pairs)
    if method not in ('GET','HEAD','OPTIONS') and 'origin' in h:need(h['origin']==origin)
    return {'method':method,'path':path,'origin':origin,'headers':pairs,'length':length}


def stream_body(stream,length,check):
    # Strict HTTP/1.1 chunk parsing: no extensions, trailers or ambiguous
    # framing. Bounded reads regardless of the declared chunk size.
    def exact(n):
        data=bytearray()
        while len(data)<n:
            check();part=(stream.read1 if hasattr(stream,'read1') else stream.read)(n-len(data));need(bool(part));data.extend(part)
        check();return bytes(data)
    total=0
    while True:
        if length is None:
            check();line=stream.readline(12);check();need(re.fullmatch(rb'[0-9A-Fa-f]{1,8}\r\n',line))
            left=int(line[:-2],16)
            if not left:need(exact(2)==b'\r\n');return
        else:left=length-total
        if total+left>STREAM_BODY:raise BodyLimit('APPLICATION_HTTP_BODY_LIMIT')
        while left:
            chunk=exact(min(STREAM_CHUNK,left));total+=len(chunk);left-=len(chunk);yield chunk
        if length is not None:return
        need(exact(2)==b'\r\n')


def stream_response(raw,public_domain):
    need(len(raw)<=STREAM_LINE);data=json.loads(raw,object_pairs_hook=unique_object)
    need(isinstance(data,list) and len(data)==4);status,mime,location,headers=data
    need(type(status) is int and 200<=status<=599 and value_ok(mime) and 0<len(mime)<=200)
    need(isinstance(location,str) and (not location or path_ok(location)))
    return status,mime,location,headers_ok(headers,STREAM_RESPONSE_HEADERS,True,secure=public_domain is not None)


# Fixed relay, one request per Docker exec. Backpressure flows through both
# pipes. A clean terminal record is mandatory; errors never become a clean
# end-of-body. The outer gateway owns grant validation and all public headers.
STREAM_RELAY_PROGRAM=r'''const http=require('node:http');
const {once}=require('node:events');
const expectedOrigin=process.argv[1], maxChunk=__CHUNK__, maxBody=__BODY__, maxResponse=__RESPONSE__, maxHeaders=16384;
const requestHeaders=new Set(__REQUEST__),responseHeaders=new Set(__REPLY__);
const timer=setTimeout(()=>process.exit(2),__SECONDS__*1000);
const fail=()=>process.exit(2);
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);process.stdout.on('error',fail);
async function write(value){if(!process.stdout.write(JSON.stringify(value)+'\n'))await once(process.stdout,'drain');}
(async()=>{
 async function* readLines(){let pending=Buffer.alloc(0);for await(const chunk of process.stdin){pending=Buffer.concat([pending,chunk]);let end;while((end=pending.indexOf(10))>=0){if(end>__LINE__)return fail();const line=pending.subarray(0,end).toString('utf8');pending=pending.subarray(end+1);yield line;}if(pending.length>__LINE__)return fail();}if(pending.length)return fail();}
 const lines=readLines()[Symbol.asyncIterator]();
 const first=await lines.next();if(first.done||first.value.length>65536)return fail();
 const f=JSON.parse(first.value);
 if(!f||Object.keys(f).sort().join(',')!=='headers,length,method,origin,path'||!['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(f.method)||typeof f.path!=='string'||f.path.length>2048||!f.path.startsWith('/')||f.path.startsWith('//')||/[\\#\x00-\x20\x7f-\uffff]/.test(f.path)||f.origin!==expectedOrigin||!Array.isArray(f.headers)||f.headers.length>64||!(f.length===null||Number.isSafeInteger(f.length)&&f.length>=0&&f.length<=maxBody))return fail();
 if(['GET','HEAD','OPTIONS'].includes(f.method)&&f.length!==0)return fail();
 const headers={'accept-encoding':'identity','x-zoebuild-application-origin':f.origin};let hs=0;
 for(const p of f.headers){if(!Array.isArray(p)||p.length!==2)return fail();const [k,v]=p;if(!requestHeaders.has(k)||Object.hasOwn(headers,k)||typeof v!=='string'||/[^\x20-\x7e]/.test(v)||(hs+=k.length+v.length)>maxHeaders)return fail();headers[k]=v;}
 if(!['GET','HEAD','OPTIONS'].includes(f.method)&&headers.origin!==undefined&&headers.origin!==f.origin)return fail();
 if(f.length!==null&&!['GET','HEAD','OPTIONS'].includes(f.method))headers['content-length']=String(f.length);
 const req=http.request({hostname:'127.0.0.1',port:5173,method:f.method,path:f.path,headers});
 const response=once(req,'response');req.on('error',fail);req.setTimeout(__IDLE__*1000,()=>req.destroy());
 let total=0;
 for(;;){const line=await lines.next();if(line.done||line.value.length>4*Math.ceil(maxChunk/3)+2)return fail();const v=JSON.parse(line.value);if(v===null)break;
 if(typeof v!=='string')return fail();const b=Buffer.from(v,'base64');if(!b.length||b.length>maxChunk||b.toString('base64')!==v||(total+=b.length)>maxBody||f.length!==null&&total>f.length)return fail();if(!req.write(b))await once(req,'drain');}
 if(f.length!==null&&total!==f.length)return fail();req.end();
 // Detect gateway disconnect even when the upstream response is idle.
 process.stdin.on('data',fail);process.stdin.on('end',fail);process.stdin.resume();
 const [res]=await response;if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity')return fail();
 const out=[];hs=0;for(let i=0;i<res.rawHeaders.length;i+=2){const k=res.rawHeaders[i].toLowerCase(),v=res.rawHeaders[i+1];if(responseHeaders.has(k)){if((hs+=k.length+v.length)>maxHeaders)return fail();out.push([k,v]);}}
 await write([res.statusCode,res.headers['content-type']||'application/octet-stream',res.headers.location||'',out]);
 total=0;for await(const b of res){if((total+=b.length)>maxResponse)return fail();for(let i=0;i<b.length;i+=maxChunk)await write(b.subarray(i,i+maxChunk).toString('base64'));}
 if(!res.complete)return fail();await write(null);clearTimeout(timer);process.stdin.removeListener('end',fail);process.stdin.destroy();
})().catch(fail);'''.replace('__LINE__',str(STREAM_LINE)).replace('__CHUNK__',str(STREAM_CHUNK)).replace('__BODY__',str(STREAM_BODY)).replace('__RESPONSE__',str(STREAM_RESPONSE)).replace('__SECONDS__',str(STREAM_SECONDS)).replace('__IDLE__',str(STREAM_IDLE)).replace('__REQUEST__',json.dumps(sorted(STREAM_REQUEST_HEADERS))).replace('__REPLY__',json.dumps(sorted(STREAM_RESPONSE_HEADERS)))

# Published WebSocket handshake; no arbitrary HTTP upgrade or extension
# negotiation. The relay transports only bytes on an already verified socket.
WS_SECONDS=600
WS_IDLE=60
WS_BYTES=64*1024*1024
WS_PROTOCOL=re.compile(r"[!#$%&'*+\-.^_`|~0-9A-Za-z]+\Z")
WS_REQUEST_HEADERS=(REQUEST_HEADERS-{'x-tsr-serverfn'})|{'sec-websocket-key','sec-websocket-version','sec-websocket-protocol'}
WS_REPLY_HEADERS=frozenset(('sec-websocket-accept','sec-websocket-protocol','set-cookie'))


def websocket_request(method,path,host,headers,public_domain,public_origin=None):
    need(method=='GET' and path_ok(path) and public_domain is not None)
    need(headers.get_all('Upgrade',[]) and [v.lower() for v in headers.get_all('Upgrade',[])]==['websocket'])
    need(len(headers.get_all('Connection',[]))==1)
    connection=[v.strip().lower() for v in headers['Connection'].split(',')]
    need('upgrade' in connection and len(connection)==len(set(connection)) and set(connection)<={'upgrade','keep-alive'})
    need(headers.get_all('Content-Length',[]) in ([],['0']) and not any(headers.get_all(k) for k in ('Transfer-Encoding','Expect','Trailer','Content-Encoding')))
    pairs=[]
    for k in sorted(WS_REQUEST_HEADERS):
        values=headers.get_all(k,[]);need(len(values)<=1)
        if values:pairs.append([k,values[0]])
    headers_ok(pairs,WS_REQUEST_HEADERS);h=dict(pairs);origin=request_origin(host,public_domain,public_origin)
    need(h.get('sec-websocket-version')=='13' and len(decode_bytes(h.get('sec-websocket-key'),16))==16)
    need('origin' not in h or h['origin']==origin)
    if 'sec-websocket-protocol' in h:
        protocols=[v.strip() for v in h['sec-websocket-protocol'].split(',')]
        need(len(protocols)<=16 and len(set(protocols))==len(protocols) and all(WS_PROTOCOL.fullmatch(v) for v in protocols))
    # Client compression offers are intentionally not forwarded; servers must
    # not select any extension. Plain WebSocket remains standards-compatible.
    return {'path':path,'origin':origin,'headers':pairs}


def websocket_response(raw,frame):
    import hashlib
    need(len(raw)<=STREAM_LINE);data=json.loads(raw,object_pairs_hook=unique_object)
    need(isinstance(data,list) and len(data)==2 and type(data[0]) is int)
    status,headers=data
    if status!=101:
        need(400<=status<=599 and headers==[]);return status,[]
    out=headers_ok(headers,WS_REPLY_HEADERS,True,secure=True);h=dict(out);request=dict(frame['headers'])
    accept=base64.b64encode(hashlib.sha1((request['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode('ascii')).digest()).decode('ascii')
    need(h.get('sec-websocket-accept')==accept)
    if 'sec-websocket-protocol' in h:
        need(h['sec-websocket-protocol'] in [v.strip() for v in request.get('sec-websocket-protocol','').split(',') if v.strip()])
    return status,out


WS_RELAY_PROGRAM=r'''const http=require('node:http');
const expectedOrigin=process.argv[1], allowed=new Set(__REQUEST__), reply=new Set(__REPLY__);
const fail=()=>process.exit(2);const timer=setTimeout(fail,__SECONDS__*1000);
process.on('uncaughtException',fail);process.on('unhandledRejection',fail);process.stdout.on('error',fail);process.stdin.on('error',fail);
let pending=Buffer.alloc(0);
function read(chunk){pending=Buffer.concat([pending,chunk]);if(pending.length>65536)return fail();const end=pending.indexOf(10);if(end<0)return;if(end!==pending.length-1)return fail();
 process.stdin.pause();process.stdin.removeListener('data',read);
 const f=JSON.parse(pending.subarray(0,end));pending=Buffer.alloc(0);
 if(!f||Object.keys(f).sort().join(',')!=='headers,origin,path'||f.origin!==expectedOrigin||typeof f.path!=='string'||f.path.length>2048||!f.path.startsWith('/')||f.path.startsWith('//')||/[\\#\x00-\x20\x7f-\uffff]/.test(f.path)||!Array.isArray(f.headers)||f.headers.length>64)return fail();
 const headers={'connection':'Upgrade','upgrade':'websocket','x-zoebuild-application-origin':f.origin};let size=0;
 for(const p of f.headers){if(!Array.isArray(p)||p.length!==2)return fail();const [k,v]=p;if(!allowed.has(k)||Object.hasOwn(headers,k)||typeof v!=='string'||/[^\x20-\x7e]/.test(v)||(size+=k.length+v.length)>16384)return fail();headers[k]=v;}
 if(headers.origin!==undefined&&headers.origin!==f.origin||headers['sec-websocket-version']!=='13')return fail();
 const req=http.request({hostname:'127.0.0.1',port:5173,path:f.path,method:'GET',headers});
 req.setTimeout(10000,()=>req.destroy());req.on('error',fail);
 req.on('response',res=>{const status=res.statusCode>=400&&res.statusCode<=599?res.statusCode:502;res.destroy();process.stdout.write(JSON.stringify([status,[]])+'\n',()=>process.exit(0));});
 req.on('upgrade',(res,socket,head)=>{
   socket.pause();socket.setTimeout(0);socket.on('error',fail);
   if(res.statusCode!==101||res.headers.upgrade?.toLowerCase()!=='websocket'||res.headers.connection?.toLowerCase()!=='upgrade'||res.headers['sec-websocket-extensions']!==undefined)return fail();
   const out=[];size=0;for(let i=0;i<res.rawHeaders.length;i+=2){const k=res.rawHeaders[i].toLowerCase(),v=res.rawHeaders[i+1];if(reply.has(k)){if((size+=k.length+v.length)>16384)return fail();out.push([k,v]);}}
   process.stdout.write(JSON.stringify([101,out])+'\n',()=>{
      if(head.length)process.stdout.write(head);socket.pipe(process.stdout,{end:false});process.stdin.pipe(socket);socket.resume();
   });
   socket.on('end',()=>{clearTimeout(timer);process.stdin.destroy();process.stdout.end();});
   socket.on('close',()=>{clearTimeout(timer);process.stdin.destroy();if(!process.stdout.writableEnded)process.stdout.end();});
 });req.end();
}
process.stdin.on('data',read);process.stdin.on('end',()=>process.exit(0));'''.replace('__REQUEST__',json.dumps(sorted(WS_REQUEST_HEADERS))).replace('__REPLY__',json.dumps(sorted(WS_REPLY_HEADERS))).replace('__SECONDS__',str(WS_SECONDS))
