import {parseZoeMediaPreviewReference,hasSavedZoeMediaPreviewReference,type ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";
export type ZoeVideoPlacementUsage="video-inline"|"video-background";
export type ZoeImagePlacementUsage="image-card"|"image-hero";
export type ZoeReferencePlacementUsage=ZoeVideoPlacementUsage|ZoeImagePlacementUsage;
export function isZoeImagePlacementUsage(value:unknown):value is ZoeImagePlacementUsage {
  return value==="image-card"||value==="image-hero";
}
export function isZoeReferencePlacementUsage(value:unknown):value is ZoeReferencePlacementUsage {
  return isZoeImagePlacementUsage(value)||isZoeVideoPlacementUsage(value);
}
export function isZoeVideoPlacementUsage(value:unknown):value is ZoeVideoPlacementUsage {
  return value==="video-inline"||value==="video-background";
}
const profiles={"image-card":["image-card-v1"],"image-hero":["image-hero-v1"],"video-inline":["video-desktop-v1","video-mobile-v1","video-poster-v1"],"video-background":["video-background-mobile-v1","video-poster-v1"]} as const;
export function zoeVideoPlacementProfiles(usage:ZoeVideoPlacementUsage){
  if(!isZoeVideoPlacementUsage(usage))throw Error("MEDIA_PLACEMENT_REFERENCE_INVALID");
  return profiles[usage];
}
const fail=():never=>{throw Error("MEDIA_PLACEMENT_REFERENCE_INVALID");};
export function readZoeReferencePlacementReferences(assetId:string,usage:unknown,paths:unknown):ZoeMediaPreviewReference[] {
  if(!isZoeReferencePlacementUsage(usage)||!Array.isArray(paths)||paths.length!==profiles[usage].length)return fail();
  return Array.from(paths,(path,i)=>{
    const ref=typeof path==="string"?parseZoeMediaPreviewReference(path):null;
    if(!ref||ref.assetId!==assetId||ref.profileId!==profiles[usage][i])return fail();
    return ref;
  });
}
export function makeZoeReferencePlacementReferences(assetId:string,usage:ZoeReferencePlacementUsage,variants:readonly {sourceAssetId:string;profileId:string;sha256:string}[]):ZoeMediaPreviewReference[] {
  if(variants.some(v=>v.sourceAssetId!==assetId))return fail();
  return readZoeReferencePlacementReferences(assetId,usage,variants.map(v=>`__zoebuild_media/v1/${assetId}/${v.profileId}/${v.sha256}.${v.profileId==="video-poster-v1"?"jpg":v.profileId.startsWith("image-")?"webp":"mp4"}`));
}
export function assertZoeReferencePlacementReferences(workspace:unknown,refs:readonly ZoeMediaPreviewReference[]):void {
  if(!refs.length||!refs.every(ref=>hasSavedZoeMediaPreviewReference(workspace,ref)))throw Error("MEDIA_PLACEMENT_REFERENCE_MISSING");
}

// Compatibility exports for existing video-only callers.
export function readZoeVideoPlacementReferences(assetId:string,usage:unknown,paths:unknown):ZoeMediaPreviewReference[] {
  if(!isZoeVideoPlacementUsage(usage))return fail();
  return readZoeReferencePlacementReferences(assetId,usage,paths);
}
export function makeZoeVideoPlacementReferences(assetId:string,usage:ZoeVideoPlacementUsage,variants:Parameters<typeof makeZoeReferencePlacementReferences>[2]):ZoeMediaPreviewReference[] {
  if(!isZoeVideoPlacementUsage(usage))return fail();
  return makeZoeReferencePlacementReferences(assetId,usage,variants);
}
export const assertZoeVideoPlacementReferences=assertZoeReferencePlacementReferences;
