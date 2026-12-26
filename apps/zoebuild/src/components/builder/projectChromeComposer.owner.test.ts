import {
  readFileSync,
} from "node:fs";

import {
  describe,
  expect,
  it,
} from "vitest";

const composer =
  readFileSync(
    new URL(
      "./ZoeBuildPromptComposer.tsx",
      import.meta.url,
    ),
    "utf8",
  );

const compactCss = readFileSync(new URL("./ZoeBuildPromptComposer.module.css",import.meta.url),"utf8");

const shell =
  readFileSync(
    new URL(
      "../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",
      import.meta.url,
    ),
    "utf8",
  );

const css =
  readFileSync(
    new URL(
      "../../app/globals.css",
      import.meta.url,
    ),
    "utf8",
  );

describe(
  "ZoeBuild polished Zoé composer",
  () => {
    it(
      "uses the reusable Zoéskoul Tooltip",
      () => {
        expect(
          composer,
        ).toContain(
          '@zoeskoul/learner-workspace/ui/Tooltip',
        );

        expect(
          composer,
        ).toContain(
          'tip="Add files"',
        );

        expect(
          composer,
        ).toContain(
          'tip={isHome?"Record voice":"Voice attachments are not supported in the editor yet"}',
        );

        expect(
          composer,
        ).toContain(
          'side="top"',
        );
      },
    );

    it(
      "uses icon-only media and microphone actions",
      () => {
        expect(
          composer,
        ).toContain(
          'aria-label="Add files"',
        );

        expect(
          composer,
        ).toContain(
          'aria-label="Record voice"',
        );

        expect(
          composer,
        ).toContain(
          'd="M12 5v14M5 12h14"',
        );

        expect(
          composer,
        ).toContain(
          'className="zb-composer-action-icon"',
        );
      },
    );

    it(
      "keeps the composer compact and auto-growing",
      () => {
        expect(
          composer,
        ).toContain(
          "zb-prompt-textarea",
        );

        expect(css).not.toContain(".zb-project-assistant-composer .zb-prompt-textarea");
        expect(composer.match(/className=\{composerStyles.composerRow\}/g)).toHaveLength(1);
        expect(composer).toContain('data-density={isHome ? "roomy" : "compact"}');
        expect(compactCss).toContain("min-height: calc(48px * var(--zb-composer-density))");

        expect(compactCss).toContain("min-height: var(--zb-composer-text-min)");
        expect(compactCss).toContain("--zb-composer-text-max: calc(144px * var(--zb-composer-density))");
        expect(composer).toContain("useLayoutEffect");
        expect(composer).toContain("rows={1}");
        expect(compactCss).toContain("--zb-prompt-action-size: calc(36px * var(--zb-composer-density))");
        expect(compactCss).toContain("border: 0;");
        expect(compactCss).toContain("min-height: var(--zb-prompt-action-size)");
        expect(composer).toContain("shouldSubmitZoePromptOnEnter");
        expect(composer).toContain("form?.requestSubmit()");
      },
    );

    it(
      "keeps Build and removes the Shopify composer shortcut",
      () => {
        expect(composer).not.toContain("Import Shopify");

        expect(
          composer,
        ).toContain(
          "zb-build-button",
        );

        expect(
          shell,
        ).toContain(
          'placeholder="Ask Zoé…"',
        );
      },
    );
  },
);

it("uses the canonical product logo and attaches long plain-text pastes through the existing composer",()=>{
 expect(shell).toContain('<ZoeBuildLogoMark size={28} />');
 expect(shell).not.toContain('className="zb-project-assistant-avatar"');
 expect(composer).toContain('onPaste={(event) => {');
 expect(composer).toContain('prepareZoePastedText(text,');
 expect(composer).toContain('addFiles([result.file]);');
 expect(composer).toContain('files.some(file=>pastedTextFiles.current.has(file))');
});
