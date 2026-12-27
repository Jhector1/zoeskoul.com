"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import {formatBuilderBillingAmount} from "./formatBuilderBillingAmount";
import { ZoeBuildSkeleton } from "@/components/builder/ZoeBuildSkeleton";
import AiCreditsPanel from "./AiCreditsPanel";
import AiCreditPacksPanel from "./AiCreditPacksPanel";
import {
  builderFlowPassed,type BuilderBillingEvidence,
} from "@/lib/billing/platformBillingFlowEvidence";

import type {FreeChatPresentation} from "@/lib/billing/v1FreeChatPresentation";
import BuilderPackageCards, {type PackagePreview} from "./BuilderPackageCards";
import {freeCheckoutOfferFor,type BuilderFreeCheckoutOffer} from "@/lib/billing/v1FreeCheckoutUiPolicy";
import {trustedStripeCheckoutUrl} from "./customAiCreditTopUpPolicy";
import type {BuilderCapabilityRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
type Plans={checkoutAvailability?:"ready"|"temporarily_unavailable";freeOffer?:{monthlyUnits:string;storageBytes:string}|null;checkoutMode?:"test"|"live";capabilityPolicy?:BuilderCapabilityRevision|null;configured:boolean;packagePreview?:PackagePreview[]|null;freeCheckoutOffers?:BuilderFreeCheckoutOffer[]};
function safeStripeDestination(raw:string,expectedHost:"billing.stripe.com"){
  const link=new URL(raw);
  if(link.protocol!=="https:"||link.hostname!==expectedHost||link.username||link.password)
    throw new Error("Untrusted Stripe billing destination.");
  return link.href;
}

const summaryCard="min-w-0 space-y-1";
const actionButton="inline-flex min-h-9 items-center justify-center rounded-md px-2 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";

export default function BuilderBillingClient({locale,freeStatus:initialFreeStatus=null}:{locale:string;freeStatus?:FreeChatPresentation|null}){
  const [creditPurchaseOpen,setCreditPurchaseOpen]=useState(false);
  const [ledgerFreeStatus,setLedgerFreeStatus]=useState<FreeChatPresentation|null>(initialFreeStatus);
  const [plans,setPlans]=useState<Plans|null>(null);
  const [verification,setVerification]=useState<BuilderBillingEvidence|null>(null);
  const [verificationUnavailable,setVerificationUnavailable]=useState(false);
  const nextAutomaticRetryAt=useRef(0);
  const [plansError,setPlansError]=useState(false);
  const [refreshing,setRefreshing]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [returnState,setReturnState]=useState<"success"|"cancelled"|null>(null);
  const [returnedSession,setReturnedSession]=useState<string|null>(null);
  const flowCompleteRef=useRef(false);
  const refreshLock=useRef(false);
  const checkoutLock=useRef(false);
  const checkoutAttempt=useRef<{priceId:string;id:string}|null>(null);
  const [attemptPrice,setAttemptPrice]=useState<string|null>(null);
  const [checkoutMessage,setCheckoutMessage]=useState("");
  const [cancelMessage,setCancelMessage]=useState("");
  const cancellationLock=useRef(false);
  const [cancellationSubmitted,setCancellationSubmitted]=useState(false);

  const refresh=useCallback(async(sessionId:string|null,reloadPlans=true)=>{
    if(refreshLock.current||checkoutLock.current)return;
    refreshLock.current=true;
    setRefreshing(true);
    try{
      const verificationUrl=new URL("/api/billing/verification",window.location.origin);
      if(sessionId)verificationUrl.searchParams.set("session_id",sessionId);
      const [verificationResponse,planResponse]=await Promise.all([
        fetch(verificationUrl.href,{cache:"no-store",credentials:"same-origin"}),
        reloadPlans?fetch("/api/billing/plans",{cache:"no-store",credentials:"same-origin"}):Promise.resolve(null),
      ]);
      if(!verificationResponse.ok)throw new Error("Could not verify your subscription. Refresh billing to try again.");
      const evidence=await verificationResponse.json() as BuilderBillingEvidence;
      setVerification(evidence);
      setVerificationUnavailable(false);
      nextAutomaticRetryAt.current=0;
      flowCompleteRef.current=builderFlowPassed(evidence,evidence.mode==="live"?"live":"test")&&Boolean(evidence.currentPackageKey);
      if(planResponse){
        if(planResponse.ok){setPlans(await planResponse.json() as Plans);setPlansError(false);}
        else {setPlans({configured:false,packagePreview:null});setPlansError(true);}
      }
      setError("");
    }catch(cause){
      // Never continue displaying old Stripe evidence as CURRENT after failure.
      setVerificationUnavailable(true);
      nextAutomaticRetryAt.current=Date.now()+120_000;
      setError(cause instanceof Error?cause.message:"Billing verification unavailable.");
    }
    finally{refreshLock.current=false;setRefreshing(false);}
  },[]);

  useEffect(()=>{
    const query=new URLSearchParams(window.location.search);
    const checkout=query.get("checkout");
    const result=checkout==="success"||checkout==="cancelled"?checkout:null;
    const sessionId=result==="success"?query.get("session_id"):null;
    setReturnState(result);setReturnedSession(sessionId);
    void refresh(sessionId);
  },[refresh]);

  // The redirect does not prove payment. Recheck server evidence for up to one minute.
  useEffect(()=>{
    if(returnState!=="success")return;
    let polls=0;
    const interval=window.setInterval(()=>{
      if(flowCompleteRef.current||polls>=10){window.clearInterval(interval);return;}
      polls++;
      void refresh(returnedSession,false);
    },6000);
    return ()=>window.clearInterval(interval);
  },[returnState,returnedSession,refresh]);

  // Refresh live Stripe lifecycle evidence without user interaction.
  useEffect(()=>{
    const update=()=>{
      if(document.visibilityState==="visible"&&!busy&&Date.now()>=nextAutomaticRetryAt.current)
        void refresh(returnedSession,returnState!=="success"&&verification?.subscriptionActive!==true);
    };
    const timer=window.setInterval(update,30000);
    window.addEventListener("focus",update);
    return ()=>{window.clearInterval(timer);window.removeEventListener("focus",update);};
  },[refresh,returnedSession,busy,returnState,verification?.subscriptionActive]);

  const manageSubscription=async()=>{
    if(busy)return;
    setBusy(true);setError("");
    try{
      const response=await fetch("/api/billing/portal",{method:"POST",credentials:"same-origin",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({locale})});
      const data=await response.json() as {url?:string;error?:string};
      if(!response.ok||!data.url)throw new Error(data.error??"Billing management unavailable.");
      window.location.assign(safeStripeDestination(data.url,"billing.stripe.com"));
    }catch(cause){setError(cause instanceof Error?cause.message:"Billing management unavailable.");setBusy(false);}
  };

  const cancelImmediately=async()=>{
    const binding=verification?.immediateCancellationBinding;
    if(!binding||verificationUnavailable||busy||refreshing||cancellationLock.current||checkoutLock.current||refreshLock.current)return;
    if(!window.confirm("End your ZoeBuild subscription now? Paid benefits and unused subscription credits will end. No automatic refund will be issued. Existing projects and files are retained. Eligible Free access becomes available after reconciliation."))return;
    cancellationLock.current=true;checkoutLock.current=true;setBusy(true);setCancelMessage("");
    try{
      const response=await fetch("/api/billing/subscription/cancel",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({binding,confirm:true})});
      const data=await response.json();
      if(response.status===409&&(data.code==="BUILDER_CANCEL_REVIEW_STALE"||data.code==="BUILDER_CANCEL_BILLING_PENDING")){
        setCancelMessage(data.code==="BUILDER_CANCEL_BILLING_PENDING"?"Outstanding billing or a plan change needs reconciliation. Manage billing before cancelling immediately.":"Subscription changed. Refresh billing before reviewing cancellation again.");return;
      }
      if(response.status!==202||data.kind!=="awaiting_webhook")throw Error("UNKNOWN_OUTCOME");
      setCancellationSubmitted(true);
      setCancelMessage("Stripe confirmed cancellation. We are reconciling your Free access.");
      // Clear any historical checkout-success return and re-enter canonical Free activation.
      window.location.replace(window.location.pathname);
    }catch{setCancellationSubmitted(true);setCancelMessage("Cancellation outcome not confirmed. Refresh billing and check Stripe before submitting another request.");}
    finally{cancellationLock.current=false;checkoutLock.current=false;setBusy(false);}
  };

  const passed=!verificationUnavailable&&verification?builderFlowPassed(verification,verification.mode==="live"?"live":"test")&&Boolean(verification.currentPackageKey):false;
  const subscribed=!verificationUnavailable&&verification?.subscriptionActive===true;
  // Free is confirmed by the independently authenticated platform ledger,
  // not by Stripe availability. Known paid access or a checkout return still
  // supersedes Free presentation until reconciliation.
  const freeStatus=verification?.subscriptionActive===true||returnState==="success"?null:ledgerFreeStatus;
  const isLoading=!verification&&!verificationUnavailable;
  const offerFor=(key:BuilderFreeCheckoutOffer["key"])=>freeCheckoutOfferFor({offers:plans?.freeCheckoutOffers,key,
    verifiedMode:verification?.mode,offerMode:plans?.checkoutMode,subscriptionActive:subscribed,returnPending:returnState==="success",
    loading:isLoading||refreshing||!plans||cancellationSubmitted,unavailable:verificationUnavailable||plansError||plans?.checkoutAvailability==="temporarily_unavailable"});
  const freeCheckoutOffers=(["basic","intermediate","advanced"] as const).map(offerFor).filter((offer):offer is BuilderFreeCheckoutOffer=>offer!==null);
  const choosePackage=async(offer:BuilderFreeCheckoutOffer)=>{
    const authorized=offerFor(offer.key);
    if(!authorized||authorized.priceId!==offer.priceId||authorized.action!==offer.action||checkoutLock.current||refreshLock.current||busy)return;
    if(checkoutAttempt.current&&checkoutAttempt.current.priceId!==offer.priceId&&!offer.pendingAttemptId)return;
    if(authorized.pendingAttemptId!==offer.pendingAttemptId)return;
    checkoutLock.current=true;setBusy(true);setCheckoutMessage("");
    try{
      // One stable identity per attempted selection in this mounted page. The
      // shared server reservation gate owns cross-tab and reload recovery.
      if(checkoutAttempt.current&&(checkoutAttempt.current.priceId!==offer.priceId||
        (offer.action==="replace"&&checkoutAttempt.current.id===offer.pendingAttemptId)))checkoutAttempt.current=null;
      checkoutAttempt.current??={priceId:offer.priceId,id:crypto.randomUUID()};
      setAttemptPrice(offer.priceId);
      const response=await fetch("/api/billing/checkout",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({priceId:offer.priceId,checkoutAttemptId:checkoutAttempt.current.id,locale,
          ...(offer.action==="switch"?{replacePendingAttemptId:offer.pendingAttemptId}:{})})});
      const data=await response.json() as {url?:unknown;code?:string};
      if(!response.ok){
        if(response.status===409){setCheckoutMessage("Checkout needs verification. Refresh billing before retrying; do not pay again if payment was completed.");return;}
        throw Error("CHECKOUT_OUTCOME_UNCONFIRMED");
      }
      const destination=trustedStripeCheckoutUrl(data.url);
      if(!destination)throw Error("UNTRUSTED_CHECKOUT_URL");
      window.location.assign(destination);
      return;
    }catch{setCheckoutMessage("Checkout outcome not confirmed. Retry this same selection or refresh billing to check the existing attempt. Do not start another payment.");}
    finally{checkoutLock.current=false;setBusy(false);}
  };

  const pendingAttemptId=freeCheckoutOffers.find(o=>o.pendingAttemptId)?.pendingAttemptId;
  const cancelCheckout=async()=>{
    if(!pendingAttemptId||checkoutLock.current||refreshLock.current||busy)return;
    checkoutLock.current=true;setBusy(true);setCheckoutMessage("");
    try{
      const response=await fetch("/api/billing/checkout",{method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"cancel",checkoutAttemptId:pendingAttemptId})});
      const data=await response.json() as {cancelled?:boolean};
      if(!response.ok||data.cancelled!==true)throw Error("CHECKOUT_CANCEL_UNCONFIRMED");
      checkoutAttempt.current=null;setAttemptPrice(null);
      // Re-enter the billing page so the canonical Free activation can run.
      window.location.replace(window.location.pathname);
    }catch{setCheckoutMessage("Cancellation could not be confirmed. Refresh billing; do not pay again if payment was completed.");}
    finally{checkoutLock.current=false;setBusy(false);}
  };

  return <div className="mt-3 space-y-2 pb-4">

    {error&&<div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-sm">{error}</div>}

    {returnState==="success"&&<div role="status" className={`rounded-md border px-2 py-1.5 text-sm ${passed?"border-emerald-500/40 bg-emerald-500/10":"border-amber-500/40 bg-amber-500/10"}`}>
      <strong>{passed?"Stripe confirmed this subscription and its access.":"Returned from Stripe — verifying on the server."}</strong>
      <p className="mt-1 opacity-80">{passed?"The payment session, webhook, owned subscription, and subscription-backed AI grants all agree.":
        verification?.checkoutReturn==="paid_unreconciled"?"Your payment is confirmed. We are updating your subscription. Please do not pay again.":"A success redirect alone is not payment confirmation. We are checking the signed webhook and entitlement records."}</p>
    </div>}
    {returnState==="cancelled"&&<div role="status" className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-sm">
      Checkout was not completed here. Resume it, switch plans, or cancel the pending checkout when available.
    </div>}

    {pendingAttemptId&&<div role="status" className="rounded-md border border-current/15 p-2 text-xs flex flex-wrap gap-2 items-center">
      <span className="flex-1">An unpaid checkout is pending. You can resume, switch plans, or cancel it without a charge.</span>
      <button type="button" disabled={busy||refreshing} onClick={()=>void cancelCheckout()} className={`${actionButton} border border-current/20`}>Cancel checkout</button>
    </div>}
    {checkoutMessage&&<div role="alert" className="rounded-md border border-amber-500/30 px-2 py-1.5 text-xs">{checkoutMessage} <button type="button" className="underline" onClick={()=>window.location.reload()}>Refresh billing</button></div>}
    {plans?.checkoutAvailability==="temporarily_unavailable"&&!plansError&&!verificationUnavailable&&<div role="status" className="rounded-md border border-amber-500/30 px-2 py-1.5 text-xs">New subscriptions and plan changes are temporarily paused while AI service readiness is reviewed. Your existing subscription and credits are unchanged. <button type="button" disabled={refreshing} className="underline disabled:opacity-50" onClick={()=>void refresh(returnedSession)}>Refresh billing</button></div>}
    {subscribed&&!verification?.currentPackageKey&&<div role="status" className="rounded-md border border-amber-500/30 p-2 text-xs">
      Your Stripe subscription is active, but funded plan access could not be confirmed. Check payment and refund status in the billing portal. Do not pay twice.
      <button type="button" disabled={busy} onClick={manageSubscription} className={`${actionButton} ml-2 border border-current/20`}>Manage billing</button>
    </div>}
    {cancelMessage&&<div role="status" className="rounded-md border border-current/15 p-2 text-xs">{cancelMessage} <button type="button" disabled={busy||refreshing} onClick={()=>window.location.replace(window.location.pathname)} className="underline">Refresh billing</button></div>}
    <BuilderPackageCards subscriptionRecovery={subscribed&&!verification?.currentPackageKey} checkoutMode={plans?.checkoutMode} capabilityPolicy={plansError||verificationUnavailable?null:plans?.capabilityPolicy??null} freeCheckoutOffers={freeCheckoutOffers} checkoutBusy={busy} checkoutAttemptPrice={attemptPrice} onChoosePackage={choosePackage} onManageSubscription={manageSubscription} cancellationScheduled={Boolean(verification?.cancelAtPeriodEnd||verification?.cancellationDate)} locale={locale} freeOffer={plansError||verificationUnavailable?null:plans?.freeOffer??null} freeStatus={freeStatus} currentPackageKey={subscribed?verification?.currentPackageKey??verification?.subscriptionPackageKey??null:null} reviewEnabled={subscribed&&Boolean(verification?.currentPackageKey)&&Boolean(plans?.checkoutMode)&&verification?.mode===plans?.checkoutMode&&plans?.checkoutAvailability!=="temporarily_unavailable"&&!busy&&!cancellationSubmitted} preview={plans?.packagePreview??null} loading={!plans&&!plansError&&!verificationUnavailable} unavailable={plansError||verificationUnavailable}/>

    <AiCreditsPanel locale={locale} onAddCredits={returnState!=="success"||subscribed?()=>setCreditPurchaseOpen(true):undefined} onFreeAccount={setLedgerFreeStatus}/>
    {!freeStatus&&<section aria-labelledby="builder-plan-heading" className={summaryCard}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="builder-plan-heading" className="text-xs font-normal">Your subscription</h2>
          </div>
          <span className={`rounded px-1.5 py-0.5 text-xs font-normal ${subscribed?"bg-emerald-500/15 text-emerald-600 dark:text-emerald-300":"bg-slate-500/10"}`}>
            {verificationUnavailable?"Verification unavailable":isLoading?"Checking":subscribed?"Subscription active":"Not subscribed"}
          </span>
        </div>
        {verificationUnavailable?<div role="status" className="rounded-md border border-amber-500/30 p-2 text-xs">
          Subscription status unavailable. Do not subscribe again until verified.
          <button type="button" disabled={refreshing} onClick={()=>void refresh(returnedSession)} className={`${actionButton} ml-2 border border-current/20`}>Retry</button>
        </div>:isLoading?<div role="status" className="grid gap-2 border border-current/10 rounded-md p-2 text-xs"><ZoeBuildSkeleton /><span>Loading billing…</span></div>:
          subscribed?<div className="space-y-2.5">
            <div className="space-y-1 text-xs">
              <p className="opacity-75">Stripe status: {verification.subscriptionStatus??"active"}</p>
              {verification.currentPeriodEnd&&<p className="mt-1 text-sm opacity-75">Period ends: {new Date(verification.currentPeriodEnd).toLocaleDateString(locale)}</p>}
              {(verification.cancelAtPeriodEnd||verification.cancellationDate)&&<p className="mt-2 text-sm font-semibold text-amber-700 dark:text-amber-300">Cancellation scheduled by Stripe{verification.cancellationDate?` for ${new Date(verification.cancellationDate).toLocaleDateString(locale)}`:" at period end"}. No future renewal is shown.</p>}
              {verification.nextBillingDate&&verification.nextBillingAmountMinor!==null&&verification.nextBillingAmountMinor!==undefined&&verification.nextBillingCurrency&&<p className="mt-1 text-sm opacity-75">Estimated next payment: {formatBuilderBillingAmount(locale,verification.nextBillingCurrency,verification.nextBillingAmountMinor)} on {new Date(verification.nextBillingDate).toLocaleDateString(locale)}</p>}
              {!verification.cancelAtPeriodEnd&&!verification.nextBillingDate&&<p className="mt-1 text-xs opacity-65">Next invoice unavailable. Check the billing portal.</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={manageSubscription} className={`${actionButton} border border-current/20`}>
                Manage billing <span aria-hidden="true" className="ml-2">↗</span>
              </button>
              <button type="button" disabled={busy} onClick={manageSubscription} className={`${actionButton} border border-current/20`}>
                {verification.cancelAtPeriodEnd||verification.cancellationDate?"Manage scheduled cancellation":"Cancel at period end"}
              </button>
              {verification.immediateCancellationBinding&&<button type="button" disabled={busy||refreshing||cancellationSubmitted} onClick={()=>void cancelImmediately()} className={`${actionButton} border border-current/20`}>Cancel immediately</button>}
            </div>
            <p className="text-xs opacity-75">Cancelling at period end keeps verified paid benefits until expiration. Immediate cancellation ends paid benefits without an automatic refund. Existing files are retained.</p>
          </div>:null}
        <details className="text-xs leading-relaxed opacity-75" aria-label="Builder plan benefits and limitations">
          <summary className="cursor-pointer text-xs font-normal opacity-100">Subscription details</summary>
          <div className="mt-2 space-y-2">
            <p>Your subscription determines which features and monthly allowances are included.</p>
            <p>AI usage consumes credits. Additional credits can be purchased when available.</p>
            <p>Payments accepted by your published websites are separate from your ZoeBuild subscription.</p>
          </div>
        </details>
    </section>}
    {(returnState!=="success"||subscribed)&&<AiCreditPacksPanel locale={locale} open={creditPurchaseOpen} onOpen={()=>setCreditPurchaseOpen(true)} onDismiss={()=>setCreditPurchaseOpen(false)}/>}
  </div>;
}
