import type { FileEntry, RunResult } from "@zoeskoul/learner-workspace/lib/code/types";
import type {
    WorkspaceLanguage,
    SqlDialect,
    TerminalEvidence,
} from "@zoeskoul/learner-workspace/contracts/practiceTypes";
import { CodeRunnerRuntime } from "@zoeskoul/learner-workspace/runner/runtime";
import { InteractiveLanguage } from "@zoeskoul/code-contracts";
import type { BinaryFileContent, BinaryFileDelivery, WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { SqlPaneOptions } from "@zoeskoul/learner-workspace/runner/components/sql/results-pane/index";
import type { ToolRunnerPanePolicy } from "@zoeskoul/curriculum-contracts";

export type TerminalDock = "bottom" | "right";
export type EditorSplitPlacement = "left" | "right";

export type SplitEditorPane = {
    placement: EditorSplitPlacement;
    fileId: string;
    fileName: string;
    editorLanguage: string;
    code: string;
    binary?: BinaryFileContent | import("../lib/ide/workspaceFileContent").WorkspaceBinaryMetadata | null;
    delivery?: BinaryFileDelivery;
    onChangeCode: (code: string) => void;
    readOnly?: boolean;
};

export type TermLine =
    | { type: "sys"; text: string; runId?: number }
    | { type: "out"; text: string; runId?: number }
    | { type: "in"; text: string; runId?: number }
    | { type: "err"; text: string; runId?: number };

export type OnRunArgs =
    | {
    language: InteractiveLanguage;
    code: string;
    stdin: string;
    entry?: string;
    files?: FileEntry[];
    captureWorkspace?: boolean;
    signal?: AbortSignal;
}
    | {
    language: "sql";
    code: string;
    stdin?: string;
    sqlDialect: SqlDialect;
    sqlSchemaSql?: string;
    sqlSeedSql?: string;
    setupSql?: string;
    datasetId?: string;
    sqlResultShape?: "table";
    sqlPaneOptions?: SqlPaneOptions;
    signal?: AbortSignal;
};

export type OnRun = (args: OnRunArgs) => Promise<RunResult>;

export type ControlledProps = {
    language: WorkspaceLanguage;
    onChangeLanguage: (l: WorkspaceLanguage) => void;

    code: string;
    onChangeCode: (code: string) => void;

    sqlDialect?: SqlDialect;
    onChangeSqlDialect?: (d: SqlDialect) => void;

    terminalDock?: TerminalDock;
    onChangeTerminalDock?: (d: TerminalDock) => void;
};

export type UncontrolledProps = {
    initialLanguage?: WorkspaceLanguage;
    initialCode?: string;

    initialSqlDialect?: SqlDialect;

    initialTerminalDock?: TerminalDock;
    initialTerminalSize?: number;
};

export type CodeRunnerFrame = "card" | "plain";

export type RunnerState =
    | "idle"
    | "starting"
    | "running"
    | "awaiting_input"
    | "canceling";

type BeforeRunFn = () => void | Promise<void>;

export type CommonProps = {
    runtime?: CodeRunnerRuntime;
    language?: WorkspaceLanguage;
    editorLanguage?: string;
    code?: string;
    stdin?: string;
    isAuthenticated?: boolean;

    title?: string;
    height?: number | "auto";
    frame?: CodeRunnerFrame;
    className?: string;
    hintMarkdown?: string;
    /** Local, non-interactive replacement content for the primary editor surface only. */
    editorOverlay?: import("react").ReactNode;
    /** Primary editor-specific toolbar (e.g. Markdown Preview / Code). */
    editorToolbar?: import("react").ReactNode;
    editorModelKey?: string;
    toolScopeKey?: string;
    exerciseStateKey?: string;
    workspace?: WorkspaceStateV2 | null;
    /**
     * One-shot command revision for replacing mounted Monaco model contents.
     * Routine controlled-code renders leave this undefined.
     */
    workspaceReplacementRevision?: string | number;
    /** Called after EditorPane applies this exact replacement revision. */
    onWorkspaceReplacementApplied?: (revision: string | number) => void;
    /** When off, CodeRunner/EditorPane must not use browser-local learner-state caches. */
    draftStorageMode?: "off" | "local";
    activeWorkspaceFileId?: string;
    /** Binary files bypass Monaco and use a capability-specific read-only preview. */
    activeBinaryFile?: {
        name: string;
        binary: BinaryFileContent | import("../lib/ide/workspaceFileContent").WorkspaceBinaryMetadata;
        delivery?: BinaryFileDelivery;
    } | null;
    /** Optional second editor group opened from a file or tab context menu. */
    splitEditor?: SplitEditorPane | null;
    onCloseSplitEditor?: () => void;
    /**
     * Increments whenever the learner explicitly selects a workspace file.
     * The file id alone cannot represent a second click on the active file.
     */
    workspaceFileSelectionVersion?: number;

    preserveCodeOnLanguageSwitch?: boolean;

    showHeaderBar?: boolean;
    showEditor?: boolean;
    showTerminal?: boolean;
    showHint?: boolean;

    fixedLanguage?: WorkspaceLanguage;
    allowedLanguages?: WorkspaceLanguage[];
    showLanguagePicker?: boolean;

    fixedSqlDialect?: SqlDialect;
    allowedSqlDialects?: SqlDialect[];
    showSqlDialectPicker?: boolean;

    sqlSchemaSql?: string;
    sqlSeedSql?: string;
    sqlSetupSql?: string;
    sqlDatasetId?: string;
    sqlResultShape?: "table";
    sqlPaneOptions?: SqlPaneOptions;
    runnerPaneOptions?: ToolRunnerPanePolicy;

    allowReset?: boolean;
    allowRun?: boolean;
    /** Makes editor and interactive terminal input read-only without disabling Run. */
    readOnly?: boolean;
    disabled?: boolean;

    resetTerminalOnRun?: boolean;

    fixedTerminalDock?: TerminalDock;

    showEditorThemeToggle?: boolean;
    showTerminalDockToggle?: boolean;
    showOpenTerminalButton?: boolean;
    showRestartTerminalButton?: boolean;
    onBeforeRun?: BeforeRunFn;
    onRun?: OnRun;
    onTerminalEvidenceChange?: (evidence: TerminalEvidence) => void;
    onTerminalSyncReady?: (sync: (() => Promise<boolean>) | null) => void;
};

export type CodeRunnerProps =
    | (CommonProps & ControlledProps)
    | (CommonProps & UncontrolledProps);

export function isControlled(
    p: CodeRunnerProps,
): p is CommonProps & ControlledProps {
    return (p as any).code !== undefined && typeof (p as any).onChangeCode === "function";
}
