"use client";
import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";


import {retainZoeComposerAttachments,readZoeComposerImageAttachments,readZoeComposerFileAttachments} from "@/lib/build/zoeComposerImageAttachments";
import {ZOE_MEDIA_REPLACEMENT_SAVED} from "@/components/builder/projectImageReplacementClient";
import {privateMediaPath} from "@/components/builder/projectMediaClient";

import Link from "next/link";
import {ZoeBuildLogoMark} from "@/components/chrome/ZoeBuildLogoMark";
import {ZoeBuildSettingsMenu} from "@/components/chrome/ZoeBuildSettingsMenu";

import {
  ProjectCodeIcon,
  ProjectPreviewIcon,
} from "@/components/builder/ProjectTopbarIcons";

import {
  Fragment, Suspense, lazy, useMemo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import {readMailChatProposal} from "@zoeskoul/platform-server/mail/sdk";
const EmbeddedMailWorkspace=lazy(()=>import("@zoeskoul/zoemail-ui").then(m=>({default:m.MailWorkspace})));

import type { ZoeBuildMode } from "@/components/builder/ZoeBuildModeTabs";

import {
  ZoeBuildPromptComposer,
  type ZoeBuildPromptSubmission,
} from "@/components/builder/ZoeBuildPromptComposer";


import {
  formatZoeBuildPlan,
  requestZoeBuildPlan,
} from "@/lib/build/requestZoeBuildPlan";

import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";

import type {BuildWorkspaceShellProject} from "./BuildWorkspaceClient";
import {projectSuggestions,suggestionInventory,type SuggestionFeatures} from "@/components/builder/projectSuggestions";
import ProjectRevisionHistory from "./ProjectRevisionHistory";
import resizeStyles from "./ProjectBuilderShellResize.module.css";
import {
  clampZoeChatWidth,
  zoeChatWidthLimit,
  ZOE_CHAT_DEFAULT_WIDTH,
  ZOE_CHAT_MIN_WIDTH,
  ZOE_CHAT_DESKTOP_MIN_WIDTH,
} from "@/lib/build/projectAssistantResize";
import HistoryPreviewTransition from "./HistoryPreviewTransition";
import { historySwitchHasSettled } from "@/lib/build/historySwitchReadiness";
import { mayHydratePreparedDependencySource, mayHydrateObservedSavedHead } from "@/lib/build/preparedDependencyReplayPolicy";
import { preserveVersionWorkspaceView } from "@/lib/build/preserveVersionWorkspaceView";
import { needsDependencyRecoveryAssistance } from "@/lib/build/historyDependencyReview";
import { type Section as SiteSettingsSection } from "./SiteSettingsWorkspacePanel";
import type { ZoeSourceEditProposal } from "@/lib/build/zoeTargetedSourceEdit";
import {readZoeMediaPlacementReceipt,verifyZoeMediaPlacement,verifyAppliedZoeNativeMediaEdits,type ZoeMediaPlacementReceipt} from "@/lib/build/zoeMediaPlacement";
import StripeCheckoutReturnNotice from "./StripeCheckoutReturnNotice";
import ZoeThinkingPanel, {type ZoeThinkingPhase} from "./ZoeThinkingPanel";
import {submitReviewedCandidateApproval} from "@/lib/build/zoeReviewedCandidateIdentity";
import {type ZoeGenerationReply} from "@/lib/build/zoeGenerationContinuation";
import {ZoeEditStreamFailure} from "@/lib/build/zoeEditEventStream";
import {isAiCreditShortage,isAiCreditShortageCode,ZoeAiCreditShortageError} from "@/lib/billing/creditShortage";
import {AI_REPAIR_CREDIT_SHORTAGE_MESSAGE,aiCreditShortageMessage,zoeAiBillingAction} from "@/lib/build/zoeAiBillingAction";
import ZoeBillingActionLinks from "@/components/builder/ZoeBillingActionLinks";
import {parseInitialBuildGeneration,type InitialBuildGeneration} from "@/lib/build/initialBuildGenerationContract";
import {isZoeOperationUuid} from "@/lib/build/aiBillingOperationIdentity";
import {pendingZoeTaskWatchHandoff, readZoeTaskWatch, zoeTaskWatchRetryAfter, type ZoeTaskWatchHandoff} from "@/lib/build/zoeTaskWatch";
import {completeAiBrowserAttempt} from "@/lib/build/aiBrowserAttemptRecovery";
import {submitFreshZoeEditorCommand,ZoeFreshSubmissionError} from "@/lib/build/zoeFreshEditorSubmission";
import { ZOEBUILD_SESSION_EXPIRED_EVENT, ZOEBUILD_SESSION_RENEWED_EVENT } from "@/lib/auth/useBuilderSessionContinuity";
import type { ZoeSemanticIntent } from "@/lib/build/zoeSemanticIntent";
import { PublishProjectButton, ProjectPublishingProvider, type PublishedDeploymentView } from "@/components/builder/PublishProjectButton";
import { useZoeBuildMaintenancePreviewPause } from "@/components/builder/ZoeBuildMaintenance";
import { ZoeFileGlyph } from "@/components/builder/ZoeFileAction";
import { useProjectDevelopmentPreview } from "@/components/builder/useProjectDevelopmentPreview";
import { PersistentReactPreviewSlot } from "@/components/builder/PersistentReactPreviewHost";
import { fetchAuthoritativeAppliedProject, fetchAuthoritativeCurrentBuildProject,fetchAuthoritativeReferenceShellProject } from "@/lib/build/fetchAuthoritativeAppliedProject";
import { verifyAppliedZoeSource } from "@/lib/build/verifyAppliedZoeSource";
import actionStyles from "./ZoeAssistantActions.module.css";
import ZoeGenerationEmailNotice from "./ZoeGenerationEmailNotice";
import activityStyles from "./ZoeActivityText.module.css";
import ZoeAssistantMessage from "./ZoeAssistantMessage";
import ZoeChatInteractionCard from "./ZoeChatInteractionCard";
import ZoeProductionDatabaseQueryCard from "./ZoeProductionDatabaseQueryCard";
import {readZoeProductionQueryCard,PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT} from "@/lib/build/zoeDatabaseRecordQuery";
import ShopifyAgentApproval from "./ShopifyAgentApproval";
import {readZoeChatInteraction} from "@/lib/build/zoeChatInteraction";
import { ZoeBuildSkeleton } from "@/components/builder/ZoeBuildSkeleton";
import ZoeChatGeneratedVideo from "./ZoeChatGeneratedVideo";
import {readZoeVideoChatReceipt, videoChatRejectionAt, videoChatRejectionMessage, isZoeVideoChatReceiptRejected} from "@/lib/build/zoeChatVideoGeneration";
import ZoeChatGeneratedImage from "./ZoeChatGeneratedImage";
import ZoeChatActivityRow from "./ZoeChatActivityRow";
import ZoeGeneratedDocumentCard from "@/components/builder/ZoeGeneratedDocumentCard";
import {readZoeChatGeneratedDocument} from "@/lib/build/zoeChatGeneratedDocument";
import {readZoeChatGeneratedImage} from "@/lib/build/zoeChatGeneratedImage";
import {chatDraftForTurn, type ZoeChatDraft} from "@/lib/build/zoeChatMessageActions";
import {ZOE_MEDIA_IMPORT,ZOE_MEDIA_UPDATED} from "@/components/builder/useZoeProjectMediaExplorer";
import { makeZoeChatTurn, type ZoeChatTurn } from "@/lib/build/zoeChatTurns";
import { serializeZoeConversationHistory } from "@/lib/build/zoeConversationContext";
import { mergeZoeChatHistory, mergeZoeChatSnapshot, readZoeChatHistoryPayload, readZoeChatTimelinePayload, reconcileZoeChatTimelinePage, preferCompletedZoeChatStep, groupZoeChatImageRows, groupZoeChatModelRows, groupCompletedActivity, type ZoeChatTimelinePage } from "@/lib/build/zoeChatHistoryClient";
import {matchingZoeVersionScope,decodeZoeVersionChatScope,decodeZoeSourceHistoryChatScope,type ZoeVersionChatScope} from "@/lib/build/zoeVersionChatScope";
import {keepReviewedProposal, recoverReviewedProposal, clearReviewedProposal} from "@/lib/build/zoeReviewedProposalSessionV12K11N";
import { resolveZoeChatFollowState } from "@/lib/build/zoeChatAutoFollow";
import { describeZoeActionReceipt } from "@/lib/build/zoeConversationV2";
import { createZoeApplyProgress, ZOE_APPLY_STAGE_LABELS, type ZoeApplyStage } from "@/lib/build/zoeApplyProgress";
import { ZOE_EDIT_MAX_FILES } from "@/lib/build/zoeSourceEditLimits";
import { createZoeScopedRead } from "@/lib/build/zoeScopedRead";
import { createZoeAssistantRequestControl, requestZoeAgentStop, zoeComposerRequestPhase, type ZoeAssistantRequestPhase } from "@/lib/build/zoeAssistantRequestControl";
import {readZoeAppliedRepairRevision} from "@/lib/build/zoeSavedRepairScope";
import {canPrepareZoeRepair, hasZoeScopedCompilerEvidence, matchesZoeAppliedRevision, zoeSavedEditNoticeKey, type ZoeAppliedRevision, type ZoeUndoScope} from "@/lib/build/zoeRevisionRecovery";
import { createZoeRevisionDiagnosticFence, readZoeSavedRevisionDiagnostic, describeZoeSavedRevisionDiagnostic, describeZoeSavedRevisionHttpFailure, type ZoeSavedRevisionDiagnostic } from "@/lib/build/zoeSavedRevisionDiagnostic";

type ZoeMediaSourceEditProposal=ZoeSourceEditProposal & {placementAssetId?:string;placementUsage?:ZoeSemanticIntent["placementUsage"]};
import {readRetainedGenerationTarget,type RetainedGenerationTarget} from "@/lib/build/zoeRetainedGenerationCommand";
import {RetainedGenerationReauthorization} from "./RetainedGenerationReauthorization";
import {groupSavedGenerationTasks,savedDraftPresentation,preferredSavedGenerationTaskId,nextZoeTaskStatusPoll,savedGenerationResumeOptions,readSavedProviderRecovery,initialApplicationPresentation,type SavedGenerationTask} from "@/lib/build/zoeSavedGenerationTasks";

const BuildWorkspaceClient=lazy(()=>import("./BuildWorkspaceClient"));
const SiteSettingsWorkspacePanel=lazy(()=>import("./SiteSettingsWorkspacePanel"));

export default function ProjectBuilderShell(props: {
  locale: string;
  commerceEnabled: boolean;
  thumbnailsEnabled?: boolean;
  showOlderDrafts?: boolean;
  shopifyConnectable:boolean;
  project: BuildWorkspaceShellProject;
  initialScope?:ZoeVersionChatScope;
  initialAppliedRevision?:ZoeAppliedRevision|null;
  suggestionFeatures?:SuggestionFeatures;
  referenceMode?:boolean;

  initialDeployment?: PublishedDeploymentView | null;
  privateHydrationAllowed?: boolean;
  initialGeneration?:InitialBuildGeneration|null;
  initialApplicationRequested?:boolean;
  initialHomepageAttemptScope?:string;
  initialReceiptOperation?:string|null;
  generationEmailEnabled?:boolean;
}) {
  useEffect(()=>{
    // View metadata is best-effort and never delays editor hydration or preview.
    const controller=new AbortController();
    void fetch(`/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/view`,{method:"POST",credentials:"same-origin",cache:"no-store",signal:controller.signal}).catch(()=>{});
    return ()=>controller.abort();
  },[props.project.buildProjectId]);
  const initialRetryRef=useRef<{operationId:string;executionId:string;projectId:string}|null>(null);
  const [mode, setMode] =
    useState<ZoeBuildMode>("preview");
  const [mailProposal,setMailProposal]=useState<{projectId:string;value:string}>();

  // Keep the same editor mounted once opened, including drafts, tabs and selection.
  const [openedCode,setOpenedCode]=useState(false);
  useEffect(()=>{if(mode==="code")setOpenedCode(true);},[mode]);
  const [importRequest,setImportRequest]=useState<{event:CustomEvent;epoch:number}|null>(null);
  const referenceMode=props.referenceMode ?? !!props.project.editorReferences;
  const [settingsOpen, setSettingsOpen] =
    useState(false);

  const [chatWidth, setChatWidth] = useState(ZOE_CHAT_DEFAULT_WIDTH);
  const [viewportWidth, setViewportWidth] = useState(0);
  const chatDragRef = useRef<{pointerId: number; left: number} | null>(null);
  const chatFrameRef = useRef<HTMLDivElement | null>(null);
  const chatWidthRef = useRef(ZOE_CHAT_DEFAULT_WIDTH);
  const chatStorageKey = "zoebuild:chat-rail-width:v1";

  // Resize against this project frame, not the global window. The chat
  // can approach either edge while the separator stays reachable.
  const measuredFrameWidth = () =>
    chatFrameRef.current?.getBoundingClientRect().width || window.innerWidth;

  useLayoutEffect(() => {
    const applyFrameSize = () => {
      const available = measuredFrameWidth();
      setViewportWidth(available);
      setChatWidth(current => {
        const next = clampZoeChatWidth(current, available);
        chatWidthRef.current = next;
        return next;
      });
    };
    applyFrameSize();
    try {
      const saved = window.localStorage.getItem(chatStorageKey);
      if (saved !== null && saved.trim() !== "") {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) {
          const width = clampZoeChatWidth(parsed, measuredFrameWidth());
          chatWidthRef.current = width;
          setChatWidth(width);
        }
      }
    } catch { /* Private browsing never prevents opening the editor. */ }
    const observer = typeof ResizeObserver === "undefined" ? null
      : new ResizeObserver(applyFrameSize);
    if (chatFrameRef.current) observer?.observe(chatFrameRef.current);
    window.addEventListener("resize", applyFrameSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", applyFrameSize);
    };
  }, []);

  const effectiveChatWidth = clampZoeChatWidth(chatWidth, viewportWidth);
  const saveChatWidth = (width: number) => {
    const next = clampZoeChatWidth(width, measuredFrameWidth());
    chatWidthRef.current = next;
    setChatWidth(next);
    try { window.localStorage.setItem(chatStorageKey, String(next)); }
    catch { /* Keep the UI usable when storage is unavailable. */ }
  };

  // Only an explicit application import opens Code; standalone media stays in chat.
  useEffect(() => {
    const open = (event:Event) => {
      if (!(event instanceof CustomEvent) ||
          event.detail?.buildProjectId !== props.project.buildProjectId) return;
      // A still-loading Code chunk has no listener yet. Consume the event once
      // on mount, only for this source head.
      setImportRequest({event,epoch:activeEditorEpochRef.current});
      setSettingsOpen(false);
      setMode("code");
    };
    window.addEventListener(ZOE_MEDIA_IMPORT,open);
    return () => {
      window.removeEventListener(ZOE_MEDIA_IMPORT,open);
    };
  },[props.project.buildProjectId]);

  const [commerceCandidate, setCommerceCandidate] = useState<string | null>(null);
  const [assistantSettingsSection, setAssistantSettingsSection] = useState<SiteSettingsSection | undefined>();
  const [assistantNavigationVersion, setAssistantNavigationVersion] = useState(0);
  useEffect(() => {
    const url=new URL(window.location.href);
    if(url.searchParams.get("shopify")==="connected"){
      url.searchParams.delete("shopify");window.history.replaceState(window.history.state,"",url.pathname+url.search+url.hash);
    }
  }, []);

  const [previewWorkspace, setPreviewWorkspace] =
    useState(props.project.workspace);
  const [previewSourceVersion, setPreviewSourceVersion] =
    useState(props.project.sourceVersion);
  // Keep a freshly restored snapshot exact while the user reviews it. An
  // automatic dependency repair could otherwise create another source revision.
  const [restoredVersionPinned, setRestoredVersionPinned] = useState<number | null>(null);
  const [codeDirty, setCodeDirty] =
    useState(false);
  // This ref is updated synchronously from editor events so in-flight AI saves
  // cannot discard manual work using an out-of-date async state closure.
  const codeDirtyRef = useRef(false);
  const [previewResolutionTarget,setPreviewResolutionTarget]=useState<HTMLDivElement|null>(null);

  // Keep the editor and preview in sync with the canonical saved source after
  // an AI apply, without remounting the Zoé conversation or entire page.
  const [editorProject, setEditorProject] = useState(props.project);
  // Editor path/tabs/splitter are UI state, never part of version source fidelity.
  const editorViewRef = useRef(props.project.workspace);
  const [editorHydrationEpoch, setEditorHydrationEpoch] = useState(0);
  // The preview transition is independent of editor hydration. Only the preview
  // pane waits for runner acknowledgement; the editor/chat stay usable once
  // the saved files are hydrated.
  const [historySwitch, setHistorySwitch] = useState<{target:number;sourceVersion:number|null;restoreError:boolean}|null>(null);
  // The server's monotonic concurrency token is distinct from the selected
  // saved-history version. Never trust an old editor callback after hydration.
  const activeEditorEpochRef = useRef(editorHydrationEpoch);
  activeEditorEpochRef.current = editorHydrationEpoch;
  const previewSourceTokenRef = useRef(previewSourceVersion);
  previewSourceTokenRef.current = previewSourceVersion;
  const authoritativeRefreshInFlightRef = useRef<Promise<boolean> | null>(null);
  // Async readers must use the latest rendered mutation/proposal fences, not
  // the render that happened to start a network request.
  const authoritativeRefreshViewRef = useRef({blocked:false,historySwitch:false});

  async function reconcileStalePreview(
    attemptedSourceVersion: number,
    allowEqualAfterBootstrap = false,
    observedHead?: Readonly<{sourceVersion:number;signal:AbortSignal}>,
  ): Promise<boolean> {
    if (authoritativeRefreshInFlightRef.current) return authoritativeRefreshInFlightRef.current;
    // Do not throw away unsaved files, pending AI proposals, or a concurrent
    // selection while a stale preview is being reconciled.
    const projectId = props.project.buildProjectId;
    const blocked = () => currentChatProjectRef.current !== projectId ||
      codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current ||
      historyRestoreInFlightRef.current || authoritativeRefreshViewRef.current.blocked ||
      Boolean(observedHead && (observedHead.signal.aborted || authoritativeRefreshViewRef.current.historySwitch));
    if (blocked()) return false;
    const initialEpoch = chatScopeEpochRef.current;
    const isCurrent = () => !blocked() && chatScopeEpochRef.current === initialEpoch;
    // The editor may already have received a newer authoritative revision
    // from a concurrent restore/save. In that case just restart its preview.
    if (previewSourceTokenRef.current !== attemptedSourceVersion)
      return previewSourceTokenRef.current > attemptedSourceVersion;
    const task = (async () => {
      try {
        const request={
          buildProjectId: projectId,
          ...(observedHead ? {signal:observedHead.signal} : {}),
        };
        const latest = referenceMode && (attemptedSourceVersion>0 || observedHead?.sourceVersion)
          ? await fetchAuthoritativeReferenceShellProject(request)
          : await fetchAuthoritativeCurrentBuildProject(request);
        if (!isCurrent()) return false;
        if (previewSourceTokenRef.current !== attemptedSourceVersion)
          return previewSourceTokenRef.current > attemptedSourceVersion;
        const canHydrate = observedHead
          ? mayHydrateObservedSavedHead(attemptedSourceVersion, observedHead.sourceVersion, latest.sourceVersion)
          : mayHydratePreparedDependencySource(attemptedSourceVersion, latest.sourceVersion, allowEqualAfterBootstrap);
        if (!canHydrate) return false;
        // A new server source is already saved; rehydrate, never PATCH and never
        // append to user-visible history. Remount the editor from that baseline.
        setEditorProject({...latest, workspace:preserveVersionWorkspaceView(latest.workspace,editorViewRef.current)});
        setPreviewWorkspace(latest.workspace);
        setPreviewSourceVersion(latest.sourceVersion);
        previewSourceTokenRef.current = latest.sourceVersion;
        // When dependency preparation advances the concurrency token, keep
        // the selected historical version's preview transition aligned with it.
        setHistorySwitch(current => current?.sourceVersion === attemptedSourceVersion
          ? {...current, sourceVersion: latest.sourceVersion, restoreError: false} : current);
        setRestoredVersionPinned(current => current === attemptedSourceVersion
          ? latest.sourceVersion : current);
        invalidateSavedRevisionDiagnostics();
        codeDirtyRef.current = false;
        setCodeDirty(false);
        setEditorHydrationEpoch(current => current + 1);
        try {
          if (await resolveChatScope(latest.sourceVersion, true)) await ensureChatHistoryLoaded();
          else throw Error("Saved conversation scope unavailable");
        } catch {
          // A late failed history read cannot erase a newer project/revision.
          if (currentChatProjectRef.current !== projectId || chatScopeEpochRef.current !== initialEpoch ||
              previewSourceTokenRef.current !== latest.sourceVersion || observedHead?.signal.aborted) return true;
          chatScopeRef.current = null;
          setChatSavedVersion(null);
          setChatSnapshotReady(false);
          historyLoadRef.current = null;
          chatHistoryRef.current = [];
          setMessages([]);
          setChatHistoryError("Zoé couldn't restore this version's conversation. AI is paused.");
        }
        return true;
      } catch {
        return false;
      }
    })();
    authoritativeRefreshInFlightRef.current = task;
    try { return await task; }
    finally { if (authoritativeRefreshInFlightRef.current === task) authoritativeRefreshInFlightRef.current = null; }
  }


  // Browser preview is now exclusive to the registered TanStack Start stack.
  // The historical variable name is retired with the remaining shell cleanup.
  // Let the composer paint before scheduling preview admission and installation.
  const [previewReady,setPreviewReady]=useState(false);
  useEffect(()=>{
    let paint=0;
    const frame=requestAnimationFrame(()=>{paint=requestAnimationFrame(()=>setPreviewReady(true));});
    return ()=>{cancelAnimationFrame(frame);cancelAnimationFrame(paint);};
  },[]);
  const reactPreviewEnabled =
    props.project.stackId === "tanstack-start-v1" && previewReady;

  const [assistantChecking, setAssistantChecking] = useState(false);
  const [applyingFileEdit, setApplyingFileEdit] = useState(false);
  const [verifyingSavedBuild, setVerifyingSavedBuild] = useState(false);
  const [
    applyingPlan,
    setApplyingPlan,
  ] =
    useState(false);

  const [observedViteError, setObservedViteError] = useState<{projectId:string;sourceVersion:number;kind:"vite"|"startup"}|null>(null);
  const [lastAppliedRevision, setLastAppliedRevision] = useState<ZoeAppliedRevision|null>(props.initialAppliedRevision??null);
  // Presentation only: retain a small per-editor dismissal set across watcher refreshes.
  const [dismissedEditNotices,setDismissedEditNotices]=useState<readonly string[]>([]);
  const [repairAttempted, setRepairAttempted] = useState<string|null>(null);
  const repairAttemptsRef = useRef(new Set<string>());
  const autoVerificationAttemptsRef = useRef(new Set<string>());
  const [autoRepairEnabled,setAutoRepairEnabled] = useState(false);
  const autoRepairEnabledRef = useRef(false);
  const platformMaintenancePaused = useZoeBuildMaintenancePreviewPause();
  type WorkingView={projectId:string;executionId:string;baseVersion:number;cursor:number;sequence:number;latest:number;paths:string[]};
  const [working,setWorking]=useState<WorkingView|null>(null);
  const [observedSavedHead,setObservedSavedHead]=useState<{projectId:string;version:number}|null>(null);
  const [restoredExecution,setRestoredExecution]=useState<string|null>(null);
  const candidate=working?.projectId===props.project.buildProjectId&&working.baseVersion===previewSourceVersion?working:null;
  const live=candidate&&!codeDirty&&!historySwitch&&restoredExecution!==candidate.executionId?candidate:null;
  // Only a privately attested working batch may preview before the first save.
  // A task status response is only a hint to read the authoritative head.
  // Retain the prior working frame while that read is pending; never admit
  // the hinted revision or prepare dependencies against the old workspace.
  const pendingSavedHead=!live&&!historySwitch&&!codeDirty&&
    observedSavedHead?.projectId===props.project.buildProjectId&&observedSavedHead.version>previewSourceVersion
    ? observedSavedHead.version : null;
  const initialStarterPending = previewSourceVersion === 0 && !live && pendingSavedHead===null;
  const selectedPreview=live?.cursor??pendingSavedHead??previewSourceVersion;
  const reactPreview = useProjectDevelopmentPreview({
    enabled: reactPreviewEnabled && !initialStarterPending && !platformMaintenancePaused,
    buildProjectId: props.project.buildProjectId,
    sourceVersion: selectedPreview,
    workspace: previewWorkspace,
    sourceAdoptionPending: pendingSavedHead!==null,
    allowDependencyBootstrap: !codeDirty && !initialStarterPending,
    onDevelopmentError: (sourceVersion,kind="vite") => {
      if (currentChatProjectRef.current !== props.project.buildProjectId || codeDirtyRef.current ||
          previewSourceTokenRef.current !== sourceVersion) return;
      setObservedViteError({projectId:props.project.buildProjectId,sourceVersion,kind});
    },
    onPreviewDocumentReady: (sourceVersion) => {
      setObservedViteError(current =>
        current?.kind === "startup" &&
        current.projectId === props.project.buildProjectId &&
        current.sourceVersion === sourceVersion ? null : current);
    },
    // Synchronous mutation fences, not a broad pause during model generation.
    renewalPaused: () => sourceApplyInFlightRef.current || historyRestoreInFlightRef.current,
    // The server's explicit drain response activates this wait, never mere AI activity.
    maintenancePaused: () => assistantRequestInFlight.current || sourceApplyInFlightRef.current || historyRestoreInFlightRef.current || backgroundActive,
    thumbnailsEnabled: !live&&props.thumbnailsEnabled,
    thumbnailPaused: pendingSavedHead!==null || codeDirty || assistantChecking || applyingFileEdit || applyingPlan ||
      verifyingSavedBuild || Boolean(historySwitch),
    restoredDependencyPinned: restoredVersionPinned === previewSourceVersion,
    onSourceConflict: reconcileStalePreview,
    // Only invoked after a successful owner-authorized dependency bootstrap.
    // An exact-lock adoption may leave sourceVersion unchanged; refresh the
    // authoritative workspace without reloading the entire browser page.
    onDependencyPrepared: (version) => reconcileStalePreview(version, true),
  });

  // A same-project, previously confirmed working frame may remain visible
  // during a source transition, but cannot be reported as the selected head.
  const warmSavedUpdate = !historySwitch && restoredVersionPinned !== previewSourceVersion && !codeDirty &&
    reactPreview?.runtimeMode === "native" && reactPreview.hmrConnection !== "reconnecting" &&
    reactPreview.state === "ready" && Boolean(reactPreview.src) &&
    reactPreview.confirmedSourceVersion !== selectedPreview;
  const visibleReactPreview = reactPreview && reactPreview.confirmedSourceVersion !== selectedPreview
    ? {...reactPreview, src:warmSavedUpdate&&(!!live||isWorkingPreviewCursor(reactPreview.lastVisibleSourceVersion))?reactPreview.src:null,
        state:reactPreview.state === "error" || reactPreview.state === "paused" ? reactPreview.state :
        warmSavedUpdate ? "syncing" as const : "starting" as const,
        ...(warmSavedUpdate&&(!!live||isWorkingPreviewCursor(reactPreview.lastVisibleSourceVersion))?{message:"Showing the last confirmed preview while the next source batch is prepared."}:{})}
    : reactPreview;
  useEffect(() => {
    // A late but correctly source-acknowledged preview must dismiss the overlay,
    // even if a previous deadline or restore confirmation had marked it failed.
    if (!historySwitch || historySwitch.sourceVersion === null) return;
    if (historySwitchHasSettled({
      expectedSourceVersion: historySwitch.sourceVersion,
      hydratedSourceVersion: previewSourceVersion,
      acknowledgedSourceVersion: reactPreview?.confirmedSourceVersion ?? null,
      attemptedSourceVersion: reactPreview?.attemptedSourceVersion ?? null,
      previewState: reactPreview?.state ?? "starting",
    })) setHistorySwitch(null);
  }, [historySwitch, previewSourceVersion, reactPreview?.confirmedSourceVersion, reactPreview?.attemptedSourceVersion, reactPreview?.state]);

  // Preview status has ONE authority: the authenticated runner operation.
  // A client wall-clock watchdog cannot prove a restore or Vite render failed.
  // History tracks only the owner-authorized restore acknowledgement; the
  // preview hook and sandboxed iframe own subsequent preparation/render state.

  const [messages, setMessages] =
    useState<ZoeChatTurn[]>([]);
  const chatImageGroups=groupZoeChatImageRows(messages);
  const chatModelGroups=groupZoeChatModelRows(messages);
  const completedActivity=groupCompletedActivity(messages);
  // Only a newly recorded reply can animate; loaded history has no live identity.
  const [liveChatReply, setLiveChatReply] = useState<{projectId:string; turnId:string}|null>(null);
  const [messageDraft, setMessageDraft] = useState<ZoeChatDraft>();
  const [historyOpenRequest, setHistoryOpenRequest] = useState(0);
  const [historyFocusVersion, setHistoryFocusVersion] = useState<number | null>(null);
  const [historyUndoRequest,setHistoryUndoRequest] = useState<ZoeUndoScope|null>(null);
  // Follow new conversation turns and typed answer growth only while the reader
  // is at the bottom. This scrolls the thread, never the page or preview.
  const chatThreadRef = useRef<HTMLDivElement | null>(null);
  const chatFollowRef = useRef(true);
  // Layout and automatic scroll events must not be mistaken for reader intent.
  const chatScrollIntentRef = useRef<"up" | "down" | null>(null);
  const chatTouchYRef = useRef<number | null>(null);
  const chatScrollbarDragYRef = useRef<number | null>(null);
  const chatScrollFrameRef = useRef<number | null>(null);

  function noteZoeReaderScroll(direction: "up" | "down") {
    chatScrollIntentRef.current = direction;
    if (direction === "up") chatFollowRef.current = false;
  }

  function scrollZoeChatToBottom() {
    const thread = chatThreadRef.current;
    if (thread && chatFollowRef.current) thread.scrollTop = thread.scrollHeight;
  }

  function onZoeChatThreadScroll() {
    const thread = chatThreadRef.current;
    if (!thread) return;
    // Text typing / syntax highlighting can grow scrollHeight before the next
    // animation frame. An onScroll from browser scroll anchoring is NOT a user
    // request to stop following: only explicit up gestures suspend following.
    chatFollowRef.current = resolveZoeChatFollowState({
      scrollHeight: thread.scrollHeight,
      scrollTop: thread.scrollTop,
      clientHeight: thread.clientHeight,
    }, chatFollowRef.current, chatScrollIntentRef.current);
  }

  useEffect(() => {
    const thread = chatThreadRef.current;
    if (!thread || typeof MutationObserver === "undefined") return;
    const scheduleFollow = () => {
      if (!chatFollowRef.current || chatScrollFrameRef.current !== null) return;
      chatScrollFrameRef.current = window.requestAnimationFrame(() => {
        chatScrollFrameRef.current = null;
        scrollZoeChatToBottom();
      });
    };
    // The assistant's typewriter changes DOM text, not the parent messages list.
    // Observe those updates so the response stays visible as it expands.
    const observer = new MutationObserver(scheduleFollow);
    observer.observe(thread, {childList: true, subtree: true, characterData: true});
    scheduleFollow();
    return () => {
      observer.disconnect();
      if (chatScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(chatScrollFrameRef.current);
        chatScrollFrameRef.current = null;
      }
    };
  }, [props.project.buildProjectId]);

  // The displayed transcript and AI write scope follow the saved selection.
  // The server supplies a bounded, ancestry-aware prefix and the selected tail.
  const chatHistoryRef = useRef<ZoeChatTurn[]>([]);
  // An owner-scoped head supplies the selection. The transcript still verifies
  // both tokens independently, including after a restore or dependency repair.
  const initialScope=props.initialScope?.sourceVersion===props.project.sourceVersion
    ? decodeZoeVersionChatScope(props.initialScope) : null;
  const chatScopeRef = useRef<ZoeVersionChatScope|null>(initialScope);
  const chatScopeProjectRef = useRef<string|null>(initialScope?props.project.buildProjectId:null);
  const currentChatProjectRef = useRef(props.project.buildProjectId);
  currentChatProjectRef.current = props.project.buildProjectId;
  const [chatSavedVersion,setChatSavedVersion] = useState<number|null>(initialScope?.savedVersion??null);
  const [suggestionContext,setSuggestionContext]=useState<{scope:ZoeVersionChatScope;turns:ZoeChatTurn[]}|null>(null);
  const [chatSnapshotReady,setChatSnapshotReady] = useState(false);
  const historyLoadRef = useRef<Promise<void>|null>(null);
  const chatScopeEpochRef = useRef(0);
  const historyRestoreInFlightRef = useRef(false);
  const chatScopeReadRef = useRef(createZoeScopedRead<(ZoeVersionChatScope&{appliedRevision?:ZoeAppliedRevision|null}) | null>());
  const chatSnapshotReadRef = useRef(createZoeScopedRead<{
    restored: NonNullable<ReturnType<typeof readZoeChatHistoryPayload>>;
    timeline: NonNullable<ReturnType<typeof readZoeChatTimelinePayload>>;
    hasOlder: boolean;
  }>());
  const [chatScopeRefreshEpoch,setChatScopeRefreshEpoch] = useState(0);
  const historyWritesRef = useRef<Promise<void>>(Promise.resolve());
  const [chatHistoryError, setChatHistoryError] = useState<string|null>(null);
  const historyUrl = `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/history`;
  const sourceHistoryUrl = `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/source-history?scope=current`;

  const [chatHasOlder,setChatHasOlder]=useState(false);
  const [loadingEarlierChat,setLoadingEarlierChat]=useState(false);
  const chatDisplayPageRef=useRef<{projectId:string;scope:ZoeVersionChatScope;epoch:number;page:ZoeChatTimelinePage}|null>(null);
  function currentDisplayPage(scope:ZoeVersionChatScope,epoch:number){
    const current=chatDisplayPageRef.current;
    return current&&current.projectId===props.project.buildProjectId&&current.epoch===epoch&&matchingZoeVersionScope(current.scope,scope)?current.page:null;
  }
  function rememberDisplayPage(scope:ZoeVersionChatScope,epoch:number,page:ZoeChatTimelinePage){
    chatDisplayPageRef.current={projectId:props.project.buildProjectId,scope,epoch,page};
  }
  async function loadEarlierChat(){
    const scope=chatScopeRef.current,epoch=chatScopeEpochRef.current;
    const loaded=scope?currentDisplayPage(scope,epoch):null,before=loaded?.rows[0]?.clientTurnId;
    if(!scope||!before||!loaded?.hasOlder||loadingEarlierChat)return;
    setLoadingEarlierChat(true);
    try{
      const response=await fetch(`${historyUrl}?savedVersion=${scope.savedVersion}&sourceVersion=${scope.sourceVersion}&before=${encodeURIComponent(before)}`,{credentials:"same-origin",cache:"no-store"});
      const body=await response.json();
      const timeline=readZoeChatTimelinePayload(body,scope.savedVersion);
      if(!response.ok||!timeline||!matchingZoeVersionScope(decodeZoeVersionChatScope(body),scope))throw Error("Earlier chat unavailable");
      if(currentChatProjectRef.current!==props.project.buildProjectId||chatScopeEpochRef.current!==epoch||!matchingZoeVersionScope(chatScopeRef.current,scope))return;
      const latest=currentDisplayPage(scope,epoch);
      // A concurrent tail refresh may have replaced the cursor. Retry from the
      // new first confirmed row instead of splicing disconnected history pages.
      if(!latest||latest.rows[0]?.clientTurnId!==before)return;
      const page={rows:mergeZoeChatHistory(timeline,latest.rows),hasOlder:body.hasOlder===true};
      rememberDisplayPage(scope,epoch,page);
      setMessages(current=>mergeZoeChatHistory(timeline,current));setChatHasOlder(page.hasOlder);
    }catch{setChatHistoryError("Earlier messages could not be loaded. Try again.");}
    finally{setLoadingEarlierChat(false);}
  }
  function activateChatScope(scope:ZoeVersionChatScope) {
    if (chatScopeProjectRef.current === props.project.buildProjectId && matchingZoeVersionScope(chatScopeRef.current,scope)) return;
    const prior = chatScopeRef.current;
    chatDisplayPageRef.current=null;
    if (prior && (scope.savedVersion < prior.savedVersion ||
        (scope.savedVersion !== prior.savedVersion && scope.savedVersion !== scope.sourceVersion))) {
      setLiveChatReply(null);
      setMessages([]);
      chatFollowRef.current = true;
      chatScrollIntentRef.current = null;
    }
    // The separate user-instruction cache cannot cross a selected scope.
    previousAssistantInstructions.current = [];
    chatScopeProjectRef.current = props.project.buildProjectId;
    chatScopeRef.current = scope;
    setMessageDraft(undefined);
    setChatSnapshotReady(false);
    setChatHasOlder(false);
    setChatSavedVersion(scope.savedVersion);
    historyLoadRef.current = null;
    chatHistoryRef.current = [];
    // Normal forward saves retain the mounted transcript until the scoped read completes.
    setChatHistoryError(null);
  }

  function readChatScope(expectedSourceVersion:number, confirmedSnapshot?: Promise<ZoeVersionChatScope|null>) {
    const epoch = chatScopeEpochRef.current;
    const key = JSON.stringify([props.project.buildProjectId,epoch,expectedSourceVersion]);
    const promise = chatScopeReadRef.current.read(key, async () => {
      // An exact transcript read independently verifies ownership and both
      // version tokens. It can establish scope without a second HTTP lookup.
      const confirmed = await confirmedSnapshot;
      if (confirmed?.sourceVersion === expectedSourceVersion) return confirmed;
      const response = await fetch(sourceHistoryUrl,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(20_000)});
      const body:unknown = await response.json().catch(()=>null);
      if (!response.ok) return null;
      const scope=decodeZoeSourceHistoryChatScope(body,expectedSourceVersion);
      return scope?{...scope,appliedRevision:readZoeAppliedRepairRevision((body as Record<string,unknown>).appliedRevision,props.project.buildProjectId,scope.sourceVersion,scope.savedVersion)}:null;
    });
    return {key,epoch,promise};
  }

  async function resolveChatScope(expectedSourceVersion:number, forceRead = false):Promise<boolean> {
    if (currentChatProjectRef.current !== props.project.buildProjectId || previewSourceTokenRef.current !== expectedSourceVersion) return false;
    // A restore invalidates scope even if the concurrency token is unchanged.
    if (!forceRead && chatScopeProjectRef.current === props.project.buildProjectId &&
        chatScopeRef.current?.sourceVersion === expectedSourceVersion) return true;
    const {key,epoch,promise} = readChatScope(expectedSourceVersion);
    try {
      const scope = await promise;
      if (!scope || currentChatProjectRef.current !== props.project.buildProjectId ||
          chatScopeEpochRef.current !== epoch || previewSourceTokenRef.current !== expectedSourceVersion) return false;
      if("appliedRevision" in scope)setLastAppliedRevision(scope.appliedRevision??null);
      activateChatScope(scope);
      return true;
    } finally {
      chatScopeReadRef.current.release(key,promise);
    }
  }

  // This read does not activate any scope or mutate visible chat state. It can
  // overlap source hydration; only an exact current scope may consume it.
  function readChatSnapshot(scope:ZoeVersionChatScope,epoch:number) {
    const key = JSON.stringify([props.project.buildProjectId,epoch,scope.sourceVersion,scope.savedVersion]);
    const promise = chatSnapshotReadRef.current.read(key,async () => {
      const url = `${historyUrl}?savedVersion=${scope.savedVersion}&sourceVersion=${scope.sourceVersion}`;
      const response = await fetch(url,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(20_000)});
      const payload:unknown = await response.json().catch(()=>null);
      const restored = readZoeChatHistoryPayload(payload);
      const timeline = readZoeChatTimelinePayload(payload,scope.savedVersion);
      const responseScope = decodeZoeVersionChatScope(payload);
      if (!response.ok || !restored || !timeline || !matchingZoeVersionScope(responseScope,scope))
        throw new Error("Chat history could not be restored.");
      return {restored,timeline,hasOlder:(payload as Record<string,unknown>).hasOlder===true};
    });
    return {key,promise};
  }

  async function ensureChatHistoryLoaded():Promise<void> {
    const version = previewSourceTokenRef.current;
    if (chatScopeProjectRef.current !== props.project.buildProjectId || chatScopeRef.current?.sourceVersion !== version) {
      if (!await resolveChatScope(version)) throw new Error("Chat version is changing.");
    }
    const scope = chatScopeRef.current;
    if (!scope || currentChatProjectRef.current !== props.project.buildProjectId ||
        chatScopeProjectRef.current !== props.project.buildProjectId || scope.sourceVersion !== version || previewSourceTokenRef.current !== version)
      throw new Error("Chat version unavailable.");
    if (historyLoadRef.current) return historyLoadRef.current;
    const task = (async () => {
      const epoch = chatScopeEpochRef.current;
      const {key,promise} = readChatSnapshot(scope,epoch);
      let snapshot: Awaited<typeof promise>;
      try { snapshot = await promise; }
      finally { chatSnapshotReadRef.current.release(key,promise); }
      const {restored,timeline,hasOlder} = snapshot;
      // A late response from V1 must never replace the visible V2 conversation.
      if (currentChatProjectRef.current !== props.project.buildProjectId ||
          previewSourceTokenRef.current !== scope.sourceVersion ||
          chatScopeEpochRef.current !== epoch || !matchingZoeVersionScope(chatScopeRef.current,scope)) return;
      const local = chatHistoryRef.current;
      chatHistoryRef.current = mergeZoeChatHistory(restored,local).slice(-120);
      const previous=currentDisplayPage(scope,epoch);
      const page=reconcileZoeChatTimelinePage(previous,{rows:timeline,hasOlder});
      rememberDisplayPage(scope,epoch,page);
      const display=mergeZoeChatSnapshot(page.rows,restored,local);
      // Only exact-scope previously confirmed rows can extend the server page.
      // A slower snapshot must not roll a completed live step back to running.
      setMessages(current=>{
        if(!previous)return display;
        const known=new Map(current.map(row=>[row.clientTurnId,row]));
        return display.map(row=>preferCompletedZoeChatStep(row,known.get(row.clientTurnId)));
      });
      setSuggestionContext({scope,turns:restored.slice(-24)});
      setChatHasOlder(page.hasOlder);
      setChatSnapshotReady(true);
      // A successful same-scope read clears only hydration errors, not a failed write.
      setChatHistoryError(current=>current==="Zoé couldn't verify this version's conversation. No AI request was sent." ||
        current==="Zoé's conversation is unavailable for this version. No AI request was sent." ||
        current==="Zoé couldn't restore this version's conversation. AI is paused." ? null : current);
    })();
    const guarded = task.catch(error => {
      if (historyLoadRef.current === guarded) {
        historyLoadRef.current = null; // allow a safe retry on the same version
        if (chatScopeRef.current)
          setChatHistoryError("Zoé couldn't verify this version's conversation. No AI request was sent.");
      }
      throw error;
    });
    historyLoadRef.current = guarded;
    return guarded;
  }

  // The source-history endpoint is authoritative for the selected saved version.
  // Dependency repairs may advance the CAS token without switching versions.
  useEffect(() => {
    const epoch = chatScopeEpochRef.current;
    const projectId = props.project.buildProjectId;
    let disposed = false;
    void (async () => {
      const ready = await resolveChatScope(previewSourceVersion);
      if (disposed) return;
      if (ready) await ensureChatHistoryLoaded();
      else throw new Error("Conversation scope unavailable");
    })().catch(() => {
      // A false scope result is a failure, not an indefinite loading state.
      // Never clear the conversation of a different project or newer revision.
      if (!disposed && currentChatProjectRef.current===projectId && chatScopeEpochRef.current === epoch && previewSourceTokenRef.current === previewSourceVersion) {
        chatScopeRef.current = null;
        setChatSavedVersion(null);
        setChatSnapshotReady(false);
        historyLoadRef.current = null;
        chatHistoryRef.current = [];
        setMessages([]);
        setChatHistoryError("Zoé's conversation is unavailable for this version. No AI request was sent.");
      }
    });
    return ()=>{disposed=true;};
  },[props.project.buildProjectId,previewSourceVersion,chatScopeRefreshEpoch]);

  function recordChatTurn(role:ZoeChatTurn["role"],text:string) {
    const scope = chatScopeRef.current;
    if (!scope || previewSourceTokenRef.current !== scope.sourceVersion) {
      setChatHistoryError("Zoé is loading this version's conversation. Try again after it appears.");
      return;
    }
    if (role === "user") {chatFollowRef.current = true;chatScrollIntentRef.current = null;}
    const turn:ZoeChatTurn = {...makeZoeChatTurn(role,text),clientTurnId:crypto.randomUUID(),savedVersion:scope.savedVersion};
    setLiveChatReply(role === "assistant" && turn.clientTurnId
      ? {projectId:props.project.buildProjectId,turnId:turn.clientTurnId} : null);
    chatHistoryRef.current = [...chatHistoryRef.current,turn].slice(-120);
    setMessages(current => [...current,turn]);
    historyWritesRef.current = historyWritesRef.current.catch(()=>{}).then(async () => {
      const response = await fetch(historyUrl,{method:"POST",credentials:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({...scope,role:turn.role,text:turn.text,clientTurnId:turn.clientTurnId})});
      if (!response.ok) throw new Error("Chat turn could not be saved");
    });
    void historyWritesRef.current.catch(() => {
      if (matchingZoeVersionScope(chatScopeRef.current,scope))
        setChatHistoryError("Part of this version's conversation wasn't saved. Keep this tab open.");
    });
  }
  // When a request is paused for unsaved source, preserve its preceding context.
  const deferredHistoryRef = useRef<readonly string[] | null>(null);
  // Keep only the user's latest blocked prompt in memory. No provider call or
  // billable operation ID is created until the local source is saved.
  const deferredAssistantSubmission = useRef<ZoeBuildPromptSubmission | null>(null);
  const [hasDeferredAssistantSubmission, setHasDeferredAssistantSubmission] = useState(false);
  // Synchronous request lock prevents two near-simultaneous Build submissions.
  const assistantRequestInFlight = useRef(false);
  const assistantControlRef = useRef<ReturnType<typeof createZoeAssistantRequestControl> | null>(null);
  const [assistantRequestPhase, setAssistantRequestPhase] = useState<ZoeAssistantRequestPhase | null>(null);
  const [assistantStopNotice, setAssistantStopNotice] = useState<string | null>(null);
  function stopAssistantRequest() {
    if (assistantControlRef.current?.cancel()) {
      setAssistantRequestPhase("stopping");
      setThinkingSummary("");setThinkingCommentary(null);
    }
  }
  useEffect(() => {
    // A departing editor must never auto-apply a late generation result.
    return () => { assistantControlRef.current?.release(); };
  }, [props.project.buildProjectId]);
  // Logical retries survive a same-tab refresh in short-lived sessionStorage.
  // No prompt, media contents, provider output or financial balance is stored.
  // Preserve the existing, user-instruction-only journal for unresolved attempts.
  const previousAssistantInstructions = useRef<string[]>([]);
  useEffect(() => {
    // Follow layout changes on submitted turns, completed replies, and status.
    scrollZoeChatToBottom();
  }, [messages.length, assistantChecking]);
  const [thinkingPhase, setThinkingPhase] = useState<ZoeThinkingPhase>("checking");
  const [thinkingSummary, setThinkingSummary] = useState("");
  const [thinkingCommentary, setThinkingCommentary] = useState<{projectId:string;sourceVersion:number;text:string}|null>(null);
  const [videoActivity,setVideoActivity]=useState<{projectId:string;jobId:string;submitting:boolean}|null>(null);
  const [assistantAuthNeeded, setAssistantAuthNeeded] = useState(false);
  const AUTHORITY_UNAVAILABLE_MESSAGE = "Zoéskoul session verification is temporarily unavailable. Your session has not been marked expired. Retry after the service recovers; no project source was changed.";
  useEffect(() => {
    const expired = () => setAssistantAuthNeeded(true);
    const renewed = () => setAssistantAuthNeeded(false);
    window.addEventListener(ZOEBUILD_SESSION_EXPIRED_EVENT, expired);
    window.addEventListener(ZOEBUILD_SESSION_RENEWED_EVENT, renewed);
    return () => {
      window.removeEventListener(ZOEBUILD_SESSION_EXPIRED_EVENT, expired);
      window.removeEventListener(ZOEBUILD_SESSION_RENEWED_EVENT, renewed);
    };
  }, []);

  const [
    pendingPlan,
    setPendingPlan,
  ] =
    useState<
      Awaited<
        ReturnType<
          typeof requestZoeBuildPlan
        >
      > |
      null
    >(null);

  // Bind every full-source replacement proposal to the version it was planned for.
  const pendingPlanBaseVersion = useRef<number | null>(null);
  const [pendingFileEdit, setPendingFileEdit] = useState<ZoeMediaSourceEditProposal | null>(null);
  const [reviewRecoveryNotice, setReviewRecoveryNotice] = useState<string | null>(null);
  // Discover private server checkpoints, independent of the temporary browser
  // billing journal. Never automatically resume a previously admitted paid run.
  const [applicationRequested,setApplicationRequested]=useState(props.initialApplicationRequested===true);
  const [savedTaskList,setSavedTaskList]=useState<{projectId:string;sourceVersion:number;tasks:SavedGenerationTask[];executionState?:"idle"|"running"|"stopping";executionId:string|null;continuationRequested:boolean;autoApplyRequested:boolean;stage:"saving"|"recovering-verification"|"waiting-authorization"|"queued"|null;initialGeneration:InitialBuildGeneration|null;initialQueued:boolean;reauthorization:RetainedGenerationTarget|null}|null>(null);
  const [savedTaskId,setSavedTaskId]=useState("");
  const [savedTaskRefresh,setSavedTaskRefresh]=useState(0);
  const [savedTaskNotice,setSavedTaskNotice]=useState<string|null>(null);
  const savedTaskBillingAction=savedTaskNotice?zoeAiBillingAction("assistant",savedTaskNotice,props.locale):null;
  // A receipt hands observation to the existing watcher. Restart that watcher
  // once, so a pre-admission idle snapshot cannot dismiss the acknowledgement.
  const [watchHandoff,setWatchHandoff]=useState<ZoeTaskWatchHandoff|null>(null);
  const [observedWatchHandoff,setObservedWatchHandoff]=useState<ZoeTaskWatchHandoff|null>(null);
  const [unavailableWatchProject,setUnavailableWatchProject]=useState<string|null>(null);
  const watchUnavailable=unavailableWatchProject===props.project.buildProjectId;
  const pendingWatchHandoff=pendingZoeTaskWatchHandoff(watchHandoff,observedWatchHandoff,props.project.buildProjectId);
  function acknowledgeDurableCommand(projectId:string,executionId:string,kind:ZoeTaskWatchHandoff["kind"]){
    if(currentChatProjectRef.current!==projectId)return;
    setSavedTaskNotice(null);
    setThinkingSummary("");setThinkingCommentary(null);setThinkingPhase("checking");
    setWatchHandoff({projectId,executionId,kind});
  }
  const [replacementVersion,setReplacementVersion]=useState<number|null>(null);
  const replacementSync=useRef<{version:number;start:number}|null>(null);
  useEffect(()=>{
    const pending=replacementSync.current;
    if(!pending||replacementVersion!==pending.version||reactPreview?.confirmedSourceVersion!==pending.version||reactPreview.state!=="ready")return;
    replacementSync.current=null;
    performance.measure("zoe-media-replacement-preview-sync",{start:pending.start});
  },[replacementVersion,reactPreview?.confirmedSourceVersion,reactPreview?.state]);
  const [savedHeadSyncNotice,setSavedHeadSyncNotice]=useState<string|null>(null);
  const savedHeadSyncPending=savedTaskList?.projectId===props.project.buildProjectId&&savedTaskList.sourceVersion>previewSourceVersion;
  const {current:savedTasks,older:olderSavedTasks}=groupSavedGenerationTasks(
    savedTaskList?.projectId===props.project.buildProjectId?savedTaskList.tasks:[],previewSourceVersion);
  const selectedSavedTask=savedTasks.find(task=>task.id===savedTaskId);
  const savedExecutionState=savedTaskList?.projectId===props.project.buildProjectId?savedTaskList.executionState:undefined;
  const retainedAuthorization=savedTaskList?.projectId===props.project.buildProjectId&&savedExecutionState==="running"&&savedTaskList.reauthorization?.sourceVersion===previewSourceVersion?savedTaskList.reauthorization:null;
  const retainedInitial=savedTaskList?.projectId===props.project.buildProjectId?savedTaskList.initialGeneration:props.initialGeneration;
  // This sticky flag is set only by the server's persisted build handoff,
  // never by chat/standalone media or a queued, unclassified prompt.
  const showApplicationPanel=previewSourceVersion>0||applicationRequested||savedTasks.length>0;
  const initialPresentation=initialApplicationPresentation({sourceVersion:previewSourceVersion,executionState:savedExecutionState,
    executionStage:savedTaskList?.projectId===props.project.buildProjectId?savedTaskList.stage:null,
    taskPhase:selectedSavedTask?.phase,assistantBusy:assistantChecking});
  // One full-stack preview surface in both Preview and Code. A private zero
  // head gets an explicit lifecycle placeholder; it never attempts to connect
  // to a saved-revision preview or exposes its internal source identity.
  const fullStackPreview: RemoteWebPreviewDescriptor = initialStarterPending
    ? {src:null,state:"starting",revision:0,initialApplication:true,title:`${editorProject.title} preview`,message:`${retainedAuthorization?"Waiting for generation authorization…":initialPresentation.activity} Waiting for a complete preview batch.`}
    : props.project.stackId === "tanstack-start-v1"
    ? visibleReactPreview ?? {
        src: null,
        state: "starting",
        revision: 0,
        title: `${editorProject.title} preview`,
        message: "Connecting to the isolated TanStack preview…",
      }
    : {
        src: null,
        state: "error",
        revision: 0,
        title: `${editorProject.title} preview`,
        message: "This project does not use the supported TanStack Start stack.",
      };
  // Recovered Stop stays scoped to the exact observed execution. A stale
  // stream snapshot cannot re-enable it while an acknowledgement is pending.
  type RecoveredStop={projectId:string;executionId:string;pending:boolean;notice:string|null};
  const recoveredStopRef=useRef<RecoveredStop|null>(null);
  const [recoveredStop,setRecoveredStop]=useState<RecoveredStop|null>(null);
  const recoveredExecutionId=savedTaskList?.projectId===props.project.buildProjectId?savedTaskList.executionId:null;
  const stopRequested=!!recoveredExecutionId&&recoveredStop?.projectId===props.project.buildProjectId&&recoveredStop.executionId===recoveredExecutionId&&recoveredStop.pending;
  const composerRequestPhase=zoeComposerRequestPhase({local:assistantRequestPhase,applying:applyingFileEdit||applyingPlan,
    recoveredState:savedExecutionState,recoveredId:recoveredExecutionId,stopRequested,receiptPending:Boolean(pendingWatchHandoff)});
  async function stopBackgroundGeneration() {
    const active=savedTaskList;
    if(!active?.executionId || active.projectId!==props.project.buildProjectId || active.executionState!=="running" ||
      currentChatProjectRef.current!==active.projectId || !isZoeOperationUuid(active.executionId))return;
    const prior=recoveredStopRef.current;
    if(prior?.projectId===active.projectId&&prior.executionId===active.executionId)return;
    const request={projectId:active.projectId,executionId:active.executionId,pending:true,notice:null};
    recoveredStopRef.current=request;setRecoveredStop(request);
    const state=await requestZoeAgentStop(`/api/build/projects/${encodeURIComponent(active.projectId)}/assistant/edit`,active.executionId);
    if(recoveredStopRef.current!==request)return;
    if(state==="unavailable"){
      recoveredStopRef.current=null;setRecoveredStop({...request,pending:false,notice:"Stop could not be confirmed. The server may still be running; use Stop again or refresh status."});
    }else if(currentChatProjectRef.current===active.projectId){
      const notice=state==="stopping"?"Stop acknowledged. The current admitted operation may finish; completed draft work remains available.":
        state==="stopped"?"Generation stopped. Completed draft work remains available.":"The generation already ended. Refreshing its saved result.";
      setRecoveredStop({...request,notice});
    }
    if(currentChatProjectRef.current===active.projectId)setSavedTaskRefresh(value=>value+1);
  }
  function stopComposerRequest(){
    if(assistantRequestPhase==="generating")stopAssistantRequest();
    else if(!assistantRequestPhase&&!applyingFileEdit&&!applyingPlan&&composerRequestPhase==="generating")void stopBackgroundGeneration();
  }
  authoritativeRefreshViewRef.current={blocked:applyingFileEdit||applyingPlan||Boolean(pendingFileEdit||pendingPlan||hasDeferredAssistantSubmission),historySwitch:Boolean(historySwitch)};
  const taskWatchInput=useRef({previewSourceVersion,historySwitch,assistantChecking,applyingFileEdit,applyingPlan,reconcileStalePreview,ensureChatHistoryLoaded});
  taskWatchInput.current={previewSourceVersion,historySwitch,assistantChecking,applyingFileEdit,applyingPlan,reconcileStalePreview,ensureChatHistoryLoaded};
  const wakeTaskWatch=useRef<(()=>void)|null>(null);
  useEffect(()=>{
    if(props.project.stackId!=="tanstack-start-v1")return;
    const projectId=props.project.buildProjectId,controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>|undefined;
    let active=false,refreshPending=true,inFlight=false,failures=0,retryAfterMs=0,watchFallback=false;
    let firstSnapshot=!watchHandoff && Boolean(props.initialScope);
    let lastExecutionRevision:string|null|undefined;
    const statusUrl=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/tasks`;
    const consume=async(value:unknown)=>{
      if(controller.signal.aborted||currentChatProjectRef.current!==projectId)return;
      const payload=value as {working?:WorkingView;ok?:boolean;tasks?:SavedGenerationTask[];sourceVersion?:number;executionState?:"idle"|"running"|"stopping";executionId?:string;executionContinuationRequested?:boolean;executionAutoApplyRequested?:boolean;executionRevision?:string|null;executionStage?:"saving"|"recovering-verification"|"waiting-authorization"|"queued"|null;initialGeneration?:unknown;initialQueued?:boolean;applicationRequested?:boolean;reauthorization?:unknown};
      if(!payload?.ok||!Array.isArray(payload.tasks)||typeof payload.sourceVersion!=="number"||!Number.isSafeInteger(payload.sourceVersion)||payload.sourceVersion<0||!payload.executionState||!["idle","running","stopping"].includes(payload.executionState))throw Error("Generation status invalid");
      const tasks=payload.tasks;
      const target=payload.working;
      setWorking(payload.executionState==="running"&&isZoeOperationUuid(payload.executionId)&&target&&
        isWorkingPreviewCursor(target.cursor)&&target.baseVersion===payload.sourceVersion&&Number.isSafeInteger(target.sequence)&&
        Array.isArray(target.paths)&&target.paths.every(path=>typeof path==="string")
        ?{...target,projectId,executionId:payload.executionId}:null);
      if(payload.executionState==="idle"&&!isWorkingPreviewCursor(payload.sourceVersion)&&payload.sourceVersion>previewSourceTokenRef.current){
        const version=payload.sourceVersion;
        setObservedSavedHead(prior=>prior?.projectId===projectId&&prior.version>=version?prior:{projectId,version});
      }
      if(payload.applicationRequested===true)setApplicationRequested(true);
      setSavedTaskList({projectId,sourceVersion:payload.sourceVersion,tasks,executionState:payload.executionState,executionId:isZoeOperationUuid(payload.executionId)?payload.executionId:null,continuationRequested:payload.executionContinuationRequested===true,autoApplyRequested:payload.executionAutoApplyRequested===true,stage:payload.executionStage==="saving"?"saving":payload.executionStage==="recovering-verification"?"recovering-verification":payload.executionStage==="queued"?"queued":payload.executionStage==="waiting-authorization"?"waiting-authorization":null,initialGeneration:parseInitialBuildGeneration(payload.initialGeneration),initialQueued:payload.initialQueued===true,reauthorization:payload.executionState==="running"?readRetainedGenerationTarget(payload.reauthorization,payload.executionId,payload.sourceVersion):null});
      const view=taskWatchInput.current;
      setSavedTaskId(prior=>tasks.some(task=>task.id===prior&&task.sourceVersion===view.previewSourceVersion)?prior:preferredSavedGenerationTaskId(tasks,view.previewSourceVersion));
      // Only this watcher instance's valid, post-receipt snapshot may retire
      // its acknowledgement. An old instance cannot retire a newer command.
      setUnavailableWatchProject(null);
      if(watchHandoff?.projectId===projectId)setObservedWatchHandoff(watchHandoff);
      const initialIdle=firstSnapshot && !failures && payload.executionState==="idle" &&
        payload.sourceVersion===props.project.sourceVersion && payload.sourceVersion===previewSourceTokenRef.current;
      firstSnapshot=false;
      const wasActive=active;
      active=payload.executionState==="running"||payload.executionState==="stopping";
      const executionChanged=lastExecutionRevision!==payload.executionRevision;
      if(!active&&(wasActive||lastExecutionRevision!==undefined&&executionChanged))
        window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
      lastExecutionRevision=payload.executionRevision;
      refreshPending=refreshPending||wasActive!==active||executionChanged;
      // The initial scoped read already owns this idle snapshot. Reconnects and
      // later execution revisions still force a fresh authorized transcript.
      if(initialIdle)refreshPending=false;
      // A background commit advances the canonical source even without a
      // browser reply. Adopt only by reading the saved head, never by PATCH.
      if(view.assistantChecking||view.applyingFileEdit||view.applyingPlan)return;
      if(!active&&typeof payload.sourceVersion==="number"&&Number.isSafeInteger(payload.sourceVersion)&&payload.sourceVersion>previewSourceTokenRef.current){
        const observedVersion=payload.sourceVersion;
        // The canonical saved-head read is also the zero-to-first-revision
        // handoff. Recheck the actual adopted token (a concurrent preview read
        // may have joined the same in-flight refresh). Keep retrying on the
        // existing watch cadence rather than requiring a page reload.
        refreshPending=true;
        if(!view.historySwitch&&!historyRestoreInFlightRef.current)
          await view.reconcileStalePreview(previewSourceTokenRef.current,false,{sourceVersion:observedVersion,signal:controller.signal});
        if(controller.signal.aborted||currentChatProjectRef.current!==projectId)return;
        if(previewSourceTokenRef.current>=observedVersion){
          setSavedHeadSyncNotice(null);
        }else setSavedHeadSyncNotice(codeDirtyRef.current||authoritativeRefreshViewRef.current.blocked||authoritativeRefreshViewRef.current.historySwitch
          ? "A newer saved revision is available. Finish or discard unsaved work; the editor will synchronize automatically."
          : "A newer revision is saved. Synchronizing the editor automatically…");
        return;
      }
      if(refreshPending){refreshPending=false;historyLoadRef.current=null;await view.ensureChatHistoryLoaded();}
    };
    const refresh=async()=>{
      if(controller.signal.aborted||inFlight)return;
      inFlight=true;retryAfterMs=0;
      let stopUntilFocus=false,watched=false,limited=false;
      try{
        const useWatch=!watchFallback;watchFallback=false;
        const response=await fetch(useWatch?`${statusUrl}?watch=1`:statusUrl,{credentials:"same-origin",cache:"no-store",signal:AbortSignal.any([controller.signal,AbortSignal.timeout(useWatch?55_000:15_000)])});
        if(controller.signal.aborted)return;
        if(!response.ok){
          if([401,403,404].includes(response.status)){stopUntilFocus=true;setUnavailableWatchProject(projectId);return;}
          if(response.status===429){limited=true;retryAfterMs=zoeTaskWatchRetryAfter(response.headers.get("Retry-After"));}
          throw Error("Generation status unavailable");
        }
        if(useWatch){
          // Reconnection always reconciles the existing durable timeline before
          // consuming new snapshots. No execution is ever submitted here.
          refreshPending=true;
          await readZoeTaskWatch(response,consume);watched=true;
        }else await consume(await response.json());
        failures=0;
      }catch{if(!controller.signal.aborted&&currentChatProjectRef.current===projectId)setUnavailableWatchProject(projectId);failures+=1;watchFallback=!limited;refreshPending=true;/* Never turn a failed read into idle. */}
      finally{
        inFlight=false;
        if(!controller.signal.aborted&&!stopUntilFocus){
          // Normal watch rotation reconnects immediately. The existing bounded
          // HTTP status read remains a recovery lane only, not a competing poll.
          const delay=watched?250:nextZoeTaskStatusPoll({active,refreshPending,failures,retryAfterMs})??(document.visibilityState==="visible"?20_000:null);
          if(delay!==null)timer=setTimeout(()=>{timer=undefined;void refresh();},delay);
        }
      }
    };
    // An idle editor may have missed work completed in another tab. Refresh
    // on focus without bypassing a pending retry or rate-limit backoff.
    const onFocus=()=>{
      if(document.visibilityState!=="visible"||controller.signal.aborted)return;
      refreshPending=true;
      if(!timer&&!inFlight)timer=setTimeout(()=>{timer=undefined;void refresh();},0);
    };
    const onReplacementSaved=(event:Event)=>{
      if(!(event instanceof CustomEvent)||event.detail?.buildProjectId!==projectId)return;
      const version=event.detail.sourceVersion;
      if(!Number.isSafeInteger(version)||version<1||version<previewSourceTokenRef.current)return;
      if(!replacementSync.current||version>replacementSync.current.version)replacementSync.current={version,start:performance.now()};
      setReplacementVersion(previous=>Math.max(previous??0,version));
      // Events only wake a verified read. They cannot advance the editor token.
      onFocus();
    };
    window.addEventListener(ZOE_MEDIA_REPLACEMENT_SAVED,onReplacementSaved);
    document.addEventListener("visibilitychange",onFocus);
    window.addEventListener("focus",onFocus);
    window.addEventListener(ZOEBUILD_SESSION_RENEWED_EVENT,onFocus);
    wakeTaskWatch.current=onFocus;
    // Strict Mode's first discarded mount never opens a request.
    onFocus();
    return ()=>{controller.abort();if(timer)clearTimeout(timer);if(wakeTaskWatch.current===onFocus)wakeTaskWatch.current=null;document.removeEventListener("visibilitychange",onFocus);window.removeEventListener("focus",onFocus);window.removeEventListener(ZOEBUILD_SESSION_RENEWED_EVENT,onFocus);window.removeEventListener(ZOE_MEDIA_REPLACEMENT_SAVED,onReplacementSaved);};
  },[props.project.buildProjectId,props.project.stackId,watchHandoff]);
  useEffect(()=>{wakeTaskWatch.current?.();},[savedTaskRefresh]);
  // Review proposals are browser drafts until an authenticated, verified PATCH
  // has committed. Restore them after a Next.js dev restart or same-tab reload.
  function proposalStorage() {
    try { return window.sessionStorage; } catch { return null; }
  }
  useEffect(() => {
    const storage = proposalStorage();
    if (!storage) return;
    const restored = recoverReviewedProposal(storage,
      props.project.buildProjectId, props.project.sourceVersion);
    if (restored) {
      setPendingFileEdit(restored);
      setReviewRecoveryNotice("Recovered your unapplied proposal from this browser tab. Review it again before applying; no build has been verified yet.");
    }
  }, [props.project.buildProjectId, props.project.sourceVersion]);

  function discardReviewedProposal() {
    const storage = proposalStorage();
    if (storage) clearReviewedProposal(storage, props.project.buildProjectId);
    setPendingFileEdit(null);
    setReviewRecoveryNotice(null);
  }

  function acceptReviewedProposal(proposal: ZoeMediaSourceEditProposal) {
    if (proposal.placementAssetId) {
      // The old recovery serializer is text-only; do not silently drop the asset.
      discardReviewedProposal();
      setPendingFileEdit(proposal);
      setReviewRecoveryNotice("Media placement proposal is kept in this tab only and requires isolated build verification before saving.");
      return;
    }
    if(proposal.savedTaskId){
      // The encrypted server task is authoritative. Do not serialize a second
      // text-only proposal that would lose the task locator on reload.
      discardReviewedProposal();setPendingFileEdit(proposal);
      setReviewRecoveryNotice("Saved privately. Resume this task after a reload without another AI request.");
      return;
    }
    const storage = proposalStorage();
    const kept = storage ? keepReviewedProposal(storage,
      props.project.buildProjectId, proposal) : false;
    setPendingFileEdit(proposal);
    setReviewRecoveryNotice(kept ? null :
      "This proposal is only in memory: browser storage is unavailable or the edit is too large. Keep this tab open; restarting may lose it.");
  }
  // New explicit TanStack requests always request verified promotion. The
  // server retains admission, funding, exact-source and verification gates.
  // Hydration never submits work or changes an already admitted grant.
  const defaultAutoApply=props.project.stackId === "tanstack-start-v1";
  const [generationProject,setGenerationProject]=useState<string|null>(null);
  const preferencesReady=generationProject===props.project.buildProjectId;
  const autoApplyStyles=defaultAutoApply;
  const backgroundActive=savedExecutionState==="running"||savedExecutionState==="stopping";
  useEffect(()=>{setGenerationProject(props.project.buildProjectId);},[props.project.buildProjectId]);
  // Synchronous lock: React state does not fence two clicks in the same tick.
  const sourceApplyInFlightRef = useRef(false);
  const [targetedApplyStage, setTargetedApplyStage] = useState<ZoeApplyStage | null>(null);
  const [savedBuildResult, setSavedBuildResult] = useState<ZoeSavedRevisionDiagnostic | null>(null);
  const [savedBuildError, setSavedBuildError] = useState<string | null>(null);
  const diagnosticFenceRef = useRef(createZoeRevisionDiagnosticFence());
  function invalidateSavedRevisionDiagnostics() {
    diagnosticFenceRef.current.invalidate();
    setObservedViteError(null);
    setHistoryUndoRequest(null);
    setSavedBuildResult(null);
    setSavedBuildError(null);
  }
  useEffect(() => {
    const fence = diagnosticFenceRef.current;
    return () => {fence.invalidate();autoRepairEnabledRef.current=false;};
  }, [props.project.buildProjectId]);
  useEffect(()=>{setAutoRepairEnabled(false);autoRepairEnabledRef.current=false;},[props.project.buildProjectId]);

  const [
    applyPlanError,
    setApplyPlanError,
  ] =
    useState<string | null>(
      null,
    );

  const commerceEnabled = props.commerceEnabled;
  // Avoid rescanning source during Code typing or unverified history transitions.
  const inventory=useMemo(()=>codeDirty||historySwitch?null:suggestionInventory(previewWorkspace),
    [previewWorkspace.nodes,codeDirty,historySwitch]);
  const ideas=useMemo(()=>{
    if(!inventory||!chatSnapshotReady||!suggestionContext||codeDirty||historySwitch||
       suggestionContext.scope.sourceVersion!==previewSourceVersion||
       suggestionContext.scope.savedVersion!==chatSavedVersion)return [];
    return projectSuggestions({project:{...editorProject,sourceVersion:previewSourceVersion},
      inventory,commerce:commerceEnabled,features:props.suggestionFeatures,history:suggestionContext.turns});
  },[chatSnapshotReady,suggestionContext,codeDirty,historySwitch,previewSourceVersion,chatSavedVersion,
    inventory,editorProject,commerceEnabled,props.suggestionFeatures]);
  const shopifyConnectable=props.shopifyConnectable;

  function addMessage(
    message: string,
  ) {
    recordChatTurn("assistant", message);

    setSettingsOpen(false);
  }

  async function discardSavedDraft(task:SavedGenerationTask){
    const projectId=props.project.buildProjectId;
    const url=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/tasks`;
    try{
      const response=await fetch(`${url}?operationId=${encodeURIComponent(task.id)}&resumeMetadata=1`,{cache:"no-store",credentials:"same-origin"});
      const {resume}=await response.json();
      if(!response.ok||resume?.sourceScope!=="ordinary"||resume.sourceVersion!==task.sourceVersion||!resume.checkpointSha256)throw Error();
      if(currentChatProjectRef.current!==projectId||!window.confirm(`Discard the private draft based on revision ${task.sourceVersion}? You cannot resume this draft afterward. Saved revisions and managed files will stay in place.`))return;
      const result=await fetch(url,{method:"DELETE",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({operationId:task.id,checkpointSha256:resume.checkpointSha256,confirmed:true})});
      if(!result.ok||!(await result.json()).discarded)throw Error();
      if(currentChatProjectRef.current===projectId)setSavedTaskNotice(null);
    }catch{
      if(currentChatProjectRef.current===projectId)setSavedTaskNotice("Discard could not be confirmed. Check for active work, pending recovery or a changed draft.");
    }finally{if(currentChatProjectRef.current===projectId)setSavedTaskRefresh(value=>value+1);}
  }
  async function resumeSavedGeneration(task:SavedGenerationTask,upgradeExistingMedia=false) {
    const compatibilityRetry=!upgradeExistingMedia&&task.phase==="verification-pending"&&task.sourceVersion>0&&task.sourceVersion+1===previewSourceTokenRef.current;
    if(pendingWatchHandoff||!preferencesReady||savedExecutionState===undefined||savedExecutionState==="running"||savedExecutionState==="stopping"||(!compatibilityRetry&&(!task.resumable||task.sourceVersion!==previewSourceTokenRef.current))||codeDirtyRef.current||historySwitch||
      historyRestoreInFlightRef.current||assistantRequestInFlight.current||sourceApplyInFlightRef.current||applyingPlan||applyingFileEdit||pendingFileEdit||pendingPlan||hasDeferredAssistantSubmission)return;
    const projectId=props.project.buildProjectId,version=compatibilityRetry?task.sourceVersion+1:task.sourceVersion;
    const stillCurrent=()=>currentChatProjectRef.current===projectId&&previewSourceTokenRef.current===version&&
      chatScopeRef.current?.sourceVersion===version&&!codeDirtyRef.current;
    assistantRequestInFlight.current=true;
    const control=createZoeAssistantRequestControl();assistantControlRef.current=control;
    setAssistantRequestPhase("generating");setAssistantChecking(true);setThinkingPhase("checking");
    setThinkingSummary("");setThinkingCommentary(null);setAssistantStopNotice(null);setSavedTaskNotice(null);setApplyPlanError(null);
    try{
      await ensureChatHistoryLoaded();control.check();
      if(!stillCurrent())throw Error("The saved source changed. Your private draft is preserved.");
      // The task list contains no decrypted source scope. Resolve the exact
      // authenticated checkpoint on explicit Resume before selecting request mode.
      const metadataResponse=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/tasks?operationId=${encodeURIComponent(task.id)}&resumeMetadata=1`,{
        credentials:"same-origin",cache:"no-store",signal:control.signal});
      const metadata:unknown=await metadataResponse.json().catch(()=>null);
      control.check();
      if(!stillCurrent())throw Error("The saved source changed. Your private draft is preserved.");
      if(metadataResponse.status===401)setAssistantAuthNeeded(true);
      const resumeOptions=metadataResponse.ok?savedGenerationResumeOptions(metadata,task.sourceVersion,{autoContinue:true,autoApply:autoApplyStyles,upgradeExistingMedia}):null;
      if(!resumeOptions)throw Error("This saved task cannot resume with the selected options. Refresh Saved generation work or resume without media upgrade. No generation was started.");
      if(compatibilityRetry&&(!metadata||typeof metadata!=="object"||!("resume" in metadata)||!metadata.resume||typeof metadata.resume!=="object"||
        !("sourceScope" in metadata.resume)||metadata.resume.sourceScope!=="ordinary"||!("verificationCheckpointSha256" in metadata.resume)))
        throw Error("Only a pending application verification can be recovered across a platform repair.");
      const providerRecovery=!compatibilityRetry&&metadataResponse.ok?readSavedProviderRecovery(metadata,version,task.nextStep):null;
      if(providerRecovery){
        if(upgradeExistingMedia)throw Error("Resolve the interrupted provider step before changing media options. No new AI request was sent.");
        if(!window.confirm("The previous provider request has an unresolved credit reservation. It will remain under financial review. Continue from the saved draft using a new metered model step? This can use additional AI credits."))return;
        control.check();if(!stillCurrent())throw Error("The source changed. No recovery command was sent.");
        const receipt=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},signal:control.signal,body:JSON.stringify({command:"recover_provider",confirmed:true,operationId:task.id,sourceVersion:version,...providerRecovery,autoApplyVerified:resumeOptions.autoApplyVerified===true})});
        const accepted=await receipt.json().catch(()=>null);
        if(receipt.status!==202||accepted?.ok!==true||accepted.receipt?.state!=="accepted"||!isZoeOperationUuid(accepted.receipt?.executionId)||accepted.receipt.nextStep!==providerRecovery.nextStep+1)throw Error("Provider recovery was not confirmed. Refresh Saved generation work before retrying. The existing reservation and draft remain protected.");
        acknowledgeDurableCommand(projectId,accepted.receipt.executionId,"generation");return;
      }
      if(!upgradeExistingMedia&&metadata&&typeof metadata==="object"&&"resume" in metadata){
        const m=metadata.resume;
        if(m&&typeof m==="object"&&"unchanged" in m&&m.unchanged==="resource")
          throw Error("This draft already failed on a required browser resource. Check the media path and saved file before retrying. Your draft is preserved.");
        if(m&&typeof m==="object"&&"unchanged" in m&&m.unchanged==="health")
          throw Error("This draft already failed the application health check. Check /api/health and any redirect or middleware before retrying. Your draft is preserved.");
        if(m&&typeof m==="object"&&"sourceScope" in m&&((m.sourceScope==="ordinary"&&task.phase==="verification-pending")||(m.sourceScope==="standalone-draft"&&"verificationCheckpointSha256" in m))){
          if(!("verificationCheckpointSha256" in m)||typeof m.verificationCheckpointSha256!=="string"||!/^[a-f0-9]{64}$/.test(m.verificationCheckpointSha256))throw Error("This candidate is not eligible for verification-only retry. Refresh Saved generation work.");
          const receipt=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},signal:control.signal,body:JSON.stringify({command:"retry_verification",confirmed:true,operationId:task.id,sourceVersion:version,checkpointSha256:m.verificationCheckpointSha256,autoApplyVerified:resumeOptions.autoApplyVerified===true})}).catch(()=>null);
          const accepted=await receipt?.json().catch(()=>null);
          if(receipt?.status===202&&accepted?.ok===true&&accepted.receipt?.verificationOnly===true&&isZoeOperationUuid(accepted.receipt.executionId))
            acknowledgeDurableCommand(projectId,accepted.receipt.executionId,"verification");
          else setSavedTaskNotice(compatibilityRetry?"Recovery requires an exact platform-only revision with unchanged customer files and media. Your draft is preserved.":"Verification receipt not confirmed. The saved candidate is preserved. Refresh task status before retrying.");
          return;
        }
      }
      const m=metadata&&typeof metadata==="object"&&"resume" in metadata?metadata.resume:null;
      if(!m||typeof m!=="object"||!("checkpointSha256" in m)||typeof m.checkpointSha256!=="string"||!/^[a-f0-9]{64}$/.test(m.checkpointSha256))throw Error("The saved checkpoint identity is unavailable. Refresh Saved generation work.");
      if(task.phase==="proposal-ready"&&(!autoApplyStyles||("savedRepair" in m&&m.savedRepair===true))&&!upgradeExistingMedia&&"sourceScope" in m&&m.sourceScope==="ordinary"&&version>0){
        const review=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/tasks?operationId=${encodeURIComponent(task.id)}&review=1&checkpointSha256=${m.checkpointSha256}`,{credentials:"same-origin",cache:"no-store",signal:control.signal});
        const payload=await review.json().catch(()=>null) as ZoeGenerationReply|null;
        control.check();if(!stillCurrent())throw Error("The editor changed. Reopen the saved task to review its result.");
        if(!review.ok||payload?.ok!==true||payload.proposal?.baseVersion!==version||payload.proposal.savedTaskId!==task.id||!Array.isArray(payload.proposal.edits)||!payload.proposal.edits.length)throw Error("The retained proposal could not be confirmed. Your private draft is preserved.");
        acceptReviewedProposal(payload.proposal);return;
      }
      // Every retained Resume uses one durable worker command. No direct edit
      // stream, model execution or browser-owned save is started here.
      const executionId=crypto.randomUUID(),url=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`;
      const command={command:"resume_saved",confirmed:true,executionId,operationId:task.id,sourceVersion:version,checkpointSha256:m.checkpointSha256,autoApplyVerified:resumeOptions.autoApplyVerified===true,upgradeExistingMedia};
      const stopUrl=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/edit`;
      const confirmed=(value:unknown)=>{if(!value||typeof value!=="object"||!("ok" in value)||value.ok!==true||!("receipt" in value))return false;const receipt=value.receipt;return !!receipt&&typeof receipt==="object"&&"executionId" in receipt&&receipt.executionId===executionId&&"state" in receipt&&receipt.state==="accepted";};
      const response=await control.fetchCommand(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)},executionId,stopUrl).catch(()=>null);
      const payload=await response?.json().catch(()=>null);control.check();
      let accepted=response?.status===202&&confirmed(payload);
      if(!accepted&&(!response||response.status>=500||response.status===202)){
        // Lost receipts are read back, never resubmitted with a different ID.
        const query=new URLSearchParams({command:"resume_saved",operationId:task.id,executionId,sourceVersion:String(version)});
        const receipt=await fetch(`${url}?${query}`,{credentials:"same-origin",cache:"no-store",signal:control.signal}).catch(()=>null);
        accepted=receipt?.ok===true&&confirmed(await receipt.json().catch(()=>null));
      }
      control.check();if(!stillCurrent())return;
      if(response?.status===401)setAssistantAuthNeeded(true);
      if(accepted)acknowledgeDurableCommand(projectId,executionId,"generation");
      else if(response?.status===402&&isAiCreditShortageCode(payload?.code))setSavedTaskNotice(aiCreditShortageMessage(task.stagedFileCount));
      else if(response?.status===403&&payload?.code==="AI_CREDIT_WALLET_RISK_FROZEN")setSavedTaskNotice("Credit spending is restricted. Resolve your payment status in Billing before resuming. Your draft is preserved.");
      else if(response?.status===403)setSavedTaskNotice("Current plan or account authorization could not be confirmed. Check Billing, then resume this saved task. Your draft is preserved.");
      else if(response?.status===409&&payload?.code==="GENERATION_SUBMISSION_CONFLICT")setSavedTaskNotice("The saved task or its funding could not be reconciled. Refresh Saved generation work before retrying. Your draft is preserved.");
      else setSavedTaskNotice("Resume receipt not confirmed. Your draft is preserved. Review the current task status before retrying.");
    }catch(error){
      if(currentChatProjectRef.current===projectId&&!control.signal.aborted)
        setSavedTaskNotice(error instanceof ZoeEditStreamFailure&&error.storedReply?null:error instanceof Error?error.message:"Generation could not continue. The saved draft is preserved.");
      if(control.signal.aborted&&currentChatProjectRef.current===projectId){
        if(await control.stopAcknowledged()){
          const storage=proposalStorage();if(storage)try{completeAiBrowserAttempt({storage,projectId,id:task.id});}catch{/* server task retained */}
        }
        setAssistantStopNotice(await control.stopNotice());
      }
    }finally{
      assistantRequestInFlight.current=false;assistantControlRef.current=null;
      setAssistantRequestPhase(null);setAssistantChecking(false);setSavedTaskRefresh(value=>value+1);
    }
  }

  async function planChange(submission: ZoeBuildPromptSubmission, resumed = false, onAccepted?: () => void,
    repair?: ZoeAppliedRevision, automaticRepair = false) {
    if (pendingWatchHandoff || savedHeadSyncPending || (props.project.stackId==="tanstack-start-v1"&&(!preferencesReady||savedExecutionState===undefined)) || historyRestoreInFlightRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current || applyingPlan || applyingFileEdit ||
      savedExecutionState==="running"||savedExecutionState==="stopping") return;
    if(repair&&(!matchesZoeAppliedRevision(repair,currentChatProjectRef.current,previewSourceTokenRef.current,chatScopeRef.current?.savedVersion)||repair.repairClosed||submission.files.length||resumed||codeDirtyRef.current))throw Error("Saved revision changed. No repair was admitted.");
    return submitFreshEditorCommand(submission,resumed,onAccepted,repair,automaticRepair);
  }

  async function submitFreshEditorCommand(submission:ZoeBuildPromptSubmission,resumed:boolean,onAccepted?:()=>void,repair?:ZoeAppliedRevision,automaticRepair=false){
    const projectId=props.project.buildProjectId,sourceVersion=previewSourceTokenRef.current;
    if(props.project.stackId!=="tanstack-start-v1"||sourceVersion<0)throw Error("This project cannot accept an instruction.");
    if(codeDirty||codeDirtyRef.current)throw Error("Save your current source in Code before submitting this instruction. Your composer draft is preserved.");
    if(historySwitch||pendingPlan||pendingFileEdit)throw Error("Finish or discard the current review before submitting another instruction.");
    const control=createZoeAssistantRequestControl();
    const savedRepair=repair?{savedVersion:repair.activeSavedVersion,paths:repair.editedPaths}:undefined;
    const stillCurrent=()=>currentChatProjectRef.current===projectId&&previewSourceTokenRef.current===sourceVersion&&chatScopeRef.current?.sourceVersion===sourceVersion&&!codeDirtyRef.current&&!sourceApplyInFlightRef.current&&!historyRestoreInFlightRef.current&&(!repair||(matchesZoeAppliedRevision(repair,projectId,sourceVersion,chatScopeRef.current?.savedVersion)&&(!automaticRepair||autoRepairEnabledRef.current)));
    assistantRequestInFlight.current=true;assistantControlRef.current=control;
    setAssistantRequestPhase("generating");setAssistantChecking(true);setThinkingPhase("checking");
    setThinkingSummary("Sending your message…");setThinkingCommentary(null);setAssistantStopNotice(null);setAssistantAuthNeeded(false);setSavedTaskNotice(null);
    try{
      await ensureChatHistoryLoaded();await historyWritesRef.current;control.check();
      if(!stillCurrent())throw Error("Project changed before submission. No new AI request was admitted.");
      const conversation=resumed?deferredHistoryRef.current??[]:serializeZoeConversationHistory(chatHistoryRef.current);
      const prompt=await retainZoeComposerAttachments({projectId,prompt:submission.prompt,files:submission.files,signal:control.signal});
      control.check();if(!stillCurrent())throw Error("Project changed while retaining attachments. No new AI request was admitted.");
      if(submission.files.length)window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
      const result=await submitFreshZoeEditorCommand({storage:window.sessionStorage,projectId,sourceVersion,prompt,previousInstructions:previousAssistantInstructions.current.slice(-6).map(v=>v.slice(0,1000)),conversation,autoApplyVerified:repair?automaticRepair&&autoRepairEnabledRef.current:autoApplyStyles,...(savedRepair?{savedRepair}:{}),control,stillCurrent});
      control.check();if(!stillCurrent())return;
      // Only the committed journal receipt may clear the submitted draft.
      // A receipt does not prove an AI call, verified build or saved revision.
      if(!resumed)onAccepted?.();
      try{completeAiBrowserAttempt({storage:window.sessionStorage,projectId,id:result.executionId});}catch{/* retain idempotent receipt */}
      deferredAssistantSubmission.current=null;deferredHistoryRef.current=null;setHasDeferredAssistantSubmission(false);
      previousAssistantInstructions.current=[...previousAssistantInstructions.current,submission.prompt].slice(-6);
      chatFollowRef.current=true;chatScrollIntentRef.current=null;historyLoadRef.current=null;
      acknowledgeDurableCommand(projectId,result.executionId,"generation");
      if(result.status==="failed"||result.status==="canceled")
        setSavedTaskNotice("The submitted request ended without completing. Review its saved status.");
      // Refresh observation only; never save or execute a response in this tab.
      await ensureChatHistoryLoaded().catch(()=>{});
    }catch(error){
      if(control.signal.aborted){
        if(currentChatProjectRef.current===projectId){
          if(control.executionId&&await control.stopAcknowledged())try{completeAiBrowserAttempt({storage:window.sessionStorage,projectId,id:control.executionId});}catch{/* exact server Stop remains authoritative */}
          setAssistantStopNotice(await control.stopNotice());
        }
        return;
      }
      if(currentChatProjectRef.current!==projectId)return;
      if(error instanceof ZoeFreshSubmissionError){
        if(error.status===401)setAssistantAuthNeeded(true);
        if(error.code==="SESSION_AUTHORITY_UNAVAILABLE")throw Error(AUTHORITY_UNAVAILABLE_MESSAGE);
        if(isAiCreditShortageCode(error.code))throw new ZoeAiCreditShortageError();
        if(error.code==="GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED")throw Error("An earlier request needs review. No new AI request was dispatched. Check Saved generation work before retrying.");
        if(error.code==="GENERATION_SUBMISSION_STALE")throw Error("The saved source changed. Synchronize the editor before submitting again.");
        if(error.code==="GENERATION_SUBMISSION_ACTIVE")throw Error("Another request is already in progress. Wait for it to finish or stop it before sending a new message.");
        if(error.status===401)throw Error("Reconnect your Zoéskoul session before submitting.");
        throw Error(error.status===429?"You are sending messages too quickly. Try again shortly. Your message is preserved.":"Zoé could not confirm your request. Your message is preserved; retrying it will not create a second request.");
      }
      throw error;
    }finally{
      if(assistantControlRef.current===control){
        // Submission progress is transient, including lost receipts and rejections.
        setThinkingSummary("");setThinkingCommentary(null);setThinkingPhase("checking");
        assistantRequestInFlight.current=false;assistantControlRef.current=null;setAssistantRequestPhase(null);setAssistantChecking(false);setSavedTaskRefresh(value=>value+1);
      }
    }
  }

  async function launchRetainedInitial() {
    const initial=retainedInitial;
    if(pendingWatchHandoff||!initial||!preferencesReady||!chatSnapshotReady||savedExecutionState!=="idle"||
      assistantRequestInFlight.current||sourceApplyInFlightRef.current||historyRestoreInFlightRef.current||codeDirty||codeDirtyRef.current||
      applyingPlan||applyingFileEdit||historySwitch||previewSourceVersion!==0||chatScopeRef.current?.sourceVersion!==0)return;
    // Consume only the URL's automatic-launch hint. The server queue is consumed
    // transactionally by admission. Ordinary reloads never auto-retry a paid run.
    try {
      const url=new URL(window.location.href);
      url.searchParams.delete("initialGeneration");
      window.history.replaceState(window.history.state,"",url.pathname+url.search+url.hash);
    } catch {setChatHistoryError("Could not reconcile the initial launch URL. No AI request was sent.");return;}
    const projectId=props.project.buildProjectId;
    const prior=initialRetryRef.current;
    const attempt=prior?.operationId===initial.operationId&&prior.projectId===projectId?prior:{operationId:initial.operationId,executionId:crypto.randomUUID(),projectId};
    initialRetryRef.current=attempt;
    assistantRequestInFlight.current=true;setAssistantChecking(true);setSavedTaskNotice(null);
    try{
      const response=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({command:"retry_initial",confirmed:true,sourceVersion:0,operationId:attempt.operationId,executionId:attempt.executionId})});
      const payload=await response.json().catch(()=>null);
      if(currentChatProjectRef.current!==projectId)return;
      if(response.status===202&&payload?.ok===true&&payload.receipt?.executionId===attempt.executionId){initialRetryRef.current=null;acknowledgeDurableCommand(projectId,attempt.executionId,"generation");}
      else if(response.status===402&&isAiCreditShortageCode(payload?.code))setSavedTaskNotice(aiCreditShortageMessage());
      else if(response.status===401){setAssistantAuthNeeded(true);setSavedTaskNotice("Reconnect before authorizing generation.");}
      else if(response.status===409){initialRetryRef.current=null;setSavedTaskNotice("The retained generation changed. Review its current status before retrying.");}
      else setSavedTaskNotice("Initial generation submission could not be confirmed. Review the saved task before retrying the same command.");
    }catch{if(currentChatProjectRef.current===projectId)setSavedTaskNotice("Initial generation submission could not be confirmed. Review the saved task before retrying the same command.");}
    finally{assistantRequestInFlight.current=false;setAssistantChecking(false);setSavedTaskRefresh(v=>v+1);}
  }
  useEffect(()=>{
    // A verified project receipt is enough to retire the HOME creation attempt,
    // even if generation was admitted by another tab. Never clear the editor's
    // separate pending metering record here.
    if(props.initialHomepageAttemptScope&&props.initialReceiptOperation)try{
      completeAiBrowserAttempt({storage:window.sessionStorage,projectId:props.initialHomepageAttemptScope,id:props.initialReceiptOperation});
    }catch{/* the durable project receipt remains authoritative */}
  },[props.initialHomepageAttemptScope,props.initialReceiptOperation]);
  // Homepage generation is dispatched by the durable server queue, never by
  // mount, tab refresh or a query parameter. The retained button is explicit.
  useEffect(()=>{
    if(!props.initialReceiptOperation)return;
    try{const url=new URL(window.location.href);if(url.searchParams.has("initialGeneration")){url.searchParams.delete("initialGeneration");window.history.replaceState(window.history.state,"",url.pathname+url.search+url.hash);}}catch{/* The durable queue remains authoritative. */}
  },[props.initialReceiptOperation]);

  async function refreshAfterSuccessfulApply(
    expectedVersion: number,
    approvedEdits?: ZoeSourceEditProposal["edits"],
    options?: Readonly<{ deferChatForHistoryRestore?: boolean; placement?:ZoeMediaPlacementReceipt; nativeMediaApplied?:true }>,
  ): Promise<readonly string[]> {
    const started = performance.now();
    const initialVersion = previewSourceTokenRef.current;
    const initialEpoch = chatScopeEpochRef.current;
    // Ordinary forward saves usually select their new revision. Speculate only
    // on a read: the history endpoint must confirm BOTH tokens before the
    // candidate is accepted. Restored/repair heads use the existing fallback.
    const forwardScope = approvedEdits && !options?.deferChatForHistoryRestore && expectedVersion > initialVersion
      ? decodeZoeVersionChatScope({sourceVersion:expectedVersion,savedVersion:expectedVersion}) : null;
    const forwardSnapshot = forwardScope ? readChatSnapshot(forwardScope,initialEpoch) : null;
    const confirmedSnapshot = forwardSnapshot
      ? forwardSnapshot.promise.then(() => forwardScope, () => null) : undefined;
    // Coalesce the scope and snapshot with the normal source-version effect.
    // Do not activate until the exact saved files and dirty-state fence pass.
    const prefetch = approvedEdits && !options?.deferChatForHistoryRestore
      ? readChatScope(expectedVersion,confirmedSnapshot) : null;
    let sourceMs = 0, chatMs = 0;
    let prefetchOpen = true;
    const prefetchState: {snapshot: ReturnType<typeof readChatSnapshot> | null} = {snapshot:null};
    // Start the exact revision's transcript as soon as its scope is known,
    // even while the authoritative workspace is still arriving. This is a
    // read only; activation remains fenced below by saved bytes and epoch.
    if (prefetch) void prefetch.promise.then(scope => {
      if (!scope || !prefetchOpen || currentChatProjectRef.current !== props.project.buildProjectId ||
          chatScopeEpochRef.current !== initialEpoch) return;
      prefetchState.snapshot = readChatSnapshot(scope,initialEpoch);
      void prefetchState.snapshot.promise.catch(() => {});
    }).catch(() => {});
    try {
      const useReferenceRead=referenceMode&&expectedVersion>0&&!options?.nativeMediaApplied&&!options?.placement;
      let latest = useReferenceRead?await fetchAuthoritativeReferenceShellProject({buildProjectId:props.project.buildProjectId}):await fetchAuthoritativeAppliedProject({
        buildProjectId: props.project.buildProjectId,
        expectedSourceVersion: expectedVersion,
      });
      if(latest.sourceVersion!==expectedVersion)throw Error("APPLIED_EDITOR_CHANGED");
      // A version match is insufficient: check each file actually matches the
      // approved proposal, before replacing any in-memory editor/preview state.
      const expectedEdits=approvedEdits&&options?.nativeMediaApplied?await verifyAppliedZoeNativeMediaEdits(latest.workspace,approvedEdits):approvedEdits;
      const verifiedPaths = expectedEdits ? verifyAppliedZoeSource(latest.workspace, expectedEdits) : [];
      if(options?.placement)await verifyZoeMediaPlacement(latest.workspace,options.placement);
      if(referenceMode&&expectedVersion>0&&!useReferenceRead){
        const projected=await fetchAuthoritativeReferenceShellProject({buildProjectId:props.project.buildProjectId});
        if(projected.sourceVersion!==latest.sourceVersion||projected.codeProjectId!==latest.codeProjectId)throw Error("APPLIED_EDITOR_CHANGED");
        latest=projected;
      }
      // Do not overwrite manual edits that appeared while a server apply was running.
      if (codeDirtyRef.current) throw new Error("APPLIED_EDITOR_BECAME_DIRTY");
      if (currentChatProjectRef.current !== props.project.buildProjectId ||
          previewSourceTokenRef.current !== initialVersion || chatScopeEpochRef.current !== initialEpoch)
        throw new Error("APPLIED_EDITOR_CHANGED");
      sourceMs = performance.now() - started;
      setEditorProject({...latest, workspace:preserveVersionWorkspaceView(latest.workspace,editorViewRef.current)});
      setPreviewWorkspace(latest.workspace);
      setPreviewSourceVersion(latest.sourceVersion);
      previewSourceTokenRef.current = latest.sourceVersion;
      invalidateSavedRevisionDiagnostics();
      codeDirtyRef.current = false;
      setCodeDirty(false);
      setEditorHydrationEpoch(current => current + 1);
      // History restores have already established a new authoritative source.
      // Chat has its own sourceVersion-keyed effect below: do not await a second
      // scope/history fetch in the History onRestored callback. Immediately
      // invalidate the previous version's chat before that effect executes.
      if (options?.deferChatForHistoryRestore) {
        chatScopeEpochRef.current += 1;
        // Even an identical-source restore can change the active history selection.
        setChatScopeRefreshEpoch(value => value + 1);
        chatScopeRef.current = null;
        setChatSavedVersion(null);
        historyLoadRef.current = null;
        chatHistoryRef.current = [];
        // Do not show abandoned turns while the new selection is loading.
        previousAssistantInstructions.current = [];
        deferredHistoryRef.current = null;
        deferredAssistantSubmission.current = null;
        setHasDeferredAssistantSubmission(false);
        setMessageDraft(undefined);
        chatFollowRef.current = true;
        chatScrollIntentRef.current = null;
        setMessages([]);
        setChatHistoryError(null);
        return verifiedPaths;
      }
      // Non-history apply paths retain their existing verified chat sequence.
      // The concurrent scope read is shared with the source-version effect.
      // A successful save loads the new bucket and its proven transcript prefix.
      // History reconciliation must not undo the server-authoritative source.
      const chatStarted = performance.now();
      try {
        if (await resolveChatScope(expectedVersion)) await ensureChatHistoryLoaded();
        else throw new Error("Chat source mismatch");
      } catch {
        if (previewSourceTokenRef.current === expectedVersion) {
          chatScopeRef.current = null;
          setChatSavedVersion(null);
          historyLoadRef.current = null;
          chatHistoryRef.current = [];
          setMessages([]);
          setChatHistoryError("The saved files are current, but their conversation couldn't load. AI is paused.");
        }
      }
      chatMs = performance.now() - chatStarted;
      return verifiedPaths;
    } finally {
      prefetchOpen = false;
      // Release speculative reads even if source verification failed. A late
      // scope response cannot start another speculative request after exit.
      const snapshot = prefetchState.snapshot;
      if (snapshot) chatSnapshotReadRef.current.release(snapshot.key,snapshot.promise);
      if (forwardSnapshot) chatSnapshotReadRef.current.release(forwardSnapshot.key,forwardSnapshot.promise);
      if (prefetch) chatScopeReadRef.current.release(prefetch.key,prefetch.promise);
      if (process.env.NODE_ENV === "development") console.info("[ZOE-AI-HYDRATE]",JSON.stringify({
        sourceVersion:expectedVersion,sourceMs:Math.round(sourceMs),chatMs:Math.round(chatMs),
        totalMs:Math.round(performance.now()-started),
      }));
    }
  }

  // Trusted preview preparation is automatic. A blocked historical dependency
  // never becomes an implicit owner approval or another saved history entry.
  // Explain failures in product language without asking users to inspect JSON.
  const dependencyRecoveryNeedsAttention = needsDependencyRecoveryAssistance(
    reactPreview?.state, reactPreview?.message,
  );

  async function verifySavedReactBuild() {
    // One explicit, non-AI saved-source check. Never trust an advisory Vite
    // frame as a compiler result or trigger a second build automatically.
    if (verifyingSavedBuild || diagnosticFenceRef.current.busy()) return;
    if (codeDirtyRef.current || assistantRequestInFlight.current || applyingFileEdit || applyingPlan ||
        sourceApplyInFlightRef.current || historySwitch || pendingFileEdit || pendingPlan) {
      setSavedBuildError("Save code and finish any active operation before verifying the saved build.");
      return;
    }
    const sourceVersion = previewSourceTokenRef.current;
    const fence = diagnosticFenceRef.current;
    const scope = {projectId:props.project.buildProjectId,sourceVersion};
    const ticket = fence.begin(scope);
    if (!ticket) return;
    const isCurrent = () => fence.isCurrent(ticket,{projectId:currentChatProjectRef.current,
      sourceVersion:previewSourceTokenRef.current},codeDirtyRef.current);
    setVerifyingSavedBuild(true);
    setSavedBuildError(null);
    setSavedBuildResult(null);
    try {
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(scope.projectId)}/assistant/verify-build`,
        {method:"POST", credentials:"same-origin", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({sourceVersion})},
      );
      const result: unknown = await response.json().catch(()=>null);
      if (!isCurrent()) return;
      if (!response.ok) {
        throw new Error(describeZoeSavedRevisionHttpFailure(response.status,result));
      }
      const verified = readZoeSavedRevisionDiagnostic(result,scope,props.project.stackId === "tanstack-start-v1");
      if (!verified) throw new Error("The returned verification could not be bound to this saved source revision.");
      setSavedBuildResult(verified);
    } catch (error) {
      if (isCurrent()) setSavedBuildError(error instanceof Error ? error.message : "Saved build verification unavailable.");
    } finally {fence.finish(ticket);setVerifyingSavedBuild(false);}
  }

  function prepareSavedRevisionRepair(automatic = false) {
    const applied=lastAppliedRevision;
    const key=JSON.stringify([props.project.buildProjectId,previewSourceTokenRef.current]);
    if (!applied || currentChatProjectRef.current!==props.project.buildProjectId ||
        (automatic && (!autoRepairEnabledRef.current || !hasZoeScopedCompilerEvidence(savedBuildResult,applied))) ||
        !canPrepareZoeRepair({applied,diagnostic:savedBuildResult,
      projectId:currentChatProjectRef.current,sourceVersion:previewSourceTokenRef.current,
      activeSavedVersion:chatScopeRef.current?.savedVersion,
      blocked:Boolean(pendingWatchHandoff) || backgroundActive || savedExecutionState!=="idle" || codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current ||
        applyingFileEdit || applyingPlan || verifyingSavedBuild || diagnosticFenceRef.current.busy() ||
        Boolean(historySwitch || pendingFileEdit || pendingPlan), attempted:repairAttemptsRef.current.has(key)})) return;
    // Explicit repair click or the separate session opt-in authorizes one
    // billable targeted request. No raw compiler/Vite output enters the prompt.
    const locations=hasZoeScopedCompilerEvidence(savedBuildResult,applied)
      ? savedBuildResult?.compilerLocations?.map(item=>`${item.code} at ${item.path}:${item.line}:${item.column}`).join("; ") : undefined;
    repairAttemptsRef.current.add(key);
    setRepairAttempted(key);
    void planChange({files:[],prompt:`Prepare a minimal targeted repair of saved source v${applied.sourceVersion}. The isolated saved build was rejected. ${locations ? `Verified compiler locations: ${locations}.` : "The exact cause is not confirmed."} Inspect only the existing files from the last AI edit: ${applied.editedPaths.join(", ")}. Fix a clear source issue only if you can identify it. Preserve all intended features, layout, data and existing functionality. Do not create files, change dependencies, settings or infrastructure, or regenerate the project. If no clear fix is possible, ask for clarification.`},false,undefined,applied,automatic).catch(error=>{
      if (currentChatProjectRef.current===applied.projectId) addMessage(isAiCreditShortage(error) ? AI_REPAIR_CREDIT_SHORTAGE_MESSAGE : "Repair could not complete. Review the saved revision or use Undo.");
    });
  }

  // Finish the base-version conversation before a source mutation. Never
  // move a stale turn to another version or weaken the server's CAS fence.
  async function prepareReviewedSourceApply(baseVersion: number) {
    await historyWritesRef.current;
    if (codeDirtyRef.current || previewSourceTokenRef.current !== baseVersion ||
        chatScopeRef.current?.sourceVersion !== baseVersion) {
      throw new Error("The source or conversation changed. Reload the saved version before applying the proposal.");
    }
  }

  // A successful source mutation has already advanced the server's CAS token.
  // Record the completion only in the newly verified conversation scope.
  async function recordAppliedSourceReceipt(savedVersion: number, message: string, serverOwned=false) {
    await ensureChatHistoryLoaded();
    if (currentChatProjectRef.current !== props.project.buildProjectId ||
        chatScopeProjectRef.current !== props.project.buildProjectId ||
        previewSourceTokenRef.current !== savedVersion ||
        chatScopeRef.current?.sourceVersion !== savedVersion) {
      throw new Error("Saved source conversation is not current.");
    }
    if(serverOwned){
      // The source transaction already saved the exact assistant receipt.
      // Refresh the selected conversation; never submit a duplicate browser turn.
      historyLoadRef.current=null;
      await ensureChatHistoryLoaded();
      return;
    }
    addMessage(message);
    await historyWritesRef.current;
  }

  async function applyPendingFileEdit(
    proposal: ZoeMediaSourceEditProposal | null = pendingFileEdit,
    origin: "manual" | "fresh-auto" = "manual",
  ) {
    const pendingFileEdit = proposal;
    if (pendingWatchHandoff || !pendingFileEdit || applyingFileEdit || applyingPlan || sourceApplyInFlightRef.current ||
        assistantRequestInFlight.current !== (origin === "fresh-auto") ||
        pendingFileEdit.buildVerification?.state === "failed") return;
    if (codeDirtyRef.current || previewSourceTokenRef.current !== pendingFileEdit.baseVersion) {
      setApplyPlanError("Unsaved or newer changes exist. Save/reload and request a new proposal.");
      return;
    }
    // The current authoritative receipt verifier supports at most this many files.
    // Fail before persistence rather than commit a batch the client cannot verify.
    if (pendingFileEdit.edits.length > ZOE_EDIT_MAX_FILES) {
      setApplyPlanError(`The proposal exceeds the workspace file limit (${ZOE_EDIT_MAX_FILES}). Your private working draft remains available.`);
      return;
    }
    sourceApplyInFlightRef.current = true;
    setApplyingFileEdit(true);
    setApplyPlanError(null);
    const progress = createZoeApplyProgress({
      now: () => performance.now(),
      onStage: setTargetedApplyStage,
      report: timing => {
        if (process.env.NODE_ENV === "development") console.info("[ZOE-AI-APPLY]", JSON.stringify(timing));
      },
    });
    let completed = false;
    try {
      progress.begin("prepare");
      await prepareReviewedSourceApply(pendingFileEdit.baseVersion);
      // Checkpoint-backed ordinary approvals are durable commands, not a
      // browser-owned PATCH. Compare exactly what the owner reviewed before
      // authorizing the immutable checkpoint. Never silently approve a newer draft.
      if(origin==="manual"&&pendingFileEdit.savedTaskId&&!pendingFileEdit.placementAssetId){
        const projectId=props.project.buildProjectId,version=pendingFileEdit.baseVersion;
        const stillCurrent=()=>currentChatProjectRef.current===projectId&&previewSourceTokenRef.current===version&&chatScopeRef.current?.sourceVersion===version&&!codeDirtyRef.current;
        const executionId=crypto.randomUUID();
        const outcome=await submitReviewedCandidateApproval({projectId,proposal:pendingFileEdit,executionId,isCurrent:stillCurrent});
        if(currentChatProjectRef.current!==projectId)return;
        setSavedTaskRefresh(value=>value+1);
        if(outcome!=="accepted")throw Error("Approval receipt not confirmed. The private proposal is preserved. Check Saved generation work before retrying.");
        if(stillCurrent())discardReviewedProposal();
        acknowledgeDurableCommand(projectId,executionId,"approval");
        completed=true;return;
      }
      progress.begin("verify-save");
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/edit`,
        { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseVersion: pendingFileEdit.baseVersion,
            ...(pendingFileEdit.savedTaskId?{savedTaskId:pendingFileEdit.savedTaskId,requireWorkerVerification:true}:{}),
            ...(pendingFileEdit.placementAssetId || pendingFileEdit.buildVerification?.state==="passed" ? {requireWorkerVerification:true} : {}),
            ...(pendingFileEdit.placementAssetId?{placementAssetId:pendingFileEdit.placementAssetId,...(pendingFileEdit.placementUsage?{placementUsage:pendingFileEdit.placementUsage}:{})}:{}),
            edits: pendingFileEdit.edits.map(({path, beforeSha256, content, create}) => ({ path, beforeSha256, content, create: create === true })) }) },
      );
      const data = await response.json().catch(() => null) as { ok?: boolean; message?: string; code?: string; sourceVersion?: number; productionBuild?: "passed" | "not-run";verification?:{outcome?:string};placement?:unknown;nativeMediaApplied?:true;chatReceiptStored?:true } | null;
      if(data?.code==="BUILD_EDIT_ALREADY_COMMITTED" && pendingFileEdit.savedTaskId){
        discardReviewedProposal();setSavedTaskRefresh(value=>value+1);
        throw new Error(data.message??"This task was already saved. Refresh to load the newer revision.");
      }
      if (!response.ok || !data?.ok) throw new Error(data?.message ?? data?.code ?? "Changes could not be applied.");
      const savedVersion = data.sourceVersion;
      if (typeof savedVersion !== "number" || !Number.isSafeInteger(savedVersion) || savedVersion < 1) {
        throw new Error("The edit was accepted but its saved source version could not be verified. Reload to inspect the server source before editing again.");
      }
      progress.begin("hydrate");
      const approvedEdits = pendingFileEdit.edits;
      discardReviewedProposal();
      let verifiedPaths: readonly string[];
      try {
        const placement=pendingFileEdit.placementAssetId?readZoeMediaPlacementReceipt(data.placement,pendingFileEdit.placementAssetId):undefined;
        if(placement?.usage!==pendingFileEdit.placementUsage)throw Error("Media placement receipt mismatch.");
        verifiedPaths = await refreshAfterSuccessfulApply(savedVersion, approvedEdits, {...(placement?{placement}:{}),...(data.nativeMediaApplied===true?{nativeMediaApplied:true as const}:{})});
      } catch {
        // The PATCH already committed: never retry it or write into the stale chat.
        setApplyPlanError("Edits were saved, but the source snapshot could not be verified or the editor became dirty. Do not reapply. Preserve unsaved work and refresh after resolving it.");
        return;
      }
      setThinkingSummary("");
      setThinkingPhase("checking");
      try {
        progress.begin("receipt");
        await recordAppliedSourceReceipt(savedVersion, describeZoeActionReceipt({kind:"source-verified",
          sourceVersion:savedVersion,verifiedPaths,productionBuild:data.productionBuild,browserIncomplete:data.verification?.outcome==="saved-with-warnings"}),data.chatReceiptStored===true);
        completed = true;
      } catch {
        setApplyPlanError(data.chatReceiptStored===true?"Your edits and completion message were saved, but the conversation could not be refreshed. Do not reapply. Reload the editor.":"Your edits were saved. The completion message could not be saved. Do not reapply. Refresh to load the current conversation.");
      }
    } catch (error) {
      setApplyPlanError(error instanceof Error ? error.message : "Edits could not be applied.");
    } finally {
      progress.finish(completed ? "completed" : "failed");
      setTargetedApplyStage(null);
      sourceApplyInFlightRef.current = false;
      setApplyingFileEdit(false);
    }
  }

  async function applyPendingPlan() {
    if (
      !pendingPlan ||
      applyingPlan || applyingFileEdit || sourceApplyInFlightRef.current || assistantRequestInFlight.current
    ) {
      return;
    }

    if (codeDirty) {
      setApplyPlanError("Save or discard unsaved editor changes before replacing project source.");
      return;
    }
    if (pendingPlanBaseVersion.current === null ||
        pendingPlanBaseVersion.current !== previewSourceVersion) {
      setApplyPlanError("Project source has changed since this plan was generated. Reload and request a new plan.");
      return;
    }
    sourceApplyInFlightRef.current = true;
    setApplyingPlan(true);
    setApplyPlanError(null);

    try {
      await prepareReviewedSourceApply(previewSourceVersion);
      const response =
        await fetch(
          `/api/build/projects/${encodeURIComponent(
            props.project.buildProjectId,
          )}/apply-plan`,
          {
            method: "POST",

            credentials:
              "same-origin",

            headers: {
              "Content-Type":
                "application/json",
            },

            body:
              JSON.stringify({
                baseVersion:
                  pendingPlanBaseVersion.current,

                specification:
                  pendingPlan.specification,
              }),
          },
        );

      const payload =
        await response.json() as {
          ok?: boolean;

          message?: string;

          apply?: {
            sourceVersion:
              number;
          };
        };

      if (
        !response.ok ||
        !payload.ok ||
        !payload.apply
      ) {
        throw new Error(
          payload.message ??
            "Plan could not be applied.",
        );
      }

      setPendingPlan(null);
      pendingPlanBaseVersion.current = null;
      try {
        await refreshAfterSuccessfulApply(payload.apply.sourceVersion);
      } catch {
        // The apply command already succeeded; don't submit a second plan.
        setApplyPlanError("The plan was saved, but the updated workspace could not be loaded. Refresh this page before making another edit.");
        return;
      }
      setThinkingSummary("");
      setThinkingPhase("checking");
      try {
        await recordAppliedSourceReceipt(payload.apply.sourceVersion, describeZoeActionReceipt({kind:"plan-applied",
          sourceVersion:payload.apply.sourceVersion}));
      } catch {
        setApplyPlanError("The plan was saved and loaded, but the completion message could not be saved. Do not reapply. Refresh to load the current conversation.");
      }
    } catch (error) {
      setApplyPlanError(
        error instanceof Error
          ? error.message
          : "Plan could not be applied.",
      );
    } finally {
      sourceApplyInFlightRef.current = false;
      setApplyingPlan(false);
    }
  }

  // Separate explicit session opt-in: normal successful edits do not spend
  // on extra builds. One verification and at most one repair per original AI
  // revision; no repair loop, no cross-project or dirty-source operation.
  useEffect(() => {
    const applied=lastAppliedRevision;
    if (!autoRepairEnabled || !autoRepairEnabledRef.current || !applied || applied.repairClosed ||
        props.project.stackId!=="tanstack-start-v1" || !observedViteError ||
        observedViteError.projectId!==props.project.buildProjectId || observedViteError.sourceVersion!==previewSourceVersion ||
        !matchesZoeAppliedRevision(applied,props.project.buildProjectId,previewSourceVersion,chatSavedVersion) ||
        codeDirty || historySwitch || assistantChecking || applyingFileEdit || applyingPlan || verifyingSavedBuild || pendingFileEdit || pendingPlan ||
        codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current || diagnosticFenceRef.current.busy() ||
        currentChatProjectRef.current!==applied.projectId || previewSourceTokenRef.current!==applied.sourceVersion ||
        chatScopeRef.current?.savedVersion!==applied.activeSavedVersion) return;
    const key=JSON.stringify([applied.projectId,applied.sourceVersion]);
    if (repairAttemptsRef.current.has(key)) return;
    if (savedBuildResult?.projectId===applied.projectId && savedBuildResult.version===applied.sourceVersion) {
      if (hasZoeScopedCompilerEvidence(savedBuildResult,applied)) prepareSavedRevisionRepair(true);
      return;
    }
    if (autoVerificationAttemptsRef.current.has(key)) return;
    autoVerificationAttemptsRef.current.add(key);
    void verifySavedReactBuild();
  },[autoRepairEnabled,lastAppliedRevision,observedViteError,previewSourceVersion,chatSavedVersion,codeDirty,historySwitch,
    assistantChecking,applyingFileEdit,applyingPlan,verifyingSavedBuild,pendingFileEdit,pendingPlan,savedBuildResult,props.project.buildProjectId,props.project.stackId]);

  // The receipt and subsequent authoritative watcher snapshots own busy presentation.
  const savedEditNoticeKey=zoeSavedEditNoticeKey(lastAppliedRevision,props.project.buildProjectId,previewSourceVersion,chatSavedVersion);
  const savedEditDismissed=savedEditNoticeKey!==null&&dismissedEditNotices.includes(savedEditNoticeKey);
  const draftPresentation=savedDraftPresentation({executionState:savedExecutionState,
    busy:assistantChecking||applyingFileEdit||applyingPlan||Boolean(pendingWatchHandoff||pendingFileEdit||pendingPlan||historySwitch)||savedTaskList?.stage==="saving"||stopRequested,
    admin:props.showOlderDrafts===true,current:savedTasks,older:olderSavedTasks,selected:selectedSavedTask});
  // Do not show provider commentary from the previous local request during reconnect.
  // While a fresh observed answer operation is active, its journal row owns the
  // status and icon. Keep reconnect, stop and receipt notices visible.
  const activeAnswerActivity=backgroundActive&&!watchUnavailable&&!pendingWatchHandoff&&!stopRequested&&savedExecutionState==="running"&&messages.some(message=>{
    const activity=message.activity;
    return activity?.kind==="step"&&activity.state==="running"&&activity.executionId===savedTaskList?.executionId&&(activity.stage==="web-search"||activity.stage==="source-read");
  });
  const durableActivityMessage=pendingWatchHandoff&&!assistantChecking
    ? (watchUnavailable?"Request receipt confirmed. Reconnecting to server status…":pendingWatchHandoff.kind==="generation"?"Request receipt confirmed. Synchronizing generation status…":"Verification command confirmed. Synchronizing status; no new AI generation was authorized.")
    : backgroundActive && savedTaskList?.executionId && !assistantChecking && !pendingWatchHandoff
      ? (watchUnavailable?"Reconnecting…":(savedExecutionState==="stopping"||stopRequested)?"Stopping…":retainedAuthorization?"Waiting for generation authorization…":savedTaskList.stage==="waiting-authorization"?"Waiting for connector authorization…":previewSourceVersion===0?initialPresentation.activity:savedTaskList.stage==="saving"?"Saving verified changes…":savedTaskList.stage==="recovering-verification"?"Recovering verification…":savedTaskList.stage==="queued"?"Queued…":watchHandoff?.projectId===props.project.buildProjectId&&watchHandoff.executionId===savedTaskList.executionId&&watchHandoff.kind!=="generation"?"Verifying…":"Working…")
      : null;

  return (
    <ProjectPublishingProvider key={props.project.buildProjectId} buildProjectId={props.project.buildProjectId} initialDeployment={props.initialDeployment} privateHydrationAllowed={props.privateHydrationAllowed}>
    <div
      ref={chatFrameRef}
      className={`zb-project-frame ${resizeStyles.frame}`}
      data-zoe-layout={!showApplicationPanel?"chat":viewportWidth===0?"pending":viewportWidth>=ZOE_CHAT_DESKTOP_MIN_WIDTH?"desktop":"compact"}
      style={showApplicationPanel && viewportWidth >= ZOE_CHAT_DESKTOP_MIN_WIDTH ? {
        display: "grid",
        gridTemplateColumns: `${effectiveChatWidth}px 8px minmax(0, 1fr)`,
        gridTemplateRows: "minmax(0, 1fr)",
        minWidth: 0,
      } as CSSProperties : undefined}
    >
      <aside
        className="zb-project-assistant-rail"
        id="zoebuild-chat-rail"
        style={viewportWidth >= ZOE_CHAT_DESKTOP_MIN_WIDTH ? {
          gridColumn: 1, minWidth: 0, maxWidth: "none", width: "100%", flex: "none",
        } : undefined}
        aria-label="Zoé project assistant"
      >
        <div className="zb-project-assistant-top">
          <header className="zb-project-assistant-header">
          <Link
            className="zb-project-rail-projects"
            href={`/${encodeURIComponent(props.locale)}/projects`}
            aria-label="Back to projects"
            title="Projects"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              focusable="false"
            >
              <path
                d="M14.5 6.5 9 12l5.5 5.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Link>

            <ZoeBuildLogoMark size={28} />


            <div>
              <strong>
                Zoé
              </strong>

              <p>
                {chatHistoryError && !chatSnapshotReady
                  ? "Conversation unavailable"
                  : chatSavedVersion === null
                  ? "Loading conversation…"
                  : chatSavedVersion>0?`Revision ${chatSavedVersion}`:initialPresentation.header}
              </p>
            </div>
          </header>
          {previewSourceVersion>0&&(props.project.stackId === "react-vite-v1" || props.project.stackId === "tanstack-start-v1") ? (
            <ProjectRevisionHistory
              buildProjectId={props.project.buildProjectId}
              stackId={props.project.stackId}
              currentVersion={previewSourceVersion}
              openRequest={historyOpenRequest}
              focusVersion={historyFocusVersion}
              undoRequest={historyUndoRequest}
              disabled={hasDeferredAssistantSubmission || historySwitch?.sourceVersion === null || codeDirty || assistantChecking || applyingFileEdit || applyingPlan || verifyingSavedBuild || Boolean(pendingFileEdit) || Boolean(pendingPlan)}
              onBeforeSwitch={async () => {
                if (historyRestoreInFlightRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current || codeDirtyRef.current || diagnosticFenceRef.current.busy() || deferredAssistantSubmission.current) throw new Error("Finish or cancel Zoé's current request and save code before switching versions.");
                const sourceAtConfirmation=previewSourceTokenRef.current;
                await historyWritesRef.current;
                if (historyRestoreInFlightRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current || codeDirtyRef.current || diagnosticFenceRef.current.busy() || deferredAssistantSubmission.current ||
                    previewSourceTokenRef.current!==sourceAtConfirmation) throw new Error("The project changed before switching versions.");
              }}
              onSwitchStart={(version) => {
                historyRestoreInFlightRef.current = true;
                setLiveChatReply(null);
                setLastAppliedRevision(null);
                invalidateSavedRevisionDiagnostics();
                setHistorySwitch({target:version,sourceVersion:null,restoreError:false});
              }}
              onSwitchFailure={(version, persisted) => {
                // A committed-but-unhydrated switch needs reload, not an AI call.
                if (!persisted) historyRestoreInFlightRef.current = false;
                setHistorySwitch(current => current?.target === version
                  ? (persisted ? {...current,restoreError:true} : null) : current);
              }}
              onStaleSource={reconcileStalePreview}
              onRestored={async (savedVersion, fromVersion) => {
                // The owner-scoped restore POST has already returned its saved
                // source token. A later authoritative project/chat fetch must
                // not leave the 45-second *unacknowledged restore* watchdog
                // running while the selected version is already Current.
                // Preview visibility still requires exact hydrated source and
                // runner acknowledgement via historySwitchHasSettled.
                setHistorySwitch(current => current?.target === fromVersion
                  ? {...current,sourceVersion:savedVersion,restoreError:false}
                  : current);
                setRestoredVersionPinned(savedVersion);
                await refreshAfterSuccessfulApply(savedVersion, undefined, {
                  deferChatForHistoryRestore: true,
                });
                // Managed TanStack restores are source-only. Preview readiness must
                // never keep the Code editor behind a completed history transition.
                if (props.project.stackId === "tanstack-start-v1") setHistorySwitch(null);
                historyRestoreInFlightRef.current = false;
              }}
            />
          ) : null}
          {process.env.NODE_ENV === "development" && mode === "code" && !settingsOpen && previewSourceVersion>0&&!pendingFileEdit && (props.project.stackId === "react-vite-v1" || props.project.stackId === "tanstack-start-v1") ? (
            <details className="zb-project-history-verification" aria-label="Developer diagnostics"><summary>Developer diagnostics</summary>
                  <button type="button" className="zb-project-assistant-apply"
                    onClick={() => void verifySavedReactBuild()} aria-describedby="zoe-build-verification-help"
                    disabled={verifyingSavedBuild || assistantChecking || applyingFileEdit || applyingPlan || codeDirty || Boolean(historySwitch) || Boolean(pendingPlan)}>
                    {verifyingSavedBuild ? "Verifying saved build…" : "Verify saved build (no AI)"}
                  </button>
                  <p id="zoe-build-verification-help">Check saved source v{previewSourceVersion} without AI, publishing or restarting Preview.</p>
                  {savedBuildError ? <p role="alert">{savedBuildError}</p> : null}
                  {savedBuildResult?.projectId === props.project.buildProjectId &&
                    savedBuildResult.version === previewSourceVersion && !codeDirty ? (
                    <p role="status" data-testid="zoe-saved-build-verification">
                      <strong>Saved build: {savedBuildResult.state === "passed" ? "Passed" :
                        savedBuildResult.state === "failed" ? "Failed" : "Not verified"}.</strong>{" "}
                      {savedBuildResult.message} ({savedBuildResult.reason})
                      {props.project.stackId === "tanstack-start-v1" ? ` Runtime checks: ${savedBuildResult.browserState ? "Passed (HTTP)" : savedBuildResult.runtimeState === "passed" ? "Passed" : savedBuildResult.runtimeState === "failed" ? "Failed" : "Not verified"}. Browser smoke: ${savedBuildResult.browserState === "smoke-passed" ? "Passed" : savedBuildResult.browserState === "smoke-failed" ? "Page exception" : "Not verified"}.` : ""}
                    </p>
                  ) : null}
                {props.project.stackId === "tanstack-start-v1" ? (
                  <label style={{display:"flex",alignItems:"center",gap:6,fontSize:11,margin:"0 4px 5px"}} title="One automatic repair for a verified compiler error in the last AI edit. Uses AI credits; the repaired candidate must pass the Worker build before saving.">
              <input type="checkbox" checked={autoRepairEnabled} disabled={assistantChecking||backgroundActive||!!pendingWatchHandoff}
                onChange={event=>{autoRepairEnabledRef.current=event.target.checked;setAutoRepairEnabled(event.target.checked);}}/>
              Auto-repair verified AI errors (uses credits)
            </label>
          ) : null}
                </details>
          ) : null}
        </div>

        <div className="zb-project-assistant-thread" ref={chatThreadRef}
          onScroll={onZoeChatThreadScroll}
          onWheel={(event) => {
            if (event.deltaY < 0) noteZoeReaderScroll("up");
            else if (event.deltaY > 0) noteZoeReaderScroll("down");
          }}
          onKeyDown={(event) => {
            if (["ArrowUp", "PageUp", "Home"].includes(event.key) ||
                (event.key === " " && event.shiftKey)) noteZoeReaderScroll("up");
            if (["ArrowDown", "PageDown", "End"].includes(event.key) ||
                (event.key === " " && !event.shiftKey)) noteZoeReaderScroll("down");
          }}
          onTouchStart={(event) => {
            chatTouchYRef.current = event.touches[0]?.clientY ?? null;
          }}
          onTouchMove={(event) => {
            const y = event.touches[0]?.clientY;
            if (y === undefined) return;
            const prev = chatTouchYRef.current;
            if (prev !== null && Math.abs(y - prev) > 1) {
              // Finger moves downward when the reader scrolls content upward.
              noteZoeReaderScroll(y > prev ? "up" : "down");
            }
            chatTouchYRef.current = y;
          }}
          onTouchEnd={() => { chatTouchYRef.current = null; }}
          onPointerDown={(event) => {
            // Pointer movements are only scroll gestures when dragging the
            // rail's scrollbar, not when selecting text or clicking Copy.
            const edge = event.currentTarget.getBoundingClientRect().right;
            if (event.clientX >= edge - 18) chatScrollbarDragYRef.current = event.clientY;
          }}
          onPointerMove={(event) => {
            const prev = chatScrollbarDragYRef.current;
            if (prev === null) return;
            if (Math.abs(event.clientY - prev) > 1)
              noteZoeReaderScroll(event.clientY > prev ? "down" : "up");
            chatScrollbarDragYRef.current = event.clientY;
          }}
          onPointerUp={() => { chatScrollbarDragYRef.current = null; }}
          onPointerCancel={() => { chatScrollbarDragYRef.current = null; }}
        >
          <div className={`${resizeStyles.conversationColumn} ${resizeStyles.threadColumn}`}>
           {chatSavedVersion === null || (!chatSnapshotReady && messages.length === 0) ? (
             chatHistoryError ? null : <div className="zb-project-chat-loading" role="status" aria-label="Loading conversation" aria-busy="true">
               {Array.from({length:6},(_,index)=><div key={index} className={resizeStyles.skeletonTurn}><ZoeBuildSkeleton /></div>)}
             </div>
           ) : messages.length === 0 ? (
            <div className="zb-project-assistant-empty">
              <strong>What should we build next?</strong>
            </div>
          ) : (
            <Fragment>
            {chatHasOlder&&!assistantChecking&&savedExecutionState!=="running"&&savedExecutionState!=="stopping"?<button type="button" disabled={loadingEarlierChat} onClick={()=>void loadEarlierChat()}>{loadingEarlierChat?"Loading…":"Load earlier messages"}</button>:null}
            {messages.map(
              (
                message,
                index,
              ) => {
                if(chatImageGroups.has(index)){
                  const group=chatImageGroups.get(index);
                  if(!group)return null;
                  return <div key={message.clientTurnId} className={activityStyles.historyImageGrid} aria-label="Generated project images">
                    {group.map(i=><div key={messages[i]!.clientTurnId} className={activityStyles.historyImageCell}>
                      <ZoeChatActivityRow activity={messages[i]!.activity!} projectId={props.project.buildProjectId} active={false}/>
                      <ZoeChatActivityRow activity={messages[i+1]!.activity!} projectId={props.project.buildProjectId} active={false}/>
                    </div>)}
                  </div>;
                }
                const steps=completedActivity.get(index);
                if(steps===null)return null;
                if(steps)return <details key={message.clientTurnId} className={activityStyles.completedGroup}>
                  <summary>{steps.length} completed steps</summary>
                  {steps.map(i=>chatModelGroups.get(i)===null?null:
                    <ZoeChatActivityRow key={messages[i]!.clientTurnId} activity={messages[i]!.activity!}
                      projectId={props.project.buildProjectId} active={false} modelGroup={chatModelGroups.get(i)??undefined}/>)}
                </details>;
                if(chatModelGroups.has(index)&&chatModelGroups.get(index)===null)return null;
                if(message.activity)return <ZoeChatActivityRow key={message.clientTurnId} activity={message.activity}
                  projectId={props.project.buildProjectId} modelGroup={chatModelGroups.get(index)??undefined} active={(message.activity.kind==="step"||message.activity.kind==="browser")&&(
                    (assistantChecking&&assistantControlRef.current?.executionId===message.activity.executionId)||
                    ((savedExecutionState==="running"||savedExecutionState==="stopping")&&savedTaskList?.executionId===message.activity.executionId))}/>;
                const videoReceipt=readZoeVideoChatReceipt(message.role,message.text,props.project.buildProjectId);
                const duplicateVideo=videoReceipt && messages.slice(0,index).some(turn=>turn.role==="assistant"&&turn.text===message.text);
                const rejection=videoChatRejectionAt(messages,index,props.project.buildProjectId);
                const rejectedVideo=videoReceipt&&isZoeVideoChatReceiptRejected(messages,index,props.project.buildProjectId);
                if(duplicateVideo||rejectedVideo)return null;
                const submittingVideo=videoReceipt&&videoActivity?.submitting&&videoActivity.projectId===props.project.buildProjectId&&videoActivity.jobId===videoReceipt.jobId;
                const generatedDocument=readZoeChatGeneratedDocument(message.role,message.text,props.project.buildProjectId);
                const generatedImage = readZoeChatGeneratedImage(message.role,message.text,props.project.buildProjectId);
                const preparedMail=readMailChatProposal(message.role,message.text);
                const interaction=readZoeChatInteraction(message.role,message.text,props.project.buildProjectId);
                const productionQuery=readZoeProductionQueryCard(message.role,message.text,props.project.buildProjectId);
                const uploadedImages=readZoeComposerImageAttachments(message.role,message.text);
                const uploadedFiles=readZoeComposerFileAttachments(message.role,message.text);
                return <Fragment key={message.clientTurnId ?? `${index}:${message.role}:${message.text}`}>
                {uploadedImages && <div role="group" aria-label="Uploaded images"
                  className={activityStyles.historyImageGrid}
                  style={{display:"grid",gridTemplateColumns:uploadedImages.assetIds.length===1?"minmax(0,1fr)":"repeat(2,minmax(0,1fr))",gap:6,marginInlineStart:"auto",width:uploadedImages.assetIds.length===1?"min(100%,220px)":"min(100%,300px)"}}>
                  {uploadedImages.assetIds.map(assetId=><div key={assetId} className={activityStyles.historyImageCell} style={{minWidth:0}}>
                    <ZoeChatGeneratedImage origin="uploaded" previewPath={privateMediaPath(props.project.buildProjectId,assetId)}/>
                  </div>)}
                </div>}
                {uploadedFiles&&<div role="group" aria-label="Retained project attachments" className="flex flex-wrap justify-end gap-2">
                  {uploadedFiles.references.map((ref,i)=><a key={ref.assetId} className="zb-media-chip" href={`${privateMediaPath(props.project.buildProjectId,ref.assetId)}?download=1`} title="Download retained project attachment">{ref.kind==="image"?"Image":ref.kind==="video"?"Video":"File"} {i+1} ↓</a>)}
                </div>}
                {((!uploadedImages&&!uploadedFiles)||uploadedImages?.text||uploadedFiles?.text) && <ZoeAssistantMessage
                  message={productionQuery?PRODUCTION_DATABASE_QUERY_CONTEXT_TEXT:interaction?(interaction.type==="clarification"?interaction.question:"Authorize the required connection to continue."):rejection?videoChatRejectionMessage(rejection):videoReceipt?.displayText ?? generatedImage?.displayText ?? (generatedDocument?"Document saved to project files.":undefined) ?? uploadedImages?.text ?? uploadedFiles?.text ?? message.text}
                  savedVersion={message.savedVersion}
                  projectId={props.project.buildProjectId}
                  turnId={message.clientTurnId}
                  role={message.role}
                  locale={props.locale}
                  animate={message.role === "assistant" && index === messages.length - 1 &&
                    liveChatReply?.projectId === props.project.buildProjectId &&
                    liveChatReply.turnId === message.clientTurnId}
                  onReusePrompt={!assistantChecking && !applyingFileEdit && !applyingPlan && !hasDeferredAssistantSubmission && chatDraftForTurn(messages, index) ? () => {
                    if (assistantRequestInFlight.current || chatScopeRef.current?.sourceVersion !== previewSourceTokenRef.current) return;
                    const draft = chatDraftForTurn(messages, index);
                    if (draft) setMessageDraft(draft);
                  } : undefined}
                  onOpenHistory={previewSourceVersion>0&&(props.project.stackId === "react-vite-v1" || props.project.stackId === "tanstack-start-v1") ? () => {
                    chatFollowRef.current = false;
                    setHistoryFocusVersion(message.savedVersion!==undefined&&message.savedVersion>0?message.savedVersion:null);
                    setHistoryOpenRequest(value => value + 1);
                  } : undefined}
                />}
                {preparedMail&&<button type="button" className="zb-media-chip" onClick={()=>{setMailProposal({projectId:props.project.buildProjectId,value:JSON.stringify(preparedMail,null,2)});setSettingsOpen(false);setMode("email");}}>Review in Email →</button>}
                {productionQuery?<ZoeProductionDatabaseQueryCard key={`${props.project.buildProjectId}:${message.clientTurnId??index}:${message.text}`} card={productionQuery}/>:null}
                {interaction && <ZoeChatInteractionCard interaction={interaction} waitingForAuthorization={savedTaskList?.stage==="waiting-authorization"&&savedExecutionState==="running"&&!stopRequested} activeAuthorizationId={savedTaskList?.stage==="waiting-authorization"&&savedExecutionState==="running"&&!stopRequested?savedTaskList.executionId:null} disabled={assistantChecking||applyingFileEdit||applyingPlan||backgroundActive||hasDeferredAssistantSubmission} onChoose={text=>setMessageDraft({text,reattachMedia:false})}
                  /> }
                {videoReceipt && !submittingVideo ? <ZoeChatGeneratedVideo key={`${props.project.buildProjectId}:${videoReceipt.jobId}`} projectId={props.project.buildProjectId} jobId={videoReceipt.jobId}/> : null}
                {generatedDocument?<ZoeGeneratedDocumentCard projectId={props.project.buildProjectId} {...generatedDocument}/>:null}
                {generatedImage ? <ZoeChatGeneratedImage key={generatedImage.previewPath} previewPath={generatedImage.previewPath}/> : null}
                </Fragment>;
              },
            )}
            </Fragment>
          )}

            {chatHistoryError ? <div role="status" className="zb-project-assistant-plan-error">
              <p>{chatHistoryError}</p>
              {!chatSnapshotReady ? <button type="button" onClick={()=>{
                setChatHistoryError(null);
                setChatScopeRefreshEpoch(value=>value+1);
              }}>Retry conversation</button> : null}
            </div> : null}
            {!pendingFileEdit && !pendingPlan && applyPlanError ? (
              <p role="alert" className="zb-project-assistant-plan-error">{applyPlanError}</p>
            ) : null}
            {!pendingFileEdit && !pendingPlan && (applyingFileEdit || applyingPlan) && !applyPlanError ? (
              <p role="status" className={activityStyles.shimmer}>{targetedApplyStage ? ZOE_APPLY_STAGE_LABELS[targetedApplyStage] : "Checking saved files and updating the conversation…"}</p>
            ) : null}
          {observedViteError?.projectId === props.project.buildProjectId &&
            observedViteError.sourceVersion === previewSourceVersion && !codeDirty && !historySwitch ? (
            <section className="zb-project-assistant-plan" aria-label="Development error observed">
              <strong>{observedViteError.kind === "startup" ? "Preview startup failed" : "Development error observed"} · source v{observedViteError.sourceVersion}</strong>
              <p role="alert">{observedViteError.kind === "startup" ? "Automatic startup retries are paused for this saved revision. Check the saved build or save a correction. The failure alone does not prove a source error." : "Vite reported an error while this saved revision was active. The signal alone does not identify its cause or prove a saved build failure."}</p>
              {lastAppliedRevision?.projectId === props.project.buildProjectId &&
                lastAppliedRevision.sourceVersion === previewSourceVersion &&
                lastAppliedRevision.activeSavedVersion === chatSavedVersion ? (
                  <p>This is the current AI-edited revision. The previous version remains available in version history. Automatic repair requires a separate opt-in and source-bound compiler evidence.</p>
                ) : null}
              {savedBuildResult?.projectId === props.project.buildProjectId && savedBuildResult.version === previewSourceVersion ? (
                <p role="status">{describeZoeSavedRevisionDiagnostic(savedBuildResult)}</p>
              ) : null}
              {savedBuildError ? <p role="alert">{savedBuildError}</p> : null}
              <button type="button" className={`zb-project-assistant-apply ${actionStyles.primary}`}
                disabled={verifyingSavedBuild || assistantChecking || applyingFileEdit || applyingPlan || Boolean(pendingFileEdit) || Boolean(pendingPlan)}
                onClick={() => void verifySavedReactBuild()}>
                {verifyingSavedBuild ? "Checking saved revision…" : "Check saved revision (no AI)"}
              </button>
              {canPrepareZoeRepair({applied:lastAppliedRevision,diagnostic:savedBuildResult,
                projectId:props.project.buildProjectId,sourceVersion:previewSourceVersion,activeSavedVersion:chatSavedVersion,
                blocked:codeDirty || assistantChecking || applyingFileEdit || applyingPlan || verifyingSavedBuild || Boolean(historySwitch || pendingFileEdit || pendingPlan),
                attempted:repairAttempted===JSON.stringify([props.project.buildProjectId,previewSourceVersion])}) ? (
                <button type="button" className={`zb-project-assistant-apply ${actionStyles.primary}`}
                  onClick={()=>prepareSavedRevisionRepair()}>Prepare one AI repair (uses credits)</button>
              ) : null}
              <button type="button" onClick={() => {setSettingsOpen(false);setMode("code");}}>Open Code</button>
              <button type="button" onClick={() => setObservedViteError(null)}>Dismiss notice</button>
            </section>
          ) : null}
          {!durableActivityMessage&&videoActivity?.projectId===props.project.buildProjectId ? (
            assistantChecking&&videoActivity.submitting?<p role="status" className={activityStyles.shimmer}>Submitting video generation…</p>:null
          ) : activeAnswerActivity ? null : <ZoeThinkingPanel busy={assistantChecking||Boolean(durableActivityMessage)}
            phase={durableActivityMessage?"checking":thinkingPhase} summary={durableActivityMessage?"":thinkingSummary}
            statusMessage={durableActivityMessage??undefined}
            commentary={!durableActivityMessage&&thinkingCommentary?.projectId===props.project.buildProjectId && thinkingCommentary.sourceVersion===previewSourceVersion ? thinkingCommentary.text : ""}/>}
          {hasDeferredAssistantSubmission ? (
            <section className="zb-project-assistant-plan" aria-label="Save source before asking Zoé">
              <strong>{codeDirty ? "Unsaved code changes" : "Ready to continue"}</strong>
              <p>{codeDirty
                ? "Zoé has not called the AI provider. Save your current source in Code view, then continue this request. Your unsaved work will not be discarded."
                : "Your source is saved. Continue your original request using the latest project version."}</p>
              <button type="button" className={`zb-project-assistant-apply ${actionStyles.primary}`}
                disabled={assistantChecking || applyingFileEdit || applyingPlan}
                onClick={() => {
                  if (codeDirty) {
                    setSettingsOpen(false);
                    setMode("code");
                    return;
                  }
                  const submission = deferredAssistantSubmission.current;
                  if (submission) void planChange(submission, true);
                }}>
                {codeDirty ? "Open Code to save" : "Continue with Zoé"}
              </button>
              <button type="button" onClick={() => {
                deferredAssistantSubmission.current = null;
                setHasDeferredAssistantSubmission(false);
              }}>Cancel pending request</button>
            </section>
          ) : null}
          {assistantAuthNeeded ? (
            <a
              className="zb-project-assistant-apply"
              href={`/api/auth/handoff/start?returnTo=${encodeURIComponent(`/${props.locale}/projects/${props.project.buildProjectId}`)}&locale=${encodeURIComponent(props.locale)}`}
            >
              Reconnect Zoéskoul session
            </a>
          ) : null}

          {pendingFileEdit ? (
            <section className="zb-project-assistant-plan" aria-label="Pending targeted source edits">
              <span className={`zb-project-assistant-plan-status${applyingFileEdit && !applyPlanError ? ` ${activityStyles.shimmer}` : ""}`}>{applyingFileEdit ? "Applying targeted edits" : "Review targeted edits"} · {pendingFileEdit.baseVersion>0?`source v${pendingFileEdit.baseVersion}`:"initial application"}</span>
              <strong className={applyingFileEdit && !applyPlanError ? `${activityStyles.shimmer} ${activityStyles.proposalSummary}` : undefined}>{pendingFileEdit.summary}</strong>
              {reviewRecoveryNotice ? <p role="status" className={applyingFileEdit && !applyPlanError && pendingFileEdit.placementAssetId ? activityStyles.shimmer : undefined}>{reviewRecoveryNotice}</p> : null}
              {targetedApplyStage ? <p role="status" className={applyingFileEdit && !applyPlanError ? activityStyles.shimmer : undefined}>{ZOE_APPLY_STAGE_LABELS[targetedApplyStage]}</p> : null}
              {!applyingFileEdit ? <p>Review all proposed file changes, including new pages. Nothing is saved until you approve. Source is checked before saving, without another AI request. Eligible local UI edits and simple file creation use the normal development save. Other edits require a Worker build. Preview errors are possible until the code is tested.</p> : null}
              {pendingFileEdit.buildVerification ? (
                <p role="status" data-testid="zoe-isolated-build-verification">
                  <strong>Isolated build: {pendingFileEdit.buildVerification.state === "passed" ? "Passed" :
                    pendingFileEdit.buildVerification.state === "failed" ? "Failed" : "Not verified"}.</strong>{" "}
                  {pendingFileEdit.buildVerification.message}
                  {pendingFileEdit.buildVerification.snapshotSha256 ?
                    ` Candidate ${pendingFileEdit.buildVerification.snapshotSha256.slice(0, 12)}.` : ""}
                </p>
              ) : null}
              {!applyingFileEdit && pendingFileEdit.edits.map((edit) => (
                <details key={edit.path}>
                  <summary>{edit.create ? "New file: " : "Edit: "}{edit.path}</summary>
                  <p>{edit.create ? "New file (did not exist)" : "Before"}</p>
                  <pre style={{whiteSpace:"pre-wrap",wordBreak:"break-word",maxHeight:180,overflow:"auto"}}>{edit.beforePreview}</pre>
                  <p>After</p>
                  <pre style={{whiteSpace:"pre-wrap",wordBreak:"break-word",maxHeight:180,overflow:"auto"}}>{edit.afterPreview}</pre>
                </details>
              ))}
              {pendingFileEdit.buildVerification?.state === "failed" ? (
                <p role="alert">This build failed. Discard the proposal and request a corrected edit; no source was changed.</p>
              ) : null}
              {applyPlanError ? <p role="alert" className="zb-project-assistant-plan-error">{applyPlanError}</p> : null}
              {!applyingFileEdit ? <>
              <button type="button" className={`zb-project-assistant-apply ${actionStyles.primary}`}
                disabled={applyingFileEdit || applyingPlan || assistantChecking || pendingFileEdit.buildVerification?.state === "failed"}
                onClick={() => void applyPendingFileEdit()}>
                {applyingFileEdit ? "Applying..." : applyPlanError && pendingFileEdit.savedTaskId ? "Retry save" : "Apply reviewed file edits"}
              </button>
              <button type="button" disabled={applyingFileEdit || applyingPlan || assistantChecking} onClick={() => {
                if (sourceApplyInFlightRef.current || assistantRequestInFlight.current) return;
                discardReviewedProposal(); setApplyPlanError(null);
              }}>Discard proposal</button>
              </> : null}
            </section>
          ) : null}

          {pendingPlan ? (
            <section
              className="zb-project-assistant-plan"
              aria-label="Pending Zoé plan"
            >
              <div>
                <span className="zb-project-assistant-plan-status">
                  Plan ready
                </span>

                <strong>
                  Review and apply the proposed changes
                </strong>

                <p>
                  Nothing changes in project source until you apply this plan. Full regeneration replaces the existing source.
                </p>

                {applyPlanError ? (
                  <p
                    className="zb-project-assistant-plan-error"
                    role="alert"
                  >
                    {applyPlanError}
                  </p>
                ) : null}
              </div>

              <button
                type="button"
                className={`zb-project-assistant-apply ${actionStyles.primary}`}
                disabled={applyingPlan || applyingFileEdit || assistantChecking}
                onClick={applyPendingPlan}
              >
                {applyingPlan
                  ? "Applying..."
                  : "Apply plan"}
              </button>
            </section>
          ) : null}
          </div>
        </div>

        <div className="zb-project-assistant-composer">
          <div className={resizeStyles.conversationColumn}>
          {replacementVersion!==null && replacementVersion>=previewSourceVersion &&
            (reactPreview?.confirmedSourceVersion!==replacementVersion||reactPreview.state==="error") ?
            <p role="status">Replacement saved as revision {replacementVersion}.{" "}
              {replacementVersion>previewSourceVersion?"Waiting for the editor to load the saved revision.":
                reactPreview?.state==="error"?"Preview could not sync. Retry the preview without replacing the file again.":"Preview synchronization pending."}
              {replacementVersion===previewSourceVersion&&reactPreview?.state==="error"&&reactPreview.onRetry?
                <button type="button" disabled={codeDirty} onClick={()=>reactPreview.onRetry?.()}>Retry preview</button>:null}
            </p>:null}
          {savedHeadSyncPending?<p role="status" className="zb-project-assistant-plan-error">{savedHeadSyncNotice??"A newer revision is saved. Synchronizing the editor automatically…"}</p>:null}
          {savedTaskNotice&&!selectedSavedTask?<div role="status" className="zb-project-assistant-plan-error"><p>{savedTaskNotice}</p>{savedTaskBillingAction?<ZoeBillingActionLinks action={savedTaskBillingAction}/>:null}</div>:null}
          {retainedInitial&&previewSourceVersion===0&&savedExecutionState==="idle"&&!assistantChecking&&!pendingWatchHandoff?<details><summary>Previous request</summary><div role="status">
            <p>Your previous request is saved. You can retry it if you want to continue.</p>
            <button type="button" className={actionStyles.primary} disabled={Boolean(pendingWatchHandoff)||!preferencesReady||!chatSnapshotReady||savedExecutionState!=="idle"||assistantChecking||codeDirty||applyingPlan||applyingFileEdit||Boolean(historySwitch)} onClick={()=>void launchRetainedInitial()}>Retry request</button>
          </div></details>:null}
          {props.project.stackId==="tanstack-start-v1"&&savedExecutionState===undefined&&!assistantChecking&&!pendingWatchHandoff?<p role="status" className={activityStyles.shimmer}>Checking saved generation status…</p>:null}
          {previewSourceVersion===0&&initialPresentation.recoveryNotice?<p role="status" className={activityStyles.shimmer}>{initialPresentation.recoveryNotice}</p>:null}
          {retainedAuthorization?<RetainedGenerationReauthorization key={`${props.project.buildProjectId}:${retainedAuthorization.executionId}:${retainedAuthorization.operationId}:${retainedAuthorization.sourceVersion}`} projectId={props.project.buildProjectId} target={retainedAuthorization} disabled={assistantChecking||codeDirty||codeDirtyRef.current||applyingPlan||applyingFileEdit||stopRequested||Boolean(historySwitch)} onRefresh={()=>{if(currentChatProjectRef.current===props.project.buildProjectId)setSavedTaskRefresh(v=>v+1);}} onReconnect={()=>{if(currentChatProjectRef.current===props.project.buildProjectId)setAssistantAuthNeeded(true);}}/>:null}
          {lastAppliedRevision?.projectId === props.project.buildProjectId &&
            lastAppliedRevision.sourceVersion === previewSourceVersion &&
            lastAppliedRevision.activeSavedVersion === chatSavedVersion && !codeDirty && !historySwitch &&
            !pendingFileEdit && !pendingPlan && !assistantChecking && !applyingFileEdit && !applyingPlan && !verifyingSavedBuild && !backgroundActive && !pendingWatchHandoff && savedEditNoticeKey!==null ? (
            <div key={savedEditNoticeKey} className={actionStyles.statusNotice} data-dismissed={savedEditDismissed} aria-hidden={savedEditDismissed||undefined}>
              <div className={actionStyles.statusNoticeClip}>
                <section className={actionStyles.undoEdit} aria-label="Saved AI edit">
                  <div className={actionStyles.statusNoticeTop}>
                    <span className={actionStyles.savedCheck}><ZoeFileGlyph name="check"/></span>
                    <div className={actionStyles.statusNoticeText} role="status"><strong>Changes saved</strong><span>Version {lastAppliedRevision.activeSavedVersion}</span></div>
                    <button type="button" className={actionStyles.dismissNotice} disabled={savedEditDismissed} aria-label="Dismiss undo notice" title="Dismiss" onClick={()=>setDismissedEditNotices(previous=>[...previous.filter(key=>key!==savedEditNoticeKey),savedEditNoticeKey].slice(-32))}><ZoeFileGlyph name="close"/></button>
                  </div>
                  <div className={actionStyles.statusNoticeActions}>
              <button type="button" className={actionStyles.undoButton} disabled={savedEditDismissed} onClick={() => {
                if (savedEditDismissed || codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current ||
                    previewSourceTokenRef.current !== lastAppliedRevision.sourceVersion ||
                    chatScopeRef.current?.savedVersion !== lastAppliedRevision.activeSavedVersion) return;
                chatFollowRef.current = false;
                setHistoryFocusVersion(lastAppliedRevision.previousSavedVersion);
                setHistoryOpenRequest(value => value + 1);
                setHistoryUndoRequest({projectId:lastAppliedRevision.projectId,sourceVersion:lastAppliedRevision.sourceVersion,
                  activeSavedVersion:lastAppliedRevision.activeSavedVersion,target:lastAppliedRevision.previousSavedVersion});
              }}><ZoeFileGlyph name="restore"/> Undo last AI edit</button>
              <span>Review version {lastAppliedRevision.previousSavedVersion} before restoring.</span>
                  </div>
                </section>
              </div>
            </div>
          ) : null}
          {draftPresentation.show ? <section aria-label="Saved generation work" className={actionStyles.savedDraft}>
            <div className={actionStyles.savedDraftHeading}>
              <strong><ZoeFileGlyph name="file"/>{savedTasks.length?"Saved draft":"Draft archive"}</strong>
              <button type="button" onClick={()=>setSavedTaskRefresh(value=>value+1)} disabled={assistantChecking||applyingFileEdit||applyingPlan} aria-label="Refresh saved drafts" title="Refresh saved drafts"><ZoeFileGlyph name="refresh"/></button>
            </div>
            {savedTasks.length>0?<select aria-label="Saved generation task" value={savedTaskId} onChange={event=>{setSavedTaskId(event.target.value);setSavedTaskNotice(null);}} disabled={assistantChecking||applyingFileEdit||applyingPlan}>
              {savedTasks.map(task=><option key={task.id} value={task.id}>{task.stagedFileCount} files · {task.sourceVersion===0?"Initial draft":`Revision ${task.sourceVersion}`} · {task.phase==="proposal-ready"?"Proposal ready":task.phase==="verification-pending"?"Build pending":task.phase==="media-pending"?"Media pending":"Incomplete"} · {new Date(task.updatedAt).toLocaleString()}</option>)}
            </select>:null}
            {selectedSavedTask?<>
              {shopifyConnectable&&selectedSavedTask.phase==="working"?<ShopifyAgentApproval key={`${props.project.buildProjectId}:${selectedSavedTask.id}:${selectedSavedTask.nextStep}:${selectedSavedTask.updatedAt}`} projectId={props.project.buildProjectId} taskId={selectedSavedTask.id} disabled={savedExecutionState!=="idle"||codeDirty||assistantChecking||applyingFileEdit||applyingPlan}/>:null}
              <div className={actionStyles.draftActions}>
                {draftPresentation.showResume?<button type="button" className={actionStyles.primary} disabled={Boolean(pendingWatchHandoff)||!preferencesReady||savedExecutionState===undefined||savedExecutionState==="running"||savedExecutionState==="stopping"||!selectedSavedTask.resumable||selectedSavedTask.sourceVersion!==previewSourceVersion||codeDirty||assistantChecking||applyingFileEdit||applyingPlan||Boolean(historySwitch||pendingPlan||hasDeferredAssistantSubmission)}
                  onClick={()=>void resumeSavedGeneration(selectedSavedTask)}><ZoeFileGlyph name="play"/>{selectedSavedTask.phase==="verification-pending"?"Resume verification":selectedSavedTask.sourceVersion===0?"Resume generation and save V1":selectedSavedTask.phase==="proposal-ready"?(autoApplyStyles?"Resume save":"Review saved proposal"):selectedSavedTask.phase==="media-pending"?"Resume media":"Resume generation"}</button>:null}
                {draftPresentation.showResume && process.env.NODE_ENV==="development" && (selectedSavedTask.phase==="working"||selectedSavedTask.phase==="verification-pending")?<button type="button"
                  title="Resume with existing project images and local optimization. Uses normal AI text credits and storage; does not authorize new image generation."
                  disabled={Boolean(pendingWatchHandoff)||!preferencesReady||savedExecutionState===undefined||savedExecutionState==="running"||savedExecutionState==="stopping"||!selectedSavedTask.resumable||selectedSavedTask.sourceVersion!==previewSourceVersion||codeDirty||assistantChecking||applyingFileEdit||applyingPlan||Boolean(historySwitch||pendingPlan||hasDeferredAssistantSubmission)}
                  onClick={()=>void resumeSavedGeneration(selectedSavedTask,true)}>Resume with existing images</button>:null}
                {selectedSavedTask.phase!=="media-pending"?<button type="button" disabled={savedExecutionState!=="idle"||assistantChecking||applyingFileEdit||applyingPlan||!!pendingWatchHandoff}
                  onClick={()=>void discardSavedDraft(selectedSavedTask)}>Discard draft</button>:null}
                {selectedSavedTask.stagedFileCount>0?<a href={`/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/tasks?operationId=${encodeURIComponent(selectedSavedTask.id)}`} download aria-label="Download draft" title="Download draft"><ZoeFileGlyph name="download"/></a>:null}
              </div>
              {draftPresentation.showResume && process.env.NODE_ENV==="development" && (selectedSavedTask.phase==="working"||selectedSavedTask.phase==="verification-pending")?<span>Existing images: uses normal AI text credits and storage, without new image generation.</span>:null}
              {!selectedSavedTask.resumable?<span>{selectedSavedTask.sourceVersion!==previewSourceVersion?"An older source revision. Download the preserved draft.":"This task cannot continue from the current state. Download the preserved draft."}</span>:null}
              {savedTaskNotice?<div role="status"><p>{savedTaskNotice}</p>{savedTaskBillingAction?<ZoeBillingActionLinks action={savedTaskBillingAction}/>:null}</div>:null}
            </>:null}
            {draftPresentation.older.length>0?<details className={actionStyles.olderDrafts}>
              <summary>Older drafts ({draftPresentation.older.length})</summary>
              <span>Verification can resume across a platform-only repair. Customer edits and media must be unchanged.</span>
              {!selectedSavedTask&&savedTaskNotice?<p role="status">{savedTaskNotice}</p>:null}
              {draftPresentation.older.map(task=><div key={task.id} className={actionStyles.draftActions}>
                <span>{task.stagedFileCount} file(s) · {task.sourceVersion===0?"Initial draft":`v${task.sourceVersion}`}</span>
                {task.phase==="verification-pending"&&task.sourceVersion>0&&task.sourceVersion+1===previewSourceVersion?
                  <button type="button" disabled={codeDirty||assistantChecking||applyingFileEdit||applyingPlan||savedExecutionState!=="idle"}
                    onClick={()=>void resumeSavedGeneration(task)}>Verify after repair</button>:null}
                {task.stagedFileCount>0?<a href={`/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/tasks?operationId=${encodeURIComponent(task.id)}`} download aria-label="Download draft" title="Download draft"><ZoeFileGlyph name="download"/></a>:null}
              </div>)}
            </details>:null}
          </section>:null}
          {assistantStopNotice ? <p role="status" className="zb-project-assistant-plan-error">{assistantStopNotice}</p> : null}
          {backgroundActive&&recoveredStop?.projectId===props.project.buildProjectId&&recoveredStop.executionId===recoveredExecutionId&&recoveredStop.notice?<p role="status" className="zb-project-assistant-plan-error">{recoveredStop.notice}</p>:null}
          {props.generationEmailEnabled&&backgroundActive&&savedExecutionState==="running"&&recoveredExecutionId&&!stopRequested&&!retainedAuthorization&&savedTaskList?.stage!=="waiting-authorization"?<ZoeGenerationEmailNotice key={`${props.project.buildProjectId}:${recoveredExecutionId}`} projectId={props.project.buildProjectId} executionId={recoveredExecutionId}/>:null}
          <ZoeBuildPromptComposer
                    acceptanceManaged
                    projectIdeas={ideas}
                    promptLocked={Boolean(pendingWatchHandoff)||backgroundActive||savedHeadSyncPending||(props.project.stackId==="tanstack-start-v1"&&(!preferencesReady||savedExecutionState===undefined))}
                    requestPhase={composerRequestPhase}
                    onCancel={stopComposerRequest}
                    onPrompt={(submission, accept) => planChange(submission, false, accept)}
                    messageDraft={messageDraft}
                    placeholder="Ask Zoé…"
                  />
          </div>
        </div>
      </aside>

      {showApplicationPanel ? <>
      <div
        className={resizeStyles.grip}
        role="separator"
        tabIndex={0}
        aria-label="Resize Zoé chat and workspace"
        aria-orientation="vertical"
        aria-controls="zoebuild-chat-rail"
        aria-valuemin={ZOE_CHAT_MIN_WIDTH}
        aria-valuemax={zoeChatWidthLimit(viewportWidth)}
        aria-valuenow={effectiveChatWidth}
        aria-valuetext={`${effectiveChatWidth} pixels`}
        data-dragging={chatDragRef.current !== null ? "true" : "false"}
        onPointerDown={event => {
          if (event.button !== 0 || measuredFrameWidth() < ZOE_CHAT_DESKTOP_MIN_WIDTH) return;
          chatDragRef.current = {
            pointerId: event.pointerId,
            left: event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={event => {
          const drag = chatDragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const next = clampZoeChatWidth(event.clientX - drag.left, measuredFrameWidth());
          chatWidthRef.current = next;
          setChatWidth(next);
        }}
        onPointerUp={event => {
          if (chatDragRef.current?.pointerId !== event.pointerId) return;
          chatDragRef.current = null;
          saveChatWidth(chatWidthRef.current);
          if (event.currentTarget.hasPointerCapture(event.pointerId))
            event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => { chatDragRef.current = null; }}
        onLostPointerCapture={() => { chatDragRef.current = null; }}
        onDoubleClick={() => saveChatWidth(ZOE_CHAT_DEFAULT_WIDTH)}
        onKeyDown={event => {
          const step = event.shiftKey ? 64 : 24;
          const next = event.key === "ArrowLeft" ? effectiveChatWidth - step
            : event.key === "ArrowRight" ? effectiveChatWidth + step
              : event.key === "Home" ? ZOE_CHAT_MIN_WIDTH
                : event.key === "End" ? zoeChatWidthLimit(measuredFrameWidth()) : null;
          if (next === null) return;
          event.preventDefault();
          saveChatWidth(next);
        }}
      />

      <section className="zb-project-stage"
        style={viewportWidth >= ZOE_CHAT_DESKTOP_MIN_WIDTH ? {
          gridColumn: 3, minWidth: 0, width: "100%", flex: "none",
        } : undefined}
      >
        <div
          className="zb-project-modebar"
          aria-label="Project workspace"
        >
          <span
            className="zb-project-modebar-title"
            title={editorProject.title}
          >
            {editorProject.title}
          </span>
          <div
            className="zb-project-mode-tabs"
            role="group"
            aria-label="Workspace view"
          >
            <button
              type="button"
              className="zb-project-mode-tab"
              data-active={
                !settingsOpen &&
                mode === "preview"
                  ? "true"
                  : "false"
              }
              aria-pressed={
                !settingsOpen &&
                mode === "preview"
              }
              onClick={() => {
                setSettingsOpen(false);
                setMode("preview");
              }}
            >
              <ProjectPreviewIcon className="zb-project-mode-icon" />
              Preview
            </button>

            <button
              type="button"
              className="zb-project-mode-tab"
              data-active={
                !settingsOpen &&
                mode === "code"
                  ? "true"
                  : "false"
              }
              aria-pressed={
                !settingsOpen &&
                mode === "code"
              }
              onClick={() => {
                setSettingsOpen(false);
                setMode("code");
              }}
            >
              <ProjectCodeIcon className="zb-project-mode-icon" />
              Code
            </button>

            <button type="button" className="zb-project-mode-tab" data-active={!settingsOpen && mode==="email"?"true":"false"} aria-pressed={!settingsOpen && mode==="email"} onClick={()=>{setSettingsOpen(false);setMode("email");}}>
              <svg className="zb-project-mode-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg> Email
            </button>
            <button
              type="button"
              className="zb-project-mode-tab"
              data-active={settingsOpen ? "true" : "false"}
              aria-pressed={settingsOpen}
              onClick={() => setSettingsOpen(true)}
            >
              Manage
            </button>
          </div>

          <PublishProjectButton leadingControl={<ZoeBuildSettingsMenu />} locale={props.locale} initialRevisionPending={previewSourceVersion===0} unsavedSource={codeDirty} onDomains={()=>{setAssistantSettingsSection("domains");setAssistantNavigationVersion(v=>v+1);setSettingsOpen(true);}} />
          {commerceEnabled && !settingsOpen && mode === "preview" ? (
            <StripeCheckoutReturnNotice buildProjectId={props.project.buildProjectId} />
          ) : null}
        </div>

        <div className="zb-project-stage-body">
    <main className="zb-builder-shell">

      <section className="zb-builder-stage">
        <div
          className="zb-project-preview-stage"
          hidden={settingsOpen || mode !== "preview"}
          aria-hidden={settingsOpen || mode !== "preview"}
          style={{position:"relative"}}
        >
            {historySwitch && (historySwitch.restoreError || !reactPreview?.ownerControl) ? <HistoryPreviewTransition
              target={historySwitch.target}
              sourceVersion={historySwitch.sourceVersion}
              restoreError={historySwitch.restoreError}
              previewMessage={reactPreview?.message ?? null}
              previewState={reactPreview?.state ?? "starting"}
              onRetry={historySwitch.sourceVersion !== null && reactPreview?.onRetry
                ? () => {
                    setHistorySwitch(current => current?.restoreError ? {...current,restoreError:false} : current);
                    reactPreview.onRetry?.();
                  }
                : undefined}
              onReload={() => window.location.reload()}
            /> : null}
            {dependencyRecoveryNeedsAttention && !historySwitch ? (
              <div data-testid="zoebuild-dependency-recovery-help" role="status"
                aria-label="Saved version preview needs attention"
                style={{position:"absolute",inset:0,zIndex:25,background:"var(--background,#fff)",display:"grid",placeItems:"center",padding:20,overflowY:"auto"}}>
                <div style={{maxWidth:400,width:"100%",textAlign:"center",fontSize:13}}>
                  <strong style={{fontSize:16}}>We couldn't prepare this preview</strong>
                    <p style={{opacity:.75}}>ZoeBuild couldn't verify the dependencies required by this saved version. Its files are unchanged.</p>
                    {reactPreview?.message ? <details style={{marginTop:10,textAlign:"left"}}>
                      <summary>Technical details</summary>
                      <p style={{overflowWrap:"anywhere",fontSize:12,opacity:.8}}>{reactPreview.message}</p>
                    </details> : null}
                  <div style={{display:"flex",gap:8,justifyContent:"center",flexWrap:"wrap",marginTop:12}}>
                    <button type="button" onClick={()=>reactPreview?.onRetry?.()}
                      disabled={codeDirty || !reactPreview?.onRetry}>Try again</button>
                    <button type="button" onClick={()=>setMode("code")}>View saved files</button>
                  </div>
                </div>
              </div>
            ) : null}
            {candidate?<details className="zb-project-preview-checkpoint">
              <summary>{!live?"Showing saved preview":reactPreview?.confirmedSourceVersion!==candidate.cursor?"Updating preview…":
                reactPreview.applicationRuntime==="hydrated"||reactPreview.applicationRuntime==="interactive"?"Live draft preview":"Preparing application…"}</summary>
              <p>Checkpoint {candidate.sequence} · {candidate.paths.length} files</p>
              {candidate.latest>candidate.sequence?<p role="status">Newer work saved at step {candidate.latest}. Preparing the next complete preview.</p>:null}
              <p>{previewSourceVersion?`Based on saved revision ${previewSourceVersion}`:"Private initial draft"} · Unpublished</p>
              <ul>{candidate.paths.map(path=><li key={path}><code>{path}</code></li>)}</ul>
              <button type="button" disabled={codeDirty||!!historySwitch} onClick={()=>setRestoredExecution(live?candidate.executionId:null)}>
                {live?previewSourceVersion?"Restore committed preview":"Hide draft preview":"Watch live changes"}</button>
            </details>:null}
            {previewSourceVersion===0&&!live?<div role="status" data-testid="zoebuild-initial-preview" style={{height:"100%",display:"grid",placeItems:"center",padding:24,textAlign:"center"}}>
              <div><strong>{initialPresentation.activity}</strong><p>Waiting for a complete preview batch.</p>{initialPresentation.recoveryNotice?<p>{initialPresentation.recoveryNotice}</p>:null}</div>
            </div>:<PersistentReactPreviewSlot
              buildProjectId={props.project.buildProjectId}
              slotId="project-preview"
              preview={fullStackPreview}
              active={!settingsOpen && mode === "preview" && !dependencyRecoveryNeedsAttention && !codeDirty}
            />}
            <div ref={setPreviewResolutionTarget} data-preview-source-resolution-target
              style={{position:"absolute",inset:0,zIndex:30,pointerEvents:"none"}}/>
        </div>

        <div
          className="zb-code-stage"
          style={{position:"relative"}}
          hidden={settingsOpen || mode !== "code"}
          aria-hidden={settingsOpen || mode !== "code"}
        >
          {historySwitch?.sourceVersion === null ? <div role="status"
            style={{position:"absolute",inset:0,zIndex:30,display:"grid",placeItems:"center",
              padding:24,background:"var(--zb-surface,var(--background,#fff))"}}>
            <p>Opening Revision {historySwitch.target} files…</p>
          </div> : null}
          {openedCode || mode==="code" ? <Suspense fallback={<p role="status">Opening Code…</p>}>
          <BuildWorkspaceClient
            importRequest={importRequest?.epoch===editorHydrationEpoch?importRequest.event:undefined}
            key={`${props.project.buildProjectId}:applied:${editorHydrationEpoch}`}
            project={editorProject}
            locale={props.locale}
            onWorkspaceViewChange={(workspace) => {
              if (activeEditorEpochRef.current === editorHydrationEpoch) editorViewRef.current=workspace;
            }}
            onWorkspaceSnapshot={(workspace) => {
              if (activeEditorEpochRef.current === editorHydrationEpoch) setPreviewWorkspace(workspace);
            }}
            onSourceVersionChange={(sourceVersion) => {
              if (activeEditorEpochRef.current !== editorHydrationEpoch) return;
              // CodeProject concurrency revisions are monotonically increasing.
              // An old editor mount must never lower the preview's source token.
              if (sourceVersion > previewSourceTokenRef.current) invalidateSavedRevisionDiagnostics();
              setPreviewSourceVersion(current => Math.max(current, sourceVersion));
            }}
            onDirtyChange={(dirty) => {
              if (activeEditorEpochRef.current !== editorHydrationEpoch) return;
              if (dirty && !codeDirtyRef.current) invalidateSavedRevisionDiagnostics();
              codeDirtyRef.current = dirty;
              setCodeDirty(dirty);
            }}
            onManageStorage={()=>{setAssistantSettingsSection("files");setAssistantNavigationVersion(v=>v+1);setSettingsOpen(true);}}
            replacementBlocked={codeDirty||backgroundActive||assistantChecking||applyingFileEdit||applyingPlan||Boolean(pendingWatchHandoff||pendingFileEdit||pendingPlan||historySwitch)}
            remoteWebPreview={fullStackPreview}
            previewResolutionTarget={previewResolutionTarget}
            remotePreviewActive={
              !settingsOpen && mode === "code"
            }
          />
          </Suspense> : null}
        </div>

        {!settingsOpen && mode==="email" ? <div style={{width:"100%",height:"100%",minHeight:0,minWidth:0,overflow:"hidden"}}>
          <Suspense fallback={<p role="status">Opening email…</p>}><EmbeddedMailWorkspace key={props.project.buildProjectId} projectId={props.project.buildProjectId} endpoint="/api/zoemail/workspace" proposal={mailProposal?.projectId===props.project.buildProjectId?mailProposal.value:undefined} onProposalConsumed={()=>setMailProposal(undefined)} /></Suspense>
        </div>:null}
        {settingsOpen ? (
          <Suspense fallback={<p role="status">Opening Manage…</p>}>
          <SiteSettingsWorkspacePanel
            onOpenCode={()=>{setSettingsOpen(false);setMode("code");}}
            key={`assistant-settings:${assistantNavigationVersion}`}
            initialSection={assistantSettingsSection}
            locale={props.locale}
            projectActionsDisabled={codeDirty||backgroundActive||assistantChecking||applyingFileEdit||applyingPlan||Boolean(pendingWatchHandoff||pendingFileEdit||pendingPlan||historySwitch)}
            onMetadataChange={value=>setEditorProject(current=>({...current,...value}))}
            project={editorProject}
            sourceVersion={previewSourceVersion}
            candidateHostname={commerceCandidate}
            commerceEnabled={commerceEnabled}
            shopifyConnectable={shopifyConnectable}
          />
          </Suspense>
        ) : null}
      </section>


    </main>
        </div>
      </section>
      </> : null}
    </div>
    </ProjectPublishingProvider>
  );
}
