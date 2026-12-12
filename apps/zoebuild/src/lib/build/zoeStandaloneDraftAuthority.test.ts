import {describe,expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {standaloneDraftEnabled,selectStandaloneDraftLane,approvedStandaloneMigrationAttempt,approvedStandaloneDevelopmentApplyAttempt,standaloneCompilerIdentityValid,approvedStandaloneRuntimePlan,approvedStandaloneBrowserRepair} from "./zoeStandaloneDraftAuthority";
import {parseStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
const scope={ownerId:"owner_fixture",projectId:"build_fixture",sourceVersion:4};
const snapshotSha256="a".repeat(64);
const env={ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(48)};
const input={...scope,requested:true,resume:false,storedScope:"none" as const,metered:true,fixture:true,incompatible:false};
const migration={...scope,snapshotSha256,requested:true,resume:true};
const attempt=approvedStandaloneMigrationAttempt(migration,env)!;
const browser=[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}];
const raw={browserChecks:browser,readbackChecks:[{table:"Item",keyColumn:"id",keyValue:"fixture",valueColumn:"quantity",value:"43"}]};
const bound={snapshotSha256,plan:parseStandaloneDraftVerificationPlan(raw)};
const runtimeInput={...migration,attemptId:attempt};
describe("Canonical standalone admission",()=>{
 it("validates owner/project/revision structurally without operator scopes",()=>{
  expect(standaloneDraftEnabled(scope,{})).toBe(true);expect(standaloneDraftEnabled({...scope,sourceVersion:0},{})).toBe(true);expect(standaloneDraftEnabled({...scope,projectId:"other"},{})).toBe(true);
  for(const change of [{ownerId:""},{projectId:"a:b"},{sourceVersion:-1},{sourceVersion:1.5}])expect(standaloneDraftEnabled({...scope,...change},{})).toBe(false);
 });
 it("requires metering, ownership fixture and compatible task and never upgrades ordinary checkpoints",()=>{
  expect(selectStandaloneDraftLane(input,{})).toBe("standalone");expect(selectStandaloneDraftLane({...input,requested:false},{})).toBe("ordinary");
  for(const change of [{metered:false},{fixture:false},{incompatible:true},{storedScope:"ordinary" as const},{resume:true}])expect(selectStandaloneDraftLane({...input,...change},{})).toBe("denied");
  expect(selectStandaloneDraftLane({...input,requested:false,resume:true,storedScope:"standalone-draft"},{})).toBe("standalone");
  expect(selectStandaloneDraftLane({...input,requested:false,resume:false,storedScope:"standalone-draft"},{})).toBe("denied");
 });
 it("derives a deterministic verification attempt and distinct development attempt with real authority secret",()=>{
  expect(attempt).toMatch(/^[0-9a-f-]{36}$/);expect(approvedStandaloneMigrationAttempt(migration,env)).toBe(attempt);
  for(const change of [{ownerId:"other"},{projectId:"other"},{sourceVersion:5},{snapshotSha256:"b".repeat(64)}])expect(approvedStandaloneMigrationAttempt({...migration,...change},env)).not.toBe(attempt);
  for(const change of [{requested:false},{resume:false},{snapshotSha256:"bad"},{sourceVersion:-1}])expect(approvedStandaloneMigrationAttempt({...migration,...change},env)).toBeNull();
  expect(approvedStandaloneMigrationAttempt(migration,{})).toBeNull();expect(approvedStandaloneMigrationAttempt(migration,{ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"short"})).toBeNull();
  const dev=approvedStandaloneDevelopmentApplyAttempt({...migration,verificationAttemptId:attempt},env);expect(dev).toBeTruthy();expect(dev).not.toBe(attempt);
  expect(approvedStandaloneDevelopmentApplyAttempt({...migration,verificationAttemptId:"wrong"},env)).toBeNull();
 });
 it("compiler identity is structural and cannot replace execution authority",()=>{
  const identity={...scope,snapshotSha256,attemptId:attempt};expect(standaloneCompilerIdentityValid(identity,{})).toBe(true);expect(approvedStandaloneMigrationAttempt(migration,{})).toBeNull();
  for(const change of [{snapshotSha256:"bad"},{ownerId:""},{attemptId:"bad"},{sourceVersion:-1}])expect(standaloneCompilerIdentityValid({...identity,...change},{})).toBe(false);
 });
 it("uses only a bound checkpoint plan, not environment-provided plan JSON",()=>{
  expect(approvedStandaloneRuntimePlan(runtimeInput,bound,env)).toEqual(browser);
  expect(approvedStandaloneRuntimePlan(runtimeInput,bound,{...env,ZOEBUILD_APP_DB_VERIFICATION_BROWSER_PLAN_JSON:"[]",ZOEBUILD_APP_DB_VERIFICATION_RUNTIME_SCOPE:"wrong"})).toEqual(browser);
  for(const change of [{requested:false},{resume:false},{ownerId:"other"},{attemptId:"wrong"},{snapshotSha256:"b".repeat(64)}])expect(approvedStandaloneRuntimePlan({...runtimeInput,...change},bound,env)).toBeNull();
  expect(approvedStandaloneRuntimePlan(runtimeInput,null,env)).toBeNull();expect(approvedStandaloneRuntimePlan(runtimeInput,{...bound,snapshotSha256:"b".repeat(64)},env)).toBeNull();expect(approvedStandaloneRuntimePlan(runtimeInput,{...bound,plan:{...bound.plan,readbackSha256:"f".repeat(64)}},env)).toBeNull();
 });
 it("requires a funded explicit resume and exact prepared candidate for browser repair",()=>{
  for(const funding of ["paid","free_generation"] as const){const repair={...migration,metered:true,funding};expect(approvedStandaloneBrowserRepair(repair,bound,env)).toMatchObject({attemptId:attempt,snapshotSha256,checks:browser,funding});}
  const repair={...migration,metered:true,funding:"paid" as const};
  for(const change of [{metered:false},{funding:undefined},{requested:false},{resume:false},{snapshotSha256:undefined},{snapshotSha256:"b".repeat(64)}])expect(approvedStandaloneBrowserRepair({...repair,...change},bound,env)).toBeNull();
  expect(approvedStandaloneBrowserRepair(repair,null,env)).toBeNull();expect(approvedStandaloneBrowserRepair(repair,bound,{})).toBeNull();
 });
 it("routes either current funded prepared plan through compile, migration and runtime without operator request flags",()=>{
  const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
  const branch=route.slice(route.indexOf("const runSliceOnce=async"),route.indexOf("const outcome=await makeTanstackProposal(continueSlice);"));
  expect(route.indexOf("claimZoeAgentExecution({")).toBeLessThan(route.indexOf("const lane=selectStandaloneDraftLane"));
  expect(branch).toContain('(checkpoint.draft.funding==="paid"||checkpoint.draft.funding==="free_generation")&&!!candidate.verificationPlan');expect(branch).toContain("requested:standaloneMigrationRequested||automaticVerification");
  const orderedMarkers=[
    "if(runRuntime&&!browserChecks)",
    'await measureZoeAssistantPhase("migration_observe",()=>candidate.observeScopedMigration(attemptId)',
    "await fullCompile(attemptId);if(rejected)return rejected;",
    'await measureZoeAssistantPhase("migration_execute",()=>candidate.executeScopedMigration(attemptId)',
    'await measureZoeAssistantPhase("runtime_verify",()=>candidate.executeScopedRuntime(attemptId,browserChecks,async workerProgress',
  ];
  const positions=orderedMarkers.map(marker=>branch.indexOf(marker));
  expect(positions.every(position=>position>=0)).toBe(true);
  for(let i=1;i<positions.length;i++)expect(positions[i-1]).toBeLessThan(positions[i]);
  for(const marker of ["generateStandaloneApplicationDraft({","checkpointStore.preserve(state,previous)","readOwnedZoeAgentCheckpoint({","prepareOwnedStandaloneDraftMigration({","!isDeepStrictEqual(browserChecks,currentChecks)","madeProgress:false","generate:standaloneMigrationRequested?async()=>"])expect(branch).toContain(marker);
  expect(branch).not.toContain("saveBuildProjectSourceCommand");expect(branch).not.toContain("proposal:");expect(route).toContain("createRequiredZoeBuildAssistantTransport({");
 });
});
it("GEN9J3 forwards explicit resume authorization on the first standalone slice",()=>{
  const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
  expect(route).toContain("const runSlice=(continueSlice:boolean):Promise<ZoeGenerationReply>");
  expect(route).toContain("const initial=await runSlice(resumeRequested);");
  expect(route).toContain("restoreCheckpoint:repairedCandidate??restored?.state,resumeCheckpoint:continueSlice,");
  expect(route).toContain("return runSlice(true);");
  expect(route).not.toContain("await runSlice();");
});


it("retains full compiler rejection for the exact signed funded draft",()=>{
 const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
 expect(route).toContain("if(!standaloneMigrationRequested&&!automaticVerification&&!standaloneRepairRequested)");
 expect(route).not.toContain("ZOEBUILD_STANDALONE_COMPILER_PREFLIGHT_SCOPE");
 expect(route).toContain("current.contentSha256!==candidate.checkpointSha256");
 expect(route).toContain("await checkpointStore.reopenStandaloneCompilerPreflight(current.draft.state,candidate.snapshotSha256,locations)");
 expect(route.indexOf("candidate=await prepareOwnedStandaloneDraftMigration(")).toBeLessThan(route.indexOf("await checkpointStore.reopenStandaloneCompilerPreflight("));
 expect(route.indexOf("await checkpointStore.reopenStandaloneCompilerPreflight(")).toBeLessThan(route.indexOf("const attemptId=approvedStandaloneMigrationAttempt({...standaloneScope,snapshotSha256:candidate.snapshotSha256,requested:standaloneMigrationRequested"));
});


it("GEN9K1 explicit preflight cannot dispatch a paid model step or DDL",()=>{
 const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
 expect(route).toContain('standaloneCompilerPreflightRequested?async()=>{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");}:standaloneCompilerRepairFinalizeRequested?async()=>{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");}:generate');
 expect(route).toContain('code:"BUILD_STANDALONE_COMPILER_PREFLIGHT_DENIED"');
 expect(route).toContain("await fullCompile(crypto.randomUUID())");
 expect(route).toContain('if(standaloneCompilerPreflightRequested)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");');
});


it("GEN9K1A reassembles a repaired candidate before same-ordinal persistence, with no AI dispatch",()=>{
 const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
 expect(route).toContain('code:"BUILD_STANDALONE_COMPILER_REPAIR_FINALIZATION_DENIED"');
 expect(route).toContain('restoreCheckpoint:repairedCandidate??restored?.state');
 expect(route).toContain('standaloneCompilerRepairFinalizeRequested?async()=>{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");}:generate');
 expect(route.indexOf('const draft=await generateStandaloneApplicationDraft')).toBeLessThan(route.indexOf('await checkpointStore.finalizeStandaloneCompilerRepair'));
});

it("binds a corrected browser sequence to a distinct attempt without changing persistent apply identity",()=>{
 const plan=parseStandaloneDraftVerificationPlan({...raw,browserChecks:[...browser,{op:"assert-role",role:"link",name:"Dashboard"}]});
 const corrected={...migration,planAttemptSha256:plan.browserSha256};
 const id=approvedStandaloneMigrationAttempt(corrected,env)!;
 expect(id).not.toBe(attempt);expect(approvedStandaloneMigrationAttempt(corrected,env)).toBe(id);
 expect(approvedStandaloneRuntimePlan({...migration,attemptId:id},{snapshotSha256,plan,planAttemptSha256:plan.browserSha256},env)).toEqual(plan.browserChecks);
 expect(approvedStandaloneRuntimePlan({...migration,attemptId:attempt},{snapshotSha256,plan,planAttemptSha256:plan.browserSha256},env)).toBeNull();
 expect(approvedStandaloneRuntimePlan({...migration,attemptId:id},{snapshotSha256,plan,planAttemptSha256:"f".repeat(64)},env)).toBeNull();
 expect(approvedStandaloneDevelopmentApplyAttempt({...corrected,verificationAttemptId:id},env)).toBe(approvedStandaloneDevelopmentApplyAttempt({...migration,verificationAttemptId:attempt},env));
});
