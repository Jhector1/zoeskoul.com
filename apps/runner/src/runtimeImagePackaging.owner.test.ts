import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";

const root=resolve(import.meta.dirname,"..");
const full=readFileSync(resolve(root,"Dockerfile"),"utf8");
const incremental=readFileSync(resolve(root,"ops/image/Dockerfile.source-update"),"utf8");
const builder=readFileSync(resolve(root,"ops/image/build-source-update.sh"),"utf8");
const extractor=readFileSync(resolve(root,"ops/image/extract-source-update.py"),"utf8");

describe("Runner image packaging ownership",()=>{
  it("keeps full builds reproducible while caching only the lockfile-owned dependency fetch",()=>{
    expect(full).toContain("pnpm fetch --frozen-lockfile");
    expect(full).toContain("pnpm install --offline --frozen-lockfile");
    expect(full.indexOf("COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./"))
      .toBeLessThan(full.indexOf("COPY . ."));
    expect(full).toContain("chmod -R a+rX /app");
    expect(full).toContain("USER ${RUNTIME_UID}:${RUNTIME_GID}");
  });

  it("requires exact parent and dependency identities before a bounded source overlay",()=>{
    for(const evidence of ["BASE_IMAGE_ID_MISMATCH","BASE_DEPENDENCY_CONTRACT_MISMATCH_FULL_BUILD_REQUIRED",
      "docker image inspect","/app/pnpm-lock.yaml","runtime_uid=","runtime_gid="])
      expect(builder).toContain(evidence);
    expect(incremental).toContain("python3 /tmp/extract-source-update.py");
    expect(extractor).toContain("not (member.isfile() or member.isdir())");
    expect(extractor).toContain("target.chmod(0o755 if member.mode & 0o111 else 0o644)");
    expect(incremental).toContain("USER ${RUNTIME_UID}:${RUNTIME_GID}");
    expect(extractor).toContain('"build-template-registry"');
    expect(extractor).toContain('"build-preparation"');
    expect(builder).toContain("BASE_WORKSPACE_CONTRACT_MISMATCH_FULL_BUILD_REQUIRED");
    expect(incremental).toContain("python3 /tmp/extract-source-update.py roots");
  });

  it("accepts the image as the canonical non-root identity",()=>{
    expect(full.indexOf("RUN test -r dist/server.js")).toBeGreaterThan(full.indexOf("USER ${RUNTIME_UID}:${RUNTIME_GID}"));
    expect(builder).toContain("process.getuid?.()!==1001");
    expect(builder).toContain("RUNNER_NON_ROOT_IMAGE_ACCEPTANCE=PASS");
    expect(builder).not.toContain("chmod -R 777");
    expect(builder).toContain("--import=tsx dist/runtimeWorkspaceSmoke.js");
    expect(builder).toContain("--network=none");
  });
});
