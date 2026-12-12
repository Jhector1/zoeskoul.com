import path from "node:path";
import type { DependencyLayerLease } from "./previewDependencyLayerStore.js";

/** A verified lease exposes exactly one read-only dependency tree. Keep the
 * writable Vite scratch mounts private to each sandbox. This is shared by
 * native preview, candidate compile, and candidate runtime smoke. */
export function trustedDependencyLayerBind(lease: DependencyLayerLease): string {
  const normalized = path.resolve(lease.nodeModulesDir);
  const layer = path.dirname(normalized);
  const store = path.dirname(layer);
  if (!path.isAbsolute(lease.nodeModulesDir) || normalized !== lease.nodeModulesDir ||
      path.basename(normalized) !== "node_modules" || !/^[a-f0-9]{64}$/.test(path.basename(layer)) ||
      path.basename(store) !== ".zoebuild-preview-dependency-layers-v1" ||
      /[\r\n:]/.test(lease.nodeModulesDir)) {
    throw new Error("Invalid trusted dependency layer mount.");
  }
  return `${lease.nodeModulesDir}:/workspace/node_modules:ro`;
}

export function trustedDependencyLayerMounts(input: Readonly<{
  user: string; binds: readonly string[]; tmpfs: Readonly<Record<string,string>>;
  lease?: DependencyLayerLease | null;
}>) {
  const Binds = [...input.binds];
  const Tmpfs = {...input.tmpfs};
  if (!input.lease) return {Binds,Tmpfs};
  if (Binds.length !== 1 || !/^\/[^\r\n:]+:\/workspace:(?:rw|ro)$/.test(Binds[0] ?? "") ||
      !/^[1-9]\d*:\d+$/.test(input.user)) {
    throw new Error("Invalid trusted dependency sandbox configuration.");
  }
  const [uid,gid] = input.user.split(":");
  Binds.push(trustedDependencyLayerBind(input.lease));
  Tmpfs["/workspace/node_modules/.vite"] = `rw,noexec,nosuid,nodev,size=64m,uid=${uid},gid=${gid},mode=0700`;
  Tmpfs["/workspace/node_modules/.vite-temp"] = `rw,noexec,nosuid,nodev,size=16m,uid=${uid},gid=${gid},mode=0700`;
  return {Binds,Tmpfs};
}
