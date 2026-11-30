"use client";

import Link from "next/link";

import {
  ProjectCodeIcon,
  ProjectPreviewIcon,
} from "@/components/builder/ProjectTopbarIcons";

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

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

import BuildWorkspaceClient from "./BuildWorkspaceClient";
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
import { mayHydratePreparedDependencySource } from "@/lib/build/preparedDependencyReplayPolicy";
import { preserveVersionWorkspaceView } from "@/lib/build/preserveVersionWorkspaceView";
import { needsDependencyRecoveryAssistance } from "@/lib/build/historyDependencyReview";
import SiteSettingsWorkspacePanel, { type Section as SiteSettingsSection } from "./SiteSettingsWorkspacePanel";
import { resolveZoeSelectedProvider } from "@/lib/build/zoeAssistantServiceIntent";
import { extractShopifyCandidateHostname } from "@/lib/commerce/extractShopifyCandidateHostname";
import type { ZoeSourceEditProposal } from "@/lib/build/zoeTargetedSourceEdit";
import {readZoeMediaPlacementReceipt,verifyZoeMediaPlacement,type ZoeMediaPlacementReceipt} from "@/lib/build/zoeMediaPlacement";
import StripeCheckoutReturnNotice from "./StripeCheckoutReturnNotice";
import ZoeThinkingPanel, {type ZoeThinkingPhase} from "./ZoeThinkingPanel";
import {readZoeEditEventStream} from "@/lib/build/zoeEditEventStream";
import {isAiCreditShortage,isAiCreditShortageCode,ZoeAiCreditShortageError} from "@/lib/billing/creditShortage";
import { ZOE_AI_OPERATION_HEADER } from "@/lib/build/aiBillingOperationIdentity";
import { getOrCreateAiBrowserAttempt, completeAiBrowserAttempt } from "@/lib/build/aiBrowserAttemptRecovery";
import { ZOEBUILD_SESSION_EXPIRED_EVENT, ZOEBUILD_SESSION_RENEWED_EVENT } from "@/lib/auth/useBuilderSessionContinuity";
import type { ZoeSemanticIntent } from "@/lib/build/zoeSemanticIntent";
import { PublishProjectButton, ProjectPublishingProvider, type PublishedDeploymentView } from "@/components/builder/PublishProjectButton";
import { useProjectDevelopmentPreview } from "@/components/builder/useProjectDevelopmentPreview";
import { PersistentReactPreviewSlot } from "@/components/builder/PersistentReactPreviewHost";
import { fetchAuthoritativeAppliedProject, fetchAuthoritativeCurrentBuildProject } from "@/lib/build/fetchAuthoritativeAppliedProject";
import { verifyAppliedZoeSource } from "@/lib/build/verifyAppliedZoeSource";
import actionStyles from "./ZoeAssistantActions.module.css";
import activityStyles from "./ZoeActivityText.module.css";
import ZoeAssistantMessage from "./ZoeAssistantMessage";
import ZoeChatGeneratedVideo from "./ZoeChatGeneratedVideo";
import {readZoeVideoChatReceipt,requestZoeChatVideo,zoeVideoChatReceipt,ZoeVideoDispatchRejected,zoeVideoChatRejectionReceipt,videoChatRejectionAt,videoChatRejectionMessage,isZoeVideoChatReceiptRejected} from "@/lib/build/zoeChatVideoGeneration";
import ZoeChatGeneratedImage from "./ZoeChatGeneratedImage";
import {readZoeChatGeneratedImage} from "@/lib/build/zoeChatGeneratedImage";
import { AI_EDIT_ACCESS_MESSAGE, AI_INTENT_BILLING_MESSAGE, AI_EDIT_BILLING_MESSAGE, AI_ANSWER_BILLING_MESSAGE } from "@/lib/build/zoeAiBillingAction";
import {chatDraftForTurn, type ZoeChatDraft} from "@/lib/build/zoeChatMessageActions";
import {requestZoeChatImage} from "@/lib/build/zoeChatImageGeneration";
import {ZOE_MEDIA_IMPORT,ZOE_MEDIA_UPDATED} from "@/components/builder/useZoeProjectMediaExplorer";
import { makeZoeChatTurn, type ZoeChatTurn } from "@/lib/build/zoeChatTurns";
import { serializeZoeConversationHistory } from "@/lib/build/zoeConversationContext";
import { mergeZoeChatHistory, readZoeChatHistoryPayload, readZoeChatTimelinePayload } from "@/lib/build/zoeChatHistoryClient";
import {matchingZoeVersionScope,decodeZoeVersionChatScope,type ZoeVersionChatScope} from "@/lib/build/zoeVersionChatScope";
import {keepReviewedProposal, recoverReviewedProposal, clearReviewedProposal} from "@/lib/build/zoeReviewedProposalSessionV12K11N";
import { readZoeAnswerEventStream } from "@/lib/build/zoeAnswerEventStream";
import { resolveZoeChatFollowState } from "@/lib/build/zoeChatAutoFollow";
import { describeZoeActionReceipt } from "@/lib/build/zoeConversationV2";
import { createZoeApplyProgress, ZOE_APPLY_STAGE_LABELS, type ZoeApplyStage } from "@/lib/build/zoeApplyProgress";
import { mayAutoApplyStyleEdit, mayAutoApplyPresentationEdit, mayAutoApplyPresentationCreation } from "@/lib/build/zoeAutoApplyStyleEdit";
import { ZOE_EDIT_MAX_FILES } from "@/lib/build/zoeSourceEditLimits";
import { createZoeScopedRead } from "@/lib/build/zoeScopedRead";
import { createZoeAssistantRequestControl, type ZoeAssistantRequestPhase } from "@/lib/build/zoeAssistantRequestControl";
import { measureZoeAssistantPhase, startZoeAssistantPreflight } from "@/lib/build/zoeAssistantPerformance";
import { canPrepareZoeRepair, hasZoeScopedCompilerEvidence, isScopedZoeRepair, matchesZoeAppliedRevision, type ZoeAppliedRevision, type ZoeUndoScope } from "@/lib/build/zoeRevisionRecovery";
import { createZoeRevisionDiagnosticFence, readZoeSavedRevisionDiagnostic, describeZoeSavedRevisionDiagnostic, describeZoeSavedRevisionHttpFailure, type ZoeSavedRevisionDiagnostic } from "@/lib/build/zoeSavedRevisionDiagnostic";

type ZoeMediaSourceEditProposal=ZoeSourceEditProposal & {placementAssetId?:string;placementUsage?:ZoeSemanticIntent["placementUsage"]};

type BuildWorkspaceProps =
  Parameters<
    typeof BuildWorkspaceClient
  >[0];

