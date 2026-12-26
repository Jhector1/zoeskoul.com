import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({thumbs:vi.fn(),owner:vi.fn(),list:vi.fn(),metadata:vi.fn(),folder:vi.fn(),catalog:vi.fn(),head:vi.fn(),tx:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:async()=>[],buildMediaVariant:{findMany:f.thumbs},$transaction:f.tx}}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:f.catalog}));
vi.mock("./readManagedBinaryRevisionInTransaction",()=>({readManagedBinaryRevisionInTransaction:f.head}));
vi.mock("./projectFileOrganization",()=>({readOwnedFileOrganization:f.metadata,requireOwnedProjectFolder:f.folder}));
import {listOwnedProjectFilePage,formatOwnedProjectFileInventory} from "./projectFileInventory";
import {projectUploadAssetId} from "./projectUploadIdentity";
import {createHash} from "node:crypto";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const asset={id:"asset_"+"a".repeat(32),kind:"file",origin:"uploaded",mimeType:"text/plain",width:null,height:null,byteLength:12,altText:null,originalFileName:"Notes.txt",objectKey:"private-key",sha256:"a".repeat(64)};
const folderId="folder_"+"b".repeat(32);
const row={id:asset.id,folderId,displayName:"[report](example).txt",trashedAt:null};
beforeEach(()=>{vi.resetAllMocks();f.tx.mockImplementation(fn=>fn({}));f.head.mockResolvedValue({kind:"legacy",workspace:{nodes:[]}});f.owner.mockResolvedValue(scope.ownerId);f.catalog.mockReturnValue({ownership:{getActiveProjectOwnerId:f.owner},list:f.list});f.list.mockResolvedValue({items:[asset],nextCursor:null});f.metadata.mockResolvedValue([row]);});
describe("shared private file inventory",()=>{
 it("lists only canonical scoped metadata and never exposes R2 keys",async()=>{
  const page=await listOwnedProjectFilePage(scope,{cursor:null,folderId});
  expect(f.folder).toHaveBeenCalledWith(scope,folderId);
  expect(f.list).toHaveBeenCalledWith(scope,null);
  expect(f.metadata).toHaveBeenCalledWith(scope,[asset.id]);
  expect(page.items[0]?.organization).toEqual({folderId,displayName:row.displayName});
  expect(page.items[0]).not.toHaveProperty("objectKey");expect(page.items[0]).not.toHaveProperty("sha256");
  expect(formatOwnedProjectFileInventory(page)).toContain("No files were changed.");
  expect(formatOwnedProjectFileInventory(page)).not.toContain("[report](example)");
 });
 it("rejects foreign owners before listing",async()=>{
  f.owner.mockResolvedValue("other_owner");await expect(listOwnedProjectFilePage(scope,{cursor:null})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  expect(f.list).not.toHaveBeenCalled();expect(f.metadata).not.toHaveBeenCalled();
 });
 it("fails closed on organization drift and conflicting trash state",async()=>{
  f.metadata.mockResolvedValueOnce([{...row,folderId:null}]);await expect(listOwnedProjectFilePage(scope,{cursor:null,folderId})).rejects.toMatchObject({status:409});
  f.metadata.mockResolvedValueOnce([{...row,trashedAt:new Date()}]);await expect(listOwnedProjectFilePage(scope,{cursor:null})).rejects.toMatchObject({status:409});
  f.metadata.mockResolvedValueOnce([]);await expect(listOwnedProjectFilePage(scope,{cursor:null})).rejects.toMatchObject({status:409});
 });
 it("discloses partial pages and does not claim an empty folder is an empty project",async()=>{
  const page=await listOwnedProjectFilePage(scope,{cursor:null});
  expect(formatOwnedProjectFileInventory({...page,nextCursor:asset.id})).toContain("not the complete inventory");
  expect(formatOwnedProjectFileInventory({items:[],nextCursor:null})).toContain("no active files");
 });
 it("preserves all previous root and folder upload identity namespaces",()=>{
  const bytes=new TextEncoder().encode("hello");const sha=createHash("sha256").update(bytes).digest("hex");
  const identities=[["zoe-upload-v1",scope.ownerId,scope.buildProjectId],["zoe-upload-folder-v1",scope.ownerId,scope.buildProjectId,folderId,"logo.png"],["zoe-file-upload-v1",scope.ownerId,scope.buildProjectId,"Notes.txt","text/plain"],["zoe-file-upload-folder-v1",scope.ownerId,scope.buildProjectId,folderId,"Notes.txt","text/plain"]];
  for(const identity of identities)expect(projectUploadAssetId(identity,bytes)).toBe("asset_"+createHash("sha256").update(JSON.stringify([...identity,sha])).digest("hex").slice(0,32));
 });
});

it("returns a thumbnail only for a matching owner-scoped source digest",async()=>{
 const image={...asset,kind:"image",mimeType:"image/png",width:9151,height:7259};f.list.mockResolvedValue({items:[image],nextCursor:null});
 f.thumbs.mockResolvedValue([{sourceAssetId:asset.id,sourceSha256:asset.sha256}]);
 expect((await listOwnedProjectFilePage(scope,{cursor:null})).items[0]).toMatchObject({thumbnailPath:`/api/build/projects/${scope.buildProjectId}/media/${asset.id}/variants/image-thumb-v1`});
 expect(f.thumbs).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,profileId:"image-thumb-v1"})}));
 f.thumbs.mockResolvedValue([{sourceAssetId:asset.id,sourceSha256:"b".repeat(64)}]);
 expect((await listOwnedProjectFilePage(scope,{cursor:null})).items[0]).not.toHaveProperty("thumbnailPath");
});

