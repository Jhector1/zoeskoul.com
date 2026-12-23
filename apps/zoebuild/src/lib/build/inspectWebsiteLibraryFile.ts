import "server-only";
import {BuildMediaStorageError,isWebsiteLibraryFileMime} from "@zoeskoul/build-application";
import {isNativeAvMime} from "@zoeskoul/build-executor-contracts";

/** Same bounded decoders as FullIDE and ZIP import. No new format implementation. */
export async function inspectWebsiteLibraryFile(bytes:Uint8Array,mimeType:string):Promise<{mimeType:string}>{
 if(!isWebsiteLibraryFileMime(mimeType))throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
 try{return isNativeAvMime(mimeType)?await (await import("./quickImportAvInspector")).inspectQuickImportAv(bytes,mimeType):await (await import("./privateWebsitePassiveAssetInspector")).inspectPrivateWebsitePassiveAsset(bytes,mimeType);}
 catch(error){
  // Only explicit format/decode rejections may settle the durable upload as
  // invalid. Missing decoders, interrupted work and local IO stay retryable.
  if(error instanceof Error&&["ZIP_AV_SIGNATURE_INVALID","ZIP_AV_INVALID_OR_CODEC_UNAVAILABLE","WEBSITE_PASSIVE_ASSET_INVALID","WEBSITE_GIF_DECODE_INVALID"].includes(error.message))throw new BuildMediaStorageError("BUILD_PROJECT_FILE_INVALID");
  throw error;
 }
}
