import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const f=vi.hoisted(()=>({month:vi.fn(),revision:vi.fn(),resolve:vi.fn(),paidScope:vi.fn(),paidCheck:vi.fn(),owner:vi.fn(),db:vi.fn(),access:vi.fn(),price:vi.fn(),paid:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:f.db}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:f.month}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",()=>({readBuilderCapabilityRevision:f.revision,resolveBuilderCapability:f.resolve}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidAccess",()=>({readBuilderPaidAccess:f.paid}));
vi.mock("@zoeskoul/build-application",async(importOriginal)=>({
  ZOEBUILD_MEDIA_LIMITS:(await importOriginal<typeof import("@zoeskoul/build-application")>()).ZOEBUILD_MEDIA_LIMITS,
  resolveBuildAccess:f.access}));
vi.mock("./privateBuildMediaHttp",()=>({requirePrivateMediaProject:f.owner}));
vi.mock("../billing/v1FeatureAccess",()=>({readV1CapabilityScope:f.paidScope,checkV1CapabilityScope:f.paidCheck}));
vi.mock("../billing/v1FreeChatPilot",()=>({freeChatPilotAllowed:(id:string,env:Record<string,string>)=>id===env.ZOEBUILD_V1_FREE_TEST_USER_ID&&env.ZOEBUILD_V1_TEST_FREE_CHAT==="1"&&id!==env.ZOEBUILD_V1_TEST_USER_ID}));
import {authorizeLocalCreditMedia,authorizeLocalCreditMediaStart,creditMediaRouteError,creditMediaIntentAvailable,creditMediaIntentReadiness,localCreditMediaProviderConfigured} from "./v1LocalCreditMediaAdmission";
import {ReviewedMediaPricingError} from "./reviewedMediaPricing";
vi.mock("./reviewedMediaPricing",async(importOriginal)=>({...(await importOriginal<typeof import("./reviewedMediaPricing")>()),hasReviewedMediaPrice:f.price}));
const actor=(userId:string,entitlements:readonly string[]=[])=>({userId,access:{userId,entitlements}} as Parameters<typeof authorizeLocalCreditMediaStart>[0]);
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING","");vi.stubEnv("ZOEAI_IMAGE_ENABLED","1");vi.stubEnv("ZOEAI_INTERNAL_URL","http://zoeai:8080");vi.stubEnv("ZOEAI_BUILD_SECRET","e".repeat(64));vi.stubEnv("ZOEAI_VIDEO_ENABLED","1");f.paid.mockResolvedValue(null);f.month.mockResolvedValue({kind:"active"});f.revision.mockResolvedValue({configuration:{}});f.resolve.mockReturnValue(true);f.access.mockReturnValue({canEditWithAi:true});f.price.mockReturnValue(true);});
afterEach(()=>vi.unstubAllEnvs());
describe("canonical credit media admission",()=>{
  it("admits arbitrary eligible free owners without operator identities",async()=>{
    for(const id of ["owner_a","owner_b"])expect(await authorizeLocalCreditMediaStart(actor(id),"image")).toEqual({fundingScope:"free_generation"});
    expect(f.resolve).toHaveBeenCalledWith(expect.objectContaining({plan:"free",feature:"image"}));
  });
  it("checks the provider and delegates to the real private ownership boundary",async()=>{
    const req=new Request("https://test.invalid/media",{method:"POST"});f.owner.mockRejectedValueOnce(Error("foreign project"));
    await expect(authorizeLocalCreditMedia(req,"foreign_project","image")).rejects.toThrow("foreign project");expect(f.owner).toHaveBeenCalledWith(req,"foreign_project");
    f.owner.mockClear();vi.stubEnv("ZOEAI_IMAGE_ENABLED","");await expect(authorizeLocalCreditMedia(req,"foreign_project","image")).rejects.toThrow("MEDIA_PROVIDER_UNAVAILABLE");expect(f.owner).not.toHaveBeenCalled();
  });
  it("rejects mismatched authenticated identity before looking up funding",async()=>{
    await expect(authorizeLocalCreditMediaStart({...actor("owner_a"),userId:"owner_b"},"image")).rejects.toThrow("BUILD_AUTH_REQUIRED");expect(f.paid).not.toHaveBeenCalled();
  });
  it("fails closed for missing eligibility, inactive funding and disabled capability",async()=>{
    f.month.mockRejectedValueOnce({code:"V1_FREE_ELIGIBILITY_REQUIRED"});await expect(authorizeLocalCreditMediaStart(actor("free"),"image")).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
    f.month.mockResolvedValueOnce({kind:"inactive"});await expect(authorizeLocalCreditMediaStart(actor("free"),"image")).rejects.toThrow("V1_FREE_ACTIVATION_REQUIRED");
    f.resolve.mockReturnValue(false);await expect(authorizeLocalCreditMediaStart(actor("free"),"video")).rejects.toThrow("BUILDER_V1_FEATURE_NOT_INCLUDED");
  });
  it("requires verified paid funding and never falls back to Free on loss",async()=>{
    const paid=actor("paid",["build_ai_edit"]);f.paid.mockResolvedValue({packageKey:"studio"});expect(await authorizeLocalCreditMediaStart(paid,"image")).toEqual({});
    expect(f.resolve).toHaveBeenCalledWith(expect.objectContaining({plan:"studio",feature:"image"}));
    f.access.mockReturnValueOnce({canEditWithAi:false});await expect(authorizeLocalCreditMediaStart(paid,"image")).rejects.toThrow("BUILDER_V1_FEATURE_NOT_INCLUDED");
    f.paid.mockResolvedValue(null);await expect(authorizeLocalCreditMediaStart(paid,"image")).rejects.toThrow("BUILDER_V1_FEATURE_NOT_INCLUDED");expect(f.month).not.toHaveBeenCalled();
  });
  it("routes administrator support without customer plan or credit entitlement",async()=>{
    const a=actor("customer");a.access.supportActor={userId:"admin-1",reason:"admin support reason",sessionHash:"ab".repeat(32),targetId:"customer"};
    expect(await authorizeLocalCreditMediaStart(a,"image")).toEqual({fundingScope:"admin_support",adminSupportByUserId:"admin-1"});
    expect(f.paid).not.toHaveBeenCalled();expect(f.month).not.toHaveBeenCalled();expect(f.resolve).not.toHaveBeenCalled();
  });
  it("rejects administrator support targeting a different customer",async()=>{
    const a=actor("customer");a.access.supportActor={userId:"admin-1",reason:"admin support reason",sessionHash:"ab".repeat(32),targetId:"other"};
    await expect(authorizeLocalCreditMediaStart(a,"image")).rejects.toThrow("BUILD_FORBIDDEN");
  });
  it("uses the customer wallet only under the explicit support funding policy",async()=>{
    vi.stubEnv("ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING","1");
    const a=actor("customer",["build_ai_edit"]);
    const support={userId:"admin-1",reason:"approved customer support",sessionHash:"ab".repeat(32),targetId:"customer"};
    a.access.supportActor=support;
    f.paid.mockResolvedValue({packageKey:"studio"});
    expect(await authorizeLocalCreditMediaStart(a,"image")).toEqual({customerSupportActor:support});
    f.resolve.mockReturnValueOnce(false);
    await expect(authorizeLocalCreditMediaStart(a,"video")).rejects.toThrow("BUILDER_V1_FEATURE_NOT_INCLUDED");
    f.paid.mockResolvedValue(null);
    const free=actor("customer");free.access.supportActor=support;
    expect(await authorizeLocalCreditMediaStart(free,"video")).toEqual({fundingScope:"free_generation",customerSupportActor:support});
    free.access.supportActor={...support,sessionHash:undefined};
    await expect(authorizeLocalCreditMediaStart(free,"video")).rejects.toThrow("BUILD_FORBIDDEN");
  });
  it("requires reviewed price before funding lookup",async()=>{f.price.mockReturnValue(false);await expect(authorizeLocalCreditMediaStart(actor("owner"),"image")).rejects.toThrow("MEDIA_BILLING_PRICE_NOT_REVIEWED");expect(f.paid).not.toHaveBeenCalled();});
  it("checks provider readiness on every deployment host",()=>{
    for(const platform of ["linux","darwin"] as const){expect(localCreditMediaProviderConfigured("image",{ZOEAI_INTERNAL_URL:"http://zoeai:8080",ZOEAI_BUILD_SECRET:"e".repeat(64),ZOEAI_IMAGE_ENABLED:"1"},platform)).toBe(true);expect(localCreditMediaProviderConfigured("video",{GEMINI_API_KEY:" "},platform)).toBe(false);}
  });
  it("routes independent capabilities only for funded owners",async()=>{
    f.resolve.mockImplementation(({feature})=>feature==="video");expect(await creditMediaIntentAvailable(actor("owner"),"image")).toBe(false);expect(await creditMediaIntentAvailable(actor("owner"),"video")).toBe(true);
    f.month.mockResolvedValue({kind:"eligible"});expect(await creditMediaIntentAvailable(actor("owner"),"video")).toBe(false);
  });
  it("does not advertise generation without a reviewed price",async()=>{f.price.mockReturnValue(false);expect(await creditMediaIntentAvailable(actor("owner"),"image")).toBe(false);});
  it("honors current paid capability and surfaces policy unavailability",async()=>{
    f.paid.mockResolvedValue({packageKey:"studio"});const paid=actor("paid",["build_ai_edit"]);expect(await creditMediaIntentAvailable(paid,"image")).toBe(true);
    f.resolve.mockReturnValue(false);expect(await creditMediaIntentAvailable(paid,"image")).toBe(false);
    f.revision.mockRejectedValue(Error("BUILDER_CAPABILITY_POLICY_UNAVAILABLE"));await expect(creditMediaIntentAvailable(paid,"image")).rejects.toThrow("BUILDER_CAPABILITY_POLICY_UNAVAILABLE");
  });
  it("reports distinct video readiness without authorizing provider dispatch",async()=>{
    const owner=actor("owner");
    expect(await creditMediaIntentReadiness(owner,"video")).toBe("available");
    f.resolve.mockReturnValueOnce(false);expect(await creditMediaIntentReadiness(owner,"video")).toBe("plan-not-included");
    f.month.mockResolvedValueOnce({kind:"inactive"});expect(await creditMediaIntentReadiness(owner,"video")).toBe("free-activation-required");
    f.month.mockRejectedValueOnce({code:"V1_FREE_ELIGIBILITY_REQUIRED"});expect(await creditMediaIntentReadiness(owner,"video")).toBe("account-not-eligible");
    f.price.mockReturnValueOnce(false);expect(await creditMediaIntentReadiness(owner,"video")).toBe("pricing-not-ready");
    f.paid.mockClear();vi.stubEnv("ZOEAI_VIDEO_ENABLED","");expect(await creditMediaIntentReadiness(owner,"video")).toBe("provider-not-configured");expect(f.paid).not.toHaveBeenCalled();
  });
  it("returns explicit safe pricing and shortage responses",()=>{expect(creditMediaRouteError(new ReviewedMediaPricingError("MEDIA_BILLING_PRICE_NOT_REVIEWED"))).toMatchObject({status:503,code:"MEDIA_BILLING_PRICE_NOT_REVIEWED"});expect(creditMediaRouteError({code:"INSUFFICIENT_CREDITS"})).toMatchObject({status:402,code:"INSUFFICIENT_CREDITS"});expect(creditMediaRouteError(Error("secret"))).toBeNull();});
});
