// Verify the existing BuildRun table's uniqueness and JSONB CAS on a temporary clone only.
import {Client} from 'pg';
import {randomUUID,randomBytes} from 'node:crypto';
import {lstat,readFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
async function main(){
 assert(!process.env.NODE_ENV||process.env.NODE_ENV==='development');
 const url=new URL(process.env.DATABASE_URL??'');
 assert(['postgres:','postgresql:'].includes(url.protocol)&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.port==='55432'&&url.pathname==='/learnoir_db');
 assert([...url.searchParams.keys()].every(k=>k==='schema'||k==='sslmode')&&(url.searchParams.get('schema')??'public')==='public');
 assert(process.env.ADMIN_DATABASE_URL===undefined&&process.env.WEB_DATABASE_URL===undefined);
 const file=join(homedir(),'.zoeskoul/gen9-app-postgres/cluster.json'),info=await lstat(file);assert(info.isFile()&&!info.isSymbolicLink()&&info.uid===process.getuid()&&(info.mode&0o077)===0);
 const state=JSON.parse(await readFile(file,'utf8'));assert(state.phase==='ready'&&state.port===55434&&/^[0-9]{1,20}$/.test(state.platformId)&&state.systemId!==state.platformId);
 const client=new Client({connectionString:url.href,connectionTimeoutMillis:5000,application_name:'gen9d4-rollback-dispatch-guard'});let opened=false,begun=false;
 const table='gen9d4_dispatch_'+randomBytes(8).toString('hex'),name=`pg_temp."${table}"`;
 try{
  await client.connect();opened=true;
  const identity=await client.query(`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND NOT pg_is_in_recovery() AND system_identifier::text=$1 AS ok FROM pg_control_system()`,[state.platformId]);assert.equal(identity.rows[0]?.ok,true);
  await client.query('BEGIN');begun=true;
  await client.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'");
  await client.query(`CREATE TEMP TABLE "${table}" (LIKE public."BuildRun" INCLUDING ALL) ON COMMIT DROP`);
  const attempt=randomUUID(),provider='zoebuild-verification-migration-v1',project='guard-fixture-only',meta={kind:provider,ownerId:'fixture',resourceId:'fixture-resource',snapshotSha256:'a'.repeat(64),bindingFingerprint:'b'.repeat(64),history:[{name:'init',checksum:'c'.repeat(64)}]};
  const params=[attempt,project,provider,JSON.stringify(meta)];
  const insert=()=>client.query(`INSERT INTO ${name}(id,"buildProjectId",operation,status,"sourceVersion",provider,meta,"createdAt","updatedAt") VALUES($1,$2,'migrate','queued',2,$3,$4::jsonb,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,params);
  assert.equal((await insert()).rowCount,1);
  await client.query('SAVEPOINT duplicate');try{await insert();assert.fail('DUPLICATE_NOT_DENIED');}catch(error){assert.equal(error.code,'23505');}finally{await client.query('ROLLBACK TO SAVEPOINT duplicate');await client.query('RELEASE SAVEPOINT duplicate');}
  const cas=(from,to,metadata=meta)=>client.query(`UPDATE ${name} SET status=$6::public."BuildRunStatus", "updatedAt"=CURRENT_TIMESTAMP WHERE id=$1 AND "buildProjectId"=$2 AND operation='migrate' AND "sourceVersion"=2 AND provider=$3 AND meta=$4::jsonb AND status=$5::public."BuildRunStatus"`,[attempt,project,provider,JSON.stringify(metadata),from,to]);
  assert.equal((await cas('queued','running',{...meta,bindingFingerprint:'f'.repeat(64)})).rowCount,0);
  assert.equal((await cas('queued','running')).rowCount,1);
  assert.equal((await cas('queued','running')).rowCount,0);
  assert.equal((await cas('running','succeeded')).rowCount,1);
  assert.equal((await cas('running','succeeded')).rowCount,0);
  await client.query('ROLLBACK');begun=false;
  assert.equal((await client.query('SELECT to_regclass($1) IS NULL AS gone',[name])).rows[0]?.gone,true);
  console.log('GEN9D4_POSTGRES_DISPATCH_GUARD=PASS UNIQUE_ATTEMPT=YES EXACT_JSONB_CAS=YES REPLAY_DENIED=YES ROLLBACK_VERIFIED=YES');
 }finally{if(begun)await client.query('ROLLBACK').catch(()=>{});if(opened)await client.end();}
}
main().catch(error=>{console.error('GEN9D4_POSTGRES_DISPATCH_GUARD=FAILED',typeof error?.code==='string'&&/^[A-Z0-9]{5}$/.test(error.code)?error.code:'ASSERTION_OR_CONFIGURATION');process.exitCode=1;});
