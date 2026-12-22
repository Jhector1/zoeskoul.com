import "server-only";
import { ZOEBUILD_MEDIA_LIMITS } from "@zoeskoul/build-application";
import {originalMediaByteLengthFromDatabase} from "@zoeskoul/build-application";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {parseShopifyContentWrite,type WriteRequest} from "@/lib/commerce/shopifyContentWrites";
import {parseShopifyFilePublish,type ShopifyFilePublishRequest} from "@/lib/commerce/shopifyFilePublishContract";
import {shopifyFilePublishName,type PublishSource} from "@/lib/commerce/shopifyFilePublish";
import {readShopifyMutationReceipt,shopifyMutationIdentity} from "@/lib/commerce/shopifyMutationJournal";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const MAX=16000;
export const SHOPIFY_APPROVAL_ACTION="shopify_content_approval";
const bounded=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length<=MAX;
export function parseProposedShopifyContent(query:string,shop:string):WriteRequest|null{
 if(typeof query!=="string"||new TextEncoder().encode(query).length>MAX)return null;
 try{const v=JSON.parse(query);if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="input,method")return null;
 // This is validation of a proposal, not merchant authorization or dispatch.
 const write=parseShopifyContentWrite({...v,shop,confirmed:true});return write&&bounded(write)?write:null;}catch{return null;}
}
export type ShopifyMediaApprovalAsset=Readonly<{sha256:string;kind:string;mimeType:string;byteLength:number;altText:string|null;filename:string}>;
export type ShopifyMediaApproval=ShopifyFilePublishRequest & Readonly<{asset:ShopifyMediaApprovalAsset}>;
export type ShopifyApprovalProposal=WriteRequest|ShopifyMediaApproval;
const hex=/^[0-9a-f]{64}$/;
/** Accept only an ID from the model. The server supplies all asset metadata. */
export function parseProposedShopifyMedia(query:string,shop:string):ShopifyFilePublishRequest|null{
 if(typeof query!=="string"||new TextEncoder().encode(query).length>MAX)return null;
 try{const v=JSON.parse(query);if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="input,method")return null;return parseShopifyFilePublish({...v,shop,confirmed:true});}catch{return null;}
}
/** No object key, provider secret, source URL or bytes are retained in the proposal. */
export function bindShopifyApprovalAsset(write:ShopifyFilePublishRequest,row:{id:string;sha256:string;kind:string;mimeType:string;byteLength:number;altText:string|null;visibility:string;state:string;origin:string}):ShopifyMediaApproval|null{
 if(row.id!==write.input.assetId||row.visibility!=="private"||row.state!=="ready"||!(["uploaded","generated"].includes(row.origin))||!hex.test(row.sha256)||!Number.isSafeInteger(row.byteLength)||row.byteLength<1||row.byteLength>ZOEBUILD_MEDIA_LIMITS.shopifyPublishBytes||(row.altText!==null&&(typeof row.altText!=="string"||row.altText.length>300))||(row.kind==="video"&&row.origin!=="generated"))return null;
 try{const filename=shopifyFilePublishName({assetId:row.id,sha256:row.sha256,kind:row.kind,mimeType:row.mimeType});return {...write,asset:{sha256:row.sha256,kind:row.kind,mimeType:row.mimeType,byteLength:row.byteLength,altText:row.altText,filename}};}catch{return null;}
}
export async function readShopifyApprovalAsset(client:PrismaClient,scope:{buildProjectId:string;actorUserId:string},write:ShopifyFilePublishRequest):Promise<ShopifyMediaApproval|null>{
 const row=await client.buildMediaAsset.findFirst({where:{id:write.input.assetId,buildProjectId:scope.buildProjectId,ownerId:scope.actorUserId,visibility:"private",state:"ready"},select:{id:true,sha256:true,kind:true,mimeType:true,byteLength:true,altText:true,visibility:true,state:true,origin:true}});
 return row?bindShopifyApprovalAsset(write,{...row,byteLength:originalMediaByteLengthFromDatabase(row.byteLength)}):null;
}
export function shopifyApprovalFileRequest(proposal:ShopifyMediaApproval):ShopifyFilePublishRequest{
 return {method:proposal.method,shop:proposal.shop,confirmed:true,input:{assetId:proposal.input.assetId}};
}
function parseSavedShopifyMediaApproval(value:unknown):ShopifyMediaApproval|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;if(Object.keys(v).sort().join(",")!=="asset,confirmed,input,method,shop")return null;
 const {asset,...raw}=v,write=parseShopifyFilePublish(raw);if(!write||!asset||typeof asset!=="object"||Array.isArray(asset))return null;
 const a=asset as Record<string,unknown>;
 if(Object.keys(a).sort().join(",")!=="altText,byteLength,filename,kind,mimeType,sha256"||typeof a.sha256!=="string"||typeof a.kind!=="string"||typeof a.mimeType!=="string"||typeof a.byteLength!=="number"||(a.altText!==null&&typeof a.altText!=="string"))return null;
 const bound=bindShopifyApprovalAsset(write,{id:write.input.assetId,sha256:a.sha256,kind:a.kind,mimeType:a.mimeType,byteLength:a.byteLength,altText:a.altText,visibility:"private",state:"ready",origin:"generated"});
 return bound&&bound.asset.filename===a.filename?bound:null;
}
export function matchesShopifyApprovalSource(proposal:ShopifyMediaApproval,source:PublishSource):boolean{
 const a=proposal.asset;return source.assetId===proposal.input.assetId&&source.sha256===a.sha256&&source.kind===a.kind&&source.mimeType===a.mimeType&&source.bytes.byteLength===a.byteLength&&source.altText===a.altText&&createHash("sha256").update(source.bytes).digest("hex")===a.sha256;
}
export function shopifyApprovalScopes(write:ShopifyApprovalProposal):readonly string[]{switch(write.method){case "files.publish":return ["read_files","write_files"];case "definitions.create":return ["write_metaobject_definitions"];case "entries.create":return ["write_metaobjects"];case "entries.update":return ["read_metaobjects","write_metaobjects"];case "productMetafields.set":return ["write_products"];}}
export function pendingShopifyContentApproval(state:ZoeAgentCheckpointState):ShopifyApprovalProposal|null{
 if(state.shopifyApproval!==true||!state.shopifyDiscoveryBinding||state.phase!=="working")return null;
 const last=state.observations.at(-1);if(last?.action!==SHOPIFY_APPROVAL_ACTION)return null;
 const write=parseShopifyContentWrite(last.response)??(state.shopifyMediaApproval===true?parseSavedShopifyMediaApproval(last.response):null);return write&&bounded(write)?write:null;
}
export async function readShopifyApprovalReceipt(client:PrismaClient,scope:{buildProjectId:string;storeId:string;actorUserId:string;binding:string},write:ShopifyApprovalProposal){
 const identity=write.method==="files.publish"?shopifyMutationIdentity(scope,shopifyApprovalFileRequest(write),write.asset.sha256):shopifyMutationIdentity(scope,write);return readShopifyMutationReceipt(client,{...scope,id:identity.id});
}
