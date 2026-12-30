import {describe,it,expect} from "vitest";
import {selectedLiveBuilderRevision,assertLiveBuilderCatalog} from "./productionBuilderCheckoutPolicy";
import type {ReviewedBuilderPackage} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
const revisionId="a".repeat(64);
const env={NODE_ENV:"production",PAYMENT_RUNTIME:"canonical",PAYMENT_DATABASE:"zoeskoul",PAYMENT_ENVIRONMENT:"live",PAYMENT_DB_SYSTEM_ID:"123",DATABASE_URL:"postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",ZOEBUILD_V1_LIVE_REVISION_ID:revisionId};
const plans:ReviewedBuilderPackage[]=(['basic','intermediate','advanced'] as const).map((key,i)=>({key,priceId:`price_${key}`,label:key,currency:"usd",unitAmountMinor:[1500,3500,7900][i]!,interval:"month",intervalCount:1,monthlyCredits:["500","2000","6000"][i]!,monthlyCreditUnits:["500000","2000000","6000000"][i]!,nativeStorageBytes:String(BigInt([10,25,100][i]!)*1073741824n),features:[],state:"draft"}));
const bindings=plans.map(p=>({priceId:p.priceId,revisionId,packageKey:p.key}));
const prices=plans.map(p=>({id:p.priceId,active:true,livemode:true,type:"recurring",billing_scheme:"per_unit",currency:p.currency,unit_amount:p.unitAmountMinor,recurring:{interval:"month",interval_count:1,usage_type:"licensed"},metadata:{}}));
const catalog={revisionId,plans,bindings,prices};
describe("production Builder catalog publication",()=>{
 it("selects only the explicitly published live revision on DB17",()=>{expect(selectedLiveBuilderRevision(env)).toBe(revisionId);});
 it("does not consult the limiter for catalog selection",()=>{
   const isolated={...env,get UPSTASH_REDIS_REST_URL():string{throw Error("unexpected lookup")},get UPSTASH_REDIS_REST_TOKEN():string{throw Error("unexpected lookup")}};
   expect(selectedLiveBuilderRevision(isolated)).toBe(revisionId);
 });
 it.each([{PAYMENT_ENVIRONMENT:"test"},{PAYMENT_RUNTIME:undefined},{PAYMENT_DB_SYSTEM_ID:"124"},{DATABASE_URL:env.DATABASE_URL.replace("zoeskoul_payment","zoeskoul_app")},{DATABASE_URL:env.DATABASE_URL+"?host=elsewhere"},{PGOPTIONS:"x"},{ZOEBUILD_V1_LIVE_REVISION_ID:undefined},{ZOEBUILD_V1_LIVE_REVISION_ID:"latest"},{NODE_ENV:"development"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture"},{DATABASE_URL:"postgresql://localhost:55432/learnoir_db"},{ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:undefined}])("denies non-production or incomplete publication %j",change=>{expect(selectedLiveBuilderRevision({...env,...change})).toBeNull();});
 it("requires the whole immutable live monthly catalog",()=>{expect(()=>assertLiveBuilderCatalog(catalog)).not.toThrow();});
 it.each([{active:false},{livemode:false},{type:"one_time"},{billing_scheme:"tiered"},{currency:"eur"},{unit_amount:1501},{metadata:{zoebuild_release:"v1-test-draft"}},{lookup_key:"zoebuild_v1_test_draft_basic"},{recurring:{interval:"year",interval_count:1,usage_type:"licensed"}},{recurring:{interval:"month",interval_count:2,usage_type:"licensed"}},{recurring:{interval:"month",interval_count:1,usage_type:"metered"}}])("denies even one mismatched live price %j",change=>{expect(()=>assertLiveBuilderCatalog({...catalog,prices:[{...prices[0]!,...change},...prices.slice(1)]})).toThrow();});
 it("denies incomplete, duplicated and rebound catalog records",()=>{
  for(const change of [{bindings:bindings.slice(1)},{prices:prices.slice(1)},{plans:plans.slice(1)},{bindings:[{...bindings[0]!,revisionId:"b".repeat(64)},...bindings.slice(1)]},{bindings:[{...bindings[0]!,packageKey:"advanced"},...bindings.slice(1)]},{prices:[prices[0]!,prices[0]!,prices[2]!]}])expect(()=>assertLiveBuilderCatalog({...catalog,...change})).toThrow();
 });
});
