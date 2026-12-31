// Synthetic private-loopback workload. Requires a stopped/restarted rehearsal
// fixture on 58436 and its synthetic PG credentials. No provider adapter.
import assert from 'node:assert/strict'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {once} from 'node:events'
import {createHash,randomUUID} from 'node:crypto'
import {resolve} from 'node:path'
import {Pool} from 'pg'
import {originalWrites} from './src/originalWrites'
import {gateway} from './src/http'
import {uploadOriginalPart,readImage} from '@zoeskoul/storage-client/client'
import {headers,publicationReadRoute,imageGrant} from '@zoeskoul/storage-client/protocol'
import {putMailObject,remoteMailInventory} from '@zoeskoul/storage-client/mail'
import {createMailObjectIdentity,MAIL_PAYLOAD_LIMITS} from '@zoeskoul/storage-core/mailIdentity'
import {publicationKey} from '@zoeskoul/storage-core/keys'
const root=process.env.STORAGE_FIXTURE_ROOT!
assert(root?.startsWith(resolve('.cache')+'/rehearse.')&&/\/rehearse\.[a-zA-Z0-9]{8}$/.test(root))
const db=new Pool({host:'127.0.0.1',port:58436,user:'storage_test',database:'storage_retire',max:10})
assert.equal((await db.query('SHOW data_directory')).rows[0].data_directory,root+'/db')
const checkpoint=process.argv[2]==='checkpoint'
// Synthetic journal row. Run both versions' real validation, dispatch,
 // PostgreSQL round trips and acknowledgement logic on the same workload.
