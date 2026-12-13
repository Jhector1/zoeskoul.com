import {beforeEach,describe,expect,it,vi} from "vitest";
import {buildMediaObjectKey,parseBuildMediaAsset} from "@zoeskoul/build-application";

const f=vi.hoisted(()=>{
 const tx={buildProject:{findFirst:vi.fn()},buildMediaAsset:{createMany:vi.fn(),updateMany:vi.fn(),findUnique:vi.fn()}};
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
const pending={...fields,ownerId:scope.ownerId,buildProjectId:scope.buildProjectId,state:"pending"};
const writableWhere={id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null},
 resources:{none:{type:"preview_origin",provider:"zoebuild-fly-preview-v1",status:{in:["deleting","deleted"]}}}};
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
