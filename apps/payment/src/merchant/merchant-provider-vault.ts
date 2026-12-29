import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Provider-neutral encrypted credential vault. Key is external to the database.
 * The IntegrationConnection row stores only a secretRef; ciphertext is in a
 * separately scoped vault row. Never serialize a vault row to a browser. */
function masterKey(raw = process.env.ZILECOMMERCE_PROVIDER_TOKEN_KEY): Buffer {
  if (!raw || !/^[a-fA-F0-9]{64}$/.test(raw)) {
    throw new Error("Provider credential encryption key is not configured");
  }
  return Buffer.from(raw, "hex");
}
export function requireProviderVaultKey(): void {
  masterKey();
}

export function encryptProviderToken(token: string, aad: string, key?: string): string {
  if (
    typeof token !== "string" ||
    token.length < 8 ||
    token.length > 24576 ||
    !/^[\x21-\x7e]{8,24576}$/.test(token)
  ) {
    throw new Error("Invalid provider credential");
  }
  if (!aad || aad.length > 400) throw new Error("Invalid credential context");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", masterKey(key), iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const data = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    data.toString("base64url"),
  ].join(":");
}
export function decryptProviderToken(ciphertext: string, aad: string, key?: string): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1" || !aad) throw new Error("Invalid credential");
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  if (iv.length !== 12 || tag.length !== 16) throw new Error("Invalid credential");
  const decipher = createDecipheriv("aes-256-gcm", masterKey(key), iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
}
export function providerTokenContext(args: {
  organizationId: string;
  provider: string;
  accountRef: string;
  kind: "access" | "refresh";
}): string {
  return ["oauth", args.organizationId, args.provider, args.accountRef, args.kind].join(":");
}
