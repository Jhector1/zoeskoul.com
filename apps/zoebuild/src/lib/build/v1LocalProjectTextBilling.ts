import type {PrismaClient} from "@zoeskoul/db";
import type {BuildModelCandidate} from "@zoeskoul/build-routing";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {readBuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {requireTextPeerOrCredential,assertZoeProductionResultWriter} from "./zoeProductionBillingGate";
import {resolveFirstReviewedPaidEditModel,ZoeBuildPaidEditSelectionError} from "./firstReviewedPaidEditModelV12J16B";
import type {GenerationFundingScope} from "./generationFundingIdentity";
import type {ZoeBuildVerifiedAttemptPolicy} from "./verifiedAiCreditReservationPolicy";
import {deny,deriveLocalProjectTextPolicy,paidTextEnabled,localProjectTextScope,LOCAL_PROJECT_TEXT_CANDIDATE} from "@zoeskoul/ai-core/localPolicy";
export {deriveLocalProjectTextPolicy,localProjectTextScope,LOCAL_PROJECT_TEXT_CANDIDATE,LOCAL_PROJECT_TEXT_APPROVAL} from "@zoeskoul/ai-core/localPolicy";

export async function resolveLocalProjectTextPolicy(input:{userId:string;fundingScope?:GenerationFundingScope;candidate:BuildModelCandidate;at:Date;client?:PrismaClient;purpose?:"short_text"|"agent_step"}):Promise<ZoeBuildVerifiedAttemptPolicy>{
  const free=input.fundingScope==="free_generation";
  if(!localProjectTextScope(input.userId)||(!free&&!paidTextEnabled(process.env)))return deny("AI_LOCAL_TEXT_SCOPE_REFUSED");
  const client=input.client??prisma;
  try{
    const policy=deriveLocalProjectTextPolicy(input.candidate,input.at,input.purpose);
    const rows=await client.$queryRaw<Array<{db:string;addr:string;port:number;schema:string;recovery:boolean}>>`SELECT current_database() AS db,host(inet_server_addr()) AS addr,inet_server_port() AS port,current_schema() AS schema,pg_is_in_recovery() AS recovery`;
    const row=rows[0];
    if(rows.length!==1||!row||row.db!=="learnoir_db"||row.port!==55432||!["127.0.0.1","::1"].includes(row.addr)||row.schema!=="public"||row.recovery!==false)return deny("AI_LOCAL_TEXT_DB_REFUSED");
    if(free){
      if((await readBuilderFreeMonth({client,userId:input.userId})).kind!=="active")return deny("AI_LOCAL_TEXT_FUNDING_REQUIRED");
    }else if(!await readBuilderPaidAccess({client,userId:input.userId,now:input.at}))return deny("AI_LOCAL_TEXT_FUNDING_REQUIRED");
    requireTextPeerOrCredential("openai");
    assertZoeProductionResultWriter({v1:process.env.ZOEBUILD_AI_RESULT_KEY_V1,v2:process.env.ZOEBUILD_AI_RESULT_KEY_V2,v3:process.env.ZOEBUILD_AI_RESULT_KEY_V3,activeKeyId:process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID});
    return policy;
  }catch(error){if(error instanceof ZoeBuildPaidEditSelectionError)throw error;return deny("AI_LOCAL_TEXT_READINESS_REQUIRED");}
}
/** Model selection alone cannot dispatch. The actual metered execution repeats
 * this check before reserving, counting input, and submitting a request. */
export async function resolveProjectAssistantTextModel(userId:string,fundingScope?:GenerationFundingScope){
  if(!localProjectTextScope(userId))return resolveFirstReviewedPaidEditModel(new Date(),fundingScope==="free_generation");
  await resolveLocalProjectTextPolicy({userId,fundingScope,candidate:LOCAL_PROJECT_TEXT_CANDIDATE,at:new Date()});
  return {provider:LOCAL_PROJECT_TEXT_CANDIDATE.provider,model:LOCAL_PROJECT_TEXT_CANDIDATE.model};
}
