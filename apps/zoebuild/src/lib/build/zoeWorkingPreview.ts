import {checkZoeAgentExecution} from "./zoeAgentExecution";
import "server-only";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {getBuildProjectCommand,type BuildAccessSnapshot} from "@zoeskoul/build-application";
import {detachedNativeAvMime,ZOEBUILD_PREVIEW_TRANSPORT_LIMITS,isWorkingPreviewCursor,WORKING_PREVIEW_MIN,requiresCandidateCommerceVerification} from "@zoeskoul/build-executor-contracts";
import {createRegisteredDetachedProductionBuildManifest,prepareCompatibleProject,projectRequiresDatabase,inspectProjectCompatibility,
  inspectProjectOwnedDependencyPreparation} from "@zoeskoul/build-preparation";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {createPrismaBuildProjectReader} from "./readBuildProjects";
import {readOwnedZoeAgentCheckpoint} from "./zoeAgentCheckpointStore";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import {verificationRetryDraftDigest} from "./zoeVerificationRetryPolicy";
import {prepareTanstackReviewedEdit} from "./zoeTanstackEditProposal";
import {applyZoeEditsToWorkspace} from "./zoeTargetedSourceEdit";
import {assertDurablePlacementEdits,revalidateDurablePlacement} from "./zoeDurableMediaPlacement";
import {prepareOwnedNativeMediaPlacement,stageZoeMediaPlacement} from "./zoeMediaPlacementServer";
import {prepareInitialWorkerWorkspace} from "./prepareInitialWorkerWorkspace";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";

type Scope={userId:string;buildProjectId:string};
type Execution=Scope&{executionId:string;operationId:string;baseVersion:number};
type LargeAsset={path:string;checksum:string;sizeBytes:number};
type Pin={large:LargeAsset[];sequence:number;draft:string;manifest:string;checkpoint:string;cursor:number;paths:string[]};
type Applied={large?:LargeAsset[];cursor:number;previewId:string;sequence:number;floor:number};
type Active={executionId:string;operationId:string;baseVersion:number;target:Pin;applied:Applied|null};
function conflict():never{throw Error("WORKING_PREVIEW_STALE");}

/** Never trust an editor-supplied path, operation, checkpoint or workspace.
 * Cancellation, a competing save and terminal executions revoke the mapping. */
async function active(scope:Scope):Promise<Active>{
  const rows=await prisma.$queryRaw<Active[]>`
    SELECT r.id AS "executionId", r.meta->>'operationId' AS "operationId", c."currentVersion" AS "baseVersion",
      r.meta->'workingTarget' AS target,r.meta->'workingApplied' AS applied
    FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
    JOIN "ZoeBuildAgentCheckpoint" d ON d."buildProjectId"=b.id AND d."userId"=c."ownerId"
      AND d."operationId"=r.meta->>'operationId' AND d."sourceVersion"=c."currentVersion" AND d."commitOutcome" IS NULL
    WHERE b.id=${scope.buildProjectId} AND c."ownerId"=${scope.userId} AND c."archivedAt" IS NULL AND b.status<>'archived'
      AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL AND r.meta->>'kind'='zoe-agent-execution-v1'
      AND r.meta->>'userId'=c."ownerId" AND r.meta->>'sourceVersion'=c."currentVersion"::text AND r.meta ? 'workingTarget' LIMIT 2`;
  if(rows.length!==1||!isWorkingPreviewCursor(rows[0]?.target?.cursor))return conflict();
  return rows[0]!;
}

export function exactWorkingLease(applied:Applied|null,previewId:string,cursor:number,grantFloor=false){
  return !!applied&&isWorkingPreviewCursor(cursor)&&applied.previewId===previewId&&
    (grantFloor?applied.floor<=cursor&&cursor<=applied.cursor:cursor===applied.cursor);
}
export async function workingLeaseHead(scope:Scope,previewId:string,cursor:number,grantFloor=false){
  const {applied}=await active(scope);
  if(!applied||!exactWorkingLease(applied,previewId,cursor,grantFloor))return conflict();
  return applied.cursor;
}
/** Only restream an unchanged, exact, saved large AV binding. A working
 * replacement must never fall through to bytes from a different revision. */
