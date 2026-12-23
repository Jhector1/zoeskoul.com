"use client";

import { getLearnerWorkspaceEnv, getLearnerWorkspaceStaticConfig } from "@zoeskoul/learner-workspace/runtime/appRuntime";
import { resolveWorkspaceInitialPane } from "@zoeskoul/learning-runtime/workspaceInitialPane";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLearnerWorkspaceTranslations as useTranslations } from "@zoeskoul/learner-workspace/runtime/appRuntime";
import { useResolvedAppTheme } from "@zoeskoul/preferences/react";
import { createPortal } from "react-dom";
import MathMarkdown from "@zoeskoul/learner-workspace/ui/markdown/MathMarkdown";

import {
    DEFAULT_CODE,
    DEFAULT_LANGS,
    DEFAULT_SQL_DIALECT,
    DEFAULT_SQL_DIALECTS,
} from "@zoeskoul/learner-workspace/runner/constants";
import {
    isControlled,
    type CodeRunnerProps,
    type TerminalDock,
    CodeRunnerFrame,
} from "@zoeskoul/learner-workspace/runner/types";
// import HeaderBar from "./runner/components/HeaderBar";
import EditorPane from "@zoeskoul/learner-workspace/runner/components/EditorPane";
import BinaryFileViewer from "@zoeskoul/learner-workspace/fullide/panes/BinaryFileViewer";
import OutputSurface, {
    type OutputSurfaceModel,
} from "@zoeskoul/learner-workspace/runner/components/OutputSurface";
import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";
import { useSplitSizing } from "@zoeskoul/learner-workspace/runner/hooks/useSplitSizing";
import ResizeSeparator from "../ui/ResizeSeparator";
import { beginViewportResizeDrag } from "../ui/resizeDrag";
import type { WorkspaceLanguage, SqlDialect } from "@zoeskoul/learner-workspace/contracts/practiceTypes";
import { runViaApi } from "@zoeskoul/learner-workspace/lib/code/runClient";
import { useCodeRunnerController } from "@zoeskoul/learner-workspace/runner/hooks/controller/useCodeRunnerController";
import { resolveRuntime } from "@zoeskoul/learner-workspace/runner/hooks/controller/useResolvedRuntime";
import XtermTerminal from "@zoeskoul/learner-workspace/runner/components/XtermTerminal";
import FullPrivilegesTerminal from "./components/FullPrivilegesTerminal";
import UnifiedLinuxTerminalPanel, { type UnifiedLinuxClientConfig } from "./components/UnifiedLinuxTerminalPanel";
import WorkspaceTerminalToolbar, { WorkspaceTerminalLayoutContext, WORKSPACE_TERMINAL_TABS_PANEL as PANEL_TABS, MOBILE_TAB_ACTIVE, MOBILE_TAB_IDLE } from "./components/WorkspaceTerminalToolbar";
import { getIdeOwnershipGate, type IdeOwnershipResult } from "./learningIdeOwnership";
import {
    normalizeRecoverableTerminalError,
    useWorkspaceTerminalController,
} from "@zoeskoul/learner-workspace/runner/hooks/pty/useWorkspaceTerminalController";
import { getAutomaticTerminalStartWaitMs } from "./terminalStartPacing";
import {
    buildTerminalAutoOpenKey,
    createTerminalEvidence,
    type WorkspaceSyncEntry,
    type WorkspaceTerminalConfig,
    type WorkspaceExplorerExecutorV6,
} from "@zoeskoul/learner-workspace/runner/runtime";
import { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { cx } from "@zoeskoul/learner-workspace/tools/utils/cx";
import HeaderBar from "@zoeskoul/learner-workspace/runner/components/HeaderBar";
import type { SqlPaneOptions } from "@zoeskoul/learner-workspace/runner/components/sql/results-pane/index";
import type {
    RunnerPaneTab,
    ToolRunnerPanePolicy,
    ToolSurface,
} from "@zoeskoul/curriculum-contracts";
import { resolveEditableWorkspaceFileId } from "@zoeskoul/learner-workspace/runner/workspaceEditing";
import {
    EDITOR_SPLIT_DEFAULT_RATIO,
    EDITOR_SPLIT_KEYBOARD_STEP,
    EDITOR_SPLIT_MAX_RATIO,
    EDITOR_SPLIT_MIN_RATIO,
    clampEditorSplitRatio,
    resolveEditorSplitOrder,
    resolveEditorSplitRatioFromClientX,
} from "@zoeskoul/learner-workspace/fullide/editorSplit";
import { learnerUiFlags } from "@zoeskoul/learner-workspace/lib/config/learnerUiFlags";
import {
    buildWorkspaceTerminalHostKey,
    buildWorkspaceTerminalOwnerKey,
    canCreateWorkspaceTerminalTab,
    cancelTerminalHostNow,
    cancelWorkspaceTerminalHost,
    cancelWorkspaceTerminalOwner,
    clearScheduledTerminalHostCleanup,
    createWorkspaceTerminalTab,
    getOrCreateTerminalWindowId,
    handoffWorkspaceTerminalHost,
    heartbeatTerminalHost,
    isWorkspaceTerminalOwnerReady,
    loadWorkspaceTerminalTabs,
    publishTerminalCapacityInvalidation,
    readTerminalCapacity,
    reconcileWorkspaceTerminalTabs,
    resolveWorkspaceTerminalActivationFailure,
    resolveWorkspaceTerminalHydration,
    saveWorkspaceTerminalTabs,
    scheduleTerminalHostCleanup,
    subscribeTerminalCapacityInvalidations,
    type TerminalCapacity,
    type WorkspaceTerminalTab,
} from "@zoeskoul/learner-workspace/runner/workspaceTerminalHosts";
import type {
    CodeRunnerController,
    WorkspaceTerminalController,
} from "@zoeskoul/learner-workspace/runner/runtime";

type MobilePane = "editor" | "output";
type OutputTab = RunnerPaneTab;
type PendingTerminalStartMode = "create" | "attach";

export function resolveWorkspaceTerminalPresentation(args: {
    activationPending: boolean;
    mode: PendingTerminalStartMode | null;
    displayMatches: boolean;
    controllerMatches: boolean;
}) {
    return {
        /** Startup progress belongs in the tab strip, never over the terminal transcript. */
        showOpening: false,
        /** Existing tabs keep their preserved transcript while the socket reattaches. */
        showTranscript: args.displayMatches,
        /** Keystrokes are accepted only after this exact owner is attached. */
        inputAttached: args.controllerMatches,
    };
}

export function resolveWorkspaceTerminalLeaseKey(args: {
    authoredWorkspaceKey?: string | null;
    exerciseStateKey: string;
}) {
    return args.authoredWorkspaceKey ?? args.exerciseStateKey;
}

export function resolveWorkspaceTerminalTabStrip(args: {
    tabs: WorkspaceTerminalTab[];
    pendingTerminalStartId: string | null;
    pendingTerminalStartMode: PendingTerminalStartMode | null;
}) {
    const pendingTab =
        args.pendingTerminalStartMode === "create" &&
        args.pendingTerminalStartId
            ? args.tabs.find((tab) => tab.id === args.pendingTerminalStartId) ?? null
            : null;

    return {
        /** A new terminal is represented by a lightweight placeholder until ready. */
        pendingTab,
        visibleTabs: pendingTab
            ? args.tabs.filter((tab) => tab.id !== pendingTab.id)
            : args.tabs,
    };
}

const DORMANT_TERMINAL_EVIDENCE = createTerminalEvidence();

const DORMANT_WORKSPACE_TERMINAL_CONTROLLER: WorkspaceTerminalController = {
    available: false,
    started: false,
    starting: false,
    stopping: false,
    busy: false,
    inputEnabled: false,
    interactiveReady: false,
    disconnectedInputGuardActive: false,
    sessionId: null,
    attachedOwnerKey: null,
    displayedOwnerKey: null,
    state: "idle",
    terminalFeed: [],
    terminalEvidence: DORMANT_TERMINAL_EVIDENCE,
    getTerminalEvidenceNow: () => DORMANT_TERMINAL_EVIDENCE,
    syncStatus: "idle",
    recoverState: "none",
    recoverMessage: null,
    restarting: false,
    connectionState: "idle",
    socketReadyState: null,
    lastSocketMessageAt: null,
    open: async () => {},
    stop: async () => {},
    reset: () => {},
    restart: async () => {},
    handleDisconnectedInputAttempt: async () => {},
    sendData: () => {},
    resize: () => {},
    replaceFiles: async () => false,
    snapshotFiles: async () => [],
    syncWorkspaceNow: async () => false,
    beforeSubmitEnter: async () => {},
    afterSubmitEnter: async () => {},
};

type WorkspaceTerminalRuntimeBridgeProps = {
    terminalId: string;
    /**
     * Stable identity for one terminal runtime. Equivalent parent renders must
     * not recreate the controller or republish it to the parent.
     */
    runtimeKey: string;
    controllerConfig: WorkspaceTerminalConfig & { enabled: boolean };
    onControllerChange: (
        terminalId: string,
        controller: WorkspaceTerminalController | null,
    ) => void;
};

export function workspaceTerminalRuntimeBridgePropsEqual(
    previous: WorkspaceTerminalRuntimeBridgeProps,
    next: WorkspaceTerminalRuntimeBridgeProps,
) {
    return (
        previous.terminalId === next.terminalId &&
        previous.runtimeKey === next.runtimeKey &&
        previous.onControllerChange === next.onControllerChange &&
        previous.controllerConfig.getWorkspaceFiles ===
            next.controllerConfig.getWorkspaceFiles &&
        previous.controllerConfig.onTerminalSnapshotFiles ===
            next.controllerConfig.onTerminalSnapshotFiles &&
        previous.controllerConfig.fileSyncMode === next.controllerConfig.fileSyncMode &&
        previous.controllerConfig.onV6ExplorerExecutorReady === next.controllerConfig.onV6ExplorerExecutorReady
    );
}

/**
 * One bridge owns one terminal controller for its full tab lifetime.
 *
 * Keeping every controller mounted gives each terminal an independent
 * WebSocket, PTY state, transcript, input queue, cwd, and recovery lifecycle.
 * Selecting another tab becomes a pure display switch instead of disconnecting
 * one shell and mutating a single shared controller into another shell.
 */
const WorkspaceTerminalRuntimeBridge = React.memo(
    function WorkspaceTerminalRuntimeBridge({
        terminalId,
        runtimeKey,
        controllerConfig,
        onControllerChange,
    }: WorkspaceTerminalRuntimeBridgeProps) {
        const getWorkspaceFilesRef = useRef(controllerConfig.getWorkspaceFiles);
        const onTerminalSnapshotFilesRef = useRef(
            controllerConfig.onTerminalSnapshotFiles,
        );
        getWorkspaceFilesRef.current = controllerConfig.getWorkspaceFiles;
        onTerminalSnapshotFilesRef.current =
            controllerConfig.onTerminalSnapshotFiles;

        const stableControllerConfig = useMemo(
            () => ({
                ...controllerConfig,
                getWorkspaceFiles: controllerConfig.getWorkspaceFiles
                    ? () => getWorkspaceFilesRef.current?.() ?? []
                    : undefined,
                onTerminalSnapshotFiles: controllerConfig.onTerminalSnapshotFiles
                    ? (
                          files: WorkspaceSyncEntry[],
                          meta: {
                              dirtyUiPaths: Set<string>;
                              baselinePaths?: Set<string>;
                          },
                      ) =>
                          onTerminalSnapshotFilesRef.current?.(files, meta)
                    : undefined,
            }),
            // runtimeKey captures every lifecycle-setting field. Workspace
            // callbacks stay current through refs without recreating the hook.
            [runtimeKey, controllerConfig.fileSyncMode],
        );
        const controller = useWorkspaceTerminalController(stableControllerConfig);

        // Publish after commit instead of synchronously from a layout effect.
        // Parent revision updates must never recursively recreate this bridge.
        useEffect(() => {
            onControllerChange(terminalId, controller);
        }, [controller, onControllerChange, terminalId]);

        useEffect(() => {
            return () => {
                onControllerChange(terminalId, null);
            };
        }, [onControllerChange, terminalId]);

        return null;
    },
    workspaceTerminalRuntimeBridgePropsEqual,
);

export function shouldAttachWorkspaceTerminalTab(args: {
    ownerKey: string | null;
    controller: WorkspaceTerminalController | null | undefined;
}) {
    if (!args.ownerKey || !args.controller?.available) return true;

    return !isWorkspaceTerminalOwnerReady({
        activeOwnerKey: args.ownerKey,
        attachedOwnerKey: args.controller.attachedOwnerKey,
        sessionId: args.controller.sessionId,
        interactiveReady: args.controller.interactiveReady,
        starting: args.controller.starting,
        stopping: args.controller.stopping,
        restarting: args.controller.restarting,
    });
}

export const resolveSqlMobilePaneDefault =
    resolveWorkspaceInitialPane;

export function resolveRunnerPaneDefaultTab(args: {
    policy?: ToolRunnerPanePolicy | null;
    language?: WorkspaceLanguage;
    compact: boolean;
    terminalAvailable: boolean;
    terminalOnlyMode: boolean;
}): OutputTab {
    if (args.terminalOnlyMode) return "terminal";

    const authored = args.compact
        ? args.policy?.compactDefaultTab ?? args.policy?.defaultTab
        : args.policy?.defaultTab;

    // Keep an explicit authored Output choice. Bash lessons without an authored
    // tab preference should open the existing interactive PTY by default.
    // This changes presentation only; authorization and session creation remain
    // owned by the existing terminal controller and the server.
    if (authored === "output") return "output";
    if (authored === "terminal") {
        return args.terminalAvailable ? "terminal" : "output";
    }
    return args.language === "bash" && args.terminalAvailable
        ? "terminal"
        : "output";
}

type IdleOutputCollapseArgs = {
    compactLearnerUi: boolean;
    showEditor: boolean;
    showTerminal: boolean;
    terminalOnlyMode: boolean;
    isWeb: boolean;
    language: WorkspaceLanguage;
    outputTab: OutputTab;
    runner: Pick<
        CodeRunnerController,
        "busy" | "runState" | "lastResult" | "transcript" | "stream"
    >;
    workspaceTerminalEnabled: boolean;
    workspaceTerminal: Pick<
        WorkspaceTerminalController,
        "busy" | "starting" | "started" | "sessionId" | "inputEnabled" | "terminalFeed"
    >;
};

type WorkspaceTerminalAutoOpenArgs = {
    outputTab: OutputTab;
    workspaceTerminalEnabled: boolean;
    surfaceActive?: boolean;
    recoverState: string;
    state: string;
    restarting: boolean;
    stopping: boolean;
    sessionId: string | null;
    started: boolean;
    starting: boolean;
    autoOpenAlreadyRequested: boolean;
    activationPending?: boolean;
};

type CodeRunnerWithStdinProps = CodeRunnerProps & {
    /** Trusted host opts into the unified terminal-only surface. No legacy hooks. */
    unifiedLinux?: UnifiedLinuxClientConfig;
    /** Explicit FullIDE pilot output; do not start legacy interactive sessions. */
    unifiedTerminalOutput?: React.ReactNode;
    /** FullIDE owns the top toolbar; undefined retains standalone placement. */
    linuxControlHost?: HTMLDivElement | null;
    unifiedRun?: import("./components/unifiedLinuxClient").UnifiedRunControls;
    stdin?: string;
    initialStdin?: string;
    onChangeStdin?: (value: string) => void;
    onChangeWorkspace?: (workspace: WorkspaceStateV2) => void;
    showStdinEditor?: boolean;
    stdinPlaceholder?: string;
    workspaceTerminal?: WorkspaceTerminalConfig;
    webPreviewEntries?: WorkspaceSyncEntry[];
    remoteWebPreview?: RemoteWebPreviewDescriptor;
    remoteWebPreviewSurface?: React.ReactNode;
    webPreviewCommerceRequest?: import("@zoeskoul/learner-workspace/ide/types").FullIDEProps["webPreviewCommerceRequest"];
    webPreviewSessionKey?: string;

    /**
     * Stable selectors for browser tests.
     * These should not affect runtime behavior.
     */
    testId?: string;
    editorTestId?: string;
    stdinTestId?: string;
    outputTestId?: string;
    mobileEditorTabTestId?: string;
    mobileOutputTabTestId?: string;

    sqlInitialTableSnapshots?: Record<
        string,
        {
            name: string;
            columns: Array<{ name: string; type?: string | null }>;
            rows: unknown[][];
            rowCount: number;
        }
    >;
    sqlPaneOptions?: SqlPaneOptions;
    runnerPaneOptions?: ToolRunnerPanePolicy;
    defaultSurface?: ToolSurface;
};

const RUNNER_SURFACE =
    "overflow-hidden bg-neutral-50/60 dark:bg-black/20";

const RUNNER_SURFACE_FRAMED =
    "border border-neutral-200 dark:border-white/10";

const PANEL_EDITOR = "bg-white/80 dark:bg-black/10";

const MOBILE_TAB_BASE =
    "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium transition-colors";

const MOBILE_TAB_OUTPUT_ACTIVE =
    "border border-sky-300/20 bg-sky-300/10 text-sky-900 dark:border-sky-300/20 dark:bg-sky-300/10 dark:text-sky-100";


// Short guard only. A 60s module-level claim makes exercise navigation show
// a blank "Idle" terminal until the learner clicks/presses something.
const TERMINAL_AUTO_OPEN_COOLDOWN_MS = 2_500;
const TERMINAL_AUTO_OPEN_DELAY_MS = 0;
const TERMINAL_CAPACITY_POLL_MS = 5_000;
const TERMINAL_CAPACITY_INVALIDATION_RETRY_MS = [0, 300, 1_000, 3_000] as const;
const TERMINAL_AUTO_OPEN_VERIFY_DELAY_MS = 700;
const TERMINAL_AUTO_OPEN_MAX_RECOVERY_ATTEMPTS = 2;
/**
 * The Runner allows five terminal starts per actor per minute. Switching between
 * independently resettable Try exercises creates DIFFERENT shell workspaces, so
 * no client code may reattach a shell from a different Try merely to evade this
 * server limit. Keep one spare server slot for explicit learner actions.
 *
 * This is a best-effort same-browser-window safety budget, not authentication
 * or a replacement for Runner rate limiting. Another browser tab/device can
 * still cause a server-side 429; the existing recovery UI handles that case.
 */
const AUTOMATIC_TERMINAL_START_BUDGET = 4;
const AUTOMATIC_TERMINAL_START_WINDOW_MS = 60_000;
const terminalAutomaticStartHistory: number[] = [];

function automaticTerminalStartWait(now = Date.now()): number {
    const cutoff = now - AUTOMATIC_TERMINAL_START_WINDOW_MS;
    for (let i = terminalAutomaticStartHistory.length - 1; i >= 0; i -= 1) {
        if (terminalAutomaticStartHistory[i] <= cutoff) {
            terminalAutomaticStartHistory.splice(i, 1);
        }
    }
    return getAutomaticTerminalStartWaitMs({
        starts: terminalAutomaticStartHistory,
        now,
        limit: AUTOMATIC_TERMINAL_START_BUDGET,
        windowMs: AUTOMATIC_TERMINAL_START_WINDOW_MS,
    });
}

/** Reserve synchronously immediately before starting, never during render. */
function reserveAutomaticTerminalStart(now = Date.now()): number {
    const delay = automaticTerminalStartWait(now);
    if (delay === 0) terminalAutomaticStartHistory.push(now);
    return delay;
}

/**
 * Runner's rate bucket also includes starts from other automatic paths and
 * earlier mounts. After an explicit server rate-limit response, quiet future
 * background terminal acquisitions for a full rolling window. This is UX
 * backpressure only; Runner remains authoritative.
 */
function noteRunnerTerminalStartRateLimit(now = Date.now()) {
    terminalAutomaticStartHistory.splice(
        0,
        terminalAutomaticStartHistory.length,
        ...Array.from({ length: AUTOMATIC_TERMINAL_START_BUDGET }, () => now),
    );
}
const terminalAutoOpenClaims = new Map<string, number>();

function pruneTerminalAutoOpenClaims(now: number) {
    for (const [key, at] of terminalAutoOpenClaims) {
        if (now - at > TERMINAL_AUTO_OPEN_COOLDOWN_MS * 2) {
            terminalAutoOpenClaims.delete(key);
        }
    }
}

function shouldClaimTerminalAutoOpen(key: string) {
    const now = Date.now();
    pruneTerminalAutoOpenClaims(now);

    const previous = terminalAutoOpenClaims.get(key) ?? 0;
    if (now - previous < TERMINAL_AUTO_OPEN_COOLDOWN_MS) {
        return false;
    }

    terminalAutoOpenClaims.set(key, now);
    return true;
}

function releaseTerminalAutoOpenClaim(key: string) {
    terminalAutoOpenClaims.delete(key);
}

function hasMeaningfulRunnerOutput(
    controller: Pick<
        CodeRunnerController,
        "busy" | "runState" | "lastResult" | "transcript" | "stream"
    >,
) {
    if (controller.busy || controller.runState !== "idle" || controller.lastResult) {
        return true;
    }

    if (controller.transcript) {
        if (controller.transcript.awaitingInput || controller.transcript.terminal.length > 0) {
            return true;
        }
    }

    if (controller.stream) {
        if (controller.stream.inputEnabled || controller.stream.terminalFeed.length > 0) {
            return true;
        }
    }

    return false;
}

function hasMeaningfulWorkspaceTerminalOutput(
    controller: Pick<
        WorkspaceTerminalController,
        "busy" | "starting" | "started" | "sessionId" | "inputEnabled" | "terminalFeed"
    >,
) {
    return (
        controller.busy ||
        controller.starting ||
        controller.started ||
        Boolean(controller.sessionId) ||
        controller.inputEnabled ||
        controller.terminalFeed.length > 0
    );
}

export function shouldCollapseIdleOutputPanel(args: IdleOutputCollapseArgs) {
    if (!args.compactLearnerUi) return false;
    if (!args.showEditor || !args.showTerminal || args.terminalOnlyMode) return false;
    if (args.isWeb || args.language === "sql") return false;
    if (args.outputTab !== "output") return false;
    if (hasMeaningfulRunnerOutput(args.runner)) return false;

    if (
        args.workspaceTerminalEnabled &&
        hasMeaningfulWorkspaceTerminalOutput(args.workspaceTerminal)
    ) {
        return false;
    }

    return true;
}

export function shouldOpenEditorForWorkspaceFileSelection(args: {
    previousFileId: string | null;
    nextFileId: string | null;
    previousSelectionVersion?: number | null;
    nextSelectionVersion?: number | null;
    isNarrowScreen: boolean;
    showEditor: boolean;
    showTerminal: boolean;
}) {
    const fileChanged = Boolean(
        args.previousFileId &&
        args.nextFileId &&
        args.previousFileId !== args.nextFileId,
    );
    const explicitSelectionChanged = Boolean(
        args.nextFileId &&
        args.previousSelectionVersion != null &&
        args.nextSelectionVersion != null &&
        args.previousSelectionVersion !== args.nextSelectionVersion,
    );

    return Boolean(
        (fileChanged || explicitSelectionChanged) &&
        args.isNarrowScreen &&
        args.showEditor &&
        args.showTerminal,
    );
}

export function resolveMobileKeyboardViewport(args: {
    visualViewportHeight: number;
    visualViewportOffsetTop: number;
    layoutViewportHeight: number;
    baselineViewportHeight: number;
    rootTop: number;
    editorHasTextFocus: boolean;
    keyboardThreshold?: number;
    bottomPadding?: number;
}) {
    const keyboardThreshold = Math.max(48, args.keyboardThreshold ?? 96);
    const bottomPadding = Math.max(0, args.bottomPadding ?? 8);
    const baselineHeight = Math.max(
        args.visualViewportHeight,
        args.baselineViewportHeight,
    );
    const visualShrink = Math.max(0, baselineHeight - args.visualViewportHeight);
    const layoutShrink = Math.max(
        0,
        args.layoutViewportHeight -
            args.visualViewportHeight -
            args.visualViewportOffsetTop,
    );
    const keyboardOpen = Boolean(
        args.editorHasTextFocus &&
            Math.max(visualShrink, layoutShrink) >= keyboardThreshold,
    );
    const viewportTop = Math.max(0, args.visualViewportOffsetTop);
    const viewportBottom = viewportTop + Math.max(0, args.visualViewportHeight);
    const availableHeight = Math.max(
        0,
        Math.floor(viewportBottom - Math.max(args.rootTop, viewportTop) - bottomPadding),
    );

    return {
        keyboardOpen,
        availableHeight,
        visualShrink,
        layoutShrink,
    };
}

export function shouldAutoOpenWorkspaceTerminal(args: WorkspaceTerminalAutoOpenArgs) {
    if (
        args.outputTab !== "terminal" ||
        !args.workspaceTerminalEnabled ||
        args.surfaceActive === false
    ) {
        return false;
    }

    /**
     * One automatic attempt per terminal scope.
     *
     * If that attempt fails, stop and wait for an explicit learner restart.
     * This prevents a single visible terminal from repeatedly hammering the
     * session-start endpoint and tripping the runner rate limits.
     */
    if (args.autoOpenAlreadyRequested || args.activationPending) {
        return false;
    }

    if (args.recoverState === "blocked_too_many_sessions") {
        return false;
    }

    if (args.state === "failed") {
        return false;
    }

    if (args.restarting || args.stopping) {
        return false;
    }

    if (args.sessionId || args.started || args.starting) {
        return false;
    }

    return true;
}

export async function restartWorkspaceTerminalSession(args: {
    resetAutoOpen: () => void;
    workspaceTerm: {
        stop: () => Promise<void>;
        open: (options?: { userInitiated?: boolean }) => Promise<void>;
        restart?: () => Promise<void>;
    };
}) {
    args.resetAutoOpen();

    if (typeof args.workspaceTerm.restart === "function") {
        await args.workspaceTerm.restart();
        return;
    }

    await args.workspaceTerm.stop();
    await args.workspaceTerm.open({ userInitiated: true });
}

function CodeRunnerContent(props: CodeRunnerWithStdinProps) {
    const t = useTranslations("ide.codeRunner");
    const layoutT = useTranslations("ide.editorLayout");
    const {
        frame = "card" as CodeRunnerFrame,
        className,
        title = t("defaultTitle"),
        height = 320,
        hintMarkdown,

        preserveCodeOnLanguageSwitch = true,

        showHeaderBar = true,
        showEditor = true,
        showTerminal = true,
        showHint = true,

        fixedLanguage,
        allowedLanguages,
        showLanguagePicker = true,

        fixedSqlDialect,
        allowedSqlDialects,
        showSqlDialectPicker = true,

        allowReset = true,
        allowRun = true,
        readOnly = false,
        disabled = false,

        resetTerminalOnRun = true,

        showEditorThemeToggle = true,
        showTerminalDockToggle = true,
        showOpenTerminalButton = true,
        showRestartTerminalButton = true,
        fixedTerminalDock,
        initialTerminalDock,
        sqlSchemaSql,
        sqlSeedSql,
        sqlSetupSql,
        sqlDatasetId,
        sqlResultShape,
        onRun,
        editorModelKey,
        editorOverlay,
        editorToolbar,
        toolScopeKey,
        exerciseStateKey,
        workspace,
        workspaceReplacementRevision,
        onWorkspaceReplacementApplied,
        draftStorageMode = "local",
        activeBinaryFile,
        splitEditor,
        onCloseSplitEditor,
        onBeforeRun,
        isAuthenticated,
        editorLanguage,

        stdin: controlledStdin,
        initialStdin,
        onChangeStdin,
        showStdinEditor = false,
        webPreviewEntries = [],
        remoteWebPreview,
        remoteWebPreviewSurface,
        webPreviewCommerceRequest,
        webPreviewSessionKey,
        sqlInitialTableSnapshots,
        sqlPaneOptions,
        runnerPaneOptions,
        defaultSurface,
        stdinPlaceholder = t("stdinPlaceholder"),
        workspaceTerminal,
        onTerminalEvidenceChange,
        onTerminalSyncReady,

        testId,
        editorTestId,
        stdinTestId,
        outputTestId,
        mobileEditorTabTestId,
        mobileOutputTabTestId,
    } = props as any;

    const browserPersistenceEnabled = draftStorageMode === "local";
    const controlled = isControlled(props as any);
    const runtime = resolveRuntime((props as any).runtime);

    const resolvedTheme = useResolvedAppTheme();
    const [editorTheme, setEditorTheme] = useState<"vs" | "vs-dark">("vs-dark");
    const runnerRootRef = useRef<HTMLDivElement | null>(null);
    const [terminalSurfaceActive, setTerminalSurfaceActive] = useState(false);
    const editorSplitHostRef = useRef<HTMLDivElement | null>(null);
    const editorSplitDragCleanupRef = useRef<(() => void) | null>(null);
    const [isNarrowScreen, setIsNarrowScreen] = useState(false);
    const initialMobilePaneLanguage: WorkspaceLanguage =
        fixedLanguage ??
        (controlled ? (props as any).language : (props as any).initialLanguage) ??
        allowedLanguages?.[0] ??
        "python";
    const [mobilePane, setMobilePane] = useState<MobilePane>(() =>
        resolveSqlMobilePaneDefault({
            language: initialMobilePaneLanguage,
            defaultSurface,
            sqlPaneOptions,
            runnerPaneOptions,
        }),
    );
    const [outputPanelCollapsed, setOutputPanelCollapsed] = useState(false);
    const [unifiedMaximized,setUnifiedMaximized]=useState(false);
    const [editorSplitRatio, setEditorSplitRatio] = useState(
        EDITOR_SPLIT_DEFAULT_RATIO,
    );
    const appliedSqlMobilePaneDefaultKeyRef = useRef<string | null>(null);
    const appliedRunnerPaneDefaultKeyRef = useRef<string | null>(null);
    const previousWorkspaceFileIdRef = useRef<string | null>(
        typeof props.activeWorkspaceFileId === "string"
            ? props.activeWorkspaceFileId
            : null,
    );
    const previousWorkspaceFileSelectionVersionRef = useRef<number | null>(
        typeof props.workspaceFileSelectionVersion === "number"
            ? props.workspaceFileSelectionVersion
            : null,
    );

    useEffect(() => {
        if (!showEditorThemeToggle) {
            setEditorTheme(resolvedTheme === "dark" ? "vs-dark" : "vs");
        }
    }, [resolvedTheme, showEditorThemeToggle]);

    useEffect(() => {
        setEditorSplitRatio(EDITOR_SPLIT_DEFAULT_RATIO);
    }, [splitEditor?.fileId, splitEditor?.placement]);

    useEffect(() => {
        return () => {
            editorSplitDragCleanupRef.current?.();
        };
    }, []);

    useEffect(() => {
        const node = runnerRootRef.current;
        if (!node || typeof window === "undefined") return;

        const updateFromWidth = (width: number) => {
            setIsNarrowScreen(width <= (props.unifiedTerminalOutput && window.innerWidth >= 768 ? 480 : 767));
        };

        updateFromWidth(node.getBoundingClientRect().width);

        if (typeof ResizeObserver !== "undefined") {
            const observer = new ResizeObserver((entries) => {
                const width = entries[0]?.contentRect.width;
                if (typeof width === "number") updateFromWidth(width);
            });

            observer.observe(node);
            return () => observer.disconnect();
        }

        const update = () => updateFromWidth(node.getBoundingClientRect().width);
        window.addEventListener("resize", update);
        return () => window.removeEventListener("resize", update);
    }, [Boolean(props.unifiedTerminalOutput)]);

    const allowedLangs = useMemo(() => {
        const base = allowedLanguages?.length ? allowedLanguages : DEFAULT_LANGS;
        if (fixedLanguage) return [fixedLanguage];
        return base;
    }, [allowedLanguages, fixedLanguage]);

    const allowedDialects = useMemo(() => {
        const base = allowedSqlDialects?.length ? allowedSqlDialects : DEFAULT_SQL_DIALECTS;
        if (fixedSqlDialect) return [fixedSqlDialect];
        return base;
    }, [allowedSqlDialects, fixedSqlDialect]);

    const initialLang: WorkspaceLanguage =
        fixedLanguage ??
        (controlled ? (props as any).language : (props as any).initialLanguage) ??
        allowedLangs[0] ??
        "python";

    const [uLang, setULang] = useState<WorkspaceLanguage>(initialLang);

    const [uCode, setUCode] = useState<string>(
        typeof (props as any).initialCode === "string"
            ? (props as any).initialCode
            : DEFAULT_CODE[initialLang],
    );

    const initialSqlDialect: SqlDialect =
        fixedSqlDialect ??
        (controlled ? (props as any).sqlDialect : (props as any).initialSqlDialect) ??
        allowedDialects[0] ??
        DEFAULT_SQL_DIALECT;

    const [uSqlDialect, setUSqlDialect] = useState<SqlDialect>(initialSqlDialect);

    const [uStdin, setUStdin] = useState<string>(
        typeof initialStdin === "string" ? initialStdin : "",
    );

    const lang: WorkspaceLanguage = fixedLanguage
        ? fixedLanguage
        : controlled
            ? (props as any).language
            : uLang;

    const isWeb = lang === "web";
    const code: string = controlled ? ((props as any).code ?? "") : uCode;

    const sqlDialect: SqlDialect = fixedSqlDialect
        ? fixedSqlDialect
        : controlled
            ? ((props as any).sqlDialect ?? uSqlDialect)
            : uSqlDialect;

    const stdinControlled = typeof controlledStdin === "string";
    const stdin: string = stdinControlled ? String(controlledStdin ?? "") : uStdin;
    const workspaceTerminalEnabled =
        !props.unifiedTerminalOutput && Boolean(workspaceTerminal?.enabled) &&
        isAuthenticated === true &&
        lang !== "sql" &&
        !isWeb;

    // The Tools Code pane may remain mounted beneath an inactive Board/Notes
    // tab. Do not allocate a new PTY just because an invisible Bash runner was
    // mounted; resume the existing bounded auto-start when Code is revealed.
    useEffect(() => {
        const root = runnerRootRef.current;
        if (!root || !workspaceTerminalEnabled || !showTerminal) {
            setTerminalSurfaceActive(false);
            return;
        }

        const refreshVisibility = () => {
            const visible =
                document.visibilityState === "visible" &&
                root.isConnected &&
                root.getClientRects().length > 0 &&
                !root.closest('[aria-hidden="true"]');
            setTerminalSurfaceActive((previous) =>
                previous === visible ? previous : visible,
            );
        };

        const observer = new MutationObserver(refreshVisibility);
        for (let node: HTMLElement | null = root; node; node = node.parentElement) {
            observer.observe(node, {
                attributes: true,
                attributeFilter: ["aria-hidden", "hidden", "style", "class"],
            });
        }
        document.addEventListener("visibilitychange", refreshVisibility);
        refreshVisibility();
        return () => {
            observer.disconnect();
            document.removeEventListener("visibilitychange", refreshVisibility);
        };
    }, [workspaceTerminalEnabled, showTerminal]);

    const [terminalWindowId, setTerminalWindowId] = useState<string | null>(null);
    const ownershipEnabled = getLearnerWorkspaceStaticConfig().nodeEnv === "development" &&
        process.env.NEXT_PUBLIC_ZOESKOUL_LEARNING_IDE_OWNERSHIP === "true";
    const [ownershipResult, setOwnershipResult] = useState<IdeOwnershipResult | null>(null);
    const [ownershipRetry, setOwnershipRetry] = useState(0);
    const ownershipReady = !ownershipEnabled || ownershipResult === "current";

    useEffect(() => {
        if (!ownershipEnabled || !terminalWindowId || !workspaceTerminalEnabled ||
            !terminalSurfaceActive || disabled || readOnly || ownershipResult !== null) return;
        let disposed = false;
        const gate = getIdeOwnershipGate(terminalWindowId);
        void gate.claim(ownershipRetry > 0).then(result => {
            if (!disposed) setOwnershipResult(result);
        });
        return () => { disposed = true; };
    }, [ownershipEnabled, terminalWindowId, workspaceTerminalEnabled, terminalSurfaceActive, disabled, readOnly, ownershipRetry, ownershipResult]);

    useEffect(() => {
        if (!ownershipEnabled || !terminalWindowId || ownershipResult !== "current") return;
        let disposed = false;
        let checking = false;
        const gate = getIdeOwnershipGate(terminalWindowId);
        const check = async () => {
            if (checking || disposed) return;
            checking = true;
            try {
                const result = await gate.check();
                if (!disposed && result === "superseded") setOwnershipResult(result);
            } finally { checking = false; }
        };
        const timer = window.setInterval(() => { void check(); }, 5_000);
        window.addEventListener("focus", check);
        void check();
        return () => { disposed = true; window.clearInterval(timer); window.removeEventListener("focus", check); };
    }, [ownershipEnabled, terminalWindowId, ownershipResult]);

    const [terminalTabs, setTerminalTabs] = useState<WorkspaceTerminalTab[]>([
        { id: "primary", label: "Terminal 1" },
    ]);
    const [activeTerminalId, setActiveTerminalId] = useState("primary");
    const [terminalCapacity, setTerminalCapacity] = useState<TerminalCapacity>({
        activeCount: 0,
        maxActiveSessions: 0,
        hostActiveOwnerKeys: [],
    });
    const [terminalCapacityKnown, setTerminalCapacityKnown] = useState(false);
    const [pendingTerminalStartId, setPendingTerminalStartId] = useState<string | null>(
        null,
    );
    const [pendingTerminalStartMode, setPendingTerminalStartMode] =
        useState<PendingTerminalStartMode | null>(null);
    const [terminalTabMessage, setTerminalTabMessage] = useState<string | null>(null);
    const [terminalAutoOpenRetryTick, setTerminalAutoOpenRetryTick] = useState(0);
    const [automaticTerminalDeferredUntil, setAutomaticTerminalDeferredUntil] = useState<number | null>(null);
    const [hydratedTerminalHostKey, setHydratedTerminalHostKey] = useState<string | null>(null);
    const terminalTabStrip = useMemo(
        () =>
            resolveWorkspaceTerminalTabStrip({
                tabs: terminalTabs,
                pendingTerminalStartId,
                pendingTerminalStartMode,
            }),
        [terminalTabs, pendingTerminalStartId, pendingTerminalStartMode],
    );
    const terminalTabAddInFlightRef = useRef(false);
    const terminalHostMountedRef = useRef(true);
    const terminalCapacityRequestRef = useRef<Promise<TerminalCapacity | null> | null>(
        null,
    );
    const terminalCapacityRefreshTimersRef = useRef<number[]>([]);
    const currentTerminalHostKeyRef = useRef<string | null>(null);
    const previousActiveTerminalIdRef = useRef("primary");
    const previousTerminalWorkspaceIdentityRef = useRef<{
        hostKey: string;
        workspaceKey: string;
    } | null>(null);
    const terminalControllersRef = useRef(
        new Map<string, WorkspaceTerminalController>(),
    );
    const [terminalControllerRevision, setTerminalControllerRevision] = useState(0);
    const registerTerminalController = useCallback(
        (
            terminalId: string,
            controller: WorkspaceTerminalController | null,
        ) => {
            const current = terminalControllersRef.current.get(terminalId) ?? null;

            if (controller) {
                if (current === controller) return;
                terminalControllersRef.current.set(terminalId, controller);
            } else {
                if (!current) return;
                terminalControllersRef.current.delete(terminalId);
            }

            setTerminalControllerRevision((revision) => revision + 1);
        },
        [],
    );

    useEffect(() => {
        terminalHostMountedRef.current = true;

        return () => {
            terminalHostMountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        setTerminalWindowId(getOrCreateTerminalWindowId());
    }, []);

    const terminalExperienceKey = useMemo(
        () =>
            String(
                workspaceTerminal?.terminalHostKey ??
                    workspaceTerminal?.historyScopeKey ??
                    workspaceTerminal?.projectId ??
                    `standalone:${lang}:${workspaceTerminal?.cwd ?? "/workspace"}`,
            ),
        [
            lang,
            workspaceTerminal?.cwd,
            workspaceTerminal?.historyScopeKey,
            workspaceTerminal?.projectId,
            workspaceTerminal?.terminalHostKey,
        ],
    );
    const terminalWorkspaceIdentityKey = String(
        workspaceTerminal?.workspaceKey ??
            exerciseStateKey ??
            workspaceTerminal?.projectId ??
            `${lang}:${workspaceTerminal?.cwd ?? "/workspace"}`,
    );

    const resolvedTerminalHostKey = useMemo(() => {
        if (!terminalWindowId || !workspaceTerminalEnabled) return null;

        return buildWorkspaceTerminalHostKey({
            windowId: terminalWindowId,
            experienceKey: terminalExperienceKey,
        });
    }, [terminalExperienceKey, terminalWindowId, workspaceTerminalEnabled]);
    currentTerminalHostKeyRef.current = resolvedTerminalHostKey;

    const activeTerminalOwnerKey = useMemo(
        () =>
            resolvedTerminalHostKey
                ? buildWorkspaceTerminalOwnerKey({
                      hostKey: resolvedTerminalHostKey,
                      terminalId: activeTerminalId,
                  })
                : null,
        [activeTerminalId, resolvedTerminalHostKey],
    );

    useEffect(() => {
        if (!resolvedTerminalHostKey || !terminalWindowId || !ownershipReady) return;

        let disposed = false;
        let activated = false;
        let backgroundHydrationTimer: number | null = null;
        let heartbeatTimer: number | null = null;

        setHydratedTerminalHostKey(null);
        setPendingTerminalStartId(null);
        setPendingTerminalStartMode(null);
        setTerminalTabMessage(null);
        setTerminalCapacityKnown(false);
        setTerminalCapacity({
            activeCount: 0,
            maxActiveSessions: 0,
            hostActiveOwnerKeys: [],
        });

        const handlePageHide = () => {
            cancelTerminalHostNow(resolvedTerminalHostKey);
        };
        const heartbeat = () => {
            void heartbeatTerminalHost(resolvedTerminalHostKey);
        };

        /**
         * A route transition may unmount the previous topic and mount this one
         * before the old host's cleanup grace timer fires. Gate controller
         * hydration on an explicit host handoff so the old PTYs are released
         * before this topic can auto-open Terminal 1. Same-host remounts skip the
         * cancellation and preserve their existing shells.
         */
        void handoffWorkspaceTerminalHost({
            slotKey: terminalWindowId,
            hostKey: resolvedTerminalHostKey,
        })
            .then((canActivate) => {
                if (disposed || !canActivate) return;

                activated = true;
                const restored = browserPersistenceEnabled
                    ? loadWorkspaceTerminalTabs(resolvedTerminalHostKey)
                    : {
                          tabs: [{ id: "primary", label: "Terminal 1" }],
                          activeId: "primary",
                      };
                const hydration = resolveWorkspaceTerminalHydration(restored);

                /**
                 * Once the handoff is complete, restore local tabs immediately.
                 * Runner capacity and stale-tab reconciliation remain background
                 * work, but no new controller can race the previous topic anymore.
                 */
                setTerminalTabs(hydration.tabs);
                setActiveTerminalId(hydration.activeId);
                setHydratedTerminalHostKey(resolvedTerminalHostKey);

                /**
                 * Hydrating a terminal host must also activate its visible tab.
                 * Relying on the independent auto-open effect leaves a newly
                 * navigated topic in a blank Idle state when the previous
                 * terminal scope still owns an anti-hammer claim or when review
                 * hydration remounts the controller during the first attempt.
                 */
                setPendingTerminalStartMode(hydration.pendingStartMode);
                setPendingTerminalStartId(hydration.pendingStartId);

                backgroundHydrationTimer = window.setTimeout(() => {
                    void heartbeatTerminalHost(resolvedTerminalHostKey).catch(() => {});
                    void readTerminalCapacity(resolvedTerminalHostKey)
                        .then((capacity) => {
                            if (disposed) return;

                            setTerminalCapacity(capacity);
                            setTerminalCapacityKnown(true);
                            setTerminalTabMessage(null);
                            const reconciled = reconcileWorkspaceTerminalTabs({
                                hostKey: resolvedTerminalHostKey,
                                tabs: hydration.tabs,
                                activeId: hydration.activeId,
                                liveOwnerKeys: capacity.hostActiveOwnerKeys,
                            });
                            setTerminalTabs(reconciled.tabs);
                            setActiveTerminalId(reconciled.activeId);
                        })
                        .catch(() => {
                            if (disposed) return;
                            setTerminalCapacityKnown(false);
                            setTerminalTabMessage(
                                "New terminals are temporarily unavailable.",
                            );
                        });
                }, 250);

                heartbeatTimer = window.setInterval(heartbeat, 25_000);
                window.addEventListener("pagehide", handlePageHide);
            })
            .catch(() => {
                if (disposed) return;

                setTerminalCapacityKnown(false);
                setTerminalTabMessage(
                    "Could not release the previous topic terminals. Try again.",
                );
            });

        return () => {
            disposed = true;
            if (backgroundHydrationTimer != null) {
                window.clearTimeout(backgroundHydrationTimer);
            }
            if (heartbeatTimer != null) {
                window.clearInterval(heartbeatTimer);
            }
            window.removeEventListener("pagehide", handlePageHide);
            if (activated) {
                scheduleTerminalHostCleanup(resolvedTerminalHostKey);
            }
        };
    }, [browserPersistenceEnabled, resolvedTerminalHostKey, terminalWindowId, ownershipReady]);

    useEffect(() => {
        if (!resolvedTerminalHostKey) return;

        const current = {
            hostKey: resolvedTerminalHostKey,
            workspaceKey: terminalWorkspaceIdentityKey,
        };
        const previous = previousTerminalWorkspaceIdentityRef.current;
        previousTerminalWorkspaceIdentityRef.current = current;

        if (!previous) return;
        if (previous.hostKey !== current.hostKey) return;
        if (previous.workspaceKey === current.workspaceKey) return;

        let disposed = false;
        setHydratedTerminalHostKey(null);
        setPendingTerminalStartId(null);
        setPendingTerminalStartMode(null);
        setTerminalTabMessage(null);

        void cancelWorkspaceTerminalHost(resolvedTerminalHostKey)
            .catch(() => null)
            .then(() => {
                if (disposed) return;

                setTerminalTabs([{ id: "primary", label: "Terminal 1" }]);
                setActiveTerminalId("primary");
                setTerminalCapacity((current) => ({
                    ...current,
                    hostActiveOwnerKeys: [],
                }));
                setHydratedTerminalHostKey(resolvedTerminalHostKey);
                setPendingTerminalStartMode("create");
                setPendingTerminalStartId("primary");
            });

        return () => {
            disposed = true;
        };
    }, [resolvedTerminalHostKey, terminalWorkspaceIdentityKey]);

    useEffect(() => {
        if (!browserPersistenceEnabled) return;
        if (
            !resolvedTerminalHostKey ||
            hydratedTerminalHostKey !== resolvedTerminalHostKey
        ) {
            return;
        }
        const persistedActiveId = terminalTabStrip.visibleTabs.some(
            (tab) => tab.id === activeTerminalId,
        )
            ? activeTerminalId
            : terminalTabStrip.visibleTabs[0]?.id ?? "primary";

        saveWorkspaceTerminalTabs(
            resolvedTerminalHostKey,
            terminalTabStrip.visibleTabs,
            persistedActiveId,
        );
    }, [
        activeTerminalId,
        browserPersistenceEnabled,
        hydratedTerminalHostKey,
        resolvedTerminalHostKey,
        terminalTabStrip.visibleTabs,
    ]);

    const refreshTerminalCapacity = useCallback(() => {
        if (!workspaceTerminalEnabled || !resolvedTerminalHostKey) {
            return Promise.resolve<TerminalCapacity | null>(null);
        }

        if (terminalCapacityRequestRef.current) {
            return terminalCapacityRequestRef.current;
        }

        const requestHostKey = resolvedTerminalHostKey;
        const request: Promise<TerminalCapacity | null> =
            readTerminalCapacity(requestHostKey)
            .then((next) => {
                if (currentTerminalHostKeyRef.current !== requestHostKey) {
                    return null;
                }

                setTerminalCapacity(next);
                setTerminalCapacityKnown(true);
                return next;
            })
            .catch(() => null)
            .finally(() => {
                if (terminalCapacityRequestRef.current === request) {
                    terminalCapacityRequestRef.current = null;
                }
            });

        terminalCapacityRequestRef.current = request;
        return request;
    }, [resolvedTerminalHostKey, workspaceTerminalEnabled]);

    const clearTerminalCapacityRefreshTimers = useCallback(() => {
        for (const timer of terminalCapacityRefreshTimersRef.current) {
            window.clearTimeout(timer);
        }
        terminalCapacityRefreshTimersRef.current = [];
    }, []);

    const scheduleTerminalCapacityRefreshBurst = useCallback(() => {
        clearTerminalCapacityRefreshTimers();
        terminalCapacityRefreshTimersRef.current =
            TERMINAL_CAPACITY_INVALIDATION_RETRY_MS.map((delay) =>
                window.setTimeout(() => {
                    if (document.visibilityState === "hidden") return;
                    void refreshTerminalCapacity();
                }, delay),
            );
    }, [clearTerminalCapacityRefreshTimers, refreshTerminalCapacity]);

    useEffect(() => {
        if (!workspaceTerminalEnabled || !resolvedTerminalHostKey) return;

        const refreshWhenVisible = () => {
            if (document.visibilityState === "hidden") return;
            scheduleTerminalCapacityRefreshBurst();
        };
        const handleVisibilityChange = () => {
            if (document.visibilityState === "visible") {
                refreshWhenVisible();
            }
        };
        const unsubscribe = subscribeTerminalCapacityInvalidations(() => {
            refreshWhenVisible();
        });
        const pollTimer = window.setInterval(() => {
            if (document.visibilityState !== "hidden") {
                void refreshTerminalCapacity();
            }
        }, TERMINAL_CAPACITY_POLL_MS);

        window.addEventListener("focus", refreshWhenVisible);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        void refreshTerminalCapacity();

        return () => {
            unsubscribe();
            window.clearInterval(pollTimer);
            window.removeEventListener("focus", refreshWhenVisible);
            document.removeEventListener(
                "visibilitychange",
                handleVisibilityChange,
            );
            clearTerminalCapacityRefreshTimers();
        };
    }, [
        clearTerminalCapacityRefreshTimers,
        refreshTerminalCapacity,
        resolvedTerminalHostKey,
        scheduleTerminalCapacityRefreshBurst,
        workspaceTerminalEnabled,
    ]);

    const terminalOnlyMode = !showEditor && showTerminal && workspaceTerminalEnabled;
    // Explicitly opt into a different disposable lab; never elevate the
    // persistent standard workspace, nor copy files between privilege modes.
    const [fullPrivileges, setFullPrivileges] = useState(false);
    const [outputTab, setOutputTab] = useState<OutputTab>(() =>
        resolveRunnerPaneDefaultTab({
            policy: runnerPaneOptions,
            language: lang,
            compact: false,
            terminalAvailable: workspaceTerminalEnabled,
            terminalOnlyMode,
        }),
    );

    const sqlMobilePaneDefault = resolveSqlMobilePaneDefault({
        language: lang,
        defaultSurface,
        sqlPaneOptions,
        runnerPaneOptions,
    });
    const sqlMobilePaneDefaultKey = [
        toolScopeKey ?? "",
        exerciseStateKey ?? "",
        editorModelKey ?? "",
        sqlDatasetId ?? "",
        defaultSurface ?? "",
        sqlPaneOptions?.defaultTab ?? "",
        sqlPaneOptions?.compactDefaultTab ?? "",
        runnerPaneOptions?.defaultTab ?? "",
        runnerPaneOptions?.compactDefaultTab ?? "",
    ].join("::");

    useEffect(() => {
        if (
            appliedSqlMobilePaneDefaultKeyRef.current ===
            sqlMobilePaneDefaultKey
        ) {
            return;
        }

        appliedSqlMobilePaneDefaultKeyRef.current = sqlMobilePaneDefaultKey;
        setMobilePane(sqlMobilePaneDefault);
    }, [sqlMobilePaneDefault, sqlMobilePaneDefaultKey]);

    const runnerPaneDefaultTab = resolveRunnerPaneDefaultTab({
        policy: runnerPaneOptions,
        language: lang,
        compact: isNarrowScreen,
        terminalAvailable: workspaceTerminalEnabled,
        terminalOnlyMode,
    });
    // Apply the authored inner-tab default once per lesson/exercise identity.
    // Active-file changes are not a new curriculum scope and must not reset a
    // learner's manual Output/Terminal choice.
    const runnerPaneDefaultKey = [
        toolScopeKey ?? "",
        exerciseStateKey ?? "",
        lang,
        isNarrowScreen ? "compact" : "desktop",
        runnerPaneOptions?.defaultTab ?? "",
        runnerPaneOptions?.compactDefaultTab ?? "",
        workspaceTerminalEnabled ? "terminal-enabled" : "terminal-disabled",
        terminalOnlyMode ? "terminal-only" : "editor-terminal",
    ].join("::");

    useEffect(() => {
        if (appliedRunnerPaneDefaultKeyRef.current === runnerPaneDefaultKey) {
            return;
        }

        appliedRunnerPaneDefaultKeyRef.current = runnerPaneDefaultKey;
        setOutputTab(runnerPaneDefaultTab);
        if (isNarrowScreen && runnerPaneDefaultTab === "terminal") {
            setMobilePane("output");
        }
    }, [
        isNarrowScreen,
        runnerPaneDefaultKey,
        runnerPaneDefaultTab,
    ]);

    const setLang = (l: WorkspaceLanguage) => {
        if (fixedLanguage) return;
        if (!allowedLangs.includes(l)) return;
        controlled ? (props as any).onChangeLanguage(l) : setULang(l);
    };

    const setCode = (c: string) => {
        if (activeBinaryFile) return;

        if (props.workspace && props.onChangeWorkspace) {
            const entryId = resolveEditableWorkspaceFileId(
                props.workspace,
                props.activeWorkspaceFileId,
            );

            if (entryId) {
                const nextNodes = props.workspace.nodes.map((node) => {
                    if (node.id === entryId && node.kind === "file") {
                        return { ...node, content: c, updatedAt: Date.now() };
                    }
                    return node;
                });
                const nextWorkspace = {
                    ...props.workspace,
                    nodes: nextNodes,
                };
                props.onChangeWorkspace(nextWorkspace);
            }
        }

        if (controlled) {
            (props as any).onChangeCode(c);
        } else {
            setUCode(c);
        }
    };

    const setSqlDialect = (d: SqlDialect) => {
        if (fixedSqlDialect) return;
        if (!allowedDialects.includes(d)) return;

        const cb = (props as any).onChangeSqlDialect as ((d: SqlDialect) => void) | undefined;
        if (cb) cb(d);
        else setUSqlDialect(d);
    };

    const setStdin = (value: string) => {
        if (typeof onChangeStdin === "function") onChangeStdin(value);
        if (!stdinControlled) setUStdin(value);

        if (props.workspace && props.onChangeWorkspace) {
            props.onChangeWorkspace({
                ...props.workspace,
                stdin: value,
            });
        }
    };

    const [uDock, setUDock] = useState<TerminalDock>(
        initialTerminalDock ?? "bottom",
    );

    const requestedDock: TerminalDock =
        fixedTerminalDock ?? (props as any).terminalDock ?? uDock;

    const effectiveDock: TerminalDock = isNarrowScreen ? "bottom" : requestedDock;

    const setDock = (d: TerminalDock) => {
        if (fixedTerminalDock) return;
        setOutputPanelCollapsed(false);
        if (isNarrowScreen) {
            setUDock("bottom");
            return;
        }

        const cb = (props as any).onChangeTerminalDock as ((d: TerminalDock) => void) | undefined;
        if (cb) cb(d);
        else setUDock(d);
    };

    const monacoEditorRef = useRef<any>(null);
    const terminalAutoOpenRequestedKeyRef = useRef<string | null>(null);
    const mobileKeyboardBaselineRef = useRef(0);
    const mobileKeyboardMeasureRafRef = useRef<number | null>(null);
    const mobileKeyboardOwnerId = useId();
    const mobileKeyboardOwnerRef = useRef(
        `code-runner-${mobileKeyboardOwnerId.replace(/:/g, "")}`,
    );
    const [mobileKeyboardOpen, setMobileKeyboardOpen] = useState(false);
    const [mobileKeyboardAvailableHeight, setMobileKeyboardAvailableHeight] =
        useState<number | null>(null);

    const readLiveEditorCode = useCallback(() => {
        if (activeBinaryFile) return code;

        const editor = monacoEditorRef.current;

        try {
            const model = editor?.getModel?.();
            const live = model?.getValue?.();

            if (typeof live === "string") {
                return live;
            }
        } catch {}

        return code;
    }, [activeBinaryFile, code]);

    const layoutRafRef = useRef<number | null>(null);

    const requestLayout = useCallback(() => {
        if (layoutRafRef.current != null) return;

        layoutRafRef.current = requestAnimationFrame(() => {
            layoutRafRef.current = null;

            const ed = monacoEditorRef.current;
            if (!ed) return;

            try {
                ed.layout?.();
            } catch {}
        });
    }, []);

    const keepMobileCursorVisible = useCallback(() => {
        requestLayout();

        requestAnimationFrame(() => {
            const ed = monacoEditorRef.current;
            if (!ed || ed.isDisposed?.() === true) return;

            try {
                ed.layout?.();
                const position = ed.getPosition?.();
                if (position) {
                    ed.revealPositionInCenterIfOutsideViewport?.(position);
                }
            } catch {}
        });
    }, [requestLayout]);

    useEffect(() => {
        if (!isNarrowScreen || !showEditor || typeof window === "undefined") {
            setMobileKeyboardOpen(false);
            setMobileKeyboardAvailableHeight(null);
            mobileKeyboardBaselineRef.current = 0;
            return;
        }

        const visualViewport = window.visualViewport;
        if (!visualViewport) return;

        const measure = () => {
            mobileKeyboardMeasureRafRef.current = null;

            const root = runnerRootRef.current;
            if (!root) return;

            const editor = monacoEditorRef.current;
            let editorHasTextFocus = false;

            try {
                editorHasTextFocus = editor?.hasTextFocus?.() === true;
            } catch {}

            const viewportHeight = Math.max(0, visualViewport.height);
            mobileKeyboardBaselineRef.current = Math.max(
                mobileKeyboardBaselineRef.current,
                viewportHeight,
            );

            const next = resolveMobileKeyboardViewport({
                visualViewportHeight: viewportHeight,
                visualViewportOffsetTop: visualViewport.offsetTop,
                layoutViewportHeight: Math.max(
                    window.innerHeight || 0,
                    document.documentElement.clientHeight || 0,
                ),
                baselineViewportHeight: mobileKeyboardBaselineRef.current,
                rootTop: root.getBoundingClientRect().top,
                editorHasTextFocus,
            });

            setMobileKeyboardOpen((previous) =>
                previous === next.keyboardOpen ? previous : next.keyboardOpen,
            );
            setMobileKeyboardAvailableHeight((previous) => {
                const value = next.keyboardOpen ? next.availableHeight : null;
                return previous === value ? previous : value;
            });

            if (next.keyboardOpen) {
                keepMobileCursorVisible();
            }
        };

        const scheduleMeasure = () => {
            if (mobileKeyboardMeasureRafRef.current != null) return;
            mobileKeyboardMeasureRafRef.current = requestAnimationFrame(measure);
        };

        const handleOrientationChange = () => {
            mobileKeyboardBaselineRef.current = Math.max(0, visualViewport.height);
            scheduleMeasure();
        };

        measure();
        visualViewport.addEventListener("resize", scheduleMeasure);
        visualViewport.addEventListener("scroll", scheduleMeasure);
        window.addEventListener("resize", scheduleMeasure);
        window.addEventListener("orientationchange", handleOrientationChange);
        document.addEventListener("focusin", scheduleMeasure);
        document.addEventListener("focusout", scheduleMeasure);

        return () => {
            visualViewport.removeEventListener("resize", scheduleMeasure);
            visualViewport.removeEventListener("scroll", scheduleMeasure);
            window.removeEventListener("resize", scheduleMeasure);
            window.removeEventListener("orientationchange", handleOrientationChange);
            document.removeEventListener("focusin", scheduleMeasure);
            document.removeEventListener("focusout", scheduleMeasure);

            if (mobileKeyboardMeasureRafRef.current != null) {
                cancelAnimationFrame(mobileKeyboardMeasureRafRef.current);
                mobileKeyboardMeasureRafRef.current = null;
            }
        };
    }, [isNarrowScreen, keepMobileCursorVisible, showEditor]);

    useEffect(() => {
        if (!mobileKeyboardOpen || typeof document === "undefined") return;

        const root = document.documentElement;
        const owner = mobileKeyboardOwnerRef.current;
        root.dataset.zoeMobileKeyboard = "open";
        root.dataset.zoeMobileKeyboardOwner = owner;

        return () => {
            if (root.dataset.zoeMobileKeyboardOwner !== owner) return;
            delete root.dataset.zoeMobileKeyboard;
            delete root.dataset.zoeMobileKeyboardOwner;
        };
    }, [mobileKeyboardOpen]);

    useEffect(() => {
        if (
            !mobileKeyboardOpen ||
            !isNarrowScreen ||
            typeof window === "undefined"
        ) {
            return;
        }

        const visualViewport = window.visualViewport;
        if (!visualViewport) return;

        let firstRaf = 0;
        let secondRaf = 0;

        /**
         * The mobile Exercise/Code chrome is hidden once the keyboard state is
         * committed. Measure again after that layout change so the editor gets
         * every newly available pixel instead of keeping the pre-hide height.
         */
        firstRaf = requestAnimationFrame(() => {
            secondRaf = requestAnimationFrame(() => {
                const root = runnerRootRef.current;
                if (!root) return;

                const next = resolveMobileKeyboardViewport({
                    visualViewportHeight: Math.max(0, visualViewport.height),
                    visualViewportOffsetTop: visualViewport.offsetTop,
                    layoutViewportHeight: Math.max(
                        window.innerHeight || 0,
                        document.documentElement.clientHeight || 0,
                    ),
                    baselineViewportHeight: mobileKeyboardBaselineRef.current,
                    rootTop: root.getBoundingClientRect().top,
                    editorHasTextFocus: true,
                });

                setMobileKeyboardAvailableHeight((previous) =>
                    previous === next.availableHeight
                        ? previous
                        : next.availableHeight,
                );
                keepMobileCursorVisible();
            });
        });

        return () => {
            cancelAnimationFrame(firstRaf);
            cancelAnimationFrame(secondRaf);
        };
    }, [isNarrowScreen, keepMobileCursorVisible, mobileKeyboardOpen]);

    useEffect(() => {
        return () => {
            if (layoutRafRef.current != null) {
                cancelAnimationFrame(layoutRafRef.current);
                layoutRafRef.current = null;
            }

            if (mobileKeyboardMeasureRafRef.current != null) {
                cancelAnimationFrame(mobileKeyboardMeasureRafRef.current);
                mobileKeyboardMeasureRafRef.current = null;
            }
        };
    }, []);

    const mainRef = useRef<HTMLDivElement | null>(null);
    const numericHeight = typeof height === "number" ? height : 320;

    const split = useSplitSizing({
        height: numericHeight,
        showEditor,
        showTerminal,
        dock: effectiveDock,
        disabled,
        initialTerminalSize: (props as any).initialTerminalSize ?? 240,
        compactBinaryPreview: Boolean(activeBinaryFile),
        mainRef,
        requestLayout,
    });

    const defaultOnRun = useCallback((args: any) => {
        if (args.language === "sql") {
            return runViaApi(
                {
                    kind: "code",
                    language: args.language,
                    code: args.code,
                    stdin: args.stdin,
                },
                args.signal,
            );
        }

        return runViaApi(
            {
                kind: "code",
                language: args.language,
                code: args.code,
                stdin: args.stdin ?? "",
                captureWorkspace: args.captureWorkspace === true,
                ...(typeof args.entry === "string" && args.files
                    ? {
                        entry: args.entry,
                        files: args.files,
                    }
                    : {}),
            },
            args.signal,
        );
    }, []);

    const runnerLang = (isWeb ? "javascript" : lang) as any;
    const effectiveAllowRun = !props.unifiedTerminalOutput && allowRun && !isWeb && !activeBinaryFile;

    const workspaceFileIdForIdentity =
        workspace && typeof workspace === "object"
            ? String(
                (workspace as any).activeFileId ||
                (workspace as any).entryFileId ||
                "",
            )
            : "";

    const stableFallbackIdentity = [
        "code-runner",
        typeof title === "string" && title.trim() ? title.trim() : "untitled",
        String(lang || "python"),
        workspaceFileIdForIdentity || "no-workspace-file",
    ]
        .join(":")
        .replace(/\s+/g, "-");

    /**
     * Never allow EditorPane to use its random internal model key.
     *
     * If exerciseStateKey is missing, fallback to toolScopeKey, then workspace file id,
     * then a deterministic runner identity. This prevents Monaco from creating a fresh
     * random model after sketch/card navigation.
     */
    const validToolScopeKey =
        typeof toolScopeKey === "string" && toolScopeKey.trim()
            ? toolScopeKey
            : undefined;

    const effectiveExerciseStateKey =
        exerciseStateKey ??
        validToolScopeKey ??
        stableFallbackIdentity;

    const effectiveEditorModelKey =
        editorModelKey ??
        `${effectiveExerciseStateKey}:${workspaceFileIdForIdentity || "entry"}`;

    const term = useCodeRunnerController({
        runtime,
        lang: runnerLang,
        code,
        getLatestCode: readLiveEditorCode,
        stdin,
        sqlDialect,
        sqlSchemaSql,
        sqlSeedSql,
        sqlSetupSql,
        sqlDatasetId,
        sqlResultShape,
        workspace,
        exerciseStateKey: effectiveExerciseStateKey,
        disabled,
        allowRun: effectiveAllowRun,
        resetTerminalOnRun,
        isAuthenticated,
        onRun: props.unifiedTerminalOutput ? async () => { throw new Error("UNIFIED_RUN_REQUIRES_ADAPTER"); } : onRun ?? defaultOnRun,

        getWorkspaceFiles: workspaceTerminal?.getWorkspaceFiles,
        onTerminalSnapshotFiles: workspaceTerminal?.onTerminalSnapshotFiles,
    } as any);

    useEffect(() => {
        if (term.runState !== "idle") {
            setOutputPanelCollapsed(false);
        }
    }, [term.runState]);

    const workspaceTerm = useMemo(
        () =>
            terminalControllersRef.current.get(activeTerminalId) ??
            DORMANT_WORKSPACE_TERMINAL_CONTROLLER,
        [activeTerminalId, terminalControllerRevision],
    );

    const workspaceTermRef = useRef(workspaceTerm);
    workspaceTermRef.current = workspaceTerm;
    const v6ExplorerExecutor = useCallback<WorkspaceExplorerExecutorV6>(async (intent) => {
        const current = workspaceTermRef.current;
        if (!current.sessionId || !current.interactiveReady || !current.executeExplorerIntentV6) {
            throw new Error("The V6 terminal session is not ready for file actions.");
        }
        return current.executeExplorerIntentV6(intent);
    }, []);
    const onV6ExplorerExecutorReady = workspaceTerminal?.onV6ExplorerExecutorReady;
    useEffect(() => {
        if (!onV6ExplorerExecutorReady) return;
        if (workspaceTerminal?.fileSyncMode !== "v6" || !workspaceTerm.sessionId ||
            !workspaceTerm.interactiveReady) {
            onV6ExplorerExecutorReady(null, workspaceTerm.sessionId);
            return;
        }
        // Publish the authoritative session identity along with the stable executor.
        // Readiness can change during file reconciliation without changing sessions.
        onV6ExplorerExecutorReady(v6ExplorerExecutor, workspaceTerm.sessionId);
        return () => onV6ExplorerExecutorReady(null, workspaceTerm.sessionId);
    }, [onV6ExplorerExecutorReady, workspaceTerminal?.fileSyncMode,
        workspaceTerm.sessionId, workspaceTerm.interactiveReady, v6ExplorerExecutor]);

    const pendingWorkspaceTerm = useMemo(
        () =>
            pendingTerminalStartId
                ? terminalControllersRef.current.get(pendingTerminalStartId) ??
                  DORMANT_WORKSPACE_TERMINAL_CONTROLLER
                : DORMANT_WORKSPACE_TERMINAL_CONTROLLER,
        [pendingTerminalStartId, terminalControllerRevision],
    );
    const pendingTerminalOwnerKey = useMemo(
        () =>
            resolvedTerminalHostKey && pendingTerminalStartId
                ? buildWorkspaceTerminalOwnerKey({
                      hostKey: resolvedTerminalHostKey,
                      terminalId: pendingTerminalStartId,
                  })
                : null,
        [pendingTerminalStartId, resolvedTerminalHostKey],
    );

    useEffect(() => {
        onTerminalEvidenceChange?.(workspaceTerm.terminalEvidence);
    }, [onTerminalEvidenceChange, workspaceTerm.terminalEvidence]);

    useEffect(() => {
        if (!workspaceTerm.sessionId) return;
        if (workspaceTerm.attachedOwnerKey !== activeTerminalOwnerKey) return;

        // The runner registry is authoritative, but the session can become visible
        // a few milliseconds after the browser receives its attach response. Retry
        // briefly so the counter and ownership list converge without requiring a reload.
        const delays = workspaceTerm.interactiveReady ? [0, 250, 1_000] : [250];
        const timers = delays.map((delay) =>
            window.setTimeout(() => {
                void refreshTerminalCapacity();
            }, delay),
        );

        return () => {
            for (const timer of timers) window.clearTimeout(timer);
        };
    }, [
        activeTerminalOwnerKey,
        refreshTerminalCapacity,
        workspaceTerm.attachedOwnerKey,
        workspaceTerm.interactiveReady,
        workspaceTerm.sessionId,
    ]);

    const activeTerminalControllerMatches = Boolean(
        activeTerminalOwnerKey &&
            workspaceTerm.attachedOwnerKey === activeTerminalOwnerKey,
    );
    const activeTerminalDisplayMatches = Boolean(
        activeTerminalOwnerKey &&
            workspaceTerm.displayedOwnerKey === activeTerminalOwnerKey,
    );
    const activeWorkspaceTerminalReady = isWorkspaceTerminalOwnerReady({
        activeOwnerKey: activeTerminalOwnerKey,
        attachedOwnerKey: workspaceTerm.attachedOwnerKey,
        sessionId: workspaceTerm.sessionId,
        interactiveReady: workspaceTerm.interactiveReady,
        starting: workspaceTerm.starting,
        stopping: workspaceTerm.stopping,
        restarting: workspaceTerm.restarting,
    });
    const pendingWorkspaceTerminalReady = Boolean(
        pendingTerminalStartId &&
            isWorkspaceTerminalOwnerReady({
                activeOwnerKey: pendingTerminalOwnerKey,
                attachedOwnerKey: pendingWorkspaceTerm.attachedOwnerKey,
                sessionId: pendingWorkspaceTerm.sessionId,
                interactiveReady: pendingWorkspaceTerm.interactiveReady,
                starting: pendingWorkspaceTerm.starting,
                stopping: pendingWorkspaceTerm.stopping,
                restarting: pendingWorkspaceTerm.restarting,
            }),
    );

    useEffect(() => {
        if (!pendingTerminalStartId) return;
        if (!ownershipReady || !workspaceTerminalEnabled || disabled || !pendingWorkspaceTerm.available) {
            return;
        }

        const startingTerminalId = pendingTerminalStartId;
        const startingMode = pendingTerminalStartMode ?? "attach";
        const startingOwnerKey = pendingTerminalOwnerKey;

        /*
         * Hydration and workspace-identity handoffs are automatic launches,
         * even though the original attach path passed `userInitiated: true`.
         * That bypassed the paced auto-open effect entirely. Use the SAME
         * shared reservation for pending activation, including topic changes.
         * Never reuse a different Try's existing workspace as a shortcut.
         */
        const initialWaitMs = automaticTerminalStartWait();
        if (initialWaitMs > 0) {
            setAutomaticTerminalDeferredUntil(Date.now() + initialWaitMs);
            const retryTimer = window.setTimeout(
                () => setTerminalAutoOpenRetryTick((value) => value + 1),
                initialWaitMs + 30,
            );
            return () => window.clearTimeout(retryTimer);
        }

        let retryTimer: number | null = null;
        const timer = window.setTimeout(() => {
            const latestWaitMs = reserveAutomaticTerminalStart();
            if (latestWaitMs > 0) {
                setAutomaticTerminalDeferredUntil(Date.now() + latestWaitMs);
                retryTimer = window.setTimeout(
                    () => setTerminalAutoOpenRetryTick((value) => value + 1),
                    latestWaitMs + 30,
                );
                return;
            }

            setAutomaticTerminalDeferredUntil(null);
            void pendingWorkspaceTerm
                .open({ userInitiated: true, throwOnFailure: true })
                .catch(async (error) => {
                    if (!terminalHostMountedRef.current) return;

                    const rawMessage =
                        error instanceof Error
                            ? error.message
                            : "Could not start the terminal.";
                    if (/too many\s+(?:session\s+starts|terminal\s+starts|start\s+attempts)/i.test(rawMessage)) {
                        noteRunnerTerminalStartRateLimit();
                    }
                    const message =
                        normalizeRecoverableTerminalError(rawMessage).message ??
                        rawMessage;
                    const failure = resolveWorkspaceTerminalActivationFailure({
                        tabs: terminalTabs,
                        startingTerminalId,
                        previousTerminalId: previousActiveTerminalIdRef.current,
                        mode: startingMode,
                    });

                    if (startingMode === "create") {
                        // The previously active terminal never stopped being visible, so
                        // simply remove the failed placeholder instead of reattaching it.
                        setTerminalTabs(failure.tabs);
                        setPendingTerminalStartId(null);
                        setPendingTerminalStartMode(null);
                    } else if (failure.fallbackTerminalId) {
                        previousActiveTerminalIdRef.current = startingTerminalId;
                        setActiveTerminalId(failure.fallbackTerminalId);
                        setPendingTerminalStartMode("attach");
                        setPendingTerminalStartId(failure.fallbackTerminalId);
                    } else {
                        setPendingTerminalStartId(null);
                        setPendingTerminalStartMode(null);
                    }

                    terminalTabAddInFlightRef.current = false;
                    setTerminalTabMessage(message);
                    terminalAutoOpenRequestedKeyRef.current = null;

                    if (startingMode === "create" && startingOwnerKey) {
                        await cancelWorkspaceTerminalOwner(startingOwnerKey);
                    }
                    await refreshTerminalCapacity();
                });
        }, 0);

        return () => {
            window.clearTimeout(timer);
            if (retryTimer !== null) window.clearTimeout(retryTimer);
        };
    }, [
        disabled,
        terminalAutoOpenRetryTick,
        pendingTerminalOwnerKey,
        pendingTerminalStartId,
        pendingTerminalStartMode,
        pendingWorkspaceTerm.available,
        pendingWorkspaceTerm.open,
        ownershipReady,
        refreshTerminalCapacity,
        terminalTabs,
        workspaceTerminalEnabled,
    ]);

    useEffect(() => {
        if (!pendingTerminalStartId || !pendingWorkspaceTerminalReady) return;

        const completedTerminalId = pendingTerminalStartId;
        const completedStartMode = pendingTerminalStartMode;

        if (completedStartMode === "create") {
            // Promote the tab only after its shell is genuinely interactive. Until
            // this point the learner keeps using the previous terminal unchanged.
            previousActiveTerminalIdRef.current = activeTerminalId;
            setActiveTerminalId(completedTerminalId);
            setOutputTab("terminal");
            terminalAutoOpenRequestedKeyRef.current = null;
        }

        setPendingTerminalStartId(null);
        setPendingTerminalStartMode(null);
        terminalTabAddInFlightRef.current = false;
        setTerminalTabMessage(null);

        if (completedStartMode === "create") {
            publishTerminalCapacityInvalidation("session-started");
            scheduleTerminalCapacityRefreshBurst();
        }
    }, [
        activeTerminalId,
        pendingTerminalStartId,
        pendingTerminalStartMode,
        pendingWorkspaceTerminalReady,
        scheduleTerminalCapacityRefreshBurst,
    ]);

    useEffect(() => {
        if (!pendingTerminalStartId) {
            setPendingTerminalStartMode(null);
            terminalTabAddInFlightRef.current = false;
        }
    }, [pendingTerminalStartId]);

    const syncWorkspaceAndTerminalEvidenceNow = useCallback(async () => {
        const ok = await workspaceTerm.syncWorkspaceNow();

        /**
         * The workspace snapshot and the terminal transcript have different
         * clocks. Force the latest synchronous terminal evidence through the
         * Tools -> quiz bridge during submit flush so validation never sees an
         * older command list while the visible terminal is already correct.
         */
        onTerminalEvidenceChange?.(workspaceTerm.getTerminalEvidenceNow());

        return ok;
    }, [
        onTerminalEvidenceChange,
        workspaceTerm,
    ]);

    useEffect(() => {
        if (!onTerminalSyncReady) return;

        if (!workspaceTerminalEnabled) {
            onTerminalSyncReady(null);
            return;
        }

        onTerminalSyncReady(syncWorkspaceAndTerminalEvidenceNow);

        return () => {
            onTerminalSyncReady(null);
        };
    }, [
        onTerminalSyncReady,
        workspaceTerminalEnabled,
        syncWorkspaceAndTerminalEvidenceNow,
    ]);

    useEffect(() => {
        const w = window as typeof window & {
            __pwEnableFullIdeTerminalInputHook?: boolean;
            __pwForceTerminalWorkspaceSync?: (() => Promise<boolean>) | undefined;
        };

        if (getLearnerWorkspaceStaticConfig().nodeEnv === "production" || !workspaceTerminalEnabled) {
            if (w.__pwForceTerminalWorkspaceSync) {
                delete w.__pwForceTerminalWorkspaceSync;
            }
            return;
        }

        w.__pwEnableFullIdeTerminalInputHook = true;
        w.__pwForceTerminalWorkspaceSync = workspaceTerm.syncWorkspaceNow;

        return () => {
            if (w.__pwForceTerminalWorkspaceSync === workspaceTerm.syncWorkspaceNow) {
                delete w.__pwForceTerminalWorkspaceSync;
            }
        };
    }, [workspaceTerminalEnabled, workspaceTerm.syncWorkspaceNow]);


    const terminalAutoOpenKey = buildTerminalAutoOpenKey({
        workspaceKey: [
            workspaceTerminal?.workspaceKey ?? effectiveExerciseStateKey,
            activeTerminalOwnerKey ?? "pending-owner",
        ].join("::"),
        exerciseStateKey: effectiveExerciseStateKey,
        projectId: workspaceTerminal?.projectId,
        cwd: workspaceTerminal?.cwd,
    });

    const terminalAutoOpenRetryCountsRef = useRef<Map<string, number>>(new Map());
    const latestWorkspaceTerminalAutoOpenStateRef = useRef<
        (WorkspaceTerminalAutoOpenArgs & { terminalAutoOpenKey: string }) | null
    >(null);

    const scheduleTerminalAutoOpenRecoveryCheck = useCallback((key: string) => {
        window.setTimeout(() => {
            const latest = latestWorkspaceTerminalAutoOpenStateRef.current;
            if (!latest || latest.terminalAutoOpenKey !== key) {
                return;
            }

            /**
             * React StrictMode, route hydration, or review-runtime reseeding can
             * unmount the first terminal owner while its automatic start is still
             * in flight. The old owner correctly refuses to attach to the session,
             * but the new visible owner may have been blocked by the module-level
             * anti-hammer claim. If the terminal is still visibly idle after the
             * first open promise settles, allow a tiny bounded recovery retry.
             */
            if (
                !shouldAutoOpenWorkspaceTerminal({
                    ...latest,
                    autoOpenAlreadyRequested: false,
                })
            ) {
                return;
            }

            const attempts = terminalAutoOpenRetryCountsRef.current.get(key) ?? 0;
            if (attempts >= TERMINAL_AUTO_OPEN_MAX_RECOVERY_ATTEMPTS) {
                return;
            }

            terminalAutoOpenRetryCountsRef.current.set(key, attempts + 1);
            terminalAutoOpenRequestedKeyRef.current = null;
            setTerminalAutoOpenRetryTick((value) => value + 1);
        }, TERMINAL_AUTO_OPEN_VERIFY_DELAY_MS);
    }, []);

    useEffect(() => {
        requestLayout();
    }, [effectiveDock, split.termW, split.bottomEditorH, split.bottomTermH, split.rightTotalH]);

    useEffect(() => {
        if (!showEditor && showTerminal) {
            setMobilePane("output");
            return;
        }
        if (showEditor && !showTerminal) {
            setMobilePane("editor");
        }
    }, [showEditor, showTerminal]);

    useEffect(() => {
        if (!workspaceTerminalEnabled && outputTab === "terminal") {
            setOutputTab("output");
        }
    }, [workspaceTerminalEnabled, outputTab]);

    useEffect(() => {
        if (terminalOnlyMode && outputTab !== "terminal") {
            setOutputTab("terminal");
        }
    }, [terminalOnlyMode, outputTab]);

    useEffect(() => {
        latestWorkspaceTerminalAutoOpenStateRef.current = {
            terminalAutoOpenKey,
            outputTab,
            workspaceTerminalEnabled,
            surfaceActive: terminalSurfaceActive,
            recoverState: workspaceTerm.recoverState,
            state: workspaceTerm.state,
            restarting: workspaceTerm.restarting,
            stopping: workspaceTerm.stopping,
            sessionId: workspaceTerm.sessionId,
            started: workspaceTerm.started,
            starting: workspaceTerm.starting,
            autoOpenAlreadyRequested:
                terminalAutoOpenRequestedKeyRef.current === terminalAutoOpenKey,
            activationPending: pendingTerminalStartId != null,
        };
    }, [
        outputTab,
        workspaceTerminalEnabled,
        terminalSurfaceActive,
        workspaceTerm.recoverState,
        workspaceTerm.state,
        workspaceTerm.restarting,
        workspaceTerm.stopping,
        workspaceTerm.sessionId,
        workspaceTerm.started,
        workspaceTerm.starting,
        terminalAutoOpenKey,
        pendingTerminalStartId,
    ]);

    useEffect(() => {
        if ((lang === "sql" || isWeb) && outputTab === "terminal") {
            setOutputTab("output");
        }
    }, [lang, isWeb, outputTab]);

    useEffect(() => {
        terminalAutoOpenRequestedKeyRef.current = null;
        terminalAutoOpenRetryCountsRef.current.delete(terminalAutoOpenKey);
    }, [
        terminalAutoOpenKey,
        workspaceTerminalEnabled,
    ]);

    useEffect(() => {
        if (workspaceTerm.sessionId || workspaceTerm.started || workspaceTerm.starting) {
            terminalAutoOpenRetryCountsRef.current.delete(terminalAutoOpenKey);
        }
    }, [
        terminalAutoOpenKey,
        workspaceTerm.sessionId,
        workspaceTerm.started,
        workspaceTerm.starting,
    ]);

    useEffect(() => {
        if (workspaceTerm.sessionId || workspaceTerm.started) {
            setAutomaticTerminalDeferredUntil(null);
        }
    }, [workspaceTerm.sessionId, workspaceTerm.started]);

    useEffect(() => {
        if (!ownershipReady || !workspaceTerm.available) return;

        if (
            !shouldAutoOpenWorkspaceTerminal({
                outputTab,
                workspaceTerminalEnabled,
                surfaceActive: terminalSurfaceActive,
                recoverState: workspaceTerm.recoverState,
                state: workspaceTerm.state,
                restarting: workspaceTerm.restarting,
                stopping: workspaceTerm.stopping,
                sessionId: workspaceTerm.sessionId,
                started: workspaceTerm.started,
                starting: workspaceTerm.starting,
                autoOpenAlreadyRequested:
                    terminalAutoOpenRequestedKeyRef.current === terminalAutoOpenKey,
                activationPending: pendingTerminalStartId != null,
            })
        ) {
            return;
        }

        /**
         * Ref guards reset after React remounts. A module-level claim survives normal
         * remounts and prevents xterm crashes/HMR/recovery renders from hammering
         * the backend start endpoint until the user explicitly clicks Restart.
         */
        // Each distinct Try may require a new isolated PTY. Delay automatic
        // acquisition rather than hammering /sessions/ensure until it returns
        // HTTP 429. Never silently reuse another Try's filesystem.
        const waitMs = automaticTerminalStartWait();
        if (waitMs > 0) {
            setAutomaticTerminalDeferredUntil(Date.now() + waitMs);
            const retryTimer = window.setTimeout(
                () => setTerminalAutoOpenRetryTick((value) => value + 1),
                waitMs + 30,
            );
            return () => window.clearTimeout(retryTimer);
        }

        if (!shouldClaimTerminalAutoOpen(terminalAutoOpenKey)) {
            return;
        }

        let cancelled = false;
        let retryTimer: number | null = null;

        const timer = window.setTimeout(() => {
            if (cancelled) return;

            // Another terminal in the same browser window may have started
            // between scheduling and this callback. Reserve atomically.
            const latestWaitMs = reserveAutomaticTerminalStart();
            if (latestWaitMs > 0) {
                releaseTerminalAutoOpenClaim(terminalAutoOpenKey);
                setAutomaticTerminalDeferredUntil(Date.now() + latestWaitMs);
                retryTimer = window.setTimeout(
                    () => setTerminalAutoOpenRetryTick((value) => value + 1),
                    latestWaitMs + 30,
                );
                return;
            }

            setAutomaticTerminalDeferredUntil(null);
            terminalAutoOpenRequestedKeyRef.current = terminalAutoOpenKey;

            void workspaceTerm.open({ userInitiated: false }).finally(() => {
                releaseTerminalAutoOpenClaim(terminalAutoOpenKey);

                if (!cancelled) {
                    scheduleTerminalAutoOpenRecoveryCheck(terminalAutoOpenKey);
                }
            });
        }, TERMINAL_AUTO_OPEN_DELAY_MS);

        return () => {
            cancelled = true;
            window.clearTimeout(timer);
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            releaseTerminalAutoOpenClaim(terminalAutoOpenKey);
        };
    }, [
        outputTab,
        ownershipReady,
        workspaceTerminalEnabled,
        terminalSurfaceActive,
        workspaceTerm.available,
        workspaceTerm.sessionId,
        workspaceTerm.started,
        workspaceTerm.starting,
        workspaceTerm.stopping,
        workspaceTerm.restarting,
        workspaceTerm.state,
        workspaceTerm.recoverState,
        workspaceTerm.open,
        terminalAutoOpenKey,
        terminalAutoOpenRetryTick,
        pendingTerminalStartId,
        scheduleTerminalAutoOpenRecoveryCheck,
    ]);


    useEffect(() => {
        const nextFileId =
            typeof props.activeWorkspaceFileId === "string"
                ? props.activeWorkspaceFileId
                : null;
        const previousFileId = previousWorkspaceFileIdRef.current;
        const nextSelectionVersion =
            typeof props.workspaceFileSelectionVersion === "number"
                ? props.workspaceFileSelectionVersion
                : null;
        const previousSelectionVersion =
            previousWorkspaceFileSelectionVersionRef.current;

        previousWorkspaceFileIdRef.current = nextFileId;
        previousWorkspaceFileSelectionVersionRef.current = nextSelectionVersion;

        if (
            shouldOpenEditorForWorkspaceFileSelection({
                previousFileId,
                nextFileId,
                previousSelectionVersion,
                nextSelectionVersion,
                isNarrowScreen,
                showEditor,
                showTerminal,
            })
        ) {
            setMobilePane("editor");
        }
    }, [
        props.activeWorkspaceFileId,
        props.workspaceFileSelectionVersion,
        isNarrowScreen,
        showEditor,
        showTerminal,
    ]);

    useEffect(() => {
        if (!isNarrowScreen) return;
        if (!showEditor || !showTerminal) return;
        if (term.runState !== "idle" && !isWeb) {
            setMobilePane("output");
            setOutputTab("output");
        }
    }, [isNarrowScreen, showEditor, showTerminal, term.runState, isWeb]);

    const onSwitchLang = React.useCallback(
        (next: WorkspaceLanguage) => {
            if (fixedLanguage) return;
            if (!allowedLangs.includes(next)) return;
            if (next === lang) return;

            setLang(next);

            if (!preserveCodeOnLanguageSwitch && !controlled) {
                setCode(DEFAULT_CODE[next]);
            }

            if (isNarrowScreen && showEditor && showTerminal) {
                setMobilePane("editor");
            }

            setOutputTab(runnerPaneDefaultTab);
            terminalAutoOpenRequestedKeyRef.current = null;
            term.resetTerminal();
        },
        [
            fixedLanguage,
            allowedLangs,
            lang,
            preserveCodeOnLanguageSwitch,
            controlled,
            isNarrowScreen,
            showEditor,
            showTerminal,
            runnerPaneDefaultTab,
            terminalOnlyMode,
            term,
        ],
    );

    const showPickerUI = showLanguagePicker && !fixedLanguage && allowedLangs.length > 1;
    const showSqlDialectPickerUI =
        lang === "sql" &&
        showSqlDialectPicker &&
        !fixedSqlDialect &&
        allowedDialects.length > 1;

    const showEditorThemeToggleUI =
        showEditorThemeToggle && showHeaderBar && showEditor && !terminalOnlyMode;

    const showDockToggleUI =
        !isNarrowScreen &&
        showTerminalDockToggle &&
        !fixedTerminalDock &&
        showHeaderBar &&
        showEditor &&
        showTerminal;
    const showOpenWorkspaceTerminalUI =
        showHeaderBar &&
        showOpenTerminalButton !== false &&
        workspaceTerminalEnabled &&
        !(lang === "bash" && runnerPaneDefaultTab === "terminal") &&
        !isWeb &&
        lang !== "sql" &&
        !terminalOnlyMode;
    const showRestartWorkspaceTerminalUI =
        showHeaderBar &&
        showRestartTerminalButton !== false &&
        workspaceTerminalEnabled &&
        !isWeb &&
        lang !== "sql";

    const outerCls = cx(
        frame === "plain"
            ? "flex h-full min-h-0 min-w-0 w-full flex-col"
            : "ui-card flex min-h-0 min-w-0 w-full flex-col p-3 sm:p-4",
        className,
    );

    const shouldFillParentHeight = frame === "plain" && height === "auto";
    const needsBoundedRunnerHeight = showEditor && showTerminal && !shouldFillParentHeight;
    const fallbackRegionHeight = isNarrowScreen
        ? "min(72dvh, 680px)"
        : "min(68dvh, 760px)";
    const keyboardBoundedRootHeight =
        isNarrowScreen &&
        mobileKeyboardOpen &&
        mobileKeyboardAvailableHeight != null
            ? Math.max(96, mobileKeyboardAvailableHeight)
            : null;
    const resolvedRootHeight =
        keyboardBoundedRootHeight != null
            ? `${keyboardBoundedRootHeight}px`
            : typeof height === "number"
                ? isNarrowScreen
                    ? `min(${numericHeight}px, 78dvh)`
                    : `${numericHeight}px`
                : needsBoundedRunnerHeight
                    ? fallbackRegionHeight
                    : undefined;

    const rootStyle: React.CSSProperties | undefined = resolvedRootHeight
        ? { height: resolvedRootHeight }
        : undefined;
    const regionStyle: React.CSSProperties | undefined =
        keyboardBoundedRootHeight != null || typeof height === "number"
            ? undefined
            : rootStyle;

    const outputLabel = props.unifiedTerminalOutput ? "Linux terminal" : isWeb ? t("previewTab") : lang === "sql" ? t("resultsTab") : t("outputTab");
    const canCollapseBottomPanel =
        !props.unifiedTerminalOutput && !isNarrowScreen &&
        showEditor &&
        showTerminal &&
        !terminalOnlyMode &&
        effectiveDock === "bottom";
    const mobileTabAttention = !isWeb && (term.runState !== "idle" || !!term.lastResult);
    const measuredSurfaceHeight = split.mainH || numericHeight;
    const keyboardChromeHeight =
        (showHeaderBar ? 48 : 0) +
        (showEditor && showTerminal ? 48 : 0) +
        12;
    const keyboardSurfaceCap =
        keyboardBoundedRootHeight != null
            ? Math.max(80, keyboardBoundedRootHeight - keyboardChromeHeight)
            : Number.POSITIVE_INFINITY;
    const minimumSurfaceHeight = mobileKeyboardOpen ? 80 : 240;
    const mobileBodyHeight = Math.max(
        minimumSurfaceHeight,
        Math.min(measuredSurfaceHeight - 48, keyboardSurfaceCap),
    );
    const surfaceBodyHeight = Math.max(
        minimumSurfaceHeight,
        Math.min(measuredSurfaceHeight, keyboardSurfaceCap),
    );

    const showStdinEditorUI =
        showStdinEditor && showEditor && !terminalOnlyMode && lang !== "sql" && !isWeb;
    const showWorkspaceTerminalTab = workspaceTerminalEnabled;
    const effectiveEditorLanguage = editorLanguage ?? (isWeb ? "html" : lang);
    const shouldCollapseIdleOutput = !props.unifiedTerminalOutput && shouldCollapseIdleOutputPanel({
        compactLearnerUi: learnerUiFlags.compactLearnerUi,
        showEditor,
        showTerminal,
        terminalOnlyMode,
        isWeb,
        language: lang,
        outputTab,
        runner: term,
        workspaceTerminalEnabled,
        workspaceTerminal: workspaceTerm,
    });


    const selectWorkspaceTerminalTab = useCallback(
        (terminalId: string) => {
            setTerminalTabMessage(null);
            setOutputPanelCollapsed(false);
            setOutputTab("terminal");

            if (terminalId !== activeTerminalId) {
                previousActiveTerminalIdRef.current = activeTerminalId;
                setActiveTerminalId(terminalId);
                terminalAutoOpenRequestedKeyRef.current = null;

                const ownerKey = resolvedTerminalHostKey
                    ? buildWorkspaceTerminalOwnerKey({
                          hostKey: resolvedTerminalHostKey,
                          terminalId,
                      })
                    : null;
                const controller = terminalControllersRef.current.get(terminalId);

                if (
                    shouldAttachWorkspaceTerminalTab({
                        ownerKey,
                        controller,
                    })
                ) {
                    setPendingTerminalStartMode("attach");
                    setPendingTerminalStartId(terminalId);
                } else {
                    setPendingTerminalStartMode(null);
                    setPendingTerminalStartId(null);
                }
            }

            if (isNarrowScreen && showEditor && showTerminal) {
                setMobilePane("output");
            }
        },
        [
            activeTerminalId,
            isNarrowScreen,
            resolvedTerminalHostKey,
            showEditor,
            showTerminal,
        ],
    );

    const addWorkspaceTerminalTab = useCallback(async () => {
        if (!ownershipReady || !resolvedTerminalHostKey || disabled || terminalTabAddInFlightRef.current) {
            return;
        }

        terminalTabAddInFlightRef.current = true;
        let queuedStart = false;

        try {
            const latestCapacity = await refreshTerminalCapacity();
            if (!latestCapacity) {
                setTerminalTabMessage("New terminals are temporarily unavailable.");
                return;
            }

            const maxActiveSessions = latestCapacity.maxActiveSessions;
            const activeCount = latestCapacity.activeCount;

            if (!activeWorkspaceTerminalReady || pendingTerminalStartId) {
                setTerminalTabMessage(
                    "Wait for the current terminal to finish starting before opening another.",
                );
                return;
            }

            if (
                !canCreateWorkspaceTerminalTab({
                    activeCount,
                    terminalTabCount: terminalTabs.length,
                    maxActiveSessions,
                    activeTerminalReady: true,
                })
            ) {
                setTerminalTabMessage(
                    `Terminal limit reached (${maxActiveSessions}). Close a terminal before opening another.`,
                );
                return;
            }

            const nextNumber =
                terminalTabs.reduce((max, tab) => {
                    const match = tab.label.match(/(\d+)$/);
                    return Math.max(max, match ? Number(match[1]) : 0);
                }, 0) + 1;
            const nextTab = createWorkspaceTerminalTab(nextNumber);

            previousActiveTerminalIdRef.current = activeTerminalId;
            setTerminalTabs((current) => [...current, nextTab]);
            setPendingTerminalStartMode("create");
            setPendingTerminalStartId(nextTab.id);
            queuedStart = true;
            setTerminalTabMessage(null);
            setOutputTab("terminal");
            terminalAutoOpenRequestedKeyRef.current = null;

            if (isNarrowScreen && showEditor && showTerminal) {
                setMobilePane("output");
            }
        } finally {
            if (!queuedStart) {
                terminalTabAddInFlightRef.current = false;
            }
        }
    }, [
        disabled,
        isNarrowScreen,
        refreshTerminalCapacity,
        ownershipReady,
        resolvedTerminalHostKey,
        showEditor,
        showTerminal,
        terminalTabs,
        activeTerminalId,
        activeWorkspaceTerminalReady,
        pendingTerminalStartId,
    ]);

    const closeWorkspaceTerminalTab = useCallback(
        async (terminalId: string) => {
            if (
                !resolvedTerminalHostKey ||
                terminalTabStrip.visibleTabs.length <= 1
            ) {
                return;
            }

            const ownerKey = buildWorkspaceTerminalOwnerKey({
                hostKey: resolvedTerminalHostKey,
                terminalId,
            });
            const closingIndex = terminalTabStrip.visibleTabs.findIndex(
                (tab) => tab.id === terminalId,
            );
            const remaining = terminalTabs.filter((tab) => tab.id !== terminalId);
            const selectableRemaining = terminalTabStrip.visibleTabs.filter(
                (tab) => tab.id !== terminalId,
            );
            const closingActiveTerminal = terminalId === activeTerminalId;
            const nextActive = closingActiveTerminal
                ? selectableRemaining[
                      Math.max(
                          0,
                          Math.min(closingIndex, selectableRemaining.length - 1),
                      )
                  ]?.id
                : activeTerminalId;
            const resolvedNextActive = nextActive ?? selectableRemaining[0].id;

            setTerminalTabs(remaining);
            setActiveTerminalId(resolvedNextActive);

            if (closingActiveTerminal) {
                const alternateFallback = remaining.find(
                    (tab) => tab.id !== resolvedNextActive,
                )?.id;
                previousActiveTerminalIdRef.current =
                    alternateFallback ?? resolvedNextActive;
                terminalAutoOpenRequestedKeyRef.current = null;

                const nextOwnerKey = buildWorkspaceTerminalOwnerKey({
                    hostKey: resolvedTerminalHostKey,
                    terminalId: resolvedNextActive,
                });
                const nextController =
                    terminalControllersRef.current.get(resolvedNextActive);

                if (
                    shouldAttachWorkspaceTerminalTab({
                        ownerKey: nextOwnerKey,
                        controller: nextController,
                    })
                ) {
                    setPendingTerminalStartMode("attach");
                    setPendingTerminalStartId(resolvedNextActive);
                } else {
                    setPendingTerminalStartMode(null);
                    setPendingTerminalStartId(null);
                }
            } else if (pendingTerminalStartId === terminalId) {
                setPendingTerminalStartId(null);
                setPendingTerminalStartMode(null);
                terminalTabAddInFlightRef.current = false;
            }
            setTerminalTabMessage(null);
            await cancelWorkspaceTerminalOwner(ownerKey);
            await refreshTerminalCapacity();
            scheduleTerminalCapacityRefreshBurst();
        },
        [
            activeTerminalId,
            refreshTerminalCapacity,
            resolvedTerminalHostKey,
            scheduleTerminalCapacityRefreshBurst,
            terminalTabs,
            terminalTabStrip.visibleTabs,
            pendingTerminalStartId,
        ],
    );

    const openWorkspaceTerminalPane = useCallback(async () => {
        setOutputPanelCollapsed(false);
        setOutputTab("terminal");

        if (isNarrowScreen && showEditor && showTerminal) {
            setMobilePane("output");
        }

        if (!ownershipReady || !workspaceTerminalEnabled || disabled) {
            return;
        }

        terminalAutoOpenRequestedKeyRef.current = terminalAutoOpenKey;
        releaseTerminalAutoOpenClaim(terminalAutoOpenKey);

        await workspaceTerm.open({ userInitiated: true });
    }, [
        disabled,
        isNarrowScreen,
        showEditor,
        showTerminal,
        terminalAutoOpenKey,
        workspaceTerm,
        ownershipReady,
        workspaceTerminalEnabled,
    ]);

    const outputModel: OutputSurfaceModel = useMemo(() => {
        if (isWeb) {
            if (remoteWebPreview) {
                return {
                    kind: "remote-web-preview",
                    preview: remoteWebPreview,
                    surface: remoteWebPreviewSurface,
                };
            }

            return {
                kind: "web-preview",
                entries: webPreviewEntries,
                title: t("previewTab"),
                sessionKey: webPreviewSessionKey ?? effectiveExerciseStateKey,
                onCommerceRequest: webPreviewCommerceRequest,
            };
        }

        if (lang === "sql") {
            return {
                kind: "sql",
                controller: term,
                sqlSchemaSql: sqlSchemaSql ?? sqlSetupSql ?? "",
                sqlInitialTableSnapshots,
                sqlViewKey: [
                    effectiveEditorModelKey ?? "",
                    sqlDatasetId ?? "",
                    lang,
                    sqlDialect,
                ].join("::"),
                sqlPaneOptions,
            };
        }

        return {
            kind: "runner",
            controller: term,
        };
    }, [
        isWeb,
        webPreviewEntries,
        remoteWebPreview,
        remoteWebPreviewSurface,
        webPreviewCommerceRequest,
        webPreviewSessionKey,
        lang,
        term,
        sqlSchemaSql,
        sqlSetupSql,
        sqlInitialTableSnapshots,
        sqlPaneOptions,
        effectiveExerciseStateKey,
        effectiveEditorModelKey,
        sqlDatasetId,
        sqlDialect,
    ]);

    // Presentation relocation only: the existing disposable-lab action is not
    // a persistent profile binding. Keep its original authorization and label.
    const fullPrivilegesButton = (
        <button
            type="button"
            aria-pressed={fullPrivileges}
            aria-label="Toggle full privileges for a disposable Linux lab"
            onClick={() => {
                setFullPrivileges(value => !value);
                setOutputPanelCollapsed(false);
                setOutputTab("terminal");
                if (isNarrowScreen) setMobilePane("output");
            }}
            disabled={disabled || readOnly || (!ownershipReady && !fullPrivileges)}
            className="shrink-0 rounded-lg border border-neutral-300 px-2 py-1.5 text-xs font-semibold disabled:opacity-40 dark:border-white/15"
            title="Root access inside a separate disposable lab only"
            data-testid="linux-full-privileges-toggle"
        >
            Full privileges: {fullPrivileges ? "ON" : "OFF"}
        </button>
    );

    const renderOutputBody = () => {
        if (props.unifiedTerminalOutput) return <WorkspaceTerminalLayoutContext.Provider value={{
            collapse: !isNarrowScreen ? ()=>{setUnifiedMaximized(false);setOutputPanelCollapsed(true);} : undefined,
            maximize: !isNarrowScreen ? ()=>{setOutputPanelCollapsed(false);setUnifiedMaximized(v=>!v);} : undefined,
            maximized: unifiedMaximized,
            visible: isNarrowScreen ? mobilePane==="output" : !outputPanelCollapsed,
        }}>{props.unifiedTerminalOutput}</WorkspaceTerminalLayoutContext.Provider>;
        if (outputTab === "terminal" && showWorkspaceTerminalTab) {
            if (!ownershipReady) return (
                <div role="status" className="p-4 text-sm text-neutral-600 dark:text-white/70">
                    {ownershipResult === "superseded" ? "This IDE was replaced by a newer window. Open a new IDE to take ownership." :
                        ownershipResult === "conflict" ? "You have another Linux session. Your work is still running. Return to that IDE and end the session only if you want to start fresh here." :
                        ownershipResult === "unavailable" ? "Could not verify IDE ownership. No new terminal was started." : "Checking IDE ownership…"}
                    {ownershipResult === "unavailable" || ownershipResult === "conflict" ? (
                        <button type="button" className="ml-2 rounded border px-2 py-1" onClick={() => {
                            setOwnershipResult(null); setOwnershipRetry(value => value + 1);
                        }}>Retry ownership</button>
                    ) : null}
                </div>
            );
            if (fullPrivileges) return <FullPrivilegesTerminal windowId={ownershipEnabled ? terminalWindowId ?? undefined : undefined} />;
            const activationPending = pendingTerminalStartId === activeTerminalId;
            const presentation = resolveWorkspaceTerminalPresentation({
                activationPending,
                mode: pendingTerminalStartMode,
                displayMatches: activeTerminalDisplayMatches,
                controllerMatches: activeTerminalControllerMatches,
            });
            const activeTerminalLabel =
                terminalTabs.find((tab) => tab.id === activeTerminalId)?.label ??
                "terminal";

            return (
                <div className="flex h-full min-h-0 flex-col">
                    {automaticTerminalDeferredUntil !== null &&
                    !workspaceTerm.sessionId &&
                    !workspaceTerm.started ? (
                        <div role="status" aria-live="polite"
                            data-testid="terminal-auto-start-paced"
                            className="border-b border-sky-300/20 bg-sky-500/5 px-3 py-2 text-xs text-slate-600 dark:text-slate-300">
                            Preparing a separate terminal for this Try. Automatic starts are
                            briefly paced to avoid the Runner's start limit.
                        </div>
                    ) : null}
                <XtermTerminal
                    key={activeTerminalOwnerKey ?? activeTerminalId}
                    terminalFeed={
                        presentation.showTranscript ? workspaceTerm.terminalFeed : []
                    }
                    inputEnabled={
                        presentation.inputAttached && workspaceTerm.inputEnabled && !readOnly
                    }
                    busy={
                        presentation.showOpening ||
                        (presentation.inputAttached && workspaceTerm.busy)
                    }
                    disabled={disabled || readOnly}
                    lastResult={null}
                    onSendData={workspaceTerm.sendData}
                    onResize={workspaceTerm.resize}
                    onBeforeSubmitEnter={workspaceTerm.beforeSubmitEnter}
                    onAfterSubmitEnter={workspaceTerm.afterSubmitEnter}
                    recoverState={
                        presentation.showOpening
                            ? "starting"
                            : presentation.showTranscript
                              ? workspaceTerm.recoverState
                              : "none"
                    }
                    recoverMessage={
                        presentation.showOpening
                            ? `Opening ${activeTerminalLabel}…`
                            : presentation.showTranscript
                              ? workspaceTerm.recoverMessage
                              : null
                    }
                    restarting={
                        presentation.showOpening ||
                        (presentation.inputAttached && workspaceTerm.restarting)
                    }
                    interactiveReady={activeWorkspaceTerminalReady}
                    cwdLabel={
                        presentation.showTranscript
                            ? workspaceTerm.terminalEvidence.cwd ??
                              workspaceTerminal?.cwd ??
                              null
                            : workspaceTerminal?.cwd ?? null
                    }
                    captureInactiveInput={
                        presentation.inputAttached &&
                        workspaceTerm.disconnectedInputGuardActive
                    }
                    onRestart={() =>
                        restartWorkspaceTerminalSession({
                            resetAutoOpen: () => {
                                terminalAutoOpenRequestedKeyRef.current = null;
                                releaseTerminalAutoOpenClaim(terminalAutoOpenKey);
                            },
                            workspaceTerm,
                        })
                    }
                    onInactiveInputAttempt={workspaceTerm.handleDisconnectedInputAttempt}
                />
                </div>
            );
        }

        return <OutputSurface model={outputModel} disabled={disabled} />;
    };

    const renderOutputPane = (panelHeight?: number, panelWidth?: number) => {
        return (
            <div
                data-testid={outputTestId}
                className={cx(
                    "min-h-0 flex flex-col",
                    terminalOnlyMode || props.unifiedTerminalOutput ? "h-full flex-1" : "",
                )}
                style={{
                    ...(typeof panelHeight === "number" ? { height: panelHeight } : {}),
                    ...(typeof panelWidth === "number" ? { width: panelWidth } : {}),
                }}
            >
                {showWorkspaceTerminalTab ? (
                    <WorkspaceTerminalToolbar
                        tabs={terminalTabStrip.visibleTabs.map(tab=>{
                            const tabOwnerKey=resolvedTerminalHostKey?buildWorkspaceTerminalOwnerKey({hostKey:resolvedTerminalHostKey,terminalId:tab.id}):null;
                            return {...tab,live:Boolean(tabOwnerKey&&terminalCapacity.hostActiveOwnerKeys.includes(tabOwnerKey))||(outputTab==="terminal"&&tab.id===activeTerminalId&&activeWorkspaceTerminalReady)};
                        })}
                        activeId={outputTab==="terminal"?activeTerminalId:null}
                        pendingLabel={terminalTabStrip.pendingTab?.label}
                        onSelect={selectWorkspaceTerminalTab}
                        onClose={id=>{void closeWorkspaceTerminalTab(id);}}
                        onAdd={()=>{void addWorkspaceTerminalTab();}}
                        addDisabled={disabled||!ownershipReady||!terminalCapacityKnown||!canCreateWorkspaceTerminalTab({activeCount:terminalCapacity.activeCount,terminalTabCount:terminalTabs.length,maxActiveSessions:terminalCapacity.maxActiveSessions,activeTerminalReady:activeWorkspaceTerminalReady&&!pendingTerminalStartId})}
                        addTitle={terminalCapacityKnown?`New terminal (${terminalCapacity.activeCount}/${terminalCapacity.maxActiveSessions} active)`:"Terminal capacity unavailable"}
                        leading={!terminalOnlyMode ? (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setOutputPanelCollapsed(false);
                                        setOutputTab("output");
                                    }}
                                    className={cx(
                                        MOBILE_TAB_BASE,
                                        outputTab === "output"
                                            ? MOBILE_TAB_OUTPUT_ACTIVE
                                            : MOBILE_TAB_IDLE,
                                    )}
                                    aria-pressed={outputTab === "output"}
                                >
                                    {outputLabel}
                                    {mobileTabAttention && outputTab !== "output" ? (
                                        <span className="inline-flex h-2 w-2 rounded-full bg-sky-500" />
                                    ) : null}
                                </button>
                            ) : null}
                        trailing={<>
                            {props.linuxControlHost === undefined ? fullPrivilegesButton : null}

                            <span className="shrink-0 text-[10px] font-semibold text-neutral-500 dark:text-white/45">
                                {ownershipReady && terminalCapacityKnown
                                    ? `${terminalCapacity.activeCount}/${terminalCapacity.maxActiveSessions}`
                                    : "—/—"}
                            </span>

                            {canCollapseBottomPanel ? (
                                <button
                                    type="button"
                                    onClick={() => setOutputPanelCollapsed(true)}
                                    aria-label={layoutT("collapseBottomPanel")}
                                    title={layoutT("collapseBottomPanel")}
                                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-neutral-300 text-sm font-bold text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-white/15 dark:text-white/80 dark:hover:bg-white/[0.06]"
                                >
                                    ↓
                                </button>
                            ) : null}
                        </>}
                        message={terminalTabMessage}
                    />
                ) : canCollapseBottomPanel ? (
                    <div className={cx("flex h-11 items-center justify-between px-3", PANEL_TABS)}>
                        <span className="text-[11px] font-medium text-neutral-600 dark:text-white/65">
                            {outputLabel}
                        </span>
                        <button
                            type="button"
                            onClick={() => setOutputPanelCollapsed(true)}
                            aria-label={layoutT("collapseBottomPanel")}
                            title={layoutT("collapseBottomPanel")}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-neutral-300 text-sm font-bold text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-white/15 dark:text-white/80 dark:hover:bg-white/[0.06]"
                        >
                            ↓
                        </button>
                    </div>
                ) : null}

                <div className="min-h-0 flex-1 overflow-hidden">
                    {renderOutputBody()}
                </div>
            </div>
        );
    };

    const updateEditorSplitRatioFromClientX = useCallback(
        (clientX: number) => {
            const host = editorSplitHostRef.current;
            if (!host) return;

            const rect = host.getBoundingClientRect();
            setEditorSplitRatio(
                resolveEditorSplitRatioFromClientX({
                    clientX,
                    left: rect.left,
                    width: rect.width,
                }),
            );
        },
        [],
    );

    const handleEditorSplitPointerDown = useCallback(
        (event: React.PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0) return;

            event.preventDefault();
            event.stopPropagation();
            editorSplitDragCleanupRef.current?.();

            const divider = event.currentTarget;
            const pointerId = event.pointerId;
            const finishViewportDrag = beginViewportResizeDrag("col-resize");
            let latestClientX = event.clientX;
            let moveFrame: number | null = null;

            try {
                divider.setPointerCapture(pointerId);
            } catch {
                // Global listeners and the viewport shield keep the drag active.
            }

            const applyLatestPointer = () => {
                moveFrame = null;
                updateEditorSplitRatioFromClientX(latestClientX);
            };

            const onMove = (moveEvent: PointerEvent) => {
                latestClientX = moveEvent.clientX;
                if (moveFrame == null) {
                    moveFrame = requestAnimationFrame(applyLatestPointer);
                }
            };

            const cleanup = () => {
                if (moveFrame != null) {
                    cancelAnimationFrame(moveFrame);
                    applyLatestPointer();
                }
                window.removeEventListener("pointermove", onMove, true);
                window.removeEventListener("pointerup", cleanup, true);
                window.removeEventListener("pointercancel", cleanup, true);
                divider.removeEventListener("lostpointercapture", cleanup);
                finishViewportDrag();

                try {
                    if (divider.hasPointerCapture(pointerId)) {
                        divider.releasePointerCapture(pointerId);
                    }
                } catch {
                    // Capture may already be released by the browser.
                }

                if (editorSplitDragCleanupRef.current === cleanup) {
                    editorSplitDragCleanupRef.current = null;
                }
            };

            window.addEventListener("pointermove", onMove, true);
            window.addEventListener("pointerup", cleanup, true);
            window.addEventListener("pointercancel", cleanup, true);
            divider.addEventListener("lostpointercapture", cleanup);
            editorSplitDragCleanupRef.current = cleanup;
        },
        [updateEditorSplitRatioFromClientX],
    );

    const handleEditorSplitKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLDivElement>) => {
            let nextRatio: number | null = null;

            if (event.key === "ArrowLeft") {
                nextRatio = editorSplitRatio - EDITOR_SPLIT_KEYBOARD_STEP;
            } else if (event.key === "ArrowRight") {
                nextRatio = editorSplitRatio + EDITOR_SPLIT_KEYBOARD_STEP;
            } else if (event.key === "Home") {
                nextRatio = EDITOR_SPLIT_MIN_RATIO;
            } else if (event.key === "End") {
                nextRatio = EDITOR_SPLIT_MAX_RATIO;
            }

            if (nextRatio == null) return;

            event.preventDefault();
            event.stopPropagation();
            setEditorSplitRatio(clampEditorSplitRatio(nextRatio));
        },
        [editorSplitRatio],
    );

    const renderEditorSurface = (args: {
        fileName: string;
        editorLanguage: string;
        code: string;
        binary?: import("@zoeskoul/learner-workspace/ide/types").BinaryFileContent | null;
        delivery?: import("@zoeskoul/learner-workspace/ide/types").BinaryFileDelivery;
        onChangeCode: (code: string) => void;
        modelKey: string;
        editorHeight: number;
        primary: boolean;
        readOnly: boolean;
        showGroupHeader: boolean;
        closeable: boolean;
    }) => (
        <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
            {args.showGroupHeader ? (
                <div className="flex h-8 shrink-0 items-center gap-2 border-b border-neutral-200 bg-neutral-50/80 px-2.5 text-[11px] font-medium text-neutral-600 dark:border-white/10 dark:bg-black/20 dark:text-white/65">
                    <span className="min-w-0 flex-1 truncate" title={args.fileName}>
                        {args.fileName}
                    </span>
                    {args.closeable ? (
                        <button
                            type="button"
                            onClick={onCloseSplitEditor}
                            aria-label={layoutT("closeSplit")}
                            title={layoutT("closeSplit")}
                            className="grid h-5 w-5 shrink-0 place-items-center rounded text-sm text-neutral-400 transition-colors hover:bg-black/5 hover:text-neutral-700 dark:text-white/40 dark:hover:bg-white/10 dark:hover:text-white/75"
                        >
                            ×
                        </button>
                    ) : null}
                </div>
            ) : null}

            <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
                {args.binary ? (
                    <BinaryFileViewer fileName={args.fileName} binary={args.binary} delivery={args.delivery} />
                ) : (
                    <>
                        {args.primary && getLearnerWorkspaceStaticConfig().nodeEnv !== "production" ? (
                            <textarea
                                data-testid="code-editor-e2e-input"
                                aria-label="E2E code editor input"
                                value={args.code}
                                readOnly={args.readOnly}
                                onChange={(e) => {
                                    if (!args.readOnly) args.onChangeCode(e.target.value);
                                }}
                                style={{
                                    position: "absolute",
                                    width: 1,
                                    height: 1,
                                    opacity: 0,
                                    pointerEvents: "auto",
                                }}
                            />
                        ) : null}
                        <EditorPane
                            frame={frame}
                            lang={args.editorLanguage}
                            fileName={args.fileName}
                            mobileEditMode="auto"
                            code={args.code}
                            onChange={args.onChangeCode}
                            theme={editorTheme}
                            height={Math.max(
                                80,
                                args.editorHeight - (args.showGroupHeader ? 32 : 0),
                            )}
                            disabled={disabled || term.busy}
                            readOnly={args.readOnly}
                            modelKey={args.modelKey}
                            exerciseStateKey={effectiveExerciseStateKey}
                            workspace={workspace}
                            workspaceReplacementRevision={workspaceReplacementRevision}
                            onWorkspaceReplacementApplied={onWorkspaceReplacementApplied}
                            draftStorageMode={draftStorageMode}
                            onMount={
                                args.primary
                                    ? (ed) => {
                                          monacoEditorRef.current = ed;
                                          requestLayout();
                                      }
                                    : undefined
                            }
                        />
                        {args.primary && editorOverlay ? (
                            <div data-testid="primary-editor-overlay" className="absolute inset-0 z-10 flex min-h-0 flex-col overflow-hidden bg-white dark:bg-neutral-950">
                                {editorOverlay}
                            </div>
                        ) : null}
                        {args.primary && editorToolbar ? (
                            <div data-testid="primary-editor-toolbar" className="absolute right-3 top-2 z-20">
                                {editorToolbar}
                            </div>
                        ) : null}
                    </>
                )}
            </div>
        </div>
    );

    const renderEditorPane = (editorHeight: number) => {
        const primaryEditor = renderEditorSurface({
            fileName: title,
            editorLanguage: effectiveEditorLanguage,
            code,
            binary: activeBinaryFile?.binary ?? null,
            delivery: activeBinaryFile?.delivery,
            onChangeCode: setCode,
            modelKey: effectiveEditorModelKey,
            editorHeight,
            primary: true,
            readOnly,
            showGroupHeader: Boolean(splitEditor && !isNarrowScreen),
            closeable: false,
        });

        if (!splitEditor || isNarrowScreen) {
            return (
                <div
                    data-testid={editorTestId}
                    className={PANEL_EDITOR}
                    style={{
                        touchAction: isNarrowScreen ? "pan-y" : "auto",
                        height: "100%",
                    }}
                >
                    {primaryEditor}
                </div>
            );
        }

        const secondaryEditor = renderEditorSurface({
            fileName: splitEditor.fileName,
            editorLanguage: splitEditor.editorLanguage,
            code: splitEditor.code,
            binary: splitEditor.binary ?? null,
            delivery: splitEditor.delivery,
            onChangeCode: splitEditor.onChangeCode,
            modelKey: `${effectiveExerciseStateKey}:${splitEditor.fileId}`,
            editorHeight,
            primary: false,
            readOnly: readOnly || splitEditor.readOnly === true,
            showGroupHeader: true,
            closeable: true,
        });
        const [leftEditor, rightEditor] = resolveEditorSplitOrder({
            primary: primaryEditor,
            secondary: secondaryEditor,
            placement: splitEditor.placement,
        });

        return (
            <div
                ref={editorSplitHostRef}
                data-testid={editorTestId}
                className={`${PANEL_EDITOR} grid h-full min-h-0 min-w-0`}
                style={{
                    touchAction: "auto",
                    height: "100%",
                    gridTemplateColumns: `${editorSplitRatio}fr 6px ${
                        1 - editorSplitRatio
                    }fr`,
                }}
            >
                <div className="min-h-0 min-w-0 overflow-hidden">
                    {leftEditor}
                </div>
                <div
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={layoutT("splitDivider")}
                    aria-valuemin={Math.round(EDITOR_SPLIT_MIN_RATIO * 100)}
                    aria-valuemax={Math.round(EDITOR_SPLIT_MAX_RATIO * 100)}
                    aria-valuenow={Math.round(editorSplitRatio * 100)}
                    onPointerDown={handleEditorSplitPointerDown}
                    onKeyDown={handleEditorSplitKeyDown}
                    className={[
                        "group relative z-20 h-full w-[6px] cursor-col-resize touch-none outline-none",
                        "before:absolute before:inset-y-0 before:-inset-x-1 before:content-['']",
                        "bg-neutral-200 transition-colors hover:bg-sky-400 focus-visible:bg-sky-500",
                        "dark:bg-white/10 dark:hover:bg-sky-500 dark:focus-visible:bg-sky-400",
                    ].join(" ")}
                    title="Drag or use arrow keys to resize editor groups"
                >
                    <span
                        aria-hidden="true"
                        className="absolute left-1/2 top-1/2 h-8 w-px -translate-x-1/2 -translate-y-1/2 rounded-full bg-neutral-400/70 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-white/50"
                    />
                </div>
                <div className="min-h-0 min-w-0 overflow-hidden">
                    {rightEditor}
                </div>
            </div>
        );
    };

    const renderCollapsedOutputPanel = () => (
        <button
            type="button"
            onClick={() => setOutputPanelCollapsed(false)}
            aria-label={layoutT("expandBottomPanel")}
            title={layoutT("expandBottomPanel")}
            className="flex h-9 w-full shrink-0 items-center justify-between border-t border-neutral-200 bg-white/88 px-3 text-[11px] font-medium text-neutral-600 transition-colors hover:bg-neutral-50 dark:border-white/10 dark:bg-black/25 dark:text-white/65 dark:hover:bg-white/[0.04]"
        >
            <span>{outputTab === "terminal" ? t("terminalTab") : outputLabel}</span>
            <span aria-hidden="true" className="text-sm font-bold">
                ↑
            </span>
        </button>
    );

    const renderCollapsedIdleOutputFooter = () => (
        <div className="border-t border-neutral-200 px-3 py-2 text-[11px] text-neutral-500 dark:border-white/10 dark:text-white/45">
            Output will appear after you run.
        </div>
    );

    const renderMobilePaneTabs=()=> (<div className={cx("p-2", PANEL_TABS)}>
                                    <div className="grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            data-testid={mobileEditorTabTestId}
                                            onClick={() => setMobilePane("editor")}
                                            className={cx(
                                                MOBILE_TAB_BASE,
                                                mobilePane === "editor" ? MOBILE_TAB_ACTIVE : MOBILE_TAB_IDLE,
                                            )}
                                            aria-pressed={mobilePane === "editor"}
                                        >
                                            Editor
                                        </button>

                                        <button
                                            type="button"
                                            data-testid={mobileOutputTabTestId}
                                            onClick={() => setMobilePane("output")}
                                            className={cx(
                                                MOBILE_TAB_BASE,
                                                mobilePane === "output"
                                                    ? MOBILE_TAB_OUTPUT_ACTIVE
                                                    : MOBILE_TAB_IDLE,
                                            )}
                                            aria-pressed={mobilePane === "output"}
                                        >
                                            <span>{outputLabel}</span>
                                            {mobileTabAttention ? (
                                                <span className="inline-flex h-2 w-2 rounded-full bg-sky-500" />
                                            ) : null}
                                        </button>
                                    </div>
                                </div>);
    const renderUnifiedSplit=()=>{
        const narrow=isNarrowScreen;
        const collapsed=!narrow&&outputPanelCollapsed;
        const maximized=!narrow&&!collapsed&&unifiedMaximized;
        const editorHidden=narrow?mobilePane!=="editor":maximized;
        const terminalHidden=narrow?mobilePane!=="output":collapsed;
        const both=!narrow&&!collapsed&&!maximized;
        const side=effectiveDock==="right"&&!narrow;
        const editorHeight=narrow?mobileBodyHeight:both?(side?split.rightTotalH:split.bottomEditorH):Math.max(80,surfaceBodyHeight-(collapsed?36:0));
        return <div className="flex h-full min-h-0 flex-col">
            {narrow?renderMobilePaneTabs():null}
            <div className={cx("flex min-h-0 flex-1",side?"flex-row":"flex-col")}>
                <div className={cx("min-h-0 min-w-0 overflow-hidden",PANEL_EDITOR,editorHidden?"hidden":both&&!side?"shrink-0":"flex-1")} style={!editorHidden&&both&&!side?{height:editorHeight}:undefined}>
                    {renderEditorPane(editorHeight)}
                </div>
                {both?<ResizeSeparator {...split.separatorProps} data-testid={side?"runner-right-split-resizer":"runner-bottom-split-resizer"} orientation={side?"vertical":"horizontal"} onPointerDown={split.onPointerDownSplit} title="Drag or use arrow keys to resize terminal"/>:null}
                <div className={cx("min-h-0 min-w-0 overflow-hidden",terminalHidden?"hidden":both?"shrink-0":"flex-1")} style={!terminalHidden&&both?side?{width:split.termW}:{height:split.bottomTermH}:undefined}>
                    {renderOutputPane(!terminalHidden&&both?(side?split.rightTotalH:split.bottomTermH):undefined)}
                </div>
            </div>
            {collapsed?renderCollapsedOutputPanel():null}
        </div>;
    };

    return (
        <div ref={runnerRootRef} className={outerCls} data-testid={testId} style={rootStyle}>
            {showTerminal && showWorkspaceTerminalTab && props.linuxControlHost
                ? createPortal(fullPrivilegesButton, props.linuxControlHost)
                : null}
            {split.isResizing ? (
                <div
                    aria-hidden="true"
                    data-testid="runner-split-drag-shield"
                    className="pointer-events-auto fixed inset-0 z-[2147483647] touch-none"
                    style={{
                        cursor: effectiveDock === "bottom" ? "row-resize" : "col-resize",
                    }}
                />
            ) : null}
            {workspaceTerminalEnabled &&
            ownershipReady &&
            resolvedTerminalHostKey &&
            hydratedTerminalHostKey === resolvedTerminalHostKey
                ? terminalTabs.map((tab) => (
                      <WorkspaceTerminalRuntimeBridge
                          key={`terminal-runtime:${tab.id}`}
                          terminalId={tab.id}
                          runtimeKey={[
                              resolvedTerminalHostKey,
                              buildWorkspaceTerminalOwnerKey({
                                  hostKey: resolvedTerminalHostKey,
                                  terminalId: tab.id,
                              }),
                              workspaceTerminal?.workspaceKey ??
                                  effectiveExerciseStateKey ??
                                  "workspace",
                              effectiveExerciseStateKey ?? "exercise",
                              workspaceTerminal?.projectId ?? "project",
                              workspaceTerminal?.cwd ?? "/workspace",
                              workspaceTerminal?.historyScopeKey ?? "history",
                          ].join("\u0000")}
                          controllerConfig={{
                              enabled: true,
                              projectId: workspaceTerminal?.projectId,
                              cwd: workspaceTerminal?.cwd,
                              bootstrap: workspaceTerminal?.bootstrap,
                              workspaceKey:
                                  resolveWorkspaceTerminalLeaseKey({
                                      authoredWorkspaceKey:
                                          workspaceTerminal?.workspaceKey,
                                      exerciseStateKey:
                                          effectiveExerciseStateKey,
                                  }),
                              terminalHostKey: resolvedTerminalHostKey,
                              terminalOwnerKey: buildWorkspaceTerminalOwnerKey({
                                  hostKey: resolvedTerminalHostKey,
                                  terminalId: tab.id,
                              }),
                              preserveSessionOnUnmount: true,
                              fileSyncMode: workspaceTerminal?.fileSyncMode ?? "v5",
                              initialFiles: workspaceTerminal?.initialFiles,
                              getWorkspaceFiles: workspaceTerminal?.getWorkspaceFiles,
                              onTerminalSnapshotFiles:
                                  workspaceTerminal?.onTerminalSnapshotFiles,
                              lazy: workspaceTerminal?.lazy ?? true,
                              title: workspaceTerminal?.title,
                              historyScopeKey: workspaceTerminal?.historyScopeKey,
                              exerciseStateKey: effectiveExerciseStateKey,
                          }}
                          onControllerChange={registerTerminalController}
                      />
                  ))
                : null}
            {showHeaderBar ? (
                <div className="relative px-2 z-20 overflow-visible @container">
                    <HeaderBar
                        title={title}
                        disabled={disabled}
                        busy={(props.unifiedRun ? props.unifiedRun.state !== "idle" : term.busy) && !isWeb}
                        runState={props.unifiedRun?.state ?? term.runState}
                        onCancel={props.unifiedTerminalOutput ? () => props.unifiedRun?.stop() : term.cancelRun}
                        editorTheme={editorTheme}
                        onToggleTheme={() =>
                            setEditorTheme((t) => (t === "vs-dark" ? "vs" : "vs-dark"))
                        }
                        showEditorThemeToggle={showEditorThemeToggleUI}
                        dock={effectiveDock}
                        onToggleDock={() =>
                            setDock(effectiveDock === "bottom" ? "right" : "bottom")
                        }
                        showDockToggle={showDockToggleUI}
                        showPicker={showPickerUI}
                        allowedLangs={allowedLangs}
                        lang={lang}
                        onSwitchLang={onSwitchLang}
                        showSqlDialectPicker={showSqlDialectPickerUI}
                        allowedSqlDialects={allowedDialects}
                        sqlDialect={sqlDialect}
                        onSwitchSqlDialect={setSqlDialect}
                        allowReset={allowReset && !readOnly}
                        onReset={() => {
                            setCode(DEFAULT_CODE[lang]);
                            setOutputTab(runnerPaneDefaultTab);
                            terminalAutoOpenRequestedKeyRef.current = null;
                            releaseTerminalAutoOpenClaim(terminalAutoOpenKey);
                            term.resetTerminal();
                            if (isNarrowScreen && showEditor && showTerminal) {
                                setMobilePane("editor");
                            }
                        }}
                        showOpenTerminal={showOpenWorkspaceTerminalUI}
                        onOpenTerminal={openWorkspaceTerminalPane}
                        showRestartTerminal={showRestartWorkspaceTerminalUI && ownershipReady}
                        onRestartTerminal={() =>
                            restartWorkspaceTerminalSession({
                                resetAutoOpen: () => {
                                    terminalAutoOpenRequestedKeyRef.current = null;
                                    releaseTerminalAutoOpenClaim(terminalAutoOpenKey);
                                },
                                workspaceTerm,
                            })
                        }
                        allowRun={props.unifiedTerminalOutput ? !!props.unifiedRun : effectiveAllowRun && !terminalOnlyMode}
                        runDisabled={props.unifiedRun ? (props.unifiedRun.state === "running" ? !props.unifiedRun.canStop : !props.unifiedRun.enabled || !props.activeWorkspaceFileId || !String(props.workspace?.nodes?.find(n=>n.id===props.activeWorkspaceFileId)?.name ?? "").endsWith(".py")) : undefined}
                        onRun={async () => {
                            if (isWeb) return;
                            // Unified is an exclusive authority boundary. Even if its
                            // adapter is absent, never fall through to legacy execution.
                            if (props.unifiedTerminalOutput) {
                                const binding=props.unifiedRun;
                                const id=props.activeWorkspaceFileId;
                                if (!binding?.enabled || binding.state!=="idle" || !id) return;
                                setOutputPanelCollapsed(false);
                                setOutputTab("terminal");
                                if (isNarrowScreen) setMobilePane("output");
                                await binding.start(id,readLiveEditorCode());
                                return;
                            }

                            setOutputTab(terminalOnlyMode ? "terminal" : "output");

                            if (isNarrowScreen && showEditor && showTerminal) {
                                setMobilePane("output");
                            }

                            const liveCode = readLiveEditorCode();
                            if (liveCode !== code) {
                                setCode(liveCode);
                            }

                            await onBeforeRun?.();
                            await term.startRun();
                        }}
                    />
                </div>
            ) : null}

            {showHint && hintMarkdown ? (
                <div className={frame === "plain" ? "mt-3" : "ui-soft mt-3 p-3"}>
                    <MathMarkdown className="ui-math" content={hintMarkdown} />
                </div>
            ) : null}

            {showStdinEditorUI ? (
                <div className={frame === "plain" ? "mt-3" : "mt-3"}>
                    <div className="rounded-xl border border-neutral-200 bg-white/80 p-3 dark:border-white/10 dark:bg-black/10">
                        <div className="text-xs font-medium text-neutral-700 dark:text-white/75">
                            Stdin
                        </div>
                        <div className="mt-1 text-[11px] text-neutral-500 dark:text-white/45">
                            Each new line is passed as one input line.
                        </div>

                        <textarea
                            data-testid={stdinTestId}
                            value={stdin}
                            readOnly={readOnly}
                            onChange={(e) => {
                                if (!readOnly) setStdin(e.target.value);
                            }}
                            placeholder={stdinPlaceholder}
                            disabled={disabled || term.busy}
                            rows={4}
                            className="mt-3 min-h-[88px] w-full resize-y rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-900 outline-none transition focus:border-neutral-300 dark:border-white/10 dark:bg-black/20 dark:text-white/90 dark:focus:border-white/15"
                        />
                    </div>
                </div>
            ) : null}

            {showEditor || showTerminal ? (
                <div
                    ref={mainRef}
                    style={regionStyle}
                    className={[
                        "relative z-0 mt-3 min-h-0",
                        RUNNER_SURFACE,
                        frame === "plain" ? "" : RUNNER_SURFACE_FRAMED,
                        "flex-1",
                        isNarrowScreen ? "overscroll-y-auto touch-pan-y" : "overscroll-contain",
                        rootStyle ? "" : shouldFillParentHeight ? "" : height === "auto" ? "h-auto" : "",
                    ].join(" ")}
                >
                    {showEditor && !showTerminal ? renderEditorPane(surfaceBodyHeight) : null}

                    {!showEditor && showTerminal ? renderOutputPane(surfaceBodyHeight) : null}

                    {showEditor && showTerminal ? (
                        props.unifiedTerminalOutput ? renderUnifiedSplit() : isNarrowScreen ? (
                            <div className="flex h-full min-h-0 flex-col">
                                {renderMobilePaneTabs()}

                                <div className="min-h-0 flex-1 overflow-hidden">
                                    {mobilePane === "editor"
                                        ? renderEditorPane(mobileBodyHeight)
                                        : shouldCollapseIdleOutput
                                            ? renderCollapsedIdleOutputFooter()
                                            : renderOutputPane(mobileBodyHeight)}
                                </div>
                            </div>
                        ) : outputPanelCollapsed && effectiveDock === "bottom" ? (
                            <div className="flex h-full min-h-0 flex-col">
                                <div className={cx("min-h-0 flex-1", PANEL_EDITOR)}>
                                    {renderEditorPane(Math.max(80, surfaceBodyHeight - 36))}
                                </div>
                                {renderCollapsedOutputPanel()}
                            </div>
                        ) : shouldCollapseIdleOutput ? (
                            <div className="flex h-full min-h-0 flex-col">
                                <div className={cx("min-h-0 flex-1", PANEL_EDITOR)}>
                                    {renderEditorPane(surfaceBodyHeight)}
                                </div>
                                {renderCollapsedIdleOutputFooter()}
                            </div>
                        ) : effectiveDock === "bottom" ? (
                            <div className="flex h-full min-h-0 flex-col">
                                <div
                                    className={cx(
                                        "min-h-0 shrink-0 overflow-hidden",
                                        PANEL_EDITOR,
                                    )}
                                    style={{ height: split.bottomEditorH }}
                                >
                                    {renderEditorPane(split.bottomEditorH)}
                                </div>

                                <ResizeSeparator
                                    {...split.separatorProps}
                                    data-testid="runner-bottom-split-resizer"
                                    orientation="horizontal"
                                    disabled={term.runState !== "idle" && !isWeb}
                                    onPointerDown={
                                        term.runState !== "idle" && !isWeb
                                            ? undefined
                                            : split.onPointerDownSplit
                                    }
                                    onKeyDown={
                                        term.runState !== "idle" && !isWeb
                                            ? undefined
                                            : split.separatorProps.onKeyDown
                                    }
                                    title={
                                        term.runState !== "idle" && !isWeb
                                            ? "Cannot resize while a run session is active"
                                            : "Drag or use arrow keys to resize terminal"
                                    }
                                />

                                {renderOutputPane(split.bottomTermH)}
                            </div>
                        ) : (
                            <div className="flex h-full min-h-0">
                                <div
                                    className={cx(
                                        "min-w-0 flex-1",
                                        PANEL_EDITOR,
                                    )}
                                >
                                    {renderEditorPane(split.rightTotalH)}
                                </div>

                                <ResizeSeparator
                                    {...split.separatorProps}
                                    data-testid="runner-right-split-resizer"
                                    orientation="vertical"
                                    disabled={term.runState !== "idle" && !isWeb}
                                    onPointerDown={
                                        term.runState !== "idle" && !isWeb
                                            ? undefined
                                            : split.onPointerDownSplit
                                    }
                                    onKeyDown={
                                        term.runState !== "idle" && !isWeb
                                            ? undefined
                                            : split.separatorProps.onKeyDown
                                    }
                                    title={
                                        term.runState !== "idle" && !isWeb
                                            ? "Cannot resize while a run session is active"
                                            : "Drag or use arrow keys to resize terminal"
                                    }
                                />

                                {renderOutputPane(split.rightTotalH, split.termW)}
                            </div>
                        )
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

export default function CodeRunner(props: CodeRunnerWithStdinProps) {
    if (props.unifiedLinux) return <UnifiedLinuxTerminalPanel config={props.unifiedLinux} disabled={props.disabled || props.readOnly} />;
    return <CodeRunnerContent {...props} />;
}
