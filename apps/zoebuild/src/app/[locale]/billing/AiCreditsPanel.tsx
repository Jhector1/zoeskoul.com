"use client";
import {useCallback,useEffect,useState} from "react";
import {formatCustomerCredits} from "./customerCreditDisplay";
import MediaCreditReservationGuide,{type MediaCreditGuide} from "./MediaCreditReservationGuide";
import {ZoeBuildSkeleton} from "@/components/builder/ZoeBuildSkeleton";

type LedgerActivity={kind:string;availableDeltaUnits:string;reservedDeltaUnits:string;at:string};
type CreditLedgerSnapshot={unit:"ledger_unit";subscriptionAvailableUnits:string;
  purchasedAvailableUnits:string;reservedUnits:string;walletFrozen:boolean;
  meteringStatus:"not_activated"|"activation_incomplete"|"required";
  freeAccount?:{kind:"active"|"eligible";availableUnits:string|null;expiresAt?:string};freeTextAccess?:{chat:boolean;website:boolean;edit:boolean};
  creditTopUpsAvailable:false;activity:LedgerActivity[];mediaCreditGuide?:MediaCreditGuide|null;
  aiAccess:{canGenerateWithAi:boolean;canEditWithAi:boolean};
  localTextAcceptance?:{state:"ready"|"blocked";funding:"free"|"paid";freeAvailableUnits:string|null;chat:boolean;website:boolean;edit:boolean};
  billingReviews:{modelProfilesRegistered:boolean;operationalApprovalsRegistered:boolean};};
