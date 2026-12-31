import assert from 'node:assert/strict';
import {test} from 'node:test';
import {withHostingAdmission,hostingAuthorityReady,privateWorkerAdmissionTicket} from '../../apps/zoehosting/src/authority/admission.ts';
function fixture(responses){
 const calls=[];
 return {calls,db:{$queryRaw:async(parts,...args)=>{
  calls.push([parts.join('?'),...args]);
  const response=responses.shift();
  if(response instanceof Error)throw response;
  return response;
 }}};
}
test('ticket commits before work; exact role lane and UUID released after completion',async()=>{
 const {calls,db}=fixture([[{ok:true}],[{ok:true}]]);
 const result=await withHostingAdmission(db,'embedded-web',async()=>{
  assert.equal(calls.length,1);assert.match(calls[0][0],/hosting_authority_admit/);return 42;
 });
 assert.equal(result,42);assert.equal(calls.length,2);
 assert.match(calls[1][0],/hosting_authority_leave/);
 assert.equal(calls[0][1],'embedded-web');assert.deepEqual(calls[0].slice(1),calls[1].slice(1));
 assert.match(calls[0][2],/^[0-9a-f-]{36}$/);
});
test('false, missing, malformed and uncertain admission never run work or attempt release',async()=>{
 for(const response of [[{ok:false}],[],[{ok:1}],[{ok:true},{ok:true}],Error('lost reply')]){
  const {db,calls}=fixture([response]);
  await assert.rejects(withHostingAdmission(db,'private-api',async()=>assert.fail('work ran')));
  assert.equal(calls.length,1);
 }
});
test('shutdown cannot finish before admitted work and ticket release settle',async()=>{
 const {db,calls}=fixture([[{ok:true}],[{ok:true}]]);
 let resolve;const pending=new Promise(r=>{resolve=r});
 let started;const entered=new Promise(r=>{started=r});
 const work=withHostingAdmission(db,'private-worker',async()=>{started();await pending;return 'done'});
 await entered;assert.equal(calls.length,1);resolve();assert.equal(await work,'done');assert.equal(calls.length,2);
});
test('ordinary errors release exact ticket; unknown release outcome does not claim success',async()=>{
 const original=Error('work error');
 const {db,calls}=fixture([[{ok:true}],[{ok:true}]]);
 await assert.rejects(withHostingAdmission(db,'private-api',async()=>{throw original}),e=>e===original);
 assert.equal(calls.length,2);
 for(const response of [[{ok:false}],Error('lost reply')]){
  const {db,calls}=fixture([[{ok:true}],response]);
  await assert.rejects(withHostingAdmission(db,'private-api',async()=>1));assert.equal(calls.length,2);
 }
});
test('readiness does not acquire an admission ticket',async()=>{
 const {db,calls}=fixture([[{ok:true}],[{ok:false}]]);
 assert.equal(await hostingAuthorityReady(db,'private-api'),true);assert.equal(await hostingAuthorityReady(db,'private-api'),false);
 assert(calls.every(c=>c[0].includes('hosting_authority_ready')));
});

// Resolve the exact workspace source modules rather than reimplementing the
// wire protocol or HTTP handler in a test-only server.
test('real Hosting HTTP drain waits for work after client disconnect',async()=>{
 const {registerHooks}=await import('node:module');
 const {once}=await import('node:events');
 const {randomBytes}=await import('node:crypto');
 const modules={
  '@zoeskoul/hosting-client/client':new URL('../../packages/hosting-client/src/client.ts',import.meta.url).href,
  '@zoeskoul/app-config/service-proof':new URL('../../packages/app-config/src/serviceProof.ts',import.meta.url).href
 };
 const hooks=registerHooks({resolve(s,c,next){return Object.hasOwn(modules,s)?{url:modules[s],shortCircuit:true}:next(s,c)}});
 try{
  const {api}=await import('../../apps/zoehosting/src/http/api.ts');
  const {signed,endpoint}=await import('../../packages/hosting-client/src/client.ts');
  const key=randomBytes(32).toString('hex');
  let enter,release;
  const entered=new Promise(r=>{enter=r}),work=new Promise(r=>{release=r});
  const running=api(key,{ready:async()=>true,claim:async()=>true,execute:async()=>{enter();await work;return Response.json({ok:true})}});
  running.server.listen(0,'127.0.0.1');await once(running.server,'listening');
  const url='http://127.0.0.1:'+running.server.address().port;
  const abort=new AbortController();
  const request=fetch(url+endpoint,{...signed({ownerId:'owner-test',projectId:'project-test'},{op:'publish',sourceVersion:1},key),method:'POST',signal:abort.signal}).catch(()=>undefined);
  try{
   await Promise.race([entered,request.then(()=>{throw Error('handler not entered')})]);
   abort.abort();await request;
   let completed=false;
   const drained=running.drain().then(()=>{completed=true});
   assert.equal(running.drain(),running.drain());
   await new Promise(r=>setTimeout(r,30));assert.equal(completed,false);
   release();await drained;assert.equal(completed,true);
  }finally{abort.abort();release();await running.drain()}
 }finally{hooks.deregister()}
});


test('private worker ticket is task-local and revoked before release, including detached callbacks',async()=>{
 const a=fixture([[{ok:true}],[{ok:true}]]),b=fixture([[{ok:true}],[{ok:true}]]);
 let resume;const gate=new Promise(r=>{resume=r});let detached;
 const first=withHostingAdmission(a.db,'private-worker',async()=>{
  assert.equal(privateWorkerAdmissionTicket(),a.calls[0][2]);
  detached=gate.then(()=>privateWorkerAdmissionTicket());
  await withHostingAdmission(b.db,'private-api',async()=>assert.equal(privateWorkerAdmissionTicket(),undefined));
  assert.equal(privateWorkerAdmissionTicket(),a.calls[0][2]);
 });
 assert.equal(privateWorkerAdmissionTicket(),undefined);await first;resume();
 assert.equal(await detached,undefined);assert.equal(privateWorkerAdmissionTicket(),undefined);
 const c=fixture([[{ok:true}],Error('uncertain release')]);let finish;const after=new Promise(r=>{finish=r});let escaped;
 await assert.rejects(withHostingAdmission(c.db,'private-worker',async()=>{escaped=after.then(()=>privateWorkerAdmissionTicket());}));
 finish();assert.equal(await escaped,undefined);
});

test('concurrent private worker admissions do not substitute tickets',async()=>{
 const a=fixture([[{ok:true}],[{ok:true}]]),b=fixture([[{ok:true}],[{ok:true}]]);
 let release;const barrier=new Promise(r=>{release=r});let entered=0;
 const work=f=>withHostingAdmission(f.db,'private-worker',async()=>{
  const ticket=privateWorkerAdmissionTicket();if(++entered===2)release();await barrier;
  assert.equal(privateWorkerAdmissionTicket(),ticket);assert.equal(ticket,f.calls[0][2]);return ticket;
 });
 const tickets=await Promise.all([work(a),work(b)]);assert.notEqual(tickets[0],tickets[1]);
});
