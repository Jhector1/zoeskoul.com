'use strict';
// Canonical standalone generation service and read-only import acceptance.
const { createRequire, registerHooks } = require('node:module');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { existsSync } = require('node:fs');
const app=process.cwd();
const appRequire=createRequire(resolve(app,'package.json'));
const dbRequire=createRequire(resolve(app,'../../packages/db/package.json'));
let phase='runtime';
const mode=process.argv[2];
const releaseChecking=mode==='--release-check';
const checking=mode==='--check'||releaseChecking;
const storageMode=mode==='--storage-dry-run'||mode==='--storage-reconcile';
const authorityMode=mode==='--authority';
const renewalChecking=mode==='--hosted-grants-check';
const renewalMode=mode==='--hosted-grants'||renewalChecking;
function mark(s){console.log(s+'=PASS');}
function ensure(v){if(!v)throw new Error('WORKER_RUNTIME_ASSERTION_FAILED');}
async function observePlatformDatabase(db,production){
  return db.$transaction(async tx=>{
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        const rows=await tx.$queryRaw`SELECT current_database() AS db, current_setting('transaction_read_only') AS ro, to_regclass('public."BuildRun"') IS NOT NULL AS journal, to_regclass('public."ZoeBuildAgentCheckpoint"') IS NOT NULL AS checkpoint, (to_regclass('public."ZoeBuildGenerationSessionAuthority"') IS NOT NULL AND to_regclass('public."ZoeBuildGenerationAccountAuthority"') IS NOT NULL) AS authority, to_regclass('public."ZoeBuildCandidateCommerceGrant"') IS NOT NULL AS commerce_authority`;
        const productionRows=production?await tx.$queryRaw`SELECT current_user::text AS role, current_schema()::text AS schema, inet_server_port()::integer AS port, current_setting('server_version_num')::integer AS version, NOT pg_is_in_recovery() AS primary, (SELECT system_identifier::text FROM pg_control_system()) AS system_id`:null;
        return {rows,productionRows};
      },{timeout:15000});
}
async function main(){
  ensure((checking||authorityMode||renewalMode||storageMode||mode==='--run')&&process.argv.length===3);
  ensure(!process.env.NEXT_RUNTIME&&!process.env.NEXT_PHASE&&!process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS);
  ensure(appRequire('./package.json').name==='@zoeskoul/zoebuild');
  ensure(typeof registerHooks==='function');
  mark('WORKER_NODE_MODULE_HOOKS');
  phase='env';
  // Development uses the existing shared-env wrapper. Production reads only
  // the explicitly injected service environment, never local dotenv files.
  if(process.env.NODE_ENV==='development'){
    const nextRequire=createRequire(appRequire.resolve('next/package.json'));
    nextRequire('@next/env').loadEnvConfig(app,true,{info(){},error(){}});
  }
  const renewalService=renewalMode?appRequire(resolve(app,'scripts/zoebuild-hosted-renewal-service.cjs')):null;
  if(renewalMode&&!renewalChecking)renewalService.assertRenewalServiceEnvironment(process.env);
  const {resolveWorkerPlatformIdentity,verifyWorkerPlatformObservation}=appRequire(resolve(app,'scripts/zoebuild-worker-platform-identity.cjs'));
  const identity=resolveWorkerPlatformIdentity(process.env,{renewalOnly:renewalMode});
  const production=identity.environment==='production';
  if(releaseChecking)ensure(production);
  // Preserve the already validated service environment before this process
  // adds its own read-only PGOPTIONS. Checkout identity rejects external overrides.
  const releaseEnv=releaseChecking?Object.freeze({...process.env}):null;
  if(checking||mode==='--storage-dry-run')process.env.PGOPTIONS='-c default_transaction_read_only=on';
  mark(production?'WORKER_PRODUCTION_DATABASE_CONFIGURATION':'WORKER_LOCAL_PLATFORM_DATABASE_IDENTITY');
  phase='server-marker';
  // Next's server-only marker has an empty implementation for server modules.
  // Resolve only this marker; no other modules or auth logic are replaced.
  const marker=appRequire.resolve('next/dist/compiled/server-only/empty.js');
  ensure(existsSync(marker));
  registerHooks({resolve(specifier,context,nextResolve){
    return specifier==='server-only'?{url:pathToFileURL(marker).href,shortCircuit:true}:nextResolve(specifier,context);
  }});
  phase='typescript-runtime';
  // Use the already installed workspace tsx runtime, not a network install.
  const tsconfig=resolve(app,'tsconfig.json');
  dbRequire('tsx/cjs/api').register({tsconfig});
  const esm=await import(pathToFileURL(dbRequire.resolve('tsx/esm/api')).href);
  esm.register({tsconfig});
  mark('WORKER_TYPESCRIPT_RUNTIME');
  // Standalone renewal-only entrypoint. The host's exclusive credential fence
  // decides when this process can renew; until then it stays in standby.
  // A projection-only rehearsal remains separate and never opens SSH.
  if(renewalMode){
    phase='hosted-grants';ensure(production);
    const service=renewalService;
    globalThis.fetch=async()=>{throw new Error('HOSTED_RENEWAL_HTTP_FORBIDDEN');};
    const load=p=>appRequire(resolve(app,p));
    ensure(load('src/lib/build/hostedProductionPolicy.ts').productionHostedConfig(process.env));
    const {getPrismaClient}=appRequire('@zoeskoul/db');
    const db=getPrismaClient();
    try{
      const {rows,productionRows}=await observePlatformDatabase(db,production);
      verifyWorkerPlatformObservation(identity,rows,productionRows);
      const {verifyHostedRenewalPrivileges}=appRequire(resolve(app,'scripts/zoebuild-hosted-renewal-privileges.cjs'));
      ensure(["0","1"].includes(process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED));
      await verifyHostedRenewalPrivileges(db,{customDomainsEnabled:process.env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==="1",seoEnabled:process.env.ZOEBUILD_HOSTED_SEO_ENABLED==="1",domainRedirectsEnabled:process.env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1"});
      process.env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS='1';
      // Read-only rehearsal: use the very same production grant projections,
      // including current billing and custom domain entitlements. No SSH,
      // leases, provider writes, supervisors or application DB connections.
      const {readHostedRuntimeGrantScopes,projectHostedProductionRuntimeGrant}=load('src/lib/build/hostedProductionRuntimeGrant.ts');
      const {projectHostedProductionRouteGrants}=load('src/lib/build/hostedProductionRouteGrant.ts');
      const scopes=await readHostedRuntimeGrantScopes(db);
      let routeSelected=null;
      const [runtime,routes]=await Promise.all([Promise.all(scopes.map(scope=>projectHostedProductionRuntimeGrant(db,scope))),projectHostedProductionRouteGrants(db,process.env,count=>{routeSelected=count;})]);
      ensure(Number.isSafeInteger(routeSelected)&&routeSelected>=routes.length);
      const {hostedRouteCoverage,hostedDatabaseCoverage}=load('src/lib/build/hostedRenewalCoverage.ts');
      const projectedRuntime=runtime.filter(Boolean);
      // Preserve the historical zero-database receipt. A pending or omitted
      // database selection cannot produce the committed maintenance digest.
      const databaseProof=scopes.length?{databaseCoverageSha256:projectedRuntime.length===scopes.length?hostedDatabaseCoverage(projectedRuntime):null}:{};
      console.log('HOSTED_RENEWAL_READ_ONLY_PROJECTION='+JSON.stringify({runtimeScopes:scopes.length,runtimeProjected:projectedRuntime.length,routeSelected,routeProjected:routes.length,routeCoverageSha256:hostedRouteCoverage(routes),...databaseProof}));
      mark('HOSTED_RENEWAL_RESTRICTED_ROLE');
      mark('HOSTED_RENEWAL_PROJECTION_CHECK');
      if(!renewalChecking){
        const {readHostedRenewalOwner}=load('src/lib/build/privatePublishControl.ts');
        const {startHostedRuntimeGrantSupervisor}=load('src/lib/build/hostedRuntimeGrantSupervisor.ts');
        const lifecycle=await service.startHostedRenewalService({expectedOwner:'independent',readOwner:readHostedRenewalOwner,startSupervisor:()=>startHostedRuntimeGrantSupervisor(db),observe:service.writeRenewalObservation});
        // The service owns no general generation, publication, application DB
        // or provider credentials. Stop the renewal loops before disconnect.
        let closing=false;
        const shutdown=async()=>{if(closing)return;closing=true;try{await lifecycle.stop();await db.$disconnect();process.exit(0);}catch{process.exit(1);}};
        process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
        mark('HOSTED_RENEWAL_SERVICE_STARTED');return;
      }
    }catch(error){await db.$disconnect();throw error;}
    await db.$disconnect();return;
  }

  if(storageMode){
    phase='storage';
    const db=appRequire('@zoeskoul/db').getPrismaClient();
    try{
      const {rows,productionRows}=await observePlatformDatabase(db,production);
      verifyWorkerPlatformObservation(identity,rows,productionRows);
      const {advanceStorageMeasurements}=appRequire(resolve(app,'src/lib/build/managedBinaryResource.ts'));
      const totals=Object.create(null),dryRun=mode==='--storage-dry-run';
      let cursor='';
      do{
        cursor=await advanceStorageMeasurements(db,cursor,{dryRun,report:key=>{totals[key]=(totals[key]??0)+1;}});
      }while(cursor);
      console.log('STORAGE_RECONCILIATION='+JSON.stringify({dryRun,totals}));
    }finally{await db.$disconnect();}
    return;
  }
  // All service HTTP calls are forbidden in this import-only process.
  if(checking)globalThis.fetch=async()=>{throw new Error('WORKER_IMPORT_HTTP_FORBIDDEN');};
  {
    phase='services';
    const load=(p)=>appRequire(resolve(app,p));
    const authority=load('src/lib/build/privateRunnerAuthority.ts');
    ensure(typeof authority.handlePrivateRunnerAuthority==='function');mark('WORKER_PRIVATE_AUTHORITY_IMPORT');
    const intent=load('src/lib/build/zoeAssistantIntentService.ts');
    ensure(typeof intent.executeZoeIntent==='function');mark('WORKER_INTENT_IMPORT');
    const edit=load('src/lib/build/zoeAssistantEditService.ts');
    ensure(typeof edit.executeZoeEdit==='function');mark('WORKER_EDIT_IMPORT');
    const sup=load('src/lib/build/zoeGenerationSupervisor.ts');
    ensure(typeof sup.startZoeGenerationSupervisor==='function'&&typeof sup.recoverDurableGeneration==='function');mark('WORKER_SUPERVISOR_IMPORT');
    const deletion=load('src/lib/build/projectDeletionCommand.ts');
    ensure(typeof deletion.startProjectDeletionSupervisor==='function');mark('WORKER_PROJECT_DELETION_IMPORT');
    const media=load('src/lib/build/zoeVideoAuthorizedAdvance.ts');
    ensure(typeof media.advanceDueCreditMeteredZoeVideos==='function');mark('WORKER_VIDEO_IMPORT');
    const mediaIntent=load('src/lib/build/zoeDurableMediaIntent.ts');
    ensure(typeof mediaIntent.dispatchDurableMediaIntent==='function'&&typeof mediaIntent.recoverDurableMediaIntent==='function');mark('WORKER_MEDIA_INTENT_IMPORT');
    const retained=load('src/lib/build/zoeRetainedGenerationAuthority.ts');
    ensure(typeof retained.reauthorizeRetainedGeneration==='function');mark('WORKER_RETAINED_AUTHORITY_IMPORT');
    const interrupted=load('src/lib/build/zoeInterruptedProviderRecovery.ts');
    ensure(typeof interrupted.recoverInterruptedProviderStep==='function');mark('WORKER_INTERRUPTED_PROVIDER_RECOVERY_IMPORT');
    const retry=load('src/lib/build/zoeVerificationRetry.ts');
    ensure(typeof retry.retrySavedVerification==='function');mark('WORKER_VERIFICATION_RETRY_IMPORT');
    const resume=load('src/lib/build/zoeRetainedResumeCommand.ts');
    ensure(typeof resume.resumeSavedGenerationCommand==='function');mark('WORKER_RETAINED_RESUME_COMMAND_IMPORT');
    const grant=load('src/lib/build/zoeDurableGenerationGrant.ts');
    ensure(typeof grant.openGenerationGrant==='function');mark('WORKER_GRANT_IMPORT');
    if(releaseChecking){
      phase='production-commercial-configuration';
      const {checkCommercialConfiguration}=appRequire(resolve(app,'scripts/zoebuild-commercial-preflight.cjs'));
      checkCommercialConfiguration({load,env:releaseEnv,occurredAt:new Date(),mark});
    }
    // Production uses the same bounded local codec as the accepted video
    // placement path. Check executable/encoder availability without media IO.
    if(production){
      phase='video-codec';
      const codec=load('src/lib/build/zoeLocalVideoCodec.ts');
      ensure(typeof codec.checkLocalVideoCodec==='function');
      await codec.checkLocalVideoCodec();
      mark('WORKER_VIDEO_CODEC');
      phase='postgres-copy-tools';
      const {execFileSync}=require('node:child_process');
      for(const name of ['pg_dump','pg_restore']){
        const version=execFileSync('/usr/lib/postgresql/18/bin/'+name,['--version'],{encoding:'utf8',env:{LC_ALL:'C'},timeout:5000,maxBuffer:4096});
        ensure(new RegExp('^'+name+' \\(PostgreSQL\\) 18(?:\\.|\\s|$)').test(version));
      }
      mark('WORKER_POSTGRES_COPY_TOOLS');
    }
    phase='database';
    const {getPrismaClient}=appRequire('@zoeskoul/db');
    const db=getPrismaClient();
    try{
      const {rows,productionRows}=await observePlatformDatabase(db,production);
      verifyWorkerPlatformObservation(identity,rows,productionRows);
      if(production)mark('WORKER_PRODUCTION_PLATFORM_DATABASE_IDENTITY');
      mark('WORKER_DATABASE_READ_ONLY');
      if(rows[0].authority)mark('WORKER_DURABLE_AUTHORITY_SCHEMA');
      else {console.log('WORKER_DURABLE_AUTHORITY_SCHEMA=PENDING');if(!checking)throw Error('GENERATION_AUTHORITY_MIGRATION_REQUIRED');}
      if(rows[0].commerce_authority)mark('WORKER_CANDIDATE_COMMERCE_AUTHORITY_SCHEMA');else{console.log('WORKER_CANDIDATE_COMMERCE_AUTHORITY_SCHEMA=PENDING');if(!checking)throw Error('CANDIDATE_COMMERCE_AUTHORITY_MIGRATION_REQUIRED');}
    }catch(error){await db.$disconnect();throw error;}
    // Exercise the same application-cluster admission used by the runtime.
    // This is a SELECT-only proof, not provisioning, DDL or a provider call.
    if(production){
      phase='application-database-admission';
      try{
        const transport=load('src/lib/build/standaloneExistingDataCopyTransport.ts').configuredCopyTransport(process.env);
        ensure(transport.host==='10.203.0.2'&&transport.port===55434);
        const {configuredStandaloneDatabaseAdmin,verifyStandaloneDatabaseAdmission}=appRequire('@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator');
        const admin=configuredStandaloneDatabaseAdmin(process.env);
        // verifyStandaloneDatabaseAdmission checks the platform migration and
        // cluster fence, then authenticates the independent cluster over TLS
        // and checks its PUBLIC CONNECT policy. No new DB authority is created.
        await db.$transaction(async tx=>{
          await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
          await verifyStandaloneDatabaseAdmission(tx,admin);
        },{timeout:30000});
        mark('WORKER_APPLICATION_DATABASE_ADMISSION');
      }catch(error){await db.$disconnect();throw error;}
    }
    mark('WORKER_RUNTIME_IMPORT_GATE');
    if(checking){await db.$disconnect();console.log('GENERATION_DISPATCHED=NO');return;}
    const serviceConfig=production?appRequire(resolve(app,'scripts/zoebuild-production-services.cjs')):null;
    let tlsOptions;
    if(production){
      phase='production-service-configuration';
      try{
        serviceConfig.assertServiceStorage(process.env);
        const recovery=load('src/lib/build/standaloneExistingDataRecoveryArchive.ts');
        await recovery.preflightRecoveryArchive(recovery.configuredRecoveryArchive(process.env,'0'.repeat(64)));
        ensure((process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET||'').length>=32);
        if(authorityMode)tlsOptions=serviceConfig.readAuthorityTls(process.env.ZOEBUILD_INTERNAL_AUTHORITY_HOST);
        else {
          // Recovery and verification need no new spend. Each paid dispatch
          // independently checks the current operator publication.
          phase='production-billing-configuration';
          try {
            const {readProductionAiBillingRegistry}=load('src/lib/build/productionAiBillingRegistry.ts');
            readProductionAiBillingRegistry();
            mark('WORKER_PRODUCTION_BILLING_REGISTRIES_PRESENT');
          } catch { mark('WORKER_PRODUCTION_BILLING_REGISTRIES_UNAVAILABLE'); }
        }
      }catch(error){await db.$disconnect();throw error;}
    }
    if(authorityMode){
      phase='private-authority';
      const {createAuthorityGateway}=appRequire(resolve(app,'scripts/zoebuild-private-authority-gateway.cjs'));
      ensure((process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET||'').length>=32);
      const hosting=production&&process.env.ZOEHOSTING_DELEGATE_SECRET?await load('../zoehosting/src/authority/privateCommand.ts').privateCommands(db):undefined;
      const gateway=createAuthorityGateway({handleHosting:hosting?.handle,handleAuthority:authority.handlePrivateRunnerAuthority,authorityHost:process.env.ZOEBUILD_INTERNAL_AUTHORITY_HOST,privateOnly:production,tlsOptions});
      try{await new Promise((ok,no)=>{gateway.once('error',no);gateway.listen(33004,production?'0.0.0.0':'127.0.0.1',ok);});}catch(error){await db.$disconnect();throw error;}
      console.log('ZOEBUILD_PRIVATE_AUTHORITY=READY PORT=33004');
      let stopping=false;const shutdown=async()=>{
        if(stopping)return;stopping=true;
        if(!production){gateway.close(async()=>{await db.$disconnect();process.exit(0);});gateway.closeIdleConnections();return;}
        try{await serviceConfig.stopAuthorityService(gateway,async()=>{await hosting?.close();await db.$disconnect();});process.exit(0);}
        catch{process.exitCode=1;}
      };
      process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);return;
    }
    phase='worker';
    // Set only in the validated standalone entrypoint, never in shared env files.
    process.env.ZOEBUILD_GENERATION_WORKER_PROCESS="1";
    let worker,stopHeartbeat,hostedGrants,hostedPublications,flyOrigins,pagesOrigins,projectDeletions;
    try{
      stopHeartbeat=serviceConfig?.startHeartbeat();
      if(process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER==='fly'||await db.buildResource.count({where:{type:'preview_origin',provider:'zoebuild-fly-preview-v1',status:{not:'deleted'}}})){
        flyOrigins=load('src/lib/build/reactPreviewFlyProvision.ts').startFlyPreviewOriginSupervisor(db);
        ensure(typeof flyOrigins?.stop==='function');
      }
      if(process.env.ZOEBUILD_PREVIEW_ORIGIN_PROVIDER==='cloudflare-pages'||await db.buildResource.count({where:{type:'preview_origin',provider:'zoebuild-cloudflare-pages-preview-v1',status:{not:'deleted'}}})){
        pagesOrigins=load('src/lib/build/reactPreviewPagesProvision.ts').startPagesPreviewOriginSupervisor(db);
        ensure(typeof pagesOrigins?.stop==='function');
      }
      projectDeletions=deletion.startProjectDeletionSupervisor(db);
      ensure(typeof projectDeletions?.stop==='function');
      worker=sup.startZoeGenerationSupervisor();
      ensure(typeof worker?.stop==='function');
      if(production&&load('src/lib/build/hostedProductionPolicy.ts').productionHostedConfig(process.env)){
        const {startHostedRuntimeGrantSupervisor}=load('src/lib/build/hostedRuntimeGrantSupervisor.ts');
        if(process.env.ZOEBUILD_HOSTED_RENEWAL_COORDINATED==='1'){
          const {readHostedRenewalOwner}=load('src/lib/build/privatePublishControl.ts');
          const {startHostedRenewalService}=appRequire(resolve(app,'scripts/zoebuild-hosted-renewal-service.cjs'));
          hostedGrants=await startHostedRenewalService({expectedOwner:'worker',readOwner:readHostedRenewalOwner,startSupervisor:()=>startHostedRuntimeGrantSupervisor(db)});
        }else{
          ensure(process.env.ZOEBUILD_HOSTED_RENEWAL_COORDINATED===undefined||process.env.ZOEBUILD_HOSTED_RENEWAL_COORDINATED==='0');
          hostedGrants=startHostedRuntimeGrantSupervisor(db);
        }
        ensure([undefined,'embedded','private'].includes(process.env.ZOEHOSTING_MODE));
        if(process.env.ZOEHOSTING_MODE!=='private')hostedPublications=load('src/lib/build/hostedPublicationCommand.ts').startHostedPublicationSupervisor(db);
      }
    }catch(error){stopHeartbeat?.();await projectDeletions?.stop();await flyOrigins?.stop();await pagesOrigins?.stop();await hostedPublications?.stop();await hostedGrants?.stop();await worker?.stop();await db.$disconnect();throw error;}
    let closing=false;
    const shutdown=async()=>{
      if(closing)return;
      closing=true;
      stopHeartbeat?.();
      console.log('ZOEBUILD_GENERATION_WORKER=DRAINING');
      try{await projectDeletions?.stop();await flyOrigins?.stop();await pagesOrigins?.stop();await hostedPublications?.stop();await hostedGrants?.stop();await worker.stop();await db.$disconnect();console.log('ZOEBUILD_GENERATION_WORKER=STOPPED');process.exit(0);}
      catch{console.error('ZOEBUILD_GENERATION_WORKER=STOP_FAILED');process.exit(1);}
    };
    process.on('SIGTERM',()=>void shutdown());
    process.on('SIGINT',()=>void shutdown());
    console.log('ZOEBUILD_GENERATION_WORKER=READY');
  }
}
main().catch(e=>{
  console.error('WORKER_RUNTIME_IMPORT_GATE=FAIL PHASE='+phase);
  // Module resolution errors may name a missing module, but never dump env or a raw stack.
  if(typeof e?.code==='string'&&/^[A-Z0-9_]{1,80}$/.test(e.code))console.error('WORKER_ERROR_CODE='+e.code);
  const m=typeof e?.message==='string'?e.message.match(/(?:Cannot find (?:module|package)|Package subpath) ['"]([^'"\r\n]+)['"]/):null;
  if(m&&/^[a-zA-Z0-9_@.\/-]{1,240}$/.test(m[1])&&!m[1].startsWith('/'))console.error('WORKER_MISSING_MODULE='+m[1]);
  process.exitCode=1;
});
