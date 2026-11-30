import { request } from 'node:http';
import { lstat, realpath, mkdir, mkdtemp, rename, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';

// Synthetic identifiers, never a real project or a usable preview grant.
const base='/api/build/projects/zoebuild_readiness_probe/preview';
const development=`${base}/preview_00000000-0000-4000-8000-000000000000/development`;
const routes=Object.freeze([
  {name:'authority',path:'/api/internal/build/preview-source-authority',status:403,code:null},
  {name:'start',path:`${base}/development/start`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'read-access',path:`${development}/read-access`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'update',path:`${development}/update`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'renew-access',path:`${development}/renew-access`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'hmr-ticket',path:`${development}/hmr-ticket`,status:401,code:'BUILD_AUTH_REQUIRED'},
]);
const MAX_RESPONSE_BYTES=16*1024;

function probe(port,route,timeoutMs){
  return new Promise(resolve=>{
    let finished=false;
    const done=(value)=>{if(finished)return;finished=true;clearTimeout(timer);resolve(value);};
    const body=JSON.stringify({sourceVersion:1});
    const req=request({hostname:'127.0.0.1',port,path:route.path,method:'POST',headers:{
      Host:`localhost:${port}`,Origin:`http://localhost:${port}`,
      'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
      // Deliberately no cookies, auth headers, or service secret.
    }},res=>{
      const status=res.statusCode??0;
      const json=/^application\/json(?:;|$)/i.test(String(res.headers['content-type']??''));
      if(!json||status!==route.status){
        done({ok:false,status,reason:json?'unexpected_status':'non_json_response'});
        res.destroy();return;
      }
      let size=0;const chunks=[];
      res.on('data',chunk=>{
        size+=chunk.length;
        if(size>MAX_RESPONSE_BYTES){done({ok:false,status,reason:'response_too_large'});res.destroy();return;}
        chunks.push(chunk);
      });
      res.on('error',()=>done({ok:false,status,reason:'response_error'}));
      res.on('aborted',()=>done({ok:false,status,reason:'response_aborted'}));
      res.on('end',()=>{
        try{
          const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const ok=value?.ok===false&&(route.code===null||value.code===route.code);
          done({ok,status,reason:ok?'expected_denial':'unexpected_response'});
        }catch{done({ok:false,status,reason:'invalid_json'});}
      });
    });
    // Total wall-clock deadline includes compilation and streamed response.
    const timer=setTimeout(()=>{done({ok:false,status:null,reason:'timeout'});req.destroy();},timeoutMs);
    req.on('error',()=>done({ok:false,status:null,reason:'connection_error'}));
    req.end(body);
  });
}

/** A safe negative authorization probe, not authenticated browser readiness.
 * Never start a workspace, mint a grant, read a real project or dispatch media.
 * Compile routes serially to avoid cold-start compilation stampedes. */
export async function verifyNativePreviewRoutes({port,report=()=>{},mayContinue=()=>true,onFailure=()=>{},totalTimeoutMs=120000,routeTimeoutMs=45000}){
  const deadline=Date.now()+totalTimeoutMs;
  for(const route of routes){
    if(!mayContinue()){report('ZOEBUILD_DEV_ROUTE_READINESS=STOPPED');return false;}
    const started=Date.now();
    const remaining=deadline-started;
    if(remaining<=0){report('ZOEBUILD_DEV_ROUTE_READINESS=TIMEOUT');return false;}
    const result=await probe(port,route,Math.min(remaining,routeTimeoutMs));
    report('ZOEBUILD_DEV_ROUTE='+JSON.stringify({route:route.name,...result,elapsedMs:Date.now()-started}));
    if(!result.ok){onFailure({route:route.name,...result});report('ZOEBUILD_DEV_ROUTE_READINESS=FAIL');return false;}
  }
  if(!mayContinue()){report('ZOEBUILD_DEV_ROUTE_READINESS=STOPPED');return false;}
  report('ZOEBUILD_DEV_ROUTE_READINESS=PASS');return true;
}

const project = 'src/app/api/build/projects/[buildProjectId]/preview';
const lease = `${project}/[previewId]/development`;
const nativeRoutes = Object.freeze([
  'src/app/api/internal/build/preview-source-authority/route.ts',
  `${project}/development/start/route.ts`,
  ...['read-access','update','renew-access','hmr-ticket'].map(name => `${lease}/${name}/route.ts`),
]);
const recoverableRoutes = new Set(['authority','start','read-access','update','renew-access','hmr-ticket']);
export function isRouteCacheRecoveryCandidate(failure) {
  return recoverableRoutes.has(failure?.route) && failure.status === 404 &&
    failure.reason === 'non_json_response';
}

// Do not move cache files while an owned process group or a port listener survives.
function groupExited(pid) {
  if (process.platform === 'win32' || !Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(-pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}
function portFree(port) {
  return new Promise(resolveResult => {
    const server = createServer();
    server.once('error', () => resolveResult(false));
    server.listen({port, exclusive:true}, () => server.close(error => resolveResult(!error)));
  });
}
export async function waitForOwnedServerExit({pid,port,mayContinue=()=>true}) {
  const deadline = Date.now() + 5000;
  while (mayContinue() && Date.now() < deadline) {
    if (groupExited(pid) && await portFree(port)) return mayContinue();
    await new Promise(resolveResult => setTimeout(resolveResult,100));
  }
  return false;
}
async function exactPath(path, type) {
  const stat = await lstat(path);
  return !stat.isSymbolicLink() && (type === 'file' ? stat.isFile() : stat.isDirectory()) &&
    await realpath(path) === path;
}
async function ensureDirectory(path) {
  try { await mkdir(path,{mode:0o700}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return exactPath(path,'directory');
}

/** A bounded recovery for suspected stale generated route state, not a diagnosis.
 * Never delete data or move anything other than the canonical app's .next/dev.
 * Caller must already have stopped its own server and verified the port is free. */
export async function preserveNativeRouteCache({appDir, home=homedir(), mayContinue=()=>true}) {
  try {
    const app = resolve(appDir);
    const userHome = resolve(home);
    if (!mayContinue()) return {status:'STOPPED'};
    if (!await exactPath(app,'directory') || !await exactPath(userHome,'directory')) return {status:'REFUSED_PATH'};
    for (const route of nativeRoutes) {
      const source = join(app,route);
      if (!await exactPath(source,'file') || !/\bexport\s+async\s+function\s+POST\s*\(/.test(await readFile(source,'utf8'))) return {status:'REFUSED_ROUTE_SOURCE'};
    }
    const next = join(app,'.next');
    const cache = join(next,'dev');
    if (!await exactPath(next,'directory') || !await exactPath(cache,'directory')) return {status:'REFUSED_PATH'};
    const state = join(userHome,'.zoeskoul');
    const backups = join(state,'cache-backups');
    if (!await ensureDirectory(state) || !await ensureDirectory(backups)) return {status:'REFUSED_BACKUP_PATH'};
    if (!mayContinue()) return {status:'STOPPED'};
    const backup = await mkdtemp(join(backups,'zoebuild-route-recovery.'));
    if (!mayContinue()) return {status:'STOPPED'};
    // Atomic rename only; no copy/delete fallback across filesystems.
    await rename(cache,join(backup,'dev'));
    return {status:'BACKUP_PRESERVED',backup};
  } catch (error) {
    return {status: error.code === 'ENOENT' ? 'REFUSED_MISSING_PATH' : 'FAILED_SAFE'};
  }
}
