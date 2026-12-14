import {beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({owner:vi.fn(),list:vi.fn(),metadata:vi.fn(),folder:vi.fn(),catalog:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./prismaBuildMediaCatalog",()=>({createPrismaBuildMediaCatalog:f.catalog}));
vi.mock("./projectFileOrganization",()=>({readOwnedFileOrganization:f.metadata,requireOwnedProjectFolder:f.folder}));
import {listOwnedProjectFilePage,formatOwnedProjectFileInventory} from "./projectFileInventory";
import {projectUploadAssetId} from "./projectUploadIdentity";
import {createHash} from "node:crypto";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const asset={id:"asset_"+"a".repeat(32),kind:"file",origin:"uploaded",mimeType:"text/plain",width:null,height:null,byteLength:12,altText:null,originalFileName:"Notes.txt",objectKey:"private-key",sha256:"a".repeat(64)};
const folderId="folder_"+"b".repeat(32);
const row={id:asset.id,folderId,displayName:"[report](example).txt",trashedAt:null};
beforeEach(()=>{vi.resetAllMocks();f.owner.mockResolvedValue(scope.ownerId);f.catalog.mockReturnValue({ownership:{getActiveProjectOwnerId:f.owner},list:f.list});f.list.mockResolvedValue({items:[asset],nextCursor:null});f.metadata.mockResolvedValue([row]);});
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
