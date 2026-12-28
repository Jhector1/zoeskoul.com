"use client";
import {ZoeFileGlyph} from "@/components/builder/ZoeFileAction";
import {useEffect,useRef,useState} from "react";
import type {FreeChatPresentation} from "@/lib/billing/v1FreeChatPresentation";
import type {PlanChangeReview,PlanChangeTarget,ScheduleStatus} from "@/lib/billing/v1PlanChangeReview";
import {ZoeBuildSkeleton} from "@/components/builder/ZoeBuildSkeleton";
import {formatBuilderBillingAmount} from "./formatBuilderBillingAmount";
import {formatCustomerCredits} from "./customerCreditDisplay";
import {formatNativeStorageBytes} from "@/lib/billing/nativeStorageDisplay";
import type {BuilderCurrentPackageKey} from "@/lib/billing/platformBillingFlowEvidence";
import type {BuilderCapabilityRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {BUILDER_PLAN_FEATURE_ROWS} from "@zoeskoul/platform-server/billing/platformCapabilityVocabulary";
import {packageCapabilityDisplay} from "./packageCapabilityDisplay";
import {verifiedHostedStripeInvoiceUrl} from "@zoeskoul/platform-server/billing/platformBillingRequest";
import type {BuilderFreeCheckoutOffer} from "@/lib/billing/v1FreeCheckoutUiPolicy";

const packages=[{key:"basic",label:"Basic"},{key:"intermediate",label:"Intermediate"},{key:"advanced",label:"Advanced"}] as const;
const displayPackages=[{key:"free",label:"Free"},...packages] as const;
export type PackagePreview={key:typeof packages[number]["key"];state:"draft"|"published";currency:string;unitAmountMinor:number;monthlyCredits:string;nativeStorageBytes:string;features:readonly string[]};
export default function BuilderPackageCards({locale,checkoutMode,capabilityPolicy=null,preview,loading,unavailable,currentPackageKey=null,reviewEnabled=false,freeOffer=null,freeStatus=null,freeCheckoutOffers=[],checkoutBusy=false,checkoutAttemptPrice=null,onChoosePackage,onManageSubscription,cancellationScheduled=false,subscriptionRecovery=false}:{locale:string;checkoutMode?:"test"|"live";capabilityPolicy?:BuilderCapabilityRevision|null;preview:readonly PackagePreview[]|null;loading:boolean;unavailable:boolean;currentPackageKey?:BuilderCurrentPackageKey|null;reviewEnabled?:boolean;freeOffer?:{monthlyUnits:string;storageBytes:string}|null;freeStatus?:FreeChatPresentation|null;freeCheckoutOffers?:readonly BuilderFreeCheckoutOffer[];checkoutBusy?:boolean;checkoutAttemptPrice?:string|null;onChoosePackage?:(offer:BuilderFreeCheckoutOffer)=>Promise<void>;onManageSubscription?:()=>Promise<void>;cancellationScheduled?:boolean;subscriptionRecovery?:boolean}){
 const [schedule,setSchedule]=useState<ScheduleStatus|null>(null);
 const [scheduleUnavailable,setScheduleUnavailable]=useState(false);
 const [confirmationStatus,setConfirmationStatus]=useState("");
 useEffect(()=>{
  let active=true;setSchedule(null);setScheduleUnavailable(false);
  if(reviewEnabled&&currentPackageKey){
   void (async()=>{try{
    const response=await fetch("/api/billing/plan-change/schedule",{credentials:"same-origin",cache:"no-store"});
    if(!response.ok)throw Error("SCHEDULE_UNAVAILABLE");
    const data=await response.json() as ScheduleStatus;
    if(data.kind!=="none"){
     if(data.current!==currentPackageKey)throw Error("SCHEDULE_UNVERIFIED");
     if(data.kind==="scheduled"){
      if(!packages.some(p=>p.key===data.target)||data.currency!=="usd"||!Number.isSafeInteger(data.nextAmountMinor)||data.nextAmountMinor<=0||!Number.isFinite(Date.parse(data.effectiveAt)))throw Error("SCHEDULE_UNVERIFIED");
     }else if(data.kind==="cancellation_scheduled"){
      if(!Number.isFinite(Date.parse(data.effectiveAt)))throw Error("SCHEDULE_UNVERIFIED");
     }else if(data.kind==="pending_payment"){
      if(packages.findIndex(p=>p.key===data.target)<=packages.findIndex(p=>p.key===data.current)||data.currency!=="usd"||!Number.isSafeInteger(data.amountMinor)||data.amountMinor<=0||!(Date.parse(data.expiresAt)>Date.now())||!verifiedHostedStripeInvoiceUrl(data.paymentUrl))throw Error("SCHEDULE_UNVERIFIED");
     }else throw Error("SCHEDULE_UNVERIFIED");
    }
    if(active)setSchedule(data);
   }catch{if(active)setScheduleUnavailable(true);}})();
  }
  return ()=>{active=false;};
 },[reviewEnabled,currentPackageKey,cancellationScheduled,confirmationStatus]);
 const [review,setReview]=useState<PlanChangeReview|null>(null);
 const [pending,setPending]=useState<PlanChangeTarget|null>(null);
 const [reviewError,setReviewError]=useState("");
 const [confirming,setConfirming]=useState(false);
 const confirmationLock=useRef(false);
 const reviewDialogRef=useRef<HTMLDialogElement>(null);
 const reviewTriggerRef=useRef<HTMLButtonElement|null>(null);
 const openReview=async(target:PlanChangeTarget,trigger:HTMLButtonElement)=>{
  if(pending||confirmationLock.current||!reviewEnabled||!currentPackageKey||schedule?.kind!=="none")return;
  reviewTriggerRef.current=trigger;
  setPending(target);setReview(null);setReviewError("");
  try{
   const response=await fetch(`/api/billing/plan-change/review?target=${encodeURIComponent(target)}`,{credentials:"same-origin",cache:"no-store"});
   if(!response.ok)throw Error("Plan change review is unavailable. No subscription was changed.");
   const data=await response.json() as PlanChangeReview;
   if(data.current!==currentPackageKey||data.target!==target||typeof data.confirmationEnabled!=="boolean"||(data.confirmationEnabled&&!(data.direction==="upgrade"?Boolean(data.upgradeProration)&&data.blocker==="UPGRADE_CONFIRMATION_READY":data.direction==="downgrade"&&data.target!=="free"&&data.blocker==="DOWNGRADE_CONFIRMATION_READY")))throw Error("Plan change review could not be verified.");
   setReview(data);
  }catch(error){setReviewError(error instanceof Error?error.message:"Plan change review unavailable.");}
  finally{setPending(null);}
 };
 const confirmChange=async()=>{
  if(confirmationLock.current||!reviewEnabled||schedule?.kind!=="none"||!review?.confirmationEnabled||review.current!==currentPackageKey)return;
  if(review.direction==="upgrade"&&!review.upgradeProration)return;
  if(review.direction==="downgrade"&&(review.target==="free"||review.blocker!=="DOWNGRADE_CONFIRMATION_READY"))return;
  confirmationLock.current=true;setConfirming(true);setReviewError("");
  try{
   if(review.direction==="downgrade"){
    const response=await fetch("/api/billing/plan-change/schedule",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({current:review.current,target:review.target,periodEnd:review.currentPeriodEnd,monthlyAmountMinor:review.targetMonthlyAmountMinor,...(review.reviewBinding?{reviewBinding:review.reviewBinding}:{})})});
    const data=await response.json();
    if(response.status!==202||data.kind!=="scheduled"||data.current!==review.current||data.target!==review.target||data.effectiveAt!==review.currentPeriodEnd||data.nextAmountMinor!==review.targetMonthlyAmountMinor||data.currency!==review.currency)throw Error("UNKNOWN_OUTCOME");
    setSchedule(data);setConfirmationStatus("Downgrade scheduled. Your current plan stays active until renewal.");return;
   }
   const response=await fetch("/api/billing/plan-change/confirm",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({current:review.current,target:review.target,...review.upgradeProration,...(review.reviewBinding?{reviewBinding:review.reviewBinding}:{})})});
   const data=await response.json();
   if(response.status===409&&data.code==="BUILDER_UPGRADE_QUOTE_STALE"){
    confirmationLock.current=false;setReview(null);setReviewError("Quote expired or changed. Review the new amount before confirming.");return;
   }
   if(response.status!==202||data.target!==review.target||!["awaiting_webhook","pending_payment"].includes(data.kind))throw Error("UNKNOWN_OUTCOME");
   setConfirmationStatus(data.kind==="pending_payment"?"Payment is pending. Complete the existing verified invoice if shown below. Do not start another upgrade.":"Upgrade submitted. Waiting for verified payment and credits. Do not pay again.");
  }catch{setConfirmationStatus(review.direction==="downgrade"?"Downgrade outcome not confirmed. Refresh billing; do not submit another schedule.":"Upgrade outcome not confirmed. Check billing status; do not submit another payment.");}
  finally{setConfirming(false);setReview(null);}
 };
 const freeOfferUnits=freeOffer?.monthlyUnits??freeStatus?.monthlyUnits;
 const freeMonthlyUnits=freeOfferUnits&&/^[1-9][0-9]{0,18}$/.test(freeOfferUnits)&&BigInt(freeOfferUnits)<=9223372036854775807n?freeOfferUnits:null;
 const storageOffer=freeOffer?.storageBytes??freeStatus?.storageBytes;
 const validFreeStorage=(value:string|undefined)=>!!value&&/^[1-9][0-9]{0,18}$/.test(value)&&BigInt(value)<=9223372036854775807n;
 const freeStorage=validFreeStorage(storageOffer)?storageOffer:null;
 const issuedStorage=freeStatus?.kind==="active"&&validFreeStorage(freeStatus.storageBytes)?freeStatus.storageBytes:null;
 const reviewed=!unavailable&&preview?.length===3&&new Set(preview.map(p=>p.key)).size===3&&packages.every(({key})=>preview.some(p=>p.key===key&&p.state===(checkoutMode==="live"?"published":"draft")&&Array.isArray(p.features)))?preview:null;
 const showReview=Boolean(reviewEnabled&&review&&review.current===currentPackageKey&&reviewed&&!loading);
 useEffect(()=>{
  if(!showReview)return;
  const dialog=reviewDialogRef.current;
  if(!dialog)return;
  const trigger=reviewTriggerRef.current;
  dialog.showModal();
  return ()=>{
   if(dialog.open)dialog.close();
   if(trigger?.isConnected&&!trigger.disabled)trigger.focus();
  };
 },[showReview]);
 return <section id="subscription-plans" aria-labelledby="builder-package-heading" className="space-y-2">
  <div className="flex flex-wrap items-center justify-between gap-1"><h2 id="builder-package-heading" className="text-sm font-normal">Subscription plans</h2><span className="text-xs opacity-70">{reviewed?(checkoutMode==="live"?(freeCheckoutOffers.length?"Live checkout · real payment":"Published plans"):checkoutMode==="test"&&(freeCheckoutOffers.length||currentPackageKey)?"Test checkout · no real charge":"Draft · not for sale"):loading?"":unavailable?"Pricing unavailable":"Not yet available"}</span></div>
  {!capabilityPolicy?.configuration.availability&&!loading&&<p role="status" className="text-xs opacity-70">Plan details are temporarily unavailable. Refresh to try again.</p>}
  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
   {displayPackages.map(({key,label})=>{
    const isFree=key==="free";
    const plan=isFree?undefined:reviewed?.find(p=>p.key===key&&p.state===(checkoutMode==="live"?"published":"draft"));
    const isCurrent=isFree?freeStatus?.kind==="active"&&!currentPackageKey:currentPackageKey===key;
    const fundedCurrent=isCurrent&&!subscriptionRecovery;
    const isScheduled=schedule?.kind==="scheduled"&&schedule.target===key;
    const checkoutOffer=!isFree&&plan&&!currentPackageKey&&!loading&&!unavailable&&Boolean(capabilityPolicy?.configuration.availability)?freeCheckoutOffers.find(o=>o.key===key):undefined;
    const canCancelToFree=isFree&&(checkoutMode==="live"||checkoutMode==="test")&&reviewEnabled&&Boolean(currentPackageKey)&&!loading&&!unavailable&&schedule?.kind==="none"&&!cancellationScheduled&&!!onManageSubscription;
    const canReview=!isFree&&reviewEnabled&&Boolean(currentPackageKey)&&!isCurrent&&!loading&&Boolean(reviewed)&&Boolean(capabilityPolicy?.configuration.availability)&&schedule?.kind==="none"&&!cancellationScheduled;
    const upgrade=!isFree&&packages.findIndex(p=>p.key===key)>packages.findIndex(p=>p.key===currentPackageKey);
    return <article key={key} data-current-plan={isCurrent} className={`flex min-w-0 flex-col gap-2 rounded-md border p-3 ${fundedCurrent?"border-emerald-500/50 bg-emerald-500/10 dark:bg-emerald-500/15":isCurrent?"border-amber-500/50":"border-current/15 bg-[rgb(var(--ui-surface))]"}`}>
     <h3 className="flex items-center gap-1.5 text-sm font-medium">{label}{fundedCurrent&&<span className="ml-auto text-emerald-600 dark:text-emerald-300"><ZoeFileGlyph name="check"/></span>}{isCurrent&&subscriptionRecovery&&<span className="ml-auto text-xs font-normal">Payment review</span>}</h3>
     {isFree?<>
      <p className="text-lg font-medium tabular-nums">{formatBuilderBillingAmount(locale,"usd",0)}<span className="text-xs font-normal opacity-70"> /mo</span></p>
      <div className="space-y-1 text-xs font-normal">{freeMonthlyUnits?<p className="flex items-center gap-1.5"><ZoeFileGlyph name="coin"/>{formatCustomerCredits(freeMonthlyUnits,locale)} AI credits / month</p>:loading?<ZoeBuildSkeleton/>:<p className="opacity-70">Monthly allowance unavailable</p>}{freeStorage?<p>{formatNativeStorageBytes(freeStorage)} storage</p>:<p className="opacity-70">Storage allowance unavailable</p>}<p>No payment required</p></div>
      {freeStatus?.kind==="active"&&freeMonthlyUnits!==null&&freeStatus.monthlyUnits!==freeMonthlyUnits&&<p className="text-xs opacity-70">Your existing {formatCustomerCredits(freeStatus.monthlyUnits,locale)}-credit allowance remains active until renewal.</p>}
      {issuedStorage&&freeStorage&&issuedStorage!==freeStorage&&<p className="text-xs opacity-70">Your existing {formatNativeStorageBytes(issuedStorage)} storage allowance remains active until renewal.</p>}
      <p className="text-xs opacity-70">{freeStatus?.kind==="active"?"Free allowance active":freeStatus?.kind==="eligible"?"Monthly allowance activation pending":currentPackageKey?"Free eligibility is checked after verified paid funding ends.":"Free activates automatically on sign-in. Allowance not confirmed."}</p>
     </>:loading?<div aria-label="Loading pricing" role="status"><ZoeBuildSkeleton/></div>:plan?<>
      <p className="text-lg font-medium tabular-nums">{formatBuilderBillingAmount(locale,plan.currency,plan.unitAmountMinor)}<span className="text-xs font-normal opacity-70"> /mo</span></p>
      <div className="space-y-1 text-xs font-normal"><p className="flex items-center gap-1.5"><ZoeFileGlyph name="coin"/>{BigInt(plan.monthlyCredits).toLocaleString(locale)} AI credits / month</p><p>{formatNativeStorageBytes(plan.nativeStorageBytes)} storage</p></div>
     </>:<p className="text-xs opacity-70">Pricing pending</p>}
     <ul aria-label={`${label} plan features`} aria-busy={loading&&!capabilityPolicy} className="space-y-1 border-t border-current/10 pt-2 text-xs font-normal">
      {BUILDER_PLAN_FEATURE_ROWS.map(({key:feature,label:featureLabel})=>{
       const state=packageCapabilityDisplay(capabilityPolicy,key,feature);
       const displayLabel=isFree&&feature==="chat"?"AI chat · Fast model only":featureLabel;
       if(state==="unknown")return loading?<li key={feature} aria-hidden="true" className="flex h-4 items-center gap-2"><span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-current/10"/><span className="h-2.5 w-2/3 rounded-sm bg-current/10"/></li>:null;
       return <li key={feature} className={`flex items-start gap-1.5 ${state==="configured"?"":"opacity-70"}`}>
        <span aria-hidden="true" className="w-3 shrink-0 text-center">{state==="configured"?"✓":"—"}</span>
        <span className="min-w-0 flex-1">{displayLabel}<span className="sr-only">{state==="configured"?": included":state==="disabled"?": not included":": coming soon"}</span></span>
        {state==="planned"&&<span aria-hidden="true" className="shrink-0">Coming soon</span>}
       </li>;
      })}
     </ul>
     {checkoutOffer&&onChoosePackage?<button type="button" disabled={checkoutBusy||Boolean(checkoutAttemptPrice&&checkoutAttemptPrice!==checkoutOffer.priceId&&!checkoutOffer.pendingAttemptId)} onClick={()=>void onChoosePackage(checkoutOffer)} className="mt-auto min-h-9 rounded-md border border-current/15 px-2 text-xs disabled:opacity-60">{checkoutBusy&&checkoutAttemptPrice===checkoutOffer.priceId?"Opening…":checkoutOffer.action==="resume"?"Resume checkout":checkoutOffer.action==="replace"?"Retry checkout":checkoutOffer.action==="switch"?"Switch plan":"Choose plan"}</button>:
     subscriptionRecovery&&isCurrent&&onManageSubscription?<button type="button" disabled={checkoutBusy} onClick={()=>void onManageSubscription()} className="mt-auto min-h-9 rounded-md border border-current/15 px-2 text-xs disabled:opacity-60">Manage subscription</button>:
     canCancelToFree?<div className="mt-auto space-y-1"><button type="button" disabled={checkoutBusy||confirming||pending!==null||Boolean(confirmationStatus)} onClick={()=>void onManageSubscription?.()} className="min-h-9 w-full rounded-md border border-current/15 px-2 text-xs disabled:opacity-60">Switch to Free at renewal</button><p className="text-xs opacity-70">Cancel in the billing portal. Existing files are retained; paid features and additional capacity can end with the subscription.</p></div>:
     isFree&&cancellationScheduled&&currentPackageKey?<p role="status" className="mt-auto text-xs opacity-70">Cancellation scheduled. Free eligibility is checked after the paid period and unsettled funding end.</p>:
     canReview?<button type="button" disabled={pending!==null||confirming||Boolean(confirmationStatus)} aria-haspopup="dialog" aria-label={`${upgrade?"Review upgrade":"Review downgrade"} to ${label}`} onClick={event=>void openReview(key,event.currentTarget)} className="mt-auto min-h-9 rounded-md border border-current/15 px-2 text-xs disabled:opacity-60">{pending===key?"Checking…":"Switch plan"}</button>:
     <button type="button" disabled className={`mt-auto min-h-9 rounded-md border px-2 text-xs ${fundedCurrent?"border-emerald-700 bg-emerald-700 text-white":"border-current/15 opacity-60"}`}>{isCurrent?"Current plan":isScheduled?"Scheduled plan":isFree?(currentPackageKey?"Available after paid period":freeStatus?.kind==="eligible"?"Activating automatically":"Account check required"):subscriptionRecovery?"Resolve current subscription first":"Choose plan"}</button>}
    </article>;
   })}
  </div>
  {reviewEnabled&&reviewed&&!loading&&<p className="text-xs opacity-70">{checkoutMode==="live"?"Live mode · eligible upgrades only":"Test mode · eligible plan changes only"}.</p>}
  {reviewEnabled&&schedule?.kind==="scheduled"&&<div role="status" className="space-y-1 rounded-md border border-current/15 p-2 text-xs"><p className="font-medium">Scheduled change to {displayPackages.find(p=>p.key===schedule.target)?.label}</p><p>Effective {new Date(schedule.effectiveAt).toLocaleDateString(locale)} · {formatBuilderBillingAmount(locale,schedule.currency,schedule.nextAmountMinor)} /mo</p><p className="opacity-70">Current benefits remain until period end. Existing files are not deleted.</p></div>}
  {reviewEnabled&&schedule?.kind==="cancellation_scheduled"&&<div role="status" className="space-y-1 rounded-md border border-current/15 p-2 text-xs"><p className="font-medium">Cancellation scheduled for {new Date(schedule.effectiveAt).toLocaleDateString(locale)}</p><p>Current benefits remain until period end. No paid plan change is scheduled. Existing files are not deleted.</p></div>}
  {reviewEnabled&&schedule?.kind==="pending_payment"&&<div role="status" className="space-y-2 rounded-md border border-current/15 p-2 text-xs"><p className="font-medium">Upgrade payment pending · {formatBuilderBillingAmount(locale,schedule.currency,schedule.amountMinor)}</p><p>Complete the existing Stripe invoice before {new Date(schedule.expiresAt).toLocaleString(locale)}. Your current plan remains active until verified payment. Do not start another upgrade.</p>{verifiedHostedStripeInvoiceUrl(schedule.paymentUrl)&&<a href={verifiedHostedStripeInvoiceUrl(schedule.paymentUrl)!} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="inline-flex rounded-md border border-current/15 px-3 py-2 font-medium">Complete payment</a>} <button type="button" onClick={()=>window.location.reload()} className="rounded-md border border-current/15 px-2 py-1">Refresh billing</button></div>}
  {reviewEnabled&&scheduleUnavailable&&<p role="alert" className="text-xs">Plan change status unavailable. Refresh billing before making changes.</p>}
  {reviewEnabled&&!schedule&&!scheduleUnavailable&&<p role="status" className="text-xs opacity-70">Checking scheduled changes…</p>}
  {reviewEnabled&&reviewError&&<p role="alert" className="text-xs">{reviewError}</p>}
  {confirmationStatus&&<div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-current/15 p-2 text-xs"><span>{confirmationStatus}</span><button type="button" onClick={()=>window.location.reload()} className="rounded-md border border-current/15 px-2 py-1">Refresh billing</button></div>}
  {showReview&&review&&<dialog ref={reviewDialogRef} aria-labelledby="builder-plan-change-title" aria-describedby="builder-plan-change-timing" onCancel={event=>{event.preventDefault();if(!confirmationLock.current)setReview(null);}} className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-sm overflow-y-auto rounded-xl border border-current/15 bg-[rgb(var(--ui-surface))] p-4 text-inherit backdrop:bg-black/45">
   <div className="space-y-3 text-xs leading-relaxed">
    <div className="flex items-center justify-between gap-2">
     <h3 id="builder-plan-change-title" className="text-sm font-medium">{review.direction==="upgrade"?"Upgrade":"Downgrade"} to {displayPackages.find(p=>p.key===review.target)?.label}</h3>
     <button type="button" aria-label="Close plan review" disabled={confirming} className="min-h-8 rounded-md px-2 text-xs opacity-70 hover:opacity-100" onClick={()=>setReview(null)}>Close</button>
    </div>
    <div className="flex items-center gap-3 rounded-md border border-current/10 p-2.5" aria-label="Monthly price comparison">
     <div className="min-w-0 flex-1">
      <p className="opacity-70">Current · {displayPackages.find(p=>p.key===review.current)?.label}</p>
      <p className="text-sm font-medium tabular-nums">{formatBuilderBillingAmount(locale,review.currency,review.currentMonthlyAmountMinor)}<span className="text-xs font-normal opacity-70"> /mo</span></p>
     </div>
     <span aria-hidden="true" className="opacity-50">→</span>
     <div className="min-w-0 flex-1">
      <p className="opacity-70">New · {displayPackages.find(p=>p.key===review.target)?.label}</p>
      <p className="text-sm font-medium tabular-nums">{formatBuilderBillingAmount(locale,review.currency,review.targetMonthlyAmountMinor)}<span className="text-xs font-normal opacity-70"> /mo</span></p>
     </div>
    </div>
    <dl className="space-y-1.5">
     {review.direction==="upgrade"&&<div className="flex flex-wrap justify-between gap-x-3"><dt className="opacity-70">Estimated upgrade adjustment</dt><dd className="font-medium tabular-nums">{review.upgradeProration?formatBuilderBillingAmount(locale,review.currency,review.upgradeProration.amountMinor):"Unavailable"}</dd></div>}
     <div className="flex flex-wrap justify-between gap-x-3"><dt className="opacity-70">Effective</dt><dd id="builder-plan-change-timing" className="text-right">{review.timing==="period_end"?new Date(review.currentPeriodEnd).toLocaleDateString(locale):"After verified payment"}</dd></div>
     {review.targetMonthlyCredits!==null&&review.targetStorageBytes!==null&&<>
      <div className="flex justify-between gap-2"><dt className="opacity-70">Monthly AI credits</dt><dd className="tabular-nums">{BigInt(review.targetMonthlyCredits).toLocaleString(locale)}</dd></div>
      <div className="flex justify-between gap-2"><dt className="opacity-70">Native storage</dt><dd className="tabular-nums">{formatNativeStorageBytes(review.targetStorageBytes)}</dd></div>
     </>}
    </dl>
    <div className="space-y-1 rounded-md border border-current/10 p-2.5">
     <p className="font-medium">{review.confirmationEnabled?(review.direction==="upgrade"?(checkoutMode==="live"?"Real payment · confirm upgrade":"Test payment · confirm upgrade"):"Schedule downgrade · no immediate charge"):review.blocker==="UPGRADE_EXECUTABLE_QUOTE_UNAVAILABLE"?"Upgrade not available for this billing period":review.blocker==="FREE_ENTITLEMENT_NOT_ACTIVE"?"Free access not active yet":review.blocker==="UPGRADE_PRORATION_SETTLEMENT_REQUIRED"?"Upgrade confirmation not enabled yet":"Scheduled changes not enabled yet"}</p>
     {review.direction==="upgrade"&&review.upgradeProration&&<p className="opacity-70">Stripe estimate, not a final charge.</p>}
     <p className="opacity-70">{confirming?"Submitting the authorized change…":"No payment, plan, credits or files have been changed."}</p>
    </div>
    <div className="flex flex-wrap justify-end gap-2 border-t border-current/10 pt-3">
     <button type="button" disabled={confirming} onClick={()=>setReview(null)} className="min-h-9 rounded-md border border-current/15 px-3 text-xs">Cancel</button>
     <button type="button" disabled={!review.confirmationEnabled||(review.direction==="upgrade"&&!review.upgradeProration)||confirming} onClick={()=>void confirmChange()} className="min-h-9 rounded-md border border-current/15 px-3 text-xs disabled:opacity-60">{confirming?"Submitting…":"Confirm change"}</button>
    </div>
   </div>
  </dialog>}
  {reviewed&&!loading&&<p className="text-xs opacity-70">Domain registration and renewal are not included.</p>}
 </section>;
}
