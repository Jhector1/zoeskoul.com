import "server-only";
import {createHash,createHmac,createDecipheriv,timingSafeEqual} from "node:crypto";
import {constants,createReadStream,createWriteStream} from "node:fs";
import {lstat,realpath,mkdir,open} from "node:fs/promises";
import {isAbsolute,join} from "node:path";
import {pipeline} from "node:stream/promises";
import {Transform} from "node:stream";

const SHA=/^[a-f0-9]{64}$/;
const denied=()=>Error("APP_DATABASE_RECOVERY_ARCHIVE_REQUIRED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
export type RecoveryArchiveAuthority=Readonly<{root:string;masterKey:string;binding:string}>;
export type RecoveryArchiveReceipt=Readonly<{version:1;binding:string;iv:string;tag:string;bytes:string;sha256:string;seal:string}>;
/** The directory must be operator-provisioned, private, persistent and outside
 * generated application workspaces. Production services share the exact same
 * private mounted archive root. No automatic deletion. */
export function configuredRecoveryArchive(env:Readonly<Record<string,string|undefined>>,binding:string):RecoveryArchiveAuthority{
 const root=env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR??"",masterKey=env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY??"";
 need((env.NODE_ENV==="development"&&isAbsolute(root)||env.NODE_ENV==="production"&&root==="/var/lib/zoebuild/recovery")&&SHA.test(masterKey)&&SHA.test(binding)&&masterKey!==env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET&&masterKey!==env.ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY);
 return {root,masterKey,binding};
}
export function recoveryArchiveKey(a:RecoveryArchiveAuthority){
 need(SHA.test(a.masterKey)&&SHA.test(a.binding));return createHmac("sha256",Buffer.from(a.masterKey,"hex")).update("zoebuild-recovery-archive-encryption-v1\0"+a.binding).digest();
}
function seal(a:RecoveryArchiveAuthority,r:Omit<RecoveryArchiveReceipt,"seal">){return createHmac("sha256",Buffer.from(a.masterKey,"hex")).update(JSON.stringify(["zoebuild-recovery-archive-receipt-v1",r.version,r.binding,r.iv,r.tag,r.bytes,r.sha256])).digest("hex");}
export function recoveryArchiveReceiptMatches(a:RecoveryArchiveAuthority,value:unknown):value is RecoveryArchiveReceipt{
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==7)return false;
 const r=value as RecoveryArchiveReceipt;
 return r.version===1&&r.binding===a.binding&&typeof r.iv==="string"&&/^[a-f0-9]{24}$/.test(r.iv)&&typeof r.tag==="string"&&/^[a-f0-9]{32}$/.test(r.tag)&&typeof r.bytes==="string"&&/^[1-9][0-9]{0,19}$/.test(r.bytes)&&typeof r.sha256==="string"&&SHA.test(r.sha256)&&typeof r.seal==="string"&&SHA.test(r.seal)&&timingSafeEqual(Buffer.from(r.seal,"hex"),Buffer.from(seal(a,r),"hex"));
}
async function privateDirectory(path:string){
 const s=await lstat(path);need(s.isDirectory()&&!s.isSymbolicLink()&&(s.mode&0o777)===0o700&&typeof process.getuid==="function"&&s.uid===process.getuid()&&await realpath(path)===path);
}
export async function preflightRecoveryArchive(a:RecoveryArchiveAuthority){await privateDirectory(a.root);}
async function syncDirectory(path:string){const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{await fd.sync();}finally{await fd.close();}}
function archivePath(a:RecoveryArchiveAuthority){need(SHA.test(a.binding));return join(a.root,a.binding,"archive.enc");}
/** Publish only after pg_dump succeeded. Exclusive directory/file creation and
 * fsync ensure a retained artifact is never silently overwritten by retries.
 * An incomplete artifact is not a journal receipt; keep it for reconciliation. */
export async function retainRecoveryArchive(a:RecoveryArchiveAuthority,encryptedPath:string,iv:Buffer,tag:Buffer,authorize:()=>Promise<boolean>,signal?:AbortSignal):Promise<RecoveryArchiveReceipt>{
 need(await authorize());await privateDirectory(a.root);
 const dir=join(a.root,a.binding);await mkdir(dir,{mode:0o700});await privateDirectory(dir);
 const path=archivePath(a),digest=createHash("sha256");let bytes=0n;
 const meter=new Transform({transform(chunk:Buffer,_encoding,cb){digest.update(chunk);bytes+=BigInt(chunk.length);cb(null,chunk);}});
 // No plaintext file and no platform secret in the dump/restore subprocess.
 await pipeline(createReadStream(encryptedPath),meter,createWriteStream(path,{flags:"wx",mode:0o600}),{signal});
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{await file.sync();}finally{await file.close();}
 const body={version:1 as const,binding:a.binding,iv:iv.toString("hex"),tag:tag.toString("hex"),bytes:bytes.toString(),sha256:digest.digest("hex")};
 const receipt={...body,seal:seal(a,body)};
 const receiptFile=await open(join(dir,"receipt.json"),"wx",0o600);
 try{await receiptFile.writeFile(JSON.stringify(receipt)+"\n");await receiptFile.sync();}finally{await receiptFile.close();}
 await syncDirectory(dir);await syncDirectory(a.root);
 await verifyRecoveryArchive(a,receipt,authorize,signal);return receipt;
}
/** Cheap admission check; authenticated stream verification is separately
 * required before restore and migration completion. No untrusted path input. */
export async function locateRecoveryArchive(a:RecoveryArchiveAuthority,value:unknown):Promise<string>{
 need(recoveryArchiveReceiptMatches(a,value));await privateDirectory(a.root);await privateDirectory(join(a.root,a.binding));
 const meta=await open(join(a.root,a.binding,"receipt.json"),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await meta.stat();need(s.isFile()&&(s.mode&0o777)===0o600&&s.uid===process.getuid!()&&s.nlink===1&&s.size<=2048);const disk:unknown=JSON.parse(await meta.readFile("utf8"));need(recoveryArchiveReceiptMatches(a,disk)&&disk.seal===value.seal);}finally{await meta.close();}
 const path=archivePath(a),fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await fd.stat({bigint:true});need(s.isFile()&&(s.mode&0o777n)===0o600n&&typeof process.getuid==="function"&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&s.size.toString()===value.bytes);}finally{await fd.close();}
 return path;
}
/** Independent readback after restart: verify the exact ciphertext digest,
 * GCM authentication and scope-bound receipt without exposing plaintext. */
export async function verifyRecoveryArchive(a:RecoveryArchiveAuthority,value:unknown,authorize:()=>Promise<boolean>,signal?:AbortSignal):Promise<void>{
 need(recoveryArchiveReceiptMatches(a,value)&&await authorize());const path=await locateRecoveryArchive(a,value),key=recoveryArchiveKey(a);
 try{
  const digest=createHash("sha256"),d=createDecipheriv("aes-256-gcm",key,Buffer.from(value.iv,"hex"));d.setAuthTag(Buffer.from(value.tag,"hex"));
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const input=fd.createReadStream({autoClose:false});
   let checkedAt=Date.now();
   for await(const chunk of input){need(!signal?.aborted);if(Date.now()-checkedAt>=1000){need(await authorize());checkedAt=Date.now();}digest.update(chunk);d.update(chunk);}
   d.final();need(digest.digest("hex")===value.sha256&&await authorize()&&!signal?.aborted);
  }finally{await fd.close();}
 }catch{throw denied();}finally{key.fill(0);}
}
