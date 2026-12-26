import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {authorizeBuildMediaOwner} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {readOwnedFileOrganization,requireOwnedProjectFolder,type OrganizationScope} from "./projectFileOrganization";
import {publicMediaMetadata,MediaHttpError} from "./privateMediaTransport";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {registerManagedCatalogEntries} from "./managedCatalogProjection";
import {managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {exactPathMap} from "./managedBinaryWorkspace";
import {websitePassiveAssetMime,ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {projectAssetDefaultName,escapeProjectFileLabel,type SourceBackedFileInventory} from "./projectFileOrganizationContract";

type Asset=Parameters<typeof publicMediaMetadata>[0];
type OrganizationRow=Awaited<ReturnType<typeof readOwnedFileOrganization>>[number];
export function organizedProjectAssetMetadata(asset:Asset,scope:OrganizationScope,row:OrganizationRow){
  if(row.id!==asset.id)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  return {...publicMediaMetadata(asset,scope.buildProjectId),organization:{folderId:row.folderId,displayName:row.displayName},...(row.trashedAt?{trashedAt:row.trashedAt.toISOString()}:{})};
}

// Only a committed native intent plus its validated source revision can
// create a gallery row. Older revisions may own originals no longer in HEAD.
// Complete each revision separately so no transaction spans the history.
async function inventoryHead(scope:OrganizationScope,root:boolean){
  async function read(sourceVersion?:number){
    for(let attempt=0;;attempt++){
      try{
        return await prisma.$transaction(async tx=>{
          const current=await readManagedBinaryRevisionInTransaction(tx,{scope,...(sourceVersion?{sourceVersion}:{})});
          if(root&&current?.kind==="managed"&&current.missingCatalogIds)
            await registerManagedCatalogEntries(tx,current.revision,current.missingCatalogIds);
          return current;
        },{isolationLevel:"Serializable",timeout:15000});
      }catch(error){
        if(attempt>=2||(error as {code?:string})?.code!=="P2034")throw error;
      }
    }
  }
  const head=await read();
  if(root&&head){
    const missing=await prisma.$queryRaw<Array<{version:number}>>`
      SELECT DISTINCT i."plannedBaseVersion"+1 AS version FROM "BuildManagedBinaryUploadIntent" i
      JOIN "BuildProject" b ON b.id=i."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
      JOIN "BuildManagedBinaryRevision" m ON m."buildProjectId"=i."buildProjectId"
        AND m."sourceVersion"=i."plannedBaseVersion"+1 AND m."ownerId"=i."ownerId"
      WHERE i."ownerId"=${scope.ownerId} AND c."ownerId"=i."ownerId" AND i."buildProjectId"=${scope.buildProjectId}
        AND i.state='committed' AND NOT EXISTS (SELECT 1 FROM "BuildMediaAsset" a WHERE a.id=i."assetId")
      ORDER BY version DESC`;
    for(const {version} of missing)await read(version);
  }
  return head;
}

/** Shared bounded inventory of the canonical catalog; never exposes object keys or credentials. */
export async function listOwnedProjectFilePage(scope:OrganizationScope,input:{cursor:string|null;folderId?:string|null;trash?:boolean}){
  const bound=createPrismaBuildMediaCatalog("all",input.folderId,{trash:input.trash===true});
  await authorizeBuildMediaOwner({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,ownership:bound.ownership});
  if(input.trash&&input.folderId!==undefined)throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
  if(input.folderId!==undefined)await requireOwnedProjectFolder(scope,input.folderId);
  const head=input.trash?null:await inventoryHead(scope,input.cursor===null&&input.folderId==null);
  const page=await bound.list(scope,input.cursor);
  const metadata=await readOwnedFileOrganization(scope,page.items.map(asset=>asset.id));
  const byId=new Map(metadata.map(row=>[row.id,row]));
  const images=page.items.filter(asset=>asset.kind==="image");
  const thumbRows=images.length?await prisma.buildMediaVariant.findMany({where:{ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,profileId:"image-thumb-v1",sourceAssetId:{in:images.map(asset=>asset.id)}},select:{sourceAssetId:true,sourceSha256:true}}):[];
  const thumbById=new Map(thumbRows.map(row=>[row.sourceAssetId,row.sourceSha256]));

  if(!input.trash&&!head)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  const links=new Map<string,string[]>();
  if(head?.kind==="managed")for(const binding of head.revision.bindings){
    const {assetId}=managedSourceAssetIdentity(binding);
    const paths=links.get(assetId)??[];paths.push(binding.path);links.set(assetId,paths);
  }
  const items=page.items.map(asset=>{
    const row=byId.get(asset.id);
    if(!row||(input.folderId!==undefined&&row.folderId!==input.folderId)||Boolean(row.trashedAt)!==Boolean(input.trash))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
    const metadata=organizedProjectAssetMetadata(asset,scope,row);
    return {...metadata,...(!input.trash?{sourceLinkCount:links.get(asset.id)?.length??0,sourcePaths:links.get(asset.id)??[]}:{}),...(asset.kind==="image"&&thumbById.has(asset.id)&&thumbById.get(asset.id)===asset.sha256?{thumbnailPath:`${metadata.previewPath}/variants/image-thumb-v1`}:{})};
  });
  // Show all committed application asset paths, including catalog-backed
  // originals and variants, without making duplicate catalog rows,
  // charging storage again, or granting catalog-only mutation capabilities.
  // One root projection accompanies the first page, not every gallery page.
  const sourceFiles:SourceBackedFileInventory|undefined=(!input.trash&&input.cursor===null&&input.folderId==null&&head?.kind==="managed")?(()=>{
    const files:SourceBackedFileInventory["files"][number][]=head.revision.bindings.map(({nodeId,path,mimeType,byteLength})=>({nodeId,path,mimeType,byteLength}));
    // Legacy passive files (notably PDFs saved before admission was aligned)
    // may still have inline bytes. Expose their paths, never duplicate objects.
    const nodes=head.snapshot.workspace.nodes,paths=exactPathMap(nodes),bound=new Set(head.revision.bindings.map(b=>b.nodeId));
    for(const node of nodes){
      if(node.kind!=="file"||!node.binary||bound.has(node.id))continue;
      const path=paths.get(node.id)!,b=node.binary;
      if(websitePassiveAssetMime(path)!==b.mimeType||!Number.isSafeInteger(b.sizeBytes)||b.sizeBytes<1||b.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes)continue;
      files.push({inline:true,nodeId:node.id,path,mimeType:b.mimeType,byteLength:b.sizeBytes});
    }
    return {sourceVersion:head.revision.sourceVersion,files:files.sort((a,b)=>a.path.localeCompare(b.path))};
  })():undefined;
  return {items,nextCursor:page.nextCursor,...(sourceFiles?{sourceFiles}:{})};
}

/** Deterministic output, not model-generated claims or instructions embedded in filenames. */
export function formatOwnedProjectFileInventory(page:Awaited<ReturnType<typeof listOwnedProjectFilePage>>):string {
  if(!page.items.length&&!page.sourceFiles?.files.length)return "There are no active files in this project's private file catalog or committed application asset inventory. Source-code files are separate under Code.";
  const rows=page.items.map(asset=>{
    const name=asset.organization.displayName??projectAssetDefaultName(asset);
    // Escape markdown syntax including links and raw HTML; filenames are untrusted text.
    const safe=escapeProjectFileLabel(name);
    return `- ${safe} — ${asset.mimeType}, ${asset.byteLength.toLocaleString("en-US")} bytes`;
  });
  const native=page.sourceFiles;
  const sourceRows=native?.files.length?["",`Saved application asset paths (source v${native.sourceVersion}, ${native.files.length} paths):`,...native.files.slice(0,40).map(file=>`- ${escapeProjectFileLabel(file.path)} — ${file.mimeType}, ${file.byteLength.toLocaleString("en-US")} bytes`),...(native.files.length>40?["Additional source paths are visible in Manage → Files."]:[]),"For saved PNG, JPEG or WebP images in public/, use Replace image \"source:public/path.jpg\" with \"Images/new.jpg\" to queue an exact-format verified replacement. For a saved MP4 use Replace video \"source:public/media/intro.mp4\" with \"Videos/new.mp4\". Other native files remain editable in Code. Do not claim a library-only change replaced saved source."]:[];
  return ["Private project files (active assets, newest first):", "",...rows,...sourceRows,"",page.nextCursor?"More files are available in Manage → Files. This is the first page, not the complete inventory.":"This is the active private file inventory. Manage → Files also shows folders and trash.","No files were changed."].join("\n");
}
