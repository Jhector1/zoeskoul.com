import { describe, expect, it } from "vitest";
import { resolvePreviewDependencyCachePolicy as resolve } from "./previewDependencyCachePolicy.js";

const GiB = 1024 ** 3;
describe("ZoeBuild operator dependency cache policy", () => {
  it("preserves existing defaults", () => {
    expect(resolve({}, 10 * GiB)).toEqual({
      maxTotalBytes: 2 * GiB, maxEntries: 24, ttlMs: 86400000,
    });
  });
  it("supports explicit larger capacity and longer retention", () => {
    expect(resolve({
      ZOEBUILD_DEPENDENCY_CACHE_TOTAL_MIB: "8192",
      ZOEBUILD_DEPENDENCY_CACHE_MAX_ENTRIES: "96",
      ZOEBUILD_DEPENDENCY_CACHE_TTL_HOURS: "720",
    }, 20 * GiB)).toEqual({
      maxTotalBytes: 8 * GiB, maxEntries: 96, ttlMs: 30 * 86400000,
    });
  });
  it("rejects explicit cache allocation above the root ceiling", () => {
    expect(() => resolve({ ZOEBUILD_DEPENDENCY_CACHE_TOTAL_MIB: "8192" }, 4 * GiB)).toThrow(/exceeds/);
  });
  it.each(["", "0", "-1", "1.5", "Infinity", "1e9", "999999999999999999999"])("rejects invalid entry count %s", raw => {
    expect(() => resolve({ ZOEBUILD_DEPENDENCY_CACHE_MAX_ENTRIES: raw }, 10 * GiB)).toThrow();
  });
  it("does not permit TTL shorter than the existing safety floor", () => {
    expect(() => resolve({ ZOEBUILD_DEPENDENCY_CACHE_TTL_HOURS: "1" }, 10 * GiB)).toThrow();
  });
});
