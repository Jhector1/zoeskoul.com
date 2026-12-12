import {createHash} from "node:crypto";
import {constants} from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type {ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {readTanstackWorkerArtifact} from "./tanstackWorkerArtifact.js";
import {ensureManagedWorkspaceDirectory,workspaceFileMode} from "../workspace/workspaceFilesystemPolicy.js";
import {reserveWorkspaceRootCapacity,assertWorkspaceUnderQuota} from "../workspace/workspacePolicy.js";
import {env} from "../../lib/env.js";

// Private process-local optimization, not a verification receipt or durable
// execution authority. A restart/eviction safely executes the full compiler.
// No retained workspace, containers, database credentials, writable layer,
// cross-project sharing, or user/HTTP-supplied cache entries.
const MAX_BYTES=48*1024*1024, MAX_FILE=12*1024*1024, MAX_ENTRIES=4096;
const MAX_CACHE_BYTES=64*1024*1024, MAX_CANDIDATES=4, TTL=10*60_000;
const HEX=/^[a-f0-9]{64}$/;
const digest=(bytes:Buffer|string)=>createHash("sha256").update(bytes).digest("hex");
type Output=Readonly<{relative:string;bytes:Buffer;sha256:string;executable:boolean}>;
type OutputSet=Readonly<{files:readonly Output[];bytes:number}>;
type Candidate=OutputSet & Readonly<{artifactSha256:string}>;
type Entry=Readonly<{candidate:OutputSet;expires:number}>;
const cache=new Map<string,Entry>();

export function standaloneCompiledCandidateKey(input:Readonly<{
  ownerKey:string;projectId:string;sourceVersion:number;snapshotSha256:string;
  layerKey:string;layerIdentity:string;imageId:string;compilerPolicy:string;
}>):string|null{
  if(!/^u:[a-f0-9]{64}$/.test(input.ownerKey)||!input.projectId||!Number.isSafeInteger(input.sourceVersion)||input.sourceVersion<0||
    ![input.snapshotSha256,input.layerKey,input.layerIdentity,input.compilerPolicy].every(x=>HEX.test(x))||!/^sha256:[a-f0-9]{64}$/.test(input.imageId))return null;
  return digest(JSON.stringify(["standalone-compiled-candidate-v1",input.ownerKey,input.projectId,input.sourceVersion,input.snapshotSha256,input.layerKey,input.layerIdentity,input.imageId,input.compilerPolicy]));
}
function safe(relative:string):boolean{
  return !relative.includes("\\")&&!/[\u0000-\u001f\u007f]/.test(relative)&&relative.split("/").every(part=>!!part&&part!=="."&&part!==".."&&!/^\.env(?:\.|$)|^\.dev\.vars(?:\.|$)|^\.npmrc$|^\.pnpmfile|^node_modules$/i.test(part));
}
function outputPath(relative:string):boolean{
  return safe(relative)&&(relative.startsWith("dist/server/")||relative.startsWith("dist/client/")||relative.startsWith("src/generated/")||relative==="src/routeTree.gen.ts");
}
type CollectionReason="workspace-boundary"|"authored-path"|"workspace-entry"|"scratch-boundary"|"source-missing"|"source-modified"|"unexpected-output"|"unsafe-file"|"output-limit"|"artifact-invalid"|"generated-client-missing"|"filesystem-read";
class CompiledCandidateIneligible extends Error{
  constructor(readonly reason:CollectionReason){super("Compiled candidate reuse unavailable.");}
}
function check(condition:unknown,reason:CollectionReason="unsafe-file"):asserts condition{if(!condition)throw new CompiledCandidateIneligible(reason);}
// Exact root scratch locations already owned by the Runner runtime policy.
// They are never copied to the runtime candidate, even on a cold install.
const scratchRoot=(relative:string)=>relative===".zoebuild-runtime"||relative.startsWith(".zoebuild-runtime/");
async function readRegular(root:string,relative:string,maxBytes:number):Promise<Buffer>{
  const absolute=path.join(root,relative);
  check(await fs.realpath(absolute)===absolute);
  const file=await fs.open(absolute,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{const stat=await file.stat();check(stat.isFile()&&stat.nlink===1);check(stat.size<=maxBytes,"output-limit");
    const bytes=await file.readFile();check(bytes.length===stat.size&&bytes.length<=maxBytes);return bytes;
  }finally{await file.close();}
}

/** Collect ONLY the bounded canonical compiler outputs. Source inputs must
 * remain byte-identical; unexpected files, links or modified authored files
 * make the optimization ineligible. The original full build remains valid.
 * Only use with a live verified read-only dependency lease. */
const clientPath=(relative:string)=>safe(relative)&&relative.startsWith("src/generated/prisma/");
async function collectOutputs(request:ProductionBuildJobRequestV1,workspaceDir:string,allowed:(relative:string)=>boolean,onIneligible?:(reason:CollectionReason)=>void):Promise<OutputSet|null>{
  try{
    check(path.resolve(workspaceDir)===workspaceDir&&await fs.realpath(workspaceDir)===workspaceDir,"workspace-boundary");
    const authored=new Map<string,Buffer>();
    for(const f of [...request.files,...request.binaryFiles??[]]){
      check(safe(f.path)&&!authored.has(f.path)&&!outputPath(f.path)&&!scratchRoot(f.path)&&f.path!==".bash_history","authored-path");
      authored.set(f.path,"content" in f?Buffer.from(f.content,"utf8"):Buffer.from(f.data,"base64"));
    }
    const seen=new Set<string>(), files:Output[]=[];
    let bytes=0,entries=0;
    async function visit(directory:string){
      for(const entry of await fs.readdir(path.join(workspaceDir,directory),{withFileTypes:true})){
        const relative=directory?`${directory}/${entry.name}`:entry.name;
        const absolute=path.join(workspaceDir,relative);
        // The verified dependency lease is mounted RO. The pnpm store and XDG
        // caches are private Runner scratch, not executable application output.
        // Never traverse or replay either tree. Only their exact root directory
        // is exempt; an authored overlap or substituted root link is denied.
        if(relative==="node_modules"||relative===".zoebuild-runtime"){
          check(entry.isDirectory()&&!entry.isSymbolicLink()&&await fs.realpath(absolute)===absolute,"scratch-boundary");continue;
        }
        if(relative===".bash_history"){
          check(entry.isFile()&&!entry.isSymbolicLink()&&await fs.realpath(absolute)===absolute,"scratch-boundary");continue;
        }
        check(++entries<=MAX_ENTRIES,"output-limit");
        check(safe(relative)&&!entry.isSymbolicLink(),"workspace-entry");
        if(entry.isDirectory()){check(await fs.realpath(absolute)===absolute);await visit(relative);continue;}
        check(entry.isFile());
        const original=authored.get(relative);
        if(original){const actual=await readRegular(workspaceDir,relative,original.length);check(actual.equals(original),"source-modified");seen.add(relative);continue;}
        check(allowed(relative),"unexpected-output");
        const data=await readRegular(workspaceDir,relative,Math.min(MAX_FILE,MAX_BYTES-bytes));
        bytes+=data.length;const mode=(await fs.lstat(absolute)).mode;check((mode&0o7000)===0);files.push({relative,bytes:data,sha256:digest(data),executable:(mode&0o111)!==0});
      }
    }
    await visit("");check(seen.size===authored.size,"source-missing");check(bytes>0&&bytes<=MAX_BYTES,"output-limit");
    check(files.some(f=>f.relative==="src/generated/prisma/client.ts"&&f.bytes.length>0),"generated-client-missing");
    return {files,bytes};
  }catch(error){
    // Emit only a bounded category, not source paths, contents or exception text.
    onIneligible?.(error instanceof CompiledCandidateIneligible?error.reason:"filesystem-read");return null;
  }
}
export async function collectStandaloneCompiledCandidate(request:ProductionBuildJobRequestV1,workspaceDir:string,onIneligible?:(reason:CollectionReason)=>void):Promise<Candidate|null>{
  const outputs=await collectOutputs(request,workspaceDir,outputPath,onIneligible);
  if(!outputs)return null;
  try{const artifact=await readTanstackWorkerArtifact(workspaceDir);return {...outputs,artifactSha256:artifact.sha256};}
  catch{onIneligible?.("artifact-invalid");return null;}
}
/** Same bounded collector and budget, but only the canonical generated Prisma
 * directory may enter this entry. Called after the offline executor is gone. */
export function collectStandaloneGeneratedClient(request:ProductionBuildJobRequestV1,workspaceDir:string){
  return collectOutputs(request,workspaceDir,clientPath);
}
function prune(now:number){for(const [key,entry] of cache)if(entry.expires<=now)cache.delete(key);}
function rememberOutputs(key:string,candidate:OutputSet,now:number):void{
  if(!HEX.test(key)||candidate.bytes<=0||candidate.bytes>MAX_BYTES)return;
  prune(now);cache.delete(key);cache.set(key,{candidate,expires:now+TTL});
  let bytes=[...cache.values()].reduce((sum,e)=>sum+e.candidate.bytes,0);
  while(cache.size>MAX_CANDIDATES||bytes>MAX_CACHE_BYTES){const oldest=cache.keys().next().value;if(oldest===undefined)break;bytes-=cache.get(oldest)!.candidate.bytes;cache.delete(oldest);}
}
export function rememberStandaloneCompiledCandidate(key:string,candidate:Candidate,now=Date.now()):void{rememberOutputs(key,candidate,now);}
// A separate key namespace, not another cache or independent memory budget.
const clientCacheKey=(key:string)=>digest(JSON.stringify(["standalone-generated-client-v1",key]));
export function rememberStandaloneGeneratedClient(key:string,outputs:OutputSet,now=Date.now()):void{
  if(!HEX.test(key)||!outputs.files.every(f=>clientPath(f.relative)))return;
  rememberOutputs(clientCacheKey(key),outputs,now);
}
export function readStandaloneGeneratedClient(key:string,now=Date.now()):OutputSet|null{
  if(!HEX.test(key))return null;
  prune(now);const entry=cache.get(clientCacheKey(key));
  return entry&&!("artifactSha256" in entry.candidate)?entry.candidate:null;
}
/** Single-consumer optimization. The scope is checked again by the caller
 * before lookup; a different owner/source/layer can never find this entry. */
export function takeStandaloneCompiledCandidate(key:string,now=Date.now()):Candidate|null{
  prune(now);const entry=cache.get(key);if(!entry||!("artifactSha256" in entry.candidate))return null;cache.delete(key);return entry.candidate as Candidate;
}
/** Write new output files only into a fresh journaled workspace. Never follow
 * or overwrite a user path. A failed restore aborts this verification and
 * invokes strict cleanup; it cannot fall through to compile in a dirty tree. */
async function restoreOutputs<T>(candidate:OutputSet,workspaceDir:string,allowed:(relative:string)=>boolean,finish:()=>Promise<T>){
  check(path.resolve(workspaceDir)===workspaceDir&&await fs.realpath(workspaceDir)===workspaceDir&&candidate.bytes<=MAX_BYTES);
  const release=await reserveWorkspaceRootCapacity(env.workspaceRoot,candidate.bytes);
  try{
    for(const f of candidate.files){
      check(allowed(f.relative)&&digest(f.bytes)===f.sha256);
      const absolute=path.join(workspaceDir,f.relative),parent=path.dirname(absolute);
      await ensureManagedWorkspaceDirectory(parent);check(await fs.realpath(parent)===parent);
      const out=await fs.open(absolute,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,workspaceFileMode());
      try{await out.writeFile(f.bytes);await out.chmod(workspaceFileMode()|(f.executable?0o110:0));}finally{await out.close();}
    }
    await assertWorkspaceUnderQuota(workspaceDir);
    return await finish();
  }finally{release();}
}
export async function restoreStandaloneCompiledCandidate(candidate:Candidate,workspaceDir:string){
  return restoreOutputs(candidate,workspaceDir,outputPath,async()=>{
    const artifact=await readTanstackWorkerArtifact(workspaceDir);check(artifact.sha256===candidate.artifactSha256);return artifact;
  });
}
export function restoreStandaloneGeneratedClient(candidate:OutputSet,workspaceDir:string){return restoreOutputs(candidate,workspaceDir,clientPath,async()=>{});}
