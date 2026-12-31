import {client} from '@zoeskoul/ai-client/client'
import {peer,type MediaCommand} from '@zoeskoul/ai-client/protocol'
import {ZOEBUILD_MEDIA_LIMITS} from '@zoeskoul/build-contracts'
import type {ZoeImageGenerationRequest,ZoeVideoGenerationRequest,ZoeMediaGenerationProvider,ZoeMediaProviderResult} from './zoeMediaGenerationProvider'
import {ZOE_GEMINI_VIDEO_MODEL,ZOE_OPENAI_IMAGE_MODEL} from './mediaModels'

type Binding={grant?:import("@zoeskoul/storage-client/protocol").Grant,ownerId:string,buildProjectId:string,jobId:string,referenceAssetId?:string}
export function mediaConfigured(kind:'video'|'image',env:Readonly<Record<string,string|undefined>>=process.env){
  try{
    peer(env)
    return env[kind==='image'?'ZOEAI_IMAGE_ENABLED':'ZOEAI_VIDEO_ENABLED']==='1'
  }catch{return false}
}

function provider<T extends ZoeVideoGenerationRequest|ZoeImageGenerationRequest>(binding:Binding,kind:T['kind']):ZoeMediaGenerationProvider<T>{
  const video=kind==='video'
  const providerId=video?'gemini':'openai'
  const model=video?ZOE_GEMINI_VIDEO_MODEL:ZOE_OPENAI_IMAGE_MODEL
  const {ownerId,buildProjectId,jobId,referenceAssetId}=binding
  const limit=video?ZOEBUILD_MEDIA_LIMITS.generatedVideoBytes:ZOEBUILD_MEDIA_LIMITS.restrictedImageBytes
  async function execute(media:MediaCommand,signal?:AbortSignal,onCompleted?:()=>Promise<void>,leaseId?:string):Promise<ZoeMediaProviderResult>{
    const poll=media.action==='poll'
    if(poll&&!leaseId)throw Error("ZOEAI_POLL_LEASE_REQUIRED")
    const api=client({userId:ownerId,workspaceId:ownerId,projectId:buildProjectId,
      capability:poll?'media.video.poll':video?'media.video.generate':'media.image.generate'})
    const chunks:Buffer[]=[]
    let size=0
    for await(const frame of api.execute({id:'zb-'+(poll?leaseId:jobId),model,provider:providerId,media},signal)){
      if(frame.kind==='download'&&poll){await onCompleted?.();continue}
      if(frame.kind==='bytes'){
        const bytes=Buffer.from(frame.data,'base64')
        size+=bytes.length
        if(!bytes.length||size>limit)throw Error('ZOEAI_MEDIA_SIZE')
        chunks.push(bytes)
        continue
      }
      if(frame.kind!=='media')throw Error('ZOEAI_MEDIA_UNKNOWN')
      if(frame.result.state!=='completed')return frame.result
      const {size:expected,mimeType,...receipt}=frame.result
      if(size!==expected||size===0||mimeType!==(video?'video/mp4':'image/png'))throw Error('ZOEAI_MEDIA_INCOMPLETE')
      return {...receipt,media:{mimeType,bytes:Buffer.concat(chunks)}}
    }
    throw Error('ZOEAI_MEDIA_UNKNOWN')
  }
  return {providerId,model,async start(request,signal){
    if(request.kind!==kind)throw Error('ZOEAI_MEDIA_KIND')
    const {reference,...params}=request as ZoeImageGenerationRequest|ZoeVideoGenerationRequest
    return execute({action:'start',jobId,input:{...params,referenceAssetId},
      ...(binding.grant?{reference:{mimeType:binding.grant.image.mimeType,grant:binding.grant}}:reference?{reference:{mimeType:reference.mimeType,data:Buffer.from(reference.bytes).toString('base64')}}:{})},signal)
  },...(video?{poll:(providerJobId:string,signal?:AbortSignal,onCompleted?:()=>Promise<void>,leaseId?:string)=>
    execute({action:'poll',jobId,providerJobId},signal,onCompleted,leaseId)}:{})}
}

export const imageClient=(binding:Binding)=>provider<ZoeImageGenerationRequest>(binding,'image')
export const videoClient=(binding:Binding)=>provider<ZoeVideoGenerationRequest>(binding,'video')
