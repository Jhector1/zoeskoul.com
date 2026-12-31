/**
 * Human- and model-readable facts about this ZoeBuild project. This pure module
 * deliberately separates implemented operations from project readiness and
 * *observed* provider connection state. Nothing here grants permission.
 *
 * Keep supported project stacks tied to the canonical TanStack Start contract;
 * the answer/intent/edit routes use this shared evidence, not an AI-written FAQ.
 */
import {zoeProviderDirectoryEvidence} from "./zoeAssistantServiceIntent";
import {shopifyPreviewRouted} from "@/lib/commerce/shopifyPreviewRouting";
import {NATIVE_COMMERCE_METHODS,NATIVE_PREVIEW_COMMERCE_PATH} from "../commerce/nativePreviewCommerceContract";
import {observeShopifyTestSetup} from "./shopifyChatContinuation";

export type ZoeObservedConnection = Readonly<{
  provider: string;
  environment: string;
  status: string;
  storefrontConfigured?: boolean;
}>;
export type ZoeObservedRoute = Readonly<{
  provider: string;
  environment: string;
  capability: string;
  connected: boolean;
}>;
export type ZoeRuntimeProvider = Readonly<{
  id: string;
  executableCapabilities: readonly string[];
  connectionRequired: boolean;
}>;

export type ZoeCapabilityInput = Readonly<{
  project: Readonly<{stackId: string|null; status: string; sourceVersion: number}>;
  publishEnabled: boolean;
  aiEditAllowed: boolean;
  commerceLookup: "loaded" | "failed";
  commerceStorePresent: boolean;
  connections: readonly ZoeObservedConnection[];
  routes: readonly ZoeObservedRoute[];
  runtimeProviders: readonly ZoeRuntimeProvider[];
  developmentDatabase?: "not-provisioned" | "allocated" | "reconciliation-required" | "unknown";
}>;

