import { ZOE_AGENT_EXECUTION_HEADER, ZOE_AGENT_STOP_HEADER, isZoeOperationUuid } from "./aiBillingOperationIdentity";
export type ZoeAssistantRequestPhase = "generating" | "stopping" | "saving";
/** Receipt observation is busy but not an authenticated Stop target. */
export type ZoeComposerRequestPhase = ZoeAssistantRequestPhase | "reconnecting";

type ZoeStopResult = "stopping" | "stopped" | "finished" | "unavailable";

/** Shared exact-execution Stop command; never abort it with the generation fetch. */
export async function requestZoeAgentStop(url:string,id:string):Promise<ZoeStopResult> {
  if(!isZoeOperationUuid(id))return "unavailable";
  try {
    const response=await fetch(url,{method:"POST",credentials:"same-origin",keepalive:true,signal:AbortSignal.timeout(10_000),
      headers:{[ZOE_AGENT_STOP_HEADER]:id}});
    const value=await response.json().catch(()=>null);
    return response.ok && ["stopping","stopped","finished"].includes(value?.executionState)
      ? value.executionState as ZoeStopResult : "unavailable";
  }catch{return "unavailable";}
}

/** Local saving remains non-cancelable; recovered server saving uses its existing
 * exact-execution commit fence, which may acknowledge Stop or report finished. */
export function zoeComposerRequestPhase(input:{local:ZoeAssistantRequestPhase|null;applying:boolean;
  recoveredState?:"idle"|"running"|"stopping";recoveredId?:string|null;stopRequested:boolean;
  receiptPending?:boolean}):ZoeComposerRequestPhase|null {
  if(input.local)return input.local;
  if(input.applying)return "saving";
  // A pre-receipt snapshot may still say idle or refer to another execution.
  if(input.receiptPending)return "reconnecting";
  if(!isZoeOperationUuid(input.recoveredId??""))return null;
  if(input.recoveredState==="stopping"||(input.recoveredState==="running"&&input.stopRequested))return "stopping";
  return input.recoveredState==="running"?"generating":null;
}

/** Only a current execution or local mutation owns the action button.
 * Recovery never grants permission to resume or spend. An explicit fresh
 * instruction still has to pass atomic server admission for this revision. */
export function zoeComposerAvailability(input: Parameters<typeof zoeComposerRequestPhase>[0] & {
  recovering: boolean;
  ready: boolean;
  submitting: boolean;
}) {
  const phase = zoeComposerRequestPhase(input.recovering
    ? {...input, recoveredState: undefined, receiptPending: false}
    : input);
  return {phase, canSubmit: input.ready && !input.submitting && phase === null};
}

/** Cancellation is valid only before a source mutation is handed off. */
export function createZoeAssistantRequestControl() {
  const controller = new AbortController();
  let saving = false;
  let activeEdit: {url:string;id:string;background:boolean} | null = null;
  let stopResult: Promise<"stopping"|"stopped"|"finished"|"unavailable"> | null = null;
  function sendStop() {
    if (!activeEdit || stopResult) return;
    const {url,id}=activeEdit;
    // Independent request: aborting the generation fetch must not abort Stop.
    stopResult=requestZoeAgentStop(url,id);
  }
  return {
    signal: controller.signal,
    get executionId(){return activeEdit?.id??null;},
    cancel(): boolean {
      if (saving || controller.signal.aborted) return false;
      sendStop();
      controller.abort();
      return true;
    },
    release():void {
      if (!saving && activeEdit?.background) controller.abort();
      else this.cancel();
    },
    async fetchEdit(url:string,init:RequestInit,background=false,stopUrl=url):Promise<Response> {
      controller.signal.throwIfAborted();
      const id=crypto.randomUUID();
      activeEdit={url:stopUrl,id,background};
      const headers=new Headers(init.headers);
      headers.set(ZOE_AGENT_EXECUTION_HEADER,id);
      return fetch(url,{...init,headers,signal:controller.signal});
    },
    /** Admission identity is known before POST, so explicit Stop can fence a
     * lost acknowledgement or a request that has not yet been admitted. Tab
     * release only aborts observation, never sends Stop for this command. */
    async fetchCommand(url:string,init:RequestInit,id:string,stopUrl:string):Promise<Response>{
      controller.signal.throwIfAborted();
      if(!isZoeOperationUuid(id)||activeEdit)throw Error("GENERATION_COMMAND_ID_INVALID");
      activeEdit={url:stopUrl,id,background:true};
      // A transport timeout is an uncertain receipt, never an explicit Stop.
      return fetch(url,{...init,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20_000)])});
    },
    async stopAcknowledged():Promise<boolean> {
      return stopResult!==null && (await stopResult)!=="unavailable";
    },
    async stopNotice():Promise<string> {
      const state=stopResult ? await stopResult : null;
      if(state==="stopping")return "Stop acknowledged. The server is finishing the current admitted operation; no further generation steps will be admitted. Saved work remains available.";
      if(state==="finished")return "The generation already ended. Refresh saved source and generation work to see its final outcome.";
      if(state==="stopped")return "Generation stopped. Saved work remains available; no late proposal will be applied.";
      if(state==="unavailable")return "Stopped in this tab, but the server did not acknowledge Stop. Do not resume until the active request has ended.";
      return "Request stopped in this tab. A provider operation already sent may still finish and use credits.";
    },
    check(): void {
      controller.signal.throwIfAborted();
    },
    beginSave(): void {
      controller.signal.throwIfAborted();
      saving = true;
    },
  };
}
