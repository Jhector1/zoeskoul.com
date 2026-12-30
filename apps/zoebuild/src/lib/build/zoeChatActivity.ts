import {ZOE_CHAT_MESSAGE_MAX_UTF8_BYTES,parseZoeChatSubmission} from "./zoeChatHistoryContract";

import {parseWorkerProgress,parseBrowserProgressStep,type BrowserProgressStep,type BrowserDebugCommand,type WorkerProgress} from "@zoeskoul/build-executor-contracts";
export const ZOE_WORKER_STAGE_LABELS={journal:"Preparing verification",workspace:"Preparing application", "workspace-permissions":"Preparing isolated workspace", "dependency-prepare":"Preparing verified dependencies", "dependency-install":"Installing dependencies", "vite-build":"Building application",typescript:"Checking TypeScript",artifact:"Inspecting build artifact",startup:"Starting application",ssr:"Checking server rendering",health:"Checking runtime health","client-assets":"Checking client assets",browser:"Testing application in browser","database-readback":"Checking persistent database records",cleanup:"Closing verification runtime","workspace-cleanup":"Cleaning verification workspace"} satisfies Record<WorkerProgress["stage"],string>;

/** Bounded display facts, derived only from the already validated Worker result. */
export const ZOE_VERIFICATION_ACTIVITY_LABELS={
  "build-passed":"Production build passed",
  "worker-rejected":"Worker rejected candidate",
  "runtime-passed":"Runtime HTTP checks passed",
  "runtime-failed":"Runtime verification did not pass",
  "browser-passed":"Browser smoke passed",
  "browser-warning":"Browser check incomplete · review warnings",
  "browser-failed":"Browser verification did not pass",
  "functional-passed":"Requested functional checks passed",
  "functional-failed":"A functional check did not pass",
  "verification-unconfirmed":"Verification evidence unavailable",
  "database-passed":"Independent database assertions passed",
} as const;
export type ZoeVerificationActivityCheck=keyof typeof ZOE_VERIFICATION_ACTIVITY_LABELS;
function isVerificationCheck(value:unknown):value is ZoeVerificationActivityCheck {
  return typeof value==="string"&&Object.prototype.hasOwnProperty.call(ZOE_VERIFICATION_ACTIVITY_LABELS,value);
}
/** Do not infer runtime or browser success from a successful compilation. No raw
 * diagnostics, source, hashes, test plans or simulated sub-stage durations. */
export function verificationActivityChecks(result:Readonly<{outcome?:string;reason:string;artifactSha256:string|null;runtimeSmoke?:Readonly<{state:string;stage?:string;browserSmoke?:string;functionalVerification?:unknown;browserDiagnostic?:string}>}>):ZoeVerificationActivityCheck[] {
  const checks:ZoeVerificationActivityCheck[]=[];
  if(result.artifactSha256&&["runner-passed","runner-runtime-rejected","runner-runtime-unverified"].includes(result.reason)){
    checks.push("build-passed");
    const smoke=result.runtimeSmoke;
    if(result.outcome==="saved-with-warnings"&&smoke?.stage==="browser")checks.push("runtime-passed","browser-warning");
    else if(smoke?.state==="passed"){
      checks.push("runtime-passed");
      if(smoke.browserSmoke==="passed"){
        checks.push("browser-passed");
        if(smoke.functionalVerification)checks.push("functional-passed");
      }
    }else if(smoke?.state==="failed"){
      checks.push("runtime-failed");
      if(smoke.stage==="browser"){
        checks.push("browser-failed");
        if(smoke.browserDiagnostic==="BROWSER_FUNCTIONAL_STEP_FAILED"&&smoke.functionalVerification)checks.push("functional-failed");
      }
    }
  }else if(result.reason==="runner-build-rejected")checks.push("worker-rejected");
  else checks.push("verification-unconfirmed");
  return checks;
}

/** These labels describe the action selected in an actual structured model
 * response, NOT a completed tool operation, verified change, or provider commentary. */
