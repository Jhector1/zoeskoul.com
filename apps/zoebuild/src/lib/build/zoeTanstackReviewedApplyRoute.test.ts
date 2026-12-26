import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({functionalEnabled:vi.fn(),access:vi.fn(),freeAdmission:vi.fn(),paidAdmission:vi.fn(),decision:vi.fn(),project:vi.fn(),save:vi.fn(),writer:vi.fn(),prepare:vi.fn(),stage:vi.fn(),verify:vi.fn(),commit:vi.fn(),task:vi.fn(),preserve:vi.fn(),outcome:vi.fn()}));
vi.mock("@/lib/build/zoeAgentExecution",()=>({}));
vi.mock("@/lib/build/zoeAgentFunctionalVerification",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/build/zoeAgentFunctionalVerification")>(),functionalVerificationEnabled:m.functionalEnabled}));
vi.mock("@/lib/build/aiBillingOperationIdentity",()=>({isZoeOperationUuid:(v:unknown)=>v==="12345678-1234-4234-8234-123456789abc",requireZoeAiBillingOperationId:()=>"zb:edit:project1:12345678-1234-4234-8234-123456789abc"}));
vi.mock("@/lib/build/zoeSourceEditLimits",async(importOriginal)=>({...await importOriginal<typeof import("@/lib/build/zoeSourceEditLimits")>(),ZOE_EDIT_REQUEST_MAX_BYTES:1024*1024}));
vi.mock("@/lib/build/zoeAgentStepBudget",()=>({}));
vi.mock("@/lib/build/zoeAutoApplyStyleEdit",()=>({mayAutoApplyVerifiedTanstackEdit:()=>false}));
vi.mock("@/lib/build/zoeAgentCheckpointState",()=>({}));
vi.mock("@/lib/build/zoeAgentCheckpointStore",()=>({readOwnedZoeAgentCheckpoint:m.task,createPrismaZoeAgentCheckpointStore:()=>({preserve:m.preserve}),ZoeAgentCheckpointError:class extends Error{}}));
vi.mock("@/lib/billing/v1FreeWebsitePlanningAdmission",()=>({authorizeV1FreeTextOperation:m.freeAdmission}));
vi.mock("@/lib/billing/creditShortage",()=>({}));
vi.mock("@/lib/billing/v1FeatureAccess",()=>({checkV1Feature:m.paidAdmission}));
vi.mock("next/server",()=>({NextResponse:{json:(data:unknown,init:ResponseInit)=>Response.json(data,init)}}));
vi.mock("@/lib/build/zoeMediaPlacementServer",()=>({prepareOwnedNativeMediaPlacement:m.prepare,stageZoeMediaPlacement:m.stage}));
vi.mock("@/lib/build/zoeVideoReferencePlacement",async(importOriginal)=>({...await importOriginal<typeof import("./zoeVideoReferencePlacement")>()}));
vi.mock("@/lib/build/zoeMediaPlacement",()=>({assertZoeMediaPlacementReference:()=>{}}));
vi.mock("@/lib/build/zoeAssistantPerformance",()=>({}));
vi.mock("@/lib/build/zoeCapabilityReality",()=>({}));
vi.mock("@/lib/build/zoeCapabilityEvidence",()=>({}));
vi.mock("@/lib/build/zoeConversationV2",()=>({}));
vi.mock("@/lib/build/zoeTanstackEditProposal",()=>({}));
vi.mock("@/lib/build/zoeTanstackAgentProposal",()=>({}));
vi.mock("@/lib/build/zoeTanstackReviewedCommit",()=>({commitVerifiedTanstackReviewedEdit:m.commit}));
vi.mock("@/lib/build/zoeTanstackWorkerCandidate",()=>({verifyTanstackWorkerEditCandidate:m.verify}));
vi.mock("@zoeskoul/build-application",()=>({getBuildProjectCommand:m.project,resolveBuildAccess:m.decision,saveBuildProjectSourceCommand:m.save,BuildAccessError:class extends Error{},BuildSourceConflictError:class extends Error{}}));
vi.mock("@zoeskoul/ai-json",()=>({}));
vi.mock("@/lib/build/zoeEditClarification",()=>({}));
vi.mock("@/lib/build/zoeConversationContext",()=>({}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:m.access}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({})}));
vi.mock("@/lib/build/saveBuildProjectSource",()=>({createPrismaBuildProjectSourceWriter:m.writer}));
vi.mock("@/lib/build/createZoeBuildAiPlanner",()=>({}));
vi.mock("@zoeskoul/build-routing",()=>({}));
vi.mock("@/lib/build/zoeTargetedSourceEdit",()=>({ZoeEditInputError:class extends Error{constructor(readonly code:string,message:string){super(message);}},validateZoeEdits:(_workspace:unknown,edits:unknown)=>edits}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:m.outcome}}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:()=>true,exceedsContentLength:()=>false}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:async()=>({ok:true})}));
vi.mock("@zoeskoul/learner-workspace/ide/fsTree",()=>({}));
vi.mock("@/lib/build/zoeReactDesignEvidence",()=>({}));
vi.mock("@/lib/build/zoeProjectAgentLoop",()=>({}));
vi.mock("@/lib/build/meteredAiJsonExecution",()=>({}));
vi.mock("@/lib/build/zoeEditFailureDiagnostic",()=>({}));
vi.mock("@/lib/build/zoeReactEditReadiness",()=>({}));
vi.mock("@/lib/build/zoeReactIsolatedBuild",()=>({}));
vi.mock("@/lib/build/zoeStaticPageLinks",()=>({}));
vi.mock("@/lib/build/zoeReactRouteEdits",()=>({}));
vi.mock("@/lib/build/serverOwnedZoeBuildMetering",()=>({}));
vi.mock("@/lib/build/v1LocalProjectTextBilling",()=>({}));
vi.mock("@/lib/build/reviewedAiBillingRegistry",()=>({}));
vi.mock("@/lib/build/publishedModelPriceReviews",()=>({}));
vi.mock("@/lib/build/productionAiBillingReadiness",()=>({}));
vi.mock("@/lib/build/firstReviewedPaidEditModelV12J16B",()=>({}));
import {agentCommitEditsDigest} from "./zoeAgentCommitOutcome";
import {PATCH} from "../../app/api/build/projects/[buildProjectId]/assistant/edit/route";
const owner={userId:"owner1",entitlements:[]},fresh={...owner},workspace={nodes:[]};
const pins=[{nodeId:"native-variant",asset:{ownerId:"owner1",buildProjectId:"project1",assetId:"variant1",objectKey:"private-key",sha256:"a".repeat(64),mimeType:"image/webp",byteLength:32}}];
const ctx={params:Promise.resolve({buildProjectId:"project1"})};
const request=(extra:Record<string,unknown>={})=>new Request("http://localhost:3004/api/build/projects/project1/assistant/edit",{method:"PATCH",headers:{"content-type":"application/json",origin:"http://localhost:3004"},body:JSON.stringify({baseVersion:2,edits:[{path:"src/routes/index.tsx",content:"fixture",create:false,beforeSha256:"e".repeat(64)}],requireWorkerVerification:true,...extra})});
beforeEach(()=>{
  vi.resetAllMocks();m.functionalEnabled.mockReturnValue(false);vi.stubEnv("NODE_ENV","development");
  m.access.mockResolvedValueOnce(owner).mockResolvedValue(fresh);
  m.freeAdmission.mockResolvedValue({kind:"authorized"});
  m.paidAdmission.mockResolvedValue(null);m.decision.mockReturnValue({canEditWithAi:false});
  m.project.mockResolvedValue({status:"draft",stackId:"tanstack-start-v1",sourceVersion:2,workspace,specification:{stackId:"tanstack-start-v1"}});
  m.outcome.mockResolvedValue([]);
  m.writer.mockReturnValue({writer:true});m.save.mockResolvedValue({sourceVersion:3});
  // The existing reviewed commit's own tests cover real candidate and receipt validation.
  // This port simulates successful verification and exercises the actual PATCH persistence callback.
  m.commit.mockImplementation(async (_input:unknown,ports:{persist:(request:{workspace:typeof workspace;baseVersion:number;verifiedVariants:typeof pins})=>Promise<{sourceVersion:number}>})=>{
    const result=await ports.persist({workspace,baseVersion:2,verifiedVariants:pins});
    return {kind:"saved",sourceVersion:result.sourceVersion,verification:{state:"passed",reason:"runner-passed",browser:"smoke-passed",outcome:"verified",
      sourceVersion:2,verificationId:"fixture",artifactSha256:"a".repeat(64),snapshotSha256:"b".repeat(64),
      runtimeSmoke:{state:"passed",homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed",artifactSha256:"a".repeat(64)}}};
  });
});
afterEach(()=>vi.unstubAllEnvs());
describe("V1 reviewed native-media apply admission",()=>{
  it("uses the admitted Free policy, not paid entitlement, after successful verification",async()=>{
    const response=await PATCH(request(),ctx);
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true,sourceVersion:3,productionBuild:"passed"});
    expect(m.access).toHaveBeenCalledTimes(2);expect(m.freeAdmission).toHaveBeenCalledTimes(2);
    expect(m.freeAdmission).toHaveBeenLastCalledWith(fresh,"edit");
    expect(m.paidAdmission).not.toHaveBeenCalled();expect(m.decision).not.toHaveBeenCalled();
    expect(m.writer).toHaveBeenCalledWith({$queryRaw:m.outcome}, {verifiedManagedVariants:pins});
    expect(m.save).toHaveBeenCalledOnce();expect(m.save).toHaveBeenCalledWith({access:fresh,buildProjectId:"project1",baseVersion:2,workspace,writer:{writer:true}});
  });
  it("refuses a changed owner after verification",async()=>{
    m.access.mockReset().mockResolvedValueOnce(owner).mockResolvedValue({userId:"other",entitlements:[]});
    expect((await PATCH(request(),ctx)).status).toBe(401);expect(m.save).not.toHaveBeenCalled();
  });
  it("refuses a revoked Free admission after verification",async()=>{
    m.freeAdmission.mockResolvedValueOnce({kind:"authorized"}).mockResolvedValue({kind:"denied",code:"V1_FREE_ELIGIBILITY_REQUIRED",status:403});
    expect((await PATCH(request(),ctx)).status).toBe(403);expect(m.save).not.toHaveBeenCalled();
  });
  it("does not let a retired pilot flag change the canonical Free lane",async()=>{
    vi.stubEnv("ZOEBUILD_V1_TEST_FREE_CHAT","0");
    expect((await PATCH(request(),ctx)).status).toBe(200);expect(m.save).toHaveBeenCalledOnce();
  });
  it("rechecks paid plan policy and entitlement for verified native media",async()=>{
    m.access.mockReset().mockResolvedValue({...owner,entitlements:["build_ai_edit"]});m.decision.mockReturnValue({canEditWithAi:true});
    expect((await PATCH(request(),ctx)).status).toBe(200);expect(m.paidAdmission).toHaveBeenCalledTimes(2);expect(m.decision).toHaveBeenCalledTimes(2);expect(m.freeAdmission).not.toHaveBeenCalled();
  });
  it("refuses a revoked paid feature after verification",async()=>{
    m.access.mockReset().mockResolvedValue({...owner,entitlements:["build_ai_edit"]});m.decision.mockReturnValue({canEditWithAi:true});
    m.paidAdmission.mockResolvedValueOnce(null).mockResolvedValue({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
    expect((await PATCH(request(),ctx)).status).toBe(403);expect(m.save).not.toHaveBeenCalled();
  });
  it("refuses a revoked paid entitlement after verification",async()=>{
    m.access.mockReset().mockResolvedValue({...owner,entitlements:["build_ai_edit"]});m.decision.mockReturnValueOnce({canEditWithAi:true}).mockReturnValue({canEditWithAi:false});
    expect((await PATCH(request(),ctx)).status).toBe(403);expect(m.save).not.toHaveBeenCalled();
  });
  it("allows exact owned Free image placement with fresh verification and media recheck",async()=>{
    const assetId="asset_"+"a".repeat(32),hash="b".repeat(64),path=`__zoebuild_media/v1/${assetId}/image-card-v1/${hash}.webp`;
    const receipt={assetId,usage:"image-card",path,checksum:`sha256:${hash}`,references:[path]};
    m.stage.mockResolvedValue({workspace,receipt});
    const response=await PATCH(request({placementAssetId:assetId,placementUsage:"image-card",edits:[{path:"src/routes/index.tsx",content:`export const fixture = "${path}";`,create:false,beforeSha256:"e".repeat(64)}]}),ctx);
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true,sourceVersion:3,placement:receipt});
    expect(m.stage).toHaveBeenCalledTimes(2);expect(m.commit).toHaveBeenCalledOnce();expect(m.save).toHaveBeenCalledOnce();
  });
  it("allows exact existing Free video replacement and rechecks all variant references",async()=>{
    const assetId="asset_"+"a".repeat(32),hash="b".repeat(64);
    const references=["video-desktop-v1","video-mobile-v1","video-poster-v1"].map(profile=>`__zoebuild_media/v1/${assetId}/${profile}/${hash}.${profile==="video-poster-v1"?"jpg":"mp4"}`);
    const receipt={assetId,usage:"video-inline",path:references[0],checksum:`sha256:${hash}`,references};
    m.stage.mockResolvedValue({workspace,receipt});
    const edits=[{path:"src/routes/index.tsx",content:`export const fixture = ${JSON.stringify(references)};`,create:false,beforeSha256:"e".repeat(64)}];
    expect((await PATCH(request({placementAssetId:assetId,placementUsage:"video-inline",edits}),ctx)).status).toBe(200);
    expect(m.stage).toHaveBeenCalledTimes(2);expect(m.commit).toHaveBeenCalledOnce();expect(m.save).toHaveBeenCalledOnce();
  });
  it("refuses a video replacement missing a required verified reference",async()=>{
    const assetId="asset_"+"a".repeat(32),hash="b".repeat(64);
    const references=["video-desktop-v1","video-mobile-v1","video-poster-v1"].map(profile=>`__zoebuild_media/v1/${assetId}/${profile}/${hash}.${profile==="video-poster-v1"?"jpg":"mp4"}`);
    m.stage.mockResolvedValue({workspace,receipt:{assetId,usage:"video-inline",path:references[0],checksum:`sha256:${hash}`,references}});
    expect((await PATCH(request({placementAssetId:assetId,placementUsage:"video-inline"}),ctx)).status).toBe(422);
    expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
  });
  it("refuses an image placement whose source does not reference the selected asset",async()=>{
    const assetId="asset_"+"a".repeat(32),hash="b".repeat(64),path=`__zoebuild_media/v1/${assetId}/image-card-v1/${hash}.webp`;
    m.stage.mockResolvedValue({workspace,receipt:{assetId,usage:"image-card",path,checksum:`sha256:${hash}`,references:[path]}});
    expect((await PATCH(request({placementAssetId:assetId,placementUsage:"image-card"}),ctx)).status).toBe(422);
    expect(m.stage).toHaveBeenCalledOnce();expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
  });
  it("rejects stale source and missing ownership before verification",async()=>{
    m.project.mockResolvedValueOnce(null);
    expect((await PATCH(request(),ctx)).status).toBe(404);
    expect((await PATCH(request({baseVersion:1}),ctx)).status).toBe(409);
    expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
  });
});

const taskId="12345678-1234-4234-8234-123456789abc";
const receipt={state:"passed",reason:"runner-passed",browser:"smoke-passed",sourceVersion:2,verificationId:"v-1",snapshotSha256:"a".repeat(64),artifactSha256:"b".repeat(64),capacitySource:null,
  runtimeSmoke:{state:"passed",artifactSha256:"b".repeat(64),homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"},
  commitBinding:{format:1,ownerId:"owner1",projectId:"project1",requestSha256:"c".repeat(64),policySha256:"d".repeat(64),verifiedAt:1,originVerificationId:"v-1"}};
const staged=[{path:"src/routes/index.tsx",content:"fixture",create:false,beforeSha256:"e".repeat(64)}];
const task=(verifiedCandidate?:unknown)=>({sourceVersion:2,contentSha256:"f".repeat(64),draft:{format:1,userRequest:"fixture",conversation:[],requestedPage:null,state:{phase:"proposal-ready",nextStep:3,stagedEdits:staged,...(verifiedCandidate?{verifiedCandidate}:{})}}});
it("rejects a missing or different owned task before verification",async()=>{
  m.task.mockResolvedValueOnce(null).mockResolvedValueOnce(task());
  expect((await PATCH(request({savedTaskId:taskId}),ctx)).status).toBe(409);
  expect((await PATCH(request({savedTaskId:taskId,edits:[{...staged[0],content:"different"}]}),ctx)).status).toBe(409);
  expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});
it("passes only owned stored evidence to the verifier, then performs fresh access check",async()=>{
  m.task.mockResolvedValue(task(receipt));m.verify.mockResolvedValue({...receipt,verificationId:"v-2"});
  m.commit.mockImplementation(async (_input:unknown,ports:{verify:(input:unknown)=>Promise<unknown>;persist:(input:unknown)=>Promise<{sourceVersion:number}>})=>{
    const verification=await ports.verify({fixture:true});const saved=await ports.persist({workspace,baseVersion:2,verifiedVariants:pins});return {kind:"saved",sourceVersion:saved.sourceVersion,verification};});
  expect((await PATCH(request({savedTaskId:taskId,retainedVerification:{forged:true}}),ctx)).status).toBe(200);
  expect(m.verify).toHaveBeenCalledWith({fixture:true,operationId:"zb:edit:project1:12345678-1234-4234-8234-123456789abc",retainedVerification:receipt});expect(m.preserve).not.toHaveBeenCalled();expect(m.save).toHaveBeenCalledOnce();
});
it("persists fresh verification before attempting the source transaction for an older proposal",async()=>{
  const old=task();m.task.mockResolvedValueOnce(old).mockResolvedValue(task(receipt));m.verify.mockResolvedValue(receipt);
  m.commit.mockImplementation(async (_input:unknown,ports:{verify:(input:unknown)=>Promise<unknown>;persist:(input:unknown)=>Promise<{sourceVersion:number}>})=>{
    const verification=await ports.verify({fixture:true});const saved=await ports.persist({workspace,baseVersion:2,verifiedVariants:pins});return {kind:"saved",sourceVersion:saved.sourceVersion,verification};});
  m.preserve.mockImplementation(async()=>{expect(m.save).not.toHaveBeenCalled();});
  expect((await PATCH(request({savedTaskId:taskId}),ctx)).status).toBe(200);
  expect(m.preserve).toHaveBeenCalledWith({...old.draft.state,verifiedCandidate:receipt},old.draft.state);expect(m.save).toHaveBeenCalledOnce();
});

const committedRow={baseVersion:2,currentSourceVersion:3,outcome:{format:1,sourceVersion:3,editsSha256:agentCommitEditsDigest(staged),nativeMediaApplied:true}};
it("replays the exact already-committed operation without source hydration, verification or persistence",async()=>{
  m.outcome.mockResolvedValue([committedRow]);
  const response=await PATCH(request({savedTaskId:taskId}),ctx);
  expect(response.status).toBe(200);const data=await response.json();expect(data).toMatchObject({ok:true,sourceVersion:3,replayed:true,nativeMediaApplied:true});expect(data.chatReceiptStored).toBeUndefined();
  expect(m.project).not.toHaveBeenCalled();expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});
it("rejects a different payload for the same committed operation",async()=>{
  m.outcome.mockResolvedValue([committedRow]);
  const response=await PATCH(request({savedTaskId:taskId,edits:[{...staged[0],content:"different"}]}),ctx);
  expect(response.status).toBe(409);expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});
it("reports a historical successful commit without hydrating a later revision as the old result",async()=>{
  m.outcome.mockResolvedValue([{...committedRow,currentSourceVersion:4}]);
  const response=await PATCH(request({savedTaskId:taskId}),ctx);
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:"BUILD_EDIT_ALREADY_COMMITTED",committedVersion:3});
  expect(m.commit).not.toHaveBeenCalled();
});
it("recovers a transaction that committed before its response was lost",async()=>{
  m.outcome.mockResolvedValueOnce([]).mockResolvedValue([committedRow]);
  m.task.mockResolvedValue(task(receipt));
  m.commit.mockImplementation(async()=>{throw Error("synthetic lost acknowledgement");});
  const response=await PATCH(request({savedTaskId:taskId}),ctx);
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({sourceVersion:3,replayed:true});
  expect(m.commit).toHaveBeenCalledOnce();expect(m.save).not.toHaveBeenCalled();
});

