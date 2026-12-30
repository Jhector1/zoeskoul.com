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

/** Read-only discovery. Publication still retrieves every selected price afresh. */
export async function listReviewedLiveCreditPrices(stripe:Pick<Stripe,"prices">,productId:string|undefined):Promise<{priceId:string;amountUsdMinor:number}[]>{
  if(!productId||!/^prod_[A-Za-z0-9_]+$/.test(productId))throw Error("AI_CREDIT_PROVIDER_NOT_READY");
  const result:{priceId:string;amountUsdMinor:number}[]=[];
  const seen=new Set<string>();let cursor:string|undefined;
  for(let page=0;page<10;page++){
    const response=await stripe.prices.list({product:productId,active:true,type:"one_time",currency:"usd",limit:100,expand:["data.product"],...(cursor?{starting_after:cursor}:{})});
    for(const price of response.data){
      if(!/^price_[A-Za-z0-9_]{1,150}$/.test(price.id)||seen.has(price.id))throw Error("AI_CREDIT_PRICE_DISCOVERY_INVALID");
      seen.add(price.id);
      try{assertLiveCreditPrice(price,price.id,productId);}catch{continue;}
      result.push({priceId:price.id,amountUsdMinor:price.unit_amount!});
    }
    if(!response.has_more)return result.sort((a,b)=>a.amountUsdMinor-b.amountUsdMinor||a.priceId.localeCompare(b.priceId));
    const next=response.data.at(-1)?.id;if(!next||next===cursor)throw Error("AI_CREDIT_PRICE_DISCOVERY_INVALID");cursor=next;
  }
  throw Error("AI_CREDIT_PRICE_DISCOVERY_LIMIT");
}
