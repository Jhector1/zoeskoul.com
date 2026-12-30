import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { prisma } from "@zoeskoul/db";
import { randomUUID } from "node:crypto";
import { paymentWork } from "./security";
import { storeVault, verifyStoreRefs } from "./merchant/storeVault";
import { configureStore } from "./merchant/storeConfiguration";
vi.mock("server-only", () => ({}));
vi.mock("stripe", () => ({
  default: class {
    checkout = { sessions: { list: async () => ({ data: [] }) } };
  },
}));

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22" && !!process.env.V22_REFS)(
  "adopts immutable references and denies foreign scopes, old keys and unsupported updates",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_payment",
      "/zoeskoul",
      "",
    ]);
    vi.stubEnv("NODE_ENV", "production");
    const { projectId, storeId, other, tenantId } = JSON.parse(process.env.V22_FIXTURE!);
    const refs = JSON.parse(process.env.V22_REFS!);
    const where = {
      storeId_provider_environment: { storeId, provider: "stripe", environment: "live" },
    } as const;
    const vault = storeVault(projectId, storeId);
    const request = { buildProjectId: projectId, secretRef: refs.credentialsSecretRef };
    await expect(vault.read(request)).rejects.toThrow();
    await paymentWork("merchant", async () => {
      await prisma.commerceProviderConnection.upsert({
        where,
        create: {
          ...where.storeId_provider_environment,
          credentialsSecretRef: refs.credentialsSecretRef,
          status: "active",
        },
        update: { ...refs, status: "active" },
      });
      const row = await prisma.commerceProviderConnection.update({
        where,
        data: { webhookSecretRef: refs.webhookSecretRef },
      });
      await expect(prisma.buildSecret.findMany({ take: 1 })).rejects.toThrow();
      await expect(verifyStoreRefs(projectId, storeId)).rejects.toThrow();
      expect(await verifyStoreRefs(projectId, storeId, true)).toBe(2);
      expect(await verifyStoreRefs(projectId, storeId, true)).toBe(2);
      expect(await prisma.commerceProviderConnection.findUniqueOrThrow({ where })).toEqual(row);
      await expect(storeVault(projectId, other).read(request)).rejects.toThrow();
      await expect(vault.read({ ...request, buildProjectId: other })).rejects.toThrow();
      const master = process.env.ZOEBUILD_SECRET_MASTER_KEY_B64;
      delete process.env.ZOEBUILD_SECRET_MASTER_KEY_B64;
      expect(await verifyStoreRefs(projectId, storeId)).toBe(2);
      // Exercise the same independent process the operator uses after key removal.
      const verified = spawnSync(process.execPath, [
        "--import", "./packages/db/node_modules/tsx/dist/loader.mjs",
        "apps/payment/scripts/store-adoption.ts", "verify",
      ], { cwd: resolve("../.."), encoding: "utf8", timeout: 15000, env: { ...process.env } });
      expect(verified.status, verified.stderr).toBe(0);
      expect(JSON.parse(verified.stdout)).toMatchObject({ operation: "verify", verified: 2 });
      const { storeKey, openStoreCredential } = await import("./merchant/storeIngress");
      const { sealStoreCredential } = await import("../../zoebuild/src/lib/commerce/sealStoreCredential");
      const { generateKeyPairSync } = await import("node:crypto");
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
      vi.stubEnv(
        "PAYMENT_STORE_INGRESS_PRIVATE_B64",
        Buffer.from(privateKey.export({ type: "pkcs8", format: "pem" })).toString("base64"),
      );
      const actor = { ownerId: tenantId, sessionHash: randomUUID() };
      vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
        expect(url).toBe("/api/payment/connections");
        return storeKey(actor, JSON.parse(String(init.body)));
      });
      const value = "sk_live_" + randomUUID();
      const envelope = await sealStoreCredential(projectId, "live", "connect", value);
      expect(JSON.stringify(envelope)).not.toContain(value);
      const sealed = { projectId, operation: "connect", environment: "live", value: envelope };
      await expect(openStoreCredential({ ...actor, sessionHash: randomUUID() }, sealed)).rejects.toThrow();
      await expect(openStoreCredential(actor, { ...sealed, operation: "webhook" })).rejects.toThrow();
      expect((await openStoreCredential(actor, sealed)).value).toBe(value);
      await expect(openStoreCredential(actor, sealed)).rejects.toThrow();
      await expect(openStoreCredential(actor, { ...sealed, value })).rejects.toThrow();
      vi.unstubAllGlobals();
      const command = {
        projectId,
        storeId,
        environment: "live",
        operation: "connect",
        value: "sk_live_" + randomUUID(),
      };
      await expect(configureStore(other, command)).rejects.toThrow();
      await expect(configureStore(tenantId, { ...command, environment: "test" })).rejects.toThrow();
      await expect(
        configureStore(tenantId, { ...command, value: process.env.PAYMENT_CONNECT_KEY }),
      ).rejects.toThrow();
      expect((await configureStore(tenantId, command)).status).toBe(200);
      expect(
        (await configureStore(tenantId, { ...command, operation: "webhook", value: "whsec_" + randomUUID() }))
          .status,
      ).toBe(200);
      expect(await verifyStoreRefs(projectId, storeId)).toBe(2);
      const after = await prisma.commerceProviderConnection.findUniqueOrThrow({ where });
      expect(after.id).toBe(row.id);
      expect(after.credentialsSecretRef).toMatch(/^payment-store:v2:/);
      expect((await configureStore(tenantId, { ...command, operation: "disconnect" })).status).toBe(200);
      expect(await verifyStoreRefs(projectId, storeId)).toBe(0);
      expect(Object.keys((await vault.read(request)) as object)).toEqual(["secretKey"]);
      process.env.ZOEBUILD_SECRET_MASTER_KEY_B64 = master!;
    });
  },
  30000,
);
