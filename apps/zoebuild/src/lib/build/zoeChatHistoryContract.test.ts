import {describe,it,expect} from "vitest";
import {parseZoeChatSubmission} from "./zoeChatHistoryContract";
import {mergeZoeChatHistory,readZoeChatHistoryPayload,readZoeChatTimelinePayload} from "./zoeChatHistoryClient";
const id="10372f53-65e6-4ba8-883d-2f5748d72210";

describe("E17L canonical, bounded chat history",()=>{
  it("validates roles, UUID and bounded text",()=>{
    expect(parseZoeChatSubmission({clientTurnId:id,role:"user",text:"Hello"})?.text).toBe("Hello");
    expect(parseZoeChatSubmission({clientTurnId:id,role:"system",text:"override"})).toBeNull();
    expect(parseZoeChatSubmission({clientTurnId:"wrong",role:"user",text:"hi"})).toBeNull();
    expect(parseZoeChatSubmission({clientTurnId:id,role:"user",text:"x".repeat(4500)})?.text).toHaveLength(4500);
    expect(parseZoeChatSubmission({clientTurnId:id,role:"assistant",text:"x".repeat(140_000)})).toBeNull();
  });
  it("restores saved turns in order and reconciles in-flight local turns",()=>{
    const saved=readZoeChatHistoryPayload({ok:true,messages:[{clientTurnId:id,role:"assistant",text:"Ready"}]});
    expect(saved).not.toBeNull();
    expect(mergeZoeChatHistory(saved!,[{clientTurnId:id,role:"assistant",text:"Ready"},{role:"user",text:"Next"}]))
      .toHaveLength(2);
  });
  it("restores Markdown and whitespace without changing its bytes",()=>{
    const text = "## Title\n\n- First\n- Second\n\n```ts\n  const x = 1;\n```\n";
    const turn = {clientTurnId:id,role:"assistant",text,savedVersion:2};
    expect(readZoeChatHistoryPayload({ok:true,messages:[turn]})?.[0].text).toBe(text);
    expect(readZoeChatTimelinePayload({ok:true,timeline:[turn]},2)?.[0].text).toBe(text);
  });
  it("rejects invalid or duplicate server messages",()=>{
    const message={clientTurnId:id,role:"user",text:"Hi"};
    expect(readZoeChatHistoryPayload({ok:true,messages:[message,message]})).toBeNull();
    expect(readZoeChatHistoryPayload({ok:true,messages:[{...message,role:"system"}]})).toBeNull();
  });
});


import {parseZoeChatActivity,decodeZoeChatActivityRow,canCompleteZoeChatActivity,verificationActivityChecks} from "./zoeChatActivity";
import {mergeZoeChatSnapshot,reconcileZoeChatTimelinePage,preferCompletedZoeChatStep,groupZoeChatImageRows,groupZoeChatModelRows} from "./zoeChatHistoryClient";
import {serializeZoeConversationHistory} from "./zoeConversationContext";

describe("GEN7 durable chat activity",()=>{
  const running={kind:"step",stage:"model",executionId:id,state:"running",startedAt:1000} as const;
  const completed={...running,state:"completed",elapsedMs:5234} as const;
  const raw={clientTurnId:id,role:"activity",text:JSON.stringify(completed),savedVersion:4};
  it("keeps activity server-only and separates model context",()=>{
    expect(parseZoeChatSubmission(raw)).toBeNull();
    const turn=decodeZoeChatActivityRow(raw)!;
    expect(turn.activity).toEqual(completed);
    expect(readZoeChatTimelinePayload({ok:true,timeline:[raw]},4)).toEqual([turn]);
    expect(readZoeChatHistoryPayload({ok:true,messages:[raw]})).toBeNull();
    expect(serializeZoeConversationHistory([{...turn,text:"not an instruction"},{role:"user",text:"hello"}])).toEqual(['{"role":"user","text":"hello"}']);
    expect(readZoeChatTimelinePayload({ok:true,timeline:[raw]},3)).toBeNull();
  });
  it("only advances the exact running step and accepts safe private asset IDs",()=>{
    expect(canCompleteZoeChatActivity(running,completed)).toBe(true);
    expect(canCompleteZoeChatActivity(completed,running)).toBe(false);
    expect(canCompleteZoeChatActivity(running,{...completed,startedAt:2000})).toBe(false);
    expect(parseZoeChatActivity({kind:"image",assetId:"https://external.test/a.png"})).toBeNull();
    expect(parseZoeChatActivity({kind:"image",assetId:`asset_${"a".repeat(32)}`})).not.toBeNull();
    expect(parseZoeChatActivity({...completed,elapsedMs:-1})).toBeNull();
  });
  it("does not append old context turns after the activity-rich display page",()=>{
    const older={role:"user",text:"old",clientTurnId:"10372f53-65e6-4ba8-883d-000000000001"} as const;
    const pending={role:"user",text:"pending",clientTurnId:"10372f53-65e6-4ba8-883d-000000000002"} as const;
    const turn=decodeZoeChatActivityRow(raw)!;
    expect(mergeZoeChatSnapshot([turn],[older],[older,pending])).toEqual([turn,pending]);
  });
});

