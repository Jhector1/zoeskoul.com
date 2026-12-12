import "server-only";
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from "node:crypto";
import {readBuildSecretMasterKeyFromEnvironment} from "@zoeskoul/platform-server/security/buildSecretStore";
import type {DurablePreviewGrantIdentity} from "@/lib/build/reactPreviewDevelopmentDurableGrant";
import type {CommerceCheckoutResult} from "./commerceRuntimeContracts";
import {NAVIGATION_INTENT, CHECKOUT_TICKET, NAVIGATION_TTL_MS, publicNavigationDestination} from "../build/reactPreviewExternalNavigationProtocol";

const PURPOSE=Buffer.from("zoebuild:native-preview:checkout-navigation:v1");
type Scope=DurablePreviewGrantIdentity&Readonly<{applicationOrigin:string;grantToken:string;intent:string}>;
type Claims=Scope&Readonly<{url:string;expiresAt:number}>;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const PREVIEW=/^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GRANT=/^dpg1\.[A-Za-z0-9_-]{43}$/;
const ORIGIN=/^https:\/\/p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9.-]+$/;
const reject=():never=>{throw new Error("COMMERCE_CHECKOUT_NAVIGATION_UNAVAILABLE");};
function scopeValid(s:Scope){return typeof s.userId==="string"&&ID.test(s.userId)&&typeof s.buildProjectId==="string"&&ID.test(s.buildProjectId)&&typeof s.previewId==="string"&&PREVIEW.test(s.previewId)&&Number.isSafeInteger(s.sourceVersion)&&s.sourceVersion>=1&&typeof s.applicationOrigin==="string"&&ORIGIN.test(s.applicationOrigin)&&typeof s.grantToken==="string"&&GRANT.test(s.grantToken)&&typeof s.intent==="string"&&NAVIGATION_INTENT.test(s.intent);}
function destination(value:unknown):string {
 const u=publicNavigationDestination(value);
 if(!u||u.hash||u.pathname==="/")return reject();
 return u.href;
}
function key(master:Uint8Array){if(master.byteLength!==32)return reject();return Buffer.from(hkdfSync("sha256",master,Buffer.alloc(0),PURPOSE,32));}
/** Prepare before mutation. Only this server-owned result of executePreviewCommerce may be sealed. */
export function prepareNativeCheckoutReceipt(scope:Scope,master=readBuildSecretMasterKeyFromEnvironment()){
 if(!scopeValid(scope))return reject();const derived=key(master);
 return (result:unknown,now=Date.now()):string=>{
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+NAVIGATION_TTL_MS)||!result||typeof result!=="object"||Array.isArray(result))return reject();
  const r=result as CommerceCheckoutResult;
  if((r.kind!=="hosted"&&r.kind!=="order")||(r.provider!=="shopify"&&r.provider!=="stripe"))return reject();
  const url=destination(r.url);
  // The existing Shopify adapter attests its exact shop/primary domain. Stripe has a fixed hosted origin.
  if(r.provider==="stripe"&&new URL(url).hostname!=="checkout.stripe.com")return reject();
  const claims:Claims={...scope,url,expiresAt:now+NAVIGATION_TTL_MS};
  const nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",derived,nonce);cipher.setAAD(PURPOSE);
  const ticket="pco1."+Buffer.concat([nonce,cipher.update(JSON.stringify(claims),"utf8"),cipher.final(),cipher.getAuthTag()]).toString("base64url");
  if(!CHECKOUT_TICKET.test(ticket))return reject();return ticket;
 };
}
export function readNativeCheckoutReceipt(ticket:unknown,master=readBuildSecretMasterKeyFromEnvironment(),now=Date.now()):Claims {
 try{
  if(typeof ticket!=="string"||!CHECKOUT_TICKET.test(ticket))return reject();
  const body=Buffer.from(ticket.slice(5),"base64url");if(body.length<29||body.toString("base64url")!==ticket.slice(5))return reject();
  const decipher=createDecipheriv("aes-256-gcm",key(master),body.subarray(0,12));decipher.setAAD(PURPOSE);decipher.setAuthTag(body.subarray(-16));
  const c=JSON.parse(Buffer.concat([decipher.update(body.subarray(12,-16)),decipher.final()]).toString("utf8")) as Claims;
  if(!c||Object.keys(c).sort().join(",")!=="applicationOrigin,buildProjectId,expiresAt,grantToken,intent,previewId,sourceVersion,url,userId"||!scopeValid(c)||!Number.isSafeInteger(c.expiresAt)||c.expiresAt<=now||c.expiresAt>now+NAVIGATION_TTL_MS||destination(c.url)!==c.url)return reject();
  return c;
 }catch{return reject();}
}
