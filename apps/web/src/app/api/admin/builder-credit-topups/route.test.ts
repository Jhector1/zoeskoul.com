import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),query:vi.fn(),read:vi.fn(),publish:vi.fn(),discover:vi.fn(),review:vi.fn(),saveReview:vi.fn(),confirmReview:vi.fn(),sales:vi.fn(),publishSales:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query}}));
vi.mock("@/lib/billing/zoeBuildAiCreditCatalog.server",()=>({readCreditCatalogRevision:m.read,publishCreditCatalog:m.publish,liveCreditProviderConfigured:()=>true,discoverCreditOfferOptions:m.discover,creditReviewStatus:m.review,publishCreditReview:m.saveReview,confirmCreditReview:m.confirmReview,creditSalesStatus:m.sales,publishCreditSales:m.publishSales}));
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";
import {REUSABLE_CREDIT_REVIEW_FIELDS} from "@/lib/billing/zoeBuildAiCreditReviewPolicy";
import {GET,POST} from "../../../../../../payment/canonical/web/admin/builder-credit-topups";
const configuration={schemaVersion:1,conversionVersionId:target.conversion.versionId,packs:[]};
const body={action:"publish",expectedRevisionId:null,expectedReviewRevisionId:null,confirmed:true,offers:[]};
const reviewDraft={fixedFeeUsdNano:"300000000",feeRateBps:400,maximumAmountUsdMinor:10000,evidenceRefs:Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map((k,i)=>[k,`fixture-review-${i}`]))};
const reviewBody={action:"review",expectedRevisionId:null,confirmed:true,draft:reviewDraft};
const req=(payload:unknown=body,method="POST",origin="http://localhost:3001")=>new Request("http://localhost:3000/api/admin/builder-credit-topups",{method,headers:{Origin:origin,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(payload)}:{})});
describe("live credit catalog publication identity",()=>{
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"actual-admin"}});m.query.mockResolvedValue([{ok:true}]);m.read.mockResolvedValue(null);m.review.mockResolvedValue({revision:null,ready:false});m.sales.mockResolvedValue({revision:null,infrastructureReady:true,enabled:false});m.publish.mockResolvedValue({id:"r1",configuration});m.saveReview.mockResolvedValue({id:"review-revision",configuration:reviewDraft});});
 afterEach(()=>vi.unstubAllEnvs());
 it("shows verified publication readiness and refuses unknown database identity",async()=>{expect(await (await GET(req(null,"GET"))).json()).toMatchObject({publicationAllowed:true,review:{ready:false}});m.query.mockResolvedValue([{ok:false}]);expect(await (await GET(req(null,"GET"))).json()).toMatchObject({publicationAllowed:false});expect((await POST(req())).status).toBe(403);expect(m.publish).not.toHaveBeenCalled();});
 it("denies missing identity before Stripe or catalog publication",async()=>{vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID",undefined);expect((await POST(req())).status).toBe(403);expect(m.query).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();});
 it("preserves Admin and origin authorization",async()=>{expect((await POST(req(body,"POST","https://untrusted.invalid"))).status).toBe(403);m.admin.mockResolvedValue(new Response(null,{status:403}));expect((await POST(req())).status).toBe(403);expect((await POST(req(reviewBody))).status).toBe(403);});
 it("requires explicit authenticated sales confirmation and exact catalog binding",async()=>{
   const sales={action:"set-sales",expectedRevisionId:null,expectedCatalogRevisionId:"catalog-id",enabled:true,confirmed:true};
   expect((await POST(req({...sales,confirmed:false}))).status).toBe(400);
   expect((await POST(req({...sales,expectedCatalogRevisionId:null}))).status).toBe(400);
   expect((await POST(req({...sales,actorId:"spoof"}))).status).toBe(400);
   expect(m.publishSales).not.toHaveBeenCalled();
   expect((await POST(req(sales))).status).toBe(200);
   expect(m.publishSales).toHaveBeenCalledWith({actorId:"actual-admin",expectedRevisionId:null,expectedCatalogRevisionId:"catalog-id",enabled:true});
 });
 it("publishes only after proof and uses authenticated actor",async()=>{expect((await POST(req())).status).toBe(200);expect(m.publish).toHaveBeenCalledWith({expectedRevisionId:null,expectedReviewRevisionId:null,actorId:"actual-admin",offers:[]});});
 it("requires explicit review confirmation and authenticates the review publisher",async()=>{expect((await POST(req({...reviewBody,confirmed:false}))).status).toBe(400);expect(m.saveReview).not.toHaveBeenCalled();expect((await POST(req(reviewBody))).status).toBe(200);expect(m.saveReview).toHaveBeenCalledWith({expectedRevisionId:null,actorId:"actual-admin",draft:reviewDraft});});
 it("confirms fee terms with the authenticated actor and rejects caller evidence, identity or missing confirmation",async()=>{
   const terms={fixedFeeUsdNano:"300000000",feeRateBps:600,expectedMaximumAmountUsdMinor:500};
   const confirmation={action:"confirm-review",expectedRevisionId:null,confirmed:true,terms};
   for(const bad of [{...confirmation,confirmed:false},{...confirmation,actorId:"spoof"},{...confirmation,terms:{...terms,evidenceRefs:{}}}]){
     expect((await POST(req(bad))).status).toBe(400);
   }
   expect(m.confirmReview).not.toHaveBeenCalled();
   m.confirmReview.mockResolvedValue({id:"review-revision",configuration:reviewDraft});
   expect((await POST(req(confirmation))).status).toBe(200);
   expect(m.confirmReview).toHaveBeenCalledWith({expectedRevisionId:null,actorId:"actual-admin",terms});
 });
 it("rejects browser-supplied fee evidence, conversion and review omission",async()=>{
   const offer={priceId:"price_reviewed",amountUsdMinor:500,creditUnits:"500000"};
   const publish={...body,offers:[offer],expectedReviewRevisionId:"review-id"};
   for(const bad of [{...publish,offers:[{...offer,processorFeeUpperBoundUsdNano:"1"}]},{...publish,expectedReviewRevisionId:null},{...publish,configuration},{...publish,confirmed:false}]){
     expect((await POST(req(bad))).status).toBe(400);
   }
   expect(m.publish).not.toHaveBeenCalled();
   expect((await POST(req(publish))).status).toBe(200);
   expect(m.publish).toHaveBeenCalledWith({expectedRevisionId:null,expectedReviewRevisionId:"review-id",actorId:"actual-admin",offers:[offer]});
 });
 it("redacts unavailable identity and preserves stale catalog rejection",async()=>{m.query.mockRejectedValueOnce(Error("private-db-error"));const denied=await POST(req());expect(denied.status).toBe(503);expect(await denied.text()).not.toContain("private-db-error");expect(m.publish).not.toHaveBeenCalled();m.publish.mockRejectedValueOnce(Error("BUILDER_CAPABILITY_REVISION_CONFLICT"));expect((await POST(req())).status).toBe(409);});
});
describe("Admin-only Stripe price discovery",()=>{
 const request=(origin="http://localhost:3001")=>new Request("http://localhost:3000/api/admin/builder-credit-topups?view=prices",{headers:{Origin:origin}});
 const result={reviewRevisionId:null,prices:[{priceId:"price_verified",amountUsdMinor:500,feeCeilingUsdNano:null}]};
 beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","7710090622432636966");m.admin.mockResolvedValue(null);m.query.mockResolvedValue([{ok:true}]);m.discover.mockResolvedValue(result);});
 afterEach(()=>vi.unstubAllEnvs());
 it("returns price options with no-store and no publication",async()=>{const response=await GET(request());expect(response.headers.get("Cache-Control")).toBe("no-store");expect(await response.json()).toEqual(result);expect(m.publish).not.toHaveBeenCalled();});
 it("refuses untrusted origins, non-admin and unknown database before provider access",async()=>{expect((await GET(request("https://untrusted.invalid"))).status).toBe(403);m.admin.mockResolvedValueOnce(new Response(null,{status:403}));expect((await GET(request())).status).toBe(403);m.query.mockResolvedValueOnce([{ok:false}]);expect((await GET(request())).status).toBe(403);expect(m.discover).not.toHaveBeenCalled();});
 it("redacts provider failures",async()=>{m.discover.mockRejectedValueOnce(Error("private-provider-detail"));const response=await GET(request());expect(response.status).toBe(503);expect(await response.text()).not.toContain("private-provider-detail");});
});
