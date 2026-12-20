import http from "node:http";
import { createSignerHandler, readCloudflarePreviewConfig } from "./signer-core.mjs";
import {createIngressAdmissionGate} from "./admission-gate.mjs";

// Read the protected mount before listening. Partial or legacy credential
// configuration fails closed, with no secret values in the exception.
const cloudflarePreview=readCloudflarePreviewConfig();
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
