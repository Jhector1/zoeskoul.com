import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { FileEntry } from "@zoeskoul/code-contracts";
import { env } from "../../lib/env.js";
import {
  assertSafeWorkspacePath,
  normalizeWorkspaceEntries,
  reserveWorkspaceRootCapacity,
  assertWorkspaceRootHasCapacity,
  type NormalizedWorkspaceEntry,
  type WorkspaceSourcePolicy,
  WorkspaceSourceAdmissionError,
} from "./workspacePolicy.js";
import { ensureWorkspaceWritableForShellUser } from "./workspacePermissions.js";
import { ensureManagedWorkspaceDirectory, workspaceFileMode, verifyPrivateWorkspaceRoot } from "./workspaceFilesystemPolicy.js";

export type WorkspaceSyncEntry =
  | (FileEntry & { kind?: "file" })
  | { kind: "directory"; path: string };

// The dedicated ZoeBuild group policy is opt-in; older pools retain their
// accepted behavior until the new rootless identity canary is complete.
const ensureWorkspaceRoot = ensureManagedWorkspaceDirectory;
const ensureWorkspaceDir = ensureManagedWorkspaceDirectory;

async function writeWorkspaceTextFile(abs: string, content: string) {
  await ensureWorkspaceDir(path.dirname(abs));
  await fs.writeFile(abs, content, "utf8");
  await fs.chmod(abs, workspaceFileMode()).catch(() => {});
}

async function writeWorkspaceBinaryFile(abs: string, bytes: Buffer) {
  await ensureWorkspaceDir(path.dirname(abs));
  await fs.writeFile(abs, bytes);
  await fs.chmod(abs, workspaceFileMode()).catch(() => {});
}

async function ensureBashHistory(workspaceDir: string) {
  const historyPath = path.join(workspaceDir, ".bash_history");
  const existing = await fs.lstat(historyPath).catch((error: any) => {
    if (error?.code === "ENOENT") return null;
    throw error;
  });
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error("Unsafe workspace history entry.");
  }
  const handle = await fs.open(historyPath, "a");
  await handle.close();

  await fs.chmod(historyPath, workspaceFileMode()).catch(() => {});
}

