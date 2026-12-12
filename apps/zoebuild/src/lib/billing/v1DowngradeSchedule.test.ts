import {describe,it,expect} from "vitest";
import {buildDowngradeScheduleUpdate,assertScheduledDowngrade,assertSimpleDowngradeSubscription} from "./v1DowngradeSchedule";
const e={subscriptionId:"sub_test",customerId:"cus_test",currentPriceId:"price_intermediate",targetPriceId:"price_basic",periodStart:1796092390,periodEnd:1798770790,userId:"tester",revisionId:"a".repeat(64)};
const now=e.periodStart+1800;
const seed=()=>({id:"sub_sched_test",livemode:false,status:"active",subscription:e.subscriptionId,customer:e.customerId,current_phase:{start_date:e.periodStart,end_date:e.periodEnd},phases:[{start_date:e.periodStart,end_date:e.periodEnd,items:[{price:e.currentPriceId,quantity:1}],metadata:{},currency:"usd",default_payment_method:"pm_test"}]});
describe("simple paid downgrade schedule",()=>{
 it("keeps the current price and schedules one monthly phase without proration",()=>{const update=buildDowngradeScheduleUpdate(seed(),e,now);expect(update.end_behavior).toBe("release");expect(update.proration_behavior).toBe("none");expect(update.phases[0]?.items[0]?.price).toBe(e.currentPriceId);expect(update.phases[1]?.items[0]?.price).toBe(e.targetPriceId);expect(update.phases[0]?.end_date).toBe(e.periodEnd);expect(update.phases[1]?.start_date).toBe(e.periodEnd);expect(update.phases[1]?.end_date).toBe(e.periodEnd+31*86400);expect(update.phases[1]?.default_payment_method).toBe("pm_test");expect(update.phases[1]?.proration_behavior).toBe("none");});
 it("refuses a different owner, price, period, multiple phases, or live schedule",()=>{for(const s of [{...seed(),livemode:true},{...seed(),customer:"cus_other"},{...seed(),subscription:"sub_other"},{...seed(),current_phase:{start_date:e.periodStart,end_date:e.periodEnd+1}},{...seed(),phases:[...seed().phases,...seed().phases]},{...seed(),phases:[{...seed().phases[0],items:[{price:"price_other",quantity:1}]}]}])expect(()=>buildDowngradeScheduleUpdate(s,e,now)).toThrow();});
 it("refuses unsupported billing modifiers",()=>{for(const modifier of [{discounts:["di_test"]},{default_tax_rates:["txr_test"]},{trial_end:e.periodEnd},{automatic_tax:{enabled:true}},{invoice_settings:{days_until_due:5}}])expect(()=>buildDowngradeScheduleUpdate({...seed(),phases:[{...seed().phases[0],...modifier}]},e,now)).toThrow();});
 it("verifies the exact returned phases and metadata",()=>{const update=buildDowngradeScheduleUpdate(seed(),e,now);const actual={...seed(),...update};expect(()=>assertScheduledDowngrade(actual,e)).not.toThrow();expect(()=>assertScheduledDowngrade({...actual,end_behavior:"cancel"},e)).toThrow();expect(()=>assertScheduledDowngrade({...actual,metadata:{...actual.metadata,targetPriceId:"price_other"}},e)).toThrow();});
 it("restricts the attached subscription to simple billing",()=>{const s={collection_method:"charge_automatically",automatic_tax:{enabled:false},currency:"usd",items:{data:[{}]}};expect(()=>assertSimpleDowngradeSubscription(s)).not.toThrow();expect(()=>assertSimpleDowngradeSubscription({...s,discounts:["di_test"]})).toThrow();expect(()=>assertSimpleDowngradeSubscription({...s,collection_method:"send_invoice"})).toThrow();});
});

it("supports verified live schedules without accepting mixed provider modes",()=>{
 const live={...e,livemode:true},remote={...seed(),livemode:true};
 const update=buildDowngradeScheduleUpdate(remote,live,now);
 expect(()=>assertScheduledDowngrade({...remote,...update},live)).not.toThrow();
 expect(()=>buildDowngradeScheduleUpdate(seed(),live,now)).toThrow();
 expect(()=>assertScheduledDowngrade({...remote,...update,livemode:false},live)).toThrow();
});

it("rejects a month-end anchor instead of changing renewal semantics",()=>{
 const periodEnd=Date.parse("2027-01-31T00:00:00Z")/1000,periodStart=Date.parse("2026-12-31T00:00:00Z")/1000;
 const expectation={...e,periodStart,periodEnd};const remote={...seed(),current_phase:{start_date:periodStart,end_date:periodEnd},phases:[{...seed().phases[0],start_date:periodStart,end_date:periodEnd}]};
 expect(()=>buildDowngradeScheduleUpdate(remote,expectation,periodStart+1800)).toThrow("BUILDER_DOWNGRADE_ANCHOR_UNSUPPORTED");
});
