import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const read=(relative:string)=>readFileSync(new URL(relative,import.meta.url),"utf8");
describe("shared media credit presentation",()=>{
  it("uses one server-owned guide in billing and the existing composer balance request",()=>{
    const route=read("../../api/billing/credits/route.ts");
    const wallet=read("./AiCreditsPanel.tsx");
    const composer=read("../../../components/builder/ZoeBuildPromptComposer.tsx");
    expect(route).toContain("mediaCreditGuide:mediaCreditReservationGuide()");
    expect(wallet).toContain("<MediaCreditReservationGuide guide={snapshot.mediaCreditGuide}");
    expect(composer).toContain("<MediaCreditReservationGuide guide={creditStatus.mediaCreditGuide}");
    expect(composer).toContain('fetch("/api/billing/credits"');
  });
  it("keeps the guide informational and makes the distinction from final usage clear",()=>{
    const guide=read("./MediaCreditReservationGuide.tsx");
    expect(guide).toContain("Final usage is measured separately");
    expect(guide).toContain("do not grant access");
    expect(guide).toContain("<details");
    expect(guide).not.toContain("fetch(");
    expect(guide).not.toContain("onClick=");
  });
});
