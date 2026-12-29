import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
export {assertLiveBuilderCatalog} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
type Env=Readonly<Record<string,string|undefined>>;
export function liveBuilderCheckoutConfigured(env:Env):boolean {
  return (env.ZOEBUILD_BILLING_ENVIRONMENT===undefined||env.ZOEBUILD_BILLING_ENVIRONMENT==="production")&&env.NODE_ENV==="production"&&/^sk_live_[A-Za-z0-9_]+$/.test(env.LEARNOIR_STRIPE_SECRET_KEY??"")&&Boolean(resolveAuthorityPlatformIdentity(env));
}
/** Initial release bootstrap only. The verified DB head takes precedence. */
export function selectedLiveBuilderRevision(env:Env):string|null {
  const revision=env.ZOEBUILD_V1_LIVE_REVISION_ID;
  return liveBuilderCheckoutConfigured(env)&&revision&&/^[a-f0-9]{64}$/.test(revision)?revision:null;
}
