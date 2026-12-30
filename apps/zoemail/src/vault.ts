import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
export type Account = {
  tenantId: string;
  id: string;
  email: string;
  imap: string;
  smtp: string;
  port: number;
  userId: string;
};
function key(id: string) {
  if (!/^[a-z0-9_-]{1,32}$/i.test(id)) throw Error("KEY_UNAVAILABLE");
  const value = process.env["ZOEMAIL_KEY_" + id];
  if (!value || !/^[a-f0-9]{64}$/i.test(value)) throw Error("KEY_UNAVAILABLE");
  return Buffer.from(value, "hex");
}
function aad(a: Account, version: string) {
  return Buffer.from(
    JSON.stringify(["mail:v1", version, a.tenantId, a.id, a.userId, a.email, a.imap, a.smtp, a.port]),
  );
}
export function seal(a: Account, password: string) {
  const version = process.env.ZOEMAIL_KEY_ID ?? "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(version), iv);
  cipher.setAAD(aad(a, version));
  const content = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return [
    version,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    content.toString("base64"),
  ].join(".");
}
export function open(a: Account, secret: string | null) {
  if (!secret) throw Error("DISCONNECTED");
  const [version, iv, tag, content] = secret.split(".");
  const cipher = createDecipheriv("aes-256-gcm", key(version), Buffer.from(iv, "base64"));
  cipher.setAAD(aad(a, version));
  cipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([cipher.update(Buffer.from(content, "base64")), cipher.final()]).toString();
}
