import {missingPassiveResource,type MissingPassiveResource} from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {lstat,realpath,readFile,mkdir,writeFile} from "node:fs/promises";
import {resolve,sep} from "node:path";
import {publicMediaResource,publicResourceEvidence,TANSTACK_WORKER_ARTIFACT_LIMITS,ZOEBUILD_PREVIEW_TRANSPORT_LIMITS,publicMediaInventory,type ProductionBuildJobRequestV1,type TanstackWorkerArtifactV1} from "@zoeskoul/build-executor-contracts";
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
    try{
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
    }catch(error){
      console.info("[ZOE-PUBLIC-MEDIA]",{...publicResourceEvidence(url.slice(1)),stage:root?"source-materialization-failed":"artifact-mismatch",admitted:true,artifactMember:output?.has("client"+url)});
      if(error instanceof Error&&/^PUBLIC_MEDIA_[A-Z_]+$/.test(error.message))throw error;
      throw Error("PUBLIC_MEDIA_MATERIALIZATION_FAILED");
    }
  }
}

/** Called after the compiler exits, before hashing or retaining dist. Only
 * create absent files in this disposable workspace. Never replace a collision,
 * follow a link, read another revision or consult a mutable catalog. */
export async function completePublicMedia(source:Source & {sourceVersion:number},workspace:string){
  const media=publicMediaInventory(source);
  if(!media.size)return;
  const root=await realpath(workspace);
  let added=0;
  for(const [url,file] of media){
    let directory=root;
    const parts=["dist","client",...url.slice(1).split("/")];
    const name=parts.pop()!;
    try{
      for(const part of parts){
        directory=resolve(directory,part);
        if(!directory.startsWith(root+sep))throw Error("PUBLIC_MEDIA_PATH_INVALID");
        if(directory!==resolve(root,"dist")&&directory!==resolve(root,"dist/client"))
          await mkdir(directory).catch(error=>{if(error.code!=="EEXIST")throw error;});
        if(!(await lstat(directory)).isDirectory()||await realpath(directory)!==directory)throw Error("PUBLIC_MEDIA_PATH_INVALID");
      }
      const target=resolve(directory,name);
      const existing=await lstat(target).catch(error=>{if(error.code!=="ENOENT")throw error;return null;});
      if(existing){
        if(!existing.isFile()||existing.nlink!==1||existing.size!==file.sizeBytes||
          "sha256:"+createHash("sha256").update(await readFile(target)).digest("hex")!==file.checksum)
          throw Error("PUBLIC_MEDIA_OUTPUT_INVALID");
        continue;
      }
      added+=file.sizeBytes;
      if(added>TANSTACK_WORKER_ARTIFACT_LIMITS.totalBytes||file.sizeBytes>TANSTACK_WORKER_ARTIFACT_LIMITS.fileBytes)throw Error("PUBLIC_MEDIA_OUTPUT_LIMIT");
      const bytes=Buffer.from(file.data,"base64");
      if(bytes.length!==file.sizeBytes||"sha256:"+createHash("sha256").update(bytes).digest("hex")!==file.checksum)
        throw Error("PUBLIC_MEDIA_DIGEST_INVALID");
      await writeFile(target,bytes,{flag:"wx",mode:0o644});
      console.info("[ZOE-PUBLIC-MEDIA]",{...publicResourceEvidence(url.slice(1)),revision:source.sourceVersion,stage:"artifact-omission-restored",admitted:true});
    }catch{
      console.info("[ZOE-PUBLIC-MEDIA]",{...publicResourceEvidence(url.slice(1)),revision:source.sourceVersion,stage:"artifact-materialization-failed",admitted:true});
      throw Error("PUBLIC_MEDIA_OUTPUT_INVALID");
    }
  }
}

/** Recover only an unadorned static 404 from the exact authorized revision.
 * Never override authentication, redirects, server functions or Vite imports. */
export function recoverPublicMedia(request:NativeApplicationHttpRequest,source:Source):NativeApplicationHttpReply|null {
  if(request.serverFn||!["GET","HEAD"].includes(request.method))return null;
  const resource=request.path.startsWith("/")&&publicMediaResource(request.path.slice(1));
  if(!resource)return null;
  const file=source.binaryFiles?.find(item=>item.path==="public/"+resource.path);
  if(!file||!file.checksum||file.mimeType!==resource.mime)return null;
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

/** Only unambiguous eager resources in the actual SSR document. Do not
 * infer reachability from source literals, alternate sources, lazy elements,
 * scripts, templates or CSS. Uncertain cases stay with the isolated browser. */
export async function missingRenderedMedia(html:string,artifact:TanstackWorkerArtifactV1,missing?:MissingPassiveResource[]){
  if(html.length>512*1024){
    if(missing)throw Error("SSR asset inventory exceeds inspection limit.");
    return false;
  }
  if(!missing&&!html.includes("/media/"))return false;
  const {parse}=await import("parse5");
  const pending:import("parse5").DefaultTreeAdapterTypes.Node[]=[parse(html)];
  const members=new Set(artifact.files.map(f=>f.path));
  while(pending.length){
    const node=pending.pop()!;
    if("tagName" in node){
      if(["template","noscript","picture","svg","math"].includes(node.tagName))continue;
      const attrs=new Map(node.attrs.map(a=>[a.name,a.value]));
      const executable=node.tagName==="script"?attrs.get("src"):
        node.tagName==="link"&&attrs.get("rel")==="modulepreload"?attrs.get("href"):undefined;
      // A first successful script probe must not hide a missing entry chunk.
      if(missing&&executable?.startsWith("/")&&!members.has("client"+executable.split("?",1)[0]))
        throw Error("Required client script missing.");
      if(attrs.get("loading")?.toLowerCase()!=="lazy"&&!attrs.has("srcset")){
        const urls=[];
        if(node.tagName==="img")urls.push(attrs.get("src"));
        if(node.tagName==="video")urls.push(attrs.get("poster"));
        if((node.tagName==="audio"||node.tagName==="video")&&attrs.get("preload")==="auto")urls.push(attrs.get("src"));
        for(const url of urls){
          const resource=url?.startsWith("/")&&publicMediaResource(url.slice(1));
          if(resource&&!members.has("client/"+resource.path)){
            console.info("[ZOE-WORKER-BROWSER-RESOURCE]",{...publicResourceEvidence(resource.path),
              stage:"missing-source-asset",artifactMember:false,artifactSha256:artifact.sha256});
            if(!missing)return true;
            const item=missingPassiveResource(resource.path,"missing-source-asset");
            if(!item||missing.length>=32)throw Error("Unclassified missing resource.");
            if(!missing.some(m=>m.path===item.path))missing.push(item);
          }
        }
      }
    }
    if("childNodes" in node)for(const child of node.childNodes)pending.push(child);
  }
  return !!missing?.length;
}
