import assert from "node:assert/strict";
import {test} from "vitest";
import {productionHostedConfig,productionHostedSelection,productionHostedScope,productionHostedRequest,productionHostedUiAllowed,productionControlArgs} from "./hostedProductionPolicy";
const env={NODE_ENV:"production",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",APP_ORIGIN:"https://build.example.com",ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com"};
const ingress={host:"build.example.com","x-forwarded-host":"build.example.com","x-forwarded-proto":"https"};
const request=(headers:Record<string,string>=ingress,url="http://127.0.0.1:3000/publish/manage")=>new Request(url,{headers});
test("requires the global production infrastructure gates",()=>{assert.equal(productionHostedConfig(env)?.domain,"example.site");for(const e of [{NODE_ENV:"development"},{ZOEBUILD_HOSTED_FENCED_PRODUCTION:"0"},{ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"0"}])assert.equal(productionHostedConfig({...env,...e}),null);});
test("denies same control domain, malformed origins and host injection",()=>{for(const v of ["https://example.com","http://example.site","https://example.site:443","https://a.example.site","https://example.site/","https://example.site@evil.com","https://example.site\n"])assert.equal(productionHostedConfig({...env,ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:v}),null);});
test("supports separate authenticated scopes without inferring ownership from configuration",()=>{for(const [project,owner] of [["project-one","owner-one"],["project-two","owner-two"]]){assert.equal(productionHostedSelection(project!,env)?.projectId,project);assert.equal(productionHostedScope(project!,owner,env)?.ownerId,owner);assert.equal(productionHostedUiAllowed(project!,owner,"tanstack-start-v1",env),true);assert.equal(productionHostedRequest(request(),project!,env)?.projectId,project);assert.equal(productionHostedRequest(request({...ingress,host:"evil.site"}),project!,env),null);assert.equal(productionHostedUiAllowed(project!,owner,"react-vite-v1",env),false);}assert.equal(productionHostedScope("project-one",null,env),null);assert.equal(productionHostedSelection("-invalid",env),null);assert.equal(productionHostedUiAllowed("project-one","owner-one",undefined,env),false);assert.ok(!Object.hasOwn(productionHostedSelection("project-one",env)!,"ownerId"));});
test("pins SSH destination and key paths and rejects arbitrary commands",()=>{const a=productionControlArgs("project-123","fenced-apply");assert.equal(a.at(-2),"zoebuild-publish@85.239.233.177");assert.equal(a.at(-1),"fenced-apply project-123");assert.ok(a.includes("StrictHostKeyChecking=yes"));assert.equal(productionControlArgs("project-123","admit-runtime").at(-1),"admit-runtime project-123");assert.equal(productionControlArgs("project-123","prepare-runtime").at(-1),"prepare-runtime project-123");assert.throws(()=>productionControlArgs("bad;command","fenced-ack"));assert.throws(()=>productionControlArgs("project-123","fenced-init" as never));});

test("accepts the canonical HTTPS editor ingress when Next reconstructs an internal URL",()=>{
 assert.equal(productionHostedRequest(request(),"project-one",env)?.controlOrigin,env.APP_ORIGIN);
 assert.equal(productionHostedRequest(request(ingress,"https://build.example.com/publish/manage"),"project-one",env)?.controlOrigin,env.APP_ORIGIN);
 assert.ok(productionHostedRequest(request({host:ingress.host,"x-forwarded-proto":"https"}),"project-one",env));
});
test("denies missing, foreign or ambiguous ingress headers and mismatched server configuration",()=>{
 for(const headers of [{},{host:ingress.host},{...ingress,host:"evil.example"},{...ingress,"x-forwarded-host":"evil.example"},{...ingress,"x-forwarded-host":"build.example.com,evil.example"},{...ingress,"x-forwarded-proto":"http"},{...ingress,"x-forwarded-proto":"https,http"},{...ingress,host:"build.example.com:443"}])assert.equal(productionHostedRequest(request(headers as Record<string,string>),"project-one",env),null);
 for(const changed of [{APP_ORIGIN:undefined},{APP_ORIGIN:"https://evil.example"},{ZOEBUILD_EDITOR_ORIGIN:undefined},{ZOEBUILD_EDITOR_ORIGIN:"https://other.example.com"}])assert.equal(productionHostedRequest(request(),"project-one",{...env,...changed}),null);
 assert.equal(productionHostedRequest(request({},"https://build.example.com/publish/manage"),"project-one",env),null);
});

test("renewal process uses only the separately enrolled renewal credential",()=>{
 const previous=process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS;
 try{process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS="1";
  for(const op of ["renew-runtime-grant","renew-route-grant"] as const)assert.ok(productionControlArgs("project-123",op).includes("/run/secrets/zoebuild_hosting_renewal_key"));
  assert.ok(productionControlArgs("renewal-service","renewal-owner-status").includes("/run/secrets/zoebuild_hosting_renewal_key"));
  assert.throws(()=>productionControlArgs("project-123","renewal-owner-status"));
  for(const op of ["admit-runtime","fenced-ack","fenced-apply","prepare-runtime","commit-runtime"] as const)assert.throws(()=>productionControlArgs("project-123",op));
 }finally{if(previous===undefined)delete process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS;else process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS=previous;}
});
