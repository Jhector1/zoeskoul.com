import {describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {parseZoeSemanticIntent,zoeSemanticIntentSchema} from "./zoeSemanticIntent";
import {readStandaloneApplicationIdentity,readStandaloneDraftProject,selectStandaloneDraftLane} from "./zoeStandaloneDraftAuthority";
import {readFileSync} from "node:fs";
const scope={ownerId:"owner",projectId:"inventory",sourceVersion:2};
const env={};
const value={action:"standalone_draft",pagePath:"none",provider:"",reply:"",conversationMode:"act",runtimeSupport:"supported",clarificationChoices:[]};
const parse=(v:unknown,enabled=true)=>parseZoeSemanticIntent(v,false,[],false,false,[],false,false,false,false,enabled);
const db=(findFirst:ReturnType<typeof vi.fn>)=>({buildProject:{findFirst}} as unknown as PrismaClient);
describe("scoped standalone editor routing",()=>{
 it("only advertises and accepts the new action in the admitted scope",()=>{
  expect(zoeSemanticIntentSchema().properties.action.enum).not.toContain("standalone_draft");
  expect(zoeSemanticIntentSchema(false,false,false,false,false,false,false,true).properties.action.enum).toContain("standalone_draft");
  expect(()=>parse(value,false)).toThrow();expect(parse(value).action).toBe("standalone_draft");
 });
 it("never acts on discussion or unsupported runtime and forbids conflicting provider or page scope",()=>{
  expect(parse({...value,conversationMode:"discuss"}).action).toBe("answer");
  expect(parse({...value,runtimeSupport:"unsupported"}).action).toBe("answer");
  expect(()=>parse({...value,provider:"commerce:shopify"})).toThrow();
  expect(()=>parse({...value,pagePath:"/"})).toThrow();
  expect(parse({...value,agentImageGenerationRequired:true}).action).toBe("clarify");
  expect(parse({...value,action:"edit"}).action).toBe("edit");
  expect(parse({...value,action:"provider_settings",provider:"commerce:shopify"}).action).toBe("provider_settings");
 });
 it("reads the exact private personal owner and revision without depending on fixture title",async()=>{
  const find=vi.fn().mockResolvedValue({id:scope.projectId});
  expect(await readStandaloneDraftProject(db(find),scope,env)).toBe(true);
  expect(find).toHaveBeenCalledWith({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:2}},select:{id:true}});
  find.mockResolvedValue(null);expect(await readStandaloneDraftProject(db(find),scope,env)).toBe(false);
 });
 it("rejects structurally invalid scope without querying",async()=>{
  const find=vi.fn();for(const change of [{ownerId:""},{projectId:"bad:id"},{sourceVersion:-1},{sourceVersion:1.5}])expect(await readStandaloneDraftProject(db(find),{...scope,...change},env)).toBe(false);
  expect(find).not.toHaveBeenCalled();
 });
 it("rejects a mismatched project returned after the ownership read",async()=>{
  const find=vi.fn(async()=>({id:"other"}));
  expect(await readStandaloneDraftProject(db(find),scope,env)).toBe(false);
 });
 it("keeps lane metering, old checkpoints and incompatible inputs fenced",()=>{
  const input={...scope,requested:true,resume:false,storedScope:"none" as const,metered:true,fixture:true,incompatible:false};
  expect(selectStandaloneDraftLane(input,env)).toBe("standalone");
  for(const change of [{metered:false},{fixture:false},{incompatible:true},{storedScope:"ordinary" as const}])expect(selectStandaloneDraftLane({...input,...change},env)).toBe("denied");
 });
 it("routes a normal styling edit through standalone verification when the owned app has a managed development database",async()=>{
  const find=vi.fn().mockResolvedValue({id:scope.projectId,resources:[{id:"database_1"}]});
  expect(await readStandaloneApplicationIdentity(db(find),scope,env)).toBe(true);
  expect(find).toHaveBeenCalledWith({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:2}},select:{id:true,resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",status:{not:"deleted"},config:{path:["environment"],equals:"development"}},select:{id:true},take:2}}});
  const edit={...scope,requested:false,resume:false,storedScope:"none" as const,metered:true,fixture:true,incompatible:false,existingApplication:true};
  expect(selectStandaloneDraftLane(edit,env)).toBe("standalone");
  expect(selectStandaloneDraftLane({...edit,incompatible:true},env)).toBe("denied");
 });
 it("does not infer standalone identity from an unowned, stale or database-free project",async()=>{
  const find=vi.fn().mockResolvedValue({id:scope.projectId,resources:[]});
  expect(await readStandaloneApplicationIdentity(db(find),scope,env)).toBe(false);
  expect(await readStandaloneApplicationIdentity(db(find),{...scope,sourceVersion:0},env)).toBe(false);
 });
 it("wires the original browser edit dispatcher while requiring exact funded repair admission without a fixture title",()=>{
  const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
  const intent=read("./zoeAssistantIntentService.ts");
  const edit=read("./zoeAssistantEditService.ts");
  const shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
  expect(intent).toContain("requiredMetering&&aiEditAllowed");expect(intent).not.toContain("For this private full-stack draft, turn off");
  expect(intent).toContain('(intent.action==="edit"||intent.action==="standalone_draft")');
  // The canonical server handoff must preserve the admitted standalone lane.
  expect(intent).toContain('const handoff=async(pagePath:string|null,standalone:boolean,imageRequired:boolean,placement?:{assetId:string;usage:NonNullable<ZoeSemanticIntent["placementUsage"]>})');
  expect(intent).toContain('return handoff(intent.pagePath==="none"?null:intent.pagePath,intent.action==="standalone_draft",intent.agentImageGenerationRequired===true)');
  const handoffStart=intent.indexOf('const handoff=async(');
  const handoffEnd=intent.indexOf('if(connectorResume)return handoff(',handoffStart);
  expect(handoffStart).toBeGreaterThanOrEqual(0);
  expect(handoffEnd).toBeGreaterThan(handoffStart);
  const handoff=intent.slice(handoffStart,handoffEnd);
  expect(handoff).toContain('...(standalone?{standaloneDraft:true}:{})');
  expect(handoff).toContain('...(placement?{placementAssetId:placement.assetId,placementUsage:placement.usage}:{})');
  expect(handoff).toContain('forwardDurableGenerationBinding(req,editRequest)');
  expect(handoff).toContain('bindZoeIntentEditHandoff(editRequest,');
  expect(handoff).toContain('await postReviewedEdit(editRequest,ctx,retainAfterResponse)');
  expect(intent).toContain("await readStandaloneDraftProject(prisma,standaloneScope)");
  expect(shell).toContain("submitFreshZoeEditorCommand");
  expect(shell).not.toContain("control.fetchEdit(");
  expect(edit).toContain("existingApplication:existingStandaloneApplication");
  expect(edit).toContain("incompatible:!!placement||upgradeRequested||body?.agentImageGenerationRequired===true||!!savedRepair||(requestedPage!==null&&!existingStandaloneApplication)});");
  expect(edit).toContain("autoApplyRequested:body?.autoApplyVerified===true");
  expect(edit).toContain("if(body?.autoApplyVerified===true&&!autoContinueRequested&&!standaloneDraft&&!(project.sourceVersion===0&&resumeRequested))");
  expect(edit).toContain("!standaloneMigrationRequested||!resumeRequested||autoContinueRequested||body?.autoApplyVerified===true");
  expect(edit).toContain("if(intentHandoff&&(!autoContinueRequested||!requiredMetering||resumeRequested||(placement&&!durablePlacement)))");
  expect(edit).toContain("const durablePlacement=!!placement&&!!placement.receipt.usage&&!!durableGenerationBinding(req)&&!!intentHandoff;");
  expect(intent).toContain('...(standalone?{standaloneDraft:true}:{})');
  expect(edit).not.toContain("GEN9 Database Acceptance");
  expect(edit).toContain("approvedStandaloneBrowserRepair({...standaloneScope,");
  expect(edit).not.toContain("standaloneVerificationOwner");
  expect(edit).not.toContain("operatorScopeRequired");
  expect(edit).toContain("!isDeepStrictEqual(repairApproval,await currentRepairApproval())");
  expect(edit).toContain("candidate.snapshotSha256!==repairApproval.snapshotSha256");
  // The earlier normal-resume recovery branch also reopens a checkpoint.
  // Scope this ordering assertion to the explicitly authorized repair lane.
  const start=edit.indexOf("// Only the same owned funded task and independently authorized");
  expect(start).toBeGreaterThanOrEqual(0);
  const end=edit.indexOf("const repairBefore=",start);
  expect(end).toBeGreaterThan(start);
  const explicit=edit.slice(start,end);
  const binding=explicit.indexOf("candidate.snapshotSha256!==repairApproval.snapshotSha256");
  const observe=explicit.indexOf("candidate.observeScopedBrowserRejection(repairApproval.attemptId,repairApproval.checks)");
  const reopen=explicit.indexOf("checkpointStore.reopenStandaloneBrowserRepair(restored.state,evidence)");
  expect(binding).toBeGreaterThanOrEqual(0);
  expect(observe).toBeGreaterThan(binding);
  expect(reopen).toBeGreaterThan(observe);
  expect(explicit.slice(binding,observe)).toContain("await recheckFundingAuthority()");
  expect(explicit.slice(observe,reopen)).toContain("await recheckFundingAuthority()");
  // Normal owner-resume recovery has its own real evidence and funding guard.
  const recoveryStart=edit.indexOf("evidence=await reconcileExpiredSyntheticBrowserDebug(");
  expect(recoveryStart).toBeGreaterThanOrEqual(0);
  const recoveryEnd=edit.indexOf("if(providerRecovery){",recoveryStart);
  expect(recoveryEnd).toBeGreaterThan(recoveryStart);
  const recovery=edit.slice(recoveryStart,recoveryEnd);
  const recoveryGuard=recovery.indexOf("if(evidence){");
  const recoveryReopen=recovery.indexOf("checkpointStore.reopenStandaloneBrowserRepair(restored.state,evidence)");
  expect(recoveryGuard).toBeGreaterThanOrEqual(0);
  expect(recoveryReopen).toBeGreaterThan(recoveryGuard);
  expect(recovery.slice(recoveryGuard,recoveryReopen)).toContain("await recheckFundingAuthority()");
  expect(edit).toContain("if(!attemptId)return pause(");
 });
});