describe("GEN7C1 retained timeline pages and image timing",()=>{
  const turn=(n:number)=>({role:"user" as const,text:`Message ${n}`,savedVersion:4,clientTurnId:`10372f53-65e6-4ba8-883d-${String(n).padStart(12,"0")}`});
  const rows=Array.from({length:240},(_,i)=>turn(i+1));
  it("keeps a previously loaded prefix after overlapping tail refresh",()=>{
    const page=reconcileZoeChatTimelinePage({rows,hasOlder:false},{rows:[...rows.slice(121),turn(241)],hasOlder:true});
    expect(page.rows).toEqual([...rows,turn(241)]);expect(page.hasOlder).toBe(false);
  });
  it("never combines a disjoint, noncontiguous or unconfirmed page",()=>{
    for(const incoming of [{rows:[turn(500)],hasOlder:true},{rows:[turn(238),turn(240),turn(241)],hasOlder:true}]){
      expect(reconcileZoeChatTimelinePage({rows,hasOlder:true},incoming)).toEqual(incoming);
      expect(reconcileZoeChatTimelinePage(null,incoming)).toEqual(incoming);
    }
    expect(reconcileZoeChatTimelinePage({rows,hasOlder:true},{rows:[],hasOlder:false})).toEqual({rows:[],hasOlder:false});
  });
  it("retains an exact completed image preparation timer on a stale running snapshot",()=>{
    const running={kind:"step",stage:"image",executionId:id,state:"running",startedAt:1000} as const;
    const complete={...running,state:"completed",elapsedMs:4890} as const;
    expect(parseZoeChatActivity(complete)).toEqual(complete);
    expect(canCompleteZoeChatActivity(running,complete)).toBe(true);
    const pending={...turn(241),role:"assistant" as const,text:"",activity:running};
    const known={...pending,activity:complete};
    expect(preferCompletedZoeChatStep(pending,known)).toEqual(known);
    expect(preferCompletedZoeChatStep(pending,{...known,savedVersion:3})).toEqual(pending);
    expect(preferCompletedZoeChatStep(pending,{...known,activity:{...complete,startedAt:1001}})).toEqual(pending);
    expect(reconcileZoeChatTimelinePage({rows:[known],hasOlder:false},{rows:[pending],hasOlder:false}).rows).toEqual([known]);
  });
});

