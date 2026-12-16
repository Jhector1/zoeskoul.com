import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("ZoeBuild shared header and publication dialog",()=>{
 it("routes account to its authenticated local profile and consolidates settings",()=>{
  const header=read("./ZoeBuildHeader.tsx"),gear=read("./ZoeBuildSettingsMenu.tsx"),profile=read("../../app/[locale]/profile/page.tsx");
  expect(header).toContain('const profileHref = `/${locale}/profile`');expect(header).toContain("<ZoeBuildSettingsMenu />");expect(header).not.toContain("<ThemeToggle");expect(header).not.toContain("<ZoeBuildLocaleSwitcher");
  expect(gear).toContain('from "@zoeskoul/platform-ui"');expect(gear).toContain("<SettingsMenuChrome compact");expect(gear).not.toContain("@zoeskoul/learner-ui");
  expect(profile).toContain("loadCurrentBuildAccessSnapshot()");expect(profile).toContain("where:{id:access.userId}");expect(profile).toContain("resolveZoeBuildOrigins().websiteOrigin");
 });
 it("opens publishing without a mutation and uses the same gated domain management",()=>{
  const source=read("../builder/PublishProjectButton.tsx"),shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx"),manage=read("../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx");
  expect(source).toContain('onClick={()=>dialog.current?.showModal()}');expect(source).toContain('if(blocked)return;if(recovering)void manage("recover",null);else void publish()');expect(source).toContain("disabled={blocked}");expect(source).toContain("PUBLICATION_PHASE_LABELS[phase]");expect(source).toContain("detailed stage not reported");expect(source).toContain("Public HTTPS not confirmed");
  expect(shell).toContain('setAssistantSettingsSection("domains")');expect(manage).toContain("<PublishProjectButton locale={locale}/>");expect(manage).toContain("disabled={busy||!providerAvailable||!connectAllowed");
 });
});
