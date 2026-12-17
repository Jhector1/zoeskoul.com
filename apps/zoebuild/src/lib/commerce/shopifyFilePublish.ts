import "server-only";
import {createHash} from "node:crypto";
import {object,array,string} from "./shopifyStorefrontDomain";
import {SHOPIFY_PUBLISH_SHOP} from "./shopifyFilePublishContract";
export type PublishSource=Readonly<{assetId:string;kind:string;mimeType:string;sha256:string;altText:string|null;bytes:Uint8Array}>;
type Execute=(document:string,variables:Record<string,unknown>,scope:string)=>Promise<Record<string,unknown>>;
const format:Record<string,{kind:string;extension:string;resource:"IMAGE"|"VIDEO"}>={"image/png":{kind:"image",extension:"png",resource:"IMAGE"},"image/jpeg":{kind:"image",extension:"jpg",resource:"IMAGE"},"image/webp":{kind:"image",extension:"webp",resource:"IMAGE"},"video/mp4":{kind:"video",extension:"mp4",resource:"VIDEO"}};
const storageHosts=new Set(["shopify-staged-uploads.storage.googleapis.com","shopify-video-production-core-originals.storage.googleapis.com"]);
const invalid=()=>{throw new Error("SHOPIFY_FILE_INPUT_INVALID");};
const unknown=()=>{throw new Error("SHOPIFY_FILE_OUTCOME_UNKNOWN");};
function url(value:unknown,shop:string,resource:boolean){
 const raw=string(value,8192);let u:URL;try{u=new URL(raw);}catch{return invalid();}
 if(u.protocol!=="https:"||u.port||u.username||u.password||u.hash||(!storageHosts.has(u.hostname)&&!(resource&&u.hostname===shop&&/^\/(?:admin\/)?tmp\//.test(u.pathname))))return invalid();
 return raw;
}
export function shopifyFilePublishName(source:Pick<PublishSource,"assetId"|"kind"|"mimeType"|"sha256">){
 const f=Object.hasOwn(format,source.mimeType)?format[source.mimeType]:undefined;
 if(!f||source.kind!==f.kind||!/^[A-Za-z0-9_-]{10,128}$/.test(source.assetId)||!/^[0-9a-f]{64}$/.test(source.sha256))return invalid();
 return `zoebuild-${createHash("sha256").update(source.assetId).update(":").update(source.sha256).digest("hex")}.${f.extension}`;
}
export async function publishShopifyFile(input:{execute:Execute;assertTransfer:()=>Promise<void>;fetchImpl?:typeof fetch;shop:string;source:PublishSource}){
 const {source,execute,shop}=input;const filename=shopifyFilePublishName(source),f=format[source.mimeType];
 if(!SHOPIFY_PUBLISH_SHOP.test(shop)||!(source.bytes instanceof Uint8Array)||!source.bytes.length||source.bytes.length>20*1024*1024||createHash("sha256").update(source.bytes).digest("hex")!==source.sha256)return invalid();
 const prior=await execute(`query ZoeFileNameCollision($query:String!){files(first:1,query:$query){nodes{id}}}`,{query:`filename:${filename}`} ,"read_files");
 if(array(object(prior.files).nodes,1).length)throw new Error("SHOPIFY_FILE_NAME_EXISTS");
 // Shopify receives only verified private-media bytes and a deterministic filename, never an R2 URL or credential.
 const data=await execute(`mutation ZoeStageFile($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{code}}}`,{input:[{filename,mimeType:source.mimeType,resource:f.resource,httpMethod:"POST",fileSize:String(source.bytes.length)}]},"write_files");
 const stage=object(data.stagedUploadsCreate);if(array(stage.userErrors,25).length)throw new Error("SHOPIFY_CONTENT_PROVIDER_REJECTED");
 const targets=array(stage.stagedTargets,1);if(targets.length!==1)return invalid();const target=object(targets[0]);
 const uploadUrl=url(target.url,shop,false),resourceUrl=url(target.resourceUrl,shop,true);
 const expectedHost=f.kind==="video"?"shopify-video-production-core-originals.storage.googleapis.com":"shopify-staged-uploads.storage.googleapis.com";
 if(new URL(uploadUrl).hostname!==expectedHost)return invalid();
 const form=new FormData(),names=new Set<string>();
 for(const raw of array(target.parameters,32)){const p=object(raw),name=string(p.name,128),value=string(p.value,16384);if(!/^[A-Za-z0-9_-]+$/.test(name)||name.toLowerCase()==="file"||names.has(name.toLowerCase()))return invalid();names.add(name.toLowerCase());form.append(name,value);}
 if(!names.has("key")||!names.has("policy"))return invalid();
 const buffer=new ArrayBuffer(source.bytes.length);new Uint8Array(buffer).set(source.bytes);form.append("file",new Blob([buffer],{type:source.mimeType}),filename);
 await input.assertTransfer();
 const response=await (input.fetchImpl??fetch)(uploadUrl,{method:"POST",body:form,cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(60000)});
 await response.body?.cancel();if(!response.ok)throw new Error("SHOPIFY_FILE_TRANSFER_FAILED");
 await input.assertTransfer();
 // execute performs fresh exact-store, owner and credential-scope checks before registration.
 const created=await execute(`mutation ZoeCreateFile($files:[FileCreateInput!]!){fileCreate(files:$files){files{id fileStatus} userErrors{code}}}`,{files:[{originalSource:resourceUrl,contentType:f.resource,filename,duplicateResolutionMode:"RAISE_ERROR",...(source.altText?{alt:source.altText.slice(0,300)}:{})}]},"write_files");
 const result=object(created.fileCreate);if(array(result.userErrors,25).length)throw new Error("SHOPIFY_CONTENT_PROVIDER_REJECTED");
 const files=array(result.files,1);if(files.length!==1)return unknown();const file=object(files[0]),id=string(file.id,256),status=string(file.fileStatus,32);
 if(!new RegExp(`^gid://shopify/${f.kind==="video"?"Video":"MediaImage"}/[0-9]{1,30}$`).test(id)||!["UPLOADED","PROCESSING","READY","FAILED"].includes(status))return unknown();
 return {id,filename,status};
}
