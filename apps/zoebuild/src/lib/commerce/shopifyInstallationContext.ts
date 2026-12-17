import "server-only";
import {createHmac,timingSafeEqual,randomBytes} from "node:crypto";
import {isIP} from "node:net";
export const SHOPIFY_INSTALL_COOKIE="__Host-zoebuild-shopify-install";
export const SHOPIFY_INSTALL_TTL=900;
export type ShopifyInstallContext=Readonly<{projectId:string;sessionHash:string;environment:"test"|"live";executionId:string|null;expiresAt:number;nonce:string;contentAccess:boolean;metaobjectWriteAccess:boolean;productMetadataAccess:boolean;filePublishAccess:boolean}>;
export type ShopifyInstallationAudience=Readonly<{origin:string;environment:"test"|"live";development:boolean}>;
/** A Dev Dashboard selector is a developer test entry point, never a public merchant install URL. */
export function shopifyInstallationUrl(raw:string|undefined,clientId:string|undefined,audience?:ShopifyInstallationAudience):string|null{
 if(!raw||!clientId)return null;
 try{const u=new URL(raw);if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash)return null;
 if(u.hostname==="apps.shopify.com"&&/^\/[a-z0-9][a-z0-9-]*\/?$/.test(u.pathname)&&!u.search)return u.href;
 if(u.hostname==="admin.shopify.com"&&/^\/(?:store\/[a-z0-9-]+\/)?oauth\/install_custom_app$/.test(u.pathname)&&u.searchParams.getAll("client_id").length===1&&u.searchParams.get("client_id")===clientId)return u.href;
 if(u.hostname==="admin.shopify.com"&&u.pathname==="/"&&audience?.development===true&&audience.environment==="test"){
  const editor=new URL(audience.origin);
  if(editor.protocol!=="https:"||editor.username||editor.password||editor.port||editor.pathname!=="/"||editor.search||editor.hash||!(editor.hostname==="localhost"||editor.hostname.endsWith(".localhost")))return null;
  const params=u.searchParams;
  if([...params.keys()].sort().join(",")!=="no_redirect,organization_id,redirect"||params.get("no_redirect")!=="true"||!/^\d{1,20}$/.test(params.get("organization_id")??""))return null;
  const target=params.get("redirect")??"";
  // Exact relative path and single app identity. No nested redirect, origin, or arbitrary query.
  if(target!==`/oauth/redirect_from_developer_dashboard?client_id=${clientId}`||! /^[A-Za-z0-9_-]{1,128}$/.test(clientId))return null;
  return u.href;
 }
 return null;}catch{return null;}
}
/** One server-owned policy for presentation, initiation, install and callback.
 * `test` is the private project-preview environment, NOT Shopify distribution.
 * A production editor still needs public distribution for preview merchants.
 * The configured listing is operator-reviewed; syntax alone is not Shopify approval.
 */
export function configuredShopifyInstallationUrl(origin:string,environment:"test"|"live",env:Readonly<NodeJS.ProcessEnv>=process.env):string|null{
 const clientId=env.ZOEBUILD_SHOPIFY_CLIENT_ID,secret=env.ZOEBUILD_SHOPIFY_CLIENT_SECRET;
 if(!clientId?.trim()||clientId!==clientId.trim()||!secret?.trim()||secret!==secret.trim())return null;
 const development=env.NODE_ENV==="development";
 try{
  const editor=new URL(origin);
  if(editor.protocol!=="https:"||editor.username||editor.password||editor.port||editor.pathname!=="/"||editor.search||editor.hash)return null;
  const url=shopifyInstallationUrl(env.ZOEBUILD_SHOPIFY_INSTALL_URL,clientId,{origin,environment,development});
  if(!url)return null;
  if(development||env.NODE_ENV==="test")return url;
  if(env.NODE_ENV!=="production"||env.ZOEBUILD_SHOPIFY_OAUTH_ROUTES_ENABLED!=="true")return null;
  const host=editor.hostname;
  if(isIP(host)||!host.includes(".")||host.endsWith(".")||/(^|\.)(localhost|local|internal|test|invalid|example)$/.test(host))return null;
  return new URL(url).hostname==="apps.shopify.com"?url:null;
 }catch{return null;}
}
function signature(payload:string,secret:string){if(!secret)throw Error("SHOPIFY_INSTALL_UNAVAILABLE");return createHmac("sha256",secret).update("zoebuild-shopify-install-v1:"+payload).digest();}
export function sealShopifyInstallContext(input:Omit<ShopifyInstallContext,"expiresAt"|"nonce">,secret:string,now=Date.now()){
 const payload=Buffer.from(JSON.stringify({...input,expiresAt:now+SHOPIFY_INSTALL_TTL*1000,nonce:randomBytes(24).toString("hex")})).toString("base64url");return payload+"."+signature(payload,secret).toString("base64url");
}
export function openShopifyInstallContext(value:string|undefined,secret:string,sessionHash:string|null,now=Date.now()):ShopifyInstallContext{
 if(!value||value.length>2048||!sessionHash||!secret)throw Error("SHOPIFY_INSTALL_CONTEXT_INVALID");
 const parts=value.split(".");if(parts.length!==2||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)))throw Error("SHOPIFY_INSTALL_CONTEXT_INVALID");
 const [payload,tag]=parts as [string,string],actual=Buffer.from(tag,"base64url"),expected=signature(payload,secret);
 if(actual.length!==expected.length||!timingSafeEqual(actual,expected))throw Error("SHOPIFY_INSTALL_CONTEXT_INVALID");
 const c=JSON.parse(Buffer.from(payload,"base64url").toString("utf8")) as ShopifyInstallContext;
 if(!c||! /^[A-Za-z0-9_-]{1,48}$/.test(c.projectId)||! /^[a-f0-9]{64}$/.test(c.sessionHash)||c.sessionHash!==sessionHash||!(c.executionId===null||typeof c.executionId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(c.executionId))||(c.environment!=="test"&&c.environment!=="live")||!Number.isSafeInteger(c.expiresAt)||c.expiresAt<=now||c.expiresAt>now+SHOPIFY_INSTALL_TTL*1000||! /^[a-f0-9]{48}$/.test(c.nonce)||![c.contentAccess,c.metaobjectWriteAccess,c.productMetadataAccess,c.filePublishAccess].every(v=>typeof v==="boolean"))throw Error("SHOPIFY_INSTALL_CONTEXT_INVALID");
 return c;
}
export const shopifyInstallCookieOptions={httpOnly:true,secure:true,sameSite:"lax" as const,path:"/",maxAge:SHOPIFY_INSTALL_TTL};
