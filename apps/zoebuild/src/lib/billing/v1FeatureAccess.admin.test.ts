import { beforeEach, describe, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),policy:vi.fn(),month:vi.fn(),operational:vi.fn(),findUser:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.month}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{user:{findUnique:m.findUser}}}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidAccess",()=>({readBuilderPaidAccess:m.read}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",async importOriginal=>({...await importOriginal<typeof import("@zoeskoul/platform-server/billing/platformCapabilityPolicy")>(),readBuilderCapabilityRevision:m.policy}));
vi.mock("@zoeskoul/platform-server/billing/platformOperationalPolicy",()=>({readZoeBuildOperationalConfiguration:m.operational}));
import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,parseBuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {checkV1Feature,isAdminEntitlementOverride} from "./v1FeatureAccess";
const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));
const config=()=>({schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(k=>[k,switches()]))});
const operational=(adminEntitlementOverride:boolean)=>({schemaVersion:1,maxZipImportBytes:4294967296,supportSessionDurationMinutes:120,supportSessionExtensionMinutes:120,adminEntitlementOverride});
beforeEach(()=>{m.read.mockReset();m.month.mockReset();m.policy.mockReset();m.operational.mockReset();m.findUser.mockReset();m.policy.mockResolvedValue({id:"revision",configuration:parseBuilderCapabilityConfiguration(config())});});
describe("administrator commercial-entitlement override",()=>{
  it("grants administrators every capability regardless of absent paid access",async()=>{
    m.operational.mockResolvedValue(operational(true));
    m.findUser.mockResolvedValue({roles:["admin"]});
    m.read.mockResolvedValue(null);
    for(const feature of ["website","image","video","publish","custom_domain","database","full_stack","ai_edit","chat"] as const)expect(await checkV1Feature("admin",feature)).toBeNull();
    expect(m.read).not.toHaveBeenCalled();
  });
  it("supports an administrator actor operating inside a customer workspace",async()=>{
    m.operational.mockResolvedValue(operational(true));
    m.findUser.mockImplementation(async ({where}:{where:{id:string}})=>where.id==="admin"?{roles:["admin"]}:{roles:["student"]});
    m.read.mockResolvedValue(null);
    expect(await checkV1Feature("customer","publish","admin")).toBeNull();
  });
  it("never grants the override to ordinary users",async()=>{
    m.operational.mockResolvedValue(operational(true));
    m.findUser.mockResolvedValue({roles:["student"]});
    m.read.mockResolvedValue(null);
    expect((await checkV1Feature("customer","ai_edit"))?.status).toBe(403);
  });
  it("fails closed when the override is disabled or the policy is unreadable",async()=>{
    m.operational.mockResolvedValue(operational(false));
    m.findUser.mockResolvedValue({roles:["admin"]});
    m.read.mockResolvedValue(null);
    expect((await checkV1Feature("admin","ai_edit"))?.status).toBe(403);
    m.operational.mockRejectedValue(Error("unavailable"));
    expect(await isAdminEntitlementOverride("admin")).toBe(false);
  });
});
