import { readOptionalPolicyRevision, publishPolicyRevision, listPolicyHistory, type PolicyRevision, type PolicyHistoryEntry } from "./platformCapabilityPolicy";
import type { PrismaClient } from "@zoeskoul/db";

/** Server-owned operational defaults for the ZoeBuild builder. These are
 * enforced server-side, never client-authored. A published revision overrides
 * them; absence falls back to these backward-compatible constants. */
export const ZOE_BUILD_OPERATIONAL_PRODUCT = "builder_operational" as const;
export const ZOE_BUILD_OPERATIONAL_DEFAULTS = Object.freeze({
  schemaVersion: 1,
  /** Maximum accepted ZIP source import archive size, in bytes. */
  maxZipImportBytes: 4_294_967_296, // 4 GiB
  /** Default administrator support-session lifetime, in minutes. */
  supportSessionDurationMinutes: 120,
  /** Default administrator support-session extension, in minutes. */
  supportSessionExtensionMinutes: 120,
  /** Administrators are not restricted by customer commercial entitlements. */
  adminEntitlementOverride: true,
} as const);

export type ZoeBuildOperationalConfiguration = Readonly<{
  schemaVersion: 1;
  maxZipImportBytes: number;
  supportSessionDurationMinutes: number;
  supportSessionExtensionMinutes: number;
  adminEntitlementOverride: boolean;
}>;

const invalid = () => { throw Error("BUILDER_OPERATIONAL_CONFIGURATION_INVALID"); };

function positiveInteger(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) return invalid();
  return value;
}

/** Strict validation. Unknown/missing keys fail closed; no truthy coercion. */
export function parseZoeBuildOperationalConfiguration(value: unknown): ZoeBuildOperationalConfiguration {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 5) return invalid();
  if (record.schemaVersion !== 1) return invalid();
  // Max archive is bounded to avoid absurd reservation math; 4 GiB default.
  const maxZipImportBytes = positiveInteger(record.maxZipImportBytes, 16 * 1024 * 1024 * 1024);
  const supportSessionDurationMinutes = positiveInteger(record.supportSessionDurationMinutes, 1440);
  const supportSessionExtensionMinutes = positiveInteger(record.supportSessionExtensionMinutes, 1440);
  if (typeof record.adminEntitlementOverride !== "boolean") return invalid();
  return Object.freeze({
    schemaVersion: 1,
    maxZipImportBytes,
    supportSessionDurationMinutes,
    supportSessionExtensionMinutes,
    adminEntitlementOverride: record.adminEntitlementOverride,
  });
}

/** Active operational configuration, or the immutable defaults when no
 * revision has been published yet. Never a mutable process cache. */
export async function readZoeBuildOperationalConfiguration(client: Pick<PrismaClient, "$queryRaw">): Promise<ZoeBuildOperationalConfiguration> {
  const revision = await readOptionalPolicyRevision(client, ZOE_BUILD_OPERATIONAL_PRODUCT, parseZoeBuildOperationalConfiguration);
  return revision?.configuration ?? ZOE_BUILD_OPERATIONAL_DEFAULTS;
}

export type ZoeBuildOperationalHistoryEntry = PolicyHistoryEntry<ZoeBuildOperationalConfiguration>;
export function listZoeBuildOperationalHistory(client: Pick<PrismaClient, "$queryRaw">): Promise<ZoeBuildOperationalHistoryEntry[]> {
  return listPolicyHistory(client, ZOE_BUILD_OPERATIONAL_PRODUCT, parseZoeBuildOperationalConfiguration);
}

export function publishZoeBuildOperationalRevision(input: { client: PrismaClient; expectedRevisionId: string | null; actorId: string; configuration: unknown }): Promise<PolicyRevision<ZoeBuildOperationalConfiguration>> {
  return publishPolicyRevision(input, ZOE_BUILD_OPERATIONAL_PRODUCT, parseZoeBuildOperationalConfiguration);
}
