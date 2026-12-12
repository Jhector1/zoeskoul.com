import {privateMediaPath,readPrivateMediaPage} from "../../components/builder/projectMediaClient";
export const ZOE_IMAGE_ATTACHMENT_TYPES=["image/png","image/jpeg","image/webp"] as const;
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
  if(input.files.some(file=>!ZOE_IMAGE_ATTACHMENT_TYPES.some(type=>type===file.type)||file.size<1||file.size>20*1024*1024))
    throw Error("This request contains an unsupported attachment. PNG, JPEG and WebP images up to 20 MiB can currently be retained. No AI request was sent.");
  if(input.prompt.trim().length>7600||input.files.length>MAX_ATTACHMENTS)throw Error("Submit at most eight images with a shorter instruction so their durable references fit the request. No AI request was sent.");
  const ids:string[]=[];
  for(const file of input.files){
    input.signal.throwIfAborted();
    const response=await transport(privateMediaPath(input.projectId),{method:"POST",credentials:"same-origin",headers:{"Content-Type":file.type},body:file,signal:input.signal});
    const data=await response.json().catch(()=>null);
    if(!response.ok||data?.ok!==true||!data.asset)throw Error("Image upload could not be confirmed. Your files remain in the composer; retrying the same file reuses its storage identity. No AI request was sent.");
    const page=readPrivateMediaPage({ok:true,items:[data.asset],nextCursor:null},input.projectId);
    const asset=page.items[0];
    if(page.items.length!==1||asset?.origin!=="uploaded"||asset.mimeType!==file.type||asset.byteLength!==file.size||!IMAGE_ASSET_ID.test(asset.id))throw Error("Image upload receipt invalid. No AI request was sent.");
    if(!ids.includes(asset.id))ids.push(asset.id);
  }
  input.signal.throwIfAborted();
  return `${input.prompt.trim()||ATTACHMENT_ONLY_INSTRUCTION}${ATTACHMENT_PREFIX}${ids.join(", ")}${ATTACHMENT_SUFFIX}`;
}
