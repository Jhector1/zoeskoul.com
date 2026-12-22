import { ZOEBUILD_PREVIEW_TRANSPORT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import type { TanstackPreviewTransportRequest } from "./tanstackPreviewHttpBoundary.js";
import type { ProductionBuildJobRequestV1, TanstackWorkerSsrDiagnosticV1 } from "@zoeskoul/build-executor-contracts";

/** Canonical runtime argv. No user-supplied commands, ports or environment. */
export const TANSTACK_PREVIEW_DEV_COMMAND = [
  // Resolve Vite from the authorized workspace dependency tree directly.
  // Avoid the pnpm exec launcher on the preview-only startup path.
  "node", "/workspace/node_modules/vite/bin/vite.js", "dev", "--host", "127.0.0.1", "--port", "5173", "--strictPort",
  // Vite's info banner includes its public base, which is a bearer capability.
  // Readiness is measured over the private HTTP worker, never by parsing logs.
  "--logLevel", "warn",
] as const;
export const TANSTACK_PREVIEW_INSTALL_COMMAND = [
  "pnpm", "install", "--frozen-lockfile", "--ignore-scripts",
] as const;
/** Miniflare otherwise makes an optional Request.cf metadata lookup during
 * local startup. Preview sandboxes are intentionally network-disabled, so use
 * the verified Miniflare fallback switch instead of attempting DNS. This is
 * preview-only; generated production builds still use the Cloudflare adapter. */
export const TANSTACK_PREVIEW_OFFLINE_ENV = "CLOUDFLARE_CF_FETCH_ENABLED=false" as const;
/** Only the isolated development container may consume this opt-in flag.
 * It is NEVER a browser request or a field in a build request. */
export const TANSTACK_PREVIEW_HMR_SANDBOX_ENV = "ZOEBUILD_PREVIEW_HMR_ENABLED=true" as const;

/** A feature flag alone is insufficient. Until the authenticated WebSocket
 * gateway is implemented and wired into the development lifecycle, the
 * runtime must always pass websocketGatewayReady=false. */
export function shouldActivateTanstackPreviewHmr(input: Readonly<{
  mode: "immutable" | "development";
  featureEnabled: boolean;
  websocketGatewayReady: boolean;
}>): boolean {
  return input.mode === "development" && input.featureEnabled === true &&
    input.websocketGatewayReady === true;
}

export class TanstackPreviewHmrSourceCompatibilityError extends Error {
  constructor() {
    super("Saved TanStack source is not compatible with native preview HMR.");
    this.name = "TanstackPreviewHmrSourceCompatibilityError";
  }
}

/** HMR is a saved-source contract, not a Runner rewrite. Legacy projects with
 * `hmr: false` must be upgraded through the normal revisioned source writer. */
export function assertTanstackPreviewHmrSourceCompatible(
  request: Pick<ProductionBuildJobRequestV1, "files">,
  enabled: boolean,
): void {
  if (!enabled) return;
  const viteConfig = request.files.find(file => file.path === "vite.config.ts")?.content;
  if (!viteConfig?.includes('hmr: process.env.ZOEBUILD_PREVIEW_HMR_ENABLED === "true"'))
    throw new TanstackPreviewHmrSourceCompatibilityError();
}
/** Generated applications always run at their native root. The private lease
 * capability remains Runner metadata and never becomes an application URL. */
export function tanstackPreviewDevCommand(): readonly string[] {
  return [...TANSTACK_PREVIEW_DEV_COMMAND,"--base","/"];
}


/** Vite accepts only the exact public hostname of this isolated project.
 * The Runner's deployment configuration, not browser input, owns the suffix. */
export function tanstackNativePreviewAllowedHost(projectId:string,domain:string|undefined):string {
  if(!/^[A-Za-z0-9_-]{1,31}$/.test(projectId)||!domain||domain.length>189||
     domain!==domain.toLowerCase()||(domain!=="localhost"&&domain.split(".").length<2)||
     domain.split(".").some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)||label.startsWith("xn--")))
    throw new Error("INVALID_NATIVE_PREVIEW_RUNNER_DOMAIN");
  const alphabet="abcdefghijklmnopqrstuvwxyz234567";
  let bits=0,value=0,encoded="";
  for(const byte of Buffer.from(projectId,"utf8")){
    value=(value<<8)|byte;bits+=8;
    while(bits>=5){encoded+=alphabet[(value>>>(bits-5))&31];bits-=5;}
    value&=bits===0?0:(1<<bits)-1;
  }
  if(bits)encoded+=alphabet[(value<<(5-bits))&31];
  const checksum=createHash("sha256").update(projectId,"utf8").digest("hex").slice(0,10);
  const host=`p-${encoded}-${checksum}.${domain}`;
  if(host.length>253)throw new Error("INVALID_NATIVE_PREVIEW_RUNNER_DOMAIN");
  return host;
}

export const TANSTACK_PREVIEW_READY_TIMEOUT_MS = 60_000;
export const TANSTACK_PREVIEW_PROBE_INTERVAL_MS = 800;

/** External capability and app-local route are different trust domains. */
export function tanstackInternalPreviewPath(basePath: string, request: TanstackPreviewTransportRequest): string {
  if (!/^\/api\/build\/projects\/[A-Za-z0-9_-]+\/preview\/[A-Za-z0-9_-]+\/content\/[A-Za-z0-9_-]{32}\/$/.test(basePath)) {
    throw new Error("Invalid preview base path.");
  }
  if (!request.path.startsWith(basePath)) throw new Error("Preview capability mismatch.");
  const relative = request.path.slice(basePath.length);
  if (relative.startsWith("/") || relative.includes("#") || /[\\\u0000-\u001f\u007f]/.test(relative)) {
    throw new Error("Unsafe internal preview path.");
  }
  return "/"+relative;
}

