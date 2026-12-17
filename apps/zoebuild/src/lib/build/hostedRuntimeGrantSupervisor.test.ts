import {afterEach,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const m=vi.hoisted(()=>({scopes:vi.fn(),runtime:vi.fn(),routes:vi.fn(),runtimeAck:vi.fn(),routeAck:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./hostedProductionRuntimeGrant",()=>({readHostedRuntimeGrantScopes:m.scopes,projectHostedProductionRuntimeGrant:m.runtime}));
vi.mock("./hostedProductionRouteGrant",()=>({projectHostedProductionRouteGrants:m.routes}));
vi.mock("./privatePublishControl",()=>({invokeHostedRuntimeGrant:m.runtimeAck,invokeHostedRouteGrant:m.routeAck}));
import {startHostedRuntimeGrantSupervisor} from "./hostedRuntimeGrantSupervisor";
const routeFixture={projectId:"project-route",operationId:"route",deploymentId:"deployment-route",fence:"2",sourceVersion:4,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64),activatedAt:"2026-12-15T12:00:00.000000+00:00",hostname:"route.sites.zoebuild.test",databaseRequired:false,customHostnames:[] as string[]};
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
it("keeps route and database grant refresh independent and observes only completed acknowledgements",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 const db={} as PrismaClient;let release!:()=>void;
 m.scopes.mockResolvedValue([{projectId:"p"}]);m.runtime.mockResolvedValue({operationId:"r",expiresAtMs:Date.now()+10000});m.runtimeAck.mockImplementation(()=>new Promise<void>(r=>release=r));
 m.routes.mockImplementation(async (_db,_env,selected)=>{selected(1);return [{...routeFixture,expiresAtMs:Date.now()+10000}];});m.routeAck.mockResolvedValue(undefined);
 const supervisor=startHostedRuntimeGrantSupervisor(db);
 try{
  await vi.advanceTimersByTimeAsync(1);
  expect(supervisor.observation().database.lastSuccess).toBe(0);
  expect(supervisor.observation().routes.lastSuccess).toBeGreaterThan(0);
  expect(m.runtimeAck).toHaveBeenCalledTimes(1);expect(m.routeAck).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(m.runtimeAck).toHaveBeenCalledTimes(1);expect(m.routeAck).toHaveBeenCalledTimes(2);
  release();await vi.advanceTimersByTimeAsync(1);
  expect(supervisor.observation().database.lastSuccess).toBeGreaterThan(0);
  expect(supervisor.observation().database.lastCycle).toEqual({selected:1,projected:1,acknowledged:1,minimumExpiryMs:Date.parse("2026-12-15T12:00:10Z")});
  expect(supervisor.observation().routes.lastCycle).toMatchObject({selected:1,projected:1,acknowledged:1,routeCoverageSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
 }finally{release?.();await supervisor.stop();}
 expect(supervisor.observation().stopped).toBe(true);
 const calls=m.routeAck.mock.calls.length;await vi.advanceTimersByTimeAsync(20000);expect(m.routeAck).toHaveBeenCalledTimes(calls);
});

it("distinguishes partial or empty cycles from acknowledged coverage and retains failure evidence",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 m.scopes.mockResolvedValue([{projectId:"p"},{projectId:"denied"}]);
 m.runtime.mockImplementation(async (_db,scope)=>scope.projectId==="p"?{operationId:"r",expiresAtMs:Date.now()+10000}:null);
 m.runtimeAck.mockResolvedValue(undefined);
 m.routes.mockImplementation(async (_db,_env,selected)=>{selected(2);return [{...routeFixture,expiresAtMs:Date.now()+10000}];});
 m.routeAck.mockResolvedValue(undefined);
 const supervisor=startHostedRuntimeGrantSupervisor({} as PrismaClient);
 try{
  await vi.advanceTimersByTimeAsync(1);
  expect(supervisor.observation().database.lastCycle).toMatchObject({selected:2,projected:1,acknowledged:1});
  const cycle=supervisor.observation().routes.lastCycle;
  expect(cycle).toMatchObject({selected:2,projected:1,acknowledged:1});
  m.routeAck.mockRejectedValueOnce(Error("denied"));m.scopes.mockResolvedValue([]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(supervisor.observation().database.lastCycle).toEqual({selected:0,projected:0,acknowledged:0,minimumExpiryMs:null});
  expect(supervisor.observation().routes.lastCycle).toBe(cycle);
  expect(supervisor.observation().routes.lastFailure).toBeGreaterThan(supervisor.observation().routes.lastSuccess);
 }finally{await supervisor.stop();}
});

it("binds a renewal acknowledgement to the exact custom hostname pair and redirect",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 m.scopes.mockResolvedValue([]);m.routeAck.mockResolvedValue(undefined);
 let redirect="www.example.net";
 m.routes.mockImplementation(async (_db,_env,selected)=>{selected(1);return [{...routeFixture,customHostnames:["example.net","www.example.net"],redirectCustomHostname:redirect,expiresAtMs:Date.now()+10000}];});
 const supervisor=startHostedRuntimeGrantSupervisor({} as PrismaClient);
 try{
  await vi.advanceTimersByTimeAsync(1);
  const first=supervisor.observation().routes.lastCycle?.routeCoverageSha256;
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  redirect="example.net";await vi.advanceTimersByTimeAsync(2000);
  expect(supervisor.observation().routes.lastCycle?.routeCoverageSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(supervisor.observation().routes.lastCycle?.routeCoverageSha256).not.toBe(first);
 }finally{await supervisor.stop();}
});
