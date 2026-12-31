import {readImage} from '@zoeskoul/storage-client/client'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import type {Pool} from 'pg'
import type {Scope,MediaDispatch} from '@zoeskoul/ai-client/protocol'
import {createZoeOpenAiImageProvider,ZOE_OPENAI_IMAGE_MODEL} from '@zoeskoul/ai-core/zoeOpenAiImageGeneration'
import {createZoeGeminiVideoProvider,ZOE_GEMINI_VIDEO_MODEL} from '@zoeskoul/ai-core/zoeGeminiVideoGeneration'
import {resolveZoeGeminiVideoKey} from '@zoeskoul/ai-core/zoeGeminiVideoCredential'
import {mediaGenerationFingerprint,parseMediaGenerationInput} from '@zoeskoul/ai-core/zoeMediaGeneration'
import {videoGenerationFingerprint,parseVideoGenerationInput} from '@zoeskoul/ai-core/zoeVideoGenerationInput'
import type {MediaExecution} from './worker'
import {Refused} from './store'

export function mediaModel(scope:Scope){
  return scope.capability==='media.image.generate'
    ? {model:ZOE_OPENAI_IMAGE_MODEL,provider:'openai'}
    : {model:ZOE_GEMINI_VIDEO_MODEL,provider:'gemini'}
}

export function mediaAvailable(scope:Scope){
  return scope.capability==='media.image.generate'
    ? process.env.ZOEAI_IMAGE_ENABLED==='1'&&!!process.env.OPENAI_API_KEY?.trim()
    : process.env.ZOEAI_VIDEO_ENABLED==='1'&&!!resolveZoeGeminiVideoKey()
}

export async function mediaExecution(db:Pool,scope:Scope,d:MediaDispatch):Promise<MediaExecution>{
  const {media}=d
  const {model,provider}=mediaModel(scope)
  const poll=media.action==='poll'
  if(!mediaAvailable(scope)||d.model!==model||d.provider!==provider||poll!==(scope.capability==='media.video.poll')||
     !scope.projectId||typeof media.jobId!=='string'||(!poll&&d.id!=='zb-'+media.jobId))throw new Refused()
  const binding=async()=> {
    const row=(await db.query(`SELECT * FROM "ZoeAiFundedMedia" WHERE id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3
      AND "modelId"=$4 AND "providerId"=$5 AND
      CASE WHEN $6 THEN state='pending' AND "pollLeaseId" IS NOT NULL AND "pollLeaseUntil">clock_timestamp() AT TIME ZONE 'UTC'
      ELSE state='dispatching' AND "providerJobId" IS NULL AND "createdAt">(clock_timestamp() AT TIME ZONE 'UTC')-interval '5 minutes' END`,
      [media.jobId,scope.userId,scope.projectId,model,provider,poll])).rows[0]
    if(!row)throw new Refused()
    return row
  }
  const job=await binding()
  const video=provider==='gemini'?createZoeGeminiVideoProvider({model,apiKey:resolveZoeGeminiVideoKey()??''}):undefined
  const image=provider==='openai'?createZoeOpenAiImageProvider({model,apiKey:process.env.OPENAI_API_KEY??''}):undefined
  let reference: {mimeType:'image/png'|'image/jpeg'|'image/webp',bytes:Buffer}|undefined
  if(media.action==='poll'){
    if(!video||d.id!=="zb-"+job.pollLeaseId||job.providerJobId!==media.providerJobId)throw new Refused()
  }else{
    if(media.action!=='start'||!media.input)throw new Refused()
    const data={...media.input,requestId:media.jobId}
    const fingerprint=image?mediaGenerationFingerprint(parseMediaGenerationInput(data),model)
      :videoGenerationFingerprint(parseVideoGenerationInput(data),model)
    if(fingerprint!==job.requestSha256||!!media.reference!==!!media.input.referenceAssetId)throw new Refused()
    if(media.reference){
      const {mimeType}=media.reference
      if(!['image/png','image/jpeg','image/webp'].includes(mimeType))throw new Refused()
      let bytes:Buffer
      if('grant' in media.reference){
        const grant=media.reference.grant
        const i=grant?.image
        if(!i||i.ownerId!==scope.userId||i.buildProjectId!==scope.projectId||i.jobId!==media.jobId||
          i.mimeType!==mimeType||i.assetId!==media.input.referenceAssetId)throw new Refused()
        bytes=await readImage(grant)
        await binding()
      }else{
        if(typeof media.reference.data!=='string')throw new Refused()
        bytes=Buffer.from(media.reference.data,'base64')
      }
      const owned=await db.query(`SELECT 1 FROM "ZoeAiPrivateImage"
        WHERE id=$1 AND "ownerId"=$2 AND "buildProjectId"=$3 AND "mimeType"=$4 AND "byteLength"=$5 AND sha256=$6`,
        [media.input.referenceAssetId,scope.userId,scope.projectId,mimeType,bytes.length,createHash('sha256').update(bytes).digest('hex')])
      if(!owned.rowCount)throw new Refused()
      reference={mimeType,bytes}
    }
  }
  return {model,async generateMedia(signal,send){
    async function invoke(){
      if(media.action==='poll'){
        return video!.poll!(media.providerJobId,signal,async()=>{
          await send({kind:'download'})
          // The product must durably record the download stage under the same
          // poll lease before the adapter follows its validated download URL.
          for(let n=0;n<100;n++){
            const current=await binding()
            if(current.pollLeaseId!==job.pollLeaseId)throw new Refused()
            if(current.videoImportStage==='downloading')return
            await delay(50,undefined,{signal})
          }
          throw new Refused()
        })
      }
      return media.input.kind==='image'?image!.start({...media.input,reference},signal)
        :video!.start({...media.input,reference},signal)
    }
    const result=await invoke()
    if(result.state!=='completed')return {kind:'media',result}
    const {media:artifact,...receipt}=result
    const bytes=Buffer.from(artifact.bytes)
    for(let i=0;i<bytes.length;i+=256*1024){
      signal.throwIfAborted()
      await send({kind:'bytes',data:bytes.subarray(i,i+256*1024).toString('base64')})
    }
    return {kind:'media',result:{...receipt,mimeType:artifact.mimeType,size:bytes.length}}
  }}
}
