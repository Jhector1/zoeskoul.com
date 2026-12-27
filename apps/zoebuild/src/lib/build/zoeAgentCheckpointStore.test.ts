import {prepareStandaloneVerificationRecovery} from "./zoeVerificationRetryPolicy";
import {finalizeStandaloneRepair} from "./zoeStandaloneCompilerPreflight";
import {reopenStandaloneBrowserRepair} from "./zoeStandaloneBrowserRepair";
import {parseStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import { randomBytes } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {generationReservationKey} from "./generationFundingIdentity";
import { aiCreditResultKeyring } from "./aiCreditResultCrypto";
import { discardOwnedCheckpoint,openZoeAgentCheckpoint,sealZoeAgentCheckpoint,createPrismaZoeAgentCheckpointStore,mayRebindUnsubmittedInitialMediaFunding,rebindUnsubmittedInitialMediaFunding } from "./zoeAgentCheckpointStore";
import {reconcileVerificationCheckpoint,canUpgradeZoeAgentExistingMedia,upgradeZoeAgentExistingMediaState,type ZoeAgentCheckpointDraft,type ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const scope={userId:"owner-a",buildProjectId:"project-a",operationId:"zb:edit:project-a:synthetic",sourceVersion:2,requestSha256:"a".repeat(64)};
const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
const draft:ZoeAgentCheckpointDraft={format:1,userRequest:"private instruction",conversation:[],requestedPage:null,state:{nextStep:2,phase:"working",stagedEdits:[{path:"src/Cart.tsx",content:"private cart source",create:true}],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0}};
function record(){return {...scope,...sealZoeAgentCheckpoint(scope,draft,keyring),nextStep:2,phase:"working",stagedFileCount:1};}
describe("durable private agent checkpoint",()=>{
  it("encrypts the entire draft and round-trips without time dependence",()=>{
    const row=record();expect(JSON.stringify(row)).not.toContain("private cart source");expect(JSON.stringify(row)).not.toContain("private instruction");
    expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(draft);expect(record().nonce).not.toBe(row.nonce);
  });
  it("authenticates tenant, task, source version, ordinal and phase",()=>{
    const row=record();
    for(const changed of [{userId:"owner-b"},{sourceVersion:3},{nextStep:3},{phase:"proposal-ready"},{stagedFileCount:2},{operationId:"zb:edit:project-a:other"},{requestSha256:"b".repeat(64)}])
      expect(()=>openZoeAgentCheckpoint(scope,{...row,...changed},keyring)).toThrow("AGENT_CHECKPOINT_");
  });
  it("rejects corrupted payloads and wrong keys",()=>{
    const row=record();expect(()=>openZoeAgentCheckpoint(scope,{...row,tag:Buffer.alloc(16).toString("base64")},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
    expect(()=>openZoeAgentCheckpoint(scope,row,aiCreditResultKeyring({v1:randomBytes(32).toString("base64")}))).toThrow("AGENT_CHECKPOINT_INVALID");
  });
  it("retains access with a rotated writer key and retained previous reader key",()=>{
    const row=record();const rotated=aiCreditResultKeyring({v1:keyring.keys.v1!.toString("base64"),v2:randomBytes(32).toString("base64"),activeKeyId:"v2"});
    expect(openZoeAgentCheckpoint(scope,row,rotated)).toEqual(draft);
  });
});

it("seals a model-free standalone recovery without changing the task, source or paid ordinal",()=>{
 const previous:ZoeAgentCheckpointState={...draft.state,phase:"verification-pending",proposalSummary:"Candidate",nextStep:14,mediaReuse:true};
 const state=prepareStandaloneVerificationRecovery(previous)!;
 const recovered:ZoeAgentCheckpointDraft={...draft,funding:"paid",state};
 const row={...scope,...sealZoeAgentCheckpoint(scope,recovered,keyring),nextStep:14,phase:"working",stagedFileCount:1};
 expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(recovered);
 expect(state.stagedEdits).toEqual(previous.stagedEdits);expect(state.nextStep).toBe(previous.nextStep);
 expect(()=>openZoeAgentCheckpoint(scope,{...row,userId:"other"},keyring)).toThrow("AGENT_CHECKPOINT_");
 expect(()=>sealZoeAgentCheckpoint(scope,{...recovered,state:{...state,stagedEdits:[{...state.stagedEdits[0]!,content:"different"}]}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("retains a cumulative ordinal past the original execution slice",()=>{
  const resumed={...draft,state:{...draft.state,nextStep:13}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,resumed,keyring),nextStep:13,phase:"working",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(resumed);
});

it("encrypts a bounded browser pause only on a pending candidate",()=>{
  const paused:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,phase:"verification-pending",proposalSummary:"Candidate",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,paused,keyring),nextStep:2,phase:"verification-pending",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(paused);
  expect(()=>sealZoeAgentCheckpoint(scope,{...paused,state:{...paused.state,phase:"working"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...paused,state:{...paused.state,verificationPause:"private url" as never}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("retains a valid Shopify discovery binding with the existing encrypted checkpoint",()=>{
 const d:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,shopifyDiscoveryBinding:"b".repeat(64)}};
 const row={...scope,...sealZoeAgentCheckpoint(scope,d,keyring),nextStep:2,phase:"working",stagedFileCount:1};
 expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(d);
 expect(()=>sealZoeAgentCheckpoint(scope,{...d,state:{...d.state,shopifyDiscoveryBinding:"not-a-binding"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
 expect(()=>sealZoeAgentCheckpoint(scope,{...d,state:{...d.state,sourceScope:"standalone-draft"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});
it("retains the exact media reuse mode with the encrypted draft",()=>{
  const selected:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,mediaReuse:true}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,selected,keyring),nextStep:2,phase:"working",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(selected);
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...selected.state,mediaReuse:false as never}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("encrypts only a valid pending image identity in the frozen generation mode",()=>{
  const pending:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,phase:"media-pending",mediaReuse:true,mediaGeneration:true,pendingImage:{requestId:"12345678-1234-4234-8234-123456789abc",prompt:"A private visual prompt",usage:"image-card",aspectRatio:"1:1"}}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,pending,keyring),nextStep:2,phase:"media-pending",stagedFileCount:1};
  expect(JSON.stringify(row)).not.toContain("A private visual prompt");
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(pending);
  expect(()=>sealZoeAgentCheckpoint(scope,{...pending,state:{...pending.state,mediaGeneration:undefined}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...pending,state:{...pending.state,pendingImage:{...pending.state.pendingImage!,requestId:"untrusted"}}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

const pendingUpgrade:ZoeAgentCheckpointState={...draft.state,nextStep:78,phase:"verification-pending",proposalSummary:"Candidate",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",mediaReuse:true,mediaGeneration:true};
it("reopens the exact draft at its existing ordinal in explicitly existing-only mode",()=>{
  const before=JSON.stringify(pendingUpgrade);
  const upgraded=upgradeZoeAgentExistingMediaState(pendingUpgrade);
  expect(upgraded).toMatchObject({nextStep:78,phase:"working",stagedEdits:pendingUpgrade.stagedEdits,fullyReadPaths:pendingUpgrade.fullyReadPaths,inspected:pendingUpgrade.inspected,mediaReuse:true,mediaOptimization:true});
  expect(upgraded.mediaGeneration).toBeUndefined();expect(upgraded.proposalSummary).toBeUndefined();expect(upgraded.verificationPause).toBeUndefined();
  expect(upgraded.observations.at(-1)).toMatchObject({action:"existing-media-capability-upgraded",response:{previousPhase:"verification-pending",proposalSummary:"Candidate",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",previousMediaGeneration:true}});
  expect(JSON.stringify(pendingUpgrade)).toBe(before);
  expect(canUpgradeZoeAgentExistingMedia(upgraded)).toBe(false);
  expect(canUpgradeZoeAgentExistingMedia({...pendingUpgrade,phase:"proposal-ready"})).toBe(false);
  expect(canUpgradeZoeAgentExistingMedia({...pendingUpgrade,phase:"media-pending"})).toBe(false);
  expect(canUpgradeZoeAgentExistingMedia({...pendingUpgrade,nextStep:2147483647})).toBe(false);
  const selected={...draft,state:upgraded};const row={...scope,...sealZoeAgentCheckpoint(scope,selected,keyring),nextStep:78,phase:"working",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(selected);
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...upgraded,mediaGeneration:true}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...upgraded,mediaReuse:undefined}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});
it("rejects a capability change before checkpoint mutation if either funding lane reserved the next ordinal",async()=>{
  const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc";
  const requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex");
  const previous={...draft,state:pendingUpgrade};
  const sealed=sealZoeAgentCheckpoint({...scope,operationId,requestSha256},previous,keyring);
  const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([{phase:pendingUpgrade.phase,nextStep:78,contentSha256:sealed.contentSha256}]);
  const write=vi.fn(),reservation=vi.fn().mockResolvedValue({id:"already-reserved"});
  const tx={$queryRaw:query,$executeRaw:write,aiCreditReservation:{findFirst:reservation}};
  const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:2,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,keyring});
  await expect(store.upgradeExistingMedia(pendingUpgrade)).rejects.toThrow("AGENT_CHECKPOINT_MEDIA_UPGRADE_RESERVED");
  const key=`${operationId}:edit:step:78`;
  expect(reservation).toHaveBeenCalledWith({where:{idempotencyKey:{in:[generationReservationKey(scope.userId,key,undefined),generationReservationKey(scope.userId,key,"free_generation")]}},select:{id:true}});
  expect(write).not.toHaveBeenCalled();
});

it("encrypts a frozen plan and rejects a final checkpoint without its exact receipt",()=>{
  const plan=[{op:"assert-text",text:"private cart ready"}] as const;
  const selected:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,functionalVerification:true,browserChecks:plan}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,selected,keyring),nextStep:2,phase:"working",stagedFileCount:1};
  expect(JSON.stringify(row)).not.toContain("private cart ready");expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(selected);
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...selected.state,functionalVerification:undefined}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...selected.state,browserChecks:undefined,phase:"verification-pending",proposalSummary:"Candidate"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state:{...selected.state,phase:"proposal-ready",proposalSummary:"Candidate"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("round-trips only bounded interruption evidence on the exact pending checkpoint",()=>{
  const verificationInterruption={verificationId:"11111111-1111-4111-8111-111111111111",reason:"runner-transport" as const,verifierState:"not-run" as const};
  const paused:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,phase:"verification-pending",proposalSummary:"Candidate",verificationInterruption}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,paused,keyring),nextStep:2,phase:"verification-pending",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(paused);
  const recovering={...verificationInterruption,attempt:2,maxAttempts:3,nextEligibleAt:12_000,deadlineAt:20_000};
  const recoveryDraft:ZoeAgentCheckpointDraft={...paused,state:{...paused.state,verificationInterruption:recovering}};
  expect(openZoeAgentCheckpoint(scope,{...scope,...sealZoeAgentCheckpoint(scope,recoveryDraft,keyring),nextStep:2,phase:"verification-pending",stagedFileCount:1},keyring)).toEqual(recoveryDraft);
  for(const changed of [{reason:"private-url"},{verificationId:"not-an-id"},{raw:"secret"}])
    expect(()=>sealZoeAgentCheckpoint(scope,{...paused,state:{...paused.state,verificationInterruption:{...verificationInterruption,...changed} as never}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(scope,{...paused,state:{...paused.state,phase:"working"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  for(const changed of [{attempt:0},{maxAttempts:9},{nextEligibleAt:-1},{deadlineAt:0}])expect(()=>sealZoeAgentCheckpoint(scope,{...recoveryDraft,state:{...recoveryDraft.state,verificationInterruption:{...recovering,...changed} as never}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});


it("rejects retired checkpoint capabilities without rewriting the draft",()=>{
  const retired={...draft,state:{...draft.state,nativeDataAgent:true}};
  expect(()=>sealZoeAgentCheckpoint(scope,retired,keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

// Durable dependency output belongs only to the exact completed standalone draft.
it("authenticates retained standalone dependency bytes without granting a verified proposal",()=>{
  const edits=[{path:"package.json",content:"private manifest",create:false}];
  const digest=createHash("sha256").update(JSON.stringify(edits)).digest("hex");
  const selected:ZoeAgentCheckpointDraft={...draft,funding:"paid",state:{...draft.state,sourceScope:"standalone-draft",stagedEdits:edits,
    observations:[{action:"standalone-draft-prepared",arguments:{draftSha256:digest},response:{state:"unverified-draft",stagedFileCount:1,summary:"Draft"}}],
    standaloneDependencyPreparation:{format:1,sourceSha256:"a".repeat(64),specificationSha256:"b".repeat(64),draftSha256:digest,snapshotSha256:"c".repeat(64),dependencyMode:"resolved",lockfile:"private lock bytes",approval:"private seal"}}};
  const sealed=sealZoeAgentCheckpoint(scope,selected,keyring),row={...scope,...sealed,nextStep:2,phase:"working",stagedFileCount:1};
  expect(JSON.stringify(row)).not.toContain("private lock bytes");expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(selected);
  for(const state of [{...selected.state,sourceScope:undefined},{...selected.state,observations:[]},{...selected.state,stagedEdits:[{...edits[0]!,content:"different"}]}])
    expect(()=>sealZoeAgentCheckpoint(scope,{...selected,state},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("fences an explicit standalone repair against both funding lanes at the same ordinal",async()=>{
 const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc",requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex"),hash="a".repeat(64),checks=[{op:"assert-text" as const,text:"Inventory"}];
 const draftSha256=candidateCommitRequestDigest([...draft.state.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)));
 const state:ZoeAgentCheckpointState={...draft.state,sourceScope:"standalone-draft",observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
 // Match the exact serialized field order in createPrismaZoeAgentCheckpointStore.draftFor.
 const previous:ZoeAgentCheckpointDraft={format:1,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding:"paid",state};
 const sealed=sealZoeAgentCheckpoint({...scope,operationId,requestSha256},previous,keyring);
 const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([{phase:"working",nextStep:state.nextStep,contentSha256:sealed.contentSha256}]);
 const write=vi.fn(),reservation=vi.fn().mockResolvedValue({id:"already-reserved"});
 const tx={$queryRaw:query,$executeRaw:write,aiCreditReservation:{findFirst:reservation}};
 const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:2,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding:"paid",keyring});
 await expect(store.reopenStandaloneBrowserRepair(state,{attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:hash,artifactSha256:hash,browserSha256:createHash("sha256").update(JSON.stringify(checks)).digest("hex"),checks,failedStep:0})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
 expect(query).toHaveBeenCalledTimes(2);
 const key=`${operationId}:edit:step:${state.nextStep}`;
 expect(reservation).toHaveBeenCalledWith({where:{idempotencyKey:{in:[generationReservationKey(scope.userId,key,undefined),generationReservationKey(scope.userId,key,"free_generation")]}},select:{id:true}});expect(write).not.toHaveBeenCalled();
});

// Exact unknown-outcome recovery; no provider or ledger writes.
it("retires only an explicitly acknowledged held standalone ordinal and preserves all staged work",async()=>{
 const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc",executionId="12345678-1234-4234-8234-123456789abd";
 const previous:ZoeAgentCheckpointState={...draft.state,sourceScope:"standalone-draft",nextStep:10};
 const requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex");
 const paidDraft:ZoeAgentCheckpointDraft={format:1,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding:"paid",state:previous};
 const sealed=sealZoeAgentCheckpoint({...scope,operationId,requestSha256},paidDraft,keyring);
 const consent={nextStep:10,draftSha256:candidateCommitRequestDigest([...previous.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path))),acknowledgeUnresolvedHold:true as const};
 const key=`${operationId}:edit:step:10`;
 const provider={provider:"openai",clientRequestId:"zb-test",providerResponseId:null,providerHttpRequestId:null,receiptRecordedAt:null,receiptCostUsdNano:null,receiptUsageSha256:null,receiptPricingVersionId:null};
 const held={id:"held",userId:scope.userId,idempotencyKey:key,status:"reserved",settledUnits:0n,settledAt:null,actualCostUsdNano:null,providerRequest:provider,recoverableResult:null,reconciliationCase:{userId:scope.userId,events:[{id:"unknown"}]}};
 const fixture=(reservations:unknown[],digest=sealed.contentSha256)=>{
  const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([{id:executionId}]).mockResolvedValueOnce([{nextStep:10,contentSha256:digest}]).mockResolvedValueOnce([{userId:scope.userId}]).mockResolvedValueOnce([{id:"held"}]);
  const write=vi.fn().mockResolvedValue(1),findMany=vi.fn().mockResolvedValue(reservations),tx={$queryRaw:query,$executeRaw:write,aiCreditReservation:{findMany}};
  const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:2,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,keyring,funding:"paid"});
  return {store,write,findMany};
 };
 const yes=fixture([held]);const result=await yes.store.prepareProviderRecovery(previous,consent,executionId);
 expect(result.nextStep).toBe(11);expect(result.stagedEdits).toEqual(previous.stagedEdits);expect(result.fullyReadPaths).toEqual(previous.fullyReadPaths);expect(result.inspected).toEqual(previous.inspected);expect(result.observations.at(-1)).toMatchObject({action:"provider-outcome-unresolved",arguments:{stepIndex:10}});expect(yes.write).toHaveBeenCalledTimes(1);
 expect(yes.findMany.mock.calls[0]?.[0].where.idempotencyKey.in).toEqual([key,generationReservationKey(scope.userId,key,"free_generation"),`${operationId}:edit:step:11`,generationReservationKey(scope.userId,`${operationId}:edit:step:11`,"free_generation")]);
 for(const identities of [{providerResponseId:"resp",providerHttpRequestId:null},{providerResponseId:"resp",providerHttpRequestId:"req"}]){
  const row={...held,providerRequest:{...provider,...identities}},before=structuredClone(row);
  const f=fixture([row]);const recovered=await f.store.prepareProviderRecovery(previous,consent,executionId);
  expect(recovered.nextStep).toBe(11);expect(recovered.stagedEdits).toEqual(previous.stagedEdits);expect(f.write).toHaveBeenCalledTimes(1);expect(row).toEqual(before);
 }
 for(const rows of [[],[{...held,status:"settled"}],[{...held,recoverableResult:{reservationId:"held"}}],[{...held,providerRequest:{...provider,providerHttpRequestId:"req"}}],[{...held,providerRequest:{...provider,providerResponseId:"resp",receiptRecordedAt:new Date()}}],[{...held,providerRequest:{...provider,providerResponseId:"resp",receiptUsageSha256:"a".repeat(64)}}],[{...held,providerRequest:{...provider,providerResponseId:"resp",receiptCostUsdNano:"1"}}],[{...held,providerRequest:{...provider,providerResponseId:"resp",receiptPricingVersionId:"price"}}],[{...held,reconciliationCase:null}],[{...held,reconciliationCase:{userId:"other",events:[{id:"unknown"}]}}],[held,{...held,idempotencyKey:`${operationId}:edit:step:11`}]]){
  const f=fixture(rows);await expect(f.store.prepareProviderRecovery(previous,consent,executionId)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(f.write).not.toHaveBeenCalled();
 }
 const stale=fixture([held],"a".repeat(64));await expect(stale.store.prepareProviderRecovery(previous,consent,executionId)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(stale.write).not.toHaveBeenCalled();
 const unconfirmed=fixture([held]);await expect(unconfirmed.store.prepareProviderRecovery(previous,{...consent,nextStep:9},executionId)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(unconfirmed.write).not.toHaveBeenCalled();
});


it("compiler preflight repair fences both funding lanes without advancing the ordinal",async()=>{
 const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc",hash="a".repeat(64);
 const stagedEdits=[{path:"src/routes/index.tsx",content:'const Page=()=> <div id="a" id="b"/>;',create:false}];const draftSha256=candidateCommitRequestDigest(stagedEdits);
 const state:ZoeAgentCheckpointState={...draft.state,sourceScope:"standalone-draft",nextStep:36,stagedEdits,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
 const previous:ZoeAgentCheckpointDraft={format:1,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding:"paid",state};
 const requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex");
 const sealed=sealZoeAgentCheckpoint({...scope,operationId,requestSha256},previous,keyring);
 const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([{phase:"working",nextStep:36,contentSha256:sealed.contentSha256}]);
 const write=vi.fn(),reservation=vi.fn().mockResolvedValue({id:"already-reserved"});
 const tx={$queryRaw:query,$executeRaw:write,aiCreditReservation:{findFirst:reservation}};
 const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:2,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding:"paid",keyring});
 await expect(store.reopenStandaloneCompilerPreflight(state,hash)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
 const key=`${operationId}:edit:step:36`;
 expect(reservation).toHaveBeenCalledWith({where:{idempotencyKey:{in:[generationReservationKey(scope.userId,key,undefined),generationReservationKey(scope.userId,key,"free_generation")]}},select:{id:true}});expect(write).not.toHaveBeenCalled();
});


it("authenticates the learned compiler repair budget only on private standalone checkpoints",()=>{
  const retained:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,sourceScope:"standalone-draft",standaloneCompilerContextUserBytes:8192}};
  const row={...scope,...sealZoeAgentCheckpoint(scope,retained,keyring),nextStep:2,phase:"working",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(retained);
  for(const bad of [{sourceScope:undefined},{standaloneCompilerContextUserBytes:0},{standaloneCompilerContextUserBytes:Infinity}])
    expect(()=>sealZoeAgentCheckpoint(scope,{...retained,state:{...retained.state,...bad}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("fences automatic browser repair finalization at the exact next ordinal in both funding lanes",async()=>{
 const operationId="zb:edit:project-a:12345678-1234-4234-8234-123456789abc",hash="a".repeat(64),path="src/routes/index.tsx";
 const stagedEdits=[{path,content:"export const ready=false;",create:false}],draftSha256=candidateCommitRequestDigest(stagedEdits);
 const plan=parseStandaloneDraftVerificationPlan({browserChecks:[{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"users",keyColumn:"email",keyValue:"test@example.invalid",valueColumn:"name",value:"Synthetic"}]});
 const submitted:ZoeAgentCheckpointState={...draft.state,sourceScope:"standalone-draft",nextStep:19,stagedEdits,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1,verificationPlan:plan}}],standaloneDependencyPreparation:{format:1,sourceSha256:hash,specificationSha256:hash,draftSha256,snapshotSha256:hash,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
 const rejected=reopenStandaloneBrowserRepair(submitted,{attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:hash,artifactSha256:hash,browserSha256:plan.browserSha256,failedStep:1,checks:plan.browserChecks});
 const state:ZoeAgentCheckpointState={...rejected,nextStep:20,stagedEdits:[{...stagedEdits[0]!,content:"export const ready=true;"}],observations:[...rejected.observations,{action:"patch",arguments:{},response:{paths:[path],stagedFileCount:1}}]};
 const finalized=finalizeStandaloneRepair(state)!;
 const requestSha256=createHash("sha256").update(JSON.stringify([draft.userRequest,draft.conversation,draft.requestedPage])).digest("hex");
 for(const funding of ["paid","free_generation"] as const){
  const previous:ZoeAgentCheckpointDraft={format:1,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding,state};
  const sealed=sealZoeAgentCheckpoint({...scope,operationId,requestSha256},previous,keyring);
  const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([{phase:"working",nextStep:20,contentSha256:sealed.contentSha256}]);
  const write=vi.fn(),reservation=vi.fn().mockResolvedValue({id:"already-reserved"});
  const tx={$queryRaw:query,$executeRaw:write,aiCreditReservation:{findFirst:reservation}};
  const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
  const store=createPrismaZoeAgentCheckpointStore({client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:2,userRequest:draft.userRequest,conversation:draft.conversation,requestedPage:draft.requestedPage,funding,keyring});
  await expect(store.preserve(finalized,state)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
  const key=`${operationId}:edit:step:20`;
  expect(reservation).toHaveBeenCalledWith({where:{idempotencyKey:{in:[generationReservationKey(scope.userId,key,undefined),generationReservationKey(scope.userId,key,"free_generation")]}},select:{id:true}});expect(write).not.toHaveBeenCalled();
  await expect(store.preserve({...finalized,nextStep:21},state)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(query).toHaveBeenCalledTimes(2);
 }
});


it("zero-head checkpoint writes require the exact running execution inside the existing source lock",async()=>{
 const executionId="12345678-1234-4234-8234-123456789abc",operationId=`zb:edit:${scope.buildProjectId}:${executionId}`;
 const state:ZoeAgentCheckpointState={nextStep:0,phase:"working",stagedEdits:[],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0};
 const query=vi.fn().mockResolvedValueOnce([{id:scope.buildProjectId}]).mockResolvedValueOnce([]),write=vi.fn();
 const tx={$queryRaw:query,$executeRaw:write};
 const client={$transaction:async(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
 const input={client,userId:scope.userId,buildProjectId:scope.buildProjectId,operationId,sourceVersion:0,userRequest:draft.userRequest,conversation:[],requestedPage:null,keyring};
 await expect(createPrismaZoeAgentCheckpointStore({...input,executionId}).preserve(state)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
 expect(query).toHaveBeenCalledTimes(2);expect((query.mock.calls[1]![0] as TemplateStringsArray).join("?")).toContain("FOR UPDATE OF r");expect(write).not.toHaveBeenCalled();
 query.mockReset().mockResolvedValue([{id:scope.buildProjectId}]);await expect(createPrismaZoeAgentCheckpointStore(input).preserve(state)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(query).toHaveBeenCalledTimes(1);expect(write).not.toHaveBeenCalled();
});

it("reconciles only the exact latest verification checkpoint for promotion CAS",()=>{
  const previous:ZoeAgentCheckpointState={...draft.state,phase:"verification-pending",proposalSummary:"Candidate"};
  const interruption={verificationId:"11111111-1111-4111-8111-111111111111",reason:"runner-service-error" as const,verifierState:"not-run" as const,attempt:1,maxAttempts:3,nextEligibleAt:12_000,deadlineAt:20_000};
  const current={...previous,verificationInterruption:interruption};
  expect(reconcileVerificationCheckpoint(previous,current)).toBe(current);
  expect(reconcileVerificationCheckpoint(current,{...current,verificationInterruption:{...interruption,attempt:2}})).not.toBeNull();
  expect(reconcileVerificationCheckpoint(previous,{...current,nextStep:3})).toBeNull();
  expect(reconcileVerificationCheckpoint(current,{...current,verificationInterruption:{...interruption,verificationId:"22222222-2222-4222-8222-222222222222"}})).toBeNull();
  expect(reconcileVerificationCheckpoint(previous,{...current,stagedEdits:[]})).toBeNull();
});

it("encrypts a saved repair scope and rejects broadened edits or capabilities",()=>{
 const d:ZoeAgentCheckpointDraft={...draft,savedRepair:{savedVersion:2,paths:["src/Cart.tsx"]},state:{...draft.state,stagedEdits:[{path:"src/Cart.tsx",content:"repaired cart",create:false}]}};
 const row={...scope,...sealZoeAgentCheckpoint(scope,d,keyring),nextStep:2,phase:"working",stagedFileCount:1};
 expect(JSON.stringify(row)).not.toContain("src/Cart.tsx");expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(d);
 for(const state of [{...d.state,stagedEdits:[{path:"src/Other.tsx",content:"other",create:false}]},{...d.state,stagedEdits:[{path:"src/Cart.tsx",content:"new",create:true}]},{...d.state,mediaReuse:true as const}])expect(()=>sealZoeAgentCheckpoint(scope,{...d,state},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("binds optional image policy to a new initial draft and rejects an unbound policy",()=>{
  const initialScope={...scope,sourceVersion:0};
  const selected:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,mediaReuse:true,mediaGeneration:true,optionalImageGeneration:true}};
  const row={...initialScope,...sealZoeAgentCheckpoint(initialScope,selected,keyring),nextStep:2,phase:"working",stagedFileCount:1};
  expect(openZoeAgentCheckpoint(initialScope,row,keyring)).toEqual(selected);
  expect(()=>sealZoeAgentCheckpoint(scope,selected,keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
  expect(()=>sealZoeAgentCheckpoint(initialScope,{...selected,state:{...selected.state,mediaGeneration:undefined}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});


it("retains the database schema binding in the encrypted checkpoint and rejects invalid or draft-only bindings",()=>{
 const d:ZoeAgentCheckpointDraft={...draft,state:{...draft.state,databaseSchemaBinding:"d".repeat(64)}};
 const row={...scope,...sealZoeAgentCheckpoint(scope,d,keyring),nextStep:2,phase:"working",stagedFileCount:1};
 expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(d);
 expect(()=>sealZoeAgentCheckpoint(scope,{...d,state:{...d.state,databaseSchemaBinding:"invalid"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
 expect(()=>sealZoeAgentCheckpoint(scope,{...d,state:{...d.state,sourceScope:"standalone-draft"}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

it("retains an exact catalog-only result with functional verification enabled but no source proposal",async()=>{
 const {createDatabaseSchemaCompletion}=await import("./zoeDatabaseSchemaCompletion");
 const observed={action:"database_schema",arguments:{path:""},response:{tables:[{name:"Products",readable:true}],truncated:false}};
 const completed=createDatabaseSchemaCompletion([observed],"")!;
 const state:ZoeAgentCheckpointState={...draft.state,phase:"proposal-ready",stagedEdits:[],databaseSchemaBinding:"a".repeat(64),functionalVerification:true,observations:[observed,completed.observation],proposalSummary:completed.text};
 const d:ZoeAgentCheckpointDraft={...draft,state};const row={...scope,...sealZoeAgentCheckpoint(scope,d,keyring),nextStep:state.nextStep,phase:state.phase,stagedFileCount:0};
 expect(openZoeAgentCheckpoint(scope,row,keyring)).toEqual(d);
 for(const changed of [{proposalSummary:"Forged data mutation receipt"},{stagedEdits:draft.state.stagedEdits},{databaseSchemaBinding:undefined},{observations:[observed]}])expect(()=>sealZoeAgentCheckpoint(scope,{...d,state:{...state,...changed}},keyring)).toThrow("AGENT_CHECKPOINT_INVALID");
});

describe("explicit private draft discard",()=>{
  const requestSha256=candidateCommitRequestDigest([draft.userRequest,draft.conversation,draft.requestedPage]);
  const row={...record(),requestSha256,...sealZoeAgentCheckpoint({...scope,requestSha256},draft,keyring)};
  function fixture(active=false,held=false,rows=1){
    const write=vi.fn().mockResolvedValue(rows);
    const tx={$queryRaw:vi.fn().mockResolvedValueOnce([{id:"project-a"}]).mockResolvedValueOnce(active?[{id:"busy"}]:[]),
      $executeRaw:write,aiCreditReservation:{count:vi.fn().mockResolvedValue(held?1:0)}};
    const client={$queryRaw:vi.fn().mockResolvedValue([row]),$transaction:(fn:Function)=>fn(tx)} as unknown as PrismaClient;
    return {input:{...scope,client,keyring,checkpointSha256:row.contentSha256},write};
  }
  it("compacts only the exact inactive encrypted draft, preserving billing, files and the idempotency key",async()=>{
    const {input,write}=fixture();
    expect(await discardOwnedCheckpoint(input)).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    const query=write.mock.calls[0]!;
    expect(query[0].join(" ")).toContain('"keyId"=\'discarded\'');
    expect(query).toContain(row.contentSha256);
    expect(query).toContain(scope.userId);
    expect(query).toContain(scope.operationId);
  });
  it("refuses stale confirmations, racing claims, ambiguous reservations and a losing CAS",async()=>{
    const {input,write}=fixture();
    expect(await discardOwnedCheckpoint({...input,checkpointSha256:"0".repeat(64)})).toBe(false);
    expect(write).not.toHaveBeenCalled();
    for(const f of [fixture(true),fixture(false,true)]){
      expect(await discardOwnedCheckpoint(f.input)).toBe(false);expect(f.write).not.toHaveBeenCalled();
    }
    expect(await discardOwnedCheckpoint(fixture(false,false,0).input)).toBe(false);
  });
});


describe("initial retained media funding upgrade",()=>{
 const pending:ZoeAgentCheckpointDraft={...draft,funding:"free_generation",state:{...draft.state,phase:"media-pending",mediaReuse:true,mediaGeneration:true,pendingImage:{requestId:"12345678-1234-4234-8234-123456789abc",prompt:"A private visual prompt",usage:"image-card",aspectRatio:"1:1"}}};
 const ownerScope={userId:"owner-a",buildProjectId:"project-a",operationId:"zb:edit:project-a:12345678-1234-4234-8234-123456789abd",sourceVersion:0,requestSha256:createHash("sha256").update(JSON.stringify([pending.userRequest,pending.conversation,pending.requestedPage])).digest("hex")};
 const checkpoint={sourceVersion:0,contentSha256:sealZoeAgentCheckpoint(ownerScope,pending,keyring).contentSha256,draft:pending};
 function fixture(){
  const raw=vi.fn(async()=>[{riskFrozenAt:null}]);
  const job=vi.fn(async()=>null),reservation=vi.fn(async()=>null),held=vi.fn(async()=>0);
  const write=vi.fn(async(_parts:TemplateStringsArray,..._args:unknown[])=>1);
  const tx={$queryRaw:raw,buildMediaGenerationJob:{findUnique:job},aiCreditReservation:{findFirst:reservation,count:held},$executeRaw:write} as unknown as Parameters<typeof rebindUnsubmittedInitialMediaFunding>[0];
  const run=()=>rebindUnsubmittedInitialMediaFunding(tx,{...ownerScope,checkpoint,funding:"paid",keyring});
  return {raw,job,reservation,held,write,run};
 }
 it("changes only funding, retaining the original instruction, pending image and ordinal",async()=>{
  const f=fixture(),digest=await f.run();
  const [,keyId,nonce,tag,ciphertext,contentSha256]=f.write.mock.calls[0]!;
  expect(digest).not.toBe(checkpoint.contentSha256);
  expect(openZoeAgentCheckpoint(ownerScope,{...ownerScope,keyId,nonce,tag,ciphertext,contentSha256,nextStep:pending.state.nextStep,phase:pending.state.phase,stagedFileCount:pending.state.stagedEdits.length} as Parameters<typeof openZoeAgentCheckpoint>[1],keyring)).toEqual({...pending,funding:"paid"});
  expect(f.reservation).toHaveBeenCalledWith({where:{idempotencyKey:{in:expect.arrayContaining([`zb:media:${pending.state.pendingImage!.requestId}`,generationReservationKey(ownerScope.userId,`zb:media:${pending.state.pendingImage!.requestId}`,"free_generation")])}},select:{id:true}});
 });
 it("refuses existing jobs, either-lane reservations, unresolved holds and frozen wallets",async()=>{
  for(const blocked of ["job","reservation","held","raw"] as const){
   const f=fixture();
   if(blocked==="job")f.job.mockResolvedValueOnce({id:"existing"} as never);
   if(blocked==="reservation")f.reservation.mockResolvedValueOnce({id:"existing"} as never);
   if(blocked==="held")f.held.mockResolvedValueOnce(1);
   if(blocked==="raw")f.raw.mockResolvedValueOnce([{riskFrozenAt:new Date()}] as never);
   await expect(f.run()).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(f.write).not.toHaveBeenCalled();
  }
 });
 it("rejects a stale compare-and-swap",async()=>{const f=fixture();f.write.mockResolvedValueOnce(0);await expect(f.run()).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");});
 it("does not widen verification, paid-to-free, saved-revision or database recovery",()=>{
  expect(mayRebindUnsubmittedInitialMediaFunding(checkpoint,"paid")).toBe(true);
  expect(mayRebindUnsubmittedInitialMediaFunding(checkpoint,"free_generation")).toBe(false);
  expect(mayRebindUnsubmittedInitialMediaFunding({...checkpoint,sourceVersion:1},"paid")).toBe(false);
  for(const state of [{...pending.state,phase:"verification-pending" as const},{...pending.state,databaseSchemaBinding:"b".repeat(64)},{...pending.state,nextStep:4097}])
   expect(mayRebindUnsubmittedInitialMediaFunding({...checkpoint,draft:{...pending,state}},"paid")).toBe(false);
 });
});
