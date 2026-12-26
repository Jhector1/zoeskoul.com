import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("ZoeBuild shared header and publication dialog",()=>{
 it("routes account to its authenticated local profile and consolidates settings",()=>{
  const header=read("./ZoeBuildHeader.tsx"),gear=read("./ZoeBuildSettingsMenu.tsx"),profile=read("../../app/[locale]/profile/page.tsx");
  expect(header).toContain('const profileHref = `/${locale}/profile`');expect(header).toContain("<ZoeBuildSettingsMenu />");expect(header).not.toContain("<ThemeToggle");expect(header).not.toContain("<ZoeBuildLocaleSwitcher");
  expect(gear).toContain('from "@zoeskoul/platform-ui"');expect(gear).toContain("<SettingsMenuChrome compact");expect(gear).not.toContain("@zoeskoul/learner-ui");
  expect(profile).toContain("loadCurrentBuildAccessSnapshot()");expect(profile).toContain("where:{id:access.userId}");expect(profile).toContain('if(!access.userId)redirect(buildZoeBuildWebAuthenticateUrl');expect(profile).toContain("<ProfileNameEditor");expect(profile).not.toContain("resolveZoeBuildOrigins().websiteOrigin");
  const editor=read("../../app/[locale]/profile/ProfileNameEditor.tsx"),route=read("../../app/api/profile/route.ts");
  expect(editor).toContain('fetch("/api/profile",{method:"PUT",credentials:"same-origin"');expect(editor).toContain("router.refresh()");
  expect(route).toContain("enforceSameOriginPost(req)");expect(route).toContain("loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})");expect(route).toContain("saveSharedProfile(prisma,access.userId,{name:input.name})");
 });
 it("opens publishing without a mutation and uses the same gated domain management",()=>{
  const source=read("../builder/PublishProjectButton.tsx"),shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx"),manage=read("../../app/[locale]/projects/[buildProjectId]/SiteSettingsWorkspacePanel.tsx");
  expect(source).toContain('onClick={()=>dialog.current?.showModal()}');expect(source).toContain('if(blocked)return;if(recovering)void manage("recover",null);else void publish()');expect(source).toContain("disabled={blocked}");expect(source).toContain("PUBLICATION_PHASE_LABELS[phase]");expect(source).toContain("detailed stage not reported");expect(source).toContain("Public HTTPS is not confirmed");expect(source).toContain("publicationAttemptMessage({status:");
  const attempt=read("../builder/publicationCommandState.ts");expect(attempt).toContain('if (input.status === "succeeded") return "Deployment committed. Verify public access separately."');
  expect(shell).toContain('setAssistantSettingsSection("domains")');expect(manage).not.toContain("<PublishProjectButton");expect(manage).not.toContain(">View site</a>");expect(shell).toContain("<PublishProjectButton leadingControl=");expect(manage).toContain('<CustomDomainSettings key={projectId} projectId={projectId} locale={locale}/>');
  expect(manage).not.toContain('aria-label="Website status"');
  expect(manage).toContain('aria-label="Deployment history"');
  expect(source).toContain('<details className={styles.retainedReleases}>');
  expect(source).toContain('manage("restore",release.deploymentId)');
  expect(source).toContain('manage("unpublish",null)');
  expect(source).toContain('manage("recover",null)');
  const domains=read("../../app/[locale]/projects/[buildProjectId]/CustomDomainSettings.tsx");
  expect(domains).toContain("disabled={busy||!providerAvailable||!connectAllowed}");
  expect(domains).toContain("disabled={!canConnectDomain(hostname,domains,providerAvailable,connectAllowed,busy,domainLimit)}");
  expect(domains).toContain('if(action==="connect"&&(!providerAvailable||!connectAllowed))return;');
  expect(domains).toContain('if(action==="connect"&&!target&&!canConnectDomain(hostname,settings.domains,providerAvailable,connectAllowed,false,domainLimit))return;');
 });
});

it("keeps the draft archive admin-presented and uses idle recovery visibility",()=>{
 const page=read("../../app/[locale]/projects/[buildProjectId]/page.tsx"),shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
 expect(page).toContain("isBuildActorAdmin(prisma,access).catch(()=>false)");
 expect(page).toContain("showOlderDrafts={showOlderDrafts}");
 expect(shell).toContain("admin:props.showOlderDrafts===true");
 expect(shell).toContain("{draftPresentation.show ?");
 expect(shell).toContain("{draftPresentation.showResume?<button");
 expect(shell).toContain("{draftPresentation.older.length>0?<details");
 expect(shell).not.toContain("{olderSavedTasks.length>0?<details>");
});
