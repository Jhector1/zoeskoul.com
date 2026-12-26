import { dependencyBudget } from "./previewWorkspaceStorage.js";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { ATTESTATION_WORKER } from "./runtimeDependencyTreeWorker.js";
import type { RuntimeDependencyTreeV1 } from "@zoeskoul/build-executor-contracts";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { env } from "../../lib/env.js";
import { attestVerityTree, type VerityResult } from "./previewDependencyVerity.js";
import { trustedDependencyLayerBind } from "./trustedDependencyLayerMount.js";
import { reserveWorkspaceRootCapacity } from "../workspace/workspacePolicy.js";
import {
  previewObservability,
  type DependencyLayerLookupOutcome,
} from "./previewObservability.js";

/**
 * Content-verified, project-scoped dependency layers in the SAME bind-mounted
 * root seen by the runner and the rootless Docker executor. Only trusted
 * frozen-lockfile/ignore-scripts installs may publish. A sandbox gets one
 * read-only mount, never this directory's writable parent or the runner root.
 */
const MAX_ENTRIES = env.previewDependencyCache.maxEntries;
// TanStack Start + Cloudflare installs can exceed 256 MiB. Keep publication
// bounded, still subject to workspace headroom, symlink safety, and full
// content attestation on every cache acquire. A 2 GiB total retains several
// ~478 MiB project layers without exhausting the shared 10 GiB workspace cap.
const MAX_ITEM_BYTES = dependencyBudget.bytes;
const MAX_TOTAL_BYTES = env.previewDependencyCache.maxTotalBytes;
const MAX_FILES = dependencyBudget.files;
const TTL_MS = env.previewDependencyCache.ttlMs; // exceeds the preview hard lifetime
const MIN_EVICTION_AGE_MS = 75 * 60_000; // survives active previews after service restart
const SCHEMA = "zoebuild-preview-dependency-layer-v1";
const VERITY_SCHEMA = "zoebuild-preview-dependency-layer-verity-v2";
const KEY = /^[a-f0-9]{64}$/;

type Manifest = {
  schema: typeof SCHEMA | typeof VERITY_SCHEMA;
  key: string;
  createdAt: number;
  digest: string;
  bytes: number;
  files: number;
};
type TreeAttestation =
  | Readonly<{ ok: true; tree: Omit<Manifest, "schema" | "key" | "createdAt"> }>
  | Readonly<{ ok: false; reason:
      | "root-unavailable"
      | "file-limit"
      | "byte-limit"
      | "unsafe-link"
      | "external-hardlink"
      | "unsupported-entry"
      | "read-failure" }>;
export type DependencyLayerLease = { nodeModulesDir: string; readonly verifiedLayerIdentity?: string; release(): void; attestRuntimeTree?(): Promise<RuntimeDependencyTreeV1 | null> };
export type DependencyLayerLookup = Readonly<{
  outcome: DependencyLayerLookupOutcome;
  reason?: string;
  verificationMs: number | null;
  lease: DependencyLayerLease | null;
}>;

export function previewDependencyLayerKey(input: Readonly<{
  actorKey: string;
  projectId: string;
  dependencyFingerprint: string;
  command: readonly string[];
  imageId: string;
  installPolicyFingerprint: string;
}>): string {
  return createHash("sha256")
    .update(JSON.stringify([SCHEMA, input.actorKey, input.projectId,
      input.dependencyFingerprint, input.command, input.imageId,
      input.installPolicyFingerprint]))
    .digest("hex");
}

// Global (not per tree or per store) bound on off-thread filesystem work.
// Release a slot only after its worker exits; queue wait is included in verification.
const MAX_ATTESTATION_WORKERS = 2;
let activeAttestationWorkers = 0;
const attestationWaiters: Array<() => void> = [];
async function reserveAttestationWorker(): Promise<() => void> {
  if (activeAttestationWorkers < MAX_ATTESTATION_WORKERS) activeAttestationWorkers++;
  else await new Promise<void>(resolve => attestationWaiters.push(resolve));
  return () => {
    const next = attestationWaiters.shift();
    if (next) next(); else activeAttestationWorkers--;
  };
}

