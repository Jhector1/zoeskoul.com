import {isDeepStrictEqual} from "node:util";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {readBuilderPaidAccess} from "./platformBuilderPaidAccess";
import {readReviewedBuilderCatalog} from "./platformBuilderPaidPeriod";
import {assertBuilderPaymentRiskClearInTransaction} from "./platformBuilderPaymentRiskBarrier";
import type {BuilderUpgradeExpectation} from "./platformBuilderInvoiceEvidence";

type Reader=Pick<Prisma.TransactionClient,"platformBuilderCatalogPriceBinding">;
async function plans(client:Reader,currentPriceId:string,targetPriceId:string,revisionId:string){
 const [a,b]=await Promise.all([currentPriceId,targetPriceId].map(priceId=>client.platformBuilderCatalogPriceBinding.findUnique({where:{priceId},include:{revision:true}})));
 if(!a||!b||b.revisionId!==revisionId||a.revision.id!==a.revisionId||b.revision.id!==b.revisionId)throw Error("BUILDER_UPGRADE_COMMAND_BINDING_INVALID");
 const current=readReviewedBuilderCatalog(a.revision).find(p=>p.priceId===currentPriceId&&p.key===a.packageKey),target=readReviewedBuilderCatalog(b.revision).find(p=>p.priceId===targetPriceId&&p.key===b.packageKey);
 if(!current||!target)throw Error("BUILDER_UPGRADE_COMMAND_BINDING_INVALID");
 return {current,target,currentRevisionId:a.revisionId};
}
function validate(e:BuilderUpgradeExpectation){
 for(const [v,prefix] of [[e.originalInvoiceId,"in_"],[e.subscriptionId,"sub_"],[e.customerId,"cus_"],[e.itemId,"si_"],[e.productId,"prod_"],[e.current.priceId,"price_"],[e.target.priceId,"price_"]] as const)
  if(typeof v!=="string"||!v.startsWith(prefix)||v.length<=prefix.length||v.length>140||!/^[A-Za-z0-9_]+$/.test(v))throw Error("BUILDER_UPGRADE_COMMAND_INVALID");
 if(!e.userId.trim()||![e.periodStart,e.periodEnd,e.prorationDate,e.expectedAmountMinor].every(Number.isSafeInteger)||e.periodStart<=0||e.periodEnd-e.periodStart<28*86400||e.periodEnd-e.periodStart>32*86400||e.prorationDate<e.periodStart||e.prorationDate>=e.periodEnd||e.expectedAmountMinor<=0||e.current.currency!=="usd"||e.target.currency!=="usd"||e.current.interval!=="month"||e.target.interval!=="month"||e.current.intervalCount!==1||e.target.intervalCount!==1||["basic","intermediate","advanced"].indexOf(e.target.key)<=["basic","intermediate","advanced"].indexOf(e.current.key)||e.target.unitAmountMinor<=e.current.unitAmountMinor||e.expectedAmountMinor>e.target.unitAmountMinor-e.current.unitAmountMinor+1||BigInt(e.target.monthlyCreditUnits)<=BigInt(e.current.monthlyCreditUnits)||BigInt(e.target.nativeStorageBytes)<=BigInt(e.current.nativeStorageBytes)||((BigInt(e.target.monthlyCreditUnits)-BigInt(e.current.monthlyCreditUnits))*BigInt(e.periodEnd-e.prorationDate)/BigInt(e.periodEnd-e.periodStart))<=0n)throw Error("BUILDER_UPGRADE_COMMAND_INVALID");
}
/** Called ONLY after the server re-previews the explicitly approved amount.
 * A committed command is a one-way fence: ambiguous dispatches must never be
 * automatically reissued. There is no provider I/O inside this transaction. */
