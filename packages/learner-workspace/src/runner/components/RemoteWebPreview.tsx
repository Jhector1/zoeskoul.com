"use client";

import React, { useEffect, useId, useMemo, useRef, useState } from "react";

import type {
    RemoteWebPreviewDescriptor,
    RemoteWebPreviewTimingKind,
    RemoteWebPreviewRoute,
} from "@zoeskoul/learner-workspace/runner/remotePreview";
import { withPreviewDocumentRevision } from "../previewDocumentUrl";
import { previewRouteLabel,previewParameters,resolvePreviewTemplate,canNavigatePreviewRoute, isPreviewRouteTemplate, searchPreviewRoutes } from "../remotePreview";

type FrameIndex = 0 | 1;
const NAV_CHANNEL = "zoebuild.preview.navigation.v1";
const LOCAL_ORIGIN = "https://preview.invalid";
// The document route and Vite modules may take longer than fifteen seconds to
// load on a cold runner. Only begin the render-confirmation budget after the
// exact iframe document finishes loading; an HTTP error page still cannot
// attest that React rendered.
const PREVIEW_DOCUMENT_SLOW_NOTICE_MS = 20_000;
const PREVIEW_RENDER_CONFIRMATION_MS = 60_000;

/** Only accept routes relative to this preview's own opaque content root. */
function safePreviewRoute(input: unknown): string | null {
    if (typeof input !== "string" || input.length > 2048 ||
        !input.startsWith("/") || input.startsWith("//") ||
        /[\\\u0000-\u001f\u007f]/.test(input) ||
        /%(?:2e|2f|5c)/i.test(input)) return null;
    try {
        const route = new URL(input, LOCAL_ORIGIN);
        if (route.origin !== LOCAL_ORIGIN) return null;
        route.searchParams.delete("__zb_preview_revision");
        return `${route.pathname}${route.search}${route.hash}`;
    } catch {
        return null;
    }
}

function otherFrame(index: FrameIndex): FrameIndex {
    return index === 0 ? 1 : 0;
}

