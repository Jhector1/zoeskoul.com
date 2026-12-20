import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
const account="a".repeat(32),master="b".repeat(64),token="T".repeat(40),script=fileURLToPath(new URL("./zoebuild-pages-canary.mjs",import.meta.url));
const mock=`
import {readFileSync,writeFileSync} from "node:fs";
import {createHmac} from "node:crypto";
const state=process.env.MOCK_STATE,master="b".repeat(64);
globalThis.fetch=async(url,init={})=>{
 const u=new URL(url),s=JSON.parse(readFileSync(state,"utf8"));
 const method=init.method??"GET",path=u.pathname;
 const commit=()=>writeFileSync(state,JSON.stringify(s));
 const reply=(result,info)=>Response.json({success:true,errors:[],result,...(info?{result_info:info}:{})});
 const list=rows=>reply(rows,{page:1,per_page:10,count:rows.length,total_count:rows.length,total_pages:1});
 if(u.hostname==="preview-origin.zoeskoul.com")return new Response("",{status:403});
 if(u.hostname.endsWith(".pages.dev")){
  if(path==="/")return new Response("",{status:421});
  const derived=createHmac("sha256",master).update("pages-preview-edge-v1\\n"+u.hostname).digest("hex");
  const proof=createHmac("sha256",derived).update(["preview-transport-v1","preview-origin.zoeskoul.com",u.hostname,u.searchParams.get("nonce")].join("\\n")).digest("hex");
  return new Response(s.badProof?"bad":proof,{headers:{"Cache-Control":"private, no-store"}});
 }
 if(u.hostname!=="api.cloudflare.com")throw Error("unexpected");
 if(method==="GET")return path.endsWith("/deployments")?list(s.deployment?[s.deployment]:[]):list(s.project?[s.project]:[]);
 s.writes.push(method);commit();
 if(method==="POST"&&path.endsWith("/projects")){
  const b=JSON.parse(init.body);s.project={id:"11111111-1111-4111-8111-111111111111",name:b.name,subdomain:b.name+".pages.dev",domains:[b.name+".pages.dev"],production_branch:b.production_branch,source:null};commit();
  if(s.loseCreate)throw Error("lost");
  return reply(s.project);
 }
 if(method==="PATCH")return reply(s.project);
 if(method==="POST"&&path.endsWith("/deployments")){
  s.deployment={id:"22222222-2222-4222-8222-222222222222",project_id:s.project.id,project_name:s.project.name,environment:"production",deployment_trigger:{metadata:{branch:init.body.get("branch"),commit_message:init.body.get("commit_message")}},latest_stage:{name:"deploy",status:"success"}};
  s.project.canonical_deployment=s.deployment;commit();return reply(s.deployment);
 }
 throw Error("unexpected mutation");
};
`;
function fixture(t){
 const home=mkdtempSync(join(tmpdir(),"pages-canary-"));t.after(()=>rmSync(home,{recursive:true,force:true}));
 const root=join(home,".zoeskoul"),secrets=join(root,"secrets");mkdirSync(root,{mode:0o700});mkdirSync(secrets,{mode:0o700});
 writeFileSync(join(secrets,"zoebuild-cloudflare-pages-token.json"),JSON.stringify({apiToken:token}),{mode:0o600});
 writeFileSync(join(secrets,"zoebuild-cloudflare-preview.json"),JSON.stringify({secret:master}),{mode:0o600});
 const provider=join(home,"provider.json"),preload=join(home,"mock.mjs");writeFileSync(preload,mock);writeFileSync(provider,JSON.stringify({writes:[]}));
 const run=(...args)=>{
  const r=spawnSync(process.execPath,["--import",preload,script,...args,"--account-id",account],{env:{...process.env,HOME:home,MOCK_STATE:provider},encoding:"utf8"});
  assert.ok(!r.stdout.includes(token)&&!r.stderr.includes(token)&&!r.stdout.includes(master)&&!r.stderr.includes(master));return r;
 };
 const load=()=>JSON.parse(readFileSync(provider,"utf8"));
 const save=v=>writeFileSync(provider,JSON.stringify(v));
 const plan=()=>{let r=run("plan");assert.equal(r.status,0,r.stderr);return /PAGES_CANARY_PLAN_SHA256=([a-f0-9]{64})/.exec(r.stdout)[1];};
 return {run,load,save,plan};
}
test("read-only plan, reviewed exact canary, then signed proof",t=>{
 const f=fixture(t),sha=f.plan();assert.deepEqual(f.load().writes,[]);
 const r=f.run("prepare","--plan-sha",sha,"--confirm");assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/PAGES_CANARY_DEPLOYMENT_RECEIPT=PASS/);assert.deepEqual(f.load().writes,["POST","PATCH","POST"]);
 const v=f.run("verify");assert.equal(v.status,0,v.stderr);assert.match(v.stdout,/PAGES_CANARY_TRANSPORT=PASS/);assert.deepEqual(f.load().writes,["POST","PATCH","POST"]);
});
test("stale plan and missing confirmation cannot write",t=>{
 const f=fixture(t);f.plan();assert.notEqual(f.run("prepare","--plan-sha","0".repeat(64),"--confirm").status,0);assert.notEqual(f.run("prepare","--plan-sha","0".repeat(64)).status,0);assert.deepEqual(f.load().writes,[]);
});
test("lost create response reconciles pinned operation without replay",t=>{
 const f=fixture(t),sha=f.plan();f.save({...f.load(),loseCreate:true});assert.notEqual(f.run("prepare","--plan-sha",sha,"--confirm").status,0);
 assert.deepEqual(f.load().writes,["POST"]);const r=f.run("resume","--confirm");assert.equal(r.status,0,r.stderr);assert.deepEqual(f.load().writes,["POST","PATCH","POST"]);
});
test("failed transport proof never reports acceptance",t=>{
 const f=fixture(t),sha=f.plan();assert.equal(f.run("prepare","--plan-sha",sha,"--confirm").status,0);f.save({...f.load(),badProof:true});const v=f.run("verify");assert.notEqual(v.status,0);assert.match(v.stderr,/CANARY_SIGNED_TRANSPORT_NOT_READY/);
});
