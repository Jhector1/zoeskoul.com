import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readTanstackWorkerArtifact, TANSTACK_WORKER_ARTIFACT_LIMITS } from "./tanstackWorkerArtifact";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zoe-worker-artifact-"));
  roots.push(root);
  await fs.mkdir(path.join(root, "dist/server"), { recursive: true });
  await fs.mkdir(path.join(root, "dist/client/assets"), { recursive: true });
  await fs.writeFile(path.join(root, "dist/server/server.js"), "export default {fetch:()=>new Response('ok')}\n");
  await fs.writeFile(path.join(root, "dist/client/assets/app.js"), "console.log('hello')");
  return root;
}
describe("TanStack Worker artifact attestation", () => {
  it("attests and labels client/server outputs without calling them static", async () => {
    const root = await fixture();
    const first = await readTanstackWorkerArtifact(root);
    const second = await readTanstackWorkerArtifact(root);
    expect(first).toEqual(second);
    expect(first.type).toBe("node-server-bundle");
    expect(first.entrypoint).toBe("server.js");
    expect(first.files.map((f) => f.path)).toContain("server/server.js");
    expect(first.files.map((f) => f.path)).toContain("client/assets/app.js");
    await fs.writeFile(path.join(root, "dist/server/server.js"), "export default 'changed'");
    expect((await readTanstackWorkerArtifact(root)).sha256).not.toBe(first.sha256);
  });
  it("preserves canonical v1 bytes and digest across chunk boundaries and empty files", async () => {
    const root = await fixture();
    for (const length of [0, 1, 2, 48*1024-1, 48*1024, 48*1024+1, 96*1024+2]) {
      const bytes = Buffer.alloc(length);
      for (let i=0;i<length;i++) bytes[i]=i%251;
      await fs.writeFile(path.join(root,"dist/client/assets",`asset-${length}.bin`), bytes);
    }
    const result=await readTanstackWorkerArtifact(root);
    const digest=createHash("sha256");let total=0;
    for (const file of result.files) {
      const bytes=await fs.readFile(path.join(root,"dist",file.path));
      expect(file.data).toBe(bytes.toString("base64"));
      digest.update(file.path).update("\0").update(bytes).update("\0");total+=bytes.length;
    }
    expect(result.sha256).toBe(digest.digest("hex"));expect(result.totalBytes).toBe(total);
  });
  it("rejects symlinked content or directories", async () => {
    const root = await fixture();
    await fs.symlink(path.join(root, "dist/server/server.js"), path.join(root, "dist/client/assets/leak"));
    await expect(readTanstackWorkerArtifact(root)).rejects.toThrow(/symlink/);
  });
  it("rejects missing server entry and legacy Worker metadata", async () => {
    const root = await fixture();
    await fs.rm(path.join(root, "dist/server/server.js"));
    await expect(readTanstackWorkerArtifact(root)).rejects.toThrow(/entrypoint/);
    await fs.writeFile(path.join(root, "dist/server/server.js"), "x");
    await fs.writeFile(path.join(root, "dist/server/wrangler.json"), "bad-json");
    await expect(readTanstackWorkerArtifact(root)).rejects.toThrow(/Legacy Worker/);
  });
  it("refuses environment credential files in Worker output", async () => {
    const root = await fixture();
    await fs.writeFile(path.join(root, "dist/server/.dev.vars"), "SECRET=test");
    await expect(readTanstackWorkerArtifact(root)).rejects.toThrow(/unsafe path/);
  });
  it("rejects oversized artifacts before reading their bytes", async () => {
    const root = await fixture();
    await fs.truncate(path.join(root, "dist/client/assets/app.js"), TANSTACK_WORKER_ARTIFACT_LIMITS.fileBytes + 1);
    await expect(readTanstackWorkerArtifact(root)).rejects.toThrow(/limits/);
  });
});
