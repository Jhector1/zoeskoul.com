import {STANDALONE_RENDER_SMOKE_MODE,STANDALONE_RENDER_SMOKE_CHECKS,STANDALONE_RENDER_SMOKE_SHA256,STANDALONE_SKIPPED_READBACK_SHA256} from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {parseBrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

const SHA=/^[a-f0-9]{64}$/;
const IDENT=/^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
const invalid=():never=>{throw Error("APP_DATABASE_RUNTIME_PLAN_DENIED");};
export type StandaloneReadbackCheck=Readonly<{table:string;keyColumn:string;keyValue:string;valueColumn:string;value:string}>;
/** Same restricted, declarative readback grammar used by the runtime journal.
 * No arbitrary SQL, expressions, schemas, user-defined casts or credentials. */
export function parseStandaloneReadbackChecks(value:unknown):readonly StandaloneReadbackCheck[]{
 if(!Array.isArray(value)||value.length<1||value.length>4)return invalid();
 const checks=value.map(raw=>{
  if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).sort().join(",")!=="keyColumn,keyValue,table,value,valueColumn")return invalid();
  const {table,keyColumn,keyValue,valueColumn,value}=raw as Record<string,unknown>;
  if(typeof table!=="string"||!IDENT.test(table)||typeof keyColumn!=="string"||!IDENT.test(keyColumn)||typeof valueColumn!=="string"||!IDENT.test(valueColumn)||keyColumn===valueColumn||typeof keyValue!=="string"||typeof value!=="string"||[keyValue,value].some(x=>Buffer.byteLength(x,"utf8")>512||x.includes("\0")))return invalid();
  return Object.freeze({table,keyColumn,keyValue,valueColumn,value});
 });
 if(Buffer.byteLength(JSON.stringify(checks),"utf8")>4096)return invalid();
 return Object.freeze(checks);
}
/** Model input is a test specification, never authorization or success evidence. */
export function parseStandaloneDraftVerificationPlan(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="browserChecks,readbackChecks")return invalid();
 const raw=value as Record<string,unknown>;
 const browserChecks=parseBrowserFunctionalChecks(raw.browserChecks);
 if(!browserChecks.some(s=>s.op==="click"))return invalid();
 const checks=parseStandaloneReadbackChecks(raw.readbackChecks);
 return Object.freeze({format:1 as const,browserChecks,readbackChecks:checks,browserSha256:digest(browserChecks),apiSha256:null,readbackSha256:digest(checks)});
}
export function createStandaloneRenderSmokePlan(){
 return Object.freeze({format:2 as const,verificationMode:STANDALONE_RENDER_SMOKE_MODE,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS,readbackChecks:Object.freeze([] as StandaloneReadbackCheck[]),browserSha256:STANDALONE_RENDER_SMOKE_SHA256,apiSha256:null,readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256});
}
export type StandaloneDraftVerificationPlan=ReturnType<typeof parseStandaloneDraftVerificationPlan>|ReturnType<typeof createStandaloneRenderSmokePlan>;
export function parseStandaloneDraftVerificationQuery(query:string){
 if(Buffer.byteLength(query,"utf8")>16384)return invalid();
 return parseStandaloneDraftVerificationPlan(JSON.parse(query));
}
/** The completed, authenticated checkpoint is the only source of this plan.
 * A compiler repair or subsequent draft edit invalidates its old digest.
 * Incomplete or missing plans are not verification evidence. */
