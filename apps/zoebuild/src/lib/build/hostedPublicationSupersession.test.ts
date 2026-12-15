import assert from "node:assert/strict";
import {test,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
vi.mock("server-only",()=>({}));
const evidence=vi.hoisted(()=>vi.fn());
vi.mock("./hostedRetainedReleaseAdmission",()=>({readHostedDatabasePreparationEvidence:evidence}));
import {readSupersessionPredecessor} from "./hostedPublicationSupersession";
const s={ownerId:"owner-fixture",projectId:"project-fixture"},id="operation-one",next="operation-two";
const previous={id,buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:"publish",expectedGeneration:0n,completedAt:null,activationToken:null,supersededBy:null,targetSourceVersion:1,targetDeploymentId:"release-one",targetArtifactHash:"a".repeat(64),targetObjectSha256:"b".repeat(64)};
function fixture(p:Record<string,unknown>=previous,opts:{chain?:boolean;runtime?:boolean;resume?:Record<string,unknown>|null}={}){
 const resume=opts.resume===undefined?{id:`hosted-resume:${id}`,buildProjectId:s.projectId,sourceVersion:1,provider:"zoebuild-hosted-publication-resume-v1",operation:"deploy",status:"failed",completedAt:new Date(),errorCode:"HOSTED_RESUME_REVIEW_REQUIRED",meta:{ownerId:s.ownerId,operationId:id,objectSha256:previous.targetObjectSha256}}:opts.resume;
 const matches=(row:Record<string,unknown>,where:Record<string,unknown>)=>Object.entries(where).every(([k,v])=>v&&typeof v==="object"&&"not" in v?row[k]!==v.not:row[k]===v);
 return {buildHostedPublicationOperation:{findFirst:async({where}:any)=>where.id?matches(p,where)?p:null:opts.chain?{id:"older-operation"}:null},buildRun:{findFirst:async({where}:any)=>resume&&matches(resume,where)?resume:null,findUnique:async()=>opts.runtime?{id:`hosted-runtime:${id}`}:null}} as unknown as PrismaClient;
}
test("only an exact failed unstarted predecessor with verified preparation can be superseded",async()=>{
 evidence.mockResolvedValue({kind:"static",snapshotSha256:"c".repeat(64)});
 assert.equal((await readSupersessionPredecessor(fixture(),s,id,2))?.previous.id,id);
 assert.equal(await readSupersessionPredecessor(fixture(),s,id,1),null);
 for(const client of [fixture({...previous,requestedByOwnerId:"other-owner"}),fixture({...previous,completedAt:new Date()}),fixture({...previous,expectedGeneration:1n}),fixture(previous,{runtime:true}),fixture(previous,{chain:true}),fixture(previous,{resume:null}),fixture({...previous,supersededBy:next})])assert.equal(await readSupersessionPredecessor(client,s,id,2),null);
 assert.equal((await readSupersessionPredecessor(fixture({...previous,supersededBy:next}),s,id,2,next))?.previous.id,id);
 evidence.mockResolvedValue(null);assert.equal(await readSupersessionPredecessor(fixture(),s,id,2),null);
});
