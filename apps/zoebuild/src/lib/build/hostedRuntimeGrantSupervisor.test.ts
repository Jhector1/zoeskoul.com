import {afterEach,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
const m=vi.hoisted(()=>({scopes:vi.fn(),runtime:vi.fn(),routes:vi.fn(),runtimeAck:vi.fn(),routeAck:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./hostedProductionRuntimeGrant",()=>({readHostedRuntimeGrantScopes:m.scopes,projectHostedProductionRuntimeGrant:m.runtime}));
vi.mock("./hostedProductionRouteGrant",()=>({projectHostedProductionRouteGrants:m.routes}));
vi.mock("./privatePublishControl",()=>({invokeHostedRuntimeGrant:m.runtimeAck,invokeHostedRouteGrant:m.routeAck}));
import {startHostedRuntimeGrantSupervisor} from "./hostedRuntimeGrantSupervisor";
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();});
it("keeps route and database grant refresh independent and observes only completed acknowledgements",async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
 const db={} as PrismaClient;let release!:()=>void;
 m.scopes.mockResolvedValue([{projectId:"p"}]);m.runtime.mockResolvedValue({operationId:"r"});m.runtimeAck.mockImplementation(()=>new Promise<void>(r=>release=r));
 m.routes.mockResolvedValue([{operationId:"route"}]);m.routeAck.mockResolvedValue(undefined);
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
 }finally{release?.();await supervisor.stop();}
 expect(supervisor.observation().stopped).toBe(true);
 const calls=m.routeAck.mock.calls.length;await vi.advanceTimersByTimeAsync(20000);expect(m.routeAck).toHaveBeenCalledTimes(calls);
});
