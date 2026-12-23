import JSZip from "jszip";
import {Readable,PassThrough,pipeline} from "node:stream";
import {isProjectFolderId,isProjectDisplayName} from "./projectFileOrganizationContract";

export const PROJECT_ARCHIVE_MAX_ITEMS=10_000;
// JSZip emits ZIP32, not ZIP64. Reserve room for headers and central directory.
export const PROJECT_ARCHIVE_MAX_BYTES=4_000_000_000;
const assetIdPattern=/^[A-Za-z0-9_-]{10,128}$/;
export function parseArchiveSelection(value:unknown){
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="assetIds,folderIds")return null;
 const {assetIds,folderIds}=value as Record<string,unknown>;
 if(!Array.isArray(assetIds)||!Array.isArray(folderIds)||assetIds.length+folderIds.length<1||assetIds.length+folderIds.length>200)return null;
 if(!assetIds.every(id=>typeof id==="string"&&assetIdPattern.test(id))||!folderIds.every(isProjectFolderId)||new Set(assetIds).size!==assetIds.length||new Set(folderIds).size!==folderIds.length)return null;
 return {assetIds:assetIds as string[],folderIds:folderIds as string[]};
}
export type ArchiveEntry={path:string;assetId:string|null;byteLength:number};
const reserved=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
/** Keep names portable and collision-free, without ever interpreting labels as paths. */
export function archiveEntryName(name:string,used:Set<string>,file:boolean){
 if(!isProjectDisplayName(name))throw Error("BUILD_PROJECT_ARCHIVE_INVALID_NAME");
 const safe=(reserved.test(name)?"_":"")+name.normalize("NFC");
 const dot=file?safe.lastIndexOf("."):-1;
 const extension=dot>0?safe.slice(dot):"",stem=dot>0?safe.slice(0,dot):safe;
 for(let n=1;n<=PROJECT_ARCHIVE_MAX_ITEMS+1;n++){
  const suffix=n===1?"":` (${n})`;
  let prefix=stem;
  while(Buffer.byteLength(prefix+suffix+extension,"utf8")>240&&prefix.length)prefix=Array.from(prefix).slice(0,-1).join("");
  if(!prefix)throw Error("BUILD_PROJECT_ARCHIVE_INVALID_NAME");
  const candidate=prefix+suffix+extension,key=candidate.normalize("NFC").toLowerCase();
  if(!used.has(key)){used.add(key);return candidate;}
 }
 throw Error("BUILD_PROJECT_ARCHIVE_TOO_LARGE");
}
export function validateArchiveEntries(entries:readonly ArchiveEntry[]){
 if(!entries.length||entries.length>PROJECT_ARCHIVE_MAX_ITEMS)throw Error("BUILD_PROJECT_ARCHIVE_TOO_LARGE");
 let total=0;const seen=new Set<string>();
 for(const entry of entries){
  const segments=entry.path.split("/");
  if(segments.length>64||Buffer.byteLength(entry.path,"utf8")>4096||segments.some(x=>!isProjectDisplayName(x))||seen.has(entry.path.toLowerCase()))throw Error("BUILD_PROJECT_ARCHIVE_INVALID_NAME");
  seen.add(entry.path.toLowerCase());
  if(!Number.isSafeInteger(entry.byteLength)||entry.byteLength<0||(entry.assetId===null?entry.byteLength!==0:!assetIdPattern.test(entry.assetId)||entry.byteLength<1))throw Error("BUILD_PROJECT_ARCHIVE_INVALID_ENTRY");
  total+=entry.byteLength;
  if(total>PROJECT_ARCHIVE_MAX_BYTES)throw Error("BUILD_PROJECT_ARCHIVE_TOO_LARGE");
 }
 return total;
}
/** Native backpressure, one lazy verified source at a time; never create a browser blob.
 * An integrity/abort failure destroys the archive stream instead of returning a complete partial ZIP. */
export function createProjectArchive(entries:readonly ArchiveEntry[],read:(entry:ArchiveEntry,signal:AbortSignal)=>AsyncIterable<Uint8Array>,signal?:AbortSignal){
 validateArchiveEntries(entries);
 return streamVerifiedProjectZip(entries,read,signal);
}

/** Shared ZIP engine. Callers must validate their domain-specific paths,
 * identities and byte budgets before invoking it. */
export function streamVerifiedProjectZip(entries:readonly ArchiveEntry[],read:(entry:ArchiveEntry,signal:AbortSignal)=>AsyncIterable<Uint8Array>,signal?:AbortSignal){
 const zip=new JSZip(),controller=new AbortController(),sources:Readable[]=[];
 let active=false;
 const cancel=()=>controller.abort();
 if(signal?.aborted)cancel();else signal?.addEventListener("abort",cancel,{once:true});
 for(const entry of entries){
  if(entry.assetId===null){zip.file(`${entry.path}/`,new Uint8Array(),{dir:true,createFolders:false});continue;}
  async function* chunks(){
   controller.signal.throwIfAborted();
   if(active)throw Error("BUILD_PROJECT_ARCHIVE_CONCURRENT_READ");active=true;
   try{let size=0;for await(const bytes of read(entry,controller.signal)){
    controller.signal.throwIfAborted();size+=bytes.byteLength;if(size>entry.byteLength)throw Error("BUILD_PROJECT_ARCHIVE_INTEGRITY");yield Buffer.from(bytes);
   }if(size!==entry.byteLength)throw Error("BUILD_PROJECT_ARCHIVE_INTEGRITY");}finally{active=false;}
  }
  const source=Readable.from(chunks(),{objectMode:false,highWaterMark:64*1024});sources.push(source);
  zip.file(entry.path,source,{binary:true,createFolders:false});
 }
 const output=new PassThrough({highWaterMark:64*1024});
 const cleanup=()=>{signal?.removeEventListener("abort",cancel);controller.abort();for(const source of sources)source.destroy();};
 output.once("close",cleanup);
 controller.signal.addEventListener("abort",()=>{if(!output.destroyed)output.destroy(Error("BUILD_PROJECT_ARCHIVE_ABORTED"));},{once:true});
 pipeline(zip.generateNodeStream({streamFiles:true,compression:"STORE"}),output,error=>{if(error&&!output.destroyed)output.destroy(error);});
 if(controller.signal.aborted)output.destroy(Error("BUILD_PROJECT_ARCHIVE_ABORTED"));
 return Readable.toWeb(output,{strategy:{highWaterMark:64*1024,size:chunk=>chunk.byteLength}}) as unknown as ReadableStream<Uint8Array>;
}
