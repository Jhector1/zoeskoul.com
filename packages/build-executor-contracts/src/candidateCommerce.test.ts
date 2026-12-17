import {describe,expect,it} from "vitest";
import {candidateCommerceImageUrl,parseCandidateCommerceFrame,parseCandidateCommerceScope,parseCandidateCommerceReply,hasCandidateCommerceTransport,requiresCandidateCommerceVerification} from "./candidateCommerce";
const url="https://cdn.shopify.com/s/files/1/a.jpg?v=2";
const scope={actorKey:"u:"+"a".repeat(64),projectId:"project-a",sourceVersion:2,verificationId:"00000000-0000-4000-8000-000000000000",snapshotSha256:"b".repeat(64)};
const bodyBase64=Buffer.from(JSON.stringify({method:"products.list",input:{}})).toString("base64");
describe("closed candidate commerce protocol",()=>{
 it("accepts exact bounded request frames",()=>{
  expect(parseCandidateCommerceFrame({kind:"commerce-read",bodyBase64})).toEqual({kind:"commerce-read",bodyBase64});
  expect(parseCandidateCommerceFrame({kind:"commerce-image",url})).toEqual({kind:"commerce-image",url});
  for(const frame of [{kind:"commerce-read",bodyBase64,actorKey:scope.actorKey},{kind:"commerce-read",bodyBase64:"xx"},{kind:"commerce-read",bodyBase64:Buffer.alloc(16385).toString("base64")},{kind:"commerce-image",url:"https://127.0.0.1/s/files/a.jpg"},{kind:"commerce-image",url:"https://cdn.shopify.com.evil.invalid/s/files/a.jpg"},{kind:"commerce-image",url:"https://cdn.shopify.com/s/files/a.jpg#x"}])expect(()=>parseCandidateCommerceFrame(frame)).toThrow();
 });
 it("requires exact scope and does not let a frame choose provider identity",()=>{
  expect(parseCandidateCommerceScope(scope)).toEqual(scope);
  expect(parseCandidateCommerceScope({...scope,sourceVersion:0})).toEqual({...scope,sourceVersion:0});
  expect(parseCandidateCommerceScope({...scope,sourceVersion:-1})).toBeNull();expect(parseCandidateCommerceScope({...scope,provider:"shopify"})).toBeNull();
  expect(hasCandidateCommerceTransport([{path:"src/lib/commerce.ts",content:"/.well-known/zoebuild/commerce"}])).toBe(true);
  expect(hasCandidateCommerceTransport([{path:"README.md",content:"/.well-known/zoebuild/commerce"}])).toBe(false);
 });
 it("accepts only successful closed response shapes and raster media",()=>{
  const read={kind:"commerce-read",bodyBase64} as const;
  const reply={status:200,contentType:"application/json",bodyBase64:Buffer.from('{"ok":true,"result":[]}').toString("base64")};
  expect(parseCandidateCommerceReply(reply,read)).toEqual(reply);
  for(const invalid of [{...reply,status:403},{...reply,contentType:"text/html"},{...reply,bodyBase64:Buffer.from('{"ok":false,"code":"DENIED"}').toString("base64")},{...reply,cookie:"private"}])expect(()=>parseCandidateCommerceReply(invalid,read)).toThrow();
  expect(candidateCommerceImageUrl(url)).toBe(url);
  expect(()=>parseCandidateCommerceReply({...reply,contentType:"image/svg+xml"},{kind:"commerce-image",url})).toThrow();
 });
});


it("combines trusted commerce requirement with transport detection without granting access",()=>{
 expect(requiresCandidateCommerceVerification([],true)).toBe(true);
 expect(requiresCandidateCommerceVerification([],false)).toBe(false);
 expect(requiresCandidateCommerceVerification([{path:"src/lib/commerce.ts",content:"/.well-known/zoebuild/commerce"}],false)).toBe(true);
});
