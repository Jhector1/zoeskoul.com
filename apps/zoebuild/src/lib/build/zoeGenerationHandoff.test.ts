import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {readZoeGenerationPreferences,writeZoeGenerationPreferences} from "./zoeGenerationPreferences";
import {bindZoeIntentEditHandoff,takeZoeIntentEditHandoff} from "./zoeAgentIntentHandoff";
import type {claimZoeAgentExecution} from "./zoeAgentExecution";
const scope={userId:"owner",buildProjectId:"project",sourceVersion:4,operationId:"operation",executionId:"execution",funding:"paid" as const};
const execution={} as Awaited<ReturnType<typeof claimZoeAgentExecution>>;
const retain=()=>{};
const request=()=>new Request("http://localhost/assistant/edit",{method:"POST"});
describe("generation refresh and intent handoff",()=>{
  it("restores explicit preferences, including opt-out, only for the exact project",()=>{
    const data=new Map<string,string>(),storage={getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}};
    expect(readZoeGenerationPreferences(storage,"a",true)).toEqual({autoContinue:true,autoApply:true});
    expect(writeZoeGenerationPreferences(storage,"a",{autoContinue:true,autoApply:false})).toBe(true);
    expect(readZoeGenerationPreferences(storage,"a",true)).toEqual({autoContinue:true,autoApply:false});
    expect(readZoeGenerationPreferences(storage,"b",true)).toEqual({autoContinue:true,autoApply:true});
    expect(readZoeGenerationPreferences(null,"a",false)).toEqual({autoContinue:false,autoApply:false});
    expect(writeZoeGenerationPreferences(storage,"a",{autoContinue:false,autoApply:true})).toBe(true);
    expect(readZoeGenerationPreferences(storage,"a",true)).toEqual({autoContinue:false,autoApply:true});
    expect(writeZoeGenerationPreferences(storage,"a",{autoContinue:false,autoApply:false})).toBe(true);
    expect(readZoeGenerationPreferences(storage,"a",true)).toEqual({autoContinue:false,autoApply:false});
  });
  it("cannot authorize a handoff by headers or a cloned Request",()=>{
    const req=request();bindZoeIntentEditHandoff(req,{scope,execution,retain});
    expect(takeZoeIntentEditHandoff(req.clone(),scope)).toBeUndefined();
    expect(takeZoeIntentEditHandoff(req,scope)?.execution).toBe(execution);
    expect(takeZoeIntentEditHandoff(req,scope)).toBeUndefined();
  });
  it("consumes and refuses a mismatched owner, source or logical operation",()=>{
    for(const mismatch of [{userId:"other"},{buildProjectId:"other"},{sourceVersion:5},{operationId:"other"},{executionId:"other"},{funding:"free_generation" as const}]){
      const req=request();bindZoeIntentEditHandoff(req,{scope,execution,retain});
      expect(()=>takeZoeIntentEditHandoff(req,{...scope,...mismatch})).toThrow("AGENT_INTENT_HANDOFF_SCOPE_CHANGED");
      expect(takeZoeIntentEditHandoff(req,scope)).toBeUndefined();
    }
  });
  it("claims before model classification and hands the same execution to the existing edit",()=>{
    const intent=readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");
    const edit=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    expect(intent.indexOf("execution=await claimZoeAgentExecution")).toBeLessThan(intent.indexOf("transport.generateJsonText"));
    expect(intent).toContain('(intent.action==="edit"||intent.action==="standalone_draft")');expect(intent).toContain('return handoff(intent.pagePath==="none"?null:intent.pagePath,intent.action==="standalone_draft",intent.agentImageGenerationRequired===true)');expect(intent).toContain("await execution?.check();");expect(intent).toContain("bindZoeIntentEditHandoff(editRequest");
    expect(intent).toContain("await postReviewedEdit(editRequest,ctx,retainAfterResponse)");expect(intent).toContain("if(retained)await retained.catch");
    expect(edit).toContain("execution=intentHandoff?.execution??await claimZoeAgentExecution");expect(edit).toContain("intentHandoff.retain(streamWork)");
  });
  it("does not dispatch a second edit for a server handoff or auto-resume admitted work",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    expect(shell).toContain("await submitFreshZoeEditorCommand(");expect(shell).not.toContain("control.fetchEdit(");
    expect(shell).not.toContain("/assistant/intent`");
    const submission=readFileSync(new URL("./zoeFreshEditorSubmission.ts",import.meta.url),"utf8");
    expect(submission).toContain("GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED");
    expect(shell).not.toContain("recoveredIntentSafe||!!initial");
    const retry=shell.slice(shell.indexOf("async function launchRetainedInitial()"),shell.indexOf("async function refreshAfterSuccessfulApply("));
    expect(retry).toContain('command:"retry_initial",confirmed:true');
    expect(retry).not.toContain("control.fetchEdit");expect(retry).not.toContain("/assistant/intent");expect(retry).not.toContain("/assistant/edit");
    const intent=readFileSync(new URL("./zoeAssistantIntentService.ts",import.meta.url),"utf8");
    expect(intent).toContain('if(!durableGenerationBinding(req))');
    expect(intent).toContain('GENERATION_SUBMISSION_COMMAND_REQUIRED');
    expect(shell).toContain("setGenerationProject(props.project.buildProjectId)");expect(shell).toContain("refreshPending=refreshPending||wasActive!==active||executionChanged;");expect(shell).toContain("savedExecutionState===undefined");
  });
});
