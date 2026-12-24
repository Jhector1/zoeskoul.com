import {randomBytes,randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {executeZoeEdit,applyZoeEdit} from "./zoeAssistantEditService";
import {bindDurableGenerationRequest,openGenerationGrant} from "./zoeDurableGenerationGrant";
import {enqueueZoeGenerationSubmission,prepareGenerationSubmission} from "./zoeGenerationSubmission";
import {recoverDurableGeneration,type GenerationSupervisorPort} from "./zoeGenerationSupervisor";
import {ZOE_AI_OPERATION_HEADER,ZOE_AGENT_EXECUTION_HEADER} from "./aiBillingOperationIdentity";
import {listOwnedZoeAgentCheckpoints,readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import {candidateCommitRequestDigest,reuseCandidateEvidence} from "./zoeVerifiedCandidateEvidence";
import {mayHydrateObservedSavedHead} from "./preparedDependencyReplayPolicy";
import {prepareTanstackReviewedEdit} from "./zoeTanstackEditProposal";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";

const h=vi.hoisted(()=>({access:vi.fn(),read:vi.fn(),generate:vi.fn(),compile:vi.fn(),interrupt:false,legacy:false}));
vi.mock("./currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:h.access}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:h.read})}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:async()=>({ok:true})}));
vi.mock("../billing/v1FreeWebsitePlanningAdmission",()=>({
  authorizeV1FreeTextOperation:async()=>({kind:"authorized"}),admitV1FreeTextOperation:async()=>({kind:"authorized"})
}));
vi.mock("./zoeCapabilityReality",()=>({resolveZoeCapabilityReality:async()=>({commerce:{}})}));
vi.mock("./zoeDatabaseSchemaTool",()=>({createZoeDatabaseSchemaTool:async()=>null}));
vi.mock("./zoeAgentImageExecution",()=>({createZoeAgentExistingImageOptimizer:async()=>null,createZoeAgentUploadedImageOptimizer:async()=>null,createZoeAgentImagePort:async()=>null}));
vi.mock("./zoeMediaPlacementServer",()=>({createZoeAgentMediaTool:()=>undefined,prepareOwnedNativeMediaPlacement:async()=>null}));
vi.mock("./v1LocalProjectTextBilling",()=>({resolveProjectAssistantTextModel:async()=>({})}));
vi.mock("./createZoeBuildAiPlanner",()=>({createZoeBuildAiJsonTransport:()=>({})}));
vi.mock("./serverOwnedZoeBuildMetering",()=>({createRequiredZoeBuildAssistantTransport:()=>({generateJsonText:h.generate})}));
vi.mock("./saveBuildProjectSource",async importOriginal=>{
  const actual=await importOriginal<typeof import("./saveBuildProjectSource")>();
  return {...actual,createPrismaBuildProjectSourceWriter:(...args:Parameters<typeof actual.createPrismaBuildProjectSourceWriter>)=>{
    if(h.interrupt){h.interrupt=false;throw Error("simulated write outage");}
    return actual.createPrismaBuildProjectSourceWriter(...args);
  }};
});
vi.mock("./zoeTanstackWorkerCandidate",()=>({
  verifyTanstackWorkerEditCandidate:async(input:Parameters<typeof import("./zoeTanstackWorkerCandidate").verifyTanstackWorkerEditCandidate>[0])=>{
    const {userId:ownerId,buildProjectId:projectId,verificationId,sourceVersion}=input;
    const requestSha256=candidateCommitRequestDigest(input.edits.map(e=>[e.path,e.content,e.beforeSha256]));
    const scope={ownerId,projectId,sourceVersion,requestSha256,policySha256:"c".repeat(64),snapshotSha256:requestSha256,verificationId:verificationId!,now:Date.now()};
    const reused=reuseCandidateEvidence(input.retainedVerification,scope);
    if(reused)return reused;
    if(h.legacy&&h.compile.mock.calls.length===1){
      h.legacy=false;
      throw Error("verifier transport interrupted before dispatch");
    }
    h.compile();
    const artifactSha256="b".repeat(64);
    return {verificationId,sourceVersion,snapshotSha256:requestSha256,artifactSha256,state:"passed",reason:"runner-passed",browser:"smoke-passed",capacitySource:null,
      runtimeSmoke:{state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"},
      commitBinding:h.legacy?undefined:{format:1,ownerId,projectId,requestSha256,policySha256:scope.policySha256,verifiedAt:scope.now,originVerificationId:verificationId}};
  }
}));

it.runIf(process.env.ZOEBUILD_LIFECYCLE_ACCEPTANCE==="LOCAL_ONLY").each(["success","page","repair","review","interruption","legacy","conflict"])("commits a verified R8 candidate safely after %s",async scenario=>{
  vi.clearAllMocks();
  const url=new URL(process.env.DATABASE_URL!);
  if(url.host!=="127.0.0.1:56497"||url.pathname!=="/zb_lifecycle"||url.search||url.protocol!=="postgresql:")throw Error("DISPOSABLE_DB_REQUIRED");
  const db=getPrismaClient(),userId=randomUUID(),projectId=randomUUID(),codeProjectId=randomUUID(),operationUuid=randomUUID();
  vi.stubEnv("ZOEBUILD_AI_RESULT_KEY_V1",randomBytes(32).toString("base64"));
  vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");
  const page=(title:string)=>`import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main><a href="/old">Legacy</a>${title}</main>});`;
  const path="src/routes/index.tsx",content=page("Updated");
  const workspace={version:2,language:"web",stdin:"",expanded:[],leftPct:30,openTabs:["home"],entryFileId:"home",activeFileId:"home",
    nodes:[["src","folder","src",null],["routes","folder","routes","src"],["router","file","router.tsx","src","export const router = {};"],
      ["root","file","__root.tsx","routes","export const Route = {};"],["home","file","index.tsx","routes",page("Original")]]
      .map(([id,kind,name,parentId,text])=>({id,kind,name,parentId,...(text?{content:text}:{}),createdAt:1,updatedAt:1}))} as WorkspaceStateV2;
  const input={userId,projectId,operationUuid,clientTurnId:randomUUID(),sourceVersion:8,sessionHash:"a".repeat(64),funding:"free_generation" as const,
    body:{prompt:"Update the home heading",baseVersion:8,conversation:[],autoContinue:true,autoApplyVerified:scenario!=="review"}};
  const {scope,grant}=prepareGenerationSubmission(input);
  const {operationId}=scope;
  const task={client:db,userId,buildProjectId:projectId,operationId};
  const ctx={params:Promise.resolve({buildProjectId:projectId})};
  const head=()=>db.codeProject.findUniqueOrThrow({where:{id:codeProjectId}});
  h.access.mockResolvedValue({userId,entitlements:[]});
  h.read.mockImplementation(async()=>({sourceVersion:(await head()).currentVersion,workspace,codeProjectId,status:"draft",title:"Fixture",activePath:path,stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"}}));
  const edits=[{path,content,create:false}];
  if(scenario==="page")edits.push({path:"src/routes/contact.tsx",content:"import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/contact')({component:()=> <main>Contact us</main>});",create:true});
  h.generate.mockResolvedValue({text:JSON.stringify({kind:"propose",path:"",query:"",prefix:"",offset:0,limit:0,summary:"Updated heading",publicUpdate:"",edits,patches:[],reads:[]})});
  if(scenario==="repair")h.generate.mockResolvedValueOnce({text:JSON.stringify({kind:"propose",path:"",query:"",prefix:"",offset:0,limit:0,summary:"Incomplete heading",publicUpdate:"",edits:[{path,content:"export const Route = <main>",create:false}],patches:[],reads:[]})});
  const ownership={projectId,check:async()=>{},close:async()=>{}};
  const request=(body:unknown,epoch:string)=>new Request(`http://localhost/api/build/projects/${projectId}/assistant/edit`,{method:"POST",headers:{
    "content-type":"application/json",origin:"http://localhost",[ZOE_AI_OPERATION_HEADER]:operationUuid,[ZOE_AGENT_EXECUTION_HEADER]:epoch},body:JSON.stringify(body)});
  try{
    await db.user.create({data:{id:userId}});
    const snapshot=JSON.parse(JSON.stringify(workspace));
    await db.codeProject.create({data:{id:codeProjectId,ownerId:userId,title:"Acceptance",language:"web",workspace:snapshot,entryPath:path,activePath:path,currentVersion:8}});
    await db.buildProject.create({data:{id:projectId,codeProjectId,stackId:"tanstack-start-v1"}});
    await db.codeProjectRevision.create({data:{projectId:codeProjectId,version:8,snapshot,createdById:userId}});
    const admitted=await enqueueZoeGenerationSubmission(db,input);
    expect(await enqueueZoeGenerationSubmission(db,input)).toEqual(admitted);
    const req=request(input.body,operationUuid);
    bindDurableGenerationRequest(req,{scope,grant,ownership,priorRunning:false});
    h.interrupt=scenario==="interruption"||scenario==="conflict";
    h.legacy=scenario==="legacy";
    const first=await executeZoeEdit(req,ctx,()=>{});
    if(scenario==="review"){
      expect(await first.json()).toMatchObject({ok:true,proposal:{savedTaskId:operationUuid}});
      expect((await head()).currentVersion).toBe(8);
      expect((await readOwnedZoeAgentCheckpoint(task))?.draft.state.verifiedCandidate?.browser).toBe("smoke-passed");
      return;
    }
    if(scenario==="success"||scenario==="page"||scenario==="repair"){
      expect(await first.json()).toMatchObject({ok:true,committed:{sourceVersion:9,chatReceiptStored:true}});
    }else{
      expect(await first.json()).toMatchObject({ok:false,code:"BUILD_EDIT_APPLY_FAILED"});
      expect((await head()).currentVersion).toBe(8);
      const retained=await readOwnedZoeAgentCheckpoint(task);
      const state=retained!.draft.state;
      expect(state.verifiedCandidate?.browser).toBe(scenario==="legacy"?undefined:"smoke-passed");
      const proposal=prepareTanstackReviewedEdit({workspace,baseVersion:8,summary:state.proposalSummary!,drafts:state.stagedEdits,fullyInspectedPaths:state.fullyReadPaths,verification:state.verifiedCandidate});
      if(scenario!=="legacy"){
        expect(proposal.summary).toContain("browser smoke passed");
        expect(proposal.summary).not.toContain("rendering are not verified");
      }
      const run=await db.buildRun.findUniqueOrThrow({where:{id:operationUuid}});
      expect(run.status).toBe("running");
      const row={...scope,id:operationUuid,currentVersion:8,archived:false,status:"running" as const,errorCode:null,meta:run.meta};
      if(scenario==="conflict"){
        await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:9}});
        const stale=await applyZoeEdit(request({savedTaskId:operationUuid,baseVersion:8,edits:proposal.edits},randomUUID()),ctx);
        expect(stale.status).toBe(409);
        expect(JSON.stringify((await head()).workspace)).not.toContain("Updated");
        expect(h.generate).toHaveBeenCalledOnce();
        expect(h.compile).toHaveBeenCalledOnce();
        return;
      }
      let result:unknown;
      const port:GenerationSupervisorPort={ownership:async()=>ownership,reload:async()=> (await db.buildRun.findUniqueOrThrow({where:{id:operationUuid}})).status==="running"?row:null,
        open:openGenerationGrant,authority:async()=>"ready",checkpoint:()=>readOwnedZoeAgentCheckpoint(task),now:()=>Date.now()+20000,uuid:randomUUID,
        disposition:async()=>{throw Error("unexpected disposition");},dispatch:async job=>{
          expect(job.body.verificationOnly).toBe(true);
          const recovered=request(job.body,job.executionId);
          bindDurableGenerationRequest(recovered,job);
          const response=await executeZoeEdit(recovered,ctx,()=>{});
          result=await response.json();return response.status;
        }};
      expect(await recoverDurableGeneration(row,port)).toBe("recovered");
      expect(result).toMatchObject({ok:true,committed:{sourceVersion:9,chatReceiptStored:true}});
      expect(await recoverDurableGeneration(row,port)).toBe("gone");
      const replay=await applyZoeEdit(request({savedTaskId:operationUuid,baseVersion:8,edits:proposal.edits},randomUUID()),ctx);
      expect(await replay.json()).toMatchObject({ok:true,replayed:true,sourceVersion:9});
    }
    const saved=await head();
    expect(mayHydrateObservedSavedHead(8,9,saved.currentVersion)).toBe(true);
    expect(JSON.stringify(saved.workspace)).toContain("Updated");
    if(scenario==="page")expect(JSON.stringify(saved.workspace)).toContain("Contact us");
    expect(await db.codeProjectRevision.count({where:{projectId:codeProjectId}})).toBe(2);
    expect(await db.zoeBuildChatMessage.count({where:{buildProjectId:projectId,role:"assistant"}})).toBe(1);
    expect(await listOwnedZoeAgentCheckpoints(task)).toEqual([]);
    expect(h.generate).toHaveBeenCalledTimes(scenario==="repair"?2:1);
    expect(h.compile).toHaveBeenCalledTimes(scenario==="legacy"?2:1);
  }finally{
    await db.codeProject.deleteMany({where:{id:codeProjectId,ownerId:userId}});
    await db.user.deleteMany({where:{id:userId}});
    await db.$disconnect();vi.unstubAllEnvs();
  }
},60000);
