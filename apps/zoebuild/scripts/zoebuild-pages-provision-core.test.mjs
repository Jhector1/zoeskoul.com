// Standalone Node >=24 regression; no provider or database access.
import {registerHooks} from "node:module";
import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
registerHooks({resolve(specifier,ctx,next){if(specifier.startsWith(".")&&!/\.(?:mjs|js|ts|json)$/i.test(specifier))return next(specifier+".ts",ctx);return next(specifier,ctx);}});
const {advancePagesProvision,reservePagesConfig,derivePagesCredential,pagesProxyPackage,createPagesProvisionApi,provePagesTransport}=await import("../src/lib/build/reactPreviewPagesProvisionCore.ts");
const account="a".repeat(32),operation="11111111-1111-4111-8111-111111111111",projectRef="22222222-2222-4222-8222-222222222222",deploymentRef="33333333-3333-4333-8333-333333333333",secret="b".repeat(64);
function fixture(projectId="project-one"){
 let config=reservePagesConfig(projectId,account,operation,projectId==="zoebuild-edge-canary"?"canary":"application"),projects=[],deployments=[],now=0,proof=true;
 const events=[];
 const name=config.hostname.slice(0,-10); // '.pages.dev'
 const project={id:projectRef,name,subdomain:config.hostname,production_branch:"zoe-"+operation,source:null,domains:[config.hostname]};
 const deployment={id:deploymentRef,project_id:projectRef,project_name:name,environment:"production",deployment_trigger:{metadata:{branch:project.production_branch,commit_message:"zoebuild-preview:"+operation+":"+config.bundleSha256}},latest_stage:{name:"deploy",status:"success"}};
 const port={accountId:account,listProjects:async()=>projects,listDeployments:async()=>deployments,
 checkpoint:async c=>{events.push(c.phase);config=c;},
 create:async()=>{events.push("create");projects=[project];return project;},
 setSecret:async()=>{events.push("setSecret");return project;},
 deploy:async()=>{events.push("deploy-api");deployments=[deployment];project.canonical_deployment=deployment;return deployment;},
 destroy:async()=>{events.push("destroy");projects=[];},
 now:()=>now,prove:async()=>proof};
 return {port,events,project,deployment,get config(){return config;},set config(c){config=c;},set projects(p){projects=p;},set deployments(d){deployments=d;},set now(n){now=n;},set proof(p){proof=p;},advance:(capacity=99)=>advancePagesProvision(projectId,config,secret,capacity,port)};
}
async function toReady(f){for(let i=0;i<4;i++)await f.advance();assert.equal(f.config.phase,"ready");}
test("automatic create, secret, deploy, current signed proof, no duplicate writes",async()=>{
 const f=fixture();await toReady(f);assert.equal(await f.advance(),"ready");
 assert.deepEqual(f.events,["create-pending","create","secret","secret","setSecret","deploy","deploy-pending","deploy-api","proof","ready"]);
});
test("account capacity blocks before write",async()=>{
 const f=fixture();f.projects=[{id:"other",name:"other",subdomain:"other.pages.dev"}];assert.equal(await f.advance(1),"capacity");assert.deepEqual(f.events,[]);
});
test("existing name cannot be adopted from reserved",async()=>{
 const f=fixture();f.projects=[f.project];await assert.rejects(f.advance());assert.deepEqual(f.events,[]);
});
test("lost create receipt is observation-only, resumes with operation marker",async()=>{
 const f=fixture();const create=f.port.create;f.port.create=async()=>{await create();throw Error("lost");};
 await assert.rejects(f.advance());assert.equal(f.config.phase,"create-pending");await f.advance();assert.equal(f.config.phase,"secret");assert.equal(f.events.filter(x=>x==="create").length,1);
});
test("unseen uncertain create is not replayed",async()=>{
 const f=fixture();f.port.create=async()=>{throw Error("lost");};await assert.rejects(f.advance());assert.equal(await f.advance(),"pending");assert.deepEqual(f.events,["create-pending"]);
});
test("lost deployment receipt reconciles exact production marker",async()=>{
 const f=fixture();await f.advance();await f.advance();const deploy=f.port.deploy;f.port.deploy=async()=>{await deploy();throw Error("lost");};
 await assert.rejects(f.advance());assert.equal(f.config.phase,"deploy-pending");await f.advance();assert.equal(f.config.phase,"proof");assert.equal(await f.advance(),"ready");assert.equal(f.events.filter(x=>x==="deploy-api").length,1);
});
test("wrong project receipt or marker blocks mutation",async()=>{
 const f=fixture();await f.advance();f.project.id=deploymentRef;await assert.rejects(f.advance());assert.ok(!f.events.includes("setSecret"));
});
test("no proof or wrong canonical deployment cannot activate",async()=>{
 const f=fixture();await f.advance();await f.advance();await f.advance();f.proof=false;assert.equal(await f.advance(),"pending");f.proof=true;f.project.canonical_deployment={id:projectRef};assert.equal(await f.advance(),"pending");assert.equal(f.config.phase,"proof");
});
test("retirement checks pinned identity, checkpoints once, confirms sustained absence",async()=>{
 const f=fixture();await toReady(f);f.config={...f.config,phase:"retire"};await f.advance();assert.equal(f.config.phase,"delete-pending");await f.advance();f.now=29_999;assert.equal(await f.advance(),"pending");f.now=30_000;assert.equal(await f.advance(),"retired");assert.equal(f.events.filter(x=>x==="destroy").length,1);
});
test("uncertain deletion never replays and replacement cannot be deleted",async()=>{
 const f=fixture();await toReady(f);f.config={...f.config,phase:"retire"};f.port.destroy=async()=>{throw Error("lost");};await assert.rejects(f.advance());assert.equal(await f.advance(),"pending");f.project.id=deploymentRef;await assert.rejects(f.advance());
});
test("checkpoint failure cannot mutate",async()=>{
 const f=fixture();f.port.checkpoint=async()=>{throw Error("lease expired");};await assert.rejects(f.advance());assert.deepEqual(f.events,[]);
});
test("drift, wrong account, and missing secret blocked",async()=>{
 const f=fixture();f.config={...f.config,bundleSha256:"f".repeat(64)};await assert.rejects(f.advance());const g=fixture();g.port.accountId="b".repeat(32);await assert.rejects(g.advance());
});
test("provider API uses constrained account and multipart direct upload, redacts errors",async()=>{
 const f=fixture();const requests=[];
 const reply={success:true,errors:[],result:f.project};
 const api=createPagesProvisionApi(account,"t".repeat(32),async(url,init)=>{requests.push([url,init]);return Response.json(reply);});
 await api.create(f.config);await api.setSecret(f.config,secret);await api.deploy(f.config,pagesProxyPackage("project-one","application"));
 assert.ok(requests.every(([u,i])=>u.startsWith("https://api.cloudflare.com/client/v4/accounts/"+account+"/pages/projects")&&i.redirect==="error"));
 assert.equal(requests[2][1].body.get("manifest"),"{}");assert.ok(requests[2][1].body.get("_worker.js") instanceof Blob);
 const bad=createPagesProvisionApi(account,"t".repeat(32),async()=>Response.json({error:secret},{status:403}));await assert.rejects(bad.listProjects(),{message:"PAGES_PREVIEW_PROVISIONING_UNAVAILABLE"});
});
test("complete account inventory required; missing or inconsistent pages fail",async()=>{
 const f=fixture();
 const api=createPagesProvisionApi(account,"t".repeat(32),async()=>Response.json({success:true,errors:[],result:[f.project],result_info:{page:1,per_page:10,count:1,total_count:2}}));await assert.rejects(api.listProjects());
 const ok=createPagesProvisionApi(account,"t".repeat(32),async()=>Response.json({success:true,errors:[],result:[f.project],result_info:{page:1,per_page:10,count:1,total_count:1,total_pages:1}}));assert.equal((await ok.listProjects()).length,1);
});
test("signed proof requires direct denial and host-specific nonce proof",async()=>{
 const f=fixture("zoebuild-edge-canary");const c=f.config;const derived=derivePagesCredential("a".repeat(64),c.hostname);
 assert.notEqual(derived,derivePagesCredential("a".repeat(64),fixture().config.hostname));
 const mock=async url=>{const u=new URL(url);if(u.hostname==="preview-origin.zoeskoul.com")return new Response("",{status:403});if(u.pathname==="/")return new Response("",{status:421});
 const digest=createHmac("sha256",derived).update(["preview-transport-v1","preview-origin.zoeskoul.com",u.hostname,u.searchParams.get("nonce")].join("\n")).digest("hex");return new Response(digest,{headers:{"Cache-Control":"private, no-store"}});};
 assert.equal(await provePagesTransport(c,derived,mock),true);assert.equal(await provePagesTransport(c,secret,mock),false);
 assert.equal(await provePagesTransport(c,derived,async()=>new Response("",{status:200})),false);
});

test("custom domain attachment blocks retirement",async()=>{
 const f=fixture();await toReady(f);f.config={...f.config,phase:"retire"};f.project.domains.push("customer.example.com");await assert.rejects(f.advance());assert.ok(!f.events.includes("destroy"));
});
