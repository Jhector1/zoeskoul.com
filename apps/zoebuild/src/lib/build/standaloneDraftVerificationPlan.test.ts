import {describe,it,expect} from "vitest";
import {createHash} from "node:crypto";
import {createStandaloneRenderSmokePlan,parseStandaloneDraftVerificationPlan,parseStandaloneDraftVerificationQuery,readStandaloneDraftVerificationPlan,bindStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const raw={browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const edits=[{path:"src/routes/index.tsx",create:false,content:"export const x=1;"}];
const snapshot="a".repeat(64);
function state():ZoeAgentCheckpointState{
 const draftSha256=digest(edits);
 return {sourceScope:"standalone-draft",phase:"working",nextStep:2,stagedEdits:edits,fullyReadPaths:[],inspected:[],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1,verificationPlan:parseStandaloneDraftVerificationPlan(raw)}}],standaloneDependencyPreparation:{format:1,draftSha256,sourceSha256:"b".repeat(64),specificationSha256:"c".repeat(64),snapshotSha256:snapshot,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
}
describe("AI-authored standalone verification plan",()=>{
 it("derives immutable browser and readback digests without model-supplied receipts",()=>{const p=parseStandaloneDraftVerificationQuery(JSON.stringify(raw));expect(p).toMatchObject({format:1,...raw,browserSha256:digest(raw.browserChecks),readbackSha256:digest(raw.readbackChecks),apiSha256:null});expect(Object.isFrozen(p.readbackChecks[0])).toBe(true);expect(Object.isFrozen(p.browserChecks[0])).toBe(true);});
 it("requires a declarative mutation and assertion",()=>{for(const browserChecks of [[{op:"assert-text",text:"Saved"}],[{op:"click",role:"button",name:"Save"}],[{op:"navigate",path:"https://example.com"},raw.browserChecks[1],raw.browserChecks[2]]])expect(()=>parseStandaloneDraftVerificationPlan({...raw,browserChecks})).toThrow();});
 it("rejects arbitrary SQL, noncanonical identifiers, credential fields and overlong values",()=>{for(const x of [{table:"Product; DROP TABLE x"},{table:"_prisma_migrations"},{valueColumn:"id"},{value:"x".repeat(513)},{keyValue:"a\0b"},{sql:"SELECT 1"},{password:"secret"}])expect(()=>parseStandaloneDraftVerificationPlan({...raw,readbackChecks:[{...raw.readbackChecks[0],...x}]})).toThrow();});
 it("rejects fabricated evidence and empty plans",()=>{for(const x of [{browserSha256:"a".repeat(64)},{passed:true},{readbackChecks:[]},{readbackChecks:Array(5).fill(raw.readbackChecks[0])}])expect(()=>parseStandaloneDraftVerificationPlan({...raw,...x})).toThrow();expect(()=>parseStandaloneDraftVerificationQuery(" ".repeat(16385))).toThrow();});
 it("binds only the current completed source and dependency snapshot",()=>{const s=state();expect(bindStandaloneDraftVerificationPlan(s,snapshot)?.plan).toEqual(parseStandaloneDraftVerificationPlan(raw));expect(()=>bindStandaloneDraftVerificationPlan(s,"d".repeat(64))).toThrow();expect(()=>readStandaloneDraftVerificationPlan({...s,stagedEdits:[{...edits[0]!,content:"changed"}]})).toThrow();});
 it("refuses tampered browser and readback digests",()=>{for(const key of ["browserSha256","readbackSha256"]){const s=structuredClone(state());const o=s.observations[0]!.response as {verificationPlan:Record<string,unknown>};o.verificationPlan[key]="e".repeat(64);expect(()=>readStandaloneDraftVerificationPlan(s)).toThrow();}});
 it("never reuses stale observations after repair or invents a plan for old source-only drafts",()=>{const s=state();expect(readStandaloneDraftVerificationPlan({...s,observations:[...s.observations,{action:"standalone-compiler-preflight-rejected",arguments:{},response:{}}]})).toBeNull();expect(readStandaloneDraftVerificationPlan({...s,observations:[{...s.observations[0]!,response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1}}]})).toBeNull();});
});

it("derives a corrected-plan attempt identity only from a terminal same-draft rejection",()=>{
 const original=state(),old=readStandaloneDraftVerificationPlan(original)!;
 const newPlan=parseStandaloneDraftVerificationPlan({...raw,browserChecks:[...raw.browserChecks,{op:"assert-role",role:"link",name:"Dashboard"}]});
 const prepared={...original.observations[0]!,response:{...original.observations[0]!.response as object,verificationPlan:newPlan}};
 const rejected={action:"standalone-browser-rejected",arguments:{draftSha256:prepared.arguments.draftSha256,planSha256:old.browserSha256},response:{verificationPlan:old}};
 expect(bindStandaloneDraftVerificationPlan({...original,observations:[prepared]},snapshot)?.planAttemptSha256).toBeUndefined();
 expect(bindStandaloneDraftVerificationPlan({...original,observations:[rejected,prepared]},snapshot)?.planAttemptSha256).toBe(newPlan.browserSha256);
 expect(bindStandaloneDraftVerificationPlan({...original,observations:[{...rejected,arguments:{...rejected.arguments,draftSha256:"e".repeat(64)}},prepared]},snapshot)?.planAttemptSha256).toBeUndefined();
});


it("carries the trusted commerce requirement from the exact sealed checkpoint, never from model plan JSON",()=>{
 const s=state();expect(bindStandaloneDraftVerificationPlan(s,snapshot)?.commerceRequired).toBeUndefined();
 expect(bindStandaloneDraftVerificationPlan({...s,standaloneDependencyPreparation:{...s.standaloneDependencyPreparation!,commerceRequired:true}},snapshot)?.commerceRequired).toBe(true);
 expect(()=>parseStandaloneDraftVerificationPlan({...raw,commerceRequired:true})).toThrow();
});

it("binds fixed rendering only to a checkpoint whose server policy disabled functional testing",()=>{
 const original=state(),plan=createStandaloneRenderSmokePlan();
 const prepared={...original.observations[0]!,response:{...original.observations[0]!.response as object,verificationPlan:plan}};
 const smoke={...original,standaloneFunctionalTesting:false as const,observations:[prepared]};
 expect(bindStandaloneDraftVerificationPlan(smoke,snapshot)?.plan).toEqual(plan);
 expect(plan.browserChecks).toEqual([{op:"navigate",path:"/"},{op:"assert-route",path:"/"}]);
 expect(plan.readbackChecks).toEqual([]);
 expect(plan.browserSha256).toBe(digest(plan.browserChecks));
 expect(()=>parseStandaloneDraftVerificationPlan(plan)).toThrow();
 expect(()=>readStandaloneDraftVerificationPlan({...original,observations:[prepared]})).toThrow();
 expect(()=>readStandaloneDraftVerificationPlan({...original,standaloneFunctionalTesting:false})).toThrow();
 for(const bad of [{browserSha256:"f".repeat(64)},{readbackChecks:raw.readbackChecks},{verificationMode:"unknown"},{browserChecks:raw.browserChecks}]){
  expect(()=>readStandaloneDraftVerificationPlan({...smoke,observations:[{...prepared,response:{...prepared.response,verificationPlan:{...plan,...bad}}}]})).toThrow();
 }
});
