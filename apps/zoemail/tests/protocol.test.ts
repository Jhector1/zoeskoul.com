import { campaign, schedule, withdraw, reconcile, type Campaign } from "../src/campaign";
import { proof, webhook } from "../src/engines";
import { marketing } from "../src/marketing";
import { verifySender } from "../src/senders";
import { digest } from "../src/provider";
import { submit } from "../src/applications";
import { deliver, type Outgoing } from "../src/delivery";
import { studio, type Saved } from "../src/studio";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, describe, it, vi } from "vitest";
import { fixture } from "./fixture";
import { imap, verify, prepare } from "../src/provider";
import { seal } from "../src/vault";
import { execute, snapshot } from "../src/commands";
import { db, withBox } from "../src/store";
import { sync, waitForChange } from "../src/sync";

const dir = process.env.ZOEMAIL_TEST_SOCKET;
let server: Awaited<ReturnType<typeof fixture>>;
vi.mock("../src/network", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/network")>();
  return {
    ...actual,
    endpoint: async (name: string, port: number) => ({
      host: "127.0.0.1",
      servername: name,
      port: port === 993 ? server.imap : port === 587 ? server.start : server.smtp,
      tls: { servername: name, rejectUnauthorized: true, minVersion: "TLSv1.2" },
    }),
  };
});
const address = "inbox@example.org",
  host = "mail.example.org";
