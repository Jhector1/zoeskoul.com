import "server-only";
import {createHash,randomUUID} from "node:crypto";
import {readPrivateBuildMediaImage,readPrivateBuildMediaPlacementVariants,readPrivateBuildMediaVariant} from "@zoeskoul/build-application";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {MAX_APPLICATION_IMAGE_BYTES} from "../../components/builder/projectMediaApplicationImport";
import {privateMediaPath} from "../../components/builder/projectMediaClient";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createZoeBuildCatalogReadStore} from "./catalogReadStore";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {zoeMediaPlacementPath,stageVerifiedZoeMediaPlacement,type ZoeMediaPlacementReceipt} from "./zoeMediaPlacement";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {isZoeImagePlacementUsage,isZoeReferencePlacementUsage,makeZoeReferencePlacementReferences} from "./zoeVideoReferencePlacement";
import {managedBinaryCatalogProjectEnabled,managedBinaryCatalogWritesEnabled,managedBinaryWriteLane} from "./managedBinaryPrismaPolicy";
import {prepareManagedNativePlacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import {classifyNativeMediaReadFailure} from "./zoePreparationRecovery";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {ZoeEditInputError} from "./zoeTargetedSourceEdit";
import type {ZoeAgentMediaTool} from "./zoeProjectAgentLoop";
import type {ZoeAgentExistingImageOptimizer} from "./zoeAgentImageExecution";
import {generalNativeMediaPlacementEnabled} from "./creditMediaDeploymentPolicy";

/** Shared cache-only verified variant lookup. Callers retain their own admission
 * gates; neither this reader nor the agent tool can dispatch a provider. */
async function readPlacementReferences(input:{userId:string;buildProjectId:string;assetId:string;usage:Parameters<typeof makeZoeReferencePlacementReferences>[1]}) {
  await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
  const bound=isZoeImagePlacementUsage(input.usage)?createPrismaBuildMediaCatalog():createPrismaBuildMediaCatalog("video");
  const variants=await readPrivateBuildMediaPlacementVariants({actorUserId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,usage:input.usage,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId}),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId},"variant")});
  return variants?makeZoeReferencePlacementReferences(input.assetId,input.usage,variants.map(v=>v.variant)):null;
}

/** Local, owner-scoped reuse in the durable agent. The optional server-only
 * port admits optimization of an existing metered image, never generation. */
export function createZoeAgentMediaTool(input:Readonly<{userId:string;buildProjectId:string;checkExecution:()=>Promise<void>;optimizeExisting?:ZoeAgentExistingImageOptimizer}>):ZoeAgentMediaTool|undefined {
  const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
  const enabled=()=>generalNativeMediaPlacementEnabled(scope.buildProjectId) &&
    managedBinaryCatalogWritesEnabled(scope) && managedBinaryWriteLane(scope.buildProjectId)==="general";
  if(!enabled())return undefined;
  return async action=>{
    await input.checkExecution();
    if(!enabled())return {error:"MEDIA_REUSE_DISABLED"};
    let response:unknown;
    if(action.kind==="media_list"){
      if((action.query!==""&&action.query!=="video") || (action.path!==""&&!/^asset_[a-f0-9]{32}$/.test(action.path)))return {error:"MEDIA_TOOL_INPUT_INVALID"};
      try{
        await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
        const video=action.query==="video";
        const page=await (video?createPrismaBuildMediaCatalog("video"):createPrismaBuildMediaCatalog()).list(scope,action.path||null);
        response={items:page.items.map(a=>({assetId:a.id,width:a.width,height:a.height,altText:a.altText?.slice(0,240)??null,...(video?{durationMs:a.durationMs}: {})})),nextCursor:page.nextCursor,
          instruction:video?"These are existing video assets; placement requires verified video and poster variants.":"These are existing image assets, not a guarantee that a verified placement variant is available."};
      }catch{response={error:"MEDIA_CATALOG_UNAVAILABLE"};}
    }else if(action.kind==="media_select"){
      if(!/^asset_[a-f0-9]{32}$/.test(action.path)||!isZoeReferencePlacementUsage(action.query))return {error:"MEDIA_TOOL_INPUT_INVALID"};
      try{
        let refs=await readPlacementReferences({...input,assetId:action.path,usage:action.query});
        if(!refs?.length && input.optimizeExisting && isZoeImagePlacementUsage(action.query)){
          await input.checkExecution();
          if(enabled() && await input.optimizeExisting(action.path,action.query))
            refs=await readPlacementReferences({...input,assetId:action.path,usage:action.query});
        }
        response=refs?.length?{assetId:action.path,usage:action.query,reference:refs[0]!.path,...(isZoeImagePlacementUsage(action.query)?{}:{references:refs.map(ref=>ref.path)})}: {error:"MEDIA_VARIANT_UNAVAILABLE"};
      }catch{response={error:"MEDIA_VARIANT_UNAVAILABLE"};}
    }else return {error:"MEDIA_TOOL_INPUT_INVALID"};
    await input.checkExecution();
    if(!enabled())return {error:"MEDIA_REUSE_DISABLED"};
    return response;
  };
}

