import { describe, expect, it } from "vitest";
import { projectProductionZoeBuildHealth } from "./productionZoeBuildHealth";
const now = Date.parse("2026-11-29T23:00:00Z");
const envelope=(observedAt=now,runnerAt=now-1000)=>({schema:"zoebuild.runtime-readiness.v1",observedAt,application:{databaseQuery:true,capabilityPolicy:true},runner:{observedAt:runnerAt,deployment:{admissionOpen:true,build:{active:1},previews:{active:2}}}});
const status=(r:ReturnType<typeof projectProductionZoeBuildHealth>,label:string)=>r.checks.find(c=>c.label===label)?.status;
describe("production ZoeBuild health projection",()=>{
 it("keeps missing monitors unknown, not healthy",()=>{
  const r=projectProductionZoeBuildHealth(null,now);expect(r.collection).toBe("unavailable");expect(r.environment).toBe("production");expect(r.checks.every(c=>c.status!=="pass")).toBe(true);expect(r.runtimeChecks).toEqual([]);expect(r).not.toHaveProperty("configuration");
 });
 it("reports independent current measurements without claiming preview readiness",()=>{
  const r=projectProductionZoeBuildHealth({...envelope(),secret:"DO_NOT_LEAK"},now);expect(r.collection).toBe("fresh");expect(r.observedAt).toBe(new Date(now-1000).toISOString());expect(status(r,"Runner")).toBe("partial");expect(status(r,"Native preview")).toBe("partial");expect(status(r,"HMR")).toBe("not-checked");expect(status(r,"Application database")).toBe("partial");expect(status(r,"AI generation")).toBe("partial");expect(JSON.stringify(r)).not.toContain("DO_NOT_LEAK");
 });
 it("never projects stale application or workload evidence",()=>{
  const r=projectProductionZoeBuildHealth(envelope(now-61000,now-61000),now);expect(r.collection).toBe("unavailable");expect(status(r,"Runner")).toBe("unavailable");expect(status(r,"Application database")).toBe("not-checked");expect(status(r,"AI generation")).toBe("not-checked");expect(r.runtimeChecks).toEqual([]);
 });
 it("keeps fresh Runner observations separate from stale application observations",()=>{
  const r=projectProductionZoeBuildHealth(envelope(now-61000),now);expect(r.collection).toBe("fresh");expect(status(r,"Runner")).toBe("partial");expect(status(r,"AI generation")).toBe("not-checked");expect(r.runtimeChecks).toHaveLength(1);
 });
 it("rejects foreign schema and future timestamps",()=>{
  for(const raw of [{...envelope(),schema:"foreign"},envelope(now+6000,now+6000)]){const r=projectProductionZoeBuildHealth(raw,now);expect(r.collection).toBe("unavailable");expect(r.runtimeChecks).toEqual([]);expect(status(r,"Runner")).toBe("unavailable");}
 });
 it("reports closed admission as a real failure",()=>{
  const f=envelope();f.runner.deployment.admissionOpen=false;expect(status(projectProductionZoeBuildHealth(f,now),"Native preview")).toBe("fail");
 });
});
