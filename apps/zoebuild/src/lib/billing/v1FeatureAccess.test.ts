import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),policy:vi.fn(),month:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.month}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidAccess",()=>({
  readBuilderPaidAccess:m.read,
}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",async importOriginal=>({...await importOriginal<typeof import("@zoeskoul/platform-server/billing/platformCapabilityPolicy")>(),readBuilderCapabilityRevision:m.policy}));
import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,parseBuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));
const config=()=>({schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(k=>[k,switches()]))});
import {checkV1Feature,readV1CapabilityScope,checkV1CapabilityScope} from "./v1FeatureAccess";
const env={NODE_ENV:"development",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",
  ZOEBUILD_V1_TEST_USER_ID:"pilot",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",DATABASE_URL:"postgresql://localhost:55432/learnoir_db"};
beforeEach(()=>{m.read.mockReset();m.month.mockReset();m.policy.mockReset();m.policy.mockResolvedValue({id:"revision",configuration:parseBuilderCapabilityConfiguration(config())});for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);});
afterEach(()=>vi.unstubAllEnvs());
describe("V1 local pilot paid feature restriction",()=>{
  it("allows configured Basic website, image and publishing",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:["website","image","publish","custom_domain"]});
    for(const feature of ["website","image","publish"] as const)expect(await checkV1Feature("pilot",feature)).toBeNull();
  });
  it("projects one paid snapshot across chat capabilities",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:["website","image","publish","custom_domain"]});
    const scope=await readV1CapabilityScope("pilot");
    expect(checkV1CapabilityScope(scope,"website")).toBeNull();
    expect(checkV1CapabilityScope(scope,"image")).toBeNull();
    expect(checkV1CapabilityScope(scope,"video")).toBeNull();
    expect(checkV1CapabilityScope(scope,"database")).toBeNull();
    expect(m.read).toHaveBeenCalledTimes(1);
  });
  it("authorizes chat separately from generation only for verified paid access",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:[]});
    expect(await checkV1Feature("pilot","chat")).toBeNull();
    expect(await checkV1Feature("pilot","website")).toBeNull();
    m.read.mockResolvedValue(null);
    expect((await checkV1Feature("pilot","chat"))?.status).toBe(403);
  });
  it("denies Basic video when the active policy disables it",async()=>{m.read.mockResolvedValue({packageKey:"basic",features:["website","video"]});const c=config();c.plans.basic!.video=false;m.policy.mockResolvedValue({id:"disabled",configuration:parseBuilderCapabilityConfiguration(c)});expect(await checkV1Feature("pilot","video")).toEqual({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});});
  it("allows video membership for an eligible higher package",async()=>{m.read.mockResolvedValue({packageKey:"intermediate",features:["video"]});expect(await checkV1Feature("pilot","video")).toBeNull();});
  it("applies a published switch without changing verified paid proof",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:["website"]});
    const changed=config();changed.plans.basic!.website=false;
    m.policy.mockResolvedValue({id:"new",configuration:parseBuilderCapabilityConfiguration(changed)});
    expect((await checkV1Feature("pilot","website"))?.status).toBe(403);
    m.policy.mockResolvedValue({id:"restored",configuration:parseBuilderCapabilityConfiguration(config())});
    expect(await checkV1Feature("pilot","website")).toBeNull();
    expect(await checkV1Feature("pilot","video")).toBeNull();
  });
  it("enforces the independent AI edit switch without changing website generation",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:["website"]});
    const changed=config();changed.plans.basic!.ai_edit=false;
    m.policy.mockResolvedValue({id:"edit-disabled",configuration:parseBuilderCapabilityConfiguration(changed)});
    const scope=await readV1CapabilityScope("pilot");
    expect(checkV1CapabilityScope(scope,"website")).toBeNull();
    expect(checkV1CapabilityScope(scope,"ai_edit")?.status).toBe(403);
    changed.plans.basic!.ai_edit=true;changed.plans.basic!.website=false;
    m.policy.mockResolvedValue({id:"website-disabled",configuration:parseBuilderCapabilityConfiguration(changed)});
    const next=await readV1CapabilityScope("pilot");
    expect(checkV1CapabilityScope(next,"website")?.status).toBe(403);
    expect(checkV1CapabilityScope(next,"ai_edit")).toBeNull();
  });
  it("uses the active edit switch independently of historical website membership",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:[]});
    expect(await checkV1Feature("pilot","ai_edit")).toBeNull();
    m.read.mockResolvedValue(null);
    expect((await checkV1Feature("pilot","ai_edit"))?.status).toBe(403);
  });
  it("global edit disable overrides an enabled paid package",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:["website"]});
    const changed=config();changed.global.ai_edit=false;
    m.policy.mockResolvedValue({id:"global-disabled",configuration:parseBuilderCapabilityConfiguration(changed)});
    expect((await checkV1Feature("pilot","ai_edit"))?.status).toBe(403);
  });
  it("fails closed when the policy revision cannot be read",async()=>{m.read.mockResolvedValue({packageKey:"basic",features:["website"]});m.policy.mockRejectedValue(Error());expect((await checkV1Feature("pilot","website"))?.status).toBe(503);});
  it("denies absent or expired paid access",async()=>{m.read.mockResolvedValue(null);expect((await checkV1Feature("pilot","website"))?.status).toBe(403);});
  it("fails closed on read errors",async()=>{m.read.mockRejectedValue(Error("unavailable"));expect((await checkV1Feature("pilot","website"))?.status).toBe(503);});
  it("checks every account in production through verified paid access and the active capability revision",async()=>{m.read.mockResolvedValue({packageKey:"basic",features:["website"]});vi.stubEnv("NODE_ENV","production");expect(await checkV1Feature("pilot","website")).toBeNull();expect(m.read).toHaveBeenCalledWith(expect.objectContaining({userId:"pilot"}));expect(m.policy).toHaveBeenCalledTimes(1);});
  it("does not depend on local rollout flags",async()=>{vi.stubEnv("ZOEBUILD_V1_TEST_CHECKOUT","0");vi.stubEnv("ZOEBUILD_V1_TEST_FREE_CHAT","0");m.read.mockResolvedValue({packageKey:"basic",features:["website"]});expect(await checkV1Feature("pilot","website")).toBeNull();expect(m.read).toHaveBeenCalledTimes(1);});
});

