import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { test, expect, vi } from "vitest";
import Stripe from "stripe";
import { signedEvent } from "./merchant/events";
import { subscriptionOperations, platformOperations } from "@zoeskoul/provider-contracts";
const contracts = JSON.parse(readFileSync("acceptance/consumer-contracts.json", "utf8"));
test("MasygLink proxy routes and endpoint preservation gate are intact", () => {
  const caddy = readFileSync("../../" + contracts.edgeSource, "utf8");
  for (const [host, upstream] of Object.entries(contracts.edge)) {
    const blocks = caddy.split(host + " {");
    expect(blocks).toHaveLength(2);
    expect(blocks[1].split("\n}")[0]).toContain("reverse_proxy " + upstream + " {");
  }
  const evidence = readFileSync(
    "../../zoe-infra/hosts/zoebuild/production/deployment/coordinated_evidence.py",
    "utf8",
  );
  expect(evidence).toContain("doc['" + contracts.endpointContinuity + "'] is True");
});
test("the interactive operation allowlist contains only existing buyer routes", () => {
  for (const operation of Object.values(subscriptionOperations)) {
    expect(platformOperations).toContain(operation);
    expect(operation).toMatch(/^(GET|POST) (web|zoebuild)\/billing\//);
    expect(operation).not.toMatch(/application|webhook|admin|tutoring/);
  }
});
test("source-derived external Connect event families pass the same HMAC parser", () => {
  const key = "sk_test_" + randomBytes(20).toString("hex");
  const secret = "whsec_" + randomBytes(20).toString("hex");
  const stripe = new Stripe(key);
  vi.stubEnv("PAYMENT_CONNECT_KEY", key);
  vi.stubEnv("PAYMENT_CONNECT_WEBHOOK_SECRET", secret);
  vi.stubEnv("PAYMENT_ENVIRONMENT", "test");
  try {
    for (const [type, kind] of Object.entries(contracts.events)) {
      const event = {
        type,
        id: "evt_fixture",
        account: "acct_fixture01",
        livemode: false,
        data: { object: { id: "obj_fixture" } },
      };
      const payload = JSON.stringify(event);
      const headers = new Headers({
        [contracts.signature]: stripe.webhooks.generateTestHeaderString({ payload, secret }),
      });
      expect(signedEvent("stripe", Buffer.from(payload), headers)).toMatchObject({
        accountRef: event.account,
        environment: "test",
        kind,
        objectRef: "obj_fixture",
      });
      expect(() => signedEvent("stripe", Buffer.from(payload + " "), headers)).toThrow();
      const live = JSON.stringify({ ...event, livemode: true });
      expect(() =>
        signedEvent(
          "stripe",
          Buffer.from(live),
          new Headers({
            [contracts.signature]: stripe.webhooks.generateTestHeaderString({ payload: live, secret }),
          }),
        ),
      ).toThrow();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
