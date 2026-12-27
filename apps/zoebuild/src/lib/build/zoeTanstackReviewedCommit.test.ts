import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { sha256 } from "./zoeTargetedSourceEdit";
import { commitVerifiedTanstackReviewedEdit } from "./zoeTanstackReviewedCommit";

// Reviewed executable edits require runtime evidence even with local rollout flags.
// The browser-specific test below opts in independently; do not depend on shell env.
beforeEach(()=>vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","0"));
afterEach(()=>vi.unstubAllEnvs());

type ParametersOfCommit = Parameters<typeof commitVerifiedTanstackReviewedEdit>;
type Dependencies = ParametersOfCommit[1];
type Input = ParametersOfCommit[0];

const original = "import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>Before</main>});";
const changed = "import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>After</main>});";
function workspace(extraFiles:Record<string,string> = {}): WorkspaceStateV2 {
  const files = {
    "src/router.tsx":"export const router = {};",
    "src/routes/__root.tsx":"export const Route = {};",
    "src/routes/index.tsx":original,
    "src/styles.css":"body { background: white; }",
    "src/components/Hero.tsx":"export const Hero=()=> <h1>Before</h1>;",
    ...extraFiles,
  };
  const nodes: Record<string,unknown>[]=[];
  const folders=new Map<string,string>();
  for (const [path,content] of Object.entries(files)) {
    const parts=path.split("/"); let parentId:string|null=null;
    for (let i=0;i<parts.length-1;i++) {
      const key=parts.slice(0,i+1).join("/");
      if (!folders.has(key)) {
        const id=`folder:${key}`;folders.set(key,id);
        nodes.push({id,kind:"folder",name:parts[i],parentId,createdAt:1,updatedAt:1});
      }
      parentId=folders.get(key)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:parts.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  const activeFileId="file:src/routes/index.tsx";
  return {version:2,language:"web",nodes,activeFileId,entryFileId:activeFileId,
    openTabs:[activeFileId],expanded:["folder:src"],stdin:"",leftPct:25} as unknown as WorkspaceStateV2;
}
const edits=()=>[{path:"src/routes/index.tsx",beforeSha256:sha256(original),content:changed}];
const build=():Input=>({userId:"owner-1",buildProjectId:"project-1",workspace:workspace(),
  edits:edits(),specification:{} as Input["specification"],sourceVersion:12,baseVersion:12,
  verificationId:"build-verify-1"});
const validReceipt=()=>({state:"passed",reason:"runner-passed",sourceVersion:12,
  verificationId:"build-verify-1",snapshotSha256:"a".repeat(64),artifactSha256:"b".repeat(64),
  capacitySource:null,browser:"not-run"} as const);
const runtimeReceipt=()=>({...validReceipt(),browser:"smoke-passed",runtimeSmoke:{state:"passed",artifactSha256:"b".repeat(64),homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}});
function deps(receipt: unknown = runtimeReceipt()) {
  const verify=vi.fn(async (_request:Parameters<Dependencies["verify"]>[0]) =>
    receipt as Awaited<ReturnType<Dependencies["verify"]>>);
  const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0]) => ({sourceVersion:13}));
  return {verify,persist,dependencies:{verify,persist} as Dependencies};
}

