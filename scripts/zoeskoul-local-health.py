#!/usr/bin/env python3
"""Local development health collector. No service mutations or secret output."""
import datetime as dt
import json
import os
import pathlib
import re
import socket
import subprocess
import sys
import stat
import tempfile
import time

SSH = ['/usr/bin/ssh','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','zoeskoul-dev','python3 -B -']

RESOURCE_HELPERS = r'''
# HEALTH2C1B: fixed Runner containers only; no workspace discovery or raw stats export.
def resource_number(text, suffix):
    if not isinstance(text,str) or not text.endswith(suffix): return None
    value=text[:-len(suffix)]
    if not re.fullmatch(r"[0-9]{1,8}(?:\.[0-9]{1,6})?",value): return None
    n=float(value)
    return n if 0 <= n <= 1000000 else None

def resource_bytes(text):
    if not isinstance(text,str): return None
    m=re.fullmatch(r"([0-9]{1,12}(?:\.[0-9]{1,6})?)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)",text.strip())
    if not m: return None
    units={'B':1,'kB':1000,'KB':1000,'MB':1000**2,'GB':1000**3,'TB':1000**4,'KiB':1024,'MiB':1024**2,'GiB':1024**3,'TiB':1024**4}
    n=round(float(m[1])*units[m[2]])
    return n if 0 <= n <= 9007199254740991 else None

def pressure_avg10(text):
    if not isinstance(text,str): return None
    matches=re.findall(r"^some avg10=([0-9]{1,3}(?:\.[0-9]{1,6})?) ",text,re.M)
    if len(matches)!=1: return None
    n=float(matches[0])
    return n if 0 <= n <= 100 else None

def host_pressure():
    out={}
    for key in ('cpu','memory','io'):
        try: out[key]=pressure_avg10(pathlib.Path('/proc/pressure',key).read_text())
        except OSError: out[key]=None
    return out

def runner_resources(run, docker, name):
    # Inspect only fixed identity and resource fields. A stopped/missing Runner is
    # not zero usage. Recheck identity after sampling to reject replacement races.
    fmt='{{json .Id}} {{json .State.Running}} {{json .State.StartedAt}} {{json .HostConfig.Memory}} {{json .HostConfig.NanoCpus}} {{json .HostConfig.CpuQuota}} {{json .HostConfig.CpuPeriod}} {{json .HostConfig.PidsLimit}}'
    args=docker+['inspect','--format',fmt,name]
    rc,raw=run(args,5)
    if rc!=0: return {'status':'unavailable'}
    try:
        ident,running,started,memory,nano,quota,period,pids=json.loads('['+','.join(raw.split())+']')
        if not isinstance(ident,str) or not re.fullmatch(r'[0-9a-f]{64}',ident) or not isinstance(running,bool): raise ValueError()
        if not running: return {'status':'stopped'}
        if not isinstance(started,str) or not re.fullmatch(r'[0-9T:.Z+-]{20,40}',started): raise ValueError()
        if any(type(v) is not int for v in (memory,nano,quota,period)) or (pids is not None and type(pids) is not int): raise ValueError()
        if not (0<=memory<=9007199254740991 and 0<=nano<=9007199254740991 and -1<=quota<=100000000 and 0<=period<=1000000 and (pids is None or -1<=pids<=1000000)): raise ValueError()
        cpu_limit=nano/1e9 if nano>0 else quota/(period or 100000) if quota>0 else None
        if cpu_limit is not None and not 0<cpu_limit<=1000000: raise ValueError()
    except (ValueError,TypeError,OverflowError): return {'status':'invalid'}
    rc,raw_stats=run(docker+['stats','--no-stream','--no-trunc','--format','{{json .}}',ident],7)
    if rc!=0: return {'status':'unavailable'}
    try:
        row=json.loads(raw_stats)
        if not isinstance(row,dict) or row.get('ID')!=ident: raise ValueError()
        cpu=resource_number(row.get('CPUPerc'),'%')
        mem=row.get('MemUsage')
        used=resource_bytes(mem.split('/',1)[0]) if isinstance(mem,str) and mem.count('/')==1 else None
        raw_pids=row.get('PIDs')
        count=int(raw_pids) if isinstance(raw_pids,str) and re.fullmatch(r'[0-9]{1,7}',raw_pids) else None
        if count is not None and count>1000000: count=None
        if cpu is None and used is None and count is None: raise ValueError()
    except (ValueError,TypeError,OverflowError): return {'status':'invalid'}
    rc,after=run(args,5)
    if rc!=0 or after.strip()!=raw.strip(): return {'status':'unavailable'}
    return {'status':'available','cpuPercent':cpu,'cpuLimitCores':cpu_limit,
            'memoryBytes':used,'memoryLimitBytes':memory or None,
            'pids':count,'pidsLimit':pids if pids is not None and pids>0 else None}
'''