export async function reserveBuilderUpgradeCommand(input:{client:PrismaClient;expected:BuilderUpgradeExpectation;revisionId:string;now?:Date}){
 const {client,expected:e,revisionId}=input,now=input.now??new Date();validate(e);
 if(!Number.isFinite(now.getTime())||now.getTime()<e.prorationDate*1000||now.getTime()-e.prorationDate*1000>300000||now.getTime()>=e.periodEnd*1000)throw Error("BUILDER_UPGRADE_QUOTE_EXPIRED");
 return client.$transaction(async tx=>{
  const original=await tx.platformBuilderPeriodPayment.findUnique({where:{invoiceId:e.originalInvoiceId},include:{lot:true}});
  if(!original||original.subscriptionId!==e.subscriptionId||original.customerId!==e.customerId||original.priceId!==e.current.priceId||original.periodStart.getTime()!==e.periodStart*1000||original.periodEnd.getTime()!==e.periodEnd*1000||original.lot.userId!==e.userId)throw Error("BUILDER_UPGRADE_COMMAND_ORIGINAL_INVALID");
  await assertBuilderPaymentRiskClearInTransaction(tx,original.paymentIntentId);
  const locks=await tx.$queryRaw<Array<{userId:string}>>`SELECT s."userId" FROM "Subscription" s JOIN "User" u ON u.id=s."userId" WHERE s."stripeSubscriptionId"=${e.subscriptionId} FOR UPDATE OF s FOR SHARE OF u`;
  const sub=await tx.subscription.findUnique({where:{stripeSubscriptionId:e.subscriptionId}});
  const access=await readBuilderPaidAccess({client:tx,userId:e.userId,now});
  const verified=await plans(tx,e.current.priceId,e.target.priceId,revisionId);
  if(locks.length!==1||locks[0]?.userId!==e.userId||!sub||sub.userId!==e.userId||sub.stripeCustomerId!==e.customerId||sub.priceId!==e.current.priceId||sub.billingProduct!=="builder_ai"||sub.status!=="active"||sub.cancelAtPeriodEnd||!access||access.revisionId!==verified.currentRevisionId||access.packageKey!==e.current.key||access.periodEnd.getTime()!==e.periodEnd*1000)throw Error("BUILDER_UPGRADE_COMMAND_OWNERSHIP_INVALID");
  if(!isDeepStrictEqual(verified.current,e.current)||!isDeepStrictEqual(verified.target,e.target))throw Error("BUILDER_UPGRADE_COMMAND_BINDING_INVALID");
  if(await tx.platformBuilderDowngradeCommand.findUnique({where:{originalInvoiceId:e.originalInvoiceId}})||await tx.platformBuilderUpgradePayment.findUnique({where:{originalInvoiceId:e.originalInvoiceId}}))throw Error("BUILDER_UPGRADE_PERIOD_ALREADY_CHANGED");
  const saved=await tx.platformBuilderUpgradeCommand.createMany({data:[{originalInvoiceId:e.originalInvoiceId,itemId:e.itemId,productId:e.productId,targetPriceId:e.target.priceId,prorationDate:new Date(e.prorationDate*1000),amountMinor:BigInt(e.expectedAmountMinor)}],skipDuplicates:true});
  if(saved.count!==1)throw Error("BUILDER_UPGRADE_COMMAND_ALREADY_RESERVED");
  return {idempotencyKey:`zoebuild-v1-upgrade:${e.originalInvoiceId}`} as const;
 },{isolationLevel:"ReadCommitted"});
}
/** Reconstruct the expectation from immutable server-owned evidence; never
 * accept an expectation from Stripe metadata, an event payload or a browser. */
export async function readBuilderUpgradeCommand(input:{client:PrismaClient;subscriptionId:string;periodEnd:Date;userId:string;revisionId:string}):Promise<BuilderUpgradeExpectation>{
 const {client,subscriptionId,periodEnd,userId,revisionId}=input;
 const rows=await client.platformBuilderPeriodPayment.findMany({where:{subscriptionId,periodEnd},include:{lot:true,upgradeCommand:true},take:2});
 const original=rows[0],command=original?.upgradeCommand;
 if(rows.length!==1||!original||!command||original.lot.userId!==userId)throw Error("BUILDER_UPGRADE_COMMAND_REQUIRED");
 const verified=await plans(client,original.priceId,command.targetPriceId,revisionId);
 const expected={userId,subscriptionId,customerId:original.customerId,originalInvoiceId:original.invoiceId,itemId:command.itemId,productId:command.productId,current:verified.current,target:verified.target,periodStart:original.periodStart.getTime()/1000,periodEnd:original.periodEnd.getTime()/1000,prorationDate:command.prorationDate.getTime()/1000,expectedAmountMinor:Number(command.amountMinor)};
 validate(expected);return expected;
}

