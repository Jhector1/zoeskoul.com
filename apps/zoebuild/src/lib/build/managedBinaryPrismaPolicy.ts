/** Pure server-only persistence policy; no Prisma import or live database mutation. */
import { ManagedBinaryRevisionError, type ManagedBinaryBinding, type ManagedBinaryScope } from "./managedBinaryRevision";

function fail(code: string): never { throw new ManagedBinaryRevisionError(code); }

/** No request-supplied object key can bypass the durable, project-owned intent journal. */
export function assertCommittedManagedBinaryIntents(
  bindings: readonly ManagedBinaryBinding[],
  scope: ManagedBinaryScope,
  baseVersion: number,
  intents: readonly Readonly<{
    assetId: string;
    ownerId: string;
    buildProjectId: string;
    plannedBaseVersion: number;
    objectKey: string;
    sha256: string;
    mimeType: string;
    byteLength: number;
    state: string;
  }>[],
): readonly string[] {
  const byId = new Map(intents.map(item => [item.assetId, item]));
  const newlyUploaded: string[] = [];
  for (const binding of bindings) {
    if (binding.variant !== undefined) return fail("MANAGED_DB_VARIANT_COMMIT_NOT_ENABLED");
    const intent = byId.get(binding.assetId);
    if (!intent || intent.ownerId !== scope.ownerId ||
        intent.buildProjectId !== scope.buildProjectId ||
        intent.objectKey !== binding.objectKey || intent.sha256 !== binding.sha256 ||
        intent.mimeType !== binding.mimeType || intent.byteLength !== binding.byteLength ||
        (intent.state !== "uploaded" && intent.state !== "committed")) {
      return fail("MANAGED_DB_ASSET_INTENT_UNVERIFIED");
    }
    if (intent.state === "uploaded") {
      if (intent.plannedBaseVersion !== baseVersion) {
        return fail("MANAGED_DB_ASSET_INTENT_STALE");
      }
      newlyUploaded.push(intent.assetId);
    }
  }
  return [...new Set(newlyUploaded)];
}


export function managedBinaryCatalogProjectEnabled(projectId:string, env:Readonly<Record<string,string|undefined>>=process.env):boolean {
  void env;
  return /^[A-Za-z0-9_-]{4,128}$/.test(projectId);
}
export function managedBinaryCatalogWritesEnabled(scope:ManagedBinaryScope, env:Readonly<Record<string,string|undefined>>=process.env):boolean {
  return managedBinaryCatalogProjectEnabled(scope.buildProjectId,env) && /^[A-Za-z0-9_-]{4,128}$/.test(scope.ownerId);
}

export function managedBinaryWriteLane(projectId:string, env:Readonly<Record<string,string|undefined>>=process.env): "general" | null {
  return managedBinaryCatalogProjectEnabled(projectId,env) ? "general" : null;
}

export function generalManagedProjectEligible(project:Readonly<{stackId:string|null;codeProject:Readonly<{visibility:string;shareToken:string|null}>}>):boolean {
  return project.stackId === "tanstack-start-v1" && project.codeProject.visibility === "private" && project.codeProject.shareToken === null;
}