export async function ensureWorkspaceRuntimeFiles(
  workspaceDir: string,
  prepareDirs: string[] = [],
) {
  await ensureWorkspaceDir(workspaceDir);
  await ensureBashHistory(workspaceDir);

  for (const dir of prepareDirs) {
    const safe = assertSafeWorkspacePath(dir);
    let parent = workspaceDir;
    for (const part of safe.split("/")) {
      parent = path.join(parent, part);
      const current = await fs.lstat(parent).catch((error: any) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
      if (current && (!current.isDirectory() || current.isSymbolicLink())) {
        throw new Error(`Unsafe workspace runtime directory: ${safe}`);
      }
    }
    await ensureWorkspaceDir(path.join(workspaceDir, safe));
  }
}

async function writeInitialEntries(
  root: string,
  entries: NormalizedWorkspaceEntry[],
) {
  for (const entry of entries) {
    const abs = path.join(root, entry.path);

    if (entry.kind === "directory") {
      await ensureWorkspaceDir(abs);
      continue;
    }

    if (entry.storage === "binary") {
      await writeWorkspaceBinaryFile(abs, entry.bytes);
    } else {
      await writeWorkspaceTextFile(abs, entry.content);
    }
  }
}

export async function createWorkspace(
  files: WorkspaceSyncEntry[],
  options: Readonly<{ onWorkspaceAllocated?: (workspaceDir: string) => Promise<void>; sourcePolicy?: WorkspaceSourcePolicy }> = {},
) {
  const rootBase = env.workspaceRoot;

  // Bounded stage diagnostics; never log source names or contents.
  const started = Date.now();
  let checkpoint = started;
  const timings = {
    rootReadyMs: 0,
    quotaMs: 0,
    normalizeMs: 0,
    workspaceDirMs: 0,
    writeEntriesMs: 0,
    runtimeFilesMs: 0,
    permissionsMs: 0,
  };
  type Stage="root-preparation"|"entry-normalization"|"quota-verification"|
    "journal-allocation"|"directory-creation"|"write-entries"|"runtime-files"|"permissions";
  let stage:Stage="root-preparation";
  let root:string|null=null;
  let allocated=false;
  let releaseCapacity:(()=>void)|null=null;
  try {
    await ensureWorkspaceRoot(rootBase);
    timings.rootReadyMs=Date.now()-checkpoint;checkpoint=Date.now();
    stage="entry-normalization";
    const normalized=normalizeWorkspaceEntries(files??[],{dropRunnerManaged:true, ...(options.sourcePolicy ? {sourcePolicy:options.sourcePolicy} : {})});
    timings.normalizeMs=Date.now()-checkpoint;checkpoint=Date.now();
    // Reserve only normalized source bytes. The root is still reconciled in
    // full; the reservation remains held through writes and cleanup.
    const incomingBytes=normalized.reduce((total,entry)=>total+
      (entry.kind==="file" ? entry.storage==="binary" ? entry.bytes.byteLength :
        Buffer.byteLength(entry.content,"utf8") : 0),0);
    stage="quota-verification";
    if (env.workspaceFilesystemPolicy === "shared-group-v1")
      releaseCapacity=await reserveWorkspaceRootCapacity(rootBase,incomingBytes);
    else await assertWorkspaceRootHasCapacity(rootBase);
    timings.quotaMs=Date.now()-checkpoint;checkpoint=Date.now();
    root=path.join(rootBase,`zoeskoul-run-${crypto.randomUUID()}`);
    // Optional trusted lifecycle hook: durable owner records the future path
    // before the first mkdir, closing the crash/rollback identification gap.
    stage="journal-allocation";
    await options.onWorkspaceAllocated?.(root);
    stage="directory-creation";
    await ensureWorkspaceDir(root);
    allocated=true;
    timings.workspaceDirMs=Date.now()-checkpoint;checkpoint=Date.now();
    stage = "write-entries";
    await writeInitialEntries(root, normalized);
    timings.writeEntriesMs = Date.now() - checkpoint;
    checkpoint = Date.now();
    stage = "runtime-files";
    await ensureWorkspaceRuntimeFiles(root);
    timings.runtimeFilesMs = Date.now() - checkpoint;
    checkpoint = Date.now();
    stage = "permissions";
    await ensureWorkspaceWritableForShellUser(root);
    timings.permissionsMs = Date.now() - checkpoint;
    const totalMs = Date.now() - started;
    if (env.workspaceFilesystemPolicy === "shared-group-v1" || totalMs >= 1000) {
      console.info("RUNNER workspace creation timings", {
        ...timings,
        entries: normalized.length,
        totalMs,
      });
    }
    return root;
  } catch (err) {
    console.warn("RUNNER workspace creation failed", {
      stage,
      category: err instanceof WorkspaceSourceAdmissionError ? err.category : "other",
      elapsedMs: Date.now() - started,
    });
    if(root && allocated)await fs.rm(root,{recursive:true,force:true}).catch(()=>{});
    throw err;
  } finally {releaseCapacity?.();}
}

/** Complete an internally allocated, dependency-only starter workspace AFTER
 * the frozen install container has been removed. No untrusted code has run.
 * The only existing project files must be the exact trusted manifest and lock.
 * Publish a detached layer before adding any project-specific files; even a
 * cache miss/rejection can continue with the first project's private install.
 * Not an HTTP endpoint or generic workspace editing API. */
export async function completeRegisteredStarterWorkspace(input: Readonly<{
  workspaceDir: string;
  files: WorkspaceSyncEntry[];
  trustedFiles: readonly Readonly<{path:string;content:string}>[];
  beforeSource: () => Promise<void>;
  /** Internal verified-cache hit: no local install tree is expected. */
  mountedDependencies?: boolean;
}>): Promise<void> {
  const root = path.resolve(input.workspaceDir);
  if (root !== input.workspaceDir || path.dirname(root) !== path.resolve(env.workspaceRoot) ||
      !/^zoeskoul-run-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(path.basename(root)))
    throw new Error("Invalid registered starter workspace identity.");
  const st = await fs.lstat(root);
  if (!st.isDirectory() || st.isSymbolicLink() || await fs.realpath(root) !== path.join(await fs.realpath(env.workspaceRoot),path.basename(root)))
    throw new Error("Unsafe registered starter workspace.");
  await verifyPrivateWorkspaceRoot(root);
  const expected = new Map(input.trustedFiles.map(file => [file.path,file.content]));
  if (input.trustedFiles.length !== 2 || expected.size !== 2 ||
      !expected.has("package.json") || !expected.has("pnpm-lock.yaml"))
    throw new Error("Invalid registered starter dependency files.");
  // Apply the same complete workspace quotas as the normal initial writer.
  const normalized = normalizeWorkspaceEntries(input.files, {dropRunnerManaged:true, sourcePolicy:"zoebuild-build"});
  if (normalized.some(file => file.kind !== "file" || file.storage !== "text"))
    throw new Error("Registered starter source must be text-only.");
  const remaining = normalized.filter(file => !expected.has(file.path));
  // No path into an installed dependency or runtime-managed tree is eligible.
  // Existing root entries are also rejected: the initial source writer may
  // create new source directories but never follows a pre-existing symlink.
  const allowedRoot = new Set(["package.json","pnpm-lock.yaml","node_modules",".zoebuild-runtime",".bash_history"]);
  for (const entry of await fs.readdir(root)) {
    if (!allowedRoot.has(entry)) throw new Error("Unexpected registered starter workspace entry.");
  }
  for (const file of remaining) {
    if (allowedRoot.has(file.path.split("/")[0]!)) throw new Error("Registered starter source overlaps installed files.");
  }
  for (const [name, content] of expected) {
    const source = normalized.find(file => file.path === name);
    if (source?.kind !== "file" || source.storage !== "text" || source.content !== content)
      throw new Error("Registered starter source dependency mismatch.");
    const handle = await fs.open(path.join(root,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size !== Buffer.byteLength(content,"utf8") ||
          !Buffer.from(content,"utf8").equals(await handle.readFile()))
        throw new Error("Registered starter installed dependency input changed.");
    } finally { await handle.close(); }
  }
  const installed = await fs.lstat(path.join(root,"node_modules")).catch(error => {
    if(input.mountedDependencies && (error as NodeJS.ErrnoException)?.code === "ENOENT")return null;
    throw error;
  });
  if (input.mountedDependencies ? installed !== null : !installed || !installed.isDirectory() || installed.isSymbolicLink())
    throw new Error("Unsafe registered starter installed dependency root.");
  const incoming = remaining.reduce((sum,file) => sum +
    (file.kind === "file" && file.storage === "text" ? Buffer.byteLength(file.content,"utf8") : 0),0);
  let releaseCapacity: (()=>void) | null = null;
  try {
    if (env.workspaceFilesystemPolicy === "shared-group-v1")
      releaseCapacity = await reserveWorkspaceRootCapacity(env.workspaceRoot,incoming);
    else await assertWorkspaceRootHasCapacity(env.workspaceRoot);
    // Hold source headroom before publication so the cache cannot consume
    // storage reserved for the actual preview. No source is written yet.
    await input.beforeSource();
    await writeInitialEntries(root,remaining);
    await ensureWorkspaceWritableForShellUser(root);
  } finally { releaseCapacity?.(); }
}
