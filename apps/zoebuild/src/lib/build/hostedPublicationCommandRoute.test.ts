import assert from "node:assert/strict";
import {beforeEach,afterEach,test,vi} from "vitest";
const h=vi.hoisted(()=>({access:vi.fn(),sameOrigin:vi.fn(),feature:vi.fn(),rate:vi.fn(),enqueue:vi.fn(),owned:vi.fn(),query:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("next/server",()=>({NextResponse:{json:(body:unknown,init:ResponseInit)=>Response.json(body,init)}}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildProject:{findFirst:h.owned},$queryRaw:h.query}}));
vi.mock("@zoeskoul/platform-server/http",()=>({enforceSameOriginPost:h.sameOrigin}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:h.rate}));
vi.mock("./currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:h.access}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:h.feature}));
vi.mock("./hostedPublicationCommand",()=>({enqueueHostedPublication:h.enqueue}));
import {handleHostedPublicationCommand} from "./hostedPublicationCommandRoute";
const projectId="project-fixture",ownerId="owner-fixture";
const env={NODE_ENV:"production",ZOEHOSTING_MODE:"embedded",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",APP_ORIGIN:"https://build.example.com",ZOEBUILD_EDITOR_ORIGIN:"https://build.example.com"};
const original={...process.env};
const req=(origin="https://build.example.com",body?:string,internal=false)=>new Request((internal?"http://127.0.0.1:3000":origin)+"/publish",{method:"POST",headers:{host:new URL(origin).host,"x-forwarded-host":new URL(origin).host,"x-forwarded-proto":"https",origin},...(body!==undefined?{body}:{})});
const command={id:"command-fixture",status:"queued",sourceVersion:1,errorCode:null};
beforeEach(()=>{Object.assign(process.env,env);for(const m of Object.values(h))m.mockReset();h.access.mockResolvedValue({userId:ownerId,entitlements:["build_ai_edit"]});h.sameOrigin.mockReturnValue(true);h.feature.mockResolvedValue(null);h.rate.mockResolvedValue({ok:true});h.enqueue.mockResolvedValue(command);h.query.mockResolvedValue([{ok:true}]);h.owned.mockImplementation(async({where})=>where.id===projectId&&where.codeProject.ownerId===ownerId?{id:projectId}:null);});
afterEach(()=>{for(const k of Object.keys(env))if(original[k]===undefined)delete process.env[k];else process.env[k]=original[k];});
test("authenticated empty command returns 202 and never a public URL",async()=>{const response=await handleHostedPublicationCommand(req(),projectId);assert.equal(response.status,202);assert.deepEqual(await response.json(),{ok:true,state:"queued",command,browserAccess:false});assert.deepEqual(h.enqueue.mock.calls[0][1],{projectId,ownerId});assert.equal(h.access.mock.calls[0][1].requireAuthority,true);});
test("disabled production, wrong origin/project, body or CSRF cannot enqueue",async()=>{assert.equal((await handleHostedPublicationCommand(req("https://evil.example.com"),projectId)).status,403);assert.equal((await handleHostedPublicationCommand(req(),"other-project")).status,403);assert.equal((await handleHostedPublicationCommand(req(undefined,"{}"),projectId)).status,403);h.sameOrigin.mockReturnValue(false);assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,403);h.sameOrigin.mockReturnValue(true);process.env.ZOEBUILD_HOSTED_FENCED_PRODUCTION="0";const unavailable=await handleHostedPublicationCommand(req(),projectId);assert.equal(unavailable.status,503);assert.deepEqual(await unavailable.json(),{ok:false,code:"BUILD_HOSTING_UNAVAILABLE"});assert.equal(h.enqueue.mock.calls.length,0);});
test("missing authority, wrong owner or canonical paid-policy denial cannot enqueue",async()=>{
 h.access.mockResolvedValue({userId:null,entitlements:[]});assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,401);
 h.access.mockResolvedValue({userId:"other-owner",entitlements:["build_ai_edit"]});assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,403);
 h.access.mockResolvedValue({userId:ownerId,entitlements:[]});h.feature.mockResolvedValue({code:"BUILDER_V1_FEATURE_NOT_INCLUDED",status:403});
 const denied=await handleHostedPublicationCommand(req(),projectId);assert.equal(denied.status,403);assert.deepEqual(await denied.json(),{ok:false,code:"BUILDER_V1_FEATURE_NOT_INCLUDED"});
 h.feature.mockResolvedValue({code:"BUILDER_V1_ACCESS_UNAVAILABLE",status:503});assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,503);assert.equal(h.enqueue.mock.calls.length,0);
});
test("an eligible paid plan can publish without a legacy build_publish grant",async()=>{
 h.access.mockResolvedValue({userId:ownerId,entitlements:["build_ai_generate","build_ai_edit"]});
 assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,202);assert.deepEqual(h.feature.mock.calls[0],[ownerId,"publish"]);assert.equal(h.enqueue.mock.calls.length,1);
});
test("a second customer can enqueue only their own project",async()=>{
 h.access.mockResolvedValue({userId:"owner-two",entitlements:["build_ai_edit"]});
 h.owned.mockImplementation(async({where})=>where.id==="project-two"&&where.codeProject.ownerId==="owner-two"?{id:"project-two"}:null);
 assert.equal((await handleHostedPublicationCommand(req(),"project-two")).status,202);
 assert.deepEqual(h.enqueue.mock.calls[0][1],{projectId:"project-two",ownerId:"owner-two"});
 assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,403);
 assert.equal(h.enqueue.mock.calls.length,1);
});
test("rate limit and service errors do not claim publication",async()=>{h.rate.mockResolvedValue({ok:false});assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,429);assert.equal(h.enqueue.mock.calls.length,0);h.rate.mockResolvedValue({ok:true});h.enqueue.mockRejectedValue(Error("internal secret"));const r=await handleHostedPublicationCommand(req(),projectId);assert.equal(r.status,503);assert.deepEqual(await r.json(),{ok:false,code:"BUILD_HOSTED_PUBLICATION_COMMAND_UNAVAILABLE"});});

