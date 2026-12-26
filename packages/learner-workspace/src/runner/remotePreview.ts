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

// Serialized into the isolated document as well. Keep this predicate standalone.
export function validPreviewAddress(route:unknown):route is string {
    if(typeof route!=="string" || route.length>512 || !route.startsWith("/") ||
        /[\x00-\x20\x7f\\<>"`]/.test(route) || /%(?![a-f0-9]{2})/i.test(route))return false;
    const path=route.split(/[?#]/,1)[0]!;
    if(path==="/")return true;
    try {
        const parts=path.slice(1).split("/");
        if(parts.at(-1)==="")parts.pop();
        return parts.every((part,i)=>{
            if(!/^(?:[a-zA-Z0-9_.~-]|%[a-fA-F0-9]{2})+$/.test(part))return false;
            const value=decodeURIComponent(part);
            return value!=="." && value!==".." && !/[\x00-\x1f\x7f/\\]|%[0-9a-f]{2}/i.test(value) &&
                (i!==0 || !/^(?:api$|__|_zoebuild|\.well-known$)/i.test(value));
        });
    }catch{return false;}
}

const TEMPLATE_PARAM = /^:([A-Za-z_][A-Za-z0-9_]*)(\?)?$/;
const TEMPLATE_STATIC = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
function parameter(part:string) {
    const match=TEMPLATE_PARAM.exec(part);
    return part==="*"?{name:"_splat",optional:true,splat:true}:
        match?{name:match[1]!,optional:!!match[2],splat:false}:null;
}
export function isPreviewRouteTemplate(route: RemoteWebPreviewRoute): boolean {
    if (route.parameterized !== true || !route.path.startsWith("/") || route.path.length > 512) return false;
    const segments = route.path.slice(1).split("/");
    return segments.some(segment => parameter(segment)) &&
        segments.every((segment, index) => TEMPLATE_STATIC.test(segment) || TEMPLATE_PARAM.test(segment) ||
            (segment === "*" && index === segments.length - 1));
}
export function previewRouteLabel(item:RemoteWebPreviewRoute){
    return item.path.split("/").map(part=>{
        const p=parameter(part);
        return !p?part:p.splat?"[..._splat]":p.optional?`[[${p.name}]]`:`[${p.name}]`;
    }).join("/");
}
export function previewParameters(item:RemoteWebPreviewRoute){
    return item.path.split("/").flatMap((part,index)=>{
        const p=parameter(part);
        return p?[{...p,index}]:[];
    });
}
export function resolvePreviewTemplate(item:RemoteWebPreviewRoute,values:Record<number,string>,suffix=""){
    if(!isPreviewRouteTemplate(item)||suffix&&!/^[?#]/.test(suffix))return null;
    const parts=item.path.split("/");
    try{
        for(const p of previewParameters(item)){
            const value=values[p.index]??"";
            if(!p.optional&&!value)return null;
            parts[p.index]=(p.splat?value.split("/"):[value]).map(v=>encodeURIComponent(v)
                .replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16))).join("/");
        }
    }catch{return null;}
    const address="/"+parts.filter(Boolean).join("/")+suffix;
    return matchesPreviewRoute(item,address)?address:null;
}

/** Track reachable positions so adjacent optional parameters do not require
 * exponential backtracking or swallow a required static suffix. */
export function matchesPreviewRoute(item: RemoteWebPreviewRoute, route: string): boolean {
    if (!validPreviewAddress(route))return false;
    const path=route.split(/[?#]/,1)[0]!.replace(/\/$/,"")||"/";
    if (!item.parameterized) return item.path === path;
    if (!isPreviewRouteTemplate(item))return false;
    const segments = path === "/" ? [] : path.slice(1).split("/");
    let offsets=new Set([0]);
    for(const part of item.path.slice(1).split("/")){
        if(part==="*")return offsets.size>0;
        const p=parameter(part),next=new Set<number>();
        for(const i of offsets){
            if(p?.optional)next.add(i);
            if(i<segments.length&&(p||part===segments[i]))next.add(i+1);
        }
        offsets=next;
    }
    return offsets.has(segments.length);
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
        previewRouteLabel(item).toLowerCase().includes(query) || item.label.toLowerCase().includes(query) || matchesPreviewRoute(item, typedRoute));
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
