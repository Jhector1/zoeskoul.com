import "server-only";
import {randomUUID,timingSafeEqual} from "node:crypto";
import {openSync,readFileSync,closeSync,fstatSync,constants} from "node:fs";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {createBuildSecretStore} from "@zoeskoul/platform-server/security/buildSecretStore";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {BuildProjectDeleteBlockedError} from "./deleteOwnedBuildProject";
import {advancePagesProvision,createPagesProvisionApi,derivePagesCredential,pagesProxyPackage,PAGES_PREVIEW_PROVIDER,provePagesTransport,reservePagesConfig,validatePagesConfig,type PagesProvisionConfig} from "./reactPreviewPagesProvisionCore";

const where={type:"preview_origin" as const,provider:PAGES_PREVIEW_PROVIDER};
const unavailable=():never=>{throw Error("PAGES_PREVIEW_PROVISIONING_UNAVAILABLE");};
const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Journal=PagesProvisionConfig & {lease?:string;leaseUntil?:number;nextAt?:number;providerCapacity?:boolean};
function settings(env=process.env,allowInactive=false){
 const account=env.ZOEBUILD_PAGES_ACCOUNT_ID??"",capacity=Number(env.ZOEBUILD_PAGES_MAX_PROJECTS);
 if((!allowInactive&&env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER!=="cloudflare-pages")||!(/^[a-f0-9]{32}$/).test(account)||!Number.isSafeInteger(capacity)||capacity<1||capacity>100)return unavailable();
 return {account,capacity};
}
function journal(value:unknown,projectId:string):Journal{
 const c=validatePagesConfig(value,projectId) as Journal;
 if(c.mode!=="application"||(c.lease!==undefined&&!UUID.test(c.lease))||
  [c.leaseUntil,c.nextAt].some(t=>t!==undefined&&(!Number.isSafeInteger(t)||t<0))||
  (c.providerCapacity!==undefined&&typeof c.providerCapacity!=="boolean"))return unavailable();
 return c;
}
function refs(row:{providerRef:string|null;secretRef:string|null},c:Journal){
 if(row.providerRef!==(c.projectRef??null)||(!row.secretRef&&c.phase!=="reserved"&&c.phase!=="deleted"))return unavailable();
}
function credential(value:unknown):string{
 if(!value||typeof value!=="object"||Array.isArray(value)||!("transportSecret" in value)||typeof value.transportSecret!=="string"||!HEX.test(value.transportSecret))return unavailable();
 return value.transportSecret;
}
function privateFile(path:string,key:string,pattern:RegExp){
 // The worker receives two explicit read-only mounts; the editor and authority
 // never get the provider token or the shared master. Reject symlink/loose mode.
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const st=fstatSync(fd);
  if(!st.isFile()||st.nlink!==1||st.size>1024||st.size<1||(st.mode&0o777)!==0o600||(process.getuid!==undefined&&st.uid!==process.getuid()))return unavailable();
  const raw=readFileSync(fd,"utf8"),value=JSON.parse(raw);
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).join(",")!==key||typeof value[key]!=="string"||!pattern.test(value[key])||JSON.stringify(value)!==raw)return unavailable();
  return value[key] as string;
 }catch{return unavailable();}finally{closeSync(fd);}
}
/** Browser reserves only an existing BuildResource. The worker owns credentials
 * and provider writes. The existing capacity/archive lock serializes admission. */
