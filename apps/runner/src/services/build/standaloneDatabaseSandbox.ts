import {PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS,PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import { sharedPreviewProjectDrains } from "./sharedPreviewRuntimeState.js";
import type { DevelopmentMigrationDrainScope } from "./previewProjectDrainPolicy.js";
import fs from "node:fs/promises";
import path from "node:path";
import { openStandalonePostgresRelay, standalonePostgresSocketUrl, APP_DATABASE_SOCKET_MOUNT, type PostgresRelayTarget } from "./standalonePostgresRelay.js";

/** Private Runner-only capability. No job parser or browser accepts this object.
 * The trusted caller must resolve fresh project/environment/role authority.
 * The shared group is the dedicated rootless executor's host GID, mapped to
 * GID 0 inside a capability-free UID 1000 application sandbox. */
export type StandaloneDatabaseSandbox = Readonly<{isOpen():boolean;isAvailable?():boolean;suspendForRevision?():boolean;resumeAfterRevision?():Promise<boolean>;close(): Promise<void>}>;
type DatabaseExecutionIdentity = Readonly<{ownerKey:string;projectId:string;sourceVersion:number}>;
export type StandaloneVerificationExecutionScope = DatabaseExecutionIdentity & Readonly<{environment:"verification";attemptId:string;snapshotSha256:string}>;
export type StandaloneDevelopmentMigrationExecutionScope=DevelopmentMigrationDrainScope & Readonly<{environment:"development"}>;
export type StandaloneMigrationExecutionScope=StandaloneVerificationExecutionScope|StandaloneDevelopmentMigrationExecutionScope;
export type StandaloneDatabaseExecutionScope = (DatabaseExecutionIdentity & Readonly<{environment:"development";attemptId?:never;snapshotSha256?:never;drainId?:never}>) | StandaloneMigrationExecutionScope;
export function isStandaloneVerificationExecutionScope(scope:StandaloneDatabaseExecutionScope):scope is StandaloneVerificationExecutionScope {
 return scope.environment==="verification"&&typeof scope.attemptId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(scope.attemptId)&&typeof scope.snapshotSha256==="string"&&/^[a-f0-9]{64}$/.test(scope.snapshotSha256);
}
export function standaloneDevelopmentMigrationAllowed(scope:Readonly<{projectId:string;sourceVersion:number;attemptId:string;snapshotSha256:string}>,env:Readonly<Record<string,string|undefined>>=process.env){
 return env.RUNNER_EXECUTION_POOL==="zoebuild"&&/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>=0&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(scope.attemptId)&&/^[a-f0-9]{64}$/.test(scope.snapshotSha256);
}
export function isStandaloneDevelopmentMigrationExecutionScope(scope:StandaloneDatabaseExecutionScope):scope is StandaloneDevelopmentMigrationExecutionScope {
 return scope.environment==="development"&&"drainId" in scope&&typeof scope.drainId==="string"&&typeof scope.attemptId==="string"&&typeof scope.snapshotSha256==="string"&&standaloneDevelopmentMigrationAllowed(scope as StandaloneDevelopmentMigrationExecutionScope)&&sharedPreviewProjectDrains.migrationExecutionHeld(scope as StandaloneDevelopmentMigrationExecutionScope);
}
export function isStandaloneMigrationExecutionScope(scope:StandaloneDatabaseExecutionScope):scope is StandaloneMigrationExecutionScope {
 return isStandaloneVerificationExecutionScope(scope)||isStandaloneDevelopmentMigrationExecutionScope(scope);
}
const drainIdOf=(scope:StandaloneDatabaseExecutionScope)=>"drainId" in scope?scope.drainId:undefined;
type BindingRecord = {directory:string; url:string; scope:StandaloneDatabaseExecutionScope; purpose:PostgresRelayTarget["purpose"]; closed:boolean; attached:boolean; publicationRuntime:boolean; authorize:()=>Promise<boolean>};
const leases = new WeakMap<StandaloneDatabaseSandbox, BindingRecord>();
const ROOT_NAME = ".zb-db";
const DB_DIR = /^db-[A-Za-z0-9]{6}$/;
const MIGRATION_ARGV = ["node", "/workspace/node_modules/prisma/build/index.js", "migrate", "deploy", "--config", "/workspace/prisma.config.ts"] as const;
export const STANDALONE_PRISMA_MIGRATION_COMMAND = Object.freeze(MIGRATION_ARGV);
function requireThat(condition: unknown): asserts condition {if(!condition)throw new Error("APP_DATABASE_SANDBOX_DENIED");}
async function checkRoot(workspaceRoot:string, create:boolean):Promise<string|null>{
 const workspace=path.resolve(workspaceRoot);
 const stat=await fs.lstat(workspace);
 requireThat(await fs.realpath(workspace)===workspace && stat.isDirectory() && !stat.isSymbolicLink() && stat.uid===process.getuid?.() && stat.gid===process.getgid?.() && (stat.mode&0o7777)===0o2770);
 const root=path.join(workspace,ROOT_NAME);
 if(create)await fs.mkdir(root,{mode:0o700}).catch((e:NodeJS.ErrnoException)=>{if(e.code!=="EEXIST")throw e;});
 const info=await fs.lstat(root).catch((e:NodeJS.ErrnoException)=>{if(!create&&e.code==="ENOENT")return null;throw e;});
 if(!info)return null;
 // mkdir may inherit setgid from the verified parent. Never chmod a foreign path.
 requireThat(info.isDirectory()&&!info.isSymbolicLink()&&info.uid===stat.uid&&info.gid===stat.gid&&await fs.realpath(root)===root&&(info.mode&0o777)===0o700);
 if(create)await fs.chmod(root,0o700);
 return root;
}
export async function openStandaloneDatabaseSandbox(input:Readonly<{
 workspaceRoot:string; pool:string; filesystemPolicy:string; sandboxUser:string;
 scope:StandaloneDatabaseExecutionScope; target:PostgresRelayTarget; password:string; leaseMs:number; authorize:()=>Promise<boolean>; renewOnAuthorization?:boolean; publicationRuntime?:true;
}>):Promise<StandaloneDatabaseSandbox>{
 requireThat(input.pool==="zoebuild"&&input.filesystemPolicy==="shared-group-v1"&&input.sandboxUser==="1000:0"&&typeof input.authorize==="function");
 const scope=Object.freeze({...input.scope});
 requireThat(/^u:[a-f0-9]{64}$/.test(scope.ownerKey)&&/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>=0&&(scope.environment==="development"||scope.environment==="verification"));
 const target=Object.freeze({...input.target});
 const developmentMigration=scope.environment==="development"&&target.purpose==="migration";
 requireThat(scope.sourceVersion>0||scope.environment==="verification"||developmentMigration);
 requireThat(scope.environment==="verification"?isStandaloneVerificationExecutionScope(scope):developmentMigration?isStandaloneDevelopmentMigrationExecutionScope(scope)&&target.transport==="private-unix":scope.attemptId===undefined&&scope.snapshotSha256===undefined&&drainIdOf(scope)===undefined);
 const held=()=>!developmentMigration||isStandaloneDevelopmentMigrationExecutionScope(scope);
 const authorize=async()=>held()&&(await input.authorize())===true&&held();
 requireThat(input.renewOnAuthorization===undefined||typeof input.renewOnAuthorization==="boolean");
 requireThat(target.transport!=="hosted-private-unix");
 requireThat(!input.renewOnAuthorization||(scope.environment==="development"&&target.purpose==="runtime"&&target.transport==="private-unix"));
 requireThat(input.publicationRuntime===undefined||input.publicationRuntime===true&&isStandaloneVerificationExecutionScope(scope)&&scope.sourceVersion>0&&target.purpose==="runtime"&&target.transport==="private-unix"&&!input.renewOnAuthorization);
 const url=standalonePostgresSocketUrl(target,input.password);
 const root=await checkRoot(input.workspaceRoot,true);requireThat(root);
 requireThat(Buffer.byteLength(path.join(root,"db-XXXXXX",".s.PGSQL.5432"))<100);
 const relay=await openStandalonePostgresRelay({root,target,leaseMs:input.leaseMs,authorize,...(input.publicationRuntime===true?{publicationRuntime:true as const}:{}),...(input.renewOnAuthorization===true?{renewOnAuthorization:true}:{})});
 const record:BindingRecord={directory:relay.directory,url,scope,purpose:target.purpose,closed:false,attached:false,publicationRuntime:input.publicationRuntime===true,authorize};
 const handle=Object.freeze({isOpen:()=>held()&&!record.closed&&relay.isOpen(),isAvailable:()=>held()&&!record.closed&&relay.isAvailable(),...(input.renewOnAuthorization===true?{suspendForRevision:()=>held()&&!record.closed&&relay.suspendForRevision(),resumeAfterRevision:()=>held()&&!record.closed?relay.resumeAfterRevision():Promise.resolve(false)}:{}),close:async()=>{record.closed=true;await relay.close();}});
 try{
  const info=await fs.lstat(relay.directory);const socket=await fs.lstat(path.join(relay.directory,".s.PGSQL.5432"));
  requireThat(path.dirname(relay.directory)===root&&DB_DIR.test(path.basename(relay.directory))&&info.isDirectory()&&info.uid===process.getuid?.()&&info.gid===process.getgid?.()&&(info.mode&0o777)===0o750&&socket.isSocket()&&socket.gid===info.gid&&(socket.mode&0o777)===0o660);
  requireThat(held());leases.set(handle,record);return handle;
 }catch{await handle.close();throw new Error("APP_DATABASE_SANDBOX_DENIED");}
}
type SandboxOptions={User?:string;Env:readonly string[];HostConfig:{Binds:readonly string[];NetworkMode?:string;Privileged?:boolean;ReadonlyRootfs?:boolean;CapDrop?:readonly string[];SecurityOpt?:readonly string[];PortBindings?:unknown;Mounts?:unknown}};
function expected(binding:StandaloneDatabaseSandbox,purpose:PostgresRelayTarget["purpose"],scope:StandaloneDatabaseExecutionScope){
 const record=leases.get(binding);requireThat(record&&binding.isOpen()&&!record.closed&&!record.attached&&record.purpose===purpose&&record.scope.ownerKey===scope.ownerKey&&record.scope.projectId===scope.projectId&&record.scope.sourceVersion===scope.sourceVersion&&record.scope.environment===scope.environment&&record.scope.attemptId===scope.attemptId&&record.scope.snapshotSha256===scope.snapshotSha256&&drainIdOf(record.scope)===drainIdOf(scope));return record;
}
/** Attach exactly one private database socket. No generic secret/env/mount
 * passthrough. Validate canonical base options before adding the binding. */
export async function attachStandaloneDatabaseSandbox<T extends SandboxOptions>(options:T,binding:StandaloneDatabaseSandbox,purpose:PostgresRelayTarget["purpose"],scope:StandaloneDatabaseExecutionScope){
 const r=expected(binding,purpose,scope);const h=options.HostConfig;
 requireThat(options.User==="1000:0"&&h.NetworkMode==="none"&&h.Privileged===false&&h.ReadonlyRootfs===true&&h.CapDrop?.includes("ALL")&&h.SecurityOpt?.includes("no-new-privileges:true")&&h.PortBindings===undefined&&h.Mounts===undefined);
 requireThat(!options.Env.some(e=>/^(?:DATABASE_URL|DIRECT_URL|SHADOW_DATABASE_URL|PG[A-Z_]+)=/.test(e))&&!h.Binds.some(b=>b.includes(APP_DATABASE_SOCKET_MOUNT)));
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{requireThat(await Promise.race([Promise.resolve().then(r.authorize).catch(error=>{if(r.publicationRuntime&&error instanceof PublicationRuntimeAuthorityTimeout)throw error;return false;}),new Promise<boolean>(resolve=>{timer=setTimeout(()=>resolve(false),r.publicationRuntime?PUBLICATION_RUNTIME_AUTHORITY_CHECK_MS:2000);})])===true&&binding.isOpen()&&!r.closed&&!r.attached);}finally{if(timer)clearTimeout(timer);}
 // Claim synchronously before further awaits so this is a single-sandbox lease.
 r.attached=true;
 const socket=await fs.lstat(path.join(r.directory,".s.PGSQL.5432"));requireThat(socket.isSocket());
 requireThat(binding.isOpen()&&!r.closed);
 // Mounts (not legacy -v/Binds) refuses a vanished source instead of creating it.
 return {...options,Env:[...options.Env,`DATABASE_URL=${r.url}`],HostConfig:{...h,Mounts:[{Type:"bind" as const,Source:r.directory,Target:APP_DATABASE_SOCKET_MOUNT,ReadOnly:true}]}};
}
export function assertStandaloneMigrationCommand(command:readonly string[]){requireThat(JSON.stringify(command)===JSON.stringify(STANDALONE_PRISMA_MIGRATION_COMMAND));}
/** Startup only, after pool-wide labeled Docker removal was independently
 * verified. The only children accepted are private relay directories. */
export async function cleanupReconciledStandaloneDatabaseSockets(workspaceRoot:string){
 const root=path.join(path.resolve(workspaceRoot),ROOT_NAME);
 const info=await fs.lstat(root).catch((e:NodeJS.ErrnoException)=>{if(e.code==="ENOENT")return null;throw e;});if(!info)return;
 requireThat(await checkRoot(workspaceRoot,false)===root);
 const entries=await fs.readdir(root,{withFileTypes:true});
 for(const e of entries){requireThat(DB_DIR.test(e.name)&&e.isDirectory()&&!e.isSymbolicLink());const dir=path.join(root,e.name);const st=await fs.lstat(dir);requireThat(st.uid===process.getuid?.()&&st.gid===process.getgid?.()&&(st.mode&0o022)===0);const children=await fs.readdir(dir,{withFileTypes:true});requireThat(children.every(c=>c.name===".s.PGSQL.5432"&&c.isSocket()));}
 for(const e of entries)await fs.rm(path.join(root,e.name),{recursive:true,force:false});
 requireThat((await fs.readdir(root)).length===0);
}
