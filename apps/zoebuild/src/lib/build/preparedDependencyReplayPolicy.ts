/** Source-token fence for trusted preview-dependency preparation.
 * The caller may permit an equal token ONLY after a successful, authorized
 * dependency bootstrap, which can adopt an exact lock without CAS advancement.
 * A stale/invalid head must never replace the editor or its preview.
 */
export function mayHydratePreparedDependencySource(
  attemptedVersion: number,
  authoritativeVersion: number,
  allowEqualAfterBootstrap = false,
): boolean {
  return Number.isSafeInteger(attemptedVersion) && attemptedVersion > 0 &&
    Number.isSafeInteger(authoritativeVersion) && authoritativeVersion > 0 &&
    (authoritativeVersion > attemptedVersion ||
      (allowEqualAfterBootstrap && authoritativeVersion === attemptedVersion));
}

/** A committed head observed by the owner-scoped task watcher is a different
 * authority from dependency preparation. Zero is a valid unsaved initial
 * application, but never a valid saved head or equal-token bootstrap. The
 * independent authoritative workspace read must be at least as new as the
 * observed commit (it may have advanced while the read was in flight). */
export function mayHydrateObservedSavedHead(
  attemptedVersion: number,
  observedVersion: number,
  authoritativeVersion: number,
): boolean {
  return Number.isSafeInteger(attemptedVersion) && attemptedVersion >= 0 &&
    Number.isSafeInteger(observedVersion) && observedVersion > attemptedVersion &&
    Number.isSafeInteger(authoritativeVersion) && authoritativeVersion >= observedVersion;
}
