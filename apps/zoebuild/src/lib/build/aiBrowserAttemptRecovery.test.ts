import {webcrypto} from "node:crypto";
import {describe, expect, it} from "vitest";
import {getOrCreateAiBrowserAttempt, completeAiBrowserAttempt, hasUnrecoverableAiHold,
  type AiBrowserStorage} from "./aiBrowserAttemptRecovery";

const base = {
  projectId: "project_1", sourceVersion: 4,
  prompt: "Move Our Approach to /approach", files: [],
  previousInstructions: ["Prior user choice"],
  conversation: [JSON.stringify({role:"user",text:"Our Approach page"})],
  uuid: () => "8d352d31-5185-4b22-b670-f8edc0674e13",
};
function storage():AiBrowserStorage {
  const data = new Map<string,string>();
  return {getItem:key=>data.get(key)??null,setItem:(key,value)=>{data.set(key,value);},
    removeItem:key=>{data.delete(key);}};
}
// Node 20+ offers WebCrypto; keep Vitest's environment support explicit.
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis,"crypto",{value:webcrypto,configurable:true});

describe("V12K3B actual AI browser-attempt recovery",()=>{
  it("blocks known held missing or expired results but not recoverable or unsettled in-flight work",()=>{
    const row={status:"reserved",reconciliationCase:true,result:"missing"};
    const audit=(operation:unknown)=>({ok:true,state:"held",operations:[operation]});
    expect(hasUnrecoverableAiHold(audit(row))).toBe(true);
    expect(hasUnrecoverableAiHold(audit({...row,result:"expired"}))).toBe(true);
    expect(hasUnrecoverableAiHold(audit({...row,result:"present"}))).toBe(false);
    expect(hasUnrecoverableAiHold(audit({...row,reconciliationCase:false}))).toBe(false);
    expect(hasUnrecoverableAiHold(audit({...row,status:"settled"}))).toBe(false);
    expect(hasUnrecoverableAiHold(null)).toBe(false);
    expect(hasUnrecoverableAiHold({ok:false,state:"held",operations:[row]})).toBe(false);
  });
  it("replays the exact original conversation, ignoring newer chat after refresh",async()=>{
    const mem=storage();
    const first=await getOrCreateAiBrowserAttempt({...base,storage:mem,now:1000000});
    const replay=await getOrCreateAiBrowserAttempt({...base,storage:mem,now:1000001,
      conversation:[JSON.stringify({role:"assistant",text:"Later response"})]});
    expect(replay).toMatchObject({recovered:true,id:first.id,conversation:base.conversation});
  });
  it("can complete only its own matching attempt",async()=>{
    const mem=storage();
    const first=await getOrCreateAiBrowserAttempt({...base,storage:mem,now:1000000});
    completeAiBrowserAttempt({storage:mem,projectId:base.projectId,id:first.id});
    const after=await getOrCreateAiBrowserAttempt({...base,storage:mem,now:1000001,
      uuid:()=>"ce78ae1f-df50-49f6-9a20-a8789d2f7a0c"});
    expect(after.recovered).toBe(false);
    expect(after.id).not.toBe(first.id);
  });
  it("rejects malformed conversation input before writing the attempt",async()=>{
    const mem=storage();
    await expect(getOrCreateAiBrowserAttempt({...base,storage:mem,
      conversation:["x".repeat(1001)]})).rejects.toThrow("AI_ATTEMPT_CONVERSATION_INVALID");
  });
});

it("binds an initial attempt to the retained exact operation, rejecting conflicting identities",async()=>{
  const mem=storage(),exact="ce78ae1f-df50-49f6-9a20-a8789d2f7a0c";
  const first=await getOrCreateAiBrowserAttempt({...base,storage:mem,exactOperationId:exact,now:1000000});
  expect(first).toMatchObject({id:exact,recovered:false});
  expect(await getOrCreateAiBrowserAttempt({...base,storage:mem,exactOperationId:exact,now:1000001})).toMatchObject({id:exact,recovered:true});
  await expect(getOrCreateAiBrowserAttempt({...base,storage:mem,exactOperationId:base.uuid(),now:1000002})).rejects.toThrow("AI_ATTEMPT_IDENTITY_CONFLICT");
  await expect(getOrCreateAiBrowserAttempt({...base,storage:mem,prompt:"different",exactOperationId:exact,now:1000002})).rejects.toThrow("AI_ATTEMPT_IDENTITY_CONFLICT");
});
