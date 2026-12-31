import { it, expect, vi } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { runZoeProjectAgent, zoeProjectAgentResponseSchema } from "../../../tests/agentFixture";
import { enabledMailProposals } from "./zoeProjectAgentLoop";
import { reviewProposal } from "@zoeskoul/platform-server/mail/sdk";
it("generates a review-only native form and binds the proposed website to its stable ID", async () => {
  vi.stubEnv("ZOEMAIL_AI_ENABLED", "0");
  try {
    expect(enabledMailProposals()).toBe(false);
    expect(zoeProjectAgentResponseSchema().properties.kind.enum).not.toContain("mail_prepare");
    vi.stubEnv("ZOEMAIL_AI_ENABLED", "1");
    vi.stubEnv("ZOEMAIL_GATEWAY_SECRET", "x".repeat(50));
    const fields = {
      title: "Homepage",
      kind: "inquiry",
      reply: true,
      template: "{{email}} wrote {{message}}",
    };
    const empty = {
      query: "",
      path: "",
      prefix: "",
      offset: 0,
      limit: 0,
      summary: "",
      edits: [],
      patches: [],
      reads: [],
    };
    let formId = "";
    const result = await runZoeProjectAgent({
      mailProposalsEnabled:enabledMailProposals(),
      workspace: {
        version: 2,
        language: "web",
        nodes: [
          {
            id: "home",
            kind: "file",
            name: "index.tsx",
            parentId: null,
            content: "export default function Home(){return null}",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      } as import("@zoeskoul/learner-workspace/ide/types").WorkspaceStateV2,
      userRequest: "Add a native inquiry form",
      conversation: [],
      system: "Implement",
      project: { title: "Shop", stackId: "react-v1", sourceVersion: 1, activePath: null },
      maxSteps: 4,
      generate: async (request, step) => {
        if (step === 0)
          return { text: JSON.stringify({ ...empty, kind: "read", path: "index.tsx", limit: 24000 }) };
        if (step === 1)
          return {
            text: JSON.stringify({
              ...empty,
              kind: "mail_prepare",
              path: "form.save",
              query: JSON.stringify(fields),
            }),
          };
        if (step > 2) throw Error("Unexpected extra generation step");
        expect(request.user).toContain("requiresHumanReview");
        expect(request.user).not.toContain("x".repeat(50));
        formId = request.user.match(/formId[^a-z0-9]{1,12}([a-f0-9-]{36})/)?.[1] ?? "";
        expect(formId).toHaveLength(36);
        const content = readFileSync(
          new URL("../../../../zoemail/tests/contact.html", import.meta.url),
          "utf8",
        ).replace("FORM_ID", formId);
        return {
          text: JSON.stringify({
            ...empty,
            kind: "propose",
            summary: "Review and activate the form in ZoeMail.",
            edits: [{ path: "contact.html", content, create: true }],
          }),
        };
      },
    });
    const html = JSON.parse(result.text).edits[0].content;
    expect(html).toContain(formId);
    expect(html).not.toMatch(/password|smtp|imap|x-zoemail|api-key/i);
    const dir = process.env.ZOEMAIL_SITE_FIXTURE;
    if (dir) {
      expect(dir).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
      writeFileSync(
        dir + "/site.json",
        JSON.stringify({ html, proposal: reviewProposal("form.save", { ...fields, formId }) }),
        { flag: "wx", mode: 0o600 },
      );
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it.skipIf(process.env.ZOEMAIL_CHECK_PRICING !== "1")(
  "requires a currently approved canonical text policy before operator AI acceptance",
  async () => {
    const { deriveLocalProjectTextPolicy, LOCAL_PROJECT_TEXT_CANDIDATE } =
      await import("./v1LocalProjectTextBilling");
    expect(
      deriveLocalProjectTextPolicy(LOCAL_PROJECT_TEXT_CANDIDATE, new Date()).pricingVersionId,
    ).toBeTruthy();
  },
);
