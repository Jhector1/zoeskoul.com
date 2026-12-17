import {describe,it,expect} from "vitest";
import {mkdtemp,writeFile,rm,mkdir,realpath,readFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {configuredCopyTransport,copyExistingDataWithPostgresTools,restoreRetainedExistingDataWithPostgresTools,omitPrecreatedPublicSchema} from "./standaloneExistingDataCopyTransport";
import {deriveAppDatabaseNames} from "@zoeskoul/db";
import {verifyRecoveryArchive,type RecoveryArchiveAuthority} from "./standaloneExistingDataRecoveryArchive";
import type {DevelopmentDatabaseCredential} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
const source:DevelopmentDatabaseCredential={resourceId:"source",allocationId:"a".repeat(32),clusterSystemId:"123",database:`zb_${"b".repeat(40)}`,username:`zb_${"b".repeat(40)}_m`,password:"c".repeat(64),purpose:"migration"};
const target:DevelopmentDatabaseCredential={...source,resourceId:"target",allocationId:"d".repeat(32),database:`zb_${"e".repeat(40)}`,username:`zb_${"e".repeat(40)}_m`,password:"f".repeat(64)};
async function fixture(run:(binDir:string,recovery:RecoveryArchiveAuthority)=>Promise<void>,fail=false){
 const dir=await realpath(await mkdtemp(join(tmpdir(),"zb-copy-tool-test-")));
 try{
  const header=`#!${process.execPath}\n`;
  await writeFile(join(dir,"pg_dump"),header+`if(process.env.PGDATABASE!==${JSON.stringify(source.database)}||process.env.PGUSER!==${JSON.stringify(source.username)}||process.env.PGOPTIONS!=='-c default_transaction_read_only=on'||process.env.PGSSLMODE!=='verify-full')process.exit(2);process.stdout.write('synthetic-archive');process.exitCode=${fail?1:0};`,{mode:0o700});
  await writeFile(join(dir,"pg_restore"),header+`const fs=require('node:fs');const data=fs.readFileSync(0,'utf8');if(data!=='synthetic-archive')process.exit(3);if(process.argv.includes('--list')){if(process.env.PGPASSWORD)process.exit(4);process.stdout.write('5; 2615 2200 SCHEMA - public owner\\n7; 1259 42 TABLE public Product owner\\n');}else{if(![${JSON.stringify(target.database)},${JSON.stringify(restored.database)}].includes(process.env.PGDATABASE)||process.env.PGUSER!==process.env.PGDATABASE+"_m"||!process.argv.includes('--single-transaction'))process.exit(5);const list=process.argv.find(x=>x.startsWith('--use-list=')).slice(11);const toc=fs.readFileSync(list,'utf8');if(toc.includes('SCHEMA - public')||!toc.includes('TABLE public Product'))process.exit(6);}`,{mode:0o700});
  const root=join(dir,"retained");await mkdir(root,{mode:0o700});
  await run(dir,{root,masterKey:"1".repeat(64),binding:"2".repeat(64)});
 }finally{await rm(dir,{recursive:true,force:true});}
}
const transport=(binDir:string)=>({binDir,host:"127.0.0.1",port:55434,caPem:"-----BEGIN CERTIFICATE-----\nfixture"});
const origin={projectId:"fixture-project",sourceAllocationId:source.allocationId,copiedAllocationId:target.allocationId,clusterSystemId:source.clusterSystemId};
const restoredNames=deriveAppDatabaseNames(origin.projectId,"verification","9".repeat(32));
const restored:DevelopmentDatabaseCredential={...target,allocationId:"9".repeat(32),database:restoredNames.database,username:restoredNames.migrationRole};
describe("GEN11D copy transport",()=>{
 it("requires explicit local TLS endpoint and tool directory",()=>{
  const env={NODE_ENV:"development",ZOEBUILD_APP_DB_COPY_BIN_DIR:"/opt/postgres/bin",ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
  expect(configuredCopyTransport(env).host).toBe("127.0.0.1");
  expect(()=>configuredCopyTransport({...env,ZOEBUILD_APP_DB_ADMIN_HOST:"example.com"})).toThrow();
  expect(()=>configuredCopyTransport({...env,ZOEBUILD_APP_DB_COPY_BIN_DIR:"relative"})).toThrow();
 });
 it("requires the installed PostgreSQL 18 tools and private endpoint in production",()=>{
  const env={NODE_ENV:"production",ZOEBUILD_APP_DB_COPY_BIN_DIR:"/usr/lib/postgresql/18/bin",ZOEBUILD_APP_DB_ADMIN_HOST:"10.10.0.8",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
  expect(configuredCopyTransport(env).host).toBe("10.10.0.8");
  for(const bad of [{...env,ZOEBUILD_APP_DB_COPY_BIN_DIR:"/tmp/tools"},{...env,ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1"},{...env,ZOEBUILD_APP_DB_ADMIN_HOST:"8.8.8.8"},{...env,ZOEBUILD_APP_DB_ADMIN_HOST:"zoeskoul-postgres17"}])expect(()=>configuredCopyTransport(bad)).toThrow();
 });
 it("omits only the precreated public schema TOC entry",()=>{
  expect(omitPrecreatedPublicSchema("5; 2615 2200 SCHEMA - public owner")).toBe(true);
  for(const line of ["7; 1259 42 TABLE public Product owner","8; 2615 43 SCHEMA - public2 owner","; comment","9; 0 0 COMMENT - SCHEMA public owner"])expect(omitPrecreatedPublicSchema(line)).toBe(false);
 });
 it("streams encrypted archive through distinct migration roles and filtered TOC",async()=>{await fixture(async(dir,recovery)=>{const receipt=await copyExistingDataWithPostgresTools(transport(dir),source,target,async()=>true,recovery);await verifyRecoveryArchive({...recovery},JSON.parse(JSON.stringify(receipt)),async()=>true);const data=await readFile(join(recovery.root,recovery.binding,"archive.enc"));expect(data.includes(Buffer.from("synthetic-archive"))).toBe(false);});});
 it("rejects a failing dump without attempting a successful restore",async()=>{await fixture(async(dir,recovery)=>{await expect(copyExistingDataWithPostgresTools(transport(dir),source,target,async()=>true,recovery)).rejects.toThrow("APP_DATABASE_EXISTING_DATA_COPY_DUMP_FAILED");},true);});
 it("rejects an identical or runtime-role target before spawning",async()=>{
  for(const bad of [source,{...target,purpose:"runtime" as const}])await expect(copyExistingDataWithPostgresTools(transport("/nonexistent"),source,bad,async()=>true,{root:"/nonexistent",masterKey:"1".repeat(64),binding:"2".repeat(64)})).rejects.toThrow();
 });
 it("rejects revoked authorization before spawning",async()=>{await expect(copyExistingDataWithPostgresTools(transport("/nonexistent"),source,target,async()=>false,{root:"/nonexistent",masterKey:"1".repeat(64),binding:"2".repeat(64)})).rejects.toThrow();});
});

describe("GEN11H independent recovery",()=>{
 it("restores an authenticated archive without a dump tool or source credential",async()=>fixture(async(dir,recovery)=>{
  const receipt=await copyExistingDataWithPostgresTools(transport(dir),source,target,async()=>true,recovery);
  await rm(join(dir,"pg_dump"));
  await restoreRetainedExistingDataWithPostgresTools(transport(dir),origin,restored,async()=>true,{...recovery},JSON.parse(JSON.stringify(receipt)));
  await verifyRecoveryArchive(recovery,receipt,async()=>true);
 }));
 it("refuses development and production destinations, original allocation, copied allocation and wrong cluster",async()=>fixture(async(dir,recovery)=>{
  const receipt=await copyExistingDataWithPostgresTools(transport(dir),source,target,async()=>true,recovery);
  const names=(env:"development"|"production")=>deriveAppDatabaseNames(origin.projectId,env,restored.allocationId);
  for(const bad of [source,target,{...restored,clusterSystemId:"456"},{...restored,database:names("development").database,username:names("development").migrationRole},{...restored,database:names("production").database,username:names("production").migrationRole}])await expect(restoreRetainedExistingDataWithPostgresTools(transport(dir),origin,bad,async()=>true,recovery,receipt)).rejects.toThrow();
 }));
 it("rejects tampered ciphertext before pg_restore or authorization denial",async()=>fixture(async(dir,recovery)=>{
  const receipt=await copyExistingDataWithPostgresTools(transport(dir),source,target,async()=>true,recovery);
  await expect(restoreRetainedExistingDataWithPostgresTools(transport(dir),origin,restored,async()=>false,recovery,receipt)).rejects.toThrow();
  const path=join(recovery.root,recovery.binding,"archive.enc"),bytes=await readFile(path);bytes[0]^=1;await writeFile(path,bytes);
  await expect(restoreRetainedExistingDataWithPostgresTools(transport(dir),origin,restored,async()=>true,recovery,receipt)).rejects.toThrow("APP_DATABASE_EXISTING_DATA_COPY_AUTHENTICATE_FAILED");
 }));
});