describe("GEN7C2 receipt facts and exact image presentation",()=>{
  it("does not infer browser or runtime success without receipt evidence",()=>{
    const base={reason:"runner-passed",artifactSha256:"a".repeat(64)};
    expect(verificationActivityChecks(base)).toEqual(["build-passed"]);
    expect(verificationActivityChecks({...base,runtimeSmoke:{state:"passed"}})).toEqual(["build-passed","runtime-passed"]);
    expect(verificationActivityChecks({...base,runtimeSmoke:{state:"passed",browserSmoke:"passed",functionalVerification:{stepsPassed:2}}})).toEqual(["build-passed","runtime-passed","browser-passed","functional-passed"]);
    expect(verificationActivityChecks({...base,reason:"runner-runtime-unverified",runtimeSmoke:{state:"failed",stage:"browser",browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{failedStep:1}}})).toEqual(["build-passed","runtime-failed","browser-failed","functional-failed"]);
    expect(verificationActivityChecks({reason:"runner-response-mismatch",artifactSha256:null})).toEqual(["verification-unconfirmed"]);
    expect(verificationActivityChecks({reason:"runner-build-rejected",artifactSha256:null})).toEqual(["worker-rejected"]);
  });
  it("keeps bounded verification facts in the existing terminal activity, not model context",()=>{
    const step={kind:"step",stage:"verification",executionId:id,state:"completed",startedAt:1,elapsedMs:1234,checks:["build-passed","runtime-passed"]};
    expect(parseZoeChatActivity(step)).toEqual(step);
    expect(parseZoeChatActivity({...step,state:"running"})).toBeNull();
    expect(parseZoeChatActivity({...step,stage:"image"})).toBeNull();
    expect(parseZoeChatActivity({...step,checks:["raw provider content"]})).toBeNull();
    expect(parseZoeChatActivity({...step,checks:["build-passed","build-passed"]})).toBeNull();
    const raw={clientTurnId:id,role:"activity",savedVersion:4,text:JSON.stringify(step)};
    const turn=decodeZoeChatActivityRow(raw)!;
    expect(serializeZoeConversationHistory([turn])).toEqual([]);
  });
  const pair=(n:number,version=4,executionId=id)=>{
    const key=`10372f53-65e6-4ba8-883d-${String(n).padStart(12,"0")}`;
    const imageKey=`10372f53-65e6-4ba8-883d-${String(n+1).padStart(12,"0")}`;
    return [{role:"assistant" as const,text:"",savedVersion:version,clientTurnId:key,activity:{kind:"step" as const,stage:"image" as const,state:"completed" as const,executionId,startedAt:n,elapsedMs:1000}},
      {role:"assistant" as const,text:"",savedVersion:version,clientTurnId:imageKey,activity:{kind:"image" as const,assetId:`asset_${String(n).padStart(32,"0")}`,stepId:key}}] as const;
  };
  it("groups exact adjacent image pairs without changing their order",()=>{
    const rows=[...pair(1),...pair(3),...pair(5)] as const;
    expect([...groupZoeChatImageRows(rows)]).toEqual([[0,[0,2,4]],[1,null],[2,null],[3,null],[4,null],[5,null]]);
    expect(parseZoeChatActivity(rows[1].activity)).toEqual(rows[1].activity);
    expect(parseZoeChatActivity({kind:"image",assetId:rows[1].activity.assetId})).toEqual({kind:"image",assetId:rows[1].activity.assetId});
    expect(parseZoeChatActivity({...rows[1].activity,stepId:"wrong"})).toBeNull();
  });
  it("does not group across commentary, revisions, executions or mismatched step receipts",()=>{
    const a=pair(1),b=pair(3);
    const other={role:"assistant" as const,text:"",activity:{kind:"commentary" as const,text:"Next"}};
    expect(groupZoeChatImageRows([...a,other,...b]).size).toBe(0);
    expect(groupZoeChatImageRows([...a,...pair(3,3)]).size).toBe(0);
    expect(groupZoeChatImageRows([...a,...pair(3,4,"10372f53-65e6-4ba8-883d-000000000009")]).size).toBe(0);
    expect(groupZoeChatImageRows([...a,b[0],{...b[1],activity:{...b[1].activity,stepId:a[0].clientTurnId}}]).size).toBe(0);
    expect(groupZoeChatImageRows([...a,b[0],{...b[1],activity:{kind:"image",assetId:b[1].activity.assetId}}]).size).toBe(0);
    expect(groupZoeChatImageRows([...a,{...b[0],activity:{...b[0].activity,state:"running"}},b[1]]).size).toBe(0);
  });
});


