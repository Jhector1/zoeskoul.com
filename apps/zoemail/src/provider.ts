import {oauthProvider,reviewedProvider,selfService} from "./providerPolicy";
import { ImapFlow } from "imapflow";
import { createTransport, type SendMailOptions } from "nodemailer";
import { convert } from "html-to-text";
import { simpleParser } from "mailparser";
import { createHash } from "node:crypto";
import { connect } from "node:net";
import { endpoint, hostname } from "./network";
import {mailProviderEnabled,mailActionEnabled} from "./runtimePolicy";
import { open, type Account } from "./vault";
import { contactEmail } from "@zoeskoul/platform-server/mail/contracts";
import { MAIL_PAYLOAD_LIMITS } from "@zoeskoul/storage-core/mailIdentity";

export const MAX_SOURCE = MAIL_PAYLOAD_LIMITS.message;
export type Box = Account & { secret: string | null; provider: string; saveSent: boolean };
export function need(value: unknown, code = "INVALID_REQUEST"): asserts value {
  if (!value) throw Error(code);
}
export function digest(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}
export function displayError(e: unknown) {
  const x = e as { authenticationFailed?: boolean; code?: string; responseCode?: number; message?: string };
  if (x?.authenticationFailed || x?.code === "EAUTH" || x?.responseCode === 535)
    return "AUTHENTICATION_FAILED";
  if (
    x?.message &&
    /^(OAUTH_UNAVAILABLE|MAIL_(DENIED|SESSION_EXPIRED|CAPACITY_REACHED|POLICY_UNAVAILABLE|INVALID_EMAIL|DISABLED)|INVALID_REQUEST|STALE_MESSAGE|RATE_LIMIT|BUSY|HOST_DENIED|HOST_NOT_APPROVED|UNSAFE_ATTACHMENT|SCANNER_UNAVAILABLE|KEY_UNAVAILABLE|DISCONNECTED|DUPLICATE|READ_ONLY|TOO_LARGE|NOT_AVAILABLE|SEND_DISABLED)$/.test(
      x.message,
    )
  )
    return x.message;
  return "PROVIDER_UNAVAILABLE";
}

