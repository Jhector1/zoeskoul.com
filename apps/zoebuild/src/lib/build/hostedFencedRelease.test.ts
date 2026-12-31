import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, vi } from "vitest";
vi.mock("server-only",()=>({}));
vi.mock("../../../../zoehosting/src/authority/hostedProductionPolicy",()=>({productionHostedSelection:vi.fn((_projectId:string,env:Record<string,string|undefined>)=>env.NODE_ENV==="production"?{}:null),productionHostedScope:vi.fn((projectId:string,ownerId:string)=>({projectId,ownerId}))}));
vi.mock("../../../../zoehosting/src/runtime/privatePublishControl",()=>({invokeHostedFencedCommand:vi.fn()}));
const recovery=vi.hoisted(()=>({feature:vi.fn(),evidence:vi.fn(),database:vi.fn(),prepare:vi.fn(),admit:vi.fn(),dispatch:vi.fn(),dbDispatch:vi.fn(),commit:vi.fn()}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:recovery.feature}));
vi.mock("../../../../zoehosting/src/publication/hostedRetainedReleaseAdmission",()=>({readHostedPreparationEvidence:recovery.evidence,readHostedDatabasePreparationEvidence:recovery.database}));
vi.mock("../../../../zoehosting/src/runtime/hostedProductionDatabasePreparation",()=>({prepareOwnedHostedProductionDatabase:recovery.prepare,commitPreparedHostedProductionRuntime:recovery.commit,admitPreparedHostedProductionRuntime:recovery.admit,dispatchPreparedHostedPrivateRuntime:recovery.dispatch,dispatchOwnedHostedDatabasePrivateRuntime:recovery.dbDispatch}));
vi.mock("../../../../zoehosting/src/publication/hostedFencedPublication",()=>({executeOwnedFencedPublication:vi.fn(),recoverOwnedFencedPublication:vi.fn()}));
import { fencedBundleKey, pendingIntent, publishFencedRelease, selectsFencedRelease, verifyFencedCandidate } from "./hostedFencedRelease";
const s={ownerId:"owner-one",projectId:"project-one",hostname:"alpha.sites.zoebuild.test"};
const bytes=Buffer.from("verified bundle");
const objectSha256=createHash("sha256").update(bytes).digest("hex");
const target={sourceVersion:7,artifactHash:"a".repeat(64),objectSha256};
const ref={kind:"node-server-bundle-v1" as const,ownerId:s.ownerId,buildProjectId:s.projectId,sourceVersion:7,artifactSha256:target.artifactHash,objectSha256,snapshotSha256:"b".repeat(64),objectKey:fencedBundleKey(s.ownerId,s.projectId,target),artifactFiles:3,artifactBytes:40};
const row={id:"operation-one",buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,expectedGeneration:9007199254740993n,action:"publish",targetDeploymentId:"deployment-one",targetSourceVersion:7,targetArtifactHash:target.artifactHash,targetObjectSha256:objectSha256};
test("fenced lane is selected only by canonical production readiness",()=>{assert.equal(selectsFencedRelease(s.projectId,{}),false);assert.equal(selectsFencedRelease(s.projectId,{NODE_ENV:"production"}),true);});
test("stable deployment identity and exact private bundle key",()=>{const a=verifyFencedCandidate(s,ref,bytes);assert.deepEqual(a,verifyFencedCandidate(s,ref,bytes));assert.equal(a.objectSha256,objectSha256);assert.match(a.deploymentId,/^hosted-[a-f0-9]{64}$/);});
test("reject wrong bundle or scope before persistence",()=>{for(const bad of [{...ref,ownerId:"owner-two"},{...ref,buildProjectId:"project-two"},{...ref,objectKey:"bad"},{...ref,artifactBytes:-1},{...ref,snapshotSha256:"bad"}])assert.throws(()=>verifyFencedCandidate(s,bad,bytes));assert.throws(()=>verifyFencedCandidate(s,ref,Buffer.from("different")));});
test("pending recovery reconstructs exact journal intent without generation rounding",()=>{const op=pendingIntent(s,row);assert.equal(op.expectedGeneration,row.expectedGeneration);assert.equal(op.operationId,row.id);assert.deepEqual(op.target,{deploymentId:row.targetDeploymentId,...target});});
test("reject cross-tenant or malformed journal",()=>{for(const bad of [{...row,requestedByOwnerId:"owner-two"},{...row,buildProjectId:"project-two"},{...row,targetSourceVersion:null},{...row,action:"unknown"},{...row,expectedGeneration:-1n}])assert.throws(()=>pendingIntent(s,bad));});
test("unpublish requires a null target",()=>{assert.throws(()=>pendingIntent(s,{...row,action:"unpublish"}));assert.equal(pendingIntent(s,{...row,action:"unpublish",targetDeploymentId:null,targetSourceVersion:null,targetArtifactHash:null,targetObjectSha256:null}).target,null);});

