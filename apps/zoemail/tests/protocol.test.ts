import { auditInventory } from "../src/inventory";
import { recipientImage } from "../src/publication";
import { campaign, schedule, withdraw, reconcile, type Campaign } from "../src/campaign";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { proof, webhook, postal } from "../src/engines";
import { marketing } from "../src/marketing";
import { recheck, verifySender } from "../src/senders";
import { digest } from "../src/provider";
import { submit, storageUsed } from "../src/applications";
import { archiveMailPayloads, retainedObjectUsage } from "../src/payloadStorage";
import { deliver, type Outgoing } from "../src/delivery";
import { studio, type Saved } from "../src/studio";
import { generateKeyPairSync, sign, randomUUID } from "node:crypto";
import { beforeAll, afterAll, expect, describe, it, vi } from "vitest";
import { fixture } from "./fixture";
import { imap, verify, prepare } from "../src/provider";
import { seal } from "../src/vault";
import { execute, snapshot } from "../src/commands";
import { db, withBox } from "../src/store";
import { sync, waitForChange } from "../src/sync";

vi.mock("server-only", () => ({}));
vi.mock("../src/session", () => ({ scope: () => "tenant-a", headers: { "Cache-Control": "no-store" } }));
async function measure<T>(name: string, run: () => Promise<T>) {
  const start = performance.now(),
    cpu = process.cpuUsage();
  const value = await run();
  const { user, system } = process.cpuUsage(cpu);
  process.stdout.write(
    "METRIC " +
      JSON.stringify({
        name,
        ms: Math.ceil(performance.now() - start),
        cpuMs: Math.ceil((user + system) / 1000),
        rssMiB: Math.ceil(process.memoryUsage.rss() / 1048576),
      }) +
      "\n",
  );
  return value;
}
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
      const priorSecret=(await db().mailBox.findFirstOrThrow()).secret;
      vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","1");
      vi.stubEnv("ZOEMAIL_SELF_SERVICE","1");
      vi.stubEnv("ZOEMAIL_APPROVED_ACCOUNTS",undefined);
      vi.stubEnv("ZOEMAIL_BUSINESS",actor.tenantId);
      vi.stubEnv("ZOEMAIL_PROVIDER_CATALOG",JSON.stringify([settings]));
      try {
        await expect(execute(actor,{...connect,rotate:randomUUID()})).rejects.toThrow();
        await expect(execute(actor,{...connect,rotate:boxId})).resolves.toEqual({id:boxId});
        expect((await db().mailBox.findFirstOrThrow()).secret).not.toBe(priorSecret);
      } finally {
        vi.stubEnv("ZOEMAIL_SELF_SERVICE","0");
        vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","0");
        vi.stubEnv("ZOEMAIL_APPROVED_ACCOUNTS",address+",second@example.org");
      }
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
      await call("history", { folder: "INBOX" });
      expect((await db().mailFolder.findFirstOrThrow({ where: { boxId, path: "INBOX" } })).history).toBe(
        50,
      );
      await expect(call("history", { folder: "INBOX" })).rejects.toThrow("MAIL_CAPACITY_REACHED");
      const { renderMessage } = await import("../src/render");
      const multipart = Buffer.from(
        [
          "From: sender@example.org",
          "MIME-Version: 1.0",
          "Content-Type: multipart/related; boundary=one",
          "",
          "--one",
          "Content-Type: multipart/alternative; boundary=two",
          "",
          "--two",
          "Content-Type: text/plain",
          "",
          "Fallback",
          "--two",
          "Content-Type: text/html",
          "",
          "<table><tr><td>Illustration</td></tr></table><img src='cid:logo'><img src='https://tracker.invalid/image'>",
          "--two--",
          "--one",
          "Content-Type: image/png; name=logo.png",
          "Content-ID: <logo>",
          "Content-Disposition: inline",
          "Content-Transfer-Encoding: base64",
          "",
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "--one--",
          "",
        ].join("\r\n"),
      );
      expect((await (await import("../src/provider")).parse(multipart)).fields.body).toBe("Fallback");
      const embedded = await renderMessage(multipart, false, 500000);
      expect(embedded.html).toContain("data:image/png;base64,");
      expect(embedded.html).not.toContain("tracker.invalid");
      expect(embedded.blocked).toBe(true);
      server.state.scanOk = false;
      expect((await renderMessage(multipart, false, 500000)).html).not.toContain("data:image");
      server.state.scanOk = true;
      const projectId = "build-a";
      const { reviewProposal } = await import("@zoeskoul/platform-server/mail/sdk");
      const { readFileSync } = await import("node:fs");
      const site = JSON.parse(readFileSync(dir + "/site.json", "utf8"));
      const proposal = reviewProposal(site.proposal.action, site.proposal.fields);
      expect(proposal.action).toBe("form.save");
      const form = (await execute(actor, {
        action: proposal.action,
        ...proposal.fields,
        boxId,
        projectId,
      })) as { id: string };
      expect(form.id).toBe(proposal.fields.formId);
      const request = {
        action: "submit",
        formId: form.id,
        email: "visitor@example.org",
        message: "Need a quote",
        requestKey: randomUUID(),
      };
      const submitForm = (input: typeof request) =>
        submit(actor.tenantId, projectId, actor.identity.userId, input);
      const { applicationMail, applicationMailPath } = await import("@zoeskoul/platform-server/mail/sdk");
      const { previewMail, forwardApplicationMail } =
        await import("../../zoebuild/src/lib/build/applicationMail");
      const { POST } = await import("../src/app/api/application/route");
      const acceptedMail: Outgoing[] = [];
      let archivedForm: { input: Record<string, unknown>; eventId: string } | undefined;
      const gateway = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
        expect(String(url)).toBe("http://127.0.0.1:3006/api/application");
        const req = new Request(String(url), options);
        req.headers.set("host", "127.0.0.1:3006");
        return POST(req);
      });
      const checkGrant = vi.fn(async () => {});
      const sdk = applicationMail(async (fields) => {
        const req = new Request("https://site.example.org" + applicationMailPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(fields),
        });
        const response = await previewMail(req, projectId, actor.identity.userId, checkGrant);
        if (!response.ok) throw Error("Not admitted");
        return response.json();
      });
      vi.stubEnv("ZOEMAIL_GATEWAY_SECRET", "z".repeat(50));
      try {
        if (process.env.ZOEMAIL_CHROMIUM) {
          const { chromium } = await import("@playwright/test");
          const ts = await import("typescript");
          const bundle = ts.transpileModule(
            readFileSync("../../packages/platform-server/src/mail/sdk.ts", "utf8"),
            { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
          ).outputText;
          const browser = await chromium.launch({ executablePath: process.env.ZOEMAIL_CHROMIUM });
          try {
            const page = await browser.newPage();
            await page.route("**/*", async (route) => {
              const url = new URL(route.request().url());
              if (url.origin !== "https://site.example.org") return route.abort();
              if (url.pathname === "/")
                return route.fulfill({
                  contentType: "text/html",
                  body: site.html,
                });
              if (url.pathname === "/sdk.js")
                return route.fulfill({ contentType: "text/javascript", body: bundle });
              if (url.pathname !== applicationMailPath) return route.abort();
              const res = await previewMail(
                new Request(url, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: route.request().postData(),
                }),
                projectId,
                actor.identity.userId,
                checkGrant,
              );
              process.stdout.write("SITE_FORM_STATUS="+res.status+"\n");
              return route.fulfill({ status: res.status, body: await res.text() });
            });
            await page.addInitScript(
              (key) => sessionStorage.setItem("requestKey", key),
              request.requestKey,
            );
            await page.goto("https://site.example.org");
            await page.fill("[name=email]", request.email);
            await page.fill("textarea", request.message);
            const honeypot = page.locator("[name=website]");
            for (const spam of [true, false, false]) {
              await honeypot.evaluate(
                (node, value) => {
                  (node as HTMLInputElement).value = value;
                },
                spam ? "bot" : "",
              );
              await page.click("button");
              await page.waitForFunction(
                (value) => document.querySelector("output")?.textContent === value,
                spam ? "Not admitted" : "Received",
                { timeout: 4000 },
              );
            }
            if(process.env.ZOEMAIL_SCREENSHOTS)await page.screenshot({path:process.env.ZOEMAIL_SCREENSHOTS+"/site.png"});
            expect(await db().mailInquiry.count()).toBe(1);
          } finally {
            await browser.close();
          }
        }
        gateway.mockClear();
        const receipt = await measure("inquiry-or-replay", () => submitForm(request));
        if (!("eventId" in receipt && receipt.eventId)) throw Error("Missing durable inquiry receipt");
        expect(await submitForm(request)).toEqual(receipt);
        await expect(submitForm({ ...request, message: "Different" })).rejects.toThrow("DUPLICATE");
        await expect(submit("tenant-b", projectId, actor.identity.userId, request)).rejects.toThrow();
        vi.stubEnv("ZOEMAIL_DELIVERY_ARCHIVE","1");
        expect(await deliver(actor.tenantId, "transactional", async () => ({ status: "retry" }))).toBe(
          "queued",
        );
        expect(await db().mailInquiry.count()).toBe(1);
        await db().mailDelivery.updateMany({ where: { purpose: "inquiry" }, data: { due: new Date(0) } });
        expect(
          await deliver(actor.tenantId, "transactional", async (mail) => {
            acceptedMail.push(mail);
            return { status: "accepted" };
          }),
        ).toBe("accepted");
        vi.stubEnv("ZOEMAIL_DELIVERY_ARCHIVE",undefined);
        const retries = await db().mailDeliveryArtifact.findMany({ orderBy: { attempt: "asc" } });
        expect(retries.map(r => r.attempt)).toEqual([1,2]);
        expect(retries[0].payload).toEqual(retries[1].payload);
        expect(acceptedMail[0]).toMatchObject({
          recipient: address,
          replyTo: request.email,
          text: "visitor@example.org wrote Need a quote",
        });
        expect(await sdk.submit(request)).toEqual(receipt);
        expect(await sdk.status(form.id, receipt.eventId)).toMatchObject({
          deliveries: [{ status: "accepted" }],
        });
        checkGrant.mockRejectedValueOnce(Error("revoked"));
        await expect(sdk.submit(request)).rejects.toThrow("Not admitted");
        expect(gateway).toHaveBeenCalledTimes(2);
        for (const kind of ["booking", "appointment", "receipt", "registration", "notification"]) {
          const notice = (await execute(actor, {
            action: "form.save",
            projectId,
            boxId,
            kind,
            title: kind,
            template: "{{title}} for {{email}} · {{message}}",
          })) as { id: string };
          const input = { ...request, formId: notice.id, requestKey: randomUUID(),
            ...(kind === "receipt" ? { file: { name: "receipt.txt", data: "aGVsbG8=" } } : {}) };
          await expect(sdk.notify(input)).rejects.toThrow("Not admitted");
          const trusted = applicationMail(async (data) =>
            (await forwardApplicationMail(projectId, actor.identity.userId, data, true)).json(),
          );
          expect(await trusted.render(input)).toEqual({
            text: kind + " for visitor@example.org · Need a quote",
          });
          const result = (await trusted.notify(input)) as { eventId: string };
          if (kind === "receipt") archivedForm = { input: { ...input, action: "notify" }, eventId: result.eventId };
          expect(await trusted.notify(input)).toEqual(result);
          await deliver(actor.tenantId, "transactional", async (mail) => {
            expect(mail.recipient).toBe(input.email);
            return { status: "accepted" };
          });
          expect(await trusted.status(notice.id, result.eventId)).toMatchObject({
            deliveries: [{ status: "accepted" }],
          });
        }
      } finally {
        gateway.mockRestore();
        vi.stubEnv("ZOEMAIL_GATEWAY_SECRET", "");
      }
      const history = await execute(actor, { action: "form.list", projectId });
      expect(JSON.stringify(history)).toContain("Need a quote");
      // Real restricted PostgreSQL rows and real signed R2 port, with an
      // in-memory HTTP fixture. No Cloudflare account or external calls.
      if (!archivedForm) throw Error("Missing form attachment fixture");
      const r2Config = { accountId: "a".repeat(32), bucket: "zoemail-r2-test",
        accessKeyId: "b".repeat(32), secretAccessKey: "c".repeat(64) };
      const r2Home = mkdtempSync(join(dir!,"r2-home-"));
      const secretDir = join(r2Home,".zoeskoul","secrets");
      mkdirSync(secretDir,{recursive:true,mode:0o700});
      const secretFile = join(secretDir,"zoemail-r2.json");
      writeFileSync(secretFile,JSON.stringify(r2Config),{mode:0o600});
      const priorEnv = { HOME: process.env.HOME, ZOEMAIL_R2_ARCHIVE: process.env.ZOEMAIL_R2_ARCHIVE, ZOEMAIL_SENT_ARCHIVE: process.env.ZOEMAIL_SENT_ARCHIVE };
      vi.stubEnv("HOME",r2Home); vi.stubEnv("ZOEMAIL_R2_ARCHIVE","1");
      let approvedUrl = "";
      const objects = new Map<string,Uint8Array>();
      let unavailable = true;
      const r2 = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
        const u = new URL(String(url));
        expect(u.origin).toBe("https://" + r2Config.accountId + ".r2.cloudflarestorage.com");
        if (u.pathname === "/zoemail-r2-test") {
          expect(options?.method).toBe("GET");
          const prefix = "mail-private/v1/" + digest(actor.tenantId) + "/";
          expect(u.searchParams.get("prefix")).toBe(prefix);
          const contents = Array.from(objects,([path,bytes]) =>
            "<Contents><Key>"+path.slice("/zoemail-r2-test/".length)+"</Key><Size>"+bytes.length+"</Size></Contents>").join("");
          return new Response("<ListBucketResult><Name>zoemail-r2-test</Name><Prefix>"+prefix+"</Prefix><KeyCount>"+
            objects.size+"</KeyCount><IsTruncated>false</IsTruncated>"+contents+"</ListBucketResult>");
        }
        expect(u.pathname.startsWith("/zoemail-r2-test/mail-private/v1/")).toBe(true);
        expect(new Headers(options?.headers).get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
        if (options?.method === "PUT") {
          if (objects.has(u.pathname)) return new Response(null,{status:412});
          objects.set(u.pathname,Uint8Array.from(options.body as Uint8Array));
          return new Response(null,{status:200});
        }
        expect(options?.method).toBe("GET");
        if (unavailable) return new Response(null,{status:503});
        const bytes = objects.get(u.pathname);
        return bytes ? new Response(Uint8Array.from(bytes),{status:200}) : new Response(null,{status:404});
      });
      try {
        const submissionId = randomUUID();
        const attempt = {...send, requestId: submissionId};
        const sentBefore = server.state.accepted;
        vi.stubEnv("ZOEMAIL_SENT_ARCHIVE","1");
        expect(await call("send",attempt)).toEqual({status:"accepted"});
        expect(await call("send",attempt)).toEqual({status:"accepted"});
        expect(server.state.accepted).toBe(sentBefore+1);
        vi.stubEnv("ZOEMAIL_SENT_ARCHIVE",undefined);
        const submitted = () => db().mailSentArchive.findUniqueOrThrow({where:{tenantId_actionId:{tenantId:actor.tenantId,actionId:submissionId}}});
        const rawSubmission = (await submitted()).mime!;
        expect(Buffer.from(rawSubmission).toString()).toContain("Subject: A response");
        expect(Buffer.from(rawSubmission).toString()).not.toContain(send.bcc);
        expect((await snapshot(actor,{})).actions.find(a=>a.id===submissionId)).toMatchObject({archived:true});
        expect((await call("submission.archive",{id:submissionId}) as {content:Buffer}).content).toEqual(Buffer.from(rawSubmission));
        await expect(call("submission.archive",{id:submissionId,boxId:randomUUID()})).rejects.toThrow();
        const usage = await db().$transaction(tx => storageUsed(tx, actor.tenantId));
        const messageRow = () => db().mailLetter.findFirstOrThrow({ where: { tenantId: actor.tenantId, boxId, id } });
        const formRow = () => db().mailInquiry.findFirstOrThrow({ where: { tenantId: actor.tenantId, eventId: archivedForm!.eventId } });
        const originalMime = (await messageRow()).mime;
        const originalFile = (await formRow()).file;
        expect(originalMime).toBeTruthy(); expect(originalFile).toBeTruthy();
        const artifact = await db().mailDeliveryArtifact.findFirstOrThrow();
        expect(await archiveMailPayloads(actor.tenantId)).toMatchObject({archived:0,deferred:5});
        expect((await messageRow()).mime).toEqual(originalMime);
        expect((await formRow()).file).toEqual(originalFile);
        expect(await db().mailPrivateObject.count({where:{verifiedAt:null}})).toBe(4);
        expect((await submitted()).mime).toEqual(rawSubmission);
        const journal = () => db().$transaction(tx=>retainedObjectUsage(tx,actor.tenantId));
        const reserved = rawSubmission.length + originalMime!.length + originalFile!.length + artifact.bytes;
        expect(await journal()).toEqual({reserved,verified:0,unreferenced:reserved});
        unavailable = false;
        expect(await archiveMailPayloads(actor.tenantId)).toMatchObject({archived:5,deferred:0});
        expect(await journal()).toEqual({reserved,verified:reserved,unreferenced:0});
        expect((await submitted()).mime).toBeNull();
        expect((await submitted()).mimeObjectKey).toBeTruthy();
        expect((await call("submission.archive",{id:submissionId}) as {content:Buffer}).content).toEqual(Buffer.from(rawSubmission));
        server.state.scanOk = false;
        try { await expect(call("submission.archive",{id:submissionId})).rejects.toThrow(); }
        finally { server.state.scanOk = true; }
        const message = await messageRow(), formUpload = await formRow();
        expect(message.mime).toBeNull(); expect(message.mimeObjectKey).toBeTruthy();
        expect(formUpload.file).toBeNull(); expect(formUpload.fileObjectKey).toBeTruthy();
        expect(await db().mailPrivateObject.count({where:{verifiedAt:{not:null}}})).toBe(4);
        expect(await db().$transaction(tx => storageUsed(tx,actor.tenantId))).toBe(usage);
        expect(await archiveMailPayloads(actor.tenantId)).toMatchObject({archived:0,deferred:0});
        expect(objects.size).toBe(4);
        const copies = await db().mailDeliveryArtifact.findMany();
        expect(copies.every(a => !a.payload && a.objectKey === copies[0].objectKey)).toBe(true);
        expect(objects.get("/zoemail-r2-test/" + copies[0].objectKey)).toEqual(artifact.payload);
        vi.stubEnv("ZOEMAIL_BUSINESS",actor.tenantId);
        vi.stubEnv("ZOEMAIL_PUBLICATION","1");
        const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
        const review = { action:"design.reviewImage", projectId, image };
        await expect(studio({...actor, tenantId:"tenant-b"},review)).rejects.toThrow();
        await expect(studio(actor,{...review,image:"PHN2Zy8+"})).rejects.toThrow();
        server.state.scanOk = false;
        await expect(studio(actor,review)).rejects.toThrow();
        server.state.scanOk = true;
        const proposal = await studio(actor,review) as {approval:string;preview:string};
        expect(await db().mailPublication.count()).toBe(0);
        const publish = { ...review, action:"design.publishImage", approval:proposal.approval };
        await expect(studio(actor,publish)).rejects.toThrow("MAIL_DENIED");
        const approved = {...publish,publicConsent:true};
        // Restore gap: an object exists before its local journal row. It is
        // billed once, with no right to expose it until a new verified publish.
        const pixel = Buffer.from(proposal.preview,"base64");
        const restoredKey = "/zoemail-r2-test/mail-private/v1/"+digest(actor.tenantId)+"/media/"+digest(pixel);
        objects.set(restoredKey,pixel);
        const beforeHold = (await journal()).reserved;
        expect(await auditInventory(actor.tenantId)).toMatchObject({quarantined:1,dryRun:true});
        expect((await journal()).reserved).toBe(beforeHold);
        vi.stubEnv("ZOEMAIL_INVENTORY_RESERVE","1");
        try {
          const results = await Promise.allSettled([auditInventory(actor.tenantId),auditInventory(actor.tenantId)]);
          expect(results.some(result=>result.status==="fulfilled")).toBe(true);
          for(const result of results) if(result.status==="rejected")expect(result.reason.message).toBe("MAIL_INVENTORY_CHANGED");
          expect(await auditInventory(actor.tenantId)).toMatchObject({held:beforeHold+pixel.length,pending:1,quarantined:0});
          expect((await journal()).reserved).toBe(beforeHold+pixel.length);
          expect(await db().mailPublication.count()).toBe(0);
        } finally {vi.stubEnv("ZOEMAIL_INVENTORY_RESERVE",undefined);}

        unavailable = true;
        await expect(studio(actor,approved)).rejects.toThrow();
        expect(await db().mailPublication.count()).toBe(0);
        unavailable = false;
        const pin = await studio(actor,approved) as {url:string};
        approvedUrl = pin.url;
        expect(await studio(actor,approved)).toEqual(pin);
        expect(await studio(actor,{action:"design.media",projectId})).toEqual([pin]);
        expect((await recipientImage(actor.tenantId,pin.url)).toString("base64")).toBe(proposal.preview);
        await expect(recipientImage("tenant-b",pin.url)).rejects.toThrow();
        await expect(recipientImage(actor.tenantId,pin.url+"?other")).rejects.toThrow();
        expect(await db().mailPublication.count()).toBe(1);
        expect(objects.size).toBe(5);
        const report = await auditInventory(actor.tenantId);
        expect(report).toMatchObject({pending:0,pinned:1,quarantined:0,dryRun:true,deletionEnabled:false});
        expect(report.held).toBe((await journal()).reserved);
        const orphan = "/zoemail-r2-test/mail-private/v1/"+digest(actor.tenantId)+"/media/"+digest("orphan");
        objects.set(orphan,Buffer.from("orphan"));
        expect(await auditInventory(actor.tenantId)).toMatchObject({held:report.held+6,quarantined:1});
        expect(objects.delete(orphan)).toBe(true);
        for (const [path,bytes] of objects) {
          const key = path.slice("/zoemail-r2-test/".length);
          writeFileSync(join(dir!,digest(key)),bytes,{mode:0o600,flag:"wx"});
        }
        vi.stubEnv("ZOEMAIL_PUBLICATION",undefined);
        const rich = (await call("read", { id })) as unknown as { html: string };
        expect(rich.html).toContain("<p>Hello there</p>");
        expect(rich.html).not.toMatch(/script|tracker/);
        expect(rich).not.toHaveProperty("mime"); expect(rich).not.toHaveProperty("mimeObjectKey");
        const downloads = server.state.reads;
        expect((await call("download", file) as {content:Buffer}).content.toString()).toBe("hello");
        expect(server.state.reads).toBe(downloads);
        expect((await execute(actor,{action:"inquiry.file",projectId,eventId:archivedForm.eventId}) as {content:Buffer}).content.toString()).toBe("hello");
        expect(await submit(actor.tenantId,projectId,actor.identity.userId,archivedForm.input,true)).toEqual({eventId:archivedForm.eventId});
        await expect(submit(actor.tenantId,projectId,actor.identity.userId,{...archivedForm.input,file:{name:"receipt.txt",data:"YmFk"}},true)).rejects.toThrow("DUPLICATE");
        const key = "/zoemail-r2-test/" + message.mimeObjectKey;
        const good = objects.get(key)!;
        objects.delete(key);
        await expect(auditInventory(actor.tenantId)).rejects.toThrow("MAIL_R2_INTEGRITY_FAILURE");
        objects.set(key,new Uint8Array([1,2,3]));
        await expect(call("read",{id})).rejects.toThrow();
        objects.set(key,good);
        writeFileSync(secretFile,JSON.stringify({...r2Config,bucket:"zoemail-r2-other"}));
        await expect(call("read",{id})).rejects.toThrow("MAIL_R2_NAMESPACE_CHANGED");
        writeFileSync(secretFile,JSON.stringify(r2Config));
        expect((await call("read",{id}) as {html:string}).html).toContain("<p>Hello there</p>");
      } finally {
        r2.mockRestore();
        for (const [key,value] of Object.entries(priorEnv)) vi.stubEnv(key,value);
        rmSync(r2Home,{recursive:true,force:true});
      }
      const draftDesign = {
        action: "design.save",
        projectId,
        subject: "A new collection",
        preheader: "See the latest",
        source:
          '<mjml><mj-body background-color="#eff5f2"><mj-section background-color="#103931"><mj-column><mj-text color="#ffffff" font-size="22px">Your brand</mj-text></mj-column></mj-section><mj-section background-color="#ffffff"><mj-column><mj-text font-size="30px" font-weight="bold">A new collection</mj-text><mj-text font-size="16px">Hello {{email}}, discover our latest work.</mj-text><mj-button href="https://example.org" background-color="#04694f">Explore the collection</mj-button></mj-column></mj-section><mj-section><mj-column><mj-text>Our newsletter · <a href="{{unsubscribe}}">Unsubscribe</a></mj-text></mj-column></mj-section></mj-body></mjml>',
      };
      vi.stubEnv("ZOEMAIL_IMAGE_HOSTS", "img.example.org");
      vi.stubEnv(
        "ZOEMAIL_PUBLISHED_MEDIA",
        JSON.stringify({
          [projectId]: {
            ["a".repeat(64)]: "https://img.example.org/logo.png",
            ["b".repeat(64)]: "https://img.example.org/pending.png",
          },
        }),
      );
      const generator = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (url, options) => {
        expect(url).toBe("http://127.0.0.1:3004/api/zoemail");
        const body = JSON.parse(String(options?.body));
        expect(body.projectId).toBe(projectId);
        expect(body.media).toEqual([
          { id: "brand-a", name: "Logo", url: "https://img.example.org/logo.png" },
        ]);
        expect(body).not.toHaveProperty("password");
        return Response.json({
          subject: "Spring",
          preheader: "Studio collection",
          source: body.source
            .replace("Your brand", "Juniper Studio")
            .replace("<mj-column>", '<mj-column><mj-image src="https://img.example.org/logo.png" />'),
        });
      });
      vi.stubEnv("ZOEMAIL_AI_SECRET", "a".repeat(46));
      vi.stubEnv("ZOEMAIL_AI_ENABLED", "1");
      try {
        const proposed = (await studio(actor, {
          action: "design.ai",
          projectId,
          source: draftDesign.source,
          requestId: randomUUID(),
          prompt: "Use Juniper Studio branding",
        })) as Saved;
        expect(proposed.html).toContain("Juniper Studio");
        expect(proposed.html).toContain("https://img.example.org/logo.png");
        draftDesign.source = proposed.source.replace("Juniper Studio", "Juniper Studio · Edited");
        draftDesign.subject = proposed.subject;
        draftDesign.preheader = proposed.preheader;
        generator.mockImplementationOnce(async (_, options) => {
          const prior = JSON.parse(String(options?.body));
          expect(prior.subject).toBe("Spring");
          expect(prior.preheader).toBe("Studio collection");
          expect(prior.source).toContain("Juniper Studio · Edited");
          return Response.json({
            subject: "Spring, revised",
            preheader: prior.preheader,
            source: prior.source,
          });
        });
        const revision = (await studio(actor, {
          ...draftDesign,
          action: "design.ai",
          requestId: randomUUID(),
          prompt: "Update the subject only",
        })) as Saved;
        expect(revision.source).toBe(draftDesign.source);
        draftDesign.subject = revision.subject;
        generator.mockImplementationOnce(async () =>
          Response.json({
            ...draftDesign,
            source: "<mjml><mj-body><mj-raw><script>bad()</script></mj-raw></mj-body></mjml>",
          }),
        );
        await expect(
          studio(actor, {
            ...draftDesign,
            action: "design.ai",
            requestId: randomUUID(),
            prompt: "Keep the brand",
          }),
        ).rejects.toThrow();
      } finally {
        generator.mockRestore();
        vi.stubEnv("ZOEMAIL_AI_ENABLED", "");
        vi.stubEnv("ZOEMAIL_AI_SECRET", "");
      }
      await expect(
        studio(actor, {
          ...draftDesign,
          source: draftDesign.source.replace(
            "<mj-column>",
            '<mj-column><mj-image src="https://img.example.org/other.png" />',
          ),
        }),
      ).rejects.toThrow("HOST_NOT_APPROVED");
      // A reviewed suggestion using the legacy test origin cannot be saved
      // as a published campaign. Use the explicitly approved derivative.
      vi.stubEnv("ZOEMAIL_PUBLICATION","1");
      await expect(studio(actor,draftDesign)).rejects.toThrow("HOST_NOT_APPROVED");
      draftDesign.source = draftDesign.source.replace("https://img.example.org/logo.png",approvedUrl);
      const doc = (await studio(actor, draftDesign)) as Saved;
      expect(doc.html).toContain(approvedUrl);
      const render = () => studio(actor, { ...draftDesign, action: "design.preview" }) as Promise<Saved>;
      const [again, parallel] = await measure("render", () => Promise.all([render(), render()]));
      expect(again.hash).toBe(parallel.hash);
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
      const burst = await measure("form-burst", () =>
        Promise.allSettled(
          Array.from({ length: 8 }, () => submitForm({ ...request, requestKey: randomUUID() })),
        ),
      );
      expect(burst.filter((r) => r.status === "fulfilled")).toHaveLength(6);
      for (const r of burst) if (r.status === "rejected") expect(r.reason.message).toBe("RATE_LIMIT");
      await execute(actor, { action: "form.disable", projectId, formId: form.id });
      await expect(submitForm(request)).rejects.toThrow();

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
      expect(
        (await verifySender(actor.tenantId, sender.id, async (_, value) => [value, value])).verified,
      ).toBe(false);
      await db().mailSender.updateMany({
        where: { tenantId: actor.tenantId, id: sender.id },
        data: { nextCheck: new Date(0) },
      });
      expect((await recheck(actor.tenantId, async (_, value) => [value]))?.verified).toBe(true);
      expect(await recheck(actor.tenantId, async () => [])).toBeUndefined();
      const senderId = sender.id;
      const duplicateKey = { url: "http://127.0.0.1:10000", key: "duplicate", sender: address };
      vi.stubEnv(
        "ZOEMAIL_POSTAL",
        JSON.stringify({ [actor.tenantId]: { transactional: duplicateKey, marketing: duplicateKey } }),
      );
      const sample = {
        id: randomUUID(),
        tenantId: actor.tenantId,
        projectId,
        recipient: request.email,
        channel: "transactional",
        subject: "Admission",
        text: "Test",
      };
      expect(await postal(sample)).toEqual({ status: "failed" });
      vi.stubEnv("ZOEMAIL_POSTAL", JSON.stringify({ [actor.tenantId]: { transactional: duplicateKey } }));
      expect(await postal({ ...sample, sender: "unverified@example.org" })).toEqual({ status: "failed" });
      vi.stubEnv("ZOEMAIL_POSTAL", "");
      vi.stubEnv("ZOEMAIL_UNSUBSCRIBE_SECRET", "x".repeat(50));
      vi.stubEnv("ZOEMAIL_HOOK_SECRET", "y".repeat(50));
      const act = async (action: string, extra: Record<string, unknown> = {}) =>
        campaign(actor, { projectId, action: "campaign." + action, ...extra }) as Promise<Campaign>;
      const create = async (stop = "scheduled",delay=0) => {
        let c = await act("create", {
          senderId,
          designId: doc.id,
          audienceId,
          filter: "",
          budget: 5,
          timezone: "UTC",
          scheduledAt: new Date(Date.now()+delay).toISOString(),
        });
        const campaignId = c.id;
        c = await act("validate", { campaignId });
        await expect(act("approve", { campaignId, confirm: true, artifact: "changed" })).rejects.toThrow(
          "STALE_MESSAGE",
        );
        if (stop === "validated") return c;
        c = await act("approve", { campaignId, confirm: true, artifact: doc.hash });
        if (stop === "approved") return c;
        await expect(act("schedule", { campaignId, approval: "bad" })).rejects.toThrow();
        return act("schedule", { campaignId, approval: c.approval });
      };
      const pre = await create("validated"),
        post = await create("approved");
      const later=await create("approved",600000),secondAutomation=await create("approved",600000);
      const automate=(c:Campaign,confirm=true)=>campaign(actor,{action:"automation.schedule",projectId,
        campaignId:c.id,approval:c.approval,artifact:c.artifact,confirm});
      await expect(automate(later,false)).rejects.toThrow("STALE_MESSAGE");
      await automate(later);
      await expect(automate(later)).rejects.toThrow();
      await expect(automate(secondAutomation)).rejects.toThrow("MAIL_CAPACITY_REACHED");
      await act("cancel",{campaignId:later.id});
      await automate(secondAutomation);
      await act("cancel",{campaignId:secondAutomation.id});
      const mixed = await create();
      const outage = vi
        .spyOn(db(), "$transaction")
        .mockRejectedValueOnce(Error("database temporarily unavailable"));
      try {
        await expect(schedule(actor.tenantId)).rejects.toThrow("database temporarily unavailable");
      } finally {
        outage.mockRestore();
      }
      expect((await db().mailCampaign.findFirstOrThrow({ where: { id: mixed.id } })).status).toBe(
        "scheduled",
      );
      await schedule(actor.tenantId);
      await deliver(actor.tenantId, "marketing", async () => ({
        status: "accepted",
        externalId: "first-accepted",
      }));
      await act("pause", { campaignId: mixed.id });
      expect(
        await deliver(actor.tenantId, "marketing", async () => ({ status: "failed" })),
      ).toBeUndefined();
      await act("resume", { campaignId: mixed.id, approval: mixed.approval });
      await deliver(actor.tenantId, "marketing", async () => ({ status: "failed" }));
      await reconcile(actor.tenantId);
      expect((await db().mailCampaign.findFirstOrThrow({ where: { id: mixed.id } })).status).toBe(
        "partial",
      );
      const firstCampaign = await create();
      const fixturePath = process.env.ZOEMAIL_PASSIVE_FIXTURE;
      const sendRequest = globalThis.fetch;
      const listSpy = vi.spyOn(globalThis, "fetch");
      const calls: string[] = [];
      try {
        vi.stubEnv(
          "ZOEMAIL_LIST_ENGINES",
          JSON.stringify({
            "tenant-a": {
              tenant: "tenant-a",
              user: "fixture",
              token: "fixture",
              database: "a",
              url: "http://127.0.0.1:15001",
              passive: true,
            },
          }),
        );
        if (fixturePath) {
          expect(fixturePath).toMatch(/^\/tmp\/zoemail-list\.[A-Za-z0-9]{8}\/fixture15541$/);
          const config = JSON.parse((await import("node:fs")).readFileSync(fixturePath, "utf8"));
          expect(config.url).toBe("http://127.0.0.1:15541");
          vi.stubEnv("ZOEMAIL_LIST_ENGINES", JSON.stringify({ "tenant-a": config }));
        }
        listSpy.mockImplementation(async (url, opts) => {
          expect(opts?.method).toBe("POST");
          calls.push(new URL(String(url)).pathname);
          if (fixturePath) return sendRequest(url, opts);
          return Response.json({ data: { id: calls.length } });
        });
        const { projectCampaign, listEngine } = await import("../src/projection");
        const projected = await measure("projection", () =>
          projectCampaign(actor.tenantId, firstCampaign.id),
        );
        await projectCampaign(actor.tenantId, firstCampaign.id);
        expect(calls).toEqual(["/api/lists", "/api/subscribers", "/api/subscribers", "/api/campaigns"]);
        if (fixturePath) {
          listSpy.mockRestore();
          const review = (await listEngine(actor.tenantId)("campaigns/" + projected)).data;
          expect(review.name).toBe("Review " + firstCampaign.id);
          expect(review.status).toBe("draft");
          expect(review.body).not.toContain("{{");
        }
      } finally {
        listSpy.mockRestore();
        if (!fixturePath) vi.stubEnv("ZOEMAIL_LIST_ENGINES", "{}");
      }
      const campaignId = firstCampaign.id;
      await act("pause", { campaignId });
      expect(await schedule(actor.tenantId)).toBeUndefined();
      await act("resume", { campaignId, approval: firstCampaign.approval });
      await db().$disconnect();
      const [one, two] = await measure("schedule", () =>
        Promise.all([schedule(actor.tenantId), schedule(actor.tenantId)]),
      );
      expect([one, two].filter(Boolean)).toHaveLength(1);
      const eventId = one ?? two!;
      const queued = await db().mailDelivery.findMany({ where: { eventId } });
      expect(queued).toHaveLength(2);
      const received: Outgoing[] = [];
      await deliver(actor.tenantId, "marketing", async (msg) => {
        received.push(msg);
        const pending = queued.find((q) => q.id !== msg.id)!;
        const token = proof("x".repeat(50), actor.tenantId + "." + pending.id);
        await expect(withdraw(actor.tenantId, pending.id, "bad")).rejects.toThrow();
        await withdraw(actor.tenantId, pending.id, token);
        await withdraw(actor.tenantId, pending.id, token);
        return { status: "accepted", externalId: "mail-1" };
      });
      const revoked = queued.find((q) => q.recipient !== received[0].recipient)!;
      expect(
        await deliver(actor.tenantId, "marketing", async () => ({ status: "failed" })),
      ).toBeUndefined();
      await expect(
        act("approve", { campaignId: pre.id, artifact: doc.hash, confirm: true }),
      ).rejects.toThrow("STALE_MESSAGE");
      await act("cancel", { campaignId: pre.id });
      await act("schedule", { campaignId: post.id, approval: post.approval });
      await act("cancel", { campaignId: post.id });
      expect(received).toHaveLength(1);
      expect(received[0].recipient).not.toBe(revoked.recipient);
      expect(received[0].html).toContain("api/unsubscribe");
      const raw = JSON.stringify({
        timestamp: Date.now() / 1000,
        uuid: "e1",
        event: "MessageSent",
        payload: { message: { message_id: "mail-1", to: received[0].recipient } },
      });
      const time = String(Date.now()),
        signature = proof("y".repeat(50), actor.tenantId + "." + time + "." + raw);
      await expect(webhook(actor.tenantId, raw + " ", time, signature)).rejects.toThrow();
      const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
      vi.stubEnv(
        "ZOEMAIL_POSTAL_PUBLIC_KEY",
        pair.publicKey.export({ format: "pem", type: "spki" }).toString(),
      );
      vi.stubEnv("ZOEMAIL_BUSINESS", actor.tenantId);
      const signed = sign("RSA-SHA256", Buffer.from(raw), pair.privateKey).toString("base64");
      await expect(webhook(actor.tenantId, raw, time, signature)).rejects.toThrow();
      await expect(webhook(actor.tenantId, raw + " ", "", "", signed)).rejects.toThrow();
      await expect(webhook("tenant-b", raw, "", "", signed)).rejects.toThrow();
      const callbacks = await measure("events", () =>
        Promise.all(Array.from({ length: 6 }, () => webhook(actor.tenantId, raw, "", "", signed))),
      );
      expect(callbacks.filter((c) => !c.duplicate)).toHaveLength(1);
      vi.stubEnv("ZOEMAIL_POSTAL_PUBLIC_KEY", "");
      expect(await webhook(actor.tenantId, raw, time, signature)).toEqual({ duplicate: true });
      await reconcile(actor.tenantId);
      const stats = await act("analytics", { campaignId });
      expect(stats).toMatchObject({ accepted: 1, counts: { delivered: 1, suppressed: 1 }, withdrawals: 1 });
      if (fixturePath) {
        const { projectWithdrawal } = await import("../src/projection");
        expect(await projectWithdrawal(actor.tenantId)).toBe(true);
        expect(await projectWithdrawal(actor.tenantId)).toBe(false);
        expect(await db().mailProjection.count({ where: { kind: "subscribers", status: "blocked" } })).toBe(
          1,
        );
        vi.stubEnv("ZOEMAIL_LIST_ENGINES", "{}");
      }
      const secondCampaign = await create();
      expect(secondCampaign.selected).toHaveLength(1);
      await schedule(actor.tenantId);
      let skippedDuringSubmission = false;
      const lost = async () => {
        vi.stubEnv("HOME",dir!);
        vi.stubEnv("ZOEMAIL_R2_ARCHIVE","1");
        try {
          const result = await archiveMailPayloads(actor.tenantId);
          skippedDuringSubmission = result.deferred === 0 && result.archived === 0;
        } finally {
          vi.stubEnv("HOME",priorEnv.HOME);
          vi.stubEnv("ZOEMAIL_R2_ARCHIVE",priorEnv.ZOEMAIL_R2_ARCHIVE);
        }
        throw Error("timeout");
      };
      vi.stubEnv("ZOEMAIL_DELIVERY_ARCHIVE","1");
      expect(await deliver(actor.tenantId, "marketing", lost)).toBe("uncertain");
      vi.stubEnv("ZOEMAIL_DELIVERY_ARCHIVE",undefined);
      expect(skippedDuringSubmission).toBe(true);
      const frozen = await db().mailDeliveryArtifact.findFirstOrThrow({where:{delivery:{channel:"marketing"}}});
      expect(JSON.parse(Buffer.from(frozen.payload!).toString()).mail.unsubscribe).toBeTruthy();
      expect(JSON.parse(Buffer.from(frozen.payload!).toString()).mail.html).toContain(approvedUrl);
      await reconcile(actor.tenantId);
      expect(await deliver(actor.tenantId, "marketing", lost)).toBeUndefined();
      const unknown = await db().mailDelivery.findFirstOrThrow({
        where: { status: "uncertain", channel: "marketing" },
      });
      const late = JSON.stringify({
          uuid: "late",
          event: "MessageSent",
          payload: { message: { message_id: "late1", tag: unknown.id, to: unknown.recipient } },
        }),
        lateTime = String(Date.now());
      await webhook(
        actor.tenantId,
        late,
        lateTime,
        proof("y".repeat(50), actor.tenantId + "." + lateTime + "." + late),
      );
      expect(await act("analytics", { campaignId: secondCampaign.id })).toMatchObject({
        accepted: 1,
        attempts: 1,
        counts: { delivered: 1 },
      });
      await expect(
        campaign(
          { ...actor, tenantId: "tenant-b" },
          { action: "campaign.analytics", projectId, campaignId },
        ),
      ).rejects.toThrow();
      // Terminate a worker after durable registration, then resume from an independent process.
      const durable = await create();
      const envelopes: Record<string, unknown>[] = [];
      const sink = createServer(async (req, res) => {
        const bytes: Buffer[] = [];
        for await (const chunk of req) bytes.push(chunk);
        if (req.url !== "/api/v1/send/message" || req.headers["x-server-api-key"] !== "fixture") {
          res.writeHead(403);
          res.end();
          return;
        }
        envelopes.push(JSON.parse(Buffer.concat(bytes).toString()));
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ status: "success", data: { message_id: "sink-01" } }));
      });
      sink.listen(0, "127.0.0.1");
      await once(sink, "listening");
      const port = (sink.address() as AddressInfo).port;
      const runWorker = async (send: boolean, until: () => Promise<boolean>) => {
        const child = spawn(process.execPath, ["--import", "tsx", "src/worker.ts"], {
          env: {
            ...process.env,
            NODE_ENV: "test",
            ZOEMAIL_LANE: "marketing",
            ZOEMAIL_BUSINESS: actor.tenantId,
            ZOEMAIL_APPROVED_RECIPIENTS: "visitor@example.org,second@example.org",
            ZOEMAIL_POSTAL: send
              ? JSON.stringify({
                  "tenant-a": { marketing: { key: "fixture", url: "http://127.0.0.1:" + port } },
                })
              : "",
          },
          stdio: "inherit",
        });
        const closed = once(child, "close");
        try {
          await vi.waitFor(
            async () => {
              expect(child.exitCode).toBeNull();
              expect(await until()).toBe(true);
            },
            { timeout: 14000, interval: 150 },
          );
        } finally {
          child.kill(send ? "SIGTERM" : "SIGKILL");
          const guard = setTimeout(() => child.kill("SIGKILL"), 18000);
          try {
            const exit = await closed;
            if (send) expect(exit[0]).toBe(0);
            else expect(exit[1]).toBe("SIGKILL");
          } finally {
            clearTimeout(guard);
          }
        }
      };
      const hasStatus = async (status: string) =>
        !!(await db().mailCampaign.findFirst({ where: { id: durable.id, status } }));
      try {
        await runWorker(false, () => hasStatus("queued"));
        expect(envelopes).toHaveLength(0);
        await runWorker(true, () => hasStatus("completed"));
        expect(envelopes).toHaveLength(1);
        expect(envelopes[0]).toMatchObject({
          from: address,
          to: [received[0].recipient],
          subject: doc.subject,
        });
        expect(String(envelopes[0].html_body)).toContain("api/unsubscribe");
        const bounce = JSON.stringify({
          uuid: "e2",
          event: "MessageBounced",
          payload: { original_message: { message_id: "sink-01", to: received[0].recipient } },
        });
        const at = String(Date.now());
        await webhook(
          actor.tenantId,
          bounce,
          at,
          proof("y".repeat(50), actor.tenantId + "." + at + "." + bounce),
        );
        expect(await hasStatus("failed")).toBe(true);
        expect(await db().mailMembership.count({ where: { audienceId } })).toBe(0);
        await expect(create()).rejects.toThrow("MAIL_CAPACITY_REACHED");
      } finally {
        sink.closeAllConnections();
        sink.close();
      }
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
      const { draftId } = (await call("draft", { ...send, action: "draft" })) as { draftId: string };
      await expect(call("mirror", { id: draftId })).rejects.toThrow();
      await call("draft", { ...send, bcc: "", draftId, action: "draft" });
      await call("mirror", { id: draftId });
      await call("mirror", { id: draftId });
      expect(server.state.appends).toBe(1);
      expect(server.state.draft).toContain("Subject: A response");
      await call("draft", { ...send, bcc: "", draftId, action: "draft", subject: "Changed" });
      await expect(call("mirror", { id: draftId })).rejects.toThrow("DUPLICATE");
      expect(server.state.appends).toBe(1);
      expect((await snapshot(actor, { folder: "$local/drafts" })).letters).toHaveLength(1);
      await expect(call("send", { ...send, from: "forged@example.org" })).rejects.toThrow();
      const accepted = server.state.accepted;
      const race = await measure("send", () =>
        Promise.allSettled([call("send", send), call("send", send)]),
      );
      expect(
        race.some((r) => r.status === "fulfilled" && (r.value as { status: string }).status === "accepted"),
      ).toBe(true);
      for (const r of race) if (r.status === "rejected") expect(r.reason.message).toBe("BUSY");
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
      await measure("two-mailboxes", () =>
        Promise.all([call("sync"), execute(actor, { action: "sync", boxId: second.id })]),
      );
      await expect(
        execute({ ...actor, tenantId: "tenant-b" }, { ...file, action: "download", boxId }),
      ).rejects.toThrow();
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
    85000,
  );
});
