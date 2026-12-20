'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {assertRenewalServiceEnvironment,startHostedRenewalService,checkRenewalObservation,checkRetainedCoverage,checkRetainedDatabaseCoverage}=require('./zoebuild-hosted-renewal-service.cjs');
const env={NODE_ENV:'production',ZOEBUILD_HOSTED_RENEWAL_SERVICE:'1',ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:'123',ZOEBUILD_APP_DB_SYSTEM_ID:'456',ZOEBUILD_CUSTOM_DOMAINS_ENABLED:'0',DATABASE_URL:'fixture'};
test('renewal environment refuses shared app credentials and mismatched cluster identity',()=>{
 a.doesNotThrow(()=>assertRenewalServiceEnvironment(env));
 a.doesNotThrow(()=>assertRenewalServiceEnvironment({...env,ZOEBUILD_CUSTOM_DOMAINS_ENABLED:'1',ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:'1'}));
 a.throws(()=>assertRenewalServiceEnvironment({...env,ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:'1'}));
 a.throws(()=>assertRenewalServiceEnvironment({...env,ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED:'true'}));
 for(const key of ['OPENAI_API_KEY','LEARNOIR_STRIPE_SECRET_KEY','STRIPE_SECRET_KEY','UPSTASH_REDIS_REST_TOKEN','APP_DATABASE_URL','ZOEBUILD_APP_DB_ADMIN_URL','ZOEBUILD_GENERATION_WORKER_PROCESS','ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS','PGOPTIONS','NODE_OPTIONS'])a.throws(()=>assertRenewalServiceEnvironment({...env,[key]:'fixture'}));
 for(const delta of [{NODE_ENV:'development'},{ZOEBUILD_HOSTED_RENEWAL_SERVICE:'0'},{ZOEBUILD_APP_DB_SYSTEM_ID:'123'},{ZOEBUILD_APP_DB_SYSTEM_ID:undefined},{ZOEBUILD_CUSTOM_DOMAINS_ENABLED:undefined}])a.throws(()=>assertRenewalServiceEnvironment({...env,...delta}));
});
function cycle(now,n=1){return {lastSuccess:now-50,lastFailure:0,lastCycle:{selected:n,projected:n,acknowledged:n,minimumExpiryMs:n?now+1000:null}};}
test('standby health is distinct from active acknowledgement health',()=>{
 const now=Date.now(),base={schema:1,checkedAt:now,owner:'worker',supervisor:null};
 a.equal(checkRenewalObservation(base,now),'standby');
 const active={...base,owner:'independent',supervisor:{stopped:false,database:cycle(now),routes:cycle(now,0)}};
 a.equal(checkRenewalObservation(active,now),'active');
 for(const delta of [{owner:'unknown'},{checkedAt:now-5000},{checkedAt:now+1},{supervisor:null}])a.throws(()=>checkRenewalObservation({...active,...delta},now));
 for(const update of [{lastSuccess:now-8000},{lastFailure:now-40},{lastCycle:{...cycle(now).lastCycle,acknowledged:0}},{lastCycle:{...cycle(now).lastCycle,minimumExpiryMs:now}}])a.throws(()=>checkRenewalObservation({...active,supervisor:{...active.supervisor,database:{...active.supervisor.database,...update}}},now));
 // An entitlement-denied selection can legitimately project no grants. This
 // observation must never be used as a substitute for host inventory coverage.
 a.equal(checkRenewalObservation({...active,supervisor:{...active.supervisor,routes:{...cycle(now,0),lastCycle:{selected:1,projected:0,acknowledged:0,minimumExpiryMs:null}}}},now),'active');
});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(predicate){const deadline=Date.now()+2000;while(!predicate()){if(Date.now()>deadline)throw Error('FIXTURE_TIMEOUT');await wait(5);}}
for(const expectedOwner of ['worker','independent'])test(`${expectedOwner}: only runs while selected, drains on transfer, restarts on rollback`,async()=>{
 let owner=expectedOwner==='worker'?'independent':'worker',starts=0,stops=0,last,fail=false,warnings=0;
 const lifecycle=await startHostedRenewalService({expectedOwner,readOwner:async()=>{if(fail)throw Error('unavailable');return owner;},startSupervisor:()=>{starts++;return {observation:()=>({stopped:false}),stop:async()=>{stops++;}};},observe:v=>last=v,warning:()=>warnings++,intervalMs:5});
 try{
  a.equal(starts,0);a.equal(last.supervisor,null);
  owner=expectedOwner;await until(()=>starts===1);a.ok(last.supervisor);
  fail=true;await until(()=>warnings>0);a.equal(last.owner,'unknown');a.equal(stops,0); // controller fence remains authoritative
  fail=false;owner=expectedOwner==='worker'?'independent':'worker';await until(()=>stops===1&&last.owner===owner);a.equal(last.supervisor,null);
  owner=expectedOwner;await until(()=>starts===2);a.equal(stops,1);
 }finally{await lifecycle.stop();}
 a.equal(stops,2);a.equal(last.owner,'stopped');await wait(20);a.equal(starts,2);
});
test('missing or unrecognized owner protocol blocks startup; initial reporting failure drains started supervisor',async()=>{
 let starts=0,stops=0;const startSupervisor=()=>{starts++;return {observation:()=>({}),stop:async()=>stops++};};
 for(const readOwner of [async()=>{throw Error('old host');},async()=>null,async()=>({owner:'worker'})])await a.rejects(startHostedRenewalService({expectedOwner:'independent',readOwner,startSupervisor}));
 a.equal(starts,0);
 await a.rejects(startHostedRenewalService({expectedOwner:'independent',readOwner:async()=>'independent',startSupervisor,observe:()=>{throw Error('file failed');}}));
 a.equal(starts,1);a.equal(stops,1);
});
test('stop waits for in-flight ownership read and cannot start another supervisor',async()=>{
 let reads=0,release,started=0;const lifecycle=await startHostedRenewalService({expectedOwner:'independent',readOwner:()=>++reads===1?Promise.resolve('worker'):new Promise(r=>release=r),startSupervisor:()=>{started++;return {observation:()=>({}),stop:async()=>{}};},intervalMs:5});
 await until(()=>typeof release==='function');const closing=lifecycle.stop();release('independent');await closing;a.equal(started,0);
});

