import {reviewedConversation} from './conversation'
import {generationReservationKey,mailOperationId} from '@zoeskoul/ai-core/generationFundingIdentity'
import {mediaExecution,mediaModel,mediaAvailable} from "./media"
import type {Pool} from 'pg'
import {assertAiJsonInputEnvelope,boundedAiJsonOutputTokens,type AiJsonTransport} from '@zoeskoul/ai-json'
import {capabilities,digest,type Scope,type TextDispatch} from '@zoeskoul/ai-client/protocol'
import {localProjectTextScope,deriveLocalProjectTextPolicy} from '@zoeskoul/ai-core/localPolicy'
import {createProvider} from '@zoeskoul/ai-core/providers'
import {PROJECT_TEXT_CANDIDATE,boundReviewedProjectTextPolicy} from '@zoeskoul/ai-core/projectTextPolicyBounds'
import {readProductionAiBillingRegistry,type TextOperation} from '@zoeskoul/ai-core/productionAiBillingRegistry'
import {validateProductionZoeBuildBillingRegistry} from '@zoeskoul/ai-core/reviewedAiBillingRegistry'
import {operationCandidate,providerCredential,conversationRoute} from '@zoeskoul/ai-core/zoeProductionBillingGate'
import {ZOE_EDIT_REQUEST_MAX_BYTES} from '@zoeskoul/ai-core/zoeSourceEditLimits'
import {publicWebSearchDecision} from '@zoeskoul/ai-core/zoePublicWebSearch'
import {requestZoePublicWebSearch} from './publicWebSearch'
import {Refused,providerLimit} from './store'
import type {Resolve} from './worker'

