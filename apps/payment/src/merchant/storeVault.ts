import { randomUUID } from "node:crypto";
import { prisma } from "@zoeskoul/db";
import { admitted } from "@zoeskoul/platform-server/payment/admission";
import {
  createBuildSecretStore,
  type BuildSecretStore,
  type BuildSecretJsonValue,
} from "@zoeskoul/platform-server/security/buildSecretStore";
import { check, hash, id, mode } from "../security";
import { seal, open } from "./connections";

const old = "zoebuild-secret:v1:",
  prefix = "payment-store:v2:";
type Envelope = { encrypted: string; keyId: string };
function validated(value: BuildSecretJsonValue) {
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 1);
  const { secretKey, webhookSecret } = value as Record<string, unknown>;
  const key = secretKey ?? webhookSecret;
  check(typeof key === "string" && key.length >= 16 && key.length <= 512 && !/\s/.test(key));
  check(
    secretKey
      ? key.startsWith("sk_" + mode() + "_") || key.startsWith("rk_" + mode() + "_")
      : key.startsWith("whsec_"),
  );
  check(
    ![
      process.env.PAYMENT_CONNECT_KEY,
      process.env.LEARNOIR_STRIPE_SECRET_KEY,
      process.env.STRIPE_WEBHOOK_SECRET,
    ].includes(key),
  );
  return value;
}
function context(project: string, store: string, ref: string) {
  check(process.env.PAYMENT_RUNTIME === "canonical" && admitted("merchant", "payment"));
  check(
    (ref.startsWith(old) || ref.startsWith(prefix)) &&
      /^[a-f0-9-]{36}$/.test(ref.slice(ref.lastIndexOf(":") + 1)),
  );
  return hash(JSON.stringify(["store-stripe", mode(), id(project), id(store), ref]));
}
async function read(project: string, store: string, ref: string) {
  const aad = context(project, store, ref);
  const [row] = await prisma.$queryRaw<
    Envelope[]
  >`SELECT encrypted,"keyId" FROM public.payment_store_vault WHERE context=${aad}`;
  check(row);
  return validated(open<BuildSecretJsonValue>(row, aad));
}
async function save(project: string, store: string, ref: string, value: BuildSecretJsonValue) {
  const aad = context(project, store, ref),
    legacy = ref.startsWith(old) ? ref.slice(old.length) : null;
  const { keyId, encrypted } = seal(validated(value), aad);
  await prisma.$executeRaw`INSERT INTO public.payment_store_vault(context,"keyId",encrypted,legacy)
 VALUES (${aad},${keyId},${encrypted},${legacy}) ON CONFLICT(context) DO NOTHING`;
  check(JSON.stringify(await read(project, store, ref)) === JSON.stringify(value));
}
export function storeVault(project: string, store: string): BuildSecretStore {
  return {
    async put({ buildProjectId, value }) {
      check(buildProjectId === project);
      const secretRef = prefix + randomUUID();
      await save(project, store, secretRef, value);
      return { secretRef };
    },
    async read({ buildProjectId, secretRef }) {
      check(buildProjectId === project);
      return read(project, store, secretRef);
    },
    async delete({ buildProjectId, secretRef }) {
      check(buildProjectId === project);
      context(project, store, secretRef);
      // Append-only. Rotation and disconnect detach references, never destroy history.
    },
  };
}
export async function verifyStoreRefs(project: string, store: string, adopt = false) {
  const where = {
    storeId_provider_environment: { storeId: store, provider: "stripe", environment: mode() },
  } as const;
  const row = await prisma.commerceProviderConnection.findUnique({
    where,
    include: { store: { select: { buildProjectId: true } } },
  });
  if (!row) return 0;
  check(row.store.buildProjectId === project && (row.status !== "active" || row.credentialsSecretRef));
  let count = 0;
  for (const [field, ref] of [
    ["secretKey", row.credentialsSecretRef],
    ["webhookSecret", row.webhookSecretRef],
  ] as const) {
    if (!ref) continue;
    context(project, store, ref);
    if (adopt && ref.startsWith(old)) {
      const value = await createBuildSecretStore({ prisma }).read({
        buildProjectId: project,
        secretRef: ref,
      });
      check(Object.hasOwn(validated(value), field));
      await save(project, store, ref, value);
    }
    check(Object.hasOwn(await read(project, store, ref), field));
    count++;
  }
  const now = await prisma.commerceProviderConnection.findUniqueOrThrow({ where });
  check(
    now.id === row.id &&
      now.updatedAt.getTime() === row.updatedAt.getTime() &&
      now.credentialsSecretRef === row.credentialsSecretRef &&
      now.webhookSecretRef === row.webhookSecretRef,
  );
  return count;
}
