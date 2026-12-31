import {createHash} from 'node:crypto'
import type {Pool} from 'pg'
import {thumbnailKey,thumbnailJournalId,assertProjectThumbnailJpeg} from '@zoeskoul/storage-core/projectThumbnailIdentity'
import {thumbnailBytesMax,validThumbnailRead,validThumbnailWrite,type ThumbnailRead,type ThumbnailWrite} from '@zoeskoul/storage-client/protocol'
import type {BuildThumbnailObjectStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
function need(v:unknown):asserts v{if(!v)throw Error('STORAGE_THUMBNAIL_REFUSED')}
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
const key=(v:ThumbnailRead)=>thumbnailKey({userId:v.ownerId,buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion})
export function thumbnailAuthority(db:Pool,store:BuildThumbnailObjectStore){
  return {
    async ready(){
      await db.query('SELECT 1 FROM "ZoeStorageThumbnailScope","ZoeStorageThumbnailWrite" LIMIT 0')
      const r=await db.query(`SELECT 1 WHERE has_table_privilege('"ZoeStorageThumbnailDispatch"','INSERT')
        AND NOT has_table_privilege('"ZoeStorageThumbnailDispatch"','UPDATE,DELETE,TRUNCATE')
        AND NOT has_table_privilege('"BuildRun"','SELECT,UPDATE,DELETE,INSERT')`)
      return r.rowCount===1
    },
    async read(v:ThumbnailRead,signal:AbortSignal){
      need(validThumbnailRead(v))
      const check=async()=>{
        signal.throwIfAborted()
        const r=await db.query('SELECT 1 FROM "ZoeStorageThumbnailScope" WHERE "ownerId"=$1 AND "buildProjectId"=$2 AND "currentVersion"=$3',[v.ownerId,v.buildProjectId,v.currentVersion])
        need(r.rowCount===1);signal.throwIfAborted()
      }
      await check()
      const bytes=await store.read(key(v))
      need(bytes===null||bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=thumbnailBytesMax)
      await check()
      // The product retains its existing invalid-cache / historical fallback logic.
      return bytes===null?null:{bytes,sha256:digest(bytes)}
    },
    async write(v:ThumbnailWrite,bytes:Uint8Array,signal:AbortSignal){
      need(validThumbnailWrite(v)&&bytes.length===v.byteLength&&digest(bytes)===v.sha256)
      assertProjectThumbnailJpeg(bytes)
      const objectKey=key(v)
      const predicate='"ownerId"=$1 AND "buildProjectId"=$2 AND "currentVersion"=$3 AND "journalId"=$4 AND "operationId"=$5 AND "objectKey"=$6 AND sha256=$7 AND "replace"=$8'
      const params=[v.ownerId,v.buildProjectId,v.currentVersion,thumbnailJournalId(objectKey),v.operationId,objectKey,v.sha256,String(v.replace)]
      const check=async()=>{
        signal.throwIfAborted()
        const r=await db.query(`SELECT 1 FROM "ZoeStorageThumbnailWrite" WHERE ${predicate}`,params)
        need(r.rowCount===1);signal.throwIfAborted()
      }
      await check()
      const claim=await db.query(`INSERT INTO "ZoeStorageThumbnailDispatch" ("operationId")
        SELECT "operationId"::uuid FROM "ZoeStorageThumbnailWrite" WHERE ${predicate} ON CONFLICT DO NOTHING`,params)
      need(claim.rowCount===1)
      await check()
      const upload={key:objectKey,bytes,mimeType:'image/jpeg',sha256:v.sha256}
      let result:'created'|'already-exists'
      if(v.replace){await store.replace(upload);result='created'}else result=await store.putIfAbsent(upload)
      need(result==='created'||result==='already-exists')
      await check()
      return {result,sha256:v.sha256}
    }
  }
}
