import { describe, expect, it, vi } from "vitest";
import { classifyTrustedBuildFailure, reportTrustedBuildFailure, extractCompilerLocations, extractBundlerIssues, scopeBundlerIssues, trustedBuildFeedbackTool } from "./trustedBuildFailureDiagnostics.js";

const input = {timedOut:false,oomKilled:false,exitCode:1,output:""} as const;
describe("P3B3 shared isolated build failure telemetry", () => {
  it("distinguishes OOM from a generic 137 kill and honors explicit timeout", () => {
    expect(classifyTrustedBuildFailure({...input,oomKilled:true,exitCode:137})).toBe("out-of-memory");
    expect(classifyTrustedBuildFailure({...input,exitCode:137})).toBe("container-terminated");
    expect(classifyTrustedBuildFailure({...input,timedOut:true,exitCode:null})).toBe("timeout");
  });
  it("classifies known registry, disk, filesystem and package-resolution tokens", () => {
    for (const [output, category] of [
      ["ERR_PNPM_META_FETCH_FAIL EAI_AGAIN", "registry-network"],
      ["ENOSPC: no space left on device", "disk-space"],
      ["EACCES: permission denied", "filesystem-permission"],
      ["ERR_PNPM_NO_MATCHING_VERSION", "package-resolution"],
    ] as const) expect(classifyTrustedBuildFailure({...input,output})).toBe(category);
    expect(classifyTrustedBuildFailure(input)).toBe("nonzero-exit");
    expect(classifyTrustedBuildFailure({...input,exitCode:null})).toBe("container-error");
  });
  it("never logs or returns arbitrary pnpm output, tokens, or Docker error strings", async () => {
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {
      const report=await reportTrustedBuildFailure({
        stage:"install",elapsedMs:123.4,timedOut:false,
        container:{
          inspect:async()=>({State:{Running:false,ExitCode:1,OOMKilled:false}}),
          logs:async()=>Buffer.from("ERR_PNPM_META_FETCH_FAIL SECRET_TO_NEVER_LOG https://token@example.com"),
        } as never,
      });
      expect(report).toMatchObject({stage:"install",category:"registry-network",exitCode:1,elapsedMs:123});
      const visible=JSON.stringify([report,spy.mock.calls]);
      expect(visible).not.toContain("SECRET_TO_NEVER_LOG");
      expect(visible).not.toContain("token@example.com");
      expect(report.errorCode).toBe("ERR_PNPM_META_FETCH_FAIL");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { spy.mockRestore(); }
  });
  it("fails diagnostically closed when Docker inspect and logs are unavailable", async () => {
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {
      const report=await reportTrustedBuildFailure({
        stage:"bootstrap",elapsedMs:30,timedOut:false,
        container:{inspect:async()=>{throw new Error("secret inspect error");},
          logs:async()=>{throw new Error("secret logs error");}} as never,
      });
      expect(report).toMatchObject({category:"container-error",exitCode:null,oomKilled:false});
      expect(JSON.stringify(spy.mock.calls)).not.toContain("secret");
    } finally {spy.mockRestore();}
  });
});


describe("bounded install failure signal extraction", () => {
  it("classifies fixed lockfile, registry, and dependency-store markers", () => {
    const base = { timedOut:false, oomKilled:false, exitCode:1 };
    expect(classifyTrustedBuildFailure({...base, output:"ERR_PNPM_OUTDATED_LOCKFILE"})).toBe("package-resolution");
    expect(classifyTrustedBuildFailure({...base, output:"ERR_PNPM_FETCH_404"})).toBe("registry-network");
    expect(classifyTrustedBuildFailure({...base, output:"ERR_PNPM_UNEXPECTED_STORE"})).toBe("dependency-state");
    expect(classifyTrustedBuildFailure({...base, output:"ERR_PNPM_TARBALL_INTEGRITY"})).toBe("package-integrity");
    expect(classifyTrustedBuildFailure({...base, output:"ERR_PNPM_UNKNOWN_CUSTOM_CODE"})).toBe("nonzero-exit");
  });
  it("returns a finite allowlisted code and never an attacker-invented marker", async () => {
    const { extractTrustedInstallErrorCode } = await import("./trustedBuildFailureDiagnostics.js");
    expect(extractTrustedInstallErrorCode("ERR_PNPM_OUTDATED_LOCKFILE")).toBe("ERR_PNPM_OUTDATED_LOCKFILE");
    expect(extractTrustedInstallErrorCode("ERR_PNPM_SECRET_PROJECT_PASSWORD")).toBeNull();
    expect(extractTrustedInstallErrorCode("ERR_PNPM_FETCH_404\nERR_PNPM_OUTDATED_LOCKFILE")).toBe("ERR_PNPM_OUTDATED_LOCKFILE");
  });
  it("reports probe state and recognized code without exposing any raw output", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const logs = Buffer.from("SECRET_USER_PATH https://token@example.invalid\nERR_PNPM_OUTDATED_LOCKFILE");
      const report = await reportTrustedBuildFailure({
        stage:"install",elapsedMs:125.8,timedOut:false,
        container:{
          inspect:async()=>({State:{Running:false,ExitCode:1,OOMKilled:false}}),
          logs:async(options: {tail:number})=>{
            expect(options.tail).toBe(160);
            return logs;
          },
        } as never,
      });
      expect(report).toMatchObject({
        category:"package-resolution", exitCode:1, logProbe:"available",
        errorCode:"ERR_PNPM_OUTDATED_LOCKFILE",
      });
      const visible = JSON.stringify([report, spy.mock.calls]);
      expect(visible).not.toContain("SECRET_USER_PATH");
      expect(visible).not.toContain("token@example.invalid");
    } finally { spy.mockRestore(); }
  });
  it("exposes missing Docker logs as unavailable rather than as an assumed clean log", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const report = await reportTrustedBuildFailure({
        stage:"install",elapsedMs:20,timedOut:false,
        container:{
          inspect:async()=>({State:{Running:false,ExitCode:1,OOMKilled:false}}),
          logs:async()=>{throw new Error("PRIVATE_ERROR_DETAILS");},
        } as never,
      });
      expect(report).toMatchObject({logProbe:"unavailable", errorCode:null, category:"nonzero-exit"});
      expect(JSON.stringify([report,spy.mock.calls])).not.toContain("PRIVATE_ERROR_DETAILS");
    } finally { spy.mockRestore(); }
  });
});


