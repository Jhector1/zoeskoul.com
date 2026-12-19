export type RemoteWebPreviewState =
    | "starting"
    | "ready"
    | "syncing"
    | "error";

export type RemoteWebPreviewRoute = Readonly<{ path: string; label: string }>;
export type RemoteWebPreviewTimingKind = "cold" | "restart" | "reuse" | "reopen" | "navigation" | "refresh";
export type RemoteWebPreviewTimingEvent = Readonly<{
    stage: "document_response" | "stylesheet_delivery" | "javascript_delivery" |
        "document_to_rendered" | "intent_to_rendered";
    kind: RemoteWebPreviewTimingKind;
    outcome: "ok" | "unavailable";
    durationMs?: number;
}>;

export type RemoteWebPreviewDescriptor = Readonly<{
    /** Registered project pages, never inferred from the currently rendered DOM. */
    routes?: readonly RemoteWebPreviewRoute[];
    /** Same-origin app proxy URL. Never expose a runner origin or host port. */
    src: string | null;
    title?: string;
    state: RemoteWebPreviewState;
    message?: string | null;
    revision: number;
    /** Explicit private initial-workspace state; never infer it from revision 0. */
    initialApplication?: true;
    /** Optional ZoeBuild mode; generic remote preview consumers are unchanged. */
    runtimeMode?: "native" | "fallback";
    hmrConnection?: "connecting" | "live" | "reconnecting" | "disabled";
    /** Native document evidence. `hydrated` requires a mounted React client;
     * `interactive` additionally requires a trusted event on a React-bound
     * control. Neither value is inferred from HTTP delivery or the HMR socket. */
    applicationRuntime?: "loading" | "hydrated" | "interactive";
    onRetry?: (() => void) | null;
    /** Explicitly release this preview only; never delete the saved project. */
    onStopPreview?: (() => void) | null;
    /** Native preview admission is waiting, not a running application. */
    waitingForCapacity?: true;
    /** Verified startup milestone, never inferred from elapsed time. */
    startupProgress?: number;
    onCancelWaiting?: (() => void) | null;
    /** Optional explicit action label for the same preview control. */
    retryLabel?: string;
    /** Numeric-only browser diagnostics. No project, capability, URL, or user
     * identity may be attached to this callback. */
    observability?: Readonly<{
        kind: Exclude<RemoteWebPreviewTimingKind, "navigation" | "refresh">;
        intentStartedAt: number;
        onTiming(event: RemoteWebPreviewTimingEvent): void;
    }>;
}>;
