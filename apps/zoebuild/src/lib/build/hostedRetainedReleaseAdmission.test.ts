import assert from "node:assert/strict";
import {test,vi} from "vitest";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
import {readRetainedHostedRuntimeKind,assertHostedRollbackEvidence,readHostedPreparationEvidence,readHostedDatabasePreparationEvidence} from "./hostedRetainedReleaseAdmission";
const scope={projectId:"project-one",ownerId:"owner-one"};
const target={deploymentId:"deployment-one",sourceVersion:2,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64)};
const prior={...target,deploymentId:"deployment-two",sourceVersion:3,artifactHash:"c".repeat(64),objectSha256:"d".repeat(64)};
function fixture(){
 const calls:Record<string,unknown>[]=[];
 const f={targetDb:false,priorDb:false,missing:false,foreign:false,wrongReceipt:false,wrongBinding:false,changedHistory:false,foreignAllocation:false};
 function receipt(t:typeof target,db:boolean,kind:string){
  const operationId=`publish-${t.sourceVersion}`;
  const allocationId=f.foreignAllocation&&t===target?"1".repeat(32):"a".repeat(32);
  const binding={resourceId:"resource-one",allocationId,clusterSystemId:"12345",database:deriveAppDatabaseNames(scope.projectId,"production",allocationId).database};
  const history=[{name:"initial",checksum:f.changedHistory&&t===target?"0".repeat(64):"f".repeat(64)},...(t===prior?[{name:"second",checksum:"e".repeat(64)}]:[])];
  const base={ownerId:f.foreign?"owner-two":scope.ownerId,operationId,deploymentId:t.deploymentId,snapshotSha256:"e".repeat(64),artifactHash:t.artifactHash,objectSha256:t.objectSha256};
  return kind==="migrate"?{kind:"zoebuild-hosted-production-database-v1",...base,databaseRequired:db,history:db?history:[],binding:db?binding:null,runtime:"not-admitted"}:{kind:"zoebuild-hosted-private-runtime-v1",...base,...(db?{databaseRequired:true,binding:f.wrongBinding?{...binding,resourceId:"resource-two"}:binding}:{}),receipt:{state:"private-runtime-ready",projectId:scope.projectId,operationId,objectSha256:f.wrongReceipt?"0".repeat(64):t.objectSha256,publicRouting:false,databaseAdmitted:db}};
 }
 const client={buildHostedPublicationOperation:{findFirst:async({where}:{where:Record<string,unknown>})=>{
  calls.push(where);if(!where.targetDeploymentId)return {targetDeploymentId:prior.deploymentId,targetSourceVersion:prior.sourceVersion,targetArtifactHash:prior.artifactHash,targetObjectSha256:prior.objectSha256};
  const t=where.targetDeploymentId===target.deploymentId?target:prior;return where.requestedByOwnerId===scope.ownerId&&where.buildProjectId===scope.projectId&&where.targetSourceVersion===t.sourceVersion&&where.targetArtifactHash===t.artifactHash&&where.targetObjectSha256===t.objectSha256?{id:`publish-${t.sourceVersion}`}:null;
 }},buildRun:{findFirst:async({where}:{where:Record<string,unknown>})=>{if(f.missing)return null;const t=where.sourceVersion===target.sourceVersion?target:prior;return {meta:receipt(t,t===target?f.targetDb:f.priorDb,String(where.operation))};}}} as unknown as PrismaClient;
 return {client,f,calls};
}
test("static retained releases require exact original publication and both completed receipts",async()=>{const {client,calls}=fixture();assert.equal(await readRetainedHostedRuntimeKind(client,scope,target),"static");await assertHostedRollbackEvidence(client,scope,target);assert.ok(calls.every(c=>c.requestedByOwnerId===scope.ownerId&&c.buildProjectId===scope.projectId));});
test("mixed database and static lanes deny rollback before mutation",async()=>{for(const field of ["targetDb","priorDb"] as const){const {client,f}=fixture();f[field]=true;await assert.rejects(assertHostedRollbackEvidence(client,scope,target),/BUILD_HOSTED_ROLLBACK_UNVERIFIED/);}});
test("missing, foreign and wrong retained receipts cannot masquerade as static",async()=>{for(const field of ["missing","foreign","wrongReceipt"] as const){const {client,f}=fixture();f[field]=true;assert.equal(await readRetainedHostedRuntimeKind(client,scope,target),"unverified");await assert.rejects(assertHostedRollbackEvidence(client,scope,target),/BUILD_HOSTED_ROLLBACK_UNVERIFIED/);}});

test("database rollback accepts an exact history prefix on the same allocation",async()=>{const {client,f}=fixture();f.targetDb=f.priorDb=true;const proof=await assertHostedRollbackEvidence(client,scope,target);assert.equal(proof.retained.kind,"database");assert.equal(proof.latest.kind,"database");});
test("changed history, mismatched runtime binding and foreign allocation deny rollback",async()=>{for(const field of ["wrongBinding","changedHistory","foreignAllocation"] as const){const {client,f}=fixture();f.targetDb=f.priorDb=true;f[field]=true;await assert.rejects(assertHostedRollbackEvidence(client,scope,target),/BUILD_HOSTED_ROLLBACK_UNVERIFIED/);}});

test("pending runtime proof is scoped to the original operation and does not imply a committed release",async()=>{
 const {client,f,calls}=fixture();
 assert.equal((await readHostedPreparationEvidence(client,scope,target,"publish-2"))?.kind,"static");
 assert.equal(calls.length,0);
 assert.equal(await readHostedPreparationEvidence(client,scope,target,"publish-3"),null);
 f.wrongReceipt=true;assert.equal(await readHostedPreparationEvidence(client,scope,target,"publish-2"),null);
});

test("database-only proof does not imply runtime readiness",async()=>{
 const {client,f}=fixture();f.wrongReceipt=true;
 assert.equal((await readHostedDatabasePreparationEvidence(client,scope,target,"publish-2"))?.kind,"static");
 assert.equal(await readHostedPreparationEvidence(client,scope,target,"publish-2"),null);
 f.foreign=true;assert.equal(await readHostedDatabasePreparationEvidence(client,scope,target,"publish-2"),null);
});
