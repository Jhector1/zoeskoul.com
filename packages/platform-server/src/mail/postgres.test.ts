import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getPrismaClient } from "@zoeskoul/db";
import { captureSources, type MailAuthorization, type MailCommand } from "./contracts";
import { createMailOperations } from "./operations";
vi.mock("server-only", () => ({}));

const socket = process.env.ZOEMAIL_TEST_SOCKET;
const scope = { tenantId: "tenant-a", projectId: "build-a" };
const { tenantId } = scope;
const otherAudience = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const email = "same@example.org";
const capture = (requestKey: string, address = email, audienceId?: string) => ({
  version: 1, operation: "mail.contacts.capture", email: address, requestKey, purpose: "offers",
  ...(audienceId ? { audienceId } : {}),
} as const);
const audience = (name: string) => ({
  version: 1, operation: "mail.audiences.create", purpose: "offers", name, requestKey: name,
} as const);
const identity = { userId: "owner-a", authority: {
  epoch: "11111111-1111-4111-8111-111111111111", expiresAt: Date.now() + 120000,
} };
const optIn = (audienceId: string, evidenceRef: string, address = email) => ({
  ...scope, email: address, purpose: "offers", audienceId, evidenceRef,
});

describe.skipIf(!socket)("isolated mail database", () => {
  let db: ReturnType<typeof getPrismaClient>;
  beforeAll(async () => {
    expect(socket).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
    expect(process.env.DATABASE_URL).toBe("postgresql://mail_a@localhost:55439/zoe_fresh_mail_test?host=" + socket);
    db = getPrismaClient();
    expect(await db.$queryRaw`SELECT current_database()::text AS db, session_user::text AS login,
      inet_server_addr() IS NULL AS local`).toEqual([{ db: "zoe_fresh_mail_test", login: "mail_a", local: true }]);
  });
  afterAll(async () => { await db?.$disconnect(); });

  const run = (input: MailCommand, patch: Partial<MailAuthorization> = {}) =>
    createMailOperations(db, async (_, cmd) => ({
      ...scope, operation: cmd.operation, source: "manual", approvalRef: "approved-1",
      expiresAt: Date.now() + 20000, identity, limits: { audiences: 10n, subscribers: 1n, contacts: 100n },
      ...patch,
    }))(scope, input);

  async function createAudience(name: string) {
    const receipt = await run(audience(name));
    if (!("audienceId" in receipt)) throw Error("Missing audience receipt");
    return receipt.audienceId;
  }

  it("denies unrelated tenant reads, writes, project substitution, financial, identity and audit changes", async () => {
    expect(await db.mailContact.findMany()).toEqual([]);
    expect(await db.mailAudience.findMany()).toEqual([]);
    expect(await db.$queryRaw`SELECT public.mail_owner_epoch('tenant-a','build-b','owner-a')::text AS epoch`)
      .toEqual([{ epoch: null }]);
    expect(await db.$queryRaw`SELECT public.mail_owner_epoch('tenant-b','build-b','owner-b')::text AS epoch`)
      .toEqual([{ epoch: null }]);
    await expect(db.mailContact.create({ data: { tenantId: "tenant-b", email: "bad@example.org" } })).rejects.toThrow();
    expect(await db.$queryRaw`SELECT has_table_privilege('"PaymentAuthority"', 'UPDATE') AS payment,
      has_table_privilege('"User"', 'SELECT') AS identity, has_table_privilege('"CommerceOrder"', 'UPDATE') AS orders,
      has_table_privilege('"MailTenant"', 'UPDATE') AS binding, has_table_privilege('"MailEvent"', 'DELETE') AS audit,
      has_table_privilege('"MailConsent"', 'UPDATE') AS history`).toEqual([
      { payment: false, identity: false, orders: false, binding: false, audit: false, history: false },
    ]);
  });

  it("rejects revoked or expired Accounts authority and a different actor", async () => {
    for (const patch of [{ ...identity, userId: "owner-b" },
      { ...identity, authority: { ...identity.authority, epoch: "22222222-2222-4222-8222-222222222222" } },
      { ...identity, authority: { ...identity.authority, expiresAt: Date.now() - 5 } }]) {
      await expect(run(capture("stale"), { identity: patch })).rejects.toThrow("MAIL_DENIED");
    }
    expect(await db.mailEvent.count()).toBe(0);
  });

  it("canonicalizes all authorized sources without inferring a subscription", async () => {
    for (const source of captureSources) {
      const response = await run(capture("source", " Same@EXAMPLE.org "), { source });
      expect(Object.keys(response).sort()).toEqual(["eventId", "version"]);
    }
    expect(await db.mailContact.count()).toBe(1);
    expect(await db.mailConsent.count()).toBe(0);
    expect(await db.mailMembership.count()).toBe(0);
    expect(await db.mailEvent.count()).toBe(captureSources.length);
    expect(JSON.stringify(await db.mailEvent.findMany())).not.toContain(email);
  });

  it("serializes repeated requests, rejects changed payloads and rechecks authority on retry", async () => {
    const request = capture("concurrent");
    const receipts = await Promise.all(Array.from({ length: 5 }, () => run(request)));
    expect(new Set(receipts.map(r => r.eventId)).size).toBe(1);
    await expect(run(capture("concurrent", "other@example.org"))).rejects.toThrow("MAIL_REQUEST_CONFLICT");
    await expect(run(request, { identity: { ...identity, userId: "owner-b" } })).rejects.toThrow("MAIL_DENIED");
    expect(await db.mailEvent.count({ where: { requestKey: "concurrent" } })).toBe(1);
  });

  it("refuses evidence substitution and cross-tenant enrollment, rolling back contact and receipt", async () => {
    const request = capture("foreign", "new@example.org", otherAudience);
    const proof = optIn(otherAudience, "opt-1", request.email);
    for (const change of [{ purpose: "updates" }, { email }, { tenantId: "tenant-b" }, { projectId: "build-b" }]) {
      await expect(run(request, { verifiedOptIn: { ...proof, ...change } })).rejects.toThrow("MAIL_OPT_IN_REQUIRED");
    }
    await expect(run(request, { verifiedOptIn: proof })).rejects.toThrow("MAIL_AUDIENCE_DENIED");
    expect(await db.mailContact.count({ where: { email: request.email } })).toBe(0);
    expect(await db.mailEvent.count({ where: { requestKey: "foreign" } })).toBe(0);
  });

  it("counts subscribers once across audiences, retains consent and business links after withdrawal", async () => {
    const first = await createAudience("alpha");
    expect(await createAudience("alpha")).toBe(first);
    const second = await createAudience("beta");
    const verifiedLink = { ...scope, kind: "customer", reference: "buyer-1", email } as const;
    const enrollment = capture("enroll", email, first);
    const proof = { verifiedLink, verifiedOptIn: optIn(first, "proof-1") };
    await expect(run(enrollment, { ...proof, verifiedLink: { ...verifiedLink, tenantId: "tenant-b" } }))
      .rejects.toThrow("MAIL_DENIED");
    await run(enrollment, proof);
    await expect(run(capture("duplicate", email, first), proof)).rejects.toThrow("MAIL_EVIDENCE_REUSED");
    await run(capture("more", email, second), { verifiedOptIn: optIn(second, "proof-2") });
    expect(await db.mailMembership.count()).toBe(2);
    const next = "next@example.org";
    await expect(run(capture("over", next, second), { verifiedOptIn: optIn(second, "proof-3", next) }))
      .rejects.toThrow("MAIL_CAPACITY_REACHED");
    await expect(run(capture("link", next), { verifiedLink: { ...verifiedLink, email: next } }))
      .rejects.toThrow("MAIL_LINK_CONFLICT");
    expect(await db.mailContact.count({ where: { email: next } })).toBe(0);
    const withdrawal = { version: 1, operation: "mail.subscriptions.unsubscribe", email,
      requestKey: "stop", purpose: "marketing" } as const;
    await run(withdrawal, { limits: null });
    await run(withdrawal, { limits: null });
    await run(enrollment, proof);
    await expect(run(capture("again", email, first), { verifiedOptIn: optIn(first, "fresh") }))
      .rejects.toThrow("MAIL_SUPPRESSED");
    expect(await db.mailMembership.count()).toBe(0);
    expect(await db.mailConsent.count()).toBe(3);
    expect(await db.mailSuppression.findMany({ select: { channel: true } })).toEqual([{ channel: "marketing" }]);
    expect(await db.mailContactLink.count({ where: { tenantId, reference: "buyer-1" } })).toBe(1);
  });

  it("serializes withdrawal with enrollment and never leaves a blocked membership", async () => {
    const address = "race@example.org";
    const list = await createAudience("race");
    const [enrollment, withdrawal] = await Promise.allSettled([
      run(capture("race-grant", address, list), { verifiedOptIn: optIn(list, "race-proof", address) }),
      run({ version: 1, operation: "mail.subscriptions.unsubscribe", email: address,
        requestKey: "race-withdraw", purpose: "marketing" }, { limits: null }),
    ]);
    expect(withdrawal.status).toBe("fulfilled");
    if (enrollment.status === "rejected") expect(enrollment.reason.message).toBe("MAIL_SUPPRESSED");
    expect(await db.mailMembership.count({ where: { audienceId: list } })).toBe(0);
    expect(await db.mailSuppression.count({ where: { contact: { email: address }, channel: "marketing" } })).toBe(1);
  });

  it("allows transactional suppression without altering marketing consent", async () => {
    const address = "blocked@example.org";
    await run({ version: 1, operation: "mail.suppressions.blockTransactional",
      purpose: "transactional", email: address, requestKey: "bounce" }, { limits: null });
    const row = await db.mailContact.findFirstOrThrow({ where: { email: address }, include: { blocks: true, consents: true } });
    expect(row.blocks.map(b => b.channel)).toEqual(["transactional"]);
    expect(row.consents).toEqual([]);
  });

  it("rejects unknown, negative or unbounded contact allowances without creating a receipt", async () => {
    for (const limits of [{}, { contacts: -1n }, { contacts: 2n ** 64n }]) {
      await expect(run(capture("missing-policy", "deny@example.org"), { limits })).rejects.toThrow("MAIL_POLICY_UNAVAILABLE");
    }
    expect(await db.mailEvent.count({ where: { requestKey: "missing-policy" } })).toBe(0);
  });

  it("admits only one new contact against the last unit of capacity", async () => {
    const count = await db.mailContact.count();
    const limits = { contacts: BigInt(count + 1) };
    const results = await Promise.allSettled(["one", "two"].map(k => run(capture(k, k + "@example.org"), { limits })));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")?.reason.message).toBe("MAIL_CAPACITY_REACHED");
    expect(await db.mailContact.count()).toBe(count + 1);
  });

  it("uses canonical member grants without injected decisions",async()=>{
    const {businessContext,allowance,permit}=await import("./policy");
    const ctx=await db.$transaction(tx=>businessContext(tx,tenantId,identity));
    expect(allowance(ctx,"mailboxes")).toBe(3);
    expect(allowance(ctx,"marketingSends")).toBe(40);
    expect(()=>allowance(ctx,"automations")).toThrow();
    expect(()=>allowance({...ctx,limits:{...ctx.limits,marketingSends:undefined}},"marketingSends")).toThrow();
    expect(()=>permit(ctx,"mail.read","any")).toThrow();
    await expect(db.$transaction(tx=>businessContext(tx,"tenant-b",identity))).rejects.toThrow();
    await expect(db.$transaction(tx=>businessContext(tx,tenantId,{...identity,userId:"owner-b"}))).rejects.toThrow();
    await createMailOperations(db,identity)(scope,capture("central","member@example.org"));
  });
});
