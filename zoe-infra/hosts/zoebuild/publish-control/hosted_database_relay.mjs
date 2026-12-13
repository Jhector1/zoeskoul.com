// Trusted rootless sidecar. Generated applications receive ONLY /bridge/relay
// read-only (mounted at /run/zoe-app-db), not this code, grants or upstream.
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {openStandalonePostgresRelay} from './standalonePostgresRelay.ts';

async function readPrivate(file){
 const fd=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=await fd.stat();if(!s.isFile()||s.uid!==0||s.gid!==0||(s.mode&0o777)!==0o600||s.nlink!==1||s.size>200000)throw Error('RELAY_PRIVATE_FILE');return JSON.parse(await fd.readFile('utf8'));}finally{await fd.close();}
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const ROOT='/bridge/relay', LINK=path.join(ROOT,'current');
let relay,stopping=false;
async function main(){
 if(process.getuid()!==0||process.getgid()!==0)throw Error('RELAY_IDENTITY');
 const {target,binding}=await readPrivate('/bridge/target.json');
 if(target.transport!=='hosted-private-unix'||target.purpose!=='runtime'||target.database!==binding.database||target.username!==binding.database+'_r')throw Error('RELAY_TARGET');
 // The host installer verifies each grant against root-owned operation config
 // and provider fence. The sidecar checks the pinned binding and deadline on
 // every authorization poll and new startup packet. Only this sidecar writes
 // the stable socket parent; the app's mount is read-only.
 async function authorize(){
  const g=await readPrivate('/grant/activation-grant.json');const now=Date.now();
  return Object.entries(binding).every(([k,v])=>(k==='operationId'?g.sourceOperationId:g[k])===v)&&typeof g.operationId==='string'&&/^[A-Za-z0-9_-]{4,128}$/.test(g.operationId)&&typeof g.fence==='string'&&/^[1-9][0-9]{0,18}$/.test(g.fence)&&Number.isSafeInteger(g.issuedAtMs)&&Number.isSafeInteger(g.expiresAtMs)&&g.expiresAtMs-g.issuedAtMs===10000&&g.issuedAtMs<=now+2000&&now<g.expiresAtMs&&(g.phase==='pending'&&g.activationToken===null||g.phase==='committed'&&typeof g.activationToken==='string');
 }
 const st=await fs.lstat(ROOT);if(!st.isDirectory()||st.uid!==0||st.gid!==0||(st.mode&0o777)!==0o750)throw Error('RELAY_ROOT');
 // A container restart guarantees the prior sidecar process has exited.
 // Remove only its own stale db-* socket directories and stable symlink.
 for(const entry of await fs.readdir(ROOT,{withFileTypes:true})){
  const file=path.join(ROOT,entry.name);
  if(entry.name==='current'&&entry.isSymbolicLink()){await fs.unlink(file);continue;}
  if(!entry.isDirectory()||!/^db-[A-Za-z0-9]{6}$/.test(entry.name))throw Error('RELAY_ROOT_CONTENT');
  const children=await fs.readdir(file,{withFileTypes:true});
  if(children.some(e=>e.name!=='.s.PGSQL.5432'||!e.isSocket()))throw Error('RELAY_ROOT_CONTENT');
  await fs.rm(file,{recursive:true});
 }
 // Never use a permanent decision file: even if the authority is unavailable,
 // an old grant expires. Docker restarts this fixed sidecar, not the app data.
 while(!stopping){
  if(await authorize().catch(()=>false))break;
  await sleep(500);
 }
 if(stopping)return;
 relay=await openStandalonePostgresRelay({root:ROOT,target,leaseMs:10000,renewOnAuthorization:true,authorize});
 if(stopping)return;
 await fs.symlink(path.basename(relay.directory),LINK);
 console.log('HOSTED_DATABASE_RELAY_READY');
 while(!stopping&&relay.isOpen())await sleep(100);
}
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{stopping=true;});
try{await main();}catch{console.error('HOSTED_DATABASE_RELAY_UNAVAILABLE');process.exitCode=1;}
finally{
 if(relay){await fs.unlink(LINK).catch(()=>{});await relay.close().catch(()=>{process.exitCode=1;});}
}
