import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { managedBinaryIncludedBytes, finishPlatformResourceInTransaction, reservePlatformResource, reservePlatformResourceInTransaction, readPlatformResourceCapacity } from "./platformResourceLedger";
const key = { userId: "owner", resource: "build_media_bytes", operationKey: "upload-1" } as const;
function fixture() {
  const account = { includedUnits: 100n, usedUnits: 60n, meteredAt: new Date() as Date | null };
  type Reservation = { maximumUnits: bigint; settledUnits: bigint; state: "reserved" | "settled" | "released" };
  let prior: Reservation | null = null;
  const tx = {
    $queryRaw: vi.fn(async () => [{ userId: key.userId }]),
    platformResourceAccount: { findUnique: vi.fn(async () => account), findUniqueOrThrow: vi.fn(async () => account), update: vi.fn(async () => ({})) },
    platformResourceGrant: { aggregate: vi.fn(async (_args?: unknown):Promise<{_sum?:{units:bigint};_max?:{units:bigint|null}}> => ({ _sum: { units: 20n } })) },
    platformResourceReservation: {
      findUnique: vi.fn(async () => prior),
      findUniqueOrThrow: vi.fn(async () => { if (!prior) throw Error("missing"); return prior; }),
      aggregate: vi.fn(async () => ({ _sum: { maximumUnits: 30n } })),
      create: vi.fn(async () => ({})), update: vi.fn(async () => ({})),
    },
  };
  const transaction = vi.fn(async (fn: (t: Prisma.TransactionClient) => Promise<unknown>) => fn(tx as unknown as Prisma.TransactionClient));
  return { account, tx, client: { $transaction: transaction } as unknown as PrismaClient,
    transaction, setPrior: (p: Reservation) => { prior = p; }, raw: tx as unknown as Prisma.TransactionClient };
}
describe("durable resource reservation protocol", () => {
  it("locks owner/resource, counts active grants and pending usage and accepts exact fit", async () => {
    const f = fixture();
    expect(await reservePlatformResource(f.client, { ...key, maximumUnits: 30n })).toEqual({ kind: "reserved", state: "reserved" });
    expect(f.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "ReadCommitted" });
    expect(f.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(f.tx.platformResourceGrant.aggregate.mock.invocationCallOrder[0]);
    expect(f.tx.platformResourceGrant.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: "owner", resource: key.resource, revokedAt: null }) }));
    expect(f.tx.platformResourceReservation.create).toHaveBeenCalledWith({ data: { ...key, maximumUnits: 30n } });
  });
  it("composes a reservation within the caller's transaction without starting another", async () => {
    const f = fixture();
    expect(await reservePlatformResourceInTransaction(f.raw, { ...key, maximumUnits: 30n })).toMatchObject({ kind: "reserved" });
    expect(f.transaction).not.toHaveBeenCalled();
    expect(f.tx.platformResourceReservation.create).toHaveBeenCalledTimes(1);
  });
  it("does not create an intent reservation on replay or shortfall in caller transaction", async () => {
    const f = fixture();
    expect(await reservePlatformResourceInTransaction(f.raw, { ...key, maximumUnits: 31n })).toMatchObject({ kind: "capacity_required" });
    f.setPrior({ maximumUnits: 30n, settledUnits: 0n, state: "reserved" });
    expect(await reservePlatformResourceInTransaction(f.raw, { ...key, maximumUnits: 30n })).toMatchObject({ kind: "existing" });
    expect(f.tx.platformResourceReservation.create).not.toHaveBeenCalled();
  });
  it("reports shortfall without creating a reservation", async () => {
    const f = fixture();
    expect(await reservePlatformResource(f.client, { ...key, maximumUnits: 31n })).toMatchObject({ kind: "capacity_required", shortfall: "1" });
    expect(f.tx.platformResourceReservation.create).not.toHaveBeenCalled();
  });
  it("does not admit growth before authoritative metering exists", async () => {
    const f = fixture(); f.account.meteredAt = null;
    await expect(reservePlatformResource(f.client, { ...key, maximumUnits: 1n })).rejects.toThrow("RESOURCE_METERING_UNAVAILABLE");
    expect(f.tx.platformResourceReservation.create).not.toHaveBeenCalled();
  });
  it("reports existing state, rejecting a reused key with a changed amount", async () => {
    const f = fixture(); f.setPrior({ maximumUnits: 10n, settledUnits: 0n, state: "reserved" });
    expect(await reservePlatformResource(f.client, { ...key, maximumUnits: 10n })).toEqual({ kind: "existing", state: "reserved" });
    await expect(reservePlatformResource(f.client, { ...key, maximumUnits: 11n })).rejects.toThrow("RESOURCE_OPERATION_CONFLICT");
    expect(f.tx.platformResourceReservation.create).not.toHaveBeenCalled();
  });
  it("settles actual units only, in the caller's transaction", async () => {
    const f = fixture(); f.setPrior({ maximumUnits: 10n, settledUnits: 0n, state: "reserved" });
    expect(await finishPlatformResourceInTransaction(f.raw, { ...key, outcome: "settled", actualUnits: 7n })).toEqual({ changed: true });
    expect(f.tx.platformResourceAccount.update).toHaveBeenCalledWith({ where: { userId_resource: { userId: key.userId, resource: key.resource } }, data: { usedUnits: { increment: 7n } } });
    expect(f.tx.platformResourceReservation.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ state: "settled", settledUnits: 7n }) }));
  });
  it("does not double-settle or release settled capacity", async () => {
    const f = fixture(); f.setPrior({ maximumUnits: 10n, settledUnits: 7n, state: "settled" });
    expect(await finishPlatformResourceInTransaction(f.raw, { ...key, outcome: "settled", actualUnits: 7n })).toEqual({ changed: false });
    await expect(finishPlatformResourceInTransaction(f.raw, { ...key, outcome: "released" })).rejects.toThrow("RESOURCE_SETTLEMENT_CONFLICT");
    expect(f.tx.platformResourceAccount.update).not.toHaveBeenCalled();
  });
  it("rejects growth beyond reservation and releases without changing usage", async () => {
    const f = fixture(); f.setPrior({ maximumUnits: 10n, settledUnits: 0n, state: "reserved" });
    await expect(finishPlatformResourceInTransaction(f.raw, { ...key, outcome: "settled", actualUnits: 11n })).rejects.toThrow("RESOURCE_SETTLEMENT_EXCEEDS_RESERVATION");
    expect(await finishPlatformResourceInTransaction(f.raw, { ...key, outcome: "released" })).toEqual({ changed: true });
    expect(f.tx.platformResourceAccount.update).not.toHaveBeenCalled();
  });
  it("rejects invalid quantities before starting a transaction", async () => {
    const f = fixture();
    for (const n of [0n, -1n, 9223372036854775808n]) await expect(reservePlatformResource(f.client, { ...key, maximumUnits: n })).rejects.toThrow("RESOURCE_INVALID_UNITS");
    expect(f.transaction).not.toHaveBeenCalled();
  });
});

