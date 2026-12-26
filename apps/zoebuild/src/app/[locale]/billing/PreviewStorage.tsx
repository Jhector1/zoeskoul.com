"use client";
import {useEffect,useState} from "react";
import {parseOwnerPreviewUsage,previewSessionCanStop,previewSessionLabel,requestPreviewOwnerControl,type OwnerPreviewSession,type OwnerPreviewUsage} from "@/lib/build/previewOwnerSessions";
import {formatNativeStorageBytes as format} from "@/lib/billing/nativeStorageDisplay";

export function PreviewStorage({onRefresh}:{onRefresh:()=>Promise<void>}){
 const [usage,setUsage]=useState<OwnerPreviewUsage|null>(null);
 const [busy,setBusy]=useState(true);
 const [error,setError]=useState("");
 const [revision,setRevision]=useState(0);
 useEffect(()=>{
   const controller=new AbortController();
   setBusy(true);setUsage(null);
   void requestPreviewOwnerControl({action:"list"},controller.signal).then(parseOwnerPreviewUsage).then(async data=>{
     if(controller.signal.aborted)return;
     setUsage(data);
     await onRefresh();
   }).catch(()=>{if(!controller.signal.aborted)setError("Preview usage unavailable. Last confirmed charges are retained.");})
     .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
   return ()=>controller.abort();
 },[revision,onRefresh]);
 async function stop(s:OwnerPreviewSession){
   setBusy(true);setError("");
   try{await requestPreviewOwnerControl({action:"stop",buildProjectId:s.buildProjectId,previewId:s.previewId});}
   catch{setError("Cleanup could not be confirmed. The workspace remains charged until reclaimed.");}
   finally{setRevision(n=>n+1);}
 }
 const known=usage?.storageMeasured&&!usage.unavailableSessions&&usage.sessions.every(s=>s.storageBytes!=null);
 const active=usage?.sessions.filter(s=>s.state!=="recovering"&&s.state!=="idle").length;
 return <section className="mt-3 space-y-2 border-t border-current/10 pt-2" aria-label="Preview storage">
  <div className="flex items-center justify-between"><h3>Preview workspaces</h3>
   <button type="button" disabled={busy} onClick={()=>{setError("");setRevision(n=>n+1);}}>Refresh previews</button></div>
  {busy&&<p role="status">Checking previews…</p>}
  {error&&<p role="alert">{error}</p>}
  {usage&&<>
   <p>{active} active · {usage.sessions.length} retained (including active) · {known?format(String(usage.sessions.reduce((sum,s)=>sum+s.storageBytes!,0))):"Storage unavailable"}</p>
   <p>Execution limit {usage.limit} · {usage.pendingStarts} starting · {usage.otherSessions} other sessions</p>
   {usage.unavailableSessions>0&&<p>{usage.unavailableSessions} additional sessions unavailable</p>}
   {usage.sessions.map(s=>{
    const inactive=s.state==="recovering"||s.state==="idle";
    return <div className="flex flex-wrap justify-between gap-2" key={s.previewId}>
     <span>{s.title} · {inactive?"Inactive · cleanup pending":previewSessionLabel(s.state)} · {s.storageBytes==null?"Unmeasured":format(String(s.storageBytes))}</span>
     <button type="button" disabled={busy||!previewSessionCanStop(s.state)} onClick={()=>void stop(s)}>
      {inactive?"Delete retained preview":"Stop preview"}</button>
    </div>;
   })}
   <p className="opacity-70">Stopping removes the preview workspace after cleanup. Saved project files and deployments stay available.</p>
  </>}
 </section>;
}
