import {randomBytes} from "node:crypto";
import {describe,expect,it,vi} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {connectHostedCustomDomain,configureHostedCustomDomains,readHostedCustomDomains,removeHostedCustomDomain} from "./hostedCustomDomain";
import type {CloudflareCustomHostname} from "./cloudflareCustomHostnameProvider";

const enabled=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE";
describe.runIf(enabled)("paired custom domain journal in real disposable PostgreSQL",()=>{
 it("preserves ownership and provider identity, supports a verified pair and removes only the selected hostname",async()=>{
  const url=new URL(process.env.DATABASE_URL??""),database=process.env.RESOURCE_PG_DATABASE??"",port=process.env.RESOURCE_PG_TEST_PORT??"",guard=process.env.RESOURCE_PG_TEST_NONCE??"";
  if(process.env.NODE_ENV==="production"||!['postgresql:','postgres:'].includes(url.protocol)||url.hostname!=="127.0.0.1"||!/^5543[3-9]$/.test(port)||url.port!==port||!/^zoe_billing_accept_[a-f0-9]{24}$/.test(database)||url.pathname!==`/${database}`||! /^[a-f0-9]{32}$/.test(guard)||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("CUSTOM_DOMAIN_ACCEPTANCE_REFUSED_URL");
  const db=getPrismaClient();
  try{
   const [identity]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toEqual({db:database,schema:"public",addr:"127.0.0.1",port:Number(port),replica:false});
   const marker=await db.$queryRaw<Array<{nonce:string}>>`SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`;expect(marker).toEqual([{nonce:guard}]);
   const migration=await db.$queryRaw<Array<{migration_name:string}>>`SELECT migration_name FROM "_prisma_migrations" WHERE migration_name='20261215150000_zoebuild_custom_domain_pairs' AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
   expect(migration).toHaveLength(1);
   const nonce=randomBytes(12).toString("hex"),root=`domain-${nonce}.com`,www=`www.${root}`;
   async function fixture(suffix:string){
    const ownerId=`domain-owner-${nonce}-${suffix}`;await db.user.create({data:{id:ownerId}});
    const cp=await db.codeProject.create({data:{ownerId,title:"Domain fixture",language:"web",workspace:{}}});
    const project=await db.buildProject.create({data:{codeProjectId:cp.id,stackId:"tanstack-start-v1"}});
    expect(project.redirectCustomDomains).toBe(true);expect(project.primaryCustomHostname).toBeNull();
    await db.buildHostedHostname.create({data:{buildProjectId:project.id,hostname:`site-${randomBytes(12).toString("hex")}.sites.zoebuild.test`}});
    const dep=await db.buildDeployment.create({data:{buildProjectId:project.id,sourceVersion:1,kind:"tanstack-runtime-v1",provider:"zoebuild-hosted-runtime-v1",status:"ready"}});
    await db.buildHostedActivation.create({data:{buildProjectId:project.id,deploymentId:dep.id,generation:1n,activationToken:new Date().toISOString()}});
    return {ownerId,projectId:project.id};
   }
   const scope=await fixture("first"),other=await fixture("other"),records=new Map<string,CloudflareCustomHostname>();
   const provider={find:vi.fn(async(hostname:string)=>records.get(hostname)??null),read:vi.fn(async(id:string,hostname:string)=>{const row=records.get(hostname);if(!row||row.id!==id)throw Error("CUSTOM_DOMAIN_PROVIDER_NOT_FOUND");return row;}),create:vi.fn(async(hostname:string)=>{const row:CloudflareCustomHostname={hostname,id:randomBytes(16).toString("hex"),status:"active",sslStatus:"active",ownership:null,certificateValidation:[]};records.set(hostname,row);return row;}),remove:vi.fn(async(id:string)=>{for(const [host,row] of records)if(row.id===id)records.delete(host);})};
   await connectHostedCustomDomain(db,scope,root,"connect.zoebuild.site",provider);
   const original=await db.buildCustomDomain.findUniqueOrThrow({where:{hostname:root}});
   await connectHostedCustomDomain(db,scope,www,"connect.zoebuild.site",provider);
   expect(await readHostedCustomDomains(db,scope)).toMatchObject({domains:[{hostname:root},{hostname:www}],primaryHostname:www,redirectEnabled:true});
   expect((await db.buildCustomDomain.findUniqueOrThrow({where:{hostname:root}})).providerHostnameId).toBe(original.providerHostnameId);
   await expect(connectHostedCustomDomain(db,other,root,"connect.zoebuild.site",provider)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
   await expect(connectHostedCustomDomain(db,scope,`other.${root}`,"connect.zoebuild.site",provider)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
   await configureHostedCustomDomains(db,scope,root,false);
   expect(await readHostedCustomDomains(db,scope)).toMatchObject({primaryHostname:root,redirectEnabled:false});
   await expect(removeHostedCustomDomain(db,scope,provider)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
   await removeHostedCustomDomain(db,scope,provider,root);
   expect(await readHostedCustomDomains(db,scope)).toMatchObject({domains:[{hostname:www}],primaryHostname:www,preferredHostname:null,redirectEnabled:false});
   expect(await db.buildCustomDomain.findUniqueOrThrow({where:{hostname:root}})).toMatchObject({ownerId:scope.ownerId,buildProjectId:null,providerHostnameId:null,providerStatus:"deleted"});
   expect(provider.remove).toHaveBeenCalledExactlyOnceWith(original.providerHostnameId);
   await expect(connectHostedCustomDomain(db,other,root,"connect.zoebuild.site",provider)).rejects.toMatchObject({code:"CUSTOM_DOMAIN_CONFLICT"});
   // Two different unrelated aliases cannot both occupy an initially empty project.
   const candidates=[`race-${nonce}.com`,`other-${nonce}.com`];
   const results=await Promise.allSettled(candidates.map(host=>connectHostedCustomDomain(db,other,host,"connect.zoebuild.site",provider)));
   expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
   expect(await db.buildCustomDomain.count({where:{buildProjectId:other.projectId}})).toBe(1);
  }finally{await db.$disconnect();}
 },30000);
});
