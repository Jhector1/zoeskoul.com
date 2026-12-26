import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { createOwnedReactPreviewBuildRequestFromSavedSource, createOwnedDetachedReactPreviewSourceFromSavedSource } from "@/lib/build/reactPreviewServer";
import { parseDetachedTanstackBuildRequest } from "@zoeskoul/build-executor-contracts";
import {MANAGED_BINARY_READ_CONCURRENCY} from "./managedBinaryWorkspace";
import { createPreviewAuthorityMediaCache } from "./previewAuthorityMediaCache";
import { matchesSavedTanstackPreviewRequest } from "@/lib/build/reactPreviewSourceAttestation";

const mediaCache=createPreviewAuthorityMediaCache();
const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]{1,160}$/;
const ACTOR_PATTERN = /^u:[a-f0-9]{64}$/;

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** ZoeBuild-only DB authority; the caller is a separately authenticated Runner
 * service. No browser-supplied user ID, workspace, owner or dependency approval
 * is trusted. This function is safe to invoke repeatedly (before AND after a
 * potential write), and deliberately never returns source or user data.
 */
export async function resolveSavedPreviewOwner(input: Readonly<{
  actorKey: unknown;
  request: unknown;
}>) {
  const actorKey = input.actorKey;
  const request = input.request;
  if (typeof actorKey !== "string" || !ACTOR_PATTERN.test(actorKey) ||
      !request || typeof request !== "object" || Array.isArray(request)) return null;
  const record = request as Record<string, unknown>;
  if (typeof record.buildProjectId !== "string" ||
      !PROJECT_ID_PATTERN.test(record.buildProjectId) ||
      !Number.isSafeInteger(record.sourceVersion) || Number(record.sourceVersion) < 1) return null;

  // The owner is read from the database, not asserted in the request body.
  const row = await prisma.buildProject.findFirst({
    where: {
      id: record.buildProjectId,
      status: { not: "archived" },
      codeProject: { archivedAt: null },
    },
    select: { codeProject: { select: { ownerId: true } } },
  });
  const ownerId = row?.codeProject.ownerId;
  if (!ownerId || !equal(actorKey, await requireRunnerActorKey(ownerId))) return null;

  return { access: { userId: ownerId, entitlements: [] }, buildProjectId: record.buildProjectId, sourceVersion: record.sourceVersion };
}

export async function attestCurrentTanstackSavedPreviewSource(input: Readonly<{actorKey: unknown; request: unknown}>): Promise<boolean> {
  const source = await resolveSavedPreviewOwner(input);
  if (!source) return false;
  // Phase 4A performs all of the persisted-workspace, revision, TanStack
  // specification and signed dependency checks using the owner-scoped reader.
  // Any changed revision/bytes or revoked owner must fail closed.
  try {
    const saved = await createOwnedReactPreviewBuildRequestFromSavedSource(source);
    return matchesSavedTanstackPreviewRequest(input.request, saved);
  } catch {
    return false;
  }
}

export type DetachedAuthorityStage = "manifest_parse" | "owner_check" | "saved_source_preparation" |
  "manifest_identity" | "text_match" | "binary_descriptor" | "binary_integrity" | "head_recheck" | "verified";

/** Private service-only read. Re-authorize the current persisted revision and
 * exact complete manifest, then return raw bytes in submitted manifest order.
 * No storage key, arbitrary URL, browser identity or cache is accepted. */
export async function readCurrentDetachedTanstackSavedPreviewMedia(input: Readonly<{
  actorKey: unknown; request: unknown;
  reportStage?: (stage: DetachedAuthorityStage) => void;
  mode?: "read"|"attest";
  reportCache?: (stats:{cacheHits:number;r2Reads:number;r2Bytes:number})=>void;
}>): Promise<Uint8Array | null> {
  input.reportStage?.("manifest_parse");
  let submitted;
  try { submitted = parseDetachedTanstackBuildRequest(input.request); }
  catch { return null; }
  input.reportStage?.("owner_check");
  const owner = await resolveSavedPreviewOwner(input);
  if (!owner) return null;
  try {
    input.reportStage?.("saved_source_preparation");
    const cache=mediaCache.begin({ownerId:owner.access.userId,buildProjectId:owner.buildProjectId,
      sourceVersion:submitted.sourceVersion},input.mode??"read",async key=>
        (await import("./managedBinaryR2Read")).readManagedBinaryR2Object(key));
    const source=await createOwnedDetachedReactPreviewSourceFromSavedSource(owner,cache.readObject);
    const {request:saved,readBinary}=source;
    input.reportStage?.("manifest_identity");
    if (saved.buildProjectId !== submitted.buildProjectId || saved.sourceVersion !== submitted.sourceVersion ||
        saved.stackId !== submitted.stackId || saved.templateId !== submitted.templateId ||
        saved.files.length !== submitted.files.length || saved.binaryManifest.length !== submitted.binaryManifest.length)
      return null;
    input.reportStage?.("text_match");
    const texts = new Map(saved.files.map(file => [file.path, file.content]));
    if (!submitted.files.every(file => texts.has(file.path) && texts.get(file.path) === file.content)) return null;
    const binaries = new Map(saved.binaryManifest.map(file => [file.path, file]));
    // Reject every changed descriptor before any object read.

    for (const descriptor of submitted.binaryManifest) {
      input.reportStage?.("binary_descriptor");
      const pinned = binaries.get(descriptor.path);
      if (!pinned || pinned.mimeType !== descriptor.mimeType || pinned.sizeBytes !== descriptor.sizeBytes ||
          pinned.checksum !== descriptor.checksum) return null;
    }
    const total=submitted.binaryManifest.reduce((sum,file)=>sum+file.sizeBytes,0);
    const result=input.mode==="attest"?new Uint8Array(0):new Uint8Array(total);
    let offset=0;
    for(let i=0;i<submitted.binaryManifest.length;i+=MANAGED_BINARY_READ_CONCURRENCY){
      input.reportStage?.("binary_integrity");
      const batch=submitted.binaryManifest.slice(i,i+MANAGED_BINARY_READ_CONCURRENCY);
      const reads=await Promise.allSettled(batch.map(async descriptor=>{
        const bytes=await readBinary(descriptor.path);
        if(bytes.byteLength!==descriptor.sizeBytes||`sha256:${createHash("sha256").update(bytes).digest("hex")}`!==descriptor.checksum)throw Error("PREVIEW_BINARY_INTEGRITY_FAILURE");
        return bytes;
      }));
      // Drain in-flight reads on failure. Never expose a partially verified response.
      for(const read of reads){
        if(read.status!=="fulfilled")return null;
        if(input.mode!=="attest"){result.set(read.value,offset);offset+=read.value.byteLength;}
      }
    }
    // Recheck current ownership and source head after potentially slow R2 reads.
    input.reportStage?.("head_recheck");
    const head = "recheck" in source?await source.recheck():await prisma.buildProject.findFirst({where:{id:owner.buildProjectId,
      status:{not:"archived"},
      codeProject:{archivedAt:null,ownerId:owner.access.userId,currentVersion:submitted.sourceVersion}},select:{id:true}});
    if (!head) return null;
    cache.commitVerifiedRead();
    input.reportCache?.(cache.stats());
    // Attestation callers require only success; all byte and head checks above
    // still run. Do not allocate an aggregate media buffer for a boolean reply.
    input.reportStage?.("verified");
    return result;
  } catch { return null; }
}
