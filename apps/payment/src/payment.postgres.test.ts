import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { prisma } from "@zoeskoul/db";
import { delegateBilling, sendPayment } from "@zoeskoul/platform-server/payment";
import { authorize, bounded, hash } from "./security";
import {
  begin,
  bind,
  context,
  seal,
  continuation,
  claim,
  connectMon,
  credential,
  owned,
} from "./merchant/connections";
import { checkout, lookup, methods, reconcile, refund } from "./merchant/ledger";
import * as adapter from "./merchant/adapters";
import { ingest } from "./merchant/events";
import { importSquare, rewrap } from "./merchant/import";
import { encryptProviderToken, providerTokenContext } from "./merchant/merchant-provider-vault";
import { requiredSquareSandboxScopes } from "./merchant/square-sandbox-payment-scope";
import { createHmac } from "node:crypto";

describe.runIf(process.env.PAYMENT_TEST_DATABASE === "payment_v18")("isolated PostgreSQL", () => {
  const ownerId = randomUUID(),
    sessionHash = hash(randomUUID()),
    actor = { ownerId, sessionHash };
  const projectId = randomUUID(),
    deploymentId = randomUUID(),
    storeId = randomUUID(),
    t = { projectId, deploymentId, storeId };
  const connectionId = randomUUID(),
    orderId = randomUUID(),
    cmd = { ...t, connectionId, orderId };
  const seller = "seller_" + randomUUID();
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    expect([url.hostname, url.pathname, url.username]).toEqual(["127.0.0.1", "/payment_v18", "v18local"]);
    const rows = await prisma.$queryRaw<{ name: string }[]>`select current_database() as name`;
    expect(rows[0].name).toBe("payment_v18");
    for (const [k, v] of Object.entries({
      PAYMENT_ENVIRONMENT: "test",
      PAYMENT_DELEGATION: "fenced",
      PAYMENT_SQUARE_MODE: "test",
      PAYMENT_MONCASH_MODE: "test",
      PAYMENT_INTERNAL_ORIGIN: "https://payment.internal",
      PAYMENT_KEY_WEB: "11".repeat(32),
      PAYMENT_PUBLIC_ORIGIN: "https://payments.staging.zoeskoul.com",
      NEXT_PUBLIC_ZOEBUILD_ORIGIN: "https://builder.example",
      PAYMENT_VAULT_ACTIVE: "blue",
      PAYMENT_VAULT_blue: "ab".repeat(32),
      PAYMENT_SQUARE_APP_ID: "sandbox-local",
      PAYMENT_SQUARE_WEBHOOK_KEY: "signature",
    }))
      vi.stubEnv(k, v);
    await prisma.paymentAuthority.createMany({
      data: ["merchant", "platform"].map((domain) => ({ domain, owner: "payment", environment: "test" as const })),
      skipDuplicates: true,
    });
    await prisma.user.create({ data: { id: ownerId } });
    const cp = await prisma.codeProject.create({
      data: { ownerId, title: "synthetic", language: "js", workspace: {} },
    });
    await prisma.buildProject.create({ data: { id: projectId, codeProjectId: cp.id } });
    await prisma.buildDeployment.create({
      data: {
        id: deploymentId,
        sourceVersion: 1,
        buildProjectId: projectId,
        environment: "preview",
        kind: "fixture",
        provider: "fixture",
        status: "ready",
      },
    });
    await prisma.commerceStore.create({ data: { id: storeId, buildProjectId: projectId, status: "active" } });
    await prisma.commerceOrder.create({
      data: {
        id: orderId,
        storeId,
        subtotalMinor: 1000,
        totalMinor: 1000,
        currency: "USD",
        paymentProvider: "payment",
        paymentEnvironment: "test",
      },
    });
    const c = await prisma.paymentConnection.create({
      data: {
        id: connectionId,
        ownerId,
        environment: "test",
        accountRef: seller,
        provider: "square",
        capabilities: ["checkout", "refund"],
        locations: ["loc_123"],
        status: "active",
      },
    });
    await prisma.paymentCredential.create({
      data: {
        connectionId,
        ...seal({ access: "square_access", refresh: "square_refresh" }, context(c)),
        expiresAt: new Date(Date.now() + 3 * 86400000),
      },
    });
    await bind(c, t, "loc_123");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });
  test("nonce consumed once and unavailable service never falls back", async () => {
    const make = () => new Request("https://web.example/api/billing/checkout", { method: "POST", body: "{}" });
    const fn = vi.fn(async (url: string, init: RequestInit) => {
      const req = new Request(url, init),
        raw = await bounded(req);
      const result = await Promise.all([authorize("web", req, raw), authorize("web", req, raw)]);
      expect(result.sort()).toEqual([false, true]);
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fn);
    await sendPayment("web", "/internal/platform/web/billing/checkout", make());
    fn.mockRejectedValueOnce(Error("outage"));
    expect((await delegateBilling("web", "billing/checkout", make()))?.status).toEqual(503);
  });
  test("callback bound to verified owner, browser session and single use", async () => {
    const state = new URL((await begin(actor, "square")).url).searchParams.get("state")!;
    const url = await continuation("square", state, "syntheticcode");
    expect(url).not.toContain("syntheticcode");
    await expect(continuation("square", state, "syntheticcode")).rejects.toThrow();
    await expect(claim({ ...actor, sessionHash: hash("other") }, "square", state)).rejects.toThrow();
    await expect(claim(actor, "stripe", state)).rejects.toThrow();
    const tries = await Promise.allSettled([claim(actor, "square", state), claim(actor, "square", state)]);
    expect(tries.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
  test("tenant and deployment isolation", async () => {
    await expect(owned("someone_else", connectionId)).rejects.toThrow();
    await expect(methods({ ...t, deploymentId: randomUUID() })).rejects.toThrow();
    await expect(bind(await owned(ownerId, connectionId), t, "foreign")).rejects.toThrow();
    expect(await methods(t)).toHaveLength(1);
    vi.stubEnv("PAYMENT_ENVIRONMENT", "live");
    await expect(methods(t)).rejects.toThrow();
    vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
  });
  test("twelve concurrent checkout calls create one link and two settlement workers emit one receipt", async () => {
    const create = vi.fn(async () =>
      Response.json({ payment_link: { order_id: "order_123", url: "https://sandbox.square.link/123" } }),
    );
    vi.stubGlobal("fetch", create);
    const results = await Promise.all(Array.from({ length: 12 }, () => checkout(cmd)));
    expect(new Set(results.map((r) => r.paymentId)).size).toBe(1);
    expect(create).toHaveBeenCalledOnce();
    const p = await lookup(cmd);
    const read = vi.fn(async (url: string) =>
      url.includes("/orders/")
        ? Response.json({
            order: {
              id: "order_123",
              reference_id: p.id,
              location_id: "loc_123",
              tenders: [{ payment_id: "payment_123" }],
            },
          })
        : Response.json({
            payment: {
              id: "payment_123",
              status: "COMPLETED",
              order_id: "order_123",
              location_id: "loc_123",
              total_money: { amount: 1000, currency: "USD" },
            },
          }),
    );
    vi.stubGlobal("fetch", read);
    await expect(adapter.verify({ ...p, amountMinor: 7 })).rejects.toThrow();
    await Promise.allSettled([reconcile(p), reconcile(p)]);
    expect((await lookup(cmd)).state).toBe("succeeded");
    expect(await prisma.paymentOutbox.count({ where: { orderId } })).toBe(1);
  }, 20000);
  test("same refund key replays, pending money counts and over-refund fails", async () => {
    const p = await lookup(cmd);
    const f = vi.fn(async () =>
      Response.json({
        refund: {
          id: "refund_123",
          status: "COMPLETED",
          payment_id: "payment_123",
          amount_money: { amount: 600, currency: "USD" },
        },
      }),
    );
    vi.stubGlobal("fetch", f);
    await Promise.all([refund(p, "request_1", 600), refund(p, "request_1", 600)]);
    expect(f).toHaveBeenCalledOnce();
    expect((await lookup(cmd)).state).toBe("partially_refunded");
    await expect(refund(p, "request_1", 400)).rejects.toThrow();
    await expect(refund(p, "request_2", 401)).rejects.toThrow();
    f.mockRejectedValueOnce(Error("provider timeout"));
    expect((await refund(p, "request_3", 400)).status).toBe("REVIEW");
    await expect(refund(p, "request_4", 1)).rejects.toThrow();
    expect((await refund(p, "request_3", 400)).status).toBe("REVIEW");
    expect(f).toHaveBeenCalledTimes(2);
  });
  test("ambiguous creation never resubmits", async () => {
    const o = await prisma.commerceOrder.create({
      data: {
        storeId,
        subtotalMinor: 100,
        totalMinor: 100,
        currency: "USD",
        paymentProvider: "payment",
        paymentEnvironment: "test",
      },
    });
    const f = vi.spyOn(adapter, "createHosted").mockRejectedValue(Error("interrupted"));
    for (let i = 0; i < 2; i++) expect((await checkout({ ...cmd, orderId: o.id })).state).toBe("review");
    expect(f).toHaveBeenCalledOnce();
  });
  test("duplicate signed Square delivery queues one durable record", async () => {
    const url = "https://payments.staging.zoeskoul.com/webhooks/merchant/square";
    const body = JSON.stringify({
      merchant_id: seller,
      event_id: randomUUID(),
      type: "payment.updated",
      data: { object: { payment: { order_id: "order_123" } } },
    });
    const h = createHmac("sha256", "signature").update(url).update(body).digest("base64");
    const deliver = () =>
      ingest(
        new Request(url, { method: "POST", headers: { "x-square-hmacsha256-signature": h }, body }),
        "square",
      );
    expect((await Promise.all([deliver(), deliver()])).map((r) => r.status)).toEqual([204, 204]);
    expect(await prisma.paymentReceipt.count({ where: { accountRef: seller } })).toBe(1);
  });
  test("MonCash credentials stay encrypted and concurrent refresh is fenced", async () => {
    const client = randomUUID();
    vi.stubEnv("PAYMENT_MONCASH_" + hash(ownerId), JSON.stringify({ client, secret: "test-merchant-secret" }));
    const f = vi.fn(async () =>
      Response.json({ token_type: "bearer", access_token: "private_access", expires_in: 59 }),
    );
    vi.stubGlobal("fetch", f);
    const saved = await connectMon(actor);
    const c = await owned(ownerId, saved.connectionId);
    const where = { connectionId: c.id };
    const v = await prisma.paymentCredential.update({ where, data: { expiresAt: new Date(0) } });
    expect(v.encrypted).not.toContain("private_access");
    await Promise.allSettled(Array.from({ length: 6 }, () => credential(c, ownerId)));
    expect(await credential(c, ownerId)).toBe("private_access");
    expect(f).toHaveBeenCalledTimes(2);
  });
  test("concurrent Square refresh uses one PKCE token and validates seller, scopes and location", async () => {
    const c = await owned(ownerId, connectionId);
    await prisma.paymentCredential.update({ where: { connectionId }, data: { expiresAt: new Date(0) } });
    const f = vi.fn(async (url: string) => {
      if (url.endsWith("/token"))
        return Response.json({
          merchant_id: seller,
          token_type: "bearer",
          access_token: "new_access",
          refresh_token: "new_refresh",
          expires_at: new Date(Date.now() + 7 * 86400000).toISOString(),
        });
      if (url.endsWith("/status"))
        return Response.json({
          merchant_id: seller,
          client_id: "sandbox-local",
          scopes: requiredSquareSandboxScopes,
        });
      return Response.json({
        locations: [{ id: "loc_123", merchant_id: seller, country: "US", currency: "USD", status: "ACTIVE" }],
      });
    });
    vi.stubGlobal("fetch", f);
    await Promise.allSettled(Array.from({ length: 8 }, () => credential(c, ownerId)));
    expect(await credential(c, ownerId)).toBe("new_access");
    expect(f.mock.calls.filter(([url]) => url.endsWith("/token"))).toHaveLength(1);
  });
  test("Zile inactive import, repeat, conflict, key rotation and preservation", async () => {
    vi.stubEnv("ZILECOMMERCE_PROVIDER_TOKEN_KEY", "dc".repeat(32));
    const organizationId = randomUUID(),
      accountRef = randomUUID(),
      scope = { organizationId, provider: "square", accountRef };
    const row = {
      ...scope,
      connectionId: randomUUID(),
      paymentEnvironment: "SANDBOX",
      status: "VERIFIED",
      refreshLeaseId: null,
      encryptedAccess: encryptProviderToken("old_access", providerTokenContext({ ...scope, kind: "access" })),
      encryptedRefresh: encryptProviderToken("old_refresh", providerTokenContext({ ...scope, kind: "refresh" })),
      expiresAt: new Date().toISOString(),
    };
    const map = { [organizationId]: ownerId };
    await expect(importSquare(row, map, true)).rejects.toThrow();
    await prisma.paymentAuthority.update({ where: { domain: "merchant" }, data: { owner: "frozen" } });
    try {
      expect(await importSquare(row, map)).toBe("eligible");
      expect(await importSquare(row, map, true)).toBe("imported");
      await expect(importSquare({ ...row, accountRef: "different" }, map, true)).rejects.toThrow();
      vi.stubEnv("PAYMENT_VAULT_ACTIVE", "green");
      vi.stubEnv("PAYMENT_VAULT_green", "34".repeat(32));
      await rewrap(row.connectionId);
      expect(await importSquare(row, map, true)).toBe("unchanged");
      expect(await prisma.paymentBinding.count({ where: { connectionId: row.connectionId } })).toBe(0);
    } finally {
      await prisma.paymentAuthority.update({ where: { domain: "merchant" }, data: { owner: "payment" } });
    }
  });
});