// Only operator-reviewed domain profiles are suggested. No credential-bearing autodiscovery.
export function profile(domain: string,provider?:unknown) {
  if(selfService()){
    if(provider!=="network-solutions" && provider!=="generic")return null;
    const catalog=JSON.parse(process.env.ZOEMAIL_PROVIDER_CATALOG??"[]");
    if(!Array.isArray(catalog) || catalog.length>128)return null;
    const matches=catalog.filter(p=>p?.provider===provider);
    if(matches.length!==1)return null;
    const p=matches[0];
    need(p.port===465 || p.port===587);
    return {imap:hostname(p.imap),smtp:hostname(p.smtp),port:p.port as number};
  }
  const entries = JSON.parse(process.env.ZOEMAIL_PROFILES ?? "{}");
  if (!Object.hasOwn(entries, domain)) return null;
  const p = entries[domain];
  need(p.port === 587 || p.port === 465);
  return { imap: hostname(p.imap), smtp: hostname(p.smtp), port: p.port as number };
}
function approved(box: Box) {
  if(selfService()){
    need(mailProviderEnabled(box.tenantId) && reviewedProvider(box),"HOST_NOT_APPROVED");
    return;
  }
  need(!oauthProvider(box.provider),"HOST_NOT_APPROVED");
  const hosts = profile(box.email.split("@")[1]);
  need(
    mailProviderEnabled(box.tenantId) &&
      process.env.ZOEMAIL_APPROVED_ACCOUNTS?.split(",").includes(box.email) &&
      hosts &&
      hosts.imap === box.imap &&
      hosts.smtp === box.smtp &&
      hosts.port === box.port,
    "HOST_NOT_APPROVED",
  );
}
function credentials(box:Box){
  const raw=open(box,box.secret);
  if(!oauthProvider(box.provider))return {user:box.email,pass:raw};
  const token=JSON.parse(raw);
  need(token.until>Date.now() && typeof token.access==="string","AUTHENTICATION_FAILED");
  return {user:box.email,accessToken:token.access as string,type:"OAuth2" as const};
}
export async function imap<T>(box: Box, run: (client: ImapFlow) => Promise<T>) {
  approved(box);
  const client = new ImapFlow({
    ...(await endpoint(box.imap, 993)),
    secure: true,
    auth: credentials(box),
    logger: false,
    logRaw: false,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 25000,
    disableAutoIdle: true,
    disableCompression: true,
    maxLiteralSize: MAX_SOURCE,
    maxResponseSize: MAX_SOURCE + 131072,
  });
  client.on("error", () => {});
  const stop = setTimeout(() => client.close(), 75000);
  try {
    await client.connect();
    return await run(client);
  } finally {
    clearTimeout(stop);
    client.close();
  }
}
async function smtp(box: Box) {
  approved(box);
  need(box.port === 465 || box.port === 587);
  return createTransport({
    ...(await endpoint(box.smtp, box.port)),
    secure: box.port === 465,
    requireTLS: true,
    forceAuth: true,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 25000,
    auth: credentials(box),
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
}
export async function verify(box: Box) {
  await imap(box, async (c) => {
    await c.mailboxOpen("INBOX", { readOnly: true });
  });
  const transport = await smtp(box);
  try {
    need(await transport.verify(), "AUTHENTICATION_FAILED");
  } finally {
    transport.close();
  }
}
export function clean(s: string | undefined, n = 512) {
  return (s ?? "").replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, n);
}
export async function parse(raw: Buffer) {
  need(raw.length <= MAX_SOURCE, "TOO_LARGE");
  const m = await simpleParser(raw, {
    skipHtmlToText: true,
    skipImageLinks: true,
    keepCidLinks: true,
    skipTextToHtml: true,
    skipTextLinks: true,
    maxHtmlLengthToParse: 512000,
    maxChildNodes: 60,
    maxHeadSize: 65536,
    ignoreEmbedded: true,
    checksumAlgo: "sha256",
  });
  const addresses = (x: typeof m.to) =>
    clean(
      [x]
        .flat()
        .flatMap((o) => o?.value.map((a) => a.address) ?? [])
        .filter(Boolean)
        .join(", "),
      1500,
    );
  const messageId = clean(m.messageId) || null;
  const refs = [m.references].flat().filter(Boolean);
  const files = m.attachments.map((a, i) => ({
    index: i,
    name: clean(a.filename, 120),
    size: a.size,
    type: a.contentType,
    hash: digest(a.content),
  }));
  // Keep the alternative separate from the searchable text.
  const text =
    m.text?.trim() ||
    (m.html
      ? convert(m.html, {
          wordwrap: false,
          limits: { maxInputLength: 256000, maxDepth: 40, maxChildNodes: 2000 },
          selectors: [
            { selector: "img", format: "skip" },
            { selector: "script", format: "skip" },
            { selector: "style", format: "skip" },
          ],
        })
      : "");
  const body = text.replace(/\0/g, "").slice(0, 256000);
  return {
    fields: {
      subject: clean(m.subject),
      sender: addresses(m.from),
      replyTo: addresses(m.replyTo),
      recipients: addresses(m.to),
      cc: addresses(m.cc),
      body,
      attachments: files,
      messageId,
      thread: clean(refs[0] || m.inReplyTo || messageId || digest(raw)),
      bytes: raw.length,
      date: m.date && Number.isFinite(m.date.getTime()) ? m.date : new Date(),
    },
    html: typeof m.html === "string" ? m.html.slice(0, 256000) : "",
    files: m.attachments,
  };
}
export function attachment(name: string, content: Buffer, limit: number) {
  need(
    typeof name === "string" &&
      /^[a-z0-9][a-z0-9_ -]{0,95}\.(?:txt|png|jpg|jpeg|pdf)$/i.test(name) &&
      content.length &&
      content.length <= Math.min(limit, MAX_SOURCE),
    "UNSAFE_ATTACHMENT",
  );
  const ext = name.split(".").pop()!.toLowerCase();
  const valid =
    ext === "txt"
      ? !content.includes(0) && !content.toString().includes("\ufffd")
      : ext === "pdf"
        ? content.subarray(0, 5).toString() === "%PDF-"
        : ext === "png"
          ? content.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
          : content.subarray(0, 3).toString("hex") === "ffd8ff";
  need(valid, "UNSAFE_ATTACHMENT");
  return { filename: name, content };
}
// ClamAV INSTREAM over a private Unix socket. No file is released on timeout or scan failure.
export const scan = bounded(3, performScan);
async function performScan(content: Buffer) {
  const path = process.env.ZOEMAIL_CLAMD_SOCKET;
  need(path?.startsWith("/"), "SCANNER_UNAVAILABLE");
  await new Promise<void>((resolve, reject) => {
    const socket = connect(path!, () => {
      socket.write("zINSTREAM\0");
      for (let i = 0; i < content.length; i += 32768) {
        const chunk = content.subarray(i, i + 32768),
          size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
    let result = "";
    const fail = () => {
      socket.destroy();
      reject(Error("SCANNER_UNAVAILABLE"));
    };
    const deadline = setTimeout(fail, 8000);
    socket
      .once("close", () => clearTimeout(deadline))
      .on("error", fail)
      .on("end", fail)
      .on("data", (data) => {
        result += data.toString();
        if (result.length > 1024) return fail();
        if (result.includes("\0")) {
          socket.destroy();
          if (result === "stream: OK\0") resolve();
          else if (/^stream: .+ FOUND\0$/.test(result)) reject(Error("UNSAFE_ATTACHMENT"));
          else fail();
        }
      });
  });
}
export function recipients(text: unknown) {
  need(typeof text === "string" && text.length <= 1500);
  return text ? text.split(",").map(contactEmail) : [];
}
export async function prepare(box: Box, mail: SendMailOptions, to: string[]) {
  need(mailActionEnabled("send") && mailProviderEnabled(box.tenantId), "SEND_DISABLED");
  const allowed = (process.env.ZOEMAIL_APPROVED_RECIPIENTS ?? "").split(",");
  // The sender is the authenticated mailbox. The caller must still commit
  // suppression, allowance and submission records before invoking submit().
  const admitted=selfService() && process.env.NODE_ENV==="production" &&
    process.env.ZOEMAIL_CORRESPONDENCE_POLICY==="metered" && process.env.ZOEMAIL_STORAGE_MODE==="remote" &&
    process.env.ZOEMAIL_R2_ARCHIVE==="1" && !process.env.ZOEMAIL_APPROVED_RECIPIENTS && reviewedProvider(box);
  need(to.length > 0 && to.length <= 10 && (admitted || to.every((a) => allowed.includes(a))), "SEND_DISABLED");
  const { message } = await createTransport({
    streamTransport: true,
    buffer: true,
    disableFileAccess: true,
    disableUrlAccess: true,
  }).sendMail({ ...mail, bcc: undefined, from: box.email });
  const raw = Buffer.from(message as Buffer);
  need(raw.length <= MAX_SOURCE, "TOO_LARGE");
  const transport = await smtp(box);
  return {
    raw,
    async submit() {
      try {
        const info = await transport.sendMail({ envelope: { from: box.email, to }, raw });
        return info.rejected.length ? "partial" : "accepted";
      } finally {
        transport.close();
      }
    },
  };
}

export async function draftSource(
  email: string,
  fields: { recipients: string; cc: string; subject: string; body: string },
  messageId: string,
) {
  const { message } = await createTransport({
    streamTransport: true,
    buffer: true,
    disableFileAccess: true,
    disableUrlAccess: true,
  }).sendMail({
    from: email,
    to: recipients(fields.recipients),
    cc: recipients(fields.cc),
    subject: fields.subject,
    text: fields.body,
    messageId,
  });
  return Buffer.from(message as Buffer);
}

// Per-process protection for independent local workloads. This is not account
// admission. Durable ownership, quotas and consent remain database checks.
export function bounded<A extends unknown[], T>(max: number, task: (...args: A) => Promise<T>) {
  let active = 0;
  return async (...args: A) => {
    need(active < max, "BUSY");
    active++;
    try {
      return await task(...args);
    } finally {
      active--;
    }
  };
}
