'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http'),net=require('node:net'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {createAuthorityGateway,AUTHORITY_PATH}=require('./zoebuild-private-authority-gateway.cjs');
const host='10.0.0.2:33004';
const listen=async s=>{s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;};
function request(port,agent){
 const req=http.request({hostname:'127.0.0.1',port,agent,method:'POST',path:AUTHORITY_PATH,headers:{host,'content-length':2}});
 const response=new Promise((resolve,reject)=>{req.on('response',res=>{res.resume();res.on('end',()=>resolve(res.statusCode));res.on('error',reject);});req.on('error',reject);});
 req.end('{}');return {req,response};
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}

test('private drain is idempotent and preserves accepted work after client disconnect', {timeout:8000},async t=>{
 const entered=deferred(),release=deferred();let calls=0;
 const s=createAuthorityGateway({authorityHost:host,privateOnly:true,handleAuthority:async req=>{await req.json();calls++;entered.resolve();await release.promise;return Response.json({ok:true});}});
 t.after(()=>{release.resolve();s.closeAllConnections();s.close();});const port=await listen(s);
 const {req,response}=request(port,false);response.catch(()=>{});await entered.promise;
 const first=s.drainAuthority();assert.equal(s.drainAuthority(),first);assert.equal(s.authorityDrainStatus().activeRequests,1);
 let settled=false;first.then(()=>{settled=true;});
 req.destroy();await assert.rejects(response);await delay(1100);
 assert.equal(settled,false);assert.equal(s.authorityDrainStatus().activeRequests,1);
 await assert.rejects(request(port,false).response);assert.equal(calls,1);
 release.resolve();await first;assert.equal(settled,true);assert.deepEqual(s.authorityDrainStatus(),{draining:true,activeRequests:0,connections:0});
});

test('accepted response completes before draining idle keep-alive sockets', {timeout:8000},async t=>{
 const entered=deferred(),release=deferred();const agent=new http.Agent({keepAlive:true});
 const s=createAuthorityGateway({authorityHost:host,privateOnly:true,handleAuthority:async req=>{await req.json();entered.resolve();await release.promise;return Response.json({ok:true});}});
 t.after(()=>{release.resolve();agent.destroy();s.closeAllConnections();s.close();});const port=await listen(s);
 const r=request(port,agent);await entered.promise;const drained=s.drainAuthority();release.resolve();assert.equal(await r.response,200);await drained;
 assert.equal(s.authorityDrainStatus().activeRequests,0);assert.equal(s.authorityDrainStatus().connections,0);
});

test('a stalled TLS handshake cannot indefinitely block an idle authority shutdown', {timeout:8000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'zb-drain-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=fixture','-keyout',root+'/key.pem','-out',root+'/cert.pem'],{stdio:'ignore'});
 const s=createAuthorityGateway({authorityHost:host,privateOnly:true,tlsOptions:{key:fs.readFileSync(root+'/key.pem'),cert:fs.readFileSync(root+'/cert.pem')},handleAuthority:()=>{assert.fail('no authority request expected');}});
 const port=await listen(s),socket=net.connect(port,'127.0.0.1');socket.on('error',()=>{});t.after(()=>{socket.destroy();s.closeAllConnections();s.close();});await once(socket,'connect');
 assert.equal(s.authorityDrainStatus().connections,1);const closed=once(socket,'close');await s.drainAuthority();await closed;assert.equal(s.authorityDrainStatus().connections,0);
});

test('development gateway behavior is unchanged by production-only draining',()=>{
 const s=createAuthorityGateway({authorityHost:host,handleAuthority:()=>Response.json({ok:true})});assert.equal(s.drainAuthority,undefined);assert.equal(s.authorityDrainStatus,undefined);
});


test('production service waits for HTTP drain before disconnecting PostgreSQL', {timeout:8000},async()=>{
 const {stopAuthorityService}=require('./zoebuild-production-services.cjs');
 const httpDone=deferred(),dbDone=deferred(),dbEntered=deferred(),lines=[];let disconnects=0;
 const gateway={drainAuthority:()=>httpDone.promise,authorityDrainStatus:()=>({draining:true,activeRequests:0,connections:0})};
 const stopped=stopAuthorityService(gateway,()=>{disconnects++;dbEntered.resolve();return dbDone.promise;},s=>lines.push(s));
 assert.equal(disconnects,0);assert.match(lines[0],/"stage":"http-drain"/);
 httpDone.resolve();await dbEntered.promise;assert.equal(disconnects,1);assert.match(lines[1],/"stage":"database-disconnect"/);
 assert.equal(lines.includes('ZOEBUILD_PRIVATE_AUTHORITY=STOPPED'),false);dbDone.resolve();await stopped;assert.equal(lines.at(-1),'ZOEBUILD_PRIVATE_AUTHORITY=STOPPED');
});

test('failed drain or database disconnection never reports successful shutdown',async()=>{
 const {stopAuthorityService}=require('./zoebuild-production-services.cjs');
 for(const failDrain of [true,false]){
  let called=0;const lines=[],gateway={drainAuthority:()=>failDrain?Promise.reject(Error('private fixture')):Promise.resolve(),authorityDrainStatus:()=>({draining:true,activeRequests:0,connections:0})};
  await assert.rejects(stopAuthorityService(gateway,async()=>{called++;throw Error('private fixture');},s=>lines.push(s)));
  assert.equal(called,failDrain?0:1);assert.equal(lines.at(-1),'ZOEBUILD_PRIVATE_AUTHORITY=STOP_FAILED STAGE='+(failDrain?'http-drain':'database-disconnect'));assert(!lines.join(' ').includes('private fixture'));assert(!lines.includes('ZOEBUILD_PRIVATE_AUTHORITY=STOPPED'));
 }
});
