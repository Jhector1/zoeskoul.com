import {createHash, createHmac, randomUUID} from 'node:crypto'
import type {AiJsonRequest, AiJsonTextResult, AiJsonOpenAiStreamError, AiJsonIncompleteResponseError, AiJsonResponseRejectedError} from '@zoeskoul/ai-json'

export const lanes = ['interactive','live-edit','application-generation','media-generation','research','automation','verification','indexing'] as const
export type Lane = typeof lanes[number]
export const capabilities = {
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
  expiresAt?:number
  capability:keyof typeof capabilities
}
export type Dispatch = {
  id:string
  provider:string
  model:string
  request:AiJsonRequest
  summary:boolean
  commentary:boolean
  operationKey?:string
}
export type Frame =
  | {kind:'summary',delta:string}
  | {kind:'commentary',message:{outputIndex:number,text:string}}
  | {kind:'result',output:AiJsonTextResult}
  | {kind:'incomplete',receipt:AiJsonIncompleteResponseError['receipt'],reason:AiJsonIncompleteResponseError['incompleteReason']}
  | {kind:'rejected',receipt:AiJsonResponseRejectedError['receipt'],reason:AiJsonResponseRejectedError['rejectionReason']}
  | {kind:'interrupted',code:AiJsonOpenAiStreamError['code'],evidence:AiJsonOpenAiStreamError['evidence']}
  | {kind:'failed',code:string}
export function digest(data:unknown){return createHash('sha256').update(JSON.stringify(data)).digest('hex')}
export function wireDigest(body:string){return createHash('sha256').update(body).digest('hex')}
export function proof(secret:string,method:string,path:string,scope:string,body:string,time:string,nonce:string){
  return createHmac('sha256',secret).update(JSON.stringify(['zoeai-v1',method,path,scope,body,time,nonce])).digest('hex')
}
export function headers(secret:string,path:string,scope:Scope,body:string){
  const time=String(Date.now()),nonce=randomUUID()
  const context=Buffer.from(JSON.stringify(scope)).toString('base64url')
  return {'content-type':'application/json','x-ai-scope':context,'x-ai-time':time,'x-ai-nonce':nonce,
    'x-ai-digest':wireDigest(body),'x-ai-proof':proof(secret,body?'POST':'GET',path,context,wireDigest(body),time,nonce)}
}
export function peer(){
  const origin=process.env.ZOEAI_INTERNAL_URL, secret=process.env.ZOEAI_BUILD_SECRET
  if(!origin || !/^http:\/\/(?:zoeai|127\.0\.0\.1):[1-9]\d{0,4}$/.test(origin) ||
     !secret || !/^[a-f0-9]{64}$/.test(secret) ||
     [process.env.AUTH_SECRET,process.env.ZOEMAIL_AI_SECRET,process.env.ZOEBUILD_AI_RESULT_KEY_V1,
      process.env.ZOEAI_DATA_KEY].includes(secret))throw Error('ZOEAI_CONFIGURATION_REQUIRED')
  return {origin,secret}
}
