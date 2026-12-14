"use client";

import { useEffect, useRef, useState } from "react";
import {ZOE_MEDIA_UPDATED} from "@/components/builder/useZoeProjectMediaExplorer";
import ProjectMediaLibrary from "@/components/builder/ProjectMediaLibrary";
import {ZoeFileAction} from "@/components/builder/ZoeFileAction";
import {DeleteBuildProjectButton} from "@/components/builder/DeleteBuildProjectButton";
import {useNativeStorageCapacity} from "@/lib/billing/useNativeStorageCapacity";
import {formatNativeStorageBytes,nativeStoragePercent} from "@/lib/billing/nativeStorageDisplay";
import CommerceWorkspacePanel from "./CommerceWorkspacePanel";
import {ShopifySettingsConnection} from "./ShopifySettingsConnection";
import ProviderDirectory, { type ProviderDirectoryEntry } from "@/components/builder/ProviderDirectory";
import { PROVIDER_PRESENTATIONS, type ProviderDirectoryCategory } from "@/lib/integrations/providerDirectoryCatalog";
import { PrivateDeploymentHistory, useProjectPublishing } from "@/components/builder/PublishProjectButton";
import styles from "./SiteSettingsWorkspacePanel.module.css";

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

export default function SiteSettingsWorkspacePanel(props: {
  project: Readonly<{ buildProjectId: string; title: string; description: string|null; stackId: string | null }>;
  locale:string;
  autoApply:boolean;
  preferencesDisabled:boolean;
  onAutoApplyChange:(value:boolean)=>void;
  projectActionsDisabled:boolean;
  onMetadataChange:(value:{title:string;description:string|null})=>void;
  commerceEnabled: boolean;
  shopifyConnectable:boolean;
  candidateHostname?: string | null;
  initialSection?: Section;
}) {
  const [section, setSection] = useState<Section>(
    props.initialSection ?? (props.candidateHostname ? "commerce" : "general"),
  );
  const selected = SECTIONS.find((entry) => entry.id === section)!;
  const contentRef = useRef<HTMLDivElement>(null);
  const navigate = (next: Section) => {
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
            <strong>{entry.title}</strong>
            <small>{entry.description}</small>
          </button>
          </div>
        ))}
      </nav>
      <div className={styles.content} ref={contentRef}>
        {section === "general" ? (
          <section className={styles.page}>
            <span className="zb-commerce-kicker">Project</span>
            <h2>Overview</h2>
            <p>Manage your project and its connected services from one place.</p>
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
            <ProjectStorageSummary locale={props.locale} projectId={props.project.buildProjectId}/>
            <ProjectMediaLibrary key={props.project.buildProjectId} buildProjectId={props.project.buildProjectId} context="manage"/>
          </section>
        ) : section === "settings" ? (
          <ProjectSettingsPanel key={props.project.buildProjectId} project={props.project} locale={props.locale} autoApply={props.autoApply} preferencesDisabled={props.preferencesDisabled} onAutoApplyChange={props.onAutoApplyChange} projectActionsDisabled={props.projectActionsDisabled} onMetadataChange={props.onMetadataChange} onDomains={()=>navigate("domains")}/>
        ) : section === "commerce" || section === "payments" ? (
          props.commerceEnabled ? (
            <CommerceWorkspacePanel
              key={`${section}:${props.project.buildProjectId}`}
              project={props.project}
              commerceEnabled={props.commerceEnabled}
              candidateHostname={props.candidateHostname}
              section={section}
              onNavigate={resetContentScroll}
            />
          ) : section==="commerce"&&props.shopifyConnectable ? (
            <section className={styles.page}>
              <h2>Connect a commerce backend</h2>
              <p>Authorize Shopify before generating your storefront. This does not enable Zoé Store, publish your website, or allocate an application database.</p>
              <ShopifySettingsConnection key={props.project.buildProjectId} projectId={props.project.buildProjectId}/>
            </section>
          ) : (
            <section className={styles.page}>
              <div className="zb-commerce-candidate" role="status">
                <strong>Commerce is not enabled</strong>
                <p>Commerce is available when enabled in this React project's specification. No store or payment connection has been created for this project.</p>
              </div>
              <ProviderDirectory
                title={selected.title}
                description="These providers are not available for the current project's stack."
                entries={PROVIDER_PRESENTATIONS[section].map((provider): ProviderDirectoryEntry => ({
                  provider, status: "unavailable", note: "Enable a supported commerce project first.",
                }))}
                onOpen={() => { /* No commerce stack to authorize. */ }}
              />
            </section>
          )
        ) : section === "integrations" ? (
          <section className={styles.page}>
            <ProviderDirectory
              title="Integrations"
              description="Browse integrations by capability. Configuration and secrets remain in their owning settings category."
              entries={DIRECTORY_CATEGORIES.map((id): ProviderDirectoryEntry => ({
                provider: { id, name: CATEGORY_TITLES[id], description: `Browse ${CATEGORY_TITLES[id].toLowerCase()} providers.`, initials: id === "databases" ? "DB" : id === "marketing" ? "@" : id === "commerce" ? "Z" : id === "payments" ? "$" : "A" },
                status: "browse",
              }))}
              onOpen={(id) => { if (DIRECTORY_CATEGORIES.includes(id as ProviderDirectoryCategory)) navigate(id as ProviderDirectoryCategory); }}
              actionLabel="Browse"
            />
          </section>
        ) : section === "marketing" || section === "seo" || section === "databases" ? (
          <section className={styles.page}>
            <ProviderDirectory
              title={selected.title}
              description="Explore supported service categories. Connections become available only after an authorized backend connector is implemented and configured."
              entries={PROVIDER_PRESENTATIONS[section].map((provider): ProviderDirectoryEntry => ({
                provider,
                status: "unavailable",
                note: "Connector not configured in ZoeBuild yet.",
              }))}
              onOpen={() => { /* Disabled until a backend-owned connection flow exists. */ }}
            />
          </section>
        ) : section === "domains" ? (
          <DomainsPublishingSettings />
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

function DomainsPublishingSettings() {
  const {deployment, message, privateManagementAvailable, checking, publishing, managing, publishBlocked, publishBlockReason, publish} = useProjectPublishing();
  const busy = publishing || managing;
  return <section className={styles.page} aria-label="Domains and publishing">
    <span className="zb-commerce-kicker">Domains &amp; publishing</span>
    <h2>Domains &amp; publishing</h2>
    <p>Manage your published website and retained releases.</p>
    <div className={styles.publishCards}>
      <section className={styles.publishCard} aria-label="Website status">
        <h3>Website status</h3>
        <p role="status">{publishing ? "Publishing…" : checking ? "Checking deployment status…" : deployment ? `${deployment.publicUrl ? "Published" : "Committed deployment"} · Version ${deployment.sourceVersion}` : privateManagementAvailable ? "Site unpublished" : "No confirmed deployment"}</p>
        {message ? <p role="status">{message}</p> : null}
        <div className={styles.publishActions}>
          {deployment?.publicUrl ? <a className="zb-project-published-link" href={deployment.publicUrl} target="_blank" rel="noreferrer">View site</a> : null}
          {privateManagementAvailable ? <button type="button" className="zb-project-publish-button" disabled={busy || checking || publishBlocked} title={publishBlockReason??undefined} onClick={()=>void publish()}>{publishing ? "Publishing…" : "Publish"}</button> : null}
        </div>
      </section>
      <section className={styles.publishCard} aria-label="Domains">
        <h3>Domains</h3>
        <p>Custom domains are not configured yet. No domain registration or DNS changes are available here.</p>
      </section>
      <section className={styles.publishCard} aria-label="Deployment history">
        <h3>Deployment history</h3>
        {privateManagementAvailable ? <>
          <p>Review retained releases. Restore, republish and unpublish require verified production hosting support.</p>
          <PrivateDeploymentHistory />
        </> : <p>{checking ? "Checking release management availability…" : "Publishing management is unavailable for this project."}</p>}
      </section>
    </div>
  </section>;
}

function ProjectStorageSummary({locale,projectId}:{locale:string;projectId:string}) {
  const {snapshot,loading,error,reload}=useNativeStorageCapacity();
  useEffect(()=>{const refresh=(event:Event)=>{if(event instanceof CustomEvent&&event.detail?.buildProjectId===projectId)void reload();};window.addEventListener(ZOE_MEDIA_UPDATED,refresh);return()=>window.removeEventListener(ZOE_MEDIA_UPDATED,refresh);},[projectId,reload]);
  return <div className={styles.storageSummary}>
    <div className={styles.settingsRow}><strong>Account storage</strong><div className={styles.storageActions}><a href={`/${encodeURIComponent(locale)}/billing#native-storage`}>Manage storage</a><ZoeFileAction label="Refresh storage" icon="refresh" disabled={loading} onClick={()=>void reload()}/></div></div>
    {snapshot?<><div>{formatNativeStorageBytes(snapshot.used)} used · {formatNativeStorageBytes(snapshot.reserved)} reserved · {formatNativeStorageBytes(snapshot.limit)} allowance</div><progress aria-label="Account storage including reservations" value={nativeStoragePercent(snapshot)} max={100}/></>:<p role="status">{loading?"Loading storage…":error}</p>}
  </div>;
}

function ProjectSettingsPanel({project,locale,autoApply,preferencesDisabled,onAutoApplyChange,projectActionsDisabled,onMetadataChange,onDomains}:{project:{buildProjectId:string;title:string;description:string|null};locale:string;autoApply:boolean;preferencesDisabled:boolean;onAutoApplyChange:(value:boolean)=>void;projectActionsDisabled:boolean;onMetadataChange:(value:{title:string;description:string|null})=>void;onDomains:()=>void}){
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
    <section className={styles.settingsGroup}>
      <h3>Development</h3>
      <label className={styles.settingsRow}><span>Auto-apply verified changes</span><input type="checkbox" checked={autoApply} disabled={preferencesDisabled} onChange={e=>onAutoApplyChange(e.target.checked)}/></label>
      <p>Uses the same generation preference as the editor. Applies only to future authorized requests.</p>
    </section>
    <section className={styles.settingsGroup} aria-label="Danger zone">
      <h3 className={styles.danger}>Danger zone</h3>
      <div className={styles.settingsRow}><div><strong>Unpublish project</strong><p>Manage the active release without deleting saved source.</p></div><button type="button" className={styles.control} onClick={onDomains}>Publishing settings</button></div>
      <div className={styles.settingsRow}><div><strong>Delete project</strong><p>Queue permanent project retirement. Active work, financial records and external resources may block deletion.</p></div><DeleteBuildProjectButton buildProjectId={project.buildProjectId} title={project.title} disabled={projectActionsDisabled||busy||stale} returnPath={`/${encodeURIComponent(locale)}/projects`}/></div>
    </section>
  </section>;
}
