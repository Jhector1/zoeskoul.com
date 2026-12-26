import {describe,it,expect,vi} from "vitest";
import {inspectNativeStorageReconciliation,inspectNativeSupplementalStorage,recordedNativeStorageAdmissionFloor} from "./nativeStorageReconciliation";
import {meteredMediaVariantOperation,METERED_MEDIA_VARIANT_MAX_BYTES,type readNativeStorageReconciliationSnapshot} from "./platformResourceLedger";
type Snapshot=Awaited<ReturnType<typeof readNativeStorageReconciliationSnapshot>>;
const sha="a".repeat(64),owner="owner_test",buildId="build_test";
const key=(id:string)=>`project-media/${owner}/${buildId}/${id}/${sha}`;
const row=(id:string,bytes:bigint,kind:string,intentId:string|null=null,state:string|null=null)=>({objectKey:key(id),buildId,bytes,sha256:sha,mime:"image/png",kind,intentId,state});
function fixture(){return {capacity:{used:"100",reserved:"50",limit:"1000"},inventory:{retainedDatabaseBytes:"20",categories:{applicationData:"0"}},records:[row("original_a",100n,"intent","a","committed"),row("original_a",100n,"gallery"),row("original_b",50n,"intent","b","pending"),row("original_c",25n,"gallery")],reservations:[{operationKey:"a",state:"settled",maximumUnits:100n,settledUnits:100n},{operationKey:"b",state:"reserved",maximumUnits:50n,settledUnits:0n}]} as unknown as Snapshot;}
const stat=async(k:string)=>k===key("original_a")?100n:k===key("original_b")?50n:25n;
describe("native storage reconciliation",()=>{
 it("uses the same conservative recorded-byte floor without any remote metadata",async()=>{
   const s=fixture();
   expect(await recordedNativeStorageAdmissionFloor({ownerId:owner,snapshot:s})).toEqual({used:145n,reserved:50n});
   s.capacity.used="110";s.capacity.reserved="40";
   expect(await recordedNativeStorageAdmissionFloor({ownerId:owner,snapshot:s})).toEqual({used:155n,reserved:50n});
   s.records.push(row("original_b",50n,"gallery"));
   expect(await recordedNativeStorageAdmissionFloor({ownerId:owner,snapshot:s})).toEqual({used:205n,reserved:50n});
 });
 it("counts shared objects once and does not charge pending objects twice",async()=>{
   const read=vi.fn(stat); const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:fixture(),stat:read});
   expect(read).toHaveBeenCalledTimes(3);expect(result).toMatchObject({issues:{},candidateUsedBytes:"145",candidateCommittedBytes:"195",candidateAvailableBytes:"805",verifiedPendingBytes:"50",verifiedGalleryOnlyBytes:"25",quotaActivationAuthorized:false});
 });
 it("treats missing pending object as a held reservation, not a release",async()=>{
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:fixture(),stat:async k=>k===key("original_b")?null:stat(k)});
   expect(result).toMatchObject({issues:{},candidateCommittedBytes:"195",verifiedPendingBytes:"0"});
 });
 it("flags missing retained data and remote errors separately",async()=>{
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:fixture(),stat:async k=>{if(k===key("original_a"))return null;if(k===key("original_c"))throw Error("secret");return 51n;}});
   expect(result.issues).toEqual({REMOTE_LENGTH_MISMATCH:1,REMOTE_METADATA_UNAVAILABLE:1,RETAINED_OBJECT_MISSING:1});
   expect(JSON.stringify(result)).not.toContain("secret");
 });
 it("retains recorded bytes when R2 metadata is missing or inaccessible",async()=>{
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:fixture(),stat:async k=>{if(k===key("original_a"))return null;if(k===key("original_c"))throw Error("private");return null;}});
   expect(result).toMatchObject({candidateUsedBytes:"20",conservativeUsedBytes:"145",conservativeReservedBytes:"50",conservativeCommittedBytes:"195",conservativeKnownAvailableBytes:"805",quotaActivationAuthorized:false});
 });
 it("counts larger remote objects and unexplained excess ledger usage conservatively",async()=>{
   const s=fixture();s.capacity.used="110";s.capacity.reserved="40";
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:s,stat:async k=>k===key("original_b")?80n:stat(k)});
   expect(result).toMatchObject({conservativeUsedBytes:"185",conservativeReservedBytes:"50",conservativeCommittedBytes:"235",conservativeKnownAvailableBytes:"765",quotaActivationAuthorized:false});
 });
 it("retains ambiguous pending bytes without releasing reservations",async()=>{
   const s=fixture();s.records.push(row("original_b",50n,"gallery"));
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:s,stat});
   expect(result).toMatchObject({conservativeUsedBytes:"195",conservativeReservedBytes:"50",conservativeCommittedBytes:"245",quotaActivationAuthorized:false});
 });
 it("rejects foreign owner before any R2 call",async()=>{
   const snapshot=fixture();snapshot.records[0].objectKey=snapshot.records[0].objectKey.replace(owner,"other_owner");const read=vi.fn(stat);
   await expect(inspectNativeStorageReconciliation({ownerId:owner,snapshot,stat:read})).rejects.toThrow("NATIVE_STORAGE_OBJECT_SCOPE_INVALID");expect(read).not.toHaveBeenCalled();
 });
 it("reports ledger drift, legacy intents and unmatched reservations",async()=>{
   const snapshot=fixture();snapshot.reservations.shift();snapshot.reservations.push({operationKey:"other",state:"reserved",maximumUnits:2n,settledUnits:0n});snapshot.capacity.used="90";
   expect((await inspectNativeStorageReconciliation({ownerId:owner,snapshot,stat})).issues).toMatchObject({INTENT_WITHOUT_RESERVATION:1,UNMATCHED_RESERVATION:1,EXISTING_USED_LEDGER_MISMATCH:1,EXISTING_RESERVED_LEDGER_MISMATCH:1});
 });
});

