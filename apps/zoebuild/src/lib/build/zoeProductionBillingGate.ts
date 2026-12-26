import {assertRuntimeScope,requireVerification} from "./billingVerification";
import { aiCreditResultKeyring, AiCreditResultError } from "./aiCreditResultCrypto";
import { validateProductionZoeBuildBillingRegistry } from "./reviewedAiBillingRegistry";
import { readProductionAiBillingRegistry, type TextOperation, type ProductionAiBillingRegistry } from "./productionAiBillingRegistry";
import { PROJECT_TEXT_CANDIDATE, boundReviewedProjectTextPolicy, type ProjectTextPurpose } from "./projectTextPolicyBounds";
import type { BuildModelCandidate } from "@zoeskoul/build-routing";

/** A server-selected model is never itself an authorization to spend. */
export class ZoeProductionBillingGateError extends Error {
  constructor(readonly code: string) { super(code); this.name = "ZoeProductionBillingGateError"; }
}

export type ZoeProductionKeyConfiguration = Readonly<{
  v1?: string;
  v2?: string;
  v3?: string;
  activeKeyId?: string;
}>;

/** Pure key readiness check; validated by the same AES-GCM key parser as execution. */
export function assertZoeProductionResultWriter(config: ZoeProductionKeyConfiguration): "v1" | "v2" | "v3" {
  try {
    return aiCreditResultKeyring(config).activeKeyId;
  } catch (error) {
    if (error instanceof AiCreditResultError) {
      // Only static error codes; never report secret material.
      throw new ZoeProductionBillingGateError(error.code);
    }
    throw new ZoeProductionBillingGateError("AI_RESULT_CONFIGURATION_INVALID");
  }
}

/** Inspect real process secrets. Never print or return secret values. */
export function inspectZoeProductionSecrets(input: Readonly<{
  providerId: string;
  providerKey: string | undefined;
  keys: ZoeProductionKeyConfiguration;
}>): Readonly<{writerKeyId: "v1" | "v2" | "v3"}> {
  if (input.providerId !== "openai" && input.providerId !== "deepseek")
    throw new ZoeProductionBillingGateError("AI_BILLING_PROVIDER_NOT_REVIEWED");
  if (!input.providerKey?.trim())
    throw new ZoeProductionBillingGateError("AI_BILLING_PROVIDER_KEY_MISSING");
  return {writerKeyId: assertZoeProductionResultWriter(input.keys)};
}

export function providerCredential(provider: BuildModelCandidate["provider"]) {
  switch (provider) {
    case "openai": return process.env.OPENAI_API_KEY;
    case "deepseek": return process.env.DEEPSEEK_API_KEY;
    case "claude": return process.env.ANTHROPIC_API_KEY;
    case "gemini": return process.env.GEMINI_API_KEY;
  }
}

export function assertZoeProductionBillingReady(candidate: BuildModelCandidate, occurredAt = new Date(),
  registry = readProductionAiBillingRegistry()) {
  const policy = validateProductionZoeBuildBillingRegistry(registry,candidate,occurredAt);
  assertEndpoint(candidate);
  inspectZoeProductionSecrets({
    providerId:candidate.provider,providerKey:providerCredential(candidate.provider),
    keys:{
      v1: process.env.ZOEBUILD_AI_RESULT_KEY_V1,
      v2: process.env.ZOEBUILD_AI_RESULT_KEY_V2,
      v3: process.env.ZOEBUILD_AI_RESULT_KEY_V3,
      activeKeyId: process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID,
    },
  });
  const ops=registry.operationalReviews.find(o=>o.provider===candidate.provider&&o.model===candidate.model)!;
  requireVerification(ops,occurredAt);
  assertRuntimeScope(ops,providerCredential(candidate.provider)!);
  return policy;
}

function assertEndpoint(candidate:BuildModelCandidate) {
  if (candidate.provider === "deepseek" && process.env.DEEPSEEK_BASE_URL !== undefined &&
      process.env.DEEPSEEK_BASE_URL !== "https://api.deepseek.com")
    throw new ZoeProductionBillingGateError("AI_BILLING_ENDPOINT_UNAPPROVED");
}
function assertProviderReady(candidate:BuildModelCandidate) {
  assertEndpoint(candidate);
  if (!providerCredential(candidate.provider)?.trim())
    throw new ZoeProductionBillingGateError("AI_BILLING_PROVIDER_KEY_MISSING");
}

