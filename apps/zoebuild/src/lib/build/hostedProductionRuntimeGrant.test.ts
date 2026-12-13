import assert from "node:assert/strict";
import {test,vi} from "vitest";
vi.mock("server-only",()=>({}));
vi.mock("../billing/v1FeatureAccess",()=>({checkV1Feature:async()=>null}));
import {deriveAppDatabaseNames} from "@zoeskoul/db";
import {validateHostedRuntimeGrant,projectHostedProductionRuntimeGrant,readHostedRuntimeGrantScopes} from "./hostedProductionRuntimeGrant";
const scope={projectId:"project-fixture",ownerId:"owner-fixture",clusterSystemId:"123456"};
const allocationId="a".repeat(32),now=Date.now();
const row={...scope,allocationId,hostname:"fixture.sites.zoebuild.test",operationId:"operation-fixture",sourceOperationId:"operation-fixture",fence:"1",deploymentId:"deployment-fixture",resourceId:"resource-fixture",sourceVersion:1,artifactHash:"b".repeat(64),objectSha256:"c".repeat(64),snapshotSha256:"d".repeat(64),database:deriveAppDatabaseNames(scope.projectId,"production",allocationId).database,phase:"pending" as const,activationToken:null};
test("exact short-lived grant contains no unprojected secrets",()=>{
 const grant=validateHostedRuntimeGrant({...row,...{secret:"not projected"}},now,now,scope);assert.equal(grant.expiresAtMs,now+10000);assert.equal(Object.keys(grant).length,19);assert.ok(!("secret" in grant));
});
test("grant rejects wrong database, owner, phase and stale issue time",()=>{
 for(const bad of [{...row,database:"wrong"},{...row,sourceOperationId:"!"},{...row,fence:"0"},{...row,ownerId:"wrong-owner"},{...row,activationToken:"2026-12-11T00:00:00.000000+00:00"},{...row,sourceVersion:0}])assert.throws(()=>validateHostedRuntimeGrant(bad as typeof row,now,now,scope));
 assert.throws(()=>validateHostedRuntimeGrant(row,now,now+8000,scope));assert.throws(()=>validateHostedRuntimeGrant(row,now,now-1,scope));
});
test("committed grant requires exact activation-token shape",()=>{
 const committed={...row,phase:"committed" as const,activationToken:"2026-12-11T00:00:00.000000+00:00"};assert.equal(validateHostedRuntimeGrant(committed,now,now,scope).phase,"committed");assert.throws(()=>validateHostedRuntimeGrant({...committed,activationToken:null},now,now,scope));
});
test("projection rejects disabled scope and ambiguous or foreign platform rows",async()=>{
 const env={NODE_ENV:"production",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"987654",ZOEBUILD_APP_DB_SYSTEM_ID:scope.clusterSystemId,UPSTASH_REDIS_REST_URL:"https://fixture.example.com",UPSTASH_REDIS_REST_TOKEN:"fixture"};
 let rows:unknown[]=[row],calls=0,sql="";const client={$queryRaw:async(strings:TemplateStringsArray)=>{sql=strings.join("?");calls++;return rows;}} as unknown as Parameters<typeof projectHostedProductionRuntimeGrant>[0];
 assert.equal(await projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},{}),null);assert.equal(calls,0);
 assert.equal((await projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},env))?.database,row.database);assert.ok(sql.includes("pending.action='unpublish'"));assert.ok(!sql.includes("pending.action<>'publish'"));
 rows=[];assert.equal(await projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},env),null);rows=[row,row];await assert.rejects(projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},env));rows=[{...row,operationId:"wrong-operation"}];await assert.rejects(projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},env));rows=[{...row,clusterSystemId:"999"}];await assert.rejects(projectHostedProductionRuntimeGrant(client,{...scope,operationId:row.operationId},env));
});

test("selects candidate runtime owners from database relations, not operator-selected environment",async()=>{
 const env={NODE_ENV:"production",ZOEBUILD_PUBLISH_ENABLED:"false",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com"};
 const scopes=[{projectId:"project-one",ownerId:"owner-one",operationId:"operation-one"},{projectId:"project-one",ownerId:"owner-one",operationId:"operation-two"}];
 let rows:unknown[]=scopes;
 const client={$queryRaw:async()=>rows} as unknown as Parameters<typeof readHostedRuntimeGrantScopes>[0];
 assert.deepEqual(await readHostedRuntimeGrantScopes(client,env),scopes);
 assert.deepEqual(await readHostedRuntimeGrantScopes(client,{}),[]);
 rows=[{projectId:"-bad",ownerId:"owner-one",operationId:"operation-one"}];await assert.rejects(readHostedRuntimeGrantScopes(client,env));
});
