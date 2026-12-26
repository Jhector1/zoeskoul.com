import { readBoundedRequestBody } from "../commerce/readBoundedRequestBody";
import {detachedNativeAvMime,websitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import {assertWebsitePassiveAssetStructure} from "./websitePassiveAssetStructure";
import {assertZipAvSignature} from "./quickImportAvSignature";
import JSZip from "jszip";
import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { resolveWorkspaceFileCapability, isSafeWorkspaceRelativePath } from "@zoeskoul/code-contracts";
import { prepareCompatibleProject,normalizeImportDependencies, canonicalProjectDependencyManifest, PROJECT_DEPENDENCY_APPROVAL_PATH, assertNoUntrustedInstallControls } from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { assertBuildMediaImageSignature } from "@zoeskoul/build-application";
import { BUILD_SOURCE_WORKSPACE_POLICY, parseBuildWorkspaceMutation } from "./buildWorkspaceMutation";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";

export const IMPORT_MAX_ZIP_BYTES = ZOEBUILD_PROJECT_LIMITS.maxZipBytes;
const ZIP_MAX_ENTRIES = ZOEBUILD_PROJECT_LIMITS.maxZipEntries;
const ZIP_MAX_DECLARED_EXPANDED_BYTES = ZOEBUILD_PROJECT_LIMITS.maxZipDeclaredExpandedBytes;
const ZIP_MAX_EXPANSION_RATIO = ZOEBUILD_PROJECT_LIMITS.maxZipExpansionRatio;
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);
const MAX_FILES = Math.min(ZOEBUILD_PROJECT_LIMITS.maxImportFiles, ZOEBUILD_PROJECT_LIMITS.maxFiles);
const ignored = new Set(["node_modules", ".git", ".ssh", ".next", ".output", ".tanstack", ".vite", ".turbo", "dist", "__macosx", ".ds_store", ".npmrc", ".pnpmfile.cjs", "pnpm-workspace.yaml", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", PROJECT_DEPENDENCY_APPROVAL_PATH, "routetree.gen.ts"]);
export class QuickImportError extends Error {}
function fail(message: string): never { throw new QuickImportError(message); }

export async function readBoundedImportBody(req: Request, max = IMPORT_MAX_ZIP_BYTES): Promise<Buffer> {
  if (Number(req.headers.get("content-length")) > max || !req.body) fail("Upload is missing or too large.");
  const bytes = await readBoundedRequestBody(req, max, { ignoreContentLength: true });
  if (bytes === null) fail("Upload exceeds the size limit.");
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function safePath(path: string) {
  return path === path.trim() && !path.includes("\\") && !path.includes(":") &&
    isSafeWorkspaceRelativePath(path) && path.split("/").every(part => part === part.trim() && !/[\x00-\x1f\x7f]/.test(part));
}
function skip(path: string) {
  return path.split("/").some(part => ignored.has(part.toLowerCase()) || /^\.env(?:\.|$)/i.test(part) || /\.(?:pem|key|p12|pfx)$/i.test(part));
}
function assertZipDirectory(bytes: Buffer) {
  // ZIP32 only, bounded central directory, no duplicate raw entry names.
  let end = -1;
  for (let i=bytes.length-22; i>=Math.max(0,bytes.length-65557);i--) {
    if(bytes.readUInt32LE(i)===0x06054b50 && i+22+bytes.readUInt16LE(i+20)===bytes.length){end=i;break;}
  }
  if(end<0)fail("Invalid ZIP directory.");
  const count=bytes.readUInt16LE(end+10),size=bytes.readUInt32LE(end+12),offset=bytes.readUInt32LE(end+16);
  if(bytes.readUInt16LE(end+4)!==0||bytes.readUInt16LE(end+6)!==0||bytes.readUInt16LE(end+8)!==count||count>ZIP_MAX_ENTRIES||offset+size!==end)fail("Unsupported ZIP directory.");
  let pos=offset;
  let declaredExpandedBytes=0;
  let declaredCompressedBytes=0;
  const names=new Set<string>();
  for(let i=0;i<count;i++){
    if(pos+46>end||bytes.readUInt32LE(pos)!==0x02014b50)fail("Invalid ZIP directory entry.");
    const compressedBytes=bytes.readUInt32LE(pos+20), expandedBytes=bytes.readUInt32LE(pos+24);
    const nameLen=bytes.readUInt16LE(pos+28),extra=bytes.readUInt16LE(pos+30),comment=bytes.readUInt16LE(pos+32);
    const next=pos+46+nameLen+extra+comment;
    if(compressedBytes===0xffffffff||expandedBytes===0xffffffff)fail("ZIP64 archives are not supported.");
    declaredCompressedBytes+=compressedBytes; declaredExpandedBytes+=expandedBytes;
    if(declaredExpandedBytes>ZIP_MAX_DECLARED_EXPANDED_BYTES ||
       declaredExpandedBytes>Math.max(1,declaredCompressedBytes)*ZIP_MAX_EXPANSION_RATIO) fail("ZIP expansion exceeds the safe import limit.");
    if(!nameLen||next>end)fail("Invalid ZIP directory entry.");
    const key=bytes.subarray(pos+46,pos+46+nameLen).toString("hex");
    if(names.has(key))fail("ZIP contains duplicate entries.");
    names.add(key);pos=next;
  }
  if(pos!==end)fail("Invalid ZIP directory size.");
}
export async function parseQuickImportZip(bytes: Buffer): Promise<{workspace: WorkspaceStateV2; title: string}> {
  if (!bytes.length || bytes.length > IMPORT_MAX_ZIP_BYTES) fail("ZIP exceeds the size limit.");
  assertZipDirectory(bytes);
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { return fail("Invalid or unsupported ZIP archive."); }
  const entries = Object.values(zip.files);
  if (entries.length > ZIP_MAX_ENTRIES) fail("ZIP has too many entries. Remove dependencies and generated output.");
  const files = entries.filter(entry => !entry.dir).map(entry => {
    const original = entry.unsafeOriginalName ?? entry.name;
    if (!safePath(original) || original !== entry.name) fail("ZIP contains an unsafe path.");
    if (typeof entry.unixPermissions === "number" && (entry.unixPermissions & 0o170000) === 0o120000) fail("ZIP contains a symbolic link.");
    return entry;
  }).filter(entry => !skip(entry.name));
  const roots = files.filter(entry => entry.name === "package.json" || /^[^/]+\/package\.json$/.test(entry.name));
  const root = roots.find(entry => entry.name === "package.json") ?? (roots.length === 1 ? roots[0] : undefined);
  if (!root) fail("ZIP must contain a single TanStack Start project root.");
  const prefix = root.name.slice(0, -"package.json".length);
  const selected = files.filter(entry => entry.name.startsWith(prefix));
  if (!selected.length || selected.length > MAX_FILES) fail("Source has too many files.");
  const nodes: WorkspaceStateV2["nodes"] = [];
  const ids = new Map<string, string>();
  const seen = new Set<string>();
  const now = Date.now();
  let total = 0;
  let binaryCount = 0;
  // Admit the entire source manifest before opening any decompression streams.
  const admitted = selected.map(entry => {
    const path = entry.name.slice(prefix.length);
    if (!safePath(path) || seen.has(path.toLowerCase()) || path.split("/").length > BUILD_SOURCE_WORKSPACE_POLICY.maxDepth) fail("ZIP contains duplicate or invalid source paths.");
    seen.add(path.toLowerCase());
    const capability=resolveWorkspaceFileCapability(path);
    const av=detachedNativeAvMime(path);
    const passive=websitePassiveAssetMime(path);
    const image=capability?.storage==="binary" && (IMAGE_MIMES.has(capability.mimeType)||av===capability.mimeType||passive===capability.mimeType);
    if (capability?.storage!=="text" && !image) fail("Unsupported file: "+path+". ZIP supports text, PNG/JPEG/WebP/AVIF/GIF/ICO, WOFF/WOFF2/TTF/OTF, PDF and supported audio/video under public/.");
    if (image && ++binaryCount > ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles) fail(`ZIP contains too many media files (maximum ${ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles}).`);
    return { entry, path, capability, av, passive, image };
  });
  function assertNodeCapacity() {
    if (nodes.length >= ZOEBUILD_PROJECT_LIMITS.maxNodes) fail("Source has too many nodes.");
  }
  function folder(path: string): string | null {
    if (!path) return null;
    const existing = ids.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts.pop()!;
    const parentId = folder(parts.join("/"));
    const id = randomUUID();
    ids.set(path,id);
    assertNodeCapacity();
    nodes.push({id,kind:"folder",name,parentId,createdAt:now,updatedAt:now});
    return id;
  }
  for (const { entry, path, capability, av, passive, image } of admitted) {
    const maxFileBytes=image?BUILD_SOURCE_WORKSPACE_POLICY.maxUploadFileBytes:BUILD_SOURCE_WORKSPACE_POLICY.maxFileContentBytes;
    const chunks: Buffer[] = [];
    let length = 0;
    const source = entry.nodeStream("nodebuffer");
    const stream = new Readable().wrap(source);
    for await (const chunk of stream) {
      const data = Buffer.from(chunk);
      length += data.length; total += data.length;
      if (length > maxFileBytes || total > BUILD_SOURCE_WORKSPACE_POLICY.maxWorkspaceBytes) { source.pause(); fail("Uncompressed source exceeds the size limit."); }
      chunks.push(data);
    }
    const bytes=Buffer.concat(chunks);
    let content="";
    if (!image) {
      try { content = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes); } catch { return fail("Source must be valid UTF-8."); }
      if (content.includes("\0")) fail("Source contains binary data.");
    }
    const parts = path.split("/");
    const name = parts.pop()!;
    const parentId = folder(parts.join("/"));
    const id = randomUUID();
    assertNodeCapacity();
    if(image && capability?.storage==="binary"){
      try { if(passive)assertWebsitePassiveAssetStructure(bytes,capability.mimeType);else if(av)assertZipAvSignature(bytes,capability.mimeType);else assertBuildMediaImageSignature(bytes,capability.mimeType); } catch { fail((av?"Invalid audio/video: ":"Invalid image: ")+path); }
      nodes.push({id,kind:"file",name,parentId,content:"",createdAt:now,updatedAt:now,binary:{
        encoding:"base64",data:bytes.toString("base64"),mimeType:capability.mimeType,sizeBytes:bytes.length,
        checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex"),
      }});
    }else nodes.push({id,kind:"file",name,parentId,content,createdAt:now,updatedAt:now});
    ids.set(path,id);
  }
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const textFiles = new Map([...ids].flatMap(([path,id])=>{const node=nodesById.get(id);return node?.kind==="file"&&!node.binary?[[path,node.content] as const]:[];}));
  try { assertNoUntrustedInstallControls(textFiles); } catch { fail("ZIP contains unsupported package-manager controls."); }
  const manifest = nodes.find(node => node.id === ids.get("package.json"));
  const entryFileId = ids.get("src/router.tsx")??ids.get("src/routes/__root.tsx");
  const activeFileId = ids.get("src/routes/index.tsx") ?? entryFileId;
  if (manifest?.kind !== "file" || manifest.binary || !entryFileId || !activeFileId || !seen.has("src/routes/__root.tsx")) fail("Expected a TanStack Start project with router, root route and Vite configuration.");
  let name: string;
  try {
    const normalized=normalizeImportDependencies(textFiles);
    if(normalized)manifest.content=normalized;
    const pkg = JSON.parse(manifest.content);
    if (!pkg.dependencies?.["@tanstack/react-start"] || !pkg.dependencies?.["@tanstack/react-router"]) fail("TanStack Start dependencies are required.");
    canonicalProjectDependencyManifest(manifest.content);
    name = typeof pkg.name === "string" ? pkg.name.trim().slice(0,80) : "";
  } catch (error) { return fail(error instanceof Error ? error.message : "Invalid package manifest."); }
  const imported=parseBuildWorkspaceMutation({version:2,language:"web",nodes,openTabs:[activeFileId],activeFileId,entryFileId,stdin:"",expanded:[],leftPct:26});
  const {workspace,inspection}=prepareCompatibleProject(imported,1);
  const entry=workspace.nodes.find(n=>n.kind==="file"&&n.name==="router.tsx"&&n.parentId===ids.get("src"));
  if(!inspection.profile||!entry||!workspace.nodes.some(n=>n.kind==="file"&&n.parentId===null&&n.name==="vite.config.ts"))
    fail("The source needs a supported TanStack router and Vite configuration.");
  return {title:name || "Imported project",workspace:parseBuildWorkspaceMutation({...workspace,entryFileId:entry!.id})};
}
