import {afterEach,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const m=vi.hoisted(()=>({scopes:vi.fn(),runtime:vi.fn(),routes:vi.fn(),runtimeAck:vi.fn(),routeAck:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("../../../../zoehosting/src/renewal/hostedProductionRuntimeGrant",()=>({readHostedRuntimeGrantScopes:m.scopes,projectHostedProductionRuntimeGrant:m.runtime}));
vi.mock("../../../../zoehosting/src/renewal/hostedProductionRouteGrant",()=>({projectHostedProductionRouteGrants:m.routes}));
vi.mock("../../../../zoehosting/src/runtime/privatePublishControl",()=>({invokeHostedRuntimeGrant:m.runtimeAck,invokeHostedRouteGrant:m.routeAck}));
import {hostedDatabaseCoverage} from "./hostedRenewalCoverage";
import type {HostedProductionRuntimeGrant} from "./hostedProductionRuntimeGrant";
import {startHostedRuntimeGrantSupervisor} from "./hostedRuntimeGrantSupervisor";
const routeFixture={projectId:"project-route",operationId:"route",deploymentId:"deployment-route",fence:"2",sourceVersion:4,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64),activatedAt:"2026-12-15T12:00:00.000000+00:00",hostname:"route.sites.zoebuild.test",databaseRequired:false,customHostnames:[] as string[]};
const dbFixture:HostedProductionRuntimeGrant={projectId:"project-db",ownerId:"owner-db",hostname:"db.sites.zoebuild.test",operationId:"operation-db",sourceOperationId:"source-db",fence:"2",deploymentId:"deployment-db",sourceVersion:4,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64),snapshotSha256:"c".repeat(64),phase:"committed",activationToken:"2026-12-15T12:00:00.000000+00:00",resourceId:"resource-db",allocationId:"d".repeat(32),database:"zb_"+"e".repeat(40),clusterSystemId:"1234",issuedAtMs:0,expiresAtMs:10000};
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
it("keeps route and database grant refresh independent and observes only completed acknowledgements",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 const db={} as PrismaClient;let release!:()=>void;
 m.scopes.mockResolvedValue([{projectId:"p"}]);m.runtime.mockResolvedValue({...dbFixture,expiresAtMs:Date.now()+10000});m.runtimeAck.mockImplementation(()=>new Promise<void>(r=>release=r));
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
  expect(supervisor.observation().database.lastCycle).toEqual({selected:1,projected:1,acknowledged:1,minimumExpiryMs:Date.parse("2026-12-15T12:00:10Z"),databaseCoverageSha256:hostedDatabaseCoverage([dbFixture])});
  expect(supervisor.observation().routes.lastCycle).toMatchObject({selected:1,projected:1,acknowledged:1,routeCoverageSha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
 }finally{release?.();await supervisor.stop();}
 expect(supervisor.observation().stopped).toBe(true);
 const calls=m.routeAck.mock.calls.length;await vi.advanceTimersByTimeAsync(20000);expect(m.routeAck).toHaveBeenCalledTimes(calls);
});

it("distinguishes partial or empty cycles from acknowledged coverage and retains failure evidence",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 m.scopes.mockResolvedValue([{projectId:"p"},{projectId:"denied"}]);
 m.runtime.mockImplementation(async (_db,scope)=>scope.projectId==="p"?{...dbFixture,expiresAtMs:Date.now()+10000}:null);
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
  expect(supervisor.observation().database.lastCycle).toEqual({selected:0,projected:0,acknowledged:0,minimumExpiryMs:null,databaseCoverageSha256:hostedDatabaseCoverage([])});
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

it("binds committed DB acknowledgements to allocations and refuses pending coverage",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 m.scopes.mockResolvedValue([{projectId:"project-db"}]);m.runtimeAck.mockResolvedValue(undefined);
 let grant=dbFixture;m.runtime.mockImplementation(async()=>({...grant,expiresAtMs:Date.now()+10000}));
 m.routes.mockImplementation(async (_db,_env,selected)=>{selected(0);return [];});
 const supervisor=startHostedRuntimeGrantSupervisor({} as PrismaClient);
 try{
  await vi.advanceTimersByTimeAsync(1);
  const first=supervisor.observation().database.lastCycle?.databaseCoverageSha256;
  expect(first).toBe(hostedDatabaseCoverage([dbFixture]));
  grant={...grant,allocationId:"f".repeat(32)};await vi.advanceTimersByTimeAsync(2000);
  expect(supervisor.observation().database.lastCycle?.databaseCoverageSha256).not.toBe(first);
  grant={...grant,phase:"pending",activationToken:null};await vi.advanceTimersByTimeAsync(2000);
  expect(supervisor.observation().database.lastCycle?.databaseCoverageSha256).toBeNull();
  m.runtimeAck.mockRejectedValueOnce(Error("denied"));const old=supervisor.observation().database.lastCycle;await vi.advanceTimersByTimeAsync(2000);
  expect(supervisor.observation().database.lastCycle).toBe(old);
  expect(supervisor.observation().database.lastFailure).toBeGreaterThan(supervisor.observation().database.lastSuccess);
 }finally{await supervisor.stop();}
});


it("renews after slow cycles without another full idle interval or overlapping dispatch",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 m.scopes.mockResolvedValue([{projectId:"project-db"}]);
 m.runtime.mockImplementation(async()=>({...dbFixture,expiresAtMs:Date.now()+10000}));
 m.runtimeAck.mockImplementation(()=>new Promise<void>(resolve=>setTimeout(resolve,5500)));
 m.routes.mockImplementation(async (_db,_env,selected)=>{selected(0);return [];});
 const supervisor=startHostedRuntimeGrantSupervisor({} as PrismaClient);
 try{
  await vi.advanceTimersByTimeAsync(5500);
  expect(m.runtimeAck).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(249);expect(m.runtimeAck).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);expect(m.runtimeAck).toHaveBeenCalledTimes(2);
 }finally{const stop=supervisor.stop();await vi.advanceTimersByTimeAsync(5500);await stop;}
});
