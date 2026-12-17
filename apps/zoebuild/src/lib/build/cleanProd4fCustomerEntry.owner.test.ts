import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("canonical V1 customer entry wiring",()=>{
  it("activates the existing Free allowance after owner-scoped editor lookup without gating manual editing",()=>{
    const page=read("../../app/[locale]/projects/[buildProjectId]/page.tsx");
    expect(page.indexOf("if (!project) notFound();")).toBeLessThan(page.indexOf("await loadOrActivateV1FreeAccount(access.userId)"));
    expect(page).toContain('if (access.entitlements.length===0)');
    expect(page).toContain('catch { console.warn("[ZoeBuild workspace] Free allowance unavailable"); }');
  });
  it("uses canonical hosted policy rather than legacy origin for assistant evidence",()=>{
    const source=read("./zoeCapabilityReality.ts");
    expect(source).toContain("productionHostedUiAllowed(input.buildProjectId,input.ownerId,input.project.stackId,process.env)");
    expect(source).not.toContain("resolveZoeBuildPublishedSiteOrigin");
  });
  it("keeps only the general managed history lane",()=>{
    const source=read("../../app/api/build/projects/[buildProjectId]/source-history/route.ts");
    expect(source).toContain('lane === "general"');
    expect(source).not.toContain("AI4B4E2P_BROWSER_CONFIRM");
    expect(source).not.toContain('lane === "pilot"');
  });
  it("displays independent Free chat readiness without granting editing",()=>{
    const composer=read("../../components/builder/ZoeBuildPromptComposer.tsx");
    const panel=read("../../app/[locale]/billing/AiCreditsPanel.tsx");
    expect(composer).toContain("data.freeTextAccess?.chat || data.freeTextAccess?.edit");
    const display=read("../../app/[locale]/billing/customerCreditDisplay.ts");
    expect(panel).toContain("customerPlanAccess(snapshot)");
    expect(display).toContain("snapshot.freeTextAccess?.website===true");
    expect(display).toContain("snapshot.freeTextAccess?.edit===true");
    expect(display).not.toContain("snapshot.freeTextAccess?.chat");
  });
});
