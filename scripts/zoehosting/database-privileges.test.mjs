import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hostingDatabaseUrl,hostingDatabasePrivileges} from '../../apps/zoehosting/src/authority/databasePrivileges.ts';
const api={DATABASE_URL:'postgresql://zoehosting_api:fixture@127.0.0.1:58439/zoe_fresh_hosting01'};
const worker={DATABASE_URL:api.DATABASE_URL.replace('zoehosting_api','zoehosting_worker')};
test('dedicated API and worker login identities only',()=>{
 assert.equal(hostingDatabaseUrl(api,'api').username,'zoehosting_api');
 assert.equal(hostingDatabaseUrl(worker,'worker').username,'zoehosting_worker');
 for(const env of [worker,{}, {DATABASE_URL:api.DATABASE_URL+'?host=elsewhere'}, {DATABASE_URL:api.DATABASE_URL+'#x'}, {DATABASE_URL:api.DATABASE_URL.replace(':fixture','')}, {DATABASE_URL:api.DATABASE_URL.replace('postgresql:','postgres:')}])assert.throws(()=>hostingDatabaseUrl(env,'api'));
});
test('database aliases and connection overrides are denied before connecting',()=>{
 for(const key of ['PGHOST','PGOPTIONS','PGSERVICE','PGUSER','PGPASSWORD','ADMIN_DATABASE_URL','WEB_DATABASE_URL','DIRECT_URL','MIGRATION_DATABASE_URL']){
  assert.throws(()=>hostingDatabaseUrl({...api,[key]:''},'api'),/HOSTING_DATABASE_OVERRIDE/);
  assert.throws(()=>hostingDatabaseUrl({...worker,[key]:'fixture'},'worker'),/HOSTING_DATABASE_OVERRIDE/);
 }
});
test('API cannot receive application database administrator or shared vault credentials',()=>{
 for(const key of ['ZOEBUILD_APP_DB_ADMIN_PASSWORD','ZOEBUILD_APP_DB_ADMIN_HOST','ZOEBUILD_SECRET_MASTER_KEY_B64','ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET'])assert.throws(()=>hostingDatabaseUrl({...api,[key]:'fixture'},'api'),/HOSTING_API_CREDENTIAL_SCOPE/);
});
test('runtime privilege observation is fail closed and parameterized',async()=>{
 for(const mode of ['api','worker']){
  for(const [rows,ok] of [[[{ok:true}],true],[[{ok:false}],false],[[],false],[[{ok:1}],false],[[{ok:true},{ok:true}],false]]){
   assert.equal(await hostingDatabasePrivileges({$queryRaw:async(parts,...args)=>{assert.deepEqual(args,['zoehosting_'+mode,mode]);assert.match(parts.join('?'),/BuildRun_zoehosting_command_scope/);assert.match(parts.join('?'),/pg_auth_members/);return rows}},mode),ok);
  }
 }
 await assert.rejects(hostingDatabasePrivileges({$queryRaw:async()=>{throw Error('unavailable')}},'worker'));
});