// The actual journal executor has independent real-PostgreSQL acceptance.
// These tests exercise the application dispatch boundary using controlled mocks.
import type { PrismaClient } from "@zoeskoul/db";
import { inspectFencedRelease,recoverFailedFencedRelease } from "./hostedFencedRelease";
import { executeOwnedFencedPublication, recoverOwnedFencedPublication } from "./hostedFencedPublication";
function fakeClient(){
  const tx={buildProject:{findFirst:async()=>({hostedActivation:{generation:row.expectedGeneration}})},buildHostedPublicationOperation:{findFirst:async()=>row}};
  return {$transaction:async(f:(arg:typeof tx)=>unknown)=>f(tx)} as unknown as PrismaClient;
}
async function optedIn(f:()=>Promise<void>){
  vi.stubEnv("NODE_ENV","production");
  try { await f(); } finally { vi.unstubAllEnvs(); }
}
test("unknown outcome reads acknowledgement without dispatch or artifact read",async()=>optedIn(async()=>{
  vi.mocked(recoverOwnedFencedPublication).mockResolvedValue({state:"await-provider"});
  vi.mocked(executeOwnedFencedPublication).mockClear();
  const result=await inspectFencedRelease(fakeClient(),s,null,()=>{throw new Error("must not read storage");});
  assert.deepEqual(result,{state:"pending",operationId:row.id});
  assert.equal(vi.mocked(executeOwnedFencedPublication).mock.calls.length,0);
}));
test("explicit recovery rejects a changed operation id",async()=>optedIn(async()=>{
  vi.mocked(recoverOwnedFencedPublication).mockResolvedValue({state:"await-provider"});
  vi.mocked(executeOwnedFencedPublication).mockClear();
  await assert.rejects(inspectFencedRelease(fakeClient(),s,"operation-other",()=>{throw new Error("must not read storage");}),/FENCED_RETRY_MISMATCH/);
  assert.deepEqual(await inspectFencedRelease(fakeClient(),s,row.id,()=>({read:async()=>Buffer.from("wrong")})),{state:"pending",operationId:row.id});
  assert.equal(vi.mocked(executeOwnedFencedPublication).mock.calls.length,0);
}));
test("explicit recovery never redispatches an uncertain provider mutation",async()=>optedIn(async()=>{
  vi.mocked(recoverOwnedFencedPublication).mockResolvedValue({state:"await-provider"});
  vi.mocked(executeOwnedFencedPublication).mockClear();
  const result=await inspectFencedRelease(fakeClient(),s,row.id,()=>({read:async(key)=>{assert.equal(key,ref.objectKey);return bytes;}}));
  assert.deepEqual(result,{state:"pending",operationId:row.id});
  assert.equal(vi.mocked(executeOwnedFencedPublication).mock.calls.length,0);
}));