describe("paid native storage capacity projection", () => {
  const native = {userId:"owner",resource:"build_managed_binary_bytes" as const};
  it("counts the highest current subscription allowance once, plus separate purchases", async () => {
    const f=fixture();
    f.tx.platformResourceGrant.aggregate.mockResolvedValueOnce({_sum:{units:20n}}).mockResolvedValueOnce({_max:{units:250n}});
    expect((await readPlatformResourceCapacity(f.client,native,async()=>{throw Error("unexpected init");})).capacity).toMatchObject({included:"250",purchased:"20",limit:"270",used:"60",reserved:"30"});
    expect(f.tx.platformResourceGrant.aggregate).toHaveBeenNthCalledWith(1,expect.objectContaining({where:expect.objectContaining({NOT:{sourceKey:{startsWith:"builder-storage-period:"}},revokedAt:null})}));
    expect(f.tx.platformResourceGrant.aggregate).toHaveBeenNthCalledWith(2,expect.objectContaining({where:expect.objectContaining({sourceKey:{startsWith:"builder-storage-period:"},revokedAt:null,startsAt:{lte:expect.any(Date)},OR:[{endsAt:null},{endsAt:{gt:expect.any(Date)}}]}),_max:{units:true}}));
  });
  it("returns to baseline after expiry or revocation and does not subtract purchased add-ons", async()=>{
    const f=fixture();
    f.tx.platformResourceGrant.aggregate.mockResolvedValueOnce({_sum:{units:20n}}).mockResolvedValueOnce({_max:{units:null}});
    expect((await readPlatformResourceCapacity(f.client,native,async()=>{throw Error("unexpected init");})).capacity).toMatchObject({included:"100",purchased:"20",limit:"120"});
  });
});

