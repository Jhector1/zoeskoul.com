import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import http from 'node:http';
import {test,before,after} from 'node:test';
import {previewFetch,sharedFetch} from './preview-worker.mjs';
import {previewCanaryFetch,PREVIEW_PROBE_PATH} from './preview-transport-canary.mjs';
import {createSignerHandler} from '../ingress-signer/signer-core.mjs';
import {EDGE_AUTH,EDGE_HOST,EDGE_IP,MAX_BODY} from '../ingress-signer/preview-edge-contract.mjs';
const secret='a'.repeat(64), signing='s'.repeat(64), old='e'.repeat(64);
const domain='preview.example.test', originHost='preview-origin.example.net';
const env={PREVIEW_DOMAIN:domain,PREVIEW_ORIGIN_HOST:originHost,PREVIEW_EDGE_SECRET:secret};
function label(id){let n=0,bits=0,s='';for(const v of Buffer.from(id)){n=(n<<8)|v;bits+=8;while(bits>=5){s+='abcdefghijklmnopqrstuvwxyz234567'[(n>>>(bits-5))&31];bits-=5;}n&=(1<<bits)-1;}if(bits)s+='abcdefghijklmnopqrstuvwxyz234567'[(n<<(5-bits))&31];return 'p-'+s+'-'+createHash('sha256').update(id).digest('hex').slice(0,10);}
const host=label('project_1')+'.'+domain, other=label('project_2')+'.'+domain;
const input=(path='/',options={},hostname=host)=>new Request('https://'+hostname+path,{...options,headers:{'cf-connecting-ip':'203.0.113.15',...options.headers}});
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve(s.address().port)));
const close=s=>new Promise(resolve=>s.close(resolve));
let upstream,signer,port,last,seen=0;
before(async()=>{
 upstream=http.createServer(async(req,res)=>{seen++;const chunks=[];for await(const c of req)chunks.push(c);last={host:req.headers.host,headers:req.headers,path:req.url,method:req.method,body:Buffer.concat(chunks).toString()};
   if(req.url==='/redirect'){res.writeHead(303,{'location':'/','set-cookie':['__Host-zoebuild-preview-session=fixture; Secure; HttpOnly; Path=/','app=ok; Secure; Path=/'],'x-zoebuild-cloudflare-preview-auth':'discard','cache-control':'public, max-age=3600'});res.end();return;}
   res.writeHead(200,{'content-type':'text/plain','cache-control':'public, max-age=3600'});res.end('preview');});
 const upstreamPort=await listen(upstream);
 signer=http.createServer(createSignerHandler({edgeSecret:old,signingKey:signing,upstreamHost:'127.0.0.1',upstreamPort,cloudflarePreview:{domain,originHost,secret},now:()=>1000000}));port=await listen(signer);
});
after(async()=>{await close(signer);await close(upstream);});
function direct(path,headers={},method='GET',body){return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port,path,method,headers:{host:originHost,...headers}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));});req.on('error',reject);req.end(body);});}
async function through(url,init){const u=new URL(url);assert.equal(u.origin,'https://'+originHost);assert.equal(init.redirect,'manual');assert.equal(init.cache,'no-store');const raw=await direct(u.pathname+u.search,Object.fromEntries(init.headers),init.method,init.body);const headers=new Headers();for(const [name,value] of Object.entries(raw.headers)){if(Array.isArray(value))for(const v of value)headers.append(name,v);else headers.set(name,value);}
 return new Response([204,304].includes(raw.status)?null:raw.body,{status:raw.status,headers});}
