// Execute the source included in generated/restored projects as a standalone
// Node server module. The shared SDK and portable SDK act as each other's peers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import ts from "typescript";
const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
async function load(source) {
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return import("data:text/javascript;base64," + Buffer.from(result.outputText).toString("base64"));
}
const { paymentSource } = await load(read("../build-materializer/src/paymentSource.ts"));
const portable = await load(paymentSource);
const canonical = await load(
  read("src/platform.ts") + "\n" + read("src/application.ts").replace(/^import [^;]*;\n/gm, ""),
);
const scope = {
  applicationId: "app",
  tenantId: "owner",
  storeId: "store",
  deploymentId: "release",
  projectId: "project",
  connectionId: "seller",
  environment: "test",
  generation: "2",
};
const requestKey = randomBytes(32).toString("hex"),
  eventKey = randomBytes(32).toString("hex");
async function commands(sdk, peer) {
  const calls = [];
  const send = async (url, init) => {
    assert.equal(url, "https://payments.zoeskoul.test/v2/applications");
    await peer.verifyApplication("command", scope, init.body, init.headers, requestKey);
    const { scope: received, command } = JSON.parse(init.body);
    assert.deepEqual(received, scope);
    calls.push(command);
    if(command.action==="subscription")return Response.json({url:peer.subscriptionOrigin(scope,command.request.operation)+"/api/billing/application#"+"b".repeat(64)});
    if(command.action==="entitlement")return Response.json({subscriber:command.subscriber,product:"builder_ai",funded:false});
    return Response.json({ orderId: "order", paymentId: "payment", state: "pending" });
  };
  const client = sdk.applicationPayments(scope, requestKey, send);
  for(const operation of Object.keys(peer.subscriptionOperations))await client.subscription({operation,parameters:{}});
  await client.entitlement("a".repeat(64));
  await client.methods();
  await client.history();
  const server = sdk.paymentServer(
    {
      scope,
      requestKey,
      eventKey,
      authorize: async (req, _, id) => id === "order",
      transaction: async () => {
        throw Error();
      },
    },
    send,
  );
  const request = new Request("https://fixture.invalid/", { method: "POST" });
  await server.register();
  await server.order(request, "checkout", "order");
  await server.order(new Request(request.url), "status", "order");
  await server.refund(request, "order", "request", 500, "approval");
  await assert.rejects(server.order(request, "checkout", "foreign"));
  assert.deepEqual([...new Set(calls.map((c) => c.action))].sort(), [...peer.applicationActions].sort());
  return calls;
}
assert.deepEqual(await commands(portable, canonical), await commands(canonical, portable));
console.log("PASS portable SDK and shared SDK signed command parity");

