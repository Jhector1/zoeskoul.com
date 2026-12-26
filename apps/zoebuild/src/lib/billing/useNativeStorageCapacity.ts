"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {parseNativeStorageCapacity,type NativeStorageCapacity} from "./nativeStorageDisplay";
export function useNativeStorageCapacity(refreshKey?:string|number,enabled=true){
 const [snapshot,setSnapshot]=useState<NativeStorageCapacity|null>(null);
 const [loading,setLoading]=useState(true);
 const [error,setError]=useState("");
 const active=useRef<AbortController|null>(null);
 const reload=useCallback(async()=>{
  active.current?.abort();const controller=new AbortController();active.current=controller;setLoading(true);
  const timeout=window.setTimeout(()=>controller.abort(),15000);
  try{
   const response=await fetch("/api/billing/native-storage",{credentials:"same-origin",cache:"no-store",signal:controller.signal});
   if(!response.ok)throw Error("Storage information is temporarily unavailable.");
   const value=parseNativeStorageCapacity(await response.json());
   if(active.current!==controller)return;setSnapshot(value);setError("");
  }catch{if(active.current!==controller)return;setSnapshot(null);setError("Storage information is temporarily unavailable. Refresh to try again.");}
  finally{window.clearTimeout(timeout);if(active.current===controller){active.current=null;setLoading(false);}}
 },[]);
 useEffect(()=>{if(!enabled)return;void reload();const refresh=()=>{if(document.visibilityState==="visible")void reload();};
  window.addEventListener("focus",refresh);const timer=window.setInterval(refresh,60000);
  return()=>{const prior=active.current;active.current=null;prior?.abort();window.removeEventListener("focus",refresh);window.clearInterval(timer);};},[reload,refreshKey,enabled]);
 return {snapshot,loading,error,reload};
}
