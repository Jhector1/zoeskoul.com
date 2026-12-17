import {describe,expect,it,vi} from "vitest";
import type Stripe from "stripe";
import {assertLiveCreditPrice,retrieveReviewedLiveCreditPrice,listReviewedLiveCreditPrices} from "./zoeBuildAiCreditLivePrice.server";
const product={id:"prod_fixture",active:true,livemode:true};
const price={id:"price_fixture",active:true,livemode:true,type:"one_time",currency:"usd",billing_scheme:"per_unit",recurring:null,custom_unit_amount:null,unit_amount:500,product};
const check=(p:unknown,id=price.id,prod:string|undefined=product.id)=>assertLiveCreditPrice(p as Stripe.Price,id,prod);
describe("live credit sale product and price identity",()=>{
 it("reviews an expanded active product and fixed price",async()=>{
  const retrieve=vi.fn(async()=>price);
  expect(check(price)).toBeUndefined();
  await expect(retrieveReviewedLiveCreditPrice({prices:{retrieve}} as unknown as Stripe,price.id,product.id)).resolves.toEqual(price);
  expect(retrieve).toHaveBeenCalledWith(price.id,{expand:["product"]});
 });
 it.each([
  {product:product.id},{product:{id:product.id,deleted:true}},{product:{...product,active:false}},{product:{...product,livemode:false}},{product:{...product,id:"prod_other"}},
  {id:"price_other"},{active:false},{livemode:false},{type:"recurring"},{currency:"eur"},{billing_scheme:"tiered"},{recurring:{}},{custom_unit_amount:{}},{unit_amount:null},{unit_amount:499},{unit_amount:50001},{unit_amount:500.1},
 ])("rejects non-admissible live price %j",changes=>expect(()=>check({...price,...changes})).toThrow("AI_CREDIT_PRICE_REVIEW_FAILED"));
 it("rejects an unconfigured product",()=>expect(()=>check(price,price.id,"")).toThrow("AI_CREDIT_PRICE_REVIEW_FAILED"));
});

describe("read-only live credit discovery",()=>{
 it("filters unsupported prices and paginates, returning only identifiers and cents",async()=>{
  const list=vi.fn().mockResolvedValueOnce({data:[price,{...price,id:"price_recurring",type:"recurring"}],has_more:true}).mockResolvedValueOnce({data:[{...price,id:"price_second",unit_amount:1000}],has_more:false});
  await expect(listReviewedLiveCreditPrices({prices:{list}} as unknown as Stripe,product.id)).resolves.toEqual([{priceId:price.id,amountUsdMinor:500},{priceId:"price_second",amountUsdMinor:1000}]);
  expect(list.mock.calls[0]?.[0]).toMatchObject({product:product.id,active:true,type:"one_time",currency:"usd",expand:["data.product"]});
  expect(list.mock.calls[1]?.[0]).toMatchObject({starting_after:"price_recurring"});
 });
 it("rejects cursor drift and missing product",async()=>{
  const list=vi.fn().mockResolvedValue({data:[price],has_more:true});const stripe={prices:{list}} as unknown as Stripe;
  await expect(listReviewedLiveCreditPrices(stripe,undefined)).rejects.toThrow("AI_CREDIT_PROVIDER_NOT_READY");expect(list).not.toHaveBeenCalled();
  await expect(listReviewedLiveCreditPrices(stripe,product.id)).rejects.toThrow("AI_CREDIT_PRICE_DISCOVERY_INVALID");
 });
});
