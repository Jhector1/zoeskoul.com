import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
/** Editor-only, bounded retry policy. Never retry stale/auth/invalid requests. */
export const THUMBNAIL_INITIAL_DELAY_MS = timing.thumbnail.initialDelayMs;
export const THUMBNAIL_RETRY_DELAYS_MS = timing.thumbnail.retryDelaysMs;
export const THUMBNAIL_MAX_ATTEMPTS = 1 + THUMBNAIL_RETRY_DELAYS_MS.length;
export type ThumbnailStatus = "waiting" | "capturing" | "retrying" | "saved" | "failed";
/** Only an exact saved-revision receipt counts as a completed capture. */
export async function isThumbnailCaptureReceipt(response:Response,sourceVersion:number):Promise<boolean>{
  if(response.status!==200||!response.headers.get("content-type")?.startsWith("application/json"))return false;
  const value:unknown=await response.json().catch(()=>null);
  return !!value&&typeof value==="object"&&"ok" in value&&value.ok===true&&"sourceVersion" in value&&value.sourceVersion===sourceVersion;
}
export function thumbnailRetryDelay(attempts: number, status: number | null, refresh=false): number | null {
  // A lost reply to an explicit replacement may mean the write committed.
  // Only a new explicit refresh may replace it again; automatic captures are immutable.
  if (refresh) return null;
  if (status !== null && status !== 502 && status !== 503 && status !== 504 && status !== 429) return null;
  return THUMBNAIL_RETRY_DELAYS_MS[attempts - 1] ?? null;
}

/** Automatic captures yield to active editing and resume after a quiet period.
 * Explicit dashboard refresh retains its original initial delay. */
export const THUMBNAIL_INTERACTION_QUIET_MS = timing.thumbnail.interactionQuietMs;
export function thumbnailCaptureDelay(input: Readonly<{
  refresh: boolean; paused: boolean; idleMs: number; previewReady?: boolean;
}>): number {
  if (input.paused || input.previewReady === false) return THUMBNAIL_INTERACTION_QUIET_MS;
  const quiet = input.refresh ? THUMBNAIL_INITIAL_DELAY_MS : THUMBNAIL_INTERACTION_QUIET_MS;
  return Math.max(0, quiet - Math.max(0, input.idleMs));
}
