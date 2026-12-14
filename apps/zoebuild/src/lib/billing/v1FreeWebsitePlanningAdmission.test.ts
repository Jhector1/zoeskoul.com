import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),ready:vi.fn(),policy:vi.fn(),configured:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.read}));
vi.mock("../build/zoeProductionBillingGate",()=>({assertZoeProductionBillingReady:m.ready}));
vi.mock("@zoeskoul/platform-server/billing/platformCapabilityPolicy",()=>({readBuilderCapabilityRevision:m.policy,resolveBuilderCapability:m.configured}));
import {admitV1FreeWebsitePlanning,admitV1FreeTextOperation,authorizeV1FreeTextOperation} from "./v1FreeWebsitePlanningAdmission";
const access={userId:"free-pilot",entitlements:[]};
beforeEach(()=>{vi.stubEnv("ZOEBUILD_AI_CREDITS_ENFORCEMENT","");vi.stubEnv("ZOEBUILD_V1_TEST_MEDIA_CREDITS","0");vi.resetAllMocks();m.policy.mockResolvedValue({configuration:{}});m.configured.mockReturnValue(true);m.read.mockResolvedValue({kind:"active",availableUnits:"49995"});});
afterEach(()=>vi.unstubAllEnvs());
describe("Free website text planning admission",()=>{
  it("uses explicit Free funding only after all existing reviews pass",async()=>{
    expect(await admitV1FreeWebsitePlanning(access)).toEqual({kind:"metered",fundingScope:"free_generation"});
    expect(m.read).toHaveBeenCalledWith(expect.objectContaining({userId:"free-pilot"}));
    expect(m.ready).toHaveBeenCalledWith(expect.objectContaining({provider:"openai",model:"gpt-6-luna"}));
  });
  it("honors a disabled Free website switch before pricing or dispatch",async()=>{m.configured.mockReturnValue(false);expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"denied",status:403});expect(m.ready).not.toHaveBeenCalled();});
  it("does not bypass missing operational or price approval",async()=>{
    m.ready.mockImplementation(()=>{throw Error("AI_BILLING_MODEL_NOT_REVIEWED");});
    expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"denied",status:503});
  });
  it("does not fund a missing month",async()=>{m.read.mockResolvedValue({kind:"eligible"});expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"denied",status:403});expect(m.ready).not.toHaveBeenCalled();});
  it("does not depend on local pilot flags",async()=>{vi.stubEnv("ZOEBUILD_V1_TEST_FREE_CHAT","0");expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"metered",fundingScope:"free_generation"});expect(m.read).toHaveBeenCalledTimes(1);});
  it("admits the same canonical Free lane in production",async()=>{vi.stubEnv("NODE_ENV","production");expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"metered",fundingScope:"free_generation"});expect(m.read).toHaveBeenCalledTimes(1);});
  it("refuses missing authenticated identity",async()=>{expect(await admitV1FreeWebsitePlanning({...access,userId:null})).toMatchObject({kind:"denied",status:403});expect(m.read).not.toHaveBeenCalled();});
  it("does not synthesize Free funding for an existing paid feature grant",async()=>{expect(await admitV1FreeWebsitePlanning({...access,entitlements:["build_ai_generate"]})).toMatchObject({kind:"denied",status:403});expect(m.read).not.toHaveBeenCalled();});
  it("uses the canonical ledger as database and eligibility authority",async()=>{expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"metered"});expect(m.read).toHaveBeenCalledWith(expect.objectContaining({userId:"free-pilot"}));});
  it("refuses conflicting funding",async()=>{m.read.mockRejectedValue(Object.assign(Error(),{code:"V1_FREE_FUNDING_CONFLICT"}));expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"denied",status:403});expect(m.ready).not.toHaveBeenCalled();});
  it("fails closed on ledger outage",async()=>{m.read.mockRejectedValue(Error());expect(await admitV1FreeWebsitePlanning(access)).toMatchObject({kind:"denied",status:503});expect(m.ready).not.toHaveBeenCalled();});
});

describe("shared Free project text admission",()=>{
  it.each([["plan","website"],["edit","ai_edit"]] as const)("checks only the %s permission",async(operation,feature)=>{
    m.configured.mockImplementation((input:{feature:string})=>input.feature===feature);
    expect(await admitV1FreeTextOperation(access,operation)).toEqual({kind:"metered",fundingScope:"free_generation"});
    expect(m.configured).toHaveBeenCalledTimes(1);
    expect(m.configured).toHaveBeenCalledWith(expect.objectContaining({plan:"free",feature}));
  });
  it.each(["plan","edit"] as const)("blocks %s when approvals are missing",async(operation)=>{
    m.ready.mockImplementation(()=>{throw Error("unreviewed");});
    expect(await admitV1FreeTextOperation(access,operation)).toMatchObject({kind:"denied",status:503});
  });
  it("permits separately authorized source application at zero available credits without price approval",async()=>{
    m.read.mockResolvedValue({kind:"active",availableUnits:"0"});
    m.ready.mockImplementation(()=>{throw Error("unreviewed");});
    expect(await authorizeV1FreeTextOperation(access,"edit")).toEqual({kind:"authorized"});
    expect(m.ready).not.toHaveBeenCalled();
  });
  it("refuses application after the edit permission is disabled",async()=>{
    m.configured.mockReturnValue(false);
    expect(await authorizeV1FreeTextOperation(access,"edit")).toMatchObject({kind:"denied",status:403});
  });
});


it("never treats retired conversation operation names as metered generation",async()=>{
  for(const operation of ["answer","intent"] as const){
    expect(await admitV1FreeTextOperation(access,operation as never)).toMatchObject({kind:"denied"});
  }
  expect(m.ready).not.toHaveBeenCalled();
});
