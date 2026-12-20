'use strict';
const {test}=require('node:test'),a=require('node:assert/strict'),path=require('node:path'),http=require('node:http'),fs=require('node:fs');
const scripts=__dirname;
const {resolveWorkerPlatformIdentity:resolve,verifyWorkerPlatformObservation:verify}=require(path.join(scripts,'zoebuild-worker-platform-identity.cjs'));
const {createAuthorityGateway,AUTHORITY_PATH}=require(path.join(scripts,'zoebuild-private-authority-gateway.cjs'));
const env={NODE_ENV:'production',DATABASE_URL:'postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public',ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:'7391234567890123456',UPSTASH_REDIS_REST_URL:'https://example.invalid',UPSTASH_REDIS_REST_TOKEN:'fixture'};
const rows=[{db:'zoeskoul',ro:'on',journal:true,checkpoint:true,authority:true,commerce_authority:true}];
const observed=[{role:'zoeskoul_app',schema:'public',port:5432,version:170006,primary:true,system_id:env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID}];
test('uses canonical production DB17 service contract and expected cluster identity',()=>{const id=resolve(env);a.deepEqual(id,{environment:'production',database:'zoeskoul',role:'zoeskoul_app',port:5432,systemId:env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID});a.equal(verify(id,rows,observed),rows[0]);});
test('development remains local and cannot select production database',()=>{const id=resolve({NODE_ENV:'development',DATABASE_URL:'postgresql://fixture:fixture@127.0.0.1:55432/learnoir_db'});a.deepEqual(id,{environment:'development',database:'learnoir_db'});a.equal(verify(id,[{...rows[0],db:'learnoir_db'}],null).db,'learnoir_db');a.throws(()=>resolve({...env,NODE_ENV:'development'}));});
test('denies noncanonical production host, DB, role, port, protocol and blank credentials',()=>{for(const u of [env.DATABASE_URL.replace('zoeskoul-postgres17','localhost'),env.DATABASE_URL.replace('/zoeskoul?','/learnoir_db?'),env.DATABASE_URL.replace('zoeskoul_app','postgres'),env.DATABASE_URL.replace(':5432',':55432'),env.DATABASE_URL.replace('postgresql:','http:'),env.DATABASE_URL.replace(':fixture@',':@')])a.throws(()=>resolve({...env,DATABASE_URL:u}));});
test('rejects connection-string override and ambiguous options',()=>{for(const q of ['host=other','user=postgres','dbname=other','options=-c%20role=postgres','schema=other','schema=public&schema=public','sslmode=allow'])a.throws(()=>resolve({...env,DATABASE_URL:env.DATABASE_URL.split('?')[0]+'?'+q}));for(const key of ['ADMIN_DATABASE_URL','WEB_DATABASE_URL','DIRECT_URL','MIGRATION_DATABASE_URL','PGOPTIONS','PGSERVICE','PGSERVICEFILE'])a.throws(()=>resolve({...env,[key]:'fixture'}));});
test('requires independent configured identity and rate-limit configuration',()=>{for(const update of [{ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:undefined},{ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:'0'},{UPSTASH_REDIS_REST_URL:'http://example.invalid'},{UPSTASH_REDIS_REST_TOKEN:undefined},{NODE_ENV:'test'}])a.throws(()=>resolve({...env,...update}));});
test('live observation must match exact primary, role, schema, port, version and system identity',()=>{const id=resolve(env);for(const update of [{role:'postgres'},{schema:'other'},{port:55432},{version:180000},{primary:false},{system_id:'1'}])a.throws(()=>verify(id,rows,[{...observed[0],...update}]));for(const update of [{db:'other'},{ro:'off'},{journal:false},{checkpoint:false},{authority:false},{commerce_authority:false}])a.throws(()=>verify(id,[{...rows[0],...update}],observed));a.throws(()=>verify(id,rows,[]));});
const listen=s=>new Promise((ok,no)=>{s.once('error',no);s.listen(0,'127.0.0.1',()=>ok(s.address().port));});
const close=s=>new Promise(ok=>{s.close(ok);s.closeAllConnections?.();});
const request=(port,host,p,method='POST',body='{}',extra={})=>new Promise((ok,no)=>{const req=http.request({hostname:'127.0.0.1',port,method,path:p,headers:{host,'content-length':Buffer.byteLength(body),...extra}},res=>{res.resume();res.on('end',()=>ok(res.statusCode));});req.on('error',no);req.end(body);});
test('private-only production gateway rejects all non-authority HTTP and upgrade traffic, even with an editor listening',async()=>{let editorCalls=0,authorityCalls=0;const editor=http.createServer((req,res)=>{editorCalls++;res.end('editor')});const ep=await listen(editor);const host='authority.internal:33004';const gateway=createAuthorityGateway({privateOnly:true,authorityHost:host,editorPort:ep,handleAuthority:async()=>{authorityCalls++;return new Response(null,{status:204});}});const port=await listen(gateway);try{for(const [h,p,m] of [['editor.internal','/','GET'],[host,'/','GET'],['editor.internal',AUTHORITY_PATH,'POST'],[host,AUTHORITY_PATH+'?x=1','POST'],[host,AUTHORITY_PATH,'GET']])a.equal(await request(port,h,p,m),403);a.equal(await request(port,host,AUTHORITY_PATH),204);a.equal(await request(port,'editor.internal','/','GET','',{connection:'Upgrade',upgrade:'websocket'}),403);a.equal(authorityCalls,1);a.equal(editorCalls,0);}finally{await close(gateway);await close(editor);}});
test('launcher checks production identity before any activation, keeps read-only check and operator registry gate',()=>{const s=fs.readFileSync(path.join(scripts,'zoebuild-generation-worker.cjs'),'utf8');a.ok(s.indexOf('verifyWorkerPlatformObservation(identity,rows,productionRows)')<s.indexOf('sup.startZoeGenerationSupervisor()'));a.ok(s.indexOf('if(checking){await db.$disconnect();')<s.indexOf('readProductionAiBillingRegistry();'));a.ok(s.indexOf('readProductionAiBillingRegistry();')<s.indexOf('sup.startZoeGenerationSupervisor()'));a.match(s,/if\(process.env.NODE_ENV==='development'\)\{\s*const nextRequire/);a.match(s,/SET TRANSACTION READ ONLY/);a.match(s,/privateOnly:production/);});

const {resolveAuthorityPlatformIdentity:authorityIdentity}=require(path.join(scripts,'zoebuild-worker-platform-identity.cjs'));
test('database authority uses the same exact production service identity as the worker',()=>{
 a.deepEqual(authorityIdentity(env),{database:'zoeskoul',port:5432,role:'zoeskoul_app'});
 for(const update of [{NODE_ENV:'development'},{NODE_ENV:'test'},{DATABASE_URL:env.DATABASE_URL.replace('zoeskoul_app','postgres')},{DATABASE_URL:env.DATABASE_URL.replace('zoeskoul-postgres17','localhost')},{DATABASE_URL:env.DATABASE_URL+'&host=other'},{ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:undefined},{UPSTASH_REDIS_REST_TOKEN:undefined},{PGOPTIONS:'fixture'}])a.equal(authorityIdentity({...env,...update}),null);
});
test('database authority retains the exact development database and denies ambiguous connection parameters',()=>{
 const local={NODE_ENV:'development',DATABASE_URL:'postgresql://fixture:fixture@127.0.0.1:55432/learnoir_db?schema=public'};
 for(const NODE_ENV of ['development','test'])a.deepEqual(authorityIdentity({...local,NODE_ENV}),{database:'learnoir_db',port:55432,role:null});
 for(const DATABASE_URL of [local.DATABASE_URL.replace('55432','5432'),local.DATABASE_URL.replace('127.0.0.1','example.invalid'),local.DATABASE_URL+'&host=other',local.DATABASE_URL+'&schema=public',local.DATABASE_URL+'&options=other'])a.equal(authorityIdentity({...local,DATABASE_URL}),null);
 a.equal(authorityIdentity({...local,NODE_ENV:'production'}),null);
});

test('dedicated grant projection role is denied by generation and ordinary authority identity',()=>{
 const {resolveHostedGrantPlatformIdentity:grantIdentity,HOSTED_RENEWAL_ROLE:role}=require(path.join(scripts,'zoebuild-worker-platform-identity.cjs'));
 const dedicated={...env,DATABASE_URL:env.DATABASE_URL.replace('zoeskoul_app',role),UPSTASH_REDIS_REST_URL:undefined,UPSTASH_REDIS_REST_TOKEN:undefined};
 const id=resolve(dedicated,{renewalOnly:true});
 a.equal(id.role,role);a.equal(verify(id,rows,[{...observed[0],role}]),rows[0]);
 a.throws(()=>resolve(dedicated));a.equal(authorityIdentity(dedicated),null);a.equal(grantIdentity(dedicated),null);
 a.deepEqual(grantIdentity({...dedicated,ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS:'1'}),{database:'zoeskoul',port:5432,role});
 a.throws(()=>resolve(env,{renewalOnly:true}));a.equal(grantIdentity({...env,ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS:'1'}),null);
 for(const update of [{NODE_ENV:'development'},{DATABASE_URL:dedicated.DATABASE_URL+'&options=fixture'},{PGOPTIONS:'fixture'},{ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:undefined}])a.throws(()=>resolve({...dedicated,...update},{renewalOnly:true}));
 a.throws(()=>verify(id,rows,observed));
});

test('dedicated renewal check reads exact role ACLs and does not enroll or dispatch a grant writer',async()=>{
 const {columns,hostedRenewalColumns,SQL,flags,verifyHostedRenewalObservation,verifyHostedRenewalPrivileges}=require(path.join(scripts,'zoebuild-hosted-renewal-privileges.cjs'));
 const row={role:'zoebuild_hosted_renewal',session_role:'zoebuild_hosted_renewal',...Object.fromEntries(flags.map(k=>[k,true]))};
 a.equal(verifyHostedRenewalObservation([row]),true);
 for(const key of flags)for(const bad of [false,null,undefined,'true'])a.throws(()=>verifyHostedRenewalObservation([{...row,[key]:bad}]));
 for(const bad of [[],[row,row],[{...row,role:'zoeskoul_app'}],[{...row,session_role:'zoeskoul_app'}]])a.throws(()=>verifyHostedRenewalObservation(bad));
 a.deepEqual(columns.User,['id','email','stripeCustomerId','billingCheckoutAttemptId','billingCheckoutReservedAt']);
 a.deepEqual(columns.CodeProjectRevision,['projectId','version']);
 a.ok(Object.isFrozen(columns.User));
 a.deepEqual(hostedRenewalColumns(false).BuildProject,['id','codeProjectId','status','stackId']);
 a.ok(!Object.hasOwn(hostedRenewalColumns(false),'BuildCustomDomain'));
 a.deepEqual(hostedRenewalColumns(false,true).BuildProject,["id","codeProjectId","status","stackId","seoSettings"]);a.deepEqual(hostedRenewalColumns(true,true).BuildProject,[...columns.BuildProject,"seoSettings"]);a.equal(hostedRenewalColumns(true),columns);a.throws(()=>hostedRenewalColumns(undefined));a.ok(!Object.hasOwn(columns,'BuildResourceSecret'));
 a.deepEqual(hostedRenewalColumns(true,false,true),{...columns,BuildProject:[...columns.BuildProject,"domainRedirects"]});
 a.deepEqual(hostedRenewalColumns(true,true,true).BuildProject,[...columns.BuildProject,"seoSettings","domainRedirects"]);
 a.throws(()=>hostedRenewalColumns(false,false,true));
 a.match(SQL,/has_any_column_privilege/);a.match(SQL,/pg_auth_members/);a.match(SQL,/p\.prosecdef/);a.match(SQL,/has_sequence_privilege/);
 const calls=[];const db={$transaction:async(fn,options)=>{a.equal(options.timeout,15000);return fn({$executeRawUnsafe:async(sql)=>calls.push(sql),$queryRawUnsafe:async(sql,param)=>{a.equal(sql,SQL);a.deepEqual(JSON.parse(param),columns);calls.push('read');return [row];}})}};
 a.equal(await verifyHostedRenewalPrivileges(db),true);a.deepEqual(calls,['SET TRANSACTION READ ONLY','read']);
 const disabled={$transaction:async fn=>fn({$executeRawUnsafe:async()=>{},$queryRawUnsafe:async(sql,param)=>{a.equal(sql,SQL);a.deepEqual(JSON.parse(param),hostedRenewalColumns(false));return [row];}})};
 a.equal(await verifyHostedRenewalPrivileges(disabled,{customDomainsEnabled:false}),true);
 const extended={$transaction:async fn=>fn({$executeRawUnsafe:async()=>{},$queryRawUnsafe:async(sql,param)=>{a.equal(sql,SQL);a.deepEqual(JSON.parse(param),hostedRenewalColumns(true,false,true));return [row];}})};
 a.equal(await verifyHostedRenewalPrivileges(extended,{domainRedirectsEnabled:true}),true);
 const denied={$transaction:async fn=>fn({$executeRawUnsafe:async()=>{},$queryRawUnsafe:async()=>[{...row,required_reads:false}]})};
 await a.rejects(verifyHostedRenewalPrivileges(denied,{domainRedirectsEnabled:true}),/HOSTED_RENEWAL_PRIVILEGES_DENIED/);
 const s=fs.readFileSync(path.join(scripts,'zoebuild-generation-worker.cjs'),'utf8');const branch=s.slice(s.indexOf('  if(renewalMode){'),s.indexOf('  // All service HTTP calls'));
 a.match(s,/if\(renewalMode&&!renewalChecking\)renewalService.assertRenewalServiceEnvironment/);a.match(branch,/verifyHostedRenewalPrivileges\(db,\{/);a.match(branch,/projectHostedProductionRouteGrants\(db/);a.match(branch,/projectHostedProductionRuntimeGrant\(db/);a.match(branch,/await db\.\$disconnect\(\)/);a.match(branch,/if\(!renewalChecking\)\{[\s\S]*readHostedRenewalOwner[\s\S]*startHostedRenewalService/);a.doesNotMatch(branch,/startZoeGenerationSupervisor|startHostedPublicationSupervisor|invokeHosted.*Grant/);
});
