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
  |{kind:'credit'}|{kind:'failed'}|{kind:'exhausted'}
export type Answer={key:string,value?:unknown,fault?:{name:string,code:string,status?:number,recovery?:string|null}}
export type Authority={scope:Scope,signal?:AbortSignal,check:()=>Promise<void>}
export function responseProof(secret:string,nonce:string,body:string){
  return createHmac('sha256',secret).update('zoeai-workflow-v1/'+nonce+'/').update(body).digest('hex')
}
export class WorkflowUnavailable extends Error{
  constructor(){super('ZOEAI_WORKFLOW_UNAVAILABLE')}
}
export async function runWorkflow(authority:Authority,flow:Workflow,input:object,
    config=peer()):Promise<Exclude<Reply,{kind:'domain'|'call'|'failed'}>>{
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
  for(;;){
    await authority.check()
    signal?.throwIfAborted()
    const body=JSON.stringify(request)
    const h=headers(config.secret,path,scope,body)
    const timeout=AbortSignal.timeout(60000)
    const reply=await (async()=>{
      const res=await fetch(config.origin+path,{method:'POST',headers:h,body,redirect:'error',cache:'no-store',
        signal:signal?AbortSignal.any([signal,timeout]):timeout})
      const raw=await res.text(),mac=res.headers.get('x-ai-response')??''
      if(!res.ok||!/^[a-f0-9]{64}$/.test(mac)||
         !timingSafeEqual(Buffer.from(mac),Buffer.from(responseProof(config.secret,h['x-ai-nonce'],raw))))throw new WorkflowUnavailable()
      return JSON.parse(raw) as Reply
    })().catch(()=>{signal?.throwIfAborted();throw new WorkflowUnavailable()})
    if(reply.kind==='domain'&&errors.has(reply.key))throw errors.get(reply.key)
    if(reply.kind==='configuration'||reply.kind==='planning'||reply.kind==='done'||reply.kind==='agent'||reply.kind==='credit'||reply.kind==='exhausted')return reply
    if(reply.kind!=='call')throw new WorkflowUnavailable()
    const callback=callbacks.get(reply.operation)
    if(!callback)throw new WorkflowUnavailable()
    await authority.check()
    signal?.throwIfAborted()
    try{
      request={key:reply.key,value:await callback(...reply.args)}
    }catch(error){
      errors.set(reply.key,error)
      const code=error instanceof Error&&'code' in error?String(error.code):''
      const status=error && typeof error==='object' && 'status' in error ? error.status : undefined
      request={key:reply.key,fault:{status:typeof status==='number'&&Number.isInteger(status)?status:undefined,name:error instanceof Error?error.name:'Error',code,
        recovery:reply.operation==='generate'?recover?.(error):null}}
    }
  }
}