const actor = {
  tenantId: "tenant-a",
  identity: {
    userId: "owner-a",
    authority: {
      epoch: "11111111-1111-4111-8111-111111111111",
      expiresAt: Date.now() + 300000,
    },
  },
};
const settings = {
  email: address,
  imap: host,
  smtp: host,
  provider: "network-solutions",
  port: 465,
  saveSent: false,
};
const base = { ...settings, tenantId: actor.tenantId, id: randomUUID(), userId: actor.identity.userId };
const send = {
  action: "send",
  requestId: randomUUID(),
  subject: "A response",
  body: "Welcome",
  to: "visitor@example.org",
  cc: "",
  bcc: "blind@example.org",
};
describe.skipIf(!dir)("TLS IMAP and SMTP", () => {
  beforeAll(async () => {
    expect(dir).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
    server = await fixture(dir!);
    vi.stubEnv("ZOEMAIL_LOCAL", "1");
    vi.stubEnv("ZOEMAIL_KEY_ID", "dev");
    vi.stubEnv("ZOEMAIL_KEY_dev", "ab".repeat(32));
    vi.stubEnv("ZOEMAIL_APPROVED_ACCOUNTS", address + ",second@example.org");
    vi.stubEnv("ZOEMAIL_CLAMD_SOCKET", dir + "/scan");
    vi.stubEnv("ZOEMAIL_APPROVED_RECIPIENTS", "visitor@example.org,blind@example.org");
    vi.stubEnv("ZOEMAIL_PROFILES", JSON.stringify({ "example.org": settings }));
  });
  afterAll(async () => {
    server?.close();
    vi.unstubAllEnvs();
    if (!process.env.PROTOCOL_ONLY) await db().$disconnect();
  });
  it("authenticates both TLS services, reads IDLE and never leaks blind addresses into MIME", async () => {
    const box = { ...base, secret: seal(base, "fixture-password") };
    await verify(box);
    await imap(box, async (client) => {
      expect([...client.capabilities.keys()]).toContain("MOVE");
      expect((await client.list()).map((f) => f.path)).toContain("Trash");
      expect(await waitForChange(client, 100)).toBe(false);
    });
    const prepared = await prepare(box, { text: send.body, to: send.to, bcc: send.bcc }, [
      send.to,
      send.bcc,
    ]);
    expect(await prepared.submit()).toBe("accepted");
    expect(server.state.mail[0]).not.toContain(send.bcc);
    expect(server.state.mail[0]).toContain("From: inbox@example.org");
    server.state.failAuth = true;
    try {
      await expect(verify(box)).rejects.toThrow();
    } finally {
      server.state.failAuth = false;
    }
  }, 15000);
  it("requires STARTTLS before authentication on submission port 587", async () => {
    const data = { ...base, port: 587 };
    vi.stubEnv("ZOEMAIL_PROFILES", JSON.stringify({ "example.org": data }));
    try {
      await verify({ ...data, secret: seal(data, "fixture-password") });
      expect(server.state.plainAuth).toBe(0);
      expect(server.state.upgraded).toBe(1);
    } finally {
      vi.stubEnv("ZOEMAIL_PROFILES", JSON.stringify({ "example.org": settings }));
    }
  }, 15000);
  it.skipIf(!!process.env.PROTOCOL_ONLY)(
    "persists, fences, resumes and revokes without deleting provider messages",
    async () => {
      expect(process.env.DATABASE_URL).toBe(
        "postgresql://mail_a@localhost:55439/zoe_fresh_mail_test?host=" + dir,
      );
      const connect = { action: "connect", ...settings, password: "fixture-password" };
      server.state.failAuth = true;
      await expect(execute(actor, connect)).rejects.toThrow("AUTHENTICATION_FAILED");
      server.state.failAuth = false;
      expect(await db().mailBox.count()).toBe(0);
      const result = (await execute(actor, connect)) as { id: string };
      const boxId = result.id;
      const call = (action: string, data = {}) => execute(actor, { action, boxId, ...data });
      expect((await db().mailBox.findFirstOrThrow()).secret).not.toContain(connect.password);
      await expect(execute({ ...actor, tenantId: "tenant-b" }, { action: "list" })).rejects.toThrow(
        "MAIL_DENIED",
      );
      await withBox(actor.tenantId, boxId, actor, "mail.read", async () => {
        await expect(call("sync")).rejects.toThrow("BUSY");
      });
      await call("sync");
      const first = await snapshot(actor, {});
      expect(first.letters).toHaveLength(1);
      expect(first.letters[0].preview).toContain("Hello there");
      expect(JSON.stringify(first)).not.toContain("fixture-password");
      const id = first.letters[0].id;
      await call("signature", { text: "Team" });
      expect((await snapshot(actor, {})).boxes[0].signature).toBe("Team");
      const file = { id, index: 0, hash: (first.letters[0].attachments as { hash: string }[])[0].hash };
      const content = (await call("download", file)) as { content: Buffer };
      expect(content.content.toString()).toBe("hello");
      server.state.scanOk = false;
      await expect(call("download", file)).rejects.toThrow("UNSAFE_ATTACHMENT");
      server.state.scanOk = true;
      const projectId = "build-a";
      const form = (await execute(actor, {
        action: "form.save",
        boxId,
        title: "Homepage",
        projectId,
        kind: "inquiry",
        reply: true,
        template: "{{email}} wrote {{message}}",
      })) as { id: string };
      const request = {
        action: "submit",
        formId: form.id,
        email: "visitor@example.org",
        message: "Need a quote",
        requestKey: randomUUID(),
      };
      const submitForm = (input: typeof request) =>
        submit(actor.tenantId, projectId, actor.identity.userId, input);
      const receipt = await submitForm(request);
      expect(await submitForm(request)).toEqual(receipt);
      await expect(submitForm({ ...request, message: "Different" })).rejects.toThrow("DUPLICATE");
      await expect(submit("tenant-b", projectId, actor.identity.userId, request)).rejects.toThrow();
      expect(await deliver(actor.tenantId, "transactional", async () => ({ status: "retry" }))).toBe(
        "queued",
      );
      expect(await db().mailInquiry.count()).toBe(1);
      await db().mailDelivery.updateMany({ where: { purpose: "inquiry" }, data: { due: new Date(0) } });
      const acceptedMail: Outgoing[] = [];
      expect(
        await deliver(actor.tenantId, "transactional", async (mail) => {
          acceptedMail.push(mail);
          return { status: "accepted" };
        }),
      ).toBe("accepted");
      expect(acceptedMail[0]).toMatchObject({
        recipient: address,
        replyTo: request.email,
        text: "visitor@example.org wrote Need a quote",
      });
      const history = await execute(actor, { action: "form.list", projectId });
      expect(JSON.stringify(history)).toContain("Need a quote");
      await execute(actor, { action: "form.disable", projectId, formId: form.id });
      await expect(submitForm(request)).rejects.toThrow();
      const rich = (await call("read", { id })) as unknown as { html: string };
      expect(rich.html).toContain("<p>Hello there</p>");
      expect(rich.html).not.toMatch(/script|tracker/);
      expect(rich).not.toHaveProperty("mime");
      const draftDesign = {
        action: "design.save",
        projectId,
        subject: "A new collection",
        preheader: "See the latest",
        source:
          '<mjml><mj-body background-color="#eff5f2"><mj-section background-color="#103931"><mj-column><mj-text color="#ffffff" font-size="22px">Your brand</mj-text></mj-column></mj-section><mj-section background-color="#ffffff"><mj-column><mj-text font-size="30px" font-weight="bold">A new collection</mj-text><mj-text font-size="16px">Hello {{email}}, discover our latest work.</mj-text><mj-button href="https://example.org" background-color="#04694f">Explore the collection</mj-button></mj-column></mj-section><mj-section><mj-column><mj-text>Our newsletter · {{unsubscribe}}</mj-text></mj-column></mj-section></mj-body></mjml>',
      };
      const doc = (await studio(actor, draftDesign)) as Saved;
      const again = (await studio(actor, { ...draftDesign, action: "design.preview" })) as Saved;
      expect(again.hash).toBe(doc.hash);
      expect(doc.html).toContain("Explore the collection");
      await expect(
        studio(actor, { ...draftDesign, source: '<mjml><mj-include path="x"/></mjml>' }),
      ).rejects.toThrow();
      await expect(
        studio({ ...actor, tenantId: "tenant-b" }, { projectId, action: "design.get", designId: doc.id }),
      ).rejects.toThrow();
      const edited = (await studio(actor, {
        ...draftDesign,
        series: doc.series,
        parent: doc.id,
        subject: "Brand update",
      })) as Saved;
      expect(edited.revision).toBe(2);
      expect(edited.hash).not.toBe(doc.hash);
      await studio(actor, {
        action: "design.test",
        designId: doc.id,
        projectId,
        requestId: randomUUID(),
        hash: doc.hash,
        recipient: request.email,
      });
      await deliver(actor.tenantId, "transactional", async (mail) => {
        acceptedMail.push(mail);
        return { status: "accepted" };
      });
      expect(acceptedMail.at(-1)?.html).toBe(doc.html);
      const owner = actor.identity.userId;
      const audience = (await marketing(actor, {
        action: "audience.create",
        projectId,
        name: "My audience",
        purpose: "offers",
        requestKey: randomUUID(),
      })) as { audienceId: string };
      const audienceId = audience.audienceId;
      vi.stubEnv(
        "ZOEMAIL_OPT_INS",
        ["visitor@example.org", "second@example.org"]
          .map((email, i) =>
            digest(
              JSON.stringify([
                actor.tenantId,
                projectId,
                audienceId,
                "offers",
                email,
                ["first-proof", "second-proof"][i],
              ]),
            ),
          )
          .join(","),
      );
      vi.stubEnv(
        "ZOEMAIL_SENDER_PROFILES",
        JSON.stringify({
          "tenant-a": {
            [address]: {
              spf: "v=spf1 -all",
              dkim: "v=DKIM1; p=ABCDEFGHIJKLMNO",
              dmarc: "v=DMARC1; p=none",
              returnPath: "return.example.org",
            },
          },
        }),
      );
      const importCmd = {
        action: "subscribers.import",
        projectId,
        audienceId,
        csv: "email,evidence\nvisitor@example.org,first-proof\nsecond@example.org,second-proof",
      };
      await marketing(actor, importCmd);
      await marketing(actor, importCmd);
      const records = (await marketing(actor, { action: "subscribers.list", projectId, audienceId })) as {
        people: unknown[];
      };
      expect(records.people).toHaveLength(2);
      await expect(marketing({ ...actor, tenantId: "tenant-b" }, importCmd)).rejects.toThrow();
      const sender = (await marketing(actor, {
        action: "sender.add",
        email: address,
        domain: "https://EXAMPLE.org/contact",
        projectId,
      })) as { id: string };
      await verifySender(actor.tenantId, sender.id, async (_, value) => [value]);
      const senderId = sender.id;
      vi.stubEnv("ZOEMAIL_UNSUBSCRIBE_SECRET", "x".repeat(50));
      vi.stubEnv("ZOEMAIL_HOOK_SECRET", "y".repeat(50));
      const act = async (action: string, extra: Record<string, unknown> = {}) =>
        campaign(actor, { projectId, action: "campaign." + action, ...extra }) as Promise<Campaign>;
      const create = async () => {
        let c = await act("create", {
          senderId,
          designId: doc.id,
          audienceId,
          filter: "",
          budget: 5,
          timezone: "UTC",
          scheduledAt: new Date().toISOString(),
        });
        const campaignId = c.id;
        c = await act("validate", { campaignId });
        await expect(act("approve", { campaignId, confirm: true, artifact: "changed" })).rejects.toThrow(
          "STALE_MESSAGE",
        );
        c = await act("approve", { campaignId, confirm: true, artifact: doc.hash });
        await expect(act("schedule", { campaignId, approval: "bad" })).rejects.toThrow();
        return act("schedule", { campaignId, approval: c.approval });
      };
      const firstCampaign = await create();
      const campaignId = firstCampaign.id;
      await act("pause", { campaignId });
      expect(await schedule(actor.tenantId)).toBeUndefined();
      await act("resume", { campaignId, approval: firstCampaign.approval });
      await db().$disconnect();
      const [one, two] = await Promise.all([schedule(actor.tenantId), schedule(actor.tenantId)]);
      expect([one, two].filter(Boolean)).toHaveLength(1);
      const eventId = one ?? two!;
      const queued = await db().mailDelivery.findMany({ where: { eventId } });
      expect(queued).toHaveLength(2);
      const revoked = queued[0];
      const token = proof("x".repeat(50), actor.tenantId + "." + revoked.id);
      await expect(withdraw(actor.tenantId, revoked.id, "bad")).rejects.toThrow();
      await withdraw(actor.tenantId, revoked.id, token);
      await withdraw(actor.tenantId, revoked.id, token);
      const received: Outgoing[] = [];
      await deliver(actor.tenantId, "marketing", async (msg) => {
        received.push(msg);
        return { status: "accepted", externalId: "mail-1" };
      });
      expect(received).toHaveLength(1);
      expect(received[0].recipient).not.toBe(revoked.recipient);
      expect(received[0].html).toContain("api/unsubscribe");
      const raw = JSON.stringify({
        uuid: "e1",
        event: "MessageSent",
        payload: { message: { message_id: "mail-1", to: received[0].recipient } },
      });
      const time = String(Date.now()),
        signature = proof("y".repeat(50), actor.tenantId + "." + time + "." + raw);
      await expect(webhook(actor.tenantId, raw + " ", time, signature)).rejects.toThrow();
      expect(await webhook(actor.tenantId, raw, time, signature)).toEqual({ duplicate: false });
      expect(await webhook(actor.tenantId, raw, time, signature)).toEqual({ duplicate: true });
      await reconcile(actor.tenantId);
      const stats = await act("analytics", { campaignId });
      expect(stats).toMatchObject({ accepted: 1, counts: { delivered: 1, suppressed: 1 }, withdrawals: 1 });
      const secondCampaign = await create();
      expect(secondCampaign.selected).toHaveLength(1);
      await schedule(actor.tenantId);
      const lost = async () => {
        throw Error("timeout");
      };
      expect(await deliver(actor.tenantId, "marketing", lost)).toBe("uncertain");
      await reconcile(actor.tenantId);
      expect(await deliver(actor.tenantId, "marketing", lost)).toBeUndefined();
      await expect(
        campaign(
          { ...actor, tenantId: "tenant-b" },
          { action: "campaign.analytics", projectId, campaignId },
        ),
      ).rejects.toThrow();
      const reads = server.state.reads;
      await call("seen", { id, value: true });
      expect(server.state.seen).toBe(true);
      await db().mailBox.updateMany({ where: { id: boxId }, data: { nextSync: new Date(0) } });
      await db().$disconnect();
      server.state.idle = false;
      await sync(actor.tenantId, boxId, null);
      server.state.idle = true;
      expect(server.state.reads).toBe(reads);
      await call("seen", { id, value: false });
      expect(server.state.seen).toBe(false);
      await call("seen", { id, value: true });
      await call("move", { id, target: "Trash" });
      await call("sync");
      expect((await snapshot(actor, {})).letters).toHaveLength(0);
      const trash = await snapshot(actor, { folder: "Trash" });
      await call("move", { id: trash.letters[0].id, target: "INBOX" });
      await call("sync");
      server.state.validity++;
      await expect(call("seen", { id, value: false })).rejects.toThrow("STALE_MESSAGE");
      await call("sync");
      expect((await snapshot(actor, {})).letters[0].id).not.toBe(id);
      expect(await db().mailLetter.count()).toBe(1);
      await call("draft", { ...send, action: "draft" });
      expect((await snapshot(actor, { folder: "$local/drafts" })).letters).toHaveLength(1);
      await expect(call("send", { ...send, from: "forged@example.org" })).rejects.toThrow();
      const accepted = server.state.accepted;
      expect(await call("send", send)).toEqual({ status: "accepted" });
      await call("send", send);
      expect(server.state.accepted).toBe(accepted + 1);
      server.state.drop = true;
      const uncertain = { ...send, requestId: randomUUID() };
      expect(await call("send", uncertain)).toEqual({ status: "uncertain" });
      const sent = server.state.mail.length;
      await call("send", uncertain);
      expect(server.state.mail.length).toBe(sent);
      server.state.drop = false;
      const entry = await db().mailAction.findFirstOrThrow({ where: { id: uncertain.requestId } });
      expect(entry.messageId).toBeTruthy();
      server.state.sent = server.state.mail.at(-1)!.replace(/\n/g, "\r\n");
      await call("sync");
      expect((await db().mailAction.findFirstOrThrow({ where: { id: entry.id } })).status).toBe(
        "sent-copy-found",
      );
      expect(server.state.mail.length).toBe(sent);
      const replyId = (await snapshot(actor, {})).letters[0].id;
      await call("send", {
        ...send,
        requestId: randomUUID(),
        replyId,
        file: { name: "test.txt", data: "aGVsbG8=" },
      });
      expect(server.state.mail.at(-1)).toContain("In-Reply-To: <fixture@example.org>");
      expect(server.state.mail.at(-1)).toContain("test.txt");
      const second = (await execute(actor, {
        ...connect,
        email: "second@example.org",
        provider: "generic",
      })) as { id: string };
      await execute(actor, { action: "sync", boxId: second.id });
      expect((await snapshot(actor, { q: "inquiry" })).letters).toHaveLength(2);
      expect((await snapshot(actor, { boxId: second.id })).letters).toHaveLength(1);
      await execute(actor, { action: "disconnect", boxId: second.id });
      server.state.failAuth = true;
      await expect(call("sync")).rejects.toThrow("AUTHENTICATION_FAILED");
      server.state.failAuth = false;
      const connections = server.state.connections;
      await expect(call("sync")).rejects.toThrow("AUTHENTICATION_FAILED");
      expect(server.state.connections).toBe(connections);
      await call("disconnect");
      expect((await db().mailBox.findFirstOrThrow()).secret).toBeNull();
      expect(await db().mailLetter.count({ where: { uid: { not: null } } })).toBe(0);
      expect(server.state.seen).toBe(true);
    },
    40000,
  );
});