const number=(units:string)=>{try{return BigInt(units).toLocaleString("en-US");}catch{return "Unavailable";}};
export default function AiCreditsPanel({locale,onAddCredits}:{locale:string;onAddCredits?:()=>void}){
  const [snapshot,setSnapshot]=useState<CreditLedgerSnapshot|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const reload=useCallback(async()=>{
    try{
      const response=await fetch("/api/billing/credits",{credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw new Error("Credit information is temporarily unavailable.");
      const data=await response.json() as CreditLedgerSnapshot;
      if(data.unit!=="ledger_unit")throw new Error("Credit units were not verified.");
      setSnapshot(data);setError("");
    }catch(cause){setSnapshot(null);setError(cause instanceof Error?cause.message:"Credit information unavailable.");}
    finally{setLoading(false);}
  },[]);
  useEffect(()=>{void reload();const onFocus=()=>{if(document.visibilityState==="visible")void reload();};
    const timer=window.setInterval(onFocus,60000);window.addEventListener("focus",onFocus);
    return ()=>{window.clearInterval(timer);window.removeEventListener("focus",onFocus);};},[reload]);
  const paidUnits=snapshot ? BigInt(snapshot.subscriptionAvailableUnits)+BigInt(snapshot.purchasedAvailableUnits) : 0n;
  const showFree=Boolean(snapshot?.freeAccount);
  return <section aria-labelledby="zoebuild-ai-credit-heading" className="min-w-0 space-y-1 border-t border-current/15">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="zoebuild-ai-credit-heading" className="text-xs font-normal">AI credits</h2>
      </div>
      <div className="flex items-center gap-2">{onAddCredits&&<button type="button" aria-haspopup="dialog" onClick={onAddCredits} className="min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs font-normal transition-colors hover:bg-slate-500/5 motion-reduce:transition-none">Add credits</button>}<button type="button" onClick={()=>void reload()} className="min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs font-normal">Refresh</button></div>
    </div>
    {loading&&!snapshot&&<div role="status" aria-label="Loading credits"><ZoeBuildSkeleton/></div>}
    {error&&<p role="status" className="rounded-md border border-amber-500/30 p-2 text-sm">{error}</p>}
    {snapshot&&<>
      <div>
        <div className="flex flex-wrap items-baseline gap-1">
          <span className="text-base font-normal tabular-nums">{showFree ? (snapshot.freeAccount?.availableUnits==null?"Unavailable":formatCustomerCredits(snapshot.freeAccount!.availableUnits!,locale)) : formatCustomerCredits(paidUnits.toString(),locale)}</span>
          <span className="text-xs opacity-70">credits available</span>
        </div>
      </div>
      {showFree&&snapshot.freeAccount?.expiresAt&&<p className="text-xs opacity-75">Monthly allowance renews {new Date(snapshot.freeAccount.expiresAt).toLocaleDateString(locale,{timeZone:"UTC"})}. Purchased credits are separate.</p>}
      <p className="text-xs opacity-75">AI tasks may reserve estimated credits before starting and settle against measured usage.</p>
      <p className="text-xs opacity-75">{snapshot.localTextAcceptance ? (snapshot.localTextAcceptance.state==="ready"?"Local text setup ready":"Local text setup unavailable")+" · Production approval pending" : <>{!(snapshot.freeTextAccess?.chat||snapshot.freeTextAccess?.website||snapshot.freeTextAccess?.edit||snapshot.aiAccess.canGenerateWithAi||snapshot.aiAccess.canEditWithAi)?"AI access inactive · ":""}{snapshot.meteringStatus==="not_activated"?"Metering inactive":snapshot.billingReviews.operationalApprovalsRegistered?"Metered AI":"AI spending setup incomplete"}</>}</p>
      {snapshot.walletFrozen&&<p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-sm">AI credit spending is temporarily restricted. Contact support before trying again.</p>}
      {snapshot.mediaCreditGuide&&<MediaCreditReservationGuide guide={snapshot.mediaCreditGuide} locale={locale}/>}
      <details className="border-t border-current/10 pt-1 text-xs" aria-label="Credit activity and account details">
        <summary className="cursor-pointer font-normal">Activity & access details</summary>
        <div className="mt-2 space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-2 text-sm">
            <div className="border-t border-current/10 pt-2"><p className="opacity-65">Purchased</p><p className="mt-1 text-sm font-normal tabular-nums">{formatCustomerCredits(snapshot.purchasedAvailableUnits,locale)} <span className="text-xs font-normal opacity-60">credits</span></p></div>
            <div className="border-t border-current/10 pt-2"><p className="opacity-65">Subscription credits</p><p className="mt-1 text-sm font-normal tabular-nums">{formatCustomerCredits(snapshot.subscriptionAvailableUnits,locale)} <span className="text-xs font-normal opacity-60">credits</span></p></div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs opacity-70">
            <span>Reserved paid credits for unfinished AI work</span>
            <strong className="tabular-nums">{formatCustomerCredits(snapshot.reservedUnits,locale)} credits</strong>
          </div>
            <details className="mt-2 text-xs opacity-70">
              <summary className="cursor-pointer">View exact ledger units</summary>
              <p className="mt-1">{number((BigInt(snapshot.subscriptionAvailableUnits)+BigInt(snapshot.purchasedAvailableUnits)).toString())} paid ledger units. This is not a cash balance or a promise of a fixed number of AI requests.</p>
            </details>

          <div>
            <h4 className="font-medium">Recent credit activity</h4>
            {!snapshot.activity.length?<p className="mt-1 text-sm opacity-65">No recorded credit activity yet.</p>:
              <ul className="mt-2 space-y-2">{snapshot.activity.map((entry,index)=><li key={`${entry.at}-${index}`} className="flex justify-between gap-2 text-xs">
                <span className="opacity-75">{entry.kind} · {new Date(entry.at).toLocaleDateString(locale)}</span>
                <span className="font-normal tabular-nums">{number(entry.availableDeltaUnits)} ledger units</span>
              </li>)}</ul>}
          </div>
          <div className="border-t border-current/10 pt-2 text-xs leading-relaxed opacity-75">
            <p>Account grants — AI editing access: <strong>{snapshot.aiAccess.canEditWithAi?"Active":"Not active"}</strong> · Project generation: <strong>{snapshot.aiAccess.canGenerateWithAi?"Active":"Not active"}</strong></p>
            {snapshot.localTextAcceptance && <p className="mt-2">Local text admission: chat {snapshot.localTextAcceptance.chat?"eligible":"unavailable"} · planning {snapshot.localTextAcceptance.website?"eligible":"unavailable"} · editing {snapshot.localTextAcceptance.edit?"eligible":"unavailable"}. Individual requests still require project authorization, available credits and provider success. Media pricing approval remains separate.</p>}
            <p className="mt-2">Reviewed model billing profiles: {snapshot.billingReviews.modelProfilesRegistered?"Registered":"Not registered"} · Operational approvals: {snapshot.billingReviews.operationalApprovalsRegistered?"Registered":"Not registered"}</p>
            <p className="mt-2">{snapshot.meteringStatus==="not_activated"?"AI credit spending is not yet activated; editing access does not require purchasing credits.":"AI credit enforcement is configured. Each request must pass current access and billing checks."}</p>
            <p className="mt-2">Subscriptions grant feature access; credits pay for approved metered AI usage. Credits do not unlock Pro features, and available credits do not authorize an unapproved paid AI operation.</p>
          </div>
        </div>
      </details>
    </>}
  </section>;
}
