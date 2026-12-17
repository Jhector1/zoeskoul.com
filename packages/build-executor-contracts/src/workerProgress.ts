import {BROWSER_CHECK_MAX_STEPS} from "./browserFunctionalChecks";
/** Presentation only. No source, logs, user data, commands or verification authority. */
export const WORKER_PROGRESS_STAGES = ["journal","workspace","workspace-permissions","dependency-prepare","dependency-install","vite-build","typescript","artifact","startup","ssr","health","client-assets","browser","database-readback","cleanup","workspace-cleanup"] as const;
export type WorkerProgressStage = typeof WORKER_PROGRESS_STAGES[number];
export const BROWSER_PROGRESS_OPERATIONS = ["navigate","click","fill","select","assert-route","assert-role","assert-text","assert-value"] as const;
export type BrowserProgressOperation=typeof BROWSER_PROGRESS_OPERATIONS[number];
export type BrowserProgressStep=Readonly<{index:number;operation:BrowserProgressOperation;state:"running"|"completed"|"failed"}>;
export const WORKER_PROGRESS_MAX_EVENTS=64;
export type WorkerProgress = Readonly<{sequence:number;stage:WorkerProgressStage;browserStep?:BrowserProgressStep}>;
export function parseBrowserProgressStep(value:unknown):BrowserProgressStep|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).sort().join(",")!=="index,operation,state"||typeof v.index!=="number"||!Number.isSafeInteger(v.index)||v.index<0||v.index>=BROWSER_CHECK_MAX_STEPS||typeof v.operation!=="string"||!(BROWSER_PROGRESS_OPERATIONS as readonly string[]).includes(v.operation)||(v.state!=="running"&&v.state!=="completed"&&v.state!=="failed"))return null;
  return {index:v.index,operation:v.operation as BrowserProgressOperation,state:v.state};
}
export type WorkerProgressScope = Readonly<{requestId:string;buildProjectId:string;sourceVersion:number}>;
export function isWorkerProgressStage(value:unknown):value is WorkerProgressStage {
  return typeof value==="string"&&(WORKER_PROGRESS_STAGES as readonly string[]).includes(value);
}
export function parseWorkerProgress(value:unknown):WorkerProgress|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(typeof v.sequence!=="number"||!Number.isSafeInteger(v.sequence)||v.sequence<1||v.sequence>WORKER_PROGRESS_MAX_EVENTS||!isWorkerProgressStage(v.stage))return null;
  const keys=Object.keys(v).sort().join(",");
  if(keys==="sequence,stage")return {sequence:v.sequence,stage:v.stage};
  const browserStep=keys==="browserStep,sequence,stage"&&v.stage==="browser"?parseBrowserProgressStep(v.browserStep):null;
  return browserStep?{sequence:v.sequence,stage:v.stage,browserStep}:null;
}
export function parseWorkerProgressScope(value:unknown):WorkerProgressScope|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).length!==3||typeof v.requestId!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.requestId)||typeof v.buildProjectId!=="string"||v.buildProjectId.length<1||v.buildProjectId.length>160||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<0)return null;
  return {requestId:v.requestId,buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion};
}
export function sameWorkerProgressScope(a:WorkerProgressScope,b:WorkerProgressScope):boolean {
  return a.requestId===b.requestId&&a.buildProjectId===b.buildProjectId&&a.sourceVersion===b.sourceVersion;
}
