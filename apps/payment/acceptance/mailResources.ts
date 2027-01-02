import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {builderFreeMonthlyWindow} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import {reviewMailPolicyRelease} from "../src/platform/mailPolicyRelease";
import {getPrismaClient} from "@zoeskoul/db";
import {resourcesV1} from "@zoeskoul/platform-server/mail/resources";
import {BUILDER_PACKAGE_KEYS,reviewBuilderPackageDrafts} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
import {publishMailPolicy,reconcileMailBusiness,reconcileMailPlans} from "../src/platform/mailResources";

async function main(){
  const url=new URL(process.env.DATABASE_URL!);
  assert.equal(url.host,"127.0.0.1:55437");
  assert.equal(url.pathname,"/zoe_fresh_mail_test");
  const client=getPrismaClient();
  const [identity]=await client.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='zoe_fresh_mail_test' AND session_user='fixture' AND inet_server_port()=55437 AS ok`;
  assert(identity.ok);
  const owner="mailfixture",business="mail-"+owner;
  await client.user.create({data:{id:owner,stripeCustomerId:"cus_mailfixture"}});
  await client.platformBusiness.create({data:{id:business,ownerId:owner}});
  const sync=()=>reconcileMailBusiness(client,business);
  assert.equal(await sync(),"ineligible");
  const limits=Object.fromEntries(Object.keys(resourcesV1).map(k=>[k,"2"]));
  const rules=["builder.basic","learning.monthly","builder.free"].map((plan,i)=>({plan,limits:{...limits,contacts:String(5-i)}}));
  const publish=(expectedRevisionId:string|null,rules:unknown[])=>publishMailPolicy({client,expectedRevisionId,actorId:owner,configuration:{schemaVersion:1,rules}});
  const rev=await publish(null,rules);
  const results=await Promise.all([sync(),sync(),sync()]);
  assert.equal(results.filter(r=>r==="issued").length,1);
  const live=()=>client.platformResourceGrant.count({where:{businessId:business,revokedAt:null,endsAt:{gt:new Date()}}});
  const contacts=async()=> (await client.platformResourceGrant.findFirstOrThrow({where:{businessId:business,resource:"mail_v1_contacts",revokedAt:null,endsAt:{gt:new Date()}}})).units;
  assert.equal(await live(),Object.keys(resourcesV1).length);
  assert.equal(await contacts(),3n);
  const key={userId_resource:{userId:owner,resource:"mail_v1_contacts" as const}};
  await client.platformResourceAccount.update({where:key,data:{usedUnits:2n}});
  await client.aiCreditWallet.create({data:{userId:owner,riskFrozenAt:new Date()}});
  assert.equal(await live(),0);
  assert.equal(await sync(),"ineligible");
  await client.aiCreditWallet.update({where:{userId:owner},data:{riskFrozenAt:null}});
  await reconcileMailPlans(client);
  assert.equal(await contacts(),3n);
  console.log("unapproved denial, concurrent free issuance, frozen wallet and restoration PASS");
  process.env.STRIPE_PRICE_MONTHLY_ID="price_mail_fixture";
  const end=new Date(Date.now()+3600000);
  const sub=await client.subscription.create({data:{userId:owner,stripeCustomerId:"cus_mailfixture",stripeSubscriptionId:"sub_learning_mail",
      billingProduct:"learning",priceId:"price_mail_fixture",status:"active",currentPeriodEnd:end}});
  assert.equal(await live(),0);
  assert.equal(await sync(),"issued");
  assert.equal(await contacts(),4n);
  await client.subscription.update({where:{id:sub.id},data:{status:"paused"}});
  assert.equal(await live(),0);
  await client.subscription.update({where:{id:sub.id},data:{currentPeriodEnd:new Date(0),status:"active"}});
  assert.equal(await sync(),"issued"); // separate, independently eligible free rule
  assert.equal(await contacts(),3n);
  await client.subscription.update({where:{id:sub.id},data:{currentPeriodEnd:new Date(end.getTime()+3600000)}});
  await sync();
  assert.equal(await contacts(),4n);
  await client.subscription.update({where:{id:sub.id},data:{status:"canceled"}});
  console.log("current, paused, expired and renewed catalog subscription PASS");
  const drafts=BUILDER_PACKAGE_KEYS.map((key,i)=>({key,priceId:"price_mail_builder_"+i,monthlyCredits:String(500*(i+1)),nativeStorageBytes:String((i+1)*1073741824)}));
  const plans=reviewBuilderPackageDrafts({drafts,catalog:drafts.map(d=>({priceId:d.priceId,product:"builder_ai",tier:"subscription"})),
    verifiedPrices:drafts.map((d,i)=>({id:d.priceId,nickname:null,active:true,currency:"usd",unit_amount:1000*(i+1),recurring:{interval:"month",interval_count:1}}))});
  const plan=plans[0]!,revision=createHash("sha256").update(JSON.stringify(plans)).digest("hex");
  await client.platformBuilderCatalogRevision.create({data:{id:revision,plans:JSON.parse(JSON.stringify(plans))}});
  await client.platformBuilderCatalogPriceBinding.create({data:{priceId:plan.priceId,revisionId:revision,packageKey:plan.key}});
  const paid=await client.subscription.create({data:{userId:owner,stripeCustomerId:"cus_mailfixture",stripeSubscriptionId:"sub_mail_builder",status:"active",
    priceId:plan.priceId,billingProduct:"builder_ai",currentPeriodEnd:end}});
  assert.equal(await sync(),"ineligible");
  const start=new Date(Date.now()-10000);
  const lot=await client.aiCreditLot.create({data:{userId:owner,sourceKey:"mail-synthetic",kind:"subscription",expiresAt:end,
    grantedUnits:BigInt(plan.monthlyCreditUnits),availableUnits:0n,consumedUnits:BigInt(plan.monthlyCreditUnits)}});
  await client.platformBuilderPeriodPayment.create({data:{lotId:lot.id,invoiceId:"in_synthetic",invoicePaymentId:"inpay_synthetic",
    paymentIntentId:"pi_synthetic",chargeId:"ch_synthetic",subscriptionId:paid.stripeSubscriptionId,customerId:paid.stripeCustomerId,
    priceId:plan.priceId,periodStart:start,periodEnd:end,amountMinor:BigInt(plan.unitAmountMinor)}});
  await client.platformResourceAccount.create({data:{userId:owner,resource:"build_managed_binary_bytes",meteredAt:start}});
  await client.platformResourceGrant.create({data:{userId:owner,resource:"build_managed_binary_bytes",sourceKey:"builder-storage-period:"+lot.id,
    startsAt:start,endsAt:end,units:BigInt(plan.nativeStorageBytes)}});
  assert.equal(await sync(),"issued");
  assert.equal(await contacts(),5n);
  await client.subscription.update({where:{id:paid.id},data:{status:"paused"}});
  assert.equal(await live(),0);
  assert.equal(await sync(),"ineligible");
  await client.subscription.update({where:{id:paid.id},data:{status:"active"}});
  assert.equal(await sync(),"issued");
  await client.platformBuilderPaymentRiskBarrier.create({data:{paymentIntentId:"pi_synthetic",chargeId:"ch_synthetic",stripeEventId:"evt_fixture",kind:"refund"}});
  assert.equal(await live(),0);
  assert.equal(await sync(),"ineligible");
  const withdrawn=await publish(rev.id,[]);
  assert.equal(await live(),0);
  assert.equal((await client.platformResourceAccount.findUniqueOrThrow({where:key})).usedUnits,2n);
  assert.deepEqual(await client.aiCreditLot.findUniqueOrThrow({where:{id:lot.id}}),lot);
  assert.equal(await reconcileMailBusiness(client,"mail-alpha"),"legacy");
  console.log("paid evidence, suspension, risk revocation, policy withdrawal, usage and legacy preservation PASS");
  // Exercise the exact proposed policy, not a fabricated all-positive allocation.
  const release=reviewMailPolicyRelease(readFileSync("docs/zoemail/self-service-policy.json"));
  const legacyBefore=await client.platformResourceGrant.findMany({where:{businessId:"mail-alpha"},orderBy:{id:"asc"}});
  const active=await publish(withdrawn.id,release.configuration.rules);
  await assert.rejects(()=>publish(withdrawn.id,release.configuration.rules),/BUILDER_CAPABILITY_REVISION_CONFLICT/);
  for(const p of plans.slice(1))await client.platformBuilderCatalogPriceBinding.create({data:{priceId:p.priceId,revisionId:revision,packageKey:p.key}});
  process.env.STRIPE_PRICE_YEARLY_ID="price_mail_yearly_fixture";
  const tested:string[]=[];
  for(const [i,rule] of release.configuration.rules.entries()){
    const uid="mailfixturetier"+i,bid="mail-"+uid,cus="cus_"+uid;
    await client.user.create({data:{id:uid,stripeCustomerId:cus}});
    await client.platformBusiness.create({data:{id:bid,ownerId:uid}});
    let source:string,expiry:Date;
    if(rule.plan.startsWith("builder.") && rule.plan!=="builder.free"){
      const p=plans.find(p=>"builder."+p.key===rule.plan)!;
      assert(p);
      const s=await client.subscription.create({data:{userId:uid,stripeCustomerId:cus,stripeSubscriptionId:"sub_"+uid,status:"active",priceId:p.priceId,billingProduct:"builder_ai",currentPeriodEnd:end}});
      await client.aiCreditWallet.create({data:{userId:uid}});
      const l=await client.aiCreditLot.create({data:{userId:uid,sourceKey:"synthetic-"+uid,kind:"subscription",expiresAt:end,grantedUnits:BigInt(p.monthlyCreditUnits),availableUnits:0n,consumedUnits:BigInt(p.monthlyCreditUnits)}});
      await client.platformBuilderPeriodPayment.create({data:{lotId:l.id,invoiceId:"in_"+uid,invoicePaymentId:"inpay_"+uid,paymentIntentId:"pi_"+uid,chargeId:"ch_"+uid,subscriptionId:s.stripeSubscriptionId,customerId:cus,priceId:p.priceId,periodStart:start,periodEnd:end,amountMinor:BigInt(p.unitAmountMinor)}});
      await client.platformResourceAccount.create({data:{userId:uid,resource:"build_managed_binary_bytes",meteredAt:start}});
      await client.platformResourceGrant.create({data:{userId:uid,resource:"build_managed_binary_bytes",sourceKey:"builder-storage-period:"+l.id,startsAt:start,endsAt:end,units:BigInt(p.nativeStorageBytes)}});
      source=revision;expiry=end;
    }else if(rule.plan.startsWith("learning.")){
      const s=await client.subscription.create({data:{userId:uid,stripeCustomerId:cus,stripeSubscriptionId:"sub_"+uid,billingProduct:"learning",priceId:rule.plan==="learning.monthly"?"price_mail_fixture":"price_mail_yearly_fixture",status:"active",currentPeriodEnd:end}});
      source=s.id;expiry=end;
    }else{
      assert.equal(rule.plan,"builder.free");
      source="builder.free";
      const [{now}]=await client.$queryRaw<[{now:Date}]>`SELECT timezone('UTC',clock_timestamp())::timestamp(3) AS now`;
      expiry=builderFreeMonthlyWindow(now).expiresAt;
    }
    const results=await Promise.all([reconcileMailBusiness(client,bid),reconcileMailBusiness(client,bid)]);
    assert.deepEqual(results.sort(),["issued","unchanged"]);
    const grants=await client.platformResourceGrant.findMany({where:{businessId:bid,revokedAt:null,endsAt:{gt:new Date()}}});
    const expected=Object.entries(rule.limits).filter(([,units])=>units!=="0");
    assert.equal(grants.length,expected.length);
    const prefix="mail-plan:v1:"+createHash("sha256").update(JSON.stringify([bid,active.id,source,rule.plan,expiry])).digest("hex")+":";
    for(const [k,units] of expected){
      const g=grants.find(g=>g.resource===resourcesV1[k as keyof typeof resourcesV1]);
      assert(g && g.userId===uid && g.units===BigInt(units) && g.sourceKey.startsWith(prefix) && g.endsAt?.getTime()===expiry.getTime());
    }
    tested.push(bid);
    console.log("EXACT_SHARED_POLICY_TIER=PASS "+rule.plan);
  }
  assert.equal(tested.length,6);
  await publish(active.id,[]);
  assert.equal(await client.platformResourceGrant.count({where:{businessId:{in:tested},revokedAt:null,sourceKey:{startsWith:"mail-plan:v1:"}}}),0);
  assert.deepEqual(await client.platformResourceGrant.findMany({where:{businessId:"mail-alpha"},orderBy:{id:"asc"}}),legacyBefore);
  console.log("EXACT_SIX_TIER_POLICY=PASS");
  await client.$disconnect();
}
main().catch(e=>{console.error(e.name,e.code??"",e.message.split("\n").at(-1));process.exitCode=1;});
