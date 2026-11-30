import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
function read(rel:string){return readFileSync(new URL(rel,import.meta.url),"utf8");}
describe("K14 preview/history source-conflict recovery",()=>{
 it("recognizes stale history conflicts in trusted bootstrap and reconciles before denying",()=>{
   const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
   const shared=readFileSync(new URL("./sharedPreviewDependencyPreparation.ts",import.meta.url),"utf8");
   expect(shared).toContain('"BUILD_HISTORY_STALE","BUILD_SOURCE_CONFLICT"');
   expect(shared).toContain("await input.reconcileConflict(input.sourceVersion)");
   expect(native).toContain('body?.code==="BUILD_HISTORY_STALE"');
   expect(native).toContain("developmentFailureRequestId(error.requestId)");
 });
 it("never silently repeats an owner-confirmed restore on a stale head",()=>{
  const history=read("../../app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx");
  expect(history).toContain('data?.code === "BUILD_HISTORY_STALE"');
  expect(history).toContain('await props.onStaleSource?.(props.currentVersion)');
  expect(history).toContain('await refreshHistoryAfterConflict()');
  expect(history).toContain('Saved versions were refreshed');
  expect(history).not.toContain('await restoreVersion(version)');
 });
 it("connects history stale events to the parent authoritative reader",()=>{
  const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
  expect(shell).toContain('onStaleSource={reconcileStalePreview}');
 });
});
