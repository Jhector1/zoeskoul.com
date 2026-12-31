import {describe, expect, it} from "vitest";
import {buildZoeCapabilityEvidence, ZOE_CAPABILITY_CONVERSATION_POLICY} from "./zoeCapabilityEvidence";

const input = {
  project: {stackId: "tanstack-start-v1", status: "draft", sourceVersion: 28},
  publishEnabled: false,
  aiEditAllowed: true,
  commerceLookup: "loaded" as const,
  commerceStorePresent: true,
  connections: [] as {provider:string;environment:string;status:string}[],
  routes: [] as {provider:string;environment:string;capability:string;connected:boolean}[],
  runtimeProviders: [
    {id: "stripe", executableCapabilities: ["payments"], connectionRequired:true},
    {id: "square", executableCapabilities: [], connectionRequired:true},
  ],
};

describe("Zoé server-owned capability awareness", () => {
  it("states canonical TanStack scope without claiming Next.js/Spring Boot execution", () => {
    const reality=buildZoeCapabilityEvidence(input);
    expect(reality.projectRuntime.currentProjectSupported).toBe(true);
    expect(reality.projectRuntime.nextJsServerRuntime).toBe("not-supported");
    expect(reality.projectRuntime.springBootJavaRuntime).toBe("not-supported");
    expect(reality.projectRuntime.supportedExecutableStack).toBe("tanstack-start-v1");
    expect(reality.operations.tanstackDevelopmentPreview).toContain("not-probed");
    expect(reality.operations.ordinaryAiEditScope).toContain("standalone-application-backend");
    expect(reality.operations.isolatedProductionBuild).toBe("implemented-but-not-run");
    expect(reality.operations.compiledSitePublish).toContain("unavailable");
  });
  it("distinguishes independent allocation from schema and runtime readiness",()=>{
    for(const state of ["unknown","allocated","not-provisioned","reconciliation-required"] as const){
      const evidence=buildZoeCapabilityEvidence({...input,developmentDatabase:state});
      expect(evidence.applicationDatabase.developmentAllocation).toBe(state);
      expect(evidence.applicationDatabase.runtimeBinding).toBe("implemented-requires-current-runtime-authority-and-verification");
      expect(evidence.applicationDatabase.provisioning).toContain("requires-owned-standalone-generation");
      expect(evidence.applicationDatabase.productionDatabase).toBe("hosting-unavailable-or-unsupported");
      expect(evidence.operations.backendIntegration).toContain("separately-authorized");
    }
  });
  it("does not turn a directory listing into a connected or executable service", () => {
    const reality=buildZoeCapabilityEvidence(input);
    expect(reality.providerDirectory.some(category=>category.providers.some(p=>p.id==="square"))).toBe(true);
    expect(reality.commerce.providers.find(p=>p.id==="square")?.executableCapabilities).toEqual([]);
    expect(reality.commerce.providers.find(p=>p.id==="stripe")?.connectionObservation)
      .toBe("no-active-connection-observed");
  });
  it("separates active connection observation from execution or deployment success", () => {
    const reality=buildZoeCapabilityEvidence({...input,publishEnabled:true,
      connections:[{provider:"stripe",environment:"test",status:"active"}],
      routes:[{provider:"stripe",environment:"test",capability:"payments",connected:true}]});
    expect(reality.commerce.providers.find(p=>p.id==="stripe")?.connectionObservation)
      .toBe("active-connection-observed");
    expect(reality.operations.compiledSitePublish).toContain("hosted-tanstack-configured-requires-entitlement");
    expect(reality.applicationDatabase.productionDatabase).toContain("requires-database-and-publication-admission");
    expect(reality.operations.cloudflareWorkerPublish).toContain("not-implemented");
    expect(reality.operations.domainRegistration).toContain("not-established");
    expect(reality.evidenceLimits.join(" ")).toContain("not a live Runner health check");
  });
  it("distinguishes observed Shopify setup from runtime admission",()=>{
    const provider={id:"shopify",executableCapabilities:[],connectionRequired:true};
    const active={provider:"shopify",environment:"test",status:"active",storefrontConfigured:true};
    const evidence=buildZoeCapabilityEvidence({...input,runtimeProviders:[provider],connections:[active]});
    expect(evidence.commerce.shopifyTestSetup).toBe("storefront-configured");
    expect(evidence.commerce.providers[0]?.executableCapabilities).toEqual([]);
    expect(buildZoeCapabilityEvidence({...input,connections:[{...active,storefrontConfigured:false}]}).commerce.shopifyTestSetup).toBe("authorization-only");
    expect(buildZoeCapabilityEvidence({...input,commerceLookup:"failed",connections:[active]}).commerce.shopifyTestSetup).toBe("unknown");
    expect(buildZoeCapabilityEvidence({...input,connections:[{...active,environment:"live"}]}).commerce.shopifyTestSetup).toBe("not-connected");
  });
  it("observes complete test routing independently of execution success",()=>{
    const routes=["catalog","inventory","cart","orders","checkout","payments"].map(capability=>({provider:"shopify",environment:"test",capability,connected:true}));
    expect(buildZoeCapabilityEvidence({...input,routes}).commerce.shopifyPreviewRouting).toBe("complete-test-routing-observed");
    expect(buildZoeCapabilityEvidence({...input,routes:routes.slice(1)}).commerce.shopifyPreviewRouting).toBe("not-complete");
    expect(buildZoeCapabilityEvidence({...input,routes,commerceLookup:"failed"}).commerce.shopifyPreviewRouting).toBe("unknown");
  });
  it("separates editor content operations from AI writes",()=>{const e=buildZoeCapabilityEvidence(input);expect(e.commerce.shopifyContent.ownerWrites).toContain("explicit-merchant-confirmation");expect(e.commerce.shopifyContent.agentWrites).toBe("not-available");expect(e.commerce.shopifyContent.liveAcceptance).toBe("not-asserted");expect(ZOE_CAPABILITY_CONVERSATION_POLICY).not.toContain("Do not claim uploads, schema creation or content writes are available");});
  it("keeps database failures unknown instead of guessing no provider connection", () => {
    const reality=buildZoeCapabilityEvidence({...input,commerceLookup:"failed"});
    expect(reality.commerce.providers.find(p=>p.id==="stripe")?.connectionObservation).toBe("unknown");
    expect(reality.commerce.projectStoreObservation).toBe("unknown");
  });
  it("restricts archived and unsupported projects and independently gated editing", () => {
    const archived=buildZoeCapabilityEvidence({...input,publishEnabled:true,project:{stackId:"tanstack-start-v1",status:"archived",sourceVersion:28}});
    expect(archived.operations.projectSourceEditProposal).toContain("unavailable");
    expect(archived.operations.compiledSitePublish).toContain("unavailable");
    expect(archived.applicationDatabase.runtimeBinding).toBe("unsupported-for-current-project");
    const legacy=buildZoeCapabilityEvidence({...input,project:{stackId:"static-html-v1",status:"draft",sourceVersion:28}});
    expect(legacy.projectRuntime.currentProjectSupported).toBe(false);
    const noAccess=buildZoeCapabilityEvidence({...input,aiEditAllowed:false});
    expect(noAccess.operations.projectSourceEditProposal).toContain("unavailable");
  });
  it("does not advertise retired static publishing even with hosting configured", () => {
    const legacy = buildZoeCapabilityEvidence({...input,publishEnabled:true,
      project:{stackId:"react-vite-v1",status:"draft",sourceVersion:28}});
    expect(legacy.projectRuntime.currentProjectSupported).toBe(false);
    expect(legacy.operations.projectSourceEditProposal).toContain("unavailable");
    expect(legacy.operations.compiledSitePublish).toContain("unavailable");
    expect(legacy.operations.cloudflareWorkerPublish).toContain("not-implemented");
  });
  it("requires honest correction without model-specific keyword triggers", () => {
    expect(ZOE_CAPABILITY_CONVERSATION_POLICY).toContain("correct it candidly");
    expect(ZOE_CAPABILITY_CONVERSATION_POLICY).toContain("never promise in-product execution");
  });
  it("integrates reality in answer, intent and edit routes", async () => {
    const {readFileSync} = await import("node:fs");
    for(const route of ["answer","intent","edit"]){
      const s=readFileSync(new URL(route==="intent"?"./zoeAssistantIntentService.ts":route==="edit"?"./zoeAssistantEditService.ts":"./zoeAssistantAnswerService.ts",import.meta.url),"utf8");
      expect(s).toContain("resolveZoeCapabilityReality(");
      expect(readFileSync(new URL(route==="edit"?"../../../../zoeai/src/workflows.ts":"../../../../zoeai/src/conversation.ts",import.meta.url),"utf8")).toContain("ZOE_CAPABILITY_CONVERSATION_POLICY");
      expect(s).toContain("capabilityEvidence");
    }
  });
});


it("exposes the normalized facade instead of raw GraphQL assumptions",()=>{
 for(const fragment of ["slug,title,description,imageUrl","priceMinor,compareAtPriceMinor,availableForSale","subtotalMinor,items","Errors use {ok:false,code}","collections.products ({handle,first?,after?})","products.search ({query,first?,after?})","../lib, not ../../lib"]){expect(ZOE_CAPABILITY_CONVERSATION_POLICY).toContain(fragment);}
});

it("derives the advertised commerce operations from the runtime parser's actual method set",async()=>{
 const {NATIVE_COMMERCE_METHODS,NATIVE_PREVIEW_COMMERCE_PATH}=await import("../commerce/nativePreviewCommerceContract");
 const e=buildZoeCapabilityEvidence(input).commerce.shopifyRuntimeContract;
 expect(e.operations).toEqual(NATIVE_COMMERCE_METHODS);expect(e.path).toBe(NATIVE_PREVIEW_COMMERCE_PATH);expect(e.verification).toContain("read-only-candidate");
 expect(ZOE_CAPABILITY_CONVERSATION_POLICY).toContain("supersedes old generated source");
});
