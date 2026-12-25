import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
const read=(p:string)=>readFileSync(resolve(__dirname, "../../..",p),"utf8");
describe("ZoeBuild React preview route reuse",()=>{
 const host=read("src/components/builder/PersistentReactPreviewHost.tsx");
 const shell=read("src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
 it("uses locale-aware client navigation",()=>{
  expect(shell).toContain('import Link from "next/link";');
  expect(shell).toContain('href={`/${encodeURIComponent(props.locale)}/projects`}');
 });
 it("retains the single preview host during route reuse",()=>{
   expect(host).toContain("HOST_RELEASE_GRACE_MS = ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs");
   expect(host).toContain("scheduleRelease(projectId)");
   expect(host).toContain("hasTarget(current)");
   expect(host).not.toContain("/cancel");
 });
 it("uses native saved-source reconciliation on recovery",()=>{
   const browser=read("src/lib/build/reactPreviewDevelopmentBrowserSession.ts");
   expect(browser).toContain("async function restart(sourceVersion:number)");
   const restart=browser.slice(browser.indexOf("async function restart(sourceVersion:number)"),browser.indexOf("async function update(sourceVersion: number)"));
   expect(restart).toContain("current=null;");expect(restart).toContain("retry=null;");
   expect(restart).toContain("return await admit(sourceVersion,stamp)");
   expect(browser).toContain("const granted = await readGrant(data.previewId, sourceVersion, snapshot)");
   expect(browser).not.toContain("renewDurable(");
 });
});
