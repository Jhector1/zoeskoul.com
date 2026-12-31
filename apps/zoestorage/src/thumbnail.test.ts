import {once} from 'node:events'
import {createHash,randomUUID} from 'node:crypto'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect,vi} from 'vitest'
import {readThumbnail,writeThumbnail} from '@zoeskoul/storage-client/client'
import {thumbnailKey,thumbnailJournalId} from '@zoeskoul/storage-core/projectThumbnailIdentity'
import {thumbnailReadRoute,thumbnailWriteRoute,headers,type ThumbnailWrite} from '@zoeskoul/storage-client/protocol'
import {thumbnailAuthority} from './thumbnailAuthority'
import {gateway} from './http'
const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
const scope={ownerId:'owner',buildProjectId:'site',currentVersion:5,sourceVersion:5}
const jpeg=Buffer.from([255,216,255,192,0,11,8,2,208,5,0,1,1,17,0,255,218,0,8,1,1,0,0,63,0,1,255,217])
const sha256=createHash('sha256').update(jpeg).digest('hex')
const id=(v:typeof scope)=>thumbnailKey({userId:v.ownerId,buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion})
it('authorizes exact current and bounded historical reads, checks revocation and preserves cache misses',async()=>{
  let active=true,revoke=false,reads=0
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('FROM "ZoeStorageThumbnailScope"')&&params)return {rowCount:active&&JSON.stringify(params)===JSON.stringify(['owner','site',5])?1:0}
    return {rowCount:1}
  }} as unknown as Pool
  const port={async read(key:string){reads++;if(revoke)active=false;return key===id({...scope,sourceVersion:4})?jpeg:null},async putIfAbsent(){return 'created' as const},async replace(){}}
  const api=gateway(db,keys,{async verify(){throw Error('unused')},async image(){throw Error('unused')}},undefined,undefined,thumbnailAuthority(db,port))
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:'+(api.server.address() as AddressInfo).port);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    expect(await readThumbnail(scope)).toBeNull()
    expect(await readThumbnail({...scope,sourceVersion:4})).toEqual(jpeg)
    await expect(readThumbnail({...scope,sourceVersion:1})).rejects.toThrow()
    await expect(readThumbnail({...scope,currentVersion:4,sourceVersion:4})).rejects.toThrow()
    await expect(readThumbnail({...scope,ownerId:'foreign'})).rejects.toThrow()
    expect(reads).toBe(2)
    revoke=true;await expect(readThumbnail({...scope,sourceVersion:4})).rejects.toThrow()
    expect(reads).toBe(3)
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('binds writes to the exact durable journal, rejects replay and uncertain replacement even after gateway restart',async()=>{
  let request:ThumbnailWrite={...scope,operationId:randomUUID(),replace:false,sha256,byteLength:jpeg.length}
  let active=true,lose=false,puts=0,replaces=0
  const dispatched=new Set<string>()
  const db={async query(sql:string,params?:unknown[]){
    const expected=[request.ownerId,request.buildProjectId,request.currentVersion,thumbnailJournalId(id(request)),request.operationId,id(request),request.sha256,String(request.replace)]
    if(params&&sql.includes('FROM "ZoeStorageThumbnailWrite"')){
      if(!active||JSON.stringify(params)!==JSON.stringify(expected))return {rowCount:0}
      if(sql.includes('INSERT INTO')){if(dispatched.has(request.operationId))return {rowCount:0};dispatched.add(request.operationId)}
    }
    return {rowCount:1}
  }} as unknown as Pool
  const port={async read(){return jpeg},async putIfAbsent(){puts++;return 'created' as const},async replace(){replaces++;if(lose)throw Error('lost response')}}
  async function boot(){const api=gateway(db,keys,{async verify(){throw Error('unused')},async image(){throw Error('unused')}},undefined,undefined,thumbnailAuthority(db,port));api.server.listen(0,'127.0.0.1');await once(api.server,'listening');vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:'+(api.server.address() as AddressInfo).port);return api}
  vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  let api=await boot()
  try{
    await expect(writeThumbnail({...request,replace:true},jpeg)).rejects.toThrow()
    await expect(writeThumbnail({...request,ownerId:'foreign'},jpeg)).rejects.toThrow()
    await expect(writeThumbnail(request,Buffer.alloc(jpeg.length))).rejects.toThrow()
    expect(await writeThumbnail(request,jpeg)).toBe('created')
    await expect(writeThumbnail(request,jpeg)).rejects.toThrow()
    expect(puts).toBe(1);expect(replaces).toBe(0)
    request={...request,operationId:randomUUID(),replace:true};lose=true
    await expect(writeThumbnail(request,jpeg)).rejects.toThrow()
    await api.drain();api=await boot();lose=false
    await expect(writeThumbnail(request,jpeg)).rejects.toThrow()
    expect(replaces).toBe(1)
    request={...request,operationId:randomUUID()};active=false
    await expect(writeThumbnail(request,jpeg)).rejects.toThrow()
    expect(replaces).toBe(1)
    // A read signature cannot be replayed on the write route.
    const body=JSON.stringify(request),metadata=Buffer.from(body),prefix=Buffer.alloc(4)
    prefix.writeUInt32BE(metadata.length)
    const h={...headers('build',keys.build,body,thumbnailReadRoute),'content-type':'application/octet-stream'}
    expect((await fetch(process.env.ZOESTORAGE_INTERNAL_URL+thumbnailWriteRoute,{method:'POST',headers:h,body:Uint8Array.from(Buffer.concat([prefix,metadata,jpeg]))})).status).toBe(403)
  }finally{await api.drain();vi.unstubAllEnvs()}
})
