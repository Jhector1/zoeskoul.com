import { describe, expect, it } from "vitest";
import { TANSTACK_START_TEMPLATE_V1 } from "./tanstackStartTemplate";
import { getBuildTemplate } from "./index";

const files = new Map<string, string>(TANSTACK_START_TEMPLATE_V1.files.map(file => [file.path, file.content]));

describe("canonical TanStack Start generated app blueprint", () => {
  it("uses one full-stack TanStack Start entrypoint and file-based routing", () => {
    expect(TANSTACK_START_TEMPLATE_V1.id).toBe("tanstack-start-v1");
    expect(new Set(files.keys()).size).toBe(TANSTACK_START_TEMPLATE_V1.files.length);
    expect(files.get("src/router.tsx")).toContain("createRouter");
    expect(files.get("src/router.tsx")).toContain("createRouter({ routeTree, scrollRestoration: true })");
    expect(files.get("src/router.tsx")).not.toContain("import.meta.env.BASE_URL");
    expect(files.get("src/router.tsx")).not.toMatch(/\bbasepath\s*:/);
    expect(files.get("vite.config.ts")).not.toMatch(/\bbase\s*:/);
    expect([...files.values()].join("\n")).not.toContain("ZOEBUILD_PREVIEW_BASE_PATH");
    expect(files.get("vite.config.ts")).toContain(
      'hmr: process.env.ZOEBUILD_PREVIEW_HMR_ENABLED === "true"',
    );
    expect(files.get("vite.config.ts")).not.toContain("hmr: false");
    expect(files.get("src/routes/__root.tsx")).toContain("HeadContent");
    expect(files.get("src/routes/__root.tsx")).toContain("Scripts");
    expect(files.get("src/routes/index.tsx")).toContain('createFileRoute("/")');
    expect(files.get("src/routes/about.tsx")).toContain('createFileRoute("/about")');
    expect(files.has("index.html")).toBe(false);
    expect(files.has("src/main.tsx")).toBe(false);
    expect(files.has("src/routes/AppRoutes.tsx")).toBe(false);
    expect(getBuildTemplate(TANSTACK_START_TEMPLATE_V1.id)).toBe(TANSTACK_START_TEMPLATE_V1);
  });

  it("implements actual server functions, server routes and SSR metadata", () => {
    expect(files.get("src/functions/siteInfo.functions.ts")).toContain("createServerFn");
    expect(files.get("src/server/siteInfo.server.ts")).toContain("getPublicSiteInfo");
    expect(files.get("src/routes/api.health.ts")).toContain("handlers:");
    expect(files.get("src/routes/__root.tsx")).toContain("name: \"description\"");
    expect(files.get("src/routes/index.tsx")).toContain("loader:");
  });

  it("retains a single shared header and footer", () => {
    const shell = files.get("src/layouts/SiteLayout.tsx") ?? "";
    expect(shell).toContain("<SiteHeader />");
    expect(shell).toContain("<SiteFooter />");
    expect((shell.match(/<SiteHeader \/>/g) ?? []).length).toBe(1);
    expect((shell.match(/<SiteFooter \/>/g) ?? []).length).toBe(1);
  });

  it("has neutral customer-facing copy, with in-app navigation and one shared site identity", () => {
    const site = files.get("src/data/site.ts") ?? "";
    const header = files.get("src/components/SiteHeader.tsx") ?? "";
    const footer = files.get("src/components/SiteFooter.tsx") ?? "";
    const home = files.get("src/routes/index.tsx") ?? "";
    const about = files.get("src/routes/about.tsx") ?? "";
    expect(site).toContain('name: "My Website"');
    expect(site).toContain('tagline: "Welcome to My Website"');
    expect(site).not.toContain("Zoé Build");
    expect(home).not.toContain("A new standard for building");
    expect(footer).not.toContain("Built with Zoé");
    expect(header).toContain('to="/"');
    expect(header).toContain("{site.name}");
    expect(about).toContain("{site.name}");
  });

  it("pins every generated package to an exact version for the existing approval gate", () => {
    const packageJson = JSON.parse(files.get("package.json") ?? "{}");
    expect(packageJson.packageManager).toBe("pnpm@10.33.0");
    expect(packageJson.devDependencies.wrangler).toBeUndefined();
    expect(packageJson.devDependencies["@types/node"]).toBe("20.19.37");
    const exact = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
    for (const group of [packageJson.dependencies, packageJson.devDependencies]) {
      for (const version of Object.values(group)) {
        expect(typeof version).toBe("string");
        expect(version).toMatch(exact);
      }
    }
  });

  it("uses portable Node.js without exposing ZoeBuild platform credentials", () => {
    const packageJson = JSON.parse(files.get("package.json") ?? "{}");
    expect(packageJson.dependencies["@tanstack/react-start"]).toBeTruthy();
    expect(packageJson.dependencies["@tanstack/react-router"]).toBeTruthy();
    expect(packageJson.dependencies["react-router"]).toBeUndefined();
    expect(packageJson.scripts.deploy).toBeUndefined();
    expect(files.get("vite.config.ts")).not.toContain("@cloudflare/vite-plugin");
    expect(files.has("wrangler.jsonc")).toBe(false);
    const all = [...files.values()].join("\n");
    expect(all).not.toMatch(/ZOEBUILD_DEPENDENCY_APPROVAL_SECRET|WEB_DATABASE_URL|ADMIN_DATABASE_URL/);
  });

  it("provides a native root-relative public asset helper and a real favicon in new projects", () => {
    const helper = files.get("src/lib/publicAssetUrl.ts") ?? "";
    const root = files.get("src/routes/__root.tsx") ?? "";
    expect(helper).not.toContain("import.meta.env.BASE_URL");
    expect(helper).toContain('return "/" + parts.map(encodeURIComponent).join("/");');
    expect(helper).toContain('!path.startsWith("/")');
    expect(helper).toContain('!part || part === "." || part === ".."');
    expect(helper).toContain("encodeURIComponent");
    expect(helper).toContain('part === ".."');
    expect(root).toContain('publicAssetUrl("/favicon.svg")');
    expect(root).toContain('rel: "icon"');
    expect(files.get("public/favicon.svg")).toContain("<svg");
    // New-project helpers must not embed a private preview URL or grant token.
    expect(helper).not.toContain("/api/build/projects/");
    expect(helper).not.toContain("dpg1.");
  });
  it("types the trusted preview environment in the generated Vite config", () => {
    const config = files.get("vite.config.ts") ?? "";
    const manifest = JSON.parse(files.get("package.json") ?? "{}");
    const tsconfig = JSON.parse(files.get("tsconfig.json") ?? "{}");
    expect(config).toContain("declare const process:");
    expect(config).not.toContain("ZOEBUILD_PREVIEW_BASE_PATH");
    expect(config).toContain("ZOEBUILD_PREVIEW_HMR_ENABLED?: string");
    expect(config).not.toContain("import.meta.env.BASE_URL");
    expect(config).toContain("process.env.ZOEBUILD_PREVIEW_HMR_ENABLED");
    expect(manifest.devDependencies["@types/node"]).toBe("20.19.37");
    expect(tsconfig.compilerOptions.types).toEqual(["vite/client", "node"]);
  });
});
