import {createHash} from "node:crypto";
import {lstat,realpath,readFile} from "node:fs/promises";
import {resolve,sep} from "node:path";
import {isPublicMediaQuery,ZOEBUILD_PREVIEW_TRANSPORT_LIMITS,publicMediaInventory,type ProductionBuildJobRequestV1,type TanstackWorkerArtifactV1} from "@zoeskoul/build-executor-contracts";
import type {NativeApplicationHttpRequest,NativeApplicationHttpReply} from "./tanstackNativeApplicationHttp.js";

type Source=Pick<ProductionBuildJobRequestV1,"files"|"binaryFiles">;
/** Before any application starts, compare the private materialization (or
 * immutable client output) with the authenticated, decoded source identity.
 * Read one file at a time, never traverse a link into another workspace. */
export async function verifyPublicMedia(source:Source,target:string|Pick<TanstackWorkerArtifactV1,"files">){
  const media=publicMediaInventory(source);
  if(!media.size)return;
  const root=typeof target==="string"?await realpath(target):null;
  const output=typeof target!=="string"?new Map(target.files.map(file=>[file.path,file.data])):null;
  for(const [url,file] of media){
    let bytes:Buffer;
    if(root){
      const path=resolve(root,file.path);
      if(!path.startsWith(root+sep)||await realpath(path)!==path)throw Error("PUBLIC_MEDIA_PATH_INVALID");
      const stat=await lstat(path);
      if(!stat.isFile()||stat.size!==file.sizeBytes)throw Error("PUBLIC_MEDIA_SIZE_INVALID");
      bytes=await readFile(path);
    }else{
      const data=output?.get("client"+url);
      if(!data||data!==file.data)throw Error("PUBLIC_MEDIA_OUTPUT_INVALID");
      bytes=Buffer.from(data,"base64");
    }
    if(bytes.length!==file.sizeBytes||"sha256:"+createHash("sha256").update(bytes).digest("hex")!==file.checksum)
      throw Error("PUBLIC_MEDIA_DIGEST_INVALID");
  }
}

/** Recover only an unadorned static 404 from the exact authorized revision.
 * Never override authentication, redirects, server functions or Vite imports. */
export function recoverPublicMedia(request:NativeApplicationHttpRequest,source:Source):NativeApplicationHttpReply|null {
  if(request.serverFn||!["GET","HEAD"].includes(request.method))return null;
  const path=request.path.split("?",1)[0]!;
  if(!path.startsWith("/media/")||!isPublicMediaQuery(request.path.slice(path.length)))return null;
  const name="public"+decodeURIComponent(path);
  const file=source.binaryFiles?.find(item=>item.path===name);
  if(!file||!file.checksum||! /^(image|video|font|audio)\//.test(file.mimeType))return null;
  const av=/^(audio|video)\//.test(file.mimeType);
  const headers:Record<string,string>={"content-type":file.mimeType};
  if(av)headers["accept-ranges"]="bytes";
  let start=0,end=file.sizeBytes-1;
  if(request.range){
    const match=av&&/^bytes=(\d+)-(\d*)$/.exec(request.range);
    if(!match)return null;
    start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));
    if(!Number.isSafeInteger(start)||start>end)return null;
    headers["content-range"]="bytes "+start+"-"+end+"/"+file.sizeBytes;
  }
  if(av)headers["content-length"]=String(end-start+1);
  if(request.method==="GET"&&end-start+1>ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes)return null;
  let bodyBase64=request.method==="HEAD"?"":file.data;
  if(request.method==="GET"&&request.range){
    // Decode only the base64 groups covering the requested bytes.
    const groups=file.data.slice(4*Math.floor(start/3),4*Math.ceil((end+1)/3));
    bodyBase64=Buffer.from(groups,"base64").subarray(start%3,start%3+end-start+1).toString("base64");
  }
  return {status:request.range?206:200,headers,bodyBase64,setCookies:[]};
}