export async function workingLargeAsset(scope:Scope,previewId:string,cursor:number,path:string){
  const {applied,baseVersion}=await active(scope);
  if(!applied||!exactWorkingLease(applied,previewId,cursor))return conflict();
  const asset=applied.large?.find(f=>f.path===path);
  return asset&&baseVersion>0?{...asset,baseVersion}:null;
}
export async function assertWorkingUpdate(scope:Scope,previewId:string,cursor:number){
  const {target,applied}=await active(scope);
  if(!applied||target.cursor!==cursor||applied.previewId!==previewId||cursor<applied.cursor)conflict();
}
export async function acknowledgeWorkingPreview(scope:Scope,previewId:string,cursor:number){
  const run=await active(scope);
  if(run.target.cursor!==cursor)conflict();
  const floor=run.applied?.previewId===previewId?run.applied.floor:cursor;
  const applied:Applied={cursor,previewId,floor,sequence:run.target.sequence,large:run.target.large};
  const count=await prisma.$executeRaw`UPDATE "BuildRun" r SET meta=jsonb_set(meta,'{workingApplied}',${JSON.stringify(applied)}::jsonb)
    WHERE r.id=${run.executionId} AND r."buildProjectId"=${scope.buildProjectId} AND r.status='running'
    AND r."errorCode" IS NULL AND r.meta->>'userId'=${scope.userId} AND r.meta->'workingTarget'->>'cursor'=${String(cursor)}
    AND EXISTS(SELECT 1 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId" WHERE b.id=r."buildProjectId"
      AND b.status<>'archived' AND c."archivedAt" IS NULL AND c."ownerId"=${scope.userId} AND c."currentVersion"=${run.baseVersion})`;
  if(count!==1)conflict();
}

/** Completed tool batches only. Syntax checking never evaluates application
 * code or runs plugins. A failed batch leaves the previous lease selected. */
export async function coherentWorkingBatch(workspace:WorkspaceStateV2,state:ZoeAgentCheckpointState,baseVersion:number){
  if(!state.stagedEdits.length||state.pendingImage||state.sourceScope||state.databaseSchemaBinding||state.shopifyDiscoveryBinding)return false;
  const inspection=inspectProjectCompatibility(workspace,baseVersion);
  if(!inspection.profile||inspection.restore.length||inspection.diagnostics.some(d=>
    ["LOCAL_IMPORT_UNRESOLVED","IMPORT_DEPENDENCY_UNDECLARED","DATABASE_CONFIGURATION","DEPENDENCY_MISSING","ROOT_ROUTE_MISSING","DATABASE_SCHEMA_MISSING"].includes(d.code)))return false;
  const ts=await import("typescript");
  for(const edit of state.stagedEdits){
    if(!edit.content.trim())return false;
    if(/\.[jt]sx?$/.test(edit.path)){
      const parsed=ts.transpileModule(edit.content,{fileName:edit.path,reportDiagnostics:true,
        compilerOptions:{jsx:ts.JsxEmit.Preserve,target:ts.ScriptTarget.ESNext,module:ts.ModuleKind.ESNext}});
      if(parsed.diagnostics?.some(d=>d.category===ts.DiagnosticCategory.Error))return false;
    }
  }
  return true;
}

