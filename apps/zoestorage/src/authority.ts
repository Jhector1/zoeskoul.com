import {createHash} from 'node:crypto'
import {BuildMediaR2Error} from '@zoeskoul/storage-core/r2Errors'
import type {Pool} from 'pg'
import {buildMediaObjectKey} from '@zoeskoul/build-contracts'
import {assertBuildMediaImageSignature,type BuildMediaPrivateObjectStore} from '@zoeskoul/storage-core/projectMediaStorage'
import type {createCloudflareR2OriginalMultipartStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {planR2Multipart,r2MultipartPartBytes,type R2MultipartPart} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {verifyOriginalMultipartObject,reconcileOriginalMultipartCommit} from '@zoeskoul/storage-core/verifyOriginalMultipartObject'
import {checkGrant,validInspection,catalogReadIdentity,catalogReadLimit,type CatalogRead,type Grant,type Verification,type InspectionRequest,type OriginalInspection} from '@zoeskoul/storage-client/protocol'

type Ports={images:Pick<BuildMediaPrivateObjectStore,'read'>,variants?:Pick<BuildMediaPrivateObjectStore,'read'>,
  originals:Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,'committedIdentity'|'readRange'>&Partial<Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,'complete'>>}
function requireAccess(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_REFUSED')}
export class CatalogReadUnavailable extends Error {}
export function authority(db:Pool,ports:Ports,buildKey:string){
  return {
    async catalogRead(v:CatalogRead,signal:AbortSignal){
      const id=catalogReadIdentity(v)
      const store=v.kind==='variant'?ports.variants:ports.images
      requireAccess(store)
      const check=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT "byteLength"::text AS bytes FROM "ZoeStorageCatalogRead"
          WHERE kind=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "assetId"=$4
          AND "sourceSha256"=$5 AND "profileId"=$6 AND "objectKey"=$7 AND sha256=$8`,
          [v.kind,v.ownerId,v.buildProjectId,id.assetId,id.sourceSha256,id.profileId,v.key,id.sha256]).catch(()=>{throw new CatalogReadUnavailable()})
        requireAccess(row.rowCount===1)
        const length=Number(row.rows[0].bytes)
        requireAccess(Number.isSafeInteger(length)&&length>0&&length<=catalogReadLimit(v.kind))
        signal.throwIfAborted()
        return length
      }
      const length=await check()
      const bytes=await store.read(v.key).catch(error=>{
        if(error instanceof BuildMediaR2Error&&(error.code==='BUILD_MEDIA_R2_NETWORK_UNAVAILABLE'||
           error.code==='BUILD_MEDIA_R2_READ_FAILED'&&error.status!==null&&[408,429,500,502,503,504].includes(error.status)))throw new CatalogReadUnavailable()
        throw error
      })
      requireAccess(bytes instanceof Uint8Array&&bytes.length===length&&createHash('sha256').update(bytes).digest('hex')===id.sha256)
      requireAccess(await check()===length)
      return {bytes,sha256:id.sha256}
    },
    async image(grant:Grant,signal?:AbortSignal){
      const i=grant.image
      const key=buildMediaObjectKey({ownerId:i.ownerId,buildProjectId:i.buildProjectId},i.assetId,i.sha256)
      const check=async()=>{
        signal?.throwIfAborted()
        requireAccess(checkGrant(grant,buildKey))
        const result=await db.query(`SELECT 1 FROM "ZoeStorageImage" a
          JOIN "ZoeAiFundedMedia" j USING ("ownerId","buildProjectId")
          WHERE a.id=$1 AND a."ownerId"=$2 AND a."buildProjectId"=$3 AND a."objectKey"=$4
          AND a.sha256=$5 AND a."byteLength"=$6 AND a."mimeType"=$7 AND j.id=$8
          AND j.state='dispatching' AND j."providerJobId" IS NULL
          AND j."createdAt">clock_timestamp() AT TIME ZONE 'UTC'-interval '5 minutes'`,
          [i.assetId,i.ownerId,i.buildProjectId,key,i.sha256,i.byteLength,i.mimeType,i.jobId])
        requireAccess(result.rowCount===1)
      }
      await check()
      const bytes=await ports.images.read(key)
      requireAccess(bytes?.length===i.byteLength&&createHash('sha256').update(bytes).digest('hex')===i.sha256)
      assertBuildMediaImageSignature(bytes,i.mimeType)
      await check()
      return bytes
    },
    async inspect(v:InspectionRequest,signal:AbortSignal,purpose:'inspection'|'delivery'='inspection'){
      requireAccess(validInspection(v))
      const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
      const check=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT 1 FROM ${purpose==='delivery'?'"ZoeStorageOriginalDelivery"':'"ZoeStorageOriginalInspection"'}
          WHERE id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "objectKey"=$4
          AND sha256=$5 AND "byteLength"=$6 AND "writeId"=$7 AND "uploadId"=$8`,
          [v.assetId,v.ownerId,v.buildProjectId,key,v.sha256,v.byteLength,v.writeId,v.uploadId])
        requireAccess(row.rowCount===1)
        signal.throwIfAborted()
      }
      const id={key,byteLength:v.byteLength,writeId:v.writeId,uploadId:v.uploadId}
      await check()
      if(v.operation==='identity'){
        requireAccess(await ports.originals.committedIdentity(id)==='matching')
        await check()
        return {sha256:v.sha256,bytes:null,range:null,rangeDigest:null}
      }
      const bytes=await ports.originals.readRange({...id,start:v.start,end:v.end})
      requireAccess(bytes instanceof Uint8Array&&bytes.byteLength===v.end-v.start+1)
      const rangeDigest=createHash('sha256').update(bytes).digest('hex')
      await check()
      return {sha256:v.sha256,bytes,range:`${v.start}-${v.end}`,rangeDigest}
    },
    async complete(v:OriginalInspection,signal:AbortSignal){
      requireAccess(validInspection({...v,operation:'identity'})&&ports.originals.complete)
      const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
      const id={key,writeId:v.writeId,uploadId:v.uploadId,byteLength:v.byteLength}
      const plan=planR2Multipart(v.byteLength)
      const params=[v.assetId,v.ownerId,v.buildProjectId,key,v.sha256,v.byteLength,v.writeId,v.uploadId]
      const predicate='id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "objectKey"=$4 AND sha256=$5 AND "byteLength"=$6 AND "writeId"=$7 AND "uploadId"=$8'
      const load=async()=>{
        signal.throwIfAborted()
        const result=await db.query(`SELECT "partNumber","partBytes",etag FROM "ZoeStorageCompletionPart"
          WHERE ${predicate} ORDER BY "partNumber" LIMIT $9`,[...params,plan.partCount+1])
        requireAccess(result.rows.length===plan.partCount)
        const parts:R2MultipartPart[]=result.rows.map((row,i)=>{
          requireAccess(row.partNumber===i+1&&row.partBytes===r2MultipartPartBytes(plan,i+1)&&typeof row.etag==='string'&&/^"[0-9a-f]{32}"$/.test(row.etag))
          return {partNumber:row.partNumber,byteLength:row.partBytes,etag:row.etag}
        })
        signal.throwIfAborted()
        return parts
      }
      const parts=await load(),snapshot=JSON.stringify(parts)
      const check=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT 1 FROM "ZoeStorageCompletionPart" WHERE ${predicate} AND "partNumber"=1 LIMIT 1`,params)
        requireAccess(row.rowCount===1)
        signal.throwIfAborted()
      }
      const store={...ports.originals,complete:ports.originals.complete}
      await reconcileOriginalMultipartCommit(store,id,parts,check)
      const verified=await verifyOriginalMultipartObject(store,id,check)
      requireAccess(JSON.stringify(await load())===snapshot)
      return verified
    },
    async verify(v:Verification,signal:AbortSignal){
      const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
      requireAccess(Number.isSafeInteger(v.byteLength)&&v.byteLength>0&&/^[0-9a-f]{32}$/.test(v.writeId))
      const current=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT "uploadId" FROM "ZoeStorageMultipart"
          WHERE id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "objectKey"=$4
          AND sha256=$5 AND "byteLength"=$6 AND "writeId"=$7`,
          [v.assetId,v.ownerId,v.buildProjectId,key,v.sha256,v.byteLength,v.writeId])
        requireAccess(row.rowCount===1)
        return row.rows[0].uploadId as string
      }
      const uploadId=await current()
      return verifyOriginalMultipartObject(ports.originals,{key,uploadId,writeId:v.writeId,byteLength:v.byteLength},
        async()=>requireAccess(await current()===uploadId))
    }
  }
}
