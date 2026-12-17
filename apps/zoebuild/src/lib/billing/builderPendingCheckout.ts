import {matchesFreeCheckoutReservation,type BuilderFreeCheckoutOffer} from "./v1FreeCheckoutUiPolicy";

type Owner = Parameters<typeof matchesFreeCheckoutReservation>[1];
type Session = Parameters<typeof matchesFreeCheckoutReservation>[0] & {id:string};
type Plan = Pick<BuilderFreeCheckoutOffer,"key"|"priceId">;

/** Live-only projection: the original intent is resumable; other reviewed
 * prices may replace it only via an exact, provider-confirmed cancellation. */
export function projectLiveCheckoutOffers(plans:readonly Plan[],state:Readonly<{
 action:"choose"|"resume"|"replace"; selectedPrice:string|null; pending?:{attemptId:string}|null;
}>):BuilderFreeCheckoutOffer[]{
 if(!state.pending)return state.selectedPrice?[]:plans.map(p=>({key:p.key,priceId:p.priceId,action:"choose"}));
 if(!state.selectedPrice)return [];
 return plans.map(p=>({key:p.key,priceId:p.priceId,
  action:p.priceId===state.selectedPrice?state.action:"switch",pendingAttemptId:state.pending!.attemptId}));
}

/** No age-based release, no inference from a provider miss, and no mutation
 * of a paid or foreign checkout. The caller supplies the shared Stripe expiry
 * recovery helper and the existing compare-and-set reservation release. */
export async function retireVerifiedBuilderCheckout(input:Readonly<{
 owner:Owner; sessionId:string; priceId:string;
 retrieve:(id:string)=>Promise<Session>;
 expire:(id:string)=>Promise<unknown>;
 release:(userId:string,attemptId:string)=>Promise<boolean>;
}>):Promise<boolean>{
 const matches=(s:Session)=>s.id===input.sessionId&&s.metadata?.priceId===input.priceId&&matchesFreeCheckoutReservation(s,input.owner,true);
 const before=await input.retrieve(input.sessionId);
 if(!matches(before))return false;
 if(before.status==="open")await input.expire(input.sessionId);
 // A successful expiry response is not enough: re-read expanded line items
 // and all ownership/payment evidence before retiring the exact reservation.
 const after=await input.retrieve(input.sessionId);
 if(after.status!=="expired"||!matches(after))return false;
 return input.release(input.owner.userId,input.owner.attemptId);
}
