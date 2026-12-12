import {beforeEach,describe,expect,it,vi} from "vitest";
import {generationReservationKey} from "./generationFundingIdentity";
import {requireZoeAiBillingOperationId} from "./aiBillingOperationIdentity";
const m=vi.hoisted(()=>({access:vi.fn(),project:vi.fn(),limit:vi.fn(),reservations:vi.fn(),checkpoint:vi.fn()}));
vi.mock("@zoeskoul/build-application",()=>({BuildAccessError:class extends Error{},getBuildProjectCommand:m.project}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{aiCreditReservation:{findMany:m.reservations},zoeBuildAgentCheckpoint:{findFirst:m.checkpoint}}}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:m.limit}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({})}));
import {GET} from "../../app/api/build/projects/[buildProjectId]/assistant/attempt-status/route";
const userId="owner-a",projectId="project-a",uuid="8d352d31-5185-4b22-b670-f8edc0674e13";
const send=(id=uuid)=>GET(new Request(`http://localhost:3004/api/build/projects/${projectId}/assistant/attempt-status?operationId=${id}`),{params:Promise.resolve({buildProjectId:projectId})});
const key=(purpose:"intent"|"edit"|"answer",step?:number,free=true)=>generationReservationKey(userId,`${requireZoeAiBillingOperationId({purpose,projectId,supplied:uuid})}:${purpose}${step===undefined?"":`:step:${step}`}`,free?"free_generation":undefined);
describe("V1 attempt audit includes canonical funding and agent identities",()=>{
 beforeEach(()=>{vi.resetAllMocks();m.access.mockResolvedValue({userId});m.project.mockResolvedValue({id:projectId});m.limit.mockResolvedValue({ok:true});m.reservations.mockResolvedValue([]);m.checkpoint.mockResolvedValue(null);});
 it("reads all 30 exact owner-scoped keys, not just legacy single-call keys",async()=>{
  expect(await (await send()).json()).toEqual({ok:true,state:"unrecorded",operations:[]});
  const query=m.reservations.mock.calls[0][0];const keys=query.where.idempotencyKey.in;
  expect(query.where.userId).toBe(userId);expect(new Set(keys).size).toBe(30);expect(query.take).toBe(30);
  for(const free of [true,false]){expect(keys).toContain(key("intent",undefined,free));expect(keys).toContain(key("answer",undefined,free));expect(keys).toContain(key("edit",undefined,free));for(let i=0;i<12;i++)expect(keys).toContain(key("edit",i,free));}
 });
 it("reports a held first Free agent step without exposing IDs or result bytes",async()=>{
  m.reservations.mockResolvedValue([{idempotencyKey:key("edit",0),status:"reserved",maximumUnits:910n,settledUnits:0n,providerRequest:{providerResponseId:"private-response",receiptRecordedAt:null},recoverableResult:null,reconciliationCase:{id:"private-case"}}]);
  const result=await (await send()).json();expect(result).toEqual({ok:true,state:"held",operations:[{purpose:"edit",stepIndex:0,funding:"free_generation",status:"reserved",maximumUnits:"910",settledUnits:"0",providerBound:true,providerResponseRecorded:true,pricedReceiptRecorded:false,result:"missing",reconciliationCase:true}]});
  expect(JSON.stringify(result)).not.toContain("private-");
 });
 it("distinguishes terminal receipt and expired journal",async()=>{
  m.reservations.mockResolvedValue([{idempotencyKey:key("edit",0),status:"settled",maximumUnits:910n,settledUnits:72n,providerRequest:{providerResponseId:"r",receiptRecordedAt:new Date(),receiptPricingVersionId:"p",receiptCostUsdNano:"360000",receiptUsageSha256:"digest"},recoverableResult:{expiresAt:new Date(0)},reconciliationCase:null}]);
  expect(await (await send()).json()).toMatchObject({state:"terminal",operations:[{status:"settled",pricedReceiptRecorded:true,result:"expired"}]});
 });
 it("denies unauthenticated, invalid identities, and missing projects before ledger read",async()=>{
  m.access.mockResolvedValueOnce({userId:null});expect((await send()).status).toBe(401);
  expect((await send("invalid")).status).toBe(400);
  m.project.mockResolvedValueOnce(null);expect((await send()).status).toBe(404);expect(m.reservations).not.toHaveBeenCalled();
 });
 it("audits cumulative continuation keys in both funding lanes",async()=>{
  m.checkpoint.mockResolvedValue({nextStep:12});
  m.reservations.mockResolvedValue([{idempotencyKey:key("edit",12,false),status:"reserved",maximumUnits:910n,settledUnits:0n,providerRequest:null,recoverableResult:null,reconciliationCase:null}]);
  expect(await (await send()).json()).toMatchObject({ok:true,state:"held",operations:[{stepIndex:12,funding:"paid"}]});
  expect(m.reservations.mock.calls[0][0].where.idempotencyKey.in).toContain(key("edit",12,true));
 });
 it("never describes a bounded partial audit as terminal",async()=>{
  m.checkpoint.mockResolvedValue({nextStep:200});
  expect(await (await send()).json()).toMatchObject({ok:true,state:"partial",coverage:"partial"});
  expect(m.reservations.mock.calls[0][0].take).toBeLessThanOrEqual(270);
 });
});
