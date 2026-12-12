import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {beginSyntheticBrowserDebug,createSyntheticDebugCommandJournal,observeClosedSyntheticBrowserDebug,readSyntheticDebugAdmission,syntheticBrowserDebugAttemptId} from "./standaloneSyntheticBrowserDebug";
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:vi.fn(),verifyStandaloneDatabaseAdmission:vi.fn()}));
vi.mock("./standaloneActiveRuntimePlan",()=>({readActiveStandaloneRuntimePlan:async(client:{activePlan:(scope:unknown)=>unknown},scope:unknown)=>client.activePlan(scope)}));
const parent="8e113822-8d72-4d62-a3af-000000000000",attemptId=syntheticBrowserDebugAttemptId(parent),executionId="1e113822-8d72-4d62-a3af-000000000000";
const marker={parentAttemptId:parent,executionId,checkpointSha256:"b".repeat(64),operationId:`zb:edit:project-1:${parent}`};
const scope={ownerId:"owner-1",projectId:"project-1",sourceVersion:3,attemptId,snapshotSha256:"a".repeat(64)};
const browserSha256=createHash("sha256").update("test-plan").digest("hex");
function fixture(){
 type Row=Record<string,unknown>;
 const runtimeMeta={kind:"zoebuild-verification-runtime-v1",ownerId:scope.ownerId,resourceId:"synthetic-resource",snapshotSha256:scope.snapshotSha256,executionId,checkpointSha256:marker.checkpointSha256,operationId:marker.operationId,browserSha256};
 const base={buildProjectId:scope.projectId,sourceVersion:3,operation:"test",provider:"zoebuild-verification-runtime-v1"};
 const rows=new Map<string,Row>([[`runtime:${parent}`,{...base,id:`runtime:${parent}`,status:"failed",meta:{...runtimeMeta,rejection:{artifactSha256:"d".repeat(64),browserSha256,failedStep:1}}}]]);
 const matches=(row:Row,where:Row)=>Object.entries(where).every(([k,v])=>k==="meta"?JSON.stringify(row[k])===JSON.stringify((v as {equals:unknown}).equals):row[k]===v);
 const resource={id:"synthetic-resource",config:{environment:"verification",ownerId:scope.ownerId,snapshotSha256:scope.snapshotSha256,sourceVersion:3,expiresAtMs:Date.now()+60000,syntheticBrowserDebug:marker}};
 const client={activePlan:async(s:typeof scope)=>s.attemptId===parent&&s.ownerId===scope.ownerId?{...marker,plan:{browserSha256,browserSteps:3}}:null,buildRun:{findFirst:async({where}:{where:Row})=>structuredClone([...rows.values()].find(row=>matches(row,where))??null),create:async({data}:{data:Row})=>{if(rows.has(String(data.id)))throw Error("duplicate");rows.set(String(data.id),structuredClone(data));return data},updateMany:async({where,data}:{where:Row;data:Row})=>{let count=0;for(const [k,v]of rows)if(matches(v,where)){rows.set(k,{...v,...structuredClone(data)});count++;}return {count}}},buildResource:{findMany:async()=>[resource]}};
 return {client:client as unknown as PrismaClient,rows,resource,runtime:()=>rows.set(`runtime:${attemptId}`,{...base,id:`runtime:${attemptId}`,status:"running",meta:runtimeMeta})};
}
describe("synthetic browser child journal",()=>{
 it("records selection before release and reconciles only confirmed close",async()=>{
  const f=fixture();expect(attemptId).not.toBe(parent);expect(await readSyntheticDebugAdmission(f.client,scope,marker)).toBeNull();
  await beginSyntheticBrowserDebug(f.client,scope,marker);await expect(beginSyntheticBrowserDebug(f.client,scope,marker)).rejects.toThrow();
  expect(await readSyntheticDebugAdmission(f.client,{...scope,ownerId:"foreign"},marker)).toBeNull();f.runtime();
  const j=createSyntheticDebugCommandJournal(f.client,scope,marker),identity={attemptId,snapshotSha256:scope.snapshotSha256,executionId};
  await j.assertSyntheticAdmission(identity);const claim=await j.claim({identity,sequence:0,requestSha256:"c".repeat(64)});
  await expect(j.claim({identity,sequence:0,requestSha256:"c".repeat(64)})).rejects.toThrow();
  await j.recordSelection({identity,claim,command:{op:"close"}});
  await expect(observeClosedSyntheticBrowserDebug(f.client,scope,marker)).rejects.toThrow();
  Object.assign(f.rows.get(`runtime:${attemptId}`)!,{status:"canceled",completedAt:new Date()});
  expect(await observeClosedSyntheticBrowserDebug(f.client,scope,marker)).toBe(true);
  expect(f.rows.get(`debug:${attemptId}`)?.status).toBe("succeeded");
  expect(f.rows.get(`runtime:${attemptId}`)?.status).toBe("canceled");
  expect(await observeClosedSyntheticBrowserDebug(f.client,scope,{...marker,executionId:"2e113822-8d72-4d62-a3af-000000000000"})).toBe(true);
  await expect(observeClosedSyntheticBrowserDebug(f.client,scope,{...marker,checkpointSha256:"e".repeat(64)})).rejects.toThrow();
 });
 it("denies copied data and a missing exact runtime claim",async()=>{
  const f=fixture();await beginSyntheticBrowserDebug(f.client,scope,marker);
  const j=createSyntheticDebugCommandJournal(f.client,scope,marker),identity={attemptId,snapshotSha256:scope.snapshotSha256,executionId};
  await expect(j.assertSyntheticAdmission(identity)).rejects.toThrow();f.runtime();
  Object.assign(f.resource.config,{existingDataVerification:{baseline:[]}});await expect(j.assertSyntheticAdmission(identity)).rejects.toThrow();
 });
});
