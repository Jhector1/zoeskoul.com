import { request } from 'node:http';
import { lstat, realpath, mkdir, mkdtemp, rename, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';

// Synthetic identifiers, never a real project or a usable preview grant.
const base='/api/build/projects/zoebuild_readiness_probe/preview';
const development=`${base}/preview_00000000-0000-4000-8000-000000000000/development`;
// This literal is the canonical base32/checksum label for a synthetic project.
// It must never identify a real project. No probes carry a usable cookie.
const syntheticLabel='p-pjxwkytvnfwgix3smvqwi2lomvzxgx3qojxwezi-17172a39ea';
export function nativeDevOrigins(env=process.env){
  const parse=(value,allowLocalSuffix=false)=>{
    if(typeof value!=='string'||!/^https:\/\/[a-z0-9.-]+\/?$/.test(value))throw Error('NATIVE_DEV_HTTPS_ORIGINS_REQUIRED');
    const u=new URL(value);const labels=u.hostname.split('.');
    if((labels.length<2&&!(allowLocalSuffix&&u.hostname==="localhost"))||labels.some(label=>! /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)||label.startsWith('xn--'))||u.hostname.length>253)throw Error('NATIVE_DEV_HTTPS_ORIGINS_REQUIRED');
    return u;
  };
  const local=env.ZOEBUILD_APPLICATION_PREVIEW_ORIGIN==="https://localhost";
  const editor=parse(env.ZOEBUILD_EDITOR_ORIGIN),preview=parse(env.ZOEBUILD_APPLICATION_PREVIEW_ORIGIN,local);
  if(local && (env.NODE_ENV==="production"||editor.origin!=="https://zoebuild-editor.localhost"))throw Error('NATIVE_DEV_SEPARATE_DOMAINS_REQUIRED');
  if(!local&&(editor.hostname.endsWith('.localhost')||preview.hostname.endsWith('.localhost')))throw Error('NATIVE_DEV_SEPARATE_DOMAINS_REQUIRED');
  if(editor.hostname.split('.').slice(-2).join('.')===preview.hostname.split('.').slice(-2).join('.'))throw Error('NATIVE_DEV_SEPARATE_DOMAINS_REQUIRED');
  return {editorOrigin:editor.origin,editorHost:editor.hostname,previewHost:`${syntheticLabel}.${preview.hostname}`,unknownHost:`invalid.${preview.hostname}`};
}
const routes=Object.freeze([
  {name:'authority',path:'/api/internal/build/preview-source-authority',status:403,code:null},
  {name:'start',path:`${base}/development/start`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'read-access',path:`${development}/read-access`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'update',path:`${development}/update`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'hmr-ticket',path:`${development}/hmr-ticket`,status:401,code:'BUILD_AUTH_REQUIRED'},
  {name:'preview-root',path:'/',method:'GET',host:'previewHost',status:401,denial:true},
  {name:'preview-admission',path:'/.well-known/zoebuild/admit',method:'POST',host:'previewHost',status:403,denial:true},
  {name:'unknown-host',path:'/',method:'GET',host:'unknownHost',status:421,denial:true},
]);
const MAX_RESPONSE_BYTES=16*1024;

