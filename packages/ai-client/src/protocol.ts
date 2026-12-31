import {serviceProof,wireDigest} from '@zoeskoul/app-config/service-proof'
import type {Grant} from '@zoeskoul/storage-client/protocol'
import {createHash, randomUUID} from 'node:crypto'
import type {AiJsonRequest, AiJsonTextResult, AiJsonOpenAiStreamError, AiJsonIncompleteResponseError, AiJsonResponseRejectedError} from '@zoeskoul/ai-json'

export const lanes = ['interactive','live-edit','application-generation','media-generation','research','automation','verification','indexing'] as const
export type Lane = typeof lanes[number]
export const capabilities = {
  'media.image.generate': {product:'zoebuild',lane:'media-generation',route:'media',permission:'project.media.generate'},
  'media.video.generate': {product:'zoebuild',lane:'media-generation',route:'media',permission:'project.media.generate'},
  'media.video.poll': {product:'zoebuild',lane:'media-generation',route:'media',permission:'project.media.recover'},
  'chat.respond': {product:'zoebuild',lane:'interactive', route:'conversation', permission:'project.read'},
  'website.edit': {product:'zoebuild',lane:'live-edit', route:'edit', permission:'project.edit'},
  'application.generate': {product:'zoebuild',lane:'application-generation', route:'edit', permission:'project.edit'},
  'website.generate': {product:'zoebuild',lane:'application-generation', route:'plan', permission:'plan.create'},
  'email.design': {product:'zoemail',lane:'interactive',route:'edit',permission:'mail.studio'},
  'email.propose': {product:'zoemail',lane:'interactive',route:'edit',permission:'mail.studio'},
  'research.web.search': {product:'zoebuild',lane:'research',route:'search',permission:'project.read'}
} as const
export type Scope = {
  userId:string
  workspaceId:string
  projectId?:string
  revision?:number
  sessionHash?:string
  epoch?:string
  mailRequestId?:string
  expiresAt?:number
  capability:keyof typeof capabilities
}
import type {ZoeImageGenerationRequest,ZoeVideoGenerationRequest,ZoeMediaProviderResult,ZoeMediaReference} from './zoeMediaGenerationProvider'
export type MediaCommand =
  | {jobId:string,providerJobId:string,action:'poll'}
  | {jobId:string,action:'start',input:(Omit<ZoeImageGenerationRequest,'reference'>|Omit<ZoeVideoGenerationRequest,'reference'>)&{referenceAssetId?:string},reference?:{mimeType:ZoeMediaReference['mimeType']} & ({data:string}|{grant:Grant})}
export type MediaDispatch = {id:string,provider:string,model:string,media:MediaCommand}
export type TextDispatch = {
  id:string
  provider:string
  model:string
  media?:never
  request:AiJsonRequest
  summary:boolean
  commentary:boolean
  operationKey?:string
}
export type Dispatch = TextDispatch | MediaDispatch
export type Frame =
  | {kind:'download'}
  | {kind:'bytes',data:string}
  | {kind:'media',result:Exclude<ZoeMediaProviderResult,{state:'completed'}>|(Omit<Extract<ZoeMediaProviderResult,{state:'completed'}>,'media'>&{mimeType:'image/png'|'video/mp4',size:number})}
  | {kind:'summary',delta:string}
  | {kind:'commentary',message:{outputIndex:number,text:string}}
  | {kind:'result',output:AiJsonTextResult}
  | {kind:'incomplete',receipt:AiJsonIncompleteResponseError['receipt'],reason:AiJsonIncompleteResponseError['incompleteReason']}
  | {kind:'rejected',receipt:AiJsonResponseRejectedError['receipt'],reason:AiJsonResponseRejectedError['rejectionReason']}
  | {kind:'interrupted',code:AiJsonOpenAiStreamError['code'],evidence:AiJsonOpenAiStreamError['evidence']}
  | {kind:'failed',code:string}
/** Terminal frames atomically close the durable attempt. */
export function isTerminalFrame(frame:Frame){
  return !['summary','commentary','download','bytes'].includes(frame.kind)
}
export function digest(data:unknown){return createHash('sha256').update(JSON.stringify(data)).digest('hex')}
export {wireDigest}
export function proof(secret:string,method:string,path:string,scope:string,body:string,time:string,nonce:string){
  return serviceProof('zoeai-v1',secret,method,path,scope,body,time,nonce)
}
export function headers(secret:string,path:string,scope:Scope,body:string){
  const time=String(Date.now()),nonce=randomUUID()
  const context=Buffer.from(JSON.stringify(scope)).toString('base64url')
  return {'content-type':'application/json','x-ai-scope':context,'x-ai-time':time,'x-ai-nonce':nonce,
    'x-ai-digest':wireDigest(body),'x-ai-proof':proof(secret,body?'POST':'GET',path,context,wireDigest(body),time,nonce)}
}
export function peer(env:Readonly<Record<string,string|undefined>>=process.env){
  const origin=env.ZOEAI_INTERNAL_URL, secret=env.ZOEAI_BUILD_SECRET
  if(!origin || !/^http:\/\/(?:zoeai|127\.0\.0\.1):[1-9]\d{0,4}$/.test(origin) ||
     !secret || !/^[a-f0-9]{64}$/.test(secret) ||
     [env.AUTH_SECRET,env.ZOEMAIL_AI_SECRET,env.ZOEBUILD_AI_RESULT_KEY_V1,
      env.ZOEAI_DATA_KEY].includes(secret))throw Error('ZOEAI_CONFIGURATION_REQUIRED')
  return {origin,secret}
}
