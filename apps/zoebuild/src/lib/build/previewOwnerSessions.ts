/** Shared browser-safe contract for the owner preview picker. */
export type OwnerPreviewState="idle"|"starting"|"ready"|"updating"|"recovering"|"closing"|"controlled_fallback";
export type OwnerPreviewSession={buildProjectId:string;previewId:string;state:OwnerPreviewState;title:string;storageBytes?:number|null};
export type OwnerPreviewUsage={storageMeasured?:boolean;limit:number;pendingStarts:number;otherSessions:number;unavailableSessions:number;sessions:OwnerPreviewSession[]};
export type OwnerPreviewCommand={action:"list"}|{action:"stop";buildProjectId:string;previewId:string}|{action:"resume";buildProjectId:string};

const projectPattern=/^[A-Za-z0-9_-]{1,128}$/;
const previewPattern=/^preview_[0-9a-f-]{36}$/i;
const states=new Set<unknown>(["idle","starting","ready","updating","recovering","closing","controlled_fallback"]);
export function parseOwnerPreviewCommand(body:Record<string,unknown>):OwnerPreviewCommand|null {
  const keys=Object.keys(body).length;
  if(body.action==="list"&&keys===1)return {action:"list"};
  if(typeof body.buildProjectId!=="string"||!projectPattern.test(body.buildProjectId))return null;
  if(body.action==="resume"&&keys===2)return {action:"resume",buildProjectId:body.buildProjectId};
  if(body.action==="stop"&&keys===3&&typeof body.previewId==="string"&&previewPattern.test(body.previewId))
    return {action:"stop",buildProjectId:body.buildProjectId,previewId:body.previewId};
  return null;
}
export function parseExplicitPreviewCommand(prompt:string,buildProjectId:string){
 if(/^list (?:project )?previews$/i.test(prompt))return {action:"list" as const};
 const id=/^stop preview (\S+)$/i.exec(prompt)?.[1];
 return id&&previewPattern.test(id)&&projectPattern.test(buildProjectId)?{action:"stop" as const,previewId:id,buildProjectId}:null;
}
export function parseRunnerOwnerPreviewUsage(value:unknown) {
  if(!value||typeof value!=="object")throw Error("Invalid preview usage");
  const data=value as Record<string,unknown>;
  const validCount=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
  if(data.ok!==true||!validCount(data.limit)||data.limit<1||!validCount(data.pendingStarts)||!validCount(data.otherSessions)||!Array.isArray(data.sessions)||data.sessions.length>100)
    throw Error("Invalid preview usage");
  const sessions:Omit<OwnerPreviewSession,"title">[]=data.sessions.map((value:unknown)=>{
    if(!value||typeof value!=="object")throw Error("Invalid preview session");
    const row=value as Record<string,unknown>;
    if(typeof row.buildProjectId!=="string"||!projectPattern.test(row.buildProjectId)||typeof row.previewId!=="string"||!previewPattern.test(row.previewId)||!states.has(row.state))
      throw Error("Invalid preview session");
    if(row.storageBytes!=null&&!validCount(row.storageBytes))throw Error("Invalid preview measurement");
    return {buildProjectId:row.buildProjectId,previewId:row.previewId,state:row.state as OwnerPreviewState,
      ...(row.storageBytes!==undefined?{storageBytes:row.storageBytes as number|null}:{})};
  });
  const raw=data.storage as Record<string,unknown>|null|undefined;
  if(raw!=null&&(!validCount(raw.bytes)||!validCount(raw.pendingBytes)||!validCount(raw.observedAt)||
    sessions.some(s=>s.storageBytes==null)||new Set(sessions.map(s=>s.previewId)).size!==sessions.length||
    sessions.reduce((n,s)=>n+s.storageBytes!,0)!==raw.bytes))throw Error("Invalid preview total");
  const storage=raw?{bytes:raw.bytes as number,pendingBytes:raw.pendingBytes as number,observedAt:raw.observedAt as number}:null;
  return {limit:data.limit,pendingStarts:data.pendingStarts,otherSessions:data.otherSessions,sessions,storage};
}
export function previewSessionCanStop(state:OwnerPreviewState) {
  return state!=="starting"&&state!=="closing";
}
export function previewSessionLabel(state:OwnerPreviewState) {
  switch(state){
    case "starting":return "Starting…";
    case "closing":return "Stopping…";
    case "updating":return "Updating";
    case "recovering":return "Cleanup required";
    default:return "Active";
  }
}

export type PreviewOwnerControl={kind:"limit"|"storage"|"paused"|"stopping";buildProjectId:string};
export async function requestPreviewOwnerControl(command:OwnerPreviewCommand,signal?:AbortSignal) {
  const result=await fetch("/api/build/preview-sessions",{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(command),signal});
  const data=await result.json().catch(()=>null);
  if(!result.ok||data?.ok!==true)throw Error("Preview control was not confirmed.");
  return data as Record<string,unknown>;
}
export function parseOwnerPreviewUsage(value:Record<string,unknown>):OwnerPreviewUsage {
  const usage=parseRunnerOwnerPreviewUsage(value);
  if(!Number.isSafeInteger(value.unavailableSessions)||typeof value.unavailableSessions!=="number"||value.unavailableSessions<0)
    throw Error("Invalid preview session count");
  const raw=value.sessions as Record<string,unknown>[];
  const sessions=usage.sessions.map((session,index)=>{
    const title=raw[index]?.title;
    if(typeof title!=="string")throw Error("Invalid project title");
    return {...session,title:title.trim()||"Untitled project"};
  });
  return {...usage,storageMeasured:value.storageMeasured===true,sessions,unavailableSessions:value.unavailableSessions};
}
