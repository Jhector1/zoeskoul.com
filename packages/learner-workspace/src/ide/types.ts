import type { WorkspaceLanguage } from "@zoeskoul/learner-workspace/contracts/practiceTypes";
import type { TerminalEvidence } from "@zoeskoul/learner-workspace/contracts/practiceTypes";
import type { SqlPaneOptions } from "@zoeskoul/learner-workspace/runner/components/sql/results-pane/index";
import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";
import type { ToolRunnerPanePolicy, ToolSurface } from "@zoeskoul/curriculum-contracts";



import type {
    NodeId,
    FileNode,
    WorkspaceStateV2,
} from "@zoeskoul/workspace-contracts";

export type {
    BinaryFileContent,
    FileNode,
    FolderNode,
    FSNode,
    NodeId,
    WorkspaceStateV2,
} from "@zoeskoul/workspace-contracts";
export type InlineEdit =
    | {
    mode: "new-file" | "new-folder" | "rename";
    parentId: NodeId | null;
    targetId?: NodeId;
    value: string;
}
    | null;

type ToastKind = "info" | "success" | "error";

export type Toast = {
    kind: ToastKind;
    text: string;
} | null;





import type React from "react";

import type { IdeCapabilities } from "@zoeskoul/learner-workspace/contracts/ideCapabilities";
import type { RunResult } from "@zoeskoul/learner-workspace/lib/code/types";
import type { SqlDialect } from "@zoeskoul/learner-workspace/contracts/practiceTypes";
import type {
    ProjectResponse,
    ProjectScopeInput,
    ProjectSummary,
    SaveProjectRequest,
} from "@zoeskoul/learner-workspace/lib/projects/projectApiTypes";
import type {
    FullIDEServicePreset,
    FullIDEServicesInput,
} from "@zoeskoul/learner-workspace/ide/fullide/services";

// export type ToastKind = "info" | "success" | "error";

export type ToastState = Toast;
export type RouterPushHref =
    | string
    | {
    readonly pathname?: string;
    readonly query?: Record<string, string | number | boolean | null | undefined>;
};
/** Host-authorized delivery for a saved binary; the shared editor never resolves storage. */
export type BinaryFileDelivery = Readonly<{previewUrl:string;downloadUrl:string}>;
export type FullIDEProps = {
    /** Development-only unified Linux FullIDE pilot. */
    unifiedLinux?: import("../runner/components/unifiedLinuxClient").UnifiedLinuxClientConfig;
    title?: string;
    height?: number;
    className?: string;
    fullHeight?: boolean;
    storageKey?: string;
    language?: WorkspaceLanguage;
    onChangeLanguage?: (l: WorkspaceLanguage) => void;
    resetOnForcedLanguageChange?: boolean;
    showTopLanguageButtons?: boolean;
    lessonHref?: string;
    lessonLabel?: string;
    showSettingsMenu?: boolean;
    access: Pick<
        IdeCapabilities,
        "hasUser" | "canUseMultiFile" | "canSaveCloud" | "canCreateProjects"
    >;
    loginHref?: RouterPushHref;
    billingHref?: string;
    initialProjectId?: string | null;
    projectTitle?: string;
    projectDescription?: string | null;
    projectScope?: ProjectScopeInput;
    draftStorageMode?: "off" | "local";
    /** Prevent local edits while still allowing navigation and remote hydration. */
    readOnly?: boolean;
    /** Developer-only V6 test gate; default V5 until live acceptance. */
    fileSyncMode?: "v5" | "v6";
    onReadyChange?: (ready: boolean) => void;
    servicePreset?: FullIDEServicePreset;
    services?: FullIDEServicesInput;
    initialWorkspace?: WorkspaceStateV2 | null;
    /** Explicit server-owned media reference mode; only valid with native remote preview and host saves/exports. */
    binaryReferences?: import("../lib/ide/workspacePolicy").WorkspaceBinaryReferences;
    /** Optional host-owned, acknowledged source snapshot. Never enables Runner or learner exports. */
    downloadSavedSourceSelection?: (selection: import("../fullide/workspaceDownloadV6Session").V6DownloadSelection) => void | Promise<void>;
    getSavedProjectDownloadWorkspace?: () => WorkspaceStateV2;
    /** Optional host file action, resolved for the exact context-menu node. */
    getFileReplacementAction?: (nodeId: NodeId) => (() => void) | undefined;
    getSavedBinaryFileDelivery?: (file: FileNode) => BinaryFileDelivery | undefined;
    /** One-shot host navigation request; never mutates source. */
    fileOpenRequest?: Readonly<{nodeId: NodeId; requestId: string}>;
    /** Host-owned export budget; default learner/terminal budgets are unchanged. */
    savedProjectDownloadBudget?: import("../fullide/workspaceDownloadV6").WorkspaceDownloadBudget;
    externalWorkspace?: WorkspaceStateV2 | null;
    /**
     * Optional command revision for one-shot external workspace replacement.
     * When provided, FullIDE applies externalWorkspace only when this revision
     * changes instead of reacting to every parent workspace object update.
     */
    externalWorkspaceRevision?: string | number;
    /**
     * Called only after the matching external workspace revision has reached the
     * mounted editor and its Monaco models have been replaced.
     */
    onWorkspaceReplacementApplied?: (revision: string | number) => void;
    onWorkspaceChange?: (
        workspace: WorkspaceStateV2 | null,
        meta?: { origin?: "user" | "sync" | "programmatic" },
    ) => void;
    onTerminalEvidenceChange?: (evidence: TerminalEvidence) => void;
    onBeforeRun?: () => void | Promise<void>;
    onRunResult?: (args: { result: RunResult; runArgs: any }) => void;
    remoteWebPreview?: RemoteWebPreviewDescriptor;
    remoteWebPreviewSurface?: import("react").ReactNode;
    /** Host-owned static web preview commerce bridge; never exposed to guest/student IDEs by default. */
    webPreviewCommerceRequest?: (
        request: import("@zoeskoul/learner-workspace/runner/components/WebPreview").WebPreviewCommerceRequest,
    ) => Promise<unknown>;
    /** Stable source identity, shared by builder Preview and Code tabs. */
    webPreviewSessionKey?: string;
    initialSqlDialect?: SqlDialect;
    forceDesktopLayout?: boolean;
    exerciseStateKey?: string;
    sqlDatasetId?: string;
    sqlResultShape?: "table";
    sqlPaneOptions?: SqlPaneOptions;
    runnerPaneOptions?: ToolRunnerPanePolicy;
    defaultSurface?: ToolSurface;
    sqlSchemaSql?: string;
    onTerminalSyncReady?: (sync: (() => Promise<boolean>) | null) => void;
    sqlSeedSql?: string;
    sqlSetupSql?: string;
    sqlInitialTableSnapshots?: Record<
        string,
        {
            name: string;
            columns: Array<{ name: string; type?: string | null }>;
            rows: unknown[][];
            rowCount: number;
        }
    >;
};