function recoveryFixture(){
 const intentRow={...row,targetDeploymentId:verifyFencedCandidate(s,ref,bytes).deploymentId,completedAt:null,activationToken:null};
 const expected={operationId:intentRow.id,sourceVersion:7,expectedGeneration:intentRow.expectedGeneration,snapshotSha256:ref.snapshotSha256};
 const read=vi.fn(async()=>bytes);
 const dep=vi.fn(async()=>({buildArtifact:{kind:ref.kind,provider:"zoebuild-hosted-runtime-v1",buildProjectId:s.projectId,sourceVersion:7,artifactHash:ref.artifactSha256,outputPath:ref.objectKey,fileCount:ref.artifactFiles,totalBytes:ref.artifactBytes}}));
 const client={buildProject:{findFirst:async()=>({hostedHostname:{hostname:s.hostname}})},buildHostedPublicationOperation:{findFirst:async()=>intentRow},buildDeployment:{findFirst:dep}} as unknown as PrismaClient;
 const intent=pendingIntent(s,intentRow);
 recovery.feature.mockReset().mockResolvedValue(null);recovery.evidence.mockReset().mockResolvedValue({kind:"static",snapshotSha256:ref.snapshotSha256});
 recovery.commit.mockReset().mockResolvedValue({state:"completed",operation:intent,generation:intent.expectedGeneration+1n,activationToken:"fixture"});
 vi.mocked(recoverOwnedFencedPublication).mockReset().mockResolvedValue({state:"await-provider"});
 return {client,expected,read,dep,intent};
}
test("failed publication commits only exact retained private runtime evidence and artifact",async()=>optedIn(async()=>{
 const f=recoveryFixture();
 assert.equal(await recoverFailedFencedRelease(f.client,s,f.expected,()=>({read:f.read})),true);
 assert.equal(f.read.mock.calls.length,1);assert.equal(recovery.commit.mock.calls.length,1);
 assert.deepEqual(recovery.commit.mock.calls[0]?.[1],f.intent);assert.deepEqual(recovery.commit.mock.calls[0]?.[2],ref);
}));
test("failed publication missing proof or revoked access cannot dispatch a commit",async()=>optedIn(async()=>{
 for(const invalid of ["missing","snapshot","access"]){
  const f=recoveryFixture();
  if(invalid==="missing")recovery.evidence.mockResolvedValue(null);
  if(invalid==="snapshot")recovery.evidence.mockResolvedValue({snapshotSha256:"0".repeat(64)});
  if(invalid==="access")recovery.feature.mockResolvedValue({code:"denied"});
  assert.equal(await recoverFailedFencedRelease(f.client,s,f.expected,()=>({read:f.read})),false);
  assert.equal(recovery.commit.mock.calls.length,0);assert.equal(f.read.mock.calls.length,0);
 }
}));
test("failed publication with mismatched artifact bytes cannot commit",async()=>optedIn(async()=>{
 const f=recoveryFixture();f.read.mockResolvedValue(Buffer.from("tampered"));
 await assert.rejects(recoverFailedFencedRelease(f.client,s,f.expected,()=>({read:f.read})),/FENCED_ARTIFACT_INVALID/);
 assert.equal(recovery.commit.mock.calls.length,0);
}));
test("existing provider acknowledgement reconciles without reading the artifact or committing again",async()=>optedIn(async()=>{
 const f=recoveryFixture();vi.mocked(recoverOwnedFencedPublication).mockResolvedValue({state:"completed",operation:f.intent,generation:f.intent.expectedGeneration+1n,activationToken:"fixture"});
 assert.equal(await recoverFailedFencedRelease(f.client,s,f.expected,()=>({read:f.read})),true);
 assert.equal(f.read.mock.calls.length,0);assert.equal(recovery.commit.mock.calls.length,0);
}));

 test("missing runtime claim can continue the same operation once, without database preparation",async()=>optedIn(async()=>{
  vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");vi.stubEnv("ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT","1");
  const f=recoveryFixture();recovery.evidence.mockResolvedValue(null);recovery.database.mockResolvedValue({kind:"static",snapshotSha256:ref.snapshotSha256});
  const claims=new Set<string>();const db={...f.client,buildRun:{findUnique:async({where}:any)=>claims.has(where.id)?{id:where.id}:null,create:async({data}:any)=>{claims.add(data.id);return data;},updateMany:async()=>({count:1})}} as unknown as PrismaClient;
  recovery.admit.mockReset().mockResolvedValue(undefined);recovery.dispatch.mockReset().mockResolvedValue(undefined);recovery.dbDispatch.mockClear();
  const dependencies=vi.fn(async()=>({}) as Response),renew=vi.fn(async()=>dependencies);
  assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),true);
  assert.equal(renew.mock.calls.length,1);assert.equal(recovery.admit.mock.calls.length,1);assert.equal(recovery.dispatch.mock.calls.length,1);assert.equal(recovery.dbDispatch.mock.calls.length,0);
  assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false);assert.equal(renew.mock.calls.length,1);
 }));
 test("an existing runtime claim blocks a fresh dependency handoff even without a receipt",async()=>optedIn(async()=>{
  vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");vi.stubEnv("ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT","1");
  const f=recoveryFixture();recovery.evidence.mockResolvedValue(null);recovery.database.mockClear();
  const db={...f.client,buildRun:{findUnique:async()=>({id:"existing"})}} as unknown as PrismaClient;
  const renew=vi.fn();assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false);
  assert.equal(renew.mock.calls.length,0);assert.equal(recovery.database.mock.calls.length,0);
 }));

