"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const messages = {
  preparing: "Preparing a platform update. You can keep working.",
  draining: "Securing active development sessions.",
  updating: "Updating platform services.",
  verifying: "Verifying platform services and reconnecting previews.",
  completed: "ZoeBuild has been updated.",
  restored: "The previous platform version has been restored.",
  cancelled: "The platform update was cancelled before maintenance.",
  attention: "The platform update needs attention. Keep this tab open.",
  recovering: "Restoring platform services.",
} as const;
type Phase=keyof typeof messages;
type Status={schema:1;updateId:string;phase:Phase;updatedAt:string};
const active=(p:Phase)=>["preparing","draining","updating","verifying","recovering","attention"].includes(p);
const MaintenanceContext=createContext(false);
export const useZoeBuildMaintenancePreviewPause=()=>useContext(MaintenanceContext);
function readStatus(value:unknown):Status|null {
  if(!value||typeof value!=="object")return null;
  const v=value as Partial<Status>;
  if(v.schema!==1||typeof v.updateId!=="string"||!(/^[0-9a-f]{16}$/.test(v.updateId))||typeof v.phase!=="string"||!Object.hasOwn(messages,v.phase)||typeof v.updatedAt!=="string")return null;
  const age=Date.now()-Date.parse(v.updatedAt);
  if(!Number.isFinite(age)||age< -120000||age>(active(v.phase)?30*60_000:2*60_000))return null;
  return v as Status;
}
/** Informational status is not an admission authority. A failed status read
 * must never permanently disable the editor or fake a completed deployment. */
export function ZoeBuildMaintenanceProvider({apiOrigin,children}:{apiOrigin:string;children:ReactNode}){
  const [status,setStatus]=useState<Status|null>(null);
  const [uncertain,setUncertain]=useState(false);
  const [dismissed,setDismissed]=useState<string|null>(null);
  useEffect(()=>{
    let disposed=false,timer:ReturnType<typeof setTimeout>|undefined,controller:AbortController|undefined;
    let last:Status|null=null;
    const poll=async()=>{
      controller=new AbortController();const deadline=setTimeout(()=>controller?.abort(),5000);
      try{
        const response=await fetch(new URL("/api/zoebuild/maintenance",apiOrigin),{cache:"no-store",credentials:"omit",signal:controller.signal});
        if(!response.ok)throw new Error("status unavailable");
        const next=readStatus(await response.json());
        if(!disposed){setStatus(next);setUncertain(!next&&!!last&&active(last.phase));}
        if(next)last=next;
      }catch{if(!disposed){setStatus(null);setUncertain(!!last&&active(last.phase));}}
      finally{clearTimeout(deadline);if(!disposed)timer=setTimeout(poll,last&&active(last.phase)?4000+Math.random()*2000:15000+Math.random()*10000);}
    };
    void poll();return()=>{disposed=true;controller?.abort();clearTimeout(timer);};
  },[apiOrigin]);
  const pause=!!status&&active(status.phase)&&status.phase!=="preparing";
  const key=status?`${status.updateId}:${status.phase}`:"unknown";
  const visible=(!!status||uncertain)&&dismissed!==key;
  return <MaintenanceContext.Provider value={pause}>
    {children}
    {visible&&<aside role="status" aria-live="polite" className="zb-maintenance-notice">
      {status&&active(status.phase)&&status.phase!=="attention"&&<svg viewBox="0 0 72 54" fill="none" aria-hidden="true" focusable="false"><g transform="translate(25 27)"><g className="zb-gear-large"><polygon points="13.735,-3.680 14.056,-2.151 17.881,-2.069 17.881,2.069 14.056,2.151 13.735,3.680 13.249,5.165 16.520,7.149 14.451,10.732 11.098,8.891 10.055,10.055 8.891,11.098 10.732,14.451 7.149,16.520 5.165,13.249 3.680,13.735 2.151,14.056 2.069,17.881 -2.069,17.881 -2.151,14.056 -3.680,13.735 -5.165,13.249 -7.149,16.520 -10.732,14.451 -8.891,11.098 -10.055,10.055 -11.098,8.891 -14.451,10.732 -16.520,7.149 -13.249,5.165 -13.735,3.680 -14.056,2.151 -17.881,2.069 -17.881,-2.069 -14.056,-2.151 -13.735,-3.680 -13.249,-5.165 -16.520,-7.149 -14.451,-10.732 -11.098,-8.891 -10.055,-10.055 -8.891,-11.098 -10.732,-14.451 -7.149,-16.520 -5.165,-13.249 -3.680,-13.735 -2.151,-14.056 -2.069,-17.881 2.069,-17.881 2.151,-14.056 3.680,-13.735 5.165,-13.249 7.149,-16.520 10.732,-14.451 8.891,-11.098 10.055,-10.055 11.098,-8.891 14.451,-10.732 16.520,-7.149 13.249,-5.165"/><circle r="7.2"/></g></g><g transform="translate(52 16)"><g className="zb-gear-small"><polygon points="8.758,-3.628 9.235,-2.141 11.821,-2.063 11.821,2.063 9.235,2.141 8.758,3.628 8.044,5.017 9.818,6.900 6.900,9.818 5.017,8.044 3.628,8.758 2.141,9.235 2.063,11.821 -2.063,11.821 -2.141,9.235 -3.628,8.758 -5.017,8.044 -6.900,9.818 -9.818,6.900 -8.044,5.017 -8.758,3.628 -9.235,2.141 -11.821,2.063 -11.821,-2.063 -9.235,-2.141 -8.758,-3.628 -8.044,-5.017 -9.818,-6.900 -6.900,-9.818 -5.017,-8.044 -3.628,-8.758 -2.141,-9.235 -2.063,-11.821 2.063,-11.821 2.141,-9.235 3.628,-8.758 5.017,-8.044 6.900,-9.818 9.818,-6.900 8.044,-5.017"/><circle r="4.8"/></g></g></svg>}
      <div><strong>{status&&active(status.phase)?"ZoeBuild is updating":uncertain?"Update status unavailable":"Platform update"}</strong>
        <div>{status?messages[status.phase]:"The last update status could not be confirmed."}</div>
        {(pause||uncertain)&&<div>Keep this tab open to protect unsaved work.</div>}
      </div>
      {(!pause||uncertain)&&<button type="button" aria-label="Dismiss update notice" onClick={()=>setDismissed(key)}>×</button>}
    </aside>}
  </MaintenanceContext.Provider>;
}
