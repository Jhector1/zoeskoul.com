import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

function read(relative: string): string {
  return readFileSync(resolve(process.cwd(), relative), "utf8");
}

describe("trusted TanStack Worker compilation route", () => {
  it("parses the executor contract and rejects non-Worker requests before capacity admission", () => {
    const route = read("src/routes/build.jobs.productionBuild.ts");
    const start = route.indexOf("export const executeBuildProductionRoute:");
    const end = route.indexOf(
      "export const executeBuildVerificationMigrationRoute:",
      start + 1,
    );

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    const handler = route.slice(start, end);

    expect(handler).toContain("parseTrustedBuildJobRequest");
    expect(handler).toContain('"production-build"');

    const validation = handler.indexOf(
      "assertTanstackWorkerBuildRequest(request)",
    );
    const admission = handler.indexOf("withZoeBuildBuildSlot(");

    expect(validation).toBeGreaterThanOrEqual(0);
    expect(admission).toBeGreaterThanOrEqual(0);
    expect(validation).toBeLessThan(admission);

    expect(handler).toContain("executeTanstackWorkerBuild(request)");
    expect(handler).toContain(".json({ ok: true, result });");
    expect(route).not.toContain("executeProductionBuild(");
    expect(route).not.toContain("createContainer(");
  });
  it("remains behind global service authentication and isolated from Learning pool", () => {
    const app = read("src/app.ts");
    const auth = app.indexOf("app.use(requireServiceAuth)");
    const route = app.indexOf('app.post("/build/jobs/production-build", guardDetachedWorkerBody,');
    expect(auth).toBeGreaterThan(-1);
    expect(route).toBeGreaterThan(auth);
    const raw = app.indexOf('express.raw({type:DETACHED_WORKER_CONTENT_TYPE');
    expect(raw).toBeGreaterThan(auth);
    expect(raw).toBeLessThan(route);
    expect(app).toContain('guardDetachedWorkerBody,');
    expect(app).toContain('limit:BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,inflate:false');
    const guard = read("src/middleware/executionPoolGuard.ts");
    expect(guard).toContain('if (pool === "zoebuild")');
    expect(guard).toContain('return path.startsWith("/sessions/")');
  });
  it("authenticates and checks the execution pool before buffering JSON", () => {
    const app = read("src/app.ts");
    const health = app.indexOf('app.get("/healthz"');
    const pool = app.indexOf("app.use(executionPoolGuard)");
    const auth = app.indexOf("app.use(requireServiceAuth)");
    const json = app.indexOf("const parseRunnerJson = express.json({ limit: BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES });");
    const guarded = app.indexOf("withProductionBodyAdmission(parseRunnerJson, parseDetachedWorker, executeBuildProductionRoute)");
    const globalParser = app.indexOf("app.use(parseRunnerJson)");
    const firstBodyRoute = app.indexOf('app.post("/build/previews/maintenance-drain"');
    expect(health).toBeGreaterThanOrEqual(0);
    expect(pool).toBeGreaterThan(health);
    expect(auth).toBeGreaterThan(pool);
    expect(json).toBeGreaterThan(auth);
    expect(guarded).toBeGreaterThan(json);
    expect(globalParser).toBeGreaterThan(guarded);
    expect(firstBodyRoute).toBeGreaterThan(globalParser);
    expect(app.match(/app\.post\("\/build\/jobs\/production-build",/g)).toHaveLength(1);
    expect(app.match(/express\.json\(/g)).toHaveLength(1);
  });
  it("does not allow PTY, shell, raw commands or browser-controlled execution", () => {
    const route = read("src/routes/build.jobs.productionBuild.ts").toLowerCase();
    for (const forbidden of ["child_process", "websocket", "pty", "createcontainer(", "request.command", "/sessions/start"]) {
      expect(route).not.toContain(forbidden);
    }
  });
  it("returns correlated sanitized recovery diagnostics for service and capacity failures",()=>{
    const route=read("src/routes/build.jobs.productionBuild.ts");
    const handler=route.slice(route.indexOf("export const executeBuildProductionRoute:"),route.indexOf("export const executeBuildVerificationMigrationRoute:"));
    expect(handler).toContain('code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED"');
    expect(handler).toContain('classification:"recoverable-infrastructure"');
    expect(handler).toContain('code:"RUNNER_CAPACITY_EXHAUSTED"');
    expect(handler).toContain('classification:"temporary-capacity"');
    expect(handler).toContain("workerExecutionId");
    expect(handler).toContain("candidateSha256:workerVerificationSnapshot(request)");
    expect(handler).toContain("readTanstackWorkerResult(env.workspaceRoot,resultIdentity)");
    expect(handler).toContain("writeTanstackWorkerResult(env.workspaceRoot,resultIdentity,result)");
    const slot=handler.indexOf("withZoeBuildBuildSlot(");
    const lookup=handler.indexOf("readTanstackWorkerResult(env.workspaceRoot,resultIdentity)");
    const publication=handler.indexOf("writeTanstackWorkerResult(env.workspaceRoot,resultIdentity,result)");
    expect(slot).toBeLessThan(lookup);expect(lookup).toBeLessThan(publication);
    expect(publication).toBeLessThan(handler.indexOf(".json({ ok: true, result });"));
    expect(handler).toContain("!hasCandidateCommerceTransport(request.files)");
    expect(handler).not.toContain("privateSource");
  });
});

it("keeps development DDL behind service auth and an explicit independent scope",()=>{const app=read("src/app.ts"),route=read("src/routes/build.jobs.productionBuild.ts");expect(app.indexOf('app.post("/build/jobs/development-migration", executeBuildDevelopmentMigrationRoute)')).toBeGreaterThan(app.indexOf("app.use(requireServiceAuth)"));const section=route.slice(route.indexOf("export const executeBuildDevelopmentMigrationRoute"),route.indexOf("// Shared bounded compiler rejection."));expect(section).not.toContain("ZOEBUILD_APP_DB_DEVELOPMENT_INITIAL_MIGRATION_ENABLED");expect(section).not.toContain("standaloneDevelopmentMigrationPilotEnabled");expect(section).toContain('if(!standaloneDevelopmentMigrationAllowed(identity))return res.status(403)');expect(section).toContain("snapshotSha256:workerVerificationSnapshot(request)");expect(section.indexOf("if(!standaloneDevelopmentMigrationAllowed(identity))")).toBeLessThan(section.indexOf("await dispatchAuthenticatedStandaloneDevelopmentMigration"));expect(section).not.toContain("await withZoeBuildBuildSlot");});

it("keeps migration dispatch separate and behind global service authentication",()=>{const app=read("src/app.ts"),route=read("src/routes/build.jobs.productionBuild.ts");expect(app.indexOf('app.post("/build/jobs/verification-migration", executeBuildVerificationMigrationRoute)')).toBeGreaterThan(app.indexOf("app.use(requireServiceAuth)"));expect(app).toContain('app.post("/build/jobs/verification-migration", guardDetachedWorkerBody,');const section=route.slice(route.indexOf("export const executeBuildVerificationMigrationRoute"),route.indexOf("export const executeBuildDevelopmentMigrationRoute"));expect(section).not.toContain("standaloneVerificationMigrationPilotEnabled");expect(section).toContain('if(!standaloneVerificationMigrationAllowed(scope))return res.status(403)');expect(section).toContain("snapshotSha256:workerVerificationSnapshot(request)");expect(section).toContain("withZoeBuildBuildSlot(()=>dispatchScopedVerificationMigration");expect(section.indexOf("if(!standaloneVerificationMigrationAllowed(scope))")).toBeLessThan(section.indexOf("withZoeBuildBuildSlot(()=>dispatchScopedVerificationMigration"));expect(route.slice(0,route.indexOf("export const executeBuildVerificationMigrationRoute"))).not.toContain("dispatchScopedVerificationMigration(request");});

it("keeps private runtime dispatch separate and service authenticated",()=>{const app=read("src/app.ts"),route=read("src/routes/build.jobs.productionBuild.ts");expect(app.indexOf('app.post("/build/jobs/verification-runtime", executeBuildVerificationRuntimeRoute)')).toBeGreaterThan(app.indexOf("app.use(requireServiceAuth)"));expect(route).toContain("withZoeBuildBuildSlot(()=>workerProgressRegistry.observe({requestId:attemptId");expect(route).toContain("reportProgress=>dispatchScopedVerificationRuntime");expect(route.slice(0,route.indexOf("export const executeBuildVerificationRuntimeRoute"))).not.toContain("dispatchScopedVerificationRuntime(request");});

it("keeps scoped compiler-only execution service authenticated and independent of DDL/runtime",()=>{
 const app=read("src/app.ts"),route=read("src/routes/build.jobs.productionBuild.ts"),worker=read("src/services/build/tanstackWorkerBuild.ts");
 expect(app.indexOf('app.post("/build/jobs/verification-compile", executeBuildVerificationCompilerRoute)')).toBeGreaterThan(app.indexOf("app.use(requireServiceAuth)"));
 const compile=route.slice(route.indexOf("export const executeBuildVerificationCompilerRoute"),route.indexOf("export const executeBuildVerificationRuntimeRoute"));
 expect(compile).toContain("standaloneVerificationCompilerAdmitted");expect(compile).toContain("withZoeBuildBuildSlot(()=>executeTanstackWorkerVerificationCompiler");
 expect(compile).not.toContain("dispatchScopedVerificationMigration");expect(compile).not.toContain("dispatchScopedVerificationRuntime");
 const markers=['await timed("typescript"','return {kind:"database-compiler"','const artifact = retained ?','await timed("runtime-smoke"'];
 const positions=markers.map(marker=>worker.indexOf(marker));
 expect(positions.every(position=>position>=0)).toBe(true);
 for(let i=1;i<positions.length;i++)expect(positions[i-1]).toBeLessThan(positions[i]!);
 expect(worker).toContain("verificationRuntime||compilerScope");
});


it("releases the admitted raw request body before long-running Worker execution",()=>{
  const route=read("src/routes/build.jobs.productionBuild.ts");
  const consume=route.slice(route.indexOf("function takeDetachedWorkerBody"),route.indexOf("/** Same service-authenticated pool"));
  expect(consume).toContain("Buffer.isBuffer(body)");
  expect(consume.indexOf("req.body = undefined")).toBeLessThan(consume.indexOf("return body;"));
  expect(route.match(/resolveWorkerCandidateFrame\(takeDetachedWorkerBody\(req\),/g)).toHaveLength(4);
  expect(route).toContain("decodeDevelopmentMigrationFrame(takeDetachedWorkerBody(req))");
  expect(route).not.toContain("resolveWorkerCandidateFrame(req.body,");
});
