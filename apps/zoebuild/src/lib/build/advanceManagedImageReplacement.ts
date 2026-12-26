import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {parseProjectSpecification,BuildSourceConflictError} from "@zoeskoul/build-application";
import {prepareOwnedManagedImageReplacement} from "./managedImageReplacementServer";
import {ManagedReplacementReadUnavailable} from "./managedImageReplacementReadRecovery";
import {createPrismaBuildProjectSourceWriter} from "./saveBuildProjectSource";
import {verifyTanstackWorkerEditCandidate,verifyManagedReplacement} from "./zoeTanstackWorkerCandidate";
import {sourceVerificationRecord} from "./zoeVerifiedCandidateEvidence";
import {hasPassedZoeAgentRuntime} from "./zoeAgentBuildFeedback";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import {IMAGE_REPLACEMENT_PROVIDER} from "./managedImageReplacementCommand";
import {assertImageReplacementAdmission,assertImageReplacementExecution,claimOwnedImageReplacement,deferOwnedImageReplacementRead,failOwnedImageReplacement,type ImageReplacementExecution} from "./managedImageReplacementJournal";

/** Reuse the existing durable BuildRun and distributed generation ownership
 * lock. No browser response lifetime, text generation, or AI credit reservation.
 * Reconstruct from admitted IDs after process loss; the attempt fence and the
 * source writer atomically commit both the revision and successful receipt. */
