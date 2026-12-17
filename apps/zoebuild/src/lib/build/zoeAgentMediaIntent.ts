import {createHash} from "node:crypto";
import {readZoeReferencePlacementReferences,type ZoeImagePlacementUsage} from "./zoeVideoReferencePlacement";

/** Encrypted checkpoint input. The request ID is created by the server before
 * any media dispatch. The port must use that ID with the existing exclusive
 * generation job, never create a new one when a task resumes. */
export type ZoeAgentImageIntent=Readonly<{
  requestId:string;prompt:string;usage:ZoeImagePlacementUsage;aspectRatio:"1:1"|"3:2"|"2:3";
}>;
export type ZoeAgentImageDeclineReason="INSUFFICIENT_CREDITS"|"MEDIA_STORAGE_CAPACITY_REQUIRED";
export type ZoeAgentImageResult=Readonly<{state:"ready";assetId:string;reference:string}> | Readonly<{state:"paused"}> | Readonly<{state:"not-dispatched";reason:ZoeAgentImageDeclineReason}>;
export function isAgentImageDeclineReason(reason:unknown):reason is ZoeAgentImageDeclineReason {
  return reason==="INSUFFICIENT_CREDITS"||reason==="MEDIA_STORAGE_CAPACITY_REQUIRED";
}
/** A terminal non-dispatch receipt is not a generated asset or a spend authorization. */
export function agentImageDeclinedObservation(intent:ZoeAgentImageIntent,reason:ZoeAgentImageDeclineReason){
  if(!isZoeAgentImageIntent(intent)||!isAgentImageDeclineReason(reason))throw Error("AGENT_MEDIA_RECEIPT_INVALID");
  return {action:"media-generation-declined",arguments:{requestId:intent.requestId,usage:intent.usage,aspectRatio:intent.aspectRatio,promptSha256:agentImagePromptDigest(intent.prompt)},response:{state:"not-dispatched",reason,instruction:"No new image was dispatched. Complete the website with existing authorized assets or a deliberate CSS-based design. Do not request more generated images in this task or invent image references. Disclose that optional generated imagery was not added."}};
}
export type ZoeAgentImagePort=(intent:ZoeAgentImageIntent)=>Promise<ZoeAgentImageResult>;
export function isZoeAgentImageIntent(value:unknown):value is ZoeAgentImageIntent {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  return Object.keys(v).length===4 && typeof v.requestId==="string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.requestId) &&
    typeof v.prompt==="string" && v.prompt.length>0 && v.prompt.length<=4000 && v.prompt.trim()===v.prompt &&
    (v.usage==="image-card"||v.usage==="image-hero") && (v.aspectRatio==="1:1"||v.aspectRatio==="3:2"||v.aspectRatio==="2:3");
}
/** Exact native-placement result, not an arbitrary provider or browser URL. */
export function agentImageObservation(intent:ZoeAgentImageIntent,result:ZoeAgentImageResult) {
  if(result.state!=="ready"||result.assetId!==`asset_${intent.requestId.replaceAll("-","")}`)throw Error("AGENT_MEDIA_RECEIPT_INVALID");
  const [reference]=readZoeReferencePlacementReferences(result.assetId,intent.usage,[result.reference]);
  if(!reference)throw Error("AGENT_MEDIA_RECEIPT_INVALID");
  return {action:"media_generate",arguments:{requestId:intent.requestId,usage:intent.usage,aspectRatio:intent.aspectRatio,promptSha256:agentImagePromptDigest(intent.prompt)},response:{assetId:result.assetId,reference:reference.path}};
}

export function agentImagePromptDigest(prompt:string):string {
  return createHash("sha256").update(prompt.trim()).digest("hex");
}
/** Only server-recorded, exact successful image observations qualify. Older
 * receipts need no prompt hash to be usable for source integration. */
export function retainedAgentImageEvidence(observations:readonly {action:string;arguments:Record<string,unknown>;response:unknown}[]) {
  const receipts=new Map<string,{assetId:string;reference:string;usage:ZoeImagePlacementUsage;aspectRatio:ZoeAgentImageIntent["aspectRatio"];promptSha256?:string}>();
  for(const observation of observations){
    if(observation.action!=="media_generate")continue;
    const {requestId,usage,aspectRatio,promptSha256}=observation.arguments;
    if(!isZoeAgentImageIntent({requestId,usage,aspectRatio,prompt:"receipt validation"}))continue;
    const response=observation.response;
    if(!response||typeof response!=="object"||Array.isArray(response))continue;
    const {assetId,reference}=response as Record<string,unknown>;
    if(assetId!==`asset_${(requestId as string).replaceAll("-","")}`||typeof assetId!=="string"||typeof reference!=="string")continue;
    try{readZoeReferencePlacementReferences(assetId,usage,[reference]);}catch{continue;}
    receipts.set(assetId,{assetId,reference,usage:usage as ZoeImagePlacementUsage,aspectRatio:aspectRatio as ZoeAgentImageIntent["aspectRatio"],
      ...(typeof promptSha256==="string"&&/^[a-f0-9]{64}$/.test(promptSha256)?{promptSha256}:{})});
  }
  return [...receipts.values()];
}
/** After repeated invalid actions following paid image work, switch the
 * execution strategy to integration. New images are not needed merely to
 * recover the structured action. Derive this from retained observations. */
export function needsAgentImageIntegrationRecovery(observations:readonly {action:string;arguments:Record<string,unknown>;response:unknown}[],stagedSources:readonly {content:string}[]):boolean {
  const receipts=retainedAgentImageEvidence(observations);
  if(!receipts.length)return false;
  // Once recovery has selected the existing paid assets, staging one image
  // must not silently re-enable new generation. Keep the decision until this
  // operation ends. A new owner instruction creates a new operation.
  if(observations.some(item=>item.action==="media-integration-recovery"))return true;
  if(stagedSources.some(source=>receipts.some(receipt=>source.content.includes(receipt.reference))))return false;
  let rejected=0;
  for(let index=observations.length-1;index>=0;index--){
    const observation=observations[index]!;
    if(observation.action==="media_generate")break;
    if(observation.action==="model-step-rejected")rejected++;
  }
  return rejected>=2;
}
