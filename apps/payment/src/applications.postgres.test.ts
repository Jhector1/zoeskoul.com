import { vi, expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import {
  applicationPayments,
  fulfillPayment,
  type ApplicationScope,
  type FulfillmentTransaction,
} from "@zoeskoul/provider-contracts";
import { prisma } from "@zoeskoul/db";
import { paymentWork, authorize } from "./security";
import { bind } from "./merchant/connections";
import { lookup, reconcile } from "./merchant/ledger";
import { assertPollingAllowed, deliverApplications, approveRefund } from "./merchant/applications";
import { POST } from "./app/v2/applications/route";
import { sendPayment } from "@zoeskoul/platform-server/payment";

const simulator = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn(), refund: vi.fn() }));
vi.mock("stripe", () => ({
  default: class {
    on() {}
    checkout = { sessions: simulator };
    refunds = { create: simulator.refund };
  },
}));

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22")(
  "live-mode scoped checkout, provider recovery, signed retry and replay isolation",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_payment",
      "/zoeskoul",
      "",
    ]);
    vi.stubEnv("NODE_ENV", "production");
    const { orderId, other, ...ids } = JSON.parse(process.env.V22_FIXTURE!);
    const scope: ApplicationScope = {
      ...ids,
      environment: "live",
      applicationId: "fixture_app",
      generation: "2",
    };
    const requestKey = randomBytes(32).toString("hex"),
      eventKey = randomBytes(32).toString("hex");
    vi.stubEnv(
      "PAYMENT_APPLICATIONS_JSON",
      JSON.stringify([
        {
          scope,
          continuityId:randomBytes(32).toString("hex"),
          requestKey,
          eventKey,
          endpoint: "https://fixture.invalid/events",
          actions: ["methods", "checkout", "status", "history", "refund", "register"],
        },
      ]),
    );
    const run = <T>(work: () => Promise<T>) => paymentWork("merchant", work);
    await run(async () => {
      const c = await prisma.paymentConnection.create({
        data: {
          id: scope.connectionId,
          ownerId: scope.tenantId,
          environment: "live",
          accountRef: "acct_" + scope.connectionId.replaceAll("-", ""),
          provider: "stripe",
          capabilities: ["checkout", "refund"],
          locations: [],
          status: "active",
        },
      });
      await bind(c, scope);
    });
    let replay: Request;
    const send: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      replay = req.clone();
      return POST(req);
    };
    const client = applicationPayments(scope, requestKey, send);
    expect(await client.methods()).toMatchObject([{ connectionId: scope.connectionId, provider: "stripe" }]);
    expect((await POST(replay!)).status).toBe(403);
    for (const changed of [
      { tenantId: other },
      { deploymentId: other },
      { projectId: other },
      { environment: "test" as const },
      { generation: "1" },
    ])
      await expect(
        applicationPayments({ ...scope, ...changed }, requestKey, send).methods(),
      ).rejects.toThrow();
    await expect(applicationPayments(scope, eventKey, send).methods()).rejects.toThrow();
    expect(() => assertPollingAllowed(scope)).toThrow();
    expect(() => assertPollingAllowed({ ...ids, connectionId: other })).not.toThrow();
    await client.register();
    simulator.create.mockResolvedValue({
      id: "cs_fixture",
      livemode: true,
      url: "https://checkout.stripe.com/c/pay/test",
    });
    const checkout = await client.checkout(orderId);
    expect(checkout.state).toBe("pending");
    expect((await client.checkout(orderId)).paymentId).toBe(checkout.paymentId);
    expect(simulator.create).toHaveBeenCalledOnce();
    const payment = await run(() => lookup({ ...scope, orderId }));
    simulator.retrieve.mockRejectedValueOnce(Error("OUTAGE"));
    await expect(run(() => reconcile(payment))).rejects.toThrow("OUTAGE");
    expect((await client.status(orderId)).state).toBe("pending");
    simulator.retrieve.mockResolvedValue({
      id: "cs_fixture",
      mode: "payment",
      livemode: true,
      status: "complete",
      payment_status: "paid",
      client_reference_id: orderId,
      metadata: { paymentId: payment.id },
      amount_total: 1000,
      currency: "usd",
      payment_intent: {
        status: "succeeded",
        metadata: { paymentId: payment.id },
        latest_charge: {
          paid: true,
          captured: true,
          amount_captured: 1000,
          amount_refunded: 0,
          currency: "usd",
          id: "ch_fixture",
        },
      },
    });
    await run(() => reconcile(payment));
    expect((await client.status(orderId)).state).toBe("succeeded");
    expect(await client.history()).toHaveLength(1);
    await expect(client.refund(orderId, "request", 100, "a".repeat(64))).rejects.toThrow();
    await expect(
      run(() =>
        approveRefund(other, scope.connectionId, {
          applicationId: scope.applicationId,
          orderId,
          requestId: "request",
          amountMinor: 100,
        }),
      ),
    ).rejects.toThrow();
    const seen = new Set<string>(),
      nonces = new Set<string>();
    const apply = vi.fn(async (e: { id: string }) => {
      seen.add(e.id);
    });
    const tx: FulfillmentTransaction = {
      nonce: async (n) => {
        if (nonces.has(n)) return false;
        nonces.add(n);
        return true;
      },
      order: async () => ({ amountMinor: 1000, currency: "USD", version: seen.size, paymentId: payment.id }),
      seen: async (id) => seen.has(id),
      apply,
    };
    const [original] = JSON.parse(process.env.PAYMENT_APPLICATIONS_JSON!);
    const next = JSON.parse(process.env.V22_EXTERNAL!);
    const released={...original,scope:{...scope,deploymentId:next.id},standaloneArtifact:next.artifactHash,
      requestKey:randomBytes(32).toString("hex"), eventKey:randomBytes(32).toString("hex"),
      priorDeployments:[scope.deploymentId]};
    const {withRelease}=await import("./merchant/standalone");
    const {owned}=await import("./merchant/connections");
    await run(async()=>{const c=await owned(scope.tenantId,scope.connectionId);
      await withRelease(released,()=>bind(c,released.scope));});
    const after=applicationPayments(released.scope,released.requestKey,send);
    let receiver=original;
    let attempts = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const raw = String(init.body),
        h = new Headers(init.headers);
      const consume = (s = receiver.scope) => fulfillPayment(s, receiver.eventKey, raw, h, (f) => f(tx));
      await expect(consume({ ...scope, tenantId: other })).rejects.toThrow();
      const result = await consume();
      await expect(consume()).rejects.toThrow("PAYMENT_REPLAY");
      if (++attempts === 1) throw Error("ACK_LOST");
      return result;
    });
    expect(await run(deliverApplications)).toEqual({ delivered: 0, failed: 1 });
    // Publish while the original acknowledgement is missing. The new server
    // must verify a new signature but retain the same durable fulfillment ID.
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON",JSON.stringify([{...released,continuityId:"a".repeat(64)}]));
    await expect(after.register()).rejects.toThrow();
    receiver=released;
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON",JSON.stringify([released]));
    await after.register();
    await expect(client.status(orderId)).rejects.toThrow();
    expect((await after.status(orderId)).paymentId).toBe(payment.id);
    expect(await run(deliverApplications)).toEqual({ delivered: 1, failed: 0 });
    expect(await run(deliverApplications)).toEqual({ delivered: 0, failed: 0 });
    expect(apply).toHaveBeenCalledOnce();
    receiver=original;
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON",JSON.stringify([{...original,priorDeployments:[next.id]}]));
    await client.register();
    await expect(after.status(orderId)).rejects.toThrow();
    expect((await client.status(orderId)).paymentId).toBe(payment.id);
    const command = { applicationId: scope.applicationId, orderId, requestId: "request", amountMinor: 100 };
    const approve = () => run(() => approveRefund(scope.tenantId, scope.connectionId, command));
    const token = (await approve()).approval;
    simulator.refund.mockImplementation(async ({ charge, amount, metadata }) => ({
      id: "re_" + orderId.replaceAll("-", ""),
      charge,
      amount,
      metadata,
      currency: "usd",
      status: "succeeded",
    }));
    await expect(client.refund(orderId, "request", 200, token)).rejects.toThrow();
    const result = await client.refund(orderId, "request", 100, token);
    expect(result.status).toBe("SUCCEEDED");
    await expect(client.refund(orderId, "request", 100, token)).rejects.toThrow();
    expect(await client.refund(orderId, "request", 100, (await approve()).approval)).toEqual(result);
    expect(simulator.refund).toHaveBeenCalledOnce();
    expect((await client.status(orderId)).state).toBe("partially_refunded");
    expect(await run(deliverApplications)).toEqual({ delivered: 1, failed: 0 });
    expect(apply).toHaveBeenCalledTimes(2);
    vi.stubEnv("PAYMENT_INTERNAL_ORIGIN", "https://payment.invalid");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const req = new Request(url, init),
        raw = new Uint8Array(await req.arrayBuffer());
      expect(await authorize("web", req, raw)).toBe(true);
      expect(await authorize("web", req, raw)).toBe(false);
      return paymentWork("platform", async () => Response.json({ ok: true }));
    });
    expect(
      (
        await sendPayment(
          "web",
          "/internal/platform/web/billing/status",
          new Request("https://fixture.invalid"),
        )
      ).ok,
    ).toBe(true);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  },
  30000,
);