it("preserves a frozen functional task when the current deployment policy disables functional testing",async()=>{
  const owned=task(receipt);Object.assign(owned.draft.state,{functionalVerification:true,browserChecks:[{op:"assert-text",text:"Cart ready"}]});
  m.task.mockResolvedValue(owned);
  const response=await PATCH(request({savedTaskId:taskId}),ctx);
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:"BUILD_FUNCTIONAL_VERIFICATION_UNAVAILABLE"});
  expect(m.commit).not.toHaveBeenCalled();expect(m.verify).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});

it("uses the encrypted task plan, ignores browser-supplied plans, and refuses a smoke-only result when enabled",async()=>{
  m.functionalEnabled.mockReturnValue(true);
  const browserChecks=[{op:"assert-text",text:"Cart ready"}];
  const owned=task(receipt);Object.assign(owned.draft.state,{functionalVerification:true,browserChecks});
  m.task.mockResolvedValue(owned);m.verify.mockResolvedValue(receipt);
  m.commit.mockImplementation(async (_input:unknown,ports:{verify:(input:unknown)=>Promise<unknown>})=>({kind:"not-verified",verification:await ports.verify({fixture:true})}));
  const response=await PATCH(request({savedTaskId:taskId,browserChecks:[{op:"assert-text",text:"forged"}]}),ctx);
  expect(response.status).toBe(409);expect(await response.json()).toMatchObject({verification:{state:"not-run",reason:"runner-response-mismatch"}});
  expect(m.verify).toHaveBeenCalledWith({fixture:true,operationId:"zb:edit:project1:12345678-1234-4234-8234-123456789abc",retainedVerification:receipt,browserChecks});expect(m.preserve).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});

