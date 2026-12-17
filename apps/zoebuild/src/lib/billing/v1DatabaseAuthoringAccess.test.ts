import {beforeEach,describe,expect,it,vi} from "vitest";
import {BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,parseBuilderCapabilityConfiguration} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
const h=vi.hoisted(()=>({month:vi.fn(),policy:vi.fn(),paid:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:h.month}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaidAccess",()=>({readBuilderPaidAccess:h.paid}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",async importOriginal=>({...await importOriginal<typeof import("@zoeskoul/platform-server/billing/platformCapabilityPolicy")>(),readBuilderCapabilityRevision:h.policy}));
import {checkV1DatabaseAuthoring} from "./v1DatabaseAuthoringAccess";
const free={userId:"owner",entitlements:[]};
const paid={userId:"owner",entitlements:["build_ai_edit" as const]};
function config(){const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));const plans=Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(p=>[p,switches()]));plans.free!.database=false;plans.basic!.database=false;return {schemaVersion:1,global:switches(),plans};}
function setPolicy(c=config()){h.policy.mockResolvedValue({id:"policy",configuration:parseBuilderCapabilityConfiguration(c)});}
beforeEach(()=>{vi.resetAllMocks();h.month.mockResolvedValue({kind:"active",availableUnits:"0"});h.paid.mockResolvedValue({packageKey:"intermediate"});setPolicy();});
describe("database authoring plan admission",()=>{
 it("rejects Free and Basic database changes even when the project already has a database",async()=>{expect((await checkV1DatabaseAuthoring(free))?.status).toBe(403);h.paid.mockResolvedValue({packageKey:"basic"});expect((await checkV1DatabaseAuthoring(paid))?.status).toBe(403);});
 it("allows Free and Basic under the active policy, independently of credit balance",async()=>{const c=config();c.plans.free!.database=true;c.plans.basic!.database=true;setPolicy(c);expect(await checkV1DatabaseAuthoring(free)).toBeNull();h.paid.mockResolvedValue({packageKey:"basic"});expect(await checkV1DatabaseAuthoring(paid)).toBeNull();c.global.database=false;setPolicy(c);expect((await checkV1DatabaseAuthoring(free))?.status).toBe(403);});
 it("allows entitled higher plans independently of credit balance, with the actual ledger enforced at dispatch",async()=>{expect(await checkV1DatabaseAuthoring(paid)).toBeNull();h.paid.mockResolvedValue({packageKey:"advanced"});expect(await checkV1DatabaseAuthoring(paid)).toBeNull();});
 it("honors global and per-plan switches and rereads policy",async()=>{expect(await checkV1DatabaseAuthoring(paid)).toBeNull();const c=config();c.global.database=false;setPolicy(c);expect((await checkV1DatabaseAuthoring(paid))?.status).toBe(403);c.global.database=true;c.plans.intermediate!.full_stack=false;setPolicy(c);expect((await checkV1DatabaseAuthoring(paid))?.status).toBe(403);});
 it("never turns absent payment proof or unavailable policy into authorization",async()=>{h.paid.mockResolvedValue(null);expect((await checkV1DatabaseAuthoring(paid))?.status).toBe(403);h.policy.mockRejectedValue(Error("unavailable"));expect((await checkV1DatabaseAuthoring(free))?.status).toBe(503);});
});