/** Shared route-only browser chrome. The opaque transport URL never enters it. */
export function PreviewAddressBar({routes,path,visibleUrl=path,disabled=false,hideCatchAll=false,onNavigate}: Readonly<{
    routes:readonly RemoteWebPreviewRoute[]; path:string; visibleUrl?:string;
    disabled?:boolean; hideCatchAll?:boolean; onNavigate:(route:string)=>void;
}>) {
    const id=useId();
    const [pickerOpen,setPickerOpen]=useState(false);
    const [pageSearch,setPageSearch]=useState("");
    const [highlight,setHighlight]=useState(-1);
    const [values,setValues]=useState<Record<number,string>>({});
    const query=pageSearch.trim().toLowerCase();
    const typedRoute=pageSearch.trim();
    const availableRoutes=searchPreviewRoutes(routes,typedRoute).filter(item=>!hideCatchAll || !item.parameterized || !item.path.endsWith("/*"));
    const template=routes.find(item=>item.parameterized&&previewRouteLabel(item)===typedRoute.split(/[?#]/,1)[0]);
    const concrete=template&&resolvePreviewTemplate(template,values,typedRoute.slice(previewRouteLabel(template).length));
    const index=highlight>=0 && highlight<availableRoutes.length ? highlight : -1;
    function select(item:RemoteWebPreviewRoute) {
        if(disabled)return;
        if(isPreviewRouteTemplate(item)) {
            // A template is a prompt for a real parameter, not a URL to load.
            setValues({});setPageSearch(previewRouteLabel(item)+(typedRoute.match(/[?#].*$/)?.[0]??""));setHighlight(-1);return;
        }
        if(!canNavigatePreviewRoute(routes,item.path))return;
        setPickerOpen(false);setPageSearch("");setHighlight(-1);onNavigate(item.path);
    }
    function open() {if(!pickerOpen){setValues({});setPageSearch("");setHighlight(-1);setPickerOpen(true);}}
    return <div className="relative min-w-0 flex-1" onBlur={event=>{
        if(!event.currentTarget.contains(event.relatedTarget as Node|null))setPickerOpen(false);
    }}>
        <input aria-label="Preview URL" role="combobox" aria-expanded={pickerOpen&&!disabled}
            aria-controls={id} aria-autocomplete="list" aria-activedescendant={pickerOpen&&index>=0?`${id}-${index}`:undefined}
            disabled={disabled} value={pickerOpen ? pageSearch : visibleUrl}
            placeholder="Search pages or enter route" onFocus={open} onClick={open}
            onChange={event=>{setPickerOpen(true);setPageSearch(event.target.value.slice(0,512));setHighlight(-1);}}
            onKeyDown={event=>{
                if(event.key==="Escape"){event.preventDefault();setPickerOpen(false);return;}
                if(event.key==="ArrowDown"||event.key==="ArrowUp"){
                    event.preventDefault();open();
                    if(availableRoutes.length)setHighlight(event.key==="ArrowDown"?(index+1)%availableRoutes.length:(index<0?availableRoutes.length-1:(index+availableRoutes.length-1)%availableRoutes.length));
                }
                if(event.key==="Enter"&&pickerOpen){
                    event.preventDefault();
                    if(template&&index<0){if(concrete)select({path:concrete,label:"Open"});return;}
                    const selected=availableRoutes[index]??availableRoutes.find(item=>item.path===pageSearch.trim() || item.label.toLowerCase()===query)??(availableRoutes.length===1?availableRoutes[0]:undefined);
                    if(selected)select(selected);
                }
            }} data-testid="remote-web-preview-url"
            className="w-full truncate rounded-md border border-neutral-200 bg-white px-2 py-1 font-mono text-[11px] text-neutral-600 outline-none focus:ring-1 focus:ring-neutral-400 disabled:opacity-60 dark:border-white/10 dark:bg-neutral-900 dark:text-white/70"/>
        {pickerOpen&&!disabled?<div id={id} role="listbox" aria-label="Available project pages"
            className="absolute left-0 right-0 top-full z-50 mt-1 max-h-56 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg dark:border-white/20 dark:bg-neutral-900">
            {template?<div className="grid gap-2 p-2 text-xs" onKeyDown={event=>{
                if(event.key==="Enter"){event.preventDefault();if(concrete)select({path:concrete,label:"Open"});}
            }}>
                <code className="break-all">{previewRouteLabel(template)}</code>
                {previewParameters(template).map(p=><label key={p.index}>{p.name}{p.optional?" (optional)":""}
                    <input className="w-full rounded border px-2 py-1" value={values[p.index]??""} maxLength={512}
                      placeholder={p.splat?"path/to/page":p.name} onChange={event=>setValues({...values,[p.index]:event.target.value})}/>
                </label>)}
                <button type="button" disabled={!concrete} onClick={()=>concrete&&select({path:concrete,label:"Open"})}>Open page</button>
            </div>:null}
            {!template&&availableRoutes.length===0?<div className="px-3 py-2 text-xs text-neutral-500">No matching pages</div>:null}
            {availableRoutes.map((item,i)=><button key={item.path} id={`${id}-${i}`} type="button" role="option"
                aria-selected={index>=0?i===index:path===item.path} onMouseDown={event=>event.preventDefault()}
                onClick={()=>select(item)} className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs text-neutral-700 hover:bg-neutral-100 dark:text-white/80 dark:hover:bg-neutral-800 ${i===index?"bg-neutral-100 dark:bg-neutral-800":""}`}>
                <span className="break-all">{path===item.path?"✓ ":""}{previewRouteLabel(item)}</span><span className="truncate text-neutral-400">{item.label}</span>
            </button>)}
        </div>:null}
    </div>;
}

export default function RemoteWebPreview(props: {
    preview: RemoteWebPreviewDescriptor;
}) {
    const { preview } = props;
    const [localRefresh, setLocalRefresh] = useState(0);
    // Changes the protected iframe document route without restarting Vite.
    const [directNavigationRevision, setDirectNavigationRevision] = useState(0);
    const [refreshPending, setRefreshPending] = useState(false);
    const [renderProblem, setRenderProblem] = useState<string | null>(null);
    const [loadedDocumentSrc, setLoadedDocumentSrc] = useState<string | null>(null);
    const [slowDocumentSrc, setSlowDocumentSrc] = useState<string | null>(null);
    const [navigationWarning, setNavigationWarning] = useState<string | null>(null);
    const [displayPath, setDisplayPath] = useState("/");
    const [routeSynced, setRouteSynced] = useState(false);
    const [pendingRoute, setPendingRoute] = useState<string | null>(null);
    const routeSyncedRef = useRef(false);
    const [canGoBack, setCanGoBack] = useState(false);
    const [canGoForward, setCanGoForward] = useState(false);
    const currentRouteRef = useRef("/");
    // Parent-owned route history is usable even if an injected bridge is absent.
    const routeHistoryRef = useRef<{routes: string[]; index: number}>({routes:["/"],index:0});
    const lastBaseRef = useRef(preview.src);
    const frameRefs = useRef<[HTMLIFrameElement | null, HTMLIFrameElement | null]>([null, null]);
    // One automatic recovery per confirmed-live preview lifecycle. A broken
    // runner must never trigger an unbounded cancel/start/retry loop.
    const automaticExpiryRecoveryRef = useRef(0);
    const nextDocumentKindRef = useRef<RemoteWebPreviewTimingKind>(
        preview.observability?.kind ?? "cold",
    );
    const documentTimingRef = useRef<{
        src: string;
        startedAt: number;
        kind: RemoteWebPreviewTimingKind;
    } | null>(null);
    const reportedTimingSrcRef = useRef<string | null>(null);

    const iframeSrc = useMemo(() => {
        if (!preview.src) return null;
        const sameSession = lastBaseRef.current === preview.src;
        return withPreviewDocumentRevision(preview.src, preview.revision + localRefresh + directNavigationRevision,
            sameSession ? currentRouteRef.current : "/");
    }, [localRefresh, directNavigationRevision, preview.revision, preview.src]);

    useEffect(() => {
        lastBaseRef.current = preview.src;
        currentRouteRef.current = "/";
        routeHistoryRef.current = {routes:["/"],index:0};
        setDirectNavigationRevision(0);
        setDisplayPath("/");
        setRouteSynced(false);
        routeSyncedRef.current = false;
        setPendingRoute(null);
        setCanGoBack(false);
        setCanGoForward(false);
        setRefreshPending(false);
        setRenderProblem(null);
        setLoadedDocumentSrc(null);
        setSlowDocumentSrc(null);
        setNavigationWarning(null);
        nextDocumentKindRef.current = preview.observability?.kind ?? "cold";
        documentTimingRef.current = null;
        reportedTimingSrcRef.current = null;
    }, [preview.src]);

    useEffect(() => {
        if (!iframeSrc || documentTimingRef.current?.src === iframeSrc) return;
        documentTimingRef.current = {
            src: iframeSrc,
            startedAt: performance.now(),
            kind: nextDocumentKindRef.current,
        };
    }, [iframeSrc]);

    const [frameSources, setFrameSources] = useState<
        [string | null, string | null]
    >([null, null]);
    const [activeFrame, setActiveFrame] = useState<FrameIndex | null>(null);

    const activeSrc = activeFrame === null ? null : frameSources[activeFrame];

    // The runner validates Vite's HTML root during preview/start. Do not issue a
    // second HEAD/GET to the browser proxy as a preflight: the dynamic Next.js
    // path and method can 404 even while the runner's Vite session is healthy.
    // Mount the protected document once; only a matching rendered bridge state
    // may promote the frame. A document failure remains local to this session.
    useEffect(() => {
        if (!iframeSrc) {
            if (activeFrame === null) setFrameSources([null, null]);
            return;
        }
        if (activeSrc === iframeSrc) return;
        setRenderProblem(null);
        setFrameSources(current => {
            const target: FrameIndex = activeFrame === null ? 0 : otherFrame(activeFrame);
            if (current[target] === iframeSrc) return current;
            const next: [string | null, string | null] = [...current];
            next[target] = iframeSrc;
            return next;
        });
    }, [activeFrame, activeSrc, iframeSrc]);

    // A sandboxed iframe is never granted same-origin access. Frame promotion
    // requires a live DOM-ready attestation from the exact active revision.
    useEffect(() => {
        function onMessage(event: MessageEvent) {
            if (event.origin !== "null" || !preview.src) return;
            const frameIndex = frameRefs.current.findIndex(frame =>
                frame?.contentWindow === event.source);
            if (frameIndex < 0) return;
            const source = frameSources[frameIndex];
            if (!source) return;
            const data: unknown = event.data;
            if (!data || typeof data !== "object" || Array.isArray(data)) return;
            const value = data as Record<string, unknown>;
            if (value.channel !== NAV_CHANNEL) return;
            const expectedRevision = new URL(source, LOCAL_ORIGIN).searchParams.get("__zb_preview_revision");
            if (value.revision !== expectedRevision) return;
            if (value.type === "bootstrap") {
                // A bootstrap failure comes from the exact frame/revision but is
                // diagnostic only: it cannot promote a frame or assert a route.
                if (value.status === "failed" && typeof value.reason === "string" &&
                    ["script-missing", "configuration-missing", "script-address-invalid",
                     "document-root-invalid", "document-route-invalid", "document-route-restore-failed"].includes(value.reason) && source === iframeSrc) {
                    setNavigationWarning(`Preview navigation unavailable (${value.reason}).`);
                    if (value.reason === "document-route-restore-failed") {
                        // Diagnostic only; never treat a failed bridge as proof of a rendered page.
                        setRenderProblem("Browser refused to restore the sandboxed preview route. Check the browser Console.");
                    }
                }
                if (value.status === "installed" && value.basePath === preview.src && source === iframeSrc) {
                    setNavigationWarning(null);
                }
                return;
            }
            if (value.type !== "state" || value.basePath !== preview.src ||
                typeof value.rendered !== "boolean" || typeof value.canGoBack !== "boolean" ||
                typeof value.canGoForward !== "boolean") return;
            const route = safePreviewRoute(value.route);
            if (!route) return;
            const candidate = source === iframeSrc;
            // An old, still-visible frame must never overwrite a newer route request.
            if (!candidate) return;
            // Only a rendered React root can confirm the active document.
            if (!value.rendered) return;
            reportRenderedTiming(value, source);
            automaticExpiryRecoveryRef.current = 0;
            if (frameIndex !== activeFrame) activateFrame(frameIndex as FrameIndex, source);
            setRenderProblem(null);
            setNavigationWarning(null);
            rememberRoute(route);
            currentRouteRef.current = route;
            setDisplayPath(route);
            setRouteSynced(true);
            routeSyncedRef.current = true;
            setPendingRoute(current => current && current !== route ? current : null);
            // Parent route history includes picker navigation, which a newly
            // loaded iframe's own history cannot know about.
            setCanGoBack(routeHistoryRef.current.index > 0);
            setCanGoForward(routeHistoryRef.current.index < routeHistoryRef.current.routes.length - 1);
        }
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, [activeFrame, frameSources, iframeSrc, preview.src]);

    // Probe the staging iframe after loading, and again on a bounded cadence.
    // The iframe stays hidden until its React root has actually rendered.
    useEffect(() => {
        if (!iframeSrc) return;
        const candidates = frameSources.map((source, index) =>
            source === iframeSrc ? index as FrameIndex : null).filter((value): value is FrameIndex => value !== null);
        if (!candidates.length) return;
        // Keep probing during a cold asset load and its subsequent render
        // confirmation. The bridge also reports on mutations when available.
        let remaining = 180;
        const probe = () => {
            for (const index of candidates) frameRefs.current[index]?.contentWindow?.postMessage(
                {channel: NAV_CHANNEL, type: "command", action: "probe"}, "*");
        };
        probe();
        const timer = window.setInterval(() => {
            if (activeSrc === iframeSrc || --remaining <= 0) {window.clearInterval(timer);return;}
            probe();
        }, 400);
        return () => window.clearInterval(timer);
    }, [activeSrc, frameSources, iframeSrc]);

    // A sandboxed iframe also emits onLoad for a 404 HTML page. After that
    // load, verify ONLY the document's status via the authenticated same-origin
    // HEAD gateway (no second HTML transfer). A confirmed runner-missing
    // session can recover immediately; slow React modules or missing render
    // attestation must NOT be mistaken for an expired runner.
    useEffect(() => {
        if (!iframeSrc || activeSrc === iframeSrc ||
            loadedDocumentSrc !== iframeSrc || !preview.onRetry ||
            preview.state !== "ready") return;
        const controller = new AbortController();
        const timer = window.setTimeout(() => {
            void fetch(iframeSrc, {
                method: "HEAD", cache: "no-store", credentials: "same-origin",
                signal: controller.signal,
            }).then(response => {
                if (controller.signal.aborted) return;
                if (![404, 410].includes(response.status) ||
                    response.headers.get("x-zoebuild-preview-failure") !== "runner-http-404") return;
                if (automaticExpiryRecoveryRef.current >= 1) {
                    setRenderProblem("The preview worker became unavailable again. Retry to start a new preview.");
                    return;
                }
                automaticExpiryRecoveryRef.current += 1;
                preview.onRetry?.();
            }).catch(() => {
                // An unreachable HEAD is not proof of expiry. Preserve the
                // current frame and let normal render confirmation finish.
            });
        }, 500);
        return () => { window.clearTimeout(timer); controller.abort(); };
    }, [iframeSrc, activeSrc, loadedDocumentSrc, preview.onRetry, preview.state]);

    // A slow *network/document load* is not a failed React render. The old
    // mount-based 15s timer routinely fired before the document and Vite
    // modules finished loading, then showed a false "Preview not rendered".
    // Keep the late rendered acknowledgement authoritative at all times.
    useEffect(() => {
        if (!iframeSrc || activeSrc === iframeSrc || !frameSources.includes(iframeSrc)) return;
        const timer = window.setTimeout(() => setSlowDocumentSrc(iframeSrc),
            PREVIEW_DOCUMENT_SLOW_NOTICE_MS);
        return () => window.clearTimeout(timer);
    }, [activeSrc, frameSources, iframeSrc]);

    // An iframe load event also fires for HTTP error pages. A loaded document
    // still must supply the exact revision's rendered React-root attestation.
    // Give the loaded document a separate bounded render budget; NEVER infer
    // readiness from onLoad, a successful HTTP response, or a time budget.
    useEffect(() => {
        if (!iframeSrc || activeSrc === iframeSrc ||
            loadedDocumentSrc !== iframeSrc || !frameSources.includes(iframeSrc)) return;
        const timer = window.setTimeout(() => {
            setRenderProblem(current => current ??
                "Preview document loaded but did not confirm a rendered React page. Check Network and Console.");
            setRefreshPending(false);
        }, PREVIEW_RENDER_CONFIRMATION_MS);
        return () => window.clearTimeout(timer);
    }, [activeSrc, frameSources, iframeSrc, loadedDocumentSrc]);

    function rememberRoute(route: string) {
        const history = routeHistoryRef.current;
        if (history.routes[history.index] !== route) {
            history.routes = [...history.routes.slice(0, history.index + 1), route].slice(-40);
            history.index = history.routes.length - 1;
        }
        setCanGoBack(history.index > 0);
        setCanGoForward(history.index < history.routes.length - 1);
    }

    function navigateDocument(route: string, historyAction: "push" | "back" | "forward" = "push") {
        if (!preview.src || !canNavigatePreviewRoute(projectRoutes, route)) return;
        if (historyAction === "push") rememberRoute(route);
        currentRouteRef.current = route;
        setPendingRoute(route);
        setDisplayPath(route); // known requested URL, not an iframe-render attestation
        routeSyncedRef.current = false;
        setRouteSynced(false);
        setNavigationWarning(null);
        setRenderProblem(null);
        nextDocumentKindRef.current = "navigation";
        setDirectNavigationRevision(value => value + 1);
    }

    function sendNavigation(action: "back" | "forward") {
        const history = routeHistoryRef.current;
        const nextIndex = history.index + (action === "back" ? -1 : 1);
        if (nextIndex < 0 || nextIndex >= history.routes.length) return;
        history.index = nextIndex;
        setCanGoBack(history.index > 0);
        setCanGoForward(history.index < history.routes.length - 1);
        // Navigate within the same isolated Vite session; no bridge ack required.
        navigateDocument(history.routes[nextIndex]!, action);
    }

    const projectRoutes = (preview.routes?.length ? preview.routes : [{path:"/",label:"Home"}])
        .filter(item => item.parameterized ? isPreviewRouteTemplate(item) : safePreviewRoute(item.path) === item.path);
    function openRoute(route: string) {
        if (!canNavigatePreviewRoute(projectRoutes, route) || !preview.src || preview.state !== "ready") return;
        if (route !== currentRouteRef.current || activeFrame === null) navigateDocument(route);
    }

    useEffect(() => {
        if (!pendingRoute) return;
        const timer = window.setTimeout(() => setPendingRoute(null), 6000);
        return () => window.clearTimeout(timer);
    }, [pendingRoute]);

    function refreshOrCancel() {
        // A real runner/auth error must use the controller's retry path, not a
        // document-only reload, even when a stale iframe warning also exists.
        if (preview.state === "error") {
            preview.onRetry?.();
            return;
        }
        if (refreshPending) {
            // Restoring the prior revision aborts the pending preflight and
            // keeps the last visible iframe intact. It does NOT stop Vite.
            setLocalRefresh((value) => Math.max(0, value - 1));
            // Unmount the hidden loading iframe as well as aborting its preflight.
            // The active, previously loaded frame remains mounted and visible.
            if (activeFrame !== null) {
                const pendingFrame = otherFrame(activeFrame);
                setFrameSources((current) => {
                    if (current[pendingFrame] === null) return current;
                    const next: [string | null, string | null] = [...current];
                    next[pendingFrame] = null;
                    return next;
                });
            }
            setRefreshPending(false);
            return;
        }
        if ((renderProblem || (slowDocumentSrc === iframeSrc && activeFrame === null)) &&
            activeFrame === null) {
            setRenderProblem(null);
            setSlowDocumentSrc(null);
            setLoadedDocumentSrc(null);
            nextDocumentKindRef.current = "refresh";
            setLocalRefresh(value => value + 1); // same Vite session
            return;
        }
        if (!iframeSrc || activeFrame === null) return;
        setRefreshPending(true);
        nextDocumentKindRef.current = "refresh";
        setLocalRefresh((value) => value + 1);
    }

    function reportRenderedTiming(value: Record<string, unknown>, source: string) {
        const observer = preview.observability?.onTiming;
        const current = documentTimingRef.current;
        if (!observer || !current || current.src !== source || reportedTimingSrcRef.current === source) return;
        reportedTimingSrcRef.current = source;
        const supplied = value.timing && typeof value.timing === "object" && !Array.isArray(value.timing)
            ? value.timing as Record<string, unknown> : {};
        const duration = (name: string) => {
            const raw = supplied[name];
            return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 86_400_000
                ? Math.round(raw * 10) / 10 : undefined;
        };
        const emit = (stage: "document_response" | "stylesheet_delivery" | "javascript_delivery" |
            "document_to_rendered", durationMs: number | undefined) => {
            try {
                observer(durationMs === undefined
                    ? {stage, kind:current.kind, outcome:"unavailable"}
                    : {stage, kind:current.kind, outcome:"ok", durationMs});
            } catch {
                // Diagnostics cannot affect frame promotion or navigation.
            }
        };
        emit("document_response", duration("documentResponseMs"));
        emit("stylesheet_delivery", duration("stylesheetDeliveryMs"));
        emit("javascript_delivery", duration("javascriptDeliveryMs"));
        emit("document_to_rendered", duration("renderedMs"));
        const intentStartedAt = current.kind === "navigation" || current.kind === "refresh"
            ? current.startedAt : preview.observability.intentStartedAt;
        const intentDuration = performance.now() - intentStartedAt;
        try {
            observer(Number.isFinite(intentDuration) && intentDuration >= 0
                ? {stage:"intent_to_rendered",kind:current.kind,outcome:"ok",durationMs:intentDuration}
                : {stage:"intent_to_rendered",kind:current.kind,outcome:"unavailable"});
        } catch {
            // Diagnostics cannot affect frame promotion or navigation.
        }
    }

    const documentIsSlow = Boolean(iframeSrc && activeSrc !== iframeSrc &&
        frameSources.includes(iframeSrc) && slowDocumentSrc === iframeSrc);
    const statusLabel =
        preview.initialApplication && !preview.src ? "Initial application" :
        preview.state === "error" ? "Preview unavailable" :
        renderProblem ? "Preview not rendered" :
        navigationWarning ? "Route not verified" :
        preview.state === "starting" ? "Starting preview…" :
        preview.state === "syncing" ? "Updating preview…" :
        activeFrame === null && documentIsSlow ? "Still loading preview…" :
        activeFrame === null ? "Loading preview…" : "Live preview";
    // Server/runner errors take precedence over any stale document warning.
    // In particular, never hide a genuine Unauthorized response behind a
    // local render timeout or "still loading" notice.
    const statusMessage = preview.state === "error"
        ? preview.message ?? renderProblem
        : renderProblem ?? (documentIsSlow
            ? "The preview document is still loading; its React page has not yet been confirmed."
            : preview.message);
    const displayUrl = preview.src ? displayPath : statusLabel;
    const visibleUrl = preview.src
        ? pendingRoute ? `${pendingRoute} (opening…)` :
          (routeSynced || activeFrame !== null ? displayUrl : "Checking page…")
        : displayUrl;

    function onDocumentLoad(index: FrameIndex, src: string) {
        if (src !== iframeSrc || frameSources[index] !== src) return;
        setLoadedDocumentSrc(src);
        // An iframe load event also fires for HTTP error pages. It must never
        // promote a frame or claim React rendered; request a route attestation.
        frameRefs.current[index]?.contentWindow?.postMessage(
            {channel: NAV_CHANNEL, type: "command", action: "probe"}, "*");
    }

    function activateFrame(index: FrameIndex, src: string) {
        if (src !== iframeSrc) return;
        setActiveFrame(index);
        setRefreshPending(false);
        setCanGoBack(routeHistoryRef.current.index > 0);
        setCanGoForward(routeHistoryRef.current.index < routeHistoryRef.current.routes.length - 1);
        setFrameSources((current) => {
            if (current[index] !== src) return current;
            const previous = otherFrame(index);
            if (current[previous] === null) return current;
            const next: [string | null, string | null] = [...current];
            next[previous] = null;
            return next;
        });
    }

    const showStatusSurface = preview.state === "error" || activeFrame === null;
    const buttonClass = "inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-sm font-bold text-neutral-600 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-neutral-900 dark:text-white/70 dark:hover:bg-neutral-800";

    return (
        <div className="flex h-full min-h-0 flex-col bg-white dark:bg-black/40"
            data-remote-web-preview data-preview-state={preview.state}>
            <div className="flex shrink-0 items-center gap-2 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5 dark:border-white/10 dark:bg-neutral-950">
                <button type="button" aria-label="Preview back" title="Back"
                    onClick={() => sendNavigation("back")}
                    disabled={!canGoBack || preview.state === "error"}
                    className={buttonClass}>←</button>
                <button type="button" aria-label="Preview forward" title="Forward"
                    onClick={() => sendNavigation("forward")}
                    disabled={!canGoForward || preview.state === "error"}
                    className={buttonClass}>→</button>
                <button type="button"
                    aria-label={refreshPending ? "Cancel preview refresh" :
                        preview.state === "error" ? "Retry browser preview" : "Refresh browser preview"}
                    title={refreshPending ? "Cancel refresh" : preview.state === "error" ? "Retry" : "Refresh"}
                    onClick={refreshOrCancel}
                    disabled={!refreshPending && !iframeSrc && preview.state !== "error" && !renderProblem && !documentIsSlow}
                    className={buttonClass}>
                    {refreshPending ? "×" : "↻"}
                </button>
                <PreviewAddressBar routes={projectRoutes} path={displayPath} visibleUrl={visibleUrl}
                    disabled={preview.state !== "ready" || activeFrame === null} onNavigate={openRoute}/>
                <span className={`flex shrink-0 items-center gap-1 text-[11px] font-semibold ${preview.state === "error" ? "text-red-600 dark:text-red-400" : preview.runtimeMode === "fallback" ? "text-amber-700 dark:text-amber-400" : "text-neutral-500 dark:text-white/55"}`}
                    aria-live="polite" title={preview.runtimeMode === "fallback" ? `Immutable snapshot (no HMR). ${statusLabel}` : statusLabel}>
                    {preview.runtimeMode ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current"/> : null}
                    {preview.runtimeMode === "fallback" ? (preview.state === "error" ? "Fallback error" : "Fallback") : preview.runtimeMode === "native" ? (preview.state === "error" ? "Preview error" : "Connecting") : statusLabel}</span>
            </div>
            <div className="relative min-h-0 flex-1 overflow-hidden bg-white">
                {frameSources.map((src, rawIndex) => {
                    if (!src) return null;
                    const index = rawIndex as FrameIndex;
                    const isActive = preview.state !== "error" && index === activeFrame;
                    return (
                        <iframe key={index} title={preview.title ?? "Web preview"} src={src}
                            ref={(node) => { frameRefs.current[index] = node; }}
                            sandbox="allow-scripts allow-forms allow-modals"
                            data-remote-web-preview-frame
                            data-preview-frame-active={isActive ? "true" : "false"}
                            aria-hidden={!isActive}
                            onLoad={() => onDocumentLoad(index, src)}
                            className={["absolute inset-0 h-full w-full border-0 bg-white",
                                isActive ? "z-10 opacity-100" : "pointer-events-none z-0 opacity-0"].join(" ")}
                            style={{colorScheme:"light",backgroundColor:"#ffffff"}} />
                    );
                })}
                {showStatusSurface ? (
                    <div className="absolute inset-0 z-20 flex h-full min-h-[240px] items-center justify-center bg-white p-6 text-center dark:bg-black/30"
                        role={preview.state === "error" ? "alert" : "status"}>
                        <div className="max-w-md">
                            <strong className="block text-sm text-neutral-800 dark:text-white/85">{statusLabel}</strong>
                            {statusMessage ? <p className="mt-2 text-xs leading-5 text-neutral-500 dark:text-white/55">{statusMessage}</p> : null}
                            {(renderProblem || documentIsSlow || (preview.state === "error" && preview.onRetry)) ? (
                                <button type="button" className="mt-3 rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50 dark:border-white/10 dark:bg-neutral-900 dark:text-white/75"
                                    onClick={refreshOrCancel}>{preview.state === "error" ? "Retry preview" : "Retry document"}</button>
                            ) : null}
                        </div>
                    </div>
                ) : null}
            </div>
        </div>
    );
}
