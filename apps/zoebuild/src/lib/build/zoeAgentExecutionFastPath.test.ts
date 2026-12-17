import {describe,it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {claimZoeAgentExecution} from "./zoeAgentExecution";
vi.mock("./zoeVersionChatScope",()=>({scopeForCodeProject:()=>({savedVersion:2})}));
const scope={userId:"owner",buildProjectId:"project",executionId:"12345678-1234-4234-8234-123456789abc",sourceVersion:2,operationId:"zb:edit:project:12345678-1234-4234-8234-123456789abc"};
async function fixture(){
  let stored:{clientTurnId:string;role:string;text:string;savedVersion:number}|null=null;
  const read=vi.fn(async()=>stored);
  const advance=vi.fn(async()=>1);
  const tx={
    $queryRaw:vi.fn(async()=>[{id:"project",currentVersion:2,meta:{}}]),$executeRaw:advance,
    buildRun:{findUnique:vi.fn(async()=>null),findFirst:vi.fn(async()=>null),create:vi.fn(async()=>({id:scope.executionId}))},
    zoeBuildChatMessage:{createMany:vi.fn(async({data}:{data:readonly {clientTurnId:string;role:string;text:string;savedVersion:number}[]})=>{if(stored)return {count:0};const {clientTurnId,role,text,savedVersion}=data[0]!;stored={clientTurnId,role,text,savedVersion};return {count:1};}),findUnique:read},
  };
  const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  const run=await claimZoeAgentExecution({...scope,client});
  return {run,read,advance,tx};
}
describe("generation activity insertion fast path",()=>{
  it("returns the exact inserted row and advances the revision without a redundant read",async()=>{
    const f=await fixture();const row=await f.run.appendActivity("a",{kind:"commentary",text:"Progress"});
    expect(row).toMatchObject({role:"activity",savedVersion:2,text:JSON.stringify({kind:"commentary",text:"Progress"})});
    expect(f.read).not.toHaveBeenCalled();expect(f.advance).toHaveBeenCalledOnce();
  });
  it("reads and verifies an identical replay without advancing the revision again",async()=>{
    const f=await fixture();const a={kind:"commentary" as const,text:"Progress"};
    expect(await f.run.appendActivity("a",a)).toEqual(await f.run.appendActivity("a",a));
    expect(f.read).toHaveBeenCalledOnce();expect(f.advance).toHaveBeenCalledOnce();
  });
  it("rejects conflicting replay and does not advance the revision",async()=>{
    const f=await fixture();await f.run.appendActivity("a",{kind:"commentary",text:"Progress"});
    await expect(f.run.appendActivity("a",{kind:"commentary",text:"Changed"})).rejects.toThrow("AGENT_ACTIVITY_CONFLICT");
    expect(f.advance).toHaveBeenCalledOnce();
  });
  it("fails closed if the transactional revision increment fails",async()=>{
    const f=await fixture();f.advance.mockResolvedValueOnce(0);
    await expect(f.run.appendActivity("a",{kind:"commentary",text:"Progress"})).rejects.toMatchObject({code:"AGENT_EXECUTION_SCOPE_CHANGED"});
  });
});
