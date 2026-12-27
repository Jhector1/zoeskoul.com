vi.mock("@zoeskoul/db",()=>({getPrismaClient:()=>{throw Error("unavailable")}}));
import {beforeEach,describe,it,expect,vi} from "vitest";
const m=vi.hoisted(()=>({text:vi.fn(),chat:vi.fn(),access:vi.fn(),balance:vi.fn(),activity:vi.fn(),wallet:vi.fn(),localText:vi.fn(),free:vi.fn(),admit:vi.fn()}));
vi.mock("@/lib/build/zoeProductionBillingGate",()=>({resolveProductionTextOperation:m.text,conversationRoute:m.chat}));
vi.mock("@/lib/billing/v1FreeWebsitePlanningAdmission",()=>({admitV1FreeTextOperation:m.admit}));
vi.mock("@/lib/billing/v1LocalTextStatus",()=>({readLocalTextStatus:m.localText}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({getAiCreditBalance:m.balance,readBuilderFreeMonth:m.free}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{
  aiCreditLedgerEntry:{findMany:m.activity},aiCreditWallet:{findUnique:m.wallet},
}}));
import {GET} from "./route";
const request=()=>new Request("https://zoebuild.test/api/billing/credits");
beforeEach(()=>{
  vi.clearAllMocks();delete process.env.ZOEBUILD_AI_CREDITS_ENFORCEMENT;
  m.access.mockResolvedValue({userId:"self",entitlements:[]});
  m.balance.mockResolvedValue({subscriptionAvailableUnits:"1500",purchasedAvailableUnits:"200",reservedUnits:"50"});
  m.activity.mockResolvedValue([{kind:"consume",availableDelta:0n,reservedDelta:-30n,consumedDelta:30n,createdAt:new Date("2026-10-22T12:00:00Z")}]);
  m.wallet.mockResolvedValue({riskFrozenAt:null});
  m.localText.mockResolvedValue(null);
  m.free.mockRejectedValue(Object.assign(new Error("ineligible"),{code:"V1_FREE_ELIGIBILITY_REQUIRED"}));
  m.admit.mockResolvedValue({kind:"denied"});
  m.text.mockImplementation(()=>{throw Error("unapproved")});
  m.chat.mockReset();
});
describe("user credit ledger read only",()=>{
  it("rejects unauthenticated access before any wallet query",async()=>{
    m.access.mockResolvedValue({userId:null,entitlements:[]});expect((await GET(request())).status).toBe(401);
    expect(m.balance).not.toHaveBeenCalled();expect(m.activity).not.toHaveBeenCalled();
  });
  it("scopes every query to the authenticated user",async()=>{
    const response=await GET(request());expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(m.balance).toHaveBeenCalledWith(expect.objectContaining({userId:"self"}));
    expect(m.activity).toHaveBeenCalledWith(expect.objectContaining({where:{userId:"self",kind:"consume",consumedDelta:{gt:0n}},take:12}));
    expect(m.wallet).toHaveBeenCalledWith(expect.objectContaining({where:{userId:"self"}}));
  });
  it("returns exact ledger units as strings without inventing top-up prices",async()=>{
    const body=await (await GET(request())).json();
    expect(body).toMatchObject({unit:"ledger_unit",creditDomain:"zoebuild_ai_units",subscriptionAvailableUnits:"1500",
      purchasedAvailableUnits:"200",reservedUnits:"50",creditTopUpsAvailable:false,meteringStatus:"required"});
    expect(body.activity[0]).toMatchObject({availableDeltaUnits:"0",reservedDeltaUnits:"-30",consumedDeltaUnits:"30"});
    expect(JSON.stringify(body)).not.toContain("self");
  });
  it("reports canonical separate editing and generation grants, never a paid status",async()=>{
    const initial=await (await GET(request())).json();
    expect(initial.aiAccess).toEqual({canGenerateWithAi:false,canEditWithAi:false});
    expect(initial.billingReviews).toEqual({modelProfilesRegistered:false,operationalApprovalsRegistered:false});
    m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_edit"]});
    const editOnly=await (await GET(request())).json();
    expect(editOnly.aiAccess).toEqual({canGenerateWithAi:false,canEditWithAi:true});
    m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_generate"]});
    const generateOnly=await (await GET(request())).json();
    expect(generateOnly.aiAccess).toEqual({canGenerateWithAi:true,canEditWithAi:false});
  });
  it("reports canonical metering independently from an existing grant",async()=>{
    m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_generate","build_ai_edit"]});
    process.env.ZOEBUILD_AI_CREDITS_ENFORCEMENT="required";
    const body=await (await GET(request())).json();
    expect(body.aiAccess).toEqual({canGenerateWithAi:true,canEditWithAi:true});
    expect(body.meteringStatus).toBe("required");
    expect(body.billingReviews.operationalApprovalsRegistered).toBe(false);
    expect(body.creditTopUpsAvailable).toBe(false);
  });
  it("reports canonical metering without a rollout flag",async()=>{
    process.env.ZOEBUILD_AI_CREDITS_ENFORCEMENT="required";
    expect((await (await GET(request())).json()).meteringStatus).toBe("required");
  });
  it("reports local text separately without granting canonical permissions or production approvals",async()=>{
    m.localText.mockResolvedValue({state:"ready",funding:"free",freeAvailableUnits:"49995",chat:true,website:true,edit:false});
    process.env.ZOEBUILD_AI_CREDITS_ENFORCEMENT="required";
    const body=await (await GET(request())).json();
    expect(body.localTextAcceptance).toEqual({state:"ready",funding:"free",freeAvailableUnits:"49995",chat:true,website:true,edit:false});
    expect(body.aiAccess).toEqual({canGenerateWithAi:false,canEditWithAi:false});
    expect(body.billingReviews.operationalApprovalsRegistered).toBe(false);
    expect(body.meteringStatus).toBe("required");
    expect(m.localText).toHaveBeenCalledWith({userId:"self",entitlements:[]});
  });
  it("reports the real Free allowance independently of paid grants and without funding or dispatch",async()=>{
    m.free.mockResolvedValue({kind:"active",availableUnits:"49995",monthlyUnits:"50000",storageBytes:"1073741824",expiresAt:"2027-01-01T00:00:00Z"});
    m.balance.mockResolvedValue({subscriptionAvailableUnits:"0",purchasedAvailableUnits:"0",reservedUnits:"0"});
    m.admit.mockImplementation(async(_access,operation)=>({kind:operation==="plan"?"metered":"denied"}));
    const body=await (await GET(request())).json();
    expect(body.freeAccount.availableUnits).toBe("49995");
    expect(body.freeTextAccess).toEqual({chat:true,website:true,edit:false});
    expect(body.aiAccess).toEqual({canGenerateWithAi:false,canEditWithAi:false});
    expect(m.free).toHaveBeenCalledWith(expect.objectContaining({userId:"self"}));
  });
  it("does not infer Free eligibility from a paid account or report provider access on a pending grant",async()=>{
    m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_edit"]});
    expect((await (await GET(request())).json()).freeAccount).toBeUndefined();
    expect(m.free).not.toHaveBeenCalled();
    m.access.mockResolvedValue({userId:"self",entitlements:[]});
    m.free.mockResolvedValue({kind:"eligible",availableUnits:null});
    expect((await (await GET(request())).json()).freeTextAccess).toEqual({chat:true,website:false,edit:false});
    expect(m.admit).not.toHaveBeenCalled();
  });
  it("reports chat-only Free access without inventing editing or planning permissions",async()=>{
    m.free.mockResolvedValue({kind:"active",availableUnits:"49995"});
    m.admit.mockResolvedValue({kind:"denied"});
    const body=await (await GET(request())).json();
    expect(body.freeTextAccess).toEqual({chat:true,website:false,edit:false});
    expect(body.aiAccess).toEqual({canGenerateWithAi:false,canEditWithAi:false});
  });
  it("reports wallet freeze but does not expose personal identifiers",async()=>{
    m.wallet.mockResolvedValue({riskFrozenAt:new Date()});
    expect((await (await GET(request())).json()).walletFrozen).toBe(true);
  });
  it("fails closed on ledger errors",async()=>{
    m.balance.mockRejectedValue(new Error("DB unavailable"));
    const response=await GET(request());expect(response.status).toBe(503);
    expect((await response.json()).subscriptionAvailableUnits).toBeUndefined();
  });
});

