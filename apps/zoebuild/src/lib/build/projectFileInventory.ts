import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {authorizeBuildMediaOwner} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {readOwnedFileOrganization,requireOwnedProjectFolder,type OrganizationScope} from "./projectFileOrganization";
import {publicMediaMetadata,MediaHttpError} from "./privateMediaTransport";
import {projectAssetDefaultName,escapeProjectFileLabel} from "./projectFileOrganizationContract";

type Asset=Parameters<typeof publicMediaMetadata>[0];
type OrganizationRow=Awaited<ReturnType<typeof readOwnedFileOrganization>>[number];
export function organizedProjectAssetMetadata(asset:Asset,scope:OrganizationScope,row:OrganizationRow){
  if(row.id!==asset.id)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  return {...publicMediaMetadata(asset,scope.buildProjectId),organization:{folderId:row.folderId,displayName:row.displayName},...(row.trashedAt?{trashedAt:row.trashedAt.toISOString()}:{})};
}

/** Shared bounded inventory of the canonical catalog; never exposes object keys or credentials. */
export async function listOwnedProjectFilePage(scope:OrganizationScope,input:{cursor:string|null;folderId?:string|null;trash?:boolean}){
  const bound=createPrismaBuildMediaCatalog("all",input.folderId,{trash:input.trash===true});
  await authorizeBuildMediaOwner({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:bound.ownership});
  if(input.trash&&input.folderId!==undefined)throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
  if(input.folderId!==undefined)await requireOwnedProjectFolder(scope,input.folderId);
  const page=await bound.list(scope,input.cursor);
  const metadata=await readOwnedFileOrganization(scope,page.items.map(asset=>asset.id));
  const byId=new Map(metadata.map(row=>[row.id,row]));
  const images=page.items.filter(asset=>asset.kind==="image");
  const thumbRows=images.length?await prisma.buildMediaVariant.findMany({where:{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,profileId:"image-thumb-v1",sourceAssetId:{in:images.map(asset=>asset.id)}},select:{sourceAssetId:true,sourceSha256:true}}):[];
  const thumbById=new Map(thumbRows.map(row=>[row.sourceAssetId,row.sourceSha256]));
  const items=page.items.map(asset=>{
    const row=byId.get(asset.id);
    if(!row||(input.folderId!==undefined&&row.folderId!==input.folderId)||Boolean(row.trashedAt)!==Boolean(input.trash))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
    const metadata=organizedProjectAssetMetadata(asset,scope,row);
    return {...metadata,...(asset.kind==="image"&&thumbById.has(asset.id)&&thumbById.get(asset.id)===asset.sha256?{thumbnailPath:`${metadata.previewPath}/variants/image-thumb-v1`}:{})};
  });
  return {items,nextCursor:page.nextCursor};
}

/** Deterministic output, not model-generated claims or instructions embedded in filenames. */
export function formatOwnedProjectFileInventory(page:Awaited<ReturnType<typeof listOwnedProjectFilePage>>):string {
  if(!page.items.length)return "There are no active files in this project's private file catalog. Source-code files are separate under Code.";
  const rows=page.items.map(asset=>{
    const name=asset.organization.displayName??projectAssetDefaultName(asset);
    // Escape markdown syntax including links and raw HTML; filenames are untrusted text.
    const safe=escapeProjectFileLabel(name);
    return `- ${safe} — ${asset.mimeType}, ${asset.byteLength.toLocaleString("en-US")} bytes`;
  });
  return ["Private project files (active assets, newest first):", "",...rows,"",page.nextCursor?"More files are available in Manage → Files. This is the first page, not the complete inventory.":"This is the active private file inventory. Manage → Files also shows folders and trash.","No files were changed."].join("\n");
}