test('authenticates one shared transport and preserves distinct canonical project host, method and exact query',async()=>{
 for(const h of [host,other]){const res=await previewFetch(input('/src/main.tsx?url&import',{headers:{'cookie':'app=1','x-zoebuild-native-preview-project':'forged','x-forwarded-host':'bad.example','x-actor-key':'forged','x-zoebuild-edge-auth':old,'x-zoebuild-cloudflare-preview-host':'bad.example'}},h),env,through);
 assert.equal(res.status,200);assert.equal(await res.text(),'preview');assert.equal(last.host,h);assert.equal(last.path,'/src/main.tsx?url&import');assert.equal(last.headers['x-forwarded-host'],h);assert.equal(last.headers['x-forwarded-proto'],'https');assert.equal(last.headers.cookie,'app=1');assert.equal(last.headers['x-zoebuild-native-preview-project'],undefined);assert.equal(last.headers['x-actor-key'],undefined);assert.equal(last.headers[EDGE_AUTH],undefined);assert.equal(last.headers[EDGE_IP],undefined);assert.equal(last.headers[EDGE_HOST],undefined);assert.equal(last.headers['x-zoebuild-buyer-ip-signature'],createHmac('sha256',signing).update('v1\nGET\n/src/main.tsx\n1000\n203.0.113.15').digest('hex'));assert.equal(res.headers.get('cache-control'),'private, no-store');}
});
test('preserves admission body, origin, redirect and multiple Set-Cookie without following the redirect',async()=>{
 const res=await previewFetch(input('/redirect',{method:'POST',body:'challenge=fixture',headers:{'content-type':'application/x-www-form-urlencoded','origin':'https://build.zoeskoul.com'}}),env,through);
 assert.equal(last.body,'challenge=fixture');assert.equal(last.method,'POST');assert.equal(last.headers.origin,'https://build.zoeskoul.com');assert.equal(res.status,303);assert.equal(res.headers.get('location'),'/');assert.equal(res.headers.getSetCookie().length,2);assert.equal(res.headers.get(EDGE_AUTH),null);assert.equal(res.headers.get('cache-control'),'private, no-store');
});
test('rejects editor, unknown suffix, nested host, invalid checksum, mismatched Host and non-HTTPS before fetch',async()=>{
 const before=seen;for(const h of ['build.zoeskoul.com','evil.test','x.'+host,host.replace(/-[a-f0-9]{10}\./,'-0000000000.'),domain])assert.equal((await previewFetch(input('/',{},h),env,through)).status,421);
 assert.equal((await previewFetch(input('/',{headers:{host:other}}),env,through)).status,421);assert.equal((await previewFetch(new Request('http://'+host),env,through)).status,421);assert.equal(seen,before);
});
test('requires fixed distinct origin and dedicated secret; origin cannot be a preview hostname',async()=>{
 for(const bad of [{PREVIEW_EDGE_SECRET:''},{PREVIEW_ORIGIN_HOST:host},{PREVIEW_ORIGIN_HOST:domain},{PREVIEW_ORIGIN_HOST:'https://'+originHost},{PREVIEW_ORIGIN_HOST:'127.0.0.1'}])assert.equal((await previewFetch(input(),{...env,...bad},through)).status,503);
 assert.throws(()=>createSignerHandler({edgeSecret:old,signingKey:signing,upstreamHost:'zoebuild',cloudflarePreview:{domain,originHost,secret:old}}));
});
test('direct origin rejects absent, forged, mixed, duplicate credentials and non-preview hosts',async()=>{
 const trusted={[EDGE_AUTH]:secret,[EDGE_HOST]:host,[EDGE_IP]:'203.0.113.15'};const before=seen;
 for(const h of [{},{'x-zoebuild-edge-auth':old,'x-zoebuild-edge-ip':'203.0.113.15'},{...trusted,[EDGE_AUTH]:'b'.repeat(64)},{...trusted,[EDGE_AUTH]:[secret,secret]},{...trusted,[EDGE_HOST]:'build.zoeskoul.com'},{...trusted,[EDGE_IP]:'bad'},{...trusted,host:'build.zoeskoul.com'},{...trusted,[EDGE_HOST]:host.replace(/-[a-f0-9]{10}\./,'-0000000000.')}])assert.equal((await direct('/',h)).status,403);
 assert.equal((await direct('/_zoebuild_internal/health',trusted)).status,403);assert.equal(seen,before);
});
test('preserves existing editor ingress, and cloudflare header cannot be used there',async()=>{
 const headers={host:'build.zoeskoul.com','x-zoebuild-edge-auth':old,'x-zoebuild-edge-ip':'203.0.113.15'};assert.equal((await direct('/editor',headers)).status,200);assert.equal(last.host,'build.zoeskoul.com');
 assert.equal((await direct('/editor',{...headers,[EDGE_HOST]:host})).status,403);
});
test('bounds mutation body before origin dispatch and rejects upgrade and missing edge IP',async()=>{
 const before=seen;assert.equal((await previewFetch(input('/submit',{method:'POST',body:'x'.repeat(MAX_BODY+1)}),env,through)).status,413);
 assert.equal((await previewFetch(input('/submit',{method:'POST',body:'small',headers:{'content-length':String(MAX_BODY+1)}}),env,through)).status,413);
 assert.equal((await previewFetch(input('/',{headers:{upgrade:'websocket'}}),env,through)).status,400);
 assert.equal((await previewFetch(new Request('https://'+host),env,through)).status,403);assert.equal(seen,before);
});
test('does not retry or leak upstream exception or credentials',async()=>{
 let count=0;const response=await previewFetch(input('/mutate',{method:'POST',body:'a'}),env,async()=>{count++;throw Error(secret);});assert.equal(count,1);assert.equal(response.status,502);assert.ok(!(await response.text()).includes(secret));
});

