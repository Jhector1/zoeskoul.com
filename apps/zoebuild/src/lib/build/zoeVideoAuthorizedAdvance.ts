import "server-only";
import {ingestPrivateBuildMediaVideo,readPrivateBuildMedia} from "@zoeskoul/build-application";
import {createVideoPilotPollPort} from "./zoeMediaPilotJobStore";
import {advanceDurableVideoJob,VideoImportValidationError} from "./zoeVideoJobLifecycle";
import {inspectPrivateMp4} from "./privateMp4Inspector";
import {assertVideoMatchesRequest} from "./zoeVideoPilotTransport";
import type {ZoeMediaGenerationProvider,ZoeVideoGenerationRequest} from "./zoeMediaGenerationProvider";

/** Trusted callers must first authorize the current owner, project, entitlement,
 * development pilot and connected DB. This function cannot start a generation.
 * Browser and future background processing share the same durable lease. */
export async function advanceAuthorizedZoeVideo(input:{
  binding:{ownerId:string;buildProjectId:string;providerId:string;modelId:string};
  storage:Omit<Parameters<typeof readPrivateBuildMedia>[0],"assetId">;
  provider:Pick<ZoeMediaGenerationProvider<ZoeVideoGenerationRequest>,"poll">;
  pollId:string;
}){
  const {binding,storage,provider,pollId}=input;
  if(storage.actorUserId!==binding.ownerId || storage.buildProjectId!==binding.buildProjectId || !provider.poll)
    throw Error("MEDIA_VIDEO_ADVANCE_SCOPE_INVALID");
  const port=createVideoPilotPollPort(binding);
  return advanceDurableVideoJob(port,pollId,async (providerId,onCompleted)=>{
    // If a prior process persisted the immutable asset but lost the final
    // database acknowledgment, recover it under the same durable lease.
    const current=await port.read(pollId);
    const existing=await readPrivateBuildMedia({...storage,assetId:current.assetId},"video");
    if(existing){
      if(existing.asset.providerId!==binding.providerId||existing.asset.modelId!==binding.modelId)throw Error("MEDIA_VIDEO_PROVENANCE_MISMATCH");
      return {state:"completed",media:{mimeType:"video/mp4",bytes:existing.bytes},usage:null};
    }
    return onCompleted?provider.poll!(providerId,undefined,onCompleted):provider.poll!(providerId);
  },async(lease,bytes,onValidated)=>{
    const metadata=(()=>{try{
      const result=inspectPrivateMp4(bytes);
      assertVideoMatchesRequest(lease.job,result);
      return result;
    }catch{throw new VideoImportValidationError("MEDIA_VIDEO_IMPORT_VALIDATION_BLOCKED");}})();
    await onValidated?.();
    await ingestPrivateBuildMediaVideo({...storage,assetId:lease.job.assetId,providerId:binding.providerId,modelId:binding.modelId,bytes,
      inspector:{async inspect(){return metadata;}}});
  });
}