describe("Free platform publishing and custom domains",()=>{
  it("allows eligible Free publishing, custom domains and database runtime admission with zero credits",async()=>{
    m.read.mockResolvedValue(null);m.month.mockResolvedValue({kind:"active",availableUnits:"0"});
    expect(await checkV1Feature("free","publish")).toBeNull();
    expect(await checkV1Feature("free","custom_domain")).toBeNull();
    expect(await checkV1Feature("free","database")).toBeNull();
    expect(await checkV1Feature("free","full_stack")).toBeNull();
    m.month.mockResolvedValue({kind:"eligible",availableUnits:null});
    expect(await checkV1Feature("free","publish")).toBeNull();
  });
  it("honors current custom domain switches for eligible Free accounts without granting paid access",async()=>{
    m.read.mockResolvedValue(null);m.month.mockResolvedValue({kind:"eligible",availableUnits:null});
    const c=config();c.plans.free!.custom_domain=false;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect((await checkV1Feature("free","custom_domain"))?.status).toBe(403);
    c.plans.free!.custom_domain=true;c.global.custom_domain=false;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect((await checkV1Feature("free","custom_domain"))?.status).toBe(403);
    c.global.custom_domain=true;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect(await checkV1Feature("free","custom_domain")).toBeNull();
    expect((await checkV1Feature("free","ai_edit"))?.status).toBe(403);
  });
  it("keeps custom domain eligibility fail-closed for unknown accounts, conflicting funding and policy failures",async()=>{
    m.read.mockResolvedValue(null);
    for(const code of ["V1_FREE_ELIGIBILITY_REQUIRED","V1_FREE_FUNDING_CONFLICT","V1_FREE_STORAGE_CONFLICT"]){
      m.month.mockRejectedValue(Object.assign(Error(),{code}));
      expect(await checkV1Feature("free","custom_domain")).toEqual({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
    }
    m.month.mockRejectedValue(Error("unavailable"));
    expect((await checkV1Feature("free","custom_domain"))?.status).toBe(503);
    m.month.mockResolvedValue({kind:"active",availableUnits:"0"});m.policy.mockRejectedValue(Error("unavailable"));
    expect((await checkV1Feature("free","custom_domain"))?.status).toBe(503);
  });
  it("uses paid access and current policy without reading Free eligibility",async()=>{
    m.read.mockResolvedValue({packageKey:"basic",features:[]});
    expect(await checkV1Feature("paid","custom_domain")).toBeNull();
    const c=config();c.plans.basic!.custom_domain=false;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect((await checkV1Feature("paid","custom_domain"))?.status).toBe(403);
    expect(m.month).not.toHaveBeenCalled();
  });
  it("preserves global and plan switches and distinguishes ineligible accounts from outages",async()=>{
    m.read.mockResolvedValue(null);m.month.mockResolvedValue({kind:"active",availableUnits:"0"});
    const c=config();c.plans.free!.publish=false;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect((await checkV1Feature("free","publish"))?.status).toBe(403);
    c.plans.free!.publish=true;c.global.publish=false;m.policy.mockResolvedValue({configuration:parseBuilderCapabilityConfiguration(c)});
    expect((await checkV1Feature("free","publish"))?.status).toBe(403);
    m.month.mockRejectedValue(Object.assign(Error(),{code:"V1_FREE_ELIGIBILITY_REQUIRED"}));
    expect((await checkV1Feature("free","publish"))?.status).toBe(403);
    m.month.mockRejectedValue(Error("offline"));expect((await checkV1Feature("free","publish"))?.status).toBe(503);
  });
});