describe("metered original media reconciliation",()=>{
 const id="a1234567-1234-4234-8234-123456789abc",assetId=`asset_${id.replaceAll("-","")}`;
 const maximum=20n*1024n*1024n;
 function mediaFixture(state:string,holdState:string,withAsset=true){
   const s=fixture();
   s.records=withAsset?[row(assetId,25n,"gallery")]:[];
   s.mediaJobs=[{id,assetId,buildId,kind:"image",state}];
   s.reservations=[{operationKey:`media-original:${id}`,state:holdState as "reserved"|"settled",maximumUnits:maximum,settledUnits:holdState==="settled"?25n:0n}];
   s.capacity.used=holdState==="settled"?"25":"0";
   s.capacity.reserved=holdState==="reserved"?maximum.toString():"0";
   return s;
 }
 it("does not double count an imported settled original",async()=>{
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:mediaFixture("completed","settled"),stat:async()=>25n});
   expect(result).toMatchObject({issues:{},conservativeUsedBytes:"45",conservativeCommittedBytes:"45",quotaActivationAuthorized:false});
 });
 it("preserves the full hold before and after uncertain import",async()=>{
   for(const withAsset of [true,false]){
     const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:mediaFixture("uncertain","reserved",withAsset),stat:async()=>25n});
     expect(result).toMatchObject({issues:{},conservativeUsedBytes:"20",conservativeReservedBytes:maximum.toString(),conservativeCommittedBytes:(maximum+20n).toString()});
   }
 });
 it("keeps unexplained settled usage if the completed original is missing",async()=>{
   const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:mediaFixture("completed","settled",false),stat:async()=>null});
   expect(result).toMatchObject({issues:{MEDIA_ORIGINAL_COMPLETED_ASSET_MISSING:1,EXISTING_USED_LEDGER_MISMATCH:1},conservativeUsedBytes:"45"});
 });
});