function probe(port,route,{idleMs,deadline,activity,mayContinue,origins}){
  return new Promise(resolve=>{
    let finished=false;
    let timer;
    const done=(value)=>{if(finished)return;finished=true;clearTimeout(timer);resolve(value);};
    let lastProgress=Date.now();
    const body=route.denial?undefined:JSON.stringify({sourceVersion:1});
    const host=origins[route.host??'editorHost'];
    const req=request({hostname:'127.0.0.1',port,path:route.path,method:route.method??'POST',headers:{
      Host:host,'X-Forwarded-Host':host,'X-Forwarded-Proto':'https',
      ...(route.denial?{}:{Origin:origins.editorOrigin}),
      ...(body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}),
      // Deliberately no cookies, auth headers, or service secret.
    }},res=>{
      const status=res.statusCode??0;
      if(route.denial){
        const ok=status===route.status&&res.headers['cache-control']==='no-store'&&!res.headers['set-cookie'];
        done({ok,status,reason:ok?'expected_denial':status!==route.status?'unexpected_status':'native_denial_contract'});res.destroy();return;
      }
      const json=/^application\/json(?:;|$)/i.test(String(res.headers['content-type']??''));
      if(!json||status!==route.status){
        done({ok:false,status,reason:json?'unexpected_status':'non_json_response'});
        res.destroy();return;
      }
      let size=0;const chunks=[];
      res.on('data',chunk=>{
        lastProgress=Date.now();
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
    const check=()=>{
      const now=Date.now();
      if (!mayContinue() || now>=deadline || now-Math.max(lastProgress,activity())>=idleMs) {
        done({ok:false,status:null,reason:mayContinue()?'timeout':'stopped'});
        req.destroy();
        return;
      }
      // Keep a single request in flight while the owned server is compiling.
      timer=setTimeout(check,Math.min(500,idleMs,deadline-now));
    };
    timer=setTimeout(check,Math.min(500,idleMs,Math.max(1,deadline-lastProgress)));
    req.on('error',()=>done({ok:false,status:null,reason:'connection_error'}));
    req.end(body);
  });
}

/** A safe negative authorization probe, not authenticated browser readiness.
 * Never start a workspace, mint a grant, read a real project or dispatch media.
 * Native application probes exercise host-bound admission and deny unknown hosts.
 * Compile routes serially to avoid cold-start compilation stampedes. */
export async function verifyNativePreviewRoutes({port,report=()=>{},mayContinue=()=>true,onFailure=()=>{},activity=()=>0,totalTimeoutMs=900000,routeTimeoutMs=120000,env=process.env}){
  let origins;try{origins=nativeDevOrigins(env);}catch{report('ZOEBUILD_DEV_ROUTE_READINESS=INVALID_ORIGIN_CONFIGURATION');return false;}
  const deadline=Date.now()+totalTimeoutMs;
  for(const route of routes){
    if(!mayContinue()){report('ZOEBUILD_DEV_ROUTE_READINESS=STOPPED');return false;}
    const started=Date.now();
    const remaining=deadline-started;
    if(remaining<=0){onFailure({route:route.name,ok:false,status:null,reason:'timeout'});report('ZOEBUILD_DEV_ROUTE_READINESS=TIMEOUT');return false;}
    const result=await probe(port,route,{deadline,idleMs:routeTimeoutMs,activity,mayContinue,origins});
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
  ...['read-access','update','hmr-ticket'].map(name => `${lease}/${name}/route.ts`),
]);
const gatewayRoute='src/app/api/internal/build/application-preview/[buildProjectId]/route.ts';
const recoverableRoutes = new Set(['authority','start','read-access','update','hmr-ticket']);
export function isRouteCacheRecoveryCandidate(failure) {
  return failure?.status===404&&recoverableRoutes.has(failure.route)&&failure.reason==='non_json_response';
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
    const gatewaySource=join(app,gatewayRoute);
    if(!await exactPath(gatewaySource,'file'))return {status:'REFUSED_ROUTE_SOURCE'};
    const gatewayCode=await readFile(gatewaySource,'utf8');
    if(!/\bexport\s+const\s+GET\s*=/.test(gatewayCode)||! /\bexport\s+const\s+POST\s*=/.test(gatewayCode))return {status:'REFUSED_ROUTE_SOURCE'};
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
    // An ownership marker lets future launches expire only their own detached
    // recovery caches. A failed marker write leaves a manually retained backup.
    await writeFile(join(backup,'zoebuild-cache.json'),JSON.stringify({version:1,app,createdAt:Date.now()}),
      {flag:'wx',mode:0o600}).catch(()=>{});
    return {status:'BACKUP_PRESERVED',backup};
  } catch (error) {
    return {status: error.code === 'ENOENT' ? 'REFUSED_MISSING_PATH' : 'FAILED_SAFE'};
  }
}

/** Prune only old, marked, detached caches from this exact launcher checkout. */
export async function pruneNativeRouteCaches({appDir,home=homedir(),now=Date.now()}){
  const app=resolve(appDir);
  const backups=join(resolve(home),'.zoeskoul','cache-backups');
  let removed=0;
  try {
    if(!await exactPath(app,'directory') || !await exactPath(backups,'directory'))return removed;
    const entries=await readdir(backups,{withFileTypes:true});
    for(const entry of entries){
      if(removed===20)break;
      if(!entry.isDirectory() || !/^zoebuild-route-recovery\.[A-Za-z0-9]{6}$/.test(entry.name))continue;
      const dir=join(backups,entry.name);
      const marker=join(dir,'zoebuild-cache.json');
      try {
        if(!await exactPath(dir,'directory') || !await exactPath(marker,'file') ||
          !await exactPath(join(dir,'dev'),'directory'))continue;
        const stat=await lstat(marker);
        if(stat.size>4096 || (process.getuid && stat.uid!==process.getuid()))continue;
        const metadata=JSON.parse(await readFile(marker,'utf8'));
        if(metadata.version!==1 || metadata.app!==app || !Number.isSafeInteger(metadata.createdAt) ||
          Math.max(stat.mtimeMs,metadata.createdAt)>now-7*24*60*60*1000)continue;
        const members=await readdir(dir);
        if(members.length!==2 || !members.includes('dev') || !members.includes('zoebuild-cache.json'))continue;
        await rm(dir,{recursive:true,force:false});
        removed++;
      } catch { /* Filesystem changes or incomplete ownership fail closed. */ }
    }
  } catch { /* Retention cannot prevent startup. */ }
  return removed;
}
