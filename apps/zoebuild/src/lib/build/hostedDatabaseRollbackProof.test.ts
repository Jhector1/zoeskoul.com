import assert from "node:assert/strict";
import {beforeEach,test,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
const m=vi.hoisted(()=>({evidence:vi.fn(),verify:vi.fn(),binding:vi.fn(),admit:vi.fn(),access:vi.fn()}));
vi.mock("../../../../zoehosting/src/publication/hostedRetainedReleaseAdmission",()=>({assertHostedRollbackEvidence:m.evidence,HostedManagementAdmissionError:class extends Error{}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:()=>({fence:{applicationSystemId:"12345",platformSystemId:"54321"}}),readOwnedProductionDatabaseBinding:m.binding,verifyStandaloneDatabaseAdmission:m.admit}));
vi.mock("./standaloneVerificationMigrationJournal",()=>({verifyOpenProductionMigrationRuntime:m.verify}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:m.access}));
vi.mock("../../../../zoehosting/src/authority/hostedProductionPolicy",()=>({productionHostedScope:()=>({})}));
import {prepareHostedRollbackProof} from "./hostedDatabaseRollbackProof";
import {deriveAppDatabaseNames} from "@zoeskoul/db";
const target={deploymentId:"release-one",sourceVersion:1,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64)};
const input={ownerId:"owner-one",projectId:"project-one",operationId:"rollback-one",expectedGeneration:4n,action:"rollback" as const,target};
const hostname="fixture.sites.zoebuild.test",allocationId="d".repeat(32);
const binding={resourceId:"resource-one",allocationId,clusterSystemId:"12345",database:deriveAppDatabaseNames(input.projectId,"production",allocationId).database};
const first={name:"first",checksum:"1".repeat(64)},second={name:"second",checksum:"2".repeat(64)};
const retained={kind:"database",sourceOperationId:"publish-one",snapshotSha256:"c".repeat(64),target,binding,history:[first]};
const latest={...retained,sourceOperationId:"publish-two",history:[first,second]};
function fixture(){
 const state={pending:false,generation:4n,proof:null as unknown,command:false};
 const client={buildProject:{findFirst:async()=>({codeProject:{currentVersion:9},hostedHostname:{hostname},hostedActivation:{generation:state.generation}})},buildHostedPublicationOperation:{findFirst:async()=>state.pending?{id:input.operationId}:null},buildRun:{findFirst:async({where}:{where:{id?:string}})=>where.id?{meta:state.proof}:state.command?{id:"command-one"}:null}} as unknown as PrismaClient;
 return {client,state};
}
beforeEach(()=>{vi.resetAllMocks();m.evidence.mockResolvedValue({retained,latest});m.binding.mockResolvedValue(binding);m.access.mockResolvedValue(null);m.verify.mockImplementation(async p=>{assert.equal(await p.authorize(),true);});});
test("uses the latest history and current owned allocation; never checks old editor version as current",async()=>{const {client}=fixture();const proof=await prepareHostedRollbackProof(client,input);assert.equal(proof?.meta.sourceOperationId,"publish-one");assert.equal(proof?.meta.latestSourceOperationId,"publish-two");assert.deepEqual(proof?.meta.history,[first,second]);assert.equal(m.binding.mock.calls[0]?.[1].sourceVersion,9);assert.deepEqual(m.verify.mock.calls[0]?.[0].history,[first,second]);});
test("foreign allocation, stale generation, competing command and denied feature fail closed",async()=>{for(const bad of ["allocation","generation","command","access"]){const {client,state}=fixture();m.binding.mockResolvedValue(binding);m.access.mockResolvedValue(null);if(bad==="allocation")m.binding.mockResolvedValue({...binding,resourceId:"resource-two"});if(bad==="generation")state.generation=5n;if(bad==="command")state.command=true;if(bad==="access")m.access.mockResolvedValue({code:"DENIED"});await assert.rejects(prepareHostedRollbackProof(client,input));}});
test("live migration verifier failure cannot return an authorization proof",async()=>{const {client}=fixture();m.verify.mockRejectedValueOnce(Error("history mismatch"));await assert.rejects(prepareHostedRollbackProof(client,input),/history mismatch/);});
test("retry requires the original proof, exact pending operation and fresh live verification",async()=>{const {client,state}=fixture();const proof=await prepareHostedRollbackProof(client,input);state.pending=true;await assert.rejects(prepareHostedRollbackProof(client,input,true));state.proof=proof?.meta;assert.deepEqual(await prepareHostedRollbackProof(client,input,true),proof);state.proof={...proof?.meta,operationId:"wrong-operation"};await assert.rejects(prepareHostedRollbackProof(client,input,true));});
