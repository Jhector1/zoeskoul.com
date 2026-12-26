export type SavedGenerationTask=Readonly<{id:string;sourceVersion:number;nextStep:number;phase:string;stagedFileCount:number;updatedAt:string;resumable:boolean}>;

export type InitialApplicationPresentation=Readonly<{
  header:string;
  activity:string;
  recoveryNotice:string|null;
}>;

/** Presentation-only view of the private zero-head lifecycle. Internal source
 * version zero remains an authority/CAS identity, but is never a saved-version
 * label. */
export function initialApplicationPresentation(input:Readonly<{
  sourceVersion:number;
  executionState?:"idle"|"running"|"stopping";
  executionStage?:"saving"|"recovering-verification"|"queued"|"waiting-authorization"|null;
  taskPhase?:string;
  assistantBusy?:boolean;
}>):InitialApplicationPresentation {
  if(input.sourceVersion>0)return {header:`Revision ${input.sourceVersion}`,activity:"Application ready",recoveryNotice:null};
  const base={header:"Creating your application",recoveryNotice:null};
  if(input.executionStage==="queued")return {header:"New project",activity:"Request queued…",recoveryNotice:null};
  if(input.executionState==="stopping")return {...base,activity:"Stopping generation…"};
  if(input.executionStage==="waiting-authorization"&&input.executionState==="running")return {...base,activity:"Waiting for connector authorization…"};
  if(input.executionStage==="recovering-verification"&&input.executionState==="running")return {...base,activity:"Recovering verification…",
    recoveryNotice:"Recovering verification automatically. Your generated work is preserved."};
  if(input.executionStage==="saving"||(input.taskPhase==="proposal-ready"&&(input.executionState==="running"||input.assistantBusy)))return {...base,activity:"Finalizing your application…"};
  if(input.taskPhase==="proposal-ready")return {...base,activity:"Verified draft ready",recoveryNotice:"Your verified draft is preserved and has not been saved yet."};
  if(input.taskPhase==="verification-pending")return input.executionState==="running"||input.assistantBusy?{...base,activity:"Verifying application…"}:{...base,activity:"Verification paused",recoveryNotice:"Your generated work is preserved. Resume the saved task when you are ready."};
  if(input.taskPhase==="media-pending")return {...base,activity:"Preparing application…"};
  if(input.taskPhase==="working"&&input.executionState==="running")return {...base,activity:"Generating application…"};
  if(input.assistantBusy||input.executionState==="running")return {header:"New project",activity:"Zoé is working…",recoveryNotice:null};
  return {header:"New project",activity:"Ready when you are",recoveryNotice:null};
}

/** Owner-scoped API results are newest-first. A different revision is export-only. */
export function groupSavedGenerationTasks(tasks:readonly SavedGenerationTask[],sourceVersion:number){
  return {current:tasks.filter(task=>task.sourceVersion===sourceVersion),older:tasks.filter(task=>task.sourceVersion!==sourceVersion)};
}

/** Show recovery only when the canonical execution is idle. An authorization
 * prompt for an active execution remains a separate control. */
export function savedDraftPresentation(input:Readonly<{executionState?:"idle"|"running"|"stopping";busy:boolean;admin:boolean;current:readonly SavedGenerationTask[];older:readonly SavedGenerationTask[];selected?:SavedGenerationTask}>){
 const idle=input.executionState==="idle"&&!input.busy;
 const older=idle?input.older.filter(t=>input.admin||t.sourceVersion>0&&t.phase==="verification-pending"):[];
 return {show:idle&&(input.current.length>0||older.length>0),older,showResume:idle&&input.selected?.resumable===true};
}

/** Refresh selects the newest resumable task for this revision, never an older draft. */
export function preferredSavedGenerationTaskId(tasks:readonly SavedGenerationTask[],sourceVersion:number):string{
  const {current}=groupSavedGenerationTasks(tasks,sourceVersion);
  return current.find(task=>task.resumable)?.id??current[0]?.id??"";
}

/** Status polling is read-only and has its own budget, separate from draft export. */
export const ZOE_TASK_STATUS_POLL_MS=10_000;
export const ZOE_TASK_STATUS_READS_PER_HOUR=600;
export function nextZoeTaskStatusPoll(input:Readonly<{
  active:boolean;refreshPending:boolean;failures:number;retryAfterMs?:number;
}>):number|null {
  if(input.failures>0){
    const backoff=Math.min(60_000,ZOE_TASK_STATUS_POLL_MS*2**Math.min(input.failures-1,3));
    const retry=Number.isFinite(input.retryAfterMs)?Math.min(3_600_000,Math.max(0,input.retryAfterMs!)):0;
    return Math.max(backoff,retry);
  }
  return input.active||input.refreshPending?ZOE_TASK_STATUS_POLL_MS:null;
}

/** Select resume options from authenticated task metadata, never from its title,
 * local preferences, phase, or an untrusted guess about the draft lane. */
export function savedGenerationResumeOptions(value:unknown,sourceVersion:number,preferences:Readonly<{
  autoContinue:boolean;autoApply:boolean;upgradeExistingMedia:boolean;
}>):Readonly<{autoContinue:boolean;autoApplyVerified?:true;upgradeExistingMedia?:true}>|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const envelope=value as Record<string,unknown>;
  const raw=envelope.resume;
  if(envelope.ok!==true||!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const task=raw as Record<string,unknown>;
  if(task.sourceVersion!==sourceVersion)return null;
  if(task.savedRepair===true)return sourceVersion>0&&task.sourceScope==="ordinary"&&!preferences.upgradeExistingMedia?{autoContinue:preferences.autoContinue}:null;
  // Explicit resume of the original private first-generation task must still
  // finish via verified promotion, regardless of the later-edit auto-apply preference.
  if(sourceVersion===0){
    if(preferences.upgradeExistingMedia||(task.sourceScope!=="ordinary"&&task.sourceScope!=="standalone-draft"))return null;
    return {autoContinue:preferences.autoContinue,autoApplyVerified:true};
  }
  if(task.sourceScope==="standalone-draft")return preferences.upgradeExistingMedia?null:{autoContinue:preferences.autoContinue,
    ...(preferences.autoApply?{autoApplyVerified:true as const}:{})};
  if(task.sourceScope!=="ordinary")return null;
  return {autoContinue:preferences.autoContinue,
    ...(preferences.autoContinue&&preferences.autoApply?{autoApplyVerified:true as const}:{}),
    ...(preferences.upgradeExistingMedia?{upgradeExistingMedia:true as const}:{})};
}

/** Treat the authenticated metadata as an exact recovery target, not an instruction to spend. */
export function readSavedProviderRecovery(value:unknown,sourceVersion:number,nextStep:number){
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const envelope=value as Record<string,unknown>,resume=envelope.resume;
  if(envelope.ok!==true||!resume||typeof resume!=="object"||Array.isArray(resume))return null;
  const data=resume as Record<string,unknown>,raw=data.providerRecovery;
  if(!Object.hasOwn(data,"providerRecovery"))return null;
  if(data.sourceVersion!==sourceVersion||!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Provider recovery metadata changed. Refresh Saved generation work before continuing.");
  const p=raw as Record<string,unknown>;
  if(Object.keys(p).sort().join(",")!=="draftSha256,nextStep"||p.nextStep!==nextStep||!Number.isSafeInteger(nextStep)||nextStep<1||nextStep>=2147483647||typeof p.draftSha256!=="string"||! /^[a-f0-9]{64}$/.test(p.draftSha256))throw Error("Provider recovery metadata changed. Refresh Saved generation work before continuing.");
  return {nextStep,draftSha256:p.draftSha256};
}
