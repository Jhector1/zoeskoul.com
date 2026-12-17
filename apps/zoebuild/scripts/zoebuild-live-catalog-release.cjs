'use strict';
// Operator-only release tool. No HTTP handler, checkout, credit grant or Stripe
// mutation. The immutable binder remains the sole authority for price binding.
const { readFileSync, lstatSync } = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const { resolve } = require('node:path');
const { createRequire, registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const fail = code => { throw Object.assign(new Error(code), {code}); };
const need = (ok, code) => { if (!ok) fail(code); };
const order = rows => [...rows].sort((a,b)=>a.priceId.localeCompare(b.priceId));
const configKeys = ['ZOEBUILD_AI_STRIPE_PRICE_IDS','ZOEBUILD_AI_STRIPE_PRODUCT_IDS','ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID'];

async function releaseCatalog({mode, staged, env, deps, mark=()=>{}}) {
  need(mode==='review'||mode==='bind','CATALOG_MODE_INVALID');
  const revision=staged?.revision;
  need(revision && /^[a-f0-9]{64}$/.test(revision.id) && deps.selectedLiveBuilderRevision(env)===revision.id,'CATALOG_SELECTION_INVALID');
  for(const key of configKeys) need(typeof staged.configuration?.[key]==='string' && staged.configuration[key]===env[key],'CATALOG_CONFIGURATION_MISMATCH');
  const plans=deps.readReviewedBuilderCatalog(revision);
  const bindings=order(plans.map(p=>({priceId:p.priceId,revisionId:revision.id,packageKey:p.key})));
  need(Array.isArray(staged.bindings)&&isDeepStrictEqual(order(staged.bindings),bindings),'CATALOG_STAGED_BINDINGS_INVALID');
  const catalog=deps.resolvePlatformBillingCatalog(env);
  const products=deps.registeredBuilderStripeProducts(env);
  need(products.size===3 && catalog.filter(p=>p.product==='builder_ai').length===3,'CATALOG_PRICE_SCOPE_INVALID');
  const prices=await Promise.all(plans.map(async p=>{
    const price=await deps.stripe.prices.retrieve(p.priceId);
    need(price.id===p.priceId,'CATALOG_PROVIDER_IDENTITY_INVALID');
    deps.requireVerifiedBuilderStripePrice({catalog,priceId:price.id,stripeProductId:deps.stripePriceProductId(price.product),builderProductIds:products});
    return price;
  }));
  need(new Set(prices.map(p=>deps.stripePriceProductId(p.product))).size===3,'CATALOG_PRODUCT_SCOPE_INVALID');
  deps.assertLiveBuilderCatalog({revisionId:revision.id,plans,bindings,prices});
  await deps.requireRestrictedLivePortalConfiguration({configurationId:env.ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID,retrieveConfiguration:id=>deps.stripe.billingPortal.configurations.retrieve(id)});
  mark('LIVE_STRIPE_CATALOG_AND_PORTAL_VERIFIED');
  if(mode==='review') return {revisionId:revision.id,bindings,mutations:false};

  // This is explicit operator publication of metadata only. Keep the actual
  // runtime checkout selection unset until the separate release cutover.
  // A reviewed registry is required; this command cannot create or approve it.
  deps.assertZoeProductionBillingReady(deps.PROJECT_TEXT_CANDIDATE);
  await deps.verifyPlatform();
  await deps.readBuilderCapabilityRevision(deps.client);
  const prior=await deps.client.platformBuilderCatalogPriceBinding.findMany({where:{OR:[{priceId:{in:bindings.map(b=>b.priceId)}},{revisionId:revision.id}]},select:{priceId:true,revisionId:true,packageKey:true}});
  need(prior.every(p=>bindings.some(b=>isDeepStrictEqual(b,p))),'CATALOG_EXISTING_BINDING_CONFLICT');
  await deps.client.platformBuilderCatalogRevision.createMany({data:[{id:revision.id,plans:JSON.parse(JSON.stringify(plans))}],skipDuplicates:true});
  const stored=await deps.client.platformBuilderCatalogRevision.findUniqueOrThrow({where:{id:revision.id}});
  need(isDeepStrictEqual(deps.readReviewedBuilderCatalog(stored),plans),'CATALOG_STORED_REVISION_MISMATCH');
  const bound=await deps.bindReviewedBuilderPrices(deps.client,revision.id);
  need(isDeepStrictEqual(order(bound),bindings),'CATALOG_BINDING_RECEIPT_INVALID');
  mark('IMMUTABLE_CATALOG_BINDINGS=3/3');
  return {revisionId:revision.id,bindings,mutations:true};
}

async function main() {
  const [flag,file,...rest]=process.argv.slice(2);
  need((flag==='--review'||flag==='--bind')&&file&&rest.length===0,'USAGE_REVIEW_OR_BIND_STAGED_CATALOG');
  const app=process.cwd();
  const appRequire=createRequire(resolve(app,'package.json'));
  const dbRequire=createRequire(resolve(app,'../../packages/db/package.json'));
  need(appRequire('./package.json').name==='@zoeskoul/zoebuild','CATALOG_APP_DIRECTORY_INVALID');
  need(!process.env.NEXT_RUNTIME&&!process.env.NEXT_PHASE&&typeof registerHooks==='function','CATALOG_RUNTIME_INVALID');
  const st=lstatSync(file);
  need(st.isFile()&&st.size>0&&st.size<=65536&&!(st.mode&0o022),'CATALOG_FILE_INVALID');
  const staged=JSON.parse(readFileSync(file,'utf8'));
  const env=Object.freeze({...process.env});
  // Same installed TS runtime and server-only resolution as the standalone
  // generation worker. Never load dotenv or substitute an approval registry.
  const marker=appRequire.resolve('next/dist/compiled/server-only/empty.js');
  registerHooks({resolve(specifier,context,next){return specifier==='server-only'?{url:pathToFileURL(marker).href,shortCircuit:true}:next(specifier,context);}});
  const tsconfig=resolve(app,'tsconfig.json');
  dbRequire('tsx/cjs/api').register({tsconfig});
  const esm=await import(pathToFileURL(dbRequire.resolve('tsx/esm/api')).href);
  esm.register({tsconfig});
  const load=p=>appRequire(resolve(app,p));
  const policy=load('src/lib/billing/productionBuilderCheckoutPolicy.ts');
  const paid=appRequire('@zoeskoul/platform-server/billing/platformBuilderPaidPeriod');
  const products=appRequire('@zoeskoul/platform-server/billing/platformStripeProductIdentity');
  const catalog=appRequire('@zoeskoul/platform-server/billing/productCatalog');
  const portal=appRequire('@zoeskoul/platform-server/billing/platformPortalLifecycle');
  const capability=appRequire('@zoeskoul/platform-server/billing/platformCapabilityPolicy');
  const gate=load('src/lib/build/zoeProductionBillingGate.ts');
  const bounds=load('src/lib/build/projectTextPolicyBounds.ts');
  const {resolveWorkerPlatformIdentity}=load('scripts/zoebuild-worker-platform-identity.cjs');
  need(policy.selectedLiveBuilderRevision(env)===staged?.revision?.id && typeof staged?.revision?.id==='string','CATALOG_SELECTION_INVALID');
  const Stripe=appRequire('stripe');
  const stripe=new Stripe(env.LEARNOIR_STRIPE_SECRET_KEY,{maxNetworkRetries:1,timeout:15000});
  const client=flag==='--bind'?appRequire('@zoeskoul/db').getPrismaClient():null;
  const verifyPlatform=async()=>{
    const identity=resolveWorkerPlatformIdentity(env);
    need(identity.environment==='production','CATALOG_PLATFORM_IDENTITY_INVALID');
    const rows=await client.$queryRaw`SELECT current_database()=${identity.database} AND current_schema()='public' AND inet_server_port()=${identity.port} AND current_user=${identity.role} AND session_user=${identity.role} AND current_setting('server_version_num')::integer BETWEEN 170000 AND 179999 AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${identity.systemId} FROM pg_control_system()) AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261211223000_zoebuild_production_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL) AS ok`;
    need(rows.length===1&&rows[0].ok===true,'CATALOG_PLATFORM_IDENTITY_INVALID');
  };
  try{
    const result=await releaseCatalog({mode:flag.slice(2),staged,env,deps:{...policy,...paid,...products,...catalog,...portal,...capability,...gate,...bounds,stripe,client,verifyPlatform},mark:m=>console.log(m.endsWith('=3/3')?m:m+'=PASS')});
    console.log('CATALOG_REVISION='+result.revisionId);
    console.log('CATALOG_METADATA_MUTATIONS='+ (result.mutations?'YES':'NO'));
    console.log('CHECKOUT_ACTIVATED=NO');
    console.log('STRIPE_MUTATIONS=NONE');
  }finally{if(client)await client.$disconnect();}
}
if(require.main===module)main().catch(e=>{
  // Provider exceptions can contain request bodies/credentials. Never dump them.
  const code=typeof e?.code==='string'&&/^[A-Z][A-Z0-9_]{2,100}$/.test(e.code)?e.code:typeof e?.message==='string'&&/^[A-Z][A-Z0-9_]{2,100}$/.test(e.message)?e.message:'CATALOG_RELEASE_FAILED';
  console.error(code);process.exitCode=1;
});
module.exports={releaseCatalog};