async function assemble(scope:Execution,access:BuildAccessSnapshot,sourceVersion:number,readObject?: (key:string)=>Promise<Uint8Array|null>){
  const {userId,buildProjectId,baseVersion,operationId,executionId}=scope;
  const owned=await readOwnedZoeAgentCheckpoint({client:prisma,userId,buildProjectId,operationId});
  if(!owned?.draft.funding||owned.sourceVersion!==baseVersion||access.userId!==userId)return conflict();
  const {state,placementReceipt}=owned.draft;
  if(!state.stagedEdits.length||state.sourceScope||state.pendingImage||state.databaseSchemaBinding||state.shopifyDiscoveryBinding)return conflict();
  const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true,readObject})});
  if(!project||project.status==="archived"||project.sourceVersion!==baseVersion||project.stackId!=="tanstack-start-v1"||
     project.specification?.stackId!=="tanstack-start-v1"||project.specification.requirements.database||project.specification.requirements.commerce)return conflict();
  const base=prepareCompatibleProject(project.workspace,baseVersion).workspace;
  if(placementReceipt){
    await revalidateDurablePlacement(placementReceipt,r=>stageZoeMediaPlacement({userId,buildProjectId,assetId:r.assetId,usage:r.usage,workspace:base}));
    assertDurablePlacementEdits(placementReceipt,state.stagedEdits);
  }
  const proposal=prepareTanstackReviewedEdit({workspace:base,baseVersion,drafts:state.stagedEdits,summary:"Working preview",fullyInspectedPaths:state.fullyReadPaths});
  const edited=applyZoeEditsToWorkspace(base,proposal.edits);
  const native=await prepareOwnedNativeMediaPlacement({userId,buildProjectId,workspace:edited});
  let workspace=native?.workspace??edited;
  if(sourceVersion===WORKING_PREVIEW_MIN&&!await coherentWorkingBatch(workspace,state,baseVersion))return conflict();
  if(baseVersion===0)workspace=await prepareInitialWorkerWorkspace({client:prisma,ownerId:userId,buildProjectId,operationId,executionId,project,workspace,workingDraftSha256:verificationRetryDraftDigest(state)});
  const {request,binaryFiles}=createRegisteredDetachedProductionBuildManifest({buildProjectId,sourceVersion,specification:project.specification,workspace},[]);
  if(projectRequiresDatabase(false,request.files)||requiresCandidateCommerceVerification(request.files,false)||
    inspectProjectOwnedDependencyPreparation({projectId:buildProjectId,files:new Map(request.files.map(f=>[f.path,f.content])),secret:process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET})!=="already-approved")return conflict();
  const manifest=candidateCommitRequestDigest({...request,sourceVersion:baseVersion});
  const large=request.binaryManifest.flatMap(f=>f.checksum&&detachedNativeAvMime(f.path)===f.mimeType&&
    f.sizeBytes>ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes?[{path:f.path,checksum:f.checksum,sizeBytes:f.sizeBytes}]:[]);
  return {request,manifest,large,checkpoint:owned.contentSha256,draft:verificationRetryDraftDigest(state),sequence:state.nextStep,
    paths:proposal.edits.map(e=>e.path),async readBinary(path:string){
      const file=binaryFiles.find(f=>f.path===path);
      if(!file)return conflict();
      return Buffer.from(file.data,"base64");
    }};
}

/** Only the active generation can advertise a checkpoint. Keep a single
 * latest target and one acknowledged lease, never another source snapshot. */