function validateAttestation(value: unknown): TreeAttestation {
  if (value && typeof value === "object") {
    const a = value as TreeAttestation;
    if (a.ok === true && a.tree && typeof a.tree.digest === "string" && KEY.test(a.tree.digest) &&
        Number.isSafeInteger(a.tree.bytes) && a.tree.bytes >= 0 && a.tree.bytes <= MAX_ITEM_BYTES &&
        Number.isSafeInteger(a.tree.files) && a.tree.files >= 0 && a.tree.files <= MAX_FILES)
      return a;
    if (a.ok === false && ["root-unavailable", "file-limit", "byte-limit", "unsafe-link",
      "external-hardlink", "unsupported-entry", "read-failure"].includes(a.reason)) return a;
  }
  return { ok: false, reason: "read-failure" };
}

/** Legacy complete byte scan; existing v1 manifests remain valid. */
async function attestTree(root: string, options: Readonly<{
  allowExternalHardlinks?: boolean;
  metadataOnly?: boolean;
  portableOrder?: boolean;
}> = {}): Promise<TreeAttestation> {
  const release = await reserveAttestationWorker();
  try {
    return await new Promise<TreeAttestation>((resolve) => {
      let result: TreeAttestation = { ok: false, reason: "read-failure" };
      let failed = false;
      const worker = new Worker(ATTESTATION_WORKER, {
        eval: true, execArgv: [], env: {},
        workerData: { root, options, maxBytes: MAX_ITEM_BYTES, maxFiles: MAX_FILES },
        resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 },
      });
      // Request termination after ten minutes; never accept a timed-out worker.
      // A blocked kernel filesystem call may delay termination and slot release.
      const timeout = setTimeout(() => { failed = true; void worker.terminate().catch(() => undefined); }, 10 * 60_000);
      worker.once("message", (value: unknown) => { result = validateAttestation(value); });
      worker.once("error", () => { failed = true; });
      worker.once("exit", (code) => {
        clearTimeout(timeout);
        resolve(!failed && code === 0 ? result : { ok: false, reason: "read-failure" });
      });
    });
  } catch { return { ok: false, reason: "read-failure" }; }
  finally { release(); }
}

// Share the existing global filesystem-work limit with the kernel helper.
async function verityTree(root: string, key: string, mode: "seal" | "verify"): Promise<VerityResult> {
  const release = await reserveAttestationWorker();
  try { return await attestVerityTree(root, key, mode); }
  finally { release(); }
}

// Only a fixed, image-owned GNU coreutils executable is eligible. On macOS
// and other images retain the original Node copy. Never retry a failed copy
// into a partially populated destination; publication will discard staging.
const runCopyTool = promisify(execFile);
const COPY_TOOL = "/bin/cp";
const COPY_ENV = { PATH: "/usr/bin:/bin", LC_ALL: "C" };
let nativeCopySupport: Promise<boolean> | undefined;
function supportsNativeDetachedCopy(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(false);
  return nativeCopySupport ??= runCopyTool(COPY_TOOL, ["--version"], {
    env: COPY_ENV, timeout: 2_000, killSignal: "SIGKILL", maxBuffer: 4096,
  }).then(({stdout}) => stdout.startsWith("cp (GNU coreutils)"), () => false);
}

async function cloneInstalledDependencyTree(source: string, cloned: string): Promise<void> {
  if (await supportsNativeDetachedCopy()) {
    // Caller has already checked the private, quiescent installed source and
    // reserved prospective capacity. Destination is fresh private staging.
    // Do not preserve hardlinks, dereference symlinks, or copy ownership/xattrs.
    // The existing detached-tree full-byte attestation remains authoritative.
    await runCopyTool(COPY_TOOL, ["-R", "-P", "--preserve=mode",
      "--no-preserve=links,ownership,xattr", "--reflink=auto", "--", source, cloned], {
      env: COPY_ENV, timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 4096,
    });
    return;
  }
  await fs.cp(source, cloned, {
    recursive: true, force: false, errorOnExist: true,
    verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE,
  });
}

/** Docker is authoritative after a process restart. Include stopped/created
 * containers and unlabelled survivors. A missing inspect result, daemon error
 * or ambiguous bind source is not proof of absence. The dedicated pool has
 * one creator and the store pins the key throughout enumeration and removal. */
