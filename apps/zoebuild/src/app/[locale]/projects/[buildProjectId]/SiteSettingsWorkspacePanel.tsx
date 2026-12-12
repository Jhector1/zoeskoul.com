"use client";

import { useRef, useState } from "react";
import CommerceWorkspacePanel from "./CommerceWorkspacePanel";
import {ShopifySettingsConnection} from "./ShopifySettingsConnection";
import ProviderDirectory, { type ProviderDirectoryEntry } from "@/components/builder/ProviderDirectory";
import { PROVIDER_PRESENTATIONS, type ProviderDirectoryCategory } from "@/lib/integrations/providerDirectoryCatalog";
import { PrivateDeploymentHistory, useProjectPublishing } from "@/components/builder/PublishProjectButton";
import styles from "./SiteSettingsWorkspacePanel.module.css";

export type Section =
  | "general"
  | "commerce"
  | "payments"
  | "marketing"
  | "databases"
  | "seo"
  | "domains"
  | "integrations";

const SECTIONS: readonly { id: Section; title: string; description: string }[] = [
  { id: "general", title: "General", description: "Project information" },
  { id: "commerce", title: "Store & commerce", description: "Products, cart and orders" },
  { id: "payments", title: "Payments", description: "Providers, webhooks and environments" },
  { id: "marketing", title: "Email & marketing", description: "Campaigns and email providers" },
  { id: "databases", title: "Databases", description: "Project databases and backend services" },
  { id: "seo", title: "SEO & analytics", description: "Discoverability and measurement" },
  { id: "domains", title: "Domains & publishing", description: "Site addresses and release settings" },
  { id: "integrations", title: "Integrations", description: "Connected external services" },
];

const DIRECTORY_CATEGORIES: readonly ProviderDirectoryCategory[] = ["commerce", "payments", "marketing", "databases", "seo"];
const CATEGORY_TITLES: Readonly<Record<ProviderDirectoryCategory, string>> = {
  commerce: "Store & commerce", payments: "Payments", marketing: "Email & marketing",
  databases: "Databases", seo: "SEO & analytics",
};

export default function SiteSettingsWorkspacePanel(props: {
  project: Readonly<{ buildProjectId: string; title: string; stackId: string | null }>;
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
    <div className={styles.root} aria-label="Site settings">
      <nav className={styles.navigation} aria-label="Site settings sections">
        <div className={styles.navTitle}>Site Settings</div>
        {SECTIONS.map((entry) => (
          <button
            key={entry.id}
            className={styles.navItem}
            data-active={section === entry.id ? "true" : "false"}
            type="button"
            onClick={() => navigate(entry.id)}
            aria-current={section === entry.id ? "page" : undefined}
          >
            <strong>{entry.title}</strong>
            <small>{entry.description}</small>
          </button>
        ))}
      </nav>
      <div className={styles.content} ref={contentRef}>
        {section === "general" ? (
          <section className={styles.page}>
            <span className="zb-commerce-kicker">General</span>
            <h2>Project settings</h2>
            <p>Manage your project and its connected services from one place.</p>
            <dl className={styles.details}>
              <div><dt>Project</dt><dd>{props.project.title}</dd></div>
              <div><dt>Framework</dt><dd>{props.project.stackId ?? "Not selected"}</dd></div>
              <div><dt>Store support</dt><dd>{props.commerceEnabled ? "Available" : "Not configured for this project"}</dd></div>
            </dl>
            <p className={styles.note}>Project metadata editing is not available on this page yet. Existing project settings are unchanged.</p>
          </section>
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
  const {deployment, message, history, privateManagementAvailable, checking, publishing, managing, publish} = useProjectPublishing();
  const busy = publishing || managing;
  return <section className={styles.page} aria-label="Domains and publishing">
    <span className="zb-commerce-kicker">Domains &amp; publishing</span>
    <h2>Domains &amp; publishing</h2>
    <p>Manage your published website and retained releases.</p>
    <div className={styles.publishCards}>
      <section className={styles.publishCard} aria-label="Website status">
        <h3>Website status</h3>
        <p role="status">{publishing ? "Publishing…" : checking ? "Checking deployment status…" : deployment ? `${deployment.privatePilot && !history ? "Last confirmed deployment" : "Published"} · Version ${deployment.sourceVersion}${deployment.privatePilot ? " · Private pilot" : ""}` : privateManagementAvailable ? "Private site unpublished" : "No confirmed deployment"}</p>
        {message ? <p role="status">{message}</p> : null}
        <div className={styles.publishActions}>
          {deployment ? <a className="zb-project-published-link" href={deployment.publicUrl} target="_blank" rel="noreferrer">{deployment.privatePilot ? "View private site" : "View site"}</a> : null}
          {privateManagementAvailable ? <button type="button" className="zb-project-publish-button" disabled={busy || checking} onClick={()=>void publish()}>{publishing ? "Publishing…" : "Publish"}</button> : null}
        </div>
      </section>
      <section className={styles.publishCard} aria-label="Domains">
        <h3>Domains</h3>
        <p>Custom domains are not configured yet. No domain registration or DNS changes are available here.</p>
      </section>
      <section className={styles.publishCard} aria-label="Deployment history">
        <h3>Deployment history</h3>
        {privateManagementAvailable ? <>
          <p>Restore or republish a retained release without recompiling. Unpublishing keeps retained releases and project files.</p>
          <PrivateDeploymentHistory />
        </> : <p>{checking ? "Checking release management availability…" : "Private release management is not confirmed for this project. If you expect private publishing access, refresh the editor and try again."}</p>}
      </section>
    </div>
  </section>;
}
