import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
const route=readFileSync(new URL("../../app/api/build/projects/[buildProjectId]/assistant/verify-build/route.ts",import.meta.url),"utf8");
const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
describe("V12K5C3 saved-source build verification boundary",()=>{
  it("authorizes the current owner and enforces a matching persisted version",()=>{
    expect(route).toContain("enforceSameOriginPost(req)");
    expect(route).toContain("loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})");
    expect(route).toContain("resolveBuildAccess(access).canEditWithAi");
    expect(route).toContain("project.sourceVersion !== requestedVersion");
    expect(route).toContain('project.stackId !== "react-vite-v1"');
  });
  it("builds only the saved server workspace and performs no source mutation or AI calls",()=>{
    expect(route).toContain("workspace:project.workspace,edits:[]");
    expect(route).toContain('sourceKind:"saved",correlationId:requestId');
    expect(route).not.toContain("generateJsonText(");
    expect(route).not.toContain("saveBuildProjectSourceCommand(");
    expect(route).not.toContain("publishOwnedProject(");
  });
  it("keeps manual verification in local Code diagnostics, not normal history",()=>{
    expect(shell).toContain('Verify saved build (no AI)');
    expect(shell).toContain('zoe-saved-build-verification');
    expect(shell).toContain('JSON.stringify({sourceVersion})');
    expect(shell).toContain('codeDirtyRef.current || assistantRequestInFlight.current');
    const history=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx",import.meta.url),"utf8");
    const threadStart=shell.indexOf('className="zb-project-assistant-thread"');
    expect(threadStart).toBeGreaterThan(0);
    expect(shell.indexOf("<ProjectRevisionHistory")).toBeGreaterThan(0);
    expect(shell.indexOf("<ProjectRevisionHistory")).toBeLessThan(threadStart);
    expect(shell.indexOf('Verify saved build (no AI)')).toBeLessThan(threadStart);
    expect(shell).toContain('process.env.NODE_ENV === "development" && mode === "code" && !settingsOpen && previewSourceVersion>0&&!pendingFileEdit');
    expect(history).toContain("{expanded ? <div ref={bodyRef} className={styles.body}");
    expect(history).not.toContain("{props.buildVerification}");
    expect(shell).toContain('onClick={() => void verifySavedReactBuild()}');
    expect(history).not.toContain("Verify saved build");
  });
});


const m=vi.hoisted(()=>({access:vi.fn(),project:vi.fn(),current:vi.fn(),verify:vi.fn(),origin:vi.fn(),legacy:vi.fn(),freeAuthorize:vi.fn(),paidDenial:vi.fn(),adminOverride:vi.fn(),assertSupport:vi.fn()}));
vi.mock("@zoeskoul/build-application",()=>({BuildAccessError:class extends Error{},
  resolveBuildAccess:(access:{entitlements:string[]})=>({canEditWithAi:access.entitlements.includes("build_ai_edit")}),
  getBuildProjectCommand:m.project}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:m.origin}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:m.current},$queryRaw:()=>{throw Error("unexpected pilot database")}}}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@/lib/billing/v1FreeWebsitePlanningAdmission",()=>({authorizeV1FreeTextOperation:m.freeAuthorize}));
