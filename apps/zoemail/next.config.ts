import type { NextConfig } from "next";
const config: NextConfig = {
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer","mjml"],
  devIndicators: false,
  logging: { incomingRequests: false },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; img-src 'self' data:; base-uri 'none'",
          },
        ],
      },
    ];
  },
};
export default config;