# The existing Runner is the authorized socket client. Only GET requests; never
# export engine IDs, workload IDs, labels, names, or response bodies to the Mac.
EXECUTOR_NODE = r"""
const http = require('node:http');
const fs = require('node:fs');
const LIMIT = 100;
function classify(rows, pool) {
  if (!Array.isArray(rows) || rows.length > LIMIT) return {status:'bounded-limit'};
  const counts = {running:0, stopped:0, other:0, unclassified:0};
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row.Id !== 'string' || !/^[a-f0-9]{64}$/.test(row.Id) || seen.has(row.Id) || typeof row.State !== 'string') return {status:'invalid'};
    seen.add(row.Id);
    const l = row.Labels || {};
    if (typeof l !== 'object' || Array.isArray(l)) return {status:'invalid'};
    const purpose = l['com.zoeskoul.runner.purpose'];
    const managed = l['com.zoeskoul.runner'] === 'true';
    const persistent = l['com.zoeskoul.learning.persistent-guest'] === 'private-proof-v1';
    const learning = persistent || (managed && purpose === 'learn');
    const build = managed && ['tanstack-start-preview','production-build','build-bootstrap','project-thumbnail'].includes(purpose);
    if ((learning && build) || (pool === 'zoebuild' ? learning : build)) return {status:'scope-conflict'};
    if (!(pool === 'zoebuild' ? build : learning)) { counts.unclassified++; continue; }
    if (row.State === 'running') counts.running++;
    else if (['exited','created'].includes(row.State)) counts.stopped++;
    else counts.other++;
  }
  return {status:'available',...counts};
}
function get(socketPath,path) {
  return new Promise((resolve,reject)=>{
    let timer, size=0, chunks=[];
    const req=http.request({socketPath,path,method:'GET'},res=>{
      if(res.statusCode!==200){res.destroy();reject(Error('http'));return;}
      res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){req.destroy(Error('limit'));return;}chunks.push(chunk);});
      res.on('error',reject);
      res.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))}catch(e){reject(e)}});
    });
    timer=setTimeout(()=>req.destroy(Error('timeout')),3000);
    req.on('error',reject);req.on('close',()=>clearTimeout(timer));req.end();
  });
}
async function main() {
  const p=process.env, pool=p.RUNNER_EXECUTION_POOL;
  if(!['zoebuild','zoeskoul-learning'].includes(pool))return {status:'unverified'};
  const paths=[p.DOCKER_HOST,p.DOCKER_SOCKET,p.RUNNER_DOCKER_SOCKET_IN_CONTAINER].filter(Boolean).map(v=>v.replace(/^unix:\/\//,''));
  if(!paths.length || paths.some(v=>v!==paths[0]) || !/^\/[a-zA-Z0-9_./-]+\.sock$/.test(paths[0]) || paths[0].split('/').includes('..'))return {status:'unverified'};
  if(!fs.statSync(paths[0]).isSocket())return {status:'unverified'};
  const info=await get(paths[0],'/info');
  if(!info || typeof info.ID!=='string' || !/^[a-zA-Z0-9:-]{8,128}$/.test(info.ID) || !Array.isArray(info.SecurityOptions) || !info.SecurityOptions.some(v=>typeof v==='string'&&v.split(',').includes('name=rootless')))return {status:'unverified'};
  if(!Number.isSafeInteger(info.Containers) || info.Containers<0)return {status:'invalid'};
  if(info.Containers>LIMIT)return {status:'bounded-limit'};
  const rows=await get(paths[0],'/containers/json?all=1&limit=101');
  const result=classify(rows,pool);
  if(result.status==='available' && rows.length!==info.Containers)return {status:'unavailable'};
  return {...result,pool,engine:info.ID};
}
if(process.argv[1]==='--self-test') {
  const assert=require('node:assert/strict'), row=(i,state,labels)=>({Id:String(i).repeat(64),State:state,Labels:labels});
  const build={'com.zoeskoul.runner':'true','com.zoeskoul.runner.purpose':'tanstack-start-preview',private:'secret'};
  const learn={'com.zoeskoul.runner':'true','com.zoeskoul.runner.purpose':'learn'};
  const persistent={'com.zoeskoul.learning.persistent-guest':'private-proof-v1'};
  assert.deepEqual(classify([], 'zoebuild'),{status:'available',running:0,stopped:0,other:0,unclassified:0});
  assert.deepEqual(classify([row(1,'running',build),row(2,'exited',build),row(3,'paused',build),row(4,'running',{})],'zoebuild'),{status:'available',running:1,stopped:1,other:1,unclassified:1});
  assert.equal(classify([row(1,'running',learn)],'zoebuild').status,'scope-conflict');
  assert.equal(classify([row(1,'running',build)],'zoeskoul-learning').status,'scope-conflict');
  assert.equal(classify([row(1,'exited',persistent)],'zoeskoul-learning').stopped,1);
  assert.equal(classify([row(1,'running',build),row(1,'running',build)],'zoebuild').status,'invalid');
  assert.equal(classify(Array(101).fill({}),'zoebuild').status,'bounded-limit');
  console.log('HEALTH2C1C_INVENTORY_NODE_SELF_TEST=PASS');
} else main().then(v=>console.log(JSON.stringify(v))).catch(()=>console.log(JSON.stringify({status:'unavailable'})));
"""

