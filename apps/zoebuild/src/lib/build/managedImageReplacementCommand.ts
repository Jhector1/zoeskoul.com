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
 return supportsOriginalImageReplacement(mimeType)||mimeType==="image/avif"?"image":mimeType==="video/mp4"?"video":isWebsiteLibraryFileMime(mimeType)?"file":null;
}
export function supportsOriginalMediaReplacement(mimeType:string):boolean {
 return supportsOriginalImageReplacement(mimeType)||replacementMediaKind(mimeType)==="video"||isWebsiteLibraryFileMime(mimeType);
}
export const IMAGE_REPLACEMENT_ASSET=/^asset_[a-f0-9]{32}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HEX=/^[a-f0-9]{64}$/;
export type ImageReplacementCommand=Readonly<{operationId:string;baseVersion:number;sourceAssetId:string;replacementAssetId:string}>;
export type ImageReplacementRecord=ImageReplacementCommand&Readonly<{kind:typeof IMAGE_REPLACEMENT_PROVIDER;ownerId:string;sourceSha256:string;replacementSha256:string;sourceUpdatedAt:string;replacementUpdatedAt:string;attemptId:string|null}>;
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
export const isReplacementOperationId=(v:unknown):v is string=>typeof v==="string"&&UUID.test(v);
export function parseImageReplacementCommand(value:unknown):ImageReplacementCommand|null{
 const v=object(value);
 if(!v||Object.keys(v).sort().join(",")!=="baseVersion,operationId,replacementAssetId,sourceAssetId"||!isReplacementOperationId(v.operationId)||typeof v.baseVersion!=="number"||!Number.isSafeInteger(v.baseVersion)||v.baseVersion<1||v.baseVersion>=2147483647||typeof v.sourceAssetId!=="string"||typeof v.replacementAssetId!=="string"||!IMAGE_REPLACEMENT_ASSET.test(v.sourceAssetId)||!IMAGE_REPLACEMENT_ASSET.test(v.replacementAssetId)||v.sourceAssetId===v.replacementAssetId)return null;
 return {operationId:v.operationId,baseVersion:v.baseVersion,sourceAssetId:v.sourceAssetId,replacementAssetId:v.replacementAssetId};
}
export function parseImageReplacementRecord(value:unknown):ImageReplacementRecord|null{
 const v=object(value);if(!v||Object.keys(v).sort().join(",")!=="attemptId,baseVersion,kind,operationId,ownerId,replacementAssetId,replacementSha256,replacementUpdatedAt,sourceAssetId,sourceSha256,sourceUpdatedAt")return null;
 const c=parseImageReplacementCommand({operationId:v.operationId,baseVersion:v.baseVersion,sourceAssetId:v.sourceAssetId,replacementAssetId:v.replacementAssetId});
 if(!c||v.kind!==IMAGE_REPLACEMENT_PROVIDER||typeof v.ownerId!=="string"||!/^[A-Za-z0-9_-]{4,128}$/.test(v.ownerId)||typeof v.sourceSha256!=="string"||!HEX.test(v.sourceSha256)||typeof v.replacementSha256!=="string"||!HEX.test(v.replacementSha256)||v.sourceSha256===v.replacementSha256||typeof v.sourceUpdatedAt!=="string"||!Number.isFinite(Date.parse(v.sourceUpdatedAt))||typeof v.replacementUpdatedAt!=="string"||!Number.isFinite(Date.parse(v.replacementUpdatedAt))||(v.attemptId!==null&&!isReplacementOperationId(v.attemptId)))return null;
 return {...c,kind:IMAGE_REPLACEMENT_PROVIDER,ownerId:v.ownerId,sourceSha256:v.sourceSha256,replacementSha256:v.replacementSha256,sourceUpdatedAt:v.sourceUpdatedAt,replacementUpdatedAt:v.replacementUpdatedAt,attemptId:v.attemptId};
}
export function sameImageReplacementCommand(a:ImageReplacementCommand,b:ImageReplacementCommand):boolean{
 return a.operationId===b.operationId&&a.baseVersion===b.baseVersion&&a.sourceAssetId===b.sourceAssetId&&a.replacementAssetId===b.replacementAssetId;
}
export type ImageReplacementStatus=Readonly<{operationId:string;sourceAssetId:string;replacementAssetId:string;baseVersion:number;state:"queued"|"running"|"succeeded"|"failed"|"canceled";code:string|null;sourceVersion:number|null}>;
