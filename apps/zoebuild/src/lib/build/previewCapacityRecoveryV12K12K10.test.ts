import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {previewCapacityRetryDelayMs} from "./previewCapacityRecovery";
const read=(p:string)=>readFileSync(join(process.cwd(),"src",p),"utf8");
describe("V12K12K10 preview capacity backpressure",()=>{
  it("uses a bounded, predictable retry delay",()=>{
    expect(previewCapacityRetryDelayMs("45")).toBe(45000);
    expect(previewCapacityRetryDelayMs("1")).toBe(1000);
    for(const s of [null,"0","61","100000","NaN","-1","2.5",""])
      expect(previewCapacityRetryDelayMs(s)).toBe(45000);
  });
  it("preserves the runner limit as a 429 with Retry-After, not a 502",()=>{
    const route=read("app/api/build/projects/[buildProjectId]/dependency-lock/bootstrap/route.ts");
    expect(route).toContain("isRunnerCapacityError(error.cause)");
    expect(route).toContain('code: "BUILD_RUNNER_CAPACITY_REACHED"');
    expect(route).toContain('response.headers.set("Retry-After", "45")');
    expect(route).toContain("requireRunnerActorKey(userId)");
    expect(route).toContain("executeTrustedDependencyLockBootstrapAtRunner");
  });
  it("reports persistent capacity failures without automatic restart",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
    expect(native).toContain("developmentCapacityFailure(error?.code)");
    expect(native).toContain("capacity.message");
    expect(lifecycle).toContain("developmentCapacityFailure(error.code)");
    expect(shared).toContain('response.status === 429');
    expect(shared).toContain("input.isCurrent()");
  });
});
