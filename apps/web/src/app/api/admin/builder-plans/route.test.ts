import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),retrieve:vi.fn(),list:vi.fn(),create:vi.fn(),read:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({prices:{retrieve:m.retrieve}})}));
vi.mock("@/lib/prisma",()=>({prisma:{platformBuilderCatalogRevision:{findMany:m.list,createMany:m.create,findUniqueOrThrow:m.read}}}));
import { GET, POST } from "../../../../../../payment/canonical/web/admin/builder-plans";
const drafts=["basic","intermediate","advanced"].map((key,i)=>({key,priceId:`price_${key}`,monthlyCredits:String(500*(i+1)),nativeStorageBytes:String(1073741824n*BigInt(i+1))}));
function req(body:unknown=drafts,origin="http://localhost:3001",method="POST"){
 return new Request("http://localhost:3000/api/admin/builder-plans",{method,headers:{Origin:origin,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(body)}:{})});
}
describe("Admin Builder catalog drafts",()=>{
 beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv("ZOEBUILD_AI_STRIPE_PRICE_IDS",drafts.map(p=>p.priceId).join(","));
  vi.stubEnv("ZOEBUILD_AI_STRIPE_PRODUCT_IDS","prod_builder");
  vi.stubEnv("LEARNOIR_STRIPE_SECRET_KEY","sk_test_fixture");
  m.admin.mockResolvedValue(null);m.list.mockResolvedValue([]);m.create.mockResolvedValue({count:1});
  m.read.mockImplementation(async({where})=>({id:where.id,plans:[],createdAt:new Date(0)}));
  m.retrieve.mockImplementation(async(id:string)=>({id,product:"prod_builder",livemode:false,active:true,currency:"usd",unit_amount:(drafts.findIndex(d=>d.priceId===id)+1)*1000,recurring:{interval:"month",interval_count:1},nickname:null}));
 });
 afterEach(()=>vi.unstubAllEnvs());
 it("rejects origins and unauthorized users before side effects",async()=>{
  expect((await POST(req(drafts,"https://untrusted.invalid"))).status).toBe(403);
  expect(m.admin).not.toHaveBeenCalled();
  m.admin.mockResolvedValue(new Response(null,{status:403}));
  expect((await POST(req())).status).toBe(403);
  expect(m.retrieve).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();
 });
 it("returns configured price IDs and draft revisions only to Admin",async()=>{
  const response=await GET(req(null,undefined,"GET"));expect(response.status).toBe(200);
  expect(await response.json()).toEqual({revisions:[],priceIds:drafts.map(d=>d.priceId)});
 });
 it("validates registered prices before provider lookup",async()=>{
  expect((await POST(req([{...drafts[0],priceId:"price_unknown"},...drafts.slice(1)]))).status).toBe(400);
  expect(m.retrieve).not.toHaveBeenCalled();expect(m.create).not.toHaveBeenCalled();
 });
 it("persists canonical draft content with idempotent digest even for reordered input",async()=>{
  expect((await POST(req())).status).toBe(200);
  expect((await POST(req([...drafts].reverse()))).status).toBe(200);
  const a=m.create.mock.calls[0][0],b=m.create.mock.calls[1][0];expect(a).toEqual(b);
  expect(a.skipDuplicates).toBe(true);expect(a.data[0].id).toMatch(/^[0-9a-f]{64}$/);
  expect(a.data[0].plans.map((p:{state:string})=>p.state)).toEqual(["draft","draft","draft"]);
 });
 it("refuses wrong product and wrong Stripe mode before storing anything",async()=>{
  for(const change of [{product:"prod_other"},{livemode:true}]){
   m.retrieve.mockResolvedValueOnce({id:drafts[0].priceId,product:"prod_builder",livemode:false,...change});
   expect((await POST(req())).status).toBe(503);
  }
  expect(m.create).not.toHaveBeenCalled();
 });
});
