"use client";

import { useEffect, useRef, useState } from "react";
import ProjectMediaLibrary from "@/components/builder/ProjectMediaLibrary";
import {DeleteBuildProjectButton} from "@/components/builder/DeleteBuildProjectButton";
import {zoeBillingUrl} from "@/lib/build/zoeAiBillingAction";
import NativeStoragePanel from "../../billing/NativeStoragePanel";
import CommerceWorkspacePanel from "./CommerceWorkspacePanel";
import {ProjectDatabaseOverview} from "./ProjectDatabaseOverview";
import {ShopifySettingsConnection} from "./ShopifySettingsConnection";
import ProviderDirectory, { type ProviderDirectoryEntry } from "@/components/builder/ProviderDirectory";
import { PROVIDER_PRESENTATIONS, type ProviderDirectoryCategory } from "@/lib/integrations/providerDirectoryCatalog";
import { PrivateDeploymentHistory, PublishProjectButton, useProjectPublishing } from "@/components/builder/PublishProjectButton";
import styles from "./SiteSettingsWorkspacePanel.module.css";
import NativeSeoSettings from "./NativeSeoSettings";

export type Section =
  | "general"
  | "files"
  | "settings"
  | "commerce"
  | "payments"
  | "marketing"
  | "databases"
  | "seo"
  | "domains"
  | "integrations";

const SECTIONS: readonly { id: Section; title: string; description: string }[] = [
  { id: "general", title: "Overview", description: "Project information" },
  { id: "files", title: "Files", description: "Private files and media" },
  { id: "databases", title: "Databases", description: "Project databases and backend services" },
  { id: "commerce", title: "Store & commerce", description: "Products, cart and orders" },
  { id: "payments", title: "Payments", description: "Providers, webhooks and environments" },
  { id: "marketing", title: "Email & marketing", description: "Campaigns and email providers" },
  { id: "seo", title: "SEO & analytics", description: "Discoverability and measurement" },
  { id: "domains", title: "Domains & publishing", description: "Site addresses and release settings" },
  { id: "integrations", title: "Integrations", description: "Connected external services" },
  { id: "settings", title: "Settings", description: "Project preferences and danger zone" },
];

const DIRECTORY_CATEGORIES: readonly ProviderDirectoryCategory[] = ["commerce", "payments", "marketing", "databases", "seo"];
const CATEGORY_TITLES: Readonly<Record<ProviderDirectoryCategory, string>> = {
  commerce: "Store & commerce", payments: "Payments", marketing: "Email & marketing",
  databases: "Databases", seo: "SEO & analytics",
};

const MENU_ICONS: Record<Section,string> = {"general": "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z", "files": "M3 7h7l2 2h9v11H3z M3 7V5h7l2 2h8", "databases": "M4 6c0-2 4-3 8-3s8 1 8 3-4 3-8 3-8-1-8-3z M4 6v12c0 2 4 3 8 3s8-1 8-3V6 M4 12c0 2 4 3 8 3s8-1 8-3", "commerce": "M3 10l2-6h14l2 6 M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0 M5 13v8h14v-8 M10 21v-6h4v6", "payments": "M3 5h18v14H3z M3 10h18 M6 15h4", "marketing": "M3 5h18v14H3z M3 6l9 7 9-7", "seo": "M3 3v18h18 M7 15l4-5 4 3 5-7", "domains": "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M2 12h20 M12 2c-6 6-6 14 0 20 M12 2c6 6 6 14 0 20", "integrations": "M8 3v5 M16 3v5 M6 8h12v3a6 6 0 0 1-12 0z M12 17v4", "settings": "M9.5 3h5l.7 2.5 1.7 1 2.5-.7 2.5 4.4-1.8 1.8v2l1.8 1.8-2.5 4.4-2.5-.7-1.7 1-.7 2.5h-5l-.7-2.5-1.7-1-2.5.7-2.5-4.4 1.8-1.8v-2l-1.8-1.8 2.5-4.4 2.5.7 1.7-1L9.5 3z M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z"};
function MenuIcon({section}:{section:Section}) {return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={MENU_ICONS[section]}/></svg>;}

