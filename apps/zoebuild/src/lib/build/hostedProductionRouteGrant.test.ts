import assert from "node:assert/strict";
import {test,vi} from "vitest";
vi.mock("server-only",()=>({}));
const h=vi.hoisted(()=>({feature:vi.fn(),scope:vi.fn()}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:h.feature,readV1CapabilityScope:h.scope}));
import {projectHostedProductionRouteGrants,validateHostedRouteGrant} from "./hostedProductionRouteGrant";
import {parseBuilderCapabilityConfiguration,BUILDER_CAPABILITY_KEYS,BUILDER_CAPABILITY_PLANS,withBuilderBrandingDefaults} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {hostedRouteCoverage} from "./hostedRenewalCoverage";
const env={ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"1",NODE_ENV:"production",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"987654",UPSTASH_REDIS_REST_URL:"https://fixture.example.com",UPSTASH_REDIS_REST_TOKEN:"fixture"};
const row={projectId:"project-route",ownerId:"owner-route",hostname:"alpha.sites.zoebuild.test",operationId:"operation-route",deploymentId:"deployment-route",fence:"1",sourceVersion:1,artifactHash:"a".repeat(64),objectSha256:"b".repeat(64),snapshotSha256:"c".repeat(64),activatedAt:"2026-12-11T00:00:00.000000+00:00",databaseRequired:false,customHostnames:["www.customer.example"]};
test("committed grant contains exact projected identity, no secret or extra fields",()=>{
 const now=Date.now();const g=validateHostedRouteGrant({...row,...{password:"secret"}},now,now,env);
 assert.equal(g.expiresAtMs,now+10000);assert.equal(Object.keys(g).length,15);assert.ok(!("password" in g));
 for(const bad of [{...row,fence:"0"},{...row,hostname:"evil.com"},{...row,activatedAt:""},{...row,sourceVersion:0},{...row,customHostnames:["api.zoebuild.site"]},{...row,customHostnames:["a.example","b.example"]}])assert.throws(()=>validateHostedRouteGrant(bad,now,now,env));
 assert.throws(()=>validateHostedRouteGrant(row,now,now+8000,env));
});
test("projection rejects disabled policy, duplicate rows and denied entitlements",async()=>{
 let rows:unknown[]=[row],calls=0,sql="";h.feature.mockReset();h.feature.mockResolvedValue(null);
 const client={$queryRaw:async(strings:TemplateStringsArray,...values:unknown[])=>{sql=strings.join("?")+values.map(v=>v&&typeof v==="object"&&"sql" in v?String(v.sql):"").join(" ");calls++;return rows;}} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 assert.deepEqual(await projectHostedProductionRouteGrants(client,{}),[]);assert.equal(calls,0);
 assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.projectId,row.projectId);assert.ok(sql.includes("BuildCustomDomain"));assert.ok(sql.includes("pending.action='unpublish'"));assert.ok(!sql.includes("pending.action<>'publish'"));
 assert.ok(sql.includes("primaryCustomHostname")&&sql.includes("20261215150000_zoebuild_custom_domain_pairs"));
 const without=await projectHostedProductionRouteGrants(client,{...env,ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"0"});
 assert.deepEqual(without[0]?.customHostnames,[]);assert.ok(!sql.includes('p."primaryCustomHostname"')&&!sql.includes('p."redirectCustomDomains"')&&!sql.includes('"BuildCustomDomain"')&&!sql.includes("20261215150000_zoebuild_custom_domain_pairs"));
 rows=[row,row];await assert.rejects(projectHostedProductionRouteGrants(client,env));
 rows=[row];h.feature.mockResolvedValue({code:"denied"});assert.deepEqual(await projectHostedProductionRouteGrants(client,env),[]);
});
test("database-backed committed route also requires database entitlement",async()=>{
 h.feature.mockReset();h.feature.mockImplementation(async (_:string,feature:string)=>feature==="database"?{code:"denied"}:null);
 const client={$queryRaw:async()=>[{...row,databaseRequired:true}]} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 assert.deepEqual(await projectHostedProductionRouteGrants(client,env),[]);
 assert.deepEqual(h.feature.mock.calls,[[row.ownerId,"publish"],[row.ownerId,"database"]]);
});

