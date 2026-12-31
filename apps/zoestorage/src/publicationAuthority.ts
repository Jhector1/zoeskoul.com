import type {Pool} from 'pg'
import type {BuildPublishBundleStore,PublishBundleStreamUpload} from '@zoeskoul/storage-core/cloudflareR2ObjectStore'
import {publicationOperationKey,validPublicationLength,verifiedPublicationChunks} from '@zoeskoul/storage-core/publicationIdentity'
import {checkedPublication,type PublicationRead,type PublicationWrite} from '@zoeskoul/storage-client/protocol'
function need(v:unknown):asserts v{if(!v)throw Error('STORAGE_PUBLICATION_REFUSED')}
type Port=Pick<BuildPublishBundleStore,'readChunks'>&{putStreamIfAbsent(input:PublishBundleStreamUpload):Promise<'created'|'already-exists'>}
export function publicationAuthority(db:Pool,store:Port){
  async function admitted(v:PublicationRead|PublicationWrite,write:boolean,signal:AbortSignal){
    checkedPublication(v,write);signal.throwIfAborted()
    const params=[v.ownerId,v.buildProjectId,v.sourceVersion,v.operationId,publicationOperationKey(v.key),v.key]
    const r=await db.query<{byteLength:string|null}>(`SELECT r."byteLength"::text AS "byteLength" FROM "ZoeStoragePublicationReservation" r
      WHERE r."ownerId"=$1 AND r."operationKey"=$5 AND EXISTS (
        SELECT 1 FROM "ZoeStoragePublicationStage" s WHERE s."ownerId"=$1 AND s."buildProjectId"=$2
        AND s."sourceVersion"=$3 AND s."operationId"=$4 ${write?"AND s.summary='Hosted publication phase: ARTIFACT_STORAGE'":''})
      ${write?'':`UNION ALL SELECT NULL::text WHERE NOT EXISTS (SELECT 1 FROM "ZoeStoragePublicationStage" s WHERE s."ownerId"=$1 AND s."buildProjectId"=$2 AND s."sourceVersion"=$3 AND s."operationId"=$4)
        AND EXISTS (SELECT 1 FROM "ZoeStoragePublicationRetained" t WHERE t."ownerId"=$1 AND t."buildProjectId"=$2 AND t."sourceVersion"=$3 AND t."operationId"=$4 AND t."objectKey"=$6)`}
      `,write?params.slice(0,5):params)
    signal.throwIfAborted();need(r.rowCount===1)
    const length=r.rows[0].byteLength===null?undefined:Number(r.rows[0].byteLength)
    need(length===undefined||validPublicationLength(length))
    if(write)need(length===(v as PublicationWrite).byteLength)
    return length
  }
  return {
    async ready(){
      await db.query('SELECT 1 FROM "ZoeStoragePublicationStage","ZoeStoragePublicationReservation","ZoeStoragePublicationRetained" LIMIT 0')
      const r=await db.query(`SELECT 1 WHERE NOT has_table_privilege('"BuildArtifact"','SELECT,INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege('"BuildRun"','SELECT,INSERT,UPDATE,DELETE')
        AND NOT has_table_privilege('"PlatformResourceReservation"','SELECT,INSERT,UPDATE,DELETE')`)
      return r.rowCount===1
    },
    async read(v:PublicationRead,signal:AbortSignal){
      const {sha256}=checkedPublication(v,false)
      const length=await admitted(v,false,signal)
      const check=async()=>{need(await admitted(v,false,signal)===length)}
      return {sha256,bytes:verifiedPublicationChunks(store.readChunks(v.key,signal),sha256,length,signal,check)}
    },
    async write(v:PublicationWrite,source:AsyncIterable<Uint8Array>,signal:AbortSignal){
      const {sha256}=checkedPublication(v,true)
      const length=await admitted(v,true,signal);need(length===v.byteLength)
      const check=async()=>{need(await admitted(v,true,signal)===length)}
      const cursor=verifiedPublicationChunks(source,sha256,length,signal,check)
      let consumed=false
      // A conditional collision can be returned before the provider consumes
      // any bytes. Do not let cancellation of that upload close the verifier.
      const chunks=(async function*(){for(;;){const next=await cursor.next();if(next.done){consumed=true;return}yield next.value}})()
      try{
        const result=await store.putStreamIfAbsent({key:v.key,sha256,byteLength:length,chunks,signal})
        need(result==='created'||result==='already-exists')
        if(result==='created')need(consumed)
        // Even a collision must authenticate the complete incoming body.
        if(!consumed){for await(const _ of cursor){/* bounded drain */}}
        await check()
        // This is only the transport acknowledgement. The existing product
        // staging command must verify a full immutable readback before settling.
        return {result,sha256}
      }finally{await cursor.return(undefined)}
    }
  }
}