describe("P3B7E4B2D trusted reviewed TanStack source commit",()=>{
  it("verifies only the current owner-read candidate, then saves the exact edited workspace with baseVersion CAS",async()=>{
    const input=build(), d=deps();
    const output=await commitVerifiedTanstackReviewedEdit(input,d.dependencies);
    expect(output).toMatchObject({kind:"saved",sourceVersion:13});
    expect(d.verify).toHaveBeenCalledTimes(1);
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({
      userId:"owner-1",buildProjectId:"project-1",sourceVersion:12,
      verificationId:"build-verify-1",edits:edits(),workspace:input.workspace,
    }));
    expect(d.persist).toHaveBeenCalledTimes(1);
    const saved=d.persist.mock.calls[0]![0] as {workspace: WorkspaceStateV2; baseVersion:number};
    expect(saved.baseVersion).toBe(12);
    expect(saved.workspace.nodes.some(n=>n.kind==="file" && n.content===changed)).toBe(true);
    expect(input.workspace.nodes.some(n=>n.kind==="file" && n.content===original)).toBe(true);
    expect(input.workspace.nodes.some(n=>n.kind==="file" && n.content===changed)).toBe(false);
    expect(d.verify.mock.invocationCallOrder[0]).toBeLessThan(d.persist.mock.invocationCallOrder[0]);
  });
  it("rejects stale base versions and stale file hashes before contacting the Runner",async()=>{
    for (const changedInput of [
      {...build(),baseVersion:11},
      {...build(),edits:[{...edits()[0],beforeSha256:"0".repeat(64)}]},
    ]) {
      const d=deps();
      await expect(commitVerifiedTanstackReviewedEdit(changedInput,d.dependencies)).rejects.toThrow();
      expect(d.verify).not.toHaveBeenCalled();
      expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("never commits a failed build, an outage, or a capacity failure",async()=>{
    for (const receipt of [
      {...validReceipt(),state:"failed",reason:"runner-build-rejected",artifactSha256:null},
      {...validReceipt(),state:"not-run",reason:"runner-timeout",artifactSha256:null},
      {...validReceipt(),state:"not-run",reason:"capacity",artifactSha256:null},
    ]) {
      const d=deps(receipt);
      expect(await commitVerifiedTanstackReviewedEdit(build(),d.dependencies)).toMatchObject({kind:"not-verified"});
      expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("rejects forged or mismatched receipts even when the state says passed",async()=>{
    for (const receipt of [
      {...validReceipt(),sourceVersion:11},
      {...validReceipt(),verificationId:"another-request"},
      {...validReceipt(),reason:"runner-transport"},
      {...validReceipt(),snapshotSha256:"invalid"},
      {...validReceipt(),artifactSha256:null},
      {...validReceipt(),browser:"passed"},
    ]) {
      const d=deps(receipt);
      const outcome=await commitVerifiedTanstackReviewedEdit(build(),d.dependencies);
      expect(outcome).toMatchObject({kind:"not-verified",verification:{state:"not-run",reason:"runner-response-mismatch"}});
      expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("keeps a save-time race fail closed; compilation cannot override the transactional CAS",async()=>{
    const d=deps();
    const conflict=new Error("BUILD_SOURCE_CONFLICT");
    const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>{throw conflict;});
    await expect(commitVerifiedTanstackReviewedEdit(build(),{...d.dependencies,persist})).rejects.toBe(conflict);
    expect(d.verify).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledTimes(1);
  });
  it("requires the one next durable revision before acknowledging a save",async()=>{
    for(const sourceVersion of [12,14]){
      await expect(commitVerifiedTanstackReviewedEdit(build(),{...deps().dependencies,
        persist:async()=>({sourceVersion})})).rejects.toThrow("invalid version");
    }
  });
  it("reports project disappearance without claiming saved source",async()=>{
    const d=deps();const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>null);
    expect(await commitVerifiedTanstackReviewedEdit(build(),{...d.dependencies,persist})).toMatchObject({kind:"not-found"});
  });
  it("source route keeps generation gated, authorizes apply and uses the existing CAS writer",async()=>{
    const fs=await import("node:fs");
    const source=fs.readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    const post=source.slice(source.indexOf("export async function executeZoeEdit("),source.indexOf("export async function applyZoeEdit("));
    const patch=source.slice(source.indexOf("export async function applyZoeEdit("));
    expect(post).toContain("zoeTanstackEditRuntimeGate(project.stackId)");
    expect(post).not.toContain("commitVerifiedTanstackReviewedEdit(");
    expect(patch).toContain('if (project.stackId === "tanstack-start-v1")');
    expect(patch).toContain("commitVerifiedTanstackReviewedEdit(");
    expect(patch).toContain("verify:async request=>{");
    expect(patch).toContain("const verification=await verifyTanstackWorkerEditCandidate({...request,");
    expect(patch).toContain("retainedVerification:task.draft.state.verifiedCandidate");
    const retain = patch.indexOf("await store.preserve({...d.state,verifiedCandidate:verification},d.state)");
    const persist = patch.indexOf("persist:async ({workspace,baseVersion,verifiedVariants})");
    expect(retain).toBeGreaterThan(patch.indexOf("const verification=await verifyTanstackWorkerEditCandidate("));
    expect(persist).toBeGreaterThan(retain);
    expect(patch).toContain("saveBuildProjectSourceCommand({");
    // The reviewed save must use the canonical CAS writer with the freshly
    // authorized support actor and the existing verification/commit evidence.
    const reviewedPersist=patch.slice(persist,patch.indexOf('if (outcome.kind === "not-verified")',persist));
    expect(reviewedPersist).toContain("const writer=createPrismaBuildProjectSourceWriter(prisma,");
    expect(reviewedPersist).toContain("...(fresh.supportActor?{supportActor:fresh.supportActor}:{})");
    expect(reviewedPersist).toContain("...(verifiedVariants?{verifiedManagedVariants:verifiedVariants}:{})");
    expect(reviewedPersist).toContain("...(agentCommit?{agentCommit}:{})");
    expect(reviewedPersist).toContain("return saveBuildProjectSourceCommand({access:fresh,buildProjectId,baseVersion,workspace,writer});");
    expect(patch).toContain('code:"BUILD_EDIT_BUILD_NOT_VERIFIED"');
  });
});

function stylesheetInput(): Input {
  return {...build(),allowDevelopmentStylesheetSave:true,edits:[{
    path:"src/styles.css",beforeSha256:sha256("body { background: white; }"),
    content:"body { background: lightblue; }",
  }]};
}

describe("AI5D2C shared development source save",()=>{
  it("saves an eligible exact stylesheet candidate through the same CAS port without production compilation",async()=>{
    const input=stylesheetInput(), d=deps();
    const result=await commitVerifiedTanstackReviewedEdit(input,d.dependencies);
    expect(result).toEqual({kind:"saved",sourceVersion:13,verification:null});
    expect(d.verify).not.toHaveBeenCalled();
    expect(d.persist).toHaveBeenCalledTimes(1);
    const saved=d.persist.mock.calls[0]![0];
    expect(saved.baseVersion).toBe(12);
    expect(saved.workspace.nodes.filter(n=>n.kind==="file" && n.name!=="styles.css"))
      .toEqual(input.workspace.nodes.filter(n=>n.kind==="file" && n.name!=="styles.css"));
    expect(saved.workspace.nodes.find(n=>n.kind==="file" && n.name==="styles.css"))
      .toMatchObject({content:"body { background: lightblue; }"});
  });
  it("keeps full verification for disabled rollout, new files, other paths and mixed edits",async()=>{
    const style=(stylesheetInput().edits as Array<{path:string;beforeSha256:string;content:string}>)[0]!;
    for(const input of [
      {...stylesheetInput(),allowDevelopmentStylesheetSave:false},
      {...build(),allowDevelopmentStylesheetSave:true},
      {...stylesheetInput(),edits:[style,...edits()]},
      {...stylesheetInput(),edits:[{path:"src/components/New.css",create:true,beforeSha256:sha256(""),content:"body { color: blue; }"}]},
    ]) {
      const d=deps({...validReceipt(),state:"failed",reason:"runner-build-rejected",artifactSha256:null});
      expect(await commitVerifiedTanstackReviewedEdit(input,d.dependencies)).toMatchObject({kind:"not-verified"});
      expect(d.verify).toHaveBeenCalledTimes(1);
      expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("rejects stale, unchanged, forged hash and protected-path edits before either port",async()=>{
    const style=(stylesheetInput().edits as Array<{path:string;beforeSha256:string;content:string}>)[0]!;
    for(const input of [
      {...stylesheetInput(),baseVersion:11},
      {...stylesheetInput(),edits:[{...style,beforeSha256:"0".repeat(64)}]},
      {...stylesheetInput(),edits:[{...style,content:"body { background: white; }"}]},
      {...stylesheetInput(),edits:[{...style,path:"src/router.tsx"}]},
    ]) {
      const d=deps();
      await expect(commitVerifiedTanstackReviewedEdit(input,d.dependencies)).rejects.toThrow();
      expect(d.verify).not.toHaveBeenCalled();
      expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("preserves the CAS conflict and missing-project behavior on the development lane",async()=>{
    const d=deps(), conflict=new Error("BUILD_SOURCE_CONFLICT");
    const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>{throw conflict;});
    await expect(commitVerifiedTanstackReviewedEdit(stylesheetInput(),{...d.dependencies,persist})).rejects.toBe(conflict);
    const missing=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>null);
    expect(await commitVerifiedTanstackReviewedEdit(stylesheetInput(),{...d.dependencies,persist:missing})).toEqual({kind:"not-found",verification:null});
    expect(d.verify).not.toHaveBeenCalled();
  });
  it("keeps rollout server-owned and both edit origins on the same persistence and preview path",async()=>{
    const fs=await import("node:fs");
    const read=(path:string)=>fs.readFileSync(new URL(path,import.meta.url),"utf8");
    const ai=read("./zoeAssistantEditService.ts");
    const manual=read("../../app/api/build/projects/[buildProjectId]/source/route.ts");
    const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(ai).toContain('allowDevelopmentStylesheetSave:!task?.draft.savedRepair && !placement && process.env.NODE_ENV === "development" && body.requireWorkerVerification !== true');
    expect(ai).not.toContain("body.allowDevelopmentStylesheetSave");
    for(const route of [ai,manual]) {
      expect(route).toContain("saveBuildProjectSourceCommand({");
      expect(route).toContain("createPrismaBuildProjectSourceWriter(prisma");
      if (route === manual) {
        expect(route).toContain("access.supportActor?{supportActor:access.supportActor}:{}");
      }
      expect(route).toContain("requireAuthority:true");
    }
    expect(shell.match(/useProjectDevelopmentPreview\(\{/g)).toHaveLength(1);
    expect(shell).toContain("setPreviewSourceVersion(latest.sourceVersion)");
    expect(shell).toContain("setPreviewSourceVersion(current => Math.max(current, sourceVersion))");
    expect(shell).toContain("if (codeDirtyRef.current) throw new Error(\"APPLIED_EDITOR_BECAME_DIRTY\")");
  });
});


describe("AI5D2H local presentation development save",()=>{
  const failed={...validReceipt(),state:"failed",reason:"runner-build-rejected",artifactSha256:null};
  const style=()=> (stylesheetInput().edits as Array<{path:string;beforeSha256:string;content:string}>)[0]!;
  it("saves an existing component, TSX route and CSS together in one canonical CAS",async()=>{
    const hero={path:"src/components/Hero.tsx",beforeSha256:sha256("export const Hero=()=> <h1>Before</h1>;"),
      content:"export const Hero=()=> <h1>After</h1>;"};
    const input={...build(),allowDevelopmentPresentationSave:true,edits:[...edits(),style(),hero]};
    const d=deps();
    expect(await commitVerifiedTanstackReviewedEdit(input,d.dependencies)).toEqual({kind:"saved",sourceVersion:13,verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));
    expect(d.persist).toHaveBeenCalledTimes(1);
    const saved=d.persist.mock.calls[0]![0];
    expect(saved.baseVersion).toBe(12);
    expect(saved.workspace.nodes.find(n=>n.id==="file:src/routes/index.tsx")).toMatchObject({content:changed});
    expect(saved.workspace.nodes.find(n=>n.id==="file:src/styles.css")).toMatchObject({content:style().content});
    expect(saved.workspace.nodes.find(n=>n.id==="file:src/components/Hero.tsx")).toMatchObject({content:hero.content});
    expect(input.workspace.nodes.find(n=>n.id==="file:src/routes/index.tsx")).toMatchObject({content:original});
  });
  it("does not save part of a multi-file edit if another hash is stale",async()=>{
    const d=deps();
    await expect(commitVerifiedTanstackReviewedEdit({...build(),allowDevelopmentPresentationSave:true,
      edits:[...edits(),{...style(),beforeSha256:"0".repeat(64)}]},d.dependencies)).rejects.toThrow();
    expect(d.verify).not.toHaveBeenCalled();expect(d.persist).not.toHaveBeenCalled();
  });
  it("keeps production and new-file proposals on full trusted verification",async()=>{
    for(const input of [
      {...build(),allowDevelopmentPresentationSave:false,edits:[...edits(),style()]},
      {...build(),allowDevelopmentPresentationSave:true,edits:[...edits(),{path:"src/components/New.css",create:true,beforeSha256:sha256(""),content:".new {color:blue}"}]},
    ]) {
      const d=deps(failed);
      expect(await commitVerifiedTanstackReviewedEdit(input,d.dependencies)).toMatchObject({kind:"not-verified"});
      expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("keeps save conflicts atomic for the new lane",async()=>{
    const d=deps();const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>{throw new Error("CAS conflict");});
    await expect(commitVerifiedTanstackReviewedEdit({...build(),allowDevelopmentPresentationSave:true,
      edits:[...edits(),style()]},{...d.dependencies,persist})).rejects.toThrow("CAS conflict");
    expect(persist).toHaveBeenCalledTimes(1);expect(d.verify).toHaveBeenCalledOnce();
  });
});

describe("AI5E creation remains compile-before-commit",()=>{
  const page={path:"src/routes/about.tsx",create:true as const,beforeSha256:sha256(""),
    content:"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/about')({component:()=> <main>About</main>});"};
  const component={path:"src/components/AboutCard.tsx",create:true as const,beforeSha256:sha256(""),
    content:"export const AboutCard=()=> <article>About</article>;"};
  it("creates both files and edits the existing page with one verified CAS save",async()=>{
    const input={...build(),allowDevelopmentPresentationSave:true,edits:[page,component,...edits()]};
    const d=deps();
    expect(await commitVerifiedTanstackReviewedEdit(input,d.dependencies)).toMatchObject({kind:"saved",sourceVersion:13,verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).toHaveBeenCalledTimes(1);
    expect(d.verify.mock.invocationCallOrder[0]).toBeLessThan(d.persist.mock.invocationCallOrder[0]);
    const saved=d.persist.mock.calls[0]![0];
    expect(saved.workspace.nodes.find(n=>n.kind==="file" && n.name==="about.tsx")).toMatchObject({content:page.content});
    expect(saved.workspace.nodes.find(n=>n.kind==="file" && n.name==="AboutCard.tsx")).toMatchObject({content:component.content});
    expect(input.workspace.nodes.some(n=>n.name==="about.tsx")).toBe(false);
  });
  it("rejects creation hash and existing path conflicts before build or save",async()=>{
    for(const bad of [{...page,beforeSha256:"a".repeat(64)},{...component,path:"src/components/Hero.tsx"}]){
      const d=deps();
      await expect(commitVerifiedTanstackReviewedEdit({...build(),allowDevelopmentPresentationSave:true,edits:[bad,...edits()]},d.dependencies)).rejects.toThrow();
      expect(d.verify).not.toHaveBeenCalled();expect(d.persist).not.toHaveBeenCalled();
    }
  });
});


describe("AI5G local creation development lane",()=>{
  const page={path:"src/routes/about.tsx",create:true as const,beforeSha256:sha256(""),
    content:"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/about')({component:()=> <main>About</main>});"};
  const component={path:"src/components/AboutCard.tsx",create:true as const,beforeSha256:sha256(""),
    content:"export const AboutCard=()=> <article>About</article>;"};
  const input=()=>({...build(),allowDevelopmentCreationSave:true,edits:[page,component,...edits()]});
  const failed={...validReceipt(),state:"failed",reason:"runner-build-rejected",artifactSha256:null};
  it("saves a flat route, component and existing page together after runtime verification",async()=>{
    const request=input(),d=deps();
    expect(await commitVerifiedTanstackReviewedEdit(request,d.dependencies)).toEqual({kind:"saved",sourceVersion:13,verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));expect(d.persist).toHaveBeenCalledTimes(1);
    const saved=d.persist.mock.calls[0]![0];
    expect(saved.baseVersion).toBe(12);
    expect(saved.workspace.nodes.find(n=>n.kind==="file" && n.name==="about.tsx")).toMatchObject({content:page.content});
    expect(saved.workspace.nodes.find(n=>n.kind==="file" && n.name==="AboutCard.tsx")).toMatchObject({content:component.content});
    expect(saved.workspace.nodes.find(n=>n.id==="file:src/routes/index.tsx")).toMatchObject({content:changed});
    expect(request.workspace.nodes.some(n=>n.name==="about.tsx")).toBe(false);
  });
  it("keeps the Worker gate when local creation rollout is disabled",async()=>{
    const d=deps(failed);
    expect(await commitVerifiedTanstackReviewedEdit({...input(),allowDevelopmentCreationSave:false},d.dependencies)).toMatchObject({kind:"not-verified"});
    expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).not.toHaveBeenCalled();
  });
  it("keeps the Worker gate on ambiguous route graphs, overlapping branches or unknown route conventions",async()=>{
    for (const path of ["src/routes/about.index.tsx","src/routes/about/index.tsx","src/routes/about/team.tsx","src/routes/$slug.tsx"]) {
      const d=deps(failed);
      expect(await commitVerifiedTanstackReviewedEdit({...input(),workspace:workspace({[path]:"export const Route = {};"})},d.dependencies)).toMatchObject({kind:"not-verified"});
      expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("allows component-only creation without modifying an existing complex route graph",async()=>{
    const d=deps();
    expect(await commitVerifiedTanstackReviewedEdit({...input(),edits:[component],workspace:workspace({"src/routes/$slug.tsx":"export const Route = {};"})},d.dependencies)).toMatchObject({kind:"saved",verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));expect(d.persist).toHaveBeenCalledTimes(1);
  });
  it("preserves stale hashes, invalid creation, duplicates and atomic CAS failure",async()=>{
    for(const request of [{...input(),baseVersion:11},{...input(),edits:[page,{...component,beforeSha256:"0".repeat(64)}]},
      {...input(),edits:[page,page]},{...input(),edits:[{...component,path:"src/components/Hero.tsx"}]}]) {
      const d=deps();await expect(commitVerifiedTanstackReviewedEdit(request,d.dependencies)).rejects.toThrow();
      expect(d.verify).not.toHaveBeenCalled();expect(d.persist).not.toHaveBeenCalled();
    }
    const d=deps(), conflict=new Error("CAS conflict");
    const persist=vi.fn(async (_request:Parameters<Dependencies["persist"]>[0])=>{throw conflict;});
    await expect(commitVerifiedTanstackReviewedEdit(input(),{...d.dependencies,persist})).rejects.toBe(conflict);
    expect(d.verify).toHaveBeenCalledOnce();expect(persist).toHaveBeenCalledTimes(1);
  });
  it("does not broaden the fast lane to unsupported new paths",async()=>{
    const d=deps(failed);
    const nested={...page,path:"src/routes/about/team.tsx",content:page.content.replace("/about","/about/team")};
    expect(await commitVerifiedTanstackReviewedEdit({...input(),edits:[nested]},d.dependencies)).toMatchObject({kind:"not-verified"});
    expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).not.toHaveBeenCalled();
  });
  it("keeps the rollout server-owned",async()=>{
    const fs=await import("node:fs");
    const source=fs.readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    expect(source).toContain('allowDevelopmentCreationSave:!task?.draft.savedRepair && !placement && process.env.NODE_ENV === "development" && body.requireWorkerVerification !== true');
    expect(source).not.toContain("body.allowDevelopmentCreationSave");
  });
});


describe("AI5G2 route plus navigation creation",()=>{
  it("verifies a new flat page, existing shared layout and CSS with another public page present",async()=>{
    const layout="export const SiteLayout=()=> <nav>Home About</nav>;";
    const d=deps();
    const request={...build(),allowDevelopmentCreationSave:true,
      workspace:workspace({"src/layouts/SiteLayout.tsx":layout,
        "src/routes/about.tsx":"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/about')({component:()=> <main>About</main>});"}),
      edits:[{path:"src/routes/contact.tsx",create:true as const,beforeSha256:sha256(""),
        content:"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/contact')({component:()=> <main>Contact</main>});"},
        {path:"src/layouts/SiteLayout.tsx",beforeSha256:sha256(layout),content:layout.replace("Home About","Home About Contact")},
        ...(stylesheetInput().edits as Array<{path:string;beforeSha256:string;content:string}>)]};
    expect(await commitVerifiedTanstackReviewedEdit(request,d.dependencies)).toEqual({kind:"saved",sourceVersion:13,verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));expect(d.persist).toHaveBeenCalledTimes(1);
    expect(d.persist.mock.calls[0]![0].workspace.nodes.find(n=>n.name==="contact.tsx")).toMatchObject({content:request.edits[0]!.content});
    expect(d.persist.mock.calls[0]![0].workspace.nodes.find(n=>n.name==="SiteLayout.tsx")).toMatchObject({content:request.edits[1]!.content});
  });
});


describe("AI5G3 canonical protected health route",()=>{
  const health="import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/api/health')({server:{handlers:{GET:()=> new Response('ok')}}});";
  const healthPath="src/routes/api.health.ts";
  const page={path:"src/routes/services.tsx",create:true as const,beforeSha256:sha256(""),
    content:"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/services')({component:()=> <main>Services</main>});"};
  const request=(extra:Record<string,string>={})=>({...build(),allowDevelopmentCreationSave:true,
    workspace:workspace({[healthPath]:health,...extra}),edits:[page,...edits()]});
  const failed={...validReceipt(),state:"failed",reason:"runner-build-rejected",artifactSha256:null};
  it("allows unrelated public creation and preserves the exact health endpoint bytes",async()=>{
    const d=deps();
    expect(await commitVerifiedTanstackReviewedEdit(request(),d.dependencies)).toEqual({kind:"saved",sourceVersion:13,verification:runtimeReceipt()});
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));expect(d.persist).toHaveBeenCalledTimes(1);
    expect(d.persist.mock.calls[0]![0].workspace.nodes.find(n=>n.id===`file:${healthPath}`)).toMatchObject({content:health});
  });
  it("does not exempt other server routes, dynamic routes or collisions",async()=>{
    for(const path of ["src/routes/api.other.ts","src/routes/$slug.tsx","src/routes/services/index.tsx"]){
      const d=deps(failed);
      expect(await commitVerifiedTanstackReviewedEdit(request({[path]:"export const Route = {};"}),d.dependencies)).toMatchObject({kind:"not-verified"});
      expect(d.verify).toHaveBeenCalledTimes(1);expect(d.persist).not.toHaveBeenCalled();
    }
  });
  it("does not permit editing or creating protected API routes",async()=>{
    for(const edit of [{path:healthPath,beforeSha256:sha256(health),content:health.replace("'ok'","'changed'")},
      {path:"src/routes/api.other.ts",create:true as const,beforeSha256:sha256(""),content:health.replace("/api/health","/api/other")}]){
      const d=deps();await expect(commitVerifiedTanstackReviewedEdit({...request(),edits:[page,edit]},d.dependencies)).rejects.toThrow();
      expect(d.verify).not.toHaveBeenCalled();expect(d.persist).not.toHaveBeenCalled();
    }
  });
});

it("requires HTTP smoke before a runtime-gated reviewed save, even for local presentation edits",async()=>{
  const input={...stylesheetInput(),requireRuntimeReceipt:true};
  const missing=deps(validReceipt());
  await expect(commitVerifiedTanstackReviewedEdit(input,missing.dependencies)).resolves.toMatchObject({kind:"not-verified"});
  expect(missing.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true}));
  expect(missing.persist).not.toHaveBeenCalled();
  const receipt=validReceipt();
  const failed=deps({...receipt,runtimeSmoke:{state:"failed",stage:"ssr",artifactSha256:receipt.artifactSha256,homeStatus:500}});
  await expect(commitVerifiedTanstackReviewedEdit(input,failed.dependencies)).resolves.toMatchObject({kind:"not-verified"});
  expect(failed.persist).not.toHaveBeenCalled();
  const pass=deps({...receipt,browser:"smoke-passed",runtimeSmoke:{state:"passed",artifactSha256:receipt.artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}});
  await expect(commitVerifiedTanstackReviewedEdit(input,pass.dependencies)).resolves.toMatchObject({kind:"saved"});
  expect(pass.persist).toHaveBeenCalledTimes(1);
});


it("requires matching home-page browser evidence before saving when enabled",async()=>{
  vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","1");
  try {
    const input={...stylesheetInput(),requireRuntimeReceipt:true};
    const receipt=validReceipt();
    const smoke={state:"passed" as const,artifactSha256:receipt.artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const};
    for(const invalid of [{...receipt,runtimeSmoke:smoke}, {...receipt,browser:"smoke-passed" as const,runtimeSmoke:smoke}, {...receipt,browser:"smoke-passed" as const,runtimeSmoke:{...smoke,browserSmoke:"passed" as const,artifactSha256:"c".repeat(64)}}]){
      const d=deps(invalid);
      await expect(commitVerifiedTanstackReviewedEdit(input,d.dependencies)).resolves.toMatchObject({kind:"not-verified"});
      expect(d.persist).not.toHaveBeenCalled();
    }
    const pass=deps({...receipt,browser:"smoke-passed",runtimeSmoke:{...smoke,browserSmoke:"passed"}});
    await expect(commitVerifiedTanstackReviewedEdit(input,pass.dependencies)).resolves.toMatchObject({kind:"saved"});
    expect(pass.persist).toHaveBeenCalledTimes(1);
  }finally{vi.unstubAllEnvs();}
});

describe("native media reviewed-save boundary",()=>{
  it("uses one prepared candidate for the browser gate and atomic persistence with server-only pins",async()=>{
    const receipt=validReceipt();
    const d=deps({...receipt,browser:"smoke-passed",runtimeSmoke:{state:"passed",artifactSha256:receipt.artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}});
    const nativeWorkspace=workspace({"src/routes/index.tsx":changed});
    const pins=[{nodeId:"native_test",asset:{ownerId:"owner-1",buildProjectId:"project-1",assetId:"variant_test",objectKey:"private-key",sha256:"a".repeat(64),mimeType:"image/webp",byteLength:32}}];
    const prepareNative=vi.fn(async()=>({workspace:nativeWorkspace,verifiedVariants:pins}));
    expect(await commitVerifiedTanstackReviewedEdit({...build(),allowDevelopmentPresentationSave:true},{...d.dependencies,prepareNative})).toMatchObject({kind:"saved"});
    expect(prepareNative).toHaveBeenCalledOnce();
    expect(d.verify).toHaveBeenCalledWith(expect.objectContaining({requireRuntimeReceipt:true,nativeCandidateWorkspace:nativeWorkspace}));
    expect(d.persist).toHaveBeenCalledWith({workspace:nativeWorkspace,baseVersion:12,verifiedVariants:pins});
  });
  it("never commits native media on compiler-only evidence",async()=>{
    const d=deps(validReceipt());const pins=[{nodeId:"native_test",asset:{ownerId:"owner-1",buildProjectId:"project-1",assetId:"variant_test",objectKey:"private-key",sha256:"a".repeat(64),mimeType:"image/webp",byteLength:32}}];
    const result=await commitVerifiedTanstackReviewedEdit(build(),{...d.dependencies,prepareNative:async w=>({workspace:w,verifiedVariants:pins})});
    expect(result.kind).toBe("not-verified");expect(d.persist).not.toHaveBeenCalled();
  });
});


describe("GEN13B4 verified first-save command routing",()=>{
  it("routes ordinary and standalone zero-base verified promotion to the initial command only after proof construction",async()=>{
    const fs=await import("node:fs");
    const route=fs.readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    const persist=route.slice(route.indexOf("persist:async ({workspace,baseVersion,verifiedVariants})"));
    expect(persist).toContain("if(!automatic||!agentCommit||(!initialVerification&&!sourceWarning)||!project.specification)");
    const first=persist.indexOf("if(baseVersion===0)return promoteInitialBuildProjectSourceCommand({");
    expect(first).toBeGreaterThan(persist.indexOf("initialWorkerPromotion:issueInitialWorkerPromotionProof({"));
    expect(persist.indexOf("return saveBuildProjectSourceCommand({")).toBeGreaterThan(first);
    const standalone=fs.readFileSync(new URL("./zoeStandaloneDraftMigration.ts",import.meta.url),"utf8");
    const promotion=standalone.slice(standalone.indexOf("async function saveScopedSourcePromotion("));
    expect(promotion).toContain("const result=proof.baseVersion===0\n    ? await promoteInitialBuildProjectSourceCommand({");
    expect(promotion.indexOf("assertStandalonePromotionWorkspace(commit,workspace)")).toBeLessThan(promotion.indexOf("? await promoteInitialBuildProjectSourceCommand({"));
    expect(promotion).toContain(": await saveBuildProjectSourceCommand({");
    expect(promotion).toContain("agentCommit:commit");
  });
});

it("rejects compiler-only evidence for executable changes even with local presentation flags",async()=>{
 const d=deps(validReceipt());
 expect(await commitVerifiedTanstackReviewedEdit({...build(),allowDevelopmentPresentationSave:true},d.dependencies)).toMatchObject({kind:"not-verified"});
 expect(d.persist).not.toHaveBeenCalled();
});
