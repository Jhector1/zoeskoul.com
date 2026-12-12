import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({scope:vi.fn(),resolve:vi.fn(),free:vi.fn(),paid:vi.fn(),check:vi.fn(),month:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.month}));
vi.mock("server-only",()=>({}));
vi.mock("../build/v1LocalProjectTextBilling",()=>({localProjectTextScope:m.scope,resolveLocalProjectTextPolicy:m.resolve,LOCAL_PROJECT_TEXT_CANDIDATE:{provider:"openai",model:"fixture"}}));
vi.mock("./v1FreeWebsitePlanningAdmission",()=>({authorizeV1FreeTextOperation:m.free}));
vi.mock("./v1FeatureAccess",()=>({readV1CapabilityScope:m.paid,checkV1CapabilityScope:m.check}));
import {readLocalTextStatus} from "./v1LocalTextStatus";
const access={userId:"self",entitlements:[]};
beforeEach(()=>{vi.resetAllMocks();m.scope.mockReturnValue("test");m.resolve.mockResolvedValue({});m.free.mockResolvedValue({kind:"authorized"});m.paid.mockResolvedValue({kind:"paid_policy",access:{packageKey:"basic"}});m.check.mockReturnValue(null);m.month.mockResolvedValue({kind:"active",availableUnits:"49995"});});
describe("local account text observation",()=>{
  it("omits the local status outside the enabled environment",async()=>{m.scope.mockReturnValue(null);expect(await readLocalTextStatus(access)).toBeNull();expect(m.resolve).not.toHaveBeenCalled();});
  it("reports separately funded Free features without issuing grants",async()=>{m.free.mockImplementation(async(_access,op)=>({kind:op==="edit"?"denied":"authorized"}));expect(await readLocalTextStatus(access)).toEqual({state:"ready",funding:"free",freeAvailableUnits:"49995",chat:true,website:true,edit:false});expect(m.resolve).toHaveBeenCalledWith(expect.objectContaining({fundingScope:"free_generation",userId:"self"}));expect(m.paid).not.toHaveBeenCalled();});
  it("fails closed on readiness errors",async()=>{m.resolve.mockRejectedValue(Error("unavailable"));expect(await readLocalTextStatus(access)).toEqual({state:"blocked",funding:"free",freeAvailableUnits:"49995",chat:false,website:false,edit:false});expect(m.free).not.toHaveBeenCalled();});
  it("does not infer paid access from grants alone",async()=>{m.paid.mockResolvedValue({kind:"paid_policy",access:null});expect(await readLocalTextStatus({...access,entitlements:["build_ai_edit"]})).toEqual({state:"blocked",funding:"paid",freeAvailableUnits:null,chat:false,website:false,edit:false});});
  it("respects paid capability switches independently after the same account upgrades",async()=>{m.check.mockImplementation((_scope,feature)=>feature==="ai_edit"?{code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403}:null);expect(await readLocalTextStatus({userId:"self",entitlements:["build_ai_generate","build_ai_edit"]})).toEqual({state:"ready",funding:"paid",freeAvailableUnits:null,chat:true,website:true,edit:false});});
});

it("projects Free then paid funding for the same authenticated account without changing environment",async()=>{
  expect(await readLocalTextStatus(access)).toMatchObject({state:"ready",funding:"free",freeAvailableUnits:"49995"});
  expect(await readLocalTextStatus({...access,entitlements:["build_ai_generate","build_ai_edit"]})).toMatchObject({state:"ready",funding:"paid",freeAvailableUnits:null});
  expect(m.resolve).toHaveBeenLastCalledWith(expect.objectContaining({userId:"self",fundingScope:undefined}));
});
