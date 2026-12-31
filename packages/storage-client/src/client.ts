import {createHash} from 'node:crypto'
import {BuildMediaR2Error} from '@zoeskoul/storage-core/r2Errors'
import {thumbnailReadRoute,thumbnailWriteRoute,thumbnailBytesMax,validThumbnailRead,validThumbnailWrite,type ThumbnailRead,type ThumbnailWrite,headers,routes,catalogReadRoute,catalogReadIdentity,catalogReadLimit,type CatalogRead,inspectionRoute,deliveryRoute,completionRoute,secret,validInspection,originalStartRoute,originalPartRoute,originalWriteMetadataMax,validOriginalStart,validOriginalPart,type OriginalStart,type OriginalPart,type Peer,type Grant,type Verification,type OriginalInspection,type InspectionRequest} from './protocol'
import {BUILD_MEDIA_LIMITS,buildMediaObjectKey,ZOEBUILD_TIMING} from '@zoeskoul/build-contracts'

function fail():never{throw Error('STORAGE_UNAVAILABLE')}
async function request(peer:Peer,input:unknown,signal?:AbortSignal,path:string=routes[peer]){
  const origin=storageOrigin()
  const body=JSON.stringify(input)
  const timeout=AbortSignal.timeout((path===inspectionRoute||path===deliveryRoute||path===catalogReadRoute||path===thumbnailReadRoute)?ZOEBUILD_TIMING.storage.r2MaximumRequestMs+10_000:peer==='ai'?30_000:900_000)
  const signed=headers(peer,secret(peer),body,path)
  const response=await fetch(origin+path,{method:'POST',headers:signed,body,
    signal:signal?AbortSignal.any([timeout,signal]):timeout,redirect:'error',cache:'no-store'}).catch(error=>{
      // Preserve existing product read-recovery classification only for the
      // new read-only route. Never reinterpret an uncertain write as retryable.
      if(path===catalogReadRoute&&!signal?.aborted)throw new BuildMediaR2Error('BUILD_MEDIA_R2_NETWORK_UNAVAILABLE')
      throw error
    })
  if(!response.ok){
    await response.body?.cancel()
    if(path===catalogReadRoute&&[408,429,500,502,503,504].includes(response.status))throw new BuildMediaR2Error('BUILD_MEDIA_R2_READ_FAILED',response.status)
    fail()
  }
  return response
}
export async function verifyOriginal(input:Verification){
  const response=await request('build',input)
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.sha256)fail()
}
export async function completeOriginal(input:OriginalInspection){
  if(!validInspection({...input,operation:'identity'}))fail()
  const response=await request('build',input,undefined,completionRoute)
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.sha256)fail()
}
export async function readImage(grant:Grant,signal?:AbortSignal){
  const {byteLength,sha256}=grant.image
  if(!Number.isSafeInteger(byteLength)||byteLength<1||byteLength>BUILD_MEDIA_LIMITS.imageBytes)fail()
  const response=await request('ai',grant,signal)
  return readExact(response,byteLength,sha256)
}
async function readExact(response:Response,byteLength:number,sha256:string){
  if(!response.body||response.headers.get('content-length')!==String(byteLength)){
    await response.body?.cancel()
    fail()
  }
  const out=Buffer.alloc(byteLength), reader=response.body.getReader()
  let offset=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      if(offset+value.length>byteLength)fail()
      out.set(value,offset)
      offset+=value.length
    }
  }finally{await reader.cancel()}
  if(offset!==byteLength||createHash('sha256').update(out).digest('hex')!==sha256)fail()
  return out
}

// Construct an exact read-only adapter for the existing product inspector.
// No arbitrary object key, write operation or local transport fallback.
export function remoteOriginalInspection(input:OriginalInspection){return remoteOriginalReader(input,inspectionRoute)}
export function remoteOriginalDelivery(input:OriginalInspection){return remoteOriginalReader(input,deliveryRoute)}
function remoteOriginalReader(input:OriginalInspection,path:typeof inspectionRoute|typeof deliveryRoute){
  const snapshot={...input}
  const key=buildMediaObjectKey({ownerId:snapshot.ownerId,buildProjectId:snapshot.buildProjectId},snapshot.assetId,snapshot.sha256)
  type Identity={key:string;writeId:string;byteLength:number}
  function same(id:Identity){
    if(id.key!==key||id.writeId!==snapshot.writeId||id.byteLength!==snapshot.byteLength)fail()
  }
  async function inspect(v:InspectionRequest,signal?:AbortSignal){
    if(!validInspection(v))fail()
    const response=await request('build',v,signal,path)
    if(response.headers.get('x-storage-digest')!==snapshot.sha256){await response.body?.cancel();fail()}
    return response
  }
  return {
    async committedIdentity(id:Identity&{uploadId:string},signal?:AbortSignal){
      same(id)
      if(id.uploadId!==snapshot.uploadId)fail()
      const response=await inspect({...snapshot,operation:'identity'},signal)
      if(response.status!==204){await response.body?.cancel();fail()}
      return 'matching' as const
    },
    async readRange(id:Identity&{start:number;end:number},signal?:AbortSignal){
      same(id)
      const {start,end}=id
      const response=await inspect({...snapshot,operation:'range',start,end},signal)
      const hash=response.headers.get('x-storage-range-digest')
      if(response.status!==200||response.headers.get('x-storage-range')!==`${start}-${end}`||!hash||!/^[0-9a-f]{64}$/.test(hash)){
        await response.body?.cancel();fail()
      }
      return readExact(response,end-start+1,hash)
    }
  }
}