export type ProjectsHookResult = {
    projects: ProjectSummary[];
    loading: boolean;
    error: string | null;
    refresh: () => Promise<unknown> | void;
};

export type DirtyStateApi = {
    isDirty: boolean;
    markSaved: (workspace: SaveProjectRequest["workspace"]) => void;
    markLoaded: (workspace: SaveProjectRequest["workspace"]) => void;
    clearSavedBaseline: () => void;
};

export type ProjectSessionApi = {
    projectId: string | null;
    currentProjectName: string;
    loadingProject: boolean;
    isSavingProject: boolean;
    lastSavedAt: string | null;
    saveError: string | null;
    projectsOpen: boolean;
    setProjectsOpen: React.Dispatch<React.SetStateAction<boolean>>;
    confirmSwitchOpen: boolean;
    saveAsOpen: boolean;
    renameOpen: boolean;
    renamingProject: ProjectSummary | null;
    projectModalBusy: boolean;
    setSaveAsOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setRenameOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setRenamingProject: React.Dispatch<React.SetStateAction<ProjectSummary | null>>;
    saveProject: () => Promise<boolean>;
    saveAsProject: (title: string) => Promise<boolean>;
    renameProject: (title: string) => Promise<boolean>;
    archiveProject: (projectId: string) => Promise<void>;
    startBlankProject: () => void;
    requestOpenProject: (projectId: string) => void;
    handleSaveAndContinue: () => Promise<void>;
    handleDiscardAndContinue: () => void;
    cancelPendingSwitch: () => void;
    syncTerminalFiles: (sessionId: string) => Promise<boolean>;
};
export type ViewportApi = {
    isDesktop: boolean;
    editorHeight: number;
};

export type RunnerApi = {
    onRunProject: (args: any) => Promise<RunResult>;
};

export type WorkspaceHookApi = {
    state: any;
    derived: any;
    actions: any;
};

export type LoadProjectResponse = ProjectResponse;
export type PersistProjectResult = { ok: true; data: any } | { ok: false };

export type UseIdeProjectSessionArgs = {
    title: string;
    projectTitle?: string | null;
    projectDescription?: string | null;
    projectScope?: ProjectScopeInput;
    initialProjectId?: string | null;
    /** Controls browser-local project/session metadata; cloud persistence is unaffected. */
    draftStorageMode?: FullIDEProps["draftStorageMode"];
    /** V6-only browser tab scope for project metadata. */
    v6DraftTabId?: string | null;
    v6InheritedDraftTabId?: string | null;
    access: FullIDEProps["access"];
    loginHref: string;
    billingHref: string;
    routerPush: (href: string) => void;
    language: WorkspaceLanguage;
    sqlDialect: SqlDialect;
    currentWorkspace: SaveProjectRequest["workspace"] | null;
    /** True only after the browser draft has finished hydrating. */
    workspaceHydrated?: boolean;
    nodes: any[];
    activeFile: any | null;
    entryFile: any | null;
    replaceWorkspace: (ws: SaveProjectRequest["workspace"]) => void;
    resetWorkspaceForLanguage?: (language: WorkspaceLanguage) => void;
    markLoaded: DirtyStateApi["markLoaded"];
    markSaved: DirtyStateApi["markSaved"];
    clearSavedBaseline: DirtyStateApi["clearSavedBaseline"];
    isDirty: boolean;
    actorKey: string;
    setToast: (toast: ToastState) => void;
    refreshProjects: ProjectsHookResult["refresh"];
};
