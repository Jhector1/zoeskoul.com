/**
 * AI4B4E2B1: private, server-side boundary between canonical inline FullIDE
 * workspaces and R2-backed versioned source snapshots.
 *
 * Source writes persist BOTH the stripped snapshot and its revision manifest
 * through the owner-scoped compare-and-swap commit port. Consumers that need
 * binary bytes must hydrate the snapshot before passing it to FullIDE or the
 * Runner. Never pass a stripped snapshot alone to either runtime.
 */
import {EDITOR_REFERENCE_WORKSPACE_FORMAT} from "./editorReferenceWorkspaceFormat";
import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import {createHash} from "node:crypto";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {
  ManagedBinaryRevisionError,
  matchesManagedBinaryReference,
  createVerifiedManagedBinaryReader,
  validateManagedBinaryRevision,
  type ManagedBinaryRevision,
  type ManagedBinaryScope,
} from "./managedBinaryRevision";

type Binary = Readonly<{
  encoding: string;
  data: string;
  mimeType: string;
  sizeBytes: number;
  checksum?: string;
}>;

export type ManagedWorkspaceNode = Readonly<{
  id: string;
  kind: "folder" | "file";
  name: string;
  parentId: string | null;
  content?: string;
  binary?: Binary;
}>;

export type ManagedWorkspace = Readonly<{
  nodes: readonly ManagedWorkspaceNode[];
}>;

/** An explicit envelope prevents a stripped snapshot from masquerading as FullIDE state. */
export type ManagedBinaryStoredSnapshot<W extends ManagedWorkspace> = Readonly<{
  format: "zoebuild-r2-binary-snapshot-v1";
  sourceVersion: number;
  workspace: W;
}>;

const MAX_BINARY_BYTES = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const MAX_TOTAL_BINARY_BYTES = ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes;
const MAX_IMAGE_FILES = ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles;
export const MANAGED_BINARY_READ_CONCURRENCY = 3;
const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);


function fail(code: string): never {
  throw new ManagedBinaryRevisionError(code);
}

export function exactPathMap(nodes: readonly ManagedWorkspaceNode[]): Map<string, string> {
  if (!Array.isArray(nodes) || nodes.length > ZOEBUILD_PROJECT_LIMITS.maxNodes) fail("MANAGED_WORKSPACE_INVALID");
  const byId = new Map<string, ManagedWorkspaceNode>();
  const siblings = new Set<string>();
  for (const node of nodes) {
    if (!node || typeof node.id !== "string" || !node.id || byId.has(node.id) ||
        (node.kind !== "file" && node.kind !== "folder") ||
        typeof node.name !== "string" || !node.name || node.name.trim() !== node.name ||
        node.name === "." || node.name === ".." || node.name.includes("/") ||
        node.name.includes("\\") || node.name.includes("\0") ||
        (node.parentId !== null && typeof node.parentId !== "string")) {
      fail("MANAGED_WORKSPACE_NODE_INVALID");
    }
    const sibling = `${node.parentId ?? "<root>"}\u001f${node.name.toLocaleLowerCase("en-US")}`;
    if (siblings.has(sibling)) fail("MANAGED_WORKSPACE_SIBLING_CONFLICT");
    siblings.add(sibling);
    byId.set(node.id, node);
  }
  const pathById = new Map<string, string>();
  const depthById=new Map<string,number>();
  const visiting = new Set<string>();
  function visit(id: string): string {
    const cached = pathById.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) fail("MANAGED_WORKSPACE_PARENT_CYCLE");
    if(visiting.size>=ZOEBUILD_PROJECT_LIMITS.maxDepth)fail("MANAGED_WORKSPACE_DEPTH_LIMIT");
    const node = byId.get(id);
    if (!node) fail("MANAGED_WORKSPACE_PARENT_MISSING");
    visiting.add(id);
    const parent = node.parentId === null ? "" : (() => {
      const upper = byId.get(node.parentId!);
      if (!upper || upper.kind !== "folder") fail("MANAGED_WORKSPACE_PARENT_INVALID");
      return `${visit(upper.id)}/`;
    })();
    visiting.delete(id);
    const depth=node.parentId===null?1:(depthById.get(node.parentId)??0)+1;
    if(depth>ZOEBUILD_PROJECT_LIMITS.maxDepth)fail("MANAGED_WORKSPACE_DEPTH_LIMIT");
    depthById.set(id,depth);
    const path = parent + node.name;
    pathById.set(id, path);
    return path;
  }
  for (const id of byId.keys()) visit(id);
  return pathById;
}

