import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { RuntimeDependencyReceiptV1 } from "@zoeskoul/build-executor-contracts";

const HEX=/^[a-f0-9]{64}$/;
const OWNER=/^u:[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const MAX_AGE=15*60_000;
const keys=["artifactSha256","format","layerKey","lockSha256","packageSha256","runtimeImageId","snapshotSha256","treeBytes","treeEntries","treeSha256"] as const;
export type DependencyExportScope=Readonly<{buildProjectId:string;sourceVersion:number;receipt:RuntimeDependencyReceiptV1}>;
export type DependencyExportTicket=Readonly<{expiresAtMs:number;signature:string}>;
function need(v:unknown):asserts v {if(!v)throw new Error("RUNTIME_DEPENDENCY_EXPORT_DENIED");}
function exact(v:unknown,k:readonly string[]):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));}
export function parseDependencyExportScope(v:unknown):DependencyExportScope {
  need(exact(v,["buildProjectId","sourceVersion","receipt"])&&typeof v.buildProjectId==="string"&&ID.test(v.buildProjectId)&&typeof v.sourceVersion==="number"&&Number.isSafeInteger(v.sourceVersion)&&v.sourceVersion>0);
  const d=v.receipt;
  need(exact(d,keys)&&d.format==="zoebuild-dependency-tree-v1"&&typeof d.runtimeImageId==="string"&&/^sha256:[a-f0-9]{64}$/.test(d.runtimeImageId));
  for(const k of ["artifactSha256","layerKey","lockSha256","packageSha256","snapshotSha256","treeSha256"] as const) need(typeof d[k]==="string"&&HEX.test(d[k] as string));
  for(const k of ["treeBytes","treeEntries"] as const)need(typeof d[k]==="number"&&Number.isSafeInteger(d[k])&&(d[k] as number)>0);
  return {buildProjectId:v.buildProjectId,sourceVersion:v.sourceVersion,receipt:d as unknown as RuntimeDependencyReceiptV1};
}
function signature(owner:string,scope:DependencyExportScope,expiresAtMs:number,secret:string){
  need(OWNER.test(owner)&&typeof secret==="string"&&secret.length>0);
  const s=parseDependencyExportScope(scope);
  return createHmac("sha256",secret).update(JSON.stringify(["zoebuild-runtime-dependency-export-v1",owner,s.buildProjectId,s.sourceVersion,...keys.map(k=>s.receipt[k]),expiresAtMs])).digest("hex");
}
export function mintDependencyExportTicket(owner:string,scope:DependencyExportScope,secret:string,now=Date.now()):DependencyExportTicket{
  const expiresAtMs=now+MAX_AGE;
  return {expiresAtMs,signature:signature(owner,scope,expiresAtMs,secret)};
}
export function authorizeDependencyExport(owner:string,body:unknown,secret:string,now=Date.now()):DependencyExportScope {
  need(exact(body,["scope","ticket"]));const s=parseDependencyExportScope(body.scope),t=body.ticket;
  need(exact(t,["expiresAtMs","signature"])&&typeof t.expiresAtMs==="number"&&Number.isSafeInteger(t.expiresAtMs)&&t.expiresAtMs>now&&t.expiresAtMs<=now+MAX_AGE&&typeof t.signature==="string"&&HEX.test(t.signature));
  need(timingSafeEqual(Buffer.from(t.signature,"hex"),Buffer.from(signature(owner,s,t.expiresAtMs,secret),"hex")));
  return s;
}
function same(a:import("node:fs").BigIntStats,b:import("node:fs").BigIntStats){return a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;}
function frame(item:Record<string,unknown>){const data=Buffer.from(JSON.stringify(item));need(data.length<=65536);const n=Buffer.alloc(4);n.writeUInt32BE(data.length);return Buffer.concat([n,data]);}
/** The caller pins a verified cache lease for this entire iterator, including
 * cancellation. No path supplied by the HTTP client enters this function. */
export async function* streamRuntimeDependencyTree(root:string,receipt:RuntimeDependencyReceiptV1,signal?:AbortSignal):AsyncGenerator<Buffer>{
  need(path.isAbsolute(root)&&await fs.realpath(root)===root);
  const hash=createHash("sha256");let bytes=0,entries=0;
  const check=()=>{if(signal?.aborted)throw new Error("RUNTIME_DEPENDENCY_EXPORT_CANCELLED");};
  async function* walk(dir:string,prefix:string):AsyncGenerator<Buffer>{
    check();const before=await fs.lstat(dir,{bigint:true});need(before.isDirectory()&&!before.isSymbolicLink());
    const names=(await fs.readdir(dir)).sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
    for(const name of names){
      check();need(name!=="."&&name!==".."&&!name.includes("\\")&&!name.includes("\0")&&++entries<=receipt.treeEntries);
      const rel=prefix+name,child=path.join(dir,name),st=await fs.lstat(child,{bigint:true});
      if(st.isDirectory()){
        hash.update(`D\0${rel}\0`);yield frame({type:"D",path:rel});yield* walk(child,rel+"/");
      }else if(st.isSymbolicLink()){
        const target=await fs.readlink(child),resolved=await fs.realpath(child);need(target&&!path.isAbsolute(target)&&!target.includes("\\")&&(resolved===root||resolved.startsWith(root+path.sep)));
        hash.update(`L\0${rel}\0${target}\0`);yield frame({type:"L",path:rel,target});
      }else{
        need(st.isFile()&&st.nlink===1n&&st.size<=BigInt(receipt.treeBytes-bytes));const size=Number(st.size),exec=Number(st.mode)&0o111;bytes+=size;
        hash.update(`F\0${rel}\0${exec}\0${size}\0`);yield frame({type:"F",path:rel,exec,size});
        const fd=await fs.open(child,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
        try{
          need(same(st,await fd.stat({bigint:true})));let remaining=size;
          while(remaining){check();const data=Buffer.alloc(Math.min(256*1024,remaining));const {bytesRead}=await fd.read(data,0,data.length,null);need(bytesRead>0);remaining-=bytesRead;const chunk=data.subarray(0,bytesRead);hash.update(chunk);yield chunk;}
          need((await fd.read(Buffer.alloc(1),0,1,null)).bytesRead===0&&same(st,await fd.stat({bigint:true})));
        }finally{await fd.close();}
      }
      need(same(st,await fs.lstat(child,{bigint:true})));
    }
    need(same(before,await fs.lstat(dir,{bigint:true})));
  }
  check();yield Buffer.from("ZBDEP1\n");yield* walk(root,"");
  need(bytes===receipt.treeBytes&&entries===receipt.treeEntries&&hash.digest("hex")===receipt.treeSha256);check();yield Buffer.alloc(4);
}
