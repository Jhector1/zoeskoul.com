import {detachedNativeAvMime} from "@zoeskoul/build-executor-contracts";
import {assertZipAvSignature} from "./quickImportAvSignature";
import JSZip from "jszip";
import { Readable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { resolveWorkspaceFileCapability, isSafeWorkspaceRelativePath } from "@zoeskoul/code-contracts";
import { canonicalProjectDependencyManifest, PROJECT_DEPENDENCY_APPROVAL_PATH, assertNoUntrustedInstallControls } from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { assertBuildMediaImageSignature } from "@zoeskoul/build-application";
import { BUILD_SOURCE_WORKSPACE_POLICY, parseBuildWorkspaceMutation } from "./buildWorkspaceMutation";

export const IMPORT_MAX_ZIP_BYTES = 8 * 1024 * 1024;
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_FILES = BUILD_SOURCE_WORKSPACE_POLICY.maxFiles;
const ignored = new Set(["node_modules", ".git", ".ssh", ".next", ".output", ".tanstack", ".vite", ".turbo", "dist", "__macosx", ".ds_store", ".npmrc", ".pnpmfile.cjs", "pnpm-workspace.yaml", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", PROJECT_DEPENDENCY_APPROVAL_PATH, "routetree.gen.ts"]);
export class QuickImportError extends Error {}
function fail(message: string): never { throw new QuickImportError(message); }

export async function readBoundedImportBody(req: Request, max = IMPORT_MAX_ZIP_BYTES): Promise<Buffer> {
  if (Number(req.headers.get("content-length")) > max || !req.body) fail("Upload is missing or too large.");
  const reader = req.body.getReader();
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); fail("Upload exceeds the size limit."); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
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
  if(bytes.readUInt16LE(end+4)!==0||bytes.readUInt16LE(end+6)!==0||bytes.readUInt16LE(end+8)!==count||count>10000||offset+size!==end)fail("Unsupported ZIP directory.");
  let pos=offset;
  const names=new Set<string>();
  for(let i=0;i<count;i++){
    if(pos+46>end||bytes.readUInt32LE(pos)!==0x02014b50)fail("Invalid ZIP directory entry.");
    const nameLen=bytes.readUInt16LE(pos+28),extra=bytes.readUInt16LE(pos+30),comment=bytes.readUInt16LE(pos+32);
    const next=pos+46+nameLen+extra+comment;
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
  if (entries.length > 10_000) fail("ZIP has too many entries. Remove dependencies and generated output.");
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
  function folder(path: string): string | null {
    if (!path) return null;
    const existing = ids.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const name = parts.pop()!;
    const parentId = folder(parts.join("/"));
    const id = randomUUID();
    ids.set(path,id);
    nodes.push({id,kind:"folder",name,parentId,createdAt:now,updatedAt:now});
    return id;
  }
  for (const entry of selected) {
    const path = entry.name.slice(prefix.length);
    if (!safePath(path) || seen.has(path.toLowerCase()) || path.split("/").length > BUILD_SOURCE_WORKSPACE_POLICY.maxDepth) fail("ZIP contains duplicate or invalid source paths.");
    seen.add(path.toLowerCase());
    const capability=resolveWorkspaceFileCapability(path);
    const av=detachedNativeAvMime(path);
    const image=capability?.storage==="binary" && (IMAGE_MIMES.has(capability.mimeType)||av===capability.mimeType);
    if (capability?.storage!=="text" && !image) fail("Unsupported file: "+path+". ZIP supports text, PNG/JPEG/WebP and supported audio/video under public/.");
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
    if(image && capability?.storage==="binary"){
      try { if(av)assertZipAvSignature(bytes,capability.mimeType);else assertBuildMediaImageSignature(bytes,capability.mimeType); } catch { fail((av?"Invalid audio/video: ":"Invalid image: ")+path); }
      nodes.push({id,kind:"file",name,parentId,content:"",createdAt:now,updatedAt:now,binary:{
        encoding:"base64",data:bytes.toString("base64"),mimeType:capability.mimeType,sizeBytes:bytes.length,
        checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex"),
      }});
    }else nodes.push({id,kind:"file",name,parentId,content,createdAt:now,updatedAt:now});
    ids.set(path,id);
  }
  if(nodes.filter(n=>n.kind==="file"&&n.binary&&/^(?:audio|video)\//.test(n.binary.mimeType)).length>10)fail("ZIP contains too many audio/video files (maximum 10).");
  if(nodes.filter(n=>n.kind==="file"&&n.binary).length>150)fail("ZIP contains too many images (maximum 150).");
  const textFiles = new Map([...ids].flatMap(([path,id])=>{const node=nodes.find(n=>n.id===id);return node?.kind==="file"&&!node.binary?[[path,node.content] as const]:[];}));
  try { assertNoUntrustedInstallControls(textFiles); } catch { fail("ZIP contains unsupported package-manager controls."); }
  const manifest = nodes.find(node => node.id === ids.get("package.json"));
  const entryFileId = ids.get("src/router.tsx");
  const activeFileId = ids.get("src/routes/index.tsx") ?? entryFileId;
  if (manifest?.kind !== "file" || manifest.binary || !entryFileId || !activeFileId || !seen.has("src/routes/__root.tsx") || !seen.has("vite.config.ts")) fail("Expected a TanStack Start project with router, root route and Vite configuration.");
  let name: string;
  try {
    const pkg = JSON.parse(manifest.content);
    if (!pkg.dependencies?.["@tanstack/react-start"] || !pkg.dependencies?.["@tanstack/react-router"]) fail("TanStack Start dependencies are required.");
    canonicalProjectDependencyManifest(manifest.content);
    name = typeof pkg.name === "string" ? pkg.name.trim().slice(0,80) : "";
  } catch (error) { return fail(error instanceof Error ? error.message : "Invalid package manifest."); }
  return {title:name || "Imported project",workspace:parseBuildWorkspaceMutation({version:2,language:"web",nodes,openTabs:[activeFileId],activeFileId,entryFileId,stdin:"",expanded:[],leftPct:26})};
}
