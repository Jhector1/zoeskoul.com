import "server-only";
import {resolveZoeGeminiVideoKey} from "./zoeGeminiVideoCredential";
import {ingestPrivateBuildMediaVideo,readPrivateBuildMedia} from "@zoeskoul/build-application";
import {createCreditMeteredVideoPollPort} from "./zoeMediaJobStore";
import {advanceDurableVideoJob,VideoImportValidationError} from "./zoeVideoJobLifecycle";
import {inspectPrivateMp4} from "./privateMp4Inspector";
import {assertVideoMatchesRequest} from "./zoeVideoTransport";
import type {ZoeMediaGenerationProvider,ZoeVideoGenerationRequest} from "./zoeMediaGenerationProvider";

/** Trusted callers authorize the current owner and project. This function
 * cannot start a generation; recovery uses the existing funded job and lease. */
type AuthorizedAdvanceInput={
  binding:{ownerId:string;buildProjectId:string;providerId:string;modelId:string};
  storage:Omit<Parameters<typeof readPrivateBuildMedia>[0],"assetId">;
  provider:Pick<ZoeMediaGenerationProvider<ZoeVideoGenerationRequest>,"poll">;
  pollId:string;
};
/** Resume only an existing credit-funded job under its durable lease. */
export async function advanceAuthorizedCreditMeteredZoeVideo(input:AuthorizedAdvanceInput){
  const {binding,storage,provider,pollId}=input;
  if(storage.actorUserId!==binding.ownerId || storage.buildProjectId!==binding.buildProjectId || !provider.poll)
    throw Error("MEDIA_VIDEO_ADVANCE_SCOPE_INVALID");
  const port=createCreditMeteredVideoPollPort(binding);
  return advanceDurableVideoJob(port,pollId,async (providerId,onCompleted)=>{
    // If a prior process persisted the immutable asset but lost the final
    // database acknowledgment, recover it under the same durable lease.
    const current=await port.read(pollId);
    const existing=await readPrivateBuildMedia({...storage,assetId:current.assetId},"video");
    if(existing){
      if(existing.asset.providerId!==binding.providerId||existing.asset.modelId!==binding.modelId)throw Error("MEDIA_VIDEO_PROVENANCE_MISMATCH");
      // Stored bytes alone are not provider usage evidence. Credit-funded
      // recovery must repeat the safe GET, never submit another generation.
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

/** Existing generation supervisor invokes this bounded scan. No new job or
 * provider submission is possible: the existing funded poll lease is authority. */
export async function advanceDueCreditMeteredZoeVideos(){
  const key=resolveZoeGeminiVideoKey();if(!key)return;
  const [{authorizeBuildMediaOwner},{prisma},{runZoeVideoBackgroundBatch},{createPrismaBuildMediaCatalog},{createZoeBuildPrivateR2ObjectStore},{createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL}]=await Promise.all([
    import("@zoeskoul/build-application"),import("@zoeskoul/platform-server/prisma"),import("./zoeVideoBackgroundBatch"),import("./prismaBuildMediaCatalog"),import("./cloudflareR2MediaServer"),import("./zoeGeminiVideoGeneration")]);
  const now=new Date();
  const jobs=await prisma.$queryRaw<import("./zoeVideoBackgroundBatch").DueVideoJob[]>`SELECT j.id,j."ownerId",j."buildProjectId",j.state,j.kind,j."providerId",j."modelId",j.funding,j."providerJobId",j."nextPollAt",j."pollLeaseUntil"
    FROM "BuildMediaGenerationJob" j JOIN "BuildProject" b ON b.id=j."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    WHERE j.kind='video' AND j.state='pending' AND j.funding='credit-metered' AND j."providerId"='gemini' AND j."modelId"=${ZOE_GEMINI_VIDEO_MODEL}
    AND j."creditReservationId" IS NOT NULL AND j."providerJobId" IS NOT NULL AND j."nextPollAt"<=${now} AND (j."pollLeaseUntil" IS NULL OR j."pollLeaseUntil"<=${now})
    AND b.status<>'archived' AND c."archivedAt" IS NULL AND c."ownerId"=j."ownerId" ORDER BY j."nextPollAt",j.id LIMIT 4`;
  if(!jobs.length)return;
  const bound=createPrismaBuildMediaCatalog(),store=createZoeBuildPrivateR2ObjectStore();
  const provider=createZoeGeminiVideoProvider({apiKey:key,model:ZOE_GEMINI_VIDEO_MODEL});
  for(const ownerId of new Set(jobs.map(j=>j.ownerId))){
    const result=await runZoeVideoBackgroundBatch({ownerId,modelId:ZOE_GEMINI_VIDEO_MODEL,now,
      listDue:async()=>jobs.filter(j=>j.ownerId===ownerId),authorizeAndAdvance:async job=>{
        const scope=await authorizeBuildMediaOwner({actorUserId:ownerId,buildProjectId:job.buildProjectId,ownership:bound.ownership});
        await advanceAuthorizedCreditMeteredZoeVideo({binding:{...scope,providerId:"gemini",modelId:ZOE_GEMINI_VIDEO_MODEL},storage:{actorUserId:ownerId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,catalog:bound.catalog,store},provider,pollId:job.id});
      }});
    if(result.failed)console.warn("[ZOE-GENERATION-SUPERVISOR] video recovery deferred",{failed:result.failed});
  }
}