async function referencedByContainer(directory:string){
  const {docker}=await import("../docker/dockerClient.js");
  const overlaps=(source:string)=>{
    if(!path.isAbsolute(source))throw Error("DEPENDENCY_MOUNT_SOURCE_UNKNOWN");
    const mount=path.resolve(source);
    return mount===directory||mount.startsWith(directory+path.sep)||
      directory.startsWith(mount===path.sep?mount:mount+path.sep);
  };
  for(const row of await docker.listContainers({all:true})){
    const info=await docker.getContainer(row.Id).inspect();
    if(info.Id!==row.Id||!Array.isArray(info.Mounts))throw Error("DEPENDENCY_MOUNTS_UNKNOWN");
    for(const mount of info.Mounts){
      if(mount.Type==="bind"&&overlaps(mount.Source))return true;
    }
    // Also cover a created container whose configured bind is not live yet.
    for(const bind of info.HostConfig.Binds??[]){
      const source=bind.split(":")[0]!;
      if(source.startsWith("/")&&overlaps(source))return true;
    }
    for(const mount of info.HostConfig.Mounts??[]){
      if(mount.Type==="bind"&&overlaps(mount.Source!))return true;
    }
  }
  return false;
}

export class PreviewDependencyLayerStore {
  private readonly leases = new Map<string, number>();
  private readonly removing = new Set<string>();
  private readonly verifying = new Map<string, number>();
  private readonly root: string;
  private readonly workspaceRoot: string;
  private readonly publishVerity: boolean;
  private readonly now: () => number;
  private readonly reserveCapacity: (root: string, additionalBytes: number) =>
    Promise<void | (()=>void)>;
  private readonly verificationFlights=new Map<string,Promise<Awaited<ReturnType<PreviewDependencyLayerStore["verified"]>>>>();
  private readonly activeStaging = new Set<string>();
  private publicationTail: Promise<void> = Promise.resolve();
  private publicationsPending = 0;
  private lookups = 0;
  private hits = 0;
  private misses = 0;
  private rejected = 0;
  private unavailable = 0;
  private corrupt = 0;
  private publishAttempts = 0;
  private published = 0;
  private publishSkipped = 0;
  constructor(
    workspaceRoot: string = env.workspaceRoot,
    options: Readonly<{
      now?: () => number;
      reserveCapacity?: (root: string, additionalBytes: number) => Promise<void | (()=>void)>;
    }> = {},
  ) {
    this.workspaceRoot = workspaceRoot;
    // Explicit opt-in, only the ZoeBuild execution pool. Turning publication
    // off does not allow an existing v2 layer to downgrade its verification.
    this.publishVerity = process.env.RUNNER_EXECUTION_POOL === "zoebuild" &&
      process.env.ZOEBUILD_DEPENDENCY_VERITY_PUBLISH_ENABLED === "1";
    this.root = path.join(workspaceRoot, ".zoebuild-preview-dependency-layers-v1");
    this.now = options.now ?? Date.now;
    this.reserveCapacity = options.reserveCapacity ?? reserveWorkspaceRootCapacity;
  }

  private entry(key: string): string {
    if (!KEY.test(key)) throw new Error("Invalid dependency layer key.");
    return path.join(this.root, key);
  }

  private async rootReady(onError?: (reason:string)=>void): Promise<boolean> {
    try {
      const parent = await fs.realpath(path.dirname(this.root));
      if (!path.isAbsolute(parent)) return false;
      await fs.mkdir(this.root, { recursive: true, mode: 0o711 });
      const state = await fs.lstat(this.root);
      if (!state.isDirectory() || state.isSymbolicLink()) return false;
      // A traverse-only parent is needed by the rootless Docker daemon for a
      // nested read-only bind. A preview never receives this parent as a mount.
      await fs.chmod(this.root, 0o711);
      return true;
    } catch (error) { onError?.((error as NodeJS.ErrnoException).code ?? "root-io"); return false; }
  }

  private async manifest(key: string): Promise<Manifest | null> {
    try {
      const dir = this.entry(key);
      const s = await fs.lstat(dir);
      if (!s.isDirectory() || s.isSymbolicLink()) return null;
      const meta = await fs.lstat(path.join(dir, "manifest.json"));
      if (!meta.isFile() || meta.isSymbolicLink() || meta.size > 1000) return null;
      const parsed: unknown = JSON.parse(await fs.readFile(path.join(dir, "manifest.json"), "utf8"));
      if (!parsed || typeof parsed !== "object") return null;
      const m = parsed as Manifest;
      if ((m.schema !== SCHEMA && m.schema !== VERITY_SCHEMA) || m.key !== key ||
          !Number.isSafeInteger(m.createdAt) || m.createdAt > this.now() ||
          typeof m.digest !== "string" || !KEY.test(m.digest) || !Number.isSafeInteger(m.bytes) ||
          m.bytes < 0 || m.bytes > MAX_ITEM_BYTES ||
          !Number.isSafeInteger(m.files) || m.files < 0 || m.files > MAX_FILES) return null;
      return m;
    } catch (error) {
      if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return null;
    }
  }

