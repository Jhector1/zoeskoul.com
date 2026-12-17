import {isShopifyProductPageMethod,validContentInput,type ShopifyProductPageMethod} from "../commerce/shopifyContentContract";
export type ShopifyAdminDiscoveryMethod="files.list"|"definitions.list";
export type ShopifyStorefrontDiscoveryMethod=ShopifyProductPageMethod|"collections.list";
export type ShopifyDiscoveryMethod=ShopifyAdminDiscoveryMethod|ShopifyStorefrontDiscoveryMethod;
export type ShopifyDiscoveryAction=Readonly<{path:string;query:string}>;
export const SHOPIFY_DISCOVERY_PAGE_SIZE=5;
export function isShopifyStorefrontDiscovery(method:unknown):method is ShopifyStorefrontDiscoveryMethod{return method==="collections.list"||isShopifyProductPageMethod(method);}
export function parseShopifyDiscoveryAction(action:ShopifyDiscoveryAction):{method:ShopifyDiscoveryMethod;input:{first:number;after:string|null;handle?:string;query?:string}}|null{
 if(typeof action.query!=="string"||action.query.length>2048||/[\x00-\x1f\x7f]/.test(action.query))return null;
 const method=action.path;
 if(method!=="files.list"&&method!=="definitions.list"&&!isShopifyStorefrontDiscovery(method))return null;
 if(method==="collections.products"||method==="products.search"){
  let raw:unknown;try{raw=JSON.parse(action.query);}catch{return null;}
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
  const selector=method==="collections.products"?"handle":"query",v=raw as Record<string,unknown>;
  if(Object.keys(v).some(k=>k!==selector&&k!=="after")||!validContentInput(method,v))return null;
  return {method,input:{first:SHOPIFY_DISCOVERY_PAGE_SIZE,after:(v.after??null) as string|null,[selector]:v[selector] as string}};
 }
 const input={first:SHOPIFY_DISCOVERY_PAGE_SIZE,after:action.query||null};
 return validContentInput(method,input)?{method,input}:null;
}
/** Canonical selector and cursor identity. A cursor observed for one search or
 * collection cannot be replayed for another. Reject equivalent duplicate JSON
 * encodings too; the model cannot spend a second read by reordering keys. */
