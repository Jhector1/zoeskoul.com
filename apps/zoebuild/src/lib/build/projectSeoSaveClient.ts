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

type SeoPayload=ReturnType<typeof seoSavePayload>;

/** Only recognize a response if all requested fields, including the exact
 * selected asset (or removal), are already persisted. Never rebase a draft
 * onto someone else's edits. */
function seoReadbackMatches(payload:SeoPayload,actual:unknown):boolean{
 if(!actual||typeof actual!=="object"||Array.isArray(actual))return false;
 const row=actual as Record<string,unknown>,next=payload.next;
 if(typeof row.title!=="string"||row.title!==next.title.trim()||
  row.description!==(next.description===null?null:next.description.trim())||
  row.robots!==next.robots||row.sitemapEnabled!==next.sitemapEnabled)return false;
 if(payload.image){
  const match=typeof row.socialImagePath==="string"?/^\/images\/(asset_[a-f0-9]{32})\.(?:png|jpg|webp)$/.exec(row.socialImagePath):null;
  return match?.[1]===payload.image.assetId;
 }
 return row.socialImagePath===next.socialImagePath;
}

/** Retry the identical CAS request at most once after a transient transport
 * or service failure. The server can reuse a previously committed exact image
 * without changing a newer source head. If a response is lost after commit,
 * confirm via GET; never upload the file again or overwrite concurrent edits. */
export async function saveSeoWithRecovery(endpoint:string,payload:SeoPayload,transport:typeof fetch=fetch,delay:(ms:number)=>Promise<void>=ms=>new Promise(resolve=>setTimeout(resolve,ms))):Promise<Response>{
 const send=()=>transport(endpoint,{method:"PATCH",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
 let first:Response;
 try{first=await send();}catch{
  first=new Response(null,{status:503});
 }
 if(first.ok)return first;
 // Never retry rate limits or authorization, validation or ordinary CAS
 // conflicts. Only a 503/502/504 (or transport failure) is transient here.
 if(![502,503,504].includes(first.status))return first;
 await delay(250);
 let second:Response;
 try{second=await send();}catch{second=new Response(null,{status:503});}
 if(second.ok)return second;
 // The first attempt may have committed the settings but lost its response.
 // GET is read-only and the confirmed complete payload must match exactly.
 if([409,502,503,504].includes(second.status)){
  try{
   const readback=await transport(endpoint,{method:"GET",credentials:"same-origin",cache:"no-store"});
   const data=await readback.clone().json();
   if(readback.ok&&data?.ok===true&&Number.isSafeInteger(data.sourceVersion)&&
      data.sourceVersion>=(payload.image?.baseVersion??0)&&seoReadbackMatches(payload,data.settings))return readback;
  }catch{/* Return the original retry failure; preserve the user's draft. */}
 }
 return second;
}