test("queues publication through canonical ingress even with an internal listener URL",async()=>{
 const r=await handleHostedPublicationCommand(req(undefined,undefined,true),projectId);
 assert.equal(r.status,202);assert.equal(h.enqueue.mock.calls.length,1);
 h.sameOrigin.mockReturnValue(false);
 assert.equal((await handleHostedPublicationCommand(req(undefined,undefined,true),projectId)).status,403);
 assert.equal(h.enqueue.mock.calls.length,1);
});

test("accepts an adapter-wrapped empty POST but not any nonempty body",async()=>{
 assert.equal((await handleHostedPublicationCommand(req(undefined,""),projectId)).status,202);
 assert.equal((await handleHostedPublicationCommand(req(undefined,"x"),projectId)).status,403);
 assert.equal(h.enqueue.mock.calls.length,1);
});

test("reports only recognized preparation failures and keeps internal details private",async()=>{
 h.enqueue.mockRejectedValue(Object.assign(Error("private source path"),{code:"BUILD_PREPARATION_INVALID"}));
 const r=await handleHostedPublicationCommand(req(),projectId);
 assert.equal(r.status,422);assert.deepEqual(await r.json(),{ok:false,code:"BUILD_PREPARATION_INVALID"});
 h.enqueue.mockRejectedValue(Object.assign(Error("private error"),{code:"UNTRUSTED_ERROR"}));
 const unknown=await handleHostedPublicationCommand(req(),projectId);
 assert.equal(unknown.status,503);assert.deepEqual(await unknown.json(),{ok:false,code:"BUILD_HOSTED_PUBLICATION_COMMAND_UNAVAILABLE"});
});


test("support can publish an eligible customer's application without substituting the admin as owner",async()=>{
 h.access.mockResolvedValue({userId:ownerId,entitlements:["build_ai_edit"],supportActor:{userId:"admin",targetId:ownerId,reason:"authorized support",sessionHash:"ab".repeat(32)}});
 assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,202);
 assert.deepEqual(h.enqueue.mock.calls[0][1],{projectId,ownerId});
 assert.deepEqual(h.enqueue.mock.calls[0][2].supportActor,{userId:"admin",targetId:ownerId,reason:"authorized support",sessionHash:"ab".repeat(32)});
 assert.deepEqual(h.feature.mock.calls[0],[ownerId,"publish"]);
 assert.equal((await handleHostedPublicationCommand(req(),"foreign-project")).status,403);
 assert.equal(h.enqueue.mock.calls.length,1);
});

test("closed or uncertain authority cannot enqueue embedded work",async()=>{
 h.query.mockResolvedValueOnce([{ok:false}]);
 assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,503);
 h.query.mockRejectedValueOnce(Error("unknown admission"));
 assert.equal((await handleHostedPublicationCommand(req(),projectId)).status,503);
 assert.equal(h.enqueue.mock.calls.length,0);
});
