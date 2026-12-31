import {publicationIdentity,validPublicationLength} from '@zoeskoul/storage-core/publicationIdentity'
import {randomUUID,timingSafeEqual} from 'node:crypto'
import {serviceProof,wireDigest} from '@zoeskoul/app-config/service-proof'
import {ZOEBUILD_PROJECT_LIMITS,BUILD_MEDIA_LIMITS,BUILD_MEDIA_OPTIMIZATION_MAX_BYTES,buildMediaObjectKey,variantKey,buildMediaOptimizationProfile,PRIVATE_ORIGINAL_RANGE_BYTES,PRIVATE_ORIGINAL_PART_BYTES,PRIVATE_ORIGINAL_MAX_PARTS,ZOEBUILD_RENDERER_LIMITS} from '@zoeskoul/build-contracts'

export type Scope={ownerId:string,buildProjectId:string,assetId:string}
export type Image=Scope & {jobId:string,sha256:string,byteLength:number,mimeType:'image/png'|'image/webp'|'image/jpeg'}
export type Grant={image:Image,expires:number,proof:string}
export type Verification=Scope & {writeId:string,sha256:string,byteLength:number}
export type OriginalInspection=Verification & {uploadId:string}
export type InspectionRequest=OriginalInspection & ({operation:'identity'}|{operation:'range',start:number,end:number})
export const completionRoute='/v1/original/complete' as const
export const inspectionRoute='/v1/original/inspect' as const
export const deliveryRoute='/v1/original/deliver' as const
export function validInspection(v:InspectionRequest){
  if(!v||typeof v!=='object'||!['identity','range'].includes(v.operation)||
     typeof v.ownerId!=='string'||typeof v.buildProjectId!=='string'||typeof v.assetId!=='string'||
     typeof v.writeId!=='string'||typeof v.sha256!=='string'||
     !Number.isSafeInteger(v.byteLength)||v.byteLength<1||!/^[0-9a-f]{32}$/.test(v.writeId)||
     !/^[0-9a-f]{64}$/.test(v.sha256)||typeof v.uploadId!=='string'||!/^[\x21-\x7e]{1,2048}$/.test(v.uploadId))return false
  const keys='assetId,buildProjectId,byteLength,operation,ownerId,sha256,uploadId,writeId'
  if(Object.keys(v).sort().join(',')!==(v.operation==='identity'?keys:'assetId,buildProjectId,byteLength,end,operation,ownerId,sha256,start,uploadId,writeId'))return false
  return v.operation==='identity'||Number.isSafeInteger(v.start)&&Number.isSafeInteger(v.end)&&
    v.start>=0&&v.end>=v.start&&v.end<v.byteLength&&v.end-v.start+1<=PRIVATE_ORIGINAL_RANGE_BYTES
}
export const routes={build:'/v1/original/verify',ai:'/v1/image/read'} as const
export type Peer=keyof typeof routes|'hosting'|'source'
export function secret(peer:Peer,env=process.env){
  const key=env['ZOESTORAGE_'+peer.toUpperCase()+'_SECRET']
  if(!key||!/^[a-f0-9]{64}$/.test(key)||[env.AUTH_SECRET,env.ZOEAI_BUILD_SECRET,env.ZOEAI_DATA_KEY,
    env.ZOEHOSTING_BUILD_SECRET,...['ai','build','hosting','source'].filter(p=>p!==peer).map(p=>env['ZOESTORAGE_'+p.toUpperCase()+'_SECRET'])].includes(key))throw Error('STORAGE_CONFIGURATION')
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
export function proof(peer:Peer,key:string,body:string,time:string,nonce:string,path:string=peer==='hosting'?publicationReadRoute:peer==='source'?objectRoutes.stream:routes[peer]){
  return sign(key,path,peer,body,time,nonce)
}
export function headers(peer:Peer,key:string,body:string,path:string=peer==='hosting'?publicationReadRoute:peer==='source'?objectRoutes.stream:routes[peer]){
  const time=String(Date.now()),nonce=randomUUID()
  return {...(peer==='hosting'||peer==='source'?{'x-storage-peer':peer}:{} as Record<string,string>),'content-type':'application/json','x-storage-time':time,'x-storage-nonce':nonce,'x-storage-proof':proof(peer,key,body,time,nonce,path)}
}

export const originalStartRoute='/v1/original/start' as const
export const originalPartRoute='/v1/original/part' as const
export const originalWriteMetadataMax=4096
export const originalPartFrameMax=4+originalWriteMetadataMax+PRIVATE_ORIGINAL_PART_BYTES
export type OriginalStart=Verification & {operation:'begin'|'recover'}
export type OriginalPart=OriginalInspection & {partNumber:number;partBytes:number;partDigest:string}
export function validOriginalStart(v:OriginalStart){
  if(!v||typeof v!=='object'||!['begin','recover'].includes(v.operation))return false
  const {operation,...input}=v
  return validInspection({...input,uploadId:'start',operation:'identity'})&&
    Object.keys(v).sort().join(',')==='assetId,buildProjectId,byteLength,operation,ownerId,sha256,writeId'&&
    v.byteLength<=PRIVATE_ORIGINAL_PART_BYTES*PRIVATE_ORIGINAL_MAX_PARTS
}
export function validOriginalPart(v:OriginalPart){
  if(!v||typeof v!=='object')return false
  const {partNumber,partBytes,partDigest,...input}=v
  return validInspection({...input,operation:'identity'})&&
    Object.keys(v).sort().join(',')==='assetId,buildProjectId,byteLength,ownerId,partBytes,partDigest,partNumber,sha256,uploadId,writeId'&&
    Number.isSafeInteger(partNumber)&&partNumber>=1&&partNumber<=PRIVATE_ORIGINAL_MAX_PARTS&&
    Number.isSafeInteger(partBytes)&&partBytes>=1&&partBytes<=PRIVATE_ORIGINAL_PART_BYTES&&
    typeof partDigest==='string'&&/^[a-f0-9]{64}$/.test(partDigest)&&
    v.byteLength<=PRIVATE_ORIGINAL_PART_BYTES*PRIVATE_ORIGINAL_MAX_PARTS
}

export const catalogReadRoute='/v1/catalog/read' as const
export type CatalogRead={kind:'original'|'variant';ownerId:string;buildProjectId:string;key:string}
export function catalogReadLimit(kind:CatalogRead['kind']){
  return kind==='variant'?BUILD_MEDIA_OPTIMIZATION_MAX_BYTES:BUILD_MEDIA_LIMITS.imageBytes
}
export function catalogReadIdentity(v:CatalogRead){
  if(!v||typeof v!=='object'||Object.keys(v).sort().join(',')!=='buildProjectId,key,kind,ownerId'||
    !['original','variant'].includes(v.kind)||typeof v.key!=='string'||v.key.length>640)throw Error('STORAGE_CATALOG_INVALID')
  const [prefix,owner,project,assetId,sourceSha256,profileId,variantSha256,...extra]=v.key.split('/')
  const scope={ownerId:v.ownerId,buildProjectId:v.buildProjectId}
  // Also validates all scope/asset/source identity fields using the canonical contract.
  const original=buildMediaObjectKey(scope,assetId,sourceSha256)
  if(owner!==v.ownerId||project!==v.buildProjectId||extra.length)throw Error('STORAGE_CATALOG_INVALID')
  if(v.kind==='original'){
    if(v.key!==original)throw Error('STORAGE_CATALOG_INVALID')
    return {assetId,sourceSha256,profileId:'',sha256:sourceSha256}
  }
  buildMediaOptimizationProfile(profileId)
  if(prefix!=='project-media-variants'||typeof variantSha256!=='string'||!/^[a-f0-9]{64}$/.test(variantSha256)||
     v.key!==variantKey(owner,project,assetId,sourceSha256,profileId)+'/'+variantSha256)throw Error('STORAGE_CATALOG_INVALID')
  return {assetId,sourceSha256,profileId,sha256:variantSha256}
}

export const thumbnailReadRoute='/v1/thumbnail/read' as const
export const thumbnailWriteRoute='/v1/thumbnail/write' as const
export const thumbnailBytesMax=ZOEBUILD_RENDERER_LIMITS.projectThumbnailJpegBytes
export const thumbnailFrameMax=4+originalWriteMetadataMax+thumbnailBytesMax
export type ThumbnailRead={ownerId:string;buildProjectId:string;currentVersion:number;sourceVersion:number}
export type ThumbnailWrite=ThumbnailRead & {operationId:string;replace:boolean;sha256:string;byteLength:number}
export function validThumbnailRead(v:ThumbnailRead){
  return !!v&&typeof v==='object'&&Object.keys(v).sort().join(',')==='buildProjectId,currentVersion,ownerId,sourceVersion'&&
    typeof v.ownerId==='string'&&v.ownerId.length>0&&v.ownerId.length<=128&&typeof v.buildProjectId==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(v.buildProjectId)&&
    Number.isSafeInteger(v.currentVersion)&&Number.isSafeInteger(v.sourceVersion)&&v.sourceVersion>=1&&v.sourceVersion<=v.currentVersion&&v.currentVersion-v.sourceVersion<=3
}
export function validThumbnailWrite(v:ThumbnailWrite){
  if(!v||typeof v!=='object')return false
  const {operationId,replace,sha256,byteLength,...scope}=v
  return validThumbnailRead(scope)&&v.currentVersion===v.sourceVersion&&typeof replace==='boolean'&&typeof operationId==='string'&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operationId)&&
    typeof sha256==='string'&&/^[a-f0-9]{64}$/.test(sha256)&&Number.isSafeInteger(byteLength)&&byteLength>=16&&byteLength<=thumbnailBytesMax
}

