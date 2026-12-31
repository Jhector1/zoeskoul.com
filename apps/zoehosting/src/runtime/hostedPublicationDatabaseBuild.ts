import {databaseAuthority} from "../authority/admission";
import {resolveVerificationPolicy} from "../../../zoebuild/src/lib/build/operationVerificationPolicy";
import "server-only";
import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership,type ZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {isStandaloneRenderSmokeEvidence,STANDALONE_RENDER_SMOKE_CHECKS,STANDALONE_SKIPPED_READBACK_SHA256,type TanstackWorkerBuildExecutionResponseV1} from "@zoeskoul/build-executor-contracts";
import {configuredStandaloneDatabaseAdmin,createStandaloneDatabaseJournal,ensureVerificationDatabase,retireVerificationAllocation,verifyStandaloneDatabaseAdmission,type VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {runnerPost} from "@zoeskoul/platform-server/server/runnerClient";
import {requireRunnerActorKey} from "../../../zoebuild/src/lib/server/runnerActorKey";
import {hasUnresolvedHostedPublicationAllocation,readActiveHostedPublicationBuild} from "../publication/hostedPublicationCommand";
import {readHostedPublicationDatabasePlan} from "./hostedPublicationDatabasePlan";
import {existingDataVerificationConfigured,prepareExistingDataVerificationCopy} from "../../../zoebuild/src/lib/build/standaloneExistingDataVerification";
import {drainTrustedReactProjectPreviewsAtRunner,releaseTrustedReactProjectPreviewDrainAtRunner} from "../../../zoebuild/src/lib/build/reactPreviewRunnerClient";
import {verifyHostedPublicationCopiedMigration} from "./hostedPublicationCopiedMigration";
import {detachedWorkerBody} from "../../../zoebuild/src/lib/build/zoeTanstackWorkerTransport";
import {verifyTanstackWorkerBuildReceipt} from "../../../zoebuild/src/lib/build/zoeTanstackWorkerReceipt";
import {parseRuntimeEvidence,runtimeEvidenceMatchesPlan} from "../../../zoebuild/src/lib/build/standaloneVerificationRuntimeJournal";

type Admission=NonNullable<Awaited<ReturnType<typeof readActiveHostedPublicationBuild>>>;
function need(ok:unknown):asserts ok{if(!ok)throw Error("APP_DATABASE_PUBLICATION_RECONCILIATION_REQUIRED");}
/** Existing-data publication uses the same verification copy, migration and
 * browser authority as edits. No live DB writes or source changes occur here.
 * Only the durable publication CAS winner calls this once. Uncertain outcomes
 * retain the exact allocation/journals for reconciliation, never replay DDL. */
export async function executeHostedPublicationDatabaseBuild(client:PrismaClient,admitted:Admission):Promise<TanstackWorkerBuildExecutionResponseV1>{
 const owner=await acquireZoeGenerationOwnership(admitted.projectId);
 // A competing edit holds the existing project lock; no allocation or DDL
 // has occurred. Let the publication supervisor retry after its normal fences.
 if(!owner)throw Error("APP_DATABASE_PUBLICATION_OWNER_BUSY");
 try{return await executeOwnedDatabaseBuild(client,admitted,owner);}finally{await owner.close();}
}
async function executeOwnedDatabaseBuild(client:PrismaClient,admitted:Admission,owner:ZoeGenerationOwnership):Promise<TanstackWorkerBuildExecutionResponseV1>{
 await owner.check();
 const scope:VerificationDatabaseScope={ownerId:admitted.ownerId,projectId:admitted.projectId,sourceVersion:admitted.sourceVersion,attemptId:admitted.operationId,snapshotSha256:admitted.snapshotSha256};
 const command={...scope,operationId:scope.attemptId};
 const plan=await readHostedPublicationDatabasePlan(client,scope);
 need(admitted.databaseRequired&&plan&&existingDataVerificationConfigured(process.env));
 const authorize=async(candidate:VerificationDatabaseScope=scope)=>{if(!isDeepStrictEqual(candidate,scope))return false;await owner.check();const current=await readActiveHostedPublicationBuild(client,command);const authorized=!!current&&current.databaseRequired&&current.expectedGeneration===admitted.expectedGeneration&&isDeepStrictEqual(plan,await readHostedPublicationDatabasePlan(client,scope));await owner.check();return authorized;};
 need(await authorize());
 // An explicit new operation must have no prior allocation/claim. The
 // existing unique copy and migration journals consume the actual attempt.
 need(!await client.buildRun.findFirst({where:{id:{in:[scope.attemptId,`copy:${scope.attemptId}`,`runtime:${scope.attemptId}`]}},select:{id:true}}));
 need(!await client.buildResource.findFirst({where:{buildProjectId:scope.projectId,type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["attemptId"],equals:scope.attemptId}},select:{id:true}}));
 need(!await hasUnresolvedHostedPublicationAllocation(client,scope.projectId));
 const admin=configuredStandaloneDatabaseAdmin(process.env);
 await verifyStandaloneDatabaseAdmission(client,admin);need(await authorize());
 const allocation=await ensureVerificationDatabase({scope,authorize,journal:createStandaloneDatabaseJournal(databaseAuthority(client),undefined,{scope,...plan.copyPlan,publicationOperationId:scope.attemptId}),connect:admin.connect,fence:admin.fence});
 need(allocation.state==="ready"&&allocation.resourceId&&await authorize());
 const actorKey=await requireRunnerActorKey(scope.ownerId);
 // Reuse the existing preview drain barrier only for the consistent source
 // copy. The editor can reconnect; no customer browser must close.
 const drain=await drainTrustedReactProjectPreviewsAtRunner({actorKey,buildProjectId:scope.projectId});
 need(drain.ok===true&&typeof drain.drainId==="string"&&drain.drainId.length>0);
 try{await prepareExistingDataVerificationCopy({client,credentialClient:databaseAuthority(client),scope,resourceId:allocation.resourceId,admin,plan:plan.copyPlan,authorize,env:process.env});}
 finally{const released=await releaseTrustedReactProjectPreviewDrainAtRunner({actorKey,buildProjectId:scope.projectId,drainId:drain.drainId});need(released.ok===true);}
 need(await authorize());
 await verifyHostedPublicationCopiedMigration({client,scope,resourceId:allocation.resourceId,admin,plan:plan.copyPlan,publicationBindingSha256:plan.publicationBindingSha256,authorize,env:process.env});
 need(await authorize());
 const request={...admitted.request,browserChecks:STANDALONE_RENDER_SMOKE_CHECKS},body=detachedWorkerBody(request);
 const response=await runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string;artifactSha256?:string;functionalVerification?:unknown;privateApiVerification?:unknown;smokeEvidence?:unknown;readback?:{readbackSha256?:string;checksPassed?:number;state?:string};publicationBuild?:TanstackWorkerBuildExecutionResponseV1["result"]}}>("/build/jobs/verification-runtime",actorKey,request,{requestId:scope.attemptId,publicationRuntime:true,...(body?{detachedWorkerBody:body}:{})});
 const v=response?.result,build=v?.publicationBuild;
 need(response?.ok===true&&v?.state==="database-runtime-smoke-verified-unpromoted"&&v.projectId===scope.projectId&&v.sourceVersion===scope.sourceVersion&&v.attemptId===scope.attemptId&&v.snapshotSha256===scope.snapshotSha256&&v.functionalVerification===null&&v.privateApiVerification===null&&isStandaloneRenderSmokeEvidence(v.smokeEvidence)&&v.readback?.readbackSha256===STANDALONE_SKIPPED_READBACK_SHA256&&v.readback.checksPassed===0&&v.readback.state==="skipped"&&build&&build.artifact.sha256===v.artifactSha256&&build.runtimeDependencies&&build.dependencyExportTicket);
 const execution={ok:true as const,result:build};
 const policy=resolveVerificationPolicy({boundary:"publication",sourceVersion:admitted.request.sourceVersion,files:admitted.request.files});
 if(policy.kind!=="runtime")throw Error("PUBLICATION_POLICY_INVALID");
 const receipt=verifyTanstackWorkerBuildReceipt({request:admitted.request,execution,requireRuntimeReceipt:policy.requireRuntimeReceipt,
   requirePublicBinaryAssets:policy.requirePublicBinaryAssets,requireBrowserReceipt:true});
 need(receipt.runtimeSmoke?.state==="passed"&&receipt.runtimeDependencies&&await authorize());
 // Independently read the completed private authority journal before accepting
 // any bytes or retiring the exact copied allocation. No synthetic success.
 const run=await client.buildRun.findFirst({where:{id:`runtime:${scope.attemptId}`,buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,provider:"zoebuild-verification-runtime-v1",operation:"test",status:"succeeded",completedAt:{not:null},errorCode:null},select:{meta:true}});
 const meta=run?.meta;
 need(meta&&typeof meta==="object"&&!Array.isArray(meta)&&meta.ownerId===scope.ownerId&&meta.resourceId===allocation.resourceId&&meta.snapshotSha256===scope.snapshotSha256&&meta.operationId===scope.attemptId&&meta.publicationBindingSha256===plan.publicationBindingSha256&&meta.readbackCount===0&&meta.readbackSha256===plan.plan.readbackSha256&&meta.browserSha256===plan.plan.browserSha256);
 const evidence=parseRuntimeEvidence(meta.evidence);
 need(evidence&&runtimeEvidenceMatchesPlan(evidence,plan.plan)&&evidence.artifactSha256===receipt.artifactSha256&&await authorize());
 await retireVerificationAllocation({client:databaseAuthority(client),scope,resourceId:allocation.resourceId,admin,authorize});
 need(await authorize());
 return execution;
}
