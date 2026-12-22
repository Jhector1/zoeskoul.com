import { describe, expect, it } from "vitest";
import { parseDetachedTanstackBuildRequest, parseTrustedBuildJobRequest, ZOEBUILD_PROJECT_LIMITS as limits } from "./index";

const base = { protocolVersion: 1, operation: "production-build", buildProjectId: "capacity-test",
  sourceVersion: 1, stackId: "tanstack-start-v1", templateId: "tanstack-start-v1",
  files: [{ path: "package.json", content: "{}" }, { path: "pnpm-lock.yaml", content: "lockfileVersion: '9.0'" }] };
const detached = { ...base, transport: "detached-media-v1", binaryManifest: [] };
const media = (i: number) => ({ path: `public/images/${i}.png`, mimeType: "image/png", sizeBytes: 1, checksum: `sha256:${"a".repeat(64)}` });

describe("canonical large project admission", () => {
  it("admits a text file at the canonical byte limit and refuses one byte more", () => {
    const content = "a".repeat(limits.maxTextFileBytes);
    expect(parseTrustedBuildJobRequest({ ...base, files: [...base.files, { path: "src/large.ts", content }] }).files).toHaveLength(3);
    expect(() => parseTrustedBuildJobRequest({ ...base, files: [...base.files, { path: "src/large.ts", content: content + "a" }] })).toThrow(/per-file byte limit/);
  });

  it("admits the complete file and binary manifest budgets without quadratic path scans", () => {
    const binaryManifest = Array.from({ length: limits.maxManagedBinaryFiles }, (_, i) => media(i));
    const files = [...base.files, ...Array.from({ length: limits.maxFiles - binaryManifest.length - base.files.length }, (_, i) => ({ path: `src/page-${i}.tsx`, content: "" }))];
    const result = parseDetachedTanstackBuildRequest({ ...detached, files, binaryManifest });
    expect(result.files.length + result.binaryManifest.length).toBe(limits.maxFiles);
    expect(result.binaryManifest).toHaveLength(limits.maxManagedBinaryFiles);
    expect(() => parseDetachedTanstackBuildRequest({ ...detached, files: [...files, { path: "src/extra.ts", content: "" }], binaryManifest })).toThrow();
    expect(() => parseDetachedTanstackBuildRequest({ ...detached, binaryManifest: [...binaryManifest, media(binaryManifest.length)] })).toThrow();
  });

  it("rejects ancestor conflicts regardless of ordering and case", () => {
    const a = { path: "src/ancestor", content: "" };
    const b = { path: "SRC/ANCESTOR/child.ts", content: "" };
    for (const pair of [[a, b], [b, a]]) {
      expect(() => parseDetachedTanstackBuildRequest({ ...detached, files: [...base.files, ...pair] })).toThrow(/Conflicting detached source path/);
    }
    expect(() => parseDetachedTanstackBuildRequest({ ...detached, files: [...base.files, { path: "public/images", content: "" }], binaryManifest: [media(1)] })).toThrow(/Conflicting detached source path/);
  });
});