export function readStandaloneDraftVerificationPlan(state:ZoeAgentCheckpointState):StandaloneDraftVerificationPlan|null{
 const last=state.observations.at(-1);
 if(last?.action!=="standalone-draft-prepared")return null;
 const response=last.response as {verificationPlan?:unknown}|null;
 if(response?.verificationPlan===undefined)return null;
 if(state.sourceScope!=="standalone-draft"||state.phase!=="working"||!state.stagedEdits.length||last.arguments.draftSha256!==digest([...state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path))))return invalid();
 const plan=parseStoredStandaloneVerificationPlan(response.verificationPlan);
 if((plan.format===2)!==(state.standaloneFunctionalTesting===false))return invalid();
 return plan;
}
function parseStoredStandaloneVerificationPlan(raw:unknown):StandaloneDraftVerificationPlan{
 if(raw&&typeof raw==="object"&&!Array.isArray(raw)&&(raw as {format?:unknown}).format===2){
  const expected=createStandaloneRenderSmokePlan();
  const v=raw as Record<string,unknown>;
  if(Object.keys(v).sort().join(",")!==Object.keys(expected).sort().join(",")||Object.entries(expected).some(([key,value])=>JSON.stringify(v[key])!==JSON.stringify(value)))return invalid();
  return expected;
 }
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).sort().join(",")!=="apiSha256,browserChecks,browserSha256,format,readbackChecks,readbackSha256")return invalid();
 const v=raw as Record<string,unknown>;
 const canonical=parseStandaloneDraftVerificationPlan({browserChecks:v.browserChecks,readbackChecks:v.readbackChecks});
 if(v.format!==1||v.apiSha256!==null||v.browserSha256!==canonical.browserSha256||v.readbackSha256!==canonical.readbackSha256)return invalid();
 return canonical;
}
/** Server-derived correlation with the dependency-sealed candidate. Not a receipt. */
export function bindStandaloneDraftVerificationPlan(state:ZoeAgentCheckpointState,snapshotSha256:string){
 const plan=readStandaloneDraftVerificationPlan(state);
 if(!plan)return null;
 if(!SHA.test(snapshotSha256)||state.standaloneDependencyPreparation?.snapshotSha256!==snapshotSha256||state.standaloneDependencyPreparation.draftSha256!==state.observations.at(-1)?.arguments.draftSha256)return invalid();
 // A prior confirmed terminal browser rejection of these exact staged bytes
 // permits a fresh isolated attempt only for a different browser plan. Initial
 // and ambiguous attempts retain their original canonical identity.
 const draftSha256=state.observations.at(-1)?.arguments.draftSha256;
 const corrected=plan.format===1&&state.observations.some(o=>o.action==="standalone-browser-rejected"&&(o.arguments.draftSha256===draftSha256||o.arguments.snapshotSha256===snapshotSha256)&&typeof o.arguments.planSha256==="string"&&SHA.test(o.arguments.planSha256)&&o.arguments.planSha256!==plan.browserSha256);
 return Object.freeze({snapshotSha256,plan,...(state.standaloneDependencyPreparation.commerceRequired?{commerceRequired:true as const}:{}),...(corrected?{planAttemptSha256:plan.browserSha256}:{})});
}

/** Retain the original functional expectations across source repair. This is
 * still a specification, not a candidate binding or passed evidence. */
export function readStandaloneRepairVerificationPlan(observations:ZoeAgentCheckpointState["observations"]):StandaloneDraftVerificationPlan|null{
 const latest=[...observations].reverse().find(o=>o.action==="standalone-draft-prepared"||o.action==="standalone-browser-rejected"||o.action==="standalone-compiler-preflight-rejected");
 if(!latest||latest.action==="standalone-draft-prepared")return null;
 const raw=(latest.response as {verificationPlan?:unknown}|null)?.verificationPlan;
 return raw===undefined?null:parseStoredStandaloneVerificationPlan(raw);
}
/** Debug sequencing may add readiness assertions, but it
 * cannot remove a prior assertion, alter an exact synthetic mutation/value,
 * invent a successful receipt, or change independently verified DB outcomes. */
export function preservesStandaloneBrowserExpectations(retained:StandaloneDraftVerificationPlan,proposed:StandaloneDraftVerificationPlan):boolean{
 if(retained.format!==1||proposed.format!==1||retained.readbackSha256!==proposed.readbackSha256)return false;
 const original=retained.browserChecks;
 const revised=proposed.browserChecks;
 const mutation=(s:typeof original[number])=>!s.op.startsWith("assert-");
 if(JSON.stringify(original.filter(mutation))!==JSON.stringify(revised.filter(mutation)))return false;
 // Every prior action and assertion remains in its original relative order.
 let i=0;
 for(const step of revised)if(i<original.length&&JSON.stringify(step)===JSON.stringify(original[i]))i++;
 return i===original.length;
}
export function selectStandaloneRepairVerificationPlan(observations:ZoeAgentCheckpointState["observations"],query:string):StandaloneDraftVerificationPlan|undefined{
 const retained=readStandaloneRepairVerificationPlan(observations);
 const proposed=query.trim()?parseStandaloneDraftVerificationQuery(query):undefined;
 if(retained&&proposed&&(retained.browserSha256!==proposed.browserSha256||retained.readbackSha256!==proposed.readbackSha256)){
  const latest=[...observations].reverse().find(o=>o.action==="standalone-draft-prepared"||o.action==="standalone-browser-rejected"||o.action==="standalone-compiler-preflight-rejected");
  if(latest?.action!=="standalone-browser-rejected"||!preservesStandaloneBrowserExpectations(retained,proposed))return invalid();
  return proposed;
 }
 return retained??proposed;
}
