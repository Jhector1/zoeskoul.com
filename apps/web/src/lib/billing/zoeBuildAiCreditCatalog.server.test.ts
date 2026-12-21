import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({query:vi.fn(),lock:vi.fn(),readReview:vi.fn(),publish:vi.fn(),retrieve:vi.fn(),identity:vi.fn(),list:vi.fn(),saveReview:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query,$transaction:(fn:(tx:unknown)=>unknown)=>fn({$queryRaw:m.lock})}}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({})}));
vi.mock("./builderPlatformDatabaseIdentity",()=>({verifyBuilderLivePlatformDatabase:m.identity}));
vi.mock("./zoeBuildAiCreditLivePrice.server",()=>({retrieveReviewedLiveCreditPrice:m.retrieve,listReviewedLiveCreditPrices:m.list}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",()=>({publishPolicyRevision:m.saveReview,readOptionalPolicyRevision:m.readReview,publishPolicyRevisionInTransaction:m.publish}));
import {publishCreditCatalog,confirmCreditReview,activeCreditPacks,parseCreditSalesPolicy,publishCreditSales} from "./zoeBuildAiCreditCatalog.server";
import {createCreditReviewPolicy,REUSABLE_CREDIT_REVIEW_FIELDS} from "./zoeBuildAiCreditReviewPolicy";
const id="12345678-1234-4123-8123-123456789abc";
const product="prod_test_fixture";
const input={expectedRevisionId:null,expectedReviewRevisionId:id,actorId:"admin-fixture",offers:[{priceId:"price_fixture",amountUsdMinor:500,creditUnits:"500000"}]};
describe("reviewed catalog server authority",()=>{
 beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv("NODE_ENV","production");
  vi.stubEnv("LEARNOIR_STRIPE_SECRET_KEY","sk_live_fixture_fixture_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET","whsec_fixture_fixture");
  vi.stubEnv("ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID",product);
  m.identity.mockResolvedValue(true);
  m.query.mockResolvedValue([]);
  m.lock.mockResolvedValue([{revisionId:id}]);
  m.retrieve.mockResolvedValue({unit_amount:500});
  m.readReview.mockResolvedValue({id,configuration:createCreditReviewPolicy({fixedFeeUsdNano:"300000000",feeRateBps:400,maximumAmountUsdMinor:10000,evidenceRefs:Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map((key,i)=>[key,`fixture-evidence-${i}`]))},product,new Date())});
  m.publish.mockImplementation(async (args:{configuration:unknown},_product:string,parse:(v:unknown)=>unknown)=>({id:"new-catalog",configuration:parse(args.configuration)}));
 });
 afterEach(()=>vi.unstubAllEnvs());
 it("refreshes live prices and persists an actor-bound review without manual references",async()=>{
  const terms={fixedFeeUsdNano:"300000000",feeRateBps:600,expectedMaximumAmountUsdMinor:500};
  m.list.mockResolvedValue([{priceId:"price_fixture",amountUsdMinor:500}]);
  m.saveReview.mockImplementation(async (args:{configuration:unknown})=>({id,configuration:args.configuration}));
  const result=await confirmCreditReview({expectedRevisionId:null,actorId:"admin-fixture",terms});
  expect(m.saveReview).toHaveBeenCalledWith(expect.objectContaining({actorId:"admin-fixture",expectedRevisionId:null,configuration:expect.objectContaining({maximumAmountUsdMinor:500})}),"builder_credit_review",expect.any(Function));
  expect(result.configuration.evidenceRefs.merchantProcessingFees).toMatch(/^admin-attestation:/);
  m.saveReview.mockClear();
  m.list.mockResolvedValue([{priceId:"price_new",amountUsdMinor:600}]);
  await expect(confirmCreditReview({expectedRevisionId:null,actorId:"admin-fixture",terms})).rejects.toThrow("AI_CREDIT_PRICE_REVIEW_FAILED");
  expect(m.saveReview).not.toHaveBeenCalled();
 });
 it("verifies the live amount and calculates the fee on the server with the pinned review",async()=>{
  const result=await publishCreditCatalog(input);
  expect(m.retrieve).toHaveBeenCalledWith({}, "price_fixture",product);
  expect(m.lock).toHaveBeenCalled();
  expect(result.configuration.packs[0]).toMatchObject({processorFeeUpperBoundUsdNano:"500000000",evidenceRefs:{stripeLivePrice:"stripe:price_fixture",merchantProcessingFees:`policy:${id}#merchantProcessingFees`}});
 });
 it("does not publish after the review changes or Stripe amount differs",async()=>{
  await expect(publishCreditCatalog({...input,expectedReviewRevisionId:"stale"})).rejects.toThrow("AI_CREDIT_REVIEW_REQUIRED");
  m.retrieve.mockResolvedValue({unit_amount:600});
  await expect(publishCreditCatalog(input)).rejects.toThrow("AI_CREDIT_PRICE_REVIEW_FAILED");
  expect(m.publish).not.toHaveBeenCalled();
 });
 it("defaults new live sales off, requires current catalog pin and preserves environment ceiling",async()=>{
  const catalog=await publishCreditCatalog(input);
  m.query.mockResolvedValue([{id,configuration:catalog.configuration}]);
  vi.stubEnv("ZOEBUILD_AI_CREDIT_FUNDING_MODE","live");
  m.readReview.mockResolvedValue(null);
  expect(await activeCreditPacks("live")).toEqual([]);
  m.readReview.mockResolvedValue({id:"sales-rev",configuration:parseCreditSalesPolicy({schemaVersion:1,enabled:true,catalogRevisionId:id})});
  expect(await activeCreditPacks("live")).toEqual(input.offers);
  m.query.mockResolvedValue([{id:"another-catalog",configuration:catalog.configuration}]);
  expect(await activeCreditPacks("live")).toEqual([]);
  vi.stubEnv("ZOEBUILD_AI_CREDIT_FUNDING_MODE","off");
  expect(await activeCreditPacks("live")).toEqual([]);
 });
 it("can disable new sales without provider availability and rejects malformed policy",async()=>{
   vi.stubEnv("ZOEBUILD_AI_CREDIT_FUNDING_MODE","off");
   expect(()=>parseCreditSalesPolicy({schemaVersion:1,enabled:true,catalogRevisionId:null})).toThrow("AI_CREDIT_SALES_POLICY_INVALID");
   await expect(publishCreditSales({actorId:"admin-fixture",expectedRevisionId:null,expectedCatalogRevisionId:id,enabled:true})).rejects.toThrow("AI_CREDIT_PROVIDER_NOT_READY");
   m.saveReview.mockResolvedValue({id:"off"});
   await publishCreditSales({actorId:"admin-fixture",expectedRevisionId:null,expectedCatalogRevisionId:null,enabled:false});
   expect(m.saveReview).toHaveBeenCalledWith(expect.objectContaining({configuration:{schemaVersion:1,enabled:false,catalogRevisionId:null}}),"builder_credit_sales",expect.any(Function));
 });
 it("permits retiring all offers even without a current review",async()=>{
  m.readReview.mockResolvedValue(null);
  const result=await publishCreditCatalog({...input,expectedReviewRevisionId:null,offers:[]});
  expect(result.configuration.packs).toEqual([]);
  expect(m.retrieve).not.toHaveBeenCalled();
 });
});
