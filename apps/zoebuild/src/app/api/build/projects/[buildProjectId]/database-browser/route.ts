import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {readBoundedRequestBody} from "@/lib/commerce/readBoundedRequestBody";
import {parseDatabaseBrowseRequest,parseDatabaseRecordMutation,parseProductionDatabaseBrowserRequest,isDatabaseMutation} from "@/lib/build/projectDatabaseBrowserContract";
import {requestProjectDatabaseBrowser} from "@/lib/build/projectDatabaseBrowserClient";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
// A support session is delegated authority, not the customer's own session.
// Preserve the exact actor and delegation across each authority recheck.
type Access = Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
function sameDatabaseBrowserAuthority(initial:Access,current:Access):boolean{
 if(!initial.userId||current.userId!==initial.userId)return false;
 const a=initial.supportActor,b=current.supportActor;
 if(!a&&!b)return true;
 return !!a&&!!b&&typeof a.sessionHash==="string"&&a.sessionHash.length>0&&a.targetId===initial.userId&&b.targetId===current.userId&&a.userId===b.userId&&a.sessionHash===b.sessionHash&&a.reason===b.reason;
}
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
  const {buildProjectId}=await ctx.params;
  const query=new URL(req.url).searchParams;
  const table=query.get("table"),offset=query.get("offset");
  const request=table===null&&query.size===0?parseDatabaseBrowseRequest({action:"tables"}):table!==null&&offset!==null&&query.size===2&&/^\d{1,5}$/.test(offset)?parseDatabaseBrowseRequest({action:"rows",table,offset:Number(offset)}):null;
  if(!request||! /^[A-Za-z0-9_-]{4,128}$/.test(buildProjectId))return json({code:"DATABASE_BROWSER_INVALID"},400);
  const limit=await rateLimit(`zoebuild-database-browser:${access.userId}`,{bucket:"zoebuild-database-browser",limit:30,window:"1 m"});
  if(!limit.ok)return json({code:"RATE_LIMITED"},429);
  const owned=await prisma.buildProject.findFirst({where:{id:buildProjectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:access.userId,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{id:true}});
  if(!owned)return json({code:"BUILD_PROJECT_NOT_FOUND"},404);
  if(access.supportActor&&!sameDatabaseBrowserAuthority(access,await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true})))return json({code:"BUILD_AUTH_REQUIRED"},401);
  const result=await requestProjectDatabaseBrowser({ownerId:access.userId,projectId:buildProjectId,request});
  const current=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!sameDatabaseBrowserAuthority(access,current))return json({code:"BUILD_AUTH_REQUIRED"},401);
  return json({ok:true,result});
 }catch(error){return json({code:error instanceof Error&&error.message==="DATABASE_BROWSER_NOT_CONFIGURED"?"DATABASE_BROWSER_NOT_CONFIGURED":"DATABASE_BROWSER_UNAVAILABLE"},503);}
}

/** Explicit manual editing or private-body filtered reads, with a strict browser origin.
 * Production requires an explicit environment and confirmation for writes. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 if(req.headers.get("sec-fetch-site")!=="same-origin"||req.headers.get("origin")!==(process.env.APP_ORIGIN??new URL(req.url).origin)||!enforceSameOriginPost(req))return json({code:"BUILD_FORBIDDEN"},403);
 if(req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()!=="application/json"||new URL(req.url).search)return json({code:"DATABASE_BROWSER_INVALID"},400);
 let readOnly=false;
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
  const {buildProjectId}=await ctx.params;
  const bytes=await readBoundedRequestBody(req,3000);if(!bytes)return json({code:"DATABASE_BROWSER_INVALID"},413);
  let body:unknown;try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));}catch{return json({code:"DATABASE_BROWSER_INVALID"},400);}
  const envelope=body&&typeof body==="object"&&!Array.isArray(body)?body as Record<string,unknown>:null;
  const production=envelope&&"environment" in envelope?parseProductionDatabaseBrowserRequest(envelope):null;
  const request=envelope&&"environment" in envelope?production?.request:parseDatabaseRecordMutation(body)??parseDatabaseBrowseRequest(body);
  if(!request||! /^[A-Za-z0-9_-]{4,128}$/.test(buildProjectId))return json({code:"DATABASE_BROWSER_INVALID"},400);
  const mutation=isDatabaseMutation(request);readOnly=!mutation;const bucket=mutation?"zoebuild-database-record-edit":"zoebuild-database-browser";
  const limit=await rateLimit(`${bucket}:${access.userId}`,{bucket,limit:mutation?20:30,window:"1 m"});if(!limit.ok)return json({code:"RATE_LIMITED"},429);
  const owned=await prisma.buildProject.findFirst({where:{id:buildProjectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:access.userId,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{id:true}});
  if(!owned)return json({code:"BUILD_PROJECT_NOT_FOUND"},404);
  const current=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(!sameDatabaseBrowserAuthority(access,current))return json({code:"BUILD_AUTH_REQUIRED"},401);
  const result=await requestProjectDatabaseBrowser({ownerId:access.userId,projectId:buildProjectId,request,...(production?{environment:"production",...(production.editMode?{editMode:true}:{}),...(production.confirmed?{confirmed:true}:{})}: {})});
  if(result.kind!==request.action)throw Error("DATABASE_BROWSER_UNAVAILABLE");
  if(!mutation){const after=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(!sameDatabaseBrowserAuthority(access,after))return json({code:"BUILD_AUTH_REQUIRED"},401);return json({ok:true,result});}
  if(result.kind==="tables"||result.kind==="rows")throw Error("DATABASE_BROWSER_UNAVAILABLE");
  return (result.kind==="update"?result.updated:result.changed)?json({ok:true,result}):json({code:"DATABASE_RECORD_CHANGED"},409);
 }catch(error){return json({code:readOnly?(error instanceof Error&&error.message==="DATABASE_BROWSER_NOT_CONFIGURED"?"DATABASE_BROWSER_NOT_CONFIGURED":"DATABASE_BROWSER_UNAVAILABLE"):"DATABASE_EDIT_UNCONFIRMED"},503);}
}