export default function ProjectBuilderShell(props: {
  locale: string;
  commerceEnabled: boolean;
  project:
    BuildWorkspaceProps["project"];

  initialDeployment?: PublishedDeploymentView | null;
  privateHydrationAllowed?: boolean;
}) {
  const [mode, setMode] =
    useState<ZoeBuildMode>("preview");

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

  useEffect(() => {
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
      setSettingsOpen(false);
      setMode("code");
    };
    window.addEventListener(ZOE_MEDIA_IMPORT,open);
    return () => {
      window.removeEventListener(ZOE_MEDIA_IMPORT,open);
    };
  },[props.project.buildProjectId]);

  const [commerceCandidate, setCommerceCandidate] = useState<string | null>(null);
  const [shopifyConnectedReturn, setShopifyConnectedReturn] = useState(false);
  const [assistantSettingsSection, setAssistantSettingsSection] = useState<SiteSettingsSection | undefined>();
  const [assistantNavigationVersion, setAssistantNavigationVersion] = useState(0);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("shopify") === "connected") {
      setShopifyConnectedReturn(true);
      setSettingsOpen(true);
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

  async function reconcileStalePreview(
    attemptedSourceVersion: number,
    allowEqualAfterBootstrap = false,
  ): Promise<boolean> {
    if (authoritativeRefreshInFlightRef.current) return authoritativeRefreshInFlightRef.current;
    // Do not throw away unsaved files, pending AI proposals, or a concurrent
    // selection while a stale preview is being reconciled.
    if (codeDirtyRef.current || assistantRequestInFlight.current || applyingFileEdit || applyingPlan ||
        pendingFileEdit || pendingPlan) return false;
    // The editor may already have received a newer authoritative revision
    // from a concurrent restore/save. In that case just restart its preview.
    if (previewSourceTokenRef.current !== attemptedSourceVersion)
      return previewSourceTokenRef.current > attemptedSourceVersion;
    const task = (async () => {
      try {
        const latest = await fetchAuthoritativeCurrentBuildProject({
          buildProjectId: props.project.buildProjectId,
        });
        if (codeDirtyRef.current || assistantRequestInFlight.current || applyingFileEdit || applyingPlan ||
            pendingFileEdit || pendingPlan) return false;
        if (previewSourceTokenRef.current !== attemptedSourceVersion)
          return previewSourceTokenRef.current > attemptedSourceVersion;
        if (!mayHydratePreparedDependencySource(
          attemptedSourceVersion, latest.sourceVersion, allowEqualAfterBootstrap)) return false;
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
        } catch {
          chatScopeRef.current = null;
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
  const reactPreviewEnabled =
    props.project.stackId === "tanstack-start-v1";

  const [assistantChecking, setAssistantChecking] = useState(false);
  const [applyingFileEdit, setApplyingFileEdit] = useState(false);
  const [verifyingSavedBuild, setVerifyingSavedBuild] = useState(false);
  const [
    applyingPlan,
    setApplyingPlan,
  ] =
    useState(false);

  const [observedViteError, setObservedViteError] = useState<{projectId:string;sourceVersion:number;kind:"vite"|"startup"}|null>(null);
  const [lastAppliedRevision, setLastAppliedRevision] = useState<ZoeAppliedRevision|null>(null);
  const [repairAttempted, setRepairAttempted] = useState<string|null>(null);
  const repairAttemptsRef = useRef(new Set<string>());
  const autoVerificationAttemptsRef = useRef(new Set<string>());
  const [autoRepairEnabled,setAutoRepairEnabled] = useState(false);
  const autoRepairEnabledRef = useRef(false);
  const repairProposalRef = useRef<{proposal:ZoeSourceEditProposal;applied:ZoeAppliedRevision}|null>(null);
  const reactPreview = useProjectDevelopmentPreview({
    enabled: reactPreviewEnabled,
    buildProjectId: props.project.buildProjectId,
    sourceVersion: previewSourceVersion,
    workspace: previewWorkspace,
    allowDependencyBootstrap: !codeDirty,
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
    thumbnailPaused: codeDirty || assistantChecking || applyingFileEdit || applyingPlan ||
      verifyingSavedBuild || Boolean(historySwitch),
    restoredDependencyPinned: restoredVersionPinned === previewSourceVersion,
    onSourceConflict: reconcileStalePreview,
    // Only invoked after a successful owner-authorized dependency bootstrap.
    // An exact-lock adoption may leave sourceVersion unchanged; refresh the
    // authoritative workspace without reloading the entire browser page.
    onDependencyPrepared: (version) => reconcileStalePreview(version, true),
  });

  // Never render a stale runner frame for a different selected source.
  const warmSavedUpdate = !historySwitch && restoredVersionPinned !== previewSourceVersion && !codeDirty &&
    reactPreview?.runtimeMode === "native" && reactPreview.hmrConnection !== "reconnecting" &&
    reactPreview.state === "ready" && Boolean(reactPreview.src) &&
    reactPreview.confirmedSourceVersion !== previewSourceVersion;
  const visibleReactPreview = reactPreview && reactPreview.confirmedSourceVersion !== previewSourceVersion
    ? {...reactPreview, src:null, state:reactPreview.state === "error" ? "error" as const :
        warmSavedUpdate ? "syncing" as const : "starting" as const}
    : reactPreview;
  // One full-stack preview surface in both Preview and Code. A missing session
  // is a loading/error state, never permission to run saved TanStack files in
  // the static HTML preview engine (which cannot enforce server/API isolation).
  const fullStackPreview: RemoteWebPreviewDescriptor = reactPreviewEnabled
    ? visibleReactPreview ?? {
        src: null,
        state: "starting",
        revision: 0,
        title: `${props.project.title} preview`,
        message: "Connecting to the isolated TanStack preview…",
      }
    : {
        src: null,
        state: "error",
        revision: 0,
        title: `${props.project.title} preview`,
        message: "This project does not use the supported TanStack Start stack.",
      };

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
  const chatScopeRef = useRef<ZoeVersionChatScope|null>(null);
  const chatScopeProjectRef = useRef<string|null>(null);
  const currentChatProjectRef = useRef(props.project.buildProjectId);
  currentChatProjectRef.current = props.project.buildProjectId;
  const [chatSavedVersion,setChatSavedVersion] = useState<number|null>(null);
  const historyLoadRef = useRef<Promise<void>|null>(null);
  const chatScopeEpochRef = useRef(0);
  const historyRestoreInFlightRef = useRef(false);
  const chatScopeReadRef = useRef(createZoeScopedRead<ZoeVersionChatScope | null>());
  const chatSnapshotReadRef = useRef(createZoeScopedRead<{
    restored: NonNullable<ReturnType<typeof readZoeChatHistoryPayload>>;
    timeline: NonNullable<ReturnType<typeof readZoeChatTimelinePayload>>;
  }>());
  const [chatScopeRefreshEpoch,setChatScopeRefreshEpoch] = useState(0);
  const historyWritesRef = useRef<Promise<void>>(Promise.resolve());
  const [chatHistoryError, setChatHistoryError] = useState<string|null>(null);
  const historyUrl = `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/history`;
  const sourceHistoryUrl = `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/source-history`;

  function activateChatScope(scope:ZoeVersionChatScope) {
    if (chatScopeProjectRef.current === props.project.buildProjectId && matchingZoeVersionScope(chatScopeRef.current,scope)) return;
    const prior = chatScopeRef.current;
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
      const response = await fetch(sourceHistoryUrl,{credentials:"same-origin",cache:"no-store"});
      const body:unknown = await response.json().catch(()=>null);
      const payload = body && typeof body === "object" ? body as Record<string,unknown> : null;
      if (!response.ok || payload?.ok !== true || payload.currentVersion !== expectedSourceVersion) return null;
      return decodeZoeVersionChatScope({sourceVersion:payload.currentVersion,savedVersion:payload.activeVersion});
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
      const response = await fetch(url,{credentials:"same-origin",cache:"no-store"});
      const payload:unknown = await response.json().catch(()=>null);
      const restored = readZoeChatHistoryPayload(payload);
      const timeline = readZoeChatTimelinePayload(payload,scope.savedVersion);
      const responseScope = decodeZoeVersionChatScope(payload);
      if (!response.ok || !restored || !timeline || !matchingZoeVersionScope(responseScope,scope))
        throw new Error("Chat history could not be restored.");
      return {restored,timeline};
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
      const {restored,timeline} = snapshot;
      // A late response from V1 must never replace the visible V2 conversation.
      if (currentChatProjectRef.current !== props.project.buildProjectId ||
          previewSourceTokenRef.current !== scope.sourceVersion ||
          chatScopeEpochRef.current !== epoch || !matchingZoeVersionScope(chatScopeRef.current,scope)) return;
      const local = chatHistoryRef.current;
      chatHistoryRef.current = mergeZoeChatHistory(restored,local);
      setMessages(mergeZoeChatHistory(timeline,local).slice(-120));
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
    void (async () => {
      const ready = await resolveChatScope(previewSourceVersion);
      if (ready) await ensureChatHistoryLoaded();
    })().catch(() => {
      // Never show the previous saved version's chat on a failed scope read.
      if (chatScopeEpochRef.current === epoch && previewSourceTokenRef.current === previewSourceVersion) {
        chatScopeRef.current = null;
        setChatSavedVersion(null);
        historyLoadRef.current = null;
        chatHistoryRef.current = [];
        setMessages([]);
        setChatHistoryError("Zoé's conversation is unavailable for this version. No AI request was sent.");
      }
    });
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
    chatHistoryRef.current = [...chatHistoryRef.current,turn];
    setMessages(current => [...current,turn].slice(-120));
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
  // Never put model replies into the browser's billing-recovery journal.
  // Only in-memory snapshots may accompany a live/repeated logical attempt.
  const requestConversationRef = useRef<{
    operationId: string; history: readonly string[];
  } | null>(null);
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
      setThinkingSummary("");
    }
  }
  useEffect(() => {
    // A departing editor must never auto-apply a late generation result.
    return () => { assistantControlRef.current?.cancel(); };
  }, [props.project.buildProjectId]);
  // Logical retries survive a same-tab refresh in short-lived sessionStorage.
  // No prompt, media contents, provider output or financial balance is stored.
  const pendingAiBillingAttempt = useRef<{id:string} | null>(null);
  // Preserve the existing, user-instruction-only journal for unresolved attempts.
  const previousAssistantInstructions = useRef<string[]>([]);
  useEffect(() => {
    // Follow layout changes on submitted turns, completed replies, and status.
    scrollZoeChatToBottom();
  }, [messages.length, assistantChecking]);
  const [thinkingPhase, setThinkingPhase] = useState<ZoeThinkingPhase>("checking");
  const [thinkingSummary, setThinkingSummary] = useState("");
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
    repairProposalRef.current=null;
    const storage = proposalStorage();
    if (storage) clearReviewedProposal(storage, props.project.buildProjectId);
    setPendingFileEdit(null);
    setReviewRecoveryNotice(null);
  }

  function acceptReviewedProposal(proposal: ZoeMediaSourceEditProposal, repair?: ZoeAppliedRevision) {
    if (proposal.placementAssetId) {
      // The old recovery serializer is text-only; do not silently drop the asset.
      discardReviewedProposal();
      setPendingFileEdit(proposal);
      setReviewRecoveryNotice("Media placement proposal is kept in this tab only and requires isolated build verification before saving.");
      return;
    }
    if (repair) {
      // Keep the stronger verification requirement attached to this proposal.
      // Do not recover it later as an ordinary fast-save proposal.
      repairProposalRef.current={proposal,applied:repair};
      setPendingFileEdit(proposal);
      setReviewRecoveryNotice("Repair proposal is kept in this tab only and requires isolated build verification before saving.");
      return;
    }
    const storage = proposalStorage();
    const kept = storage ? keepReviewedProposal(storage,
      props.project.buildProjectId, proposal) : false;
    setPendingFileEdit(proposal);
    setReviewRecoveryNotice(kept ? null :
      "This proposal is only in memory: browser storage is unavailable or the edit is too large. Keep this tab open; restarting may lose it.");
  }
  // Default on for local TanStack UI editing; users may opt out for this session.
  // Production stylesheet approval remains opt-in. Never replay on mount.
  const [autoApplyStyles, setAutoApplyStyles] = useState(
    props.project.stackId === "tanstack-start-v1" && process.env.NODE_ENV === "development",
  );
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

  function addMessage(
    message: string,
  ) {
    recordChatTurn("assistant", message);

    setSettingsOpen(false);
  }

  async function planChange(submission: ZoeBuildPromptSubmission, resumed = false, onAccepted?: () => void,
    repair?: ZoeAppliedRevision, automaticRepair = false) {
    if (historyRestoreInFlightRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current || applyingPlan || applyingFileEdit) return;
    assistantRequestInFlight.current = true;
    const control = createZoeAssistantRequestControl();
    assistantControlRef.current = control;
    setAssistantRequestPhase("generating");
    setAssistantStopNotice(null);
    setAssistantChecking(true);
    setThinkingPhase("checking");
    setThinkingSummary("");
    setVideoActivity(null);
    let mediaDispatched = false;
    let mediaScopeStillCurrent: (() => boolean) | null = null;
    try {
      const autoApplyRequested = autoApplyStyles && !resumed;
      const repairStillCurrent = () => !repair || (currentChatProjectRef.current===repair.projectId &&
        previewSourceTokenRef.current===repair.sourceVersion && chatScopeRef.current?.savedVersion===repair.activeSavedVersion &&
        !codeDirtyRef.current);
      const checkRepair = () => { if (!repairStillCurrent()) throw new Error("Saved revision changed. Repair canceled; no source was changed."); };
      const localEditMode = autoApplyStyles && process.env.NODE_ENV === "development";
      // Never spend on a request whose prior chat cannot be restored safely.
      try { await ensureChatHistoryLoaded(); }
      catch { control.check(); return; }
      control.check();
      checkRepair();
      if (chatScopeRef.current?.sourceVersion !== previewSourceTokenRef.current) {
        setChatHistoryError("Zoé is synchronizing the saved source. No AI request was sent.");
        return;
      }
      // Freeze the REAL preceding conversation (both roles) before the new user
      // message is rendered. Resuming a deferred edit reuses its original snapshot.
      const precedingHistory = resumed
        ? deferredHistoryRef.current ?? []
        : serializeZoeConversationHistory(chatHistoryRef.current);
      // A resumed prompt was already shown in the thread. Never duplicate its
      // user turn, create an AI attempt or send it to a provider while code is dirty.
      if (!resumed) {
        recordChatTurn("user", `${submission.prompt.trim() || "(media attached)"}${submission.files.length ? ` · ${submission.files.length} attachment(s)` : ""}`);
      }
      // The owner/entitlement context GET does not depend on the new chat row.
      // Overlap only that read with persistence; never start a model before the
      // durable turn, cancellation check, and exact source scope are confirmed.
      const readContext = () => measureZoeAssistantPhase("context_read", () => fetch(
        `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/${localEditMode ? "edit" : "context"}`,
        { credentials: "same-origin", cache: "no-store", signal: control.signal },
      ));
      const preflight = !codeDirty && !codeDirtyRef.current
        ? startZoeAssistantPreflight(readContext) : null;
      // Persist the user's turn before any billable provider call or source save.
      // A stale-version write must never be silently treated as a successful chat.
      try {await historyWritesRef.current;} catch {
        control.check();
        setChatHistoryError("This version's message wasn't saved. No AI request was sent.");
        return;
      }
      // Clear the submitted composer draft only after its user turn is durable.
      // The ongoing request remains locked; newer drafts are never cleared.
      if (!resumed) onAccepted?.();
      control.check();
      checkRepair();
      if (codeDirty || codeDirtyRef.current) {
        if (repair) throw new Error("Save your editor changes before requesting repair.");
        deferredHistoryRef.current = precedingHistory;
        deferredAssistantSubmission.current = submission;
        setHasDeferredAssistantSubmission(true);
        setPendingPlan(null);
        pendingPlanBaseVersion.current = null;
        discardReviewedProposal();
        setApplyPlanError(null);
        setAssistantChecking(false);
        setThinkingSummary("");
        setSettingsOpen(false);
        return;
      }
      deferredAssistantSubmission.current = null;
      deferredHistoryRef.current = null;
      setHasDeferredAssistantSubmission(false);
      // Resolve an authenticated project version BEFORE selecting the billable ID.
      // Uncertain outcomes leave the stored attempt intact for an identical retry.
      setAssistantAuthNeeded(false);
      setPendingPlan(null);
      pendingPlanBaseVersion.current = null;
      discardReviewedProposal();
      setApplyPlanError(null);

      const response = await (preflight ? preflight() : readContext());
      const payload = await response.json().catch(() => null) as {
        ok?: boolean;
        message?: string;
        code?: string;
        project?: {
          title: string; stackId: string | null; sourceVersion: number;
          activePath: string | null; entryPath: string | null;
        };
      } | null;
      control.check();
      if (response.status === 503 && payload?.code === "SESSION_AUTHORITY_UNAVAILABLE") {
        throw new Error(AUTHORITY_UNAVAILABLE_MESSAGE);
      }
      if (response.status === 401 || payload?.code === "BUILD_AUTH_REQUIRED") {
        setAssistantAuthNeeded(true);
        throw new Error("Zoé could not verify your session. Reconnect to Zoéskoul to continue. No project source was changed.");
      }
      if (payload?.code === "BUILD_AI_EDIT_NOT_ENTITLED") {
        // No paid intent has started. Return to ordinary conversation mode.
        setAutoApplyStyles(false);
        throw new Error(AI_EDIT_ACCESS_MESSAGE);
      }
      if (!response.ok || !payload?.ok || !payload.project) {
        throw new Error(payload?.message ?? "Project context could not be verified.");
      }
      const current = payload.project;
      if (current.sourceVersion !== previewSourceVersion ||
          current.sourceVersion !== previewSourceTokenRef.current ||
          chatScopeRef.current?.sourceVersion !== current.sourceVersion ||
          currentChatProjectRef.current !== props.project.buildProjectId || codeDirtyRef.current) {
        throw new Error("Project changed since this tab loaded. Save or reload before retrying AI generation.");
      }
      checkRepair();
      const attempt = await getOrCreateAiBrowserAttempt({
        storage:window.sessionStorage, projectId:props.project.buildProjectId,
        sourceVersion:current.sourceVersion, prompt:submission.prompt,
        files:submission.files.map(file=>({name:file.name,size:file.size,
          lastModified:file.lastModified,type:file.type})),
        // The billing journal stores user-only prompts, never provider outputs.
        previousInstructions:previousAssistantInstructions.current.slice(-6),
        conversation:precedingHistory,
      });
      control.check();
      const billingOperationId=attempt.id;
      if (attempt.recovered && attempt.conversation === null &&
          requestConversationRef.current?.operationId !== billingOperationId) {
        // Pre-upgrade attempts lack the exact model-request snapshot. Inspect
        // server-owned billing reservations without clearing the browser ID.
        // This diagnostic MUST NOT authorize a new provider call.
        let auditMessage = "Its original conversation was not preserved, so the operation cannot be replayed automatically.";
        try {
          const auditResponse = await fetch(
            `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/attempt-status?operationId=${encodeURIComponent(billingOperationId)}`,
            {credentials:"same-origin",cache:"no-store",signal:control.signal});
          const audit = await auditResponse.json().catch(()=>null) as {ok?:boolean; state?:string}|null;
          if (auditResponse.ok && audit?.ok) {
            auditMessage = audit.state === "held" ? "A credit reservation is still held and requires reconciliation." :
              audit.state === "terminal" ? "The recorded reservations are closed; the original conversation is still missing." :
              "No completed reservation is recorded; this does not establish that the model request never ran.";
          }
        } catch { /* Audit unavailable: always fail closed. */ }
        control.check();
        throw new Error(`The interrupted AI attempt needs review. ${auditMessage} No new AI request was sent or billed by this retry.`);
      }
      // Resumed requests use ONLY the frozen original context; a refreshed
      // chat window or newer user turn cannot rewrite the billed request.
      requestConversationRef.current={operationId:billingOperationId,
        history:attempt.conversation ?? requestConversationRef.current?.history ?? precedingHistory};
      const conversationForAttempt=requestConversationRef.current.history;
      pendingAiBillingAttempt.current={id:billingOperationId};
      const commitCompletedAttempt=()=>{
        completeAiBrowserAttempt({storage:window.sessionStorage,
          projectId:props.project.buildProjectId,id:billingOperationId});
        pendingAiBillingAttempt.current=null;
        if (requestConversationRef.current?.operationId === billingOperationId)
          requestConversationRef.current=null;
        previousAssistantInstructions.current=[...attempt.previousInstructions,submission.prompt].slice(-6);
      };
      // A model interprets the *complete* request and conversation context.
      // Local keyword lists do not decide whether the user meant edit/rebuild/settings.
      checkRepair();
      const intentResponse = await fetch(
        `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/intent`,
        { method: "POST", credentials: "same-origin", signal: control.signal, headers: { "Content-Type": "application/json", [ZOE_AI_OPERATION_HEADER]: billingOperationId },
          body: JSON.stringify({ prompt: submission.prompt, baseVersion: current.sourceVersion,
            previousInstructions: attempt.previousInstructions,
            conversation: conversationForAttempt }) },
      );
      const intentResult = await intentResponse.json().catch(() => null) as {
        ok?: boolean; code?: string; message?: string; intent?: ZoeSemanticIntent;
      } | null;
      control.check();
      if (intentResponse.status === 503 && intentResult?.code === "SESSION_AUTHORITY_UNAVAILABLE") {
        throw new Error(AUTHORITY_UNAVAILABLE_MESSAGE);
      }
      if (intentResponse.status === 401 || intentResult?.code === "BUILD_AUTH_REQUIRED") {
        setAssistantAuthNeeded(true);
        throw new Error("Zoé could not verify your session. Reconnect to Zoéskoul to continue. No project source was changed.");
      }
      if(intentResult?.code === "BUILD_AI_EDIT_NOT_ENTITLED") throw new Error(AI_EDIT_ACCESS_MESSAGE);
      if(intentResult?.code === "BUILD_AI_BILLING_NOT_READY")
        throw new Error(AI_INTENT_BILLING_MESSAGE);
      if(isAiCreditShortageCode(intentResult?.code))throw new ZoeAiCreditShortageError();
      if (!intentResponse.ok || !intentResult?.ok || !intentResult.intent) {
        throw new Error(intentResult?.message ?? intentResult?.code ?? "Zoé could not interpret the request.");
      }
      const semantic = intentResult.intent;
      let placementAssetId:string|undefined;
      let placementUsage:ZoeSemanticIntent["placementUsage"];
      checkRepair();
      if (repair && semantic.action !== "edit") {
        commitCompletedAttempt();
        throw new Error("The repair did not resolve to a targeted edit. No source was changed.");
      }
      if (submission.files.length && semantic.action !== "full_rebuild") {
        throw new Error("This request includes media, but this action does not support media. The attachment was not sent to the editor or silently ignored.");
      }
      // Media is another semantic action of this same composer, never a
      // separate form or a source mutation. Reuse the durable browser attempt.
      if (semantic.action === "generate_video") {
        setVideoActivity({projectId:props.project.buildProjectId,jobId:billingOperationId,submitting:false});
        if(!semantic.video){commitCompletedAttempt();setThinkingPhase("checking");setThinkingSummary("");addMessage("Video generation is not enabled. No video or image was generated, and no source was changed.");return;}
        const scope=chatScopeRef.current;
        const epoch=chatScopeEpochRef.current;
        const stillCurrent=()=>scope!==null && currentChatProjectRef.current===props.project.buildProjectId &&
          chatScopeEpochRef.current===epoch && matchingZoeVersionScope(chatScopeRef.current,scope) && previewSourceTokenRef.current===current.sourceVersion && !codeDirtyRef.current;
        control.check();if(!stillCurrent())return;
        // A previously confirmed rejection closes this logical attempt. Do not
        // reuse its ID for a new paid dispatch even if a later quota window opens.
        if(chatHistoryRef.current.some((_,index)=>videoChatRejectionAt(chatHistoryRef.current,index,props.project.buildProjectId)?.jobId===billingOperationId)){
          await historyWritesRef.current;control.check();if(!stillCurrent())return;
          commitCompletedAttempt();setThinkingSummary("");setThinkingPhase("checking");
          addMessage("The previous video request was not started. Submit a new request when the pilot limit allows it.");return;
        }
        setVideoActivity({projectId:props.project.buildProjectId,jobId:billingOperationId,submitting:true});
        const receipt=zoeVideoChatReceipt(billingOperationId);
        // Persist the job reference before dispatch. Refresh can recover it even
        // if the provider accepted the request but the browser lost the reply.
        if(!chatHistoryRef.current.some(turn=>turn.role==="assistant"&&turn.text===receipt))addMessage(receipt);
        await historyWritesRef.current;control.check();if(!stillCurrent())return;
        mediaScopeStillCurrent=stillCurrent;mediaDispatched=true;
        setThinkingPhase("model_requested");setThinkingSummary("Submitting video generation…");
        try{
          await requestZoeChatVideo({projectId:props.project.buildProjectId,requestId:billingOperationId,video:semantic.video,signal:control.signal});
        }catch(error){
          if(!(error instanceof ZoeVideoDispatchRejected))throw error;
          control.check();if(!stillCurrent())return;
          // Append the exact job-linked rejection through the existing scoped
          // history API. Only release the attempt once its terminal turn is saved.
          addMessage(zoeVideoChatRejectionReceipt(error.rejection));
          await historyWritesRef.current;control.check();if(!stillCurrent())return;
          commitCompletedAttempt();setThinkingSummary("");setThinkingPhase("checking");return;
        }
        control.check();if(!stillCurrent())return;
        commitCompletedAttempt();setThinkingSummary("");setThinkingPhase("checking");
        return;
      }
      if (semantic.action === "place_video") {
        placementAssetId=semantic.placementAssetId;placementUsage=semantic.placementUsage;
        if(!placementAssetId||!placementUsage)throw Error("No video was selected for placement.");
      }
      if (semantic.action === "place_image") {placementAssetId=semantic.placementAssetId;placementUsage=semantic.placementUsage;}
      if (semantic.action === "place_image" && !placementAssetId) throw Error("No image was selected for placement.");
      if (semantic.action === "generate_image" || semantic.action === "edit_image") {
        const scope = chatScopeRef.current;
        const epoch = chatScopeEpochRef.current;
        const stillCurrent = () => scope !== null && currentChatProjectRef.current === props.project.buildProjectId &&
          chatScopeEpochRef.current === epoch && matchingZoeVersionScope(chatScopeRef.current,scope) && previewSourceTokenRef.current === current.sourceVersion && !codeDirtyRef.current;
        control.check();
        if (!stillCurrent() || !semantic.image || (semantic.action==="edit_image" && !semantic.image.referenceAssetId)) throw new Error("The image request or saved project changed. No image request was sent.");
        setThinkingPhase("model_requested");
        setThinkingSummary(semantic.action === "edit_image" ? "Editing image (local paid provider pilot)…" : "Generating image (local paid provider pilot)…");
        mediaScopeStillCurrent = stillCurrent;
        mediaDispatched = true;
        const assetId = await requestZoeChatImage({projectId:props.project.buildProjectId,
          requestId:billingOperationId,image:semantic.image,signal:control.signal});
        control.check();
        if (!stillCurrent()) return;
        window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:props.project.buildProjectId}}));
        addMessage(`Generated image saved to project assets.\n\nAsset: ${assetId}\n\nApplication source is unchanged.`);
        await historyWritesRef.current;
        control.check();
        if (!stillCurrent()) return;
        if(semantic.imagePlacement!=="website") {
          commitCompletedAttempt();
          // A completed media-only request is not an unfinished source proposal.
          setThinkingSummary("");
          setThinkingPhase("checking");
          return;
        }
        placementAssetId=assetId;
        setThinkingSummary("Preparing the requested website placement…");
      }
      // History advances only after the whole logical request succeeds.

      if (semantic.action === "clarify") {
        commitCompletedAttempt();
        addMessage(semantic.reply || "Could you clarify what you want Zoé to do in this project?");
        return;
      }
      if (semantic.action === "answer") {
        // Distinct canonical answer reservation under the SAME logical browser
        // operation. Never complete/replace the attempt until answer is settled.
        // The server generates and settles before sending the answer stream.
        setThinkingPhase("model_requested");
        const answerResponse = await fetch(
          `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/answer`,
          {method:"POST",credentials:"same-origin",signal:control.signal,
            headers:{"Content-Type":"application/json","Accept":"text/event-stream",
              [ZOE_AI_OPERATION_HEADER]:billingOperationId},
            body:JSON.stringify({prompt:submission.prompt,baseVersion:current.sourceVersion,
              conversation:conversationForAttempt})},
        );
        control.check();
        if (answerResponse.status === 401) {
          setAssistantAuthNeeded(true);
          throw new Error("Zoé could not verify your session. Reconnect to continue.");
        }
        if (!answerResponse.ok) {
          const failure = await answerResponse.json().catch(()=>null) as
            {code?:string;message?:string} | null;
          control.check();
          if (answerResponse.status === 503 && failure?.code === "SESSION_AUTHORITY_UNAVAILABLE")
            throw new Error(AUTHORITY_UNAVAILABLE_MESSAGE);
          if (failure?.code === "BUILD_AI_EDIT_NOT_ENTITLED") throw new Error(AI_EDIT_ACCESS_MESSAGE);
          if (failure?.code === "BUILD_AI_BILLING_NOT_READY") throw new Error(AI_ANSWER_BILLING_MESSAGE);
          if (isAiCreditShortageCode(failure?.code)) throw new ZoeAiCreditShortageError();
          throw new Error(failure?.message ?? failure?.code ?? "Zoé could not complete its answer.");
        }
        // Do not store a partial answer after a dropped connection. The server
        // has already settled generation before releasing visible content.
        const completeAnswer = await readZoeAnswerEventStream(answerResponse);
        control.check();
        commitCompletedAttempt();
        addMessage(completeAnswer);
        return;
      }
      if (semantic.action === "provider_settings") {
        commitCompletedAttempt();
        // Semantic model selected a provider; resolve its exact canonical ID.
        // This is navigation, not a connection command or permission grant.
        const known = resolveZoeSelectedProvider(semantic.provider);
        if (known?.kind === "provider") {
          setAssistantSettingsSection(known.section);
          // Candidate discovery is presentation-only. Provider authorization,
          // credentials and routing remain exclusively server-owned.
          const candidate = known.section === "commerce" &&
            known.providerName.toLowerCase() === "shopify"
            ? extractShopifyCandidateHostname(submission.prompt)
            : null;
          setCommerceCandidate(candidate);
          addMessage(candidate
            ? `Shopify store ${candidate} detected. This detected hostname does not create or verify a store connection. Open Shopify in Site Settings to review connection status or authorize it.`
            : describeZoeActionReceipt({kind:"settings-opened",
                providerName:known.providerName,setupAvailable:known.setup!=="unavailable"}));
        } else if (known?.kind === "ambiguous") {
          setCommerceCandidate(null);
          setAssistantSettingsSection(undefined);
          addMessage(`${known.name} appears in multiple settings categories (${known.sections.join(" and ")}). Which capability should I open? No connection was changed.`);
        } else {
          setCommerceCandidate(null);
          setAssistantSettingsSection(undefined);
          addMessage(semantic.provider.trim()
            ? "Site settings opened. The requested provider isn't registered for setup here. No connection was changed."
            : "Site settings opened. Choose the provider or capability you'd like to configure. No connection was changed.");
        }
        setAssistantNavigationVersion(version => version + 1);
        setSettingsOpen(true);
        return;
      }
      if (semantic.action === "edit" || placementAssetId) {
        if (placementAssetId && (codeDirtyRef.current || currentChatProjectRef.current!==props.project.buildProjectId || previewSourceTokenRef.current!==current.sourceVersion || chatScopeRef.current?.sourceVersion!==current.sourceVersion)) throw Error("The media placement scope changed. No website change was saved.");
        if (codeDirty) throw new Error("Save or discard unsaved editor changes before preparing an AI edit.");
        if (current.sourceVersion !== previewSourceVersion) throw new Error("Project changed since this tab loaded. Reload before editing.");
        if (submission.files.length) throw new Error("Targeted source edits do not yet accept media. Nothing was silently dropped.");
        setThinkingPhase("model_requested");
        const editResponse = await fetch(
          `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/edit`,
          { method: "POST", credentials: "same-origin", signal: control.signal, headers: { "Content-Type": "application/json", "Accept": "text/event-stream", [ZOE_AI_OPERATION_HEADER]: billingOperationId },
            body: JSON.stringify({ prompt: submission.prompt, baseVersion: current.sourceVersion,
              pagePath: semantic.pagePath === "none" ? null : semantic.pagePath,
              ...(placementAssetId?{placementAssetId,...(placementUsage?{placementUsage}:{})}:{}),
              conversation: conversationForAttempt }) },
        );
        control.check();
        const streamed = editResponse.ok && editResponse.headers.get("content-type")?.includes("text/event-stream") === true
          ? await readZoeEditEventStream({response:editResponse,
              onReasoning: delta => { if (!control.signal.aborted) setThinkingSummary(text => (text + delta).slice(0, 12_000)); },
              onStatus: phase => { if (!control.signal.aborted) setThinkingPhase(phase); }}) : null;
        const editResult = streamed ? {ok:true, proposal:streamed.proposal,
          clarification:streamed.clarification} :
          await editResponse.json().catch(() => null) as {
            ok?: boolean; message?: string; code?: string; proposal?: ZoeSourceEditProposal | null;
            clarification?: string | null;
          } | null;
        control.check();
        if (streamed?.reasoningSummary) setThinkingSummary(streamed.reasoningSummary);
        if (editResponse.status === 503 && editResult?.code === "SESSION_AUTHORITY_UNAVAILABLE") {
          throw new Error(AUTHORITY_UNAVAILABLE_MESSAGE);
        }
        if (editResponse.status === 401 || editResult?.code === "BUILD_AUTH_REQUIRED") {
          setAssistantAuthNeeded(true);
          throw new Error("Zoé could not verify your session. Reconnect to Zoéskoul to continue. No source was changed.");
        }
        if (editResult?.code === "BUILD_AI_EDIT_NOT_ENTITLED") {
          throw new Error(AI_EDIT_ACCESS_MESSAGE);
        }
        if(editResult?.code === "BUILD_AI_BILLING_NOT_READY")
          throw new Error(AI_EDIT_BILLING_MESSAGE);
        if(isAiCreditShortageCode(editResult?.code))throw new ZoeAiCreditShortageError();
        if (editResponse.ok && editResult?.ok &&
            typeof editResult.clarification === "string" && editResult.clarification.trim()) {
          // The intent and edit attempts completed; a clarification is not an edit.
          // Never create a proposal or retry an already-finished provider request.
          commitCompletedAttempt();
          setThinkingSummary("");
          setThinkingPhase("checking");
          addMessage(editResult.clarification);
          return;
        }
        if (!editResponse.ok || !editResult?.ok || !editResult.proposal) {
          throw new Error(editResult?.message ?? editResult?.code ?? "Zoé could not propose a targeted edit.");
        }
        const reviewedProposal:ZoeMediaSourceEditProposal=placementAssetId?{...editResult.proposal,placementAssetId,...(placementUsage?{placementUsage}:{})}:editResult.proposal;
        if(placementAssetId && (currentChatProjectRef.current!==props.project.buildProjectId || previewSourceTokenRef.current!==current.sourceVersion || codeDirtyRef.current || chatScopeRef.current?.sourceVersion!==current.sourceVersion))throw Error("The media placement scope changed. No website change was saved.");
        if (repair && (!repairStillCurrent() || !isScopedZoeRepair(editResult.proposal,repair))) {
          commitCompletedAttempt();
          throw new Error("Repair exceeded the original edit scope or the source changed. No source was changed.");
        }
        if (repair) acceptReviewedProposal(editResult.proposal,repair);
        else if (placementAssetId) acceptReviewedProposal(reviewedProposal);
        else acceptReviewedProposal(editResult.proposal);
        commitCompletedAttempt();
        if (repair && automaticRepair && autoRepairEnabledRef.current && !attempt.recovered && repairStillCurrent()) {
          control.check();
          control.beginSave();
          setAssistantRequestPhase("saving");
          setAssistantChecking(false);
          addMessage("I've prepared a bounded repair. The isolated Worker must compile it before it can be saved.");
          await applyPendingFileEdit(editResult.proposal,"fresh-auto");
          return;
        }
        if (repair) {
          addMessage(describeZoeActionReceipt({kind:"source-proposed",
            summary:editResult.proposal.summary,fileCount:editResult.proposal.edits.length}));
          return;
        }
        const autoApplyPolicy = localEditMode
          ? (input: Parameters<typeof mayAutoApplyPresentationEdit>[0]) =>
              mayAutoApplyPresentationEdit(input) || mayAutoApplyPresentationCreation(input)
          : mayAutoApplyStyleEdit;
        if (autoApplyPolicy({
          enabled: autoApplyRequested, fresh: !attempt.recovered,
          stackId: current.stackId, sourceVersion: previewSourceTokenRef.current,
          chatSourceVersion: chatScopeRef.current?.sourceVersion,
          dirty: codeDirtyRef.current, proposal: reviewedProposal,
        })) {
          // Keep the originating AI lock held through the same verified apply.
          // The proposal argument avoids reading React state before its next render.
          control.beginSave();
          setAssistantRequestPhase("saving");
          addMessage(`I've prepared ${editResult.proposal.edits.length} ${editResult.proposal.edits.length === 1 ? "file change" : "file changes"}. I'll validate the changes before saving.`);
          setAssistantChecking(false);
          if (placementAssetId) await applyPendingFileEdit(reviewedProposal, "fresh-auto");
          else await applyPendingFileEdit(editResult.proposal, "fresh-auto");
          return;
        }
        addMessage(describeZoeActionReceipt({kind:"source-proposed",
          summary:editResult.proposal.summary,fileCount:editResult.proposal.edits.length}));
        return;
      }

      // Explicit full rebuilding is a distinct existing planning workflow.
      if (codeDirty) throw new Error("Save or discard unsaved editor changes before planning a full regeneration.");
      const plan = await requestZoeBuildPlan({
        ...submission,
        prompt: [
          "Full project regeneration requested. This is not an incremental source edit.",
          `Current project: ${current.title}.`,
          `Current registered stack: ${current.stackId ?? "none"}.`,
          `Current source version: ${current.sourceVersion}.`,
          `Active path: ${current.activePath ?? "none"}.`,
          "Do not invent provider connections, credentials, or payment behavior.",
          "User instruction:", submission.prompt,
        ].join("\n"),
      }, billingOperationId);
      // The shared plan helper may finish after Stop; never consume its late result.
      control.check();
      // A paid model may still propose a legacy/static runtime. Do not offer
      // an apply action that would destroy the existing React project.
      if (current.stackId && plan.specification.stackId !== current.stackId) {
        commitCompletedAttempt();
        addMessage(`The generated plan tried to switch this project from ${current.stackId} to ${plan.specification.stackId}. ZoeBuild kept your saved project unchanged. Ask Zoé to update the existing React components instead.`);
        return;
      }
      pendingPlanBaseVersion.current = current.sourceVersion;
      setPendingPlan(plan);
      commitCompletedAttempt();
      addMessage(formatZoeBuildPlan(
        plan,
        "Full regeneration proposal: applying this will replace existing source, not patch selected files. This plan has not been applied to project source yet.",
      ));
    } catch (error) {
      if (control.signal.aborted) {
        if (currentChatProjectRef.current === props.project.buildProjectId) {
          if (resumed) {
            deferredAssistantSubmission.current = null;
            deferredHistoryRef.current = null;
            setHasDeferredAssistantSubmission(false);
          }
          setAssistantStopNotice(mediaDispatched ? "Media request stopped in this chat. The provider may still finish, save an asset, or incur charges." : "Request stopped before saving. AI work already sent may still finish and use credits.");
        }
        return;
      }
      if (mediaDispatched && !mediaScopeStillCurrent?.()) return;
      // Let the composer show the inline funding prompt. Preserve its draft and media.
      if(isAiCreditShortage(error))throw error;
      addMessage(error instanceof Error ? error.message : "Zoé could not check the current project.");
    } finally {
      assistantRequestInFlight.current = false;
      assistantControlRef.current = null;
      setAssistantRequestPhase(null);
      setVideoActivity(value=>value?{...value,submitting:false}:null);
      setAssistantChecking(false);
    }
  }

  async function refreshAfterSuccessfulApply(
    expectedVersion: number,
    approvedEdits?: ZoeSourceEditProposal["edits"],
    options?: Readonly<{ deferChatForHistoryRestore?: boolean; placement?:ZoeMediaPlacementReceipt }>,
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
      const latest = await fetchAuthoritativeAppliedProject({
        buildProjectId: props.project.buildProjectId,
        expectedSourceVersion: expectedVersion,
      });
      // A version match is insufficient: check each file actually matches the
      // approved proposal, before replacing any in-memory editor/preview state.
      const verifiedPaths = approvedEdits ? verifyAppliedZoeSource(latest.workspace, approvedEdits) : [];
      if(options?.placement)await verifyZoeMediaPlacement(latest.workspace,options.placement);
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
      blocked:codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current ||
        applyingFileEdit || applyingPlan || verifyingSavedBuild || diagnosticFenceRef.current.busy() ||
        Boolean(historySwitch || pendingFileEdit || pendingPlan), attempted:repairAttemptsRef.current.has(key)})) return;
    // Explicit repair click or the separate session opt-in authorizes one
    // billable targeted request. No raw compiler/Vite output enters the prompt.
    const locations=hasZoeScopedCompilerEvidence(savedBuildResult,applied)
      ? savedBuildResult?.compilerLocations?.map(item=>`${item.code} at ${item.path}:${item.line}:${item.column}`).join("; ") : undefined;
    repairAttemptsRef.current.add(key);
    setRepairAttempted(key);
    void planChange({files:[],prompt:`Prepare a minimal targeted repair of saved source v${applied.sourceVersion}. The isolated saved build was rejected. ${locations ? `Verified compiler locations: ${locations}.` : "The exact cause is not confirmed."} Inspect only the existing files from the last AI edit: ${applied.editedPaths.join(", ")}. Fix a clear source issue only if you can identify it. Preserve all intended features, layout, data and existing functionality. Do not create files, change dependencies, settings or infrastructure, or regenerate the project. If no clear fix is possible, ask for clarification.`},false,undefined,applied,automatic).catch(error=>{
      if (currentChatProjectRef.current===applied.projectId) addMessage(isAiCreditShortage(error) ? "Repair needs additional AI credits. No repair was saved." : "Repair could not complete. Review the saved revision or use Undo.");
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
  async function recordAppliedSourceReceipt(savedVersion: number, message: string) {
    await ensureChatHistoryLoaded();
    if (currentChatProjectRef.current !== props.project.buildProjectId ||
        chatScopeProjectRef.current !== props.project.buildProjectId ||
        previewSourceTokenRef.current !== savedVersion ||
        chatScopeRef.current?.sourceVersion !== savedVersion) {
      throw new Error("Saved source conversation is not current.");
    }
    addMessage(message);
    await historyWritesRef.current;
  }

  async function applyPendingFileEdit(
    proposal: ZoeMediaSourceEditProposal | null = pendingFileEdit,
    origin: "manual" | "fresh-auto" = "manual",
  ) {
    const pendingFileEdit = proposal;
    const repairRecord=repairProposalRef.current;
    const repair=repairRecord && repairRecord.proposal===proposal ? repairRecord.applied : undefined;
    if (!pendingFileEdit || applyingFileEdit || applyingPlan || sourceApplyInFlightRef.current ||
        assistantRequestInFlight.current !== (origin === "fresh-auto") ||
        pendingFileEdit.buildVerification?.state === "failed") return;
    if (codeDirtyRef.current || previewSourceTokenRef.current !== pendingFileEdit.baseVersion) {
      setApplyPlanError("Unsaved or newer changes exist. Save/reload and request a new proposal.");
      return;
    }
    // The current authoritative receipt verifier supports at most this many files.
    // Fail before persistence rather than commit a batch the client cannot verify.
    if (pendingFileEdit.edits.length > ZOE_EDIT_MAX_FILES) {
      setApplyPlanError(`This editor can verify up to ${ZOE_EDIT_MAX_FILES} changed files in one revision. Request a smaller proposal; nothing was saved.`);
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
      if (repair && (!isScopedZoeRepair(pendingFileEdit,repair) ||
          !matchesZoeAppliedRevision(repair,currentChatProjectRef.current,previewSourceTokenRef.current,chatScopeRef.current?.savedVersion)))
        throw new Error("The repair scope changed. No source was saved.");
      const previousSavedVersion = chatScopeRef.current?.savedVersion;
      progress.begin("verify-save");
      const response = await fetch(
        `/api/build/projects/${encodeURIComponent(props.project.buildProjectId)}/assistant/edit`,
        { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseVersion: pendingFileEdit.baseVersion,
            ...(repair || pendingFileEdit.placementAssetId ? {requireWorkerVerification:true} : {}),
            ...(pendingFileEdit.placementAssetId?{placementAssetId:pendingFileEdit.placementAssetId,...(pendingFileEdit.placementUsage?{placementUsage:pendingFileEdit.placementUsage}:{})}:{}),
            edits: pendingFileEdit.edits.map(({path, beforeSha256, content, create}) => ({ path, beforeSha256, content, create: create === true })) }) },
      );
      const data = await response.json().catch(() => null) as { ok?: boolean; message?: string; code?: string; sourceVersion?: number; productionBuild?: "passed" | "not-run";placement?:unknown } | null;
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
        verifiedPaths = await refreshAfterSuccessfulApply(savedVersion, approvedEdits, placement?{placement}:undefined);
      } catch {
        // The PATCH already committed: never retry it or write into the stale chat.
        setApplyPlanError("Edits were saved, but the source snapshot could not be verified or the editor became dirty. Do not reapply. Preserve unsaved work and refresh after resolving it.");
        return;
      }
      const activeSavedVersion = chatScopeRef.current?.savedVersion;
      if (!pendingFileEdit.placementAssetId && typeof previousSavedVersion === "number" && typeof activeSavedVersion === "number" &&
          previousSavedVersion !== activeSavedVersion && chatScopeRef.current?.sourceVersion === savedVersion &&
          currentChatProjectRef.current === props.project.buildProjectId) {
        setLastAppliedRevision({projectId:props.project.buildProjectId,sourceVersion:savedVersion,
          previousSavedVersion:repair?.previousSavedVersion ?? previousSavedVersion,activeSavedVersion,
          editedPaths:[...verifiedPaths],repairClosed:Boolean(repair)});
      }
      setThinkingSummary("");
      setThinkingPhase("checking");
      try {
        progress.begin("receipt");
        await recordAppliedSourceReceipt(savedVersion, describeZoeActionReceipt({kind:"source-verified",
          sourceVersion:savedVersion,verifiedPaths,productionBuild:data.productionBuild}));
        completed = true;
      } catch {
        setApplyPlanError("Your edits were saved and verified, but the completion message could not be saved. Do not reapply. Refresh to load the current conversation.");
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

  return (
    <ProjectPublishingProvider key={props.project.buildProjectId} buildProjectId={props.project.buildProjectId} initialDeployment={props.initialDeployment} privateHydrationAllowed={props.privateHydrationAllowed}>
    <div
      ref={chatFrameRef}
      className="zb-project-frame"
      style={viewportWidth >= ZOE_CHAT_DESKTOP_MIN_WIDTH ? {
        display: "grid",
        gridTemplateColumns: `${effectiveChatWidth}px 8px minmax(0, 1fr)`,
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

            <div
              className="zb-project-assistant-avatar"
              aria-hidden="true"
            >
              Z
            </div>


            <div>
              <strong>
                Zoé
              </strong>

              <p>
                {chatSavedVersion === null
                  ? "Loading conversation…"
                  : `Version ${chatSavedVersion}`}
              </p>
            </div>
          </header>
          {(props.project.stackId === "react-vite-v1" || props.project.stackId === "tanstack-start-v1") ? (
            <ProjectRevisionHistory
              buildProjectId={props.project.buildProjectId}
              stackId={props.project.stackId}
              currentVersion={previewSourceVersion}
              openRequest={historyOpenRequest}
              focusVersion={historyFocusVersion}
              undoRequest={historyUndoRequest}
              buildVerification={!pendingFileEdit ? (
                <section className="zb-project-history-verification" aria-label="Verify saved build">
                  <button type="button" className={`zb-project-assistant-apply ${actionStyles.primary}`}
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
                      {props.project.stackId === "tanstack-start-v1" ? ` Runtime HTTP checks: ${savedBuildResult.runtimeState === "passed" ? "Passed" : savedBuildResult.runtimeState === "failed" ? "Failed" : "Not verified"}. Browser: not verified.` : ""}
                    </p>
                  ) : null}
                </section>
              ) : null}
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
                // Managed TanStack restores are source-only. The isolated browser
                // pilot deliberately has no Runner, so a missing preview must
                // never keep the Code editor behind a history transition.
                if (props.project.stackId === "tanstack-start-v1") setHistorySwitch(null);
                historyRestoreInFlightRef.current = false;
              }}
            />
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
           {chatSavedVersion === null ? (
             <p role="status">{chatHistoryError ? "Conversation unavailable." : "Loading conversation…"}</p>
           ) : messages.length === 0 ? (
            <div className="zb-project-assistant-empty">
              <strong>
                What should we build next?
              </strong>

              <p>
                Ask Zoé to change the design, content, layout, or project behavior.
              </p>
            </div>
          ) : (
            messages.map(
              (
                message,
                index,
              ) => {
                const videoReceipt=readZoeVideoChatReceipt(message.role,message.text,props.project.buildProjectId);
                const duplicateVideo=videoReceipt && messages.slice(0,index).some(turn=>turn.role==="assistant"&&turn.text===message.text);
                const rejection=videoChatRejectionAt(messages,index,props.project.buildProjectId);
                const rejectedVideo=videoReceipt&&isZoeVideoChatReceiptRejected(messages,index,props.project.buildProjectId);
                if(duplicateVideo||rejectedVideo)return null;
                const submittingVideo=videoReceipt&&videoActivity?.submitting&&videoActivity.projectId===props.project.buildProjectId&&videoActivity.jobId===videoReceipt.jobId;
                const generatedImage = readZoeChatGeneratedImage(message.role,message.text,props.project.buildProjectId);
                return <Fragment key={message.clientTurnId ?? `${index}:${message.role}:${message.text}`}>
                <ZoeAssistantMessage
                  message={rejection?videoChatRejectionMessage(rejection):videoReceipt?.displayText ?? generatedImage?.displayText ?? message.text}
                  savedVersion={message.savedVersion}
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
                  onOpenHistory={props.project.stackId === "react-vite-v1" || props.project.stackId === "tanstack-start-v1" ? () => {
                    chatFollowRef.current = false;
                    setHistoryFocusVersion(message.savedVersion ?? null);
                    setHistoryOpenRequest(value => value + 1);
                  } : undefined}
                />
                {videoReceipt && !submittingVideo ? <ZoeChatGeneratedVideo key={`${props.project.buildProjectId}:${videoReceipt.jobId}`} projectId={props.project.buildProjectId} jobId={videoReceipt.jobId}/> : null}
                {generatedImage ? <ZoeChatGeneratedImage key={generatedImage.previewPath} previewPath={generatedImage.previewPath}/> : null}
                </Fragment>;
              },
            )
          )}

            {chatHistoryError ? <p role="status" className="zb-project-assistant-plan-error">{chatHistoryError}</p> : null}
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
                  <p>This is the current AI-edited revision. Undo is available below. Automatic repair requires a separate opt-in and source-bound compiler evidence.</p>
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
          {lastAppliedRevision?.projectId === props.project.buildProjectId &&
            lastAppliedRevision.sourceVersion === previewSourceVersion &&
            lastAppliedRevision.activeSavedVersion === chatSavedVersion && !codeDirty && !historySwitch &&
            !pendingFileEdit && !pendingPlan && !assistantChecking && !applyingFileEdit && !applyingPlan && !verifyingSavedBuild ? (
            <section className="zb-project-assistant-plan" aria-label="Review the version before the last AI edit">
              <button type="button" onClick={() => {
                if (codeDirtyRef.current || assistantRequestInFlight.current || sourceApplyInFlightRef.current ||
                    previewSourceTokenRef.current !== lastAppliedRevision.sourceVersion ||
                    chatScopeRef.current?.savedVersion !== lastAppliedRevision.activeSavedVersion) return;
                chatFollowRef.current = false;
                setHistoryFocusVersion(lastAppliedRevision.previousSavedVersion);
                setHistoryOpenRequest(value => value + 1);
                setHistoryUndoRequest({projectId:lastAppliedRevision.projectId,sourceVersion:lastAppliedRevision.sourceVersion,
                  activeSavedVersion:lastAppliedRevision.activeSavedVersion,target:lastAppliedRevision.previousSavedVersion});
              }}>Undo last AI edit…</button>
              <p>Confirm restoring version {lastAppliedRevision.previousSavedVersion}. No AI request or source change occurs until you confirm.</p>
            </section>
          ) : null}
          {videoActivity?.projectId===props.project.buildProjectId ? (
            assistantChecking&&videoActivity.submitting?<p role="status" className={activityStyles.shimmer}>Submitting video generation…</p>:null
          ) : <ZoeThinkingPanel busy={assistantChecking} phase={thinkingPhase} summary={thinkingSummary}/>}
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
              <span className={`zb-project-assistant-plan-status${applyingFileEdit && !applyPlanError ? ` ${activityStyles.shimmer}` : ""}`}>{applyingFileEdit ? "Applying targeted edits" : "Review targeted edits"} · source v{pendingFileEdit.baseVersion}</span>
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
                {applyingFileEdit ? "Applying..." : "Apply reviewed file edits"}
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

        <div className="zb-project-assistant-composer">
          {assistantStopNotice ? <p role="status" className="zb-project-assistant-plan-error">{assistantStopNotice}</p> : null}
          {props.project.stackId === "tanstack-start-v1" ? (
            <label style={{display:"flex",alignItems:"center",gap:6,fontSize:11,margin:"0 4px 5px"}}>
              <input type="checkbox" checked={autoApplyStyles}
                disabled={assistantChecking || applyingFileEdit || applyingPlan || Boolean(pendingFileEdit) || Boolean(pendingPlan)}
                onChange={event => {
                  if (!assistantRequestInFlight.current && !sourceApplyInFlightRef.current)
                    setAutoApplyStyles(event.target.checked);
                }}/>
              {process.env.NODE_ENV === "development" ? "Auto-apply UI edits (this session)" : "Auto-apply styles (this session)"}
            </label>
          ) : null}
          {props.project.stackId === "tanstack-start-v1" && process.env.NODE_ENV === "development" ? (
            <label style={{display:"flex",alignItems:"center",gap:6,fontSize:11,margin:"0 4px 5px"}} title="One automatic repair for a verified compiler error in the last AI edit. Uses AI credits; the repaired candidate must pass the Worker build before saving.">
              <input type="checkbox" checked={autoRepairEnabled}
                onChange={event=>{autoRepairEnabledRef.current=event.target.checked;setAutoRepairEnabled(event.target.checked);}}/>
              Auto-repair verified AI errors (uses credits)
            </label>
          ) : null}
          <ZoeBuildPromptComposer
                    initialPromptProjectId={props.project.buildProjectId}
                    acceptanceManaged
                    requestPhase={assistantRequestPhase ?? (applyingFileEdit || applyingPlan ? "saving" : null)}
                    onCancel={stopAssistantRequest}
                    onPrompt={(submission, accept) => planChange(submission, false, accept)}
                    messageDraft={messageDraft}
                    placeholder="Ask Zoé…"
                  />
        </div>
      </aside>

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
            title={props.project.title}
          >
            {props.project.title}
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

            <button
              type="button"
              className="zb-project-mode-tab"
              data-active={settingsOpen ? "true" : "false"}
              aria-pressed={settingsOpen}
              onClick={() => setSettingsOpen(true)}
            >
              Site Settings
            </button>
          </div>

          <PublishProjectButton />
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
            {historySwitch ? <HistoryPreviewTransition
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
            <PersistentReactPreviewSlot
              buildProjectId={props.project.buildProjectId}
              slotId="project-preview"
              preview={fullStackPreview}
              active={!settingsOpen && mode === "preview" && !dependencyRecoveryNeedsAttention}
            />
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
            <p>Opening Version {historySwitch.target} files…</p>
          </div> : null}
          <BuildWorkspaceClient
            key={`${props.project.buildProjectId}:applied:${editorHydrationEpoch}`}
            project={editorProject}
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
            remoteWebPreview={fullStackPreview}
            remotePreviewActive={
              !settingsOpen && mode === "code"
            }
          />
        </div>


        {settingsOpen ? (
          <SiteSettingsWorkspacePanel
            key={`assistant-settings:${assistantNavigationVersion}`}
            initialSection={assistantSettingsSection ?? (shopifyConnectedReturn ? "commerce" : undefined)}
            project={props.project}
            candidateHostname={commerceCandidate}
            commerceEnabled={commerceEnabled}
          />
        ) : null}
      </section>


    </main>
        </div>
      </section>
    </div>
    </ProjectPublishingProvider>
  );
}