function assertManifestMatchesWorkspace<W extends ManagedWorkspace>(
  workspace: W,
  revision: ManagedBinaryRevision,
  expectInline: boolean,
  retainedReferences?:WorkspaceBinaryReferences,
): Map<string, string> {
  const paths = exactPathMap(workspace.nodes);
  const byId = new Map(workspace.nodes.map(node => [node.id, node]));
  const managed = new Set<string>();
  for (const binding of revision.bindings) {
    const node = byId.get(binding.nodeId);
    if (!node || node.kind !== "file" || paths.get(binding.nodeId) !== binding.path) {
      fail("MANAGED_WORKSPACE_BINDING_MISMATCH");
    }
    if (node.content !== "") fail("MANAGED_WORKSPACE_MANAGED_CONTENT_INVALID");
    if (expectInline && !node.binary && !retainedReferences?.has(node.id)) fail("MANAGED_WORKSPACE_INLINE_BYTES_MISSING");
    if (!expectInline && node.binary !== undefined) fail("MANAGED_WORKSPACE_STRIPPED_BYTES_PRESENT");
    managed.add(binding.nodeId);
  }
  // A private managed image must never evade the manifest. Other binary types
  // deliberately retain the legacy inline storage until separately supported.
  for (const node of workspace.nodes) {
    if (node.kind === "file" && node.binary && IMAGE_MIME.has(node.binary.mimeType) &&
        !managed.has(node.id)) {
      fail("MANAGED_WORKSPACE_UNBOUND_IMAGE");
    }
  }
  return paths;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function decodeInline(binary: Binary, mimeType: string, byteLength: number): Uint8Array {
  if (binary.encoding !== "base64" || binary.mimeType !== mimeType ||
      !Number.isSafeInteger(binary.sizeBytes) || binary.sizeBytes !== byteLength ||
      byteLength <= 0 || byteLength > MAX_BINARY_BYTES ||
      typeof binary.data !== "string" || binary.data.length !== 4*Math.ceil(byteLength/3)) {
    fail("MANAGED_WORKSPACE_INLINE_INVALID");
  }
  const bytes = Buffer.from(binary.data, "base64");
  if (bytes.length !== byteLength || bytes.toString("base64") !== binary.data) {
    fail("MANAGED_WORKSPACE_INLINE_INVALID");
  }
  return bytes;
}

/**
 * Validate all canonical inline image bytes BEFORE proposing a stripped source.
 * The immutable revision metadata stays in a trusted, separate DB record.
 */
export async function stripVerifiedManagedBinaryWorkspace<W extends ManagedWorkspace>(input: Readonly<{
  scope: ManagedBinaryScope;
  revision: ManagedBinaryRevision;
  sourceVersion: number;
  workspace: W;
  retainedReferences?:WorkspaceBinaryReferences;
}>): Promise<ManagedBinaryStoredSnapshot<W>> {
  const revision = validateManagedBinaryRevision(input.revision, input.scope, input.sourceVersion);
  assertManifestMatchesWorkspace(input.workspace, revision, true,input.retainedReferences);
  const byId = new Map(input.workspace.nodes.map(node => [node.id, node]));
  let totalBytes = 0;
  let retainedCount=0;
  for (const binding of revision.bindings) {
    const node = byId.get(binding.nodeId)!;
    const reference=input.retainedReferences?.get(binding.nodeId);
    if(reference){
      if(node.binary!==undefined||!matchesManagedBinaryReference(binding,reference))fail("MANAGED_WORKSPACE_RETAINED_REFERENCE_INVALID");
      retainedCount++;
      totalBytes+=binding.byteLength;
      if(totalBytes>MAX_TOTAL_BINARY_BYTES)fail("MANAGED_WORKSPACE_TOTAL_LIMIT");
      continue;
    }
    const bytes = decodeInline(node.binary!, binding.mimeType, binding.byteLength);
    if (sha256(bytes) !== binding.sha256) fail("MANAGED_WORKSPACE_INLINE_HASH_MISMATCH");
    if (node.binary!.checksum && node.binary!.checksum !== `sha256:${binding.sha256}`) {
      fail("MANAGED_WORKSPACE_INLINE_CHECKSUM_INVALID");
    }
    totalBytes += bytes.length;
    if (totalBytes > MAX_TOTAL_BINARY_BYTES) fail("MANAGED_WORKSPACE_TOTAL_LIMIT");
  }
  if(retainedCount!==(input.retainedReferences?.size??0))fail("MANAGED_WORKSPACE_RETAINED_REFERENCE_INVALID");
  const boundIds = new Set(revision.bindings.map(binding => binding.nodeId));
  const nodes = input.workspace.nodes.map(node => {
    if (!boundIds.has(node.id)) return { ...node };
    const {binary: _removedBinary, ...withoutBinary} = node;
    void _removedBinary;
    return withoutBinary;
  });
  const stripped = { ...input.workspace, nodes } as unknown as W;
  assertManifestMatchesWorkspace(stripped, revision, false);
  return {format:"zoebuild-r2-binary-snapshot-v1", sourceVersion: input.sourceVersion, workspace:stripped};
}

/** Shared exact snapshot/manifest admission, with zero object-store I/O. */
function validateStoredManagedBinaryWorkspace<W extends ManagedWorkspace>(input:Readonly<{
  scope:ManagedBinaryScope;revision:ManagedBinaryRevision;sourceVersion:number;stored:ManagedBinaryStoredSnapshot<W>;
}>){
  const revision = validateManagedBinaryRevision(input.revision, input.scope, input.sourceVersion);
  if (input.stored?.format !== "zoebuild-r2-binary-snapshot-v1" ||
      input.stored.sourceVersion !== input.sourceVersion || !input.stored.workspace) {
    fail("MANAGED_WORKSPACE_SNAPSHOT_VERSION_MISMATCH");
  }
  assertManifestMatchesWorkspace(input.stored.workspace, revision, false);
  if (revision.bindings.length > MAX_IMAGE_FILES) fail("MANAGED_WORKSPACE_IMAGE_LIMIT");
  let totalBytes = 0;
  // Check the complete byte budget before starting any external reads.
  for (const binding of revision.bindings) {
    if (binding.byteLength > MAX_BINARY_BYTES) fail("MANAGED_WORKSPACE_FILE_LIMIT");
    totalBytes += binding.byteLength;
    if (totalBytes > MAX_TOTAL_BINARY_BYTES) fail("MANAGED_WORKSPACE_TOTAL_LIMIT");
  }
  return {revision};
}

/** Explicit editor wire envelope, never a canonical inline workspace. Only
 * immutable metadata is projected; unbound legacy binary fields stay inline.
 * No object keys, owner identifiers, asset grants or URLs cross this boundary. */
export function projectVerifiedManagedBinaryWorkspace<W extends ManagedWorkspace>(input:Readonly<{
  scope:ManagedBinaryScope;revision:ManagedBinaryRevision;sourceVersion:number;stored:ManagedBinaryStoredSnapshot<W>;
}>){
  const {revision}=validateStoredManagedBinaryWorkspace(input);
  return {format:EDITOR_REFERENCE_WORKSPACE_FORMAT,sourceVersion:input.sourceVersion,
    workspace:input.stored.workspace,
    references:revision.bindings.map(({nodeId,path,mimeType,byteLength,sha256})=>({nodeId,path,mimeType,sizeBytes:byteLength,checksum:`sha256:${sha256}`}))};
}

/**
 * Recreate the legacy canonical FullIDE workspace in memory, without changing
 * the stored snapshot. R2 keys never enter the returned workspace. Fails closed
 * before any bytes are returned to a caller if a binding or R2 object is bad.
 */
export async function hydrateVerifiedManagedBinaryWorkspace<W extends ManagedWorkspace>(input: Readonly<{
  scope: ManagedBinaryScope;
  revision: ManagedBinaryRevision;
  sourceVersion: number;
  stored: ManagedBinaryStoredSnapshot<W>;
  readObject: (objectKey: string) => Promise<Uint8Array | null>;
}>): Promise<W> {
  const {revision}=validateStoredManagedBinaryWorkspace(input);
  // Bounded batches of immutable, independently verified objects. Drain a
  // failed batch before propagating its first error; never expose partial
  // hydration or start later batches after failure. No authorization caching.
  const loaded = new Map<string, Binary>();
  const readVerified=createVerifiedManagedBinaryReader({...input,revision});
  for (let offset = 0; offset < revision.bindings.length; offset += MANAGED_BINARY_READ_CONCURRENCY) {
    const batch = revision.bindings.slice(offset, offset + MANAGED_BINARY_READ_CONCURRENCY);
    const results = await Promise.allSettled(batch.map(async binding => {
      const bytes = await readVerified(binding.nodeId);
      const binary: Binary = {
        encoding:"base64", data:Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength).toString("base64"),
        mimeType:binding.mimeType,sizeBytes:binding.byteLength,
        checksum:`sha256:${binding.sha256}`,
      };
      return {nodeId:binding.nodeId,binary};
    }));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      loaded.set(result.value.nodeId,result.value.binary);
    }
  }
  const nodes = input.stored.workspace.nodes.map(node => {
    const binary = loaded.get(node.id);
    return binary ? {...node,binary} : {...node};
  });
  const hydrated = {...input.stored.workspace,nodes} as unknown as W;
  assertManifestMatchesWorkspace(hydrated, revision, true);
  return hydrated;
}
