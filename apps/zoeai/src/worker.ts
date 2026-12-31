import {setTimeout as delay} from 'node:timers/promises'
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError,AiJsonOpenAiStreamError,
  type AiJsonRequest,type AiJsonTransport} from '@zoeskoul/ai-json'
import {type Scope,type Dispatch,type Frame,type Lane} from '@zoeskoul/ai-client/protocol'
import {Store,policy} from './store'

export type MediaExecution={model:string,generateMedia:(signal:AbortSignal,send:(frame:Frame)=>Promise<void>)=>Promise<Frame>}
export type Resolve=(scope:Scope,dispatch:Dispatch,count:boolean)=>Promise<AiJsonTransport|MediaExecution>
type Authorize=(scope:Scope)=>Promise<void>
export async function step(store:Store,lane:Lane,resolve:Resolve,authorize?:Authorize){
  const job=await store.claim(lane)
  if(!job)return false
  const {scope,dispatch,deadline,wait}=job
  const {id,provider,model}=dispatch
  const start=Date.now()
  const stop=new AbortController()
  const timeout=setTimeout(()=>stop.abort(),Math.max(1,deadline.getTime()-start))
  let checking:Promise<void>|undefined
  const check=()=>checking??=(async()=>{
    try{
      await authorize?.(scope)
      if((await store.status(id,scope)).state!=='running'||deadline.getTime()<=Date.now())stop.abort()
    }catch{stop.abort()}
  })().finally(()=>{checking=undefined})
  const poll=setInterval(()=>void check(),250)
  let first:number|undefined
  let terminal:Frame
  async function emit(frame:Frame){
    first??=Date.now()-start
    try{await store.append(id,frame)}catch{stop.abort()}
  }
  try{
    const transport=await resolve(scope,dispatch,false)
    if('generateMedia' in transport){
      await check()
      stop.signal.throwIfAborted()
      terminal=await transport.generateMedia(stop.signal,async frame=>{
        first??=Date.now()-start
        await store.append(id,frame)
      })
    }else{
      if(dispatch.media)throw Error('ZOEAI_TRANSPORT')
      const {request}=dispatch
      const input:AiJsonRequest={
        ...request,signal:stop.signal,
        ...(dispatch.summary?{onReasoningSummaryDelta:(delta:string)=>emit({kind:'summary',delta})}:{}),
        ...(dispatch.commentary?{onCommentaryMessage:(message:{outputIndex:number,text:string})=>emit({kind:'commentary',message})}:{})
      }
      await check()
      stop.signal.throwIfAborted()
      terminal={kind:'result',output:await transport.generateJsonText(input)}
    }
  }catch(e){
    if(e instanceof AiJsonIncompleteResponseError)terminal={kind:'incomplete',receipt:e.receipt,reason:e.incompleteReason}
    else if(e instanceof AiJsonResponseRejectedError)terminal={kind:'rejected',receipt:e.receipt,reason:e.rejectionReason}
    else if(e instanceof AiJsonOpenAiStreamError)terminal={kind:'interrupted',code:e.code,evidence:e.evidence}
    else terminal={kind:'failed',code:stop.signal.aborted?'ZOEAI_CANCELLED_OR_EXPIRED':'ZOEAI_DISPATCH_UNCONFIRMED'}
  }finally{clearInterval(poll);clearTimeout(timeout)}
  await store.append(id,terminal)
  console.info(JSON.stringify({event:'zoeai.attempt',id,lane,provider,model,capability:scope.capability,waitMs:wait,
    firstEventMs:first??Date.now()-start,durationMs:Date.now()-start,
    outcome:terminal.kind==='media'?terminal.result.state:terminal.kind}))
  return true
}
export async function work(store:Store,lane:Lane,resolve:Resolve,signal:AbortSignal,authorize?:Authorize){
  const active=new Set<Promise<void>>()
  while(!signal.aborted){
    // A committed enqueue wakes idle slots. Polling covers notification loss.
    if(active.size>=policy(lane).parallel){await Promise.race(active);continue}
    const revision=store.revision(lane)
    const task=step(store,lane,resolve,authorize).then(async claimed=>{if(!claimed)await store.waitForWork(lane,revision)})
      .catch(async()=>{console.error('ZOEAI_WORKER_UNAVAILABLE');await delay(1000)})
      .finally(()=>active.delete(task))
    active.add(task)
    await delay(10)
  }
  await Promise.all(active)
}