describe("supplemental native storage reconciliation",()=>{
 const publishedKey=`published-artifacts/${owner}/${buildId}/2/${sha}/${"b".repeat(64)}`;
 const thumbnailVersion={buildId,sourceVersion:2};
 const publishRow={buildId,sourceVersion:2,artifactHash:sha,objectKey:publishedKey,required:true};
 const snapshot=()=>({publishedBundles:[publishRow,{...publishRow,required:false}],thumbnailVersions:[thumbnailVersion,thumbnailVersion,{buildId,sourceVersion:3}]});
 const mediaReport=()=>inspectNativeStorageReconciliation({ownerId:owner,snapshot:fixture(),stat});
 it("counts actual bundle bytes and thumbnails once, without adding reservations twice",async()=>{
   const publishStat=vi.fn(async()=>200n);
   const thumbnailStat=vi.fn(async(k:string)=>k.endsWith("/2/homepage-v1")?30n:null);
   const result=await inspectNativeSupplementalStorage({ownerId:owner,snapshot:snapshot(),mediaReport:await mediaReport(),publishStat,thumbnailStat});
   expect(result).toMatchObject({issues:{},publishedBundleCandidates:1,publishedBundleObjects:1,publishedBundleBytes:"200",thumbnailCandidates:2,thumbnailObjects:1,thumbnailBytes:"30",candidateUsedBytes:"375",candidateCommittedBytes:"425",candidateAvailableBytes:"575",conservativeUsedBytes:"375",conservativeReservedBytes:"50",conservativeKnownAvailableBytes:"575",quotaActivationAuthorized:false});
   expect(publishStat).toHaveBeenCalledExactlyOnceWith(publishedKey);
   expect(thumbnailStat.mock.calls[0][0]).toMatch(/^project-thumbnails\/[0-9a-f]{64}\/build_test\/2\/homepage-v1$/);
   expect(thumbnailStat).toHaveBeenCalledTimes(2);
 });
 it("reports missing required releases but not absent optional thumbnails or fenced targets",async()=>{
   const s=snapshot();s.publishedBundles.push({...publishRow,objectKey:publishedKey.replace(/b{64}$/, "c".repeat(64)),required:false});
   const result=await inspectNativeSupplementalStorage({ownerId:owner,snapshot:s,mediaReport:await mediaReport(),publishStat:async()=>null,thumbnailStat:async()=>null});
   expect(result.issues).toEqual({PUBLISH_OBJECT_MISSING:1});
   expect(result.candidateUsedBytes).toBe("145");
 });
 it("rejects invalid release identities and thumbnail versions before remote I/O",async()=>{
   const read=vi.fn(async()=>1n);
   const report=await mediaReport();
   for(const bad of [{...publishRow,objectKey:publishedKey.replace(owner,"foreign_owner")},{...publishRow,sourceVersion:3},{...publishRow,artifactHash:"c".repeat(64)}]){
     await expect(inspectNativeSupplementalStorage({ownerId:owner,snapshot:{publishedBundles:[bad],thumbnailVersions:[]},mediaReport:report,publishStat:read,thumbnailStat:read})).rejects.toThrow("NATIVE_STORAGE_PUBLISH_SCOPE_INVALID");
   }
   await expect(inspectNativeSupplementalStorage({ownerId:owner,snapshot:{publishedBundles:[publishRow],thumbnailVersions:[{buildId,sourceVersion:0}]},mediaReport:report,publishStat:read,thumbnailStat:read})).rejects.toThrow("NATIVE_STORAGE_THUMBNAIL_SCOPE_INVALID");
   expect(read).not.toHaveBeenCalled();
 });
 it("keeps metadata failure redacted and retains preceding reconciliation issues",async()=>{
   const report=await mediaReport();report.issues={REMOTE_LENGTH_MISMATCH:1};
   const result=await inspectNativeSupplementalStorage({ownerId:owner,snapshot:snapshot(),mediaReport:report,publishStat:async()=>{throw Error("private-secret")},thumbnailStat:async()=>0n});
   expect(result.issues).toEqual({PUBLISH_METADATA_UNAVAILABLE:1,REMOTE_LENGTH_MISMATCH:1,THUMBNAIL_LENGTH_INVALID:2});
   expect(JSON.stringify(result)).not.toContain("private-secret");
 });
});

