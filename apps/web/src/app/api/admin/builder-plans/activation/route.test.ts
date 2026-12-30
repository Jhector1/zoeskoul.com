import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),query:vi.fn(),catalog:vi.fn(),selection:vi.fn(),commercial:vi.fn(),publish:vi.fn(),price:vi.fn(),portal:vi.fn(),review:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:m.query,platformBuilderCatalogRevision:{findUnique:m.catalog}}}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({prices:{retrieve:m.price},billingPortal:{configurations:{retrieve:m.portal}}})}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy",()=>({readBuilderCommercialRevision:m.commercial}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderLiveCatalog",()=>({readBuilderLiveCatalogSelection:m.selection,publishBuilderLiveCatalog:m.publish}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidPeriod",()=>({readReviewedBuilderCatalog:m.review}));
import {GET,POST} from "../../../../../../../payment/canonical/web/admin/builder-plans/activation";
const revisionId="a".repeat(64),bootstrap="b".repeat(64),payload={catalogRevisionId:revisionId,commercialRevisionId:"proposal",expectedRevisionId:null};
const plans=["basic","intermediate","advanced"].map(key=>({key,priceId:`price_${key}`}));
const url="http://localhost:3000/api/admin/builder-plans/activation";
const req=(body:unknown=payload,origin:string|null="http://localhost:3001",method="POST")=>new Request(url,{method,headers:{...(origin?{Origin:origin}:{}),"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(body)}:{})});
beforeEach(()=>{
 vi.resetAllMocks();for(const [key,value] of Object.entries({NODE_ENV:"production",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:bootstrap,ZOEBUILD_AI_STRIPE_PRICE_IDS:plans.map(p=>p.priceId).join(","),ZOEBUILD_AI_STRIPE_PRODUCT_IDS:"prod_builder",ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID:"bpc_fixture",STRIPE_PRICE_MONTHLY_ID:"",STRIPE_PRICE_YEARLY_ID:""}))vi.stubEnv(key,value);
 m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"actual-admin"}});m.query.mockResolvedValue([{ok:true}]);m.catalog.mockResolvedValue({id:revisionId});m.selection.mockResolvedValue(null);m.commercial.mockResolvedValue({id:"proposal"});m.review.mockReturnValue(plans);
 m.price.mockImplementation(async(id:string)=>({id,product:"prod_builder"}));m.portal.mockResolvedValue({id:"bpc_fixture",object:"billing_portal.configuration",active:true,livemode:true,login_page:{enabled:false},features:{subscription_update:{enabled:false},subscription_cancel:{enabled:true,mode:"at_period_end",proration_behavior:"none"},payment_method_update:{enabled:true},invoice_history:{enabled:true}}});
 m.publish.mockResolvedValue({id:"selected",configuration:{schemaVersion:1,catalogRevisionId:revisionId}});
});
afterEach(()=>vi.unstubAllEnvs());
describe("Admin live catalog selection",()=>{
 it("reads a verified bootstrap and a subsequently selected revision",async()=>{const r=await GET(req(null,null,"GET"));expect(r.headers.get("cache-control")).toContain("no-store");expect(await r.json()).toMatchObject({publicationAllowed:true,activeCatalogRevisionId:bootstrap,commercialRevisionId:"proposal"});m.selection.mockResolvedValue({id:"selected",configuration:{catalogRevisionId:revisionId}});expect(await (await GET(req(null,null,"GET"))).json()).toMatchObject({activeCatalogRevisionId:revisionId});});
 it("requires Admin, explicit trusted origin and database identity",async()=>{expect((await POST(req(payload,null))).status).toBe(403);expect((await POST(req(payload,"https://evil.invalid"))).status).toBe(403);m.admin.mockResolvedValueOnce(new Response(null,{status:403}));expect((await POST(req())).status).toBe(403);m.auth.mockResolvedValueOnce({user:{}});expect((await POST(req())).status).toBe(403);m.query.mockResolvedValueOnce([{ok:false}]);expect((await POST(req())).status).toBe(403);expect(m.price).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();});
 it("refuses caller-supplied identity, malformed revisions and stale selection before Stripe calls",async()=>{for(const body of [{...payload,actorId:"forged"},{...payload,catalogRevisionId:"latest"},{...payload,commercialRevisionId:""},{...payload,expectedRevisionId:123}])expect((await POST(req(body))).status).toBe(400);m.selection.mockResolvedValueOnce({id:"different"});expect((await POST(req())).status).toBe(409);expect(m.price).not.toHaveBeenCalled();expect(m.publish).not.toHaveBeenCalled();});
 it("requires restricted live portal and exact registered Stripe product identity",async()=>{m.portal.mockResolvedValueOnce({});expect((await POST(req())).status).toBe(503);m.price.mockResolvedValueOnce({id:plans[0]!.priceId,product:"prod_other"});expect((await POST(req())).status).toBe(503);expect(m.publish).not.toHaveBeenCalled();});
 it("publishes verified provider evidence through the single transactional authority",async()=>{expect((await POST(req())).status).toBe(200);expect(m.price).toHaveBeenCalledTimes(3);expect(m.publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({...payload,actorId:"actual-admin",prices:plans.map(p=>({id:p.priceId,product:"prod_builder"}))}));});
 it("redacts unexpected failures and reports publication conflicts",async()=>{m.publish.mockRejectedValueOnce(Error("BUILDER_CAPABILITY_REVISION_CONFLICT"));expect((await POST(req())).status).toBe(409);m.publish.mockRejectedValueOnce(Error("secret-fixture"));const r=await POST(req());expect(r.status).toBe(503);expect(await r.text()).not.toContain("secret-fixture");});
});
