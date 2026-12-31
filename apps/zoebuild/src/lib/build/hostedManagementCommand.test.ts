import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const h=vi.hoisted(()=>({execute:vi.fn(),recover:vi.fn(),retry:vi.fn(),feature:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:h.feature}));
vi.mock("../../../../zoehosting/src/publication/hostedFencedPublication",()=>({executeOwnedFencedPublication:h.execute,recoverOwnedFencedPublication:h.recover,retryOwnedFencedRollback:h.retry}));
vi.mock("../../../../zoehosting/src/authority/hostedProductionPolicy",()=>({productionHostedConfig:()=>({}),productionHostedScope:()=>({})}));
import {advanceHostedManagement,enqueueHostedManagement,hostedManagementBusy} from "./hostedManagementCommand";
import {HOSTED_MANAGEMENT_PROVIDER} from "./hostedManagementCommandProtocol";
const scope={projectId:"project-fixture",ownerId:"owner-fixture"};
const input={...scope,operationId:"operation-fixture",expectedGeneration:3n,action:"unpublish" as const,target:null};
let row:Record<string,any>|null,committed:boolean,publishBusy:boolean;
const client={
 $transaction:async(fn:(tx:unknown)=>Promise<unknown>)=>fn(client),
 buildProject:{findFirst:async()=>({id:scope.projectId,hostedActivation:{generation:3n,deploymentId:"deployment-fixture"}})},
 buildHostedPublicationOperation:{findFirst:async({where}:any)=>committed&&where.completedAt?.not===null?{id:input.operationId}:null},
 buildRun:{
  findFirst:async({where}:any)=>where.provider!==HOSTED_MANAGEMENT_PROVIDER?(publishBusy?{id:"publish-command"}:null):row&&(!where.status||where.status===row.status)?{...row,buildProject:{codeProject:{ownerId:scope.ownerId}}}:null,
  create:async({data}:any)=>row={...data,updatedAt:new Date()},
  updateMany:async({where,data}:any)=>{if(!row||typeof where.status==="string"&&row.status!==where.status)return {count:0};row={...row,...data};return {count:1};}
 }
} as unknown as PrismaClient;
beforeEach(()=>{row=null;committed=false;publishBusy=false;vi.clearAllMocks();vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","");h.feature.mockResolvedValue(null);h.execute.mockImplementation(async()=>{committed=true;return {state:"completed"};});});
afterEach(()=>vi.unstubAllEnvs());
describe("worker-only publication management",()=>{
 it("enqueues on Web without dispatch and confirms only on worker",async()=>{
  expect((await enqueueHostedManagement(client,"unpublish",input)).status).toBe("queued");
  expect(await hostedManagementBusy(client,scope)).toBe(true);
  expect(h.execute).not.toHaveBeenCalled();
  await expect(advanceHostedManagement(client)).rejects.toThrow();
  vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");
  await Promise.all([advanceHostedManagement(client),advanceHostedManagement(client)]);
  expect(h.execute).toHaveBeenCalledTimes(1);
  expect(row?.status).toBe("succeeded");
 });
 it("refuses a competing publish and does not submit a second management command",async()=>{
  publishBusy=true;await expect(enqueueHostedManagement(client,"unpublish",input)).rejects.toThrow();
  publishBusy=false;await enqueueHostedManagement(client,"unpublish",input);
  await expect(enqueueHostedManagement(client,"unpublish",input)).rejects.toThrow("HOSTED_MANAGEMENT_COMMAND_BUSY");
 });
 it("does not automatically redispatch an uncertain operation",async()=>{
  await enqueueHostedManagement(client,"unpublish",input);
  h.execute.mockRejectedValueOnce(Error("transport unavailable"));
  vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");
  await advanceHostedManagement(client);await advanceHostedManagement(client);
  expect(row?.status).toBe("failed");expect(h.execute).toHaveBeenCalledTimes(1);
 });
});