test("verified pair and redirect are renewable authorization, not deployment identity",async()=>{
 const pair=["customer.com","www.customer.com"],now=Date.now();
 assert.equal(validateHostedRouteGrant({...row,customHostnames:pair,redirectCustomHostname:pair[1]},now,now,env).redirectCustomHostname,pair[1]);
 for(const invalid of [{customHostnames:[pair[0],pair[0]]},{customHostnames:pair,redirectCustomHostname:"other.com"},{customHostnames:[pair[0]],redirectCustomHostname:pair[0]}])assert.throws(()=>validateHostedRouteGrant({...row,...invalid},now,now,env));
 h.feature.mockReset();h.feature.mockResolvedValue(null);
 let data={...row,customHostnames:pair,primaryCustomHostname:null as string|null,redirectCustomDomains:true};
 const client={$queryRaw:async()=>[data]} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.redirectCustomHostname,pair[1]);
 data={...data,primaryCustomHostname:pair[0]};assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.redirectCustomHostname,pair[0]);
 data={...data,redirectCustomDomains:false};assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.redirectCustomHostname,undefined);
 data={...data,redirectCustomDomains:true,customHostnames:[pair[1]]};assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.redirectCustomHostname,undefined);
 data={...data,customHostnames:pair};h.feature.mockImplementation(async (_:string,feature:string)=>feature==="custom_domain"?{code:"denied"}:null);
 const revoked=(await projectHostedProductionRouteGrants(client,env))[0];assert.deepEqual(revoked?.customHostnames,[]);assert.equal(revoked?.redirectCustomHostname,undefined);
 h.feature.mockResolvedValue(null);assert.deepEqual((await projectHostedProductionRouteGrants(client,{...env,ZOEBUILD_CUSTOM_DOMAINS_ENABLED:"0"}))[0]?.customHostnames,[]);
});

test("renewal-only identity and projection counts distinguish policy failure from denied entitlement",async()=>{
 const renewal={...env,DATABASE_URL:env.DATABASE_URL.replace("zoeskoul_app","zoebuild_hosted_renewal"),UPSTASH_REDIS_REST_URL:undefined,UPSTASH_REDIS_REST_TOKEN:undefined,ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS:"1"};
 const client={$queryRaw:async(_sql:TemplateStringsArray,...args:unknown[])=>{assert.ok(args.includes("zoebuild_hosted_renewal"));return [row];}} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 h.feature.mockReset();h.feature.mockResolvedValue(null);let selected=-1;
 assert.equal((await projectHostedProductionRouteGrants(client,renewal,count=>{selected=count;})).length,1);assert.equal(selected,1);
 h.feature.mockResolvedValue({status:403});assert.deepEqual(await projectHostedProductionRouteGrants(client,renewal,count=>{selected=count;}),[]);assert.equal(selected,1);
 h.feature.mockResolvedValue({status:503});await assert.rejects(projectHostedProductionRouteGrants(client,renewal),/HOSTED_RENEWAL_POLICY_UNAVAILABLE/);
 await assert.rejects(projectHostedProductionRouteGrants(client,{...renewal,ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS:undefined}));
});

 test("branding is opt-in and uses verified paid access, never browser input",async()=>{
 h.feature.mockReset();h.feature.mockResolvedValue(null);h.scope.mockReset();
 const client={$queryRaw:async()=>[row]} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 assert.equal((await projectHostedProductionRouteGrants(client,env))[0]?.showZoeBuildBranding,undefined);
 assert.equal(h.scope.mock.calls.length,0);
 const enabled={...env,ZOEBUILD_HOSTED_BRANDING_ENABLED:"1"};
 h.scope.mockResolvedValue({kind:"paid_policy",access:null});
 const free=await projectHostedProductionRouteGrants(client,enabled);
 assert.equal(free[0]?.showZoeBuildBranding,true);
 assert.notEqual(hostedRouteCoverage(free),hostedRouteCoverage(await projectHostedProductionRouteGrants(client,env)));
 const switches=()=>Object.fromEntries(BUILDER_CAPABILITY_KEYS.map(k=>[k,true]));
 const configuration=parseBuilderCapabilityConfiguration({schemaVersion:1,global:switches(),plans:Object.fromEntries(BUILDER_CAPABILITY_PLANS.map(p=>[p,switches()]))});
 h.scope.mockResolvedValue({kind:"paid_policy",access:{packageKey:"basic"},configuration});
 const paid=await projectHostedProductionRouteGrants(client,enabled);
 assert.equal(paid[0]?.showZoeBuildBranding,false);
 assert.notEqual(hostedRouteCoverage(free),hostedRouteCoverage(paid));
 const extended=withBuilderBrandingDefaults(configuration);
 h.scope.mockResolvedValue({kind:"paid_policy",access:{packageKey:"basic"},configuration:{...extended,plans:{...extended.plans,basic:{...extended.plans.basic,remove_branding:false}}}});
 assert.equal((await projectHostedProductionRouteGrants(client,enabled))[0]?.showZoeBuildBranding,false);
 h.scope.mockResolvedValue({kind:"paid_policy",access:{packageKey:"basic"}});
 await assert.rejects(projectHostedProductionRouteGrants(client,enabled),/HOSTED_BRANDING_POLICY_UNAVAILABLE/);
 h.scope.mockResolvedValue({kind:"unavailable"});
 await assert.rejects(projectHostedProductionRouteGrants(client,enabled),/HOSTED_BRANDING_POLICY_UNAVAILABLE/);
 const now=Date.now();
 assert.throws(()=>validateHostedRouteGrant({...row,showZoeBuildBranding:"true"} as unknown as Parameters<typeof validateHostedRouteGrant>[0],now,now,env));
 });