export function operationCandidate(registry:ProductionAiBillingRegistry, operation:TextOperation):BuildModelCandidate {
  if (registry.schemaVersion === 1) return PROJECT_TEXT_CANDIDATE;
  const key=registry.routes?.[operation];
  if (!key) throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_NOT_APPROVED");
  const [provider,model]=key.split("/");
  if ((provider!=="openai" && provider!=="deepseek") || !model)
    throw new ZoeProductionBillingGateError("AI_BILLING_PROVIDER_NOT_REVIEWED");
  return {provider,model,tier:"economy",reason:"Operator-approved ZoeBuild "+operation};
}

/** Authorization, pricing and credentials come from one snapshot per attempt.
 * Reject a changed route rather than applying new terms to a different transport. */
export function resolveProductionTextOperation(operation:TextOperation, options:{
  at?:Date; expected?:BuildModelCandidate; purpose?:ProjectTextPurpose; registry?:ProductionAiBillingRegistry;
}={}) {
  const registry=options.registry ?? readProductionAiBillingRegistry();
  const candidate=operationCandidate(registry,operation);
  if (options.expected && (candidate.provider!==options.expected.provider || candidate.model!==options.expected.model))
    throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_CHANGED");
  const policy=operation==="conversation"
    ? validateProductionZoeBuildBillingRegistry(registry,candidate,options.at)
    : assertZoeProductionBillingReady(candidate,options.at,registry);
  const ops=registry.operationalReviews.find(o=>o.provider===candidate.provider&&o.model===candidate.model)!;
  const {v,window}=requireVerification(ops,options.at??new Date());
  if(!v.policy.authorizedOperations.includes(operation))
    throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_NOT_APPROVED");
  if (operation==="conversation") {
    assertProviderReady(candidate);
    assertRuntimeScope(ops,providerCredential(candidate.provider)!);
    // This platform-funded route has no customer reservation to count.
    if(window.mode!=="verified")throw new ZoeProductionBillingGateError("AI_BILLING_CONTINUITY_UNMETERED");
  }
  const purpose=options.purpose ?? (operation.endsWith("Edit")?"agent_step":"short_text");
  const bounded=boundReviewedProjectTextPolicy(policy,purpose);
  const checkTextAuthorization=(at:Date)=>{
    const current=readProductionAiBillingRegistry();
    const selected=operationCandidate(current,operation);
    if(selected.provider!==candidate.provider||selected.model!==candidate.model)
      throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_CHANGED");
    const live=current.operationalReviews.find(o=>o.provider===candidate.provider&&o.model===candidate.model);
    if(!live||live.verification?.approvalSha256!==v.approvalSha256)
      throw new ZoeProductionBillingGateError("AI_BILLING_TERMS_CHANGED");
    if(operation==="conversation"){
      validateProductionZoeBuildBillingRegistry(current,selected,at);
      assertProviderReady(selected);
      assertRuntimeScope(live,providerCredential(selected.provider)!);
    }else assertZoeProductionBillingReady(selected,at,current);
    const state=requireVerification(live,at).window;
    if(state.mode==="verified")return null;
    if(operation==="conversation")throw new ZoeProductionBillingGateError("AI_BILLING_CONTINUITY_UNMETERED");
    return {since:new Date(state.start),limitUsdNano:v.policy.exposureUsdNano};
  };
  return {candidate,policy:{...bounded,checkTextAuthorization}};
}

/** The established platform-funded conversation model has no dependency on
 * customer wallet setup. Explicit opt-in pins the conversation route in the
 * same publication. A failed opt-in never falls back to the legacy model. */
export function conversationRoute(registry?:ProductionAiBillingRegistry, at?:Date) {
  if (!process.env.ZOEBUILD_CONVERSATION_ROUTE) {
    assertProviderReady(PROJECT_TEXT_CANDIDATE);
    return {candidate:PROJECT_TEXT_CANDIDATE,policy:null};
  }
  if (process.env.ZOEBUILD_CONVERSATION_ROUTE!=="reviewed")
    throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_NOT_APPROVED");
  const source=registry??readProductionAiBillingRegistry();
  if (source.schemaVersion!==2) throw new ZoeProductionBillingGateError("AI_BILLING_ROUTE_NOT_APPROVED");
  return resolveProductionTextOperation("conversation",{registry:source,at});
}
