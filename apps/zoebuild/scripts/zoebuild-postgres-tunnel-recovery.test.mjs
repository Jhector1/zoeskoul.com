import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoverMissingTunnels } from './zoebuild-dev-recovery.mjs';
const ok={code:0,stdout:'DB_TRANSPORT_STATE=HEALTHY\nSTARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED\n'};
for(const [state,allowed,expected] of [['RECOVERABLE',true,1],['RECOVERABLE',false,0],['UNVERIFIED',true,0],['LOCAL_POSTGRES_UNAVAILABLE',true,0],['UNPROVISIONED',true,0]]) test('database monitor '+state+' '+allowed,async()=>{
 const before={code:0,stdout:'DB_TRANSPORT_STATE='+state+'\n'};let count=0;
 const result=await recoverMissingTunnels({check:async()=>before,prepare:async()=>{count++;return ok},mayRecover:()=>allowed,report:()=>{}});
 assert.equal(count,expected);assert.equal(result,expected?ok:before);
});
test('database recovery refuses wrong VM',async()=>{
 const before={code:1,stdout:'DB_TRANSPORT_STATE=RECOVERABLE\nSSH_DEV_VM=FAIL_UNEXPECTED_IDENTITY\n'};let count=0;
 assert.equal(await recoverMissingTunnels({check:async()=>before,prepare:async()=>{count++;return ok},mayRecover:()=>true,report:()=>{}}),before);assert.equal(count,0);
});

import { readFileSync } from 'node:fs';
test('native and database recovery share one verified base authority decision',()=>{
 const source=readFileSync(new URL('./zoebuild-startup-health.sh',import.meta.url),'utf8');
 const gate=source.indexOf('local transport_mode=--check native_output');
 const native=source.indexOf('"$native_mode" --native-https',gate);
 const db=source.indexOf('zoebuild-postgres-tunnel-ensure.py" "$transport_mode"',native);
 assert.ok(gate>=0 && native>gate && db>native);
 assert.match(source.slice(gate,native), /if \[\[ "\$active_mode" == --prepare && "\$failures" == 0 \]\];then transport_mode=--prepare;fi/);
 assert.doesNotMatch(source.slice(native,db), /transport_mode=/);
});