test("static failed resume retries only its exact pre-dispatch claim, with bounded cooldown and CAS",async()=>optedIn(async()=>{
 vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");vi.stubEnv("ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT","1");
 const f=recoveryFixture();recovery.evidence.mockResolvedValue(null);recovery.database.mockResolvedValue({kind:"static",snapshotSha256:ref.snapshotSha256});
 const prior={buildProjectId:s.projectId,operation:"deploy",provider:"zoebuild-hosted-publication-resume-v1",sourceVersion:7,status:"failed",completedAt:new Date(Date.now()-180_000),errorCode:"HOSTED_RESUME_REVIEW_REQUIRED",meta:{ownerId:s.ownerId,operationId:f.intent.operationId,objectSha256}};
 const update=vi.fn(async(_args:any)=>({count:1}));const create=vi.fn();
 const db={...f.client,buildRun:{findUnique:async({where}:any)=>where.id.startsWith("hosted-resume:")?prior:null,create,updateMany:update}} as unknown as PrismaClient;
 const renew=vi.fn(async()=>vi.fn(async()=>({}) as Response));recovery.admit.mockReset().mockResolvedValue(undefined);recovery.dispatch.mockReset().mockResolvedValue(undefined);
 assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),true);
 assert.equal(create.mock.calls.length,0);assert.equal(renew.mock.calls.length,1);
 assert.equal(update.mock.calls[0]?.[0].data.meta.attempt,2);
 assert.deepEqual(update.mock.calls[0]?.[0].where.meta.equals,prior.meta);
 for(const [mode,change] of [["cooldown",{completedAt:new Date()}],["exhausted",{meta:{...prior.meta,attempt:3}}],["wrong evidence",{meta:{...prior.meta,ownerId:"other-owner"}}],["running",{status:"running"}]] as const){
  const original={...prior};Object.assign(prior,change);renew.mockClear();
  assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false,mode);assert.equal(renew.mock.calls.length,0);Object.assign(prior,original);
 }
 update.mockResolvedValueOnce({count:0});assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false);assert.equal(renew.mock.calls.length,0);
 recovery.database.mockResolvedValue({kind:"unknown",snapshotSha256:ref.snapshotSha256});
 assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false);assert.equal(renew.mock.calls.length,0);
}));

test("database failed resume reopens only the exact terminal failed runtime claim under the bounded resume claim",async()=>optedIn(async()=>{
 vi.stubEnv("ZOEBUILD_GENERATION_WORKER_PROCESS","1");vi.stubEnv("ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT","1");
 const f=recoveryFixture();
 const binding={resourceId:"resource-one",allocationId:"1".repeat(32),database:"fixture-db",clusterSystemId:"123"};
 recovery.evidence.mockResolvedValue(null);
 recovery.database.mockResolvedValue({kind:"database",snapshotSha256:ref.snapshotSha256,binding,history:[{name:"init",checksum:"c".repeat(64)}]});
 const runtimeMeta={kind:"zoebuild-hosted-private-runtime-v1",ownerId:s.ownerId,operationId:f.intent.operationId,deploymentId:f.intent.target!.deploymentId,snapshotSha256:ref.snapshotSha256,artifactHash:ref.artifactSha256,objectSha256:ref.objectSha256,databaseRequired:true,binding};
 const runtime={id:`hosted-runtime:${f.intent.operationId}`,buildProjectId:s.projectId,operation:"deploy",provider:"zoebuild-hosted-private-runtime-v1",sourceVersion:7,status:"failed",errorCode:"HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED",completedAt:new Date(Date.now()-60_000),meta:runtimeMeta};
 const claims=new Set<string>();const created:any[]=[];
 const db={...f.client,buildRun:{
  findUnique:async({where}:any)=>{
   if(where.id===runtime.id)return {...runtime};
   return claims.has(where.id)?{id:where.id}:null;
  },
  create:async({data}:any)=>{created.push(data);if(claims.has(data.id))throw Object.assign(Error("unique"),{code:"P2002"});claims.add(data.id);return data;},
  updateMany:async()=>({count:1}),
 }} as unknown as PrismaClient;
 recovery.admit.mockReset().mockResolvedValue(undefined);recovery.dbDispatch.mockReset().mockResolvedValue(undefined);recovery.dispatch.mockReset();
 const dependencies=vi.fn(async()=>({}) as Response),renew=vi.fn(async(_ref:unknown,_retained?:unknown)=>dependencies);
 assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),true);
 assert.equal(renew.mock.calls.length,1);
 assert.equal((renew.mock.calls[0] as unknown[])?.[1],bytes);
 assert.equal(recovery.dbDispatch.mock.calls.length,1);
 assert.equal(recovery.dbDispatch.mock.calls[0]?.[5],true);
 assert.equal(recovery.dispatch.mock.calls.length,0);
 assert.equal(created.length,1);assert.equal(created[0]?.id,`hosted-resume:${f.intent.operationId}`);
 // A mismatched binding or a non-terminal/running claim cannot be resumed.
 recovery.database.mockResolvedValue({kind:"database",snapshotSha256:ref.snapshotSha256,binding:{...binding,resourceId:"other"},history:[]});
 assert.equal(await recoverFailedFencedRelease(db,s,f.expected,()=>({read:f.read}),renew),false);
 assert.equal(renew.mock.calls.length,1);
 const sameClaimDb={...f.client,buildRun:{...db.buildRun,findUnique:async({where}:any)=>where.id===runtime.id?{...runtime,status:"running"}:null}} as unknown as PrismaClient;
 assert.equal(await recoverFailedFencedRelease(sameClaimDb,s,f.expected,()=>({read:f.read}),renew),false);
 assert.equal(renew.mock.calls.length,1);
}));


