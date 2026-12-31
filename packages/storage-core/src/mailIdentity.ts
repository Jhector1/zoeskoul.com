// Credential-free immutable identity. Shared by local storage ports and future
// tenant-authorized remote consumers; no object transport or secret-file access.
import { refuse } from "./r2Errors";
import { sha256 } from "./objectDigest";

export type MailPrivateObjectKind = "message" | "attachment" | "form-upload" | "campaign-artifact" | "media" | "export";
export type MailPrivateObjectReference = Readonly<{
  version: 1;
  objectKey: string;
  sha256: string;
  byteLength: number;
}>;
export const MAIL_PRIVATE_KEY = /^mail-private\/v1\/[0-9a-f]{64}\/(?:message|attachment|form-upload|campaign-artifact|media|export)\/[0-9a-f]{64}$/;
const MAIL_PRIVATE_KINDS = new Set<MailPrivateObjectKind>(["message", "attachment", "form-upload", "campaign-artifact", "media", "export"]);
const DIGEST = /^[0-9a-f]{64}$/;

export const MAIL_PAYLOAD_LIMITS = Object.freeze({
  message: 4 * 1024 * 1024,
  "form-upload": 500000,
  media: 1_000_000,
  "campaign-artifact": 2_000_000,
});
export type MailPayloadKind = keyof typeof MAIL_PAYLOAD_LIMITS;
export type MailObjectScope = Readonly<{tenantId: string; kind: MailPrivateObjectKind; maxBytes: number}>;

export function createMailObjectIdentity(scope: MailObjectScope) {
  if (!scope || typeof scope.tenantId !== "string" || !scope.tenantId || scope.tenantId.length > 256 ||
      scope.tenantId !== scope.tenantId.trim() || /[\u0000-\u001f\u007f]/.test(scope.tenantId) ||
      !MAIL_PRIVATE_KINDS.has(scope.kind) || !Number.isSafeInteger(scope.maxBytes) || scope.maxBytes < 1 ||
      scope.maxBytes > 0x7fffffff) refuse("MAIL_R2_SCOPE_INVALID");
  const {tenantId, kind, maxBytes} = scope;
  // Do not embed customer email addresses or other identifiers in remote keys.
  const prefix = async () => `mail-private/v1/${await sha256(new TextEncoder().encode(tenantId))}/${kind}/`;
  function size(bytes: Uint8Array) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > maxBytes)
      refuse("MAIL_R2_SIZE_INVALID");
  }
  async function referenceFor(bytes: Uint8Array): Promise<MailPrivateObjectReference> {
    size(bytes);
    const snapshot = Uint8Array.from(bytes);
    const digest = await sha256(snapshot);
    return Object.freeze({version: 1, objectKey: (await prefix()) + digest, sha256: digest, byteLength: snapshot.byteLength});
  }
  async function validatedReference(input: MailPrivateObjectReference): Promise<MailPrivateObjectReference> {
    // Snapshot before the first await; no caller-controlled mutation during I/O.
    const ref = {...input};
    if (ref.version !== 1 || typeof ref.sha256 !== "string" || !DIGEST.test(ref.sha256) ||
        typeof ref.objectKey !== "string" || !MAIL_PRIVATE_KEY.test(ref.objectKey) ||
        !Number.isSafeInteger(ref.byteLength) || ref.byteLength < 1 || ref.byteLength > maxBytes ||
        ref.objectKey !== (await prefix()) + ref.sha256) refuse("MAIL_R2_REFERENCE_INVALID");
    return ref;
  }
  return {prefix, size, referenceFor, validatedReference};
}

// The immutable write protocol needs no inventory or R2-specific credentials.
export type MailObjectPersistencePort = {
  namespace: string;
  port: {
    referenceFor(bytes: Uint8Array): Promise<MailPrivateObjectReference>;
    putVerified(ref: MailPrivateObjectReference, bytes: Uint8Array): Promise<"created" | "already-exists">;
  };
};
