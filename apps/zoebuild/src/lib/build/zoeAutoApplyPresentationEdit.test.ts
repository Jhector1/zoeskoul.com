import { describe, expect, it } from "vitest";
import { isExistingZoePresentationEdit, mayAutoApplyPresentationEdit, mayAutoApplyStyleEdit, isZoePresentationCreation, mayAutoApplyPresentationCreation, mayAutoApplyVerifiedTanstackEdit } from "./zoeAutoApplyStyleEdit";
import { readFileSync } from "node:fs";
const edit=(path:string,content="export const value = 1;")=>({path,content,beforeSha256:"a".repeat(64)});
const css=edit("src/styles.css","body {color:navy}");
const component=edit("src/components/Hero.tsx","export const Hero=()=> <h1>Hello</h1>;");
const page=edit("src/routes/index.tsx","export const Route=createFileRoute('/')({component:()=> <main>Hello</main>});");
const input={enabled:true,fresh:true,dirty:false,stackId:"tanstack-start-v1",sourceVersion:7,chatSourceVersion:7,
  proposal:{baseVersion:7,edits:[component,css,page]}};
describe("local presentation opt-in",()=>{
  it("accepts existing presentation files atomically while preserving old stylesheet policy",()=>{
    expect(mayAutoApplyPresentationEdit(input)).toBe(true);
    expect(mayAutoApplyStyleEdit(input)).toBe(false);
    expect(mayAutoApplyStyleEdit({...input,proposal:{baseVersion:7,edits:[css]}})).toBe(true);
  });
  it("rejects protected paths, creation, duplicates, empty content and oversize batches",()=>{
    for(const edits of [[edit("src/router.tsx")],[edit("src/routes/__root.tsx")],[edit("src/api/pay.ts")],
      [edit("src/providers/Auth.tsx")],[edit("src/components/server/Secret.tsx")],[{...component,create:true as const}],
      [component,component],[{...component,content:" "}],[{...component,beforeSha256:"bad"}],
      Array.from({length:6},(_,i)=>edit(`src/components/C${i}.tsx`))])
      expect(isExistingZoePresentationEdit(edits)).toBe(false);
  });
  it("rejects stale, dirty, recovered and failed proposals",()=>{
    for(const item of [{...input,enabled:false},{...input,fresh:false},{...input,dirty:true},
      {...input,sourceVersion:8},{...input,chatSourceVersion:6},{...input,stackId:"react-vite-v1"},
      {...input,proposal:{...input.proposal,buildVerification:{state:"failed" as const,sourceVersion:7}}}])
      expect(mayAutoApplyPresentationEdit(item)).toBe(false);
  });
  it("keeps preflight owner-only and prior to paid semantic intent, independent of auto-apply",()=>{
    const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const get=route.slice(route.indexOf("export async function readZoeEdit("),route.indexOf("export async function executeZoeEdit("));
    expect(get).toContain("requireAuthority:true");expect(get).toContain("resolveBuildAccess(access).canEditWithAi");
    expect(get).toContain("getBuildProjectCommand(");expect(get).not.toContain("saveBuildProjectSourceCommand(");
    expect(get).not.toContain("generateTanstackAgentProposal(");
    expect(shell).toContain("submitFreshZoeEditorCommand");
    expect(shell).not.toContain("/assistant/intent`");
    expect(shell).not.toContain('localEditMode ? "edit" : "context"');
    expect(route).toContain('allowDevelopmentPresentationSave:!task?.draft.savedRepair && !placement && process.env.NODE_ENV === "development" && body.requireWorkerVerification !== true');
    expect(route).not.toContain("body.allowDevelopmentPresentationSave");
  });
});

