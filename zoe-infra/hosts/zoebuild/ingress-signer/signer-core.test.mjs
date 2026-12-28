import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import { after, before, test } from "node:test";
import { createSignerHandler, readCloudflarePreviewConfig, PREVIEW_EDGE_CONFIG_PATH } from "./signer-core.mjs";

const edgeSecret = "edge-authentication-secret-very-long-xyz-2026";
const signingKey = "buyer-ip-signature-key-long-and-distinct-2026";
const fixedNow = 1_792_260_000_000;
let upstream;
let signer;
let signerPort;
let last;

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
function request(path = "/api/build/checkout?x=1", opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: "127.0.0.1", port: signerPort, method: opts.method ?? "POST", path,
      headers: { host: "build.zoeskoul.com", ...opts.headers },
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", part => { body += part; });
      response.on("end", () => resolve({ status: response.statusCode, body }));
    });
    req.on("error", reject);
    req.end(opts.body ?? "");
  });
}
function trustedHeaders(ip = "203.0.113.15") {
  return { "x-zoebuild-edge-auth": edgeSecret, "x-zoebuild-edge-ip": ip };
}
function privateTrustedHeaders(ip = "203.0.113.16") {
  return { "x-zoebuild-edge-auth": "private-edge-authentication-secret-long-2026", "x-zoebuild-edge-ip": ip };
}
before(async () => {
  upstream = http.createServer((req, res) => {
    last = { method: req.method, url: req.url, headers: req.headers };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  const upstreamPort = await listen(upstream);
  signer = http.createServer(createSignerHandler({ edgeSecret, signingKey, upstreamHost: "127.0.0.1", upstreamPort, now: () => fixedNow }));
  signerPort = await listen(signer);
});
after(async () => { await close(signer); await close(upstream); });

test("rejects unsigned requests, forged proof, invalid edge IP", async () => {
  assert.equal((await request()).status, 403);
  assert.equal((await request("/x", { headers: { "x-zoebuild-buyer-ip": "198.51.100.1" } })).status, 403);
  assert.equal((await request("/x", { headers: trustedHeaders("invalid IP") })).status, 403);
  assert.equal((await request("/x", { headers: { ...trustedHeaders(), "x-zoebuild-edge-auth": "wrong" } })).status, 403);
});
test("overwrites forged proof and signs correct method, pathname, timestamp, IP", async () => {
  const response = await request("/api/build/checkout?x=1", {
    headers: { ...trustedHeaders(), "x-zoebuild-buyer-ip": "198.51.100.66", "x-zoebuild-buyer-ip-timestamp": "123", "x-zoebuild-buyer-ip-signature": "0".repeat(64), "x-forwarded-for": "198.51.100.66", "content-type": "application/json" },
    body: JSON.stringify({ operation: "cart.get" }),
  });
  assert.equal(response.status, 200);
  assert.equal(last.method, "POST");
  assert.equal(last.url, "/api/build/checkout?x=1");
  assert.equal(last.headers["x-zoebuild-buyer-ip"], "203.0.113.15");
  assert.equal(last.headers["x-forwarded-for"], "203.0.113.15");
  assert.equal(last.headers["x-zoebuild-buyer-ip-timestamp"], "1792260000");
  const expected = createHmac("sha256", signingKey).update("v1\nPOST\n/api/build/checkout\n1792260000\n203.0.113.15", "utf8").digest("hex");
  assert.equal(last.headers["x-zoebuild-buyer-ip-signature"], expected);
  assert.equal(last.headers["x-zoebuild-edge-auth"], undefined);
  assert.equal(last.headers["x-zoebuild-edge-ip"], undefined);
});
test("supports IPv6 and a query without including query in the signed pathname", async () => {
  assert.equal((await request("/sites/checkout?token=ignored", { method: "GET", headers: trustedHeaders("2001:db8::1") })).status, 200);
  const expected = createHmac("sha256", signingKey).update("v1\nGET\n/sites/checkout\n1792260000\n2001:db8::1").digest("hex");
  assert.equal(last.headers["x-zoebuild-buyer-ip-signature"], expected);
});
test("refuses missing, weak, or shared secrets before startup", () => {
  for (const invalid of ["", "short", undefined]) {
    assert.throws(() => createSignerHandler({ edgeSecret: invalid, signingKey, upstreamHost: "zoebuild" }));
    assert.throws(() => createSignerHandler({ edgeSecret, signingKey: invalid, upstreamHost: "zoebuild" }));
  }
  assert.throws(() => createSignerHandler({ edgeSecret, signingKey: edgeSecret, upstreamHost: "zoebuild" }));
  for (const privateEdgeSecret of ["short", edgeSecret, signingKey]) {
    assert.throws(() => createSignerHandler({ edgeSecret, privateEdgeSecret, signingKey, upstreamHost: "zoebuild" }));
  }
});
test("accepts a distinct private transport edge without weakening the public edge", async () => {
  const isolated = http.createServer(createSignerHandler({edgeSecret,
    privateEdgeSecret:"private-edge-authentication-secret-long-2026",signingKey,
    upstreamHost:"127.0.0.1",upstreamPort:upstream.address().port,now:()=>fixedNow}));
  const port=await listen(isolated);
  try{
    const response=await new Promise((resolve,reject)=>{
      const req=http.request({hostname:"127.0.0.1",port,path:"/private",headers:{host:"p-test.zoebuild.site",...privateTrustedHeaders()}},res=>{res.resume();res.on("end",()=>resolve(res.statusCode));});
      req.on("error",reject);req.end();
    });
    assert.equal(response,200);
    assert.equal(last.headers["x-forwarded-host"],"p-test.zoebuild.site");
    assert.equal(last.headers["x-zoebuild-edge-auth"],undefined);
  }finally{await close(isolated);}
});
test("blocks absolute-form and network-path request targets", async () => {
  assert.equal((await request("//untrusted.test/path", { headers: trustedHeaders() })).status, 400);
});

test("keeps the admin monitor off public ingress and strips its credential from other requests", async () => {
  const headers = {...trustedHeaders(), "x-zoebuild-admin-monitor-secret":"a".repeat(64)};
  assert.equal((await request("/api/internal/admin/feature-flags?probe=1", {method:"GET",headers})).status, 404);
  assert.equal((await request("/api/internal/admin/feature-flags/", {method:"GET",headers})).status, 404);
  assert.equal((await request("/api/build/checkout", {headers})).status, 200);
  assert.equal(last.headers["x-zoebuild-admin-monitor-secret"], undefined);
});


test("uses bounded idle budgets for exact long-running routes", async () => {
  const { upstreamIdleTimeoutMs } =
    await import("./signer-core.mjs");

  const base = "/api/build/projects/project123";
  assert.equal(upstreamIdleTimeoutMs("PATCH",base+"/source"),300_000);
  for (const path of [base+"/source/other",base+"/sources","/api/build/projects/foreign/path/source"]) assert.equal(upstreamIdleTimeoutMs("PATCH",path),30_000);
  assert.equal(upstreamIdleTimeoutMs("GET",base+"/source"),300_000);
  for (const method of ["POST","DELETE"]) assert.equal(upstreamIdleTimeoutMs(method,base+"/source"),30_000);

  for (const suffix of [
    "/preview/development/start",
    "/assistant/verify-build",
    "/media/generate",
    "/media/video"
  ]) {
    assert.equal(
      upstreamIdleTimeoutMs("POST", base + suffix),
      300_000
    );
    assert.equal(
      upstreamIdleTimeoutMs("GET", base + suffix),
      30_000
    );
  }

  const thumbnail=base+"/preview/preview_ebced4d6-eecf-4360-8be8-aca10d24f606/development/thumbnail";
  assert.equal(upstreamIdleTimeoutMs("POST",thumbnail),62_000);
  for(const method of ["GET","PATCH","DELETE"])assert.equal(upstreamIdleTimeoutMs(method,thumbnail),30_000);
  for(const path of [thumbnail+"/other",thumbnail.replace("preview_","bad_"),thumbnail.replace("project123","foreign/path"),thumbnail.replace("/development/","/Development/"),base+"/media/thumbnail"])
    assert.equal(upstreamIdleTimeoutMs("POST",path),30_000);

  for (const path of [
    "/api/billing/checkout",
    "/api/auth/session",
    base + "/custom-domain",
    base + "/media/video/other",
    "/api/build/projects/foreign/path/media/generate"
  ]) {
    assert.equal(
      upstreamIdleTimeoutMs("POST", path),
      30_000
    );
  }
});


test("Pages signer uses one protected credential-file contract and rejects legacy or ambiguous configuration",()=>{
  const flag={ZOEBUILD_CLOUDFLARE_PREVIEW_CONFIG_FILE:PREVIEW_EDGE_CONFIG_PATH};
  const secret="c".repeat(64),raw=JSON.stringify({secret});
  assert.equal(readCloudflarePreviewConfig({},()=>{throw Error("unused")}),undefined);
  assert.deepEqual(readCloudflarePreviewConfig(flag,path=>{assert.equal(path,PREVIEW_EDGE_CONFIG_PATH);return raw;}),
    {domain:"pages.dev",originHost:"preview-origin.zoeskoul.com",secret});
  assert.throws(()=>readCloudflarePreviewConfig({...flag,ZOEBUILD_CLOUDFLARE_PREVIEW_EDGE_SECRET:secret},()=>raw),/LEGACY_ENV_CONFLICT/);
  assert.throws(()=>readCloudflarePreviewConfig({ZOEBUILD_CLOUDFLARE_PREVIEW_CONFIG_FILE:"/tmp/other"},()=>raw),/CONFIG_PATH/);
  for(const bad of [raw+"\n",JSON.stringify({secret,extra:true}),JSON.stringify({secret:"short"}),'{"secret":"'+secret+'","secret":"'+secret+'"}']){
    assert.throws(()=>readCloudflarePreviewConfig(flag,()=>bad),/CONFIG_INVALID/);
  }
  assert.throws(()=>readCloudflarePreviewConfig(flag,()=>{throw Error(secret)}),e=>e.message==="CLOUDFLARE_PREVIEW_CONFIG_INVALID");
});

test("logout reaches Next with trusted HTTPS forwarding only", async () => {
  const result = await request("/api/auth/handoff/logout", {headers: {
    ...trustedHeaders(), forwarded: "host=evil.test;proto=http",
    "x-forwarded-host": "evil.test", "x-forwarded-port": "3004", "x-forwarded-proto": "http"
  }});
  assert.equal(result.status, 200);
  assert.equal(last.headers.forwarded, undefined);
  assert.equal(last.headers["x-forwarded-host"], "build.zoeskoul.com");
  assert.equal(last.headers["x-forwarded-proto"], "https");
  assert.equal(last.headers["x-forwarded-port"], "443");
});
