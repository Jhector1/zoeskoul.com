import {beforeEach, describe, expect, it, vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const h=vi.hoisted(()=>({save:vi.fn(),prior:vi.fn(),lock:vi.fn(),project:vi.fn(),run:vi.fn(),readRun:vi.fn(),message:vi.fn(),readMessage:vi.fn(),transaction:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({CodeProjectScopeKind:{personal:"personal"},CodeProjectVisibility:{private:"private"},Prisma:{}}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/platform-server/projects/saveCodeProject",()=>({createZoeBuildUncommittedCodeProjectInTransaction:h.save}));
vi.mock("../commerce/nativeCommerceProvider",()=>({COMMERCE_PROVIDER_ENVIRONMENTS:[],ZOESTORE_COMMERCE_PROVIDER:"internal",zoeStoreCommerceProviderRoutes:vi.fn()}));
import {createInitialBuildGeneration, InitialBuildGenerationConflict} from "./createBuildProject";
import {initialGenerationIdentity} from "./initialBuildGenerationAuthority";
import {parseInitialBuildGeneration} from "./initialBuildGenerationContract";
const operationId="12345678-1234-4234-8234-123456789abc", prompt="Build a bookstore";
const request={operationId,prompt};
const tx={$queryRaw:h.lock,codeProject:{findFirst:h.prior},buildProject:{create:h.project},buildRun:{create:h.run,findFirst:h.readRun},zoeBuildChatMessage:{create:h.message,findUnique:h.readMessage}};
const client={$transaction:h.transaction} as unknown as PrismaClient;
const launch=(override:unknown=request,owner="owner")=>createInitialBuildGeneration({access:{userId:owner,entitlements:[]},request:override,client,createdAt:1});
beforeEach(()=>{vi.resetAllMocks();h.transaction.mockImplementation(async fn=>fn(tx));h.lock.mockResolvedValue([{locked:1}]);h.prior.mockResolvedValue(null);h.save.mockResolvedValue({project:{id:"source"},version:0,changed:true});h.project.mockResolvedValue({id:"project"});h.run.mockResolvedValue({id:"run"});h.message.mockResolvedValue({id:"turn"});});
describe("GEN13A durable initial generation foundation",()=>{
  it("normalizes only a valid user prompt and operation ID",()=>{
    expect(parseInitialBuildGeneration({operationId:operationId.toUpperCase(),prompt:"  hi  "})).toEqual({operationId,prompt:"hi"});
    for(const input of [null,[],{operationId,prompt:"  "},{operationId:"bad",prompt},{operationId,prompt:"x".repeat(8001)},{operationId,prompt:"a\u0000b"},{...request,ownerId:"forged"},{...request,files:[]}]) expect(parseInitialBuildGeneration(input)).toBeNull();
  });
  it("commits source, user turn and queued launch in the same transaction",async()=>{
    expect(await launch()).toEqual({codeProjectId:"source",buildProjectId:"project",initialSourceVersion:0,operationId});
    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.save).toHaveBeenCalledWith(tx,expect.objectContaining({ownerId:"owner",creationRequestKey:`zb:initial:v1:${operationId}`}));
    expect(h.message).toHaveBeenCalledWith({data:{buildProjectId:"project",savedVersion:0,clientTurnId:operationId,role:"user",text:prompt}});
    expect(h.run).toHaveBeenCalledWith({data:expect.objectContaining({buildProjectId:"project",operation:"generate",status:"queued",provider:"zoebuild-initial-generation-v1",meta:expect.objectContaining({userId:"owner",operationId,sourceVersion:0,promptSha256:expect.stringMatching(/^[a-f0-9]{64}$/)})})});
    expect(h.lock.mock.invocationCallOrder[0]).toBeLessThan(h.prior.mock.invocationCallOrder[0]!);
  });
  it("replays exact retained creation without another project, turn or run",async()=>{
    h.prior.mockResolvedValue({id:"source",archivedAt:null,buildProject:{id:"project",status:"draft",stackId:"tanstack-start-v1"}});h.readRun.mockResolvedValue({id:"run",meta:initialGenerationIdentity("owner",request).meta});h.readMessage.mockResolvedValue({role:"user",text:prompt,savedVersion:0});
    expect(await launch()).toEqual({codeProjectId:"source",buildProjectId:"project",initialSourceVersion:0,operationId});
    expect(h.save).not.toHaveBeenCalled();expect(h.project).not.toHaveBeenCalled();expect(h.message).not.toHaveBeenCalled();expect(h.run).not.toHaveBeenCalled();
    expect(h.prior).toHaveBeenCalledWith(expect.objectContaining({where:{ownerId:"owner",creationRequestKey:`zb:initial:v1:${operationId}`}}));
  });
  it("refuses missing journal, changed prompt, foreign product and archived project",async()=>{
    const valid={id:"source",archivedAt:null,buildProject:{id:"project",status:"draft",stackId:"tanstack-start-v1"}};
    h.prior.mockResolvedValue(valid);h.readRun.mockResolvedValue(null);h.readMessage.mockResolvedValue({role:"user",text:prompt,savedVersion:0});await expect(launch()).rejects.toBeInstanceOf(InitialBuildGenerationConflict);
    h.readRun.mockResolvedValue({id:"run",meta:initialGenerationIdentity("owner",request).meta});await expect(launch({...request,prompt:"different"})).rejects.toBeInstanceOf(InitialBuildGenerationConflict);
    h.prior.mockResolvedValue({...valid,buildProject:null});await expect(launch()).rejects.toBeInstanceOf(InitialBuildGenerationConflict);
    h.prior.mockResolvedValue({...valid,archivedAt:new Date()});await expect(launch()).rejects.toBeInstanceOf(InitialBuildGenerationConflict);
    expect(h.save).not.toHaveBeenCalled();expect(h.run).not.toHaveBeenCalled();
  });
  it("binds run identity to the owner and rejects malformed or unauthenticated requests before persistence",async()=>{
    await launch();const a=h.run.mock.calls[0]![0].data.id;
    await launch(request,"another-owner");expect(h.run.mock.calls[1]![0].data.id).not.toBe(a);
    h.transaction.mockClear();await expect(launch(request,"")).rejects.toThrow();await expect(launch({operationId,prompt:""})).rejects.toThrow("BUILD_INITIAL_GENERATION_INVALID");expect(h.transaction).not.toHaveBeenCalled();
  });
  it("does not accept a manual specification instead of a retained instruction",async()=>{
    await expect(launch({specification:{name:"Manual"}})).rejects.toThrow("BUILD_INITIAL_GENERATION_INVALID");
    expect(h.transaction).not.toHaveBeenCalled();expect(h.save).not.toHaveBeenCalled();
  });
  it("propagates journal failure through the creation transaction without a success receipt",async()=>{
    h.run.mockRejectedValue(Error("journal unavailable"));await expect(launch()).rejects.toThrow("journal unavailable");expect(h.transaction).toHaveBeenCalledTimes(1);
  });
});
