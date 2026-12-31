import {once} from 'node:events'
import {createHash} from 'node:crypto'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect,vi} from 'vitest'
import {buildMediaObjectKey,PRIVATE_ORIGINAL_RANGE_BYTES} from '@zoeskoul/build-contracts'
import {headers,inspectionRoute,deliveryRoute,routes} from '@zoeskoul/storage-client/protocol'
import {remoteOriginalInspection,remoteOriginalDelivery,completeOriginal} from '@zoeskoul/storage-client/client'
import {authority} from './authority'
import {gateway} from './http'

const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
const bytes=Buffer.from('fixture')
const input={ownerId:'owner',buildProjectId:'site',assetId:'asset_'+'b'.repeat(32),writeId:'c'.repeat(32),
  sha256:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length,uploadId:'fixture'}
const key=buildMediaObjectKey({ownerId:input.ownerId,buildProjectId:input.buildProjectId},input.assetId,input.sha256)
const identity={key,writeId:input.writeId,uploadId:input.uploadId,byteLength:input.byteLength}

it('delegates bounded exact inspection reads, rejects cross-route proofs, replay and revoked authority',async()=>{
  const nonces=new Set<string>()
  let enabled=true,reads=0,revokeOnRead=false
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('INSERT INTO')){
      const nonce=String(params?.[0]);if(nonces.has(nonce))return {rowCount:0}
      nonces.add(nonce);return {rowCount:1}
    }
    if(sql.includes('FROM "ZoeStorageOriginalInspection"')&&params){
      return {rowCount:enabled&&JSON.stringify(params)===JSON.stringify([input.assetId,input.ownerId,input.buildProjectId,key,input.sha256,input.byteLength,input.writeId,input.uploadId])?1:0}
    }
    return {rowCount:1}
  }} as unknown as Pool
  const service=authority(db,{images:{async read(){return bytes}},originals:{
    async committedIdentity(){return 'matching'},
    async readRange({start,end}){reads++;if(revokeOnRead)enabled=false;return bytes.subarray(start,end+1)}
  }},keys.build)
  const api=gateway(db,keys,service)
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  const origin='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL',origin);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    const remote=remoteOriginalInspection(input)
    expect(await remote.committedIdentity(identity)).toBe('matching')
    expect(await remote.readRange({...identity,start:1,end:3})).toEqual(Buffer.from('ixt'))
    await expect(remote.readRange({...identity,start:0,end:PRIVATE_ORIGINAL_RANGE_BYTES})).rejects.toThrow()
    await expect(remoteOriginalInspection({...input,uploadId:'foreign'}).readRange({...identity,start:0,end:1})).rejects.toThrow()
    expect(reads).toBe(1)
    const body=JSON.stringify({...input,operation:'identity'})
    const post=(path:string,h:Record<string,string>)=>fetch(origin+path,{method:'POST',body,headers:h})
    const signed=headers('build',keys.build,body,inspectionRoute)
    expect((await post(routes.build,signed)).status).toBe(403)
    expect((await post(inspectionRoute,signed)).status).toBe(204)
    expect((await post(inspectionRoute,signed)).status).toBe(403)
    revokeOnRead=true
    await expect(remote.readRange({...identity,start:0,end:2})).rejects.toThrow()
    expect(reads).toBe(2)
    await expect(remote.committedIdentity(identity)).rejects.toThrow()
  }finally{vi.unstubAllEnvs();await api.drain()}
})

it('rejects wrong range digest and a mismatched response range without returning bytes',async()=>{
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:1');vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    const remote=remoteOriginalInspection(input)
    for(const [range,hash] of [['0-1','0'.repeat(64)],['1-2',createHash('sha256').update('fi').digest('hex')]]){
      vi.stubGlobal('fetch',async()=>new Response('fi',{headers:{'content-length':'2','x-storage-digest':input.sha256,'x-storage-range':range,'x-storage-range-digest':hash!}}))
      await expect(remote.readRange({...identity,start:0,end:1})).rejects.toThrow()
    }
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs()}
})

