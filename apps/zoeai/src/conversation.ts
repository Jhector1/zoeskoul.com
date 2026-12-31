import type {AiJsonRequest,AiJsonTransport,AiJsonTextResult} from '@zoeskoul/ai-json'
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError} from '@zoeskoul/ai-json'
import {conversationRoute} from '@zoeskoul/ai-core/zoeProductionBillingGate'
import {priceReviewedTextReceipt} from '@zoeskoul/ai-core/meteredAiJsonExecution'
import {answerPrompt,intentPrompt,ZOE_CAPABILITY_CONVERSATION_POLICY} from '@zoeskoul/ai-core/projectPrompts'
import {ZOE_NATURAL_CONVERSATION_POLICY} from '@zoeskoul/ai-core/zoeConversationV2'
import type {TextDispatch,Scope} from '@zoeskoul/ai-client/protocol'
import {Refused} from './store'

const policyText={ZOE_CAPABILITY_CONVERSATION_POLICY,ZOE_NATURAL_CONVERSATION_POLICY}
type Input={id:string,context:object,responseJsonSchema:AiJsonRequest['responseJsonSchema']} & (
  {schemaName:'ZoeSemanticIntentV1',facts:Omit<Parameters<typeof intentPrompt>[0],keyof typeof policyText>}|
  {schemaName:'ZoeProfessionalAnswerV1',facts:{projectFileEvidence:boolean}})
export function prepareConversation(scope:Scope,input:Input):TextDispatch{
  if(scope.capability!=='chat.respond'||!input.context||!input.facts||
    !['ZoeSemanticIntentV1','ZoeProfessionalAnswerV1'].includes(input.schemaName))throw new Refused()
  const {candidate:{model,provider},policy}=conversationRoute()
  const system=input.schemaName==='ZoeSemanticIntentV1'
    ?intentPrompt({...input.facts,...policyText}):answerPrompt({...input.facts,...policyText})
  const {id,schemaName,responseJsonSchema}=input
  return {id,provider,model,summary:false,commentary:false,request:{
    schemaName,responseJsonSchema,system,user:JSON.stringify(input.context),clientRequestId:id,
    ...(policy?{serviceTier:'default',maxOutputTokens:policy.maxOutputTokens}:{})}}
}

// Platform-funded conversation has no customer reservation. Count and price
// under the same reviewed policy immediately before dispatch in the worker.
export function reviewedConversation(transport:AiJsonTransport):AiJsonTransport{
  const {candidate,policy}=conversationRoute()
  if(!policy)return transport
  if(candidate.provider!==transport.providerId||candidate.model!==transport.model)throw new Refused()
  return {...transport,async generateJsonText(request){
    if(request.media?.length||!request.maxOutputTokens||request.maxOutputTokens>policy.maxOutputTokens||
       request.serviceTier!=='default')throw new Refused()
    if(candidate.provider==='openai'){
      const count=await transport.countInputTokens?.(request)
      if(!count||!Number.isSafeInteger(count)||count<1||count>policy.maxCombinedInputTokens)throw new Refused()
    }
    const occurredAt=new Date()
    policy.checkTextAuthorization(occurredAt)
    const record=(output:Pick<AiJsonTextResult,'metadata'|'usage'>)=>{
      const priced=priceReviewedTextReceipt({provider:candidate.provider,model:candidate.model,occurredAt,output,
        pricingCatalog:policy.pricingCatalog,pricingVersionId:policy.pricingVersionId,
        maxCombinedInputTokens:policy.maxCombinedInputTokens,maxBillableOutputTokens:policy.maxBillableOutputTokens})
      console.info(JSON.stringify({event:'zoeai.platformCost',price:priced.pricingVersionId,costUsdNano:String(priced.costUsdNano)}))
    }
    try{
      const output=await transport.generateJsonText(request)
      record(output)
      return output
    }catch(error){
      if(error instanceof AiJsonIncompleteResponseError||error instanceof AiJsonResponseRejectedError)record(error.receipt)
      throw error
    }
  }}
}
