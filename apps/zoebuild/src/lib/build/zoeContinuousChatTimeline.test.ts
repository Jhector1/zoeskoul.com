import {describe,expect,it} from "vitest";
import {readZoeChatTimelinePayload,readZoeChatHistoryPayload,mergeZoeChatHistory} from "./zoeChatHistoryClient";
import {readFileSync} from "node:fs";

const turn=(n:number,savedVersion:number,role:"user"|"assistant"="user")=>({
  clientTurnId:`10372f53-65e6-4ba8-883d-${String(n).padStart(12,"0")}`,
  role,text:`Message ${n}`,savedVersion,
});
const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
const page=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/page.tsx",import.meta.url),"utf8");

describe("Selected-version transcript",()=>{
  it("keeps earlier turns in order while AI context remains selected-version scoped",()=>{
    const first=turn(1,13), proposal=turn(2,13,"assistant"), receipt=turn(3,14,"assistant");
    const payload={ok:true,messages:[receipt],timeline:[first,proposal,receipt]};
    expect(readZoeChatTimelinePayload(payload,14)).toEqual([first,proposal,receipt]);
    expect(readZoeChatHistoryPayload(payload)).toEqual([{clientTurnId:receipt.clientTurnId,role:receipt.role,text:receipt.text}]);
  });
  it("rejects later-version turns despite a higher internal CAS token",()=>{
    const older=turn(1,13), later=turn(2,15,"assistant"), newTurn=turn(3,13);
    const payload={ok:true,messages:[older,newTurn],timeline:[older,later,newTurn]};
    expect(readZoeChatTimelinePayload(payload,13)).toBeNull();
    expect(readZoeChatTimelinePayload({...payload,timeline:[older,newTurn]},13)).toEqual([older,newTurn]);
    expect(readZoeChatHistoryPayload(payload)?.map(t=>t.clientTurnId)).toEqual([older.clientTurnId,newTurn.clientTurnId]);
  });
  it("rejects malformed, future, duplicate and oversized timelines",()=>{
    const t=turn(1,14);
    expect(readZoeChatTimelinePayload({ok:true,timeline:[{...t,savedVersion:0}]},14)).toEqual([{...t,savedVersion:0}]);
    for(const timeline of [null,[{...t,savedVersion:-1}],[{...t,savedVersion:15}],[{...t,savedVersion:"14"}],
      [t,t],[{...t,role:"system"}],Array.from({length:121},(_,n)=>turn(n,14))])
      expect(readZoeChatTimelinePayload({ok:true,timeline},14)).toBeNull();
  });
  it("deduplicates server and pending messages by immutable ID",()=>{
    const saved=turn(1,13), pending=turn(2,14);
    expect(mergeZoeChatHistory([saved],[saved,pending])).toEqual([saved,pending]);
  });
  it("retains stable keys, selected context, and isolates navigation to another project",()=>{
    expect(shell).toContain('key={message.clientTurnId ??');
    expect(shell).toContain('serializeZoeConversationHistory(chatHistoryRef.current)');
    expect(shell).toContain('chatHistoryRef.current = mergeZoeChatHistory(restored,local).slice(-120)');
    expect(shell).toContain("reconcileZoeChatTimelinePage(previous,{rows:timeline,hasOlder})");
    expect(shell).toContain("setChatHasOlder(page.hasOlder)");
    expect(shell).not.toContain("setMessages(display.slice(-120))");
    expect(shell).toContain('chatScopeEpochRef.current !== epoch || !matchingZoeVersionScope');
    expect(page).toContain('key={project.buildProjectId}');
  });
});
