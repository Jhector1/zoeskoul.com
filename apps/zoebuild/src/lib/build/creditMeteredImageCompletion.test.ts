import {beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import type {ZoeMediaProviderResult} from "./zoeMediaGenerationProvider";
const f=vi.hoisted(()=>({find:vi.fn(),project:vi.fn(),asset:vi.fn(),update:vi.fn(),read:vi.fn(),settle:vi.fn(),quote:vi.fn(),transaction:vi.fn(),settleStorage:vi.fn(),requireStorage:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({settleAiCreditsInTransaction:f.settle}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({settleMeteredMediaOriginalInTransaction:f.settleStorage,requireMeteredMediaOriginalHold:f.requireStorage}));
vi.mock("./reviewedMediaPricing",()=>({resolveReviewedImageSettlementQuote:f.quote,mediaPricingShape:vi.fn()}));
import {completeCreditMeteredImage} from "./creditMeteredImageCompletion";
import {mediaGenerationFingerprint} from "./zoeMediaGeneration";
const request={requestId:"a1234567-1234-4234-8234-123456789abc",kind:"image",prompt:"fixture",aspectRatio:"1:1",quality:"low",background:"opaque"} as const;
const scope={ownerId:"owner",buildProjectId:"project",modelId:"gpt-image-2.5-flare-2026-09-08",request};
const result:Extract<ZoeMediaProviderResult,{state:"completed"}>={state:"completed",media:{mimeType:"image/png",bytes:new Uint8Array([1,2,3])},usage:{total_tokens:1300,input_tokens:300,output_tokens:1000,input_tokens_details:{text_tokens:100,image_tokens:200}},providerEvidence:{provider:"openai",model:scope.modelId,responseId:"req_fixture"}};
const conversion={versionId:"conversion",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"2",markupDenominator:"1"};
const reservation={id:"reservation",userId:scope.ownerId,idempotencyKey:"key",pricingVersionId:"price",maximumUnits:10000n,conversionVersionId:conversion.versionId,creditUnitsPerCredit:1000n,creditValueUsdNano:10000000n,markupNumerator:2n,markupDenominator:1n,status:"reserved"};
const job={...scope,id:request.requestId,assetId:"asset",providerId:"openai",kind:"image",funding:"credit-metered",state:"dispatching",createdAt:new Date("2026-12-01"),creditReservation:reservation};
const tx={buildMediaGenerationJob:{findFirst:f.find,updateMany:f.update,findUniqueOrThrow:f.read},buildProject:{findFirst:f.project},buildMediaAsset:{findFirst:f.asset}};
beforeEach(()=>{vi.resetAllMocks();f.transaction.mockImplementation(async(cb:(x:typeof tx)=>Promise<unknown>)=>cb(tx));f.find.mockResolvedValue(job);f.project.mockResolvedValue({id:"project"});f.asset.mockResolvedValue({id:"asset"});f.quote.mockReturnValue({pricingVersionId:"price",maximumUnits:"10000",maximumCostUsdNano:"50000000",conversion});f.update.mockResolvedValue({count:1});f.read.mockResolvedValue({...job,state:"completed"});});
describe("atomic credit-funded image completion",()=>{
  it("settles verified usage against the claimed request and imported bytes",async()=>{
    expect(await completeCreditMeteredImage(scope,job,result)).toMatchObject({state:"completed"});
    expect(f.find).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({ownerId:"owner",funding:"credit-metered",requestSha256:mediaGenerationFingerprint(request,scope.modelId)})}));
    expect(f.asset).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({sha256:createHash("sha256").update(result.media.bytes).digest("hex")})}));
    expect(f.settle).toHaveBeenCalledWith(tx,{userId:"owner",idempotencyKey:"key",pricedUsage:{pricingVersionId:"price",costUsdNano:"32100000"}});
    expect(f.settle.mock.invocationCallOrder[0]).toBeLessThan(f.update.mock.invocationCallOrder[0]!);
    expect(f.settleStorage).toHaveBeenCalledWith(tx,{ownerId:scope.ownerId,jobId:job.id,actualBytes:3n});
    expect(f.settle.mock.invocationCallOrder[0]).toBeLessThan(f.settleStorage.mock.invocationCallOrder[0]!);
    expect(f.settleStorage.mock.invocationCallOrder[0]).toBeLessThan(f.update.mock.invocationCallOrder[0]!);
  });
  it("passes the full cost and explicit capped policy only for an admitted risk-budget price",async()=>{
    const pricingVersionId="zoe-local-image-risk-v1-square";
    const riskJob={...job,creditReservation:{...reservation,pricingVersionId}};
    f.find.mockResolvedValueOnce(riskJob);
    f.quote.mockReturnValueOnce({pricingVersionId,maximumUnits:"10000",maximumCostUsdNano:"50000000",conversion});
    const overrun={...result,usage:{total_tokens:2300,input_tokens:300,output_tokens:2000,input_tokens_details:{text_tokens:100,image_tokens:200}}};
    await completeCreditMeteredImage(scope,riskJob,overrun);
    expect(f.settle).toHaveBeenCalledWith(tx,{userId:"owner",idempotencyKey:"key",pricedUsage:{pricingVersionId,costUsdNano:"62100000"},absorbLocalImageOverrun:true});
    expect(f.settleStorage).toHaveBeenCalledTimes(1);
  });
  it("aborts completion when original storage settlement fails",async()=>{
    f.settleStorage.mockRejectedValueOnce(Error("MEDIA_STORAGE_HOLD_REQUIRED"));
    await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("MEDIA_STORAGE_HOLD_REQUIRED");
    expect(f.update).not.toHaveBeenCalled();
  });
  it("refuses missing identity or usage before a transaction",async()=>{
    await expect(completeCreditMeteredImage(scope,job,{...result,providerEvidence:undefined})).rejects.toThrow("EVIDENCE_INVALID");
    await expect(completeCreditMeteredImage(scope,job,{...result,usage:null})).rejects.toThrow("USAGE_INCOMPLETE");
    expect(f.transaction).not.toHaveBeenCalled();
  });
  it("refuses missing scope, asset, price or reserved state",async()=>{
    f.find.mockResolvedValueOnce(null);await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("SCOPE_INVALID");
    f.asset.mockResolvedValueOnce(null);await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("ASSET_REQUIRED");
    f.quote.mockReturnValueOnce({maximumUnits:"10000",maximumCostUsdNano:"1",conversion});await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("EXCEEDS_QUOTE");
    f.find.mockResolvedValueOnce({...job,state:"completed"});await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("STATE_REQUIRED");
    expect(f.settle).not.toHaveBeenCalled();
  });
  it("aborts the transaction if the guarded completion loses its state",async()=>{
    f.update.mockResolvedValueOnce({count:0});await expect(completeCreditMeteredImage(scope,job,result)).rejects.toThrow("STATE_LOST");
    expect(f.settle).toHaveBeenCalledTimes(1);expect(f.read).not.toHaveBeenCalled();
  });
});
