import {createHash,randomUUID} from "node:crypto";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {resourcesV1,type Limit} from "@zoeskoul/platform-server/mail/resources";
import {readOptionalPolicyRevision,publishPolicyRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {readBuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {builderFreeMonthlyWindow} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import {builderFreeEligibleInTransaction} from "@zoeskoul/platform-server/ai-credits/ledger";
import {resolvePlatformBillingCatalog,resolvePlatformProductForPrice} from "@zoeskoul/platform-server/billing/productCatalog";
import {hasCurrentSubscriptionAccess} from "@zoeskoul/platform-server/billing/subscriptionEligibility";

const plans=["builder.basic","builder.intermediate","builder.advanced","learning.monthly","learning.yearly","builder.free"] as const;
type Plan=typeof plans[number];
type Allocation=Record<Limit,string>;
type Rule={plan:Plan;limits:Allocation};
type Policy={schemaVersion:1;rules:Rule[]};
const keys=Object.keys(resourcesV1) as Limit[];
const prefix="mail-plan:v1:";
function requireValue(ok:unknown):asserts ok {if(!ok)throw Error("MAIL_RESOURCE_POLICY_INVALID");}
function shape(row:unknown,fields:readonly string[]):asserts row is Record<string,unknown>{
  requireValue(row && typeof row==="object" && !Array.isArray(row) && Object.keys(row).length===fields.length && fields.every(f=>Object.hasOwn(row,f)));
}
// Ordered, non-stacking rules. A zero denies the individual capability.
// Empty rules withdraw the commercial offer without removing any history.
export function parseMailPolicy(value:unknown):Policy{
  shape(value,["schemaVersion","rules"]);
  requireValue(value.schemaVersion===1 && Array.isArray(value.rules) && value.rules.length<=plans.length);
  const seen=new Set<string>();
  const rules=value.rules.map((item,index)=>{
    shape(item,["plan","limits"]);
    const plan=item.plan as Plan;
    requireValue(plans.includes(plan) && !seen.has(plan) && (plan!=="builder.free"||index===(value.rules as unknown[]).length-1));
    seen.add(plan);
    shape(item.limits,keys);
    const limits=item.limits as Allocation;
    for(const field of keys)requireValue(typeof limits[field]==="string" && /^(0|[1-9][0-9]{0,15})$/.test(limits[field]) && BigInt(limits[field])<=BigInt(Number.MAX_SAFE_INTEGER));
    requireValue(limits.mailboxes!=="0" && limits.storageBytes!=="0");
    return {plan,limits};
  });
  return {schemaVersion:1,rules};
}
export function publishMailPolicy(input:Parameters<typeof publishPolicyRevision>[0]){
  return publishPolicyRevision(input,"mail_resources",parseMailPolicy);
}
type Tx=Prisma.TransactionClient;
async function resolve(tx:Tx,userId:string,now:Date,rules:Rule[]){
  const user=await tx.user.findUniqueOrThrow({where:{id:userId},select:{stripeCustomerId:true}});
  const wallet=await tx.aiCreditWallet.findUnique({where:{userId},select:{riskFrozenAt:true}});
  if(wallet?.riskFrozenAt)return null;
  const paid=await readBuilderPaidAccess({client:tx,userId,now});
  for(const rule of rules){
    if(paid && rule.plan==="builder."+paid.packageKey)return {rule,end:paid.periodEnd,source:paid.revisionId};
    if(rule.plan.startsWith("learning.") && user.stripeCustomerId){
      const catalog=resolvePlatformBillingCatalog(process.env);
      const subscriptions=await tx.subscription.findMany({where:{userId,billingProduct:"learning",stripeCustomerId:user.stripeCustomerId}});
      const live=subscriptions.filter(s=>s.priceId && hasCurrentSubscriptionAccess({...s,nowMs:now.getTime()}));
      if(live.length!==1)continue;
      const s=live[0]!,price=resolvePlatformProductForPrice(catalog,s.priceId!);
      if(price?.product==="learning" && rule.plan==="learning."+price.tier)
        return {rule,end:(s.status==="trialing"?s.trialEnd:s.currentPeriodEnd)!,source:s.id};
    }
    if(rule.plan==="builder.free" && !paid && await builderFreeEligibleInTransaction(tx,userId,now))
      return {rule,end:builderFreeMonthlyWindow(now).expiresAt,source:"builder.free"};
  }
  return null;
}
export async function reconcileMailBusiness(client:PrismaClient,business:string){
  return client.$transaction(async tx=>{
    const businessRow=await tx.platformBusiness.findUnique({where:{id:business},select:{ownerId:true}});
    const userId=businessRow?.ownerId;
    if(!userId || business!=="mail-"+userId)return "ignored";
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(21003,hashtext(${userId}))`;
    await tx.$queryRaw`SELECT product FROM "PlatformCapabilityPolicyHead" WHERE product='mail_resources' FOR SHARE`;
    const policy=await readOptionalPolicyRevision(tx,"mail_resources",parseMailPolicy);
    const [{now}]=await tx.$queryRaw<[{now:Date}]>`SELECT timezone('UTC',clock_timestamp())::timestamp(3) AS now`;
    const existing=await tx.platformResourceGrant.findMany({where:{userId,businessId:business,resource:{in:Object.values(resourcesV1)},
      revokedAt:null,startsAt:{lte:now},OR:[{endsAt:null},{endsAt:{gt:now}}]}});
    // An explicit legacy allowance cannot be duplicated or overwritten.
    const legacy=existing.some(g=>!g.sourceKey.startsWith(prefix));
    const current=existing.filter(g=>g.sourceKey.startsWith(prefix));
    const choice=policy && !legacy && policy.configuration.rules.length?await resolve(tx,userId,now,policy.configuration.rules):null;
    const expected=choice?keys.filter(k=>choice.rule.limits[k]!=="0"):[];
    const key=prefix+createHash("sha256").update(JSON.stringify([business,policy?.id,choice?.source,choice?.rule.plan,choice?.end])).digest("hex")+":";
    if(choice && current.length===expected.length && expected.every(k=>current.some(g=>g.resource===resourcesV1[k] &&
        g.sourceKey.startsWith(key) && g.units===BigInt(choice.rule.limits[k]) && g.endsAt?.getTime()===choice.end.getTime())))return "unchanged";
    if(current.length)await tx.platformResourceGrant.updateMany({where:{id:{in:current.map(g=>g.id)},revokedAt:null},data:{revokedAt:now}});
    if(!choice)return legacy?"legacy":"ineligible";
    const issuance=randomUUID();
    for(const k of expected){
      const resource=resourcesV1[k];
      await tx.platformResourceAccount.upsert({where:{userId_resource:{userId,resource}},create:{userId,resource,meteredAt:now},update:{}});
      const account=await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:{userId,resource}}});
      if(!account.meteredAt)throw Error("MAIL_UNMETERED_ACCOUNT");
      await tx.platformResourceGrant.create({data:{userId,businessId:business,resource,units:BigInt(choice.rule.limits[k]),
        sourceKey:key+issuance+":"+resource,startsAt:now,endsAt:choice.end}});
    }
    return "issued";
  },{timeout:15000});
}
// A bounded keyset pass covers existing and newly prepared businesses. Multiple
// payment replicas converge under the same per-owner transaction lock.
let after="";
export async function reconcileMailPlans(client:PrismaClient){
  const rows=await client.platformBusiness.findMany({where:{id:{startsWith:"mail-",gt:after}},orderBy:{id:"asc"},take:32,select:{id:true}});
  let failed=0;
  for(const {id} of rows){
    try{await reconcileMailBusiness(client,id);}catch{failed++;}
    after=id;
  }
  if(rows.length<32)after="";
  if(failed)throw Error("MAIL_PAYMENT_RECONCILIATION_DEFERRED");
}
