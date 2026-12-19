import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { isMaintenanceDocument, sendMaintenanceDocument } from "./maintenance-page.mjs";
import { isIP } from "node:net";
import {EDGE_AUTH,EDGE_HOST,EDGE_IP,METHODS,allowedTarget,previewHostIdentity,strippedPreviewHeader,validatePreviewEdgeConfig} from "./preview-edge-contract.mjs";

const SIGNED_FIELDS = [
  "x-zoebuild-buyer-ip",
  "x-zoebuild-buyer-ip-timestamp",
  "x-zoebuild-buyer-ip-signature",
];
const EDGE_FIELDS = ["x-zoebuild-edge-auth", "x-zoebuild-edge-ip"];
const HOP_FIELDS = new Set([
  "connection", "proxy-connection", "keep-alive", "upgrade", "te", "trailer",
  "transfer-encoding", "proxy-authenticate", "proxy-authorization", "host",
  ...SIGNED_FIELDS, ...EDGE_FIELDS, EDGE_AUTH, EDGE_HOST, EDGE_IP,
  "x-forwarded-for", "x-real-ip", "cf-connecting-ip",
  "x-forwarded-host", "x-forwarded-proto", "x-zoebuild-original-target",
  "x-zoebuild-admin-monitor-secret",
]);


// Keep ordinary ingress bounded while allowing known
// long-running build operations their execution budget.
export function upstreamIdleTimeoutMs(method, pathname) {
  if (method === "POST" &&
      /^\/api\/build\/projects\/[A-Za-z0-9_-]{1,128}\/(?:preview\/development\/start|media\/generate|media\/video)$/.test(pathname)) {
    return 300_000;
  }
  return 30_000;
}