vi.mock("@/lib/billing/v1FeatureAccess",()=>({checkV1Feature:m.paidDenial,isAdminEntitlementOverride:m.adminOverride}));
vi.mock("@/lib/build/quickSupport",()=>({assertQuickSupportActor:m.assertSupport}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({})}));
vi.mock("@/lib/build/zoeReactIsolatedBuild",()=>({verifyZoeReactCandidateAtRunner:m.legacy}));
vi.mock("@/lib/build/zoeTanstackWorkerCandidate",()=>({verifyTanstackWorkerEditCandidate:m.verify}));
import {POST} from "../../app/api/build/projects/[buildProjectId]/assistant/verify-build/route";
const saved={stackId:"tanstack-start-v1",specification:{},workspace:{},sourceVersion:3,status:"draft"};
const send=(body:unknown={sourceVersion:3})=>POST(new Request("http://localhost:3004/api/build/projects/project-a/assistant/verify-build",{method:"POST",body:JSON.stringify(body)}),{params:Promise.resolve({buildProjectId:"project-a"})});
describe("U20 ordinary saved route (mocked ports, no DB or Runner)",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","1");vi.stubEnv("NODE_ENV","development");
    m.freeAuthorize.mockResolvedValue({kind:"authorized"});m.paidDenial.mockResolvedValue(null);
    m.adminOverride.mockResolvedValue(false);m.assertSupport.mockResolvedValue(undefined);
    m.origin.mockReturnValue(true);m.access.mockResolvedValue({userId:"owner-a",entitlements:["build_ai_edit"]});
    m.project.mockResolvedValue(saved);m.current.mockResolvedValue({id:"project-a"});
    m.verify.mockResolvedValue({state:"passed",sourceVersion:3,runtimeSmoke:{state:"failed"}});
  });
  afterEach(()=>vi.unstubAllEnvs());
  it("uses only the owner's saved snapshot and requires runtime evidence",async()=>{
    expect((await send()).status).toBe(200);
    expect(m.verify).toHaveBeenCalledWith(expect.objectContaining({userId:"owner-a",buildProjectId:"project-a",sourceVersion:3,sourceKind:"saved",edits:[],workspace:saved.workspace,requireRuntimeReceipt:true}));
    expect(m.current).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({codeProject:{ownerId:"owner-a",archivedAt:null,currentVersion:3}})}));
  });
  it("rejects a stale completion after the actual build returns",async()=>{
    m.current.mockResolvedValue(null);expect((await send()).status).toBe(409);expect(m.verify).toHaveBeenCalledTimes(1);
  });
  it("rejects cross-origin, no entitlement, missing project, stale input and client source fields before building",async()=>{
    m.origin.mockReturnValue(false);expect((await send()).status).toBe(403);m.origin.mockReturnValue(true);
    m.access.mockResolvedValue({userId:"owner-a",entitlements:[]});m.freeAuthorize.mockResolvedValueOnce({kind:"denied",code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});expect((await send()).status).toBe(403);
    m.access.mockResolvedValue({userId:"owner-a",entitlements:["build_ai_edit"]});m.project.mockResolvedValue(null);expect((await send()).status).toBe(404);
    m.project.mockResolvedValue(saved);expect((await send({sourceVersion:2})).status).toBe(409);
    expect((await send({sourceVersion:3,files:[]})).status).toBe(400);expect(m.verify).not.toHaveBeenCalled();
  });
  it("reports a missing saved specification without running a build",async()=>{
    m.project.mockResolvedValue({...saved,specification:null});
    const response=await send();expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ok:false,code:"BUILD_VERIFY_SPECIFICATION_MISSING"});
    expect(m.verify).not.toHaveBeenCalled();expect(m.legacy).not.toHaveBeenCalled();
  });
  it("allows the scoped Free owner to verify saved TanStack source using read-only policy",async()=>{
    m.access.mockResolvedValue({userId:"owner-a",entitlements:[]});
    expect((await send()).status).toBe(200);
    expect(m.freeAuthorize).toHaveBeenCalledWith({userId:"owner-a",entitlements:[]},"edit");
    expect(m.paidDenial).not.toHaveBeenCalled();
    expect(m.verify).toHaveBeenCalledWith(expect.objectContaining({userId:"owner-a",edits:[],sourceKind:"saved",requireRuntimeReceipt:true}));
    expect(m.legacy).not.toHaveBeenCalled();
  });
  it("does not bypass denied Free or paid policy, including availability failures",async()=>{
    m.access.mockResolvedValue({userId:"owner-a",entitlements:[]});
    m.freeAuthorize.mockResolvedValue({kind:"denied",code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
    expect((await send()).status).toBe(403);
    m.freeAuthorize.mockResolvedValue({kind:"denied",code:"BUILDER_V1_ACCESS_UNAVAILABLE",status:503});
    expect((await send()).status).toBe(503);
    m.access.mockResolvedValue({userId:"owner-a",entitlements:["build_ai_edit"]});
    m.paidDenial.mockResolvedValue({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
    expect((await send()).status).toBe(403);expect(m.verify).not.toHaveBeenCalled();
  });
  it("keeps Free verification bound to the saved project, current version and TanStack stack",async()=>{
    m.access.mockResolvedValue({userId:"owner-a",entitlements:[]});
    m.project.mockResolvedValue(null);expect((await send()).status).toBe(404);
    m.project.mockResolvedValue(saved);expect((await send({sourceVersion:2})).status).toBe(409);
    vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","");expect((await send()).status).toBe(200);
    expect(m.verify).toHaveBeenCalledOnce();m.verify.mockClear();
    m.project.mockResolvedValue({...saved,stackId:"react-vite-v1"});expect((await send()).status).toBe(422);
    expect(m.verify).not.toHaveBeenCalled();expect(m.legacy).not.toHaveBeenCalled();
  });
  const delegated={userId:"owner-a",entitlements:[],supportActor:{userId:"admin-a",targetId:"owner-a",sessionHash:"session-hash",reason:"Authorized support"}};
  it("allows an authorized delegated administrator to verify without customer AI entitlement or funding",async()=>{
    m.access.mockResolvedValue(delegated);m.adminOverride.mockResolvedValue(true);
    m.freeAuthorize.mockResolvedValue({kind:"denied",code:"V1_FREE_ACTIVATION_REQUIRED",status:403});
    expect((await send()).status).toBe(200);
    expect(m.assertSupport).toHaveBeenCalledTimes(2);
    expect(m.adminOverride).toHaveBeenCalledWith("admin-a");
    expect(m.freeAuthorize).not.toHaveBeenCalled();expect(m.paidDenial).not.toHaveBeenCalled();
    expect(m.verify).toHaveBeenCalledWith(expect.objectContaining({userId:"owner-a",sourceVersion:3,requireRuntimeReceipt:true,edits:[]}));
  });
  it("keeps customer policy when the administrator override is disabled",async()=>{
    m.access.mockResolvedValue(delegated);m.freeAuthorize.mockResolvedValue({kind:"denied",code:"V1_FREE_ACTIVATION_REQUIRED",status:403});
    expect((await send()).status).toBe(403);expect(m.verify).not.toHaveBeenCalled();
  });
  it("rejects an invalid, mismatched or revoked delegation before building",async()=>{
    m.adminOverride.mockResolvedValue(true);
    m.access.mockResolvedValue({...delegated,supportActor:{...delegated.supportActor,targetId:"other"}});
    expect((await send()).status).toBe(403);
    m.access.mockResolvedValue({...delegated,supportActor:{...delegated.supportActor,sessionHash:undefined}});
    expect((await send()).status).toBe(403);
    m.access.mockResolvedValue(delegated);m.assertSupport.mockRejectedValue(Error("SUPPORT_ACCESS_DENIED"));
    expect((await send()).status).toBe(403);expect(m.verify).not.toHaveBeenCalled();
  });
  it("rejects results if delegated authority or override is revoked during verification",async()=>{
    m.access.mockResolvedValue(delegated);m.adminOverride.mockResolvedValue(true);
    m.assertSupport.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("SUPPORT_ACCESS_DENIED"));
    expect((await send()).status).toBe(403);
    m.assertSupport.mockResolvedValue(undefined);m.adminOverride.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await send()).status).toBe(403);
  });
  it("preserves owner and version checks for delegated verification",async()=>{
    m.access.mockResolvedValue(delegated);m.adminOverride.mockResolvedValue(true);
    m.project.mockResolvedValue(null);expect((await send()).status).toBe(404);
    m.project.mockResolvedValue(saved);expect((await send({sourceVersion:2})).status).toBe(409);
    expect(m.verify).not.toHaveBeenCalled();
  });
  it("does not require an operator rollout flag for the ordinary lane",async()=>{
    vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","");
    const response=await send();expect(response.status).toBe(200);
    expect(m.verify).toHaveBeenCalledOnce();
  });
});
