import type { WorkspaceSyncEntry } from "@zoeskoul/code-contracts";
import type { RemoteWebPreviewRoute } from "@zoeskoul/learner-workspace/runner/remotePreview";

/**
 * Public navigation hints for saved TanStack Start file routes. The live router
 * remains authoritative. Never infer concrete parameter values from source.
 */
const PUBLIC_SEGMENT = /^[a-z][a-z0-9-]{0,47}$/;
const PARAM_SEGMENT = /^\$[A-Za-z][A-Za-z0-9_]{0,47}$/;
const PATHLESS_SEGMENT = /^_[a-z][a-z0-9-]{0,47}$/;
const ROUTE_DECLARATION = /\bcreateFileRoute\s*\(\s*(["'`])([^"'`\r\n]{1,256})\1\s*\)/g;

type PageRoute = { url: string; declaredUrl: string; index: boolean; parameterized: boolean };

function routeForFile(path: string): PageRoute | null {
  if (!path.startsWith("src/routes/") || !path.endsWith(".tsx")) return null;
  const segments = path.slice("src/routes/".length, -".tsx".length).split(/[/.]/);
  const index = segments.at(-1) === "index";
  const layout = segments.at(-1) === "route";
  const routeId = index || layout ? segments.slice(0, -1) : segments;
  if (routeId.some((segment, i) => segment === "server" || segment === "index" || segment === "route" ||
      (!PUBLIC_SEGMENT.test(segment) && !PARAM_SEGMENT.test(segment) && !PATHLESS_SEGMENT.test(segment) &&
        !(segment === "$" && i === routeId.length - 1)))) return null;
  const visible = routeId.filter(segment => !PATHLESS_SEGMENT.test(segment));
  if (!visible.length && !index) return null;
  const url = `/${visible.map(segment => segment === "$" ? "*" : PARAM_SEGMENT.test(segment) ? `:${segment.slice(1)}` : segment).join("/")}`;
  if (url === "/api" || url.startsWith("/api/") || url.startsWith("/__")) return null;
  return { url, declaredUrl: `/${routeId.join("/")}`, index,
    parameterized: visible.some(segment => segment.startsWith("$")) };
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
  return slug.split("-").map((part) => part[0]!.toUpperCase() + part.slice(1)).join(" ");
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
  return [...pages.values()].map(item => item.page)
    .sort((a, b) => a.path === "/" ? -1 : b.path === "/" ? 1 : a.path.localeCompare(b.path));
}