type TanstackSsrResponse = Readonly<{
  status: number; headers: Readonly<Record<string, string>>; bodyBase64: string;
}>;

/** Same readiness predicate used by native preview and Worker verification. */
export function diagnoseTanstackSsrResponse(response: TanstackSsrResponse): TanstackWorkerSsrDiagnosticV1 | null {
  if (response.status !== 200) return {code:"SSR_HTTP_STATUS",status:response.status};
  if (!/^text\/html(?:\s*;|$)/i.test(response.headers["content-type"] ?? "")) return {code:"SSR_CONTENT_TYPE"};
  if (response.bodyBase64.length > ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes * 4 / 3 + 16) return {code:"SSR_DOCUMENT_TOO_LARGE"};
  const body = Buffer.from(response.bodyBase64, "base64").toString("utf8");
  return /<html(?:\s|>)/i.test(body) && /<head(?:\s|>)/i.test(body) && /<body(?:\s|>)/i.test(body)
    ? null : {code:"SSR_DOCUMENT_INCOMPLETE"};
}

export function isTanstackSsrReady(response: TanstackSsrResponse): boolean {
  return diagnoseTanstackSsrResponse(response) === null;
}

/** A full-stack preview may execute arbitrary user code. Fail closed on container escapes. */
export function assertTanstackSandboxOptions(options: Readonly<{
  Cmd?: readonly string[];
  Env?: readonly string[];
  User?: string;
  HostConfig?: {
    NetworkMode?: string;
    Privileged?: boolean;
    ReadonlyRootfs?: boolean;
    CpuQuota?: number;
    CpuPeriod?: number;
    CapDrop?: readonly string[];
    Memory?: number;
    MemorySwap?: number;
    PidsLimit?: number;
    Binds?: readonly string[];
    Tmpfs?: Readonly<Record<string, string>>;
    PortBindings?: unknown;
    SecurityOpt?: readonly string[];
  };
}>, hmrEnabled = false): void {
  const config = options.HostConfig;
  const dependencyBind = config?.Binds?.[1] ?? "";
  const cachedDependencies = dependencyBind !== "";
  const dependencyBindSafe = /^\/[^\r\n:]*\/\.zoebuild-preview-dependency-layers-v1\/[a-f0-9]{64}\/node_modules:\/workspace\/node_modules:ro$/.test(dependencyBind);
  const [sandboxUid, sandboxGid] = (options.User ?? "").split(":");
  const viteCacheSafe = config?.Tmpfs?.["/workspace/node_modules/.vite"] ===
      `rw,noexec,nosuid,nodev,size=64m,uid=${sandboxUid},gid=${sandboxGid},mode=0700` &&
    config?.Tmpfs?.["/workspace/node_modules/.vite-temp"] ===
      `rw,noexec,nosuid,nodev,size=16m,uid=${sandboxUid},gid=${sandboxGid},mode=0700`;
  const hmrEnv = options.Env?.filter(value => value.startsWith("ZOEBUILD_PREVIEW_HMR_ENABLED=")) ?? [];
  const baseIsValid=JSON.stringify(options.Cmd)===JSON.stringify(tanstackPreviewDevCommand());
  const nativeHosts=options.Env?.filter(value=>value.startsWith("__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS="))??[];
  const nativeHostValid=nativeHosts.length<=1&&nativeHosts.every(value=>
    /^__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9.-]+$/.test(value));
  if (!config || !baseIsValid || !nativeHostValid ||
      !options.Env ||
      options.Env.some(value => value.startsWith("ZOEBUILD_PREVIEW_BASE_PATH=")) ||
      options.Env.filter(value => value.startsWith("CLOUDFLARE_CF_FETCH_ENABLED=")).length !== 1 ||
      !options.Env.includes(TANSTACK_PREVIEW_OFFLINE_ENV) ||
      hmrEnv.length !== (hmrEnabled ? 1 : 0) ||
      (hmrEnabled && hmrEnv[0] !== TANSTACK_PREVIEW_HMR_SANDBOX_ENV) ||
      config.NetworkMode !== "none" || config.Privileged !== false ||
      config.ReadonlyRootfs !== true ||
      !/^\d+:\d+$/.test(options.User ?? "") ||
      !Array.isArray(config.CapDrop) || !config.CapDrop.includes("ALL") ||
      !Number.isFinite(config.Memory) || (config.Memory ?? 0) <= 0 ||
      !Number.isFinite(config.PidsLimit) || (config.PidsLimit ?? 0) <= 0 ||
      !Number.isFinite(config.CpuQuota) || (config.CpuQuota ?? 0) <= 0 ||
      !Number.isFinite(config.CpuPeriod) || (config.CpuPeriod ?? 0) <= 0 ||
      config.MemorySwap !== config.Memory ||
      !Array.isArray(config.SecurityOpt) || config.SecurityOpt.length === 0 ||
      !Array.isArray(config.Binds) ||
      (config.Binds.length !== 1 && config.Binds.length !== 2) ||
      !/^\/[^\r\n:]+:\/workspace:rw$/.test(config.Binds[0]) ||
      (cachedDependencies && (!dependencyBindSafe || !viteCacheSafe)) ||
      (!cachedDependencies &&
        (config.Tmpfs?.["/workspace/node_modules/.vite"] !== undefined ||
         config.Tmpfs?.["/workspace/node_modules/.vite-temp"] !== undefined)) ||
      config.PortBindings !== undefined) {
    throw new Error("Unsafe full-stack preview sandbox configuration.");
  }
}
