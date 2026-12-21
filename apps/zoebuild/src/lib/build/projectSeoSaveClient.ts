import type {ProjectSeoSettings} from "./projectSeoSettings";

export type SeoSaveMode="all"|"image"|"remove";

/** An image action must not silently save unrelated draft title/description edits. */
export function seoSavePayload(saved:ProjectSeoSettings,draft:ProjectSeoSettings,assetId:string|null,sourceVersion:number,mode:SeoSaveMode){
 const next=mode==="all"?draft:mode==="remove"?{...saved,socialImagePath:null}:saved;
 return {expected:saved,next,...(assetId&&mode!=="remove"?{image:{assetId,baseVersion:sourceVersion}}:{})};
}

/** Preserve unsaved fields while replacing the image with the confirmed server value. */
export function mergeSeoSaveResult(draft:ProjectSeoSettings,confirmed:ProjectSeoSettings,mode:SeoSaveMode):ProjectSeoSettings{
 return mode==="all"?confirmed:{...draft,socialImagePath:confirmed.socialImagePath};
}
