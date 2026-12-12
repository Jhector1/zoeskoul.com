import {beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
const f=vi.hoisted(()=>({find:vi.fn(),project:vi.fn(),asset:vi.fn(),update:vi.fn(),read:vi.fn(),settle:vi.fn(),quote:vi.fn(),transaction:vi.fn(),settleStorage:vi.fn(),requireStorage:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({settleAiCreditsInTransaction:f.settle}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({settleMeteredMediaOriginalInTransaction:f.settleStorage,requireMeteredMediaOriginalHold:f.requireStorage}));
vi.mock("./reviewedMediaPricing",()=>({resolveReviewedVideoSettlementQuote:f.quote}));
import {completeCreditMeteredVideo} from "./creditMeteredVideoCompletion";
const scope={ownerId:"owner",buildProjectId:"project",providerId:"gemini",modelId:"gemini-omni-1.2-flash"};
const result:Extract<ZoeMediaProviderResult,{state:"completed"}>={state:"completed",media:{mimeType:"video/mp4",bytes:new Uint8Array([1,2,3])},usage:{total_tokens:30437,total_input_tokens:1141,total_cached_tokens:0,total_output_tokens:28960,total_tool_use_tokens:0,total_thought_tokens:336,output_tokens_by_modality:[{modality:"video",tokens:28960}]},providerEvidence:{provider:"gemini",model:scope.modelId,responseId:"v1_fixture"}};
const conversion={versionId:"conversion",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"2",markupDenominator:"1"};
const reservation={id:"reservation",userId:scope.ownerId,idempotencyKey:"key",pricingVersionId:"price",maximumUnits:100000n,conversionVersionId:conversion.versionId,creditUnitsPerCredit:1000n,creditValueUsdNano:10000000n,markupNumerator:2n,markupDenominator:1n,status:"reserved",actualCostUsdNano:null};
const job={...scope,id:"job",assetId:"asset",kind:"video",funding:"credit-metered",state:"pending",providerJobId:"v1_fixture",videoAspectRatio:"16:9",videoDurationSeconds:5,videoResolution:"720p",pollAttempts:1,createdAt:new Date("2026-12-01"),pollLeaseId:"lease",pollLeaseUntil:new Date(Date.now()+600000),creditReservation:reservation};
const lease={job,leaseId:"lease"};
const tx={buildMediaGenerationJob:{findFirst:f.find,updateMany:f.update,findUniqueOrThrow:f.read},buildProject:{findFirst:f.project},buildMediaAsset:{findFirst:f.asset}};
beforeEach(()=>{vi.resetAllMocks();f.transaction.mockImplementation(async(cb:(x:typeof tx)=>Promise<unknown>)=>cb(tx));f.find.mockResolvedValue(job);f.project.mockResolvedValue({id:"project"});f.asset.mockResolvedValue({id:"asset"});f.quote.mockReturnValue({pricingVersionId:"price",maximumUnits:"100000",maximumCostUsdNano:"500000000",conversion});f.settle.mockResolvedValue({id:"reservation",created:true,settledUnits:"70452"});f.update.mockResolvedValue({count:1});f.read.mockResolvedValue({...job,state:"completed"});});
describe("atomic credit-funded video completion",()=>{
  it("settles exactly the reconciled charge for the original job and asset",async()=>{
    expect(await completeCreditMeteredVideo(scope,lease,result)).toMatchObject({state:"completed"});
    expect(f.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({ownerId:"owner",buildProjectId:"project",funding:"credit-metered",providerJobId:"v1_fixture"})}));
    expect(f.asset).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({sha256:createHash("sha256").update(result.media.bytes).digest("hex")})}));
    expect(f.settle).toHaveBeenCalledWith(tx,{userId:"owner",idempotencyKey:"key",pricedUsage:{pricingVersionId:"price",costUsdNano:"352255500"}});
    expect(f.settle.mock.invocationCallOrder[0]).toBeLessThan(f.update.mock.invocationCallOrder[0]!);
    expect(f.settleStorage).toHaveBeenCalledWith(tx,{ownerId:scope.ownerId,jobId:job.id,actualBytes:3n});
    expect(f.settle.mock.invocationCallOrder[0]).toBeLessThan(f.settleStorage.mock.invocationCallOrder[0]!);
    expect(f.settleStorage.mock.invocationCallOrder[0]).toBeLessThan(f.update.mock.invocationCallOrder[0]!);
  });
  it("aborts completion when original storage settlement fails",async()=>{
    f.settleStorage.mockRejectedValueOnce(Error("MEDIA_STORAGE_HOLD_REQUIRED"));
    await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("MEDIA_STORAGE_HOLD_REQUIRED");
    expect(f.update).not.toHaveBeenCalled();
  });
  it("rejects missing or mismatched provider evidence without opening a transaction",async()=>{
    await expect(completeCreditMeteredVideo(scope,lease,{...result,providerEvidence:undefined})).rejects.toThrow("MEDIA_CREDIT_COMPLETION_EVIDENCE_INVALID");
    await expect(completeCreditMeteredVideo(scope,lease,{...result,providerEvidence:{...result.providerEvidence!,responseId:"v1_other"}})).rejects.toThrow("MEDIA_CREDIT_COMPLETION_EVIDENCE_INVALID");
    expect(f.transaction).not.toHaveBeenCalled();
  });
  it("refuses operator jobs, missing assets, expired leases, unapproved or excessive cost",async()=>{
    f.find.mockResolvedValueOnce(null);await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("SCOPE_INVALID");
    f.asset.mockResolvedValueOnce(null);await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("ASSET_REQUIRED");
    f.find.mockResolvedValueOnce({...job,pollLeaseUntil:new Date(0)});await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("LEASE_REQUIRED");
    f.quote.mockImplementationOnce(()=>{throw Error("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");});await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("PRICE_NOT_REVIEWED");
    f.quote.mockReturnValueOnce({pricingVersionId:"price",maximumUnits:"100000",maximumCostUsdNano:"1",conversion});await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("EXCEEDS_QUOTE");
    expect(f.settle).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
  });
  it("throws when the guarded completion loses its lease, causing transaction rollback",async()=>{
    f.update.mockResolvedValueOnce({count:0});await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("LEASE_LOST");
    expect(f.settle).toHaveBeenCalledTimes(1);expect(f.read).not.toHaveBeenCalled();
  });
  it("replays a completed job without a second charge and rejects conflicting cost",async()=>{
    f.find.mockResolvedValueOnce({...job,state:"completed",creditReservation:{...reservation,status:"settled",actualCostUsdNano:"352255500"}});
    expect(await completeCreditMeteredVideo(scope,lease,result)).toMatchObject({state:"completed"});
    f.find.mockResolvedValueOnce({...job,state:"completed",creditReservation:{...reservation,status:"settled",actualCostUsdNano:"1"}});
    await expect(completeCreditMeteredVideo(scope,lease,result)).rejects.toThrow("REPLAY_CONFLICT");
    expect(f.settle).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();
  });
});
