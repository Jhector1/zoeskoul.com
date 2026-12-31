import {once} from 'node:events'
import {createHash} from 'node:crypto'
import type {AddressInfo} from 'node:net'
import type {Pool} from 'pg'
import {it,expect,vi} from 'vitest'
import {buildMediaObjectKey} from '@zoeskoul/build-contracts'
import {headers,originalPartRoute,originalStartRoute} from '@zoeskoul/storage-client/protocol'
import {startOriginal,uploadOriginalPart} from '@zoeskoul/storage-client/client'
import {originalWrites} from './originalWrites'
import {gateway} from './http'

const keys={build:'a'.repeat(64),ai:'b'.repeat(64)}
const bytes=Buffer.from('fixture')
const hash=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex')
const v={ownerId:'owner',buildProjectId:'site',assetId:'asset_'+'b'.repeat(32),writeId:'c'.repeat(32),sha256:hash(bytes),byteLength:bytes.length}
const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
const id={key,writeId:v.writeId,byteLength:bytes.length,uploadId:'fixture-upload'}
const part={...v,uploadId:id.uploadId,partNumber:1,partBytes:bytes.length,partDigest:hash(bytes)}
const etag='"'+'d'.repeat(32)+'"'
function fixture(refuse?:'dispatch'|'ack'){
  let phase='starting',dispatched=false,created=false,enabled=true,recorded:string|null=null,begins=0,parts=0,revokeOnPart=false
  const nonces=new Set<string>()
  const exact=[v.assetId,v.ownerId,v.buildProjectId,key,v.sha256,v.byteLength,v.writeId]
  const db={async query(sql:string,params:unknown[]=[]){
    const authorized=enabled&&JSON.stringify(params.slice(0,7))===JSON.stringify(exact)
    if(sql.includes('INSERT INTO "ZoeStorageNonce"')){
      const nonce=String(params[0]);if(nonces.has(nonce))return {rowCount:0};nonces.add(nonce);return {rowCount:1}
    }
    if(sql.includes('INSERT INTO "ZoeStorageOriginalDispatch"')){
      if(!authorized||phase!=='starting'||dispatched)return {rowCount:0}
      dispatched=true;return {rowCount:1}
    }
    if(sql.includes('FROM "ZoeStorageOriginalWritePart"')){
      const ok=authorized&&phase==='uploading'&&JSON.stringify(params.slice(7,11))===JSON.stringify([id.uploadId,1,bytes.length,hash(bytes)])
      expect(params).toHaveLength(12)
      expect(params[11]).toMatch(/^[a-f0-9-]{36}$/)
      expect(sql).toMatch(/zoestorage_(dispatch|ack)/)
      return {rowCount:ok?1:0,rows:ok?[{etag:recorded,allowed:!refuse||!sql.includes('zoestorage_'+refuse)}]:[]}
    }
    if(sql.includes('FROM "ZoeStorageOriginalWrite"')){
      const ok=authorized&&phase==='starting';return {rowCount:ok?1:0,rows:ok?[{mimeType:'application/pdf'}]:[]}
    }
    return {rowCount:1}
  }} as unknown as Pool
  const port={async begin(input:{key:string;mimeType:string;writeId:string;byteLength:number}){
    expect(input).toEqual({key,mimeType:'application/pdf',writeId:v.writeId,byteLength:bytes.length});begins++;created=true;throw Error('lost response')
  },async recoverStartedUpload(){return created?id:null},async putPart(input:typeof id,n:number,data:Uint8Array){
    expect(input).toEqual(id);expect(Buffer.from(data)).toEqual(bytes);parts++;if(revokeOnPart)enabled=false
    return {partNumber:n,byteLength:data.byteLength,etag}
  }}
  return {db,port,counts:()=>[begins,parts],upload:()=>{phase='uploading'},record:()=>{recorded=etag},revoke:()=>{enabled=false},revokeDuringPart:()=>{revokeOnPart=true}}
}
async function serve(f:ReturnType<typeof fixture>){
  const api=gateway(f.db,keys,{async image(){return bytes},async verify(){return {sha256:v.sha256,byteLength:v.byteLength}}},undefined,originalWrites(f.db,f.port))
  api.server.listen(0,'127.0.0.1');await once(api.server,'listening')
  const origin='http://127.0.0.1:'+(api.server.address() as AddressInfo).port
  vi.stubEnv('ZOESTORAGE_INTERNAL_URL',origin);vi.stubEnv('ZOESTORAGE_BUILD_SECRET',keys.build);vi.stubEnv('ZOESTORAGE_AI_SECRET',keys.ai)
  return {origin,drain:api.drain}
}
it('retains a durable creation dispatch across gateway restart and never creates twice',async()=>{
  const f=fixture();let api=await serve(f)
  try{
    await expect(startOriginal({...v,ownerId:'foreign',operation:'begin'})).rejects.toThrow()
    await expect(startOriginal({...v,operation:'recover'})).rejects.toThrow()
    await expect(startOriginal({...v,operation:'begin'})).rejects.toThrow()
    expect(f.counts()).toEqual([1,0]);await api.drain();api=await serve(f)
    expect(await startOriginal({...v,operation:'begin'})).toEqual(id)
    expect(await startOriginal({...v,operation:'recover'})).toEqual(id)
    expect(f.counts()).toEqual([1,0])
    f.revoke();await expect(startOriginal({...v,operation:'recover'})).rejects.toThrow()
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('authenticates exact part bytes and claims, rejects tampered frames and replays, and honors revocation',async()=>{
  const f=fixture();f.upload();const api=await serve(f)
  try{
    await expect(uploadOriginalPart({...part,uploadId:'foreign'},bytes)).rejects.toThrow()
    await expect(uploadOriginalPart({...part,partNumber:2},bytes)).rejects.toThrow()
    await expect(uploadOriginalPart(part,Buffer.from('corrupt'))).rejects.toThrow()
    const body=JSON.stringify(part),metadata=Buffer.from(body),prefix=Buffer.alloc(4);prefix.writeUInt32BE(metadata.length)
    const post=(data:Buffer,h:Record<string,string>)=>fetch(api.origin+originalPartRoute,{method:'POST',body:Uint8Array.from(Buffer.concat([prefix,metadata,data])),headers:{...h,'content-type':'application/octet-stream'}})
    expect((await post(bytes,headers('build',keys.build,body,originalStartRoute))).status).toBe(403)
    expect((await post(Buffer.from('corrupt'),headers('build',keys.build,body,originalPartRoute))).status).toBe(403)
    expect(f.counts()).toEqual([0,0])
    const signed=headers('build',keys.build,body,originalPartRoute)
    expect((await post(bytes,signed)).status).toBe(204)
    expect((await post(bytes,signed)).status).toBe(403)
    expect(await uploadOriginalPart(part,bytes)).toEqual({partNumber:1,byteLength:bytes.length,etag})
    expect(f.counts()).toEqual([0,2]);f.revokeDuringPart()
    await expect(uploadOriginalPart(part,bytes)).rejects.toThrow();expect(f.counts()).toEqual([0,3])
  }finally{vi.unstubAllEnvs();await api.drain()}
})
it('rejects retirement before provider dispatch and lost acknowledgements after it',async()=>{
  for(const point of ['dispatch','ack'] as const){
    const f=fixture(point);f.upload()
    const api=await serve(f)
    try{
      await expect(uploadOriginalPart(part,bytes)).rejects.toThrow()
      expect(f.counts()).toEqual([0,point==='dispatch'?0:1])
    }finally{vi.unstubAllEnvs();await api.drain()}
  }
})
it('uses an existing exact recorded receipt without an R2 write',async()=>{
  const f=fixture();f.upload();f.record();const api=await serve(f)
  try{expect(await uploadOriginalPart(part,bytes)).toEqual({partNumber:1,byteLength:bytes.length,etag});expect(f.counts()).toEqual([0,0])}
  finally{vi.unstubAllEnvs();await api.drain()}
})
