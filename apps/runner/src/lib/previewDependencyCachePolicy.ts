/** Operator-owned platform cache settings, never a customer entitlement. */
export function resolvePreviewDependencyCachePolicy(
  values: Readonly<Record<string, string | undefined>>,
  workspaceRootBytes: number,
) {
  const MiB = 1024 * 1024;
  const read = (name: string, fallback: number, min: number, max: number) => {
    const raw = values[name];
    if (raw === undefined) return fallback;
    if (!/^[0-9]+$/.test(raw)) throw new Error(`Invalid ${name}: expected an integer.`);
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      throw new Error(`Invalid ${name}: outside supported range.`);
    }
    return n;
  };
  const totalMiB = read("ZOEBUILD_DEPENDENCY_CACHE_TOTAL_MIB", 2048, 640,
    Math.floor(Number.MAX_SAFE_INTEGER / MiB));
  const maxEntries = read("ZOEBUILD_DEPENDENCY_CACHE_MAX_ENTRIES", 24, 1, 10000);
  const ttlHours = read("ZOEBUILD_DEPENDENCY_CACHE_TTL_HOURS", 24, 24, 24 * 365);
  const maxTotalBytes = totalMiB * MiB;
  // Keep existing defaults compatible with smaller pools; an explicitly
  // expanded cache must fit inside the independently enforced root ceiling.
  if (values.ZOEBUILD_DEPENDENCY_CACHE_TOTAL_MIB !== undefined &&
      maxTotalBytes > workspaceRootBytes) {
    throw new Error("ZOEBUILD_DEPENDENCY_CACHE_TOTAL_MIB exceeds RUNNER_MAX_WORKSPACE_ROOT_BYTES.");
  }
  return Object.freeze({ maxTotalBytes, maxEntries, ttlMs: ttlHours * 60 * 60_000 });
}
