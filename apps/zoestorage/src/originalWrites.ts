import {createHash,randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {buildMediaObjectKey} from '@zoeskoul/build-contracts'
import {planR2Multipart,r2MultipartPartBytes,type createCloudflareR2OriginalMultipartStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {validOriginalStart,validOriginalPart,type OriginalStart,type OriginalPart} from '@zoeskoul/storage-client/protocol'

type Port=Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,'begin'|'recoverStartedUpload'|'putPart'>
function requireAccess(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_ORIGINAL_WRITE_REFUSED')}
function identity(v:OriginalStart|OriginalPart){
  const key=buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
  return {key,writeId:v.writeId,byteLength:v.byteLength}
}
const predicate='id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "objectKey"=$4 AND sha256=$5 AND "byteLength"=$6 AND "writeId"=$7'
export function originalWrites(db:Pool,port:Port){
  return {
    async ready(){
      await db.query('SELECT 1 FROM "ZoeStorageOriginalWrite","ZoeStorageOriginalWritePart" LIMIT 0')
      const r=await db.query(`SELECT 1 WHERE has_table_privilege('"ZoeStorageOriginalDispatch"','INSERT')
        AND NOT has_table_privilege('"ZoeStorageOriginalDispatch"','UPDATE,DELETE,TRUNCATE')
        AND NOT has_table_privilege('"BuildMediaMultipartUpload"','UPDATE,DELETE,INSERT')
        AND NOT has_table_privilege('"BuildMediaMultipartPart"','UPDATE,DELETE,INSERT')`)
      return r.rowCount===1
    },
    async start(v:OriginalStart,signal:AbortSignal){
      requireAccess(validOriginalStart(v))
      const id=identity(v),params=[v.assetId,v.ownerId,v.buildProjectId,id.key,v.sha256,v.byteLength,v.writeId]
      const load=async()=>{
        signal.throwIfAborted()
        const r=await db.query<{mimeType:string}>(`SELECT "mimeType" FROM "ZoeStorageOriginalWrite" WHERE ${predicate} AND phase='starting'`,params)
        requireAccess(r.rowCount===1)
        signal.throwIfAborted()
        return r.rows[0]!.mimeType
      }
      const mimeType=await load()
      // Commit dispatch evidence before R2. Even a restart or fresh nonce
      // cannot repeat a creation. Recovery never treats a missing list as proof.
      let dispatch=false
      if(v.operation==='begin'){
        const claim=await db.query(`INSERT INTO "ZoeStorageOriginalDispatch" ("writeId")
          SELECT "writeId" FROM "ZoeStorageOriginalWrite" WHERE ${predicate} AND phase='starting'
          ON CONFLICT DO NOTHING`,params)
        dispatch=claim.rowCount===1
      }
      requireAccess(await load()===mimeType)
      const result=dispatch?await port.begin({...id,mimeType}):await port.recoverStartedUpload(id)
      requireAccess(result&&result.key===id.key&&result.writeId===id.writeId&&result.byteLength===id.byteLength&&
        /^[\x21-\x7e]{1,2048}$/.test(result.uploadId))
      requireAccess(await load()===mimeType)
      return {uploadId:result.uploadId,sha256:v.sha256}
    },
    async part(v:OriginalPart,bytes:Uint8Array,signal:AbortSignal){
      requireAccess(validOriginalPart(v)&&bytes.byteLength===v.partBytes&&
        createHash('sha256').update(bytes).digest('hex')===v.partDigest)
      requireAccess(r2MultipartPartBytes(planR2Multipart(v.byteLength),v.partNumber)===v.partBytes)
      const id={...identity(v),uploadId:v.uploadId}
      const params=[v.assetId,v.ownerId,v.buildProjectId,id.key,v.sha256,v.byteLength,v.writeId,v.uploadId,v.partNumber,v.partBytes,v.partDigest]
      // Piggyback the fence on the two mandatory journal reads. Each
      // autocommit statement finishes before or after provider I/O. Never
      // dispatch for a missing row, a retired key or an existing receipt.
      const ticket=randomUUID()
      const load=async(acknowledge:boolean)=>{
        if(!acknowledge)signal.throwIfAborted()
        const evidence=acknowledge?'public.zoestorage_ack($4,$12)':
          "CASE WHEN etag IS NULL THEN public.zoestorage_dispatch($4,'part',$12) ELSE true END"
        const r=await db.query<{etag:string|null;allowed:boolean}>(`SELECT etag, ${evidence} AS allowed
          FROM "ZoeStorageOriginalWritePart" WHERE ${predicate}
          AND "uploadId"=$8 AND "partNumber"=$9 AND "partBytes"=$10 AND "partDigest"=$11`,[...params,ticket])
        requireAccess(r.rowCount===1&&r.rows[0]?.allowed===true)
        signal.throwIfAborted()
        return r.rows[0]!.etag
      }
      const old=await load(false)
      if(old!==null){requireAccess(/^"[0-9a-f]{32}"$/.test(old));return {etag:old,sha256:v.partDigest}}
      const receipt=await port.putPart(id,v.partNumber,bytes)
      requireAccess(receipt.partNumber===v.partNumber&&receipt.byteLength===v.partBytes&&/^"[0-9a-f]{32}"$/.test(receipt.etag))
      const current=await load(true)
      requireAccess(current===null||current===receipt.etag)
      return {etag:receipt.etag,sha256:v.partDigest}
    }
  }
}
