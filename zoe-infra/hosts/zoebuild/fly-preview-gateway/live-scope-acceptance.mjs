/** Explicit, disposable provider contract test. No Machines, IPs, volumes, DNS or production resources. */
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const fail=(code)=>{throw new Error(code)};
const argv=process.argv.slice(2);
function receiptId(name,r){
 if(![200,201,202].includes(r.status))fail('APP_CREATE_REJECTED_STATUS_'+r.status);
 const id=r.data?.id;
 if(typeof id!=='string'||!/^([a-zA-Z0-9_-]{1,128})$/.test(id)||id===name)fail('APP_CREATE_OPAQUE_ID_MISSING_STATUS_'+r.status);
 return id;
}
function confirmReceipt(id,app){if(app.id!==id)fail('APP_CREATE_RECEIPT_IDENTITY_MISMATCH');return app;}
function parseOrgArgs(args){
 const slug=/^[a-z0-9][a-z0-9-]{0,62}$/;
 if(args.length!==7||args[0]!=='--live'||args[1]!=='--org'||!slug.test(args[2])||args[3]!=='--canonical-org'||!slug.test(args[4])||args[5]!=='--org-id'||!/^[1-9][0-9]{0,15}$/.test(args[6])||!Number.isSafeInteger(Number(args[6])))fail('EXPLICIT_CLI_ALIAS_CANONICAL_ORG_AND_NUMERIC_ID_REQUIRED');
 return {cliOrg:args[2],canonicalOrg:args[4],orgId:Number(args[6])};
}
function identity(name,r,expected){
 const a=r.data;
 if(r.status!==200||!a||typeof a!=='object')fail('DISPOSABLE_APP_LOOKUP_STATUS_'+r.status);
 if(a.name!==name)fail('DISPOSABLE_APP_NAME_MISMATCH');
 if(typeof a.id!=='string'||!/^([a-zA-Z0-9_-]{1,128})$/.test(a.id)||a.id===name)fail('DISPOSABLE_APP_OPAQUE_ID_INVALID');
 if(!Number.isSafeInteger(a.internal_numeric_id)||a.internal_numeric_id<1)fail('DISPOSABLE_APP_NUMERIC_ID_INVALID');
 if(a.organization?.internal_numeric_id!==expected.orgId)fail('DISPOSABLE_APP_ORGANIZATION_ID_MISMATCH');
 if(a.organization?.slug!==expected.canonicalOrg)fail('DISPOSABLE_APP_CANONICAL_ORGANIZATION_SLUG_MISMATCH');
 if(a.machine_count!==0||a.volume_count!==0)fail('DISPOSABLE_APP_NOT_CONFIRMED_EMPTY');
 return {name,id:a.id,numericId:a.internal_numeric_id,orgId:a.organization.internal_numeric_id};
}
function assertEmptyInventory(machines,volumes,ips){
 for(const [label,r,list] of [['MACHINES',machines,machines.data],['VOLUMES',volumes,volumes.data],['IPS',ips,ips.data?.ips]]){
  if(r.status!==200||!Array.isArray(list)||list.length!==0)fail('DISPOSABLE_APP_'+label+'_INVENTORY_NOT_EMPTY_OR_UNVERIFIED');
 }
}
if(argv.length===1&&argv[0]==='--self-test'){
 const name='zb-test',id='z4k69dxd8r31p5mx';
 assert.equal(receiptId(name,{status:201,data:{id,created_at:1708631799000}}),id);
 assert.throws(()=>receiptId(name,{status:201,data:{id:name}}));
 assert.throws(()=>receiptId(name,{status:201,data:{}}));
 assert.throws(()=>receiptId(name,{status:409,data:{id}}));
 assert.equal(confirmReceipt(id,{id}).id,id);
 assert.throws(()=>confirmReceipt(id,{id:'replaced'}));
 const expected=parseOrgArgs(['--live','--org','personal','--canonical-org','zoeskoul','--org-id','2086235']);
 const liveName='zb-scope-test-9be2dd024eeaa08833ab-a';
 const actual={status:200,data:{name:liveName,id:'g3zmqxxn23eoqdlp',internal_numeric_id:38812942,machine_count:0,volume_count:0,organization:{slug:'zoeskoul',internal_numeric_id:2086235}}};
 assert.equal(identity(liveName,actual,expected).orgId,2086235);
 assert.throws(()=>identity(liveName,actual,{...expected,canonicalOrg:'personal'}),/CANONICAL_ORGANIZATION_SLUG_MISMATCH/);
 assert.throws(()=>identity(liveName,actual,{...expected,orgId:2086236}),/ORGANIZATION_ID_MISMATCH/);
 assert.throws(()=>identity(liveName,{...actual,data:{...actual.data,machine_count:undefined}},expected),/NOT_CONFIRMED_EMPTY/);
 assert.throws(()=>parseOrgArgs(['--live','--org','personal']));
 const empty={status:200,data:[]},emptyIps={status:200,data:{ips:[]}};
 assertEmptyInventory(empty,empty,emptyIps);
 assert.throws(()=>assertEmptyInventory({status:200,data:[{}]},empty,emptyIps),/MACHINES_INVENTORY/);
 assert.throws(()=>assertEmptyInventory(empty,empty,{status:200,data:{ips:[{}]}}),/IPS_INVENTORY/);
 assert.throws(()=>assertEmptyInventory(empty,{status:403,data:null},emptyIps),/VOLUMES_INVENTORY/);
 console.log('FLY_LIVE_RECEIPT_CONTRACT_SELF_TEST=PASS');
 console.log('FLY_CLI_ALIAS_CANONICAL_ORGANIZATION_CONTRACT=PASS');
 console.log('FLY_DIRECT_EMPTY_INVENTORY_CONTRACT=PASS');process.exit(0);
}
const expected=parseOrgArgs(argv);
const {cliOrg,canonicalOrg,orgId}=expected;
const cleanEnv={...process.env};for(const key of ['FLY_ACCESS_TOKEN','FLY_API_TOKEN','FLY_TOKEN','FLY_APP','FLY_ORG'])delete cleanEnv[key];
function command(name,args,{env=cleanEnv,input}={}){const p=spawnSync(name,args,{env,input,encoding:'utf8',timeout:45000,maxBuffer:1024*1024,stdio:['pipe','pipe','pipe']});if(p.error||p.status!==0)fail('CLI_COMMAND_FAILED:'+args.join(' '));return p.stdout.trim();}
assert.equal(command('git',['branch','--show-current']),'release/zoebuild-v1-candidate-20261212');
const mainBefore=command('git',['rev-parse','main']);
command('fly',['tokens','attenuate','--help']);
const token=command('fly',['tokens','create','org','-o',cliOrg,'--expiry','30m']);
const isToken=t=>typeof t==='string'&&/^FlyV1 [!-~]+$/.test(t)&&t.length<16384;
if(!isToken(token))fail('ORG_TOKEN_FORMAT_UNRECOGNIZED');
const api='https://api.machines.dev/v1';
async function request(path,{method='GET',key=token,body,idempotency}={}){
 if(!/^\/apps(?:\/[a-z0-9-]+(?:\/(?:machines|volumes|ip_assignments))?)?$/.test(path)||(/\/(?:machines|volumes|ip_assignments)$/.test(path)&&method!=='GET'))fail('INVALID_API_PATH');
 const r=await fetch(api+path,{method,headers:{Authorization:key,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{}),...(idempotency?{'Idempotency-Key':idempotency}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
 let data=null;if(r.ok&&method!=='DELETE'){
  if(!r.body)fail('EMPTY_PROVIDER_RESPONSE');const reader=r.body.getReader(),chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536)fail('PROVIDER_RESPONSE_TOO_LARGE');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
  data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 }else await r.body?.cancel().catch(()=>{});
 return {status:r.status,data};
}
const names=['a','b'].map(x=>'zb-scope-test-'+randomBytes(10).toString('hex')+'-'+x);
const apps=[];
async function inspect(name,key=token){return request('/apps/'+name,{key});}
function verifiedIdentity(name,r){return identity(name,r,expected);}
async function verifyEmpty(name){const p='/apps/'+name;const [m,v,i]=await Promise.all([request(p+'/machines'),request(p+'/volumes'),request(p+'/ip_assignments')]);assertEmptyInventory(m,v,i);}
function same(a,b){return a.name===b.name&&a.id===b.id&&a.numericId===b.numericId&&a.orgId===b.orgId;}
function scoped(app){const caveats=JSON.stringify([{type:'Apps',body:{apps:{[String(app.numericId)]:'rd'}}}]);const out=command('fly',['tokens','attenuate'],{env:{...cleanEnv,FLY_API_TOKEN:token},input:caveats});if(!isToken(out)||out===token)fail('APP_SCOPED_TOKEN_FORMAT_UNRECOGNIZED');return out;}
async function destroy(app,key){const current=await inspect(app.name);if(current.status===404)return; if(!same(app,verifiedIdentity(app.name,current)))fail('CLEANUP_IDENTITY_CHANGED');if(!same(app,verifiedIdentity(app.name,await inspect(app.name,key))))fail('SCOPED_IDENTITY_CHANGED');await verifyEmpty(app.name);
 const r=await request('/apps/'+app.name,{method:'DELETE',key});if(![202,204].includes(r.status))fail('SCOPED_DELETE_REJECTED_STATUS_'+r.status);
 for(let i=0;i<30;i++){const check=await inspect(app.name);if(check.status===404)return;if(check.status!==200||!same(app,verifiedIdentity(app.name,check)))fail('CLEANUP_RECONCILIATION_UNCERTAIN');await delay(1000);}fail('CLEANUP_NOT_YET_CONFIRMED');}
try{
 // Prior interrupted acceptance must be reconciled manually before creating more apps.
 for(const prior of ['zb-scope-test-3dbc19225a6a15295149-a','zb-scope-test-c3d932884068ad0f7071-b','zb-scope-test-9be2dd024eeaa08833ab-a','zb-scope-test-3e02a201a1de59877b3a-b']){
  if((await inspect(prior)).status!==404)fail('PRIOR_TEST_APP_NOT_CONFIRMED_ABSENT');
 }
 console.log('FLY_CLI_ORGANIZATION='+cliOrg);console.log('FLY_EXPECTED_CANONICAL_ORGANIZATION='+canonicalOrg);console.log('FLY_EXPECTED_ORGANIZATION_ID='+orgId);
 console.log('DISPOSABLE_APP_NAMES='+names.join(','));
 for(const name of names){if((await inspect(name)).status!==404)fail('DISPOSABLE_NAME_NOT_CONFIRMED_UNUSED');
  const made=await request('/apps',{method:'POST',body:{name,org_slug:canonicalOrg,network:name},idempotency:randomUUID()});
  const id=receiptId(name,made);
  const app=confirmReceipt(id,verifiedIdentity(name,await inspect(name)));await verifyEmpty(name);apps.push(app);
  console.log('FLY_CREATE_RECEIPT_IDENTITY=PASS '+name);
 }
 if(apps[0].orgId!==apps[1].orgId||apps[0].id===apps[1].id||apps[0].numericId===apps[1].numericId)fail('APP_IDENTITY_COLLISION');
 console.log('FLY_CANONICAL_ORGANIZATION_IDENTITY=PASS');console.log('FLY_DIRECT_EMPTY_INVENTORIES=PASS');console.log('FLY_ORGANIZATION_ID='+apps[0].orgId);console.log('FLY_REMOTE_IMMUTABLE_IDENTITIES=PASS');
 const a=scoped(apps[0]),b=scoped(apps[1]);
 if(!same(apps[0],verifiedIdentity(apps[0].name,await inspect(apps[0].name,a))))fail('APP_A_SCOPE_READ_DENIED');
 if(!same(apps[1],verifiedIdentity(apps[1].name,await inspect(apps[1].name,b))))fail('APP_B_SCOPE_READ_DENIED');
 // Both targets are explicitly disposable, freshly created by this test. Never target an existing project.
 await verifyEmpty(apps[1].name);
 const cross=await request('/apps/'+apps[1].name,{method:'DELETE',key:a});
 if(![401,403,404].includes(cross.status))fail('CROSS_APP_DELETE_NOT_DENIED_STATUS_'+cross.status);
 if(!same(apps[1],verifiedIdentity(apps[1].name,await inspect(apps[1].name))))fail('CROSS_APP_CHANGED');
 console.log('FLY_CROSS_APP_DELETE_DENIAL=PASS');
 await destroy(apps[0],a);console.log('FLY_SCOPED_APP_A_RETIREMENT=PASS');
 await destroy(apps[1],b);console.log('FLY_SCOPED_APP_B_RETIREMENT=PASS');
 assert.equal(command('git',['rev-parse','main']),mainBefore);console.log('MAIN_BRANCH_UNCHANGED=PASS');
 console.log('FLY_LIVE_SCOPED_RETIREMENT_CONTRACT=PASS');
}catch(e){
 // Never fall back to deleting by name with the broad organization token.
 console.error('FLY_LIVE_SCOPED_RETIREMENT_CONTRACT=FAIL '+(typeof e?.message==='string'&&/^[A-Z0-9_: +-]+$/.test(e.message)?e.message:'UNCLASSIFIED_PROVIDER_OR_CLI_FAILURE'));
 console.error('INSPECT_ONLY_THESE_DISPOSABLE_NAMES='+names.join(','));
 console.error('No automatic broad-token cleanup was attempted. Verify app IDs and empty resources in Fly dashboard; remove only these test apps if present.');
 process.exitCode=1;
}