  private async verified(key: string): Promise<Readonly<{
    outcome: DependencyLayerLookupOutcome;
    reason?: string;
    manifest: Manifest | null;
    verificationMs: number | null;
  }>> {
    const m = await this.manifest(key);
    if (!m) {
      const exists = await fs.lstat(this.entry(key)).catch(error => { if(error.code==="ENOENT")return null; throw error; });
      return { outcome: exists ? "corrupt" : "miss", manifest: null, verificationMs: null };
    }
    if (this.now() - m.createdAt > TTL_MS)
      return { outcome: "rejected", reason:"expired", manifest: null, verificationMs: null };
    const startedAt = performance.now();
    const root = path.join(this.entry(key), "node_modules");
    // A sealed manifest is always verified with the sealed algorithm. An
    // unsupported helper, missing seal or digest mismatch is corruption.
    const attestation = m.schema === VERITY_SCHEMA
      ? await verityTree(root, key, "verify").then(r => r.status === "ok"
        ? { ok: true as const, tree: r.tree } : { ok: false as const })
      : await attestTree(root);
    const verificationMs = performance.now() - startedAt;
    if (!attestation.ok || attestation.tree.digest !== m.digest ||
        attestation.tree.bytes !== m.bytes || attestation.tree.files !== m.files)
      return { outcome: "corrupt", manifest: null, verificationMs };
    return { outcome: "hit", manifest: m, verificationMs };
  }

  /** Coalesce only overlapping verification of the exact immutable-key path.
   * The completed result is never cached: every later acquire still performs
   * an integrity scan, so tampering after the flight is detected. */
  private verifyOncePerFlight(key:string) {
    const active=this.verificationFlights.get(key);
    if(active)return active;
    const created=this.verified(key).finally(()=>{
      if(this.verificationFlights.get(key)===created)this.verificationFlights.delete(key);
    });
    this.verificationFlights.set(key,created);
    return created;
  }

  private async remove(key: string): Promise<boolean> {
    if (this.leases.get(key) || this.verifying.get(key) || this.removing.has(key)) return false;
    this.removing.add(key);
    try {
      // Pin a verification until it fails or becomes a counted lease. Never
      // remove and republish its path between byte attestation and lease issue.
      if (this.leases.get(key) || this.verifying.get(key)) return false;
      const dir = this.entry(key);
      if(await referencedByContainer(dir)){
        console.warn("REGISTERED_LAYER_MOUNTED",{key,action:"Reconcile surviving pool containers before retry"});
        return false;
      }
      const st = await fs.lstat(dir).catch(() => null);
      if (st && !st.isDirectory()) { await fs.unlink(dir); return true; }
      if (st?.isDirectory()) await fs.rm(dir, { recursive: true, force: true });
      return Boolean(st);
    } finally {
      this.removing.delete(key);
    }
  }

