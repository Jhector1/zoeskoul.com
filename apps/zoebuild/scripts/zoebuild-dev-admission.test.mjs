import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {zoeDevAdmissionReady,zoeDevBuildMutationBlocked} from '../src/lib/build/zoeDevAdmission.ts';

test('dev gate denies missing, invalid, closed and dead launcher; accepts current ready marker only',t=>{
 const dir=mkdtempSync(join(tmpdir(),'zoe-admission-test-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'state');const env={NODE_ENV:'development',ZOEBUILD_DEV_ADMISSION_FILE:file,ZOEBUILD_DEV_ADMISSION_PID:String(process.pid)};
 assert.equal(zoeDevAdmissionReady(env),false);
 for(const content of ['closed\n','ready','invalid']){writeFileSync(file,content);assert.equal(zoeDevAdmissionReady(env),false);}
 writeFileSync(file,'ready\n');assert.equal(zoeDevAdmissionReady(env),true);
 assert.equal(zoeDevAdmissionReady({...env,ZOEBUILD_DEV_ADMISSION_PID:'0'}),false);
 assert.equal(zoeDevAdmissionReady({...env,ZOEBUILD_DEV_ADMISSION_PID:'2147483647'}),false);
 assert.equal(zoeDevAdmissionReady({NODE_ENV:'development'}),false);
 assert.equal(zoeDevAdmissionReady({NODE_ENV:'production'}),true);
 assert.equal(zoeDevAdmissionReady({NODE_ENV:'test'}),true);
 rmSync(file);assert.equal(zoeDevAdmissionReady(env),false);
});
test('dev gate blocks real project mutation and preserves only exact negative probe paths',()=>{
 const env={NODE_ENV:'development'};
 for(const path of ['/api/build/projects','/api/build/projects/real/assistant/edit','/api/build/projects/real/connectors/shopify/authorization','/api/build/projects/real/preview/preview_00000000-0000-4000-8000-000000000000/development/read-access','/api/build/projects/zoebuild_readiness_probe/assistant/edit'])assert.equal(zoeDevBuildMutationBlocked('POST',path,env),true);
 const base='/api/build/projects/zoebuild_readiness_probe/preview';
 for(const path of [`${base}/development/start`,...['read-access','update','hmr-ticket'].map(x=>`${base}/preview_00000000-0000-4000-8000-000000000000/development/${x}`)])assert.equal(zoeDevBuildMutationBlocked('POST',path,env),false);
 assert.equal(zoeDevBuildMutationBlocked('POST','/api/build/projects/real/preview/preview-id/cancel',env),false);
 assert.equal(zoeDevBuildMutationBlocked('POST','/api/build/projects/real/preview/operations/op-id/cancel',env),false);
 assert.equal(zoeDevBuildMutationBlocked('GET','/api/build/projects/real/assistant/tasks',env),false);
 assert.equal(zoeDevBuildMutationBlocked('POST','/api/build/projects',{NODE_ENV:'production'}),false);
});
