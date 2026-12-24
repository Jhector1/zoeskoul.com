import {ZOEBUILD_RENDERER_LIMITS as limits} from "@zoeskoul/build-executor-contracts";

export function decodedAssetBytes(value:string):number {
  if(value.length%4!==0)throw Error("Invalid compiled asset encoding.");
  return value.length/4*3-(value.endsWith("==")?2:value.endsWith("=")?1:0);
}

/** Artifact storage already contains canonical base64. Recheck each bounded
 * slice without allocating another complete decoded file. */
export function* compiledAssetBase64Chunks(value:string):Generator<string> {
  const size=decodedAssetBytes(value),chars=limits.compiledAssetChunkBytes/3*4;
  if(!Number.isSafeInteger(chars)||chars<4||size<=limits.responseBodyBytes||size>limits.compiledAssetBytes)throw Error("Invalid compiled asset size.");
  for(let offset=0;offset<value.length;offset+=chars){
    const chunk=value.slice(offset,offset+chars),decoded=Buffer.from(chunk,"base64");
    if(decoded.toString("base64")!==chunk||offset+chars<value.length&&decoded.length!==limits.compiledAssetChunkBytes)throw Error("Invalid compiled asset encoding.");
    yield chunk;
  }
}
