import { createHash } from "node:crypto";
import {
  isBrowserQualityEvidence,
  BUILD_EXECUTOR_PROTOCOL_VERSION,
  parseBrowserFunctionalChecks,
  hasValidBoundedBase64Syntax,
  BUILD_EXECUTOR_BINARY_LIMITS,
  DETACHED_TANSTACK_BINARY_LIMITS,
  splitDetachedTanstackBuildRequest,
  TANSTACK_WORKER_ARTIFACT_LIMITS,
  type ProductionBuildJobRequestV1,
  type TanstackWorkerRuntimeSmokeV1,
  type RuntimeDependencyReceiptV1,
  type TanstackWorkerSsrDiagnosticV1,
  isTanstackWorkerBrowserDiagnostic,
  isTanstackWorkerHealthDiagnostic,isHealthHttpEvidence,
} from "@zoeskoul/build-executor-contracts";

/** This validator MUST be called only on a response from the service-authenticated
 * Runner transport. A SHA-256 digest is an integrity check, not proof that an
 * arbitrary browser-provided object was compiled in an isolated Runner. */
export class TanstackWorkerReceiptError extends Error {
  readonly code = "BUILD_WORKER_RECEIPT_UNTRUSTED" as const;
  constructor(readonly stage: string = "unspecified") {
    super("The trusted Runner did not attest the requested TanStack Worker build.");
    this.name = "TanstackWorkerReceiptError";
  }
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as RecordValue : null;
}
function fail(stage: string): never { throw new TanstackWorkerReceiptError(stage); }
const HEX = /^[0-9a-f]{64}$/;

function safePath(value: string): boolean {
  if (!value || value.includes("\\") || value.includes("\0") || value.startsWith("/")) return false;
  const parts = value.split("/");
  return (parts[0] === "server" || parts[0] === "client") &&
    parts.length >= 2 && parts.every(part => part && part !== "." && part !== ".." &&
      !/^\.env(?:\.|$)/i.test(part) && !/^\.dev\.vars(?:\.|$)/i.test(part));
}

/**
 * Fail-closed, exact-snapshot response validation. Never publish the included
 * files, trust a browser-provided "passed" flag, or write workspace source here.
 * Artifacts are discarded by the future edit verifier after this receipt passes.
 */
