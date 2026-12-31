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
