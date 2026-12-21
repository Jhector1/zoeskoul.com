import {useEffect,useState} from "react";
import {ApiClientError,createApiClient} from "@zoeskoul/api-client";
import {BillingDisplayInput} from "./BillingDisplayInput";
import {creditTopUpEconomics,type CreditEconomics} from "./creditTopUpEconomics";
import {USD_NANODOLLARS,formatDisplayUnits} from "./billingDisplayUnits";
import "./builderBillingPlans.css";

type Offer={priceId:string;amountUsdMinor:number;creditUnits:string};
type Pack=Offer&{processorFeeUpperBoundUsdNano:string;evidenceRefs:Record<string,string>};
type Revision={id:string;configuration:{schemaVersion:1;conversionVersionId:string;packs:Pack[]}};
type FeeTerms={fixedFeeUsdNano:string;feeRateBps:number};
type ReviewDraft=FeeTerms&{maximumAmountUsdMinor:number;evidenceRefs:Record<string,string>};
type ReviewRevision={id:string;configuration:ReviewDraft&{reviewedAt:string;expiresAt:string;stripeProductId:string}};
type ReviewStatus={revision:ReviewRevision|null;ready:boolean};
type SalesStatus={revision:{id:string;configuration:{enabled:boolean;catalogRevisionId:string|null}}|null;infrastructureReady:boolean;enabled:boolean};
type Result={sales?:SalesStatus;active:Revision|null;review:ReviewStatus;providerConfigured:boolean;fundingEnabled:boolean;publicationAllowed:boolean;conversionVersionId:string;creditUnitsPerCredit:string;evidenceFields:string[];reviewFeeSuggestion?:FeeTerms;economics?:CreditEconomics};
type PriceOption={priceId:string;amountUsdMinor:number;feeCeilingUsdNano:string|null};
type PriceResult={prices:PriceOption[];reviewRevisionId:string|null};
const dollars=(v:bigint)=>`${v<0n?"−":""}$${formatDisplayUnits(String(v<0n?-v:v),USD_NANODOLLARS)}`;
const path="/api/admin/builder-credit-topups";
const evidenceLabels:Record<string,string>={merchantProcessingFees:"Merchant processing fees",paymentMethodsAndTaxes:"Payment methods and taxes",refundsDisputesReconciliation:"Refunds, disputes and reconciliation",requiredMeteringAndResultRecovery:"Metering and result recovery",alertsAuditAndIncidentResponse:"Alerts, audit and incident response"};
const emptyReview=():FeeTerms=>({fixedFeeUsdNano:"",feeRateBps:-1});
function draftFrom(review:ReviewRevision|null,suggestion?:FeeTerms):FeeTerms{
  if(!review)return suggestion??emptyReview();
  const {fixedFeeUsdNano,feeRateBps}=review.configuration;
  return {fixedFeeUsdNano,feeRateBps};
}
const offersFrom=(revision:Revision|null):Offer[]=>(revision?.configuration.packs??[]).map(({priceId,amountUsdMinor,creditUnits})=>({priceId,amountUsdMinor,creditUnits}));
const money=(cents:number)=>`$${(cents/100).toFixed(2)}`;

