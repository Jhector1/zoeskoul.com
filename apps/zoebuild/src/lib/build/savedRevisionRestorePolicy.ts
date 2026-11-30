import { isDeepStrictEqual } from "node:util";

/** Hidden immutable source head for a same-stack TanStack history selection. */
export const ORDINARY_HISTORY_RESTORE_NOTE = "ZoeBuild internal ordinary history restore";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

export function hasManagedBinaryRevisionMarker(value: unknown): boolean {
  const meta = record(value);
  return meta !== null && Object.prototype.hasOwnProperty.call(meta, "managedBinaryRevisionDigest");
}

/** Persisted stack evidence only: no inference from a browser or file names. */
function ordinaryTanstackMetadata(settings: unknown, meta: unknown): boolean {
  const saved = record(settings);
  if (!saved) return false;
  const source = record(saved.zoeBuild);
  const revision = record(meta);
  const stacks = [source?.stackId, revision?.stackId].filter(value => value !== undefined);
  const templates = [source?.templateId, revision?.templateId].filter(value => value !== undefined);
  return stacks.length > 0 && stacks.every(value => value === "tanstack-start-v1") &&
    templates.every(value => value === "tanstack-start-v1") && !hasManagedBinaryRevisionMarker(meta);
}

type Revision = Readonly<{version: number; settings: unknown; meta: unknown}>;
type Head = Readonly<{currentVersion: number; visibility: string; shareToken: string | null; settings: unknown; meta: unknown}>;

/** Shared advisory GET and transactional POST policy. The manifest lookup must
 * include both versions regardless of rollout flags or manifest owner. */
export function ordinaryTanstackRestoreAvailable(input: Readonly<{
  stackId: string | null;
  head: Head;
  headRevisionMeta: unknown;
  target: Revision;
  manifestVersions: ReadonlySet<number>;
}>): boolean {
  const {head, target, manifestVersions} = input;
  return input.stackId === "tanstack-start-v1" && head.visibility === "private" &&
    head.shareToken === null && Number.isSafeInteger(target.version) && target.version >= 1 &&
    target.version < head.currentVersion &&
    !manifestVersions.has(head.currentVersion) && !manifestVersions.has(target.version) &&
    !hasManagedBinaryRevisionMarker(input.headRevisionMeta) &&
    ordinaryTanstackMetadata(head.settings, head.meta) &&
    ordinaryTanstackMetadata(target.settings, target.meta) &&
    isDeepStrictEqual(head.settings, target.settings);
}