export async function requestOwnedPagesOrigin(projectId:string,ownerId:string,client=prisma):Promise<"ready"|"pending"|"capacity">{
 const {account,capacity}=settings(),config=reservePagesConfig(projectId,account,randomUUID());
 return client.$transaction(async tx=>{
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('zoebuild-fly-preview-capacity-v1',0))`;
  const project=await tx.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},codeProject:{ownerId,archivedAt:null}},select:{id:true}});
  if(!project)return unavailable();
  const rows=await tx.buildResource.findMany({where:{...where,buildProjectId:projectId},take:2});
  if(rows.length>1)return unavailable();
  const row=rows[0];
  if(row){
   const c=journal(row.config,projectId);refs(row,c);
   if(c.accountId!==account||c.bundleSha256!==config.bundleSha256)return unavailable();
   if(row.status==="ready"&&c.phase==="ready")return "ready";
   if(row.status==="provisioning")return c.providerCapacity?"capacity":"pending";
   return unavailable();
  }
  if(await tx.buildResource.count({where:{...where,status:{not:"deleted"}}})>=capacity)return "capacity";
  await tx.buildResource.create({data:{...where,buildProjectId:projectId,status:"provisioning",config}});
  return "pending";
 },{timeout:10000,isolationLevel:"Serializable"});
}
export async function assertOwnedPagesPreviewOriginReady(projectId:string,host:string,client=prisma){
 const {account}=settings();
 const rows=await client.buildResource.findMany({where:{...where,buildProjectId:projectId},take:2});
 if(rows.length!==1)return unavailable();
 const row=rows[0],c=journal(row.config,projectId);refs(row,c);
 if(row.status!=="ready"||c.phase!=="ready"||c.accountId!==account||c.hostname!==host||!row.secretRef||c.bundleSha256!==pagesProxyPackage(projectId,"application").sha256)return unavailable();
 const secret=credential(await createBuildSecretStore({prisma:client}).read({buildProjectId:projectId,secretRef:row.secretRef}));
 if(!await provePagesTransport(c,secret))return unavailable();
}
/** Invoked under the same serializable archive lock as Fly. An uncertain
 * creation is reconciled by the worker, not deleted based on its name. */
export async function requestPagesOriginRetirementInTransaction(tx:Prisma.TransactionClient,projectId:string){
 const rows=await tx.buildResource.findMany({where:{...where,buildProjectId:projectId},take:2});
 if(rows.length>1)return unavailable();
 const row=rows[0];if(!row||row.status==="deleted"||row.status==="deleting")return;
 const c=journal(row.config,projectId);refs(row,c);
 if(!["provisioning","ready"].includes(row.status)||(c.leaseUntil??0)>Date.now()||c.phase==="create-pending"||c.phase==="deploy-pending")throw new BuildProjectDeleteBlockedError("BUILD_DELETE_ACTIVE_WORK");
 if(c.phase==="reserved"){
  // No provider request is possible without first recording create-pending.
  const changed=await tx.buildResource.updateMany({where:{id:row.id,status:row.status,updatedAt:row.updatedAt},data:{status:"deleted",secretRef:null}});
  if(changed.count!==1)return unavailable();
  if(row.secretRef)await createBuildSecretStore({prisma:tx}).delete({buildProjectId:projectId,secretRef:row.secretRef});
  return;
 }
 if(!c.projectRef||!row.secretRef)return unavailable();
 const {lease:_lease,leaseUntil:_until,nextAt:_next,providerCapacity:_capacity,...retained}=c;
 const changed=await tx.buildResource.updateMany({where:{id:row.id,status:row.status,updatedAt:row.updatedAt},data:{status:"deleting",config:{...retained,phase:"retire",nextAt:Date.now()}}});
 if(changed.count!==1)return unavailable();
}
/** One independent supervisor, using the existing BuildResource CAS lease.
 * All provider-side create/deploy/delete requests are journaled before dispatch. */
export function startPagesPreviewOriginSupervisor(client:PrismaClient){
 const {account,capacity}=settings(process.env,true);
 const master=privateFile("/run/zoebuild-cloudflare-preview.json","secret",HEX);
 const token=privateFile("/run/zoebuild-cloudflare-pages-token.json","apiToken",/^[A-Za-z0-9_-]{20,512}$/);
 const api=createPagesProvisionApi(account,token),vault=createBuildSecretStore({prisma:client});
 let stopping=false,timer:ReturnType<typeof setTimeout>|undefined,inFlight:Promise<void>|undefined;
 async function scan(){
  const rows=await client.buildResource.findMany({where:{...where,status:{in:["provisioning","deleting"]}},orderBy:{updatedAt:"asc"}});
  for(const row of rows){
   if(stopping)return;
   let c:Journal;
   try{c=journal(row.config,row.buildProjectId);refs(row,c);}catch{continue;}
   const now=Date.now();if(c.accountId!==account||(c.nextAt??0)>now||(c.leaseUntil??0)>now)continue;
   if(row.status==="deleting"&&!["retire","delete-pending"].includes(c.phase))continue;
   if(row.status==="provisioning"&&process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER!=="cloudflare-pages")continue;
   if(row.status==="provisioning"&&["retire","delete-pending","deleted","ready"].includes(c.phase))continue;
   const lease=randomUUID();c={...c,lease,leaseUntil:now+180000};
   const claimed=await client.buildResource.updateMany({where:{id:row.id,status:row.status,updatedAt:row.updatedAt},data:{config:c}});
   if(claimed.count!==1)continue;
   const owned={id:row.id,status:row.status,config:{path:["lease"],equals:lease}};
   let finished=false,failed=false,full=false;
   try{
    const derived=derivePagesCredential(master,c.hostname);
    let ref=row.secretRef;
    if(!ref){
     if(c.phase!=="reserved"||row.status!=="provisioning")return unavailable();
     ref=await client.$transaction(async tx=>{
      const current=await tx.buildResource.findFirst({where:{...owned,secretRef:null},select:{id:true}});
      if(!current)return unavailable();
      const {secretRef}=await createBuildSecretStore({prisma:tx}).put({buildProjectId:row.buildProjectId,value:{transportSecret:derived}});
      const saved=await tx.buildResource.updateMany({where:{...owned,secretRef:null},data:{secretRef}});
      if(saved.count!==1)return unavailable();return secretRef;
     });
    }
    const secretRef=ref;if(!secretRef)return unavailable();
    const secret=credential(await vault.read({buildProjectId:row.buildProjectId,secretRef}));
    if(!timingSafeEqual(Buffer.from(secret),Buffer.from(derived)))return unavailable();
    const result=await advancePagesProvision(row.buildProjectId,c,secret,capacity,{...api,prove:provePagesTransport,checkpoint:async next=>{
     // The terminal retirement checkpoint and vault deletion must be atomic.
     const updated:Journal={...next,lease,leaseUntil:next.phase==="ready"||next.phase==="deleted"?0:Date.now()+180000};
     const patch={config:updated,providerRef:next.projectRef??null};
     if(next.phase==="deleted"){
      await client.$transaction(async tx=>{
       const saved=await tx.buildResource.updateMany({where:owned,data:{...patch,status:"deleted",secretRef:null}});
       if(saved.count!==1)return unavailable();
       await createBuildSecretStore({prisma:tx}).delete({buildProjectId:row.buildProjectId,secretRef});
      });finished=true;
     }else{
      const saved=await client.buildResource.updateMany({where:owned,data:{...patch,...(next.phase==="ready"?{status:"ready" as const}:{})}});
      if(saved.count!==1)return unavailable();
      if(next.phase==="ready")finished=true;
     }
     c=updated;
    }});
    full=result==="capacity";
   }catch{failed=true;console.warn("PAGES_PREVIEW_ORIGIN_STEP_UNAVAILABLE");}
   finally{
    if(!finished)await client.buildResource.updateMany({where:owned,data:{config:{...c,leaseUntil:0,providerCapacity:full,nextAt:Date.now()+(full?30000:failed?15000:5000)}}});
   }
   return;
  }
 }
 const tick=()=>{if(stopping)return;inFlight=scan().catch(()=>console.warn("PAGES_PREVIEW_ORIGIN_SCAN_UNAVAILABLE")).finally(()=>{inFlight=undefined;if(!stopping)timer=setTimeout(tick,1000);});};
 tick();return {async stop(){stopping=true;if(timer)clearTimeout(timer);await inFlight;}};
}
