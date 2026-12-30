vi.mock("@zoeskoul/platform-server/payment/admission",()=>({withAuthority:async (_d:string,_s:string,work:Function)=>work("delegate")}));
vi.mock("@zoeskoul/platform-server/payment",()=>({sendPayment:async (_caller:string,_path:string,req:Request)=>{
  const {activate}=await import("../../../../payment/canonical/zoebuild/operations/freeAccount");
  return Response.json(await activate((await req.json()).userId));
}}));
import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({access:vi.fn(),loginAccess:vi.fn(),read:vi.fn(),fund:vi.fn(),retire:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@/lib/build/buildAccessSnapshot",()=>({loadBuildAccessSnapshot:m.loginAccess}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({readBuilderFreeMonth:m.read,fundBuilderFreeMonth:m.fund,reconcileEndedBuilderFunding:m.retire}));
import {loadOrActivateV1FreeAccount,activateV1FreeAccountForVerifiedLogin} from "./v1FreeChatPresentation";
beforeEach(()=>{vi.resetAllMocks();m.access.mockResolvedValue({userId:"free",entitlements:[]});m.read.mockResolvedValue({kind:"active",availableUnits:"49995",monthlyUnits:"50000",storageBytes:"1073741824",expiresAt:"2027-01-01T00:00:00.000Z"});});
const eligible={kind:"eligible",availableUnits:null,monthlyUnits:"50000",storageBytes:"1073741824",expiresAt:"2027-01-01T00:00:00.000Z"};
const active={...eligible,kind:"active",availableUnits:"50000"};
describe("Free dashboard presentation and automatic activation",()=>{
 it("uses the same monthly funding at verified login, before the browser has its cookie",async()=>{
  m.loginAccess.mockResolvedValue({userId:"free",entitlements:[]});
  m.read.mockResolvedValueOnce(eligible).mockResolvedValueOnce(active);
  expect(await activateV1FreeAccountForVerifiedLogin("free")).toEqual(active);
  expect(m.loginAccess).toHaveBeenCalledWith("free");expect(m.access).not.toHaveBeenCalled();expect(m.fund).toHaveBeenCalledTimes(1);
  expect(await activateV1FreeAccountForVerifiedLogin("free")).toMatchObject({kind:"active"});expect(m.fund).toHaveBeenCalledTimes(1);
 });
 it("does not fund a missing, different, or paid login owner",async()=>{
  expect(await activateV1FreeAccountForVerifiedLogin("")).toBeNull();
  m.loginAccess.mockResolvedValue({userId:"other",entitlements:[]});expect(await activateV1FreeAccountForVerifiedLogin("free")).toBeNull();
  m.loginAccess.mockResolvedValue({userId:"free",entitlements:["build_ai_generate"]});expect(await activateV1FreeAccountForVerifiedLogin("free")).toBeNull();
  expect(m.read).not.toHaveBeenCalled();expect(m.fund).not.toHaveBeenCalled();
 });
 it("allocates through the shared ledger on authenticated first entry and rereads the grant",async()=>{
  m.read.mockResolvedValueOnce(eligible).mockResolvedValueOnce(active);
  expect(await loadOrActivateV1FreeAccount("free")).toEqual(active);
  expect(m.fund).toHaveBeenCalledTimes(1);
  expect(m.fund).toHaveBeenCalledWith(m.read.mock.calls[0][0]);
  expect(m.read.mock.calls[1][0]).toBe(m.read.mock.calls[0][0]);
 });
 it("fails closed if checkout starts before funding",async()=>{
  m.read.mockResolvedValueOnce(eligible);
  m.fund.mockRejectedValue(Object.assign(Error("blocked"),{code:"V1_FREE_ELIGIBILITY_REQUIRED"}));
  expect(await loadOrActivateV1FreeAccount("free")).toBeNull();
  expect(m.read).toHaveBeenCalledTimes(1);
 });
 it("retries canonical terminal retirement before presenting Free",async()=>{
  m.read.mockRejectedValueOnce(Object.assign(Error("blocked"),{code:"V1_FREE_FUNDING_CONFLICT"})).mockResolvedValueOnce(eligible).mockResolvedValueOnce(active);
  expect(await loadOrActivateV1FreeAccount("free")).toEqual(active);
  expect(m.retire).toHaveBeenCalledExactlyOnceWith(m.read.mock.calls[0][0]);
  expect(m.fund).toHaveBeenCalledTimes(1);
 });
 it("does not present a grant without an active canonical readback",async()=>{
  m.read.mockResolvedValue(eligible);
  await expect(loadOrActivateV1FreeAccount("free")).rejects.toThrow("V1_FREE_ACTIVATION_UNCONFIRMED");
 });
 it("does not fund if the session authority is unavailable",async()=>{
  m.access.mockRejectedValue(Error("BUILDER_SESSION_AUTHORITY_UNAVAILABLE"));
  await expect(loadOrActivateV1FreeAccount("free")).rejects.toThrow("BUILDER_SESSION_AUTHORITY_UNAVAILABLE");
  expect(m.fund).not.toHaveBeenCalled();
 });
 it("uses the canonical ledger only after authoritative identity",async()=>{expect(await loadOrActivateV1FreeAccount("free")).toMatchObject({kind:"active",availableUnits:"49995"});expect(m.access).toHaveBeenCalledWith(undefined,{requireAuthority:true});expect(m.read).toHaveBeenCalledWith(expect.objectContaining({userId:"free"}));expect(m.fund).not.toHaveBeenCalled();});
 it("does not check Free for a different authenticated account",async()=>{expect(await loadOrActivateV1FreeAccount("paid")).toBeNull();expect(m.access).toHaveBeenCalledWith(undefined,{requireAuthority:true});expect(m.read).not.toHaveBeenCalled();expect(m.fund).not.toHaveBeenCalled();});
 it("rejects a changed session or paid access",async()=>{m.access.mockResolvedValue({userId:"other",entitlements:[]});expect(await loadOrActivateV1FreeAccount("free")).toBeNull();m.access.mockResolvedValue({userId:"free",entitlements:["build_ai_generate"]});expect(await loadOrActivateV1FreeAccount("free")).toBeNull();expect(m.read).not.toHaveBeenCalled();expect(m.fund).not.toHaveBeenCalled();});
 it("does not depend on local database identity flags",async()=>{vi.stubEnv("NODE_ENV","production");expect(await loadOrActivateV1FreeAccount("free")).toMatchObject({kind:"active"});expect(m.read).toHaveBeenCalledTimes(1);});
 it("does not infer Free from blocked admission or unavailable reads",async()=>{m.read.mockRejectedValue(Object.assign(Error("blocked"),{code:"V1_FREE_ELIGIBILITY_REQUIRED"}));expect(await loadOrActivateV1FreeAccount("free")).toBeNull();m.read.mockRejectedValue(Error("database unavailable"));await expect(loadOrActivateV1FreeAccount("free")).rejects.toThrow("database unavailable");});
});
