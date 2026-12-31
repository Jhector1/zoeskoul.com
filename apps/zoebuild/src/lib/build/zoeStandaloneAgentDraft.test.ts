vi.mock("./zoeProjectAgentLoop",async(importOriginal)=>{
  const original=await importOriginal<typeof import("./zoeProjectAgentLoop")>();
  const {createProjectAgent}=await import("@zoeskoul/ai-core/buildAgent");
  return {...original,...createProjectAgent(await import("./zoeProjectAgentPorts"))};
});
import {reopenStandaloneBrowserRepair} from "./zoeStandaloneBrowserRepair";
import {readStandaloneDraftVerificationPlan,parseStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {describe,expect,it,vi} from "vitest";
import {randomBytes} from "node:crypto";
import {aiCreditResultKeyring} from "./aiCreditResultCrypto";
import {sealZoeAgentCheckpoint,openZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {isTanstackDraftPath,validStandaloneDependencyDraft,standaloneDependencyDraftIssue,standaloneNativeToolIssue} from "./zoeTanstackSourcePolicy";
import {applyZoeEditsToWorkspace,sha256,validateZoeEdits} from "./zoeTargetedSourceEdit";
import {prepareTanstackReviewedEdit} from "./zoeTanstackEditProposal";
import {generateStandaloneApplicationDraft} from "./zoeTanstackAgentProposal";
import {createZoeProjectFileTools} from "./zoeProjectFileTools";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {runZoeProjectAgent} from "../../../tests/agentFixture";
import {buildZoeCapabilityEvidence} from "./zoeCapabilityEvidence";
const scope="standalone-draft" as const;
const manifest=JSON.stringify({name:"fixture",packageManager:"pnpm@10.33.0",scripts:{build:"vite build && tsc --noEmit"},dependencies:{react:"19.2.3"}});
const nextManifest=JSON.stringify({...JSON.parse(manifest),devDependencies:{prisma:"7.8.0"},dependencies:{react:"19.2.3","@prisma/client":"7.8.0","@prisma/adapter-pg":"7.8.0",pg:"8.16.3"}});
const page='import {createFileRoute} from "@tanstack/react-router"; export const Route=createFileRoute("/")({component:()=> <div>Inventory</div>});';
const oldMigration="prisma/migrations/20260101000000_initial/migration.sql";
function workspace(extra:Record<string,string>={}):WorkspaceStateV2 {
 const files={"src/router.tsx":"export const router = {};","src/routes/__root.tsx":"export const Route = {};","src/routes/index.tsx":page,"package.json":manifest,...extra};
 const nodes:Record<string,unknown>[]=[];const folders=new Map<string,string>();
 for(const [name,content] of Object.entries(files)){
  const parts=name.split("/");let parentId:string|null=null;
  for(let i=0;i<parts.length-1;i++){
   const f=parts.slice(0,i+1).join("/");if(!folders.has(f)){const id=`folder:${f}`;folders.set(f,id);nodes.push({id,kind:"folder",name:parts[i],parentId,createdAt:1,updatedAt:1});}parentId=folders.get(f)!;
  }
  nodes.push({id:`file:${name}`,kind:"file",name:parts.at(-1),parentId,content,createdAt:1,updatedAt:1});
 }
 const activeFileId="file:src/routes/index.tsx";
 return {version:2,language:"web",nodes,openTabs:[activeFileId],activeFileId,entryFileId:activeFileId,stdin:"",expanded:["folder:src"],leftPct:25} as unknown as WorkspaceStateV2;
}
const source=(w:WorkspaceStateV2)=>new Map(w.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[[pathOf(w.nodes,n.id),n.content] as const]:[]));
const drafts=[
 {path:"package.json",create:false,content:nextManifest},
 {path:"prisma.config.ts",create:true,content:'import { defineConfig, env } from "prisma/config"; export default defineConfig({schema:"prisma/schema.prisma",migrations:{path:"prisma/migrations"},datasource:{url:env("DATABASE_URL")}});'},
 {path:"prisma/schema.prisma",create:true,content:'datasource db {\n provider = "postgresql"\n}\nmodel Product {\n id Int @id\n}'},
 {path:oldMigration,create:true,content:'CREATE TABLE "Product" ("id" integer PRIMARY KEY);'},
 {path:"prisma/migrations/migration_lock.toml",create:true,content:'provider = "postgresql"\n'},
 {path:"src/server/inventory.server.ts",create:true,content:'export const databaseUrl=()=>process.env.DATABASE_URL;'},
 {path:"src/routes/api.products.ts",create:true,content:'import { createFileRoute } from "@tanstack/react-router"; export const Route=createFileRoute("/api/products")({server:{handlers:{GET:()=>Response.json([])}}});'},
];
const call=(kind:string,other:Record<string,unknown>={})=>JSON.stringify({kind,path:"",query:"",prefix:"",offset:0,limit:20,summary:"",edits:[],patches:[],reads:[],...other});

describe("GEN9F internal standalone draft foundation",()=>{
 it("does not widen the ordinary reviewed UI policy",()=>{
  for(const {path} of drafts)expect(isTanstackDraftPath(path)).toBe(false);
  for(const {path} of drafts)expect(isTanstackDraftPath(path,scope)).toBe(true);
  for(const path of [".env","pnpm-lock.yaml","zoebuild-dependency-approval.json","vite.config.ts","src/router.tsx","src/routeTree.gen.ts","src/server/../x.ts","prisma/migrations/../migration.sql","src/server/.env.ts","node_modules/x.ts"])expect(isTanstackDraftPath(path,scope)).toBe(false);
  expect(()=>prepareTanstackReviewedEdit({workspace:workspace(),baseVersion:1,summary:"Draft",drafts,fullyInspectedPaths:["package.json"]})).toThrow();
 });
 it("preserves build controls and exact existing dependencies",()=>{
  expect(validStandaloneDependencyDraft(manifest,nextManifest)).toBe(true);
  for(const altered of [JSON.stringify({...JSON.parse(nextManifest),scripts:{build:"arbitrary"}}),JSON.stringify({...JSON.parse(nextManifest),devDependencies:{prisma:"7.0.0"}}),JSON.stringify({...JSON.parse(nextManifest),dependencies:{react:"20.0.0"}}),JSON.stringify({...JSON.parse(nextManifest),devDependencies:{prisma:"7.8.0",evil:"file:../evil"}})])expect(validStandaloneDependencyDraft(manifest,altered)).toBe(false);
 });
 it("assembles actual independent schema and API draft files without saving source",()=>{
  const base=workspace(),proposal=prepareTanstackReviewedEdit({workspace:base,baseVersion:1,summary:"Draft",drafts,fullyInspectedPaths:["package.json"],sourceScope:scope});
  const candidate=applyZoeEditsToWorkspace(base,proposal.edits,scope);
  for(const d of drafts)expect(source(candidate).get(d.path)).toBe(d.content);
  expect(source(base).has(oldMigration)).toBe(false);
  expect(source(base).get("package.json")).toBe(manifest);
  expect(()=>validateZoeEdits(base,proposal.edits)).toThrow();
  expect(()=>validateZoeEdits(base,[{...proposal.edits[0],beforeSha256:sha256("stale")}],scope)).toThrow();
 });
 it("can inspect SQL and schema in the internal mode but never rewrite saved migrations",()=>{
  const base=workspace({[oldMigration]:"SELECT 1;","prisma/schema.prisma":"model Item { id Int @id }"});
  expect(()=>createZoeProjectFileTools(base).read(oldMigration)).toThrow();
  expect(createZoeProjectFileTools(base,scope).read(oldMigration).content).toBe("SELECT 1;");
  expect(createZoeProjectFileTools(base,scope).read("prisma/schema.prisma").content).toContain("model Item");
  expect(()=>validateZoeEdits(base,[{path:oldMigration,content:"SELECT 2;",beforeSha256:sha256("SELECT 1;")}],scope)).toThrow("Existing migrations");
  const createMigration=(name:string)=>({path:`prisma/migrations/${name}/migration.sql`,content:"SELECT 2;",beforeSha256:sha256(""),create:true as const});
  expect(()=>validateZoeEdits(base,[createMigration("20250101000000_old")],scope)).toThrow("sort after every saved migration");
  expect(validateZoeEdits(base,[createMigration("20260102000000_add")],scope)).toHaveLength(1);
 });
 it("uses the original agent, checkpoints the draft, and replays completed draft without another model call",async()=>{
  const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
  const plan={browserChecks:[{op:"click",role:"button",name:"Add item"},{op:"assert-text",text:"Added"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
  const actions=[call("read",{path:"package.json",limit:24000}),call("stage",{edits:drafts.slice(0,4)}),call("propose",{summary:"Inventory source draft",edits:drafts.slice(4),query:JSON.stringify(plan)})];
  const generate=vi.fn(async (_request:unknown,step:number)=>({text:actions[step]!}));
  const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build an inventory application",conversation:[],generate,maxSteps:3,checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
  const result=await generateStandaloneApplicationDraft(input);
  expect(result.state).toBe("unverified-draft");
  if(result.state!=="unverified-draft")throw Error("unexpected clarification");
  expect(result.edits.map(e=>e.path)).toEqual(drafts.map(d=>d.path));
  expect(checkpoint).toMatchObject({sourceScope:scope,phase:"working",nextStep:3,stagedEdits:drafts});
  expect(readStandaloneDraftVerificationPlan(checkpoint!)).toMatchObject(plan);
  expect(checkpoint?.verifiedCandidate).toBeUndefined();
  expect(checkpoint?.proposalSummary).toBeUndefined();
  expect(generate).toHaveBeenCalledTimes(3);
  // Current staged sources are visible before another paid read_staged turn.
  const current=JSON.parse((generate.mock.calls[2]![0] as {user:string}).user);
  expect(current.currentStagedSources).toEqual(expect.arrayContaining([expect.objectContaining({path:"prisma/schema.prisma",content:drafts[2]!.content,nextOffset:null})]));
  expect(await generateStandaloneApplicationDraft({...input,restoreCheckpoint:checkpoint})).toEqual(result);
  expect(generate).toHaveBeenCalledTimes(3);
  await expect(runZoeProjectAgent({...input,system:"Ordinary UI edit",restoreCheckpoint:checkpoint})).rejects.toThrow("AGENT_INVALID_RESPONSE");
  expect(generate).toHaveBeenCalledTimes(3);
 });
 it("rejects verification in draft-only mode before a model call",async()=>{
  const generate=vi.fn();
  await expect(runZoeProjectAgent({workspace:workspace(),project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build an app",conversation:[],system:"Draft",sourceScope:scope,generate,checkpoint:async()=>{},validateCandidate:()=>null,verifyCandidate:async()=>({state:"passed"})})).rejects.toThrow("AGENT_INVALID_RESPONSE");
  expect(generate).not.toHaveBeenCalled();
 });
});

it("encrypts the frozen draft scope and denies verified or media promotion",()=>{
 const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
 const binding={userId:"fixture-owner",buildProjectId:"fixture-project",operationId:"zb:edit:fixture-project:synthetic",sourceVersion:1,requestSha256:"a".repeat(64)};
 const state:ZoeAgentCheckpointState={sourceScope:scope,nextStep:1,phase:"working",stagedEdits:[drafts[1]!],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0};
 const draft={format:1 as const,userRequest:"Private inventory draft",conversation:[],requestedPage:null,state};
 const row={...binding,...sealZoeAgentCheckpoint(binding,draft,keyring),nextStep:1,phase:"working",stagedFileCount:1};
 expect(openZoeAgentCheckpoint(binding,row,keyring)).toEqual(draft);
 for(const phase of ["verification-pending","proposal-ready"] as const)expect(()=>sealZoeAgentCheckpoint(binding,{...draft,state:{...state,phase,proposalSummary:"Not verified"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
 expect(()=>sealZoeAgentCheckpoint(binding,{...draft,state:{...state,mediaReuse:true}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("preserves complete backend and schema work after a provider interruption and resumes the existing draft",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const steps=[call("read",{path:"package.json",limit:24000}),call("stage",{edits:drafts.slice(0,4)})];
 const calls:number[]=[];
 const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],maxSteps:4,checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
 await expect(generateStandaloneApplicationDraft({...input,generate:async(_request,step)=>{calls.push(step);if(step===2)throw Error("FIXTURE_PROVIDER_INTERRUPTED");return {text:steps[step]!};}})).rejects.toThrow("FIXTURE_PROVIDER_INTERRUPTED");
 expect(checkpoint).toMatchObject({sourceScope:scope,phase:"working",nextStep:2,stagedEdits:drafts.slice(0,4)});
 const retained=checkpoint;
 const resumed=await generateStandaloneApplicationDraft({...input,restoreCheckpoint:retained,resumeCheckpoint:true,generate:async(_request,step)=>{calls.push(step);return {text:call("propose",{summary:"Recovered source draft",edits:drafts.slice(4)})};}});
 expect(resumed.state).toBe("unverified-draft");
 expect(checkpoint).toMatchObject({phase:"working",nextStep:3,stagedEdits:drafts});
 expect(calls).toEqual([0,1,2,2]); // retry the unconsumed synthetic ordinal, never regenerate completed work
 expect(source(base).has(oldMigration)).toBe(false);
});


it("GEN9J3 resumes an existing standalone draft at the exact bounded slice boundary",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const steps=[call("read",{path:"package.json",limit:24000}),call("stage",{edits:drafts.slice(0,4)})];
 const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
 await expect(generateStandaloneApplicationDraft({...input,generate:async(_request,step)=>{if(step===2)throw Error("FIXTURE_PROVIDER_INTERRUPTED");return {text:steps[step]!};}})).rejects.toThrow("FIXTURE_PROVIDER_INTERRUPTED");
 if(!checkpoint)throw Error("missing fixture checkpoint");
 // Synthetic cumulative ordinal, representing previously retired/consumed steps.
 // The staged source and inspected ranges come from the real authoring loop.
 const retained:ZoeAgentCheckpointState={...checkpoint,nextStep:12};
 const generate=vi.fn(async (_request:unknown,_step:number)=>({text:call("propose",{summary:"Recovered source draft",edits:drafts.slice(4)})}));
 await expect(generateStandaloneApplicationDraft({...input,restoreCheckpoint:retained,resumeCheckpoint:false,generate})).rejects.toThrow("AGENT_INSPECTION_INCOMPLETE");
 expect(generate).not.toHaveBeenCalled();
 const resumed=await generateStandaloneApplicationDraft({...input,restoreCheckpoint:retained,resumeCheckpoint:true,generate});
 expect(resumed.state).toBe("unverified-draft");
 expect(generate).toHaveBeenCalledTimes(1);
 expect(generate.mock.calls[0]?.[1]).toBe(12);
 expect(checkpoint).toMatchObject({phase:"working",nextStep:13,stagedEdits:drafts});
 expect(source(base).has(oldMigration)).toBe(false);
});

it("delivers existing platform capabilities and declared versions before standalone generation",async()=>{
 const capabilityEvidence=buildZoeCapabilityEvidence({project:{stackId:"tanstack-start-v1",status:"draft",sourceVersion:1},publishEnabled:true,aiEditAllowed:true,commerceLookup:"failed",commerceStorePresent:false,connections:[],routes:[],runtimeProviders:[]});
 let calls=0;
 const result=await generateStandaloneApplicationDraft({workspace:workspace(),project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],capabilityEvidence,maxSteps:1,checkpoint:async()=>{},generate:async request=>{
   calls++;const context=JSON.parse(request.user);expect(context.capabilityEvidence).toEqual(capabilityEvidence);
   expect(context.declaredDependencyEvidence).toMatchObject({installedApiVerified:false,saved:{packageManager:"pnpm@10.33.0",packages:[{name:"react",version:"19.2.3",kind:"runtime"}]},proposed:null});
   return{text:call("propose",{summary:"Clarify requirements"})};
 }});
 expect(calls).toBe(1);expect(result.state).toBe("clarification");
});


// The public progress contract is frozen per paid task, including standalone drafts.
for(const enabled of [false,true])it(`preserves standalone public commentary contract (${enabled?"enabled":"legacy"}) across resume`,async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 let interrupted:unknown;
 const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],maxSteps:4,checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);},...(enabled?{publicProgress:true as const}:{})};
 const update=enabled?{publicUpdate:"I am preparing the inventory schema and server-side business logic."}:{};
 await expect(generateStandaloneApplicationDraft({...input,generate:async(request,step)=>{
  expect(checkpoint?.publicProgress).toBe(enabled?true:undefined);
  expect(request.system.includes("For publicUpdate,")).toBe(enabled);
  if(step===0)return{text:call("read",{path:"package.json",limit:24000,...update})};
  if(step===1)return{text:call("stage",{edits:drafts.slice(0,4),...update})};
  interrupted=request;throw Error("FIXTURE_PROVIDER_INTERRUPTED");
 }})).rejects.toThrow("FIXTURE_PROVIDER_INTERRUPTED");
 const retained=checkpoint;
 expect(retained).toMatchObject({sourceScope:scope,nextStep:2,stagedEdits:drafts.slice(0,4)});
 const result=await generateStandaloneApplicationDraft({...input,restoreCheckpoint:retained,resumeCheckpoint:true,generate:async(request,step)=>{
  expect(step).toBe(2);expect(request).toEqual(interrupted);
  return{text:call("propose",{summary:"Recovered source draft",edits:drafts.slice(4),...update})};
 }});
 expect(result.state).toBe("unverified-draft");expect(checkpoint?.publicProgress).toBe(enabled?true:undefined);
 expect(checkpoint?.stagedEdits).toEqual(drafts);
 expect(source(base).has(oldMigration)).toBe(false);
});


it("returns exact dependency feedback for a resumed invalid manifest without changing saved source",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const renamed=JSON.stringify({...JSON.parse(nextManifest),name:"bookflow"});
 const bad={...drafts[0]!,content:renamed};
 const input={workspace:base,project:{title:"BookFlow",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build an app",conversation:[],maxSteps:3,checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
 await expect(generateStandaloneApplicationDraft({...input,maxSteps:2,generate:async(_r,step)=>({text:step===0?call("read",{path:"package.json",limit:24000}):call("propose",{summary:"Draft",edits:[bad,drafts[1]!]})})})).rejects.toThrow("AGENT_INSPECTION_INCOMPLETE");
 expect(checkpoint?.stagedEdits).toEqual([bad,drafts[1]!]);
 expect(checkpoint?.observations.at(-1)?.response).toMatchObject({code:"BUILD_DEPENDENCY_DRAFT_INVALID",dependencyDraftIssue:{path:"package.json",code:"BUILD_CONTROL_CHANGED",field:"name",expectedName:"fixture"}});
 // An older checkpoint may not have the new diagnostic. Recompute it from
 // the current source instead of requiring the model to rediscover the issue.
 const legacy=structuredClone(checkpoint!);
 const last=legacy.observations.at(-1)!;
 delete (last.response as Record<string,unknown>).dependencyDraftIssue;
 const result=await generateStandaloneApplicationDraft({...input,restoreCheckpoint:legacy,resumeCheckpoint:true,generate:async(request,step)=>{
   expect(step).toBe(2);
   const user=JSON.parse(request.user);
   expect(user.dependencyDraftIssue).toMatchObject({field:"name",expectedName:"fixture"});
   expect(user.currentStagedSources[0]).toMatchObject({path:"package.json",content:renamed});
   return {text:call("propose",{summary:"Draft corrected",edits:[drafts[0]!]})};
 }});
 expect(result.state).toBe("unverified-draft");
 expect(source(base).get("package.json")).toBe(manifest);
 expect(checkpoint?.stagedEdits).toHaveLength(2);
});
it("diagnoses exact dependency policy failures without widening admission",()=>{
 const changed=(value:Record<string,unknown>)=>JSON.stringify({...JSON.parse(nextManifest),...value});
 for(const [candidate,code] of [[changed({scripts:{build:"arbitrary"}}),"BUILD_CONTROL_CHANGED"],[changed({dependencies:{react:"20.0.0"}}),"EXISTING_DEPENDENCY_CHANGED"],[changed({devDependencies:{prisma:"7.0.0"}}),"PRISMA_VERSION_MISMATCH"],[changed({devDependencies:{prisma:"7.8.0",evil:"file:../evil"}}),"INVALID_DEPENDENCY"],[changed({devDependencies:{prisma:"7.8.0",pg:"8.16.3"}}),"DUPLICATE_DEPENDENCY"],["{","INVALID_MANIFEST"]] as const){
  expect(standaloneDependencyDraftIssue(manifest,candidate)?.code).toBe(code);
  expect(validStandaloneDependencyDraft(manifest,candidate)).toBe(false);
 }
 expect(standaloneDependencyDraftIssue(manifest,nextManifest)).toBeNull();
});


it("rejects an unsupported native CLI before final dependency preparation, while preserving the entire draft",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const bad={...drafts[0]!,content:JSON.stringify({...JSON.parse(nextManifest),devDependencies:{"@prisma/cli":"7.8.0"}})};
 const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
 await expect(generateStandaloneApplicationDraft({...input,maxSteps:2,generate:async(_r,step)=>({text:step===0?call("read",{path:"package.json",limit:24000}):call("propose",{summary:"Draft",edits:[bad,...drafts.slice(1)]})})})).rejects.toThrow("AGENT_INSPECTION_INCOMPLETE");
 expect(checkpoint?.stagedEdits).toEqual([bad,...drafts.slice(1)]);
 expect(checkpoint?.observations.at(-1)?.response).toMatchObject({code:"BUILD_DEPENDENCY_DRAFT_INVALID",dependencyDraftIssue:{code:"PRISMA_CLI_REQUIRED",dependency:"prisma"}});
 expect(source(base).get("package.json")).toBe(manifest);
 expect(standaloneNativeToolIssue(bad.content,["src/routes/index.tsx"])).toBeNull();
 expect(standaloneNativeToolIssue(nextManifest,["prisma/schema.prisma"])).toBeNull();
});

it("rejects an incomplete completed candidate without reauthoring it",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const input={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],maxSteps:3,checkpoint:async(state:ZoeAgentCheckpointState)=>{checkpoint=structuredClone(state);}};
 await generateStandaloneApplicationDraft({...input,generate:async(_r,step)=>({text:step===0?call("read",{path:"package.json",limit:24000}):step===1?call("stage",{edits:drafts.slice(0,4)}):call("propose",{summary:"Draft",edits:drafts.slice(4)})})});
 const generate=vi.fn(async()=>{throw new Error("Unexpected model invocation");});
 const completed=checkpoint!;
 await expect(generateStandaloneApplicationDraft({...input,restoreCheckpoint:completed,resumeCheckpoint:true,requireStandaloneVerificationPlan:true,generate})).rejects.toThrow("requires a valid verification plan");
 const bad={...drafts[0]!,content:JSON.stringify({...JSON.parse(nextManifest),devDependencies:{"@prisma/cli":"7.8.0"}})};
 const badEdits=[bad,...drafts.slice(1)];
 const invalid:ZoeAgentCheckpointState={...completed,stagedEdits:badEdits,observations:[...completed.observations.slice(0,-1),{action:"standalone-draft-prepared",arguments:{draftSha256:candidateCommitRequestDigest([...badEdits].sort((a,b)=>a.path.localeCompare(b.path)))},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:badEdits.length}}]};
 await expect(generateStandaloneApplicationDraft({...input,restoreCheckpoint:invalid,resumeCheckpoint:true,generate})).rejects.toThrow("Native PostgreSQL migration preparation requires");
 expect(generate).not.toHaveBeenCalled();expect(checkpoint).toEqual(completed);expect(source(base).get("package.json")).toBe(manifest);
});

it("requires a verification plan during new V1 generation without discarding staged source",async()=>{
 const base=workspace();let checkpoint:ZoeAgentCheckpointState|undefined;
 const plan={browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"17",valueColumn:"quantity",value:"43"}]};
 const ordinals:number[]=[];
 const result=await generateStandaloneApplicationDraft({workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build inventory",conversation:[],maxSteps:4,requireStandaloneVerificationPlan:true,checkpoint:async(state)=>{checkpoint=structuredClone(state);},generate:async(_r,step)=>{
  ordinals.push(step);
  if(step===0)return {text:call("read",{path:"package.json",limit:24000})};
  if(step===1)return {text:call("stage",{edits:drafts.slice(0,4)})};
  if(step===2)return {text:call("propose",{summary:"Draft",edits:drafts.slice(4)})};
  expect(checkpoint?.stagedEdits).toEqual(drafts);
  expect(checkpoint?.observations.at(-1)?.response).toMatchObject({reason:"STANDALONE_VERIFICATION_PLAN_REQUIRED"});
  return {text:call("propose",{summary:"Draft with plan",query:JSON.stringify(plan)})};
 }});
 expect(result.state).toBe("unverified-draft");expect(ordinals).toEqual([0,1,2,3]);expect(checkpoint?.nextStep).toBe(4);
 expect(checkpoint?.stagedEdits).toEqual(drafts);expect(readStandaloneDraftVerificationPlan(checkpoint!)).toMatchObject(plan);
 expect(source(base).get("package.json")).toBe(manifest);
});

it("finalizes a retained browser repair on resume and after a single paid patch",async()=>{
 const base=workspace();const hash="a".repeat(64),path=drafts[5]!.path;
 const plan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Add item"},{op:"assert-text",text:"Added"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]});
 const digest=candidateCommitRequestDigest([...drafts].sort((a,b)=>a.path.localeCompare(b.path)));
 const original:ZoeAgentCheckpointState={sourceScope:scope,phase:"working",nextStep:3,stagedEdits:drafts,fullyReadPaths:["package.json"],inspected:[["package.json",[{start:0,end:manifest.length}]]],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:digest},response:{state:"unverified-draft",summary:"Inventory",stagedFileCount:drafts.length,verificationPlan:plan}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256:digest,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
 const rejected=reopenStandaloneBrowserRepair(original,{attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:hash,artifactSha256:hash,browserSha256:plan.browserSha256,failedStep:1,checks:plan.browserChecks});
 const old=drafts[5]!.content,content=old+"\nexport const repaired = true;";
 const patched:ZoeAgentCheckpointState={...rejected,nextStep:4,stagedEdits:drafts.map(d=>d.path===path?{...d,content}:d),observations:[...rejected.observations,{action:"patch",arguments:{},response:{paths:[path],stagedFileCount:drafts.length}}]};
 let saved:ZoeAgentCheckpointState=patched;
 const checkpoint=vi.fn(async(state:ZoeAgentCheckpointState,previous?:ZoeAgentCheckpointState)=>{if(previous)expect(previous).toEqual(saved);saved=structuredClone(state);});
 const generate=vi.fn(async()=>{throw Error("unexpected paid call");});
 const common={workspace:base,project:{title:"Inventory",stackId:"tanstack-start-v1",sourceVersion:1,activePath:null},userRequest:"Build an inventory application",conversation:[],requireStandaloneVerificationPlan:true,resumeCheckpoint:true,checkpoint,maxSteps:6};
 const result=await generateStandaloneApplicationDraft({...common,restoreCheckpoint:patched,generate});
 expect(result.state).toBe("unverified-draft");expect(generate).not.toHaveBeenCalled();expect(checkpoint).toHaveBeenCalledTimes(1);expect(saved.nextStep).toBe(4);expect(readStandaloneDraftVerificationPlan(saved)).toEqual(plan);
 checkpoint.mockClear();saved=rejected;
 const patch=vi.fn(async()=>({text:call("patch",{patches:[{path,before:old,after:content}]})}));
 expect(await generateStandaloneApplicationDraft({...common,restoreCheckpoint:rejected,generate:patch})).toEqual(result);
 expect(patch).toHaveBeenCalledTimes(1);expect(checkpoint).toHaveBeenCalledTimes(2);expect(saved.nextStep).toBe(4);expect(saved.stagedEdits).toEqual(patched.stagedEdits);expect(readStandaloneDraftVerificationPlan(saved)).toEqual(plan);
});