it("projects native source files on the root page for Manage and Zoe AI without copying storage records",async()=>{
 const native={...scope,nodeId:"node_logo",path:"public/logo.jpg",mimeType:"image/jpeg",byteLength:123,assetId:"asset_native",sha256:"private-digest",objectKey:"private-key"};
 f.head.mockResolvedValue({kind:"managed",snapshot:{workspace:{nodes:[{id:"folder_public",kind:"folder",name:"public",parentId:null},{id:"node_pdf",kind:"file",name:"legacy.pdf",parentId:"folder_public",content:"",binary:{mimeType:"application/pdf",sizeBytes:42,data:"private-inline"}}]}},nativeAssetIds:[native.assetId],revision:{sourceVersion:4,bindings:[native,{...native,nodeId:"node_variant",path:"public/hero.webp",mimeType:"image/webp",variant:{sourceAssetId:asset.id}},{...native,nodeId:"node_original",assetId:asset.id,path:"public/catalog.png"}]}});
 f.metadata.mockResolvedValue([{...row,folderId:null}]);
 const page=await listOwnedProjectFilePage(scope,{cursor:null,folderId:null});
 expect(page.items[0]?.sourceLinkCount).toBe(2);
 expect(page.sourceFiles).toEqual({sourceVersion:4,files:[{nodeId:"node_original",path:"public/catalog.png",mimeType:"image/jpeg",byteLength:123},{nodeId:"node_variant",path:"public/hero.webp",mimeType:"image/webp",byteLength:123},{inline:true,nodeId:"node_pdf",path:"public/legacy.pdf",mimeType:"application/pdf",byteLength:42},{nodeId:"node_logo",path:"public/logo.jpg",mimeType:"image/jpeg",byteLength:123}]});
 expect(JSON.stringify(page.sourceFiles)).not.toContain("private-");
 expect((await listOwnedProjectFilePage(scope,{cursor:null})).sourceFiles).toEqual(page.sourceFiles);
 expect(formatOwnedProjectFileInventory(page)).toContain("public/logo\\.jpg");
 f.metadata.mockResolvedValue([row]);
 expect((await listOwnedProjectFilePage(scope,{cursor:null,folderId})).sourceFiles).toBeUndefined();
 expect((await listOwnedProjectFilePage(scope,{cursor:asset.id})).sourceFiles).toBeUndefined();
});