const publicationKey='b'.repeat(64);
const sharedEnv={...env,PUBLISHED_ROUTING_MODE:'authenticated-origin-v1',PUBLICATION_EDGE_SECRET:publicationKey,PUBLISH_ORIGIN_HOST:'publish-origin.'+domain,PREVIEW_ROUTING_MODE:'existing'};
function assertPublication(url,opts,hostname,target,upgrade=false){
 assert.equal(url,'https://'+sharedEnv.PUBLISH_ORIGIN_HOST+target);assert.equal(opts.cf.resolveOverride,undefined);assert.equal(opts.cache,'no-store');assert.equal(opts.cf.cacheTtl,undefined);assert.equal(opts.cf.cacheEverything,false);
 assert.equal(opts.headers.get('host'),null);assert.equal(opts.headers.get('x-zoebuild-publication-host'),hostname);
 const stamp=opts.headers.get('x-zoebuild-publication-timestamp');assert.match(stamp,/^[0-9]{10}$/);
 const expected=createHmac('sha256',publicationKey).update(['publication-origin-v1',sharedEnv.PUBLISH_ORIGIN_HOST,hostname,opts.method,target,stamp,upgrade?'websocket':'-'].join('\n')).digest('hex');
 assert.equal(opts.headers.get('x-zoebuild-publication-proof'),expected);
}
test('shared published candidate preserves the original public host and application authorization',async()=>{
 const hostname='customer.'+domain;let calls=0;
 const response=await sharedFetch(input('/api?q=a%2Fb',{method:'POST',body:'hello',headers:{authorization:'Bearer app-token',cookie:'sid=app','x-zoebuild-cloudflare-preview-auth':'forged','x-forwarded-host':'other.example','x-zoebuild-publication-host':'forged.example','x-zoebuild-publication-proof':'forged'}},hostname),sharedEnv,async(url,opts)=>{
  calls++;assertPublication(url,opts,hostname,'/api?q=a%2Fb');assert.equal(opts.redirect,'manual');assert.equal(opts.headers.get('authorization'),'Bearer app-token');assert.equal(opts.headers.get('cookie'),'sid=app');assert.equal(opts.headers.get('x-forwarded-host'),null);assert.equal(opts.headers.get('x-zoebuild-cloudflare-preview-auth'),null);assert.equal(Buffer.from(opts.body).toString(),'hello');return new Response('ok',{headers:{'x-zoebuild-private':'hidden'}});
 });assert.equal(calls,1);assert.equal(await response.text(),'ok');assert.equal(response.headers.get('x-zoebuild-private'),null);assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('shared candidate preserves the existing preview upgrade request without changing its origin',async()=>{
 const request=input('/hmr',{headers:{upgrade:'websocket'}},host);let seen=0;
 const response=await sharedFetch(request,sharedEnv,async(r,opts)=>{seen++;assert.equal(r,request);assert.equal(r.headers.get('upgrade'),'websocket');assert.equal(opts.redirect,'manual');return new Response('fixture');});assert.equal(seen,1);assert.equal(await response.text(),'fixture');
});
test('shared candidate denies reserved, invalid preview, nested and cross-zone hostnames before fetch',async()=>{
 for(const hostname of ['publish-origin.'+domain,'connect.'+domain,'p-invalid.'+domain,'a.b.'+domain,'customer.example.net'])assert.equal((await sharedFetch(input('/',{},hostname),sharedEnv,()=>{throw Error('unexpected');})).status,421);
 assert.equal((await sharedFetch(input('/',{},'customer.'+domain),{...sharedEnv,PUBLISH_ORIGIN_HOST:'outside.example.net'},()=>{throw Error('unexpected');})).status,503);
});
test('custom hostname routing is fail-closed and requires the explicit Cloudflare SaaS mode',async()=>{
 const hostname='www.customer.example';let calls=0;
 assert.equal((await sharedFetch(input('/',{},hostname),sharedEnv,()=>{calls++;throw Error('unexpected');})).status,421);
 const enabled={...sharedEnv,CUSTOM_HOSTNAME_MODE:'cloudflare-saas-v1'};
 const response=await sharedFetch(input('/account?tab=1',{},hostname),enabled,async(url,opts)=>{calls++;assertPublication(url,opts,hostname,'/account?tab=1');return new Response('custom');});
 assert.equal(response.status,200);assert.equal(await response.text(),'custom');assert.equal(calls,1);
 for(const invalid of ['customer.zoebuild.site','customer.zoeskoul.com','customer.zoebuild.test','xn--bcher-kva.example','a..example'])assert.equal((await sharedFetch(input('/',{},invalid),enabled,()=>{throw Error('unexpected');})).status,421);
});
test('published streaming mode forwards chunks above legacy cap without buffering, preserving existing preview policy',async()=>{
 const hostname='customer.'+domain, streaming={...sharedEnv,PUBLISHED_HTTP_MODE:'streaming-v1'};let produced=0;
 const src=new ReadableStream({pull(c){if(produced===24){c.close();return;}produced++;c.enqueue(new Uint8Array(65536));}});
 const request=input('/upload',{method:'POST',body:src,duplex:'half',headers:{'content-type':'application/octet-stream'}},hostname);
 const result=await sharedFetch(request,streaming,async(url,opts)=>{
  assertPublication(url,opts,hostname,'/upload');assert.ok(produced<24);assert.ok(opts.body instanceof ReadableStream);let size=0;for await(const part of opts.body)size+=part.byteLength;assert.equal(size,24*65536);return new Response('ok');
 });assert.equal(await result.text(),'ok');
 let dispatched=false;const tooLarge=input('/upload',{method:'POST',body:'x',headers:{'content-length':String(64*1024*1024+1)}},hostname);
 assert.equal((await sharedFetch(tooLarge,streaming,()=>{dispatched=true;})).status,413);assert.equal(dispatched,false);
 assert.equal((await sharedFetch(input('/',{},hostname),{...streaming,PUBLISHED_HTTP_MODE:'unknown'},()=>{dispatched=true;})).status,503);
 assert.equal(dispatched,false);
});
test('opt-in publication websocket preserves public host and safe handshake; rejects disabled and cross-origin',async()=>{
 const hostname='customer.'+domain, enabled={...sharedEnv,PUBLISHED_WEBSOCKET_MODE:'bounded-v1'}, socket={fixture:true};let calls=0;
 const request=input('/ws',{headers:{upgrade:'websocket',origin:'https://'+hostname,'sec-websocket-protocol':'chat','sec-websocket-key':'client-key','sec-websocket-extensions':'permessage-deflate',authorization:'Bearer app','x-zoebuild-private':'forged'}},hostname);
 const fetcher=async(url,opts)=>{calls++;assertPublication(url,opts,hostname,'/ws',true);assert.equal(opts.headers.get('upgrade'),'websocket');assert.equal(opts.headers.get('sec-websocket-protocol'),'chat');assert.equal(opts.headers.get('sec-websocket-key'),null);assert.equal(opts.headers.get('sec-websocket-extensions'),null);assert.equal(opts.headers.get('authorization'),'Bearer app');assert.equal(opts.headers.get('x-zoebuild-private'),null);return {status:101,headers:new Headers({'sec-websocket-protocol':'chat','x-zoebuild-private':'hidden'}),webSocket:socket};};
 assert.equal((await sharedFetch(request,sharedEnv,fetcher)).status,400);assert.equal(calls,0);
 const result=await sharedFetch(request,enabled,fetcher,(headers,webSocket)=>({headers,webSocket,status:101}));assert.equal(result.status,101);assert.equal(result.webSocket,socket);assert.equal(result.headers.get('x-zoebuild-private'),null);assert.equal(calls,1);
 assert.equal((await sharedFetch(input('/ws',{headers:{upgrade:'websocket',origin:'https://other.'+domain}},hostname),enabled,fetcher)).status,400);assert.equal(calls,1);
});

test('publication fixed origin requires a distinct key and rejects the retired DNS override mode',async()=>{
 let calls=0;const req=input('/',{},'customer.'+domain);const fetcher=()=>{calls++;throw Error('unexpected');};
 for(const patch of [{PUBLICATION_EDGE_SECRET:undefined},{PUBLICATION_EDGE_SECRET:secret},{PUBLICATION_EDGE_SECRET:'bad'},{PUBLISHED_ROUTING_MODE:'same-zone-dns-override'},{PUBLISH_ORIGIN_HOST:'other.'+domain}])assert.equal((await sharedFetch(req,{...sharedEnv,...patch},fetcher)).status,503);
 assert.equal(calls,0);
});
test('exact canary mode signs only a credential-free fixed probe and cannot reach customers or preview',async()=>{
 const cfg={...sharedEnv,PUBLISHED_ROUTING_MODE:'authenticated-origin-canary-v1'},h='zb-origin-check-publication.'+domain,path='/_zoebuild_origin_probe/v1?nonce='+'a'.repeat(32);let calls=0;
 const fetcher=(url,opts)=>{calls++;assertPublication(url,opts,h,path);assert.equal(opts.headers.get('authorization'),null);assert.equal(opts.headers.get('cookie'),null);return new Response(null,{status:204});};
 assert.equal((await sharedFetch(input(path,{},h),cfg,fetcher)).status,204);
 for(const req of [input('/',{},h),input(path,{},'customer.'+domain),input(path,{},host),input(path,{headers:{cookie:'sid=x'}},h),input(path,{headers:{authorization:'Bearer app'}},h),input(path,{method:'POST',body:'x'},h)])assert.equal((await sharedFetch(req,cfg,fetcher)).status,421);
 assert.equal((await sharedFetch(input(path,{},h),sharedEnv,fetcher)).status,204);assert.equal(calls,2);
});

test('publication canary obeys Cloudflare no-store TTL contract and reports safe failure stage',async()=>{
 const cfg={...sharedEnv,PUBLISHED_ROUTING_MODE:'authenticated-origin-canary-v1'},h='zb-origin-check-publication.'+domain,path='/_zoebuild_origin_probe/v1?nonce='+'b'.repeat(32);
 const runtimeFetch=async(url,opts)=>{
   if(opts.cache==='no-store'&&opts.cf?.cacheTtl!==undefined&&opts.cf.cacheTtl!==-1)throw new TypeError('incompatible TTL');
   assertPublication(url,opts,h,path);return new Response(null,{status:204});
 };
 assert.equal((await sharedFetch(input(path,{},h),cfg,runtimeFetch)).status,204);
 const failed=await sharedFetch(input(path,{},h),cfg,async()=>{throw Error(publicationKey);});
 assert.equal(failed.status,502);assert.equal(failed.headers.get('x-zoebuild-canary-stage'),'fetch');assert.equal(await failed.text(),'Preview transport unavailable.');
 const nonCanary=await sharedFetch(input('/',{},'customer.'+domain),sharedEnv,async()=>{throw Error(publicationKey);});
 assert.equal(nonCanary.headers.get('x-zoebuild-canary-stage'),null);
});


test('exact customer promotion preserves canary and denies every other hostname before upstream dispatch',async()=>{
 const customer='customer.'+domain,canary='zb-origin-check-publication.'+domain,path='/_zoebuild_origin_probe/v1?nonce='+'a'.repeat(32);
 const cfg={...sharedEnv,PUBLISHED_ROUTING_MODE:'authenticated-origin-exact-v1',PUBLICATION_EXACT_HOST:customer,CUSTOM_HOSTNAME_MODE:'disabled'};
 let calls=0;
 const upstream=(url,opts)=>{calls++;const target=opts.headers.get('x-zoebuild-publication-host');assertPublication(url,opts,target,target===canary?path:'/');return new Response(null,{status:target===canary?204:404});};
 assert.equal((await sharedFetch(input(path,{},canary),cfg,upstream)).status,204);
 assert.equal((await sharedFetch(input('/',{},customer),cfg,upstream)).status,404);
 for(const req of [input('/',{},'other.'+domain),input('/',{},host),input('/',{},'customer.example.com'),input('/',{},canary),input(path,{headers:{cookie:'app=x'}},canary)])assert.equal((await sharedFetch(req,cfg,upstream)).status,421);
 for(const bad of [{PUBLICATION_EXACT_HOST:host},{PUBLICATION_EXACT_HOST:'connect.'+domain},{PUBLICATION_EXACT_HOST:'evil.example.com'},{PUBLICATION_EXACT_HOST:undefined},{CUSTOM_HOSTNAME_MODE:'cloudflare-saas-v1'},{PREVIEW_ROUTING_MODE:'authenticated'}])assert.equal((await sharedFetch(input('/',{},customer),{...cfg,...bad},upstream)).status,503);
 assert.equal(calls,2);
});

// The provider route keeps first-party ingress unchanged; the Worker itself
// still denies reserved/foreign platform names if a route is misconfigured.
test('general SaaS mode retains only the strict authenticated canary and denies platform roots',async()=>{
 const cfg={...sharedEnv,CUSTOM_HOSTNAME_MODE:'cloudflare-saas-v1'},h='zb-origin-check-publication.'+domain,path='/_zoebuild_origin_probe/v1?nonce='+'c'.repeat(32);let calls=0;
 const upstream=(url,opts)=>{calls++;assertPublication(url,opts,h,path);return new Response(null,{status:204});};
 assert.equal((await sharedFetch(input(path,{},h),cfg,upstream)).status,204);
 for(const req of [input('/',{},h),input(path,{headers:{cookie:'app=x'}},h),input(path,{headers:{authorization:'Bearer app'}},h),input(path,{headers:{expect:'100-continue'}},h),input(path,{method:'HEAD'},h),input(path+'&x=1',{},h),input('/',{},domain),input('/',{},'zoebuild.site'),input('/',{},'zoeskoul.com'),input('/',{},'zoebuild.test'),input('/',{},'foo.zoeskoul.com'),input('/',{},'connect.'+domain),input('/',{},'publish-origin.'+domain)])assert.equal((await sharedFetch(req,cfg,upstream)).status,421);
 assert.equal(calls,1);
});

test('preview-only worker admits a configurable namespace without touching publication hosts',async()=>{
 for(const suffix of ['preview.zoebuild.site','zoebuild.dev']){
  const candidate={...env,PREVIEW_DOMAIN:suffix,PUBLISHED_ROUTING_MODE:'disabled',
   CUSTOM_HOSTNAME_MODE:'disabled',PREVIEW_ROUTING_MODE:'authenticated'};
  const intended=label('project_1')+'.'+suffix;
  let calls=0;
  const fetcher=async(url,opts)=>{
   calls++;assert.equal(url,'https://'+originHost+'/');assert.equal(opts.headers.get(EDGE_HOST),intended);
   return new Response('preview');
  };
  assert.equal((await sharedFetch(input('/',{},intended),candidate,fetcher)).status,200);
  for(const hostname of ['new-project.zoebuild.site','my.ziledigital.com','build.zoeskoul.com',
   'preview.zoebuild.site',label('project_1')+'.zoebuild.site',label('project_1')+'.other.'+suffix])
   assert.equal((await sharedFetch(input('/',{},hostname),candidate,fetcher)).status,421);
  assert.equal(calls,1);
 }
});

test('transport-only probe verifies exact public host without dispatching to the application',async()=>{
 const nonce='a'.repeat(32),target=PREVIEW_PROBE_PATH+'?nonce='+nonce,before=seen;
 const candidate={...env,PREVIEW_EXACT_HOST:host,PREVIEW_ROUTING_MODE:'transport-canary-v1'};
 const valid=await previewCanaryFetch(input(target),candidate,through);
 assert.equal(valid.status,200);
 assert.equal(await valid.text(),createHmac('sha256',secret).update(['preview-transport-v1',originHost,host,nonce].join('\n')).digest('hex'));
 assert.equal(valid.headers.get('cache-control'),'private, no-store');
 const another=await previewCanaryFetch(input(target,{},other),{...candidate,PREVIEW_EXACT_HOST:other},through);
 assert.notEqual(await another.text(),createHmac('sha256',secret).update(['preview-transport-v1',originHost,host,nonce].join('\n')).digest('hex'));
 assert.equal((await direct(target)).status,403);
 assert.equal((await direct(target,{host:'editor.example.net','x-zoebuild-edge-auth':old,'x-zoebuild-edge-ip':'203.0.113.15'})).status,404);
 assert.equal((await previewCanaryFetch(input(target,{headers:{cookie:'session=bad'}}),candidate,through)).status,400);
 assert.equal((await previewCanaryFetch(input(PREVIEW_PROBE_PATH+'?nonce=bad'),candidate,through)).status,400);
 assert.equal(seen,before);
});
test('transport-only mode requires an exact host and does not forward application requests',async()=>{
 const candidate={...env,PREVIEW_ROUTING_MODE:'transport-canary-v1',PREVIEW_EXACT_HOST:host};
 let calls=0;const unexpected=()=>{calls++;throw Error('unexpected');};
 assert.equal((await previewCanaryFetch(input('/'),candidate,unexpected)).status,421);
 assert.equal((await previewCanaryFetch(input(PREVIEW_PROBE_PATH+'?nonce='+'a'.repeat(32),{},other),candidate,unexpected)).status,421);
 assert.equal((await previewCanaryFetch(input('/'),{...candidate,PREVIEW_EXACT_HOST:undefined},unexpected)).status,503);
 assert.equal(calls,0);
 assert.equal((await previewCanaryFetch(input(PREVIEW_PROBE_PATH+'?nonce='+'a'.repeat(32)),candidate,through)).status,200);
});

test('Pages per-host credentials cannot authenticate a sibling project and aliases cannot reach the signer',async()=>{
 const {pagesPreviewFetch}=await import('./pages-preview-proxy.mjs');
 const a=label('project_1')+'.pages.dev',b=label('project_2')+'.pages.dev';
 const key=h=>createHmac('sha256',secret).update('pages-preview-edge-v1\n'+h).digest('hex');
 let calls=0;const backend=http.createServer((_req,res)=>{calls++;res.end('application');});
 const appPort=await listen(backend);
 const transport=http.createServer(createSignerHandler({edgeSecret:old,signingKey:signing,upstreamHost:'127.0.0.1',upstreamPort:appPort,cloudflarePreview:{domain:'pages.dev',originHost,secret}}));
 const transportPort=await listen(transport);
 const forward=async(url,opts)=>{
  const u=new URL(url);assert.equal(u.hostname,originHost);
  return new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:transportPort,path:u.pathname+u.search,headers:{...Object.fromEntries(opts.headers),host:originHost}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));});req.on('error',reject);req.end();});
 };
 try{
  const cfg={host:a,originHost,mode:'application'};
  assert.equal((await pagesPreviewFetch(input('/',{},a),{PREVIEW_EDGE_SECRET:key(a)},cfg,forward)).status,200);
  assert.equal((await pagesPreviewFetch(input('/',{},b),{PREVIEW_EDGE_SECRET:key(a)}, {...cfg,host:b},forward)).status,403);
  assert.equal((await pagesPreviewFetch(input('/',{},a),{PREVIEW_EDGE_SECRET:secret},cfg,forward)).status,403);
  assert.equal((await pagesPreviewFetch(input('/',{},'branch.'+a),{PREVIEW_EDGE_SECRET:key(a)},cfg,forward)).status,421);
  assert.equal((await pagesPreviewFetch(input('/',{},a),{PREVIEW_EDGE_SECRET:key(a)},{...cfg,mode:'canary'},forward)).status,421);
  const nonce='a'.repeat(32);
  const proof=await pagesPreviewFetch(input(PREVIEW_PROBE_PATH+'?nonce='+nonce,{},a),{PREVIEW_EDGE_SECRET:key(a)},{...cfg,mode:'canary'},forward);
  assert.equal(proof.status,200);
  assert.equal(await proof.text(),createHmac('sha256',key(a)).update(['preview-transport-v1',originHost,a,nonce].join('\n')).digest('hex'));
  assert.equal(calls,1);
 }finally{await close(transport);await close(backend);}
});

test('edge and signer preserve the original media search without adding an empty query', async()=>{
  for(const search of ['', '?q=', '?q', '?q=&import']){
    const target='/media/5027c8f5cc2dca5d4492fa03.woff2'+search;
    const res=await previewFetch(input(target,{headers:{'x-zoebuild-original-target':'/forged'}}),env,through);
    assert.equal(res.status,200);
    assert.equal(last.path,target);
    assert.equal(last.headers['x-zoebuild-original-target'],target);
  }
});