export function BuilderCreditTopUpManager({apiOrigin}:{apiOrigin:string}){
 const [data,setData]=useState<Result|null>(null),[offers,setOffers]=useState<Offer[]>([]),[busy,setBusy]=useState(true),[message,setMessage]=useState("");
 const [priceResult,setPriceResult]=useState<PriceResult|null>(null),[priceBusy,setPriceBusy]=useState(false),[priceMessage,setPriceMessage]=useState("");
 const [reload,setReload]=useState(0),[confirm,setConfirm]=useState(false),[uncertain,setUncertain]=useState(false),[rowEpoch,setRowEpoch]=useState(0);
 const [reviewOpen,setReviewOpen]=useState(false),[reviewDraft,setReviewDraft]=useState<FeeTerms>(emptyReview),[reviewConfirm,setReviewConfirm]=useState(false);
 useEffect(()=>{
   const c=new AbortController();setBusy(true);setConfirm(false);setReviewConfirm(false);setUncertain(false);setData(null);setMessage("");
   void createApiClient({baseOrigin:apiOrigin}).request<Result>(path,{method:"GET",cache:"no-store",signal:c.signal}).then(v=>{
     if(!c.signal.aborted){if(!v.review||!Array.isArray(v.evidenceFields))throw Error();setData(v);setOffers(offersFrom(v.active));setReviewDraft(draftFrom(v.review.revision,v.reviewFeeSuggestion));setReviewOpen(!v.review.ready);}
   }).catch(()=>{if(!c.signal.aborted)setMessage("Unable to load credit catalog. Reload to retry.");}).finally(()=>{if(!c.signal.aborted)setBusy(false);});
   return()=>c.abort();
 },[apiOrigin,reload]);
 useEffect(()=>{
   const c=new AbortController();setPriceResult(null);setPriceMessage("");setPriceBusy(false);
   if(!data?.providerConfigured||!data.publicationAllowed)return()=>c.abort();
   setPriceBusy(true);
   void createApiClient({baseOrigin:apiOrigin}).request<PriceResult>(`${path}?view=prices`,{method:"GET",cache:"no-store",signal:c.signal}).then(v=>{
     if(c.signal.aborted)return;if(!Array.isArray(v.prices))throw Error();setPriceResult(v);setPriceMessage(v.prices.length?"":"No eligible active one-time USD Stripe prices found.");
   }).catch(()=>{if(!c.signal.aborted)setPriceMessage("Stripe price discovery unavailable. Reload to retry.");}).finally(()=>{if(!c.signal.aborted)setPriceBusy(false);});
   return()=>c.abort();
 },[apiOrigin,data?.providerConfigured,data?.publicationAllowed,data?.review.revision?.id,reload]);
 const editable=!!data?.publicationAllowed&&!busy&&!uncertain;
 const dirty=!!data&&JSON.stringify(offers)!==JSON.stringify(offersFrom(data.active));
 const reviewDirty=!!data&&JSON.stringify(reviewDraft)!==JSON.stringify(draftFrom(data.review.revision,data.reviewFeeSuggestion));
 const prices=priceResult?.prices??[];
 const reviewReady=!!data?.review.ready&&priceResult?.reviewRevisionId===data.review.revision?.id&&!!data.review.revision&&!priceBusy;
 const selectedPrice=(p:Offer)=>prices.find(price=>price.priceId===p.priceId&&price.amountUsdMinor===p.amountUsdMinor);
 const economicsFor=(p:Offer)=>data&&reviewReady?creditTopUpEconomics(p.amountUsdMinor,p.creditUnits,selectedPrice(p)?.feeCeilingUsdNano??"",data.creditUnitsPerCredit,data.economics):null;
 const offerReady=offers.every(p=>!!selectedPrice(p)&&economicsFor(p)?.covered===true);
 const canPublish=editable&&dirty&&confirm&&(offers.length===0||!!data?.providerConfigured&&reviewReady&&offerReady);
 const maximumAmountUsdMinor=prices.reduce((maximum,price)=>Math.max(maximum,price.amountUsdMinor),0);
 const validFee=/^(0|[1-9][0-9]{0,17})$/.test(reviewDraft.fixedFeeUsdNano)&&Number.isInteger(reviewDraft.feeRateBps)&&reviewDraft.feeRateBps>=0&&reviewDraft.feeRateBps<10000&&(reviewDraft.fixedFeeUsdNano!=="0"||reviewDraft.feeRateBps!==0);
 const reviewBlocked=!data?.reviewFeeSuggestion?"Awaiting the updated billing API.":!editable?"Verified Admin access required.":!data.providerConfigured?"Payment provider not configured.":priceBusy?"Reading Stripe prices…":maximumAmountUsdMinor<500?"No eligible Stripe prices available.":!validFee?"Enter a valid nonzero fee ceiling (percentage below 100%).":!reviewConfirm?"Confirm the merchant terms and operational review.":"";
 const canSaveReview=!reviewBlocked;
 const publishBlocked=!editable?"Verified Admin access required.":!dirty?"No catalog changes to publish.":offers.length&&!reviewReady?"Confirm a current commercial review first.":offers.length&&!offerReady?"Check that each selected price and credit allocation passes coverage.":!confirm?"Confirm catalog publication.":"";

 function change(rows:(previous:Offer[])=>Offer[]){setConfirm(false);setOffers(rows);}
 function update(i:number,patch:Partial<Offer>){change(rows=>rows.map((p,j)=>i===j?{...p,...patch}:p));}
 function changeReview(patch:Partial<FeeTerms>){setReviewConfirm(false);setConfirm(false);setReviewDraft(d=>({...d,...patch}));}
 function publicationError(error:unknown){
   if(error instanceof ApiClientError&&(error.status===400||error.status===409)){
     setMessage("Review, price, historical terms or coverage failed verification. Check the fields or reload before retrying.");
   }else{setUncertain(true);setMessage("Publication not confirmed. Reload to verify the active revisions before retrying.");}
 }
 async function saveReview(){
   if(!data||!canSaveReview)return;
   setBusy(true);setReviewConfirm(false);setConfirm(false);setMessage("");
   try{
     const {review}=await createApiClient({baseOrigin:apiOrigin}).request<{review:ReviewStatus}>(path,{method:"POST",json:{action:"confirm-review",expectedRevisionId:data.review.revision?.id??null,confirmed:true,terms:{...reviewDraft,expectedMaximumAmountUsdMinor:maximumAmountUsdMinor}}});
     setData({...data,review});setReviewDraft(draftFrom(review.revision));setReviewOpen(false);setMessage("Commercial review saved. Offer fees will be calculated from this review.");
   }catch(error){publicationError(error);}finally{setBusy(false);}
 }
 async function publish(){
   if(!data||!canPublish)return;
   setBusy(true);setConfirm(false);setMessage("");
   try{
     const {active}=await createApiClient({baseOrigin:apiOrigin}).request<{active:Revision}>(path,{method:"POST",json:{action:"publish",expectedRevisionId:data.active?.id??null,expectedReviewRevisionId:offers.length?data.review.revision?.id??null:null,confirmed:true,offers}});
     setData({...data,active,fundingEnabled:false,sales:data.sales?{...data.sales,enabled:false}:undefined});setOffers(offersFrom(active));setMessage("Credit catalog published. Historical purchases are unchanged. Live payments depend on funding activation.");
   }catch(error){publicationError(error);}finally{setBusy(false);}
 }
 async function setSales(enabled:boolean){
   if(!data?.sales||!editable||enabled&&(!data.sales.infrastructureReady||!data.active?.configuration.packs.length||!reviewReady||dirty||reviewDirty))return;
   if(!window.confirm(enabled?"Enable real customer payments for this published credit catalog?":"Disable new live credit purchases? Existing payment settlement is unchanged."))return;
   setBusy(true);setMessage("");
   try{
     const {sales}=await createApiClient({baseOrigin:apiOrigin}).request<{sales:SalesStatus}>(path,{method:"POST",json:{action:"set-sales",expectedRevisionId:data.sales.revision?.id??null,expectedCatalogRevisionId:enabled?data.active?.id:null,enabled,confirmed:true}});
     setData({...data,sales,fundingEnabled:sales.enabled});
     setMessage(sales.enabled?"Live credit sales enabled.":"New credit purchases disabled.");
   }catch(error){publicationError(error);}finally{setBusy(false);}
 }
 return <section className="builder-capability-admin builder-credit-admin" aria-label="One-time credit purchases">
  <header className="builder-credit-header"><div><h2>Credit top-ups</h2><p>Manage one-time purchases using live Stripe prices.</p></div><button type="button" className="button button-secondary" disabled={busy} onClick={()=>{if((!dirty&&!reviewDirty)||window.confirm("Reload and discard unsaved changes?"))setReload(n=>n+1);}}>Reload</button></header>
  <p className="builder-credit-message" role="status">{busy?"Working…":message}</p>
  {data&&<>
    <div className="builder-credit-summary">
     <div><span>Payment provider</span><strong className={data.providerConfigured?"builder-state-good":"builder-state-warn"}>{data.providerConfigured?"Connected":"Not configured"}</strong></div>
     <div><span>Live sales</span><strong className={data.fundingEnabled?"builder-state-good":"builder-state-warn"}>{data.fundingEnabled?"Enabled":"Disabled"}</strong></div>
     <div><span>Published offers</span><strong>{data.active?.configuration.packs.length??0}</strong></div>
    </div>
    {!data.publicationAllowed&&<p role="alert">Verified platform database identity required to publish.</p>}
    {!data.fundingEnabled&&<p className="builder-field-hint">Publishing a reviewed catalog does not enable live payments.</p>}
    {data.sales&&<div className="builder-credit-section-head"><p className="builder-field-hint">{!data.sales.infrastructureReady?"Server funding readiness is required.":"New catalog revisions require a fresh activation. Existing purchases remain unchanged."}</p><button type="button" className="button button-secondary" disabled={!editable||(!data.sales.enabled&&(!data.sales.infrastructureReady||!data.active?.configuration.packs.length||!reviewReady||dirty||reviewDirty))} onClick={()=>void setSales(!data.sales!.enabled)}>{data.sales.enabled?"Disable live sales":"Enable live sales"}</button></div>}
    <div className="builder-credit-review-card">
      <div className="builder-credit-section-head"><div><h3>Commercial review</h3><p>{data.review.ready&&data.review.revision?`Valid until ${new Date(data.review.revision.configuration.expiresAt).toLocaleDateString()}. Reusable for new covered offers.`:"Review merchant terms and operational evidence once, then reuse it across covered offers."}</p></div><span className={data.review.ready?"builder-credit-pill good":"builder-credit-pill warn"}>{data.review.ready?"Ready":"Review required"}</span><button type="button" className="button button-secondary" aria-expanded={reviewOpen} onClick={()=>setReviewOpen(v=>!v)}>{reviewOpen?"Hide review":data.review.ready?"View / renew":"Complete review"}</button></div>
      {reviewOpen&&<form onSubmit={e=>{e.preventDefault();void saveReview();}}><fieldset disabled={!editable||!data.providerConfigured} className="builder-credit-review-fields">
        <div className="builder-credit-fields">
          <label>Maximum fixed fee (USD)<BillingDisplayInput label="Reviewed maximum fixed fee USD" units={reviewDraft.fixedFeeUsdNano} scale={USD_NANODOLLARS} min={0n} onChange={v=>changeReview({fixedFeeUsdNano:v})}/></label>
          <label>Maximum percentage fee (%)<BillingDisplayInput label="Reviewed maximum percentage fee" units={reviewDraft.feeRateBps<0?"":String(reviewDraft.feeRateBps)} scale={100n} min={0n} max={9999n} onChange={v=>changeReview({feeRateBps:v===""?-1:Number(v)})}/></label>
          <div className="builder-credit-readout"><span>Maximum reviewed purchase</span><strong>{maximumAmountUsdMinor?money(maximumAmountUsdMinor):"—"}</strong><small>From eligible live Stripe prices</small></div>
        </div>
        <p className="builder-field-hint">{data.review.revision?"Saved merchant fee terms are reused.":"Suggested standard US card fee ceiling; not verified for your account."} Confirm or adjust for your actual account, including applicable payment fees. Stripe does not expose every merchant-specific fee.</p>
        <details><summary>Review checklist</summary><ul>{data.evidenceFields.map(k=><li key={k}>{evidenceLabels[k]??k}</li>)}</ul><p className="builder-field-hint">Your confirmation records these attestations under your authenticated Admin identity and timestamp, not an automated operational audit.</p></details>
        <label className="builder-credit-confirm"><input type="checkbox" checked={reviewConfirm} onChange={e=>setReviewConfirm(e.target.checked)}/> I have verified the account-specific fee ceiling and completed all checklist reviews.</label>
        <div className="builder-credit-actions"><span className="builder-field-hint" role="status">{reviewBlocked||"Reusable for new publications for 30 days."}</span><button className="button button-secondary" type="submit" disabled={!canSaveReview}>Confirm reviewed terms</button></div>
      </fieldset></form>}
    </div>
    <form onSubmit={e=>{e.preventDefault();void publish();}}>
      <div className="builder-credit-section-head builder-credit-offer-heading"><div><h3>Credit packages</h3><p>{priceBusy?"Reading Stripe prices…":priceMessage||"Choose a price and enter the number of credits."}</p></div><button type="button" className="button button-secondary" disabled={!editable||offers.length>=16||!prices.some(p=>!offers.some(o=>o.priceId===p.priceId))} onClick={()=>change(rows=>{const p=prices.find(x=>!rows.some(o=>o.priceId===x.priceId));return p?[...rows,{priceId:p.priceId,amountUsdMinor:p.amountUsdMinor,creditUnits:""}]:rows;})}>+ Add offer</button></div>
      {!offers.length&&<div className="builder-credit-empty">No credit packages yet. Add an eligible Stripe price to get started.</div>}
      {offers.map((p,i)=>{const selected=selectedPrice(p),economics=economicsFor(p);return <fieldset key={`${rowEpoch}:${i}`} disabled={!editable} className="builder-credit-offer builder-credit-compact-offer">
       <legend className="builder-credit-sr-only">Credit package {i+1}</legend>
       <div className="builder-credit-offer-top"><div><strong>{money(p.amountUsdMinor)}</strong><span className="builder-credit-pill">{selected?"Stripe price verified":"Price unavailable"}</span></div><button type="button" className="button button-secondary" aria-label={`Remove credit package ${i+1}`} onClick={()=>{setRowEpoch(n=>n+1);change(rows=>rows.filter((_,j)=>j!==i));}}>Remove</button></div>
       <div className="builder-credit-offer-inputs">
         <label>Stripe price<select required value={p.priceId} onChange={e=>{const next=prices.find(v=>v.priceId===e.target.value);if(next)update(i,{priceId:next.priceId,amountUsdMinor:next.amountUsdMinor,creditUnits:next.priceId===p.priceId?p.creditUnits:""});}}>{!selected&&<option value={p.priceId}>{p.priceId} (unavailable)</option>}{prices.map(price=><option key={price.priceId} value={price.priceId} disabled={offers.some((other,j)=>j!==i&&other.priceId===price.priceId)}>{money(price.amountUsdMinor)} USD · {price.priceId}</option>)}</select><small>Read from Stripe; checked again on publication</small></label>
         <label>Customer credits<BillingDisplayInput label={`Package ${i+1} customer credits`} units={p.creditUnits} whole scale={BigInt(data.creditUnitsPerCredit)} onChange={v=>update(i,{creditUnits:v})}/></label>
         <div className="builder-credit-readout"><span>Reviewed fee ceiling</span><strong>{reviewReady&&selected?.feeCeilingUsdNano?dollars(BigInt(selected.feeCeilingUsdNano)):"—"}</strong><small>{reviewReady&&selected?.feeCeilingUsdNano?"Calculated from reviewed terms":"Complete a matching review"}</small></div>
       </div>
       {economics&&<div className="builder-credit-metrics"><div><span>Max. provider cost</span><strong>{dollars(economics.liability)}</strong></div><div><span>Contribution</span><strong className={economics.covered?"builder-state-good":"builder-state-warn"}>{dollars(economics.contribution)}</strong></div><div><span>Required minimum</span><strong>{dollars(economics.minimum)}</strong></div><span className={economics.covered?"builder-credit-pill good":"builder-credit-pill warn"}>{economics.covered?"Coverage sufficient":"Insufficient coverage"}</span></div>}
       {reviewReady&&selected&&!selected.feeCeilingUsdNano&&<p role="alert">This price falls outside the reviewed fee coverage.</p>}
      </fieldset>;})}
      {economicsFor(offers[0]??{priceId:"",amountUsdMinor:0,creditUnits:""})&&<p className="builder-field-hint">Contribution excludes other operating expenses.</p>}
      {publishBlocked&&<p className="builder-field-hint" role="status">{publishBlocked}</p>}
      <footer className="builder-credit-publish"><label className="builder-credit-confirm"><input type="checkbox" checked={confirm} disabled={!editable||!dirty} onChange={e=>setConfirm(e.target.checked)}/> Confirm catalog publication</label><button type="submit" className="button builder-credit-primary" disabled={!canPublish}>Verify and publish catalog</button></footer>
    </form>
    <p className="builder-credit-footer-note">Price and credit terms are immutable after publication. Retiring an offer preserves its payment history.</p>
  </>}
 </section>;
}
