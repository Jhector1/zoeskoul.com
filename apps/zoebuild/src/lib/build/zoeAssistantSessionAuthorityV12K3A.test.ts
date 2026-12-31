import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");

describe("V12K3A session-authority distinction",()=>{
  const routes=["context","intent","answer","edit"];
  it("requires Web-verified identity for every AI request and distinguishes downtime from expiry",()=>{
    for(const routeName of routes){
      const code=source(routeName==="intent"?"./zoeAssistantIntentService.ts":routeName==="edit"?"./zoeAssistantEditService.ts":routeName==="answer"?"./zoeAssistantAnswerService.ts":`../../app/api/build/projects/[buildProjectId]/assistant/${routeName}/route.ts`);
      expect(code).toContain("{requireAuthority:true}");
      expect(code).toContain('code:"SESSION_AUTHORITY_UNAVAILABLE"');
      expect(code).toContain("503");
      expect(code).toMatch(/code:\s*"BUILD_AUTH_REQUIRED"/);
      expect(code).toContain("401");
    }
  });
  it("applies the same verified auth policy to the write endpoint",()=>{
    const code=source("./zoeAssistantEditService.ts");
    const handlers = ["GET", "POST", "PATCH"] as const;
    const starts = handlers.map(method => code.indexOf(`export async function ${{GET:"readZoeEdit",POST:"executeZoeEdit",PATCH:"applyZoeEdit"}[method]}(`));
    expect(starts[0]).toBeGreaterThanOrEqual(0);
    expect(starts[1]).toBeGreaterThan(starts[0]);
    expect(starts[2]).toBeGreaterThan(starts[1]);
    for (const [index, method] of handlers.entries()) {
      const handler = code.slice(starts[index], starts[index + 1]);
      const auth = handler.indexOf("loadCurrentBuildAccessSnapshot(req, {requireAuthority:true})");
      const ownerRead = handler.indexOf("getBuildProjectCommand(");
      expect(auth).toBeGreaterThanOrEqual(0);
      expect(ownerRead).toBeGreaterThan(auth);
      const guard = handler.slice(auth, ownerRead);
      expect(guard).toContain('code:"SESSION_AUTHORITY_UNAVAILABLE"');
      expect(guard).toContain("503");
      expect(guard).toMatch(/if \(!access\.userId\).*code:\s*"BUILD_AUTH_REQUIRED".*401/);
      if (method === "GET") expect(guard).toContain("resolveBuildAccess(access).canEditWithAi");
      else expect(guard).toContain("await reviewedEditDenial(access,");
      expect(code.slice(code.indexOf("async function reviewedEditDenial"), starts[0])).toContain("resolveBuildAccess(access).canEditWithAi");
      if (method !== "GET") expect(handler).toContain("enforceSameOriginPost(req)");
    }
    const patch = code.slice(starts[2]);
    expect(patch).toContain("saveBuildProjectSourceCommand");
    expect(patch).toContain("project.sourceVersion !== body.baseVersion");
  });
  it("never triggers reconnect for transient verification outages",()=>{
    const code=source("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(code).toContain('if(error.code==="SESSION_AUTHORITY_UNAVAILABLE")throw Error(AUTHORITY_UNAVAILABLE_MESSAGE)');
    expect(code).toContain('const session=await renewBuilderSessionOnce(true)');
    expect(code).toContain('setAssistantAuthNeeded(true)');
    expect(code).toContain('assistantRequestInFlight.current');
    expect(code).toContain('Reconnect Zoéskoul session');
  });
  it("preserves model authorization, rate limiting and metered execution identity",()=>{
    for(const routeName of ["intent","answer","edit"]){
      const code=source(routeName==="intent"?"./zoeAssistantIntentService.ts":routeName==="edit"?"./zoeAssistantEditService.ts":routeName==="answer"?"./zoeAssistantAnswerService.ts":`../../app/api/build/projects/[buildProjectId]/assistant/${routeName}/route.ts`);
      expect(code).toContain("enforceSameOriginPost(req)");
      expect(code).toContain("rateLimit(");
      if(routeName==="answer"){
        expect(code).not.toContain("requireZoeAiBillingOperationId(");
        expect(code).toContain("createZoeConversationTransport({userId:access.userId!");
        expect(code).toContain("await checkAuthority()");
        expect(code).not.toContain("requireAiCreditReservation(");
      }else expect(code).toContain("requireZoeAiBillingOperationId(");
    }
  });
});
