/** The paid downgrade lifecycle supports only a plain monthly
 * schedule. Refuse unknown phase billing modifiers instead of dropping them. */
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 return value as Record<string,unknown>;
}
const empty=(v:unknown)=>v==null||(Array.isArray(v)&&v.length===0)||(typeof v==="object"&&!Array.isArray(v)&&Object.keys(v as object).length===0);
function id(value:unknown){return typeof value==="string"?value:record(value).id;}
function noModifiers(r:Record<string,unknown>,keys:string[]){for(const k of keys)if(!empty(r[k]))throw Error("BUILDER_DOWNGRADE_UNSUPPORTED_MODIFIER:"+k);}
export function assertSimpleDowngradeSubscription(value:unknown){
 const s=record(value),item=record((record(s.items).data as unknown[])[0]);
 if(s.collection_method!=="charge_automatically"||record(s.automatic_tax).enabled!==false||s.currency!=="usd")throw Error("BUILDER_DOWNGRADE_UNSUPPORTED_SUBSCRIPTION");
 noModifiers(s,["discounts","default_tax_rates","pending_invoice_item_interval","billing_thresholds","transfer_data","application_fee_percent","on_behalf_of","trial_end","pending_setup_intent"]);
 noModifiers(item,["discounts","tax_rates","billing_thresholds"]);
}
export type DowngradeScheduleExpectation=Readonly<{subscriptionId:string;customerId:string;currentPriceId:string;targetPriceId:string;periodStart:number;periodEnd:number;userId:string;revisionId:string;livemode?:boolean}>;
export function buildDowngradeScheduleUpdate(value:unknown,e:DowngradeScheduleExpectation,now:number){
 const s=record(value),phase=record(s.current_phase),phases=s.phases;
 if(s.livemode!==(e.livemode??false)||s.status!=="active"||id(s.subscription)!==e.subscriptionId||id(s.customer)!==e.customerId||!Array.isArray(phases)||phases.length!==1||phase.end_date!==e.periodEnd||typeof phase.start_date!=="number"||phase.start_date<e.periodStart||phase.start_date>now||now>=e.periodEnd||e.currentPriceId===e.targetPriceId)throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 const p=record(phases[0]);
 if(p.start_date!==phase.start_date||p.end_date!==e.periodEnd||!Array.isArray(p.items)||p.items.length!==1)throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 const item=record(p.items[0]);
 if(id(item.price)!==e.currentPriceId||item.quantity!==1||(p.currency!=null&&p.currency!=="usd")||(p.collection_method!=null&&p.collection_method!=="charge_automatically")||(p.billing_cycle_anchor!=null&&p.billing_cycle_anchor!=="automatic"))throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 noModifiers(p,["add_invoice_items","discounts","default_tax_rates","trial_end","billing_thresholds","application_fee_percent","transfer_data","on_behalf_of","invoice_settings","default_source","description"]);
 noModifiers(item,["discounts","tax_rates","billing_thresholds","metadata"]);
 if(p.automatic_tax!=null&&record(p.automatic_tax).enabled!==false)throw Error("BUILDER_DOWNGRADE_UNSUPPORTED_TAX");
 const metadata=record(p.metadata??{});
 if(Object.values(metadata).some(v=>typeof v!=="string"))throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 const paymentMethod=p.default_payment_method==null?null:id(p.default_payment_method);
 if(paymentMethod!==null&&(typeof paymentMethod!=="string"||!paymentMethod.startsWith("pm_")))throw Error("BUILDER_DOWNGRADE_SCHEDULE_INVALID");
 const end=new Date(e.periodEnd*1000);
 // This policy excludes end-of-month anchors; avoid silently changing the
 // renewal anchor when converting a calendar month to an explicit phase end.
 if(end.getUTCDate()>28)throw Error("BUILDER_DOWNGRADE_ANCHOR_UNSUPPORTED");
 end.setUTCMonth(end.getUTCMonth()+1);
 const common={proration_behavior:"none" as const,collection_method:"charge_automatically" as const,...(paymentMethod?{default_payment_method:paymentMethod}:{})};
 return {end_behavior:"release" as const,proration_behavior:"none" as const,
  metadata:{zoebuild_v1_downgrade:"1",userId:e.userId,revisionId:e.revisionId,targetPriceId:e.targetPriceId,periodEnd:String(e.periodEnd)},
  phases:[{...common,start_date:phase.start_date,end_date:e.periodEnd,items:[{price:e.currentPriceId,quantity:1}],metadata:metadata as Record<string,string>},
   {...common,start_date:e.periodEnd,end_date:end.getTime()/1000,items:[{price:e.targetPriceId,quantity:1}],metadata:{...metadata as Record<string,string>,priceId:e.targetPriceId}}]};
}
export function assertScheduledDowngrade(value:unknown,e:DowngradeScheduleExpectation){
 const s=record(value),phases=s.phases;
 if(s.livemode!==(e.livemode??false)||s.status!=="active"||s.end_behavior!=="release"||id(s.subscription)!==e.subscriptionId||id(s.customer)!==e.customerId||!Array.isArray(phases)||phases.length!==2)throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
 const meta=record(s.metadata),a=record(phases[0]),b=record(phases[1]),phase=record(s.current_phase);
 const end=new Date(e.periodEnd*1000);end.setUTCMonth(end.getUTCMonth()+1);
 if(phase.end_date!==e.periodEnd||phase.start_date!==a.start_date||typeof a.start_date!=="number"||a.start_date<e.periodStart||a.start_date>=e.periodEnd||a.proration_behavior!=="none"||b.end_date!==end.getTime()/1000)throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
 if(meta.zoebuild_v1_downgrade!=="1"||meta.userId!==e.userId||meta.revisionId!==e.revisionId||meta.targetPriceId!==e.targetPriceId||meta.periodEnd!==String(e.periodEnd)||a.end_date!==e.periodEnd||b.start_date!==e.periodEnd||b.proration_behavior!=="none")throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
 for(const [p,price] of [[a,e.currentPriceId],[b,e.targetPriceId]] as const){
  if(!Array.isArray(p.items)||p.items.length!==1)throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
  const item=record(p.items[0]);if(id(item.price)!==price||item.quantity!==1)throw Error("BUILDER_DOWNGRADE_SCHEDULE_NOT_VERIFIED");
 }
}