  /** Reclaim old entries without touching any mounted by a live preview. */
  private async sweep(excludeKey: string, incomingBytes: number): Promise<void> {
    const entries: { key: string; createdAt: number; bytes: number }[] = [];
    for (const name of await fs.readdir(this.root)) {
      if (/^\.pending-[0-9a-f-]{36}$/i.test(name)) {
        if (this.activeStaging.has(name)) continue;
        const pending = path.join(this.root, name);
        const info = await fs.lstat(pending).catch(() => null);
        if (info && !info.isSymbolicLink() &&
            this.now() - info.mtimeMs > MIN_EVICTION_AGE_MS) {
          try {
            if(await referencedByContainer(pending))continue;
            await fs.rm(pending, { recursive: true, force: true });
            previewObservability.recordDependencyLayerCleanup("evicted");
          } catch {
            previewObservability.recordDependencyLayerCleanup("failed");
          }
        }
        continue;
      }
      if (!KEY.test(name)) continue;
      const m = await this.manifest(name);
      if (!m) {
        // Never delete a possibly mounted dependency tree immediately after
        // another runner process recreated/crashed. Quarantine until older
        // than the maximum preview lifetime even when metadata is invalid.
        const info = await fs.lstat(this.entry(name)).catch(() => null);
        if (name !== excludeKey && info &&
            this.now() - info.mtimeMs > MIN_EVICTION_AGE_MS) {
          try {
            if (await this.remove(name)) previewObservability.recordDependencyLayerCleanup("evicted");
          } catch { previewObservability.recordDependencyLayerCleanup("failed"); }
        }
        continue;
      }
      if (this.now() - m.createdAt > TTL_MS) {
        if (name !== excludeKey && this.now() - m.createdAt > MIN_EVICTION_AGE_MS) {
          try {
            if (await this.remove(name)) {
              previewObservability.recordDependencyLayerCleanup("evicted");
              continue;
            }
          } catch { previewObservability.recordDependencyLayerCleanup("failed"); }
        }
        // A surviving expired layer still occupies capacity (for example,
        // while leased). Only the expired replacement target is projected out.
        if (name === excludeKey) continue;
      }
      entries.push({ key: name, createdAt: m.createdAt, bytes: m.bytes });
    }
    entries.sort((a, b) => a.createdAt - b.createdAt || a.key.localeCompare(b.key));
    let bytes = entries.reduce((n, e) => n + e.bytes, 0);
    let count = entries.length;
    for (const e of entries) {
      if (count < MAX_ENTRIES && bytes + incomingBytes <= MAX_TOTAL_BYTES) break;
      if (e.key === excludeKey || this.leases.get(e.key) ||
          this.now() - e.createdAt < MIN_EVICTION_AGE_MS) continue;
      try {
        if (await this.remove(e.key)) {
          previewObservability.recordDependencyLayerCleanup("evicted");
          bytes -= e.bytes;
          count--;
        }
      } catch { previewObservability.recordDependencyLayerCleanup("failed"); }
    }
  }

  private lease(key: string, issued: Manifest): DependencyLayerLease {
    this.leases.set(key, (this.leases.get(key) ?? 0) + 1);
    previewObservability.recordDependencyLayerLease("acquire");
    let released = false;
    return {
      nodeModulesDir: path.join(this.entry(key), "node_modules"),
      verifiedLayerIdentity: createHash("sha256").update(JSON.stringify([issued.schema,key,issued.digest,issued.bytes,issued.files])).digest("hex"),
      // Lease pins the layer until smoke and this full-byte attestation finish.
      // A verity manifest is not itself a portable digest: use the same byte
      // algorithm on both sealed and non-sealed layers for the release identity.
      attestRuntimeTree: async () => {
        if (released) return null;
        const checked = await this.verified(key);
        const current = checked.manifest;
        if (released || checked.outcome !== "hit" || !current ||
            current.schema !== issued.schema || current.digest !== issued.digest ||
            current.bytes !== issued.bytes || current.files !== issued.files) return null;
        const tree = await attestTree(path.join(this.entry(key), "node_modules"), {portableOrder:true});
        if (released || !tree.ok || tree.tree.bytes <= 0 || tree.tree.files <= 0) return null;
        return {format:"zoebuild-dependency-tree-v1",treeSha256:tree.tree.digest,
          treeBytes:tree.tree.bytes,treeEntries:tree.tree.files};
      },
      release: () => {
        if (released) return;
        released = true;
        const remaining = (this.leases.get(key) ?? 1) - 1;
        if (remaining) this.leases.set(key, remaining);
        else this.leases.delete(key);
        previewObservability.recordDependencyLayerLease("release");
      },
    };
  }