describe("bounded compiler locations", () => {
  it("extracts codes and coordinates, not messages, and handles Docker framing", () => {
    const payload = Buffer.from("src/game.tsx(12,7): error TS2322: PRIVATE_SECRET\n/workspace/src/game.tsx(12,7): error TS2322: duplicate\nerror TS6059: PRIVATE_PATH\n../../secret(1,1): error TS1005: ignored\n");
    const header = Buffer.alloc(8); header[0]=2; header.writeUInt32BE(payload.length,4);
    expect(extractCompilerLocations(Buffer.concat([header,payload]))).toEqual([
      {code:"TS2322",path:"src/game.tsx",line:12,column:7},
      {code:"TS6059",path:null,line:null,column:null},
    ]);
    expect(extractCompilerLocations(Buffer.concat([header,payload.subarray(0,10)]))).toEqual([]);
  });
  it("never logs compiler paths or prose", async () => {
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    try {
      const result=await reportTrustedBuildFailure({stage:"build",elapsedMs:5,timedOut:false,container:{
        inspect:async()=>({State:{Running:false,ExitCode:2,OOMKilled:false}}),
        logs:async()=>Buffer.from("src/private.ts(1,2): error TS1005: TOP_SECRET"),
      } as never});
      expect(result.compilerDiagnostics).toEqual([{code:"TS1005",path:"src/private.ts",line:1,column:2}]);
      expect(JSON.stringify(spy.mock.calls)).not.toContain("src/private.ts");
      expect(JSON.stringify(result)).not.toContain("TOP_SECRET");
    } finally {spy.mockRestore();}
  });
});


