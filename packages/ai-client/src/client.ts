import {randomUUID} from 'node:crypto'
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError,AiJsonOpenAiStreamError,
  AiJsonInputCountError,type AiJsonRequest,type AiJsonTransport,type AiJsonTextResult} from '@zoeskoul/ai-json'
import {headers,peer,wireDigest,isTerminalFrame,type Dispatch,type TextDispatch,type Frame,type Scope} from './protocol'

type Conversation={id:string,context:object,facts:object,schemaName:string,responseJsonSchema:AiJsonRequest["responseJsonSchema"]}
export function client(scope:Scope,config=peer()){
  async function send(path:string,body:string,signal?:AbortSignal){
    const response=await fetch(config.origin+path,{method:body?'POST':'GET',headers:headers(config.secret,path,scope,body),
      body:body||undefined,signal:signal??AbortSignal.timeout(15000),redirect:'error',cache:'no-store'})
    if(!response.ok){
      await response.body?.cancel().catch(()=>{})
      throw Error('ZOEAI_REQUEST_FAILED_'+response.status)
    }
    return response
  }
  const call=(path:string,data?:unknown,signal?:AbortSignal)=>send(path,data===undefined?'':JSON.stringify(data),signal)
  async function *events(id:string,after=0,signal?:AbortSignal){
    const response=await call('/v1/executions/'+encodeURIComponent(id)+'/events?after='+after,undefined,signal)
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer=''
    try{
      for(;;){
        const {value,done}=await reader.read()
        if(done)return
        buffer+=value
        if(buffer.length>8*1024*1024)throw Error('ZOEAI_FRAME_LIMIT')
        let end:number
        while((end=buffer.indexOf('\n'))>=0){
          const line=buffer.slice(0,end)
          buffer=buffer.slice(end+1)
          if(!line)continue
          const event=JSON.parse(line) as {cursor:number,frame:Frame}
          if(event.cursor!==++after)throw Error('ZOEAI_CURSOR')
          yield event
        }
      }
    }finally{await reader.cancel().catch(()=>{})}
  }
  async function *execute(payload:Dispatch|Conversation,signal=AbortSignal.timeout(300000)):AsyncGenerator<Frame>{
    signal=AbortSignal.any([signal,AbortSignal.timeout(300000)])
    signal.throwIfAborted()
    const path='/v1/executions/'+payload.id
    const cancel=()=>{void call(path+'/cancel',{}).then(r=>r.body?.cancel()).catch(()=>{})}
    signal.addEventListener('abort',cancel,{once:true})
    try{
      const conversation='facts' in payload
      const body=JSON.stringify(payload)
      try{
        await (await send(conversation?'/v1/conversation':'/v1/executions',body,signal)).json()
      }catch(error){
        // An admission response can be lost after the INSERT commits. Never
        // resubmit a possibly paid operation. Only attach to an existing,
        // exact-scope attempt whose immutable request fingerprint matches the
        // serialized dispatch. Conversation input is transformed server-side,
        // so its wire digest cannot prove the stored dispatch identity.
        if(conversation||signal.aborted||!(error instanceof TypeError||error instanceof SyntaxError))throw error
        const retained=await call(path,undefined,signal).then(r=>r.json()).catch(()=>null)
        signal.throwIfAborted()
        if(retained?.fingerprint!==wireDigest(body))throw error
      }
      let cursor=0
      for(let reconnect=0;reconnect<3;reconnect++){
        try{
          for await(const {cursor:next,frame} of events(payload.id,cursor,signal)){
            cursor=next
            yield frame
            if(isTerminalFrame(frame))return
          }
        }catch(error){
          if(signal.aborted||!(error instanceof TypeError))throw error
        }
      }
      throw Error('ZOEAI_OUTCOME_UNKNOWN')
    }finally{signal.removeEventListener('abort',cancel)}
  }
  async function run(payload:TextDispatch|Conversation,request:AiJsonRequest,signal?:AbortSignal):Promise<AiJsonTextResult>{
    for await(const frame of execute(payload,signal)){
            switch(frame.kind){
              case 'summary': try{await request.onReasoningSummaryDelta?.(frame.delta)}catch{} break
              case 'commentary': try{await request.onCommentaryMessage?.(frame.message)}catch{} break
              case 'result': return frame.output
              case 'incomplete': throw new AiJsonIncompleteResponseError(frame.receipt,frame.reason)
              case 'rejected': throw new AiJsonResponseRejectedError(frame.receipt,frame.reason)
              case 'interrupted': throw new AiJsonOpenAiStreamError(frame.code,frame.evidence)
              case 'failed': throw Error(frame.code)
              default: throw Error('ZOEAI_INVALID_FRAME')
            }
    }
    throw Error('ZOEAI_OUTCOME_UNKNOWN')
  }
  return {run,events,execute,
    converse:(input:Omit<Conversation,'id'>,signal?:AbortSignal)=>run({...input,id:'zb-'+randomUUID()},{system:'',user:'',schemaName:input.schemaName},signal),
    models:async()=> (await call('/v1/models')).json(),
    capabilities:async()=> (await call('/v1/capabilities')).json(),
    status:async(id:string)=>(await call('/v1/executions/'+encodeURIComponent(id))).json(),
    cancel:async(id:string)=>(await call('/v1/executions/'+encodeURIComponent(id)+'/cancel',{})).json(),
    count:async(payload:TextDispatch)=>{
      const result=await (await call('/v1/count',payload,AbortSignal.timeout(55000))).json()
      if(result.error)throw new AiJsonInputCountError(result.error.failure,result.error.retryable,result.error.status)
      return result.tokens as number
    }}
}

export function remoteTransport(provider:string,model:string,scope:Scope,operationKey?:string,signal?:AbortSignal):AiJsonTransport{
  const api=client(scope)
  const payload=(request:AiJsonRequest):TextDispatch=>({
    provider,model,request,operationKey,id:request.clientRequestId??'zb-'+randomUUID(),
    summary:!!request.onReasoningSummaryDelta,commentary:!!request.onCommentaryMessage
  })
  return {forOperation:key=>remoteTransport(provider,model,scope,key,signal),providerId:provider,model,capabilities:{text:true,image:provider==='openai',video:false,audio:false},
    billingEndpointBaseUrl:provider==='openai'?'https://api.openai.com/v1':provider==='deepseek'?'https://api.deepseek.com':undefined,
    ...(provider==='openai'?{countInputTokens:(r:AiJsonRequest)=>api.count(payload(r))}:{}),
    generateJsonText:(r)=>api.run(payload(r),r,signal)}
}
