import { catalog as currentCatalog, publicationId, publish } from "./publication";
import {mailManualStudioEnabled,mailAiGateway,mailAiServicePath} from "@zoeskoul/app-config/mail";
import {attestMailRuntime} from "./runtime";
import {stagingStudioActionEnabled} from "./runtimePolicy";
import { bounded } from "./provider";
import {readBoundedRequestBody} from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import { reviewProposal, mailDesignLimits, mailDesignStarter, mailUnsubscribeToken, parseMailAiRequest } from "@zoeskoul/platform-server/mail/sdk";
import { randomUUID } from "node:crypto";
import mjml from "mjml";
import { convert } from "html-to-text";
import { contactEmail, identifier } from "@zoeskoul/platform-server/mail/contracts";
import { growth } from "@zoeskoul/platform-server/mail/policy";
import { db, local, type Actor } from "./store";
import { projectAccess, storageUsed } from "./applications";
import { digest, need } from "./provider";
import { header, id, str, type Input } from "./input";

type Design = { subject: string; preheader: string; source: string };
export function artifact(doc: Design & { html: string; text: string }) {
  return digest(
    JSON.stringify(["mjml-4.18.0", doc.subject, doc.preheader, doc.source, doc.html, doc.text]),
  );
}
function approvedImage(value: unknown): value is string {
  if (typeof value !== "string" || value.length>2048 || !/^(?:https:\/\/)[a-z0-9.-]+\/[^\s"<>?#\\]*$/.test(value)) return false;
  if (publicationId(value)) return true;
  if (process.env.NODE_ENV !== "test") return false;
  try {
    return !!process.env.ZOEMAIL_IMAGE_HOSTS?.split(",").includes(new URL(value).hostname);
  } catch {
    return false;
  }
}
export function compile(input: Input) {
  const subject = header(input.subject, mailDesignLimits.subject),
    preheader = header(input.preheader, mailDesignLimits.preheader),
    source = str(input.source, mailDesignLimits.source).trim();
  need(subject.trim() && source.startsWith("<mjml>") && source.endsWith("</mjml>"));
  // No raw HTML extension, custom fonts, includes, arbitrary CSS, external entities or JS.
  need(
    !/<!|<\?|\son\w+\s*=|\s(?:style|srcset|background-url|css-class)\s*=|url\s*\(|javascript:|data:|@import|\\|&#|&colon;|<(?!\/?(?:mjml\b|mj-(?:body|section|column|wrapper|spacer|divider|text|button|image|group|hero)\b|(?:strong|em|b|i|span|br|p|u|a)\b))/i.test(
      source,
    ),
  );
  need((source.match(/</g) ?? []).length <= 600);
  for (const tag of source.match(/<[^>]*>/g) ?? []) {
    need(/^<\/?[a-z-]+(?:\s+[a-z-]+\s*=\s*"[^"<>]*")*\s*\/?\s*>$/.test(tag));
    for (const [, k, v] of tag.matchAll(/([a-z-]+)\s*=\s*"([^"]*)"/g)) {
      if (k === "href" || k === "src") {
        if(k==="href" && v===mailUnsubscribeToken && /^<(?:a|mj-button)\b/.test(tag))continue;
        const url = new URL(v);
        need(url.protocol === "https:" && !url.username && !url.password && !v.includes("{{"));
        if (k === "src") need(approvedImage(v), "HOST_NOT_APPROVED");
      } else
        need(
          /^[a-zA-Z0-9#%., _()!-]{0,150}$/.test(v) &&
            !/^(?:on|src|href|background-url|style|css-class)/.test(k),
        );
    }
  }
  const escape = preheader.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const result = mjml(
    source.replace("<mjml>", "<mjml><mj-head><mj-preview>" + escape + "</mj-preview></mj-head>"),
    { validationLevel: "strict", ignoreIncludes: true, fonts: {} } as Parameters<typeof mjml>[1],
  );
  const html = result.html;
  need(html.length < 350000 && !/<(?:script|object|iframe|embed|form|svg)\b|\son\w+\s*=/i.test(html));
  const text = convert(html, {
    wordwrap: false,
    limits: { maxInputLength: 350000, maxDepth: 60, maxChildNodes: 3000 },
    selectors: [{ selector: "img", format: "skip" }],
  });
  const doc = { subject, preheader, source, html, text };
  return { ...doc, hash: artifact(doc), bytes: Buffer.byteLength(JSON.stringify(doc)) };
}
export async function requirePublishedMedia(
  tx: import("./store").Tx,
  tenantId: string,
  projectId: string,
  owner: string,
  source: string,
) {
  const refs = Array.from(source.matchAll(/\ssrc\s*=\s*"([^"]*)"/g), (m) => m[1]);
  if (!refs.length) return;
  const available = new Set(
    (await publishedMedia(tx, tenantId, projectId, owner, refs)).map((item) => item.url),
  );
  need(
    refs.every((url) => available.has(url)),
    "HOST_NOT_APPROVED",
  );
}
export const studio = bounded(2, performStudio);
async function performStudio(actor: Actor, input: Input) {
  const hosted=mailManualStudioEnabled();
  if(hosted){
    await attestMailRuntime(actor.tenantId);
    need(stagingStudioActionEnabled(input.action),"MAIL_DISABLED");
  }else local();
  const tenantId = actor.tenantId,
    projectId = identifier(input.projectId),
    scope = { tenantId, projectId };
  const access = () => db().$transaction((tx) => projectAccess(tx, actor, projectId, "mail.studio"));
  const ctx = await access();
  if (input.action === "design.reviewImage" || input.action === "design.publishImage") return publish(actor, projectId, input);
  if (input.action === "design.ai" || input.action === "assistant.plan") {
    const plan = input.action === "assistant.plan";
    const gateway=mailAiGateway();
    need(gateway,"MAIL_DISABLED");
    const signal=AbortSignal.timeout(90000);
    const payload=parseMailAiRequest({
      projectId,
      identity:{userId:actor.identity.userId,authority:actor.identity.authority},
      requestId:id(input.requestId),
      prompt:str(input.prompt,mailDesignLimits.prompt),
      plan,
      ...(plan?{}:{
        subject:header(input.subject??mailDesignStarter.subject,mailDesignLimits.subject),
        preheader:header(input.preheader??mailDesignStarter.preheader,mailDesignLimits.preheader),
        source:str(input.source??mailDesignStarter.source,mailDesignLimits.source),
        media:await db().$transaction((tx)=>publishedMedia(tx,tenantId,projectId,ctx.userId)),
      }),
    });
    const body=JSON.stringify(payload);
    need(Buffer.byteLength(body)<=mailDesignLimits.wireBytes,"TOO_LARGE");
    const r=await fetch(gateway.origin+mailAiServicePath,{
      method:"POST",redirect:"error",signal,
      headers:{"x-zoemail-ai":gateway.secret,"x-zoemail-project":projectId,"Content-Type":"application/json"},body,
    });
    need(r.ok, "MAIL_POLICY_UNAVAILABLE");
    const bytes=await readBoundedRequestBody(r,mailDesignLimits.wireBytes,{signal});
    need(bytes,"TOO_LARGE");
    const proposed=JSON.parse(Buffer.from(bytes).toString());
    if (plan) {
      await access();
      return reviewProposal(proposed.action, proposed.fields);
    }
    need(proposed && Object.keys(proposed).sort().join(",")==="preheader,source,subject");
    input = {
      action: "design.preview",
      projectId,
      subject: proposed.subject,
      preheader: proposed.preheader,
      source: proposed.source,
    };
  }
  const doc = input.action === "design.save" || input.action === "design.preview" ? compile(input) : null;
  return db().$transaction(async (tx) => {
    const auth = await projectAccess(tx, actor, projectId, "mail.studio");
    if (input.action === "design.media") {
      return publishedMedia(tx, tenantId, projectId, ctx.userId);
    }
    if (input.action === "design.list")
      return tx.mailDesign.findMany({
        where: scope,
        orderBy: { createdAt: "desc" },
        take: 75,
        select: { id: true, series: true, subject: true, revision: true, hash: true },
      });
    if (doc) {
      await requirePublishedMedia(tx, tenantId, projectId, auth.userId, doc.source);
      if (input.action === "design.preview") return doc;
      const series = input.series ? id(input.series) : randomUUID();
      const last = await tx.mailDesign.findFirst({
        where: { ...scope, series },
        orderBy: { revision: "desc" },
      });
      if (input.series) need(last && last.id === input.parent, "STALE_MESSAGE");
      if (last?.hash === doc.hash) return last;
      growth(auth, "storageBytes", await storageUsed(tx, tenantId), doc.bytes);
      return tx.mailDesign.create({
        data: { ...scope, ...doc, series, actor: auth.userId, revision: (last?.revision ?? 0) + 1 },
      });
    }
    const design = await tx.mailDesign.findFirstOrThrow({ where: { ...scope, id: id(input.designId) } });
    need(artifact(design) === design.hash, "STALE_MESSAGE");
    if (input.action === "design.get") {
      if(hosted)await requirePublishedMedia(tx,tenantId,projectId,auth.userId,design.source);
      return design;
    }
    need(input.action === "design.test" && input.hash === design.hash);
    await requirePublishedMedia(tx, tenantId, projectId, auth.userId, design.source);
    const recipient = contactEmail(input.recipient);
    need(process.env.ZOEMAIL_APPROVED_RECIPIENTS?.split(",").includes(recipient), "SEND_DISABLED");
    const requestKey = id(input.requestId);
    const event = await tx.mailEvent.create({
      data: {
        ...scope,
        actorId: auth.userId,
        approvalRef: design.id,
        requestKey,
        operation: "mail.design.test",
        purpose: "test",
        source: "manual",
        fingerprint: design.hash,
      },
    });
    return tx.mailDelivery.create({
      data: { tenantId, eventId: event.id, channel: "transactional", recipient, purpose: "test" },
    });
  });
}

export type Saved = import("@zoeskoul/db").Prisma.MailDesignGetPayload<{}>;

async function publishedMedia(
  tx: import("./store").Tx,
  tenantId: string,
  projectId: string,
  owner: string,
  refs?: string[],
) {
  // Staging must not treat an operator URL mapping as publication authority.
  if(process.env.NODE_ENV !== "test" || process.env.ZOEMAIL_PUBLICATION === "1") return currentCatalog(tx,tenantId,projectId,owner,refs);
  const catalog: Record<string, string> =
    JSON.parse(process.env.ZOEMAIL_PUBLISHED_MEDIA ?? "{}")[projectId] ?? {};
  const hashes = Object.keys(catalog).filter((sha) => !refs || refs.includes(catalog[sha]));
  if (!hashes.length) return [];
  const assets = await tx.$queryRaw<
    { id: string; name: string; sha: string }[]
  >`SELECT * FROM public.mail_media(${tenantId},${projectId},${owner},${hashes}::text[])`;
  return (refs ? assets : assets.slice(0, mailDesignLimits.media)).flatMap((a) => {
    const url = catalog[a.sha];
    return approvedImage(url) ? [{ id: a.id, name: a.name, url }] : [];
  });
}
