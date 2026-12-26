import "server-only";

import {
  escapeEmailHtml,
  resolveTransactionalEmailSender,
  sendTransactionalEmail,
  type TransactionalEmailResult,
} from "./transactionalEmail";
import { resolveEmailSenderSettings } from "./senderConfig";
import { signupProducts, signupWelcomeUrl, type SignupProduct } from "@zoeskoul/app-config/signup-product";

export type WelcomeEmailArgs = {
  to: string;
  name?: string | null;
  product?: SignupProduct;
  locale?: string;
  signal?: AbortSignal;
};

function firstName(name?: string | null) {
  const normalized = name?.trim().replace(/\s+/g, " ");
  if (!normalized) return null;
  return normalized.split(" ")[0]?.slice(0, 60) || null;
}

export async function sendWelcomeEmail(args: WelcomeEmailArgs): Promise<TransactionalEmailResult> {
  const product = args.product ?? "zoeskoul";
  const brand = signupProducts[product];
  const startUrl = signupWelcomeUrl(product, args.locale ?? "en");
  // Never advertise a guessed origin, especially from preview deployments.
  if (!startUrl) return { delivered: false, provider: "manual", reason: "not_configured" };
  const senderSettings = resolveEmailSenderSettings("welcome", process.env);
  const sender = resolveTransactionalEmailSender(product === "zoeskoul" ? senderSettings : { ...senderSettings, name: brand.name, defaultName: brand.name });
  const recipientName = firstName(args.name);
  const heading = `Welcome to ${brand.name}${recipientName ? `, ${recipientName}` : ""}!`;
  const intro = "Your account is ready.";
  const footer = `This email was sent because you created a ${brand.name} account.`;
  const textContent = [heading, "", intro, brand.description, "", `${brand.action}: ${startUrl}`, "", "We are glad you are here.", "Need help? Contact support@zoeskoul.com.", "", footer].join("\n");
  const escape = escapeEmailHtml;
  // One email-client-safe template for all products. No tracking pixel or external image.
  const htmlContent = `
    <!doctype html>
    <html lang="en"><body style="margin:0;padding:0;background:#f3f6f4;font-family:Arial,Helvetica,sans-serif;color:#17231d;line-height:1.6">
      <div style="display:none;max-height:0;overflow:hidden;opacity:0">Your account is ready. ${escape(brand.action)} with ${escape(brand.name)}.</div>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f6f4"><tr><td align="center" style="padding:32px 12px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #dbe6df;border-radius:18px;overflow:hidden">
          <tr><td style="background:#14543b;color:#ffffff;padding:26px 30px">
            <p style="margin:0;font-size:12px;letter-spacing:2px;font-weight:bold">${escape(brand.name.toUpperCase())}</p>
            <p style="margin:8px 0 0;font-size:16px;color:#d7efe2">${escape(brand.tagline)}</p>
          </td></tr>
          <tr><td style="padding:32px 30px 16px">
            <h1 style="margin:0 0 16px;font-size:28px;line-height:1.25;color:#17231d">${escape(heading)}</h1>
            <p style="margin:0 0 12px;font-size:16px">${escape(intro)} ${escape(brand.description)}</p>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:22px 0;background:#eef6f1;border:1px solid #dbe6df;border-radius:12px"><tr><td style="padding:18px">
              <p style="margin:0 0 8px;font-weight:bold;color:#14543b">Make yourself at home</p>
              <p style="margin:0;font-size:14px;color:#33473b">${escape(brand.detail)}</p>
            </td></tr></table>
            <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#14543b" style="border-radius:9px"><a href="${escape(startUrl)}" style="display:inline-block;padding:13px 24px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold">${escape(brand.action)}</a></td></tr></table>
            <p style="margin:24px 0 0;font-size:15px">We are glad you are here.<br/>The ${escape(brand.name)} team</p>
          </td></tr>
          <tr><td style="padding:20px 30px 26px;border-top:1px solid #e5ebe7;font-size:13px;color:#52645a">
            <p style="margin:0 0 8px">Need help? <a href="mailto:support@zoeskoul.com" style="color:#14543b">support@zoeskoul.com</a></p>
            <p style="margin:0;font-size:12px">${escape(footer)}</p>
          </td></tr>
        </table>
      </td></tr></table>
    </body></html>
  `;
  return sendTransactionalEmail({ to: args.to, sender, subject: heading, textContent, htmlContent, ...(args.signal ? { signal: args.signal } : {}) });
}