test('retained coverage requires exact acknowledged route identity, not merely healthy counts',()=>{
 const now=Date.now(),sha256='a'.repeat(64),expected={routes:1,sha256};
 const routes=cycle(now);routes.lastCycle={...routes.lastCycle,minimumExpiryMs:now+5000,routeCoverageSha256:sha256};
 const active={schema:1,checkedAt:now,owner:'independent',supervisor:{stopped:false,database:cycle(now,0),routes}};
 a.equal(checkRetainedCoverage(active,expected,now),true);
 for(const wrong of [{...expected,sha256:'b'.repeat(64)},{...expected,routes:2},{...expected,routes:0}])a.throws(()=>checkRetainedCoverage(active,wrong,now));
 for(const delta of [{selected:2},{projected:0,acknowledged:0,minimumExpiryMs:null},{minimumExpiryMs:now+2000},{routeCoverageSha256:undefined}])a.throws(()=>checkRetainedCoverage({...active,supervisor:{...active.supervisor,routes:{...routes,lastCycle:{...routes.lastCycle,...delta}}}},expected,now));
 a.throws(()=>checkRetainedCoverage({...active,owner:'worker',supervisor:null},expected,now));
 a.throws(()=>checkRetainedCoverage({...active,supervisor:{...active.supervisor,database:cycle(now)}},expected,now));
});

test('database coverage requires exact committed allocation digest and fresh complete cycles',()=>{
 const now=Date.now(),expected={routes:2,sha256:'a'.repeat(64),databases:1,databaseSha256:'b'.repeat(64)};
 const routes=cycle(now,2),database=cycle(now);routes.lastCycle={...routes.lastCycle,routeCoverageSha256:expected.sha256,minimumExpiryMs:now+5000};database.lastCycle={...database.lastCycle,databaseCoverageSha256:expected.databaseSha256,minimumExpiryMs:now+5000};
 const active={schema:1,checkedAt:now,owner:'independent',supervisor:{stopped:false,database,routes}};
 a.equal(checkRetainedDatabaseCoverage(active,expected,now),true);
 a.throws(()=>checkRetainedCoverage(active,expected,now));
 for(const delta of [{databases:0},{databases:3},{databases:2},{sha256:'c'.repeat(64)},{databaseSha256:'d'.repeat(64)}])a.throws(()=>checkRetainedDatabaseCoverage(active,{...expected,...delta},now));
 for(const delta of [{selected:2},{projected:0,acknowledged:0,minimumExpiryMs:null},{databaseCoverageSha256:null},{databaseCoverageSha256:undefined},{minimumExpiryMs:now+2000}])a.throws(()=>checkRetainedDatabaseCoverage({...active,supervisor:{...active.supervisor,database:{...database,lastCycle:{...database.lastCycle,...delta}}}},expected,now));
 a.throws(()=>checkRetainedDatabaseCoverage({...active,supervisor:{...active.supervisor,database:{...database,lastFailure:now}}},expected,now));
});
