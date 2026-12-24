import {ViteToolchainAdapter} from "./zoeToolchain.js";
/**
 * Bounded, sanitized diagnosis for trusted one-shot Docker build containers.
 * Logs and Docker error strings are UNTRUSTED. Inspect only fixed tokens;
 * NEVER emit log content, package names, registry URLs, or user source.
 * Classification is diagnostic only; it never changes authorization.
 */
import { docker } from "../docker/dockerClient.js";

type BuildContainer = Awaited<ReturnType<typeof docker.createContainer>>;
export type TrustedBuildFailureCategory =
  | "timeout" | "out-of-memory" | "container-terminated"
  | "filesystem-permission" | "disk-space"
  | "registry-network" | "package-resolution"
  | "dependency-state" | "package-integrity"
  | "nonzero-exit" | "container-error";

type FailureInput = Readonly<{
  timedOut: boolean;
  oomKilled: boolean;
  exitCode: number | null;
  output: string;
}>;

/** Fixed allowlist: no arbitrary token or log content enters telemetry. */
const KNOWN_INSTALL_ERROR_CODES = [
  "ERR_PNPM_OUTDATED_LOCKFILE",
  "ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY",
  "ERR_PNPM_LOCKFILE_CONFIG_MISMATCH",
  "ERR_PNPM_BROKEN_LOCKFILE",
  "ERR_PNPM_NO_MATCHING_VERSION",
  "ERR_PNPM_NO_MATCHING_VERSION_INSIDE_WORKSPACE",
  "ERR_PNPM_UNSUPPORTED_ENGINE",
  "ERR_PNPM_PEER_DEP_ISSUES",
  "ERR_PNPM_FETCH_404",
  "ERR_PNPM_FETCH_500",
  "ERR_PNPM_FETCH_502",
  "ERR_PNPM_FETCH_503",
  "ERR_PNPM_FETCH_504",
  "ERR_PNPM_META_FETCH_FAIL",
  "ERR_PNPM_FETCH_FAIL",
  "ERR_PNPM_TARBALL_INTEGRITY",
  "ERR_PNPM_UNEXPECTED_STORE",
  "ERR_PNPM_MODIFYING_MODULES_DIR",
  "EACCES", "EPERM", "EROFS", "ENOSPC", "EDQUOT",
  "EAI_AGAIN", "ENOTFOUND", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT",
] as const;

type KnownInstallErrorCode = (typeof KNOWN_INSTALL_ERROR_CODES)[number];
const ALLOWED_ERROR_CODES: ReadonlySet<string> = new Set(KNOWN_INSTALL_ERROR_CODES);

/** Return only recognized errors; prefer the last recognized marker in the bounded tail. */
export function extractTrustedInstallErrorCode(output: string): KnownInstallErrorCode | null {
  const seen = output.match(/\b(?:ERR_PNPM_[A-Z0-9_]+|EACCES|EPERM|EROFS|ENOSPC|EDQUOT|EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT)\b/g);
  if (!seen) return null;
  for (let index = seen.length - 1; index >= 0; index--) {
    const candidate = seen[index];
    if (ALLOWED_ERROR_CODES.has(candidate)) return candidate as KnownInstallErrorCode;
  }
  return null;
}

