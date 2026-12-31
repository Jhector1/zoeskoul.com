import "server-only";
import {targetPostgresMajor} from "@zoeskoul/app-config/postgres-policy";
import {configuredStandaloneDatabaseTransport} from "./standaloneDatabaseTransport";
import {spawn} from "node:child_process";
import {createCipheriv,createDecipheriv,createHash,randomBytes} from "node:crypto";
import {constants,createReadStream,createWriteStream} from "node:fs";
import {mkdtemp,open,realpath,stat,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,isAbsolute} from "node:path";
import {pipeline} from "node:stream/promises";
import {createInterface} from "node:readline";
import {deriveAppDatabaseNames} from "@zoeskoul/db";
import type {DevelopmentDatabaseCredential} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";

import {recoveryArchiveKey,retainRecoveryArchive,locateRecoveryArchive,verifyRecoveryArchive,type RecoveryArchiveAuthority,type RecoveryArchiveReceipt} from "./standaloneExistingDataRecoveryArchive";

type CopyToolEnvironment=Readonly<Record<string,string>&{NODE_ENV:"production"}>;
const baseToolEnvironment={NODE_ENV:"production",LC_ALL:"C"} as const;

const denied=()=>Error("APP_DATABASE_EXISTING_DATA_COPY_REQUIRED");
function need(ok:unknown):asserts ok{if(!ok)throw denied();}
export function omitPrecreatedPublicSchema(line:string){return /^\d+;\s+\d+\s+\d+\s+SCHEMA\s+-\s+public(?:\s|$)/.test(line);}
export type CopyTransport=Readonly<{binDir:string;host:string;port:number;caPem:string}>;
export function configuredCopyTransport(env:Readonly<Record<string,string|undefined>>):CopyTransport{
 const binDir=env.ZOEBUILD_APP_DB_COPY_BIN_DIR??"",transport=configuredStandaloneDatabaseTransport(env);
 need(transport&&isAbsolute(binDir)&&(env.NODE_ENV!=="production"||binDir===`/usr/lib/postgresql/${targetPostgresMajor}/bin`));
 return {binDir,...transport};
}
function validCredential(c:DevelopmentDatabaseCredential){return c.purpose==="migration"&&/^zb_[a-f0-9]{40}$/.test(c.database)&&c.username===c.database+"_m"&&/^[a-f0-9]{64}$/.test(c.password);}
type RestoreOrigin=Readonly<{projectId:string;sourceAllocationId:string;copiedAllocationId:string;clusterSystemId:string}>;
/** Restore only into a NEW independently provisioned verification allocation.
 * Caller must obtain a fresh owned allocation and durable claim. Never pass a
 * development/production target, and never use clean/drop or superuser tools.
 * The original database credential is not required. The exact receipt and
 * origin must come from the authenticated copy journal, not a model or HTTP body. */
export async function restoreRetainedExistingDataWithPostgresTools(transport:CopyTransport,origin:RestoreOrigin,target:DevelopmentDatabaseCredential,authorize:()=>Promise<boolean>,recovery:RecoveryArchiveAuthority,receipt:RecoveryArchiveReceipt):Promise<void>{
 need(validCredential(target)&&/^\d{1,20}$/.test(origin.clusterSystemId)&&target.clusterSystemId===origin.clusterSystemId&&/^[a-f0-9]{32}$/.test(origin.sourceAllocationId)&&/^[a-f0-9]{32}$/.test(origin.copiedAllocationId)&&origin.sourceAllocationId!==origin.copiedAllocationId&&target.allocationId!==origin.sourceAllocationId&&target.allocationId!==origin.copiedAllocationId);
 const names=deriveAppDatabaseNames(origin.projectId,"verification",target.allocationId);
 need(target.database===names.database&&target.username===names.migrationRole);
 await runCopyOrRestore(transport,target,authorize,recovery,{receipt});
}
/** Existing integrated candidate copy. No shell, admin credential or plaintext
 * dump file. Candidate must already be independently provisioned and journaled. */
