import {createHash,randomUUID} from 'node:crypto'
import type {Pool} from 'pg'
import {objectScope,retirementKey,type Retirement} from '@zoeskoul/storage-client/protocol'
import {confirmOriginalMultipartCancellation} from '@zoeskoul/storage-core/cancelOriginalMultipart'
import {verifyCompletedOriginalPurge,type CompletedOriginalPurgePort} from '@zoeskoul/storage-core/verifyCompletedOriginalPurge'
import {publicationOperationKey} from '@zoeskoul/storage-core/publicationIdentity'
import type {createCloudflareR2OriginalMultipartStore} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
type Action='begin'|'part'|'complete'|'buffered'|'publication'|'thumbnail'|'retire'
function need(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_RETIREMENT_BLOCKED')}

// Never hold a DB transaction over R2. A crash between these calls leaves
// permanent evidence. Neither clock expiry nor an empty HEAD may clear it.
export async function dispatched<T>(db:Pool,key:string,action:Action,run:()=>Promise<T>){
  const id=randomUUID()
  const result=await db.query('SELECT public.zoestorage_dispatch($1,$2,$3) AS allowed',[key,action,id])
  need(result.rows[0]?.allowed===true)
  const value=await run()
  const ack=await db.query('SELECT public.zoestorage_ack($1,$2) AS ok',[key,id])
  need(ack.rows[0]?.ok===true)
  return value
}
type Multipart=ReturnType<typeof createCloudflareR2OriginalMultipartStore>
export function fencedMultipart(db:Pool,p:Multipart):Multipart{
  return {...p,
    begin:i=>dispatched(db,i.key,'begin',()=>p.begin(i)),
    // Part dispatch is atomic with originalWrites' journal projection.
    complete:(i,parts)=>dispatched(db,i.key,'complete',()=>p.complete(i,parts))}
}
type Ports={
  multipart:Omit<CompletedOriginalPurgePort,'removeNative'>&Pick<Multipart,'abort'>
  removeNative:(key:string)=>Promise<void>
  removeThumbnail:(key:string)=>Promise<void>
  media:{stat(key:string,verify:boolean):Promise<bigint|null>}
  removeVariant:(key:string)=>Promise<void>
  publication?:{stat(key:string,verify:boolean):Promise<bigint|null>;remove(key:string):Promise<void>}
}
export function retirementAuthority(db:Pool,p:Ports){
  return {
    async ready(){
      await db.query('SELECT 1 FROM "ZoeStorageOriginalRetirement","ZoeStorageStaleIntent","ZoeStorageThumbnailRetirement","ZoeStorageOrphanRetirement" LIMIT 0')
      return (await db.query(`SELECT 1 WHERE NOT has_table_privilege('"ZoeStorageOrphanReview"','INSERT,UPDATE,DELETE')
      AND NOT has_table_privilege('"ZoeStorageMutation"','INSERT,UPDATE,DELETE')`)).rowCount===1
    },
    async retire(v:Retirement,signal:AbortSignal){
      const key=retirementKey(v)
      const {ownerId,buildProjectId}=v
      const params=[ownerId,buildProjectId,key]
      const scope='"ownerId"=$1 AND "buildProjectId"=$2 AND "objectKey"=$3'
      const check=async()=>{
        signal.throwIfAborted()
        const result=v.action==='thumbnail'?await db.query(`SELECT 1 FROM "ZoeStorageThumbnailRetirement"
          WHERE "ownerId"=$1 AND "buildProjectId"=$2 AND "operationId"=$3 AND cursor::int>=1
          AND $4::int BETWEEN cursor::int AND least("currentVersion",cursor::int+7)`,
          [ownerId,buildProjectId,v.operationId,v.sourceVersion]):
          v.action==='stale'?await db.query(`SELECT "byteLength" FROM "ZoeStorageStaleIntent" WHERE ${scope}`,params):
          v.action==='orphan'?await db.query(`SELECT "byteLength" FROM "ZoeStorageOrphanRetirement" WHERE ${scope} AND id=$4 AND "operationKey"=$5`,
            [...params,v.reviewId,key.startsWith('published-artifacts/')?publicationOperationKey(key):
              'media-variant:'+createHash('sha256').update(key.slice(0,-65)).digest('hex')]):
          await db.query(`SELECT 1 FROM "ZoeStorageOriginalRetirement" WHERE ${scope} AND "writeId"=$4 AND "uploadId"=$5 AND "byteLength"=$6 AND phase=$7 AND id=$8`,
            [...params,v.writeId,v.uploadId,v.byteLength,v.action==='cancel'?'canceling':'ready',v.assetId])
        need(result.rowCount===1)
        signal.throwIfAborted()
        return result.rows[0].byteLength
      }
      const size=await check()
      const current=async()=>need(await check()===size)
      await dispatched(db,key,'retire',async()=>{
        await current()
        if(v.action==='thumbnail')await p.removeThumbnail(key)
        else if(v.action==='stale'||v.action==='orphan'){
          const published=key.startsWith('published-artifacts/')
          const meter=published?p.publication:p.media
          need(meter)
          const n=await meter.stat(key,true)
          if(n!==null){
            need(n===BigInt(size))
            await current()
            if(v.action==='stale'){objectScope(key,'original');await p.removeNative(key)}
            else if(published){need(p.publication);await p.publication.remove(key)}
            else await p.removeVariant(key)
          }
          need(await meter.stat(key,false)===null)
        }else{
          const ports={...p.multipart,removeNative:async(k:string)=>{need(k===key);await current();await p.removeNative(key)}}
          const id={key,byteLength:v.byteLength,writeId:v.writeId,uploadId:v.uploadId}
          if(v.action==='cancel')await confirmOriginalMultipartCancellation({...id,phase:'canceling'},ports,current)
          else await verifyCompletedOriginalPurge(id,ports,current)
        }
        await current()
      })
    }
  }
}
