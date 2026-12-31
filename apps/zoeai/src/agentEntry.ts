// Build-time closure of pure, read-only workspace analyzers. No product server,
// environment, network or database connection is registered as an agent tool.
import {createProjectAgent,ZoeProjectAgentError} from '@zoeskoul/ai-core/buildAgent'
import * as analysis from '../../zoebuild/src/lib/build/zoeProjectAgentPorts'
const agent=createProjectAgent(analysis)
export async function project(input:Parameters<typeof agent.runZoeProjectAgent>[0]){
  try{return {kind:'done',value:await agent.runZoeProjectAgent(input)}}
  catch(e){
    if(e instanceof ZoeProjectAgentError)return {kind:'agent',code:e.code,progress:e.progress,pause:e.verificationPause}
    if(e instanceof analysis.ZoeAiCreditShortageError)return {kind:'credit'}
    throw e
  }
}
