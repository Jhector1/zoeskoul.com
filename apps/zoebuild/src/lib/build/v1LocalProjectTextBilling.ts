import {client as aiClient} from "@zoeskoul/ai-client/client";
import type {Scope} from "@zoeskoul/ai-client/protocol";
import {WorkflowUnavailable} from "@zoeskoul/ai-client/workflow";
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
/** ZoeAI selects the enabled route. Payments must independently approve the
 * exact same provider and model before Build creates a metered transport. */
export async function resolveProjectAssistantTextModel(scope:Scope,fundingScope?:GenerationFundingScope){
  const {userId}=scope;
  const free=fundingScope==="free_generation";
  const routes:unknown=await aiClient(scope).models().catch(()=>{throw new WorkflowUnavailable();});
  const matches=Array.isArray(routes)?routes.filter(r=>r?.operation===(free?"freeEdit":"paidEdit")&&r.capability===scope.capability):[];
  if(matches.length!==1)throw new WorkflowUnavailable();
  const local=localProjectTextScope(userId);
  if(local)await resolveLocalProjectTextPolicy({userId,fundingScope,candidate:LOCAL_PROJECT_TEXT_CANDIDATE,at:new Date()});
  const approved=local?LOCAL_PROJECT_TEXT_CANDIDATE:resolveFirstReviewedPaidEditModel(new Date(),free);
  if(matches[0].id!==approved.provider+"/"+approved.model)throw new WorkflowUnavailable();
  return {provider:approved.provider,model:approved.model};
}
