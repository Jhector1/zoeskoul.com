"use client";
import {useCallback,useEffect,useState} from "react";
import {formatCustomerCredits,customerPlanAccess,customerUsageUnits} from "./customerCreditDisplay";
import MediaCreditReservationGuide,{type MediaCreditGuide} from "./MediaCreditReservationGuide";
import type {FreeChatPresentation} from "@/lib/billing/v1FreeChatPresentation";
import {ZoeBuildSkeleton} from "@/components/builder/ZoeBuildSkeleton";

import {ZoeFileGlyph} from "@/components/builder/ZoeFileAction";

type LedgerActivity={kind:string;consumedDeltaUnits?:string;at:string};
type CreditLedgerSnapshot={unit:"ledger_unit";subscriptionAvailableUnits:string;
  purchasedAvailableUnits:string;reservedUnits:string;walletFrozen:boolean;
  freeAccountIssue?:"eligibility"|"funding"|"storage";freeAccount?:FreeChatPresentation;freeTextAccess?:{chat:boolean;website:boolean;edit:boolean}|null;
  creditTopUpsAvailable:boolean;activity:LedgerActivity[];mediaCreditGuide?:MediaCreditGuide|null;
  aiAccess:{canGenerateWithAi:boolean;canEditWithAi:boolean};
};
export default function AiCreditsPanel({locale,onAddCredits,onFreeAccount}:{locale:string;onAddCredits?:()=>void;onFreeAccount?:(value:FreeChatPresentation|null)=>void}){
  const [snapshot,setSnapshot]=useState<CreditLedgerSnapshot|null>(null);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(true);
  const reload=useCallback(async()=>{
    try{
      const response=await fetch("/api/billing/credits",{credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw new Error("Credit information is temporarily unavailable.");
      const data=await response.json() as CreditLedgerSnapshot;
      if(data.unit!=="ledger_unit")throw new Error("Credit units were not verified.");
      setSnapshot(data);onFreeAccount?.(data.freeAccount??null);setError("");
    }catch(cause){setSnapshot(null);onFreeAccount?.(null);setError(cause instanceof Error?cause.message:"Credit information unavailable.");}
    finally{setLoading(false);}
  },[onFreeAccount]);
  useEffect(()=>{void reload();const onFocus=()=>{if(document.visibilityState==="visible")void reload();};
    const timer=window.setInterval(onFocus,60000);window.addEventListener("focus",onFocus);window.addEventListener("zoebuild:credits-funded",onFocus);
    return ()=>{window.clearInterval(timer);window.removeEventListener("focus",onFocus);window.removeEventListener("zoebuild:credits-funded",onFocus);};},[reload]);
  const paidUnits=snapshot ? BigInt(snapshot.subscriptionAvailableUnits)+BigInt(snapshot.purchasedAvailableUnits) : 0n;
  const showFree=Boolean(snapshot?.freeAccount);
  const freeUnconfirmed=Boolean(snapshot?.freeAccountIssue);
  const access=snapshot?customerPlanAccess(snapshot):null;
  const usage=(snapshot?.activity??[]).flatMap(entry=>{
    const units=customerUsageUnits(entry);
    return units===null?[]:[{at:entry.at,units}];
  });
  return <section aria-labelledby="zoebuild-ai-credit-heading" className="min-w-0 space-y-1 border-t border-current/15">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="zoebuild-ai-credit-heading" className="flex items-center gap-1.5 text-sm font-medium"><ZoeFileGlyph name="coin"/> AI credits</h2>
      </div>
      <div className="flex items-center gap-2">{onAddCredits&&<button type="button" aria-haspopup="dialog" onClick={onAddCredits} className="inline-flex items-center gap-1 min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs font-normal transition-colors hover:bg-slate-500/5 motion-reduce:transition-none"><ZoeFileGlyph name="plus"/> Add credits</button>}<button type="button" onClick={()=>void reload()} className="inline-flex items-center gap-1 min-h-7 rounded-md border border-current/15 px-2 py-0.5 text-xs font-normal"><ZoeFileGlyph name="refresh"/> Refresh</button></div>
    </div>
    {loading&&!snapshot&&<div role="status" aria-label="Loading credits"><ZoeBuildSkeleton/></div>}
    {error&&<p role="status" className="rounded-md border border-amber-500/30 p-2 text-sm">{error}</p>}
    {snapshot&&<>
      <div>
        <div className="flex flex-wrap items-baseline gap-1">
          <span className="text-base font-normal tabular-nums">{showFree ? (snapshot.freeAccount?.availableUnits==null?"Unavailable":formatCustomerCredits(snapshot.freeAccount!.availableUnits!,locale)) : freeUnconfirmed&&paidUnits===0n?"Not confirmed":formatCustomerCredits(paidUnits.toString(),locale)}</span>
          <span className="text-xs opacity-70">{freeUnconfirmed?(paidUnits===0n?"Free allowance":"paid credits available"):"credits available"}</span>
        </div>
      </div>
      {freeUnconfirmed&&<div role="status" className="rounded-md border border-amber-500/30 p-2 text-xs">Free allowance not confirmed ({snapshot.freeAccountIssue} check). Your existing paid credits are preserved. <button type="button" className="underline" onClick={()=>window.location.reload()}>Retry account check</button></div>}
      {showFree&&snapshot.freeAccount?.expiresAt&&<p className="text-xs opacity-75">Monthly allowance renews {new Date(snapshot.freeAccount.expiresAt).toLocaleDateString(locale,{timeZone:"UTC"})}.</p>}
      <div className="grid gap-2 sm:grid-cols-2 text-sm">
        {!showFree&&<div className="border-t border-current/10 pt-2"><p className="opacity-65">Subscription credits</p><p className="mt-1 font-normal tabular-nums">{formatCustomerCredits(snapshot.subscriptionAvailableUnits,locale)} credits</p></div>}
        <div className="border-t border-current/10 pt-2"><p className="opacity-65">Purchased credits remaining</p><p className="mt-1 font-normal tabular-nums">{formatCustomerCredits(snapshot.purchasedAvailableUnits,locale)} credits</p></div>
      </div>
      {snapshot.walletFrozen&&<p role="alert" className="rounded-md border border-amber-500/30 bg-amber-500/5 p-2 text-sm">AI credit spending is temporarily restricted. Contact support before trying again.</p>}
      {access&&<div className="border-t border-current/10 pt-2 text-xs space-y-1" aria-label="Plan access">
        <div className="flex justify-between gap-2"><span>AI editing</span><span>{access.edit?"Included":"Unavailable"}</span></div>
        <div className="flex justify-between gap-2"><span>Project generation</span><span>{access.generate?"Included":"Unavailable"}</span></div>
        <p className="opacity-70">AI tasks require available credits.</p>
      </div>}
      {snapshot.mediaCreditGuide&&<MediaCreditReservationGuide guide={snapshot.mediaCreditGuide} locale={locale}/>}
      <details className="border-t border-current/10 pt-1 text-xs" aria-label="Recent credit usage">
        <summary className="cursor-pointer font-normal">Recent usage</summary>
        {!usage.length?<p className="mt-2 opacity-65">No recorded credit usage yet.</p>:
          <ul className="mt-2 space-y-2">{usage.map((entry,index)=><li key={`${entry.at}-${index}`} className="flex justify-between gap-2">
            <span className="opacity-75">AI usage · {new Date(entry.at).toLocaleDateString(locale)}</span>
            <span className="font-normal tabular-nums">{formatCustomerCredits(entry.units,locale)} credits</span>
          </li>)}</ul>}
      </details>
    </>}
  </section>;
}
