import fs from "node:fs/promises";
import path from "node:path";
import {createServer} from "node:net";
import {afterEach,describe,expect,it,vi} from "vitest";
import {openStandaloneDatabaseSandbox,attachStandaloneDatabaseSandbox,type StandaloneDatabaseSandbox,type StandaloneDevelopmentMigrationExecutionScope} from "./standaloneDatabaseSandbox.js";
import {sharedPreviewProjectDrains} from "./sharedPreviewRuntimeState.js";
const identity={ownerKey:"u:"+"a".repeat(64),projectId:"project-dev",sourceVersion:2,attemptId:"12345678-1234-4234-8234-123456789abc",snapshotSha256:"b".repeat(64)};
const database="zb_"+"c".repeat(40);
const disposers:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of disposers.splice(0).reverse())await close();sharedPreviewProjectDrains.reset();vi.unstubAllEnvs();});
async function fixture(){
 vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");vi.stubEnv("ZOEBUILD_GENERAL_WORKER_VERIFICATION","1");vi.stubEnv("ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_SCOPE",`${identity.projectId}:${identity.sourceVersion}:${identity.attemptId}:${identity.snapshotSha256}`);
 const root=await fs.realpath(await fs.mkdtemp(path.join(await fs.realpath("/tmp"),"zb-10b-")));disposers.push(()=>fs.rm(root,{recursive:true,force:true}));// macOS temporary directories may inherit /private/tmp's group.
 const uid=process.getuid?.(),gid=process.getgid?.();
 if(uid===undefined||gid===undefined)throw Error("POSIX_FIXTURE_REQUIRED");
 await fs.chown(root,uid,gid);await fs.chmod(root,0o2770);
 const rootStat=await fs.lstat(root);
 expect({uid:rootStat.uid,gid:rootStat.gid,mode:rootStat.mode&0o7777}).toEqual({uid,gid,mode:0o2770});
 const upstream=path.join(root,".zb-db-upstream");await fs.mkdir(upstream,{mode:0o700});await fs.chown(upstream,uid,gid);await fs.chmod(upstream,0o700);
 const socket=path.join(upstream,"postgres.sock"),server=createServer(client=>client.destroy());
 await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(socket,()=>{server.off("error",reject);resolve();});});disposers.push(()=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve())));await fs.chown(socket,uid,gid);await fs.chmod(socket,0o600);
 const drain=sharedPreviewProjectDrains.beginMigrationDrain(identity),scope:StandaloneDevelopmentMigrationExecutionScope={...drain,environment:"development"};
 const options={workspaceRoot:root,pool:"zoebuild",filesystemPolicy:"shared-group-v1",sandboxUser:"1000:0",scope,target:{database,username:database+"_m",purpose:"migration" as const,host:"127.0.0.1",port:55434,caPem:"-----BEGIN CERTIFICATE-----",transport:"private-unix" as const},password:"d".repeat(64),leaseMs:5000,authorize:async()=>true};
 const open=async()=>{const b=await openStandaloneDatabaseSandbox(options);disposers.push(()=>b.close());return b;};return {root,drain,scope,options,open};
}
const canonical={User:"1000:0",Env:[] as string[],HostConfig:{Binds:[],NetworkMode:"none",Privileged:false,ReadonlyRootfs:true,CapDrop:["ALL"],SecurityOpt:["no-new-privileges:true"]}};
describe("development migration private socket admission",()=>{
 it("denies a drain that is unclaimed, stale or not exact",async()=>{const f=await fixture();await expect(f.open()).rejects.toThrow();sharedPreviewProjectDrains.markMigrationDrainReady(f.drain);await expect(f.open()).rejects.toThrow();sharedPreviewProjectDrains.claimMigrationExecution(f.drain);await expect(openStandaloneDatabaseSandbox({...f.options,scope:{...f.scope,sourceVersion:3}})).rejects.toThrow();await expect(openStandaloneDatabaseSandbox({...f.options,scope:{...f.scope,drainId:"drain_fake"}})).rejects.toThrow();await expect(openStandaloneDatabaseSandbox({...f.options,target:{...f.options.target,transport:undefined}})).rejects.toThrow();await expect(openStandaloneDatabaseSandbox({...f.options,target:{...f.options.target,purpose:"runtime",username:database+"_r"}})).rejects.toThrow();});
 it("mounts one actual Unix socket for an exact claimed scope and revokes on fence release",async()=>{const f=await fixture();sharedPreviewProjectDrains.markMigrationDrainReady(f.drain);sharedPreviewProjectDrains.claimMigrationExecution(f.drain);const b:StandaloneDatabaseSandbox=await f.open();expect(b.isOpen()).toBe(true);await expect(attachStandaloneDatabaseSandbox(canonical,b,"migration",{...f.scope,attemptId:"12345678-1234-4234-8234-123456789abd"})).rejects.toThrow();const attached=await attachStandaloneDatabaseSandbox(canonical,b,"migration",f.scope);expect(attached.HostConfig.Mounts).toHaveLength(1);expect(attached.HostConfig.Mounts[0]).toMatchObject({Type:"bind",Target:"/run/zoe-app-db",ReadOnly:true});expect(attached.Env.filter(v=>v.startsWith("DATABASE_URL="))).toHaveLength(1);await expect(attachStandaloneDatabaseSandbox(canonical,b,"migration",f.scope)).rejects.toThrow();expect(sharedPreviewProjectDrains.releaseCompletedMigrationDrain(f.drain)).toBe(true);expect(b.isOpen()).toBe(false);await b.close();expect(await fs.readdir(path.join(f.root,".zb-db"))).toEqual([]);});
});
