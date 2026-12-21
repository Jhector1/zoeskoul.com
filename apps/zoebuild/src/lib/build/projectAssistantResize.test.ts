import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {
  clampZoeChatWidth,zoeChatWidthLimit,
  ZOE_CHAT_DESKTOP_MIN_WIDTH,ZOE_CHAT_MIN_WIDTH,ZOE_STAGE_MIN_WIDTH,
} from "./projectAssistantResize";

describe("resizable canonical Zoé workspace",()=>{
  it("reaches both edges with a small recoverable strip, not a 760px cap",()=>{
    expect(clampZoeChatWidth(0,1200)).toBe(72);
    expect(clampZoeChatWidth(4000,1200)).toBe(1120);
    expect(clampZoeChatWidth(4000,2000)).toBe(1920);
    expect(zoeChatWidthLimit(1700)).toBe(1620);
    expect(ZOE_CHAT_MIN_WIDTH).toBe(72);
    expect(ZOE_STAGE_MIN_WIDTH).toBe(72);
    expect(ZOE_CHAT_DESKTOP_MIN_WIDTH).toBe(600);
  });
  it("resists invalid saved sizes, small screens and zero widths",()=>{
    expect(clampZoeChatWidth(Number.NaN,1200)).toBe(400);
    expect(clampZoeChatWidth(-1000,1200)).toBe(72);
    expect(clampZoeChatWidth(Number.POSITIVE_INFINITY,1200)).toBe(400);
    expect(clampZoeChatWidth(500,500)).toBe(420);
    expect(clampZoeChatWidth(500,0)).toBe(72);
  });
  it("measures the project frame and keeps existing FullIDE intact",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const css=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShellResize.module.css",import.meta.url),"utf8");
    expect(shell).toContain('ref={chatFrameRef}');
    expect(shell).toContain('className={`zb-project-frame ${resizeStyles.frame}`}');
    expect(shell).toContain('ResizeObserver(applyFrameSize)');
    expect(shell).toContain('measuredFrameWidth()');
    expect(shell).toContain('role="separator"');
    expect(shell).toContain('aria-orientation="vertical"');
    expect(shell).toContain('onPointerMove={event =>');
    expect(shell).toContain('onKeyDown={event =>');
    expect(shell).toContain('localStorage.setItem(chatStorageKey');
    expect(shell).toContain('minWidth: 0');
    expect(shell).toContain('gridTemplateColumns:');
    expect(css).toContain('touch-action: none;');
    expect(css).toContain('@media (min-width: 600px)');
    expect(css).toContain('.frame:global(.zb-project-frame)');
    expect(shell).toContain('<BuildWorkspaceClient');
    expect(shell).toContain('<ProjectRevisionHistory');
  });
  it("centers conversation and composer in every layout without capping the rail",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const css=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShellResize.module.css",import.meta.url),"utf8");
    const thread=shell.slice(shell.indexOf('className="zb-project-assistant-thread"'),shell.indexOf('className="zb-project-assistant-composer"'));
    const composer=shell.slice(shell.indexOf('className="zb-project-assistant-composer"'),shell.indexOf('</aside>',shell.indexOf('className="zb-project-assistant-composer"')));
    expect(thread).toContain('ref={chatThreadRef}');
    expect(thread).toContain('resizeStyles.conversationColumn');
    expect(thread).toContain('resizeStyles.threadColumn');
    expect(composer).toContain('className={resizeStyles.conversationColumn}');
    expect(css).toMatch(/\.conversationColumn\s*\{[^}]*width: 100%;[^}]*max-width: 960px;[^}]*min-width: 0;[^}]*margin-inline: auto;/);
    expect(css).toMatch(/\.threadColumn:has\(> :global\(\.zb-project-chat-loading\)\)\s*\{[^}]*height: 100%;/);
    expect(css).not.toMatch(/data-zoe-layout="chat"[^{}]*assistant-thread[^{}]*\{/);
    expect(css).toContain(':global(.zb-project-assistant-rail) {\n  grid-column: 1; width: 100%; max-width: none;');
    expect(clampZoeChatWidth(4000,2000)).toBe(1920);
  });

});
