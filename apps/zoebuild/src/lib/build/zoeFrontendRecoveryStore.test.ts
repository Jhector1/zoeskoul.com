import {describe,it,expect,vi} from "vitest";
import {createHash,randomBytes} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {createPrismaZoeAgentCheckpointStore,sealZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {createStandaloneRenderSmokePlan} from "./standaloneDraftVerificationPlan";
import {prepareFrontendVerificationRecovery} from "./zoeFrontendRecoveryPolicy";
import {verificationRetryDraftDigest} from "./zoeVerificationRetryPolicy";
import type {ZoeAgentCheckpointDraft,ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

const runner=vi.hoisted(()=>vi.fn());
vi.mock("./standaloneSyntheticBrowserDebug",()=>({confirmRunnerQuiescent:runner}));
const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc",executionId="12345678-1234-4234-8234-123456789abd";
const userRequest="Create a todo app",conversation:readonly unknown[]=[],requestedPage=null;
const scope={userId:"owner-a",buildProjectId:"project-a",sourceVersion:0,operationId,requestSha256:createHash("sha256").update(JSON.stringify([userRequest,conversation,requestedPage])).digest("hex")};
const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
const page=(content:string)=>`import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>${content}</main>});`;
const original=page("Home"),path="src/routes/index.tsx";
const files={"package.json":'{"dependencies":{"react":"19.0.0"}}',"src/router.tsx":"export const router={}","src/routes/__root.tsx":"export const Route={}","src/routes/index.tsx":original};
const nodes:Record<string,unknown>[]=[],folders=new Map<string,string>();
for(const [name,content] of Object.entries(files)){
 const bits=name.split("/");let parentId:string|null=null;
 for(let i=0;i<bits.length-1;i++){
  const k=bits.slice(0,i+1).join("/");
  if(!folders.has(k)){const id="folder:"+k;folders.set(k,id);nodes.push({id,kind:"folder",name:bits[i],parentId,createdAt:1,updatedAt:1});}
  parentId=folders.get(k)!;
 }
 nodes.push({id:"file:"+name,kind:"file",name:bits.at(-1),parentId,content,createdAt:1,updatedAt:1});
}
const workspace={version:2,language:"web",nodes,activeFileId:"file:"+path,entryFileId:"file:"+path,openTabs:["file:"+path],expanded:["folder:src"],stdin:"",leftPct:25} as unknown as WorkspaceStateV2;
const initial:ZoeAgentCheckpointState={sourceScope:"standalone-draft",standaloneFunctionalTesting:false,phase:"working",nextStep:2,
 stagedEdits:[{path,content:page("{localStorage.getItem('tasks')}"),create:false}],fullyReadPaths:[path],inspected:[[path,[{start:0,end:original.length}]]],observations:[],responseCorrections:0};
const previous:ZoeAgentCheckpointState={...initial,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:verificationRetryDraftDigest(initial)},response:{state:"unverified-draft",summary:"Local tasks",stagedFileCount:1,verificationPlan:createStandaloneRenderSmokePlan()}}]};
const draft:ZoeAgentCheckpointDraft={format:1,userRequest,conversation,requestedPage,funding:"paid",state:previous};
const sealed=sealZoeAgentCheckpoint(scope,draft,keyring);
const recovered=prepareFrontendVerificationRecovery(previous,new Set([path]))!;
const saved=sealZoeAgentCheckpoint(scope,{...draft,state:recovered},keyring);
function fixture({database=0,journals=0,holds=0,nextReservation=false,drift=false,active=true,prior=true,quiescent=true}={}){
 runner.mockReset().mockResolvedValue(quiescent);
 const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce(active?[{id:executionId}]:[])
  .mockResolvedValueOnce([{phase:"working",nextStep:2,contentSha256:drift?"0".repeat(64):sealed.contentSha256}])
  .mockResolvedValueOnce(prior?[{id:"previous",status:"succeeded",completedAt:new Date()}]:[])
  .mockResolvedValueOnce([{phase:"verification-pending",nextStep:2,contentSha256:saved.contentSha256,sourceVersion:0,requestSha256:scope.requestSha256}]);
 const write=vi.fn().mockResolvedValue(1),resourceCount=vi.fn().mockResolvedValue(database),runCount=vi.fn().mockResolvedValue(journals);
 const tx={$queryRaw:query,$executeRaw:write,buildResource:{count:resourceCount},buildRun:{count:runCount},aiCreditReservation:{count:vi.fn().mockResolvedValue(holds),findFirst:vi.fn().mockResolvedValue(nextReservation?{id:"reserved"}:null)}};
 const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const store=createPrismaZoeAgentCheckpointStore({client,...scope,executionId,userRequest,conversation,requestedPage,funding:"paid",keyring});
 return {store,query,write,resourceCount};
}
describe("frontend recovery transaction fences",()=>{
 it("writes only the exact reclassified checkpoint after all fences pass",async()=>{
  const f=fixture();
  const result=await f.store.recoverFrontendVerification(previous,workspace);
  expect(result).toEqual(recovered);
  expect(result?.stagedEdits).toEqual(previous.stagedEdits);
  expect(f.write).toHaveBeenCalledTimes(1);
  expect(f.resourceCount).toHaveBeenCalledWith({where:{buildProjectId:scope.buildProjectId,type:"database"}});
 });
 it("never allows a generic checkpoint writer to relabel architecture",async()=>{
  const f=fixture(),{sourceScope,standaloneFunctionalTesting,...rest}=previous;
  await expect(f.store.preserve({...rest,phase:"verification-pending",proposalSummary:"Local tasks"},previous)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
  expect(f.query).not.toHaveBeenCalled();expect(f.write).not.toHaveBeenCalled();
 });
 it("refuses database resources, migration history, holds, drift, stale execution or unconfirmed Runner quiescence without any write",async()=>{
  for(const review of [{database:1},{journals:1},{holds:1},{nextReservation:true},{drift:true},{active:false},{prior:false},{quiescent:false}]){
   const f=fixture(review);
   await expect(f.store.recoverFrontendVerification(previous,workspace)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
   expect(f.write).not.toHaveBeenCalled();
  }
 });
});
