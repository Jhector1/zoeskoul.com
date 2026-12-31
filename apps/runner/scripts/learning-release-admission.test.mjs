import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LearningStartQueue } from '../src/services/sessions/learningSessionTakeover.ts';
import { LearningReleaseAdmission, learningReleaseMarkerState, learningReleaseRequired, LEARNING_RELEASE_MAINTENANCE } from '../src/services/sessions/learningReleaseAdmission.ts';

const path = '/run/learning-release-admission/open';
const dir = {isDirectory:()=>true,isFile:()=>false,uid:0,mode:0o40755,nlink:2,size:4096};
const file = {isDirectory:()=>false,isFile:()=>true,uid:0,mode:0o100644,nlink:1,size:0};
const stat = (d=dir,f=file) => p => p===path ? f : d;
const empty = {active:0,pendingStartsGlobal:0,total:0};
const missing = () => { throw Object.assign(new Error('missing'),{code:'ENOENT'}); };

test('only the dedicated production Learning pool requires the marker',()=>{
  assert.equal(learningReleaseRequired({NODE_ENV:'production',RUNNER_EXECUTION_POOL:'zoeskoul-learning'}),true);
  for(const env of [{NODE_ENV:'test',RUNNER_EXECUTION_POOL:'zoeskoul-learning'},{NODE_ENV:'production',RUNNER_EXECUTION_POOL:'zoebuild'},{}]) assert.equal(learningReleaseRequired(env),false);
});
test('only a root-owned, private-to-operator empty marker opens the gate',()=>{
  assert.equal(learningReleaseMarkerState(path,stat()),'open');
  for(const f of [{uid:1000},{mode:0o100666},{nlink:2},{size:1},{isFile:()=>false}]) assert.equal(learningReleaseMarkerState(path,stat(dir,{...file,...f})),'invalid');
  for(const d of [{uid:1000},{mode:0o40777},{isDirectory:()=>false}]) assert.equal(learningReleaseMarkerState(path,stat({...dir,...d})),'invalid');
});
test('intentional closure distinct from missing mount or permission failure',()=>{
  assert.equal(learningReleaseMarkerState(path,p=>p===path?missing():dir),'closed');
  assert.equal(learningReleaseMarkerState(path,missing),'invalid');
  assert.equal(learningReleaseMarkerState(path,p=>{if(p===path)throw Object.assign(new Error('denied'),{code:'EACCES'});return dir;}),'invalid');
});
test('closed or invalid fence refuses before task invocation',async()=>{
  for(const state of ['closed','invalid']){
    const gate=new LearningReleaseAdmission(()=>state);let calls=0;
    await assert.rejects(gate.run(async()=>{calls++;}),{message:LEARNING_RELEASE_MAINTENANCE});
    assert.equal(calls,0);assert.equal(gate.snapshot(empty).startsInFlight,0);
  }
});
test('admitted queued work remains visible across closure until settled',async()=>{
  let state='open';const gate=new LearningReleaseAdmission(()=>state);let release;
  const wait=new Promise(resolve=>{release=resolve;});
  const queue=new LearningStartQueue();let secondStarted=false;
  const first=gate.run(()=>queue.run('learner',async()=>{await wait;return 7;}));
  const second=gate.run(()=>queue.run('learner',async()=>{secondStarted=true;return 8;}));
  state='closed';assert.equal(gate.snapshot(empty).startsInFlight,2);assert.equal(gate.snapshot(empty).sessionRegistryIdle,false);
  await assert.rejects(gate.run(async()=>9),{message:LEARNING_RELEASE_MAINTENANCE});
  assert.equal(secondStarted,false);
  release();assert.deepEqual(await Promise.all([first,second]),[7,8]);assert.equal(gate.snapshot(empty).sessionRegistryIdle,true);
});
test('failure and synchronous exception release exactly one start permit',async()=>{
  const gate=new LearningReleaseAdmission(()=> 'open');
  await assert.rejects(gate.run(async()=>{throw new Error('failure');}),/failure/);
  await assert.rejects(gate.run(()=>{throw new Error('sync failure');}),/sync failure/);
  assert.equal(gate.snapshot(empty).startsInFlight,0);
});
test('retained terminal records and pending session slots independently block registry idle',()=>{
  const gate=new LearningReleaseAdmission(()=> 'closed');
  for(const s of [{active:1},{pendingStartsGlobal:1},{total:1}])assert.equal(gate.snapshot({...empty,...s}).sessionRegistryIdle,false);
  assert.equal(gate.snapshot(empty).sessionRegistryIdle,true);
});
test('non-Learning and test scope preserves existing starts',async()=>{
  const gate=new LearningReleaseAdmission(()=> 'not-applicable');
  assert.equal(await gate.run(async()=>42),42);assert.equal(gate.snapshot(empty).sessionRegistryIdle,false);
});
