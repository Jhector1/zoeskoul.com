import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Preserve the actual internal request origin behind TLS ingress.
  // Prevent loopback normalization from externalizing native rewrites.
  skipProxyUrlNormalize: true,
  // Keep production verification output independent of the running dev server.
  ...(process.env.ZOEBUILD_BUILD_CHECK === "1" ? { distDir: ".next/acceptance-build" } : {}),
  serverExternalPackages: ["typescript","pdfkit"],
};

export default nextConfig;
