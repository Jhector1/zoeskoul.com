import {EDGE_AUTH,EDGE_HOST,EDGE_IP,MAX_BODY,METHODS,allowedTarget,validDomain,previewHostIdentity,strippedPreviewHeader,validatePreviewEdgeConfig} from '../ingress-signer/preview-edge-contract.mjs';

const error=(status,stage)=>new Response('Preview transport unavailable.',{status,headers:{'cache-control':'private, no-store','content-type':'text/plain; charset=utf-8',...(stage?{'x-zoebuild-canary-stage':stage}:{})}});
async function validIdentity(host,domain) {
  const identity=previewHostIdentity(host,domain);if(!identity)return false;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity.id)));
  return Array.from(hash.slice(0,5),x=>x.toString(16).padStart(2,'0')).join('')===identity.checksum;
}
async function boundedBody(request,limit=MAX_BODY) {
  const length=request.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>limit))throw Error('BODY_LIMIT');
  if(!request.body)return undefined;
  if(['GET','HEAD','OPTIONS'].includes(request.method))throw Error('BODY_DENIED');
  const reader=request.body.getReader();let total=0;const chunks=[];
  try{
    while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;
      if(total>limit){await reader.cancel();throw Error('BODY_LIMIT');}chunks.push(value);}
  }finally{reader.releaseLock();}
  if(length!==null&&Number(length)!==total)throw Error('BODY_DENIED');
  const body=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
  return body;
}
export async function previewFetch(request,env,fetchOrigin=fetch) {
  let cfg;try{cfg=validatePreviewEdgeConfig({domain:env.PREVIEW_DOMAIN,originHost:env.PREVIEW_ORIGIN_HOST,secret:env.PREVIEW_EDGE_SECRET});}
  catch{return error(503);}
  const url=new URL(request.url);
  // Worker is a preview-only ingress, never the editor or arbitrary public proxy.
  if(url.protocol!=='https:'||url.port||url.username||url.password||
      (request.headers.has('host')&&request.headers.get('host')!==url.host)||!await validIdentity(url.hostname,cfg.domain))return error(421);
  const target=url.pathname+url.search;
  if(!METHODS.has(request.method)||request.headers.has('upgrade')||!allowedTarget(target))return error(400);
  // On a production Cloudflare route this is edge supplied. The origin signer
  // validates the IP and never trusts any browser-supplied forwarding header.
  const ip=request.headers.get('cf-connecting-ip');
  if(!ip||ip.length>45||!(/^[0-9a-fA-F:.]+$/).test(ip))return error(403);
  let body;try{body=await boundedBody(request);}catch(e){return error(e.message==='BODY_LIMIT'?413:400);}
  const headers=new Headers();
  const nominated=new Set((request.headers.get('connection')??'').toLowerCase().split(',').map(x=>x.trim()));
  for(const [name,value] of request.headers){if(!strippedPreviewHeader(name,nominated))headers.set(name,value);}
  headers.set(EDGE_AUTH,cfg.secret);headers.set(EDGE_HOST,url.hostname);headers.set(EDGE_IP,ip);
  // Fixed, separately routed HTTPS Tunnel hostname. Never follow redirects or
  // forward the transport credential to a URL supplied by generated code.
  try{
    const result=await fetchOrigin('https://'+cfg.originHost+target,{method:request.method,headers,body,redirect:'manual',cache:'no-store',signal:request.signal});
    const out=new Headers(result.headers);
    for(const key of [...out.keys()])if(key.startsWith('x-zoebuild-cloudflare-')||key==='x-zoebuild-edge-auth'||key==='x-zoebuild-edge-ip')out.delete(key);
    out.set('cache-control','private, no-store');
    return new Response(result.body,{status:result.status,statusText:result.statusText,headers:out});
  }catch{return error(502);}
}
// Candidate shared edge. Keep the existing preview ingress until its
// independent PSL, authentication and HMR acceptance authorizes cutover.
// Fixed publication origin matches the enrolled Tunnel. A separate HMAC
// authenticates the original public host and exact request target. The
// committed gateway, not the Worker, owns customer route authorization.
const PUBLISHED_STREAM_BODY=64*1024*1024;
function streamingBody(request){
  const length=request.headers.get('content-length');
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>PUBLISHED_STREAM_BODY))throw Error('BODY_LIMIT');
  if(!request.body){if(length!==null&&Number(length)!==0)throw Error('BODY_DENIED');return undefined;}
  if(['GET','HEAD','OPTIONS'].includes(request.method))throw Error('BODY_DENIED');
  let total=0;return request.body.pipeThrough(new TransformStream({transform(chunk,controller){total+=chunk.byteLength;if(total>PUBLISHED_STREAM_BODY)throw Error('BODY_LIMIT');controller.enqueue(chunk);},flush(){if(length!==null&&total!==Number(length))throw Error('BODY_DENIED');}}));
}
const RESERVED=new Set(['connect','publish-origin','preview-origin','fallback','www','api','admin','auth','app','build','zoebuild','zoeskoul','assets','cdn','static','media','mail','smtp','imap','pop','ftp','ns','dns','localhost','status','support','billing','dashboard','login','account','accounts','docs','help','preview','publish','deploy','gateway','runner','internal','test','dev','staging','production','root','host','sites','site']);
const PUBLIC_HOST=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PUBLICATION_HOST='x-zoebuild-publication-host';
const PUBLICATION_TIME='x-zoebuild-publication-timestamp';
const PUBLICATION_PROOF='x-zoebuild-publication-proof';
const PROBE_LABEL='zb-origin-check-publication';
const PROBE_PATH='/_zoebuild_origin_probe/v1';
async function publicationProof(secret,origin,host,method,target,stamp,upgrade){
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const message=['publication-origin-v1',origin,host,method,target,stamp,upgrade?'websocket':'-'].join('\n');
  const signature=new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(message)));
  return Array.from(signature,x=>x.toString(16).padStart(2,'0')).join('');
}
export async function sharedFetch(request,env,fetchOrigin=fetch,makeUpgrade=(headers,webSocket)=>new Response(null,{status:101,headers,webSocket})) {
  if(env.PUBLISHED_ROUTING_MODE===undefined||env.PUBLISHED_ROUTING_MODE==='disabled')return previewFetch(request,env,fetchOrigin);
  const domain=env.PREVIEW_DOMAIN,origin=env.PUBLISH_ORIGIN_HOST;
  const canaryOnly=env.PUBLISHED_ROUTING_MODE==='authenticated-origin-canary-v1';
  const exactOnly=env.PUBLISHED_ROUTING_MODE==='authenticated-origin-exact-v1';
  const exactHost=env.PUBLICATION_EXACT_HOST;
  // Exact rollout is a separate, fail-closed mode, even if an operator
  // accidentally attaches an overly broad provider route.
  if(exactOnly){
    const label=typeof exactHost==='string'&&typeof domain==='string'&&exactHost.endsWith('.'+domain)?exactHost.slice(0,-domain.length-1):'';
    if(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)||RESERVED.has(label)||/^ns\d+$/.test(label)||label.startsWith('p-')||label.startsWith('xn--')||label.startsWith('zb-origin-check-')||env.CUSTOM_HOSTNAME_MODE!=='disabled'||env.PREVIEW_ROUTING_MODE!=='existing')return error(503);
  }else if(exactHost!==undefined)return error(503);
  const secret=env.PUBLICATION_EDGE_SECRET;
  if((!canaryOnly&&!exactOnly&&env.PUBLISHED_ROUTING_MODE!=='authenticated-origin-v1')||!validDomain(domain)||origin!=='publish-origin.'+domain||!['existing','authenticated'].includes(env.PREVIEW_ROUTING_MODE)||typeof secret!=='string'||!(/^[a-f0-9]{64}$/).test(secret)||secret===env.PREVIEW_EDGE_SECRET)return error(503);
  const u=new URL(request.url);
  if(u.protocol!=='https:'||u.port||u.username||u.password||(request.headers.has('host')&&request.headers.get('host')!==u.host))return error(421);
  const target=u.pathname+u.search;
  const probe=u.hostname===PROBE_LABEL+'.'+domain&&request.method==='GET'&&u.pathname===PROBE_PATH&&/^\?nonce=[a-f0-9]{32}$/.test(u.search)&&!request.body&&!request.headers.has('upgrade')&&!request.headers.has('authorization')&&!request.headers.has('cookie')&&!request.headers.has('transfer-encoding')&&!request.headers.has('expect')&&[null,'0'].includes(request.headers.get('content-length'));
  if((canaryOnly&&!probe)||(exactOnly&&!probe&&u.hostname!==exactHost))return error(421);
  const sameZone=u.hostname.endsWith('.'+domain),customHostname=!sameZone&&env.CUSTOM_HOSTNAME_MODE==='cloudflare-saas-v1';
  if(!sameZone&&!customHostname)return error(421);
  if(customHostname&&(!validDomain(u.hostname)||!PUBLIC_HOST.test(u.hostname)||u.hostname.startsWith('xn--')||[domain,'zoebuild.site','zoeskoul.com','zoebuild.test'].some(suffix=>u.hostname===suffix||u.hostname.endsWith('.'+suffix))))return error(421);
  const label=sameZone?u.hostname.slice(0,-domain.length-1):null;
  if(sameZone&&(!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)||label.startsWith('xn--')))return error(421);
  if(sameZone&&label.startsWith('p-')){
    if(!await validIdentity(u.hostname,domain))return error(421);
    // Do not buffer or strip WebSocket upgrades on the existing preview path.
    if(env.PREVIEW_ROUTING_MODE==='existing')return fetchOrigin(request,{redirect:'manual'});
    return previewFetch(request,env,fetchOrigin);
  }
  if(sameZone&&!probe&&(RESERVED.has(label)||/^ns\d+$/.test(label)||label.startsWith('zb-origin-check-')))return error(421);
  if(!METHODS.has(request.method)||target.length>2048||!allowedTarget(target))return error(400);
  const upgrade=request.headers.has('upgrade');
  if(upgrade&&(env.PUBLISHED_WEBSOCKET_MODE!=='bounded-v1'||request.headers.get('upgrade').toLowerCase()!=='websocket'||request.method!=='GET'||request.body||!['0',null].includes(request.headers.get('content-length'))||request.headers.has('transfer-encoding')||(request.headers.has('origin')&&request.headers.get('origin')!==u.origin)))return error(400);
  const mode=env.PUBLISHED_HTTP_MODE??'bounded-v1';
  if(!['bounded-v1','streaming-v1'].includes(mode))return error(503);
  let body;try{body=mode==='streaming-v1'?streamingBody(request):await boundedBody(request,1024*1024);}catch(e){return error(e.message==='BODY_LIMIT'?413:400);}
  const headers=new Headers();const nominated=new Set((request.headers.get('connection')??'').toLowerCase().split(',').map(x=>x.trim()));
  for(const [name,value] of request.headers){if(!strippedPreviewHeader(name,nominated)||(name==='authorization'&&!nominated.has(name)))headers.set(name,value);}
  if(upgrade){
    // Cloudflare owns the upstream WebSocket handshake key and framing.
    for(const k of ['sec-websocket-key','sec-websocket-extensions','sec-websocket-version'])headers.delete(k);
    headers.set('upgrade','websocket');
  }
  let stage='proof';
  try{
    // Always use the enrolled origin's URL and Host, never resolveOverride.
    // The proof is scoped to this transport; application authorization and
    // cookies are forwarded only to this fixed trusted origin, never redirects.
    const stamp=String(Math.floor(Date.now()/1000));
    headers.set(PUBLICATION_HOST,u.hostname);headers.set(PUBLICATION_TIME,stamp);
    headers.set(PUBLICATION_PROOF,await publicationProof(secret,origin,u.hostname,request.method,target,stamp,upgrade));
    stage='fetch';
    // cache:no-store already sets the runtime TTL. Explicit cacheTtl:0 conflicts.
    const result=await fetchOrigin('https://'+origin+target,{method:request.method,headers,body,...(mode==='streaming-v1'&&body?{duplex:'half'}:{}),redirect:'manual',cache:'no-store',cf:{cacheEverything:false},signal:request.signal});
    stage='response';
    const out=new Headers(result.headers);for(const key of [...out.keys()])if(key.startsWith('x-zoebuild-'))out.delete(key);
    out.set('cache-control','private, no-store');
    if(result.status===101){
      if(!upgrade||!result.webSocket)return error(502);
      if(out.has('sec-websocket-extensions'))return error(502);
      return makeUpgrade(out,result.webSocket);
    }
    if(result.webSocket)return error(502);
    const responseBody=request.method==='HEAD'||[204,205,304].includes(result.status)?null:result.body;
    return new Response(responseBody,{status:result.status,statusText:result.statusText,headers:out});
  }catch{return error(502,probe?stage:undefined);}
}
export default {fetch(request,env){return sharedFetch(request,env);}};