export function shopifyDiscoveryActionIdentity(action:ShopifyDiscoveryAction):string|null{
 const parsed=parseShopifyDiscoveryAction(action);return parsed?JSON.stringify(parsed):null;
}
export function shopifyDiscoveryCursorObserved(action:ShopifyDiscoveryAction,observations:readonly Readonly<{action:string;arguments:Record<string,unknown>;response:unknown}>[]):boolean{
 const parsed=parseShopifyDiscoveryAction(action);if(!parsed)return false;
 if(parsed.input.after===null)return true;
 return observations.some(o=>{
  if(o.action!=="shopify_discover"||typeof o.arguments.path!=="string"||typeof o.arguments.query!=="string")return false;
  const before=parseShopifyDiscoveryAction({path:o.arguments.path,query:o.arguments.query});
  return before?.method===parsed.method&&before.input.handle===parsed.input.handle&&before.input.query===parsed.input.query&&before.input.after!==parsed.input.after&&!!o.response&&typeof o.response==="object"&&"nextCursor" in o.response&&o.response.nextCursor===parsed.input.after;
 });
}
function record(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("SHOPIFY_DISCOVERY_INVALID");return v as Record<string,unknown>;}
function key(v:unknown):string{if(typeof v!=="string"||!(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/).test(v))throw Error("SHOPIFY_DISCOVERY_INVALID");return v;}
function cdn(v:unknown):string|null{if(typeof v!=="string"||v.length>2048)return null;try{const u=new URL(v);return u.protocol==="https:"&&u.hostname==="cdn.shopify.com"&&!u.username&&!u.password&&!u.port&&!u.hash&&(u.pathname.startsWith("/s/files/")||u.pathname.startsWith("/videos/"))&&[...u.searchParams].every(([k,val])=>k==="v"&&/^\d{1,20}$/.test(val))?v:null;}catch{return null;}}
function discoveryPage(value:unknown):{nodes:unknown[];nextCursor:string|null}{
 const v=record(value),page=record(v.pageInfo);
 if(!Array.isArray(v.nodes)||v.nodes.length>SHOPIFY_DISCOVERY_PAGE_SIZE||typeof page.hasNextPage!=="boolean"||!(page.endCursor===null||typeof page.endCursor==="string"&&page.endCursor.length>0&&page.endCursor.length<=1024&&!/[\x00-\x1f\x7f]/.test(page.endCursor))||page.hasNextPage&&(!page.endCursor||!v.nodes.length))throw Error("SHOPIFY_DISCOVERY_INVALID");
 return {nodes:v.nodes,nextCursor:page.hasNextPage?page.endCursor as string:null};
}
/** Model/checkpoint evidence only. Never pass raw provider data, values, names, alt text or credentials. */
export function projectShopifyDiscovery(method:ShopifyDiscoveryMethod,value:unknown){
 if(isShopifyStorefrontDiscovery(method))return projectStorefrontDiscovery(method,value);
 const {nodes:rawNodes,nextCursor}=discoveryPage(value);
 const nodes=rawNodes.flatMap<Record<string,unknown>>((raw:unknown)=>{
  const n=record(raw);
  if(method==="definitions.list"){
   if(!Array.isArray(n.fields)||n.fields.length>128)throw Error("SHOPIFY_DISCOVERY_INVALID");
   return [{type:key(n.type),fields:n.fields.slice(0,24).map((raw:unknown)=>{const f=record(raw);if(typeof f.required!=="boolean")throw Error("SHOPIFY_DISCOVERY_INVALID");return {key:key(f.key),type:key(f.type),required:f.required};}),fieldsTruncated:n.fields.length>24}];
  }
  if(n.status!=="READY"||typeof n.id!=="string"||!/^gid:\/\/shopify\/(MediaImage|Video)\/[0-9]{1,30}$/.test(n.id))return [];
  const image=n.image==null?null:record(n.image),sources=Array.isArray(n.sources)?n.sources.slice(0,20).map(record):[];
  const url=cdn(image?.url??n.url??sources.find(s=>s.mimeType==="video/mp4")?.url);
  return url?[{id:n.id,url}]:[];
 });
 const result={source:"owner-authorized-shopify-discovery",visibility:"not-storefront-publication-evidence",nodes,nextCursor};
 if(new TextEncoder().encode(JSON.stringify(result)).length>24576)throw Error("SHOPIFY_DISCOVERY_PAGE_TOO_LARGE");
 return result;
}

/** Public Storefront observations are projected to route identifiers and
 * availability facts, not raw merchant titles, copy, tokens or checkout URLs. */
function projectStorefrontDiscovery(method:ShopifyStorefrontDiscoveryMethod,value:unknown){
 const source="owner-authorized-shopify-storefront-discovery",visibility="storefront-read-observed-not-browser-or-publication-evidence";
 if(value===null&&method==="collections.products")return {source,visibility,nodes:[],availability:"not-found",nextCursor:null};
 const {nodes:rawNodes,nextCursor}=discoveryPage(value);
 const handle=(raw:unknown)=>{if(typeof raw!=="string"||raw.length>256||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw))throw Error("SHOPIFY_DISCOVERY_INVALID");return raw;};
 const nodes=rawNodes.map(raw=>{
  const n=record(raw);
  if(method==="collections.list")return {handle:handle(n.handle),hasImage:n.image!=null&&typeof record(n.image).url==="string"&&!!record(n.image).url};
  if(!Array.isArray(n.variants)||!n.variants.length||n.variants.length>100)throw Error("SHOPIFY_DISCOVERY_INVALID");
  const available=n.variants.map(raw=>{const variant=record(raw);if(typeof variant.availableForSale!=="boolean")throw Error("SHOPIFY_DISCOVERY_INVALID");return variant.availableForSale;});
  return {slug:handle(n.slug),variantCount:available.length,availableVariantCount:available.filter(Boolean).length,hasImage:typeof n.imageUrl==="string"&&!!n.imageUrl};
 });
 const identities=nodes.map(n=>"slug" in n?n.slug:n.handle);if(new Set(identities).size!==nodes.length)throw Error("SHOPIFY_DISCOVERY_INVALID");
 return {source,visibility,nodes,availability:nodes.length?"populated":"empty",nextCursor};
}
