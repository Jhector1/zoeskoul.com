"use client";
import {useEffect,useState} from "react";
import {ProjectDatabaseBrowser} from "./ProjectDatabaseBrowser";
import {selectedDatabaseEnvironment,type DatabaseAllocation,type DatabaseEnvironment} from "./projectDatabaseEnvironment";
import styles from "./SiteSettingsWorkspacePanel.module.css";

export function ProjectDatabaseOverview({projectId}:{projectId:string}){
 const [result,setResult]=useState<{projectId:string;databases:DatabaseAllocation[]}|null>(null);
 const [failed,setFailed]=useState(false);
 const [revision,refresh]=useState(0);
 const [selection,setSelection]=useState<{projectId:string;environment:DatabaseEnvironment}|null>(null);
 useEffect(()=>{
  const abort=new AbortController();
  setResult(null);setFailed(false);
  void fetch(`/api/build/projects/${encodeURIComponent(projectId)}/database-status`,{cache:"no-store",credentials:"same-origin",signal:abort.signal})
   .then(async r=>{const v=await r.json();if(!r.ok||v?.ok!==true||!Array.isArray(v.databases))throw Error();if(!abort.signal.aborted)setResult({projectId,databases:v.databases});})
   .catch(()=>{if(!abort.signal.aborted)setFailed(true);});
  return()=>abort.abort();
 },[projectId,revision]);
 const data=result?.projectId===projectId?result.databases:null;
 const environment=selectedDatabaseEnvironment(data??[],selection?.projectId===projectId?selection.environment:null);
 const developmentAvailable=data?.some(d=>d.environment==="development"&&d.status==="allocated")??false;
 const productionAvailable=data?.some(d=>d.environment==="production"&&d.status==="allocated")??false;
 return <section className={styles.databaseOverview} aria-label="Project databases">
  <h2>Databases</h2>
  {failed?<p role="alert">Database status could not be loaded. <button className={styles.control} type="button" onClick={()=>refresh(v=>v+1)}>Retry</button></p>
   :!data?<p role="status">Checking project databases…</p>
   :data.length===0?<p>No independent database allocation is recorded for this project.</p>
   :<>
    <div className={styles.dbAllocationCard}>
     <table className={`${styles.databaseTable} ${styles.dbAllocationTable}`} aria-label="Database allocations">
      <thead><tr><th scope="col">Database</th><th scope="col">Environment</th><th scope="col">Status</th></tr></thead>
      <tbody>{data.map(d=><tr key={d.environment} data-selected={environment===d.environment} aria-current={environment===d.environment?"true":undefined}>
       <td>PostgreSQL</td>
       <td>{d.environment==="development"?"Development":"Production"}</td>
       <td><span className={styles.dbAllocationStatus} data-status={d.status}>{d.status==="allocated"?"Allocated":d.status==="provisioning"?"Provisioning":"Needs verification"}</span></td>
      </tr>)}</tbody>
     </table>
    </div>
    <p className={styles.dbHelp}>Allocated does not confirm connectivity. Production requires an active publication.</p>
    {environment?<ProjectDatabaseBrowser key={projectId} projectId={projectId} environment={environment}
     developmentAvailable={developmentAvailable} productionAvailable={productionAvailable}
     onEnvironmentChange={next=>setSelection({projectId,environment:next})}/>:null}
   </>}
 </section>;
}
