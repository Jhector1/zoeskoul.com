/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_HOSTING_LIMITS } from "./zoebuildResourcePolicy";

describe("canonical ZoeBuild resource policy", () => {
  it("requires a matching versioned managed binary database constraint", () => {
    const migrations = new URL("../../db/prisma/migrations/", import.meta.url);
    const directories = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    const constraint = /(?:ADD\s+)?CONSTRAINT\s+"BuildManagedBinaryUploadIntent_byteLength_check"\s+CHECK\s*\(\s*"byteLength"\s*>\s*0\s+AND\s+"byteLength"\s*<=\s*(\d+)\s*\)/gi;
    let latest: number | undefined;
    for (const directory of directories) {
      const sql = readFileSync(new URL(`${directory}/migration.sql`, migrations), "utf8");
      for (const match of sql.matchAll(constraint)) latest = Number(match[1]);
    }
    expect(latest, "Add a new matching migration; do not rewrite deployed migrations").toBe(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes);
  });

  it("keeps publication artifact admission within the encoded object budget", () => {
    const limits = ZOEBUILD_HOSTING_LIMITS;
    expect(limits.publicationArtifactFileBytes).toBeLessThanOrEqual(limits.publicationArtifactTotalBytes);
    expect(limits.publicationObjectBytes).toBeGreaterThan(Math.ceil(limits.publicationArtifactTotalBytes / 3) * 4);
  });

  it("keeps decoded workspace admission within transport capacity", () => {
    const limits = ZOEBUILD_PROJECT_LIMITS;
    expect(limits.maxBinaryFileBytes).toBeLessThanOrEqual(limits.maxWorkspaceBytes);
    expect(limits.maxTextFileBytes).toBeLessThanOrEqual(limits.maxWorkspaceBytes);
    expect(limits.maxManagedBinaryFiles).toBeLessThanOrEqual(limits.maxFiles);
    expect(limits.maxFiles).toBeLessThanOrEqual(limits.maxNodes);
    expect(limits.maxTransportBodyBytes).toBeGreaterThan(Math.ceil(limits.maxWorkspaceBytes / 3) * 4);
  });
});
