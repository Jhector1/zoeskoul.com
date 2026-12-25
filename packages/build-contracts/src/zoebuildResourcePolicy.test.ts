/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ZOEBUILD_PROJECT_LIMITS, ZOEBUILD_HOSTING_LIMITS, ZOEBUILD_RENDERER_LIMITS, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS, ZOEBUILD_PREVIEW_RETENTION, ZOEBUILD_WORKER_RESULT_LIMITS } from "./zoebuildResourcePolicy";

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
    expect(limits.publicationArtifactFileBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes);
    expect(limits.publicationArtifactTotalBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes);
    expect(limits.publicationObjectBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes);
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


it("derives the browser relay from admitted decoded content, without enlarging individual frames",()=>{
  const r=ZOEBUILD_RENDERER_LIMITS,p=ZOEBUILD_PREVIEW_TRANSPORT_LIMITS;
  expect(r.verificationRelayBytes).toBe(ZOEBUILD_HOSTING_LIMITS.publicationArtifactTotalBytes+p.responseBytes);
  expect(r.thumbnailRelayBytes).toBe(ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes+p.responseBytes);
  expect(r.responseBodyBytes).toBe(p.responseBytes);
  expect(r.compiledAssetBytes).toBe(ZOEBUILD_HOSTING_LIMITS.publicationArtifactFileBytes);
  expect(r.compiledAssetChunkBytes).toBe(Math.floor(ZOEBUILD_HOSTING_LIMITS.streamChunkBytes/3)*3);
  expect(r.compiledAssetChunkBytes%3).toBe(0);
  expect(Math.ceil(r.compiledAssetChunkBytes/3)*4+128).toBeLessThan(r.responseFrameBytes);
  expect(r.responseFrameBytes).toBe(p.responseFrameBytes);
  expect(r.responseFrameBytes).toBeGreaterThan(Math.ceil(r.responseBodyBytes/3)*4);
  expect(r.requestFrameBytes).toBeGreaterThan(Math.ceil(r.projectThumbnailJpegBytes/3)*4);
});
it("reserves encoded result and journal overhead rather than a decoded artifact ceiling",()=>{
  const r=ZOEBUILD_WORKER_RESULT_LIMITS;
  expect(r.payloadBytes).toBe(ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes);
  expect(r.payloadBytes).toBeGreaterThan(Math.ceil(ZOEBUILD_HOSTING_LIMITS.publicationArtifactTotalBytes/3)*4);
  expect(r.recordBytes).toBeGreaterThan(r.payloadBytes);
  expect(r.journalBytes).toBeGreaterThan(r.recordBytes);
});

it("keeps one finite development retention policy without changing immutable previews",()=>{
  expect(ZOEBUILD_PREVIEW_RETENTION).toEqual({developmentIdleMs:30*60_000,immutableIdleMs:10*60_000,developmentHardMs:12*60*60_000,immutableHardMs:60*60_000,sweepIntervalMs:60_000});
});
