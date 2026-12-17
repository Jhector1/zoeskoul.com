/** Explicit operator command, never reachable from a project runtime or AI.
 * Run through the existing shared environment loader. Only local development. */
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {dirname,resolve} from "node:path";
import {readdirSync,readFileSync,mkdtempSync,lstatSync,chmodSync,statSync} from "node:fs";
import {homedir} from "node:os";
import {spawnSync} from "node:child_process";
import {connect as tcpConnect} from "node:net";
import {createHash} from "node:crypto";
import {getPrismaClient} from "@zoeskoul/db";
import {isBuilderV1LocalTestDatabase} from "../src/billing/platformBuilderFreePolicy";
import {configuredStandaloneDatabaseAdmin,verifyStandaloneDatabaseAdmission,provisionScopedDevelopmentDatabase,readOwnedStandaloneDatabaseUsage,DatabaseLifecycleFault} from "../src/projects/standaloneDatabaseCoordinator";
process.umask(0o077);
const root=resolve(dirname(fileURLToPath(import.meta.url)),"../../..");
const app=resolve(root,"apps/zoebuild");
const required=new Map([
 ["20261204190000_zoebuild_retire_shared_application_data","ea7bc51c65c54871fc15c32bc56eff2a018c97210fa2802c4b7460d38ee64672"],
 ["20261204200000_zoebuild_independent_database_journal","e39caaa0c3a6986e665f536c5ce57e48ead2ce3104e19b6d1f7dc479ec0a47af"],
 ["20261205010000_zoebuild_verification_database_journal","4a5e38b8670ae17ce0765cfe5bdea0c58d12db7efda94d7a876db6d6808b919f"],
 ["20261207120000_zoebuild_media_journal_ordinals","2135fe4edadcc83af7a2d1bdd63cc73e294826f0d25475069c755984d0659b31"],
 ["20261207121000_zoebuild_retire_operator_media_admission","e3e84550bf62b26774ee23e0f365bd3c06d392b1cf090cb6cbc9aa36bf40d759"],
]);
function need(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code);}
function output(name:string,value:string|number){console.log(`${name}=${value}`);}
function editorStopped():Promise<boolean>{return new Promise(resolve=>{const s=tcpConnect({host:"127.0.0.1",port:3004});s.setTimeout(2000);s.once("connect",()=>{s.destroy();resolve(false);});s.once("timeout",()=>{s.destroy();resolve(false);});s.once("error",(e:NodeJS.ErrnoException)=>resolve(e.code==="ECONNREFUSED"));});}
function localBackup():string {
 const url=new URL(process.env.DATABASE_URL!);
 need([...url.searchParams.keys()].every(k=>k==="schema"||k==="sslmode"),"GEN9_BACKUP_DATABASE_OPTIONS_REFUSED");
 const sslmode=url.searchParams.get("sslmode")??"prefer";
 need(["disable","allow","prefer","require"].includes(sslmode),"GEN9_BACKUP_SSL_MODE_REFUSED");
 const base=resolve(homedir(),".zoeskoul");
 const st=lstatSync(base);need(st.isDirectory()&&!st.isSymbolicLink(),"GEN9_BACKUP_DIRECTORY_REFUSED");
 const folder=mkdtempSync(resolve(base,"gen9-platform-backup-"));chmodSync(folder,0o700);
 const file=resolve(folder,"learnoir_db.dump");
 const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("PG"))),PGHOST:url.hostname==="[::1]"?"::1":url.hostname,PGPORT:"55432",PGDATABASE:"learnoir_db",PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:sslmode};
 const dump=spawnSync("pg_dump",["--format=custom","--no-password","--file",file],{env,stdio:["ignore","ignore","pipe"],maxBuffer:1024*1024});
 need(dump.status===0&&statSync(file).size>0,"GEN9_PLATFORM_BACKUP_FAILED");chmodSync(file,0o600);
 const toc=spawnSync("pg_restore",["--list",file],{stdio:["ignore","ignore","pipe"]});need(toc.status===0,"GEN9_PLATFORM_BACKUP_TOC_INVALID");
 output("GEN9_LOCAL_BACKUP_TOC","PASS_NOT_RESTORE_TEST");output("GEN9_LOCAL_BACKUP_PATH",file);return file;
}
async function main(){
 const mode=process.argv[2]??"--audit";
 need(process.argv.length===3&&["--audit","--migrate-local","--provision"].includes(mode),"GEN9_OPERATOR_ARGUMENTS_INVALID");
 need(!process.env.NODE_ENV||process.env.NODE_ENV==="development","GEN9_OPERATOR_LOCAL_ONLY");
 Object.assign(process.env,{NODE_ENV:"development",PRISMA_QUERY_LOG:"false"});
 const req=createRequire(resolve(app,"package.json"));
 const nextReq=createRequire(req.resolve("next/package.json"));
 nextReq("@next/env").loadEnvConfig(app,true,{info(){},error(){}});
 need(isBuilderV1LocalTestDatabase(process.env),"GEN9_OPERATOR_PLATFORM_TARGET_REFUSED");
 const db=getPrismaClient();
 try {
  const [identity]=await db.$queryRaw<Array<{ok:boolean;sid:string}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND NOT pg_is_in_recovery() AS ok,(SELECT system_identifier::text FROM pg_control_system()) AS sid`;
  need(identity?.ok===true&&/^[0-9]{1,20}$/.test(identity.sid),"GEN9_OPERATOR_PLATFORM_TARGET_REFUSED");
  output("GEN9_PLATFORM_IDENTITY","PASS");
  const migrations=resolve(root,"packages/db/prisma/migrations");
  for(const [name,hash] of required)need(createHash("sha256").update(readFileSync(resolve(migrations,name,"migration.sql"))).digest("hex")===hash,"GEN9_MIGRATION_SOURCE_CHANGED");
  const installed=await db.$queryRaw<Array<{name:string;finished:boolean;rolledBack:boolean;checksum:string}>>`SELECT migration_name AS name,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack",checksum FROM "_prisma_migrations"`;
  need(!installed.some(x=>!x.finished&&!x.rolledBack),"GEN9_UNRESOLVED_PLATFORM_MIGRATION");
  const applied=new Map(installed.filter(x=>x.finished&&!x.rolledBack).map(x=>[x.name,x.checksum]));
  const pending=readdirSync(migrations,{withFileTypes:true}).filter(x=>x.isDirectory()&&!applied.has(x.name)).map(x=>x.name).sort();
  for(const name of required.keys())output(`MIGRATION_${name}`,applied.has(name)?"APPLIED":"NOT_APPLIED");
  need(pending.every(name=>required.has(name)),"GEN9_UNRELATED_PENDING_MIGRATIONS");
  for(const [name,hash] of required)if(applied.has(name))need(applied.get(name)===hash,"GEN9_APPLIED_MIGRATION_CHECKSUM_DRIFT");
  const [counts]=await db.$queryRaw<Array<{active:string;checkpoints:string;reserved:string;legacy:string;standalone:string;oldTable:boolean}>>`SELECT (SELECT count(*)::text FROM "BuildRun" WHERE status IN ('queued','running')) AS active,(SELECT count(*)::text FROM "ZoeBuildAgentCheckpoint") AS checkpoints,(SELECT count(*)::text FROM "AiCreditReservation" WHERE status='reserved') AS reserved,(SELECT count(*)::text FROM "BuildResource" WHERE provider='zoebuild-native-data-v1') AS legacy,(SELECT count(*)::text FROM "BuildResource" WHERE provider='zoebuild-independent-postgres-v1') AS standalone,to_regclass('public."BuildNativeDataRecord"') IS NOT NULL AS "oldTable"`;
  need(counts&&[counts.active,counts.checkpoints,counts.reserved,counts.legacy,counts.standalone].every(x=>/^\d+$/.test(x)),"GEN9_PLATFORM_COUNTS_INVALID");
  output("GEN9_ACTIVE_BUILD_RUNS",counts.active);output("GEN9_RETAINED_CHECKPOINTS",counts.checkpoints);output("GEN9_RESERVED_CREDIT_ROWS",counts.reserved);output("GEN9_INDEPENDENT_ALLOCATIONS",counts.standalone);
  let oldRows="0";
  if(counts.oldTable){const [old]=await db.$queryRaw<Array<{rows:string}>>`SELECT count(*)::text AS rows FROM "BuildNativeDataRecord"`;need(old&&/^\d+$/.test(old.rows),"GEN9_LEGACY_COUNT_INVALID");oldRows=old.rows;}
  output("GEN9_LEGACY_NATIVE_RECORDS",oldRows);output("GEN9_LEGACY_NATIVE_RESOURCES",counts.legacy);
  need(counts.oldTable===!applied.has([...required.keys()][0]!),"GEN9_RETIREMENT_SCHEMA_DRIFT");
  output("GEN9_LOCAL_MIGRATION_PREFLIGHT",counts.active==="0"&&oldRows==="0"&&counts.legacy==="0"?"READY_FOR_EXPLICIT_REVIEW":"BLOCKED");
  if(mode==="--migrate-local"){
    need(await editorStopped(),"GEN9_STOP_EDITOR_BEFORE_MIGRATION");
    need(counts.active==="0"&&oldRows==="0"&&counts.legacy==="0","GEN9_MIGRATION_PREFLIGHT_FAILED");
    if(!pending.length){output("GEN9_LOCAL_MIGRATIONS","ALREADY_APPLIED");return;}
    localBackup();
    need(await editorStopped(),"GEN9_EDITOR_RESTARTED");
    const [active]=await db.$queryRaw<Array<{count:string}>>`SELECT count(*)::text AS count FROM "BuildRun" WHERE status IN ('queued','running')`;
    need(active?.count==="0","GEN9_BUILD_RUN_STARTED");
    for(const [name,hash] of required)need(createHash("sha256").update(readFileSync(resolve(migrations,name,"migration.sql"))).digest("hex")===hash,"GEN9_MIGRATION_SOURCE_CHANGED");
    const fresh=await db.$queryRaw<Array<{name:string;finished:boolean;rolledBack:boolean;checksum:string}>>`SELECT migration_name AS name,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack",checksum FROM "_prisma_migrations"`;
    need(JSON.stringify(installed.slice().sort((a,b)=>a.name.localeCompare(b.name)))===JSON.stringify(fresh.slice().sort((a,b)=>a.name.localeCompare(b.name))),"GEN9_MIGRATION_STATE_CHANGED");
    need(JSON.stringify(readdirSync(migrations,{withFileTypes:true}).filter(x=>x.isDirectory()&&!applied.has(x.name)).map(x=>x.name).sort())===JSON.stringify(pending),"GEN9_PENDING_MIGRATIONS_CHANGED");
    // Existing Prisma deployment command; migration SQL has its own transaction,
    // lock and nonempty-table refusal. Never rewrite migration history.
    const deploy=spawnSync("pnpm",["--filter","@zoeskoul/db","prisma:deploy"],{cwd:root,env:process.env,stdio:["ignore","pipe","pipe"],maxBuffer:4*1024*1024});
    need(deploy.status===0,"GEN9_MIGRATION_DEPLOY_FAILED_REVIEW_BACKUP_AND_STATUS");
    const result=await db.$queryRaw<Array<{name:string;checksum:string}>>`SELECT migration_name AS name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    need([...required].every(([n,h])=>result.filter(x=>x.name===n&&x.checksum===h).length===1),"GEN9_MIGRATION_POSTCHECK_FAILED");
    const [after]=await db.$queryRaw<Array<{oldTable:boolean;checkpoints:string;reserved:string}>>`SELECT to_regclass('public."BuildNativeDataRecord"') IS NOT NULL AS "oldTable",(SELECT count(*)::text FROM "ZoeBuildAgentCheckpoint") AS checkpoints,(SELECT count(*)::text FROM "AiCreditReservation" WHERE status='reserved') AS reserved`;
    need(after?.oldTable===false,"GEN9_RETIREMENT_POSTCHECK_FAILED");
    output("GEN9_RETAINED_CHECKPOINT_COUNT_AFTER",after.checkpoints);output("GEN9_RESERVED_CREDIT_COUNT_AFTER",after.reserved);
    output("GEN9_LOCAL_MIGRATIONS","APPLIED_AND_VERIFIED");return;
  }
  if(process.env.ZOEBUILD_APP_DB_SYSTEM_ID){
    const admin=configuredStandaloneDatabaseAdmin(process.env);need(admin.fence.platformSystemId===identity.sid,"GEN9_PLATFORM_SYSTEM_ID_MISMATCH");
    if(!pending.length){await verifyStandaloneDatabaseAdmission(db,admin);output("GEN9_APPLICATION_CLUSTER","PASS_VERIFIED_TLS_AND_ISOLATION");}
    else output("GEN9_APPLICATION_CLUSTER","JOURNAL_MIGRATION_REQUIRED");
  }else output("GEN9_APPLICATION_CLUSTER","NOT_CONFIGURED");
  if(mode==="--audit"){output("GEN9_OPERATOR_AUDIT","PASS_READ_ONLY");return;}
  need(!pending.length&&counts.active==="0"&&oldRows==="0"&&counts.legacy==="0","GEN9_OPERATOR_PROVISION_PREFLIGHT_FAILED");
  const scope={ownerId:process.env.ZOEBUILD_APP_DB_DEV_OWNER_ID??"",projectId:process.env.ZOEBUILD_APP_DB_DEV_PROJECT_ID??"",sourceVersion:Number(process.env.ZOEBUILD_APP_DB_DEV_SOURCE_VERSION??"")};
  need(scope.ownerId.length>0&&/^[A-Za-z0-9_-]{4,128}$/.test(scope.projectId)&&Number.isSafeInteger(scope.sourceVersion)&&scope.sourceVersion>0,"GEN9_OPERATOR_SCOPE_REQUIRED");
  await provisionScopedDevelopmentDatabase({client:db,scope,env:process.env});
  output("GEN9_SCOPED_DATABASE_ALLOCATION","READY");
  const usage=await readOwnedStandaloneDatabaseUsage(db,scope.ownerId);
  output("GEN9_APPLICATION_DATABASE_USAGE",usage.state);
  if(usage.bytes!==null)output("GEN9_APPLICATION_DATABASE_BYTES",usage.bytes);
  output("GEN9_RUNTIME_BINDING","NOT_ACTIVATED");
 } finally {await db.$disconnect();}
}
main().catch(error=>{const code=error instanceof DatabaseLifecycleFault?error.code:error instanceof Error&&/^GEN9_[A-Z0-9_]+$/.test(error.message)?error.message:"GEN9_OPERATOR_FAILED";console.error(code);process.exitCode=1;});
