import path from "node:path";
export default {
  poweredByHeader: false,
  output: "standalone",
  outputFileTracingRoot: path.resolve("../.."),
  experimental: { cpus: 2 },
  webpack(config, { webpack }) {
    // Preserve each extracted handler's source alias even when both use @/lib/auth.
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(/^@\//, (resource) => {
        const owner = resource.context.match(/^(.*\/apps)\/payment\/canonical\/(web|zoebuild)(?:\/|$)/);
        if (owner) {
          resource.request = path.join(owner[1], owner[2], "src", resource.request.slice(2));
          return;
        }
        const root = resource.context.match(/^(.*\/apps\/(?:web|zoebuild)\/src)(?:\/|$)/);
        if (root) resource.request = path.join(root[1], resource.request.slice(2));
      }),
    );
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
        ],
      },
    ];
  },
};