/** Only exact error markers are consulted, not arbitrary package-manager prose. */
export function classifyTrustedBuildFailure(input: FailureInput): TrustedBuildFailureCategory {
  if (input.oomKilled) return "out-of-memory";
  if (input.timedOut) return "timeout";
  if (input.exitCode === 137 || input.exitCode === 143) return "container-terminated";
  if (/\b(?:ENOSPC|EDQUOT|ERR_PNPM_ENOSPC)\b|no space left on device/i.test(input.output))
    return "disk-space";
  if (/\b(?:EACCES|EPERM|EROFS)\b|permission denied|read-only file system/i.test(input.output))
    return "filesystem-permission";
  if (/\b(?:EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ERR_PNPM_FETCH|ERR_PNPM_META_FETCH_FAIL)\b/i.test(input.output))
    return "registry-network";
  if (/\b(?:ERR_PNPM_NO_MATCHING_VERSION|ERR_PNPM_UNSUPPORTED_ENGINE|ERR_PNPM_NO_MATCHING_VERSION_INSIDE_WORKSPACE|ERR_PNPM_PEER_DEP_ISSUES)\b/i.test(input.output))
    return "package-resolution";
  if (/\b(?:ERR_PNPM_FETCH_404|ERR_PNPM_FETCH_500|ERR_PNPM_FETCH_502|ERR_PNPM_FETCH_503|ERR_PNPM_FETCH_504|ERR_PNPM_FETCH_FAIL)\b/i.test(input.output))
    return "registry-network";
  if (/\b(?:ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_LOCKFILE_MISSING_DEPENDENCY|ERR_PNPM_LOCKFILE_CONFIG_MISMATCH|ERR_PNPM_BROKEN_LOCKFILE)\b/i.test(input.output))
    return "package-resolution";
  if (/\b(?:ERR_PNPM_UNEXPECTED_STORE|ERR_PNPM_MODIFYING_MODULES_DIR)\b/i.test(input.output))
    return "dependency-state";
  if (/\bERR_PNPM_TARBALL_INTEGRITY\b/i.test(input.output))
    return "package-integrity";
  return input.exitCode !== null ? "nonzero-exit" : "container-error";
}

const MAX_LOG_INSPECT_BYTES = 64 * 1024;
const MAX_LOG_LINES = 160;
const PROBE_TIMEOUT_MS = 1_500;

async function boundedProbe<T>(work: Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.catch(() => fallback),
      new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(fallback), PROBE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Compiler markers are untrusted diagnostic evidence, never authority or instructions.
 * Do not transport raw text. Candidate paths are intersected with the submitted file
 * list by the authenticated production-build route before leaving Runner. */
export type CompilerLocation = Readonly<{code: string; path: string | null; line: number | null; column: number | null}>;

function compilerOutput(raw: Buffer): string {
  // Docker non-TTY logs use 8-byte stdout/stderr headers. Validate framing
  // before reading, then collect only the bounded tail of each stream.
  if (raw.length >= 8 && (raw[0] === 1 || raw[0] === 2) && raw[1] === 0 && raw[2] === 0 && raw[3] === 0) {
    const tails = [Buffer.alloc(0), Buffer.alloc(0)];
    for (let offset = 0; offset < raw.length;) {
      if (offset + 8 > raw.length || ![1, 2].includes(raw[offset]) || raw[offset+1] || raw[offset+2] || raw[offset+3]) return "";
      const stream = raw[offset] - 1;
      const size = raw.readUInt32BE(offset + 4);
      if (size > raw.length - offset - 8) return "";
      const end = offset + 8 + size;
      const payload = raw.subarray(Math.max(offset + 8, end - MAX_LOG_INSPECT_BYTES), end);
      const retain = MAX_LOG_INSPECT_BYTES - payload.length;
      const prior = tails[stream];
      tails[stream] = Buffer.concat([prior.subarray(Math.max(0, prior.length - retain)), payload]);
      offset = end;
    }
    return tails.map(tail => tail.toString("utf8")).join("\n");
  }
  return raw.subarray(Math.max(0, raw.length - MAX_LOG_INSPECT_BYTES)).toString("utf8");
}

function diagnosticLines(output: string): string[] {
  return output.replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, "").split(/\r\n|\r|\n/);
}

