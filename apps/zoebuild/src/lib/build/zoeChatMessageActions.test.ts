import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {chatDraftForTurn} from "./zoeChatMessageActions";
import {makeZoeChatTurn} from "./zoeChatTurns";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const base = "../../app/[locale]/projects/[buildProjectId]/";

describe("UI4 message actions", () => {
  it("reuses the selected user turn or the preceding user prompt, not assistant output", () => {
    const turns = [makeZoeChatTurn("user", "First"), makeZoeChatTurn("assistant", "Answer"), makeZoeChatTurn("user", "Second")];
    expect(chatDraftForTurn(turns, 0)).toEqual({text:"First", reattachMedia:false});
    expect(chatDraftForTurn(turns, 1)).toEqual({text:"First", reattachMedia:false});
    expect(chatDraftForTurn(turns, 2)).toEqual({text:"Second", reattachMedia:false});
  });
  it("requires explicit media reattachment and refuses media-only replay", () => {
    expect(chatDraftForTurn([makeZoeChatTurn("user", "Use this · 2 attachment(s)")],0)).toEqual({text:"Use this",reattachMedia:true});
    expect(chatDraftForTurn([makeZoeChatTurn("user", "(media attached) · 1 attachment(s)")],0)).toBeNull();
  });
  it("rejects absent or out-of-range prompts", () => {
    const turns = [makeZoeChatTurn("assistant", "Hello")];
    for (const index of [-1,0,1,0.5,NaN]) expect(chatDraftForTurn(turns,index)).toBeNull();
  });
  it("routes draft reuse through the existing composer without auto-submission", () => {
    const shell = read(base+"ProjectBuilderShell.tsx");
    const composer = read("../../components/builder/ZoeBuildPromptComposer.tsx");
    expect(shell).toContain("messageDraft={messageDraft}");
    expect(shell).toContain("onPrompt={(submission, accept) => planChange(submission, false, accept)}");
    expect(composer).toContain("setValue(draft.text)");
    expect(composer).toContain("recording || files.length || value.trim()");
    expect(composer).toContain("Reattach the original media");
  });
  it("uses the canonical Zoéskoul Tooltip for every icon-only message action", () => {
    const actions = read(base+"ZoeChatMessageActions.tsx");
    expect(actions).toContain('import Tooltip from "@zoeskoul/learner-workspace/ui/Tooltip"');
    expect(actions).toMatch(/<Tooltip tip="Copy message" side="top">\s*<button[^>]*aria-label="Copy message"/);
    expect(actions).toMatch(/<Tooltip tip=\{reuseLabel\} side="top">\s*<button[^>]*aria-label=\{reuseLabel\}/);
    expect(actions).toMatch(/<Tooltip tip="More actions" side="top">\s*<button[^>]*aria-label="More message actions"/);
    expect(actions.match(/<Tooltip\s/g)).toHaveLength(3);
    expect(actions).not.toMatch(/\btitle\s*=/);
  });
  it("opens version history, never issues a restore from a chat turn", () => {
    const actions = read(base+"ZoeChatMessageActions.tsx");
    const history = read(base+"ProjectRevisionHistory.tsx");
    expect(actions).toContain("onOpenHistory()");
    expect(actions).toContain("navigator.clipboard.writeText(message)");
    expect(actions).not.toContain("fetch(");
    expect(history).toContain("setExpanded(true)");
    expect(history).toContain("pendingAction.pageKey!==pageKey");
    expect(history).toContain('if (kind === "switch") void restoreVersion(version)');
    expect(history).toContain("restoreVersion:version");
  });
});
