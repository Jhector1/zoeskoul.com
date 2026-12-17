import {describe,it,expect} from "vitest";
import {createCipheriv,randomBytes} from "node:crypto";
import {mkdtemp,realpath,mkdir,writeFile,rm,readFile,chmod,symlink} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {configuredRecoveryArchive,recoveryArchiveKey,retainRecoveryArchive,locateRecoveryArchive,verifyRecoveryArchive,recoveryArchiveReceiptMatches,type RecoveryArchiveAuthority,type RecoveryArchiveReceipt} from "./standaloneExistingDataRecoveryArchive";
const allow=async()=>true;
async function fixture(run:(a:RecoveryArchiveAuthority,r:RecoveryArchiveReceipt,archive:string,source:string,iv:Buffer,tag:Buffer)=>Promise<void>){
 const dir=await realpath(await mkdtemp(join(tmpdir(),"zb-recovery-test-")));
 try{
  const root=join(dir,"retained");await mkdir(root,{mode:0o700});
  const a={root,masterKey:"a".repeat(64),binding:"b".repeat(64)},iv=randomBytes(12),key=recoveryArchiveKey(a);
  const c=createCipheriv("aes-256-gcm",key,iv);key.fill(0);
  const bytes=Buffer.concat([c.update(Buffer.from("synthetic private application data")),c.final()]),tag=c.getAuthTag();
  const source=join(dir,"temp.enc");await writeFile(source,bytes,{mode:0o600});
  const r=await retainRecoveryArchive(a,source,iv,tag,allow);
  await run(a,r,join(root,a.binding,"archive.enc"),source,iv,tag);
 }finally{await rm(dir,{recursive:true,force:true});}
}
describe("GEN11G retained recovery archive",()=>{
 it("requires explicit dedicated key and absolute local development directory",()=>{
  const env={NODE_ENV:"development",ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:"/private/recovery",ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY:"a".repeat(64)};
  expect(configuredRecoveryArchive(env,"b".repeat(64)).root).toBe("/private/recovery");
  for(const bad of [{...env,NODE_ENV:"production"},{...env,ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:"relative"},{...env,ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY:""},{...env,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY}])expect(()=>configuredRecoveryArchive(bad,"b".repeat(64))).toThrow();
 });
 it("accepts only the canonical production recovery root and a distinct key",()=>{
  const env={NODE_ENV:"production",ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:"/var/lib/zoebuild/recovery",ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY:"a".repeat(64)};
  expect(configuredRecoveryArchive(env,"b".repeat(64)).root).toBe(env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR);
  for(const bad of [{...env,ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:"/tmp/recovery"},{...env,ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_DIR:"/var/lib/zoebuild/recovery/../recovery"},{...env,ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY:env.ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY}])expect(()=>configuredRecoveryArchive(bad,"b".repeat(64))).toThrow();
 });
 it("independently verifies persisted receipt and ciphertext after transient copy is removed",async()=>fixture(async(a,r,archive,source)=>{
  await rm(source);const receipt=JSON.parse(await readFile(join(a.root,a.binding,"receipt.json"),"utf8"));
  await verifyRecoveryArchive({...a},receipt,allow);expect(await locateRecoveryArchive(a,r)).toBe(archive);
  expect((await readFile(archive)).includes(Buffer.from("synthetic private application data"))).toBe(false);
 }));
 it("authenticates and narrows untrusted journal JSON before use",async()=>fixture(async(a,r)=>{
  const raw:unknown=JSON.parse(JSON.stringify(r));
  if(!recoveryArchiveReceiptMatches(a,raw))throw Error("VALID_RECEIPT_REJECTED");
  const typed:RecoveryArchiveReceipt=raw;expect(typed.seal).toBe(r.seal);
  for(const value of [undefined,null,false,42,"receipt",[],{}, {...r,seal:"0".repeat(64)}, {...r,tag:"f".repeat(32)}, {...r,extra:true}])expect(recoveryArchiveReceiptMatches(a,value)).toBe(false);
  expect(recoveryArchiveReceiptMatches({...a,binding:"c".repeat(64)},raw)).toBe(false);
  expect(recoveryArchiveReceiptMatches({...a,masterKey:"c".repeat(64)},raw)).toBe(false);
 }));
 it("rejects tampered ciphertext of the same length",async()=>fixture(async(a,r,archive)=>{
  const bytes=await readFile(archive);bytes[0]^=1;await writeFile(archive,bytes);await expect(verifyRecoveryArchive(a,r,allow)).rejects.toThrow();
 }));
 it("rejects changed key, scope or receipt",async()=>fixture(async(a,r)=>{
  for(const bad of [{...a,masterKey:"c".repeat(64)},{...a,binding:"c".repeat(64)}])await expect(verifyRecoveryArchive(bad,r,allow)).rejects.toThrow();
  await expect(verifyRecoveryArchive(a,{...r,tag:"f".repeat(32)},allow)).rejects.toThrow();
 }));
 it("rejects missing or replaced archive receipt",async()=>fixture(async(a,r)=>{
  const path=join(a.root,a.binding,"receipt.json");await writeFile(path,JSON.stringify({...r,bytes:"1"}));await expect(verifyRecoveryArchive(a,r,allow)).rejects.toThrow();
 }));
 it("rejects widened permissions and symlink replacement",async()=>fixture(async(a,r,archive,source)=>{
  await chmod(archive,0o644);await expect(locateRecoveryArchive(a,r)).rejects.toThrow();await rm(archive);await symlink(source,archive);await expect(locateRecoveryArchive(a,r)).rejects.toThrow();
 }));
 it("never overwrites an existing recovery attempt",async()=>fixture(async(a,r,archive,source,iv,tag)=>{
  const before=await readFile(archive);await expect(retainRecoveryArchive(a,source,iv,tag,allow)).rejects.toThrow();expect(await readFile(archive)).toEqual(before);await verifyRecoveryArchive(a,r,allow);
 }));
 it("rejects revoked authorization",async()=>fixture(async(a,r)=>{await expect(verifyRecoveryArchive(a,r,async()=>false)).rejects.toThrow();}));
});
