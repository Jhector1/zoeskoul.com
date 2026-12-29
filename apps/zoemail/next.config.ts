import type { NextConfig } from "next";
const config: NextConfig = {
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer","mjml"],
  devIndicators: false,
  logging: { incomingRequests: false },
  async headers() {
    // srcdoc inherits this ceiling. Incoming messages also retain their stricter data-only policy.
    const images=(process.env.ZOEMAIL_IMAGE_HOSTS??"").split(",").filter(host=>/^[a-z0-9.-]+$/.test(host)).map(host=>"https://"+host).join(" ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; object-src 'none'; img-src 'self' data: "+images+"; base-uri 'none'",
          },
        ],
      },
    ];
  },
};
export default config;
