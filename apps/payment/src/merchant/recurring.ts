import { prisma } from "@zoeskoul/db";
import { verifyRecurringInvoiceEvidence } from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";
import { check, hash, id, mode, publicOrigin } from "../security";
import { enabled, stripe } from "./providers";
import type { Registration } from "./applications";
import type { SubscriptionRequest, SubscriptionEvent } from "@zoeskoul/provider-contracts";

type Plan = { name:string; price:string; amount:number; interval:"month"|"year" };
export type Catalog = { product:string; providerProduct:string; plans:Plan[]; revision:string };
type Billing = { subscriber:string; account:string; product:string; price:string; attempt:string;
  checkout:string|null; customer:string|null; subscription:string|null; created_at:Date };
export function approvedCatalog(row:Registration) {
  const c=row.catalog;
  check(c && row.continuityId && row.actions.includes("register") && row.actions.includes("entitlement") &&
    row.actions.includes("subscription") && /^[a-z][a-z0-9_]{2,63}$/.test(c.product) && c.product!=="builder_ai" &&
    /^prod_[A-Za-z0-9]+$/.test(c.providerProduct) && Array.isArray(c.plans) && c.plans.length>0 && c.plans.length<=32);
  const prices=new Set(), names=new Set();
  const terms=c.plans.map(p=>{
    check(/^[a-z][a-z0-9_]{1,39}$/.test(p.name) && /^price_[A-Za-z0-9]+$/.test(p.price) &&
      !prices.has(p.price) && !names.has(p.name) && Number.isSafeInteger(p.amount) && p.amount>0 &&
      (p.interval==="month" || p.interval==="year"));
    prices.add(p.price); names.add(p.name);
    return [p.name,p.price,p.amount,p.interval];
  });
  const s=row.scope;
  check(c.revision===hash(JSON.stringify([s.applicationId,s.tenantId,s.projectId,s.storeId,s.connectionId,
    s.environment,row.continuityId,c.product,c.providerProduct,"usd",terms])));
  return c;
}
export function terms(row:Registration, request:SubscriptionRequest) {
  const c=approvedCatalog(row), p=request.parameters;
  const op=request.operation;
  const expected = op==="plans"?[]:op==="create"||op==="continue"?["checkoutAttemptId","priceId","subscriber"]:
    op==="review"?["priceId","subscriber"]:op==="upgrade"||op==="downgrade"?["priceId","reviewBinding","subscriber"]:
    ["verify","status","scheduled","cancel","webResume","share","revoke"].includes(op)?["subscriber"]:null;
  check(expected && Object.keys(p).sort().join()===expected.join());
  if(expected.includes("subscriber"))check(typeof p.subscriber==="string"&&/^[a-f0-9]{64}$/.test(p.subscriber));
  if(expected.includes("checkoutAttemptId"))id(p.checkoutAttemptId);
  const plan=c.plans.find(x=>x.price===p.priceId);
  if(expected.includes("priceId"))check(plan);
  return {product:c.product,revision:c.revision,currency:"usd",plan};
}
async function connection(row:Registration) {
  const s=row.scope;
  const c=await prisma.paymentConnection.findFirstOrThrow({where:{id:s.connectionId,ownerId:s.tenantId,
    organizationId:null,environment:mode(),status:"active",provider:"stripe"}});
  enabled(c.provider);
  check(c.capabilities.includes("checkout") && /^acct_[a-zA-Z0-9]+$/.test(c.accountRef));
  return c.accountRef;
}
async function read(scope:string,subscriber:string) {
  const [b]=await prisma.$queryRaw<Billing[]>`SELECT * FROM payment_recurring WHERE scope=${scope} AND subscriber=${subscriber}`;
  return b;
}
const ref=(v:unknown)=>id(typeof v==="string"?v:(v as {id?:string})?.id);
const live=()=>mode()==="live";
async function checkedPrice(c:Catalog,p:Plan,account:string) {
  const price=await stripe().prices.retrieve(p.price,{stripeAccount:account});
  check(price.id===p.price && price.livemode===live() && price.active && price.currency==="usd" &&
    price.unit_amount===p.amount && price.type==="recurring" && price.recurring?.interval===p.interval &&
    price.recurring.interval_count===1 && price.recurring.usage_type==="licensed" && ref(price.product)===c.providerProduct);
}
export async function recurringCommand(row:Registration,scope:string,buyer:string,r:SubscriptionRequest,decision:string) {
  const c=approvedCatalog(row), {plan}=terms(row,r), p=r.parameters, op=r.operation;
  if(op==="plans")return Response.json({product:c.product,revision:c.revision,plans:c.plans});
  const subscriber=String(p.subscriber),account=await connection(row);
  const client=stripe(), opts={stripeAccount:account};
  if(op==="create"){
    check(plan);
    await checkedPrice(c,plan,account);
    await prisma.$transaction(async tx=>{
      check(await tx.$executeRaw`INSERT INTO payment_subscriber(scope,subscriber,buyer,expires)
        VALUES(${scope},${subscriber},${buyer},now()+interval '30 days')
        ON CONFLICT(scope,subscriber) DO UPDATE SET expires=excluded.expires WHERE payment_subscriber.buyer=excluded.buyer`===1);
      await tx.$executeRaw`INSERT INTO payment_recurring(scope,subscriber,account,product,attempt,price)
        VALUES(${scope},${subscriber},${account},${c.product},${String(p.checkoutAttemptId)},${plan.price}) ON CONFLICT DO NOTHING`;
      const [same]=await tx.$queryRaw<unknown[]>`SELECT 1 FROM payment_recurring WHERE scope=${scope} AND subscriber=${subscriber}
        AND attempt=${String(p.checkoutAttemptId)} AND price=${plan.price} AND account=${account}`;
      check(same);
    });
  }
  const [owner]=await prisma.$queryRaw<unknown[]>`SELECT 1 FROM payment_subscriber WHERE scope=${scope} AND subscriber=${subscriber} AND buyer=${buyer}`;
  check(owner);
  const b=await read(scope,subscriber);
  check(b && b.product===c.product && b.account===account);
  if(op==="create"||op==="continue"){
    check(plan && b.price===plan.price && b.attempt===p.checkoutAttemptId && !b.subscription);
    const key=hash(JSON.stringify([scope,subscriber,b.attempt]));
    // Never retry an uncertain create beyond the provider idempotency window.
    check(b.checkout || Date.now()-b.created_at.getTime()<20*3600000);
    await checkedPrice(c,plan,account);
    const metadata={zoeScope:scope,zoeSubscriber:subscriber};
    const session=b.checkout ? await client.checkout.sessions.retrieve(b.checkout,opts):
      await client.checkout.sessions.create({mode:"subscription",line_items:[{price:b.price,quantity:1}],
        metadata,subscription_data:{metadata},client_reference_id:key,
        success_url:publicOrigin()+"/",cancel_url:publicOrigin()+"/"}, {...opts,idempotencyKey:key});
    check(session.mode==="subscription" && session.livemode===live() && session.client_reference_id===key &&
      session.metadata?.zoeScope===scope && session.metadata.zoeSubscriber===subscriber);
    check(await prisma.$executeRaw`UPDATE payment_recurring SET checkout=${session.id} WHERE scope=${scope}
      AND subscriber=${subscriber} AND (checkout IS NULL OR checkout=${session.id})`===1);
    check(session.status==="open" && session.url && new URL(session.url).origin==="https://checkout.stripe.com");
    return Response.json({url:session.url});
  }
  if(!b.subscription)return Response.json({status:"pending"});
  const sub=await client.subscriptions.retrieve(b.subscription,opts);
  check(sub.id===b.subscription && sub.livemode===live() && ref(sub.customer)===b.customer &&
    sub.metadata.zoeScope===scope && sub.metadata.zoeSubscriber===subscriber && sub.items.data.length===1 && !sub.items.has_more);
  const item=sub.items.data[0], current=c.plans.find(x=>x.price===item.price.id);
  check(current);
  if(op==="verify" || op==="scheduled" || op==="status")
    return Response.json({status:sub.status,plan:current.name,scheduled:!!sub.schedule,cancelAtEnd:sub.cancel_at_period_end});
  check(sub.status==="active" && !sub.pending_update);
  const binding=hash(JSON.stringify([scope,subscriber,c.revision,sub.id,current.price,item.current_period_end,plan?.price]));
  if(op==="cancel" || op==="webResume"){
    check(!sub.schedule && sub.cancel_at_period_end!==(op==="cancel"));
    const changed=await client.subscriptions.update(sub.id,{cancel_at_period_end:op==="cancel"},
      {...opts,idempotencyKey:hash(binding+":"+op+":"+decision)});
    check(changed.cancel_at_period_end===(op==="cancel"));
    return Response.json({cancelAtEnd:changed.cancel_at_period_end});
  }
  check(plan && !sub.cancel_at_period_end && plan.interval===current.interval && plan.amount!==current.amount);
  await checkedPrice(c,plan,account);
  if(op==="review")return Response.json({current,target:plan,effectiveAt:item.current_period_end,reviewBinding:binding});
  check(binding===p.reviewBinding && op===(plan.amount>current.amount?"upgrade":"downgrade"));
  // Never overwrite another schedule. Both changes take effect at renewal without proration.
  check(!sub.schedule && item.current_period_end>Date.now()/1000);
  const attached=await client.subscriptionSchedules.create({from_subscription:sub.id},{...opts,idempotencyKey:binding+":attach"});
  check(ref(attached.subscription)===sub.id && attached.phases.length===1 &&
    attached.phases[0].end_date===item.current_period_end);
  const scheduled=await client.subscriptionSchedules.update(attached.id,{end_behavior:"release",proration_behavior:"none",
    phases:[{items:[{price:current.price,quantity:1}],start_date:attached.phases[0].start_date,end_date:item.current_period_end},
    {items:[{price:plan.price,quantity:1}],start_date:item.current_period_end,proration_behavior:"none",
      duration:{interval:plan.interval,interval_count:1}}]}, {...opts,idempotencyKey:binding+":schedule"});
  check(scheduled.id===attached.id && ref(scheduled.phases[1].items[0].price)===plan.price);
  return Response.json({scheduled:plan.name,effectiveAt:item.current_period_end});
}

