import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export type InstallationIdentity = Readonly<{
  id: string; ownerId: string; connectorId: string; applicationId: string;
  externalResourceId: string; environment: "test" | "live";
}>;
export type CredentialEnvelope = Readonly<{ version: 1; nonce: string; tag: string; ciphertext: string }>;
const MAX = 64 * 1024;
const fail = (): never => { throw new Error("CONNECTOR_CREDENTIAL_UNAVAILABLE"); };
const field = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x20\x7f]/.test(value);
export function validInstallationIdentity(i: InstallationIdentity): boolean {
  return field(i.id, 128) && field(i.ownerId, 128) && /^[a-z][a-z0-9_-]{0,63}$/.test(i.connectorId) &&
    field(i.applicationId, 253) && field(i.externalResourceId, 253) && (i.environment === "test" || i.environment === "live");
}
export function normalizedConnectorCapabilities(values: readonly string[]): string[] {
  if (!Array.isArray(values) || values.length > 128 || values.some(v => typeof v !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(v)) || new Set(values).size !== values.length) throw new Error("CONNECTOR_CAPABILITIES_INVALID");
  return [...values].sort();
}
export function containsConnectorCapabilities(granted: readonly string[], required: readonly string[]): boolean {
  const actual = new Set(normalizedConnectorCapabilities(granted));
  return normalizedConnectorCapabilities(required).every(v => actual.has(v));
}
function material(master: Uint8Array, identity: InstallationIdentity, revision: number) {
  if (master.length !== 32 || !validInstallationIdentity(identity) || !Number.isSafeInteger(revision) || revision < 1 || revision > 2147483647) fail();
  const aad = Buffer.from(JSON.stringify(["zoebuild-connector-installation:v1", identity.id, identity.ownerId, identity.connectorId, identity.applicationId, identity.externalResourceId, identity.environment, revision]), "utf8");
  const key = Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "zoebuild-connector-installation-key:v1", 32));
  return {aad, key};
}
function decode(value: unknown, length: number, exact: boolean): Buffer {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > Math.ceil(length * 4 / 3)) return fail();
  const b = Buffer.from(value, "base64url");
  if (b.toString("base64url") !== value || (exact ? b.length !== length : b.length > length || b.length === 0)) return fail();
  return b;
}
export function sealConnectorCredential(master: Uint8Array, identity: InstallationIdentity, revision: number, value: unknown): CredentialEnvelope {
  const {aad, key} = material(master, identity, revision);
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
    const plaintext = Buffer.from(JSON.stringify(value), "utf8");
    if (plaintext.length > MAX) return fail();
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {version: 1, nonce: nonce.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ciphertext.toString("base64url")};
  } catch { return fail(); } finally { key.fill(0); }
}
export function openConnectorCredential(master: Uint8Array, identity: InstallationIdentity, revision: number, value: unknown): Record<string, unknown> {
  const {aad, key} = material(master, identity, revision);
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail();
    const e = value as Record<string, unknown>;
    if (Object.keys(e).sort().join(",") !== "ciphertext,nonce,tag,version" || e.version !== 1) return fail();
    const decipher = createDecipheriv("aes-256-gcm", key, decode(e.nonce, 12, true));
    decipher.setAAD(aad); decipher.setAuthTag(decode(e.tag, 16, true));
    const result = JSON.parse(Buffer.concat([decipher.update(decode(e.ciphertext, MAX, false)), decipher.final()]).toString("utf8"));
    if (!result || typeof result !== "object" || Array.isArray(result)) return fail();
    return result as Record<string, unknown>;
  } catch { return fail(); } finally { key.fill(0); }
}