export function extractCompilerLocations(raw: Buffer): readonly CompilerLocation[] {
  const result: CompilerLocation[] = [];
  const seen = new Set<string>();
  for (const line of diagnosticLines(compilerOutput(raw))) {
    const match = /^(?:\.\/|\/workspace\/)?([A-Za-z0-9_@.$()\[\]/-]{1,240})\((\d{1,7}),(\d{1,7})\): error (TS\d{4,5}):/.exec(line) ??
      /^(?:\.\/|\/workspace\/)?([A-Za-z0-9_@.$()\[\]/-]{1,240}):(\d{1,7}):(\d{1,7})\s+-\s+error (TS\d{4,5}):/.exec(line);
    const global = /^error (TS\d{4,5}):/.exec(line);
    if (!match && !global) continue;
    const path = match ? match[1] : null;
    if (path && (path.startsWith("/") || path.split("/").some(part => !part || part === "." || part === ".."))) continue;
    const row = match ? Number(match[2]) : null;
    const column = match ? Number(match[3]) : null;
    if ((row !== null && (row < 1 || row > 1_000_000)) || (column !== null && (column < 1 || column > 1_000_000))) continue;
    const item = {code:match ? match[4] : global![1],path,line:row,column};
    const key = JSON.stringify(item);
    if (seen.has(key)) continue;
    seen.add(key); result.push(item);
    if (result.length === 16) break;
  }
  return result;
}

/** The tool is selected from trusted internal argv, not from log text. */
export type BuildFeedbackTool = "vite" | "tsc";
export type BundlerIssue = Readonly<{
  code: "UNRESOLVED_IMPORT" | "MISSING_EXPORT" | "SYNTAX_ERROR" | "ASSET_RESOLUTION" | "BUNDLER_ERROR";
  path: string | null; line: number | null; column: number | null;
  subject?: string;
}>;
export function trustedBuildFeedbackTool(command: readonly string[]): BuildFeedbackTool | undefined {
  if (JSON.stringify(command) === JSON.stringify(ViteToolchainAdapter.build)) return "vite";
  if (JSON.stringify(command) === JSON.stringify(["pnpm", "exec", "tsc", "--noEmit"])) return "tsc";
  return undefined;
}