it("reuses the exact stored functional receipt and commits through the existing writer when enabled",async()=>{
  m.functionalEnabled.mockReturnValue(true);
  const browserChecks=[{op:"assert-text",text:"Cart ready"}];
  const functionalReceipt={...receipt,runtimeSmoke:{...receipt.runtimeSmoke,functionalVerification:{planSha256:candidateCommitRequestDigest(browserChecks),stepsPassed:1}}};
  const owned=task(functionalReceipt);Object.assign(owned.draft.state,{functionalVerification:true,browserChecks});
  m.task.mockResolvedValue(owned);m.verify.mockResolvedValue({...functionalReceipt,verificationId:"v-2"});
  m.commit.mockImplementation(async (_input:unknown,ports:{verify:(input:unknown)=>Promise<unknown>;persist:(input:unknown)=>Promise<{sourceVersion:number}>})=>{
    const verification=await ports.verify({fixture:true});const saved=await ports.persist({workspace,baseVersion:2,verifiedVariants:pins});return {kind:"saved",sourceVersion:saved.sourceVersion,verification};});
  expect((await PATCH(request({savedTaskId:taskId}),ctx)).status).toBe(200);
  expect(m.verify).toHaveBeenCalledWith({fixture:true,operationId:"zb:edit:project1:12345678-1234-4234-8234-123456789abc",retainedVerification:functionalReceipt,browserChecks});expect(m.preserve).not.toHaveBeenCalled();expect(m.save).toHaveBeenCalledOnce();
});

