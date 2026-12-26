import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveEmailSenderSettings } from "@zoeskoul/platform-server/email/senderConfig";
import { resolveTransactionalEmailSender, sendTransactionalEmail } from "@zoeskoul/platform-server/email/transactionalEmail";
import { generationCompletionEmailContent } from "./zoeGenerationCompletionEmail";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const defaults = { BREVO_FROM_EMAIL: "shared@example.test", BREVO_FROM_NAME: "Zoe", EMAIL_FROM: "legacy@example.test" };
const sender = { email: "shared@example.test", name: "Zoe" };
const base = { to: "owner@example.test", sender, subject: "Complete", textContent: "Complete", htmlContent: "<p>Complete</p>" };
const origin = "https://build.zoeskoul.com";

describe("shared Zoe transactional sender", () => {
  it("keeps welcome and invitation identities and overrides unchanged", () => {
    expect(resolveEmailSenderSettings("welcome", { ...defaults, BREVO_WELCOME_FROM_EMAIL: "welcome@example.test" })).toEqual({ from: "welcome@example.test", name: "Zoe", defaultName: "ZoeSkoul" });
    expect(resolveEmailSenderSettings("classroom-invite", { ...defaults, BREVO_INVITE_FROM_NAME: "Invites" })).toEqual({ from: defaults.BREVO_FROM_EMAIL, name: "Invites", defaultName: "ZoeSkoul" });
  });
  it("uses the same verified sender for generation completion without borrowing purpose overrides", () => {
    expect(resolveEmailSenderSettings("generation-completion", { ...defaults, BREVO_WELCOME_FROM_EMAIL: "welcome@example.test", BREVO_INVITE_FROM_NAME: "Invites" })).toEqual({ from: defaults.BREVO_FROM_EMAIL, name: "Zoe", defaultName: "ZoeBuild" });
    expect(resolveTransactionalEmailSender(resolveEmailSenderSettings("generation-completion", { EMAIL_FROM: "legacy@example.test" }))).toEqual({ email: "legacy@example.test", name: "ZoeBuild" });
    expect(resolveTransactionalEmailSender(resolveEmailSenderSettings("generation-completion", {}))).toBeNull();
  });
  it("does not dispatch without a configured key", async () => {
    vi.stubEnv("BREVO_API_KEY", ""); const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    expect(await sendTransactionalEmail(base)).toEqual({ delivered: false, provider: "manual", reason: "not_configured" });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uses the unchanged Brevo transport and requires a message receipt", async () => {
    vi.stubEnv("BREVO_API_KEY", "fixture-key");
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ messageId: "fixture-id" })).mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", fetcher);
    expect(await sendTransactionalEmail(base)).toEqual({ delivered: true, provider: "brevo", messageId: "fixture-id" });
    expect(fetcher).toHaveBeenCalledWith("https://api.brevo.com/v3/smtp/email", expect.objectContaining({ method: "POST", body: JSON.stringify({ sender, to: [{ email: base.to }], subject: base.subject, textContent: base.textContent, htmlContent: base.htmlContent }) }));
    expect(await sendTransactionalEmail(base)).toMatchObject({ delivered: false, reason: "provider_error" });
  });
});

describe("generation completion message content", () => {
  it.each(["succeeded", "failed", "canceled"] as const)("renders an outcome-specific message for %s with a canonical project link", (outcome) => {
    const result = generationCompletionEmailContent({ outcome, projectId: "project_123", origin });
    expect(result.textContent).toContain(`${origin}/en/projects/project_123`);
    expect(result.htmlContent).toContain(`href="${origin}/en/projects/project_123"`);
    expect(result.textContent).toContain("You requested an email");
    expect(result.subject).toContain(outcome === "succeeded" ? "is complete" : outcome === "failed" ? "could not complete" : "has stopped");
  });
  it("rejects a project ID that could change the link destination", () => {
    expect(() => generationCompletionEmailContent({ outcome: "succeeded", projectId: "../other", origin })).toThrow("GENERATION_EMAIL_PROJECT_INVALID");
  });
});
