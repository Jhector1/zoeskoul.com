import "server-only";
import {randomUUID} from "node:crypto";
import {readPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {copyPrivateRasterIntoApplication,MAX_APPLICATION_IMAGE_BYTES} from "@/components/builder/projectMediaApplicationImport";
import {privateMediaPath,type PrivateProjectImage} from "@/components/builder/projectMediaClient";
import {applicationBinaryPath} from "./projectApplicationBinary";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createZoeBuildCatalogReadStore} from "./catalogReadStore";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {loadHydratedManagedBinaryRevision} from "./managedBinaryCommit";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaBuildProjectSourceWriter} from "./saveBuildProjectSource";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {seoImageImportDecision} from "./projectSeoImageRevision";

/** Explicit owner-selected social image. Reuse private R2 verification and the
 * canonical source writer; no public bucket, private URL or caller-supplied path. */
export async function saveOwnedSeoImage(input:{ownerId:string;buildProjectId:string;assetId:string;baseVersion:number;check:()=>Promise<unknown>}) {
 const {ownerId,buildProjectId,assetId,baseVersion,check}=input;
 const scope={ownerId,buildProjectId};
 if(!/^asset_[a-f0-9]{32}$/.test(assetId)||!Number.isSafeInteger(baseVersion)||baseVersion<1)throw Error("SEO_IMAGE_SOURCE_REQUIRED");
 await check();
 const project=await prisma.buildProject.findFirst({where:{id:buildProjectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId,archivedAt:null,visibility:"private",shareToken:null}},select:{id:true,codeProject:{select:{currentVersion:true}}}});
 if(!project)throw Error("SEO_IMAGE_SOURCE_REQUIRED");
 const currentVersion=project.codeProject.currentVersion;
 if(currentVersion<baseVersion)throw Error("SEO_IMAGE_SOURCE_CONFLICT");
 const row=await prisma.buildMediaAsset.findFirst({where:{id:assetId,ownerId,buildProjectId,kind:"image",visibility:"private",state:"ready",trashedAt:null},select:{id:true,byteLength:true}});
 if(!row||row.byteLength>BigInt(MAX_APPLICATION_IMAGE_BYTES))throw Error("SEO_IMAGE_UNAVAILABLE");
 await requirePrivateMediaReadBudget(ownerId,buildProjectId);
 const bound=createPrismaBuildMediaCatalog();
 const image=await readPrivateBuildMediaImage({actorUserId:ownerId,buildProjectId,assetId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildCatalogReadStore({ownerId,buildProjectId})});
 if(!image||!["image/png","image/jpeg","image/webp"].includes(image.asset.mimeType)||image.bytes.length>MAX_APPLICATION_IMAGE_BYTES)throw Error("SEO_IMAGE_UNAVAILABLE");
 const mimeType=image.asset.mimeType as PrivateProjectImage["mimeType"];
 const extension=mimeType==="image/png"?"png":mimeType==="image/jpeg"?"jpg":"webp";
 const path=`public/images/${assetId}.${extension}`;
 const workspace=parseBuildWorkspaceMutation(await loadHydratedManagedBinaryRevision({scope,sourceVersion:currentVersion,port:createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true}),readObject:readManagedBinaryR2Object}));
 const checksum=`sha256:${image.asset.sha256}`,base64=Buffer.from(image.bytes).toString("base64");
 const existing=workspace.nodes.filter(node=>node.id===`zoebuild_app_media_${assetId}`||applicationBinaryPath(workspace,node.id).toLowerCase()===path.toLowerCase());
 if(existing.length){
  const node=existing[0];
  if(existing.length!==1||node.kind!=="file"||applicationBinaryPath(workspace,node.id)!==path||node.binary?.checksum!==checksum||node.binary?.mimeType!==mimeType||node.binary?.data!==base64)throw Error("SEO_IMAGE_PATH_CONFLICT");
  if(seoImageImportDecision(baseVersion,currentVersion,true)!=="reuse")throw Error("SEO_IMAGE_SOURCE_CONFLICT");
  await check();
  return {socialImagePath:path.slice(6),sourceVersion:currentVersion};
 }
 // A retry after a partial commit may reuse exact bytes above, but must
 // never insert a new file into a newer, unreviewed source revision.
 if(seoImageImportDecision(baseVersion,currentVersion,false)!=="import")throw Error("SEO_IMAGE_SOURCE_CONFLICT");
 const next=copyPrivateRasterIntoApplication({source:workspace,asset:{id:assetId,kind:"image",origin:image.asset.origin,mimeType,width:image.asset.width,height:image.asset.height,byteLength:image.asset.byteLength,altText:image.asset.altText,previewPath:privateMediaPath(buildProjectId,assetId)},base64,checksum,timestamp:Date.now(),newFolderId:randomUUID});
 await check();
 const saved=await createPrismaBuildProjectSourceWriter(prisma).saveOwnedBuildProjectSource({ownerId,buildProjectId,baseVersion,workspace:parseBuildWorkspaceMutation({...next,activeFileId:workspace.activeFileId,openTabs:workspace.openTabs})});
 if(!saved||saved.sourceVersion!==baseVersion+1)throw Error("SEO_IMAGE_SOURCE_CONFLICT");
 return {socialImagePath:path.slice(6),sourceVersion:saved.sourceVersion};
}