export type Projection=Pick<SubscriptionEvent,"product"|"plan"|"funded"|"revision"|"until"|"status">;
export async function recurringProjection(row:Registration,scope:string,subscriber:string,expires:Date):Promise<Projection>{
  const c=approvedCatalog(row);
  const denied:Projection={product:c.product,plan:null,funded:false,revision:null,until:null,status:"restricted"};
  if(expires.getTime()<=Date.now())return {...denied,status:"ended"};
  const b=await read(scope,subscriber);
  if(!b?.checkout)return {...denied,status:"pending"};
  const account=await connection(row), client=stripe(), opts={stripeAccount:account};
  check(account===b.account && b.product===c.product);
  if(!b.subscription){
    const session=await client.checkout.sessions.retrieve(b.checkout,opts);
    check(session.id===b.checkout && session.mode==="subscription" && session.livemode===live() &&
      session.metadata?.zoeScope===scope && session.metadata.zoeSubscriber===subscriber &&
      session.client_reference_id===hash(JSON.stringify([scope,subscriber,b.attempt])));
    if(session.status!=="complete" || session.payment_status!=="paid")return {...denied,status:"pending"};
    b.subscription=ref(session.subscription); b.customer=ref(session.customer);
    check(await prisma.$executeRaw`UPDATE payment_recurring SET subscription=${b.subscription},customer=${b.customer}
      WHERE scope=${scope} AND subscriber=${subscriber} AND checkout=${b.checkout}
      AND (subscription IS NULL OR (subscription=${b.subscription} AND customer=${b.customer}))`===1);
  }
  const sub=await client.subscriptions.retrieve(b.subscription,opts);
  check(sub.id===b.subscription && sub.livemode===live() && ref(sub.customer)===b.customer &&
    sub.metadata.zoeScope===scope && sub.metadata.zoeSubscriber===subscriber);
  if(sub.status!=="active")return {...denied,status:sub.status==="canceled"?"ended":"restricted"};
  const invoiceId=ref(sub.latest_invoice);
  const proof=await verifyRecurringInvoiceEvidence({invoiceId,secretKey:process.env.PAYMENT_CONNECT_KEY,reader:{
    retrieveInvoice:v=>client.invoices.retrieve(v,opts),
    listInvoiceLines:v=>client.invoices.listLineItems(v,{limit:2},opts),
    listInvoicePayments:v=>client.invoicePayments.list({invoice:v,limit:2},opts),
    retrieveSubscription:v=>client.subscriptions.retrieve(v,opts),
    retrievePaymentIntent:v=>client.paymentIntents.retrieve(v,{expand:["latest_charge"]},opts),
  }}, terms=>terms.subscriptionId===b.subscription && terms.customerId===b.customer &&
    terms.metadata.zoeScope===scope && terms.metadata.zoeSubscriber===subscriber && terms.currency==="usd" &&
    terms.productId===c.providerProduct && c.plans.some(p=>p.price===terms.priceId && p.amount===terms.amount && p.interval===terms.interval));
  const v=proof.evidence,plan=c.plans.find(p=>p.price===v.priceId);
  check(plan && v.periodStart.getTime()<=Date.now() && v.periodEnd.getTime()>Date.now());
  await prisma.$executeRaw`INSERT INTO payment_recurring_period(account,subscription,invoice,intent,charge,price,amount,starts,ends)
    VALUES(${account},${b.subscription},${invoiceId},${proof.paymentIntentId},${proof.chargeId},${v.priceId},
      ${v.amountPaidMinor},${v.periodStart},${v.periodEnd}) ON CONFLICT DO NOTHING`;
  const [same]=await prisma.$queryRaw<unknown[]>`SELECT 1 FROM payment_recurring_period WHERE account=${account} AND subscription=${b.subscription}
    AND invoice=${invoiceId} AND intent=${proof.paymentIntentId} AND charge=${proof.chargeId} AND price=${v.priceId}
    AND amount=${v.amountPaidMinor} AND starts=${v.periodStart} AND ends=${v.periodEnd}`;
  check(same);
  return {product:c.product,funded:true,plan:plan.name,revision:c.revision,
    until:new Date(Math.min(expires.getTime(),v.periodEnd.getTime())).toISOString(),status:sub.cancel_at_period_end?"ending":"funded"};
}

