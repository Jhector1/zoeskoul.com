"use client";
import {useEffect,useState} from "react";
import ShopifyConnectionPanel from "./ShopifyConnectionPanel";
import {type CommerceRouteObservation} from "@/lib/commerce/shopifyPreviewRouting";

type Connection=Readonly<{provider:string;environment:"test"|"live";status:string;storefrontConfigured?:boolean}>;
export function ShopifySettingsConnection({projectId}:Readonly<{projectId:string}>) {
  const [revision,refresh]=useState(0);
  const [snapshot,setSnapshot]=useState<{available:boolean;storePresent:boolean;connections:Connection[];routes:CommerceRouteObservation[]}|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const abort=new AbortController();setFailed(false);
    void fetch(`/api/build/projects/${encodeURIComponent(projectId)}/commerce/providers`,{credentials:"same-origin",cache:"no-store",signal:abort.signal})
      .then(async response=>{
        const data=await response.json();
        if(!response.ok||data?.ok!==true)throw Error("Connection status unavailable.");
        if(data.store===null){if(!abort.signal.aborted)setSnapshot({available:data.shopifyOAuthConfigured===true,storePresent:false,connections:[],routes:[]});return;}
        if(!Array.isArray(data?.store?.connections)||data.store.connections.some((c:unknown)=>!c||typeof c!=="object"||!("provider" in c)||typeof c.provider!=="string"||!("environment" in c)||(c.environment!=="test"&&c.environment!=="live")||!("status" in c)||typeof c.status!=="string"))throw Error("Connection status unavailable.");
        if(!Array.isArray(data.store.routes)||data.store.routes.some((r:unknown)=>!r||typeof r!=="object"||!("provider" in r)||typeof r.provider!=="string"||!("environment" in r)||typeof r.environment!=="string"||!("capability" in r)||typeof r.capability!=="string"||!("connected" in r)||typeof r.connected!=="boolean"))throw Error("Routing status unavailable.");
        if(!abort.signal.aborted)setSnapshot({available:data.shopifyOAuthConfigured===true,storePresent:true,connections:data.store.connections,routes:data.store.routes});
      }).catch(()=>{if(!abort.signal.aborted)setFailed(true);});
    return ()=>abort.abort();
  },[projectId,revision]);
  useEffect(()=>{
    const refreshOnFocus=()=>refresh(n=>n+1);
    window.addEventListener("focus",refreshOnFocus);
    return ()=>window.removeEventListener("focus",refreshOnFocus);
  },[]);
  if(!snapshot)return <div className="rounded-lg border border-current/15 p-3 text-xs" role="status">{failed?<>Shopify connection status unavailable. <button type="button" onClick={()=>refresh(n=>n+1)} className="underline">Retry</button></>:"Checking Shopify connection…"}</div>;
  return <ShopifyConnectionPanel buildProjectId={projectId} available={snapshot.available} connections={snapshot.connections} routes={snapshot.routes} onChanged={()=>refresh(n=>n+1)}/>;
}
