import type { NextConfig } from "next";
import { ZOEBUILD_PROJECT_LIMITS } from "../../packages/build-contracts/src/zoebuildResourcePolicy";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Proxy matches every route, including source saves carrying base64 assets.
  // Next truncates cloned bodies above its default 10 MB before the API reader.
  // Keep the framework transport boundary aligned with the canonical body cap.
  experimental: {
    proxyClientMaxBodySize: ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes,
  },
  // Preserve the actual internal request origin behind TLS ingress.
  // Prevent loopback normalization from externalizing native rewrites.
  skipProxyUrlNormalize: true,
  // Keep production verification output independent of the running dev server.
  ...(process.env.ZOEBUILD_BUILD_CHECK === "1" ? { distDir: ".next/acceptance-build" } : {}),
  serverExternalPackages: ["typescript","pdfkit"],
};

export default nextConfig;