// A notification is a wake-up, never funding evidence. Settlement always uses
// a fresh provider read, even for a duplicate or out-of-order notification.
export async function refreshRecurring(account:string,kind:string,object:string){
  let field=object;
  if(kind==="refund"){
    const refund=await stripe().refunds.retrieve(object,{stripeAccount:account});
    check(refund.id===object);
    field=ref(refund.charge);
  }
  const [billing]=await prisma.$queryRaw<{scope:string;subscriber:string}[]>`
    SELECT r.scope,r.subscriber FROM payment_recurring r WHERE r.account=${account} AND (
      (${kind}='session' AND r.checkout=${field}) OR
      (${kind}='subscription' AND r.subscription=${field}) OR
      (${kind} IN ('dispute','charge-refund','refund') AND EXISTS (
        SELECT 1 FROM payment_recurring_period p WHERE p.account=r.account AND p.subscription=r.subscription AND p.charge=${field})))`;
  if(!billing)return false;
  const {applications,authorizeScope}=await import("./applications");
  const {registrationScope,entitlement}=await import("./subscriptions");
  const {withRelease}=await import("./standalone");
  const row=applications().find(r=>r.catalog && registrationScope(r)===billing.scope);
  check(row);
  await withRelease(row,async()=>{
    await authorizeScope(row.scope);
    await entitlement(row,billing.subscriber);
  });
  return true;
}
