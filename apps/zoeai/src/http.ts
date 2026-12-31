import {prepareConversation} from './conversation'
import {workflows} from './workflows'
import {responseProof} from '@zoeskoul/ai-client/workflow'
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http'
import {timingSafeEqual} from 'node:crypto'
import {once} from 'node:events'
import {AiJsonInputCountError} from '@zoeskoul/ai-json'
import {capabilities,proof,wireDigest,isTerminalFrame,type Scope,type Dispatch} from '@zoeskoul/ai-client/protocol'
import {Store,Refused,limit} from './store'
import type {Resolve} from './worker'

type Dependencies={authorize:(scope:Scope)=>Promise<void>,store:Store,secret:string,resolve:Resolve,models:(scope:Scope)=>unknown,ready:()=>Promise<boolean>,maxBytes:number}
const idPattern=/^zb-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function authenticate(req:IncomingMessage,secret:string){
  const header=(name:string)=>String(req.headers['x-ai-'+name]??'')
  const nonce=header('nonce'),time=header('time'),raw=header('scope')
  const supplied=header('proof'),hash=header('digest')
  if(!idPattern.test('zb-'+nonce)||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>30000||
     !/^[a-f0-9]{64}$/.test(supplied)||raw.length>1024||!/^[a-f0-9]{64}$/.test(hash)||
     !timingSafeEqual(Buffer.from(supplied),Buffer.from(proof(secret,req.method!,req.url!,raw,hash,time,nonce))))throw new Refused()
  const scope=JSON.parse(Buffer.from(raw,'base64url').toString()) as Scope
  const valid=(s:string)=>typeof s==='string'&&/^[a-zA-Z0-9._:@-]{1,128}$/.test(s)
  if(!scope||!valid(scope.userId)||!valid(scope.workspaceId)||
    (scope.workspaceId!==scope.userId&&(!scope.projectId||(!scope.epoch&&!scope.sessionHash)))||
    typeof scope.capability!=='string'||!Object.hasOwn(capabilities,scope.capability)||
    (scope.capability==='website.generate'?scope.projectId!==undefined:!valid(scope.projectId!))||
    Object.keys(scope).some(k=>!['userId','workspaceId','projectId','capability','revision','sessionHash','epoch','mailRequestId','expiresAt'].includes(k)))throw new Refused()
  return {scope,nonce,hash}
}
function reply(res:ServerResponse,code:number,data:unknown){
  res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'})
  res.end(JSON.stringify(data))
}
export function gateway({authorize,store,secret,resolve,models,ready,maxBytes}:Dependencies){
  if(!/^[a-f0-9]{64}$/.test(secret))throw Error('ZOEAI_SECRET_REQUIRED')
  const workflow=workflows(authorize)
  let active=0,counts=0,readingBytes=0
  const server=createServer({requestTimeout:15000,headersTimeout:10000,maxHeaderSize:8192},async(req,res)=>{
    const start=Date.now()
    active++
    let held=0
    try{
      const path=req.url!,get=req.method==='GET'
      if(get&&path==='/health/live')return reply(res,200,{live:true})
      if(get&&path==='/health/ready'){
        const ok=await ready().catch(()=>false)
        return reply(res,ok?200:503,{ready:ok})
      }
      if(active>limit('CONNECTIONS',128,2048))throw new Refused(429)
      if((!get&&req.method!=='POST')||req.headers.cookie||req.headers.origin||req.headers.forwarded||
        req.headers['x-forwarded-for']||req.headers['content-type']!=='application/json')throw new Refused()
      const {scope,nonce,hash}=authenticate(req,secret)
      await store.nonce(nonce)
      const chunks:Buffer[]=[]
      let n=0
      for await(const chunk of req){
        n+=chunk.length
        if(n>maxBytes||get)throw new Refused(413)
        if(readingBytes+chunk.length>maxBytes*2)throw new Refused(429)
        readingBytes+=chunk.length
        held+=chunk.length
        chunks.push(chunk)
      }
      const body=Buffer.concat(chunks).toString()
      if(wireDigest(body)!==hash)throw new Refused()
      if(!get&&path==='/v1/workflows'){
        const result=JSON.stringify(await workflow(scope,JSON.parse(body)))
        res.writeHead(200,{'content-type':'application/json','cache-control':'no-store','x-ai-response':responseProof(secret,nonce,result)})
        return res.end(result)
      }
      if(get&&(path==='/v1/models'||path==='/v1/capabilities'))await authorize(scope)
      if(get&&path==='/v1/models')return reply(res,200,models(scope))
      if(get&&path==='/v1/capabilities')return reply(res,200,Object.entries(capabilities).filter(([,c])=>c.product===capabilities[scope.capability].product))
      if(!get&&(path==='/v1/executions'||path==='/v1/count'||path==='/v1/conversation')){
        const d:Dispatch=path==='/v1/conversation'?prepareConversation(scope,JSON.parse(body)):JSON.parse(body)
        if(typeof d.id!=='string'||!idPattern.test(d.id)||(!d.media&&(typeof d.summary!=='boolean'||typeof d.commentary!=='boolean')))throw new Refused(400)
        const count=path==='/v1/count'
        const transport=await resolve(scope,d,count)
        if(count){
          if(d.media||!('countInputTokens' in transport)||!transport.countInputTokens)throw new Refused()
          if(counts>=limit('COUNT_PARALLEL',8,128))throw new Refused(429)
          counts++
          try{return reply(res,200,{tokens:await transport.countInputTokens(d.request)})}
          catch(error){
            if(error instanceof AiJsonInputCountError)return reply(res,200,{error:{failure:error.failure,retryable:error.retryable,status:error.status}})
            throw error
          }finally{counts--}
        }
        await store.submit(scope,d)
        return reply(res,202,{id:d.id,gatewayMs:Date.now()-start})
      }
      const match=/^\/v1\/executions\/([^/?]+)(?:\/(cancel|events\?after=(\d{1,9})))?$/.exec(path)
      if(!match||!idPattern.test(match[1]!)||get===(match[2]==='cancel'))throw new Refused(404)
      const id=match[1]!
      let checked=0
      const expired=()=>scope.expiresAt!==undefined&&scope.expiresAt<=Date.now()
      const authorizationDue=()=>Date.now()-checked>=1000||expired()
      const refreshAuthority=async()=>{
        const started=Date.now()
        await authorize(scope)
        if(expired())throw new Refused()
        checked=started
      }
      await refreshAuthority()
      let status=await store.status(id,scope,!get)
      if(match[3]===undefined)return reply(res,200,status)
      let cursor=Number(match[3])
      if(cursor>status.cursor)throw new Refused(409)
      res.writeHead(200,{'content-type':'application/x-ndjson','cache-control':'no-store','x-accel-buffering':'no'})
      res.flushHeaders()
      const signal=AbortSignal.timeout(305000)
      while(!res.destroyed&&!signal.aborted){
        if(authorizationDue())await refreshAuthority()
        if(cursor<status.cursor){
          const batch=await store.frames(id,scope,cursor)
          if(!batch.length)break
          for(const event of batch){
            if(res.destroyed||signal.aborted)break
            const terminal=isTerminalFrame(event.frame)
            // Reading frames or waiting for drain may outlast the last grant
            // check. A terminal result always requires a fresh check.
            if(terminal||authorizationDue())await refreshAuthority()
            if(res.destroyed||signal.aborted)break
            const writable=res.write(JSON.stringify(event)+'\n')
            cursor=event.cursor
            // The final frame and finished state were committed atomically.
            // Do not query the same terminal attempt again just to end the stream.
            if(terminal)return res.end()
            if(!writable)await once(res,'drain',{signal:AbortSignal.timeout(10000)})
          }
        }else if(status.finished)break
        else await store.waitForFrame(id,cursor)
        status=await store.status(id,scope)
      }
      res.end()
    }catch(error){
      const code=error instanceof Refused?error.status:error instanceof SyntaxError?400:503
      if(res.headersSent)res.destroy()
      else reply(res,code,{error:'ZOEAI_'+code})
    }finally{active--;readingBytes-=held}
  })
  return Object.assign(server,{drainWorkflows:workflow.drain})
}
