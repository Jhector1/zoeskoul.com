import {describe,expect,it} from "vitest";
import {readZoeStoredAssistantReply} from "./zoeChatHistoryContract";
import {readZoeGenerationCommit,requestedZoeBackgroundSave} from "./zoeGenerationContinuation";
import {readZoeEditEventStream,ZoeEditStreamFailure} from "./zoeEditEventStream";
const reply={role:"assistant",clientTurnId:"10372f53-65e6-4ba8-883d-000000000001",savedVersion:4,text:"Synthetic durable reply"} as const;
function run(event:string,data:Record<string,unknown>){
  return readZoeEditEventStream({response:new Response(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),onStatus:()=>{}});
}
describe("durable terminal edit reply",()=>{
  it("accepts only a valid ordinary assistant turn with an explicit version",()=>{
    expect(readZoeStoredAssistantReply(reply)).toEqual(reply);
    expect(readZoeStoredAssistantReply({...reply,savedVersion:0})).toEqual({...reply,savedVersion:0});
    for(const invalid of [{...reply,role:"activity"},{...reply,role:"user"},{...reply,savedVersion:-1},{...reply,clientTurnId:"bad"},{...reply,text:""}])expect(readZoeStoredAssistantReply(invalid)).toBeNull();
  });
  it("restores a clarification with the exact persisted reply",async()=>{
    expect(await run("clarification",{ok:true,clarification:reply.text,storedReply:reply})).toMatchObject({clarification:reply.text,storedReply:reply});
  });
  it("keeps a paused task distinct from a saved application",async()=>{
    const paused={nextStep:5,stagedFiles:3,madeProgress:true,message:reply.text};
    expect(await run("paused",{ok:true,paused,storedReply:reply})).toMatchObject({paused,storedReply:reply,proposal:null});
  });
  it("preserves the reply identity when reporting a failure",async()=>{
    await expect(run("failure",{ok:false,message:reply.text,storedReply:reply})).rejects.toMatchObject({name:"ZoeEditStreamFailure",storedReply:reply});
    await expect(run("failure",{message:"Unstored failure"})).rejects.toBeInstanceOf(ZoeEditStreamFailure);
    await expect(run("failure",{code:"INSUFFICIENT_CREDITS",message:reply.text,storedReply:reply})).rejects.toMatchObject({code:"INSUFFICIENT_CREDITS",storedReply:reply});
  });
  it("does not claim an invalid or absent stored reply",async()=>{
    expect((await run("clarification",{ok:true,clarification:"legacy"})).storedReply).toBeUndefined();
    expect((await run("clarification",{ok:true,clarification:"legacy",storedReply:{...reply,savedVersion:-1}})).storedReply).toBeUndefined();
  });
});

const committed={baseVersion:4,sourceVersion:5,productionBuild:"passed",chatReceiptStored:true} as const;
it("requires both explicit existing session choices for background save",()=>{
  expect(requestedZoeBackgroundSave(true,true)).toBe(true);
  for(const pair of [[true,false],[false,true],[undefined,true],[true,undefined],["true",true],[true,1]])expect(requestedZoeBackgroundSave(...pair as [unknown,unknown])).toBe(false);
});
it("decodes a server commit as a terminal receipt, never as a proposal",async()=>{
  expect(await run("committed",{ok:true,committed})).toEqual({proposal:null,clarification:null,committed});
  for(const value of [{...committed,sourceVersion:4},{...committed,sourceVersion:6},{...committed,chatReceiptStored:false},{...committed,productionBuild:"not-run"}]){
    expect(readZoeGenerationCommit(value)).toBeNull();await expect(run("committed",{ok:true,committed:value})).rejects.toThrow("Invalid committed generation response");
  }
  await expect(run("committed",{ok:true,committed,proposal:{edits:[]}})).rejects.toThrow("Invalid committed generation response");
});
it("rejects competing terminal responses after a committed result",async()=>{
  const text=`event: committed\ndata: ${JSON.stringify({ok:true,committed})}\n\nevent: proposal\ndata: ${JSON.stringify({ok:true,proposal:{edits:[]}})}\n\n`;
  await expect(readZoeEditEventStream({response:new Response(text),onStatus:()=>{}})).rejects.toThrow("Conflicting generation response");
});