describe("metered derivative reconciliation",()=>{
  const identity=`project-media-variants/${owner}/${buildId}/asset_a/${sha}/image-card-v1`;
  const operationKey=meteredMediaVariantOperation({ownerId:owner,identity}).operationKey;
  const max=METERED_MEDIA_VARIANT_MAX_BYTES;
  function variantFixture(state:string,withObject:boolean){
    const s=fixture();const ready=state==="ready";
    s.records=withObject?[{...row("asset_a",25n,"variant"),objectKey:`${identity}/${sha}`,mime:"image/webp"}]:[];
    s.mediaJobs=[];s.mediaVariants=[{identity,buildId,state}];
    s.reservations=[{operationKey,state:ready?"settled":"reserved",maximumUnits:max,settledUnits:ready?25n:0n}];
    s.capacity.used=ready?"25":"0";s.capacity.reserved=ready?"0":max.toString();return s;
  }
  it("counts a settled derivative exactly once",async()=>{
    const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:variantFixture("ready",true),stat:async()=>25n});
    expect(result).toMatchObject({issues:{},conservativeUsedBytes:"45",conservativeCommittedBytes:"45",quotaActivationAuthorized:false});
  });
  it("preserves an ambiguous derivative reservation with or without an object",async()=>{
    for(const withObject of [true,false]){
      const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:variantFixture("uncertain",withObject),stat:async()=>25n});
      expect(result).toMatchObject({issues:{},conservativeUsedBytes:"20",conservativeCommittedBytes:(max+20n).toString()});
    }
  });
  it("does not credit a missing settled derivative",async()=>{
    const result=await inspectNativeStorageReconciliation({ownerId:owner,snapshot:variantFixture("ready",false),stat:async()=>null});
    expect(result).toMatchObject({issues:{MEDIA_VARIANT_READY_ASSET_MISSING:1,EXISTING_USED_LEDGER_MISMATCH:1},conservativeUsedBytes:"45"});
  });
  it("rejects cross-owner reservation keys",()=>{
    expect(()=>meteredMediaVariantOperation({ownerId:"other_owner",identity})).toThrow("MEDIA_VARIANT_STORAGE_IDENTITY_INVALID");
  });
});


describe("metered uploaded original",()=>{
 const assetId=`asset_${"a".repeat(32)}`;
 it("counts settled original once and retains an in-flight hold",async()=>{
   for(const mime of ["image/png","video/mp4","application/pdf"]){
    for(const state of ["settled","reserved"] as const){
     const snapshot=fixture();snapshot.records=[{...row(assetId,25n,"gallery"),mime}];
     snapshot.reservations=[{operationKey:`media-upload:${assetId}`,state,maximumUnits:25n,settledUnits:state==="settled"?25n:0n}];
     snapshot.capacity.used=state==="settled"?"25":"0";snapshot.capacity.reserved=state==="reserved"?"25":"0";
     const report=await inspectNativeStorageReconciliation({ownerId:owner,snapshot,stat:async()=>25n});
     expect(report).toMatchObject({issues:{},conservativeCommittedBytes:"45",conservativeReservedBytes:state==="reserved"?"25":"0"});
    }
   }
 });
});

it("backfills sole legacy intents only from exact digest verification and skips settled work on restart",async()=>{
  const s=fixture(),verifiedIntent=vi.fn(async()=>{}),read=vi.fn(async()=>100n);
  const assetId="asset_"+"4".repeat(32);
  s.records=[row(assetId,100n,"intent",assetId,"committed")];
  s.reservations=[];
  const run=()=>inspectNativeStorageReconciliation({ownerId:owner,snapshot:s,stat:read,verifiedIntent});
  read.mockRejectedValueOnce(Error("corrupt")).mockResolvedValueOnce(99n);
  await run();await run();expect(verifiedIntent).not.toHaveBeenCalled();
  await run();expect(read).toHaveBeenLastCalledWith(key(assetId),true);
  expect(verifiedIntent).toHaveBeenCalledExactlyOnceWith(s.records[0]);
  s.reservations=[{operationKey:assetId,state:"settled",maximumUnits:100n,settledUnits:100n}];
  read.mockClear();await run();expect(read).not.toHaveBeenCalled();expect(verifiedIntent).toHaveBeenCalledOnce();
});
