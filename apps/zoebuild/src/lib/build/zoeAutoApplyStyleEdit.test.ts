import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {mayAutoApplyStyleEdit} from "./zoeAutoApplyStyleEdit";
const edit={path:"src/styles.css",beforeSha256:"a".repeat(64),content:"body { color: green; }"};
const proposal={baseVersion:15,edits:[edit]};
const input={enabled:true,fresh:true,stackId:"tanstack-start-v1",sourceVersion:15,chatSourceVersion:15,dirty:false,proposal};
describe("opt-in automatic stylesheet edits",()=>{
  it("allows only the exact existing stylesheet in the supported current workspace",()=>{
    expect(mayAutoApplyStyleEdit(input)).toBe(true);
    for(const path of ["src/App.tsx","package.json","src/other.css","../src/styles.css","public/styles.css"])
      expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,edits:[{...edit,path}]}})).toBe(false);
    expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,edits:[{...edit,create:true}]}})).toBe(false);
    expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,edits:[edit,edit]}})).toBe(false);
    expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,edits:[]}})).toBe(false);
  });
  it("requires opt-in, fresh request, matching source and chat, and no dirty source",()=>{
    for(const override of [{enabled:false},{fresh:false},{dirty:true},{sourceVersion:16},{chatSourceVersion:undefined},{chatSourceVersion:14},{stackId:"react-vite-v1"}])
      expect(mayAutoApplyStyleEdit({...input,...override})).toBe(false);
  });
  it("rejects failed verification, wrong verification revision, invalid hash and empty CSS",()=>{
    expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,buildVerification:{state:"failed",sourceVersion:15}}})).toBe(false);
    expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,buildVerification:{state:"passed",sourceVersion:14}}})).toBe(false);
    for(const override of [{beforeSha256:"invalid"},{content:" "}])
      expect(mayAutoApplyStyleEdit({...input,proposal:{...proposal,edits:[{...edit,...override}]}})).toBe(false);
  });
  it("hands a fresh proposal to the existing apply while retaining the AI lock",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const plan=shell.slice(shell.indexOf("async function planChange"),shell.indexOf("async function refreshAfterSuccessfulApply"));
    expect(plan).toContain("await submitFreshZoeEditorCommand");
    expect(plan).not.toContain("await applyPendingFileEdit(");
    expect(plan).toContain("autoApplyVerified:repair?automaticRepair&&autoRepairEnabledRef.current:autoApplyStyles");
    const service=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    expect(service).toContain("mayAutoApplyVerifiedTanstackEdit({enabled:true");
    expect(shell).toContain('assistantRequestInFlight.current !== (origin === "fresh-auto")');
    expect(shell).toContain('await prepareReviewedSourceApply(pendingFileEdit.baseVersion)');
    expect(shell).toContain('const defaultAutoApply=props.project.stackId === "tanstack-start-v1";');
    expect(shell).toContain("const autoApplyStyles=preferencesReady?generationPreferences!.value.autoApply:defaultAutoApply;");
    expect(shell).toContain("readZoeGenerationPreferences(proposalStorage(),projectId,defaultAutoApply)");
    expect(shell).toContain('onClick={() => void applyPendingFileEdit()}');
    const recovery=shell.slice(shell.indexOf("const restored = recoverReviewedProposal"),shell.indexOf("function discardReviewedProposal"));
    expect(recovery).not.toContain("applyPendingFileEdit(");
  });
});
