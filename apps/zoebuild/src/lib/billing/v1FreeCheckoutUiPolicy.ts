import type {BuilderCurrentPackageKey} from "./platformBillingFlowEvidence";
export type BuilderFreeCheckoutOffer=Readonly<{key:BuilderCurrentPackageKey;priceId:string;action:"choose"|"resume"|"replace"|"switch";pendingAttemptId?:string}>;

type SessionEvidence=Readonly<{livemode:boolean;mode:string|null;status:string|null;payment_status:string;subscription:unknown;customer:string|{id:string}|null;client_reference_id:string|null;metadata:Readonly<Record<string,string>>|null;line_items?:Readonly<{has_more:boolean;data:readonly Readonly<{price?:Readonly<{id:string}>|null;quantity?:number|null}>[]}>|null}>;
/** Presentation only: no age-based release, no customer reset, no inference from missing sessions. */
export function matchesFreeCheckoutReservation(session:SessionEvidence,owner:Readonly<{userId:string;customerId:string;attemptId:string}>,expectedLivemode=false):boolean {
 const customer=typeof session.customer==="string"?session.customer:session.customer?.id;
 const meta=session.metadata;
 const items=session.line_items;
 return session.livemode===expectedLivemode&&session.mode==="subscription"&&(session.status==="open"||session.status==="expired")&&session.payment_status==="unpaid"&&!session.subscription&&customer===owner.customerId&&session.client_reference_id===owner.userId&&meta?.userId===owner.userId&&meta.checkoutAttemptId===owner.attemptId&&meta.billingProduct==="builder_ai"&&meta.useTrial==="false"&&/^price_[A-Za-z0-9_]+$/.test(meta.priceId??"")&&items?.has_more===false&&items.data.length===1&&items.data[0]?.price?.id===meta.priceId&&items.data[0]?.quantity===1;
}

/** Only the current mode-matched server-projected offer may start Checkout. */
export function freeCheckoutOfferFor(input:Readonly<{offers:readonly BuilderFreeCheckoutOffer[]|null|undefined;key:BuilderCurrentPackageKey;verifiedMode:"test"|"live"|"missing"|undefined;offerMode:"test"|"live"|undefined;subscriptionActive:boolean;returnPending:boolean;loading:boolean;unavailable:boolean}>):BuilderFreeCheckoutOffer|null {
 if(!input.offerMode||input.verifiedMode!==input.offerMode||input.subscriptionActive||input.returnPending||input.loading||input.unavailable)return null;
 const matches=input.offers?.filter(o=>o.key===input.key)??[];
 const offer=matches[0];
 return matches.length===1&&offer&&/^price_[A-Za-z0-9_]+$/.test(offer.priceId)&&["choose","resume","replace","switch"].includes(offer.action)&&
   (offer.action!=="switch"||Boolean(offer.pendingAttemptId))?offer:null;
}