export default function SiteSettingsWorkspacePanel(props: {
  project: Readonly<{ buildProjectId: string; title: string; description: string|null; stackId: string | null }>;
  locale:string;
  projectActionsDisabled:boolean;
  onMetadataChange:(value:{title:string;description:string|null})=>void;
  commerceEnabled: boolean;
  shopifyConnectable:boolean;
  candidateHostname?: string | null;
  initialSection?: Section;
  onOpenCode?:()=>void;
}) {
  const [section, setSection] = useState<Section>(
    props.initialSection ?? (props.candidateHostname ? "commerce" : "general"),
  );
  const [directoryCategory,setDirectoryCategory]=useState<ProviderDirectoryCategory|null>(null);
  const selected = SECTIONS.find((entry) => entry.id === section)!;
  const contentRef = useRef<HTMLDivElement>(null);
  const navigate = (next: Section) => {
    setDirectoryCategory(null);
    setSection(next);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  };
  const resetContentScroll = () => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  };

  return (
    <div className={styles.root} aria-label="Project management">
      <nav className={styles.navigation} aria-label="Manage sections">
        <div className={styles.navTitle}>Manage</div>
        {SECTIONS.map((entry) => (
          <div key={entry.id} className={styles.navGroupEntry}>
            {entry.id==="general"||entry.id==="commerce"||entry.id==="seo"||entry.id==="settings"?<span className={styles.groupLabel}>{entry.id==="general"?"Project":entry.id==="commerce"?"Business":entry.id==="seo"?"Deployment":"Administration"}</span>:null}
          <button
            className={styles.navItem}
            data-active={section === entry.id ? "true" : "false"}
            type="button"
            onClick={() => navigate(entry.id)}
            aria-current={section === entry.id ? "page" : undefined}
          >
            <MenuIcon section={entry.id}/><strong>{entry.title}</strong>
          </button>
          </div>
        ))}
      </nav>
      <div className={styles.content} ref={contentRef}>
        {section === "general" ? (
          <section className={styles.page}>
            <h2>Overview</h2>

            <dl className={styles.details}>
              <div><dt>Project</dt><dd>{props.project.title}</dd></div>
              <div><dt>Framework</dt><dd>{props.project.stackId ?? "Not selected"}</dd></div>
              <div><dt>Store support</dt><dd>{props.commerceEnabled ? "Available" : "Not configured for this project"}</dd></div>
            </dl>
            <button type="button" className={styles.control} onClick={()=>navigate("settings")}>Edit project settings</button>
          </section>
        ) : section === "files" ? (
          <section className={styles.page} aria-label="Project files">
            <h2>Files</h2>
            <p className={styles.filesIntro}>Private project files and media. Application source remains in Code.</p>
            <div className={styles.storageSummary}><NativeStoragePanel projectId={props.project.buildProjectId}/></div>
            <ProjectMediaLibrary key={props.project.buildProjectId} buildProjectId={props.project.buildProjectId} context="manage" replacementBlocked={props.projectActionsDisabled}/>
          </section>
        ) : section === "settings" ? (
          <ProjectSettingsPanel key={props.project.buildProjectId} project={props.project} locale={props.locale} projectActionsDisabled={props.projectActionsDisabled} onMetadataChange={props.onMetadataChange} onDomains={()=>navigate("domains")}/>
        ) : section === "commerce" || section === "payments" ? (
          props.commerceEnabled ? (
            <CommerceWorkspacePanel
              key={`${section}:${props.project.buildProjectId}`}
              project={props.project}
              commerceEnabled={props.commerceEnabled}
              candidateHostname={props.candidateHostname}
              section={section}
              onNavigate={resetContentScroll}
              onIntegrations={()=>{navigate("integrations");setDirectoryCategory(section);}}
            />
          ) : (
            <section className={styles.page}>
              <h2>{selected.title}</h2>
              <div className={styles.resourceRow}>
                <MenuIcon section={section}/><div>{section==="commerce"&&props.shopifyConnectable?<ShopifySettingsConnection key={props.project.buildProjectId} projectId={props.project.buildProjectId} summary/>:<strong>{section==="commerce"?"Zoé Store":"Stripe"}</strong>}<p>Commerce is not enabled for this project.</p></div>
              </div>
              <button type="button" className={styles.control} onClick={()=>{navigate("integrations");setDirectoryCategory(section);}}>View integrations</button>
            </section>
          )
        ) : section === "integrations" ? (
          <section className={styles.page}>
            {directoryCategory?<>
              <button type="button" className={`${styles.control} ${styles.integrationBack}`} onClick={()=>{setDirectoryCategory(null);resetContentScroll();}}>← All integrations</button>
              {(directoryCategory==="commerce"||directoryCategory==="payments")&&props.commerceEnabled?<CommerceWorkspacePanel key={`${directoryCategory}:${props.project.buildProjectId}:directory`} project={props.project} commerceEnabled={props.commerceEnabled} candidateHostname={props.candidateHostname} section={directoryCategory} directory onNavigate={resetContentScroll}/>:<>
                {directoryCategory==="commerce"&&props.shopifyConnectable?<ShopifySettingsConnection key={props.project.buildProjectId} projectId={props.project.buildProjectId}/>:null}
                <ProviderDirectory compact title={CATEGORY_TITLES[directoryCategory]} description="Additional providers" entries={PROVIDER_PRESENTATIONS[directoryCategory].filter(provider=>!(directoryCategory==="commerce"&&props.shopifyConnectable&&provider.id==="shopify")).map((provider):ProviderDirectoryEntry=>({provider,status: "unavailable",note:"No authorized connection workflow available."}))} onOpen={()=>{}}/>
              </>}
            </>:<>
              <h2>Integrations</h2>
              <p>Browse and manage providers by category.</p>
              <div className={styles.integrationList}>{DIRECTORY_CATEGORIES.map(id=><button key={id} type="button" className={styles.resourceRow} onClick={()=>{setDirectoryCategory(id);resetContentScroll();}}><MenuIcon section={id}/><span>{CATEGORY_TITLES[id]}</span><span aria-hidden="true" className={styles.resourceStatus}>›</span></button>)}</div>
            </>}
          </section>
        ) : section === "databases" ? (
          <section className={styles.page}><ProjectDatabaseOverview projectId={props.project.buildProjectId}/><button type="button" className={styles.control} onClick={()=>{navigate("integrations");setDirectoryCategory("databases");}}>Database integrations</button></section>
        ) : section === "marketing" ? (
          <section className={styles.page}><h2>Email &amp; marketing</h2><div className={styles.resourceRow}><MenuIcon section="marketing"/><div><strong>Zoé Mail</strong><p>No email workspace connection verified.</p></div><span className={styles.resourceStatus}>Not configured</span></div><button type="button" className={styles.control} onClick={()=>{navigate("integrations");setDirectoryCategory("marketing");}}>Email integrations</button></section>
        ) : section === "seo" ? (
          <><NativeSeoSettings projectId={props.project.buildProjectId} hosted={props.project.stackId === "tanstack-start-v1"}/><section className={styles.page}><button type="button" className={styles.control} onClick={()=>{navigate("integrations");setDirectoryCategory("seo");}}>Analytics integrations</button></section></>
        ) : section === "domains" ? (
          <DomainsPublishingSettings locale={props.locale} projectId={props.project.buildProjectId} />
        ) : (
          <section className={styles.page}>
            <span className="zb-commerce-kicker">{selected.title}</span>
            <h2>{selected.title}</h2>
            <p>{selected.description} will be configured here when the corresponding secure backend integration is available.</p>
            <p className={styles.note}>Not configured — no connection workflow is available in this category yet.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function DomainsPublishingSettings({locale,projectId}:{locale:string;projectId:string}) {
  const {deployment, message, privateManagementAvailable, checking, publishing, publishBlockReason, history} = useProjectPublishing();
  return <section className={styles.page} aria-label="Domains and publishing">
    <h2>Domains &amp; publishing</h2>
    <div className={styles.publishCards}>
      <section className={styles.publishCard} aria-label="Website status">
        <h3>Website status</h3>
        <p role="status">{publishing ? "Publishing…" : checking ? "Checking deployment status…" : deployment ? `${history?.pending ? "Last committed" : "Committed"} · ${deployment.publishedVersion?`Version ${deployment.publishedVersion}`:`Source revision ${deployment.sourceVersion}`}` : privateManagementAvailable ? "Site unpublished" : "No confirmed deployment"}</p>
        {deployment?.publishedVersion ? <p>Source revision {deployment.sourceVersion}</p> : null}
        {message && !publishing && !checking && (history?.command || history?.pending || !deployment) ? <p role="status">{message}</p> : null}
        {history?.publishDenialCode && publishBlockReason ? <p role="status">{publishBlockReason}</p> : null}
        <div className={styles.publishActions}>
          {history?.publishDenialCode==="BUILDER_V1_FEATURE_NOT_INCLUDED" ? <a className="zb-project-published-link" href={zoeBillingUrl(locale,"billing")} target="_blank" rel="noopener noreferrer">Manage plan</a> : null}
          {deployment?.publicUrl ? <a className="zb-project-published-link" href={deployment.publicUrl} target="_blank" rel="noreferrer">View site</a> : null}
          {privateManagementAvailable ? <PublishProjectButton locale={locale}/> : null}
        </div>
      </section>
      <section className={styles.publishCard} aria-label="Domains">
        <h3>Domains</h3>
        <CustomDomainSettings projectId={projectId} locale={locale}/>
      </section>
      <section className={styles.publishCard} aria-label="Deployment history">
        <h3>Deployment history</h3>
        {privateManagementAvailable ? <>
          <PrivateDeploymentHistory />
        </> : <p>{checking ? "Checking release management availability…" : "Publishing management is unavailable for this project."}</p>}
      </section>
    </div>
  </section>;
}

type CustomDomainView={hostname:string;state:"pending"|"ready"|"error";providerStatus:string;sslStatus:string;errorCode:string|null;updatedAt:string;removalPending:boolean;dns:{cname:{type:"CNAME";name:string;value:string};ownership:{type:"TXT"|"CNAME";name:string;value:string}|null;certificateValidation:Array<{type:"TXT"|"CNAME";name:string;value:string}>}};
type CustomDomainDnsRecord={type:"TXT"|"CNAME";name:string;value:string};
type CustomDomainSettingsView={domains:CustomDomainView[];primaryHostname:string|null;preferredHostname:string|null;redirectEnabled:boolean};
function CustomDomainSettings({projectId,locale}:{projectId:string;locale:string}){
 const [settings,setSettings]=useState<CustomDomainSettingsView>({domains:[],primaryHostname:null,preferredHostname:null,redirectEnabled:true}),[hostname,setHostname]=useState("");
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[error,setError]=useState("");
 const [providerAvailable,setProviderAvailable]=useState(false),[connectAllowed,setConnectAllowed]=useState(false),[denialCode,setDenialCode]=useState<string|null>(null);
 const [selected,setSelected]=useState(""),[redirect,setRedirect]=useState(true);
 const endpoint=`/api/build/projects/${encodeURIComponent(projectId)}/custom-domain`;
 function accept(data:CustomDomainSettingsView){
  if(!Array.isArray(data.domains)||typeof data.redirectEnabled!=="boolean")throw Error("Domain settings response was incomplete. Reload the editor.");
  setSettings(data);setSelected(data.primaryHostname??data.domains.find(d=>d.state==="ready")?.hostname??"");setRedirect(data.redirectEnabled);
 }
 async function load(){
  setLoading(true);setError("");
  try{const response=await fetch(endpoint,{credentials:"same-origin",cache:"no-store"}),data=await response.json().catch(()=>null);if(!response.ok||data?.ok!==true)throw Error("Custom domain status could not be loaded.");accept(data);setProviderAvailable(data.providerAvailable===true);setConnectAllowed(data.connectAllowed===true);setDenialCode(typeof data.denialCode==="string"?data.denialCode:null);}catch(e){setError(e instanceof Error?e.message:"Custom domain status could not be loaded.");}
  finally{setLoading(false);}
 }
 useEffect(()=>{void load();},[projectId]);
 async function command(action:"connect"|"remove"|"reconcile"|"configure",target?:string){
  if(busy)return;if(action==="remove"&&!window.confirm(`Remove ${target}? Its DNS records will not be changed.`))return;
  setBusy(true);setError("");setMessage("");
  try{const response=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({action,...(action==="connect"?{hostname:target??hostname.trim().toLowerCase()}:action==="remove"?{hostname:target}:action==="configure"?{hostname:selected,redirectEnabled:redirect}:{})})}),data=await response.json().catch(()=>null);if(!response.ok||data?.ok!==true)throw Error(typeof data?.code==="string"?data.code:"Custom domain operation was not confirmed.");accept(data);if(action==="connect")setHostname("");setMessage(action==="connect"?"Domain saved. Add the DNS records below, then refresh status.":action==="remove"?"Domain removed. You can now remove its DNS records.":action==="configure"?"Primary domain settings saved. Routing changes take effect as authorization renews.":"Domain status refreshed.");}
  catch(e){setError(e instanceof Error?e.message:"Custom domain operation was not confirmed.");}
  finally{setBusy(false);}
 }
 if(loading)return <p role="status">Checking custom domain status…</p>;
 const {domains,primaryHostname,redirectEnabled}=settings,ready=domains.filter(d=>d.state==="ready");
 const counterpart=domains.length===1?(domains[0]!.hostname.startsWith("www.")?domains[0]!.hostname.slice(4):`www.${domains[0]!.hostname}`):"";
 return <div className={styles.settingsForm}>
  {!providerAvailable?<p role="status">Custom-domain provider activation is not available yet.</p>:null}
  {providerAvailable&&denialCode==="BUILDER_V1_FEATURE_NOT_INCLUDED"?<p><a href={zoeBillingUrl(locale,"billing")} target="_blank" rel="noopener noreferrer">Manage plan</a> to enable custom domains.</p>:null}
  {providerAvailable&&denialCode==="BUILDER_V1_ACCESS_UNAVAILABLE"?<p role="status">Your domain eligibility could not be confirmed. Refresh and try again.</p>:null}
  {domains.map(domain=><div key={domain.hostname} className={styles.settingsForm}>
   <p role="status"><strong>{domain.hostname}</strong> · {domain.state==="ready"?"Connected with active SSL":domain.state==="error"?"Provider reconciliation required":"Waiting for DNS or SSL validation"}{domain.hostname===primaryHostname?" · Primary":connectAllowed&&ready.length===2&&primaryHostname&&redirectEnabled?` · Redirects to ${primaryHostname}`:""}</p>
   <dl className={styles.details}><div><dt>Hostname</dt><dd>{domain.providerStatus}</dd></div><div><dt>SSL</dt><dd>{domain.sslStatus}</dd></div></dl>
   <p>Add or retain these records at your DNS provider. For an apex domain, use supported CNAME flattening or ALIAS/ANAME; if unavailable, use a subdomain or your DNS provider's HTTPS redirect service.</p>
   {[domain.dns.cname,domain.dns.ownership,...domain.dns.certificateValidation].filter((record):record is CustomDomainDnsRecord=>record!==null).map((record,index)=><code key={`${record.type}:${record.name}:${index}`}>{record.type} {record.name} → {record.value}</code>)}
   {domain.errorCode?<p role="alert">{domain.errorCode}</p>:null}
   <div className={styles.publishActions}>{domain.state==="error"&&!domain.removalPending?<button type="button" className={styles.control} disabled={busy||!providerAvailable||!connectAllowed} onClick={()=>void command("connect",domain.hostname)}>Retry connection</button>:null}<button type="button" className={styles.control} disabled={busy||!providerAvailable} onClick={()=>void command("remove",domain.hostname)}>{domain.removalPending?"Retry removal":"Remove domain"}</button></div>
  </div>)}
  {domains.length>0?<div className={styles.publishActions}><button type="button" className={styles.control} disabled={busy||!providerAvailable} onClick={()=>void command("reconcile")}>Refresh DNS and SSL status</button></div>:null}
  {domains.length===2?<div className={styles.settingsForm}>
   <label>Primary domain<select value={selected} onChange={event=>setSelected(event.target.value)} disabled={busy||!providerAvailable||!connectAllowed||ready.length!==2}><option value="" disabled>Choose a verified domain</option>{ready.map(d=><option key={d.hostname} value={d.hostname}>{d.hostname}</option>)}</select></label>
   <label><input type="checkbox" checked={redirect} onChange={event=>setRedirect(event.target.checked)} disabled={busy||!providerAvailable||!connectAllowed||ready.length!==2}/> Automatically redirect the alternative domain to the primary domain</label>
   <p>{ready.length!==2?"Both domains must have active SSL before redirects can be enabled.":redirect?"HTTPS page requests preserve the path and query string. API writes and WebSocket connections must use the primary address.":"Both verified addresses can serve the same application."}</p>
   <button type="button" className={styles.control} disabled={busy||!providerAvailable||!connectAllowed||ready.length!==2||!selected} onClick={()=>void command("configure")}>Save domain settings</button>
  </div>:null}
  {domains.length<2?<form className={styles.settingsForm} onSubmit={event=>{event.preventDefault();void command("connect");}}>
   <p>{counterpart?`Connect ${counterpart} as the alternative address.`:"Connect a domain you already own. ZoeBuild does not register or transfer domains."}</p>
   <label>Domain name<input type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" placeholder={counterpart||"www.example.com"} value={hostname} disabled={busy||!providerAvailable||!connectAllowed} onChange={event=>setHostname(event.target.value)} /></label>
   {counterpart?<button type="button" className={styles.control} disabled={busy||!providerAvailable||!connectAllowed} onClick={()=>setHostname(counterpart)}>Use {counterpart}</button>:null}
   <button type="submit" className={styles.control} disabled={busy||!providerAvailable||!connectAllowed||!hostname.trim()||!!counterpart&&hostname.trim().toLowerCase()!==counterpart}>{busy?"Connecting…":"Connect domain"}</button>
  </form>:null}
  {error?<p role="alert">{error}</p>:null}{message?<p role="status">{message}</p>:null}
 </div>;
}

function ProjectSettingsPanel({project,locale,projectActionsDisabled,onMetadataChange,onDomains}:{project:{buildProjectId:string;title:string;description:string|null};locale:string;projectActionsDisabled:boolean;onMetadataChange:(value:{title:string;description:string|null})=>void;onDomains:()=>void}){
  const [expected,setExpected]=useState({title:project.title,description:project.description});
  const [title,setTitle]=useState(project.title);
  const [description,setDescription]=useState(project.description??"");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const inFlight=useRef(false);
  const changed=title.trim()!==expected.title||(description.trim()||null)!==expected.description;
  // Do not overwrite a user's form when another tab changes project metadata.
  const stale=project.title!==expected.title||project.description!==expected.description;
  const applyMetadata=(value:{title:string;description:string|null})=>{setExpected(value);setTitle(value.title);setDescription(value.description??"");onMetadataChange(value);};
  async function reload(){
    if(inFlight.current)return;
    inFlight.current=true;setBusy(true);setError("");setNotice("");
    try{
      const response=await fetch(`/api/build/projects/${encodeURIComponent(project.buildProjectId)}`,{credentials:"same-origin",cache:"no-store"});
      const data=await response.json().catch(()=>null),current=data?.project;
      if(!response.ok||data?.ok!==true||current?.buildProjectId!==project.buildProjectId||typeof current.title!=="string"||(current.description!==null&&typeof current.description!=="string"))throw Error("Current project details could not be loaded.");
      applyMetadata({title:current.title,description:current.description});
    }catch(e){setError(e instanceof Error?e.message:"Current project details could not be loaded.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  async function save(){
    if(inFlight.current||projectActionsDisabled||stale||!changed||!title.trim())return;
    inFlight.current=true;setBusy(true);setError("");setNotice("");
    const next={title:title.trim(),description:description.trim()||null};
    try{
      const response=await fetch(`/api/build/projects/${encodeURIComponent(project.buildProjectId)}`,{method:"PATCH",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({expected,next})});
      const data=await response.json().catch(()=>null);
      if(!response.ok||data?.ok!==true||data.projectId!==project.buildProjectId||data.title!==next.title||data.description!==next.description)throw Error(typeof data?.message==="string"?data.message:"Project settings could not be confirmed. Refresh before retrying.");
      applyMetadata(next);setNotice("Project settings saved.");
    }catch(e){setError(e instanceof Error?e.message:"Project settings could not be confirmed.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  return <section className={styles.page} aria-label="Project settings">
    <h2>Settings</h2><p>Manage project preferences and lifecycle.</p>
    <section className={styles.settingsGroup}>
      <h3>General</h3>
      <form className={styles.settingsForm} onSubmit={e=>{e.preventDefault();void save();}}>
        <label>Project name<input value={title} maxLength={100} required disabled={busy} onChange={e=>setTitle(e.target.value)}/></label>
        <label>Description<textarea value={description} maxLength={2000} rows={3} disabled={busy} onChange={e=>setDescription(e.target.value)}/></label>
        {error?<p role="alert">{error}</p>:null}{notice?<p role="status">{notice}</p>:null}
        <div className={styles.settingsRow}><button type="submit" className={styles.control} disabled={busy||projectActionsDisabled||stale||!changed||!title.trim()}>Save changes</button><button type="button" className={styles.control} disabled={busy} onClick={()=>{if(!changed||window.confirm("Discard unsaved project settings?"))void reload();}}>{stale?"Load current details":"Refresh details"}</button></div>
      </form>
    </section>
    <section className={styles.settingsGroup} aria-label="Danger zone">
      <h3 className={styles.danger}>Danger zone</h3>
      <div className={styles.settingsRow}><div><strong>Unpublish project</strong><p>Manage the active release without deleting saved source.</p></div><button type="button" className={styles.control} onClick={onDomains}>Publishing settings</button></div>
      <div className={styles.settingsRow}><div><strong>Delete project</strong><p>Queue permanent project retirement. Active work, financial records and external resources may block deletion.</p></div><DeleteBuildProjectButton buildProjectId={project.buildProjectId} title={project.title} disabled={projectActionsDisabled||busy||stale} returnPath={`/${encodeURIComponent(locale)}/projects`}/></div>
    </section>
  </section>;
}
