"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {formatBuilderBillingAmount} from "./formatBuilderBillingAmount";
import {formatPackCreditValue} from "./customerCreditDisplay";
import {ZoeBuildSkeleton} from "@/components/builder/ZoeBuildSkeleton";
import ZoeProjectPopup from "@/components/builder/ZoeProjectPopup";
import {inspectPendingCustomCreditCheckout} from "./customAiCreditTopUpPolicy";
import CustomAiCreditTopUp from "./CustomAiCreditTopUp";
import {
  creditCatalogAvailabilityMessage,getOrCreateCreditCheckoutAttempt,parseAiCreditCatalog,
  type AiCreditCatalog,type AiCreditPack,
} from "./aiCreditPurchasePolicy";

export default function AiCreditPacksPanel({locale,open,onOpen,onDismiss}:{locale:string;open:boolean;onOpen:()=>void;onDismiss:()=>void}){
  const [catalog,setCatalog]=useState<AiCreditCatalog|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [liveAcknowledged,setLiveAcknowledged]=useState(false);
  const [selectedPriceId,setSelectedPriceId]=useState<string|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const inFlight=useRef(false);
  const onOpenRef=useRef(onOpen);
  useEffect(()=>{onOpenRef.current=onOpen;},[onOpen]);
  const [customBusy,setCustomBusy]=useState(false);
  // Clear the Stripe return message only after the child has verified the
  // checkout state with the authenticated billing authority. Keep other query
  // parameters and the Next.js history state intact.
  const onCheckoutReconciled=useCallback((resolution:"no-pending"|"verified")=>{
    const current=new URL(window.location.href);
    const marker=current.searchParams.get("credits");
    // With no local checkout identity we can retire an obsolete CANCEL return
    // notice, but we cannot infer that a SUCCESS redirect was fulfilled.
    if(resolution==="no-pending"&&marker==="success")return;
    setNotice("");
    if(marker==="success"||marker==="cancelled"){
      current.searchParams.delete("credits");
      window.history.replaceState(window.history.state,"",current.pathname+current.search+current.hash);
    }
  },[]);
  const loadCatalog=useCallback(async()=>{
    setLoading(true);setCatalog(null);setError("");setLiveAcknowledged(false);
    try{
      const response=await fetch("/api/billing/credit-packs",{credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw Error(response.status===401?"Your session expired. Sign in again to check credit purchases.":"Credit-pack catalog unavailable.");
      const next=parseAiCreditCatalog(await response.json() as unknown);
      setCatalog(next);
      setSelectedPriceId(previous=>next.packs.some(pack=>pack.priceId===previous)?previous:
        [...next.packs].sort((a,b)=>a.amountUsdMinor-b.amountUsdMinor)[0]?.priceId??null);
    }catch(cause){setCatalog(null);setError(cause instanceof Error?cause.message:"Credit-pack catalog unavailable.");}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{
    const query=new URLSearchParams(window.location.search);
    if(query.get("credits")==="success")setNotice("Your payment is being confirmed. Your credits will appear here once it is complete.");
    if(query.get("credits")==="cancelled")setNotice("You left checkout. We’ll check if that payment is still open so you can finish it safely.");
    // Returning from checkout or reopening billing with an unresolved attempt
    // must expose recovery even before a customer clicks Add credits.
    let recoveryPending=true;
    try{recoveryPending=inspectPendingCustomCreditCheckout({storage:sessionStorage,now:Date.now()}).kind!=="none";}catch{/* fail closed; recovery UI handles unavailable storage */}
    if(query.get("credits")==="success"||query.get("credits")==="cancelled"||recoveryPending)onOpenRef.current();
    const openFromHash=()=>{
      const current=new URL(window.location.href);
      if(current.hash!=="#zoebuild-credit-buy-heading")return;
      onOpenRef.current();
      window.history.replaceState(window.history.state,"",current.pathname+current.search);
    };
    openFromHash();
    window.addEventListener("hashchange",openFromHash);
    void loadCatalog();
    const refreshOnFocus=()=>{if(document.visibilityState==="visible"&&!inFlight.current)void loadCatalog();};
    window.addEventListener("focus",refreshOnFocus);
    return ()=>{window.removeEventListener("focus",refreshOnFocus);window.removeEventListener("hashchange",openFromHash);};
  },[loadCatalog]);
  async function purchase(pack:AiCreditPack){
    if(inFlight.current||!catalog?.available||catalog.mode==="off"||
      !catalog.packs.some(p=>p.priceId===pack.priceId))return;
    if(catalog.mode==="live"&&!liveAcknowledged){setError("Acknowledge the real payment before continuing.");return;}
    inFlight.current=true;setBusy(true);setError("");
    try{
      const id=getOrCreateCreditCheckoutAttempt({storage:sessionStorage,mode:catalog.mode,
        priceId:pack.priceId,now:Date.now(),createUuid:()=>crypto.randomUUID()});
      const response=await fetch("/api/billing/credit-packs/checkout",{
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({priceId:pack.priceId,checkoutAttemptId:id}),signal:AbortSignal.timeout(25000),
      });
      const data=await response.json() as {url?:string;code?:string};
      if(!response.ok||!data.url)throw Error(data.code??"Credit-pack checkout unavailable.");
      const target=new URL(data.url);
      if(target.protocol!=="https:"||target.hostname!=="checkout.stripe.com"||target.username||target.password)
        throw Error("Untrusted Stripe checkout URL.");
      window.location.assign(target.href);
    }catch(cause){setError(cause instanceof Error?cause.message:"Credit-pack checkout unavailable.");}
    finally{inFlight.current=false;setBusy(false);}
  }
  const selectedPack=catalog?.packs.find(pack=>pack.priceId===selectedPriceId);
  const live=catalog?.mode==="live";
  const test=catalog?.mode==="sandbox-only";
  const hasTestOffer=Boolean(test&&catalog?.available);
  return <ZoeProjectPopup open={open} title="Add credits" onDismiss={onDismiss} busy={busy||customBusy} keepMounted>
    <section className="min-w-0 space-y-2 text-xs">
    <p className="text-xs opacity-70">One-time payment · No renewal</p>

    {notice&&<p role="status" className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-xs">{notice}</p>}
    {error&&<div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-500/30 bg-red-500/5 p-2 text-xs">
      <span>{error}</span>
      <button type="button" disabled={loading||busy} onClick={()=>void loadCatalog()}
        className="min-h-8 rounded-md border border-current/20 px-2 py-1.5 text-xs font-medium disabled:opacity-50">Try again</button>
    </div>}
    {loading&&<div role="status" aria-label="Loading credit options" className="mt-2"><ZoeBuildSkeleton/></div>}

    {!loading&&catalog&&<>
      {test&&<div role="status" className="mt-1 inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-xs font-normal text-amber-800 dark:text-amber-200">
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500"/>Stripe test mode · No real charge
      </div>}
      {live&&<p role="status" className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs font-medium">Stripe live mode · A confirmed purchase initiates a real charge.</p>}
      {!catalog.available&&<p role="status" className="mt-2 rounded-md border border-current/10 bg-slate-500/5 p-2 text-xs opacity-75">{creditCatalogAvailabilityMessage(catalog.mode)}</p>}

      {<div className="mt-1 w-full">
        <CustomAiCreditTopUp locale={locale} enabled={catalog.mode!=="live"&&Boolean(hasTestOffer)&&!busy}
          onCheckoutReconciled={onCheckoutReconciled} onBusyChange={setCustomBusy}/>
      </div>}

      {live&&catalog.available&&<fieldset disabled={busy||customBusy} className="mt-2 min-w-0 space-y-3">
        <legend className="text-xs font-medium">Choose amount</legend>
        <div className="grid grid-cols-2 gap-2">
          {[...catalog.packs].sort((a,b)=>a.amountUsdMinor-b.amountUsdMinor).map(pack=><label key={pack.priceId}
            className={`flex cursor-pointer items-center gap-2 rounded-md border p-3 focus-within:ring-2 focus-within:ring-emerald-600/50 ${selectedPriceId===pack.priceId?"border-emerald-600 bg-emerald-500/10":"border-current/15"}`}>
            <input type="radio" name="credit-pack-price" checked={selectedPriceId===pack.priceId}
              onChange={()=>{setSelectedPriceId(pack.priceId);setLiveAcknowledged(false);}} className="accent-emerald-700"/>
            <span><span className="block font-semibold tabular-nums">{formatBuilderBillingAmount(locale,"USD",pack.amountUsdMinor)}</span>
              <span className="mt-1 block opacity-75">{formatPackCreditValue(pack.creditUnits,locale)}</span></span>
          </label>)}
        </div>
        {selectedPack&&<div className="space-y-2 rounded-md border border-current/15 p-3">
          <p className="font-medium">Payment method &amp; billing address</p>
          <p className="opacity-75">At secure checkout, use your eligible saved card or enter a new one. Review or change your billing address before paying. Your subscription will not change.</p>
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" checked={liveAcknowledged} onChange={event=>setLiveAcknowledged(event.target.checked)} className="mt-0.5 accent-emerald-700"/>
            <span>I authorize a real payment of {formatBuilderBillingAmount(locale,"USD",selectedPack.amountUsdMinor)} for {formatPackCreditValue(selectedPack.creditUnits,locale)}, separate from my subscription.</span>
          </label>
        </div>}
        <button type="button" disabled={busy||customBusy||!liveAcknowledged||!selectedPack}
          onClick={()=>{if(selectedPack)void purchase(selectedPack);}}
          className="min-h-10 w-full rounded-md bg-emerald-700 px-3 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-50">
          {busy?"Opening secure checkout…":selectedPack?`Continue · ${formatBuilderBillingAmount(locale,"USD",selectedPack.amountUsdMinor)}`:"Continue to checkout"}
        </button>
      </fieldset>}
    </>}

    <details className="mt-1 border-t border-current/10 pt-1 text-xs leading-relaxed opacity-70">
      <summary className="cursor-pointer font-normal">How do credit purchases work?</summary>
      <p className="mt-2">Credit purchases are one-time payments. We check payment status and add credits automatically. If you have a payment in progress, you can finish it safely before starting another.</p>
    </details>
    </section>
  </ZoeProjectPopup>;
}
