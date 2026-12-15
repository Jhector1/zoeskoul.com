import http from "node:http";
import { createSignerHandler } from "./signer-core.mjs";
import {createIngressAdmissionGate} from "./admission-gate.mjs";

// Never start a partially configured ingress. Secrets are only read from the
// server process environment and must not be included in logs or responses.
const cloudflareValues=[process.env.ZOEBUILD_CLOUDFLARE_PREVIEW_DOMAIN,process.env.ZOEBUILD_CLOUDFLARE_PREVIEW_ORIGIN_HOST,process.env.ZOEBUILD_CLOUDFLARE_PREVIEW_EDGE_SECRET];
const cloudflarePreview=cloudflareValues.some(v=>v!==undefined)?{domain:cloudflareValues[0],originHost:cloudflareValues[1],secret:cloudflareValues[2]}:undefined;
// Enroll only with the reviewed read-only host mount. Existing images keep
// their current behavior until the canonical deployer enrolls this gate.
const admissionMode=process.env.ZOEBUILD_INGRESS_ADMISSION_REQUIRED;
if(admissionMode!==undefined&&admissionMode!=="1")throw Error("INGRESS_ADMISSION_CONFIGURATION_INVALID");
const admission=admissionMode==="1"?createIngressAdmissionGate("/run/zoebuild-admission"):null;
if(admission?.snapshot().status==="unavailable")throw Error("INGRESS_ADMISSION_MOUNT_UNAVAILABLE");
const handler = createSignerHandler({
  admission,
  cloudflarePreview,
  edgeSecret: process.env.ZOEBUILD_EDGE_SHARED_SECRET,
  privateEdgeSecret: process.env.ZOEBUILD_PRIVATE_EDGE_SHARED_SECRET,
  signingKey: process.env.ZOEBUILD_BUYER_IP_SIGNING_KEY,
  upstreamHost: "zoebuild",
  upstreamPort: 3004,
});
const server = http.createServer(handler);
server.headersTimeout = 15_000;
server.requestTimeout = 60_000;
server.listen(8090, "0.0.0.0", () => {
  console.log("zoebuild_ingress_signer=READY port=8090 (internal only)");
});
