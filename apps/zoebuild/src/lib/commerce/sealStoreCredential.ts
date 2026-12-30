// Public browser encryption only. Private material stays in Payments.
const bytes = (value: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(value)));
export async function sealStoreCredential(
  projectId: string,
  environment: string,
  operation: "connect" | "webhook",
  secret: string,
) {
  const response = await fetch("/api/payment/connections", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "store-key", projectId, environment, operation }),
  });
  if (!response.ok) throw Error("STORE_CONFIGURATION_UNAVAILABLE");
  const { publicKey, challenge } = await response.json();
  const rsa = await crypto.subtle.importKey("jwk", publicKey, { name: "RSA-OAEP", hash: "SHA-256" }, false, [
    "encrypt",
  ]);
  if ((rsa.algorithm as RsaHashedKeyAlgorithm).modulusLength < 3072 || !/^[a-f0-9]{64}$/.test(challenge))
    throw Error("STORE_CONFIGURATION_UNAVAILABLE");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(challenge) },
    key,
    encoder.encode(secret),
  );
  const wrapped = await crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    rsa,
    await crypto.subtle.exportKey("raw", key),
  );
  return { challenge, iv: bytes(iv.buffer), wrapped: bytes(wrapped), encrypted: bytes(encrypted) };
}
