import {beforeEach,describe,expect,it,vi} from "vitest";
import {buildMediaObjectKey,parseBuildMediaAsset} from "@zoeskoul/build-application";

const f=vi.hoisted(()=>{
 const tx={buildProject:{findFirst:vi.fn()},buildProjectFileFolder:{findFirst:vi.fn()},buildMediaAsset:{createMany:vi.fn(),updateMany:vi.fn(),findUnique:vi.fn(),findFirst:vi.fn(),findMany:vi.fn()}};
 return {tx,prisma:{...tx,$transaction:vi.fn()}};
});
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:f.prisma}));
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
const scope={ownerId:"owner_test",buildProjectId:"project_test"};
const id="asset_1234567890",sha256="a".repeat(64);
const asset=parseBuildMediaAsset({id,scope,kind:"image",origin:"uploaded",visibility:"private",state:"ready",
 sha256,objectKey:buildMediaObjectKey(scope,id,sha256),mimeType:"image/png",byteLength:24,width:1,height:1,
 durationMs:null,altText:null,providerId:null,modelId:null},scope);
const {scope:_scope,...fields}=asset;
const pending={...fields,byteLength:BigInt(fields.byteLength),ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,state:"pending"};
const writableWhere={id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null},
 resources:{none:{type:"preview_origin",provider:{in:["zoebuild-fly-preview-v1","zoebuild-cloudflare-pages-preview-v1"]},status:{in:["deleting","deleted"]}}}};
beforeEach(()=>{
 vi.resetAllMocks();
 f.prisma.$transaction.mockImplementation(async(fn)=>fn(f.tx));
 f.tx.buildProject.findFirst.mockResolvedValue({id:scope.buildProjectId,codeProject:{ownerId:scope.ownerId,archivedAt:null}});
 f.tx.buildMediaAsset.createMany.mockResolvedValue({count:1});
 f.tx.buildMediaAsset.updateMany.mockResolvedValue({count:1});
});
describe("durable original media write admission",()=>{
 it("reserves exact identity in a serializable active-owner transaction",async()=>{
  f.tx.buildMediaAsset.findUnique.mockResolvedValue(pending);
  expect(await createPrismaBuildMediaCatalog().catalog.reserve(asset)).toBe("pending");
  expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
  expect(f.tx.buildProject.findFirst).toHaveBeenLastCalledWith({where:writableWhere,select:{id:true}});
  expect(f.tx.buildMediaAsset.createMany).toHaveBeenCalledWith({data:[pending],skipDuplicates:true});
  expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 });
 it("rejects a project that became unavailable after the advisory owner lookup",async()=>{
  f.tx.buildProject.findFirst.mockResolvedValueOnce({codeProject:{ownerId:scope.ownerId,archivedAt:null}}).mockResolvedValueOnce(null);
  await expect(createPrismaBuildMediaCatalog().catalog.reserve(asset)).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
  expect(f.tx.buildMediaAsset.createMany).not.toHaveBeenCalled();
 });
 it("promotes only exact pending identity; never inserts during completion",async()=>{
  f.tx.buildMediaAsset.findUnique.mockResolvedValue({...pending,state:"ready"});
  expect(await createPrismaBuildMediaCatalog().catalog.commit(asset)).toEqual(asset);
  expect(f.tx.buildMediaAsset.updateMany).toHaveBeenCalledWith({where:pending,data:{state:"ready"}});
  expect(f.tx.buildMediaAsset.createMany).not.toHaveBeenCalled();
 });
 it("rejects a missing completion row without recreating it",async()=>{
  f.tx.buildMediaAsset.findUnique.mockResolvedValue(null);
  await expect(createPrismaBuildMediaCatalog().catalog.commit(asset)).rejects.toThrow("BUILD_MEDIA_IMMUTABLE_CONFLICT");
  expect(f.tx.buildMediaAsset.createMany).not.toHaveBeenCalled();
 });
});

