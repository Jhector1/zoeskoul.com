'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {releaseCatalog}=require('./zoebuild-live-catalog-release.cjs');
const fixture=()=>{
 const id='a'.repeat(64),plans=['basic','intermediate','advanced'].map(key=>({key,priceId:'price_'+key}));
 const bindings=plans.map(p=>({priceId:p.priceId,revisionId:id,packageKey:p.key}));
 const configuration={ZOEBUILD_AI_STRIPE_PRICE_IDS:plans.map(p=>p.priceId).join(','),ZOEBUILD_AI_STRIPE_PRODUCT_IDS:'prod_basic,prod_intermediate,prod_advanced',ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID:'bpc_fixture'};
 const staged={revision:{id,plans},bindings,configuration};
 const calls=[];
 const deps={selectedLiveBuilderRevision:()=>id,readReviewedBuilderCatalog:r=>r.plans,
  resolvePlatformBillingCatalog:()=>plans.map(p=>({product:'builder_ai',priceId:p.priceId})),registeredBuilderStripeProducts:()=>new Set(configuration.ZOEBUILD_AI_STRIPE_PRODUCT_IDS.split(',')),
  stripePriceProductId:p=>p,requireVerifiedBuilderStripePrice:x=>assert(x.builderProductIds.has(x.stripeProductId)),
  stripe:{prices:{retrieve:async id=>({id,product:id.replace('price_','prod_')})},billingPortal:{configurations:{retrieve:async id=>({id})}}},
  assertLiveBuilderCatalog:x=>{assert.equal(x.prices.length,3);calls.push('price')},requireRestrictedLivePortalConfiguration:async x=>{await x.retrieveConfiguration(x.configurationId);calls.push('portal')},
  assertZoeProductionBillingReady:()=>calls.push('approval'),verifyPlatform:async()=>calls.push('platform'),readBuilderCapabilityRevision:async()=>calls.push('capability'),
  client:{platformBuilderCatalogPriceBinding:{findMany:async()=>[]},platformBuilderCatalogRevision:{createMany:async()=>calls.push('write-revision'),findUniqueOrThrow:async()=>staged.revision}},
  bindReviewedBuilderPrices:async()=>{calls.push('bind');return bindings;}};
 return {mode:'review',staged,env:{...configuration},deps,calls};
};
test('review invokes provider and portal checks, never DB or approval',async()=>{const f=fixture();assert.equal((await releaseCatalog(f)).mutations,false);assert.deepEqual(f.calls,['price','portal']);});
test('binding calls approval, platform identity and capability before immutable writes',async()=>{const f=fixture();f.mode='bind';assert.equal((await releaseCatalog(f)).mutations,true);assert.deepEqual(f.calls,['price','portal','approval','platform','capability','write-revision','bind']);});
for(const [name,mutate] of [
 ['revision',f=>{f.deps.selectedLiveBuilderRevision=()=>null}],
 ['configuration',f=>{f.env.ZOEBUILD_AI_STRIPE_PRICE_IDS='other'}],
 ['binding',f=>{f.staged.bindings[0].packageKey='advanced'}],
 ['provider identity',f=>{f.deps.stripe.prices.retrieve=async()=>({id:'wrong'})}],
 ['product allowlist',f=>{f.deps.stripe.prices.retrieve=async id=>({id,product:'prod_other'})}],
 ['duplicate products',f=>{f.deps.stripe.prices.retrieve=async id=>({id,product:'prod_basic'})}],
 ['price validator',f=>{f.deps.assertLiveBuilderCatalog=()=>{throw Error('denied')}}],
 ['portal validator',f=>{f.deps.requireRestrictedLivePortalConfiguration=async()=>{throw Error('denied')}}],
 ['approval',f=>{f.deps.assertZoeProductionBillingReady=()=>{throw Error('denied')}}],
 ['platform',f=>{f.deps.verifyPlatform=async()=>{throw Error('denied')}}],
 ['capability',f=>{f.deps.readBuilderCapabilityRevision=async()=>{throw Error('denied')}}],
 ['binding conflict',f=>{f.deps.client.platformBuilderCatalogPriceBinding.findMany=async()=>[{priceId:'price_basic',revisionId:'wrong',packageKey:'basic'}]}],
])test('rejects '+name+' before writes',async()=>{const f=fixture();f.mode='bind';mutate(f);await assert.rejects(releaseCatalog(f));assert(!f.calls.includes('write-revision'));assert(!f.calls.includes('bind'));});