describe("V1 source-scoped bundler feedback",()=>{
  const path="src/routes/index.tsx";
  function frame(text:string){const payload=Buffer.from(text),head=Buffer.alloc(8);head[0]=2;head.writeUInt32BE(payload.length,4);return Buffer.concat([head,payload]);}
  it("extracts fixed categories and candidate locations from Vite/Rolldown-shaped logs",()=>{
    const raw=frame(`\x1b[31m[UNRESOLVED_IMPORT] Error: Could not resolve "./missing" in ${path}\x1b[0m\n   ╭─[ ${path}:4:9 ]\n   │ PRIVATE_SOURCE\n`);
    const issue={code:"UNRESOLVED_IMPORT",path,line:4,column:9,subject:"./missing"};
    expect(extractBundlerIssues(raw)).toEqual([issue]);
    expect(scopeBundlerIssues(extractBundlerIssues(raw),new Map([[path,`import x from './missing';`]]))).toEqual([issue]);
    expect(scopeBundlerIssues(extractBundlerIssues(raw),new Map([[path,`export const x=1;`]]))).toEqual([{code:issue.code,path,line:4,column:9}]);
    expect(scopeBundlerIssues(extractBundlerIssues(raw),new Map())).toEqual([]);
    expect(JSON.stringify(extractBundlerIssues(raw))).not.toContain("PRIVATE_SOURCE");
    expect(extractBundlerIssues(raw.subarray(0,raw.length-1))).toEqual([]);
  });
  it("recognizes exports, parser failures, asset errors and missing coordinates without invented locations",()=>{
    expect(extractBundlerIssues(frame(`${path} (5:7): "Cart" is not exported by "src/cart.ts", imported by "${path}".`))).toEqual([{code:"MISSING_EXPORT",path,line:5,column:8,subject:"Cart"}]);
    expect(extractBundlerIssues(frame(`[PARSE_ERROR] Error: Unexpected token\n   ╭─[ /workspace/${path}:2:3 ]`))).toEqual([{code:"SYNTAX_ERROR",path,line:2,column:3}]);
    expect(extractBundlerIssues(frame(`[vite:asset] Failed to load asset\nfile: /workspace/${path}`))).toEqual([{code:"ASSET_RESOLUTION",path,line:null,column:null}]);
    expect(extractBundlerIssues(frame(`Error: arbitrary failure with PRIVATE_SECRET`))).toEqual([]);
    expect(extractBundlerIssues(frame(`[UNRESOLVED_IMPORT] Error: Could not resolve "https://secret.example/token"`))).toEqual([{code:"UNRESOLVED_IMPORT",path:null,line:null,column:null}]);
    expect(extractBundlerIssues(frame(`[PARSE_ERROR] Error\nfile: /etc/private.ts:1:2`))).toEqual([{code:"SYNTAX_ERROR",path:null,line:null,column:null}]);
  });
  it("keeps a useful compiler tail when an independent stdout frame is oversized",()=>{
    const large = frame("x".repeat(600_000));
    large[0] = 1;
    const first = frame("✘ [ERROR] Expected \">\" but found \"PRIVATE_TOKEN\"\n\n");
    const second = frame(`    ${path}:7:12:\n      7 │ PRIVATE_SOURCE\n`);
    expect(extractBundlerIssues(Buffer.concat([first, large, second]))).toEqual([
      {code:"SYNTAX_ERROR",path,line:7,column:12},
    ]);
  });
  it("records an observed Vite failure envelope without inventing a location or leaking plugin prose",()=>{
    expect(extractBundlerIssues(frame("error during build:\n[external-plugin] PRIVATE_PROSE\n"))).toEqual([
      {code:"BUNDLER_ERROR",path:null,line:null,column:null},
    ]);
  });
  it("supports pretty TypeScript coordinates as well as plain compiler output",()=>{
    expect(extractCompilerLocations(frame(`\x1b[96m${path}\x1b[0m:4:9 - error TS2307: private message`))).toEqual([{code:"TS2307",path,line:4,column:9}]);
  });
  it("reports trusted tool identity only for exact internal commands",()=>{
    expect(trustedBuildFeedbackTool(["pnpm","exec","vite","build"])).toBe("vite");
    expect(trustedBuildFeedbackTool(["pnpm","exec","tsc","--noEmit"])).toBe("tsc");
    expect(trustedBuildFeedbackTool(["pnpm","exec","vite","build","--extra"])).toBeUndefined();
  });
  it("reports unknown source cause without raw output, and no tool feedback for infrastructure failures",async()=>{
    const spy=vi.spyOn(console,"error").mockImplementation(()=>{});
    const inspect=async()=>({State:{Running:false,ExitCode:1,OOMKilled:false}});
    try{
      const args={stage:"build" as const,buildTool:"vite" as const,timedOut:false,elapsedMs:1};
      const unknown=await reportTrustedBuildFailure({...args,container:{inspect,logs:async()=>frame("Error: PRIVATE_MESSAGE")} as never});
      expect(unknown.buildFeedback).toEqual({tool:"vite",issues:[]});
      const infra=await reportTrustedBuildFailure({...args,container:{inspect,logs:async()=>frame("ENOSPC: PRIVATE_MESSAGE")} as never});
      expect(infra.category).toBe("disk-space");expect(infra.buildFeedback).toBeUndefined();
      const empty=await reportTrustedBuildFailure({...args,container:{inspect,logs:async()=>Buffer.alloc(0)} as never});
      expect(empty.buildFeedback).toBeUndefined();
      const badFrame=frame("[UNRESOLVED_IMPORT]");
      const malformed=await reportTrustedBuildFailure({...args,container:{inspect,logs:async()=>badFrame.subarray(0,badFrame.length-1)} as never});
      expect(malformed.buildFeedback).toBeUndefined();
      expect(JSON.stringify([unknown,infra,empty,malformed,spy.mock.calls])).not.toContain("PRIVATE_MESSAGE");
      expect(JSON.stringify(spy.mock.calls)).not.toContain("buildFeedback");
    }finally{spy.mockRestore();}
  });
});
