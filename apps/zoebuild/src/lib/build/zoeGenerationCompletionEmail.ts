import "server-only";
import { resolveEmailSenderSettings } from "@zoeskoul/platform-server/email/senderConfig";
import { escapeEmailHtml, resolveTransactionalEmailSender, sendTransactionalEmail } from "@zoeskoul/platform-server/email/transactionalEmail";
import { resolveZoeBuildOrigins } from "@/lib/appOrigins";

/** Delivery content only. The durable, owner-authorized opt-in journal must
 * decide when to call this function. A submitted/admitted command is NOT a
 * completed generation. Never include a prompt, provider error or credentials. */
export type ZoeGenerationCompletionOutcome = "succeeded" | "failed" | "canceled";

export function generationCompletionEmailContent(input: {
  outcome: ZoeGenerationCompletionOutcome;
  projectId: string;
  origin: string;
}) {
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(input.projectId)) throw Error("GENERATION_EMAIL_PROJECT_INVALID");
  const projectUrl = new URL(`/en/projects/${input.projectId}`, input.origin);
  if (projectUrl.protocol !== "https:" && projectUrl.protocol !== "http:") throw Error("GENERATION_EMAIL_ORIGIN_INVALID");
  const copy = {
    succeeded: { subject: "Your ZoeBuild request is complete", body: "Zoé has finished processing your request. Open your project to review the result." },
    failed: { subject: "Your ZoeBuild request could not complete", body: "Zoé could not finish this request. Open your project to review its current state and available recovery options." },
    canceled: { subject: "Your ZoeBuild request has stopped", body: "This request has stopped. Open your project to review your current work and any saved draft." },
  }[input.outcome];
  const notice = "You requested an email for this generation.";
  const url = projectUrl.toString();
  return {
    subject: copy.subject,
    textContent: [copy.subject, "", copy.body, "", `Open project: ${url}`, "", notice].join("\n"),
    htmlContent: `<div style="font-family:Arial,sans-serif;line-height:1.55;color:#111827"><h2>${escapeEmailHtml(copy.subject)}</h2><p>${escapeEmailHtml(copy.body)}</p><p><a href="${escapeEmailHtml(url)}">Open project</a></p><p>${escapeEmailHtml(notice)}</p></div>`,
  };
}

/** Called only by the durable delivery worker after rechecking the
 * current project owner, verified mailbox and explicit per-operation consent. */
export async function sendZoeGenerationCompletionEmail(input: {
  verifiedEmail: string;
  projectId: string;
  outcome: ZoeGenerationCompletionOutcome;
}) {
  return sendTransactionalEmail({
    to: input.verifiedEmail,
    signal: AbortSignal.timeout(15_000),
    sender: resolveTransactionalEmailSender(resolveEmailSenderSettings("generation-completion", process.env)),
    ...generationCompletionEmailContent({ ...input, origin: resolveZoeBuildOrigins().zoebuildOrigin }),
  });
}