INVENTORY_HELPERS = r'''
def executor_inventory(run, docker, name, node):
    rc, raw = run(docker+['exec',name,'node','-e',node],9)
    if rc!=0: return {'status':'unavailable'}
    try:
        result=json.loads(raw)
        return result if isinstance(result,dict) else {'status':'invalid'}
    except ValueError: return {'status':'invalid'}

def isolated_inventories(samples):
    pools={'zoebuild-runner-runner-1':'zoebuild','zoeskoul-learning-runner-1':'zoeskoul-learning'}
    allowed={'unavailable','invalid','unverified','bounded-limit','scope-conflict'}
    result={}
    engines={}
    for name,pool in pools.items():
        sample=samples.get(name) or {}
        status=sample.get('status')
        if status!='available':
            result[name]={'status':status if isinstance(status,str) and status in allowed else 'unavailable'}
            continue
        engine=sample.get('engine')
        counts={k:sample.get(k) for k in ('running','stopped','other','unclassified')}
        if sample.get('pool')!=pool or not isinstance(engine,str) or not re.fullmatch(r'[a-zA-Z0-9:-]{8,128}',engine) or any(type(v) is not int or not 0<=v<=100 for v in counts.values()) or sum(counts.values())>100:
            result[name]={'status':'invalid'}; continue
        engines[name]=engine
        result[name]={'status':'available',**counts}
    # Without two verified distinct rootless endpoints, do not claim isolated counts.
    if len(engines)!=2 or len(set(engines.values()))!=2:
        for name in engines: result[name]={'status':'scope-conflict' if len(engines)==2 else 'unverified'}
    return result
'''

