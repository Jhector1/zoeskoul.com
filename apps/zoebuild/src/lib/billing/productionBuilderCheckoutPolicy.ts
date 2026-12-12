import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import {assertBuilderV1DraftCheckoutBlocked} from "./builderV1DraftCheckout";
import type {ReviewedBuilderPackage} from "@zoeskoul/platform-server/billing/platformBuilderPlans";

type Env=Readonly<Record<string,string|undefined>>;
type Binding=Readonly<{priceId:string;revisionId:string;packageKey:string}>;
type LivePrice=Readonly<{id:string;active:boolean;livemode:boolean;currency:string;unit_amount:number|null;
  lookup_key?:string|null;metadata?:Readonly<Record<string,string>>|null;type:string;billing_scheme:string;
  recurring:Readonly<{interval:string;interval_count:number;usage_type:string}>|null}>;
const deny=():never=>{throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");};
/** Explicit operator publication of an immutable reviewed revision. A selection
 * alone never authorizes a charge: live DB, all price bindings, live provider
 * prices and compiled operational billing approval are checked by the caller. */
export function selectedLiveBuilderRevision(env:Env):string|null {
  const revision=env.ZOEBUILD_V1_LIVE_REVISION_ID;
  if(env.NODE_ENV!=="production"||!/^sk_live_[A-Za-z0-9_]+$/.test(env.LEARNOIR_STRIPE_SECRET_KEY??"")||
    !revision||!/^[a-f0-9]{64}$/.test(revision)||!resolveAuthorityPlatformIdentity(env))return null;
  return revision;
}
/** All three packages must agree, not just the price requested by the browser.
 * readReviewedBuilderCatalog has already verified the snapshot digest. The
 * provider adapter independently verifies each Stripe product allowlist entry. */
export function assertLiveBuilderCatalog(input:Readonly<{revisionId:string;plans:readonly ReviewedBuilderPackage[];
  bindings:readonly Binding[];prices:readonly LivePrice[]}>):void {
  const {revisionId,plans,bindings,prices}=input;
  if(!/^[a-f0-9]{64}$/.test(revisionId)||plans.length!==3||bindings.length!==3||prices.length!==3||
    new Set(plans.map(p=>p.key)).size!==3||new Set(plans.map(p=>p.priceId)).size!==3||
    !["basic","intermediate","advanced"].every(k=>plans.some(p=>p.key===k)))deny();
  for(const plan of plans){
    const matches=bindings.filter(b=>b.priceId===plan.priceId);
    const provider=prices.filter(p=>p.id===plan.priceId);
    if(matches.length!==1||matches[0]?.revisionId!==revisionId||matches[0]?.packageKey!==plan.key||provider.length!==1)deny();
    const price=provider[0]!;
    assertBuilderV1DraftCheckoutBlocked(price);
    if(price.active!==true||price.livemode!==true||price.type!=="recurring"||price.billing_scheme!=="per_unit"||
      price.recurring?.usage_type!=="licensed"||price.recurring.interval!=="month"||price.recurring.interval_count!==1||
      plan.interval!=="month"||plan.intervalCount!==1||plan.currency!==price.currency||
      !Number.isSafeInteger(plan.unitAmountMinor)||plan.unitAmountMinor<=0||price.unit_amount!==plan.unitAmountMinor)deny();
  }
}
