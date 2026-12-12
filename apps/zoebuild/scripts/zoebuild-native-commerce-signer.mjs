import http from "node:http";
import { createSignerHandler } from "./signer-core.mjs";
import { permittedTLSHost, createTLSAskServer } from "./zoebuild-native-tls-ask.mjs";
export function createDevCommerceHandler(options) {
  const signer = createSignerHandler(options);
  return (req,res) => {
    const host = req.headersDistinct?.host;
    if (req.socket.remoteAddress !== "127.0.0.1" ||
        req.method !== "POST" || req.url !== "/.well-known/zoebuild/commerce" ||
        !Array.isArray(host) || host.length !== 1 || host[0] === "zoebuild-editor.localhost" ||
        !permittedTLSHost(host[0]) || req.headersDistinct?.["x-zoebuild-edge-ip"]?.length !== 1 ||
        req.headersDistinct["x-zoebuild-edge-ip"][0] !== req.socket.remoteAddress) {
      res.writeHead(403,{"cache-control":"no-store",connection:"close"});res.end();return;
    }
    signer(req,res);
  };
}
if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const server=http.createServer(createDevCommerceHandler({edgeSecret:process.env.ZOEBUILD_EDGE_SHARED_SECRET,signingKey:process.env.ZOEBUILD_BUYER_IP_SIGNING_KEY,upstreamHost:"127.0.0.1",upstreamPort:33004}));
  server.headersTimeout=15000;server.requestTimeout=30000;
  server.on("error",()=>{console.error("DEV_COMMERCE_SIGNER_BIND_FAILED");process.exit(1)});
  const ask = createTLSAskServer();
  ask.headersTimeout=5000; ask.requestTimeout=5000;
  ask.on("error",()=>{console.error("DEV_TLS_ASK_BIND_FAILED");process.exit(1)});
  ask.listen(19123,"127.0.0.1",()=>console.log("DEV_TLS_ASK_READY=YES"));
  server.listen(18090,"127.0.0.1",()=>console.log("DEV_COMMERCE_SIGNER_READY=YES"));
}
