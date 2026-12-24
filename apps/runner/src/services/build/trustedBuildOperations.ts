import {resolveToolchain, type ViteToolchainAdapter} from "./zoeToolchain.js";
import type {
  DependencyLockBootstrapJobRequestV1,
  ProductionBuildJobRequestV1,
  TrustedBuildJobRequest,
} from "@zoeskoul/build-executor-contracts";

export type DependencyLockBootstrapOperationPlan =
  Readonly<{
    operation:
      "dependency-lock-bootstrap";
    executorProfileId:
      "build-dependency-lock-bootstrap-v1";
    command:
      readonly [
        "pnpm",
        "install",
        "--lockfile-only",
        "--ignore-scripts",
      ];
    outputPaths:
      readonly [
        "pnpm-lock.yaml",
      ];
    allowInteractive:
      false;
    allowShell:
      false;
    networkRequirement:
      "package-registry";
  }>;

export type ProductionBuildOperationPlan =
  Readonly<{
    operation:
      "production-build";
    executorProfileId:
      "build-production-tanstack-worker-v1";
    installCommand:
      readonly [
        "pnpm",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
      ];
    buildCommand: typeof ViteToolchainAdapter.build;
    typecheckCommand:
      readonly ["pnpm", "exec", "tsc", "--noEmit"];
    outputPaths:
      readonly ["dist/server", "dist/client"];
    allowInteractive:
      false;
    allowShell:
      false;
    networkRequirement:
      "package-registry";
  }>;

export type TrustedBuildOperationPlan =
  | DependencyLockBootstrapOperationPlan
  | ProductionBuildOperationPlan;

export function resolveTrustedBuildOperation(
  request:
    DependencyLockBootstrapJobRequestV1,
): DependencyLockBootstrapOperationPlan;

export function resolveTrustedBuildOperation(
  request:
    ProductionBuildJobRequestV1,
): ProductionBuildOperationPlan;

export function resolveTrustedBuildOperation(
  request:
    TrustedBuildJobRequest,
): TrustedBuildOperationPlan;

export function resolveTrustedBuildOperation(
  request:
    TrustedBuildJobRequest,
): TrustedBuildOperationPlan {
  // Dependency bootstrap and Worker compilation share the canonical stack.
  // Both operations are isolated; this registry performs no deployment.
  if (request.stackId !== "tanstack-start-v1" ||
      request.templateId !== "tanstack-start-v1") {
    throw new Error("Only the canonical TanStack Start stack is registered.");
  }

  if (
    request.operation ===
    "dependency-lock-bootstrap"
  ) {
    return {
      operation:
        "dependency-lock-bootstrap",
      executorProfileId:
        "build-dependency-lock-bootstrap-v1",
      command: [
        "pnpm",
        "install",
        "--lockfile-only",
        "--ignore-scripts",
      ],
      outputPaths: [
        "pnpm-lock.yaml",
      ],
      allowInteractive:
        false,
      allowShell:
        false,
      networkRequirement:
        "package-registry",
    };
  }

  if (request.operation !== "production-build") {
    throw new Error("Trusted Build operation is not registered.");
  }
  // This operation is isolated compilation only; publishing is a separate,
  // explicitly owner-authorized control-plane operation.
  return {
    operation: "production-build",
    executorProfileId: "build-production-tanstack-worker-v1",
    installCommand: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"],
    buildCommand: resolveToolchain("build", request.buildProjectId).build,
    typecheckCommand: ["pnpm", "exec", "tsc", "--noEmit"],
    outputPaths: ["dist/server", "dist/client"],
    allowInteractive: false,
    allowShell: false,
    networkRequirement: "package-registry",
  };
}

/** Registry-owned native tool policy. An exact reviewed CLI/engine pair is
 * eligible; never execute candidate lifecycle hooks or accept an engine URL.
 * The existing signed dependency admission is required before calling this. */
export const TRUSTED_PRISMA_VERSION = "7.8.0";
export const TRUSTED_PRISMA_ENGINE_COMMIT = "3c6e192761c0362d496ed980de936e2f3cebcd3a";

export function trustedPrismaVersion(request: Pick<ProductionBuildJobRequestV1,"files">): string | null {
  const file = request.files.find(f => f.path === "package.json");
  if (!file) return null;
  const manifest = JSON.parse(file.content) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
  const version = manifest.dependencies?.prisma ?? manifest.devDependencies?.prisma;
  if (version === undefined) return null;
  if (version !== TRUSTED_PRISMA_VERSION) throw Error("APP_DATABASE_NATIVE_TOOL_VERSION_UNSUPPORTED");
  return version;
}

