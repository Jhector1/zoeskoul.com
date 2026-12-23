import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({transaction:vi.fn(),project:vi.fn(),existing:vi.fn(),active:vi.fn(),slots:vi.fn(),create:vi.fn(),reserve:vi.fn(),reservation:vi.fn(),quote:vi.fn(),settleQuote:vi.fn(),videoSettleQuote:vi.fn(),read:vi.fn(),update:vi.fn(),reserveStorage:vi.fn(),requireStorage:vi.fn(),support:vi.fn(),audit:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$transaction:f.transaction,buildProject:{findFirst:f.project},buildMediaGenerationJob:{findFirst:f.read,updateMany:f.update}}}));
vi.mock("@zoeskoul/db",()=>({Prisma:{TransactionIsolationLevel:{Serializable:"Serializable"}}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({reserveAiCreditsInTransaction:f.reserve}));
vi.mock("@zoeskoul/platform-server/billing/platformResourceLedger",()=>({reserveMeteredMediaOriginalInTransaction:f.reserveStorage,requireMeteredMediaOriginalHold:f.requireStorage,settleMeteredMediaOriginalInTransaction:vi.fn()}));
vi.mock("./reviewedMediaPricing",()=>({mediaPricingShape:vi.fn(),resolveReviewedMediaQuote:f.quote,resolveReviewedImageSettlementQuote:f.settleQuote,resolveReviewedVideoSettlementQuote:f.videoSettleQuote}));
vi.mock("./quickSupport",()=>({customerFundedSupportMediaEnabled:()=>process.env.ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING==="1",assertQuickSupportActor:f.support,recordCustomerFundedSupportMedia:f.audit}));
import {claimReviewedCreditMediaJob,createCreditMeteredVideoJobPort} from "./zoeMediaJobStore";
const input={id:"a1234567-1234-4234-8234-123456789abc",ownerId:"owner",buildProjectId:"project",providerId:"gemini",modelId:"model",fingerprint:"fingerprint",kind:"video",aspectRatio:"16:9",durationSeconds:5,resolution:"720p"} as const;
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING","");vi.stubEnv("ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT","20");vi.stubEnv("ZOEBUILD_VIDEO_PILOT_DAILY_LIMIT","10");
  f.project.mockResolvedValue({id:input.buildProjectId});f.existing.mockResolvedValue(null);f.active.mockResolvedValue(null);
  f.slots.mockResolvedValue([{dailySlot:1,kind:"image"},{dailySlot:2,kind:"image"},{dailySlot:3,kind:"video"}]);
  f.create.mockImplementation(async({data})=>data);
  f.reserve.mockResolvedValue({id:"hold",created:true,status:"reserved"});
  f.reserveStorage.mockResolvedValue({kind:"reserved",state:"reserved"});
  f.quote.mockReturnValue({maximumUnits:"1000",pricingVersionId:"fixture",conversion:{versionId:"fixture",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"2",markupDenominator:"1"}});
  f.transaction.mockImplementation(async fn=>fn({aiCreditReservation:{findUnique:f.reservation},buildProject:{findFirst:f.project},buildMediaGenerationJob:{findUnique:f.existing,findFirst:f.active,findMany:f.slots,create:f.create}}));
});
afterEach(()=>vi.unstubAllEnvs());
const imageRequest={kind:"image",requestId:input.id,prompt:"fixture",aspectRatio:"1:1",quality:"low",background:"opaque"} as const;
const metered={ownerId:input.ownerId,buildProjectId:input.buildProjectId,modelId:"fixture-model",request:imageRequest,fundingScope:"free_generation"} as const;
describe("credit-funded media claims",()=>{
  it("allocates after 125 prior claims regardless of obsolete environment quotas",async()=>{
    vi.stubEnv("ZOEBUILD_MEDIA_PILOT_DAILY_LIMIT","invalid");
    f.slots.mockResolvedValue(Array.from({length:125},(_,i)=>({dailySlot:i+1,kind:"image"})));
    expect(await claimReviewedCreditMediaJob(metered)).toMatchObject({fresh:true,job:{dailySlot:126,funding:"credit-metered"}});
    expect(f.transaction).toHaveBeenCalledWith(expect.any(Function),{isolationLevel:"Serializable"});
  });
  it("retains one active video per owner and requires the exact video settlement review",async()=>{
    const request={kind:"video",requestId:input.id,prompt:"fixture",aspectRatio:"16:9",durationSeconds:5,resolution:"360p"} as const;
    f.active.mockResolvedValueOnce({id:"other-video"});
    await expect(claimReviewedCreditMediaJob({...metered,request})).rejects.toMatchObject({code:"MEDIA_VIDEO_ACTIVE_JOB"});
    f.videoSettleQuote.mockImplementationOnce(()=>{throw Error("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");});
    await expect(claimReviewedCreditMediaJob({...metered,request})).rejects.toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");
    expect(f.reserve).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
  });
  it("uses one transaction for reviewed credit hold and durable job",async()=>{
    const result=await claimReviewedCreditMediaJob(metered);
    expect(result).toMatchObject({fresh:true,job:{funding:"credit-metered",creditReservationId:"hold",state:"dispatching"}});
    expect(f.reserve).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({userId:input.ownerId,idempotencyKey:expect.stringMatching(/^zb:free-generation:/),fundingScope:"free_generation",maximumUnits:"1000"}));
    expect(f.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.create.mock.invocationCallOrder[0]!);
    expect(f.reserveStorage).toHaveBeenCalledWith(expect.anything(),{ownerId:input.ownerId,jobId:input.id});
    expect(f.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.reserveStorage.mock.invocationCallOrder[0]!);
    expect(f.reserveStorage.mock.invocationCallOrder[0]).toBeLessThan(f.create.mock.invocationCallOrder[0]!);
    expect(f.transaction).toHaveBeenCalledTimes(1);
  });
  it("audits customer-funded support in the same transaction without an operator subsidy",async()=>{
    vi.stubEnv("ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING","1");
    const actor={userId:"admin",targetId:input.ownerId,reason:"approved customer support",sessionHash:"ab".repeat(32)};
    const supported={...metered,customerSupportActor:actor};
    expect(await claimReviewedCreditMediaJob(supported)).toMatchObject({fresh:true,job:{creditReservationId:"hold"}});
    expect(f.support).toHaveBeenCalledWith(expect.anything(),actor);
    const [tx,reservation]=f.reserve.mock.calls[0]!;
    expect(reservation).toMatchObject({userId:input.ownerId,fundingScope:"free_generation"});
    expect(reservation).not.toHaveProperty("adminSupportByUserId");
    expect(f.audit).toHaveBeenCalledWith(tx,actor,{kind:"image",jobId:input.id,reservationId:"hold"});
    expect(f.audit.mock.invocationCallOrder[0]).toBeLessThan(f.create.mock.invocationCallOrder[0]!);
    expect(f.reserveStorage).toHaveBeenCalledWith(tx,{ownerId:input.ownerId,jobId:input.id});
  });
  it("rejects foreign, revoked or disabled customer-funded support before reserving",async()=>{
    const actor={userId:"admin",targetId:input.ownerId,reason:"approved customer support",sessionHash:"ab".repeat(32)};
    await expect(claimReviewedCreditMediaJob({...metered,customerSupportActor:actor})).rejects.toMatchObject({code:"BUILD_FORBIDDEN"});
    vi.stubEnv("ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING","1");
    await expect(claimReviewedCreditMediaJob({...metered,customerSupportActor:{...actor,targetId:"foreign"}})).rejects.toMatchObject({code:"BUILD_FORBIDDEN"});
    f.support.mockRejectedValueOnce(Error("SUPPORT_ACCESS_DENIED"));
    await expect(claimReviewedCreditMediaJob({...metered,customerSupportActor:actor})).rejects.toThrow("SUPPORT_ACCESS_DENIED");
    expect(f.reserve).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
  });
  it("denies insufficient storage and orphan holds before job creation",async()=>{
    f.reserveStorage.mockResolvedValueOnce({kind:"capacity_required"});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toMatchObject({code:"MEDIA_STORAGE_CAPACITY_REQUIRED",status:409});
    f.reserveStorage.mockResolvedValueOnce({kind:"existing"});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toMatchObject({code:"MEDIA_REQUEST_CONFLICT"});
    expect(f.create).not.toHaveBeenCalled();
  });
  it("binds the lower resolution to the reservation and persists dispatch through the same funding scope",async()=>{
    const request={kind:"video",requestId:input.id,prompt:"fixture",aspectRatio:"16:9",durationSeconds:5,resolution:"360p"} as const;
    const port=createCreditMeteredVideoJobPort({...metered,request});
    const {job}=await port.claim();expect(job).toMatchObject({videoResolution:"360p",funding:"credit-metered"});
    f.read.mockResolvedValue({...job,state:"pending",providerJobId:"v1_fixture"});f.update.mockResolvedValue({count:1});
    expect(await port.saveDispatch(job,{state:"pending",providerJobId:"v1_fixture"})).toMatchObject({state:"pending"});
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({funding:"credit-metered",videoResolution:"360p",state:"dispatching"}),data:expect.objectContaining({providerJobId:"v1_fixture"})}));
    f.update.mockResolvedValueOnce({count:0});await expect(port.saveDispatch(job,{state:"pending",providerJobId:"v1_fixture"})).rejects.toMatchObject({code:"MEDIA_REQUEST_CONFLICT"});
  });
  it("refuses unreviewed pricing before reserving or creating a new job",async()=>{
    f.quote.mockImplementation(()=>{throw Error("MEDIA_BILLING_PRICE_NOT_REVIEWED");});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");
    expect(f.transaction).toHaveBeenCalledTimes(1);expect(f.reserve).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
  });
  it("refuses an image without its exact settlement review before either hold",async()=>{
    f.settleQuote.mockImplementationOnce(()=>{throw Error("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toThrow("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");
    expect(f.reserve).not.toHaveBeenCalled();expect(f.reserveStorage).not.toHaveBeenCalled();expect(f.create).not.toHaveBeenCalled();
  });
  it("does not create a job after a failed reservation or a previously created orphan hold",async()=>{
    f.reserve.mockRejectedValueOnce(Error("INSUFFICIENT_CREDITS"));
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toThrow("INSUFFICIENT_CREDITS");
    f.reserve.mockResolvedValueOnce({id:"orphan",created:false,status:"reserved"});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toMatchObject({code:"MEDIA_REQUEST_CONFLICT"});
    expect(f.create).not.toHaveBeenCalled();
  });
  it("rejects cross-mode replay and never reserves again for an existing bound job",async()=>{
    const first=await claimReviewedCreditMediaJob(metered);
    f.existing.mockResolvedValue(first.job);
    f.reservation.mockResolvedValue({id:"hold",userId:input.ownerId});
    expect((await claimReviewedCreditMediaJob(metered)).fresh).toBe(false);
    expect(f.reserve).toHaveBeenCalledTimes(1);
    f.quote.mockImplementation(()=>{throw Error("MEDIA_BILLING_PRICE_STALE");});
    expect((await claimReviewedCreditMediaJob(metered)).fresh).toBe(false);
    expect(f.reserve).toHaveBeenCalledTimes(1);
    expect(f.reserveStorage).toHaveBeenCalledTimes(1);
    expect(f.requireStorage).toHaveBeenCalledWith(expect.anything(),{ownerId:input.ownerId,jobId:input.id,completed:false});
    f.existing.mockResolvedValueOnce({...first.job,funding:"operator-pilot"});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toMatchObject({code:"MEDIA_REQUEST_CONFLICT"});
    f.reservation.mockResolvedValue({id:"different",userId:input.ownerId});
    await expect(claimReviewedCreditMediaJob(metered)).rejects.toMatchObject({code:"MEDIA_REQUEST_CONFLICT"});
  });
});
