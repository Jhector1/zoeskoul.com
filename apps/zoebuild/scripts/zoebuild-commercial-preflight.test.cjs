'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {checkCommercialConfiguration}=require('./zoebuild-commercial-preflight.cjs');
const {readFileSync}=require('node:fs');
function fixture({failure,env={NODE_ENV:'production'},units='10'}={}){
  const markers=[],calls=[];
  const candidate={provider:'openai',model:'fixture-model'},policy={id:'fixture-policy'},occurredAt=new Date('2026-12-12T00:00:00Z');
  const stop=code=>{throw Object.assign(Error(code),{code});};
  const modules={
    'projectTextPolicyBounds.ts':{PROJECT_TEXT_CANDIDATE:candidate,boundReviewedProjectTextPolicy:(p,purpose)=>{assert.equal(p,policy);calls.push(purpose);if(failure===purpose)stop('BOUND_DENIED');return {purpose};}},
    'reviewedAiBillingRegistry.ts':{resolveProductionZoeBuildBillingProfile:(c,t)=>{assert.equal(c,candidate);assert.equal(t,occurredAt);calls.push('registry');if(failure==='registry')stop('AI_BILLING_MODEL_NOT_REVIEWED');return policy;}},
    'verifiedAiCreditReservationPolicy.ts':{deriveZoeBuildAttemptReservation:({candidate:c,policy:p,occurredAt:t})=>{assert.equal(c,candidate);assert.equal(t,occurredAt);calls.push('reserve:'+p.purpose);return {maximumUnits:units};}},
    'zoeProductionBillingGate.ts':{inspectZoeProductionSecrets:input=>{assert.equal(input.providerId,'openai');calls.push('secrets');if(failure==='secrets')stop('AI_RESULT_ENCRYPTION_KEY_REQUIRED');}},
    'productionBuilderCheckoutPolicy.ts':{selectedLiveBuilderRevision:e=>{assert.equal(e,env);calls.push('catalog');return failure==='catalog'?null:'fixture-selected';}},
  };
  return {calls,markers,run:()=>checkCommercialConfiguration({load:p=>{const m=modules[p.split('/').pop()];assert.ok(m,p);return m;},env,occurredAt,mark:m=>markers.push(m)})};
}
test('production check uses canonical policy, both narrowed envelopes, keys and live selection',()=>{
  const f=fixture();f.run();assert.deepEqual(f.calls,['registry','short_text','reserve:short_text','agent_step','reserve:agent_step','secrets','catalog']);assert.deepEqual(f.markers,['WORKER_PRODUCTION_TEXT_POLICY','WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION','WORKER_LIVE_CATALOG_SELECTION']);
});
test('missing or expired model approval blocks before secrets or catalog',()=>{
  const f=fixture({failure:'registry'});assert.throws(f.run,{code:'AI_BILLING_MODEL_NOT_REVIEWED'});assert.deepEqual(f.calls,['registry']);assert.deepEqual(f.markers,[]);
});
test('invalid reservation and unsupported agent envelope fail closed',()=>{
  for(const f of [fixture({units:'0'}),fixture({failure:'agent_step'})]){assert.throws(f.run);assert.deepEqual(f.markers,[]);assert.ok(!f.calls.includes('catalog'));}
});
test('key and live catalog failures cannot emit success markers',()=>{
  const keys=fixture({failure:'secrets'});assert.throws(keys.run,{code:'AI_RESULT_ENCRYPTION_KEY_REQUIRED'});assert.deepEqual(keys.markers,['WORKER_PRODUCTION_TEXT_POLICY']);
  const catalog=fixture({failure:'catalog'});assert.throws(catalog.run,{code:'RELEASE_CHECK_LIVE_CATALOG_NOT_SELECTED'});assert.equal(catalog.markers.length,2);
});
test('reject nonproduction and keep release check out of supervisor restart',()=>{
  const f=fixture({env:{NODE_ENV:'development'}});assert.throws(f.run,{code:'RELEASE_CHECK_PRODUCTION_REQUIRED'});assert.deepEqual(f.calls,[]);
  const source=readFileSync(require('node:path').join(__dirname,'zoebuild-generation-worker.cjs'),'utf8');
  assert.ok(source.includes("const checking=mode==='--check'||releaseChecking;"));
  assert.ok(source.indexOf('const releaseEnv=releaseChecking?Object.freeze({...process.env}):null;')<source.indexOf("if(checking)process.env.PGOPTIONS"));
  assert.ok(source.includes('checkCommercialConfiguration({load,env:releaseEnv,'));
  assert.ok(source.indexOf('if(releaseChecking){')<source.indexOf('if(checking){await db.$disconnect();'));
  assert.ok(source.indexOf('if(checking){await db.$disconnect();')<source.indexOf('sup.startZoeGenerationSupervisor()'));
});
