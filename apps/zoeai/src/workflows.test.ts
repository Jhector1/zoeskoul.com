import {afterEach,describe,expect,it,vi} from 'vitest'
import {responseProof,runWorkflow,type Reply} from '@zoeskoul/ai-client/workflow'
import type {Scope} from '@zoeskoul/ai-client/protocol'
import {workflows} from './workflows'
import {Refused} from './store'

const scope:Scope={userId:'owner',workspaceId:'owner',projectId:'first',capability:'chat.respond'}
const start={flow:'classification',data:{},operations:['generate'],recover:false} as const
const input=()=>({...start,operations:[...start.operations]})
function turn(reply:Reply){
  if(reply.kind!=='call')throw Error('Expected a callback')
  return reply.key
}
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve))

afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.useRealTimers()})

describe('workflow continuation lifecycle',()=>{
  it('abandons only the exact signed scope, even after revocation, and frees its slot',async()=>{
    vi.stubEnv('ZOEAI_CLASSIFICATION_FLOWS','1')
    let revoked=false
    const workflow=workflows(async()=>{if(revoked)throw new Refused()})
    const key=turn(await workflow(scope,input()))
    await expect(workflow(scope,input())).rejects.toMatchObject({status:429})
    await expect(workflow({...scope,projectId:'other'},{key,abandon:true})).rejects.toMatchObject({status:404})
    await expect(workflow(scope,{key,abandon:true,value:'unexpected'} as never)).rejects.toMatchObject({status:400})
    revoked=true
    expect(await workflow(scope,{key,abandon:true})).toEqual({kind:'abandoned'})
    await expect(workflow(scope,{key,value:'late'})).rejects.toMatchObject({status:404})
    await expect(workflow(scope,{key,abandon:true})).rejects.toMatchObject({status:404})
    await tick()
    revoked=false
    const next=turn(await workflow(scope,input()))
    expect(await workflow(scope,{key:next,value:'fresh'})).toEqual({kind:'done',value:'fresh'})
  })
  it('does not hang a resume if the original deadline expires during authority revalidation',async()=>{
    vi.useFakeTimers()
    let blocked=false
    let release!:()=>void
    const workflow=workflows(async()=>{if(blocked)await new Promise<void>(done=>{release=done})})
    const key=turn(await workflow(scope,input()))
    blocked=true
    const resume=workflow(scope,{key,value:'too late'})
    const check=expect(resume).rejects.toMatchObject({status:408})
    await vi.advanceTimersByTimeAsync(310000)
    blocked=false
    release()
    await check
    const next=turn(await workflow(scope,input()))
    expect(await workflow(scope,{key:next,value:'fresh'})).toEqual({kind:'done',value:'fresh'})
  })
  it('drains existing turns, rejects new starts and preserves single-use scope checks',async()=>{
    const workflow=workflows(async()=>{})
    const key=turn(await workflow(scope,input()))
    let drained=false
    const drain=workflow.drain()
    expect(workflow.drain()).toBe(drain)
    void drain.then(()=>{drained=true})
    await tick()
    expect(drained).toBe(false)
    await expect(workflow(scope,input())).rejects.toMatchObject({status:503})
    await expect(workflow({...scope,projectId:'other'},{key,value:'private'})).rejects.toMatchObject({status:404})
    expect(await workflow(scope,{key,value:'finished'})).toEqual({kind:'done',value:'finished'})
    await drain
    expect(drained).toBe(true)
    await expect(workflow(scope,{key,value:'replay'})).rejects.toMatchObject({status:404})
  })
  it('does not admit a start whose authority check crosses the drain boundary',async()=>{
    let release!:()=>void
    const workflow=workflows(()=>new Promise<void>(done=>{release=done}))
    const starting=workflow(scope,input())
    const rejected=expect(starting).rejects.toMatchObject({status:503})
    await workflow.drain()
    release()
    await rejected
  })
  it('finishes draining when the last pending turn is abandoned',async()=>{
    const workflow=workflows(async()=>{})
    const key=turn(await workflow(scope,input()))
    const drain=workflow.drain()
    expect(await workflow(scope,{key,abandon:true})).toEqual({kind:'abandoned'})
    await drain
  })
  it('returns a typed refusal for malformed workflow input',async()=>{
    const workflow=workflows(async()=>{})
    for(const invalid of [null,[],{...input(),data:[]},{key:1}]){
      await expect(workflow(scope,invalid as never)).rejects.toMatchObject({status:400})
    }
  })
  it('cleans up a known turn when the product loses authorization before a callback',async()=>{
    vi.stubEnv('ZOEAI_CLASSIFICATION_FLOWS','1')
    const workflow=workflows(async()=>{})
    const config={origin:'http://127.0.0.1:8080',secret:'a'.repeat(64)}
    const requests:unknown[]=[]
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body))
      requests.push(body)
      const reply=JSON.stringify(await workflow(scope,body))
      const nonce=new Headers(init.headers).get('x-ai-nonce')!
      return new Response(reply,{headers:{'x-ai-response':responseProof(config.secret,nonce,reply)}})
    })
    let checks=0
    const failure=Error('PRODUCT_ACCESS_REVOKED')
    const generate=vi.fn()
    await expect(runWorkflow({scope,check:async()=>{if(++checks===2)throw failure}},'classification',{generate},config)).rejects.toBe(failure)
    expect(generate).not.toHaveBeenCalled()
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatchObject({abandon:true,key:expect.any(String)})
    await tick()
    const next=turn(await workflow(scope,input()))
    expect(await workflow(scope,{key:next,value:'fresh'})).toEqual({kind:'done',value:'fresh'})
  })
  it.each(['revoked','aborted'] as const)('does not deliver a signed terminal response after product authority is %s',async mode=>{
    const workflow=workflows(async()=>{})
    const config={origin:'http://127.0.0.1:8080',secret:'a'.repeat(64)}
    const controller=new AbortController()
    const failure=Error('PRODUCT_ACCESS_REVOKED')
    let terminal=false,requests=0
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      requests++
      const reply=await workflow(scope,JSON.parse(String(init.body)))
      terminal=reply.kind==='done'
      const raw=JSON.stringify(reply),nonce=new Headers(init.headers).get('x-ai-nonce')!
      return new Response(raw,{headers:{'x-ai-response':responseProof(config.secret,nonce,raw)}})
    })
    const generate=vi.fn(async()=>({private:'result'}))
    const result=runWorkflow({scope,signal:controller.signal,check:async()=>{
      if(terminal){if(mode==='revoked')throw failure;controller.abort()}
    }},'classification',{generate},config)
    if(mode==='revoked')await expect(result).rejects.toBe(failure)
    else await expect(result).rejects.toMatchObject({name:'AbortError'})
    expect(generate).toHaveBeenCalledOnce()
    expect(requests).toBe(2)
  })
  it('abandons during a locally aborted callback without replaying the callback',async()=>{
    const workflow=workflows(async()=>{})
    const config={origin:'http://127.0.0.1:8080',secret:'b'.repeat(64)}
    const abort=new AbortController()
    const requests:unknown[]=[]
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body))
      requests.push(body)
      const reply=JSON.stringify(await workflow(scope,body))
      const nonce=new Headers(init.headers).get('x-ai-nonce')!
      return new Response(reply,{headers:{'x-ai-response':responseProof(config.secret,nonce,reply)}})
    })
    let release!:()=>void
    const generate=vi.fn(async()=>{abort.abort();await new Promise<void>(done=>{release=done});return 'late'})
    const result=runWorkflow({scope,signal:abort.signal,check:async()=>{}},'classification',{generate},config)
    const check=expect(result).rejects.toMatchObject({name:'AbortError'})
    await vi.waitFor(()=>expect(requests).toHaveLength(2))
    expect(requests[1]).toMatchObject({abandon:true})
    release()
    await check
    expect(generate).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(2)
    requests.length=0
    expect(await runWorkflow({scope,check:async()=>{}},'classification',{generate:async()=>({ok:true})},config))
      .toEqual({kind:'done',value:{ok:true}})
    expect(requests).toHaveLength(2)
    expect(requests[1]).not.toHaveProperty('abandon')
  })
})

