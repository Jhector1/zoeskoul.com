import {useEffect,useState} from "react";
import "./builderBillingPlans.css";
import {adminApi} from "@/lib/adminApi";
import {capabilityAvailabilityChanged,capabilityDraftChanged,initializeCapabilityAvailability,loadCapabilityRevision,updateCapabilityAvailability,validateCapabilityReport,type Availability,type Configuration,type Report} from "./builderCapabilityDraft";

const path="/api/admin/builder-capabilities";
export function BuilderCapabilityManager({apiOrigin}:{apiOrigin:string}){
 const [report,setReport]=useState<Report|null>(null),[draft,setDraft]=useState<Configuration|null>(null);
 const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[message,setMessage]=useState("");
 const [refresh,setRefresh]=useState(0),[conflict,setConflict]=useState(false),[confirm,setConfirm]=useState(false);
 useEffect(()=>{
  const controller=new AbortController();setLoading(true);setReport(null);setDraft(null);setConflict(false);setConfirm(false);
  void adminApi(apiOrigin).request<Report>(path,{method:"GET",cache:"no-store",signal:controller.signal}).then(value=>{
   const data=validateCapabilityReport(value);
   if(!controller.signal.aborted){setReport(data);setDraft(data.active.configuration);}
  }).catch(()=>{if(!controller.signal.aborted)setMessage("Unable to load capability policy. Reload after the compatible release is active.");}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[apiOrigin,refresh]);
 const dirty=!!report&&!!draft&&capabilityDraftChanged(report,draft);
 const availabilityDirty=!!report&&!!draft&&capabilityAvailabilityChanged(report,draft);
 const canEdit=!!report?.publicationAllowed&&!loading&&!saving&&!conflict;
 const canEditAvailability=canEdit&&report?.availabilityPublicationAllowed===true;
 const canPublish=canEdit&&dirty&&(!availabilityDirty||canEditAvailability);
 function toggle(plan:string|null,feature:string,value:boolean){
  setConfirm(false);setDraft(old=>!old?old:plan===null?{...old,global:{...old.global,[feature]:value}}:{...old,plans:{...old.plans,[plan]:{...old.plans[plan],[feature]:value}}});
 }
 function initialize(){
  if(!report||!canEditAvailability)return;
  setConfirm(false);setDraft(old=>old?initializeCapabilityAvailability(report,old):old);
 }
 function changeAvailability(feature:string,value:Availability){
  if(!report||!canEditAvailability)return;
  setConfirm(false);setDraft(old=>old?updateCapabilityAvailability(report,old,feature,value):old);
 }
 function reload(){setMessage("");setRefresh(n=>n+1);}
 async function publish(){
  if(!report||!draft||!dirty||!canEdit||!confirm||!canPublish)return;
  setSaving(true);setMessage("");
  try{
   const response=await adminApi(apiOrigin).raw(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedRevisionId:report.active.id,configuration:draft})});
   if(response.status===409){setConflict(true);setMessage("Another operator published a revision. Reload before making more changes.");return;}
   if(response.status===403){setConflict(true);setMessage("Publication is not authorized. Reload to check deployment and policy readiness.");return;}
   if(!response.ok)throw Error("Publication failed");
   setMessage("Published. Integrated admission routes and plan cards use the new revision.");setRefresh(n=>n+1);
  }catch{setConflict(true);setMessage("Publication could not be confirmed. Reload to check the active revision before retrying.");}
  finally{setSaving(false);setConfirm(false);}
 }
 return <section className="builder-capability-admin" aria-label="Package capabilities">
  <div className="builder-capability-heading"><h2>Package capabilities</h2><button type="button" className="button button-secondary" disabled={loading||saving} onClick={reload}>Reload policy</button></div>
  <p>Availability controls whether a feature is offered or coming soon. Global and package switches control access. Credits, ownership, provider readiness and server authorization still apply.</p>
  <p role="status">{loading?"Loading capability policy…":message}</p>
  {report&&draft&&<>
   <p><small>Active revision: <code>{report.active.id}</code>{!report.publicationAllowed&&" · Read only"}</small></p>
   {!report.availabilityPublicationAllowed&&<p className="builder-field-hint" role="status">Availability publication is waiting for the compatible platform release. Existing global and package switches remain under their usual policy authorization.</p>}
   {!report.active.configuration.availability&&<div className="builder-capability-notice">
    <div><strong>Initialize feature availability</strong><p>Review the server-provided starting states and publish them as a new policy revision. Do not mark an unfinished integration available.</p></div>
    {!draft.availability&&<button type="button" className="button button-secondary" disabled={!canEditAvailability} onClick={initialize}>Review initial states</button>}
   </div>}
   {report.features.includes("remove_branding")&&<p className="builder-field-hint">Free websites always show ZoeBuild attribution. Branding removal is controlled by the existing global and paid-package switches.</p>}
   <div className="builder-plan-table builder-capability-table">
    <table>
     <thead><tr><th scope="col">Feature</th><th scope="col">Availability</th><th scope="col">Global</th>{report.plans.map(p=><th scope="col" key={p}>{p}</th>)}</tr></thead>
     <tbody>{report.featureRows.map(({key:f,label,availabilityControlled})=>{
      const state=draft.availability?.[f];
      return <tr key={f}>
       <th scope="row">{label}</th>
       <td className="builder-availability-cell">{availabilityControlled?<select aria-label={`${label} availability`} value={state??""} disabled={!canEditAvailability||!draft.availability} onChange={e=>changeAvailability(f,e.target.value as Availability)}>
        {!state&&<option value="">Not configured</option>}<option value="available">Available</option><option value="planned">Coming soon</option>
       </select>:<span className="builder-capability-off">Plan controlled</span>}</td>
       <td><input type="checkbox" aria-label={`Global ${label}`} checked={draft.global[f]} disabled={!canEdit} onChange={e=>toggle(null,f,e.target.checked)}/></td>
       {report.plans.map(p=><td key={p}>
        <input type="checkbox" aria-label={`${p} ${label}`} checked={draft.plans[p][f]} disabled={!canEdit||!draft.global[f]||(f==="remove_branding"&&p==="free")} onChange={e=>toggle(p,f,e.target.checked)}/>
        {!draft.global[f]&&<small className="builder-capability-off">Blocked</small>}
       </td>)}
      </tr>;
     })}</tbody>
    </table>
   </div>
   <div className="builder-capability-actions">
    <button type="button" className="button button-secondary" disabled={!canEdit||!dirty} onClick={()=>{setDraft(report.active.configuration);setConfirm(false);}}>Discard changes</button>
    <label><input type="checkbox" checked={confirm} disabled={!canPublish} onChange={e=>setConfirm(e.target.checked)}/> Confirm publication</label>
    <button type="button" className="button button-secondary" disabled={!canPublish||!confirm} onClick={()=>void publish()}>{saving?"Publishing…":"Publish capabilities"}</button>
   </div>
   <h2>Capability revision history</h2><p>Load previous settings into a draft. Publication creates a new audited revision without rewriting history.</p>
   {report.history.map(r=><div className="builder-plan-revision builder-capability-history" key={r.id}><div><strong>{r.id===report.active.id?"Active revision":r.id}</strong><small>{new Date(r.createdAt).toLocaleString()} · {r.publishedBy}</small></div><button type="button" className="button button-secondary" disabled={!canEdit||r.id===report.active.id} onClick={()=>{setDraft(loadCapabilityRevision(report,r));setConfirm(false);}}>Load revision</button></div>)}
  </>}
 </section>;
}
