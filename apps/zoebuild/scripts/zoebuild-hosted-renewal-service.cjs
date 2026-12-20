'use strict';
// One lifecycle wrapper around the existing grant supervisor. The hosting
// controller, not a local flag or heartbeat, decides which key may renew.
const fs=require('node:fs');
const STATUS='/tmp/zoebuild-hosted-renewal-status.json';
const OWNERS=new Set(['worker','independent']);
const allowed=new Set(['PATH','HOSTNAME','HOME','USER','LOGNAME','PWD','SHELL','TERM','LANG','LANGUAGE','LC_ALL','TZ','NODE_VERSION','YARN_VERSION','PNPM_HOME','COREPACK_HOME','NEXT_TELEMETRY_DISABLED','NODE_ENV','TSX_DISABLE_CACHE','DATABASE_URL','ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID','ZOEBUILD_APP_DB_SYSTEM_ID','ZOEBUILD_HOSTED_FENCED_PRODUCTION','ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY','ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN','ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN','ZOEBUILD_CUSTOM_DOMAINS_ENABLED','ZOEBUILD_HOSTED_SEO_ENABLED','ZOEBUILD_HOSTED_BRANDING_ENABLED','ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED','ZOEBUILD_HOSTED_RENEWAL_SERVICE']);
function need(v,code='HOSTED_RENEWAL_SERVICE_CONFIGURATION_DENIED'){if(!v)throw Object.assign(Error(code),{code});}
function assertRenewalServiceEnvironment(env){
 need(env.NODE_ENV==='production'&&env.ZOEBUILD_HOSTED_RENEWAL_SERVICE==='1');
 need(Object.keys(env).every(k=>allowed.has(k)));
 need(/^[1-9][0-9]{0,19}$/.test(env.ZOEBUILD_APP_DB_SYSTEM_ID||'')&&env.ZOEBUILD_APP_DB_SYSTEM_ID!==env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID);
 need(['0','1'].includes(env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED||''));
 for(const key of ['ZOEBUILD_HOSTED_SEO_ENABLED','ZOEBUILD_HOSTED_BRANDING_ENABLED','ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED'])need(env[key]===undefined||['0','1'].includes(env[key]));
 need(env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED!=='1'||env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==='1');
}
function writeRenewalObservation(observation){
 const tmp=STATUS+'.'+process.pid;
 fs.writeFileSync(tmp,JSON.stringify(observation),{mode:0o600,flag:'wx'});
 try{fs.renameSync(tmp,STATUS);}finally{fs.rmSync(tmp,{force:true});}
}
function checkRenewalObservation(v,now=Date.now()){
 // Liveness of a standby is not transfer authorization. Active health also
 // requires actual acknowledgements of every projected grant, but does not
 // claim that all retained host identities were included in the projection.
 need(v&&v.schema===1&&Number.isSafeInteger(v.checkedAt)&&v.checkedAt<=now&&now-v.checkedAt<5000,'HOSTED_RENEWAL_STATUS_STALE');
 need(OWNERS.has(v.owner),'HOSTED_RENEWAL_OWNER_UNKNOWN');
 if(v.owner==='worker'){need(v.supervisor===null,'HOSTED_RENEWAL_STANDBY_INVALID');return 'standby';}
 need(v.supervisor&&v.supervisor.stopped===false,'HOSTED_RENEWAL_SUPERVISOR_UNAVAILABLE');
 for(const kind of ['database','routes']){
  const h=v.supervisor[kind],c=h?.lastCycle;
  need(h&&Number.isSafeInteger(h.lastSuccess)&&h.lastSuccess>0&&h.lastSuccess<=now&&now-h.lastSuccess<8000&&Number.isSafeInteger(h.lastFailure)&&h.lastFailure<h.lastSuccess&&c,'HOSTED_RENEWAL_CYCLE_UNAVAILABLE');
  need([c.selected,c.projected,c.acknowledged].every(x=>Number.isSafeInteger(x)&&x>=0)&&c.selected>=c.projected&&c.projected===c.acknowledged,'HOSTED_RENEWAL_CYCLE_INVALID');
  need(c.acknowledged===0?c.minimumExpiryMs===null:Number.isSafeInteger(c.minimumExpiryMs)&&c.minimumExpiryMs>now,'HOSTED_RENEWAL_CYCLE_EXPIRED');
 }
 return 'active';
}
function checkRetainedCoverage(v,expected,now=Date.now()){
 // This is deliberately separate from ordinary service liveness: entitlement
 // changes can legitimately omit a selection, but cannot authorize maintenance
 // against a retained inventory that has not been acknowledged in full.
 need(expected&&Number.isSafeInteger(expected.routes)&&expected.routes>0&&expected.routes<=16&&/^[a-f0-9]{64}$/.test(expected.sha256),'HOSTED_RENEWAL_EXPECTED_COVERAGE_INVALID');
 need(checkRenewalObservation(v,now)==='active','HOSTED_RENEWAL_NOT_ACTIVE');
 const db=v.supervisor.database.lastCycle,route=v.supervisor.routes.lastCycle;
 need(db.selected===0&&db.projected===0&&db.acknowledged===0,'HOSTED_RENEWAL_DATABASE_SCOPE_UNSUPPORTED');
 need(route.selected===expected.routes&&route.projected===expected.routes&&route.acknowledged===expected.routes&&route.routeCoverageSha256===expected.sha256&&route.minimumExpiryMs>now+2000,'HOSTED_RENEWAL_RETAINED_COVERAGE_DENIED');
 return true;
}
// Explicit new proof protocol; the historical coverage command retains its
// zero-database guard. A caller must supply independently measured identities.
function checkRetainedDatabaseCoverage(v,expected,now=Date.now()){
 need(expected&&Number.isSafeInteger(expected.routes)&&expected.routes>0&&expected.routes<=16&&/^[a-f0-9]{64}$/.test(expected.sha256)&&Number.isSafeInteger(expected.databases)&&expected.databases>0&&expected.databases<=expected.routes&&/^[a-f0-9]{64}$/.test(expected.databaseSha256),'HOSTED_RENEWAL_EXPECTED_DATABASE_COVERAGE_INVALID');
 need(checkRenewalObservation(v,now)==='active','HOSTED_RENEWAL_NOT_ACTIVE');
 const db=v.supervisor.database.lastCycle,route=v.supervisor.routes.lastCycle;
 need(route.selected===expected.routes&&route.projected===expected.routes&&route.acknowledged===expected.routes&&route.routeCoverageSha256===expected.sha256&&route.minimumExpiryMs>now+2000,'HOSTED_RENEWAL_RETAINED_COVERAGE_DENIED');
 need(db.selected===expected.databases&&db.projected===expected.databases&&db.acknowledged===expected.databases&&db.databaseCoverageSha256===expected.databaseSha256&&db.minimumExpiryMs>now+2000,'HOSTED_RENEWAL_RETAINED_DATABASE_COVERAGE_DENIED');
 return true;
}
function checkRenewalHealth(expected){
 const fd=fs.openSync(STATUS,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{const s=fs.fstatSync(fd);need(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o777)===0o600&&s.nlink===1&&s.size<=4096,'HOSTED_RENEWAL_STATUS_FILE_INVALID');const value=JSON.parse(fs.readFileSync(fd,'utf8'));return expected?(expected.databases===undefined?checkRetainedCoverage(value,expected):checkRetainedDatabaseCoverage(value,expected)):checkRenewalObservation(value);}finally{fs.closeSync(fd);}
}
async function startHostedRenewalService({expectedOwner,readOwner,startSupervisor,observe=()=>{},intervalMs=1000,warning=()=>console.warn('HOSTED_RENEWAL_OWNER_UNAVAILABLE')}){
 need(OWNERS.has(expectedOwner)&&typeof readOwner==='function'&&typeof startSupervisor==='function'&&Number.isSafeInteger(intervalMs)&&intervalMs>0);
 let stopped=false,supervisor,flight,timer;
 const report=owner=>observe({schema:1,checkedAt:Date.now(),owner,supervisor:supervisor?.observation()??null});
 async function update(initial=false){
  let owner;
  try{owner=await readOwner();need(OWNERS.has(owner),'HOSTED_RENEWAL_OWNER_UNKNOWN');}
  catch(e){if(initial)throw e;if(!stopped){report('unknown');warning();}return;}
  if(stopped)return;
  if(owner===expectedOwner&&!supervisor)supervisor=startSupervisor();
  else if(owner!==expectedOwner&&supervisor){await supervisor.stop();supervisor=undefined;}
  if(!stopped)report(owner);
 }
 const tick=()=>{if(stopped)return;flight=update().catch(()=>{warning();}).finally(()=>{flight=undefined;if(!stopped)timer=setTimeout(tick,intervalMs);});};
 try{await update(true);}catch(e){await supervisor?.stop();throw e;}
 timer=setTimeout(tick,intervalMs);
 return {async stop(){if(stopped)return;stopped=true;clearTimeout(timer);await flight;await supervisor?.stop();supervisor=undefined;observe({schema:1,checkedAt:Date.now(),owner:'stopped',supervisor:null});}};
}
module.exports={assertRenewalServiceEnvironment,startHostedRenewalService,writeRenewalObservation,checkRenewalObservation,checkRetainedCoverage,checkRetainedDatabaseCoverage,checkRenewalHealth};
if(require.main===module){try{
 if(process.argv.length===3&&process.argv[2]==='health')console.log('HOSTED_RENEWAL_HEALTH='+checkRenewalHealth());
 else if(process.argv.length===5&&process.argv[2]==='coverage'&&/^[1-9][0-9]?$/.test(process.argv[3])){
  need(checkRenewalHealth({routes:Number(process.argv[3]),sha256:process.argv[4]}));console.log('HOSTED_RENEWAL_RETAINED_COVERAGE=PASS');
 }else if(process.argv.length===7&&process.argv[2]==='coverage-database'&&/^[1-9][0-9]?$/.test(process.argv[3])&&/^[1-9][0-9]?$/.test(process.argv[5])){
  need(checkRenewalHealth({routes:Number(process.argv[3]),sha256:process.argv[4],databases:Number(process.argv[5]),databaseSha256:process.argv[6]}));console.log('HOSTED_RENEWAL_RETAINED_DATABASE_COVERAGE=PASS');
 }else need(false);
}catch{process.exitCode=1;}}
