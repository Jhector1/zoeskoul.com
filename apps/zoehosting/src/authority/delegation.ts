import {timingSafeEqual,randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import {request} from "node:https";
import {serviceProof,wireDigest} from "@zoeskoul/app-config/service-proof";
import type {PrismaClient} from "@zoeskoul/db";
import {privateWorkerAdmissionTicket,currentTask,withDelegatedHostingTask} from "./admission";
import {hostingDatabasePrivileges} from "./databasePrivileges";

const path="/api/internal/build/hosting-command";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function need(value:unknown):asserts value {if(!value)throw Error("HOSTING_DELEGATION_DENIED")}
type Selection={id:string;updatedAt:Date;meta:unknown;status:string;provider:string|null;sourceVersion:number|null;buildProjectId:string;summary:string|null;buildProject:{codeProject:{ownerId:string}}};
export function commandDigest(row:Selection){
 return wireDigest(JSON.stringify([row.id,row.updatedAt,row.meta,row.status,row.provider,row.sourceVersion,row.buildProjectId,row.summary,row.buildProject.codeProject.ownerId]));
}
export function checkSelection(row:Selection){
 const task=currentTask();
 if(task)need(task.commandId===row.id&&task.digest===commandDigest(row));
}
export async function phase(db:PrismaClient,ticket:string,id:string,digest:string,action:"bind"|"claim"|"finish"){
 const rows=await db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_delegate(${ticket}::uuid,${id}::text,${digest}::text,${action}::text) AS ok`;
 need(rows.length===1&&rows[0]?.ok);
}
function proof(body:string,time:string,nonce:string){
 const key=process.env.ZOEHOSTING_DELEGATE_SECRET;
 need(key&&/^[a-f0-9]{64}$/.test(key)&&
  !Object.entries(process.env).some(([name,value])=>name!=="ZOEHOSTING_DELEGATE_SECRET"&&value===key));
 return serviceProof("zoehosting-delegate-v1",key,"POST",path,"private-worker",wireDigest(body),time,nonce);
}
export function signedCommand(ticket:string,id:string,digest:string){
 const body=JSON.stringify([ticket,id,digest]),time=String(Date.now());
 return {body,headers:{"content-type":"application/json","content-length":String(Buffer.byteLength(body)),
  "x-hosting-time":time,"x-hosting-proof":proof(body,time,ticket)}};
}
export function sendCommand(ticket=randomUUID() as string,id="",digest=""){
 const host=process.env.ZOEBUILD_INTERNAL_AUTHORITY_HOST;
 const hostname=require("../../../zoebuild/scripts/zoebuild-production-services.cjs").authorityAddress(host);
 const ca=readFileSync("/run/zoebuild-authority-tls/ca.pem");
 const {body,headers}=signedCommand(ticket,id,digest);
 return new Promise<boolean>((resolve,reject)=>{
  const req=request({hostname,port:33004,path,agent:false,method:"POST",headers,ca,rejectUnauthorized:true,minVersion:"TLSv1.2",signal:AbortSignal.timeout(id?1800000:4000)},res=>{
   res.resume();
   if(res.statusCode===204||res.statusCode===200)resolve(res.statusCode===204);
   else reject(Error("HOSTING_AUTHORITY_UNCONFIRMED"));
  });
  req.on("error",reject);req.end(body);
 });
}
export async function delegateSelection(worker:PrismaClient,row:Selection){
 const ticket=privateWorkerAdmissionTicket(),digest=commandDigest(row);
 need(ticket&&!currentTask());
 await phase(worker,ticket,row.id,digest,"bind");
 return sendCommand(ticket,row.id,digest);
}

// Only the TLS gateway installs a dispatcher. It chooses the implementation,
// database connections and all privileged inputs. No request-supplied options.
export function commandHandler(authority:PrismaClient,worker:PrismaClient,advance:(id:string)=>Promise<boolean>){
 let active=false;
 return async (req:Request)=>{
  try{
   const time=req.headers.get("x-hosting-time")??"",mac=req.headers.get("x-hosting-proof")??"";
   const size=Number(req.headers.get("content-length"));
   need(req.method==="POST"&&new URL(req.url).pathname===path&&req.headers.get("content-type")==="application/json"&&
    !req.headers.has("transfer-encoding")&&size>0&&size<=512&&/^\d{13}$/.test(time)&&/^[a-f0-9]{64}$/.test(mac));
   const body=await req.text();
   need(Buffer.byteLength(body)===size&&Math.abs(Date.now()-Number(time))<30000);
   const [ticket,id,digest]=JSON.parse(body);
   need([ticket,id,digest].every(x=>typeof x==="string")&&JSON.stringify([ticket,id,digest])===body&&uuid.test(ticket));
   need(timingSafeEqual(Buffer.from(mac),Buffer.from(proof(body,time,ticket))));
   need(await hostingDatabasePrivileges(worker,"worker"));
   if(id===""&&digest===""){
    const [row]=await authority.$queryRaw<Array<{ok:boolean}>>`SELECT session_user='zoeskoul_app' AND current_user=session_user AND has_function_privilege('public.hosting_delegate(uuid,text,text,text)','EXECUTE') AS ok`;
    need(row?.ok);return new Response(null,{status:204});
   }
   need(!active&&/^hosted-(command|management):[a-f0-9]{64}$/.test(id)&&/^[a-f0-9]{64}$/.test(digest));
   active=true;
   try{
    await phase(authority,ticket,id,digest,"claim");
    try{
     const advanced=await withDelegatedHostingTask({authority,worker,ticket,commandId:id,digest},()=>advance(id));
     return new Response(null,{status:advanced?204:200});
    }finally{await phase(authority,ticket,id,digest,"finish")}
   }finally{active=false}
  }catch{return new Response(null,{status:403})}
 };
}