/** Stage cached logical references or a legacy verified PNG. No source write or provider call. */
export async function stageZoeMediaPlacement(input:{userId:string;buildProjectId:string;assetId:unknown;usage?:unknown;workspace:WorkspaceStateV2}):Promise<{workspace:WorkspaceStateV2;receipt:ZoeMediaPlacementReceipt}> {
  if(input.usage!==undefined){
    const refuse=()=>new ZoeEditInputError("BUILD_EDIT_INVALID","The selected media or its optimized variants are unavailable. No website change was saved.");
    if(!isZoeReferencePlacementUsage(input.usage)||typeof input.assetId!=="string"||!/^asset_[a-f0-9]{32}$/.test(input.assetId))throw refuse();
    if(!generalNativeMediaPlacementEnabled(input.buildProjectId))throw refuse();
    try {
      const refs=await readPlacementReferences({userId:input.userId,buildProjectId:input.buildProjectId,assetId:input.assetId,usage:input.usage});
      if(!refs)throw refuse();
      return {workspace:input.workspace,receipt:{assetId:input.assetId,path:refs[0]!.path,checksum:`sha256:${refs[0]!.sha256}`,usage:input.usage,references:refs.map(ref=>ref.path)}};
    }catch{throw refuse();}
  }
  const refuse=()=>new ZoeEditInputError("BUILD_EDIT_INVALID","The requested generated PNG could not be prepared for placement. The website is unchanged.");
  if(!generalNativeMediaPlacementEnabled(input.buildProjectId) || typeof input.assetId!=="string" || !/^asset_[a-f0-9]{32}$/.test(input.assetId))throw refuse();
  const assetId=input.assetId,path=zoeMediaPlacementPath(assetId);
  await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
  const bound=createPrismaBuildMediaCatalog();
  const image=await readPrivateBuildMediaImage({actorUserId:input.userId,buildProjectId:input.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId})});
  if(!image || image.asset.id!==assetId || image.asset.origin!=="generated" || image.asset.mimeType!=="image/png" || image.bytes.byteLength!==image.asset.byteLength || image.bytes.byteLength<1 || image.bytes.byteLength>MAX_APPLICATION_IMAGE_BYTES)throw refuse();
  const checksum=`sha256:${createHash("sha256").update(image.bytes).digest("hex")}`;
  const base64=Buffer.from(image.bytes).toString("base64");
  // Reuse only exact existing imports; reject collisions instead of replacing.
  try {
    const workspace=stageVerifiedZoeMediaPlacement({source:input.workspace,asset:{id:assetId,kind:"image",origin:"generated",mimeType:"image/png",width:image.asset.width,height:image.asset.height,byteLength:image.asset.byteLength,altText:image.asset.altText,previewPath:privateMediaPath(input.buildProjectId,assetId)},base64,checksum,timestamp:Date.now(),newFolderId:randomUUID});
    return {workspace,receipt:{assetId,path,checksum}};
  } catch {throw refuse();}
}

/** Resolve exact reserved literals to ordinary native files before verification.
 * Existing owner-scoped catalog lane only. No transformation, generation,
 * upload, save, or caller-provided R2 key. The existing writer rechecks pins
 * within its source CAS transaction. Null means no native conversion selected.
 */
export async function prepareOwnedNativeMediaPlacement(input:Readonly<{userId:string;buildProjectId:string;workspace:WorkspaceStateV2}>) {
  const scope={ownerId:input.userId,buildProjectId:input.buildProjectId};
  const general=generalNativeMediaPlacementEnabled(scope.buildProjectId);
  if(!general && !managedBinaryCatalogProjectEnabled(scope.buildProjectId))return null;
  if(!general && (!managedBinaryCatalogWritesEnabled(scope)||managedBinaryWriteLane(scope.buildProjectId)!=="general"))
    throw new ManagedBinaryRevisionError("MANAGED_NATIVE_SCOPE_REFUSED");
  const refs=readNativePlacementReferences(input.workspace);
  if(!refs.length)return null;
  const store=createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId}),variants=createPrismaBuildMediaVariantCatalog(),variantStore=createZoeBuildCatalogReadStore({ownerId:input.userId,buildProjectId:input.buildProjectId},"variant");
  const selected:Parameters<typeof prepareManagedNativePlacement>[0]["variants"][number][]=[];
  let bytes=0;
  for(const reference of refs){
    const bound=reference.profileId.startsWith("video-")?createPrismaBuildMediaCatalog("video"):createPrismaBuildMediaCatalog();
    const row=await (async()=>{
      try{
        await requirePrivateMediaReadBudget(input.userId,input.buildProjectId);
        return await readPrivateBuildMediaVariant({actorUserId:input.userId,buildProjectId:input.buildProjectId,assetId:reference.assetId,profileId:reference.profileId,ownership:bound.ownership,catalog:bound.catalog,store,variants,variantStore});
      }catch(error){throw new ManagedBinaryRevisionError(classifyNativeMediaReadFailure(error));}
    })();
    if(!row)throw new ManagedBinaryRevisionError("MANAGED_NATIVE_REFERENCE_UNAVAILABLE");
    if(row.variant.sha256!==reference.sha256)throw new ManagedBinaryRevisionError("MANAGED_NATIVE_REFERENCE_INTEGRITY");
    if(row.bytes.length>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)throw new ManagedBinaryRevisionError("MANAGED_NATIVE_VARIANT_LIMIT");
    bytes+=row.bytes.length;
    if(bytes>ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes)throw new ManagedBinaryRevisionError("MANAGED_NATIVE_WORKSPACE_LIMIT");
    selected.push({...row,reference});
  }
  const prepared=prepareManagedNativePlacement({scope,workspace:input.workspace,variants:selected,timestamp:Date.now()});
  return {...prepared,workspace:parseBuildWorkspaceMutation(prepared.workspace)};
}
