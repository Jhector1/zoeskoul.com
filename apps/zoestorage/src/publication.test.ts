import {once} from 'node:events'
import {createHash,randomUUID} from 'node:crypto'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect,vi} from 'vitest'
import {remotePublicationStore,readImage} from '@zoeskoul/storage-client/client'
import {headers,publicationReadRoute,publicationWriteRoute,publicationMetadataHeader,imageGrant} from '@zoeskoul/storage-client/protocol'
import {publicationKey} from '@zoeskoul/storage-core/keys'
import {publicationOperationKey,PUBLISH_UPLOAD_CHUNK_BYTES} from '@zoeskoul/storage-core/publicationIdentity'
import {createCloudflareR2PublishBundleStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {publicationAuthority} from './publicationAuthority'
import {gateway} from './http'
const keys={hosting:'c'.repeat(64),build:'a'.repeat(64),ai:'b'.repeat(64)}
const sha=(b:Uint8Array|string)=>createHash('sha256').update(b).digest('hex')
const scope={ownerId:'owner',buildProjectId:'site',sourceVersion:2,operationId:'fixture-operation'}
const bytes=Buffer.alloc(PUBLISH_UPLOAD_CHUNK_BYTES*3+17,37)
const digest=sha(bytes),key=publicationKey(scope.ownerId,scope.buildProjectId,scope.sourceVersion,'d'.repeat(64),digest)
const upload={key,byteLength:bytes.length,sha256:digest,chunks:[bytes]}
function env(api:ReturnType<typeof gateway>){vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:'+(api.server.address() as AddressInfo).port);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)}
it('streams exact reserved immutable publication bytes through the actual R2 adapter; rejects wrong scope, size, digest and lost acknowledgement',async()=>{
  let active=true,retained=false,stage='artifact',length=bytes.length,stored:Uint8Array|undefined,puts=0,reads=0,lose=false,corrupt=false,revoke=false
  const nonces=new Set<string>()
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('INSERT INTO "ZoeStorageNonce"')){const nonce=String(params?.[0]);if(nonces.has(nonce))return {rowCount:0};nonces.add(nonce);return {rowCount:1}}
    if(sql.includes('FROM "ZoeStoragePublicationReservation" r')){
      const correct=JSON.stringify(params?.slice(0,5))===JSON.stringify([scope.ownerId,scope.buildProjectId,scope.sourceVersion,scope.operationId,publicationOperationKey(key)])
      const write=sql.includes("AND s.summary='Hosted publication phase: ARTIFACT_STORAGE'")
      if(!correct||(!active&&(!retained||write))||(write&&stage!=='artifact')||(!write&&params?.[5]!==key))return {rowCount:0,rows:[]}
      return {rowCount:1,rows:[{byteLength:active?String(length):null}]}
    }
    return {rowCount:1,rows:[{}]}
  }} as unknown as Pool
  const store=createCloudflareR2PublishBundleStore({accountId:'a'.repeat(32),bucket:'publish-test',accessKeyId:'A'.repeat(20),secretAccessKey:'B'.repeat(40)}, {fetchImpl:(async(_url,init)=>{
    if(init?.method==='PUT'){
      puts++
      expect(new Headers(init.headers).get('if-none-match')).toBe('*')
      if(stored)return new Response(null,{status:412})
      stored=new Uint8Array(await new Response(init.body).arrayBuffer())
      if(lose)throw Error('lost response')
      return new Response(null,{status:200})
    }
    reads++
    if(revoke){active=false;retained=false}
    return new Response(stored?corrupt?new Uint8Array(stored.length):Uint8Array.from(stored):null,{status:stored?200:404})
  }) as typeof fetch})
  const api=gateway(db,keys,{async verify(){throw Error('unused')},async image(){return Buffer.from('image')}},undefined,undefined,undefined,publicationAuthority(db,store))
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening');env(api)
  try{
    vi.stubEnv('ZOESTORAGE_HOSTING_SECRET',keys.hosting)
    const port=remotePublicationStore(scope,'hosting')
    const path='/v1/original/verify'
    const denied=await fetch(process.env.ZOESTORAGE_INTERNAL_URL+path,{method:'POST',headers:headers('hosting',keys.hosting,'{}',path),body:'{}'})
    expect(denied.status).toBe(403)
    await expect(remotePublicationStore({...scope,operationId:'other'}).putChunksIfAbsent(upload)).rejects.toThrow()
    await expect(remotePublicationStore({...scope,ownerId:'other'}).putChunksIfAbsent(upload)).rejects.toThrow()
    length=bytes.length+1;await expect(port.putChunksIfAbsent(upload)).rejects.toThrow();length=bytes.length
    stage='runtime';await expect(port.putChunksIfAbsent(upload)).rejects.toThrow();stage='artifact'
    expect(puts).toBe(0)
    lose=true;await expect(port.putChunksIfAbsent(upload)).rejects.toThrow();expect(puts).toBe(1)
    lose=false;expect(await port.putChunksIfAbsent(upload)).toBe('already-exists');expect(puts).toBe(2)
    expect(await port.read(key)).toEqual(bytes)
    expect(reads).toBe(1)
    corrupt=true;await expect(port.read(key)).rejects.toThrow();corrupt=false
    // A valid retained deployment is readable without an adopted reservation,
    // but it cannot authorize a new PUT after the current command closes.
    active=false;retained=true
    expect(await port.read(key)).toEqual(bytes)
    await expect(port.putChunksIfAbsent(upload)).rejects.toThrow()
    revoke=true;await expect(port.read(key)).rejects.toThrow()
    expect(puts).toBe(2)
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('rejects signed wrong-route or malformed publication frames and never completes corrupted input',async()=>{
  let puts=0,committed=0
  const db={async query(sql:string){return sql.includes('FROM "ZoeStoragePublicationReservation" r')?{rowCount:1,rows:[{byteLength:String(bytes.length)}]}:{rowCount:1,rows:[{}]}}} as unknown as Pool
  const port={async *readChunks(){yield bytes},async putStreamIfAbsent(v:{chunks:AsyncIterable<Uint8Array>}){puts++;for await(const _ of v.chunks){}committed++;return 'created' as const}}
  const api=gateway(db,keys,{async verify(){throw Error('unused')},async image(){throw Error('unused')}},undefined,undefined,undefined,publicationAuthority(db,port))
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening');env(api)
  try{
    const metadata=JSON.stringify({...scope,key,byteLength:bytes.length})
    const send=(route:string,body:Uint8Array)=>fetch(process.env.ZOESTORAGE_INTERNAL_URL+publicationWriteRoute,{method:'POST',headers:{...headers('build',keys.build,metadata,route),[publicationMetadataHeader]:metadata,'content-type':'application/octet-stream'},body:Uint8Array.from(body)})
    expect((await send(publicationReadRoute,bytes)).status).toBe(403)
    expect((await send(publicationWriteRoute,bytes.subarray(0,-1))).status).toBe(413)
    expect(puts).toBe(0)
    expect((await send(publicationWriteRoute,Buffer.alloc(bytes.length))).status).toBe(403)
    expect(committed).toBe(0)
    expect(await remotePublicationStore(scope).putChunksIfAbsent(upload)).toBe('created')
    expect(committed).toBe(1)
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('keeps two parallel publication streams bounded and preserves foreground image capacity',async()=>{
  let begin!:()=>void,finish!:()=>void,reads=0
  const entered=new Promise<void>(r=>{begin=r}),held=new Promise<void>(r=>{finish=r})
  const db={async query(sql:string){return sql.includes('FROM "ZoeStoragePublicationReservation" r')?{rowCount:1,rows:[{byteLength:String(bytes.length)}]}:{rowCount:1,rows:[{}]}}} as unknown as Pool
  const store={async *readChunks(){if(++reads===2)begin();await held;yield bytes},async putStreamIfAbsent(){throw Error('unused')}}
  const img=Buffer.from('image')
  const api=gateway(db,keys,{async verify(){throw Error('unused')},async image(){return img}},undefined,undefined,undefined,publicationAuthority(db,store))
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening');env(api)
  const first=remotePublicationStore(scope).read(key),second=remotePublicationStore(scope).read(key)
  try{
    await entered
    const denied=remotePublicationStore(scope).read(key)
    await expect(denied).rejects.toThrow()
    const grant=imageGrant({ownerId:'owner',buildProjectId:'site',assetId:'asset',jobId:randomUUID(),sha256:sha(img),byteLength:img.length,mimeType:'image/png'})
    expect(await readImage(grant)).toEqual(img)
    expect((await fetch(process.env.ZOESTORAGE_INTERNAL_URL+'/ready')).status).toBe(204)
  }finally{finish();try{expect(await first).toEqual(bytes);expect(await second).toEqual(bytes)}finally{vi.unstubAllEnvs();await api.drain()}}
})
