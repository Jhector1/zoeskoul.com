import {
  readFileSync,
} from "node:fs";

import {
  describe,
  expect,
  it,
} from "vitest";

const projectShell =
  readFileSync(
    new URL(
      "../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",
      import.meta.url,
    ),
    "utf8",
  );

const workspaceClient =
  readFileSync(
    new URL(
      "../../app/[locale]/projects/[buildProjectId]/BuildWorkspaceClient.tsx",
      import.meta.url,
    ),
    "utf8",
  );

describe(
  "ZoeBuild live project preview",
  () => {
    it(
      "renders the canonical isolated TanStack preview, not static HTML",
      () => {
        expect(projectShell).toContain('props.project.stackId === "tanstack-start-v1"');
        expect(projectShell).toContain("<PersistentReactPreviewSlot");
        expect(projectShell).toContain("preview={fullStackPreview}");
        expect(projectShell).toContain("remoteWebPreview={fullStackPreview}");
        expect(projectShell).not.toContain("<WebPreview");
        expect(projectShell).not.toContain("exportWorkspaceEntries");
      },
    );

    it(
      "keeps FullIDE mounted while Explorer and editor are visible only in Code",
      () => {
        expect(
          projectShell,
        ).toContain(
          'hidden={settingsOpen || mode !== "code"}',
        );

        expect(
          projectShell,
        ).toContain(
          "onWorkspaceSnapshot={(workspace) => {",
        );

        expect(
          workspaceClient,
        ).toContain(
          "onWorkspaceSnapshot?.(workspace);",
        );
      },
    );

    it(
      "starts Code preview on the right and preserves user docking",
      () => {
        expect(
          workspaceClient,
        ).toContain(
          'initialTerminalDock: "right"',
        );

        expect(
          workspaceClient,
        ).toContain(
          "showTerminalDockToggle: true",
        );
      },
    );
  },
);

it("keeps collapsed draft details separate from full-size preview surfaces",()=>{
  const css=readFileSync(new URL("../../app/globals.css",import.meta.url),"utf8");
  expect(projectShell).toContain('<details className="zb-project-preview-checkpoint">');
  expect(css).not.toContain(".zb-project-preview-stage > * {");
  expect(css).toContain(".zb-project-preview-stage > :not(.zb-project-preview-checkpoint)");
  const overlay=css.split(".zb-project-preview-stage > .zb-project-preview-checkpoint {")[1]?.split("}")[0];
  expect(overlay).toContain("height: auto;");
  expect(overlay).toContain("width: max-content;");
  expect(overlay).toContain("max-width: min(360px, calc(100% - 20px));");
});