describe('checkpoint recovery evidence',()=>{
  const projectScope:Scope={...scope,capability:'application.generate',revision:0}
  const config={origin:'http://127.0.0.1:8080',secret:'c'.repeat(64)}
  const respond=(init:RequestInit,value:Reply,valid=true)=>{
    const raw=JSON.stringify(value),nonce=new Headers(init.headers).get('x-ai-nonce')!
    return new Response(raw,{headers:{'x-ai-response':valid?responseProof(config.secret,nonce,raw):'0'.repeat(64)}})
  }
  it.each(['network','404','408','503','body'] as const)('identifies a lost checkpoint response (%s) without replaying the checkpoint',async kind=>{
    const checkpoint=vi.fn(async()=>{}),generate=vi.fn(),requests:unknown[]=[]
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      const body=JSON.parse(String(init.body));requests.push(body)
      if(body.abandon)return new Response('{}')
      if(requests.length===1)return respond(init,{kind:'call',operation:'checkpoint',key:'saved',args:[{nextStep:1}]})
      if(kind==='network')throw new TypeError('connection closed')
      if(kind==='body')return new Response(new ReadableStream({start(c){c.error(Error('lost body'))}}))
      return new Response('{}',{status:Number(kind)})
    })
    await expect(runWorkflow({scope:projectScope,check:async()=>{}},'project',{checkpoint,generate},config))
      .rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE',checkpointReplyLost:true,startReplyLost:false})
    expect(checkpoint).toHaveBeenCalledTimes(1);expect(generate).not.toHaveBeenCalled()
    expect(requests).toHaveLength(3);expect(requests[2]).toEqual({key:'saved',abandon:true})
  })
  it.each(['403','429','bad-proof','checkpoint-fault','later-tool','later-tool-408','initial-loss','signed-failure'] as const)('does not authorize checkpoint reconstruction for %s',async kind=>{
    const checkpoint=vi.fn(async()=>{if(kind==='checkpoint-fault')throw Error('write failed')})
    const generate=vi.fn(async()=>({text:'paid result'}))
    let calls=0
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      if(JSON.parse(String(init.body)).abandon)return new Response('{}')
      calls++
      if(kind==='initial-loss')throw new TypeError('closed')
      if(calls===1)return respond(init,{kind:'call',operation:'checkpoint',key:'saved',args:[{nextStep:1}]})
      if((kind==='later-tool'||kind==='later-tool-408')&&calls===2)return respond(init,{kind:'call',operation:'generate',key:'paid',args:[]})
      if(kind==='later-tool-408'&&calls===3)return new Response('{}',{status:408})
      if(kind==='403'||kind==='429')return new Response('{}',{status:Number(kind)})
      if(kind==='bad-proof')return respond(init,{kind:'done',value:{}},false)
      if(kind==='signed-failure')return respond(init,{kind:'failed'})
      throw new TypeError('closed')
    })
    await expect(runWorkflow({scope:projectScope,check:async()=>{}},'project',{checkpoint,generate},config))
      .rejects.toMatchObject({message:'ZOEAI_WORKFLOW_UNAVAILABLE',checkpointReplyLost:false,startReplyLost:kind==='initial-loss'})
    expect(checkpoint).toHaveBeenCalledTimes(kind==='initial-loss'?0:1)
    expect(generate).toHaveBeenCalledTimes(kind==='later-tool'||kind==='later-tool-408'?1:0)
  })
  it.each(['network','body','503','403','404','408','429','bad-proof','signed-failure'] as const)('distinguishes initial project response loss (%s) from a completed callback',async kind=>{
    const checkpoint=vi.fn(),generate=vi.fn(),requests:unknown[]=[]
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      requests.push(JSON.parse(String(init.body)))
      if(kind==='network')throw new TypeError('closed')
      if(kind==='body')return new Response(new ReadableStream({start(c){c.error(Error('lost body'))}}))
      if(kind==='bad-proof')return respond(init,{kind:'done',value:{}},false)
      if(kind==='signed-failure')return respond(init,{kind:'failed'})
      return new Response('{}',{status:Number(kind)})
    })
    await expect(runWorkflow({scope:projectScope,check:async()=>{}},'project',{checkpoint,generate},config))
      .rejects.toMatchObject({checkpointReplyLost:false,startReplyLost:['network','body','503'].includes(kind)})
    expect(checkpoint).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
  })
  it('does not mark initial loss of a non-project workflow as project recovery evidence',async()=>{
    vi.stubGlobal('fetch',async()=>{throw new TypeError('closed')})
    await expect(runWorkflow({scope,check:async()=>{}},'classification',{generate:vi.fn()},config))
      .rejects.toMatchObject({checkpointReplyLost:false,startReplyLost:false})
  })
  it('preserves explicit abort instead of deferring checkpoint reconstruction',async()=>{
    const controller=new AbortController(),checkpoint=vi.fn(async()=>{}),generate=vi.fn()
    let calls=0
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      if(JSON.parse(String(init.body)).abandon)return new Response('{}')
      if(++calls===1)return respond(init,{kind:'call',operation:'checkpoint',key:'saved',args:[{nextStep:1}]})
      controller.abort()
      throw new TypeError('closed')
    })
    await expect(runWorkflow({scope:projectScope,signal:controller.signal,check:async()=>{}},'project',{checkpoint,generate},config))
      .rejects.toMatchObject({name:'AbortError'})
    expect(checkpoint).toHaveBeenCalledTimes(1);expect(generate).not.toHaveBeenCalled()
  })
})