  async lookup(key: string): Promise<DependencyLayerLookup> {
    const startedAt = performance.now();
    this.lookups += 1;
    if (!KEY.test(key)) {
      this.rejected += 1;
      const durationMs = performance.now() - startedAt;
      previewObservability.recordDependencyLayerLookup("rejected", durationMs, null);
      return { outcome: "rejected", verificationMs: null, lease: null };
    }
    let reason = "unsafe-cache-root";
    if (!await this.rootReady(code=>{reason=code;})) {
      this.unavailable += 1;
      const durationMs = performance.now() - startedAt;
      previewObservability.recordDependencyLayerLookup("unavailable", durationMs, null);
      return { outcome: "unavailable", reason, verificationMs: null, lease: null };
    }
    if (this.removing.has(key)) {
      this.misses += 1;
      previewObservability.recordDependencyLayerLookup("miss", performance.now() - startedAt, null);
      return { outcome: "miss", verificationMs: null, lease: null };
    }
    this.verifying.set(key, (this.verifying.get(key) ?? 0) + 1);
    try {
      const verified = await this.verifyOncePerFlight(key);
      if (verified.outcome !== "hit") {
        this.misses += 1;
        if (verified.outcome === "rejected") this.rejected += 1;
        if (verified.outcome === "corrupt") this.corrupt += 1;
        const durationMs = performance.now() - startedAt;
        previewObservability.recordDependencyLayerLookup(
          verified.outcome, durationMs, verified.verificationMs,
        );
        return { outcome: verified.outcome, ...(verified.reason?{reason:verified.reason}:{}), verificationMs: verified.verificationMs, lease: null };
      }
      if (this.removing.has(key)) {
        this.misses += 1;
        const durationMs = performance.now() - startedAt;
        previewObservability.recordDependencyLayerLookup(
          "miss", durationMs, verified.verificationMs,
        );
        return { outcome: "miss", verificationMs: verified.verificationMs, lease: null };
      }
      if (!verified.manifest) throw new Error("Verified dependency manifest missing.");
      this.hits += 1;
      const durationMs = performance.now() - startedAt;
      previewObservability.recordDependencyLayerLookup("hit", durationMs, verified.verificationMs);
      return { outcome: "hit", verificationMs: verified.verificationMs, lease: this.lease(key, verified.manifest) };
    } catch (error) {
      if(!(error as NodeJS.ErrnoException)?.code)throw error;
      this.unavailable++;
      previewObservability.recordDependencyLayerLookup("unavailable",performance.now()-startedAt,null);
      return {outcome:"unavailable",reason:(error as NodeJS.ErrnoException).code??"verification-error",verificationMs:null,lease:null};
    } finally {
      const count = (this.verifying.get(key) ?? 1) - 1;
      if (count) this.verifying.set(key, count); else this.verifying.delete(key);
    }
  }

  async acquire(key: string): Promise<DependencyLayerLease | null> {
    return (await this.lookup(key)).lease;
  }

  /**
   * A cold sandbox install may be owned by a rootless user namespace and use
   * hardlinks into its private pnpm store. Do NOT chmod or mutate that tree.
   * Copy ONCE to a runner-owned staging dir (CoW when supported), verify all
   * bytes/links again, then publish atomically. Warm previews only verify and
   * mount the shared tree RO; they never copy it into the workspace.
   *
   * The original install remains private to the first preview and is cleaned
   * up with that workspace. Failed publication must never break that preview.
   */
  async publish(key: string, workspaceDir: string): Promise<DependencyLayerLease | null> {
    return this.enqueuePublication(key, workspaceDir);
  }

  /** Native previews may proceed only after the installed source is no longer
   * read by the publisher. The detached staging tree remains private until
   * complete attestation and atomic rename. Never queue optional source copies
   * behind another publication: keep using the authorized private install.
   * Completion is non-rejecting and owns the eventual cache lease. */
  async stageForPublication(key: string, workspaceDir: string): Promise<{
    completion: Promise<"published" | "skipped">;
  }> {
    if (this.publicationsPending > 0) {
      this.publishAttempts += 1;
      this.publishSkipped += 1;
      previewObservability.recordDependencyLayerPublication("skipped", 0);
      console.info("RUNNER React preview dependency layer publication", {result:"skipped",reason:"publisher-busy"});
      return {completion:Promise.resolve("skipped")};
    }
    let sourceReleased!: () => void;
    const sourceBarrier = new Promise<void>(resolve => { sourceReleased = resolve; });
    const completion = this.enqueuePublication(key, workspaceDir, sourceReleased)
      .then(lease => {
        if (!lease) return "skipped" as const;
        lease.release();
        return "published" as const;
      }, () => {
        console.info("RUNNER React preview dependency layer publication", {result:"skipped",reason:"publication-error"});
        return "skipped" as const;
      }).finally(sourceReleased);
    await sourceBarrier;
    return {completion};
  }

  private async enqueuePublication(key: string, workspaceDir: string,
    sourceDetached?: () => void): Promise<DependencyLayerLease | null> {
    this.publicationsPending += 1;
    const prior = this.publicationTail;
    let release!: () => void;
    this.publicationTail = new Promise<void>(resolve => { release = resolve; });
    try {
      await previewObservability.measureStartupDetail("publication_queue", () => prior);
      return await this.publishExclusive(key, workspaceDir, sourceDetached);
    } finally {
      this.publicationsPending -= 1;
      release();
    }
  }

