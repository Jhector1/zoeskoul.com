import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../../app/[locale]/projects/page.tsx");
const cards = read("./ProjectCards.tsx");
const home = read("../../app/page.tsx");
const menu = read("./ProjectCardActions.tsx");
const composer = read("./ZoeBuildPromptComposer.tsx");
const landing = read("./ZoeBuildLanding.tsx");

describe("ZoeBuild home and project dashboard UI", () => {
  it("keeps one shared composer and the explicit user-submitted initial creation request", () => {
    expect(landing.match(/<ZoeBuildPromptComposer\b/g)).toHaveLength(1);
    expect(landing).toContain('variant="home"');
    expect(landing).not.toContain("<ZoeBuildModeTabs");
    expect(landing).toContain('fetch("/api/build/projects"');
    expect(landing).not.toContain("requestZoeBuildPlan");
    expect(composer).toContain('data-density={isHome ? "roomy" : "compact"}');
    expect(composer).toContain("submitInFlightRef.current");
  });
  it("uses one adaptive shared composer with attachment, text, and trailing actions in order", () => {
    const css = read("./ZoeBuildPromptComposer.module.css");
    expect(composer).toMatch(/composerRow}[^]*?leadingAction}>{addMedia}[^]*?{promptInput}[^]*?trailingActions}[^]*?{recordVoice}[^]*?{buildButton}/);
    expect(composer).toContain('{mediaInput}');
    expect(composer).toContain('<div ref={leadingActionRef} className={composerStyles.leadingAction}>{addMedia}</div>');
    expect(composer).toMatch(/composerRow}[^]*?{attachedMedia}[^]*?{promptInput}/);
    expect(css).toContain('grid-template-areas: "prompt prompt prompt" "leading . trailing"');
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(composer).toContain('{recordVoice}');
    expect(composer).not.toContain("textOnly");
    expect(read("./zoeComposerLayout.ts")).toContain("getComputedStyle(textarea)");
    expect(composer).toContain("new ResizeObserver");
    expect(css).toMatch(/\.composerRow\s*\{[^}]*min-height: calc\(48px \* var\(--zb-composer-density\)\);[^}]*border-radius: 14px;/);
    expect(css).toMatch(/\.rowComposer :global\(\.zb-prompt-textarea\)\s*\{[^}]*min-height: var\(--zb-composer-text-min\) !important;/);
    expect(composer).toContain("composerStyles.creditStatus");
  });
  it("presents the reference hero as real accessible content without introducing product routes", () => {
    const landingCss = read("./ZoeBuildLanding.module.css");
    const composerCss = read("./ZoeBuildPromptComposer.module.css");
    expect(landing).toContain("Build apps, websites and online businesses with Zoé.");
    expect(landing).toContain('<ul className={styles.capabilities}');
    for (const label of ["Build with AI", "Host &amp; scale", "Sell online", "Grow your business"]) {
      expect(landing).toContain(`<span>${label}</span>`);
    }
    expect(landing.match(/<li>/g)).toHaveLength(4);
    expect(landingCss).toContain("--zb-home-word-accent:");
    expect(landingCss).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(landingCss).toContain(":global(.dark) .home");
    expect(composer).toContain('data-density={isHome ? "roomy" : "compact"}');
    expect(composerCss).toContain('.rowComposer[data-density="roomy"] { --zb-composer-density: 1.125; }');
    expect(composerCss.match(/\[data-density=/g)).toHaveLength(1);
    expect(composerCss).not.toMatch(/homeComposer|editorComposer|--zb-home-accent/);
    expect(composerCss).toContain("--zb-prompt-action-size: calc(36px * var(--zb-composer-density))");
  });
  it("retires standalone chat but preserves Free account activation", () => {
    expect(page).not.toContain("ZoeBuildFreeChat");
    expect(page).toContain("await loadOrActivateV1FreeAccount(access.userId)");
    expect(existsSync(new URL("./ZoeBuildFreeChat.tsx", import.meta.url))).toBe(false);
    expect(existsSync(new URL("../../app/api/build/free-chat/route.ts", import.meta.url))).toBe(false);
  });
  it("keeps project navigation separate from the destructive action", () => {
    expect(cards).toMatch(/<\/Link>\s*<ProjectCardActions[^>]*>\s*<DeleteBuildProjectButton variant="menu"/);
    expect(menu).toContain("<details");
    expect(menu).toContain("<summary");
    expect(menu).toContain('event.key === "Escape"');
    expect(cards).not.toContain("<iframe");
    expect(page).toContain("<ProjectCards");
    expect(home).toContain("<ProjectCards projects={projects.slice(0,3)}");
    expect(home).toContain("recentLimit:4");
    expect(home).toContain("projects.length>3");
  });
  it("preserves owner-scoped list reads and does not pretend a thumbnail exists", () => {
    expect(page).toContain("listBuildProjectsCommand({");
    expect(page).toContain("loadCurrentBuildAccessSnapshot()");
    expect(cards).toContain("ProjectHomepageThumbnail");
    expect(cards).toContain("/thumbnail/${project.sourceVersion}");
    expect(read("./ProjectHomepageThumbnail.tsx")).toContain("Homepage preview not captured");
    expect(read("./ProjectHomepageThumbnail.tsx")).toContain('loading="lazy"');
  });
  it("respects reduced motion and leaves the editor composer compact", () => {
    const landingCss = read("./ZoeBuildLanding.module.css");
    expect(landingCss).toContain("prefers-reduced-motion: reduce");
    for (const word of ["build", "design", "launch"]) {
      expect(landingCss).toContain(`zb-heading-${word} 7.2s ease-in-out infinite`);
    }
    expect(landingCss).toContain("display: inline-grid");
    expect(landingCss).not.toContain("zb-heading-rotate");
    expect(landing).toContain('aria-label="What will you build today?"');
    expect(landing).toContain("HOME_ACTION_WORDS");
    expect(composer).toContain("composerStyles.rowComposer");
  });
});


describe("thumbnail lifecycle UI",()=>{
  it("refreshes only the selected editor and never starts a dashboard renderer",()=>{
    const thumbnail=read("./ProjectHomepageThumbnail.tsx");
    const hook=read("./useReactDevelopmentPreview.ts");
    expect(menu).toContain("Refresh thumbnail");
    expect(cards).toContain("?refreshThumbnail=${project.sourceVersion}");
    expect(thumbnail).toContain("?display=1");
    expect(thumbnail).toContain("Previous homepage");
    expect(thumbnail).not.toContain('method:"POST"');
    expect(thumbnail).not.toContain("/development/start");
    expect(hook).toContain("THUMBNAIL_MAX_ATTEMPTS");
    expect(hook).toContain('document.visibilityState!=="visible"');
  });
});