export type BuilderDowngradeExpectation=Readonly<{userId:string;customerId:string;subscriptionId:string;itemId:string;
 currentPriceId:string;targetPriceId:string;revisionId:string;periodStart:number;periodEnd:number;latestInvoiceId:string;targetAmountMinor:number}>;
const downgradeInclude={lot:true,upgrade:true,upgradeCommand:true,downgradeCommand:true} as const;
type DowngradePeriod=Prisma.PlatformBuilderPeriodPaymentGetPayload<{include:typeof downgradeInclude}>;
function validateDowngrade(e:BuilderDowngradeExpectation,now:Date){
 for(const [v,prefix] of [[e.latestInvoiceId,"in_"],[e.subscriptionId,"sub_"],[e.customerId,"cus_"],[e.itemId,"si_"],[e.currentPriceId,"price_"],[e.targetPriceId,"price_"]] as const)
  if(typeof v!=="string"||!v.startsWith(prefix)||v.length<=prefix.length||v.length>140||!/^[A-Za-z0-9_]+$/.test(v))throw Error("BUILDER_DOWNGRADE_COMMAND_INVALID");
 if(!e.userId.trim()||!/^[a-f0-9]{64}$/.test(e.revisionId)||e.currentPriceId===e.targetPriceId||![e.periodStart,e.periodEnd,e.targetAmountMinor].every(Number.isSafeInteger)||e.targetAmountMinor<=0||e.periodStart<=0||e.periodEnd-e.periodStart<28*86400||e.periodEnd-e.periodStart>32*86400||!Number.isFinite(now.getTime())||now.getTime()<e.periodStart*1000||e.periodEnd*1000-now.getTime()<3600000||new Date(e.periodEnd*1000).getUTCDate()>28)throw Error("BUILDER_DOWNGRADE_COMMAND_INVALID");
}
/** The original invoice or its already settled differential upgrade must be
 * the exact latest paid invoice. A reserved but unsettled upgrade is a fence. */
export function assertBuilderDowngradePeriod(row:DowngradePeriod|null,e:BuilderDowngradeExpectation):DowngradePeriod {
 if(!row||row.lot.userId!==e.userId||row.customerId!==e.customerId||row.subscriptionId!==e.subscriptionId||row.periodStart.getTime()!==e.periodStart*1000||row.periodEnd.getTime()!==e.periodEnd*1000)throw Error("BUILDER_DOWNGRADE_PERIOD_INVALID");
 const u=row.upgrade,c=row.upgradeCommand;
 if(u||c){
  if(!u||!c||u.invoiceId!==e.latestInvoiceId||u.targetPriceId!==e.currentPriceId||c.targetPriceId!==u.targetPriceId||u.itemId!==e.itemId||c.itemId!==u.itemId||c.amountMinor!==u.amountMinor||c.prorationDate.getTime()!==u.prorationDate.getTime())throw Error("BUILDER_DOWNGRADE_PAYMENT_NOT_SETTLED");
 }else if(row.invoiceId!==e.latestInvoiceId||row.priceId!==e.currentPriceId)throw Error("BUILDER_DOWNGRADE_PAYMENT_NOT_SETTLED");
 return row;
}
function downgradeData(e:BuilderDowngradeExpectation,originalInvoiceId:string){return {originalInvoiceId,latestInvoiceId:e.latestInvoiceId,itemId:e.itemId,currentPriceId:e.currentPriceId,targetPriceId:e.targetPriceId,revisionId:e.revisionId,targetAmountMinor:BigInt(e.targetAmountMinor)};}
export function matchesBuilderDowngradeCommand(row:DowngradePeriod,e:BuilderDowngradeExpectation):boolean{
 const c=row.downgradeCommand;if(!c)return false;
 return Object.entries(downgradeData(e,row.invoiceId)).every(([k,v])=>c[k as keyof typeof c]===v);
}
export async function readBuilderDowngradePeriod(client:Pick<PrismaClient,"platformBuilderPeriodPayment">,e:BuilderDowngradeExpectation){
 return assertBuilderDowngradePeriod(await client.platformBuilderPeriodPayment.findUnique({where:{subscriptionId_periodStart:{subscriptionId:e.subscriptionId,periodStart:new Date(e.periodStart*1000)}},include:downgradeInclude}),e);
}
/** Share the same locked Subscription row as upgrade reservation. Lock risk
 * first, then ownership, and re-read the original after waiting. No Stripe I/O
 * in this transaction; ambiguous external outcomes remain fenced. */
