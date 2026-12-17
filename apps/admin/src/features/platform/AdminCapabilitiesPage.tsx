import { PageHeader, Panel } from "@/components/ui";
import { BuilderCapabilityManager } from "./BuilderCapabilityManager";
import "./adminCenters.css";

export function AdminCapabilitiesPage({apiOrigin}:{apiOrigin:string}) {
  return <div className="page-stack">
    <PageHeader eyebrow="Applications / ZoeBuild" title="Capabilities & Policies"
      description="Database-backed commercial and administrative policy. Runtime admission still enforces credits, ownership, provider readiness and security checks." />
    <Panel title="Capability policy" description="Publish an auditable revision for global and plan-level capabilities. This is policy, not a runtime readiness claim.">
      <BuilderCapabilityManager apiOrigin={apiOrigin}/>
    </Panel>
  </div>;
}
