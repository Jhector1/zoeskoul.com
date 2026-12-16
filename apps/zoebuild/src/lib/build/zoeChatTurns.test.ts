import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { makeZoeChatTurn } from "./zoeChatTurns";

const shell = new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url);
const component = new URL("../../app/[locale]/projects/[buildProjectId]/ZoeAssistantMessage.tsx", import.meta.url);
const css = new URL("../../app/[locale]/projects/[buildProjectId]/ZoeAssistantMessage.module.css", import.meta.url);

describe("E17J real chat roles and readable right-side user bubbles", () => {
  it("keeps user text exactly as entered without adding a visible role prefix", () => {
    expect(makeZoeChatTurn("user", "Update the hero text")).toEqual({role:"user",text:"Update the hero text"});
    expect(makeZoeChatTurn("assistant", "You: is literal text")).toEqual({role:"assistant",text:"You: is literal text"});
  });
  it("assigns chat roles structurally and does not show a You label", () => {
    const source = readFileSync(shell, "utf8");
    // E17K records each turn through a central helper, which then creates the
    // structured role. Assert the actual role-carrying callsites, not an
    // obsolete direct factory call that no longer appears in this component.
    expect(source).not.toContain('recordChatTurn("user",');
    expect(readFileSync(new URL("./zoeGenerationSubmission.ts",import.meta.url),"utf8")).toContain('role:"user" as const,text:p.prompt');
    expect(source).toContain('recordChatTurn("assistant",');
    expect(source).toMatch(/makeZoeChatTurn\(\s*role\s*,\s*text\s*\)/);
    expect(source).toMatch(/clientTurnId\s*:\s*crypto\.randomUUID\(\)/);
    expect(source).toContain('role={message.role}');
    expect(source).not.toContain('`You: ${submission.prompt');
    expect(source).not.toContain("isZoeUserTurn");
  });
  it("animates only a locally recorded reply and clears that identity before history restoration", () => {
    const source = readFileSync(shell, "utf8");
    expect(source).toContain("useState<{projectId:string; turnId:string}|null>(null)");
    expect(source).toContain('setLiveChatReply(role === "assistant" && turn.clientTurnId');
    expect(source).toContain("liveChatReply?.projectId === props.project.buildProjectId");
    expect(source).toContain("liveChatReply.turnId === message.clientTurnId");
    expect(source).toMatch(/historyRestoreInFlightRef\.current = true;\s*setLiveChatReply\(null\);/);
    expect(source).not.toContain('animate={message.role === "assistant" && index === messages.length - 1}');
  });
  it("renders user messages literally on the right while preserving shared Markdown for assistant replies", () => {
    const source = readFileSync(component, "utf8");
    expect(source).toContain('if (role === "user")');
    expect(source).toContain('data-chat-role="user"');
    expect(source).toContain('data-chat-role="assistant"');
    expect(source).toContain('<span className={styles.userText}>{message}</span>');
    expect(source).toContain('<MathMarkdown content={typing ? message.slice(0, length) : message}');
    expect(source).toContain('role === "assistant"');
    expect(source).toContain('aria-label={typing ? message : undefined}');
  });
  it("right-aligns subtle user bubbles without styling preview or generated storefront", () => {
    const source = readFileSync(css, "utf8");
    const user = source.match(/\.bubble\.userBubble\s*\{([^}]+)\}/)?.[1];
    const darkUser = source.match(/:global\(\.dark\)\s*\.bubble\.userBubble\s*\{([^}]+)\}/)?.[1];
    const assistant = source.match(/\.bubble\.assistantBubble\s*\{([^}]+)\}/)?.[1];
    // Right alignment is the invariant; compact vertical spacing may change.
    expect(user).toMatch(/margin:\s*\d+px\s+0\s+\d+px\s+auto\s*;/);
    expect(user).toContain('width: fit-content');
    expect(user).toContain('min-width: 0');
    expect(user).toContain('max-width: min(84%, 32rem)');
    expect(user).toContain('background: #e0eee4');
    expect(user).toContain('border: 0');
    expect(user).toContain('box-shadow: none');
    expect(user).toContain('overflow-wrap: anywhere');
    expect(darkUser).toContain('background: #233a2c');
    expect(darkUser).toContain('border-color: #365640');
    expect(assistant).toMatch(/margin:\s*\d+px\s+auto\s+\d+px\s+0\s*;/);
    expect(assistant).toContain('box-shadow: none');
    expect(assistant).toContain('background: transparent');
    expect(assistant).toContain('border: 0');
    expect(source.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/(?:^|[,}])\s*iframe\s*[{,.#:>]/m);
  });
});
