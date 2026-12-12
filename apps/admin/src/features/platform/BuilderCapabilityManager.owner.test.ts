import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const source=readFileSync(new URL("./BuilderCapabilityManager.tsx",import.meta.url),"utf8");
const page=readFileSync(new URL("./BuilderBillingPlansPage.tsx",import.meta.url),"utf8");
describe("Builder capability manager ownership",()=>{
 it("extends the existing billing page and uses the server vocabulary",()=>{
  expect(page).toContain("<BuilderCapabilityManager apiOrigin={apiOrigin}/>");expect(source).toContain("report.features.map");expect(source).toContain("report.plans.map");expect(source).toContain('from "@/lib/adminApi"');
 });
 it("requires confirmation, preserves draft on conflict and uses revision CAS",()=>{
  expect(source).toContain("!dirty||!canEdit||!confirm");expect(source).toContain("expectedRevisionId:report.active.id");expect(source).toContain("response.status===409");expect(source).toContain("!conflict");
 });
 it("loads older revisions as drafts rather than changing the active pointer",()=>{
  expect(source).toContain("setDraft(r.configuration)");expect(source).toContain("Load revision");expect(source).not.toContain("@zoeskoul/platform-server");
 });
});
