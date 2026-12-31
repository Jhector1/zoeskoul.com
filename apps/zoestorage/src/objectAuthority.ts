import {dispatched} from './retirementAuthority'
import {createHash} from 'node:crypto'
import type {Pool} from 'pg'
import {buildMediaOptimizationProfile,ZOEBUILD_PROJECT_LIMITS} from '@zoeskoul/build-contracts'
import {bufferedIdentity,catalogReadIdentity,objectScope,type BufferedWrite,type CatalogRead,type Measurement} from '@zoeskoul/storage-client/protocol'
import {publicationIdentity,verifiedPublicationChunks} from '@zoeskoul/storage-core/publicationIdentity'
import type {BuildMediaPrivateObjectStore} from '@zoeskoul/storage-core/projectMediaStorage'
type Meter={stat:(key:string,verify:boolean)=>Promise<bigint|null>}
type Ports={original:BuildMediaPrivateObjectStore;variant:BuildMediaPrivateObjectStore;media:Meter;publication?:Meter;
  chunks:{readChunks:(key:string,signal?:AbortSignal)=>AsyncIterable<Uint8Array>}}
function need(v:unknown):asserts v{if(!v)throw Error('STORAGE_OBJECT_REFUSED')}
const scope='"ownerId"=$1 AND "buildProjectId"=$2 AND "objectKey"=$3'
export function objectAuthority(db:Pool,ports:Ports){
  async function length(v:CatalogRead,signal:AbortSignal){
    const {sha256}=catalogReadIdentity(v)
    signal.throwIfAborted()
    const rows=await db.query(`SELECT "byteLength" FROM "ZoeStorageBuffered" WHERE ${scope} AND sha256=$4
      UNION SELECT "byteLength" FROM "ZoeStorageCatalogRead" WHERE ${scope} AND sha256=$4
      UNION SELECT "byteLength" FROM "ZoeStorageRetained" WHERE ${scope} AND sha256=$4
      UNION SELECT d."byteLength" FROM "ZoeStorageBufferedDispatch" d JOIN "ZoeStorageDerivative" t USING(identity)
        WHERE t."ownerId"=$1 AND t."buildProjectId"=$2 AND d."objectKey"=$3 AND d."byteLength"<=t.maximum
        AND d."objectKey"=t.identity||'/'||$4`,[v.ownerId,v.buildProjectId,v.key,sha256])
    const size=Number(rows.rows[0]?.byteLength)
    need(rows.rowCount===1&&Number.isSafeInteger(size)&&size>0&&size<=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)
    signal.throwIfAborted()
    return size
  }
  async function stream(v:CatalogRead,signal:AbortSignal,retainedOnly=false){
    const {sha256}=catalogReadIdentity(v)
    const admitted=async()=>{
      if(!retainedOnly)return length(v,signal)
      signal.throwIfAborted()
      const result=await db.query('SELECT DISTINCT "byteLength" FROM "ZoeStorageRetained" WHERE '+scope+' AND sha256=$4',[v.ownerId,v.buildProjectId,v.key,sha256])
      const size=Number(result.rows[0]?.byteLength)
      need(result.rowCount===1&&Number.isSafeInteger(size)&&size>0&&size<=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)
      return size
    }
    const size=await admitted()
    const finish=async()=>need(await admitted()===size)
    return {size,sha256,bytes:verifiedPublicationChunks(ports.chunks.readChunks(v.key,signal),sha256,size,signal,finish)}
  }
  return {
    async ready(){
      await db.query('SELECT 1 FROM "ZoeStorageBuffered","ZoeStorageDerivative","ZoeStorageRetained","ZoeStorageMediaMeasurement","ZoeStorageReleaseMeasurement" LIMIT 0')
      const access=await db.query(`SELECT 1 WHERE has_function_privilege('public.zoestorage_dispatch(text,text,uuid)','EXECUTE')
        AND has_function_privilege('public.zoestorage_ack(text,uuid)','EXECUTE')
        AND has_column_privilege('"ZoeStorageBufferedDispatch"','confirmed','UPDATE')
        AND has_column_privilege('"ZoeStorageBufferedDispatch"','identity','INSERT')
        AND NOT has_table_privilege('"ZoeStorageBufferedDispatch"','DELETE,TRUNCATE,UPDATE')
        AND NOT has_table_privilege('"BuildManagedBinaryRevision"','SELECT,UPDATE,DELETE')`)
      return access.rowCount===1
    },
    stream,
    async read(v:CatalogRead,signal:AbortSignal){
      const {sha256}=catalogReadIdentity(v),size=await length(v,signal)
      const bytes=await ports[v.kind].read(v.key)
      need(bytes?.length===size&&createHash('sha256').update(bytes).digest('hex')===sha256)
      need(await length(v,signal)===size)
      return {sha256,bytes}
    },
    async put(v:BufferedWrite,receive:()=>Promise<Buffer>,signal:AbortSignal){
      const {sha256,profileId}=bufferedIdentity(v)
      const {key,byteLength,mimeType,ownerId,buildProjectId,kind}=v
      const identity=kind==='original'?key:key.slice(0,-65)
      const check=async()=>{
        signal.throwIfAborted()
        const row=kind==='original'?await db.query(`SELECT 1 FROM "ZoeStorageBuffered" WHERE ${scope} AND sha256=$4 AND "byteLength"=$5 AND "mimeType"=$6`,
          [ownerId,buildProjectId,key,sha256,byteLength,mimeType]):
          await db.query(`SELECT 1 FROM "ZoeStorageDerivative" WHERE "ownerId"=$1 AND "buildProjectId"=$2 AND identity=$3 AND kind=$4 AND maximum>=$5`,
            [ownerId,buildProjectId,identity,buildMediaOptimizationProfile(profileId).sourceKind,byteLength])
        need(row.rowCount===1)
        signal.throwIfAborted()
      }
      await check()
      const bytes=await receive()
      need(bytes.length===byteLength&&createHash('sha256').update(bytes).digest('hex')===sha256)
      await check()
      const claim=await db.query(`INSERT INTO "ZoeStorageBufferedDispatch" (identity,"objectKey","byteLength")
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,[identity,key,byteLength])
      await check()
      if(!claim.rowCount){
        // Never issue a second PUT on a lost response. Only exact readback
        // can resume the caller, and unresolved dispatch evidence survives.
        const old=await db.query('SELECT 1 FROM "ZoeStorageBufferedDispatch" WHERE identity=$1 AND "objectKey"=$2 AND "byteLength"=$3',[identity,key,byteLength])
        need(old.rowCount===1)
        const prior=await ports[kind].read(key)
        need(prior?.length===byteLength&&createHash('sha256').update(prior).digest('hex')===sha256)
        await check()
        return {result:'already-exists',sha256}
      }
      const result=await dispatched(db,key,'buffered',()=>ports[kind].putIfAbsent({key,bytes,sha256,mimeType}))
      need(result==='created'||result==='already-exists')
      const ack=await db.query('UPDATE "ZoeStorageBufferedDispatch" SET confirmed=now() WHERE identity=$1 AND "objectKey"=$2 AND confirmed IS NULL',[identity,key])
      need(ack.rowCount===1)
      await check()
      return {result,sha256}
    },
    async stat(v:Measurement,signal:AbortSignal){
      need(typeof v.verifyDigest==='boolean'&&typeof v.key==='string'&&Object.keys(v).sort().join()==='key,ownerId,verifyDigest')
      const release=v.key.startsWith('published-artifacts/')
      const id=release?publicationIdentity(v.key):objectScope(v.key)
      need(v.ownerId===id.ownerId)
      const meter=release?ports.publication:ports.media
      need(meter)
      const view=release?'"ZoeStorageReleaseMeasurement"':'"ZoeStorageMediaMeasurement"'
      const check=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT 1 FROM ${view} WHERE ${scope} LIMIT 1`,[v.ownerId,id.buildProjectId,v.key])
        need(row.rowCount===1)
        signal.throwIfAborted()
      }
      await check()
      const n=await meter.stat(v.key,release||v.verifyDigest)
      await check()
      need(n===null||n>0n)
      return n
    }
  }
}
