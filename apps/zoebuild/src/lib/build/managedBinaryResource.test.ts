import {describe,it,expect,vi,beforeEach} from "vitest";
import type {Prisma} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
const ledger=vi.hoisted(()=>({reserve:vi.fn(),finish:vi.fn()}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",async importOriginal=>({
 ...await importOriginal<typeof import("@zoeskoul/platform-server/billing/platformResourceLedger")>(),
 reservePlatformResourceInTransaction:ledger.reserve,finishPlatformResourceInTransaction:ledger.finish
}));
import {managedBinaryIncludedBytes,reserveManagedBinaryUpload,settleManagedBinaryUpload,MANAGED_BINARY_RESOURCE} from "./managedBinaryResource";
const input={ownerId:"owner",assetId:"asset_123",byteLength:25};
function fixture(existing:boolean){
 const tx={platformResourceAccount:{findUnique:vi.fn(async()=>existing?{}:null),createMany:vi.fn()},$queryRaw:vi.fn(async()=>[{bytes:123n}])};
 return {tx,raw:tx as unknown as Prisma.TransactionClient};
}
beforeEach(()=>{vi.resetAllMocks();ledger.reserve.mockResolvedValue({kind:"reserved"});ledger.finish.mockResolvedValue({changed:true});});
describe("canonical native file resource",()=>{
 it("has configurable exact included capacity and rejects malformed settings",()=>{
  expect(managedBinaryIncludedBytes({})).toBe(1073741824n);
  expect(managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:"0"})).toBe(0n);
  expect(managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:"9007199254740993"})).toBe(9007199254740993n);
  for(const value of ["-1","01","1.5","1e9","9223372036854775808"])expect(()=>managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:value})).toThrow();
 });
 it("initializes only missing accounts with retained intent bytes",async()=>{
  const f=fixture(false);await reserveManagedBinaryUpload(f.raw,input);
  expect(f.tx.platformResourceAccount.createMany).toHaveBeenCalledWith({data:[expect.objectContaining({userId:"owner",resource:MANAGED_BINARY_RESOURCE,usedUnits:123n})],skipDuplicates:true});
  expect(ledger.reserve).toHaveBeenCalledWith(f.raw,{userId:"owner",resource:MANAGED_BINARY_RESOURCE,operationKey:"asset_123",maximumUnits:25n});
 });
 it("does not rescan or overwrite an existing account",async()=>{
  const f=fixture(true);await reserveManagedBinaryUpload(f.raw,input);expect(f.tx.$queryRaw).not.toHaveBeenCalled();expect(f.tx.platformResourceAccount.createMany).not.toHaveBeenCalled();
 });
 it("preserves structured shortfall and rejects reservation replay",async()=>{
  const f=fixture(true);ledger.reserve.mockResolvedValueOnce({kind:"capacity_required",shortfall:"7",capacity:{remaining:"18"}});
  await expect(reserveManagedBinaryUpload(f.raw,input)).rejects.toMatchObject({name:"ManagedBinaryCapacityRequired",shortfall:"7",capacity:{remaining:"18"}});
  ledger.reserve.mockResolvedValueOnce({kind:"existing"});await expect(reserveManagedBinaryUpload(f.raw,input)).rejects.toThrow("MANAGED_BINARY_RESERVATION_CONFLICT");
 });
 it("settles exactly the verified bytes using the original operation key",async()=>{
  const f=fixture(true);await settleManagedBinaryUpload(f.raw,input);
  expect(ledger.finish).toHaveBeenCalledWith(f.raw,{userId:"owner",resource:MANAGED_BINARY_RESOURCE,operationKey:"asset_123",outcome:"settled",actualUnits:25n});
  ledger.finish.mockResolvedValueOnce({changed:false});await expect(settleManagedBinaryUpload(f.raw,input)).rejects.toThrow("MANAGED_BINARY_SETTLEMENT_CONFLICT");
 });
 it("passes the administrator support admission flag through to the resource ledger",async()=>{
  const f=fixture(true);await reserveManagedBinaryUpload(f.raw,{...input,admitBeyondCapacity:true});
  expect(ledger.reserve).toHaveBeenCalledWith(f.raw,{userId:"owner",resource:MANAGED_BINARY_RESOURCE,operationKey:"asset_123",maximumUnits:25n,admitBeyondCapacity:true});
  await reserveManagedBinaryUpload(f.raw,input);
  expect(ledger.reserve).toHaveBeenLastCalledWith(f.raw,{userId:"owner",resource:MANAGED_BINARY_RESOURCE,operationKey:"asset_123",maximumUnits:25n});
 });
});