it("uses the paid lane with Free globally enabled after the same owner upgrades",async()=>{
  const paid={...owner,entitlements:["build_ai_edit"]};
  m.access.mockReset().mockResolvedValue(paid);
  m.decision.mockReturnValue({canEditWithAi:true});
  expect((await PATCH(request(),ctx)).status).toBe(200);
  expect(m.paidAdmission).toHaveBeenCalledTimes(2);expect(m.freeAdmission).not.toHaveBeenCalled();
});

it("replays the server-owned receipt marker without another write",async()=>{
  m.outcome.mockResolvedValue([{...committedRow,outcome:{...committedRow.outcome,chatReceiptStored:true}}]);
  const response=await PATCH(request({savedTaskId:taskId}),ctx);
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({ok:true,sourceVersion:3,replayed:true,chatReceiptStored:true});
  expect(m.commit).not.toHaveBeenCalled();expect(m.save).not.toHaveBeenCalled();
});

it("never accepts a browser-supplied automatic execution fence",async()=>{
  m.task.mockResolvedValue(task(receipt));m.verify.mockResolvedValue({...receipt,verificationId:"v-2"});
  m.commit.mockImplementation(async (_input:unknown,ports:{verify:(input:unknown)=>Promise<unknown>;persist:(input:unknown)=>Promise<{sourceVersion:number}>})=>{
    const verification=await ports.verify({fixture:true});const saved=await ports.persist({workspace,baseVersion:2,verifiedVariants:pins});return {kind:"saved",sourceVersion:saved.sourceVersion,verification};});
  expect((await PATCH(request({savedTaskId:taskId,executionId:taskId,autoApplyVerified:true}),ctx)).status).toBe(200);
  expect(m.writer.mock.calls[0]![1].agentCommit.executionId).toBeUndefined();
});

it("returns the exact bounded save-time receipt failure stage, without applying source",async()=>{
 m.commit.mockResolvedValue({kind:"not-verified",verification:{state:"not-run",reason:"runner-response-mismatch",verificationId:"v-2",capacitySource:null,receiptFailureStage:"functional-plan-binding"}});
 const response=await PATCH(request(),ctx);
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:"BUILD_EDIT_BUILD_NOT_VERIFIED",verification:{state:"not-run",reason:"runner-response-mismatch",receiptFailureStage:"functional-plan-binding"}});
 expect(m.save).not.toHaveBeenCalled();
});