// Publication objects are separately scoped, never accepted by catalog reads.
export const publicationReadRoute='/v1/publication/read' as const
export const publicationWriteRoute='/v1/publication/write' as const
export const publicationMetadataHeader='x-storage-publication'
export type PublicationScope={ownerId:string;buildProjectId:string;sourceVersion:number;operationId:string}
export type PublicationRead=PublicationScope & {key:string}
export type PublicationWrite=PublicationRead & {byteLength:number}
export function checkedPublication(v:PublicationRead|PublicationWrite,write:boolean){
  if(!v||typeof v!=='object'||Object.keys(v).sort().join(',')!==(write?'buildProjectId,byteLength,key,operationId,ownerId,sourceVersion':'buildProjectId,key,operationId,ownerId,sourceVersion')||
     typeof v.operationId!=='string'||! /^[A-Za-z0-9_-]{4,128}$/.test(v.operationId))throw Error('STORAGE_PUBLICATION_IDENTITY')
  const id=publicationIdentity(v.key)
  if(id.ownerId!==v.ownerId||id.buildProjectId!==v.buildProjectId||id.sourceVersion!==v.sourceVersion||
     (write&&!validPublicationLength((v as PublicationWrite).byteLength)))throw Error('STORAGE_PUBLICATION_IDENTITY')
  return id
}

