import {BuildAiPlanningError,type BuildPromptMedia} from "@zoeskoul/build-ai";
import type {BuildModelCandidate} from "@zoeskoul/build-routing";
import type {AiJsonRequest} from "@zoeskoul/ai-json";
import {runWorkflow} from "@zoeskoul/ai-client/workflow";
import {ZoeBuildAiConfigurationError} from "./createZoeBuildAiPlanner";
import {meterPlanAttempt,type ZoeBuildMeteredPlanningContext} from "./meteredZoeBuildPlanning";
import type {CostAwareBuildPlanResult} from "@zoeskoul/ai-core/planning";
export type * from "@zoeskoul/ai-core/planning";

export async function planCostAwareZoeBuildProject({metering,prompt,media,signal,authorize}:{
  authorize:()=>Promise<void>;
  prompt:string,media?:readonly BuildPromptMedia[],metering?:ZoeBuildMeteredPlanningContext,signal?:AbortSignal
}):Promise<CostAwareBuildPlanResult>{
  if(!metering)throw Error("BUILD_AI_CREDITS_METERING_REQUIRED");
  if(media?.length)throw Error("BUILD_AI_METERING_MULTIMODAL_UNPRICED");
  const {userId,fundingScope,pinnedCandidate}=metering;
  const result=await runWorkflow({scope:{userId,workspaceId:userId,capability:"website.generate"},
    signal,check:async()=>{signal?.throwIfAborted();await authorize();}},"plan",{
      prompt,media,metering:{fundingScope,pinnedCandidate},
      generate:(candidate:BuildModelCandidate,attemptIndex:number,request:AiJsonRequest)=>
        meterPlanAttempt({candidate,attemptIndex,metering}).generateJsonText(request)
    });
  await authorize();
  if(result.kind==="planning")throw new BuildAiPlanningError(result.code,result.message,result.issues);
  if(result.kind==="configuration")throw new ZoeBuildAiConfigurationError("No approved planning model available.");
  if(result.kind!=="done")throw Error("ZOEAI_PLAN_UNAVAILABLE");
  return result.value as CostAwareBuildPlanResult;
}