# Runs on the verified Ubuntu VM. Only bounded, explicitly selected fields leave it.
REMOTE = r'''
import json, subprocess, socket, shutil, pathlib, time, re, os, concurrent.futures
D=['docker','--host','unix:///var/run/docker.sock']
def run(args, timeout=8):
    try:
        p=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
        return p.returncode,p.stdout
    except (OSError,subprocess.TimeoutExpired): return -1,''
def tcp(port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=2): return True
    except OSError: return False
out={'hostMatches':socket.gethostname()=='jean-VirtualBox'}
if not out['hostMatches']:
    print(json.dumps(out)); raise SystemExit(0)
''' + RESOURCE_HELPERS + INVENTORY_HELPERS + '\nEXECUTOR_NODE=' + repr(EXECUTOR_NODE) + r'''
usage=shutil.disk_usage('/')
mem={}
for line in pathlib.Path('/proc/meminfo').read_text().splitlines():
    k,_,v=line.partition(':')
    if k in ('MemTotal','MemAvailable','SwapTotal','SwapFree'): mem[k+'KiB']=int(v.split()[0])
out.update(diskFreeBytes=usage.free,diskTotalBytes=usage.total,memory=mem,uptimeSeconds=int(float(pathlib.Path('/proc/uptime').read_text().split()[0])))
fs=os.statvfs('/')
out['hostCapacity']={'logicalCpus':os.cpu_count(),'loadAverage':list(os.getloadavg()),'inodesFree':fs.f_favail,'inodesTotal':fs.f_files}
out['dockerActive']=run(['systemctl','is-active','docker'])[1].strip()=='active'
out['authorityBridgeTcp33004']=tcp(33004)
rc,s=run(['curl','--noproxy','*','--connect-timeout','3','--max-time','6','-sS','-o','/dev/null','-H','Host: runner.localhost','-w','%{http_code}','http://127.0.0.1/healthz'])
out['runnerIngressHttp']=int(s) if rc==0 and re.fullmatch(r'\d{3}',s) else None
NODE=r"""
(async()=>{
 const p=process.env, pool=p.RUNNER_EXECUTION_POOL;
 const r={pool:['zoebuild','zoeskoul-learning'].includes(pool)?pool:'other',workerVerificationEnabled:p.ZOEBUILD_GENERAL_WORKER_VERIFICATION==='1',authorityConfigured:!!p.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET,authorityUrlConfigured:!!p.ZOEBUILD_PREVIEW_AUTHORITY_URL,developmentStartEnabled:p.ZOEBUILD_DEVELOPMENT_PREVIEW_START_ENABLED==='true',runnerSecretConfigured:!!p.RUNNER_SHARED_SECRET};
 // Read the already-authenticated deployment snapshot; never export the response body.
 async function check(path,headers={}){
   try {
     const q=await fetch('http://127.0.0.1:4001'+path,{headers,redirect:'error',signal:AbortSignal.timeout(4000)});
     let body;try{body=await q.json()}catch{}
     return {health:{http:q.status,ok:q.status===200&&body?.ok===true},deployment:q.status===200&&body?.ok===true?body.zoebuildDeployment:null};
   } catch {return {health:{http:null,ok:false},deployment:null}}
 }
 const [pub,auth]=await Promise.all([check('/healthz'),p.RUNNER_SHARED_SECRET?check('/health',{'x-runner-secret':p.RUNNER_SHARED_SECRET,'x-actor-key':'metrics'}):Promise.resolve(null)]);
 r.publicHealth=pub.health;
 r.authenticatedHealth=auth?.health??null;
 if(pool==='zoebuild') {
   const d=auth?.deployment;
   const boolean=v=>typeof v==='boolean'?v:null;
   const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=1000000?v:null;
   const q=d?.previewStartQueue;
   // All values come from the effective container environment, not Compose files.
   const flags={
     startup:p.ZOEBUILD_TANSTACK_PREVIEW_START_ENABLED==='true',
     developmentStart:p.ZOEBUILD_DEVELOPMENT_PREVIEW_START_ENABLED==='true',
     developmentRead:p.ZOEBUILD_DEVELOPMENT_PREVIEW_READ_ENABLED==='true',
     developmentUpdate:p.ZOEBUILD_DEVELOPMENT_PREVIEW_UPDATE_ENABLED==='true',
     previewHmr:p.ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_ENABLED==='true',
     hmrGateway:p.ZOEBUILD_DEVELOPMENT_HMR_GATEWAY_ENABLED==='true',
     binaryHmr:p.ZOEBUILD_DEVELOPMENT_PREVIEW_BINARY_HMR_ENABLED==='true',
     workerVerification:p.ZOEBUILD_GENERAL_WORKER_VERIFICATION==='1',
     thumbnails:p.ZOEBUILD_PROJECT_THUMBNAILS_ENABLED==='true',
     dependencyApproval:!!p.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET,
     authoritySecret:typeof p.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET==='string'&&p.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET.length>=32,
   };
   // Same endpoint shape as the saved-source client. TCP only: never send a secret,
   // fake owner or project, and never label this an authenticated roundtrip.
   async function authorityTransport(){
     let u;try{u=new URL(p.ZOEBUILD_PREVIEW_AUTHORITY_URL)}catch{return 'invalid-endpoint'}
     if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash||u.search||u.pathname!=='/api/internal/build/preview-source-authority')return 'invalid-endpoint';
     const net=await import('node:net');
     return new Promise(resolve=>{
       let sock,timer,settled=false;
       const finish=value=>{if(settled)return;settled=true;clearTimeout(timer);sock?.destroy();resolve(value)};
       try{
         sock=net.createConnection({host:u.hostname.replace(/^\[|\]$/g,''),port:Number(u.port||(u.protocol==='https:'?443:80))});
         timer=setTimeout(()=>finish('unreachable'),3000);
         sock.once('connect',()=>finish('reachable'));
         sock.once('error',()=>finish('unreachable'));
       }catch{finish('unreachable')}
     });
   }
   // Use the same filesystem and reserve formula as Runner workspace admission.
   // Read only: statfs never creates a directory or reserves capacity.
   const numeric=(v, min, max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
   const envNumber=(key, fallback, min, max)=>{
     const raw=p[key];
     return numeric(raw===undefined?fallback:raw.trim()?Number(raw):NaN,min,max);
   };
   const minFreeBytes=envNumber('RUNNER_MIN_FREE_BYTES',8*1024**3,1,Number.MAX_SAFE_INTEGER);
   const minFreePercent=envNumber('RUNNER_MIN_FREE_PERCENT',10,1,50);
   r.capacity={minFreeBytes,minFreePercent,
     buildMemoryMiB:envNumber('RUNNER_BUILD_MEMORY_LIMIT_MB',384,1,1048576),
     buildCpuQuota:envNumber('RUNNER_BUILD_CPU_QUOTA',100000,1,100000000),
     buildPids:envNumber('RUNNER_BUILD_PIDS_LIMIT',96,1,1000000),
     installMemoryMiB:envNumber('RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB',384,384,1024)};
   try {
     const {statfs}=await import('node:fs/promises');
     if(p.RUNNER_WORKSPACE_ROOT || p.RUNNER_WORKSPACE_ROOT===undefined){
       const f=await statfs(p.RUNNER_WORKSPACE_ROOT??"/workspaces");
       r.capacity.workspace={freeBytes:f.bavail*f.bsize,totalBytes:f.blocks*f.bsize,inodesFree:f.ffree,inodesTotal:f.files};
     }
   } catch {} // Unknown is not healthy.
   // This existing authenticated metrics endpoint returns process-lifetime counters.
   // Select fixed keys, never return raw metrics, arbitrary labels or credentials.
   // Match the successful standalone /metrics probe's bounded 12s budget.
   // Keep health and metrics distinct; expose only fixed status codes and timing.
   r.performanceProbe={status:'health-not-verified'};
   if(auth?.health.ok && p.RUNNER_SHARED_SECRET){
     const started=performance.now();
     const signal=AbortSignal.timeout(12000);
     const port=p.PORT||'4001';
     try {
       if(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535){
         r.performanceProbe.status='invalid-port';
       }else{
         const response=await fetch('http://127.0.0.1:'+port+'/metrics',{headers:{'x-runner-secret':p.RUNNER_SHARED_SECRET,'x-actor-key':'u:'+'0'.repeat(64)},redirect:'error',signal});
         r.performanceProbe.http=response.status;
         if(response.ok){
           let l;
           try{l=(await response.json())?.zoeBuildPreview?.lifecycle}catch{}
           r.performanceProbe.status=signal.aborted?'timeout':'invalid-response';
           if(!signal.aborted && l && typeof l==='object' && !Array.isArray(l) && count(l.nativeStartup?.started)!==null){
             const select=(obj,keys)=>Object.fromEntries(keys.map(k=>[k,count(obj?.[k])]));
             const durationKeys=['native_start.stage.operation_total','native_start.stage.queue_wait','native_start.stage.runner_authorization','native_start.stage.workspace_create','native_start.stage.dependency_install','native_start.stage.container_launch','native_start.stage.vite_readiness','native_start.stage.first_ssr','dependency_layer_lookup','dependency_layer_verification','dependency_layer_publication','startup_detail.detached_attestation.ok','startup_detail.native_source_authority.ok','startup_detail.native_source_authority.error','startup_detail.native_source_recheck.ok','transport_request','cleanup'];
             r.performance={startup:select(l.nativeStartup,['active','started','succeeded','failed','cancelled']),installs:select(l.dependencyInstalls,['started','succeeded','failed']),cleanup:select(l.cleanup,['attempts','failures']),transport:select(l.transportRequests,['started','failed','readinessFailures']),layers:select(l.dependencyLayers?.lookups,['hit','miss','rejected','corrupt','unavailable']),durations:Object.fromEntries(durationKeys.flatMap(k=>{const v=l.durations?.[k];return v?[ [k,{count:count(v.count),totalMs:numeric(v.totalMs,0,Number.MAX_SAFE_INTEGER),maxMs:numeric(v.maxMs,0,Number.MAX_SAFE_INTEGER)}] ]:[]}))};
             r.performanceProbe.status='available';
           }
         } else {r.performanceProbe.status='http-error';}
       }
     } catch {r.performanceProbe.status=signal.aborted?'timeout':'transport-error';}
     finally {r.performanceProbe.elapsedMs=Math.round(performance.now()-started);}
   }
   r.previewReadiness={flags,admissionOpen:boolean(d?.admissionOpen),authorityTransport:await authorityTransport(),
     queue:{admitted:count(q?.admitted),executing:count(q?.executing),waiting:count(q?.waiting),limit:count(q?.limit)},
     nativeStartupActive:count(d?.nativeStartupActive)};
 }
 console.log(JSON.stringify(r));
})().catch(()=>process.exitCode=1)
"""
names=['zoebuild-runner-runner-1','zoeskoul-learning-runner-1']
# Collect in parallel with existing probes; each fixed container has a 17s command budget.
resource_executor=concurrent.futures.ThreadPoolExecutor(max_workers=2)
resource_jobs={name:resource_executor.submit(runner_resources,run,D,name) for name in names}
inventory_executor=concurrent.futures.ThreadPoolExecutor(max_workers=2)
inventory_jobs={name:inventory_executor.submit(executor_inventory,run,D,name,EXECUTOR_NODE) for name in names}
out['hostPressure']=host_pressure()
out['runners']=[]
for name in names:
    r={'name':name}
    rc,s=run(D+['inspect','--format','{{json .State}} {{json .HostConfig.RestartPolicy.Name}} {{json .Config.Image}} {{json .Image}} {{json .RestartCount}}',name])
    if rc!=0: r['inspection']='unavailable';out['runners'].append(r);continue
    try:
        decoder=json.JSONDecoder(); vals=[]
        for _ in range(5):
            v,end=decoder.raw_decode(s.lstrip());vals.append(v);s=s.lstrip()[end:]
        state,policy,image,imageid,restarts=vals
        r.update(running=state.get('Running') is True,status=state.get('Status'),oomKilled=state.get('OOMKilled') is True,health=state.get('Health',{}).get('Status','not-configured'),restartPolicy=policy,image=image,imageId=imageid,restarts=restarts)
    except (ValueError,TypeError,AttributeError): r['inspection']='invalid';out['runners'].append(r);continue
    if r['running']:
        rc,s=run(D+['exec',name,'node','-e',NODE],30)
        try: r['probe']=json.loads(s) if rc==0 else None
        except ValueError: r['probe']=None
    out['runners'].append(r)
# Recent historical startup evidence, never used to assert current readiness.
out['recentStartupFailure']=None
out['recentStartupLogProbe']='unavailable'
try:
    p=subprocess.run(D+['logs','--since','20m','--tail','2500','zoebuild-runner-runner-1'],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,timeout=5)
    if p.returncode==0:
        out['recentStartupLogProbe']='available'
        stages={'dependency_authorization','saved_source_authority','runtime_identity','lease_admission','capacity','driver_validation','recovery_journal','workspace','dependencies','container','readiness','saved_source_recheck'}
        categories={'source_hmr_incompatible','source_authority_rejected','runtime_identity_failed','lease_or_reattachment','capacity_rejected','driver_validation_failed','recovery_journal_failed','workspace_failed','dependencies_failed','container_failed','readiness_failed','startup_failed','RUNNER_DISK_LOW','RUNNER_WORKSPACE_STORAGE_LIMIT'}
        # Preserve record order across stdout/stderr. Export fixed categories and
        # an optional validated server-generated UUID, never arbitrary log text.
        for m in re.finditer(r'RUNNER development preview (?:start failed|capacity rejected)\s*\{([^}]{0,3000})\}',p.stdout):
            stage=re.search(r"\bstage:\s*['\"]([a-z_]+)['\"]",m[1])
            category=re.search(r"\b(?:category|code):\s*['\"]([a-zA-Z_]+)['\"]",m[1])
            correlation=re.search(r"\brequestCorrelation:\s*['\"]([0-9a-fA-F-]{36})['\"]",m[1])
            request_id=correlation[1] if correlation and re.fullmatch(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}',correlation[1]) else None
            if stage and category and stage[1] in stages and category[1] in categories:
                out['recentStartupFailure']={'stage':stage[1],'category':category[1],'requestId':request_id}
except (OSError,subprocess.TimeoutExpired): pass
for r in out['runners']:
    try: r['resources']=resource_jobs[r['name']].result()
    except Exception: r['resources']={'status':'unavailable'}
resource_executor.shutdown()
raw_inventory={}
for name,job in inventory_jobs.items():
    try: raw_inventory[name]=job.result()
    except Exception: raw_inventory[name]={'status':'unavailable'}
inventory_executor.shutdown()
inventory=isolated_inventories(raw_inventory)
for r in out['runners']:
    r['workspaceInventory']=inventory[r['name']]
print(json.dumps(out))
'''

