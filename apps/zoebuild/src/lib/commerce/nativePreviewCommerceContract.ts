/** Native application-origin commerce protocol. No credentials, hosts, GraphQL or provider selection. */
import {CONTENT_METHODS,isShopifyProductPageMethod,validContentInput,type ContentMethod} from "./shopifyContentContract";
export const NATIVE_PREVIEW_COMMERCE_PATH="/.well-known/zoebuild/commerce";
export const NATIVE_COMMERCE_METHODS=["products.list","products.get","cart.get","cart.add","cart.update","cart.remove","checkout.begin",...CONTENT_METHODS] as const;
export type NativeCommerceMethod=typeof NATIVE_COMMERCE_METHODS[number];
/** One closed runtime method set; candidate reads never acquire buyer powers. */
export function isNativeProductRead(method:unknown):boolean{return method==="products.list"||method==="products.get"||isShopifyProductPageMethod(method);}
export function isNativeCommerceRead(method:unknown):boolean{return isNativeProductRead(method)||CONTENT_METHODS.includes(method as ContentMethod);}
export function requiresNativeCommerceBuyer(method:NativeCommerceMethod):boolean{return !isNativeCommerceRead(method);}

const fields:Record<Exclude<NativeCommerceMethod,ContentMethod>,readonly string[]>={
 "products.list":["first"],"products.get":["id","slug"],"cart.get":["cartId"],"cart.add":["cartId","merchandiseId","quantity"],"cart.update":["cartId","merchandiseId","quantity"],"cart.remove":["cartId","merchandiseId"],"checkout.begin":["cartId"]};
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==="object"&&!Array.isArray(value);}
const text=(value:unknown):value is string=>typeof value==="string"&&value.length>0&&value.length<=512&&!/[\x00-\x1f\x7f]/.test(value)&&value===value.trim();
export function parseNativePreviewCommerce(value:unknown):{method:NativeCommerceMethod;input:Record<string,unknown>}|null{
 if(!record(value)||Object.keys(value).sort().join(",")!=="input,method"||typeof value.method!=="string"||!NATIVE_COMMERCE_METHODS.includes(value.method as NativeCommerceMethod)||!record(value.input))return null;
 const method=value.method as NativeCommerceMethod,input=value.input;
 if(CONTENT_METHODS.includes(method as ContentMethod))return validContentInput(method as ContentMethod,input)?{method,input}:null;
 if(Object.keys(input).some(key=>!fields[method as Exclude<NativeCommerceMethod,ContentMethod>].includes(key)))return null;
 if(method==="products.list"){
  if(input.first!==undefined&&!(Number.isSafeInteger(input.first)&&Number(input.first)>=1&&Number(input.first)<=25)&&!(typeof input.first==="string"&&/^(?:[1-9]|1[0-9]|2[0-5])$/.test(input.first)))return null;
 }else if(method==="products.get"){
  if(Object.keys(input).length!==1||!(text(input.id)||text(input.slug)))return null;
 }else{
  if(method!=="cart.add"&&!text(input.cartId))return null;
  if(method==="cart.add"&&input.cartId!=null&&!text(input.cartId))return null;
  if(["cart.add","cart.update","cart.remove"].includes(method)&&!text(input.merchandiseId))return null;
  if(["cart.add","cart.update"].includes(method)&&!(Number.isSafeInteger(input.quantity)&&Number(input.quantity)>=1&&Number(input.quantity)<=100))return null;
 }
 return {method,input};
}