export const ZOE_AGENT_ACTIVITY_ACTION_LABELS={
  list:"Reviewing the project structure",
  read:"Reviewing source files",
  read_many:"Reviewing source files",
  inspect:"Reviewing source files",
  search:"Finding relevant source",
  patch:"Refining the working draft",
  stage:"Preparing draft changes",
  read_staged:"Reviewing the working draft",
  unstage:"Reconsidering a draft change",
  propose:"Preparing a proposal for verification",
  media_list:"Reviewing existing media",
  shopify_discover:"Reviewing authorized Shopify content",
  database_schema:"Inspecting development database structure",
  mail_prepare:"Preparing a ZoeMail proposal for review",
  media_select:"Selecting existing media",
  media_generate:"Preparing an image request",
  functional_plan:"Preparing functional checks",
  page_plan:"Planning website pages",
} as const;
export type ZoeAgentActivityAction=keyof typeof ZOE_AGENT_ACTIVITY_ACTION_LABELS;
/** Only a short, explicitly public model update, never a reasoning trace or
 * raw structured action. A malformed presentation field must not lose work. */
export function normalizeZoeAgentPublicUpdate(value:unknown):string|undefined {
  if(typeof value!=="string")return undefined;
  const text=value.trim();
  if(!text||text.length>400||/[\x00-\x1f\x7f]/.test(text)||text.includes("```"))return undefined;
  return text;
}
export function isZoeAgentActivityAction(value:unknown):value is ZoeAgentActivityAction {
  return typeof value==="string"&&Object.prototype.hasOwnProperty.call(ZOE_AGENT_ACTIVITY_ACTION_LABELS,value);
}

