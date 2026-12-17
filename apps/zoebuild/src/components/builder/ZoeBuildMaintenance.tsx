"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

import { emptyMaintenanceObservation, maintenanceActive as active, maintenanceMessages as messages, maintenancePresentation, observeMaintenanceStatus } from "./zoeBuildMaintenanceStatus";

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
  return <MaintenanceContext.Provider value={pause}>
    {children}
    {visible&&<aside role="status" aria-live="polite" className="zb-maintenance-notice" data-phase={status?.phase??"unknown"}>
      {status&&active(status.phase)&&status.phase!=="attention"&&<svg viewBox="0 0 72 54" fill="none" aria-hidden="true" focusable="false"><g transform="translate(25 27)"><g className="zb-gear-large"><polygon points="13.735,-3.680 14.056,-2.151 17.881,-2.069 17.881,2.069 14.056,2.151 13.735,3.680 13.249,5.165 16.520,7.149 14.451,10.732 11.098,8.891 10.055,10.055 8.891,11.098 10.732,14.451 7.149,16.520 5.165,13.249 3.680,13.735 2.151,14.056 2.069,17.881 -2.069,17.881 -2.151,14.056 -3.680,13.735 -5.165,13.249 -7.149,16.520 -10.732,14.451 -8.891,11.098 -10.055,10.055 -11.098,8.891 -14.451,10.732 -16.520,7.149 -13.249,5.165 -13.735,3.680 -14.056,2.151 -17.881,2.069 -17.881,-2.069 -14.056,-2.151 -13.735,-3.680 -13.249,-5.165 -16.520,-7.149 -14.451,-10.732 -11.098,-8.891 -10.055,-10.055 -8.891,-11.098 -10.732,-14.451 -7.149,-16.520 -5.165,-13.249 -3.680,-13.735 -2.151,-14.056 -2.069,-17.881 2.069,-17.881 2.151,-14.056 3.680,-13.735 5.165,-13.249 7.149,-16.520 10.732,-14.451 8.891,-11.098 10.055,-10.055 11.098,-8.891 14.451,-10.732 16.520,-7.149 13.249,-5.165"/><circle r="7.2"/></g></g><g transform="translate(52 16)"><g className="zb-gear-small"><polygon points="8.758,-3.628 9.235,-2.141 11.821,-2.063 11.821,2.063 9.235,2.141 8.758,3.628 8.044,5.017 9.818,6.900 6.900,9.818 5.017,8.044 3.628,8.758 2.141,9.235 2.063,11.821 -2.063,11.821 -2.141,9.235 -3.628,8.758 -5.017,8.044 -6.900,9.818 -9.818,6.900 -8.044,5.017 -8.758,3.628 -9.235,2.141 -11.821,2.063 -11.821,-2.063 -9.235,-2.141 -8.758,-3.628 -8.044,-5.017 -9.818,-6.900 -6.900,-9.818 -5.017,-8.044 -3.628,-8.758 -2.141,-9.235 -2.063,-11.821 2.063,-11.821 2.141,-9.235 3.628,-8.758 5.017,-8.044 6.900,-9.818 9.818,-6.900 8.044,-5.017"/><circle r="4.8"/></g></g></svg>}
      <div><strong>{status&&active(status.phase)?"ZoeBuild is updating":uncertain?"Update status unavailable":"Platform update"}</strong>
        <div>{status?messages[status.phase]:"The last update status could not be confirmed."}</div>
        {(pause||uncertain)&&<div>Keep this tab open. Reconnection is automatic when services are ready.</div>}
      </div>
      {dismissible&&<button type="button" aria-label="Dismiss update notice" onClick={()=>setDismissed(key)}>×</button>}
    </aside>}
  </MaintenanceContext.Provider>;
}