describe("AI5E fresh verified creation approval",()=>{
  const empty="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const newPage={path:"src/routes/about.tsx",content:"export const Route=createFileRoute('/about')({component:()=> <main>About</main>});",beforeSha256:empty,create:true as const};
  const newComponent={...component,path:"src/components/AboutCard.tsx",beforeSha256:empty,create:true as const};
  it("allows fresh bounded component/page creation but not the existing development save lane",()=>{
    const edits=[newPage,newComponent,css];
    expect(mayAutoApplyPresentationCreation({...input,proposal:{baseVersion:7,edits}})).toBe(true);
    expect(isExistingZoePresentationEdit(edits)).toBe(false);
  });
  it("rejects invalid route declarations, protected paths, forged empty hash and duplicate paths",()=>{
    for(const edits of [[{...newPage,content:newPage.content.replace('/about','/other')}],
      [{...newPage,path:"src/routes/api.tsx"}],[{...newPage,path:"src/routes/foo/about.tsx"}],
      [{...newComponent,path:"src/components/server/Private.tsx"}],
      [{...newComponent,beforeSha256:"a".repeat(64)}],[newComponent,newComponent],
      [newComponent,edit("src/router.tsx")],[css],Array.from({length:6},(_,i)=>({...newComponent,path:`src/components/C${i}.tsx`}))])
      expect(isZoePresentationCreation(edits)).toBe(false);
  });
  it("keeps stale, recovered, dirty, disabled and failed proposals in review",()=>{
    const candidate={...input,proposal:{baseVersion:7,edits:[newPage,css]}};
    for(const value of [{...candidate,dirty:true},{...candidate,fresh:false},{...candidate,enabled:false},
      {...candidate,sourceVersion:8},{...candidate,chatSourceVersion:8},
      {...candidate,proposal:{...candidate.proposal,buildVerification:{state:"failed" as const,sourceVersion:7}}}])
      expect(mayAutoApplyPresentationCreation(value)).toBe(false);
  });
  it("leaves creation verification, error notices and history selection on their existing authorities",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const hook=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    expect(shell).toContain("submitReviewedCandidateApproval({projectId,proposal:pendingFileEdit");
    expect(readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8")).toContain("mayAutoApplyVerifiedTanstackEdit({enabled:true");
    expect(shell).toContain("setHistoryFocusVersion(lastAppliedRevision.previousSavedVersion)");
    expect(shell).toContain("lastAppliedRevision.activeSavedVersion === chatSavedVersion");
    expect(hook).toContain('signal === "error" && bound && activeAttempt === attempt && activeSocket === next');
    expect(hook).toContain("if (observedVersion !== null) admissionCallbacksRef.current.onDevelopmentError?.(observedVersion)");
  });
});

describe("default local UI approval",()=>{
  it("defaults on for new TanStack editing and preserves fresh-request fences",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    expect(shell).toContain('const defaultAutoApply=props.project.stackId === "tanstack-start-v1";');
    expect(shell).toContain("const autoApplyStyles=defaultAutoApply;");
    expect(shell).toContain("setGenerationProject(props.project.buildProjectId)");
    expect(shell).not.toContain('checked={backgroundActive?savedTaskList?.autoApplyRequested===true:autoApplyStyles}');
    expect(shell).not.toContain('changeGenerationPreferences({autoApply:event.target.checked})');
    expect(shell).toContain("autoApplyVerified:repair?automaticRepair&&autoRepairEnabledRef.current:autoApplyStyles");
    const submit=readFileSync(new URL("./zoeFreshEditorSubmission.ts",import.meta.url),"utf8");
    expect(submit).toContain("autoApplyVerified:attempt.durableAutoApplyVerified");
    expect(submit).toContain("GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED");
    expect(shell).toContain('if (pendingWatchHandoff || savedHeadSyncPending || (props.project.stackId==="tanstack-start-v1"&&(!preferencesReady||savedExecutionState===undefined))');
    expect(shell).toContain("const preferencesReady=generationProject===props.project.buildProjectId;");
    expect(shell).toContain('if(error.status===401)setAssistantAuthNeeded(true)');
    expect(mayAutoApplyPresentationEdit({...input,enabled:false})).toBe(false);
  });
});


describe("COMMIT1 automatic application of complete verified candidates",()=>{
  const verified={...input,proposal:{baseVersion:7,edits:[component,css,page,
    {...edit("src/lib/cart.tsx"),create:true as const,beforeSha256:"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"},
    {...edit("src/routes/products.$productId.tsx","export const Route=createFileRoute('/products/$productId')({component:()=> <main>Product</main>});"),create:true as const,beforeSha256:"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"},
    edit("src/data/products.ts")],buildVerification:{state:"passed" as const,sourceVersion:7,browser:"smoke-passed" as const,snapshotSha256:"a".repeat(64),artifactSha256:"b".repeat(64)}}};
  it("honors opt-in for a fully verified multi-file application beyond the narrow presentation lane",()=>{
    expect(mayAutoApplyPresentationEdit(verified)).toBe(false);
    expect(mayAutoApplyPresentationCreation(verified)).toBe(false);
    expect(mayAutoApplyVerifiedTanstackEdit(verified)).toBe(true);
  });
  it("preserves pre-existing navigation but rejects new root-relative anchors",()=>{
    const beforePreview='export const Header=()=> <a href="/legacy">Before</a>';
    const existing={...component,beforePreview,content:beforePreview.replace("Before","After")};
    const eligible=(content:string)=>mayAutoApplyVerifiedTanstackEdit({...verified,
      proposal:{...verified.proposal,edits:[{...existing,content}]}});
    expect(eligible(existing.content)).toBe(true);
    expect(eligible(existing.content.replace("/legacy","/added"))).toBe(false);
  });
  it("retains freshness, source integrity, scope and verification fences",()=>{
    for(const override of [{enabled:false},{fresh:false},{dirty:true},{sourceVersion:8},{chatSourceVersion:8},{stackId:"react-vite-v1"}])
      expect(mayAutoApplyVerifiedTanstackEdit({...verified,...override})).toBe(false);
    const receipt=verified.proposal.buildVerification;
    for(const buildVerification of [undefined,{...receipt,state:"failed" as const},{...receipt,browser:"not-run" as const},
      {...receipt,sourceVersion:8},{...receipt,artifactSha256:"invalid"},{...receipt,snapshotSha256:"invalid"}])
      expect(mayAutoApplyVerifiedTanstackEdit({...verified,proposal:{...verified.proposal,buildVerification}})).toBe(false);
    for(const edits of [[...verified.proposal.edits,component],[edit("src/router.tsx")],[{...component,beforeSha256:"invalid"}]])
      expect(mayAutoApplyVerifiedTanstackEdit({...verified,proposal:{...verified.proposal,edits}})).toBe(false);
  });
});
