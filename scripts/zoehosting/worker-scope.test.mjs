import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hostingDatabaseUrl} from '../../apps/zoehosting/src/authority/databasePrivileges.ts';
test('prohibit authority secrets and credential overrides in worker',()=>{
 for(const key of ['ZOEBUILD_APP_DB_ADMIN_PASSWORD','ZOEBUILD_APP_DB_ADMIN_HOST','ZOEBUILD_SECRET_MASTER_KEY_B64','ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET','ZOEBUILD_APP_DB_RECOVERY_ARCHIVE_KEY','ZOEHOSTING_JOURNAL_PASSWORD']){
  assert.throws(()=>hostingDatabaseUrl({DATABASE_URL:'postgresql://zoehosting_worker:fixture@localhost/db',[key]:'fixture'},'worker'),/HOSTING_WORKER_CREDENTIAL_SCOPE/);
 }
});
