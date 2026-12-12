import {createServer} from 'node:http';
import {describe,it} from 'vitest';
import assert from 'node:assert/strict';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough} from 'node:stream';
import {UnifiedLinuxPrivatePersistentLifecycle} from './unifiedLinuxPrivatePersistentLifecycle.js';
import {UnifiedLinuxPrivateBrowserService,createPrivatePersistentBrowserComposition} from './unifiedLinuxPrivateBrowserService.js';
import {UnifiedLinuxBrowserAdmission} from './unifiedLinuxBrowserAdmission.js';
import {dispatchPrivatePersistentBrowserApi,dispatchUnifiedBrowserApi,type PersistentBrowserProfile} from './unifiedLinuxBrowserApi.js';
import {resolvePrivateProfileSelection} from './unifiedLinuxPrivateProfileSelection.js';
import {environmentScopeKey,type PersistentEnvironmentRecord} from './unifiedLinuxAdmission.js';
import {linuxCapabilities,type LinuxPolicy} from './unifiedLinuxPolicy.js';
import {privatePersistentAdminAck} from './unifiedLinuxPrivatePersistentProfile.js';
const base={tenantId:'private-test',actorId:'u:'+'a'.repeat(64),workspaceId:'browser'};
const w='window-test-12345678',origin='http://localhost:3000';
const policy=(mode:PersistentBrowserProfile):LinuxPolicy=>({capabilities:Object.fromEntries(linuxCapabilities.map(k=>[k,k==='persistentStorage'||(mode==='administrator'&&['administrator','rootSafePersistence'].includes(k))])) as LinuxPolicy['capabilities'],limits:{maxTerminals:2,memoryMiB:512,cpuMillicores:500,pids:mode==='administrator'?256:64,diskMiB:512,idleMinutes:10,lifetimeMinutes:60}});
async function fixture(run:(f:ReturnType<typeof setup>)=>Promise<void>){
 const config={NODE_ENV:'development',RUNNER_EXECUTION_POOL:'zoeskoul-learning',ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_PROOF:'true',ZOESKOUL_LEARNING_PERSISTENT_PRIVATE_ADMIN_ACK:privatePersistentAdminAck,ZOESKOUL_LEARNING_PRIVATE_LIFECYCLE_ACK:'OPERATOR_ONLY_NO_PUBLIC_ADMISSION',ZOESKOUL_LEARNING_PRIVATE_BROWSER_PERSISTENT_ACK:'OPERATOR_ONLY_TERMINAL_NO_PUBLIC_ADMISSION'};
 const old=Object.fromEntries(Object.keys(config).map(k=>[k,process.env[k]]));Object.assign(process.env,config);
 const root=realpathSync(mkdtempSync(join(tmpdir(),'zoe-browser-test-')));
 try{await run(setup(root));}finally{rmSync(root,{recursive:true,force:true});for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
function setup(root:string){
 const resources=new Map<string,{id:string,state:'running'|'stopped'}>();let creates=0,allowAdmin=true,revoked=false,grantAllowed=true;
 const selected=(mode:PersistentBrowserProfile)=>resolvePrivateProfileSelection(base,mode,(_,m)=>{if(revoked||(m==='administrator'&&!allowAdmin))throw Error('DENIED');return policy(m);});
 const authority=(scope:typeof base,p:LinuxPolicy)=>{const m=p.capabilities.administrator?'administrator':'standard';if(environmentScopeKey(selected(m).scope)!==environmentScopeKey(scope))throw Error('DENIED');};
 const provider={inspect:async(r:PersistentEnvironmentRecord)=>{const x=resources.get(environmentScopeKey(r.scope));return !x?'absent' as const:r.resourceId===x.id?x.state:'unknown' as const;},
 create:async(r:PersistentEnvironmentRecord)=>{const id=(++creates).toString(16).padStart(64,'0');resources.set(environmentScopeKey(r.scope),{id,state:'stopped'});return id;},
 start:async(r:PersistentEnvironmentRecord)=>{resources.get(environmentScopeKey(r.scope))!.state='running';},stop:async(r:PersistentEnvironmentRecord)=>{resources.get(environmentScopeKey(r.scope))!.state='stopped';},
 terminal:async()=>({stream:new PassThrough(),resize:async()=>{},disconnect:()=>{},exited:async()=>true})};
 const lifecycle=()=>new UnifiedLinuxPrivatePersistentLifecycle(root,'browser-test',provider,authority,()=>{});
 const compose=()=>{const service=new UnifiedLinuxPrivateBrowserService(lifecycle(),authority,(_,g)=>{if(!grantAllowed||g!=='trusted-grant')throw Error('GRANT_DENIED');});const browser=new UnifiedLinuxBrowserAdmission(service,origin);
 const resolve=async(_:unknown,mode:PersistentBrowserProfile)=>{try{const {scope,policy:p}=selected(mode);return {context:{scope,policy:{platform:p,organization:p,course:p,entitlement:p,verifiedRuntime:p,requested:p}},grant:'trusted-grant'};}catch{return null;}};
 const req=(mode:PersistentBrowserProfile,action:string,fields:Record<string,unknown>={})=>dispatchPrivatePersistentBrowserApi(browser,{profile:mode,action,windowId:w,...fields},resolve);
 return {service,browser,req,resolve};};
 return {compose,lifecycle,selected,authority,provider,resources,creates:()=>creates,denyAdmin:()=>{allowAdmin=false;},denyGrant:()=>{grantAllowed=false;},revoke:()=>{revoked=true;}};
}
const data=(r:{body:unknown})=>r.body as Record<string,unknown>;
const owner=(r:{body:unknown})=>({environmentId:data(r).environmentId,windowGeneration:data(r).windowGeneration});
describe('private persistent browser composition',()=>{
 it('opens two distinct profiles and reuses both with no additional allocation',()=>fixture(async f=>{const c=f.compose();const a=await c.req('standard','open'),b=await c.req('administrator','open');assert.equal(a.status,200);assert.equal(b.status,200);assert.notEqual(data(a).environmentId,data(b).environmentId);assert.deepEqual(owner(await c.req('standard','open')),owner(a));assert.deepEqual(owner(await c.req('administrator','open')),owner(b));assert.equal(f.creates(),2);assert.equal(data(a).profile,'standard');assert.equal(data(b).protocol,'persistent-terminal-v1');}));
 it('blocks cross-profile environment IDs and unauthorized administrator selection',()=>fixture(async f=>{const c=f.compose(),a=await c.req('standard','open');await c.req('administrator','open');assert.notEqual((await c.req('administrator','terminal',owner(a))).status,200);f.denyAdmin();assert.equal((await c.req('administrator','open')).status,401);assert.equal(f.creates(),2);}));
 it('uses existing ticket and transport with exact scope and revocation',()=>fixture(async f=>{const c=f.compose(),a=await c.req('standard','open'),o=owner(a);const t=await c.req('standard','terminal',o);assert.equal(t.status,200);const terminalId=String(data(t).terminalId);assert.notEqual((await c.req('administrator','attach',{...o,terminalId})).status,200);const ticket=await c.req('standard','attach',{...o,terminalId});assert.equal(ticket.status,200);const token=String(data(ticket).attachToken);const auth=c.browser.consume(terminalId,token,origin);assert.ok(auth);assert.ok(auth.mayAttach());assert.equal(c.browser.consume(terminalId,token,origin),null);f.revoke();assert.equal(auth.stillAllowed(),false);}));
 it('rejects destructive and unverified workspace operations',()=>fixture(async f=>{const c=f.compose(),o=owner(await c.req('administrator','open'));for(const action of ['end','reset','workspace','run'])assert.equal((await c.req('administrator',action,o)).status,403);assert.equal(f.creates(),1);}));
 it('reopens same durable identity after new browser service with no terminals',()=>fixture(async f=>{const a=await f.compose().req('standard','open');const b=await f.compose().req('standard','open');assert.deepEqual(owner(a),owner(b));assert.equal(f.creates(),1);}));
 it('refuses unknown durable terminal slots after service reconstruction',()=>fixture(async f=>{const c=f.compose(),a=await c.req('standard','open');assert.equal((await c.req('standard','terminal',owner(a))).status,200);assert.notEqual((await f.compose().req('standard','open')).status,200);assert.equal(f.creates(),1);}));
 it('does not allocate with invalid grant or disabled private acknowledgement',()=>fixture(async f=>{const c=f.compose();f.denyGrant();assert.notEqual((await c.req('standard','open')).status,200);assert.equal(f.creates(),0);delete process.env.ZOESKOUL_LEARNING_PRIVATE_BROWSER_PERSISTENT_ACK;assert.notEqual((await c.req('administrator','open')).status,200);assert.equal(f.creates(),0);}));
 it('old disposable parser rejects persistent protocol and missing profile fails closed',()=>fixture(async f=>{const c=f.compose();assert.equal((await dispatchUnifiedBrowserApi(c.browser,{action:'open',windowId:w,profile:'standard'},()=>c.resolve('open','standard'))).status,400);assert.equal((await dispatchPrivatePersistentBrowserApi(c.browser,{action:'open',windowId:w},c.resolve)).status,400);assert.equal(f.creates(),0);}));
 it('serves the real existing HTTP adapter using profile-aware trusted composition',()=>fixture(async f=>{
   const composed=createPrivatePersistentBrowserComposition({lifecycle:f.lifecycle(),authority:f.authority,verifyOpen:(_,g)=>{assert.equal(g,'trusted-grant');},authorizeProfile:(_,mode)=>f.selected(mode).policy,
    authorizeRequest:async req=>req.headers.authorization==='Bearer fixture'?{base,grant:'trusted-grant'}:null});
   const server=createServer(composed.httpHandler);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
   try{const address=server.address();assert.ok(address&&typeof address==='object');const url=`http://127.0.0.1:${address.port}/sessions/unified`;
    const request=(body:unknown,authorized=true)=>fetch(url,{method:'POST',headers:{origin,'content-type':'application/json',...(authorized?{authorization:'Bearer fixture'}:{})},body:JSON.stringify(body)});
    assert.equal((await request({profile:'administrator',action:'open',windowId:w},false)).status,401);
    assert.equal((await request({action:'open',windowId:w})).status,400);
    const a=await request({profile:'standard',action:'open',windowId:w}),b=await request({profile:'administrator',action:'open',windowId:w});assert.equal(a.status,200);assert.equal(b.status,200);
    const aa=await a.json(),bb=await b.json();assert.notEqual(aa.environmentId,bb.environmentId);assert.equal(aa.protocol,'persistent-terminal-v1');assert.equal(bb.profile,'administrator');assert.equal(f.creates(),2);
   }finally{await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));}
 }));

});
