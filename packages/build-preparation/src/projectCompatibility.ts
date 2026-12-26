import { createHash } from "node:crypto";
import { isBuiltin } from "node:module";
import { posix } from "node:path";
import { requireBuildTemplate } from "@zoeskoul/build-template-registry";
import { requireBuildStack } from "@zoeskoul/build-registry";
import { publicMediaResource, ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import type { WorkspaceStateV2 } from "@zoeskoul/workspace-contracts";
import { REGISTERED_FULLSTACK_MANIFEST } from "./registeredFullStackDependencyProfile";
import {
  canonicalProjectDependencyManifest,
  PROJECT_DEPENDENCY_APPROVAL_PATH,
} from "./projectDependencyApproval";

const stack = requireBuildStack("tanstack-start-v1");
const template = requireBuildTemplate(stack.templateId);
const controls = new Map(template.files.map((f) => [f.path, f.content]));
const manifest = JSON.parse(controls.get("package.json")!);
const health = "src/routes/api.health.ts";
export const tanstackRuntimeProfile = Object.freeze({
  stackId: stack.id,
  runtime: stack.runtimeProfileId,
  adapter: stack.deploymentAdapterId,
  requiredBuildFiles: Object.freeze([
    "package.json",
    template.dependencyLock!.lockfilePath,
    "vite.config.ts",
    "tsconfig.json",
    template.entryPath,
    "src/routes/__root.tsx",
  ]),
  health,
  buildScript: manifest.scripts.build as string,
  packageManager: manifest.packageManager as string,
});

/** Shared publication and preparation lane selection. The runtime still
 * requires its own authenticated database binding before changing probes. */
export function projectRequiresDatabase(
  declared: boolean,
  files: readonly { path: string; content: string }[],
) {
  return (
    declared === true ||
    files.some(
      (f) =>
        f.path === "prisma.config.ts" ||
        f.path.startsWith("prisma/") ||
        (f.path === "package.json" && f.content === REGISTERED_FULLSTACK_MANIFEST),
    )
  );
}
const policy = createHash("sha256")
  .update(JSON.stringify(["v16d.3c.1", stack, template.files]))
  .digest("hex");
type Binary = { path: string; checksum: string; mimeType: string; sizeBytes: number };
type Issue = Readonly<{ code: string; path: string; detail?: string }>;
type Evidence = Readonly<{
  policy: string;
  identity: string;
  profile: string | null;
  runtime: string | null;
  adapter: string | null | undefined;
  frameworkVersion: string | null;
  routes: readonly string[];
  diagnostics: readonly Issue[];
  restore: readonly string[];
  media: Readonly<{ admitted: number; referenced: number; unresolved: number }>;
}>;
const cache = new Map<string, Evidence>();
function object(text: string | undefined): Record<string, any> | null {
  try {
    const value = JSON.parse(text ?? "");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Inspection is advisory. Authorization, signed dependency verification,
 * object hydration and runtime acceptance always operate on the actual input. */
export function inspectProjectFiles(
  files: ReadonlyMap<string, string>,
  binary: readonly Binary[],
  revision: number,
  declaredStack: string,
) {
  const hash = createHash("sha256").update(JSON.stringify([policy, revision, declaredStack]));
  for (const [path, content] of files) hash.update(JSON.stringify([path, content]));
  for (const f of binary) hash.update(JSON.stringify([f.path, f.mimeType, f.sizeBytes, f.checksum]));
  const identity = hash.digest("hex");
  const hit = cache.get(identity);
  if (hit) return hit;
  const diagnostics: Issue[] = [],
    restore: string[] = [];
  const issue = (code: string, path: string, detail?: string) => {
    if (diagnostics.length < 64)
      diagnostics.push(Object.freeze({ code, path, ...(detail ? { detail: detail.slice(0, 180) } : {}) }));
  };
  const paths = new Set([...files.keys(), ...binary.map((f) => f.path)]);
  const routes = [...files.keys()].filter((p) => p.startsWith("src/routes/") && /\.[jt]sx?$/.test(p));
  const pkg = object(files.get("package.json"));
  const dependencies = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const version = dependencies["@tanstack/react-start"];
  const vite = files.get("vite.config.ts");
  const adapter =
    !!vite && vite.includes("@tanstack/react-start/plugin/vite") && /\btanstackStart\s*\(/.test(vite);
  const root = files.has("src/routes/__root.tsx");
  const supported =
    declaredStack === stack.id &&
    !!pkg &&
    (!!version || (adapter && !!dependencies["@tanstack/react-router"])) &&
    !paths.has("src/main.tsx") &&
    !paths.has("src/App.tsx") &&
    (root || files.has(template.entryPath) || adapter);
  const database = projectRequiresDatabase(
    false,
    Array.from(files, ([path, content]) => ({ path, content })),
  );
  if (!supported) issue("UNSUPPORTED_STRUCTURE", "package.json");
  else {
    const compatible =
      typeof version === "string" &&
      version.split(".")[0] === manifest.dependencies["@tanstack/react-start"].split(".")[0];
    try {
      canonicalProjectDependencyManifest(files.get("package.json")!);
    } catch {
      issue("DEPENDENCY_POLICY", "package.json");
    }
    for (const [name, pin] of Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })) {
      const actual = dependencies[name];
      if (!actual) issue("DEPENDENCY_MISSING", "package.json", name);
      else if (typeof actual !== "string" || actual.split(".")[0] !== String(pin).split(".")[0])
        issue("DEPENDENCY_VERSION_REVIEW", "package.json", name);
    }
    if (!root) issue("ROOT_ROUTE_MISSING", "src/routes/__root.tsx");
    const safe =
      compatible &&
      root &&
      ![...paths].some((p) => /^(?:app\.config\.|vite\.config\.(?!ts$)|tsr\.config\.|wrangler\.)/.test(p)) &&
      (!vite ||
        (adapter &&
          !/\b(?:routesDirectory|generatedRouteTree|virtualRouteConfig|routeFileIgnorePattern|srcDirectory|router|basepath)\s*:/.test(
            vite,
          )));
    function missing(path: string, eligible: boolean) {
      if (!paths.has(path)) {
        issue("PLATFORM_FILE_MISSING", path);
        if (eligible && controls.has(path)) restore.push(path);
      }
    }
    missing(template.entryPath, safe && ![...paths].some((p) => /^src\/router[./]/i.test(p)));
    missing("vite.config.ts", safe);
    missing("tsconfig.json", safe && ![...paths].some((p) => /^tsconfig\./i.test(p)));
    if (vite && !adapter) issue("RUNTIME_ADAPTER_REVIEW", "vite.config.ts");
    const ts = object(files.get("tsconfig.json"))?.compilerOptions;
    if (files.has("tsconfig.json") && (!ts || !ts.jsx || !/^bundler$/i.test(ts.moduleResolution)))
      issue("TYPESCRIPT_CONFIG_REVIEW", "tsconfig.json");
    if (files.has(template.entryPath) && !files.get(template.entryPath)!.includes("routeTree"))
      issue("ROUTER_REGISTRATION_REVIEW", template.entryPath);
    const handlers = routes.filter(
      (p) => /[./_-]health(?:[./_-]|$)/i.test(p) || files.get(p)!.includes("/api/health"),
    );
    // Database runtime uses its own database probe and SSR contract.
    if (!database && !handlers.length) {
      const ambiguous = [...paths].some((p) =>
        /^src\/(?:routes\/.*[./_-]health(?:[./_-]|$)|start\.[jt]sx?$)/i.test(p),
      );
      missing(health, safe && !ambiguous);
    }
    if (handlers.length > 1) issue("HEALTH_ROUTE_CONFLICT", handlers[0]!);
    for (const path of handlers) {
      const text = files.get(path)!;
      if (!/createFileRoute\s*\(\s*["'`]\/api\/health["'`]/.test(text) || !text.includes("GET"))
        issue("HEALTH_HANDLER_REVIEW", path);
    }
    const registered = new Map<string, string>();
    for (const path of routes) {
      const text = files.get(path)!;
      if (path === "src/routes/__root.tsx") {
        if (!/\bcreateRootRoute(?:WithContext)?\s*[(<]/.test(text)) issue("ROOT_REGISTRATION_REVIEW", path);
        continue;
      }
      const route = /\bcreateFileRoute\s*\(\s*["'`](\/[^"'`\s]{0,255})["'`]/.exec(text)?.[1];
      if (!route) {
        issue("ROUTE_REGISTRATION_REVIEW", path);
        continue;
      }
      if (registered.has(route)) issue("ROUTE_CONFLICT", path, registered.get(route));
      registered.set(route, path);
    }
    const tree = files.get("src/routeTree.gen.ts");
    if (
      tree !== undefined &&
      (!tree.includes("routeTree") || (handlers.length && !tree.includes("/api/health")))
    )
      issue("GENERATED_ROUTE_TREE_STALE", "src/routeTree.gen.ts");
    if (pkg?.scripts?.build !== tanstackRuntimeProfile.buildScript)
      issue("BUILD_SCRIPT_REVIEW", "package.json");
    if (database && !paths.has("prisma/schema.prisma"))
      issue("DATABASE_SCHEMA_MISSING", "prisma/schema.prisma");
    if (database && !dependencies["@prisma/client"]) issue("DATABASE_CONFIGURATION", "prisma/schema.prisma");
  }
  const references = new Set<string>(),
    unresolved = new Set<string>();
  const declared = new Set((files.get(".env.example") ?? "").match(/^[A-Z][A-Z0-9_]*(?==)/gm));
  for (const [path, content] of files) {
    if (!/\.(?:[jt]sx?|css|json|html|prisma)$/.test(path) || path === "src/routeTree.gen.ts") continue;
    if (/\bmiddleware\s*[:(]|createMiddleware\s*\(/.test(content)) issue("MIDDLEWARE_REVIEW", path);
    for (const m of content.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"'?\s]{1,256})["'?]/g)) {
      const target = posix.join(posix.dirname(path), m[1]!).replace(/\.jsx?$/, "");
      if (
        target !== "src/routeTree.gen" &&
        !["", ".ts", ".tsx", ".js", ".jsx", ".json", "/index.ts", "/index.tsx", "/index.js"].some((ext) =>
          paths.has(target + ext),
        )
      )
        issue("LOCAL_IMPORT_UNRESOLVED", path, m[1]);
    }
    if (pkg && /\.[jt]sx?$/.test(path)) {
      for (const m of content.matchAll(
        /(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]{0,150})(?:\/|["'])/g,
      )) {
        const name = m[1]!;
        if (!isBuiltin(name) && name !== pkg.name && !Object.hasOwn(dependencies, name))
          issue("IMPORT_DEPENDENCY_UNDECLARED", path, name);
      }
    }
    for (const m of content.matchAll(
      /(?:process\.env\.|import\.meta\.env\.|\benv\(["'])([A-Z][A-Z0-9_]{0,90})/g,
    )) {
      if (!declared.has(m[1]!) && !/^(?:NODE_ENV|BASE_URL|MODE|DEV|PROD|SSR|ZOEBUILD_)/.test(m[1]!))
        issue("ENV_DECLARATION_REVIEW", path, m[1]);
    }
    for (const m of content.matchAll(/\/media\/[^"'\s`<>)]{1,512}/g)) {
      const resource = publicMediaResource(m[0].slice(1));
      if (!resource || references.size >= ZOEBUILD_PROJECT_LIMITS.maxFiles) continue;
      references.add(resource.path);
      if (!paths.has("public/" + resource.path) && !unresolved.has(resource.path)) {
        unresolved.add(resource.path);
        issue("MEDIA_REFERENCE_UNCONFIRMED", path, resource.path);
      }
    }
  }
  const result = Object.freeze({
    policy,
    identity,
    profile: supported ? stack.id : null,
    runtime: supported ? stack.runtimeProfileId : null,
    adapter: supported ? stack.deploymentAdapterId : null,
    frameworkVersion: typeof version === "string" ? version.slice(0, 40) : null,
    routes: Object.freeze(routes.slice(0, 32)),
    diagnostics: Object.freeze(diagnostics),
    restore: Object.freeze(restore),
    media: Object.freeze({
      admitted: binary.filter((f) => f.path.startsWith("public/")).length,
      referenced: references.size,
      unresolved: unresolved.size,
    }),
  });
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  cache.set(identity, result);
  return result;
}

/** Only unsigned imports or a trusted dependency bootstrap may acquire missing
 * registry pins. No range resolution, script edits, lock signing or installation. */
export function normalizeImportDependencies(files: ReadonlyMap<string, string>) {
  const content = files.get("package.json");
  if (!content || files.has(PROJECT_DEPENDENCY_APPROVAL_PATH) || files.has("pnpm-lock.yaml")) return null;
  const pkg = object(content);
  if (!pkg || !files.has("src/routes/__root.tsx")) return null;
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  if (
    !all["@tanstack/react-start"] &&
    !files.get("vite.config.ts")?.includes("@tanstack/react-start/plugin/vite")
  )
    return null;
  if (files.has("src/main.tsx") || files.has("src/App.tsx")) return null;
  if (
    Object.entries(manifest.dependencies).some(([name, pin]) => all[name] !== undefined && all[name] !== pin)
  )
    return null;
  if (pkg.packageManager === undefined) pkg.packageManager = manifest.packageManager;
  canonicalProjectDependencyManifest(JSON.stringify(pkg));
  let changed = object(content)?.packageManager !== pkg.packageManager;
  if (pkg.scripts === undefined) pkg.scripts = {};
  if (
    pkg.scripts &&
    typeof pkg.scripts === "object" &&
    !Array.isArray(pkg.scripts) &&
    (pkg.scripts.build === undefined || pkg.scripts.build === "vite build")
  ) {
    pkg.scripts.build = manifest.scripts.build;
    changed = true;
  }
  for (const group of ["dependencies", "devDependencies"]) {
    for (const [name, pin] of Object.entries(manifest[group])) {
      if (all[name] !== undefined) continue;
      (pkg[group] ??= {})[name] = pin;
      changed = true;
    }
  }
  if (!changed) return null;
  const next = JSON.stringify(pkg, null, 2) + "\n";
  canonicalProjectDependencyManifest(next);
  return next;
}

export function addPlatformFiles(
  workspace: WorkspaceStateV2,
  paths: readonly string[],
  id: () => string,
  now: number,
) {
  if (!paths.length || workspace.language !== "web" || !Number.isSafeInteger(now) || now <= 0)
    return workspace;
  const nodes = [...workspace.nodes];
  for (const path of paths) {
    const parts = path.split("/"),
      name = parts.pop()!,
      content = controls.get(path);
    let parentId: string | null = null;
    for (const part of parts) {
      const matches = nodes.filter(
        (n) => n.parentId === parentId && n.name.toLowerCase() === part.toLowerCase(),
      );
      if (matches.length !== 1 || matches[0]?.kind !== "folder" || matches[0].name !== part) return workspace;
      parentId = matches[0].id;
    }
    const nodeId = id();
    if (
      content === undefined ||
      !nodeId ||
      nodes.length >= ZOEBUILD_PROJECT_LIMITS.maxNodes ||
      nodes.some(
        (n) => n.id === nodeId || (n.parentId === parentId && n.name.toLowerCase() === name.toLowerCase()),
      )
    )
      return workspace;
    nodes.push({ id: nodeId, kind: "file", name, parentId, content, createdAt: now, updatedAt: now });
  }
  return { ...workspace, nodes };
}
