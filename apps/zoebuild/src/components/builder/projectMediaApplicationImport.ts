import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import {workspaceFileBinaryMetadata} from "@zoeskoul/learner-workspace/lib/ide/workspaceFileContent";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {workspaceBase64DecodedByteLength} from "@zoeskoul/code-contracts";
import type {PrivateProjectImage} from "./projectMediaClient";
import {applicationBinaryPath,MAX_APPLICATION_IMAGE_BYTES,replaceApplicationBinaryNodes} from "../../lib/build/projectApplicationBinary";
export {MAX_APPLICATION_IMAGE_BYTES} from "../../lib/build/projectApplicationBinary";

/**
 * Explicit owner-initiated copy from the private media gallery to public app
 * source. Private gallery virtual nodes and private object keys never enter
 * the canonical workspace. The ordinary versioned source-save is still required.
 */
const APPLICATION_ID_PREFIX = "zoebuild_app_media_";

function reject(message: string): never { throw new Error(message); }

export function copyPrivateRasterIntoApplication(args: Readonly<{
  source: WorkspaceStateV2;
  binaryReferences?:WorkspaceBinaryReferences;
  asset: PrivateProjectImage;
  base64: string;
  checksum: string;
  replaceSelected?: boolean;
  timestamp: number;
  newFolderId: () => string;
}>): WorkspaceStateV2 {
  const {source,asset,base64,checksum,timestamp,newFolderId} = args;
  const extension = asset.mimeType === "image/png" ? "png" : asset.mimeType === "image/jpeg" ? "jpg" : asset.mimeType === "image/webp" ? "webp" : null;
  if (!extension || asset.byteLength < 1 ||
      asset.byteLength > MAX_APPLICATION_IMAGE_BYTES ||
      !/^asset_[a-f0-9]{32}$/.test(asset.id) ||
      !/^sha256:[0-9a-f]{64}$/.test(checksum) ||
      /\s/.test(base64) || workspaceBase64DecodedByteLength(base64) !== asset.byteLength) {
    return reject("Only verified PNG, JPEG or WebP images up to 64 MiB can be added to application source.");
  }
  if (source.nodes.length > ZOEBUILD_PROJECT_LIMITS.maxNodes) return reject("Project node limit reached.");
  const nodes = [...source.nodes];
  const ids = new Set(nodes.map(node => node.id));
  const fileId = APPLICATION_ID_PREFIX + asset.id;
  const filename = `${asset.id}.${extension}`;
  const binary = {encoding:"base64" as const,data:base64,mimeType:asset.mimeType as "image/png"|"image/jpeg"|"image/webp",
    sizeBytes:asset.byteLength,checksum};
  const target = args.replaceSelected
    ? nodes.find(node => node.id === source.activeFileId)
    : nodes.find(node => node.id === fileId);
  const expected=target?.kind==="file"?workspaceFileBinaryMetadata(target,args.binaryReferences):undefined;
  if (args.replaceSelected) {
    if (!target || target.kind !== "file" || expected?.mimeType !== asset.mimeType ||
        !applicationBinaryPath(source,target.id).startsWith("public/") || !applicationBinaryPath(source,target.id).endsWith(`.${extension}`))
      return reject("Select an existing public PNG file in Code before replacing it.");
  }
  if (target) {
    if (target.kind !== "file" || expected?.mimeType !== asset.mimeType ||
        !applicationBinaryPath(source,target.id).startsWith("public/") || !applicationBinaryPath(source,target.id).endsWith(`.${extension}`))
      return reject("An existing application node conflicts with this image.");
    const changed=replaceApplicationBinaryNodes(source,[{nodeId:target.id,expectedPath:applicationBinaryPath(source,target.id),expected,next:binary}],timestamp,args.binaryReferences);
    nodes[nodes.indexOf(target)] = changed.nodes[nodes.indexOf(target)]!;
  } else {
    function folder(parentId:string|null,name:string):string {
      const existing = nodes.filter(node => node.parentId === parentId && node.name.toLowerCase() === name.toLowerCase());
      if (existing.length > 1 || (existing.length === 1 && (existing[0].kind !== "folder" || existing[0].name !== name)))
        return reject("Application asset folder conflicts with an existing file.");
      if (existing.length === 1) return existing[0].id;
      const id = newFolderId();
      if (!id || ids.has(id) || id.startsWith("__zoebuild_private_media_v1__"))
        return reject("Invalid application folder identity.");
      ids.add(id);
      nodes.push({id,kind:"folder",name,parentId,createdAt:timestamp,updatedAt:timestamp});
      return id;
    }
    const publicId = folder(null,"public");
    const imagesId = folder(publicId,"images");
    if (nodes.some(node => node.parentId === imagesId && node.name.toLowerCase() === filename.toLowerCase()) || ids.has(fileId))
      return reject("Application image path is already occupied.");
    nodes.push({id:fileId,kind:"file",name:filename,parentId:imagesId,content:"",binary,
      createdAt:timestamp,updatedAt:timestamp});
  }
  const activeFileId = target?.id ?? fileId;
  const openTabs = source.openTabs.includes(activeFileId)
    ? source.openTabs : [...source.openTabs,activeFileId];
  return {...source,nodes,activeFileId,openTabs};
}

/** Existing PNG-specific application import continues to enforce its contract. */
export function copyPrivatePngIntoApplication(args:Parameters<typeof copyPrivateRasterIntoApplication>[0]):WorkspaceStateV2 {
  if(args.asset.mimeType!=="image/png")throw Error("Only verified PNG images up to 64 MiB can be added to application source.");
  try{return copyPrivateRasterIntoApplication(args);}catch(error){if(error instanceof Error&&error.message.startsWith("Only verified PNG,"))throw Error("Only verified PNG images up to 64 MiB can be added to application source.");throw error;}
}
