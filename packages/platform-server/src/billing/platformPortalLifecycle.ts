import { withValidPlatformStripeCustomer, type PlatformStripeCustomerDeps } from "./platformStripeCustomer";
/** Shared PLATFORM customer portal. The app owns its trusted return URL. */
export async function createPlatformBillingPortalSession(input: Readonly<{
  userId: string;
  returnUrl: string;
  customerDeps: PlatformStripeCustomerDeps;
  createSession: (customerId: string, returnUrl: string) => Promise<Readonly<{url: string}>>;
}>): Promise<Readonly<{url: string}>> {
  const u = new URL(input.returnUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Invalid billing portal return URL.");
  if (u.username || u.password || u.hash) throw new Error("Invalid billing portal return URL.");
  const portal = await withValidPlatformStripeCustomer({
    userId: input.userId,
    deps: input.customerDeps,
    operate: (customerId) => input.createSession(customerId, u.href),
  });
  if (!portal.url.startsWith("https://")) throw new Error("Stripe did not return a secure billing portal URL.");
  return {url: portal.url};
}

/** Shared live customer portal configuration. Both applications use the same
 * Stripe customer, so allowing changes in either portal would bypass Builder's
 * reviewed quote and settlement. No default-config fallback in live mode. */
export async function requireRestrictedLivePortalConfiguration(input:Readonly<{
  configurationId:string|undefined;
  retrieveConfiguration:(id:string)=>Promise<unknown>;
}>):Promise<string>{
  const fail=()=>{throw Error("PLATFORM_LIVE_PORTAL_CONFIGURATION_UNVERIFIED");};
  const id=input.configurationId;
  if(!id||!/^bpc_[A-Za-z0-9_]+$/.test(id))return fail();
  const value=await input.retrieveConfiguration(id);
  const row=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
  const config=row(value),features=row(config.features),update=row(features.subscription_update),cancel=row(features.subscription_cancel);
  if(config.object!=="billing_portal.configuration"||config.id!==id||config.active!==true||config.livemode!==true||
     update.enabled!==false||cancel.enabled!==true||cancel.mode!=="at_period_end"||cancel.proration_behavior!=="none"||
     row(features.payment_method_update).enabled!==true||row(features.invoice_history).enabled!==true||row(config.login_page).enabled!==false)return fail();
  return id;
}

/** Preserve the existing customer recovery service and return URL validation.
 * Pin live sessions to the just-verified configuration; test mode is unchanged. */
export async function createRestrictedPlatformPortalSession(input:Readonly<{
  customerId:string;returnUrl:string;secretKey:string|undefined;configurationId:string|undefined;
  retrieveConfiguration:(id:string)=>Promise<unknown>;
  createSession:(params:{customer:string;return_url:string;configuration?:string})=>Promise<unknown>;
}>):Promise<Readonly<{url:string}>>{
  const key=input.secretKey?.trim()??"";
  const live=key.startsWith("sk_live_")&&key.length>8;
  if(!live&&!(key.startsWith("sk_test_")&&key.length>8))throw Error("PLATFORM_PORTAL_MODE_UNVERIFIED");
  const configuration=live?await requireRestrictedLivePortalConfiguration(input):undefined;
  const value=await input.createSession({customer:input.customerId,return_url:input.returnUrl,...(configuration?{configuration}:{})});
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("PLATFORM_PORTAL_SESSION_UNVERIFIED");
  const result=value as Record<string,unknown>;
  if(result.livemode!==live||result.customer!==input.customerId||(live&&result.configuration!==configuration)||typeof result.url!=="string"||!result.url.startsWith("https://"))throw Error("PLATFORM_PORTAL_SESSION_UNVERIFIED");
  return {url:result.url};
}
