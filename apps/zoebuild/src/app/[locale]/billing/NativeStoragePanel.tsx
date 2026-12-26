"use client";
import {useEffect,useState} from "react";
import {ZOE_MEDIA_UPDATED} from "@/components/builder/useZoeProjectMediaExplorer";
import {PreviewStorage} from "./PreviewStorage";
import {NativeStorageInventoryDetails} from "./NativeStorageInventoryDetails";
import {ZoeFileAction} from "@/components/builder/ZoeFileAction";
import {ZoeBuildSkeleton} from "@/components/builder/ZoeBuildSkeleton";
import {useNativeStorageCapacity} from "@/lib/billing/useNativeStorageCapacity";
import {measurementLabels,formatNativeStorageBytes as format,nativeStoragePercent,nativeStorageWarning} from "@/lib/billing/nativeStorageDisplay";
export default function NativeStoragePanel({projectId}:{projectId:string}){
 const {snapshot,loading,error,reload}=useNativeStorageCapacity();
 const [expanded,setExpanded]=useState(false);
 const [revision,setRevision]=useState(0);
 const warning=nativeStorageWarning(snapshot);
 useEffect(()=>{const refresh=(event:Event)=>{if(event instanceof CustomEvent&&event.detail?.buildProjectId===projectId)void reload();};window.addEventListener(ZOE_MEDIA_UPDATED,refresh);return()=>window.removeEventListener(ZOE_MEDIA_UPDATED,refresh);},[projectId,reload]);
 const [recovering,setRecovering]=useState(false);
 const [recoveryMessage,setRecoveryMessage]=useState("");
 async function recover(){
  if(recovering)return;setRecovering(true);setRecoveryMessage("");
  try{
   const response=await fetch("/api/billing/native-storage/reclaim",{method:"POST",credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw Error("unavailable");
   const result=await response.json();
   if(typeof result.reclaimedBytes!=="string"||!/^\d+$/.test(result.reclaimedBytes)||!Number.isSafeInteger(result.failedObjects)||result.failedObjects<0)throw Error("invalid");
   setRecoveryMessage(`${format(result.reclaimedBytes)} recovered from superseded uploads.${result.failedObjects?" Some uploads remain charged until recovery can be verified.":""} You can check again for another batch.`);
  }catch{setRecoveryMessage("Storage recovery could not be confirmed. Refresh usage or try again.");}
  finally{await reload();setRecovering(false);}
 }
 return <section id="native-storage" aria-labelledby="native-storage-heading" className="space-y-1 border-t border-current/15 scroll-mt-4">
  <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 id="native-storage-heading" className="text-xs font-normal">Account storage</h2></div><ZoeFileAction label="Refresh storage" icon="refresh" disabled={loading} onClick={()=>{setRevision(n=>n+1);void reload();}}/></div>
  {loading&&!snapshot&&<div role="status" aria-label="Loading storage"><ZoeBuildSkeleton/></div>}
  {error&&<p role="alert" className="text-sm">{error}</p>}
  {snapshot&&<><div className="flex flex-wrap items-baseline justify-between gap-2 text-sm"><span className="text-sm font-normal tabular-nums">{snapshot.unverified?.length?"Known usage and holds · ":""}{format(snapshot.committed)} / {format(snapshot.limit)}</span><span className="text-xs opacity-70">{snapshot.unverified?.length?"Free capacity unconfirmed":format(snapshot.remaining)+" free"}</span></div>
   {!!snapshot.unverified?.length&&<p role="status">Usage for {snapshot.unverified.join(" and ")} needs verification. New allocations are paused while automatic reconciliation is pending.</p>}
   {snapshot.measurements&&<dl className="grid gap-1 text-xs">
    {(Object.keys(measurementLabels) as (keyof typeof measurementLabels)[]).map(key=>{
      const sample=snapshot.measurements?.[key],pending=snapshot.unverified?.includes(key);
      return <div key={key} className="flex flex-wrap justify-between gap-2">
        <dt>{measurementLabels[key]}</dt><dd className="tabular-nums">
        {sample?.bytes==null?"Not measured":format(sample.bytes)}
        {sample?.pending&&sample.pending!=="0"?" + "+format(sample.pending)+" reserved":""}
        {pending?" · Incomplete":""}
        {sample?.observedAt&&<time dateTime={sample.observedAt}> · {key==="publications"?"Last settlement":"Observed"} {new Date(sample.observedAt).toLocaleString()}</time>}
        </dd></div>;
    })}
   </dl>}
   <progress className="h-1 w-full" aria-label="Native storage used and reserved" max={100} value={nativeStoragePercent(snapshot)}/>

   <p className="text-xs opacity-70">Based on last confirmed usage and reservations. Open Manage storage to refresh measurements.</p>
   {warning&&<div role="status" className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm"><strong>{warning}</strong><p className="mt-1">Additional storage purchases and retained-history cleanup are not available yet. Open Manage storage to recover unused uploads, or contact support.</p></div>}
   <details onToggle={e=>setExpanded(e.currentTarget.open)} className="border-t border-current/10 pt-1 text-xs"><summary className="cursor-pointer font-normal">Manage storage</summary>
   <dl className="grid gap-2 text-sm sm:grid-cols-4">{([['Included',snapshot.included],['Extra capacity',snapshot.purchased],['Used',snapshot.used],['Reserved',snapshot.reserved]] as const).map(([label,value])=><div key={label}><dt className="opacity-70">{label}</dt><dd className="font-normal tabular-nums">{format(value)}</dd></div>)}</dl>
   <div className="mt-2 space-y-1"><button type="button" disabled={recovering} onClick={()=>void recover()} className="min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs font-normal disabled:opacity-50">{recovering?"Checking storage…":"Recover unused uploads"}</button><p className="text-xs opacity-70">Recover unused uploads in small batches. Saved revisions and unverified uploads stay protected.</p></div>
   {expanded&&<div key={revision}>
    <PreviewStorage onRefresh={reload}/>
    <NativeStorageInventoryDetails onRefresh={reload}/>
   </div>}
   </details>
   {recoveryMessage&&<p role="status" className="text-xs">{recoveryMessage}</p>}
  </>}
 </section>;
}