it('completes only recorded receipts, recovers a lost response, and verifies before success',async()=>{
  let committed=false,enabled=true,corrupt=false,calls=0,receipt='"'+'d'.repeat(32)+'"'
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('FROM "ZoeStorageCompletionPart"')){
      const valid=enabled&&params?.[0]===input.assetId&&params?.[1]===input.ownerId&&params?.[7]===input.uploadId
      if(sql.includes('ORDER BY'))return {rows:valid?[{partNumber:1,partBytes:bytes.length,etag:receipt}]:[]}
      return {rowCount:valid?1:0}
    }
    return {rowCount:1}
  }} as unknown as Pool
  const service=authority(db,{images:{async read(){return bytes}},originals:{
    async committedIdentity(){return committed?'matching':'absent'},
    async complete(id,parts){calls++;expect(id).toEqual(identity);expect(parts).toEqual([{partNumber:1,byteLength:bytes.length,etag:receipt}]);committed=true;throw Error('lost response')},
    async readRange({start,end}){return (corrupt?Buffer.from('corrupt'):bytes).subarray(start,end+1)}
  }},keys.build)
  const api=gateway(db,keys,service)
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL','http://127.0.0.1:'+(api.server.address() as AddressInfo).port)
  vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    await expect(completeOriginal({...input,uploadId:'foreign'})).rejects.toThrow()
    receipt='invalid';await expect(completeOriginal(input)).rejects.toThrow();expect(calls).toBe(0)
    receipt='"'+'d'.repeat(32)+'"'
    await completeOriginal(input);await completeOriginal(input);expect(calls).toBe(1)
    corrupt=true;await expect(completeOriginal(input)).rejects.toThrow();expect(calls).toBe(1)
    corrupt=false;enabled=false;await expect(completeOriginal(input)).rejects.toThrow();expect(calls).toBe(1)
  }finally{vi.unstubAllEnvs();await api.drain()}
})


it('uses distinct ready delivery authority, rejects cross-route proofs and rechecks after bytes are read',async()=>{
  let ready=true,revoke=false,reads=0
  const db={async query(sql:string,params?:unknown[]){
    if(sql.includes('FROM "ZoeStorageOriginalDelivery"')&&params)return {rowCount:ready&&params[0]===input.assetId&&params[1]===input.ownerId&&params[7]===input.uploadId?1:0}
    if(sql.includes('FROM "ZoeStorageOriginalInspection"')&&params)return {rowCount:0}
    return {rowCount:1}
  }} as unknown as Pool
  const service=authority(db,{images:{async read(){return bytes}},originals:{
    async committedIdentity(){return 'matching'},
    async readRange({start,end}){reads++;if(revoke)ready=false;return bytes.subarray(start,end+1)}
  }},keys.build)
  const api=gateway(db,keys,service)
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  const origin='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL',origin);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  try{
    const delivery=remoteOriginalDelivery(input),range={...identity,start:1,end:3}
    expect(await delivery.committedIdentity(identity)).toBe('matching')
    expect(await delivery.readRange(range)).toEqual(Buffer.from('ixt'))
    await expect(remoteOriginalInspection(input).readRange(range)).rejects.toThrow()
    await expect(remoteOriginalDelivery({...input,uploadId:'foreign'}).readRange(range)).rejects.toThrow()
    const body=JSON.stringify({...input,operation:'identity'})
    expect((await fetch(origin+deliveryRoute,{method:'POST',body,headers:headers('build',keys.build,body,inspectionRoute)})).status).toBe(403)
    expect(reads).toBe(1)
    revoke=true
    await expect(delivery.readRange(range)).rejects.toThrow()
    expect(reads).toBe(2)
    await expect(delivery.committedIdentity(identity)).rejects.toThrow()
  }finally{vi.unstubAllEnvs();await api.drain()}
})
