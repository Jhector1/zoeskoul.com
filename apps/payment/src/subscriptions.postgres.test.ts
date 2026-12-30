import { expect, test, vi } from "vitest";
import { randomBytes } from "node:crypto";
import {
  paymentServer,
  applicationPayments,
  type SubscriptionEvent,
  type SubscriptionTransaction,
} from "@zoeskoul/provider-contracts";
import { paymentWork } from "./security";
import { consentAccess, entitlement, registrationScope } from "./merchant/subscriptions";
import { application, deliverApplications } from "./merchant/applications";
import { POST } from "./app/v2/applications/route";

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22")(
  "signed entitlement snapshots survive lost acknowledgement and revoke without regrant",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_payment",
      "/zoeskoul",
      "",
    ]);
    vi.stubEnv("NODE_ENV", "production");
    const { other, orderId, ...target } = JSON.parse(process.env.V22_FIXTURE!);
    const key = () => randomBytes(32).toString("hex");
    const { id: deploymentId, artifactHash } = JSON.parse(process.env.V22_EXTERNAL!);
    const subscriber = key(),
      scope = {
        ...target,
        deploymentId,
        applicationId: "fixture_" + key(),
        generation: "2",
        environment: "live",
      };
    const registration = {
      scope,
      standaloneArtifact: artifactHash,
      eventKey: key(),
      requestKey: key(),
      endpoint: "https://fixture.invalid/events",
      actions: ["register", "subscription", "entitlement"],
      operations: ["share", "revoke"],
      continuityId: key(),
    };
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON", JSON.stringify([registration]));
    const row = application(scope.applicationId);
    const run = <T>(work: () => Promise<T>) => paymentWork("merchant", work);
    const sdk = applicationPayments(scope, row.requestKey, (url, init) => POST(new Request(url, init)));
    const changes: SubscriptionEvent[] = [];
    const nonces = new Set<string>();
    const transaction: SubscriptionTransaction = {
      async nonce(n) {
        if (nonces.has(n)) return false;
        nonces.add(n);
        return true;
      },
      async version(customer) {
        expect(customer).toBe(subscriber);
        return changes.at(-1)?.version ?? 0;
      },
      async apply(event) {
        changes.push(event);
      },
    };
    const app = paymentServer({
      ...registration,
      authorize: async () => false,
      transaction: async () => {
        throw Error("wrong ledger");
      },
      subscriptionTransaction: (fn) => fn(transaction),
    });
    const grant = (operation: "share" | "revoke", buyer = target.tenantId) =>
      run(() => consentAccess(row, buyer, { operation, parameters: { subscriber } }));
    const moved = { ...row, scope: { ...row.scope, deploymentId: other } };
    expect(registrationScope(moved)).toBe(registrationScope(row));
    expect(registrationScope({ ...moved, scope: { ...moved.scope, tenantId: other } })).not.toBe(
      registrationScope(row),
    );
    expect(registrationScope({ ...moved, continuityId: key() })).not.toBe(registrationScope(row));
    const { bind, owned, ownerFor } = await import("./merchant/connections");
    const { withRelease } = await import("./merchant/standalone");
    await expect(run(() => ownerFor(scope))).rejects.toThrow();
    await expect(sdk.register()).rejects.toThrow();
    const connection = await run(() => owned(target.tenantId, target.connectionId));
    await run(() => withRelease(row, () => bind(connection, scope)));
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON", JSON.stringify([{ ...registration, standaloneArtifact: key() }]));
    await expect(sdk.register()).rejects.toThrow();
    vi.stubEnv(
      "PAYMENT_APPLICATIONS_JSON",
      JSON.stringify([{ ...registration, endpoint: "https://foreign.invalid/events" }]),
    );
    await expect(sdk.register()).rejects.toThrow();
    vi.stubEnv("PAYMENT_APPLICATIONS_JSON", JSON.stringify([registration]));
    await sdk.register();
    await grant("share");
    await expect(grant("share", other)).rejects.toThrow();
    await expect(run(() => entitlement({ ...row, continuityId: key() }, subscriber))).rejects.toThrow();
    const delayed = "0".repeat(64);
    let delayedAttempts = 0;
    let lost = true,
      replay: Request | undefined;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toBe(registration.endpoint);
      const req = new Request(url, init);
      if ((await req.clone().json()).event.subscriber === delayed) {
        delayedAttempts++;
        return new Response(null, { status: 503 });
      }
      replay = req.clone();
      const response = await app.webhook(req);
      if (lost) {
        lost = false;
        throw Error("ack lost");
      }
      return response;
    });
    try {
      expect(await run(deliverApplications)).toMatchObject({ failed: 1 });
      expect(changes).toMatchObject([{ version: 1, funded: true, plan: "basic" }]);
      await expect(app.webhook(replay!)).rejects.toThrow("PAYMENT_REPLAY");
      expect(await run(deliverApplications)).toMatchObject({ failed: 0 });
      expect(changes).toHaveLength(1);
      await run(() => consentAccess(row, target.tenantId, {
        operation: "share", parameters: { subscriber: delayed },
      }));
      await grant("revoke");
      expect(await run(deliverApplications)).toMatchObject({ failed: 1 });
      expect(await run(deliverApplications)).toMatchObject({ failed: 1 });
      expect(delayedAttempts).toBe(2);
      expect(changes).toMatchObject([
        { version: 1, funded: true },
        { version: 2, funded: false, until: null },
      ]);
      expect(await sdk.entitlement(subscriber)).toMatchObject({ version: 2, funded: false });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
  30000,
);