function selection(operation:TextOperation|'search',agent:boolean){
  if(operation==='search'){
    if(process.env.ZOEBUILD_LIVE_WEB_SEARCH!=='1')throw new Refused()
    return {candidate:PROJECT_TEXT_CANDIDATE,policy:null}
  }
  if(operation==='conversation')return conversationRoute()
  if(localProjectTextScope('service',{NODE_ENV:process.env.NODE_ENV,DATABASE_URL:process.env.ZOEAI_DATABASE_URL})){
    return {candidate:PROJECT_TEXT_CANDIDATE,policy:deriveLocalProjectTextPolicy(PROJECT_TEXT_CANDIDATE,new Date(),agent?'agent_step':'short_text')}
  }
  const publication=readProductionAiBillingRegistry()
  const candidate=operationCandidate(publication,operation)
  const reviewed=validateProductionZoeBuildBillingRegistry(publication,candidate,new Date())
  return {candidate,policy:boundReviewedProjectTextPolicy(reviewed,agent?'agent_step':'short_text')}
}
function routes(scope:Scope):Array<TextOperation|'search'>{
  const {route,product}=capabilities[scope.capability]
  if(route==='media')return []
  if(route==='conversation'||route==='search')return [route]
  if(route==='plan')return ['paidPlan','freePlan']
  return product==='zoemail'?['paidEdit']:['paidEdit','freeEdit']
}
export function models(scope:Scope){
  if(capabilities[scope.capability].route==='media')return mediaAvailable(scope)?[{...mediaModel(scope),capability:scope.capability,fallback:false,streaming:false,parallel:providerLimit(mediaModel(scope).provider)}]:[]
  return routes(scope).flatMap(operation=>{
    try{
      const {candidate:{provider,model},policy}=selection(operation,false)
      if(!providerCredential(provider)?.trim())return []
      return [{id:provider+'/'+model,provider,model,operation,streaming:provider==='openai'&&operation.endsWith('Edit'),
        capability:scope.capability,pricingVersion:policy?.pricingVersionId,context:policy?.maxCombinedInputTokens,
        output:policy?.maxOutputTokens,parallel:providerLimit(provider),fallback:false}]
    }catch{return []}
  })
}
export async function checkBinding(pool:Pool,scope:Scope,d:TextDispatch){
  const {clientRequestId,...request}=d.request
  if(clientRequestId!==d.id)throw new Refused()
  const result=await pool.query(`SELECT "pricingVersionId","idempotencyKey" FROM "ZoeAiBoundRequest"
    WHERE "clientRequestId"=$1 AND "userId"=$2 AND provider=$3 AND model=$4 AND "requestSha256"=$5`,
    [d.id,scope.userId,d.provider,d.model,digest({provider:d.provider,model:d.model,request})])
  if(result.rowCount!==1)throw new Refused()
  const {pricingVersionId,idempotencyKey:key}=result.rows[0]
  const free=key.startsWith('zb:free-generation:')
  const admin=key.startsWith('zb:admin-support:')
  const {product,route}=capabilities[scope.capability]
  const op=d.operationKey
  if(!op||op.length>150||generationReservationKey(scope.userId,op,free?'free_generation':admin?'admin_support':undefined)!==key)throw new Refused()
  if(product==='zoemail'){
    if(!scope.mailRequestId||!scope.projectId||free||admin||
       op!==mailOperationId(scope.userId,scope.projectId,scope.capability==='email.propose',scope.mailRequestId)+':edit')throw new Refused()
  }else if(!op.startsWith(route==='plan'?'zb:plan:':'zb:edit:'+scope.projectId+':'))throw new Refused()
  return {pricingVersionId,free}
}
export async function authorizeProject(pool:Pool,scope:Scope){
  const {product,permission,route}=capabilities[scope.capability]
  if(product==='zoemail'||scope.workspaceId!==scope.userId){
    const mail=product==='zoemail'
    if(!scope.projectId||route==='media'||!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt!<=Date.now()||
       (mail?!scope.epoch||!scope.mailRequestId:!scope.sessionHash||!Number.isSafeInteger(scope.revision)))throw new Refused()
    const access=await pool.query(`SELECT 1 FROM "ZoeAiWorkspaceAccess" w
      JOIN "ZoeAiActiveGrant" a ON a."userId"=w.actor
      WHERE w.workspace=$1 AND w.project=$2 AND w.actor=$3 AND w.permission=$4
        AND CASE WHEN $5 THEN a.epoch::text=$6 ELSE a."sessionHash"=$7 AND w.revision=$8 END LIMIT 1`,
      [scope.workspaceId,scope.projectId,scope.userId,permission,mail,scope.epoch,scope.sessionHash,scope.revision])
    if(!access.rowCount)throw new Refused()
    return
  }
  if(route==='media'){
    const owned=await pool.query('SELECT 1 FROM "ZoeAiAuthorizedProject" WHERE id=$1 AND "ownerId"=$2',[scope.projectId,scope.userId])
    if(!owned.rowCount)throw new Refused()
    return
  }
    if(scope.projectId){
      if(typeof scope.expiresAt!=='number'||!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt<=Date.now())throw new Refused()
      if(!scope.sessionHash||!Number.isSafeInteger(scope.revision))throw new Refused()
      const owner=await pool.query(`SELECT 1 FROM "ZoeAiAuthorizedProject" p JOIN "ZoeAiActiveGrant" a
        ON a."userId"=p."ownerId" WHERE p.id=$1 AND p."ownerId"=$2 AND
        a."sessionHash"=$3 AND p."currentVersion"=$4 LIMIT 1`,
        [scope.projectId,scope.userId,scope.sessionHash,scope.revision])
      if(!owner.rowCount)throw new Refused()
    }
}
export function resolver(pool:Pool):Resolve{
  return async(scope,d,count)=>{
    const {route}=capabilities[scope.capability]
    if(d.media){
      if(count||route!=='media')throw new Refused()
      return mediaExecution(pool,scope,d)
    }
    if(route==='media')throw new Refused()
    const r=d.request
    if(!r||Object.keys(r).some(k=>!['system','user','schemaName','responseJsonSchema','maxOutputTokens',
        'serviceTier','clientRequestId','requestReasoningSummary'].includes(k)))throw new Refused(400)
    await authorizeProject(pool,scope)
    if(scope.capability==='email.propose'&&r.schemaName!=='ZoeMailProposalV1'||
      scope.capability==='email.design'&&r.schemaName!=='ZoeMailDesignV1'||
      route==='conversation'&&!['ZoeSemanticIntentV1','ZoeProfessionalAnswerV1'].includes(r.schemaName))throw new Refused()
    const paid=route==='edit'||route==='plan'
    const agent=route==='edit'&&capabilities[scope.capability].product==='zoebuild'
    assertAiJsonInputEnvelope(r,agent?ZOE_EDIT_REQUEST_MAX_BYTES:paid?65536:262144)
    if(paid&&(!boundedAiJsonOutputTokens(r)||r.serviceTier!=='default'))throw new Refused()
    const binding=paid&&!count?await checkBinding(pool,scope,d):null
    const selected=routes(scope).find(operation=>{
      if(binding&&operation.startsWith('free')!==binding.free)return false
      try{
        const {candidate,policy}=selection(operation,agent)
        return candidate.provider===d.provider&&candidate.model===d.model&&!!providerCredential(candidate.provider)?.trim()&&
          (!binding||binding.pricingVersionId===policy?.pricingVersionId)&&
          (!policy||!!r.maxOutputTokens&&r.maxOutputTokens<=policy.maxOutputTokens&&r.serviceTier==='default')
      }catch{return false}
    })
    if(!selected)throw new Refused()
    if(route==='search'){
      if(count||!['PublicResearch','PublicSearch'].includes(r.schemaName)||r.system||
         publicWebSearchDecision(r.user,false,r.schemaName==='PublicResearch').kind!=='search')throw new Refused()
      const search:AiJsonTransport={providerId:d.provider,model:d.model,capabilities:{text:true,image:false,audio:false,video:false},
        async generateJsonText(input){
          const text=await requestZoePublicWebSearch(input.user,d.model,process.env.OPENAI_API_KEY!,
            (url,init)=>fetch(url,{...init,signal:AbortSignal.any([input.signal!,init!.signal!])}),r.schemaName==='PublicResearch')
          return {text,metadata:{provider:d.provider,model:d.model,schemaName:r.schemaName,temperature:0}}
        }}
      return search
    }
    if(d.provider!=='openai'&&d.provider!=='deepseek')throw new Refused()
    const transport=createProvider({provider:d.provider,model:d.model})
    if(transport.billingEndpointBaseUrl!==(d.provider==='openai'?'https://api.openai.com/v1':'https://api.deepseek.com'))throw new Refused()
    return route==='conversation'?reviewedConversation(transport):transport
  }
}