const journal={async query(sql:string,params:unknown[]){
  const marker='FROM "ZoeStorageOriginalWritePart"'
  assert(sql.includes(marker))
  const fixture='(VALUES ($1::text,$2::text,$3::text,$4::text,$5::text,$6::bigint,$7::text,$8::text,$9::int,$10::int,$11::text,NULL::text)) AS fixture(id,"ownerId","buildProjectId","objectKey",sha256,"byteLength","writeId","uploadId","partNumber","partBytes","partDigest",etag)'
  return db.query(sql.replace(marker,'FROM '+fixture),params)
}} as unknown as Pool
let busy=0,peak=0,queued=0
db.on('acquire',()=>{peak=Math.max(peak,++busy);queued=Math.max(queued,db.waitingCount)})
db.on('release',()=>busy--)
const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
Object.assign(process.env,{ZOESTORAGE_BUILD_SECRET:keys.build,ZOESTORAGE_AI_SECRET:keys.ai})
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex')
const data=Buffer.alloc(4*1048576,33),digest=sha(data),part=data.subarray(0,1048576),partDigest=sha(part)
const image=data.subarray(0,65536),msg=data.subarray(0,32768)
const scope={ownerId:'owner',buildProjectId:'site',sourceVersion:2,operationId:'fixture-operation'}
const key=publicationKey('owner','site',2,'d'.repeat(64),digest)
const tenantId='tenant-a',namespace='a'.repeat(32)+'/zoemail-r2-test'
const ref=await createMailObjectIdentity({tenantId,kind:'message',maxBytes:MAIL_PAYLOAD_LIMITS.message}).referenceFor(msg)
const list=[{key:ref.objectKey,bytes:ref.byteLength}]
let saturated:ReturnType<typeof Promise.withResolvers<void>>,images=0
let barrier:ReturnType<typeof Promise.withResolvers<void>>|undefined,waiting=0,streams=0
async function work(){
  await db.query('SELECT 1')
  await pause()
}
async function pause(){
  if(barrier){
    const gate=barrier
    if(++waiting===6)saturated.resolve()
    await gate.promise
  }
}
const api=gateway(db,keys,{
  async verify(){throw Error('unused')},
  async image(){if(++images===2)barrier?.resolve();await db.query('SELECT 1');return image}
},{
  async inventory(){await work();return list},
  async put(_token:string,receive:any){await work();assert.equal(sha(await receive(ref)),ref.sha256);return {sha256:ref.sha256,result:'created'}}
} as never,originalWrites(journal,{
  async putPart(_id,n,b){
    await pause()
    assert.equal(sha(Buffer.from(b)),partDigest)
    return {etag:'"'+digest.slice(0,32)+'"',byteLength:b.length,partNumber:n}
  },
  async begin(){throw Error('unused')},async recoverStartedUpload(){throw Error('unused')}
}),undefined,{
  async read(_v:unknown,signal:AbortSignal){
    await work()
    return {sha256:digest,bytes:(async function*(){
      streams++
      try{
        for(let n=0;n<data.length;n+=65536){
          signal.throwIfAborted()
          yield data.subarray(n,n+65536)
        }
      }finally{streams--}
    })()}
  }
} as never)
api.server.listen(0,'127.0.0.1')
await once(api.server,'listening')
const addr=api.server.address()
assert(addr&&typeof addr==='object')
const origin=process.env.ZOESTORAGE_INTERNAL_URL='http://127.0.0.1:'+addr.port
const inventory=remoteMailInventory(tenantId,namespace,async()=>randomUUID(),async()=>randomUUID())
const samples:Record<string,number[]>={}
let warm=true
function elapsed(name:string,start:number){
  if(!warm)(samples[name]??=[]).push(performance.now()-start)
}
async function time(name:string,f:()=>Promise<unknown>){
  const start=performance.now()
  await f()
  elapsed(name,start)
}
async function publication(cancel=false){
  const body=JSON.stringify({...scope,key}),start=performance.now()
  const res=await fetch(origin+publicationReadRoute,{method:'POST',body,headers:headers('build',keys.build,body,publicationReadRoute),signal:AbortSignal.timeout(30000)})
  assert.equal(res.status,200)
  if(!cancel)elapsed('responseHeaders',start)
  const reader=res.body!.getReader(),hash=createHash('sha256')
  let size=0
  for(;;){
    const {done,value}=await reader.read()
    if(done)break
    if(cancel){await reader.cancel();return}
    if(!size)elapsed('firstChunk',start)
    size+=value.length;hash.update(value)
  }
  assert.equal(hash.digest('hex'),digest)
  elapsed('publication',start)
}
function sendPart(){
  return uploadOriginalPart({ownerId:'owner',buildProjectId:'site',assetId:'asset_'+randomUUID().replaceAll('-',''),
    writeId:'c'.repeat(32),sha256:partDigest,byteLength:part.length,uploadId:'fixture',
    partNumber:1,partBytes:part.length,partDigest},part)
}
async function foreground(){
  const grant=imageGrant({ownerId:'owner',buildProjectId:'site',assetId:'asset',jobId:randomUUID(),sha256:sha(image),byteLength:image.length,mimeType:'image/png'})
  assert.deepEqual(await readImage(grant),image)
}
async function batch(){
  waiting=0;images=0;saturated=Promise.withResolvers<void>()
  barrier=Promise.withResolvers<void>()
  const timer=setTimeout(()=>{saturated.reject(Error('saturation timeout'));barrier?.resolve()},10000)
  try{
    const background=[publication(),publication(),time('part',sendPart),time('part',sendPart),
      time('mailPut',()=>putMailObject(randomUUID(),'message',ref,msg)),time('mailInventory',()=>inventory.inventory())]
    // Hold all six background operations until the second AI request enters.
    await Promise.all([...background,...[1,2].map(async()=>{
      await saturated.promise
      await time('ai',foreground)
    })])
    assert.equal(waiting,6)
  }finally{clearTimeout(timer);barrier=undefined}
}
try{
  const n=Number(process.argv[3]??100)
  for(let i=0;i<3;i++)await batch()
  const rss=process.memoryUsage().rss,cpu=process.cpuUsage(),start=performance.now()
  const lag=monitorEventLoopDelay({resolution:2})
  const batches:number[][]=[]
  warm=false
  for(let i=0;i<n;i++){
    lag.reset()
    lag.enable()
    const before=performance.now()
    await batch()
    lag.disable()
    batches.push([Math.round(performance.now()-before),Math.round(lag.max/1e6),...samples.ai.slice(-2).map(Math.round)])
  }
  const seconds=(performance.now()-start)/1000,used=process.cpuUsage(cpu)
  for(let i=0;i<10;i++)await time('cancel',()=>publication(true))
  await time('drain',()=>api.drain())
  assert.equal(streams,0);assert.equal(busy,0);assert.equal(db.idleCount,db.totalCount)
  function distribution(v:number[]){
    v.sort((a,b)=>a-b)
    return [v.length,...[.5,.95,.99].map(q=>+v[Math.ceil(q*v.length)-1].toFixed(3))]
  }
  console.log(JSON.stringify({batches,node:process.version,checkpoint,n,seconds,payloadMiBps:n*10/seconds,
    cpuSeconds:(used.user+used.system)/1e6,initialMiB:rss/1048576,peakMiB:process.resourceUsage().maxRSS/1024,
    peak,queued,busy,streams,ms:Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,distribution(v)]))},null,2))
}finally{await api.drain();await db.end()}
