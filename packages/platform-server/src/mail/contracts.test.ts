import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@zoeskoul/db";
import { captureSources, contactEmail, parseMailCommand, type MailAuthorization } from "./contracts";
import { createMailOperations } from "./operations";
vi.mock("server-only", () => ({}));

const scope = { tenantId: "business", projectId: "project" };
const capture = { version: 1, operation: "mail.contacts.capture", purpose: "inquiry",
  email: "User+tag@EXAMPLE.org", requestKey: "submit-1" } as const;
const grant: MailAuthorization = { ...scope, source: "manual", operation: capture.operation,
  approvalRef: "auth-1", limits: { contacts: 5n }, expiresAt: Date.now() + 60000,
  identity: { userId: "owner", authority: { epoch: "11111111-1111-4111-8111-111111111111", expiresAt: Date.now() + 60000 } } };

describe("server-only operation boundary", () => {
  it("preserves dots and plus tags", () => {
    expect(contactEmail("  J.Smith+news@Example.org ")).toBe("j.smith+news@example.org");
  });
  it.each(["a@b", "x..y@a.org", ".x@a.org", "a@b..com", "a@b.org\r\nBcc:v@a.org", "а@a.org",
    "A <x@a.org>", "a@127.0.0.1", "a@-bad.org", "a@a.org,b@a.org", "a@@a.org"])("rejects %j", email => {
    expect(() => contactEmail(email)).toThrow("MAIL_INVALID_EMAIL");
  });
  it.each([{ tenantId: "other" }, { projectId: "other" }, { source: "manual" }, { consent: true },
    { authorization: grant }, { link: "customer" }, { recipient: "a@b.org" }, { sender: "a@b.org" },
    { operation: "mail.messages.send" }, { operation: "__proto__" }, { version: 2 }, { requestKey: "" },
    { audienceId: null }])("rejects unknown authority, routing or invalid fields %o", extra => {
    expect(() => parseMailCommand({ ...capture, ...extra })).toThrow();
  });
  it("fails closed before database access on missing, stale and mismatched decisions", async () => {
    const client = {} as PrismaClient;
    for (const decision of [null, { ...grant, tenantId: "elsewhere" }, { ...grant, projectId: "other" },
      { ...grant, expiresAt: 0 }, { ...grant, limits: null }, { ...grant, operation: "mail.audiences.create" as const }]) {
      await expect(createMailOperations(client, async () => decision)(scope, capture)).rejects.toThrow(/^MAIL_/);
    }
  });
  it.each(captureSources)("requires independently verified permission for %s", async source => {
    const execute = createMailOperations({} as PrismaClient, async () => ({ ...grant, source }));
    await expect(execute(scope, { ...capture, audienceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }))
      .rejects.toThrow("MAIL_OPT_IN_REQUIRED");
  });
  it("prevents generated apps from managing audiences or claiming owner-only operations", async () => {
    for (const operation of ["mail.audiences.create", "mail.subscriptions.unsubscribe"] as const) {
      const execute = createMailOperations({} as PrismaClient, async () => ({ ...grant, operation, source: "generated_app" }));
      const fields = operation === "mail.audiences.create" ? { name: "offers" } : { email: capture.email };
      await expect(execute(scope, { version: 1, requestKey: "forged", purpose: "marketing", operation, ...fields }))
        .rejects.toThrow("MAIL_DENIED");
    }
  });
  it("keeps production closed before authority resolution", async () => {
    const authorize = vi.fn(async () => grant);
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(createMailOperations({} as PrismaClient, authorize)(scope, capture)).rejects.toThrow("MAIL_DISABLED");
      expect(authorize).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });
});
