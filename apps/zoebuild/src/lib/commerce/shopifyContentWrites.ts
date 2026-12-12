import "server-only";
import {object,array,string} from "./shopifyStorefrontDomain";
export type WriteMethod="definitions.create"|"entries.create"|"entries.update"|"productMetafields.set";
export type WriteRequest={method:WriteMethod;shop:string;input:Record<string,unknown>;confirmed:true};
const methods:readonly WriteMethod[]=["definitions.create","entries.create","entries.update","productMetafields.set"];
const shopPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
const rec=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:Record<string,unknown>,keys:readonly string[])=>Object.keys(x).every(k=>keys.includes(k));
const text=(x:unknown,max:number,min=1):x is string=>typeof x==="string"&&x.length>=min&&x.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(x);
const key=(x:unknown,min=2,max=64):x is string=>typeof x==="string"&&x.length>=min&&x.length<=max&&/^[a-zA-Z0-9_-]+$/.test(x);
const gid=(x:unknown,type:string)=>typeof x==="string"&&new RegExp(`^gid://shopify/${type}/[0-9]{1,30}$`).test(x);
const types=["single_line_text_field","multi_line_text_field","rich_text_field","number_integer","number_decimal","boolean","date","date_time","url","file_reference","json"];
const fieldType=(x:unknown)=>typeof x==="string"&&types.includes(x);
function fields(x:unknown):x is {key:string;value:string}[]{return Array.isArray(x)&&x.length>=1&&x.length<=24&&x.every(v=>rec(v)&&exact(v,["key","value"])&&key(v.key)&&text(v.value,16384,0))&&new Set(x.map(v=>v.key)).size===x.length;}
function valid(method:WriteMethod,i:Record<string,unknown>):boolean{
 switch(method){
 case "definitions.create":return exact(i,["type","name","fieldDefinitions","publicRead"])&&key(i.type,3,64)&&text(i.name,128)&&typeof i.publicRead==="boolean"&&Array.isArray(i.fieldDefinitions)&&i.fieldDefinitions.length>=1&&i.fieldDefinitions.length<=24&&i.fieldDefinitions.every(f=>rec(f)&&exact(f,["key","name","type","required"])&&key(f.key)&&text(f.name,128)&&fieldType(f.type)&&typeof f.required==="boolean")&&new Set(i.fieldDefinitions.map(f=>f.key)).size===i.fieldDefinitions.length;
 case "entries.create":return exact(i,["type","handle","fields"])&&key(i.type,3,64)&&key(i.handle,2,128)&&fields(i.fields);
 case "entries.update":return exact(i,["id","fields","expectedFields"])&&gid(i.id,"Metaobject")&&fields(i.fields)&&fields(i.expectedFields)&&i.fields.length===i.expectedFields.length&&i.fields.every(f=>(i.expectedFields as {key:string;value:string}[]).some(e=>e.key===f.key));
 case "productMetafields.set":return exact(i,["ownerId","namespace","key","type","value","compareDigest"])&&gid(i.ownerId,"Product")&&key(i.namespace,3,64)&&key(i.key)&&fieldType(i.type)&&text(i.value,16384,0)&&(i.compareDigest===null||text(i.compareDigest,256));
 }
}
export function parseShopifyContentWrite(value:unknown):WriteRequest|null{
 if(!rec(value)||!exact(value,["method","shop","input","confirmed"])||value.confirmed!==true||typeof value.shop!=="string"||!shopPattern.test(value.shop)||!methods.includes(value.method as WriteMethod)||!rec(value.input))return null;
 if(!valid(value.method as WriteMethod,value.input))return null;
 return {method:value.method as WriteMethod,shop:value.shop,input:value.input,confirmed:true};
}
type Execute=(document:string,variables:Record<string,unknown>,scope:string)=>Promise<Record<string,unknown>>;
export async function writeShopifyAdminContent(execute:Execute,request:WriteRequest){
 const parsed=parseShopifyContentWrite(request);if(!parsed)throw new Error("SHOPIFY_CONTENT_INPUT_INVALID");
 const i=parsed.input;let data:Record<string,unknown>,payload:string,result:string;
 switch(parsed.method){
 case "definitions.create":{
 payload="metaobjectDefinitionCreate";result="metaobjectDefinition";
 const definition={type:i.type,name:i.name,fieldDefinitions:i.fieldDefinitions,access:{storefront:i.publicRead?"PUBLIC_READ":"NONE"},capabilities:{publishable:{enabled:true}}};
 data=await execute(`mutation ZoeDefinitionCreate($definition:MetaobjectDefinitionCreateInput!){metaobjectDefinitionCreate(definition:$definition){metaobjectDefinition{id type name} userErrors{code}}}`,{definition},"write_metaobject_definitions");break;
 }
 case "entries.create":{
 payload="metaobjectCreate";result="metaobject";
 const metaobject={type:i.type,handle:i.handle,fields:i.fields,capabilities:{publishable:{status:"DRAFT"}}};
 data=await execute(`mutation ZoeEntryCreate($metaobject:MetaobjectCreateInput!){metaobjectCreate(metaobject:$metaobject){metaobject{id type handle capabilities{publishable{status}}} userErrors{code}}}`,{metaobject},"write_metaobjects");break;
 }
 case "entries.update":{
 const existing=await execute(`query ZoeEntryBeforeUpdate($id:ID!){metaobject(id:$id){id fields{key value}}}`,{id:i.id},"read_metaobjects");
 const entry=object(existing.metaobject);const current=array(entry.fields,128).map(object);if(entry.id!==i.id||!(i.expectedFields as {key:string;value:string}[]).every(f=>current.some(c=>c.key===f.key&&c.value===f.value)))throw new Error("SHOPIFY_CONTENT_CONFLICT");
 payload="metaobjectUpdate";result="metaobject";
 data=await execute(`mutation ZoeEntryUpdate($id:ID!,$metaobject:MetaobjectUpdateInput!){metaobjectUpdate(id:$id,metaobject:$metaobject){metaobject{id type handle} userErrors{code}}}`,{id:i.id,metaobject:{fields:i.fields}},"write_metaobjects");break;
 }
 case "productMetafields.set":{
 payload="metafieldsSet";result="metafields";
 data=await execute(`mutation ZoeProductMetafieldSet($metafields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$metafields){metafields{id namespace key compareDigest} userErrors{code}}}`,{metafields:[i]},"write_products");break;
 }
 }
 const p=object(data[payload]);const errors=array(p.userErrors,25);if(errors.length)throw new Error("SHOPIFY_CONTENT_PROVIDER_REJECTED");
 if(result==="metafields"){const a=array(p[result],1);if(a.length!==1)throw new Error("SHOPIFY_CONTENT_OUTCOME_UNKNOWN");const m=object(a[0]);if(m.namespace!==i.namespace||m.key!==i.key)throw new Error("SHOPIFY_CONTENT_OUTCOME_UNKNOWN");return {id:string(m.id,256),namespace:string(m.namespace,64),key:string(m.key,64),compareDigest:string(m.compareDigest,256)};}
 const m=object(p[result]);if(parsed.method==="entries.create"&&object(object(m.capabilities).publishable).status!=="DRAFT")throw new Error("SHOPIFY_CONTENT_OUTCOME_UNKNOWN");if(parsed.method==="definitions.create"&&m.type!==i.type||parsed.method==="entries.create"&&(m.type!==i.type||m.handle!==i.handle)||parsed.method==="entries.update"&&m.id!==i.id)throw new Error("SHOPIFY_CONTENT_OUTCOME_UNKNOWN");
 return {id:string(m.id,256),type:string(m.type,128),...(result==="metaobject"?{handle:string(m.handle,256)}:{name:string(m.name,128)})};
}
