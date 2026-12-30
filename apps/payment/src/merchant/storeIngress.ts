import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  privateDecrypt,
  createDecipheriv,
} from "node:crypto";
import { prisma } from "@zoeskoul/db";
import { check, hash, id, mode, setting } from "../security";
type Actor = { ownerId: string; sessionHash: string };
function key() {
  const privateKey = createPrivateKey(Buffer.from(setting("PAYMENT_STORE_INGRESS_PRIVATE_B64"), "base64"));
  check(
    privateKey.asymmetricKeyType === "rsa" && (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) >= 3072,
  );
  return privateKey;
}
function proof(actor: Actor, input: Record<string, unknown>, challenge: string) {
  check(
    input.environment === mode() &&
      ["connect", "webhook"].includes(String(input.operation)) &&
      /^[a-f0-9]{64}$/.test(challenge),
  );
  return (
    "store:" +
    hash(
      JSON.stringify([
        actor.ownerId,
        actor.sessionHash,
        id(input.projectId),
        mode(),
        input.operation,
        challenge,
      ]),
    )
  );
}
export async function storeKey(actor: Actor, input: Record<string, unknown>) {
  await prisma.buildProject.findFirstOrThrow({
    where: {
      id: id(input.projectId),
      status: { not: "archived" },
      codeProject: { ownerId: actor.ownerId, archivedAt: null },
    },
    select: { id: true },
  });
  const challenge = randomBytes(32).toString("hex");
  const publicKey = createPublicKey(key()).export({ format: "jwk" });
  await prisma.paymentNonce.create({
    data: { id: proof(actor, input, challenge), expiresAt: new Date(Date.now() + 60000) },
  });
  return Response.json({ publicKey, challenge });
}
export async function openStoreCredential(actor: Actor, input: Record<string, unknown>) {
  if (input.operation === "disconnect") {
    check(input.value === undefined);
    return input;
  }
  const { challenge, iv, wrapped, encrypted } = input.value as Record<string, string>;
  check(
    [challenge, iv, wrapped, encrypted].every(
      (v) => typeof v === "string" && v.length > 0 && v.length < 2048,
    ),
  );
  check(
    (
      await prisma.paymentNonce.deleteMany({
        where: { id: proof(actor, input, challenge), expiresAt: { gt: new Date() } },
      })
    ).count === 1,
  );
  const raw = privateDecrypt({ key: key(), oaepHash: "sha256" }, Buffer.from(wrapped, "base64"));
  const nonce = Buffer.from(iv, "base64"),
    body = Buffer.from(encrypted, "base64");
  check(nonce.length === 12 && body.length > 16 && body.length <= 528);
  const decipher = createDecipheriv("aes-256-gcm", raw, nonce);
  decipher.setAAD(Buffer.from(challenge));
  decipher.setAuthTag(body.subarray(-16));
  return {
    ...input,
    value: Buffer.concat([decipher.update(body.subarray(0, -16)), decipher.final()]).toString("utf8"),
  };
}