test("sharing image projection is disabled by default and restricted to public paths",async()=>{
 h.feature.mockReset();h.feature.mockResolvedValue(null);let data={...row,projectSocialImagePath:"/images/share.png"};let sql="";
 const client={$queryRaw:async(strings:TemplateStringsArray,...values:unknown[])=>{sql=strings.join("?")+values.map(v=>v&&typeof v==="object"&&"sql" in v?String(v.sql):"").join(" ");return [data];}} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 const old=await projectHostedProductionRouteGrants(client,env);assert.equal(old[0]?.socialImagePath,undefined);assert.ok(!sql.includes('p."seoSettings"'));
 const enabled={...env,ZOEBUILD_HOSTED_SEO_ENABLED:"1"};const projected=await projectHostedProductionRouteGrants(client,enabled);assert.equal(projected[0]?.socialImagePath,"/images/share.png");assert.ok(sql.includes('p."seoSettings"'));assert.notEqual(hostedRouteCoverage(old),hostedRouteCoverage(projected));
 data={...data,projectSocialImagePath:"https://private.example/secret.png"};assert.equal((await projectHostedProductionRouteGrants(client,enabled))[0]?.socialImagePath,undefined);
 const now=Date.now();assert.throws(()=>validateHostedRouteGrant({...row,socialImagePath:"/../private.png"},now,now,env));
});

test("independent redirect policy is projected only under the explicit feature and owner entitlement",async()=>{
 const enabled={...env,ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:"1"};
 const rules=[[row.hostname,"customer.com","project"],["www.customer.com","external.com","external"]];
 const data={...row,customHostnames:["customer.com","www.customer.com"],primaryCustomHostname:null,redirectCustomDomains:false,projectDomainRedirects:rules};
 let sql="";
 const client={$queryRaw:async(strings:TemplateStringsArray,...values:unknown[])=>{sql=strings.join("?")+values.map(v=>v&&typeof v==="object"&&"sql" in v?String(v.sql):"").join(" ");return [data];}} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 h.feature.mockReset();h.feature.mockResolvedValue(null);
 const old=await projectHostedProductionRouteGrants(client,env);
 assert.ok(!sql.includes('p."domainRedirects"'));
 const current=await projectHostedProductionRouteGrants(client,enabled);
 assert.ok(sql.includes('p."domainRedirects"'));assert.deepEqual(current[0]?.domainRedirects,rules);
 assert.equal(current[0]?.redirectCustomHostname,undefined);assert.notEqual(hostedRouteCoverage(old),hostedRouteCoverage(current));
 h.feature.mockImplementation(async (_:string,feature:string)=>feature==="custom_domain"?{code:"denied"}:null);
 const revoked=await projectHostedProductionRouteGrants(client,enabled);
 assert.equal(revoked[0]?.domainRedirects,undefined);assert.deepEqual(revoked[0]?.customHostnames,[]);
});

 test("expanded route grants require explicit independent policy and preserve exact coverage",()=>{
 const now=Date.now(),hosts=Array.from({length:10},(_,i)=>`domain${i}.com`);
 const expanded=validateHostedRouteGrant({...row,customHostnames:hosts,domainRedirects:[]},now,now,env);
 assert.deepEqual(expanded.customHostnames,hosts);assert.deepEqual(expanded.domainRedirects,[]);
 assert.notEqual(hostedRouteCoverage([expanded]),hostedRouteCoverage([validateHostedRouteGrant({...row,customHostnames:hosts.slice(1),domainRedirects:[]},now,now,env)]));
 assert.throws(()=>validateHostedRouteGrant({...row,customHostnames:hosts},now,now,env));
 assert.throws(()=>validateHostedRouteGrant({...row,customHostnames:[...hosts,"extra.com"],domainRedirects:[]},now,now,env));
 });

test("renewal derives the platform redirect from the currently serving primary only",async()=>{
 const enabled={...env,ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:"1"};
 const data={...row,customHostnames:["customer.com","www.customer.com"],primaryCustomHostname:"customer.com",redirectCustomDomains:false,projectDomainRedirects:null};
 const client={$queryRaw:async()=>[data]} as unknown as Parameters<typeof projectHostedProductionRouteGrants>[0];
 h.feature.mockReset();h.feature.mockResolvedValue(null);
 const rules=async()=>(await projectHostedProductionRouteGrants(client,enabled))[0]?.domainRedirects;
 assert.deepEqual(await rules(),[[row.hostname,"customer.com","project"]]);
 data.primaryCustomHostname="www.customer.com";
 assert.deepEqual(await rules(),[[row.hostname,"www.customer.com","project"]]);
 data.customHostnames=["customer.com"];
 assert.deepEqual(await rules(),[]);
 data.primaryCustomHostname="customer.com";
 assert.deepEqual(await rules(),[[row.hostname,"customer.com","project"]]);
 data.customHostnames=[];
 assert.deepEqual(await rules(),[]);
});
