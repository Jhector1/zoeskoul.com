"use client";
import {useEffect,useState} from "react";
import {ProjectDatabaseBrowser} from "./ProjectDatabaseBrowser";
import styles from "./SiteSettingsWorkspacePanel.module.css";
type Database={environment:"development"|"production";status:"allocated"|"provisioning"|"unverified"};
export function ProjectDatabaseOverview({projectId}:{projectId:string}){
 const [result,setResult]=useState<{projectId:string;databases:Database[]}|null>(null);
 const [failed,setFailed]=useState(false);const [revision,refresh]=useState(0);
 useEffect(()=>{const abort=new AbortController();setResult(null);setFailed(false);
  void fetch(`/api/build/projects/${encodeURIComponent(projectId)}/database-status`,{cache:"no-store",credentials:"same-origin",signal:abort.signal}).then(async r=>{const v=await r.json();if(!r.ok||v?.ok!==true||!Array.isArray(v.databases))throw Error();if(!abort.signal.aborted)setResult({projectId,databases:v.databases});}).catch(()=>{if(!abort.signal.aborted)setFailed(true);});return()=>abort.abort();},[projectId,revision]);
 const data=result?.projectId===projectId?result.databases:null;
 return <><h2>Databases</h2>{failed?<p role="alert">Database status could not be loaded. <button className={styles.control} type="button" onClick={()=>refresh(v=>v+1)}>Retry</button></p>:!data?<p role="status">Checking project databases…</p>:data.length===0?<p>No independent database allocation is recorded for this project.</p>:<><table className={styles.databaseTable}><thead><tr><th>Database</th><th>Environment</th><th>Status</th></tr></thead><tbody>{data.map(d=><tr key={d.environment}><td>PostgreSQL</td><td>{d.environment==="development"?"Development":"Production"}</td><td>{d.status==="allocated"?"Allocated":d.status==="provisioning"?"Provisioning":"Needs verification"}</td></tr>)}</tbody></table><p className={styles.note}>Allocation does not confirm live database connectivity. Production browsing requires an active published application.</p>{data.some(d=>d.status==="allocated")?<ProjectDatabaseBrowser key={projectId} projectId={projectId} developmentAvailable={data.some(d=>d.environment==="development"&&d.status==="allocated")} productionAvailable={data.some(d=>d.environment==="production"&&d.status==="allocated")}/>:null}</>}</>;
}
