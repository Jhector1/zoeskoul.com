import {describe,expect,it,vi} from "vitest";
import {fetchAuthoritativeCurrentBuildProject} from "./fetchAuthoritativeAppliedProject";
import {readFileSync} from "node:fs";
import {join} from "node:path";
const read = (path:string) => readFileSync(join(process.cwd(),"src",path),"utf8");
const project = {buildProjectId:"one", codeProjectId:"c",title:"Saved",status:"draft",
  sourceVersion:31,workspace:{version:2,language:"tsx",nodes:[]}};
describe("V12K12K9 authoritative preview sync",()=>{
  it("reads saved project without writing or creating revisions",async()=>{
    const fetchImpl=vi.fn(async()=>new Response(JSON.stringify({ok:true,project}),{status:200}));
    const saved=await fetchAuthoritativeCurrentBuildProject({buildProjectId:"one",fetchImpl});
    expect(saved.sourceVersion).toBe(31);
    expect(fetchImpl).toHaveBeenCalledWith("/api/build/projects/one",{
      credentials:"same-origin",cache:"no-store",signal:expect.any(AbortSignal),
    });
  });
  it("refuses malformed, unauthenticated and wrong-project responses",async()=>{
    for(const [candidate,status] of [[project,403],[{...project,buildProjectId:"two"},200],
       [{...project,workspace:null},200]] as const){
      await expect(fetchAuthoritativeCurrentBuildProject({buildProjectId:"one",fetchImpl:vi.fn(async()=>
        new Response(JSON.stringify({ok:true,project:candidate}),{status}))})).rejects.toThrow();
    }
  });
  it("guards unsaved edits and races on the single native preview path",()=>{
    const native=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    const lifecycle=readFileSync(new URL("./reactPreviewDevelopmentEditorLifecycle.ts",import.meta.url),"utf8");
    const browser=readFileSync(new URL("./reactPreviewDevelopmentBrowserSession.ts",import.meta.url),"utf8");
    const shell=read("app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(shell).toContain("codeDirtyRef.current || assistantRequestInFlight.current");
    expect(shell).toContain("previewSourceTokenRef.current !== attemptedSourceVersion");
    expect(shell).not.toContain("internal saved-source revision");
    expect(shell).toContain("setEditorHydrationEpoch(current => current + 1)");
    expect(shell).toContain("activeEditorEpochRef.current !== editorHydrationEpoch");
    expect(native).toContain("selectedRef.current.savedSourceReady");
    expect(lifecycle).toContain("selectedVersion !== session.sourceVersion");
    expect(browser).toContain("body: JSON.stringify({ sourceVersion })");
    expect(browser).not.toContain("startingWorkspace");
  });
});