// Organization is a view of the canonical catalog, never a separate asset identity.
it("filters managed listing and cursors by the exact private folder",async()=>{
 const folderId=`folder_${"a".repeat(32)}`;
 f.tx.buildMediaAsset.findMany.mockResolvedValue([{...pending,state:"ready",folderId,displayName:"Logo.png"}]);
 expect(await createPrismaBuildMediaCatalog("all",folderId).list(scope,null)).toEqual({items:[asset],nextCursor:null});
 expect(f.tx.buildMediaAsset.findMany).toHaveBeenCalledWith({where:{buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,visibility:"private",state:"ready",trashedAt:null,folderId,kind:{in:["image","video","file"]}},orderBy:[{createdAt:"desc"},{id:"desc"}],take:41});
 f.tx.buildMediaAsset.findFirst.mockResolvedValue(null);
 await expect(createPrismaBuildMediaCatalog("all",folderId).list(scope,id)).rejects.toThrow("BUILD_MEDIA_CURSOR_INVALID");
 expect(f.tx.buildMediaAsset.findFirst).toHaveBeenCalledWith({where:{id,buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,folderId,trashedAt:null,visibility:"private",kind:{in:["image","video","file"]}}});
});

it("keeps existing direct references readable but excludes trash from ordinary lists",async()=>{
 const trashedAt=new Date("2026-12-14T00:00:00.000Z");
 f.tx.buildMediaAsset.findFirst.mockResolvedValue({...pending,state:"ready",trashedAt});
 expect(await createPrismaBuildMediaCatalog().catalog.find(scope,id)).toEqual(asset);
 expect(f.tx.buildMediaAsset.findFirst).toHaveBeenLastCalledWith({where:{id,buildProjectId:scope.buildProjectId,ownerId:scope.ownerId}});
 f.tx.buildMediaAsset.findMany.mockResolvedValue([]);
 await createPrismaBuildMediaCatalog().list(scope,null);
 expect(f.tx.buildMediaAsset.findMany.mock.calls.at(-1)?.[0].where).toMatchObject({trashedAt:null});
 f.tx.buildMediaAsset.findMany.mockResolvedValue([{...pending,state:"ready",trashedAt}]);
 expect(await createPrismaBuildMediaCatalog("all",undefined,{trash:true}).list(scope,null)).toEqual({items:[asset],nextCursor:null});
 expect(f.tx.buildMediaAsset.findMany.mock.calls.at(-1)?.[0].where).toMatchObject({trashedAt:{not:null}});
});
it("sets destination only during initial immutable reserve and never moves an existing upload on replay",async()=>{
 const folderId=`folder_${"a".repeat(32)}`;
 const bound=createPrismaBuildMediaCatalog("image",undefined,{initialFolderId:folderId,initialDisplayName:"Logo.png"});
 f.tx.buildProjectFileFolder.findFirst.mockResolvedValue({id:folderId});
 f.tx.buildMediaAsset.findUnique.mockResolvedValue({...pending,state:"ready",folderId:null,displayName:"Moved.png"});
 expect(await bound.catalog.reserve(asset)).toBe("ready");
 expect(f.tx.buildMediaAsset.createMany).toHaveBeenCalledWith({data:[{...pending,folderId,displayName:"Logo.png"}],skipDuplicates:true});
 expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
 f.tx.buildProjectFileFolder.findFirst.mockResolvedValue(null);
 await expect(bound.catalog.reserve(asset)).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
 expect(f.tx.buildMediaAsset.createMany).toHaveBeenCalledTimes(1);
});

it("retains the first valid root image filename without mutating an existing immutable upload",async()=>{
 const bound=createPrismaBuildMediaCatalog("image",undefined,{initialDisplayName:"Artwork.webp"});
 await expect(bound.catalog.reserve(asset)).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
 expect(f.tx.buildMediaAsset.createMany).not.toHaveBeenCalled();
 const named=createPrismaBuildMediaCatalog("image",undefined,{initialDisplayName:"Artwork.png"});
 f.tx.buildMediaAsset.findUnique.mockResolvedValue({...pending,state:"ready",folderId:"folder_"+"a".repeat(32),displayName:"Renamed.png"});
 await named.catalog.reserve(asset);
 expect(f.tx.buildMediaAsset.createMany).toHaveBeenCalledWith({data:[{...pending,displayName:"Artwork.png"}],skipDuplicates:true});
 expect(f.tx.buildMediaAsset.updateMany).not.toHaveBeenCalled();
});
