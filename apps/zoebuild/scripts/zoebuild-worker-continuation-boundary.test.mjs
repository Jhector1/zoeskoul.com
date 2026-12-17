import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,existsSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const source=(path)=>readFileSync(new URL(path,import.meta.url),"utf8");
const lib="../src/lib/build/";
const routes="../src/app/api/build/projects/[buildProjectId]/assistant/";
const before=(text,first,second)=>{
  assert.ok(text.includes(first),first);assert.ok(text.includes(second),second);
  assert.ok(text.indexOf(first)<text.indexOf(second),first);
};
test("web adapters expose controls only, not generation",()=>{
  for(const name of ["intent","answer"])assert.equal(existsSync(new URL(routes+name+"/route.ts",import.meta.url)),false);
  const route=source(routes+"edit/route.ts");
  assert.ok(route.includes("return stopZoeEdit(req,ctx)"));
  assert.doesNotMatch(route,/executeZoeEdit|after\(work\)|rejectWebAssistantRetention/);
  const edit=source(lib+"zoeAssistantEditService.ts");
  const stop=edit.slice(edit.indexOf("export async function stopZoeEdit"),edit.indexOf("export async function readZoeEdit"));
  assert.ok(stop.includes("enforceSameOriginPost(req)"));
  assert.ok(stop.includes("loadCurrentBuildAccessSnapshot(req, {requireAuthority:true})"));
  assert.ok(stop.includes("await stopZoeAgentExecution"));
  assert.doesNotMatch(stop,/claimZoeAgentExecution|generateJsonText|executeZoeEdit/);
});
test("all unbound generation is rejected before execution ownership",()=>{
  const intent=source(lib+"zoeAssistantIntentService.ts"),edit=source(lib+"zoeAssistantEditService.ts"),admission=source(lib+"zoeGenerationAdmission.ts"),answer=source(lib+"zoeAssistantAnswerService.ts");
  for(const [name,text] of [["Intent",intent],["Edit",edit]]){
    const entry=text.slice(text.indexOf(`export async function executeZoe${name}`));
    before(entry,"if(!durableGenerationBinding(req))return","loadCurrentBuildAccessSnapshot");
  }
  before(answer,"if(!durableGenerationBinding(req)||!executionFence)","loadCurrentBuildAccessSnapshot(req");
  before(admission,"if(!bound||input.body.autoContinue!==true)throw","await bound.ownership.check()");
  assert.doesNotMatch(admission,/acquireZoeGenerationOwnership/);
});
// Run the actual admission function with instrumented dependencies. No database,
// provider, or network calls are necessary to test the exclusion boundary.
test("admission denies unbound, noncontinuing and wrong-scope requests; accepts only checked worker ownership",async()=>{
  let checks=0,mints=0,binding;
  const code=stripTypeScriptTypes(source(lib+"zoeGenerationAdmission.ts")).replace(/^import .*;$/gm,"");
  const transformed=code.replace("export async function acquireGenerationAdmission","async function acquireGenerationAdmission");
  const make=new Function("durableGenerationBinding","generationGrantForRequest","ZoeAgentExecutionError",transformed+"\nreturn acquireGenerationAdmission;");
  const req=new Request("https://fixture.invalid",{method:"POST"});
  const scope={rowId:"row",userId:"owner",projectId:"p",operationId:"op",sourceVersion:1};
  const input={...scope,route:"edit",body:{autoContinue:true},funding:"paid"};
  const ownership={projectId:"p",check:async()=>{checks++;}};
  const sealed={format:1};
  const admit=make(r=>r===req?binding:undefined,()=>{mints++;return sealed;},Error);
  await assert.rejects(admit(req,input),/AGENT_EXECUTION_SCOPE_CHANGED/);
  await assert.rejects(admit(req,{...input,body:{autoContinue:false}}),/AGENT_EXECUTION_SCOPE_CHANGED/);
  binding={scope,grant:{funding:"paid"},ownership,priorRunning:false};
  await assert.rejects(admit(req,{...input,body:{autoContinue:false}}),/AGENT_EXECUTION_SCOPE_CHANGED/);
  await assert.rejects(admit(req,{...input,userId:"other"}),/AGENT_EXECUTION_SCOPE_CHANGED/);
  await assert.rejects(admit(req,{...input,sourceVersion:2}),/AGENT_EXECUTION_SCOPE_CHANGED/);
  await assert.rejects(admit(req,{...input,funding:"free_generation"}),/AGENT_EXECUTION_SCOPE_CHANGED/);
  assert.equal(checks,0);assert.equal(mints,0);
  const result=await admit(req,input);
  assert.equal(result.ownership,ownership);assert.equal(result.supervisorOwned,true);assert.equal(result.continuationGrant,sealed);assert.equal(result.queueOf,"row");
  binding={...binding,priorRunning:true};
  const recovered=await admit(req,input);assert.equal(recovered.recoveryOf,"row");assert.equal(recovered.queueOf,undefined);
  assert.equal(checks,2);assert.equal(mints,2);
});
test("worker retains intent handoff and direct edit streams",()=>{
  const intent=source(lib+"zoeAssistantIntentService.ts"),edit=source(lib+"zoeAssistantEditService.ts"),supervisor=source(lib+"zoeGenerationSupervisor.ts");
  assert.ok(intent.includes("if(continueRequested)retainAfterResponse"));
  assert.ok(intent.includes("if(retained)await retained.catch"));
  assert.ok(edit.includes("intentHandoff.retain(streamWork)"));
  assert.ok(edit.includes("else retainAfterResponse(async()=>{await streamWork;});"));
  assert.ok(!edit.includes("!durableGenerationBinding(req))retainAfterResponse"));
  before(supervisor,"bindDurableGenerationRequest(request","await execute(request,ctx");
  assert.ok(supervisor.includes("await Promise.allSettled(retained)"));
});
test("existing observation, stop and reviewed apply controls remain",()=>{
  const route=source(routes+"edit/route.ts");
  assert.ok(route.includes("return readZoeEdit(req,ctx)"));
  assert.ok(route.includes("return applyZoeEdit(req,ctx)"));
  const shell=source("../src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
  assert.ok(shell.includes("return submitFreshEditorCommand(submission,resumed,onAccepted,repair,automaticRepair)"));
  assert.ok(!shell.includes("/assistant/intent`"));
  assert.ok(!shell.includes("control.fetchEdit("));
});
