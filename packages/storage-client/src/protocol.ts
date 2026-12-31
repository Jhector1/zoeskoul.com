import {randomUUID,timingSafeEqual} from 'node:crypto'
import {serviceProof,wireDigest} from '@zoeskoul/app-config/service-proof'
import {BUILD_MEDIA_LIMITS} from '@zoeskoul/build-contracts'

export type Scope={ownerId:string,buildProjectId:string,assetId:string}
export type Image=Scope & {jobId:string,sha256:string,byteLength:number,mimeType:'image/png'|'image/webp'|'image/jpeg'}
export type Grant={image:Image,expires:number,proof:string}
export type Verification=Scope & {writeId:string,sha256:string,byteLength:number}
export const routes={build:'/v1/original/verify',ai:'/v1/image/read'} as const
export type Peer=keyof typeof routes
export function secret(peer:Peer,env=process.env){
  const key=env['ZOESTORAGE_'+peer.toUpperCase()+'_SECRET']
  if(!key||!/^[a-f0-9]{64}$/.test(key)||[env.AUTH_SECRET,env.ZOEAI_BUILD_SECRET,env.ZOEAI_DATA_KEY,
    env[peer==='build'?'ZOESTORAGE_AI_SECRET':'ZOESTORAGE_BUILD_SECRET']].includes(key))throw Error('STORAGE_CONFIGURATION')
  return key
}
function sign(key:string,path:string,scope:string,body:string,time:string,nonce:string){
  return serviceProof('zoestorage-v1',key,'POST',path,scope,wireDigest(body),time,nonce)
}
export function matches(actual:unknown,expected:string){
  return typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected))
}
function grantProof(image:Image,expires:number,key:string){
  return sign(key,routes.ai,'build.image',JSON.stringify(image),String(expires),image.jobId)
}
export function imageGrant(image:Image):Grant{
  const expires=Date.now()+300_000
  return {image,expires,proof:grantProof(image,expires,secret('build'))}
}
export function checkGrant(g:Grant,key:string){
  const {image:i,expires}=g
  return Number.isSafeInteger(expires)&&expires>Date.now()&&expires<=Date.now()+330_000&&
    Number.isSafeInteger(i.byteLength)&&i.byteLength>0&&i.byteLength<=BUILD_MEDIA_LIMITS.imageBytes&&
    ['image/png','image/jpeg','image/webp'].includes(i.mimeType)&&matches(g.proof,grantProof(i,expires,key))
}
export function proof(peer:Peer,key:string,body:string,time:string,nonce:string){
  return sign(key,routes[peer],peer,body,time,nonce)
}
export function headers(peer:Peer,key:string,body:string){
  const time=String(Date.now()),nonce=randomUUID()
  return {'content-type':'application/json','x-storage-time':time,'x-storage-nonce':nonce,'x-storage-proof':proof(peer,key,body,time,nonce)}
}
