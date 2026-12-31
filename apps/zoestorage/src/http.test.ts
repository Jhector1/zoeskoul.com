import {once} from 'node:events'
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
async function fixture(service:Service){
  let claims=0
  const db={async query(sql:string){
    if(sql.includes('INSERT INTO'))claims++
    return {rowCount:1}
  }} as unknown as Pool
  const api=gateway(db,keys,service)
  api.server.listen(0,'127.0.0.1')
  await once(api.server,'listening')
  const base='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  const post=(peer:Peer,signal?:AbortSignal)=>{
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