export async function offerWorkingPreview(scope:Execution,access:BuildAccessSnapshot,state:ZoeAgentCheckpointState){
  if(!state.stagedEdits.length||state.sourceScope||state.pendingImage||scope.baseVersion>=WORKING_PREVIEW_MIN)return;
  const {executionId,buildProjectId,userId,operationId,baseVersion}=scope;
  await checkZoeAgentExecution({client:prisma,userId,buildProjectId,executionId,operationId,sourceVersion:baseVersion});
  const {draft,manifest,sequence,paths,large}=await assemble(scope,access,WORKING_PREVIEW_MIN);
  if(sequence<state.nextStep||draft!==verificationRetryDraftDigest(state))return;
  // Dependency preparation is asynchronous. Read-only agent steps and the
  // verification transition may advance the encrypted row without changing
  // its source. Rebind to the latest exact row only when the draft still matches.
  const latest=await readOwnedZoeAgentCheckpoint({client:prisma,userId,buildProjectId,operationId});
  if(!latest||latest.sourceVersion!==baseVersion||!latest.draft.funding||latest.draft.state.pendingImage||
    latest.draft.state.sourceScope||latest.draft.state.databaseSchemaBinding||latest.draft.state.shopifyDiscoveryBinding||
    verificationRetryDraftDigest(latest.draft.state)!==draft)return;
  const checkpoint=latest.contentSha256;
  await prisma.$transaction(async tx=>{
    const rows=await tx.$queryRaw<Array<{target:Pin|null}>>`SELECT r.meta->'workingTarget' AS target FROM "BuildRun" r
      JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
      JOIN "ZoeBuildAgentCheckpoint" d ON d."buildProjectId"=b.id AND d."userId"=c."ownerId" AND d."operationId"=${operationId}
      WHERE b.id=${buildProjectId} AND c."ownerId"=${userId} AND c."currentVersion"=${baseVersion} AND c."archivedAt" IS NULL
      AND b.status<>'archived' AND d."contentSha256"=${checkpoint} AND d."commitOutcome" IS NULL AND d."sourceVersion"=${baseVersion}
      AND r.id=${executionId} AND r.operation='ai_edit' AND r.status='running' AND r."errorCode" IS NULL
      AND r.meta->>'kind'='zoe-agent-execution-v1' AND r.meta->>'operationId'=${operationId} AND r.meta->>'userId'=${userId}
      AND r.meta->>'sourceVersion'=${String(baseVersion)} FOR UPDATE OF r`;
    if(rows.length!==1)return;
    const previous=rows[0]!.target;
    if(previous&&(previous.manifest===manifest||previous.sequence>sequence))return;
    const last=previous?.cursor??(await tx.$queryRaw<Array<{cursor:number|null}>>`
      SELECT max((meta->'workingTarget'->>'cursor')::integer) AS cursor FROM "BuildRun" WHERE "buildProjectId"=${buildProjectId}
      AND operation='ai_edit' AND meta ? 'workingTarget'`)[0]?.cursor??WORKING_PREVIEW_MIN;
    const cursor=last+1;
    if(!isWorkingPreviewCursor(cursor))return;
    const pin:Pin={draft,manifest,sequence,checkpoint,cursor,paths,large};
    await tx.$executeRaw`UPDATE "BuildRun" SET meta=jsonb_set(meta,'{workingTarget}',${JSON.stringify(pin)}::jsonb),
      "updatedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=${executionId}`;
  });
}
export async function workingPreviewSource(input:{access:BuildAccessSnapshot;buildProjectId:string;sourceVersion:number},readObject?: (key:string)=>Promise<Uint8Array|null>){
  if(!input.access.userId)return conflict();
  const scope={userId:input.access.userId,buildProjectId:input.buildProjectId};
  const run=await active(scope);
  if(run.target.cursor!==input.sourceVersion)return conflict();
  const assembled=await assemble({...scope,...run},input.access,input.sourceVersion,readObject);
  if(run.target.draft!==assembled.draft||run.target.manifest!==assembled.manifest||run.target.sequence>assembled.sequence)return conflict();
  const recheck=async()=>{
    const current=await active(scope);
    const owned=await readOwnedZoeAgentCheckpoint({client:prisma,...scope,operationId:run.operationId});
    return current.executionId===run.executionId&&current.target.cursor===input.sourceVersion&&
      owned?.sourceVersion===run.baseVersion&&verificationRetryDraftDigest(owned.draft.state)===run.target.draft;
  };
  if(!await recheck())return conflict();
  return {request:assembled.request,readBinary:assembled.readBinary,recheck};
}
