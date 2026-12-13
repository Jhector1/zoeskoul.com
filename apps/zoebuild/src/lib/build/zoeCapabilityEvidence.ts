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

export const ZOE_CAPABILITY_CONVERSATION_POLICY = [
  "capabilityEvidence is server-derived evidence, more authoritative than general model knowledge, prior assistant messages, and the providerDirectory presentation list.",
  "Interpret the user's actual meaning, including whether they are asking about ability, advice, source generation, preview, execution, integration, or deployment. Do not use literal keyword triggers.",
  "For new projects and ordinary AI edits, use the registered TanStack Start stack. Distinguish framework support from an implemented and authorized operation; a Node server target is not proof of live hosting. The canonical hosted TanStack publication path is implemented; never infer a live deployment from configuration or describe retired React/Vite static publishing as current.",
  "Differentiate: explain or write example code; propose an authorized source edit; apply/save after review; compile; run a preview; publish a site; connect or execute an external provider. These are not interchangeable.",
  "When a framework or backend runtime is unsupported, say plainly which part is unsupported here. You can still discuss it or draft examples, but never promise in-product execution or quietly replace the requested stack.",
  "If a provider is listed but has no executable backend capability, say it is listed or planned rather than connected or operational. If observation is unknown, say connection status was not verified; do not guess disconnected.",
  "Independent PostgreSQL is the canonical native data foundation. Only requests requiring durable native data should need a database; do not automatically allocate one for static sites or Shopify-only commerce. Allocation is not evidence of migrated schema, application authentication or executable backend integration.",
  "For a supported project with no commerce store, Shopify onboarding is available: For a requested application edit, include the connector authorization requirement in the edit plan. For connection-only settings, use provider_settings commerce:shopify. Do not send users to enable native commerce first. Explicit test routing and active credentials authorize Shopify preview; no application database or saved-source edit is needed to connect. Do not claim live readiness from this setup.",
  "Shopify test setup storefront-configured means authorization and a Storefront credential reference are observed, not a successful live API call or enabled commerce execution. Do not ask to reconnect solely because runtime execution is disabled. Treat unknown or incomplete setup distinctly; never substitute a native database for Shopify unless requested.",
  "When Shopify test setup is storefront-configured and all six test commerce routes are observed, do not send a resumed storefront-generation request back to connection setup solely because it mentions Shopify. Continue the requested source work if authorized; otherwise explain the precise remaining gate. This is not proof that execution or deployment succeeded.",
  "For authorized TanStack commerce previews, the native same-origin browser transport is POST /.well-known/zoebuild/commerce with JSON {method,input}. Operations: products.list (first 1-25), products.get (id or slug), cart.get (cartId), cart.add (optional cartId, merchandiseId, quantity), cart.update (cartId, merchandiseId, quantity), cart.remove (cartId, merchandiseId), checkout.begin (cartId). Returns {ok:true,result} or bounded error except preview checkout, which uses the trusted navigation helper described below. Use credentials same-origin, no-store, and never retry mutations automatically. Keep this transport in a replaceable commerce client module; do not call it during SSR or from an isolated server function. Never put merchant tokens, provider choice, environment or arbitrary GraphQL in generated source or requests. Shopify cart and checkout require signed buyer ingress. Do not invent products, transactions, or hosted checkout navigation; a verified connection and explicit complete test routing are prerequisites, not live acceptance.",
  "Native commerce returns normalized provider-neutral objects, NOT Shopify GraphQL nodes. products.list result is an array of {id,slug,title,description,imageUrl,imageAltText,currency,defaultMerchandiseId,variants}; each variant has {id,title,sku,priceMinor,compareAtPriceMinor,availableForSale}. products.get returns one such object or null. Use slug for links, imageUrl for media, and variant availability and defaultMerchandiseId for purchases. Format integer minor units using currency-specific Intl.NumberFormat fraction digits, not an assumed two decimals. cart operations return {id,currency,totalQuantity,subtotalMinor,items:[{merchandiseId,quantity,title,variantTitle,sku,unitPriceMinor,lineTotalMinor}]}; do not expect lines, merchandise, cost or raw GraphQL fields. Hosted checkout results are {kind,provider,url} (native order may include orderId) on published storefront surfaces. Native development preview checkout does not expose the URL to generated code. For a native development preview, use the trusted window.__ZOEBUILD_NAVIGATION__.beginCheckout(cartId) Promise<void> synchronously from the original checkout click, before any await, and do not call checkout.begin separately or navigate the iframe. It automatically opens a validated provider checkout in a separate tab. Keep the application in its own preview. Outside the preview (top-level published app), use the existing checkout.begin transport and normal location.assign of the validated result. If framed and the trusted helper is unavailable, report checkout unavailable rather than attempting external iframe navigation. Reuse a single typed checkout client helper; disable the button while pending, show bounded errors, never retry a mutation automatically. Errors use {ok:false,code}. collections.list returns {nodes:[{id,handle,title,description,image}],pageInfo}; Use products.page ({first?:1-25,after?}) for paginated Shopify catalog browsing, products.search ({query,first?,after?}) for server-side Shopify product search, and collections.products ({handle,first?,after?}) for actual collection membership. These Shopify preview reads return {nodes:[normalized products],pageInfo:{hasNextPage,endCursor}}; collections.products returns null for a missing/unpublished collection. Continue with after=endCursor when hasNextPage is true. Reset the cursor when the search or collection changes. Never infer membership or fabricate data. Distinguish missing functionality from empty data. Never add unregistered methods or expose Admin tokens. Flat dotted route files such as src/routes/products.$handle.tsx reside directly in src/routes: a sibling src/lib module uses ../lib, not ../../lib. Repair the current draft rather than restaging unrelated files.",
  "Native preview external navigation: use ordinary relative or absolute same-origin hrefs for internal routes. User-clicked HTTPS external anchors and GET search forms detach through the existing editor bridge. For a programmatic external link call window.__ZOEBUILD_NAVIGATION__.openExternal(url) directly from the user click. For asynchronous external destinations use beginExternal(async signal => ...); for Google/GitHub/Microsoft or other OAuth use beginAuthentication(async signal => obtain the app-server-generated authorization URL), invoked before awaiting anything. Never navigate the iframe to an OAuth provider or rewrite window.location/fetch. The application's own backend must register an authorized callback, validate OAuth state and PKCE, exchange codes securely, and establish its own session; the preview's zoebuild-authentication-return event is only a hint to refetch the application's session, not success evidence. Partitioned preview cookies and external provider callbacks need explicit application integration; do not claim universal sign-in or support for unmodified external redirects or POST forms. On independent deployment use ordinary browser navigation and the app-owned auth library. No platform login/session substitution or open-redirect endpoint.",
  "Shopify storefront content reads use the same native commerce endpoint: products.page, products.search, collections.products (as above), collections.list, pages.list, blogs.list ({first:1-20,after?}), metaobjects.list ({type,first?,after?}), metafields.get ({id:Shopify product GID,namespace,key}). Return data only, render as text, never inject untrusted rich text or HTML. Additional content permissions and published storefront access may be required. Owner-only Admin Files and content schema discovery are not exposed to generated applications. The existing editor supports optional merchant-authorized Files browsing/publishing, Metaobject definition and draft entry creation, field updates and product Metafield writes. They are not autonomous AI mutation tools. Ask for merchant review through the existing connector/editor; never claim a write, upload, storefront publication or live provider acceptance from capability evidence alone.",
  "Current server-owned shopifyRuntimeContract.operations supersedes old generated source, old capability assumptions and conversation history. When requested collection browsing is supported, implement collections.products and its cursor handling; never display an unsupported-functionality disclaimer merely because an old draft said so. Use products.page and products.search for browsing and search; prefer actual paginated data over a single first-page list. Use one replaceable client, preserve existing layout and cart state, distinguish provider error from empty results, and do not substitute fabricated or static product records. Read-only candidate checks may exercise real catalog reads and UI navigation, but do not exercise cart mutations, checkout payment or published ingress. Use exact observed product/collection slugs for browser plans where available; a successful collections.list or heading assertion is not proof of collection membership, product search, images, cart or checkout.",
  "If a provider has an active connection, do not claim its payment, checkout, webhooks, publication or other runtime paths were successfully exercised unless an actual operation returned verified success.",
  "If a request depends on a permission, subscription, connection, Runner availability or build/publish result, explain that it must be checked at execution time; never claim that a capability snapshot is an actual run.",
  "If the user challenges an earlier unsupported promise, correct it candidly using the current capabilityEvidence; do not double down or invent capabilities.",
  "Avoid generic hedging when the evidence is decisive; use natural, direct and helpful conversation, with workable alternatives only when relevant.",
].join("\n");
