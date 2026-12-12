import {beforeEach,describe,expect,it,vi} from "vitest";
import type {BuildMediaVariantRecord} from "@zoeskoul/build-application";
const f=vi.hoisted(()=>({transaction:vi.fn(),lock:vi.fn(),settle:vi.fn(),attempt:vi.fn(),source:vi.fn(),find:vi.fn(),create:vi.fn(),update:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction}}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({lockPlatformResourceAccount:f.lock,meteredMediaVariantOperation:()=>({userId:"owner_test",resource:"build_managed_binary_bytes",operationKey:"variant-key"}),settleMeteredMediaVariantInTransaction:f.settle}));
vi.mock("@zoeskoul/db",()=>({Prisma:{TransactionIsolationLevel:{ReadCommitted:"ReadCommitted",Serializable:"Serializable"}}}));
vi.mock("@zoeskoul/build-application",()=>({BuildMediaStorageError:Error}));
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
const ownerId="owner_test",buildProjectId="build_test",sourceAssetId="asset_test",sourceSha256="a".repeat(64),profileId="image-card-v1";
const identity=`project-media-variants/${ownerId}/${buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
const sha256="b".repeat(64);
const row:BuildMediaVariantRecord={identity,ownerId,buildProjectId,sourceAssetId,sourceSha256,profileId,sha256,objectKey:`${identity}/${sha256}`,providerId:"cloudflare",mimeType:"image/webp",byteLength:123,width:100,height:100,durationMs:null,hasAudio:false};
const tx={buildMediaOptimizationAttempt:{findFirst:f.attempt,updateMany:f.update},buildMediaAsset:{findFirst:f.source},buildMediaVariant:{findUnique:f.find,create:f.create}};
beforeEach(()=>{vi.resetAllMocks();f.transaction.mockImplementation(async cb=>cb(tx));f.attempt.mockResolvedValue({identity,state:"reserved"});f.source.mockResolvedValue({id:sourceAssetId});f.find.mockResolvedValue(null);f.create.mockResolvedValue(row);f.update.mockResolvedValue({count:1});});
describe("metered optimized-media catalog commit",()=>{
  it("commits verified catalog metadata and storage settlement in the same transaction",async()=>{
    expect(await createPrismaBuildMediaVariantCatalog(ownerId).insertIfAbsent(row)).toEqual(row);
    expect(f.transaction).toHaveBeenCalledTimes(1);expect(f.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"ReadCommitted"});
    expect(f.lock.mock.invocationCallOrder[0]).toBeLessThan(f.attempt.mock.invocationCallOrder[0]!);
    expect(f.create.mock.invocationCallOrder[0]).toBeLessThan(f.settle.mock.invocationCallOrder[0]!);
    expect(f.settle).toHaveBeenCalledWith(tx,{ownerId,identity,actualBytes:123n});
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({where:{identity,ownerId,state:"reserved"},data:expect.objectContaining({state:"ready"})}));
  });
  it("refuses a missing claim, foreign owner or conflicting immutable bytes",async()=>{
    const catalog=createPrismaBuildMediaVariantCatalog(ownerId);
    f.attempt.mockResolvedValueOnce(null);
    await expect(catalog.insertIfAbsent(row)).rejects.toThrow("MEDIA_VARIANT_STORAGE_INTENT_REQUIRED");
    await expect(catalog.insertIfAbsent({...row,ownerId:"foreign_owner"})).rejects.toThrow("BUILD_MEDIA_ACCESS_DENIED");
    f.find.mockResolvedValue({...row,byteLength:124});
    await expect(catalog.insertIfAbsent(row)).rejects.toThrow("BUILD_MEDIA_VARIANT_IMMUTABLE_CONFLICT");
    expect(f.create).not.toHaveBeenCalled();expect(f.settle).not.toHaveBeenCalled();
  });
  it("reuses exact committed metadata and delegates idempotent settlement",async()=>{
    f.find.mockResolvedValue(row);f.attempt.mockResolvedValue({identity,state:"ready"});
    expect(await createPrismaBuildMediaVariantCatalog(ownerId).insertIfAbsent(row)).toEqual(row);
    expect(f.create).not.toHaveBeenCalled();expect(f.settle).toHaveBeenCalledWith(tx,{ownerId,identity,actualBytes:123n});
  });
});
