import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertZoebuildPreviewAdmissionOpen as admit, ZoebuildPreviewMaintenanceError } from "./zoebuildPreviewAdmission.js";

describe("ZoeBuild operator-managed preview admission", () => {
  it("observes marker creation/removal without restarting the process", () => {
    const dir = mkdtempSync(join(tmpdir(), "zoebuild-admission-"));
    const marker = join(dir, "open");
    try {
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
      writeFileSync(marker, "");
      expect(() => admit(marker)).not.toThrow();
      unlinkSync(marker);
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
      writeFileSync(marker, "");
      expect(() => admit(marker)).not.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
    expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
  });
  it("rejects nonempty files, symlink, directory and multiply-linked marker", () => {
    const dir = mkdtempSync(join(tmpdir(), "zoebuild-admission-"));
    const marker = join(dir, "open"), other = join(dir, "other");
    try {
      writeFileSync(other, ""); writeFileSync(marker, "unexpected");
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
      unlinkSync(marker); symlinkSync(other, marker);
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
      unlinkSync(marker); linkSync(other, marker);
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
      unlinkSync(marker); mkdirSync(marker);
      expect(() => admit(marker)).toThrow(ZoebuildPreviewMaintenanceError);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
