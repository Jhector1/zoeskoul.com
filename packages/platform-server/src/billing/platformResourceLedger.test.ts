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

describe("historical publication reconciliation",()=>{
  const userId="owner",buildId="project",artifactHash="a".repeat(64);
  const objectKey=["published-artifacts",userId,buildId,6,artifactHash,"b".repeat(64)].join("/");
  const bundle={buildId,sourceVersion:6,artifactHash,objectKey,required:true};
  type Hold={operationKey:string;maximumUnits:bigint;settledUnits:bigint;state:string};
  function database(){
    const account={usedUnits:11n};
    const bundles=[bundle,{...bundle,required:false}];
    const rows:Hold[]=[];
    const query=vi.fn(async(parts:TemplateStringsArray)=>parts.join("").includes("FOR UPDATE")?[{userId}]:bundles);
    const table={
      findMany:async()=>structuredClone(rows),
      findUnique:async()=>rows[0],findUniqueOrThrow:async()=>rows[0],
      create:vi.fn(async({data}:{data:Hold})=>{rows.push({...data,state:"reserved",settledUnits:0n});}),
      update:vi.fn(async({data}:{data:Hold})=>{Object.assign(rows[0]!,data);}),
      aggregate:async()=>({_sum:{settledUnits:rows.reduce((sum,row)=>sum+row.settledUnits,0n)}}),
    };
    const tx={$queryRaw:query,platformResourceReservation:table,platformResourceAccount:{
      findUnique:async()=>account,findUniqueOrThrow:async()=>account,
      update:async({data}:{data:{usedUnits:{increment:bigint}}})=>{account.usedUnits+=data.usedUnits.increment;},
    }};
    let serialized:Promise<unknown>=Promise.resolve();
    const transaction=vi.fn((work:(value:typeof tx)=>Promise<unknown>)=>{
      const result=serialized.then(()=>work(tx));serialized=result.catch(()=>{});return result;
    });
    return {client:{...tx,$transaction:transaction} as unknown as PrismaClient,transaction,rows,table,account,bundles};
  }
  it("dry-runs without writes, converges concurrent scans, and reuses the immutable settlement on restart",async()=>{
    const {reconcilePublishedStorage}=await import("./platformResourceLedger");
    const db=database(),stat=vi.fn(async()=>57n),measured=vi.fn();
    await reconcilePublishedStorage(db.client,userId,stat,{dryRun:true,measured});
    expect(measured).toHaveBeenCalledExactlyOnceWith(57n);
    expect(db.transaction).not.toHaveBeenCalled();
    const scan=()=>reconcilePublishedStorage(db.client,userId,stat);
    await Promise.all([scan(),scan()]);
    expect(db.table.create).toHaveBeenCalledOnce();expect(db.table.update).toHaveBeenCalledOnce();
    expect(db.account.usedUnits).toBe(68n);
    stat.mockClear();expect(await scan()).toBe("57");expect(stat).not.toHaveBeenCalled();
  });
  it("keeps an interrupted hold on missing, corrupt or conflicting evidence and settles on exact recovery",async()=>{
    const {reconcilePublishedStorage,publicationOperationKey}=await import("./platformResourceLedger");
    const db=database(),issue=vi.fn();
    db.rows.push({operationKey:publicationOperationKey(objectKey),maximumUnits:51n,settledUnits:0n,state:"reserved"});
    for(const value of [null,91n,{status:403},{code:"BUILD_MEDIA_R2_INTEGRITY_FAILURE"},{status:503}]){
      expect(await reconcilePublishedStorage(db.client,userId,async()=>{if(typeof value==="object"&&value)throw value;return value;},{issue})).toBeNull();
      expect(db.rows[0]?.state).toBe("reserved");
    }
    expect(issue.mock.calls.flat()).toEqual(["missing","inconsistent","authentication","integrity","transport"]);
    expect(await reconcilePublishedStorage(db.client,userId,async()=>51n)).toBe("51");
    expect(db.account.usedUnits).toBe(62n);
  });
  it("rechecks owner and dependencies after remote I/O and refuses foreign scope before dispatch",async()=>{
    const {reconcilePublishedStorage}=await import("./platformResourceLedger");
    const db=database(),stat=vi.fn(async()=>{db.bundles.length=0;return 10n;});
    expect(await reconcilePublishedStorage(db.client,userId,stat)).toBeNull();
    expect(db.rows).toHaveLength(0);
    db.bundles.push({...bundle,objectKey:objectKey.replace(userId,"other")});
    await expect(reconcilePublishedStorage(db.client,userId,stat)).rejects.toThrow("SCOPE_INVALID");
    expect(stat).toHaveBeenCalledOnce();
  });
  it("allows confirmed absence of an unreferenced superseded target and preserves orphan accounting",async()=>{
    const {reconcilePublishedStorage}=await import("./platformResourceLedger");
    const db=database(),issue=vi.fn();db.bundles.shift();
    db.rows.push({operationKey:"publication:"+"4".repeat(64),maximumUnits:11n,settledUnits:11n,state:"settled"});
    expect(await reconcilePublishedStorage(db.client,userId,async()=>null,{issue})).toBe("11");
    expect(issue).toHaveBeenCalledExactlyOnceWith("inconsistent");
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

it.each([
 ["free",null,1],["paid",25,25],["upgraded",50,50],["downgraded",25,25],["renewed",25,25],["expired",null,1],
] as const)("keeps the baseline unchanged for %s with active plan periods",async(_,plan,expected)=>{
 const f=fixture(),gib=1024n**3n;
 f.account.includedUnits=gib;
 f.tx.platformResourceGrant.aggregate.mockResolvedValueOnce({_sum:{units:0n}}).mockResolvedValueOnce({_max:{units:plan===null?null:BigInt(plan)*gib}});
 const result=await readPlatformResourceCapacity(f.client,{userId:"owner",resource:"build_managed_binary_bytes"},async()=>{throw Error("unexpected init");});
 expect(result.capacity.limit).toBe(String(BigInt(expected)*gib));expect(f.account.includedUnits).toBe(gib);
 expect(f.tx.platformResourceAccount.update).not.toHaveBeenCalled();
});

it("keeps paid allowance and last verified measurements visible, and refuses new holds during partial recovery",async()=>{
 vi.stubEnv("ZOEBUILD_RETAINED_STORAGE_ADMISSION","1");
 try{
   const resource="build_managed_binary_bytes" as const,userId="owner",scope={resource,userId};
   const old=new Date(1000),account={includedUnits:2n**30n,usedUnits:9n,meteredAt:old,
     previewBytes:11n,previewPendingBytes:2n,previewObservedAt:old,applicationDatabaseBytes:55n,applicationObservedAt:old};
   const totals=Object.fromEntries("sourceHeads sourceRevisions agentCheckpoints managedManifests compiledArtifactFiles applicationData managedBinaryIntents galleryAssets mediaVariants distinctRecordedObjects remoteImages remoteVideos remoteOther sharedObjectKeys objectMetadataConflicts".split(" ").map(k=>[k,0n]));
   const artifactHash="d".repeat(64),buildId="project";
   const create=vi.fn(),update=vi.fn();
   const tx={
     $queryRaw:async(parts:TemplateStringsArray)=>{
       const sql=parts.join("");
       if(sql.includes("FOR UPDATE"))return [{userId}];
       if(sql.includes("MAX(r."))return [{project:true,database:old,unresolved:false}];
       if(sql.includes("objectMetadataConflicts"))return [{...totals,distinctRecordedObjects:9n,remoteImages:9n}];
       if(sql.includes("BuildHostedPublicationOperation"))return [{buildId,sourceVersion:6,artifactHash,required:true,
         objectKey:["published-artifacts",userId,buildId,6,artifactHash,"e".repeat(64)].join("/")}];
       return [];
     },
     platformResourceAccount:{findUnique:async()=>account,findUniqueOrThrow:async()=>account,update},
     platformResourceGrant:{aggregate:async(v:{_max?:unknown})=>v._max?{_max:{units:25n*2n**30n}}:{_sum:{units:0n}}},
     platformResourceReservation:{findMany:async()=>[],findUnique:async()=>null,create,
       aggregate:async()=>({_sum:{maximumUnits:0n},_max:{finishedAt:null}})},
     buildResource:{findMany:async()=>[]},
   };
   const db={$transaction:(work:(t:typeof tx)=>Promise<unknown>)=>work(tx)} as unknown as PrismaClient;
   const read=()=>readPlatformResourceCapacity(db,scope,async()=>{throw Error("unexpected init");});
   expect((await read()).capacity).toMatchObject({limit:String(25n*2n**30n),recovery:"pending",
     unverified:["previews","databases","publications"],measurements:{previews:{bytes:"11",pending:"2"},
       databases:{bytes:"55"},media:{bytes:"9"},publications:{bytes:null}}});
   const grow=()=>reservePlatformResource(db,{...scope,operationKey:"growth",maximumUnits:1n});
   await expect(grow()).rejects.toThrow("MEASUREMENT_REQUIRED");
   account.previewObservedAt=account.applicationObservedAt=new Date();
   await expect(grow()).rejects.toThrow("MEASUREMENT_REQUIRED");
   const {reconcileAccountStorage}=await import("./platformResourceLedger");
   await expect(reconcileAccountStorage(db,userId,{database:{bytes:0n,observedAt:new Date(Date.now()+5)}})).rejects.toThrow("DATABASE_MEASUREMENT_UNAVAILABLE");
   expect(create).not.toHaveBeenCalled();expect(update).not.toHaveBeenCalled();
 }finally{vi.unstubAllEnvs();}
});
