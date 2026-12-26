import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { WorkspaceSyncEntry } from "@zoeskoul/code-contracts";
import { registeredTanstackPreviewRoutes } from "./tanstackPreviewPageCatalog";
import { canNavigatePreviewRoute, isPreviewRouteTemplate, searchPreviewRoutes } from "@zoeskoul/learner-workspace/runner/remotePreview";

const file = (path: string, content: string): WorkspaceSyncEntry => ({ kind: "file", path, content });
const page = (url: string) => `import { createFileRoute } from "@tanstack/react-router";
export const Route = createFileRoute("${url}")({ component: Page });
function Page() { return null; }`;

describe("saved TanStack Start preview navigation", () => {
  it("discovers the canonical home and about routes, without relying on legacy React registries", () => {
    expect(registeredTanstackPreviewRoutes([
      file("src/routes/__root.tsx", "root"),
      file("src/routes/index.tsx", page("/")),
      file("src/routes/about.tsx", page("/about")),
      file("src/routes/api.health.ts", 'createFileRoute("/api/health")({server:{handlers:{GET(){}}}})'),
    ])).toEqual([{ path: "/", label: "Home" }, { path: "/about", label: "About" }]);
  });

  it("supports nested directory, index, and dot-file pages only when their route declarations match", () => {
    expect(registeredTanstackPreviewRoutes([
      file("src/routes/blog/index.tsx", page("/blog/")),
      file("src/routes/blog/our-team.tsx", page("/blog/our-team")),
      file("src/routes/shop.products.tsx", page("/shop/products")),
      file("src/routes/store.ts", page("/store")),
      file("src/routes/incorrect.tsx", page("/other")),
    ])).toEqual([
      { path: "/blog", label: "Blog" },
      { path: "/blog/our-team", label: "Our Team" },
      { path: "/shop/products", label: "Products" },
      { path: "/store", label: "Store" },
    ]);
  });

  it("never advertises server endpoints, private files, or unregistered pages", () => {
    const binary = { kind: "file", path: "src/routes/index.tsx", encoding: "base64", mimeType: "image/png", data: "abcd", sizeBytes: 3 } as WorkspaceSyncEntry;
    expect(registeredTanstackPreviewRoutes([
      file("src/routes/api.orders.tsx", page("/api/orders")),
      file("src/routes/_layout/settings.tsx", page("/settings")),
      file("src/routes/__root.tsx", page("/")),
      file("src/routes/__internal.tsx", page("/__internal")),
      file("src/routes/route.tsx", page("/")),
      file("src/routes/index.ts", "export const server = true;"),
      file("src/pages/sales.tsx", page("/sales")),
      file("src/routes/private.server.tsx", page("/private/server")),
      file("src/routes/without-component.tsx", 'createFileRoute("/without-component")({ server: { handlers: {} } })'),
      binary,
    ])).toEqual([]);
  });

  it("lists deep static and dynamic routes, including directory layouts and pathless parents", () => {
    const catalog = registeredTanstackPreviewRoutes([
      file("src/routes/index.tsx", page("/")),
      file("src/routes/path/route.tsx", page("/path")),
      file("src/routes/path/index.tsx", page("/path/")),
      file("src/routes/path/abc.tsx", page("/path/abc")),
      file("src/routes/path/abc/$id/route.tsx", page("/path/abc/$id")),
      file("src/routes/path/abc/$id/index.tsx", page("/path/abc/$id/")),
      file("src/routes/path.abc.$id.cde.tsx", page("/path/abc/$id/cde")),
      file("src/routes/_layout/account/$userId/settings.tsx", page("/_layout/account/$userId/settings")),
      file("src/routes/path.abc.$id.wrong.tsx", page("/wrong")),
      file("src/routes/api.$id.tsx", page("/api/$id")),
    ]);
    expect(catalog.map(item => item.path)).toEqual([
      "/", "/account/:userId/settings", "/path", "/path/abc", "/path/abc/:id", "/path/abc/:id/cde",
    ]);
    expect(catalog.filter(isPreviewRouteTemplate).map(item => item.path)).toEqual([
      "/account/:userId/settings", "/path/abc/:id", "/path/abc/:id/cde",
    ]);
    for (const path of ["/path/abc", "/path/abc/123", "/path/abc/123/cde", "/account/user-42/settings"])
      expect(canNavigatePreviewRoute(catalog,path)).toBe(true);
    for (const path of ["/path/abc/:id", "/path/abc/$id/cde", "/path/abc/123/wrong", "/path/abc/123/cde/extra",
      "/path/abc/../cde", "/path/abc/%2f/cde", "//example.com", "https://example.com", "/api/123"])
      expect(canNavigatePreviewRoute(catalog,path)).toBe(false);
  });

  it("searches complete nested paths and offers real parameter values as navigation targets", () => {
    const catalog = registeredTanstackPreviewRoutes([
      file("src/routes/path.tsx", page("/path")),
      file("src/routes/path.abc.tsx", page("/path/abc")),
      file("src/routes/path.abc.$id.tsx", page("/path/abc/$id")),
      file("src/routes/path.abc.$id.cde.tsx", page("/path/abc/$id/cde")),
    ]);
    expect(searchPreviewRoutes(catalog,"abc").map(item=>item.path)).toEqual([
      "/path/abc", "/path/abc/:id", "/path/abc/:id/cde",
    ]);
    expect(searchPreviewRoutes(catalog,"/path/abc/42/cde")).toEqual([
      {path:"/path/abc/42/cde",label:"Open page"},
      {path:"/path/abc/:id/cde",label:"Cde",parameterized:true},
    ]);
    expect(searchPreviewRoutes(catalog,"/path/abc/:id/cde")).toEqual([
      {path:"/path/abc/:id/cde",label:"Cde",parameterized:true},
    ]);
    expect(searchPreviewRoutes(catalog,"/path/abc/../cde")).toEqual([]);
    expect(searchPreviewRoutes(catalog,"/path/abc").filter(item=>item.path==="/path/abc")).toHaveLength(1);
  });

  it("advertises catch-all patterns without fabricating concrete pages", () => {
    const catalog = registeredTanstackPreviewRoutes([
      file("src/routes/$.tsx", page("/$")),
      file("src/routes/docs/$.tsx", page("/docs/$")),
      file("src/routes/api/$.tsx", page("/api/$")),
    ]);
    expect(catalog.map(item=>item.path)).toEqual(["/*", "/docs/*"]);
    expect(canNavigatePreviewRoute(catalog,"/path/abc/123/cde")).toBe(true);
    for (const path of ["/*", "/docs/*", "/api/private", "/API/private", "/__internal", "/%2e%2e", "//example.com"])
      expect(canNavigatePreviewRoute(catalog,path)).toBe(false);
  });

  it("discovers real data-driven pages and menus only under registered route patterns",()=>{
    const routes=registeredTanstackPreviewRoutes([file("src/routes/index.tsx",page("/")),file("src/routes/$.tsx",page("/$")),file("src/data/capture.json",JSON.stringify({pages:{"/pages/about-myriam":{title:"About Myriam"},"/api/private":{title:"No"},"/media/image":{title:"No"},"/_zoebuild/internal":{title:"No"}},menus:{main:[{label:"Shop",url:"/pages/shop"},{label:"External",url:"https://example.test"}]}})),file("src/components/Layout.tsx",'<a href="/pages/contact">Contact</a>')]);
    expect(routes).toContainEqual({path:"/pages/about-myriam",label:"About Myriam"});
    expect(routes).toContainEqual({path:"/pages/shop",label:"Shop"});
    expect(routes).toContainEqual({path:"/pages/contact",label:"Contact"});
    expect(routes.map(r=>r.path)).not.toContain("/api/private");
    expect(routes.map(r=>r.path)).not.toContain("/_zoebuild/internal");
    expect(routes.map(r=>r.path)).not.toContain("/media/image");
    expect(registeredTanstackPreviewRoutes([file("src/routes/index.tsx",page("/")),file("src/data/capture.json",'{"pages":{"/other":{"title":"Other"}}}')])).toEqual([{path:"/",label:"Home"}]);
  });

  it("does not silently drop pages after the old 32-entry cutoff", () => {
    const catalog = registeredTanstackPreviewRoutes(Array.from({length: 80}, (_,i) =>
      file(`src/routes/path/page-${i}.tsx`, page(`/path/page-${i}`))));
    expect(catalog).toHaveLength(80);
    expect(catalog.some(item => item.path === "/path/page-79")).toBe(true);
  });

  it("handles duplicate routes safely and reflects saved page deletions", () => {
    const home = file("src/routes/index.tsx", page("/"));
    const team = file("src/routes/team.tsx", page("/team"));
    const parentAndIndex = [file("src/routes/blog.tsx", page("/blog")), file("src/routes/blog/index.tsx", page("/blog/"))];
    const expected = [{ path: "/", label: "Home" }, { path: "/blog", label: "Blog" }, { path: "/team", label: "Team" }];
    expect(registeredTanstackPreviewRoutes([home, team, ...parentAndIndex])).toEqual(expected);
    expect(registeredTanstackPreviewRoutes([home, team, ...[...parentAndIndex].reverse()])).toEqual(expected);
    const duplicates = [file("src/routes/blog.team.tsx", page("/blog/team")), file("src/routes/blog/team.tsx", page("/blog/team"))];
    expect(registeredTanstackPreviewRoutes([home, team, ...duplicates])).toEqual([
      { path: "/", label: "Home" }, { path: "/team", label: "Team" },
    ]);
    expect(registeredTanstackPreviewRoutes([home])).toEqual([{ path: "/", label: "Home" }]);
    expect(registeredTanstackPreviewRoutes([home, home])).toEqual([]);
  });

  it("wires the browser preview directly to the TanStack page catalog", () => {
    const hook = readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts", import.meta.url), "utf8");
    expect(hook).toContain('from "@/lib/build/tanstackPreviewPageCatalog"');
    expect(hook).toContain("registeredTanstackWorkspaceRoutes(input.workspace)");
    expect(hook).not.toContain("registeredReactPreviewRoutes");
  });
});