// Only fixed diagnostic categories and structured locations leave the sandbox.
// A candidate-scoped module/export reference may be retained only after
// independent source confirmation at both transport boundaries. Never copy
// error prose, code frames, URLs or stack traces.
export function extractBundlerIssues(raw: Buffer): readonly BundlerIssue[] {
  const lines = diagnosticLines(compilerOutput(raw));
  const issues: BundlerIssue[] = [];
  const seen = new Set<string>();
  function location(text: string): Pick<BundlerIssue,"path"|"line"|"column"> | null {
    const pathPattern = String.raw`(?:\.\/|\/workspace\/)?([A-Za-z0-9_@.$()\[\]/-]{1,234}\.(?:[cm]?[jt]s|[jt]sx|css|json|svg|html))`;
    // Rolldown code-frame header, Vite file: header, Rollup location, or
    // esbuild-style source coordinate. No free-form path mining.
    const match = new RegExp(String.raw`^(?:\s*[╭┌]─\[\s*|\s*file:\s*|\s*)${pathPattern}(?::(\d{1,7})(?::(\d{1,7}))?|\s*\((\d{1,7}):(\d{1,7})\))?(?=\s|\]|:|$)`).exec(text);
    const imported = !match ? new RegExp(String.raw`(?:\bin\s+|\bimported by\s+|\bfrom\s+)["']?${pathPattern}["']?(?=\s|$|[.,)])`).exec(text) : null;
    const path = match?.[1] ?? imported?.[1];
    if (!path || path.startsWith("/") || path.split("/").some(part=>!part||part==="."||part===".."||part==="node_modules")) return null;
    const number = (value: string|undefined) => value===undefined ? null : Number(value);
    const line=number(match?.[2]??match?.[4]);
    const reportedColumn=number(match?.[3]??match?.[5]);
    // Rollup's "file (line:column)" format uses a zero-based column.
    const column=reportedColumn===null ? null : reportedColumn + (match?.[5]!==undefined ? 1 : 0);
    if ([line,column].some(n=>n!==null && (!Number.isSafeInteger(n)||n<1||n>1_000_000))) return null;
    return {path,line,column};
  }
  function category(line: string): BundlerIssue["code"] | undefined {
    if (/\[(?:UNRESOLVED_IMPORT|UNRESOLVED_ENTRY)\]|\b(?:Could not resolve|Failed to resolve import|Rollup failed to resolve import)\b/i.test(line)) return "UNRESOLVED_IMPORT";
    if (/\[(?:MISSING_EXPORT|EXPORT_NOT_FOUND)\]|\bis not exported by\b|\bNo matching export\b/.test(line)) return "MISSING_EXPORT";
    if (/\[(?:PARSE_ERROR|PARSE_ERROR_JS|PARSE_ERROR_TS|INVALID_JS_SYNTAX)\]|\b(?:Unexpected (?:token|end of file|end of input)|Unterminated (?:string|regular expression|template)|Expected identifier)\b|\bSyntaxError:|\bExpected ["'][^"']{1,32}["'] (?:but found|after)|JSX syntax extension is not currently enabled/i.test(line)) return "SYNTAX_ERROR";
    if (/\[plugin vite:asset\]|\[vite:asset\]|\bFailed to load asset\b/.test(line)) return "ASSET_RESOLUTION";
    if (/^\s*\[(?:PLUGIN_ERROR|INVALID_OPTION|INVALID_EXPORT_OPTION)\]|^\s*\[plugin vite:[a-z-]+\].*Error:/.test(line)) return "BUNDLER_ERROR";
    return undefined;
  }
  for(let i=0;i<lines.length && issues.length<16;i++) {
    const text=lines[i]!,code=category(text);
    if(!code) continue;
    let at=location(text);
    const structuredAt=Boolean(at && (text.trimStart().startsWith(at.path??"\0") || text.trimStart().startsWith("/workspace/") || text.trimStart().startsWith("./")));
    // The subject is not yet authorized; the route must match it against
    // the submitted importer. No arbitrary diagnostic text is retained.
    const subject=code==="UNRESOLVED_IMPORT"?
      /(?:Could not resolve|failed to resolve import)\s+["']([A-Za-z0-9_@./#-]{1,160})["']/i.exec(text)?.[1]:
      code==="MISSING_EXPORT"?/["']([A-Za-z_$][A-Za-z0-9_$]{0,79})["']\s+is not exported by/.exec(text)?.[1]??
        /No matching export.*?for import\s+["']([A-Za-z_$][A-Za-z0-9_$]{0,79})["']/.exec(text)?.[1]:undefined;
    // Only use an adjacent explicit diagnostic header, not a stack frame
    // or a location from a different error block.
    if(!structuredAt){
      for(let j=i+1;j<Math.min(i+7,lines.length);j++){
        const next=lines[j]!;
        if(category(next)) break;
        if(/^\s*(?:[╭┌]─\[|file:)/.test(next) || /^\s*(?:\.\/|\/workspace\/|src\/)[^\s]+:\d+/.test(next)) {
          at=location(next); if(at)break;
        }
      }
      // esbuild's CLI places the location under the diagnostic. Vite's
      // transform wrapper may put a file header just above the same message.
      if (!at && i > 0 && /^\s*file:/.test(lines[i - 1]!)) at=location(lines[i - 1]!);
    }
    const item:BundlerIssue={code,...(at??{path:null,line:null,column:null}),
      ...(at?.path && subject && !subject.startsWith("/")?{subject}:{})};
    const key=JSON.stringify(item);
    if(!seen.has(key)){seen.add(key);issues.push(item);}
  }
  // Vite identifies the failed operation even if a plugin uses an otherwise
  // unknown error format. Keep that distinction from absent compiler logs.
  if (!issues.length && lines.some(line =>
    /^\s*(?:error during build:|✗ Build failed in\b|(?:Error: )?Transform failed with \d+ errors?)/i.test(line)))
    issues.push({code:"BUNDLER_ERROR",path:null,line:null,column:null});
  return issues;
}

/** Independently confirm references against the exact submitted text files. */
export function scopeBundlerIssues(issues:readonly BundlerIssue[], files:ReadonlyMap<string,string>):readonly BundlerIssue[] {
  return issues.flatMap(item=>{
    if(item.path!==null && !files.has(item.path))return [];
    const {subject,...location}=item;
    const source=item.path===null?undefined:files.get(item.path);
    const confirmed=typeof source==="string" && typeof subject==="string" && (
      (item.code==="UNRESOLVED_IMPORT" && /^[A-Za-z0-9_@./#-]{1,160}$/.test(subject) && !subject.startsWith("/") &&
        (source.includes(`"${subject}"`) || source.includes(`'${subject}'`))) ||
      (item.code==="MISSING_EXPORT" && /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(subject) &&
        new RegExp(`(?:^|[^A-Za-z0-9_$])${subject.replace(/[$]/g,"\\$")}(?:$|[^A-Za-z0-9_$])`).test(source)));
    return [{...location,...(confirmed?{subject}:{})}];
  });
}

export type TrustedBuildFailureTelemetry = Readonly<{
  stage: "install" | "build" | "bootstrap";
  category: TrustedBuildFailureCategory;
  elapsedMs: number;
  exitCode: number | null;
  oomKilled: boolean;
  timedOut: boolean;
  logProbe: "available" | "empty" | "unavailable";
  errorCode: KnownInstallErrorCode | null;
  compilerDiagnostics?: readonly CompilerLocation[];
  buildFeedback?: Readonly<{tool:BuildFeedbackTool;issues:readonly BundlerIssue[]}>;
}>;

/**
 * Read Docker state before the container is removed. On a failed probe,
 * report unavailable status instead of inventing an exit code or OOM.
 * No raw logs or thrown error strings escape into telemetry.
 */
export async function reportTrustedBuildFailure(args: Readonly<{
  container: BuildContainer | null;
  stage: TrustedBuildFailureTelemetry["stage"];
  elapsedMs: number;
  timedOut: boolean;
  buildTool?: BuildFeedbackTool;
  waitExitCode?: number;
}>): Promise<TrustedBuildFailureTelemetry> {
  const state = args.container
    ? await boundedProbe(args.container.inspect(), null)
    : null;
  const raw = args.container
    ? await boundedProbe(args.container.logs({follow:false,stdout:true,stderr:true,tail:MAX_LOG_LINES}), null)
    : null;
  const output = Buffer.isBuffer(raw)
    ? compilerOutput(raw)
    : "";
  const exitCode = state?.State?.Running === false &&
    typeof state?.State?.ExitCode === "number" && Number.isInteger(state.State.ExitCode)
    ? state.State.ExitCode :
    args.waitExitCode!==undefined && Number.isInteger(args.waitExitCode) &&
      args.waitExitCode>=0 && args.waitExitCode<=255 ? args.waitExitCode : null;
  const oomKilled = state?.State?.OOMKilled === true;
  const logProbe = raw === null ? "unavailable" : (raw.length === 0 ? "empty" : "available");
  const report: TrustedBuildFailureTelemetry = {
    stage: args.stage,
    category: classifyTrustedBuildFailure({timedOut:args.timedOut,oomKilled,exitCode,output}),
    elapsedMs: Number.isFinite(args.elapsedMs) ? Math.max(0, Math.round(args.elapsedMs)) : 0,
    exitCode,
    oomKilled,
    timedOut: args.timedOut,
    logProbe,
    errorCode: extractTrustedInstallErrorCode(output),
  };
  // Keep existing telemetry free of paths and all compiler output.
  console.error("RUNNER isolated trusted build failed", report);
  return args.stage === "build" && Buffer.isBuffer(raw)
    ? {...report, compilerDiagnostics: extractCompilerLocations(raw),
        ...(args.buildTool && report.category==="nonzero-exit" && exitCode!==null && exitCode>0 &&
            exitCode<=255 && output.trim() ? {buildFeedback:{tool:args.buildTool,
              issues:args.buildTool==="vite"?extractBundlerIssues(raw):[]}} : {})} : report;
}
