import type { AccountsIdentity } from "../auth/accountsExchangeProtocol";

export const captureSources = [
  "newsletter", "contact_form", "generated_app", "checkout", "store_registration",
  "customer_account", "csv", "manual", "ai", "integration",
] as const;
export type Source = typeof captureSources[number];

// No send, mailbox read, arbitrary SQL or entitlement-management capability.
export const mailOperations = {
  "mail.contacts.capture": captureSources,
  "mail.audiences.create": ["manual", "ai"],
  "mail.subscriptions.unsubscribe": ["manual", "integration"],
  "mail.suppressions.blockTransactional": ["manual", "integration"],
} as const satisfies Record<string, readonly Source[]>;

export type MailScope = Readonly<{ tenantId: string; projectId: string }>;
type Common = Readonly<{ version: 1; requestKey: string }>;
export type MailCommand = Common & (
  | { operation: "mail.contacts.capture"; email: string; purpose: string; audienceId?: string }
  | { operation: "mail.audiences.create"; name: string; purpose: string }
  | { operation: "mail.subscriptions.unsubscribe"; email: string; purpose: "marketing" }
  | { operation: "mail.suppressions.blockTransactional"; email: string; purpose: "transactional" }
);

export type MailResource =
  | "contacts" | "subscribers" | "audiences" | "mailboxes" | "syncMessages"
  | "historyMessages" | "attachmentBytes" | "storageBytes" | "businessSends"
  | "transactionalSends" | "marketingSends" | "campaignConcurrency"
  | "aiCredits" | "automations" | "providerConnections";
export type MailLimits = Readonly<Partial<Record<MailResource, bigint>>>;

// Trusted server output only. Authorization must be resolved for the exact
// validated command. Never deserialize this type from an HTTP body or AI tool.
export type MailAuthorization = MailScope & Readonly<{
  identity: Pick<AccountsIdentity, "userId" | "authority">;
  source: Source;
  operation: MailCommand["operation"];
  approvalRef: string;
  expiresAt: number;
  limits: MailLimits | null;
  verifiedLink?: MailScope & { kind: "account" | "customer" | "external"; reference: string; email: string };
  verifiedOptIn?: MailScope & {
    email: string; purpose: string; audienceId: string; evidenceRef: string;
  };
}>;
export type AuthorizeMail = (scope: MailScope, command: Readonly<MailCommand>) => Promise<MailAuthorization | null>;

export function requireMail(condition: unknown, code = "MAIL_DENIED"): asserts condition {
  if (!condition) throw new Error(code);
}

export function identifier(value: unknown): string {
  requireMail(typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,127}$/.test(value), "MAIL_INVALID_ID");
  return value;
}

// Deliberately support ASCII dot-atoms only. Do not fold plus tags or dots.
export function contactEmail(value: unknown): string {
  requireMail(typeof value === "string" && value.length <= 254 && /^[ -~]+$/.test(value), "MAIL_INVALID_EMAIL");
  const email = value.trim().toLowerCase();
  const [local, domain, extra] = email.split("@");
  requireMail(local && local.length <= 64 && domain && extra === undefined &&
    local.split(".").every(part => /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+$/.test(part)) &&
    domain.includes(".") && /[a-z]/.test(domain.split(".").at(-1)!) &&
    domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    "MAIL_INVALID_EMAIL");
  return email;
}

export function parseMailCommand(value: unknown): MailCommand {
  requireMail(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype, "MAIL_INVALID");
  const input = value as Record<string, unknown>;
  const { operation, version, purpose } = input;
  requireMail(version === 1 && typeof operation === "string" && Object.hasOwn(mailOperations, operation), "MAIL_INVALID");
  const base = { version, requestKey: identifier(input.requestKey) } as const;
  const fields = (...names: string[]) => requireMail(Object.keys(input).every(key =>
    ["operation", "version", "purpose", "requestKey", ...names].includes(key)), "MAIL_INVALID");
  requireMail(typeof purpose === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(purpose), "MAIL_INVALID_PURPOSE");
  if (operation === "mail.audiences.create") {
    fields("name");
    const name = input.name;
    requireMail(typeof name === "string" && name.trim() && name.length <= 100 && !/[<>\p{Cc}]/u.test(name), "MAIL_INVALID_NAME");
    return { ...base, operation, purpose, name: name.trim() };
  }
  const email = contactEmail(input.email);
  if (operation === "mail.contacts.capture") {
    fields("email", "audienceId");
    if (!Object.hasOwn(input, "audienceId")) return { ...base, operation, purpose, email };
    const audienceId = input.audienceId;
    requireMail(typeof audienceId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(audienceId), "MAIL_INVALID_AUDIENCE");
    return { ...base, operation, purpose, email, audienceId };
  }
  fields("email");
  if (operation === "mail.subscriptions.unsubscribe" && purpose === "marketing")
    return { ...base, operation, email, purpose };
  if (operation === "mail.suppressions.blockTransactional" && purpose === "transactional")
    return { ...base, operation, email, purpose };
  throw new Error("MAIL_INVALID_PURPOSE");
}
