import {useEffect,useState} from "react";
import {USD_CENTS,GIB_BYTES,formatDisplayUnits} from "./billingDisplayUnits";
import {createApiClient} from "@zoeskoul/api-client";
type Revision={id:string;createdAt:string;plans:readonly {key:string;unitAmountMinor:number;currency:string;monthlyCredits:string;nativeStorageBytes:string}[]};
type State={publicationAllowed:boolean;selection:{id:string;configuration:{catalogRevisionId:string}}|null;commercialRevisionId:string|null;activeCatalogRevisionId:string|null};
const path="/api/admin/builder-plans/activation";
export function BuilderLiveCatalogManager({apiOrigin,revisions}:{apiOrigin:string;revisions:readonly Revision[]}){
 const [state,setState]=useState<State|null>(null),[selected,setSelected]=useState(""),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 async function load(signal?:AbortSignal){
  const data=await createApiClient({baseOrigin:apiOrigin}).request<State>(path,{method:"GET",cache:"no-store",signal});
  if(!signal?.aborted){setState(data);setConfirmed(false);}
 }
 useEffect(()=>{const c=new AbortController();void load(c.signal).catch(()=>{if(!c.signal.aborted)setMessage("Unable to read live catalog selection.");});return()=>c.abort();},[apiOrigin]);
 const candidate=revisions.find(r=>r.id===selected);
 async function activate(){
  if(busy||!state?.publicationAllowed||!state.commercialRevisionId||!candidate||!confirmed)return;
  setBusy(true);setConfirmed(false);setMessage("");
  try{
   const data=await createApiClient({baseOrigin:apiOrigin}).request<State>(path,{method:"POST",json:{catalogRevisionId:candidate.id,commercialRevisionId:state.commercialRevisionId,expectedRevisionId:state.selection?.id??null}});
   setState(data);setMessage("Live catalog selected. Existing subscriptions and payment evidence remain unchanged.");
  }catch{setMessage("Activation not confirmed. Reload and verify the active selection before another attempt.");setState(null);}
  finally{setBusy(false);}
 }
 return <section className="builder-plan-revision"><h2>Paid subscription catalog activation</h2>
  <p>Active revision: <code>{state?.activeCatalogRevisionId??"Unavailable"}</code></p>
  <p>Only a reviewed revision matching the current commercial proposal and three verified, registered live Stripe subscription prices can be activated. This does not apply to one-time credit purchases. Prices already bound to different terms cannot be reused.</p>
  <button className="button button-secondary" type="button" disabled={busy} onClick={()=>{setBusy(true);void load().catch(()=>{setState(null);setMessage("Unable to reload selection.");}).finally(()=>setBusy(false));}}>Reload active selection and proposal</button>
  <form className="builder-live-catalog-form" onSubmit={e=>{e.preventDefault();void activate();}}>
   <label>Reviewed revision <select value={selected} disabled={busy||!state?.publicationAllowed} onChange={e=>{setSelected(e.target.value);setConfirmed(false);}}><option value="">Select reviewed catalog</option>{revisions.map(r=><option key={r.id} value={r.id}>{new Date(r.createdAt).toLocaleString()} · {r.id.slice(0,12)}</option>)}</select></label>
   {candidate?.plans.map(p=><p key={p.key}>{p.key}: {p.currency.toUpperCase()} {formatDisplayUnits(String(p.unitAmountMinor),USD_CENTS)} / month · {p.monthlyCredits} credits · {formatDisplayUnits(p.nativeStorageBytes,GIB_BYTES)} GiB</p>)}
   <label className="builder-confirm-row"><input type="checkbox" checked={confirmed} disabled={busy||!state?.publicationAllowed||!candidate} onChange={e=>setConfirmed(e.target.checked)}/> Activate these reviewed offers for future purchases and plan-change reviews.</label>
   <button type="submit" className="button button-secondary" disabled={busy||!state?.publicationAllowed||!candidate||!confirmed||candidate.id===state.activeCatalogRevisionId}>Activate subscription catalog</button>
  </form><p role="status">{message}</p></section>;
}
