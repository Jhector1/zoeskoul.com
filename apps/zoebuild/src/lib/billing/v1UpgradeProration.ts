/** A Stripe preview is not payment evidence. Accept only a simple same-item,
 * same-period price replacement. Never mistake the next renewal for a charge now. */
export type V1UpgradeProration = Readonly<{amountMinor:number;asOf:string}>;
type Row=Record<string,unknown>;
function row(value:unknown):Row {
  return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Row:{};
}
function empty(value:unknown):boolean {return Array.isArray(value)&&value.length===0;}
export function projectV1UpgradeProration(invoice:unknown,input:Readonly<{
  customerId:string;subscriptionId:string;itemId:string;currentPriceId:string;targetPriceId:string;
  currency:string;prorationDate:number;periodEnd:number;targetMonthlyAmountMinor:number;livemode?:boolean;
}>):V1UpgradeProration|null {
  const inv=row(invoice),lines=row(inv.lines),parent=row(inv.parent),live=input.livemode===true;
  if(inv.object!=="invoice"||inv.livemode!==live||inv.status!=="draft"||inv.currency!==input.currency||
    inv.customer!==input.customerId||parent.type!=="subscription_details"||row(parent.subscription_details).subscription!==input.subscriptionId||
    inv.collection_method!=="charge_automatically"||inv.starting_balance!==0||
    !empty(inv.total_discount_amounts)||!empty(inv.total_taxes)||row(inv.automatic_tax).enabled!==false||
    lines.has_more!==false||!Array.isArray(lines.data)||lines.data.length<2||lines.data.length>3||
    !Number.isSafeInteger(input.prorationDate)||!Number.isSafeInteger(input.periodEnd)||input.prorationDate>=input.periodEnd||
    input.currentPriceId===input.targetPriceId) return null;
  let debit:number|undefined,credit:number|undefined,renewal=false;
  for(const value of lines.data){
    const line=row(value),p=row(line.parent),detail=row(p.subscription_item_details),pricing=row(line.pricing),price=row(pricing.price_details),period=row(line.period);
    const amount=line.amount;
    if(line.object!=="line_item"||line.livemode!==live||line.currency!==input.currency||line.quantity!==1||
      p.type!=="subscription_item_details"||detail.subscription!==input.subscriptionId||detail.subscription_item!==input.itemId||
      pricing.type!=="price_details"||typeof amount!=="number"||!Number.isSafeInteger(amount)||
      !empty(line.discount_amounts)||!empty(line.taxes))return null;
    if(detail.proration===true){
      if(period.start!==input.prorationDate||period.end!==input.periodEnd)return null;
      if(price.price===input.currentPriceId&&credit===undefined&&amount<=0)credit=amount;
      else if(price.price===input.targetPriceId&&debit===undefined&&amount>=0)debit=amount;
      else return null;
    }else if(detail.proration===false&&!renewal&&price.price===input.targetPriceId&&period.start===input.periodEnd&&amount===input.targetMonthlyAmountMinor){
      renewal=true;
    }else return null;
  }
  if(debit===undefined||credit===undefined||!Number.isSafeInteger(debit+credit)||debit+credit<=0)return null;
  return {amountMinor:debit+credit,asOf:new Date(input.prorationDate*1000).toISOString()};
}
