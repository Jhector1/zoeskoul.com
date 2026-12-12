import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, copyFile, readdir, rm, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { preserveNativeRouteCache, pruneNativeRouteCaches, isRouteCacheRecoveryCandidate } from './zoebuild-dev-route-readiness.mjs';
const routeBase='src/app/api/build/projects/[buildProjectId]/preview';
const sources=['src/app/api/internal/build/preview-source-authority/route.ts', `${routeBase}/development/start/route.ts`, ...['read-access','update','hmr-ticket'].map(n=>`${routeBase}/[previewId]/development/${n}/route.ts`)];
const contentSource=`src/app/api/internal/build/application-preview/[buildProjectId]/route.ts`;
async function fixture() {
  const root=await realpath(await mkdtemp(join(tmpdir(),'zoebuild-cache-recovery-test-')));
  const app=join(root,'app'), home=join(root,'home'), scripts=join(app,'scripts');
  await mkdir(scripts,{recursive:true}); await mkdir(home);
  await mkdir(join(app,'.next/dev'),{recursive:true});
  await writeFile(join(app,'.next/dev/stale'),'preserve me');
  await writeFile(join(app,'.next/production-sentinel'),'unchanged');
  for(const source of sources){const path=join(app,source);await mkdir(dirname(path),{recursive:true});await writeFile(path,'export async function POST() {}\n');}
  const content=join(app,contentSource);await mkdir(dirname(content),{recursive:true});await writeFile(content,'export const GET=handle; export const POST=handle;\n');
  return {root,app,home,scripts};
}
async function cleanup(f){await rm(f.root,{recursive:true,force:true});}
test('only native non-JSON 404 permits cache recovery',()=>{
  assert.equal(isRouteCacheRecoveryCandidate({route:'read-access',status:404,reason:'non_json_response'}),true);
  assert.equal(isRouteCacheRecoveryCandidate({route:'preview-root',status:404,reason:'unexpected_status'}),false);
  assert.equal(isRouteCacheRecoveryCandidate({route:'content-css',status:404,reason:'content_denial_contract'}),false);
  for(const failure of [null,{route:'read-access',status:404,reason:'unexpected_status'},{route:'read-access',status:401,reason:'non_json_response'},{route:'unknown',status:404,reason:'non_json_response'},{route:'start',status:null,reason:'timeout'}])assert.equal(isRouteCacheRecoveryCandidate(failure),false);
});
test('preserve generated dev cache and leave production sentinel',async()=>{
  const f=await fixture();try{const result=await preserveNativeRouteCache({appDir:f.app,home:f.home});assert.equal(result.status,'BACKUP_PRESERVED');assert.equal(await readFile(join(result.backup,'dev/stale'),'utf8'),'preserve me');assert.equal(await readFile(join(f.app,'.next/production-sentinel'),'utf8'),'unchanged');await assert.rejects(readFile(join(f.app,'.next/dev/stale')),{code:'ENOENT'});}finally{await cleanup(f);}
});
test('missing route source refuses to move cache',async()=>{
  const f=await fixture();try{await rm(join(f.app,sources[1]));assert.notEqual((await preserveNativeRouteCache({appDir:f.app,home:f.home})).status,'BACKUP_PRESERVED');assert.equal(await readFile(join(f.app,'.next/dev/stale'),'utf8'),'preserve me');}finally{await cleanup(f);}
});
test('route lacking POST and symlink cache both fail closed',async()=>{
  const f=await fixture();try{await writeFile(join(f.app,sources[1]),'export async function GET() {}');assert.equal((await preserveNativeRouteCache({appDir:f.app,home:f.home})).status,'REFUSED_ROUTE_SOURCE');await writeFile(join(f.app,sources[1]),'export async function POST() {}');await rm(join(f.app,'.next/dev'),{recursive:true});await mkdir(join(f.root,'target'));await writeFile(join(f.root,'target/sentinel'),'intact');await symlink(join(f.root,'target'),join(f.app,'.next/dev'));assert.equal((await preserveNativeRouteCache({appDir:f.app,home:f.home})).status,'REFUSED_PATH');assert.equal(await readFile(join(f.root,'target/sentinel'),'utf8'),'intact');}finally{await cleanup(f);}
});
test('stop request prevents any cache move',async()=>{
  const f=await fixture();try{assert.equal((await preserveNativeRouteCache({appDir:f.app,home:f.home,mayContinue:()=>false})).status,'STOPPED');assert.equal(await readFile(join(f.app,'.next/dev/stale'),'utf8'),'preserve me');}finally{await cleanup(f);}
});
test('retention removes only an aged marked cache for the exact checkout',async()=>{
  const f=await fixture();
  try{
    const removed=await preserveNativeRouteCache({appDir:f.app,home:f.home});
    assert.equal(removed.status,'BACKUP_PRESERVED');
    const unrelated=join(dirname(removed.backup),'zoebuild-route-recovery.foreig');
    await mkdir(join(unrelated,'dev'),{recursive:true});
    await writeFile(join(unrelated,'dev/sentinel'),'keep');
    await mkdir(join(f.app,'.next/dev'));
    await writeFile(join(f.app,'.next/dev/active'),'keep');
    assert.equal(await pruneNativeRouteCaches({appDir:f.app,home:f.home}),0);
    assert.equal(await pruneNativeRouteCaches({appDir:f.app,home:f.home,now:Date.now()+8*86400000}),1);
    assert.equal(await readFile(join(unrelated,'dev/sentinel'),'utf8'),'keep');
    assert.equal(await readFile(join(f.app,'.next/dev/active'),'utf8'),'keep');
    await assert.rejects(readFile(join(removed.backup,'dev/stale')),{code:'ENOENT'});
  }finally{await cleanup(f);}
});
async function launch(f,mode){
  for(const name of ['zoebuild-dev-verified.mjs','zoebuild-dev-route-readiness.mjs'])await copyFile(new URL(name,import.meta.url),join(f.scripts,name));
  await writeFile(join(f.scripts,'zoebuild-dev-recovery.mjs'),`export const verifyStartupHealth=async ({prepare})=>prepare(); export const recoverMissingTunnels=async ({check})=>check(); export const isRetryableStartupObservation=()=>false;`);
  await writeFile(join(f.scripts,'zoebuild-startup-health.sh'),'echo "STARTUP_INFRA_STATUS=PASS BROWSER_HMR_NOT_ASSERTED"\n');
  await mkdir(join(f.root,'bin'));
  // exec rather than a nested npm shell, so the test verifies the actual owned group.
  await writeFile(join(f.root,'bin/npm'),'#!/bin/sh\nexec "$TEST_NODE" fake-server.mjs\n',{mode:0o700});
  await writeFile(join(f.app,'fake-server.mjs'),`import {createServer} from 'node:http'; import {existsSync,appendFileSync} from 'node:fs'; appendFileSync('launches','1\\n'); const s=createServer((req,res)=>{const route=req.url.split('/').at(-1); if(req.headers.host!=='editor.example.com'){res.writeHead(req.headers.host==='invalid.preview-example.net'?421:req.method==='GET'?401:403,{'Cache-Control':'no-store'});res.end();return;} if(req.url==='/'){res.writeHead(200);res.end('ok');return;} const failure=route==='read-access'&&(process.env.TEST_MODE==='repeat'||existsSync('.next/dev/stale')); if(failure){const json=process.env.TEST_MODE==='json';res.writeHead(404,{'Content-Type':json?'application/json':'text/html'});res.end(json?'{}':'<html>404</html>');return;} res.writeHead(route==='preview-source-authority'?403:401,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:false,code:'BUILD_AUTH_REQUIRED'}));});s.listen(Number(process.env.ZOEBUILD_DEV_PORT),'127.0.0.1');process.on('SIGTERM',()=>s.close(()=>process.exit(0)));`);
  const probe=createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
  const child=spawn(process.execPath,[join(f.scripts,'zoebuild-dev-verified.mjs')],{cwd:f.app,env:{...process.env,HOME:f.home,PATH:join(f.root,'bin')+':'+process.env.PATH,TEST_NODE:process.execPath,TEST_MODE:mode,ZOEBUILD_EDITOR_ORIGIN:'https://editor.example.com',ZOEBUILD_APPLICATION_PREVIEW_ORIGIN:'https://preview-example.net',ZOEBUILD_DEV_PORT:String(port),ZOEBUILD_DEV_START_TIMEOUT_MS:'10000'},stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',d=>output+=d.toString());
  const done=new Promise(r=>child.once('close',code=>r(code)));
  return {child,done,output:()=>output};
}
async function until(fn){const deadline=Date.now()+12000;while(Date.now()<deadline){if(fn())return;await new Promise(r=>setTimeout(r,50));}throw Error('fixture timeout');}
for(const mode of ['recover','repeat','json'])test(`launcher ${mode}: bounded retry, actual route checks`,{timeout:20000},async()=>{
  const f=await fixture();let run;try{run=await launch(f,mode);if(mode==='recover'){await until(()=>run.output().includes('ZOEBUILD_DEV_APPLICATION=READY'));assert.match(run.output(),/ZOEBUILD_DEV_ROUTE_CACHE_RECOVERY=BACKUP_PRESERVED/);assert.equal((run.output().match(/ZOEBUILD_DEV_ROUTE_READINESS=PASS/g)||[]).length,1);assert.equal((run.output().match(/reason":"expected_denial/g)||[]).length,10);run.child.kill('SIGTERM');assert.equal(await run.done,130);}else{assert.equal(await run.done,1);assert.doesNotMatch(run.output(),/ZOEBUILD_DEV_APPLICATION=READY/);}assert.equal((await readFile(join(f.app,'launches'),'utf8')).trim().split('\n').length,mode==='json'?1:2);if(mode!=='json')assert.equal((await readdir(join(f.home,'.zoeskoul/cache-backups'))).length,1);else assert.equal(await readFile(join(f.app,'.next/dev/stale'),'utf8'),'preserve me');}finally{if(run&&run.child.exitCode===null){run.child.kill('SIGTERM');await run.done;}await cleanup(f);}
});
