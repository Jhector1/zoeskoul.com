import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertZoebuildPreviewAdmissionOpen as admit, isZoebuildPreviewMaintenanceRequested, ZoebuildPreviewMaintenanceError } from "./zoebuildPreviewAdmission.js";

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

// Use injected stat evidence so the tests run as non-root on developer Macs.
it("distinguishes intentional closure from an unsafe or missing mount",()=>{
  type Stat=typeof import("node:fs").lstatSync;
  const fixture=(uid:number,mode:number,error:string,markerExists=false)=>((path:string)=>{
    if(path==="/trusted")return {isDirectory:()=>true,uid,mode};
    if(markerExists)return {isFile:()=>true};
    throw Object.assign(new Error("fixture"),{code:error});
  }) as unknown as Stat;
  expect(isZoebuildPreviewMaintenanceRequested("/trusted/open",fixture(0,0o755,"ENOENT"))).toBe(true);
  expect(isZoebuildPreviewMaintenanceRequested("/trusted/open",fixture(1000,0o755,"ENOENT"))).toBe(false);
  expect(isZoebuildPreviewMaintenanceRequested("/trusted/open",fixture(0,0o777,"ENOENT"))).toBe(false);
  expect(isZoebuildPreviewMaintenanceRequested("/trusted/open",fixture(0,0o755,"EACCES"))).toBe(false);
  expect(isZoebuildPreviewMaintenanceRequested("/trusted/open",fixture(0,0o755,"ENOENT",true))).toBe(false);
});
