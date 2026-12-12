import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
describe("V1 compact ZoeBuild UI", () => {
  it("uses compact controls and softer project card corners", () => {
    const global = read("../../app/globals.css");
    expect(global).toContain("--zb-radius: 6px");
    expect(read("./ZoeBuildPromptComposer.module.css")).toContain("border-radius: 16px");
    const dashboard = read("../../app/[locale]/projects/ProjectsPage.module.css");
    expect(dashboard).toContain("--zb-project-card-radius: 14px");
    expect(dashboard).toContain("border-radius: var(--zb-project-card-radius)");
    expect(dashboard).toContain("box-shadow: var(--zb-shadow-raised)");
  });
  it("keeps the project grid compact, responsive and the separate action menu unclipped", () => {
    const dashboard = read("../../app/[locale]/projects/ProjectsPage.module.css");
    const page = read("../../app/[locale]/projects/page.tsx");
    const thumbnail = read("./ProjectHomepageThumbnail.module.css");
    const menu = read("./ProjectCardActions.module.css");
    expect(dashboard).toContain("repeat(auto-fill, minmax(min(100%, 170px), 1fr))");
    expect(dashboard).toContain("repeat(auto-fill, minmax(min(100%, 150px), 1fr))");
    expect(dashboard).toMatch(/\.card\s*\{[^}]*max-width: 220px/);
    expect(dashboard).not.toMatch(/\.card\s*\{[^}]*overflow:\s*(hidden|clip)/);
    expect(dashboard).toContain("--zb-project-card-inset: 5px");
    expect(page).toMatch(/className=\{styles.details\}[^]*?className=\{styles.stack\}[^]*?hasSavedVersion\?`Version \$\{project.sourceVersion\}`:"Creating application"[^]*?<time dateTime=\{project.updatedAt\}/);
    expect(page).not.toContain("<p className={styles.stack}>");
    expect(thumbnail).toContain("border-radius: var(--zb-project-thumbnail-radius, var(--zb-radius))");
    expect(thumbnail).toContain(".silentStatus");
    expect(read("./ProjectHomepageThumbnail.tsx")).toContain("styles.silentStatus");
    expect(menu).toContain("top: calc(100% + 4px)");
    expect(menu).toContain("width: min(184px, 100%)");
    expect(menu).toMatch(/\.actions\s*\{[^}]*pointer-events: none/);
    expect(menu).toMatch(/\.trigger\s*\{[^}]*pointer-events: auto/);
    expect(menu).toContain("@media (pointer: coarse)");
    expect(menu).toContain("width: 44px; height: 44px");
  });
  it("uses one decorative skeleton for actual waiting states, not fake progress", () => {
    const skeleton = read("./ZoeBuildSkeleton.tsx");
    expect(skeleton).toContain('aria-hidden="true"');
    expect(read("./ZoeBuildSkeleton.module.css")).toContain("prefers-reduced-motion: reduce");
    expect(read("./DevelopmentRemoteWebPreview.tsx")).toContain("waitingForPreview ? <ZoeBuildSkeleton />");
    expect(read("./ProjectHomepageThumbnail.tsx")).toContain('enabled && (loading || capturing) ? <ZoeBuildSkeleton variant="thumbnail"');
    const history = read("../../app/[locale]/projects/[buildProjectId]/HistoryPreviewTransition.tsx");
    expect(history).toContain("!actionableFailure ? <ZoeBuildSkeleton />");
    expect(history).toContain('aria-busy={!actionableFailure}');
  });
});