export async function reserveBuilderDowngradeCommand(input:{client:PrismaClient;expected:BuilderDowngradeExpectation;now?:Date}){
 const {client,expected:e}=input,now=input.now??new Date();validateDowngrade(e,now);
 return client.$transaction(async tx=>{
  const original=await readBuilderDowngradePeriod(tx,e);
  for(const id of [original.paymentIntentId,...(original.upgrade?[original.upgrade.paymentIntentId]:[])].sort())await assertBuilderPaymentRiskClearInTransaction(tx,id);
  const locks=await tx.$queryRaw<Array<{userId:string}>>`SELECT s."userId" FROM "Subscription" s JOIN "User" u ON u.id=s."userId" WHERE s."stripeSubscriptionId"=${e.subscriptionId} FOR UPDATE OF s FOR SHARE OF u`;
  const current=await readBuilderDowngradePeriod(tx,e);
  if(current.invoiceId!==original.invoiceId||current.paymentIntentId!==original.paymentIntentId||current.upgrade?.paymentIntentId!==original.upgrade?.paymentIntentId||current.downgradeCommand)throw Error("BUILDER_DOWNGRADE_PERIOD_ALREADY_RESERVED");
  const sub=await tx.subscription.findUnique({where:{stripeSubscriptionId:e.subscriptionId}});
  const access=await readBuilderPaidAccess({client:tx,userId:e.userId,now});
  const verified=await plans(tx,e.currentPriceId,e.targetPriceId,e.revisionId);
  if(locks.length!==1||locks[0]?.userId!==e.userId||!sub||sub.userId!==e.userId||sub.stripeCustomerId!==e.customerId||sub.priceId!==e.currentPriceId||sub.billingProduct!=="builder_ai"||sub.status!=="active"||sub.cancelAtPeriodEnd||sub.currentPeriodEnd?.getTime()!==e.periodEnd*1000||!access||access.revisionId!==verified.currentRevisionId||access.packageKey!==verified.current.key||access.periodEnd.getTime()!==e.periodEnd*1000)throw Error("BUILDER_DOWNGRADE_COMMAND_OWNERSHIP_INVALID");
  if(["basic","intermediate","advanced"].indexOf(verified.target.key)>=["basic","intermediate","advanced"].indexOf(verified.current.key)||verified.current.currency!=="usd"||verified.target.currency!=="usd"||verified.current.interval!=="month"||verified.target.interval!=="month"||verified.current.intervalCount!==1||verified.target.intervalCount!==1||verified.target.unitAmountMinor!==e.targetAmountMinor||verified.target.unitAmountMinor>=verified.current.unitAmountMinor||BigInt(verified.target.monthlyCreditUnits)>=BigInt(verified.current.monthlyCreditUnits)||BigInt(verified.target.nativeStorageBytes)>=BigInt(verified.current.nativeStorageBytes))throw Error("BUILDER_DOWNGRADE_COMMAND_BINDING_INVALID");
  const saved=await tx.platformBuilderDowngradeCommand.createMany({data:[downgradeData(e,current.invoiceId)],skipDuplicates:true});
  if(saved.count!==1)throw Error("BUILDER_DOWNGRADE_PERIOD_ALREADY_RESERVED");
  return {idempotencyKey:`zoebuild-v1-downgrade:${current.invoiceId}`} as const;
 },{isolationLevel:"ReadCommitted"});
}
