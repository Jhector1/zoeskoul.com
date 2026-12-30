import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({admin:vi.fn(),auth:vi.fn(),database:vi.fn(),reconcile:vi.fn()}));
vi.mock("@/lib/admin/requireAdmin",()=>({requireAdmin:m.admin}));
vi.mock("@/lib/auth",()=>({auth:m.auth}));
vi.mock("@/lib/prisma",()=>({prisma:{}}));
vi.mock("@/lib/billing/builderPlatformDatabaseIdentity",()=>({verifyBuilderPolicyPublicationDatabase:m.database}));
vi.mock("@/lib/billing/zoeBuildAiCreditStripeRisk.server",()=>({reconcileHistoricalBuilderRefund:m.reconcile}));
import {POST} from "../../../../../../../payment/canonical/web/admin/builder-plans/refund-recovery";
const input={userId:"owner",eventId:"evt_old",confirm:"reconcile-existing-refund"};
function req(body:unknown=input,origin="http://localhost:3000") {return new Request("http://localhost:3000/api/admin/builder-plans/refund-recovery",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)});}
beforeEach(()=>{vi.resetAllMocks();m.admin.mockResolvedValue(null);m.auth.mockResolvedValue({user:{id:"admin"}});m.database.mockResolvedValue(true);m.reconcile.mockResolvedValue({kind:"reconciled"});});
describe("admin historical refund recovery",()=>{
 it("rejects untrusted origin and non-admin",async()=>{
  expect((await POST(req(input,"https://untrusted.invalid"))).status).toBe(403);
  expect(m.admin).not.toHaveBeenCalled();m.admin.mockResolvedValueOnce(new Response(null,{status:403}));
  expect((await POST(req())).status).toBe(403);expect(m.reconcile).not.toHaveBeenCalled();
 });
 it("requires an authenticated operator, explicit confirmation and exact event identity",async()=>{
  m.auth.mockResolvedValueOnce(null);expect((await POST(req())).status).toBe(403);
  for(const body of [{...input,confirm:false},{...input,eventId:"invalid"},{...input,extra:true}])expect((await POST(req(body))).status).toBe(400);
  expect(m.reconcile).not.toHaveBeenCalled();
 });
 it("verifies canonical platform DB before mutation",async()=>{
  m.database.mockResolvedValueOnce(false);expect((await POST(req())).status).toBe(403);expect(m.reconcile).not.toHaveBeenCalled();
 });
 it("returns verified outcomes and bounded errors without exposing Stripe internals",async()=>{
  expect(await (await POST(req())).json()).toEqual({kind:"reconciled"});expect(m.reconcile).toHaveBeenCalledWith({userId:input.userId,eventId:input.eventId});
  m.reconcile.mockResolvedValueOnce({kind:"frozen"});expect((await POST(req())).status).toBe(202);
  m.reconcile.mockRejectedValueOnce(Error("BUILDER_REFUND_REPLAY_CONFLICT"));expect((await POST(req())).status).toBe(409);
  m.reconcile.mockRejectedValueOnce(Error("private provider detail"));const response=await POST(req());expect(response.status).toBe(503);expect(await response.text()).not.toContain("private provider detail");
 });
});
