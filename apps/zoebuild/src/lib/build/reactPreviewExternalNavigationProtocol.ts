import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
/** User-initiated native preview navigation. Checkout completion is receipt-only. */
export const NAVIGATION_INTENT=/^[a-f0-9]{32}$/;
export const CHECKOUT_TICKET=/^pco1\.[A-Za-z0-9_-]{40,8192}$/;
export const NAVIGATION_TTL_MS=timing.authorization.navigationTicketMs;
export const CHECKOUT_INTENT_HEADER="x-zoebuild-checkout-intent";
export const CHECKOUT_REDEEM_PATH="/api/build/commerce/preview-checkout";
export type NavigationPurpose="checkout"|"authentication"|"external";
export type NavigationFrameMessage=
 |Readonly<{kind:"zoebuild-navigation-reserve";intent:string;purpose:NavigationPurpose}>
 |Readonly<{kind:"zoebuild-navigation-abort";intent:string}>
 |Readonly<{kind:"zoebuild-navigation-checkout";intent:string;ticket:string}>
 |Readonly<{kind:"zoebuild-navigation-destination"|"zoebuild-navigation-open";intent:string;url:string}>;
/** Browser navigation only, never a server-side fetch. Reject literal/internal addresses and privileged origins. */
export function publicNavigationDestination(value:unknown,excludedOrigins:readonly string[]=[]):URL|null{
 if(typeof value!=="string"||!value||value.length>4096||value!==value.trim()||/[\\\x00-\x20\x7f]/.test(value))return null;
 try{
  const u=new URL(value),h=u.hostname;
  if(u.protocol!=="https:"||u.username||u.password||u.port||!h.includes(".")||h.endsWith(".")||/^(?:\d+\.){3}\d+$/.test(h)||h.startsWith("[")||/\.(?:localhost|local|internal|test|invalid|example|onion|lan|home|corp)$/.test(h))return null;
  for(const origin of excludedOrigins){
   if(u.origin===origin)return null;
   const source=new URL(origin).hostname;
   if(source.startsWith("p-")){
    const zone=source.slice(source.indexOf(".")+1);
    if(h===zone||h.endsWith("."+zone))return null;
   }
  }
  return u;
 }catch{return null;}
}
export function parseNavigationFrameMessage(data:unknown):NavigationFrameMessage|null{
 if(!data||typeof data!=="object"||Array.isArray(data))return null;
 const v=data as Record<string,unknown>,keys=Object.keys(v).sort().join(",");
 if(typeof v.intent!=="string"||!NAVIGATION_INTENT.test(v.intent))return null;
 if(v.kind==="zoebuild-navigation-reserve"&&keys==="intent,kind,purpose"&&(v.purpose==="checkout"||v.purpose==="authentication"||v.purpose==="external"))return {kind:v.kind,intent:v.intent,purpose:v.purpose};
 if(v.kind==="zoebuild-navigation-abort"&&keys==="intent,kind")return {kind:v.kind,intent:v.intent};
 if(v.kind==="zoebuild-navigation-checkout"&&keys==="intent,kind,ticket"&&typeof v.ticket==="string"&&CHECKOUT_TICKET.test(v.ticket))return {kind:v.kind,intent:v.intent,ticket:v.ticket};
 if((v.kind==="zoebuild-navigation-destination"||v.kind==="zoebuild-navigation-open")&&keys==="intent,kind,url"&&typeof v.url==="string"&&v.url.length<=4096)return {kind:v.kind,intent:v.intent,url:v.url};
 return null;
}

/** Fixed native gateway control path; not an application API. */
export const NATIVE_PREVIEW_HEALTH_PATH="/.well-known/zoebuild/health";
