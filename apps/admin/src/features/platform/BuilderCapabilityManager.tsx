import { useEffect, useState } from "react";
import "./builderBillingPlans.css";
import { adminApi } from "@/lib/adminApi";

type Switches=Record<string,boolean>;
type Configuration={schemaVersion:1;global:Switches;plans:Record<string,Switches>};
type Revision={id:string;configuration:Configuration};
type History=Revision & {publishedBy:string;createdAt:string};
type Report={active:Revision;history:History[];features:string[];plans:string[];publicationAllowed:boolean};
const path="/api/admin/builder-capabilities";
const labels:Record<string,string>={chat:"AI chat",website:"Website generation",image:"Image generation",video:"Video generation",full_stack:"Full-stack apps",database:"Database",publish:"Publishing",custom_domain:"Custom domains",team:"Team collaboration",advanced_deploy:"Advanced deployment",ai_edit:"AI editing",live_preview:"Live preview",remove_branding:"Remove ZoeBuild branding"};
const label=(key:string)=>labels[key]??key.replaceAll("_"," ");
export function BuilderCapabilityManager({apiOrigin}:{apiOrigin:string}) {
  const [report,setReport]=useState<Report|null>(null),[draft,setDraft]=useState<Configuration|null>(null);
  const [loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[message,setMessage]=useState("");
  const [refresh,setRefresh]=useState(0),[conflict,setConflict]=useState(false),[confirm,setConfirm]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();setLoading(true);setReport(null);setDraft(null);setConflict(false);setConfirm(false);
    void adminApi(apiOrigin).request<Report>(path,{method:"GET",cache:"no-store",signal:controller.signal}).then(data=>{
      if(!controller.signal.aborted){setReport(data);setDraft(data.active.configuration);}
    }).catch(()=>{if(!controller.signal.aborted)setMessage("Unable to load capability policy.");}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[apiOrigin,refresh]);
  const dirty=!!report&&!!draft&&report.features.some(f=>draft.global[f]!==report.active.configuration.global[f]||report.plans.some(p=>draft.plans[p][f]!==report.active.configuration.plans[p][f]));
  const canEdit=!!report?.publicationAllowed&&!loading&&!saving&&!conflict;
  function toggle(plan:string|null,feature:string,value:boolean){
    setConfirm(false);setDraft(old=>!old?old:plan===null?{...old,global:{...old.global,[feature]:value}}:{...old,plans:{...old.plans,[plan]:{...old.plans[plan],[feature]:value}}});
  }
  function reload(){setMessage("");setRefresh(n=>n+1);}
  async function publish(){
    if(!report||!draft||!dirty||!canEdit||!confirm)return;
    setSaving(true);setMessage("");
    try {
      const response=await adminApi(apiOrigin).raw(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedRevisionId:report.active.id,configuration:draft})});
      if(response.status===409){setConflict(true);setMessage("Another operator published a revision. Reload before making more changes.");return;}
      if(!response.ok)throw Error("Publication failed");
      setMessage("Published. Integrated admission routes use the new revision.");setRefresh(n=>n+1);
    }catch{setConflict(true);setMessage("Publication could not be confirmed. Reload to check the active revision before retrying.");}
    finally{setSaving(false);setConfirm(false);}
  }
  return <section className="builder-capability-admin" aria-label="Package capabilities">
    <div className="builder-capability-heading"><h2>Package capabilities</h2><button type="button" className="button button-secondary" disabled={loading||saving} onClick={reload}>Reload policy</button></div>
    <p>Global switches override package permissions. Enabling a capability does not bypass credits, provider readiness or server authorization. Only integrated routes enforce these switches today.</p>
    <p role="status">{loading?"Loading capability policy…":message}</p>
    {report&&draft&&<>
      <p><small>Active revision: <code>{report.active.id}</code>{!report.publicationAllowed&&" · Read only"}</small></p>
      <p className="builder-field-hint">For custom domains, enable the global Custom domains switch and the intended plan. Publish the policy to apply it. Provider configuration, a published project and domain verification are still required.</p>
      {report.features.includes("remove_branding")&&<p className="builder-field-hint">Free websites always show ZoeBuild attribution. Enable branding removal globally and for a paid package to exempt those sites. Publication gateway readiness is required.</p>}
      <div className="builder-plan-table builder-capability-table"><table><thead><tr><th scope="col">Feature</th><th scope="col">Global</th>{report.plans.map(p=><th scope="col" key={p}>{p}</th>)}</tr></thead><tbody>{report.features.map(f=><tr key={f} className={f==="custom_domain"?"builder-domain-row":undefined}><th scope="row">{label(f)}</th><td><input type="checkbox" aria-label={`Global ${label(f)}`} checked={draft.global[f]} disabled={!canEdit} onChange={e=>toggle(null,f,e.target.checked)}/></td>{report.plans.map(p=><td key={p}><input type="checkbox" aria-label={`${p} ${label(f)}`} checked={draft.plans[p][f]} disabled={!canEdit||!draft.global[f]||(f==="remove_branding"&&p==="free")} onChange={e=>toggle(p,f,e.target.checked)}/>{!draft.global[f]&&<small className="builder-capability-off">Blocked</small>}</td>)}</tr>)}</tbody></table></div>
      <div className="builder-capability-actions">
        <button type="button" className="button button-secondary" disabled={!canEdit||!dirty} onClick={()=>{setDraft(report.active.configuration);setConfirm(false);}}>Discard changes</button>
        <label><input type="checkbox" checked={confirm} disabled={!canEdit||!dirty} onChange={e=>setConfirm(e.target.checked)}/> Confirm publication</label>
        <button type="button" className="button button-secondary" disabled={!canEdit||!dirty||!confirm} onClick={()=>void publish()}>{saving?"Publishing…":"Publish capabilities"}</button>
      </div>
      <h2>Capability revision history</h2><p>Load a previous revision into the draft, then publish a new revision to restore it.</p>
      {report.history.map(r=><div className="builder-plan-revision builder-capability-history" key={r.id}><div><strong>{r.id===report.active.id?"Active revision":r.id}</strong><small>{new Date(r.createdAt).toLocaleString()} · {r.publishedBy}</small></div><button type="button" className="button button-secondary" disabled={!canEdit||r.id===report.active.id} onClick={()=>{setDraft(r.configuration);setConfirm(false);}}>Load revision</button></div>)}
    </>}
  </section>;
}
