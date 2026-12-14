import {test,expect} from "vitest";
import {readFileSync} from "node:fs";
import {publicationCommandInProgress} from "./publicationCommandState";
test("only an active command blocks another publication, with separate pending operation and history guards",()=>{
 for(const status of [undefined,"succeeded","failed","canceled"] as const)expect(publicationCommandInProgress(status)).toBe(false);
 for(const status of ["queued","running"] as const)expect(publicationCommandInProgress(status)).toBe(true);
 const source=readFileSync(new URL("./PublishProjectButton.tsx",import.meta.url),"utf8");
 expect(source).toContain('from "./publicationCommandState"');expect(source).toContain("publicationCommandInProgress(history.command?.status)");
 expect(source).toContain("history.pending ?");expect(source).toContain("if (operation.current || publishBlocked)");
 const settings=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx",import.meta.url),"utf8");
 expect(settings).toContain("disabled={busy || checking || publishBlocked}");
});
