import {BuildAiPlanningError,createBuildAiPlannerFromJsonTransport} from "@zoeskoul/build-ai"
import type {AiJsonTextResult} from "@zoeskoul/ai-json"
import type {Reply} from "@zoeskoul/ai-client/workflow"
import {planningWorkflow} from "./planning"
import {ZoeBuildAiConfigurationError} from "./config"

export async function planProject(input:Parameters<ReturnType<typeof planningWorkflow>>[0],
  reserveAndDispatch:(...args:unknown[])=>Promise<unknown>):Promise<Reply>{
  const plan=planningWorkflow(({candidate,attemptIndex})=>createBuildAiPlannerFromJsonTransport({
    providerId:candidate.provider,model:candidate.model,capabilities:{text:true,image:false,audio:false,video:false},
    generateJsonText:request=>reserveAndDispatch(candidate,attemptIndex,request) as Promise<AiJsonTextResult>
  }))
  try{return {kind:'done',value:await plan(input)}}
  catch(error){
    if(error instanceof BuildAiPlanningError)return {kind:'planning',code:error.code,message:error.message,issues:error.issues}
    if(error instanceof ZoeBuildAiConfigurationError)return {kind:'configuration'}
    throw error
  }
}
