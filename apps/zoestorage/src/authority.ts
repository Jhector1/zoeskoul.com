import {createHash} from 'node:crypto'
import type {Pool} from 'pg'
import {buildMediaObjectKey} from '@zoeskoul/build-contracts'
import {assertBuildMediaImageSignature,type BuildMediaPrivateObjectStore} from '@zoeskoul/storage-core/projectMediaStorage'
import type {createCloudflareR2OriginalMultipartStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {verifyOriginalMultipartObject} from '@zoeskoul/storage-core/verifyOriginalMultipartObject'
import {checkGrant,validInspection,type Grant,type Verification,type InspectionRequest} from '@zoeskoul/storage-client/protocol'

type Ports={images:Pick<BuildMediaPrivateObjectStore,'read'>,
  originals:Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,'committedIdentity'|'readRange'>}
function requireAccess(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_REFUSED')}
export function authority(db:Pool,ports:Ports,buildKey:string){
  return {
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
    async inspect(v:InspectionRequest,signal:AbortSignal){
      requireAccess(validInspection(v))
      const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
      const check=async()=>{
        signal.throwIfAborted()
        const row=await db.query(`SELECT 1 FROM "ZoeStorageOriginalInspection"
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
