import {isSupportedProjectImage,uploadPrivateProjectImage,projectUploadKind,uploadPrivateProjectAsset} from "../../components/builder/projectMediaClient";
import {BOUNDED_ORIGINAL_BYTES} from "./originalMultipartPolicy";
export {ZOE_IMAGE_ATTACHMENT_TYPES} from "../../components/builder/projectMediaClient";
const ATTACHMENT_ONLY_INSTRUCTION="I attached images. Use them for the immediately preceding request if that instruction is clear; otherwise ask what I would like to do with them. Do not edit without an instruction.";
const ATTACHMENT_PREFIX="\n\nAttached project images (owner-verified asset references; use the existing media catalog): ";
const ATTACHMENT_SUFFIX=". The text model has metadata, not image pixels. Do not invent visual observations.";
const IMAGE_ASSET_ID=/^asset_[a-f0-9]{32}$/;
const MAX_ATTACHMENTS=8;

/** Presentation only: decode the exact current retained-image receipt. Asset IDs
 * are not grants; the existing owner-authorized media endpoint verifies reads.
 * Keep the stored execution prompt and its retry identity unchanged. */
export function readZoeComposerImageAttachments(role:string,message:string):Readonly<{text:string;assetIds:readonly string[]}>|null {
  if(role!=="user"||!message.endsWith(ATTACHMENT_SUFFIX))return null;
  const start=message.lastIndexOf(ATTACHMENT_PREFIX);
  if(start<1)return null;
  const raw=message.slice(0,start);
  if(!raw.trim()||raw!==raw.trim())return null;
  const assetIds=message.slice(start+ATTACHMENT_PREFIX.length,-ATTACHMENT_SUFFIX.length).split(", ");
  if(assetIds.length>MAX_ATTACHMENTS||assetIds.some(id=>!IMAGE_ASSET_ID.test(id))||new Set(assetIds).size!==assetIds.length)return null;
  return {text:raw===ATTACHMENT_ONLY_INSTRUCTION?"":raw,assetIds};
}

export async function retainZoeComposerImages(input:{projectId:string;prompt:string;files:readonly File[];signal:AbortSignal},transport:typeof fetch=fetch){
  if(!input.files.length)return input.prompt;
  if(input.files.some(file=>!isSupportedProjectImage(file)))
    throw Error("This request contains an unsupported attachment. PNG, JPEG and WebP images up to 20 MiB can currently be retained. No AI request was sent.");
  if(input.prompt.trim().length>7600||input.files.length>MAX_ATTACHMENTS)throw Error("Submit at most eight images with a shorter instruction so their durable references fit the request. No AI request was sent.");
  const ids:string[]=[];
  for(const file of input.files){
    input.signal.throwIfAborted();
    const asset=await uploadPrivateProjectImage(input.projectId,file,input.signal,transport);
    if(asset.trashedAt)throw Error("An identical image is in Trash. Restore it before attaching. No AI request was sent.");
    if(!ids.includes(asset.id))ids.push(asset.id);
  }
  input.signal.throwIfAborted();
  return `${input.prompt.trim()||ATTACHMENT_ONLY_INSTRUCTION}${ATTACHMENT_PREFIX}${ids.join(", ")}${ATTACHMENT_SUFFIX}`;
}

const FILE_ATTACHMENT_PREFIX="\n\nAttached private project files (retained asset references): ";
const FILE_ATTACHMENT_SUFFIX=". File contents are available only through owner-authorized read tools.";
const FILE_ATTACHMENT_ONLY="I attached project files. Tell me what is retained and ask what I want to do with them.";
export type ZoeRetainedFileReference=Readonly<{assetId:string;kind:"image"|"video"|"file"}>;
export function readZoeComposerFileAttachments(role:string,message:string):Readonly<{text:string;references:readonly ZoeRetainedFileReference[]}>|null{
  if(role!=="user"||!message.endsWith(FILE_ATTACHMENT_SUFFIX))return null;
  const start=message.lastIndexOf(FILE_ATTACHMENT_PREFIX);if(start<1)return null;
  const raw=message.slice(0,start);if(!raw||raw!==raw.trim())return null;
  const entries=message.slice(start+FILE_ATTACHMENT_PREFIX.length,-FILE_ATTACHMENT_SUFFIX.length).split(", ");
  if(!entries.length||entries.length>MAX_ATTACHMENTS)return null;
  const references:ZoeRetainedFileReference[]=[];
  for(const entry of entries){
    const m=/^(image|video|file):(asset_[a-f0-9]{32})$/.exec(entry);
    if(!m||references.some(ref=>ref.assetId===m[2]))return null;
    references.push({assetId:m[2]!,kind:m[1] as ZoeRetainedFileReference["kind"]});
  }
  if(references.every(ref=>ref.kind==="image"))return null;
  return {text:raw===FILE_ATTACHMENT_ONLY?"":raw,references};
}
export async function retainZoeComposerAttachments(input:{projectId:string;prompt:string;files:readonly File[];signal:AbortSignal},transport:typeof fetch=fetch){
  if(!input.files.length||input.files.every(isSupportedProjectImage))return retainZoeComposerImages(input,transport);
  if(input.files.some(file=>file.size>BOUNDED_ORIGINAL_BYTES||!projectUploadKind(file)))throw Error("Unsupported attachment. Choose a supported image, MP4 or document up to 20 MiB. No AI request was sent.");
  if(input.prompt.trim().length>7400||input.files.length>MAX_ATTACHMENTS)throw Error("Submit at most eight files with a shorter instruction. No AI request was sent.");
  const references:ZoeRetainedFileReference[]=[];
  for(const file of input.files){
    input.signal.throwIfAborted();
    const asset=await uploadPrivateProjectAsset(input.projectId,file,input.signal,transport);
    if(asset.trashedAt)throw Error("An identical file is in Trash. Restore it before attaching. No AI request was sent.");
    if(!references.some(ref=>ref.assetId===asset.id))references.push({assetId:asset.id,kind:asset.kind});
  }
  input.signal.throwIfAborted();
  return `${input.prompt.trim()||FILE_ATTACHMENT_ONLY}${FILE_ATTACHMENT_PREFIX}${references.map(ref=>`${ref.kind}:${ref.assetId}`).join(", ")}${FILE_ATTACHMENT_SUFFIX}`;
}