/** Server-originated presentation evidence. Never an AI instruction or a save receipt. */
type DebugActivityStep=Readonly<{index:number;operation:BrowserDebugCommand["op"];state:"running"|"completed"|"failed"}>;
function parseDebugActivityStep(value:unknown):DebugActivityStep|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="index,operation,state"||typeof v.index!=="number"||!Number.isSafeInteger(v.index)||v.index<0||v.index>191||typeof v.operation!=="string"||!["navigate","click","fill","select","assert-route","assert-role","assert-text","assert-value","snapshot","screenshot","reload","close","press","resize","scroll","wait"].includes(v.operation)||(v.state!=="running"&&v.state!=="completed"&&v.state!=="failed"))return null;
 return {index:v.index,operation:v.operation as BrowserDebugCommand["op"],state:v.state};
}
export type ZoeChatActivity =
  | Readonly<{kind:"commentary";text:string}>
  | Readonly<{kind:"browser";executionId:string;attemptId:string;step:BrowserProgressStep;debug?:undefined}>
  | Readonly<{kind:"browser";executionId:string;attemptId:string;step:DebugActivityStep;debug:true}>
  | Readonly<{kind:"image";assetId:string;stepId?:string}>
  | Readonly<{kind:"step";stage:"model"|"verification"|"image"|"web-search"|"source-read";executionId:string;state:"running";startedAt:number;workerProgress?:WorkerProgress}>
  | Readonly<{kind:"step";stage:"model"|"verification"|"image"|"web-search"|"source-read";executionId:string;state:"completed"|"failed"|"rejected";startedAt:number;elapsedMs:number;checks?:readonly ZoeVerificationActivityCheck[];action?:ZoeAgentActivityAction;publicUpdate?:string}>;
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const integer=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
export function parseZoeChatActivity(value:unknown):ZoeChatActivity|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(v.kind==="commentary"&&typeof v.text==="string"&&v.text.trim()&&
    new TextEncoder().encode(JSON.stringify({kind:v.kind,text:v.text})).length<=ZOE_CHAT_MESSAGE_MAX_UTF8_BYTES)
    return {kind:"commentary",text:v.text};
  if(v.kind==="browser"){
    if(v.debug===true){const step=parseDebugActivityStep(v.step);return Object.keys(v).sort().join(",")==="attemptId,debug,executionId,kind,step"&&uuid(v.executionId)&&uuid(v.attemptId)&&step?{kind:"browser",debug:true,executionId:v.executionId,attemptId:v.attemptId,step}:null;}
    const step=parseBrowserProgressStep(v.step);
    return Object.keys(v).sort().join(",")==="attemptId,executionId,kind,step"&&uuid(v.executionId)&&uuid(v.attemptId)&&step?{kind:"browser",executionId:v.executionId,attemptId:v.attemptId,step}:null;
  }
  if(v.kind==="image"&&typeof v.assetId==="string"&&/^asset_[a-f0-9]{32}$/.test(v.assetId)){
    if(v.stepId!==undefined&&!uuid(v.stepId))return null;
    return {kind:"image",assetId:v.assetId,...(v.stepId!==undefined?{stepId:v.stepId}:{})};
  }
  if(v.kind!=="step"||(v.stage!=="model"&&v.stage!=="verification"&&v.stage!=="image"&&v.stage!=="web-search"&&v.stage!=="source-read")||!uuid(v.executionId)||!integer(v.startedAt)||v.startedAt<1)return null;
  if(v.state==="running"){
    const progress=v.workerProgress===undefined?undefined:parseWorkerProgress(v.workerProgress);
    if(v.workerProgress!==undefined&&(v.stage!=="verification"||!progress||progress.browserStep!==undefined))return null;
    return v.checks===undefined&&v.action===undefined&&v.publicUpdate===undefined?{kind:"step",stage:v.stage,executionId:v.executionId,state:"running",startedAt:v.startedAt,...(progress?{workerProgress:progress}:{})}:null;
  }
  if(v.workerProgress!==undefined)return null;
  if((v.state==="completed"||v.state==="failed"||v.state==="rejected")&&integer(v.elapsedMs)){
    const checks=v.checks;
    const action=v.action;
    if(action!==undefined&&(v.stage!=="model"||v.state!=="completed"||!isZoeAgentActivityAction(action)))return null;
    const publicUpdate=normalizeZoeAgentPublicUpdate(v.publicUpdate);
    if(v.publicUpdate!==undefined&&(!action||!publicUpdate||publicUpdate!==v.publicUpdate))return null;
    if(checks!==undefined&&(v.stage!=="verification"||!Array.isArray(checks)||!checks.length||checks.length>10||!checks.every(isVerificationCheck)||new Set(checks).size!==checks.length))return null;
    return {kind:"step",stage:v.stage,executionId:v.executionId,state:v.state,startedAt:v.startedAt,elapsedMs:v.elapsedMs,...(checks!==undefined?{checks:checks as ZoeVerificationActivityCheck[]}:{}),...(action!==undefined?{action}:{}),...(publicUpdate!==undefined?{publicUpdate}:{})};
  }
  return null;
}
export function decodeZoeChatActivityRow(value:unknown) {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const row=value as Record<string,unknown>;
  if(row.role!=="activity"||!integer(row.savedVersion)||row.savedVersion<0)return null;
  const turn=parseZoeChatSubmission({...row,role:"assistant"});
  if(!turn)return null;
  try {
    const activity=parseZoeChatActivity(JSON.parse(turn.text));
    return activity?{role:"assistant" as const,text:"",clientTurnId:turn.clientTurnId,savedVersion:row.savedVersion,activity}:null;
  }catch{return null;}
}
/** A running verification may advance only to a strictly newer observed stage.
 * The terminal receipt still independently decides success or failure. */
export function canAdvanceZoeWorkerProgress(prior:ZoeChatActivity,next:ZoeChatActivity):boolean {
  return prior.kind==="step"&&next.kind==="step"&&prior.stage==="verification"&&next.stage==="verification"&&prior.state==="running"&&next.state==="running"&&prior.executionId===next.executionId&&prior.startedAt===next.startedAt&&!!next.workerProgress&&next.workerProgress.sequence>(prior.workerProgress?.sequence??0);
}
/** An existing running step may only advance to its own terminal state. */
export function canCompleteZoeChatActivity(prior:ZoeChatActivity,next:ZoeChatActivity):boolean {
  if(prior.kind==="browser"&&next.kind==="browser")return prior.debug===next.debug&&prior.executionId===next.executionId&&prior.attemptId===next.attemptId&&prior.step.index===next.step.index&&prior.step.operation===next.step.operation&&prior.step.state==="running"&&next.step.state!=="running";
  return prior.kind==="step"&&next.kind==="step"&&prior.state==="running"&&next.state!=="running"&&
    prior.stage===next.stage&&prior.executionId===next.executionId&&prior.startedAt===next.startedAt;
}
