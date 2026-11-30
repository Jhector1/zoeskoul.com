/** Editor-only, bounded retry policy. Never retry stale/auth/invalid requests. */
export const THUMBNAIL_INITIAL_DELAY_MS = 12_000;
export const THUMBNAIL_RETRY_DELAYS_MS = [8_000, 20_000] as const;
export const THUMBNAIL_MAX_ATTEMPTS = 1 + THUMBNAIL_RETRY_DELAYS_MS.length;
export type ThumbnailStatus = "waiting" | "capturing" | "retrying" | "saved" | "failed";
export function thumbnailRetryDelay(attempts: number, status: number | null): number | null {
  if (status !== null && status !== 503 && status !== 429) return null;
  return THUMBNAIL_RETRY_DELAYS_MS[attempts - 1] ?? null;
}

/** Automatic captures yield to active editing and resume after a quiet period.
 * Explicit dashboard refresh retains its original initial delay. */
export const THUMBNAIL_INTERACTION_QUIET_MS = 30_000;
export function thumbnailCaptureDelay(input: Readonly<{
  refresh: boolean; paused: boolean; idleMs: number;
}>): number {
  if (input.paused) return THUMBNAIL_INTERACTION_QUIET_MS;
  const quiet = input.refresh ? THUMBNAIL_INITIAL_DELAY_MS : THUMBNAIL_INTERACTION_QUIET_MS;
  return Math.max(0, quiet - Math.max(0, input.idleMs));
}
