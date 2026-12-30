import {describe,it,expect,vi,beforeEach,afterEach} from "vitest";
const m=vi.hoisted(()=>({auth:vi.fn(),plans:vi.fn(),revision:vi.fn(),review:vi.fn(),offers:vi.fn(),policy:vi.fn(),commercial:vi.fn(),live:vi.fn()}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.auth}));
vi.mock("@/lib/billing/platformStripeProvider",()=>({listBuilderPlatformPlans:m.plans,readBuilderV1FreeCheckoutOffers:m.offers,readBuilderLiveBillingPlans:m.live}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{platformBuilderCatalogRevision:{findFirst:m.revision}}}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidPeriod",()=>({readReviewedBuilderCatalog:m.review}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",()=>({readBuilderCapabilityRevision:m.policy}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy",()=>({readBuilderCommercialRevision:m.commercial,builderMonthlyCreditUnits:(credits:string)=>BigInt(credits)*1000n,builderFreeStorageBytes:(configuration:{freeNativeStorageBytes?:string})=>BigInt(configuration.freeNativeStorageBytes??"1073741824")}));
import {GET} from "../../../../../../payment/canonical/zoebuild/billing/plans";
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("NODE_ENV","test");vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID",undefined);m.auth.mockResolvedValue({userId:"me",entitlements:[]});m.offers.mockResolvedValue([]);m.policy.mockResolvedValue({id:"policy",configuration:{}});m.commercial.mockResolvedValue({id:"commercial",configuration:{freeMonthlyCredits:"30",paidOffers:{privateDraft:true}}});m.plans.mockResolvedValue({configured:true,plans:[{priceId:"price_builder"}]});});
afterEach(()=>vi.unstubAllEnvs());
describe("ZoeBuild platform plans",()=>{
 it("does not call Stripe without authenticated identity",async()=>{m.auth.mockResolvedValue({userId:null});expect((await GET(new Request("https://zoebuild.test/api/billing/plans"))).status).toBe(401);expect(m.plans).not.toHaveBeenCalled();expect(m.revision).not.toHaveBeenCalled();expect(m.commercial).not.toHaveBeenCalled();});
 it("only returns server-resolved builder prices",async()=>{const r=await GET(new Request("https://zoebuild.test/api/billing/plans"));expect(r.status).toBe(200);expect(await r.json()).toMatchObject({configured:true,packagePreview:null,freeOffer:{monthlyUnits:"30000",storageBytes:"1073741824"}});expect(m.revision).not.toHaveBeenCalled();});
 it("returns only the active Free allowance and never advertises editable paid proposals",async()=>{m.commercial.mockResolvedValue({id:"next",configuration:{freeMonthlyCredits:"37",freeNativeStorageBytes:"2147483648",paidOffers:{privateDraft:true}}});const body=await (await GET(new Request("https://zoebuild.test/api/billing/plans"))).json();expect(body.freeOffer).toEqual({monthlyUnits:"37000",storageBytes:"2147483648"});expect(body).not.toHaveProperty("paidOffers");expect(JSON.stringify(body)).not.toContain("privateDraft");});
 it("does not invent Free allowances or disable paid catalog reads when the policy is unavailable",async()=>{m.commercial.mockRejectedValue(Error("private policy error"));const body=await (await GET(new Request("https://zoebuild.test/api/billing/plans"))).json();expect(body).toMatchObject({configured:true,freeOffer:null});expect(JSON.stringify(body)).not.toContain("private policy error");});
 it("fails closed when pricing provider is unavailable",async()=>{m.plans.mockRejectedValue(Error("provider"));expect((await GET(new Request("https://zoebuild.test/api/billing/plans"))).status).toBe(503);});
});

describe("V1 reviewed package cards",()=>{
 const request=()=>new Request("https://zoebuild.test/api/billing/plans");
 const reviewed=["basic","intermediate","advanced"].map((key,i)=>({key,priceId:`price_${key}`,label:key,currency:"usd",unitAmountMinor:1000*(i+1),interval:"month",intervalCount:1,monthlyCredits:String(100*(i+1)),nativeStorageBytes:String(1024*(i+1)),features:i===0?["website","custom_domain"]:i===1?["website","custom_domain","video"]:["website","custom_domain","video","team"],state:"draft"}));
 function configure(){vi.stubEnv("NODE_ENV","development");m.revision.mockResolvedValue({id:"reviewed",plans:reviewed});m.review.mockReturnValue(reviewed);m.plans.mockResolvedValue({configured:true,plans:reviewed});}
 it("returns only presentation fields of a provider-matched draft in development",async()=>{configure();const response=await GET(request());expect(response.status).toBe(200);const body=await response.json();expect(body.packagePreviewStatus).toBe("READY");expect(body.packagePreview).toEqual(reviewed.map(({key,currency,unitAmountMinor,monthlyCredits,nativeStorageBytes,features})=>({key,currency,unitAmountMinor,monthlyCredits,nativeStorageBytes,features,state:"draft"})));});
 it("projects the policy separately from immutable package features",async()=>{configure();const response=await GET(request());const body=await response.json();expect(body.capabilityPolicy.id).toBe("policy");expect(body.packagePreview[0].features).toEqual(reviewed[0].features);});
 it("retains the published configuration when a reviewed price is absent",async()=>{configure();m.revision.mockResolvedValue(null);const body=await (await GET(request())).json();expect(body).toMatchObject({capabilityPolicy:{id:"policy"},packagePreview:null,packagePreviewStatus:"NO_REVIEWED_REVISION"});});
 it("does not advertise a stale reviewed amount",async()=>{configure();m.plans.mockResolvedValue({configured:true,plans:reviewed.map(p=>({...p,unitAmountMinor:p.unitAmountMinor+1}))});expect(await (await GET(request())).json()).toMatchObject({packagePreview:null,packagePreviewStatus:"PROVIDER_PRICE_MISMATCH"});});
 it("does not expose a draft in production",async()=>{configure();vi.stubEnv("NODE_ENV","production");const body=await (await GET(request())).json();expect(body.packagePreview).toBeNull();expect(body).not.toHaveProperty("packagePreviewStatus");expect(m.revision).not.toHaveBeenCalled();});
 it("does not expose an invalid reviewed snapshot",async()=>{configure();m.review.mockImplementation(()=>{throw Error("invalid")});expect(await (await GET(request())).json()).toMatchObject({packagePreview:null,packagePreviewStatus:"CATALOG_INTEGRITY_INVALID"});});
 it("distinguishes an absent revision from a failed database read",async()=>{configure();m.revision.mockResolvedValueOnce(null);expect(await (await GET(request())).json()).toMatchObject({packagePreview:null,packagePreviewStatus:"NO_REVIEWED_REVISION"});m.revision.mockRejectedValueOnce(Error("private database details"));const body=await (await GET(request())).json();expect(body).toMatchObject({packagePreview:null,packagePreviewStatus:"CATALOG_READ_FAILED"});expect(JSON.stringify(body)).not.toContain("private database details");});
 it("projects only server-authorized test checkout offers",async()=>{configure();const offers=[{key:"basic",priceId:"price_basic",action:"choose"}];m.offers.mockResolvedValue(offers);const body=await (await GET(request())).json();expect(body.freeCheckoutOffers).toEqual(offers);expect(m.offers).toHaveBeenCalledWith("me","reviewed",reviewed);});
 it("does not project checkout options for paid access",async()=>{configure();m.auth.mockResolvedValue({userId:"me",entitlements:["build_ai_generate"]});expect((await (await GET(request())).json()).freeCheckoutOffers).toEqual([]);expect(m.offers).not.toHaveBeenCalled();});
 it("keeps reviewed prices visible but checkout disabled on offer verification failure",async()=>{configure();m.offers.mockRejectedValue(Error("private failure"));const body=await (await GET(request())).json();expect(body.packagePreviewStatus).toBe("READY");expect(body.freeCheckoutOffers).toEqual([]);expect(JSON.stringify(body)).not.toContain("private failure");});
 it("does not call offer authorization for mismatched prices or production",async()=>{configure();m.plans.mockResolvedValueOnce({configured:true,plans:[]});await GET(request());expect(m.offers).not.toHaveBeenCalled();vi.stubEnv("NODE_ENV","production");await GET(request());expect(m.offers).not.toHaveBeenCalled();});

});

it("delegates selected production catalogs to the shared live admission and never exposes drafts",async()=>{
 vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID","a".repeat(64));
 m.live.mockResolvedValue({configured:true,checkoutMode:"live",packagePreview:[],freeCheckoutOffers:[]});
 const request=new Request("https://zoebuild.test/api/billing/plans");
 expect(await (await GET(request)).json()).toMatchObject({checkoutMode:"live"});
 expect(m.live).toHaveBeenCalledWith("me",true);expect(m.revision).not.toHaveBeenCalled();expect(m.offers).not.toHaveBeenCalled();
 m.live.mockRejectedValue(Error("private provider details"));const denied=await GET(request);expect(denied.status).toBe(503);expect(await denied.json()).not.toHaveProperty("freeCheckoutOffers");
});

it("keeps verified published prices visible when new paid operations are paused",async()=>{
 vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOEBUILD_V1_LIVE_REVISION_ID","a".repeat(64));
 const packagePreview=[{key:"basic",state:"published",unitAmountMinor:1500}];
 m.live.mockResolvedValue({configured:true,checkoutMode:"live",checkoutAvailability:"temporarily_unavailable",packagePreview,freeCheckoutOffers:[]});
 const response=await GET(new Request("https://zoebuild.test/api/billing/plans"));
 expect(response.status).toBe(200);
 expect(await response.json()).toMatchObject({checkoutAvailability:"temporarily_unavailable",packagePreview,freeCheckoutOffers:[]});
});