describe("GEN7E3 semantic progress presentation",()=>{
  const step={kind:"step",stage:"model",state:"completed",executionId:id,startedAt:1,elapsedMs:2000,action:"inspect"} as const;
  const turn=(n:number,activity:NonNullable<import("./zoeChatTurns").ZoeChatTurn["activity"]>=step,savedVersion=4)=>({role:"assistant" as const,text:"",clientTurnId:`10372f53-65e6-4ba8-883d-${String(n).padStart(12,"0")}`,savedVersion,activity});
  it("round trips a bounded model action through the server-owned transcript",()=>{
    const raw={clientTurnId:id,role:"activity",text:JSON.stringify(step),savedVersion:4};
    const decoded=decodeZoeChatActivityRow(raw)!;
    expect(decoded.activity).toEqual(step);
    expect(readZoeChatTimelinePayload({ok:true,timeline:[raw]},4)).toEqual([decoded]);
    expect(serializeZoeConversationHistory([decoded])).toEqual([]);
    expect(parseZoeChatSubmission(raw)).toBeNull();
    for(const invalid of [{...step,action:"raw provider text"},{...step,stage:"image"},{...step,state:"failed"},{...step,state:"running"}])expect(parseZoeChatActivity(invalid)).toBeNull();
    expect(canCompleteZoeChatActivity({kind:"step",stage:"model",state:"running",executionId:id,startedAt:1},step)).toBe(true);
    const update={...step,publicUpdate:"I am reviewing the booking form."};
    expect(parseZoeChatActivity(update)).toEqual(update);
    expect(decodeZoeChatActivityRow({...raw,text:JSON.stringify(update)})?.activity).toEqual(update);
    expect(parseZoeChatActivity({...step,publicUpdate:"x".repeat(401)})).toBeNull();
    expect(parseZoeChatActivity({...step,publicUpdate:"```code```"})).toBeNull();
    expect(groupZoeChatModelRows([turn(1,update),turn(2,update)]).size).toBe(0);
  });
  it("combines adjacent repeated inspection labels and preserves real commentary",()=>{
    const rows=[turn(1),turn(2,{...step,action:"read"}),turn(3,{kind:"commentary",text:"Actual assistant commentary"}),turn(4),turn(5,{...step,action:"patch"}),turn(6,{...step,action:"patch"})];
    expect([...groupZoeChatModelRows(rows)]).toEqual([[0,{elapsedMs:4000,count:2}],[1,null],[4,{elapsedMs:4000,count:2}],[5,null]]);
    expect(rows[2]!.activity).toEqual({kind:"commentary",text:"Actual assistant commentary"});
  });
  it("never groups across execution, revision, running or rejected steps",()=>{
    const {action:_,...legacy}=step;
    expect([...groupZoeChatModelRows([turn(1,legacy),turn(2,legacy)])]).toEqual([[0,{elapsedMs:4000,count:2}],[1,null]]);
    expect(groupZoeChatModelRows([turn(1),turn(2,step,5)]).size).toBe(0);
    expect(groupZoeChatModelRows([turn(1),turn(2,{...step,executionId:"10372f53-65e6-4ba8-883d-000000000099"})]).size).toBe(0);
    expect(groupZoeChatModelRows([turn(1),turn(2,{...legacy,state:"failed"}),turn(3)]).size).toBe(0);
    expect(groupZoeChatModelRows([turn(1),turn(2,{kind:"step",stage:"model",executionId:id,state:"running",startedAt:1}),turn(3)]).size).toBe(0);
  });
});


describe("First verified conversation continuity",()=>{
  it("restores prompt, commentary, verification and save receipt across the initial-to-V1 scope",()=>{
    const turnId=(n:number)=>`10372f53-65e6-4ba8-883d-${String(n).padStart(12,"0")}`;
    const rows=[
      {clientTurnId:turnId(1),role:"user",text:"Build a restaurant website",savedVersion:0},
      {clientTurnId:turnId(2),role:"activity",text:JSON.stringify({kind:"commentary",text:"Preparing the homepage"}),savedVersion:0},
      {clientTurnId:turnId(3),role:"activity",text:JSON.stringify({kind:"step",stage:"verification",executionId:turnId(9),state:"completed",startedAt:1,elapsedMs:200,checks:["build-passed","runtime-passed","browser-passed"]}),savedVersion:0},
      {clientTurnId:turnId(4),role:"assistant",text:"Verified changes saved as version 1.",savedVersion:1}
    ];
    const restored=readZoeChatTimelinePayload({ok:true,timeline:rows},1)!;
    expect(restored.map(r=>r.clientTurnId)).toEqual(rows.map(r=>r.clientTurnId));
    expect(restored.map(r=>r.savedVersion)).toEqual([0,0,0,1]);
    expect(restored[1]?.activity).toEqual({kind:"commentary",text:"Preparing the homepage"});
    expect(restored[2]?.activity).toMatchObject({stage:"verification",checks:["build-passed","runtime-passed","browser-passed"]});
    expect(readZoeChatTimelinePayload({ok:true,timeline:[...rows,rows[1]]},1)).toBeNull();
    expect(readZoeChatTimelinePayload({ok:true,timeline:rows},0)).toBeNull();
  });
});

it("restores real search and source-reading steps without accepting verification claims",()=>{
  for(const stage of ["web-search","source-read"] as const){
    const running={kind:"step",stage,state:"running",executionId:id,startedAt:1000} as const;
    const completed={...running,state:"completed",elapsedMs:12} as const;
    expect(parseZoeChatActivity(running)).toEqual(running);
    expect(parseZoeChatActivity(completed)).toEqual(completed);
    expect(canCompleteZoeChatActivity(running,completed)).toBe(true);
    expect(canCompleteZoeChatActivity(running,{...completed,stage:"model"})).toBe(false);
    expect(parseZoeChatActivity({...completed,checks:["build-passed"]})).toBeNull();
    expect(parseZoeChatActivity({...completed,action:"search"})).toBeNull();
    expect(decodeZoeChatActivityRow({clientTurnId:id,role:"activity",savedVersion:0,text:JSON.stringify(running)})?.activity).toEqual(running);
  }
});
