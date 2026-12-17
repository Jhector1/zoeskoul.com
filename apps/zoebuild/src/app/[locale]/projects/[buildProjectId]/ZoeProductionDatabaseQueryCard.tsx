"use client";
import {useEffect,useRef,useState} from "react";
import {formatZoeDatabaseRecordQuery,type ZoeProductionQueryCard} from "@/lib/build/zoeDatabaseRecordQuery";
import type {DatabaseBrowserResult} from "@/lib/build/projectDatabaseBrowserContract";

/** A saved query is not a saved result. Only a fresh, explicitly requested
 * browser read can populate this transient card; never auto-run old history. */
export default function ZoeProductionDatabaseQueryCard({card}:Readonly<{card:ZoeProductionQueryCard}>){
 const [data,setData]=useState<string|null>(null),[pending,setPending]=useState(false),[error,setError]=useState(false);
 const active=useRef<AbortController|null>(null);
 const {projectId,command}=card;
 const cancel=()=>{active.current?.abort();active.current=null;setData(null);setPending(false);setError(false);};
 useEffect(()=>{
  const hide=()=>{if(document.visibilityState==="hidden")cancel();};
  document.addEventListener("visibilitychange",hide);window.addEventListener("pagehide",cancel);
  return()=>{document.removeEventListener("visibilitychange",hide);window.removeEventListener("pagehide",cancel);active.current?.abort();active.current=null;};
 },[]);
 async function load(){
  if(active.current)return;
  setData(null);setError(false);setPending(true);
  const controller=new AbortController();active.current=controller;
  try{
   const response=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/database-browser`,{method:"POST",credentials:"same-origin",cache:"no-store",signal:controller.signal,headers:{"Content-Type":"application/json"},body:JSON.stringify({environment:"production",request:{action:"rows",table:command.table,offset:0,...(command.query?{query:command.query}:{})}})});
   if(!response.ok)throw Error("DATABASE_QUERY_UNAVAILABLE");
   const payload=await response.json() as {ok?:unknown;result?:DatabaseBrowserResult};
   const text=payload?.ok===true&&payload.result?formatZoeDatabaseRecordQuery(command,payload.result):null;
   if(!text)throw Error("DATABASE_QUERY_UNAVAILABLE");
   if(active.current===controller&&!controller.signal.aborted)setData(text);
  }catch{if(active.current===controller&&!controller.signal.aborted)setError(true);}
  finally{if(active.current===controller){active.current=null;setPending(false);}}
 }
 return <section className="rounded-md border border-current/10 px-3 py-2 text-xs space-y-2 min-w-0" aria-label="Production database query">
  <p className="font-medium">Production · Read only</p>
  <p className="break-words">Table: {command.table} · Up to {command.limit} records</p>
  {command.query?<pre className="whitespace-pre-wrap break-all opacity-75">{JSON.stringify(command.query,null,2)}</pre>:null}
  <p className="opacity-75">Read current published data. Results are not saved in chat.</p>
  <div className="flex flex-wrap gap-2">
   <button type="button" className="rounded-md border border-current/20 px-2.5 py-1.5 hover:bg-current/5 disabled:opacity-50" disabled={pending} onClick={()=>void load()}>{pending?"Reading…":data?"Refresh records":"View live records"}</button>
   {data||pending?<button type="button" className="rounded-md border border-current/20 px-2.5 py-1.5" onClick={cancel}>{pending?"Cancel":"Hide records"}</button>:null}
  </div>
  {error?<p role="alert">The production query could not be confirmed. Check the published application, table and access. No records were changed.</p>:null}
  {data?<pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs" aria-label="Current production record previews">{data.replace(/\n```text\n/,"\n").replace(/```$/ ,"")}</pre>:null}
 </section>;
}