export async function copyExistingDataWithPostgresTools(transport:CopyTransport,source:DevelopmentDatabaseCredential,target:DevelopmentDatabaseCredential,authorize:()=>Promise<boolean>,recovery:RecoveryArchiveAuthority){
 need(validCredential(source)&&validCredential(target)&&source.clusterSystemId===target.clusterSystemId&&source.database!==target.database&&source.allocationId!==target.allocationId);
 return runCopyOrRestore(transport,target,authorize,recovery,{source});
}
async function runCopyOrRestore(transport:CopyTransport,target:DevelopmentDatabaseCredential,authorize:()=>Promise<boolean>,recovery:RecoveryArchiveAuthority,mode:Readonly<{source:DevelopmentDatabaseCredential}|{receipt:RecoveryArchiveReceipt}>):Promise<RecoveryArchiveReceipt>{
 need(await authorize());
 const bin=await realpath(transport.binDir),dump=join(bin,"pg_dump"),restore=join(bin,"pg_restore");
 for(const file of ("source" in mode?[dump,restore]:[restore])){const s=await stat(file);need(s.isFile()&&(s.mode&0o111)!==0);}
 const dir=await mkdtemp(join(tmpdir(),"zb-existing-copy-"));
 const ca=join(dir,"ca.pem"),archive=join(dir,"copy.enc"),toc=join(dir,"toc"),selected=join(dir,"selected");
 const key=recoveryArchiveKey(recovery),iv="receipt" in mode?Buffer.from(mode.receipt.iv,"hex"):randomBytes(12);let tag:Buffer|undefined;let retained:RecoveryArchiveReceipt|undefined;let retainedPath:string|undefined;let stage="SETUP";
 const controller=new AbortController();let polling=false;
 const timer=setInterval(()=>{if(polling)return;polling=true;void Promise.resolve().then(authorize).then(ok=>{if(!ok)controller.abort();},()=>controller.abort()).finally(()=>{polling=false;});},1000);
 const timeout=setTimeout(()=>controller.abort(),15*60_000);
 const check=async()=>{need(!controller.signal.aborted&&await authorize());};
 const envFor=(c:DevelopmentDatabaseCredential,readOnly:boolean):CopyToolEnvironment=>({...baseToolEnvironment,PGHOST:transport.host,PGPORT:String(transport.port),PGDATABASE:c.database,PGUSER:c.username,PGPASSWORD:c.password,PGSSLMODE:"verify-full",PGSSLROOTCERT:ca,PGCONNECT_TIMEOUT:"5",PGOPTIONS:readOnly?"-c default_transaction_read_only=on":""});
 function launch(file:string,args:string[],env:CopyToolEnvironment,stdout:"pipe"|number){
  const child=spawn(file,args,{env,stdio:["pipe",stdout,"ignore"],signal:controller.signal,killSignal:"SIGKILL"});
  let failed=false;const done=new Promise<boolean>(resolve=>{child.once("error",()=>{failed=true;});child.once("close",code=>resolve(!failed&&code===0));});
  child.stdin?.on("error",()=>{});child.stdout?.on("error",()=>{});
  return {child,done};
 }
 // pg_restore --list may close stdin once it has read the archive TOC.
 // Continue consuming the encrypted stream to authenticate the whole archive.
 async function feed(args:string[],stdout:number|"pipe",allowEarlyClose:boolean){
  need(tag&&retained);const receipt=retained;const digest=createHash("sha256");const d=createDecipheriv("aes-256-gcm",key,iv);d.setAuthTag(tag);
  const {child,done}=launch(restore,args,allowEarlyClose?baseToolEnvironment:envFor(target,false),stdout);
  const input=child.stdin;need(input);let closed=false;
  need(retainedPath);const fd=await open(retainedPath,constants.O_RDONLY|constants.O_NOFOLLOW);const encrypted=fd.createReadStream();encrypted.on("error",error=>d.destroy(error));const read=encrypted.pipe(d);encrypted.on("data",chunk=>digest.update(chunk));
  try{
   for await(const chunk of read){
    if(controller.signal.aborted)throw denied();
    if(!closed){try{await new Promise<void>((resolve,reject)=>input.write(chunk,e=>e?reject(e):resolve()));}catch{closed=true;if(!allowEarlyClose)throw denied();}}
   }
   need(digest.digest("hex")===receipt.sha256);input.end();need(await done);
  }catch{child.kill("SIGKILL");await done;throw denied();}finally{encrypted.destroy();read.destroy();}
 }
 try{
  await writeFile(ca,transport.caPem,{mode:0o600,flag:"wx"});await check();
  if("source" in mode){
   stage="DUMP";const cipher=createCipheriv("aes-256-gcm",key,iv);
   const {child,done}=launch(dump,["--no-password","--format=custom","--schema=public","--no-owner","--no-privileges","--no-comments"],envFor(mode.source,true),"pipe");
   child.stdin?.end();need(child.stdout);
   try{await pipeline(child.stdout,cipher,createWriteStream(archive,{mode:0o600,flags:"wx"}),{signal:controller.signal});need(await done);tag=cipher.getAuthTag();}catch{child.kill("SIGKILL");await done;throw denied();}
   await check();
   stage="RETAIN";need(tag);retained=await retainRecoveryArchive(recovery,archive,iv,tag,authorize,controller.signal);
  }else{
   retained=mode.receipt;tag=Buffer.from(retained.tag,"hex");
  }
  // Authenticate the complete ciphertext BEFORE running even pg_restore --list.
  // The second stream also checks digest and GCM before closing stdin.
  stage="AUTHENTICATE";await verifyRecoveryArchive(recovery,retained,authorize,controller.signal);
  const durablePath=await locateRecoveryArchive(recovery,retained);await check();
  // Freeze a private encrypted snapshot of the authenticated archive before
  // starting the tools. A replaced on-disk artifact cannot change the input
  // between TOC inspection and restore. No plaintext file is created.
  retainedPath=join(dir,"restore.enc");
  const durable=await open(durablePath,constants.O_RDONLY|constants.O_NOFOLLOW);
  await pipeline(durable.createReadStream(),createWriteStream(retainedPath,{mode:0o600,flags:"wx"}),{signal:controller.signal});
  const digest=createHash("sha256"),auth=createDecipheriv("aes-256-gcm",key,iv);need(tag);auth.setAuthTag(tag);
  for await(const chunk of createReadStream(retainedPath)){need(!controller.signal.aborted);digest.update(chunk);auth.update(chunk);}
  auth.final();need(digest.digest("hex")===retained.sha256);await check();
  stage="LIST";const list=await open(toc,"wx",0o600);
  try{await feed(["--list"],list.fd,true);}finally{await list.close();}
  stage="TOC";const output=await open(selected,"wx",0o600);
  try{for await(const line of createInterface({input:createReadStream(toc),crlfDelay:Infinity})){if(!omitPrecreatedPublicSchema(line))await output.write(line+"\n");}}finally{await output.close();}
  await check();
  // Restore runs as the distinct candidate migration role, never as admin.
  // The precreated public schema and its ACLs are retained.
  stage="RESTORE";const sink=await open("/dev/null","w");
  try{await feed(["--no-password","--exit-on-error","--single-transaction","--no-owner","--no-privileges","--no-comments",`--use-list=${selected}`,`--dbname=${target.database}`],sink.fd,false);}finally{await sink.close();}
  await check();need(retained);return retained;
 }catch{throw Error(`APP_DATABASE_EXISTING_DATA_COPY_${stage}_FAILED`);}finally{clearInterval(timer);clearTimeout(timeout);controller.abort();key.fill(0);await rm(dir,{recursive:true,force:true});}
}
