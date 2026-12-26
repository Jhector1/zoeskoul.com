/** Pure server-only persistence policy; no Prisma import or live database mutation. */
import { ManagedBinaryRevisionError, type ManagedBinaryBinding, type ManagedBinaryScope } from "./managedBinaryRevision";

function fail(code: string): never { throw new ManagedBinaryRevisionError(code); }

/** No request-supplied object key can bypass the durable, project-owned intent journal. */
export type ManagedOriginalIntent = Readonly<{
    assetId: string;
    ownerId: string;
    buildProjectId: string;
    plannedBaseVersion: number;
    objectKey: string;
    sha256: string;
    mimeType: string;
    byteLength: number;
    state: string;
}>;

export function assertCommittedManagedBinaryIntents(
  bindings: readonly ManagedBinaryBinding[],
  scope: ManagedBinaryScope,
  baseVersion: number,
  intents: readonly ManagedOriginalIntent[],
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


/** The original object has exactly one persistence authority. The same
 * immutable manifest representation is used for a native intent or a ready
 * library original; neither digest matching nor a client key establishes it.
 * Historical reads must never accept an uncommitted native upload. */
export type ManagedLibraryOriginal = Readonly<{
  id:string; ownerId:string; buildProjectId:string; objectKey:string; origin?:string;
  sha256:string; mimeType:string; byteLength:bigint; visibility:string; state:string;
}>;
export function assertManagedOriginalBindings(input:Readonly<{
  scope:ManagedBinaryScope; sourceVersion:number; mode:"read"|"commit";
  bindings:readonly ManagedBinaryBinding[]; intents:readonly ManagedOriginalIntent[];
  originals:readonly ManagedLibraryOriginal[]; allowLibraryOriginals:boolean;
}>) {
  const {scope,sourceVersion,mode,bindings,intents,originals}=input;
  const byIntent=new Map(intents.map(row=>[row.assetId,row]));
  const byOriginal=new Map(originals.map(row=>[row.id,row]));
  if(byIntent.size!==intents.length||byOriginal.size!==originals.length)
    return fail("MANAGED_DB_ORIGINAL_AUTHORITY_AMBIGUOUS");
  const native:ManagedBinaryBinding[]=[];
  const libraryIds=new Set<string>();
  for(const binding of bindings){
    if(binding.variant||binding.ownerId!==scope.ownerId||binding.buildProjectId!==scope.buildProjectId)
      return fail("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
    const intent=byIntent.get(binding.assetId),original=byOriginal.get(binding.assetId);
    if(original?.origin==="managed"){
      if(intent?.state!=="committed"||original.ownerId!==scope.ownerId||original.buildProjectId!==scope.buildProjectId||
         original.visibility!=="private"||original.state!=="ready"||original.objectKey!==binding.objectKey||
         original.sha256!==binding.sha256||original.mimeType!==binding.mimeType||original.byteLength!==BigInt(binding.byteLength))
        return fail("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
    }else if(intent&&original)return fail("MANAGED_DB_ORIGINAL_AUTHORITY_AMBIGUOUS");
    if(intent){
      if(!Number.isSafeInteger(intent.plannedBaseVersion)||intent.plannedBaseVersion<0||intent.plannedBaseVersion>=sourceVersion||
        (mode==="read"&&intent.state!=="committed"))return fail("MANAGED_DB_ASSET_INTENT_UNVERIFIED");
      native.push(binding);continue;
    }
    if(!input.allowLibraryOriginals||!original||original.ownerId!==scope.ownerId||original.buildProjectId!==scope.buildProjectId||
      original.visibility!=="private"||original.state!=="ready"||original.objectKey!==binding.objectKey||
      original.sha256!==binding.sha256||original.mimeType!==binding.mimeType||original.byteLength!==BigInt(binding.byteLength))
      return fail("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
    libraryIds.add(binding.assetId);
  }
  const newIds=assertCommittedManagedBinaryIntents(native,scope,sourceVersion-1,intents);
  return {newIds,nativeIds:[...new Set(native.map(b=>b.assetId))],libraryIds:[...libraryIds]};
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
