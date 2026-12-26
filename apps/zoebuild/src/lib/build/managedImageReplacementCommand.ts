import {isWebsitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import {isWebsiteLibraryFileMime} from "@zoeskoul/build-application/project-file-types";
/** Shared, byte-free durable media replacement command contract. No browser
 * supplies source bytes, storage keys, variant profiles or verification evidence. */
export const IMAGE_REPLACEMENT_PROVIDER="zoebuild-managed-image-replacement-v1";
/** Supported exact-format original replacements. Derivative-only replacement
 * may still reuse other historical catalog profiles. Shared by admission and UI. */
export const ORIGINAL_IMAGE_REPLACEMENT_MIMES:readonly string[]=["image/png","image/jpeg","image/webp"];
export function supportsOriginalImageReplacement(mimeType:string):boolean{return ORIGINAL_IMAGE_REPLACEMENT_MIMES.includes(mimeType);}
/** Existing replacement pipeline uses catalog kind, not browser viewer kind.
 * AVIF remains derivative-only; other native file kinds are original-only. */
export function replacementMediaKind(mimeType:string):"image"|"video"|"file"|null {
 return supportsOriginalImageReplacement(mimeType)||mimeType==="image/avif"?"image":mimeType==="video/mp4"?"video":isWebsiteLibraryFileMime(mimeType)||isWebsitePassiveAssetMime(mimeType)?"file":null;
}
export function supportsOriginalMediaReplacement(mimeType:string):boolean {
 return replacementMediaKind(mimeType)!==null&&mimeType!=="image/avif";
}
export const IMAGE_REPLACEMENT_ASSET=/^asset_[a-f0-9]{32}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
export type ImageReplacementCommand=Readonly<{operationId:string;baseVersion:number;sourceAssetId:string;replacementAssetId:string}>;
// Preparation reads can be repeated; this budget never authorizes a paid
// optimizer dispatch or an uncertain source commit. Verification shares this
// durable budget only if its own dispatch recovery has not run.
export const IMAGE_REPLACEMENT_READ_MAX_RETRIES=2;
export const IMAGE_REPLACEMENT_READ_DEADLINE_MS=5*60_000;
export type ImageReplacementReadRecovery=Readonly<{retries:number;nextEligibleAt:number;deadlineAt:number;code?:string}>;
export function nextImageReplacementReadRecovery(previous:ImageReplacementReadRecovery|undefined,now:number):ImageReplacementReadRecovery|null{
 const retries=(previous?.retries??0)+1,deadlineAt=previous?.deadlineAt??now+IMAGE_REPLACEMENT_READ_DEADLINE_MS;
 const nextEligibleAt=now+30_000*2**(retries-1);
 return retries<=IMAGE_REPLACEMENT_READ_MAX_RETRIES&&nextEligibleAt<deadlineAt?{retries,nextEligibleAt,deadlineAt}:null;
}
export type ImageReplacementRecord=ImageReplacementCommand&Readonly<{kind:typeof IMAGE_REPLACEMENT_PROVIDER;ownerId:string;sourceSha256:string;replacementSha256:string;sourceUpdatedAt:string;replacementUpdatedAt:string;attemptId:string|null;verificationId?:string;supportSessionHash?:string;readRecovery?:ImageReplacementReadRecovery}>;
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
export const isReplacementOperationId=(v:unknown):v is string=>typeof v==="string"&&UUID.test(v);
export function parseImageReplacementCommand(value:unknown):ImageReplacementCommand|null{
 const v=object(value);
 if(!v||Object.keys(v).sort().join(",")!=="baseVersion,operationId,replacementAssetId,sourceAssetId"||!isReplacementOperationId(v.operationId)||typeof v.baseVersion!=="number"||!Number.isSafeInteger(v.baseVersion)||v.baseVersion<1||v.baseVersion>=2147483647||typeof v.sourceAssetId!=="string"||typeof v.replacementAssetId!=="string"||!IMAGE_REPLACEMENT_ASSET.test(v.sourceAssetId)||!IMAGE_REPLACEMENT_ASSET.test(v.replacementAssetId)||v.sourceAssetId===v.replacementAssetId)return null;
 return {operationId:v.operationId,baseVersion:v.baseVersion,sourceAssetId:v.sourceAssetId,replacementAssetId:v.replacementAssetId};
}
export function parseImageReplacementRecord(value:unknown):ImageReplacementRecord|null{
 const v=object(value);if(!v)return null;
 const supportSessionHash=v.supportSessionHash;
 if(Object.hasOwn(v,"supportSessionHash")&&(typeof supportSessionHash!=="string"||!HEX.test(supportSessionHash)))return null;
 if("verificationId" in v&&!isReplacementOperationId(v.verificationId))return null;
 const keys=Object.keys(v).filter(key=>key!=="supportSessionHash"&&key!=="verificationId").sort().join(","),baseKeys="attemptId,baseVersion,kind,operationId,ownerId,replacementAssetId,replacementSha256,replacementUpdatedAt,sourceAssetId,sourceSha256,sourceUpdatedAt";
 if(keys!==baseKeys&&keys!==baseKeys.replace("ownerId,","ownerId,readRecovery,"))return null;
 let readRecovery:ImageReplacementReadRecovery|undefined;
 if(Object.hasOwn(v,"readRecovery")){
  const r=object(v.readRecovery);
  if(!r||Object.keys(r).filter(k=>k!=="code").sort().join(",")!=="deadlineAt,nextEligibleAt,retries"||
     ("code" in r&&(typeof r.code!=="string"||!/^MANAGED_REPLACEMENT_VERIFY_[A-Z_]{1,64}$/.test(r.code)))||typeof r.retries!=="number"||!Number.isSafeInteger(r.retries)||r.retries<1||r.retries>IMAGE_REPLACEMENT_READ_MAX_RETRIES||typeof r.nextEligibleAt!=="number"||!Number.isSafeInteger(r.nextEligibleAt)||r.nextEligibleAt<1||typeof r.deadlineAt!=="number"||!Number.isSafeInteger(r.deadlineAt)||r.deadlineAt<=r.nextEligibleAt||r.deadlineAt-r.nextEligibleAt>IMAGE_REPLACEMENT_READ_DEADLINE_MS)return null;
  readRecovery={retries:r.retries,nextEligibleAt:r.nextEligibleAt,deadlineAt:r.deadlineAt,...(typeof r.code==="string"?{code:r.code}:{})};
 }
 const c=parseImageReplacementCommand({operationId:v.operationId,baseVersion:v.baseVersion,sourceAssetId:v.sourceAssetId,replacementAssetId:v.replacementAssetId});
 if(!c||v.kind!==IMAGE_REPLACEMENT_PROVIDER||typeof v.ownerId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(v.ownerId)||typeof v.sourceSha256!=="string"||!HEX.test(v.sourceSha256)||typeof v.replacementSha256!=="string"||!HEX.test(v.replacementSha256)||v.sourceSha256===v.replacementSha256||typeof v.sourceUpdatedAt!=="string"||!Number.isFinite(Date.parse(v.sourceUpdatedAt))||typeof v.replacementUpdatedAt!=="string"||!Number.isFinite(Date.parse(v.replacementUpdatedAt))||(v.attemptId!==null&&!isReplacementOperationId(v.attemptId)))return null;
 return {...c,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:v.ownerId,sourceSha256:v.sourceSha256,replacementSha256:v.replacementSha256,sourceUpdatedAt:v.sourceUpdatedAt,replacementUpdatedAt:v.replacementUpdatedAt,attemptId:v.attemptId,...(typeof v.verificationId==="string"?{verificationId:v.verificationId}:{}),...(typeof supportSessionHash==="string"?{supportSessionHash}:{}),...(readRecovery?{readRecovery}:{})};
}
export function sameImageReplacementCommand(a:ImageReplacementCommand,b:ImageReplacementCommand):boolean{
 return a.operationId===b.operationId&&a.baseVersion===b.baseVersion&&a.sourceAssetId===b.sourceAssetId&&a.replacementAssetId===b.replacementAssetId;
}
export type ImageReplacementStatus=Readonly<{operationId:string;sourceAssetId:string;replacementAssetId:string;baseVersion:number;state:"queued"|"running"|"succeeded"|"failed"|"canceled";code:string|null;sourceVersion:number|null}>;
