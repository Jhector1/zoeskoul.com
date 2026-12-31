import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const root="../../app/[locale]/projects/[buildProjectId]/";
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
const shell=read(root+"ProjectBuilderShell.tsx"),history=read(root+"ProjectRevisionHistory.tsx"),css=read(root+"ProjectRevisionHistory.module.css"),settings=read(root+"SiteSettingsWorkspacePanel.tsx"),composer=read("../../components/builder/ZoeBuildPromptComposer.tsx"),worker=read("../../../../zoehosting/src/publication/hostedPublicationCommand.ts");
describe("minimal V1 customer chat and revision chrome",()=>{
 it("keeps automatic verified apply and continuation on explicit admissions only",()=>{
  expect(shell).toContain('const defaultAutoApply=props.project.stackId === "tanstack-start-v1";');
  expect(shell).toContain('const autoApplyStyles=defaultAutoApply;');
  expect(shell).toContain('autoApplyVerified:repair?automaticRepair&&autoRepairEnabledRef.current:autoApplyStyles');
  expect(shell).toContain('autoContinue:true,autoApply:autoApplyStyles');
  expect(shell).not.toContain('Auto-apply verified changes (including');
  expect(settings).not.toContain('onAutoApplyChange');
  expect(shell).not.toContain('Chat is free. Submitted generation');
  // Initial generation must save the first verified revision. Saved-source
  // requests still honor the admitted auto-apply preference.
  expect(read("./zoeGenerationSubmission.ts")).toContain('autoContinue:true,autoApplyVerified:initial?true:b.autoApplyVerified===true');
  expect(shell).toContain('command:"resume_saved",confirmed:true');
  expect(shell).toContain('command:"retry_verification",confirmed:true');
 });
 it("preserves restore confirmation and file access without comparison",()=>{
  expect(history).not.toContain('compareVersion');
  expect(history).not.toContain('compareFrom');
  expect(history).not.toContain('props.buildVerification');
  expect(history).toContain('canSwitchHistoryRevision(props.stackId, revision)');
  expect(history).toContain('if (kind === "switch") void restoreVersion(version)');
  expect(history).toContain('pendingAction.pageKey!==pageKey');
  expect(history).toContain('restoreVersion:version');
  expect(history).toContain('viewVersion(revision.version)');
  expect(history).toContain('beforeVersion=${oldest}');
 });
 it("keeps manual diagnostics local and the publication worker authoritative",()=>{
  expect(shell).toContain('process.env.NODE_ENV === "development" && mode === "code" && !settingsOpen');
  expect(shell).toContain('Check saved revision (no AI)');
  expect(worker).toContain('executeTrustedProductionBuildAtRunner');
  expect(worker).toContain('stageTanstackPublishArtifact');
  expect(worker).toContain('publishFencedRelease');
 });
 it("uses a bounded accessible scroller and reduced motion",()=>{
  expect(css).toContain('overflow-y:auto');expect(css).toContain('overscroll-behavior:contain');expect(css).toContain('scrollbar-width:thin');
  expect(css).toContain('prefers-reduced-motion:reduce');expect(history).toContain('tabIndex={0} aria-label="Revision list"');
  expect(history).toContain('body.scrollTop+=panel.getBoundingClientRect()');
 });
 it("keeps credit warnings and billing access",()=>{
  expect(composer).toContain('data.walletFrozen ? "spending restricted"');
  expect(composer).toContain('generation access inactive');
  expect(composer).toContain('AI editing temporarily unavailable');
  expect(composer).toContain('creditStatus.accessInactive ? "access" : "wallet"');
  expect(composer).toContain('Free chat"} · ${data.freeAccountIssue?(units==="0"?"Free allowance not confirmed":`${credits} paid build credits · Free allowance not confirmed`):`${credits} build credits`}');
  expect(composer).toContain('creditWarning ? ` · ${creditWarning}`');
 });
});
