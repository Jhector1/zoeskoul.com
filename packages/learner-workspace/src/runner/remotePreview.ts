export type RemoteWebPreviewState =
    | "starting"
    | "ready"
    | "syncing"
    | "paused"
    | "error";

export type RemoteWebPreviewRoute = Readonly<{
    path: string;
    label: string;
    /** A display pattern, never a literal iframe navigation target. */
    parameterized?: true;
}>;

const CONCRETE_PAGE = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;
const TEMPLATE_PARAM = /^:[A-Za-z][A-Za-z0-9_]{0,47}$/;
const TEMPLATE_STATIC = /^[a-z][a-z0-9-]{0,47}$/;

export function isPreviewRouteTemplate(route: RemoteWebPreviewRoute): boolean {
    if (route.parameterized !== true || !route.path.startsWith("/") || route.path.length > 512) return false;
    const segments = route.path.slice(1).split("/");
    return segments.some(segment => TEMPLATE_PARAM.test(segment) || segment === "*") &&
        segments.every((segment, index) => TEMPLATE_STATIC.test(segment) || TEMPLATE_PARAM.test(segment) ||
            (segment === "*" && index === segments.length - 1));
}

/** Catalog membership is a navigation hint only, never authorization. Keep
 * placeholders out of the iframe and accept concrete URLs under a known pattern. */
export function matchesPreviewRoute(item: RemoteWebPreviewRoute, route: string): boolean {
    if (!item.parameterized) return item.path === route;
    if (!isPreviewRouteTemplate(item) || route.length > 512 || !CONCRETE_PAGE.test(route) ||
        /^\/api(?:\/|$)/i.test(route) || route.startsWith("/__")) return false;
    const pattern = item.path.slice(1).split("/");
    const segments = route === "/" ? [] : route.slice(1).split("/");
    for (let i = 0; i < pattern.length; i++) {
        const part = pattern[i]!;
        if (part === "*") return true;
        if (segments[i] === undefined || (!TEMPLATE_PARAM.test(part) && part !== segments[i])) return false;
    }
    return pattern.length === segments.length;
}

export function canNavigatePreviewRoute(routes: readonly RemoteWebPreviewRoute[], route: string): boolean {
    return routes.some(item => matchesPreviewRoute(item, route));
}
/** Search by the full route pattern, label, or a real parameterized URL.
 * The synthesized entry is a concrete URL, never a guessed parameter value. */
export function searchPreviewRoutes(routes: readonly RemoteWebPreviewRoute[], input: string): readonly RemoteWebPreviewRoute[] {
    const typedRoute = input.trim();
    const query = typedRoute.toLowerCase();
    const matching = routes.filter(item => !query || item.path.toLowerCase().includes(query) ||
        item.label.toLowerCase().includes(query) || matchesPreviewRoute(item, typedRoute));
    return typedRoute && !routes.some(item => !item.parameterized && item.path === typedRoute) &&
        canNavigatePreviewRoute(routes, typedRoute)
        ? [{path: typedRoute, label: "Open page"}, ...matching] : matching;
}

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
