import { useEffect, useState } from "react";
import { createApiClient } from "@zoeskoul/api-client";
import "./builderBillingPlans.css";
import {BillingDisplayInput} from "./BillingDisplayInput";
import {USD_CENTS,GIB_BYTES,formatDisplayUnits} from "./billingDisplayUnits";
import {BuilderCreditTopUpManager} from "./BuilderCreditTopUpManager";
import { AdminLink } from "@/app/navigation";
import {BuilderCommercialManager} from "./BuilderCommercialManager";
import {BuilderLiveCatalogManager} from "./BuilderLiveCatalogManager";

const keys=["basic","intermediate","advanced"] as const;
type Draft={key:typeof keys[number];priceId:string;monthlyCredits:string;nativeStorageBytes:string};
type Plan=Draft & {label:string;currency:string;unitAmountMinor:number;features:string[];state:"draft"};
type Revision={id:string;plans:Plan[];createdAt:string};
const empty=():Draft[]=>keys.map(key=>({key,priceId:"",monthlyCredits:"",nativeStorageBytes:""}));
const path="/api/admin/builder-plans";
const GIB=1073741824n;
function storageLabel(bytes:string){const n=BigInt(bytes);return n%GIB===0n?`${n/GIB} GiB`:`${bytes} bytes`;}
export function BuilderBillingPlansPage({apiOrigin}:{apiOrigin:string}) {
 const [drafts,setDrafts]=useState<Draft[]>(empty),[ids,setIds]=useState<string[]>([]),[revisions,setRevisions]=useState<Revision[]>([]);
 const [busy,setBusy]=useState(true),[message,setMessage]=useState("");
 useEffect(()=>{
  const controller=new AbortController();setBusy(true);setMessage("");
  void createApiClient({baseOrigin:apiOrigin}).request<{priceIds:string[];revisions:Revision[]}>(path,{method:"GET",cache:"no-store",signal:controller.signal}).then(data=>{
   if(controller.signal.aborted)return;
   setIds(data.priceIds);setRevisions(data.revisions);
   setDrafts(data.revisions[0]?.plans.map(({key,priceId,monthlyCredits,nativeStorageBytes})=>({key,priceId,monthlyCredits,nativeStorageBytes}))??empty());
  }).catch(()=>{if(!controller.signal.aborted)setMessage("Unable to load billing plans.");}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});
  return()=>controller.abort();
 },[apiOrigin]);
 function update(index:number,field:Exclude<keyof Draft,"key">,value:string){setDrafts(rows=>rows.map((row,i)=>i===index?{...row,[field]:value}:row));}
 async function save(){
  setBusy(true);setMessage("");
  try{
   const {revision}=await createApiClient({baseOrigin:apiOrigin}).request<{revision:Revision}>(path,{method:"POST",json:drafts});
   setRevisions(rows=>[revision,...rows.filter(r=>r.id!==revision.id)].slice(0,20));setMessage("Draft saved. No subscription or price has been activated.");
  }catch{setMessage("Unable to review or save. Verify registered prices and increasing allowances.");}
  finally{setBusy(false);}
 }
 return <section className="builder-plan-admin">
  <h1>Billing plans</h1><p>Review three monthly packages. Prices come from registered Stripe prices. Drafts do not activate checkout, features or grants.</p>
  <form onSubmit={e=>{e.preventDefault();void save();}}>
   <div className="builder-plan-table"><table><thead><tr><th>Package</th><th>Stripe price</th><th>Monthly credits</th><th>Native storage (GiB)</th></tr></thead><tbody>
    {drafts.map((row,i)=><tr key={row.key}><th scope="row">{row.key}</th><td><select aria-label={`${row.key} Stripe price`} required disabled={busy} value={row.priceId} onChange={e=>update(i,"priceId",e.target.value)}><option value="">Select price</option>{ids.map(id=><option key={id} value={id}>{id}</option>)}</select></td><td><input aria-label={`${row.key} monthly credits`} required disabled={busy} inputMode="numeric" pattern="[1-9][0-9]{0,18}" value={row.monthlyCredits} onChange={e=>update(i,"monthlyCredits",e.target.value)}/></td><td><BillingDisplayInput label={`${row.key} native storage in GiB`} disabled={busy} units={row.nativeStorageBytes} scale={GIB_BYTES} onChange={v=>update(i,"nativeStorageBytes",v)}/></td></tr>)}
   </tbody></table></div>
   <button className="button button-secondary" type="submit" disabled={busy||ids.length<3}>{busy?"Working…":"Verify and save draft"}</button>
  </form><p role="status">{message}</p>
  <BuilderCommercialManager apiOrigin={apiOrigin}/>
  <p>Manage publishing, custom domains and other plan capabilities in <AdminLink className="inline-link" href="/zoebuild/capabilities">Capabilities &amp; Policies</AdminLink>.</p>
  <BuilderCreditTopUpManager apiOrigin={apiOrigin}/>
  <BuilderLiveCatalogManager apiOrigin={apiOrigin} revisions={revisions}/>
  <h2>Reviewed revisions</h2>{revisions.length===0?<p>No saved revisions.</p>:revisions.map(r=><div className="builder-plan-revision" key={r.id}><small>{new Date(r.createdAt).toLocaleString()} · Draft</small>{r.plans.map(p=><div key={p.key}><strong>{p.label}</strong> · {p.currency.toUpperCase()} {formatDisplayUnits(String(p.unitAmountMinor),USD_CENTS)} / month · {p.monthlyCredits} credits · {storageLabel(p.nativeStorageBytes)} <small>{p.features.join(", ")}</small></div>)}</div>)}
 </section>;
}