function equalSecret(supplied, expected) {
  if (typeof supplied !== "string") return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function soleHeader(req, name) {
  const values = req.headersDistinct?.[name];
  if (!Array.isArray(values) || values.length !== 1) return null;
  return values[0];
}

export function createSignerHandler({ edgeSecret, privateEdgeSecret, cloudflarePreview, signingKey, upstreamHost, upstreamPort = 3004, now = Date.now, admission = null }) {
  if (typeof edgeSecret !== "string" || Buffer.byteLength(edgeSecret, "utf8") < 32) {
    throw new Error("Ingress edge authentication secret missing or too short");
  }
  if (typeof signingKey !== "string" || Buffer.byteLength(signingKey, "utf8") < 32) {
    throw new Error("Buyer IP signing key missing or too short");
  }
  if (equalSecret(edgeSecret, signingKey)) {
    throw new Error("Ingress edge and buyer IP signing secrets must differ");
  }
  if (privateEdgeSecret !== undefined && privateEdgeSecret !== "" &&
      (typeof privateEdgeSecret !== "string" || Buffer.byteLength(privateEdgeSecret, "utf8") < 32 ||
       equalSecret(privateEdgeSecret, edgeSecret) || equalSecret(privateEdgeSecret, signingKey))) {
    throw new Error("Private ingress edge authentication secret is invalid or reused");
  }
  const shared = cloudflarePreview === undefined ? null : validatePreviewEdgeConfig(cloudflarePreview);
  if(shared && [edgeSecret,privateEdgeSecret,signingKey].some(s=>typeof s==="string"&&equalSecret(shared.secret,s)))
    throw new Error("Cloudflare preview transport secret must be distinct");
  const edgeSecrets = [edgeSecret, ...(privateEdgeSecret ? [privateEdgeSecret] : [])];
  if (typeof upstreamHost !== "string" || !/^[a-z0-9][a-z0-9.-]*$/i.test(upstreamHost)) {
    throw new Error("Invalid fixed upstream hostname");
  }
  if (!Number.isInteger(upstreamPort) || upstreamPort < 1 || upstreamPort > 65535) {
    throw new Error("Invalid upstream port");
  }

  return (req, res) => {
    const reject = (code, message) => {
      res.writeHead(code, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", connection: "close" });
      res.end(message);
    };
    if(req.url==="/_zoebuild_internal/admission"||req.url==="/_zoebuild_internal/admission-diagnostics"){
      if(req.method!=="GET"||req.socket.remoteAddress!=="127.0.0.1"||!admission){reject(404,"Not found");return;}
      res.writeHead(200,{"content-type":"application/json","cache-control":"no-store"});
      const diagnostic=req.url.endsWith("-diagnostics");
      if(diagnostic&&typeof admission.diagnostics!=="function"){res.end(JSON.stringify({schema:0}));return;}
      res.end(JSON.stringify(diagnostic?admission.diagnostics():admission.snapshot()));return;
    }
    const incomingHost=soleHeader(req,"host");
    const hasCloudflareHeaders=[EDGE_AUTH,EDGE_HOST,EDGE_IP].some(name=>req.headersDistinct?.[name]!==undefined);
    const viaCloudflare=!!shared && incomingHost===shared.originHost;
    // The Tunnel endpoint accepts only its dedicated credential and a canonical
    // preview host. It cannot become an editor or private-authority ingress.
    if(hasCloudflareHeaders&&!viaCloudflare){reject(403,"Forbidden");return;}
    let previewHost=null;
    if(viaCloudflare){
      const host=soleHeader(req,EDGE_HOST), identity=previewHostIdentity(host,shared.domain);
      if(!equalSecret(soleHeader(req,EDGE_AUTH),shared.secret)||!identity||
         createHash("sha256").update(identity.id).digest("hex").slice(0,10)!==identity.checksum||
         !METHODS.has(req.method)||!allowedTarget(req.url)||req.headers.upgrade){reject(403,"Forbidden");return;}
      previewHost=host;
    }
    if (!viaCloudflare && req.method === "GET" && req.url === "/_zoebuild_internal/health") {
      // This path must be blocked from the public Caddy route.
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const edgeAuth = soleHeader(req, "x-zoebuild-edge-auth");
    const edgeIp = soleHeader(req, viaCloudflare ? EDGE_IP : "x-zoebuild-edge-ip");
    if ((!viaCloudflare && !edgeSecrets.some(secret => equalSecret(edgeAuth, secret))) || !edgeIp || edgeIp !== edgeIp.trim() || !isIP(edgeIp)) {
      reject(403, "Forbidden");
      return;
    }
    const path = req.url;
    if (!path || !path.startsWith("/") || path.startsWith("//") || /[\r\n\\]/.test(path)) {
      reject(400, "Invalid request target");
      return;
    }
    let pathname;
    try {
      pathname = new URL(path, "http://internal.invalid").pathname;
    } catch {
      reject(400, "Invalid request target");
      return;
    }
    if (!pathname.startsWith("/") || !req.method || !/^[A-Z]+$/.test(req.method)) {
      reject(400, "Invalid request target");
      return;
    }
    if (pathname === "/api/internal/admin/feature-flags" || pathname.startsWith("/api/internal/admin/feature-flags/")) {
      reject(404, "Not found");
      return;
    }
    const timestamp = String(Math.floor(now() / 1000));
    const payload = `v1\n${req.method}\n${pathname}\n${timestamp}\n${edgeIp}`;
    const signature = createHmac("sha256", signingKey).update(payload, "utf8").digest("hex");
    const connectionTokens = new Set(String(req.headers.connection || "").toLowerCase().split(",").map(v => v.trim()).filter(Boolean));
    const forwarded = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_FIELDS.has(name) && !connectionTokens.has(name) && (!viaCloudflare || !strippedPreviewHeader(name,connectionTokens) || name === "content-length") && value !== undefined) forwarded[name] = value;
    }
    // Caddy must overwrite these headers before the signer sees them. We additionally
    // discard all untrusted ingress/client variants instead of letting them reach Next.
    forwarded["x-zoebuild-buyer-ip"] = edgeIp;
    forwarded["x-zoebuild-buyer-ip-timestamp"] = timestamp;
    forwarded["x-zoebuild-buyer-ip-signature"] = signature;
    forwarded["x-forwarded-for"] = edgeIp;
    forwarded["x-real-ip"] = edgeIp;
    forwarded["x-forwarded-proto"] = "https";
    // The incoming Host is not used for upstream selection, but preserve it for Next origins.
    const host = previewHost ?? incomingHost;
    if (!host || host.includes("/") || /[\r\n]/.test(host)) {
      reject(400, "Invalid host");
      return;
    }
    forwarded.host = host;
    forwarded["x-forwarded-host"] = host;
    forwarded["x-zoebuild-original-target"] = path;

    const scope=viaCloudflare?"preview":
      pathname.startsWith("/api/billing/")?"billing":
      pathname.startsWith("/api/auth/")?"auth":
      pathname.startsWith("/api/build/")?"build":
      pathname.startsWith("/_next/static/")?"static":"other";
    const finish=admission?.begin(scope);
    if(admission&&!finish){
      // Never replace API, asset, preview transport or mutation responses with HTML.
      if(!viaCloudflare && equalSecret(edgeAuth,edgeSecret) && isMaintenanceDocument(req,pathname)){
        sendMaintenanceDocument(res);return;
      }
      res.setHeader("retry-after","10");reject(503,"Temporarily unavailable for maintenance");return;
    }
    // A fresh TCP connection refused before connect cannot have dispatched HTTP.
    // Once a connection exists, retain uncertainty on every ambiguous outcome.
    let freshConnectingSocket=false,connected=false,timedOut=false,uploadAborted=false;
    let clientGone=res.destroyed, incomingResponse=null;
    // Install the downstream close handler before dispatch. Even when the
    // browser goes away before headers, consume the eventual upstream response.
    // Never confuse a client disconnect with an upstream completion.
    res.once("close",()=>{
      if(!res.writableFinished){
        clientGone=true;
        if(incomingResponse){incomingResponse.unpipe(res);incomingResponse.resume();}
      }
    });
    let upstream;
    try { upstream = http.request({
      hostname: upstreamHost,
      port: upstreamPort,
      method: req.method,
      path,
      headers: forwarded,
      timeout: upstreamIdleTimeoutMs(req.method, pathname),
      agent: false,
    }, upstreamResponse => {
      incomingResponse=upstreamResponse;
      const responseHeaders = { ...upstreamResponse.headers };
      for (const header of ["connection", "keep-alive", "transfer-encoding", "upgrade"]) delete responseHeaders[header];
      if(viaCloudflare){
        for(const name of Object.keys(responseHeaders))if(name.startsWith("x-zoebuild-cloudflare-")||name==="x-zoebuild-edge-auth"||name==="x-zoebuild-edge-ip")delete responseHeaders[name];
        responseHeaders["cache-control"]="private, no-store";
      }
      if(!res.destroyed)res.writeHead(upstreamResponse.statusCode ?? 502, responseHeaders);
      upstreamResponse.once("end",()=>finish?.(
        upstreamResponse.complete&&req.complete,
        upstreamResponse.complete&&req.complete?"upstream-complete":"request-incomplete"));
      upstreamResponse.once("aborted",()=>finish?.(false,timedOut?"upstream-timeout":"upstream-aborted"));
      upstreamResponse.once("error",()=>finish?.(false,timedOut?"upstream-timeout":"upstream-response-error"));
      upstreamResponse.once("close",()=>{if(!upstreamResponse.complete)finish?.(false,timedOut?"upstream-timeout":"upstream-response-close");});
      if(clientGone||res.destroyed)upstreamResponse.resume();else upstreamResponse.pipe(res);
    }); } catch {
      finish?.(false,"proxy-setup-error");
      if(!res.destroyed)reject(502,"Upstream unavailable");
      return;
    }
    upstream.on("socket", socket => {
      freshConnectingSocket=socket.connecting===true&&!upstream.reusedSocket;
      connected=!socket.connecting;
      socket.once("connect",()=>{connected=true;});
    });
    upstream.on("timeout", () => {timedOut=true;upstream.destroy(new Error("Upstream timeout"));});
    upstream.on("error", error => {
      // A refused fresh connect cannot have
      // dispatched HTTP. Never infer no-dispatch from a timeout, reset,
      // browser abort, or method name.
      const noTransport=freshConnectingSocket&&!connected&&!upstream.reusedSocket&&!upstream.res&&!timedOut&&!uploadAborted;
      const noDispatch=noTransport&&error.code==="ECONNREFUSED"&&error.syscall==="connect";
      finish?.(noDispatch,noDispatch?"not-dispatched":timedOut?"upstream-timeout":uploadAborted?"client-upload-aborted":"upstream-request-error");
      if(res.destroyed)return;
      if (!res.headersSent) reject(502, "Upstream unavailable");
      else res.destroy();
    });
    req.on("aborted", () => {
      // If the incoming request is complete, the upstream may still commit.
      // Let it settle; a partial upload remains an ambiguous outcome.
      if(!req.complete){uploadAborted=true;upstream.destroy();}
    });
    upstream.on("close",()=>{if(!upstream.res)finish?.(false,timedOut?"upstream-timeout":uploadAborted?"client-upload-aborted":"upstream-no-response");});
    req.pipe(upstream);
  };
}