function storageOrigin(){
  const origin=process.env.ZOESTORAGE_INTERNAL_URL
  if(!origin||!/^http:\/\/(?:zoestorage|127\.0\.0\.1):[1-9]\d{0,4}$/.test(origin))fail()
  return origin
}
export async function startOriginal(input:OriginalStart){
  if(!validOriginalStart(input))fail()
  const response=await request('build',input,undefined,originalStartRoute)
  const uploadId=response.headers.get('x-storage-upload-id')
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.sha256||
    !uploadId||!/^[\x21-\x7e]{1,2048}$/.test(uploadId))fail()
  return {key:buildMediaObjectKey({ownerId:input.ownerId,buildProjectId:input.buildProjectId},input.assetId,input.sha256),writeId:input.writeId,byteLength:input.byteLength,uploadId}
}
export async function uploadOriginalPart(input:OriginalPart,bytes:Uint8Array){
  if(!validOriginalPart(input)||bytes.byteLength!==input.partBytes)fail()
  const snapshot=Buffer.from(bytes)
  if(createHash('sha256').update(snapshot).digest('hex')!==input.partDigest)fail()
  const body=JSON.stringify(input),metadata=Buffer.from(body)
  if(metadata.length>originalWriteMetadataMax)fail()
  const prefix=Buffer.alloc(4);prefix.writeUInt32BE(metadata.length)
  const frame=Buffer.concat([prefix,metadata,snapshot])
  const response=await fetch(storageOrigin()+originalPartRoute,{method:'POST',
    headers:{...headers('build',secret('build'),body,originalPartRoute),'content-type':'application/octet-stream'},
    body:Uint8Array.from(frame),signal:AbortSignal.timeout(ZOEBUILD_TIMING.storage.r2MaximumRequestMs+10_000),redirect:'error',cache:'no-store'})
  const etag=response.headers.get('x-storage-etag')
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.partDigest||
    !etag||!/^"[0-9a-f]{32}"$/.test(etag)){await response.body?.cancel();fail()}
  return {partNumber:input.partNumber,byteLength:input.partBytes,etag}
}

export async function readCatalogObject(input:CatalogRead,signal?:AbortSignal){
  const identity=catalogReadIdentity(input)
  const response=await request('build',input,signal,catalogReadRoute)
  const raw=response.headers.get('content-length'),length=Number(raw)
  if(response.status!==200||!raw||!/^\d+$/.test(raw)||!Number.isSafeInteger(length)||length<1||length>catalogReadLimit(input.kind)||
     response.headers.get('x-storage-digest')!==identity.sha256){await response.body?.cancel();fail()}
  return readExact(response,length,identity.sha256)
}

export async function readThumbnail(input:ThumbnailRead,signal?:AbortSignal){
  if(!validThumbnailRead(input))fail()
  const response=await request('build',input,signal,thumbnailReadRoute)
  if(response.status===204)return null
  const length=Number(response.headers.get('content-length')),digest=response.headers.get('x-storage-digest')
  if(response.status!==200||!Number.isSafeInteger(length)||length<1||length>thumbnailBytesMax||!digest||!/^[a-f0-9]{64}$/.test(digest)){await response.body?.cancel();fail()}
  return readExact(response,length,digest)
}
export async function writeThumbnail(input:ThumbnailWrite,bytes:Uint8Array,signal?:AbortSignal){
  if(!validThumbnailWrite(input)||bytes.byteLength!==input.byteLength)fail()
  const snapshot=Buffer.from(bytes)
  if(createHash('sha256').update(snapshot).digest('hex')!==input.sha256)fail()
  const body=JSON.stringify(input),metadata=Buffer.from(body),prefix=Buffer.alloc(4)
  if(metadata.length>originalWriteMetadataMax)fail()
  prefix.writeUInt32BE(metadata.length)
  const timeout=AbortSignal.timeout(ZOEBUILD_TIMING.storage.r2MaximumRequestMs+10_000)
  const response=await fetch(storageOrigin()+thumbnailWriteRoute,{method:'POST',headers:{...headers('build',secret('build'),body,thumbnailWriteRoute),'content-type':'application/octet-stream'},
    body:Uint8Array.from(Buffer.concat([prefix,metadata,snapshot])),signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error',cache:'no-store'})
  const result=response.headers.get('x-storage-result')
  if(response.status!==204||response.headers.get('x-storage-digest')!==input.sha256||(result!=='created'&&result!=='already-exists')||(input.replace&&result!=='created')){await response.body?.cancel();fail()}
  return result
}
