import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,chmodSync,writeFileSync,unlinkSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {createIngressAdmissionGate} from './admission-gate.mjs';
import {createSignerHandler} from './signer-core.mjs';
const fixture=()=>{const dir=mkdtempSync(join(tmpdir(),'zb-admission-'));chmodSync(dir,0o755);const marker=join(dir,'closed');return {dir,marker,gate:createIngressAdmissionGate(dir,{ownerUid:process.getuid()}),close:()=>{writeFileSync(marker,'closed\n',{mode:0o644});chmodSync(marker,0o644);},cleanup:()=>rmSync(dir,{recursive:true,force:true})};};
test('closed marker blocks all new admission and waits for exact in-flight completion',()=>{const f=fixture();try{const a=f.gate.begin(),b=f.gate.begin();f.close();assert.equal(f.gate.begin(),null);assert.deepEqual(f.gate.snapshot(),{status:'closed',inFlight:2,uncertain:false,drained:false});a(true);a(false);b(true);assert.equal(f.gate.snapshot().drained,true);unlinkSync(f.marker);assert.equal(f.gate.snapshot().status,'open');}finally{f.cleanup();}});
test('unsafe mount or marker is never open; ambiguous completion never proves drain',()=>{const f=fixture();try{f.gate.begin()(false);f.close();assert.equal(f.gate.snapshot().status,'closed');assert.equal(f.gate.snapshot().drained,false);assert.equal(f.gate.snapshot().uncertain,true);chmodSync(f.marker,0o600);assert.equal(f.gate.snapshot().status,'unavailable');assert.equal(f.gate.begin(),null);unlinkSync(f.marker);symlinkSync('/dev/null',f.marker);assert.equal(f.gate.snapshot().status,'unavailable');unlinkSync(f.marker);chmodSync(f.dir,0o777);assert.equal(f.gate.begin(),null);}finally{f.cleanup();}});
const listen=s=>new Promise(r=>s.listen(0,'127.0.0.1',()=>r(s.address().port)));
const close=s=>new Promise(r=>s.close(r));
const edgeSecret='e'.repeat(40),signingKey='k'.repeat(40);
const request=(port,path='/build',method='GET',headers={})=>new Promise((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,path,method,headers:{host:'build.zoeskoul.com','x-zoebuild-edge-auth':edgeSecret,'x-zoebuild-edge-ip':'192.0.2.1',...headers}},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,body,headers:res.headers}));});req.on('error',reject);req.end();});
test('real loopback gate refuses subsequent GET and POST admissions while earlier upstream work drains',async()=>{const f=fixture();let reply,arrived;const first=new Promise(r=>arrived=r);let calls=0;const upstream=http.createServer((req,res)=>{calls++;reply=res;arrived();});const up=await listen(upstream);const signer=http.createServer(createSignerHandler({edgeSecret,signingKey,upstreamHost:'127.0.0.1',upstreamPort:up,admission:f.gate}));const port=await listen(signer);try{const original=request(port);await first;f.close();assert.equal((await request(port)).status,503);assert.equal((await request(port,'/build','POST')).headers['retry-after'],'10');assert.equal(JSON.parse((await request(port,'/_zoebuild_internal/admission')).body).inFlight,1);assert.equal(calls,1);reply.end('done');assert.equal((await original).body,'done');assert.equal(JSON.parse((await request(port,'/_zoebuild_internal/admission')).body).drained,true);}finally{reply?.end();await close(signer);await close(upstream);f.cleanup();}});

 test('maintenance document is self-contained while API, asset and mutation traffic remains plain 503',async()=>{
  const f=fixture();let calls=0;const upstream=http.createServer((req,res)=>{calls++;res.end('ready');});const up=await listen(upstream);
  const signer=http.createServer(createSignerHandler({edgeSecret,signingKey,upstreamHost:'127.0.0.1',upstreamPort:up,admission:f.gate}));const port=await listen(signer);
  const navigation={accept:'text/html,application/xhtml+xml','sec-fetch-dest':'document'};
  try{f.close();const page=await request(port,'/en/projects','GET',navigation);
    assert.equal(page.status,503);assert.equal(page.headers['retry-after'],'10');assert.equal(page.headers['cache-control'],'no-store');assert.match(page.headers['content-type'],/^text\/html/);assert.match(page.headers['content-security-policy'],/default-src 'none'/);
    assert.match(page.body,/ZoeBuild is updating/);assert.match(page.body,/prefers-reduced-motion/);assert.doesNotMatch(page.body,/<script|https?:\/\//);
    assert.match(page.headers.refresh,/^(?:1[0-9]|20)$/);
    for(const path of ['/', '/en', '/en/projects', '/en/projects/demo', '/en/billing', '/en/profile']){
      const result=await request(port,path,'GET',navigation);assert.equal(result.status,503);assert.match(result.body,/ZoeBuild is updating/);assert.match(result.headers.refresh,/^(?:1[0-9]|20)$/);
    }
    for(const [path,method,headers] of [['/sites/demo','GET',navigation],['/health','GET',navigation],['/api/build','GET',navigation],['/_next/static/chunk.js','GET',navigation],['/build','POST',navigation],['/build','HEAD',navigation],['/build','GET',{...navigation,rsc:'1'}],['/build','GET',{...navigation,'sec-fetch-dest':'empty'}],['/build','GET',{...navigation,'sec-fetch-dest':'iframe'}]]){
      const result=await request(port,path,method,headers);assert.equal(result.status,503);assert.match(result.headers['content-type'],/^text\/plain/);assert.equal(result.headers['retry-after'],'10');assert.equal(result.headers.refresh,undefined);
    }
    assert.equal((await request(port,'/build','GET',{...navigation,'x-zoebuild-edge-auth':'wrong'})).status,403);assert.equal(calls,0);
    unlinkSync(f.marker);assert.equal((await request(port,'/build','GET',navigation)).body,'ready');assert.equal(calls,1);
  }finally{await close(signer);await close(upstream);f.cleanup();}
 });

// Real TCP tests: a refused fresh connection is not an ambiguous mutation;
// an accepted connection that drops its response still requires reconciliation.
test('connection refused before HTTP dispatch does not poison admission',async()=>{
 const f=fixture();const unused=http.createServer();const up=await listen(unused);await close(unused);
 const signer=http.createServer(createSignerHandler({edgeSecret,signingKey,upstreamHost:'127.0.0.1',upstreamPort:up,admission:f.gate}));const port=await listen(signer);
 try{assert.equal((await request(port,'/api/build','POST')).status,502);assert.deepEqual(f.gate.snapshot(),{status:'open',inFlight:0,uncertain:false,drained:false});
 f.gate.begin()(false);assert.equal((await request(port,'/api/build','POST')).status,502);f.close();assert.equal(f.gate.snapshot().uncertain,true);assert.equal(f.gate.snapshot().drained,false);
 }finally{await close(signer);f.cleanup();}
});
test('accepted upstream request with lost response retains uncertainty',async()=>{
 const f=fixture();let calls=0;const upstream=http.createServer((req,res)=>{calls++;req.socket.destroy();});const up=await listen(upstream);
 const signer=http.createServer(createSignerHandler({edgeSecret,signingKey,upstreamHost:'127.0.0.1',upstreamPort:up,admission:f.gate}));const port=await listen(signer);
 try{assert.equal((await request(port,'/api/build','POST')).status,502);assert.equal(calls,1);f.close();assert.deepEqual(f.gate.snapshot(),{status:'closed',inFlight:0,uncertain:true,drained:false});}finally{await close(signer);await close(upstream);f.cleanup();}
});