def command(args, timeout=10):
    try:
        p=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
        return p.returncode,p.stdout
    except (OSError,subprocess.TimeoutExpired): return -1,''

def tcp(port):
    try:
        with socket.create_connection(('127.0.0.1',port),timeout=2): return True
    except OSError: return False

def ingress():
    # Explicit Host header avoids dependence on macOS .localhost DNS handling.
    rc,s=command(['curl','--noproxy','*','--connect-timeout','3','--max-time','8','-sS','-o','/dev/null','-H','Host: runner.localhost:8080','-w','%{http_code}','http://127.0.0.1:8080/healthz'])
    return int(s) if rc==0 and re.fullmatch(r'\d{3}',s) else None


# Read only the registered development VM's state; never start/resume a VM.
VM_UUID='c65ab2af-e16e-41af-9f73-7969ed2be3cc'
VM_STATES={'running','poweroff','saved','paused','aborted','starting','stopping','saving','restoring','stuck'}
def parse_vm_state(text):
    matches=re.findall(r'^VMState="([a-z]+)"$',text,re.MULTILINE)
    return matches[0] if len(matches)==1 and matches[0] in VM_STATES else 'unknown'

def virtualbox_state():
    if sys.platform!='darwin': return 'unavailable'
    for binary in ('/Applications/VirtualBox.app/Contents/MacOS/VBoxManage','/usr/local/bin/VBoxManage','/opt/homebrew/bin/VBoxManage'):
        if not os.path.isfile(binary) or not os.access(binary,os.X_OK): continue
        rc,text=command([binary,'showvminfo',VM_UUID,'--machinereadable'],5)
        return parse_vm_state(text) if rc==0 else 'unavailable'
    return 'unavailable'

