import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {createWorkspacePathResolver} from "@zoeskoul/learner-workspace/ide/fsTree";
import type { WorkspaceSyncEntry } from "@zoeskoul/code-contracts";
import { canNavigatePreviewRoute, type RemoteWebPreviewRoute } from "@zoeskoul/learner-workspace/runner/remotePreview";

/**
 * Public navigation hints for saved TanStack Start file routes. The live router
 * remains authoritative. Concrete hints must be explicitly present in saved source
 * and match a registered route pattern; never fabricate parameter values.
 */
const PUBLIC_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const GROUP = /^\([a-zA-Z0-9_-]+\)$/;
const OPTIONAL = /^\{-\$([A-Za-z_][A-Za-z0-9_]*)\}$/;
const PARAM_SEGMENT = /^\$[A-Za-z_][A-Za-z0-9_]*$/;
const PATHLESS_SEGMENT = /^_[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const ROUTE_DECLARATION = /\bcreateFileRoute\s*\(\s*(["'`])([^"'`\r\n]{1,512})\1\s*\)/g;

type PageRoute = { url: string; declaredUrl: string; index: boolean; parameterized: boolean };

function routeForFile(path: string): PageRoute | null {
  if (!path.startsWith("src/routes/") || ! /\.[jt]sx?$/.test(path)) return null;
  const segments = path.slice("src/routes/".length, path.lastIndexOf(".")).split(/[/.]/);
  const index = segments.at(-1) === "index";
  const layout = segments.at(-1) === "route";
  const routeId = index || layout ? segments.slice(0, -1) : segments;
  if (routeId.some((segment, i) => segment === "server" || segment === "index" || segment === "route" ||
      (!GROUP.test(segment) && !OPTIONAL.test(segment) && !PUBLIC_SEGMENT.test(segment) && !PARAM_SEGMENT.test(segment) && !PATHLESS_SEGMENT.test(segment) &&
        !(segment === "$" && i === routeId.length - 1)))) return null;
  const visible = routeId.filter(segment => !PATHLESS_SEGMENT.test(segment)&&!GROUP.test(segment)).map(segment=>segment.replace(/_$/,""));
  if (!visible.length && !index) return null;
  const url = `/${visible.map(segment => OPTIONAL.test(segment)?segment.replace(OPTIONAL,":$1?"):segment === "$" ? "*" : PARAM_SEGMENT.test(segment) ? `:${segment.slice(1)}` : segment).join("/")}`;
  if (url === "/api" || url.startsWith("/api/") || url.startsWith("/__")) return null;
  return { url, declaredUrl: `/${routeId.join("/")}`, index,
    parameterized: visible.some(segment => segment.startsWith("$")||OPTIONAL.test(segment)) };
}

function pageDeclaration(source: string, route: PageRoute): string | null {
  if (!/\bcomponent\s*:/.test(source)) return null;
  const declarations = Array.from(source.matchAll(ROUTE_DECLARATION));
  if (declarations.length !== 1) return null;
  const declared = declarations[0]?.[2];
  if (!declared) return null;
  return declared === route.declaredUrl ||
    (route.index && route.declaredUrl !== "/" && declared === `${route.declaredUrl}/`) ? declared : null;
}

function displayLabel(url: string): string {
  if (url === "/") return "Home";
  const slug = url.slice(url.lastIndexOf("/") + 1);
  if (slug === "*") return "Catch-all page";
  if (slug.startsWith(":")) return `Parameter ${slug.slice(1)}`;
  return slug.split("-").map((part) => part ? part[0]!.toUpperCase() + part.slice(1) : "").join(" ");
}

export function registeredTanstackPreviewRoutes(
  entries: readonly WorkspaceSyncEntry[],
): readonly RemoteWebPreviewRoute[] {
  const pages = new Map<string, { page: RemoteWebPreviewRoute; route: PageRoute; explicitIndex: boolean }>();
  const seenFiles = new Set<string>();
  const ambiguous = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "file" || !("content" in entry) || typeof entry.content !== "string") continue;
    const route = routeForFile(entry.path);
    if (!route) continue;
    // Duplicate source paths remain ambiguous. A real parent + slash-index
    // pair describes one browser URL; prefer the explicit index page.
    if (seenFiles.has(entry.path)) {
      ambiguous.add(route.url);
      pages.delete(route.url);
      continue;
    }
    seenFiles.add(entry.path);
    const declared = pageDeclaration(entry.content, route);
    if (!declared || ambiguous.has(route.url)) continue;
    const explicitIndex = route.index && route.declaredUrl !== "/" && declared === `${route.declaredUrl}/`;
    const previous = pages.get(route.url);
    if (previous) {
      if (previous.route.declaredUrl !== route.declaredUrl || previous.route.index === route.index ||
          !(previous.explicitIndex || explicitIndex)) {
        ambiguous.add(route.url);
        pages.delete(route.url);
        continue;
      }
      if (previous.explicitIndex) continue;
    }
    pages.set(route.url, { route, explicitIndex, page: { path: route.url, label: displayLabel(route.url),
      ...(route.parameterized ? { parameterized: true as const } : {}) } });
  }
  const distinct=new Map<string,RemoteWebPreviewRoute>();
  for(const {page} of pages.values()){
    const shape=page.path.replace(/:[A-Za-z_][A-Za-z0-9_]*/g,":");
    if(!distinct.has(shape))distinct.set(shape,page);
  }
  const registered = [...distinct.values()];
  const concrete = new Map(registered.map(item => [item.path, item]));
  // Discovery is bounded presentation work, not a route or authorization grant.
  // Data-driven pages and menu destinations are explicit source declarations.
  const MAX_HINTS = 512;
  const MAX_SCAN_CHARS = 4_000_000;
  let scanned = 0;
  function add(path: unknown, title?: unknown) {
    if (typeof path !== "string" || concrete.size - registered.length >= MAX_HINTS ||
        concrete.has(path) || ambiguous.has(path) || !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(path) ||
        /^\/(?:api|__[^/]*|_zoebuild[^/]*|media|assets|static)(?:\/|$)/i.test(path) ||
        !canNavigatePreviewRoute(registered, path)) return;
    const label = typeof title === "string" && title.trim() && title.length <= 120 && !/[<>\x00-\x1f]/.test(title)
      ? title.trim() : displayLabel(path);
    concrete.set(path, {path,label});
  }
  if (registered.some(item => item.parameterized)) {
    for (const entry of entries) {
      if (entry.kind !== "file" || !("content" in entry) || typeof entry.content !== "string" ||
          !/^src\/.*\.(?:json|tsx|jsx|ts|js)$/.test(entry.path)) continue;
      if (scanned + entry.content.length > MAX_SCAN_CHARS) continue;
      scanned += entry.content.length;
      if (entry.path.endsWith(".json")) {
        try {
          const value: unknown = JSON.parse(entry.content);
          if (!value || typeof value !== "object" || Array.isArray(value)) continue;
          const data = value as Record<string,unknown>;
          if (data.pages && typeof data.pages === "object" && !Array.isArray(data.pages)) {
            for (const [path,page] of Object.entries(data.pages)) {
              if (page && typeof page === "object" && !Array.isArray(page)) add(path,(page as Record<string,unknown>).title);
            }
          }
          if (data.menus && typeof data.menus === "object" && !Array.isArray(data.menus)) {
            for (const menu of Object.values(data.menus)) if (Array.isArray(menu)) for (const item of menu) {
              if (item && typeof item === "object") add(item.url ?? item.href, item.label ?? item.title);
            }
          }
        } catch { /* incomplete drafts are not navigation hints */ }
      } else {
        for (const match of entry.content.matchAll(/\b(?:href|to)\s*=\s*(["'])(\/[A-Za-z0-9_/-]{1,511})\1/g)) add(match[2]);
      }
    }
  }
  return [...concrete.values()].sort((a, b) => a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path));
}

/** Browser route discovery needs only actual text. Reference-backed media are
 * not empty text files and never flow through the byte-oriented export path. */
export function registeredTanstackWorkspaceRoutes(workspace:WorkspaceStateV2):readonly RemoteWebPreviewRoute[]{
  const resolve=createWorkspacePathResolver(workspace.nodes);
  return registeredTanstackPreviewRoutes(workspace.nodes.flatMap(node=>node.kind==="file"&&!node.binary&&resolveWorkspaceFileCapability(node.name)?.storage==="text"?[{kind:"file" as const,path:resolve(node.id),content:node.content}]:[]));
}