export function buildZoeCapabilityEvidence(input: ZoeCapabilityInput) {
  const isTanstack = input.project.stackId === "tanstack-start-v1";
  const editable = input.project.status !== "archived" && isTanstack;
  // Only the canonical TanStack hosted path is advertised. Configuration
  // does not prove entitlement, a saved revision, or a successful deployment.
  const hostedPublishCandidate = editable && input.publishEnabled;
  const directory = zoeProviderDirectoryEvidence();
  const providers = input.runtimeProviders.map(provider => {
    const connections = input.connections.filter(c => c.provider === provider.id)
      .map(c => ({environment: c.environment, status: c.status}));
    const routes = input.routes.filter(r => r.provider === provider.id)
      .map(r => ({environment: r.environment, capability: r.capability, connected: r.connected}));
    // Unknown is NOT disconnected. A failed DB read is never converted to an
    // optimistic connected state or an unsupported-provider conclusion.
    const connectionObservation = input.commerceLookup === "failed" ? "unknown" :
      !input.commerceStorePresent ? "no-commerce-store" :
      connections.some(c => c.status === "active") ? "active-connection-observed" :
      "no-active-connection-observed";
    return {id: provider.id, executableCapabilities: provider.executableCapabilities,
      connectionRequired: provider.connectionRequired, connectionObservation,
      connections, selectedRoutes: routes};
  });
  return {
    evidenceKind: "server-owned-implementation-and-observation",
    evidenceLimits: [
      "This snapshot is not a live Runner health check, execution result, browser test, or deployment confirmation.",
      "Provider connections and route selections are observed only for this owner-authorized project; never infer connection from a directory entry.",
      "Backend authorization, billing and per-operation validation remain authoritative at execution time.",
    ],
    project: {stackId: input.project.stackId, status: input.project.status,
      sourceVersion: input.project.sourceVersion},
    projectRuntime: {
      supportedExecutableStack: "tanstack-start-v1",
      description: "TanStack Start with React/TypeScript, file-based TanStack Router and Vite; registered target is a portable Node.js server bundle",
      currentProjectSupported: isTanstack,
      legacyReactVite: "retired-for-new-projects-and-ai-edits",
      tanstackServerRuntime: "implemented-standalone-runtime-requires-verified-source-and-operation-admission",
      nextJsServerRuntime: "not-supported",
      springBootJavaRuntime: "not-supported",
      arbitraryServerBackend: "not-supported",
      incompatibleRuntimePolicy: "Explain or draft code for external environments if asked; never promise to create, run or deploy those runtimes within ZoeBuild or silently substitute React/Vite.",
    },
    operations: {
      projectSourceInspection: editable ? "available-with-owner-authorization" : "not-available-for-current-stack-or-status",
      projectSourceEditProposal: editable && input.aiEditAllowed
        ? "supported-owner-authorized-metered-generation-and-reviewed-source" : "unavailable-for-current-project-or-entitlement",
      sourceSave: editable ? "requires-reviewed-apply-and-source-version-verification" : "unavailable-for-current-project",
      tanstackDevelopmentPreview: editable ? "implemented-but-runtime-not-probed" : "unsupported-for-current-project",
      ordinaryAiEditScope: editable ? "authorized-source-edits-and-standalone-application-backend; protected platform infrastructure and provider secrets excluded" : "unavailable-for-current-project",
      backendIntegration: "requires-separately-authorized-implemented-workflow",
      reactVitePreview: "not-the-canonical-development-runtime",
      isolatedProductionBuild: editable ? "implemented-but-not-run" : "unsupported-for-current-project",
      compiledSitePublish: hostedPublishCandidate
        ? "hosted-tanstack-configured-requires-entitlement-saved-source-and-deployment-verification"
        : "unavailable-or-disabled-for-current-project",
      cloudflareWorkerPublish: "registered-target-not-implemented-in-current-publish-endpoint",
      customDomainManagement: "not-established-by-current-platform-evidence",
      domainRegistration: "not-established-by-current-platform-evidence",
    },
    applicationDatabase: {
      architecture: "independent-postgresql-per-project; standard-relational-schema-and-prisma-migrations",
      developmentAllocation: input.developmentDatabase ?? "unknown",
      provisioning: editable ? "implemented-requires-owned-standalone-generation-and-database-admission" : "unsupported-for-current-project",
      runtimeBinding: editable ? "implemented-requires-current-runtime-authority-and-verification" : "unsupported-for-current-project",
      productionDatabase: hostedPublishCandidate ? "implemented-requires-database-and-publication-admission" : "hosting-unavailable-or-unsupported",
      evidenceLimit: "An allocation is not a migrated schema, application authentication, CRUD test, runtime binding or deployable database.",
    },
    providerDirectory: directory.map(category => ({...category,
      warning: "Presentation/setup list only. Listed does not mean connected, executable or ready."})),
    commerce: {
      shopifyOnboarding:editable?"available-before-commerce-specification-requires-server-oauth-configuration":"unsupported-project",
      projectStoreObservation: input.commerceLookup === "failed" ? "unknown" :
        input.commerceStorePresent ? "store-record-observed" : "no-store-record-observed",
      providers,
      shopifyPreviewRouting: input.commerceLookup === "failed" ? "unknown" : shopifyPreviewRouted(input.routes) ? "complete-test-routing-observed" : "not-complete",
      shopifyRuntimeContract:{path:NATIVE_PREVIEW_COMMERCE_PATH,method:"POST",operations:NATIVE_COMMERCE_METHODS,admission:"server-authorized-preview-only; not a live result",verification:"read-only-candidate; cart and checkout require separate signed buyer acceptance"},
      shopifyContent: {storefrontReads:"implemented-requires-publication-and-scopes",ownerDiscovery:"implemented-requires-merchant-read-scopes",ownerWrites:"implemented-requires-explicit-merchant-confirmation",filePublishing:"implemented-requires-explicit-merchant-confirmation",agentDiscovery:"optional-checkpointed-read-only-tool-when-offered",agentWrites:"not-available",liveAcceptance:"not-asserted"},
      shopifyTestSetup: observeShopifyTestSetup({lookup:input.commerceLookup,storePresent:input.commerceStorePresent,connections:input.connections}),
    },
  } as const;
}

export {ZOE_CAPABILITY_CONVERSATION_POLICY} from "@zoeskoul/ai-core/projectPrompts";
