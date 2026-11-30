import { describe, expect, it } from "vitest";
import { isExistingZoePresentationEdit, mayAutoApplyPresentationEdit, mayAutoApplyStyleEdit, isZoePresentationCreation, mayAutoApplyPresentationCreation } from "./zoeAutoApplyStyleEdit";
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
  it("keeps access preflight read-only and prior to the paid intent in explicit local mode",()=>{
    const route=readFileSync(new URL("../../app/api/build/projects/[buildProjectId]/assistant/edit/route.ts",import.meta.url),"utf8");
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const get=route.slice(route.indexOf("export async function GET("),route.indexOf("export async function POST("));
    expect(get).toContain("requireAuthority:true");expect(get).toContain("resolveBuildAccess(access).canEditWithAi");
    expect(get).toContain("getBuildProjectCommand(");expect(get).not.toContain("saveBuildProjectSourceCommand(");
    expect(get).not.toContain("generateTanstackAgentProposal(");
    expect(shell.indexOf('localEditMode ? "edit" : "context"')).toBeLessThan(shell.indexOf("/assistant/intent`"));
    expect(route).toContain('allowDevelopmentPresentationSave:!placement && process.env.NODE_ENV === "development" && body.requireWorkerVerification !== true');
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
    expect(shell).toContain("mayAutoApplyPresentationEdit(input) || mayAutoApplyPresentationCreation(input)");
    expect(shell).toContain("setHistoryFocusVersion(lastAppliedRevision.previousSavedVersion)");
    expect(shell).toContain("lastAppliedRevision.activeSavedVersion === chatSavedVersion");
    expect(hook).toContain('signal === "error" && bound && activeAttempt === attempt && activeSocket === next');
    expect(hook).toContain("if (observedVersion !== null) admissionCallbacksRef.current.onDevelopmentError?.(observedVersion)");
  });
});

describe("default local UI approval",()=>{
  it("defaults on only for local TanStack editing and preserves opt-out and fresh-request fences",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    expect(shell).toMatch(/const \[autoApplyStyles, setAutoApplyStyles\] = useState\(\s*props\.project\.stackId === "tanstack-start-v1" && process\.env\.NODE_ENV === "development",\s*\)/);
    expect(shell).toContain('checked={autoApplyStyles}');
    expect(shell).toContain('setAutoApplyStyles(event.target.checked)');
    expect(shell).toContain('const autoApplyRequested = autoApplyStyles && !resumed;');
    expect(shell).toContain('enabled: autoApplyRequested, fresh: !attempt.recovered');
    expect(shell).toContain('setAutoApplyStyles(false)');
    expect(mayAutoApplyPresentationEdit({...input,enabled:false})).toBe(false);
  });
});
