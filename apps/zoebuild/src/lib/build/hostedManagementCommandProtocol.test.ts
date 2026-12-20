import {describe,it,expect} from "vitest";
import {decodeHostedManagementMetadata,hostedManagementInput,hostedManagementMetadata} from "./hostedManagementCommandProtocol";
const scope={ownerId:"owner-fixture",projectId:"project-fixture"};
const base={...scope,operationId:"operation-fixture",expectedGeneration:9007199254740993n};
const target={deploymentId:"deployment-fixture",sourceVersion:4,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64)};
describe("durable hosted management command protocol",()=>{
 it("retains an exact generation, scope and rollback target",()=>{
  const input={...base,action:"rollback" as const,target};
  const meta=hostedManagementMetadata("restore",input);
  expect(hostedManagementInput(decodeHostedManagementMetadata(JSON.parse(JSON.stringify(meta)),scope))).toEqual(input);
 });
 it("allows unpublish without a target, but does not allow publish dispatch",()=>{
  expect(hostedManagementMetadata("unpublish",{...base,action:"unpublish",target:null}).target).toBeNull();
  expect(()=>hostedManagementMetadata("restore",{...base,action:"publish",target})).toThrow();
  expect(()=>hostedManagementMetadata("retry",{...base,action:"unpublish",target:null})).toThrow();
 });
 it("rejects wrong owners, projects, malformed targets and generation overflow",()=>{
  const meta=hostedManagementMetadata("restore",{...base,action:"rollback",target});
  for(const bad of [{...meta,ownerId:"other-owner"},{...meta,projectId:"other-project"},{...meta,target:{...target,objectSha256:"bad"}},{...meta,expectedGeneration:"9223372036854775807"},{...meta,expectedGeneration:1},{...meta,extra:true}]){
   expect(()=>decodeHostedManagementMetadata(bad,scope)).toThrow();
  }
 });
});