// Fixed Node argv inside the existing isolated runtime, never in the Runner
// process. Download only from Prisma's release CDN, with TLS verification,
// both compressed/uncompressed published checksums, bounded transfer and
// decompression, then attest the exact engine version before publication.
// Platform detection uses the exact installed, signed-lock Prisma dependency.
const PRISMA_NATIVE_TOOL = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const {createHash} = require('node:crypto');
const {gunzipSync} = require('node:zlib');
const {execFileSync} = require('node:child_process');
const version = '${TRUSTED_PRISMA_VERSION}';
const commit = '${TRUSTED_PRISMA_ENGINE_COMMIT}';
const mode = process.argv[1];
const max = 128 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');
const need = condition => { if (!condition) throw Error('native-tool-denied'); };
function inside(p) {
  const real = fs.realpathSync(p);
  need(real.startsWith('/workspace/node_modules/'));
  return real;
}
function packageManifest(file, name) {
  const real = inside(file);
  const st = fs.lstatSync(real);
  need(st.isFile() && st.size < 1024 * 1024);
  const info = JSON.parse(fs.readFileSync(real, 'utf8'));
  need(info.name === name && info.version === version);
  return real;
}
async function fetchBounded(url, limit) {
  const result = await fetch(url, {redirect:'error', signal:AbortSignal.timeout(90000)});
  need(result.ok && result.body);
  const reader = result.body.getReader();
  const chunks = []; let bytes = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      bytes += value.length; need(bytes <= limit); chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
  return Buffer.concat(chunks, bytes);
}
function checksum(raw, expectedPath) {
  // CDN sidecars use sha256sum format: hash, two spaces, ./target/file.
  // The local cache sidecar remains a bare digest. Never use metadata as a path.
  need(raw.length > 0 && raw.length <= 256 && raw.every(b => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)));
  const value = raw.toString('ascii').replace(/\r?\n$/, '');
  const match = /^([a-fA-F0-9]{64})(?:[ \t]+(\*?[^\r\n\t]+))?$/.exec(value);
  need(match && !/[\r\n]/.test(value));
  if (match[2] !== undefined) {
    need(typeof expectedPath === 'string');
    const metadata = match[2].replace(/^\*/, '');
    need(metadata === expectedPath || metadata === './'+expectedPath || metadata === path.basename(expectedPath));
  }
  return match[1].toLowerCase();
}
function verifyBinary(binary, hash) {
  const st = fs.lstatSync(binary);
  need(st.isFile() && !st.isSymbolicLink() && st.size > 0 && st.size <= max && (st.mode & 0o111) !== 0);
  need(digest(fs.readFileSync(binary)) === hash);
  const reported = execFileSync(binary, ['--version'], {timeout:10000,maxBuffer:4096,stdio:['ignore','pipe','ignore']}).toString('utf8');
  need(reported.includes(commit));
}
let nativeStage = 'admission';
(async () => {
  need(process.platform === 'linux' && (mode === 'prepare' || mode === 'check'));
  need(!process.env.DATABASE_URL && !process.env.DIRECT_URL && !process.env.SHADOW_DATABASE_URL);
  nativeStage = 'package-identity';
  const cli = packageManifest('/workspace/node_modules/prisma/package.json', 'prisma');
  const cliRequire = createRequire(cli);
  const engines = packageManifest(cliRequire.resolve('@prisma/engines/package.json'), '@prisma/engines');
  const engineRequire = createRequire(engines);
  const platformManifest = packageManifest(engineRequire.resolve('@prisma/get-platform/package.json'), '@prisma/get-platform');
  const {getBinaryTargetForCurrentPlatform} = createRequire(platformManifest)('./dist/index.js');
  nativeStage = 'platform';
  const target = await getBinaryTargetForCurrentPlatform();
  need(typeof target === 'string' && /^(?:debian|rhel|linux-arm64|linux-arm|linux-musl|linux-musl-arm64)(?:-openssl-(?:1\.0|1\.1|3\.0)\.x)?$/.test(target));
  const binary = path.join(path.dirname(engines),'schema-engine-'+target);
  const sidecar = binary+'.zoebuild.sha256';
  if (mode === 'prepare') {
    const url = 'https://binaries.prisma.sh/all_commits/'+commit+'/'+target+'/schema-engine';
    nativeStage = 'checksum-download';
    const [compressedHash,uncompressedHash] = await Promise.all([fetchBounded(url+'.gz.sha256',256),fetchBounded(url+'.sha256',256)]);
    nativeStage = 'checksum-format';
    const compressedDigest = checksum(compressedHash,target+'/schema-engine.gz');
    const hash = checksum(uncompressedHash,target+'/schema-engine');
    nativeStage = 'binary-download';
    const compressed = await fetchBounded(url+'.gz',64*1024*1024);
    nativeStage = 'compressed-integrity';
    need(digest(compressed) === compressedDigest);
    nativeStage = 'decompressed-integrity';
    const data = gunzipSync(compressed,{maxOutputLength:max});
    need(data.length > 0 && digest(data) === hash);
    // Fresh private install only. No overwrite, chmod or mutation of a sealed
    // layer or an existing package file/hardlink. Cache publication follows.
    nativeStage = 'binary-write';
    fs.writeFileSync(binary,data,{flag:'wx',mode:0o755});
    nativeStage = 'executable-verification';
    verifyBinary(binary,hash);
    nativeStage = 'sidecar-write';
    fs.writeFileSync(sidecar,hash+'\n',{flag:'wx',mode:0o644});
    console.log('ZOEBUILD_PRISMA_NATIVE_ENGINE_PREPARED');
  } else {
    nativeStage = 'offline-verification';
    const st = fs.lstatSync(sidecar); need(st.isFile() && !st.isSymbolicLink() && st.size <= 256);
    verifyBinary(binary,checksum(fs.readFileSync(sidecar)));
    console.log('ZOEBUILD_PRISMA_NATIVE_ENGINE_OFFLINE_READY');
  }
})().catch(()=>{console.error('ZOEBUILD_PRISMA_NATIVE_ENGINE_NOT_READY:'+nativeStage);process.exitCode=1;});
`;

export function trustedPrismaNativeToolCommand(request: Pick<ProductionBuildJobRequestV1,"files">, mode: "prepare" | "check"): readonly string[] | null {
  if (trustedPrismaVersion(request) === null) return null;
  if (mode !== "prepare" && mode !== "check") throw Error("APP_DATABASE_NATIVE_TOOL_OPERATION_DENIED");
  return ["node", "--input-type=commonjs", "-e", PRISMA_NATIVE_TOOL, mode];
}
