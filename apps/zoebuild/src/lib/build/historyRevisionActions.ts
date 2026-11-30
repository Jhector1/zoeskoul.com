/** Guard history actions using server-advertised capabilities, not a guessed
 * stack name. The API still enforces all source and asset security boundaries.
 */
export function canSwitchHistoryRevision(
  stackId: string, revision: Readonly<{restoreAvailable?:boolean}> | null | undefined,
): boolean {
  if (!revision) return false;
  if (stackId === "react-vite-v1") return true;
  return stackId === "tanstack-start-v1" && revision.restoreAvailable === true;
}

/** Immutable managed R2 history cannot be deleted through the legacy route. */
export function canDeleteHistoryRevision(stackId: string): boolean {
  return stackId === "react-vite-v1";
}

/** A chat bucket is a search hint, not evidence of a completed edit or snapshot. */
export function historyFocusVersion(value: number | null | undefined, currentVersion: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 &&
    value <= currentVersion && value < 999999999 ? value : null;
}

export function focusedHistoryQuery(version: number | null): string {
  return version === null ? "" : `?beforeVersion=${version + 1}`;
}

export function focusedHistoryStatus<T extends {version:number; restoreAvailable?:boolean}>(
  version: number, revisions: readonly T[], activeVersion: number | null, stackId: string,
): "missing" | "current" | "read-only" | "available" {
  const revision = revisions.find(item => item.version === version);
  if (!revision) return "missing";
  if (version === activeVersion) return "current";
  return canSwitchHistoryRevision(stackId, revision) ? "available" : "read-only";
}