export async function advanceDueManagedImageReplacements(){
 const rows=await prisma.buildRun.findMany({where:{operation:"build",provider:IMAGE_REPLACEMENT_PROVIDER,status:{in:["queued","running"]},buildProject:{status:{not:"archived"},codeProject:{archivedAt:null}}},orderBy:[{updatedAt:"asc"},{id:"asc"}],take:20,select:{id:true,buildProjectId:true,buildProject:{select:{codeProject:{select:{ownerId:true}}}}}});
 for(const row of rows){
  const scope={ownerId:row.buildProject.codeProject.ownerId,buildProjectId:row.buildProjectId};
  const lock=await acquireZoeGenerationOwnership(scope.buildProjectId);
  if(!lock)continue;
  let execution:ImageReplacementExecution|null=null;
  let stage:"claim"|"check-base"|"prepare"|"verify"|"commit"="claim";
  let start=performance.now();
  const timed=(phase:string,from=start)=>{
    console.info("[ZOE-MEDIA-REPLACEMENT-TIMING]",{phase,elapsedMs:Math.round(performance.now()-from)});
  };
  try{
   // Session loss can leave a recoverable generation behind. Do not take
   // its saved base while the generation supervisor is rebuilding the epoch.
   if(await prisma.buildRun.count({where:{buildProjectId:scope.buildProjectId,operation:{in:["ai_edit","generate"]},status:{in:["queued","running"]}}}))continue;
   execution=await claimOwnedImageReplacement(prisma,scope,row.id);
   if(!execution)continue;
   const admitted=execution;
   const m=admitted.record;
   if(m.supportSessionHash&&!await (await import("./quickSupport")).readDurableSupportActor(prisma,scope.ownerId,m.supportSessionHash))
    throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_EXECUTION_LOST");
   const check=async()=>{await lock.check();await assertImageReplacementExecution(prisma,scope,admitted);if(!await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,archivedAt:null,currentVersion:m.baseVersion,visibility:"private",shareToken:null}},select:{id:true}}))throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");};
   stage="check-base";
   await check();
   const project=await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},stackId:"tanstack-start-v1",codeProject:{ownerId:scope.ownerId,archivedAt:null,currentVersion:m.baseVersion,visibility:"private",shareToken:null}},select:{specification:true}});
   if(!project?.specification)throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
   const specification=parseProjectSpecification(project.specification);
   stage="prepare";start=performance.now();
   const prepared=await prepareOwnedManagedImageReplacement({scope,baseVersion:m.baseVersion,sourceAssetId:m.sourceAssetId,replacementAssetId:m.replacementAssetId,operationId:m.operationId,ensureVariant:async profileId=>{
    await check();
    const {readManagedReplacementAsset,readManagedReplacementSource}=await import("./managedImageReplacementOrganization");
    const [source,replacement]=await Promise.all([readManagedReplacementSource(prisma,scope,m.sourceAssetId),readManagedReplacementAsset(prisma,scope,m.replacementAssetId)]);
    assertImageReplacementAdmission({operationId:m.operationId,source,replacement},scope,m.baseVersion,admitted);
    const {ensureZoePrivateMediaVariant}=await import("./zoeMediaOptimizationServer");
    const {localAgentImageOptimizer,localAgentImageVariantInspector}=await import("./zoeAgentImageExecution");
    const optimizing=performance.now();
    const ready=await ensureZoePrivateMediaVariant({userId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:m.replacementAssetId,profileId,provider:localAgentImageOptimizer,inspector:localAgentImageVariantInspector,manualReplacement:{checkExecution:check}});
    timed("optimization",optimizing);
    if(ready.state!=="ready")throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
   }});
   assertImageReplacementAdmission(prepared.promotion,scope,m.baseVersion,admitted);
   await check();
   timed("prepare");stage="verify";start=performance.now();
   const base={buildProjectId:scope.buildProjectId,workspace:prepared.before,specification,sourceVersion:m.baseVersion};
   const proof=await verifyManagedReplacement({...base,ownerId:scope.ownerId,next:prepared.workspace,verified:prepared.verifiedVariants},async()=>{
     if(!m.verificationId)throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_JOURNAL_INVALID");
     // Operation identity survives worker loss. The rotating attempt remains
     // the exclusive CAS fence for commit, never the verification cache key.
     return verifyTanstackWorkerEditCandidate({userId:scope.ownerId,buildProjectId:scope.buildProjectId,workspace:prepared.before,edits:[],specification,sourceVersion:m.baseVersion,verificationId:m.verificationId,nativeCandidateWorkspace:prepared.workspace,requireRuntimeReceipt:true,beforeDispatch:check});
   });
   if(proof.kind==="runtime"){
     const verification=proof.verification;
     if(verification.state!=="passed"||verification.reason!=="runner-passed"||verification.sourceVersion!==m.baseVersion||verification.verificationId!==m.verificationId||!verification.snapshotSha256||!/^[a-f0-9]{64}$/.test(verification.snapshotSha256)||!hasPassedZoeAgentRuntime(verification)){
      timed("verify-failed");
      await check();
      const smoke=verification.runtimeSmoke;
      const reason=smoke?.state==="failed"?smoke.healthDiagnostic??smoke.browserDiagnostic??smoke.stage:
        verification.operatorDiagnostic?.code??verification.capacitySource??verification.preparationCode??verification.reason;
      const http=smoke?.state==="failed"?smoke.healthHttp:undefined;
      const code="MANAGED_REPLACEMENT_VERIFY_"+reason.toUpperCase().replace(/-/g,"_")+(http?"_"+http.status:"");
      console.warn("[ZOE-MEDIA-REPLACEMENT-FAILURE]",{stage,code,http,baseVersion:m.baseVersion,
        retry:verification.recovery?.attempt,receiptStage:verification.receiptFailureStage});
      // Correlated Runner diagnostics and exhausted recovery are terminal
      // here. Only the shared verifier may retry a classified dispatch.
      const retryable=verification.state==="not-run"&&!verification.recovery&&!verification.operatorDiagnostic&&
        ["runner-service-error","runner-transport","runner-timeout","capacity","unavailable"].includes(verification.reason)&&
        verification.capacitySource!=="local-hourly-limit";
      if(retryable&&await deferOwnedImageReplacementRead(prisma,scope,admitted,Date.now(),code))return;
      await failOwnedImageReplacement(scope,admitted,code);return;
     }
   }
   timed(proof.kind==="media-only"?"verify-static":"verify-runtime");
   await check();
   stage="commit";start=performance.now();
   const writer=createPrismaBuildProjectSourceWriter(prisma,{...(proof.kind==="runtime"?{sourceVerification:sourceVerificationRecord(proof.verification)}:{}),verifiedManagedVariants:prepared.verifiedVariants,imageReplacement:{...prepared.promotion,execution:admitted,verificationScope:proof.kind}});
   const saved=await writer.saveOwnedBuildProjectSource({ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,baseVersion:m.baseVersion,workspace:prepared.workspace});
   if(!saved||saved.sourceVersion!==m.baseVersion+1)throw new ManagedBinaryRevisionError("MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED");
   timed("commit");
   // The writer owns the terminal receipt in the same serializable commit.
   return;
  }catch(error){
   if(execution){
    // An ambiguous commit response cannot overwrite a successful receipt.
    // Lost locks leave running work recoverable by the next worker.
    const code=error instanceof ManagedReplacementReadUnavailable?"MANAGED_REPLACEMENT_READ_UNAVAILABLE":
      error instanceof Error&&error.message==="RESOURCE_STORAGE_CAPACITY_REQUIRED"?"MANAGED_REPLACEMENT_STORAGE_CAPACITY_REQUIRED":
      error instanceof Error&&error.message==="RESOURCE_STORAGE_MEASUREMENT_REQUIRED"?"MANAGED_REPLACEMENT_STORAGE_MEASUREMENT_REQUIRED":
      error instanceof BuildSourceConflictError?"MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED":
      error instanceof ManagedBinaryRevisionError&&/^MANAGED_[A-Z0-9_]+$/.test(error.code)?error.code:"MANAGED_REPLACEMENT_UNAVAILABLE";
    console.warn("[ZOE-MEDIA-REPLACEMENT-FAILURE]",{stage,code,baseVersion:execution.record.baseVersion});
    try{
     await lock.check();
     if(stage==="prepare"&&error instanceof ManagedReplacementReadUnavailable&&await deferOwnedImageReplacementRead(prisma,scope,execution)){
      console.info("[ZOE-MEDIA-REPLACEMENT-RECOVERY]",{stage,code:"MANAGED_REPLACEMENT_READ_UNAVAILABLE",baseVersion:execution.record.baseVersion});
     }else await failOwnedImageReplacement(scope,execution,code);
    }catch{/* durable receipt remains */}
   }
   return;
  }finally{await lock.close();}
 }
}
