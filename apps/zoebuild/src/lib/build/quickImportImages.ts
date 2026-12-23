import "server-only";
import {isNativeAvMime,isWebsitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import {inspectPrivateWebsitePassiveAsset} from "./privateWebsitePassiveAssetInspector";
import {inspectQuickImportAv} from "./quickImportAvInspector";
import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {inspectPrivatePng} from "./privatePngInspector";
import {inspectPrivateNativeRaster} from "./privateNativeRasterInspector";
import {createZoeBuildPrivateR2ObjectStore} from "./cloudflareR2MediaServer";
import {createDurableManagedBinaryUploader} from "./managedBinaryUploadJournal";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {prepareAndCommitManagedBinaryRevision} from "./managedBinaryCommit";
import {validateManagedBinaryPath} from "./managedBinaryRevision";
import {managedBinaryCatalogWritesEnabled} from "./managedBinaryPrismaPolicy";
import {assertQuickSupportActor,type QuickSupportActor} from "./quickSupport";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {QuickImportError} from "./quickImportZip";

/** Decode every raster before creating any project or reserving R2 capacity. */
export async function validateQuickImportImages(workspace:WorkspaceStateV2):Promise<number>{
  let count=0;
  for(const node of workspace.nodes){
    if(node.kind!=="file"||!node.binary)continue;
    count++;
    const path=pathOf(workspace.nodes,node.id);
    const bytes=Buffer.from(node.binary.data,"base64");
    try{
      if(!path)throw Error("Missing path");
      validateManagedBinaryPath(path,node.binary.mimeType);
      if(node.binary.mimeType==="image/png")inspectPrivatePng(bytes);
      else if(isWebsitePassiveAssetMime(node.binary.mimeType))await inspectPrivateWebsitePassiveAsset(bytes,node.binary.mimeType);
      else if(isNativeAvMime(node.binary.mimeType))await inspectQuickImportAv(bytes,node.binary.mimeType);
      else await inspectPrivateNativeRaster(bytes,node.binary.mimeType);
    }catch{throw new QuickImportError("Invalid or unsupported media: "+(path??node.name));}
  }
  return count;
}

/** The text base is only created to establish the project's durable storage
 * scope. Never persist inline raster bytes or fall back to a legacy writer. */
export function quickImportTextBase(workspace:WorkspaceStateV2):WorkspaceStateV2{
  return {...workspace,nodes:workspace.nodes.filter(node=>node.kind!=="file"||!node.binary)};
}

/** Trusted ZIP-only ingress for the initial text draft. Reuse the existing
 * quota journal, decoder and atomic managed-revision commit. This deliberately
 * does not broaden ordinary legacy FullIDE raster admission. */
export async function syncQuickImportImages(input:{
  client:PrismaClient;ownerId:string;buildProjectId:string;workspace:WorkspaceStateV2;supportActor?:QuickSupportActor;
}){
  const {client,workspace,supportActor}=input;
  parseBuildWorkspaceMutation(workspace);
  const scope={ownerId:input.ownerId,buildProjectId:input.buildProjectId};
  if(!managedBinaryCatalogWritesEnabled(scope))throw Error("ZIP_MANAGED_SCOPE_INVALID");
  if(supportActor){
    if(supportActor.targetId!==scope.ownerId)throw Error("SUPPORT_ACCESS_DENIED");
    await assertQuickSupportActor(client,supportActor);
  }
  const port=createPrismaManagedBinaryPort(client,{general:true,allowCatalogVariants:true,...(supportActor?{supportActor}:{})});
  const head=await port.readOwnedRevision({scope,sourceVersion:1});
  if(head?.kind!=="legacy"||!isDeepStrictEqual(head.workspace,quickImportTextBase(workspace)))throw Error("ZIP_MANAGED_BASE_INVALID");
  const uploader=createDurableManagedBinaryUploader({scope,baseVersion:1,client,general:true,
    store:createZoeBuildPrivateR2ObjectStore(),...(supportActor?{admitBeyondCapacity:true}:{}),
    inspectPng:async bytes=>inspectPrivatePng(bytes),inspectRaster:inspectPrivateNativeRaster,inspectAv:inspectQuickImportAv,inspectPassiveAsset:inspectPrivateWebsitePassiveAsset});
  return prepareAndCommitManagedBinaryRevision({scope,baseVersion:1,previous:{...scope,sourceVersion:1,bindings:[]},
    workspace,port,journal:uploader.journal,allowNativeAvImports:true,
    upload:async request=>{
      if(supportActor)await assertQuickSupportActor(client,supportActor);
      return uploader.upload(request);
    }});
}
