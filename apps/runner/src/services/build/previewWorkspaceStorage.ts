import {reserveWorkspaceRootCapacity} from "../workspace/workspacePolicy.js";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {lstat} from "node:fs/promises";
import {basename,dirname,resolve} from "node:path";
import {ZOEBUILD_PROJECT_LIMITS,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";

const run=promisify(execFile);
/** Host workspace only. Docker read-only dependency and image mounts do
 * not exist in this namespace. du counts allocated blocks and hardlinks once
 * and does not dereference symlinks. Never turn a partial scan into zero. */
export async function measurePreviewWorkspace(root:string,dir:string):Promise<number>{
 if(dirname(resolve(dir))!==resolve(root)||!/^zoeskoul-run-[0-9a-f-]{36}$/i.test(basename(dir))||
    !(await lstat(dir)).isDirectory())throw Error("PREVIEW_WORKSPACE_INVALID");
 const {stdout}=await run("du",["-skx",resolve(dir)],{timeout:5000,maxBuffer:4096});
 const bytes=Number(/^([0-9]+)\s/.exec(stdout)?.[1])*1024;
 if(!Number.isSafeInteger(bytes)||bytes<0)throw Error("PREVIEW_MEASUREMENT_INVALID");
 return bytes;
}

// Prospective budgets only. Cache hits never take the private install hold.
// Include allocation slack per file and directory for the supported layer
// envelope, and a workspace of generated output for Vite / Prisma / HMR.
// The host pressure checks and sandbox limits remain independent.
export const dependencyBudget={bytes:640*1024*1024,files:60_000} as const;
const block=4096;
export const privateInstallBudget=dependencyBudget.bytes+dependencyBudget.files*block;

export function previewWriteBudget(request:Pick<ProductionBuildJobRequestV1,"files"|"binaryFiles">,changed?:readonly string[]){
 const paths=changed&&new Set(changed);
 const include=(path:string)=>!paths||paths.has(path);
 const allocate=(path:string,size:number)=>include(path)
   ? block*(Math.ceil(size/block)+path.split("/").length) : 0;
 const files=request.files.reduce((n,f)=>n+allocate(f.path,Buffer.byteLength(f.content)),0)+
   (request.binaryFiles??[]).reduce((n,f)=>n+allocate(f.path,f.sizeBytes),0);
 return {files,host:ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes+files};
}

/** A cold install is execution scratch space. The host ledger serializes it
 * with concurrent starts, compiler work and layer publication. When released,
 * all remaining private files are visible to the next root scan. */
export function reservePrivateInstall(root:string){
 return reserveWorkspaceRootCapacity(root,privateInstallBudget);
}