export function verifyTanstackWorkerBuildReceipt(input: Readonly<{
  request: ProductionBuildJobRequestV1;
  execution: unknown;
  inspectBinaryAssets?: boolean;
  /** Require exact public path and bytes, also for non-detached native candidates. */
  requirePublicBinaryAssets?: boolean;
  requiredPublicAsset?: {path:string;checksum:string};
  requireRuntimeReceipt?: boolean;
  requireBrowserReceipt?: boolean;
  requireDetachedSnapshot?: boolean;
}>): Readonly<{
  state: "passed";
  buildProjectId: string;
  sourceVersion: number;
  artifactSha256: string;
  artifactBytes: number;
  artifactFiles: number;
  runtimeSmoke?: TanstackWorkerRuntimeSmokeV1;
  runtimeDependencies?: RuntimeDependencyReceiptV1;
  binaryAssets?: readonly Readonly<{
    path: string; sha256: string; byteLength: number;
    clientFileMatch: boolean; clientInlineMatch: boolean;
  }>[];
}> {
  const { request } = input;
  let plan:ReturnType<typeof parseBrowserFunctionalChecks>|undefined;
  if(request.browserChecks!==undefined){try{plan=parseBrowserFunctionalChecks(request.browserChecks);}catch{fail("functional-plan-contract");}}
  const planSha256=plan?createHash("sha256").update(JSON.stringify(plan),"utf8").digest("hex"):undefined;
  if (request.protocolVersion !== BUILD_EXECUTOR_PROTOCOL_VERSION ||
      request.operation !== "production-build" ||
      request.stackId !== "tanstack-start-v1" ||
      request.templateId !== "tanstack-start-v1" ||
      !request.buildProjectId ||
      !Number.isSafeInteger(request.sourceVersion) || request.sourceVersion < 0) fail("request-contract");
  const envelope = record(input.execution);
  const result = record(envelope?.result);
  const artifact = record(result?.artifact);
  if (envelope?.ok !== true) fail("envelope-ok");
  if (!result) fail("result-object");
  if (result.protocolVersion !== BUILD_EXECUTOR_PROTOCOL_VERSION) fail("protocol-version");
  if (result.operation !== "production-build") fail("operation");
  if (result.buildProjectId !== request.buildProjectId) fail("project-binding");
  if (result.sourceVersion !== request.sourceVersion) fail("revision-binding");
  if (input.requiredPublicAsset || input.requirePublicBinaryAssets || input.requireRuntimeReceipt || input.requireBrowserReceipt || input.requireDetachedSnapshot || plan || result.snapshotSha256 !== undefined) {
    const expected = createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}), "utf8").digest("hex");
    if (result.snapshotSha256 !== expected) fail("snapshot-binding");
  }
  if (!artifact || artifact.type !== "node-server-bundle") fail("artifact-type");
  if (artifact.serverOutputPath !== "dist/server" || artifact.assetsOutputPath !== "dist/client" ||
      artifact.entrypoint !== "server.js") fail("artifact-layout");
  if (typeof artifact.sha256 !== "string" || !HEX.test(artifact.sha256)) fail("artifact-digest-shape");
  if (!Number.isSafeInteger(artifact.totalBytes) || (artifact.totalBytes as number) <= 0 ||
      (artifact.totalBytes as number) > TANSTACK_WORKER_ARTIFACT_LIMITS.totalBytes) fail("artifact-byte-budget");
  if (!Array.isArray(artifact.files) || artifact.files.length === 0 ||
      artifact.files.length > TANSTACK_WORKER_ARTIFACT_LIMITS.files) fail("artifact-file-budget");

  // Inspect only explicitly requested saved-source image evidence. Do not require
  // every saved source asset to appear in production output (unused assets
  // may legitimately be tree-shaken). Evidence is not browser execution.
  const detached = input.requireDetachedSnapshot === true;
  if (detached) {
    try { splitDetachedTanstackBuildRequest(request, true); } catch { fail("detached-input-contract"); }
  }
  const limits = detached ? DETACHED_TANSTACK_BINARY_LIMITS : BUILD_EXECUTOR_BINARY_LIMITS;
  const inspect = input.inspectBinaryAssets === true || input.requirePublicBinaryAssets === true || Boolean(input.requiredPublicAsset) || detached;
  const binaryInputs = inspect ? request.binaryFiles ?? [] : [];
  if (binaryInputs.length > limits.files) fail("binary-input-count");
  let binaryTotal = 0;
  const binaryPaths = new Set<string>();
  for (const file of binaryInputs) {
    if (!Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 1 || file.sizeBytes > limits.fileBytes ||
        typeof file.data !== "string" || file.data.length !== 4 * Math.ceil(file.sizeBytes / 3) ||
        binaryPaths.has(file.path.toLowerCase())) fail("binary-input-budget");
    binaryPaths.add(file.path.toLowerCase());
    binaryTotal += file.sizeBytes;
    if (binaryTotal > limits.totalBytes) fail("binary-input-budget");
  }
  // Executor binary checksums are canonical sha256:<hex>; evidence exposes
  // the bare digest, consistent with artifactSha256 and file comparisons.
  const binary = binaryInputs.map(file => {
    if (typeof file.checksum !== "string" || !/^sha256:[0-9a-f]{64}$/.test(file.checksum))
      fail("binary-input-checksum-format");
    const bytes = Buffer.from(file.data, "base64");
    if (bytes.length !== file.sizeBytes || bytes.toString("base64") !== file.data ||
        `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== file.checksum)
      fail("binary-input-checksum");
    return {
      path: file.path, sha256: file.checksum.slice(7), byteLength: file.sizeBytes,
      clientFileMatch: false, clientInlineMatch: false,
      uri: Buffer.from(`data:${file.mimeType};base64,${file.data}`, "ascii"),
    };
  });
  const requiredAsset=input.requiredPublicAsset;
  if(requiredAsset && (!/^public\/images\/asset_[a-f0-9]{32}\.png$/.test(requiredAsset.path) ||
      !binary.some(item=>item.path===requiredAsset.path && `sha256:${item.sha256}`===requiredAsset.checksum))) fail("required-public-asset-input");
  let requiredAssetEmitted=false;
  const requiredDetachedPublic = new Map<string,(typeof binary)[number]>(detached || input.requirePublicBinaryAssets ? binary.filter(asset=>asset.path.startsWith("public/"))
    .map(asset=>[`client/${asset.path.slice(7)}`,asset] as const) : []);
  let total = 0;
  const files = artifact.files as unknown[];
  const used = new Set<string>();
  const hash = createHash("sha256");
  let serverEntry = false, clientAssets = false;
  let previous: string | null = null;
  for (const item of files) {
    const file = record(item);
    if (!file || typeof file.path !== "string" || !safePath(file.path) ||
        file.encoding !== "base64" || typeof file.data !== "string" ||
        file.data.length > Math.ceil(TANSTACK_WORKER_ARTIFACT_LIMITS.fileBytes / 3) * 4 + 4 ||
        !hasValidBoundedBase64Syntax(file.data) || used.has(file.path)) fail("file-shape-path-or-duplicate");
    if (previous !== null && previous.localeCompare(file.path, "en") >= 0) fail("file-order");
    previous = file.path;
    used.add(file.path);
    // Canonical round-trip rejects invalid alphabet, whitespace and padding
    // without recursive regexp backtracking on multi-megabyte output.
    const bytes = Buffer.from(file.data, "base64");
    if (bytes.toString("base64") !== file.data ||
        bytes.byteLength > TANSTACK_WORKER_ARTIFACT_LIMITS.fileBytes ||
        total + bytes.byteLength > TANSTACK_WORKER_ARTIFACT_LIMITS.totalBytes) fail("file-bytes-or-base64");
    total += bytes.byteLength;
    if(requiredAsset && file.path===`client/${requiredAsset.path.slice(7)}` &&
        `sha256:${createHash("sha256").update(bytes).digest("hex")}`===requiredAsset.checksum)requiredAssetEmitted=true;
    const required = requiredDetachedPublic.get(file.path);
    if (required && bytes.byteLength === required.byteLength && createHash("sha256").update(bytes).digest("hex") === required.sha256)
      requiredDetachedPublic.delete(file.path);
    if (file.path.startsWith("client/")) {
      const clientDigest = binary.some(asset => bytes.byteLength === asset.byteLength) ? createHash("sha256").update(bytes).digest("hex") : null;
      for (const asset of binary) {
        if (bytes.byteLength === asset.byteLength && clientDigest === asset.sha256)
          asset.clientFileMatch = true;
        if (/\.(?:m?js|css|html)$/i.test(file.path) && bytes.includes(asset.uri))
          asset.clientInlineMatch = true;
      }
    }
    hash.update(file.path, "utf8");
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
    if (file.path === "server/server.js" && bytes.length) serverEntry = true;
    if (file.path === "server/wrangler.json" || file.path === "server/index.js") fail("legacy-worker-artifact");
    if (file.path.startsWith("client/") && bytes.length) clientAssets = true;
  }
  if (requiredAsset && !requiredAssetEmitted) fail("required-public-asset-output");
  if (requiredDetachedPublic.size) fail(detached?"detached-public-asset-output":"required-public-asset-output");
  if (!serverEntry) fail("server-entry");
  if (!clientAssets) fail("client-assets");
  if (total !== artifact.totalBytes) fail("total-bytes");
  if (hash.digest("hex") !== artifact.sha256) fail("artifact-digest");
  if ((input.requireRuntimeReceipt || input.requireBrowserReceipt || plan) && result.runtimeSmoke === undefined) fail("runtime-evidence-missing");
  let runtimeSmoke: TanstackWorkerRuntimeSmokeV1 | undefined;
  if (result.runtimeSmoke !== undefined) {
    const smoke=record(result.runtimeSmoke);
    if (!smoke || smoke.artifactSha256 !== artifact.sha256) fail("runtime-artifact-binding");
    const fields=Object.keys(smoke).sort().join(",");
    const functionalPassed=fields==="artifactSha256,browserSmoke,functionalVerification,healthStatus,homeStatus,state,verifiedClientAssets" && smoke.browserSmoke==="passed";
    const browserPassed=(functionalPassed || fields==="artifactSha256,browserSmoke,healthStatus,homeStatus,state,verifiedClientAssets") && smoke.browserSmoke==="passed";
    if (smoke.state==="passed" && (browserPassed || fields==="artifactSha256,healthStatus,homeStatus,state,verifiedClientAssets") &&
        smoke.homeStatus===200 && smoke.healthStatus===200 && smoke.verifiedClientAssets===2) {
      if((input.requireBrowserReceipt || plan) && !browserPassed)fail("browser-evidence-missing");
      if(!!plan!==functionalPassed)fail("functional-evidence-missing-or-unsolicited");
      if(functionalPassed){
        const f=record(smoke.functionalVerification);
        if(!planSha256 || !plan || !f || Object.keys(f).sort().join(",")!=="planSha256,stepsPassed" || f.planSha256!==planSha256 || f.stepsPassed!==plan.length)fail("functional-evidence-binding");
      }
      runtimeSmoke={state:"passed",artifactSha256:artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,
        ...(browserPassed?{browserSmoke:"passed" as const}:{}),
        ...(functionalPassed&&plan&&planSha256?{functionalVerification:{planSha256,stepsPassed:plan.length}}:{})};
    } else if (smoke.state==="failed" && smoke.stage==="ssr" && smoke.homeStatus===500 &&
        Object.keys(smoke).sort().join(",")==="artifactSha256,homeStatus,stage,state") {
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"ssr",homeStatus:500};
    } else if(smoke.state==="failed" && smoke.stage==="ssr" && fields==="artifactSha256,ssrDiagnostic,stage,state") {
      const d=record(smoke.ssrDiagnostic);
      if(!d)fail("runtime-ssr-evidence-shape");
      const keys=Object.keys(d).sort().join(",");
      let ssrDiagnostic:TanstackWorkerSsrDiagnosticV1;
      if(keys==="code,status" && d.code==="SSR_HTTP_STATUS" && typeof d.status==="number" &&
        Number.isSafeInteger(d.status) && d.status>=200 && d.status<=599 && d.status!==200 && d.status!==500 && !(d.status>=300 && d.status<400)){
        ssrDiagnostic={code:d.code,status:d.status};
      }else if(keys==="code" && (d.code==="SSR_CONTENT_TYPE" || d.code==="SSR_DOCUMENT_TOO_LARGE" || d.code==="SSR_DOCUMENT_INCOMPLETE")){
        ssrDiagnostic={code:d.code};
      }else if(keys==="code,stage" && d.code==="SSR_TRANSPORT_FAILURE" &&
        (d.stage==="docker_exec_create" || d.stage==="docker_exec_attach" || d.stage==="queue_capacity" || d.stage==="worker_protocol" ||
          d.stage==="loopback_connection" || d.stage==="vite_request" || d.stage==="vite_response" || d.stage==="deadline" || d.stage==="unknown")){
        ssrDiagnostic={code:d.code,stage:d.stage};
      }else fail("runtime-ssr-evidence-shape");
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"ssr",ssrDiagnostic};
    } else if(smoke.state==="failed"&&smoke.stage==="health"&&fields==="artifactSha256,healthDiagnostic,healthHttp,stage,state"&&
        isTanstackWorkerHealthDiagnostic(smoke.healthDiagnostic)&&isHealthHttpEvidence(smoke.healthHttp,smoke.healthDiagnostic)){
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"health",healthDiagnostic:smoke.healthDiagnostic,healthHttp:smoke.healthHttp};
    } else if(smoke.state==="failed"&&smoke.stage==="health"&&fields==="artifactSha256,healthDiagnostic,stage,state"&&isTanstackWorkerHealthDiagnostic(smoke.healthDiagnostic)){
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"health",healthDiagnostic:smoke.healthDiagnostic};
    } else if(smoke.state==="failed" && smoke.stage==="browser" && smoke.browserDiagnostic==="BROWSER_FUNCTIONAL_STEP_FAILED" && fields==="artifactSha256,browserDiagnostic,functionalVerification,stage,state"){
      const f=record(smoke.functionalVerification);
      if(!planSha256||!plan||!f||Object.keys(f).sort().join(",")!=="failedStep,planSha256"||f.planSha256!==planSha256||typeof f.failedStep!=="number"||!Number.isSafeInteger(f.failedStep)||f.failedStep<0||f.failedStep>=plan.length)fail("functional-failure-binding");
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"browser",browserDiagnostic:smoke.browserDiagnostic,functionalVerification:{planSha256,failedStep:f.failedStep}};
    } else if(smoke.state==="failed"&&smoke.stage==="browser"&&
      fields==="artifactSha256,browserDiagnostic,browserQuality,stage,state"&&
      isTanstackWorkerBrowserDiagnostic(smoke.browserDiagnostic)&&isBrowserQualityEvidence(smoke.browserQuality,smoke.browserDiagnostic)){
      if(plan||smoke.browserQuality.missing.some(m=>used.has("client"+m.path)||
        request.binaryFiles?.some(f=>f.path==="public"+m.path)||request.files.some(f=>f.path==="public"+m.path)))
        fail("browser-quality-binding");
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"browser",browserDiagnostic:smoke.browserDiagnostic,browserQuality:smoke.browserQuality};
    } else if(smoke.state==="failed" && smoke.stage==="browser" && isTanstackWorkerBrowserDiagnostic(smoke.browserDiagnostic) && smoke.browserDiagnostic!=="BROWSER_FUNCTIONAL_STEP_FAILED" &&
      fields==="artifactSha256,browserDiagnostic,stage,state"){
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:"browser",browserDiagnostic:smoke.browserDiagnostic};
    } else if (smoke.state==="failed" && fields==="artifactSha256,stage,state" &&
      (smoke.stage==="configuration" || smoke.stage==="startup" || smoke.stage==="ssr" || smoke.stage==="health" || smoke.stage==="client-assets" || smoke.stage==="browser")) {
      runtimeSmoke={state:"failed",artifactSha256:artifact.sha256,stage:smoke.stage};
    } else fail("runtime-evidence-shape");
  }
  let runtimeDependencies: RuntimeDependencyReceiptV1 | undefined;
  if (result.runtimeDependencies !== undefined) {
    const d=record(result.runtimeDependencies);
    const exact="artifactSha256,format,layerKey,lockSha256,packageSha256,runtimeImageId,snapshotSha256,treeBytes,treeEntries,treeSha256";
    const sourceHash=(name:string)=>{
      const rows=request.files.filter(f=>f.path===name);
      if(rows.length!==1)fail("runtime-dependency-source");
      return createHash("sha256").update(rows[0]!.content,"utf8").digest("hex");
    };
    const snapshot=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles ?? []}),"utf8").digest("hex");
    if (!d || Object.keys(d).sort().join(",")!==exact || d.format!=="zoebuild-dependency-tree-v1" ||
        runtimeSmoke?.state!=="passed" || d.snapshotSha256!==snapshot || result.snapshotSha256!==snapshot ||
        d.artifactSha256!==artifact.sha256 || d.packageSha256!==sourceHash("package.json") || d.lockSha256!==sourceHash("pnpm-lock.yaml") ||
        typeof d.layerKey!=="string" || !HEX.test(d.layerKey) || typeof d.treeSha256!=="string" || !HEX.test(d.treeSha256) ||
        typeof d.runtimeImageId!=="string" || !/^sha256:[0-9a-f]{64}$/.test(d.runtimeImageId) ||
        typeof d.treeBytes!=="number" || !Number.isSafeInteger(d.treeBytes) || d.treeBytes<=0 ||
        typeof d.treeEntries!=="number" || !Number.isSafeInteger(d.treeEntries) || d.treeEntries<=0) fail("runtime-dependency-binding");
    runtimeDependencies={format:d.format,layerKey:d.layerKey,runtimeImageId:d.runtimeImageId,
      packageSha256:d.packageSha256 as string,lockSha256:d.lockSha256 as string,snapshotSha256:snapshot,
      artifactSha256:artifact.sha256,treeSha256:d.treeSha256,treeBytes:d.treeBytes,treeEntries:d.treeEntries};
  }
  return {state: "passed", buildProjectId: request.buildProjectId,
    sourceVersion: request.sourceVersion, artifactSha256: artifact.sha256,
    artifactBytes: total, artifactFiles: files.length,
    ...(runtimeSmoke ? {runtimeSmoke} : {}),
    ...(runtimeDependencies ? {runtimeDependencies} : {}),
    ...(inspect ? {binaryAssets: binary.map(({uri: _uri, ...evidence}) => evidence)} : {})};
}
