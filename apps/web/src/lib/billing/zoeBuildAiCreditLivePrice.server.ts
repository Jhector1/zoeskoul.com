import "server-only";
import type Stripe from "stripe";

/** New sale admission only. Never use mutable Stripe availability to reject
 * settlement of a previously admitted payment. Expand the product in the same
 * request so a deleted/archived/wrong-account product cannot pass review. */
export function assertLiveCreditPrice(price:Stripe.Price,id:string,productId:string|undefined):void{
  const product=price.product;
  if(!productId||!/^prod_[A-Za-z0-9_]+$/.test(productId)||price.id!==id||price.livemode!==true||price.active!==true||price.type!=="one_time"||price.currency!=="usd"||price.billing_scheme!=="per_unit"||price.recurring!==null||price.custom_unit_amount!==null||typeof price.unit_amount!=="number"||!Number.isSafeInteger(price.unit_amount)||price.unit_amount<500||price.unit_amount>50000||!product||typeof product==="string"||("deleted" in product&&product.deleted)||product.id!==productId||!("active" in product)||product.active!==true||!("livemode" in product)||product.livemode!==true)throw Error("AI_CREDIT_PRICE_REVIEW_FAILED");
}
export async function retrieveReviewedLiveCreditPrice(stripe:Pick<Stripe,"prices">,id:string,productId:string|undefined):Promise<Stripe.Price>{
  const price=await stripe.prices.retrieve(id,{expand:["product"]});
  assertLiveCreditPrice(price,id,productId);
  return price;
}
