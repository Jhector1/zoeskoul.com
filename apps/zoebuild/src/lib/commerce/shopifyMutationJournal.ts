import "server-only";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import type {WriteRequest} from "./shopifyContentWrites";
import type {ShopifyFilePublishRequest} from "./shopifyFilePublishContract";

type Request = WriteRequest | ShopifyFilePublishRequest;
type Identity = Readonly<{id:string;buildProjectId:string;storeId:string;actorUserId:string;binding:string;requestSha256:string;method:Request["method"]}>;
type Receipt = Identity & {state:"dispatching"|"confirmed"|"uncertain";result:unknown};
type Result = Record<string,string>;
export type ShopifyMutationJournal = {
 claim(identity:Identity):Promise<{claimed:boolean;receipt:Receipt}>;
 finish(identity:Identity,state:"confirmed"|"uncertain",result:Result|null):Promise<void>;
};
export class ShopifyMutationJournalError extends Error {
 constructor(readonly operationId:string,readonly code:"SHOPIFY_OPERATION_RECONCILIATION_REQUIRED"|"SHOPIFY_OPERATION_BINDING_CHANGED"|"SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE"){super(code);}
}
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const hex=/^[0-9a-f]{64}$/;
function canonical(value:unknown):string {
 if(value===null||typeof value==="string"||typeof value==="boolean"||typeof value==="number"&&Number.isFinite(value))return JSON.stringify(value);
 if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]";
 if(value&&typeof value==="object")return "{"+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+":"+canonical(v)).join(",")+"}";
 throw Error("SHOPIFY_OPERATION_INPUT_INVALID");
}
export function shopifyMutationIdentity(scope:{buildProjectId:string;storeId:string;actorUserId:string;binding:string},request:Request,assetSha256?:string):Identity {
 if(!scope.buildProjectId||!scope.storeId||!scope.actorUserId||scope.actorUserId.length>128||!hex.test(scope.binding)||request.method==="files.publish"&&(!assetSha256||!hex.test(assetSha256))||request.method!=="files.publish"&&assetSha256!==undefined)throw Error("SHOPIFY_OPERATION_INPUT_INVALID");
 // Exclude token/scope revision from the identity: a reconnect cannot bypass a prior uncertain operation.
 const requestSha256=sha(canonical([request,assetSha256??null]));
 return {...scope,method:request.method,requestSha256,id:sha(canonical(["shopify-mutation-v1",scope.buildProjectId,requestSha256]))};
}
function same(a:Identity,b:Identity){return a.id===b.id&&a.buildProjectId===b.buildProjectId&&a.storeId===b.storeId&&a.actorUserId===b.actorUserId&&a.binding===b.binding&&a.method===b.method&&a.requestSha256===b.requestSha256;}
function projectResult(method:Request["method"],value:unknown):Result {
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("SHOPIFY_OPERATION_RESULT_INVALID");
 const v=value as Record<string,unknown>;
 const keys=method==="files.publish"?["id","filename","status"]:method==="productMetafields.set"?["id","namespace","key","compareDigest"]:method==="definitions.create"?["id","type","name"]:["id","type","handle"];
 const out:Result={};
 for(const key of keys){const val=v[key];if(typeof val!=="string"||!val||val.length>1024||/[\x00-\x1f\x7f]/.test(val))throw Error("SHOPIFY_OPERATION_RESULT_INVALID");out[key]=val;}
 const idKind=method==="files.publish"?"(?:MediaImage|Video)":method==="definitions.create"?"MetaobjectDefinition":method==="productMetafields.set"?"Metafield":"Metaobject";
 if(!new RegExp(`^gid://shopify/${idKind}/[0-9]{1,30}$`).test(out.id))throw Error("SHOPIFY_OPERATION_RESULT_INVALID");
 if(method==="files.publish"&&(!/^zoebuild-[a-f0-9]{64}\.(png|jpg|webp|mp4)$/.test(out.filename)||!["UPLOADED","PROCESSING","READY","FAILED"].includes(out.status)))throw Error("SHOPIFY_OPERATION_RESULT_INVALID");
 return out;
}
/** A claim is committed before dispatch. A lost process never grants another dispatch. */
export async function runShopifyMutation(input:{identity:Identity;journal:ShopifyMutationJournal;authorize:()=>Promise<boolean>;dispatch:()=>Promise<unknown>}) {
 const {identity,journal,authorize,dispatch}=input;
 const err=(code:ShopifyMutationJournalError["code"])=>new ShopifyMutationJournalError(identity.id,code);
 if(!await authorize())throw err("SHOPIFY_OPERATION_BINDING_CHANGED");
 let claim:Awaited<ReturnType<ShopifyMutationJournal["claim"]>>;
 try{claim=await journal.claim(identity);}catch{throw err("SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE");}
 if(!same(identity,claim.receipt))throw err("SHOPIFY_OPERATION_BINDING_CHANGED");
 if(!claim.claimed){
  if(claim.receipt.state!=="confirmed")throw err("SHOPIFY_OPERATION_RECONCILIATION_REQUIRED");
  if(!await authorize())throw err("SHOPIFY_OPERATION_BINDING_CHANGED");
  return {operationId:identity.id,replayed:true,result:projectResult(identity.method,claim.receipt.result)};
 }
 if(claim.receipt.state!=="dispatching")throw err("SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE");
 let result:Result;
 try{
  if(!await authorize())throw Error("SHOPIFY_OPERATION_BINDING_CHANGED");
  result=projectResult(identity.method,await dispatch());
  if(!await authorize())throw Error("SHOPIFY_OPERATION_BINDING_CHANGED");
 }catch{
  // Any failure after claim is conservatively uncertain. No automatic recovery dispatch.
  try{await journal.finish(identity,"uncertain",null);}catch{/* dispatching remains a permanent fence */}
  throw err("SHOPIFY_OPERATION_RECONCILIATION_REQUIRED");
 }
 try{await journal.finish(identity,"confirmed",result);}catch{throw err("SHOPIFY_OPERATION_RECONCILIATION_REQUIRED");}
 if(!await authorize())throw err("SHOPIFY_OPERATION_BINDING_CHANGED");
 return {operationId:identity.id,replayed:false,result};
}
/** Parameterized SQL keeps the claim atomic across Next processes and restarts. */
export function prismaShopifyMutationJournal(client:PrismaClient):ShopifyMutationJournal {
 return {
  async claim(i){
   const inserted=await client.$queryRaw<Receipt[]>`INSERT INTO "BuildShopifyMutationReceipt" ("id","buildProjectId","storeId","actorUserId","binding","requestSha256","method","state") VALUES (${i.id},${i.buildProjectId},${i.storeId},${i.actorUserId},${i.binding},${i.requestSha256},${i.method},'dispatching') ON CONFLICT ("id") DO NOTHING RETURNING *`;
   if(inserted.length===1)return {claimed:true,receipt:inserted[0]};
   const rows=await client.$queryRaw<Receipt[]>`SELECT * FROM "BuildShopifyMutationReceipt" WHERE "id"=${i.id} AND "buildProjectId"=${i.buildProjectId}`;
   if(rows.length!==1)throw Error("SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE");
   return {claimed:false,receipt:rows[0]};
  },
  async finish(i,state,result){
   const count=await client.$executeRaw`UPDATE "BuildShopifyMutationReceipt" SET "state"=${state},"result"=${result===null?null:JSON.stringify(result)}::jsonb,"completedAt"=CURRENT_TIMESTAMP WHERE "id"=${i.id} AND "buildProjectId"=${i.buildProjectId} AND "storeId"=${i.storeId} AND "actorUserId"=${i.actorUserId} AND "binding"=${i.binding} AND "requestSha256"=${i.requestSha256} AND "method"=${i.method} AND "state"='dispatching'`;
   if(count!==1)throw Error("SHOPIFY_OPERATION_JOURNAL_UNAVAILABLE");
  }
 };
}

export async function readShopifyMutationReceipt(client:PrismaClient,scope:{id:string;buildProjectId:string;storeId:string;actorUserId:string;binding:string}){
 if(!hex.test(scope.id)||!hex.test(scope.binding))return null;
 const rows=await client.$queryRaw<Receipt[]>`SELECT * FROM "BuildShopifyMutationReceipt" WHERE "id"=${scope.id} AND "buildProjectId"=${scope.buildProjectId} AND "storeId"=${scope.storeId} AND "actorUserId"=${scope.actorUserId} AND "binding"=${scope.binding}`;
 if(rows.length!==1)return null;
 const receipt=rows[0];
 if(receipt.state!=="confirmed"&&receipt.state!=="uncertain"&&receipt.state!=="dispatching")return null;
 return {operationId:receipt.id,method:receipt.method,state:receipt.state,result:receipt.state==="confirmed"?projectResult(receipt.method,receipt.result):null};
}
