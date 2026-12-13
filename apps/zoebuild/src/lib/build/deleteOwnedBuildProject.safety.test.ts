import {describe,expect,it,vi} from "vitest";
import type {Prisma} from "@zoeskoul/db";
import {assessOwnedBuildProjectDeletion} from "./deleteOwnedBuildProject";

const input={ownerId:"owner",buildProjectId:"project",expectedTitle:"My project"};
const project={id:input.buildProjectId,codeProjectId:"code",codeProject:{title:input.expectedTitle},commerceStore:null,runs:[],resources:[],deployments:[]};
const countTables=["buildManagedBinaryRevision","buildManagedBinaryUploadIntent","buildMediaAsset","buildArtifact","connectorProjectBinding","buildHostedPublicationOperation","buildMediaGenerationJob","buildMediaOptimizationAttempt","zoeBuildCandidateCommerceGrant"] as const;
function fixture(){
 const createCount=()=>({count:vi.fn(async(_input:unknown)=>0)});
 const counts=Object.fromEntries(countTables.map(table=>[table,createCount()])) as Record<typeof countTables[number],ReturnType<typeof createCount>>;
 const findFirst=vi.fn(async(_input:unknown):Promise<unknown>=>project);
 return {counts,findFirst,tx:{buildProject:{findFirst},...counts} as unknown as Prisma.TransactionClient};
}
describe("project deletion retained-resource preflight",()=>{
 it("admits an empty owned project and checks every independent journal",async()=>{
  const f=fixture();expect(await assessOwnedBuildProjectDeletion(f.tx,input,{allowFlyRetirement:true})).toMatchObject({status:"safe"});
  for(const table of countTables) expect(f.counts[table].count).toHaveBeenCalledTimes(1);
  expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:input.buildProjectId,codeProject:{ownerId:input.ownerId}}}));
  expect(f.counts.buildMediaGenerationJob.count).toHaveBeenCalledWith({where:{buildProjectId:input.buildProjectId,OR:[{state:{notIn:["completed","failed"]}},{creditReservation:{is:{status:"reserved"}}}]}});
  expect(f.counts.buildMediaOptimizationAttempt.count).toHaveBeenCalledWith({where:{buildProjectId:input.buildProjectId,state:{not:"ready"}}});
 });
 for(const [table,code] of [
  ["buildManagedBinaryRevision","BUILD_DELETE_EXTERNAL_RESOURCES"], ["buildManagedBinaryUploadIntent","BUILD_DELETE_EXTERNAL_RESOURCES"],
  ["buildMediaAsset","BUILD_DELETE_EXTERNAL_RESOURCES"], ["buildArtifact","BUILD_DELETE_EXTERNAL_RESOURCES"],
  ["connectorProjectBinding","BUILD_DELETE_EXTERNAL_CONNECTIONS"], ["buildHostedPublicationOperation","BUILD_DELETE_ACTIVE_WORK"],
  ["buildMediaGenerationJob","BUILD_DELETE_ACTIVE_WORK"], ["buildMediaOptimizationAttempt","BUILD_DELETE_ACTIVE_WORK"],
  ["zoeBuildCandidateCommerceGrant","BUILD_DELETE_ACTIVE_WORK"],
 ] as const) it(`denies deletion before Fly retirement when ${table} remains`,async()=>{
  const f=fixture();f.counts[table].count.mockResolvedValue(1);
  await expect(assessOwnedBuildProjectDeletion(f.tx,input,{allowFlyRetirement:true})).rejects.toMatchObject({code});
  await expect(assessOwnedBuildProjectDeletion(f.tx,input)).rejects.toMatchObject({code});
 });
 it("does not inspect journals for a missing or foreign project or incorrect title",async()=>{
  const f=fixture();f.findFirst.mockResolvedValueOnce(null);
  expect(await assessOwnedBuildProjectDeletion(f.tx,input)).toEqual({status:"not-found"});
  expect(await assessOwnedBuildProjectDeletion(f.tx,{...input,expectedTitle:"wrong"})).toEqual({status:"title-mismatch"});
  for(const table of countTables)expect(f.counts[table].count).not.toHaveBeenCalled();
 });
 it("fails closed if any retained-resource lookup is unavailable",async()=>{
  const f=fixture();f.counts.buildMediaAsset.count.mockRejectedValue(Error("unavailable"));
  await expect(assessOwnedBuildProjectDeletion(f.tx,input,{allowFlyRetirement:true})).rejects.toThrow("unavailable");
 });
});