describe("canonical full-stack draft authoring",()=>{
 it("queries the authenticated owner and exact private saved revision in every environment",async()=>{
  const find=vi.fn().mockResolvedValue({id:scope.projectId});
  expect(await readStandaloneDraftProject(db(find),scope,{NODE_ENV:"production",DATABASE_URL:"postgresql://remote/app"})).toBe(true);
  expect(find).toHaveBeenCalledWith({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:2}},select:{id:true}});
  find.mockResolvedValue(null);
  expect(await readStandaloneDraftProject(db(find),{...scope,ownerId:"another"},env)).toBe(false);
  expect(await readStandaloneDraftProject(db(find),{...scope,sourceVersion:3},env)).toBe(false);
 });
 it("uses one owner/revision authority for authoring, verification and promotion",()=>{
  const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
  const intent=read("./zoeAssistantIntentService.ts");
  const edit=read("./zoeAssistantEditService.ts");
  expect(intent).toContain("readStandaloneDraftProject(prisma,standaloneScope)");
  expect(edit).toContain("const readAuthorizedDraft=()=>readStandaloneDraftProject(prisma,standaloneScope)");
  expect(edit).not.toContain("readStandaloneDraftPilotProject");
  expect(edit).not.toContain("operatorScopeRequired");
  expect(edit).toContain('restored.funding!=="paid"');
  expect(edit).toContain("originalReservationPreserved:true,aiDispatched:false");
  expect(edit).toContain("await readAuthorizedDraft()");
 });
});


it("retains foreground continuation and admits background only for authorized normal requests",()=>{
 const edit=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
 expect(edit).toContain("enabled:backgroundAuthorized || (standaloneDraft && !verificationRequested && !providerRecovery && !!checkpointStore && !!execution && !req.signal.aborted && !disconnected)");
 expect(edit).toContain("backgroundAuthorized=autoContinueRequested && checkpointStore!==null && !req.signal.aborted");
 expect(edit).toContain("if(!backgroundAuthorized && (req.signal.aborted || disconnected))");
 expect(edit).toContain("resume:async pause=>{\n            await recheckFundingAuthority();");
 expect(edit).toContain('checkpoint.state.nextStep!==pause.nextStep');
});
