import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {headers,peer,type Scope} from './protocol'

// No URLs, module names, or paths from model output. Every capability is
// explicitly installed by the authenticated product handler for this invocation.
export const operations=['generate','checkpoint','validateCandidate','validateIntermediateCandidate','verifyCandidate',
  'mediaGenerate','mediaTool','shopifyDiscovery.read','shopifyDiscovery.approval.propose',
  'shopifyDiscovery.approval.receipt','databaseSchema.read','claim','assertSyntheticAdmission','recordSelection','recordOutcome'] as const
export type Operation=typeof operations[number]
export type Workflow='project'|'mail'|'classification'|'page'|'plan'|'debug'
export type Reply={kind:'call',key:string,operation:Operation,args:unknown[]}
  |{kind:'done',value:unknown}|{kind:'domain',key:string}|{kind:'agent',code:string,progress?:unknown,pause?:unknown}
  |{kind:'configuration'}|{kind:'planning',code:'BUILD_AI_SPEC_INVALID'|'BUILD_AI_PROMPT_INVALID'|'BUILD_AI_STACK_INCOMPATIBLE',message:string,issues:readonly string[]}
  |{kind:'credit'}|{kind:'failed'}|{kind:'exhausted'}|{kind:'abandoned'}
export type Answer={key:string,value?:unknown,fault?:{name:string,code:string,status?:number,recovery?:string|null}}
export type Abandon={key:string,abandon:true}
export type Authority={scope:Scope,signal?:AbortSignal,check:()=>Promise<void>}
export function responseProof(secret:string,nonce:string,body:string){
  return createHmac('sha256',secret).update('zoeai-workflow-v1/'+nonce+'/').update(body).digest('hex')
}
export class WorkflowUnavailable extends Error{
  // True only when a successful project checkpoint callback was the last
  // local operation and its continuation response was lost. Not a retry grant.
  // A lost initial project response precedes every local callback. Only the
  // product can decide whether an existing durable checkpoint may be resumed.
  constructor(readonly checkpointReplyLost=false,readonly startReplyLost=false){super('ZOEAI_WORKFLOW_UNAVAILABLE')}
}
export async function runWorkflow(authority:Authority,flow:Workflow,input:object,
    config=peer()):Promise<Exclude<Reply,{kind:'domain'|'call'|'failed'|'abandoned'}>>{
  const {scope,signal}=authority
  const callbacks=new Map<Operation,(...args:unknown[])=>unknown>()
  const errors=new Map<string,unknown>()
  const data=JSON.parse(JSON.stringify(input,(_k,v)=>typeof v==='function'?undefined:v))
  for(const op of operations){
    let owner:any=input
    const path=op.split('.'),field=path.pop()!
    for(const part of path)owner=owner?.[part]
    if(typeof owner?.[field]==='function')callbacks.set(op,owner[field].bind(owner))
  }
  const recover='recoverModelStep' in input && typeof input.recoverModelStep==='function'?input.recoverModelStep:null
  let request:object={flow,data,operations:[...callbacks.keys()],recover:!!recover,id:randomUUID()}
  const path='/v1/workflows'
  const send=async(body:string,requestSignal:AbortSignal)=>{
    const h=headers(config.secret,path,scope,body)
    const res=await fetch(config.origin+path,{method:'POST',headers:h,body,redirect:'error',cache:'no-store',signal:requestSignal})
    return {res,nonce:h['x-ai-nonce']}
  }
  let pendingKey:string|undefined
  let checkpointAcknowledged=false
  // Best-effort abandonment, not a retry or a financial cancellation. An
  // independent short deadline lets us release a known turn after local abort.
  // If the previous answer reached the gateway, only its next key can be freed.
  const abandon=async()=>{
    const key=pendingKey
    pendingKey=undefined
    if(!key)return
    const body=JSON.stringify({key,abandon:true} satisfies Abandon)
    try{
      const {res}=await send(body,AbortSignal.timeout(2000))
      await res.body?.cancel()
    }catch{/* The gateway's existing turn deadline remains authoritative. */}
  }
  let abortCleanup:Promise<void>|undefined
  const onAbort=()=>{abortCleanup=abandon()}
  signal?.addEventListener('abort',onAbort,{once:true})
  try{
    for(;;){
      await authority.check()
      signal?.throwIfAborted()
      const body=JSON.stringify(request)
      const timeout=AbortSignal.timeout(60000)
      const requestSignal=signal?AbortSignal.any([signal,timeout]):timeout
      const unavailable=(lost=false,startLost=lost)=>{
        signal?.throwIfAborted()
        return new WorkflowUnavailable(lost&&checkpointAcknowledged,startLost&&flow==='project'&&'flow' in request)
      }
      const {res,nonce}=await send(body,requestSignal).catch(()=>{throw unavailable(true)})
      if(!res.ok){
        // A restarted gateway may no longer own this continuation. A service
        // outage or expired turn can be recovered at a proven checkpoint.
        // Authorization refusals, rate limits and malformed responses cannot.
        await res.body?.cancel().catch(()=>{})
        throw unavailable(res.status===404||res.status===408||res.status===503,res.status===503)
      }
      const raw=await res.text().catch(()=>{throw unavailable(true)}),mac=res.headers.get('x-ai-response')??''
      if(!/^[a-f0-9]{64}$/.test(mac)||
         !timingSafeEqual(Buffer.from(mac),Buffer.from(responseProof(config.secret,nonce,raw))))throw unavailable()
      let reply:Reply
      try{reply=JSON.parse(raw) as Reply}catch{throw unavailable()}
      pendingKey=reply.kind==='call'?reply.key:undefined
      signal?.throwIfAborted()
      // The gateway verifies its own grant before delivering a terminal turn,
      // but only the product can revalidate all of its domain/session authority.
      // A signed result may arrive after that authority has been revoked.
      if(reply.kind==='domain'||reply.kind==='configuration'||reply.kind==='planning'||reply.kind==='done'||reply.kind==='agent'||reply.kind==='credit'||reply.kind==='exhausted'){
        await authority.check()
        signal?.throwIfAborted()
        if(reply.kind==='domain'){
          if(errors.has(reply.key))throw errors.get(reply.key)
          throw new WorkflowUnavailable()
        }
        return reply
      }
      if(reply.kind!=='call')throw new WorkflowUnavailable()
      const callback=callbacks.get(reply.operation)
      if(!callback)throw new WorkflowUnavailable()
      await authority.check()
      signal?.throwIfAborted()
      checkpointAcknowledged=false
      try{
        request={key:reply.key,value:await callback(...reply.args)}
        checkpointAcknowledged=flow==='project'&&reply.operation==='checkpoint'
      }catch(error){
        errors.set(reply.key,error)
        const code=error instanceof Error&&'code' in error?String(error.code):''
        const status=error && typeof error==='object' && 'status' in error ? error.status : undefined
        request={key:reply.key,fault:{status:typeof status==='number'&&Number.isInteger(status)?status:undefined,name:error instanceof Error?error.name:'Error',code,
          recovery:reply.operation==='generate'?recover?.(error):null}}
      }
    }
  }finally{
    signal?.removeEventListener('abort',onAbort)
    await abandon()
    await abortCleanup
  }
}
