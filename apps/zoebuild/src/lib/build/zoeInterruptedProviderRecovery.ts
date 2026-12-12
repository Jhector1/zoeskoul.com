import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {randomUUID} from "node:crypto";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
import {claimZoeAgentExecution,ZoeAgentExecutionError} from "./zoeAgentExecution";
import {createPrismaZoeAgentCheckpointStore,readOwnedZoeAgentCheckpoint,ZoeAgentCheckpointError} from "./zoeAgentCheckpointStore";
import {GENERATION_GRANT_TTL,sealGenerationGrant,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";
import {parseStandaloneProviderRecovery,type StandaloneProviderRecovery} from "./zoeStandaloneProviderRecovery";
import {ZoeGenerationSubmissionError} from "./zoeGenerationSubmission";

type Input=Readonly<{userId:string;projectId:string;operationUuid:string;sourceVersion:number;sessionHash:string;funding:GenerationGrant["funding"];consent:StandaloneProviderRecovery;autoApplyVerified:boolean}>;
const conflict=()=>new ZoeGenerationSubmissionError("GENERATION_SUBMISSION_CONFLICT");
/** Owner explicitly accepts a different model ordinal. The previous provider
 * hold remains open. No provider, Runner or compilation call in this command. */
export async function recoverInterruptedProviderStep(client:PrismaClient,input:Input){
  const consent=parseStandaloneProviderRecovery(input.consent);
  if(!consent||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0||! /^[a-f0-9]{64}$/.test(input.sessionHash))throw conflict();
  const operationId=requireZoeAiBillingOperationId({supplied:input.operationUuid,purpose:"edit",projectId:input.projectId});
  const scope:GenerationScope={rowId:randomUUID(),userId:input.userId,projectId:input.projectId,sourceVersion:input.sourceVersion,operationId};
  const ownership=await acquireZoeGenerationOwnership(scope.projectId);
  if(!ownership)throw conflict();
  try{
    await ownership.check();
    const owned=await readOwnedZoeAgentCheckpoint({client,userId:scope.userId,buildProjectId:scope.projectId,operationId});
    if(!owned||owned.sourceVersion!==scope.sourceVersion||owned.draft.funding!==input.funding||owned.draft.state.nextStep!==consent.nextStep)throw conflict();
    const autoApplyVerified=scope.sourceVersion===0||input.autoApplyVerified;
    const grant=sealGenerationGrant(scope,{sessionHash:input.sessionHash,funding:input.funding,expiresAt:Date.now()+GENERATION_GRANT_TTL,recoveries:0,route:"edit",body:{resumeCheckpoint:true,baseVersion:scope.sourceVersion,autoContinue:true,autoApplyVerified}});
    const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,operationId,userRequest:owned.draft.userRequest,conversation:owned.draft.conversation,requestedPage:owned.draft.requestedPage,funding:input.funding,placementReceipt:owned.draft.placementReceipt,executionId:scope.rowId});
    await claimZoeAgentExecution({client,userId:scope.userId,buildProjectId:scope.projectId,executionId:scope.rowId,sourceVersion:scope.sourceVersion,operationId,ownership,continuationRequested:true,autoApplyRequested:autoApplyVerified,continuationGrant:grant,
      prepareRetainedExecutionAdmission:async tx=>{
        // Must be an actual failed attempt, not a stopped task or a prior
        // successful admission. Exclude the new, still uncommitted epoch.
        const prior=await tx.$queryRaw<Array<{status:string;errorCode:string|null}>>`SELECT status::text AS status,"errorCode" FROM "BuildRun" WHERE "buildProjectId"=${scope.projectId} AND id<>${scope.rowId} AND operation='ai_edit' AND meta->>'kind'='zoe-agent-execution-v1' AND meta->>'userId'=${scope.userId} AND meta->>'operationId'=${scope.operationId} AND meta->>'sourceVersion'=${String(scope.sourceVersion)} ORDER BY "createdAt" DESC,id DESC LIMIT 1`;
        if(prior.length!==1||prior[0]?.status!=="failed"||prior[0]?.errorCode!==null)throw conflict();
        if(await readGenerationAuthority(tx,{userId:scope.userId,sessionHash:input.sessionHash})!=="active")throw conflict();
        await store.prepareProviderRecovery(owned.draft.state,consent,scope.rowId,tx);
      }});
    // The already-admitted epoch is durably recoverable. Release the project
    // session, NOT the job or credit hold. Only the independent worker dispatches.
    return {executionId:scope.rowId,state:"accepted" as const,nextStep:consent.nextStep+1};
  }catch(error){
    if(error instanceof ZoeAgentExecutionError||error instanceof ZoeAgentCheckpointError&&error.code==="AGENT_CHECKPOINT_CONFLICT")throw conflict();
    throw error;
  }finally{await ownership.close();}
}
