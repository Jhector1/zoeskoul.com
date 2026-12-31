import policy from "../postgres-policy.json";

// The desired engine is not proof of the currently activated platform cluster.
// No environment override: change active identity only in a reviewed release.
export const targetPostgresMajor = policy.targetMajor;
export const platformPostgres = Object.freeze({
  major: policy.platform.activeMajor,
  host: policy.platform.activeHost,
  hostPort: `${policy.platform.activeHost}:${policy.platform.port}`,
  database: policy.platform.database,
  port: policy.platform.port,
  minVersion: policy.platform.activeMajor * 10000,
  maxVersion: (policy.platform.activeMajor + 1) * 10000 - 1,
});
export function isPlatformPostgresVersion(version: unknown): boolean {
  return typeof version === "number" && Number.isSafeInteger(version) &&
    version >= platformPostgres.minVersion && version <= platformPostgres.maxVersion;
}
