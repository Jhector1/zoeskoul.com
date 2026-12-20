import {createHash,createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";
import {PAGES_PROXY_PREFIX,PAGES_PROXY_SUFFIX,PAGES_PROXY_ROUTES} from "./reactPreviewPagesProxy.generated";

export const PAGES_PREVIEW_PROVIDER="zoebuild-cloudflare-pages-preview-v1";
const ORIGIN="preview-origin.zoeskoul.com";
const FIXTURE="zoebuild-edge-canary";
const PROBE="/_zoebuild_internal/preview-transport-probe/v1";
const HEX=/^[a-f0-9]{64}$/;
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const ACCOUNT=/^[a-f0-9]{32}$/;
const NAME=/^p-[a-z2-7]{2,50}-[a-f0-9]{10}$/;
const unavailable=():never=>{throw Error("PAGES_PREVIEW_PROVISIONING_UNAVAILABLE");};
type Obj=Record<string,unknown>;
function obj(v:unknown):Obj{if(!v||typeof v!=="object"||Array.isArray(v))return unavailable();return v as Obj;}
function receipt(v:unknown):string{if(typeof v!=="string"||!ID.test(v))return unavailable();return v;}
function sha(s:string){return createHash("sha256").update(s).digest("hex");}
export type PagesPhase="reserved"|"create-pending"|"secret"|"deploy"|"deploy-pending"|"proof"|"ready"|"retire"|"delete-pending"|"deleted";
export type PagesProvisionConfig={schemaVersion:1;accountId:string;hostname:string;operationId:string;mode:"application"|"canary";bundleSha256:string;phase:PagesPhase;projectRef?:string;deploymentRef?:string;absentSince?:number};
export function pagesProxyPackage(projectId:string,mode:PagesProvisionConfig["mode"]){
 if((projectId===FIXTURE)!==(mode==="canary"))return unavailable();
 const hostname=nativePreviewProjectLabel(projectId)+".pages.dev";
 const worker=PAGES_PROXY_PREFIX+JSON.stringify({host:hostname,originHost:ORIGIN,mode})+PAGES_PROXY_SUFFIX;
 return {hostname,worker,routes:PAGES_PROXY_ROUTES,sha256:sha(worker+"\n"+PAGES_PROXY_ROUTES)};
}
export function derivePagesCredential(master:string,host:string){
 if(!HEX.test(master)||!NAME.test(host.replace(/\.pages\.dev$/,""))||!host.endsWith(".pages.dev"))return unavailable();
 return createHmac("sha256",master).update("pages-preview-edge-v1\n"+host).digest("hex");
}
export function reservePagesConfig(projectId:string,accountId:string,operationId:string,mode:PagesProvisionConfig["mode"]="application"):PagesProvisionConfig{
 const bundle=pagesProxyPackage(projectId,mode);
 return validatePagesConfig({schemaVersion:1,accountId,hostname:bundle.hostname,operationId,mode,bundleSha256:bundle.sha256,phase:"reserved"},projectId);
}
export function validatePagesConfig(value:unknown,projectId:string):PagesProvisionConfig{
 const c=obj(value);
 if(c.schemaVersion!==1||typeof c.accountId!=="string"||!ACCOUNT.test(c.accountId)||typeof c.operationId!=="string"||!ID.test(c.operationId)||!["application","canary"].includes(String(c.mode))||typeof c.bundleSha256!=="string"||!HEX.test(c.bundleSha256))return unavailable();
 const bundle=pagesProxyPackage(projectId,c.mode as PagesProvisionConfig["mode"]);
 if(c.hostname!==bundle.hostname||!["reserved","create-pending","secret","deploy","deploy-pending","proof","ready","retire","delete-pending","deleted"].includes(String(c.phase)))return unavailable();
 const uncreated=["reserved","create-pending"].includes(String(c.phase));
 if(uncreated?c.projectRef!==undefined:!ID.test(String(c.projectRef)))return unavailable();
 if(c.deploymentRef!==undefined&&!ID.test(String(c.deploymentRef)))return unavailable();
 if(["proof","ready"].includes(String(c.phase))&&!c.deploymentRef)return unavailable();
 if(["reserved","create-pending","secret","deploy"].includes(String(c.phase))&&c.deploymentRef!==undefined)return unavailable();
 if(c.absentSince!==undefined&&(!["delete-pending","deleted"].includes(String(c.phase))||!Number.isSafeInteger(c.absentSince)||Number(c.absentSince)<0))return unavailable();
 if(c.phase==="deleted"&&c.absentSince===undefined)return unavailable();
 return c as PagesProvisionConfig;
}
const nameOf=(c:PagesProvisionConfig)=>c.hostname.slice(0,-".pages.dev".length);
const branchOf=(c:PagesProvisionConfig)=>"zoe-"+c.operationId;
const markerOf=(c:PagesProvisionConfig)=>"zoebuild-preview:"+c.operationId+":"+c.bundleSha256;
function projectIdentity(value:unknown,c:PagesProvisionConfig){
 const p=obj(value);
 if(p.name!==nameOf(c)||p.subdomain!==c.hostname||p.production_branch!==branchOf(c)||p.source!=null||!Array.isArray(p.domains)||p.domains.length!==1||p.domains[0]!==c.hostname)return unavailable();
 const id=receipt(p.id);
 if(c.projectRef&&c.projectRef!==id)return unavailable();
 return id;
}
function deploymentIdentity(value:unknown,c:PagesProvisionConfig){
 const d=obj(value),meta=obj(obj(d.deployment_trigger).metadata);
 if(d.project_id!==c.projectRef||d.project_name!==nameOf(c)||d.environment!=="production"||meta.branch!==branchOf(c)||meta.commit_message!==markerOf(c))return unavailable();
 const id=receipt(d.id);
 if(c.deploymentRef&&id!==c.deploymentRef)return unavailable();
 return id;
}
async function readBounded(response:Response,max=2*1024*1024):Promise<Buffer>{
 if(!response.body)return unavailable();
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)return unavailable();chunks.push(value);}}
 finally{await reader.cancel().catch(()=>undefined);}
 return Buffer.concat(chunks);
}
export function createPagesProvisionApi(accountId:string,token:string,request:typeof fetch=fetch,diagnostic?:(value:Readonly<Record<string,unknown>>)=>void){
 if(!ACCOUNT.test(accountId)||!/^[A-Za-z0-9_-]{20,512}$/.test(token))return unavailable();
 const base="https://api.cloudflare.com/client/v4/accounts/"+accountId+"/pages/projects";
 async function call(method:string,path:string,body?:Obj|FormData):Promise<Obj>{
  try{
   const multipart=body instanceof FormData;
   const response=await request(base+path,{method,headers:{Authorization:"Bearer "+token,Accept:"application/json",...(body&&!multipart?{"Content-Type":"application/json"}:{})},...(body?{body:multipart?body:JSON.stringify(body)}:{}),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
   const envelope=obj(JSON.parse((await readBounded(response)).toString("utf8")));
   if(diagnostic){
    const errors=Array.isArray(envelope.errors)?envelope.errors.slice(0,8).map(e=>e&&typeof e==="object"&&Number.isSafeInteger(e.code)?e.code:null):null;
    const info=envelope.result_info&&typeof envelope.result_info==="object"&&!Array.isArray(envelope.result_info)?envelope.result_info as Obj:{};
    const rows=Array.isArray(envelope.result)?envelope.result:envelope.result&&typeof envelope.result==="object"?[envelope.result]:[];
    diagnostic({method,status:response.status,success:envelope.success===true,errorCodes:errors,
     resultCount:rows.length,resultIsArray:Array.isArray(envelope.result),idShapeCount:rows.filter(r=>r&&typeof r.id==="string"&&ID.test(r.id)).length,
     pagination:Object.fromEntries(["page","per_page","count","total_count","total_pages"].map(k=>[k,Number.isSafeInteger(info[k])?info[k]:null]))});
   }
   if(!response.ok)return unavailable();
   if(envelope.success!==true||!Array.isArray(envelope.errors)||envelope.errors.length!==0)return unavailable();
   return envelope;
  }catch{return unavailable();}
 }
 function path(name:string){if(!NAME.test(name))return unavailable();return "/"+name;}
 async function inventory(route:string){
  const result:Obj[]=[];const ids=new Set<string>();let expected:number|undefined,expectedPages:number|undefined;
  for(let page=1;page<=100;page++){
   const envelope=await call("GET",route+"?page="+page+"&per_page=10"),info=obj(envelope.result_info);
   if(!Array.isArray(envelope.result)||envelope.result.length>10||info.page!==page||info.per_page!==10||info.count!==envelope.result.length)return unavailable();
   if(info.total_count!==undefined){
    if(!Number.isSafeInteger(info.total_count)||Number(info.total_count)<0||(expected!==undefined&&expected!==info.total_count))return unavailable();
    expected=Number(info.total_count);
   }
   if(info.total_pages!==undefined){
    if(!Number.isSafeInteger(info.total_pages)||Number(info.total_pages)<0||Number(info.total_pages)>100||(expectedPages!==undefined&&expectedPages!==info.total_pages)||(expected!==undefined&&Math.ceil(expected/10)!==Number(info.total_pages)&&!(expected===0&&info.total_pages===1)))return unavailable();
    expectedPages=Number(info.total_pages);
   }
   if(expected===undefined&&expectedPages===undefined)return unavailable();
   for(const value of envelope.result){const item=obj(value),id=receipt(item.id);if(ids.has(id))return unavailable();ids.add(id);result.push(item);}
   if((expected!==undefined&&result.length===expected)||(expectedPages!==undefined&&page>=expectedPages)||envelope.result.length<10){
    if(expected!==undefined&&result.length!==expected)return unavailable();
    if(expectedPages!==undefined&&page<expectedPages)return unavailable();
    return result;
   }
  }
  return unavailable();
 }
 return {
  accountId,
  listProjects:()=>inventory(""),
  listDeployments:(name:string)=>inventory(path(name)+"/deployments"),
  async create(c:PagesProvisionConfig){return (await call("POST","",{name:nameOf(c),production_branch:branchOf(c)})).result;},
  async setSecret(c:PagesProvisionConfig,secret:string){
   if(!HEX.test(secret))return unavailable();
   return (await call("PATCH",path(nameOf(c)),{deployment_configs:{production:{env_vars:{PREVIEW_EDGE_SECRET:{type:"secret_text",value:secret}}}}})).result;
  },
  async deploy(c:PagesProvisionConfig,bundle:ReturnType<typeof pagesProxyPackage>){
   const form=new FormData();form.set("branch",branchOf(c));form.set("commit_message",markerOf(c));form.set("manifest","{}");
   form.set("_worker.js",new Blob([bundle.worker],{type:"application/javascript"}),"_worker.js");
   form.set("_routes.json",new Blob([bundle.routes],{type:"application/json"}),"_routes.json");
   return (await call("POST",path(nameOf(c))+"/deployments",form)).result;
  },
  async destroy(c:PagesProvisionConfig){await call("DELETE",path(nameOf(c)));}
 };
}
export async function provePagesTransport(c:PagesProvisionConfig,secret:string,request:typeof fetch=fetch){
 if(!HEX.test(secret)||!NAME.test(nameOf(c))||!c.hostname.endsWith(".pages.dev"))return unavailable();
 const nonce=randomBytes(16).toString("hex"),suffix=PROBE+"?nonce="+nonce;
 const options:RequestInit={redirect:"error",cache:"no-store",headers:{"Cache-Control":"no-cache, no-store","Accept-Encoding":"identity"},signal:AbortSignal.timeout(15000)};
 try{
  const direct=await request("https://"+ORIGIN+suffix,options);await direct.body?.cancel().catch(()=>undefined);
  if(direct.status!==403&&direct.status!==404)return false;
  const response=await request("https://"+c.hostname+suffix,options);
  const body=await readBounded(response,1024);
  const expected=Buffer.from(createHmac("sha256",secret).update(["preview-transport-v1",ORIGIN,c.hostname,nonce].join("\n")).digest("hex"));
  if(response.status!==200||!/(^|[,\s])no-store([,\s]|$)/i.test(response.headers.get("cache-control")??"")||body.length!==expected.length||!timingSafeEqual(body,expected))return false;
  if(c.mode==="canary"){const root=await request("https://"+c.hostname+"/",options);await root.body?.cancel().catch(()=>undefined);if(root.status!==421)return false;}
  return true;
 }catch{return false;}
}
type Api=ReturnType<typeof createPagesProvisionApi>;
type Port=Api&{checkpoint:(next:PagesProvisionConfig)=>Promise<void>;prove:(c:PagesProvisionConfig,secret:string)=>Promise<boolean>;now?:()=>number};
/** The lifecycle owns the CAS lease and persists every checkpoint before a remote
 * write. Pending create/deploy/delete states reconcile by observation only.
 * No activation, database mutation, or credentials are included in this core. */
export async function advancePagesProvision(projectId:string,value:unknown,secret:string,capacity:number,port:Port):Promise<"pending"|"capacity"|"ready"|"retired">{
 let c=validatePagesConfig(value,projectId);
 if(c.accountId!==port.accountId||!HEX.test(secret)||!Number.isSafeInteger(capacity)||capacity<1||capacity>100)return unavailable();
 const bundle=pagesProxyPackage(projectId,c.mode);
 if(!["retire","delete-pending","deleted"].includes(c.phase)&&bundle.sha256!==c.bundleSha256)return unavailable();
 if(c.phase==="deleted")return "retired";
 const projects=await port.listProjects();
 const matches=projects.filter(p=>p.name===nameOf(c)||p.id===c.projectRef||p.subdomain===c.hostname);
 if(matches.length>1)return unavailable();
 const project=matches[0];
 const save=async(next:PagesProvisionConfig)=>{validatePagesConfig(next,projectId);await port.checkpoint(next);c=next;};
 if(c.phase==="reserved"){
  if(project)return unavailable(); // do not adopt an unrelated existing name
  if(projects.length>=capacity)return "capacity";
  await save({...c,phase:"create-pending"});
  const created=await port.create(c);
  await save({...c,projectRef:projectIdentity(created,c),phase:"secret"});
  return "pending";
 }
 if(c.phase==="create-pending"){
  if(!project)return "pending"; // uncertain request, never replay
  await save({...c,projectRef:projectIdentity(project,c),phase:"secret"});return "pending";
 }
 if(c.phase==="retire"||c.phase==="delete-pending"){
  const now=(port.now??Date.now)();
  if(project){
   projectIdentity(project,c);
   if(c.phase==="delete-pending"){
    if(c.absentSince!==undefined){const {absentSince:_,...next}=c;await save(next);}
    return "pending";
   }
   await save({...c,phase:"delete-pending"});await port.destroy(c);return "pending";
  }
  if(c.phase==="retire")await save({...c,phase:"delete-pending",absentSince:now});
  else if(c.absentSince===undefined)await save({...c,absentSince:now});
  else if(now-c.absentSince>=30_000){await save({...c,phase:"deleted"});return "retired";}
  return "pending";
 }
 if(!project)return unavailable();
 projectIdentity(project,c);
 if(c.phase==="secret"){
  // Renew the caller CAS lease after potentially lengthy provider inventory.
  await save(c);
  projectIdentity(await port.setSecret(c,secret),c);
  await save({...c,phase:"deploy"});return "pending";
 }
 if(c.phase==="deploy"){
  await save({...c,phase:"deploy-pending"});
  const deployed=await port.deploy(c,bundle);
  await save({...c,deploymentRef:deploymentIdentity(deployed,c),phase:"proof"});return "pending";
 }
 if(c.phase==="deploy-pending"||c.phase==="proof"||c.phase==="ready"){
  const deployments=await port.listDeployments(nameOf(c));
  const candidates=deployments.filter(d=>{
   const trigger=d.deployment_trigger as Obj|undefined,meta=trigger?.metadata as Obj|undefined;
   return meta?.commit_message===markerOf(c)||d.id===c.deploymentRef;
  });
  if(candidates.length>1)return unavailable();
  if(!candidates.length){if(c.phase==="deploy-pending")return "pending";return unavailable();}
  const current=candidates[0],id=deploymentIdentity(current,c);
  if(c.phase==="deploy-pending"){await save({...c,deploymentRef:id,phase:"proof"});return "pending";}
  // Only the current canonical production deployment can pass readiness.
  const canonical=obj(project.canonical_deployment);
  if(canonical.id!==id||obj(current.latest_stage).name!=="deploy"||obj(current.latest_stage).status!=="success")return "pending";
  if(!await port.prove(c,secret))return "pending";
  if(c.phase!=="ready")await save({...c,phase:"ready"});
  return "ready";
 }
 return unavailable();
}
