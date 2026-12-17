import {describe,it,expect,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {publishedVersionForOrdinal,readHostedPublishedVersions} from "./hostedPublishedVersions";
const scope={projectId:"project-one",ownerId:"owner-one"};
const a={deploymentId:"deployment-a",sourceVersion:2,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64)};
const b={...a,deploymentId:"deployment-b",sourceVersion:9};
function fixture(){
 const rows=[{targetDeploymentId:a.deploymentId,targetSourceVersion:a.sourceVersion,expectedGeneration:0n},{targetDeploymentId:b.deploymentId,targetSourceVersion:b.sourceVersion,expectedGeneration:1n}];
 const model={count:vi.fn(async({where}:any)=>rows.filter(r=>where.expectedGeneration.lt!==undefined?r.expectedGeneration<where.expectedGeneration.lt:r.expectedGeneration<=where.expectedGeneration.lte).length),findFirst:vi.fn(async({where}:any)=>rows.find(r=>r.targetDeploymentId===where.targetDeploymentId&&r.targetSourceVersion===where.targetSourceVersion)??null)};
 return {model,client:{buildHostedPublicationOperation:model} as any};
}
describe("public release numbering",()=>{
 it("uses completed publish ordinals, not source versions or rollback generations",async()=>{const {client,model}=fixture();const result=await readHostedPublishedVersions(client,scope,5n,[a,b]);expect([...result.versions]).toEqual([[a.deploymentId,"1.0"],[b.deploymentId,"1.1"]]);expect(result.nextPublishedVersion).toBe("1.2");for(const [input] of [...model.count.mock.calls,...model.findFirst.mock.calls])expect(input.where).toMatchObject({buildProjectId:scope.projectId,requestedByOwnerId:scope.ownerId,action:"publish",completedAt:{not:null},activationToken:{not:null},supersededBy:null});});
 it("preserves old ordinals after retained artifacts age out",async()=>{const {client}=fixture();const result=await readHostedPublishedVersions(client,scope,8n,[b]);expect(result.versions.get(b.deploymentId)).toBe("1.1");expect(result.nextPublishedVersion).toBe("1.2");});
 it("refuses a target with no exact publication evidence",async()=>{const {client}=fixture();await expect(readHostedPublishedVersions(client,scope,5n,[{...b,sourceVersion:999}])).rejects.toThrow("EVIDENCE_MISSING");});
 it("keeps minor numbers as strings and refuses invalid ordinals",()=>{expect(publishedVersionForOrdinal(11)).toBe("1.10");expect(()=>publishedVersionForOrdinal(0)).toThrow();});
});
