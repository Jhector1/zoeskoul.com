import {useEffect,useState} from "react";
import {ApiClientError,createApiClient} from "@zoeskoul/api-client";
import {BillingDisplayInput} from "./BillingDisplayInput";
import {creditTopUpEconomics,type CreditEconomics} from "./creditTopUpEconomics";
import {USD_CENTS,USD_NANODOLLARS,formatDisplayUnits} from "./billingDisplayUnits";
import "./builderBillingPlans.css";

type Pack={priceId:string;amountUsdMinor:number;creditUnits:string;processorFeeUpperBoundUsdNano:string;evidenceRefs:Record<string,string>};
type Policy={schemaVersion:1;conversionVersionId:string;packs:Pack[]};
type Revision={id:string;configuration:Policy};
type Result={active:Revision|null;providerConfigured:boolean;fundingEnabled:boolean;publicationAllowed:boolean;conversionVersionId:string;creditUnitsPerCredit:string;evidenceFields:string[];economics?:CreditEconomics};
type PriceOption={priceId:string;amountUsdMinor:number};
const dollars=(v:bigint)=>`${v<0n?"−":""}$${formatDisplayUnits(String(v<0n?-v:v),USD_NANODOLLARS)}`;
const path="/api/admin/builder-credit-topups";
const evidenceLabels:Record<string,string>={stripeLivePrice:"Live Stripe price",merchantProcessingFees:"Merchant processing fees",paymentMethodsAndTaxes:"Payment methods and taxes",refundsDisputesReconciliation:"Refunds, disputes and reconciliation",requiredMeteringAndResultRecovery:"Metering and result recovery",alertsAuditAndIncidentResponse:"Alerts, audit and incident response"};
export function BuilderCreditTopUpManager({apiOrigin}:{apiOrigin:string}){
 const [data,setData]=useState<Result|null>(null),[packs,setPacks]=useState<Pack[]>([]),[busy,setBusy]=useState(true),[message,setMessage]=useState("");
 const [prices,setPrices]=useState<PriceOption[]|null>(null),[priceBusy,setPriceBusy]=useState(false),[priceMessage,setPriceMessage]=useState("");
 const [reload,setReload]=useState(0),[confirm,setConfirm]=useState(false),[uncertain,setUncertain]=useState(false),[rowEpoch,setRowEpoch]=useState(0);
 useEffect(()=>{const c=new AbortController();setBusy(true);setConfirm(false);setUncertain(false);setData(null);setMessage("");void createApiClient({baseOrigin:apiOrigin}).request<Result>(path,{method:"GET",cache:"no-store",signal:c.signal}).then(v=>{if(!c.signal.aborted){setData(v);setPacks(v.active?.configuration.packs??[]);}}).catch(()=>{if(!c.signal.aborted)setMessage("Unable to load credit catalog.");}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();},[apiOrigin,reload]);
 useEffect(()=>{const c=new AbortController();setPrices(null);setPriceMessage("");setPriceBusy(false);if(!data?.providerConfigured||!data.publicationAllowed)return()=>c.abort();setPriceBusy(true);void createApiClient({baseOrigin:apiOrigin}).request<{prices:PriceOption[]}>(`${path}?view=prices`,{method:"GET",cache:"no-store",signal:c.signal}).then(v=>{if(c.signal.aborted)return;if(!Array.isArray(v.prices))throw Error();setPrices(v.prices);setPriceMessage(v.prices.length?"":"No eligible active one-time USD Stripe prices found.");}).catch(()=>{if(!c.signal.aborted)setPriceMessage("Stripe price discovery unavailable. You may enter a price ID for server verification at publication.");}).finally(()=>{if(!c.signal.aborted)setPriceBusy(false);});return()=>c.abort();},[apiOrigin,data?.providerConfigured,data?.publicationAllowed,reload]);
 const editable=!!data?.publicationAllowed&&!busy&&!uncertain;
 const dirty=!!data&&JSON.stringify(packs)!==JSON.stringify(data.active?.configuration.packs??[]);
 function change(rows:(previous:Pack[])=>Pack[]){setConfirm(false);setPacks(rows);}
 function update(i:number,patch:Partial<Pack>){change(rows=>rows.map((p,j)=>i===j?{...p,...patch}:p));}
 function selectPrice(i:number,id:string){const selected=prices?.find(p=>p.priceId===id);if(!selected)return;change(rows=>rows.map((p,j)=>j!==i?p:p.priceId===id?{...p,amountUsdMinor:selected.amountUsdMinor}:{priceId:id,amountUsdMinor:selected.amountUsdMinor,creditUnits:"",processorFeeUpperBoundUsdNano:"",evidenceRefs:{}}));}
 const economicsFor=(p:Pack)=>data?creditTopUpEconomics(p.amountUsdMinor,p.creditUnits,p.processorFeeUpperBoundUsdNano,data.creditUnitsPerCredit,data.economics):null;
 const insufficient=packs.some(p=>economicsFor(p)?.covered===false);
 const priceMismatch=packs.some(p=>prices?.some(price=>price.priceId===p.priceId&&price.amountUsdMinor!==p.amountUsdMinor));
 async function publish(){if(!data||!editable||!dirty||!confirm||insufficient||priceMismatch||packs.length>0&&!data.providerConfigured)return;setBusy(true);setConfirm(false);setMessage("");try{const {active}=await createApiClient({baseOrigin:apiOrigin}).request<{active:Revision}>(path,{method:"POST",json:{expectedRevisionId:data.active?.id??null,configuration:{schemaVersion:1,conversionVersionId:data.conversionVersionId,packs}}});setData({...data,active});setPacks(active.configuration.packs);setMessage("Reviewed credit catalog published. Historical purchases are unchanged. Live sales still depend on funding readiness.");}catch(error){if(error instanceof ApiClientError&&error.status===400){setMessage("Invalid offer. Verify the price, credit amount, fee ceiling and six distinct evidence references.");}else if(error instanceof ApiClientError&&error.status===409&&error.payload&&typeof error.payload==="object"&&"code" in error.payload){setMessage("Provider price, historical terms or readiness failed review. Correct the offer before retrying.");}else{setUncertain(true);setMessage("Publication not confirmed. Reload the catalog to verify the active revision before retrying.");}}finally{setBusy(false);}}
 return <section className="builder-capability-admin builder-credit-admin" aria-label="One-time credit purchases">
  <div className="builder-capability-heading"><h2>One-time credit purchases</h2><button type="button" className="button button-secondary" disabled={busy} onClick={()=>{if(!dirty||window.confirm("Reload catalog and discard unsaved changes?"))setReload(n=>n+1);}}>Reload catalog</button></div>
  <p>Review one-time USD Stripe prices. Changing a price or credit amount requires a new Stripe price ID. Removing an offer preserves its payment history.</p>
  <p role="status">{busy?"Working…":message}</p>
  {data&&<>
   <div className="builder-credit-status"><span>{data.providerConfigured?"Payment provider configured":"Payment provider configuration required"}</span><strong className={data.fundingEnabled?"builder-state-good":"builder-state-warn"}>{data.fundingEnabled?"Live funding enabled":"Live sales disabled"}</strong></div>
   <p><small>Catalog revision: <code>{data.active?.id??"No reviewed offers"}</code></small></p>
   {!data.publicationAllowed&&<p>Verified platform database identity required to publish.</p>}
   {!data.fundingEnabled&&<p>Publishing a reviewed catalog does not enable live payments.</p>}
   {data.providerConfigured&&<p role="status">{priceBusy?"Reading eligible Stripe prices…":priceMessage}</p>}
   {priceMismatch&&<p role="alert">A stored amount differs from Stripe. Review the offer and select the correct price before publishing.</p>}
   <form onSubmit={e=>{e.preventDefault();void publish();}}>
    {packs.map((p,i)=>{const selected=prices?.find(price=>price.priceId===p.priceId);const economics=economicsFor(p);return <fieldset key={`${rowEpoch}:${i}`} disabled={!editable} className="builder-credit-offer"><legend>Credit package {i+1}</legend>
     <div className="builder-form-grid">
      <label className="builder-field-wide">Stripe price {prices&&prices.length>0?<select required value={p.priceId} onChange={e=>selectPrice(i,e.target.value)}><option value="">Select a verified live Stripe price</option>{p.priceId&&!selected&&<option value={p.priceId}>{p.priceId} (not in current discovery)</option>}{prices.map(price=><option key={price.priceId} value={price.priceId} disabled={packs.some((other,j)=>j!==i&&other.priceId===price.priceId)}>${formatDisplayUnits(String(price.amountUsdMinor),USD_CENTS)} USD · {price.priceId}</option>)}</select>:<input required pattern="price_[A-Za-z0-9_]+" maxLength={156} placeholder="price_…" value={p.priceId} onChange={e=>update(i,{priceId:e.target.value,creditUnits:"",processorFeeUpperBoundUsdNano:"",evidenceRefs:{}})}/>}</label>
      <label>Price (USD){selected&&selected.amountUsdMinor===p.amountUsdMinor?<input readOnly value={formatDisplayUnits(String(selected.amountUsdMinor),USD_CENTS)}/>:<BillingDisplayInput label={`Package ${i+1} price in USD`} units={p.amountUsdMinor?String(p.amountUsdMinor):""} scale={USD_CENTS} min={500n} max={50000n} onChange={v=>update(i,{amountUsdMinor:Number(v)})}/>}<small>{selected&&selected.amountUsdMinor===p.amountUsdMinor?"Read from Stripe; checked again on publication":"$5–$500 per offer"}</small></label>
      <label>Customer credits<BillingDisplayInput label={`Package ${i+1} customer credits`} units={p.creditUnits} whole scale={BigInt(data.creditUnitsPerCredit)} onChange={v=>update(i,{creditUnits:v})}/><small>Whole customer credits</small></label>
      <label>Reviewed fee ceiling (USD)<BillingDisplayInput label={`Package ${i+1} reviewed fee ceiling in USD`} units={p.processorFeeUpperBoundUsdNano} scale={USD_NANODOLLARS} onChange={v=>update(i,{processorFeeUpperBoundUsdNano:v})}/><small>Actual reviewed maximum fee per purchase</small></label>
     </div>
     {economics&&<div className="builder-credit-status"><span>Modeled maximum provider cost: {dollars(economics.liability)} · Contribution after reviewed fees: {dollars(economics.contribution)} · Required minimum: {dollars(economics.minimum)}</span><strong className={economics.covered?"builder-state-good":"builder-state-warn"}>{economics.covered?"Coverage sufficient":"Insufficient coverage"}</strong></div>}
     <p className="builder-field-hint">Contribution excludes other operating expenses and does not certify actual merchant fees.</p>
     <h3>Required review evidence</h3><p className="builder-field-hint">Enter distinct references to actual review records. Do not enter payment credentials or invent evidence.</p>
     <div className="builder-form-grid">{data.evidenceFields.map(k=><label key={k}>{evidenceLabels[k]??k}<input required minLength={8} maxLength={200} placeholder="Evidence reference" value={p.evidenceRefs[k]??""} onChange={e=>update(i,{evidenceRefs:{...p.evidenceRefs,[k]:e.target.value}})}/></label>)}</div>
     <div className="builder-capability-actions"><button type="button" className="button button-secondary" onClick={()=>{setRowEpoch(n=>n+1);change(rows=>rows.filter((_,j)=>j!==i));}}>Remove offer</button></div>
    </fieldset>;})}
    <div className="builder-capability-actions"><button type="button" className="button button-secondary" disabled={!editable||packs.length>=16} onClick={()=>change(rows=>[...rows,{priceId:"",amountUsdMinor:500,creditUnits:"",processorFeeUpperBoundUsdNano:"",evidenceRefs:{}}])}>Add offer</button><label><input type="checkbox" checked={confirm} disabled={!editable||!dirty} onChange={e=>setConfirm(e.target.checked)}/> Confirm reviewed catalog publication</label><button type="submit" className="button button-secondary" disabled={!editable||!dirty||!confirm||insufficient||priceMismatch||packs.length>0&&!data.providerConfigured}>Verify and publish catalog</button></div>
   </form>
  </>}
 </section>;
}
