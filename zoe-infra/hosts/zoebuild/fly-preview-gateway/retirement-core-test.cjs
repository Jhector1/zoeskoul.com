const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const root=path.resolve(__dirname,'../../../..'),web=path.join(root,'apps/zoebuild/src/lib/build');
const ts=require(require.resolve('typescript',{paths:[path.join(root,'apps/zoebuild'),root,__dirname]}));
const loaded=new Map();function load(file){if(loaded.has(file))return loaded.get(file).exports;const mod={exports:{}};loaded.set(file,mod);const req=Module.createRequire(file);new Function('require','module','exports',ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(name=>name.startsWith('.')?load(path.resolve(path.dirname(file),name+'.ts')):req(name),mod,mod.exports);return mod.exports;}
const core=load(path.join(web,"reactPreviewFlyProvisionCore.ts")),origin=load(path.join(web,"reactPreviewApplicationOrigin.ts"));
const {advanceFlyRetirement,createFlyRetirementApi}=core;
const projectId='project_retirement_fixture',name=origin.nativePreviewProjectLabel(projectId),image='registry.fly.io/zb-gateway@sha256:'+'b'.repeat(64);
const config={schemaVersion:1,hostname:name+'.fly.dev',organizationId:123,organizationSlug:'zoeskoul',operationId:'11111111-1111-4111-8111-111111111111',image,region:'fra',receiverOrigin:'https://preview-transport.zoeskoul.com',phase:'proof',appReceiptId:'immutable-id',appNumericId:456,machineId:'machine1',retirementOperationId:'22222222-2222-4222-8222-222222222222',retirementPhase:'requested',leaseUntil:120000};
const app={id:'immutable-id',internal_numeric_id:456,name,volume_count:0,organization:{internal_numeric_id:123,slug:'zoeskoul'}};
const machine={id:'machine1',state:'stopped',region:'fra',config:{metadata:{zoebuild_origin:config.operationId}},image_ref:{digest:image.split('@')[1]}};
const row={id:'resource',buildProjectId:projectId,providerRef:app.id,secretRef:'fixture-ref',config};
(async()=>{
 let current=structuredClone(row),observed={state:'present',app,machines:[]},now=1000,mutations=0,checkpoints=0;
 const port={observe:async()=>observed,destroy:async n=>{assert.equal(n,name);assert.equal(current.config.retirementPhase,'delete-sent');assert.equal(current.config.leaseUntil,120000);mutations++;},checkpoint:async next=>{current.config=structuredClone(next);checkpoints++;},now:()=>now};
 assert.equal(await advanceFlyRetirement(current,port),'pending');assert.equal(mutations,1);
 observed={state:'absent'};now=2000;assert.equal(await advanceFlyRetirement(current,port),'pending');assert.equal(current.config.retirementAbsentSince,2000);
 now=31999;assert.equal(await advanceFlyRetirement(current,port),'pending');now=32000;assert.equal(await advanceFlyRetirement(current,port),'retired');assert.equal(current.config.retirementPhase,'remote-absent');assert.equal(mutations,1);
 console.log('FLY_RETIREMENT_LEASE_AND_TWO_OBSERVATIONS=PASS');
 // The production state machine must never delete an app with a Machine.
 let lifecycle=structuredClone(row),clock=1000,inventory=[{...machine,state:'started'}],actions=[];
 const lifecyclePort={observe:async()=>({state:'present',app,machines:inventory}),checkpoint:async next=>{lifecycle.config=structuredClone(next);},now:()=>clock,
 stopMachine:async (n,id)=>{assert.equal(n,name);assert.equal(id,machine.id);assert.equal(lifecycle.config.retirementAttemptedAt,clock);actions.push('stop');},
 destroyMachine:async(n,id)=>{assert.equal(n,name);assert.equal(id,machine.id);assert.equal(lifecycle.config.retirementAttemptedAt,clock);actions.push('machine');},
 destroy:async n=>{assert.equal(n,name);assert.equal(inventory.length,0);actions.push('app');}};
 await advanceFlyRetirement(lifecycle,lifecyclePort);assert.deepEqual(actions,['stop']);
 clock=31000;inventory=[{...machine,state:'stopping'}];await advanceFlyRetirement(lifecycle,lifecyclePort);assert.deepEqual(actions,['stop']);
 inventory=[machine];await advanceFlyRetirement(lifecycle,lifecyclePort);assert.deepEqual(actions,['stop','machine']);
 clock=60999;inventory=[];await advanceFlyRetirement(lifecycle,lifecyclePort);assert.deepEqual(actions,['stop','machine']);
 clock=61000;await advanceFlyRetirement(lifecycle,lifecyclePort);assert.deepEqual(actions,['stop','machine','app']);
 console.log('FLY_MACHINE_STOP_REMOVE_THEN_APP=PASS');
 for(const m of [{...machine,id:'other'},{...machine,state:'unknown'},{...machine,config:{...machine.config,mounts:[{}]}}]){inventory=[m];await assert.rejects(()=>advanceFlyRetirement(row,lifecyclePort));}assert.deepEqual(actions,['stop','machine','app']);
 console.log('FLY_MACHINE_MUTATION_NEGATIVE_FENCES=PASS');
 const calls=[];const mutationApi=createFlyRetirementApi('FlyV1 fixture',async(url,opts)=>{calls.push([url,opts.method,opts.body]);return new Response(null,{status:204});});
 await mutationApi.stopMachine(name,machine.id);await mutationApi.destroyMachine(name,machine.id);
 assert.deepEqual(calls,[['https://api.machines.dev/v1/apps/'+name+'/machines/'+machine.id+'/stop','POST','{}'],['https://api.machines.dev/v1/apps/'+name+'/machines/'+machine.id,'DELETE',undefined]]);
 await assert.rejects(()=>mutationApi.destroyMachine(name,'../foreign'));assert.equal(calls.length,2);
 console.log('FLY_MACHINE_API_NO_FORCE_AND_EXACT_PATH=PASS');
 let recovery=structuredClone(row),recoveryClock=1000,recoveryMachines=[{...machine,state:'started'}],stops=0,removals=0;
 const recoveryPort={observe:async()=>({state:'present',app,machines:recoveryMachines}),checkpoint:async next=>{recovery.config=structuredClone(next);},now:()=>recoveryClock,
 stopMachine:async()=>{stops++;throw Error('lost stop response');},destroyMachine:async()=>{removals++;throw Error('lost removal response');},destroy:async()=>{throw Error('unexpected app deletion');}};
 await assert.rejects(()=>advanceFlyRetirement(recovery,recoveryPort));assert.equal(recovery.config.retirementAttemptedAt,1000);
 recovery=structuredClone(recovery);recoveryClock=2000;await advanceFlyRetirement(recovery,recoveryPort);assert.equal(stops,1);
 recoveryMachines=[machine];recoveryClock=31000;await assert.rejects(()=>advanceFlyRetirement(recovery,recoveryPort));assert.equal(removals,1);
 recovery=structuredClone(recovery);recoveryClock=32000;await advanceFlyRetirement(recovery,recoveryPort);assert.equal(removals,1);
 console.log('FLY_LOST_MACHINE_RESPONSES_REOBSERVED_AND_THROTTLED=PASS');


 observed={state:'present',app:{...app,id:'replacement'},machines:[machine]};await assert.rejects(()=>advanceFlyRetirement(current,port));assert.equal(mutations,1);
 console.log('FLY_REAPPEARANCE_AFTER_TERMINAL_EVIDENCE_DENIED=PASS');
 for(const a of [{...app,id:'replacement'},{...app,organization:{...app.organization,internal_numeric_id:999}},{...app,volume_count:1}]){
  current=structuredClone(row);observed={state:'present',app:a,machines:[machine]};await assert.rejects(()=>advanceFlyRetirement(current,port));
 }
 assert.equal(mutations,1);console.log('FLY_FOREIGN_IDENTITY_AND_VOLUME_DENIED=PASS');
 current=structuredClone(row);observed={state:'present',app,machines:[{...machine,id:'other'}]};await assert.rejects(()=>advanceFlyRetirement(current,port));assert.equal(mutations,1);
 console.log('FLY_FOREIGN_MACHINE_DENIED=PASS');
 current={...structuredClone(row),providerRef:null};observed={state:'absent'};await assert.rejects(()=>advanceFlyRetirement(current,port));assert.equal(mutations,1);console.log('FLY_UNPINNED_RETIREMENT_DENIED=PASS');
 for(const listing of [{total_apps:1,apps:[]},{total_apps:1,apps:[{id:app.id,name}]},{total_apps:1,apps:[{id:'new-id',name}]}]){
  const replies=[new Response(null,{status:404}),Response.json(listing)];const api=createFlyRetirementApi('FlyV1 fixture',async()=>replies.shift());await assert.rejects(()=>api.observe(name,{organizationSlug:'zoeskoul',appId:app.id}));
 }
 const replies=[new Response(null,{status:404}),Response.json({total_apps:1,apps:[{id:'unrelated',name:'unrelated'}]})];const api=createFlyRetirementApi('FlyV1 fixture',async()=>replies.shift());assert.deepEqual(await api.observe(name,{organizationSlug:'zoeskoul',appId:app.id}),{state:'absent'});
 console.log('FLY_ORGANIZATION_INVENTORY_ABSENCE_FENCE=PASS');
 await assert.rejects(()=>createFlyRetirementApi('FlyV1 fixture',async()=>new Response(null,{status:401})).observe(name,{organizationSlug:'zoeskoul',appId:app.id}));console.log('FLY_UNAUTHORIZED_OBSERVATION_DENIED=PASS');
 current={...structuredClone(row),config:{...config,retirementAbsentSince:1000}};now=2000;observed={state:'present',app:{...app,id:'replacement'},machines:[machine]};await assert.rejects(()=>advanceFlyRetirement(current,port));assert.equal(current.config.retirementAbsentSince,undefined);console.log('FLY_REAPPEARANCE_INVALIDATES_ABSENCE_EVIDENCE=PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
