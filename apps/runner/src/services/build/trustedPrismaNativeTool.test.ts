import {describe,expect,it} from "vitest";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {trustedPrismaNativeToolCommand, TRUSTED_PRISMA_ENGINE_COMMIT} from "./trustedBuildOperations.js";
const fixture=(version?:string):ProductionBuildJobRequestV1=>({
 protocolVersion:1,operation:"production-build",buildProjectId:"native-tool-test",sourceVersion:1,
 stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",
 files:[{path:"package.json",content:JSON.stringify({devDependencies:version?{prisma:version}:{vite:"8.1.5"}})}],
});
describe("trusted native dependency admission",()=>{
 it("preserves non-Prisma dependency policy and denies unreviewed tool versions",()=>{
  expect(trustedPrismaNativeToolCommand(fixture(),"prepare")).toBeNull();
  expect(()=>trustedPrismaNativeToolCommand(fixture("7.8.1"),"prepare")).toThrow("VERSION_UNSUPPORTED");
 });
 it("provides a fixed executable and exact engine commit with no shell or candidate argv",()=>{
  const prepare=trustedPrismaNativeToolCommand(fixture("7.8.0"),"prepare")!;
  const check=trustedPrismaNativeToolCommand(fixture("7.8.0"),"check")!;
  expect(prepare.slice(0,3)).toEqual(["node","--input-type=commonjs","-e"]);
  expect(prepare[3]).toContain(TRUSTED_PRISMA_ENGINE_COMMIT);
  expect(prepare[3]).toContain("https://binaries.prisma.sh/all_commits/");
  expect(prepare[3]).toContain("maxOutputLength");
  expect(prepare[3]).toContain("DATABASE_URL");
  expect(prepare[3]).toContain("flag:'wx'");
  expect(check.slice(0,4)).toEqual(prepare.slice(0,4));
  expect(prepare[4]).toBe("prepare");expect(check[4]).toBe("check");
  expect(()=>trustedPrismaNativeToolCommand(fixture("7.8.0"),"custom" as never)).toThrow();
 });
});
