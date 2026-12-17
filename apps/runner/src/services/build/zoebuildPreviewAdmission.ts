import { lstatSync } from "node:fs";
import { dirname } from "node:path";

// Operator-mounted directory, read-only inside the Runner. Never mount this
// directory into customer executors. Missing marker means CLOSED.
export const ZOEBUILD_ADMISSION_MARKER = "/run/zoebuild-preview-admission/open";
export class ZoebuildPreviewMaintenanceError extends Error {
  constructor() { super("ZoeBuild preview admission is closed."); this.name = "ZoebuildPreviewMaintenanceError"; }
}

/** Missing or unsafe operator configuration fails closed.
 * No HTTP request can choose the path or change the state. Check on every admission,
 * not at module initialization. Existing operations may finish; cancellation stays open.
 */
export function assertZoebuildPreviewAdmissionOpen(
  marker = ZOEBUILD_ADMISSION_MARKER,
): void {
  try {
    const entry = lstatSync(marker);
    if (entry.isFile() && entry.nlink === 1 && entry.size === 0) return;
  } catch { /* A missing/unreadable marker never permits admission. */ }
  throw new ZoebuildPreviewMaintenanceError();
}

/** Destructive maintenance cleanup requires an intentional closed operator
 * fence, not merely an unreadable/missing mount or a malformed marker. */
export function isZoebuildPreviewMaintenanceRequested(
  marker = ZOEBUILD_ADMISSION_MARKER,
  stat: typeof lstatSync = lstatSync,
): boolean {
  try {
    const directory = stat(dirname(marker));
    if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o777) !== 0o755) return false;
    try { stat(marker); return false; }
    catch (error) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
  } catch { return false; }
}
