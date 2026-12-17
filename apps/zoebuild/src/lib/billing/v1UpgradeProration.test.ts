import {describe,it,expect} from "vitest";
import {projectV1UpgradeProration} from "./v1UpgradeProration";
const input={customerId:"cus_test",subscriptionId:"sub_test",itemId:"si_test",currentPriceId:"price_basic",targetPriceId:"price_intermediate",currency:"usd",prorationDate:1796083200,periodEnd:1798675200,targetMonthlyAmountMinor:3500};
function line(price:string,amount:number,proration=true){return {object:"line_item",livemode:false,currency:"usd",quantity:1,amount,discount_amounts:[],taxes:[],parent:{type:"subscription_item_details",subscription_item_details:{subscription:input.subscriptionId,subscription_item:input.itemId,proration}},pricing:{type:"price_details",price_details:{price}},period:{start:proration?input.prorationDate:input.periodEnd,end:proration?input.periodEnd:input.periodEnd+2678400}};}
function fixture(){return {object:"invoice",livemode:false,status:"draft",currency:"usd",customer:input.customerId,parent:{type:"subscription_details",subscription_details:{subscription:input.subscriptionId}},collection_method:"charge_automatically",starting_balance:0,total_discount_amounts:[],total_taxes:[],automatic_tax:{enabled:false},lines:{has_more:false,data:[line(input.currentPriceId,-1200),line(input.targetPriceId,2800),line(input.targetPriceId,3500,false)]}};}
describe("V1 upgrade proration preview",()=>{
 it("excludes the next renewal and returns only the net same-period adjustment",()=>{const f=fixture();expect(projectV1UpgradeProration(f,input)).toEqual({amountMinor:1600,asOf:new Date(input.prorationDate*1000).toISOString()});f.lines.data.pop();expect(projectV1UpgradeProration(f,input)?.amountMinor).toBe(1600);});
 it("fails closed on foreign account, live mode, incomplete pages or taxes",()=>{for(const f of [{...fixture(),customer:"cus_other"},{...fixture(),livemode:true},{...fixture(),lines:{...fixture().lines,has_more:true}},{...fixture(),automatic_tax:{enabled:true}},{...fixture(),starting_balance:-100},{...fixture(),total_discount_amounts:[{}]}])expect(projectV1UpgradeProration(f,input)).toBeNull();});
 it("rejects unrelated prices, periods, subscription items and duplicate or missing lines",()=>{for(const bad of [line("price_other",2800),{...line(input.targetPriceId,2800),period:{start:input.prorationDate+1,end:input.periodEnd}},{...line(input.targetPriceId,2800),parent:{type:"subscription_item_details",subscription_item_details:{subscription:input.subscriptionId,subscription_item:"si_other",proration:true}}},line(input.currentPriceId,-100)]){const f=fixture();f.lines.data[1]=bad;expect(projectV1UpgradeProration(f,input)).toBeNull();}const f=fixture();f.lines.data.shift();expect(projectV1UpgradeProration(f,input)).toBeNull();});
 it("does not present zero or negative amounts as a verified upgrade charge",()=>{const f=fixture();f.lines.data[1]=line(input.targetPriceId,1200);expect(projectV1UpgradeProration(f,input)).toBeNull();});
});

it("projects a mode-matched live quote and denies a mixed-mode line",()=>{
 const f=fixture();f.livemode=true;for(const row of f.lines.data)row.livemode=true;
 expect(projectV1UpgradeProration(f,{...input,livemode:true})?.amountMinor).toBe(1600);
 expect(projectV1UpgradeProration(f,input)).toBeNull();
 f.lines.data[0]!.livemode=false;expect(projectV1UpgradeProration(f,{...input,livemode:true})).toBeNull();
});