it("reports the bounded Free account conflict without claiming an exhausted allowance",async()=>{
 for(const [code,issue] of [["V1_FREE_ELIGIBILITY_REQUIRED","eligibility"],["V1_FREE_FUNDING_CONFLICT","funding"],["V1_FREE_STORAGE_CONFLICT","storage"]]){
  m.free.mockRejectedValue(Object.assign(Error("private detail"),{code}));
  const body=await (await GET(request())).json();
  expect(body.freeAccountIssue).toBe(issue);expect(body.freeAccount).toBeUndefined();expect(JSON.stringify(body)).not.toContain("private detail");
 }
});

it("separates paid entitlements and balances from operation readiness",async()=>{
  m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_generate","build_ai_edit"]});
  m.text.mockImplementation((route:string)=>{if(route!=="paidEdit")throw Error("private diagnostic");return {}});
  m.chat.mockImplementation(()=>{throw Error("private diagnostic")});
  const body=await (await GET(request())).json();
  expect(body.textReadiness).toEqual({chat:false,website:false,edit:true});
  expect(body.aiAccess.canEditWithAi).toBe(true);
  expect(body.subscriptionAvailableUnits).toBe("1500");
  expect(JSON.stringify(body)).not.toContain("private diagnostic");
  expect(m.free).not.toHaveBeenCalled();
});

it("keeps balances available if a configured budget cannot be read",async()=>{
  m.access.mockResolvedValue({userId:"self",entitlements:["build_ai_generate"]});
  m.text.mockReturnValue({dailyTextBudgetUsdNano:"1000"});
  const body=await (await GET(request())).json();
  expect(body.textReadiness).toEqual({chat:true,website:false,edit:false});
  expect(body.subscriptionAvailableUnits).toBe("1500");
  expect(JSON.stringify(body)).not.toContain("dailyTextBudget");
});
