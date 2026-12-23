import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

import { TANSTACK_WORKER_ARTIFACT_LIMITS, type TanstackWorkerArtifactV1 } from "@zoeskoul/build-executor-contracts";
export { TANSTACK_WORKER_ARTIFACT_LIMITS } from "@zoeskoul/build-executor-contracts";
export type { TanstackWorkerArtifactV1 } from "@zoeskoul/build-executor-contracts";

function assertSafeBuildFile(relative: string): void {
  const parts = relative.split("/");
  if (!relative || parts.some((part) => !part || part === "." || part === "..") ||
    relative.includes("\\") || relative.includes("\0") ||
    parts.some((part) => /^\.env(?:\.|$)/i.test(part) ||
      /^\.dev\.vars(?:\.|$)/i.test(part))) {
    throw new Error("TanStack Worker artifact contains an unsafe path.");
  }
}

/**
 * Read a completed isolated build. Never follow symlinks or special files,
 * bound bytes before returning base64, and hash exact paths plus contents.
 * No deployment or Cloudflare account operation occurs here.
 */
export async function readTanstackWorkerArtifact(
  workspaceDir: string,
): Promise<TanstackWorkerArtifactV1> {
  const dist = path.join(workspaceDir, "dist");
  const distInfo = await fs.lstat(dist);
  if (!distInfo.isDirectory() || distInfo.isSymbolicLink()) {
    throw new Error("TanStack Worker build requires a regular dist directory.");
  }
  const collected: Array<{ path: string; absolute: string; size: number; dev: number; ino: number; mtimeMs: number; ctimeMs: number }> = [];
  let totalBytes = 0;
  for (const output of ["server", "client"] as const) {
    const root = path.join(dist, output);
    const rootInfo = await fs.lstat(root);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      throw new Error(`TanStack Worker build requires a regular dist/${output} directory.`);
    }
    const pending = [root];
    while (pending.length) {
      const directory = pending.pop()!;
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        const info = await fs.lstat(absolute);
        if (info.isSymbolicLink()) {
          throw new Error("TanStack Worker artifact must not include symlinks.");
        }
        if (info.isDirectory()) {
          pending.push(absolute);
          continue;
        }
        if (!info.isFile()) {
          throw new Error("TanStack Worker artifact contains an unsupported file type.");
        }
        const relative = `${output}/${path.relative(root, absolute).split(path.sep).join("/")}`;
        assertSafeBuildFile(relative);
        if (info.size > TANSTACK_WORKER_ARTIFACT_LIMITS.fileBytes ||
          totalBytes + info.size > TANSTACK_WORKER_ARTIFACT_LIMITS.totalBytes) {
          throw new Error("TanStack Worker artifact exceeds byte limits.");
        }
        if (collected.length >= TANSTACK_WORKER_ARTIFACT_LIMITS.files) {
          throw new Error("TanStack Worker artifact exceeds file-count limit.");
        }
        totalBytes += info.size;
        collected.push({ path: relative, absolute, size: info.size, dev: info.dev, ino: info.ino,
          mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs });
      }
    }
  }
  const serverEntry = collected.find((item) => item.path === "server/server.js");
  if (!serverEntry || !serverEntry.size) {
    throw new Error("TanStack Worker artifact is missing its executable server entrypoint.");
  }
  if (collected.some(item => item.path === "server/wrangler.json" || item.path === "server/index.js")) {
    throw new Error("Legacy Worker artifact is not a Node server bundle.");
  }
  if (!collected.some((item) => item.path.startsWith("client/") && item.size)) {
    throw new Error("TanStack Worker artifact has no client assets.");
  }
  collected.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const hash = createHash("sha256");
  // Keep only the encoded v1 response, not a second decoded artifact. The
  // chunk size is divisible by three so concatenation is canonical base64.
  const chunkBytes = 48 * 1024;
  const scratch = Buffer.allocUnsafe(chunkBytes);
  const files: TanstackWorkerArtifactV1["files"][number][] = [];
  for (const item of collected) {
    // The caller owns a completed isolated workspace. Refuse final-component
    // symlinks, special files and metadata changes between enumeration/read.
    const handle = await fs.open(item.absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const unchanged = (stat: Awaited<ReturnType<typeof handle.stat>>) =>
      stat.isFile() && stat.size === item.size && stat.dev === item.dev && stat.ino === item.ino &&
      stat.mtimeMs === item.mtimeMs && stat.ctimeMs === item.ctimeMs;
    try {
      if (!unchanged(await handle.stat())) throw new Error("TanStack Worker artifact changed while being collected.");
      hash.update(item.path, "utf8").update("\0");
      const chunks: string[] = [];
      let offset = 0;
      while (offset < item.size) {
        const length = Math.min(chunkBytes, item.size - offset);
        let filled = 0;
        while (filled < length) {
          const { bytesRead } = await handle.read(scratch, filled, length - filled, offset + filled);
          if (!bytesRead) throw new Error("TanStack Worker artifact changed while being collected.");
          filled += bytesRead;
        }
        const bytes = scratch.subarray(0, length);
        hash.update(bytes);
        chunks.push(bytes.toString("base64"));
        offset += length;
      }
      if (!unchanged(await handle.stat())) throw new Error("TanStack Worker artifact changed while being collected.");
      hash.update("\0");
      files.push({ path: item.path, encoding: "base64", data: chunks.join("") });
    } finally { await handle.close(); }
  }
  return {
    type: "node-server-bundle", serverOutputPath: "dist/server",
    assetsOutputPath: "dist/client", entrypoint: "server.js",
    sha256: hash.digest("hex"), totalBytes,
    files,
  };
}