// Signed operations are distinct to prevent cross-route replay. The key is
// parsed back into its canonical identity before looking up any journal.
export const objectRoutes={
  put:'/v1/buffered/put',read:'/v1/buffered/read',stream:'/v1/revision/stream',stat:'/v1/retained/stat'
} as const
export const objectMetadataHeader='x-storage-object'
export type BufferedWrite=CatalogRead & {byteLength:number;mimeType:string}
export type Measurement={ownerId:string;key:string;verifyDigest:boolean}
export function objectScope(key:string,expected?:CatalogRead['kind']):CatalogRead{
  const [,ownerId,buildProjectId]=key.split('/')
  const kind=expected??(key.startsWith('project-media-variants/')?'variant':'original')
  const scope={ownerId,buildProjectId,kind,key}
  catalogReadIdentity(scope)
  return scope
}
export function bufferedIdentity(input:BufferedWrite){
  const {byteLength,mimeType,...scope}=input
  const id=catalogReadIdentity(scope)
  if(!Number.isSafeInteger(byteLength)||byteLength<1||byteLength>(scope.kind==='variant'?BUILD_MEDIA_OPTIMIZATION_MAX_BYTES:ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)||
    typeof mimeType!=='string'||!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mimeType)||
    scope.kind==='variant'&&mimeType!==buildMediaOptimizationProfile(id.profileId).mimeType)throw Error('STORAGE_BUFFERED_INVALID')
  return id
}

import {thumbnailKey} from '@zoeskoul/storage-core/projectThumbnailIdentity'
export const retirementRoute='/v1/lifecycle/retire' as const
type Project={ownerId:string;buildProjectId:string}
export type Retirement=({action:'cancel'|'purge'}&OriginalInspection)|
  ({action:'stale';key:string}&Project)|({action:'thumbnail';operationId:string;sourceVersion:number}&Project)|
  ({action:'orphan';key:string;reviewId:string}&Project)
export function retirementKey(v:Retirement){
  function need(ok:unknown):asserts ok{if(!ok)throw Error('STORAGE_RETIREMENT_INVALID')}
  const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  need(v&&typeof v==='object'&&typeof v.ownerId==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(v.ownerId))
  const names=Object.keys(v).sort().join()
  if(v.action==='thumbnail'){
    need(names==='action,buildProjectId,operationId,ownerId,sourceVersion'&&uuid.test(v.operationId))
    return thumbnailKey({userId:v.ownerId,buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion})
  }
  if(v.action==='orphan'||v.action==='stale'){
    if(v.action==='orphan')need(names==='action,buildProjectId,key,ownerId,reviewId'&&uuid.test(v.reviewId))
    else need(names==='action,buildProjectId,key,ownerId')
    const id=v.action==='orphan'&&v.key.startsWith('published-artifacts/')?publicationIdentity(v.key):
      objectScope(v.key,v.action==='stale'?'original':'variant')
    need(id.ownerId===v.ownerId&&id.buildProjectId===v.buildProjectId)
    return v.key
  }
  const {action,...original}=v
  need((action==='cancel'||action==='purge')&&names==='action,assetId,buildProjectId,byteLength,ownerId,sha256,uploadId,writeId'&&validInspection({...original,operation:'identity'}))
  return buildMediaObjectKey({ownerId:v.ownerId,buildProjectId:v.buildProjectId},v.assetId,v.sha256)
}