import {previewRouteLabel,resolvePreviewTemplate} from "@zoeskoul/learner-workspace/runner/remotePreview";
it("retains each nested variable, group, optional segment and splat",()=>{
 const routes=registeredTanstackPreviewRoutes([
   file("src/routes/(shop)/_layout/products.$id.reviews.$reviewId.tsx",page("/(shop)/_layout/products/$id/reviews/$reviewId")),
   file("src/routes/{-$lang}.docs.$.tsx",page("/{-$lang}/docs/$")),
 ]);
 const product=routes.find(r=>r.path.startsWith("/products"))!;
 const docs=routes.find(r=>r.path.endsWith("*"))!;
 expect(previewRouteLabel(product)).toBe("/products/[id]/reviews/[reviewId]");
 expect(resolvePreviewTemplate(product,{2:"é ?",4:"a&b"},"?sort=desc#r")).toBe("/products/%C3%A9%20%3F/reviews/a%26b?sort=desc#r");
 expect(resolvePreviewTemplate(product,{2:"1"})).toBeNull();
 expect(resolvePreviewTemplate(docs,{3:"one/two words"})).toBe("/docs/one/two%20words");
 expect(resolvePreviewTemplate(docs,{1:"fr"})).toBe("/fr/docs");
 expect(resolvePreviewTemplate(docs,{3:"../bad"})).toBeNull();
});
