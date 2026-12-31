import {functionalReverificationState,agentStalledFinalizationState} from "./zoeAgentFunctionalVerification";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import { randomBytes,randomUUID } from "node:crypto";
import { expect,it } from "vitest";
import { aiCreditResultKeyring } from "./aiCreditResultCrypto";
import { createPrismaZoeAgentCheckpointStore,listOwnedZoeAgentCheckpoints,readOwnedZoeAgentCheckpoint } from "./zoeAgentCheckpointStore";
import {agentImageObservation} from "./zoeAgentMediaIntent";
import type { ZoeAgentCheckpointState } from "./zoeAgentCheckpointState";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import {runZoeProjectAgent} from "../../../tests/agentFixture";
const enabled=process.env.ZOEBUILD_AGENT_CHECKPOINT_ACCEPTANCE==="LOCAL_ONLY";
it.runIf(enabled)("persists and restores a private checkpoint on verified local PostgreSQL",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  const fixture=process.env.ZOEAI_BUILD_FIXTURE;
  if(fixture&&!/^\/private\/tmp\/zoe-working-[a-zA-Z0-9]{8}$/.test(fixture))throw Error("LOCAL_DATABASE_REFUSED");
  const port=fixture?55438:55432;
  if(process.platform!=="darwin"||!["postgres:","postgresql:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!==String(port)||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  const buildProjectId="cmx5gxu68000l84dlzui4kr4a",userId="cmt4l07dg000cgqdlou8oshpk",operationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  const mediaOperationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  const upgradeOperationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  const repairOperationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  const functionalOperationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  const stalledOperationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
  let authorized=false;
  try{
    const identity=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=${port} AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
    if(fixture){
      const [target]=await db.$queryRaw<Array<{dir:string;dbrole:string}>>`SELECT current_setting('data_directory') AS dir,current_user::text AS dbrole`;
      if(target?.dir!==fixture+"/data"||target.dbrole!=="zoeai_fixture")throw Error("DATABASE_IDENTITY_REFUSED");
    }
    if(!identity[0]?.ok)throw Error("DATABASE_IDENTITY_REFUSED");
    const owner=await db.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId:userId,archivedAt:null}},select:{codeProject:{select:{id:true,currentVersion:true}}}});
    if(!owner)throw Error("PROJECT_IDENTITY_REFUSED");authorized=true;
    const sourceVersion=owner.codeProject.currentVersion;const keyring=aiCreditResultKeyring({v1:randomBytes(32).toString("base64")});
    const args={client:db,userId,buildProjectId,operationId,sourceVersion,userRequest:"synthetic checkpoint acceptance",conversation:[],requestedPage:null,keyring};
    const store=createPrismaZoeAgentCheckpointStore(args);
    const empty:ZoeAgentCheckpointState={nextStep:0,phase:"working",stagedEdits:[],fullyReadPaths:[],inspected:[],observations:[],responseCorrections:0};
    const staged:ZoeAgentCheckpointState={...empty,nextStep:1,stagedEdits:[{path:"src/TestDraft.tsx",content:"synthetic unverified source",create:true}]};
    await store.preserve(empty);await store.preserve(staged);await store.preserve(empty);await store.preserve(staged);
    expect((await createPrismaZoeAgentCheckpointStore(args).read())?.state).toEqual(staged);
    const scope={client:db,userId,buildProjectId,operationId,keyring};
    expect(await readOwnedZoeAgentCheckpoint(scope)).toMatchObject({sourceVersion,draft:{state:staged}});
    const tasks=await listOwnedZoeAgentCheckpoints(scope);
    expect(tasks.find(task=>task.operationId===operationId)).toMatchObject({sourceVersion,nextStep:1,stagedFileCount:1});
    expect(JSON.stringify(tasks)).not.toContain("synthetic unverified source");
    expect(await readOwnedZoeAgentCheckpoint({...scope,userId:"not-the-owner"})).toBeNull();
    expect(await listOwnedZoeAgentCheckpoints({...scope,userId:"not-the-owner"})).toEqual([]);
    await expect(store.preserve({...staged,stagedEdits:[]})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(createPrismaZoeAgentCheckpointStore({...args,userId:"not-the-owner"}).preserve(empty)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect(await createPrismaZoeAgentCheckpointStore({...args,userId:"not-the-owner"}).read()).toBeNull();
    await expect(createPrismaZoeAgentCheckpointStore({...args,sourceVersion:sourceVersion+1}).preserve(empty)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    const intermediate:ZoeAgentCheckpointState={...staged,phase:"verification-pending",proposalSummary:"Intermediate",verificationPurpose:"intermediate"};
    const repaired:ZoeAgentCheckpointState={...staged,observations:[{action:"candidate-intermediate-passed",arguments:{},response:{state:"passed"}}]};
    await expect(store.preserve(intermediate)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await store.preserve(intermediate,staged);
    expect((await store.read())?.state).toEqual(intermediate);
    const {verificationPurpose:_,...plainIntermediate}=intermediate;
    await expect(store.preserve({...plainIntermediate,phase:"proposal-ready"},intermediate)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await store.preserve(repaired,intermediate);
    expect((await store.read())?.state).toEqual(repaired);
    await expect(store.preserve(intermediate,staged)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    console.log("INTERMEDIATE_CHECKPOINT_SAME_ORDINAL_CAS=PASS");
    const pending:ZoeAgentCheckpointState={...staged,nextStep:2,phase:"verification-pending",proposalSummary:"Verify candidate"};
    const ready:ZoeAgentCheckpointState={...pending,phase:"proposal-ready"};
    await store.preserve(pending);
    expect((await store.read())?.state).toEqual(pending);
    await expect(store.preserve(ready,{...pending,proposalSummary:"wrong digest"})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(store.preserve({...ready,stagedEdits:[]},pending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(store.preserve(ready)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await store.preserve(ready,pending);await store.preserve(ready,pending);
    expect((await store.read())?.state).toEqual(ready);
    await expect(store.preserve({...ready,phase:"working"},pending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    console.log("DURABLE_VERIFICATION_TRANSITION_PG=PASS");
    const evidence={state:"passed",reason:"runner-passed",browser:"smoke-passed",sourceVersion,verificationId:"synthetic-verification",snapshotSha256:"a".repeat(64),artifactSha256:"b".repeat(64),capacitySource:null,
      runtimeSmoke:{state:"passed",artifactSha256:"b".repeat(64),homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"},
      commitBinding:{format:1,ownerId:userId,projectId:buildProjectId,requestSha256:"c".repeat(64),policySha256:"d".repeat(64),verifiedAt:Date.now(),originVerificationId:"synthetic-verification"}} as const;
    const verifiedReady:ZoeAgentCheckpointState={...ready,verifiedCandidate:evidence};
    await store.preserve(verifiedReady,ready);await store.preserve(verifiedReady,ready);
    expect((await store.read())?.state).toEqual(verifiedReady);
    await expect(store.preserve({...verifiedReady,proposalSummary:"changed draft"},verifiedReady)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(store.preserve({...verifiedReady,verifiedCandidate:{...evidence,commitBinding:{...evidence.commitBinding,ownerId:"other"}}},verifiedReady)).rejects.toThrow("AGENT_CHECKPOINT_INVALID");
    const refreshed:ZoeAgentCheckpointState={...verifiedReady,verifiedCandidate:{...evidence,commitBinding:{...evidence.commitBinding,verifiedAt:evidence.commitBinding.verifiedAt+1}}};
    await store.preserve(refreshed,verifiedReady);
    await expect(store.preserve(verifiedReady,ready)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect((await store.read())?.state).toEqual(refreshed);
    console.log("DURABLE_VERIFIED_CANDIDATE_RECEIPT_PG=PASS SAME_ORDINAL=YES SOURCE_UNCHANGED=YES");
    // No provider call: exercise the actual pending phase and digest CAS using
    // an independent synthetic operation, including a zero-file draft.
    const mediaStore=createPrismaZoeAgentCheckpointStore({...args,operationId:mediaOperationId});
    const mediaInitial:ZoeAgentCheckpointState={...empty,mediaReuse:true,mediaGeneration:true};
    const imageIntent={requestId:randomUUID(),prompt:"synthetic private image intent",usage:"image-card" as const,aspectRatio:"1:1" as const};
    const mediaPending:ZoeAgentCheckpointState={...mediaInitial,nextStep:1,phase:"media-pending",pendingImage:imageIntent};
    const assetId=`asset_${imageIntent.requestId.replaceAll("-","")}`;
    const observation=agentImageObservation(imageIntent,{state:"ready",assetId,reference:`__zoebuild_media/v1/${assetId}/image-card-v1/${"a".repeat(64)}.webp`});
    const {pendingImage:__,...mediaRest}=mediaPending;
    const mediaResolved:ZoeAgentCheckpointState={...mediaRest,phase:"working",observations:[observation]};
    await mediaStore.preserve(mediaInitial);await mediaStore.preserve(mediaPending);
    expect((await mediaStore.read())?.state).toEqual(mediaPending);
    expect((await listOwnedZoeAgentCheckpoints(scope)).find(task=>task.operationId===mediaOperationId)).toMatchObject({phase:"media-pending",stagedFileCount:0,nextStep:1});
    await expect(mediaStore.preserve({...mediaResolved,nextStep:2})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(mediaStore.preserve(mediaResolved)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(mediaStore.preserve(mediaResolved,{...mediaPending,pendingImage:{...imageIntent,prompt:"different intent"}})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(mediaStore.preserve({...mediaResolved,observations:[{...observation,response:{...observation.response,reference:"https://example.com/image.png"}}]},mediaPending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await mediaStore.preserve(mediaResolved,mediaPending);await mediaStore.preserve(mediaResolved,mediaPending);
    expect((await mediaStore.read())?.state).toEqual(mediaResolved);
    await expect(mediaStore.preserve({...mediaResolved,observations:[]},mediaPending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    console.log("DURABLE_MEDIA_PENDING_PG=PASS NO_DUPLICATE_ORDINAL=YES");
    const upgradeStore=createPrismaZoeAgentCheckpointStore({...args,operationId:upgradeOperationId});
    const upgradePending:ZoeAgentCheckpointState={...staged,phase:"verification-pending",proposalSummary:"Existing image draft",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"};
    await upgradeStore.preserve(empty);await upgradeStore.preserve(upgradePending);
    await expect(upgradeStore.upgradeExistingMedia({...upgradePending,proposalSummary:"stale digest"})).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    const upgraded=await upgradeStore.upgradeExistingMedia(upgradePending);
    expect(upgraded).toMatchObject({nextStep:1,phase:"working",stagedEdits:staged.stagedEdits,mediaReuse:true,mediaOptimization:true});
    expect(await upgradeStore.upgradeExistingMedia(upgradePending)).toEqual(upgraded);
    expect((await upgradeStore.read())?.state).toEqual(upgraded);
    // A paused diagnostic is valid only while verification is pending.
    await expect(upgradeStore.preserve({...upgradePending,phase:"proposal-ready"},upgradePending)).rejects.toThrow("AGENT_CHECKPOINT_INVALID");
    // A structurally valid stale result must reach the persisted digest CAS.
    const {verificationPause: _stalePause, ...stalePending}=upgradePending;
    const staleReady:ZoeAgentCheckpointState={...stalePending,phase:"proposal-ready"};
    await expect(upgradeStore.preserve(staleReady,upgradePending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect((await upgradeStore.read())?.state).toEqual(upgraded);
    await expect(upgradeStore.upgradeExistingMedia(upgraded)).rejects.toThrow("AGENT_CHECKPOINT_MEDIA_UPGRADE_CONFLICT");
    console.log("DURABLE_EXISTING_MEDIA_UPGRADE_PG=PASS SAME_ORDINAL=YES SOURCE_UNCHANGED=YES");
    // Exercise actual agent -> encrypted store CAS with nested retained reads.
    // Synthetic workspace only; never read or modify Nova Fashion source.
    const repairStore=createPrismaZoeAgentCheckpointStore({...args,operationId:repairOperationId,funding:"paid"});
    const path="src/routes/index.tsx",source="export const Route = {};";
    const edits=[{path,content:'import "./missing"; export const Route = {};',create:false},
      ...Array.from({length:8},(_,i)=>({path:`src/components/Fixture${i}.tsx`,content:`export const n=${i};`,create:true}))];
    const workspace={version:2,language:"web",nodes:[
      {id:"dir:src",kind:"folder",name:"src",parentId:null,createdAt:1,updatedAt:1},
      {id:"dir:routes",kind:"folder",name:"routes",parentId:"dir:src",createdAt:1,updatedAt:1},
      {id:"file:index",kind:"file",name:"index.tsx",parentId:"dir:routes",content:source,createdAt:1,updatedAt:1},
    ],openTabs:[],activeFileId:null,entryFileId:null,stdin:"",expanded:[],leftPct:25} as unknown as WorkspaceStateV2;
    const repairWorking:ZoeAgentCheckpointState={nextStep:84,phase:"working",stagedEdits:edits,fullyReadPaths:[path],
      inspected:[[path,[{start:0,end:source.length}]]],responseCorrections:0,mediaReuse:true,mediaOptimization:true,observations:[
        {action:"read_staged",arguments:{path},response:{path,content:edits[0]!.content}},
        {action:"inspect",arguments:{},response:{reads:[{path,content:source}]}},
        {action:"read_many",arguments:{},response:{reads:[{result:{path,content:source}}]}},
      ]};
    const repairPending:ZoeAgentCheckpointState={...repairWorking,phase:"verification-pending",proposalSummary:"Synthetic repair",verificationPurpose:"intermediate"};
    await repairStore.preserve(repairWorking);await repairStore.preserve(repairPending,repairWorking);
    const interruption={verificationId:"11111111-1111-4111-8111-111111111111",reason:"runner-transport" as const,verifierState:"not-run" as const};
    const interrupted={...repairPending,verificationInterruption:interruption};
    await repairStore.preserve(interrupted,repairPending);
    await repairStore.preserve(interrupted,repairPending);
    expect((await repairStore.read())!.state).toEqual(interrupted);
    await expect(repairStore.preserve({...interrupted,stagedEdits:interrupted.stagedEdits.map((edit,i)=>i===0?{...edit,content:edit.content+" "}:edit)},repairPending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await repairStore.preserve(repairPending,interrupted);
    console.log("DURABLE_VERIFICATION_INTERRUPTION_PG=PASS SAME_ORDINAL=YES");
    const restored=(await repairStore.read())!.state;
    expect(restored).toEqual(repairPending);
    const noProvider=Error("SYNTHETIC_NO_PROVIDER");let dispatches=0;
    await expect(runZoeProjectAgent({workspace,project:{title:"Synthetic",stackId:"tanstack-start-v1",sourceVersion,activePath:null},
      userRequest:args.userRequest,conversation:[],system:"Synthetic acceptance",restoreCheckpoint:restored,resumeCheckpoint:true,
      mediaOptimization:true,mediaTool:async()=>({items:[]}),validateCandidate:()=>null,validateIntermediateCandidate:()=>null,
      checkpoint:async(state,previous)=>repairStore.preserve(state,previous),
      verifyCandidate:async()=>({state:"build-investigation",evidence:{tool:"vite",issues:[{code:"UNRESOLVED_IMPORT",path,line:1,column:8,subject:"./missing"}]},globalCompilerCodes:[]}),
      generate:async(_,step)=>{expect(step).toBe(84);dispatches++;throw noProvider;},
    })).rejects.toBe(noProvider);
    expect(dispatches).toBe(1);
    const repairSaved=(await repairStore.read())!.state;
    expect(repairSaved).toMatchObject({nextStep:84,phase:"working",stagedEdits:edits,mediaReuse:true,mediaOptimization:true});
    expect(repairSaved.observations[0]?.response).toMatchObject({content:"[already staged; reread if needed]"});
    expect(repairSaved.observations.at(-1)?.action).toBe("candidate-build-investigation");
    expect(restored).toEqual(repairPending);
    await expect(repairStore.preserve({...repairWorking,observations:[]},repairPending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    expect((await repairStore.read())?.state).toEqual(repairSaved);
    console.log("DURABLE_RESTORED_BUILD_FEEDBACK_CAS_PG=PASS SAME_ORDINAL=84 FILES=9 PROVIDER_CALLS=0");
    const functionalStore=createPrismaZoeAgentCheckpointStore({...args,operationId:functionalOperationId});
    const browserChecks=[{op:"assert-text",text:"Synthetic cart ready"}] as const;
    const functionalPending:ZoeAgentCheckpointState={...pending,functionalVerification:true,browserChecks};
    await functionalStore.preserve({...staged,functionalVerification:true,browserChecks});
    await functionalStore.preserve(functionalPending);
    const functionalReady:ZoeAgentCheckpointState={...functionalPending,phase:"proposal-ready",verifiedCandidate:{...evidence,
      runtimeSmoke:{...evidence.runtimeSmoke,functionalVerification:{planSha256:candidateCommitRequestDigest(browserChecks),stepsPassed:1}}}};
    await expect(functionalStore.preserve({...functionalReady,verifiedCandidate:evidence},functionalPending)).rejects.toThrow("AGENT_CHECKPOINT_INVALID");
    await expect(functionalStore.preserve({...functionalPending,phase:"working",browserChecks:[{op:"assert-text",text:"weaker"}]},functionalPending)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    // Exercise the real encrypted same-ordinal CAS from a rejected final plan
    // after a verification deployment. No model, browser input or new source.
    const {proposalSummary:oldProposalSummary,...functionalRest}=functionalPending;
    expect(oldProposalSummary).toBeDefined();
    const functionalWorking:ZoeAgentCheckpointState={...functionalRest,phase:"working",observations:[...functionalRest.observations,{action:"candidate-functional-rejected",arguments:{draftSha256:candidateCommitRequestDigest([...functionalRest.stagedEdits].sort((a,b)=>a.path.localeCompare(b.path)))},response:{reason:"BROWSER_FUNCTIONAL_STEP_FAILED",failedStep:0,step:browserChecks[0]}}]};
    await functionalStore.preserve(functionalWorking,functionalPending);
    const oldEpoch=process.env.ZOEBUILD_VERIFICATION_EPOCH;
    process.env.ZOEBUILD_VERIFICATION_EPOCH="verify3-postgres-acceptance";
    try{
      const retry=functionalReverificationState(functionalWorking);
      expect(retry).not.toBeNull();
      await expect(functionalStore.preserve({...retry!,stagedEdits:[{...retry!.stagedEdits[0]!,content:"changed"}]},functionalWorking)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
      await expect(functionalStore.preserve({...retry!,browserChecks:[{op:"assert-text",text:"weaker"}]},functionalWorking)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
      await functionalStore.preserve(retry!,functionalWorking);
      expect((await functionalStore.read())?.state).toEqual(retry);
      const ready:ZoeAgentCheckpointState={...retry!,phase:"proposal-ready",verifiedCandidate:functionalReady.verifiedCandidate};
      await functionalStore.preserve(ready,retry!);
      expect((await functionalStore.read())?.state).toEqual(ready);
      console.log("DURABLE_EXACT_FUNCTIONAL_REVERIFICATION_PG=PASS SAME_ORDINAL=YES PLAN_UNCHANGED=YES PROVIDER_CALLS=0");
    }finally{if(oldEpoch===undefined)delete process.env.ZOEBUILD_VERIFICATION_EPOCH;else process.env.ZOEBUILD_VERIFICATION_EPOCH=oldEpoch;}
    console.log("DURABLE_FUNCTIONAL_PLAN_RECEIPT_PG=PASS SAME_ORDINAL=YES PLAN_IMMUTABLE=YES PROVIDER_CALLS=0");
    // A stalled intermediate pass can initiate only the exact normal final
    // verification. The encrypted store independently recomputes eligibility.
    const stalledStore=createPrismaZoeAgentCheckpointStore({...args,operationId:stalledOperationId});
    const stalledRead={action:"read_staged",arguments:{path:staged.stagedEdits[0]!.path,offset:0,limit:8000},
      response:{path:staged.stagedEdits[0]!.path,source:"staged",offset:0,content:staged.stagedEdits[0]!.content}};
    const stalled:ZoeAgentCheckpointState={...staged,functionalVerification:true,browserChecks,observations:[
      {action:"candidate-intermediate-passed",arguments:{draftSha256:candidateCommitRequestDigest(staged.stagedEdits)},response:{state:"passed"}},
      stalledRead,stalledRead,stalledRead]};
    await stalledStore.preserve({...empty,functionalVerification:true});
    await stalledStore.preserve(stalled);
    const finalPending=agentStalledFinalizationState(stalled);
    expect(finalPending).not.toBeNull();
    await expect(stalledStore.preserve({...finalPending!,proposalSummary:"forged"},stalled)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(stalledStore.preserve({...finalPending!,browserChecks:[{op:"assert-text",text:"weaker"}]},stalled)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await expect(stalledStore.preserve({...finalPending!,stagedEdits:[{...staged.stagedEdits[0]!,content:"changed"}]},stalled)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");
    await stalledStore.preserve(finalPending!,stalled);
    expect((await stalledStore.read())?.state).toEqual(finalPending);
    await expect(stalledStore.preserve({...finalPending!,phase:"proposal-ready"},finalPending!)).rejects.toThrow("AGENT_CHECKPOINT_INVALID");
    const stalledReady:ZoeAgentCheckpointState={...finalPending!,phase:"proposal-ready",verifiedCandidate:functionalReady.verifiedCandidate};
    await stalledStore.preserve(stalledReady,finalPending!);
    expect((await stalledStore.read())?.state).toEqual(stalledReady);
    console.log("DURABLE_STALLED_FINALIZATION_PG=PASS SAME_ORDINAL=YES PLAN_UNCHANGED=YES PROVIDER_CALLS=0");
    const rows=await db.$queryRaw<Array<{ciphertext:string}>>`SELECT "ciphertext" FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId"=${operationId}`;
    expect(rows).toHaveLength(1);expect(rows[0]!.ciphertext).not.toContain("synthetic unverified source");
    const after=await db.codeProject.findUnique({where:{id:owner.codeProject.id},select:{currentVersion:true}});expect(after?.currentVersion).toBe(sourceVersion);
    console.log("DURABLE_CHECKPOINT_PG=PASS SOURCE_VERSION_UNCHANGED=YES");
  }finally{
    try{if(authorized)await db.$executeRaw`DELETE FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${buildProjectId} AND "userId"=${userId} AND "operationId" IN (${operationId},${mediaOperationId},${upgradeOperationId},${repairOperationId},${functionalOperationId},${stalledOperationId})`;}finally{await db.$disconnect();}
  }
},30000);
