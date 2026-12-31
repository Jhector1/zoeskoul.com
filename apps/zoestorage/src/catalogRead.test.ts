import {once} from 'node:events'
import {createHash} from 'node:crypto'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect,vi} from 'vitest'
import {buildMediaObjectKey,variantKey,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES} from '@zoeskoul/build-contracts'
import {catalogReadRoute,headers,routes,catalogReadIdentity,type CatalogRead} from '@zoeskoul/storage-client/protocol'
import {readCatalogObject} from '@zoeskoul/storage-client/client'
import {authority} from './authority'
import {gateway} from './http'
const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
const scope={ownerId:'owner',buildProjectId:'site'},assetId='asset_'+'a'.repeat(32)
const originalBytes=Buffer.from('verified original'),variantBytes=Buffer.from('variant')
const digest=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const original:CatalogRead={...scope,kind:'original',key:buildMediaObjectKey(scope,assetId,digest(originalBytes))}
const variant:CatalogRead={...scope,kind:'variant',key:variantKey(scope.ownerId,scope.buildProjectId,assetId,digest(originalBytes),'image-thumb-v1')+'/'+digest(variantBytes)}
const expected=(v:CatalogRead)=>{const id=catalogReadIdentity(v);return [v.kind,v.ownerId,v.buildProjectId,id.assetId,id.sourceSha256,id.profileId,v.key,id.sha256]}
it('reads only authorized ready immutable catalog objects, denies replay and revocation',async()=>{
  let reads=0,enabled=true,corrupt=false,revoke=false,dbDown=false
  const nonces=new Set<string>()
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('INSERT INTO')){const n=String(params?.[0]);if(nonces.has(n))return {rowCount:0};nonces.add(n);return {rowCount:1}}
    if(sql.includes('FROM "ZoeStorageCatalogRead"')&&params){
      if(dbDown)throw Error('database offline')
      const bytes=[original,variant].find(v=>JSON.stringify(expected(v))===JSON.stringify(params))?.kind==='original'?originalBytes:variantBytes
      const allowed=enabled&&[original,variant].some(v=>JSON.stringify(expected(v))===JSON.stringify(params))
      return {rowCount:allowed?1:0,rows:allowed?[{bytes:String(bytes.length)}]:[]}
    }
    return {rowCount:1}
  }} as unknown as Pool
  const service=authority(db,{images:{async read(){reads++;return originalBytes}},variants:{async read(){reads++;if(revoke)enabled=false;return corrupt?Buffer.from('badbyte'):variantBytes}},originals:{async committedIdentity(){return 'matching'},async readRange(){throw Error('not used')}}},keys.build)
  const api=gateway(db,keys,service);api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  const origin='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL',origin);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    expect(await readCatalogObject(original)).toEqual(originalBytes)
    expect(await readCatalogObject(variant)).toEqual(variantBytes)
    await expect(readCatalogObject({...variant,ownerId:'foreign'})).rejects.toThrow()
    await expect(readCatalogObject({...variant,kind:'original'})).rejects.toThrow()
    await expect(readCatalogObject({...original,key:original.key.slice(0,-64)+'c'.repeat(64)})).rejects.toThrow()
    expect(reads).toBe(2)
    dbDown=true
    const unavailable=await readCatalogObject(original).catch(error=>error)
    expect(unavailable.code).toBe('BUILD_MEDIA_R2_READ_FAILED');expect(unavailable.status).toBe(503)
    expect(reads).toBe(2);dbDown=false
    const body=JSON.stringify(variant),h=headers('build',keys.build,body,catalogReadRoute)
    expect((await fetch(origin+routes.build,{method:'POST',body,headers:h})).status).toBe(403)
    const good=await fetch(origin+catalogReadRoute,{method:'POST',body,headers:h})
    expect(good.status).toBe(200);expect(await good.text()).toBe('variant')
    expect((await fetch(origin+catalogReadRoute,{method:'POST',body,headers:h})).status).toBe(403)
    corrupt=true;await expect(readCatalogObject(variant)).rejects.toThrow();corrupt=false
    revoke=true;await expect(readCatalogObject(variant)).rejects.toThrow();revoke=false
    const before=reads;await expect(readCatalogObject(original)).rejects.toThrow();expect(reads).toBe(before)
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('rejects oversized or corrupt response before returning bytes',async()=>{
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:1');vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    for(const length of [variantBytes.length,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES+1]){
      vi.stubGlobal('fetch',async()=>new Response('badbyte',{headers:{'content-length':String(length),'x-storage-digest':digest(variantBytes)}}))
      await expect(readCatalogObject(variant)).rejects.toThrow()
    }
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs()}
})