// A separate application database. Reopen after every delivery, including
// a rolled back write and a committed fulfillment whose acknowledgement was lost.
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const file = join(mkdtempSync(join(tmpdir(), "zoe-fulfill-")), "orders.db");
const initial = new DatabaseSync(file);
initial.exec(`
CREATE TABLE nonce (id TEXT PRIMARY KEY);
CREATE TABLE event (id TEXT PRIMARY KEY);
CREATE TABLE orders (id TEXT PRIMARY KEY, amountMinor INTEGER, currency TEXT, paymentId TEXT, version INTEGER, fulfilled INTEGER);
INSERT INTO orders VALUES ('order',500,'USD',NULL,0,0);
`);
initial.close();
let interrupt = true;
async function transaction(run) {
  const db = new DatabaseSync(file);
  db.exec("BEGIN IMMEDIATE");
  try {
    await run({
      nonce: async (id) => db.prepare("INSERT OR IGNORE INTO nonce VALUES (?)").run(id).changes === 1,
      order: async (id) => db.prepare("SELECT * FROM orders WHERE id=?").get(id),
      seen: async (id) => Boolean(db.prepare("SELECT 1 FROM event WHERE id=?").get(id)),
      apply: async (e) => {
        db.prepare("INSERT INTO event VALUES (?)").run(e.id);
        db.prepare("UPDATE orders SET paymentId=?,version=?,fulfilled=fulfilled+? WHERE id=?").run(
          e.paymentId,
          e.version,
          Number(e.state === "succeeded"),
          e.orderId,
        );
        if (interrupt) throw Error("SIMULATED_CRASH");
      },
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}
const event = {
  id: "pay_1",
  paymentId: "pay",
  storeId: scope.storeId,
  connectionId: scope.connectionId,
  orderId: "order",
  version: 1,
  state: "succeeded",
  currency: "USD",
  amountMinor: 500,
  environment: "test",
  createdAt: new Date().toISOString(),
};
const raw = JSON.stringify({ scope, event });
const sign = () => canonical.signApplication("event", scope, raw, eventKey);
const receive = (headers) =>
  portable
    .paymentServer({ scope, requestKey, eventKey, authorize: async () => false, transaction })
    .webhook(new Request("https://fixture.invalid/events", { method: "POST", headers, body: raw }));
const first = await sign();
await assert.rejects(receive(first), /SIMULATED_CRASH/);
interrupt = false;
await receive(first);
await assert.rejects(receive(first), /PAYMENT_REPLAY/);
assert.deepEqual(await (await receive(await sign())).json(), { ack: event.id });
const final = new DatabaseSync(file);
assert.equal(final.prepare("SELECT fulfilled FROM orders").get().fulfilled, 1);
assert.equal(final.prepare("SELECT count(*) AS count FROM event").get().count, 1);
final.close();
console.log("PASS portable durable fulfillment, crash rollback, lost acknowledgement and replay");

// Bind real HTTP listeners on loopback for each independent application release.
// Only the durable application database survives replacement and rollback.
import { createServer } from "node:http";
import { once } from "node:events";
const releaseA = { scope, requestKey, eventKey };
const releaseB = {
  scope: { ...scope, deploymentId: "replacement" },
  requestKey: randomBytes(32).toString("hex"),
  eventKey: randomBytes(32).toString("hex"),
};
const updated = { ...event, version: 2, id: "pay_2", state: "refunded" };
async function deliver(installed, signer, drop = false) {
  const handler = portable.paymentServer({ ...installed, authorize: async () => false, transaction });
  const listener = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const result = await handler.webhook(new Request("https://fixture.invalid/events", {
        method: req.method, headers: req.headers, body: Buffer.concat(chunks),
      }));
      if (drop) return res.destroy();
      res.writeHead(result.status).end(await result.text());
    } catch {
      res.writeHead(403).end();
    }
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const body = JSON.stringify({ scope: signer.scope, event: updated });
    const headers = await canonical.signApplication("event", signer.scope, body, signer.eventKey);
    const result = await fetch("http://127.0.0.1:" + listener.address().port + "/events", {
      method: "POST", headers, body, redirect: "error",
    });
    return result.ok ? (await result.json()).ack : result.status;
  } finally {
    listener.closeAllConnections();
    await new Promise((done) => listener.close(done));
  }
}
assert.equal(await deliver(releaseB, releaseA), 403);
await assert.rejects(deliver(releaseB, releaseB, true), /fetch failed/);
const committed = new DatabaseSync(file);
assert.equal(committed.prepare("SELECT version FROM orders").get().version, 2);
committed.close();
assert.equal(await deliver(releaseA, releaseB), 403);
assert.equal(await deliver(releaseA, releaseA), updated.id);
const rolledBack = new DatabaseSync(file);
assert.equal(rolledBack.prepare("SELECT fulfilled FROM orders").get().fulfilled, 1);
assert.equal(rolledBack.prepare("SELECT count(*) AS count FROM event").get().count, 2);
rolledBack.close();
console.log("PASS HTTP release replacement, retired key rejection, post-commit disconnect and rollback acknowledgement");
