"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {formatNativeStorageBytes as format,parseNativeStorageInventory} from "@/lib/billing/nativeStorageDisplay";
type Inventory=ReturnType<typeof parseNativeStorageInventory>;
export function NativeStorageInventoryDetails({onRefresh}:{onRefresh:()=>Promise<void>}){
 const [inventory,setInventory]=useState<Inventory|null>(null);
 const [loading,setLoading]=useState(false);
 const [error,setError]=useState("");
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>{const prior=active.current;active.current=null;prior?.abort();},[]);
 const load=useCallback(async()=>{
  active.current?.abort();const controller=new AbortController();active.current=controller;
  setLoading(true);setError("");setInventory(null);
  const timeout=window.setTimeout(()=>controller.abort(),30000);
  try{
   const response=await fetch("/api/billing/native-storage?inventory=1",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
   if(!response.ok)throw Error("unavailable");
   const result=parseNativeStorageInventory(await response.json());
   if(active.current===controller){setInventory(result);await onRefresh();}
  }catch{if(active.current===controller)setError("Storage breakdown is unavailable. Try again.");}
  finally{window.clearTimeout(timeout);if(active.current===controller){active.current=null;setLoading(false);}}
 },[onRefresh]);
 useEffect(()=>{void load();},[load]);
 return <div className="mt-3 space-y-2 border-t border-current/10 pt-2">
  <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-xs font-medium">Retained storage breakdown</h3><button type="button" disabled={loading} onClick={()=>void load()} className="min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs disabled:opacity-50">{loading?"Calculating…":inventory?"Refresh breakdown":"Show breakdown"}</button></div>
  <p className="text-xs opacity-70">Files include Trash. Preview workspaces and publication bundles are shown separately.</p>
  {error&&<p role="alert" className="text-xs">{error}</p>}
  {inventory&&<div className="space-y-2">
   <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{inventory.applicationDatabaseCoverage==="unavailable"?"Known subtotal":"Subtotal"}</span><span className="tabular-nums">{format(inventory.total)}</span></div>
   <ul className="space-y-2" aria-label="Retained storage by category">{inventory.rows.map(row=><li key={row.key} className="space-y-0.5"><div className="flex justify-between gap-2 text-xs"><span>{row.label}</span><span className="tabular-nums">{row.key==="applicationData"&&inventory.applicationDatabaseCoverage==="unavailable"?"Not measured":format(row.bytes)}</span></div>{!(row.key==="applicationData"&&inventory.applicationDatabaseCoverage==="unavailable")&&<progress className="h-1 w-full" aria-label={`${row.label} share of observed storage`} max={100} value={row.percent}/>}</li>)}</ul>
   <div className="flex justify-between gap-2 text-xs"><span>Published bundles</span><span>{inventory.publishedBytes===null?"Not measured":format(inventory.publishedBytes)}</span></div>
   <p className="text-xs opacity-70">Independent database bytes include indexes and database metadata when measured. Unmeasured data is excluded from the known total. Shared object keys counted once. Sorted largest first. Observed {new Date(inventory.observedAt).toLocaleString()}.</p>
  </div>}
 </div>;
}
