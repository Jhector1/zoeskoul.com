import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {describe,expect,it} from "vitest";
const root=resolve(__dirname,"../..");
const source=(p:string)=>readFileSync(resolve(root,p),"utf8");
describe("generation email integration boundary",()=>{
  it("uses an explicit, bounded same-origin owner consent API",()=>{
    const route=source("app/api/build/projects/[buildProjectId]/assistant/generation-email/route.ts");
    expect(route).toContain('readBoundedRequestBody(req,512)');expect(route).toContain('enforceSameOriginPost(req)');expect(route).toContain('requireAuthority:true');expect(route).toContain('if(access.supportActor)');expect(route).toContain('confirmed,executionId');expect(route).toContain('userId:access.userId');expect(route).not.toContain('verifiedEmail:');
  });
  it("uses the existing independent worker and feature-gated composer area",()=>{
    const shell=source("app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx"),page=source("app/[locale]/projects/[buildProjectId]/page.tsx"),worker=source("lib/build/zoeGenerationSupervisor.ts");
    expect(shell).toContain('props.generationEmailEnabled&&backgroundActive&&savedExecutionState==="running"');expect(shell).toContain('<ZoeGenerationEmailNotice');expect(page).toContain('generationEmailEnabled()&&!access.supportActor');expect(worker).toContain('advanceDueGenerationEmails(prisma)');
  });
});
