import {createServer} from "node:http";
import {timingSafeEqual} from "node:crypto";
import {endpoint,deadline,sign,type Command} from "@zoeskoul/hosting-client/client";
import type {HostingScope} from "@zoeskoul/hosting-core/identity";

type Services={
 ready():Promise<boolean>;
 preflight?():Promise<boolean>;
 claim(id:string):Promise<boolean>;
 execute(scope:HostingScope,command:Command,signal:AbortSignal):Promise<Response>;
};
const id=(s:unknown)=>typeof s==="string"&&/^[a-zA-Z0-9_][a-zA-Z0-9_-]{3,127}$/.test(s);
const fields=(v:unknown,keys:string)=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===keys;
function parse(body:string){
 const v=JSON.parse(body),c=v?.command,s=v?.scope;
 if(!fields(v,"command,scope")||!fields(s,"ownerId,projectId")||!id(s.ownerId)||!id(s.projectId))return;
 if(c?.op==="publish"?fields(c,"op,sourceVersion")&&Number.isSafeInteger(c.sourceVersion)&&c.sourceVersion>0:
    c?.op==="cancel"?fields(c,"op,operationId")&&id(c.operationId):
    c?.op==="history"||c?.op==="domains"?fields(c,"op"):
    c?.op==="domain"?fields(c,"body,op")&&JSON.stringify(c.body).length<=2048:
    c?.op==="manage"&&fields(c,"headers,op")&&c.headers&&typeof c.headers==="object"&&!Array.isArray(c.headers)&&
     Object.entries(c.headers).every(([k,val])=>/^x-zoebuild-(release-action|release-target|fenced-generation|fenced-operation)$/.test(k)&&typeof val==="string"&&/^[\w-]{1,128}$/.test(val)))
  return {scope:s as HostingScope,command:c as Command};
}
export function api(key:string,services:Services){
 let active=0,draining=false,checking=false;
 let finishWork:(()=>void)|undefined,drainPromise:Promise<void>|undefined;
 const server=createServer({maxHeaderSize:4096,headersTimeout:5000,requestTimeout:10000},async(req,res)=>{
  res.setHeader("cache-control","no-store");
  const end=(status:number,code?:string)=>{
   res.statusCode=status;
   if(code)res.setHeader("content-type","application/json");
   res.end(code?JSON.stringify({ok:false,code}):undefined);
  };
  if(req.method==="GET"&&req.url==="/live")return end(204);
  if(draining)return end(503,"HOSTING_DRAINING");
  if(req.method==="GET"&&(req.url==="/ready"||req.url==="/preflight")){
   if(checking)return end(503);
   checking=true;
   try{return end(await (req.url==="/ready"?services.ready():services.preflight?.())?204:503)}catch{return end(503)}finally{checking=false}
  }
  if(req.method!=="POST"||req.url!==endpoint)return end(404);
  if(active>=8)return end(503,"HOSTING_BUSY");
  const h=req.headers,time=String(h["x-hosting-time"]),nonce=String(h["x-hosting-id"]),proof=String(h["x-hosting-proof"]);
  const length=Number(h["content-length"]);
  if(h["x-hosting-service"]!=="zoebuild"||h["content-type"]!=="application/json"||
     !Number.isSafeInteger(length)||length<1||length>4096||!/^\d{13}$/.test(time)||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce)||
     !/^[a-f0-9]{64}$/.test(proof))return end(403,"HOSTING_DENIED");
  active++;
  const abort=new AbortController();
  res.on("close",()=>{if(!res.writableEnded)abort.abort()});
  const timer=setTimeout(()=>{abort.abort();res.destroy()},Math.min(deadline,Math.max(1,Number(time)+deadline-Date.now())));
  try{
   const chunks:Buffer[]=[];
   let n=0;
   for await(const chunk of req){n+=chunk.length;if(n>length)return end(413);chunks.push(chunk)}
   const body=Buffer.concat(chunks).toString();
   if(n!==length||Math.abs(Date.now()-Number(time))>=deadline||
     !timingSafeEqual(Buffer.from(proof),Buffer.from(sign(key,body,time,nonce))))return end(403,"HOSTING_DENIED");
   res.setHeader("x-hosting-id",nonce);
   let v;
   try{v=parse(body)}catch{}
   if(!v)return end(400,"HOSTING_INVALID");
   abort.signal.throwIfAborted();
   if(!await services.claim(nonce))return end(409,"HOSTING_REPLAY");
   abort.signal.throwIfAborted();
   const result=await services.execute(v.scope,v.command,abort.signal);
   res.setHeader("content-type","application/json");
   res.statusCode=result.status;
   res.end(await result.text());
   console.info(JSON.stringify({request:nonce,operation:v.command.op,status:result.status}));
  }catch{end(503,"HOSTING_UNCONFIRMED")}
  finally{active--;clearTimeout(timer);if(active===0)finishWork?.()}
 });
 server.maxConnections=32;
 return {server,drain(){
  if(drainPromise)return drainPromise;
  draining=true;
  // server.close alone does not wait for a handler whose client disconnected.
  const work=active===0?Promise.resolve():new Promise<void>(resolve=>{finishWork=resolve});
  const listener=new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  drainPromise=Promise.all([work,listener]).then(()=>{});
  return drainPromise;
 }};
}
