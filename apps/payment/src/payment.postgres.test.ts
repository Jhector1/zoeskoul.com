import { withAuthority, admitted } from "@zoeskoul/platform-server/payment/admission";
import { plan, reconcile as archive } from "./merchant/history";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { prisma } from "@zoeskoul/db";
import { platformRoute, sendPayment } from "@zoeskoul/platform-server/payment";
import { commercePayments } from "@zoeskoul/provider-contracts";
import { POST as commerce } from "./app/internal/commerce/route";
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
const simulator = vi.hoisted(() => ({ api: null as object | null }));
vi.mock("stripe", () => ({
  default: class {
    constructor() {
      if (!simulator.api) throw new Error("Stripe simulator unavailable");
      return simulator.api;
    }
  },
}));
import { finish, disconnect } from "./merchant/connections";
import { tick } from "./worker";
import { ingest, processEvent } from "./merchant/events";
import { importSquare, rewrap } from "./merchant/import";
import { encryptProviderToken, providerTokenContext } from "./merchant/merchant-provider-vault";
import { requiredSquareSandboxScopes } from "./merchant/square-sandbox-payment-scope";
import { createHmac } from "node:crypto";

describe.runIf(process.env.PAYMENT_TEST_DATABASE === "payment_v18")("isolated PostgreSQL", () => {
  const lease = randomUUID();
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
      PAYMENT_PLATFORM_GENERATION: "4",
      PAYMENT_MERCHANT_GENERATION: "2",
      PAYMENT_DELEGATION: "",
      PAYMENT_SQUARE_MODE: "test",
      PAYMENT_MONCASH_MODE: "test",
      PAYMENT_INTERNAL_ORIGIN: "https://payment.internal",
      PAYMENT_KEY_WEB: "11".repeat(32),
      PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.test",
      APP_ORIGIN: "https://zoeskoul.test",
      NEXT_PUBLIC_WEBSITE_ORIGIN: "https://zoeskoul.test",
      NEXT_PUBLIC_ZOEBUILD_ORIGIN: "https://zoebuild.test",
      PAYMENT_VAULT_ACTIVE: "blue",
      PAYMENT_VAULT_blue: "ab".repeat(32),
      PAYMENT_SQUARE_APP_ID: "sandbox-local",
      PAYMENT_SQUARE_WEBHOOK_KEY: "signature",
    }))
      vi.stubEnv(k, v);
    await prisma.$queryRaw`SELECT payment_enter('merchant',${lease}::uuid,'payment','test','2',${process.env.PAYMENT_DB_SYSTEM_ID},'payment_v18') AS owner`;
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
    simulator.api = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.$disconnect();
  });
  test("database admissions reject stale, empty and misdirected product configuration", async () => {
    const legacy = vi.fn(async () => true);
    vi.stubEnv("PAYMENT_DELEGATION", "");
    try {
      for (const rev of ["", "1", "3", "5"]) {
        vi.stubEnv("PAYMENT_PLATFORM_GENERATION", rev);
        await expect(withAuthority("platform", "product", legacy)).rejects.toThrow();
      }
      vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "4");
      await expect(withAuthority("platform", "legacy", legacy)).rejects.toThrow();
      await expect(withAuthority("platform", "product", legacy, "live")).rejects.toThrow();
      expect(legacy).not.toHaveBeenCalled();
      expect(await withAuthority("platform", "product", async (owner) => owner)).toBe("delegate");
      await expect(
        withAuthority("platform", "payment", async () => {
          expect(admitted("platform", "payment")).toBe(true);
          return withAuthority("platform", "legacy", async () => {
            throw Error("ambiguous");
          });
        }),
      ).rejects.toThrow("ambiguous");
      expect(admitted("platform")).toBe(false);
      expect(await prisma.paymentAdmission.count({ where: { domain: "platform" } })).toBe(0);
    } finally {
      vi.stubEnv("PAYMENT_DELEGATION", "");
    }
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
    expect((await platformRoute("web", "billing/checkout", make())).status).toBe(503);
  });
  test("a stale signed generation cannot consume the nonce or execute", async () => {
    const send = vi.fn(async (url: string, options: RequestInit) => {
      const req = new Request(url, options),
        raw = await bounded(req);
      vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "5");
      expect(await authorize("web", req, raw)).toBe(false);
      vi.stubEnv("PAYMENT_PLATFORM_GENERATION", "4");
      expect(await authorize("web", req, raw)).toBe(true);
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", send);
    await sendPayment(
      "web",
      "/internal/platform/web/billing/checkout",
      new Request("https://zoeskoul.test", { method: "POST", body: "{}" }),
    );
    expect(send).toHaveBeenCalledOnce();
  });
  test("callback bound to verified owner, browser session and single use", async () => {
    const state = new URL((await begin(actor, "square", "ht")).url).searchParams.get("state")!;
    const url = await continuation("square", state, "syntheticcode");
    expect(url).not.toContain("syntheticcode");
    await expect(continuation("square", state, "syntheticcode")).rejects.toThrow();
    await expect(claim({ ...actor, sessionHash: hash("other") }, "square", state)).rejects.toThrow();
    await expect(claim(actor, "stripe", state)).rejects.toThrow();
    const tries = await Promise.allSettled([claim(actor, "square", state), claim(actor, "square", state)]);
    expect(tries.find((r) => r.status === "fulfilled")?.value.returnTo).toBe("https://zoebuild.test/ht/projects");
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
  test("signed Commerce client retries interrupted delivery, enforces scope and acknowledges after durable acceptance", async () => {
    vi.stubEnv("PAYMENT_KEY_COMMERCE", "ee".repeat(32));
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, options: RequestInit) => commerce(new Request(url, options))),
    );
    const client = commercePayments(t, "test", sendPayment);
    expect((await client.methods())[0].connectionId).toBe(connectionId);
    expect((await client.status(orderId, connectionId)).state).toBe("partially_refunded");
    await expect(commercePayments(t, "live", sendPayment).methods()).rejects.toThrow();
    await expect(
      commercePayments({ ...t, projectId: randomUUID() }, "test", sendPayment).status(orderId, connectionId),
    ).rejects.toThrow();
    const committed = new Set<string>();
    await expect(
      client.synchronize(connectionId, async (e) => {
        committed.add(e.id);
        throw Error("interrupted after commit");
      }),
    ).rejects.toThrow("interrupted");
    expect(await prisma.paymentOutbox.count({ where: { orderId, acknowledgedAt: null } })).toBe(2);
    const seen: string[] = [];
    expect(
      await client.synchronize(connectionId, async (e) => {
        expect(e.orderId).toBe(orderId);
        expect(e.amountMinor).toBe(1000);
        seen.push(e.state);
        committed.add(e.id);
      }),
    ).toBe(2);
    expect(seen).toEqual(["succeeded", "partially_refunded"]);
    expect(committed.size).toBe(2);
    expect(
      await client.synchronize(connectionId, async () => {
        throw Error("unexpected replay");
      }),
    ).toBe(0);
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
    const url = "https://payments.zoeskoul.test/webhooks/merchant/square";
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
  test("Connect consent, scoped direct charge and refund recover after lost replies without resubmission", async () => {
    vi.stubEnv("PAYMENT_STRIPE_MODE", "test");
    vi.stubEnv("PAYMENT_CONNECT_KEY", "sk_test_localfixture");
    vi.stubEnv("PAYMENT_CONNECT_CLIENT_ID", "ca_synthetic");
    const accountRef = "acct_" + randomUUID().replaceAll("-", "");
    const create = vi.fn().mockRejectedValue(Error("lost checkout response"));
    const retrieve = vi.fn();
    const refunds = { create: vi.fn().mockRejectedValue(Error("lost refund response")), retrieve: vi.fn() };
    const oauth = {
      authorizeUrl: ({ state }: { state: string }) => "https://connect.stripe.com/oauth/authorize?state=" + state,
      token: vi.fn().mockResolvedValue({ scope: "read_write", livemode: false, stripe_user_id: accountRef }),
      deauthorize: vi.fn().mockResolvedValue({ stripe_user_id: accountRef }),
    };
    const api = {
      oauth,
      accounts: {
        retrieve: async () => ({ id: accountRef, country: "US", default_currency: "usd", charges_enabled: true }),
      },
      checkout: { sessions: { create, retrieve } },
      refunds,
    };
    simulator.api = { ...api, on: vi.fn() };
    const state = new URL((await begin(actor, "stripe")).url).searchParams.get("state")!;
    await continuation("stripe", state, "code_fixture");
    await expect(finish({ ...actor, ownerId: randomUUID() }, "stripe", state)).rejects.toThrow();
    await finish(actor, "stripe", state);
    await expect(finish(actor, "stripe", state)).rejects.toThrow();
    expect(oauth.token).toHaveBeenCalledOnce();
    const seller = await prisma.paymentConnection.findFirstOrThrow({ where: { accountRef, ownerId } });
    await bind(seller, t);
    const order = await prisma.commerceOrder.create({
      data: {
        storeId,
        subtotalMinor: 1200,
        totalMinor: 1200,
        currency: "USD",
        paymentProvider: "payment",
        paymentEnvironment: "test",
      },
    });
    const input = { ...t, connectionId: seller.id, orderId: order.id };
    const attempt = await checkout(input);
    expect(attempt.state).toBe("review");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ client_reference_id: order.id }), {
      stripeAccount: accountRef,
      idempotencyKey: attempt.paymentId,
    });
    const metadata = { paymentId: attempt.paymentId };
    const charge = {
      id: "ch_local",
      currency: "usd",
      paid: true,
      captured: true,
      amount_captured: 1200,
      amount_refunded: 0,
      disputed: false,
    };
    const session = {
      id: "cs_local",
      mode: "payment",
      status: "complete",
      payment_status: "paid",
      client_reference_id: order.id,
      amount_total: 1200,
      currency: "usd",
      metadata,
      livemode: false,
      payment_intent: { metadata, status: "succeeded", latest_charge: charge },
    };
    const receipt = await prisma.paymentReceipt.create({
      data: {
        id: randomUUID(),
        accountRef,
        environment: "test",
        provider: "stripe",
        kind: "session",
        objectRef: session.id,
        status: "queued",
      },
    });
    retrieve.mockResolvedValue({ ...session, amount_total: 1201 });
    await expect(processEvent(receipt)).rejects.toThrow();
    expect((await lookup(input)).sessionRef).toBeNull();
    retrieve.mockResolvedValue(session);
    await processEvent(receipt);
    await processEvent(receipt);
    expect(create).toHaveBeenCalledOnce();
    expect(retrieve).toHaveBeenCalledWith(session.id, expect.anything(), { stripeAccount: accountRef });
    const paid = await lookup(input);
    expect(paid).toMatchObject({ state: "succeeded", chargeRef: charge.id, sessionRef: session.id });
    const r = await refund(paid, "request_xyz", 1200);
    expect(r.status).toBe("REVIEW");
    const ref = { ...receipt, kind: "refund", objectRef: "re_fixture" };
    refunds.retrieve.mockResolvedValue({
      id: ref.objectRef,
      metadata: { request: r.refundId },
      charge: charge.id,
      status: "succeeded",
      currency: "usd",
      amount: 1200,
    });
    await processEvent(ref);
    await processEvent(ref);
    await processEvent(receipt);
    expect(refunds.create).toHaveBeenCalledExactlyOnceWith(
      { amount: 1200, charge: charge.id, metadata: { request: r.refundId } },
      { stripeAccount: accountRef, idempotencyKey: r.refundId },
    );
    expect((await lookup(input)).state).toBe("refunded");
    expect(await prisma.paymentOutbox.count({ where: { orderId: order.id } })).toBe(2);
    await disconnect(await owned(ownerId, seller.id));
    await disconnect(await owned(ownerId, seller.id));
    expect(oauth.deauthorize).toHaveBeenCalledOnce();
    await expect(lookup(input)).rejects.toThrow();
  }, 20000);
  test("a restarted worker verifies an interrupted MonCash checkout by order without repeating CreatePayment", async () => {
    const client = randomUUID();
    vi.stubEnv("PAYMENT_MONCASH_" + hash(ownerId), JSON.stringify({ client, secret: "synthetic_secret" }));
    const order = await prisma.commerceOrder.create({
      data: {
        storeId,
        subtotalMinor: 1025,
        totalMinor: 1025,
        currency: "HTG",
        paymentProvider: "payment",
        paymentEnvironment: "test",
      },
    });
    let reference = "";
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/oauth/token"))
        return Response.json({ token_type: "bearer", access_token: "simulated_token", expires_in: 300 });
      if (url.endsWith("/v1/CreatePayment")) {
        reference = JSON.parse(String(init.body)).orderId;
        throw Error("simulated provider response loss");
      }
      if (url.endsWith("/v1/RetrieveOrderPayment") && JSON.parse(String(init.body)).orderId === reference) {
        return Response.json({
          status: 200,
          payment: { transaction_id: "987654321", reference, message: "successful", cost: "10.25" },
        });
      }
      throw Error("Unexpected simulator call");
    });
    vi.stubGlobal("fetch", fetcher);
    const c = await owned(ownerId, (await connectMon(actor)).connectionId);
    await bind(c, t);
    const command = { ...t, connectionId: c.id, orderId: order.id };
    const attempt = await checkout(command);
    expect(attempt.state).toBe("review");
    expect(reference).toBe(attempt.paymentId);
    await prisma.merchantPayment.update({ where: { id: reference }, data: { dueAt: new Date(0) } });
    await tick();
    await tick();
    expect(await lookup(command)).toMatchObject({ state: "succeeded", chargeRef: "987654321" });
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/v1/CreatePayment"))).toHaveLength(1);
    expect(await prisma.paymentOutbox.count({ where: { orderId: order.id } })).toBe(1);
  }, 20000);
  test("an abandoned Square refresh cannot reuse a single-use token and revocation is scoped", async () => {
    const c = await prisma.paymentConnection.create({
      data: {
        ownerId,
        provider: "square",
        accountRef: "lost_" + randomUUID(),
        environment: "test",
        status: "active",
        capabilities: ["checkout"],
        locations: ["loc_123"],
      },
    });
    await prisma.paymentCredential.create({
      data: {
        connectionId: c.id,
        ...seal({ access: "prior_access", refresh: "single_use" }, context(c)),
        leaseId: randomUUID(),
        leaseUntil: new Date(0),
        expiresAt: new Date(0),
      },
    });
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (!url.endsWith("/oauth2/revoke") || JSON.parse(String(init.body)).merchant_id !== c.accountRef)
        throw Error("unexpected call");
      return Response.json({ success: true });
    });
    vi.stubGlobal("fetch", fetcher);
    vi.stubEnv("PAYMENT_SQUARE_SECRET", "local_fixture");
    await tick();
    const stale = await owned(ownerId, c.id);
    expect(stale.status).toBe("reauthorize");
    await expect(credential(stale, ownerId)).rejects.toThrow();
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/oauth2/token"))).toHaveLength(0);
    await disconnect(stale);
    const revoked = await owned(ownerId, c.id);
    expect(revoked.status).toBe("revoked");
    expect(await prisma.paymentCredential.findUnique({ where: { connectionId: c.id } })).toBeNull();
    await expect(credential(c, ownerId)).rejects.toThrow();
    await disconnect(revoked);
    expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/oauth2/revoke"))).toHaveLength(1);
    expect(await prisma.paymentAudit.count({ where: { subject: c.id, action: "disconnected" } })).toBe(1);
    expect((await owned(ownerId, connectionId)).status).toBe("active");
    expect(await prisma.paymentCredential.findUnique({ where: { connectionId } })).not.toBeNull();
  }, 20000);
  test.each(["refused", "lost-response"] as const)(
    "Square disconnect preserves encrypted recovery evidence on %s",
    async (outcome) => {
      const c = await prisma.paymentConnection.create({
        data: {
          ownerId, provider: "square", accountRef: "uncertain_" + randomUUID(),
          environment: "test", status: "active", capabilities: ["checkout"], locations: ["loc_123"],
        },
      });
      const vault = await prisma.paymentCredential.create({
        data: {
          connectionId: c.id,
          ...seal({ access: "prior_access", refresh: "single_use" }, context(c)),
          expiresAt: new Date(Date.now() + 3 * 86400000),
        },
      });
      await bind(c, t, "loc_123");
      const active = await owned(ownerId, c.id);
      const observations: unknown[] = [];
      const fetcher = vi.fn(async (url: string, init: RequestInit) => {
        observations.push({ url, merchant: JSON.parse(String(init.body)).merchant_id,
          status: (await owned(ownerId, c.id)).status,
          vault: await prisma.paymentCredential.findUnique({ where: { connectionId: c.id } }) });
        if (outcome === "lost-response") throw Error("simulated revocation response loss");
        return Response.json({ success: false });
      });
      vi.stubGlobal("fetch", fetcher);
      vi.stubEnv("PAYMENT_SQUARE_SECRET", "local_fixture");
      await expect(disconnect(active)).rejects.toThrow();
      expect(observations).toEqual([{ url: expect.stringMatching(/\/oauth2\/revoke$/),
        merchant: c.accountRef, status: "revoking", vault }]);
      const pending = await owned(ownerId, c.id);
      expect(pending.status).toBe("revoking");
      expect(pending.revokedAt).toBeNull();
      expect(await prisma.paymentCredential.findUnique({ where: { connectionId: c.id } })).toEqual(vault);
      expect(await prisma.paymentBinding.count({ where: { connectionId: c.id, revokedAt: null } })).toBe(0);
      expect(await prisma.paymentAudit.count({ where: { subject: c.id, action: "disconnected" } })).toBe(0);
      await expect(credential(active, ownerId)).rejects.toThrow();
      await expect(disconnect(pending)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
    20000,
  );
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
    await prisma.$queryRaw`SELECT payment_leave(${lease}::uuid)`;
    await prisma.$queryRaw`SELECT payment_transition('merchant',2,'frozen','test')`;
    vi.stubEnv("PAYMENT_MERCHANT_GENERATION", "3");
    try {
      const payload = { id: organizationId, createdAt: "2026-01-01", updatedAt: "2026-01-02" };
      const history = () =>
        plan([{ kind: "Organization", payload }], {
          [organizationId]: { ownerId, environment: "test", stores: [], identities: [], accounts: {} },
        });
      const batch = history();
      expect(await archive(batch)).toMatchObject({ inserted: 0, pending: 1 });
      await expect(archive(batch, "incorrect")).rejects.toThrow();
      expect(await archive(batch, batch.digest)).toMatchObject({ inserted: 1 });
      expect(await archive(batch, batch.digest)).toMatchObject({ unchanged: 1, inserted: 0 });
      payload.updatedAt = "2026-01-03";
      expect((await archive(history(), history().digest)).conflicts).toHaveLength(1);
      expect(await importSquare(row, map)).toBe("eligible");
      expect(await importSquare(row, map, true)).toBe("imported");
      await expect(importSquare({ ...row, accountRef: "different" }, map, true)).rejects.toThrow();
      vi.stubEnv("PAYMENT_VAULT_ACTIVE", "green");
      vi.stubEnv("PAYMENT_VAULT_green", "34".repeat(32));
      await rewrap(row.connectionId);
      expect(await importSquare(row, map, true)).toBe("unchanged");
      expect(await prisma.paymentBinding.count({ where: { connectionId: row.connectionId } })).toBe(0);
    } finally {
      await prisma.$queryRaw`SELECT payment_transition('merchant',3,'payment','test')`;
    }
  });
});
