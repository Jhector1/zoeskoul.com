"use client";

import { createContext, useContext, useEffect, useState, useRef, type ReactNode } from "react";

import { emptyMaintenanceObservation, maintenanceActive as active, maintenanceMessages as messages, maintenancePresentation, maintenanceProgressMessage, observeMaintenanceStatus } from "./zoeBuildMaintenanceStatus";

const MaintenanceContext=createContext(false);
export const useZoeBuildMaintenancePreviewPause=()=>useContext(MaintenanceContext);
/** Mounted once in the root ZoeBuild provider, above all page layouts.
 * Keep the workspace mounted; only the existing preview admission wait reacts
 * to the informational projection. Never reload or replay a customer request. */
export function ZoeBuildMaintenanceProvider({apiOrigin,children}:{apiOrigin:string;children:ReactNode}){
  const [observation,setObservation]=useState(emptyMaintenanceObservation);
  const [dismissed,setDismissed]=useState<string|null>(null);
  useEffect(()=>{
    setObservation(emptyMaintenanceObservation);setDismissed(null);
    return observeMaintenanceStatus(apiOrigin,setObservation);
  },[apiOrigin]);
  const {status,uncertainUpdateId}=observation;
  const uncertain=uncertainUpdateId!==null;
  const {pause,key,visible,dismissible}=maintenancePresentation(observation,dismissed);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const element=dialog.current;
    if(pause&&visible&&element&&!element.open)element.showModal();
    else if(element?.open)element.close();
    return ()=>{if(element?.open)element.close();};
  },[pause,visible]);
  useEffect(()=>{
    if(!visible||!key||!(status?.phase==="completed"||status?.phase==="restored"))return;
    const timer=window.setTimeout(()=>setDismissed(key),6000);
    return ()=>window.clearTimeout(timer);
  },[key,visible,status?.phase]);
  const success=status?.phase==="completed"||status?.phase==="restored";
  const warning=uncertain||status?.phase==="attention";
  const title=success?(status?.phase==="restored"?"ZoeBuild is back online":"ZoeBuild is up to date"):warning?"Platform update needs attention":status?.phase==="preparing"?"Preparing update":status?.phase==="verifying"?"Reconnecting to ZoeBuild":status&&active(status.phase)?"ZoeBuild is updating":"Platform update";
  const progress=status?.progress;
  const content=<>
      {warning?<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3 22 20H2z M12 9v5 M12 17h.01" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/></svg>:success?<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6" strokeLinecap="round"/></svg>:null}
      {status&&active(status.phase)&&status.phase!=="attention"&&<svg viewBox="0 0 72 54" fill="none" aria-hidden="true" focusable="false"><g transform="translate(25 27)"><g className="zb-gear-large"><polygon points="13.735,-3.680 14.056,-2.151 17.881,-2.069 17.881,2.069 14.056,2.151 13.735,3.680 13.249,5.165 16.520,7.149 14.451,10.732 11.098,8.891 10.055,10.055 8.891,11.098 10.732,14.451 7.149,16.520 5.165,13.249 3.680,13.735 2.151,14.056 2.069,17.881 -2.069,17.881 -2.151,14.056 -3.680,13.735 -5.165,13.249 -7.149,16.520 -10.732,14.451 -8.891,11.098 -10.055,10.055 -11.098,8.891 -14.451,10.732 -16.520,7.149 -13.249,5.165 -13.735,3.680 -14.056,2.151 -17.881,2.069 -17.881,-2.069 -14.056,-2.151 -13.735,-3.680 -13.249,-5.165 -16.520,-7.149 -14.451,-10.732 -11.098,-8.891 -10.055,-10.055 -8.891,-11.098 -10.732,-14.451 -7.149,-16.520 -5.165,-13.249 -3.680,-13.735 -2.151,-14.056 -2.069,-17.881 2.069,-17.881 2.151,-14.056 3.680,-13.735 5.165,-13.249 7.149,-16.520 10.732,-14.451 8.891,-11.098 10.055,-10.055 11.098,-8.891 14.451,-10.732 16.520,-7.149 13.249,-5.165"/><circle r="7.2"/></g></g><g transform="translate(52 16)"><g className="zb-gear-small"><polygon points="8.758,-3.628 9.235,-2.141 11.821,-2.063 11.821,2.063 9.235,2.141 8.758,3.628 8.044,5.017 9.818,6.900 6.900,9.818 5.017,8.044 3.628,8.758 2.141,9.235 2.063,11.821 -2.063,11.821 -2.141,9.235 -3.628,8.758 -5.017,8.044 -6.900,9.818 -9.818,6.900 -8.044,5.017 -8.758,3.628 -9.235,2.141 -11.821,2.063 -11.821,-2.063 -9.235,-2.141 -8.758,-3.628 -8.044,-5.017 -9.818,-6.900 -6.900,-9.818 -5.017,-8.044 -3.628,-8.758 -2.141,-9.235 -2.063,-11.821 2.063,-11.821 2.141,-9.235 3.628,-8.758 5.017,-8.044 6.900,-9.818 9.818,-6.900 8.044,-5.017"/><circle r="4.8"/></g></g></svg>}
      <div><strong>{title}</strong>
        <div>{status?messages[status.phase]:"The last update status could not be confirmed."}</div>
        {status&&progress!==undefined&&<div className="zb-maintenance-progress">
          <div className="zb-maintenance-progress-label"><span>{maintenanceProgressMessage(status)}</span><span>{progress}%</span></div>
          <progress aria-label="Platform update milestone progress" value={progress} max={100}/>
        </div>}
        {pause&&<div>Reconnection is automatic when services are ready.</div>}
      </div>
      {dismissible&&<button type="button" aria-label="Dismiss update notice" onClick={()=>setDismissed(key)}>×</button>}
  </>;
  return <MaintenanceContext.Provider value={pause}>
    {children}
    <dialog ref={dialog} className="zb-maintenance-overlay" data-phase={status?.phase??"unknown"} aria-label={title} onCancel={event=>event.preventDefault()}>
      {pause&&visible&&<div className="zb-maintenance-notice" role="status" aria-live="polite">{content}</div>}
    </dialog>
    {!pause&&visible&&<aside role="status" aria-live="polite" className="zb-maintenance-notice" data-phase={status?.phase??"unknown"}>{content}</aside>}
  </MaintenanceContext.Provider>;
}
