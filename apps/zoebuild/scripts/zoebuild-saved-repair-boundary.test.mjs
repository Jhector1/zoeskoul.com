import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readZoeSavedRepairScope,savedRepairAllowsEdits,assertSavedRepairCheckpoint} from '../src/lib/build/zoeSavedRepairScope.ts';
import {savedGenerationResumeOptions} from '../src/lib/build/zoeSavedGenerationTasks.ts';
const scope={savedVersion:2,paths:['src/Cart.tsx','src/routes/index.tsx']};
const draft={savedRepair:scope,requestedPage:null,state:{stagedEdits:[{path:'src/Cart.tsx',create:false}]}};
test('canonical scope is bounded, sorted and revision-specific',()=>{
 assert.deepEqual(readZoeSavedRepairScope({...scope,paths:[...scope.paths].reverse()},3),scope);
 for(const v of [0,-1,NaN,Infinity,1,2.5]) assert.equal(readZoeSavedRepairScope(scope,v),null);
 for(const p of ['package.json','src/../package.json','src/.env','src/a/./B.tsx','src/a\\b.tsx','src//x.tsx','src/a\0.tsx'])assert.equal(readZoeSavedRepairScope({...scope,paths:[p]},3),null);
 for(const v of [{...scope,paths:[]},{...scope,paths:['src/A.tsx','src/A.tsx']},{...scope,extra:true},{...scope,paths:Array.from({length:65},(_,i)=>`src/X${i}.tsx`)}])assert.equal(readZoeSavedRepairScope(v,3),null);
});
test('scope never permits new or unrelated source files',()=>{
 assert.equal(savedRepairAllowsEdits(scope,draft.state.stagedEdits),true);
 for(const edits of [[{path:'src/Other.tsx',create:false}],[{path:'src/Cart.tsx',create:true}],[{path:'src/Cart.tsx'},{path:'src/Cart.tsx'}]])assert.equal(savedRepairAllowsEdits(scope,edits),false);
});
test('restored checkpoint rejects privilege escalation and widening',()=>{
 assert.doesNotThrow(()=>assertSavedRepairCheckpoint(draft,3));
 for(const d of [{...draft,requestedPage:'/'},{...draft,placementReceipt:{}},{...draft,savedRepair:{...scope,paths:[...scope.paths].reverse()}},...['sourceScope','mediaReuse','mediaGeneration','mediaOptimization','pendingImage','shopifyDiscoveryBinding','shopifyApproval','shopifyMediaApproval'].map(k=>({...draft,state:{...draft.state,[k]:true}})),{...draft,state:{stagedEdits:[{path:'src/Other.tsx'}]}}])assert.throws(()=>assertSavedRepairCheckpoint(d,3),/SAVED_REPAIR_SCOPE_CHANGED/);
});
test('explicit repair resume remains review-first, never enables media upgrade',()=>{
 const task={ok:true,resume:{sourceVersion:3,sourceScope:'ordinary',savedRepair:true}};
 assert.deepEqual(savedGenerationResumeOptions(task,3,{autoContinue:true,autoApply:true,upgradeExistingMedia:false}),{autoContinue:true});
 assert.equal(savedGenerationResumeOptions(task,3,{autoContinue:true,autoApply:true,upgradeExistingMedia:true}),null);
 assert.equal(savedGenerationResumeOptions(task,4,{autoContinue:true,autoApply:true,upgradeExistingMedia:false}),null);
});
test('repair is routed to existing worker and guarded at checkpoint and commit boundaries',()=>{
 const read=name=>readFileSync(new URL(`../src/lib/build/${name}.ts`,import.meta.url),'utf8');
 assert.match(read('zoeGenerationSubmission'),/route:savedRepair\?"edit":"intent"/);
 assert.match(read('zoeGenerationSupervisor'),/checkpoint\.draft\.savedRepair/);
 assert.match(read('zoeAgentCheckpointStore'),/assertSavedRepairCheckpoint\(draft,scope\.sourceVersion\)/);
 assert.match(read('zoeAssistantEditService'),/savedRepairAllowsEdits\(task\.draft\.savedRepair/);
 assert.match(read('zoeRetainedResumeCommand'),/checkpoint\.draft\.savedRepair&&input\.autoApplyVerified&&!input\.approvalOnly/);
});
