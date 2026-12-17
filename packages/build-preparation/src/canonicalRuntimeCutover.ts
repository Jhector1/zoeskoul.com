import { createHash } from "node:crypto";
import { requireBuildTemplate } from "@zoeskoul/build-template-registry";
import type { WorkspaceStateV2, FileNode } from "@zoeskoul/workspace-contracts";
import { canonicalProjectDependencyManifest } from "./projectDependencyApproval";

// Fingerprints only: no old executable adapter or fallback is retained.
const retired = {
  "vite.config.ts": "14b2b362129c696f0f0952005511a2216caba00084edb0618ee2219adaabc6ea",
  "tsconfig.json": "326ddfd9859867515dc75898b20398b6450f0aa579ebea1b4f888bdceee9ba87",
  "wrangler.jsonc": "b2cbcf75c8a32e691efd9eccb1caebcc27a0548798e6687c3cc1da91ded95e15",
} as const;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
export class CanonicalRuntimeCutoverError extends Error {
  constructor() { super("The saved runtime controls are not a recognized starter configuration. Review them without replacing application source."); this.name = "CanonicalRuntimeCutoverError"; }
}
function need(ok: unknown): asserts ok { if (!ok) throw new CanonicalRuntimeCutoverError(); }
function record(value: unknown): Record<string, unknown> {
  need(value !== null && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

/** Only deterministic, owner-approved conversion of known platform controls.
 * Original files, media, dependency pins, user scripts and history are never
 * replaced from the starter. The old lock/seal remain for the caller to renew
 * through the existing dependency bootstrap transaction. Not an execution path. */
export function prepareSavedTanstackRuntimeCutover(workspace: WorkspaceStateV2, now: number): WorkspaceStateV2 {
  need(workspace.language === "web" && Number.isSafeInteger(now) && now > 0);
  const root = (name: string): FileNode | undefined => {
    const found = workspace.nodes.filter(n => n.parentId === null && n.name === name);
    need(found.length <= 1);
    if (!found.length) return undefined;
    const node = found[0]; need(node?.kind === "file" && !node.binary); return node;
  };
  const pkgNode = root("package.json"), vite = root("vite.config.ts"), tsconfig = root("tsconfig.json"), wrangler = root("wrangler.jsonc");
  need(pkgNode && vite && tsconfig && !root("wrangler.toml") && !root("worker-configuration.d.ts"));
  const files = new Map(requireBuildTemplate("tanstack-start-v1").files.map(f => [f.path,f.content]));
  const nextVite = files.get("vite.config.ts"), nextTs = files.get("tsconfig.json"), canonicalPkg = files.get("package.json");
  need(nextVite && nextTs && canonicalPkg);
  need(vite.content === nextVite || sha(vite.content) === retired["vite.config.ts"]);
  need(tsconfig.content === nextTs || sha(tsconfig.content) === retired["tsconfig.json"]);
  need(!wrangler || sha(wrangler.content) === retired["wrangler.jsonc"]);
  let pkg: Record<string,unknown>;
  try { canonicalProjectDependencyManifest(pkgNode.content); pkg = record(JSON.parse(pkgNode.content)); }
  catch { throw new CanonicalRuntimeCutoverError(); }
  const dependencies = record(pkg.dependencies), dev = record(pkg.devDependencies), scripts = record(pkg.scripts);
  need(!("wrangler" in dependencies) && !("@cloudflare/vite-plugin" in dependencies));
  need(dev.wrangler === undefined || dev.wrangler === "4.156.1");
  need(dev["@cloudflare/vite-plugin"] === undefined || dev["@cloudflare/vite-plugin"] === "1.64.0");
  need(scripts["cf-typegen"] === undefined || scripts["cf-typegen"] === "wrangler types");
  need(scripts.build === "vite build && tsc --noEmit" && pkg.type === "module");
  need(Boolean(wrangler) || dev.wrangler !== undefined || dev["@cloudflare/vite-plugin"] !== undefined || vite.content !== nextVite || scripts["cf-typegen"] !== undefined);
  const nodeTypes = record(record(JSON.parse(canonicalPkg)).devDependencies)["@types/node"];
  need(typeof nodeTypes === "string");
  // Keep all unrelated dependencies and project-owned manifest fields.
  delete dev.wrangler; delete dev["@cloudflare/vite-plugin"]; delete scripts["cf-typegen"];
  if (!("@types/node" in dependencies) && !("@types/node" in dev)) dev["@types/node"] = nodeTypes;
  const content = JSON.stringify(pkg, null, 2) + "\n";
  try { canonicalProjectDependencyManifest(content); } catch { throw new CanonicalRuntimeCutoverError(); }
  const updates = new Map([[pkgNode.id,content],[vite.id,nextVite],[tsconfig.id,nextTs]]);
  const removed = wrangler?.id;
  return {...workspace,
    nodes: workspace.nodes.filter(n => n.id !== removed).map(n => n.kind === "file" && updates.has(n.id) && (n.id === pkgNode.id || n.content !== updates.get(n.id))
      ? {...n,content:updates.get(n.id)!,updatedAt:now} : n),
    openTabs: workspace.openTabs.filter(id => id !== removed),
    activeFileId: workspace.activeFileId === removed ? vite.id : workspace.activeFileId,
    entryFileId: workspace.entryFileId === removed ? vite.id : workspace.entryFileId,
  };
}