describe("V1 native storage default", () => {
  it("defaults to 1 GiB and preserves explicit validated configuration", () => {
    expect(managedBinaryIncludedBytes({})).toBe(1073741824n);
    expect(managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:"0"})).toBe(0n);
    expect(managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:"10737418240"})).toBe(10737418240n);
    expect(() => managedBinaryIncludedBytes({ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES:"invalid"})).toThrow("MANAGED_BINARY_ALLOWANCE_INVALID");
  });
});

describe("metered derivative storage",()=>{
  const identity=`project-media-variants/owner_test/build_test/asset_test/${"a".repeat(64)}/image-card-v1`;
  const input={ownerId:"owner_test",identity};
  it("uses a tenant-bound immutable key and the existing capacity hold",async()=>{
    const {meteredMediaVariantOperation,reserveMeteredMediaVariantInTransaction,METERED_MEDIA_VARIANT_MAX_BYTES}=await import("./platformResourceLedger");
    const f=fixture();f.account.includedUnits=METERED_MEDIA_VARIANT_MAX_BYTES+100n;
    f.tx.platformResourceGrant.aggregate.mockResolvedValueOnce({_sum:{units:20n}}).mockResolvedValueOnce({_max:{units:null}});
    const op=meteredMediaVariantOperation(input);
    expect(op).toMatchObject({userId:input.ownerId,resource:"build_managed_binary_bytes",operationKey:expect.stringMatching(/^media-variant:[a-f0-9]{64}$/)});
    expect(()=>meteredMediaVariantOperation({...input,ownerId:"other_owner"})).toThrow("MEDIA_VARIANT_STORAGE_IDENTITY_INVALID");
    expect(await reserveMeteredMediaVariantInTransaction(f.raw,input)).toMatchObject({kind:"reserved"});
    expect(f.tx.platformResourceReservation.create).toHaveBeenCalledWith({data:{...op,maximumUnits:METERED_MEDIA_VARIANT_MAX_BYTES}});
  });
  it("settles actual derivative bytes and reuses an exact settled receipt",async()=>{
    const {settleMeteredMediaVariantInTransaction,METERED_MEDIA_VARIANT_MAX_BYTES}=await import("./platformResourceLedger");
    const f=fixture();
    await expect(settleMeteredMediaVariantInTransaction(f.raw,{...input,actualBytes:7n})).rejects.toThrow("MEDIA_VARIANT_STORAGE_HOLD_REQUIRED");
    f.setPrior({maximumUnits:METERED_MEDIA_VARIANT_MAX_BYTES,settledUnits:0n,state:"reserved"});
    expect(await settleMeteredMediaVariantInTransaction(f.raw,{...input,actualBytes:7n})).toEqual({changed:true});
    f.setPrior({maximumUnits:METERED_MEDIA_VARIANT_MAX_BYTES,settledUnits:7n,state:"settled"});
    expect(await settleMeteredMediaVariantInTransaction(f.raw,{...input,actualBytes:7n})).toEqual({changed:false});
    await expect(settleMeteredMediaVariantInTransaction(f.raw,{...input,actualBytes:8n})).rejects.toThrow("RESOURCE_SETTLEMENT_CONFLICT");
    expect(f.tx.platformResourceAccount.update).toHaveBeenCalledTimes(1);
  });
});
