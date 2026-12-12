// Rollback-only fixture on the verified local platform cluster. No real app DDL.
import {Client} from 'pg';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFile,lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const old='20261204200000_zoebuild_independent_database_journal';
const next='20261205010000_zoebuild_verification_database_journal';
const migration=id=>new URL(`../prisma/migrations/${id}/migration.sql`,import.meta.url);
function body(text){assert.match(text,/^\s*(?:--[^\n]*\n\s*)*BEGIN;/);assert.match(text,/COMMIT;\s*$/);return text.replace(/^\s*(?:--[^\n]*\n\s*)*BEGIN;/,'').replace(/COMMIT;\s*$/,'');}
async function main(){
 assert(!process.env.NODE_ENV||process.env.NODE_ENV==='development');
 const url=new URL(process.env.DATABASE_URL??'');
 assert(['postgres:','postgresql:'].includes(url.protocol)&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.port==='55432'&&url.pathname==='/learnoir_db');
 assert([...url.searchParams.keys()].every(k=>k==='schema'||k==='sslmode')&&(url.searchParams.get('schema')??'public')==='public');
 assert(process.env.ADMIN_DATABASE_URL===undefined&&process.env.WEB_DATABASE_URL===undefined);
 const file=join(homedir(),'.zoeskoul/gen9-app-postgres/cluster.json');const info=await lstat(file);assert(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&(info.mode&0o077)===0);
 const state=JSON.parse(await readFile(file,'utf8'));assert(state.phase==='ready'&&state.port===55434&&/^[0-9]{1,20}$/.test(state.platformId)&&state.systemId!==state.platformId);
 const previous=await readFile(migration(old),'utf8'),candidate=await readFile(migration(next),'utf8');
 const client=new Client({connectionString:url.href,connectionTimeoutMillis:5000,application_name:'gen9d-rollback-guard'});
 let opened=false,begun=false;
 try{
  await client.connect();opened=true;
  const {rows:[identity]}=await client.query(`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND NOT pg_is_in_recovery() AND system_identifier::text=$1 AS ok FROM pg_control_system()`,[state.platformId]);assert.equal(identity.ok,true);
  const {rows:[installed]}=await client.query(`SELECT EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name=$1 AND checksum=$2 AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`,[old,createHash('sha256').update(previous).digest('hex')]);assert.equal(installed.ok,true);
  const schema='gen9d_guard_'+randomBytes(8).toString('hex');
  await client.query('BEGIN');begun=true;
  await client.query(`SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'; CREATE SCHEMA "${schema}"; SET LOCAL search_path TO "${schema}", pg_catalog;`);
  await client.query(`CREATE TABLE "CodeProject" (id text PRIMARY KEY,"ownerId" text NOT NULL,"currentVersion" integer NOT NULL); CREATE TABLE "BuildProject" (id text PRIMARY KEY,"codeProjectId" text NOT NULL REFERENCES "CodeProject"(id)); CREATE TYPE "BuildResourceStatus" AS ENUM ('requested','provisioning','ready','failed','deleting','deleted'); CREATE TABLE "BuildSecret" (id text PRIMARY KEY,"buildProjectId" text NOT NULL REFERENCES "BuildProject"(id)); CREATE TABLE "BuildResource" (id text PRIMARY KEY,"buildProjectId" text NOT NULL REFERENCES "BuildProject"(id),type text NOT NULL,provider text NOT NULL,"providerRef" text,status "BuildResourceStatus" NOT NULL,"secretRef" text,config jsonb); INSERT INTO "CodeProject" VALUES('code','owner',2); INSERT INTO "BuildProject" VALUES('project','code');`);
  await client.query(body(previous));
  const provider='zoebuild-independent-postgres-v1';
  async function insert(id,environment,extra={}){
   const a=randomBytes(16).toString('hex'),r=randomUUID(),m=randomUUID();
   await client.query('INSERT INTO "BuildSecret" VALUES ($1,\'project\'),($2,\'project\')',[r,m]);
   const config={schemaVersion:1,environment,ownerId:'owner',clusterSystemId:'222',allocationId:a,migrationSecretRef:'zoebuild-secret:v1:'+m,...extra};
   await client.query('INSERT INTO "BuildResource" VALUES($1,\'project\',\'database\',$2,$3,\'provisioning\',$4,$5::jsonb)',[id,provider,a,'zoebuild-secret:v1:'+r,JSON.stringify(config)]);
  }
  let negatives=0;
  async function denied(fn,code){await client.query('SAVEPOINT negative');try{await fn();throw Error('EXPECTED_DENIAL_MISSING');}catch(e){assert.equal(e.code,code);negatives++;}finally{await client.query('ROLLBACK TO SAVEPOINT negative');await client.query('RELEASE SAVEPOINT negative');}}
  await insert('dev','development');await client.query(`UPDATE "BuildResource" SET status='ready' WHERE id='dev'`);
  await client.query(body(candidate));
  const v={attemptId:randomUUID(),snapshotSha256:'a'.repeat(64),sourceVersion:2,expiresAtMs:Date.now()+1800000};
  await insert('v1','verification',v);await insert('v2','verification',{...v,attemptId:randomUUID()});
  await denied(()=>insert('dev2','development'),'23505');await denied(()=>insert('dup','verification',v),'23505');
  await denied(()=>insert('prod','production'),'P0001');await denied(()=>insert('stale','verification',{...v,attemptId:randomUUID(),sourceVersion:1}),'P0001');
  await denied(()=>insert('badowner','verification',{...v,attemptId:randomUUID(),ownerId:'other'}),'P0001');
  await denied(()=>insert('badtype','verification',{...v,attemptId:randomUUID(),sourceVersion:'2'}),'P0001');
  await denied(()=>client.query(`UPDATE "BuildResource" SET config=jsonb_set(config,'{snapshotSha256}','"different"') WHERE id='v1'`),'P0001');
  await denied(()=>client.query(`UPDATE "BuildResource" SET status='deleted' WHERE id='v1'`),'P0001');
  await client.query(`UPDATE "BuildResource" SET status='ready' WHERE id='v1'; UPDATE "BuildResource" SET status='deleting' WHERE id='v1'; UPDATE "BuildResource" SET status='deleted' WHERE id='v1'`);
  await denied(()=>client.query(`UPDATE "BuildResource" SET status='ready' WHERE id='v1'`),'P0001');
  await denied(()=>client.query(`UPDATE "BuildResource" SET status='deleting' WHERE id='dev'`),'P0001');
  await denied(()=>client.query(`DELETE FROM "BuildResource" WHERE id='v1'`),'P0001');
  await denied(()=>client.query(`DELETE FROM "BuildSecret" WHERE id=(SELECT substring("secretRef" FROM 20) FROM "BuildResource" WHERE id='v1')`),'P0001');
  await denied(()=>client.query(`UPDATE "CodeProject" SET "ownerId"='other' WHERE id='code'`),'P0001');
  assert.deepEqual((await client.query('SELECT id,status::text FROM "BuildResource" ORDER BY id')).rows,[{id:'dev',status:'ready'},{id:'v1',status:'deleted'},{id:'v2',status:'provisioning'}]);
  await client.query('ROLLBACK');begun=false;
  assert.equal((await client.query('SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname=$1) AS present',[schema])).rows[0].present,false);
  console.log(`GEN9D_POSTGRES_JOURNAL_GUARD=PASS NEGATIVE_CASES=${negatives} ROLLBACK_VERIFIED=YES`);
 }finally{if(begun)await client.query('ROLLBACK').catch(()=>{});if(opened)await client.end();}
}
main().catch(error=>{console.error('GEN9D_POSTGRES_JOURNAL_GUARD=FAILED', typeof error?.code==='string'&&/^[A-Z0-9]{5}$/.test(error.code)?error.code:'ASSERTION_OR_CONFIGURATION');process.exitCode=1;});
