import {describe,it,expect,vi} from "vitest";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {readNativeRetainedStorageInventory} from "./platformResourceLedger";
const base={sourceHeads:10n,sourceRevisions:20n,agentCheckpoints:30n,managedManifests:40n,
 compiledArtifactFiles:50n,applicationData:0n,managedBinaryIntents:60n,galleryAssets:70n,mediaVariants:80n,
 distinctRecordedObjects:150n,remoteImages:80n,remoteVideos:50n,remoteOther:20n,sharedObjectKeys:1n,objectMetadataConflicts:0n};
function fixture(row:Record<string,unknown>={...base}, initialized=true){
 const tx={platformResourceAccount:{findUnique:vi.fn(async()=>initialized?{includedUnits:1000n,usedUnits:60n,meteredAt:new Date()}:null)},
 platformResourceGrant:{aggregate:vi.fn(async()=>({_sum:{units:100n},_max:{units:2000n}}))},
 platformResourceReservation:{aggregate:vi.fn(async()=>({_sum:{maximumUnits:25n}}))},
 $queryRaw:vi.fn(async(strings:TemplateStringsArray,...values:unknown[])=>strings.join(" ").includes('WITH owned')?[row]:[{bytes:60n}])};
 const transaction=vi.fn(async(fn:(t:Prisma.TransactionClient)=>Promise<unknown>)=>fn(tx as unknown as Prisma.TransactionClient));
 return {tx,transaction,client:{$transaction:transaction} as unknown as PrismaClient};
}
describe("retained storage inventory",()=>{
 it("reports exact bytes without adding observed objects to existing ledger",async()=>{
  const f=fixture();const result=await readNativeRetainedStorageInventory(f.client,"owner");
  expect(result.capacity).toMatchObject({used:"60",reserved:"25",included:"2000",purchased:"100",limit:"2100"});
  expect(result.inventory).toMatchObject({accounting:"observation_only",retainedDatabaseBytes:"150",recordedRemoteObjectBytes:"150",observedTotalBytes:"300"});
  expect(result.inventory.categories).toEqual({source:"10",revisions:"20",drafts:"30",manifests:"40",artifacts:"50",applicationData:"0",images:"80",videos:"50",other:"20"});
  expect(f.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"RepeatableRead"});
  const [sql,...parameters]=f.tx.$queryRaw.mock.calls[0];
  expect(parameters.every(v=>v==="owner")).toBe(true);expect(sql.join(" ")).toContain('c."ownerId"=');
  expect(sql.join(" ")).not.toContain('archivedAt');expect(sql.join(" ")).toContain('GROUP BY "objectKey"');
  expect(sql.join(" ")).not.toContain("octet_length");
  expect(sql.join(" ")).not.toContain("convert_to");
  expect(sql.join(" ")).not.toContain('"BuildNativeDataRecord"');
  expect(sql.join(" ")).toContain('0::bigint AS "applicationData"');
  expect(sql.join(" ").match(/SUM\([^)]*"retainedPayloadBytes"\)/g)).toHaveLength(5);
 });
 it("keeps precision above Number.MAX_SAFE_INTEGER and handles zero",async()=>{
  const f=fixture({...base,sourceHeads:9007199254740993n,sourceRevisions:0n});
  expect((await readNativeRetainedStorageInventory(f.client,"owner")).inventory.retainedDatabaseBytes).toBe("9007199254741113");
 });
 it("projects missing accounts without creating one",async()=>{
  const f=fixture({...base},false);const r=await readNativeRetainedStorageInventory(f.client,"owner");
  expect(r.accountInitialized).toBe(false);expect(r.capacity.used).toBe("60");expect(f.tx.$queryRaw).toHaveBeenCalledTimes(2);
 });
 it("rejects non-additive category totals",async()=>{
  await expect(readNativeRetainedStorageInventory(fixture({...base,remoteVideos:51n}).client,"owner")).rejects.toThrow("NATIVE_STORAGE_CATEGORY_TOTAL_MISMATCH");
 });
 it("rejects inconsistent object metadata",async()=>{
  const f=fixture({...base,objectMetadataConflicts:1n});await expect(readNativeRetainedStorageInventory(f.client,"owner")).rejects.toThrow("NATIVE_STORAGE_OBJECT_IDENTITY_CONFLICT");
 });
 it("rejects invalid quantities and missing owner",async()=>{
  for(const sourceHeads of [-1n,"10",10,undefined]) await expect(readNativeRetainedStorageInventory(fixture({...base,sourceHeads}).client,"owner")).rejects.toThrow("NATIVE_STORAGE_INVENTORY_INVALID");
  const f=fixture();await expect(readNativeRetainedStorageInventory(f.client,"")).rejects.toThrow("RESOURCE_INVALID_OWNER");expect(f.transaction).not.toHaveBeenCalled();
 });
});
