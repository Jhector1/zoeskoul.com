import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {mailRoutes,mailGrantHeader} from '@zoeskoul/storage-client/mail'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect} from 'vitest'
import {headers,routes,type Peer} from '@zoeskoul/storage-client/protocol'
import {gateway} from './http'

type Service=Parameters<typeof gateway>[2]
const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
const digest='c'.repeat(64)
function deferred(){
  let resolve!:()=>void
  const promise=new Promise<void>(r=>{resolve=r})
  return {promise,resolve}
}
async function fixture(service:Service,mail?:Parameters<typeof gateway>[3]){
  let claims=0
  const db={async query(sql:string){
    if(sql.includes('INSERT INTO'))claims++
    return {rowCount:1}
  }} as unknown as Pool
  const api=gateway(db,keys,service,mail)
  api.server.listen(0,'127.0.0.1')
  await once(api.server,'listening')
  const base='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  const post=(peer:Exclude<Peer,'hosting'|'source'>,signal?:AbortSignal)=>{
    const body='{}'
    const response=fetch(base+routes[peer],{method:'POST',body,headers:headers(peer,keys[peer],body),
      signal:signal?AbortSignal.any([signal,AbortSignal.timeout(5000)]):AbortSignal.timeout(5000)})
    // Cleanup can await a held request even if it failed before its assertion.
    void response.catch(()=>{})
    return response
  }
  return {api,base,post,claims:()=>claims}
}
it('reserves AI and readiness capacity during multipart saturation without consuming rejected nonces',async()=>{
  const held=deferred(),six=deferred(),images=deferred(),two=deferred()
  let builds=0,reads=0
  const f=await fixture({
    async verify(){if(++builds===6)six.resolve();await held.promise;return {byteLength:1,sha256:digest}},
    async image(){if(++reads===2)two.resolve();await images.promise;return Buffer.from('image')}
  })
  const jobs:Promise<Response>[]=[]
  try{
    for(let i=0;i<6;i++)jobs.push(f.post('build'))
    await six.promise
    expect((await f.post('build')).status).toBe(503)
    expect(f.claims()).toBe(6)
    jobs.push(f.post('ai'),f.post('ai'))
    await two.promise
    expect((await f.post('ai')).status).toBe(503)
    expect(f.claims()).toBe(8)
    expect((await fetch(f.base+'/ready')).status).toBe(204)
    expect((await fetch(f.base+'/health')).status).toBe(204)
    images.resolve()
    for(const job of jobs.slice(6))expect(await (await job).text()).toBe('image')
    expect(await (await f.post('ai')).text()).toBe('image')
    expect(builds).toBe(6)
    held.resolve()
    for(const job of jobs.slice(0,6))expect((await job).status).toBe(204)
    expect((await f.post('build')).status).toBe(204)
  }finally{
    images.resolve();held.resolve()
    await Promise.allSettled(jobs)
    await f.api.drain()
  }
})
it('keeps disconnected verification admitted until its outstanding work settles, including during drain',async()=>{
  const held=deferred(),six=deferred(),aborted=deferred()
  let builds=0,finished=0
  const f=await fixture({
    async verify(_input,signal){
      signal.addEventListener('abort',()=>aborted.resolve(),{once:true})
      if(++builds===6)six.resolve()
      await held.promise
      finished++
      return {byteLength:1,sha256:digest}
    },
    async image(){return Buffer.from('image')}
  })
  const controller=new AbortController()
  const lost=f.post('build',controller.signal).catch(()=>null)
  const jobs=Array.from({length:5},()=>f.post('build'))
  try{
    await six.promise
    controller.abort()
    expect(await lost).toBeNull()
    await aborted.promise
    expect((await f.post('build')).status).toBe(503)
    expect(builds).toBe(6)
    expect(finished).toBe(0)
    let drained=false
    const drain=f.api.drain().then(()=>{drained=true})
    f.api.server.closeAllConnections()
    await Promise.allSettled(jobs)
    expect(drained).toBe(false)
    held.resolve()
    await drain
    expect(finished).toBe(6)
  }finally{
    held.resolve()
    await Promise.allSettled([lost,...jobs])
    await f.api.drain()
  }
})

it('allows AI image reads to borrow all idle data slots',async()=>{
  const held=deferred(),eight=deferred()
  let reads=0
  const f=await fixture({
    async verify(){return {byteLength:1,sha256:digest}},
    async image(){if(++reads===8)eight.resolve();await held.promise;return Buffer.from('image')}
  })
  const jobs=Array.from({length:8},()=>f.post('ai'))
  try{
    await eight.promise
    expect((await f.post('ai')).status).toBe(503)
    expect((await f.post('build')).status).toBe(503)
    expect(f.claims()).toBe(8)
    held.resolve()
    for(const job of jobs)expect(await (await job).text()).toBe('image')
    expect((await f.post('build')).status).toBe(204)
  }finally{
    held.resolve()
    await Promise.allSettled(jobs)
    await f.api.drain()
  }
})

// Mail traffic must share the existing background budget rather than consume
// the slots reserved for latency-sensitive image reads.
it('shares the background limit across Mail and multipart requests',async()=>{
  const held=deferred(),six=deferred()
  let count=0
  async function wait(){if(++count===6)six.resolve();await held.promise}
  const f=await fixture({
    async verify(){await wait();return {byteLength:1,sha256:digest}},
    async image(){return Buffer.from('image')}
  },{
    async ready(){return true},
    async read(){await wait();return {bytes:Buffer.from('mail'),sha256:digest}},
    async put(){throw Error('unused fixture')},
    async inventory(){throw Error('unused fixture')},
    async audit(){throw Error('unused fixture')}
  })
  const mail=()=>fetch(f.base+mailRoutes.read,{method:'POST',body:'',
    headers:{'content-type':'application/octet-stream',[mailGrantHeader]:randomUUID()},signal:AbortSignal.timeout(5000)})
  const builds=Array.from({length:3},()=>f.post('build'))
  const reads=Array.from({length:3},()=>mail())
  const jobs=[...builds,...reads]
  for(const job of jobs)void job.catch(()=>{})
  try{
    await six.promise
    expect((await f.post('build')).status).toBe(503)
    expect((await mail()).status).toBe(503)
    expect((await fetch(f.base+'/ready')).status).toBe(204)
    expect(await (await f.post('ai')).text()).toBe('image')
    held.resolve()
    for(const job of builds)expect((await job).status).toBe(204)
    for(const job of reads)expect(await (await job).text()).toBe('mail')
  }finally{held.resolve();await Promise.allSettled(jobs);await f.api.drain()}
})

it('shares in-flight readiness without caching success after authority loss',async()=>{
  const entered=deferred(),finish=deferred()
  let live=true,checks=0
  const mail={async ready(){checks++;entered.resolve();await finish.promise;return live}} as NonNullable<Parameters<typeof gateway>[3]>
  const f=await fixture({async image(){return Buffer.alloc(0)},async verify(){return {sha256:digest,byteLength:1}}},mail)
  try{
    const get=()=>fetch(f.base+'/ready').then(r=>r.status)
    const first=get()
    await entered.promise
    const overlapping=get()
    await new Promise(r=>setTimeout(r,50))
    finish.resolve()
    expect(await Promise.all([first,overlapping])).toEqual([204,204])
    expect(checks).toBe(1)
    live=false
    expect(await get()).toBe(503)
    live=true
    expect(await get()).toBe(204)
  }finally{finish.resolve();await f.api.drain()}
})
