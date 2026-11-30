import { useEffect, useState } from "react";
import { PageHeader, Panel } from "@/components/ui";
import { adminApi } from "@/lib/adminApi";
import "./adminCenters.css";

type Row = {service:string;name:string;configuration:string;gate:string;release:string;note:string;observedAt:number|null};
const serviceNames: Record<string,string> = {zoebuild:"ZoeBuild application", runner:"ZoeBuild Runner", "browser-build":"Public browser build settings", "preview-container":"Individual preview container", "image-build":"Image build arguments", workflow:"GitHub workflow", deployment:"Deployment operator"};
const states = ["enabled","disabled","blocked","scoped","unknown"];
const configs = ["enabled","disabled","unset","invalid","configured","unobserved"];
function parseRows(raw:unknown): Row[] {
  const data=raw as {ok?:unknown;flags?:unknown};
  if(!data || data.ok!==true || !Array.isArray(data.flags) || data.flags.length>160) throw new Error("Invalid flag report");
  const seen = new Set<string>();
  return data.flags.map(item=>{
    const row=item as Row;
    if (!row || !Object.prototype.hasOwnProperty.call(serviceNames,row.service) || typeof row.name!=="string" || !/^(?:NEXT_PUBLIC_)?(?:ZOEBUILD|RUNNER)_[A-Z0-9_]{1,100}$/.test(row.name) ||
        !states.includes(row.gate) || !configs.includes(row.configuration) || !["on","off","review"].includes(row.release) || typeof row.note!=="string" || row.note.length>400 ||
        !(row.observedAt===null || (Number.isSafeInteger(row.observedAt) && row.observedAt>0))) throw new Error("Invalid flag row");
    const key=`${row.service}:${row.name}`; if(seen.has(key))throw new Error("Duplicate flag"); seen.add(key);
    return {service:row.service,name:row.name,configuration:row.configuration,gate:row.gate,release:row.release,note:row.note,observedAt:row.observedAt};
  });
}
const label = (value:string) => value.charAt(0).toUpperCase()+value.slice(1);
export function AdminFeatureFlagsPage({apiOrigin}:{apiOrigin:string}) {
  const [rows,setRows]=useState<Row[]>([]), [error,setError]=useState(false), [pending,setPending]=useState(true), [refresh,setRefresh]=useState(0);
  const [query,setQuery]=useState(""), [filter,setFilter]=useState("all");
  useEffect(()=>{
    let active=true; let timer:ReturnType<typeof setTimeout>|undefined; let controller:AbortController|undefined;
    async function read(){
      controller=new AbortController(); const current=controller; const deadline=setTimeout(()=>current.abort(),10000);
      if(active)setPending(true);
      try {
        const response=await adminApi(apiOrigin).raw("/api/admin/zoebuild/feature-flags",{method:"GET",cache:"no-store",signal:current.signal,headers:{Accept:"application/json"}});
        if(!response.ok)throw new Error("Flag report unavailable");
        const result=parseRows(await response.json());
        if(active&&!current.signal.aborted){setRows(result);setError(false);}
      }catch{if(active){setRows([]);setError(true);}}
      finally{clearTimeout(deadline);if(active){setPending(false);timer=setTimeout(read,30000);}}
    }
    setRows([]);setError(false);void read();
    return()=>{active=false;controller?.abort();if(timer)clearTimeout(timer);};
  },[apiOrigin,refresh]);
  const visible=rows.filter(row=>(filter==="all"||row.gate===filter)&&`${row.name} ${serviceNames[row.service]}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="page-stack">
    <PageHeader eyebrow="Applications / ZoeBuild" title="Feature Flags" description="Read-only configuration from the running services. Gate status is not a runtime acceptance test." actions={<button type="button" className="button button-secondary" disabled={pending} onClick={()=>setRefresh(n=>n+1)}>{pending?"Checking…":"Refresh flags"}</button>}/>
    <Panel title="Configuration status" description="Unset and invalid values are shown separately. Scoped pilots, external workflow variables and unobserved services never become an assumed pass.">
      <div className="admin-flag-controls"><label>Search flags <input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Flag or service"/></label><label>Gate status <select value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">All statuses</option>{states.map(state=><option key={state} value={state}>{label(state)}</option>)}</select></label></div>
      <p aria-live="polite">{error?"Observation unavailable. No previous status is shown as current.":rows.length?`${rows.length} tracked settings · ${rows.filter(row=>row.gate==="enabled").length} enabled · ${rows.filter(row=>row.gate==="disabled").length} disabled · ${rows.filter(row=>row.gate==="blocked").length} blocked · ${rows.filter(row=>row.gate==="scoped").length} scoped · ${rows.filter(row=>row.gate==="unknown").length} unknown`:pending?"Reading observations…":"No observations."}</p>
      <p>On/off recommendations are the frozen release policy proposal, not live changes. Runtime settings require service replacement; public build settings require rebuilding. Credentials and scope identifiers are never displayed.</p>
    </Panel>
    {Object.entries(serviceNames).map(([service,title])=>{const group=visible.filter(row=>row.service===service);return group.length?<Panel key={service} title={title}>
      <div className="admin-flag-table"><table><thead><tr><th scope="col">Setting</th><th scope="col">Configured</th><th scope="col">Gate</th><th scope="col">Release target</th><th scope="col">Observed</th></tr></thead><tbody>{group.map(row=><tr key={`${row.service}:${row.name}`}><th scope="row"><code>{row.name}</code><small>{row.note}</small></th><td>{label(row.configuration)}</td><td><span className={`admin-flag-state admin-flag-${row.gate}`}>{label(row.gate)}</span></td><td>{label(row.release)}</td><td>{row.observedAt===null?"Not observed":new Date(row.observedAt).toLocaleTimeString()}</td></tr>)}</tbody></table></div>
    </Panel>:null;})}
    {!pending&&!error&&!visible.length?<p>No matching flags.</p>:null}
  </div>;
}