  /** Serialize capacity reservation, eviction, copy, and rename in the one
   * active Runner process so concurrent misses cannot jointly overcommit disk. */
  private async publishExclusive(
    key: string,
    workspaceDir: string,
    sourceDetached?: () => void,
  ): Promise<DependencyLayerLease | null> {
    const startedAt = performance.now();
    this.publishAttempts += 1;
    const skip = (reason: string, code?: string) => {
      this.publishSkipped += 1;
      previewObservability.recordDependencyLayerPublication(
        "skipped", performance.now() - startedAt,
      );
      console.info("RUNNER React preview dependency layer publication", { result: "skipped", reason, ...(code ? { code } : {}) });
      return null;
    };
    if (!KEY.test(key)) return skip("invalid-key");
    if (!await this.rootReady()) return skip("cache-root-unavailable");
    const source = path.join(workspaceDir, "node_modules");
    // Safety and capacity validation BEFORE using additional storage. This
    // input is private and no longer modified by the trusted install container.
    // External hardlinks are allowed only here, before detachment.
    const inspected = await previewObservability.measureStartupDetail("source_inspect", () =>
      attestTree(source, { allowExternalHardlinks: true, metadataOnly: true }));
    if (!inspected.ok) return skip(`source-tree-${inspected.reason}`);
    for (const name of [".vite", ".vite-temp"]) {
      const entry = await fs.lstat(path.join(source, name)).catch(() => null);
      if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) {
        return skip("vite-mount-target-conflict");
      }
    }
    const prior = await previewObservability.measureStartupDetail("publication_lookup", () => this.lookup(key));
    if (prior.outcome==="unavailable") return skip("lookup-unavailable",prior.reason);
    const existing = prior.lease;
    if (existing) {
      this.publishSkipped += 1;
      previewObservability.recordDependencyLayerPublication(
        "skipped", performance.now() - startedAt,
      );
      return existing;
    }
    if (this.leases.get(key) || this.verifying.get(key) || this.removing.has(key)) {
      return skip("layer-in-use");
    }
    await previewObservability.measureStartupDetail("publication_sweep", () => this.sweep(key, inspected.tree.bytes)).catch(() => undefined);
    const published = (await Promise.all((await fs.readdir(this.root))
      .filter(name => KEY.test(name)).map(name => this.manifest(name)))).filter((m): m is Manifest => m !== null);
    // Capacity is the projected published inventory, not old target + new
    // target. Keep the old directory until detached attestation succeeds.
    // The unchanged workspace reservation still covers the full extra copy
    // while both exist; final removal still requires no lease/verification.
    const projected = published.filter(m => m.key !== key);
    if (projected.length >= MAX_ENTRIES ||
        projected.reduce((sum, m) => sum + m.bytes, 0) + inspected.tree.bytes > MAX_TOTAL_BYTES) {
      return skip("cache-capacity");
    }
    let releaseCapacity:()=>void=()=>{};
    try {
      // Conservative extra headroom for verity Merkle blocks and metadata.
      // Logical layer counts/limits stay unchanged; host free-space checks
      // account for actual allocation on subsequent reservations.
      const overhead = this.publishVerity
        ? inspected.tree.files * 16_384 + Math.ceil(inspected.tree.bytes * 0.04) : 0;
      releaseCapacity=(await this.reserveCapacity(this.workspaceRoot,inspected.tree.bytes + overhead))??(()=>{});
    } catch {
      return skip("disk-headroom");
    }

