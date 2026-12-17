import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {extname} from 'node:path';
registerHooks({resolve(specifier,context,next){
 if(specifier==='server-only')return {url:'data:text/javascript,export {}',shortCircuit:true};
 if(specifier.startsWith('./')&&context.parentURL?.endsWith('.ts')&&!extname(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {submitFreshZoeEditorCommand}=await import('../src/lib/build/zoeFreshEditorSubmission.ts');
const {getOrCreateAiBrowserAttempt}=await import('../src/lib/build/aiBrowserAttemptRecovery.ts');
const {readOwnedCurrentAgentAppliedRevision}=await import('../src/lib/build/zoeSavedRepairProvenance.ts');
const {matchesSavedRepairProvenance}=await import('../src/lib/build/zoeSavedRepairScope.ts');
const scope={savedVersion:5,paths:['src/b.tsx','src/a.tsx']};
const canonical={savedVersion:5,paths:['src/a.tsx','src/b.tsx']};
function fixture(overrides={}){
 const map=new Map(),calls=[];
 const storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const control={signal:new AbortController().signal,check(){},async fetchCommand(url,init,id){calls.push({url,id,body:JSON.parse(init.body)});return Response.json({ok:true,receipt:{executionId:id,submissionStatus:'queued'}},{status:202});}};
 return {calls,input:{storage,projectId:'project1',sourceVersion:5,prompt:'Repair compiler failure',previousInstructions:['prior'],conversation:[],autoApplyVerified:false,savedRepair:scope,control,stillCurrent:()=>true,...overrides}};
}
const missing=async()=>new Response(null,{status:404});
test('ordinary prompt uses existing journal without repair scope',async()=>{
 const {input,calls}=fixture({savedRepair:undefined});await submitFreshZoeEditorCommand(input,missing);
 assert.equal(calls.length,1);assert.equal(calls[0].body.body.savedRepair,undefined);assert.deepEqual(calls[0].body.body.previousInstructions,['prior']);
});
test('repair sends canonical scope and review-first authorization',async()=>{
 const {input,calls}=fixture();const receipt=await submitFreshZoeEditorCommand(input,missing);
 assert.equal(receipt.executionId,calls[0].id);assert.deepEqual(calls[0].body.body.savedRepair,canonical);assert.equal(calls[0].body.body.autoApplyVerified,false);assert.equal(calls[0].body.body.previousInstructions,undefined);
});
test('uncertain receipt retains exact scope, execution and original save permission',async()=>{
 const {input,calls}=fixture({autoApplyVerified:true});const original=input.control.fetchCommand;
 input.control.fetchCommand=async(...args)=>{await original(...args);throw Error('lost receipt');};
 await assert.rejects(submitFreshZoeEditorCommand(input,missing),/GENERATION_COMMAND_UNCONFIRMED/);
 input.control.fetchCommand=original;await submitFreshZoeEditorCommand({...input,autoApplyVerified:false,savedRepair:canonical},missing);
 assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
});
test('scope drift and old direct attempt cannot dispatch',async()=>{
 const {input,calls}=fixture();await submitFreshZoeEditorCommand(input,missing);
 await assert.rejects(submitFreshZoeEditorCommand({...input,savedRepair:{savedVersion:5,paths:['src/a.tsx']}},missing),/GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED/);
 assert.equal(calls.length,1);
 const old=fixture();await getOrCreateAiBrowserAttempt({...old.input,files:[]});
 await assert.rejects(submitFreshZoeEditorCommand(old.input,missing),/GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED/);assert.equal(old.calls.length,0);
});
test('invalid scope or stale editor does not dispatch',async()=>{
 const {input,calls}=fixture();await assert.rejects(submitFreshZoeEditorCommand({...input,savedRepair:{savedVersion:5,paths:['package.json']}},missing),/GENERATION_SUBMISSION_INVALID/);
 await assert.rejects(submitFreshZoeEditorCommand({...input,stillCurrent:()=>false},missing),/GENERATION_SUBMISSION_STALE/);assert.equal(calls.length,0);
});
test('server provenance denies widening, restored heads, duplicate or closed outcomes',async()=>{
 const query={userId:'owner1',projectId:'project1',sourceVersion:5};
 const row={meta:null,outcome:{format:1,sourceVersion:5,chatReceiptStored:true,repairProvenance:{previousSavedVersion:4,paths:canonical.paths,repairClosed:false}}};
 const read=rows=>readOwnedCurrentAgentAppliedRevision({$queryRaw:async(strings,...params)=>{assert.ok(params.includes('owner1'));assert.ok(params.includes('project1'));return rows;}},query);
 const result=await read([row]);assert.ok(matchesSavedRepairProvenance(canonical,result));assert.equal(matchesSavedRepairProvenance({...canonical,paths:['src/a.tsx']},result),false);
 assert.equal(await read([row,row]),null);assert.equal(await read([{...row,meta:{activeHistoryVersion:3,activeHistorySourceVersion:5}}]),null);
 assert.equal(matchesSavedRepairProvenance(canonical,await read([{...row,outcome:{...row.outcome,repairProvenance:{...row.outcome.repairProvenance,repairClosed:true}}}])),false);
 assert.equal(await read([{...row,outcome:{format:1,sourceVersion:5,chatReceiptStored:true}}]),null);
});
