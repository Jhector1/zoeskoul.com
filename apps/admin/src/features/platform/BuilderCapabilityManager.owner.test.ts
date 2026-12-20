import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const source=readFileSync(new URL("./BuilderCapabilityManager.tsx",import.meta.url),"utf8");
const billing=readFileSync(new URL("./BuilderBillingPlansPage.tsx",import.meta.url),"utf8");
const page=readFileSync(new URL("./AdminCapabilitiesPage.tsx",import.meta.url),"utf8");
describe("Builder capability manager ownership",()=>{
 it("owns one capability editor on its dedicated page and links from billing",()=>{
  expect(page).toContain("<BuilderCapabilityManager apiOrigin={apiOrigin}/>");expect(billing).not.toContain("BuilderCapabilityManager");expect(billing).toContain('href="/zoebuild/capabilities"');expect(source).toContain("report.featureRows.map");expect(source).toContain("report.plans.map");expect(source).toContain('from "@/lib/adminApi"');
 });
 it("requires confirmation, preserves draft on conflict and uses revision CAS",()=>{
  expect(source).toContain("!dirty||!canEdit||!confirm");expect(source).toContain("expectedRevisionId:report.active.id");expect(source).toContain("response.status===409");expect(source).toContain("!conflict");
 });
 it("loads older revisions as drafts rather than changing the active pointer",()=>{
  expect(source).toContain("setDraft(loadCapabilityRevision(report,r))");expect(source).toContain("Load revision");expect(source).not.toContain("@zoeskoul/platform-server");
 });
});
