import {describe,it,expect} from "vitest";
import {publicZoeActivityText,zoeProviderHoldMessage} from "./zoePublicActivityText";
import {groupZoeChatModelRows} from "./zoeChatHistoryClient";
import type {ZoeChatTurn} from "./zoeChatTurns";
import {readFileSync} from "node:fs";
describe("GEN9J2 progress presentation",()=>{
  it("filters structured actions and code before truncation",()=>{
    for(const text of ['{"kind":"stage","edits":[]}', 'Preparing files. {"edits":[{"path":"src/index.ts"}]}', '```tsx\nconst x=1;\n```','import {a} from "b";','Preparing changes\nexport function save() {}','CREATE TABLE inventory (id int);','model Product {','<div>Source</div>','DATABASE_URL=postgresql://user:password@host/db','x'.repeat(801)+' {"patches":[]}'])expect(publicZoeActivityText(text)).toBeUndefined();
    expect(publicZoeActivityText("Preparing authentication and inventory tables.")).toBe("Preparing authentication and inventory tables.");
    expect(publicZoeActivityText("x".repeat(1000))).toHaveLength(800);
    expect(publicZoeActivityText("Checking  styles\n and  layout")).toBe("Checking  styles\n and  layout");
  });
  it("keeps held usage uncertain and never instructs blind resume",()=>{
    const message=zoeProviderHoldMessage(6);expect(message).toContain("6 generated file(s)");expect(message).toContain("may still have a credit reservation");expect(message).not.toContain("Resume");expect(zoeProviderHoldMessage(0)).not.toContain("0 generated");
  });
  it("compacts identical adjacent outcomes without treating interruptions as success",()=>{
    const row=(i:number,state:"failed"|"completed"|"rejected",savedVersion=2):ZoeChatTurn=>({role:"assistant",text:"",clientTurnId:String(i),savedVersion,activity:{kind:"step",stage:"model",executionId:"10372f53-65e6-4ba8-883d-2f5748d72210",state,startedAt:1000+i,elapsedMs:1000}});
    const rows=[row(1,"failed"),row(2,"failed"),row(3,"completed"),row(4,"rejected"),row(5,"rejected",3)];
    expect([...groupZoeChatModelRows(rows)]).toEqual([[0,{elapsedMs:2000,count:2}],[1,null]]);
    expect(rows[0]!.activity).toMatchObject({state:"failed"});
  });
  it("uses distinct presentation identities without altering the metering ordinal",()=>{
    const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    expect(route).toContain('model:${stepIndex}:${modelActivityOrdinal++}');
    expect(route).toContain('purpose:"edit",stepIndex,beforeReserve:recheckFundingAuthority');
    expect(route).toContain('preflightRejected=isZoeAgentContextPreflightRejection(error)');
    expect(route).toContain('preflightRejected?"rejected":"failed"');
  });
});

describe("V1 concise progress authority",()=>{
  it("keeps metering callback admission and journals only structured model updates",()=>{
    const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    expect(route).toContain("const onReasoningSummaryDelta=()=>{};");
    expect(route).toContain("const onCommentaryMessage=async()=>{};");
    expect(route).toContain("beforeReserve:recheckFundingAuthority,onCommentaryMessage,onReasoningSummaryDelta");
    expect(route).toContain("action.publicUpdate.length<=240");
    expect(route).toContain("readZoeProjectAgentActivityAction(output.text");
    expect(route).not.toContain("createZoePublicSummaryActivity");
    expect(route).not.toContain('send("reasoning"');
    expect(route).not.toContain("reasoningSummary:");
    expect(route).not.toContain(":public-summary:");
    expect(route).toContain("Database migrations, isolated connectivity, runtime and basic browser rendering passed.");
  });
});