    const staged = path.join(this.root, `.pending-${randomUUID()}`);
    const stagedName = path.basename(staged);
    const dest = this.entry(key);
    this.activeStaging.add(stagedName);
    try {
      await fs.mkdir(staged, { mode: 0o755 });
      const cloned = path.join(staged, "node_modules");
      // Explicitly detach pnpm's content-addressed hardlinks. Never mount a
      // writable hardlink outside this layer into another preview.
      await previewObservability.measureStartupDetail("dependency_copy", () => cloneInstalledDependencyTree(source, cloned));
      // Copy preserves the source directory mode. A rootless install
      // may have a read-only (0555) node_modules root, so writing .vite
      // mount points into the DETACHED copy would fail with EACCES.
      // Make only our private copy owner-writable; never chmod the source.
      const clonedRoot = await fs.lstat(cloned);
      if (!clonedRoot.isDirectory() || clonedRoot.isSymbolicLink()) {
        return skip("detached-tree-invalid");
      }
      await fs.chmod(cloned, (clonedRoot.mode & 0o777) | 0o700);
      for (const name of [".vite", ".vite-temp"]) {
        await fs.mkdir(path.join(cloned, name), { recursive: true, mode: 0o755 });
      }
      // Source is no longer accessed below this boundary. The preview may
      // now write or delete its own workspace; the reserved private staging
      // tree is independent and cannot be acquired before verification.
      sourceDetached?.();
      // This scan rejects any hardlink that survived the copy and symlinks
      // that now escape the copied tree. A digest covers *actual* bytes.
      const sealed = this.publishVerity
        ? await previewObservability.measureStartupDetail("detached_attestation", () => verityTree(cloned, key, "seal"))
        : { status: "unsupported" as const };
      if (sealed.status === "invalid") return skip("detached-verity-invalid", sealed.code);
      let manifest: Manifest;
      if (sealed.status === "ok") {
        manifest = { schema: VERITY_SCHEMA, key, createdAt: this.now(), ...sealed.tree };
      } else {
        // Only the pre-seal capability probe may select the legacy path.
        const tree = await previewObservability.measureStartupDetail("detached_attestation", () => attestTree(cloned));
        if (!tree.ok) return skip(`detached-tree-${tree.reason}`);
        manifest = { schema: SCHEMA, key, createdAt: this.now(), ...tree.tree };
      }
      await fs.writeFile(path.join(staged, "manifest.json"), JSON.stringify(manifest), {
        mode: 0o644, flag: "wx",
      });
      if (await fs.lstat(dest).catch(() => null)) {
        // An old writer can finish the same content concurrently. Only
        // replace an unleased invalid entry; never alter a mounted layer.
        const latest = await this.lookup(key);
        if (latest.outcome==="unavailable") return skip("lookup-unavailable",latest.reason);
        const winner = latest.lease;
        if (winner) {
          this.publishSkipped += 1;
          previewObservability.recordDependencyLayerPublication(
            "skipped", performance.now() - startedAt,
          );
          return winner;
        }
        if (this.leases.get(key)) return skip("layer-in-use");
        if (!await this.remove(key)) return skip("layer-in-use");
      }
      await fs.rename(staged, dest);
      this.published += 1;
      previewObservability.recordDependencyLayerPublication(
        "published", performance.now() - startedAt,
      );
      return this.lease(key, manifest);
    } catch (error: unknown) {
      const code = typeof error === "object" && error !== null && "code" in error &&
        typeof error.code === "string" ? error.code : "unclassified";
      console.info("RUNNER React preview dependency layer publication", {
        result: "skipped", reason: "staging-failed", code,
      });
      this.publishSkipped += 1;
      previewObservability.recordDependencyLayerPublication(
        "skipped", performance.now() - startedAt,
      );
      return null;
    } finally {
      try {
        await previewObservability.measureStartupDetail("staging_cleanup", () =>
          fs.rm(staged, { force: true, recursive: true })).catch(() => undefined);
      } finally {
        this.activeStaging.delete(stagedName);
        releaseCapacity();
      }
    }
  }

  snapshot() {
    return {
      lookups: this.lookups,
      hits: this.hits,
      misses: this.misses,
      rejected: this.rejected,
      unavailable: this.unavailable,
      corrupt: this.corrupt,
      publishAttempts: this.publishAttempts,
      published: this.published,
      publishSkipped: this.publishSkipped,
      activeKeys: this.leases.size,
      activeLeases: [...this.leases.values()].reduce((sum, count) => sum + count, 0),
      diskBytes: { available: false, reason: "included_in_workspace_root_scan" },
    } as const;
  }

  /** Bounded metadata-only inventory for the authenticated metrics endpoint. */
  async storageSnapshot() {
    if (!await this.rootReady()) return { available: false as const, entries: 0, bytes: 0 };
    let entries = 0;
    let bytes = 0;
    for (const name of await fs.readdir(this.root)) {
      if (!KEY.test(name)) continue;
      const manifest = await this.manifest(name);
      if (!manifest) continue;
      entries += 1;
      bytes += manifest.bytes;
    }
    return { available: true as const, entries, bytes };
  }

  /** Reject unavailable mounts without exposing the private store root. */
  static bind(lease: DependencyLayerLease): string {
    return trustedDependencyLayerBind(lease);
  }
}

export const previewDependencyLayerStore = new PreviewDependencyLayerStore();