test("running acknowledgement recovery never reads storage or resumes an unacknowledged runtime",async()=>optedIn(async()=>{
 const f=recoveryFixture();const store=vi.fn(()=>({read:f.read})),renew=vi.fn();
 assert.equal(await recoverFailedFencedRelease(f.client,s,f.expected,store,renew,"acknowledgement-only"),false);
 assert.equal(store.mock.calls.length,0);assert.equal(renew.mock.calls.length,0);assert.equal(recovery.evidence.mock.calls.length,0);assert.equal(recovery.commit.mock.calls.length,0);
 vi.mocked(recoverOwnedFencedPublication).mockResolvedValue({state:"completed",operation:f.intent,generation:f.intent.expectedGeneration+1n,activationToken:"fixture"});
 assert.equal(await recoverFailedFencedRelease(f.client,s,f.expected,store,renew,"acknowledgement-only"),true);
 assert.equal(store.mock.calls.length,0);assert.equal(renew.mock.calls.length,0);assert.equal(recovery.commit.mock.calls.length,0);
}));

// Exercise the real persistence path, stopping before any production dispatch.
test("same compiled output may retain two exact bundles without repointing the active release",async()=>optedIn(async()=>{
 const artifacts=new Map<string,any>(),deployments=new Map<string,any>();
 const aCreate=vi.fn(async({data}:any)=>{const value={...data,id:`artifact-${artifacts.size+1}`};artifacts.set(data.outputPath,value);return value;});
 const lookup=vi.fn(async({where}:any)=>{
  const key=where.buildProjectId_sourceVersion_artifactHash_outputPath;
  assert.equal(key.buildProjectId,s.projectId);assert.equal(key.sourceVersion,ref.sourceVersion);assert.equal(key.artifactHash,ref.artifactSha256);
  return artifacts.get(key.outputPath)??null;
 });
 const dCreate=vi.fn(async({data}:any)=>{deployments.set(data.id,{...data});return data;});
 const activation={generation:1n};
 const tx={buildProject:{findFirst:async()=>({hostedActivation:activation})},buildHostedPublicationOperation:{findFirst:async()=>null},buildArtifact:{findUnique:lookup,create:aCreate},buildDeployment:{findUnique:async({where}:any)=>deployments.get(where.id)??null,create:dCreate}};
 const client={$transaction:async(f:(arg:typeof tx)=>unknown)=>f(tx)} as unknown as PrismaClient;
 recovery.prepare.mockReset().mockResolvedValue({state:"prepared"});
 await publishFencedRelease(client,s,1n,ref,bytes,undefined,"operation-first");
 const activeId=verifyFencedCandidate(s,ref,bytes).deploymentId;
 const original={...deployments.get(activeId)}, originalArtifact={...artifacts.get(ref.objectKey)};
 const nextBytes=Buffer.from("different verified bundle"), nextSha=createHash("sha256").update(nextBytes).digest("hex");
 const next={...ref,objectSha256:nextSha,objectKey:fencedBundleKey(s.ownerId,s.projectId,{...target,objectSha256:nextSha})};
 await publishFencedRelease(client,s,1n,next,nextBytes,undefined,"operation-second");
 await publishFencedRelease(client,s,1n,next,nextBytes,undefined,"operation-repeat");
 assert.equal(aCreate.mock.calls.length,2);assert.equal(dCreate.mock.calls.length,2);
 assert.deepEqual(artifacts.get(ref.objectKey),originalArtifact);assert.deepEqual(deployments.get(activeId),original);
 assert.notEqual(deployments.get(verifyFencedCandidate(s,next,nextBytes).deploymentId).buildArtifactId,original.buildArtifactId);
 assert.equal(activation.generation,1n);
 await assert.rejects(publishFencedRelease(client,s,1n,{...next,artifactFiles:next.artifactFiles+1},nextBytes,undefined,"operation-conflict"),/FENCED_ARTIFACT_RECORD_CONFLICT/);
 assert.equal(recovery.prepare.mock.calls.length,3);
 assert.equal(aCreate.mock.calls.length,2);assert.equal(dCreate.mock.calls.length,2);
}));
