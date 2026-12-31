import {describe,it,expect} from "vitest";
import {validGeneration} from "./identity";
import {decodeHostedManagementMetadata,HOSTED_MANAGEMENT_PROVIDER} from "./hostedManagementCommandProtocol";
describe("hosting command identity",()=>{
 it("reserves space for the next signed bigint generation",()=>{
  for(const v of ["0","1","9223372036854775806"])expect(validGeneration(v)).toBe(true);
  for(const v of ["-1","01",1,"9223372036854775807"])expect(validGeneration(v)).toBe(false);
 });
 it("binds management to the authenticated scope and an exact shape",()=>{
  const scope={ownerId:"owner",projectId:"project"};
  const m={...scope,kind:HOSTED_MANAGEMENT_PROVIDER,operationId:"operation",expectedGeneration:"3",request:"recover",action:"unpublish",target:null};
  expect(decodeHostedManagementMetadata(m,scope)).toEqual(m);
  for(const fields of [{ownerId:"other"},{projectId:"other"},{target:{}},{secret:"rejected"},{expectedGeneration:"03"}])
   expect(()=>decodeHostedManagementMetadata({...m,...fields},scope)).toThrow();
 });
});
