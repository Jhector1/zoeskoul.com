import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { resolve } from "node:path";
import { strict as assert } from "node:assert";
import { signature } from "@zoeskoul/platform-server/payment";

async function main() {
  const db = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(db.hostname, "127.0.0.1");
  assert.equal(db.pathname, "/payment_v18");
  assert.equal(db.username, "v18runtime");
  const key = randomBytes(32).toString("hex");
  const webKey = randomBytes(32).toString("hex");
  const root = "http://127.0.0.1:13019";
  const child = spawn(process.execPath, [resolve("../../apps/payment/.next/standalone/apps/payment/server.js")], {
    stdio: "inherit",
    env: {
      PATH: process.env.PATH,
      NODE_OPTIONS: "--require=" + resolve("../../apps/payment/scripts/no-network.cjs"),
      PORT: "13019",
      HOSTNAME: "127.0.0.1",
      DATABASE_URL: db.href,
      PAYMENT_ENVIRONMENT: "test",
      PAYMENT_PLATFORM_GENERATION: "4",
      PAYMENT_MERCHANT_GENERATION: "4",
      PAYMENT_DATABASE: "payment_v18",
      PAYMENT_DB_SYSTEM_ID: process.env.PAYMENT_DB_SYSTEM_ID,
      PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.test",
      PAYMENT_KEY_ZOEBUILD: key,
      PAYMENT_KEY_WEB: webKey,
      ZOESKOUL_BUILD_HANDOFF_SECRET: randomBytes(32).toString("hex"),
      STRIPE_WEBHOOK_SECRET: "whsec_synthetic",
      LEARNOIR_STRIPE_SECRET_KEY: "sk_test_synthetic",
      NEXT_PUBLIC_ZOEBUILD_ORIGIN: "https://zoebuild.test",
      APP_ORIGIN: "https://zoeskoul.test",
      NEXT_PUBLIC_WEBSITE_ORIGIN: "https://zoeskoul.test",
    },
  });
  const exit = once(child, "exit");
  try {
    let started = false;
    for (let i = 0; i < 60 && !started; i++) {
      if (child.exitCode !== null) throw Error("Startup failed");
      started = await fetch(root + "/health").then(
        (r) => r.ok,
        () => false,
      );
      if (!started) await new Promise((r) => setTimeout(r, 250));
    }
    assert(started);
    assert.equal((await fetch(root + "/ready")).status, 200);
    const hint = await fetch(root + "/return/unknown_fixture");
    assert.equal(hint.status, 200);
    assert.equal(await hint.text(), "Return to your store to check payment status.");
    const path = "/internal/platform/zoebuild/billing/checkout";
    assert.equal((await fetch(root + path, { method: "POST" })).status, 403);
    const headers = new Headers({
      "x-service": "zoebuild",
      "x-time": String(Date.now()),
      "x-payment-generation": "4",
      "x-nonce": randomUUID(),
      origin: "https://forged.example",
      "content-type": "application/json",
    });
    headers.set("x-payment-signature", signature(key, "test", "POST", path, headers, Buffer.from("{}")));
    const request = () => fetch(root + path, { method: "POST", headers, body: "{}" });
    const denied = await request();
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, "BILLING_ORIGIN_MISMATCH");
    assert.equal((await request()).status, 403);
    assert.equal((await fetch(root + "/internal/merchant", { method: "POST" })).status, 403);
    assert.equal((await fetch(root + "/internal/commerce", { method: "POST" })).status, 403);
    assert.equal((await fetch(root + "/internal/worker")).status, 403);
    const signed = async (caller: "web" | "zoebuild", path: string, body = "{}") => {
      const h = new Headers({
        "x-service": caller,
        "x-time": String(Date.now()),
        "x-payment-generation": "4",
        "x-nonce": randomUUID(),
        origin: "https://forged.example",
        "content-type": "application/json",
      });
      h.set(
        "x-payment-signature",
        signature(caller === "web" ? webKey : key, "test", "POST", path, h, Buffer.from(body)),
      );
      return fetch(root + path, { method: "POST", headers: h, body, redirect: "manual" });
    };
    const registry = await import("node:fs/promises").then((fs) =>
      fs.readFile("../../apps/payment/src/platform/handlers.mjs", "utf8"),
    );
    const entries = Array.from(registry.matchAll(/"(GET|POST|PATCH) ((?:web|zoebuild)\/[a-z/-]+)":/g));
    assert.equal(entries.length, 38);
    for (const [, method, entry] of entries) {
      const denied = await fetch(root + "/internal/platform/" + entry, { method, redirect: "manual" });
      assert.equal(denied.status, 403, entry);
    }
    assert.equal((await signed("web", "/internal/platform/web/billing/checkout")).status, 403);
    assert.equal((await signed("web", "/internal/platform/web/billing/zoebuild-ai-credits")).status, 401);
    assert.equal((await signed("web", "/internal/platform/web/stripe/webhook")).status, 400);
    assert.equal((await signed("web", "/internal/platform/zoebuild/billing/checkout")).status, 403);
    assert.equal(
      (await signed("zoebuild", "/internal/store/stripe/webhook?projectId=fixture&environment=test")).status,
      400,
    );
    assert.equal((await fetch(root + "/webhooks/platform/stripe", { method: "POST", body: "{}" })).status, 400);
    assert.equal((await fetch(root + "/internal/store", { method: "POST" })).status, 403);
    console.log("Payment HTTP smoke passed");
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await exit;
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
