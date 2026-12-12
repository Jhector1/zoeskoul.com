import "server-only";
import {createShopifyStorefrontCatalog} from "./shopifyStorefrontCatalog";
import {object,array,string,optionalString,failDomain} from "./shopifyStorefrontDomain";
import type {createShopifyStorefrontGraphql} from "./shopifyStorefrontGraphql";
import {isShopifyProductPageMethod,validContentInput,type ContentMethod,type DiscoveryMethod} from "./shopifyContentContract";
const pageInfo="pageInfo { hasNextPage endCursor }";
const fieldSelection="key type value";
const storefrontFields=fieldSelection+" reference { __typename ... on MediaImage { image { url altText } } ... on GenericFile { url } }";
const sfQueries={
 "collections.list": ["collections",`query ZoeCollections($first:Int!,$after:String){collections(first:$first,after:$after){nodes{id handle title description image{url altText}} ${pageInfo}}}`],
 "metaobjects.list": ["metaobjects",`query ZoeMetaobjects($first:Int!,$after:String,$type:String!){metaobjects(first:$first,after:$after,type:$type){nodes{id handle type fields{${storefrontFields}}} ${pageInfo}}}`],
 "pages.list": ["pages",`query ZoePages($first:Int!,$after:String){pages(first:$first,after:$after){nodes{id handle title bodySummary} ${pageInfo}}}`],
 "blogs.list": ["blogs",`query ZoeBlogs($first:Int!,$after:String){blogs(first:$first,after:$after){nodes{id handle title} ${pageInfo}}}`],
} as const;
const adminQueries={
 "files.list":["files", "read_files",`query ZoeFiles($first:Int!,$after:String){files(first:$first,after:$after){nodes{__typename id alt fileStatus ... on MediaImage{image{url altText}} ... on GenericFile{url} ... on Video{sources{url mimeType}}} ${pageInfo}}}`],
 "definitions.list":["metaobjectDefinitions","read_metaobject_definitions",`query ZoeDefinitions($first:Int!,$after:String){metaobjectDefinitions(first:$first,after:$after){nodes{id name type fieldDefinitions{key name type{name} required}} ${pageInfo}}}`],
 "entries.list":["metaobjects","read_metaobjects",`query ZoeEntries($first:Int!,$after:String,$type:String!){metaobjects(first:$first,after:$after,type:$type){nodes{id handle type fields{${fieldSelection}}} ${pageInfo}}}`],
} as const;
function url(value:unknown){if(value==null)return null;const raw=string(value,2048);const u=new URL(raw);if(u.protocol!=="https:"||u.username||u.password||u.port)failDomain();return raw;}
function image(value:unknown){if(value==null)return null;const v=object(value);return {url:url(v.url),altText:optionalString(v.altText,512)};}
function reference(value:unknown){if(value==null)return null;const r=object(value);if(r.__typename==="MediaImage")return {kind:"image",image:image(r.image)};if(r.__typename==="GenericFile")return {kind:"file",url:url(r.url)};return null;}
function field(value:unknown,publicRead:boolean){const f=object(value);return {key:string(f.key,128),type:string(f.type,128),value:optionalString(f.value,32768),...(publicRead?{reference:reference(f.reference)}:{})};}
function page(data:unknown,map:(node:Record<string,unknown>)=>unknown){const v=object(data),p=object(v.pageInfo);if(typeof p.hasNextPage!=="boolean")failDomain();const endCursor=optionalString(p.endCursor,1024);if(p.hasNextPage&&!endCursor)failDomain();return {nodes:array(v.nodes,20).map(n=>map(object(n))),pageInfo:{hasNextPage:p.hasNextPage,endCursor}};}
function variables(input:Record<string,unknown>){return {first:input.first??10,after:input.after??null,...(input.type?{type:input.type}:{})};}
function entry(n:Record<string,unknown>,publicRead:boolean){return {id:string(n.id,256),handle:string(n.handle,256),type:string(n.type,128),fields:array(n.fields,128).map(f=>field(f,publicRead))};}
export async function readShopifyStorefrontContent(graphql:Pick<ReturnType<typeof createShopifyStorefrontGraphql>,"execute">,method:ContentMethod,input:Record<string,unknown>){
 if(!validContentInput(method,input))failDomain();
 if(isShopifyProductPageMethod(method))return createShopifyStorefrontCatalog(graphql).readProductPage(method,input);
 if(method==="metafields.get"){
 const data=await graphql.execute<Record<string,unknown>>({document:`query ZoeProductMetafield($id:ID!,$namespace:String!,$key:String!){product(id:$id){metafield(namespace:$namespace,key:$key){namespace ${storefrontFields}}}}`,variables:input,audience:{kind:"system"}});
 if(data.product==null)return null;const m=object(data.product).metafield;return m==null?null:{...field(m,true),namespace:string(object(m).namespace,128)};
 }
 const [name,document]=sfQueries[method];const data=await graphql.execute<Record<string,unknown>>({document,variables:variables(input),audience:{kind:"system"}});
 return page(data[name],n=>method==="metaobjects.list"?entry(n,true):{id:string(n.id,256),handle:string(n.handle,256),title:string(n.title,512),...(method==="collections.list"?{description:optionalString(n.description,8192),image:image(n.image)}:method==="pages.list"?{bodySummary:optionalString(n.bodySummary,8192)}:{})});
}
export async function readShopifyAdminDiscovery(execute:(document:string,variables:Record<string,unknown>,scope:string)=>Promise<Record<string,unknown>>,method:DiscoveryMethod,input:Record<string,unknown>){
 if(!validContentInput(method,input))failDomain();
 if(method==="productMetafields.inspect"){
 const data=await execute(`query ZoeProductMetadata($id:ID!,$namespace:String!,$key:String!){product(id:$id){id metafield(namespace:$namespace,key:$key){id namespace key type value compareDigest}}}`,input,"read_products");
 const product=object(data.product);if(product.id!==input.id)failDomain();const m=product.metafield==null?null:object(product.metafield);
 return {nodes:m?[{id:string(m.id,256),namespace:string(m.namespace,64),key:string(m.key,64),type:string(m.type,128),value:string(m.value,32768),compareDigest:string(m.compareDigest,256)}]:[],pageInfo:{hasNextPage:false,endCursor:null}};
 }
 const [name,scope,document]=adminQueries[method];const data=await execute(document,variables(input),scope);
 return page(data[name],n=>method==="entries.list"?entry(n,false):method==="definitions.list"?{id:string(n.id,256),name:string(n.name,512),type:string(n.type,128),fields:array(n.fieldDefinitions,128).map(v=>{const f=object(v);if(typeof f.required!=="boolean")failDomain();return {key:string(f.key,128),name:string(f.name,512),type:string(object(f.type).name,128),required:f.required};})}:{id:string(n.id,256),kind:string(n.__typename,128),alt:optionalString(n.alt,512),status:string(n.fileStatus,128),image:image(n.image),url:url(n.url),sources:n.sources==null?[]:array(n.sources,20).map(v=>{const s=object(v);return {url:url(s.url),mimeType:string(s.mimeType,128)};})});
}