def ssh_identity():
    # Only used when full collection fails. Separate SSH access from collector failure.
    args=['/usr/bin/ssh','-n','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=5','-o','ClearAllForwardings=yes','zoeskoul-dev','printf "%s|%s" "$(hostname)" "$(id -un)"']
    rc,text=command(args,9)
    if rc!=0: return 'unavailable'
    return 'verified' if text.strip()=='jean-VirtualBox|jean' else 'unexpected-identity'

# Recovery is a separate LaunchAgent. Only its bounded, fresh status enters the
# read-only collector snapshot. Never import supervisor logs or arbitrary errors.
RECOVERY_STATES = {'delegated-to-launcher','ingress-healthy','listener-review','vm-unavailable','guest-ingress-unavailable','restored','helper-failed','local-contract-refused','inspection-unavailable'}
def read_recovery(path, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as f:
            st = os.fstat(f.fileno())
            if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_size > 4096: return None
            data = json.loads(f.read(4097))
        if not isinstance(data, dict) or data.get('environment') != 'local-development': return None
        status, stamp = data.get('status'), data.get('observedAt')
        if not isinstance(status, str) or status not in RECOVERY_STATES or not isinstance(stamp, str) or len(stamp) > 40: return None
        age = (now - dt.datetime.fromisoformat(stamp)).total_seconds()
        if not -5 <= age <= 180: return None
        return {'status':status,'observedAt':stamp}
    except (OSError, ValueError, TypeError, OverflowError): return None

def collect():
    mac={'runnerTcp8080':tcp(8080),'runnerIngressHttp':ingress(),'postgresTcp55432':tcp(55432),'zoebuildTcp3004':tcp(3004)}
    vm_state=virtualbox_state()
    vm=None
    try:
        p=subprocess.run(SSH,input=REMOTE,text=True,capture_output=True,timeout=90)
        if p.returncode==0:
            candidate=json.loads(p.stdout)
            if isinstance(candidate,dict) and candidate.get('hostMatches') is True: vm=candidate
    except (OSError,subprocess.TimeoutExpired,ValueError): pass
    ssh_state='verified' if vm is not None else ssh_identity()
    return {'schema':'zoeskoul.health-checkpoint.v2','environment':'local-development',
            'observedAt':dt.datetime.now(dt.timezone.utc).isoformat(),'mac':mac,'vm':vm,
            'lifecycle':{'virtualboxState':vm_state,'sshIdentity':ssh_state,
                         'recovery':read_recovery(pathlib.Path.home()/'.zoeskoul/health/tunnel-recovery.json')}}

def publish(snapshot, directory):
    directory.mkdir(mode=0o700,parents=True,exist_ok=True)
    st=directory.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        raise RuntimeError('Health directory must be private and owned by the current user')
    fd,name=tempfile.mkstemp(prefix='.health-',dir=directory)
    try:
        with os.fdopen(fd,'w') as f:
            json.dump(snapshot,f,separators=(',',':')); f.write('\n'); f.flush(); os.fsync(f.fileno())
        os.replace(name,directory/'local-development.json')
    finally:
        if os.path.exists(name): os.unlink(name)

def diagnostic(snapshot):
    vm=snapshot.get('vm') or {}
    build=next((r for r in vm.get('runners',[]) if r.get('name')=='zoebuild-runner-runner-1'),None)
    return {'observedAt':snapshot['observedAt'],'environment':snapshot['environment'],
            'mac':snapshot['mac'],'lifecycle':snapshot.get('lifecycle',{}),'vmReachable':vm.get('hostMatches') is True,
            'dockerActive':vm.get('dockerActive'),'authorityBridgeTcp33004':vm.get('authorityBridgeTcp33004'),
            'vmIngressHttp':vm.get('runnerIngressHttp'),'diskFreeBytes':vm.get('diskFreeBytes'),
            'memoryAvailableKiB':(vm.get('memory') or {}).get('MemAvailableKiB'),
            'hostPressure':vm.get('hostPressure'),
            'runnerResources':{scope:next((r.get('resources') for r in vm.get('runners',[]) if r.get('name')==name),None) for scope,name in [('zoebuild','zoebuild-runner-runner-1'),('zoelearning','zoeskoul-learning-runner-1')]},
            'workspaceInventory':{scope:next((r.get('workspaceInventory') for r in vm.get('runners',[]) if r.get('name')==name),None) for scope,name in [('zoebuild','zoebuild-runner-runner-1'),('zoelearning','zoeskoul-learning-runner-1')]},
            'zoebuild':build,'recentStartupFailure':vm.get('recentStartupFailure'),
            'recentStartupLogProbe':vm.get('recentStartupLogProbe','unavailable'),
            'endToEndPreview':'not-checked'}

def selftest():
    compile(REMOTE,'vm_checkpoint','exec')
    ns={'json':json,'re':re,'pathlib':pathlib}
    exec(RESOURCE_HELPERS,ns)
    exec(INVENTORY_HELPERS,ns)
    a,b='zoebuild-runner-runner-1','zoeskoul-learning-runner-1'
    first={'status':'available','pool':'zoebuild','engine':'engine-a','running':1,'stopped':0,'other':0,'unclassified':0}
    second={**first,'pool':'zoeskoul-learning','engine':'engine-b'}
    sample=ns['isolated_inventories']({a:first,b:second})
    assert sample[a]=={'status':'available','running':1,'stopped':0,'other':0,'unclassified':0}
    assert ns['isolated_inventories']({a:first,b:{**second,'engine':'engine-a'}})[a]=={'status':'scope-conflict'}
    assert ns['isolated_inventories']({a:first})[a]=={'status':'unverified'}
    assert ns['isolated_inventories']({a:{**first,'running':True},b:second})[a]=={'status':'invalid'}
    assert ns['isolated_inventories']({a:{**first,'pool':'zoeskoul-learning'},b:second})[a]=={'status':'invalid'}
    assert ns['resource_bytes']('1.5GiB')==1610612736
    assert ns['resource_bytes']('12MB')==12000000
    assert ns['resource_bytes']('secret') is None
    assert ns['resource_number']('125.50%','%')==125.5
    assert ns['pressure_avg10']('some avg10=0.12 avg60=0.00 total=1')==0.12
    assert ns['pressure_avg10']('some avg10=101.0 avg60=0.00') is None
    ident='a'*64
    inspect=json.dumps(ident)+' true "2026-11-29T16:20:00Z" 1073741824 0 200000 100000 96'
    stats=json.dumps({'ID':ident,'CPUPerc':'150.0%','MemUsage':'512MiB / 1GiB','PIDs':'12','Name':'private-name'})
    def sample(responses):
        it=iter(responses)
        return ns['runner_resources'](lambda *_:next(it),['docker'],'fixed')
    r=sample([(0,inspect),(0,stats),(0,inspect)])
    assert r=={'status':'available','cpuPercent':150.0,'cpuLimitCores':2.0,'memoryBytes':536870912,'memoryLimitBytes':1073741824,'pids':12,'pidsLimit':96}
    assert sample([(0,inspect),(0,stats),(0,inspect.replace(ident,'b'*64))])=={'status':'unavailable'}
    assert sample([(0,inspect),(0,stats),(0,inspect.replace('16:20:00','16:21:00'))])=={'status':'unavailable'}
    assert sample([(0,inspect.replace('true','false'))])=={'status':'stopped'}
    assert sample([(1,'private-error')])=={'status':'unavailable'}
    unlimited=inspect.replace('1073741824 0 200000 100000 96','0 0 0 0 null')
    r=sample([(0,unlimited),(0,stats),(0,unlimited)])
    assert all(r[k] is None for k in ('cpuLimitCores','memoryLimitBytes','pidsLimit'))
    assert sample([(0,inspect),(0,stats.replace(ident,'b'*64))])=={'status':'invalid'}

    assert parse_vm_state('name="private"\nVMState="running"\n')=='running'
    assert parse_vm_state('VMState="poweroff"\n')=='poweroff'
    assert parse_vm_state('VMState="paused"\n')=='paused'
    assert parse_vm_state('VMState="secret"\n')=='unknown'
    assert parse_vm_state('VMState="running"\nVMState="paused"\n')=='unknown'
    assert parse_vm_state('')=='unknown'

    result=diagnostic({'observedAt':'test','environment':'local-development','mac':{},'vm':{'runners':[{'name':'zoeskoul-learning-runner-1'},{'name':'zoebuild-runner-runner-1'}]}})
    assert result['zoebuild']['name']=='zoebuild-runner-runner-1'
    assert 'zoeskoul-learning-runner-1' not in json.dumps(result)
    assert result['endToEndPreview']=='not-checked'
    with tempfile.TemporaryDirectory() as tmp:
        d=pathlib.Path(tmp)/'health'
        publish({'observedAt':'test'},d)
        assert json.loads((d/'local-development.json').read_text())=={'observedAt':'test'}
        assert (d/'local-development.json').stat().st_mode & 0o077==0
        publish({'observedAt':'new'},d)
        assert json.loads((d/'local-development.json').read_text())=={'observedAt':'new'}
    with tempfile.TemporaryDirectory() as tmp:
        path=pathlib.Path(tmp)/'recovery.json'
        now=dt.datetime.now(dt.timezone.utc)
        data={'environment':'local-development','observedAt':now.isoformat(),'status':'restored','secret':'not-exported'}
        path.write_text(json.dumps(data)); path.chmod(0o600)
        assert read_recovery(path,now)=={'status':'restored','observedAt':data['observedAt']}
        assert read_recovery(path,now+dt.timedelta(seconds=181)) is None
        assert read_recovery(path,now-dt.timedelta(seconds=6)) is None
        path.chmod(0o644); assert read_recovery(path,now) is None
        path.chmod(0o600); data['status']='secret-value'; path.write_text(json.dumps(data)); assert read_recovery(path,now) is None
        data['status']=[]; path.write_text(json.dumps(data)); assert read_recovery(path,now) is None
    print('ZH1D_COLLECTOR_SELF_TEST=PASS')

def main():
    if sys.argv[1:]==['--self-test']: selftest();return
    if sys.argv[1:]==['--diagnose']:
        # On-demand observation, independent of the watch loop; no snapshot overwrite.
        print(json.dumps(diagnostic(collect()),indent=2),flush=True);return
    if sys.argv[1:] not in ([],['--watch']): raise SystemExit('Use no arguments, --watch, --diagnose or --self-test')
    os.umask(0o077)
    directory=pathlib.Path.home()/'.zoeskoul/health'
    first=True
    while True:
        snapshot=collect()
        publish(snapshot,directory)
        if first:
            print(json.dumps(diagnostic(snapshot),indent=2),flush=True)
            first=False
        vm=snapshot['vm'] or {}
        print(json.dumps({'observedAt':snapshot['observedAt'],'vmReachable':vm.get('hostMatches') is True,
          'macIngressHttp':snapshot['mac']['runnerIngressHttp'],'recentStartupFailure':vm.get('recentStartupFailure')}),flush=True)
        if not sys.argv[1:]: break
        time.sleep(30)

if __name__=='__main__':
    try: main()
    except KeyboardInterrupt: pass
