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
  assert.equal(db.username, "v18local");
  const key = randomBytes(32).toString("hex");
  const root = "http://127.0.0.1:13019";
  const child = spawn(process.execPath, [resolve("../../apps/payment/.next/standalone/apps/payment/server.js")], {
    stdio: "inherit",
    env: {
      PATH: process.env.PATH,
      PORT: "13019",
      HOSTNAME: "127.0.0.1",
      DATABASE_URL: db.href,
      PAYMENT_ENVIRONMENT: "test",
      PAYMENT_KEY_ZOEBUILD: key,
      LEARNOIR_STRIPE_SECRET_KEY: "sk_test_synthetic",
      NEXT_PUBLIC_ZOEBUILD_ORIGIN: "https://builder.example",
      NEXT_PUBLIC_WEBSITE_ORIGIN: "https://website.example",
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
    const path = "/internal/platform/zoebuild/billing/checkout";
    assert.equal((await fetch(root + path, { method: "POST" })).status, 403);
    const headers = new Headers({
      "x-service": "zoebuild",
      "x-time": String(Date.now()),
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
