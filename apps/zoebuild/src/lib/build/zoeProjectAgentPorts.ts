/** Build owns the concrete, server-only capabilities. The AI workflow imports only
 * their types and receives these implementations at the composition root. */
export type {ZoeSourceSaveWarning} from "./zoeSourceSaveWarning";
export {inspectProjectCompatibility} from "@zoeskoul/build-preparation";
export {DATABASE_SCHEMA_COMPLETION_QUERY,createDatabaseSchemaCompletion,hasDatabaseSchemaCompletion,readDatabaseSchemaCompletion} from "./zoeDatabaseSchemaCompletion";
export {validDatabaseIdentifier} from "./projectDatabaseBrowserContract";
export {shopifyDiscoveryActionIdentity,shopifyDiscoveryCursorObserved} from "./zoeShopifyDiscoveryContract";
export {pendingShopifyContentApproval,SHOPIFY_APPROVAL_ACTION,type ShopifyApprovalProposal} from "./zoeShopifyApproval";
export {previouslyRejectedStandaloneCandidate} from "./standaloneRepairContinuation";
export {finalizeStandaloneRepair} from "./zoeStandaloneCompilerPreflight";
export {createStandaloneRenderSmokePlan,selectStandaloneRepairVerificationPlan} from "./standaloneDraftVerificationPlan";
export type {BrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
export {readAgentBrowserChecks,latestFunctionalPlanFailure,correctFailedBrowserAssertion,functionalVerificationEpoch,agentReverificationState,agentStalledFinalizationState,shouldReverifyFunctionalCandidate,FUNCTIONAL_REVERIFICATION_SUMMARY,BUILD_REVERIFICATION_SUMMARY,type ZoeBrowserPlanCorrection} from "./zoeAgentFunctionalVerification";
export {zoeFrameworkApiReference,zoeFrameworkRepairSubjects} from "./zoeFrameworkApiReference";
export type { ZoeAgentCheckpointState } from "./zoeAgentCheckpointState";
export type { ZoeAgentBuildFeedback } from "./zoeAgentBuildFeedback";
export type { buildZoeCapabilityEvidence } from "./zoeCapabilityEvidence";
export { createZoeProjectFileTools, ZoeProjectFileToolError, sourceImports, zoeSourceLineExcerpt } from "./zoeProjectFileTools";
export {agentImageObservation,agentImageDeclinedObservation,agentImagePromptDigest,retainedAgentImageEvidence,needsAgentImageIntegrationRecovery,isZoeAgentImageIntent,type ZoeAgentImageIntent,type ZoeAgentImagePort} from "./zoeAgentMediaIntent";
export {ZoeAiCreditShortageError} from "../billing/creditShortage";
export {PUBLIC_PAGE_PLAN_ACTION,parseZoePublicPagePlan,readZoePublicPagePlan,missingZoePublicPages} from "./zoePublicPagePlan";
export { isTanstackDraftPath, tanstackPageUrl, tanstackSourcePolicyDiagnostic, standaloneDependencyDraftIssue, standaloneNativeToolIssue, type TanstackSourceScope } from "./zoeTanstackSourcePolicy";
export { inspectZoeDraftSyntax, inspectZoeDraftRelativeImports, type ZoeDraftSyntaxDiagnostic } from "./zoeDraftSyntax";
export {normalizeZoeAgentPublicUpdate} from "./zoeChatActivity";
export {publicZoeActivityText} from "./zoePublicActivityText";
