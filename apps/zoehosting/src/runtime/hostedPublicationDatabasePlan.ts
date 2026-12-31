import "server-only";
import {createHash} from "node:crypto";
import {hasCandidateCommerceTransport} from "@zoeskoul/build-executor-contracts";
import type {PrismaClient} from "@zoeskoul/db";
import type {VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {readActiveHostedPublicationVerification} from "../publication/hostedPublicationCommand";
import {expectedStandaloneDevelopmentHistory} from "../../../zoebuild/src/lib/build/standaloneDevelopmentSchemaAdmission";
import {createStandaloneRenderSmokePlan} from "../../../zoebuild/src/lib/build/standaloneDraftVerificationPlan";
import {runtimeVerificationPlan} from "../../../zoebuild/src/lib/build/standaloneVerificationRuntimeJournal";

export function publicationDatabaseBindingSha256(scope:VerificationDatabaseScope,expectedGeneration:string,history:readonly Readonly<{name:string;checksum:string}>[]){
 return createHash("sha256").update(JSON.stringify(["zoebuild-publication-database-v1",scope.ownerId,scope.projectId,scope.sourceVersion,scope.attemptId,scope.snapshotSha256,expectedGeneration,history])).digest("hex");
}

/** A publication-only read, on the same private authority used for draft
 * verification. An operation UUID is the allocation attempt. No AI checkpoint,
 * source mutation, user-defined probe or production credential is fabricated. */
export async function readHostedPublicationDatabasePlan(client:PrismaClient,scope:VerificationDatabaseScope){
 try{
  if(scope.sourceVersion<1||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(scope.attemptId))return null;
  const owned=await client.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true}});
  if(!owned)return null;
  const active=await readActiveHostedPublicationVerification(client,{ownerId:scope.ownerId,projectId:scope.projectId,sourceVersion:scope.sourceVersion,snapshotSha256:scope.snapshotSha256,operationId:scope.attemptId});
  if(!active?.databaseRequired||active.commerceRequired||active.request.browserChecks!==undefined||hasCandidateCommerceTransport(active.request.files))return null;
  const history=expectedStandaloneDevelopmentHistory(active.request.files);
  if(!history.length)return null;
  const publicationBindingSha256=publicationDatabaseBindingSha256(scope,active.expectedGeneration,history);
  return Object.freeze({attemptId:scope.attemptId,operationId:scope.attemptId,publicationBindingSha256,plan:runtimeVerificationPlan(createStandaloneRenderSmokePlan()),copyPlan:{baseline:history,target:history}});
 }catch{return null;}
}
