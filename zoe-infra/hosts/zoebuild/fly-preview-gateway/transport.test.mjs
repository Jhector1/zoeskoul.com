import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {createHash,createHmac} from 'node:crypto';
import {createSignerHandler} from '../ingress-signer/signer-core.mjs';
import {createGateway,createReceiver,validHost} from './transport.mjs';
function host(id){let v=0,b=0,s='';for(const byte of Buffer.from(id)){v=(v<<8)|byte;b+=8;while(b>=5){s+='abcdefghijklmnopqrstuvwxyz234567'[(v>>>(b-5))&31];b-=5;}v&=(1<<b)-1;}if(b)s+='abcdefghijklmnopqrstuvwxyz234567'[(v<<(5-b))&31];return `p-${s}-${createHash('sha256').update(id).digest('hex').slice(0,10)}.fly.dev`;}
const a=host('project_1'),b=host('project_2'),ka='a'.repeat(64),kb='b'.repeat(64),edge='e'.repeat(64),sign='s'.repeat(64),receiverHost='receiver.example.net';
async function start(t,handler){const s=http.createServer(handler);await new Promise(r=>s.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>s.close(r)));return s.address().port;}
function call(port,host,path='/',headers={},method='GET',body){return new Promise((resolve,reject)=>{const q=http.request({hostname:'127.0.0.1',port,path,method,headers:{host,...headers,...(body?{'content-length':Buffer.byteLength(body)}:{})}},r=>{let data='';r.on('data',x=>data+=x);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,data}));});q.on('error',reject);q.end(body);});}
test('canonical host checksum and required authority',()=>{assert(validHost(a));assert(validHost(b));assert(!validHost(a.replace(/-([a-f0-9]{10})\./,'-0000000000.')));assert(!validHost('evil.fly.dev'));assert.throws(()=>createReceiver({edgeSecret:edge,signerHost:'localhost',receiverHost}));assert.throws(()=>createGateway({host:a,origin:'http://example.net',transportSecret:ka}));});
test('two-project transport through actual existing signer',async t=>{
 let calls=0;
 const app=await start(t,(req,res)=>{calls++;let data='';req.on('data',x=>data+=x);req.on('end',()=>{res.setHeader('fly-replay','app=untrusted');res.setHeader('set-cookie',['a=1; Secure','b=2; Secure']);res.end(JSON.stringify({host:req.headers.host,path:req.url,headers:req.headers,body:data}));});});
 const signer=await start(t,createSignerHandler({edgeSecret:edge,signingKey:sign,upstreamHost:'127.0.0.1',upstreamPort:app}));
 const bindings=new Map([[a,ka],[b,kb]]);let unavailable=false;
 const authorize=async ({host,transportSecret,nonce})=>{if(unavailable)throw Error('authority unavailable');const key=bindings.get(host);if(!key||key!==transportSecret)return null;return nonce===null?true:createHmac('sha256',Buffer.from(key,'hex')).update(`zoebuild-fly-ready-v1\n${host}\n${nonce}`).digest('hex');};
 const receiver=await start(t,createReceiver({authorize,edgeSecret:edge,signerHost:'127.0.0.1',signerPort:signer,receiverHost}));
 // Test-only local transport replaces TLS connection, not production TLS policy.
 const request=(options,cb)=>http.request({...options,hostname:'127.0.0.1',port:receiver},cb);
 const ga=await start(t,createGateway({host:a,origin:'https://'+receiverHost,transportSecret:ka,request}));
 const gb=await start(t,createGateway({host:b,origin:'https://'+receiverHost,transportSecret:kb,request}));
 const incoming={'fly-client-ip':'203.0.113.8','x-zoebuild-edge-auth':'forged','x-zoebuild-fly-host':b,'x-forwarded-host':'evil.test','x-zoebuild-native-preview-project':'forged','x-runner-secret':'forged','cookie':'example=one','origin':'https://'+a,'x-tsr-serverfn':'true'};
 const r=await call(ga,a,'/@vite/client?url&import',incoming,'POST','hello');assert.equal(r.status,200);const parsed=JSON.parse(r.data);assert.equal(parsed.host,a);assert.equal(parsed.path,'/@vite/client?url&import');assert.equal(parsed.body,'hello');assert.equal(parsed.headers['x-zoebuild-original-target'],parsed.path);assert.equal(parsed.headers['x-zoebuild-buyer-ip'],'203.0.113.8');assert.match(parsed.headers['x-zoebuild-buyer-ip-signature'],/^[a-f0-9]{64}$/);assert.equal(parsed.headers.cookie,'example=one');assert.equal(parsed.headers.origin,'https://'+a);assert.equal(parsed.headers['x-tsr-serverfn'],'true');for(const k of ['x-zoebuild-edge-auth','x-zoebuild-fly-host','x-zoebuild-fly-transport','x-zoebuild-native-preview-project','x-runner-secret'])assert.equal(parsed.headers[k],undefined);assert.equal(r.headers['set-cookie'].length,2);assert.equal(r.headers['fly-replay'],undefined);assert.equal(r.headers['cache-control'],'private, no-store');
 const rb=await call(gb,b,'/',{'fly-client-ip':'203.0.113.9'});assert.equal(JSON.parse(rb.data).host,b);
 assert.equal((await call(ga,b,'/',incoming)).status,421);
 assert.equal((await call(ga,a)).status,403);
 assert.equal((await call(receiver,receiverHost,'/',{'x-zoebuild-fly-host':b,'x-zoebuild-fly-transport':ka,'x-zoebuild-fly-client-ip':'203.0.113.8'})).status,403);
 assert.equal((await call(receiver,receiverHost,'/',{'x-zoebuild-fly-host':a,'x-zoebuild-fly-client-ip':'203.0.113.8'})).status,403);
 assert.equal((await call(ga,a,'/_zoebuild_internal/health',incoming)).status,404);
 const nonce='9'.repeat(64),ready='/.well-known/zoebuild/fly-ready?nonce='+nonce;
 const proof=await call(ga,a,ready,incoming);assert.equal(proof.status,200);
 assert.equal(proof.data,createHmac('sha256',Buffer.from(ka,'hex')).update(`zoebuild-fly-ready-v1\n${a}\n${nonce}`).digest('hex'));
 assert.notEqual((await call(gb,b,ready,{'fly-client-ip':'203.0.113.9'})).data,proof.data);
 assert.equal((await call(ga,a,ready+'&extra=1',incoming)).status,400);
 assert.equal((await call(receiver,receiverHost,ready,{'x-zoebuild-fly-host':b,'x-zoebuild-fly-transport':ka,'x-zoebuild-fly-client-ip':'203.0.113.8'})).status,403);
 bindings.delete(a);assert.equal((await call(ga,a,'/',incoming)).status,403);
 unavailable=true;assert.equal((await call(gb,b,'/',{'fly-client-ip':'203.0.113.9'})).status,503);
 assert.equal(calls,2);
});
